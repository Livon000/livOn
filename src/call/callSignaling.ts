/**
 * The Shadow Call engine: ring → accept → WebRTC audio → hang up, all on
 * Supabase Realtime channels (per the architecture in docs/shadow-call.md).
 *
 * Channel topology, all `broadcast`:
 *   ring:{userId}   — per-user inbox; carries ring / ring-decline / busy and the
 *                     legacy ring-accept fallback
 *   call:{session}  — per-call room; carries accept / offer / answer / ice /
 *                     roster / level / bye / leave
 *
 * The caller joins `call:{session}` *before* ringing, and the callee broadcasts
 * `accept` there once its mic is open. The room is a durable rendezvous; the
 * short-lived ring inbox is only a best-effort fallback because its
 * subscribe→send→teardown window can drop a reply.
 *
 * Direct calls have two participants. Corom calls ("Corom call") ring every
 * member of the group and build a full mesh: every participant holds one
 * RTCPeerConnection per other participant, so audio flows both ways between
 * everyone (not just through the caller). The deterministic offer rule in
 * `shouldOffer` prevents glare:
 *   - the host always offers to every guest;
 *   - two guests use the lexicographically smaller id as the offerer.
 *
 * NAT traversal: STUN for the easy paths plus TURN for carrier-grade NAT /
 * long-distance calls, where peer-to-peer UDP cannot punch through. TURN
 * candidates are often trickled *before* the remote description exists, so
 * every link queues candidates until `setRemoteDescription` has run.
 */
import { supabase } from '../supabase';
import { ensureMicPermission } from '../audio';
import { playCallEndSound } from '../media';
import { setPresenceFlags } from '../socket';
import { onMicLevel, startMicMeter, stopMicMeter } from './micMeter';
import { callState, useCallStore, type CallState, type CallPeer } from './callStore';
import { resetCallAudio, setCallActive, setSpeakerphone } from './audioRoute';
import { cancelCallNotification, getRingerMode, showMissedCallNotification } from '../notifications';
import {
  finishCallRecord,
  markCallAnswered,
  startCallRecord,
} from './callHistory';
import { api } from '../api';
import { openChat } from '../navigation/openChat';
import { currentIceServers, refreshIceServers } from './iceConfig';
import { canWirePeer, rosterParticipants, shouldOffer } from './mesh';
import { startRingback, stopRingback } from './ringback';
import {
  canRequestUpgrade,
  qualityFrom,
  resolveMediaIntent,
  shouldPromptUpgrade,
  upgradeStageAfter,
  videoProfileFor,
  type CallMode,
  type CallQuality,
} from './callMachine';
import { ensureCameraPermission } from './permissions';

const RING_TIMEOUT_MS = 60_000;
/**
 * How long the caller says SIGNALING… before falling back to PROJECTING….
 * The ring ack travels on a best-effort broadcast, so silence must not pin the
 * seal to SIGNALING… for the whole ring window.
 */
const RING_ACK_FALLBACK_MS = 3_000;
const CONNECT_TIMEOUT_MS = 22_000;
const LEVEL_TICK_MS = 350;
const LEVEL_EMA = 0.3;
/** Mesh caps out around four people on mobile uplinks. */
const MAX_COROM_PEERS = 4;

let myUserId: string | null = null;
let myName = '';
/** Our own avatar URL, carried in the ring so the callee can show a face. */
let myPhoto: string | null = null;
let ringChannel: any = null;
let callChannel: any = null;
let remoteUnsub: (() => void) | null = null;
let selfUnsub: (() => void) | null = null;
let levelTimer: ReturnType<typeof setInterval> | null = null;
let ringTimer: ReturnType<typeof setTimeout> | null = null;
let ringAckTimer: ReturnType<typeof setTimeout> | null = null;
/** Receiver-side ring window, so a dead caller cannot ring forever. */
let incomingRingTimer: ReturnType<typeof setTimeout> | null = null;
let connectTimer: ReturnType<typeof setTimeout> | null = null;

let localStream: any = null;
let hostId: string | null = null;
let callRoomPromise: Promise<void> | null = null;
let mediaStarted = false;

/** Guests that accepted this call (host side). */
let acceptedIds = new Set<string>();

/**
 * Everyone the host invited (host side). Kept separate from `state.peers`,
 * which only lists people who actually joined and got a media link: after the
 * first guest connects, `peers` is trimmed to the connected set, but later
 * invitees must still be dialled in when they eventually tap JOIN.
 */
let callInvitees: CallPeer[] = [];

/** Guards against a double JOIN from the seal + a notification action. */
let acceptInFlight = false;

type PeerLink = {
  pc: any;
  /** ICE candidates that arrived before the remote description. */
  pendingIce: any[];
  remoteSet: boolean;
  localSet: boolean;
  offering: boolean;
};

const links = new Map<string, PeerLink>();

/**
 * The ICE list comes from `ice.json` in Supabase Storage (see iceConfig.ts) so
 * TURN credentials can be rotated without shipping an APK. TURN is what makes
 * calls work across mobile carriers and different cities; with STUN alone only
 * same-network / easy-NAT calls connect, and the rest time out in "connecting".
 */
const iceConfig = () => ({
  iceServers: currentIceServers(),
  iceCandidatePoolSize: 4,
});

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
  // The caller hears the ringback until someone answers or the call is given
  // up on; every phase change funnels through here.
  if (patch.phase) syncRingback(patch.phase);
}

function syncRingback(phase: CallState['phase']) {
  if (phase === 'ringOut') {
    startRingback();
    return;
  }
  if (phase === 'ringing') {
    // The callee hears a ring tone only on a phone whose ringer is on; a
    // silent or vibrating phone rings through vibration alone, exactly like
    // the system dialer.
    if (typeof getRingerMode !== 'function') return;
    void getRingerMode()
      .then(mode => {
        if (mode === 'normal' && callState().phase === 'ringing') startRingback();
      })
      .catch(() => {});
    return;
  }
  stopRingback();
}

async function setInCall(inCall: boolean) {
  try {
    setPresenceFlags({ inCall });
  } catch {
    // presence is a nice-to-have, never a blocker
  }
}

