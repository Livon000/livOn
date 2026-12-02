/**
 * The video call surface.
 *
 * Full-screen remote video with a draggable self-view that snaps to the
 * nearest corner, a control bar that hides itself after a few seconds, the
 * caller's avatar whenever their camera is off, and the small quality pill
 * that appears when the link degrades.
 *
 * It is a pure view over `callStore`: every button calls an action in
 * callSignaling, so the voice screen and this one share one engine.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  AppState,
  PanResponder,
  Pressable,
  StyleSheet,
  Text,
  View,
  useWindowDimensions,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { Avatar } from '../ui';
import { CALL_COLORS, brand } from '../theme';
import { useCallStore } from './callStore';
import {
  hangUp,
  requestVideoUpgrade,
  respondVideoUpgrade,
  switchCamera,
  toggleCamera,
  toggleMute,
  toggleSpeaker,
} from './callSignaling';
import { formatCallClock, qualityLabel } from './callMachine';
import { EndCallIcon, FlipCameraIcon, MicIcon, SpeakerIcon, VideoIcon } from './icons';
import { showLocalNotification } from '../notifications';

/* `react-native-webrtc` is resolved lazily so Jest and any build without the
   native module still render the rest of the screen. */
let RTCView: any = null;
try {
  RTCView = require('react-native-webrtc').RTCView;
} catch {
  RTCView = null;
}

const CHROME_HIDE_MS = 4_000;
const SELF_W = 108;
const SELF_H = 152;
const EDGE = 14;

function SelfPreview({ url, mirror }: { url: string; mirror: boolean }) {
  if (!RTCView) {
    return <View style={[StyleSheet.absoluteFill, { backgroundColor: CALL_COLORS.surfaceAlt }]} />;
  }
  return (
    <RTCView
      streamURL={url}
      style={StyleSheet.absoluteFill}
      objectFit="cover"
      mirror={mirror}
      zOrder={1}
    />
  );
}

function RemotePreview({ url }: { url: string }) {
  if (!RTCView) return null;
  // The remote surface must not take touches: on Android an RTCView is a
  // SurfaceView, and a tap that lands on it never reaches the control overlay
  // above it (the call UI would look frozen).
  return (
    <View style={StyleSheet.absoluteFill} pointerEvents="none">
      <RTCView streamURL={url} style={StyleSheet.absoluteFill} objectFit="cover" zOrder={0} />
    </View>
  );
}

/** A round control with an icon and a caption; 56 dp, always labelled. */
function ControlButton({
  label,
  accessibilityLabel,
  onPress,
  active,
  danger,
  children,
}: {
  label: string;
  accessibilityLabel: string;
  onPress: () => void;
  active?: boolean;
  danger?: boolean;
  children: React.ReactNode;
}) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ selected: !!active }}
      style={({ pressed }) => [
        styles.control,
        {
          backgroundColor: danger
            ? CALL_COLORS.danger
            : active
            ? 'rgba(91, 192, 190, 0.22)'
            : 'rgba(255,255,255,0.10)',
          borderColor: danger
            ? CALL_COLORS.danger
            : active
            ? CALL_COLORS.accent
            : 'rgba(255,255,255,0.16)',
          transform: [{ scale: pressed ? 0.94 : 1 }],
        },
      ]}>
      {children}
      <Text style={styles.controlLabel} numberOfLines={1}>
        {label}
      </Text>
    </Pressable>
  );
}

