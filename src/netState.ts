import { ApiError } from './api';

/**
 * Coarse connectivity signal, inferred from the requests the app already makes.
 *
 * A native network listener (NetInfo) would mean a new binary, and the app is
 * delivered over CodePush. Supabase gives us the same information for free:
 * offline, `auth.getUser()` returns no user and the API layer reports 401, or
 * fetch itself throws. Recording that lets the cache-first paths stay silent —
 * no failing refreshes, no repeated 401s in the log, no warming a chat we
 * cannot reach — and they recover on their own as soon as a request succeeds.
 *
 * The window is short on purpose: it is a hint for skipping work, never a hard
 * gate, so a wrong guess costs one delayed refresh, not a stuck screen.
 */

/** How long a failure keeps the app in "probably offline" mode. */
const OFFLINE_MS = 30_000;

let offlineUntil = 0;

/** True for failures that mean "no usable network" rather than a real answer. */
export const looksNetworkError = (error: unknown): boolean => {
  if (error instanceof ApiError) {
    // 401 offline means the session could not be refreshed; any real API
    // verdict (400/403/404/422) still has to surface.
    return error.status === 401 || error.status === 0 || error.status >= 500;
  }
  if (error instanceof TypeError) return true; // fetch: "Network request failed"
  const message = error instanceof Error ? error.message : '';
  return /network request failed|failed to fetch|timed out|timeout|not authenticated/i.test(
    message
  );
};

export const markOffline = (): void => {
  offlineUntil = Date.now() + OFFLINE_MS;
};

export const markOnline = (): void => {
  offlineUntil = 0;
};

export const isProbablyOffline = (): boolean => offlineUntil > Date.now();
