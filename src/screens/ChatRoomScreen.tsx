import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  Alert,
  Animated,
  AppState,
  FlatList,
  Image,
  ImageBackground,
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
import { playAudio } from '../audio';
import LinearGradient from 'react-native-linear-gradient';
import { useFocusEffect } from '@react-navigation/native';
import { useSession } from '../SessionContext';
import { useChatStore } from '../chatStore';
import { newId } from '../ids';
import { Avatar } from '../ui';
import { TypewriterText } from '../components/TypewriterText';
import { VoiceBubble } from '../components/VoiceBubble';
import { KaraokeBubble } from '../components/KaraokeBubble';
import KaraokeScreen from './KaraokeScreen';
import VoiceRecordingOrb from '../components/VoiceRecordingOrb';
import MessageActions from '../components/MessageActions';
import ForwardSheet from '../components/ForwardSheet';
import MediaBubble from '../components/MediaBubble';
import { CoromAvatar } from '../components/CoromAvatar';
import MediaSheet from '../components/MediaSheet';
import EmojiPanel, { EMOJI_PANEL_HEIGHT, isStickerText } from '../components/EmojiPanel';
import { useStickerStore } from '../stickers/store';
import { pushRecent } from '../stickers/prefs';
import type { Sticker } from '../stickers/api';
import MediaComposer from '../components/MediaComposer';
import ChatEffect from '../components/ChatEffect';
import { mergeMessage, sameMessage } from '../messageReconcile';
import { haptic } from '../haptics';
import {
  formatDayDivider,
  formatTime,
  FONTS,
  fontFamilyFor,
  glow,
  mix,
  TYPOGRAPHY,
  useTheme,
  useThemeColors,
  useThemedStyles,
  withAlpha,
  brand,
  CALL_COLORS,
  type ResolvedTheme,
} from '../theme';
import { markRead, sendTyping, subscribeToChat, subscribeToTyping } from '../socket';
import { startCall, startCoromCall } from '../call/callSignaling';
import CallMenuButton from '../call/CallMenuButton';
import { CallLogIcon } from '../call/icons';
import { callLogSubtitle, callLogTitle, decodeCallLog } from '../call/callLogMessage';
import { api, ApiError, signedMediaUrl, type MediaMusic, type Message, type User } from '../api';
import { encodeKaraokeText, type KaraokeBacking, type KaraokeMeta } from '../karaoke';
import {
  pickMedia,
  openViewer,
  supportsMedia,
  type MediaKind,
  type MediaSource,
  type PickedMedia,
} from '../media';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { mediaLabel } from '../messageText';
import { recordingEndDecision } from '../voiceGesture';

const MIC_ASKED_KEY = '@livon/micAsked';
import {
  cancelRecording,
  deleteRecording,
  formatDuration,
  hasMicPermission,
  requestMicPermission,
  onAudioEvent,
  startRecording,
  stopRecording,
  supportsVoice,
  type Take,
} from '../audio';

const NO_MEDIA = {
  mediaPath: null,
  mediaKind: null,
  mediaThumbPath: null,
  mediaWidth: null,
  mediaHeight: null,
  mediaDurationMs: null,
  backdrop: null,
  musicPath: null,
  musicUrl: null,
  musicTitle: null,
  musicArtist: null,
  musicArt: null,
  viewLimit: 0,
  viewCount: 0,
  consumedAt: null,
} as const;

/**
 * Read receipts. `ink` is the bubble's own text colour, so the un-read ticks
 * stay legible on either bubble; a read tick switches to the theme's `tick`
 * colour (teal in dark, deep teal in light) — the one thing that changes when
 * a message is read.
 */
function Ticks({ msg, ink }: { msg: Message; ink: string }) {
  const styles = useThemedStyles(makeStyles);
  if (msg.readAt) {
    return <Text style={[styles.tick, styles.tickRead]}>✓✓</Text>;
  }
  const soft = { color: withAlpha(ink, 0.78) };
  if (msg.deliveredAt) {
    return <Text style={[styles.tick, soft]}>✓✓</Text>;
  }
  return <Text style={[styles.tick, soft]}>✓</Text>;
}

/**
 * Monochrome microphone drawn from views — the platform emoji is full colour
 * and would fight the black-on-cyan button.
 */
function MicIcon({ color }: { color: string }) {
  const styles = useThemedStyles(makeStyles);
  return (
    <View style={styles.mic}>
      <View style={[styles.micCapsule, { backgroundColor: color }]} />
      <View style={[styles.micArc, { borderColor: color }]} />
      <View style={[styles.micStem, { backgroundColor: color }]} />
    </View>
  );
}

const EMPTY_MESSAGES: Message[] = [];
/** Stable empty list, so a closed forward sheet never re-renders its parent. */
const EMPTY_FORWARDS: Message[] = [];

type MessageRowProps = {
  item: Message;
  previous: Message | undefined;
  mine: boolean;
  sender: User | null;
  showAvatar: boolean;
  animate: boolean;
  senderName: string | null;
  /** The message this one quotes, when it is still in the loaded history. */
  quoted: Message | null;
  /** Display name of the quoted message's sender. */
  quotedName: string;
  /** This account's current emoji reaction, if any. */
  myReaction: string | null;
  /** Multi-select mode: tapping the bubble toggles instead of opening it. */
  selectMode: boolean;
  selected: boolean;
  /** Flash the bubble after "jump to original" landed on it. */
  highlighted: boolean;
  onMediaPress: (item: Message) => void;
  onLongPress: (item: Message) => void;
  onAnimated: (id: string) => void;
  onRetryVoice: (message: Message) => void;
  onRetryKaraoke: (message: Message) => void;
  onRetrySend: (message: Message) => void;
  onReact: (message: Message, emoji: string) => void;
  onJumpTo: (messageId: string) => void;
  onSwipeReply: (message: Message) => void;
  onToggleSelect: (message: Message) => void;
  /** A call log's tap: dial the same kind of call again. */
  onCallBack: (mode: 'voice' | 'video') => void;
};

/**
 * One bubble. Kept outside the screen and memoized so a header update, a read
 * receipt, or a store change for another chat cannot repaint the whole list.
 */
