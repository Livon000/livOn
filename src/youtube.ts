/**
 * YouTube karaoke catalog.
 *
 * Search runs through our own `youtube-search` edge function, which holds the
 * YouTube Data API key as a project secret. One key can only answer ~95
 * searches a day for the whole app, so the function caches repeated queries and
 * enforces a per-user cap; the numbers it reports are the real ones.
 *
 * Nothing is downloaded or extracted — the user's vocal is recorded on its own
 * and played back in sync with the official IFrame player, which is the only
 * pattern YouTube's terms allow.
 *
 * Pasting a YouTube link needs no key and no allowance (oEmbed). A key typed
 * into a development build still works as a fallback when the function is not
 * deployed yet.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from './supabase';

/** Optional built-in key for local development; the server path is primary. */
export const YOUTUBE_API_KEY = '';

/** Fallback until the server reports its own per-user cap. */
export const DAILY_SEARCH_LIMIT = 100;

const KEY_STORAGE = '@livon/youtube-api-key';
const SEARCH_URL = `${SUPABASE_URL}/functions/v1/youtube-search`;

let runtimeKey = '';
/** Searches left today, as last reported by the server. */
let searchesLeft: number | null = null;
/** The server's per-user cap, so the label never lies. */
let searchLimit = DAILY_SEARCH_LIMIT;

/** Data API keys are exactly 39 chars and start with AIza. */
export const isValidYoutubeKey = (key: string) => /^AIza[0-9A-Za-z_-]{35}$/.test(key.trim());

/** Uses a key entered in a development build, falling back to the compiled-in one. */
export const getYoutubeKey = () => {
  const key = runtimeKey.trim() || YOUTUBE_API_KEY.trim();
  return isValidYoutubeKey(key) ? key : '';
};

export const setYoutubeKey = (key: string) => {
  runtimeKey = key.trim();
};

export type YoutubeVideo = {
  videoId: string;
  title: string;
  channel: string;
  thumbnail: string;
  durationMs: number;
};

export type YoutubeSearchPage = {
  videos: YoutubeVideo[];
  nextPageToken: string | null;
  /** Searches left today for this user, or null when it cannot be known. */
  remaining: number | null;
  /** This user's daily cap, as reported by the server. */
  limit: number | null;
  /** Searches left today for the whole app. */
  globalRemaining: number | null;
};

/**
 * Why a search failed, in terms the UI can act on:
 *  - `not_configured`  the server has no working key
 *  - `service_quota`   the app-wide daily budget is spent
 *  - `limit_reached`   this user's daily searches are spent
 *  - `network`         the request never reached us
 */
export type YoutubeErrorCode =
  | 'not_configured'
  | 'service_quota'
  | 'limit_reached'
  | 'unauthenticated'
  | 'bad_request'
  | 'upstream'
  | 'network'
  | 'timeout';

export class YoutubeSearchError extends Error {
  code: YoutubeErrorCode;

  constructor(code: YoutubeErrorCode, message: string) {
    super(message);
    this.name = 'YoutubeSearchError';
    this.code = code;
  }
}

export const isYoutubeSearchError = (e: unknown): e is YoutubeSearchError =>
  e instanceof YoutubeSearchError;

const API = 'https://www.googleapis.com/youtube/v3';

export const hasYoutubeKey = () => getYoutubeKey().length > 0;

/** Searches left today for the signed-in user; null until the server says. */
export const getYoutubeSearchesLeft = () => searchesLeft;

/** The per-user daily cap, once the server has reported it. */
export const getYoutubeSearchLimit = () => searchLimit;

/** Loads a development key saved on this device, if any. */
export async function loadYoutubeKey(): Promise<string> {
  try {
    const saved = await AsyncStorage.getItem(KEY_STORAGE);
    if (saved && isValidYoutubeKey(saved)) setYoutubeKey(saved);
    else if (saved) await AsyncStorage.removeItem(KEY_STORAGE);
    return getYoutubeKey();
  } catch {
    return getYoutubeKey();
  }
}

/** Persists a pasted development key locally. */
export async function saveYoutubeKey(key: string): Promise<void> {
  if (!isValidYoutubeKey(key)) throw new Error('Invalid YouTube API key');
  setYoutubeKey(key);
  await AsyncStorage.setItem(KEY_STORAGE, key.trim());
}

export async function clearYoutubeKey(): Promise<void> {
  runtimeKey = '';
  await AsyncStorage.removeItem(KEY_STORAGE);
}

