/**
 * Call-audio routing.
 *
 * WebRTC chooses the communication audio mode for us, but it has no JS surface
 * for the speakerphone switch. The native bridge flips the platform route:
 * AudioManager on Android, AVAudioSession on iOS. The JS surface is identical.
 */
import { NativeModules } from 'react-native';

const Native: any = (NativeModules as any)?.LivonCallAudio ?? null;

export const supportsCallAudioRoute = !!Native;

export async function setSpeakerphone(on: boolean): Promise<void> {
  if (!supportsCallAudioRoute) return;
  try {
    await Native.setSpeakerphoneOn(!!on);
  } catch {
    // Routing is best-effort; the call still works on the default route.
  }
}

/**
 * Marks a linked call as active so Android can hold a wake lock and turn the
 * screen off against a cheek (proximity), the way the system dialer does.
 * Proximity is only applied on the earpiece route; with the speaker on the
 * screen should stay lit.
 */
export async function setCallActive(active: boolean, speaker: boolean): Promise<void> {
  if (!Native?.setCallActive) return;
  try {
    await Native.setCallActive(!!active, !!speaker);
  } catch {
    // Screen behaviour is a nicety; the call keeps working.
  }
}

/** Restore the normal (non-call) audio route after an ended call. */
export async function resetCallAudio(): Promise<void> {
  if (!supportsCallAudioRoute) return;
  try {
    await Native.reset();
  } catch {
    // best effort
  }
}
