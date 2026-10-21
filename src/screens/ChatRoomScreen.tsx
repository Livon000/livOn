import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useSession } from '../SessionContext';
import { useChatStore } from '../chatStore';
import { Avatar } from '../ui';
import { TypewriterText } from '../components/TypewriterText';
import { colors, formatDayDivider, formatTime, glow } from '../theme';
import { sendMessage, markRead, sendTyping, subscribeToChat } from '../socket';
import type { Message, User } from '../api';

function Ticks({ msg }: { msg: Message }) {
  if (msg.readAt) {
    return <Text style={[styles.tick, styles.tickRead]}>✓✓</Text>;
  }
  if (msg.deliveredAt) {
    return <Text style={styles.tick}>✓✓</Text>;
  }
  return <Text style={styles.tick}>✓</Text>;
}
export default function ChatRoomScreen({ route, navigation }: any) {
  const peer: User = route.params.peer;
  const chatId: string = route.params.chatId;
  const { user } = useSession();
  const { messages, loadMessages, addOptimistic, replaceOptimistic, removeOptimistic, setTyping } =
    useChatStore();
  const list = messages[chatId] ?? [];
  const [draft, setDraft] = useState('');
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const listRef = useRef<FlatList<Message>>(null);

  /**
   * Ids of incoming messages that arrived live and should type themselves out.
   * We mark an id here on arrival, then remove it once its animation finishes so
   * scrolling or re-rendering never replays the effect.
   */
  const [typingIds, setTypingIds] = useState<Set<string>>(new Set());
  const knownIds = useRef<Set<string>>(new Set());

  const markAnimated = (id: string) => {
    setTypingIds(prev => {
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  };

  useEffect(() => {
    loadMessages(chatId).catch(() => {});
    markRead(chatId);
    // Reset animation tracking when we switch to a different chat.
    knownIds.current = new Set((messages[chatId] ?? []).map(m => m.id));
    setTypingIds(new Set());
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  // Mark read whenever new messages arrive while the room is open
  useEffect(() => {
    if (list.length) markRead(chatId);
  }, [chatId, list.length]);

  // Realtime: incoming messages for this room, typed out live.
  useEffect(() => {
    const unsub = subscribeToChat(chatId, (message: Message) => {
      const mine = message.senderId === user?.id;
      const already = (useChatStore.getState().messages[chatId] ?? []).some(m => m.id === message.id);

      if (!already) {
        useChatStore.setState(state => ({
          messages: { ...state.messages, [chatId]: [...(state.messages[chatId] ?? []), message] },
        }));
      }

      if (mine) {
        knownIds.current.add(message.id);
      } else if (!knownIds.current.has(message.id)) {
        // Fresh incoming message: let it type itself out.
        knownIds.current.add(message.id);
        setTypingIds(prev => new Set(prev).add(message.id));
        markRead(chatId);
      }
    });
    return unsub;
  }, [chatId]); // eslint-disable-line react-hooks/exhaustive-deps

  const onDraftChange = (text: string) => {
    setDraft(text);
    sendTyping(chatId, text.length > 0);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => sendTyping(chatId, false), 1500);
  };

  const onSend = async () => {
    const text = draft.trim();
    if (!text) return;
    setDraft('');
    sendTyping(chatId, false);

    const tempId = `temp-${Date.now()}`;
    const optimistic: Message = {
      id: tempId,
      chatId,
      senderId: user!.id,
      text,
      createdAt: Date.now(),
      deliveredAt: null,
      readAt: null,
    };
    addOptimistic(chatId, optimistic);

    try {
      const saved = await sendMessage(chatId, peer.id, text);
      knownIds.current.add(saved.id);
      replaceOptimistic(chatId, tempId, saved);
      useChatStore.setState(state => ({
        chats: state.chats.map(c =>
          c.id === chatId
            ? {
                ...c,
                lastMessage: { id: saved.id, text: saved.text, senderId: saved.senderId, createdAt: saved.createdAt },
                user: { ...c.user, ...peer },
              }
            : c
        ),
      }));
    } catch {
      removeOptimistic(chatId, tempId);
      addOptimistic(chatId, { ...optimistic, id: `failed-${tempId}`, text: `${text}  ⚠️ not sent` });
    }
  };

  const isTyping = useChatStore.getState().typing[chatId];

  const data = useMemo(() => list, [list]);

  const renderMessage = ({ item, index }: { item: Message; index: number }) => {
    const mine = item.senderId === user?.id;
    const prev = data[index - 1];
    const showDivider =
      !prev || new Date(prev.createdAt).toDateString() !== new Date(item.createdAt).toDateString();
    const animate = !mine && typingIds.has(item.id);

    return (
      <>
        {showDivider ? (
          <View style={styles.dividerWrap}>
            <View style={styles.divider}>
              <Text style={styles.dividerText}>{formatDayDivider(item.createdAt)}</Text>
            </View>
          </View>
        ) : null}
        <View style={[styles.bubbleRow, mine ? styles.rowRight : styles.rowLeft]}>
          <View style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
            {animate ? (
              <TypewriterText
                text={item.text}
                animate
                style={styles.bubbleText}
                onDone={() => markAnimated(item.id)}
              />
            ) : (
              <Text style={styles.bubbleText}>{item.text}</Text>
            )}
            <View style={styles.meta}>
              <Text style={styles.metaTime}>{formatTime(item.createdAt)}</Text>
              {mine ? <Ticks msg={item} /> : null}
            </View>
          </View>
        </View>
      </>
    );
  };

  const title = peer.name?.trim() || peer.email || peer.phone;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.headerBody}
          onPress={() => navigation.navigate('ContactProfile', { user: peer })}>
          <Avatar user={peer} size={38} />
          <View style={styles.headerText}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {title}
            </Text>
            {isTyping ? (
              <Text style={styles.headerSub}>typing…</Text>
            ) : (
              <Text style={styles.headerSub} numberOfLines={1}>
                {peer.about}
              </Text>
            )}
          </View>
        </TouchableOpacity>
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}>
        <FlatList
          ref={listRef}
          style={styles.flex}
          data={data}
          keyExtractor={m => m.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.listContent}
          onContentSizeChange={() => listRef.current?.scrollToEnd({ animated: false })}
        />
        <View style={styles.composer}>
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={onDraftChange}
            placeholder="Message"
            placeholderTextColor={colors.subtext}
            multiline
          />
          <TouchableOpacity
            style={[styles.send, !draft.trim() && styles.sendDisabled]}
            onPress={onSend}
            disabled={!draft.trim()}
            activeOpacity={0.85}>
            <Text style={styles.sendIcon}>➤</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  header: {
    backgroundColor: colors.header,
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomColor: colors.borderGlow,
  },
  back: { paddingHorizontal: 12, paddingVertical: 6 },
  backText: { color: colors.accent, fontSize: 30, lineHeight: 30, textShadowColor: colors.accent, textShadowRadius: 10 },
  headerBody: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  headerText: { marginLeft: 10, flex: 1 },
  headerTitle: { color: colors.text, fontSize: 17, fontWeight: '700', letterSpacing: 0.3 },
  headerSub: { color: colors.accent, fontSize: 12, marginTop: 1, letterSpacing: 0.5 },
  listContent: { paddingVertical: 10, paddingHorizontal: 8 },
  bubbleRow: { flexDirection: 'row', marginVertical: 3 },
  rowLeft: { justifyContent: 'flex-start' },
  rowRight: { justifyContent: 'flex-end' },
  bubble: {
    maxWidth: '80%',
    paddingHorizontal: 12,
    paddingTop: 8,
    paddingBottom: 5,
    borderRadius: 14,
    borderWidth: 1,
  },
  bubbleMine: {
    backgroundColor: colors.outgoing,
    borderColor: colors.accentDim,
    borderTopRightRadius: 3,
    ...glow(colors.glow, 10, 0.35),
  },
  bubbleTheirs: {
    backgroundColor: colors.incoming,
    borderColor: colors.borderGlow,
    borderTopLeftRadius: 3,
  },
  bubbleText: { fontSize: 16, color: colors.text, lineHeight: 22, letterSpacing: 0.2 },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: 3 },
  metaTime: { fontSize: 11, color: colors.subtext },
  tick: { fontSize: 11, color: colors.subtext, marginLeft: 4 },
  tickRead: { color: colors.accent, textShadowColor: colors.accent, textShadowRadius: 6 },
  dividerWrap: { alignItems: 'center', marginVertical: 10 },
  divider: {
    backgroundColor: colors.panelAlt,
    borderWidth: 1,
    borderColor: colors.borderGlow,
    paddingHorizontal: 12,
    paddingVertical: 4,
    borderRadius: 8,
  },
  dividerText: { color: colors.accent, fontSize: 10, fontWeight: '700', letterSpacing: 2 },
  composer: {
    flexDirection: 'row',
    alignItems: 'flex-end',
    padding: 8,
    backgroundColor: colors.bg,
    borderTopWidth: 1,
    borderTopColor: colors.border,
  },
  input: {
    flex: 1,
    backgroundColor: colors.panel,
    borderWidth: 1,
    borderColor: colors.borderGlow,
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
    maxHeight: 120,
    fontSize: 16,
    color: colors.text,
  },
  send: {
    width: 46,
    height: 46,
    borderRadius: 23,
    backgroundColor: colors.accent,
    alignItems: 'center',
    justifyContent: 'center',
    marginLeft: 8,
    ...glow(colors.accent, 14, 0.8),
  },
  sendDisabled: { opacity: 0.3, shadowOpacity: 0 },
  sendIcon: { color: colors.bg, fontSize: 18, fontWeight: '800' },
});
