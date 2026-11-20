/**
 * Supabase Edge Function: youtube-search
 *
 * Karaoke search for every signed-in user of the app. The YouTube Data API key
 * lives here as a project secret, never in the APK, so users do not need a key
 * of their own — and nobody can extract yours from the app.
 *
 * A single Google key is small: 10,000 units a day, and one `search.list` costs
 * 100. That is ~95 searches a day for the whole app. Three things keep it
 * usable:
 *
 *   1. A cache (`public.youtube_search_cache`): an identical search inside the
 *      TTL is answered from Postgres and spends nothing.
 *   2. A per-user cap (`YOUTUBE_USER_DAILY_LIMIT`, default 100) so one person
 *      cannot drain the day for everybody.
 *   3. An app-wide budget (`YOUTUBE_DAILY_LIMIT`, default 95), which is the
 *      number Google actually enforces.
 *
 * consume_youtube_search() (see `supabase/youtube_search_quota.sql`) spends
 * from both counters atomically; the day rolls over at 00:00 UTC.
 *
 * Secrets (set once with `supabase secrets set ...`):
 *   YOUTUBE_API_KEY            YouTube Data API v3 key (required for search)
 *   YOUTUBE_USER_DAILY_LIMIT   optional, per-user searches per day, default 100
 *   YOUTUBE_DAILY_LIMIT        optional, app-wide searches per day, default 95
 *
 * Request:  POST { query: string }
 *           Authorization: Bearer <user access token>
 * Response: { videos, remaining, limit, globalRemaining, resetsAt, cached }
 * Errors:   401 unauthenticated, 429 limit_reached, 503 not_configured,
 *           503 service_quota, 502 upstream
 */

const SUPABASE_URL = Deno.env.get('SUPABASE_URL') ?? '';
const SUPABASE_ANON_KEY = Deno.env.get('SUPABASE_ANON_KEY') ?? '';
const SERVICE_ROLE_KEY = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY') ?? '';
const YOUTUBE_API_KEY = (Deno.env.get('YOUTUBE_API_KEY') ?? '').trim();

const numberFromEnv = (name: string, fallback: number) => {
  const value = Number(Deno.env.get(name) ?? '');
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
};

/** Fair share for one person: keeps a single user from draining the day. */
const USER_DAILY_LIMIT = numberFromEnv('YOUTUBE_USER_DAILY_LIMIT', 100);
/** App-wide ceiling. One `search.list` is 100 units, so stay under 100 calls. */
const GLOBAL_DAILY_LIMIT = numberFromEnv('YOUTUBE_DAILY_LIMIT', 95);
/** How long a result page stays free for everyone. */
const CACHE_TTL_MS = 7 * 24 * 60 * 60 * 1000;
/** One page is enough: every extra page is another 100 units. */
const MAX_RESULTS = 30;

const API = 'https://www.googleapis.com/youtube/v3';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': '*',
  'Access-Control-Allow-Methods': 'POST,OPTIONS',
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...cors },
  });

/** YouTube escapes titles (`&amp;`, `&quot;`, numeric refs) in API responses. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#\d+|[a-zA-Z]+);/g, (whole, body: string) => {
    if (body.startsWith('#')) {
      const code =
        body[1] === 'x' || body[1] === 'X'
          ? parseInt(body.slice(2), 16)
          : parseInt(body.slice(1), 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole;
    }
    return NAMED_ENTITIES[body] ?? whole;
  });
}

/** ISO-8601 duration (`PT4M13S`) → milliseconds. */
function durationMs(iso?: string): number {
  if (!iso) return 0;
  const m = /^PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(iso);
  if (!m) return 0;
  const [, h, min, s] = m;
  return ((Number(h) || 0) * 3600 + (Number(min) || 0) * 60 + (Number(s) || 0)) * 1000;
}

/** Cache keys ignore case, accents and stray whitespace. */
const cacheKey = (query: string) =>
  query.normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();

/** Resolves the calling user from their access token; null when signed out. */
async function callerId(authHeader: string): Promise<string | null> {
  if (!authHeader.toLowerCase().startsWith('bearer ')) return null;
  const token = authHeader.slice(7).trim();
  if (!token) return null;
  const res = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { Authorization: `Bearer ${token}`, apikey: SUPABASE_ANON_KEY },
  });
  if (!res.ok) return null;
  const user = await res.json().catch(() => null);
  return typeof user?.id === 'string' ? user.id : null;
}

