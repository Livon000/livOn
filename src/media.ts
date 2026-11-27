import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { SUPABASE_ANON_KEY, SUPABASE_URL, supabase } from './supabase';

/**
 * Photos, videos and music for livOn.
 *
 * Picking photos/videos is react-native-image-picker (already used for
 * avatars). Everything else lives in the in-app `LivonMedia` native module:
 * the audio picker, streaming uploads (a 60 MB video must never become a JS
 * string) and the full-screen viewer.
 */

const Native: any = NativeModules.LivonMedia;

export const supportsMedia = Platform.OS === 'android' && !!Native;

export type MediaKind = 'image' | 'video';

/** Where a photo/video comes from. */
export type MediaSource = 'library' | 'camera';

/** Longest clip the camera is allowed to record, in seconds. */
const CAMERA_VIDEO_LIMIT_S = 180;

export type PickedMedia = {
  uri: string;
  kind: MediaKind;
  width: number;
  height: number;
  durationMs: number;
  mime: string;
  fileName: string;
  /** Poster frame for videos, generated locally. */
  thumbUri: string | null;
  sizeBytes: number;
};

export type PickedTrack = {
  path: string;
  name: string;
  durationMs: number;
  sizeBytes: number;
  mime: string;
};

/** Backdrops: `self` repeats the frame behind itself; anything else is two hex stops. */
export type Backdrop = { id: string; label: string };

export const BACKDROPS: Backdrop[] = [
  { id: 'self', label: 'AUTO' },
  { id: '#00E5FF:#7C5CFF', label: 'CYAN' },
  { id: '#FF2D95:#7C5CFF', label: 'MAGENTA' },
  { id: '#00FFC6:#0088A8', label: 'TOXIC' },
  { id: '#FFB020:#FF4D6D', label: 'SOLAR' },
];

/** `self` / `#aabbcc:#ddeeff` -> LinearGradient colours. */
export function backdropColors(id?: string | null): string[] {
  if (id && id.includes(':')) return id.split(':');
  return ['#101A2C', '#05070D'];
}

/**
 * Friendly text for an image-picker error code, shared by every screen that
 * opens the camera or gallery (media messages, avatars). `permission` is what
 * we get when the OS has photo/camera access switched off — livOn itself does
 * not request `CAMERA` (the system camera app owns it).
 */
export function pickerErrorText(code: string, message?: string): string {
  switch (code) {
    case 'camera_unavailable':
      return 'No camera is available on this device.';
    case 'permission':
      return 'Photo access is off. Allow it in Settings and try again.';
    default:
      return message || code;
  }
}

function pickerError(code: string, message?: string): Error {
  return new Error(pickerErrorText(code, message));
}

export async function pickMedia(
  kind: MediaKind,
  source: MediaSource = 'library'
): Promise<PickedMedia | null> {
  if (!supportsMedia) return null;

  const common = {
    mediaType: kind === 'image' ? ('photo' as const) : ('video' as const),
    includeBase64: false,
    videoQuality: 'high' as const,
  };

  // Phones shoot 12–108 MP photos; sending those originals takes ages and can
  // fail to decode in the bubble. 2048 px is still sharp at any chat size and
  // typically makes the upload 5–10× smaller.
  const photoOptions =
    kind === 'image'
      ? { maxWidth: 2048, maxHeight: 2048, quality: 0.8 as const, conversionQuality: 0.9 }
      : {};

  const result =
    source === 'camera'
      ? await launchCamera({
          ...common,
          ...photoOptions,
          cameraType: 'back',
          // Keep the capture in the app's cache; the sender uploads it right away.
          saveToPhotos: false,
          ...(kind === 'video' ? { durationLimit: CAMERA_VIDEO_LIMIT_S } : {}),
        })
      : await launchImageLibrary({ ...common, ...photoOptions, selectionLimit: 1 });

  if (result.didCancel) return null;
  if (result.errorCode) throw pickerError(result.errorCode, result.errorMessage);
  const asset = result.assets?.[0];
  if (!asset?.uri) return null;

  const isVideo = kind === 'video';
  let thumbUri: string | null = null;
  if (isVideo) {
    try {
      thumbUri = await Native.videoThumbnail(asset.uri, 900);
    } catch {
      thumbUri = null;
    }
  }

  return {
    uri: asset.uri,
    kind,
    width: asset.width ?? 0,
    height: asset.height ?? 0,
    // image-picker reports video duration in seconds.
    durationMs: isVideo ? Math.round((asset.duration ?? 0) * 1000) : 0,
    mime: asset.type || (isVideo ? 'video/mp4' : 'image/jpeg'),
    fileName: asset.fileName || (isVideo ? 'video.mp4' : 'photo.jpg'),
    thumbUri,
    sizeBytes: asset.fileSize ?? 0,
  };
}

