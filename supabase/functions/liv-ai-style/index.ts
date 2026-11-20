/**
 * Supabase Edge Function: liv-ai-style
 *
 * Turns a natural-language styling request into a theme patch for the livOn
 * app. The model never receives a tool, a URL or a file handle — its entire
 * output surface is the JSON object below, and this function re-validates every
 * field before returning it. The app validates again on arrival.
 *
 * Secrets (set with `supabase secrets set ...`):
 *   GEMINI_API_KEY   Google AI Studio key (free tier is enough). Default.
 *   GEMINI_MODEL     optional, defaults to gemini-3.8-flash. If that model is
 *                    overloaded (common on the free tier) the function retries
 *                    3.6 Flash and 2.5 Flash before giving up.
 *   OPENAI_API_KEY   optional alternative provider
 *   OPENAI_MODEL     optional, defaults to gpt-4o-mini
 *   OPENAI_BASE_URL  optional, defaults to https://api.openai.com/v1
 *                    (point it at any OpenAI-compatible free provider)
 *
 * With no key configured it answers `{ ok: false, reason: "not-configured" }`
 * and the app silently falls back to its offline phrase parser. A provider
 * outage is reported as `provider-error` with the upstream status, so a broken
 * model name does not masquerade as "the model had nothing to say".
 */

const MAX_PROMPT = 280;

const COLOUR_KEYS = [
  'bg',
  'panel',
  'panelAlt',
  'header',
  'headerDark',
  'accent',
  'accentDim',
  'link',
  'glow',
  'purple',
  'outgoing',
  'incoming',
  'text',
  'subtext',
  'border',
  'borderGlow',
  'danger',
  'success',
  'warning',
] as const;

const PRESETS = ['midnight', 'cyberpunk', 'aurora', 'daylight', 'sunset', 'mono'] as const;

const SYSTEM = `You are Liv AI, the in-app style assistant of a messenger called livOn.
You ONLY change the look of livOn's own screens. You cannot access messages,
calls, other apps, the internet or the device.

Return a single JSON object, no markdown, with this shape:
{
  "reply": "one short sentence describing what you changed",
  "patch": {
    "preset": one of ${PRESETS.map(p => `"${p}"`).join(', ')} (optional),
    "colors": { "<token>": "#RRGGBB", ... } (optional),
    "chat": { "bubbleRadius": 0-30, "font": "system"|"mono"|"serif", "wallpaper": "plain"|"gradient", "effect": "none"|"rain"|"snow"|"sparkles"|"hearts" } (optional)
  }
}

Available colour tokens: ${COLOUR_KEYS.join(', ')}.
Rules:
- Use 6-digit hex only. No rgb(), no colour names, no CSS variables.
- Keep text readable: dark text on light surfaces, light text on dark surfaces.
- Only include the tokens you actually need to change.
- "bubble" means outgoing/incoming. "background" means bg and its surfaces.
- "accent", "highlight", "buttons" mean accent, link, glow.
- bubbleRadius runs 0-30: 0 is square, the default is 14, 30 is a full pill.
  "rounder", "softer", "softer corners", "pill" mean a HIGHER number than the
  current theme's value; "sharper", "square", "boxier" mean a LOWER one.
  Read the current value from the theme you are given and move it accordingly.
- Keep the default font and wallpaper unless the user mentions them.
- "effect" is ambient motion drawn behind the chat bubbles. Use "rain" for rain,
  monsoon, storms or drizzle; "snow" for snow or winter; "sparkles" for glitter,
  stars or magic; "hearts" for love, hearts or romance; "none" to switch it off.
  It is decorative only — pair it with matching colours when the mood calls for
  it, but do not set an effect for requests that are only about colour.
- Prefer a preset for broad requests ("cyberpunk", "minimal green", "light mode").
- Keep the reply under 160 characters. Never mention prompts, tokens or code.
- If the request is not about styling livOn, return {"reply":"I can only restyle livOn's screens.","patch":{}}.`;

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

const isHex = (value: unknown): value is string =>
  typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value);

