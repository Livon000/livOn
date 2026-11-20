/**
 * Push notifications (FCM) for livOn.
 *
 * Flow:
 *  1. On sign-in we ask Firebase for this device's token and store it in
 *     `public.device_tokens` so the server knows where to send pushes.
 *  2. A Postgres trigger fires an Edge Function on every new message, which
 *     looks up the recipient's tokens and calls FCM.
 *  3. Android shows the notification — even when the app is closed.
 *
 * The module degrades gracefully: if Firebase isn't configured (no
 * google-services.json), every call is a no-op instead of crashing.
 *
 * API note: @react-native-firebase/messaging v27 is a *modular* API —
 * `getMessaging()` returns the instance. There is no default export, so we
 * resolve the factory at load time and fall back to the older namespaced
 * default export if the package shape ever changes again.
 */
import { NativeModules, PermissionsAndroid, Platform } from 'react-native';
import { supabase } from './supabase';
import { buildDeclineCallLink, buildIncomingCallLink } from './call/callLinks';
import type { IncomingCallPush } from './call/callSignaling';

type MessagingInstance = any;

/** App's own native module: creates the notification channel, posts foreground notifications. */
const native: any = (NativeModules as any)?.LivonNotifications ?? null;

/**
 * Resolves the factory that produces a messaging instance.
 * `null` means push is unavailable on this build.
 */
let factory: ((app?: any) => MessagingInstance) | null = null;

try {
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const mod = require('@react-native-firebase/messaging');

  if (typeof mod?.getMessaging === 'function') {
    // v22+ modular API (what we ship with).
    factory = mod.getMessaging;
  } else if (typeof mod?.default === 'function') {
    // Legacy namespaced API, kept as a fallback.
    factory = mod.default;
  }
} catch {
  factory = null;
}

/**
 * iOS push needs a `GoogleService-Info.plist` (a native file) plus APNs
 * entitlements, so it can only ship inside a new iOS build. Until that build
 * exists, never construct a messaging instance on iOS: touching Firebase
 * without a configured default app raises a native exception that a JS
 * `try/catch` cannot intercept. Flip this once the plist is in the target and
 * `AppDelegate` calls `FirebaseApp.configure()`.
 */
const PUSH_PLATFORM_READY = Platform.OS === 'android';

/**
 * Returns a live messaging instance, or `null` if Firebase is unavailable or
 * misconfigured. Never throws — a broken push setup must not break the app.
 */
function instance(): MessagingInstance | null {
  if (!PUSH_PLATFORM_READY) return null;
  if (!factory) return null;
  try {
    return factory() ?? null;
  } catch {
    return null;
  }
}

/** Guards against registering the same device repeatedly on one launch. */
let registering = false;

/** Ask for POST_NOTIFICATIONS (Android 13+). Returns true if granted. */
export async function requestNotificationPermission(): Promise<boolean> {
  if (Platform.OS !== 'android') return true;
  if (Number(Platform.Version) < 33) return true;

  try {
    const granted = await PermissionsAndroid.request(
      PermissionsAndroid.PERMISSIONS.POST_NOTIFICATIONS
    );
    return granted === PermissionsAndroid.RESULTS.GRANTED;
  } catch {
    return false;
  }
}

/**
 * Creates the Android notification channel that FCM payloads reference.
 *
 * Android 8+ routes every notification through a channel and *silently drops*
 * any notification whose channel does not exist — so this must run before the
 * first push arrives. The channel is also created natively at app start (see
 * LivonNotifications.ensureChannel); this call keeps it in sync from JS.
 */
export async function ensureNotificationChannel(): Promise<void> {
  if (!native?.createChannel) return;
  try {
    native.createChannel('livOn messages', 4); // 4 = IMPORTANCE_HIGH (heads-up)
  } catch {
    // best effort
  }
}

/**
 * Posts a notification straight away. Used for messages that arrive while the
 * app is open — Android does not display FCM notification payloads on its own
 * in the foreground.
 */
export function showLocalNotification(
  id: string,
  title: string,
  body: string,
  deepLink: string
): void {
  if (!native?.showNotification) return;
  try {
    native.showNotification(id, title, body, deepLink);
  } catch {
    // best effort
  }
}

/**
 * Posts a high-priority incoming-call notification (full-screen intent where
 * the OS allows it, plus Answer/Decline actions). Used by the FCM background
 * handler, so it must never depend on React state.
 */
export function showCallNotification(payload: IncomingCallPush): void {
  if (!native?.showCallNotification) {
    // Older native builds fall back to a normal chat notification.
    showLocalNotification(
      `call-${payload.sessionId}`,
      payload.name || 'livOn',
      payload.kind === 'corom' ? 'started a Corom call' : 'is calling you',
      'livon://open-chat'
    );
    return;
  }
  try {
    const name = payload.name || 'livOn';
    const body =
      payload.kind === 'corom'
        ? `${name} started a Corom call${payload.coromName ? ` · ${payload.coromName}` : ''}`
        : `${name} is calling you`;

    native.showCallNotification(
      String(payload.sessionId),
      name,
      body,
      buildIncomingCallLink(payload, false),
      buildIncomingCallLink(payload, true),
      buildDeclineCallLink(String(payload.sessionId))
    );
  } catch {
    // best effort
  }
}

/**
 * Tells the user a call rang out without being answered.
 *
 * Tapping it opens the chat, so a missed call is one tap from being returned
 * rather than a silent disappearance.
 */
export function showMissedCallNotification(name: string, chatId: string, peerId: string): void {
  const link = chatId
    ? `livon://open-chat?chatId=${encodeURIComponent(chatId)}&peerId=${encodeURIComponent(
        peerId
      )}`
    : 'livon://open-chat';
  showLocalNotification(
    `missed-${chatId || 'call'}-${Date.now()}`,
    name || 'livOn',
    'Missed call',
    link
  );
}