export default function VideoCallScreen() {
  const insets = useSafeAreaInsets();
  const { width, height } = useWindowDimensions();
  const {
    phase,
    peer,
    startedAt,
    micMuted,
    speakerOn,
    cameraOn,
    remoteVideo,
    remoteStreams,
    localStreamUrl,
    quality,
    reconnecting,
    upgrade,
    notice,
    frontCamera,
    mode,
  } = useCallStore();

  const [chrome, setChrome] = useState(true);
  const [tick, setTick] = useState(0);
  const hideTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const chromeOpacity = useRef(new Animated.Value(1)).current;

  /* ── timer ─────────────────────────────────────────────────────────── */
  useEffect(() => {
    const id = setInterval(() => setTick(t => t + 1), 1_000);
    return () => clearInterval(id);
  }, []);

  /* ── controls auto-hide ────────────────────────────────────────────── */
  const armHide = useCallback(() => {
    if (hideTimer.current) clearTimeout(hideTimer.current);
    hideTimer.current = setTimeout(() => {
      // Never hide the bar while a decision is waiting on the user.
      if (useCallStore.getState().upgrade === 'incoming') return;
      setChrome(false);
    }, CHROME_HIDE_MS);
  }, []);

  useEffect(() => {
    armHide();
    return () => {
      if (hideTimer.current) clearTimeout(hideTimer.current);
    };
  }, [armHide]);

  useEffect(() => {
    Animated.timing(chromeOpacity, {
      toValue: chrome ? 1 : 0,
      duration: 220,
      useNativeDriver: true,
    }).start();
  }, [chrome, chromeOpacity]);

  const revealChrome = () => {
    if (!chrome) setChrome(true);
    armHide();
  };

  /* ── keep an ongoing-call notification when backgrounded ───────────── */
  const chatId = useCallStore(s => s.chatId);
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state === 'background' && useCallStore.getState().phase === 'inCall') {
        showLocalNotification(
          'call-ongoing',
          useCallStore.getState().peer?.name ?? 'livOn',
          useCallStore.getState().mode === 'video' ? 'Video call in progress' : 'Call in progress',
          chatId
            ? `livon://open-chat?chatId=${encodeURIComponent(chatId)}`
            : 'livon://open-chat'
        );
      }
    });
    return () => sub.remove();
  }, [chatId]);

  /* ── draggable, corner-snapping self view ──────────────────────────── */
  const bounds = useMemo(
    () => ({
      w: width,
      h: height,
      top: insets.top + 8,
      bottom: insets.bottom + EDGE,
    }),
    [width, height, insets.top, insets.bottom]
  );
  const [corner, setCorner] = useState<'tl' | 'tr' | 'bl' | 'br'>('tr');
  const pos = useRef(new Animated.ValueXY({ x: 0, y: 0 })).current;
  const start = useRef({ x: 0, y: 0 });

  const cornerPosition = useCallback(
    (c: 'tl' | 'tr' | 'bl' | 'br') => ({
      x: c === 'tl' || c === 'bl' ? EDGE : bounds.w - SELF_W - EDGE,
      y:
        c === 'tl' || c === 'tr'
          ? bounds.top + 54
          : bounds.h - bounds.bottom - SELF_H - 150,
    }),
    [bounds]
  );

  useEffect(() => {
    const p = cornerPosition(corner);
    pos.setValue(p);
  }, [corner, cornerPosition, pos]);

  const pan = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: (_e, g) => Math.abs(g.dx) + Math.abs(g.dy) > 4,
        onPanResponderGrant: () => {
          const current = (pos as any).__getValue?.() ?? { x: 0, y: 0 };
          start.current = { x: current.x, y: current.y };
        },
        onPanResponderMove: (_e, g) => {
          pos.setValue({
            x: Math.min(Math.max(EDGE, start.current.x + g.dx), bounds.w - SELF_W - EDGE),
            y: Math.min(
              Math.max(bounds.top, start.current.y + g.dy),
              bounds.h - bounds.bottom - SELF_H
            ),
          });
        },
        onPanResponderRelease: (_e, g) => {
          const current = (pos as any).__getValue?.() ?? { x: 0, y: 0 };
          const cx = current.x + SELF_W / 2;
          const cy = current.y + SELF_H / 2;
          const next =
            cy < bounds.h / 2
              ? cx < bounds.w / 2
                ? 'tl'
                : 'tr'
              : cx < bounds.w / 2
              ? 'bl'
              : 'br';
          setCorner(next);
          Animated.spring(pos, {
            toValue: cornerPosition(next),
            useNativeDriver: false,
            damping: 18,
            stiffness: 220,
            mass: 0.7,
          }).start();
        },
      }),
    [pos, bounds, cornerPosition]
  );

  const name = peer?.name ?? 'livOn';
  const remoteUrl = Object.values(remoteStreams)[0] ?? null;
  const showRemoteVideo = remoteVideo && !!remoteUrl;
  const clock = formatCallClock(startedAt, Date.now() + tick * 0);
  const qualityText = reconnecting ? 'Reconnecting…' : qualityLabel(quality);

  return (
    <Pressable style={styles.root} onPress={revealChrome} accessibilityLabel="Video call">
      {showRemoteVideo && remoteUrl ? (
        <RemotePreview url={remoteUrl} />
      ) : (
        <View style={styles.avatarStage}>
          <Avatar
            user={{ name, phone: '', photoUrl: peer?.photo ?? null }}
            size={132}
            glowRing
          />
          <Text style={styles.stageName}>{name}</Text>
          <Text style={styles.stageHint}>
            {phase === 'ringOut'
              ? 'Calling…'
              : phase === 'ringing'
              ? 'Incoming video call'
              : phase === 'connecting'
              ? 'Connecting…'
              : cameraOn
              ? 'Camera on'
              : 'Camera off'}
          </Text>
        </View>
      )}

      {/* Self view: it is the same stream we send, so mirroring is honest. */}
      {localStreamUrl && cameraOn ? (
        <Animated.View
          style={[styles.selfWrap, { transform: pos.getTranslateTransform() }]}
          {...pan.panHandlers}
          accessibilityLabel="Your camera preview. Drag to move it."
        >
          <SelfPreview url={localStreamUrl} mirror={frontCamera} />
          <View style={styles.selfBadge}>
            <VideoIcon size={11} color="#fff" />
          </View>
        </Animated.View>
      ) : null}

      <Animated.View
        pointerEvents={chrome ? 'auto' : 'none'}
        style={[styles.chrome, { opacity: chromeOpacity }]}>
        <View style={[styles.topBar, { paddingTop: insets.top + 10 }]}>
          <View style={styles.topCopy}>
            <Text style={styles.name} numberOfLines={1}>
              {name}
            </Text>
            <Text style={styles.timer}>
              {phase === 'inCall' ? clock : phase === 'ringing' ? 'Ringing…' : 'Calling…'}
            </Text>
          </View>
          {qualityText ? (
            <View style={[styles.quality, { borderColor: CALL_COLORS.danger }]}>
              <View style={[styles.qualityDot, { backgroundColor: CALL_COLORS.danger }]} />
              <Text style={styles.qualityText}>{qualityText}</Text>
            </View>
          ) : null}
        </View>

        {notice ? (
          <View style={styles.notice}>
            <Text style={styles.noticeText}>{notice}</Text>
          </View>
        ) : null}

        {upgrade === 'incoming' ? (
          <View style={styles.upgradeCard}>
            <Text style={styles.upgradeTitle}>{name} wants to switch to video</Text>
            <View style={styles.upgradeRow}>
              <Pressable
                onPress={() => respondVideoUpgrade(false)}
                accessibilityRole="button"
                accessibilityLabel="Stay on voice"
                style={[styles.upgradeBtn, styles.upgradeNo]}>
                <Text style={styles.upgradeNoText}>Not now</Text>
              </Pressable>
              <Pressable
                onPress={() => respondVideoUpgrade(true)}
                accessibilityRole="button"
                accessibilityLabel="Turn video on"
                style={[styles.upgradeBtn, styles.upgradeYes]}>
                <Text style={styles.upgradeYesText}>Turn on video</Text>
              </Pressable>
            </View>
          </View>
        ) : null}

        {phase === 'inCall' ? (
          <View style={[styles.controls, { paddingBottom: insets.bottom + 18 }]}>
            <ControlButton
              label={micMuted ? 'Unmute' : 'Mute'}
              accessibilityLabel={micMuted ? 'Unmute microphone' : 'Mute microphone'}
              onPress={toggleMute}
              active={!micMuted}>
              <MicIcon size={22} color="#fff" off={micMuted} />
            </ControlButton>
            <ControlButton
              label={cameraOn ? 'Camera off' : 'Camera on'}
              accessibilityLabel={cameraOn ? 'Turn camera off' : 'Turn camera on'}
              onPress={() => void toggleCamera()}
              active={cameraOn}>
              <VideoIcon size={22} color="#fff" />
            </ControlButton>
            <ControlButton
              label="Flip"
              accessibilityLabel="Switch between front and back camera"
              onPress={switchCamera}
              active={cameraOn}>
              <FlipCameraIcon size={22} color="#fff" />
            </ControlButton>
            <ControlButton
              label={speakerOn ? 'Speaker' : 'Earpiece'}
              accessibilityLabel={speakerOn ? 'Turn speaker off' : 'Turn speaker on'}
              onPress={toggleSpeaker}
              active={speakerOn}>
              <SpeakerIcon size={22} color="#fff" off={!speakerOn} />
            </ControlButton>
            <ControlButton
              label="End"
              accessibilityLabel="End call"
              onPress={() => void hangUp()}
              danger>
              <EndCallIcon size={22} color="#fff" />
            </ControlButton>
          </View>
        ) : (
          <View style={[styles.controls, { paddingBottom: insets.bottom + 26 }]}>
            <ControlButton
              label={micMuted ? 'Unmute' : 'Mute'}
              accessibilityLabel={micMuted ? 'Unmute microphone' : 'Mute microphone'}
              onPress={toggleMute}
              active={!micMuted}>
              <MicIcon size={22} color="#fff" off={micMuted} />
            </ControlButton>
            {mode === 'video' ? (
              <ControlButton
                label="Camera"
                accessibilityLabel={cameraOn ? 'Turn camera off' : 'Turn camera on'}
                onPress={() => void toggleCamera()}
                active={cameraOn}>
                <VideoIcon size={22} color="#fff" />
              </ControlButton>
            ) : null}
            <ControlButton
              label="End"
              accessibilityLabel="End call"
              onPress={() => void hangUp()}
              danger>
              <EndCallIcon size={22} color="#fff" />
            </ControlButton>
          </View>
        )}
      </Animated.View>

      {/* In voice mode the general layer owns the controls; this screen only
          shows for video, but a user can ask to switch from here too. */}
      {phase === 'inCall' && mode === 'voice' && upgrade === 'idle' ? (
        <Pressable
          onPress={() => void requestVideoUpgrade()}
          accessibilityRole="button"
          accessibilityLabel="Ask to switch to video"
          style={[styles.switchChip, { bottom: insets.bottom + 96 }]}>
          <VideoIcon size={15} color={brand.mint} />
          <Text style={styles.switchText}>Switch to video</Text>
        </Pressable>
      ) : null}
    </Pressable>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, backgroundColor: '#000' },
  avatarStage: {
    position: 'absolute', top: 0, left: 0, right: 0, bottom: 0,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: CALL_COLORS.surface,
    gap: 6,
  },
  stageName: { color: CALL_COLORS.text, fontSize: 22, fontWeight: '700', marginTop: 14 },
  stageHint: { color: CALL_COLORS.subtext, fontSize: 13 },
  selfWrap: {
    position: 'absolute',
    width: SELF_W,
    height: SELF_H,
    borderRadius: 16,
    overflow: 'hidden',
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.28)',
    backgroundColor: CALL_COLORS.surfaceAlt,
    elevation: 10,
  },
  selfBadge: {
    position: 'absolute',
    right: 6,
    bottom: 6,
    width: 20,
    height: 20,
    borderRadius: 10,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: 'rgba(0,0,0,0.5)',
  },
  chrome: { position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, justifyContent: 'space-between' },
  topBar: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 18,
    paddingBottom: 12,
    backgroundColor: 'rgba(0,0,0,0.35)',
  },
  topCopy: { flex: 1 },
  name: { color: '#fff', fontSize: 17, fontWeight: '700' },
  timer: { color: 'rgba(255,255,255,0.78)', fontSize: 13, marginTop: 2, fontVariant: ['tabular-nums'] },
  quality: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    borderWidth: 1,
    borderRadius: 12,
    paddingHorizontal: 10,
    paddingVertical: 5,
    backgroundColor: 'rgba(0,0,0,0.55)',
  },
  qualityDot: { width: 6, height: 6, borderRadius: 3 },
  qualityText: { color: '#fff', fontSize: 11, fontWeight: '700' },
  notice: {
    alignSelf: 'center',
    marginTop: 8,
    paddingHorizontal: 14,
    paddingVertical: 8,
    borderRadius: 12,
    backgroundColor: 'rgba(0,0,0,0.6)',
  },
  noticeText: { color: '#fff', fontSize: 12.5, textAlign: 'center' },
  upgradeCard: {
    alignSelf: 'center',
    marginHorizontal: 24,
    padding: 16,
    borderRadius: 18,
    backgroundColor: 'rgba(8,18,30,0.96)',
    borderWidth: 1,
    borderColor: brand.mintEdge,
    gap: 12,
  },
  upgradeTitle: { color: '#fff', fontSize: 15, fontWeight: '700', textAlign: 'center' },
  upgradeRow: { flexDirection: 'row', gap: 10 },
  upgradeBtn: { flex: 1, paddingVertical: 11, borderRadius: 22, alignItems: 'center' },
  upgradeNo: { backgroundColor: 'rgba(255,255,255,0.12)' },
  upgradeNoText: { color: '#fff', fontSize: 13, fontWeight: '700' },
  upgradeYes: { backgroundColor: brand.mint },
  upgradeYesText: { color: '#04121A', fontSize: 13, fontWeight: '800' },
  controls: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    alignItems: 'flex-end',
    paddingHorizontal: 10,
    paddingTop: 14,
    backgroundColor: 'rgba(0,0,0,0.45)',
  },
  control: {
    width: 56,
    height: 56,
    borderRadius: 28,
    borderWidth: 1,
    alignItems: 'center',
    justifyContent: 'center',
  },
  controlLabel: {
    position: 'absolute',
    top: 58,
    color: 'rgba(255,255,255,0.86)',
    fontSize: 9.5,
    fontWeight: '600',
    maxWidth: 62,
  },
  switchChip: {
    position: 'absolute',
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    paddingHorizontal: 16,
    paddingVertical: 10,
    borderRadius: 22,
    borderWidth: 1,
    borderColor: brand.mintEdge,
    backgroundColor: 'rgba(8,18,30,0.9)',
  },
  switchText: { color: brand.mint, fontSize: 12, fontWeight: '700' },
});