function uniquePeers(peers: CallPeer[]): CallPeer[] {
  const seen = new Set<string>();
  const out: CallPeer[] = [];
  for (const p of peers) {
    if (!p?.id || p.id === myUserId || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push({ id: p.id, name: p.name || 'livOn' });
  }
  return out;
}

async function fail(message: string, outcome: 'declined' | 'busy' | 'missed' | 'failed' = 'failed') {
  console.log('[call] fail:', message);
  const st = callState();
  const keep = st.peers;
  clearTimers();
  // History and outcome: a call that never linked ends as declined, busy or
  // missed; anything else is a failed link.
  if (st.sessionId) {
    const status = outcome === 'declined' || outcome === 'busy' || outcome === 'missed'
      ? outcome
      : 'failed';
    finishCallRecord(st.sessionId, status);
  }
  set({ phase: 'failed', error: message, outcome, peer: keep[0] ?? null, peers: keep });
  teardownMedia();
  await setInCall(false);
}

function clearTimers() {
  if (ringTimer) clearTimeout(ringTimer);
  ringTimer = null;
  if (connectTimer) clearTimeout(connectTimer);
  connectTimer = null;
  if (ringAckTimer) clearTimeout(ringAckTimer);
  ringAckTimer = null;
  if (incomingRingTimer) clearTimeout(incomingRingTimer);
  incomingRingTimer = null;
}

/**
 * The caller walks away before the media links up (ring timeout, or CANCEL).
 * The callee must hear about it, otherwise its seal keeps ringing on a dead
 * session and answering it ends in "The caller faded out" a minute later.
 */
async function abandonCall(message: string) {
  const st = callState();
  if (st.sessionId) {
    console.log('[call] abandon', st.sessionId, message);
    await notifyPeersGone(st.sessionId, st.peers);
  }
  await fail(message, 'missed');
}

async function toIdle() {
  const st = callState();
  // A call that goes idle without a failure was either answered (hang-up) or
  // never picked up (the caller cancelled). Record whichever it was.
  if (st.phase === 'inCall') finishCallRecord(st.sessionId, 'ended');
  else if (st.phase === 'ringing' || st.phase === 'ringOut') {
    finishCallRecord(st.sessionId, 'missed');
  }
  stopRingback();
  clearTimers();
  teardownMedia();
  hostId = null;
  cancelCallNotification();
  useCallStore.getState().reset();
  void setCallActive(false, false);
  await setInCall(false);
  await resetCallAudio();
  await playCallEndSound();
}

/** Failure banners linger briefly, then the overlay dissolves. */
export async function dismissFailure() {
  if (callState().phase === 'failed') await toIdle();
}

/* ── WebRTC ─────────────────────────────────────────────────────────── */

function destroyLinks() {
  links.forEach(link => {
    try {
      link.pc?.close();
    } catch {
      // already closed
    }
  });
  links.clear();
  // A camera left running after the call is the worst kind of leak: the user
  // is no longer in a call but the capture light stays on. Release every
  // track explicitly before dropping the reference.
  stopLocalTracks();
  callRoomPromise = null;
  mediaStarted = false;
  acceptedIds = new Set();
  callInvitees = [];
}

function teardownMedia() {
  stopQualityMonitor();
  remoteUnsub?.();
  remoteUnsub = null;
  selfUnsub?.();
  selfUnsub = null;
  stopMicMeter();
  stopLevelBroadcast();
  destroyLinks();
  leaveCallChannel();
}

/** Mic permission is a dialogue — always pre-flight before ringing anyone. */
async function ensureMic(): Promise<boolean> {
  return ensureMicPermission();
}

function stopLocalTracks() {
  try {
    localStream?.getTracks?.().forEach((track: any) => {
      try {
        track.stop();
      } catch {
        // already stopped
      }
    });
  } catch {
    // nothing to release
  }
  localStream = null;
  set({ localStreamUrl: null, cameraOn: false, remoteStreams: {} });
}

/**
 * Opens the microphone, plus the camera when the call is (or has become) a
 * video call. One stream per call: adding video later means adding a track to
 * this same stream, not opening a second one, so the peer's connection keeps
 * its audio track throughout the upgrade.
 */
async function startLocalMedia(modeOverride?: CallMode): Promise<any | null> {
  if (localStream) return localStream;
  const mode = modeOverride ?? callState().mode;
  try {
    const stream = await webrtc().mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
      video:
        mode === 'video'
          ? {
              facingMode: callState().frontCamera ? 'user' : 'environment',
              width: { ideal: 1280 },
              height: { ideal: 720 },
              frameRate: { ideal: 24, max: 30 },
            }
          : false,
    });
    localStream = stream;
    let url: string | null = null;
    try {
      url = typeof stream.toURL === 'function' ? stream.toURL() : null;
    } catch {
      url = null;
    }
    set({
      localStreamUrl: url,
      cameraOn: mode === 'video' && (stream.getVideoTracks?.() ?? []).length > 0,
    });
    await startMicMeter(); // best effort — if it fails, auras stay ember
    selfUnsub = onMicLevel(level => set({ selfLevel: level }));
    return stream;
  } catch (e: any) {
    console.log('[call] getUserMedia failed:', e?.message ?? e);
    return null;
  }
}

function attachTracks(pc: any, stream: any) {
  stream.getTracks().forEach((track: any) => pc?.addTrack(track, stream));
}

function createLink(peerId: string): PeerLink {
  const existing = links.get(peerId);
  if (existing) return existing;

  const WebRTC = webrtc();
  const ice = iceConfig();
  const relayCount = ice.iceServers.filter(s => {
    const urls = Array.isArray(s.urls) ? s.urls : [s.urls];
    return urls.some(u => String(u).startsWith('turn:') || String(u).startsWith('turns:'));
  }).length;
  console.log('[call] ice config', ice.iceServers.length, 'servers,', relayCount, 'relay');
  const pc = new WebRTC.RTCPeerConnection(ice);
  const link: PeerLink = {
    pc,
    pendingIce: [],
    remoteSet: false,
    localSet: false,
    offering: false,
  };
  links.set(peerId, link);

  pc.onicecandidate = (event: any) => {
    const st = callState();
    if (event.candidate && callChannel && st.sessionId) {
      const raw = String(event.candidate.candidate ?? '');
      const kind = /typ (\w+)/.exec(raw)?.[1] ?? 'unknown';
      console.log('[call] ice out', peerId, kind);
      sendCall('ice', peerId, {
        candidate: {
          candidate: event.candidate.candidate,
          sdpMid: event.candidate.sdpMid,
          sdpMLineIndex: event.candidate.sdpMLineIndex,
        },
      });
    }
  };

  pc.ontrack = (event: any) => {
    // Remote audio plays through the audio manager on its own; video needs a
    // `RTCView`, which renders a stream URL rather than the stream object.
    const stream = event?.streams?.[0];
    if (!stream) return;
    let url: string | null = null;
    try {
      url = typeof stream.toURL === 'function' ? stream.toURL() : null;
    } catch {
      url = null;
    }
    if (!url) return;
    set({
      remoteStreams: { ...callState().remoteStreams, [peerId]: url },
      ...(event?.track?.kind === 'video' ? { remoteVideo: true, mode: 'video' as CallMode } : {}),
    });
    if (event?.track?.kind === 'video') {
      try {
        event.track.onended = () => {
          const current = callState();
          if (current.remoteVideo) set({ remoteVideo: false });
        };
      } catch {
        // detached track
      }
    }
  };

  pc.onconnectionstatechange = () => {
    const state = pc?.connectionState;
    console.log('[call] pc state', peerId, state);
    if (state === 'connected') {
      set({ reconnecting: false });
      markLinkConnected();
    } else if (state === 'disconnected') {
      // Usually a tunnel or a lift; ICE recovers and the UI says so gently.
      set({ reconnecting: true });
    } else if (state === 'failed') {
      if (!callState().isCorom) {
        if (callState().phase !== 'idle') fail('Connection lost');
      } else {
        removePeer(peerId);
      }
    }
  };

  if (localStream) attachTracks(pc, localStream);
  return link;
}

function destroyLink(peerId: string) {
  const link = links.get(peerId);
  if (!link) return;
  try {
    link.pc?.close();
  } catch {
    // already closed
  }
  links.delete(peerId);
}

function markLinkConnected() {
  console.log('[call] media connected', callState().sessionId);
  if (connectTimer) {
    clearTimeout(connectTimer);
    connectTimer = null;
  }
  markCallAnswered(callState().sessionId);
  startQualityMonitor();
  void setCallActive(true, callState().speakerOn);
  if (callState().phase === 'connecting') {
    set({ phase: 'inCall', startedAt: Date.now(), error: null, outcome: null });
  }
}

async function applyRemoteDescription(link: PeerLink, type: 'offer' | 'answer', sdp: string) {
  const RTCSession = webrtc().RTCSessionDescription;
  await link.pc.setRemoteDescription(new RTCSession({ type, sdp }));
  link.remoteSet = true;
  const queued = link.pendingIce;
  link.pendingIce = [];
  for (const candidate of queued) {
    try {
      const RTCIce = webrtc().RTCIceCandidate;
      await link.pc.addIceCandidate(new RTCIce(candidate));
    } catch {
      // A candidate gathered against a stale description is safe to drop.
    }
  }
}

async function offerTo(peerId: string, renegotiate = false) {
  if (!peerId || peerId === myUserId) return;
  const existing = links.get(peerId);
  if (existing && (existing.localSet || existing.offering) && !renegotiate) return;
  const link = existing ?? createLink(peerId);
  // Hanging up during the accept handshake closes the link; a fresh offer on
  // it would only log "Called in wrong state: closed".
  if ((link.pc as any)?.signalingState === 'closed') return;
  if (renegotiate) {
    // A new track (the camera coming on) needs a fresh offer. The old SDP is
    // still applied on both sides; `createOffer` simply describes the new set.
    link.localSet = false;
  }
  link.offering = true;
  try {
    const offer = await link.pc.createOffer();
    await link.pc.setLocalDescription(offer);
    link.localSet = true;
    sendCall('offer', peerId, { sdp: offer.sdp, media: callState().mode });
  } catch (e: any) {
    console.log('[call] createOffer failed:', e?.message ?? e);
  } finally {
    link.offering = false;
  }
}

