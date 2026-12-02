import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  createPack,
  deletePack,
  deleteSticker,
  getSharedPack,
  importSharedPack,
  reorderStickers,
  renamePack,
  setPackShare,
  type Sticker,
  type StickerPack,
} from '../stickers/api';
import { useStickerStore } from '../stickers/store';
import { canCreatePack, canSharePack, MAX_PACKS, MAX_STICKERS_PER_PACK } from '../stickers/model';
import { newId } from '../ids';
import { useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';

type Props = {
  navigation: any;
  route?: { params?: { token?: string } };
};

const PACK_ICONS = ['🙂', '🔥', '💖', '🐾', '🌈', '🎮', '🍕', '⚡'];

export default function StickerPacksScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const packs = useStickerStore(state => state.packs);
  const loading = useStickerStore(state => state.loading);
  const load = useStickerStore(state => state.load);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('');
  const [icon, setIcon] = useState(PACK_ICONS[0]);
  const [busy, setBusy] = useState<string | null>(null);
  const [renameTarget, setRenameTarget] = useState<StickerPack | null>(null);
  const [renameValue, setRenameValue] = useState('');
  const [packMenu, setPackMenu] = useState<StickerPack | null>(null);
  const [stickerMenu, setStickerMenu] = useState<{ sticker: Sticker; pack: StickerPack } | null>(null);
  const [share, setShare] = useState<{ pack: StickerPack; token: string } | null>(null);

  useEffect(() => {
    load(true).catch(() => {});
  }, [load]);

  // "livon://sticker-pack/<token>" opens the packs screen with a token.
  useEffect(() => {
    const token = route?.params?.token;
    if (!token) return;
    (async () => {
      setBusy('Opening pack…');
      try {
        const shared = await getSharedPack(token);
        if (!shared) {
          Alert.alert('Pack unavailable', 'This link is private or no longer shared.');
          return;
        }
        Alert.alert(
          `Add “${shared.pack.name}”?`,
          `${shared.stickers.length} sticker${shared.stickers.length === 1 ? '' : 's'} will be added to your packs.`,
          [
            { text: 'Not now', style: 'cancel' },
            {
              text: 'Add pack',
              onPress: async () => {
                try {
                  await importSharedPack(token);
                  await load(true);
                } catch (error: any) {
                  Alert.alert('Could not add pack', error?.message ?? 'Try again.');
                }
              },
            },
          ]
        );
      } finally {
        setBusy(null);
      }
    })();
  }, [route?.params?.token, load]);

  const total = useMemo(
    () => packs.reduce((sum, pack) => sum + pack.stickers.length, 0),
    [packs]
  );

  const onCreate = async () => {
    if (!canCreatePack(packs.length)) {
      Alert.alert('Pack limit', `You can keep up to ${MAX_PACKS} packs.`);
      return;
    }
    setBusy('Creating pack…');
    try {
      await createPack(name.trim() || 'New pack', icon);
      setName('');
      setCreateOpen(false);
      await load(true);
    } catch (error: any) {
      Alert.alert('Could not create pack', error?.message ?? 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const onRename = async () => {
    if (!renameTarget) return;
    setBusy('Renaming…');
    try {
      await renamePack(renameTarget.id, renameValue.trim() || renameTarget.name);
      setRenameTarget(null);
      await load(true);
    } catch (error: any) {
      Alert.alert('Could not rename', error?.message ?? 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const onDeletePack = (pack: StickerPack) => {
    if (pack.isDefault) {
      Alert.alert('My Stickers stays', 'The default pack cannot be deleted; rename it instead.');
      return;
    }
    Alert.alert('Delete pack?', `${pack.name} and its ${pack.stickers.length} stickers are removed.`, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setBusy('Deleting…');
          try {
            await deletePack(pack.id);
            await load(true);
          } catch (error: any) {
            Alert.alert('Could not delete', error?.message ?? 'Try again.');
          } finally {
            setBusy(null);
          }
        },
      },
    ]);
  };

  const onShare = async (pack: StickerPack) => {
    if (!pack.stickers.length) {
      Alert.alert('Nothing to share', 'Add a sticker first.');
      return;
    }
    if (!canSharePack(pack.name, pack.stickers.map(s => s.layers))) {
      Alert.alert(
        'This pack stays private',
        'It contains content that cannot be shared. Rename it or remove the sticker.'
      );
      return;
    }
    setBusy('Creating link…');
    try {
      const token = pack.shareToken ?? newId();
      if (!pack.shareToken) await setPackShare(pack.id, token, 'approved');
      setShare({ pack, token });
      await load(true);
    } catch (error: any) {
      Alert.alert('Could not share', error?.message ?? 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const sendShare = async () => {
    if (!share) return;
    const link = `livon://sticker-pack/${share.token}`;
    try {
      await Share.share({
        message: `Add my sticker pack “${share.pack.name}” on livOn:\n${link}`,
      });
    } catch {}
  };

  const stopSharing = async () => {
    if (!share) return;
    setBusy('Updating…');
    try {
      await setPackShare(share.pack.id, null);
      setShare(null);
      await load(true);
    } catch (error: any) {
      Alert.alert('Could not update', error?.message ?? 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const onDeleteSticker = (sticker: Sticker) => {
    Alert.alert('Delete sticker?', 'The file and its layers are removed for good.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Delete',
        style: 'destructive',
        onPress: async () => {
          setBusy('Deleting…');
          try {
            await deleteSticker(sticker);
            await load(true);
          } catch (error: any) {
            Alert.alert('Could not delete', error?.message ?? 'Try again.');
          } finally {
            setBusy(null);
            setStickerMenu(null);
          }
        },
      },
    ]);
  };

  const moveSticker = async (pack: StickerPack, sticker: Sticker, dir: -1 | 1) => {
    const ids = pack.stickers.map(s => s.id);
    const from = ids.indexOf(sticker.id);
    const to = from + dir;
    if (from < 0 || to < 0 || to >= ids.length) return;
    ids.splice(from, 1);
    ids.splice(to, 0, sticker.id);
    setStickerMenu(null);
    try {
      await reorderStickers(pack.id, ids);
      await load(true);
    } catch (error: any) {
      Alert.alert('Could not reorder', error?.message ?? 'Try again.');
    }
  };

  const openStudio = (pack?: StickerPack) => {
    if (pack && pack.stickers.length >= MAX_STICKERS_PER_PACK) {
      Alert.alert('Pack full', `A pack holds ${MAX_STICKERS_PER_PACK} stickers.`);
      return;
    }
    navigation.navigate('StickerStudio', { packId: pack?.id ?? packs[0]?.id });
  };

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable onPress={() => navigation.goBack()} hitSlop={10} style={styles.headerBtn} accessibilityLabel="Back">
          <Text style={styles.headerGlyph}>‹</Text>
        </Pressable>
        <View style={styles.headerTitles}>
          <Text style={styles.title}>My packs</Text>
          <Text style={styles.subtitle}>
            {packs.length} pack{packs.length === 1 ? '' : 's'} · {total} sticker
            {total === 1 ? '' : 's'}
          </Text>
        </View>
        <Pressable
          onPress={() => setCreateOpen(true)}
          style={styles.newBtn}
          accessibilityLabel="Create a new sticker pack">
          <Text style={styles.newText}>NEW PACK</Text>
        </Pressable>
      </View>

      <ScrollView contentContainerStyle={styles.scroll} showsVerticalScrollIndicator={false}>
        <Pressable style={styles.createSticker} onPress={() => openStudio()} accessibilityLabel="Create sticker">
          <Text style={styles.createPlus}>＋</Text>
          <View style={{ flex: 1 }}>
            <Text style={styles.createTitle}>Create sticker</Text>
            <Text style={styles.createSub}>Cut out a photo, add text and an outline</Text>
          </View>
          <Text style={styles.chevron}>›</Text>
        </Pressable>

        <Text style={styles.note}>Only use images you own or have permission to use.</Text>

        {loading && !packs.length ? (
          <ActivityIndicator color={colors.primaryText} style={{ marginTop: 30 }} />
        ) : null}

        {packs.map(pack => (
          <View key={pack.id} style={styles.pack}>
            <Pressable
              style={styles.packHead}
              onPress={() => setPackMenu(pack)}
              accessibilityLabel={`${pack.name}, ${pack.stickers.length} stickers`}>
              <View style={styles.packIcon}>
                <Text style={styles.packIconGlyph}>{pack.icon || '🙂'}</Text>
              </View>
              <View style={{ flex: 1 }}>
                <Text style={styles.packName}>{pack.name}</Text>
                <Text style={styles.packCount}>
                  {pack.stickers.length}/{MAX_STICKERS_PER_PACK}
                  {pack.isDefault ? ' · default' : ''}
                  {pack.shareToken ? ' · shared' : ''}
                </Text>
              </View>
              <Text style={styles.more}>•••</Text>
            </Pressable>

            <View style={styles.grid}>
              {pack.stickers.map(sticker => (
                <Pressable
                  key={sticker.id}
                  style={styles.cell}
                  onPress={() => setStickerMenu({ sticker, pack })}
                  accessibilityLabel="Sticker actions">
                  <Image source={{ uri: sticker.webpUrl }} style={styles.cellImage} resizeMode="contain" />
                </Pressable>
              ))}
              {pack.stickers.length < MAX_STICKERS_PER_PACK && (
                <Pressable
                  style={[styles.cell, styles.addCell]}
                  onPress={() => openStudio(pack)}
                  accessibilityLabel={`Add a sticker to ${pack.name}`}>
                  <Text style={styles.addGlyph}>＋</Text>
                </Pressable>
              )}
            </View>
          </View>
        ))}

        <View style={{ height: insets.bottom + 30 }} />
      </ScrollView>

      {!!busy && (
        <View style={styles.busy} pointerEvents="none">
          <ActivityIndicator color={colors.primaryText} />
          <Text style={styles.busyText}>{busy}</Text>
        </View>
      )}

      {/* New pack */}
      <Modal visible={createOpen} transparent animationType="fade" onRequestClose={() => setCreateOpen(false)}>
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>New pack</Text>
            <TextInput
              value={name}
              onChangeText={setName}
              placeholder="Pack name"
              placeholderTextColor={colors.iconMuted}
              style={styles.input}
              maxLength={40}
              autoFocus
              accessibilityLabel="Pack name"
            />
            <View style={styles.icons}>
              {PACK_ICONS.map(item => (
                <Pressable
                  key={item}
                  onPress={() => setIcon(item)}
                  style={[styles.iconChip, icon === item && styles.iconChipOn]}
                  accessibilityLabel={`Icon ${item}`}>
                  <Text style={styles.iconGlyph}>{item}</Text>
                </Pressable>
              ))}
            </View>
            <View style={styles.dialogActions}>
              <Pressable style={styles.secondary} onPress={() => setCreateOpen(false)}>
                <Text style={styles.secondaryText}>Cancel</Text>
              </Pressable>
              <Pressable style={styles.primary} onPress={onCreate}>
                <Text style={styles.primaryText}>Create</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Rename */}
      <Modal visible={!!renameTarget} transparent animationType="fade" onRequestClose={() => setRenameTarget(null)}>
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>Rename pack</Text>
            <TextInput
              value={renameValue}
              onChangeText={setRenameValue}
              style={styles.input}
              maxLength={40}
              autoFocus
              accessibilityLabel="New pack name"
            />
            <View style={styles.dialogActions}>
              <Pressable style={styles.secondary} onPress={() => setRenameTarget(null)}>
                <Text style={styles.secondaryText}>Cancel</Text>
              </Pressable>
              <Pressable style={styles.primary} onPress={onRename}>
                <Text style={styles.primaryText}>Save</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>

      {/* Pack actions */}
      <Modal visible={!!packMenu} transparent animationType="slide" onRequestClose={() => setPackMenu(null)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setPackMenu(null)}>
          <View style={[styles.actions, { paddingBottom: insets.bottom + 12 }]}>
            <Text style={styles.actionsTitle}>{packMenu?.name}</Text>
            <Pressable
              style={styles.actionRow}
              onPress={() => {
                setRenameValue(packMenu?.name ?? '');
                setRenameTarget(packMenu);
                setPackMenu(null);
              }}>
              <Text style={styles.actionGlyph}>✎</Text>
              <Text style={styles.actionText}>Rename pack</Text>
            </Pressable>
            <Pressable
              style={styles.actionRow}
              onPress={() => {
                const target = packMenu!;
                setPackMenu(null);
                onShare(target);
              }}>
              <Text style={styles.actionGlyph}>↗</Text>
              <Text style={styles.actionText}>
                {packMenu?.shareToken ? 'Share link' : 'Share pack'}
              </Text>
            </Pressable>
            <Pressable
              style={styles.actionRow}
              onPress={() => {
                const target = packMenu!;
                setPackMenu(null);
                openStudio(target);
              }}>
              <Text style={styles.actionGlyph}>＋</Text>
              <Text style={styles.actionText}>Create sticker here</Text>
            </Pressable>
            <Pressable
              style={styles.actionRow}
              onPress={() => {
                const target = packMenu!;
                setPackMenu(null);
                onDeletePack(target);
              }}>
              <Text style={[styles.actionGlyph, styles.danger]}>⌫</Text>
              <Text style={[styles.actionText, styles.danger]}>Delete pack</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      {/* Sticker actions */}
      <Modal visible={!!stickerMenu} transparent animationType="slide" onRequestClose={() => setStickerMenu(null)}>
        <Pressable style={styles.sheetBackdrop} onPress={() => setStickerMenu(null)}>
          <View style={[styles.actions, { paddingBottom: insets.bottom + 12 }]}>
            {!!stickerMenu && (
              <Image
                source={{ uri: stickerMenu.sticker.webpUrl }}
                style={styles.sheetPreview}
                resizeMode="contain"
              />
            )}
            <Pressable
              style={styles.actionRow}
              onPress={() => {
                const target = stickerMenu!;
                setStickerMenu(null);
                navigation.navigate('StickerStudio', { stickerId: target.sticker.id });
              }}>
              <Text style={styles.actionGlyph}>✎</Text>
              <Text style={styles.actionText}>Edit sticker</Text>
            </Pressable>
            <Pressable
              style={styles.actionRow}
              onPress={() => moveSticker(stickerMenu!.pack, stickerMenu!.sticker, -1)}>
              <Text style={styles.actionGlyph}>↑</Text>
              <Text style={styles.actionText}>Move earlier</Text>
            </Pressable>
            <Pressable
              style={styles.actionRow}
              onPress={() => moveSticker(stickerMenu!.pack, stickerMenu!.sticker, 1)}>
              <Text style={styles.actionGlyph}>↓</Text>
              <Text style={styles.actionText}>Move later</Text>
            </Pressable>
            <Pressable
              style={styles.actionRow}
              onPress={() => {
                const target = stickerMenu!.sticker;
                setStickerMenu(null);
                onDeleteSticker(target);
              }}>
              <Text style={[styles.actionGlyph, styles.danger]}>⌫</Text>
              <Text style={[styles.actionText, styles.danger]}>Delete sticker</Text>
            </Pressable>
          </View>
        </Pressable>
      </Modal>

      {/* Share link */}
      <Modal visible={!!share} transparent animationType="fade" onRequestClose={() => setShare(null)}>
        <View style={styles.backdrop}>
          <View style={styles.dialog}>
            <Text style={styles.dialogTitle}>Share “{share?.pack.name}”</Text>
            <Text style={styles.dialogBody}>
              Anyone with this link can add the pack. Their copy is theirs; removing the link stops
              new additions.
            </Text>
            <Text style={styles.link} numberOfLines={1}>
              livon://sticker-pack/{share?.token}
            </Text>
            <View style={styles.dialogActions}>
              <Pressable style={styles.secondary} onPress={stopSharing}>
                <Text style={styles.secondaryText}>Stop sharing</Text>
              </Pressable>
              <Pressable style={styles.primary} onPress={sendShare}>
                <Text style={styles.primaryText}>Send link</Text>
              </Pressable>
            </View>
          </View>
        </View>
      </Modal>
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    root: { flex: 1, backgroundColor: colors.background },
    header: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 6,
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    headerBtn: { width: 34, height: 34, alignItems: 'center', justifyContent: 'center' },
    headerGlyph: { color: colors.onSurface, fontSize: 26, marginTop: -4 },
    headerTitles: { flex: 1 },
    title: { color: colors.onSurface, fontSize: 22, fontWeight: '900', letterSpacing: -0.4 },
    subtitle: { color: colors.onSurfaceMuted, fontSize: 11.5, marginTop: 1 },
    newBtn: {
      borderWidth: 1,
      borderColor: colors.outline,
      paddingHorizontal: 12,
      height: 34,
      borderRadius: 11,
      justifyContent: 'center',
    },
    newText: { color: colors.primaryText, fontSize: 10.5, fontWeight: '800', letterSpacing: 1 },
    scroll: { paddingHorizontal: 16, paddingBottom: 20 },
    createSticker: {
      flexDirection: 'row',
      alignItems: 'center',
      gap: 12,
      backgroundColor: colors.surface,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.outline,
      padding: 14,
      marginTop: 4,
    },
    createPlus: { color: colors.primaryText, fontSize: 26, fontWeight: '700' },
    createTitle: { color: colors.onSurface, fontSize: 15, fontWeight: '800' },
    createSub: { color: colors.onSurfaceMuted, fontSize: 11.5, marginTop: 2 },
    chevron: { color: colors.iconMuted, fontSize: 22 },
    note: { color: colors.onSurfaceMuted, fontSize: 10.5, marginTop: 10, marginBottom: 4, lineHeight: 15 },
    pack: {
      marginTop: 14,
      backgroundColor: colors.surface,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.outline,
      padding: 12,
    },
    packHead: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    packIcon: {
      width: 36,
      height: 36,
      borderRadius: 11,
      backgroundColor: colors.surfaceAlt,
      alignItems: 'center',
      justifyContent: 'center',
    },
    packIconGlyph: { fontSize: 19 },
    packName: { color: colors.onSurface, fontSize: 15, fontWeight: '800' },
    packCount: { color: colors.onSurfaceMuted, fontSize: 11, marginTop: 1 },
    more: { color: colors.iconMuted, fontSize: 12, letterSpacing: 1.5, paddingHorizontal: 4 },
    grid: { flexDirection: 'row', flexWrap: 'wrap', marginTop: 10 },
    cell: {
      width: '25%',
      aspectRatio: 1,
      padding: 6,
      alignItems: 'center',
      justifyContent: 'center',
    },
    cellImage: { width: '100%', height: '100%' },
    addCell: { borderRadius: 14 },
    addGlyph: { color: colors.iconMuted, fontSize: 26 },
    busy: {
      position: 'absolute',
      left: 40,
      right: 40,
      top: '45%',
      backgroundColor: colors.surface,
      borderRadius: 16,
      paddingVertical: 14,
      alignItems: 'center',
      gap: 8,
      borderWidth: 1,
      borderColor: colors.outline,
    },
    busyText: { color: colors.onSurface, fontSize: 12.5 },
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(0,0,0,0.6)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 24,
    },
    dialog: {
      width: '100%',
      backgroundColor: colors.surface,
      borderRadius: 20,
      padding: 18,
      gap: 12,
      borderWidth: 1,
      borderColor: colors.outline,
    },
    dialogTitle: { color: colors.onSurface, fontSize: 17, fontWeight: '800' },
    dialogBody: { color: colors.onSurfaceMuted, fontSize: 12.5, lineHeight: 18 },
    input: {
      backgroundColor: colors.surfaceAlt,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.outline,
      color: colors.onSurface,
      paddingHorizontal: 12,
      height: 44,
      fontSize: 15,
    },
    icons: { flexDirection: 'row', flexWrap: 'wrap', gap: 8 },
    iconChip: {
      width: 42,
      height: 42,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: colors.surfaceAlt,
    },
    iconChipOn: { borderWidth: 2, borderColor: colors.primary },
    iconGlyph: { fontSize: 20 },
    dialogActions: { flexDirection: 'row', gap: 10, marginTop: 4 },
    secondary: {
      flex: 1,
      height: 44,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.outline,
      alignItems: 'center',
      justifyContent: 'center',
    },
    secondaryText: { color: colors.onSurface, fontWeight: '700', fontSize: 13.5 },
    primary: {
      flex: 1,
      height: 44,
      borderRadius: 12,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
    },
    primaryText: { color: colors.onPrimary, fontWeight: '800', fontSize: 13.5 },
    link: {
      color: colors.primaryText,
      fontSize: 11.5,
      backgroundColor: colors.surfaceAlt,
      borderRadius: 10,
      padding: 10,
    },
    sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.5)', justifyContent: 'flex-end' },
    actions: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      padding: 16,
      gap: 4,
    },
    actionsTitle: {
      color: colors.onSurfaceMuted,
      fontSize: 10.5,
      fontWeight: '800',
      letterSpacing: 1.2,
      marginBottom: 6,
    },
    actionRow: { flexDirection: 'row', alignItems: 'center', gap: 12, paddingVertical: 12 },
    actionGlyph: { color: colors.primaryText, fontSize: 18, width: 24, textAlign: 'center' },
    actionText: { color: colors.onSurface, fontSize: 15, fontWeight: '600' },
    danger: { color: colors.errorText },
    sheetPreview: { width: 96, height: 96, alignSelf: 'center', marginBottom: 8 },
  });
