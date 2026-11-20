/**
 * Live theme state.
 *
 * One zustand store holds the resolved theme. Every screen reads it through
 * `useTheme()` / `useThemeColors()` and rebuilds its StyleSheet when the tokens
 * change, so an applied patch repaints the app without a reload.
 *
 * Persistence is local (AsyncStorage). The theme is per-device, and the write
 * is debounced because a theme patch can land as a burst of small updates.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { create } from 'zustand';
import {
  DEFAULT_CHAT,
  EFFECT_IDS,
  PRESETS,
  deriveGradients,
  ensureReadable,
  isPresetId,
  normalizeHex,
  type ChatPrefs,
  type EffectChoice,
  type PresetId,
  type ThemeColors,
  type ThemeGradients,
} from './palette';

const STORAGE_KEY = 'livon:theme:v1';

export type ResolvedTheme = {
  id: PresetId;
  name: string;
  colors: ThemeColors;
  gradients: ThemeGradients;
  chat: ChatPrefs;
  /** True when the user has changed anything away from the preset. */
  customised: boolean;
};

export type ThemePatch = {
  preset?: PresetId;
  colors?: Partial<ThemeColors>;
  chat?: Partial<ChatPrefs>;
};

type Persisted = {
  presetId: PresetId;
  overrides: Partial<ThemeColors>;
  chat: ChatPrefs;
};

/** A whole-theme value, cheap enough to keep one of. */
export type ThemeSnapshot = {
  presetId: PresetId;
  overrides: Partial<ThemeColors>;
  chat: ChatPrefs;
};

type ThemeState = {
  theme: ResolvedTheme;
  presetId: PresetId;
  overrides: Partial<ThemeColors>;
  chat: ChatPrefs;
  /** The style before the most recent change, so UNDO survives leaving the screen. */
  previous: ThemeSnapshot | null;
  hydrated: boolean;

  setPreset: (id: PresetId) => void;
  patch: (patch: ThemePatch) => void;
  /** Replace the whole theme state (used by Liv AI's undo). */
  restore: (presetId: PresetId, overrides: Partial<ThemeColors>, chat: ChatPrefs) => void;
  /** Step back one change. Returns false when there is nothing to undo. */
  undo: () => boolean;
  setChat: (patch: Partial<ChatPrefs>) => void;
  reset: () => void;
  hydrate: () => Promise<void>;
};

/** Colour tokens whose change invalidates each gradient group. */
const SURFACE_TOKENS: (keyof ThemeColors)[] = ['bg', 'panel', 'panelAlt', 'header', 'headerDark', 'text'];

function gradientsFor(
  base: ThemeGradients,
  colors: ThemeColors,
  touched: Set<keyof ThemeColors>
): ThemeGradients {
  const next: ThemeGradients = { ...base };
  const derived = deriveGradients(colors);

  if (SURFACE_TOKENS.some(key => touched.has(key))) {
    next.glassHeader = derived.glassHeader;
    next.glassBar = derived.glassBar;
    next.glassPanel = derived.glassPanel;
    next.header = derived.header;
    next.voiceGlass = derived.voiceGlass;
    next.bubbleDeleted = derived.bubbleDeleted;
  }
  if (touched.has('outgoing')) next.bubbleMine = derived.bubbleMine;
  if (touched.has('incoming')) next.bubbleTheirs = derived.bubbleTheirs;
  if (touched.has('accent') || touched.has('link') || touched.has('glow')) {
    next.accent = derived.accent;
    next.cta = derived.cta;
  }
  return next;
}

export function sanitizeColors(input: unknown): Partial<ThemeColors> {
  if (!input || typeof input !== 'object') return {};
  const out: Partial<ThemeColors> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    const hex = normalizeHex(value);
    if (hex) out[key as keyof ThemeColors] = hex;
  }
  return out;
}

export function sanitizeChat(input: unknown): Partial<ChatPrefs> {
  if (!input || typeof input !== 'object') return {};
  const raw = input as Record<string, unknown>;
  const out: Partial<ChatPrefs> = {};
  if (typeof raw.bubbleRadius === 'number' && Number.isFinite(raw.bubbleRadius)) {
    out.bubbleRadius = Math.max(0, Math.min(30, Math.round(raw.bubbleRadius)));
  }
  if (raw.font === 'system' || raw.font === 'mono' || raw.font === 'serif') {
    out.font = raw.font;
  }
  if (
    raw.wallpaper === 'plain' ||
    raw.wallpaper === 'gradient' ||
    raw.wallpaper === 'photo'
  ) {
    out.wallpaper = raw.wallpaper;
  }
  if (raw.wallpaperImage === null) {
    out.wallpaperImage = null;
  } else if (typeof raw.wallpaperImage === 'string') {
    // Backgrounds come from our own public bucket. Only https URLs are
    // accepted so a model can never point the chat at an arbitrary scheme.
    const url = raw.wallpaperImage.trim();
    if (/^https:\/\/\S+$/i.test(url)) out.wallpaperImage = url;
  }
  if (EFFECT_IDS.includes(raw.effect as EffectChoice)) {
    out.effect = raw.effect as EffectChoice;
  }
  if (typeof raw.wallpaperScrim === 'number' && Number.isFinite(raw.wallpaperScrim)) {
    // 0 shows the photo untouched; above 0.8 nothing of it is left.
    out.wallpaperScrim = Math.max(0, Math.min(0.8, Math.round(raw.wallpaperScrim * 100) / 100));
  }
  if (raw.wallpaperTint === null) {
    out.wallpaperTint = null;
  } else if (typeof raw.wallpaperTint === 'string' && /^#[0-9a-fA-F]{6}$/.test(raw.wallpaperTint.trim())) {
    out.wallpaperTint = raw.wallpaperTint.trim().toUpperCase();
  }
  return out;
}

