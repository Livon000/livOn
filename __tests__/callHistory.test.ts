/**
 * Call history lifecycle: the log must survive the three outcomes a user
 * cares about — answered (with a duration), unanswered (missed) and declined.
 */
jest.mock('@react-native-async-storage/async-storage', () => {
  const store = new Map<string, string>();
  return {
    __esModule: true,
    default: {
      getItem: jest.fn(async (k: string) => store.get(k) ?? null),
      setItem: jest.fn(async (k: string, v: string) => {
        store.set(k, v);
      }),
    },
  };
});

jest.mock('../src/supabase', () => ({
  supabase: {
    auth: { getUser: jest.fn(async () => ({ data: { user: { id: 'self-id' } } })) },
    from: () => ({ upsert: async () => ({ error: null }) }),
  },
}));

import {
  finishCallRecord,
  markCallAnswered,
  startCallRecord,
  useCallLog,
} from '../src/call/callHistory';

const base = {
  sessionId: 'sess-1',
  userId: 'self-id',
  peerId: 'peer-1',
  peerName: 'Ama',
  chatId: 'chat-1',
  kind: 'direct' as const,
  coromName: null,
};

const latest = () => useCallLog.getState().records[0];

describe('call history', () => {
  beforeEach(() => {
    useCallLog.getState().setRecords([]);
  });

  it('records an answered call with its duration', () => {
    startCallRecord({ ...base, direction: 'outgoing' });
    expect(latest()).toMatchObject({ status: 'ringing', direction: 'outgoing' });

    markCallAnswered('sess-1');
    expect(latest().status).toBe('answered');

    finishCallRecord('sess-1', 'ended');
    expect(latest().status).toBe('ended');
    expect(latest().endedAt).toBeTruthy();
    expect(latest().durationS).toBeGreaterThanOrEqual(0);
  });

  it('records an unanswered call as missed', () => {
    startCallRecord({ ...base, direction: 'incoming' });

    finishCallRecord('sess-1', 'missed');
    expect(latest().status).toBe('missed');
    expect(latest().answeredAt).toBeNull();
    expect(latest().durationS).toBeNull();
  });

  it('records a declined call', () => {
    startCallRecord({ ...base, direction: 'outgoing' });

    finishCallRecord('sess-1', 'declined');
    expect(latest().status).toBe('declined');
  });

  it('ignores outcomes for a different session', () => {
    startCallRecord({ ...base, direction: 'outgoing' });

    finishCallRecord('some-other-session', 'ended');
    expect(latest().status).toBe('ringing');
  });
});

export {};
