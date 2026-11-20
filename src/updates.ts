import { DeviceEventEmitter, NativeModules, Platform } from 'react-native';
import { SUPABASE_URL } from './supabase';

/**
 * In-app updates for the sideloaded Android build.
 *
 * Android does not allow silent APK installs outside the Play Store, so the
 * flow is: fetch `latest.json` from Supabase Storage, compare version codes,
 * download the matching APK through `LivonUpdater`, then hand it to the system
 * package installer. The user confirms the install once.
 *
 * The release script (`npm run release`) uploads the APKs and rewrites
 * `latest.json`; nothing here needs editing for a new version.
 */

const Native: any = NativeModules.LivonUpdater;

export const UPDATER_AVAILABLE = Platform.OS === 'android' && !!Native;

export const UPDATE_BUCKET = 'app-updates';
export const UPDATE_MANIFEST_URL = `${SUPABASE_URL}/storage/v1/object/public/${UPDATE_BUCKET}/latest.json`;

/** Deep link used by update-announcement notifications. */
export const UPDATE_LINK = 'livon://update';

/** True for `livon://update` (the announcement notification's tap target). */
export function isUpdateLink(url: string | null | undefined): boolean {
  if (!url) return false;
  return url === UPDATE_LINK || url.startsWith(`${UPDATE_LINK}?`);
}

export type UpdateManifest = {
  versionCode: number;
  versionName: string;
  /** APK URLs keyed by Android ABI, e.g. `arm64-v8a`. */
  apks?: Record<string, string>;
  /** Fallback when no ABI matches. */
  apkUrl?: string;
  notes?: string;
  mandatory?: boolean;
  publishedAt?: string;
};

export type AppVersion = {
  versionCode: number;
  versionName: string;
};

/** Current installed version, read from the Android package manager. */
export async function getCurrentVersion(): Promise<AppVersion> {
  if (!UPDATER_AVAILABLE) return { versionCode: 0, versionName: '' };
  const [versionCode, versionName] = await Promise.all([
    Native.getVersionCode(),
    Native.getVersionName(),
  ]);
  return { versionCode: Number(versionCode) || 0, versionName: String(versionName || '') };
}

/** Device ABIs, most preferred first (`arm64-v8a`, `armeabi-v7a`, ...). */
export async function getSupportedAbis(): Promise<string[]> {
  if (!UPDATER_AVAILABLE) return [];
  const abis = await Native.getSupportedAbis();
  return Array.isArray(abis) ? abis.map(String) : [];
}

/**
 * Returns the newest manifest when it is newer than the installed build,
 * otherwise null. Throws on network / malformed-manifest errors.
 */
export async function fetchLatestUpdate(): Promise<UpdateManifest | null> {
  if (!UPDATER_AVAILABLE) return null;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(`${UPDATE_MANIFEST_URL}?t=${Date.now()}`, {
      signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(`Update server returned HTTP ${response.status}.`);
    }

    const manifest = (await response.json()) as UpdateManifest;
    if (!manifest || !Number.isFinite(manifest.versionCode) || !manifest.versionName) {
      throw new Error('The update file is invalid.');
    }

    const current = await getCurrentVersion();
    return manifest.versionCode > current.versionCode ? manifest : null;
  } finally {
    clearTimeout(timer);
  }
}

/** Chooses the APK for this device's CPU architecture. */
export async function apkUrlFor(manifest: UpdateManifest): Promise<string | null> {
  const apks = manifest.apks ?? {};
  const abis = await getSupportedAbis();
  for (const abi of abis) {
    if (apks[abi]) return apks[abi];
  }
  return manifest.apkUrl ?? Object.values(apks)[0] ?? null;
}

/**
 * Downloads the APK and opens Android's installer. Rejects with code
 * `install_permission` when the user must first allow "install unknown apps".
 */
export async function downloadAndInstall(apkUrl: string, versionName: string): Promise<void> {
  if (!UPDATER_AVAILABLE) {
    throw new Error('Updates are only available in the Android app.');
  }

  const trustedPrefix = `${SUPABASE_URL}/storage/v1/object/public/${UPDATE_BUCKET}/`;
  if (!apkUrl.startsWith(trustedPrefix)) {
    throw new Error('The update URL is not trusted.');
  }

  await Native.downloadAndInstall(apkUrl, `livOn-${versionName}.apk`);
}

export function onUpdateProgress(listener: (progress: number) => void): () => void {
  if (!UPDATER_AVAILABLE) return () => {};
  const sub = DeviceEventEmitter.addListener('livon:updateProgress', (event: any) => {
    const value = Number(event?.progress);
    listener(Number.isFinite(value) ? value : -1);
  });
  return () => sub.remove();
}

type CheckHandler = (manual: boolean) => void;

let checkHandler: CheckHandler | null = null;
let pendingManualCheck = false;

/** Lets Settings trigger the same check the launch prompt uses. */
export function registerUpdateCheckHandler(handler: CheckHandler): () => void {
  checkHandler = handler;
  if (pendingManualCheck) {
    pendingManualCheck = false;
    handler(true);
  }
  return () => {
    if (checkHandler === handler) checkHandler = null;
  };
}

export function requestUpdateCheck() {
  if (checkHandler) {
    checkHandler(true);
  } else {
    // The gate has not mounted yet; run the check as soon as it does.
    pendingManualCheck = true;
  }
}
