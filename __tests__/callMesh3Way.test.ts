/**
 * Three-participant Corom call, end to end, without phones.
 *
 * The bug this locks down: a guest who taps JOIN *after* the first link is
 * already up used to be ignored by the host (`handlePeerAccepted` only ran in
 * ringOut/connecting), so the third body never appeared and the newcomer
 * timed out with "Did not link up in time".
 *
 * Three isolated copies of the real `callSignaling` module talk over a fake
 * Supabase broadcast bus. Only the transport (Supabase), the microphone and
 * the WebRTC peer connection are faked — the ring → accept → roster → offer →
 * answer → mesh code under test is the shipping code.
 */

type Client = {
  id: string;
  name: string;
  api: any;
  store: any;
};

const mockBus = {
  channels: [] as any[],
  events: [] as Array<{ channel: string; event: string; payload: any }>,
  deliver(sender: any, msg: any) {
    mockBus.events.push({ channel: sender.name, event: msg.event, payload: msg.payload });
    for (const ch of mockBus.channels.slice()) {
      // Broadcasts are configured self:false, so the sender never hears itself.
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

jest.mock('react-native-webrtc', () => {
  class RTCSessionDescription {
    constructor(init: any) {
      Object.assign(this, init);
    }
  }
  class RTCIceCandidate {
    constructor(init: any) {
      Object.assign(this, init);
    }
  }
  class RTCPeerConnection {
    onicecandidate: any = null;
    ontrack: any = null;
    onconnectionstatechange: any = null;
    connectionState = 'new';
    remoteDescription: any = null;
    localDescription: any = null;
    createOffer() {
      return Promise.resolve({ type: 'offer', sdp: 'offer-sdp' });
    }
    createAnswer() {
      return Promise.resolve({ type: 'answer', sdp: 'answer-sdp' });
    }
    setLocalDescription(d: any) {
      this.localDescription = d;
      return Promise.resolve();
    }
    setRemoteDescription(d: any) {
      this.remoteDescription = d;
      // Treat a completed SDP exchange as an established connection; ICE
      // itself is not what this test is about.
      this.connectionState = 'connected';
      this.onconnectionstatechange?.();
      return Promise.resolve();
    }
    addTrack() {}
    addIceCandidate() {
      return Promise.resolve();
    }
    close() {
      this.connectionState = 'closed';
    }
  }
  return {
    RTCPeerConnection,
    RTCSessionDescription,
    RTCIceCandidate,
    mediaDevices: {
      getUserMedia: () =>
        Promise.resolve({ id: 'fake-stream', getTracks: () => [], getAudioTracks: () => [] }),
    },
  };
});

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
const GUEST_A = 'guest-aaa';
const GUEST_B = 'guest-bbb';

const ids = (client: Client) => client.store.getState().peers.map((p: any) => p.id);

async function flushMicrotasks(turns = 80) {
  for (let i = 0; i < turns; i++) await Promise.resolve();
}

function loadClient(id: string, name: string): Client {
  let api: any;
  let store: any;
  // A fresh module registry per client == a separate device: its own call
  // state, its own links map, its own call-store instance.
  jest.isolateModules(() => {
    api = require('../src/call/callSignaling');
    store = require('../src/call/callStore').useCallStore;
  });
  api.startCallRuntime(id, name);
  return { id, name, api, store };
}

/** Tap JOIN and let the legacy ring reply (3 sends + cleanup) finish too. */
async function answer(client: Client) {
  const accepted = client.api.acceptIncoming();
  await flushMicrotasks();
  await jest.advanceTimersByTimeAsync(3200);
  await accepted;
  await flushMicrotasks();
}

describe('Corom 3-way mesh (simulated)', () => {
  beforeEach(() => {
    jest.useFakeTimers();
    mockBus.channels = [];
    mockBus.events = [];
  });

  afterEach(() => {
    jest.restoreAllMocks();
    jest.clearAllTimers();
    jest.useRealTimers();
  });

  it('wires in a guest who answers after the call is already live', async () => {
    const host = loadClient(HOST, 'Host');
    const a = loadClient(GUEST_A, 'Ama');
    const b = loadClient(GUEST_B, 'Bisi');

    const phaseWhenAccepted: Record<string, string> = {};
    jest.spyOn(console, 'log').mockImplementation((...args: any[]) => {
      if (args[0] === '[call] peer accepted' && typeof args[2] === 'string') {
        phaseWhenAccepted[args[2]] = host.store.getState().phase;
      }
    });

    await host.api.startCoromCall('corom-1', 'Corom', [
      { id: GUEST_A, name: 'Ama' },
      { id: GUEST_B, name: 'Bisi' },
    ]);
    await flushMicrotasks();

    // Both guests got the ring.
    expect(a.store.getState().phase).toBe('ringing');
    expect(b.store.getState().phase).toBe('ringing');
    expect(a.store.getState().hostId).toBe(HOST);

    // ── guest A answers: the 1:1 leg that always worked ────────────────
    await answer(a);

    expect(host.store.getState().phase).toBe('inCall');
    expect(a.store.getState().phase).toBe('inCall');
    expect(ids(host)).toEqual([GUEST_A]);
    expect(ids(a)).toEqual([HOST]);

    const sessionId = host.store.getState().sessionId;
    expect(sessionId).toBeTruthy();

    // ── guest B answers while the host is inCall: the old failure ──────
    await answer(b);

    // The host accepted B while already live (old code returned before this
    // log line was ever reached).
    expect(phaseWhenAccepted[GUEST_B]).toBe('inCall');

    // Three bodies: host + 2 guests on every device.
    expect(host.store.getState().phase).toBe('inCall');
    expect(a.store.getState().phase).toBe('inCall');
    expect(b.store.getState().phase).toBe('inCall');

    expect(ids(host)).toEqual([GUEST_A, GUEST_B]);
    expect(ids(a)).toEqual([HOST, GUEST_B]);
    expect(ids(b)).toEqual([HOST, GUEST_A]);

    for (const client of [host, a, b]) {
      expect(client.store.getState().sessionId).toBe(sessionId);
      expect(client.store.getState().error).toBeNull();
    }

    // ── the guest ↔ guest leg exists too (full mesh, not a star) ───────
    const isGuest = (id: string) => id === GUEST_A || id === GUEST_B;
    const guestOffers = mockBus.events.filter(
      e => e.event === 'offer' && isGuest(e.payload.fromId) && isGuest(e.payload.toId)
    );
    // Exactly one side offers, so no SDP glare between the two guests.
    expect(guestOffers).toHaveLength(1);
    expect(guestOffers[0].payload).toMatchObject({ fromId: GUEST_A, toId: GUEST_B });

    const guestAnswers = mockBus.events.filter(
      e => e.event === 'answer' && e.payload.fromId === GUEST_B && e.payload.toId === GUEST_A
    );
    expect(guestAnswers.length).toBeGreaterThanOrEqual(1);
  });

  it('does not re-announce a guest who already has a live link', async () => {
    const host = loadClient(HOST, 'Host');
    const a = loadClient(GUEST_A, 'Ama');
    const b = loadClient(GUEST_B, 'Bisi');

    await host.api.startCoromCall('corom-2', 'Corom', [
      { id: GUEST_A, name: 'Ama' },
      { id: GUEST_B, name: 'Bisi' },
    ]);
    await flushMicrotasks();
    await answer(a);
    await answer(b);

    const offersBefore = mockBus.events.filter(e => e.event === 'offer').length;

    // Guests repeat `accept` until an offer lands. Once linked, repeats must
    // be ignored instead of re-broadcasting rosters and re-offering.
    a.api.acceptIncoming();
    b.api.acceptIncoming();
    await flushMicrotasks();

    expect(mockBus.events.filter(e => e.event === 'offer').length).toBe(offersBefore);
    expect(ids(host)).toEqual([GUEST_A, GUEST_B]);
  });
});
