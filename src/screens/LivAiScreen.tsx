/**
 * Liv AI — the in-app style assistant.
 *
 * The user describes a look in plain language; Liv AI answers with a validated
 * theme patch and the app repaints immediately. Every change is confined to
 * livOn's own screens: the model only ever emits colour tokens and a few chat
 * layout knobs, and this screen is the only thing that applies them.
 */
import React, { useCallback, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  KeyboardAvoidingView,
  Platform,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { launchImageLibrary } from 'react-native-image-picker';
import { SafeAreaView } from 'react-native-safe-area-context';
import { haptic } from '../haptics';
import { api } from '../api';
import { askLivAi } from '../livai/client';
import { analyzeBackground } from '../livai/photo';
import { FONTS, PRESET_IDS, PRESETS, useTheme, useThemeStore, useThemedStyles, type ResolvedTheme } from '../theme';
import type { ThemePatch } from '../theme';

type Bubble = {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  pending?: boolean;
};

const SUGGESTIONS = [
  'Cyberpunk theme',
  'Make my bubbles neon pink and rounder',
  'Make it rain on my chat',
  'Minimal green theme',
  'Gradient wallpaper',
  'Mono font, sharp bubbles',
  'Reset to the original look',
];

// Quick accents stay inside the app palette (teal family) plus the
// green/amber the UI already uses for success and typing.
const QUICK_COLORS = ['#5BC0BE', '#2F8F8D', '#22C55E', '#22D3EE', '#FF8A3D'];

let nextId = 0;
const msg = (role: Bubble['role'], text: string, pending = false): Bubble => ({
  id: `liv-${++nextId}`,
  role,
  text,
  pending,
});

export default function LivAiScreen({ navigation }: any) {
  const theme = useTheme();
  const styles = useThemedStyles(makeStyles);
  const { colors, chat, name } = theme;

  const [messages, setMessages] = useState<Bubble[]>([
    msg(
      'assistant',
      "Hi, I'm Liv AI. Tell me how livOn should look — colours, background, bubble shape, font — and I'll restyle the app. I can only change livOn's screens, never anything else on your phone."
    ),
  ]);
  const [input, setInput] = useState('');
  const [busy, setBusy] = useState(false);
  /** Uploading a background photo is a different kind of busy: keep it separate. */
  const [bgBusy, setBgBusy] = useState(false);
  /** UNDO lives in the store, so it is still there if the screen is reopened. */
  const undoReady = useThemeStore(s => s.previous !== null);
  const scrollRef = useRef<any>(null);

  const scrollToEnd = useCallback(() => {
    requestAnimationFrame(() => scrollRef.current?.scrollToEnd({ animated: true }));
  }, []);

  const apply = useCallback((patch: ThemePatch) => {
    if (!patch.preset && !patch.colors && !patch.chat) return;
    // The store keeps the pre-patch value for UNDO.
    useThemeStore.getState().patch(patch);
    haptic('light');
  }, []);

  /**
   * Ask Liv AI to read the photo that is already on screen and refine the wash.
   * This runs after the background is applied, so a slow model, an offline
   * device or an exhausted quota only costs the polish — never the picture.
   */
  const refineBackground = useCallback(
    async (url: string, placeholderId: string) => {
      const read = await analyzeBackground(url);
      apply({
        chat: read
          ? { wallpaperScrim: read.scrim, wallpaperTint: read.tint }
          : { wallpaperScrim: 0.5, wallpaperTint: null },
      });
      setMessages(prev =>
        prev.map(m =>
          m.id === placeholderId
            ? {
                ...m,
                pending: false,
                text: read
                  ? read.warning ?? read.note
                  : 'Your photo is behind the chat. Say “remove the photo background” to undo.',
              }
            : m
        )
      );
      scrollToEnd();
    },
    [apply, scrollToEnd]
  );

  /**
   * Pick a photo, upload it once to our public bucket, then switch the chat
   * wallpaper to it. The upload is what makes the choice survive a restart:
   * gallery URIs are grants that can be revoked, a public URL cannot.
   */
  const pickBackground = useCallback(async () => {
    if (bgBusy) return;
    const res = await launchImageLibrary({
      mediaType: 'photo',
      selectionLimit: 1,
      maxWidth: 1600,
      maxHeight: 2400,
      quality: 0.8,
    });
    if (res.didCancel || !res.assets?.length) return;
    const asset = res.assets[0];
    if (!asset.uri) return;
    setBgBusy(true);
    try {
      const { url } = await api.uploadBackground(
        asset.uri,
        asset.fileName ?? 'background.jpg',
        asset.type ?? 'image/jpeg'
      );
      // Show the photo immediately with the neutral wash; the AI pass below
      // replaces it a moment later.
      apply({
        chat: { wallpaper: 'photo', wallpaperImage: url, wallpaperScrim: 0.5, wallpaperTint: null },
      });
      const placeholder = msg('assistant', 'Looking at your photo to keep your messages readable…', true);
      setMessages(prev => [...prev, placeholder]);
      scrollToEnd();
      void refineBackground(url, placeholder.id);
    } catch (e) {
      Alert.alert(
        'Could not set background',
        e instanceof Error ? e.message : 'Upload failed — try a smaller photo.'
      );
    } finally {
      setBgBusy(false);
    }
  }, [apply, bgBusy, refineBackground, scrollToEnd]);

  const send = useCallback(
    async (raw?: string) => {
      const text = (raw ?? input).trim();
      if (!text || busy) return;
      setInput('');
      setBusy(true);
      setMessages(prev => [...prev, msg('user', text), msg('assistant', 'Styling…', true)]);
      scrollToEnd();

      const state = useThemeStore.getState();
      try {
        const reply = await askLivAi(text, {
          preset: state.presetId,
          colors: state.theme.colors,
          chat: state.theme.chat,
        });
        apply(reply.patch);
        setMessages(prev => {
          const next = [...prev];
          next[next.length - 1] = msg('assistant', reply.reply);
          return next;
        });
      } catch {
        setMessages(prev => {
          const next = [...prev];
          next[next.length - 1] = msg(
            'assistant',
            "I couldn't reach the style service just now. Try a simpler phrase — for example “deep teal theme”."
          );
          return next;
        });
      } finally {
        setBusy(false);
        scrollToEnd();
      }
    },
    [apply, busy, input, scrollToEnd]
  );

  const undo = useCallback(() => {
    if (!useThemeStore.getState().undo()) return;
    setMessages(prev => [...prev, msg('assistant', 'Undone — back to the previous style.')]);
    haptic('light');
    scrollToEnd();
  }, [scrollToEnd]);

  const presetChips = useMemo(() => PRESET_IDS, []);

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <View style={styles.header}>
        {navigation.getState()?.type !== 'tab' && navigation.canGoBack() ? (
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back} activeOpacity={0.7}>
            <Text style={styles.backText}>‹</Text>
          </TouchableOpacity>
        ) : (
          // Liv AI is a tab destination: no chevron at its root.
          <View style={styles.back} />
        )}
        <View style={styles.headerBody}>
          <Text style={styles.headerTitle}>Liv AI</Text>
          <Text style={styles.headerSub}>
            styling livOn · {name}
            {theme.customised ? '+' : ''}
          </Text>
        </View>
        {undoReady ? (
          <TouchableOpacity onPress={undo} style={styles.undo} activeOpacity={0.8}>
            <Text style={styles.undoText}>UNDO</Text>
          </TouchableOpacity>
        ) : (
          <View style={styles.livePill}>
            <Text style={styles.liveDot}>●</Text>
            <Text style={styles.liveText}>LIVE</Text>
          </View>
        )}
      </View>

      <KeyboardAvoidingView
        style={styles.flex}
        behavior="padding"
        keyboardVerticalOffset={Platform.OS === 'ios' ? 8 : 0}>
        <ScrollView
          ref={scrollRef}
          style={styles.flex}
          contentContainerStyle={styles.messages}
          keyboardShouldPersistTaps="handled"
          onContentSizeChange={scrollToEnd}>
          {messages.map(item => (
            <View
              key={item.id}
              style={[styles.row, item.role === 'user' ? styles.rowRight : styles.rowLeft]}>
              <View
                style={[
                  styles.bubble,
                  item.role === 'user' ? styles.bubbleUser : styles.bubbleAi,
                  { borderRadius: chat.bubbleRadius },
                ]}>
                {item.pending ? (
                  <View style={styles.thinking}>
                    <ActivityIndicator size="small" color={colors.accent} />
                    <Text style={styles.thinkingText}>{item.text}</Text>
                  </View>
                ) : (
                  <Text style={styles.bubbleText}>{item.text}</Text>
                )}
              </View>
            </View>
          ))}

          <Text style={styles.sectionLabel}>THEMES</Text>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.chipRow}>
            {presetChips.map(id => {
              const active = theme.id === id && !theme.customised;
              return (
                <TouchableOpacity
                  key={id}
                  activeOpacity={0.8}
                  onPress={() => send(PRESETS[id].name + ' theme')}
                  style={[styles.chip, active && styles.chipActive]}>
                  <View style={[styles.swatch, { backgroundColor: PRESETS[id].colors.accent }]} />
                  <Text style={[styles.chipText, active && styles.chipTextActive]}>
                    {PRESETS[id].name}
                  </Text>
                </TouchableOpacity>
              );
            })}
          </ScrollView>

          <Text style={styles.sectionLabel}>CHAT BACKGROUND</Text>
          <View style={styles.bgRow}>
            {(['plain', 'gradient', 'photo'] as const).map(choice => {
              const active =
                chat.wallpaper === choice && (choice !== 'photo' || !!chat.wallpaperImage);
              return (
                <TouchableOpacity
                  key={choice}
                  activeOpacity={0.8}
                  disabled={bgBusy}
                  onPress={() => {
                    if (choice === 'photo') {
                      void pickBackground();
                      return;
                    }
                    apply({ chat: { wallpaper: choice } });
                  }}
                  style={[styles.bgChip, active && styles.bgChipActive]}>
                  {bgBusy && choice === 'photo' ? (
                    <ActivityIndicator size="small" color={colors.accent} />
                  ) : (
                    <Text style={[styles.bgChipText, active && styles.bgChipTextActive]}>
                      {choice.toUpperCase()}
                    </Text>
                  )}
                </TouchableOpacity>
              );
            })}
            {chat.wallpaperImage ? (
              <TouchableOpacity
                activeOpacity={0.8}
                onPress={() =>
                  apply({
                    chat: {
                      wallpaper: 'plain',
                      wallpaperImage: null,
                      wallpaperScrim: 0.5,
                      wallpaperTint: null,
                    },
                  })
                }
                style={styles.bgChip}>
                <Text style={styles.bgChipText}>REMOVE PHOTO</Text>
              </TouchableOpacity>
            ) : null}
          </View>
          {chat.wallpaper === 'photo' && chat.wallpaperImage ? (
            <Image source={{ uri: chat.wallpaperImage }} style={styles.bgPreview} />
          ) : null}

          <Text style={styles.sectionLabel}>QUICK COLOURS</Text>
          <View style={styles.colorRow}>
            {QUICK_COLORS.map(color => (
              <TouchableOpacity
                key={color}
                activeOpacity={0.8}
                onPress={() => send(`make the accent ${color}`)}
                style={[styles.colorDot, { backgroundColor: color }, colors.accent === color && styles.colorDotActive]}
              />
            ))}
          </View>

          <Text style={styles.sectionLabel}>TRY SAYING</Text>
          <View style={styles.suggestionWrap}>
            {SUGGESTIONS.map(s => (
              <TouchableOpacity
                key={s}
                activeOpacity={0.8}
                onPress={() => send(s)}
                style={styles.suggestion}>
                <Text style={styles.suggestionText}>{s}</Text>
              </TouchableOpacity>
            ))}
          </View>
        </ScrollView>

        <View style={styles.inputBar}>
          <TextInput
            style={styles.input}
            value={input}
            onChangeText={setInput}
            placeholder="Tell Liv AI how livOn should look…"
            placeholderTextColor={colors.subtext}
            multiline
            maxLength={280}
            editable={!busy}
            onSubmitEditing={() => send()}
            returnKeyType="send"
          />
          <TouchableOpacity
            style={[styles.send, (busy || !input.trim()) && styles.sendIdle]}
            onPress={() => send()}
            disabled={busy || !input.trim()}
            activeOpacity={0.85}>
            <Text style={styles.sendText}>↑</Text>
          </TouchableOpacity>
        </View>
      </KeyboardAvoidingView>
    </SafeAreaView>
  );
}

