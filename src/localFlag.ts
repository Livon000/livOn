/**
 * Local-first feature flag.
 *
 * `true`  — chat screens read from SQLite and the network layer only writes.
 * `false` — the pre-existing path runs untouched: fetch-first store, AsyncStorage
 *           cache, AsyncStorage outbox.
 *
 * Both paths share the same store actions and `api.ts`, so flipping this one
 * constant is the whole rollback. Keep the old modules in place until the local
 * path has been proven on a device.
 */
export const USE_LOCAL_FIRST = true;

/**
 * A test runner may pin the path explicitly (jest.setup.js sets this). Production
 * code has no idea what Jest is; the override is a plain global the harness owns.
 */
type FlagHost = { __LIVON_LOCAL_FIRST__?: boolean };

export const localFirstEnabled = (): boolean => {
  const override = (globalThis as FlagHost).__LIVON_LOCAL_FIRST__;
  return typeof override === 'boolean' ? override : USE_LOCAL_FIRST;
};
