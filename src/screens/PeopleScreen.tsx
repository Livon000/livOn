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
  FONTS,
  TYPOGRAPHY,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';

/**
 * Subtitle for someone who has not written an about line.
 *
 * The row used to fall back to the contact's email, so the first person in the
 * list showed "name@gmail.com" while everyone else showed this sentence. Email
 * is an account detail, not a status line: it belongs on the profile, not in a
 * directory other people scroll through.
 */
const DEFAULT_ABOUT = 'Hey there! I am using livOn';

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
            {item.name?.trim() || 'livOn member'}
          </Text>
          <Text style={styles.about} numberOfLines={1}>
            {item.about?.trim() || DEFAULT_ABOUT}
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
    header: { paddingHorizontal: 20, paddingTop: 8 },
    title: { fontFamily: FONTS.semibold, fontSize: 36, lineHeight: 44, letterSpacing: -0.5, color: colors.text, marginTop: 2 },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 8,
      marginHorizontal: 20,
      marginTop: 16,
      paddingHorizontal: 16,
      minHeight: 48,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
    },
    search: { ...TYPOGRAPHY.body, flex: 1, color: colors.onSurface, paddingVertical: 10 },
    list: { paddingTop: 16, paddingBottom: 120 },
    errorWrap: { paddingHorizontal: 20, paddingTop: 10 },
    errorText: { ...TYPOGRAPHY.caption, color: colors.danger },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 20,
      paddingVertical: 16,
    },
    rowBody: { flex: 1, marginLeft: 14 },
    readyWrap: { alignItems: 'center', marginLeft: 10 },
    readyLabel: { fontSize: 11, color: colors.primaryText, fontWeight: '600', marginTop: 3 },
    name: { fontFamily: FONTS.semibold, fontSize: 17, lineHeight: 22, letterSpacing: -0.2, color: colors.onSurface },
    about: { fontSize: 14, color: colors.onSurfaceMuted, marginTop: 2 },
    // RN has no calc(): the old width/probe never drew a line. Start the rule
    // where the text starts (20 + 48 avatar + 14 gap) and run it to the margin.
    sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.outline, marginLeft: 82, marginRight: 20 },
    empty: { alignItems: 'center', paddingHorizontal: 32, paddingTop: 60 },
    emptyTitle: { fontFamily: FONTS.semibold, fontSize: 36, lineHeight: 44, letterSpacing: -0.5, color: colors.text },
    emptyText: {
      ...TYPOGRAPHY.caption,
      color: colors.subtext,
      marginTop: 8,
      textAlign: 'center',
    },
  });
