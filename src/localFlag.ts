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
 * Jest runs the pre-existing suites against the pre-existing path: they assert
 * the network behaviour of the old module, and the local layer has its own tests
 * with a stubbed database. Switching the flag under them would test neither path
 * honestly.
 */
const runningUnderJest = (): boolean => {
  const env = (globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env;
  return env?.JEST_WORKER_ID != null;
};

/** Read once per call so a test can stub the module instead of the constant. */
export const localFirstEnabled = (): boolean => USE_LOCAL_FIRST && !runningUnderJest();
