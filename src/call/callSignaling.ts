/**
 * The Shadow Call engine: ring → accept → WebRTC audio → hang up, all on
 * Supabase Realtime channels (per the architecture in docs/shadow-call.md).
 *
 * Channel topology, all `broadcast`:
 *   ring:{userId}   — per-user inbox; carries ring / ring-accept / decline / busy
 *   call:{session}  — per-call room; carries offer / answer / ice / level / bye
 *
 * The caller always owns the offer (avoids glare). Media is audio-only P2P via
 * react-native-webrtc (STUN; no TURN in this milestone, so restrictive NATs
 * are future work — same-network and most home Wi-Fi paths connect fine).
 *
 * Live auras: the native LivonMic module yields 0..1 mic amplitude; the local
 * EMA feeds the store for your own silhouette and is rebroadcast as `level`
 * events so the remote shadow pulses with the speaker's voice.
 */
import { supabase } from '../supabase';
import { ensureMicPermission } from '../audio';
import { setPresenceFlags } from '../socket';
import { onMicLevel, startMicMeter, stopMicMeter } from './micMeter';
import { callState, useCallStore, type CallState, type CallPeer } from './callStore';

const RING_TIMEOUT_MS = 45_000;
const CONNECT_TIMEOUT_MS = 20_000;
const LEVEL_TICK_MS = 350;
const LEVEL_EMA = 0.3;

let myUserId: string | null = null;
let myName = '';
let ringChannel: any = null;
let callChannel: any = null;
let remoteUnsub: (() => void) | null = null;
let selfUnsub: (() => void) | null = null;
let levelTimer: ReturnType<typeof setInterval> | null = null;
let ringTimer: ReturnType<typeof setTimeout> | null = null;
let connectTimer: ReturnType<typeof setTimeout> | null = null;

let pc: any = null; // RTCPeerConnection
let localStream: any = null;

const ICE = { iceServers: [{ urls: 'stun:stun.l.google.com:19302' }] };

/* Webrtc's classes come through the package root; resolved lazily so the
   module loads fine on builds where the package is somehow absent. */
function webrtc() {
  return require('react-native-webrtc') as any;
}

function uid() {
  return 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
}

/* ── store plumbing ─────────────────────────────────────────────────── */

function set(patch: Partial<CallState>) {
  useCallStore.getState().setCall(patch);
}

async function setInCall(inCall: boolean) {
  try {
    setPresenceFlags({ inCall });
  } catch {
    // presence is a nice-to-have, never a blocker
  }
}

async function fail(message: string) {
  const keep = callState().peer;
  clearTimers();
  set({ phase: 'failed', error: message, peer: keep });
  teardownMedia();
  await setInCall(false);
}

function clearTimers() {
  if (ringTimer) clearTimeout(ringTimer);
  ringTimer = null;
  if (connectTimer) clearTimeout(connectTimer);
  connectTimer = null;
}

async function toIdle() {
  clearTimers();
  teardownMedia();
  useCallStore.getState().reset();
  await setInCall(false);
}

/** Failure banners linger briefly, then the overlay dissolves. */
export async function dismissFailure() {
  if (callState().phase === 'failed') await toIdle();
}

/* ── WebRTC ─────────────────────────────────────────────────────────── */

function destroyPeer() {
  try {
    pc?.close();
  } catch {
    // already closed
  }
  pc = null;
  localStream = null;
}

function teardownMedia() {
  remoteUnsub?.();
  remoteUnsub = null;
  selfUnsub?.();
  selfUnsub = null;
  stopMicMeter();
  destroyPeer();
  leaveCallChannel();
}

/** Mic permission is a dialogue — always pre-flight before ringing anyone. */
async function ensureMic(): Promise<boolean> {
  return ensureMicPermission();
}

async function startLocalAudio(): Promise<any | null> {
  try {
    const stream = await webrtc().mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video: false,
    });
    localStream = stream;
    await startMicMeter(); // best effort — if it fails, auras stay ember
    selfUnsub = onMicLevel(level => set({ selfLevel: level }));
    return stream;
  } catch (e: any) {
    console.log('[call] getUserMedia failed:', e?.message ?? e);
    return null;
  }
}

