import React, { useEffect } from 'react';
import { AppState, StyleSheet, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSession } from '../SessionContext';
import { useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import {
  getPendingChat,
  getPendingDeepLink,
  listenForeground,
  listenNotificationOpens,
  showLocalNotification,
} from '../notifications';
import FloatingTabBar from './FloatingTabBar';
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
import StickerStudioScreen from '../screens/StickerStudioScreen';
import StickerPacksScreen from '../screens/StickerPacksScreen';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function AppTabs() {
  return (
    <Tab.Navigator
      screenOptions={{ headerShown: false }}
      tabBar={props => <FloatingTabBar {...props} />}>
      <Tab.Screen name="Chats" component={ChatsScreen} />
      <Tab.Screen name="Coroms" component={CoromsScreen} />
      <Tab.Screen name="LivAi" component={LivAiScreen} />
      <Tab.Screen name="Calls" component={CallHistoryScreen} />
      <Tab.Screen name="People" component={PeopleScreen} />
      <Tab.Screen name="Settings" component={SettingsScreen} />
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
        // Liv AI is a tab now, so the deep link lands on the tab rather than
        // pushing a second copy of the screen over the tab bar.
        runWhenReady(() => navigationRef.navigate('Home', { screen: 'LivAi' }));
        return;
      }
      const packLink = /^livon:\/\/sticker-pack\/([0-9a-f-]{36})\b/i.exec(link);
      if (packLink) {
        runWhenReady(() =>
          navigationRef.navigate('StickerPacks', { token: packLink[1] })
        );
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
    // Only reachable on a launch with no boot session (first run, or a sign-out
    // cached last): the native splash is still on screen for this frame, and a
    // spinner here would replace the logo with a flash of loading.
    return <View style={styles.splash} />;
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
            <Stack.Screen name="Donkey" component={DonkeyScreen} />
            <Stack.Screen
              name="StickerPacks"
              component={StickerPacksScreen}
              options={{ animation: 'slide_from_right' }}
            />
            <Stack.Screen
              name="StickerStudio"
              component={StickerStudioScreen}
              options={{ animation: 'slide_from_bottom', presentation: 'fullScreenModal' }}
            />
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
  });
