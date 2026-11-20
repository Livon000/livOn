/**
 * Local Liv AI interpreter.
 *
 * This is the offline brain: a deterministic phrase parser that covers the
 * requests people actually type ("make my bubbles neon pink", "minimal green
 * theme", "rounder corners"). It runs instantly, costs nothing and is the
 * fallback whenever the cloud function is unreachable, unconfigured, or slow.
 */
import {
  PRESETS,
  isPresetId,
  mix,
  normalizeHex,
  type PresetId,
} from '../theme';
import type { LivReply, ThemePatch, ThemeSnapshot } from './types';

type ColourWord = { hex: string; names: string[] };

const COLOURS: ColourWord[] = [
  { hex: '#FF2D95', names: ['hot pink', 'neon pink', 'pink', 'magenta', 'fuchsia'] },
  { hex: '#A855F7', names: ['purple', 'violet', 'lavender'] },
  { hex: '#6366F1', names: ['indigo'] },
  { hex: '#3B82F6', names: ['royal blue', 'blue'] },
  { hex: '#0EA5E9', names: ['sky blue', 'sky', 'azure'] },
  { hex: '#22D3EE', names: ['cyan', 'aqua', 'turquoise'] },
  { hex: '#14B8A6', names: ['teal'] },
  { hex: '#34F5A5', names: ['mint'] },
  { hex: '#22C55E', names: ['green', 'emerald'] },
  { hex: '#A3E635', names: ['lime'] },
  { hex: '#FACC15', names: ['yellow', 'gold', 'golden'] },
  { hex: '#FF8A3D', names: ['orange', 'amber'] },
  { hex: '#EF4444', names: ['red', 'crimson'] },
  { hex: '#F472B6', names: ['rose', 'blush'] },
  { hex: '#E6F7FF', names: ['white', 'ice'] },
  { hex: '#0B1220', names: ['black', 'obsidian'] },
  { hex: '#8A8A90', names: ['grey', 'gray', 'silver'] },
  { hex: '#8B5E3C', names: ['brown'] },
  { hex: '#0B1E3A', names: ['navy'] },
];

const PRESET_WORDS: { id: PresetId; words: string[] }[] = [
  { id: 'cyberpunk', words: ['cyberpunk', 'neon', 'synthwave', 'vaporwave', 'blade runner'] },
  { id: 'aurora', words: ['aurora', 'forest', 'jungle', 'emerald theme'] },
  { id: 'daylight', words: ['daylight', 'light mode', 'bright theme', 'white theme', 'minimal'] },
  { id: 'sunset', words: ['sunset', 'sunrise', 'warm', 'ember', 'cozy'] },
  { id: 'mono', words: ['monochrome', 'greyscale', 'grayscale', 'mono', 'black and white'] },
  { id: 'midnight', words: ['midnight', 'original', 'default', 'livon theme'] },
];

