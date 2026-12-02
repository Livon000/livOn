/**
 * Camera permission.
 *
 * The microphone already has a helper in `audio.ts` because voice notes needed
 * it first. Video calls add the camera, and it is requested at the moment the
 * camera is actually about to be used — never at launch — so a user who only
 * ever makes voice calls is never asked.
 */
import { PermissionsAndroid, Platform } from 'react-native';

export async function ensureCameraPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  try {
    const already = await PermissionsAndroid.check(PermissionsAndroid.PERMISSIONS.CAMERA);
    if (already) return true;
    const result = await PermissionsAndroid.request(PermissionsAndroid.PERMISSIONS.CAMERA, {
      title: 'Camera for video calls',
      message:
        'livOn uses the camera only while you are in a video call. You can still take the call with voice only.',
      buttonPositive: 'Allow',
      buttonNegative: 'Not now',
    });
    return result === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}
