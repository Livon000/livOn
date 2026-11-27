import React from 'react';
import { Modal, Pressable, StyleSheet, Text, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { glow, TYPOGRAPHY, useThemeColors, useThemedStyles, withAlpha, type ResolvedTheme, useTheme } from '../theme';

type Props = {
  visible: boolean;
  /** Small caps title at the top of the sheet. */
  eyebrow?: string;
  /** Shows the "Remove photo" row only when there is something to remove. */
  hasPhoto: boolean;
  onClose: () => void;
  onCamera: () => void;
  onLibrary: () => void;
  onRemove: () => void;
};

/**
 * Photo sheet: capture with the camera, pick from the gallery or drop the
 * photo and fall back to the initials. Used for the user's profile photo and a
 * corom's group photo, so the title is a prop. Mirrors the attachment sheet's
 * look so every "pick something" surface in the app feels the same.
 */
export default function AvatarSheet({
  visible,
  eyebrow = 'PROFILE PHOTO',
  hasPhoto,
  onClose,
  onCamera,
  onLibrary,
  onRemove,
}: Props) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        <Pressable onPress={() => undefined} style={styles.sheetWrap}>
          <LinearGradient
            colors={gradients.voiceGlass}
            locations={[0, 0.55, 1]}
            style={[styles.sheet, { paddingBottom: Math.max(18, insets.bottom + 12) }]}>
            <View style={styles.handle} />
            <Text style={styles.eyebrow}>{eyebrow}</Text>

            <Pressable
              onPress={onCamera}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              android_ripple={{ color: withAlpha(colors.accent, 0.10) }}>
              <View style={styles.icon}>
                <Text style={styles.glyph}>📸</Text>
              </View>
              <View style={styles.body}>
                <Text style={styles.label}>Take photo</Text>
                <Text style={styles.hint}>Camera · full quality</Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>

            <Pressable
              onPress={onLibrary}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
              android_ripple={{ color: withAlpha(colors.accent, 0.10) }}>
              <View style={styles.icon}>
                <Text style={styles.glyph}>🖼️</Text>
              </View>
              <View style={styles.body}>
                <Text style={styles.label}>Choose photo</Text>
                <Text style={styles.hint}>From your gallery</Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>

            {hasPhoto && (
              <Pressable
                onPress={onRemove}
                style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
                android_ripple={{ color: withAlpha(colors.accent, 0.10) }}>
                <View style={[styles.icon, styles.dangerIcon]}>
                  <Text style={[styles.glyph, styles.dangerGlyph]}>✕</Text>
                </View>
                <View style={styles.body}>
                  <Text style={styles.label}>Remove photo</Text>
                  <Text style={styles.hint}>Back to your initials</Text>
                </View>
                <Text style={styles.chevron}>›</Text>
              </Pressable>
            )}

            <Pressable
              onPress={onClose}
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
      backgroundColor: withAlpha('#000000', 0.45),
      justifyContent: 'flex-end',
    },
    sheetWrap: { width: '100%' },
    sheet: {
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      borderWidth: 1,
      borderBottomWidth: 0,
      borderColor: colors.border,
      paddingHorizontal: 18,
      paddingTop: 10,
      backgroundColor: colors.panel,
      ...glow(colors.accent, 18, 0.18),
    },
    handle: {
      alignSelf: 'center',
      width: 42,
      height: 4,
      borderRadius: 2,
      backgroundColor: colors.border,
      marginBottom: 8,
    },
    eyebrow: {
      ...TYPOGRAPHY.label,
      color: colors.accent,
      fontSize: 10,
      letterSpacing: 2.4,
      fontWeight: '700',
      marginBottom: 10,
      paddingLeft: 2,
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingVertical: 5,
      paddingHorizontal: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panelAlt,
      marginBottom: 6,
    },
    rowPressed: { backgroundColor: withAlpha(colors.accent, 0.08) },
    icon: {
      width: 32,
      height: 32,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.accent, 0.10),
      borderWidth: 1,
      borderColor: colors.border,
      marginRight: 12,
    },
    glyph: { fontSize: 17, color: colors.accent },
    body: { flex: 1 },
    label: { ...TYPOGRAPHY.rowTitle, color: colors.text },
    hint: { ...TYPOGRAPHY.caption, fontSize: 11.5, color: colors.subtext, marginTop: 2 },
    chevron: { color: colors.subtext, fontSize: 22, marginLeft: 2 },
    cancel: {
      marginTop: 4,
      height: 44,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelPressed: { backgroundColor: withAlpha(colors.accent, 0.08) },
    cancelText: {
      ...TYPOGRAPHY.label,
      color: colors.subtext,
      fontSize: 12,
      fontWeight: '800',
      letterSpacing: 2,
    },
    dangerIcon: {
      backgroundColor: withAlpha(colors.danger, 0.10),
      borderColor: withAlpha(colors.danger, 0.35),
    },
    dangerGlyph: { color: colors.danger },
  });
