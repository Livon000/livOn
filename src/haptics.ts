/**
 * Haptics.
 *
 * React Native has no cross-platform haptics API, and we deliberately avoid a
 * dependency for it: the app already ships a small native module
 * (`LivonNotifications`), so the Android effect lives there and uses the
 * platform's tuned haptic feedback — a real "tick", not a motor buzz.
 *
 * Everything is best-effort: a phone with haptics disabled, or a simulator,
 * simply feels nothing. It must never affect sending a message.
 */
import { NativeModules, Platform, Vibration } from 'react-native';

const native: any = (NativeModules as any)?.LivonNotifications ?? null;

/** Tuned effects exposed by the native module. */
export type HapticStyle = 'light' | 'medium' | 'heavy' | 'success' | 'error';

/** Fire a short physical tick. */
export function haptic(style: HapticStyle = 'light'): void {
  try {
    if (native?.haptic) {
      native.haptic(style);
      return;
    }
    // iOS fallback: a single short vibration.
    if (Platform.OS === 'ios') Vibration.vibrate();
  } catch {
    // Decorative only.
  }
}

/** Light tick — tapping rows, tabs, small controls. */
export const tap = () => haptic('light');

/** Medium knock — sending a message. */
export const impact = () => haptic('medium');

/** Confirm — sign-in finished, profile saved. */
export const success = () => haptic('success');