const makeStyles = ({ colors, chat }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    flex: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 8,
      paddingRight: 14,
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      backgroundColor: colors.header,
    },
    back: { paddingHorizontal: 12, paddingVertical: 6 },
    backText: { color: colors.accent, fontSize: 30, lineHeight: 30 },
    headerBody: { flex: 1 },
    headerTitle: { color: colors.text, fontSize: 17, fontWeight: '800', letterSpacing: 1.6 },
    headerSub: { color: colors.subtext, fontSize: 11.5, marginTop: 1, letterSpacing: 0.3 },
    livePill: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.borderGlow,
      borderRadius: 10,
      paddingHorizontal: 8,
      paddingVertical: 4,
      backgroundColor: colors.panel,
    },
    liveDot: { color: colors.success, fontSize: 8, marginRight: 5 },
    liveText: { color: colors.accent, fontSize: 9, fontWeight: '800', letterSpacing: 1.2 },
    undo: {
      borderWidth: 1,
      borderColor: colors.borderGlow,
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 5,
      backgroundColor: colors.panel,
    },
    undoText: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 1 },
    messages: { padding: 14, paddingBottom: 26 },
    row: { flexDirection: 'row', marginVertical: 4 },
    rowLeft: { justifyContent: 'flex-start' },
    rowRight: { justifyContent: 'flex-end' },
    bubble: {
      maxWidth: '86%',
      paddingHorizontal: 13,
      paddingVertical: 9,
      borderWidth: 1,
    },
    bubbleAi: {
      backgroundColor: colors.panelAlt,
      borderColor: colors.border,
      borderTopLeftRadius: Math.max(3, Math.round(chat.bubbleRadius * 0.25)),
    },
    bubbleUser: {
      fontFamily: FONTS.regular,
      backgroundColor: colors.outgoing,
      borderColor: colors.borderGlow,
      borderTopRightRadius: Math.max(3, Math.round(chat.bubbleRadius * 0.25)),
    },
    bubbleText: { color: colors.text, fontSize: 15, lineHeight: 21 },
    thinking: { flexDirection: 'row', alignItems: 'center' },
    thinkingText: { color: colors.subtext, fontSize: 14, marginLeft: 8, fontStyle: 'italic' },
    sectionLabel: {
      fontFamily: FONTS.regular,
      color: colors.subtext,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.8,
      marginTop: 22,
      marginBottom: 8,
    },
    chipRow: { paddingRight: 12 },
    chip: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
      borderRadius: 20,
      paddingHorizontal: 12,
      paddingVertical: 8,
      marginRight: 8,
    },
    chipActive: { borderColor: colors.accent, backgroundColor: colors.panelAlt },
    swatch: { width: 10, height: 10, borderRadius: 5, marginRight: 7 },
    chipText: { color: colors.text, fontSize: 13 },
    chipTextActive: { color: colors.accent, fontWeight: '700' },
    bgRow: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center' },
    bgChip: {
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
      borderRadius: 20,
      paddingHorizontal: 14,
      paddingVertical: 8,
      marginRight: 8,
      marginBottom: 8,
      minWidth: 44,
      alignItems: 'center',
    },
    bgChipActive: { borderColor: colors.accent, backgroundColor: colors.panelAlt },
    bgChipText: { color: colors.text, fontSize: 12, fontWeight: '700', letterSpacing: 0.6 },
    bgChipTextActive: { color: colors.accent },
    bgPreview: {
      width: '100%',
      height: 120,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.borderGlow,
      marginBottom: 4,
    },
    colorRow: { flexDirection: 'row', alignItems: 'center' },
    colorDot: {
      width: 30,
      height: 30,
      borderRadius: 15,
      marginRight: 12,
      borderWidth: 2,
      borderColor: 'transparent',
    },
    colorDotActive: { borderColor: colors.text },
    suggestionWrap: { flexDirection: 'row', flexWrap: 'wrap' },
    suggestion: {
      borderWidth: 1,
      borderColor: colors.borderGlow,
      borderRadius: 9,
      paddingHorizontal: 10,
      paddingVertical: 7,
      marginRight: 8,
      marginBottom: 8,
      backgroundColor: colors.panel,
    },
    suggestionText: { color: colors.link, fontSize: 12 },
    inputBar: {
      flexDirection: 'row',
      alignItems: 'flex-end',
      paddingHorizontal: 12,
      paddingVertical: 10,
      borderTopWidth: 1,
      borderTopColor: colors.border,
      backgroundColor: colors.panel,
    },
    input: {
      flex: 1,
      minHeight: 40,
      maxHeight: 110,
      color: colors.text,
      fontSize: 15,
      paddingHorizontal: 12,
      paddingTop: 10,
      paddingBottom: 10,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: colors.accent,
      backgroundColor: colors.panel,
    },
    send: {
      marginLeft: 8,
      width: 40,
      height: 40,
      borderRadius: 20,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sendIdle: { opacity: 0.35 },
    sendText: { color: colors.onPrimary, fontSize: 20, fontWeight: '900', marginTop: -2 },
  });
