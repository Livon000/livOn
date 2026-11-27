import React, { useCallback, useEffect, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { api, type User } from '../api';
import { useChatStore } from '../chatStore';
import { subscribeToPresence, type PresenceState } from '../socket';
import { Avatar, SearchIcon } from '../ui';
import { AvatarSilhouette } from '../call/AvatarSilhouette';
import {
  TYPOGRAPHY,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';

export default function PeopleScreen({ navigation }: any) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [users, setUsers] = useState<User[]>([]);
  const [q, setQ] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [presence, setPresence] = useState<Record<string, PresenceState>>({});
  const ensureChat = useChatStore(s => s.ensureChat);

  const load = useCallback(async (query = '') => {
    try {
      const { users: list } = await api.users(query);
      setUsers(list);
    } catch {
      // offline / server down: keep previous list
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      load(q).catch(() => {});
    }, [load, q])
  );

  useEffect(() => {
    const t = setTimeout(() => load(q).catch(() => {}), 250);
    return () => clearTimeout(t);
  }, [q, load]);

  // Whose consciousness is ready to project. One subscription keeps the
  // whole list in sync; the snapshot is a fresh object each emit.
  useEffect(() => subscribeToPresence(snap => setPresence({ ...snap })), []);

  const openChat = async (peer: User) => {
    setError(null);
    try {
      const chat = await ensureChat(peer.id);
      navigation.navigate('ChatRoom', { chatId: chat.id, peer: chat.user });
    } catch (e: any) {
      setError(e?.message ? `Could not open chat: ${e.message}` : 'Could not open chat');
    }
  };

  const renderItem = ({ item }: { item: User }) => {
    const ready = presence[item.id]?.ready === true;
    return (
      <TouchableOpacity style={styles.row} onPress={() => openChat(item)} activeOpacity={0.7}>
        <Avatar user={item} size={48} />
        <View style={styles.rowBody}>
          <Text style={styles.name} numberOfLines={1}>
            {item.name?.trim() || item.email || 'Unnamed'}
          </Text>
          <Text style={styles.about} numberOfLines={1}>
            {item.about || item.email || item.phone}
          </Text>
        </View>
        {ready ? (
          <View style={styles.readyWrap}>
            <AvatarSilhouette seed={item.id} size={20} showRing={false} />
            <Text style={styles.readyLabel}>READY</Text>
          </View>
        ) : null}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.greeting}>Everyone on livOn</Text>
        <Text style={styles.title}>People</Text>
      </View>

      <View style={styles.searchWrap}>
        <SearchIcon color={colors.subtext} size={17} />
        <TextInput
          style={styles.search}
          value={q}
          onChangeText={setQ}
          placeholder="Search name, phone or email"
          placeholderTextColor={colors.subtext}
          autoCapitalize="none"
        />
      </View>

      {error ? (
        <View style={styles.errorWrap}>
          <Text style={styles.errorText}>{error}</Text>
        </View>
      ) : null}

      <FlatList
        data={users}
        keyExtractor={u => u.id}
        renderItem={renderItem}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No one here yet</Text>
            <Text style={styles.emptyText}>
              Invite a friend to install livOn and sign in — their number will show up here.
            </Text>
          </View>
        }
      />
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: { paddingHorizontal: 20, paddingTop: 6 },
    greeting: { ...TYPOGRAPHY.greeting, color: colors.subtext },
    title: { ...TYPOGRAPHY.display, color: colors.text, marginTop: 2 },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 9,
      marginHorizontal: 20,
      marginTop: 16,
      paddingHorizontal: 16,
      minHeight: 48,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
    },
    search: { ...TYPOGRAPHY.body, flex: 1, color: colors.text, paddingVertical: 10 },
    list: { paddingTop: 12, paddingBottom: 120 },
    errorWrap: { paddingHorizontal: 20, paddingTop: 10 },
    errorText: { ...TYPOGRAPHY.caption, color: colors.danger },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 20,
      paddingVertical: 12,
    },
    rowBody: { flex: 1, marginLeft: 14 },
    readyWrap: { alignItems: 'center', marginLeft: 10 },
    readyLabel: {
      ...TYPOGRAPHY.label,
      fontSize: 9,
      letterSpacing: 1,
      color: colors.success,
      marginTop: 3,
    },
    name: { ...TYPOGRAPHY.rowTitle, color: colors.text },
    about: { ...TYPOGRAPHY.caption, color: colors.subtext, marginTop: 2 },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 82 },
    empty: { alignItems: 'center', paddingHorizontal: 32, paddingTop: 60 },
    emptyTitle: { ...TYPOGRAPHY.heading, color: colors.text },
    emptyText: {
      ...TYPOGRAPHY.caption,
      color: colors.subtext,
      marginTop: 8,
      textAlign: 'center',
    },
  });
