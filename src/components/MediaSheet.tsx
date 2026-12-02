import React, { useEffect, useState } from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { glow, useThemedStyles, type ResolvedTheme, useTheme, withAlpha } from '../theme';
import type { MediaKind, MediaSource } from '../media';

type Props = {
  visible: boolean;
  onClose: () => void;
  onPick: (kind: MediaKind, viewLimit: number, source: MediaSource) => void;
  /** Opens the karaoke composer (only offered when audio recording works). */
  onKaraoke?: () => void;
};

type Option = {
  glyph: string;
  label: string;
  hint: string;
  kind: MediaKind;
  viewLimit: number;
};

const OPTIONS: Option[] = [
  {
    glyph: '📷',
    label: 'Photo',
    hint: 'HD quality · sends fast',
    kind: 'image',
    viewLimit: 0,
  },
  {
    glyph: '🎬',
    label: 'Video',
    hint: 'Full quality, no expiry',
    kind: 'video',
    viewLimit: 0,
  },
  {
    glyph: '◉',
    label: 'One-time photo',
    hint: 'Opens once, then it disappears',
    kind: 'image',
    viewLimit: 1,
  },
  {
    glyph: '◉',
    label: 'One-time video',
    hint: 'Opens once, then it disappears',
    kind: 'video',
    viewLimit: 1,
  },
  {
    glyph: '⟳',
    label: 'Two-time photo',
    hint: 'Two opens, then it disappears',
    kind: 'image',
    viewLimit: 2,
  },
  {
    glyph: '⟳',
    label: 'Two-time video',
    hint: 'Two opens, then it disappears',
    kind: 'video',
    viewLimit: 2,
  },
];

/**
 * Attachment sheet: pick the kind of photo/video, then choose the camera or
 * the gallery. Every kind — including one-time and two-time — can be captured
 * live or picked from the library.
 */
