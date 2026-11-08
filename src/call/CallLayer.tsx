/**
 * CallLayer — the full-screen Shadow Call overlay, mounted above the tab
 * navigator (UpdateGate pattern): one call at a time for the whole app.
 *
 * States from the store:
 *   ringing    → ProjectionSeal: black canvas, paired contracting rings, JOIN
 *   ringOut    → caller side of the seal, CANCEL until answered
 *   connecting → link-up note
 *   inCall     → ritual circle: two silhouettes on black + mic/hangup controls
 *   failed     → a short banner, then dismisses itself
 */
import React, { useEffect, useMemo, useState } from 'react';
import { Animated, Easing, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';

import { AvatarSilhouette } from './AvatarSilhouette';
import { useCallStore } from './callStore';
import { useSession } from '../SessionContext';
import {
  acceptIncoming,
  cancelRing,
  declineIncoming,
  dismissFailure,
  hangUp,
  toggleMute,
} from './callSignaling';
import { colors } from '../theme';

/* ── the seal (incoming) ─────────────────────────────────────────────── */

function SealRingPair({ expanding }: { expanding: boolean }) {
  const a = useMemo(() => new Animated.Value(0), []);
  useEffect(() => {
    const pulse = () =>
      Animated.sequence([
        Animated.timing(a, {
          toValue: 1,
          duration: 1400,
          easing: Easing.out(Easing.quad),
          useNativeDriver: true,
        }),
        Animated.timing(a, { toValue: 0, duration: 300, useNativeDriver: true }),
      ]);
    const loop = Animated.loop(pulse());
    loop.start();
    return () => loop.stop();
  }, [expanding, a]);

  const items: any[] = [a, Animated.modulo(Animated.add(a, 0.5), 1)];
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      {items.map((v, i) => (
        <AnimatedRing key={i} value={v} expanding={expanding} />
      ))}
    </View>
  );
}

function AnimatedRing({ value, expanding }: { value: any; expanding: boolean }) {
  const size = value.interpolate({
    inputRange: [0, 1],
    outputRange: [160, expanding ? 340 : 280],
    extrapolate: 'clamp',
  });
  const radius = value.interpolate({
    inputRange: [0, 1],
    outputRange: [80, expanding ? 170 : 140],
    extrapolate: 'clamp',
  });
  const opacity = value.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.5, 0.25, 0] });
  return (
    <Animated.View
      style={[
        styles.sealRing,
        {
          width: size,
          height: size,
          borderRadius: radius,
          opacity,
        },
      ]}
    />
  );
}

function SealActions({
  primary,
  primaryLabel,
  secondary,
  secondaryLabel,
}: {
  primary: () => void;
  primaryLabel: string;
  secondary: () => void;
  secondaryLabel: string;
}) {
  return (
    <View style={styles.actions}>
      <TouchableOpacity
        onPress={secondary}
        activeOpacity={0.7}
        hitSlop={{ top: 12, bottom: 12, left: 16, right: 16 }}>
        <Text style={styles.secondary}>{secondaryLabel}</Text>
      </TouchableOpacity>
      <TouchableOpacity
        onPress={primary}
        activeOpacity={0.7}
        hitSlop={{ top: 12, bottom: 12, left: 16, right: 16 }}>
        <LinearGradient colors={['#22D3EE', '#00B8D4']} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.primaryWrap}>
          <Text style={[styles.primary, { color: colors.bg }]}>{primaryLabel}</Text>
        </LinearGradient>
      </TouchableOpacity>
    </View>
  );
}

/* ── in-call canvas ─────────────────────────────────────────────────── */

function ritualDuration(startedAt: number | null): string {
  if (!startedAt) return '0:00';
  const total = Math.max(0, Math.round((Date.now() - startedAt) / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
}

function ShadowBodies({
  peerName,
  peerSeed,
  selfSeed,
  ringSize,
  incoming,
}: {
  peerName: string;
  peerSeed: string;
  selfSeed: string;
  ringSize: 'small' | 'large';
  incoming?: boolean;
}) {
  const peerLevel = useCallStore(s => s.peerLevel);
  const selfLevel = useCallStore(s => s.selfLevel);

  return (
    <View style={{ alignItems: 'center' }}>
      {/* Their shadow — the one you came to see. */}
      <View style={styles.bodyWrap}>
        <AvatarSilhouette
          seed={peerSeed}
          size={ringSize === 'large' ? 148 : 88}
          level={peerLevel}
          showRing
        />
        <Text style={styles.peerName}>{peerName}</Text>
      </View>

      {/* Your own echo, dim and below — presence without vanity. */}
      <View style={[styles.bodyWrap, { marginTop: 26 }]}>
        <AvatarSilhouette
          seed={selfSeed}
          size={ringSize === 'small' ? 104 : 76}
          level={selfLevel}
          showRing={false}
          style={{ opacity: incoming ? 0.82 : 0.6 }}
        />
        <Text style={styles.selfName}>you</Text>
      </View>
    </View>
  );
}

function Controls({ peerName }: { peerName: string }) {
  const { micMuted } = useCallStore();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(i);
  }, []);
  const startedAt = useCallStore.getState().startedAt;

  return (
    <View style={styles.controls}>
      <TouchableOpacity onPress={toggleMute} activeOpacity={0.7}>
        <Text style={[styles.muteBtn, micMuted && styles.muteBtnOn]}>
          {micMuted ? 'MUTED' : 'MIC ON'}
        </Text>
      </TouchableOpacity>
      <Text style={styles.duration}>{ritualDuration(startedAt)}{tick % 2 ? '' : ''}</Text>
      <TouchableOpacity onPress={hangUp} activeOpacity={0.75}>
        <LinearGradient
          colors={['rgba(255, 77, 109, 0.18)', 'rgba(255, 77, 109, 0.30)']}
          style={styles.hangupWrap}>
          <Text style={styles.hangup}>✕ END</Text>
        </LinearGradient>
      </TouchableOpacity>
      <Text style={styles.peerWhisper}>projected with {peerName}</Text>
    </View>
  );
}