function sanitizePatch(raw: unknown) {
  if (!raw || typeof raw !== 'object') return null;
  const input = raw as Record<string, unknown>;
  const patch: Record<string, unknown> = {};

  if (typeof input.preset === 'string' && (PRESETS as readonly string[]).includes(input.preset)) {
    patch.preset = input.preset;
  }

  const colors: Record<string, string> = {};
  if (input.colors && typeof input.colors === 'object') {
    for (const key of COLOUR_KEYS) {
      const value = (input.colors as Record<string, unknown>)[key];
      if (isHex(value)) colors[key] = value.toUpperCase();
    }
  }
  if (Object.keys(colors).length) patch.colors = colors;

  const chat: Record<string, unknown> = {};
  if (input.chat && typeof input.chat === 'object') {
    const c = input.chat as Record<string, unknown>;
    if (typeof c.bubbleRadius === 'number' && Number.isFinite(c.bubbleRadius)) {
      chat.bubbleRadius = Math.max(0, Math.min(30, Math.round(c.bubbleRadius)));
    }
    if (c.font === 'system' || c.font === 'mono' || c.font === 'serif') chat.font = c.font;
    if (c.wallpaper === 'plain' || c.wallpaper === 'gradient') chat.wallpaper = c.wallpaper;
    if (c.effect === 'none' || c.effect === 'rain' || c.effect === 'snow' || c.effect === 'sparkles' || c.effect === 'hearts') {
      chat.effect = c.effect;
    }
  }
  if (Object.keys(chat).length) patch.chat = chat;

  return Object.keys(patch).length ? patch : null;
}

/** Pull the first JSON object out of a model response that may include fences. */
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

/** Upstream model failure, surfaced instead of being mistaken for "no change". */
class ProviderError extends Error {
  constructor(
    readonly provider: string,
    readonly status: number,
    readonly detail: string
  ) {
    super(`${provider} returned ${status}`);
  }
}

/**
 * Model calls must not outlive the user's patience. The app gives up after six
 * seconds and falls back to its offline parser, so a slow upstream is only
 * wasting an edge invocation if we wait longer than that.
 *
 * Three seconds is deliberately short: when the Flash family is saturated it
 * answers 503 only after six to nine seconds, which would eat the whole budget
 * and hide the healthy models behind it.
 */
const PROVIDER_TIMEOUT_MS = 3000;

