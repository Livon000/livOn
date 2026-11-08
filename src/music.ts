/**
 * Music catalog for the media composer — provider-agnostic, two free tiers.
 *
 * Every provider only needs to return: a title, an artist, artwork, a
 * duration and an https URL that a MediaPlayer can stream.
 *
 *   Audius  — the largest open music catalog (1.3M+ full tracks), no key.
 *             Trending (optionally by genre) + deep search, paged via offset.
 *   Archive — archive.org's public library (public domain / Creative
 *             Commons film music, classics, regional catalog). Items are
 *             multi-file albums, so the per-track mp3 is resolved lazily.
 *
 * Why not the exact Instagram catalog: those songs come from the majors
 * (UMG/SME/WMG…) and require paid licensing. For that, feed a provider like
 * Feed.fm ("Feed Clips") into `searchTracks` — same metadata shape plus a
 * short-lived stream URL per clip; nothing in the UI or messages table
 * changes because `music_url` stores a direct stream link.
 */

const API = 'https://api.audius.co';
const APP_NAME = 'livOn';
const ARCHIVE = 'https://archive.org';

export type MusicSource = 'audius' | 'archive';

export type MusicTrack = {
  id: string;
  title: string;
  artist: string;
  durationMs: number;
  artUrl: string;
  /** Direct mp3 stream, safe to hand to the native viewer. */
  url: string | null;
  source: MusicSource;
};

/** Page size for one fetch — one full screen of the picker list. */
export const MUSIC_PAGE_SIZE = 50;

/** Chip labels shown across the Audius tab; empty genre = all genres. */
export const MUSIC_GENRE_CHIPS: { label: string; genre: string | null }[] = [
  { label: 'ALL', genre: null },
  { label: 'POP', genre: 'Pop' },
  { label: 'HIP-HOP', genre: 'Hip-Hop/Rap' },
  { label: 'ELECTRONIC', genre: 'Electronic' },
  { label: 'R&B', genre: 'R&B/Soul' },
  { label: 'ROCK', genre: 'Rock' },
  { label: 'ACOUSTIC', genre: 'Acoustic' },
  { label: 'LO-FI', genre: 'Lo-Fi' },
  { label: 'INSTRUMENTAL', genre: 'Instrumental' },
];

/** Audius ----------------------------------------------------------------- */

const mapAudiusTrack = (t: any): MusicTrack | null => {
  if (!t?.id || !t?.title) return null;
  const art = t.artwork ?? {};
  return {
    id: String(t.id),
    title: String(t.title),
    artist: t.user?.name ? String(t.user.name) : 'Audius',
    durationMs: Math.round((Number(t.duration) || 0) * 1000),
    artUrl: art['480x480'] ?? art['150x150'] ?? art['1000x1000'] ?? '',
    url: `${API}/v1/tracks/${t.id}/stream?app_name=${APP_NAME}`,
    source: 'audius',
  };
};

async function searchAudius(
  query: string,
  options: { limit: number; offset: number; genre: string | null }
): Promise<MusicTrack[]> {
  const q = query.trim();
  const params = [`limit=${options.limit}`, `offset=${options.offset}`];
  if (options.genre) params.push(`genre=${encodeURIComponent(options.genre)}`);

  // Search is full-text over every track; trending honours the genre filter.
  const path = q
    ? `/v1/tracks/search?query=${encodeURIComponent(q)}&${params.join('&')}`
    : `/v1/tracks/trending?${params.join('&')}`;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${API}${path}&app_name=${APP_NAME}`, {
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Music catalog is unavailable (HTTP ${res.status})`);
    const json: any = await res.json();
    const rows: any[] = Array.isArray(json?.data) ? json.data : [];
    return rows.map(mapAudiusTrack).filter((t): t is MusicTrack => !!t);
  } finally {
    clearTimeout(timeout);
  }
}

/** Archive.org ------------------------------------------------------------ */

