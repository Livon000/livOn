/**
 * Call history.
 *
 * The phone keeps its own log in AsyncStorage so the Calls screen works
 * offline and survives an app restart; the same rows are mirrored to
 * `public.call_history` (supabase/calls.sql) so they follow the account. The
 * remote write is best-effort: if the table has not been created yet, or the
 * device is offline, the local log is still the source of truth for the UI and
 * nothing in a call depends on it.
 *
 * One row per user per call. The caller records the outgoing row, the receiver
 * records the incoming one, and each side writes the outcome it knows about.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';

import { supabase } from '../supabase';
import { api } from '../api';
import { useChatStore } from '../chatStore';

export type CallStatus =
  | 'ringing'
  | 'answered'
  | 'declined'
  | 'missed'
  | 'busy'
  | 'failed'
  | 'ended';

export type CallDirection = 'incoming' | 'outgoing';

export type CallRecord = {
  id: string;
  sessionId: string;
  peerId: string;
  peerName: string;
  chatId: string;
  direction: CallDirection;
  kind: 'direct' | 'corom';
  coromName: string | null;
  /** Voice or video — decides the chat entry's icon and call-back mode. */
  mode: 'voice' | 'video';
  status: CallStatus;
  createdAt: number;
  answeredAt: number | null;
  endedAt: number | null;
  durationS: number | null;
};

const STORAGE_KEY = 'livon.callHistory.v1';
/** Enough to answer \"who called me this week\" without unbounded growth. */
const MAX_RECORDS = 150;

type CallLogState = {
  records: CallRecord[];
  loaded: boolean;
  setRecords: (records: CallRecord[]) => void;
  upsert: (record: CallRecord) => void;
};

export const useCallLog = create<CallLogState>(set => ({
  records: [],
  loaded: false,
  setRecords: records => set({ records, loaded: true }),
  upsert: record =>
    set(state => {
      const next = [record, ...state.records.filter(r => r.id !== record.id)]
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, MAX_RECORDS);
      return { records: next };
    }),
}));

/* ── local persistence ──────────────────────────────────────────────── */

let persistTimer: ReturnType<typeof setTimeout> | null = null;

function persist() {
  if (persistTimer) return;
  // Coalesce the ringing → answered → ended burst into one write.
  persistTimer = setTimeout(() => {
    persistTimer = null;
    const rows = useCallLog.getState().records;
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(rows)).catch(() => {});
  }, 400);
}

/** Reads the on-device log. Safe to call more than once. */
export async function loadLocalHistory(): Promise<void> {
  try {
    const raw = await AsyncStorage.getItem(STORAGE_KEY);
    const parsed = raw ? JSON.parse(raw) : null;
    if (Array.isArray(parsed)) {
      useCallLog.getState().setRecords(
        parsed
          .filter((r: any) => r && typeof r.id === 'string' && typeof r.createdAt === 'number')
          .sort((a: CallRecord, b: CallRecord) => b.createdAt - a.createdAt)
          .slice(0, MAX_RECORDS)
      );
    } else {
      useCallLog.getState().setRecords([]);
    }
  } catch {
    useCallLog.getState().setRecords([]);
  }
}

/** Merges the account's rows in; local rows win on conflict (they are newer). */
export async function syncRemoteHistory(): Promise<void> {
  try {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;
    const { data, error } = await supabase
      .from('call_history')
      .select('*')
      .eq('user_id', user.id)
      .order('created_at', { ascending: false })
      .limit(MAX_RECORDS);
    if (error || !Array.isArray(data)) return;

    const local = useCallLog.getState().records;
    const seen = new Set(local.map(r => r.id));
    const remote: CallRecord[] = data
      .filter((row: any) => !seen.has(String(row.id)))
      .map((row: any) => ({
        id: String(row.id),
        sessionId: String(row.session_id ?? ''),
        peerId: String(row.peer_id ?? ''),
        peerName: String(row.peer_name ?? ''),
        chatId: String(row.chat_id ?? ''),
        direction: row.direction === 'incoming' ? 'incoming' : 'outgoing',
        kind: row.kind === 'corom' ? 'corom' : 'direct',
        coromName: row.corom_name ? String(row.corom_name) : null,
        mode: row.mode === 'video' ? 'video' : 'voice',
        status: (row.status ?? 'ended') as CallStatus,
        createdAt: Date.parse(String(row.created_at)) || Date.now(),
        answeredAt: row.answered_at ? Date.parse(String(row.answered_at)) : null,
        endedAt: row.ended_at ? Date.parse(String(row.ended_at)) : null,
        durationS: typeof row.duration_s === 'number' ? row.duration_s : null,
      }));
    if (remote.length) {
      useCallLog.getState().setRecords([...local, ...remote].slice(0, MAX_RECORDS));
    }
  } catch {
    // No table / offline: the local log already has everything.
  }
}

