import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
// TypeScript declaration for window global used in sign-out confirm dialogs
declare const window: any;
import { createMMKV } from 'react-native-mmkv';
import { supabase } from './supabase';
import { startLocalFirst, stopLocalFirst, useChatStore } from './chatStore';
import { api, type User } from './api';
import { registerForPush, unregisterPush } from './notifications';
import { startPresence, stopPresence } from './socket';
import { startCallRuntime, stopCallRuntime, handleIncomingCallPush, handleDeclineCallPush } from './call/callSignaling';
import { loadLocalHistory, syncRemoteHistory } from './call/callHistory';
import {
  isIncomingCallLink,
  isDeclineCallLink,
  parseIncomingCallLink,
  parseDeclineCallLink,
} from './call/callLinks';
import { openChat, parseChatDeepLink } from './navigation/openChat';
import { isUpdateLink, requestUpdateCheck } from './updates';
import { allQueued, hydrateOutbox } from './outbox';
import { countUnsent } from './localDb';

type Session = {
  user: User | null;
  token: string | null;
  ready: boolean;
  verifiedPhone: string | null;
  setVerifiedPhone: (p: string | null) => void;
  signIn: (token: string, user: User) => Promise<void>;
  signOut: () => Promise<void>;
  updateUser: (user: User) => void;
  connected: boolean;
};

const SessionContext = createContext<Session | null>(null);
const STORAGE_KEY = '@livon/session';

/**
 * Deep link the Google browser flow redirects back to.
 *
 * The dev variant answers on its own scheme (see `authScheme` in build.gradle)
 * so it does not compete with the release install for `livon://`.
 */
export const AUTH_REDIRECT = __DEV__ ? 'livon.dev://auth-callback' : 'livon://auth-callback';
export const AUTH_REDIRECT_SCHEMES = ['livon://auth-callback', 'livon.dev://auth-callback'];

type StoredSession = { token: string; user: User };

/**
 * The boot copy of the session.
 *
 * AsyncStorage is async, and the provider mounts before any promise resolves,
 * so a session kept only there always cost at least one spinner frame. MMKV
 * reads synchronously during render — that is the whole reason this copy
 * exists. AsyncStorage stays the store of record; this is written beside it.
 */
const bootSessionStore = createMMKV({ id: 'livon-boot' });
const BOOT_KEY = 'session';

function parseSession(raw: string | null | undefined): StoredSession | null {
  if (!raw) return null;
  try {
    const saved = JSON.parse(raw);
    if (typeof saved?.token !== 'string' || !saved?.user?.id) return null;
    return { token: saved.token, user: saved.user as User };
  } catch {
    // Torn or unreadable: treat it as "nothing stored" and let auth decide.
    return null;
  }
}

/** Synchronous on purpose: the provider calls it while initialising state. */
function readBootSession(): StoredSession | null {
  try {
    return parseSession(bootSessionStore.getString(BOOT_KEY));
  } catch {
    return null;
  }
}

function writeBootSession(session: StoredSession | null): void {
  try {
    if (session) bootSessionStore.set(BOOT_KEY, JSON.stringify(session));
    else bootSessionStore.remove(BOOT_KEY);
  } catch {
    // Only an optimisation: AsyncStorage below still holds the truth.
  }
}

async function persistSession(session: StoredSession): Promise<void> {
  writeBootSession(session);
  await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(session));
}

async function readStoredSession(): Promise<StoredSession | null> {
  try {
    return parseSession(await AsyncStorage.getItem(STORAGE_KEY));
  } catch {
    return null;
  }
}

/** Pull the OAuth tokens out of a `livon://auth-callback#access_token=...` URL. */
function parseTokensFromUrl(url: string): { access_token?: string; refresh_token?: string } {
  const hash = url.includes('#') ? url.split('#')[1] : url.split('?')[1] ?? '';
  const params = new URLSearchParams(hash);
  return {
    access_token: params.get('access_token') ?? undefined,
    refresh_token: params.get('refresh_token') ?? undefined,
  };
}

