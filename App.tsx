import React from 'react';
import { StatusBar } from 'react-native';
import {
  NavigationContainer,
  DarkTheme,
  type Theme,
} from '@react-navigation/native';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { SessionProvider } from './src/SessionContext';
import RootNavigator from './src/navigation/RootNavigator';
import { flushPendingNavigation, navigationRef } from './src/navigation/navigationRef';
import { ensureNotificationChannel } from './src/notifications';
import { colors } from './src/theme';

const navTheme: Theme = {
  ...DarkTheme,
  colors: {
    ...DarkTheme.colors,
    primary: colors.accent,
    background: colors.bg,
    card: colors.header,
    text: colors.text,
    border: colors.borderGlow,
    notification: colors.accent,
  },
};

export default function App() {
  React.useEffect(() => {
    ensureNotificationChannel().catch(() => {});
  }, []);

  return (
    <SafeAreaProvider>
      <SessionProvider>
        <StatusBar barStyle="light-content" />
        <NavigationContainer
          ref={navigationRef}
          theme={navTheme}
          onReady={flushPendingNavigation}>
          <RootNavigator />
        </NavigationContainer>
      </SessionProvider>
    </SafeAreaProvider>
  );
}
