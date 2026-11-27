import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  FlatList,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useFocusEffect, useIsFocused } from '@react-navigation/native';
import { useSession } from '../SessionContext';
import { useChatStore } from '../chatStore';
import { messagePreview } from '../messageText';
import { Avatar, MediaGlyph } from '../ui';
import { haptic } from '../haptics';
import {
  FONTS,
  formatListTime,
  GREETING_HEADER,
  mix,
  TYPOGRAPHY,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';
import { subscribeToAllMessages } from '../socket';
import type { ChatSummary } from '../api';

type Filter = 'all' | 'unread';

function greetingFor(hour: number): string {
  if (hour < 12) return 'Good Morning';
  if (hour < 18) return 'Good Afternoon';
  return 'Good Evening';
}

function chatTitle(item: ChatSummary): string {
  return item.user.name?.trim() || item.user.email || item.user.phone;
}

/** Double tick shown before the preview only for my own, non-deleted messages. */
function PreviewTicks({ color }: { color: string }) {
  return <Text style={[stylesStatic.tick, { color }]}>✓✓</Text>;
}

type ChatRowProps = {
  item: ChatSummary;
  mine: boolean;
  typing: boolean;
  onPress: () => void;
};

const ChatRow = React.memo(function ChatRowContent({ item, mine, typing, onPress }: ChatRowProps) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const title = chatTitle(item);
  const read = !!item.lastMessage?.readAt;
  const preview = typing
    ? 'typing…'
    : item.lastMessage
    ? messagePreview(item.lastMessage)
    : 'Say hello';
  const showTick = mine && !item.lastMessage?.deleted;
  const previewKind =
    !typing && item.lastMessage && item.lastMessage.kind && item.lastMessage.kind !== 'text'
      ? item.lastMessage.kind
      : null;
  const unread = item.unread > 0;

  return (
    <TouchableOpacity style={styles.row} activeOpacity={0.7} onPress={onPress}>
      <Avatar user={item.user} size={52} />
      <View style={styles.rowBody}>
        <View style={styles.rowTop}>
          <Text
            style={[styles.rowTitle, unread ? styles.rowTitleUnread : styles.rowTitleRead]}
            numberOfLines={1}>
            {title}
          </Text>
          {item.lastMessage ? (
            <Text style={[styles.time, unread && styles.timeUnread]}>
              {formatListTime(item.lastMessage.createdAt)}
            </Text>
          ) : null}
        </View>
        <View style={styles.rowBottom}>
          {showTick ? (
            <PreviewTicks color={read ? colors.accent : colors.subtext} />
          ) : null}
          {previewKind ? (
            <View style={styles.previewIcon}>
              <MediaGlyph
                kind={previewKind === 'voice' ? 'voice' : previewKind === 'video' ? 'video' : 'photo'}
                color={colors.subtext}
                size={14}
              />
            </View>
          ) : null}
          <Text
            style={[
              styles.preview,
              typing && styles.typing,
              item.lastMessage?.deleted && styles.previewDeleted,
            ]}
            numberOfLines={1}>
            {preview}
          </Text>
          {unread ? (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{item.unread > 99 ? '99+' : item.unread}</Text>
            </View>
          ) : null}
        </View>
      </View>
    </TouchableOpacity>
  );
});