const serviceHeaders = () => ({
  'Content-Type': 'application/json',
  apikey: SERVICE_ROLE_KEY,
  Authorization: `Bearer ${SERVICE_ROLE_KEY}`,
});

/** A cached page for this query, or null. Never throws. */
async function cacheGet(query: string): Promise<any | null> {
  if (!SERVICE_ROLE_KEY) return null;
  try {
    const url =
      `${SUPABASE_URL}/rest/v1/youtube_search_cache` +
      `?cache_key=eq.${encodeURIComponent(cacheKey(query))}` +
      `&expires_at=gt.${encodeURIComponent(new Date().toISOString())}` +
      `&select=payload&limit=1`;
    const res = await fetch(url, { headers: serviceHeaders() });
    if (!res.ok) return null;
    const rows = await res.json().catch(() => null);
    return Array.isArray(rows) && rows[0]?.payload ? rows[0].payload : null;
  } catch (e) {
    console.error('youtube-search: cache read failed', e);
    return null;
  }
}

/** Stores a page for the next caller. Never throws. */
async function cachePut(query: string, payload: unknown): Promise<void> {
  if (!SERVICE_ROLE_KEY) return;
  try {
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/youtube_search_cache?on_conflict=cache_key`,
      {
        method: 'POST',
        headers: {
          ...serviceHeaders(),
          Prefer: 'resolution=merge-duplicates,return=minimal',
        },
        body: JSON.stringify({
          cache_key: cacheKey(query),
          payload,
          created_at: new Date().toISOString(),
          expires_at: new Date(Date.now() + CACHE_TTL_MS).toISOString(),
        }),
      }
    );
    if (!res.ok) console.error('youtube-search: cache write HTTP', res.status);
  } catch (e) {
    console.error('youtube-search: cache write failed', e);
  }
}

type Allowance = {
  allowed: boolean;
  used: number;
  remaining: number;
  globalRemaining: number;
  resetsAt: string | null;
};

const mapAllowance = (body: any): Allowance | null => {
  const row = Array.isArray(body) ? body[0] : body;
  if (!row || typeof row.allowed !== 'boolean') return null;
  return {
    allowed: row.allowed,
    used: Number(row.used) || 0,
    remaining: Number(row.remaining) || 0,
    globalRemaining: Number(row.global_remaining) || 0,
    resetsAt: row.resets_at ?? null,
  };
};

/** Spends one search from today's allowances. */
async function spendSearch(token: string): Promise<Allowance> {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/consume_youtube_search`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${token}`,
    },
    body: JSON.stringify({ p_limit: USER_DAILY_LIMIT, p_global_limit: GLOBAL_DAILY_LIMIT }),
  });
  if (!res.ok) throw new Error(`quota check HTTP ${res.status}`);
  const allowance = mapAllowance(await res.json().catch(() => null));
  if (!allowance) throw new Error('quota check returned no row');
  return allowance;
}

/** Reads the allowances without spending one (cache hits). */
async function readAllowance(token: string): Promise<Allowance | null> {
  try {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/rpc/youtube_search_allowance`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ p_limit: USER_DAILY_LIMIT, p_global_limit: GLOBAL_DAILY_LIMIT }),
    });
    if (!res.ok) return null;
    const body = await res.json().catch(() => null);
    const first = Array.isArray(body) ? body[0] : body;
    if (!first || typeof first.remaining !== 'number') return null;
    return {
      allowed: true,
      used: Number(first.used) || 0,
      remaining: Number(first.remaining) || 0,
      globalRemaining: Number(first.global_remaining) || 0,
      resetsAt: first.resets_at ?? null,
    };
  } catch {
    return null;
  }
}

/** Durations are not in a search response; one extra call fills them in. */
async function fillDurations(videos: any[]): Promise<any[]> {
  if (videos.length === 0) return videos;
  const ids = videos.map(v => v.videoId).join(',');
  try {
    const res = await fetch(
      `${API}/videos?part=contentDetails&id=${encodeURIComponent(ids)}&key=${encodeURIComponent(
        YOUTUBE_API_KEY
      )}`
    );
    if (!res.ok) return videos;
    const body: any = await res.json();
    const byId = new Map<string, number>();
    for (const item of body?.items ?? []) {
      byId.set(String(item.id), durationMs(item.contentDetails?.duration));
    }
    return videos.map(v => ({ ...v, durationMs: byId.get(v.videoId) ?? v.durationMs }));
  } catch {
    return videos;
  }
}

