/**
 * livOn theme palette — the single source of colour for the whole app.
 *
 * Both schemes live here as `LIGHT_COLORS` and `DARK_COLORS`. Screens read the
 * semantic roles through `useThemeColors()` / `useThemedStyles()` and never
 * hard-code a hex, so flipping Appearance (system / light / dark) repaints
 * every screen from the store, with no restart.
 *
 * ---------------------------------------------------------------------------
 * THE PALETTE
 * ---------------------------------------------------------------------------
 *   Deep navy  #0B132B   dark page          | light's primary text
 *   Navy       #1C2541   dark cards, rows   | floating tab bar in BOTH themes
 *   Slate      #3A506B   dark dividers      | light's secondary text
 *   Teal       #5BC0BE   dark accent        | light's indicator fill
 *   Deep teal  #1F7A78   light accent (text/fill) — 5.11:1 on white
 *   Off-white  #F4F7FA   light page
 *
 * ---------------------------------------------------------------------------
 * ROLES (use these, never the legacy aliases)
 * ---------------------------------------------------------------------------
 *   background / surface / surfaceAlt   page, card, secondary surface
 *   onSurface / onSurfaceMuted          ink, and ~65%-strength ink
 *   primary / onPrimary                 accent FILL + its ink
 *   primaryText                         accent as text on the page
 *   accentHighlight                     brand-teal FILL for decoration (light's
 *                                       `primary` is deeper, so a sparkle or an
 *                                       orb keeps #5BC0BE); never ink
 *   outline                             dividers, borders, hairlines
 *   iconMuted                           inactive glyphs
 *   error / onError / errorText         red fill, its ink, red as text
 *   sentBubble / onSentBubble           the user's own messages
 *   receivedBubble / onReceivedBubble   everyone else's messages
 *   tick                                read receipts
 *   navBar / navIcon / navPill / onNavPill   floating tab bar
 *   wallpaperScrimColor                 photo-wallpaper wash
 *
 * ---------------------------------------------------------------------------
 * CONTRAST (WCAG 2.1, measured)  — text 4.5:1, UI graphics 3:1
 * ---------------------------------------------------------------------------
 *   DARK
 *   onSurface       #F2F5F7 on #0B132B  16.79  AAA
 *   onSurface       #F2F5F7 on #1C2541  13.79  AAA
 *   onSurfaceMuted  #A1A6B0 on #0B132B   7.53  AAA
 *   onSurfaceMuted  #A1A6B0 on #1C2541   6.18  AAA
 *   primaryText     #5BC0BE on #0B132B   8.52  AAA
 *   primaryText     #5BC0BE on #1C2541   7.00  AAA
 *   onPrimary       #0B132B on #5BC0BE   8.52  AAA
 *   onSentBubble    #F2F5F7 on #1E5E5D   6.81  AAA
 *   onReceivedBubble#F2F5F7 on #1C2541  13.79  AAA
 *   tick            #5BC0BE on #1E5E5D   3.46  UI graphics (>=3:1) OK
 *   error           #E5484D on #0B132B   4.70  AA
 *   errorText       #EA696D on #0B132B   5.90 / on #1C2541 4.85  AA
 *   navIcon         #A9B7C6 on #1C2541   7.39  AAA
 *   onNavPill       #0B132B on #5BC0BE   8.52  AAA
 *
 *   LIGHT
 *   onSurface       #0B132B on #F4F7FA  17.10  AAA
 *   onSurface       #0B132B on #FFFFFF  18.38  AAA
 *   onSurfaceMuted  #3A506B on #F4F7FA   7.69  AAA
 *   primaryText     #1F7A78 on #F4F7FA   4.75  AA
 *   primaryText     #1F7A78 on #FFFFFF   5.11  AA
 *   onPrimary       #FFFFFF on #1F7A78   5.11  AA
 *   onSentBubble    #0B132B on #D6F0EF  15.38  AAA
 *   onReceivedBubble#0B132B on #FFFFFF  18.38  AAA
 *   tick            #1F7A78 on #D6F0EF   4.27  UI graphics OK
 *   error           #D92D3A on #F4F7FA   4.45  (fill only: white ink on it is
 *                                                4.79 AA, so red is never used
 *                                                as text — `errorText` is)
 *   errorText       #C42A36 on #F4F7FA   5.23 / on #FFFFFF 5.63  AA
 *   navIcon         #A9B7C6 on #1C2541   7.39  AAA
 *   onNavPill       #0B132B on #5BC0BE   8.52  AAA
 *
 *   NOT usable as ink: light's `accentHighlight` #5BC0BE is 2.01:1 on the
 *   light page, so it is only ever a FILL (nav pill, chips) with navy ink on
 *   top. Slate #3A506B is 1.83:1 on navy, so in dark it is chrome only.
 */
