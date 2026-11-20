import React, { useCallback, useEffect, useState } from 'react';
import {
  FlatList,
  RefreshControl,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useSession } from '../SessionContext';
import { useChatStore } from '../chatStore';
import { messagePreview } from '../messageText';
import { Avatar, StatusDot } from '../ui';
import { haptic } from '../haptics';
import { formatListTime, glow, useThemedStyles, type ResolvedTheme, useTheme } from '../theme';
import { subscribeToAllMessages } from '../socket';
import type { ChatSummary } from '../api';

export default function ChatsScreen({ navigation }: any) {
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const { user, connected } = useSession();
  const chats = useChatStore(state => state.chats);
  const loadChats = useChatStore(state => state.loadChats);
  const applyIncoming = useChatStore(state => state.applyIncoming);
  const applyDelivered = useChatStore(state => state.applyDelivered);
  const applyRead = useChatStore(state => state.applyRead);
  const applyUpdate = useChatStore(state => state.applyUpdate);
  const focused = useIsFocused();
  const [refreshing, setRefreshing] = useState(false);

  useFocusEffect(
    useCallback(() => {
      // Swallowing the error leaves the list silently empty, which looks like
      // "no chats" rather than a failure.
      loadChats().catch((e) => console.warn('[chats] load failed', e));
    }, [loadChats])
  );

  // Realtime wiring: one channel for every message row we can see (RLS scopes it
  // to chats we're a member of). Keeps the list's last-message + unread in sync.
  useEffect(() => {
    if (!focused) return;
    const unsub = subscribeToAllMessages(evt => {
      if (evt.type === 'insert') {
        const m = evt.message;
        // Ignore our own echo if the room already handled it.
        const already = (useChatStore.getState().messages[m.chatId] ?? []).some(x => x.id === m.id);
        if (!already) applyIncoming(m.chatId, m);
        if (m.senderId !== user?.id) {
          if (!already) {
            // We're looking at the list, not the room: bump unread badge.
            useChatStore.setState(state => ({
              chats: state.chats.map(c => (c.id === m.chatId ? { ...c, unread: c.unread + 1 } : c)),
            }));
          }
        } else {
          useChatStore.setState(state => ({
            chats: state.chats.map(c =>
              c.id === m.chatId
                ? {
                    ...c,
                    lastMessage: {
                      id: m.id,
                      text: m.text,
                      senderId: m.senderId,
                      createdAt: m.createdAt,
                      kind: m.kind,
                      viewLimit: m.viewLimit,
                    },
                  }
                : c
            ),
          }));
        }
      } else if (evt.type === 'update') {
        const m = evt.message;
        if (m.deletedAt) {
          // Tombstone: bubble + preview in the open room, preview in this list.
          applyUpdate(m.chatId, m);
        } else if (m.readAt) {
          applyRead(m.chatId, m.senderId);
        } else {
          applyDelivered([m.id]);
        }
      }
    },
    // The socket just came back: the list may have missed inserts while it was
    // down, and anything typed offline should go out now.
    () => {
      loadChats().catch(() => {});
      useChatStore.getState().flushOutbox().catch(() => {});
    }
  );
    return unsub;
  }, [applyIncoming, applyDelivered, applyRead, applyUpdate, focused, loadChats, user?.id]);

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await loadChats();
    } finally {
      setRefreshing(false);
    }
  };

  const renderItem = ({ item }: { item: ChatSummary }) => {
    const isTyping = useChatStore.getState().typing[item.id];
    const preview = isTyping
      ? 'typing…'
      : item.lastMessage
      ? messagePreview(item.lastMessage)
      : 'Say hello 👋';
    const title = item.user.name?.trim() || item.user.email || item.user.phone;
    return (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={0.7}
        onPress={() => {
          haptic('light');
          navigation.navigate('ChatRoom', { chatId: item.id, peer: item.user });
        }}>
        <Avatar user={item.user} size={52} />
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {title}
            </Text>
            {item.lastMessage ? (
              <Text
                style={[
                  styles.time,
                  item.unread > 0 && styles.timeUnread,
                ]}>
                {formatListTime(item.lastMessage.createdAt)}
              </Text>
            ) : null}
          </View>
          <View style={styles.rowBottom}>
            <Text
              style={[
                styles.preview,
                isTyping && styles.typing,
                item.lastMessage?.deleted && styles.previewDeleted,
              ]}
              numberOfLines={1}>
              {item.lastMessage?.senderId === user?.id ? '' : ''}
              {preview}
            </Text>
            {item.unread > 0 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{item.unread}</Text>
              </View>
            ) : null}
          </View>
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
        <Text style={styles.headerTitle}>livOn</Text>
        <View style={styles.headerRight}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              haptic('light');
              navigation.navigate('LivAi');
            }}
            style={styles.livaiChip}>
            <Text style={styles.livaiChipText}>✦ LIV AI</Text>
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              haptic('light');
              navigation.navigate('Coroms');
            }}
            style={styles.coromsChip}>
            <Text style={styles.coromsChipGlyph}>▣</Text>
            <Text style={styles.coromsChipText}>COROMS</Text>
          </TouchableOpacity>
          <StatusDot on={connected} />
        </View>
      </LinearGradient>
      <FlatList
        data={chats}
        keyExtractor={c => c.id}
        renderItem={renderItem}
        refreshControl={
          <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#fff" />
        }
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>No chats yet</Text>
            <Text style={styles.emptyText}>
              Open the People tab to start a conversation.
            </Text>
          </View>
        }
        contentContainerStyle={chats.length === 0 && { flex: 1 }}
      />
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: {
      paddingHorizontal: 18,
      paddingVertical: 14,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      borderBottomWidth: 1,
      borderBottomColor: 'rgba(0, 229, 255, 0.32)',
      ...glow(colors.glow, 14, 0.28),
    },
    headerTitle: {
      color: colors.accent,
      fontSize: 22,
      fontWeight: '800',
      letterSpacing: 3,
      textShadowColor: colors.accent,
      textShadowRadius: 12,
    },
    headerRight: { flexDirection: 'row', alignItems: 'center' },
    livaiChip: {
      marginRight: 10,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.accent,
      backgroundColor: colors.panelAlt,
    },
    livaiChipText: {
      color: colors.accent,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    coromsChip: {
      flexDirection: 'row',
      alignItems: 'center',
      marginRight: 14,
      paddingHorizontal: 10,
      paddingVertical: 6,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.42)',
      backgroundColor: 'rgba(0, 229, 255, 0.07)',
    },
    coromsChipGlyph: { color: colors.accent, fontSize: 12, marginRight: 5 },
    coromsChipText: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
    row: { flexDirection: 'row', paddingHorizontal: 16, paddingVertical: 12, backgroundColor: colors.bg },
    rowBody: { flex: 1, marginLeft: 14, justifyContent: 'center' },
    rowTop: { flexDirection: 'row', alignItems: 'center' },
    rowTitle: { flex: 1, fontSize: 17, fontWeight: '600', color: colors.text, letterSpacing: 0.3 },
    time: { fontSize: 12, color: colors.subtext, marginLeft: 8 },
    timeUnread: { color: colors.accent, fontWeight: '700' },
    rowBottom: { flexDirection: 'row', alignItems: 'center', marginTop: 3 },
    preview: { flex: 1, fontSize: 14, color: colors.subtext },
    typing: { color: colors.accent, fontStyle: 'italic' },
    previewDeleted: { fontStyle: 'italic', opacity: 0.85 },
    badge: {
      minWidth: 22,
      height: 22,
      borderRadius: 11,
      backgroundColor: colors.accent,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
      marginLeft: 8,
      ...glow(colors.accent, 10, 0.8),
    },
    badgeText: { color: colors.bg, fontSize: 12, fontWeight: '800' },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 82 },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 },
    emptyTitle: { fontSize: 18, fontWeight: '700', color: colors.accent, letterSpacing: 1 },
    emptyText: { fontSize: 14, color: colors.subtext, marginTop: 8, textAlign: 'center', lineHeight: 20 },
  });
