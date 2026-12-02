/**
 * Video-call rules: the media intent when a permission is refused, the
 * quality ladder, and the voice → video handshake. These are the decisions
 * that used to be implicit inside the signaling engine; pulling them into
 * `callMachine` is what makes them testable without a peer or a camera.
 */
import {
  canRequestUpgrade,
  formatCallClock,
  qualityFrom,
  qualityLabel,
  resolveMediaIntent,
  shouldPromptUpgrade,
  upgradeStageAfter,
  videoProfileFor,
} from '../src/call/callMachine';
import { callLogSubtitle, callLogTitle, decodeCallLog, encodeCallLog } from '../src/call/callLogMessage';

describe('video call permissions', () => {
  it('runs a video call when both permissions are granted', () => {
    expect(resolveMediaIntent('video', { mic: true, camera: true })).toEqual({
      mode: 'video',
      fellBack: false,
      notice: null,
    });
  });

  it('falls back to voice when the camera is refused, and says so', () => {
    const result = resolveMediaIntent('video', { mic: true, camera: false });
    expect(result.mode).toBe('voice');
    expect(result.fellBack).toBe(true);
    expect(result.notice).toMatch(/camera/i);
  });

  it('never asks for the camera on a voice call', () => {
    const result = resolveMediaIntent('voice', { mic: true, camera: false });
    expect(result.mode).toBe('voice');
    expect(result.fellBack).toBe(false);
    expect(result.notice).toBeNull();
  });

  it('refuses to start without a microphone, whatever was requested', () => {
    expect(resolveMediaIntent('voice', { mic: false, camera: true }).mode).toBe('voice');
    expect(resolveMediaIntent('voice', { mic: false, camera: true }).notice).toMatch(/microphone/i);
    expect(resolveMediaIntent('video', { mic: false, camera: true }).fellBack).toBe(true);
  });
});

describe('adaptive video quality', () => {
  it('classifies a clean link as good', () => {
    expect(qualityFrom({ rttMs: 40, lossPct: 0, bitrateKbps: 900 })).toBe('good');
  });

  it('drops to fair on mild loss or latency', () => {
    expect(qualityFrom({ rttMs: 300, lossPct: 0, bitrateKbps: 500 })).toBe('fair');
    expect(qualityFrom({ rttMs: 80, lossPct: 4, bitrateKbps: 500 })).toBe('fair');
  });

  it('calls a struggling link poor', () => {
    expect(qualityFrom({ rttMs: 900, lossPct: 0, bitrateKbps: 500 })).toBe('poor');
    expect(qualityFrom({ rttMs: 60, lossPct: 12, bitrateKbps: 500 })).toBe('poor');
    expect(qualityFrom({ rttMs: 60, lossPct: 0, bitrateKbps: 80 })).toBe('poor');
  });

  it('lowers resolution and bitrate as quality falls, never raising them', () => {
    const good = videoProfileFor('good');
    const fair = videoProfileFor('fair');
    const poor = videoProfileFor('poor');
    expect(good.width).toBeGreaterThan(fair.width);
    expect(fair.width).toBeGreaterThan(poor.width);
    expect(good.maxBitrate).toBeGreaterThan(fair.maxBitrate);
    expect(fair.maxBitrate).toBeGreaterThan(poor.maxBitrate);
    expect(poor.frameRate).toBeLessThan(good.frameRate);
  });

  it('only names the connection when it is worth mentioning', () => {
    expect(qualityLabel('good')).toBeNull();
    expect(qualityLabel('poor')).toBe('Poor connection');
  });
});

describe('voice → video switch', () => {
  it('only offers the upgrade on a live one-to-one voice call', () => {
    const base = { phase: 'inCall', mode: 'voice' as const, peers: 1, isCorom: false };
    expect(canRequestUpgrade(base)).toBe(true);
    expect(canRequestUpgrade({ ...base, phase: 'ringing' })).toBe(false);
    expect(canRequestUpgrade({ ...base, mode: 'video' })).toBe(false);
    expect(canRequestUpgrade({ ...base, peers: 2 })).toBe(false);
    expect(canRequestUpgrade({ ...base, isCorom: true })).toBe(false);
  });

  it('prompts only while the call is voice and one-to-one', () => {
    expect(shouldPromptUpgrade({ phase: 'inCall', mode: 'voice', isCorom: false })).toBe(true);
    expect(shouldPromptUpgrade({ phase: 'inCall', mode: 'video', isCorom: false })).toBe(false);
    expect(shouldPromptUpgrade({ phase: 'ringing', mode: 'voice', isCorom: false })).toBe(false);
  });

  it('walks ask → accept', () => {
    const asked = upgradeStageAfter('idle', 'ask');
    expect(asked).toBe('outgoing');
    expect(upgradeStageAfter(asked, 'accept')).toBe('accepted');
  });

  it('walks ask → decline and returns to idle on reset', () => {
    expect(upgradeStageAfter('outgoing', 'decline')).toBe('declined');
    expect(upgradeStageAfter('declined', 'reset')).toBe('idle');
  });

  it('keeps an incoming prompt when both sides ask at once', () => {
    expect(upgradeStageAfter('incoming', 'ask')).toBe('incoming');
  });

  it('ignores an acceptance nobody asked for', () => {
    expect(upgradeStageAfter('idle', 'accept')).toBe('idle');
    expect(upgradeStageAfter('declined', 'accept')).toBe('declined');
  });
});

describe('call log entries', () => {
  it('round-trips a video call with a duration', () => {
    const log = { v: 1 as const, mode: 'video' as const, status: 'ended' as const, durationS: 75 };
    expect(decodeCallLog(encodeCallLog(log))).toEqual(log);
  });

  it('keeps the outcome of a missed call', () => {
    const log = { v: 1 as const, mode: 'voice' as const, status: 'missed' as const, durationS: null };
    expect(decodeCallLog(encodeCallLog(log))).toEqual(log);
  });

  it('ignores ordinary message text', () => {
    expect(decodeCallLog('hello there')).toBeNull();
    expect(decodeCallLog(null)).toBeNull();
    expect(decodeCallLog('{"v":1,"call":false}')).toBeNull();
  });

  it('labels the entry and its outcome', () => {
    const ended = { v: 1 as const, mode: 'video' as const, status: 'ended' as const, durationS: 62 };
    expect(callLogTitle(ended, false)).toBe('Video call');
    expect(callLogSubtitle(ended, false)).toBe('1:02');
    const missed = { ...ended, status: 'missed' as const, durationS: null };
    expect(callLogSubtitle(missed, true)).toBe('No answer');
    expect(callLogSubtitle(missed, false)).toBe('Missed');
  });
});

describe('call clock', () => {
  it('formats minutes and seconds with padding', () => {
    const now = 1_000_000;
    expect(formatCallClock(now - 5_000, now)).toBe('0:05');
    expect(formatCallClock(now - 65_000, now)).toBe('1:05');
    expect(formatCallClock(null, now)).toBe('0:00');
  });
});
