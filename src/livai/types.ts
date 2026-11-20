/**
 * Liv AI — shared shapes.
 *
 * The assistant speaks one language internally: a `ThemePatch`. It can switch a
 * preset, override colour tokens and tune chat structure — nothing else. That
 * is the whole sandbox: the model never sees a network, a file or another app.
 */
import type { ChatPrefs, PresetId, ThemeColors } from '../theme';

export type ThemePatch = {
  preset?: PresetId;
  colors?: Partial<ThemeColors>;
  chat?: Partial<ChatPrefs>;
};

export type LivReply = {
  /** What Liv AI says back in the conversation. */
  reply: string;
  patch: ThemePatch;
  source: 'cloud' | 'local';
};

export type ThemeSnapshot = {
  preset: PresetId;
  colors: ThemeColors;
  chat: ChatPrefs;
};
