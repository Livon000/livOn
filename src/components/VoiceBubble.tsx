import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
  /** Re-upload a note whose first attempt failed. */
  onRetry?: (message: Message) => void;
};

/** Bars in the spectrum. Matches the 32 bins the recorder stores. */
const BAR_COUNT = 32;
const BAR_MIN = 5;
const BAR_MAX = 24;
const BAR_W = 3;
const BAR_GAP = 2;

/** Cyan -> toxic green -> hot magenta, sampled once. */
const hslToRgb = (h: number, s: number, l: number) => {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const hp = ((((h % 360) + 360) % 360) / 60);
  const x = c * (1 - Math.abs((hp % 2) - 1));
  let r = 0;
  let g = 0;
  let b = 0;
  if (hp < 1) [r, g, b] = [c, x, 0];
  else if (hp < 2) [r, g, b] = [x, c, 0];
  else if (hp < 3) [r, g, b] = [0, c, x];
  else if (hp < 4) [r, g, b] = [0, x, c];
  else if (hp < 5) [r, g, b] = [x, 0, c];
  else [r, g, b] = [c, 0, x];
  const m = l - c / 2;
  const to = (v: number) => Math.round((v + m) * 255);
  return `rgb(${to(r)}, ${to(g)}, ${to(b)})`;
};

/**
 * Hue ramp cyan -> toxic green -> hot magenta. Interpolating in RGB would pass
 * through grey halfway along the row, which kills the neon; walking the hue
 * instead keeps every bar saturated.
 */
const neon = (t: number) => {
  const c = Math.max(0, Math.min(1, t));
  const hue =
    c < 0.45 ? 187 + (137 - 187) * (c / 0.45) : 137 + (320 - 137) * ((c - 0.45) / 0.55);
  return hslToRgb(hue, 1, 0.6);
};

const BAR_COLORS = Array.from({ length: BAR_COUNT }, (_, i) => neon(i / (BAR_COUNT - 1)));

/**
 * Notes recorded before the envelope existed (or a take the mic captured as
 * silence) still deserve a shape. A hash of the message id spreads stable,
 * deterministic bars so no two bubbles look identical.
 */
const fallbackEnvelope = (id: string): number[] => {
  let seed = 0;
  for (let i = 0; i < id.length; i++) seed = (seed * 31 + id.charCodeAt(i)) % 233280;
  return Array.from({ length: BAR_COUNT }, (_, i) => {
    seed = (seed * 9301 + 49297) % 233280;
    const r = seed / 233280;
    // A gentle arch keeps the row from looking like noise.
    const arch = 0.45 + 0.55 * Math.sin(((i + 1) / (BAR_COUNT + 1)) * Math.PI);
    return 0.18 + 0.5 * r * arch;
  });
};

export function VoiceBubble({ message, mine, onRetry }: Props) {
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
        if (owns.current) setPosition(p.positionMs);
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

    setBusy(true);
    try {
      const source = message.localUri ?? (await voiceUrl(message.audioPath as string));
      await stopAudio();
      owns.current = true;
      notifyActive(message.id);
      setPosition(0);
      resetLevel();
      await playAudio(source);
      setPlaying(true);
    } catch {
      owns.current = false;
      notifyActive(null);
      setPlayError(true);
    } finally {
      setBusy(false);
    }
  }, [message.id, message.localUri, message.audioPath, pending, unsent, playing, resetLevel]);

  const envelope = useMemo(() => {
    const raw = message.waveform;
    if (!raw || !raw.length) return fallbackEnvelope(message.id);

    const out: number[] = [];
    for (let i = 0; i < BAR_COUNT; i++) {
      const start = Math.floor((i * raw.length) / BAR_COUNT);
      const end = Math.max(start + 1, Math.floor(((i + 1) * raw.length) / BAR_COUNT));
      let sum = 0;
      let n = 0;
      for (let j = start; j < end && j < raw.length; j++) {
        sum += Math.abs(Number(raw[j]) || 0);
        n++;
      }
      out.push(Math.max(0, Math.min(1, n ? sum / n / 100 : 0)));
    }
    return out;
  }, [message.id, message.waveform]);

  const ratio = duration > 0 ? Math.min(1, position / duration) : 0;
  const remaining = Math.max(0, duration - position);
  /** Float position of the play head in bar units. */
  const head = ratio * BAR_COUNT;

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
        <View style={styles.spectrum}>
          {envelope.map((value, i) => {
            const lit = i + 0.5 <= head;
            const hasProgress = head > 0;
            const dist = Math.abs(i + 0.5 - head);
            // Gaussian falloff around the play head: only the bars the audio is
            // touching right now react to the output level.
            const near = playing ? Math.exp(-(dist * dist) / 4.5) : 0;
            const ripple = 0.55 + 0.45 * Math.sin(phase.current + i * 0.7);
            const height = Math.min(
              36,
              BAR_MIN + value * (BAR_MAX - BAR_MIN) + near * level * ripple * 12
            );
            const color = BAR_COLORS[i];
            const halo = playing && near > 0.45;
            return (
              <View key={i} style={styles.barSlot}>
                {halo ? (
                  <View
                    style={[
                      styles.halo,
                      {
                        height: height + 4,
                        backgroundColor: color,
                        opacity: 0.24 * near,
                      },
                    ]}
                  />
                ) : null}
                <View
                  style={[
                    styles.bar,
                    {
                      height,
                      backgroundColor: color,
                      opacity: playing ? (lit ? 1 : 0.26) : hasProgress ? (lit ? 0.95 : 0.26) : 0.8,
                    },
                  ]}
                />
              </View>
            );
          })}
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

const styles = StyleSheet.create({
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
    backgroundColor: 'rgba(0, 229, 255, 0.16)',
    borderColor: colors.accent,
    ...glow(colors.accent, 8, 0.45),
  },
  playTheirs: {
    backgroundColor: 'rgba(34, 211, 238, 0.10)',
    borderColor: colors.borderGlow,
  },
  playHot: {
    borderColor: '#39FF88',
    backgroundColor: 'rgba(57, 255, 136, 0.14)',
    ...glow('#39FF88', 10, 0.5),
  },
  playFailed: { borderColor: colors.danger, backgroundColor: 'rgba(255, 77, 109, 0.10)' },
  playGlyph: { color: colors.accent, fontSize: 15, marginLeft: 2 },
  playGlyphFailed: { color: colors.danger, fontSize: 18, marginLeft: 0 },
  pause: { flexDirection: 'row' },
  pauseBar: { width: 3, height: 13, borderRadius: 1.5, backgroundColor: '#39FF88', marginHorizontal: 2 },
  body: { flex: 1 },
  spectrum: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 38,
    marginLeft: 2,
  },
  barSlot: {
    width: BAR_W,
    height: 38,
    marginRight: BAR_GAP,
    alignItems: 'center',
    justifyContent: 'center',
  },
  halo: {
    position: 'absolute',
    width: BAR_W + 3,
    borderRadius: 3,
  },
  bar: { width: BAR_W, borderRadius: 2 },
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
    color: '#39FF88',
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