import { Platform } from 'react-native';

export type ThemeColors = {
  /* ---- Roles: the vocabulary screens should use ---- */
  /** The page behind everything. */
  background: string;
  /** A card/row sitting on the page. */
  surface: string;
  /** Secondary surface: chips, rails, sheet headers. */
  surfaceAlt: string;
  /** Primary text and icons on background/surface. */
  onSurface: string;
  /** ~65% of onSurface: message previews, timestamps, subtitles. */
  onSurfaceMuted: string;
  /** Accent fill. Teal. Always pair with `onPrimary`. */
  primary: string;
  /** Ink drawn on `primary` — deep navy, 8.52:1 on teal. */
  onPrimary: string;
  /** Accent when used as text or an icon on the page (contrast-safe teal). */
  primaryText: string;
  /** Dividers, borders, hairlines. */
  outline: string;
  /** De-emphasised glyphs (inactive tab icons). */
  iconMuted: string;
  /** Error and delete states. */
  error: string;
  /** Ink drawn on `error`. */
  onError: string;
  /** Positive/confirmation state (online dots, success toasts). */
  success: string;
  /** Ink drawn on `success`. */
  onSuccess: string;
  /**
   * Brand teal as decoration only (sparkles, the recording orb): light's
   * `primary` is the deeper #1F7A78, but a sparkle wants #5BC0BE. Never ink —
   * it is 2.01:1 on the light page.
   */
  accentHighlight: string;
  /** `error` shaded until it clears 4.5:1 as TEXT on background and surface. */
  errorText: string;

  /* ---- Chat ---- */
  /** The bubble for messages the signed-in user sent. */
  sentBubble: string;
  onSentBubble: string;
  /** The bubble for everyone else's messages. */
  receivedBubble: string;
  onReceivedBubble: string;
  /** Read receipts (✓✓). UI graphics, so the floor is 3:1, not 4.5:1. */
  tick: string;

  /* ---- Floating tab bar: navy capsule in BOTH themes ---- */
  navBar: string;
  navIcon: string;
  navPill: string;
  onNavPill: string;

  /* ---- Chat wallpaper ---- */
  /** Colour washed over a photo wallpaper before the messages are drawn. The
   * strength lives with the chat prefs (`ChatPrefs.wallpaperScrim`), because a
   * user can drag it per wallpaper. */
  wallpaperScrimColor: string;
  /** The chat screen's page, one step away from the app page so the white /
   * slate bars read as their own layer. */
  chatBackground: string;
  /** Chat header and composer bars. */
  chatBar: string;

  /* ---- Legacy aliases ----
   * Kept so the screens that predate the role names keep compiling; each one
   * points at a role above, so they inherit the palette automatically. */
  bg: string;
  panel: string;
  panelAlt: string;
  header: string;
  headerDark: string;

  accent: string;
  accentDim: string;
  link: string;
  glow: string;
  /** @deprecated Named for a colour that no longer exists; equals `primary`. */
  purple: string;

  primarySoft: string;

  outgoing: string;
  incoming: string;

  text: string;
  textPrimary: string;
  textSecondary: string;
  subtext: string;
  border: string;
  borderGlow: string;
  glowInk: string;

  /** @deprecated Use `error`. */
  danger: string;
  warning: string;
  /** Ink on `warning` fills (the "typing…" pill). */
  onWarning: string;
};

