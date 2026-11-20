/**
 * Pure rules for the Corom call mesh.
 *
 * Kept free of Supabase, WebRTC and React Native so the decisions that are
 * easy to get wrong — who offers, when a newcomer may still join, and what the
 * host announces — can be unit tested directly.
 */
import type { CallPhase } from './callStore';

export type MeshPeer = { id: string; name: string };

/**
 * Phases in which a guest tapping JOIN can still be wired into the mesh.
 *
 * `inCall` is the important one: in a group call the first link is usually up
 * well before the second guest answers. Treating that as "too late" silently
 * drops the third participant.
 */
export function canWirePeer(phase: CallPhase): boolean {
  return phase === 'ringOut' || phase === 'connecting' || phase === 'inCall';
}

/**
 * Exactly one side of every pair creates the offer, which prevents SDP glare.
 * The host offers to everyone; two guests use the lexicographically smaller id.
 */
export function shouldOffer(host: string | null, me: string, peer: string): boolean {
  if (host === me) return true;
  if (host === peer) return false;
  return me < peer;
}

/**
 * What the host announces on the call room: itself first, then only the
 * guests that accepted.
 *
 * `invited` is the *original* invite list, never the live participant list:
 * the live list is trimmed to connected people as they join, so using it would
 * make every guest who joins after the first invisible to the next roster.
 */
export function rosterParticipants(
  selfId: string | null,
  selfName: string,
  invited: MeshPeer[],
  accepted: ReadonlySet<string>
): MeshPeer[] {
  const joined = accepted.size === 0 ? invited : invited.filter(p => accepted.has(p.id));
  return [...(selfId ? [{ id: selfId, name: selfName || 'livOn' }] : []), ...joined];
}
