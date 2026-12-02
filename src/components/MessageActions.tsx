import React from 'react';
import {
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  glow,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
  useTheme,
  withAlpha,
} from '../theme';

const REACTION_EMOJIS = ['👍', '❤️', '😂', '😮', '😢', '🙏'];

type Props = {
  visible: boolean;
  /** Trimmed snippet of the bubble being acted on. */
  preview: string;
  kind: 'text' | 'voice' | 'image' | 'video' | 'sticker' | 'call';
  /** A voice row that is really a karaoke drop. */
  karaoke?: boolean;
  /** Message is mine — only then can it be deleted for both sides. */
  mine: boolean;
  /** Already a tombstone: only "delete for me" makes sense. */
  deleted: boolean;
  /** The message can be copied into another chat. */
  canForward: boolean;
  onClose: () => void;
  /** Quick reactions, WhatsApp style. */
  onReact?: (emoji: string) => void;
  /** The emoji this account already put on the message, if any. */
  myReaction?: string | null;
  /** Takes that reaction back off. */
  onRemoveReaction?: () => void;
  /** Quote this message in the composer. Omitted for tombstones. */
  onReply?: () => void;
  /** Rewrite this message's text in the composer (own text messages only). */
  onEdit?: () => void;
  onDeleteForMe: () => void;
  onDeleteForEveryone: () => void;
  /** Opens the "Forward to…" picker. */
  onForward: () => void;
  /** Enters multi-select, starting with this message. */
  onSelect?: () => void;
  /** A photo can be turned into a personal sticker. */
  onMakeSticker?: () => void;
};

function ActionRow({
  glyph,
  label,
  hint,
  danger,
  onPress,
}: {
  glyph: string;
  label: string;
  hint?: string;
  danger?: boolean;
  onPress: () => void;
}) {
  const styles = useThemedStyles(makeStyles);
  const colors = useThemeColors();
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      android_ripple={{ color: withAlpha(colors.primary, 0.1), borderless: false }}>
      <View style={[styles.rowIcon, danger && styles.rowIconDanger]}>
        <Text style={[styles.rowGlyph, danger && styles.rowGlyphDanger]}>{glyph}</Text>
      </View>
      <View style={styles.rowBody}>
        <Text style={[styles.rowLabel, danger && styles.rowLabelDanger]}>{label}</Text>
        {!!hint && <Text style={styles.rowHint}>{hint}</Text>}
      </View>
    </Pressable>
  );
}

/**
 * Bottom sheet shown on long-press. Two deletions, WhatsApp style: hide it for
 * this account, or tombstone it for both sides (own messages only).
 */
