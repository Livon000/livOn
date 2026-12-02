/**
 * Sticker preferences that belong to this device: recents and favourites for
 * the tray, the last pack used, and studio drafts.
 *
 * They live in AsyncStorage rather than the database because recents are a
 * per-device convenience; the packs themselves are synced by Supabase.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';

const PREFS_KEY = 'livon.stickers.prefs.v1';
const DRAFT_PREFIX = 'livon.stickers.draft.';

export type StickerPrefs = {
  favorites: string[];
  recents: string[];
  lastPackId: string | null;
};

const EMPTY: StickerPrefs = { favorites: [], recents: [], lastPackId: null };

export async function loadStickerPrefs(): Promise<StickerPrefs> {
  try {
    const raw = await AsyncStorage.getItem(PREFS_KEY);
    if (!raw) return { ...EMPTY };
    const parsed = JSON.parse(raw) as Partial<StickerPrefs>;
    return {
      favorites: Array.isArray(parsed.favorites) ? parsed.favorites.slice(0, 200) : [],
      recents: Array.isArray(parsed.recents) ? parsed.recents.slice(0, 24) : [],
      lastPackId: typeof parsed.lastPackId === 'string' ? parsed.lastPackId : null,
    };
  } catch {
    return { ...EMPTY };
  }
}

async function save(prefs: StickerPrefs): Promise<StickerPrefs> {
  try {
    await AsyncStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Preferences are a convenience; a full disk must not block sending.
  }
  return prefs;
}

/** Most recent first, de-duplicated, capped at 24. */
export async function pushRecent(id: string): Promise<StickerPrefs> {
  const prefs = await loadStickerPrefs();
  const recents = [id, ...prefs.recents.filter(x => x !== id)].slice(0, 24);
  return save({ ...prefs, recents });
}

export async function toggleFavorite(id: string): Promise<StickerPrefs> {
  const prefs = await loadStickerPrefs();
  const has = prefs.favorites.includes(id);
  return save({
    ...prefs,
    favorites: has ? prefs.favorites.filter(x => x !== id) : [id, ...prefs.favorites].slice(0, 200),
  });
}

export async function rememberPack(id: string | null): Promise<void> {
  const prefs = await loadStickerPrefs();
  await save({ ...prefs, lastPackId: id });
}

export type StudioDraft = {
  image?: string;
  imageMime?: string;
  layers?: unknown;
  mask?: string;
  frame?: unknown;
  outline?: unknown;
  savedAt: number;
};

export async function saveDraft(key: string, draft: StudioDraft): Promise<void> {
  try {
    await AsyncStorage.setItem(DRAFT_PREFIX + key, JSON.stringify(draft));
  } catch {
    // A draft larger than the store allows is not worth failing the studio for.
  }
}

export async function loadDraft(key: string): Promise<StudioDraft | null> {
  try {
    const raw = await AsyncStorage.getItem(DRAFT_PREFIX + key);
    return raw ? (JSON.parse(raw) as StudioDraft) : null;
  } catch {
    return null;
  }
}

export async function clearDraft(key: string): Promise<void> {
  try {
    await AsyncStorage.removeItem(DRAFT_PREFIX + key);
  } catch {}
}
