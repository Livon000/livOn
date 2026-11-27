import { DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

/** Voice notes. */

const Native: any = NativeModules.LivonAudio;

/** Voice notes are Android-only for now; iOS has no native module yet. */
export const supportsVoice = Platform.OS === 'android' && !!Native;

export type Take = {
  /** `file://` path in the app cache. */
  path: string;
  durationMs: number;
  sizeBytes: number;
  /** 32 peak levels (0..100) sampled while recording. */
  waveform?: number[];
};

export type AudioEvent =
  | 'onRecordingProgress'
  | 'onRecordingMax'
  | 'onPlaybackStarted'
  | 'onPlaybackProgress'
  | 'onPlaybackLevel'
  | 'onPlaybackEnd'
  | 'onPlaybackPaused';

/** Native events land on the global device emitter. NativeEventEmitter would
 * also work, but it needs the module to implement addListener/removeListeners
 * and adds a hop that the new architecture can drop; the global emitter is the
 * direct path the events actually travel.
 */
export function onAudioEvent(event: AudioEvent, listener: (payload: any) => void): () => void {
  if (!supportsVoice) return () => {};
  const sub = DeviceEventEmitter.addListener(event, listener);
  return () => sub.remove();
}

const MIC_ASKED_KEY = '@livon/micAsked';

/**
 * Asks for the microphone and reports how it ended.
 * `blocked` is Android's "Don't ask again": the OS will not show the dialog any
 * more, so the caller must stop asking and point at Settings instead.
 * The 'asked-once' flag (stored in AsyncStorage) ensures the system prompt
 * is shown only on the first request; afterwards we read the live status
 * and return based on the flag.
 */
export type MicPermissionResult = 'granted' | 'denied' | 'blocked';

export async function requestMicPermission(): Promise<MicPermissionResult> {
  if (Platform.OS === 'ios') return 'granted';
  if (!supportsVoice) return 'denied';

  // Always read the live permission status first.
  const live = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (live) return 'granted';

  // Check the 'asked-once' flag: if the user has permanently blocked us,
  // do not show the system prompt again – point at Settings instead.
  const askedBefore = await AsyncStorage.getItem(MIC_ASKED_KEY);
  if (askedBefore === '1') {
    // User permanently blocked (Android "Don't ask again"); do not prompt.
    return 'blocked';
  }

  // First request: show the system prompt and remember that we asked.
  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
    title: 'Microphone',
    message: 'livOn needs the microphone to record Neural Drops.',
    buttonPositive: 'Allow',
    buttonNegative: 'Not now',
  });
  if (result === PermissionsAndroid.RESULTS.GRANTED) {
    // Remember that we asked (so we don't prompt again).
    await AsyncStorage.setItem(MIC_ASKED_KEY, '1').catch(() => {});
    return 'granted';
  }
  // User denied (but not permanently blocked – they can change in Settings).
  // Still remember that we asked so the prompt doesn't repeat endlessly.
  await AsyncStorage.setItem(MIC_ASKED_KEY, '1').catch(() => {});
  return result === PermissionsAndroid.RESULTS.NEVER_ASK_AGAIN ? 'blocked' : 'denied';
}

/** Call-time helper: a call should ask every time it starts, voice notes should not. */
export async function ensureMicPermission(): Promise<boolean> {
  // iOS has no PermissionsAndroid: the only grant a call needs is the system
  // microphone prompt, which WebRTC's getUserMedia raises itself.
  if (Platform.OS === 'ios') return true;
  if (!supportsVoice) return false;
  const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (already) return true;

  // For calls, we still request once; the flag from requestMicPermission
  // is used by the UI to decide whether to show the hint.
  const result = await requestMicPermission();
  return result === 'granted';
}

export async function hasMicPermission(): Promise<boolean> {
  if (!supportsVoice) return false;
  return PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
}

export async function startRecording(maxDurationMs: number): Promise<void> {
  if (!supportsVoice) throw new Error('Voice notes are not available on this device');
  await Native.startRecording(maxDurationMs);
}

export async function stopRecording(): Promise<Take> {
  return Native.stopRecording();
}

export async function cancelRecording(): Promise<void> {
  if (!supportsVoice) return;
  await Native.cancelRecording();
}

export async function readFileBase64(path: string): Promise<string> {
  if (!supportsVoice) throw new Error('Voice notes are not available on this device');
  return Native.readFileBase64(path);
}

export async function deleteRecording(path: string): Promise<void> {
  if (!supportsVoice) return;
  try {
    await Native.deleteRecording(path);
  } catch {
    // Cache cleanup is best-effort; the OS reclaims it anyway.
  }
}

export async function playAudio(source: string): Promise<void> {
  if (!supportsVoice) return;
  await Native.startPlayback(source);
}

export async function pauseAudio(): Promise<boolean> {
  if (!supportsVoice) return false;
  return Native.pausePlayback();
}

export async function resumeAudio(): Promise<boolean> {
  if (!supportsVoice) return false;
  return Native.resumePlayback();
}

/** Moves the play head, in ms. Safe at any point in a note's life: a seek that
 * lands while the file is still preparing is queued by the native module, one
 * that races the end of a note resolves quietly.
 */
export async function seekAudio(positionMs: number): Promise<void> {
  if (!supportsVoice) return;
  try {
    await Native.seekTo(Math.max(0, Math.round(positionMs)));
  } catch {
    // Nothing to seek (the player was released); the bubble keeps its state.
  }
}

export async function stopAudio(): Promise<void> {
  if (!supportsVoice) return;
  await Native.stopPlayback();
}

/** `mm:ss`, with the minutes dropped for short clips in tight spaces. */
export function formatDuration(ms: number): string {
  const total = Math.max(0, Math.round(ms / 1000));
  const m = Math.floor(total / 60);
  const s = total % 60;
  return `${m}:${String(s).padStart(2, '0')}`;
}