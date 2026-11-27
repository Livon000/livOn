import { interpretLocally } from '../src/livai/local';
import { LIGHT_COLORS, PRESETS, ensureReadable, contrast, normalizeHex } from '../src/theme';

const current = {
  preset: 'light' as const,
  colors: LIGHT_COLORS,
  chat: {
    bubbleRadius: 14,
    font: 'system' as const,
    wallpaper: 'plain' as const,
    wallpaperImage: null,
    wallpaperScrim: 0.5,
    wallpaperTint: null,
    effect: 'none' as const,
  },
};

describe('Liv AI local interpreter', () => {
  it('switches to a named preset', () => {
    const reply = interpretLocally('give me a dark theme', current);
    expect(reply.patch.preset).toBe('dark');
    expect(reply.reply).toMatch(/dark/i);
  });

  it('scopes a colour to bubbles and rounds them', () => {
    const reply = interpretLocally('make my bubbles pink and rounder', current);
    expect(reply.patch.colors?.outgoing).toBe('#FF2D95');
    expect(reply.patch.chat?.bubbleRadius).toBe(22);
  });

  it('splits background and accent clauses', () => {
    const reply = interpretLocally('black background with a purple accent', current);
    expect(reply.patch.colors?.bg).toBe('#0B1220');
    expect(reply.patch.colors?.accent).toBe('#A855F7');
  });

  it('accepts an explicit hex', () => {
    const reply = interpretLocally('set the accent to #12ab34', current);
    expect(reply.patch.colors?.accent).toBe('#12AB34');
  });

  it('resets to the shipped look', () => {
    const reply = interpretLocally('reset everything', current);
    expect(reply.patch.preset).toBe('light');
    expect(reply.patch.chat?.bubbleRadius).toBe(14);
  });

  it('always answers, even when it did not understand', () => {
    const reply = interpretLocally('what is the weather', current);
    expect(reply.reply.length).toBeGreaterThan(20);
    expect(reply.patch).toEqual({});
  });

  it('never throws on odd input', () => {
    expect(() => interpretLocally('', current)).not.toThrow();
    expect(() => interpretLocally('🙃🙃🙃', current)).not.toThrow();
  });
});

describe('Liv AI ambient effects', () => {
  it.each([
    ['make it rain on my chat', 'rain'],
    ['rainy night in Kochi', 'rain'],
    ['let it snow here', 'snow'],
    ['add some sparkles', 'sparkles'],
    ['starry night vibes', 'sparkles'],
    ['send floating hearts', 'hearts'],
  ])('turns "%s" into the %s effect', (prompt, effect) => {
    const reply = interpretLocally(prompt, current);
    expect(reply.patch.chat?.effect).toBe(effect);
  });

  it('switches the effect off again', () => {
    const wet = { ...current, chat: { ...current.chat, effect: 'rain' as const } };
    expect(interpretLocally('stop the rain', wet).patch.chat?.effect).toBe('none');
    expect(interpretLocally('no effect please', wet).patch.chat?.effect).toBe('none');
  });

  it('clears the effect on a full reset', () => {
    const reply = interpretLocally('reset everything', current);
    expect(reply.patch.chat?.effect).toBe('none');
  });

  it('does not add an effect for colour-only requests', () => {
    const reply = interpretLocally('make my bubbles pink', current);
    expect(reply.patch.chat?.effect).toBeUndefined();
  });
});

describe('Liv AI chat backgrounds', () => {
  const withPhoto = {
    ...current,
    chat: {
      ...current.chat,
      wallpaper: 'photo' as const,
      wallpaperImage: 'https://example.supabase.co/storage/v1/object/public/avatars/me/bg-1.jpg',
    },
  };

  it('re-applies a photo the user already uploaded', () => {
    const reply = interpretLocally('use my photo as the background', withPhoto);
    expect(reply.patch.chat?.wallpaper).toBe('photo');
  });

  it('removes the photo background and its image', () => {
    const reply = interpretLocally('remove the picture background', withPhoto);
    expect(reply.patch.chat?.wallpaper).toBe('plain');
    expect(reply.patch.chat?.wallpaperImage).toBeNull();
  });

  it('asks for a photo when none has been picked', () => {
    const reply = interpretLocally('make my photo the wallpaper', current);
    expect(reply.patch.chat?.wallpaper).toBeUndefined();
    expect(reply.reply).toMatch(/pick a photo/i);
  });

  it('clears a stored photo on a full reset', () => {
    const reply = interpretLocally('reset everything', withPhoto);
    expect(reply.patch.chat?.wallpaperImage).toBeNull();
  });
});

