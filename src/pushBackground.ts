/**
 * Background push handling.
 *
 * The server sends Android a *data-only* FCM message, so the FCM SDK never
 * posts a notification on its own — the app is always the one that displays
 * it. That keeps the behaviour identical no matter what state the app is in:
 *
 *   - foreground  -> the SDK hands the message to `onMessage` in `notifications.ts`
 *   - background -> the SDK hands it to this headless task
 *   - closed     -> the SDK starts the app for this headless task
 *
 * The headless task only runs when the app is not in the foreground, and the
 * foreground listener only runs when it is, so exactly one of the two shows a
 * notification.
 *
 * This module is imported by `index.js` so that it is evaluated while the JS
 * bundle loads — registering the handler any later is too late, because
 * React Native looks the headless task up in `AppRegistry` as soon as the
 * bundle is evaluated.
 */
import { NativeModules } from 'react-native';

/** App's own native module — posts the notification and builds the tap intent. */
const native: any = (NativeModules as any)?.LivonNotifications ?? null;

/** Builds the deep link that a tap on the notification should open. */
function buildChatDeepLink(chatId: string, peerId: string): string {
  if (!chatId) return 'livon://open-chat';
  return `livon://open-chat?chatId=${encodeURIComponent(chatId)}&peerId=${encodeURIComponent(
    peerId
  )}`;
}

/**
 * Registers the FCM background message handler.
 *
 * Must be called at module load: touching the messaging instance is what
 * registers the headless task with `AppRegistry`, and without it React Native
 * logs "No task registered for key ReactNativeFirebaseMessagingHeadlessTask"
 * and drops the message.
 */
export function registerBackgroundPushHandler(): void {
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const mod = require('@react-native-firebase/messaging');

    // v22+ is a modular API: `getMessaging()` returns the instance and there
    // is no default export.
    const getMessaging = mod?.getMessaging;
    const setBackgroundMessageHandler = mod?.setBackgroundMessageHandler;

    if (typeof getMessaging !== 'function' || typeof setBackgroundMessageHandler !== 'function') {
      return;
    }

    const messaging = getMessaging();
    if (!messaging) return;

    setBackgroundMessageHandler(messaging, async (remoteMessage: any) => {
      try {
        const notification = remoteMessage?.notification ?? {};
        const data = remoteMessage?.data ?? {};

        // Android is sent a data-only message, so the title and body travel in
        // `data`; iOS sends them in `notification`.
        const title = String(notification.title ?? data.title ?? 'livOn');
        const body = String(notification.body ?? data.body ?? '');
        const chatId = String(data.chatId ?? '');
        const peerId = String(data.peerId ?? '');

        if (!native?.showNotification) return;

        native.showNotification(
          `bg-${chatId || 'livon'}-${Date.now()}`,
          title,
          body,
          buildChatDeepLink(chatId, peerId)
        );
      } catch {
        // Push handling must never take the app down.
      }
    });
  } catch {
    // Firebase not configured on this build — push is simply unavailable.
  }
}