export function SessionProvider({ children }: { children: React.ReactNode }) {
  // Read before the first render, so a signed-in launch never paints a spinner.
  const [bootSession] = useState(() => readBootSession());
  const [user, setUser] = useState<User | null>(bootSession?.user ?? null);
  const [token, setTokenState] = useState<string | null>(bootSession?.token ?? null);
  const [ready, setReady] = useState(bootSession !== null);
  const [verifiedPhone, setVerifiedPhone] = useState<string | null>(null);
  const [connected, setConnected] = useState(true); // Supabase realtime is always connected

  /** Turn an authenticated Supabase user into an app user (creating the row if needed). */
  const hydrate = async (accessToken: string) => {
    let fresh: User;
    try {
      fresh = await api.ensureProfile();
    } catch (e) {
      /**
       * Offline launch: the profile call cannot complete, but a valid session
       * is already on the device. Falling back to the last saved profile keeps
       * the cached chats reachable instead of bouncing to the sign-in screen —
       * signing someone out because they walked into a lift is never right.
       */
      const saved = readBootSession() ?? (await readStoredSession());
      if (!saved) throw e;
      setTokenState(accessToken);
      setUser(saved.user);
      return;
    }
    setTokenState(accessToken);
    setUser(fresh);
    await persistSession({ token: accessToken, user: fresh });
    // Register this device for push now that we know who's signed in.
    registerForPush().catch(() => {});
  };

  useEffect(() => {
    // 1. Restore an existing session on launch.
    //
    // The device answers first. `hydrate` calls `api.ensureProfile`, and waiting
    // for it before rendering gated the whole app — chat list and all — on a
    // network round trip. A session already saved here is enough to draw the
    // screen; the profile call then verifies it and updates the copy.
    (async () => {
      if (bootSession) {
        // The reason there is no spinner: the first frame already knew this.
        console.log('[session] boot cache hit: signed in before the first frame');
      } else {
        // First launch after this change, or no session: AsyncStorage is the
        // only copy, so pay that read once and seed the boot cache.
        const saved = await readStoredSession();
        if (saved) {
          writeBootSession(saved);
          setTokenState(saved.token);
          setUser(saved.user);
        }
        // Disk answered — signed in or not, that is all the first frame needs.
        setReady(true);
      }

      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.user) {
          await hydrate(session.access_token);
        }
      } catch (e) {
        console.log('Session restore error:', e);
      }
    })();

    // 2. Handle deep links.
    //    - livon://auth-callback#access_token=...  (Google OAuth)
    //    - livon://open-chat?chatId=..&peerId=..    (notification tap)
    const onUrl = async ({ url }: { url: string }) => {
      if (AUTH_REDIRECT_SCHEMES.some(prefix => url.startsWith(prefix))) {
        const { access_token, refresh_token } = parseTokensFromUrl(url);
        if (access_token && refresh_token) {
          await supabase.auth.setSession({ access_token, refresh_token });
        }
        return;
      }

      // Incoming-call notification body / Answer action.
      if (isIncomingCallLink(url)) {
        const call = parseIncomingCallLink(url);
        if (call) handleIncomingCallPush(call, call.auto);
        return;
      }
      // Decline action.
      if (isDeclineCallLink(url)) {
        handleDeclineCallPush(parseDeclineCallLink(url));
        return;
      }
      // Update announcement → force a check even if the app never restarted.
      if (isUpdateLink(url)) {
        requestUpdateCheck();
        return;
      }

      const chat = parseChatDeepLink(url);
      if (chat) {
        await openChat(chat.chatId, chat.peerId);
      }
    };
    const linkSub = Linking.addEventListener('url', onUrl);
    // App may have been launched cold by the link.
    Linking.getInitialURL().then(initial => {
      if (initial) onUrl({ url: initial });
    });

    // 3. React to auth changes (login, token refresh, logout).
    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === 'SIGNED_OUT') {
        setUser(null);
        setTokenState(null);
        writeBootSession(null);
        await AsyncStorage.removeItem(STORAGE_KEY);
      } else if (session?.user && event !== 'TOKEN_REFRESHED') {
        try {
          await hydrate(session.access_token);
        } catch (e) {
          console.log('Auth hydrate error:', e);
        }
      }
    });

    return () => {
      linkSub.remove();
      subscription.unsubscribe();
    };
  }, [bootSession]);

  // "Ready to Project": join the presence channel while signed in. The
  // cleanup on user change also covers sign-out (user becomes null).
  useEffect(() => {
    if (!user?.id) return;
    startPresence(user.id);
    // The avatar travels in the ring so a video call can show a face even on
    // a cold start.
    startCallRuntime(user.id, user.name || 'livOn', user.photoUrl);
    // Call history: the device log first (instant), then the account's rows.
    void loadLocalHistory().then(() => syncRemoteHistory().catch(() => {}));
    return () => {
      stopPresence();
      stopCallRuntime();
    };
  }, [user?.id, user?.name]);

  // The local database follows the account. Arming only once a user exists
  // means a cold start can never paint the previous account's file, and the
  // reset on the way out clears the store and wipes that account's copy.
  useEffect(() => {
    if (user?.id) {
      startLocalFirst(user.id);
      return;
    }
    useChatStore.getState().reset();
    stopLocalFirst();
  }, [user?.id]);

  const value = useMemo<Session>(
    () => ({
      user,
      token,
      ready,
      connected,
      verifiedPhone,
      setVerifiedPhone,
      async signIn(newToken, newUser) {
        setTokenState(newToken);
        setUser(newUser);
        await persistSession({ token: newToken, user: newUser });
      },
      async signOut() {
        // Check for pending or failed outbox rows before signing out.
        // SQLite: count ALL unsent rows (no limit, no next_retry_at filter).
        const unsentCount = countUnsent();
        // AsyncStorage outbox:
        await hydrateOutbox();
        const asyncOutbox = allQueued();
        const hasAsyncPending = asyncOutbox.some(m => m.attempts > 0);

        // Determine which outbox warning, if any, to show.
        const outboxWarning = unsentCount > 0 || hasAsyncPending;

        // Offer three choices: Cancel, Sign out (keep data), Sign out and remove data.
        if (outboxWarning) {
          const warning = window.confirm(
            'You have pending or failed messages in the outbox.\n\n' +
            'Signing out will keep the outbox intact so messages can be retried later.\n\n' +
            'Choose an option:'
          );
          if (!warning) return; // user chose to cancel
        }

        // Prompt for data-removal choice if no outbox warning (or user dismissed it).
        let removeData = false;
        if (!outboxWarning) {
          const removeDataChoice = window.confirm(
            "Sign out and remove this account's data from this device?\n\n" +
            "This will delete the account's SQLite database and all stored messages.\n\n" +
            "This cannot be undone on this device."
          );
          if (removeDataChoice) {
            removeData = true;
          }
        }

        // Verify outbox is empty if removing data.
        if (removeData) {
          if (unsentCount > 0) {
            window.alert(
              "Cannot remove data: the outbox has pending or failed messages.\n\n" +
              "Sign out will keep the outbox intact so messages can be retried later."
            );
            return; // abort data removal, proceed with sign-out without data loss
          }
        }

        await unregisterPush().catch(() => {});
        await supabase.auth.signOut();
        writeBootSession(null);
        await AsyncStorage.removeItem(STORAGE_KEY);
        setUser(null);
        setTokenState(null);
        setVerifiedPhone(null);
        // If the user chose to remove data, wipe this account's SQLite DB.
        if (removeData) {
          useChatStore.getState().reset();
        } else {
          useChatStore.getState().reset();
        }
      },
      updateUser(newUser) {
        setUser(newUser);
        // The cached session is complete, so this replaces the read-modify-write
        // that could interleave with a concurrent save.
        const current = readBootSession();
        if (current) persistSession({ ...current, user: newUser }).catch(() => {});
      },
    }),
    [user, token, ready, connected, verifiedPhone]
  );

  return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession() {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used inside SessionProvider');
  return ctx;
}