/** Accepts a watch URL, youtu.be link, shorts/embed URL or a bare 11-char id. */
export function parseYoutubeId(input: string): string | null {
  const text = input.trim();
  if (!text) return null;
  if (/^[A-Za-z0-9_-]{11}$/.test(text)) return text;
  const patterns = [
    /(?:youtube\.com|youtube-nocookie\.com)\/watch\?[^#]*\bv=([A-Za-z0-9_-]{11})/i,
    /youtu\.be\/([A-Za-z0-9_-]{11})/i,
    /(?:youtube\.com|youtube-nocookie\.com)\/(?:embed|shorts|live)\/([A-Za-z0-9_-]{11})/i,
  ];
  for (const re of patterns) {
    const hit = re.exec(text);
    if (hit) return hit[1];
  }
  return null;
}

const watchUrl = (id: string) => `https://www.youtube.com/watch?v=${id}`;

/** YouTube escapes titles (`&amp;`, `&quot;`, numeric refs) in API responses. */
const NAMED_ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

export function decodeYoutubeEntities(text: string): string {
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

/** The server could not answer at all (not deployed, offline). */
class ServerUnavailable extends Error {}

/** User-facing copy for each failure mode, so the picker never has to guess. */
const copyFor = (code: YoutubeErrorCode, fallback: string | null, limit: number) => {
  switch (code) {
    case 'not_configured':
      return 'YouTube search is unavailable right now. Paste a YouTube link instead — that always works.';
    case 'service_quota':
      return 'YouTube search is at capacity for today. Paste a YouTube link instead — that always works.';
    case 'limit_reached':
      return `You have used all ${limit} searches for today. Paste a link, or try again after midnight UTC.`;
    case 'unauthenticated':
      return 'Sign in to search YouTube.';
    case 'timeout':
      return 'YouTube search timed out. Check your connection and try again.';
    case 'network':
      return 'Could not reach the search server. Check your connection.';
    default:
      return fallback ?? 'Could not search YouTube. Try again.';
  }
};

const statusCode = (body: any, status: number): YoutubeErrorCode => {
  switch (body?.error) {
    case 'not_configured':
      return 'not_configured';
    case 'service_quota':
      return 'service_quota';
    case 'limit_reached':
      return 'limit_reached';
    case 'unauthenticated':
      return 'unauthenticated';
    default:
      if (status === 404) return 'not_configured';
      if (status >= 500) return 'upstream';
      return 'bad_request';
  }
};

/**
 * Spends one search on our function. The function holds the API key, so the app
 * never ships one and every user gets search out of the box.
 */
async function searchOnServer(q: string): Promise<YoutubeSearchPage> {
  const { data: sessionData } = await supabase.auth.getSession();
  const token = sessionData.session?.access_token;
  if (!token) throw new YoutubeSearchError('unauthenticated', copyFor('unauthenticated', null, searchLimit));

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(SEARCH_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        apikey: SUPABASE_ANON_KEY,
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({ query: q }),
      signal: controller.signal,
    });
    const body: any = await res.json().catch(() => null);

    if (!res.ok) {
      const code = statusCode(body, res.status);
      if (body?.error === 'limit_reached') searchesLeft = 0;
      const message =
        typeof body?.message === 'string' ? body.message : copyFor(code, null, searchLimit);
      // A 5xx with no known cause might still be answered by a development key.
      if (code === 'upstream' && (res.status >= 500 || res.status === 404)) {
        throw new ServerUnavailable(message);
      }
      throw new YoutubeSearchError(code, copyFor(code, message, searchLimit));
    }
    if (!Array.isArray(body?.videos)) throw new ServerUnavailable('Unexpected response from the search server.');

    if (typeof body?.limit === 'number' && body.limit > 0) searchLimit = body.limit;
    const reported = typeof body?.remaining === 'number' ? body.remaining : null;
    const globalLeft = typeof body?.globalRemaining === 'number' ? body.globalRemaining : null;
    // The app-wide YouTube budget can run out before one user's own cap does,
    // so show whichever limit will actually stop the next search.
    searchesLeft =
      reported === null ? globalLeft : globalLeft === null ? reported : Math.min(reported, globalLeft);
    return {
      videos: body.videos as YoutubeVideo[],
      nextPageToken: null,
      remaining: searchesLeft,
      limit: searchLimit,
      globalRemaining: globalLeft,
    };
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      throw new YoutubeSearchError('timeout', copyFor('timeout', null, searchLimit));
    }
    if (e instanceof YoutubeSearchError || e instanceof ServerUnavailable) throw e;
    if (e instanceof Error && e.message) {
      throw new YoutubeSearchError('network', copyFor('network', e.message, searchLimit));
    }
    throw new ServerUnavailable('Could not reach the search server.');
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Development fallback: searches directly with a key from this build/device.
 * Never used for end users, who have no key — they go through the function.
 */
async function searchWithKey(q: string): Promise<YoutubeSearchPage> {
  const params = new URLSearchParams({
    part: 'snippet',
    type: 'video',
    videoEmbeddable: 'true',
    maxResults: '25',
    q,
    key: getYoutubeKey(),
  });

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${API}/search?${params}`, { signal: controller.signal });
    if (!res.ok) {
      let code: YoutubeErrorCode = 'upstream';
      try {
        const error: any = await res.json();
        const reason = error?.error?.errors?.[0]?.reason;
        if (reason === 'quotaExceeded') code = 'service_quota';
        else if (reason === 'keyInvalid' || res.status === 400) code = 'not_configured';
      } catch {
        // keep the generic reason
      }
      throw new YoutubeSearchError(code, copyFor(code, null, searchLimit));
    }
    const json: any = await res.json();
    const videos: YoutubeVideo[] = (json?.items ?? [])
      .filter((item: any) => item?.id?.videoId)
      .map((item: any) => ({
        videoId: String(item.id.videoId),
        title: decodeYoutubeEntities(String(item.snippet?.title ?? 'YouTube video')),
        channel: decodeYoutubeEntities(String(item.snippet?.channelTitle ?? 'YouTube')),
        thumbnail:
          item.snippet?.thumbnails?.medium?.url ??
          item.snippet?.thumbnails?.default?.url ??
          `https://i.ytimg.com/vi/${item.id.videoId}/mqdefault.jpg`,
        durationMs: 0,
      }));

    return {
      videos: await fillDurations(videos),
      nextPageToken: null,
      remaining: null,
      limit: searchLimit,
      globalRemaining: null,
    };
  } catch (e: any) {
    if (e?.name === 'AbortError') {
      throw new YoutubeSearchError('timeout', copyFor('timeout', null, searchLimit));
    }
    if (e instanceof YoutubeSearchError) throw e;
    throw new YoutubeSearchError('network', copyFor('network', null, searchLimit));
  } finally {
    clearTimeout(timer);
  }
}

