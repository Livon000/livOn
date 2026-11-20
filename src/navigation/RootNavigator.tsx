import React, { useEffect } from 'react';
import { ActivityIndicator, AppState, StyleSheet, Text, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSession } from '../SessionContext';
import { useTheme, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import {
  getPendingChat,
  getPendingDeepLink,
  listenForeground,
  listenNotificationOpens,
  showLocalNotification,
} from '../notifications';
import { chatDeepLink, openChat, parseChatDeepLink } from './openChat';
import { navigationRef, runWhenReady } from './navigationRef';
import { isUpdateLink, requestUpdateCheck } from '../updates';
import { handleDeclineCallPush, handleIncomingCallPush } from '../call/callSignaling';
import {
  isDeclineCallLink,
  isIncomingCallLink,
  parseDeclineCallLink,
  parseIncomingCallLink,
} from '../call/callLinks';
import PhoneScreen from '../screens/PhoneScreen';
import ChatsScreen from '../screens/ChatsScreen';
import PeopleScreen from '../screens/PeopleScreen';
import SettingsScreen from '../screens/SettingsScreen';
import ChatRoomScreen from '../screens/ChatRoomScreen';
import ContactProfileScreen from '../screens/ContactProfileScreen';
import CoromsScreen from '../screens/CoromsScreen';
import CoromInviteScreen from '../screens/CoromInviteScreen';
import LivAiScreen from '../screens/LivAiScreen';
import DonkeyScreen from '../screens/DonkeyScreen';
import CallLayer from '../call/CallLayer';
import CallHistoryScreen from '../screens/CallHistoryScreen';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function TabIcon({ label, focused }: { label: string; focused: boolean }) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const glyph =
    label === 'Chats'
      ? '💬'
      : label === 'Calls'
      ? '📞'
      : label === 'People'
      ? '👥'
      : '⚙️';
  const color = focused ? colors.accent : colors.subtext;
  return (
    <View style={styles.tabItem}>
      <Text style={{ fontSize: 20, opacity: focused ? 1 : 0.45 }}>{glyph}</Text>
      <Text
        numberOfLines={1}
        allowFontScaling={false}
        style={{
          width: 84,
          textAlign: 'center',
          fontSize: 10,
          letterSpacing: 0.6,
          color,
          fontWeight: focused ? '700' : '500',
          textShadowColor: focused ? colors.accent : 'transparent',
          textShadowRadius: focused ? 8 : 0,
        }}>
        {label}
      </Text>
    </View>
  );
}

function AppTabs() {
  const theme = useTheme();
  const colors = theme.colors;
  return (
    <Tab.Navigator
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: colors.accent,
        tabBarInactiveTintColor: colors.subtext,
        tabBarStyle: {
          height: 62,
          paddingTop: 6,
          paddingBottom: 8,
          backgroundColor: colors.header,
          borderTopWidth: 1,
          borderTopColor: colors.borderGlow,
        },
        tabBarLabel: () => null,
        tabBarItemStyle: { flex: 1, paddingVertical: 0 },
        tabBarLabelPosition: 'below-icon',
      }}>
      <Tab.Screen
        name="Chats"
        component={ChatsScreen}
        options={{ tabBarIcon: ({ focused }) => <TabIcon label="Chats" focused={focused} /> }}
      />
      <Tab.Screen
        name="Calls"
        component={CallHistoryScreen}
        options={{ tabBarIcon: ({ focused }) => <TabIcon label="Calls" focused={focused} /> }}
      />
      <Tab.Screen
        name="People"
        component={PeopleScreen}
        options={{ tabBarIcon: ({ focused }) => <TabIcon label="People" focused={focused} /> }}
      />
      <Tab.Screen
        name="Settings"
        component={SettingsScreen}
        options={{ tabBarIcon: ({ focused }) => <TabIcon label="Settings" focused={focused} /> }}
      />
    </Tab.Navigator>
  );
}

