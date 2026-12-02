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
import { useTabBarSpace } from '../navigation/FloatingTabBar';
import { useChatStore } from '../chatStore';
import { messagePreview, previewGlyph } from '../messageText';
import { Avatar, MediaGlyph } from '../ui';
import { haptic } from '../haptics';
import {
  FONTS,
  formatListTime,
  TYPOGRAPHY,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';
import { subscribeToAllMessages } from '../socket';
import type { ChatSummary } from '../api';

type Filter = 'all' | 'unread';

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
  // Karaoke answers null here: its copy already carries the microphone, so a
  // waveform beside it would describe the same drop twice.
  const previewKind = !typing && item.lastMessage ? previewGlyph(item.lastMessage) : null;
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
            <PreviewTicks color={read ? colors.primaryText : colors.subtext} />
          ) : null}
          {previewKind ? (
            <View style={styles.previewIcon}>
              <MediaGlyph
                kind={
                  previewKind === 'voice' ? 'voice' : previewKind === 'video' ? 'video' : 'photo'
                }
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
  // The bar's height grows with the device's bottom inset, so the list pads by
  // what the bar actually occupies instead of a fixed number that leaves the
  // final row underneath it on some phones.
  const tabBarSpace = useTabBarSpace();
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
            <Text style={styles.recentName} numberOfLines={2}>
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
              <Text style={styles.recentName} numberOfLines={2}>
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
          { paddingBottom: tabBarSpace + 16 },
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
    header: { paddingHorizontal: 20, paddingTop: 8 },
    titleRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    title: { fontFamily: FONTS.semibold, fontSize: 36, lineHeight: 44, letterSpacing: -0.5, color: colors.text },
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
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.outline,
      color: colors.onSurface,
      fontSize: 15,
    },

    chips: { flexDirection: 'row', marginTop: 16, gap: 8 },
    // Unselected chip: the palette's secondary (slate) surface.
    chip: {
      height: 40,
      borderRadius: 20,
      paddingHorizontal: 18,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 8,
    },
    // Selected chip: teal fill, deep navy label (8.52:1).
    chipActive: {
      backgroundColor: colors.primary,
      borderColor: colors.primary,
    },
    chipText: { ...TYPOGRAPHY.caption, fontSize: 16, fontFamily: FONTS.medium, color: colors.onSurface },
    chipTextActive: { color: colors.onPrimary, fontSize: 16, fontFamily: FONTS.bold },
    recentRow: { paddingHorizontal: 20, gap: 10, marginTop: 16 },
    // No fixed height: the item is avatar + label, and a 64 px box clipped the
    // label of anyone whose name ran past the avatar's width. 86 dp is wide
    // enough for a full three-word name at 13 pt.
    recentItem: { width: 86, alignItems: 'center' },
    // The add-story button is the one filled circle in the strip: teal with a
    // deep navy plus, per the accent rule.
    recentNew: {
      width: 58,
      height: 58,
      borderRadius: 29,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    recentNewGlyph: { color: colors.onPrimary, fontSize: 26, fontWeight: '400' },
    // Two lines: a three-word name ellipsized to "LEO JACO…" is not a name.
    recentName: { width: '100%', fontFamily: FONTS.semibold, fontSize: 12, lineHeight: 15, color: colors.textPrimary, textAlign: 'center', marginTop: 6 },
    recentBadge: {
      position: 'absolute',
      top: -4,
      right: -4,
      minWidth: 22,
      height: 22,
      borderRadius: 11,
      paddingHorizontal: 6,
      backgroundColor: colors.error,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 2,
      borderColor: colors.background,
    },
    recentBadgeText: { color: colors.onError, fontSize: 12, fontWeight: '700' },
    typingPill: {
      position: 'absolute',
      top: -8,
      alignSelf: 'center',
      backgroundColor: colors.warning,
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 2,
      minWidth: 22,
    },
    typingPillText: { color: colors.onWarning, fontSize: 11, fontWeight: '700' },
    // Chat rows are the palette's surface colour sitting on the page.
    row: {
      flexDirection: 'row',
      paddingHorizontal: 20,
      paddingVertical: 16,
      backgroundColor: colors.surface,
    },
    rowBody: { flex: 1, marginLeft: 14, justifyContent: 'center' },
    rowTop: { flexDirection: 'row', alignItems: 'center' },
    rowTitle: { fontFamily: FONTS.semibold, fontSize: 17, lineHeight: 22, letterSpacing: -0.2, color: colors.textPrimary, flex: 1 },
    rowTitleUnread: { fontFamily: FONTS.semibold, color: colors.text, textDecorationLine: 'underline' },
    rowTitleRead: { fontFamily: FONTS.medium, color: colors.text },
    tick: { fontSize: 16, color: colors.warning, marginRight: 6 },
    time: { fontSize: 12, color: colors.textSecondary, position: 'absolute', right: 20, top: 4 },
    timeUnread: { color: colors.subtext, fontWeight: '700' },
    rowBottom: { flexDirection: 'row', alignItems: 'flex-end' },
    previewIcon: { marginRight: 6, justifyContent: 'center' },
    preview: { fontSize: 14, color: colors.textSecondary, marginBottom: 6, maxHeight: 44, lineHeight: 22 },
    typing: { color: colors.warning, fontStyle: 'italic', fontSize: 12 },
    previewDeleted: { fontStyle: 'italic', color: colors.subtext },
    badge: {
      position: 'absolute',
      bottom: 4,
      right: 20,
      minWidth: 16,
      height: 16,
      borderRadius: 8,
      backgroundColor: colors.error,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 3,
      fontSize: 10,
      fontWeight: '700',
    },
    badgeText: { color: colors.onError, fontSize: 10, fontWeight: '700' },
    // RN has no calc(): the old width was dropped and the rule never drew.
    sep: { height: StyleSheet.hairlineWidth, backgroundColor: colors.outline, marginLeft: 84, marginRight: 20 },
    empty: { alignItems: 'center', justifyContent: 'center', padding: 32, paddingTop: 56 },
    emptyTitle: { fontFamily: FONTS.semibold, fontSize: 36, lineHeight: 44, letterSpacing: -0.5, color: colors.text },
    emptyText: { fontSize: 14, color: colors.subtext, textAlign: 'center' },
    list: { paddingBottom: 24 },
  });

const stylesStatic = StyleSheet.create({
  // Colour is a theme role at the call site; this block only carries metrics.
  tick: { fontSize: 16, marginRight: 6 },
});
