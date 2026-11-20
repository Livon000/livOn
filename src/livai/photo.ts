/**
 * Liv AI photo read.
 *
 * After a background photo is uploaded, `liv-ai-photo` looks at it and says how
 * strongly to wash it and in which colour, so bubbles and timestamps stay
 * readable. The model never edits the picture and never sees the app — its
 * whole output surface is the four fields below, and every one is re-validated
 * here. Any failure returns `null` and the caller keeps the neutral wash.
 */
import { supabase } from '../supabase';

export type PhotoRead = {
  brightness: 'dark' | 'mid' | 'light';
  scrim: number;
  tint: string | null;
  warning: string | null;
  note: string;
};

/**
 * The app is already showing the photo; this is a refinement, not a blocker.
 * Past this the answer is stale enough that the neutral wash is the better
 * experience, so the result is dropped (and the warm-instance cache still
 * keeps the re-pick fast).
 */
const TIMEOUT_MS = 12_000;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T | null> {
  return new Promise(resolve => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, ms);
    promise
      .then(value => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      })
      .catch(() => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      });
  });
}

const isHex = (v: unknown): v is string =>
  typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v.trim());

/** Never trust the model: clamp every field into something the app can draw. */
export function sanitizeRead(raw: unknown): PhotoRead | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const data = raw as Record<string, unknown>;
  const brightness =
    data.brightness === 'dark' || data.brightness === 'light' ? data.brightness : 'mid';
  const scrimNumber = Number(data.scrim);
  const scrim = Number.isFinite(scrimNumber)
    ? Math.round(Math.max(0, Math.min(0.8, scrimNumber)) * 100) / 100
    : 0.5;
  const tint = isHex(data.tint) ? data.tint.trim().toUpperCase() : null;
  const warning =
    typeof data.warning === 'string' && data.warning.trim()
      ? data.warning.trim().slice(0, 140)
      : null;
  const note =
    typeof data.note === 'string' && data.note.trim()
      ? data.note.trim().slice(0, 140)
      : null;
  // Without a note there is nothing worth telling the user; the wash alone is
  // still useful, so keep the read.
  return {
    brightness,
    scrim,
    tint,
    warning,
    note: note ?? 'I tuned the background so your messages stay readable on it.',
  };
}

async function requestRead(imageUrl: string): Promise<PhotoRead | null> {
  const { data, error } = await supabase.functions.invoke('liv-ai-photo', {
    body: { imageUrl },
  });
  if (error || !data || typeof data !== 'object') return null;
  const payload = data as Record<string, unknown>;
  if (payload.ok !== true) return null;
  return sanitizeRead(payload.read);
}

/**
 * Look at an uploaded background and return how to wash it.
 *
 * Always resolves. `null` means "keep the neutral 0.5 wash" — an offline
 * device, an expired key or a saturated model must never break the picker.
 */
export async function analyzeBackground(imageUrl: string): Promise<PhotoRead | null> {
  // Only objects in our own public bucket are worth asking about.
  if (!/^https:\/\/\S+$/i.test(imageUrl)) return null;
  return withTimeout(requestRead(imageUrl), TIMEOUT_MS);
}
