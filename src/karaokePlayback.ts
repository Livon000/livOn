/**
 * One karaoke performance at a time, across every bubble on screen.
 *
 * There are two kinds of karaoke bubble — the catalog duet in `KaraokeBubble`
 * and the YouTube-backed one in `KaraokeVideoBubble` — and both may show up in
 * the same chat. Each registers a stopper here; starting one stops the others,
 * so two backings and two vocals can never play over each other.
 */

type Stopper = () => void;

const stoppers = new Set<Stopper>();

/**
 * Registers a bubble's stop function. The returned function unregisters it and
 * is safe to call from an effect cleanup.
 */
export function registerKaraokeStopper(stop: Stopper): () => void {
  stoppers.add(stop);
  return () => {
    stoppers.delete(stop);
  };
}

/** Stops every registered performance except the caller's own. */
export function stopOtherKaraoke(except?: Stopper) {
  for (const stop of Array.from(stoppers)) {
    if (stop !== except) stop();
  }
}
