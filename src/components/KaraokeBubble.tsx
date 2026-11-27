import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { signedMediaUrl, voiceUrl, type Message } from '../api';
import { onAudioEvent, playAudio, seekAudio, stopAudio, supportsVoice } from '../audio';
import { haptic } from '../haptics';
import { registerKaraokeStopper, stopOtherKaraoke } from '../karaokePlayback';
import { previewAudioSeek, previewAudioUrl, stopPreview } from '../media';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { NeonSpectrum, envelopeFromWaveform } from './NeonSpectrum';
import { clamp01, registerScrubber } from '../scrubBus';
import SyncedLyrics from './SyncedLyrics';
import KaraokeVideoBubble from './KaraokeVideoBubble';

type Props = {
  message: Message;
  mine: boolean;
  onRetry?: (message: Message) => void;
};

/**
 * A karaoke drop: the sender's vocal take plus the backing track, played as a
 * duet. The backing streams from the catalog (or the signed `media` object for
 * an imported file) while the vocal comes from the private `voice` bucket.
 *
 * The two halves are separate players, so the vocal is started after
 * `startMs + offsetMs` — the same gap the recording had. Lyric time is derived
 * from the vocal's own progress, which keeps the highlight locked to the words
 * even if the backing buffered for a moment.
 */
