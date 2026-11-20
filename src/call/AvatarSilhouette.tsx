/**
 * AvatarSilhouette — the Shadow Call hologram, rendered procedurally.
 *
 * No camera input and no video track: the thing this feature exists to hide
 * (a face, a room) is simply never captured, let alone drawn. Layers, bottom
 * to top:
 *
 *   aura       — stacked glow discs, intensity driven by audio `level`
 *     body     — hooded silhouette in the member's own neon hue, translucent
 *   scanlines  — dark stripes sweeping up inside the body at ~12 px/s
 *   flicker    — faint value-noise brightness ticking 90–140 ms
 *   seat ring  — deterministic hue circle so each member "owns" a colour
 *
 * In M0 there is no live audio, so `speaking` (or an absent `level`) just
 * picks a tier: idle ember → mid glow. The call layer plugs real getStats()
 * audio levels into a single prop once M2 lands; the visual contract is
 * already finalised here.
 */
import React, { useEffect, useMemo, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { avatarColor, glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';

type Props = {
  /** Stable per-member string — normally the user id. Picks hue + ring. */
  seed: string;
  /** Square canvas edge. */
  size?: number;
  /** Live audio level 0..1. Drives the aura; omitted = idle ember. */
  level?: number;
  /** Tier chosen when there is no live level yet: true = mid glow. */
  speaking?: boolean;
  /** Draw the seat ring (the member's "owned" colour outline). */
  showRing?: boolean;
  style?: any;
};

/** How dark the flicker sweep ever gets (0 = never dims, 0.13 = barely). */
const FLICKER_MAX = 0.13;
/** Scanline sweep speed in px/s — deliberately slow, ritual-calm. */
const SCAN_SPEED = 12;

export function AvatarSilhouette({
  seed,
  size = 72,
  level,
  speaking,
  showRing = true,
  style,
}: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const color = avatarColor(seed);
  const d = useMemo(() => dims(size), [size]);

  // One animated 0..1 level drives every light in the hologram. The explicit
  // `level` prop wins; otherwise `speaking` picks the tier. EMA-smoothing ends
  // up in the caller (M2), so a single eased step here is enough.
  const target = clamp01(level ?? (speaking ? 0.55 : 0.12));
  const aura = useRef(new Animated.Value(target)).current;

  useEffect(() => {
    Animated.timing(aura, {
      toValue: target,
      duration: 260,
      easing: Easing.out(Easing.quad),
      useNativeDriver: true,
    }).start();
  }, [target, aura]);

  const auraOpacity = aura.interpolate({
    inputRange: [0, 0.3, 1],
    outputRange: [0.1, 0.38, 0.85],
    extrapolate: 'clamp',
  });
  const auraScale = aura.interpolate({
    inputRange: [0, 0.3, 1],
    outputRange: [0.96, 1.04, 1.18],
    extrapolate: 'clamp',
  });
  const fillOpacity = aura.interpolate({
    inputRange: [0, 0.5, 1],
    outputRange: [0, 0.1, 0.26],
    extrapolate: 'clamp',
  });

  // Idle sway: the projection breathes even when nothing else moves.
  const sway = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(sway, {
          toValue: 1,
          duration: 3000,
          easing: Easing.inOut(Easing.sin),
          useNativeDriver: true,
        }),
        Animated.timing(sway, { toValue: 0, duration: 3000, easing: Easing.inOut(Easing.sin), useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [sway]);
  const swayRotate = sway.interpolate({ inputRange: [0, 1], outputRange: ['-1.6deg', '1.6deg'] });

  // Flicker: projector-style value noise — a dark overlay whose opacity ticks
  // between 0 and FLICKER_MAX every 90–140 ms, never fully opaque.
  const dim = useRef(new Animated.Value(0)).current;
  const flickerTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    let stopped = false;
    const tick = () => {
      if (stopped) return;
      Animated.timing(dim, {
        toValue: Math.random() * FLICKER_MAX,
        duration: 70,
        useNativeDriver: true,
      }).start();
      flickerTimer.current = setTimeout(tick, 90 + Math.random() * 50);
    };
    tick();
    return () => {
      stopped = true;
      if (flickerTimer.current) clearTimeout(flickerTimer.current);
    };
  }, [dim]);

  // Scanlines sweep upward forever. One shared translate is reused by both
  // body shapes so the grid stays continuous across the hood/shoulder seam.
  const scan = useRef(new Animated.Value(0)).current;
  useEffect(() => {
    const loop = Animated.loop(
      Animated.timing(scan, {
        toValue: 1,
        duration: d.periodMs,
        easing: Easing.linear,
        useNativeDriver: true,
      })
    );
    loop.start();
    return () => loop.stop();
  }, [scan, d.periodMs]);

  return (
    <View style={[{ width: size, height: size }, style]}>
      {/* Aura — the outer light. Brightens and swells with the level. */}
      <Animated.View
        pointerEvents="none"
        style={[
          styles.aura,
          {
            width: d.aura,
            height: d.aura,
            borderRadius: d.aura / 2,
            left: (size - d.aura) / 2,
            top: (size - d.aura) / 2,
            backgroundColor: color,
            opacity: auraOpacity,
            transform: [{ scale: auraScale }],
            ...(glow(color, Math.max(16, size / 4), 0.7) as object),
          },
        ]}
      />

      {/* Seat ring — steady, faintly outlined; brightens as the level rises. */}
      {showRing ? (
        <>
          <View
            pointerEvents="none"
            style={{
              position: 'absolute',
              width: d.ring,
              height: d.ring,
              borderRadius: d.ring / 2,
              borderWidth: 1.4,
              borderColor: `${color}55`,
              left: (size - d.ring) / 2,
              top: (size - d.ring) / 2,
            }}
          />
          <Animated.View
            pointerEvents="none"
            style={{
              position: 'absolute',
              width: d.ring,
              height: d.ring,
              borderRadius: d.ring / 2,
              borderWidth: 1.4,
              borderColor: color,
              opacity: fillOpacity,
              left: (size - d.ring) / 2,
              top: (size - d.ring) / 2,
            }}
          />
        </>
      ) : null}

      {/* Body — hood over shoulders, breathing gently. */}
      <Animated.View
        style={{
          position: 'absolute',
          left: (size - d.bodyW) / 2,
          top: d.stackTop,
          width: d.bodyW,
          alignItems: 'center',
          transform: [{ rotate: swayRotate }],
        }}>
        {/* Hood */}
        <View
          style={{
            width: d.hoodW,
            height: d.hoodH,
            borderTopLeftRadius: d.hoodW / 2,
            borderTopRightRadius: d.hoodW / 2,
            borderBottomLeftRadius: d.hoodBase,
            borderBottomRightRadius: d.hoodBase,
            overflow: 'hidden',
            backgroundColor: 'rgba(9, 15, 26, 0.66)',
          }}>
          <LinearGradient
            style={asFill(hoodTint(color))}
            colors={['rgba(255,255,255,0.10)', 'rgba(255,255,255,0.0)']}
          />
          {/* Speech fill: a brighter wash that fades in with the level. */}
          <Animated.View
            pointerEvents="none"
            style={[asFill(color), { opacity: fillOpacity }]}
          />
          <Scanlines height={d.hoodH} gap={d.gap} scan={scan} offsetY={0} />
        </View>
        {/* Shoulders */}
        <View
          style={{
            width: d.bodyW,
            height: d.bodyH,
            marginTop: -2,
            borderTopLeftRadius: d.bodyW / 2.6,
            borderTopRightRadius: d.bodyW / 2.6,
            borderBottomLeftRadius: 6,
            borderBottomRightRadius: 6,
            overflow: 'hidden',
            backgroundColor: 'rgba(9, 15, 26, 0.6)',
          }}>
          <LinearGradient
            style={asFill(color)}
            colors={['rgba(255,255,255,0.07)', 'rgba(255,255,255,0.0)']}
          />
          <Animated.View pointerEvents="none" style={[asFill(color), { opacity: fillOpacity }]} />
          <Scanlines
            height={d.bodyH}
            gap={d.gap}
            scan={scan}
            offsetY={d.hoodH}
          />
        </View>
      </Animated.View>

      {/* Flicker — last layer, dims the whole hologram together. */}
      <Animated.View
        pointerEvents="none"
        style={[styles.dim, { opacity: dim }]}
      />
    </View>
  );
}

/* ── Helpers ─────────────────────────────────────────────────────────── */

function clamp01(v: number) {
  return Math.max(0, Math.min(1, v));
}

/** Positions inside the square for a given canvas edge. */
function dims(size: number) {
  const hoodW = size * 0.36;
  const hoodH = size * 0.42;
  const bodyW = size * 0.62;
  const bodyH = size * 0.4;
  const gap = Math.max(5, Math.round(size / 22));
  const stackTop = (size - (hoodH + bodyH)) / 2 - size * 0.02;
  return {
    hoodW,
    hoodH,
    hoodBase: Math.max(4, size * 0.05),
    bodyW,
    bodyH,
    stackTop,
    aura: size * 1.18,
    ring: size * 0.96,
    gap,
    periodMs: Math.round((gap / SCAN_SPEED) * 1000),
  };
}

/** Absolute-fill viewport (percentages rounded for `style` inputs). */
function asFill(color?: string) {
  return {
    position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0,
    ...(color ? { backgroundColor: color } : null),
  };
}

/** Hood's slightly lighter sheen, so the gradient tint differs per shape. */
function hoodTint(color: string) {
  return `${color}33`;
}

/**
 * One continuous stripe grid shared by both body shapes. Rows are spaced
 * `gap` apart; `offsetY` keeps hood and torso on the same absolute grid so
 * the sweep never looks like two disconnected effects.
 */
function Scanlines({
  height,
  gap,
  scan,
  offsetY,
}: {
  height: number;
  gap: number;
  scan: Animated.Value;
  offsetY: number;
}) {
  const mod = ((offsetY % gap) + gap) % gap;
  const rows = Math.ceil((height + gap * 3) / gap) + 1;
  const translateY = scan.interpolate({ inputRange: [0, 1], outputRange: [0, -gap] });
  return (
    <Animated.View
      pointerEvents="none"
      style={{
        position: 'absolute',
        left: 0,
        right: 0,
        top: -gap * 2,
        height: height + gap * 4,
        transform: [{ translateY }],
      }}>
      {Array.from({ length: rows + 2 }, (_, i) => {
        const top = i * gap - mod;
        if (top > height + gap || top < -gap) return null;
        return (
          <View
            key={i}
            style={{
              position: 'absolute',
              top,
              left: 0,
              right: 0,
              height: Math.max(1, Math.round(gap / 4)),
              backgroundColor: '#05070D',
              opacity: 0.38,
            }}
          />
        );
      })}
    </Animated.View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    aura: { position: 'absolute' },
    dim: { position: "absolute" as const, top: 0, left: 0, right: 0, bottom: 0, backgroundColor: '#05070D' },
  });