function remoteUpsert(record: CallRecord) {
  void (async () => {
    try {
      const {
        data: { user },
      } = await supabase.auth.getUser();
      if (!user) return;
      await supabase.from('call_history').upsert(
        {
          id: record.id,
          session_id: record.sessionId,
          user_id: user.id,
          peer_id: record.peerId,
          peer_name: record.peerName,
          chat_id: record.chatId,
          direction: record.direction,
          kind: record.kind,
          corom_name: record.coromName,
          mode: record.mode,
          status: record.status,
          created_at: new Date(record.createdAt).toISOString(),
          answered_at: record.answeredAt ? new Date(record.answeredAt).toISOString() : null,
          ended_at: record.endedAt ? new Date(record.endedAt).toISOString() : null,
          duration_s: record.durationS,
        },
        { onConflict: 'id' }
      );
    } catch {
      // History is helpful, never load-bearing.
    }
  })();
}

/* ── the call lifecycle ─────────────────────────────────────────────── */

/** Rows for the call in progress, so later updates reach the same record. */
let active: CallRecord | null = null;

export function clearActiveCall(): void {
  active = null;
}

export type StartCallInput = {
  sessionId: string;
  userId: string | null;
  direction: CallDirection;
  peerId: string;
  peerName: string;
  chatId: string;
  kind: 'direct' | 'corom';
  coromName?: string | null;
  mode?: 'voice' | 'video';
};

/** Writes the \"ringing\" row for the call this device is part of. */
export function startCallRecord(input: StartCallInput): void {
  if (!input.sessionId) return;
  const record: CallRecord = {
    id: `${input.sessionId}:${input.userId ?? 'anon'}`,
    sessionId: input.sessionId,
    peerId: input.peerId,
    peerName: input.peerName,
    chatId: input.chatId,
    direction: input.direction,
    kind: input.kind,
    coromName: input.coromName ?? null,
    mode: input.mode === 'video' ? 'video' : 'voice',
    status: 'ringing',
    createdAt: Date.now(),
    answeredAt: null,
    endedAt: null,
    durationS: null,
  };
  active = record;
  useCallLog.getState().upsert(record);
  persist();
  remoteUpsert(record);
}

function patchActive(patch: Partial<CallRecord>) {
  if (!active || active.sessionId !== patch.sessionId) {
    // A call we never recorded (e.g. restored from a notification) still
    // deserves a row; create it before applying the outcome.
    if (!patch.sessionId) return;
  }
  const current = active && active.sessionId === patch.sessionId ? active : null;
  if (!current) return;
  active = { ...current, ...patch };
  useCallLog.getState().upsert(active);
  persist();
  remoteUpsert(active);
}

/** The call linked up — from here on it counts as answered. */
export function markCallAnswered(sessionId: string | null): void {
  if (!sessionId || !active || active.sessionId !== sessionId) return;
  if (active.answeredAt) return;
  patchActive({ sessionId, status: 'answered', answeredAt: Date.now() });
}

/**
 * The call is over. `status` is the outcome the *user* sees: answered calls
 * end as `ended` with a duration, unanswered ones as missed/declined/busy.
 */
export function finishCallRecord(
  sessionId: string | null,
  status: CallStatus,
  detail?: string
): void {
  if (!sessionId || !active || active.sessionId !== sessionId) return;
  const now = Date.now();
  const finished = active;
  const answered = active.answeredAt;
  const finalStatus: CallStatus = answered && status === 'missed' ? 'ended' : status;
  patchActive({
    sessionId,
    status: finalStatus,
    endedAt: now,
    durationS: answered ? Math.max(0, Math.round((now - answered) / 1000)) : null,
    peerName: detail && !active.peerName ? detail : active.peerName,
  });

  // One entry in the conversation, written by the person who placed the call:
  // both participants read the same chat, so a second row from the other side
  // would show the same call twice.
  const durationS = answered ? Math.max(0, Math.round((now - answered) / 1000)) : null;
  if (finished.direction === 'outgoing' && finished.kind === 'direct' && finished.chatId) {
    void api
      .sendCallLog(finished.chatId, {
        v: 1,
        mode: finished.mode,
        status:
          finalStatus === 'ended'
            ? 'ended'
            : finalStatus === 'declined'
            ? 'declined'
            : finalStatus === 'busy'
            ? 'busy'
            : finalStatus === 'missed'
            ? 'missed'
            : 'failed',
        durationS,
      })
      .then(message => {
        // The sender's own realtime insert can be filtered out of the thread's
        // subscription, so paint the row straight into the open chat.
        try {
          useChatStore.getState().applyIncoming(finished.chatId!, message);
        } catch {
          // Best effort; the row is on the server either way.
        }
      })
      .catch(() => {
        // The call log is a convenience; the call itself already happened.
      });
  }

  active = null;
}
