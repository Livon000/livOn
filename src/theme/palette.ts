/**
 * livOn theme palette.
 *
 * A theme is a flat set of semantic colour tokens plus a handful of structural
 * preferences (bubble radius, font, wallpaper). Screens never hard-code a
 * colour: they read the tokens from `useTheme()`, so Liv AI can restyle the app
 * by handing back a patch to this object.
 *
 * Two presets are shipped: `light` (default, matching the reference UI) and
 * `dark` (deep near‑black with the same purple and green accents). The `id`,
 * `name` and `blurb` are identical across both so the UI can iterate them
 * without caring which is active.
 */
import { Platform } from 'react-native';

export type ThemeColors = {
  // Surfaces
  bg: string;
  panel: string;
  panelAlt: string;
  header: string;
  headerDark: string;

  // Neon accents (shared across themes)
  accent: string;
  accentDim: string;
  link: string;
  glow: string;
  purple: string;

  // Bubbles
  outgoing: string;
  incoming: string;

  // Text
  text: string;
  subtext: string;
  border: string;
  borderGlow: string;
  /**
   * Colour for the neon text halo behind headings and glyphs. Light surfaces
   * set it to `transparent` so type stays crisp instead of smudged.
   */
  glowInk: string;

  // Status
  danger: string;
  success: string;
  warning: string;
};

