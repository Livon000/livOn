import React from 'react';
import { StyleSheet, View } from 'react-native';

/**
 * The Neural Drop waveform: 32 neon bars standing in for the take's envelope.
 * Shared so a karaoke drop reads as the same media type as a voice note.
 */

/** Bars in the spectrum. Matches the 32 bins the recorder stores. */
export const BAR_COUNT = 32;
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
export const fallbackEnvelope = (id: string): number[] => {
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

/** Turns the recorder's raw bins into the 32 display bars. */
export const envelopeFromWaveform = (raw?: number[] | null, id = ''): number[] => {
  if (!raw || !raw.length) return fallbackEnvelope(id);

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
};

type Props = {
  /** One value per bar, 0..1. */
  values: number[];
  /** Played fraction, 0..1. */
  progress: number;
  playing?: boolean;
  /** Live output RMS, 0..1, so bars near the play head breathe. */
  level?: number;
  /** Analyser frame counter; advances the ripple. */
  phase?: number;
  /** Draw every bar in one colour (the reference's green waveform). */
  mono?: string;
};

export function NeonSpectrum({
  values,
  progress,
  playing = false,
  level = 0,
  phase = 0,
  mono,
}: Props) {
  /** Float position of the play head in bar units. */
  const head = Math.max(0, Math.min(1, progress)) * BAR_COUNT;

  return (
    <View style={styles.spectrum}>
      {values.map((value, i) => {
        const lit = i + 0.5 <= head;
        const hasProgress = head > 0;
        const dist = Math.abs(i + 0.5 - head);
        // Gaussian falloff around the play head: only the bars the audio is
        // touching right now react to the output level.
        const near = playing ? Math.exp(-(dist * dist) / 4.5) : 0;
        const ripple = 0.55 + 0.45 * Math.sin(phase + i * 0.7);
        const height = Math.min(
          36,
          BAR_MIN + value * (BAR_MAX - BAR_MIN) + near * level * ripple * 12
        );
        const color = mono ?? BAR_COLORS[i];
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
  );
}

const styles = StyleSheet.create({
  spectrum: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 38,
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
});