const MessageRow = React.memo(function MessageRowContent({
  item,
  previous,
  mine,
  sender,
  showAvatar,
  animate,
  senderName,
  quoted,
  quotedName,
  myReaction,
  selectMode,
  selected,
  highlighted,
  onMediaPress,
  onLongPress,
  onAnimated,
  onRetryVoice,
  onRetryKaraoke,
  onRetrySend,
  onReact,
  onJumpTo,
  onSwipeReply,
  onToggleSelect,
  onCallBack,
}: MessageRowProps) {
  const { gradients, chat } = useTheme();
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const messageFont = fontFamilyFor(chat.font) ?? FONTS.regular;
  const bubbleRadius = chat.bubbleRadius;
  const bubbleTail = Math.max(2, Math.min(8, Math.round(bubbleRadius * 0.22)));
  const showDivider =
    !previous ||
    new Date(previous.createdAt).toDateString() !== new Date(item.createdAt).toDateString();
  const deleted = !!item.deletedAt;
  const media = item.kind === 'image' || item.kind === 'video';
  // A message that is only emoji is drawn at sticker size with no bubble, the
  // way WhatsApp shows a sticker.
  const sticker = !deleted && !media && item.kind === 'text' && isStickerText(item.text);
  // A created sticker is its own kind and has no bubble: just the cutout.
  const customSticker = !deleted && item.kind === 'sticker' && !!item.stickerUrl;
  // A call leaves a log entry in the thread; tapping it dials the same kind
  // of call again.
  const callLog = !deleted && item.kind === 'call' ? decodeCallLog(item.text) : null;

  // Swipe right to quote, the WhatsApp gesture. The responder only claims the
  // touch once it has clearly moved sideways, so a vertical scroll and the
  // long-press menu still belong to the list and to the bubble.
  const swipeX = useRef(new Animated.Value(0)).current;
  const replyPan = useMemo(
    () =>
      PanResponder.create({
        onMoveShouldSetPanResponder: (_event, gesture) =>
          Math.abs(gesture.dx) > 14 && Math.abs(gesture.dx) > Math.abs(gesture.dy) * 1.6,
        onPanResponderMove: (_event, gesture) => {
          swipeX.setValue(Math.max(0, Math.min(gesture.dx, 64)));
        },
        onPanResponderRelease: (_event, gesture) => {
          if (gesture.dx > 48) {
            haptic('light');
            onSwipeReply(item);
          }
          Animated.spring(swipeX, {
            toValue: 0,
            useNativeDriver: true,
            speed: 20,
            bounciness: 6,
          }).start();
        },
        onPanResponderTerminate: () => {
          Animated.spring(swipeX, {
            toValue: 0,
            useNativeDriver: true,
            speed: 20,
            bounciness: 6,
          }).start();
        },
      }),
    [item, onSwipeReply, swipeX]
  );

  // One chip per emoji, with how many people chose it.
  const reactionChips =
    deleted || !item.reactions
      ? []
      : Object.entries(item.reactions)
          .map(([emoji, ids]) => ({ emoji, count: ids.split(',').filter(Boolean).length }))
          .filter(entry => entry.count > 0);

  const quotedSnippet = !quoted
    ? 'Original message'
    : quoted.deletedAt
    ? 'This message was deleted'
    : quoted.kind === 'voice'
    ? quoted.karaoke
      ? '🎤 Karaoke'
      : 'Neural Drop'
    : quoted.kind === 'sticker'
    ? 'Sticker'
    : quoted.kind === 'image' || quoted.kind === 'video'
    ? mediaLabel(quoted)
    : quoted.text;

  // One colour: the fill is flat by design, no diagonal band across the bubble.
  // Sent and received are theme roles, so a light/dark switch repaints them.
  const bubbleFill = deleted
    ? gradients.bubbleDeleted[0]
    : mine
    ? colors.sentBubble
    : colors.receivedBubble;
  // Each bubble carries its own ink: navy on the pale sent bubble in light,
  // near-white on the deep teal sent bubble in dark.
  const bubbleInk = deleted
    ? colors.onSurfaceMuted
    : mine
    ? colors.onSentBubble
    : colors.onReceivedBubble;

  return (
    <>
      {showDivider ? (
        <View style={styles.dividerWrap}>
          <View style={styles.dividerChip}>
            <Text style={styles.dividerText}>{formatDayDivider(item.createdAt)}</Text>
          </View>
        </View>
      ) : null}
      <View style={[styles.bubbleRow, mine ? styles.rowRight : styles.rowLeft]}>
        {!mine && showAvatar ? (
          // Decorative: it must not swallow taps on the reaction chips that
          // sit in the same bottom band of the row.
          <View style={styles.avatarSlot} pointerEvents="none">
            <Avatar user={sender} size={28} />
          </View>
        ) : null}
        {selectMode ? (
          <View style={[styles.selectDot, selected && styles.selectDotOn]}>
            {selected ? <Text style={styles.selectTick}>✓</Text> : null}
          </View>
        ) : null}
        <View style={[styles.bubbleColumn, mine ? styles.columnRight : styles.columnLeft]}>
          <Animated.View
            style={[styles.bubbleSwipe, { transform: [{ translateX: swipeX }] }]}
            {...replyPan.panHandlers}>
            <Pressable
              onPress={
                selectMode
                  ? () => onToggleSelect(item)
                  : media
                  ? () => onMediaPress(item)
                  : customSticker && item.stickerAudioUrl
                  ? () => {
                      playAudio(item.stickerAudioUrl!).catch(() => {});
                    }
                  : item.failed
                  ? () => onRetrySend(item)
                  : undefined
              }
              onLongPress={() => (selectMode ? onToggleSelect(item) : onLongPress(item))}
              delayLongPress={320}
              style={({ pressed }) => [styles.bubblePress, pressed && styles.bubblePressed]}>
          <View
            style={[
              { backgroundColor: bubbleFill },
              styles.bubble,
              { borderRadius: bubbleRadius },
              mine
                ? { borderTopRightRadius: bubbleTail }
                : { borderTopLeftRadius: bubbleTail },
              mine ? styles.bubbleMine : styles.bubbleTheirs,
              item.kind === 'voice' && !deleted && styles.bubbleVoice,
              media && !deleted && styles.bubbleMedia,
              deleted && styles.bubbleTombstone,
              sticker && styles.bubbleSticker,
              customSticker && styles.bubbleCustomSticker,
              highlighted && styles.bubbleHighlight,
            ]}>
            {!deleted && item.forwarded ? (
              <View style={styles.forwardedRow}>
                <Text style={[styles.forwardedGlyph, { color: withAlpha(bubbleInk, 0.7) }]}>↱</Text>
                <Text style={[styles.forwardedLabel, { color: withAlpha(bubbleInk, 0.7) }]}>
                  Forwarded
                </Text>
              </View>
            ) : null}
            {!deleted && item.replyTo ? (
              <Pressable
                onPress={() => onJumpTo(item.replyTo!)}
                style={[
                  styles.quote,
                  {
                    backgroundColor: withAlpha(bubbleInk, 0.1),
                    borderLeftColor: withAlpha(bubbleInk, 0.55),
                  },
                ]}>
                <Text style={[styles.quoteName, { color: bubbleInk }]} numberOfLines={1}>
                  {quotedName || 'Message'}
                </Text>
                <Text
                  style={[styles.quoteText, { color: withAlpha(bubbleInk, 0.8) }]}
                  numberOfLines={2}>
                  {quotedSnippet}
                </Text>
              </Pressable>
            ) : null}
            {senderName && !deleted ? (
              <Text style={styles.senderName} numberOfLines={1}>
                {senderName}
              </Text>
            ) : null}
            {deleted ? (
              <View style={styles.tombstone}>
                <Text style={styles.tombstoneGlyph}>{item.kind === 'voice' ? '🧠' : '⌫'}</Text>
                <Text style={styles.tombstoneText}>
                  {item.kind === 'voice' ? 'Neural Drop deleted' : 'This message was deleted'}
                </Text>
              </View>
            ) : callLog ? (
              <Pressable
                onPress={() => {
                  if (selectMode) return;
                  haptic('light');
                  onCallBack(callLog.mode);
                }}
                accessibilityRole="button"
                accessibilityLabel={`${callLogTitle(callLog, mine)}. ${callLogSubtitle(
                  callLog,
                  mine
                )}. Tap to call back.`}
                style={styles.callLogRow}>
                <View style={[styles.callLogIcon, callLog.status !== 'ended' && styles.callLogIconMissed]}>
                  <CallLogIcon
                    mode={callLog.mode}
                    size={18}
                    color={callLog.status === 'ended' ? brand.mint : CALL_COLORS.danger}
                  />
                </View>
                <View style={styles.callLogCopy}>
                  <Text style={styles.callLogTitle} numberOfLines={1}>
                    {callLogTitle(callLog, mine)}
                  </Text>
                  <Text
                    style={[
                      styles.callLogSub,
                      callLog.status !== 'ended' && { color: CALL_COLORS.danger },
                    ]}>
                    {callLogSubtitle(callLog, mine)}
                    {callLog.status !== 'ended' && !mine ? ' · tap to call back' : ''}
                  </Text>
                </View>
              </Pressable>
            ) : customSticker ? (
              // Kept as a plain Image: an inner Pressable would claim the touch
              // and starve the bubble's own long-press (message actions).
              <Image
                source={{ uri: item.stickerUrl! }}
                style={styles.customStickerImage}
                resizeMode="contain"
                accessibilityLabel={item.stickerAudioUrl ? 'Sticker with sound' : 'Sticker'}
              />
            ) : item.karaoke ? (
              <KaraokeBubble message={item} mine={mine} onRetry={onRetryKaraoke} />
            ) : item.kind === 'voice' ? (
              <VoiceBubble message={item} mine={mine} onRetry={onRetryVoice} />
            ) : media ? (
              <MediaBubble message={item} mine={mine} />
            ) : animate && !sticker ? (
              <TypewriterText
                text={item.text}
                animate
                style={[styles.bubbleText, { color: bubbleInk, fontFamily: messageFont }]}
                onDone={() => onAnimated(item.id)}
              />
            ) : (
              <Text
                style={[
                  styles.bubbleText,
                  { color: bubbleInk, fontFamily: messageFont },
                  sticker && styles.stickerText,
                ]}>
                {item.text}
              </Text>
            )}
            <View style={styles.meta}>
              <View style={styles.metaClock}>
                <Text style={[styles.metaTime, { color: withAlpha(bubbleInk, 0.72) }]}>
                  {formatTime(item.createdAt)}
                </Text>
                {item.editedAt && !deleted ? (
                  <Text style={[styles.editedLabel, { color: withAlpha(bubbleInk, 0.6) }]}>
                    Edited
                  </Text>
                ) : null}
              </View>
              {mine && deleted ? (
                <Text style={[styles.tick, styles.tickDeleted]}>✓</Text>
              ) : mine ? (
                item.kind === 'text' && item.failed ? (
                  <Text style={[styles.tick, styles.tickFailed]}>not sent · tap</Text>
                ) : item.kind === 'text' && item.pending ? (
                  <Text style={[styles.tick, { color: withAlpha(bubbleInk, 0.78) }]}>···</Text>
                ) : (
                  <Ticks msg={item} ink={bubbleInk} />
                )
              ) : null}
            </View>
          </View>
            </Pressable>
          </Animated.View>
          {reactionChips.length ? (
            <View style={[styles.reactionsRow, mine ? styles.selfEnd : styles.selfStart]}>
              {reactionChips.map(({ emoji, count }) => (
                <Pressable
                  key={emoji}
                  onPress={() => onReact(item, emoji)}
                  // Chips are small; the slop makes a thumb tap land reliably.
                  hitSlop={{ top: 8, bottom: 8, left: 5, right: 5 }}
                  style={[
                    styles.reactionChip,
                    myReaction === emoji && styles.reactionChipMine,
                  ]}>
                  <Text style={styles.reactionEmoji}>{emoji}</Text>
                  {count > 1 ? <Text style={styles.reactionCount}>{count}</Text> : null}
                </Pressable>
              ))}
            </View>
          ) : null}
        </View>
        {mine && showAvatar ? (
          <View style={styles.avatarSlot} pointerEvents="none">
            <Avatar user={sender} size={28} />
          </View>
        ) : null}
      </View>
    </>
  );
});

