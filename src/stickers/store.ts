/**
 * One in-memory copy of the account's packs, shared by the sticker tray, the
 * pack screen and the studio.
 *
 * The cache on disk is trimmed: it keeps what the tray needs (id, name, url,
 * kind) but never the layer documents, which can be a few hundred kilobytes
 * each and are only fetched when a sticker is reopened.
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import { ensureDefaultPack, listPacks, type StickerPack } from './api';

const CACHE_KEY = 'livon.stickers.packs.v1';

type State = {
  packs: StickerPack[];
  loading: boolean;
  ready: boolean;
  error: string | null;
  load: (force?: boolean) => Promise<void>;
};

const trim = (packs: StickerPack[]): StickerPack[] =>
  packs.map(pack => ({
    ...pack,
    stickers: pack.stickers.map(sticker => ({ ...sticker, layers: { version: 1 } })),
  }));

export const useStickerStore = create<State>((set, get) => ({
  packs: [],
  loading: false,
  ready: false,
  error: null,

  load: async (force = false) => {
    if (get().loading) return;
    set({ loading: true, error: null });
    try {
      if (!get().ready) {
        const raw = await AsyncStorage.getItem(CACHE_KEY).catch(() => null);
        if (raw) {
          // Show the cached tray immediately; the network pass replaces it.
          try {
            set({ packs: JSON.parse(raw) as StickerPack[], ready: true });
          } catch {}
        }
      }
      await ensureDefaultPack();
      const packs = await listPacks();
      set({ packs, ready: true, loading: false, error: null });
      AsyncStorage.setItem(CACHE_KEY, JSON.stringify(trim(packs))).catch(() => {});
    } catch (error) {
      const message = error instanceof Error ? error.message : 'Could not load stickers';
      set({ loading: false, error: message, ready: true });
    }
  },
}));

/** Flat list in pack order, for recents/favourites lookups. */
export const stickersById = (packs: StickerPack[]): Map<string, StickerPack['stickers'][number]> => {
  const map = new Map<string, StickerPack['stickers'][number]>();
  packs.forEach(pack => pack.stickers.forEach(sticker => map.set(sticker.id, sticker)));
  return map;
};