export default function MessageActions({
  visible,
  preview,
  kind,
  karaoke = false,
  mine,
  deleted,
  canForward,
  onForward,
  onReact,
  myReaction,
  onRemoveReaction,
  onEdit,
  onReply,
  onSelect,
  onMakeSticker,
  onClose,
  onDeleteForMe,
  onDeleteForEveryone,
}: Props) {
  const theme = useTheme();
  const gradients = theme.gradients;
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const ripple = withAlpha(theme.colors.primary, 0.12);
  const canDeleteForEveryone = mine && !deleted;
  const showForward = canForward && !deleted;
  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}>
      <View style={styles.backdrop}>
        {/* Dimmed area: closes the sheet. It is a sibling *behind* the reaction
            bar and the sheet, so their own presses always win the touch. */}
        <Pressable style={StyleSheet.absoluteFill} onPress={onClose} />
        {/* Swallow taps on the sheet so they don't dismiss it. */}
        <Pressable onPress={() => undefined} style={styles.sheetWrap}>
          {/* Quick reactions sit directly above the sheet, in the same layout
              flow as its buttons so every chip is a reliable tap target. */}
          {onReact && !deleted ? (
            <LinearGradient
              colors={gradients.voiceGlass}
              locations={[0, 0.55, 1]}
              style={styles.emojiBar}>
              {REACTION_EMOJIS.map(emoji => (
                <Pressable
                  key={emoji}
                  onPress={() => onReact(emoji)}
                  style={({ pressed }) => [
                    styles.emojiChip,
                    pressed && styles.emojiChipPressed,
                  ]}
                  android_ripple={{ color: ripple, borderless: false }}>
                  <Text style={styles.emojiGlyph}>{emoji}</Text>
                </Pressable>
              ))}
            </LinearGradient>
          ) : null}
          <LinearGradient
            colors={gradients.voiceGlass}
            locations={[0, 0.55, 1]}
            style={[styles.sheet, { paddingBottom: Math.max(18, insets.bottom + 12) }]}>
            <View style={styles.handle} />

            <Text style={styles.eyebrow}>
              {karaoke
                ? 'KARAOKE'
                : kind === 'voice'
                ? 'NEURAL DROP'
                : kind === 'image' || kind === 'video'
                ? 'MEDIA'
                : kind === 'sticker'
                ? 'STICKER'
                : 'MESSAGE'}
            </Text>
            <View style={styles.previewCard}>
              <Text style={[styles.previewText, deleted && styles.previewDeleted]} numberOfLines={2}>
                {preview}
              </Text>
            </View>

            <View style={styles.actions}>
              {!deleted && myReaction && onRemoveReaction ? (
                <ActionRow
                  glyph={myReaction}
                  label="Remove reaction"
                  hint="Undo the emoji you added"
                  onPress={onRemoveReaction}
                />
              ) : null}
              {!deleted && onReply ? (
                <ActionRow
                  glyph="↩"
                  label="Reply"
                  hint="Quote this message"
                  onPress={onReply}
                />
              ) : null}
              {!deleted && onEdit ? (
                <ActionRow
                  glyph="✎"
                  label="Edit"
                  hint="Change the text you sent"
                  onPress={onEdit}
                />
              ) : null}
              {!deleted && onMakeSticker ? (
                <ActionRow
                  glyph="✨"
                  label="Make sticker"
                  hint="Cut it out and save it to your packs"
                  onPress={onMakeSticker}
                />
              ) : null}
              <ActionRow
                glyph="⌫"
                label="Delete for me"
                hint="Hides it on your account only"
                onPress={onDeleteForMe}
              />
              {canDeleteForEveryone && (
                <ActionRow
                  glyph="⇄"
                  label="Delete for everyone"
                  hint="Removes it for both of you"
                  danger
                  onPress={onDeleteForEveryone}
                />
              )}
              {showForward && (
                <ActionRow
                  glyph="⇞"
                  label="Forward"
                  hint="Send it to another chat"
                  onPress={onForward}
                />
              )}
              {!deleted && onSelect ? (
                <ActionRow
                  glyph="☑"
                  label="Select"
                  hint="Forward several messages at once"
                  onPress={onSelect}
                />
              ) : null}
            </View>

            <Pressable
              onPress={onClose}
              style={({ pressed }) => [styles.cancel, pressed && styles.cancelPressed]}
              android_ripple={{ color: ripple }}>
              <Text style={styles.cancelText}>CANCEL</Text>
            </Pressable>
          </LinearGradient>
        </Pressable>
      </View>
    </Modal>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    emojiBar: {
      flexDirection: 'row',
      justifyContent: 'space-between',
      marginHorizontal: 12,
      marginBottom: 8,
      borderRadius: 28,
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.22),
      paddingHorizontal: 8,
      paddingVertical: 8,
      ...glow(colors.glow, 18, 0.24),
    },
    emojiChip: {
      flex: 1,
      height: 44,
      alignItems: 'center',
      justifyContent: 'center',
      marginHorizontal: 2,
      borderRadius: 18,
    },
    emojiChipPressed: {
      backgroundColor: withAlpha(colors.primary, 0.10),
    },
    emojiGlyph: {
      fontSize: 24,
      lineHeight: 30,
    },
    backdrop: {
      flex: 1,
      backgroundColor: withAlpha(colors.navBar, 0.8),
      justifyContent: 'flex-end',
    },
    sheetWrap: {
      width: '100%',
    },
    sheet: {
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      borderWidth: 1,
      borderBottomWidth: 0,
      borderColor: withAlpha(colors.primary, 0.22),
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
      marginBottom: 14,
    },
    eyebrow: {
      color: colors.accentDim,
      fontSize: 10,
      letterSpacing: 2.4,
      fontWeight: '700',
      marginBottom: 8,
      paddingLeft: 2,
    },
    previewCard: {
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      paddingHorizontal: 14,
      paddingVertical: 12,
      marginBottom: 16,
    },
    previewText: {
      color: colors.text,
      fontSize: 14,
      lineHeight: 20,
    },
    previewDeleted: {
      color: colors.subtext,
      fontStyle: 'italic',
    },
    actions: {
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: colors.outline,
    },
    rowPressed: {
      backgroundColor: withAlpha(colors.primary, 0.06),
    },
    rowIcon: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
      backgroundColor: withAlpha(colors.primary, 0.10),
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.28),
    },
    rowIconDanger: {
      backgroundColor: withAlpha(colors.error, 0.10),
      borderColor: withAlpha(colors.error, 0.35),
    },
    rowGlyph: {
      color: colors.accent,
      fontSize: 16,
      lineHeight: 20,
    },
    rowGlyphDanger: {
      color: colors.danger,
    },
    rowBody: {
      flex: 1,
    },
    rowLabel: {
      color: colors.text,
      fontSize: 15,
      fontWeight: '600',
      letterSpacing: 0.2,
    },
    rowLabelDanger: {
      color: colors.danger,
    },
    rowHint: {
      color: colors.subtext,
      fontSize: 11.5,
      marginTop: 2,
      letterSpacing: 0.2,
    },
    cancel: {
      marginTop: 10,
      height: 48,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelPressed: {
      backgroundColor: withAlpha(colors.primary, 0.07),
    },
    cancelText: {
      color: colors.subtext,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 2.2,
    },
  });