export function KaraokeBubble({ message, mine: _mine, onRetry }: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const meta = message.karaoke;
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(0);
  const [backingUrl, setBackingUrl] = useState<string | null>(message.musicUrl);
  const [playError, setPlayError] = useState(false);

  const owns = useRef(false);
  const vocalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  /** Set between finger-down and release, so progress events don't fight the drag. */
  const scrubbing = useRef(false);
  /** The bars themselves, so a drag anywhere on the card maps to the wave. */
  const trackRef = useRef<React.ComponentRef<typeof View> | null>(null);
  /** Width of the bars; the drag distance is scaled against it. */
  const trackWidth = useRef(160);
  /** Where the finger went down, and the play head's fraction at that moment. */
  const dragStart = useRef({ pageX: 0, ratio: 0 });
  /** Latest position, for the gesture handlers (which live outside this render). */
  const positionRef = useRef(0);
  positionRef.current = position;

  const pending = !!message.pending;
  const failed = !!message.failed;

  // Imported backing tracks live in the private media bucket.
  useEffect(() => {
    let alive = true;
    if (message.musicUrl || !message.musicPath) return;
    signedMediaUrl(message.musicPath).then(url => {
      if (alive) setBackingUrl(url);
    });
    return () => {
      alive = false;
    };
  }, [message.musicUrl, message.musicPath]);

  const stopAll = useCallback(() => {
    if (vocalTimer.current) {
      clearTimeout(vocalTimer.current);
      vocalTimer.current = null;
    }
    stopAudio();
    stopPreview();
    setPlaying(false);
    setPosition(0);
  }, []);

  /** Stops this performance, but only if this bubble owns it. */
  const stopMe = useCallback(() => {
    if (!owns.current) return;
    owns.current = false;
    stopAll();
  }, [stopAll]);

  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onPlaybackProgress', p => {
        if (owns.current && !scrubbing.current) setPosition(p.positionMs);
      }),
      onAudioEvent('onPlaybackEnd', () => {
        if (!owns.current) return;
        owns.current = false;
        stopAll();
      }),
      onAudioEvent('onPlaybackError', () => {
        if (!owns.current) return;
        owns.current = false;
        stopAll();
        setPlayError(true);
      }),
    ];
    // Registered so a second karaoke anywhere on screen can silence this one.
    const unregister = registerKaraokeStopper(stopMe);
    return () => {
      offs.forEach(off => off());
      unregister();
    };
  }, [stopAll, stopMe]);

  // Leaving the room must not leave a backing track playing.
  useEffect(
    () => () => {
      if (owns.current) {
        owns.current = false;
        stopAll();
      }
    },
    [stopAll]
  );

  const totalMs = message.audioDurationMs ?? 0;

  /**
   * Starts the duet at `ratio` of the vocal's length. `startAt(0)` is a plain
   * play; any other value starts the backing past the intro and drops the
   * vocal in at the picked point, so scrubbing into a karaoke take works even
   * before it has ever played.
   */
  const startAt = useCallback(
    async (ratio: number) => {
      if (!meta) return;
      setBusy(true);
      try {
        // Silence any other karaoke bubble before this one starts.
        stopOtherKaraoke(stopMe);
        await stopAudio();
        stopPreview();
        const vocalSource =
          message.localUri ?? (message.audioPath ? await voiceUrl(message.audioPath) : null);
        if (!vocalSource || !backingUrl) throw new Error('missing audio');

        const total = message.audioDurationMs ?? 0;
        const vocalMs = total > 0 ? Math.round(ratio * total) : 0;
        const entry = Math.max(0, meta.startMs + meta.offsetMs);

        owns.current = true;
        setPosition(vocalMs);
        // Backing first, from the picked point when scrubbing.
        previewAudioUrl(backingUrl, entry + vocalMs);
        if (vocalMs > 0) {
          // Past the intro gap: the vocal joins immediately at its own offset.
          await playAudio(vocalSource);
          await seekAudio(vocalMs);
        } else {
          vocalTimer.current = setTimeout(() => {
            if (!owns.current) return;
            playAudio(vocalSource).catch(() => {
              owns.current = false;
              stopAll();
              setPlayError(true);
            });
          }, entry);
        }
        setPlaying(true);
      } catch {
        owns.current = false;
        stopAll();
        setPlayError(true);
      } finally {
        setBusy(false);
      }
    },
    [backingUrl, message.audioDurationMs, message.audioPath, message.localUri, meta, stopAll, stopMe]
  );

  const toggle = useCallback(async () => {
    if (!meta || pending || failed) return;
    haptic('light');
    setPlayError(false);

    if (owns.current) {
      owns.current = false;
      stopAll();
      return;
    }

    await startAt(0);
  }, [failed, meta, pending, startAt, stopAll]);

  const scrubTo = useCallback(
    (ratio: number) => {
      scrubbing.current = true;
      if (totalMs > 0) setPosition(ratio * totalMs);
    },
    [totalMs]
  );

  const finishScrub = useCallback(
    async (ratio: number) => {
      scrubbing.current = false;
      if (!meta || totalMs <= 0 || pending || failed) return;
      const vocalMs = Math.round(ratio * totalMs);
      setPosition(vocalMs);
      if (owns.current) {
        // Move both halves together: the backing carries the intro offset.
        const entry = Math.max(0, meta.startMs + meta.offsetMs);
        previewAudioSeek(entry + vocalMs);
        await seekAudio(vocalMs);
        return;
      }
      await startAt(ratio);
    },
    [failed, meta, pending, startAt, totalMs]
  );

  // The same colorful bars a Neural Drop uses, fed by the vocal's envelope.
  // The row drives this waveform (see scrubBus): its PanResponder is the only
  // gesture handler the card's Pressable cannot swallow.
  useEffect(() => {
    if (pending || failed || totalMs <= 0) return;
    const ratioAfter = (pageX: number) => {
      const travel = (pageX - dragStart.current.pageX) / Math.max(1, trackWidth.current);
      return clamp01(dragStart.current.ratio + travel);
    };
    return registerScrubber(message.id, {
      begin: pageX => {
        dragStart.current = {
          pageX,
          ratio: totalMs > 0 ? positionRef.current / totalMs : 0,
        };
      },
      scrub: pageX => scrubTo(ratioAfter(pageX)),
      end: pageX => {
        finishScrub(ratioAfter(pageX)).catch(() => {});
      },
      tap: () => {
        if (failed && onRetry) onRetry(message);
        else toggle().catch(() => {});
      },
    });
  }, [failed, finishScrub, message, onRetry, pending, scrubTo, toggle, totalMs]);

  const envelope = useMemo(
    () => envelopeFromWaveform(message.waveform, message.id),
    [message.id, message.waveform]
  );

  if (!meta) return null;
  // YouTube-backed drops own their playback (and their embed), so they render
  // through a separate bubble instead of the audio-duet path below.
  if (meta.videoId) return <KaraokeVideoBubble message={message} onRetry={onRetry} />;

  const lyricMs = meta.startMs + meta.offsetMs + position;
  // Follows the finger while scrubbing, not just the audio.
  const waveProgress = Math.min(1, position / Math.max(1, totalMs));
  const caption = pending
    ? 'UPLINK…'
    : failed
    ? 'RETRY UPLINK'
    : playError
    ? 'SIGNAL LOST'
    : 'KARAOKE';

  return (
    // No TouchableOpacity here: it wins the touch and refuses to hand a drag to
    // the row, which is what scrubbing needs. The card is tapped through the
    // row's Pressable (see scrubBus `tap`), and a failed upload retries there.
    <View style={styles.card}>
        {/* Same compact row as a Neural Drop: button, spectrum, caption. */}
        <View style={styles.row}>
          <View style={[styles.play, playing && styles.playOn]}>
            {busy ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : playing ? (
              <View style={styles.stopDot} />
            ) : (
              <Text style={styles.playGlyph}>▶</Text>
            )}
          </View>

          <View style={styles.body}>
            <View
              ref={trackRef}
              style={styles.scrubArea}
              onLayout={e => {
                trackWidth.current = e.nativeEvent.layout.width || trackWidth.current;
              }}>
              <NeonSpectrum values={envelope} progress={waveProgress} playing={playing} />
            </View>
            <View style={styles.footer}>
              <Text
                style={[
                  styles.caption,
                  (pending || failed || playError) && styles.captionBusy,
                  playing && styles.captionLive,
                ]}
                numberOfLines={1}>
                {caption}
              </Text>
              <Text style={styles.time}>
                {playing
                  ? clock(Math.max(0, (message.audioDurationMs ?? 0) - position))
                  : clock(message.audioDurationMs ?? 0)}
              </Text>
            </View>
          </View>
        </View>

        {meta.lrc ? (
          <View style={styles.lyrics}>
            <SyncedLyrics lrc={meta.lrc} positionMs={lyricMs} rows={3} />
          </View>
        ) : null}
    </View>
  );
}

const clock = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    card: { width: 210, paddingVertical: 2 },
    row: { flexDirection: 'row', alignItems: 'center' },
    scrubArea: { alignSelf: 'stretch' },
    body: { flex: 1 },
    play: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.4)',
      backgroundColor: 'rgba(0, 229, 255, 0.1)',
      marginRight: 10,
    },
    playOn: {
      borderColor: colors.accent,
      backgroundColor: 'rgba(0, 229, 255, 0.18)',
      ...glow(colors.accent, 8, 0.4),
    },
    playGlyph: { color: colors.accent, fontSize: 13, marginLeft: 2 },
    stopDot: { width: 11, height: 11, borderRadius: 2, backgroundColor: colors.accent },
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
      color: colors.accent,
      opacity: 0.78,
    },
    captionBusy: { color: colors.warning, opacity: 0.9 },
    captionLive: { opacity: 1 },
    time: {
      fontSize: 11,
      color: colors.subtext,
      letterSpacing: 0.4,
      fontVariant: ['tabular-nums'],
    },
    lyrics: {
      marginTop: 9,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(4, 8, 16, 0.55)',
      paddingVertical: 7,
      paddingHorizontal: 8,
    },
  });
