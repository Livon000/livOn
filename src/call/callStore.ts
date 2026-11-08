/**
 * Zustand state for one Shadow Call. Mirrors chatStore conventions: a module
 * singleton store, plain setters, and the side-effectful machinery lives in
 * callSignaling.ts which pours state in here for the UI to read.
 */
import { create } from 'zustand';

export type CallPhase =
  | 'idle'
  | 'ringOut'
  | 'ringing'
  | 'connecting'
  | 'inCall'
  | 'failed';

export type CallPeer = { id: string; name: string };

export type CallState = {
  phase: CallPhase;
  sessionId: string | null;
  chatId: string | null;
  peer: CallPeer | null;
  micMuted: boolean;
  speakerOn: boolean;
  startedAt: number | null;
  error: string | null;

  /** EMA-smoothed levels (0..1): theirs drives their aura's glow. */
  peerLevel: number;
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
  micMuted: false,
  speakerOn: true,
  startedAt: null as number | null,
  error: null as string | null,
  peerLevel: 0,
  selfLevel: 0,
};

export const useCallStore = create<CallState>(set => ({
  ...initial,
  setCall: patch => set(patch),
  reset: () =>
    set({ ...initial, peerLevel: 0, selfLevel: 0 }),
}));

/** Imperative snapshot access for the engine. */
export function callState() {
  return useCallStore.getState();
}
