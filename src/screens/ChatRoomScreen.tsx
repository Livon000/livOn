import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  FlatList,
  Keyboard,
  KeyboardAvoidingView,
  PanResponder,
  Platform,
  Pressable,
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
import { VoiceBubble } from '../components/VoiceBubble';
import VoiceRecordingOrb from '../components/VoiceRecordingOrb';
import MessageActions from '../components/MessageActions';
import { haptic } from '../haptics';
import { colors, formatDayDivider, formatTime, gradients, glow } from '../theme';
import { sendMessage, markRead, sendTyping, subscribeToChat } from '../socket';
import { api, ApiError, type Message, type User } from '../api';
import {
  cancelRecording,
  deleteRecording,
  ensureMicPermission,
  formatDuration,
  hasMicPermission,
  onAudioEvent,
  startRecording,
  stopRecording,
  supportsVoice,
  type Take,
} from '../audio';

function Ticks({ msg }: { msg: Message }) {
  if (msg.readAt) {
    return <Text style={[styles.tick, styles.tickRead]}>✓✓</Text>;
  }
  if (msg.deliveredAt) {
    return <Text style={styles.tick}>✓✓</Text>;
  }
  return <Text style={styles.tick}>✓</Text>;
}

/**
 * Monochrome microphone drawn from views — the platform emoji is full colour
 * and would fight the black-on-cyan button.
 */
