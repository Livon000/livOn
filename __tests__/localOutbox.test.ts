import {
  MAX_SEND_ATTEMPTS,
  backoffDelay,
  isPermanentSendError,
  planSendFailure,
} from '../src/localOutbox';

describe('backoffDelay', () => {
  it('waits longer after every attempt', () => {
    const delays = [1, 2, 3, 4].map(backoffDelay);
    expect(delays).toEqual([2_000, 8_000, 30_000, 90_000]);
    for (let i = 1; i < delays.length; i += 1) expect(delays[i]).toBeGreaterThan(delays[i - 1]);
  });

  it('clamps at the last delay instead of growing without bound', () => {
    expect(backoffDelay(5)).toBe(backoffDelay(4));
    expect(backoffDelay(50)).toBe(backoffDelay(4));
  });

  it('treats a bogus attempt number as the first one', () => {
    expect(backoffDelay(0)).toBe(backoffDelay(1));
    expect(backoffDelay(-3)).toBe(backoffDelay(1));
  });
});

describe('isPermanentSendError', () => {
  it('only calls verdicts about the row itself permanent', () => {
    expect([400, 403, 404, 422].every(isPermanentSendError)).toBe(true);
  });

  it('leaves offline, session and server failures retryable', () => {
    expect([0, 401, 408, 429, 500, 502, 503].some(isPermanentSendError)).toBe(false);
  });
});

describe('planSendFailure', () => {
  it('gives up immediately on a rejected row, without spending retries', () => {
    for (const status of [400, 403, 404, 422]) {
      expect(planSendFailure({ retryCount: 0, status, networkError: false })).toEqual({
        action: 'fail',
        attempts: MAX_SEND_ATTEMPTS,
      });
    }
  });

  it('schedules a retry for a server error and counts it', () => {
    expect(planSendFailure({ retryCount: 0, status: 500, networkError: false })).toEqual({
      action: 'retry',
      attempts: 1,
      delayMs: backoffDelay(1),
    });
  });

  it('fails on the attempt that exhausts the budget', () => {
    expect(planSendFailure({ retryCount: 3, status: 503, networkError: false })).toMatchObject({
      action: 'retry',
      attempts: 4,
    });
    expect(planSendFailure({ retryCount: 4, status: 503, networkError: false })).toEqual({
      action: 'fail',
      attempts: 5,
    });
  });

  it('never runs past five attempts however long it keeps failing', () => {
    let retryCount = 0;
    let counted = 0;
    let plan = planSendFailure({ retryCount, status: 500, networkError: false });

    for (let guard = 0; guard < 20 && plan.action === 'retry'; guard += 1) {
      counted += 1;
      retryCount = plan.attempts;
      plan = planSendFailure({ retryCount, status: 500, networkError: false });
    }

    expect(counted).toBe(MAX_SEND_ATTEMPTS - 1);
    expect(plan).toEqual({ action: 'fail', attempts: MAX_SEND_ATTEMPTS });
  });

  it('does not spend an attempt when the server gave no verdict', () => {
    // Five cold starts in a tunnel must not fail a message that was never
    // actually offered to the server.
    expect(planSendFailure({ retryCount: 4, status: 0, networkError: true })).toEqual({
      action: 'wait',
      delayMs: backoffDelay(5),
    });
    expect(planSendFailure({ retryCount: 4, status: 401, networkError: false })).toEqual({
      action: 'wait',
      delayMs: backoffDelay(5),
    });
  });

  it('still backs off further when it has been waiting a while', () => {
    expect(planSendFailure({ retryCount: 0, status: 0, networkError: true })).toEqual({
      action: 'wait',
      delayMs: backoffDelay(1),
    });
  });
});