async function handleOffer(fromId: string, sdp: string, media?: string) {
  console.log('[call] offer received', callState().sessionId, 'from', fromId);
  if (media === 'video' && callState().mode !== 'video') {
    set({ mode: 'video', remoteVideo: true });
  }
  const link = createLink(fromId);
  try {
    await applyRemoteDescription(link, 'offer', sdp);
    const answer = await link.pc.createAnswer();
    await link.pc.setLocalDescription(answer);
    link.localSet = true;
    sendCall('answer', fromId, { sdp: answer.sdp });
  } catch (e: any) {
    console.log('[call] answering failed:', e?.message ?? e);
    if (!callState().isCorom) fail('Could not agree on the call format');
  }
}

async function handleAnswer(fromId: string, sdp: string) {
  const link = links.get(fromId);
  if (!link) return;
  try {
    await applyRemoteDescription(link, 'answer', sdp);
  } catch (e: any) {
    console.log('[call] remote answer failed:', e?.message ?? e);
  }
}

async function addRemoteIce(fromId: string, candidate: any) {
  if (!candidate) return;
  const link = createLink(fromId);
  if (!link.remoteSet) {
    link.pendingIce.push(candidate);
    return;
  }
  try {
    const RTCIce = webrtc().RTCIceCandidate;
    await link.pc.addIceCandidate(new RTCIce(candidate));
  } catch (e: any) {
    console.log('[call] ice failed:', e?.message ?? e);
  }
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
      sendCall('level', null, { level: callState().selfLevel });
    }
  }, LEVEL_TICK_MS);
}

/* ── call channel ───────────────────────────────────────────────────── */

function sendCall(
  event: string,
  toId: string | null,
  payload: Record<string, any>
): Promise<unknown> {
  if (!callChannel) return Promise.resolve();
  return callChannel
    .send({
      type: 'broadcast',
      event,
      payload: {
        sessionId: callState().sessionId,
        fromId: myUserId,
        ...(toId ? { toId } : {}),
        ...payload,
      },
    })
    .catch(() => {});
}

/**
 * Tells every invitee that the caller is gone: `bye` on the call room for a
 * callee that already joined it, plus a `ring-decline` on the per-user ring
 * inbox for one that is still sitting on the seal (and never joined the room).
 *
 * Without this a caller timeout left the callee's seal ringing on a dead
 * session; answering it ended in "The caller faded out" a minute later.
 */
async function notifyPeersGone(sessionId: string, peers: CallPeer[]) {
  if (!sessionId) return;
  await Promise.all([
    sendCall('bye', null, {}),
    ...peers.map(p => sendRingReply(sessionId, p.id, 'decline')),
  ]);
}

function leaveCallChannel() {
  if (callChannel) {
    dropChannel(callChannel);
  }
  callChannel = null;
  callRoomPromise = null;
}

/**
 * Removes a realtime channel without leaving an unhandled rejection behind.
 * `removeChannel` resolves a promise; when the socket is mid-teardown that
 * rejection bubbles up as "Uncaught (in promise)" in the app.
 */
function dropChannel(channel: any) {
  try {
    const result = supabase.removeChannel(channel);
    if (result && typeof (result as any).catch === 'function') {
      (result as any).catch(() => {});
    }
  } catch {
    // already gone
  }
}

/**
 * Host-side roster: only guests that actually accepted can be dialled.
 *
 * `callInvitees` (not `state.peers`) is the source, because `state.peers` is
 * trimmed to connected people as they join — using it would lose every guest
 * who answers after the first one.
 */
function broadcastRoster() {
  const st = callState();
  const invited = callInvitees.length > 0 ? callInvitees : st.peers;
  const participants = rosterParticipants(myUserId, myName, invited, acceptedIds);
  const payload = {
    hostId,
    isCorom: st.isCorom,
    coromName: st.coromName,
    participants,
  };
  sendCall('roster', null, payload);
  // Broadcasts are self:false, so the host never hears its own roster. Apply
  // it locally as well: the host's participant list must contain exactly the
  // people who joined, otherwise its UI shows invitees that never answered.
  applyRoster(payload);
}

function applyRoster(payload: any) {
  const participants: CallPeer[] = Array.isArray(payload?.participants)
    ? payload.participants
        .map((p: any) => ({ id: String(p?.id ?? ''), name: String(p?.name ?? 'livOn') }))
        .filter((p: CallPeer) => !!p.id)
    : [];
  hostId = payload?.hostId ? String(payload.hostId) : hostId;
  const others = uniquePeers(participants);
  set({
    peers: others,
    peer: others[0] ?? callState().peer,
    hostId,
    isCorom: payload?.isCorom === true,
    coromName: payload?.coromName ? String(payload.coromName) : callState().coromName,
  });

  // A new roster means new guests may need a link. The deterministic rule
  // guarantees exactly one side offers for every pair.
  if (myUserId && hostId) {
    others.forEach(p => {
      if (shouldOffer(hostId, myUserId as string, p.id)) void offerTo(p.id);
    });
  }
}

function removePeer(peerId: string) {
  destroyLink(peerId);
  acceptedIds.delete(peerId);
  const st = callState();
  const peers = st.peers.filter(p => p.id !== peerId);
  const levels = { ...st.peerLevels };
  delete levels[peerId];
  set({ peers, peer: peers[0] ?? null, peerLevels: levels });
  if (st.isCorom && peers.length === 0 && st.phase !== 'ringOut') {
    void toIdle();
  }
}

/** Joins the per-call room. Resolves once the channel is SUBSCRIBED. */
function joinCallChannel(sessionId: string): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    const settle = (err: Error | null) => {
      if (settled) return;
      settled = true;
      err ? reject(err) : resolve();
    };
    const joinGuard = setTimeout(() => settle(new Error('join timed out')), 10_000);

    leaveCallChannel();
    callChannel = supabase.channel(`call:${sessionId}`, {
      config: { broadcast: { self: false } },
    });

    callChannel
      .on('broadcast', { event: 'accept' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        // Only the host wires guests in and owns the roster. Guests learn
        // about each other from that roster, never from raw accepts.
        if (!myUserId || hostId !== myUserId) return;
        handlePeerAccepted(String(payload?.fromId ?? ''), payload?.mode);
      })
      .on('broadcast', { event: 'level' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        const id = String(payload?.fromId ?? '');
        if (!id || id === myUserId) return;
        const incoming = Number(payload.level) || 0;
        const prev = callState().peerLevels[id] ?? 0;
        set({
          peerLevels: {
            ...callState().peerLevels,
            [id]: prev + (incoming - prev) * LEVEL_EMA,
          },
        });
      })
      .on('broadcast', { event: 'roster' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        applyRoster(payload);
      })
      .on('broadcast', { event: 'offer' }, ({ payload }: any) => {
        if (
          payload?.sessionId !== sessionId ||
          payload?.toId !== myUserId ||
          typeof payload.sdp !== 'string' ||
          !payload?.fromId
        ) {
          return;
        }
        void handleOffer(String(payload.fromId), payload.sdp, payload.media);
      })
      .on('broadcast', { event: 'media' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        if (payload?.fromId === myUserId) return;
        const media = payload?.media === 'video' ? 'video' : 'voice';
        set({ remoteVideo: media === 'video' });
        if (media === 'video' && callState().mode === 'video') set({ mode: 'video' });
      })
      .on('broadcast', { event: 'video-ask' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        if (payload?.fromId === myUserId) return;
        if (!shouldPromptUpgrade(callState())) return;
        set({ upgrade: upgradeStageAfter(callState().upgrade, 'ask') });
      })
      .on('broadcast', { event: 'video-yes' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        if (payload?.fromId === myUserId) return;
        if (callState().upgrade !== 'outgoing') return;
        set({ upgrade: upgradeStageAfter(callState().upgrade, 'accept') });
        void goVideo();
      })
      .on('broadcast', { event: 'video-no' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        if (payload?.fromId === myUserId) return;
        if (callState().upgrade !== 'outgoing') return;
        set({
          upgrade: upgradeStageAfter(callState().upgrade, 'decline'),
          notice: 'They chose to stay on voice.',
        });
        // The request is over: let the pill fall back to offering it again,
        // and clear the one-line answer after it has been read.
        setTimeout(() => {
          if (callState().upgrade === 'declined') set({ upgrade: 'idle' });
          if (callState().notice === 'They chose to stay on voice.') set({ notice: null });
        }, 4_000);
      })
      .on('broadcast', { event: 'answer' }, ({ payload }: any) => {
        if (
          payload?.sessionId !== sessionId ||
          payload?.toId !== myUserId ||
          typeof payload.sdp !== 'string' ||
          !payload?.fromId
        ) {
          return;
        }
        void handleAnswer(String(payload.fromId), payload.sdp);
      })
      .on('broadcast', { event: 'ice' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId || payload?.toId !== myUserId) return;
        if (!payload?.fromId) return;
        void addRemoteIce(String(payload.fromId), payload.candidate);
      })
      .on('broadcast', { event: 'bye' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        const from = String(payload?.fromId ?? '');
        console.log('[call] bye', sessionId, 'from', from);
        const st = callState();
        if (!st.isCorom || !hostId || from === hostId || !from) {
          void toIdle();
        } else {
          removePeer(from);
        }
      })
      .on('broadcast', { event: 'leave' }, ({ payload }: any) => {
        if (payload?.sessionId !== sessionId) return;
        if (payload?.fromId) removePeer(String(payload.fromId));
      })
      .subscribe((status: any) => {
        if (settled) return;
        if (status === 'SUBSCRIBED') {
          clearTimeout(joinGuard);
          settle(null);
        } else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT' || status === 'CLOSED') {
          settle(new Error(`call channel ${String(status).toLowerCase()}`));
        }
      });
  });
}

