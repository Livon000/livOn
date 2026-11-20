import React from 'react';
import { ScrollView, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useChatStore } from '../chatStore';
import { Avatar } from '../ui';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import type { User } from '../api';

export default function ContactProfileScreen({ route, navigation }: any) {
  const styles = useThemedStyles(makeStyles);
  const user: User = route.params.user;
  const ensureChat = useChatStore(s => s.ensureChat);

  const message = async () => {
    const chat = await ensureChat(user.id);
    navigation.navigate('ChatRoom', { chatId: chat.id, peer: chat.user });
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        <View style={styles.avatarWrap}>
          <Avatar user={user} size={140} />
        </View>
        <Text style={styles.name}>{user.name?.trim() || user.email || user.phone}</Text>
        <Text style={styles.phone}>{user.email || user.phone}</Text>

        <View style={styles.card}>
          <Text style={styles.cardLabel}>About</Text>
          <Text style={styles.cardValue}>{user.about || '—'}</Text>
        </View>

        <TouchableOpacity style={styles.action} onPress={message} activeOpacity={0.85}>
          <Text style={styles.actionText}>Message</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: { backgroundColor: colors.header, paddingVertical: 6, borderBottomWidth: 1, borderBottomColor: colors.borderGlow },
    back: { paddingHorizontal: 12, paddingVertical: 6, alignSelf: 'flex-start' },
    backText: { color: colors.accent, fontSize: 30, lineHeight: 30, textShadowColor: colors.accent, textShadowRadius: 10 },
    body: { padding: 24, paddingBottom: 60 },
    avatarWrap: { alignItems: 'center', marginTop: 10 },
    name: { fontSize: 24, fontWeight: '700', color: colors.text, textAlign: 'center', marginTop: 18, letterSpacing: 0.5 },
    phone: { fontSize: 15, color: colors.accent, textAlign: 'center', marginTop: 6, letterSpacing: 1 },
    card: {
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.borderGlow,
      borderRadius: 12,
      padding: 16,
      marginTop: 28,
    },
    cardLabel: { fontSize: 12, color: colors.accent, fontWeight: '700', marginBottom: 8, letterSpacing: 2 },
    cardValue: { fontSize: 16, color: colors.text, lineHeight: 22 },
    action: {
      marginTop: 28,
      backgroundColor: colors.accent,
      borderRadius: 10,
      paddingVertical: 15,
      alignItems: 'center',
      ...glow(colors.accent, 14, 0.7),
    },
    actionText: { color: colors.bg, fontSize: 16, fontWeight: '800', letterSpacing: 2 },
  });
