/**
 * Zustand state for one Shadow Call. Mirrors chatStore conventions: a module
 * singleton store, plain setters, and the side-effectful machinery lives in
 * callSignaling.ts which pours state in here for the UI to read.
 *
 * A call is always described by `peers` (the remote participants). Direct
 * calls simply have one peer; Corom calls have up to four. `peer` is kept as
 * the first peer for the direct-call code paths and older UI copy.
 */
import { create } from 'zustand';

import type { CallMode, CallQuality, UpgradeStage } from './callMachine';

export type CallPhase =
  | 'idle'
  | 'ringOut'
  | 'ringing'
  | 'connecting'
  | 'inCall'
  | 'failed';

export type CallPeer = { id: string; name: string; photo?: string | null };

export type CallState = {
  phase: CallPhase;
  sessionId: string | null;
  chatId: string | null;
  /** First remote participant (direct calls / the corom host on the callee). */
  peer: CallPeer | null;
  /** Every remote participant. Direct calls have exactly one. */
  peers: CallPeer[];
  /** Who placed the call — decides which side owns each WebRTC offer. */
  hostId: string | null;
  /** True when this call belongs to a Corom (group) room. */
  isCorom: boolean;
  /** Name of the Corom being called, if any. */
  coromName: string | null;
  /**
   * True once the ring actually landed on the receiver's device. Until then
   * the caller is only SIGNALING (WhatsApp's "Calling…"); afterwards their
   * phone is ringing, which livOn calls PROJECTING.
   */
  peerRinging: boolean;
  /**
   * Which invitees have acknowledged the ring (Corom calls). A direct call
   * only needs the global `peerRinging` flag.
   */
  ringingPeers: Record<string, boolean>;
  /**
   * Why a call ended before it linked: drives the copy on the failure banner
   * and the "call again" affordance. Null while a call is live.
   */
  outcome: 'declined' | 'busy' | 'missed' | 'failed' | null;
  micMuted: boolean;
  speakerOn: boolean;
  startedAt: number | null;
  error: string | null;
  /**
   * True while the live call is a floating bar instead of the full-screen
   * overlay. Used by the Donkey table so a call keeps running underneath.
   */
  minimized: boolean;

  /* ── video ────────────────────────────────────────────────────────── */
  /** Media actually running on the wire. */
  mode: CallMode;
  /** What the call was dialled as / rang as, kept for the log + seal copy. */
  incomingMode: CallMode;
  /** True while this phone publishes a camera track. */
  cameraOn: boolean;
  /** Front (`user`) or back (`environment`) camera. */
  frontCamera: boolean;
  /** True when the peer is publishing video right now. */
  remoteVideo: boolean;
  /** `RTCView` source for the remote video, keyed like `peerLevels`. */
  remoteStreams: Record<string, string>;
  /** Local preview URL, so the self-view is the same stream we send. */
  localStreamUrl: string | null;
  /** Adaptive quality, from WebRTC stats. */
  quality: CallQuality;
  /** True while ICE is re-establishing after a network blip. */
  reconnecting: boolean;
  /** Voice → video handshake state. */
  upgrade: UpgradeStage;
  /** Set when a permission forced a downgrade, shown once in the call UI. */
  notice: string | null;

  /** EMA-smoothed levels (0..1) keyed by participant id. */
  peerLevels: Record<string, number>;
  selfLevel: number;

  /** Store plumbing — engine writes, UI reads. */
  setCall: (patch: Partial<CallState>) => void;
  reset: () => void;
};

const initial = {
  phase: 'idle' as CallPhase,
  sessionId: null as string | null,
  chatId: null as string | null,
  peer: null as CallPeer | null,
  peers: [] as CallPeer[],
  hostId: null as string | null,
  isCorom: false,
  coromName: null as string | null,
  peerRinging: false,
  ringingPeers: {} as Record<string, boolean>,
  outcome: null as CallState['outcome'],
  micMuted: false,
  speakerOn: true,
  startedAt: null as number | null,
  error: null as string | null,
  minimized: false,
  mode: 'voice' as CallMode,
  incomingMode: 'voice' as CallMode,
  cameraOn: false,
  frontCamera: true,
  remoteVideo: false,
  remoteStreams: {} as Record<string, string>,
  localStreamUrl: null as string | null,
  quality: 'good' as CallQuality,
  reconnecting: false,
  upgrade: 'idle' as UpgradeStage,
  notice: null as string | null,
  peerLevels: {} as Record<string, number>,
  selfLevel: 0,
};

export const useCallStore = create<CallState>(set => ({
  ...initial,
  setCall: patch => set(patch),
  reset: () =>
    set({
      ...initial,
      peers: [],
      peerLevels: {},
      selfLevel: 0,
      ringingPeers: {},
      remoteStreams: {},
    }),
}));

/** Imperative snapshot access for the engine. */
export function callState() {
  return useCallStore.getState();
}