function MicIcon({ color }: { color: string }) {
  return (
    <View style={styles.mic}>
      <View style={[styles.micCapsule, { backgroundColor: color }]} />
      <View style={[styles.micArc, { borderColor: color }]} />
      <View style={[styles.micStem, { backgroundColor: color }]} />
    </View>
  );
}
export default function ChatRoomScreen({ route, navigation }: any) {
  const peer: User = route.params.peer;
  const chatId: string = route.params.chatId;
  const { user } = useSession();
  const { messages, loadMessages, addOptimistic, replaceOptimistic, removeOptimistic, applyUpdate, removeMessage } = useChatStore();
  const list = messages[chatId] ?? [];
  const [draft, setDraft] = useState('');
  /** Bubble the long-press menu is acting on. */
  const [actionTarget, setActionTarget] = useState<Message | null>(null);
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

  // Realtime: incoming messages for this room, typed out live. UPDATEs carry
  // tombstones ("delete for everyone"), so they land in the same store.
  useEffect(() => {
    const unsub = subscribeToChat(
      chatId,
      (message: Message) => {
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
      },
      (message: Message) => applyUpdate(chatId, message)
    );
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
      kind: 'text',
      audioPath: null,
      audioDurationMs: null,
      waveform: null,
      deletedAt: null,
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

  // ---------------------------------------------------------------- voice notes

  /** Longest note we allow, matching the native recorder's own ceiling. */
  const voiceMaxMs = 3 * 60 * 1000;
  /** Shorter than this is an accidental tap, not a message. */
  const voiceMinMs = 700;
  /** How far left the finger has to travel to arm the cancel. */
  const cancelDragPx = 70;

  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [level, setLevel] = useState(0);
  const [cancelArmed, setCancelArmed] = useState(false);

  /** Refs mirror the state so gesture callbacks never read a stale render. */
  const recordingRef = useRef(false);
  const cancelRef = useRef(false);
  const fingerDown = useRef(false);
  const finishRef = useRef<(cancelled: boolean) => void>(() => {});
  const dotPulse = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!recording) {
      dotPulse.setValue(1);
      return;
    }
    const loop = Animated.loop(
      Animated.sequence([
        Animated.timing(dotPulse, { toValue: 0.25, duration: 520, useNativeDriver: true }),
        Animated.timing(dotPulse, { toValue: 1, duration: 520, useNativeDriver: true }),
      ])
    );
    loop.start();
    return () => loop.stop();
  }, [recording, dotPulse]);

  const sendVoice = useCallback(
    async (take: { path: string; durationMs: number; waveform?: number[] }) => {
      const tempId = `temp-voice-${Date.now()}`;
      const optimistic: Message = {
        id: tempId,
        chatId,
        senderId: user!.id,
        text: '',
        createdAt: Date.now(),
        deliveredAt: null,
        readAt: null,
        kind: 'voice',
        audioPath: null,
        audioDurationMs: take.durationMs,
        waveform: take.waveform ?? null,
        localUri: take.path,
        pending: true,
        deletedAt: null,
      };
      addOptimistic(chatId, optimistic);

      try {
        const saved = await api.sendVoiceMessage(chatId, take);
        knownIds.current.add(saved.id);
        replaceOptimistic(chatId, tempId, saved);
        useChatStore.setState(state => ({
          chats: state.chats.map(c =>
            c.id === chatId
              ? {
                  ...c,
                  user: { ...c.user, ...peer },
                  lastMessage: {
                    id: saved.id,
                    text: saved.text,
                    senderId: saved.senderId,
                    createdAt: saved.createdAt,
                    kind: 'voice',
                  },
                }
              : c
          ),
        }));
      } catch {
        // Keep the local file so the bubble can offer a retry.
        useChatStore.setState(state => ({
          messages: {
            ...state.messages,
            [chatId]: (state.messages[chatId] ?? []).map(m =>
              m.id === tempId ? { ...m, pending: false, failed: true } : m
            ),
          },
        }));
      }
    },
    [chatId, user, peer, addOptimistic, replaceOptimistic]
  );

  const retryVoice = useCallback(
    (message: Message) => {
      if (!message.localUri) return;
      useChatStore.setState(state => ({
        messages: {
          ...state.messages,
          [chatId]: (state.messages[chatId] ?? []).filter(m => m.id !== message.id),
        },
      }));
      sendVoice({
        path: message.localUri,
        durationMs: message.audioDurationMs ?? 0,
        waveform: message.waveform ?? undefined,
      });
    },
    [chatId, sendVoice]
  );

  // ---------------------------------------------------------------- deletion

  /** Close the long-press sheet. */
  const closeActions = () => setActionTarget(null);

  /**
   * "Delete for me" — the row is hidden per-account in `message_deletions`, so
   * it stays gone after a reload and on any other device signed in as us.
   * Pending/failed sends never reached the server; just drop them locally.
   */
  const deleteForMe = async () => {
    const target = actionTarget;
    if (!target) return;
    setActionTarget(null);
    haptic('medium');

    if (target.pending || target.failed) {
      removeMessage(chatId, target.id);
      if (target.localUri) deleteRecording(target.localUri);
      return;
    }

    try {
      await api.deleteMessageForMe(chatId, target.id);
      removeMessage(chatId, target.id);
    } catch (e) {
      Alert.alert('Could not delete', e instanceof ApiError ? e.message : 'Try again');
    }
  };

  /**
   * "Delete for everyone" — tombstone the row (text + audio wiped, file
   * unlinked) so both phones render the placeholder. The peer's device gets it
   * over the realtime UPDATE channel.
   */
  const deleteForEveryone = async () => {
    const target = actionTarget;
    if (!target) return;
    setActionTarget(null);
    haptic('medium');

    try {
      const tombstone = await api.deleteMessageForEveryone(target);
      applyUpdate(chatId, tombstone);
    } catch (e) {
      Alert.alert('Could not delete', e instanceof ApiError ? e.message : 'Try again');
    }
  };

  const finishRecording = useCallback(
    async (cancelled: boolean) => {
      if (!recordingRef.current) return;
      recordingRef.current = false;

      const drop = cancelled || cancelRef.current;
      cancelRef.current = false;
      setRecording(false);
      setCancelArmed(false);
      setRecordMs(0);
      setLevel(0);

      if (drop) {
        await cancelRecording();
        haptic('light');
        return;
      }

      let take: Take;
      try {
        take = await stopRecording();
      } catch {
        return;
      }

      if (take.durationMs < voiceMinMs) {
        deleteRecording(take.path);
        return;
      }

      haptic('medium');
      sendVoice(take);
    },
    [sendVoice]
  );

  useEffect(() => {
    finishRef.current = finishRecording;
  }, [finishRecording]);

  const beginRecording = useCallback(async () => {
    if (!supportsVoice) return;
    Keyboard.dismiss();

    const granted = (await hasMicPermission()) || (await ensureMicPermission());
    if (!granted) return;

    try {
      await startRecording(voiceMaxMs);
    } catch {
      return;
    }

    recordingRef.current = true;
    cancelRef.current = false;
    setCancelArmed(false);
    setRecordMs(0);
    setLevel(0);
    setRecording(true);
    haptic('light');
  }, [voiceMaxMs]);

  // Recorder ticks drive the timer and the level meter.
  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onRecordingProgress', p => {
        if (!recordingRef.current) return;
        setRecordMs(p.durationMs);
        setLevel(Math.min(1, Math.sqrt(Math.max(0, p.amplitude) / 32767)));
      }),
      // Hit the 3 minute cap: send what we have.
      onAudioEvent('onRecordingMax', () => finishRef.current(false)),
    ];
    return () => offs.forEach(off => off());
  }, []);

  const micGesture = useMemo(
    () =>
      PanResponder.create({
        onStartShouldSetPanResponder: () => true,
        onMoveShouldSetPanResponder: () => true,
        onPanResponderGrant: () => {
          fingerDown.current = true;
          beginRecording();
        },
        onPanResponderMove: (_evt, gesture) => {
          const armed = gesture.dx < -cancelDragPx;
          if (armed !== cancelRef.current) {
            cancelRef.current = armed;
            setCancelArmed(armed);
            if (armed) haptic('light');
          }
        },
        onPanResponderRelease: () => {
          fingerDown.current = false;
          finishRecording(false);
        },
        onPanResponderTerminate: () => {
          fingerDown.current = false;
          finishRecording(false);
        },
      }),
    [beginRecording, finishRecording, cancelDragPx]
  );


  const renderMessage = ({ item, index }: { item: Message; index: number }) => {
    const mine = item.senderId === user?.id;
    const prev = list[index - 1];
    const showDivider =
      !prev || new Date(prev.createdAt).toDateString() !== new Date(item.createdAt).toDateString();
    const animate = !mine && typingIds.has(item.id);
    const deleted = !!item.deletedAt;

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
          <Pressable
            onLongPress={() => {
              haptic('medium');
              setActionTarget(item);
            }}
            delayLongPress={320}
            style={({ pressed }) => [styles.bubblePress, pressed && styles.bubblePressed]}>
            <LinearGradient
              colors={
                deleted
                  ? gradients.bubbleDeleted
                  : item.kind === 'voice'
                  ? gradients.voiceGlass
                  : mine
                  ? gradients.bubbleMine
                  : gradients.bubbleTheirs
              }
              start={{ x: 0, y: 0 }}
              end={{ x: 0, y: 1 }}
              style={[
                styles.bubble,
                mine ? styles.bubbleMine : styles.bubbleTheirs,
                item.kind === 'voice' && !deleted && styles.bubbleVoice,
                deleted && styles.bubbleTombstone,
              ]}>
              {deleted ? (
                <View style={styles.tombstone}>
                  <Text style={styles.tombstoneGlyph}>{item.kind === 'voice' ? '🧠' : '⌫'}</Text>
                  <Text style={styles.tombstoneText}>
                    {item.kind === 'voice' ? 'Neural Drop deleted' : 'This message was deleted'}
                  </Text>
                </View>
              ) : item.kind === 'voice' ? (
                <VoiceBubble message={item} mine={mine} onRetry={retryVoice} />
              ) : animate ? (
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
                {mine && !deleted ? <Ticks msg={item} /> : null}
                {mine && deleted ? <Text style={[styles.tick, styles.tickDeleted]}>✓</Text> : null}
              </View>
            </LinearGradient>
          </Pressable>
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
          data={list}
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
        {/* Floating Voice Recording Orb */}
        {recording && (
          <VoiceRecordingOrb
            durationMs={recordMs}
            level={level}
            onCancel={() => finishRecording(true)}
            onSend={() => finishRecording(false)}
          />
        )}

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
            placeholder={recording ? 'Recording voice note...' : 'Message'}
            placeholderTextColor={colors.subtext}
            editable={!recording}
            multiline
          />
          {draft.trim() ? (
            <TouchableOpacity
              style={[styles.sendWrap, sendPressed && styles.sendWrapHot]}
              onPress={onSend}
              onPressIn={sendPressIn}
              onPressOut={sendPressOut}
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
          ) : (
            <TouchableOpacity
              style={[
                styles.sendWrap,
                recording && styles.micRecording,
                !supportsVoice && styles.sendIdle,
              ]}
              onPress={recording ? () => finishRecording(false) : beginRecording}
              disabled={!supportsVoice}
              activeOpacity={0.8}>
              <LinearGradient
                colors={gradients.cta}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.send}>
                {supportsVoice ? (
                  <MicIcon color={colors.bg} />
                ) : (
                  <Animated.View
                    style={[
                      styles.chevrons,
                      { transform: [{ translateX: chevronShift }, { scaleX: 1.25 }] },
                    ]}>
                    <Text style={[styles.chevron, styles.chevronTrail]}>›</Text>
                    <Text style={[styles.chevron, styles.chevronMid]}>›</Text>
                    <Text style={styles.chevron}>›</Text>
                  </Animated.View>
                )}
              </LinearGradient>
            </TouchableOpacity>
          )}
        </LinearGradient>
      </KeyboardAvoidingView>

      <MessageActions
        visible={!!actionTarget}
        preview={
          actionTarget
            ? actionTarget.deletedAt
              ? actionTarget.kind === 'voice'
                ? 'Neural Drop deleted'
                : 'This message was deleted'
              : actionTarget.kind === 'voice'
              ? `Neural Drop · ${formatDuration(actionTarget.audioDurationMs ?? 0)}`
              : actionTarget.text
            : ''
        }
        kind={actionTarget?.kind ?? 'text'}
        mine={actionTarget?.senderId === user?.id}
        deleted={!!actionTarget?.deletedAt}
        onClose={closeActions}
        onDeleteForMe={deleteForMe}
        onDeleteForEveryone={deleteForEveryone}
      />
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
  bubblePress: { maxWidth: '80%' },
  bubblePressed: { opacity: 0.72 },
  bubble: {
    maxWidth: '100%',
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
  bubbleVoice: {
    paddingHorizontal: 8,
    paddingTop: 6,
    paddingBottom: 4,
    borderColor: 'rgba(0, 229, 255, 0.34)',
    ...glow(colors.glow, 12, 0.3),
  },
  bubbleTombstone: {
    borderColor: 'rgba(30, 45, 66, 0.85)',
    shadowOpacity: 0,
    elevation: 0,
  },
  tombstone: { flexDirection: 'row', alignItems: 'center', paddingVertical: 1 },
  tombstoneGlyph: { fontSize: 13, color: colors.subtext, marginRight: 7 },
  tombstoneText: {
    color: colors.subtext,
    fontSize: 14,
    fontStyle: 'italic',
    letterSpacing: 0.2,
  },
  meta: { flexDirection: 'row', alignItems: 'center', justifyContent: 'flex-end', marginTop: 3 },
  metaTime: { fontSize: 11, color: colors.subtext },
  tick: { fontSize: 11, color: colors.subtext, marginLeft: 4 },
  tickRead: { color: colors.accent, textShadowColor: colors.accent, textShadowRadius: 6 },
  tickDeleted: { color: colors.subtext, opacity: 0.7 },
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
  micRecording: { ...glow(colors.danger, 20, 0.9) },
  sendIdle: { opacity: 0.28, shadowOpacity: 0, elevation: 0 },
  mic: { width: 16, height: 21, alignItems: 'center' },
  micCapsule: { width: 7, height: 11, borderRadius: 4 },
  micArc: {
    position: 'absolute',
    top: 5,
    width: 15,
    height: 10,
    borderWidth: 2,
    borderTopWidth: 0,
    borderBottomLeftRadius: 8,
    borderBottomRightRadius: 8,
  },
  micStem: { position: 'absolute', top: 14, width: 2, height: 5, borderRadius: 1 },
  // Recording state of the composer field.
  recordingBar: {
    flexDirection: 'row',
    alignItems: 'center',
    borderColor: 'rgba(255, 77, 109, 0.45)',
    backgroundColor: 'rgba(28, 14, 22, 0.82)',
    minHeight: 44,
    paddingVertical: 10,
  },
  recDot: { width: 9, height: 9, borderRadius: 5, backgroundColor: colors.danger },
  recTime: {
    color: colors.text,
    fontSize: 14,
    marginLeft: 10,
    fontVariant: ['tabular-nums'],
    letterSpacing: 0.5,
  },
  meter: {
    flexDirection: 'row',
    alignItems: 'center',
    height: 24,
    marginLeft: 14,
  },
  meterBar: {
    width: 3,
    borderRadius: 2,
    backgroundColor: colors.accent,
    marginRight: 3,
    opacity: 0.9,
  },
  recHint: { marginLeft: 'auto', color: colors.subtext, fontSize: 11, letterSpacing: 0.3 },
  recHintCancel: { color: colors.danger, fontWeight: '700' },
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
