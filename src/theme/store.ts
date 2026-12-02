/**
 * Live theme state.
 *
 * One zustand store holds the resolved theme. Every screen reads it through
 * `useTheme()` / `useThemeColors()` and rebuilds its StyleSheet when the tokens
 * change, so an applied patch repaints the app without a reload.
 *
 * Persistence is MMKV: it reads synchronously, so the very first frame is
 * already painted in the user's theme (no white flash on cold start). The
 * write is debounced because a theme patch can land as a burst of small
 * updates, but the write itself is synchronous and cheap.
 *
 * Users upgrading from the AsyncStorage era are migrated once: if MMKV holds no
 * theme we look for the legacy key and copy it across.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appearance } from 'react-native';
import { createMMKV } from 'react-native-mmkv';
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
/** The key the pre-MMKV build used. Read once, then never again. */
const LEGACY_STORAGE_KEY = 'livon:theme:v1';
/** Dark first: a fresh install opens on the navy/teal palette. */
const DEFAULT_PRESET: PresetId = 'dark';

/** What the user picked in Settings → Appearance. */
export type AppearanceChoice = 'light' | 'dark' | 'system';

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
  appearance?: AppearanceChoice;
  overrides: Partial<ThemeColors>;
  chat: ChatPrefs;
};

/** `system` follows the OS; the other two are the mode the user picked. */
function resolveAppearance(mode: AppearanceChoice): PresetId {
  if (mode === 'system') {
    return Appearance.getColorScheme() === 'dark' ? 'dark' : 'light';
  }
  return mode;
}

function isAppearance(value: unknown): value is AppearanceChoice {
  return value === 'light' || value === 'dark' || value === 'system';
}

/** A whole-theme value, cheap enough to keep one of. */
export type ThemeSnapshot = {
  presetId: PresetId;
  overrides: Partial<ThemeColors>;
  chat: ChatPrefs;
};

type ThemeState = {
  theme: ResolvedTheme;
  presetId: PresetId;
  appearance: AppearanceChoice;
  overrides: Partial<ThemeColors>;
  chat: ChatPrefs;
  /** The style before the most recent change, so UNDO survives leaving the screen. */
  previous: ThemeSnapshot | null;
  hydrated: boolean;

  setPreset: (id: PresetId) => void;
  /** Light / Dark / System, as chosen on the Appearance row. */
  setAppearance: (mode: AppearanceChoice) => void;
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
const SURFACE_TOKENS: (keyof ThemeColors)[] = [
  'bg',
  'panel',
  'panelAlt',
  'header',
  'headerDark',
  'text',
  'chatBar',
  'chatBackground',
];

/* ------------------------------------------------------------------ *
 * Storage
 * ------------------------------------------------------------------ */

/**
 * MMKV opens synchronously. Guard the constructor so a Node test environment
 * (no native module) still loads this file and simply behaves as a fresh
 * install.
 */
let mmkv: ReturnType<typeof createMMKV> | null = null;
try {
  mmkv = createMMKV({ id: 'livon-theme' });
} catch {
  mmkv = null;
}

function readStored(): Partial<Persisted> | null {
  if (!mmkv) return null;
  try {
    const raw = mmkv.getString(STORAGE_KEY);
    if (!raw) return null;
    return JSON.parse(raw) as Partial<Persisted>;
  } catch {
    return null;
  }
}

function writeStored(payload: Persisted) {
  if (!mmkv) return;
  try {
    mmkv.set(STORAGE_KEY, JSON.stringify(payload));
  } catch {
    // Storage is best effort; the in-memory theme is still correct.
  }
}

/* ------------------------------------------------------------------ *
 * Building
 * ------------------------------------------------------------------ */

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
    next.chatHeader = derived.chatHeader;
    next.chatBar = derived.chatBar;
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
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(input as Record<string, unknown>)) {
    // Every token here is a colour; the one numeric role (the wallpaper wash
    // strength) lives in ChatPrefs, not in ThemeColors.
    if (typeof value !== 'string') continue;
    const hex = normalizeHex(value);
    if (hex) out[key] = hex;
  }
  return out as Partial<ThemeColors>;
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
  const base = PRESETS[presetId] ?? PRESETS[DEFAULT_PRESET];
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

