/**
 * Call history — the account's recent Shadow Calls and Corom calls.
 *
 * Rows come from the on-device log (instant, offline) merged with the
 * `call_history` table when it is reachable. Tapping a row reopens the chat,
 * so a missed call is one tap from being returned.
 */
import React, { useCallback, useState } from 'react';
import { FlatList, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { useFocusEffect } from '@react-navigation/native';

import {
  loadLocalHistory,
  syncRemoteHistory,
  useCallLog,
  type CallRecord,
} from '../call/callHistory';
import { openChat } from '../navigation/openChat';
import { haptic } from '../haptics';
import {
  brand,
  formatListTime,
  glow,
  useTheme,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';

function statusLabel(record: CallRecord): string {
  switch (record.status) {
    case 'missed':
      return record.direction === 'incoming' ? 'Missed' : 'No answer';
    case 'declined':
      return record.direction === 'incoming' ? 'Declined' : 'Declined';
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
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const records = useCallLog(state => state.records);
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

  const renderItem = ({ item }: { item: CallRecord }) => {
    const missed = isUnanswered(item);
    const outgoing = item.direction === 'outgoing';
    const title = item.peerName || 'livOn';
    return (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={0.7}
        onPress={() => {
          haptic('light');
          if (item.chatId && item.peerId) void openChat(item.chatId, item.peerId);
        }}>
        <View style={[styles.glyph, missed && styles.glyphMissed]}>
          <Text style={[styles.glyphText, missed && styles.glyphTextMissed]}>
            {item.kind === 'corom' ? '▣' : outgoing ? '↗' : '↙'}
          </Text>
        </View>
        <View style={styles.body}>
          <Text
            style={[styles.name, missed && styles.nameMissed]}
            numberOfLines={1}>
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
      <LinearGradient
        colors={gradients.glassHeader}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={styles.header}>
        <View style={styles.headerSpacer} />
        <Text style={styles.title}>CALLS</Text>
        <View style={styles.headerSpacer} />
      </LinearGradient>

      <FlatList
        data={records}
        keyExtractor={r => r.id}
        renderItem={renderItem}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        contentContainerStyle={records.length === 0 && styles.emptyWrap}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No calls yet</Text>
            <Text style={styles.emptyText}>
              Calls you make or receive will be listed here, with what happened.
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
    header: {
      paddingHorizontal: 16,
      paddingVertical: 14,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderBottomWidth: 1,
      borderBottomColor: 'rgba(0, 229, 255, 0.32)',
      ...glow(colors.glow, 14, 0.28),
    },
    title: {
      color: colors.accent,
      fontSize: 18,
      fontWeight: '800',
      letterSpacing: 4,
      textShadowColor: colors.accent,
      textShadowRadius: 12,
    },
    headerSpacer: { width: 30 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 16,
      paddingVertical: 13,
    },
    glyph: {
      width: 40,
      height: 40,
      borderRadius: 20,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: brand.cyan,
      backgroundColor: 'rgba(0, 243, 255, 0.08)',
    },
    glyphMissed: { borderColor: 'rgba(255, 77, 109, 0.75)', backgroundColor: 'rgba(255, 77, 109, 0.08)' },
    glyphText: { color: brand.cyan, fontSize: 17, fontWeight: '700' },
    glyphTextMissed: { color: colors.danger },
    body: { flex: 1, marginLeft: 14 },
    name: { color: colors.text, fontSize: 16, fontWeight: '600' },
    nameMissed: { color: colors.danger },
    meta: { color: colors.subtext, fontSize: 11.5, marginTop: 2, letterSpacing: 0.3 },
    right: { alignItems: 'flex-end', marginLeft: 10, maxWidth: 96 },
    time: { color: colors.subtext, fontSize: 11 },
    status: { color: colors.subtext, fontSize: 11.5, marginTop: 3, fontWeight: '600' },
    statusMissed: { color: colors.danger },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 70 },
    emptyWrap: { flex: 1 },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.accent, letterSpacing: 1 },
    emptyText: {
      fontSize: 14,
      color: colors.subtext,
      marginTop: 8,
      textAlign: 'center',
      lineHeight: 20,
    },
  });