/** Join the room, open the mic, and apply the chosen audio route once. */
async function ensureCallRoom(): Promise<boolean> {
  const st = callState();
  if (!st.sessionId) return false;
  try {
    if (!callRoomPromise) {
      callRoomPromise = joinCallChannel(st.sessionId).catch(e => {
        callRoomPromise = null;
        throw e;
      });
    }
    await callRoomPromise;
  } catch (e: any) {
    console.log('[call] call channel failed:', e?.message ?? e);
    fail('Could not open the link');
    return false;
  }
  if (!mediaStarted) {
    const stream = await startLocalMedia();
    if (!stream) {
      fail('Could not open the microphone');
      return false;
    }
    mediaStarted = true;
    await setSpeakerphone(callState().speakerOn);
    void setCallActive(true, callState().speakerOn);
    startLevelBroadcast();
  }
  return true;
}

/**
 * Opens the per-call room *before* ringing, without touching the microphone.
 *
 * The callee's `accept` is broadcast on this room, so the room must already be
 * joined when they tap JOIN. Waiting for the short-lived ring reply was
 * fragile: the subscribe → send → teardown race could drop the accept and
 * leave the caller stuck on PROJECTING… forever.
 */
function preopenCallRoom(sessionId: string) {
  if (callRoomPromise) return;
  callRoomPromise = joinCallChannel(sessionId).catch(e => {
    callRoomPromise = null;
    throw e;
  });
  // If nobody accepts, ensureCallRoom is never called to consume the failure;
  // swallow it here so it does not surface as an unhandled rejection.
  callRoomPromise.catch(() => {});
}

/* ── ring inbox ─────────────────────────────────────────────────────── */

/**
 * The caller-side handling of an accepted invite. Used by both the legacy
 * `ring-accept` reply and the durable `accept` event on the call room. Safe to
 * call more than once for the same peer (retries / duplicate delivery).
 */
function handlePeerAccepted(peerId: string, acceptedMode?: string) {
  const st = callState();
  if (!peerId || peerId === myUserId) return;
  // A third participant usually answers *after* the first link is already up,
  // so `inCall` must be a valid phase here, not just ringOut/connecting.
  if (!canWirePeer(st.phase)) return;
  // Guests repeat their accept until an offer lands, so ignore duplicates once
  // this peer is already wired; otherwise every repeat re-broadcasts a roster.
  if (acceptedIds.has(peerId) && links.get(peerId)?.remoteSet) return;
  console.log('[call] peer accepted', st.sessionId, peerId, acceptedMode ?? '');
  acceptedIds.add(peerId);
  // "Accept as voice only" on a video ring: stop publishing the camera there
  // and then, so the call really is a voice call on both phones. Without this
  // the caller kept streaming a face the receiver had just declined.
  if (acceptedMode === 'voice' && callState().mode === 'video') {
    try {
      (localStream?.getVideoTracks?.() ?? []).forEach((track: any) => {
        track.enabled = false;
      });
    } catch {
      // Track already released with the call.
    }
    const name = st.peers.find(p => p.id === peerId)?.name ?? 'They';
    set({
      mode: 'voice',
      cameraOn: false,
      remoteVideo: false,
      notice: `${name} answered with voice only.`,
    });
    sendCall('media', null, { media: 'voice' });
  }
  const alreadyLinked = st.phase === 'inCall';
  if (ringTimer) {
    clearTimeout(ringTimer);
    ringTimer = null;
  }
  if (callState().phase === 'ringOut') set({ phase: 'connecting' });
  if (!connectTimer && !alreadyLinked) {
    connectTimer = setTimeout(() => {
      if (callState().phase === 'connecting') fail('Did not link up in time', 'failed');
    }, CONNECT_TIMEOUT_MS);
  }
  void (async () => {
    if (!(await ensureCallRoom())) return;
    broadcastRoster();
    if (myUserId && hostId === myUserId) await offerTo(peerId);
  })();

  // A lost offer would leave the newcomer in `connecting` until the timer
  // fires (or forever, once the call is already live). Re-send once if the
  // answer never came back: the room is durable, but a broadcast sent while
  // the newcomer's channel is still settling is not.
  setTimeout(() => {
    const now = callState();
    if (now.sessionId !== st.sessionId) return;
    if (now.phase === 'idle' || now.phase === 'failed') return;
    const link = links.get(peerId);
    if (link?.remoteSet) return;
    console.log('[call] re-offer', st.sessionId, peerId);
    if (link) {
      link.localSet = false;
      link.offering = false;
    }
    void offerTo(peerId);
  }, 6_000);
}

