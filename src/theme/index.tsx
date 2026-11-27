/** 
 * Theme entry point.
 * 
 * `ThemeProvider` loads the saved theme, `useTheme()` returns the resolved
 * theme, and `useThemedStyles()` rebuilds a screen's StyleSheet whenever the
 * tokens change. The legacy static exports stay for code that has not been
 * migrated yet; they always describe the **currently active** preset.
 */
import React from 'react';
import { Appearance } from 'react-native';
import { PRESETS } from './palette';
import type { ResolvedTheme } from './store';
import { useThemeStore } from './store';

export * from './palette';
export * from './typography';
export type { AppearanceChoice, ResolvedTheme, ThemePatch } from './store';
export { CALL_COLORS } from './callTokens';
export {
  applyThemePatch,
  getTheme,
  resetTheme,
  sanitizeChat,
  sanitizeColors,
  useThemeStore,
} from './store';

/* ------------------------------------------------------------------ *'
 * Hooks
 * ------------------------------------------------------------------ */

export function ThemeProvider({ children }: { children: React.ReactNode }) {
  const hydrate = useThemeStore(state => state.hydrate);
  React.useEffect(() => {
    hydrate();
  }, [hydrate]);

  // While the user is on "System", a change in the OS appearance repaints the
  // app immediately instead of waiting for the next cold start.
  React.useEffect(() => {
    const sub = Appearance.addChangeListener(() => {
      const state = useThemeStore.getState();
      if (state.appearance === 'system') state.setAppearance('system');
    });
    return () => sub.remove();
  }, []);

  return <>{children}</>;
}

/** The whole resolved theme. Re-renders only when the theme actually changes. */
export function useTheme(): ResolvedTheme {
  return useThemeStore(state => state.theme);
}

/** Just the colour tokens — the common case. */
export function useThemeColors(): ResolvedTheme['colors'] {
  return useThemeStore(state => state.theme.colors);
}

/** Build a StyleSheet from the live theme.
 *
 * The factory must be defined at module scope (a stable reference) so the memo
 * can skip rebuilding on unrelated re-renders:
 *
 *   const makeStyles = ({ colors }: ResolvedTheme) => StyleSheet.create({...});
 *   const styles = useThemedStyles(makeStyles);
 */
export function useThemedStyles<T>(factory: (theme: ResolvedTheme) => T): T {
  const theme = useTheme();
  return React.useMemo(() => factory(theme), [factory, theme]);
}

/* ------------------------------------------------------------------ *'
 * Static defaults (legacy)
 * ------------------------------------------------------------------ */

/** Default palette. Prefer `useThemeColors()` inside components. */
export const colors = PRESETS.light.colors;

/** Default gradients. Prefer `useTheme().gradients` inside components. */
export const gradients = PRESETS.light.gradients;

/**
 * The shared brand palette — kept for call-screen gradients; restyle via
 * Liv AI patches or by updating these tokens in the light/dark presets.
 */
export const brand = {
  obsidian: '#03070D',
  panel: '#08121E',
  mint: '#00FFA3',
  cyan: '#00F3FF',
  sky: '#38BDF8',
  violet: '#D946EF',
  purple: '#A855F7',
  /** 1px glowing edge used on chips and pills. */
  edge: 'rgba(0, 243, 255, 0.35)',
  edgeSoft: 'rgba(0, 243, 255, 0.18)',
  mintEdge: 'rgba(0, 243, 255, 0.45)',
  violetEdge: 'rgba(217, 70, 239, 0.45)',
  /** Waveform ramp, mint -> cyan -> violet. */
  wave: ['#00FFA3', '#00FFA3', '#00F3FF', '#38BDF8', '#A855F7', '#D946EF', '#D946EF'],
};

/** Neon glow shadow for cards, buttons and bubbles. */
export const glow = (color: string, radius = 12, opacity = 0.55) => ({
  shadowColor: color,
  shadowOpacity: opacity,
  shadowRadius: radius,
  shadowOffset: { width: 0, height: 0 },
  elevation: Math.round(radius / 3),
});

export function initials(name?: string, phone?: string) {
  const src = (name || '').trim();
  if (src) {
    const parts = src.split(/\s+/).slice(0, 2);
    return parts.map(p => p[0]?.toUpperCase() ?? '').join('');
  }
  if (phone) return phone.slice(-2);
  return '?';
}

/** Deterministic neon avatar colour from a string. */
export function avatarColor(seed: string) {
  const palette = [
    '#00E5FF', '#7C5CFF', '#00B4FF', '#22D3EE', '#4D7CFF',
    '#00FFC6', '#8B5CF6', '#38BDF8', '#2DD4BF', '#A855F7',
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

export function formatTime(ts: number) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

export function formatListTime(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay) return formatTime(ts);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: '2-digit', year: '2-digit' });
}

export function formatDayDivider(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  if (d.toDateString() === today.toDateString()) return 'Today';
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], { day: '2-digit', month: 'long', year: 'numeric' });
}

/** Reset the cached styles when the saved theme is cleared (tests, sign-out). */
export function defaultTheme() {
  return PRESETS.light;
}