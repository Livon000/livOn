import {
  ANIMATED_LIMIT_BYTES,
  STATIC_LIMIT_BYTES,
  canAddSticker,
  canCreatePack,
  canSharePack,
  fitsLimit,
  formatBytes,
  isLastAttempt,
  moderationIssue,
  nextExportAttempt,
  attemptAt,
  EXPORT_LADDER,
} from '../src/stickers/model';

describe('sticker size limits', () => {
  it('accepts exactly the static limit and rejects one byte more', () => {
    expect(fitsLimit(STATIC_LIMIT_BYTES, 'static')).toBe(true);
    expect(fitsLimit(STATIC_LIMIT_BYTES + 1, 'static')).toBe(false);
  });

  it('allows a larger budget for animations', () => {
    expect(fitsLimit(STATIC_LIMIT_BYTES + 1, 'animated')).toBe(true);
    expect(fitsLimit(ANIMATED_LIMIT_BYTES, 'animated')).toBe(true);
    expect(fitsLimit(ANIMATED_LIMIT_BYTES + 1, 'animated')).toBe(false);
  });

  it('never accepts an empty export', () => {
    expect(fitsLimit(0, 'static')).toBe(false);
  });

  it('labels sizes the way the result sheet reads them', () => {
    expect(formatBytes(512)).toBe('512 B');
    expect(formatBytes(12.5 * 1024)).toBe('12.5 KB');
    expect(formatBytes(96.4 * 1024)).toBe('96.4 KB');
    expect(formatBytes(140 * 1024)).toBe('140 KB');
  });
});

describe('export ladder', () => {
  it('keeps the first attempt at full size and high quality', () => {
    expect(attemptAt(0)).toEqual({ scale: 1, quality: 0.92, fps: 12 });
  });

  it('advances only while the file is over budget', () => {
    expect(nextExportAttempt(0, STATIC_LIMIT_BYTES, 'static')).toBeNull();
    const next = nextExportAttempt(0, STATIC_LIMIT_BYTES + 1, 'static');
    expect(next?.index).toBe(1);
    expect(next?.attempt).toBe(EXPORT_LADDER[1]);
  });

  it('stops at the last rung instead of looping forever', () => {
    const last = EXPORT_LADDER.length - 1;
    expect(isLastAttempt(last)).toBe(true);
    expect(nextExportAttempt(last, STATIC_LIMIT_BYTES * 4, 'static')).toBeNull();
  });

  it('trades resolution before frame rate', () => {
    const scales = EXPORT_LADDER.map(step => step.scale);
    expect(scales[0]).toBe(1);
    expect(Math.min(...scales)).toBeLessThan(0.6);
    // Never larger than the 512 canvas.
    expect(Math.max(...scales)).toBeLessThanOrEqual(1);
  });
});

describe('pack limits', () => {
  it('stops a pack at 30 stickers', () => {
    expect(canAddSticker(0)).toBe(true);
    expect(canAddSticker(29)).toBe(true);
    expect(canAddSticker(30)).toBe(false);
  });

  it('stops an account at 50 packs', () => {
    expect(canCreatePack(49)).toBe(true);
    expect(canCreatePack(50)).toBe(false);
  });
});

describe('sharing moderation', () => {
  const textLayer = (text: string) => ({ layers: [{ type: 'text', text }] });

  it('lets an ordinary pack be shared', () => {
    expect(moderationIssue('Road trip')).toBeNull();
    expect(canSharePack('Road trip', [textLayer('hello')])).toBe(true);
  });

  it('keeps a pack with blocked content private, case-insensitively', () => {
    expect(moderationIssue('Porn')).not.toBeNull();
    expect(canSharePack('Funny', [textLayer('NSFW')])).toBe(false);
  });

  it('does not match blocked words inside other words', () => {
    expect(moderationIssue('Sexton family')).toBeNull();
  });
});
