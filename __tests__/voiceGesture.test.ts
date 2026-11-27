import { recordingEndDecision } from '../src/voiceGesture';

describe('recordingEndDecision', () => {
  it('sends a normal take', () => {
    expect(recordingEndDecision({})).toBe('send');
  });

  it('discards when the finger is in the cancel zone on release', () => {
    expect(recordingEndDecision({ armedCancel: true })).toBe('discard');
  });

  it('discards on an explicit cancel even when the take was long enough', () => {
    expect(recordingEndDecision({ cancelled: true })).toBe('discard');
  });

  it('discards a tap that is shorter than the minimum duration', () => {
    expect(recordingEndDecision({ tooShort: true })).toBe('discard');
  });

  it('prefers discard when several reasons overlap', () => {
    expect(recordingEndDecision({ cancelled: true, armedCancel: true, tooShort: true })).toBe(
      'discard'
    );
  });
});