/* ── the overlay ────────────────────────────────────────────────────── */

export default function CallLayer() {
  const { phase, peer, sessionId, error } = useCallStore();
  const { user } = useSession();
  const selfSeed = user?.id || 'self';

  // Failure banners dismiss themselves.
  useEffect(() => {
    if (phase !== 'failed') return;
    const t = setTimeout(() => void dismissFailure(), 2600);
    return () => clearTimeout(t);
  }, [phase, sessionId, error]);

  if (phase === 'idle') return null;

  return (
    <View style={styles.overlay}>
      {peer ? (
        <>
          <View style={styles.center}>
            {phase === 'inCall' ? (
              <ShadowBodies
                peerName={peer.name}
                peerSeed={peer.id}
                selfSeed={selfSeed}
                ringSize="large"
              />
            ) : phase === 'ringOut' ? (
              <ShadowBodies
                peerName={peer.name}
                peerSeed={peer.id}
                selfSeed={selfSeed}
                ringSize="small"
                incoming={false}
              />
            ) : phase === 'ringing' ? (
              <>
                <SealRingPair expanding />
                <ShadowBodies
                  peerName={peer.name}
                  peerSeed={peer.id}
                  selfSeed={selfSeed}
                  ringSize="small"
                  incoming
                />
              </>
            ) : (
              <Text style={styles.statusText}>
                {phase === 'connecting'
                  ? 'linking silhouettes…'
                  : error
                  ? error
                  : ''}
              </Text>
            )}
            <Text style={styles.phaseLabel}>
              {phase === 'ringOut'
                ? 'PROJECTING…'
                : phase === 'ringing'
                ? `${peer.name} IS PROJECTING TO YOU`
                : phase === 'connecting'
                ? 'OPENING THE LINK'
                : ''}
            </Text>
            {phase === 'failed' && error ? (
              <Text style={styles.errorText}>{error}</Text>
            ) : null}
          </View>

          {phase === 'ringing' || phase === 'ringOut' ? (
            <SealActions
              primary={phase === 'ringing' ? acceptIncoming : cancelRing}
              primaryLabel={phase === 'ringing' ? 'JOIN' : 'CANCEL'}
              secondary={phase === 'ringing' ? declineIncoming : cancelRing}
              secondaryLabel={phase === 'ringing' ? 'DISMISS' : ''}
            />
          ) : null}

          {phase === 'inCall' ? <Controls peerName={peer.name} /> : null}
        </>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  overlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(4, 6, 12, 0.97)',
    alignItems: 'center',
    justifyContent: 'center',
    zIndex: 100,
  },
  center: { alignItems: 'center', justifyContent: 'center', flex: 1 },
  sealRing: {
    position: 'absolute',
    borderWidth: 1.4,
    borderColor: colors.accent,
    top: '40%',
    left: 0,
  },
  bodyWrap: { alignItems: 'center' },
  peerName: {
    marginTop: 10,
    color: colors.text,
    fontSize: 16,
    fontWeight: '700',
    letterSpacing: 0.5,
    textShadowColor: colors.accent,
    textShadowRadius: 8,
  },
  selfName: { color: colors.subtext, fontSize: 11, letterSpacing: 2, marginTop: 6 },
  phaseLabel: {
    color: colors.accent,
    fontSize: 12,
    letterSpacing: 3,
    marginTop: 26,
    fontWeight: '700',
    textShadowColor: colors.accent,
    textShadowRadius: 10,
  },
  statusText: { color: colors.text, fontSize: 15, marginTop: 12 },
  errorText: {
    color: colors.danger,
    fontSize: 13,
    marginTop: 8,
    textAlign: 'center',
    paddingHorizontal: 30,
  },
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 24,
    paddingBottom: 80,
  },
  primaryWrap: { paddingHorizontal: 26, paddingVertical: 11, borderRadius: 30 },
  primary: { fontSize: 15, fontWeight: '800', letterSpacing: 3 },
  secondary: { color: colors.accent, fontSize: 14, letterSpacing: 2, fontWeight: '600' },
  controls: { alignItems: 'center', paddingBottom: 46, gap: 6 },
  muteBtn: {
    color: colors.subtext,
    fontSize: 12,
    letterSpacing: 2,
    borderWidth: 1,
    borderColor: colors.borderGlow,
    paddingHorizontal: 16,
    paddingVertical: 7,
    borderRadius: 20,
    overflow: 'hidden',
  },
  muteBtnOn: { color: colors.warning, borderColor: 'rgba(255, 176, 32, 0.5)' },
  duration: { color: colors.text, fontSize: 22, fontVariant: ['tabular-nums'], marginTop: 12 },
  hangupWrap: {
    marginTop: 14,
    paddingHorizontal: 22,
    paddingVertical: 11,
    borderRadius: 30,
    borderWidth: 1,
    borderColor: 'rgba(255, 77, 109, 0.55)',
  },
  hangup: { color: colors.danger, fontSize: 14, fontWeight: '800', letterSpacing: 2 },
  peerWhisper: { color: colors.subtext, fontSize: 11, letterSpacing: 1, marginTop: 10 },
});
