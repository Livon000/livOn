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
import {
  Alert,
  Animated,
  Easing,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { AvatarSilhouette } from './AvatarSilhouette';
import IncomingCallBanner from './IncomingCallBanner';
import IncomingVideoCall from './IncomingVideoCall';
import VideoCallScreen from './VideoCallScreen';
import { useCallStore, type CallPeer } from './callStore';
import { navigationRef } from '../navigation/navigationRef';
import { useSession } from '../SessionContext';
import {
  acceptIncoming,
  cancelRing,
  declineIncoming,
  dismissFailure,
  hangUp,
  inviteToCall,
  requestVideoUpgrade,
  respondVideoUpgrade,
  startCall,
  toggleMute,
  toggleSpeaker,
} from './callSignaling';
import { canRequestUpgrade } from './callMachine';
import { CALL_COLORS, FONTS, brand, useThemeColors, useThemedStyles, withAlpha, type ResolvedTheme } from '../theme';
import { api } from '../api';
import { useChatStore } from '../chatStore';

/* ── the seal (incoming) ─────────────────────────────────────────────── */

function SealRingPair({ expanding }: { expanding: boolean }) {
  const styles = useThemedStyles(makeStyles);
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
    <View style={[StyleSheet.absoluteFill, styles.sealStage]} pointerEvents="none">
      {items.map((v, i) => (
        <AnimatedRing key={i} value={v} expanding={expanding} />
      ))}
    </View>
  );
}

