import { createNavigationContainerRef } from '@react-navigation/native';

/**
 * Navigation ref living in its own module so both the navigator and the
 * session context can reach it without importing each other.
 */
export const navigationRef = createNavigationContainerRef<any>();

/**
 * Navigation that was requested before the navigator finished mounting.
 *
 * On a cold start the app is launched by the user tapping a notification, so
 * the push handler runs while React Navigation is still setting itself up and
 * `navigationRef.isReady()` is false. Dropping the navigation then would send
 * the user to the chat list instead of the chat they tapped, so the action is
 * parked here and replayed once the container reports that it is ready.
 */
let pendingAction: (() => void) | null = null;

/** Timer for the backstop that re-checks readiness while an action is parked. */
let retryTimer: ReturnType<typeof setTimeout> | null = null;

/** How often to re-check while waiting for the navigator. */
const RETRY_INTERVAL_MS = 100;

/** Runs `action` now if the navigator is ready, otherwise once it becomes ready. */
export function runWhenReady(action: () => void) {
  if (navigationRef.isReady()) {
    action();
    return;
  }
  pendingAction = action;
  scheduleRetry();
}

/**
 * Replays a parked navigation once the navigator is ready.
 *
 * Wired to the NavigationContainer's `onReady` prop and used as a retry loop,
 * because the container only reports readiness once a screen has been focused,
 * which can happen either side of the notification handler running.
 */
export function flushPendingNavigation() {
  if (!pendingAction) return;

  if (!navigationRef.isReady()) {
    scheduleRetry();
    return;
  }

  const action = pendingAction;
  pendingAction = null;

  if (retryTimer) {
    clearTimeout(retryTimer);
    retryTimer = null;
  }

  action();
}

/** Schedules another readiness check. */
function scheduleRetry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => {
    retryTimer = null;
    flushPendingNavigation();
  }, RETRY_INTERVAL_MS);
}