export default function ChatsScreen({ navigation }: any) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { user } = useSession();
  const chats = useChatStore(state => state.chats);
  const typing = useChatStore(state => state.typing);
  const loadChats = useChatStore(state => state.loadChats);
  const applyIncoming = useChatStore(state => state.applyIncoming);
  const applyDelivered = useChatStore(state => state.applyDelivered);
  const applyRead = useChatStore(state => state.applyRead);
  const applyUpdate = useChatStore(state => state.applyUpdate);
  const focused = useIsFocused();
  const [refreshing, setRefreshing] = useState(false);
  const [filter, setFilter] = useState<Filter>('all');
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');

  useFocusEffect(
    useCallback(() => {
      loadChats().catch(e => console.warn('[chats] load failed', e));
    }, [loadChats])
  );

  useEffect(() => {
    if (!focused) return;
    const unsub = subscribeToAllMessages(
      evt => {
        if (evt.type === 'insert') {
          const m = evt.message;
          const already = (useChatStore.getState().messages[m.chatId] ?? []).some(x => x.id === m.id);
          if (!already) applyIncoming(m.chatId, m);
          if (m.senderId !== user?.id) {
            if (!already) {
              useChatStore.setState(state => ({
                chats: state.chats.map(c =>
                  c.id === m.chatId ? { ...c, unread: c.unread + 1 } : c
                ),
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
            applyUpdate(m.chatId, m);
          } else if (m.readAt) {
            applyRead(m.chatId, m.senderId);
          } else {
            applyDelivered([m.id]);
          }
        }
      },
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

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    return chats.filter(c => {
      if (filter === 'unread' && c.unread <= 0) return false;
      if (!q) return true;
      const hay = `${chatTitle(c)} ${c.lastMessage ? messagePreview(c.lastMessage) : ''}`.toLowerCase();
      return hay.includes(q);
    });
  }, [chats, filter, query]);

  // "Recent" is the same real list, most-recent first, capped so the row stays
  // a quick glance rather than a second inbox.
  const recent = useMemo(
    () =>
      [...chats]
        .filter(c => c.lastMessage)
        .sort((a, b) => (b.lastMessage?.createdAt ?? 0) - (a.lastMessage?.createdAt ?? 0))
        .slice(0, 12),
    [chats]
  );

  const openChat = (item: ChatSummary) => {
    haptic('light');
    navigation.navigate('ChatRoom', { chatId: item.id, peer: item.user });
  };

  const hour = new Date().getHours();
  const firstName = (user?.name?.trim() || '').split(/\s+/)[0];

  const renderItem = ({ item }: { item: ChatSummary }) => (
    <ChatRow
      item={item}
      mine={!!item.lastMessage && item.lastMessage.senderId === user?.id}
      typing={!!typing?.[item.id]}
      onPress={() => openChat(item)}
    />
  );

  const listHeader = (
    <View>
      <View style={styles.header}>
        {GREETING_HEADER.enabled ? (
          <Text style={styles.greeting} numberOfLines={1}>
            {greetingFor(hour)}
            {firstName ? `, ${firstName}` : ''}
          </Text>
        ) : null}
        <View style={styles.titleRow}>
          <Text style={styles.title}>Chats</Text>
          <View style={styles.titleActions}>
            <TouchableOpacity
              style={styles.roundButton}
              accessibilityLabel="Search chats"
              activeOpacity={0.7}
              onPress={() => {
                haptic('light');
                setSearchOpen(v => !v);
              }}>
              <View style={styles.searchLens} />
              <View style={styles.searchStem} />
            </TouchableOpacity>
            <TouchableOpacity
              accessibilityLabel="Open settings"
              activeOpacity={0.8}
              onPress={() => {
                haptic('light');
                navigation.navigate('Settings');
              }}>
              <Avatar user={user} size={40} />
            </TouchableOpacity>
          </View>
        </View>

        {searchOpen ? (
          <TextInput
            style={styles.searchField}
            value={query}
            onChangeText={setQuery}
            placeholder="Search chats"
            placeholderTextColor={colors.subtext}
            autoFocus
            returnKeyType="search"
          />
        ) : null}

        <View style={styles.pillsRow}>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              haptic('light');
              navigation.navigate('LivAi');
            }}
            style={styles.pill}>
            <Text style={styles.pillGlyph}>✦</Text>
            <Text style={styles.pillText}>LIV AI</Text>
          </TouchableOpacity>
          <TouchableOpacity
            activeOpacity={0.75}
            onPress={() => {
              haptic('light');
              navigation.navigate('Coroms');
            }}
            style={styles.pill}>
            <Text style={styles.pillGlyph}>▣</Text>
            <Text style={styles.pillText}>COROMS</Text>
          </TouchableOpacity>
        </View>

        <View style={styles.chips}>
          <TouchableOpacity
            style={[styles.chip, filter === 'all' && styles.chipActive]}
            onPress={() => setFilter('all')}>
            <Text style={[styles.chipText, filter === 'all' && styles.chipTextActive]}>All</Text>
          </TouchableOpacity>
          <TouchableOpacity
            style={[styles.chip, filter === 'unread' && styles.chipActive]}
            onPress={() => setFilter('unread')}>
            <Text style={[styles.chipText, filter === 'unread' && styles.chipTextActive]}>
              Unread
            </Text>
          </TouchableOpacity>
        </View>
      </View>

      {recent.length > 0 ? (
        <ScrollView
          horizontal
          showsHorizontalScrollIndicator={false}
          contentContainerStyle={styles.recentRow}>
          <TouchableOpacity
            style={styles.recentItem}
            activeOpacity={0.8}
            onPress={() => {
              haptic('light');
              navigation.navigate('People');
            }}>
            <View style={styles.recentNew}>
              <Text style={styles.recentNewGlyph}>+</Text>
            </View>
            <Text style={styles.recentName} numberOfLines={1}>
              New chat
            </Text>
          </TouchableOpacity>
          {recent.map(item => (
            <TouchableOpacity
              key={item.id}
              style={styles.recentItem}
              activeOpacity={0.8}
              onPress={() => openChat(item)}>
              <View>
                <Avatar user={item.user} size={58} />
                {item.unread > 0 ? (
                  <View style={styles.recentBadge}>
                    <Text style={styles.recentBadgeText}>
                      {item.unread > 99 ? '99+' : item.unread}
                    </Text>
                  </View>
                ) : null}
                {typing?.[item.id] ? (
                  <View style={styles.typingPill}>
                    <Text style={styles.typingPillText}>Typing..</Text>
                  </View>
                ) : null}
              </View>
              <Text style={styles.recentName} numberOfLines={1}>
                {chatTitle(item)}
              </Text>
            </TouchableOpacity>
          ))}
        </ScrollView>
      ) : null}
    </View>
  );

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <FlatList
        data={visible}
        keyExtractor={c => c.id}
        renderItem={renderItem}
        ListHeaderComponent={listHeader}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} />}
        ItemSeparatorComponent={() => <View style={styles.sep} />}
        ListEmptyComponent={
          <View style={styles.empty}>
            <Text style={styles.emptyTitle}>
              {filter === 'unread' ? 'No unread chats' : 'No chats yet'}
            </Text>
            <Text style={styles.emptyText}>
              {filter === 'unread'
                ? 'Everything is read. New messages will show up here.'
                : 'Open the People tab to start a conversation.'}
            </Text>
          </View>
        }
        contentContainerStyle={[
          styles.list,
          visible.length === 0 && { flexGrow: 1 },
        ]}
        keyboardShouldPersistTaps="handled"
      />
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: { paddingHorizontal: 20, paddingTop: 10 },
    greeting: { ...TYPOGRAPHY.greeting, color: colors.subtext, marginBottom: 4 },
    titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { ...TYPOGRAPHY.display, color: colors.text },
    titleActions: { flexDirection: 'row', alignItems: 'center' },
    roundButton: {
      width: 44,
      height: 44,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.bg,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 10,
    },
    searchLens: {
      width: 15,
      height: 15,
      borderRadius: 7.5,
      borderWidth: 2,
      borderColor: colors.text,
      marginTop: -2,
      marginLeft: -2,
    },
    searchStem: {
      position: 'absolute',
      width: 7,
      height: 2,
      borderRadius: 1,
      backgroundColor: colors.text,
      transform: [{ rotate: '45deg' }],
      right: 12,
      bottom: 14,
    },
    searchField: {
      marginTop: 12,
      height: 44,
      borderRadius: 22,
      paddingHorizontal: 16,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.border,
      color: colors.text,
      fontSize: 15,
    },
    pillsRow: { flexDirection: 'row', marginTop: 12 },
    pill: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 12,
      height: 34,
      borderRadius: 17,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.bg,
      marginRight: 8,
    },
    pillGlyph: { color: colors.accent, fontSize: 12, marginRight: 6 },
    pillText: {
      color: colors.text,
      fontSize: 10.5,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    chips: { flexDirection: 'row', marginTop: 14, marginBottom: 4 },
    chip: {
      height: 38,
      paddingHorizontal: 18,
      borderRadius: 19,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.bg,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 8,
    },
    // White label needs a deeper green than the badge green to stay AA.
    chipActive: {
      backgroundColor: mix(colors.success, '#000000', 0.4),
      borderColor: mix(colors.success, '#000000', 0.4),
    },
    chipText: { ...TYPOGRAPHY.button, fontSize: 13.5, fontFamily: FONTS.semibold, color: colors.text },
    chipTextActive: { color: '#FFFFFF', fontFamily: FONTS.bold },
    recentRow: { paddingHorizontal: 20, paddingTop: 14, paddingBottom: 6 },
    recentItem: { width: 68, marginRight: 14, alignItems: 'center' },
    recentNew: {
      width: 58,
      height: 58,
      borderRadius: 29,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
      alignItems: 'center',
      justifyContent: 'center',
      marginBottom: 6,
    },
    recentNewGlyph: { color: colors.subtext, fontSize: 26, fontWeight: '300', marginTop: -2 },
    recentName: { ...TYPOGRAPHY.caption, fontSize: 11.5, fontFamily: FONTS.semibold, color: colors.text, textAlign: 'center' },
    recentBadge: {
      position: 'absolute',
      top: -3,
      right: -3,
      minWidth: 20,
      height: 20,
      borderRadius: 10,
      paddingHorizontal: 5,
      backgroundColor: mix(colors.danger, '#000000', 0.35),
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 2,
      borderColor: colors.bg,
    },
    recentBadgeText: { color: '#FFFFFF', fontSize: 10, fontWeight: '800' },
    typingPill: {
      position: 'absolute',
      top: -8,
      alignSelf: 'center',
      backgroundColor: colors.warning,
      borderRadius: 8,
      paddingHorizontal: 6,
      paddingVertical: 2,
    },
    typingPillText: { color: '#FFFFFF', fontSize: 9, fontWeight: '800' },
    row: {
      flexDirection: 'row',
      paddingHorizontal: 20,
      paddingVertical: 12,
      backgroundColor: colors.bg,
    },
    rowBody: { flex: 1, marginLeft: 14, justifyContent: 'center' },
    rowTop: { flexDirection: 'row', alignItems: 'center' },
    rowTitle: { ...TYPOGRAPHY.rowTitle, flex: 1 },
    rowTitleUnread: { fontFamily: FONTS.bold, color: colors.text },
    rowTitleRead: { fontFamily: FONTS.medium, color: colors.text },
    tick: { fontSize: 11.5, marginRight: 4, letterSpacing: -1.5 },
    time: { ...TYPOGRAPHY.caption, fontSize: 12, color: colors.subtext, marginLeft: 8 },
    timeUnread: { color: colors.subtext, fontWeight: '700' },
    rowBottom: { flexDirection: 'row', alignItems: 'center', marginTop: 3 },
    previewIcon: { marginRight: 6, justifyContent: 'center' },
    preview: { ...TYPOGRAPHY.caption, flex: 1, color: colors.subtext },
    typing: { color: colors.warning, fontStyle: 'italic' },
    previewDeleted: { fontStyle: 'italic' },
    badge: {
      minWidth: 20,
      height: 20,
      borderRadius: 10,
      backgroundColor: colors.danger,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
      marginLeft: 8,
    },
    badgeText: { color: '#FFFFFF', fontSize: 11, fontWeight: '800' },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 86 },
    empty: { alignItems: 'center', justifyContent: 'center', padding: 32, paddingTop: 56 },
    emptyTitle: { ...TYPOGRAPHY.heading, color: colors.text },
    emptyText: { ...TYPOGRAPHY.caption, color: colors.subtext, marginTop: 8, textAlign: 'center' },
    list: { paddingBottom: 120 },
  });

const stylesStatic = StyleSheet.create({
  tick: { fontSize: 11.5, marginRight: 4, letterSpacing: -1.5 },
});