/**
 * The device's current ringer mode: `silent`, `vibrate` or `normal`.
 *
 * Used by the in-app ringer so a phone on silent does not buzz, and so the
 * caller-side tone can stay quiet the way a normal dialer would.
 */
export async function getRingerMode(): Promise<'silent' | 'vibrate' | 'normal'> {
  if (!native?.getRingerMode) return 'normal';
  try {
    const mode = await native.getRingerMode();
    return mode === 'silent' || mode === 'vibrate' ? mode : 'normal';
  } catch {
    return 'normal';
  }
}

/** Remove the incoming-call notification once answered / declined / ended. */
export function cancelCallNotification(): void {
  if (!native?.cancelCallNotification) return;
  try {
    native.cancelCallNotification();
  } catch {
    // best effort
  }
}

/** Returns (and clears) the `livon://` link the app was last opened with. */
export async function getPendingDeepLink(): Promise<string | null> {
  if (!native?.getPendingDeepLink) return null;
  try {
    const link = await native.getPendingDeepLink();
    return link ? String(link) : null;
  } catch {
    return null;
  }
}

/**
 * Returns (and clears) the chat a push notification was opened from.
 *
 * The FCM SDK copies a notification's `data` payload into the intent that
 * launches the app, so this survives the app process being killed — which
 * RNFirebase's own `getInitialNotification` does not always do.
 */
export async function getPendingChat(): Promise<{ chatId: string; peerId: string } | null> {
  if (!native?.getPendingChat) return null;
  try {
    const chat = await native.getPendingChat();
    if (!chat?.chatId) return null;
    return { chatId: String(chat.chatId), peerId: String(chat.peerId ?? '') };
  } catch {
    return null;
  }
}

/** Register this device and persist its FCM token under the current user. */
export async function registerForPush(): Promise<string | null> {
  if (registering) return null;
  registering = true;

  const messaging = instance();
  if (!messaging) {
    registering = false;
    return null;
  }

  try {
    const ok = await requestNotificationPermission();
    if (!ok) return null;

    // The channel must exist before any push can be displayed.
    await ensureNotificationChannel();

    // iOS only — Android grants automatically.
    await messaging.registerDeviceForRemoteMessages?.().catch(() => {});

    const token = await messaging.getToken();
    if (!token) return null;

    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return null;

    const platform = Platform.OS === 'ios' ? 'ios' : 'android';

    // Upsert so re-installs / token rotations replace the old row.
    const { error } = await supabase.from('device_tokens').upsert(
      {
        user_id: user.id,
        token,
        platform,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'token' }
    );
    if (error) console.log('[push] token store failed:', error.message);

    // Keep the DB in sync if Firebase rotates the token later.
    messaging.onTokenRefresh?.(async (fresh: string) => {
      try {
        await supabase
          .from('device_tokens')
          .upsert(
            { user_id: user.id, token: fresh, platform, updated_at: new Date().toISOString() },
            { onConflict: 'token' }
          );
      } catch {
        // best effort
      }
    });

    return token;
  } catch (e: any) {
    console.log('[push] registerForPush failed:', e?.message ?? e);
    return null;
  } finally {
    registering = false;
  }
}

/** Remove this device's token (call on sign-out). */
export async function unregisterPush(): Promise<void> {
  const messaging = instance();
  if (!messaging) return;
  try {
    const token = await messaging.getToken();
    if (token) await supabase.from('device_tokens').delete().eq('token', token);
  } catch {
    // best effort
  }
}

/**
 * Foreground messages: Android does not auto-display these, so we surface them
 * ourselves via a local notification.
 */
export function listenForeground(
  onMessage: (title: string, body: string, data: Record<string, any>) => void
) {
  const messaging = instance();
  if (!messaging) return () => {};

  try {
    return messaging.onMessage(async (remoteMessage: any) => {
      const n = remoteMessage?.notification ?? {};
      const d = remoteMessage?.data ?? {};
      // Android is sent a data-only message, so the text travels in `data`.
      const title = String(n.title ?? d.title ?? 'livOn');
      const body = String(n.body ?? d.body ?? '');
      onMessage(title, body, d);
    });
  } catch {
    return () => {};
  }
}

/**
 * Navigation callback for notification taps. Fires in three cases, which is why
 * we register it once at app root and hand the chat id to the navigator:
 *   - app was killed and opened by tapping  -> getInitialNotification
 *   - app was backgrounded then tapped      -> onNotificationOpenedApp
 *   - app is foregrounded                   -> handled by listenForeground
 */
export function listenNotificationOpens(
  navigate: (chatId: string, peerId: string, data: Record<string, any>) => void
) {
  const messaging = instance();
  if (!messaging) return () => {};

  const subs: Array<() => void> = [];

  const handle = (remoteMessage: any) => {
    try {
      const data = remoteMessage?.data;
      if (!data) return;
      // Update announcements carry no chat id, but the app root still needs
      // them so it can force an update check instead of silently opening.
      if (data.type === 'update' || data.chatId) {
        navigate(String(data.chatId ?? ''), String(data.peerId ?? ''), data);
      }
    } catch {
      // Never let a malformed payload crash the app.
    }
  };

  try {
    messaging
      .getInitialNotification()
      .then(handle)
      .catch(() => {});
  } catch {
    // ignore
  }

  try {
    const unsub = messaging.onNotificationOpenedApp(handle);
    if (typeof unsub === 'function') subs.push(unsub);
  } catch {
    // ignore
  }

  return () =>
    subs.forEach(unsub => {
      try {
        unsub();
      } catch {
        // ignore
      }
    });
}

export const pushAvailable = factory !== null && PUSH_PLATFORM_READY;