function attachTracks(stream: any) {
  stream.getTracks().forEach((track: any) => pc?.addTrack(track, stream));
}

function createPeer(role: 'caller' | 'callee') {
  destroyPeer();
  const WebRTC = webrtc();
  pc = new WebRTC.RTCPeerConnection(ICE);
  (pc as any).role = role;

  pc.onicecandidate = (event: any) => {
    const st = callState();
    if (event.candidate && callChannel) {
      callChannel
        .send({
          type: 'broadcast',
          event: 'ice',
          payload: {
            sessionId: st.sessionId,
            candidate: {
              candidate: event.candidate.candidate,
              sdpMid: event.candidate.sdpMid,
              sdpMLineIndex: event.candidate.sdpMLineIndex,
            },
          },
        })
        .catch(() => {});
    }
  };

  pc.ontrack = (_event: any) => {
    // Remote audio plays through the audio manager on its own; the stream is
    // kept for the eventual shadow-video RTCView in M4.
  };

  pc.onconnectionstatechange = () => {
    const state = pc?.connectionState;
    if (state === 'connected') {
      if (connectTimer) {
        clearTimeout(connectTimer);
        connectTimer = null;
      }
      set({ phase: 'inCall', startedAt: Date.now(), error: null });
    } else if (state === 'failed' || state === 'closed') {
      if (callState().phase !== 'idle') fail('Connection lost');
    }
  };

  return pc;
}

/* ── level broadcast ────────────────────────────────────────────────── */

function stopLevelBroadcast() {
  if (levelTimer) clearInterval(levelTimer);
  levelTimer = null;
}

function startLevelBroadcast() {
  stopLevelBroadcast();
  levelTimer = setInterval(() => {
    if (callChannel && callState().selfLevel > 0.01) {
      callChannel
        .send({
          type: 'broadcast',
          event: 'level',
          payload: { sessionId: callState().sessionId, level: callState().selfLevel },
        })
        .catch(() => {});
    }
  }, LEVEL_TICK_MS);
}

/* ── call channel ───────────────────────────────────────────────────── */

function leaveCallChannel() {
  if (callChannel) {
    try {
      supabase.removeChannel(callChannel);
    } catch {
      // best effort
    }
  }
  callChannel = null;
}

function joinCallChannel(sessionId: string) {
  leaveCallChannel();
  callChannel = supabase.channel(`call:${sessionId}`, {
    config: { broadcast: { self: false } },
  });

  callChannel
    .on('broadcast', { event: 'level' }, ({ payload }: any) => {
      if (payload?.sessionId !== sessionId) return;
      const incoming = Number(payload.level) || 0;
      const prev = callState().peerLevel;
      set({ peerLevel: prev + (incoming - prev) * LEVEL_EMA });
    })
    .on('broadcast', { event: 'offer' }, async ({ payload }: any) => {
      if (payload?.sessionId !== sessionId || typeof payload.sdp !== 'string') return;
      try {
        const RTCSession = webrtc().RTCSessionDescription;
        await pc.setRemoteDescription(new RTCSession({ type: 'offer', sdp: payload.sdp }));
        const answer = await pc.createAnswer();
        await pc.setLocalDescription(answer);
        callChannel
          .send({ type: 'broadcast', event: 'answer', payload: { sessionId, sdp: answer.sdp } })
          .catch(() => {});
      } catch (e: any) {
        console.log('[call] answering failed:', e?.message ?? e);
        fail('Could not agree on audio format');
      }
    })
    .on('broadcast', { event: 'answer' }, async ({ payload }: any) => {
      if (payload?.sessionId !== sessionId || typeof payload.sdp !== 'string') return;
      try {
        const RTCSession = webrtc().RTCSessionDescription;
        await pc.setRemoteDescription(new RTCSession({ type: 'answer', sdp: payload.sdp }));
      } catch (e: any) {
        console.log('[call] remote answer failed:', e?.message ?? e);
      }
    })
    .on('broadcast', { event: 'ice' }, ({ payload }: any) => {
      const candidate = payload?.candidate;
      if (!candidate || payload?.sessionId !== sessionId || !pc) return;
      try {
        const RTCIce = webrtc().RTCIceCandidate;
        pc.addIceCandidate(new RTCIce(candidate)).catch?.(() => {});
      } catch (e: any) {
        console.log('[call] ice failed:', e?.message ?? e);
      }
    })
    .on('broadcast', { event: 'bye' }, ({ payload }: any) => {
      if (payload?.sessionId !== sessionId) return;
      toIdle();
    })
    .subscribe();
}

