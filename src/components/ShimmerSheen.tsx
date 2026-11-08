import React, { useEffect, useRef } from 'react';
import { Animated, Easing, StyleSheet, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

/**
 * A light beam that sweeps across a chat bubble on a loop.
 *
 * Runs entirely on the UI thread (`useNativeDriver` — native `translateX`),
 * so a screen full of shimmering bubbles stays at 60 FPS. The beam is clipped
 * by a mask that replicates the bubble's corner radii, so it can never bleed
 * outside the bubble, and `pointerEvents='none'` keeps long-press working.
 *
 * Render it as the LAST child of the bubble's background gradient so it sits
 * on top of everything inside the bubble.
 */

/** Beam width in dp. */
const STRIPE = 110;
/** Travel range so the beam fully enters and exits even a wide bubble. */
const ENTER = -(STRIPE + 30);
const EXIT = 470;

/** One pass across the bubble, then a dark pause before sweeping again. */
const SWEEP_MS = 2600;
const REST_MS = 1900;

/** Stable numeric hash so the start delay is even per message. */
const hashNumber = (value: string): number => {
  let h = 0;
  for (let i = 0; i < value.length; i++) h = (h * 31 + value.charCodeAt(i)) | 0;
  return Math.abs(h);
};

type Props = {
  /** Bubble side — determines which tail corner the clip replicates. */
  mine: boolean;
  /** Any stable string (message id) — staggers the sweeps across the screen. */
  seed: string;
};

export default function ShimmerSheen({ mine, seed }: Props) {
  const progress = useRef(new Animated.Value(0)).current;
  const anim = useRef<Animated.CompositeAnimation | null>(null);

  useEffect(() => {
    anim.current = Animated.sequence([
      // Unsynchronised start: bubbles begin their sweep at different times.
      Animated.delay((hashNumber(seed) % 12) * 260),
      Animated.loop(
        Animated.sequence([
          Animated.timing(progress, {
            toValue: 1,
            duration: SWEEP_MS,
            easing: Easing.inOut(Easing.ease),
            useNativeDriver: true,
          }),
          Animated.timing(progress, { toValue: 0, duration: 0, useNativeDriver: true }),
          Animated.delay(REST_MS),
        ])
      ),
    ]);
    anim.current.start();
    return () => {
      anim.current?.stop();
      anim.current = null;
    };
  }, [progress, seed]);

  return (
    <View
      pointerEvents="none"
      style={[StyleSheet.absoluteFill, styles.clip, mine ? styles.clipMine : styles.clipTheirs]}>
      <Animated.View style={[styles.stripe, { transform: [{ translateX: progress.interpolate({ inputRange: [0, 1], outputRange: [ENTER, EXIT] }) }] }]}>
        {/* Skew lives on a static child: skewX is not a native-driven property. */}
        <View style={StyleSheet.absoluteFill}>
          <LinearGradient
            colors={['rgba(255, 255, 255, 0)', 'rgba(198, 250, 255, 0.18)', 'rgba(255, 255, 255, 0)']}
            start={{ x: 0, y: 0.5 }}
            end={{ x: 1, y: 0.5 }}
            style={[StyleSheet.absoluteFill, styles.stripeSkew]}
          />
        </View>
      </Animated.View>
    </View>
  );
}

const styles = StyleSheet.create({
  // Mirrors the bubble's radii (see `bubble` / `bubbleMine` / `bubbleTheirs`).
  clip: {
    overflow: 'hidden',
    borderRadius: 14,
  },
  clipMine: { borderTopRightRadius: 3 },
  clipTheirs: { borderTopLeftRadius: 3 },
  stripe: {
    position: 'absolute',
    top: 0,
    left: 0,
    width: STRIPE,
    height: '100%',
  },
  stripeSkew: { transform: [{ skewX: '-20deg' }] },
});
