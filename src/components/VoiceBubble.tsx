import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { voiceUrl, type Message } from '../api';
import {
  formatDuration,
  onAudioEvent,
  pauseAudio,
  playAudio,
  resumeAudio,
  stopAudio,
  supportsVoice,
} from '../audio';
import { haptic } from '../haptics';
import { colors, glow } from '../theme';

/**
 * One voice note at a time. The native module only keeps a single player, so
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
  /** Re-upload a note whose first attempt failed. */
  onRetry?: (message: Message) => void;
};

export function VoiceBubble({ message, mine, onRetry }: Props) {
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(0);
  const [duration, setDuration] = useState(message.audioDurationMs ?? 0);
  /** Playback failed — different from an upload failure, so it retries play. */
  const [playError, setPlayError] = useState(false);

  /** True while this bubble owns the native player. */
  const owns = useRef(false);

  const pending = !!message.pending;
  const unsent = !!message.failed;

  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onPlaybackProgress', p => {
        if (owns.current) setPosition(p.positionMs);
      }),
      onAudioEvent('onPlaybackStarted', p => {
        if (owns.current && p.durationMs > 0) setDuration(p.durationMs);
      }),
      onAudioEvent('onPlaybackEnd', () => {
        if (!owns.current) return;
        owns.current = false;
        setPlaying(false);
        setPosition(0);
      }),
      onAudioEvent('onPlaybackPaused', () => {
        if (owns.current) setPlaying(false);
      }),
      onAudioEvent('onPlaybackError', () => {
        if (!owns.current) return;
        owns.current = false;
        setPlaying(false);
        setPlayError(true);
      }),
    ];
    // Another bubble took the player: drop back to the start.
    const offActive = (id: string | null) => {
      if (id !== message.id && owns.current) {
        owns.current = false;
        setPlaying(false);
        setPosition(0);
      }
    };
    activeListeners.add(offActive);
    return () => {
      offs.forEach(off => off());
      activeListeners.delete(offActive);
    };
  }, [message.id]);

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

  const toggle = useCallback(async () => {
    if (pending || unsent) return;
    haptic('light');
    setPlayError(false);

    // Paused mid-note: continue where it stopped. The native player can be
    // gone without us knowing (audio focus loss, a system kill), so a failed
    // resume falls through to a fresh start instead of faking "playing".
    if (owns.current) {
      if (playing) {
        if (await pauseAudio()) setPlaying(false);
        return;
      }
      if (await resumeAudio()) {
        setPlaying(true);
        return;
      }
      owns.current = false;
    }

    setBusy(true);
    try {
      const source = message.localUri ?? (await voiceUrl(message.audioPath as string));
      await stopAudio();
      owns.current = true;
      notifyActive(message.id);
      setPosition(0);
      await playAudio(source);
      setPlaying(true);
    } catch {
      owns.current = false;
      notifyActive(null);
      setPlayError(true);
    } finally {
      setBusy(false);
    }
  }, [message.id, message.localUri, message.audioPath, pending, unsent, playing]);

  const ratio = duration > 0 ? Math.min(1, position / duration) : 0;
  const remaining = Math.max(0, duration - position);

  const label = pending
    ? 'Sending…'
    : unsent
    ? 'Tap to retry'
    : playError
    ? "Couldn't play"
    : playing
    ? formatDuration(remaining)
    : formatDuration(duration);

  return (
    <View style={styles.wrap}>
      <TouchableOpacity
        activeOpacity={0.8}
        onPress={() => {
          if (unsent && onRetry) onRetry(message);
          else toggle();
        }}
        style={[
          styles.play,
          mine ? styles.playMine : styles.playTheirs,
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
        <View style={styles.track}>
          <View style={[styles.trackFill, { width: `${Math.round(ratio * 100)}%` }]} />
          <View style={[styles.knob, { left: `${Math.round(ratio * 100)}%` }]} />
        </View>
        <View style={styles.footer}>
          <Text style={[styles.time, (unsent || playError) && styles.timeFailed]}>
            {label}
          </Text>
          <Text style={styles.mic}>🎙</Text>
        </View>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  wrap: { flexDirection: 'row', alignItems: 'center', width: 176, paddingVertical: 2 },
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
    backgroundColor: 'rgba(0, 229, 255, 0.16)',
    borderColor: colors.accent,
    ...glow(colors.accent, 8, 0.45),
  },
  playTheirs: {
    backgroundColor: 'rgba(34, 211, 238, 0.10)',
    borderColor: colors.borderGlow,
  },
  playFailed: { borderColor: colors.danger, backgroundColor: 'rgba(255, 77, 109, 0.10)' },
  playGlyph: { color: colors.accent, fontSize: 15, marginLeft: 2 },
  playGlyphFailed: { color: colors.danger, fontSize: 18, marginLeft: 0 },
  pause: { flexDirection: 'row' },
  pauseBar: { width: 3, height: 13, borderRadius: 1.5, backgroundColor: colors.accent, marginHorizontal: 2 },
  body: { flex: 1 },
  track: {
    height: 24,
    justifyContent: 'center',
  },
  trackFill: {
    position: 'absolute',
    left: 0,
    height: 3,
    borderRadius: 2,
    backgroundColor: colors.accent,
    ...glow(colors.accent, 6, 0.6),
  },
  knob: {
    position: 'absolute',
    width: 9,
    height: 9,
    borderRadius: 5,
    marginLeft: -4,
    backgroundColor: colors.accent,
    ...glow(colors.accent, 6, 0.8),
  },
  footer: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  time: { fontSize: 11, color: colors.subtext, letterSpacing: 0.4 },
  timeFailed: { color: colors.danger },
  mic: { fontSize: 10, opacity: 0.5 },
});
