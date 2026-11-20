import React, { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { Linking } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { supabase } from './supabase';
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

/** Deep link the Google browser flow redirects back to. */
export const AUTH_REDIRECT = 'livon://auth-callback';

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
  const [user, setUser] = useState<User | null>(null);
  const [token, setTokenState] = useState<string | null>(null);
  const [ready, setReady] = useState(false);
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
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      const saved = raw ? JSON.parse(raw) : null;
      if (!saved?.user?.id) throw e;
      setTokenState(accessToken);
      setUser(saved.user as User);
      return;
    }
    setTokenState(accessToken);
    setUser(fresh);
    await AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ token: accessToken, user: fresh }));
    // Register this device for push now that we know who's signed in.
    registerForPush().catch(() => {});
  };

  useEffect(() => {
    // 1. Restore an existing session on launch.
    (async () => {
      try {
        const {
          data: { session },
        } = await supabase.auth.getSession();
        if (session?.user) {
          await hydrate(session.access_token);
        }
      } catch (e) {
        console.log('Session restore error:', e);
      } finally {
        setReady(true);
      }
    })();

    // 2. Handle deep links.
    //    - livon://auth-callback#access_token=...  (Google OAuth)
    //    - livon://open-chat?chatId=..&peerId=..    (notification tap)
    const onUrl = async ({ url }: { url: string }) => {
      if (url.startsWith('livon://auth-callback')) {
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
  }, []);

  // "Ready to Project": join the presence channel while signed in. The
  // cleanup on user change also covers sign-out (user becomes null).
  useEffect(() => {
    if (!user?.id) return;
    startPresence(user.id);
    startCallRuntime(user.id, user.name || 'livOn');
    // Call history: the device log first (instant), then the account's rows.
    void loadLocalHistory().then(() => syncRemoteHistory().catch(() => {}));
    return () => {
      stopPresence();
      stopCallRuntime();
    };
  }, [user?.id, user?.name]);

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
        await AsyncStorage.setItem(
          STORAGE_KEY,
          JSON.stringify({ token: newToken, user: newUser })
        );
      },
      async signOut() {
        await unregisterPush().catch(() => {});
        await supabase.auth.signOut();
        await AsyncStorage.removeItem(STORAGE_KEY);
        setUser(null);
        setTokenState(null);
        setVerifiedPhone(null);
      },
      updateUser(newUser) {
        setUser(newUser);
        AsyncStorage.getItem(STORAGE_KEY).then(raw => {
          const saved = raw ? JSON.parse(raw) : {};
          AsyncStorage.setItem(STORAGE_KEY, JSON.stringify({ ...saved, user: newUser }));
        });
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
