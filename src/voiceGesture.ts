/**
 * The one decision behind hold-to-record: does releasing the mic send the take
 * or throw it away?
 *
 * Kept pure so the gesture, the recorder callbacks and the tests all agree:
 * an explicit cancel, a slide past the cancel threshold, or a take shorter than
 * the minimum all discard. Everything else sends.
 */
export type RecordingEnd = 'discard' | 'send';

export function recordingEndDecision(input: {
  /** The caller asked to cancel (slide-to-cancel fired, back button, etc.) */
  cancelled?: boolean;
  /** The finger is currently in the cancel zone */
  armedCancel?: boolean;
  /** The take came back shorter than `voiceMinMs` */
  tooShort?: boolean;
}): RecordingEnd {
  if (input.cancelled) return 'discard';
  if (input.armedCancel) return 'discard';
  if (input.tooShort) return 'discard';
  return 'send';
}