/** Subscribes the per-user ring inbox. Call once on sign-in (SessionContext). */
export function startCallRuntime(userId: string, name: string, photo?: string | null) {
  if (ringChannel && myUserId === userId) return;
  stopCallRuntime();
  myUserId = userId;
  myName = name;
  myPhoto = photo ?? null;
  // Prefetch TURN credentials so the first call does not wait on the network.
  void refreshIceServers();
  ringChannel = supabase.channel(`ring:${userId}`, {
    config: { broadcast: { self: false } },
  });
  ringChannel
    .on('broadcast', { event: 'ring' }, ({ payload }: any) => {
      const st = callState();
      if (st.phase !== 'idle') {
        // Answer the *incoming* session, not our own live call: the caller
        // matches the reply against the session it is ringing, so a reply
        // stamped with the busy side's session was silently ignored and left
        // it on SIGNALING… until the ring timeout.
        void sendRingReply(
          String(payload?.sessionId ?? ''),
          String(payload?.fromId ?? ''),
          'busy'
        );
        return;
      }
      const caller: CallPeer = {
        id: String(payload.fromId ?? ''),
        name: String(payload.name ?? 'Unknown'),
        photo: payload?.photo ? String(payload.photo) : null,
      };
      const corom = payload?.kind === 'corom';
      const ringMode: CallMode = payload?.mode === 'video' ? 'video' : 'voice';
      console.log('[call] ring received', payload?.sessionId, 'from', payload?.fromId);
      set({
        phase: 'ringing',
        sessionId: String(payload.sessionId ?? ''),
        chatId: String(payload.chatId ?? ''),
        peer: caller,
        peers: [caller],
        hostId: String(payload.hostId ?? caller.id),
        isCorom: corom,
        coromName: payload?.coromName ? String(payload.coromName) : null,
        error: null,
        incomingMode: ringMode,
        mode: ringMode,
        remoteVideo: ringMode === 'video',
        cameraOn: false,
        upgrade: 'idle',
        notice: null,
        quality: 'good',
        reconnecting: false,
      });
      // Tell the caller the ring landed on this phone: their seal moves from
      // SIGNALING… to PROJECTING… the way a normal dialer says "Ringing…".
      const ackSession = String(payload.sessionId ?? '');
      acknowledgeRing(ackSession, String(payload.fromId ?? ''), () => {
        const now = callState();
        return now.phase === 'ringing' && now.sessionId === ackSession;
      });

      startCallRecord({
        sessionId: ackSession,
        userId: myUserId,
        direction: 'incoming',
        peerId: caller.id,
        peerName: caller.name,
        chatId: String(payload.chatId ?? ''),
        kind: corom ? 'corom' : 'direct',
        coromName: payload?.coromName ? String(payload.coromName) : null,
        mode: ringMode,
      });

      // The caller is supposed to cancel at 60 s; if its process died instead,
      // stop ringing here rather than buzzing until the app is killed.
      if (incomingRingTimer) clearTimeout(incomingRingTimer);
      incomingRingTimer = setTimeout(() => {
        const now = callState();
        if (now.phase !== 'ringing' || now.sessionId !== ackSession) return;
        console.log('[call] incoming ring timed out', ackSession);
        finishCallRecord(ackSession, 'missed');
        showMissedCallNotification(caller.name, String(payload.chatId ?? ''), caller.id);
        void toIdle();
      }, RING_TIMEOUT_MS + 5_000);
    })
    .on('broadcast', { event: 'ring-ringing' }, ({ payload }: any) => {
      if (payload?.sessionId !== callState().sessionId) return;
      if (callState().phase !== 'ringOut') return;
      const from = String(payload?.fromId ?? '');
      const ringingPeers = from
        ? { ...callState().ringingPeers, [from]: true }
        : callState().ringingPeers;
      if (callState().peerRinging && ringingPeers === callState().ringingPeers) return;
      if (ringAckTimer) clearTimeout(ringAckTimer);
      ringAckTimer = null;
      console.log('[call] ring reached peer', payload?.sessionId, from);
      set({ peerRinging: true, ringingPeers });
    })
    .on('broadcast', { event: 'ring-accept' }, ({ payload }: any) => {
      if (payload?.sessionId !== callState().sessionId) return;
      handlePeerAccepted(String(payload?.fromId ?? ''));
    })
    .on('broadcast', { event: 'ring-decline' }, ({ payload }: any) => {
      if (payload?.sessionId !== callState().sessionId) return;
      const st = callState();
      const from = String(payload?.fromId ?? '');
      if (st.phase === 'ringing') {
        // The caller cancelled before we answered: that is a missed call.
        finishCallRecord(st.sessionId, 'missed');
        showMissedCallNotification(st.peer?.name ?? 'livOn', st.chatId ?? '', st.peer?.id ?? '');
        void toIdle();
        return;
      }
      if (st.phase === 'ringOut' || st.phase === 'connecting') {
        if (!st.isCorom) {
          if (st.phase === 'ringOut') {
            void fail('They chose not to project', 'declined');
          } else {
            removePeer(from);
            if (callState().peers.length === 0) void toIdle();
          }
          return;
        }
        if (from) {
          acceptedIds.delete(from);
          removePeer(from);
        }
        if (callState().phase === 'ringOut' && acceptedIds.size === 0) {
          void fail('No one joined the Corom call');
        }
      }
    })
    // Replies on the ring inbox are always prefixed (`ring-busy`); listening
    // for a bare `busy` is why a receiver in another call used to be ignored.
    .on('broadcast', { event: 'ring-busy' }, ({ payload }: any) => {
      const st = callState();
      if (payload?.sessionId !== st.sessionId) return;
      const from = String(payload?.fromId ?? '');
      if (st.phase === 'ringOut' && !st.isCorom) {
        void fail('Their shadow is elsewhere', 'busy');
        return;
      }
      if (from) {
        acceptedIds.delete(from);
        removePeer(from);
      }
      if (callState().phase === 'ringOut' && acceptedIds.size === 0) {
        void fail('Everyone is in another call');
      }
    })
    .subscribe();
}

export function stopCallRuntime() {
  if (ringChannel) {
    dropChannel(ringChannel);
    ringChannel = null;
  }
  myUserId = null;
}

/**
 * Stops showing SIGNALING… when no acknowledgement ever arrives.
 *
 * The ack is an ordinary realtime broadcast, so it can be missed (offline
 * receiver, channel settling, a busy inbox). Ringing does not depend on it:
 * the caller falls back to PROJECTING… after a short silence instead of
 * sitting on SIGNALING… for the full ring window.
 */
function armRingAckFallback() {
  if (ringAckTimer) clearTimeout(ringAckTimer);
  ringAckTimer = setTimeout(() => {
    ringAckTimer = null;
    const st = callState();
    if (st.phase !== 'ringOut' || st.peerRinging) return;
    console.log('[call] ring ack missing — falling back to projecting', st.sessionId);
    set({ peerRinging: true });
  }, RING_ACK_FALLBACK_MS);
}

/** Delays at which the receiver repeats its acknowledgement. */
const RING_ACK_SENDS_MS = [0, 700, 2_500];

/**
 * The one ring acknowledgement every receiver path uses:
 *
 *   - the realtime `ring` broadcast (app open, channel live),
 *   - `handleIncomingCallPush` (app open, the push wins the race),
 *   - `pushBackground` (app backgrounded or killed → headless handler).
 *
 * Keeping all three on this single function is what stops the paths from
 * drifting: same event name (`ring-ringing`), same payload, same repeats. A
 * single broadcast can be lost while the caller's socket settles, so it is
 * sent up to three times.
 *
 * `stillRinging` lets a foreground path stop repeating once the user has
 * answered, declined, or another call took over. The headless path has no
 * live call state and passes nothing; the extra sends are harmless because the
 * caller only honours the first one.
 */
export function acknowledgeRing(
  sessionId: string,
  callerId: string,
  stillRinging?: () => boolean
): void {
  if (!sessionId || !callerId) return;
  for (const delay of RING_ACK_SENDS_MS) {
    const send = () => {
      if (stillRinging && !stillRinging()) return;
      void sendRingReply(sessionId, callerId, 'ringing');
    };
    if (delay === 0) send();
    else setTimeout(send, delay);
  }
}

function sendRingReply(sessionId: string, toId: string, event: string): Promise<unknown> {
  if (!toId || !sessionId) return Promise.resolve();
  const channel = supabase.channel(`ring:${toId}`, {
    config: { broadcast: { self: false } },
  });
  return new Promise(resolve => {
    const payload = { sessionId, fromId: myUserId, name: myName };
    channel.subscribe((status: any) => {
      if (status !== 'SUBSCRIBED') {
        cleanup();
        resolve(undefined);
        return;
      }
      // Send a few times: the receiver's channel can still be settling even
      // though ours reports SUBSCRIBED, and a dropped reply strands the call.
      let attempts = 0;
      const sendOnce = () => {
        channel
          .send({ type: 'broadcast', event: `ring-${event}`, payload })
          .catch(() => {});
        attempts += 1;
        if (attempts < 3) {
          setTimeout(sendOnce, 350);
        } else {
          setTimeout(() => resolve(undefined), 250);
          setTimeout(cleanup, 700);
        }
      };
      sendOnce();
    });
  });

  function cleanup() {
    dropChannel(channel);
  }
}

