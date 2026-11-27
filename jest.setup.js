/* eslint-env jest */

// The pre-existing suites assert the network-first behaviour; the local layer
// has its own tests with a stubbed database. Pin the old path here instead of
// teaching production code about JEST_WORKER_ID.
globalThis.__LIVON_LOCAL_FIRST__ = false;

// AsyncStorage is a native module — stub it for tests.
jest.mock('@react-native-async-storage/async-storage', () => {
  let store = {};
  return {
    setItem: jest.fn(async (k, v) => {
      store[k] = v;
    }),
    getItem: jest.fn(async k => (k in store ? store[k] : null)),
    removeItem: jest.fn(async k => {
      delete store[k];
    }),
    clear: jest.fn(async () => {
      store = {};
    }),
  };
});

// Supabase — stub the client so tests don't hit the network.
jest.mock('@supabase/supabase-js', () => {
  const channel = {
    on: jest.fn(function () {
      return channel;
    }),
    subscribe: jest.fn(function () {
      return channel;
    }),
  };
  return {
    createClient: jest.fn(() => ({
      auth: {
        getSession: jest.fn(async () => ({ data: { session: null } })),
        getUser: jest.fn(async () => ({ data: { user: null } })),
        onAuthStateChange: jest.fn(() => ({
          data: { subscription: { unsubscribe: jest.fn() } },
        })),
        signInWithOtp: jest.fn(async () => ({ error: null })),
        verifyOtp: jest.fn(async () => ({ data: { user: null, session: null }, error: null })),
        signOut: jest.fn(async () => ({ error: null })),
      },
      from: jest.fn(() => ({
        select: jest.fn().mockReturnThis(),
        insert: jest.fn().mockReturnThis(),
        update: jest.fn().mockReturnThis(),
        delete: jest.fn().mockReturnThis(),
        eq: jest.fn().mockReturnThis(),
        neq: jest.fn().mockReturnThis(),
        in: jest.fn().mockReturnThis(),
        is: jest.fn().mockReturnThis(),
        lt: jest.fn().mockReturnThis(),
        or: jest.fn().mockReturnThis(),
        order: jest.fn().mockReturnThis(),
        limit: jest.fn().mockReturnThis(),
        single: jest.fn(async () => ({ data: null, error: null })),
        then: jest.fn(async () => ({ data: [], error: null })),
      })),
      storage: {
        from: jest.fn(() => ({
          upload: jest.fn(async () => ({ error: null })),
          getPublicUrl: jest.fn(() => ({ data: { publicUrl: '' } })),
        })),
      },
      channel: jest.fn(() => channel),
      removeChannel: jest.fn(),
    })),
  };
});

// react-native-linear-gradient renders a native view; Jest has no native side.
jest.mock('react-native-linear-gradient', () => {
  const { View } = require('react-native');
  return { __esModule: true, default: View };
});

// Safe-area insets come from a native module; the library ships a Jest mock.
jest.mock('react-native-safe-area-context', () =>
  require('react-native-safe-area-context/jest/mock').default
);

// CodePush is a native module; see __mocks__/@revopush/react-native-code-push.js.

// op-sqlite is a native module. The default stub answers every statement with an
// empty result set, which is enough for modules that merely import the database
// layer; tests that assert SQL behaviour replace it with their own fake.
jest.mock('@op-engineering/op-sqlite', () => {
  const result = () => ({ rows: [], rowsAffected: 0, insertId: 0 });
  const db = {
    executeSync: jest.fn(() => result()),
    execute: jest.fn(async () => result()),
    executeBatch: jest.fn(async () => []),
    transaction: jest.fn(async fn => fn(db)),
    close: jest.fn(),
  };
  return {
    open: jest.fn(() => db),
    openAsync: jest.fn(async () => db),
    moveAssetsDatabase: jest.fn(async () => true),
    isSQLCipher: false,
    isLibsql: false,
    isTurso: false,
  };
});

// MMKV v4 runs on Nitro; tests only need the tiny key/value surface.
jest.mock('react-native-mmkv', () => {
  const store = new Map();
  return {
    createMMKV: () => ({
      set: (k, v) => store.set(k, v),
      getString: k => (typeof store.get(k) === 'string' ? store.get(k) : undefined),
      getNumber: k => (typeof store.get(k) === 'number' ? store.get(k) : undefined),
      getBoolean: k => (typeof store.get(k) === 'boolean' ? store.get(k) : undefined),
      contains: k => store.has(k),
      delete: k => store.delete(k),
      remove: k => store.delete(k),
      getAllKeys: () => [...store.keys()],
      clearAll: () => store.clear(),
    }),
  };
});

// NetInfo reports from a native module; its own Jest mock keeps the shape.
jest.mock('@react-native-community/netinfo', () =>
  require('@react-native-community/netinfo/jest/netinfo-mock.js')
);
