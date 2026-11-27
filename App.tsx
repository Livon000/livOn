import React from 'react';
import { AppState, StatusBar } from 'react-native';
import codePush from '@revopush/react-native-code-push';
import {
  NavigationContainer,
  DarkTheme,
  type Theme,
} from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider } from './src/SessionContext';
import RootNavigator from './src/navigation/RootNavigator';
import UpdateGate from './src/components/UpdateGate';
import { flushPendingNavigation, navigationRef } from './src/navigation/navigationRef';
import { ensureNotificationChannel } from './src/notifications';
import { useChatStore } from './src/chatStore';
import { ThemeProvider, isDark, useTheme } from './src/theme';
function App() {
  const { colors } = useTheme();

  React.useEffect(() => {
    ensureNotificationChannel().catch(() => {});
  }, []);

  /**
   * The outbox outlives the process: a message typed in a tunnel is still
   * waiting after a force-quit. Drain it on every cold start and every return
   * to the foreground — that is the moment the network is usually back.
   */
  React.useEffect(() => {
    useChatStore
      .getState()
      .flushOutbox()
      .catch(() => {});
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      useChatStore
        .getState()
        .flushOutbox()
        .catch(() => {});
    });
    /**
     * Realtime normally reports the reconnect and drains the queue. This timer
     * is the belt to that braces: a channel that gives up entirely would
     * otherwise leave the message on the clock forever.
     */
    const retry = setInterval(() => {
      useChatStore
        .getState()
        .flushOutbox()
        .catch(() => {});
    }, 20000);
    // Node's timers keep the process alive; React Native's do not have unref.
    (retry as any)?.unref?.();
    return () => {
      sub.remove();
      clearInterval(retry);
    };
  }, []);

  // React Navigation keeps its own theme; mirror livOn's tokens into it so the
  // screen background behind each navigator matches the live palette.
  const navTheme: Theme = React.useMemo(
    () => ({
      ...DarkTheme,
      dark: true,
      colors: {
        ...DarkTheme.colors,
        primary: colors.accent,
        background: colors.bg,
        card: colors.header,
        text: colors.text,
        border: colors.borderGlow,
        notification: colors.accent,
      },
    }),
    [colors]
  );

  return (
    <ThemeProvider>
      <SafeAreaProvider>
        <SessionProvider>
          <StatusBar barStyle={isDark(colors.bg) ? 'light-content' : 'dark-content'} />
          <NavigationContainer
            ref={navigationRef}
            theme={navTheme}
            onReady={flushPendingNavigation}>
            <RootNavigator />
          </NavigationContainer>
          <UpdateGate />
        </SessionProvider>
      </SafeAreaProvider>
    </ThemeProvider>
  );
}

/**
 * Silent OTA updates.
 *
 * - Check once per cold start; the download runs in the background and the
 *   user never sees a dialog or a progress bar.
 * - Install on the next cold start (never mid-session): reloading the JS engine
 *   during a live call would drop the call, so the update waits until the app
 *   is started fresh.
 *
 * Native changes (new modules, permissions, manifest edits) still require a
 * new APK through the in-app update gate; only JS and assets travel this path.
 */
const codePushOptions = {
  checkFrequency: codePush.CheckFrequency.ON_APP_START,
  installMode: codePush.InstallMode.ON_NEXT_RESTART,
  mandatoryInstallMode: codePush.InstallMode.ON_NEXT_RESTART,
};

// Dev builds load from Metro; the CodePush HOC only slows it down and paints a
// "Refreshing…" banner over the UI.
export default __DEV__ ? App : codePush(codePushOptions)(App);