function buildTheme(
  presetId: PresetId,
  overrides: Partial<ThemeColors>,
  chat: ChatPrefs
): ResolvedTheme {
  const base = PRESETS[presetId] ?? PRESETS.midnight;
  const colors = ensureReadable({ ...base.colors, ...overrides });
  const touched = new Set(Object.keys(overrides) as (keyof ThemeColors)[]);
  return {
    id: base.id,
    name: base.name,
    colors,
    gradients:
      touched.size === 0
        ? base.gradients
        : gradientsFor(base.gradients, colors, touched),
    chat: { ...DEFAULT_CHAT, ...base.chat, ...chat },
    customised: touched.size > 0,
  };
}

function initialState(): Pick<
  ThemeState,
  'theme' | 'presetId' | 'overrides' | 'chat' | 'previous'
> {
  return {
    theme: buildTheme('midnight', {}, DEFAULT_CHAT),
    presetId: 'midnight',
    overrides: {},
    chat: DEFAULT_CHAT,
    previous: null,
  };
}

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave(state: ThemeState) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    const payload: Persisted = {
      presetId: state.presetId,
      overrides: state.overrides,
      chat: state.chat,
    };
    AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(payload)).catch(() => {});
  }, 400);
}

export const useThemeStore = create<ThemeState>((set, get) => {
  const commit = (
    presetId: PresetId,
    overrides: Partial<ThemeColors>,
    chat: ChatPrefs,
    /** Remember the value being replaced so UNDO can step back. */
    record = true
  ) => {
    const before = get();
    // Nothing actually changed — don't spend an UNDO slot or a storage write.
    if (
      before.presetId === presetId &&
      JSON.stringify(before.overrides) === JSON.stringify(overrides) &&
      JSON.stringify(before.chat) === JSON.stringify(chat)
    ) {
      return;
    }
    const state = {
      ...before,
      presetId,
      overrides,
      chat,
      theme: buildTheme(presetId, overrides, chat),
      previous: record
        ? { presetId: before.presetId, overrides: before.overrides, chat: before.chat }
        : before.previous,
    };
    set(state);
    scheduleSave(state as ThemeState);
  };

  return {
    ...initialState(),
    hydrated: false,

    setPreset: id => {
      commit(id, {}, get().chat);
    },

    patch: next => {
      const presetId = next.preset && isPresetId(next.preset) ? next.preset : get().presetId;
      const resetOverrides = next.preset && next.preset !== get().presetId;
      const overrides = resetOverrides
        ? {}
        : { ...get().overrides, ...sanitizeColors(next.colors) };
      commit(presetId, overrides, { ...get().chat, ...sanitizeChat(next.chat) });
    },

    setChat: next => {
      commit(get().presetId, get().overrides, { ...get().chat, ...sanitizeChat(next) });
    },

    restore: (presetId, overrides, chat) => {
      commit(presetId, sanitizeColors(overrides), { ...DEFAULT_CHAT, ...sanitizeChat(chat) });
    },

    undo: () => {
      const prev = get().previous;
      if (!prev) return false;
      commit(prev.presetId, prev.overrides, prev.chat, false);
      set({ previous: null });
      return true;
    },

    reset: () => {
      commit('midnight', {}, DEFAULT_CHAT);
    },

    hydrate: async () => {
      if (get().hydrated) return;
      try {
        const raw = await AsyncStorage.getItem(STORAGE_KEY);
        if (raw) {
          const saved = JSON.parse(raw) as Partial<Persisted>;
          const presetId = isPresetId(saved.presetId) ? saved.presetId : 'midnight';
          const overrides = sanitizeColors(saved.overrides);
          const chat = { ...DEFAULT_CHAT, ...sanitizeChat(saved.chat) };
          set({
            presetId,
            overrides,
            chat,
            theme: buildTheme(presetId, overrides, chat),
            previous: null,
          });
        }
      } catch {
        // Corrupt or unreadable storage: keep the default theme.
      } finally {
        set({ hydrated: true });
      }
    },
  };
});

/** Read-only access for non-React code (Liv AI apply loop, tests). */
export const getTheme = () => useThemeStore.getState().theme;
export const applyThemePatch = (patch: ThemePatch) => useThemeStore.getState().patch(patch);
export const resetTheme = () => useThemeStore.getState().reset();
