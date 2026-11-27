/**
 * Bridges a bubble's waveform to the message row's swipe gesture.
 *
 * The bubble sits inside a `Pressable`, which becomes the touch responder on
 * press. A child responder therefore cannot reliably take a drag away from it —
 * but the row above the Pressable can, and that is exactly how swipe-to-reply
 * already works. So a bubble publishes a tiny scrubbing interface here and the
 * row calls it when a horizontal drag starts inside its own bubble.
 *
 * Positions are relative: the drag moves the play head from wherever the bubble
 * currently is, by however far the finger travelled across the bars. That avoids
 * needing the waveform's page-space origin, which is unreliable to measure on a
 * virtualised list.
 */

export type Scrubber = {
  /** Finger down: remember where the drag started. */
  begin: (pageX: number) => void;
  /** Finger moved: preview the new position. */
  scrub: (pageX: number) => void;
  /** Finger lifted: commit the new position. */
  end: (pageX: number) => void;
  /** A plain tap on the bubble (play/pause), routed through the row's Pressable. */
  tap?: () => void;
};

const scrubbers = new Map<string, Scrubber>();

/** Publishes a bubble's scrubber; the returned function unregisters it. */
export function registerScrubber(id: string, scrubber: Scrubber): () => void {
  scrubbers.set(id, scrubber);
  return () => {
    if (scrubbers.get(id) === scrubber) scrubbers.delete(id);
  };
}

/** The scrubber for a message, or null when its bubble cannot scrub. */
export function scrubberFor(id: string): Scrubber | null {
  return scrubbers.get(id) ?? null;
}

/** Clamps a position to 0..1. */
export const clamp01 = (value: number): number => (value < 0 ? 0 : value > 1 ? 1 : value);