export type ThemeGradients = {
  header: string[];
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
 * Light preset tokens (matching the reference UI)
 * ------------------------------------------------------------------ */

export const LIGHT_COLORS: ThemeColors = {
  bg: '#FFFFFF',
  panel: '#F7F7FA',
  panelAlt: '#F1F1F6',
  header: '#FFFFFF',
  headerDark: '#F7F7FA',

  accent: '#8B3FE8',
  accentDim: '#9A86C8',
  link: '#6D28C9',
  glow: '#A78BFA',
  purple: '#8B3FE8',

  // Sent (right) is a very light surface; received (left) is lavender.
  outgoing: '#F7F7FA',
  incoming: '#E9E4FB',

  text: '#14141F',
  // 5.4:1 on white, 4.6:1 on the lavender bubble — AA for 12–13px previews.
  subtext: '#6B6B7B',
  border: '#ECECF1',
  borderGlow: 'rgba(139, 63, 232, 0.16)',
  glowInk: 'transparent',

  danger: '#E5484D',
  success: '#4CAF50',
  warning: '#F5A623',
};

export const LIGHT_GRADIENTS: ThemeGradients = {
  header: ['#FFFFFF', '#FFFFFF', '#FFFFFF'],
  accent: ['#8B3FE8', '#6D28C9'],
  bubbleMine: ['#F7F7FA', '#F7F7FA'],
  bubbleTheirs: ['#E9E4FB', '#E9E4FB'],
  voiceGlass: ['#E9E4FB', '#E9E4FB'],
  bubbleDeleted: ['rgba(247, 247, 250, 0.94)', 'rgba(255, 255, 255, 0.94)'],
  glassHeader: ['rgba(255,255,255,0.97)', 'rgba(255,255,255,0.90)'],
  glassBar: ['rgba(255,255,255,0)', 'rgba(255,255,255,0.92)', 'rgba(255,255,255,0.99)'],
  glassPanel: ['rgba(247,247,250,0.80)', 'rgba(241,241,246,0.65)'],
  cta: ['#4CAF50', '#43A047'],
};

/* ------------------------------------------------------------------ *
 * Dark preset tokens (deep near‑black, same purple/green accents)
 * ------------------------------------------------------------------ */

export const DARK_COLORS: ThemeColors = {
  bg: '#0E0E14',
  panel: '#16161C',
  panelAlt: '#1E1E26',
  header: '#16161C',
  headerDark: '#101016',

  accent: '#A78BFA',
  accentDim: '#7C6FB0',
  link: '#C4B5FD',
  glow: '#A78BFA',
  purple: '#A78BFA',

  outgoing: '#1E1E26',
  incoming: '#241E36',

  text: '#F5F5F7',
  subtext: '#9A9AA8',
  border: '#2A2A34',
  borderGlow: 'rgba(167, 139, 250, 0.24)',
  glowInk: 'transparent',

  danger: '#FF6B6B',
  success: '#57C46A',
  warning: '#F5A623',
};

export const DARK_GRADIENTS: ThemeGradients = {
  header: ['#16161C', '#16161C'],
  accent: ['#A78BFA', '#8B5CF6'],
  bubbleMine: ['#1E1E26', '#1E1E26'],
  bubbleTheirs: ['#241E36', '#241E36'],
  voiceGlass: ['#241E36', '#241E36'],
  bubbleDeleted: ['rgba(30,30,38,0.94)', 'rgba(14,14,20,0.94)'],
  glassHeader: ['rgba(22,22,28,0.97)', 'rgba(14,14,20,0.92)'],
  glassBar: ['rgba(14,14,20,0)', 'rgba(14,14,20,0.92)', 'rgba(14,14,20,0.99)'],
  glassPanel: ['rgba(30,30,38,0.80)', 'rgba(22,22,28,0.65)'],
  cta: ['#4CAF50', '#43A047'],
};

/* ------------------------------------------------------------------ *
 * Presets
 * ------------------------------------------------------------------ */

/** Plain round avatars are the default; flip to `true` to bring the neon ring back. */
export const AVATAR_RING = { enabled: false };
/** Greeting header on the Chats tab; flip off if it crowds the list. */
export const GREETING_HEADER = { enabled: true };

export const DEFAULT_CHAT: ChatPrefs = {
  bubbleRadius: 20,
  font: 'system',
  wallpaper: 'plain',
  wallpaperImage: null,
  wallpaperScrim: 0.5,
  wallpaperTint: null,
  effect: 'none',
};

export const PRESETS: Record<PresetId, ThemePreset> = {
  light: {
    id: 'light',
    name: 'Light',
    blurb:
      'LivOn in light mode — white backgrounds, purple nav, lavender received bubbles, green action buttons.',
    colors: LIGHT_COLORS,
    gradients: LIGHT_GRADIENTS,
    chat: { ...DEFAULT_CHAT },
  },
  dark: {
    id: 'dark',
    name: 'Dark',
    blurb:
      'LivOn in dark mode — near‑black surfaces, purple accents, green action buttons.',
    colors: DARK_COLORS,
    gradients: DARK_GRADIENTS,
    chat: { ...DEFAULT_CHAT },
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
    header: [c.header, mix(c.header, c.panelAlt, 0.55), c.header],
    accent: [c.accent, c.link],
    bubbleMine: [c.outgoing, c.outgoing, c.outgoing],
    bubbleTheirs: [mix(c.incoming, '#FFFFFF', dark ? 0.1 : 0.02), mix(c.incoming, '#FFFFFF', 0.04), c.incoming],
    voiceGlass: [
      withAlpha(mix(c.bg, c.panel, 0.35), 0.96),
      withAlpha(mix(c.bg, c.panel, 0.18), 0.94),
      withAlpha(c.bg, 0.96),
    ],
    bubbleDeleted: [withAlpha(c.panel, 0.94), withAlpha(c.bg, 0.94)],
    glassHeader: [withAlpha(c.panel, 0.97), withAlpha(c.bg, 0.9)],
    glassBar: [withAlpha(c.bg, 0), withAlpha(c.bg, 0.88), withAlpha(c.bg, 0.99)],
    glassPanel: [withAlpha(mix(c.panelAlt, c.text, 0.05), 0.8), withAlpha(c.panelAlt, 0.65)],
    cta: [c.link, mix(c.link, '#000000', 0.18)],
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
  const darkBg = isDark(c.bg);

  const readableOn = (fg: string, bg: string, ratio: number): string => {
    if (contrast(fg, bg) >= ratio) return fg;
    // White or near-black, whichever wins on this surface.
    const light = mix('#FFFFFF', c.accent, 0.04);
    const dark = mix('#0A0C10', c.accent, 0.04);
    return contrast(light, bg) >= contrast(dark, bg) ? light : dark;
  };

  c.text = readableOn(c.text, c.bg, 4.5);
  c.text = readableOn(c.text, c.outgoing, 3.2);
  c.text = readableOn(c.text, c.incoming, 3.2);

  if (contrast(c.subtext, c.bg) < 3) {
    c.subtext = mix(c.text, c.bg, 0.42);
  }
  if (contrast(c.accent, c.bg) < 2.4) {
    c.accent = mix(c.accent, darkBg ? '#FFFFFF' : '#000000', 0.35);
  }
  if (contrast(c.link, c.bg) < 3) {
    c.link = mix(c.link, darkBg ? '#FFFFFF' : '#000000', 0.28);
  }
  if (contrast(c.borderGlow, c.bg) < 1.35) {
    c.borderGlow = mix(c.bg, c.accent, 0.35);
  }
  return c;
}