export type ThemeGradients = {
  header: string[];
  /** The chat header bar, translucent so a photo wallpaper still shows through. */
  chatHeader: string[];
  /** The chat composer bar, fading up from the message list. */
  chatBar: string[];
  accent: string[];
  bubbleMine: string[];
  bubbleTheirs: string[];
  voiceGlass: string[];
  bubbleDeleted: string[];
  glassHeader: string[];
  glassBar: string[];
  glassPanel: string[];
  cta: string[];
};

/** Returns true if a hex colour is a dark background. */
export function isDark(hex: string): boolean {
  return luminance(hex) < 0.5;
}

export type FontChoice = 'system' | 'mono' | 'serif';
/** `photo` draws the user's own background image behind the chat, washed with
 * a tint of the theme's `bg` so bubbles and day dividers stay readable on both
 * bright and dark pictures. */
export type WallpaperChoice = 'plain' | 'gradient' | 'photo';

/** Ambient motion drawn over the chat wallpaper. Purely decorative: it sits
 * behind the bubbles and never receives touches. */
export type EffectChoice = 'none' | 'rain' | 'snow' | 'sparkles' | 'hearts';
export const EFFECT_IDS: readonly EffectChoice[] = [
  'none',
  'rain',
  'snow',
  'sparkles',
  'hearts',
] as const;

export type ChatPrefs = {
  /** Corner radius of a message bubble. 14 is the original look. */
  bubbleRadius: number;
  font: FontChoice;
  wallpaper: WallpaperChoice;
  /** Public URL of the user's own chat background. Uploaded to the `avatars`
   * bucket (already public-read) so it survives cache eviction and reinstall,
   * unlike a gallery `content://` URI. */
  wallpaperImage: string | null;
  /** How strongly the photo background is washed before the chat is drawn.
   * Higher keeps bubbles readable on busy or bright pictures. 0.5 is the
   * neutral default; 0 shows the photo untouched. */
  wallpaperScrim: number;
  /** Hex colour of the wash. `null` means "use the theme's own background",
   * which keeps the photo feeling part of the current style. Liv AI may pick
   * a colour that matches the photo instead. */
  wallpaperTint: string | null;
  effect: EffectChoice;
};

export type PresetId = 'light' | 'dark';

export type ThemePreset = {
  id: PresetId;
  name: string;
  blurb: string;
  colors: ThemeColors;
  gradients: ThemeGradients;
  chat: ChatPrefs;
};

/* ------------------------------------------------------------------ *
 * Colour maths (small, dependency free, safe on bad input)
 * ------------------------------------------------------------------ */

const HEX_RE = /^#?([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/;

/** Returns `#RRGGBB` for a valid hex string, otherwise null. */
export function normalizeHex(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const match = value.trim().match(HEX_RE);
  if (!match) return null;
  let hex = match[1];
  if (hex.length === 3) {
    hex = hex
      .split('')
      .map(ch => ch + ch)
      .join('');
  }
  return `#${hex.toUpperCase()}`;
}

export function hexToRgb(hex: string): [number, number, number] {
  const clean = normalizeHex(hex) ?? '#000000';
  return [
    parseInt(clean.slice(1, 3), 16),
    parseInt(clean.slice(3, 5), 16),
    parseInt(clean.slice(5, 7), 16),
  ];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
  return `#${[r, g, b]
    .map(n => clamp(n).toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase()}`;
}

/** Linear blend: `t = 0` returns `a`, `t = 1` returns `b`. */
export function mix(a: string, b: string, t: number): string {
  const [ar, ag, ab] = hexToRgb(a);
  const [br, bg, bb] = hexToRgb(b);
  const k = Math.max(0, Math.min(1, t));
  return rgbToHex(ar + (br - ar) * k, ag + (bg - ag) * k, ab + (bb - ab) * k);
}

