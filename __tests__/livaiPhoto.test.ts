/**
 * Liv AI photo read — the guard rails around what the vision model may say.
 *
 * The function already clamps its answer, but the app is the last line of
 * defence: a compromised or buggy function must not be able to store a scrim
 * of 9 or a "colour" that is really a URL.
 */
import { sanitizeRead } from '../src/livai/photo';

describe('Liv AI photo read', () => {
  it('keeps a sane read intact', () => {
    expect(
      sanitizeRead({
        brightness: 'light',
        scrim: 0.6,
        tint: '#0b2a4a',
        warning: null,
        note: 'Bright photo, stronger wash.',
      })
    ).toEqual({
      brightness: 'light',
      scrim: 0.6,
      tint: '#0B2A4A',
      warning: null,
      note: 'Bright photo, stronger wash.',
    });
  });

  it('clamps the wash and rejects a tint that is not a hex colour', () => {
    expect(sanitizeRead({ scrim: 9, tint: 'navy' })).toMatchObject({
      scrim: 0.8,
      tint: null,
    });
    expect(sanitizeRead({ scrim: -4, tint: 'https://evil.example/x.jpg' })).toMatchObject({
      scrim: 0,
      tint: null,
    });
  });

  it('falls back to a neutral wash when the numbers are junk', () => {
    expect(sanitizeRead({ brightness: 'purple', scrim: 'lots' })).toMatchObject({
      brightness: 'mid',
      scrim: 0.5,
      tint: null,
    });
  });

  it('trims and caps the two strings the user actually reads', () => {
    const long = 'x'.repeat(400);
    const read = sanitizeRead({ warning: `  ${long}  `, note: ` ${long} ` });
    expect(read?.warning).toHaveLength(140);
    expect(read?.note).toHaveLength(140);
  });

  it('treats a blank warning as no warning, and still says something useful', () => {
    const read = sanitizeRead({ scrim: 0.45, warning: '   ' });
    expect(read?.warning).toBeNull();
    expect(read?.note).toBe('I tuned the background so your messages stay readable on it.');
  });

  it('rejects a response that is not an object at all', () => {
    expect(sanitizeRead(null)).toBeNull();
    expect(sanitizeRead('ok')).toBeNull();
    expect(sanitizeRead([])).toBeNull();
  });
});
