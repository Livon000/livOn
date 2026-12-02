import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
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
import { pickAudio, previewAudioUrl, stopPreview, supportsMedia } from '../media';
import {
  MUSIC_GENRE_CHIPS,
  MUSIC_PAGE_SIZE,
  resolveArchiveTrack,
  searchTracks,
  type MusicSource,
  type MusicTrack,
} from '../music';
import type { MediaMusic } from '../api';

type Props = {
  visible: boolean;
  onClose: () => void;
  onSelect: (music: MediaMusic | null) => void;
  /**
   * Render as an overlay inside the current screen instead of a second
   * `Modal`. Android drops touch handling in a Modal once a nested dialog
   * (another Modal, or an Alert) above it closes, so a picker hosted by the
   * karaoke sheet must stay in the same window.
   */
  inline?: boolean;
};

const clock = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * Instagram-style music picker: search a licensed-free catalog, audition a
 * track, or bring your own file from the phone. Selecting a catalog track
 * stores its direct stream URL on the message, so nothing has to be
 * re-uploaded and the native viewer can loop it next to the photo/video.
 */
const SOURCES: { label: string; value: MusicSource }[] = [
  { label: 'AUDIUS', value: 'audius' },
  { label: 'ARCHIVE', value: 'archive' },
];

export default function MusicPicker({ visible, onClose, onSelect, inline }: Props) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();
  const [source, setSource] = useState<MusicSource>('audius');
  const [query, setQuery] = useState('');
  const [genreLabel, setGenreLabel] = useState<string | null>(null);
  const [tracks, setTracks] = useState<MusicTrack[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [previewId, setPreviewId] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [resolvingId, setResolvingId] = useState<string | null>(null);
  const requestId = useRef(0);

  /** Genre token for the current chip label, or null for ALL. */
  const selectedGenre = MUSIC_GENRE_CHIPS.find(c => c.label === genreLabel)?.genre ?? null;

  const load = useCallback(
    async (text: string, genre: string | null, src: MusicSource) => {
      const id = ++requestId.current;
      setLoading(true);
      setError(null);
      try {
        const rows = await searchTracks(src, text, { genre, offset: 0 });
        if (id === requestId.current) {
          setTracks(rows);
          setHasMore(rows.length >= MUSIC_PAGE_SIZE);
        }
      } catch (e: any) {
        if (id === requestId.current) {
          setTracks([]);
          setHasMore(false);
          setError(e?.message || 'Could not reach the music catalog');
        }
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    []
  );

  /** Appends the next page, deduplicating by track id. */
  const loadMore = useCallback(async () => {
    if (loading || loadingMore || !hasMore) return;
    const id = requestId.current;
    setLoadingMore(true);
    try {
      const rows = await searchTracks(source, query, {
        genre: selectedGenre,
        offset: tracks.length,
      });
      if (id !== requestId.current || rows.length === 0) return;
      setTracks(prev => {
        const seen = new Set(prev.map(t => t.id));
        return [...prev, ...rows.filter(t => !seen.has(t.id))];
      });
      setHasMore(rows.length >= MUSIC_PAGE_SIZE);
    } catch {
      // A page that fails to append keeps the list as-is; the next scroll retries.
    } finally {
      setLoadingMore(false);
    }
  }, [loading, loadingMore, hasMore, source, query, selectedGenre, tracks.length]);

  useEffect(() => {
    if (!visible) return;
    stopPreview();
    setPreviewId(null);
    setQuery('');
    setGenreLabel('ALL');
    setSource('audius');
    load('', null, 'audius');
    return () => stopPreview();
  }, [visible, load]);

  // Re-query when the text, the genre chip or the source tab changes.
  useEffect(() => {
    if (!visible) return;
    const timer = setTimeout(() => {
      if (!query && selectedGenre === null && source === 'audius') return; // initial load already queued
      load(query, selectedGenre, source);
    }, 420);
    return () => clearTimeout(timer);
  }, [query, genreLabel, selectedGenre, source, visible, load]);

  /** Archive hits stream only after their item's mp3 file is resolved. */
  const resolve = async (track: MusicTrack): Promise<MusicTrack | null> => {
    if (track.url) return track;
    setResolvingId(track.id);
    try {
      return await resolveArchiveTrack(track);
    } catch (e: any) {
      setError(e?.message || 'Could not open that recording');
      return null;
    } finally {
      setResolvingId(null);
    }
  };

  const audition = async (track: MusicTrack) => {
    if (previewId === track.id) {
      stopPreview();
      setPreviewId(null);
      return;
    }
    const playable = await resolve(track);
    if (!playable) return;
    stopPreview();
    previewAudioUrl(playable.url!);
    setPreviewId(playable.id);
  };

  const chooseTrack = async (track: MusicTrack) => {
    const playable = await resolve(track);
    if (!playable?.url) return;
    stopPreview();
    setPreviewId(null);
    onSelect({
      source: 'catalog',
      title: playable.title,
      artist: playable.artist,
      artUrl: playable.artUrl,
      url: playable.url,
      durationMs: playable.durationMs,
    });
  };

  const fromPhone = async () => {
    if (importing) return;
    setImporting(true);
    try {
      const track = await pickAudio();
      if (track) {
        stopPreview();
        onSelect({
          source: 'file',
          path: track.path,
          title: track.name,
          durationMs: track.durationMs,
          mime: track.mime,
        });
      }
    } catch (e: any) {
      setError(e?.message || 'Could not open the audio picker');
    } finally {
      setImporting(false);
    }
  };

  const close = () => {
    stopPreview();
    setPreviewId(null);
    onClose();
  };

  const body = (
      <View style={[styles.backdrop, inline && styles.inlineBackdrop]}>
        <LinearGradient
          colors={gradients.voiceGlass}
          locations={[0, 0.5, 1]}
          style={[styles.sheet, { paddingBottom: Math.max(14, insets.bottom + 10) }]}>
          <View style={styles.handle} />
          <View style={styles.headerRow}>
            <View>
              <Text style={styles.eyebrow}>MUSIC</Text>
              <Text style={styles.title}>Give it a soundtrack</Text>
            </View>
            <Pressable onPress={close} style={styles.closeBtn}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          <View style={styles.searchWrap}>
            <Text style={styles.searchGlyph}>⌕</Text>
            <TextInput
              value={query}
              onChangeText={setQuery}
              placeholder={source === 'archive' ? 'Search the Archive library' : 'Search millions of songs'}
              placeholderTextColor={colors.subtext}
              style={styles.search}
              autoCorrect={false}
              returnKeyType="search"
            />
            {loading && <ActivityIndicator size="small" color={colors.accent} />}
          </View>

          <View style={styles.tabsRow}>
            {SOURCES.map(tab => {
              const on = tab.value === source;
              return (
                <Pressable
                  key={tab.value}
                  onPress={() => setSource(tab.value)}
                  style={({ pressed }) => [styles.tab, pressed && styles.tabPressed, on && styles.tabOn]}>
                  <Text style={[styles.tabText, on && styles.tabTextOn]}>{tab.label}</Text>
                </Pressable>
              );
            })}
          </View>

          {source === 'audius' && (
            <ScrollView
              horizontal
              showsHorizontalScrollIndicator={false}
              style={styles.chipsRow}
              contentContainerStyle={styles.chipsContent}
              keyboardShouldPersistTaps="handled">
              {MUSIC_GENRE_CHIPS.map(chip => {
                const on = chip.label === genreLabel;
                return (
                  <Pressable
                    key={chip.label}
                    onPress={() => setGenreLabel(chip.label)}
                    style={({ pressed }) => [styles.chip, pressed && styles.chipPressed, on && styles.chipOn]}>
                    <Text style={[styles.chipText, on && styles.chipTextOn]}>{chip.label}</Text>
                  </Pressable>
                );
              })}
            </ScrollView>
          )}

          {supportsMedia && (
            <Pressable
              onPress={fromPhone}
              style={({ pressed }) => [styles.phoneRow, pressed && styles.rowPressed]}>
              <View style={styles.phoneIcon}>
                <Text style={styles.phoneGlyph}>♫</Text>
              </View>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>Pick a song from your phone</Text>
                <Text style={styles.rowSub}>Any audio file · uploaded with the message</Text>
              </View>
              {importing ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text style={styles.chevron}>›</Text>
              )}
            </Pressable>
          )}

          <Text style={styles.section}>
            {query.trim()
              ? 'RESULTS'
              : source === 'archive'
              ? 'ARCHIVE LIBRARY'
              : `${genreLabel === 'ALL' || !genreLabel ? 'TRENDING NOW' : genreLabel + ' HITS'}`}
          </Text>

          <FlatList
            style={styles.list}
            contentContainerStyle={styles.listContent}
            keyboardShouldPersistTaps="handled"
            showsVerticalScrollIndicator={false}
            data={tracks}
            keyExtractor={t => t.id}
            onEndReached={loadMore}
            onEndReachedThreshold={0.4}
            renderItem={({ item: track }) => {
              const playing = previewId === track.id;
              const resolving = resolvingId === track.id;
              return (
                <Pressable
                  onPress={() => chooseTrack(track)}
                  style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
                  {track.artUrl ? (
                    <Image source={{ uri: track.artUrl }} style={styles.art} />
                  ) : (
                    <View style={[styles.art, styles.artFallback]}>
                      <Text style={styles.artGlyph}>♪</Text>
                    </View>
                  )}
                  <View style={styles.rowBody}>
                    <Text style={styles.rowTitle} numberOfLines={1}>
                      {track.title}
                    </Text>
                    <Text style={styles.rowSub} numberOfLines={1}>
                      {track.artist}
                      {track.durationMs > 0 ? ` · ${clock(track.durationMs)}` : ''}
                    </Text>
                  </View>
                  <Pressable
                    hitSlop={10}
                    onPress={() => audition(track)}
                    style={[styles.audition, playing && styles.auditionOn]}>
                    {resolving ? (
                      <ActivityIndicator size="small" color={colors.accent} />
                    ) : (
                      <Text style={[styles.auditionGlyph, playing && styles.auditionGlyphOn]}>
                        {playing ? '■' : '▶'}
                      </Text>
                    )}
                  </Pressable>
                </Pressable>
              );
            }}
            ListFooterComponent={
              loadingMore ? (
                <ActivityIndicator size="small" color={colors.accent} style={styles.footer} />
              ) : undefined
            }
            ListEmptyComponent={
              !loading && !error ? (
                <Text style={styles.empty}>
                  No tracks for "{query.trim() || (source === 'archive' ? 'music' : genreLabel)}".
                  Try another search.
                </Text>
              ) : undefined
            }
          />
          {!!error && (
            <View style={styles.errorBox}>
              <Text style={styles.errorText}>{error}</Text>
              <Pressable
                onPress={() => load(query, selectedGenre, source)}
                style={styles.retryBtn}>
                <Text style={styles.retryText}>RETRY</Text>
              </Pressable>
            </View>
          )}
          <Text style={styles.credit}>
            {source === 'archive'
              ? 'Catalog: Internet Archive · public-domain and Creative Commons recordings, free to stream.'
              : "Catalog: Audius · millions of real songs by independent artists, free and licensed for streaming. Instagram's exact chart catalog needs a paid license (Feed.fm swap-in ready)."}
          </Text>
        </LinearGradient>
      </View>
  );

  if (inline) {
    if (!visible) return null;
    return body;
  }

  return (
    <Modal
      visible={visible}
      transparent
      animationType="slide"
      statusBarTranslucent
      onRequestClose={close}>
      {body}
    </Modal>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: withAlpha(colors.navBar, 0.8), justifyContent: 'flex-end' },
    inlineBackdrop: {
      position: 'absolute',
      top: 0,
      right: 0,
      bottom: 0,
      left: 0,
      zIndex: 20,
      elevation: 20,
    },
    sheet: {
      height: '88%',
      borderTopLeftRadius: 28,
      borderTopRightRadius: 28,
      borderWidth: 1,
      borderBottomWidth: 0,
      borderColor: withAlpha(colors.primary, 0.22),
      paddingHorizontal: 16,
      paddingTop: 10,
      ...glow(colors.glow, 26, 0.28),
    },
    handle: {
      alignSelf: 'center',
      width: 42,
      height: 4,
      borderRadius: 2,
      backgroundColor: withAlpha(colors.onSurface, 0.3),
      marginBottom: 12,
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    eyebrow: { color: colors.accentDim, fontSize: 10, letterSpacing: 2.4, fontWeight: '700' },
    title: { color: colors.text, fontSize: 19, fontWeight: '700', marginTop: 2 },
    closeBtn: {
      width: 34,
      height: 34,
      borderRadius: 17,
      borderWidth: 1,
      borderColor: colors.outline,
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeText: { color: colors.subtext, fontSize: 14 },
    searchWrap: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 14,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.24),
      backgroundColor: colors.surface,
      paddingHorizontal: 12,
      height: 46,
    },
    searchGlyph: { color: colors.accent, fontSize: 18, marginRight: 8 },
    search: { flex: 1, color: colors.text, fontSize: 14, paddingVertical: 0 },
    tabsRow: {
      flexDirection: 'row',
      alignSelf: 'flex-start',
      marginTop: 10,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      padding: 3,
    },
    tab: { paddingHorizontal: 14, paddingVertical: 6, borderRadius: 9 },
    tabPressed: { backgroundColor: withAlpha(colors.primary, 0.07) },
    tabOn: {
      backgroundColor: withAlpha(colors.primary, 0.15),
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.4),
    },
    tabText: { color: colors.subtext, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
    tabTextOn: { color: colors.accent },
    chipsRow: { marginTop: 10, maxHeight: 40, flexGrow: 0 },
    chipsContent: { paddingRight: 8, alignItems: 'center' },
    chip: {
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.24),
      backgroundColor: colors.surface,
      paddingHorizontal: 12,
      paddingVertical: 6,
      marginRight: 8,
    },
    chipPressed: { backgroundColor: withAlpha(colors.primary, 0.07) },
    chipOn: {
      borderColor: colors.accent,
      backgroundColor: withAlpha(colors.primary, 0.15),
      ...glow(colors.accent, 8, 0.35),
    },
    chipText: { color: colors.subtext, fontSize: 10, fontWeight: '800', letterSpacing: 1.2 },
    chipTextOn: { color: colors.accent },
    footer: { marginVertical: 14 },
    phoneRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      padding: 10,
    },
    phoneIcon: {
      width: 40,
      height: 40,
      borderRadius: 11,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.accentHighlight, 0.14),
      borderWidth: 1,
      borderColor: withAlpha(colors.accentHighlight, 0.4),
      marginRight: 11,
    },
    phoneGlyph: { color: colors.primary, fontSize: 18 },
    section: {
      color: colors.accentDim,
      fontSize: 10,
      letterSpacing: 2.2,
      fontWeight: '800',
      marginTop: 16,
      marginBottom: 8,
      paddingLeft: 2,
    },
    list: { flex: 1 },
    listContent: { paddingBottom: 20 },
    row: {
      flexDirection: 'row',
      alignItems: 'center',
      padding: 8,
      borderRadius: 14,
      marginBottom: 6,
      borderWidth: 1,
      borderColor: colors.surfaceAlt,
      backgroundColor: colors.surface,
    },
    rowPressed: { backgroundColor: withAlpha(colors.primary, 0.07) },
    art: { width: 46, height: 46, borderRadius: 10, backgroundColor: colors.background },
    artFallback: { alignItems: 'center', justifyContent: 'center' },
    artGlyph: { color: colors.accent, fontSize: 18 },
    rowBody: { flex: 1, marginLeft: 11, marginRight: 8 },
    rowTitle: { color: colors.text, fontSize: 14, fontWeight: '600' },
    rowSub: { color: colors.subtext, fontSize: 11.5, marginTop: 2 },
    audition: {
      width: 36,
      height: 36,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.35),
      alignItems: 'center',
      justifyContent: 'center',
    },
    auditionOn: { backgroundColor: withAlpha(colors.primary, 0.16) },
    auditionGlyph: { color: colors.accent, fontSize: 12, marginLeft: 2 },
    auditionGlyphOn: { marginLeft: 0, fontSize: 11 },
    chevron: { color: colors.subtext, fontSize: 22 },
    empty: { color: colors.subtext, fontSize: 13, textAlign: 'center', marginTop: 24 },
    errorBox: {
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.error, 0.35),
      backgroundColor: withAlpha(colors.error, 0.07),
      padding: 12,
      marginBottom: 8,
    },
    errorText: { color: colors.danger, fontSize: 12 },
    retryBtn: { marginTop: 8, alignSelf: 'flex-start' },
    retryText: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1.6 },
    credit: {
      color: withAlpha(colors.onSurface, 0.3),
      fontSize: 10,
      lineHeight: 15,
      textAlign: 'center',
      marginTop: 14,
      paddingHorizontal: 10,
    },
  });
