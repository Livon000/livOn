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
import { cancelCallNotification, showMissedCallNotification } from '../notifications';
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
  } else {
    stopRingback();
  }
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
  localStream = null;
  callRoomPromise = null;
  mediaStarted = false;
  acceptedIds = new Set();
  callInvitees = [];
}

function teardownMedia() {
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

async function startLocalAudio(): Promise<any | null> {
  if (localStream) return localStream;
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

  pc.ontrack = (_event: any) => {
    // Remote audio plays through the audio manager on its own; the stream is
    // kept for the eventual shadow-video RTCView in M4.
  };

  pc.onconnectionstatechange = () => {
    const state = pc?.connectionState;
    console.log('[call] pc state', peerId, state);
    if (state === 'connected') {
      markLinkConnected();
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

async function offerTo(peerId: string) {
  if (!peerId || peerId === myUserId) return;
  const existing = links.get(peerId);
  if (existing && (existing.localSet || existing.offering)) return;
  const link = existing ?? createLink(peerId);
  link.offering = true;
  try {
    const offer = await link.pc.createOffer();
    await link.pc.setLocalDescription(offer);
    link.localSet = true;
    sendCall('offer', peerId, { sdp: offer.sdp });
  } catch (e: any) {
    console.log('[call] createOffer failed:', e?.message ?? e);
  } finally {
    link.offering = false;
  }
}

async function handleOffer(fromId: string, sdp: string) {
  console.log('[call] offer received', callState().sessionId, 'from', fromId);
  const link = createLink(fromId);
  try {
    await applyRemoteDescription(link, 'offer', sdp);
    const answer = await link.pc.createAnswer();
    await link.pc.setLocalDescription(answer);
    link.localSet = true;
    sendCall('answer', fromId, { sdp: answer.sdp });
  } catch (e: any) {
    console.log('[call] answering failed:', e?.message ?? e);
    if (!callState().isCorom) fail('Could not agree on audio format');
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
        handlePeerAccepted(String(payload?.fromId ?? ''));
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
        void handleOffer(String(payload.fromId), payload.sdp);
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
    const stream = await startLocalAudio();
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
function handlePeerAccepted(peerId: string) {
  const st = callState();
  if (!peerId || peerId === myUserId) return;
  // A third participant usually answers *after* the first link is already up,
  // so `inCall` must be a valid phase here, not just ringOut/connecting.
  if (!canWirePeer(st.phase)) return;
  // Guests repeat their accept until an offer lands, so ignore duplicates once
  // this peer is already wired; otherwise every repeat re-broadcasts a roster.
  if (acceptedIds.has(peerId) && links.get(peerId)?.remoteSet) return;
  console.log('[call] peer accepted', st.sessionId, peerId);
  acceptedIds.add(peerId);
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
export function startCallRuntime(userId: string, name: string) {
  if (ringChannel && myUserId === userId) return;
  stopCallRuntime();
  myUserId = userId;
  myName = name;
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
      };
      const corom = payload?.kind === 'corom';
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

/* ── public actions (CallLayer + screens call these) ────────────────── */

export async function startCall(peer: CallPeer, chatId: string) {
  if (callState().phase !== 'idle') return;
  await refreshIceServers();
  if (!(await ensureMic())) {
    set({ phase: 'failed', error: 'No microphone — livOn needs it to project', peer });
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
  });
  await setInCall(true);
  // Join the room before ringing so the callee's accept has somewhere to land.
  preopenCallRoom(sessionId);
  const ringPayload = {
    sessionId,
    chatId,
    fromId: myUserId,
    name: myName || 'livOn',
    kind: 'direct',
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

/** Callee taps JOIN on the projection seal. */
export async function acceptIncoming() {
  if (acceptInFlight) return;
  const st = callState();
  if (st.phase !== 'ringing' || !st.sessionId || !st.peer) return;
  acceptInFlight = true;
  try {
    await refreshIceServers();
    if (!(await ensureMic())) {
      set({ error: 'livOn needs the microphone to project' });
      return;
    }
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
    sendCall('accept', null, {});
    [600, 2_000, 4_000, 8_000].forEach(delay => {
      setTimeout(() => {
        const now = callState();
        if (now.phase !== 'connecting' || now.sessionId !== sessionId) return;
        if (st.peer && links.get(st.peer.id)?.remoteSet) return;
        console.log('[call] re-accept', sessionId);
        sendCall('accept', null, {});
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
  const caller: CallPeer = { id: String(push.fromId), name: String(push.name ?? 'livOn') };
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
