/**
 * Supabase Edge Function: liv-ai-photo
 *
 * Looks at a photo the user just picked for their chat background and returns
 * the *treatment* — how strong a wash to draw over it and which colour to use —
 * so bubbles, timestamps and day dividers stay readable.
 *
 * Deliberately NOT an image editor: the free Gemini tier has no image-output
 * quota, and the app only needs numbers and one hex colour. Nothing here
 * generates or modifies the picture; the original URL is what the app renders.
 *
 * Security:
 *   - only public objects from THIS Supabase project are fetched, so the
 *     function cannot be used as an SSRF proxy,
 *   - only image/* responses under 6 MB are read,
 *   - the model's JSON is re-validated here, and the app validates again.
 *
 * Secrets (set with `supabase secrets set ...`):
 *   GEMINI_API_KEY        required — free Google AI Studio key
 *   GEMINI_VISION_MODEL   optional — first model tried, default gemini-3.6-flash
 */

const PROJECT_HOST = new URL(Deno.env.get('SUPABASE_URL') ?? 'https://invalid.local').host;
const PUBLIC_PREFIX = '/storage/v1/object/public/';
const MAX_IMAGE_BYTES = 6_000_000;
const FETCH_TIMEOUT_MS = 7_000;
const MODEL_TIMEOUT_MS = 10_000;
/** Total budget across fallback models; the app stops waiting around 12s. */
const PHOTO_DEADLINE_MS = 11_000;

/**
 * Lite leads here, unlike the text function. A photo read returns five fields,
 * so the faster model's answer is just as usable — and Flash regularly takes
 * six to nine seconds to report "high demand", which alone would overshoot the
 * app's waiting budget. Flash stays as the fallback when Lite is unavailable.
 * Older names (2.5, 3.5) return 404 on newer keys, so they are absent.
 */
const DEFAULT_MODELS = ['gemini-3.1-flash-lite', 'gemini-3.6-flash', 'gemini-3.8-flash'];

const SYSTEM = `You are Liv AI, looking at a photo a user chose as their chat background.
The app draws chat bubbles, timestamps and day dividers on top of this photo.

Return one JSON object, no markdown:
{
  "brightness": "dark" | "mid" | "light",
  "scrim": 0.30 to 0.70,
  "tint": "#RRGGBB",
  "warning": string or null,
  "note": "one short sentence, under 90 characters"
}

Rules:
- "scrim" is how strongly the app washes the photo before drawing the chat.
  Noisy or very bright photos need a HIGHER value; calm dark photos a LOWER one.
- "tint" is the wash colour. Match the photo's mood and keep it dark enough for
  light text, e.g. deep navy, charcoal, plum. Hex only.
- "warning" is only for photos where text over the picture would be genuinely
  hard to read (very busy, extreme highlights). Otherwise null.
- "note" talks to the user, not to a developer. Never mention JSON, models or
  code. Do not suggest changing anything outside the chat background.
- Never claim the photo was edited. You are only choosing a wash.`;

const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, 'Content-Type': 'application/json' },
  });

const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, Math.round(n * 100) / 100));
const isHex = (v: unknown): v is string => typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v);

/** Only public storage objects of this project may be fetched. */
function allowedImageUrl(raw: unknown): string | null {
  if (typeof raw !== 'string' || raw.length > 2048) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:') return null;
  if (url.host !== PROJECT_HOST) return null;
  if (!url.pathname.startsWith(PUBLIC_PREFIX)) return null;
  return url.toString();
}

function toBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function parseModelJson(text: string): any {
  const trimmed = text.trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    const start = trimmed.indexOf('{');
    const end = trimmed.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

type PhotoRead = {
  brightness: 'dark' | 'mid' | 'light';
  scrim: number;
  tint: string;
  warning: string | null;
  note: string;
};

/** Never trust the model: clamp every field into the shape the app can draw. */
function sanitizeRead(raw: any): PhotoRead {
  const brightness =
    raw?.brightness === 'dark' || raw?.brightness === 'light' ? raw.brightness : 'mid';
  const scrimNumber = Number(raw?.scrim);
  const scrim = Number.isFinite(scrimNumber) ? clamp(scrimNumber, 0.3, 0.7) : 0.5;
  const tint = isHex(raw?.tint) ? raw.tint.toUpperCase() : '#0B1220';
  const warning =
    typeof raw?.warning === 'string' && raw.warning.trim() ? raw.warning.trim().slice(0, 140) : null;
  const fallbackNote =
    brightness === 'light'
      ? 'That photo is bright, so I darkened the wash to keep your messages readable.'
      : brightness === 'dark'
        ? 'That photo is dark and calm, so I kept the wash light.'
        : 'I tuned the wash so your messages stay readable on this photo.';
  const note =
    typeof raw?.note === 'string' && raw.note.trim()
      ? raw.note.trim().slice(0, 140)
      : fallbackNote;
  return { brightness, scrim, tint, warning, note };
}

class ProviderError extends Error {
  constructor(
    readonly status: number,
    readonly detail: string
  ) {
    super(`gemini returned ${status}`);
  }
}

async function readWithModel(model: string, apiKey: string, base64: string, mime: string) {
  let res: Response;
  try {
    res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [
          {
            role: 'user',
            parts: [
              { text: 'Here is the photo. Choose the wash.' },
              { inlineData: { mimeType: mime, data: base64 } },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.2,
          maxOutputTokens: 512,
          responseMimeType: 'application/json',
        },
      }),
    }
  );
  } catch (error) {
    // A timeout carries no HTTP status; report 408 so the caller retries.
    throw new ProviderError(408, String(error));
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ProviderError(res.status, detail.slice(0, 200));
  }
  const body = await res.json();
  const text =
    body?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text ?? '').join('') ?? '';
  return sanitizeRead(parseModelJson(text));
}

/** Warm-instance memo: re-picking the same photo must not burn quota. */
const cache = new Map<string, PhotoRead>();

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405);

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    return json({ ok: false, error: 'invalid-json' }, 400);
  }

  const imageUrl = allowedImageUrl(payload?.imageUrl);
  if (!imageUrl) {
    return json({ ok: false, error: 'invalid-image-url' }, 400);
  }

  const cached = cache.get(imageUrl);
  if (cached) return json({ ok: true, read: cached, cached: true });

  const apiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  if (!apiKey) return json({ ok: false, reason: 'not-configured' });

  let mime = 'image/jpeg';
  let base64 = '';
  try {
    const res = await fetch(imageUrl, { signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!res.ok) return json({ ok: false, error: 'image-fetch-failed' }, 502);
    const type = res.headers.get('content-type') ?? '';
    if (!type.startsWith('image/')) return json({ ok: false, error: 'not-an-image' }, 415);
    mime = type.split(';')[0];
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (!bytes.length || bytes.length > MAX_IMAGE_BYTES) {
      return json({ ok: false, error: 'image-too-large' }, 413);
    }
    base64 = toBase64(bytes);
  } catch (error) {
    console.error('liv-ai-photo fetch failed', String(error));
    return json({ ok: false, error: 'image-fetch-failed' }, 502);
  }

  const primary = Deno.env.get('GEMINI_VISION_MODEL');
  const models = [...new Set([primary, ...DEFAULT_MODELS].filter(Boolean))] as string[];

  let lastError: ProviderError | null = null;
  const startedAt = Date.now();
  for (const model of models) {
    // The app stops waiting after ~12s; a late answer is a wasted call.
    if (Date.now() - startedAt > PHOTO_DEADLINE_MS) break;
    try {
      const read = await readWithModel(model, apiKey, base64, mime);
      if (cache.size > 40) cache.clear();
      cache.set(imageUrl, read);
      return json({ ok: true, read, model });
    } catch (error) {
      if (error instanceof ProviderError) {
        lastError = error;
        // Overload / quota / timeout: try the next model. A bad request will not improve.
        if (error.status === 408 || error.status === 429 || error.status >= 500) continue;
        console.error('liv-ai-photo upstream rejected', error.status, error.detail);
        return json({ ok: false, reason: 'provider-error', status: error.status }, 502);
      }
      console.error('liv-ai-photo failed', String(error));
    }
  }

  if (lastError) {
    console.error('liv-ai-photo exhausted', lastError.status, lastError.detail);
  }
  return json({ ok: false, reason: 'provider-error' }, 502);
});
