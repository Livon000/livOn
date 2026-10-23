import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Animated,
  FlatList,
  KeyboardAvoidingView,
  Platform,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { useSession } from '../SessionContext';
import { useChatStore } from '../chatStore';
import { Avatar } from '../ui';
import { TypewriterText } from '../components/TypewriterText';
import { haptic } from '../haptics';
import { colors, formatDayDivider, formatTime, gradients, glow } from '../theme';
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
  const insets = useSafeAreaInsets();

  /**
   * Ids of incoming messages that arrived live and should type themselves out.
   * We mark an id here on arrival, then remove it once its animation finishes so
   * scrolling or re-rendering never replays the effect.
   */
  const [typingIds, setTypingIds] = useState<Set<string>>(new Set());
  const knownIds = useRef<Set<string>>(new Set());

  /**
   * Send button feedback. The composer floats over the list, so the button has
   * no hover state to lean on — a press shrinks it slightly and nudges the
   * chevrons forward, which reads as the same "the control noticed you" cue.
   */
  const sendScale = useRef(new Animated.Value(1)).current;
  const chevronShift = useRef(new Animated.Value(0)).current;
  const [sendPressed, setSendPressed] = useState(false);

  const sendPressIn = () => {
    setSendPressed(true);
    Animated.spring(sendScale, {
      toValue: 0.9,
      useNativeDriver: true,
      speed: 40,
      bounciness: 0,
    }).start();
    Animated.spring(chevronShift, {
      toValue: 3,
      useNativeDriver: true,
      speed: 40,
      bounciness: 0,
    }).start();
  };

  const sendPressOut = () => {
    setSendPressed(false);
    Animated.spring(sendScale, {
      toValue: 1,
      useNativeDriver: true,
      speed: 18,
      bounciness: 9,
    }).start();
    Animated.spring(chevronShift, {
      toValue: 0,
      useNativeDriver: true,
      speed: 18,
      bounciness: 9,
    }).start();
  };

  /** Height of the floating composer, reserved at the end of the message list. */
  const bottomInset = insets.bottom;
  const composerSpace = 104 + bottomInset;

  /**
   * Scroll to the newest message. The list is loaded asynchronously, so this
   * runs twice: once when the content size changes and once a moment later,
   * after the newest row has been laid out.
   */
  const scrollToLatest = () => {
    listRef.current?.scrollToEnd({ animated: false });
  };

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
    haptic('medium');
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
          <LinearGradient
            colors={mine ? gradients.bubbleMine : gradients.bubbleTheirs}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={[styles.bubble, mine ? styles.bubbleMine : styles.bubbleTheirs]}>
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
          </LinearGradient>
        </View>
      </>
    );
  };

  const title = peer.name?.trim() || peer.email || peer.phone;

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <LinearGradient
        colors={gradients.glassHeader}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.headerBody}
          onPress={() => {
            haptic('light');
            navigation.navigate('ContactProfile', { user: peer });
          }}>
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
      </LinearGradient>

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
          keyboardDismissMode="on-drag"
          ListFooterComponent={<View style={{ height: composerSpace }} />}
          onContentSizeChange={() => {
            scrollToLatest();
            setTimeout(scrollToLatest, 120);
          }}
        />
        {/* Floating glass composer: the translucent bar fades out at its top
            edge so messages scroll underneath it instead of stopping above it. */}
        <LinearGradient
          colors={gradients.glassBar}
          locations={[0, 0.55, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          style={[styles.composer, { paddingBottom: 10 + bottomInset }]}
          pointerEvents="box-none">
          <TextInput
            style={styles.input}
            value={draft}
            onChangeText={onDraftChange}
            onFocus={() => setTimeout(scrollToLatest, 300)}
            placeholder="Message"
            placeholderTextColor={colors.subtext}
            multiline
          />
          <TouchableOpacity
            style={[
              styles.sendWrap,
              !draft.trim() && styles.sendDisabled,
              sendPressed && draft.trim() && styles.sendWrapHot,
            ]}
            onPress={onSend}
            onPressIn={sendPressIn}
            onPressOut={sendPressOut}
            disabled={!draft.trim()}
            activeOpacity={1}>
            <Animated.View style={{ transform: [{ scale: sendScale }] }}>
              <LinearGradient
                colors={gradients.cta}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.send}>
                <Animated.View
                  style={[
                    styles.chevrons,
                    { transform: [{ translateX: chevronShift }, { scaleX: 1.25 }] },
                  ]}>
                  <Text style={[styles.chevron, styles.chevronTrail]}>›</Text>
                  <Text style={[styles.chevron, styles.chevronMid]}>›</Text>
                  <Text style={styles.chevron}>›</Text>
                </Animated.View>
              </LinearGradient>
            </Animated.View>
          </TouchableOpacity>
        </LinearGradient>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  flex: { flex: 1 },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 8,
    paddingRight: 14,
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0, 229, 255, 0.32)',
    ...glow(colors.glow, 14, 0.28),
  },
  back: { paddingHorizontal: 12, paddingVertical: 6 },
  backText: { color: colors.accent, fontSize: 30, lineHeight: 30, textShadowColor: colors.accent, textShadowRadius: 10 },
  headerBody: { flex: 1, flexDirection: 'row', alignItems: 'center' },
  headerText: { marginLeft: 10, flex: 1 },
  headerTitle: { color: colors.text, fontSize: 17, fontWeight: '700', letterSpacing: 0.3 },
  headerSub: { color: colors.accent, fontSize: 12, marginTop: 1, letterSpacing: 0.5 },
  listContent: {
    flexGrow: 1,
    paddingTop: 10,
    paddingHorizontal: 8,
  },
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
    borderColor: 'rgba(0, 229, 255, 0.45)',
    borderTopRightRadius: 3,
    ...glow(colors.glow, 10, 0.35),
  },
  bubbleTheirs: {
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
    position: 'absolute',
    left: 0,
    right: 0,
    bottom: 0,
    flexDirection: 'row',
    alignItems: 'flex-end',
    paddingHorizontal: 8,
    paddingTop: 18,
  },
  input: {
    flex: 1,
    backgroundColor: 'rgba(19, 30, 51, 0.72)',
    borderWidth: 1,
    borderColor: 'rgba(0, 229, 255, 0.28)',
    borderRadius: 22,
    paddingHorizontal: 16,
    paddingTop: 10,
    paddingBottom: 10,
    maxHeight: 120,
    fontSize: 16,
    color: colors.text,
  },
  sendWrap: { marginLeft: 8, borderRadius: 23, ...glow(colors.accent, 14, 0.8) },
  sendWrapHot: { ...glow(colors.accent, 20, 1) },
  send: {
    width: 46,
    height: 46,
    borderRadius: 23,
    alignItems: 'center',
    justifyContent: 'center',
  },
  sendDisabled: { opacity: 0.3, shadowOpacity: 0, elevation: 0 },
  // Three chevrons read as forward motion; the trail fades so the eye lands on
  // the leading arrow. Tucked tight with negative letter spacing.
  chevrons: {
    flexDirection: 'row',
    alignItems: 'center',
    // The › glyph sits low inside its line box, so pull the row up to put the
    // ink — not the text box — dead centre of the circle.
    marginTop: -8,
  },
  chevron: {
    color: colors.bg,
    fontSize: 48,
    lineHeight: 52,
    fontWeight: '900',
    letterSpacing: -6,
    includeFontPadding: false,
  },
  chevronMid: { opacity: 0.72 },
  chevronTrail: { opacity: 0.45 },
});
