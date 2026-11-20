import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';
import { api, type User } from '../api';
import { useChatStore } from '../chatStore';
import { subscribeToPresence, type PresenceState } from '../socket';
import { Avatar } from '../ui';
import { AvatarSilhouette } from '../call/AvatarSilhouette';
import { useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';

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
          <Text style={styles.name}>{item.name?.trim() || item.email || 'Unnamed'}</Text>
          <Text style={styles.about} numberOfLines={1}>
            {item.about || item.email || item.phone}
          </Text>
        </View>
        {ready ? (
          <View style={styles.readyWrap}>
            <AvatarSilhouette seed={item.id} size={22} showRing={false} />
            <Text style={styles.readyLabel}>READY</Text>
          </View>
        ) : null}
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.headerTitle}>People</Text>
      </View>
      <View style={styles.searchWrap}>
        <TextInput
          style={styles.search}
          value={q}
          onChangeText={setQ}
          placeholder="Search name, phone or email"
          placeholderTextColor={colors.subtext}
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
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No one here yet</Text>
            <Text style={styles.emptyText}>
              Invite a friend to install livOn and sign in — their number will show up here.
            </Text>
          </View>
        }
        contentContainerStyle={users.length === 0 && { flex: 1 }}
      />
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: {
      backgroundColor: colors.header,
      paddingHorizontal: 18,
      paddingVertical: 14,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderGlow,
    },
    headerTitle: { color: colors.accent, fontSize: 22, fontWeight: '800', letterSpacing: 3, textShadowColor: colors.accent, textShadowRadius: 12 },
    searchWrap: { padding: 10, backgroundColor: colors.bg },
    search: {
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.borderGlow,
      borderRadius: 10,
      paddingHorizontal: 14,
      paddingVertical: 10,
      fontSize: 15,
      color: colors.text,
    },
    row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 11 },
    errorWrap: { paddingHorizontal: 16, paddingBottom: 8 },
    errorText: { color: colors.danger, fontSize: 13, lineHeight: 18 },
    rowBody: { flex: 1, marginLeft: 14 },
    readyWrap: { alignItems: 'center', marginLeft: 10 },
    readyLabel: {
      color: colors.accent,
      fontSize: 9,
      fontWeight: '700',
      letterSpacing: 1,
      marginTop: 3,
      textShadowColor: colors.accent,
      textShadowRadius: 6,
    },
    name: { fontSize: 16, fontWeight: '600', color: colors.text },
    about: { fontSize: 13, color: colors.subtext, marginTop: 2 },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 78 },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.accent, letterSpacing: 1 },
    emptyText: { fontSize: 14, color: colors.subtext, marginTop: 8, textAlign: 'center', lineHeight: 20 },
  });
