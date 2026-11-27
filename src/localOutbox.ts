/**
 * Retry policy for the on-device outbox.
 *
 * Kept apart from the store so the numbers are testable on their own: the whole
 * point of a bounded attempt count is that "failed" means something specific.
 */

/** Attempts before a queued message is shown as failed and waits for a tap. */
export const MAX_SEND_ATTEMPTS = 5;

/**
 * Delay before the next attempt, by attempt number (1-based).
 *
 * 2s, 8s, 30s, 90s: long enough to ride out a tunnel or a dead zone, short
 * enough that a message sent in a lift is out before the user checks again.
 * The last attempt is the one that gives up, so length is `MAX-1`.
 */
const BACKOFF_MS = [2_000, 8_000, 30_000, 90_000];

/** Backoff for the attempt that just failed (`attempts` is the new count). */
export const backoffDelay = (attempts: number): number =>
  BACKOFF_MS[Math.min(Math.max(attempts - 1, 0), BACKOFF_MS.length - 1)];

/**
 * Errors that will never succeed however long we wait: the row itself is
 * rejected. 401 is deliberately absent — offline looks exactly like a bad
 * session, and retrying is what turns a tunnel back into a delivered message.
 */
export const isPermanentSendError = (status: number): boolean =>
  status === 400 || status === 403 || status === 404 || status === 422;

/**
 * What to do after one send attempt failed.
 *
 * - `fail`   — no further attempt will help; show it as failed, wait for a tap.
 * - `retry`  — schedule another attempt, and this one counts against the budget.
 * - `wait`   — there was no verdict from the server (offline, tunnel, dead
 *              session). That is not an attempt against this message: counting
 *              it would fail a message that a phone cold-started in a lift five
 *              times never actually offered to the server.
 */
export type SendFailurePlan =
  | { action: 'fail'; attempts: number }
  | { action: 'retry'; attempts: number; delayMs: number }
  | { action: 'wait'; delayMs: number };

export const planSendFailure = ({
  retryCount,
  status,
  networkError,
}: {
  retryCount: number;
  status: number;
  networkError: boolean;
}): SendFailurePlan => {
  if (isPermanentSendError(status)) return { action: 'fail', attempts: MAX_SEND_ATTEMPTS };

  if (status === 0 || status === 401 || networkError) {
    return { action: 'wait', delayMs: backoffDelay(retryCount + 1) };
  }

  const attempts = retryCount + 1;
  if (attempts >= MAX_SEND_ATTEMPTS) return { action: 'fail', attempts };
  return { action: 'retry', attempts, delayMs: backoffDelay(attempts) };
};
