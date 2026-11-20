import { canWirePeer, rosterParticipants, shouldOffer } from '../src/call/mesh';

const host = 'host-1';
const guestA = 'guest-a';
const guestB = 'guest-b';

describe('Corom mesh rules', () => {
  it('lets a newcomer join while the first link is already live', () => {
    // The bug: a third participant answers after the 1:1 leg is up, and the
    // host used to ignore their accept because it only accepted ringOut and
    // connecting.
    expect(canWirePeer('inCall')).toBe(true);
    expect(canWirePeer('connecting')).toBe(true);
    expect(canWirePeer('ringOut')).toBe(true);
    expect(canWirePeer('ringing')).toBe(false);
    expect(canWirePeer('idle')).toBe(false);
    expect(canWirePeer('failed')).toBe(false);
  });

  it('makes the host offer to every guest', () => {
    expect(shouldOffer(host, host, guestA)).toBe(true);
    expect(shouldOffer(host, host, guestB)).toBe(true);
  });

  it('gives each guest pair exactly one offerer', () => {
    expect(shouldOffer(host, guestA, guestB)).toBe(true);
    expect(shouldOffer(host, guestB, guestA)).toBe(false);
    // And never to the host: the host is already offering on that pair.
    expect(shouldOffer(host, guestA, host)).toBe(false);
    expect(shouldOffer(host, guestB, host)).toBe(false);
  });

  it('announces only the guests who accepted', () => {
    const invited = [
      { id: guestA, name: 'A' },
      { id: guestB, name: 'B' },
    ];
    expect(rosterParticipants(host, 'Host', invited, new Set([guestA]))).toEqual([
      { id: host, name: 'Host' },
      { id: guestA, name: 'A' },
    ]);
    expect(rosterParticipants(host, 'Host', invited, new Set([guestA, guestB]))).toEqual([
      { id: host, name: 'Host' },
      { id: guestA, name: 'A' },
      { id: guestB, name: 'B' },
    ]);
  });

  it('still knows later invitees after the live list is trimmed', () => {
    // The second bug: state.peers shrinks to connected people, so the third
    // guest is only reachable if the roster is built from the invite list.
    const invited = [
      { id: guestA, name: 'A' },
      { id: guestB, name: 'B' },
    ];
    const accepted = new Set([guestA]);
    // First roster: host + A.
    expect(rosterParticipants(host, 'Host', invited, accepted).map(p => p.id)).toEqual([
      host,
      guestA,
    ]);
    // B accepts later; the invite list still contains them.
    accepted.add(guestB);
    expect(rosterParticipants(host, 'Host', invited, accepted).map(p => p.id)).toEqual([
      host,
      guestA,
      guestB,
    ]);
  });

  it('falls back to every invitee when nobody has accepted yet', () => {
    const invited = [
      { id: guestA, name: 'A' },
      { id: guestB, name: 'B' },
    ];
    expect(rosterParticipants(host, 'Host', invited, new Set()).map(p => p.id)).toEqual([
      host,
      guestA,
      guestB,
    ]);
  });
});
