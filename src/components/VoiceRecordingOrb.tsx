import React, { useEffect, useRef } from 'react';
import {
  Animated,
  Easing,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { FONTS, glow, useThemeColors, useThemedStyles, withAlpha, type ResolvedTheme, useTheme } from '../theme';

interface VoiceRecordingOrbProps {
  /** Live duration of the recording in milliseconds */
  durationMs: number;
  /** Live audio amplitude level (0.0 to 1.0) */
  level?: number;
  /** Cancel and discard audio */
  onCancel: () => void;
  /** Finish and send audio */
  onSend: () => void;
  /** Optional custom animated image or video asset uri */
  orbAssetUri?: string;
}

export default function VoiceRecordingOrb({
  durationMs,
  level = 0,
  onCancel,
  onSend,
  orbAssetUri,
}: VoiceRecordingOrbProps) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  // Fade and slide entrance
  const enterAnim = useRef(new Animated.Value(0)).current;

  // Idle pulsating orb & blinking recording dot
  const idleScale = useRef(new Animated.Value(1)).current;
  const dotBlink = useRef(new Animated.Value(1)).current;

  // React to voice volume level
  const amplitudeScale = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    // Entrance animation
    Animated.spring(enterAnim, {
      toValue: 1,
      friction: 8,
      tension: 60,
      useNativeDriver: true,
    }).start();

    // Idle organic pulse loop
    const breathe = Animated.loop(
      Animated.sequence([
        Animated.timing(idleScale, {
          toValue: 1.07,
          duration: 1500,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
        Animated.timing(idleScale, {
          toValue: 1,
          duration: 1500,
          easing: Easing.inOut(Easing.ease),
          useNativeDriver: true,
        }),
      ])
    );

    // Blinking dot indicator
    const blink = Animated.loop(
      Animated.sequence([
        Animated.timing(dotBlink, {
          toValue: 0.2,
          duration: 520,
          useNativeDriver: true,
        }),
        Animated.timing(dotBlink, {
          toValue: 1,
          duration: 520,
          useNativeDriver: true,
        }),
      ])
    );

    breathe.start();
    blink.start();

    return () => {
      breathe.stop();
      blink.stop();
    };
  }, [enterAnim, idleScale, dotBlink]);

  // Spring orb scale in real-time with mic amplitude
  useEffect(() => {
    Animated.spring(amplitudeScale, {
      toValue: 1 + Math.min(level, 1) * 0.28,
      friction: 4,
      tension: 40,
      useNativeDriver: true,
    }).start();
  }, [level, amplitudeScale]);

  // Format mm:ss
  const totalSeconds = Math.floor(durationMs / 1000);
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  const formattedTime = `${String(minutes).padStart(2, '0')}:${String(seconds).padStart(2, '0')}`;

  const orbTransform = [
    {
      scale: Animated.multiply(idleScale, amplitudeScale),
    },
  ];

  return (
    <Animated.View
      style={[
        styles.floatingCard,
        {
          opacity: enterAnim,
          transform: [
            {
              translateY: enterAnim.interpolate({
                inputRange: [0, 1],
                outputRange: [40, 0],
              }),
            },
          ],
        },
      ]}>
      {/* 1. Header: RECORDING */}
      <View style={styles.headerRow}>
        <Animated.View style={[styles.recDot, { opacity: dotBlink }]} />
        <Text style={styles.headerText}>RECORDING</Text>
      </View>

      <Text style={styles.timer}>{formattedTime}</Text>

      {/* 2. Futuristic 3D Glossy Fluid Sphere */}
      <View style={styles.orbContainer}>
        {/* Outer glowing halo reacts to sound */}
        <Animated.View
          style={[
            styles.haloGlow,
            {
              transform: [{ scale: amplitudeScale }],
              opacity: 0.45 + Math.min(level, 1) * 0.45,
            },
          ]}
        />

        <Animated.View style={[styles.orbWrapper, { transform: orbTransform }]}>
          {orbAssetUri ? (
            <Image
              source={{ uri: orbAssetUri }}
              style={styles.orbImage}
              resizeMode="cover"
            />
          ) : (
            /* Multi-layer glowing fluid orb */
            <LinearGradient
              colors={[colors.accentHighlight, colors.primary, colors.surface, colors.background]}
              start={{ x: 0.15, y: 0.1 }}
              end={{ x: 0.85, y: 0.95 }}
              style={styles.defaultOrb}>
              {/* Glossy top specular reflection */}
              <View style={styles.specularGlare} />
              {/* Sci-fi cyan secondary ambient glow */}
              <View style={styles.innerCyanAura} />
            </LinearGradient>
          )}
        </Animated.View>
      </View>

      {/* Live frequency visualizer mini bars */}
      <View style={styles.frequencyRow}>
        {[0.4, 0.75, 1, 0.75, 0.4].map((multiplier, i) => (
          <View
            key={i}
            style={[
              styles.frequencyBar,
              {
                height: 4 + Math.round(level * 18 * multiplier),
              },
            ]}
          />
        ))}
      </View>

      <Text style={styles.subHint}>
        {level > 0.08 ? 'Transmitting audio...' : 'Speak into microphone'}
      </Text>

      {/* 3. Action HUD Controls */}
      <View style={styles.controlPanel}>
        {/* Cancel button */}
        <TouchableOpacity
          style={[styles.circleBtn, styles.cancelBtn]}
          onPress={onCancel}
          activeOpacity={0.75}>
          <Text style={styles.cancelText}>✕</Text>
        </TouchableOpacity>

        {/* Live Mic Active Indicator */}
        <View style={[styles.circleBtn, styles.micActiveBtn]}>
          <Text style={styles.micEmoji}>🎙️</Text>
        </View>

        {/* Send button */}
        <TouchableOpacity
          style={styles.circleBtn}
          onPress={onSend}
          activeOpacity={0.8}>
          <LinearGradient
            colors={gradients.cta}
            start={{ x: 0, y: 0 }}
            end={{ x: 1, y: 1 }}
            style={styles.sendGradient}>
            <Text style={styles.sendIcon}>✓</Text>
          </LinearGradient>
        </TouchableOpacity>
      </View>
    </Animated.View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    floatingCard: {
      position: 'absolute',
      bottom: 95,
      left: 20,
      right: 20,
      backgroundColor: colors.panel,
      borderColor: withAlpha(colors.accent, 0.45),
      borderWidth: 1,
      borderRadius: 28,
      paddingVertical: 20,
      paddingHorizontal: 20,
      alignItems: 'center',
      zIndex: 99,
      ...glow(colors.accent, 22, 0.35),
    },
    headerRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginBottom: 4,
    },
    recDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.danger,
      ...glow(colors.danger, 10, 0.9),
    },
    headerText: {
      fontFamily: FONTS.regular,
      color: colors.text,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 2.2,
    },
    timer: {
      fontFamily: FONTS.regular,
      fontSize: 22,
      color: colors.text,
      fontWeight: '300',
      letterSpacing: 1.5,
      marginBottom: 16,
      fontVariant: ['tabular-nums'],
    },
    orbContainer: {
      width: 160,
      height: 160,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 14,
    },
    haloGlow: {
      position: 'absolute',
      width: 140,
      height: 140,
      borderRadius: 70,
      backgroundColor: colors.accent,
      ...glow(colors.accent, 28, 0.6),
    },
    orbWrapper: {
      width: 136,
      height: 136,
      borderRadius: 68,
      overflow: 'hidden',
      backgroundColor: colors.panelAlt,
      borderWidth: 1.5,
      borderColor: withAlpha(colors.accent, 0.55),
    },
    orbImage: {
      width: '100%',
      height: '100%',
    },
    defaultOrb: {
      width: '100%',
      height: '100%',
      position: 'relative',
      justifyContent: 'center',
      alignItems: 'center',
    },
    specularGlare: {
      position: 'absolute',
      top: 14,
      left: 22,
      width: 42,
      height: 22,
      borderRadius: 18,
      backgroundColor: 'rgba(255, 255, 255, 0.42)',
      transform: [{ rotate: '-28deg' }],
    },
    innerCyanAura: {
      position: 'absolute',
      bottom: 12,
      right: 18,
      width: 48,
      height: 48,
      borderRadius: 24,
      backgroundColor: 'rgba(0, 229, 255, 0.28)',
    },
    frequencyRow: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 4,
      height: 20,
      marginBottom: 6,
    },
    frequencyBar: {
      width: 3,
      borderRadius: 2,
      backgroundColor: colors.accent,
    },
    subHint: {
      fontFamily: FONTS.regular,
      color: colors.subtext,
      fontSize: 12,
      letterSpacing: 0.4,
      marginBottom: 18,
    },
    controlPanel: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 22,
    },
    circleBtn: {
      width: 48,
      height: 48,
      borderRadius: 24,
      justifyContent: 'center',
      alignItems: 'center',
    },
    cancelBtn: {
      backgroundColor: withAlpha(colors.danger, 0.16),
      borderWidth: 1,
      borderColor: withAlpha(colors.danger, 0.4),
    },
    cancelText: {
      fontFamily: FONTS.regular,
      color: colors.danger,
      fontSize: 16,
      fontWeight: '700',
    },
    micActiveBtn: {
      backgroundColor: withAlpha(colors.accent, 0.22),
      borderWidth: 1.5,
      borderColor: colors.purple,
      ...glow(colors.purple, 12, 0.6),
    },
    micEmoji: {
      fontSize: 20,
    },
    sendGradient: {
      width: 48,
      height: 48,
      borderRadius: 24,
      justifyContent: 'center',
      alignItems: 'center',
      ...glow(colors.accent, 14, 0.6),
    },
    sendIcon: {
      color: '#05070D',
      fontSize: 20,
      fontWeight: '800',
    },
  });
