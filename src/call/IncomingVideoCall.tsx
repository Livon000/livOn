/**
 * The full-screen answer screen for an incoming *video* call.
 *
 * Voice rings as a compact banner so it never yanks the user out of a screen;
 * a video call is different — the caller is asking for a face, so the app
 * shows a proper screen with the caller's photo and three honest choices:
 * accept with video, accept as voice only, or decline.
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

import { Avatar } from '../ui';
import { CALL_COLORS, brand } from '../theme';
import { useCallStore } from './callStore';
import { acceptIncoming, declineIncoming, declineWithMessage } from './callSignaling';
import { EndCallIcon, MicIcon, VideoIcon } from './icons';
import { getRingerMode } from '../notifications';

const VIBRATION_PATTERN = [0, 320, 420, 320, 420];

export default function IncomingVideoCall() {
  const insets = useSafeAreaInsets();
  const peer = useCallStore(s => s.peer);
  const status = useCallStore(s => s.phase);
  const pulse = useRef(new Animated.Value(0)).current;

  useEffect(() => {
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(pulse, {
          toValue: 1,
          duration: 1500,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(pulse, { toValue: 0, duration: 260, useNativeDriver: true }),
      ])
    );
    loop.start();

    // Same rule as the voice banner: a phone on silent must stay silent.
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
          // decorative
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
  }, [pulse]);

  const ringStyle = useMemo(
    () => ({
      transform: [
        { scale: pulse.interpolate({ inputRange: [0, 1], outputRange: [1, 1.55] }) },
      ],
      opacity: pulse.interpolate({ inputRange: [0, 0.75, 1], outputRange: [0.55, 0.16, 0] }),
    }),
    [pulse]
  );

  if (!peer) return null;

  return (
    <View
      style={[styles.root, { paddingTop: insets.top + 26, paddingBottom: insets.bottom + 26 }]}>
      <View style={styles.copy}>
        <Text style={styles.kicker}>INCOMING VIDEO CALL</Text>
        <Text style={styles.name} numberOfLines={1}>
          {peer.name}
        </Text>
        <Text style={styles.sub}>livOn · encrypted peer to peer</Text>
      </View>

      <View style={styles.avatarWrap}>
        <Animated.View style={[styles.sonar, ringStyle]} />
        <Avatar user={{ name: peer.name, phone: '', photoUrl: peer.photo ?? null }} size={140} glowRing />
      </View>

      <View style={styles.actions}>
        <Pressable
          onPress={() => void declineIncoming()}
          accessibilityRole="button"
          accessibilityLabel="Decline video call"
          style={({ pressed }) => [styles.big, styles.decline, pressed && styles.pressed]}>
          <EndCallIcon size={26} color="#fff" />
          <Text style={styles.bigLabel}>Decline</Text>
        </Pressable>

        <Pressable
          onPress={() => void acceptIncoming('video')}
          accessibilityRole="button"
          accessibilityLabel="Accept with video"
          style={({ pressed }) => [styles.answer, pressed && styles.pressed]}>
          <VideoIcon size={30} color="#04121A" />
        </Pressable>

        <Pressable
          onPress={() => void acceptIncoming('voice')}
          accessibilityRole="button"
          accessibilityLabel="Accept as voice only"
          style={({ pressed }) => [styles.big, styles.voice, pressed && styles.pressed]}>
          <MicIcon size={24} color={brand.mint} />
          <Text style={[styles.bigLabel, { color: brand.mint }]}>Voice only</Text>
        </Pressable>
      </View>

      <Pressable
        onPress={() => void declineWithMessage()}
        accessibilityRole="button"
        accessibilityLabel="Decline and send a message"
        style={styles.messageInstead}>
        <Text style={styles.messageInsteadText}>Message instead</Text>
      </Pressable>

      {status !== 'ringing' ? <Text style={styles.sub}>Connecting…</Text> : null}
    </View>
  );
}

const styles = StyleSheet.create({
  root: {
    flex: 1,
    backgroundColor: CALL_COLORS.surface,
    paddingHorizontal: 24,
    justifyContent: 'space-between',
  },
  copy: { alignItems: 'center', gap: 4 },
  kicker: { color: brand.mint, fontSize: 11, fontWeight: '800', letterSpacing: 2.4 },
  name: { color: CALL_COLORS.text, fontSize: 30, fontWeight: '700', marginTop: 6 },
  sub: { color: CALL_COLORS.subtext, fontSize: 12.5 },
  avatarWrap: { alignItems: 'center', justifyContent: 'center' },
  sonar: {
    position: 'absolute',
    width: 140,
    height: 140,
    borderRadius: 70,
    borderWidth: 1.5,
    borderColor: brand.mintEdge,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: 4,
  },
  big: {
    width: 96,
    height: 76,
    borderRadius: 24,
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    borderWidth: 1,
  },
  decline: { backgroundColor: 'rgba(255,90,114,0.16)', borderColor: CALL_COLORS.danger },
  voice: { backgroundColor: 'rgba(0,255,163,0.10)', borderColor: brand.mintEdge },
  bigLabel: { color: '#fff', fontSize: 11.5, fontWeight: '700' },
  answer: {
    width: 78,
    height: 78,
    borderRadius: 39,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: brand.mint,
    elevation: 8,
  },
  pressed: { opacity: 0.82, transform: [{ scale: 0.97 }] },
  messageInstead: { alignSelf: 'center', paddingVertical: 10, paddingHorizontal: 18 },
  messageInsteadText: { color: CALL_COLORS.subtext, fontSize: 13, fontWeight: '600' },
});