export default function MediaSheet({ visible, onClose, onPick, onKaraoke }: Props) {
  const theme = useTheme();
  const gradients = theme.gradients;
  const rippleTint = withAlpha(theme.colors.primary, 0.14);
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const [target, setTarget] = useState<Option | null>(null);

  // Always reopen on the media-kind list, even if the sheet was dismissed
  // halfway through choosing a source.
  useEffect(() => {
    if (!visible) setTarget(null);
  }, [visible]);

  const closeSheet = () => {
    setTarget(null);
    onClose();
  };

  const chooseSource = (source: MediaSource) => {
    const option = target;
    if (!option) return;
    setTarget(null);
    onPick(option.kind, option.viewLimit, source);
  };

  const isVideo = target?.kind === 'video';

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={closeSheet}>
      <Pressable style={styles.backdrop} onPress={closeSheet}>
        <Pressable onPress={() => undefined} style={styles.sheetWrap}>
          <LinearGradient
            colors={gradients.voiceGlass}
            locations={[0, 0.55, 1]}
            style={[styles.sheet, { paddingBottom: Math.max(18, insets.bottom + 12) }]}>
            <View style={styles.handle} />

            {target ? (
              <>
                <View style={styles.sourceHeader}>
                  <Pressable
                    onPress={() => setTarget(null)}
                    style={({ pressed }) => [styles.back, pressed && styles.rowPressed]}>
                    <Text style={styles.backText}>‹ BACK</Text>
                  </Pressable>
                  <Text style={styles.eyebrow}>SEND {target.label.toUpperCase()}</Text>
                </View>

                <Pressable
                  onPress={() => chooseSource('camera')}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  android_ripple={{ color: rippleTint }}>
                  <View style={styles.icon}>
                    <Text style={styles.glyph}>{isVideo ? '🎥' : '📸'}</Text>
                  </View>
                  <View style={styles.body}>
                    <Text style={styles.label}>{isVideo ? 'Record video' : 'Take photo'}</Text>
                    <Text style={styles.hint}>
                      {isVideo ? 'Camera · up to 3 minutes' : 'Camera · HD quality'}
                    </Text>
                  </View>
                  {target.viewLimit > 0 && (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{target.viewLimit}×</Text>
                    </View>
                  )}
                  <Text style={styles.chevron}>›</Text>
                </Pressable>

                <Pressable
                  onPress={() => chooseSource('library')}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                  android_ripple={{ color: rippleTint }}>
                  <View style={styles.icon}>
                    <Text style={styles.glyph}>🖼️</Text>
                  </View>
                  <View style={styles.body}>
                    <Text style={styles.label}>{isVideo ? 'Choose video' : 'Choose photo'}</Text>
                    <Text style={styles.hint}>From your gallery</Text>
                  </View>
                  {target.viewLimit > 0 && (
                    <View style={styles.badge}>
                      <Text style={styles.badgeText}>{target.viewLimit}×</Text>
                    </View>
                  )}
                  <Text style={styles.chevron}>›</Text>
                </Pressable>
              </>
            ) : (
              <>
                <Text style={styles.eyebrow}>SEND MEDIA</Text>

                {onKaraoke ? (
                  <Pressable
                    onPress={() => {
                      setTarget(null);
                      onClose();
                      onKaraoke();
                    }}
                    style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                    android_ripple={{ color: rippleTint }}>
                    <View style={[styles.icon, styles.karaokeIcon]}>
                      <Text style={styles.glyph}>🎤</Text>
                    </View>
                    <View style={styles.body}>
                      <Text style={styles.label}>Karaoke</Text>
                      <Text style={styles.hint}>Sing over a backing track · lyrics sync</Text>
                    </View>
                    <Text style={styles.chevron}>›</Text>
                  </Pressable>
                ) : null}

                <View style={styles.list}>
                  {OPTIONS.map(option => (
                    <Pressable
                      key={`${option.kind}-${option.viewLimit}`}
                      onPress={() => setTarget(option)}
                      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                      android_ripple={{ color: rippleTint }}>
                      <View style={styles.icon}>
                        <Text style={styles.glyph}>{option.glyph}</Text>
                      </View>
                      <View style={styles.body}>
                        <Text style={styles.label}>{option.label}</Text>
                        <Text style={styles.hint}>{option.hint}</Text>
                      </View>
                      {option.viewLimit > 0 && (
                        <View style={styles.badge}>
                          <Text style={styles.badgeText}>{option.viewLimit}×</Text>
                        </View>
                      )}
                      <Text style={styles.chevron}>›</Text>
                    </Pressable>
                  ))}
                </View>
              </>
            )}

            <Pressable
              onPress={closeSheet}
              style={({ pressed }) => [styles.cancel, pressed && styles.cancelPressed]}>
              <Text style={styles.cancelText}>CANCEL</Text>
            </Pressable>
          </LinearGradient>
        </Pressable>
      </Pressable>
    </Modal>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      // Navy scrim in both schemes: the sheet is the same glass in either
      // theme, and a light scrim would wash the sheet out behind it.
      backgroundColor: withAlpha(colors.navBar, 0.72),
      justifyContent: 'flex-end',
    },
    sheetWrap: { width: '100%' },
    sheet: {
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      borderWidth: 1,
      borderBottomWidth: 0,
      borderColor: colors.outline,
      paddingHorizontal: 18,
      paddingTop: 10,
      ...glow(colors.glow, 26, 0.28),
    },
    handle: {
      alignSelf: 'center',
      width: 42,
      height: 4,
      borderRadius: 2,
      backgroundColor: withAlpha(colors.onSurface, 0.3),
      marginBottom: 8,
    },
    eyebrow: {
      color: colors.primaryText,
      fontSize: 10,
      letterSpacing: 2.4,
      fontWeight: '700',
      marginBottom: 10,
      paddingLeft: 2,
    },
    sourceHeader: { flexDirection: 'row', alignItems: 'flex-start' },
    back: {
      paddingVertical: 1,
      paddingRight: 12,
      marginBottom: 10,
    },
    backText: {
      color: colors.primaryText,
      fontSize: 10,
      letterSpacing: 1.6,
      fontWeight: '800',
    },
    title: {
      color: colors.onSurface,
      fontSize: 16,
      fontWeight: '700',
      marginBottom: 10,
      paddingLeft: 2,
    },
    list: {},
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 5,
      paddingHorizontal: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      marginBottom: 6,
    },
    rowPressed: { backgroundColor: colors.surfaceAlt },
    icon: {
      width: 32,
      height: 32,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.primary, 0.12),
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.28),
      marginRight: 12,
    },
    glyph: { fontSize: 17 },
    // Karaoke keeps a second accent so it does not read as "just another
    // photo option": the bright brand teal as a wash, never as ink.
    karaokeIcon: {
      backgroundColor: withAlpha(colors.accentHighlight, 0.2),
      borderColor: withAlpha(colors.accentHighlight, 0.45),
    },
    body: { flex: 1 },
    label: { color: colors.onSurface, fontSize: 15, fontWeight: '600' },
    hint: { color: colors.onSurfaceMuted, fontSize: 11.5, marginTop: 2 },
    badge: {
      borderRadius: 8,
      borderWidth: 1,
      borderColor: withAlpha(colors.warning, 0.5),
      paddingHorizontal: 7,
      paddingVertical: 2,
      marginRight: 8,
    },
    badgeText: { color: colors.warning, fontSize: 10, fontWeight: '800' },
    chevron: { color: colors.onSurfaceMuted, fontSize: 22, marginLeft: 2 },
    cancel: {
      marginTop: 4,
      height: 44,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.outline,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelPressed: { backgroundColor: colors.surfaceAlt },
    cancelText: {
      color: colors.onSurfaceMuted,
      fontSize: 12,
      fontWeight: '800',
      letterSpacing: 2,
    },
  });
