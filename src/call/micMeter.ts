/**
 * Live microphone level (0..1) for Shadow Call — the value that drives the
 * silhouette auras. The native `LivonMic` module RMS's a short AudioRecord
 * window every ~90 ms; this wrapper EMA-smooths it so the aura glows instead
 * of jittering, and exposes it as a tiny state store.
 *
 * Used by the call engine: start while a call connects, stop on teardown.
 * Telephony-source capture lives alongside WebRTC (both are foreground/own
 * use on the same app), so no extra permission dance is needed.
 */
import { DeviceEventEmitter, NativeModules } from 'react-native';

const Native: any = NativeModules.LivonMic ?? null;

export const micMeterAvailable = !!Native;

const EMA = 0.35; // how fast the smoothed level chases the raw one

type Listener = (level: number) => void;

let listeners = new Set<Listener>();
let sub: { remove(): void } | null = null;
let raw = 0;

function onEvent(event: any) {
  const level = Math.max(0, Math.min(1, Number(event?.level ?? 0)));
  raw = raw + (level - raw) * EMA;
  listeners.forEach(listener => listener(raw));
}

/** Returns false when the native module or the permission is missing. */
export async function startMicMeter(): Promise<boolean> {
  if (!Native) return false;
  if (sub) return true;
  try {
    await Native.startMeter();
    raw = 0;
    sub = DeviceEventEmitter.addListener('onMicLevel', onEvent);
    return true;
  } catch {
    return false;
  }
}

export async function stopMicMeter(): Promise<void> {
  if (!Native) return;
  try {
    await Native.stopMeter();
  } catch {
    // best effort
  }
  sub?.remove();
  sub = null;
  raw = 0;
}

/** Tracks a smoothing consumer (e.g. the aura layer). */
export function onMicLevel(listener: Listener): () => void {
  listeners.add(listener);
  listener(raw);
  return () => {
    listeners.delete(listener);
  };
}
