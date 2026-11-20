/**
 * livOn theme palette.
 *
 * A theme is a flat set of semantic colour tokens plus a handful of structural
 * preferences (bubble radius, font, wallpaper). Screens never hard-code a
 * colour: they read the tokens from `useTheme()`, so Liv AI can restyle the app
 * by handing back a patch to this object.
 *
 * `midnight` is the original livOn look and is byte-for-byte the palette that
 * used to live in `src/theme.ts`, so an untouched install looks identical.
 */
import { Platform } from 'react-native';

export type ThemeColors = {
  // Surfaces
  bg: string;
  panel: string;
  panelAlt: string;
  header: string;
  headerDark: string;

  // Neon accents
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

export type FontChoice = 'system' | 'mono' | 'serif';
/**
 * `photo` draws the user's own background image behind the chat, washed with
 * a tint of the theme's `bg` so bubbles and day dividers stay readable on both
 * bright and dark pictures.
 */
export type WallpaperChoice = 'plain' | 'gradient' | 'photo';

/**
 * Ambient motion drawn over the chat wallpaper. Purely decorative: it sits
 * behind the bubbles and never receives touches.
 */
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
  /**
   * Public URL of the user's own chat background. Uploaded to the `avatars`
   * bucket (already public-read) so it survives cache eviction and reinstall,
   * unlike a gallery `content://` URI.
   */
  wallpaperImage: string | null;
  /**
   * How strongly the photo background is washed before the chat is drawn.
   * Higher keeps bubbles readable on busy or bright pictures. 0.5 is the
   * neutral default; 0 shows the photo untouched.
   */
  wallpaperScrim: number;
  /**
   * Hex colour of the wash. `null` means "use the theme's own background",
   * which keeps the photo feeling part of the current style. Liv AI may pick
   * a colour that matches the photo instead.
   */
  wallpaperTint: string | null;
  effect: EffectChoice;
};

export type PresetId = 'midnight' | 'cyberpunk' | 'aurora' | 'daylight' | 'sunset' | 'mono';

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

