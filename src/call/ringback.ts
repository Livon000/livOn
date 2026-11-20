/**
 * Caller-side ringback tone.
 *
 * While a Shadow Call rings out, the caller should hear the same "tuuut …
 * tuuut" a normal phone plays — the receiver's side is rung by the Android
 * call notification / in-app banner. The tone itself is synthesised by the
 * `LivonNotifications` native module (`CallRingback.kt`), so this file is only
 * the typed bridge plus the foreground guard.
 *
 * The native methods landed in 1.0.37. Older binaries simply no-op, which
 * keeps the JS shippable over OTA.
 */
import { AppState, NativeModules, Platform } from 'react-native';

const native: any = Platform.OS === 'android' ? (NativeModules as any).LivonNotifications : null;

/** True while the caller should be hearing the ringback. */
let wanted = false;

function play(): void {
  if (!native?.startRingback) return;
  try {
    native.startRingback();
  } catch {
    // A missing tone must never break the call.
  }
}

function silence(): void {
  if (!native?.stopRingback) return;
  try {
    native.stopRingback();
  } catch {
    // best effort
  }
}

/**
 * Backgrounded apps ring through the Android call notification instead, so
 * the tone is muted when livOn leaves the foreground and resumed on return —
 * otherwise the notification and the ringback would ring together.
 */
function onAppState(next: string) {
  if (next === 'active') {
    if (wanted) play();
  } else {
    silence();
  }
}

let watching = false;

function watchAppState() {
  if (watching) return;
  watching = true;
  AppState.addEventListener('change', onAppState);
}

export function startRingback(): void {
  watchAppState();
  wanted = true;
  if (AppState.currentState === 'active') play();
}

export function stopRingback(): void {
  wanted = false;
  silence();
}
