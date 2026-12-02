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

/** Default palette (dark, the app's default look). Prefer `useThemeColors()`. */
export const colors = PRESETS.dark.colors;

/** Default gradients. Prefer `useTheme().gradients` inside components. */
export const gradients = PRESETS.dark.gradients;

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
  // The old violet/purple are now teal so the game and call surfaces belong to
  // the same palette as the rest of the app.
  teal: '#5BC0BE',
  tealDeep: '#2F8F8D',
  /** @deprecated old name for the teal accent; kept for call surfaces. */
  violet: '#5BC0BE',
  /** 1px glowing edge used on chips and pills. */
  edge: 'rgba(0, 243, 255, 0.35)',
  edgeSoft: 'rgba(0, 243, 255, 0.18)',
  mintEdge: 'rgba(0, 243, 255, 0.45)',
  /** @deprecated old name for the teal edge; kept for call surfaces. */
  violetEdge: 'rgba(91, 192, 190, 0.45)',
  /** Waveform ramp, mint -> cyan -> teal. */
  wave: ['#00FFA3', '#00FFA3', '#00F3FF', '#38BDF8', '#5BC0BE', '#2F8F8D', '#2F8F8D'],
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

/** Deterministic avatar colour from a string, drawn from the app palette. */
export function avatarColor(seed: string) {
  const palette = [
    '#5BC0BE', '#3A8FA8', '#3A506B', '#2F8F8D', '#4A7FA5',
    '#7FD1CF', '#547A9E', '#6AAFB0', '#3D6E8F', '#1F7C79',
  ];
  let hash = 0;
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  return palette[Math.abs(hash) % palette.length];
}

export function formatTime(ts: number) {
  const d = new Date(ts);
  return d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Right-hand time on a chat row, in one readable scale as it recedes:
 * a clock time today, "Yesterday", a weekday inside the last week, then
 * "25 Nov" — with the year once it is a different year.
 *
 * The old fallback printed the locale's numeric date ("11/25/26"), which sat
 * awkwardly beside "2:57 PM" and "Yesterday" and read as month-first to a
 * reader of day-first dates.
 */
export function formatListTime(ts: number) {
  const d = new Date(ts);
  const today = new Date();
  const sameDay = d.toDateString() === today.toDateString();
  if (sameDay) return formatTime(ts);
  const yesterday = new Date(today);
  yesterday.setDate(today.getDate() - 1);
  if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';

  // Count calendar days, not 24-hour blocks: 23:50 yesterday to 00:10 today is
  // one day back, not one hundredth.
  const startOfDay = (date: Date) =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const daysAgo = Math.round((startOfDay(today) - startOfDay(d)) / 86_400_000);
  if (daysAgo > 0 && daysAgo < 7) return d.toLocaleDateString([], { weekday: 'short' });
  if (d.getFullYear() === today.getFullYear()) {
    return d.toLocaleDateString([], { day: 'numeric', month: 'short' });
  }
  return d.toLocaleDateString([], { day: 'numeric', month: 'short', year: 'numeric' });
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
  return PRESETS.dark;
}