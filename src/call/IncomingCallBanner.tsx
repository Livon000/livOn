/**
 * IncomingCallBanner — the in-app "cyber HUD" shown when a call arrives while
 * the user already has livOn open.
 *
 * Android's system notification is what rings when the app is backgrounded or
 * killed (see LivonNotificationsModule). Inside the app we do not want a
 * system drop-down at all, so this banner slides in over whatever screen is
 * showing: obsidian glass, a 1.5px electric-cyan edge, a pulsing avatar ring,
 * crimson ✕ and a mint ✓ ANSWER pill. Tapping the body expands the full
 * call screen; the actions answer/decline without leaving the current screen.
 */
import React, { useEffect, useMemo, useRef } from 'react';
import {
  Animated,
  Easing,
  Pressable,
  StyleSheet,
  Text,
  Vibration,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { CALL_COLORS, initials, TYPOGRAPHY, useThemedStyles, withAlpha, type ResolvedTheme } from '../theme';
import { useCallStore } from './callStore';
import { acceptIncoming, declineIncoming, declineWithMessage } from './callSignaling';
import { EndCallIcon, MicIcon } from './icons';
import { getRingerMode } from '../notifications';

/** Ring cadence: wait, buzz, pause, buzz, pause — mirrors the native channel. */
const VIBRATION_PATTERN = [0, 300, 500, 300, 500];

export default function IncomingCallBanner({ onOpen }: { onOpen: () => void }) {
  const styles = useThemedStyles(makeStyles);
  const { peer, isCorom, peers } = useCallStore();
  const insets = useSafeAreaInsets();

  const slide = useRef(new Animated.Value(0)).current;
  const pulse = useRef(new Animated.Value(0)).current;

  // Slide in once, then keep the avatar sonar ticking.
  useEffect(() => {
    Animated.spring(slide, {
      toValue: 1,
      useNativeDriver: true,
      damping: 16,
      stiffness: 180,
      mass: 0.9,
    }).start();

    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1400,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, { toValue: 0, duration: 220, useNativeDriver: true }),
      ])
    );
    loop.start();

    // A call should never arrive silently just because the app is open — but
    // a phone on silent asked for exactly that, so honour the ringer mode.
    let cancelled = false;
    getRingerMode()
      .then(mode => {
        if (cancelled || mode === 'silent') return;
        Vibration.vibrate(VIBRATION_PATTERN, true);
      })
      .catch(() => {
        if (cancelled) return;
        try {
          Vibration.vibrate(VIBRATION_PATTERN, true);
        } catch {
          // vibration is decorative
        }
      });

    return () => {
      cancelled = true;
      loop.stop();
      try {
        Vibration.cancel();
      } catch {
        // best effort
      }
    };
  }, [slide, pulse]);

  const ringScale = pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.6] });
  const ringOpacity = pulse.interpolate({
    inputRange: [0, 0.75, 1],
    outputRange: [0.6, 0.18, 0],
  });

  const name = peer?.name ?? 'livOn';
  const label = isCorom ? 'COROM CALL' : 'NEURAL CALL';
  const subtitle = isCorom && peers.length > 1 ? `${peers.length} people` : 'livOn audio';

  const translateY = slide.interpolate({ inputRange: [0, 1], outputRange: [-110, 0] });

  const avatarStyle = useMemo(
    () => ({ borderColor: withAlpha(CALL_COLORS.accent, 0.55), shadowColor: CALL_COLORS.accent }),
    []
  );

  return (
    <Animated.View
      style={[
        styles.wrap,
        { top: insets.top + 8, opacity: slide, transform: [{ translateY }] },
      ]}>
      <Pressable
        onPress={onOpen}
        style={styles.banner}
        android_ripple={{ color: withAlpha(CALL_COLORS.accent, 0.08) }}>
        <View style={styles.avatarWrap}>
          <Animated.View
            style={[
              styles.sonar,
              { opacity: ringOpacity, transform: [{ scale: ringScale }] },
            ]}
          />
          <View style={[styles.avatar, avatarStyle]}>
            <Text style={styles.avatarText}>{initials(name)}</Text>
          </View>
        </View>

        <View style={styles.copy}>
          <Text style={styles.label} numberOfLines={1}>
            {label.toUpperCase()}
          </Text>
          <Text style={styles.name} numberOfLines={1}>
            {name}
          </Text>
          <Text style={styles.subtitle} numberOfLines={1}>
            {subtitle}
          </Text>
        </View>

        <View style={styles.actions}>
          <Pressable
            onPress={() => void declineWithMessage()}
            hitSlop={8}
            style={styles.messageBtn}
            accessibilityLabel="Decline and send a message">
            <Text style={styles.messageText}>MSG</Text>
          </Pressable>
          <Pressable
            onPress={() => void declineIncoming()}
            hitSlop={8}
            style={styles.decline}
            accessibilityLabel="Decline call">
            <EndCallIcon size={17} color={CALL_COLORS.danger} />
          </Pressable>
          <Pressable
            onPress={() => void acceptIncoming()}
            hitSlop={8}
            style={styles.answer}
            accessibilityLabel="Answer call">
            <MicIcon size={17} color={CALL_COLORS.success} />
          </Pressable>
        </View>
      </Pressable>
    </Animated.View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    wrap: {
      position: 'absolute',
      left: 12,
      right: 12,
      zIndex: 200,
    },
    banner: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: CALL_COLORS.panel,
      borderWidth: 1.5,
      borderColor: withAlpha(CALL_COLORS.accent, 0.55),
      borderRadius: 12,
      paddingVertical: 10,
      paddingHorizontal: 12,
      shadowColor: CALL_COLORS.accent,
      shadowOpacity: 0.35,
      shadowRadius: 18,
      shadowOffset: { width: 0, height: 6 },
      elevation: 14,
    },
    avatarWrap: { width: 52, height: 52, alignItems: 'center', justifyContent: 'center' },
    sonar: {
      position: 'absolute',
      width: 52,
      height: 52,
      borderRadius: 26,
      borderWidth: 1.5,
      borderColor: withAlpha(CALL_COLORS.accent, 0.55),
    },
    avatar: {
      width: 46,
      height: 46,
      borderRadius: 23,
      backgroundColor: colors.incoming,
      borderWidth: 1.5,
      alignItems: 'center',
      justifyContent: 'center',
      shadowOpacity: 0.5,
      shadowRadius: 10,
      shadowOffset: { width: 0, height: 0 },
      elevation: 8,
    },
    avatarText: { color: CALL_COLORS.text, fontSize: 17, fontWeight: '700' },
    copy: { flex: 1, minWidth: 0, marginLeft: 10, marginRight: 4 },
    label: { ...TYPOGRAPHY.label, color: CALL_COLORS.accent, fontSize: 9, letterSpacing: 1.4 },
    name: { ...TYPOGRAPHY.rowTitle, color: CALL_COLORS.text, marginTop: 2 },
    subtitle: { ...TYPOGRAPHY.caption, fontSize: 11.5, color: CALL_COLORS.subtext, marginTop: 1 },
    actions: { flexDirection: 'row', alignItems: 'center', gap: 6, marginLeft: 6 },
    decline: {
      height: 38,
      width: 38,
      paddingHorizontal: 0,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.2,
      borderColor: withAlpha(CALL_COLORS.danger, 0.7),
      backgroundColor: withAlpha(CALL_COLORS.danger, 0.14),
    },
    declineText: { ...TYPOGRAPHY.label, color: CALL_COLORS.danger, fontSize: 10, letterSpacing: 0.8 },
    messageBtn: {
      height: 38,
      paddingHorizontal: 9,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.2,
      borderColor: withAlpha(CALL_COLORS.accent, 0.55),
      backgroundColor: withAlpha(CALL_COLORS.accent, 0.10),
    },
    messageText: { ...TYPOGRAPHY.label, color: CALL_COLORS.accent, fontSize: 10, letterSpacing: 0.8 },
    answer: {
      height: 38,
      width: 38,
      paddingHorizontal: 0,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1.2,
      borderColor: withAlpha(CALL_COLORS.success, 0.7),
      backgroundColor: withAlpha(CALL_COLORS.success, 0.16),
    },
    answerText: { ...TYPOGRAPHY.label, color: CALL_COLORS.success, fontSize: 10, letterSpacing: 0.8 },
  });
