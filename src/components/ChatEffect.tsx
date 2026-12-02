/**
 * Ambient chat effects — rain, snow, sparkles, floating hearts.
 *
 * Deliberately dependency free. Every particle animates only `transform` and
 * `opacity` through React Native's native driver, so the loops are driven by
 * the UI thread: incoming socket messages never fight the animation for the JS
 * thread, and a scrolling list stays smooth on older phones.
 *
 * The layer is decorative only. It is rendered behind the message list with
 * `pointerEvents="none"`, so taps, long presses and scrolling reach the bubbles
 * exactly as if it were not there.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AccessibilityInfo,
  Animated,
  Easing,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { withAlpha, type EffectChoice, type ThemeColors } from '../theme';

type LiveEffect = Exclude<EffectChoice, 'none'>;

type Particle = {
  id: string;
  /** Horizontal start, 0..1. */
  x: number;
  /** Loop duration at full speed, in ms. */
  duration: number;
  /** Where in its fall the particle starts, 0..1. Avoids an empty first second. */
  phase: number;
  size: number;
  /** Sideways drift, in px, at the midpoint of the fall. */
  drift: number;
  opacity: number;
  rotate: number;
};

/** Deterministic pseudo-random so a re-render never reshuffles the weather. */
function seeded(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

const COUNTS: Record<LiveEffect, number> = {
  rain: 46,
  snow: 26,
  sparkles: 22,
  hearts: 14,
};

const GLYPHS: Partial<Record<LiveEffect, string>> = {
  sparkles: '✦',
  hearts: '♥',
};

function buildParticles(effect: LiveEffect): Particle[] {
  const rand = seeded(effect.length * 7919 + effect.charCodeAt(0) * 131);
  return Array.from({ length: COUNTS[effect] }, (_, index) => {
    const r = rand();
    const sideways = effect === 'snow' || effect === 'hearts';
    return {
      id: `${effect}-${index}`,
      x: rand(),
      duration:
        effect === 'rain'
          ? 900 + rand() * 900
          : effect === 'snow'
            ? 5200 + rand() * 4200
            : effect === 'sparkles'
              ? 2200 + rand() * 2600
              : 6000 + rand() * 5000,
      phase: rand(),
      size:
        effect === 'rain'
          ? 10 + rand() * 10
          : effect === 'snow'
            ? 3 + rand() * 3.5
            : effect === 'sparkles'
              ? 8 + rand() * 8
              : 12 + rand() * 10,
      drift: sideways ? (r - 0.5) * 60 : (r - 0.5) * 10,
      opacity: 0.25 + rand() * 0.5,
      rotate: (rand() - 0.5) * 24,
    };
  });
}

/**
 * Colour that stays visible on both light and dark wallpapers.
 *
 * Rain used to be drawn in `text` at full strength, which on a photo wallpaper
 * read as small black dashes — like an artifact rather than weather. Rain and
 * snow are now translucent ink (rain fainter than snow), so both read as
 * particles instead of dead pixels on either scheme.
 */
function tintFor(effect: LiveEffect, colors: ThemeColors): string {
  if (effect === 'sparkles') return colors.accentHighlight;
  if (effect === 'hearts') return colors.primary;
  if (effect === 'rain') return withAlpha(colors.onSurface, 0.3);
  return withAlpha(colors.onSurface, 0.55);
}

function ParticleView({
  particle,
  effect,
  height,
  width,
  color,
  still,
}: {
  particle: Particle;
  effect: LiveEffect;
  height: number;
  width: number;
  color: string;
  still: boolean;
}) {
  const progress = useRef(new Animated.Value(particle.phase)).current;

  // Run one timing animation at a time and restart it on completion. This is
  // what lets each particle begin part-way through its fall: Animated.loop
  // would reset every particle to the top on each iteration.
  useEffect(() => {
    if (still || height <= 0) return;

    let cancelled = false;
    let first = true;

    const run = () => {
      const remaining = first ? particle.duration * (1 - particle.phase) : particle.duration;
      first = false;
      progress.setValue(0);
      Animated.timing(progress, {
        toValue: 1,
        duration: Math.max(1, remaining),
        easing: Easing.linear,
        useNativeDriver: true,
      }).start(({ finished }) => {
        if (finished && !cancelled) run();
      });
    };

    run();
    return () => {
      cancelled = true;
      progress.stopAnimation();
    };
  }, [height, particle.duration, particle.phase, progress, still]);

  const rising = effect === 'hearts';

  const translateY = progress.interpolate({
    inputRange: [0, 1],
    outputRange: rising ? [height + 40, -60] : [-60, height + 40],
  });
  const translateX = progress.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0, particle.drift, 0],
  });
  const opacity = progress.interpolate({
    inputRange: [0, 0.08, 0.85, 1],
    outputRange: [0, particle.opacity, particle.opacity, 0],
  });

  const glyph = GLYPHS[effect];

  return (
    <Animated.View
      style={[
        styles.particle,
        { left: particle.x * Math.max(width, 1), opacity },
        { transform: [{ translateY }, { translateX }] },
      ]}>
      {glyph ? (
        <Text style={{ color, fontSize: particle.size }}>{glyph}</Text>
      ) : effect === 'rain' ? (
        <View
          style={{
            width: 1.5,
            height: particle.size,
            borderRadius: 1,
            backgroundColor: color,
            transform: [{ rotate: `${particle.rotate}deg` }],
          }}
        />
      ) : (
        <View
          style={{
            width: particle.size,
            height: particle.size,
            borderRadius: particle.size / 2,
            backgroundColor: color,
          }}
        />
      )}
    </Animated.View>
  );
}

export default function ChatEffect({
  effect,
  colors,
}: {
  effect: EffectChoice;
  colors: ThemeColors;
}) {
  const window = useWindowDimensions();
  const [size, setSize] = useState({ width: window.width, height: window.height });
  const [still, setStill] = useState(false);

  // Respect the system "reduce motion" setting: the colours still apply, the
  // particles simply hold still.
  useEffect(() => {
    let alive = true;
    AccessibilityInfo.isReduceMotionEnabled()
      .then(value => {
        if (alive) setStill(value);
      })
      .catch(() => {});
    const sub = AccessibilityInfo.addEventListener('reduceMotionChanged', setStill);
    return () => {
      alive = false;
      sub?.remove?.();
    };
  }, []);

  const onLayout = useCallback((event: any) => {
    const { width, height } = event.nativeEvent.layout;
    setSize(previous =>
      Math.abs(previous.width - width) < 1 && Math.abs(previous.height - height) < 1
        ? previous
        : { width, height }
    );
  }, []);

  const active = effect !== 'none';
  const particles = useMemo(() => (active ? buildParticles(effect as LiveEffect) : []), [
    active,
    effect,
  ]);

  if (!active) return null;

  const color = tintFor(effect as LiveEffect, colors);

  return (
    <View style={styles.layer} pointerEvents="none" onLayout={onLayout}>
      {particles.map(particle => (
        <ParticleView
          key={particle.id}
          particle={particle}
          effect={effect as LiveEffect}
          height={size.height}
          width={size.width}
          color={color}
          still={still}
        />
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  layer: {
    position: 'absolute',
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    // Keep particles inside the chat area; Android does not clip children by
    // default, so without this the rain would paint over the header.
    overflow: 'hidden',
  },
  particle: {
    position: 'absolute',
    top: 0,
    alignItems: 'center',
    justifyContent: 'center',
  },
});
