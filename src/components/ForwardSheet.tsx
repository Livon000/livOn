import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  Pressable,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { api, type Message, type User } from '../api';
import { useChatStore } from '../chatStore';
import { mediaLabel } from '../messageText';
import { Avatar } from '../ui';
import { haptic } from '../haptics';
import { glow, useTheme, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';

type Target = {
  id: string;
  title: string;
  subtitle: string;
  user?: User;
};

type Props = {
  visible: boolean;
  /** The messages being forwarded (empty while closing). */
  messages: Message[];
  onClose: () => void;
  /** Sends one copy per message to every selected chat; rejects when the server refused. */
  onForward: (chatIds: string[]) => Promise<void>;
};

/** One-line description of what is being forwarded, shown above the list. */
function previewOf(message: Message): string {
  if (message.deletedAt) return 'This message was deleted';
  if (message.kind === 'voice') {
    return message.karaoke ? 'Karaoke drop' : 'Neural Drop';
  }
  if (message.kind === 'image' || message.kind === 'video') {
    return message.text.trim() || mediaLabel(message);
  }
  return message.text.replace(/^> .*\n/gm, '').trim() || 'Message';
}

/**
 * WhatsApp-style "Forward to…" sheet: pick one or more chats, then send one
 * copy per chat. Forwarding never mutates the original and never re-uploads
 * from this device — the server copies the files (see api.forwardMessage).
 */
export default function ForwardSheet({ visible, messages, onClose, onForward }: Props) {
  const styles = useThemedStyles(makeStyles);
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const insets = useSafeAreaInsets();
  const chats = useChatStore(state => state.chats);
  const [coroms, setCoroms] = useState<Target[]>([]);
  const [query, setQuery] = useState('');
  const [selected, setSelected] = useState<string[]>([]);
  const [sending, setSending] = useState(false);
  /** The room the copies come from: never offered as a destination. */
  const sourceChatId = messages[0]?.chatId;

  // Fresh every time it opens: the corom list is not kept in the chat store.
  useEffect(() => {
    if (!visible) return;
    setQuery('');
    setSelected([]);
    setSending(false);
    let alive = true;
    api
      .coroms()
      .then(res => {
        if (!alive) return;
        setCoroms(
          res.coroms.map(corom => ({
            id: corom.id,
            title: corom.name,
            subtitle: corom.memberCount > 1 ? `${corom.memberCount} members` : 'Corom',
          }))
        );
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, [visible]);

  const targets = useMemo<Target[]>(() => {
    const direct = chats
      .filter(chat => chat.id !== sourceChatId)
      .map(chat => ({
        id: chat.id,
        title: chat.user.name?.trim() || chat.user.email || chat.user.phone || 'Chat',
        subtitle: 'Chat',
        user: chat.user,
      }));
    return [...direct, ...coroms.filter(corom => corom.id !== sourceChatId)];
  }, [chats, coroms, sourceChatId]);

  const shown = useMemo(() => {
    const needle = query.trim().toLowerCase();
    if (!needle) return targets;
    return targets.filter(target => target.title.toLowerCase().includes(needle));
  }, [query, targets]);

  const toggle = (id: string) => {
    haptic('light');
    setSelected(current =>
      current.includes(id) ? current.filter(value => value !== id) : [...current, id]
    );
  };

  const send = async () => {
    if (selected.length === 0 || sending) return;
    setSending(true);
    try {
      await onForward(selected);
      onClose();
    } catch (e: any) {
      setSending(false);
      Alert.alert('Could not forward', e?.message ?? 'Check your connection and try again.');
    }
  };

  if (!visible) return null;

  // A plain overlay rather than a second Modal: Android refuses to raise a new
  // Modal window while the action sheet is still dismissing, which left the
  // picker invisible. An absolutely-filled view has no such hand-off.
  return (
    <View style={[StyleSheet.absoluteFill, styles.safe]}>
      <View style={styles.body}>
        <LinearGradient colors={gradients.glassHeader} style={[styles.header, { paddingTop: insets.top }]}>
          <Pressable onPress={onClose} hitSlop={12} style={styles.close}>
            <Text style={styles.closeGlyph}>×</Text>
          </Pressable>
          <View style={styles.headerText}>
            <Text style={styles.title}>Forward to</Text>
            <Text style={styles.count}>
              {selected.length === 0
                ? messages.length > 1
                  ? `${messages.length} messages · pick chats`
                  : 'Pick one or more chats'
                : `${selected.length} selected`}
            </Text>
          </View>
        </LinearGradient>

        {messages.length > 0 ? (
          <View style={styles.preview}>
            <Text style={styles.previewText} numberOfLines={2}>
              {messages.length === 1 ? previewOf(messages[0]) : `${messages.length} messages`}
            </Text>
          </View>
        ) : null}

        <View style={styles.searchWrap}>
          <Text style={styles.searchGlyph}>⌕</Text>
          <TextInput
            style={styles.search}
            value={query}
            onChangeText={setQuery}
            placeholder="Search chats"
            placeholderTextColor={colors.textSecondary}
            autoCorrect={false}
          />
        </View>

        <FlatList
          style={styles.list}
          data={shown}
          keyExtractor={target => target.id}
          keyboardShouldPersistTaps="handled"
          contentContainerStyle={styles.listContent}
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          ListEmptyComponent={
            <Text style={styles.empty}>
              {targets.length === 0 ? 'No other chats to forward to yet.' : 'No chats match.'}
            </Text>
          }
          renderItem={({ item }) => {
            const checked = selected.includes(item.id);
            return (
              <Pressable
                onPress={() => toggle(item.id)}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
                {item.user ? (
                  <Avatar user={item.user} size={46} />
                ) : (
                  <View style={styles.coromAvatar}>
                    <Text style={styles.coromGlyph}>▣</Text>
                  </View>
                )}
                <View style={styles.rowBody}>
                  <Text style={styles.rowTitle} numberOfLines={1}>
                    {item.title}
                  </Text>
                  <Text style={styles.rowSub} numberOfLines={1}>
                    {item.subtitle}
                  </Text>
                </View>
                <View style={[styles.check, checked && styles.checkOn]}>
                  {checked ? <Text style={styles.checkGlyph}>✓</Text> : null}
                </View>
              </Pressable>
            );
          }}
        />

        <View style={[styles.footer, { paddingBottom: Math.max(14, insets.bottom + 10) }]}>
          <Pressable
            onPress={send}
            disabled={selected.length === 0 || sending}
            style={({ pressed }) => [
              styles.send,
              (selected.length === 0 || sending) && styles.sendOff,
              pressed && styles.sendPressed,
            ]}>
            {sending ? (
              <ActivityIndicator color={colors.onPrimary} />
            ) : (
              <Text style={styles.sendText}>
                {selected.length > 1 ? `SEND TO ${selected.length}` : 'SEND'}
              </Text>
            )}
          </Pressable>
        </View>
      </View>
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg, zIndex: 30, elevation: 30 },
    body: { flex: 1 },
    list: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderBottomWidth: 1,
      borderBottomColor: 'rgba(0, 229, 255, 0.28)',
      ...glow(colors.glow, 14, 0.24),
    },
    close: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeGlyph: { color: colors.accent, fontSize: 26, lineHeight: 28 },
    headerText: { marginLeft: 6 },
    title: { color: colors.text, fontSize: 18, fontWeight: '700', letterSpacing: 0.4 },
    count: { color: colors.subtext, fontSize: 12, marginTop: 2 },
    preview: {
      marginHorizontal: 16,
      marginTop: 14,
      paddingHorizontal: 14,
      paddingVertical: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: 'rgba(30, 77, 107, 0.55)',
      backgroundColor: 'rgba(7, 12, 22, 0.72)',
    },
    previewText: { color: colors.text, fontSize: 14, lineHeight: 20 },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      marginHorizontal: 16,
      marginTop: 14,
      marginBottom: 6,
      paddingHorizontal: 12,
      height: 44,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(9, 15, 27, 0.66)',
    },
    searchGlyph: { color: colors.subtext, fontSize: 17, marginRight: 8 },
    search: { flex: 1, color: colors.text, fontSize: 15, padding: 0 },
    listContent: { paddingTop: 6, paddingBottom: 12 },
    row: { flexDirection: 'row', alignItems: 'center', paddingHorizontal: 16, paddingVertical: 11 },
    rowPressed: { backgroundColor: 'rgba(0, 229, 255, 0.06)' },
    rowBody: { flex: 1, marginLeft: 14 },
    rowTitle: { color: colors.text, fontSize: 16, fontWeight: '600' },
    rowSub: { color: colors.subtext, fontSize: 12, marginTop: 2 },
    coromAvatar: {
      width: 46,
      height: 46,
      borderRadius: 23,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.32)',
      backgroundColor: 'rgba(0, 229, 255, 0.08)',
    },
    coromGlyph: { color: colors.accent, fontSize: 18 },
    check: {
      width: 26,
      height: 26,
      borderRadius: 13,
      borderWidth: 1.5,
      borderColor: 'rgba(107, 140, 174, 0.65)',
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 10,
    },
    checkOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    checkGlyph: { color: colors.onPrimary, fontSize: 15, fontWeight: '900' },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 76 },
    empty: { color: colors.subtext, fontSize: 14, textAlign: 'center', marginTop: 28 },
    footer: {
      paddingHorizontal: 16,
      paddingTop: 10,
      borderTopWidth: 1,
      borderTopColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: colors.bg,
    },
    send: {
      height: 50,
      borderRadius: 16,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendOff: { opacity: 0.35 },
    sendPressed: { opacity: 0.85 },
    sendText: { color: colors.onPrimary, fontSize: 13, fontWeight: '800', letterSpacing: 2 },
  });
