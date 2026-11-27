/**
 * Call history — the account's recent Shadow Calls and Corom calls.
 *
 * Rows come from the on-device log (instant, offline) merged with the
 * `call_history` table when it is reachable. Tapping a row reopens the chat,
 * so a missed call is one tap from being returned.
 */
import React, { useCallback, useMemo, useState } from 'react';
import { FlatList, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect } from '@react-navigation/native';

import {
  loadLocalHistory,
  syncRemoteHistory,
  useCallLog,
  type CallRecord,
} from '../call/callHistory';
import { openChat } from '../navigation/openChat';
import { haptic } from '../haptics';
import { Avatar, SearchIcon } from '../ui';
import {
  formatListTime,
  isDark,
  mix,
  TYPOGRAPHY,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';

function statusLabel(record: CallRecord): string {
  switch (record.status) {
    case 'missed':
      return record.direction === 'incoming' ? 'Missed' : 'No answer';
    case 'declined':
      return 'Declined';
    case 'busy':
      return 'Busy';
    case 'failed':
      return 'Could not link';
    case 'ringing':
      return 'Ringing…';
    case 'answered':
    case 'ended': {
      const s = record.durationS ?? 0;
      return s >= 60 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${s}s`;
    }
    default:
      return '';
  }
}

function isUnanswered(record: CallRecord): boolean {
  return record.status === 'missed' || record.status === 'declined' || record.status === 'busy';
}

export default function CallHistoryScreen() {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const records = useCallLog(state => state.records);
  const [query, setQuery] = useState('');
  const [, setVersion] = useState(0);

  useFocusEffect(
    useCallback(() => {
      loadLocalHistory()
        .then(() => setVersion(v => v + 1))
        .catch(() => {});
      syncRemoteHistory()
        .then(() => setVersion(v => v + 1))
        .catch(() => {});
    }, [])
  );

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return records;
    return records.filter(r =>
      `${r.peerName} ${r.coromName ?? ''}`.toLowerCase().includes(q)
    );
  }, [records, query]);

  const renderItem = ({ item }: { item: CallRecord }) => {
    const missed = isUnanswered(item);
    const outgoing = item.direction === 'outgoing';
    const title = item.peerName || 'livOn';
    return (
      <TouchableOpacity
        style={styles.card}
        activeOpacity={0.75}
        onPress={() => {
          haptic('light');
          if (item.chatId && item.peerId) void openChat(item.chatId, item.peerId);
        }}>
        <Avatar
          user={{ id: item.peerId, name: title, photoUrl: null, phone: '' }}
          size={48}
        />
        <View style={styles.body}>
          <Text style={[styles.name, missed && styles.nameMissed]} numberOfLines={1}>
            {title}
          </Text>
          <Text style={styles.meta} numberOfLines={1}>
            {outgoing ? 'Outgoing' : 'Incoming'} · {item.kind === 'corom' ? 'Corom' : 'Shadow'}
            {item.kind === 'corom' && item.coromName ? ` · ${item.coromName}` : ''}
          </Text>
        </View>
        <View style={styles.right}>
          <Text style={styles.time}>{formatListTime(item.createdAt)}</Text>
          <Text style={[styles.status, missed && styles.statusMissed]} numberOfLines={1}>
            {statusLabel(item)}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <Text style={styles.greeting}>Recent activity</Text>
        <Text style={styles.title}>Calls</Text>
      </View>

      <View style={styles.searchWrap}>
        <SearchIcon color={colors.subtext} size={17} />
        <TextInput
          style={styles.search}
          value={query}
          onChangeText={setQuery}
          placeholder="Search calls"
          placeholderTextColor={colors.subtext}
          returnKeyType="search"
        />
      </View>

      <FlatList
        data={visible}
        keyExtractor={r => r.id}
        renderItem={renderItem}
        contentContainerStyle={styles.list}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>{records.length ? 'No matches' : 'No calls yet'}</Text>
            <Text style={styles.emptyText}>
              {records.length
                ? 'Try a different name.'
                : 'Calls you make or receive will be listed here, with what happened.'}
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
    list: { paddingTop: 14, paddingBottom: 120 },
    card: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: 16,
      marginBottom: 10,
      paddingHorizontal: 14,
      paddingVertical: 13,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
    },
    body: { flex: 1, marginLeft: 13 },
    name: { ...TYPOGRAPHY.rowTitle, color: colors.text },
    // Danger red at 16px needs deepening to clear AA on the light panel.
    nameMissed: { color: isDark(colors.bg) ? colors.danger : mix(colors.danger, '#000000', 0.22) },
    meta: { ...TYPOGRAPHY.caption, fontSize: 12, color: colors.subtext, marginTop: 2 },
    right: { alignItems: 'flex-end', marginLeft: 10, maxWidth: 100 },
    time: { ...TYPOGRAPHY.caption, fontSize: 11.5, color: colors.subtext },
    status: {
      ...TYPOGRAPHY.caption,
      fontSize: 12,
      fontWeight: '600',
      color: colors.subtext,
      marginTop: 3,
    },
    statusMissed: { color: isDark(colors.bg) ? colors.danger : mix(colors.danger, '#000000', 0.22) },
    empty: { alignItems: 'center', paddingHorizontal: 32, paddingTop: 60 },
    emptyTitle: { ...TYPOGRAPHY.heading, color: colors.text },
    emptyText: {
      ...TYPOGRAPHY.caption,
      color: colors.subtext,
      marginTop: 8,
      textAlign: 'center',
    },
  });