export function isDark(hex: string): boolean {
  return luminance(hex) < 0.45;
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
 * Gradients
 * ------------------------------------------------------------------ */

export function deriveGradients(c: ThemeColors): ThemeGradients {
  const dark = isDark(c.bg);
  return {
    header: [c.header, mix(c.header, c.panelAlt, 0.55), c.header],
    accent: [c.accent, c.link],
    bubbleMine: [mix(c.outgoing, '#FFFFFF', dark ? 0.28 : 0.12), mix(c.outgoing, '#FFFFFF', dark ? 0.1 : 0.04), c.outgoing],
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
 * Presets
 * ------------------------------------------------------------------ */

export const MIDNIGHT_COLORS: ThemeColors = {
  bg: '#05070D',
  panel: '#0B1220',
  panelAlt: '#111A2E',
  header: '#070B14',
  headerDark: '#04060C',

  accent: '#00E5FF',
  accentDim: '#0088A8',
  link: '#22D3EE',
  glow: '#00B4FF',
  purple: '#7C5CFF',

  outgoing: '#0A2E4A',
  incoming: '#0E1626',

  text: '#E6F7FF',
  subtext: '#6B8CAE',
  border: '#16243D',
  borderGlow: '#1E4D6B',

  danger: '#FF4D6D',
  success: '#22D3EE',
  warning: '#FFB020',
};

/** The exact hand-tuned gradients from the original design. */
export const MIDNIGHT_GRADIENTS: ThemeGradients = {
  header: ['#070B14', '#0A1526', '#070B14'],
  accent: ['#00E5FF', '#22D3EE'],
  bubbleMine: ['#12557F', '#0B3352', '#0A2E4A'],
  bubbleTheirs: ['#17243C', '#101A2C', '#0B1220'],
  voiceGlass: ['rgba(9, 16, 32, 0.96)', 'rgba(5, 9, 20, 0.94)', 'rgba(4, 7, 16, 0.96)'],
  bubbleDeleted: ['rgba(11, 15, 24, 0.94)', 'rgba(6, 9, 16, 0.94)'],
  glassHeader: ['rgba(10, 17, 30, 0.97)', 'rgba(5, 7, 13, 0.90)'],
  glassBar: ['rgba(5, 7, 13, 0.0)', 'rgba(5, 7, 13, 0.88)', 'rgba(5, 7, 13, 0.99)'],
  glassPanel: ['rgba(24, 36, 58, 0.80)', 'rgba(14, 22, 38, 0.65)'],
  cta: ['#22D3EE', '#00B8D4'],
};

export const DEFAULT_CHAT: ChatPrefs = {
  bubbleRadius: 14,
  font: 'system',
  wallpaper: 'plain',
  wallpaperImage: null,
  wallpaperScrim: 0.5,
  wallpaperTint: null,
  effect: 'none',
};

const preset = (
  id: PresetId,
  name: string,
  blurb: string,
  colors: ThemeColors,
  chat: Partial<ChatPrefs> = {},
  gradients?: ThemeGradients
): ThemePreset => ({
  id,
  name,
  blurb,
  colors,
  gradients: gradients ?? deriveGradients(colors),
  chat: { ...DEFAULT_CHAT, ...chat },
});

export const PRESETS: Record<PresetId, ThemePreset> = {
  midnight: preset(
    'midnight',
    'Midnight',
    'The original livOn look — obsidian surfaces, cyan neon.',
    MIDNIGHT_COLORS,
    {},
    MIDNIGHT_GRADIENTS
  ),
  cyberpunk: preset('cyberpunk', 'Cyberpunk', 'Hot magenta, electric cyan, deep violet glass.', {
    bg: '#0A0410',
    panel: '#160A22',
    panelAlt: '#21102F',
    header: '#0E0618',
    headerDark: '#07020C',
    accent: '#FF2D95',
    accentDim: '#B01060',
    link: '#00F0FF',
    glow: '#FF2D95',
    purple: '#A855F7',
    outgoing: '#3A0B4F',
    incoming: '#1A0B24',
    text: '#F7E9FF',
    subtext: '#A98BC4',
    border: '#2A1240',
    borderGlow: '#6A1E8A',
    danger: '#FF5470',
    success: '#00F0FF',
    warning: '#FFC24B',
  }),
  aurora: preset('aurora', 'Aurora', 'Minimal forest green with mint light.', {
    bg: '#04100C',
    panel: '#0A1A14',
    panelAlt: '#10261D',
    header: '#061410',
    headerDark: '#030B08',
    accent: '#34F5A5',
    accentDim: '#128A5C',
    link: '#7DFFCB',
    glow: '#34F5A5',
    purple: '#5EEAD4',
    outgoing: '#0B3B2A',
    incoming: '#0D211A',
    text: '#E8FFF5',
    subtext: '#7CA796',
    border: '#123A2C',
    borderGlow: '#1E6B50',
    danger: '#FF6B6B',
    success: '#34F5A5',
    warning: '#FFD166',
  }),
  daylight: preset(
    'daylight',
    'Daylight',
    'A clean, light minimal theme with a green accent.',
    {
      bg: '#F4F7FB',
      panel: '#FFFFFF',
      panelAlt: '#EAF0F8',
      header: '#FFFFFF',
      headerDark: '#EDF2F9',
      accent: '#0E8F72',
      accentDim: '#0A6C56',
      link: '#128C7E',
      glow: '#25D366',
      purple: '#7C5CFF',
      outgoing: '#D9FDD3',
      incoming: '#FFFFFF',
      text: '#0B1B17',
      subtext: '#5D726B',
      border: '#DCE5E0',
      borderGlow: '#B9D8CB',
      danger: '#D93025',
      success: '#128C7E',
      warning: '#B26A00',
    },
    { bubbleRadius: 16 }
  ),
  sunset: preset('sunset', 'Sunset', 'Warm ember orange over dark wood.', {
    bg: '#140A0A',
    panel: '#241010',
    panelAlt: '#2E1613',
    header: '#180B0A',
    headerDark: '#0E0505',
    accent: '#FF8A3D',
    accentDim: '#B85A1E',
    link: '#FFB067',
    glow: '#FF7A29',
    purple: '#FF5C8A',
    outgoing: '#4A1E10',
    incoming: '#231414',
    text: '#FFF1E6',
    subtext: '#C09A85',
    border: '#3A1D16',
    borderGlow: '#6B3223',
    danger: '#FF5470',
    success: '#FFB067',
    warning: '#FFD166',
  }),
  mono: preset('mono', 'Mono', 'Pure greyscale, no colour at all.', {
    bg: '#0B0B0C',
    panel: '#141416',
    panelAlt: '#1C1C1F',
    header: '#0E0E10',
    headerDark: '#070708',
    accent: '#EDEDED',
    accentDim: '#8A8A90',
    link: '#D6D6DA',
    glow: '#BDBDC4',
    purple: '#B4B4BA',
    outgoing: '#2A2A2E',
    incoming: '#17171A',
    text: '#F2F2F2',
    subtext: '#9A9AA0',
    border: '#26262A',
    borderGlow: '#3A3A40',
    danger: '#E5E5E5',
    success: '#EDEDED',
    warning: '#C9C9C9',
  }),
};

export const PRESET_IDS = Object.keys(PRESETS) as PresetId[];

export function isPresetId(value: unknown): value is PresetId {
  return typeof value === 'string' && value in PRESETS;
}

/* ------------------------------------------------------------------ *
 * Readability guard
 * ------------------------------------------------------------------ */

/**
 * A theme is user-generated, so it can be unreadable. Nudge the text tokens
 * until they clear a WCAG-ish floor against the surfaces they sit on. Colours
 * that already pass are returned untouched, so the default palette is stable.
 */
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