function findColour(text: string): string | null {
  const hex = text.match(/#?\b([0-9a-f]{6})\b/i);
  if (hex) {
    const normalized = normalizeHex(hex[0]);
    if (normalized) return normalized;
  }
  for (const colour of COLOURS) {
    for (const name of colour.names) {
      if (new RegExp(`\\b${name}\\b`).test(text)) return colour.hex;
    }
  }
  return null;
}

function findPreset(text: string): PresetId | null {
  for (const entry of PRESET_WORDS) {
    for (const word of entry.words) {
      if (text.includes(word)) return entry.id;
    }
  }
  return null;
}

type Target = 'background' | 'bubbles' | 'text' | 'accent' | 'none';

function findTarget(text: string): Target {
  if (/\b(bubble|bubbles|message|messages|chat bubble|chat bubbles)\b/.test(text)) return 'bubbles';
  if (/\b(background|wallpaper|backdrop|behind the chat|chat area)\b/.test(text)) return 'background';
  if (/\b(text|font color|font colour|lettering|writing)\b/.test(text)) return 'text';
  if (/\b(accent|highlight|button|buttons|link|links|glow|border|neon)\b/.test(text)) return 'accent';
  return 'none';
}

const clampRadius = (n: number) => Math.max(0, Math.min(30, Math.round(n)));

/**
 * Turn a prompt into a theme patch plus a short human reply.
 * Never throws: an unmatched prompt still gets an honest answer.
 */
export function interpretLocally(prompt: string, current: ThemeSnapshot): LivReply {
  const text = ` ${prompt.toLowerCase().replace(/\s+/g, ' ').trim()} `;
  const patch: ThemePatch = {};
  const notes: string[] = [];
  let photoHint: string | null = null;

  // --- reset -----------------------------------------------------------
  if (/\b(reset|restore|undo|default theme|original look|start over|clear the theme)\b/.test(text)) {
    return {
      reply: 'Reset to the original livOn look. Tap anything else if you want to keep styling.',
      patch: {
        preset: 'midnight',
        colors: {},
        chat: {
          bubbleRadius: 14,
          font: 'system',
          wallpaper: 'plain',
          wallpaperImage: null,
          wallpaperScrim: 0.5,
          wallpaperTint: null,
          effect: 'none',
        },
      },
      source: 'local',
    };
  }

  // --- preset / named look --------------------------------------------
  const preset = findPreset(text);
  if (preset) {
    patch.preset = preset;
    notes.push(`${PRESETS[preset].name} palette`);
  }

  // --- structural knobs ------------------------------------------------
  const chat: NonNullable<ThemePatch['chat']> = {};
  if (/\b(pill|pill-shaped|rounded|rounder|curvy|bubbly|soft corners)\b/.test(text)) {
    chat.bubbleRadius = /\bpill\b/.test(text) ? 28 : 22;
    notes.push('rounder bubbles');
  }
  if (/\b(square|sharp|boxy|angular|hard corners)\b/.test(text)) {
    chat.bubbleRadius = 2;
    notes.push('square bubbles');
  }
  if (/\b(mono|monospace|code font|typewriter|terminal)\b/.test(text)) {
    chat.font = 'mono';
    notes.push('mono font');
  } else if (/\b(serif|elegant font|classic font|times)\b/.test(text)) {
    chat.font = 'serif';
    notes.push('serif font');
  } else if (/\b(normal font|default font|system font|plain font)\b/.test(text)) {
    chat.font = 'system';
    notes.push('system font');
  }
  if (/\b(photo|picture|image|gallery|my pic)\b/.test(text) && /\b(wallpaper|background)\b/.test(text)) {
    if (/\b(remove|clear|delete|get rid of|no|off|turn off|switch off)\b/.test(text)) {
      chat.wallpaper = 'plain';
      chat.wallpaperImage = null;
      chat.wallpaperScrim = 0.5;
      chat.wallpaperTint = null;
      notes.push('photo background removed');
    } else if (current.chat.wallpaperImage) {
      chat.wallpaper = 'photo';
      notes.push('your own photo behind the chat');
    } else {
      photoHint = 'Pick a photo in CHAT BACKGROUND below and I’ll put it behind the chat.';
    }
  } else if (/\bgradient\b/.test(text) && /\b(wallpaper|background)\b/.test(text)) {
    chat.wallpaper = 'gradient';
    notes.push('gradient wallpaper');
  } else if (/\b(plain|flat|solid)\b/.test(text) && /\b(wallpaper|background)\b/.test(text)) {
    chat.wallpaper = 'plain';
    notes.push('plain background');
  }

  // --- ambient effect ---------------------------------------------------
  // Check "off" first: "stop the rain" also contains "rain".
  if (
    /\b(no|stop|remove|clear|turn off|switch off|kill|disable)\b[^.]{0,20}\b(effect|rain|snow|sparkles?|glitter|stars?|hearts?)\b/.test(
      text
    ) ||
    /\b(no|without)\s+(effect|animation|particles)\b/.test(text)
  ) {
    chat.effect = 'none';
    notes.push('calm background');
  } else if (/\b(rain|raining|rainy|monsoon|drizzle|drizzling|storm|stormy|downpour)\b/.test(text)) {
    chat.effect = 'rain';
    notes.push('rain on your chat');
  } else if (/\b(snow|snowing|snowy|snowfall|winter|blizzard)\b/.test(text)) {
    chat.effect = 'snow';
    notes.push('falling snow');
  } else if (/\b(sparkles?|glitter|glittering|stars?|starry|stardust|magic|shimmer)\b/.test(text)) {
    chat.effect = 'sparkles';
    notes.push('sparkles');
  } else if (/\b(hearts?|romance|romantic|valentine)\b/.test(text)) {
    chat.effect = 'hearts';
    notes.push('floating hearts');
  }

  if (Object.keys(chat).length) patch.chat = chat;

  // --- colours, clause by clause --------------------------------------
  const base = { ...PRESETS[patch.preset ?? current.preset].colors, ...(patch.preset ? {} : current.colors) };
  const colours: NonNullable<ThemePatch['colors']> = {};
  const clauses = text.split(/\s*(?:,|;|\.|\band\b|\bthen\b|\balso\b|\bwith\b)\s*/).filter(Boolean);

  for (const clause of clauses) {
    const colour = findColour(clause);
    if (!colour) continue;
    let target = findTarget(clause);
    if (target === 'none') {
      // No explicit noun: apply to the accent, the most common intent.
      target = 'accent';
    }
    if (target === 'background') {
      colours.bg = colour;
      colours.panel = mix(colour, '#FFFFFF', 0.06);
      colours.panelAlt = mix(colour, '#FFFFFF', 0.1);
      colours.header = mix(colour, '#000000', 0.2);
      notes.push(`background ${colour}`);
    } else if (target === 'bubbles') {
      colours.outgoing = colour;
      colours.incoming = mix(colour, base.bg, 0.6);
      notes.push(`bubbles ${colour}`);
    } else if (target === 'text') {
      colours.text = colour;
      notes.push(`text ${colour}`);
    } else {
      colours.accent = colour;
      colours.link = mix(colour, '#FFFFFF', 0.2);
      colours.glow = colour;
      colours.borderGlow = mix(colour, base.bg, 0.35);
      notes.push(`accent ${colour}`);
    }
  }
  if (Object.keys(colours).length) patch.colors = colours;

  // --- replies ---------------------------------------------------------
  const hasPatch =
    !!patch.preset ||
    !!patch.chat ||
    (patch.colors && Object.keys(patch.colors).length > 0);

  if (!hasPatch) {
    return {
      reply:
        photoHint ??
        "I can restyle livOn for you — try “cyberpunk theme”, “make my bubbles pink and rounder”, " +
          '“light minimal theme”, “mono font” or “gradient wallpaper”.',
      patch: {},
      source: 'local',
    };
  }

  const summary = notes.length ? notes.join(', ') : 'your request';
  return {
    reply: `Done — ${summary}. Everything stays inside livOn.`,
    patch,
    source: 'local',
  };
}

export { isPresetId };
