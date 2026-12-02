/**
 * Sticker rules that both the app and the tests care about.
 *
 * The numbers live in one place so the studio, the pack screen and the SQL
 * guard cannot drift apart: 512 px output, transparent WebP under 100 KB for a
 * still image and under 500 KB for an animation of at most 3 seconds.
 */

export const STICKER_SIZE = 512;
export const STATIC_LIMIT_BYTES = 100 * 1024;
export const ANIMATED_LIMIT_BYTES = 500 * 1024;
export const MAX_DURATION_MS = 3000;
export const MAX_STICKERS_PER_PACK = 30;
export const MAX_PACKS = 50;
/** Same budget the SQL trigger enforces. */
export const USER_STORAGE_BYTES = 25 * 1024 * 1024;
/** Quiet margin around the cutout so a sticker never touches its frame. */
export const STICKER_PADDING = 0.06;

export type StickerKind = 'static' | 'animated';

export const limitFor = (kind: StickerKind): number =>
  kind === 'animated' ? ANIMATED_LIMIT_BYTES : STATIC_LIMIT_BYTES;

/**
 * One rung of the export ladder. `scale` is relative to the 512 px canvas,
 * `quality` is the WebP encoder quality and `fps` only applies to animations.
 */
export type ExportAttempt = { scale: number; quality: number; fps: number };

/**
 * Quality ladder, biggest first. The first attempt always tries the full
 * 512 px canvas at high quality; later ones trade resolution, then frame rate,
 * then colour fidelity. Resolution drops are the least visible at chat size,
 * which is why they come first.
 */
export const EXPORT_LADDER: ExportAttempt[] = [
  { scale: 1, quality: 0.92, fps: 12 },
  { scale: 1, quality: 0.82, fps: 10 },
  { scale: 0.9, quality: 0.78, fps: 10 },
  { scale: 0.9, quality: 0.7, fps: 8 },
  { scale: 0.8, quality: 0.66, fps: 8 },
  { scale: 0.8, quality: 0.58, fps: 6 },
  { scale: 0.7, quality: 0.5, fps: 6 },
  { scale: 0.62, quality: 0.45, fps: 5 },
  { scale: 0.55, quality: 0.4, fps: 4 },
  { scale: 0.46, quality: 0.34, fps: 3 },
];

export const attemptAt = (index: number): ExportAttempt =>
  EXPORT_LADDER[Math.min(Math.max(index, 0), EXPORT_LADDER.length - 1)];

export const isLastAttempt = (index: number): boolean => index >= EXPORT_LADDER.length - 1;

/**
 * The next thing to try after an attempt came back over budget, or `null` when
 * every rung has been used. Kept pure so the compression loop is testable
 * without a canvas.
 */
export const nextExportAttempt = (
  index: number,
  bytes: number,
  kind: StickerKind
): { attempt: ExportAttempt; index: number } | null => {
  if (bytes > 0 && bytes <= limitFor(kind)) return null;
  const next = index + 1;
  if (next >= EXPORT_LADDER.length) return null;
  return { attempt: EXPORT_LADDER[next], index: next };
};

export const fitsLimit = (bytes: number, kind: StickerKind): boolean =>
  bytes > 0 && bytes <= limitFor(kind);

/** 96.4 KB style label for the result sheet. */
export const formatBytes = (bytes: number): string => {
  if (bytes < 1024) return `${bytes} B`;
  const kb = bytes / 1024;
  return `${kb >= 100 ? Math.round(kb) : kb.toFixed(1)} KB`;
};

/** Pack capacity, enforced against the server's own trigger. */
export const canAddSticker = (count: number): boolean => count < MAX_STICKERS_PER_PACK;

export const canCreatePack = (count: number): boolean => count < MAX_PACKS;

/** Trim the name the way the pack sheet shows it. */
export const packName = (name: string): string =>
  name.trim().replace(/\s+/g, ' ').slice(0, 40) || 'New pack';

/**
 * Basic moderation for packs that are about to be shared: a small blocklist,
 * applied to the pack name and to any text baked into a sticker's layers.
 * Private packs are never judged. Rejection is never silent — the caller shows
 * the reason and keeps the pack private.
 */
const BLOCKED = [
  'nude',
  'nudes',
  'porn',
  'sex',
  'nsfw',
  'nazi',
  'hitler',
  'terror',
  'kill yourself',
];

export const moderationIssue = (text: string): string | null => {
  const haystack = text.toLowerCase();
  const hit = BLOCKED.find(word => new RegExp(`(^|[^a-z])${word}([^a-z]|$)`, 'i').test(haystack));
  return hit ? 'This pack contains content that cannot be shared.' : null;
};

/** Every string a sticker contributes to pack moderation. */
export const stickerText = (layers: unknown): string => {
  if (!layers || typeof layers !== 'object') return '';
  const doc = layers as { layers?: Array<{ type?: string; text?: string }> };
  return (doc.layers ?? [])
    .filter(layer => layer?.type === 'text')
    .map(layer => String(layer.text ?? ''))
    .join(' ');
};

export const canSharePack = (name: string, layers: unknown[]): boolean =>
  moderationIssue([name, ...layers.map(stickerText)].join(' ')) === null;
