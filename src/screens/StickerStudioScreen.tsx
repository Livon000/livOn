import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { WebView } from 'react-native-webview';
import { NativeModules } from 'react-native';
import { readFileBase64 } from '../audio';
import { pickAudio, pickMedia, pickerErrorText, storageObjectUrl, uploadFile } from '../media';
import { useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { EDITOR_HTML } from '../stickers/editorHtml';
import {
  getSticker,
  saveSticker,
  updateSticker,
  writeStickerFile,
  type Sticker,
  type StickerDoc,
} from '../stickers/api';
import { useStickerStore } from '../stickers/store';
import {
  clearDraft,
  loadDraft,
  rememberPack,
  saveDraft,
  type StudioDraft,
} from '../stickers/prefs';
import { ANIMATED_LIMIT_BYTES, formatBytes, STATIC_LIMIT_BYTES } from '../stickers/model';
import { api } from '../api';
import { supabase } from '../supabase';

type Params = {
  chatId?: string;
  packId?: string;
  stickerId?: string;
  imageUri?: string;
};

type ExportResult = {
  /** `data:image/...;base64,...` */
  base64: string;
  bytes: number;
  width: number;
  height: number;
  quality: number;
  format: string;
  fits: boolean;
  layers: StickerDoc;
};

type Props = {
  navigation: any;
  route: { params?: Params };
};

const Native: any = NativeModules.LivonMedia;

/** Photos come back as a file path; pasted images already are data URLs. */
async function toDataUrl(uri: string): Promise<string> {
  if (uri.startsWith('data:')) return uri;
  if (uri.startsWith('file://') || uri.startsWith('/')) {
    const base64 = await readFileBase64(uri);
    const ext = (uri.split('.').pop() || 'jpg').toLowerCase();
    const mime = ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : 'image/jpeg';
    return `data:${mime};base64,${base64}`;
  }
  const response = await fetch(uri);
  const blob = await response.blob();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(new Error('Could not read that image.'));
    reader.readAsDataURL(blob);
  });
}

/** The original upload, so a sticker can be reopened from its layers later. */
async function originalDataUrl(path: string | null): Promise<string | null> {
  if (!path) return null;
  try {
    const { data, error } = await supabase.storage
      .from('sticker-originals')
      .createSignedUrl(path, 600);
    if (error || !data?.signedUrl) return null;
    return await toDataUrl(data.signedUrl);
  } catch {
    return null;
  }
}

