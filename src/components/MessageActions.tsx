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
import { glow, useThemedStyles, type ResolvedTheme, useTheme } from '../theme';

type Props = {
  visible: boolean;
  /** Trimmed snippet of the bubble being acted on. */
  preview: string;
  kind: 'text' | 'voice' | 'image' | 'video';
  /** A voice row that is really a karaoke drop. */
  karaoke?: boolean;
  /** Message is mine — only then can it be deleted for both sides. */
  mine: boolean;
  /** Already a tombstone: only "delete for me" makes sense. */
  deleted: boolean;
  /** Message is from another user — only then can it be forwarded */
  canForward: boolean;
  /** ID of the message to forward (when canForward is true) */
  messageId?: string;
  onClose: () => void;
  onDeleteForMe: () => void;
  onDeleteForEveryone: () => void;
  onForward: (messageId: string, targetChatId: string) => void;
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
  return (
    <Pressable
      onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}
      android_ripple={{ color: 'rgba(0, 229, 255, 0.10)', borderless: false }}>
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
  messageId,
  onForward,
  onClose,
  onDeleteForMe,
  onDeleteForEveryone,
}: Props) {
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const canDeleteForEveryone = mine && !deleted;
  const canForward = !deleted && !!messageId;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={onClose}>
      <Pressable style={styles.backdrop} onPress={onClose}>
        {/* Swallow taps on the sheet so they don't dismiss it. */}
        <Pressable onPress={() => undefined} style={styles.sheetWrap}>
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
                : 'MESSAGE'}
            </Text>
            <View style={styles.previewCard}>
              <Text style={[styles.previewText, deleted && styles.previewDeleted]} numberOfLines={2}>
                {preview}
              </Text>
            </View>

            <View style={styles.actions}>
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
              {canForward && (
                <ActionRow
                  glyph="⇞"
                  label="Forward"
                  hint="Forward to another chat"
                  onPress={() => onForward(messageId!, 'target-chat-id')}
                />
              )}
            </View>

            <Pressable
              onPress={onClose}
              style={({ pressed }) => [styles.cancel, pressed && styles.cancelPressed]}
              android_ripple={{ color: 'rgba(0, 229, 255, 0.10)' }}>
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
      backgroundColor: 'rgba(2, 4, 10, 0.78)',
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
      borderColor: 'rgba(0, 229, 255, 0.22)',
      paddingHorizontal: 18,
      paddingTop: 10,
      ...glow(colors.glow, 26, 0.28),
    },
    handle: {
      alignSelf: 'center',
      width: 42,
      height: 4,
      borderRadius: 2,
      backgroundColor: 'rgba(107, 140, 174, 0.55)',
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
      borderColor: 'rgba(30, 77, 107, 0.55)',
      backgroundColor: 'rgba(7, 12, 22, 0.72)',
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
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(9, 15, 27, 0.66)',
      overflow: 'hidden',
    },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 14,
      paddingVertical: 14,
      borderBottomWidth: StyleSheet.hairlineWidth,
      borderBottomColor: 'rgba(30, 77, 107, 0.45)',
    },
    rowPressed: {
      backgroundColor: 'rgba(0, 229, 255, 0.06)',
    },
    rowIcon: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 12,
      backgroundColor: 'rgba(0, 229, 255, 0.10)',
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.28)',
    },
    rowIconDanger: {
      backgroundColor: 'rgba(255, 77, 109, 0.10)',
      borderColor: 'rgba(255, 77, 109, 0.35)',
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
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(9, 15, 27, 0.66)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    cancelPressed: {
      backgroundColor: 'rgba(0, 229, 255, 0.07)',
    },
    cancelText: {
      color: colors.subtext,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 2.2,
    },
  });