export default function RootNavigator() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { ready, token } = useSession();

  // Tapping a push notification opens the matching chat.
  useEffect(() => {
    if (!token) return;
    return listenNotificationOpens(async (chatId, peerId, data) => {
      if (String(data?.type ?? '') === 'update') {
        requestUpdateCheck();
        return;
      }
      await openChat(chatId, peerId);
    });
  }, [token]);

  // Messages that arrive while the app is open are shown as notifications too.
  // Incoming calls are the exception: the realtime ring already raises the
  // CallLayer, so a second notification would double-ring.
  useEffect(() => {
    if (!token) return;
    return listenForeground((title, body, data) => {
      if (String(data?.type ?? '') === 'call') return;
      // An update announcement while the app is already open should pop the
      // gate directly — the user is right here, no notification needed.
      if (String(data?.type ?? '') === 'update') {
        requestUpdateCheck();
        return;
      }
      const chatId = String(data?.chatId ?? '');
      const peerId = String(data?.peerId ?? '');
      showLocalNotification(
        `${chatId || 'livon'}-${Date.now()}`,
        title,
        body,
        chatId ? chatDeepLink(chatId, peerId) : 'livon://open-chat'
      );
    });
  }, [token]);

  // The app may have been cold-started by tapping a notification, and the
  // call notification actions (Answer / Decline) arrive as deep links.
  useEffect(() => {
    if (!token) return;

    const handleLink = (link: string | null) => {
      if (!link) return;
      console.log('[link] handling', link.slice(0, 80));
      if (isUpdateLink(link)) {
        requestUpdateCheck();
        return;
      }
      if (/^livon:\/\/(liv-ai|style)\b/i.test(link)) {
        runWhenReady(() => navigationRef.navigate('LivAi'));
        return;
      }
      if (isIncomingCallLink(link)) {
        const call = parseIncomingCallLink(link);
        if (call) handleIncomingCallPush(call, call.auto);
        return;
      }
      if (isDeclineCallLink(link)) {
        handleDeclineCallPush(parseDeclineCallLink(link));
        return;
      }
      const chat = parseChatDeepLink(link);
      if (chat) openChat(chat.chatId, chat.peerId);
    };

    getPendingChat().then(chat => {
      if (chat) openChat(chat.chatId, chat.peerId);
    });
    getPendingDeepLink().then(handleLink);

    // `singleTask` activities receive the intent in onNewIntent. React Native
    // only forwards the *launch* intent through Linking, so a notification
    // action tapped while the app was already on screen would be lost. Poll
    // the native pending link instead: cheap (one bridge read), idempotent
    // (the getter clears), and covers both resume and warm intents.
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active') getPendingDeepLink().then(handleLink);
    });
    const poll = setInterval(() => {
      if (AppState.currentState === 'active') getPendingDeepLink().then(handleLink);
    }, 1500);
    return () => {
      sub.remove();
      clearInterval(poll);
    };
  }, [token]);

  if (!ready) {
    return (
      <View style={styles.splash}>
        <ActivityIndicator size="large" color={colors.accent} />
      </View>
    );
  }

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <Stack.Navigator screenOptions={{ headerShown: false }}>
        {token ? (
          <>
            <Stack.Screen name="Home" component={AppTabs} />
            <Stack.Screen name="ChatRoom" component={ChatRoomScreen} />
            <Stack.Screen name="ContactProfile" component={ContactProfileScreen} />
            <Stack.Screen name="Coroms" component={CoromsScreen} />
            <Stack.Screen name="CoromInvite" component={CoromInviteScreen} />
            <Stack.Screen name="LivAi" component={LivAiScreen} />
            <Stack.Screen name="Donkey" component={DonkeyScreen} />
          </>
        ) : (
          <>
            <Stack.Screen name="Phone" component={PhoneScreen} />
          </>
        )}
      </Stack.Navigator>
      {/* One Shadow Call overlay for the whole app, above every screen. */}
      <CallLayer />
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
    StyleSheet.create({
    splash: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
    // A fixed-width column keeps tab labels on one line; without it React
    // Navigation measures the label against the icon width and wraps it.
    tabItem: { alignItems: 'center', justifyContent: 'center' },
  });