export default function ChatRoomScreen({ route, navigation }: any) {
  const colors = useThemeColors();
  const theme = useTheme();
  const gradients = theme.gradients;
  const chat = theme.chat;
  const styles = useThemedStyles(makeStyles);
  // Notifications can open a room with no peer attached (and coroms have no
  // single peer at all), so never assume the param exists.
  const peer: User | null = route.params.peer ?? null;
  const chatId: string = route.params.chatId;
  const { user } = useSession();
  /** Fetched so the header is correct even when opened from a notification. */
  const [chatInfo, setChatInfo] = useState<{
    type: 'direct' | 'corom';
    name: string | null;
    avatarUrl: string | null;
    createdBy: string | null;
  } | null>(null);
  const [members, setMembers] = useState<User[]>([]);
  const isCorom = chatInfo?.type === 'corom';
  const chatMessages = useChatStore(state => state.messages[chatId]);
  const list = chatMessages ?? EMPTY_MESSAGES;
  /** Inverted lists want newest-first data so the newest row is at offset 0. */
  const displayMessages = useMemo(
    () => (list.length > 1 ? [...list].reverse() : list),
    [list]
  );
  /** Quote cards and reply jumps both resolve a message id from this index. */
  const messageById = useMemo(() => new Map(list.map(message => [message.id, message])), [list]);
  const loadMessages = useChatStore(state => state.loadMessages);
  const queueSend = useChatStore(state => state.queueSend);
  const flushOutbox = useChatStore(state => state.flushOutbox);
  const catchUp = useChatStore(state => state.catchUp);
  const addOptimistic = useChatStore(state => state.addOptimistic);
  const replaceOptimistic = useChatStore(state => state.replaceOptimistic);
  const removeOptimistic = useChatStore(state => state.removeOptimistic);
  const applyUpdate = useChatStore(state => state.applyUpdate);
  const removeMessage = useChatStore(state => state.removeMessage);
  const isTyping = useChatStore(state => state.typing[chatId] === true);
  const setTyping = useChatStore(state => state.setTyping);
  const [draft, setDraft] = useState('');
  /** Bubble the long-press menu is acting on. */
  const [actionTarget, setActionTarget] = useState<Message | null>(null);
  /** Message quoted by the composer, if a reply is in progress. */
  const [replyTarget, setReplyTarget] = useState<Message | null>(null);
  /** Own text message being rewritten in the composer. */
  const [editing, setEditing] = useState<Message | null>(null);
  /** Non-null while several messages are being picked for one forward. */
  const [selecting, setSelecting] = useState<Set<string> | null>(null);
  /** Rows handed to the "Forward to…" picker. */
  const [forwarding, setForwarding] = useState<Message[] | null>(null);
  /** Briefly rings a bubble after a quote jump lands on it. */
  const [highlightId, setHighlightId] = useState<string | null>(null);
  const highlightTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const inputRef = useRef<React.ComponentRef<typeof TextInput>>(null);
  /** Draft set aside while an edit borrows the composer. */
  const editDraftBefore = useRef('');
  /** Attachment sheet. */
  const [mediaSheet, setMediaSheet] = useState(false);
  const [emojiOpen, setEmojiOpen] = useState(false);
  const stickerPacks = useStickerStore(state => state.packs);
  const loadStickerPacks = useStickerStore(state => state.load);

  // The tray reads the same store as My packs; refresh it the first time the
  // panel opens instead of fetching packs for every room up front.
  useEffect(() => {
    if (emojiOpen) loadStickerPacks().catch(() => {});
  }, [emojiOpen, loadStickerPacks]);
  const [karaokeSheet, setKaraokeSheet] = useState(false);
  /** Picked file waiting in the composer. */
  const [mediaDraft, setMediaDraft] = useState<{ media: PickedMedia; viewLimit: number } | null>(
    null
  );
  const [mediaSending, setMediaSending] = useState(false);
  const [mediaProgress, setMediaProgress] = useState(0);
  /** The closing composer can deliver its tap to the bubble underneath. */
  const mediaJustSent = useRef(0);
  const typingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const markReadInFlight = useRef(false);
  const listRef = useRef<FlatList<Message>>(null);
  const stickToBottom = useRef(true);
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
  /** The reply/edit bar sits above the input, so the panel moves up with it. */
  const composerHeight = 104 + bottomInset + (replyTarget || editing ? 56 : 0);
  const composerSpace = composerHeight + (emojiOpen ? EMOJI_PANEL_HEIGHT : 0);

  /**
   * Inverted lists use offset 0 as the visual bottom. Scrolling there keeps
   * the newest row visible without touching the list while the user reads back.
   */
  const scrollToLatest = useCallback(() => {
    listRef.current?.scrollToOffset({ offset: 0, animated: false });
  }, []);

  const onContentSizeChange = useCallback(() => {
    if (stickToBottom.current) scrollToLatest();
  }, [scrollToLatest]);

  const onListScroll = useCallback((event: any) => {
    // Inverted: offset 0 is the bottom, so a small offset means "at latest".
    stickToBottom.current = event.nativeEvent.contentOffset.y < 120;
  }, []);

  const markAnimated = useCallback((id: string) => {
    setTypingIds(prev => {
      if (!prev.has(id)) return prev;
      const next = new Set(prev);
      next.delete(id);
      return next;
    });
  }, []);

  useEffect(() => {
    // Reset all per-room UI state before the cache/network snapshot arrives.
    knownIds.current = new Set(
      (useChatStore.getState().messages[chatId] ?? []).map(message => message.id)
    );
    setTypingIds(new Set());
    setSelecting(null);
    setReplyTarget(null);
    setEditing(null);
    stickToBottom.current = true;
    loadMessages(chatId).catch(() => {});
    // Anything queued for this room goes out as soon as the screen opens.
    flushOutbox().catch(() => {});
  }, [chatId, loadMessages, flushOutbox]);

  /**
   * Realtime does not replay. Coming back from the background (or from a dead
   * socket) has to ask for the rows that landed while we were away, otherwise
   * a conversation silently goes stale until it is reopened.
   */
  useEffect(() => {
    const sub = AppState.addEventListener('change', state => {
      if (state !== 'active') return;
      catchUp(chatId).catch(() => {});
      flushOutbox().catch(() => {});
    });
    return () => sub.remove();
  }, [chatId, catchUp, flushOutbox]);

  // Corom rooms need their name, photo + roster; direct rooms still want the
  // name for notification-opened screens where `peer` was not supplied.
  // Re-runs on focus so a photo changed on the invite screen shows up here
  // without reopening the room.
  useFocusEffect(
    useCallback(() => {
      let alive = true;
      api
        .chatInfo(chatId)
        .then(info => {
          if (!alive) return;
          setChatInfo(info);
          if (info?.type === 'corom') {
            api
              .coromMembers(chatId)
              .then(res => {
                if (alive) setMembers(res.members);
              })
              .catch(() => {});
          }
        })
        .catch(() => {});
      return () => {
        alive = false;
      };
    }, [chatId])
  );

  // Mark read once the data is on screen, debounced so a burst of incoming
  // messages turns into one bulk update instead of one request per bubble.
  useEffect(() => {
    const hasUnread = list.some(
      message => message.senderId !== user?.id && !message.readAt && !message.deletedAt
    );
    if (!hasUnread || !user?.id) return;

    if (markReadTimer.current) clearTimeout(markReadTimer.current);
    markReadTimer.current = setTimeout(() => {
      markReadTimer.current = null;
      if (markReadInFlight.current) return;
      markReadInFlight.current = true;
      markRead(chatId)
        .catch(() => {})
        .finally(() => {
          markReadInFlight.current = false;
        });
    }, 220);

    return () => {
      if (markReadTimer.current) {
        clearTimeout(markReadTimer.current);
        markReadTimer.current = null;
      }
    };
  }, [chatId, list, user?.id]);

  // Realtime: incoming messages for this room, typed out live. UPDATEs carry
  // tombstones ("delete for everyone"), so they land in the same store.
  useEffect(() => {
    const unsub = subscribeToChat(
      chatId,
      (message: Message) => {
        const mine = message.senderId === user?.id;
        const already = (useChatStore.getState().messages[chatId] ?? []).some(
          current => current.id === message.id
        );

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
        }
      },
      (message: Message) => {
        const existing = (useChatStore.getState().messages[chatId] ?? []).find(
          current => current.id === message.id
        );
        // Reading a peer's message only changes read_at on an incoming bubble,
        // which has no visible tick. Ignoring that event avoids a burst of
        // no-op repaints while opening a chat full of unread messages.
        if (
          existing &&
          message.senderId !== user?.id &&
          message.readAt !== existing.readAt
        ) {
          const withoutRead = mergeMessage(existing, {
            ...message,
            readAt: existing.readAt,
          });
          if (sameMessage(withoutRead, existing)) return;
        }
        applyUpdate(chatId, message);
      },
      () => {
        // The channel dropped and came back: fill the gap it could not deliver.
        catchUp(chatId).catch(() => {});
        flushOutbox().catch(() => {});
      }
    );
    return unsub;
  }, [applyUpdate, catchUp, chatId, flushOutbox, user?.id]);

  // Live typing from the peer. The store flag means *someone else's*
  // keystrokes, so echoes of our own broadcast are dropped by id.
  useEffect(() => {
    return subscribeToTyping(chatId, (typingUserId, typing) => {
      if (typingUserId === user?.id) return;
      setTyping(chatId, typing);
    });
  }, [chatId, setTyping, user?.id]);

  const onDraftChange = (text: string) => {
    setDraft(text);
    sendTyping(chatId, text.length > 0, user?.id);
    if (typingTimer.current) clearTimeout(typingTimer.current);
    typingTimer.current = setTimeout(() => sendTyping(chatId, false, user?.id), 1500);
  };

  /** Send a finished string: the composer's send button and a sticker tap. */
  const sendText = (raw: string, replyTo?: string | null) => {
    const text = raw.trim();
    if (!text || !user) return;
    haptic('medium');
    setReplyTarget(null);
    sendTyping(chatId, false, user.id);

    // The id is final before the message leaves the phone, so the outbox can
    // retry it after a tunnel without ever creating a second copy.
    const id = newId();
    const outgoing: Message = {
      id,
      chatId,
      senderId: user.id,
      text,
      createdAt: Date.now(),
      deliveredAt: null,
      readAt: null,
      kind: 'text',
      audioPath: null,
      audioDurationMs: null,
      waveform: null,
      ...NO_MEDIA,
      deletedAt: null,
      replyTo: replyTo ?? null,
    };
    knownIds.current.add(id);
    queueSend(chatId, outgoing);
    // Online: this lands now. Offline: it stays queued and drains on reconnect.
    flushOutbox().catch(() => {});
  };

  const onSend = () => {
    if (editing) {
      submitEdit();
      return;
    }
    if (!draft.trim()) return;
    const text = draft;
    setDraft('');
    sendText(text, replyTarget?.id ?? null);
  };

  /** Emoji go into the draft, so a sticker-free message can mix text and taps. */
  const insertEmoji = (emoji: string) => {
    haptic('light');
    onDraftChange(draft + emoji);
  };

  const backspaceDraft = () => {
    haptic('light');
    onDraftChange(Array.from(draft).slice(0, -1).join(''));
  };

  /** A sticker is its own message: sent on tap, panel stays open for the next. */
  const sendSticker = (sticker: string) => {
    sendText(sticker);
  };

  /** A created sticker, sent from the tray. */
  const sendCreatedSticker = async (sticker: Sticker) => {
    haptic('light');
    try {
      await api.sendStickerMessage(chatId, sticker);
      pushRecent(sticker.id).catch(() => {});
    } catch (error: any) {
      Alert.alert('Could not send sticker', error?.message ?? 'Try again.');
    }
  };

  /** "Make sticker" on a photo: hand its file to the studio. */
  const makeStickerFrom = async (message: Message) => {
    setActionTarget(null);
    try {
      const uri = message.localUri
        ? message.localUri
        : message.mediaPath
        ? await signedMediaUrl(message.mediaPath)
        : null;
      if (!uri) {
        Alert.alert('Sticker', 'This photo is no longer available.');
        return;
      }
      navigation.navigate('StickerStudio', { imageUri: uri, chatId });
    } catch {
      Alert.alert('Sticker', 'Could not open that photo.');
    }
  };

  /** Re-queue a message the outbox gave up on. */
  const retrySend = useCallback(
    (message: Message) => {
      haptic('light');
      queueSend(chatId, { ...message, pending: true, failed: false });
      flushOutbox().catch(() => {});
    },
    [chatId, queueSend, flushOutbox]
  );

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
        ...NO_MEDIA,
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
                  user: { ...c.user, ...(peer ?? {}) },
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

  /**
   * Paints the karaoke drop immediately, then swaps in the saved row. The
   * backing is never re-uploaded for catalog tracks — the URL is the payload —
   * so what travels is just the vocal take and the LRC block.
   */
  const sendKaraoke = useCallback(
    async ({
      take,
      backing,
      meta,
    }: {
      take: { path: string; durationMs: number; waveform?: number[] };
      backing: KaraokeBacking;
      meta: KaraokeMeta;
    }) => {
      if (!user) return;
      const tempId = `temp-karaoke-${Date.now()}`;
      const localBackingUrl =
        backing.source === 'catalog'
          ? backing.url
          : backing.source === 'youtube'
          ? `https://www.youtube.com/watch?v=${backing.videoId}`
          : backing.path;
      const optimistic: Message = {
        id: tempId,
        chatId,
        senderId: user.id,
        text: encodeKaraokeText(meta),
        createdAt: Date.now(),
        deliveredAt: null,
        readAt: null,
        kind: 'voice',
        audioPath: null,
        audioDurationMs: take.durationMs,
        waveform: take.waveform ?? null,
        ...NO_MEDIA,
        musicUrl: localBackingUrl,
        musicTitle: backing.title,
        musicArtist: 'artist' in backing ? backing.artist : null,
        musicArt: backing.source === 'catalog' || backing.source === 'youtube' ? backing.artUrl : null,
        karaoke: meta,
        localUri: take.path,
        pending: true,
        deletedAt: null,
      };
      addOptimistic(chatId, optimistic);

      try {
        const saved = await api.sendKaraokeMessage(chatId, take, backing, meta);
        knownIds.current.add(saved.id);
        replaceOptimistic(chatId, tempId, saved);
        useChatStore.setState(state => ({
          chats: state.chats.map(c =>
            c.id === chatId
              ? {
                  ...c,
                  user: { ...c.user, ...(peer ?? {}) },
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

  const retryKaraoke = useCallback(
    (message: Message) => {
      const meta = message.karaoke;
      if (!meta || !message.localUri || !message.musicUrl) return;
      useChatStore.setState(state => ({
        messages: {
          ...state.messages,
          [chatId]: (state.messages[chatId] ?? []).filter(m => m.id !== message.id),
        },
      }));
      const backing: KaraokeBacking = meta.videoId
        ? {
            source: 'youtube',
            videoId: meta.videoId,
            title: meta.title,
            artist: meta.artist,
            artUrl: message.musicArt || '',
            durationMs: 0,
          }
        : message.musicUrl.startsWith('file')
        ? {
            source: 'file',
            path: message.musicUrl,
            title: meta.title,
            durationMs: 0,
            mime: meta.mime || 'audio/mpeg',
          }
        : {
            source: 'catalog',
            url: message.musicUrl,
            title: meta.title,
            artist: meta.artist,
            artUrl: message.musicArt || '',
            durationMs: 0,
          };
      sendKaraoke({
        take: {
          path: message.localUri,
          durationMs: message.audioDurationMs ?? 0,
          waveform: message.waveform ?? undefined,
        },
        backing,
        meta,
      }).catch(() => {});
    },
    [chatId, sendKaraoke]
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
      if (tombstone) applyUpdate(chatId, tombstone);
    } catch (e) {
      Alert.alert('Could not delete', e instanceof ApiError ? e.message : 'Try again');
    }
  };

  const finishRecording = useCallback(
    async (cancelled: boolean) => {
      if (!recordingRef.current) return;
      recordingRef.current = false;

      const drop =
        recordingEndDecision({ cancelled, armedCancel: cancelRef.current }) === 'discard';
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

      if (recordingEndDecision({ tooShort: take.durationMs < voiceMinMs }) === 'discard') {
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

    // Permission is decided by onMicPress before this runs; never prompt from
    // inside a held gesture.
    if (!(await hasMicPermission())) return;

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

  // Microphone permission is requested at most once per install, and only when
  // the user actually tries to record. A chat open must never raise a prompt.
  const [micHint, setMicHint] = useState<string | null>(null);
  const micAskedRef = useRef(false);
  const micHintTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const showMicHint = useCallback((message: string) => {
    setMicHint(message);
    if (micHintTimer.current) clearTimeout(micHintTimer.current);
    micHintTimer.current = setTimeout(() => setMicHint(null), 5000);
  }, []);
  useEffect(() => {
    AsyncStorage.getItem(MIC_ASKED_KEY)
      .then(value => {
        micAskedRef.current = value === '1';
      })
      .catch(() => {});
    return () => {
      if (micHintTimer.current) clearTimeout(micHintTimer.current);
    };
  }, []);

  /**
   * The first mic press: explain the gesture, ask once, then record if allowed.
   * A refusal is remembered, including Android's "Don't ask again", so the
   * dialog never reappears — the hint points at Settings instead.
   */
  const onMicPress = useCallback(async () => {
    if (!supportsVoice) return;
    if (await hasMicPermission()) {
      await beginRecording();
      return;
    }
    if (micAskedRef.current) {
      showMicHint('Microphone is off — allow it for livOn in Settings to send voice notes.');
      return;
    }
    micAskedRef.current = true;
    AsyncStorage.setItem(MIC_ASKED_KEY, '1').catch(() => {});
    showMicHint('Hold to record, slide left to cancel — allow the microphone to send it.');
    const result = await requestMicPermission();
    if (result === 'granted') {
      await beginRecording();
      return;
    }
    showMicHint(
      result === 'blocked'
        ? 'Microphone is blocked — enable it for livOn in Settings.'
        : 'Voice notes need the microphone.'
    );
  }, [beginRecording, showMicHint]);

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
          onMicPress().catch(() => {});
        },
        onPanResponderMove: (_evt, gesture) => {
          const armed = gesture.dx < -cancelDragPx;
          if (armed !== cancelRef.current) {
            cancelRef.current = armed;
            setCancelArmed(armed);
            if (armed) haptic('light');
          }
        },
        // A scroll view or the sheet must not steal the gesture half-way
        // through a take: that is how recordings got cut off before.
        onPanResponderTerminationRequest: () => false,
        onPanResponderRelease: () => {
          fingerDown.current = false;
          finishRecording(false);
        },
        onPanResponderTerminate: () => {
          fingerDown.current = false;
          finishRecording(false);
        },
      }),
    [onMicPress, finishRecording, cancelDragPx]
  );


  // ------------------------------------------------------------- photos & video

  const startMediaPick = async (
    kind: MediaKind,
    viewLimit: number,
    source: MediaSource = 'library'
  ) => {
    setMediaSheet(false);
    try {
      const picked = await pickMedia(kind, source);
      if (!picked) return;
      if (picked.sizeBytes > 100 * 1024 * 1024) {
        Alert.alert('Too large', 'Photos and videos have to be under 100 MB.');
        return;
      }
      setMediaProgress(0);
      setMediaDraft({ media: picked, viewLimit });
    } catch (e: any) {
      Alert.alert('Could not pick media', e?.message ?? 'Try again.');
    }
  };

  const patchOptimisticProgress = (tempId: string, fraction: number) => {
    useChatStore.setState(state => ({
      messages: {
        ...state.messages,
        [chatId]: (state.messages[chatId] ?? []).map(m =>
          m.id === tempId ? { ...m, progress: fraction } : m
        ),
      },
    }));
  };

  const sendMediaDraft = async (payload: {
    backdrop: string;
    music: MediaMusic | null;
    viewLimit: number;
    caption: string;
  }) => {
    const picked = mediaDraft?.media;
    if (!picked || !user) return;
    const tempId = `temp-media-${Date.now()}`;
    const optimistic: Message = {
      id: tempId,
      chatId,
      senderId: user.id,
      text: payload.caption.trim(),
      createdAt: Date.now(),
      deliveredAt: null,
      readAt: null,
      kind: picked.kind,
      audioPath: null,
      audioDurationMs: null,
      waveform: null,
      mediaPath: null,
      mediaKind: picked.kind,
      mediaThumbPath: null,
      mediaWidth: picked.width || null,
      mediaHeight: picked.height || null,
      mediaDurationMs: picked.durationMs || null,
      backdrop: payload.backdrop,
      musicPath: payload.music?.source === 'file' ? payload.music.path : null,
      musicUrl: payload.music?.source === 'catalog' ? payload.music.url : null,
      musicTitle: payload.music?.title ?? null,
      musicArtist: payload.music?.source === 'catalog' ? payload.music.artist : null,
      musicArt: payload.music?.source === 'catalog' ? payload.music.artUrl : null,
      viewLimit: payload.viewLimit,
      viewCount: 0,
      consumedAt: null,
      localUri: picked.uri,
      localThumbUri: picked.thumbUri,
      pending: true,
      progress: 0,
      deletedAt: null,
    };

    addOptimistic(chatId, optimistic);
    setMediaSending(true);
    setMediaProgress(0);

    let bubbleId = tempId;
    let previewClosed = false;
    let tick = { pct: -1, at: 0 };

    const report = (fraction: number) => {
      const pct = Math.max(0, Math.min(100, Math.round(fraction * 100)));
      const now = Date.now();
      if (pct === tick.pct && now - tick.at < 160) return;
      tick = { pct, at: now };
      patchOptimisticProgress(bubbleId, fraction);
      // Once the preview is live, the bubble owns the bar. Don't touch the
      // composer, so a second drop can't inherit this upload's progress.
      if (!previewClosed) setMediaProgress(fraction);
    };

    const patchMessage = (id: string, patch: Partial<Message>) => {
      useChatStore.setState(state => ({
        messages: {
          ...state.messages,
          [chatId]: (state.messages[chatId] ?? []).map(m =>
            m.id === id ? { ...m, ...patch } : m
          ),
        },
      }));
    };

    try {
      const saved = await api.sendMedia(
        chatId,
        {
          media: picked,
          backdrop: payload.backdrop,
          music: payload.music,
          viewLimit: payload.viewLimit,
          caption: payload.caption,
        },
        report,
        early => {
          // The poster (or photo) is already in Storage. Swap the local bubble
          // for the real row now and let the big file finish behind it.
          previewClosed = true;
          bubbleId = early.id;
          replaceOptimistic(chatId, tempId, {
            ...early,
            localUri: picked.uri,
            localThumbUri: picked.thumbUri,
            pending: false,
            uploading: true,
            progress: 0,
          });
          mediaJustSent.current = Date.now();
          setMediaDraft(null);
          setMediaSending(false);
        }
      );

      const withLocal = {
        ...saved,
        localUri: picked.uri,
        localThumbUri: picked.thumbUri,
        pending: false,
        uploading: false,
        failed: false,
      };
      if (previewClosed) applyUpdate(chatId, withLocal);
      else replaceOptimistic(chatId, tempId, withLocal);
      mediaJustSent.current = Date.now();
      setMediaDraft(null);
    } catch (e: any) {
      if (previewClosed) {
        patchMessage(bubbleId, { uploading: false, pending: false, failed: true });
        Alert.alert(
          'Preview sent',
          'The full-quality file could not finish uploading. The preview is still in the chat — try sending it again if you need the full version.'
        );
      } else {
        // Leave the composer open so Send can simply be pressed again.
        removeOptimistic(chatId, tempId);
        Alert.alert('Could not send', e?.message ?? 'Check your connection and try again.');
      }
    } finally {
      // Once the preview row exists the composer is already closed; leave its
      // state alone so a second drop can't have its send button disabled.
      if (!previewClosed) {
        setMediaSending(false);
        setMediaProgress(0);
      }
    }
  };

  const openMessageMedia = useCallback(
    async (item: Message) => {
      if (Date.now() - mediaJustSent.current < 900) return;
      if (!supportsMedia) {
        Alert.alert('Not available', 'Photo and video messages need the Android app.');
        return;
      }
      if (item.consumedAt) return;
      if (!item.mediaPath) {
        Alert.alert(
          'Still uploading',
          'The preview is ready, but the full-quality file is still on its way. Try opening it again in a moment.'
        );
        return;
      }
      const limited = item.viewLimit > 0;
      const isMine = item.senderId === user?.id;

      try {
        const mediaUrl = await signedMediaUrl(item.mediaPath);
        if (!mediaUrl) throw new Error('This media is no longer available.');
        const thumbUrl = await signedMediaUrl(item.mediaThumbPath);
        const musicUrl = item.musicUrl ?? (await signedMediaUrl(item.musicPath));
        await openViewer({
          mediaUrl,
          thumbUrl,
          isVideo: item.kind === 'video',
          backdrop: item.backdrop,
          musicUrl,
          musicTitle: item.musicTitle,
          caption: item.text,
          // View-once media stays view-once: no save button for the recipient.
          allowSave: !(limited && !isMine),
        });
        if (limited && !isMine) {
          const updated = await api.consumeMediaView(item);
          if (updated) applyUpdate(chatId, updated);
        }
      } catch (e: any) {
        Alert.alert('Could not open', e?.message ?? 'Try again.');
      }
    },
    [applyUpdate, chatId, user?.id]
  );

  const openActions = useCallback((item: Message) => {
    haptic('medium');
    setActionTarget(item);
  }, []);

  const memberNames = useMemo(
    () =>
      new Map(
        members.map(m => [
          m.id,
          m.name?.trim() || m.phone || m.email || 'Member',
        ])
      ),
    [members]
  );

  /** Display name for whoever sent a message, in this room. */
  const nameFor = useCallback(
    (senderId: string) =>
      senderId === user?.id
        ? 'You'
        : isCorom
        ? memberNames.get(senderId) || 'Member'
        : peer?.name?.trim() || peer?.email || peer?.phone || 'Chat',
    [isCorom, memberNames, peer, user?.id]
  );

  // ------------------------------------------------- reply / edit / react / select

  const cancelReply = () => setReplyTarget(null);

  const startReply = useCallback((message: Message) => {
    setActionTarget(null);
    setEditing(null);
    setReplyTarget(message);
    Keyboard.dismiss();
    setTimeout(() => inputRef.current?.focus(), 80);
  }, []);

  const cancelEdit = () => {
    setEditing(null);
    setDraft(editDraftBefore.current);
  };

  const startEdit = useCallback(
    (message: Message) => {
      setActionTarget(null);
      setReplyTarget(null);
      editDraftBefore.current = draft;
      setEditing(message);
      setDraft(message.text);
      setTimeout(() => inputRef.current?.focus(), 80);
    },
    [draft]
  );

  /** Sends the rewrite; `edited_at` is what makes both phones label it edited. */
  const submitEdit = async () => {
    const target = editing;
    if (!target) return;
    const text = draft.trim();
    if (!text) return;
    if (text === target.text) {
      cancelEdit();
      return;
    }
    haptic('light');
    setEditing(null);
    setDraft('');
    try {
      const saved = await api.editMessage(target.id, text);
      if (saved) applyUpdate(chatId, saved);
    } catch (e) {
      // Put the rewrite back in the composer so nothing typed is lost.
      setEditing(target);
      setDraft(text);
      Alert.alert('Could not edit', e instanceof ApiError ? e.message : 'Try again.');
    }
  };

  /** The emoji this account already picked for a message, if any. */
  const myReactionOf = (message: Message): string | null => {
    if (!user?.id || !message.reactions) return null;
    for (const [emoji, ids] of Object.entries(message.reactions)) {
      if (ids.split(',').includes(user.id)) return emoji;
    }
    return null;
  };

  /**
   * One emoji per person, WhatsApp style: the database function moves our id
   * to the tapped emoji, or takes it away when it is already there.
   */
  const reactTo = useCallback(
    async (message: Message, emoji: string) => {
      setActionTarget(null);
      haptic('light');
      try {
        const reactions = await api.toggleReaction(message.id, emoji);
        const current =
          (useChatStore.getState().messages[chatId] ?? []).find(m => m.id === message.id) ??
          message;
        applyUpdate(chatId, { ...current, reactions });
      } catch (e) {
        Alert.alert('Could not react', e instanceof ApiError ? e.message : 'Try again.');
      }
    },
    [applyUpdate, chatId]
  );

  const exitSelection = () => setSelecting(null);

  const startSelection = useCallback((message: Message) => {
    setActionTarget(null);
    haptic('light');
    setSelecting(new Set([message.id]));
  }, []);

  const toggleSelection = useCallback((message: Message) => {
    haptic('light');
    setSelecting(current => {
      if (!current) return current;
      const next = new Set(current);
      if (next.has(message.id)) next.delete(message.id);
      else next.add(message.id);
      return next;
    });
  }, []);

  const openForward = (messages: Message[]) => {
    if (messages.length === 0) return;
    setActionTarget(null);
    setForwarding(messages);
  };

  /** One copy per message per chat; the server clones the files too. */
  const forwardTo = async (chatIds: string[]) => {
    for (const message of forwarding ?? []) {
      await api.forwardMessage(message, chatIds);
    }
    setSelecting(null);
    // The target rooms each gained a last message.
    useChatStore.getState().loadChats().catch(() => {});
  };

  /**
   * Scrolls a quoted message back into view, pulling older pages while the
   * original is still below what the room has loaded.
   */
  const jumpToMessage = useCallback(
    async (messageId: string) => {
      const stateList = () => useChatStore.getState().messages[chatId] ?? [];
      let position = stateList().findIndex(message => message.id === messageId);
      for (let page = 0; page < 8 && position < 0; page += 1) {
        const before = stateList().length;
        await loadMessages(chatId, true).catch(() => {});
        position = stateList().findIndex(message => message.id === messageId);
        if (position >= 0 || stateList().length === before) break;
      }
      if (position < 0) {
        Alert.alert('Original message', 'That message is no longer available.');
        return;
      }
      stickToBottom.current = false;
      // The list is inverted, so the visual index counts back from the newest.
      const index = stateList().length - 1 - position;
      try {
        listRef.current?.scrollToIndex({ index, animated: true, viewPosition: 0.5 });
      } catch {
        listRef.current?.scrollToOffset({ offset: Math.max(0, index * 64), animated: true });
      }
      setHighlightId(messageId);
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
      highlightTimer.current = setTimeout(() => setHighlightId(null), 1600);
    },
    [chatId, loadMessages]
  );

  useEffect(
    () => () => {
      if (highlightTimer.current) clearTimeout(highlightTimer.current);
    },
    []
  );

  /** Everyone else in the Corom — the people a Corom call rings. */
  const callMembers = useMemo(
    () =>
      members
        .filter(m => m.id !== user?.id)
        .map(m => ({
          id: m.id,
          name: m.name?.trim() || m.phone || m.email || 'Member',
        })),
    [members, user?.id]
  );

  const renderMessage = useCallback(
    ({ item, index }: { item: Message; index: number }) => {
      const mine = item.senderId === user?.id;
      // Data is newest-first, so the visually older row is at index + 1.
      const older = displayMessages[index + 1];
      const quoted = item.replyTo ? messageById.get(item.replyTo) ?? null : null;
      return (
        <MessageRow
          item={item}
          previous={older}
          mine={mine}
          sender={isCorom ? null : mine ? user : peer}
          showAvatar={!isCorom && (!older || older.senderId !== item.senderId)}
          animate={!mine && typingIds.has(item.id)}
          senderName={
            isCorom && !mine ? memberNames.get(item.senderId) || 'Member' : null
          }
          quoted={quoted}
          quotedName={quoted ? nameFor(quoted.senderId) : ''}
          myReaction={myReactionOf(item)}
          selectMode={!!selecting}
          selected={!!selecting?.has(item.id)}
          highlighted={highlightId === item.id}
          onMediaPress={openMessageMedia}
          onLongPress={openActions}
          onAnimated={markAnimated}
          onRetryVoice={retryVoice}
          onRetryKaraoke={retryKaraoke}
          onRetrySend={retrySend}
          onReact={reactTo}
          onJumpTo={jumpToMessage}
          onSwipeReply={startReply}
          onToggleSelect={toggleSelection}
          onCallBack={mode => {
            if (callPeer?.id) {
              startCall(
                { id: callPeer.id, name: title, photo: callPeer.photoUrl ?? null },
                chatId,
                mode
              );
            }
          }}
        />
      );
    },
    [
      displayMessages,
      highlightId,
      isCorom,
      jumpToMessage,
      markAnimated,
      memberNames,
      messageById,
      nameFor,
      openActions,
      openMessageMedia,
      reactTo,
      retryVoice,
      retryKaraoke,
      retrySend,
      peer,
      selecting,
      startReply,
      toggleSelection,
      typingIds,
      user,
    ]
  );

  const directPeer = useMemo(
    () => (!isCorom ? members.find(member => member.id !== user?.id) ?? null : null),
    [isCorom, members, user?.id]
  );
  const title = isCorom
    ? chatInfo?.name?.trim() || route.params.coromName || 'Corom'
    : peer?.name?.trim() ||
      peer?.email ||
      peer?.phone ||
      directPeer?.name?.trim() ||
      'Chat';

  /**
   * Who a 1:1 call dials. The route param can be missing (a notification, a
   * search result), so fall back to the chat's other member — the header call
   * button must never quietly disappear.
   */
  const callPeer = useMemo(() => {
    if (peer?.id) return peer;
    if (!directPeer) return null;
    return { ...directPeer, name: directPeer.name?.trim() || title } as User;
  }, [peer, directPeer, title]);

  const memberCount = members.length;

  /** One-line quote shown in the composer while replying. */
  const replySnippet = replyTarget
    ? replyTarget.deletedAt
      ? 'This message was deleted'
      : replyTarget.kind === 'voice'
      ? replyTarget.karaoke
        ? '🎤 Karaoke'
        : 'Neural Drop'
      : replyTarget.kind === 'image' || replyTarget.kind === 'video'
      ? mediaLabel(replyTarget)
      : replyTarget.text
    : '';

  /** Only a live, visible row can be reacted to, quoted, forwarded or selected. */
  const actionReady =
    !!actionTarget && !actionTarget.deletedAt && !actionTarget.pending && !actionTarget.failed;
  /** Editing is limited to our own plain-text messages. */
  const canEditTarget =
    actionReady && actionTarget!.senderId === user?.id && actionTarget!.kind === 'text';

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      {chat.wallpaper === 'gradient' ? (
        <LinearGradient
          colors={[
            colors.chatBackground,
            mix(colors.chatBackground, colors.outgoing, 0.55),
            colors.chatBackground,
          ]}
          start={{ x: 0, y: 0 }}
          end={{ x: 1, y: 1 }}
          style={StyleSheet.absoluteFill}
          pointerEvents="none"
        />
      ) : null}
      {chat.wallpaper === 'photo' && chat.wallpaperImage ? (
        // The user's own picture, washed so bubbles, timestamps and day
        // dividers stay readable. Liv AI reads the photo and picks the wash
        // strength and colour; the neutral default is half a theme wash.
        <View style={StyleSheet.absoluteFill} pointerEvents="none">
          <ImageBackground
            source={{ uri: chat.wallpaperImage }}
            resizeMode="cover"
            style={StyleSheet.absoluteFill}
          />
          <View
            style={[
              StyleSheet.absoluteFill,
              {
                // Liv AI may pick a tint for the photo; otherwise the role's
                // own wash (white in light, navy in dark) is used.
                backgroundColor: chat.wallpaperTint ?? colors.wallpaperScrimColor,
                opacity: chat.wallpaperScrim,
              },
            ]}
          />
        </View>
      ) : null}
      <ChatEffect effect={chat.effect} colors={colors} />
      <LinearGradient
        colors={gradients.chatHeader}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.backPill}
          accessibilityLabel="Back">
          <Text style={styles.backGlyph}>‹</Text>
        </TouchableOpacity>
        <TouchableOpacity
          style={styles.headerBody}
          onPress={() => {
            haptic('light');
            if (isCorom) {
              navigation.navigate('CoromInvite', {
                chatId,
                name: title,
                isCreator: chatInfo?.createdBy === user?.id,
              });
            } else if (peer) {
              navigation.navigate('ContactProfile', { user: peer });
            }
          }}>
          {isCorom ? (
            <CoromAvatar name={title} size={42} uri={chatInfo?.avatarUrl} />
          ) : (
            <Avatar user={peer} size={42} />
          )}
          <View style={styles.headerText}>
            <Text style={styles.headerTitle} numberOfLines={1}>
              {title}
            </Text>
            {isTyping ? (
              <Text style={styles.headerSubTyping}>typing…</Text>
            ) : isCorom ? (
              <Text style={styles.headerSub} numberOfLines={1}>
                {memberCount > 0
                  ? `${memberCount} member${memberCount === 1 ? '' : 's'}`
                  : 'private corom'}
              </Text>
            ) : peer?.about ? (
              <Text style={styles.headerSub} numberOfLines={1}>
                {peer.about}
              </Text>
            ) : null}
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          onPress={() => {
            haptic('medium');
            navigation.navigate('Donkey', { chatId, chatName: title });
          }}
          style={styles.gameButton}
          accessibilityLabel="Play Donkey"
          activeOpacity={0.7}>
          <Text style={styles.gameGlyph}>♣</Text>
        </TouchableOpacity>
        {(isCorom && callMembers.length > 0) || (!isCorom && callPeer?.id) ? (
          <CallMenuButton
            disabled={callMembers.length === 0 && !callPeer?.id}
            onVoice={() => {
              haptic('medium');
              if (isCorom && callMembers.length > 0) {
                startCoromCall(chatId, title, callMembers);
              } else if (callPeer?.id) {
                startCall(
                  { id: callPeer.id, name: title, photo: callPeer.photoUrl ?? null },
                  chatId,
                  'voice'
                );
              }
            }}
            onVideo={() => {
              haptic('medium');
              if (isCorom && callMembers.length > 0) {
                // A group call starts on audio; members can request video once
                // the mesh is up.
                startCoromCall(chatId, title, callMembers);
              } else if (callPeer?.id) {
                startCall(
                  { id: callPeer.id, name: title, photo: callPeer.photoUrl ?? null },
                  chatId,
                  'video'
                );
              }
            }}
          />
        ) : null}
      </LinearGradient>

      {/* Multi-select bar: pick messages, then forward them in one go. */}
      {selecting ? (
        <View style={styles.selectBar}>
          <Pressable onPress={exitSelection} hitSlop={10} style={styles.selectClose}>
            <Text style={styles.selectCloseGlyph}>×</Text>
          </Pressable>
          <Text style={styles.selectTitle}>
            {selecting.size === 0 ? 'Select messages' : `${selecting.size} selected`}
          </Text>
          <Pressable
            onPress={() =>
              openForward(
                [...selecting]
                  .map(id => messageById.get(id))
                  .filter((message): message is Message => !!message)
              )
            }
            disabled={selecting.size === 0}
            style={[styles.selectAction, selecting.size === 0 && styles.selectActionOff]}>
            <Text style={styles.selectActionText}>FORWARD</Text>
          </Pressable>
        </View>
      ) : null}

      <KeyboardAvoidingView
        style={styles.flex}
        behavior={Platform.OS === 'ios' ? 'padding' : 'height'}
        keyboardVerticalOffset={Platform.OS === 'ios' ? 0 : 0}>
        <FlatList
          ref={listRef}
          style={styles.flex}
          data={displayMessages}
          inverted
          keyExtractor={m => m.id}
          renderItem={renderMessage}
          contentContainerStyle={styles.listContent}
          keyboardDismissMode="on-drag"
          // In an inverted list the header is the visual bottom, so this is the
          // spacer above the floating composer.
          ListHeaderComponent={<View style={{ height: composerSpace }} />}
          onContentSizeChange={onContentSizeChange}
          onScroll={onListScroll}
          scrollEventThrottle={16}
          // Rows below the fold have no measured height yet; approximate so a
          // quote jump still lands close, then the next frame corrects it.
          onScrollToIndexFailed={info =>
            listRef.current?.scrollToOffset({
              offset: Math.max(0, info.averageItemLength * info.index),
              animated: true,
            })
          }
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
        <EmojiPanel
          visible={emojiOpen}
          composerHeight={composerHeight}
          onEmoji={insertEmoji}
          onBackspace={backspaceDraft}
          onSticker={sendSticker}
          onClose={() => setEmojiOpen(false)}
          packs={stickerPacks}
          onCustomSticker={sendCreatedSticker}
          onCreateSticker={() => {
            setEmojiOpen(false);
            navigation.navigate('StickerStudio', { chatId });
          }}
          onOpenPacks={() => {
            setEmojiOpen(false);
            navigation.navigate('StickerPacks');
          }}
        />
        {micHint ? (
          <View style={styles.micHint} pointerEvents="none">
            <Text style={styles.micHintText}>{micHint}</Text>
          </View>
        ) : null}
        <LinearGradient
          colors={gradients.chatBar}
          locations={[0, 0.55, 1]}
          start={{ x: 0, y: 0 }}
          end={{ x: 0, y: 1 }}
          style={[styles.composer, { paddingBottom: 12 + Math.max(bottomInset, 16) }]}
          pointerEvents="box-none">
          {editing || replyTarget ? (
            <View style={styles.quoteBar}>
              <View style={styles.quoteBarAccent} />
              <View style={styles.quoteBarBody}>
                <Text style={styles.quoteBarLabel} numberOfLines={1}>
                  {editing
                    ? 'EDITING'
                    : `REPLYING TO ${nameFor(replyTarget?.senderId ?? '').toUpperCase()}`}
                </Text>
                <Text style={styles.quoteBarText} numberOfLines={1}>
                  {editing ? editing.text : replySnippet}
                </Text>
              </View>
              <Pressable
                onPress={editing ? cancelEdit : cancelReply}
                hitSlop={10}
                style={styles.quoteBarClose}>
                <Text style={styles.quoteBarCloseGlyph}>×</Text>
              </Pressable>
            </View>
          ) : null}
          <View style={styles.composerRow}>
          {supportsMedia && !recording && (
            <TouchableOpacity
              style={styles.attach}
              onPress={() => {
                haptic('light');
                Keyboard.dismiss();
                setMediaSheet(true);
              }}
              accessibilityLabel="Add attachment"
              activeOpacity={0.8}>
              <Text style={styles.attachGlyph}>+</Text>
            </TouchableOpacity>
          )}
          <View style={styles.inputWrap}>
            <TextInput
              ref={inputRef}
              style={styles.input}
              value={draft}
              onChangeText={onDraftChange}
              onFocus={() => {
                stickToBottom.current = true;
                // Typing takes over the bottom of the screen from the panel.
                setEmojiOpen(false);
                setTimeout(scrollToLatest, 300);
              }}
              placeholder={recording ? 'Recording voice note...' : 'Type here..'}
              placeholderTextColor={colors.subtext}
              editable={!recording}
              multiline
            />
            {!recording ? (
              <TouchableOpacity
                style={styles.inputIcon}
                onPress={() => {
                  haptic('light');
                  Keyboard.dismiss();
                  setEmojiOpen(open => !open);
                }}
                accessibilityLabel="Stickers and emoji"
                accessibilityState={{ expanded: emojiOpen }}
                activeOpacity={0.7}>
                <View style={styles.smiley}>
                  <View style={styles.smileyEyes}>
                    <View style={styles.smileyEye} />
                    <View style={styles.smileyEye} />
                  </View>
                  <View style={styles.smileyMouth} />
                </View>
              </TouchableOpacity>
            ) : null}
          </View>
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
                  <Text style={styles.sendGlyph}>{editing ? '✓' : '↑'}</Text>
                </LinearGradient>
              </Animated.View>
            </TouchableOpacity>
          ) : (
            /* One circular mic, the same 44 dp the "+" on the left uses, so the
               two ends of the bar balance. Hold to record, slide left to cancel
               (the original gesture). The pan responder owns the press, so it
               must wrap a View, not a TouchableOpacity — onPress would fire on
               release as well. */
            <View
              style={[styles.micBtn, cancelArmed && styles.micArmed]}
              {...(supportsVoice ? micGesture.panHandlers : {})}
              accessible
              accessibilityRole="button"
              accessibilityLabel="Hold to record a voice note, slide left to cancel"
              accessibilityActions={[
                { name: 'activate', label: recording ? 'Send voice note' : 'Start recording' },
              ]}
              onAccessibilityAction={event => {
                if (event.nativeEvent.actionName !== 'activate') return;
                if (recording) void finishRecording(false);
                else void onMicPress();
              }}>
              {supportsVoice ? (
                <MicIcon color={cancelArmed ? colors.onError : colors.onPrimary} />
              ) : (
                <Text style={[styles.micGlyph, cancelArmed && styles.micGlyphArmed]}>◈</Text>
              )}
            </View>
          )}
          </View>
        </LinearGradient>
      </KeyboardAvoidingView>

      <MediaSheet
        visible={mediaSheet}
        onClose={() => setMediaSheet(false)}
        onPick={startMediaPick}
        onKaraoke={
          supportsMedia && supportsVoice
            ? () => {
                Keyboard.dismiss();
                setKaraokeSheet(true);
              }
            : undefined
        }
      />
      {supportsMedia && supportsVoice ? (
        <KaraokeScreen
          visible={karaokeSheet}
          onClose={() => setKaraokeSheet(false)}
          onSend={sendKaraoke}
        />
      ) : null}
      <MediaComposer
        visible={!!mediaDraft}
        media={mediaDraft?.media ?? null}
        initialViewLimit={mediaDraft?.viewLimit ?? 0}
        sending={mediaSending}
        progress={mediaProgress}
        onCancel={() => {
          if (mediaSending) return;
          setMediaDraft(null);
        }}
        onSend={sendMediaDraft}
      />

      <MessageActions
        visible={!!actionTarget}
        preview={
          actionTarget
            ? actionTarget.deletedAt
              ? actionTarget.kind === 'voice'
                ? 'Neural Drop deleted'
                : 'This message was deleted'
              : actionTarget.kind === 'voice'
              ? `${
                  actionTarget.karaoke ? 'Karaoke' : 'Neural Drop'
                } · ${formatDuration(actionTarget.audioDurationMs ?? 0)}`
              : actionTarget.kind === 'sticker'
              ? 'Sticker'
              : actionTarget.kind === 'call'
              ? 'Call log'
              : actionTarget.kind === 'image' || actionTarget.kind === 'video'
              ? `${mediaLabel(actionTarget)}${actionTarget.musicTitle ? ` · ♪ ${actionTarget.musicTitle}` : ''}`
              : actionTarget.text
            : ''
        }
        kind={actionTarget?.kind ?? 'text'}
        onMakeSticker={
          actionTarget && actionTarget.kind === 'image'
            ? () => makeStickerFrom(actionTarget)
            : undefined
        }
        karaoke={!!actionTarget?.karaoke}
        mine={actionTarget?.senderId === user?.id}
        deleted={!!actionTarget?.deletedAt}
        canForward={!!actionTarget && !actionTarget.pending && !actionTarget.failed}
        onClose={closeActions}
        onReact={actionReady ? emoji => reactTo(actionTarget!, emoji) : undefined}
        myReaction={actionTarget ? myReactionOf(actionTarget) : null}
        onRemoveReaction={
          actionReady
            ? () => {
                const current = actionTarget ? myReactionOf(actionTarget) : null;
                if (actionTarget && current) reactTo(actionTarget, current);
              }
            : undefined
        }
        onReply={actionReady ? () => startReply(actionTarget!) : undefined}
        onEdit={canEditTarget ? () => startEdit(actionTarget!) : undefined}
        onSelect={actionReady ? () => startSelection(actionTarget!) : undefined}
        onDeleteForMe={deleteForMe}
        onDeleteForEveryone={deleteForEveryone}
        onForward={() => {
          if (actionTarget) openForward([actionTarget]);
        }}
      />
      <ForwardSheet
        visible={!!forwarding}
        messages={forwarding ?? EMPTY_FORWARDS}
        onClose={() => setForwarding(null)}
        onForward={forwardTo}
      />
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.chatBackground },
    flex: { flex: 1 },
    // Solid bar over the cool chat page; the gradient above it is only there so
    // a photo wallpaper fades out instead of stopping at a hard edge.
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 10,
      borderBottomWidth: 1,
      borderBottomColor: colors.outline,
      backgroundColor: colors.chatBar,
    },
    // Reference: light 40 dp chips in the bar, not chunky buttons.
    backPill: {
      width: 40,
      height: 40,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.chatBar,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 12,
    },
    backGlyph: { color: colors.onSurface, fontSize: 24, lineHeight: 28, marginTop: -2 },
    headerBody: { flex: 1, flexDirection: 'row', alignItems: 'center', marginLeft: 10 },
    headerText: { marginLeft: 10, flex: 1 },
    headerTitle: { color: colors.onSurface, fontSize: 16, fontWeight: '600', letterSpacing: 0.1 },
    headerSub: { color: colors.onSurfaceMuted, fontSize: 12, marginTop: 1 },
    headerSubTyping: { color: colors.warning, fontSize: 12, marginTop: 1, fontStyle: 'italic' },
    gameButton: {
      width: 36,
      height: 36,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.outline,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 8,
    },
    gameGlyph: { color: colors.onSurfaceMuted, fontSize: 15 },
    callPill: {
      flexDirection: 'row',
      alignItems: 'center',
      height: 36,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.outline,
      paddingHorizontal: 2,
      marginRight: 14,
    },
    // Emoji ink: the glyph carries its own colour, so this only sets scale. The
    // handset emoji (📞) is black and disappears on the navy bar; the classic
    // red telephone (☎️) reads on both the white and the slate bar.
    callGlyph: { fontSize: 17, paddingHorizontal: 6 },
    callDivider: { width: 1, height: 16, backgroundColor: colors.outline },
    listContent: {
      flexGrow: 1,
      paddingVertical: 10,
      paddingHorizontal: 8,
    },
    bubbleRow: { flexDirection: 'row', marginVertical: 2, alignItems: 'flex-end' },
    avatarSlot: { marginHorizontal: 6, marginBottom: 2 },
    rowLeft: { justifyContent: 'flex-start' },
    rowRight: { justifyContent: 'flex-end' },
    bubblePress: { maxWidth: '100%' },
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
      borderColor: colors.border,
      borderTopRightRadius: 6,
    },
    bubbleTheirs: {
      borderColor: colors.borderGlow,
      borderTopLeftRadius: 6,
    },
    // Ink is applied per bubble (sent vs received) in the renderer.
    bubbleText: { fontSize: 16, lineHeight: 22, letterSpacing: 0.2 },
    // Stickers: the emoji is the message, so it fills the space a bubble would.
    bubbleSticker: {
      backgroundColor: 'transparent',
      borderWidth: 0,
      paddingHorizontal: 2,
      paddingTop: 2,
      paddingBottom: 0,
    },
    bubbleCustomSticker: {
      backgroundColor: 'transparent',
      borderWidth: 0,
      paddingHorizontal: 0,
      paddingTop: 0,
      paddingBottom: 0,
    },
    callLogRow: { flexDirection: 'row', alignItems: 'center', gap: 10, minWidth: 168 },
    callLogIcon: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(91, 192, 190, 0.16)',
    },
    callLogIconMissed: { backgroundColor: 'rgba(255, 90, 114, 0.16)' },
    callLogCopy: { flex: 1 },
    callLogTitle: { fontSize: 14, fontWeight: '700' },
    callLogSub: { fontSize: 11.5, marginTop: 1, opacity: 0.75 },
    customStickerImage: { width: 148, height: 148 },
    stickerText: { fontSize: 46, lineHeight: 54, letterSpacing: 0 },
    senderName: {
      color: colors.accent,
      fontSize: 11.5,
      fontWeight: '800',
      letterSpacing: 0.4,
      marginBottom: 4,
      opacity: 0.9,
    },
    bubbleMedia: {
      paddingHorizontal: 6,
      paddingTop: 6,
      paddingBottom: 4,
    },
    bubbleVoice: {
      paddingHorizontal: 8,
      paddingTop: 6,
      paddingBottom: 4,
      borderColor: colors.borderGlow,
    },
    bubbleTombstone: {
      borderColor: withAlpha(colors.outline, 0.8),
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
    // Reference: time bottom-left inside the bubble, receipt bottom-right.
    meta: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      alignSelf: 'stretch',
      marginTop: 4,
    },
    // Colour is the bubble ink at 72%, applied in the renderer.
    metaTime: { fontSize: 10.5 },
    micHint: {
      marginHorizontal: 16,
      marginBottom: 8,
      paddingVertical: 8,
      paddingHorizontal: 12,
      borderRadius: 12,
      backgroundColor: colors.panelAlt,
      borderWidth: 1,
      borderColor: colors.border,
    },
    micHintText: { ...TYPOGRAPHY.caption, color: colors.text },
    tick: { fontSize: 11 },
    tickRead: { color: colors.tick },
    tickFailed: { color: colors.errorText, opacity: 0.95 },
    tickDeleted: { color: colors.onSurfaceMuted, opacity: 0.7 },
    dividerWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      marginVertical: 14,
      paddingHorizontal: 8,
    },
    dividerChip: {
      paddingHorizontal: 12,
      paddingVertical: 5,
      borderRadius: 12,
      // Reference: a small white/navy chip, lighter than the bubbles.
      backgroundColor: withAlpha(colors.chatBar, 0.9),
      borderWidth: 1,
      borderColor: withAlpha(colors.outline, 0.7),
    },
    dividerText: { color: colors.onSurfaceMuted, fontSize: 11.5, fontWeight: '700' },
    composer: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      paddingHorizontal: 12,
      paddingTop: 12,
    },
    inputWrap: {
      flex: 1,
      flexDirection: 'row',
      alignItems: 'flex-end',
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.outline,
      borderRadius: 22,
      paddingLeft: 14,
      paddingRight: 4,
    },
    input: {
      flex: 1,
      paddingTop: 10,
      paddingBottom: 10,
      maxHeight: 120,
      fontSize: 15.5,
      color: colors.text,
    },
    inputIcon: { width: 36, height: 42, alignItems: 'center', justifyContent: 'center' },
    inputIconGlyph: { fontSize: 18, color: colors.subtext },
    smiley: {
      width: 20,
      height: 20,
      borderRadius: 10,
      borderWidth: 1.5,
      borderColor: colors.subtext,
      alignItems: 'center',
    },
    smileyEyes: { flexDirection: 'row', marginTop: 4 },
    smileyEye: {
      width: 2,
      height: 2,
      borderRadius: 1,
      backgroundColor: colors.subtext,
      marginHorizontal: 2,
    },
    smileyMouth: {
      width: 8,
      height: 4,
      marginTop: 2,
      borderBottomWidth: 1.5,
      borderColor: colors.subtext,
      borderBottomLeftRadius: 4,
      borderBottomRightRadius: 4,
    },
    sendWrap: { marginLeft: 8, borderRadius: 23, ...glow(colors.primary, 12, 0.4) },
    sendWrapHot: { ...glow(colors.primary, 18, 0.7) },
    send: {
      width: 46,
      height: 46,
      borderRadius: 23,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendGlyph: { color: colors.onPrimary, fontSize: 22, fontWeight: '800', marginTop: -2 },

    attach: {
      width: 44,
      height: 44,
      borderRadius: 22,
      marginRight: 8,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.primary,
    },
    attachGlyph: { color: colors.onPrimary, fontSize: 26, fontWeight: '300', marginTop: -3 },
    // The mic is the mirror of `attach`: same 44 dp circle, same teal fill,
    // same navy glyph, so the two ends of the composer read as a pair.
    micBtn: {
      width: 44,
      height: 44,
      borderRadius: 22,
      marginLeft: 8,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.primary,
    },
    micArmed: { backgroundColor: colors.error },
    micGlyph: { color: colors.onPrimary, fontSize: 16 },
    micGlyphArmed: { color: colors.onError },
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
      color: colors.onPrimary,
      fontSize: 48,
      lineHeight: 52,
      fontWeight: '900',
      letterSpacing: -6,
      includeFontPadding: false,
    },
    chevronMid: { opacity: 0.72 },
    chevronTrail: { opacity: 0.45 },

    // Swipe-to-reply carrier and the column that also holds the quote card
    // and the reaction chips.
    bubbleSwipe: { maxWidth: '100%' },
    bubbleColumn: { flexShrink: 1, maxWidth: '80%' },
    columnRight: { alignItems: 'flex-end' },
    columnLeft: { alignItems: 'flex-start' },
    bubbleHighlight: { borderColor: colors.primary, borderWidth: 1.5 },
    forwardedRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 3 },
    forwardedGlyph: { fontSize: 11, marginRight: 4 },
    forwardedLabel: { fontSize: 11, fontStyle: 'italic', letterSpacing: 0.2 },
    quote: {
      borderLeftWidth: 3,
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 5,
      marginBottom: 5,
    },
    quoteName: { fontSize: 11.5, fontWeight: '700', marginBottom: 1 },
    quoteText: { fontSize: 12.5, lineHeight: 16 },
    // Not pulled up under the bubble: the overlap made the bubble's own
    // Pressable eat taps on the chip's top half.
    reactionsRow: { flexDirection: 'row', marginTop: 3, marginHorizontal: 4, zIndex: 2 },
    selfEnd: { alignSelf: 'flex-end' },
    selfStart: { alignSelf: 'flex-start' },
    reactionChip: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 7,
      paddingVertical: 3,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      marginRight: 4,
    },
    reactionChipMine: { borderColor: colors.primary },
    reactionEmoji: { fontSize: 13 },
    reactionCount: { color: colors.subtext, fontSize: 11, marginLeft: 3, fontWeight: '700' },
    editedLabel: { fontSize: 10, fontStyle: 'italic', marginLeft: 4 },
    metaClock: { flexDirection: 'row', alignItems: 'center' },

    // Multi-select bar under the header.
    selectBar: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 12,
      paddingVertical: 8,
      backgroundColor: colors.chatBar,
      borderBottomWidth: 1,
      borderBottomColor: colors.outline,
    },
    selectClose: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
    selectCloseGlyph: { color: colors.onSurface, fontSize: 22, lineHeight: 24 },
    selectTitle: {
      flex: 1,
      color: colors.onSurface,
      fontSize: 14,
      fontWeight: '700',
      marginLeft: 6,
    },
    selectAction: {
      paddingHorizontal: 14,
      paddingVertical: 7,
      borderRadius: 12,
      backgroundColor: colors.primary,
    },
    selectActionOff: { opacity: 0.35 },
    selectActionText: {
      color: colors.onPrimary,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.6,
    },
    selectDot: {
      width: 22,
      height: 22,
      borderRadius: 11,
      borderWidth: 1.5,
      borderColor: colors.outline,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 8,
      marginBottom: 4,
    },
    selectDotOn: { backgroundColor: colors.primary, borderColor: colors.primary },
    selectTick: { color: colors.onPrimary, fontSize: 13, fontWeight: '900' },

    // Reply / edit bar above the composer input.
    composerRow: { flexDirection: 'row', alignItems: 'flex-end' },
    quoteBar: {
      flexDirection: 'row',
      alignItems: 'center',
      marginBottom: 8,
      paddingRight: 8,
      borderRadius: 12,
      backgroundColor: colors.surface,
      borderWidth: 1,
      borderColor: colors.outline,
      overflow: 'hidden',
    },
    quoteBarAccent: { width: 3, alignSelf: 'stretch', backgroundColor: colors.primary },
    quoteBarBody: { flex: 1, paddingHorizontal: 10, paddingVertical: 7 },
    quoteBarLabel: {
      color: colors.accent,
      fontSize: 9.5,
      fontWeight: '800',
      letterSpacing: 1.4,
      marginBottom: 2,
    },
    quoteBarText: { color: colors.text, fontSize: 13 },
    quoteBarClose: { width: 30, height: 30, alignItems: 'center', justifyContent: 'center' },
    quoteBarCloseGlyph: { color: colors.subtext, fontSize: 21, lineHeight: 23 },
  });
