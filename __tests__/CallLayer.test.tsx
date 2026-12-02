/**
 * CallLayer smoke tests — every phase must render without throwing, and the
 * brand pieces (status pill + Neural Drop waveform) must be present. Media
 * signalling is mocked: this asserts the screen, not the network.
 */
import React from 'react';
import ReactTestRenderer from 'react-test-renderer';

jest.mock('../src/call/callSignaling', () => ({
  acceptIncoming: jest.fn(),
  cancelRing: jest.fn(),
  declineIncoming: jest.fn(),
  dismissFailure: jest.fn(),
  hangUp: jest.fn(),
  toggleMute: jest.fn(),
  toggleSpeaker: jest.fn(),
}));

jest.mock('../src/SessionContext', () => ({
  useSession: () => ({ user: { id: 'self-id', name: 'Me' } }),
}));

import CallLayer from '../src/call/CallLayer';
import IncomingCallBanner from '../src/call/IncomingCallBanner';
import { useCallStore, type CallPhase } from '../src/call/callStore';

const peer = { id: 'peer-1', name: 'Jiji Michael' };

function render(phase: CallPhase) {
  useCallStore.setState({
    phase,
    peer,
    peers: [peer],
    sessionId: 'session-1',
    peerRinging: false,
    error: phase === 'failed' ? 'Did not link up in time' : null,
    isCorom: false,
    coromName: null,
    startedAt: phase === 'inCall' ? Date.now() - 61_000 : null,
  });

  let tree: ReactTestRenderer.ReactTestRenderer | null = null;
  ReactTestRenderer.act(() => {
    tree = ReactTestRenderer.create(<CallLayer />);
  });
  return tree!;
}

function texts(tree: ReactTestRenderer.ReactTestRenderer): string[] {
  return tree.root
    .findAllByType('Text' as any)
    .map(node => node.props.children)
    .flat(Infinity)
    .filter((v: any) => typeof v === 'string');
}

describe('CallLayer', () => {
  afterEach(() => {
    ReactTestRenderer.act(() => {
      useCallStore.setState({ phase: 'idle', peer: null, peers: [], sessionId: null });
    });
  });

  test('renders nothing while idle', () => {
    useCallStore.setState({ phase: 'idle', peer: null, peers: [] });
    let tree: ReactTestRenderer.ReactTestRenderer | null = null;
    ReactTestRenderer.act(() => {
      tree = ReactTestRenderer.create(<CallLayer />);
    });
    expect(tree!.toJSON()).toBeNull();
  });

  test.each([
    ['ringOut', 'SIGNALING…'],
    ['connecting', 'ESTABLISHING LINK'],
    ['inCall', 'NEURAL LINK ACTIVE'],
  ] as const)('paints the %s badge', (phase, badge) => {
    const tree = render(phase as CallPhase);
    expect(texts(tree)).toContain(badge);
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('ringOut becomes PROJECTING once the ring reaches the receiver', () => {
    const tree = render('ringOut');
    expect(texts(tree)).toContain('SIGNALING…');
    expect(texts(tree)).not.toContain('PROJECTING…');

    ReactTestRenderer.act(() => {
      useCallStore.setState({ peerRinging: true });
    });

    expect(texts(tree)).toContain('PROJECTING…');
    expect(texts(tree)).not.toContain('SIGNALING…');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('ringing shows the HUD banner instead of taking over the screen', () => {
    const tree = render('ringing');
    const copy = texts(tree);

    expect(copy).toContain('NEURAL CALL');
    expect(copy).toContain('Jiji Michael');
    // The banner's actions are icon buttons; their labels are the accessible
    // names, which also keeps the caller's name from being squeezed out.
    const labels = tree.root
      .findAll((n: any) => typeof n.props?.accessibilityLabel === 'string')
      .map((n: any) => n.props.accessibilityLabel);
    expect(labels).toContain('Answer call');
    expect(labels).toContain('Decline call');
    expect(copy).not.toContain('✓ ANSWER');
    expect(copy).not.toContain('INCOMING PROJECTION');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('tapping the banner expands to the full ring screen', () => {
    const tree = render('ringing');

    // The banner's body press hands control to CallLayer; invoking the
    // component's prop asserts that hand-off without depending on how
    // Pressable is represented in the test tree.
    const banner = tree.root.findByType(IncomingCallBanner);
    ReactTestRenderer.act(() => {
      banner.props.onOpen();
    });

    const copy = texts(tree);
    expect(copy).toContain('INCOMING PROJECTION');
    expect(copy).toContain('JOIN');
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('in-call shows the peer, the self echo and the timer', () => {
    const tree = render('inCall');
    const copy = texts(tree);
    expect(copy).toContain('Jiji Michael');
    expect(copy).toContain('you');
    expect(copy.some(t => t === '1:01' || t === '1:00')).toBe(true);
    ReactTestRenderer.act(() => tree.unmount());
  });

  test('failure banner carries the error text', () => {
    const tree = render('failed');
    expect(texts(tree)).toContain('Did not link up in time');
    ReactTestRenderer.act(() => tree.unmount());
  });
});
