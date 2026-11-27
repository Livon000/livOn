import { DeviceEventEmitter, NativeModules, PermissionsAndroid, Platform } from 'react-native';

/**
 * Voice notes.
 *
 * Recording and playback are handled by the in-app `LivonAudio` native module
 * (MediaRecorder / MediaPlayer) so the app carries no audio dependency. The
 * JS side here is just the typed surface plus the event plumbing.
 */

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
  | 'onPlaybackError'
  | 'onPlaybackPaused';

/**
 * Native events land on the global device emitter. NativeEventEmitter would
 * also work, but it needs the module to implement addListener/removeListeners
 * and adds a hop that the new architecture can drop; the global emitter is the
 * direct path the events actually travel.
 */
export function onAudioEvent(event: AudioEvent, listener: (payload: any) => void): () => void {
  if (!supportsVoice) return () => {};
  const sub = DeviceEventEmitter.addListener(event, listener);
  return () => sub.remove();
}

/**
 * Asks for the microphone. Called when the chat opens rather than mid-press,
 * because a permission dialog appearing under a held finger would cancel the
 * gesture the user just started.
 */
export async function ensureMicPermission(): Promise<boolean> {
  // iOS has no PermissionsAndroid: the only grant a call needs is the system
  // microphone prompt, which WebRTC's getUserMedia raises itself.
  if (Platform.OS === 'ios') return true;
  if (!supportsVoice) return false;
  const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO);
  if (already) return true;

  const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.RECORD_AUDIO, {
    title: 'Microphone',
    message: 'livOn needs the microphone to record Neural Drops.',
    buttonPositive: 'Allow',
    buttonNegative: 'Not now',
  });
  return result === PermissionsAndroid.RESULTS.GRANTED;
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

/**
 * Moves the play head, in ms. Safe at any point in a note's life: a seek that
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
