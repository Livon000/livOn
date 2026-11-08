import React, { useEffect } from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { createNativeStackNavigator } from '@react-navigation/native-stack';
import { createBottomTabNavigator } from '@react-navigation/bottom-tabs';
import { useSession } from '../SessionContext';
import { colors } from '../theme';
import {
  getPendingChat,
  getPendingDeepLink,
  listenForeground,
  listenNotificationOpens,
  showLocalNotification,
} from '../notifications';
import { chatDeepLink, openChat, parseChatDeepLink } from './openChat';
import PhoneScreen from '../screens/PhoneScreen';
import ChatsScreen from '../screens/ChatsScreen';
import PeopleScreen from '../screens/PeopleScreen';
import SettingsScreen from '../screens/SettingsScreen';
import ChatRoomScreen from '../screens/ChatRoomScreen';
import ContactProfileScreen from '../screens/ContactProfileScreen';
import CoromsScreen from '../screens/CoromsScreen';
import CoromInviteScreen from '../screens/CoromInviteScreen';
import CallLayer from '../call/CallLayer';

const Stack = createNativeStackNavigator();
const Tab = createBottomTabNavigator();

function TabIcon({ label, focused }: { label: string; focused: boolean }) {
  const glyph = label === 'Chats' ? '💬' : label === 'People' ? '👥' : '⚙️';
  const color = focused ? colors.accent : colors.subtext;
  return (
    <View style={{ alignItems: 'center' }}>
      <Text style={{ fontSize: 20, opacity: focused ? 1 : 0.45 }}>{glyph}</Text>
      <Text
        style={{
          fontSize: 10,
          letterSpacing: 1,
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
      }}>
      <Tab.Screen
        name="Chats"
        component={ChatsScreen}
        options={{ tabBarIcon: ({ focused }) => <TabIcon label="Chats" focused={focused} /> }}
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
  const { ready, token } = useSession();

  // Tapping a push notification opens the matching chat.
  useEffect(() => {
    if (!token) return;
    return listenNotificationOpens(async (chatId, peerId) => {
      await openChat(chatId, peerId);
    });
  }, [token]);

  // Messages that arrive while the app is open are shown as notifications too.
  useEffect(() => {
    if (!token) return;
    return listenForeground((title, body, data) => {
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

  // The app may have been cold-started by tapping a notification.
  useEffect(() => {
    if (!token) return;
    getPendingChat().then(chat => {
      if (chat) openChat(chat.chatId, chat.peerId);
    });
    getPendingDeepLink().then(link => {
      if (!link) return;
      const chat = parseChatDeepLink(link);
      if (chat) openChat(chat.chatId, chat.peerId);
    });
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

const styles = StyleSheet.create({
  splash: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.bg },
});
