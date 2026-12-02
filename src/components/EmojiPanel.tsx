import React, { useState } from 'react';
import { Image, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { useThemeColors, useThemedStyles, type ResolvedTheme, withAlpha } from '../theme';
import type { Sticker, StickerPack } from '../stickers/api';

/** Height of the grid area; the screen reserves this much list space. */
export const EMOJI_PANEL_HEIGHT = 300;

type Tab = 'emoji' | 'sticker';

type Section = { title: string; items: string[] };

const SECTIONS: Section[] = [
  {
    title: 'SMILIES',
    items: [
      '😀', '😃', '😄', '😁', '😆', '😅', '😂', '🤣',
      '🙂', '😉', '😊', '😇', '🥰', '😍', '🤩', '😘',
      '😋', '😛', '😜', '🤪', '🤗', '🤭', '🤫', '🤔',
      '😐', '😑', '😶', '😏', '😒', '🙄', '😬', '😌',
      '😔', '😪', '😴', '😷', '🤢', '😵', '🤯', '🥳',
      '😎', '🤓', '😕', '😟', '😮', '😲', '😳', '🥺',
      '😢', '😭', '😱', '😩', '😫', '🥱',
    ],
  },
  {
    title: 'GESTURES',
    items: [
      '👍', '👎', '👌', '✌️', '🤞', '🤟', '🤘', '🤙',
      '👈', '👉', '👆', '👇', '☝️', '✋', '🤚', '🖐️',
      '🖖', '👋', '🤝', '🙏', '💪', '🤳',
    ],
  },
  {
    title: 'HEARTS',
    items: [
      '❤️', '🧡', '💛', '💚', '💙', '💜', '🖤', '🤍',
      '🤎', '💔', '💕', '💞', '💓', '💗', '💖', '💘',
      '💝', '💯',
    ],
  },
  {
    title: 'FUN',
    items: [
      '🔥', '✨', '⭐', '🌟', '💫', '🎉', '🎊', '🎈',
      '🎁', '🏆', '🥇', '🎯', '🎵', '🎶', '🎸', '💃',
      '🕺', '🦄', '🌈', '🍕', '🍔', '🍟', '🍩', '☕',
    ],
  },
];

/**
 * Stickers are the big, bubble-less kind: one expressive emoji sent on its own.
 * The renderer in ChatRoomScreen draws a message that is only emoji at sticker
 * size with no bubble around it, so this list is the whole sticker pack.
 */
const STICKERS = [
  '😂', '🤣', '😅', '😭', '😍', '🥰',
  '😎', '🤩', '🤯', '🥳', '😴', '🤡',
  '💀', '👻', '😈', '🔥', '💯', '✨',
  '🎉', '💘', '💔', '🦄', '🌈', '🍕',
];

/**
 * True when a message is nothing but a few emoji — the sticker case. Written
 * with explicit ranges because Hermes does not reliably support the Unicode
 * property escapes (`\p{Extended_Pictographic}`) this would otherwise use.
 */
export function isStickerText(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  const chars = Array.from(trimmed);
  if (chars.length > 6) return false;
  return chars.every(ch => {
    if (/\s/.test(ch)) return true;
    const cp = ch.codePointAt(0) ?? 0;
    // ZWJ, variation selector and keycap combine into one glyph.
    if (cp === 0x200d || cp === 0xfe0f || cp === 0x20e3) return true;
    // Symbols and pictographs upward; no ASCII letters or digits get here.
    return cp >= 0x2190;
  });
}

type Props = {
  visible: boolean;
  /** Space the floating composer occupies at the bottom of the screen. */
  composerHeight: number;
  onEmoji: (emoji: string) => void;
  onBackspace: () => void;
  onSticker: (sticker: string) => void;
  onClose: () => void;
  /** The account's custom packs, shown above the built-in emoji stickers. */
  packs?: StickerPack[];
  /** A created sticker was tapped: send it as its own message. */
  onCustomSticker?: (sticker: Sticker) => void;
  /** "+" in the tray: open the studio. */
  onCreateSticker?: () => void;
  /** "Manage" in the tray: open My packs. */
  onOpenPacks?: () => void;
};

export default function EmojiPanel({
  visible,
  composerHeight,
  onEmoji,
  onBackspace,
  onSticker,
  onClose,
  packs = [],
  onCustomSticker,
  onCreateSticker,
  onOpenPacks,
}: Props) {
  const styles = useThemedStyles(makeStyles);
  const [tab, setTab] = useState<Tab>('emoji');

  if (!visible) return null;

  return (
    <View style={[styles.panel, { height: EMOJI_PANEL_HEIGHT, bottom: composerHeight }]}>
      <View style={styles.inner}>
        <View style={styles.tabs}>
          <Pressable
            onPress={() => setTab('emoji')}
            style={[styles.tab, tab === 'emoji' && styles.tabActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === 'emoji' }}>
            <Text style={[styles.tabText, tab === 'emoji' && styles.tabTextActive]}>EMOJI</Text>
          </Pressable>
          <Pressable
            onPress={() => setTab('sticker')}
            style={[styles.tab, tab === 'sticker' && styles.tabActive]}
            accessibilityRole="tab"
            accessibilityState={{ selected: tab === 'sticker' }}>
            <Text style={[styles.tabText, tab === 'sticker' && styles.tabTextActive]}>
              STICKERS
            </Text>
          </Pressable>
          <View style={styles.tabsSpacer} />
          {tab === 'emoji' ? (
            <Pressable
              onPress={onBackspace}
              style={styles.tabButton}
              accessibilityLabel="Delete last character">
              <Text style={styles.tabButtonGlyph}>⌫</Text>
            </Pressable>
          ) : null}
          <Pressable
            onPress={onClose}
            style={styles.tabButton}
            accessibilityLabel="Close emoji and stickers">
            <Text style={styles.tabButtonGlyph}>⌨</Text>
          </Pressable>
        </View>

        {tab === 'emoji' ? (
          <ScrollView
            style={styles.scroll}
            keyboardShouldPersistTaps="always"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}>
            {SECTIONS.map(section => (
              <View key={section.title}>
                <Text style={styles.sectionLabel}>{section.title}</Text>
                <View style={styles.grid}>
                  {section.items.map(emoji => (
                    <Pressable
                      key={emoji}
                      onPress={() => onEmoji(emoji)}
                      style={({ pressed }) => [styles.cell, pressed && styles.cellPressed]}
                      accessibilityLabel={`Emoji ${emoji}`}>
                      <Text style={styles.cellGlyph}>{emoji}</Text>
                    </Pressable>
                  ))}
                </View>
              </View>
            ))}
          </ScrollView>
        ) : (
          <ScrollView
            style={styles.scroll}
            keyboardShouldPersistTaps="always"
            showsVerticalScrollIndicator={false}
            contentContainerStyle={styles.scrollContent}>
            <View style={styles.packTools}>
              <Text style={[styles.sectionLabel, styles.packToolsLabel]}>MY PACKS</Text>
              {!!onOpenPacks && (
                <Pressable
                  onPress={onOpenPacks}
                  style={styles.packAction}
                  accessibilityLabel="Manage sticker packs">
                  <Text style={styles.packActionText}>MANAGE</Text>
                </Pressable>
              )}
              {!!onCreateSticker && (
                <Pressable
                  onPress={onCreateSticker}
                  style={styles.packCreate}
                  accessibilityLabel="Create a sticker">
                  <Text style={styles.packCreateText}>＋ CREATE</Text>
                </Pressable>
              )}
            </View>

            {packs.length === 0 && (
              <Pressable
                style={styles.emptyPacks}
                onPress={onCreateSticker}
                accessibilityLabel="Create your first sticker">
                <Text style={styles.emptyGlyph}>＋</Text>
                <Text style={styles.emptyText}>
                  Your stickers live here. Cut one out from a photo.
                </Text>
              </Pressable>
            )}

            {packs.map(pack => (
              <View key={pack.id}>
                <Text style={styles.sectionLabel}>
                  {pack.icon ? `${pack.icon} ` : ''}
                  {pack.name.toUpperCase()}
                </Text>
                <View style={styles.stickerGrid}>
                  {pack.stickers.map(sticker => (
                    <Pressable
                      key={sticker.id}
                      onPress={() => onCustomSticker?.(sticker)}
                      style={({ pressed }) => [styles.stickerCell, pressed && styles.cellPressed]}
                      accessibilityLabel="Send sticker">
                      <Image
                        source={{ uri: sticker.webpUrl }}
                        style={styles.customSticker}
                        resizeMode="contain"
                      />
                    </Pressable>
                  ))}
                  {!!onCreateSticker && pack.stickers.length < 30 && (
                    <Pressable
                      onPress={onCreateSticker}
                      style={styles.stickerCell}
                      accessibilityLabel={`Add a sticker to ${pack.name}`}>
                      <Text style={styles.addStickerGlyph}>＋</Text>
                    </Pressable>
                  )}
                </View>
              </View>
            ))}

            <Text style={styles.sectionLabel}>QUICK EMOJI</Text>
            <View style={styles.stickerGrid}>
              {STICKERS.map(sticker => (
                <Pressable
                  key={sticker}
                  onPress={() => onSticker(sticker)}
                  style={({ pressed }) => [
                    styles.stickerCell,
                    pressed && styles.cellPressed,
                  ]}
                  accessibilityLabel={`Send sticker ${sticker}`}>
                  <Text style={styles.stickerGlyph}>{sticker}</Text>
                </Pressable>
              ))}
            </View>
          </ScrollView>
        )}
      </View>
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    panel: {
      position: 'absolute',
      left: 0,
      right: 0,
      backgroundColor: colors.chatBar,
      borderTopWidth: 1,
      borderTopColor: colors.outline,
    },
    inner: { flex: 1 },
    scroll: { flex: 1 },
    tabs: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingHorizontal: 12,
      paddingTop: 8,
      paddingBottom: 6,
    },
    tabsSpacer: { flex: 1 },
    tab: {
      paddingHorizontal: 12,
      paddingVertical: 6,
      borderRadius: 12,
      marginRight: 6,
    },
    tabActive: { backgroundColor: withAlpha(colors.primary, 0.14) },
    tabText: {
      color: colors.onSurfaceMuted,
      fontSize: 10.5,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    tabTextActive: { color: colors.primaryText },
    tabButton: {
      width: 34,
      height: 30,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 4,
      borderWidth: 1,
      borderColor: colors.outline,
    },
    tabButtonGlyph: { color: colors.onSurfaceMuted, fontSize: 15 },
    scrollContent: { paddingHorizontal: 8, paddingBottom: 8 },
    sectionLabel: {
      color: colors.onSurfaceMuted,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.4,
      marginTop: 8,
      marginBottom: 4,
      marginLeft: 4,
    },
    grid: { flexDirection: 'row', flexWrap: 'wrap' },
    cell: {
      width: '12.5%',
      height: 40,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 10,
    },
    cellPressed: { backgroundColor: withAlpha(colors.primary, 0.16) },
    cellGlyph: { fontSize: 25 },
    stickerGrid: { flexDirection: 'row', flexWrap: 'wrap' },
    stickerCell: {
      width: '16.66%',
      aspectRatio: 1,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 14,
    },
    stickerGlyph: { fontSize: 44 },
    customSticker: { width: '82%', height: '82%' },
    addStickerGlyph: { fontSize: 28, color: colors.iconMuted },
    packTools: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      marginTop: 8,
      marginBottom: 2,
      paddingHorizontal: 4,
    },
    packToolsLabel: { marginTop: 0, marginBottom: 0, marginLeft: 0, flex: 1 },
    packAction: {
      borderWidth: 1,
      borderColor: colors.outline,
      borderRadius: 9,
      paddingHorizontal: 9,
      paddingVertical: 5,
    },
    packActionText: {
      color: colors.onSurfaceMuted,
      fontSize: 9.5,
      fontWeight: '800',
      letterSpacing: 0.9,
    },
    packCreate: {
      backgroundColor: withAlpha(colors.primary, 0.16),
      borderRadius: 9,
      paddingHorizontal: 10,
      paddingVertical: 6,
    },
    packCreateText: { color: colors.primaryText, fontSize: 9.5, fontWeight: '800', letterSpacing: 0.7 },
    emptyPacks: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 10,
      borderWidth: 1,
      borderColor: colors.outline,
      borderRadius: 12,
      padding: 10,
      marginTop: 6,
      marginBottom: 2,
    },
    emptyGlyph: { color: colors.primaryText, fontSize: 22, fontWeight: '700' },
    emptyText: { flex: 1, color: colors.onSurfaceMuted, fontSize: 11.5, lineHeight: 16 },
  });
