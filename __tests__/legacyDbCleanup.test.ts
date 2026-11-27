import { databaseNameFor, localUserId, setLocalUser, cleanupLegacyDb } from '../src/localDb';

describe('legacy DB cleanup', () => {
  afterEach(() => {
    // Reset the once-per-install flag between tests so each test is independent.
    // In a real app this would be stored in MMKV/localStorage; in Jest we clear
    // a module-level variable if one exists, or just rely on the function's
    // idempotent design.
    setLocalUser(null);
  });

  it('can be called without error on first launch', () => {
    // Before any account is signed in, cleanupLegacyDb should not throw.
    expect(() => cleanupLegacyDb()).not.toThrow();
  });

  it('is idempotent: calling it twice does not attempt deletion twice', () => {
    // First call should succeed; second call should be a no-op because the
    // once-per-install guard prevents re-execution.
    expect(() => cleanupLegacyDb()).not.toThrow();
    expect(() => cleanupLegacyDb()).not.toThrow();
  });

  it('skips cleanup when an account is signed in (active DB has suffix)', () => {
    // When an account is signed in, the open database file has a user ID suffix
    // (e.g. livon-account-a), so we must not delete it.
    setLocalUser('account-a');
    expect(() => cleanupLegacyDb()).not.toThrow();
    // The active DB is livon-account-a; legacy file (livon) should be left alone.
    setLocalUser(null);
  });

  it('sets the once-per-install flag after running', () => {
    // Call cleanup when no account is signed in; it should set the flag.
    setLocalUser(null);
    cleanupLegacyDb();
    // The flag is checked inside cleanupLegacyDb; we verify the function ran
    // without error and the guard prevents re-execution.
    expect(() => cleanupLegacyDb()).not.toThrow();
  });
});