async function fillDurations(videos: YoutubeVideo[]): Promise<YoutubeVideo[]> {
  if (videos.length === 0) return videos;
  const ids = videos.map(v => v.videoId).join(',');
  try {
    const res = await fetch(
      `${API}/videos?part=contentDetails&id=${encodeURIComponent(ids)}&key=${encodeURIComponent(
        getYoutubeKey()
      )}`
    );
    if (!res.ok) return videos;
    const json: any = await res.json();
    const byId = new Map<string, number>();
    for (const item of json?.items ?? []) {
      byId.set(String(item.id), durationMs(item.contentDetails?.duration));
    }
    return videos.map(v => ({ ...v, durationMs: byId.get(v.videoId) ?? v.durationMs }));
  } catch {
    return videos;
  }
}

/**
 * Searches embeddable videos. `query` is used verbatim — the picker already
 * appends "karaoke"/"lyrics" so users can also search plain songs. Throws a
 * `YoutubeSearchError` with a code and a user-facing message.
 */
export async function searchYoutube(query: string): Promise<YoutubeSearchPage> {
  const q = query.trim().replace(/\s+/g, ' ');
  if (!q) {
    return {
      videos: [],
      nextPageToken: null,
      remaining: searchesLeft,
      limit: searchLimit,
      globalRemaining: null,
    };
  }

  try {
    return await searchOnServer(q);
  } catch (e: any) {
    // A missing key or a function that is not deployed yet can still be
    // answered by a key entered in a development build.
    const recoverable = e instanceof ServerUnavailable || e?.code === 'not_configured' || e?.code === 'upstream';
    if (recoverable && hasYoutubeKey()) return searchWithKey(q);
    if (e instanceof YoutubeSearchError) throw e;
    throw new YoutubeSearchError(
      'network',
      copyFor('network', e?.message ?? 'Could not reach the search server.', searchLimit)
    );
  }
}

/**
 * Title and channel for a pasted link, without an API key (oEmbed).
 * Falls back to a generic title when the video is private or embedding is off.
 */
export async function fetchYoutubeMeta(videoId: string): Promise<YoutubeVideo> {
  const fallback: YoutubeVideo = {
    videoId,
    title: 'YouTube karaoke',
    channel: 'YouTube',
    thumbnail: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
    durationMs: 0,
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(
      `https://www.youtube.com/oembed?url=${encodeURIComponent(watchUrl(videoId))}&format=json`,
      { signal: controller.signal }
    );
    if (!res.ok) return fallback;
    const json: any = await res.json();
    return {
      videoId,
      title: typeof json?.title === 'string' ? json.title : fallback.title,
      channel: typeof json?.author_name === 'string' ? json.author_name : fallback.channel,
      thumbnail: typeof json?.thumbnail_url === 'string' ? json.thumbnail_url : fallback.thumbnail,
      durationMs: 0,
    };
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export const youtubeWatchUrl = watchUrl;