/** One ring channel per invitee; broadcasts self:false so the caller's own
 *  inbox never sees its own ring. */
function ringPeer(peer: CallPeer, payload: Record<string, any>) {
  const channel = supabase.channel(`ring:${peer.id}`, {
    config: { broadcast: { self: false } },
  });
  channel.subscribe((status: any) => {
    if (status === 'SUBSCRIBED') {
      channel.send({ type: 'broadcast', event: 'ring', payload }).catch(() => {});
    }
    setTimeout(() => {
      dropChannel(channel);
    }, 2500);
  });
}

/** Ask the notify-call Edge Function to wake backgrounded / killed phones. */
function sendCallPush(toIds: string[], payload: Record<string, any>) {
  if (!toIds.length) return;
  try {
    supabase.functions
      .invoke('notify-call', { body: { toIds, ...payload } })
      .catch((e: any) => console.log('[call] push failed:', e?.message ?? e));
  } catch {
    // The Edge Function may not be deployed yet; realtime ringing still works.
  }
}

/* ── video: publishing, upgrading, and adapting ─────────────────────── */

let qualityTimer: ReturnType<typeof setInterval> | null = null;
let lastQuality: CallQuality = 'good';

function stopQualityMonitor() {
  if (qualityTimer) clearInterval(qualityTimer);
  qualityTimer = null;
  lastQuality = 'good';
}

function videoSenderOf(pc: any): any | null {
  try {
    return (
      pc?.getSenders?.().find((sender: any) => sender?.track?.kind === 'video') ?? null
    );
  } catch {
    return null;
  }
}

/**
 * Turns the quality pill and the encoder ladder down together. Audio is never
 * sacrificed: only the video sender is constrained, so a bad uplink costs
 * sharpness before it costs words.
 */
async function applyVideoProfile(quality: CallQuality) {
  if (quality === lastQuality) return;
  lastQuality = quality;
  const profile = videoProfileFor(quality);
  try {
    const track = (localStream?.getVideoTracks?.() ?? [])[0];
    if (track?.applyConstraints) {
      await track.applyConstraints({
        width: { ideal: profile.width },
        height: { ideal: profile.height },
        frameRate: { ideal: profile.frameRate },
      });
    }
  } catch {
    // Some devices ignore constraints; the bitrate cap still applies.
  }
  for (const link of links.values()) {
    const sender = videoSenderOf(link.pc);
    if (!sender?.getParameters || !sender?.setParameters) continue;
    try {
      const params = sender.getParameters();
      if (!params.encodings || params.encodings.length === 0) params.encodings = [{}];
      params.encodings[0].maxBitrate = profile.maxBitrate;
      await sender.setParameters(params);
    } catch {
      // Older implementations report "not implemented"; ignore.
    }
  }
}

async function sampleQuality(pc: any) {
  if (!pc?.getStats) return;
  try {
    const report = await pc.getStats();
    let rttMs = 0;
    let lossPct = 0;
    let bitrateKbps = 0;
    report?.forEach?.((entry: any) => {
      if (entry?.type === 'remote-inbound-rtp' && entry?.kind === 'video') {
        if (typeof entry.roundTripTime === 'number') rttMs = entry.roundTripTime * 1000;
        if (typeof entry.fractionLost === 'number') lossPct = entry.fractionLost * 100;
      }
      if (entry?.type === 'outbound-rtp' && entry?.kind === 'video') {
        if (typeof entry.targetBitrate === 'number') bitrateKbps = entry.targetBitrate / 1000;
      }
    });
    const quality = qualityFrom({ rttMs, lossPct, bitrateKbps });
    if (quality !== callState().quality) set({ quality });
    if (callState().mode === 'video') void applyVideoProfile(quality);
  } catch {
    // Stats are advisory; a failure must not disturb the call.
  }
}

function startQualityMonitor() {
  stopQualityMonitor();
  qualityTimer = setInterval(() => {
    const first = [...links.values()][0];
    if (!first) return;
    void sampleQuality(first.pc);
  }, 3_000);
}

/** Starts publishing the camera on a call that is already live. */
async function goVideo(): Promise<boolean> {
  if (callState().mode === 'video' && callState().cameraOn) return true;
  const granted = await ensureCameraPermission();
  if (!granted) {
    set({
      upgrade: 'idle',
      notice: 'Camera access is off — the call stays on voice.',
    });
    return false;
  }
  try {
    let stream = localStream;
    if (!stream) {
      stream = await startLocalMedia('video');
      if (!stream) return false;
    }
    if ((stream.getVideoTracks?.() ?? []).length === 0) {
      const videoOnly = await webrtc().mediaDevices.getUserMedia({
        video: {
          facingMode: callState().frontCamera ? 'user' : 'environment',
          width: { ideal: 1280 },
          height: { ideal: 720 },
          frameRate: { ideal: 24, max: 30 },
        },
        audio: false,
      });
      const track = videoOnly.getVideoTracks?.()[0];
      if (!track) return false;
      try {
        stream.addTrack(track);
      } catch {
        // Older builds return a read-only stream; attach the track alone.
      }
      set({ localStreamUrl: stream.toURL?.() ?? callState().localStreamUrl });
    }
    set({ mode: 'video', cameraOn: true, upgrade: 'accepted' });
    const tracks = stream.getVideoTracks?.() ?? [];
    // Existing links need the new track and a renegotiation; new links pick it
    // up from `attachTracks` when they are created.
    const peerIds: string[] = [];
    for (const [peerId, link] of links) {
      peerIds.push(peerId);
      const already = (link.pc.getSenders?.() ?? []).some(
        (sender: any) => sender?.track?.kind === 'video'
      );
      if (!already && tracks[0]) {
        try {
          link.pc.addTrack(tracks[0], stream);
        } catch {
          // A closed link drops out with the call.
        }
      }
    }
    // Both sides add a track at once when both accept, and two simultaneous
    // offers collide (glare). The host offers first; the guest follows shortly
    // after, which also picks up the guest's own new m-line.
    const host = callState().hostId;
    if (myUserId && host === myUserId) {
      peerIds.forEach(peerId => void offerTo(peerId, true));
    } else {
      setTimeout(() => {
        if (callState().sessionId && callState().cameraOn) {
          peerIds.forEach(peerId => void offerTo(peerId, true));
        }
      }, 900);
    }
    sendCall('media', null, { media: 'video' });
    return true;
  } catch (e: any) {
    console.log('[call] video failed:', e?.message ?? e);
    set({ notice: 'The camera could not be started.' });
    return false;
  }
}

/* ── public actions (CallLayer + screens call these) ────────────────── */

export async function startCall(peer: CallPeer, chatId: string, intent: CallMode = 'voice') {
  if (callState().phase !== 'idle') return;
  await refreshIceServers();
  // The camera is asked for up front on a video call, so a refusal can be
  // handled before anyone is rung (rather than ringing and then failing).
  const camera = intent === 'video' ? await ensureCameraPermission() : false;
  const mic = await ensureMic();
  const resolved = resolveMediaIntent(intent, { mic, camera });
  if (!mic) {
    set({ phase: 'failed', error: resolved.notice, peer });
    return;
  }
  const sessionId = uid();
  hostId = myUserId;
  acceptedIds = new Set();
  callInvitees = [peer];
  set({
    phase: 'ringOut',
    sessionId,
    chatId,
    peer,
    peers: [peer],
    hostId,
    isCorom: false,
    coromName: null,
    peerRinging: false,
    ringingPeers: {},
    outcome: null,
    error: null,
    startedAt: null,
    peerLevels: {},
    selfLevel: 0,
    mode: resolved.mode,
    incomingMode: resolved.mode,
    cameraOn: resolved.mode === 'video',
    remoteVideo: false,
    remoteStreams: {},
    upgrade: 'idle',
    notice: resolved.notice,
    quality: 'good',
    reconnecting: false,
  });
  startCallRecord({
    sessionId,
    userId: myUserId,
    direction: 'outgoing',
    peerId: peer.id,
    peerName: peer.name,
    chatId,
    kind: 'direct',
    coromName: null,
    mode: resolved.mode,
  });
  await setInCall(true);
  // Join the room before ringing so the callee's accept has somewhere to land.
  preopenCallRoom(sessionId);
  const ringPayload = {
    sessionId,
    chatId,
    fromId: myUserId,
    name: myName || 'livOn',
    photo: myPhoto,
    kind: 'direct',
    mode: resolved.mode,
    hostId,
    ts: Date.now(),
  };
  ringPeer(peer, ringPayload);
  sendCallPush([peer.id], ringPayload);

  clearTimers();
  armRingAckFallback();
  ringTimer = setTimeout(() => {
    if (callState().phase === 'ringOut') void abandonCall('No answer');
  }, RING_TIMEOUT_MS);
}