/* ── ring inbox ─────────────────────────────────────────────────────── */

/** Subscribes the per-user ring inbox. Call once on sign-in (SessionContext). */
export function startCallRuntime(userId: string, name: string) {
  if (ringChannel && myUserId === userId) return;
  stopCallRuntime();
  myUserId = userId;
  myName = name;
  ringChannel = supabase.channel(`ring:${userId}`, {
    config: { broadcast: { self: false } },
  });
  ringChannel
    .on('broadcast', { event: 'ring' }, ({ payload }: any) => {
      const st = callState();
      if (st.phase !== 'idle') {
        sendRingReply(st.sessionId ?? '', payload?.fromId, 'busy').catch(() => {});
        return;
      }
      set({
        phase: 'ringing',
        sessionId: String(payload.sessionId ?? ''),
        chatId: String(payload.chatId ?? ''),
        peer: { id: String(payload.fromId ?? ''), name: String(payload.name ?? 'Unknown') },
        error: null,
      });
    })
    .on('broadcast', { event: 'ring-accept' }, ({ payload }: any) => {
      if (callState().phase !== 'ringOut' || payload?.sessionId !== callState().sessionId) return;
      connectTimer = setTimeout(() => {
        if (callState().phase === 'connecting') fail('Did not link up in time');
      }, CONNECT_TIMEOUT_MS);
      beginMediaAsCaller();
    })
    .on('broadcast', { event: 'ring-decline' }, ({ payload }: any) => {
      if (payload?.sessionId !== callState().sessionId) return;
      const st = callState();
      if (st.phase === 'ringOut') {
        fail('They chose not to project');
      } else if (st.phase === 'ringing') {
        // The caller cancelled before we answered.
        toIdle();
      }
    })
    .on('broadcast', { event: 'busy' }, ({ payload }: any) => {
      if (
        callState().phase === 'ringOut' &&
        payload?.sessionId === callState().sessionId
      ) {
        fail('Their shadow is elsewhere');
      }
    })
    .subscribe();
}

export function stopCallRuntime() {
  if (ringChannel) {
    try {
      supabase.removeChannel(ringChannel);
    } catch {
      // best effort
    }
    ringChannel = null;
  }
  myUserId = null;
}

function sendRingReply(sessionId: string, toId: string, event: string): Promise<unknown> {
  if (!toId || !sessionId) return Promise.resolve();
  const channel = supabase.channel(`ring:${toId}`, {
    config: { broadcast: { self: false } },
  });
  return new Promise(resolve => {
    channel.subscribe((status: any) => {
      if (status !== 'SUBSCRIBED') {
        cleanup();
        resolve(undefined);
        return;
      }
      channel
        .send({ type: 'broadcast', event: `ring-${event}`, payload: { sessionId } })
        .then(() => {
          // Small grace period so in-flight sends land before teardown.
          setTimeout(() => resolve(undefined), 200);
        })
        .catch(() => resolve(undefined))
        .finally(() => setTimeout(cleanup, 250));
    });
  });

  function cleanup() {
    try {
      supabase.removeChannel(channel);
    } catch {
      // already gone
    }
  }
}

/* ── public actions (CallLayer + screens call these) ────────────────── */