Deno.serve(async req => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405);

  // Fail before spending anything if the project has no key yet.
  if (!YOUTUBE_API_KEY) {
    console.error('youtube-search: YOUTUBE_API_KEY secret is not set');
    return json(
      {
        error: 'not_configured',
        message: 'YouTube search is not set up on the server yet.',
      },
      503
    );
  }

  const authHeader = req.headers.get('Authorization') ?? '';
  let userId: string | null = null;
  try {
    userId = await callerId(authHeader);
  } catch (e) {
    console.error('youtube-search: auth check failed', e);
  }
  if (!userId) {
    return json({ error: 'unauthenticated', message: 'Sign in to search YouTube.' }, 401);
  }
  const token = authHeader.slice(7).trim();

  let query = '';
  try {
    const body: any = await req.json();
    query = typeof body?.query === 'string' ? body.query.trim() : '';
  } catch {
    return json({ error: 'bad_request', message: 'Send { query }.' }, 400);
  }
  if (query.length < 2) return json({ error: 'bad_request', message: 'Query too short.' }, 400);

  // A repeat of a recent search costs nothing and needs no allowance.
  const cached = await cacheGet(query);
  if (cached) {
    const allowance = await readAllowance(token);
    return json({
      videos: cached.videos ?? [],
      nextPageToken: null,
      remaining: allowance?.remaining ?? null,
      limit: USER_DAILY_LIMIT,
      globalRemaining: allowance?.globalRemaining ?? null,
      resetsAt: allowance?.resetsAt ?? null,
      cached: true,
    });
  }

  let allowance: Allowance;
  try {
    allowance = await spendSearch(token);
  } catch (e) {
    console.error('youtube-search: quota check failed', e);
    return json(
      { error: 'quota_unavailable', message: 'Could not check your search allowance. Try again.' },
      500
    );
  }

  if (!allowance.allowed) {
    const userCapped = allowance.remaining === 0 && allowance.globalRemaining > 0;
    return json(
      {
        error: userCapped ? 'limit_reached' : 'service_quota',
        message: userCapped
          ? `You have used all ${USER_DAILY_LIMIT} searches for today. It resets at midnight UTC.`
          : 'YouTube search is at capacity for today. Paste a video link instead — that always works.',
        remaining: allowance.remaining,
        limit: USER_DAILY_LIMIT,
        globalRemaining: allowance.globalRemaining,
        resetsAt: allowance.resetsAt,
      },
      429
    );
  }

  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: String(MAX_RESULTS),
    q: query,
    key: YOUTUBE_API_KEY,
  });

  try {
    const res = await fetch(`${API}/search?${params}`);
    if (!res.ok) {
      const body: any = await res.json().catch(() => null);
      const reason = body?.error?.errors?.[0]?.reason;
      console.error('youtube-search: upstream', res.status, reason);
      if (reason === 'quotaExceeded') {
        return json(
          {
            error: 'service_quota',
            message:
              'YouTube search is at capacity for today. Paste a video link instead — that always works.',
            remaining: allowance.remaining,
            limit: USER_DAILY_LIMIT,
            globalRemaining: 0,
          },
          503
        );
      }
      if (reason === 'keyInvalid' || reason === 'accessNotConfigured' || reason === 'forbidden') {
        return json(
          { error: 'not_configured', message: 'YouTube search is not set up correctly.' },
          503
        );
      }
      return json({ error: 'upstream', message: 'Could not search YouTube. Try again.' }, 502);
    }

    const body: any = await res.json();
    const videos = (body?.items ?? [])
      .filter((item: any) => item?.id?.videoId)
      .map((item: any) => ({
        videoId: String(item.id.videoId),
        title: decodeEntities(String(item.snippet?.title ?? 'YouTube video')),
        channel: decodeEntities(String(item.snippet?.channelTitle ?? 'YouTube')),
        thumbnail:
          item.snippet?.thumbnails?.medium?.url ??
          item.snippet?.thumbnails?.default?.url ??
          `https://i.ytimg.com/vi/${item.id.videoId}/mqdefault.jpg`,
        durationMs: 0,
      }));

    const withDurations = await fillDurations(videos);
    const payload = { videos: withDurations };
    await cachePut(query, payload);

    return json({
      videos: withDurations,
      nextPageToken: null,
      remaining: allowance.remaining,
      limit: USER_DAILY_LIMIT,
      globalRemaining: allowance.globalRemaining,
      resetsAt: allowance.resetsAt,
      cached: false,
    });
  } catch (e) {
    console.error('youtube-search: request failed', e);
    return json({ error: 'upstream', message: 'Could not reach YouTube. Try again.' }, 502);
  }
});