/** `rgba()` string from a hex colour and 0..1 alpha. */
export function withAlpha(hex: string, alpha: number): string {
  const [r, g, b] = hexToRgb(hex);
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha))})`;
}

/** WCAG relative luminance. */
export function luminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map(v => {
    const c = v / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1..21. */
export function contrast(a: string, b: string): number {
  const la = luminance(a);
  const lb = luminance(b);
  const hi = Math.max(la, lb);
  const lo = Math.min(la, lb);
  return (hi + 0.05) / (lo + 0.05);
}

/* ------------------------------------------------------------------ *
 * Brand constants
 * ------------------------------------------------------------------ */

const NAVY_DEEP = '#0B132B';
const NAVY = '#1C2541';
const SLATE = '#3A506B';
const TEAL = '#5BC0BE';
const WHITE_SOFT = '#F2F5F7';

/** Teal dark enough to be text AND a fill on a light page (5.11:1 on white). */
const TEAL_DEEP = '#1F7A78';
/** Inactive nav glyphs: light enough for 7.39:1 on the navy capsule. */
const NAV_ICON = '#A9B7C6';
/** The light scheme's red is 4.45:1 on the page — fine as a fill, not as text. */
const RED_LIGHT = '#D92D3A';
/** Same hue, shaded until 5.23:1 on the page and 5.63:1 on a card. */
const RED_LIGHT_TEXT = '#C42A36';
/** The dark scheme's red, 4.70:1 on the page; lifted to 4.85:1 on a card. */
const RED_DARK = '#E5484D';
const RED_DARK_TEXT = mix(RED_DARK, '#FFFFFF', 0.18);
/** The two extremes `ensureReadable` falls back to, mostly so it never returns
 * a pure #FFFFFF/#000000 slab on a themed surface. */
const NEAR_WHITE = '#FBFCFD';
const NEAR_BLACK = '#0A0C10';

/* ------------------------------------------------------------------ *
 * Light preset
 * ------------------------------------------------------------------ */

export const LIGHT_COLORS: ThemeColors = {
  // ---- Roles: the light scheme ----
  background: '#F4F7FA',
  surface: '#FFFFFF',
  surfaceAlt: '#E8EFF5',
  onSurface: NAVY_DEEP,
  // Secondary text is slate: the spec's #3A506B, 7.69:1 on the page.
  onSurfaceMuted: SLATE,
  primary: TEAL_DEEP,
  onPrimary: '#FFFFFF',
  primaryText: TEAL_DEEP,
  // Indicators keep the brand teal even though light's primary is deeper.
  accentHighlight: TEAL,
  outline: '#C9D4DF',
  // Slate lifted a little: inactive glyphs clear 3:1 on white, not just navy.
  iconMuted: '#5F7085',
  error: RED_LIGHT,
  onError: '#FFFFFF',
  errorText: RED_LIGHT_TEXT,
  success: '#1F7A4A',
  onSuccess: '#FFFFFF',

  // ---- Chat ----
  sentBubble: '#D6F0EF',
  onSentBubble: NAVY_DEEP,
  receivedBubble: '#FFFFFF',
  onReceivedBubble: NAVY_DEEP,
  tick: TEAL_DEEP,

  // ---- Floating tab bar (navy in both themes) ----
  navBar: NAVY,
  navIcon: NAV_ICON,
  navPill: TEAL,
  onNavPill: NAVY_DEEP,

  // ---- Wallpaper wash: white; strength is a chat pref (55% by default) ----
  wallpaperScrimColor: '#FFFFFF',

  // ---- Chat screen: cool grey page, white bars ----
  chatBackground: '#E6ECF1',
  chatBar: '#FFFFFF',

  // ---- Legacy aliases (each mirrors a role above) ----
  bg: '#F4F7FA',
  panel: '#FFFFFF',
  panelAlt: '#E8EFF5',
  header: '#F4F7FA',
  headerDark: '#E4EBF2',

  accent: TEAL_DEEP,
  accentDim: mix(TEAL_DEEP, '#F4F7FA', 0.35),
  link: '#16605E',
  glow: TEAL,
  purple: TEAL_DEEP,

  primarySoft: mix('#FFFFFF', TEAL, 0.24),

  outgoing: '#D6F0EF',
  incoming: '#FFFFFF',

  text: NAVY_DEEP,
  textPrimary: NAVY_DEEP,
  textSecondary: SLATE,
  subtext: SLATE,
  border: '#C9D4DF',
  borderGlow: mix('#C9D4DF', TEAL, 0.35),
  glowInk: 'transparent',

  danger: RED_LIGHT,
  warning: '#8A5B00',
  onWarning: '#FFFFFF',
};

export const LIGHT_GRADIENTS: ThemeGradients = {
  header: ['#FFFFFF', '#FFFFFF', '#FFFFFF'],
  accent: [TEAL, mix(TEAL, NAVY_DEEP, 0.12)],
  bubbleMine: ['#D6F0EF', '#D6F0EF'],
  bubbleTheirs: ['#FFFFFF', '#FFFFFF'],
  voiceGlass: ['#EDF8F7', '#F6FBFA'],
  bubbleDeleted: ['rgba(232, 239, 245, 0.94)', 'rgba(255, 255, 255, 0.94)'],
  glassHeader: ['rgba(244,247,250,0.97)', 'rgba(244,247,250,0.90)'],
  glassBar: ['rgba(244,247,250,0)', 'rgba(244,247,250,0.92)', 'rgba(244,247,250,0.99)'],
  chatHeader: ['rgba(255,255,255,0.97)', 'rgba(255,255,255,0.93)'],
  chatBar: ['rgba(255,255,255,0)', 'rgba(255,255,255,0.92)', 'rgba(255,255,255,0.99)'],
  glassPanel: ['rgba(232,239,245,0.80)', 'rgba(255,255,255,0.72)'],
  cta: [TEAL_DEEP, mix(TEAL_DEEP, NAVY_DEEP, 0.14)],
};

/* ------------------------------------------------------------------ *
 * Dark preset (the default)
 * ------------------------------------------------------------------ */

export const DARK_COLORS: ThemeColors = {
  // ---- Roles: the dark scheme (the default) ----
  background: NAVY_DEEP,
  surface: NAVY,
  // Slate is the palette's secondary surface, but a flat #3A506B panel is
  // heavy at card size; 45% of it reads as slate while staying a surface.
  surfaceAlt: mix(NAVY, SLATE, 0.45),
  onSurface: WHITE_SOFT,
  // 65% of the ink over the page: 6.18:1 even on the lightest panel.
  onSurfaceMuted: mix(NAVY_DEEP, WHITE_SOFT, 0.65),
  primary: TEAL,
  onPrimary: NAVY_DEEP,
  primaryText: TEAL,
  accentHighlight: TEAL,
  outline: SLATE,
  iconMuted: NAV_ICON,
  error: RED_DARK,
  // White on #E5484D is 3.5:1, so red fills carry navy ink (4.70:1).
  onError: NAVY_DEEP,
  errorText: RED_DARK_TEXT,
  success: '#3FD68C',
  onSuccess: NAVY_DEEP,

  // ---- Chat ----
  sentBubble: '#1E5E5D',
  onSentBubble: WHITE_SOFT,
  receivedBubble: NAVY,
  onReceivedBubble: WHITE_SOFT,
  tick: TEAL,

  // ---- Floating tab bar (navy in both themes) ----
  navBar: NAVY,
  navIcon: NAV_ICON,
  navPill: TEAL,
  onNavPill: NAVY_DEEP,

  // ---- Wallpaper wash: navy; strength is a chat pref (60% by default) ----
  wallpaperScrimColor: NAVY_DEEP,

  // ---- Chat screen: the deep page, slate bars ----
  // The design's #0F1A2E page sits only 1.12:1 from the #1C2541 bar, which
  // reads as one slab on a phone; one step deeper matches light's 1.20:1.
  chatBackground: NAVY_DEEP,
  chatBar: NAVY,

  // ---- Legacy aliases (each mirrors a role above) ----
  bg: NAVY_DEEP,
  panel: NAVY,
  panelAlt: mix(NAVY, SLATE, 0.45),
  header: NAVY_DEEP,
  headerDark: '#091021',

  accent: TEAL,
  accentDim: mix(TEAL, NAVY_DEEP, 0.35),
  link: '#7FD1CF',
  glow: TEAL,
  purple: TEAL,

  primarySoft: mix(NAVY, TEAL, 0.22),

  outgoing: '#1E5E5D',
  incoming: NAVY,

  text: WHITE_SOFT,
  textPrimary: WHITE_SOFT,
  textSecondary: mix(NAVY_DEEP, WHITE_SOFT, 0.65),
  subtext: mix(NAVY_DEEP, WHITE_SOFT, 0.65),
  border: SLATE,
  borderGlow: mix(NAVY_DEEP, TEAL, 0.35),
  glowInk: 'transparent',

  danger: RED_DARK,
  warning: '#E0A94A',
  onWarning: NAVY_DEEP,
};

export const DARK_GRADIENTS: ThemeGradients = {
  header: [NAVY_DEEP, mix(NAVY_DEEP, NAVY, 0.55), NAVY_DEEP],
  accent: [TEAL, mix(TEAL, NAVY_DEEP, 0.28)],
  bubbleMine: ['#1E5E5D', '#1E5E5D'],
  bubbleTheirs: [NAVY, mix(NAVY, '#FFFFFF', 0.05)],
  voiceGlass: [withAlpha(mix(NAVY_DEEP, NAVY, 0.6), 0.96), withAlpha(NAVY_DEEP, 0.96)],
  bubbleDeleted: ['rgba(28,37,65,0.94)', 'rgba(11,19,43,0.94)'],
  glassHeader: ['rgba(11,19,43,0.97)', 'rgba(11,19,43,0.90)'],
  glassBar: ['rgba(11,19,43,0)', 'rgba(11,19,43,0.88)', 'rgba(11,19,43,0.99)'],
  chatHeader: ['rgba(28,37,65,0.97)', 'rgba(28,37,65,0.93)'],
  chatBar: ['rgba(28,37,65,0)', 'rgba(28,37,65,0.90)', 'rgba(28,37,65,0.99)'],
  glassPanel: ['rgba(42,56,84,0.80)', 'rgba(28,37,65,0.65)'],
  cta: [TEAL, mix(TEAL, NAVY_DEEP, 0.22)],
};

/* ------------------------------------------------------------------ *
 * Presets
 * ------------------------------------------------------------------ */

/** Plain round avatars are the default; flip to `true` to bring a ring back. */
export const AVATAR_RING = { enabled: false };

export const DEFAULT_CHAT: ChatPrefs = {
  bubbleRadius: 20,
  font: 'system',
  wallpaper: 'plain',
  wallpaperImage: null,
  // Each preset overrides this (55% white / 60% navy); the value here is the
  // light default so a wash picked by hand starts somewhere readable.
  wallpaperScrim: 0.55,
  wallpaperTint: null,
  effect: 'none',
};

export const PRESETS: Record<PresetId, ThemePreset> = {
  dark: {
    id: 'dark',
    name: 'Dark',
    blurb: 'livOn in dark mode — deep navy pages, navy cards, teal accents.',
    colors: DARK_COLORS,
    gradients: DARK_GRADIENTS,
    chat: { ...DEFAULT_CHAT, wallpaperScrim: 0.6 },
  },
  light: {
    id: 'light',
    name: 'Light',
    blurb: 'livOn in light mode — off-white pages, white cards, teal accents.',
    colors: LIGHT_COLORS,
    gradients: LIGHT_GRADIENTS,
    chat: { ...DEFAULT_CHAT, wallpaperScrim: 0.55 },
  },
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && value in PRESETS;
}

/* ------------------------------------------------------------------ *
 * Derive gradients from a colors object
 * ------------------------------------------------------------------ */

export function deriveGradients(c: ThemeColors): ThemeGradients {
  const dark = isDark(c.bg);
  return {
    header: [c.background, mix(c.background, c.surface, 0.55), c.background],
    chatHeader: [withAlpha(c.chatBar, 0.97), withAlpha(c.chatBar, 0.93)],
    chatBar: [withAlpha(c.chatBar, 0), withAlpha(c.chatBar, 0.92), withAlpha(c.chatBar, 0.99)],
    accent: [c.accentHighlight, mix(c.accentHighlight, c.background, 0.22)],
    bubbleMine: [c.sentBubble, c.sentBubble],
    bubbleTheirs: [
      mix(c.receivedBubble, '#FFFFFF', dark ? 0.05 : 0.02),
      c.receivedBubble,
    ],
    voiceGlass: [
      withAlpha(mix(c.background, c.surface, 0.35), 0.96),
      withAlpha(mix(c.background, c.surface, 0.18), 0.94),
      withAlpha(c.background, 0.96),
    ],
    bubbleDeleted: [withAlpha(c.surface, 0.94), withAlpha(c.background, 0.94)],
    glassHeader: [withAlpha(c.surface, 0.97), withAlpha(c.background, 0.9)],
    glassBar: [withAlpha(c.background, 0), withAlpha(c.background, 0.88), withAlpha(c.background, 0.99)],
    glassPanel: [withAlpha(c.surfaceAlt, 0.8), withAlpha(c.surfaceAlt, 0.65)],
    cta: [c.primary, mix(c.primary, c.background, 0.22)],
  };
}

export function fontFamilyFor(choice: FontChoice): string | undefined {
  if (choice === 'mono') {
    return Platform.select({ ios: 'Menlo', android: 'monospace', default: 'monospace' });
  }
  if (choice === 'serif') {
    return Platform.select({ ios: 'Georgia', android: 'serif', default: 'serif' });
  }
  return undefined;
}

/* ------------------------------------------------------------------ *
 * Readability guard
 * ------------------------------------------------------------------ */

/** A theme is user-generated, so it can be unreadable. Nudge the text tokens
 * until they clear a WCAG-ish floor against the surfaces they sit on. Colours
 * that already pass are returned untouched, so the default palette is stable. */
export function ensureReadable(input: ThemeColors): ThemeColors {
  const c = { ...input };

  const readableOn = (fg: string, bg: string, ratio: number): string => {
    if (contrast(fg, bg) >= ratio) return fg;
    // White or near-black, whichever wins on this surface.
    return contrast(NEAR_WHITE, bg) >= contrast(NEAR_BLACK, bg) ? NEAR_WHITE : NEAR_BLACK;
  };

  // Roles first: the aliases below are derived from what these end up as.
  c.onSurface = readableOn(c.onSurface, c.background, 4.5);
  c.onSurface = readableOn(c.onSurface, c.surface, 4.5);
  // Secondary text must clear AA on the page *and* on a card.
  if (contrast(c.onSurfaceMuted, c.background) < 4.5) {
    c.onSurfaceMuted = mix(c.background, c.onSurface, 0.65);
  }
  if (contrast(c.onSurfaceMuted, c.surfaceAlt) < 4.5) {
    c.onSurfaceMuted = mix(c.surfaceAlt, c.onSurface, 0.75);
  }
  // Ink on an accent fill: deep navy wins on teal, white wins on a dark accent.
  if (contrast(c.onPrimary, c.primary) < 4.5) {
    c.onPrimary = readableOn(c.onPrimary, c.primary, 4.5);
  }
  // Accent used as text must be readable on the page...
  if (contrast(c.primaryText, c.background) < 4.5) {
    c.primaryText = readableOn(c.primaryText, c.background, 4.5);
  }

  /** Walk a colour toward white (on a dark page) or black (on a light one)
   * until it clears `ratio` against every surface it can land on. Used for
   * colours the palette specifies exactly — they stay themselves unless the
   * combination would make them unreadable. */
  const shadeUntil = (fg: string, surfaces: string[], ratio: number): string => {
    const toward = isDark(surfaces[0]) ? '#FFFFFF' : '#000000';
    let out = fg;
    for (let step = 0; step <= 12; step++) {
      if (surfaces.every(bg => contrast(out, bg) >= ratio)) return out;
      out = mix(fg, toward, (step + 1) * 0.04);
    }
    return out;
  };

  // Red is a fill first: never silently keep an unreadable ink on it...
  if (contrast(c.onError, c.error) < 4.5) {
    c.onError = readableOn(c.onError, c.error, 4.5);
  }
  // ...and red as text is handled separately so the fill keeps its exact hue.
  c.errorText = shadeUntil(c.errorText || c.error, [c.background, c.surface], 4.5);

  // Chat bubbles: the ink must clear AA on the fill it sits in.
  if (contrast(c.onSentBubble, c.sentBubble) < 4.5) {
    c.onSentBubble = readableOn(c.onSentBubble, c.sentBubble, 4.5);
  }
  if (contrast(c.onReceivedBubble, c.receivedBubble) < 4.5) {
    c.onReceivedBubble = readableOn(c.onReceivedBubble, c.receivedBubble, 4.5);
  }
  // Read receipts are graphics: shade only if they vanish into the bubble.
  if (contrast(c.tick, c.sentBubble) < 2.4) {
    c.tick = shadeUntil(c.tick, [c.sentBubble], 3);
  }

  // Tab bar: the capsule is navy in both schemes, so the glyphs and the pill
  // must be readable on navy rather than on the page.
  if (contrast(c.navIcon, c.navBar) < 3) {
    c.navIcon = mix(c.navBar, '#FFFFFF', 0.58);
  }
  if (contrast(c.onNavPill, c.navPill) < 4.5) {
    c.onNavPill = readableOn(c.onNavPill, c.navPill, 4.5);
  }
  if (contrast(c.onSuccess, c.success) < 4.5) {
    c.onSuccess = readableOn(c.onSuccess, c.success, 4.5);
  }
  if (contrast(c.onWarning, c.warning) < 4.5) {
    c.onWarning = readableOn(c.onWarning, c.warning, 4.5);
  }
  // Inactive glyphs only need the 3:1 UI floor.
  if (contrast(c.iconMuted, c.surface) < 3) {
    c.iconMuted = mix(c.surface, c.onSurface, 0.45);
  }

  // Legacy aliases follow the roles they mirror.
  c.text = readableOn(c.text, c.bg, 4.5);
  c.text = readableOn(c.text, c.outgoing, 3.2);
  c.text = readableOn(c.text, c.incoming, 3.2);
  if (contrast(c.subtext, c.bg) < 3) {
    c.subtext = mix(c.text, c.bg, 0.42);
  }
  if (contrast(c.accent, c.bg) < 2.4) {
    c.accent = mix(c.accent, isDark(c.bg) ? '#FFFFFF' : '#000000', 0.35);
  }
  if (contrast(c.link, c.bg) < 3) {
    c.link = mix(c.link, isDark(c.bg) ? '#FFFFFF' : '#000000', 0.28);
  }
  if (contrast(c.borderGlow, c.bg) < 1.35) {
    c.borderGlow = mix(c.bg, c.accent, 0.35);
  }
  return c;
}