export async function startCall(peer: CallPeer, chatId: string) {
  if (callState().phase !== 'idle') return;
  if (!(await ensureMic())) {
    set({ phase: 'failed', error: 'No microphone — livOn needs it to project', peer });
    return;
  }
  const sessionId = uid();
  set({
    phase: 'ringOut',
    sessionId,
    chatId,
    peer,
    error: null,
    startedAt: null,
    peerLevel: 0,
    selfLevel: 0,
  });
  await setInCall(true);
  const channel = supabase.channel(`ring:${peer.id}`, {
    config: { broadcast: { self: false } },
  });
  channel.subscribe((status: any) => {
    if (status === 'SUBSCRIBED') {
      channel
        .send({
          type: 'broadcast',
          event: 'ring',
          payload: { sessionId, chatId, fromId: myUserId, name: myName || 'livOn' },
        })
        .catch(() => {});
    }
    // Not subscribing simply loses the ring; the ring timer fails it.
    // Give the payload time to travel before the temp channel is torn down.
    setTimeout(() => {
      try {
        supabase.removeChannel(channel);
      } catch {
        // already gone
      }
    }, 2500);
  });

  clearTimers();
  ringTimer = setTimeout(() => {
    if (callState().phase === 'ringOut') fail('No answer');
  }, RING_TIMEOUT_MS);
}

/** Callee taps JOIN on the projection seal. */
export async function acceptIncoming() {
  const st = callState();
  if (st.phase !== 'ringing' || !st.sessionId) return;
  if (!(await ensureMic())) {
    set({ error: 'livOn needs the microphone to project' });
    return;
  }
  // Media first, subscribe second: the caller's offer must never land while
  // our answer machinery is still warming up (it would be lost instead of
  // queued, and the call would stall until the connect timeout).
  set({ phase: 'connecting' });
  await setInCall(true);
  const stream = await startLocalAudio();
  if (!stream) {
    fail('Could not open the microphone');
    return;
  }
  createPeer('callee');
  attachTracks(stream);
  joinCallChannel(st.sessionId);

  sendRingReply(st.sessionId, st.peer?.id ?? '', 'accept');
  startLevelBroadcast();

  // If the caller vanishes after accepting, we should not hang in limbo.
  if (!connectTimer) {
    connectTimer = setTimeout(() => {
      if (callState().phase === 'connecting') fail('The caller faded out');
    }, CONNECT_TIMEOUT_MS);
  }
}

/** Callee taps DISMISS on the projection seal. */
export async function declineIncoming() {
  const st = callState();
  if (st.phase !== 'ringing' || !st.sessionId) return;
  set({ phase: 'idle' });
  await sendRingReply(st.sessionId, st.peer?.id ?? '', 'decline');
  await toIdle();
}

/** Caller gives up before an answer. */
export async function cancelRing() {
  const st = callState();
  if (st.phase !== 'ringOut' || !st.sessionId) return;
  await sendRingReply(st.sessionId, st.peer?.id ?? '', 'decline');
  await toIdle();
}

/** Hang up from either side. */
export async function hangUp() {
  const st = callState();
  if (callChannel && st.sessionId) {
    callChannel
      .send({ type: 'broadcast', event: 'bye', payload: { sessionId: st.sessionId } })
      .catch(() => {});
  }
  await toIdle();
}

export function toggleMute() {
  const next = !callState().micMuted;
  set({ micMuted: next });
  try {
    localStream?.getAudioTracks?.().forEach((track: any) => {
      track.enabled = !next;
    });
  } catch {
    // best effort
  }
}

/* ── media setup once the ring settles ──────────────────────────────── */

/**
 * Caller side: the callee accepted, so join the room, build the peer, and
 * fire the offer. Kept after the callee's join+accept order so the offer
 * cannot beat the answer pipeline into existence.
 */
async function beginMediaAsCaller() {
  const st = callState();
  if (!st.sessionId || st.phase !== 'connecting') return;
  joinCallChannel(st.sessionId);
  startLevelBroadcast();
  const stream = await startLocalAudio();
  if (!stream) {
    fail('Could not open the microphone');
    return;
  }
  createPeer('caller');
  attachTracks(stream);
  const offer = await pc.createOffer().catch((e: any) => {
    console.log('[call] createOffer failed:', e?.message ?? e);
    return null;
  });
  if (!offer) {
    fail('Could not shape the projection');
    return;
  }
  await pc.setLocalDescription(offer);
  callChannel
    .send({ type: 'broadcast', event: 'offer', payload: { sessionId: st.sessionId, sdp: offer.sdp } })
    .catch(() => {});
}