/**
 * The state the very first render sees.
 *
 * `readStored()` is synchronous, so this already contains the user's saved
 * preset — there is no async gap where the app shows the wrong theme.
 */
function initialState(): Pick<
  ThemeState,
  'theme' | 'presetId' | 'appearance' | 'overrides' | 'chat' | 'previous'
> {
  const stored = readStored();
  // Older saves have no `appearance`: treat their preset as the choice.
  const appearance: AppearanceChoice = isAppearance(stored?.appearance)
    ? stored.appearance
    : isPresetId(stored?.presetId)
    ? stored.presetId
    : DEFAULT_PRESET;
  const presetId = resolveAppearance(appearance);
  const overrides = sanitizeColors(stored?.overrides);
  const chat = { ...DEFAULT_CHAT, ...sanitizeChat(stored?.chat) };
  return {
    theme: buildTheme(presetId, overrides, chat),
    presetId,
    appearance,
    overrides,
    chat,
    previous: null,
  };
}

const bootState = initialState();

/* ------------------------------------------------------------------ *
 * Store
 * ------------------------------------------------------------------ */

let saveTimer: ReturnType<typeof setTimeout> | undefined;

function scheduleSave(state: ThemeState) {
  if (saveTimer) clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    saveTimer = undefined;
    writeStored({
      presetId: state.presetId,
      appearance: state.appearance,
      overrides: state.overrides,
      chat: state.chat,
    });
  }, 250);
}

export const useThemeStore = create<ThemeState>((set, get) => {
  const commit = (
    presetId: PresetId,
    overrides: Partial<ThemeColors>,
    chat: ChatPrefs,
    /** Remember the value being replaced so UNDO can step back. */
    record = true,
    /** An explicit preset choice (Liv AI, tap on Appearance) overrides System. */
    appearance: AppearanceChoice = presetId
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
      appearance,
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
    ...bootState,
    // A synchronous boot read means there is nothing to wait for.
    hydrated: true,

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

    setAppearance: mode => {
      const next = resolveAppearance(mode);
      commit(next, {}, get().chat, true, mode);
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
      commit(prev.presetId, prev.overrides, prev.chat, false, prev.presetId);
      set({ previous: null });
      return true;
    },

    reset: () => {
      commit(DEFAULT_PRESET, {}, DEFAULT_CHAT);
    },

    /**
     * One-time migration from the AsyncStorage era, plus a final hydration
     * flag for code that gates on it. The theme itself is already correct
     * because `initialState()` read MMKV synchronously.
     */
    hydrate: async () => {
      if (mmkv && !mmkv.getString(STORAGE_KEY)) {
        try {
          const legacy = await AsyncStorage.getItem(LEGACY_STORAGE_KEY);
          if (legacy) {
            const saved = JSON.parse(legacy) as Partial<Persisted>;
            const appearance: AppearanceChoice = isAppearance(saved.appearance)
              ? saved.appearance
              : isPresetId(saved.presetId)
              ? saved.presetId
              : DEFAULT_PRESET;
            const presetId = resolveAppearance(appearance);
            const overrides = sanitizeColors(saved.overrides);
            const chat = { ...DEFAULT_CHAT, ...sanitizeChat(saved.chat) };
            writeStored({ presetId, appearance, overrides, chat });
            set({
              presetId,
              appearance,
              overrides,
              chat,
              theme: buildTheme(presetId, overrides, chat),
              previous: null,
            });
          }
        } catch {
          // Corrupt or unreadable storage: keep the default theme.
        }
      }
      set({ hydrated: true });
    },
  };
});

/** Read-only access for non-React code (Liv AI apply loop, tests). */
export const getTheme = () => useThemeStore.getState().theme;
export const applyThemePatch = (patch: ThemePatch) => useThemeStore.getState().patch(patch);
export const resetTheme = () => useThemeStore.getState().reset();
