/**
 * The chat entry a finished call leaves behind.
 *
 * A call log is an ordinary message row with `kind = 'call'`; its text is a
 * compact JSON document rather than human copy, so the label can be localised
 * and the tap-to-call-back action knows which kind of call to place. Encoding
 * in `text` keeps the schema untouched (the same trick karaoke uses).
 */

export type CallLogStatus = 'ended' | 'missed' | 'declined' | 'busy' | 'failed';

export type CallLog = {
  v: 1;
  mode: 'voice' | 'video';
  status: CallLogStatus;
  durationS: number | null;
};

const PREFIX = '{"v":1,"call":true';

export function encodeCallLog(log: CallLog): string {
  return JSON.stringify({
    v: 1,
    call: true,
    mode: log.mode,
    status: log.status,
    durationS: log.durationS,
  });
}

export function decodeCallLog(text: string | null | undefined): CallLog | null {
  if (!text || !text.startsWith(PREFIX)) return null;
  try {
    const raw = JSON.parse(text);
    if (raw?.v !== 1 || raw?.call !== true) return null;
    const mode = raw.mode === 'video' ? 'video' : 'voice';
    const status: CallLogStatus =
      raw.status === 'missed' ||
      raw.status === 'declined' ||
      raw.status === 'busy' ||
      raw.status === 'failed'
        ? raw.status
        : 'ended';
    const durationS = typeof raw.durationS === 'number' && raw.durationS >= 0 ? raw.durationS : null;
    return { v: 1, mode, status, durationS };
  } catch {
    return null;
  }
}

export function callLogTitle(log: CallLog, outgoing: boolean): string {
  return `${log.mode === 'video' ? 'Video' : 'Voice'} call`;
}

/** WhatsApp-style subtitle: duration for answered calls, outcome otherwise. */
export function callLogSubtitle(log: CallLog, outgoing: boolean): string {
  if (log.status === 'ended') {
    const seconds = log.durationS ?? 0;
    const clock = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
    return clock;
  }
  if (log.status === 'missed') return outgoing ? 'No answer' : 'Missed';
  if (log.status === 'declined') return 'Declined';
  if (log.status === 'busy') return 'Busy';
  return 'Not connected';
}
