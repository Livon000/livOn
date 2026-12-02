/**
 * Fixed call palette.
 *
 * Calls are the one place where the design is deliberately dark in both app
 * themes: a video/voice surface should look like a call, not like the settings
 * page, and the same controls must stay legible over live camera frames. These
 * values do NOT read from the theme, so switching Appearance never changes the
 * call UI's contrast.
 *
 * Contrast on #05070D (WCAG 2.1, normal text):
 *   text     #F4F7FB  18.74:1   AAA
 *   subtext  #A8B8C8   9.93:1   AAA
 *   accent   #5BC0BE   9.30:1   AAA   (the app's teal)
 *   success  #2FD08A  10.08:1   AAA
 *   danger   #FF5A72   6.67:1   AA
 */
export const CALL_COLORS = {
  /** Page/background behind the call */
  surface: '#05070D',
  /** Panels that sit on the surface (buttons, sheets) */
  surfaceAlt: '#0F1724',
  /** Raised card, e.g. incoming-call banner */
  panel: '#111A27',
  /** Hairlines and control outlines */
  border: 'rgba(244, 247, 251, 0.14)',
  text: '#F4F7FB',
  subtext: '#A8B8C8',
  accent: '#5BC0BE',
  success: '#2FD08A',
  danger: '#FF5A72',
} as const;