const mapArchiveHit = (hit: any): MusicTrack | null => {
  if (!hit?.identifier || !hit?.title) return null;
  const creator = Array.isArray(hit.creator)
    ? hit.creator.join(', ')
    : typeof hit.creator === 'string'
    ? hit.creator
    : '';
  return {
    id: String(hit.identifier),
    title: String(hit.title),
    artist: creator || 'Internet Archive',
    // Duration is only known after the item's mp3 files are resolved.
    durationMs: 0,
    artUrl: `${ARCHIVE}/services/img/${encodeURIComponent(String(hit.identifier))}`,
    // Resolved lazily — see resolveArchiveTrack.
    url: null,
    source: 'archive',
  };
};

async function searchArchive(
  query: string,
  options: { limit: number; offset: number }
): Promise<MusicTrack[]> {
  const q = query.trim() || 'music';
  const page = Math.floor(options.offset / options.limit) + 1;
  const params = new URLSearchParams({
    q: `(${q}) AND mediatype:audio`,
    rows: String(options.limit),
    page: String(page),
    output: 'json',
  });
  for (const field of ['identifier', 'title', 'creator']) params.append('fl[]', field);

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${ARCHIVE}/advancedsearch.php?${params}`, {
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`Music catalog is unavailable (HTTP ${res.status})`);
    const json: any = await res.json();
    const docs: any[] = json?.response?.docs ?? [];
    return docs.map(mapArchiveHit).filter((t): t is MusicTrack => !!t);
  } finally {
    clearTimeout(timeout);
  }
}

const resolveCache = new Map<string, MusicTrack>();

const archiveLengthMs = (raw: string | undefined): number => {
  if (!raw) return 0;
  if (raw.includes(':')) {
    const parts = raw.split(':').map(Number);
    return parts.reduce((acc, p) => acc * 60 + (Number.isFinite(p) ? p : 0), 0) * 1000;
  }
  return Math.round((Number(raw) || 0) * 1000);
};

/**
 * Archive items are albums: their search hit has no direct mp3 yet. This
 * fetches the item's file list once (cached), picks its first mp3, and
 * returns a stream-ready copy of the track.
 */
export async function resolveArchiveTrack(track: MusicTrack): Promise<MusicTrack> {
  if (track.source !== 'archive') return track;
  const cached = resolveCache.get(track.id);
  if (cached) return cached;

  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 12000);
  try {
    const res = await fetch(`${ARCHIVE}/metadata/${encodeURIComponent(track.id)}`, {
      signal: controller.signal,
    });
    if (!res.ok) throw new Error('Could not open that recording');
    const json: any = await res.json();
    const files: any[] = Array.isArray(json?.files) ? json.files : [];
    const mp3 = files.find(f => typeof f?.name === 'string' && f.name.toLowerCase().endsWith('.mp3'));
    if (!mp3?.name) throw new Error('No audio stream inside that recording');
    const resolved: MusicTrack = {
      ...track,
      title: typeof mp3.title === 'string' && mp3.title ? mp3.title : track.title,
      durationMs: Math.max(track.durationMs, archiveLengthMs(mp3.length)),
      url: `${ARCHIVE}/download/${encodeURIComponent(track.id)}/${encodeURIComponent(mp3.name)}`,
    };
    resolveCache.set(track.id, resolved);
    return resolved;
  } finally {
    clearTimeout(timeout);
  }
}

/** One entry point for both providers -------------------------------------- */

export async function searchTracks(
  source: MusicSource,
  query: string,
  options: { limit?: number; offset?: number; genre?: string | null } = {}
): Promise<MusicTrack[]> {
  const opts = {
    limit: options.limit ?? MUSIC_PAGE_SIZE,
    offset: options.offset ?? 0,
    genre: options.genre ?? null,
  };
  return source === 'archive' ? searchArchive(query, opts) : searchAudius(query, opts);
}
