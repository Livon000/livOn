/**
 * Type tokens.
 *
 * Plus Jakarta Sans is bundled in `android/app/src/main/assets/fonts` and in
 * the iOS app bundle. Every screen addresses the family through these tokens
 * (never a raw string), so swapping the face later is a one-file change.
 */
export const FONTS = {
  regular: 'PlusJakartaSans-Regular',
  medium: 'PlusJakartaSans-Medium',
  semibold: 'PlusJakartaSans-SemiBold',
  bold: 'PlusJakartaSans-Bold',
  extrabold: 'PlusJakartaSans-ExtraBold',
} as const;

export type FontWeightToken = keyof typeof FONTS;

export const TYPOGRAPHY = {
  /** 34px page title ("Chats", "Calls", "People", "Settings"). */
  display: {
    fontFamily: FONTS.extrabold,
    fontSize: 34,
    lineHeight: 40,
    letterSpacing: -0.8,
  },
  greeting: {
    fontFamily: FONTS.medium,
    fontSize: 14,
    lineHeight: 19,
    letterSpacing: 0.1,
  },
  /** Section heading inside a card. */
  heading: {
    fontFamily: FONTS.bold,
    fontSize: 16,
    lineHeight: 21,
    letterSpacing: -0.2,
  },
  /** List row title / primary line. */
  rowTitle: {
    fontFamily: FONTS.semibold,
    fontSize: 16,
    lineHeight: 22,
    letterSpacing: -0.2,
  },
  body: {
    fontFamily: FONTS.regular,
    fontSize: 15,
    lineHeight: 21,
  },
  /** Secondary line under a row title. */
  caption: {
    fontFamily: FONTS.regular,
    fontSize: 13.5,
    lineHeight: 19,
  },
  /** Small uppercase label above a field or group. */
  label: {
    fontFamily: FONTS.bold,
    fontSize: 11,
    lineHeight: 15,
    letterSpacing: 1.3,
    textTransform: 'uppercase',
  },
  button: {
    fontFamily: FONTS.bold,
    fontSize: 15,
    lineHeight: 20,
    letterSpacing: 0.1,
  },
} as const;