export default function StickerStudioScreen({ navigation, route }: Props) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const params = route.params ?? {};

  const packs = useStickerStore(state => state.packs);
  const loadPacks = useStickerStore(state => state.load);

  const webRef = useRef<any>(null);
  const editorReady = useRef(false);
  const imageRef = useRef<string | null>(null);
  const draftKey = useRef(params.stickerId ?? `new-${params.chatId ?? 'library'}`);
  const draftFile = useRef<string | null>(null);
  const draftMime = useRef('image/jpeg');

  const [image, setImage] = useState<string | null>(null);
  const [editing, setEditing] = useState<Sticker | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [result, setResult] = useState<ExportResult | null>(null);
  const [resultOpen, setResultOpen] = useState(false);
  const [packId, setPackId] = useState<string | null>(params.packId ?? null);
  const [canUndo, setCanUndo] = useState(false);
  const [canRedo, setCanRedo] = useState(false);
  const [layerCount, setLayerCount] = useState(0);
  const [restoredDraft, setRestoredDraft] = useState(false);
  const animation = useRef<{ frames: string[]; durationMs: number; fps: number } | null>(null);
  const [soundUrl, setSoundUrl] = useState<string | null>(editing?.audioPath ?? null);
  const [soundBusy, setSoundBusy] = useState(false);
  const [ready, setReady] = useState(false);

  const defaultPack = useMemo(
    () => packs.find(p => p.isDefault)?.id ?? packs[0]?.id ?? null,
    [packs]
  );

  useEffect(() => {
    loadPacks().catch(() => {});
  }, [loadPacks]);

  useEffect(() => {
    if (!packId && defaultPack) setPackId(defaultPack);
  }, [defaultPack, packId]);

  /** Push an image (plus any saved document) into the canvas. */
  const loadIntoEditor = useCallback(
    (
      dataUrl: string,
      draft?: StudioDraft | null,
      anim?: { frames: string[]; durationMs: number; fps: number } | null
    ) => {
    imageRef.current = dataUrl;
    setImage(dataUrl);
    animation.current = anim ?? null;
    const payload = JSON.stringify({
      image: dataUrl,
      frames: anim?.frames,
      durationMs: anim?.durationMs,
      fps: anim?.fps,
      layers: (draft?.layers as any)?.layers ?? (draft?.layers as any) ?? [],
      mask: draft?.mask ?? (draft?.layers as any)?.mask,
      frame: draft?.frame ?? (draft?.layers as any)?.frame,
      outline: draft?.outline ?? (draft?.layers as any)?.outline,
    });
    webRef.current?.injectJavaScript(
      `window.LIVON && window.LIVON.load(${payload}); true;`
    );
    },
    []
  );

  // Re-open an existing sticker: original photo first, saved canvas second.
  useEffect(() => {
    if (!params.stickerId) return;
    let alive = true;
    (async () => {
      setBusy('Opening sticker…');
      try {
        const sticker = await getSticker(params.stickerId!);
        if (!alive || !sticker) return;
        setEditing(sticker);
        setPackId(sticker.packId);
        const doc = sticker.layers;
        const source = (await originalDataUrl(sticker.originalPath)) ?? sticker.webpUrl;
        const dataUrl = await toDataUrl(source);
        if (!alive) return;
        draftFile.current = await writeStickerFile(dataUrl, 'jpg').catch(() => null);
        loadIntoEditor(dataUrl, {
          layers: doc,
          mask: doc.mask,
          frame: doc.frame,
          outline: doc.outline,
          savedAt: Date.now(),
        });
      } catch (error) {
        Alert.alert('Sticker', error instanceof Error ? error.message : 'Could not open it.');
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [params.stickerId, loadIntoEditor]);

  // A draft from last time, restored without the user asking twice.
  useEffect(() => {
    if (params.stickerId || params.imageUri) return;
    let alive = true;
    (async () => {
      const draft = await loadDraft(draftKey.current);
      if (!alive || !draft?.image) return;
      try {
        const base64 = await readFileBase64(draft.image);
        const dataUrl = `data:${draft.imageMime ?? 'image/jpeg'};base64,${base64}`;
        if (!alive) return;
        draftFile.current = draft.image;
        draftMime.current = draft.imageMime ?? 'image/jpeg';
        setRestoredDraft(true);
        loadIntoEditor(dataUrl, draft);
      } catch {
        // A missing cache file just means there is no draft to restore.
      }
    })();
    return () => {
      alive = false;
    };
  }, [params.stickerId, params.imageUri, loadIntoEditor]);

  // An image handed over by the chat ("Make sticker" on a photo).
  useEffect(() => {
    if (!params.imageUri) return;
    let alive = true;
    (async () => {
      setBusy('Preparing photo…');
      try {
        const dataUrl = await toDataUrl(params.imageUri!);
        if (!alive) return;
        draftFile.current = await writeStickerFile(dataUrl, 'jpg').catch(() => null);
        loadIntoEditor(dataUrl, null);
      } catch (error) {
        Alert.alert('Sticker', error instanceof Error ? error.message : 'Could not load it.');
      } finally {
        if (alive) setBusy(null);
      }
    })();
    return () => {
      alive = false;
    };
  }, [params.imageUri, loadIntoEditor]);

  const send = (js: string) => webRef.current?.injectJavaScript(`${js}; true;`);

  const onMessage = useCallback((event: any) => {
    let msg: any;
    try {
      msg = JSON.parse(event.nativeEvent.data);
    } catch {
      return;
    }
    if (msg.type === 'ready') {
      editorReady.current = true;
      setReady(true);
      return;
    }
    if (msg.type === 'pick') {
      const source = msg.payload?.source;
      if (source === 'clipboard') pasteImage();
      else if (source === 'clip') pickClip();
      else pickSource(source === 'camera' ? 'camera' : 'library');
      return;
    }
    if (msg.type === 'encoding') {
      setExporting(true);
      return;
    }
    if (msg.type === 'state') {
      setCanUndo(!!msg.payload?.canUndo);
      setCanRedo(!!msg.payload?.canRedo);
      setLayerCount((msg.payload?.layers ?? []).length);
      return;
    }
    if (msg.type === 'draft') {
      const payload = msg.payload ?? {};
      saveDraft(draftKey.current, {
        image: draftFile.current ?? undefined,
        imageMime: draftMime.current,
        layers: payload.layers,
        mask: payload.mask,
        frame: payload.frame,
        outline: payload.outline,
        savedAt: Date.now(),
      }).catch(() => {});
      return;
    }
    if (msg.type === 'exported') {
      setResult(msg.payload as ExportResult);
      setResultOpen(true);
      setExporting(false);
      return;
    }
    if (msg.type === 'error') {
      setExporting(false);
      Alert.alert('Sticker studio', msg.payload?.message ?? 'Something went wrong.');
    }
  }, []);

  const pickSource = async (source: 'library' | 'camera') => {
    try {
      const picked = await pickMedia('image', source);
      if (!picked) return;
      if (/gif/i.test(picked.mime) || picked.uri.toLowerCase().endsWith('.gif')) {
        await makeAnimation(picked.uri);
        return;
      }
      setBusy('Opening photo…');
      const dataUrl = await toDataUrl(picked.uri);
      draftFile.current = await writeStickerFile(dataUrl, 'jpg').catch(() => null);
      draftMime.current = 'image/jpeg';
      loadIntoEditor(dataUrl, null);
    } catch (error: any) {
      Alert.alert('Sticker', pickerErrorText(error?.code ?? '', error?.message));
    } finally {
      setBusy(null);
    }
  };

  /** Up to three seconds of a video/GIF, sampled into editor frames. */
  const makeAnimation = async (uri: string) => {
    setBusy('Reading frames…');
    try {
      const result = await Native?.stickerFrames?.(uri, 3000, 10, 512);
      if (!result?.frames?.length) throw new Error('No frames could be read.');
      if (result.frames.length < 2) throw new Error('That clip is too short to animate.');
      const frames = result.frames.map((b64: string) => `data:image/jpeg;base64,${b64}`);
      draftMime.current = 'image/jpeg';
      draftFile.current = await writeStickerFile(frames[0], 'jpg').catch(() => null);
      loadIntoEditor(frames[0], null, {
        frames,
        durationMs: Math.min(3000, result.durationMs || 3000),
        fps: result.fps || 10,
      });
    } catch (error: any) {
      Alert.alert('Sticker', error?.message ?? 'Could not read that clip.');
    } finally {
      setBusy(null);
    }
  };

  const pickClip = async () => {
    try {
      const picked = await pickMedia('video', 'library');
      if (!picked) return;
      if (picked.durationMs > 3200) {
        Alert.alert('Too long', 'Animated stickers can be up to 3 seconds.');
        return;
      }
      await makeAnimation(picked.uri);
    } catch (error: any) {
      Alert.alert('Sticker', pickerErrorText(error?.code ?? '', error?.message));
    }
  };

  const pasteImage = async () => {
    try {
      const pasted = await Native?.pasteImage?.();
      if (!pasted?.dataUrl) {
        Alert.alert('Nothing to paste', 'Copy an image first, then try again.');
        return;
      }
      draftMime.current = pasted.mime ?? 'image/png';
      draftFile.current = await writeStickerFile(pasted.dataUrl, 'png').catch(() => null);
      loadIntoEditor(pasted.dataUrl, null);
    } catch {
      Alert.alert('Sticker', 'Could not read the clipboard.');
    }
  };

  const exportSticker = () => {
    if (!imageRef.current) return;
    setExporting(true);
    send('window.LIVON.exportSticker()');
  };

  const persist = async (): Promise<Sticker | null> => {
    const payload = result;
    if (!payload) return null;
    if (!packId) {
      Alert.alert('Pick a pack', 'Create a pack first so the sticker has a home.');
      return null;
    }
    if (!payload.fits) {
      Alert.alert(
        'Too big to save',
        `This sticker is ${formatBytes(payload.bytes)}. The limit is ${formatBytes(
          STATIC_LIMIT_BYTES
        )}. Try fewer details or a simpler background.`
      );
      return null;
    }
    setBusy(editing ? 'Updating sticker…' : 'Saving sticker…');
    try {
      const kind = (payload as any).kind === 'animated' ? 'animated' : 'static';
      const durationMs = kind === 'animated' ? (payload as any).durationMs ?? 3000 : null;
      const saved = editing
        ? await updateSticker(editing.id, {
            webpDataUrl: payload.base64,
            layers: payload.layers,
            sizeBytes: payload.bytes,
            kind,
            durationMs,
            audioPath: soundUrl,
          })
        : await saveSticker({
            packId,
            kind,
            webpDataUrl: payload.base64,
            originalDataUrl: kind === 'static' ? imageRef.current : animation.current?.frames[0] ?? null,
            layers: payload.layers,
            sizeBytes: payload.bytes,
            width: payload.width,
            height: payload.height,
            durationMs,
            audioPath: soundUrl,
          });
      await rememberPack(packId);
      await clearDraft(draftKey.current);
      await loadPacks(true);
      return saved;
    } catch (error: any) {
      Alert.alert('Could not save', error?.message ?? 'Try again.');
      return null;
    } finally {
      setBusy(null);
    }
  };

  /** One short sound, uploaded where chat media lives so a recipient can hear it. */
  const attachSound = async () => {
    if (soundUrl) {
      setSoundUrl(null);
      return;
    }
    try {
      const track = await pickAudio();
      if (!track) return;
      setSoundBusy(true);
      const { data } = await supabase.auth.getUser();
      const ext = (track.name?.split('.').pop() || 'm4a').toLowerCase().replace(/[^a-z0-9]/g, '');
      const path = `${data.user?.id ?? 'anon'}/sticker-audio/${Date.now()}.${ext}`;
      await uploadFile(storageObjectUrl('media', path), track.path, track.mime || 'audio/mp4');
      setSoundUrl(storageObjectUrl('media', path));
    } catch (error: any) {
      Alert.alert('Sound', error?.message ?? 'Could not attach that sound.');
    } finally {
      setSoundBusy(false);
    }
  };

  const saveOnly = async () => {
    const saved = await persist();
    if (!saved) return;
    setResultOpen(false);
    navigation.goBack();
  };

  const saveAndSend = async () => {
    const saved = await persist();
    if (!saved) return;
    setBusy('Sending…');
    try {
      await api.sendStickerMessage(params.chatId ?? '', saved);
      setResultOpen(false);
      navigation.goBack();
    } catch (error: any) {
      Alert.alert('Could not send', error?.message ?? 'Try again.');
    } finally {
      setBusy(null);
    }
  };

  const close = () => navigation.goBack();

  return (
    <View style={[styles.root, { paddingTop: insets.top }]}>
      <View style={styles.header}>
        <Pressable
          onPress={close}
          hitSlop={10}
          style={styles.headerBtn}
          accessibilityLabel="Close sticker studio">
          <Text style={styles.headerGlyph}>✕</Text>
        </Pressable>
        <View style={styles.headerTitleWrap}>
          <Text style={styles.headerTitle}>{editing ? 'Edit sticker' : 'Create sticker'}</Text>
          <Text style={styles.headerSub}>
            {layerCount ? `${layerCount} layer${layerCount === 1 ? '' : 's'}` : '512 × 512 · WebP'}
          </Text>
        </View>
        <Pressable
          onPress={() => {
            setResultOpen(false);
            send('window.LIVON.openSources()');
          }}
          hitSlop={8}
          style={styles.headerBtn}
          accessibilityLabel="Choose a different photo, video or GIF">
          <Text style={styles.headerGlyph}>＋</Text>
        </Pressable>
        <Pressable
          onPress={() => send('window.LIVON.undo()')}
          disabled={!canUndo}
          hitSlop={8}
          style={[styles.headerBtn, !canUndo && styles.headerBtnOff]}
          accessibilityLabel="Undo">
          <Text style={styles.headerGlyph}>↺</Text>
        </Pressable>
        <Pressable
          onPress={() => send('window.LIVON.redo()')}
          disabled={!canRedo}
          hitSlop={8}
          style={[styles.headerBtn, !canRedo && styles.headerBtnOff]}
          accessibilityLabel="Redo">
          <Text style={styles.headerGlyph}>↻</Text>
        </Pressable>
        <Pressable
          onPress={exportSticker}
          disabled={exporting || !image}
          style={[styles.nextBtn, (!image || exporting) && styles.nextBtnOff]}
          accessibilityLabel="Preview and save sticker">
          {exporting ? (
            <ActivityIndicator color={colors.onPrimary} />
          ) : (
            <Text style={styles.nextText}>NEXT</Text>
          )}
        </Pressable>
      </View>

      <WebView
        ref={webRef}
        source={{ html: EDITOR_HTML }}
        originWhitelist={['*']}
        javaScriptEnabled
        domStorageEnabled
        allowFileAccess
        allowUniversalAccessFromFileURLs
        setSupportMultipleWindows={false}
        onMessage={onMessage}
        style={styles.web}
        containerStyle={styles.webContainer}
        androidLayerType="hardware"
      />

      {!ready && (
        <View style={styles.loading} pointerEvents="none">
          <ActivityIndicator color={colors.primaryText} />
        </View>
      )}

      {!!restoredDraft && (
        <View style={styles.draftPill} pointerEvents="none">
          <Text style={styles.draftNote}>Draft restored</Text>
        </View>
      )}

      {!!busy && (
        <View style={styles.busy} pointerEvents="none">
          <ActivityIndicator color={colors.primaryText} />
          <Text style={styles.busyText}>{busy}</Text>
        </View>
      )}

      <Modal visible={resultOpen} transparent animationType="slide" onRequestClose={() => setResultOpen(false)}>
        <View style={styles.sheetBackdrop}>
          <View style={[styles.resultSheet, { paddingBottom: insets.bottom + 14 }]}>
            <View style={styles.resultHead}>
              <Text style={styles.resultTitle}>Sticker ready</Text>
              <Pressable onPress={() => setResultOpen(false)} hitSlop={10} accessibilityLabel="Keep editing">
                <Text style={styles.resultClose}>✕</Text>
              </Pressable>
            </View>
            {result && (
              <>
                <View style={styles.previewRow}>
                  <View style={styles.previewBox}>
                    <Image source={{ uri: result.base64 }} style={styles.preview} resizeMode="contain" />
                  </View>
                  <View style={styles.resultMeta}>
                    <Text style={styles.resultSize}>{formatBytes(result.bytes)}</Text>
                    <TouchableOpacity
                      onPress={attachSound}
                      disabled={soundBusy}
                      style={[styles.soundBtn, soundUrl && styles.soundBtnOn]}
                      accessibilityRole="button"
                      accessibilityLabel={soundUrl ? 'Remove sticker sound' : 'Add a sound to this sticker'}
                    >
                      <Text style={styles.soundBtnText}>
                        {soundBusy ? 'Adding sound…' : soundUrl ? '🔊 Sound attached · remove' : '🔊 Add sound (optional)'}
                      </Text>
                    </TouchableOpacity>

                    <Text style={styles.resultDim}>
                      {result.width} × {result.height} ·{' '}
                      {result.format === 'image/webp' ? 'WebP' : 'PNG'}
                      {(result as any).kind === 'animated'
                        ? ` · ${Math.round(((result as any).durationMs ?? 3000) / 100) / 10}s · ${
                            (result as any).frames
                          } frames`
                        : ''}
                    </Text>
                    <Text style={[styles.resultFit, !result.fits && styles.resultFitBad]}>
                      {result.fits
                        ? `Under ${formatBytes(
                            (result as any).kind === 'animated'
                              ? ANIMATED_LIMIT_BYTES
                              : STATIC_LIMIT_BYTES
                          )}`
                        : 'Over the size limit'}
                    </Text>
                    <Text style={styles.resultNote}>Transparent background · padding applied</Text>
                  </View>
                </View>

                <Text style={styles.packHeading}>SAVE TO</Text>
                <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.packRow}>
                  {packs.map(pack => (
                    <Pressable
                      key={pack.id}
                      onPress={() => setPackId(pack.id)}
                      style={[styles.packChip, packId === pack.id && styles.packChipOn]}
                      accessibilityLabel={`Save to ${pack.name}`}>
                      <Text style={[styles.packChipText, packId === pack.id && styles.packChipTextOn]}>
                        {pack.icon ? `${pack.icon} ` : ''}
                        {pack.name}
                      </Text>
                    </Pressable>
                  ))}
                </ScrollView>

                <Text style={styles.note}>Only use images you own or have permission to use.</Text>

                {!!params.chatId && (
                  <Pressable style={styles.primaryBtn} onPress={saveAndSend} accessibilityLabel="Save and send sticker">
                    <Text style={styles.primaryText}>Save & send</Text>
                  </Pressable>
                )}
                <Pressable style={styles.secondaryBtn} onPress={saveOnly} accessibilityLabel="Save sticker to pack">
                  <Text style={styles.secondaryText}>{editing ? 'Save changes' : 'Save to pack'}</Text>
                </Pressable>
              </>
            )}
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
      gap: 4,
      paddingHorizontal: 10,
      paddingVertical: 8,
      borderBottomWidth: 1,
      borderBottomColor: colors.outline,
    },
    headerBtn: {
      width: 36,
      height: 36,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
    },
    headerBtnOff: { opacity: 0.35 },
    headerGlyph: { color: colors.onSurface, fontSize: 18, fontWeight: '700' },
    headerTitleWrap: { flex: 1, marginLeft: 4 },
    headerTitle: { color: colors.onSurface, fontSize: 16, fontWeight: '800' },
    headerSub: { color: colors.onSurfaceMuted, fontSize: 11, marginTop: 1 },
    nextBtn: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingHorizontal: 16,
      height: 36,
      alignItems: 'center',
      justifyContent: 'center',
      marginLeft: 4,
    },
    nextBtnOff: { opacity: 0.4 },
    nextText: { color: colors.onPrimary, fontWeight: '800', fontSize: 12, letterSpacing: 0.8 },
    webContainer: { flex: 1, backgroundColor: colors.background },
    web: { flex: 1, backgroundColor: colors.background },
    loading: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      alignItems: 'center',
      justifyContent: 'center',
    },
    sourceSheet: {
      position: 'absolute',
      left: 16,
      right: 16,
      top: '34%',
      backgroundColor: colors.surface,
      borderRadius: 20,
      padding: 18,
      borderWidth: 1,
      borderColor: colors.outline,
      gap: 12,
    },
    sourceTitle: { color: colors.onSurface, fontSize: 17, fontWeight: '800' },
    sourceRow: { flexDirection: 'row', gap: 10 },
    sourceBtn: {
      flex: 1,
      backgroundColor: colors.surfaceAlt,
      borderRadius: 14,
      paddingVertical: 16,
      alignItems: 'center',
      gap: 6,
      borderWidth: 1,
      borderColor: colors.outline,
    },
    sourceGlyph: { fontSize: 24 },
    sourceLabel: { color: colors.onSurface, fontSize: 12, fontWeight: '700' },
    note: { color: colors.onSurfaceMuted, fontSize: 11, lineHeight: 16 },
    draftPill: {
      position: 'absolute',
      top: 8,
      left: 0,
      right: 0,
      alignItems: 'center',
    },
    draftNote: {
      color: colors.primaryText,
      fontSize: 11,
      fontWeight: '700',
      backgroundColor: colors.surface,
      paddingHorizontal: 10,
      paddingVertical: 5,
      borderRadius: 10,
    },
    busy: {
      position: 'absolute',
      left: 40,
      right: 40,
      top: '44%',
      backgroundColor: colors.surface,
      borderRadius: 16,
      padding: 16,
      alignItems: 'center',
      gap: 8,
      borderWidth: 1,
      borderColor: colors.outline,
    },
    busyText: { color: colors.onSurface, fontSize: 12.5 },
    sheetBackdrop: { flex: 1, backgroundColor: 'rgba(0,0,0,0.55)', justifyContent: 'flex-end' },
    resultSheet: {
      backgroundColor: colors.surface,
      borderTopLeftRadius: 22,
      borderTopRightRadius: 22,
      padding: 18,
      gap: 10,
      borderTopWidth: 1,
      borderColor: colors.outline,
    },
    resultHead: { flexDirection: 'row', alignItems: 'center' },
    resultTitle: { flex: 1, color: colors.onSurface, fontSize: 17, fontWeight: '800' },
    resultClose: { color: colors.onSurfaceMuted, fontSize: 17, padding: 4 },
    previewRow: { flexDirection: 'row', gap: 14, alignItems: 'center' },
    previewBox: {
      width: 132,
      height: 132,
      borderRadius: 16,
      backgroundColor: 'rgba(255,255,255,0.06)',
      borderWidth: 1,
      borderColor: colors.outline,
      overflow: 'hidden',
    },
    preview: { width: '100%', height: '100%' },
    resultMeta: { flex: 1, gap: 3 },
    resultSize: { color: colors.onSurface, fontSize: 22, fontWeight: '900' },
    resultDim: { color: colors.onSurfaceMuted, fontSize: 12 },
    soundBtn: {
    marginTop: 14,
    paddingVertical: 10,
    paddingHorizontal: 16,
    borderRadius: 999,
    borderWidth: 1,
    borderColor: 'rgba(255,255,255,0.18)',
    alignSelf: 'center',
  },
  soundBtnOn: {
    borderColor: '#27E1C1',
    backgroundColor: 'rgba(39,225,193,0.12)',
  },
  soundBtnText: {
    fontSize: 13,
    fontWeight: '600',
  },
  resultFit: { color: colors.primaryText, fontSize: 12, fontWeight: '700' },
    resultFitBad: { color: colors.errorText },
    resultNote: { color: colors.onSurfaceMuted, fontSize: 11, marginTop: 4 },
    packHeading: {
      color: colors.onSurfaceMuted,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.3,
      marginTop: 4,
    },
    packRow: { gap: 8, paddingVertical: 2 },
    packChip: {
      paddingHorizontal: 12,
      paddingVertical: 9,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surfaceAlt,
    },
    packChipOn: { borderColor: colors.primary, backgroundColor: 'rgba(39,225,193,0.12)' },
    packChipText: { color: colors.onSurfaceMuted, fontSize: 12.5, fontWeight: '700' },
    packChipTextOn: { color: colors.primaryText },
    primaryBtn: {
      backgroundColor: colors.primary,
      borderRadius: 14,
      height: 48,
      alignItems: 'center',
      justifyContent: 'center',
      marginTop: 2,
    },
    primaryText: { color: colors.onPrimary, fontWeight: '800', fontSize: 15 },
    secondaryBtn: {
      borderRadius: 14,
      height: 46,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.outline,
    },
    secondaryText: { color: colors.onSurface, fontWeight: '700', fontSize: 14 },
  });