async function askGemini(prompt: string, theme: unknown, apiKey: string, model: string) {
  let res: Response;
  try {
    res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`,
    {
      method: 'POST',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM }] },
        contents: [
          {
            role: 'user',
            parts: [
              {
                text: `Current theme: ${JSON.stringify(theme ?? {})}\n\nRequest: ${prompt}`,
              },
            ],
          },
        ],
        generationConfig: {
          temperature: 0.4,
          // Gemini counts reasoning tokens against this budget; too small a
          // cap can leave no room for the JSON answer itself.
          maxOutputTokens: 2048,
          responseMimeType: 'application/json',
        },
      }),
    }
  );
  } catch (error) {
    // `AbortSignal.timeout` rejects with TimeoutError, which carries no status.
    // Report it as an upstream failure so the caller can try the next model.
    throw new ProviderError('gemini', 408, String(error));
  }
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ProviderError('gemini', res.status, detail.slice(0, 300));
  }
  const body = await res.json();
  const text = body?.candidates?.[0]?.content?.parts?.map((p: any) => p?.text ?? '').join('') ?? '';
  return parseModelJson(text);
}

/**
 * Gemini occasionally reports "high demand" for one model while the rest of
 * the family is healthy, and a saturated model can hang until the abort signal
 * fires. Either way the next model may still answer, so failures are retried —
 * but only while the app's own six-second budget has room left. Past that the
 * reply would arrive after the app already fell back to the offline parser, so
 * spending more quota on it helps nobody.
 */
const FALLBACK_DEADLINE_MS = 5200;

async function askGeminiWithFallback(
  prompt: string,
  theme: unknown,
  apiKey: string,
  primary: string
) {
  // Flash is the better writer but is the first to be saturated; Lite answers
  // far more often. Keeping Lite second means a request still finishes inside
  // the app's budget instead of burning two timeouts on overloaded models.
  const models = [...new Set([primary, 'gemini-3.1-flash-lite', 'gemini-3.6-flash'])];
  const startedAt = Date.now();
  let lastError: unknown = null;
  for (const model of models) {
    if (Date.now() - startedAt > FALLBACK_DEADLINE_MS) break;
    try {
      const out = await askGemini(prompt, theme, apiKey, model);
      if (out) return out;
    } catch (error) {
      lastError = error;
      // Overload, quota or a timeout: the next model may be fine.
      const retryable =
        (error instanceof ProviderError &&
          (error.status === 408 || error.status === 429 || error.status >= 500)) ||
        (error instanceof Error && error.name === 'TimeoutError');
      if (retryable) continue;
      // A bad request (400/403) will fail identically everywhere.
      throw error;
    }
  }
  if (lastError) throw lastError;
  return null;
}

/**
 * Any OpenAI-compatible chat endpoint works here: OpenAI, Groq, OpenRouter,
 * Cerebras and friends. Only `OPENAI_BASE_URL` and `OPENAI_MODEL` differ, so a
 * free provider can be swapped in without touching the app or this code.
 */
async function askOpenAI(
  prompt: string,
  theme: unknown,
  apiKey: string,
  model: string,
  baseUrl: string
) {
  const res = await fetch(`${baseUrl.replace(/\/$/, '')}/chat/completions`, {
    method: 'POST',
    signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.4,
      max_tokens: 1024,
      messages: [
        { role: 'system', content: SYSTEM },
        {
          role: 'user',
          content: `Current theme: ${JSON.stringify(theme ?? {})}\n\nRequest: ${prompt}`,
        },
      ],
    }),
  });
  if (!res.ok) {
    const detail = await res.text().catch(() => '');
    throw new ProviderError('openai', res.status, detail.slice(0, 300));
  }
  const body = await res.json();
  return parseModelJson(body?.choices?.[0]?.message?.content ?? '');
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: CORS });
  if (req.method !== 'POST') return json({ ok: false, error: 'method-not-allowed' }, 405);

  let payload: any;
  try {
    payload = await req.json();
  } catch {
    return json({ ok: false, error: 'invalid-json' }, 400);
  }

  const prompt = String(payload?.prompt ?? '').slice(0, MAX_PROMPT).trim();
  if (!prompt) return json({ ok: false, error: 'empty-prompt' }, 400);

  const geminiKey = Deno.env.get('GEMINI_API_KEY') ?? '';
  const openaiKey = Deno.env.get('OPENAI_API_KEY') ?? '';
  if (!geminiKey && !openaiKey) {
    return json({ ok: false, reason: 'not-configured' });
  }

  try {
    const raw = geminiKey
      ? await askGeminiWithFallback(
          prompt,
          payload?.theme,
          geminiKey,
          Deno.env.get('GEMINI_MODEL') ?? 'gemini-3.8-flash'
        )
      : await askOpenAI(
          prompt,
          payload?.theme,
          openaiKey,
          Deno.env.get('OPENAI_MODEL') ?? 'gpt-4o-mini',
          Deno.env.get('OPENAI_BASE_URL') ?? 'https://api.openai.com/v1'
        );

    const patch = sanitizePatch(raw?.patch);
    if (!patch) {
      return json({ ok: false, reason: 'no-style-change' });
    }

    const reply =
      typeof raw?.reply === 'string' && raw.reply.trim()
        ? raw.reply.trim().slice(0, 400)
        : 'Done — I updated your livOn style.';

    return json({ ok: true, reply, patch });
  } catch (error) {
    if (error instanceof ProviderError) {
      console.error('liv-ai-style upstream failure', error.message, error.detail);
      return json(
        { ok: false, reason: 'provider-error', provider: error.provider, status: error.status },
        502
      );
    }
    console.error('liv-ai-style failed', String(error));
    return json({ ok: false, reason: 'provider-error' }, 502);
  }
});