/**
 * Start a group call in a Corom. `peers` are the other members; they are
 * ringed individually, and everyone who accepts joins the same mesh room.
 */
export async function startCoromCall(
  chatId: string,
  coromName: string,
  peers: CallPeer[]
) {
  if (callState().phase !== 'idle') return;
  const invitees = uniquePeers(peers).slice(0, MAX_COROM_PEERS);
  if (invitees.length === 0) {
    set({ phase: 'failed', error: 'No one else is in this Corom yet' });
    return;
  }
  if (!(await ensureMic())) {
    set({
      phase: 'failed',
      error: 'No microphone — livOn needs it to project',
      peer: invitees[0],
      peers: invitees,
    });
    return;
  }
  const sessionId = uid();
  hostId = myUserId;
  acceptedIds = new Set();
  callInvitees = invitees;
  set({
    phase: 'ringOut',
    sessionId,
    chatId,
    peer: invitees[0],
    peers: invitees,
    hostId,
    isCorom: true,
    coromName,
    peerRinging: false,
    ringingPeers: {},
    outcome: null,
    error: null,
    startedAt: null,
    peerLevels: {},
    selfLevel: 0,
    // Corom calls stay an audio mesh; video is a one-to-one feature.
    mode: 'voice',
    incomingMode: 'voice',
    cameraOn: false,
    remoteVideo: false,
    remoteStreams: {},
    upgrade: 'idle',
    notice: null,
    quality: 'good',
    reconnecting: false,
  });
  startCallRecord({
    sessionId,
    userId: myUserId,
    direction: 'outgoing',
    peerId: invitees[0]?.id ?? '',
    peerName: coromName,
    chatId,
    kind: 'corom',
    coromName,
    mode: 'voice',
  });
  await setInCall(true);
  preopenCallRoom(sessionId);
  const ringPayload = {
    sessionId,
    chatId,
    fromId: myUserId,
    name: myName || 'livOn',
    kind: 'corom',
    hostId,
    coromName,
    ts: Date.now(),
  };
  invitees.forEach(peer => ringPeer(peer, ringPayload));
  sendCallPush(
    invitees.map(p => p.id),
    ringPayload
  );

  clearTimers();
  armRingAckFallback();
  ringTimer = setTimeout(() => {
    if (callState().phase === 'ringOut') void abandonCall('No one answered the Corom call');
  }, RING_TIMEOUT_MS);
}

/**
 * Rings more people into a call that is already live.
 *
 * Only the person who placed the call can do this: the host owns the roster
 * and every offer, so a guest's invite would have nothing to wire the
 * newcomer to. The newcomers are dialled on the same session, and the normal
 * accept → roster → offer path adds them to the mesh. Returns the peers that
 * were actually rung (empty when none could be added).
 */
export async function inviteToCall(peers: CallPeer[]): Promise<CallPeer[]> {
  const st = callState();
  if (!myUserId || !st.sessionId || st.phase !== 'inCall') return [];
  if (hostId !== myUserId) return [];

  // Skip anyone already invited, already in the mesh, or on this phone.
  const known = new Set<string>([
    myUserId,
    ...callInvitees.map(p => p.id),
    ...st.peers.map(p => p.id),
  ]);
  const fresh = uniquePeers(peers).filter(p => !known.has(p.id));
  const roomLeft = MAX_COROM_PEERS - Math.max(callInvitees.length, st.peers.length);
  const invitees = fresh.slice(0, Math.max(0, roomLeft));
  if (invitees.length === 0) return [];

  callInvitees = uniquePeers([...callInvitees, ...invitees]);
  // A direct call that gains another person becomes a mesh: guests need the
  // roster to find each other, and one guest leaving must not end the call
  // for everyone else.
  if (!st.isCorom) {
    set({ isCorom: true });
    broadcastRoster();
  }

  const ringPayload = {
    sessionId: st.sessionId,
    chatId: st.chatId ?? '',
    fromId: myUserId,
    name: myName || 'livOn',
    kind: 'corom',
    hostId,
    ts: Date.now(),
  };
  invitees.forEach(p => ringPeer(p, ringPayload));
  sendCallPush(
    invitees.map(p => p.id),
    ringPayload
  );
  return invitees;
}

/**
 * Callee taps JOIN on the seal. `intent` is how the call should start: the
 * ring's own mode unless the user picked "Accept as voice only", and it is
 * downgraded further if the camera cannot be opened.
 */
export async function acceptIncoming(intent?: CallMode) {
  if (acceptInFlight) return;
  const st = callState();
  if (st.phase !== 'ringing' || !st.sessionId || !st.peer) return;
  acceptInFlight = true;
  try {
    await refreshIceServers();
    const wanted = intent ?? st.incomingMode;
    const camera = wanted === 'video' ? await ensureCameraPermission() : false;
    const mic = await ensureMic();
    const resolved = resolveMediaIntent(wanted, { mic, camera });
    if (!mic) {
      set({ error: resolved.notice });
      return;
    }
    set({
      mode: resolved.mode,
      cameraOn: resolved.mode === 'video',
      remoteVideo: resolved.mode === 'video',
      notice: resolved.notice,
      quality: 'good',
      reconnecting: false,
      upgrade: 'idle',
    });
    hostId = st.hostId ?? st.peer.id;
    acceptedIds = new Set();
    callInvitees = [];
    set({ phase: 'connecting' });
    console.log('[call] accept incoming', st.sessionId);
    await setInCall(true);
    if (!(await ensureCallRoom())) return;

    // The caller pre-opened this room before ringing, so `accept` here is the
    // durable path. Repeat it a few times: a broadcast sent in the first few
    // milliseconds of a subscription can be missed while the caller's socket
    // is still settling. Stop as soon as the caller's offer lands.
    const sessionId = st.sessionId;
    // `mode` tells the caller a video ring was taken as voice only, so it can
    // stop sending camera frames instead of pushing a face nobody asked for.
    const acceptedMode = callState().mode;
    sendCall('accept', null, { mode: acceptedMode });
    [600, 2_000, 4_000, 8_000].forEach(delay => {
      setTimeout(() => {
        const now = callState();
        if (now.phase !== 'connecting' || now.sessionId !== sessionId) return;
        if (st.peer && links.get(st.peer.id)?.remoteSet) return;
        console.log('[call] re-accept', sessionId);
        sendCall('accept', null, { mode: acceptedMode });
      }, delay);
    });

    cancelCallNotification();

    // If the caller vanishes after accepting, we should not hang in limbo.
    if (!connectTimer) {
      connectTimer = setTimeout(() => {
        if (callState().phase === 'connecting') fail('The caller faded out', 'failed');
      }, CONNECT_TIMEOUT_MS);
    }

    // Older callers only listen on their ring inbox; keep that path too.
    await sendRingReply(sessionId, st.peer.id, 'accept');
  } catch (e: any) {
    console.log('[call] accept failed:', e?.stack ?? e?.message ?? e);
    fail('Could not join the call');
  } finally {
    acceptInFlight = false;
  }
}

/** Callee taps DISMISS on the projection seal. */
export async function declineIncoming() {
  const st = callState();
  if (st.phase !== 'ringing' || !st.sessionId) return;
  // Record the outcome before the phase goes idle: this is the one path where
  // the user's own decision must show in the log as "declined", not \"missed\".
  finishCallRecord(st.sessionId, 'declined');
  set({ phase: 'idle' });
  await sendRingReply(st.sessionId, st.peer?.id ?? '', 'decline');
  await toIdle();
}