describe('theme guard rails', () => {
  it('only stores known chat effects', () => {
    const { sanitizeChat } = require('../src/theme/store');
    expect(sanitizeChat({ effect: 'rain' })).toEqual({ effect: 'rain' });
    expect(sanitizeChat({ effect: 'hearts' })).toEqual({ effect: 'hearts' });
    expect(sanitizeChat({ effect: 'confetti' })).toEqual({});
    expect(sanitizeChat({ effect: 42 })).toEqual({});
    expect(sanitizeChat({ effect: null })).toEqual({});
  });

  it('accepts a photo wallpaper only from an https URL', () => {
    const { sanitizeChat } = require('../src/theme/store');
    expect(sanitizeChat({ wallpaper: 'photo' })).toEqual({ wallpaper: 'photo' });
    expect(sanitizeChat({ wallpaperImage: 'https://x.supabase.co/a.jpg' })).toEqual({
      wallpaperImage: 'https://x.supabase.co/a.jpg',
    });
    // A background is never allowed to point at a local file or plain http.
    expect(sanitizeChat({ wallpaperImage: 'file:///etc/passwd' })).toEqual({});
    expect(sanitizeChat({ wallpaperImage: 'http://x/a.jpg' })).toEqual({});
    expect(sanitizeChat({ wallpaperImage: null })).toEqual({ wallpaperImage: null });
  });

  it('keeps the photo wash inside a drawable range', () => {
    const { sanitizeChat } = require('../src/theme/store');
    expect(sanitizeChat({ wallpaperScrim: 0.62 })).toEqual({ wallpaperScrim: 0.62 });
    // Too faint to protect text, or so strong the photo is gone.
    expect(sanitizeChat({ wallpaperScrim: -1 })).toEqual({ wallpaperScrim: 0 });
    expect(sanitizeChat({ wallpaperScrim: 3 })).toEqual({ wallpaperScrim: 0.8 });
    expect(sanitizeChat({ wallpaperScrim: 'dark' })).toEqual({});
    expect(sanitizeChat({ wallpaperScrim: Number.NaN })).toEqual({});
  });

  it('accepts only a real hex colour for the wash tint', () => {
    const { sanitizeChat } = require('../src/theme/store');
    expect(sanitizeChat({ wallpaperTint: '#0b2a4a' })).toEqual({ wallpaperTint: '#0B2A4A' });
    expect(sanitizeChat({ wallpaperTint: null })).toEqual({ wallpaperTint: null });
    expect(sanitizeChat({ wallpaperTint: 'navy' })).toEqual({});
    expect(sanitizeChat({ wallpaperTint: 'url(javascript:1)' })).toEqual({});
    // A photo URL is never a colour.
    expect(sanitizeChat({ wallpaperTint: 'https://evil.example/x.jpg' })).toEqual({});
  });
  it('normalises hex and rejects junk', () => {
    expect(normalizeHex('#abc')).toBe('#AABBCC');
    expect(normalizeHex('00e5ff')).toBe('#00E5FF');
    expect(normalizeHex('rgb(0,0,0)')).toBeNull();
  });

  it('fixes text that disappears into the background', () => {
    const fixed = ensureReadable({ ...LIGHT_COLORS, text: '#FFFFFF' });
    expect(contrast(fixed.text, fixed.bg)).toBeGreaterThan(4);
  });

  it('keeps the shipped palette untouched', () => {
    const fixed = ensureReadable(LIGHT_COLORS);
    expect(fixed.text).toBe(LIGHT_COLORS.text);
    expect(fixed.subtext).toBe(LIGHT_COLORS.subtext);
    expect(fixed.accent).toBe(LIGHT_COLORS.accent);
  });

  it('keeps both presets readable', () => {
    const light = PRESETS.light.colors;
    expect(contrast(light.text, light.bg)).toBeGreaterThan(7);
    expect(contrast(light.text, light.outgoing)).toBeGreaterThan(4);

    const dark = PRESETS.dark.colors;
    expect(contrast(dark.text, dark.bg)).toBeGreaterThan(7);
    expect(contrast(dark.text, dark.outgoing)).toBeGreaterThan(4);
  });
});

describe('theme undo', () => {
  it('steps back exactly one change, and only once', () => {
    const { useThemeStore } = require('../src/theme/store');
    useThemeStore.getState().reset();
    expect(useThemeStore.getState().previous).toBeNull();
    expect(useThemeStore.getState().undo()).toBe(false);

    useThemeStore.getState().patch({ preset: 'dark' });
    expect(useThemeStore.getState().presetId).toBe('dark');

    useThemeStore.getState().patch({ chat: { bubbleRadius: 4 } });
    expect(useThemeStore.getState().theme.chat.bubbleRadius).toBe(4);

    // One step back: radius, not the preset.
    expect(useThemeStore.getState().undo()).toBe(true);
    expect(useThemeStore.getState().theme.chat.bubbleRadius).not.toBe(4);
    expect(useThemeStore.getState().presetId).toBe('dark');

    // The slot is spent.
    expect(useThemeStore.getState().previous).toBeNull();
    expect(useThemeStore.getState().undo()).toBe(false);

    useThemeStore.getState().reset();
  });

  it('does not burn an undo slot on a no-op patch', () => {
    const { useThemeStore } = require('../src/theme/store');
    useThemeStore.getState().reset();
    useThemeStore.getState().undo();
    useThemeStore.getState().patch({});
    expect(useThemeStore.getState().previous).toBeNull();
  });
});