export async function pickAudio(): Promise<PickedTrack | null> {
  if (!supportsMedia) return null;
  return Native.pickAudio();
}

/** Uploads a local file to a Storage object URL, streaming it natively. */
export async function uploadFile(
  objectUrl: string,
  uri: string,
  contentType: string
): Promise<void> {
  if (!supportsMedia) throw new Error('Media is not available on this device');
  const {
    data: { session },
  } = await supabase.auth.getSession();
  if (!session) throw new Error('Not authenticated');
  await Native.uploadFile(
    objectUrl,
    uri,
    contentType,
    session.access_token,
    SUPABASE_ANON_KEY
  );
}

export function storageObjectUrl(bucket: string, path: string): string {
  const encoded = path
    .split('/')
    .map(segment => encodeURIComponent(segment))
    .join('/');
  return `${SUPABASE_URL}/storage/v1/object/${bucket}/${encoded}`;
}

export function onUploadProgress(
  listener: (id: string, sent: number, total: number) => void
): () => void {
  if (!supportsMedia) return () => {};
  const sub = DeviceEventEmitter.addListener('onUploadProgress', (e: any) => {
    if (!e) return;
    listener(e.id, e.sent ?? 0, e.total ?? 0);
  });
  return () => sub.remove();
}

export function deleteLocalFile(path?: string | null) {
  if (!path || !supportsMedia) return;
  Native.deleteFile(path);
}

/**
 * Audition of a catalog track. `startMs` starts the backing part-way in, which
 * is how a karaoke drop resumes from a point picked on its waveform.
 */
export function previewAudioUrl(url: string, startMs = 0) {
  if (!supportsMedia) return;
  Native.previewUrl(url, Math.max(0, Math.round(startMs)));
}

/** Moves the audition player, used while scrubbing a karaoke waveform. */
export function previewAudioSeek(positionMs: number) {
  if (!supportsMedia) return;
  Native.previewSeek(Math.max(0, Math.round(positionMs)));
}

export function stopPreview() {
  if (!supportsMedia) return;
  Native.stopPreview();
}

export type ViewerOptions = {
  mediaUrl: string;
  thumbUrl?: string | null;
  isVideo: boolean;
  backdrop?: string | null;
  musicUrl?: string | null;
  musicTitle?: string | null;
  caption?: string | null;
  /** Hide the viewer's SAVE button (view-once media must not be kept). */
  allowSave?: boolean;
};

/**
 * Plays the call-end beep on the native side (Android only).
 */
export async function playCallEndSound() {
  const native = NativeModules.LivonMedia
  if (native?.playCallEndSound) {
    native.playCallEndSound()
  }
}

/**
 * Opens the native full-screen viewer. Resolves when it closes — that's the
 * moment a one-time / two-time view is spent.
 */
export async function openViewer(options: ViewerOptions): Promise<boolean> {
  if (!supportsMedia) return false;
  await Native.openViewer({
    mediaUrl: options.mediaUrl,
    thumbUrl: options.thumbUrl ?? null,
    isVideo: options.isVideo,
    backdrop: options.backdrop ?? null,
    musicUrl: options.musicUrl ?? null,
    musicTitle: options.musicTitle ?? null,
    caption: options.caption ?? null,
    allowSave: options.allowSave !== false,
  });
  return true;
}
