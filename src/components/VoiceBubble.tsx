import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { voiceUrl, type Message, type User } from '../api';
import {
  formatDuration,
  onAudioEvent,
  pauseAudio,
  playAudio,
  resumeAudio,
  seekAudio,
  stopAudio,
  supportsVoice,
} from '../audio';
import { stopPreview } from '../media';
import { haptic } from '../haptics';
import { glow, useThemeColors, useThemedStyles, withAlpha, type ResolvedTheme } from '../theme';
import { NeonSpectrum, envelopeFromWaveform } from './NeonSpectrum';
import { clamp01, registerScrubber } from '../scrubBus';

/**
 * One Neural Drop at a time. The native module only keeps a single player, so
 * starting a note has to tell whichever bubble was playing to reset. A module
 * level id is enough — bubbles subscribe, compare, and drop their state.
 */
const activeListeners = new Set<(id: string | null) => void>();

const notifyActive = (id: string | null) => {
  activeListeners.forEach(fn => fn(id));
};

type Props = {
  message: Message;
  mine: boolean;
  user?: User;
  /** Re-upload a note whose first attempt failed. */
  onRetry?: (message: Message) => void;
};

export function VoiceBubble({ message, mine, user, onRetry }: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(message.audioDurationMs ?? 0);
  /** Playback failed — different from an upload failure, so it retries play. */
  const [playError, setPlayError] = useState(false);
  /** Live output RMS from the native Visualizer, 0..1 (smoothed). */
  const [level, setLevel] = useState(0);

  /** True while this bubble owns the native player. */
  const owns = useRef(false);
  /** Set between finger-down and release, so progress events don't fight the drag. */
  const scrubbing = useRef(false);
  /** The bars themselves, so a drag anywhere on the bubble maps to the wave. */
  const trackRef = useRef<React.ComponentRef<typeof View> | null>(null);
  /** Width of the bars; the drag distance is scaled against it. */
  const trackWidth = useRef(160);
  /** Where the finger went down, and the play head's fraction at that moment. */
  const dragStart = useRef({ pageX: 0, ratio: 0 });
  /** Latest position, for the gesture handlers (which live outside this render). */
  const positionRef = useRef(0);
  positionRef.current = position;
  const levelRef = useRef(0);
  /** Advances on every analyser frame so the bars ripple instead of pulsing in lockstep. */
  const phase = useRef(0);

  const pending = !!message.pending;
  const unsent = !!message.failed;

  const resetLevel = useCallback(() => {
    levelRef.current = 0;
    setLevel(0);
  }, []);

  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onPlaybackProgress', p => {
        if (owns.current && !scrubbing.current) setPosition(p.positionMs);
      }),
      onAudioEvent('onPlaybackStarted', p => {
        if (owns.current && p.durationMs > 0) setDuration(p.durationMs);
      }),
      onAudioEvent('onPlaybackLevel', p => {
        if (!owns.current) return;
        const incoming = Math.max(0, Math.min(1, Number(p?.level) || 0));
        const cur = levelRef.current;
        // Fast attack, slower release: the bars punch on a peak and settle
        // instead of flickering between every analyser frame.
        const next = incoming > cur ? cur + (incoming - cur) * 0.65 : cur + (incoming - cur) * 0.18;
        levelRef.current = next;
        phase.current += 1.1;
        setLevel(next);
      }),
      onAudioEvent('onPlaybackEnd', () => {
        if (!owns.current) return;
        owns.current = false;
        setPlaying(false);
        setPosition(0);
        resetLevel();
      }),
      onAudioEvent('onPlaybackPaused', () => {
        if (owns.current) {
          setPlaying(false);
          resetLevel();
        }
      }),
      onAudioEvent('onPlaybackError', () => {
        if (!owns.current) return;
        owns.current = false;
        setPlaying(false);
        setPlayError(true);
        resetLevel();
      }),
    ];
    // Another bubble took the player: drop back to the start.
    const offActive = (id: string | null) => {
      if (id !== message.id && owns.current) {
        owns.current = false;
        setPlaying(false);
        setPosition(0);
        resetLevel();
      }
    };
    activeListeners.add(offActive);
    return () => {
      offs.forEach(off => off());
      activeListeners.delete(offActive);
    };
  }, [message.id, resetLevel]);

  // Leaving the screen stops the note instead of talking to an empty room.
  useEffect(
    () => () => {
      if (owns.current) {
        owns.current = false;
        stopAudio();
      }
    },
    []
  );

  /**
   * Starts this note at `ratio` of its duration. `start(0)` is a plain play;
   * any other value is a scrub that begins playback mid-note.
   */
  const start = useCallback(
    async (ratio: number) => {
      setBusy(true);
      try {
        const source = message.localUri ?? (await voiceUrl(message.audioPath as string));
        // A karaoke bubble may be holding the media player for its backing track.
        stopPreview();
        await stopAudio();
        owns.current = true;
        notifyActive(message.id);
        const target = duration > 0 ? Math.round(ratio * duration) : 0;
        setPosition(target);
        resetLevel();
        await playAudio(source);
        if (target > 0) await seekAudio(target);
        setPlaying(true);
      } catch {
        owns.current = false;
        notifyActive(null);
        setPlayError(true);
      } finally {
        setBusy(false);
      }
    },
    [duration, message.audioPath, message.id, message.localUri, resetLevel]
  );

  const toggle = useCallback(async () => {
    if (pending || unsent) return;
    haptic('light');
    setPlayError(false);

    // Paused mid-note: continue where it stopped. The native player can be
    // gone without us knowing (a system kill), so a failed resume falls
    // through to a fresh start instead of faking "playing".
    if (owns.current) {
      if (playing) {
        if (await pauseAudio()) {
          setPlaying(false);
          resetLevel();
        }
        return;
      }
      if (await resumeAudio()) {
        setPlaying(true);
        return;
      }
      owns.current = false;
    }

    await start(0);
  }, [pending, unsent, playing, resetLevel, start]);

  /**
   * Starts the note at `ratio` (0..1) of its length. A scrub that lands on a
   * bubble which was not playing goes through here, so the first thing heard
   * is the part the finger picked.
   */
  const scrubTo = useCallback(
    (ratio: number) => {
      scrubbing.current = true;
      if (duration > 0) setPosition(ratio * duration);
    },
    [duration]
  );

  const finishScrub = useCallback(
    async (ratio: number) => {
      scrubbing.current = false;
      if (duration <= 0 || pending || unsent) return;
      const target = Math.round(ratio * duration);
      setPosition(target);
      // Already loaded (playing or paused): just move the head.
      if (owns.current) {
        await seekAudio(target);
        return;
      }
      await start(ratio);
    },
    [duration, owns, pending, unsent, start]
  );

  // The row drives this waveform: its own PanResponder is the only gesture
  // handler the bubble's Pressable cannot swallow.
  useEffect(() => {
    if (pending || unsent || duration <= 0) return;
    const ratioAfter = (pageX: number) => {
      const travel = (pageX - dragStart.current.pageX) / Math.max(1, trackWidth.current);
      return clamp01(dragStart.current.ratio + travel);
    };
    return registerScrubber(message.id, {
      begin: pageX => {
        dragStart.current = {
          pageX,
          ratio: duration > 0 ? positionRef.current / duration : 0,
        };
      },
      scrub: pageX => scrubTo(ratioAfter(pageX)),
      end: pageX => {
        finishScrub(ratioAfter(pageX)).catch(() => {});
      },
      tap: () => toggle().catch(() => {}),
    });
  }, [duration, finishScrub, message.id, pending, scrubTo, toggle, unsent]);

  const envelope = useMemo(
    () => envelopeFromWaveform(message.waveform, message.id),
    [message.id, message.waveform]
  );

  const ratio = duration > 0 ? Math.min(1, position / duration) : 0;
  const remaining = Math.max(0, duration - position);

  const label = pending
    ? 'Linking…'
    : unsent
    ? 'Tap to retry'
    : playError
    ? "Couldn't play"
    : playing
    ? formatDuration(remaining)
    : formatDuration(duration);

  const caption = pending
    ? 'UPLINK…'
    : unsent
    ? 'RETRY UPLINK'
    : playError
    ? 'SIGNAL LOST'
    : 'NEURAL DROP';

  return (
    <View style={styles.wrap}>
      <TouchableOpacity
        activeOpacity={0.8}
        accessibilityLabel={playing ? 'Pause Neural Drop' : 'Play Neural Drop'}
        onPress={() => {
          if (unsent && onRetry) onRetry(message);
          else toggle();
        }}
        style={[
          styles.play,
          mine ? styles.playMine : styles.playTheirs,
          playing && styles.playHot,
          (unsent || playError) && styles.playFailed,
        ]}>
        {busy ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : unsent ? (
          <Text style={[styles.playGlyph, styles.playGlyphFailed]}>↻</Text>
        ) : playing ? (
          <View style={styles.pause}>
            <View style={styles.pauseBar} />
            <View style={styles.pauseBar} />
          </View>
        ) : (
          <Text style={styles.playGlyph}>▶</Text>
        )}
      </TouchableOpacity>

      <View style={styles.body}>
        <View
          ref={trackRef}
          style={styles.scrubArea}
          onLayout={e => {
            trackWidth.current = e.nativeEvent.layout.width || trackWidth.current;
          }}>
          <NeonSpectrum
            mono={colors.success}
            values={envelope}
            progress={ratio}
            playing={playing}
            level={level}
            phase={phase.current}
          />
        </View>
        <View style={styles.footer}>
          <Text
            style={[
              styles.caption,
              (unsent || playError) && styles.captionFailed,
              playing && styles.captionLive,
            ]}
            numberOfLines={1}>
            {caption}
          </Text>
          <Text style={[styles.time, (unsent || playError) && styles.timeFailed]}>{label}</Text>
        </View>
      </View>
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    wrap: { flexDirection: 'row', alignItems: 'center', width: 210, paddingVertical: 2 },
    play: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      marginRight: 10,
    },
    playMine: {
      backgroundColor: withAlpha(colors.accent, 0.16),
      borderColor: colors.accent,
      ...glow(colors.accent, 8, 0.45),
    },
    playTheirs: {
      backgroundColor: withAlpha(colors.accent, 0.1),
      borderColor: colors.borderGlow,
    },
    playHot: {
      borderColor: colors.success,
      backgroundColor: withAlpha(colors.success, 0.14),
      ...glow(colors.success, 10, 0.5),
    },
    playFailed: { borderColor: colors.danger, backgroundColor: withAlpha(colors.danger, 0.1) },
    playGlyph: { color: colors.accent, fontSize: 15, marginLeft: 2 },
    playGlyphFailed: { color: colors.danger, fontSize: 18, marginLeft: 0 },
    pause: { flexDirection: 'row' },
    pauseBar: { width: 3, height: 13, borderRadius: 1.5, backgroundColor: colors.success, marginHorizontal: 2 },
    scrubArea: { alignSelf: 'stretch' },
    body: { flex: 1 },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 1,
      paddingLeft: 2,
    },
    caption: {
      fontSize: 9,
      fontWeight: '700',
      letterSpacing: 1.4,
      color: colors.success,
      opacity: 0.72,
    },
    captionLive: { opacity: 1 },
    captionFailed: { color: colors.danger, opacity: 0.9 },
    time: {
      fontSize: 11,
      color: colors.subtext,
      letterSpacing: 0.4,
      fontVariant: ['tabular-nums'],
    },
    timeFailed: { color: colors.danger },
  });