/** Caller gives up before an answer. */
export async function cancelRing() {
  const st = callState();
  if (st.phase !== 'ringOut' || !st.sessionId) return;
  console.log('[call] cancel ring', st.sessionId);
  await notifyPeersGone(st.sessionId, st.peers);
  await toIdle();
}

/** Hang up from either side. */
export async function hangUp() {
  const st = callState();
  if (callChannel && st.sessionId) {
    sendCall('bye', null, {});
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

/** Dial a video call. Thin alias so callers read the way the UI does. */
export function startVideoCall(peer: CallPeer, chatId: string) {
  return startCall(peer, chatId, 'video');
}

/**
 * Voice → video, step one: ask the other phone. The camera permission is
 * checked here so a refusal is explained before anything is negotiated.
 */
export async function requestVideoUpgrade(): Promise<void> {
  const st = callState();
  if (
    !canRequestUpgrade({
      phase: st.phase,
      mode: st.mode,
      peers: st.peers.length,
      isCorom: st.isCorom,
    })
  ) {
    return;
  }
  const granted = await ensureCameraPermission();
  if (!granted) {
    set({ notice: 'Camera access is off — allow it in Settings to switch to video.' });
    return;
  }
  set({ upgrade: upgradeStageAfter(st.upgrade, 'ask'), notice: null });
  sendCall('video-ask', null, {});
}

/** Voice → video, step two: the callee decides. */
export function respondVideoUpgrade(accept: boolean): void {
  const st = callState();
  if (st.upgrade !== 'incoming') return;
  if (!accept) {
    set({ upgrade: 'idle' });
    sendCall('video-no', null, {});
    return;
  }
  set({ upgrade: 'accepted' });
  sendCall('video-yes', null, {});
  void goVideo();
}

/**
 * Camera on/off. Turning it off keeps the call alive and tells the peer to
 * draw the avatar again, which is the "fall back to voice" path.
 */
export async function toggleCamera(): Promise<void> {
  const st = callState();
  if (st.phase !== 'inCall') return;
  if (st.mode === 'video' && st.cameraOn) {
    try {
      (localStream?.getVideoTracks?.() ?? []).forEach((track: any) => {
        track.enabled = false;
      });
    } catch {
      // track already gone
    }
    set({ mode: 'voice', cameraOn: false, upgrade: 'idle' });
    sendCall('media', null, { media: 'voice' });
    return;
  }
  await goVideo();
}

/** Front ↔ back camera, without interrupting the call. */
export function switchCamera(): void {
  const track = (localStream?.getVideoTracks?.() ?? [])[0];
  try {
    track?._switchCamera?.();
  } catch {
    // Some devices do not expose a second camera; the toggle still flips.
  }
  set({ frontCamera: !callState().frontCamera });
}

export function toggleSpeaker() {
  const next = !callState().speakerOn;
  set({ speakerOn: next });
  void setSpeakerphone(next);
  // Proximity only applies on the earpiece route, so re-apply the mode.
  if (callState().phase === 'inCall') void setCallActive(true, next);
}

/**
 * Decline and send a one-line reply instead — the "can't talk now" path.
 * The caller sees a normal decline, and the conversation continues in the
 * chat rather than dying on the call screen.
 */
export async function declineWithMessage(
  text = "Can't talk right now — text me?"
): Promise<void> {
  const st = callState();
  if (st.phase !== 'ringing' || !st.sessionId) return;
  const chatId = st.chatId ?? '';
  const peer = st.peer;
  await declineIncoming();
  if (!chatId) return;
  try {
    await api.sendMessage(chatId, text);
  } catch (e: any) {
    console.log('[call] message-instead send failed:', e?.message ?? e);
  }
  if (peer?.id) {
    try {
      await openChat(chatId, peer.id);
    } catch {
      // Navigation is best-effort; the message is already sent.
    }
  }
}

/* ── incoming call push (background / killed app) ───────────────────── */

export type IncomingCallPush = {
  sessionId: string;
  chatId?: string;
  fromId: string;
  name?: string;
  /** Avatar of the caller, so a cold start can still show a face. */
  photo?: string;
  /** `voice` unless the caller dialled video. */
  mode?: string;
  kind?: string;
  hostId?: string;
  coromName?: string;
  /** Epoch millis when the ring was created; used to reject stale answers. */
  ts?: number;
};

/**
 * Called when the user answers an incoming-call notification (cold start or
 * deep link). Reconstructs the ringing state the realtime channel would have
 * created, then optionally accepts immediately.
 */
export function handleIncomingCallPush(
  push: IncomingCallPush | null | undefined,
  autoAccept = false,
  attempt = 0
) {
  if (!push?.sessionId || !push.fromId) return;

  // Notifications can linger in the shade long after the caller gave up.
  // Answering one would join a dead session, so only treat a ring as
  // answerable while it is still within the caller's ring window.
  const ts = Number(push.ts ?? 0);
  const fresh = ts > 0 && Date.now() - ts <= RING_TIMEOUT_MS + 5_000;
  if (ts > 0 && !fresh) return;

  if (callState().phase !== 'idle') {
    // The realtime ring may already have painted the seal (foreground, or the
    // push won the race after a cold start). Answering still has to work.
    if (
      autoAccept &&
      fresh &&
      callState().phase === 'ringing' &&
      callState().sessionId === String(push.sessionId)
    ) {
      setTimeout(() => void acceptIncoming(), 120);
    }
    return;
  }
  if (!myUserId) {
    // SessionContext may still be wiring the call runtime after a cold start.
    // Restoring the stored session can take a while on a cold notification
    // tap, so keep waiting well past a typical launch (~30s) instead of
    // dropping the answer and leaving the caller ringing into the void.
    if (attempt < 75) {
      setTimeout(() => handleIncomingCallPush(push, autoAccept, attempt + 1), 400);
    }
    return;
  }
  const caller: CallPeer = {
    id: String(push.fromId),
    name: String(push.name ?? 'livOn'),
    photo: push.photo ? String(push.photo) : null,
  };
  const pushMode: CallMode = push.mode === 'video' ? 'video' : 'voice';
  set({
    phase: 'ringing',
    sessionId: String(push.sessionId),
    chatId: String(push.chatId ?? ''),
    peer: caller,
    peers: [caller],
    hostId: String(push.hostId ?? caller.id),
    isCorom: push.kind === 'corom',
    coromName: push.coromName ? String(push.coromName) : null,
    error: null,
    incomingMode: pushMode,
    mode: pushMode,
    cameraOn: false,
    upgrade: 'idle',
    notice: null,
  });
  // A call first heard about through the push is logged like any other.
  startCallRecord({
    sessionId: String(push.sessionId),
    userId: myUserId,
    direction: 'incoming',
    peerId: caller.id,
    peerName: caller.name,
    chatId: String(push.chatId ?? ''),
    kind: push.kind === 'corom' ? 'corom' : 'direct',
    coromName: push.coromName ? String(push.coromName) : null,
    mode: pushMode,
  });
  // The push is proof the ring reached this phone; let the caller know their
  // seal may move from SIGNALING… to PROJECTING…, through the same helper the
  // realtime and background paths use.
  acknowledgeRing(String(push.sessionId), String(push.fromId), () => {
    const now = callState();
    return now.phase === 'ringing' && now.sessionId === String(push.sessionId);
  });
  // A stamp-less link predates freshness tracking; requiring a fresh `ts`
  // means an old notification can never silently connect a dead call.
  if (autoAccept && fresh) setTimeout(() => void acceptIncoming(), 120);
}

/** The "Decline" action on the call notification. */
export function handleDeclineCallPush(sessionId: string | null | undefined) {
  const st = callState();
  if (!sessionId || st.phase !== 'ringing' || st.sessionId !== sessionId) return;
  void declineIncoming();
}
