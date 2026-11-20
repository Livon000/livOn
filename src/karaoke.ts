import type { MediaMusic } from './api';

/**
 * Karaoke messages.
 *
 * A karaoke drop is a normal `voice` row (so the existing RLS, signed URLs,
 * delete and realtime paths keep working) with the vocal take in `audio_path`,
 * the backing track in `music_*`, and a small JSON block prefixed onto `text`.
 *
 * The prefix is what makes the row self-describing: the recipient needs the
 * sync offset, the point where the vocal starts inside the backing track, and
 * the LRC text — and none of those deserve a schema migration. `messagePreview`
 * unwraps it into a friendly label, and the row's `text` is never shown as a
 * chat bubble because the kind stays `voice`.
 */

export type KaraokeMeta = {
  /** Milliseconds into the backing track where the vocal begins. */
  startMs: number;
  /** Calibration, positive = vocal plays later. Fixes Bluetooth lag. */
  offsetMs: number;
  /** Synced lyrics (LRC). Empty when the lookup found nothing. */
  lrc: string;
  /** Copied for the chat-list preview, which only sees `text`. */
  title: string;
  artist: string;
  /** Backing file MIME, kept so a failed send can be retried without it. */
  mime?: string;
  /** Set for a YouTube-backed karaoke drop. */
  videoId?: string;
};

const MARK = 'karaoke:v1:';

export function encodeKaraokeText(meta: KaraokeMeta): string {
  return MARK + JSON.stringify(meta);
}

export function decodeKaraokeText(text?: string | null): KaraokeMeta | null {
  if (!text || !text.startsWith(MARK)) return null;
  try {
    const raw = JSON.parse(text.slice(MARK.length));
    if (!raw || typeof raw !== 'object') return null;
    return {
      startMs: Math.max(0, Number(raw.startMs) || 0),
      offsetMs: Number(raw.offsetMs) || 0,
      lrc: typeof raw.lrc === 'string' ? raw.lrc : '',
      title: typeof raw.title === 'string' ? raw.title : '',
      artist: typeof raw.artist === 'string' ? raw.artist : '',
      mime: typeof raw.mime === 'string' ? raw.mime : undefined,
      videoId: typeof raw.videoId === 'string' ? raw.videoId : undefined,
    };
  } catch {
    return null;
  }
}

/** Where a picked backing track streams from at the recipient. */
export type KaraokeBacking =
  | MediaMusic
  | {
      source: 'youtube';
      videoId: string;
      title: string;
      artist: string;
      artUrl: string;
      durationMs: number;
    };

/** ── LRC ────────────────────────────────────────────────────────────── */

export type LrcWord = { at: number; text: string };

export type LrcLine = {
  at: number;
  text: string;
  /** Word-level timings from enhanced LRC (`<mm:ss.xx>`), when present. */
  words: LrcWord[] | null;
};

const LINE_TAG = /\[(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?\]/g;
const WORD_TAG = /<(\d{1,3}):(\d{1,2})(?:[.:](\d{1,3}))?>/g;
const OFFSET_TAG = /\[offset:\s*([+-]?\d+)\s*\]/i;

/** `mm` + `ss` + fractional digits -> milliseconds. */
const stampMs = (mm: string, ss: string, frac?: string): number => {
  const f = frac ? Number(`0.${frac.padEnd(3, '0').slice(0, 3)}`) : 0;
  return Math.round((Number(mm) * 60 + Number(ss) + f) * 1000);
};

/**
 * Parses standard and enhanced LRC. Unknown tags are ignored, multiple
 * timestamps per line are expanded, and the file-wide `[offset:]` tag is
 * applied (it is a shift in milliseconds).
 */
export function parseLrc(lrc: string): LrcLine[] {
  if (!lrc.trim()) return [];
  // LRC offset is a global shift applied to every timestamp.
  const shift = Number(OFFSET_TAG.exec(lrc)?.[1] ?? 0) || 0;
  const out: LrcLine[] = [];

  for (const rawLine of lrc.split(/\r?\n/)) {
    const stamps: number[] = [];
    LINE_TAG.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = LINE_TAG.exec(rawLine))) {
      stamps.push(stampMs(match[1], match[2], match[3]));
    }
    if (stamps.length === 0) continue;

    // Everything after the leading tags (or after the last tag inside the
    // line) is the lyric itself.
    let body = rawLine;
    let wordStart = rawLine.length;
    WORD_TAG.lastIndex = 0;
    const firstWord = WORD_TAG.exec(rawLine);
    if (firstWord) wordStart = firstWord.index;
    body = rawLine.slice(0, wordStart);
    body = body.replace(LINE_TAG, '').trim();
    if (body.length === 0 && !firstWord) continue;

    const words: LrcWord[] = [];
    if (firstWord) {
      WORD_TAG.lastIndex = 0;
      const tokens = rawLine.slice(wordStart).split(WORD_TAG);
      // split() with a capture group yields: text, mm, ss, frac, text, ...
      let pendingAt: number | null = null;
      for (let i = 0; i < tokens.length; i += 1) {
        const chunk = tokens[i];
        if (i % 4 === 1) {
          pendingAt = stampMs(chunk, tokens[i + 1], tokens[i + 2]);
          i += 2;
          continue;
        }
        if (pendingAt == null) continue;
        if (chunk) words.push({ at: pendingAt + shift, text: chunk });
        pendingAt = null;
      }
    }

    const text = firstWord ? rawLine.slice(wordStart).replace(WORD_TAG, '').trim() : body;
    for (const at of stamps) {
      out.push({
        at: at + shift,
        text,
        words: words.length ? words.map(w => ({ ...w, at: w.at })) : null,
      });
    }
  }

  return out.sort((a, b) => a.at - b.at);
}

/** Index of the line playing at `ms`, or -1 before the first one. */
export function activeLineIndex(lines: LrcLine[], ms: number): number {
  let lo = 0;
  let hi = lines.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (lines[mid].at <= ms) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return found;
}

/**
 * Free, community-timed lyrics from LRCLIB — the same database the public
 * karaoke tools use. Nothing is hotlinked into the message: the LRC text is
 * copied into it, so the bubble renders with no network round trip.
 */
export async function fetchSyncedLyrics(
  title: string,
  artist: string,
  durationMs = 0
): Promise<string | null> {
  const clean = (s: string) =>
    s
      .replace(/\s*[([][^)\]]*(official|video|lyrics?|audio|remaster|hd|4k)[^)\]]*[)\]]/gi, '')
      .replace(/\s+/g, ' ')
      .trim();
  const track = clean(title) || title.trim();
  if (!track) return null;

  const q = [track, clean(artist)].filter(Boolean).join(' ');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const res = await fetch(`https://lrclib.net/api/search?q=${encodeURIComponent(q)}`, {
      signal: controller.signal,
      headers: { 'Lrclib-Client': 'livOn/1.0 (karaoke)' },
    });
    if (!res.ok) return null;
    const rows: any = await res.json();
    if (!Array.isArray(rows)) return null;
    const withLyrics = rows.filter(r => typeof r?.syncedLyrics === 'string' && r.syncedLyrics);
    if (withLyrics.length === 0) return null;
    // Prefer the pressing whose length matches the backing track.
    const target = durationMs > 0 ? durationMs / 1000 : 0;
    const best =
      target > 0
        ? withLyrics.reduce((a, b) =>
            Math.abs((Number(a.duration) || 0) - target) <=
            Math.abs((Number(b.duration) || 0) - target)
              ? a
              : b
          )
        : withLyrics[0];
    return String(best.syncedLyrics);
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}
