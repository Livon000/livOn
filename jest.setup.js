/* eslint-env jest */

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
