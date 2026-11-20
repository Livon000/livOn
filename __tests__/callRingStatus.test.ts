/**
 * Caller ring status: SIGNALING… (ring not on their phone yet) vs
 * PROJECTING… (their phone is ringing).
 *
 * Locks down three things that could strand the caller on SIGNALING…:
 *  - a receiver who never acknowledges still falls back to PROJECTING…;
 *  - a live receiver acknowledges immediately, so the fallback is not needed;
 *  - a receiver who is in another call answers `busy`, which ends the call
 *    instead of leaving the caller waiting out the 60 s ring window.
 */
type Client = {
  id: string;
  name: string;
  api: any;
  store: any;
};

const mockBus = {
  channels: [] as any[],
  deliver(sender: any, msg: any) {
    for (const ch of mockBus.channels.slice()) {
      if (ch === sender || ch.name !== sender.name) continue;
      for (const handler of ch.handlers.slice()) {
        if (handler.event !== msg.event) continue;
        handler.cb({ event: msg.event, payload: msg.payload });
      }
    }
  },
};

jest.mock('../src/supabase', () => ({
  supabase: {
    channel: (name: string) => {
      const ch: any = {
        name,
        handlers: [] as any[],
        on(_type: string, filter: any, cb: any) {
          ch.handlers.push({ event: filter?.event, cb });
          return ch;
        },
        subscribe(cb?: any) {
          mockBus.channels.push(ch);
          cb?.('SUBSCRIBED');
          return ch;
        },
        unsubscribe() {
          mockBus.channels = mockBus.channels.filter((c: any) => c !== ch);
          return Promise.resolve('ok');
        },
        send(msg: any) {
          mockBus.deliver(ch, msg);
          return Promise.resolve('ok');
        },
      };
      return ch;
    },
    removeChannel: (ch: any) => (ch?.unsubscribe ? ch.unsubscribe() : Promise.resolve('ok')),
    functions: { invoke: () => Promise.resolve({ error: null }) },
  },
}));

jest.mock('react-native-webrtc', () => ({
  RTCPeerConnection: class {},
  RTCSessionDescription: class {},
  RTCIceCandidate: class {},
  mediaDevices: {
    getUserMedia: () =>
      Promise.resolve({ getTracks: () => [], getAudioTracks: () => [] }),
  },
}));

jest.mock('../src/audio', () => ({ ensureMicPermission: jest.fn(async () => true) }));
jest.mock('../src/socket', () => ({ setPresenceFlags: jest.fn() }));
jest.mock('../src/call/micMeter', () => ({
  startMicMeter: jest.fn(async () => {}),
  stopMicMeter: jest.fn(),
  onMicLevel: jest.fn(() => () => {}),
}));
jest.mock('../src/call/audioRoute', () => ({
  resetCallAudio: jest.fn(),
  setCallActive: jest.fn(async () => {}),
  setSpeakerphone: jest.fn(async () => {}),
}));
jest.mock('../src/notifications', () => ({ cancelCallNotification: jest.fn() }));
jest.mock('../src/call/iceConfig', () => ({
  currentIceServers: jest.fn(() => []),
  refreshIceServers: jest.fn(async () => {}),
}));

const HOST = 'user-host';
const GUEST = 'guest-aaa';

async function flushMicrotasks(turns = 40) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function loadClient(id: string, name: string): Client {
  let api: any;
  let store: any;
  jest.isolateModules(() => {
    api = require('../src/call/callSignaling');
    store = require('../src/call/callStore').useCallStore;
  });
  api.startCallRuntime(id, name);
  return { id, name, api, store };
}

const peer = { id: GUEST, name: 'Ama' };

describe('caller ring status', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockBus.channels = [];
  });

  afterEach(() => {
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('falls back to PROJECTING when no acknowledgement ever arrives', async () => {
    // No guest runtime on the bus: nothing will acknowledge this ring.
    const host = loadClient(HOST, 'Host');

    await host.api.startCall(peer, 'chat-1');
    await flushMicrotasks();

    expect(host.store.getState().phase).toBe('ringOut');
    expect(host.store.getState().peerRinging).toBe(false);

    await jest.advanceTimersByTimeAsync(3000);

    expect(host.store.getState().peerRinging).toBe(true);
    expect(host.store.getState().phase).toBe('ringOut');
  });

  it('flips to PROJECTING as soon as the receiver acknowledges', async () => {
    const host = loadClient(HOST, 'Host');
    const guest = loadClient(GUEST, 'Ama');

    await host.api.startCall(peer, 'chat-1');
    await flushMicrotasks();

    expect(guest.store.getState().phase).toBe('ringing');
    // The ack is in flight before the 3 s fallback could ever be needed.
    expect(host.store.getState().peerRinging).toBe(true);
  });

  it('acknowledges a ring that only ever arrived as a push', async () => {
    const host = loadClient(HOST, 'Host');
    const guest = loadClient(GUEST, 'Ama');

    // The realtime ring is lost on the way (socket still settling), so the
    // receiver only ever learns about this call from the push.
    mockBus.channels = mockBus.channels.filter((c: any) => c.name !== `ring:${GUEST}`);

    await host.api.startCall(peer, 'chat-1');
    await flushMicrotasks();

    expect(guest.store.getState().phase).toBe('idle');
    expect(host.store.getState().peerRinging).toBe(false);

    guest.api.handleIncomingCallPush({
      sessionId: host.store.getState().sessionId,
      chatId: 'chat-1',
      fromId: HOST,
      name: 'Host',
      kind: 'direct',
      ts: Date.now(),
    });
    await flushMicrotasks();

    expect(guest.store.getState().phase).toBe('ringing');
    // The push path acknowledges through the same helper as the broadcast.
    expect(host.store.getState().peerRinging).toBe(true);
  });

  it('ends the call when the receiver is already in another call', async () => {
    const host = loadClient(HOST, 'Host');
    const guest = loadClient(GUEST, 'Ama');

    guest.store.setState({ phase: 'inCall', sessionId: 'other-session' });

    await host.api.startCall(peer, 'chat-1');
    await flushMicrotasks();

    expect(host.store.getState().phase).toBe('failed');
    expect(host.store.getState().error).toBe('Their shadow is elsewhere');
    // Never claimed the ring landed, and did not wait out the ring timeout.
    expect(host.store.getState().peerRinging).toBe(false);
  });
});

// Keep this file a module: the sibling call-mesh test is a script, and two
// scripts would share one global scope for `mockBus`, `Client`, etc.
export {};