function AnimatedRing({ value, expanding }: { value: any; expanding: boolean }) {
  const styles = useThemedStyles(makeStyles);
  // Native-driven animations can only touch transform/opacity, so animate a
  // scale on a fixed-size ring instead of interpolating width/height.
  const maxSize = expanding ? 340 : 280;
  const minScale = 160 / maxSize;
  const scale = value.interpolate({
    inputRange: [0, 1],
    outputRange: [minScale, 1],
    extrapolate: 'clamp',
  });
  const opacity = value.interpolate({ inputRange: [0, 0.7, 1], outputRange: [0.5, 0.25, 0] });
  return (
    <Animated.View
      style={[
        styles.sealRing,
        {
          width: maxSize,
          height: maxSize,
          borderRadius: maxSize / 2,
          opacity,
          transform: [{ scale }],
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
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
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
        <LinearGradient colors={[CALL_COLORS.accent, colors.link]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 0 }} style={styles.primaryWrap}>
          <Text style={[styles.primary, { color: CALL_COLORS.surface }]}>{primaryLabel}</Text>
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

/** Bar heights at rest and while a call is live. */
const WAVE_IDLE = [12, 18, 26, 16, 30, 22, 14];
const WAVE_LIVE = [24, 40, 54, 34, 60, 44, 28];

/**
 * The "Neural Drop" bridge — a miniature equalizer sitting between the two
 * silhouettes. Each bar loops on its own offset so the ramp reads as a wave
 * travelling mint → cyan → violet, and the whole thing swells with the louder
 * of the two audio levels. Native-driven: only `scaleY` and `opacity` animate.
 */
function NeuralWave({ active, level }: { active: boolean; level: number }) {
  const styles = useThemedStyles(makeStyles);
  const bars = useMemo(
    () => WAVE_IDLE.map(() => new Animated.Value(0)),
    []
  );

  useEffect(() => {
    const loops = bars.map((v, i) =>
      Animated.loop(
        Animated.sequence([
          Animated.timing(v, {
            toValue: 1,
            duration: 380 + i * 65,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
          Animated.timing(v, {
            toValue: 0,
            duration: 420 + i * 45,
            easing: Easing.inOut(Easing.quad),
            useNativeDriver: true,
          }),
        ])
      )
    );
    loops.forEach(l => l.start());
    return () => loops.forEach(l => l.stop());
  }, [bars]);

  // Voice makes the whole ramp taller; silence keeps a calm idle shimmer.
  const amp = Math.min(1, 0.45 + Math.max(0, Math.min(1, level)) * 1.4);

  return (
    <View style={styles.waveBridge} pointerEvents="none">
      {bars.map((v, i) => (
        <Animated.View
          key={i}
          style={{
            width: 4,
            borderRadius: 2,
            height: active ? WAVE_LIVE[i] : WAVE_IDLE[i],
            backgroundColor: brand.wave[i],
            opacity: active ? 0.95 : 0.3,
            transform: [
              {
                scaleY: v.interpolate({
                  inputRange: [0, 1],
                  outputRange: [0.35 + amp * 0.2, 0.75 + amp * 0.25],
                }),
              },
            ],
          }}
        />
      ))}
    </View>
  );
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
  const styles = useThemedStyles(makeStyles);
  const peerLevels = useCallStore(s => s.peerLevels);
  const peerLevel = peerLevels[peerSeed] ?? 0;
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

      {/* The link itself, drawn as the brand's tri-colour equalizer. */}
      <NeuralWave active={ringSize === 'large'} level={Math.max(peerLevel, selfLevel)} />

      {/* Your own echo, dim and below — presence without vanity. */}
      <View style={[styles.bodyWrap, { marginTop: 18 }]}>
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

function Controls({
  peerName,
  coromLabel,
  onInvite,
  onGame,
  onVideo,
}: {
  peerName: string;
  coromLabel?: string | null;
  /** Present only for the person who placed the call (the mesh host). */
  onInvite?: () => void;
  /** Opens the Donkey table and collapses the call into a floating bar. */
  onGame?: () => void;
  /** Voice → video: only offered on a 1:1 voice call. */
  onVideo?: () => void;
}) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { micMuted, speakerOn } = useCallStore();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const i = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(i);
  }, []);
  const startedAt = useCallStore.getState().startedAt;

  return (
    <View style={styles.controls}>
      <View style={styles.controlRow}>
        <TouchableOpacity
          onPress={toggleMute}
          activeOpacity={0.75}
          style={[styles.cyberPill, !micMuted && styles.cyberPillMint]}>
          <View
            style={[
              styles.pillDot,
              { backgroundColor: micMuted ? colors.warning : brand.mint },
            ]}
          />
          <Text style={[styles.pillText, !micMuted && { color: brand.mint }]}>
            {micMuted ? 'MIC OFF' : 'MIC ON'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={toggleSpeaker}
          activeOpacity={0.75}
          style={[styles.cyberPill, speakerOn && styles.cyberPillCyan]}>
          <View
            style={[
              styles.pillDot,
              { backgroundColor: speakerOn ? brand.cyan : CALL_COLORS.subtext },
            ]}
          />
          <Text style={[styles.pillText, speakerOn && { color: brand.cyan }]}>
            {speakerOn ? 'SPEAKER ON' : 'SPEAKER OFF'}
          </Text>
        </TouchableOpacity>
        {onInvite ? (
          <TouchableOpacity
            onPress={onInvite}
            activeOpacity={0.75}
            style={[styles.cyberPill, styles.cyberPillViolet]}>
            <View style={[styles.pillDot, { backgroundColor: brand.violet }]} />
            <Text style={[styles.pillText, { color: brand.violet }]}>INVITE</Text>
          </TouchableOpacity>
        ) : null}
        {onVideo ? (
          <TouchableOpacity
            onPress={onVideo}
            activeOpacity={0.75}
            style={[styles.cyberPill, styles.cyberPillCyan]}
            accessibilityRole="button"
            accessibilityLabel="Ask to switch this call to video">
            <View style={[styles.pillDot, { backgroundColor: brand.cyan }]} />
            <Text style={[styles.pillText, { color: brand.cyan }]}>VIDEO</Text>
          </TouchableOpacity>
        ) : null}
        {onGame ? (
          <TouchableOpacity
            onPress={onGame}
            activeOpacity={0.75}
            style={[styles.cyberPill, styles.cyberPillMint]}>
            <View style={[styles.pillDot, { backgroundColor: brand.mint }]} />
            <Text style={[styles.pillText, { color: brand.mint }]}>GAME</Text>
          </TouchableOpacity>
        ) : null}
      </View>
      <Text style={styles.duration}>{ritualDuration(startedAt)}{tick % 2 ? '' : ''}</Text>
      <TouchableOpacity onPress={hangUp} activeOpacity={0.75}>
        <LinearGradient
          colors={[withAlpha(CALL_COLORS.danger, 0.18), withAlpha(CALL_COLORS.danger, 0.30)]}
          style={styles.hangupWrap}>
          <Text style={styles.hangup}>✕ END</Text>
        </LinearGradient>
      </TouchableOpacity>
      <Text style={styles.peerWhisper}>{coromLabel ?? `projected with ${peerName}`}</Text>
    </View>
  );
}

/**
 * The live call, reduced to a floating bar so another screen (the Donkey
 * table) can own the canvas. Audio keeps running — the WebRTC mesh never
 * depended on this overlay being visible.
 */
function MiniCallBar() {
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const {
    micMuted,
    startedAt,
    isCorom,
    coromName,
    peers,
    peer,
    setCall,
  } = useCallStore();
  const [, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick(t => t + 1), 1000);
    return () => clearInterval(timer);
  }, []);

  const label = isCorom
    ? coromName
      ? `COROM · ${coromName}`
      : `COROM · ${peers.length} ON CALL`
    : `LIVE · ${peer?.name ?? 'CALL'}`;

  return (
    <View style={[styles.miniHost, { top: insets.top + 6 }]} pointerEvents="box-none">
      <View style={styles.miniBar}>
        <View style={styles.miniDot} />
        <Text numberOfLines={1} style={styles.miniLabel}>
          {label}
        </Text>
        <Text style={styles.miniTime}>{ritualDuration(startedAt)}</Text>
        <TouchableOpacity onPress={toggleMute} hitSlop={8}>
          <Text style={[styles.miniAction, !micMuted && { color: brand.mint }]}>
            {micMuted ? 'MIC OFF' : 'MIC ON'}
          </Text>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => setCall({ minimized: false })}
          hitSlop={8}>
          <Text style={styles.miniOpen}>OPEN</Text>
        </TouchableOpacity>
        <TouchableOpacity onPress={hangUp} hitSlop={8}>
          <Text style={styles.miniEnd}>✕</Text>
        </TouchableOpacity>
      </View>
    </View>
  );
}

/** Corom calls show every remote silhouette as an equal presence. */
function CoromBodies({ peers, selfSeed }: { peers: CallPeer[]; selfSeed: string }) {
  const styles = useThemedStyles(makeStyles);
  const peerLevels = useCallStore(s => s.peerLevels);
  const selfLevel = useCallStore(s => s.selfLevel);

  return (
    <View style={styles.coromWrap}>
      <View style={styles.coromGrid}>
        {peers.map(p => (
          <View key={p.id} style={styles.coromCell}>
            <AvatarSilhouette
              seed={p.id}
              size={84}
              level={peerLevels[p.id] ?? 0}
              showRing
            />
            <Text style={styles.coromName} numberOfLines={1}>
              {p.name}
            </Text>
          </View>
        ))}
      </View>
      <View style={[styles.bodyWrap, { marginTop: 22 }]}>
        <AvatarSilhouette
          seed={selfSeed}
          size={62}
          level={selfLevel}
          showRing={false}
          style={{ opacity: 0.6 }}
        />
        <Text style={styles.selfName}>you</Text>
      </View>
    </View>
  );
}

/**
 * In-call people picker. The call overlay covers the whole app, so the list
 * lives inside it instead of on a pushed screen. Recent chats come first,
 * then everyone else; the caller can tick several people and ring them all.
 */
function InviteSheet({
  exclude,
  onClose,
  onInvite,
}: {
  exclude: string[];
  onClose: () => void;
  onInvite: (peers: CallPeer[]) => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const chats = useChatStore(s => s.chats);
  const [people, setPeople] = useState<CallPeer[]>([]);
  const [q, setQ] = useState('');
  const [picked, setPicked] = useState<Record<string, CallPeer>>({});

  useEffect(() => {
    let alive = true;
    api
      .users('')
      .then(res => {
        if (!alive) return;
        setPeople(
          res.users.map(u => ({
            id: u.id,
            name: u.name?.trim() || u.phone || u.email || 'livOn',
          }))
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);

  const rows = useMemo(() => {
    const seen = new Set(exclude);
    const out: CallPeer[] = [];
    const add = (peer: CallPeer) => {
      if (!peer?.id || seen.has(peer.id)) return;
      seen.add(peer.id);
      out.push(peer);
    };
    // The chat list first: the people already in your conversations.
    chats.forEach(c =>
      add({
        id: c.user.id,
        name: c.user.name?.trim() || c.user.phone || c.user.email || 'livOn',
      })
    );
    people.forEach(add);
    const needle = q.trim().toLowerCase();
    return needle ? out.filter(p => p.name.toLowerCase().includes(needle)) : out;
  }, [chats, exclude, people, q]);

  const count = Object.keys(picked).length;

  const toggle = (peer: CallPeer) =>
    setPicked(prev => {
      const next = { ...prev };
      if (next[peer.id]) delete next[peer.id];
      else next[peer.id] = peer;
      return next;
    });

  return (
    <View style={styles.inviteSheet}>
      <View style={styles.inviteHeader}>
        <Text style={styles.inviteTitle}>ADD TO CALL</Text>
        <TouchableOpacity
          onPress={onClose}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Text style={styles.inviteClose}>✕</Text>
        </TouchableOpacity>
      </View>
      <TextInput
        style={styles.inviteSearch}
        value={q}
        onChangeText={setQ}
        placeholder="Search chats or people"
        placeholderTextColor={CALL_COLORS.subtext}
      />
      <ScrollView style={styles.inviteList} contentContainerStyle={styles.inviteListContent}>
        {rows.map(peer => (
          <TouchableOpacity
            key={peer.id}
            style={styles.inviteRow}
            onPress={() => toggle(peer)}
            activeOpacity={0.7}>
            <AvatarSilhouette seed={peer.id} size={40} showRing={false} />
            <Text style={styles.inviteName} numberOfLines={1}>
              {peer.name}
            </Text>
            <Text
              style={[styles.inviteMark, picked[peer.id] && styles.inviteMarkOn]}>
              {picked[peer.id] ? '✓' : '+'}
            </Text>
          </TouchableOpacity>
        ))}
        {rows.length === 0 ? (
          <Text style={styles.inviteEmpty}>No one to add yet.</Text>
        ) : null}
      </ScrollView>
      <TouchableOpacity
        disabled={count === 0}
        onPress={() => onInvite(Object.values(picked))}
        activeOpacity={0.8}
        style={[styles.inviteCtaWrap, count === 0 && styles.inviteCtaOff]}>
        <Text style={styles.inviteCta}>
          {count > 0 ? `INVITE ${count}` : 'SELECT PEOPLE'}
        </Text>
      </TouchableOpacity>
    </View>
  );
}

/* ── the overlay ────────────────────────────────────────────────────── */

export default function CallLayer() {
  const styles = useThemedStyles(makeStyles);
  const {
    phase,
    peer,
    peers,
    sessionId,
    chatId,
    error,
    outcome,
    isCorom,
    coromName,
    hostId,
    peerRinging,
    ringingPeers,
    minimized,
    mode,
    incomingMode,
    upgrade,
    notice,
    setCall,
  } = useCallStore();
  const { user } = useSession();
  const selfSeed = user?.id || 'self';

  const list = peers.length > 0 ? peers : peer ? [peer] : [];
  const first = peer ?? list[0] ?? null;
  const ringingCount = list.filter(p => ringingPeers[p.id]).length;
  /** Failure copy comes from the recorded outcome, not the raw message. */
  const outcomeLabel =
    outcome === 'declined'
      ? 'PROJECTION DECLINED'
      : outcome === 'busy'
      ? 'THEY ARE IN ANOTHER CALL'
      : outcome === 'missed'
      ? 'NO ANSWER'
      : 'LINK LOST';
  const canRedial = phase === 'failed' && !!first && !isCorom && !!chatId;
  const coromLabel = isCorom
    ? coromName
      ? `Corom call · ${coromName}`
      : 'Group call'
    : null;
  /** Only the caller owns the mesh roster, so only they can add people. */
  const canInvite = !!hostId && hostId === user?.id;

  // A ring inside the app starts as a HUD banner so it never yanks the user
  // out of what they were reading. Tapping it (or answering) opens the seal.
  const [expandedSession, setExpandedSession] = useState<string | null>(null);
  const [inviteOpen, setInviteOpen] = useState(false);

  useEffect(() => {
    setExpandedSession(null);
    setInviteOpen(false);
    setCall({ minimized: false });
  }, [sessionId, setCall]);

  // A minimized bar only makes sense during a live call. A drop, a decline or
  // a hang-up must restore the normal overlay behaviour.
  useEffect(() => {
    if (phase !== 'inCall' && minimized) setCall({ minimized: false });
  }, [phase, minimized, setCall]);

  /** Collapse the call and open the card table underneath it. */
  const openGame = () => {
    setCall({ minimized: true });
    if (navigationRef.isReady()) {
      navigationRef.navigate('Donkey', {
        chatId: chatId ?? undefined,
        chatName: isCorom ? coromName ?? undefined : first?.name,
      });
    }
  };

  // Failure banners dismiss themselves.
  useEffect(() => {
    if (phase !== 'failed') return;
    const t = setTimeout(() => void dismissFailure(), 2600);
    return () => clearTimeout(t);
  }, [phase, sessionId, error]);

  if (phase === 'idle') return null;

  // A video call owns the whole screen from the moment it rings: the caller is
  // asking for a face, so the answer screen shows theirs.
  if (phase === 'ringing' && incomingMode === 'video') {
    // `CallLayer` is a sibling of the navigator, so a full-screen surface has
    // to be absolute — otherwise it would become a second flex child and sit
    // under the app instead of over it.
    return (
      <View style={styles.bannerHost}>
        <IncomingVideoCall />
      </View>
    );
  }

  // Outgoing video, connecting video and live video all share one surface.
  if (mode === 'video' && (phase === 'ringOut' || phase === 'connecting' || phase === 'inCall')) {
    return (
      <View style={styles.bannerHost}>
        <VideoCallScreen />
      </View>
    );
  }

  // While minimized the call is a bar and the screen below is fully usable.
  if (phase === 'inCall' && minimized) return <MiniCallBar />;

  if (phase === 'ringing' && expandedSession !== sessionId) {
    return (
      <View style={styles.bannerHost} pointerEvents="box-none">
        <IncomingCallBanner onOpen={() => setExpandedSession(sessionId)} />
      </View>
    );
  }

  const badge =
    phase === 'inCall'
      ? isCorom
        ? coromName
          ? 'COROM LINK ACTIVE'
          : 'GROUP LINK ACTIVE'
        : 'NEURAL LINK ACTIVE'
      : phase === 'connecting'
      ? 'ESTABLISHING LINK'
      : phase === 'ringing'
      ? 'INCOMING PROJECTION'
      : phase === 'ringOut'
      ? peerRinging
        ? 'PROJECTING…'
        : 'SIGNALING…'
      : 'LINK LOST';
  const badgeColor =
    phase === 'inCall'
      ? brand.mint
      : phase === 'ringing'
      ? brand.violet
      : phase === 'failed'
      ? CALL_COLORS.danger
      : brand.cyan;

  return (
    <View style={styles.overlay}>
      {/* Status pill, styled like the COROMS chip on the chat list. */}
      <View style={styles.topBadgeWrap} pointerEvents="none">
        <View style={[styles.topBadge, { borderColor: badgeColor, shadowColor: badgeColor }]}>
          <View style={[styles.topDot, { backgroundColor: badgeColor }]} />
          <Text style={[styles.topBadgeText, { color: badgeColor }]}>{badge}</Text>
        </View>
      </View>
      {first ? (
        <>
          <View style={styles.center}>
            {phase === 'inCall' ? (
              isCorom ? (
                <CoromBodies peers={list} selfSeed={selfSeed} />
              ) : (
                <ShadowBodies
                  peerName={first.name}
                  peerSeed={first.id}
                  selfSeed={selfSeed}
                  ringSize="large"
                />
              )
            ) : phase === 'ringOut' || phase === 'ringing' ? (
              <>
                {phase === 'ringing' ? <SealRingPair expanding /> : null}
                <ShadowBodies
                  peerName={first.name}
                  peerSeed={first.id}
                  selfSeed={selfSeed}
                  ringSize="small"
                  incoming={phase === 'ringing'}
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
                ? !peerRinging
                  ? // Not on their phone yet — the WhatsApp "Calling…" state.
                    'SIGNALING…'
                  : isCorom
                  ? `${ringingCount} OF ${list.length} PROJECTING…`
                  : 'PROJECTING…'
                : phase === 'ringing'
                ? isCorom
                  ? coromName
                    ? `${first.name} STARTED A COROM CALL`
                    : `${first.name} ADDED YOU TO A CALL`
                  : `${first.name} IS PROJECTING TO YOU`
                : phase === 'connecting'
                ? 'OPENING THE LINK'
                : phase === 'inCall' && isCorom
                ? coromLabel
                : ''}
            </Text>
            {phase === 'failed' ? (
              <>
                <Text style={styles.phaseLabel}>{outcomeLabel}</Text>
                {error ? <Text style={styles.errorText}>{error}</Text> : null}
                {canRedial && first ? (
                  <TouchableOpacity
                    activeOpacity={0.75}
                    onPress={() => {
                      void dismissFailure().then(() =>
                        startCall(first, chatId ?? '')
                      );
                    }}
                    style={styles.redialWrap}>
                    <Text style={styles.redial}>↻ CALL AGAIN</Text>
                  </TouchableOpacity>
                ) : null}
              </>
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

          {phase === 'inCall' && upgrade === 'incoming' ? (
            <View style={styles.upgradeCard}>
              <Text style={styles.upgradeTitle}>{first.name} wants to switch to video</Text>
              <View style={styles.upgradeRow}>
                <TouchableOpacity
                  onPress={() => respondVideoUpgrade(false)}
                  accessibilityRole="button"
                  accessibilityLabel="Stay on voice"
                  style={[styles.upgradeBtn, styles.upgradeNo]}>
                  <Text style={styles.upgradeNoText}>NOT NOW</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  onPress={() => respondVideoUpgrade(true)}
                  accessibilityRole="button"
                  accessibilityLabel="Turn video on"
                  style={[styles.upgradeBtn, styles.upgradeYes]}>
                  <Text style={styles.upgradeYesText}>TURN ON VIDEO</Text>
                </TouchableOpacity>
              </View>
            </View>
          ) : null}

          {phase === 'inCall' && notice ? (
            <Text style={styles.callNotice}>{notice}</Text>
          ) : null}

          {phase === 'inCall' && upgrade === 'outgoing' ? (
            <Text style={styles.callNotice}>Waiting for them to accept video…</Text>
          ) : null}

          {phase === 'inCall' ? (
            <Controls
              peerName={first.name}
              coromLabel={isCorom ? coromLabel : null}
              onInvite={canInvite ? () => setInviteOpen(true) : undefined}
              onGame={openGame}
              onVideo={
                canRequestUpgrade({
                  phase,
                  mode,
                  peers: list.length,
                  isCorom,
                })
                  ? () => void requestVideoUpgrade()
                  : undefined
              }
            />
          ) : null}
        </>
      ) : null}

      {inviteOpen ? (
        <InviteSheet
          exclude={[selfSeed, ...list.map(p => p.id)]}
          onClose={() => setInviteOpen(false)}
          onInvite={peers => {
            void inviteToCall(peers).then(added => {
              setInviteOpen(false);
              if (added.length === 0) {
                Alert.alert(
                  'Not added',
                  'That person is already in this call, or it is full.'
                );
              }
            });
          }}
        />
      ) : null}
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    bannerHost: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      zIndex: 100,
    },
    overlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: CALL_COLORS.surface,
      alignItems: 'center',
      justifyContent: 'center',
      zIndex: 100,
    },
    topBadgeWrap: {
      position: 'absolute',
      top: 56,
      left: 0,
      right: 0,
      alignItems: 'center',
    },
    topBadge: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: brand.panel,
      paddingVertical: 7,
      paddingHorizontal: 16,
      borderRadius: 12,
      borderWidth: 1,
      shadowOpacity: 0.35,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 0 },
      elevation: 6,
    },
    topDot: { width: 7, height: 7, borderRadius: 4, marginRight: 8 },
    topBadgeText: { fontSize: 10, fontWeight: '800', letterSpacing: 1.6 },
    waveBridge: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      height: 68,
      gap: 7,
      marginTop: 22,
    },
    center: { alignItems: 'center', justifyContent: 'center', flex: 1 },
    sealStage: { alignItems: 'center', justifyContent: 'center' },
    sealRing: {
      position: 'absolute',
      borderWidth: 1.4,
      borderColor: CALL_COLORS.accent,
    },
    bodyWrap: { alignItems: 'center' },
    peerName: {
      fontFamily: FONTS.regular,
      marginTop: 10,
      color: CALL_COLORS.text,
      fontSize: 16,
      fontWeight: '700',
      letterSpacing: 0.5,
      textShadowColor: colors.glowInk,
      textShadowRadius: 8,
    },
    selfName: { color: CALL_COLORS.subtext, fontSize: 11, letterSpacing: 2, marginTop: 6 },
    phaseLabel: {
      fontFamily: FONTS.regular,
      color: CALL_COLORS.accent,
      fontSize: 12,
      letterSpacing: 3,
      marginTop: 26,
      fontWeight: '700',
      textShadowColor: colors.glowInk,
      textShadowRadius: 10,
    },
    statusText: { color: CALL_COLORS.text, fontSize: 15, marginTop: 12 },
    errorText: {
      fontFamily: FONTS.regular,
      color: CALL_COLORS.danger,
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
    secondary: { color: CALL_COLORS.accent, fontSize: 14, letterSpacing: 2, fontWeight: '600' },
    controls: { alignItems: 'center', paddingBottom: 46, gap: 6 },
    controlRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      gap: 10,
      flexWrap: 'wrap',
      paddingHorizontal: 20,
    },
    cyberPill: {
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: brand.panel,
      borderWidth: 1,
      borderColor: brand.edgeSoft,
      paddingHorizontal: 16,
      paddingVertical: 10,
      borderRadius: 22,
    },
    cyberPillMint: {
      borderColor: brand.mintEdge,
      backgroundColor: withAlpha(CALL_COLORS.success, 0.12),
    },
    cyberPillCyan: {
      borderColor: brand.edge,
      backgroundColor: withAlpha(CALL_COLORS.accent, 0.10),
    },
    cyberPillViolet: {
      borderColor: brand.violetEdge,
      backgroundColor: withAlpha(CALL_COLORS.accent, 0.12),
    },
    pillDot: { width: 6, height: 6, borderRadius: 3, marginRight: 8 },
    pillText: { color: CALL_COLORS.subtext, fontSize: 11, fontWeight: '700', letterSpacing: 1.4 },
    coromWrap: { alignItems: 'center', paddingHorizontal: 18 },
    coromGrid: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      alignItems: 'flex-start',
      gap: 16,
      maxWidth: 340,
    },
    coromCell: { width: 104, alignItems: 'center' },
    coromName: {
      fontFamily: FONTS.regular,
      marginTop: 8,
      color: CALL_COLORS.text,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 0.4,
      maxWidth: 100,
      textAlign: 'center',
    },
    duration: {
      fontFamily: FONTS.regular,
      color: CALL_COLORS.text,
      fontSize: 26,
      fontWeight: '300',
      letterSpacing: 2,
      fontVariant: ['tabular-nums'],
      marginTop: 14,
    },
    hangupWrap: {
      marginTop: 14,
      paddingHorizontal: 30,
      paddingVertical: 12,
      borderRadius: 26,
      borderWidth: 1,
      borderColor: withAlpha(CALL_COLORS.danger, 0.6),
    },
    hangup: { color: CALL_COLORS.danger, fontSize: 14, fontWeight: '800', letterSpacing: 2 },
    redialWrap: {
      marginTop: 20,
      paddingHorizontal: 22,
      paddingVertical: 10,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: brand.mint,

      backgroundColor: withAlpha(CALL_COLORS.success, 0.12),
    },
    redial: { color: brand.mint, fontSize: 11, fontWeight: '800', letterSpacing: 1.6 },
    upgradeCard: {
      position: 'absolute',
      top: 112,
      alignSelf: 'center',
      width: '86%',
      padding: 14,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: brand.mintEdge,
      backgroundColor: 'rgba(8,18,30,0.96)',
      gap: 10,
      zIndex: 20,
    },
    upgradeTitle: { color: CALL_COLORS.text, fontSize: 14, fontWeight: '700', textAlign: 'center' },
    upgradeRow: { flexDirection: 'row', gap: 10 },
    upgradeBtn: { flex: 1, paddingVertical: 10, borderRadius: 20, alignItems: 'center' },
    upgradeNo: { backgroundColor: 'rgba(255,255,255,0.12)' },
    upgradeNoText: { color: CALL_COLORS.text, fontSize: 11.5, fontWeight: '800', letterSpacing: 1 },
    upgradeYes: { backgroundColor: brand.mint },
    upgradeYesText: { color: '#04121A', fontSize: 11.5, fontWeight: '800', letterSpacing: 1 },
    callNotice: {
      color: CALL_COLORS.subtext,
      fontSize: 12,
      textAlign: 'center',
      paddingHorizontal: 28,
      marginBottom: 4,
    },
    peerWhisper: { color: CALL_COLORS.subtext, fontSize: 11, letterSpacing: 1, marginTop: 10 },
    inviteSheet: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(3, 7, 13, 0.97)',
      paddingTop: 64,
      paddingHorizontal: 20,
      paddingBottom: 28,
      zIndex: 200,
    },
    inviteHeader: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 14,
    },
    inviteTitle: {
      fontFamily: FONTS.regular,
      color: CALL_COLORS.accent,
      fontSize: 12,
      fontWeight: '800',
      letterSpacing: 2.4,
    },
    inviteClose: { color: CALL_COLORS.subtext, fontSize: 20, fontWeight: '600' },
    inviteSearch: {
      backgroundColor: brand.panel,
      borderWidth: 1,
      borderColor: brand.edgeSoft,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 9,
      fontSize: 14,
      color: CALL_COLORS.text,
      marginBottom: 8,
    },
    inviteList: { flex: 1 },
    inviteListContent: { paddingVertical: 6 },
    inviteRow: { flexDirection: 'row', alignItems: 'center', paddingVertical: 9, gap: 12 },
    inviteName: { flex: 1, color: CALL_COLORS.text, fontSize: 15, fontWeight: '600' },
    inviteMark: {
      width: 26,
      textAlign: 'center',
      color: CALL_COLORS.subtext,
      fontSize: 18,
      fontWeight: '700',
    },
    inviteMarkOn: { color: brand.mint },
    inviteEmpty: { color: CALL_COLORS.subtext, fontSize: 13, textAlign: 'center', marginTop: 20 },
    inviteCtaWrap: {
      marginTop: 10,
      paddingVertical: 13,
      borderRadius: 26,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: brand.mintEdge,
      backgroundColor: 'rgba(0, 255, 163, 0.1)',
    },
    inviteCtaOff: { opacity: 0.4 },
    inviteCta: { color: brand.mint, fontSize: 12, fontWeight: '800', letterSpacing: 2 },

    /* Floating live-call bar (shown while the Donkey table is open). */
    miniHost: {
      position: 'absolute',
      left: 0,
      right: 0,
      alignItems: 'center',
      zIndex: 300,
    },
    miniBar: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      maxWidth: '94%',
      paddingHorizontal: 14,
      paddingVertical: 9,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: brand.mintEdge,
      backgroundColor: 'rgba(5, 13, 23, 0.97)',
      shadowColor: brand.mint,
      shadowOpacity: 0.28,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 0 },
      elevation: 8,
    },
    miniDot: {
      width: 7,
      height: 7,
      borderRadius: 4,
      backgroundColor: brand.mint,
    },
    miniLabel: {
      color: CALL_COLORS.text,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1,
      maxWidth: 116,
    },
    miniTime: {
      color: brand.mint,
      fontSize: 11,
      fontWeight: '700',
      fontVariant: ['tabular-nums'],
    },
    miniAction: {
      color: CALL_COLORS.subtext,
      fontSize: 9,
      fontWeight: '800',
      letterSpacing: 1,
    },
    miniOpen: {
      color: brand.cyan,
      fontSize: 9,
      fontWeight: '800',
      letterSpacing: 1,
    },
    miniEnd: { color: CALL_COLORS.danger, fontSize: 14, fontWeight: '900' },
  });
