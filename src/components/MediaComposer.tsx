import React, { useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View,
  useWindowDimensions,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { SafeAreaView } from 'react-native-safe-area-context';
import {
  glow,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
  useTheme,
  withAlpha,
} from '../theme';
import { BACKDROPS, backdropColors, type PickedMedia } from '../media';
import type { MediaMusic } from '../api';
import MusicPicker from './MusicPicker';

const ABS = { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 };

type Props = {
  visible: boolean;
  media: PickedMedia | null;
  initialViewLimit: number;
  sending: boolean;
  progress: number;
  onCancel: () => void;
  onSend: (draft: {
    backdrop: string;
    music: MediaMusic | null;
    viewLimit: number;
    caption: string;
  }) => void;
};

const festival = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * The "before you send" screen for photos and videos: preview on the chosen
 * backdrop, a soundtrack, a view limit and an optional caption.
 */
export default function MediaComposer({
  visible,
  media,
  initialViewLimit,
  sending,
  progress,
  onCancel,
  onSend,
}: Props) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const { width, height } = useWindowDimensions();
  const [backdrop, setBackdrop] = useState('self');
  const [music, setMusic] = useState<MediaMusic | null>(null);
  const [viewLimit, setViewLimit] = useState(initialViewLimit);
  const [caption, setCaption] = useState('');
  const [musicOpen, setMusicOpen] = useState(false);

  // Every new pick starts from a clean slate.
  useEffect(() => {
    if (!media) return;
    setBackdrop('self');
    setMusic(null);
    setViewLimit(initialViewLimit);
    setCaption('');
    setMusicOpen(false);
  }, [media, initialViewLimit]);

  const preview = useMemo(() => {
    if (!media) return null;
    const source = media.kind === 'video' ? media.thumbUri ?? media.uri : media.uri;
    const ratio = media.width && media.height ? media.height / media.width : 0.75;
    const maxW = width - 48;
    const maxH = height * 0.46;
    let w = maxW;
    let h = w * ratio;
    if (h > maxH) {
      h = maxH;
      w = h / ratio;
    }
    return { uri: source, width: w, height: h };
  }, [media, width, height]);

  if (!media) return null;

  const isVideo = media.kind === 'video';
  const gradient = backdropColors(backdrop);

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onCancel}>
      <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
        <View style={styles.header}>
          <Pressable onPress={onCancel} disabled={sending} style={styles.headerBtn}>
            <Text style={styles.cancel}>CANCEL</Text>
          </Pressable>
          <View style={styles.headerTitleWrap}>
            <Text style={styles.eyebrow}>{isVideo ? 'NEW VIDEO' : 'NEW PHOTO'}</Text>
            <Text style={styles.headerTitle}>
              {viewLimit === 1 ? 'VIEW ONCE' : viewLimit === 2 ? 'VIEW TWICE' : 'KEEPS FOREVER'}
            </Text>
          </View>
          <View style={styles.headerBtn} />
        </View>

        <KeyboardAvoidingView
          style={styles.flex}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView
            style={styles.flex}
            contentContainerStyle={styles.scroll}
            keyboardShouldPersistTaps="handled">
            {/* Backdrop preview */}
            <LinearGradient
              colors={backdrop === 'self' ? ['#0B1424', '#05070D'] : gradient}
              style={[styles.stage, { minHeight: height * 0.5 }]}>
              {backdrop === 'self' && preview ? (
                <Image
                  source={{ uri: preview.uri }}
                  style={[styles.backdropCopy, { opacity: 0.3 }]}
                  resizeMode="cover"
                  blurRadius={2}
                />
              ) : null}
              <View style={styles.scrim} />
              {preview ? (
                <View style={[styles.frame, { width: preview.width, height: preview.height }]}>
                  <Image
                    source={{ uri: preview.uri }}
                    style={styles.preview}
                    resizeMode="contain"
                  />
                  {isVideo && (
                    <View style={styles.playBadge}>
                      <Text style={styles.playGlyph}>▶</Text>
                      <Text style={styles.playText}>
                        {festival(media.durationMs)} · tap to preview later
                      </Text>
                    </View>
                  )}
                </View>
              ) : (
                <ActivityIndicator color={colors.accent} />
              )}
            </LinearGradient>

            {/* Backdrops */}
            <Text style={styles.section}>BACKDROP</Text>
            <View style={styles.row}>
              {BACKDROPS.map(item => {
                const active = item.id === backdrop;
                return (
                  <Pressable
                    key={item.id}
                    onPress={() => setBackdrop(item.id)}
                    style={[styles.swatchWrap, active && styles.swatchWrapOn]}>
                    {item.id === 'self' ? (
                      <View style={[styles.swatch, styles.swatchAuto]}>
                        <Text style={styles.swatchAutoText}>A</Text>
                      </View>
                    ) : (
                      <LinearGradient
                        colors={backdropColors(item.id)}
                        style={styles.swatch}
                        start={{ x: 0, y: 0 }}
                        end={{ x: 1, y: 1 }}
                      />
                    )}
                    <Text style={[styles.swatchLabel, active && styles.swatchLabelOn]}>
                      {item.label}
                    </Text>
                  </Pressable>
                );
              })}
            </View>

            {/* Music */}
            <Text style={styles.section}>SOUNDTRACK</Text>
            {music ? (
              <Pressable
                onPress={() => setMusicOpen(true)}
                style={({ pressed }) => [styles.musicCard, pressed && styles.musicCardPressed]}>
                {music.source === 'catalog' && music.artUrl ? (
                  <Image source={{ uri: music.artUrl }} style={styles.musicArt} />
                ) : (
                  <View style={[styles.musicArt, styles.musicArtEmpty]}>
                    <Text style={styles.musicArtGlyph}>♪</Text>
                  </View>
                )}
                <View style={styles.musicBody}>
                  <Text style={styles.musicTitle} numberOfLines={1}>
                    {music.title}
                  </Text>
                  <Text style={styles.musicSub} numberOfLines={1}>
                    {music.source === 'catalog' ? music.artist : 'From your phone'}
                  </Text>
                </View>
                <Pressable hitSlop={12} onPress={() => setMusic(null)} style={styles.removeBtn}>
                  <Text style={styles.removeText}>✕</Text>
                </Pressable>
              </Pressable>
            ) : (
              <Pressable
                onPress={() => setMusicOpen(true)}
                style={({ pressed }) => [styles.addMusic, pressed && styles.musicCardPressed]}>
                <Text style={styles.addMusicGlyph}>♫</Text>
                <View style={styles.musicBody}>
                  <Text style={styles.musicTitle}>Add music</Text>
                  <Text style={styles.musicSub}>Search the catalog or pick from the phone</Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Pressable>
            )}

            {/* View limit */}
            <Text style={styles.section}>VIEWS</Text>
            <View style={styles.row}>
              {[
                { value: 0, label: 'Keep', hint: 'any time' },
                { value: 1, label: 'Once', hint: 'then gone' },
                { value: 2, label: 'Twice', hint: 'then gone' },
              ].map(option => {
                const active = viewLimit === option.value;
                return (
                  <Pressable
                    key={option.value}
                    onPress={() => setViewLimit(option.value)}
                    style={[styles.limitChip, active && styles.limitChipOn]}>
                    <Text style={[styles.limitLabel, active && styles.limitLabelOn]}>
                      {option.label}
                    </Text>
                    <Text style={[styles.limitHint, active && styles.limitHintOn]}>{option.hint}</Text>
                  </Pressable>
                );
              })}
            </View>

            <Text style={styles.section}>CAPTION</Text>
            <TextInput
              value={caption}
              onChangeText={setCaption}
              placeholder="Say something about this drop…"
              placeholderTextColor={colors.subtext}
              style={styles.caption}
              multiline
              maxLength={1000}
            />
            <View style={{ height: 90 }} />
          </ScrollView>

          {/* Send */}
          <View style={styles.footer}>
            <Pressable
              onPress={() => onSend({ backdrop, music, viewLimit, caption })}
              disabled={sending}
              style={({ pressed }) => [styles.sendWrap, pressed && { opacity: 0.9 }]}>
              <LinearGradient
                colors={gradients.cta}
                start={{ x: 0, y: 0 }}
                end={{ x: 1, y: 1 }}
                style={styles.send}>
                {sending ? (
                  <>
                    <ActivityIndicator color={colors.onPrimary} size="small" />
                    <Text style={styles.sendText}>
                      SENDING · {Math.round(progress * 100)}%
                    </Text>
                  </>
                ) : (
                  <>
                    <Text style={styles.sendText}>SEND</Text>
                    <Text style={styles.sendChevron}>››</Text>
                  </>
                )}
              </LinearGradient>
            </Pressable>
          </View>
        </KeyboardAvoidingView>

        <MusicPicker
          visible={musicOpen}
          onClose={() => setMusicOpen(false)}
          onSelect={next => {
            setMusic(next);
            setMusicOpen(false);
          }}
        />
      </SafeAreaView>
    </Modal>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    flex: { flex: 1 },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: withAlpha(colors.primary, 0.18),
    },
    headerBtn: { width: 70 },
    headerTitleWrap: { flex: 1, alignItems: 'center' },
    eyebrow: { color: colors.accentDim, fontSize: 9, letterSpacing: 2.2, fontWeight: '800' },
    headerTitle: {
      color: colors.text,
      fontSize: 13,
      fontWeight: '800',
      letterSpacing: 1.6,
      marginTop: 2,
    },
    cancel: { color: colors.subtext, fontSize: 11, fontWeight: '800', letterSpacing: 1.6 },
    scroll: { paddingHorizontal: 20, paddingTop: 10 },
    stage: {
      borderRadius: 22,
      overflow: 'hidden',
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.24),
      ...glow(colors.glow, 18, 0.2),
    },
    backdropCopy: { ...ABS, width: undefined, height: undefined },
    scrim: { ...ABS, backgroundColor: 'rgba(3, 6, 12, 0.28)' },
    frame: { alignItems: 'center', justifyContent: 'center' },
    preview: { width: '100%', height: '100%', borderRadius: 14 },
    playBadge: {
      position: 'absolute',
      bottom: 10,
      flexDirection: 'row',
      alignItems: 'center',
      backgroundColor: 'rgba(3, 8, 16, 0.72)',
      borderRadius: 10,
      paddingHorizontal: 10,
      paddingVertical: 5,
    },
    playGlyph: { color: colors.accent, fontSize: 10, marginRight: 6 },
    playText: { color: colors.subtext, fontSize: 10, fontWeight: '600' },
    section: {
      color: colors.accentDim,
      fontSize: 10,
      letterSpacing: 2.2,
      fontWeight: '800',
      marginTop: 20,
      marginBottom: 9,
    },
    row: { flexDirection: 'row', alignItems: 'center' },
    swatchWrap: { alignItems: 'center', marginRight: 12, opacity: 0.75 },
    swatchWrapOn: { opacity: 1 },
    swatch: {
      width: 42,
      height: 42,
      borderRadius: 21,
      borderWidth: 2,
      borderColor: 'rgba(255, 255, 255, 0.12)',
    },
    swatchAuto: {
      backgroundColor: '#0B1424',
      alignItems: 'center',
      justifyContent: 'center',
    },
    swatchAutoText: { color: colors.accent, fontSize: 15, fontWeight: '800' },
    swatchLabel: {
      color: colors.subtext,
      fontSize: 8.5,
      fontWeight: '700',
      letterSpacing: 1,
      marginTop: 5,
    },
    swatchLabelOn: { color: colors.accent },
    musicCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 16,
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.28),
      backgroundColor: colors.surface,
      padding: 10,
    },
    musicCardPressed: { opacity: 0.85 },
    addMusic: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 16,
      borderWidth: 1,
      borderStyle: 'dashed',
      borderColor: withAlpha(colors.primary, 0.34),
      backgroundColor: colors.surface,
      padding: 12,
    },
    addMusicGlyph: { color: colors.accent, fontSize: 20, marginRight: 12 },
    musicArt: { width: 44, height: 44, borderRadius: 11, backgroundColor: colors.background },
    musicArtEmpty: { alignItems: 'center', justifyContent: 'center' },
    musicArtGlyph: { color: colors.accent, fontSize: 18 },
    musicBody: { flex: 1, marginLeft: 11, marginRight: 8 },
    musicTitle: { color: colors.text, fontSize: 14, fontWeight: '600' },
    musicSub: { color: colors.subtext, fontSize: 11.5, marginTop: 2 },
    removeBtn: {
      width: 28,
      height: 28,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.error, 0.12),
    },
    removeText: { color: colors.danger, fontSize: 12 },
    chevron: { color: colors.subtext, fontSize: 22 },
    limitChip: {
      flex: 1,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      paddingVertical: 10,
      alignItems: 'center',
      marginRight: 8,
    },
    limitChipOn: {
      borderColor: withAlpha(colors.primary, 0.6),
      backgroundColor: withAlpha(colors.primary, 0.1),
    },
    limitLabel: { color: colors.text, fontSize: 13, fontWeight: '700' },
    limitLabelOn: { color: colors.accent },
    limitHint: { color: colors.subtext, fontSize: 9.5, marginTop: 2, letterSpacing: 0.4 },
    limitHintOn: { color: withAlpha(colors.primary, 0.75) },
    caption: {
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      color: colors.text,
      fontSize: 14,
      paddingHorizontal: 14,
      paddingVertical: 12,
      minHeight: 52,
      maxHeight: 140,
      textAlignVertical: 'top',
    },
    footer: {
      paddingHorizontal: 20,
      paddingTop: 8,
      paddingBottom: 6,
      borderTopWidth: 1,
      borderTopColor: withAlpha(colors.primary, 0.12),
      backgroundColor: colors.surface,
    },
    sendWrap: { marginBottom: 8 },
    send: {
      height: 54,
      borderRadius: 16,
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      ...glow(colors.glow, 18, 0.35),
    },
    sendText: {
      color: colors.onPrimary,
      fontSize: 13,
      fontWeight: '800',
      letterSpacing: 2.4,
      marginLeft: 8,
    },
    sendChevron: { color: colors.onPrimary, fontSize: 22, fontWeight: '800', marginLeft: 8, marginTop: -2 },
  });
