/**
 * Connectivity watch.
 *
 * The outbox has to drain the moment the phone is back on a network, not on the
 * next screen visit: a message sent in a tunnel is exactly what the user is
 * still looking at. `start()` is idempotent and `stop()` removes the listener, so
 * sign-out can turn it off without leaking a subscription.
 *
 * The callback is passed in rather than imported, so this module has no
 * dependency on the store and no import cycle.
 */

import NetInfo from '@react-native-community/netinfo';

let unsubscribe: (() => void) | null = null;

/** Starts listening; a second call is a no-op. */
export function startConnectivityWatch(onOnline: () => void): void {
  if (unsubscribe) return;
  unsubscribe = NetInfo.addEventListener(state => {
    const online = state.isConnected === true && state.isInternetReachable !== false;
    if (!online) return;
    // The callback is a cheap no-op when nothing is queued, so reacting to every
    // online reading is safe and closes the window where the socket reconnects
    // before NetInfo settles.
    onOnline();
  });
}

export function stopConnectivityWatch(): void {
  unsubscribe?.();
  unsubscribe = null;
}
