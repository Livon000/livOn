import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  FlatList,
  Image,
  Linking,
  Pressable,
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
import {
  DAILY_SEARCH_LIMIT,
  fetchYoutubeMeta,
  getYoutubeSearchLimit,
  getYoutubeSearchesLeft,
  isYoutubeSearchError,
  parseYoutubeId,
  searchYoutube,
  type YoutubeVideo,
} from '../youtube';

type Props = {
  visible: boolean;
  /** Rendered inside the karaoke sheet, not as a second Modal (see MusicPicker). */
  inline?: boolean;
  onClose: () => void;
  onSelect: (video: YoutubeVideo) => void;
};

const clock = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/**
 * YouTube karaoke search: every video in the catalog is embeddable, so any
 * karaoke version a user finds on YouTube is playable here without hosting or
 * downloading a recording.
 *
 * Search is deliberate (press SEARCH, not type-as-you-go): one key buys the
 * whole app only ~95 searches a day, so every keystroke-triggered lookup is a
 * search someone else cannot make. Repeat searches are answered from the
 * server's cache and cost nothing.
 *
 * A pasted link always works, even when search is unavailable or the allowance
 * is spent — so the failure states lead straight to it instead of a dead end.
 */
export default function YoutubePicker({ visible, inline, onClose, onSelect }: Props) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();

  const [query, setQuery] = useState('');
  const [videos, setVideos] = useState<YoutubeVideo[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [pasting, setPasting] = useState(false);
  /** Karaoke instrumentals or lyric videos for the same song. */
  const [mode, setMode] = useState<'karaoke' | 'lyrics'>('karaoke');
  /** Searches left today, once the server has told us. */
  const [left, setLeft] = useState<number | null>(getYoutubeSearchesLeft());
  const [limit, setLimit] = useState(getYoutubeSearchLimit() || DAILY_SEARCH_LIMIT);
  /** True when search itself cannot answer: missing key or app-wide budget. */
  const [searchDown, setSearchDown] = useState(false);
  /** True when this user has spent their own daily cap. */
  const [capped, setCapped] = useState(false);
  const [searched, setSearched] = useState(false);
  const requestId = useRef(0);

  const linkId = parseYoutubeId(query);

  const runSearch = useCallback(
    async (text: string, forMode: 'karaoke' | 'lyrics' = mode) => {
      const trimmed = text.trim();
      if (trimmed.length < 2 || parseYoutubeId(trimmed)) {
        setVideos([]);
        setError(null);
        return;
      }
      const id = ++requestId.current;
      setLoading(true);
      setError(null);
      setSearched(true);
      try {
        // Search what the user typed, biased to the chosen kind of video —
        // "song karaoke" for an instrumental, "song lyrics" for sing-along text.
        const already =
          forMode === 'lyrics' ? /\blyrics?\b/i.test(trimmed) : /karaoke/i.test(trimmed);
        const q = already
          ? trimmed
          : forMode === 'lyrics'
          ? `${trimmed} lyrics`
          : `${trimmed} karaoke`;
        const page = await searchYoutube(q);
        if (id !== requestId.current) return;
        setVideos(page.videos);
        setSearchDown(false);
        setCapped(false);
        if (page.remaining !== null) setLeft(page.remaining);
        if (page.limit) setLimit(page.limit);
      } catch (e: any) {
        if (id !== requestId.current) return;
        setVideos([]);
        const code = isYoutubeSearchError(e) ? e.code : null;
        setSearchDown(code === 'not_configured' || code === 'service_quota');
        setCapped(code === 'limit_reached');
        setError(e?.message || 'Could not search YouTube');
      } finally {
        if (id === requestId.current) setLoading(false);
      }
    },
    [mode]
  );

  useEffect(() => {
    if (!visible) return;
    requestId.current += 1;
    setQuery('');
    setVideos([]);
    setError(null);
    setLoading(false);
    setSearchDown(false);
    setCapped(false);
    setSearched(false);
    setLeft(getYoutubeSearchesLeft());
    setLimit(getYoutubeSearchLimit() || DAILY_SEARCH_LIMIT);
  }, [visible]);

  const useLink = async () => {
    if (!linkId || pasting) return;
    setPasting(true);
    setError(null);
    try {
      const video = await fetchYoutubeMeta(linkId);
      onSelect(video);
    } catch {
      setError('Could not open that YouTube link.');
    } finally {
      setPasting(false);
    }
  };

  const openYoutube = () => {
    Linking.openURL('https://m.youtube.com').catch(() => {});
  };

  const canSearch = query.trim().length >= 2 && !linkId;

  const body = (
    <View style={[styles.backdrop, inline && styles.inlineBackdrop]}>
      <LinearGradient
        colors={gradients.voiceGlass}
        locations={[0, 0.5, 1]}
        style={[
          styles.sheet,
          {
            paddingTop: Math.max(18, insets.top + 10),
            paddingBottom: Math.max(12, insets.bottom + 8),
          },
        ]}>
        <View style={styles.headerRow}>
          <View>
            <Text style={styles.eyebrow}>YOUTUBE</Text>
            <Text style={styles.title}>Find your song</Text>
          </View>
          <Pressable onPress={onClose} style={styles.closeBtn}>
            <Text style={styles.closeText}>✕</Text>
          </Pressable>
        </View>

        <View style={styles.searchWrap}>
          <Text style={styles.searchGlyph}>⌕</Text>
          <TextInput
            value={query}
            onChangeText={setQuery}
            placeholder={
              mode === 'lyrics'
                ? 'Song or artist — finds lyric videos'
                : 'Song or artist — finds karaoke versions'
            }
            placeholderTextColor={colors.subtext}
            style={styles.search}
            autoCorrect={false}
            autoCapitalize="none"
            returnKeyType="search"
            onSubmitEditing={() => runSearch(query)}
          />
          {loading ? (
            <ActivityIndicator size="small" color={colors.accent} />
          ) : (
            <Pressable
              onPress={() => runSearch(query)}
              disabled={!canSearch}
              style={[styles.goBtn, !canSearch && styles.goBtnOff]}>
              <Text style={[styles.goText, !canSearch && styles.goTextOff]}>SEARCH</Text>
            </Pressable>
          )}
        </View>

        <View style={styles.modeRow}>
          {(['karaoke', 'lyrics'] as const).map(m => (
            <Pressable
              key={m}
              onPress={() => {
                if (m === mode) return;
                setMode(m);
                if (query.trim().length >= 2 && !linkId) runSearch(query, m);
              }}
              style={[styles.chip, mode === m && styles.chipOn]}>
              <Text style={[styles.chipText, mode === m && styles.chipTextOn]}>
                {m === 'karaoke' ? 'KARAOKE' : 'LYRICS'}
              </Text>
            </Pressable>
          ))}
        </View>

        {linkId ? (
          <Pressable
            onPress={useLink}
            disabled={pasting}
            style={({ pressed }) => [styles.linkRow, pressed && styles.rowPressed]}>
            <View style={styles.linkIcon}>
              {pasting ? (
                <ActivityIndicator size="small" color={colors.accent} />
              ) : (
                <Text style={styles.linkGlyph}>▶</Text>
              )}
            </View>
            <View style={{ flex: 1 }}>
              <Text style={styles.linkTitle}>Use this YouTube link</Text>
              <Text style={styles.linkSub} numberOfLines={1}>
                {linkId}
              </Text>
            </View>
            <Text style={styles.chevron}>›</Text>
          </Pressable>
        ) : null}

        {searchDown ? (
          <View style={styles.fallback}>
            <Text style={styles.fallbackTitle}>SEARCH IS PAUSED</Text>
            <Text style={styles.fallbackText}>
              Open the karaoke video in YouTube, tap Share → Copy link, then paste it in the box
              above. Links always work, even while search is off.
            </Text>
            <View style={styles.fallbackActions}>
              <Pressable onPress={openYoutube} style={styles.fallbackBtn}>
                <Text style={styles.fallbackBtnText}>OPEN YOUTUBE</Text>
              </Pressable>
              <Pressable onPress={() => runSearch(query)} style={styles.fallbackBtnGhost}>
                <Text style={styles.fallbackGhostText}>TRY AGAIN</Text>
              </Pressable>
            </View>
          </View>
        ) : capped ? (
          <View style={styles.fallback}>
            <Text style={styles.fallbackTitle}>DAILY SEARCHES USED</Text>
            <Text style={styles.fallbackText}>
              Paste a YouTube link to keep singing today. Your searches come back at midnight UTC.
            </Text>
          </View>
        ) : null}

        {!!error && !searchDown && !capped ? (
          <View style={styles.errorBox}>
            <Text style={styles.errorText}>{error}</Text>
            <Pressable onPress={() => runSearch(query)} style={styles.retryBtn}>
              <Text style={styles.retryText}>RETRY</Text>
            </Pressable>
          </View>
        ) : null}

        <FlatList
          style={styles.list}
          contentContainerStyle={styles.listContent}
          keyboardShouldPersistTaps="handled"
          showsVerticalScrollIndicator={false}
          data={videos}
          keyExtractor={v => v.videoId}
          renderItem={({ item }) => (
            <Pressable
              onPress={() => onSelect(item)}
              style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
              <Image source={{ uri: item.thumbnail }} style={styles.thumb} />
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle} numberOfLines={2}>
                  {item.title}
                </Text>
                <Text style={styles.rowSub} numberOfLines={1}>
                  {item.channel}
                  {item.durationMs > 0 ? ` · ${clock(item.durationMs)}` : ''}
                </Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </Pressable>
          )}
          ListEmptyComponent={
            !loading && !error ? (
              <Text style={styles.empty}>
                {query.trim().length < 2
                  ? 'Type a song, then tap SEARCH. Or paste a YouTube link.'
                  : linkId
                  ? 'Tap the green row above to use this link.'
                  : !searched
                  ? 'Tap SEARCH to look it up.'
                  : mode === 'lyrics'
                  ? `No lyric videos for "${query.trim()}". Try the song plus artist.`
                  : `No karaoke videos for "${query.trim()}". Try another search.`}
              </Text>
            ) : undefined
          }
        />

        <View style={styles.creditRow}>
          <Text style={styles.credit}>
            Playback uses YouTube's official player. Nothing is downloaded; only your vocal is
            uploaded.
          </Text>
          {left !== null && left > 0 ? (
            <Text style={styles.quota}>
              {left}/{limit} LEFT TODAY
            </Text>
          ) : null}
        </View>
      </LinearGradient>
    </View>
  );

  if (inline) {
    if (!visible) return null;
    return body;
  }

  return visible ? body : null;
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: withAlpha(colors.navBar, 0.8) },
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
      flex: 1,
      borderTopLeftRadius: 26,
      borderTopRightRadius: 26,
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.22),
      paddingHorizontal: 16,
      marginTop: 26,
      ...glow(colors.glow, 24, 0.28),
    },
    headerRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    eyebrow: { color: colors.accentDim, fontSize: 10, letterSpacing: 2.4, fontWeight: '700' },
    title: { color: colors.text, fontSize: 19, fontWeight: '800', marginTop: 2 },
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
      backgroundColor: colors.surfaceAlt,
      paddingHorizontal: 12,
      height: 46,
    },
    searchGlyph: { color: colors.accent, fontSize: 18, marginRight: 8 },
    search: { flex: 1, color: colors.text, fontSize: 14, paddingVertical: 0 },
    goBtn: {
      marginLeft: 8,
      paddingHorizontal: 10,
      height: 28,
      borderRadius: 8,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.primary, 0.14),
      borderWidth: 1,
      borderColor: withAlpha(colors.primary, 0.35),
    },
    goBtnOff: {
      backgroundColor: colors.surfaceAlt,
      borderColor: colors.outline,
    },
    goText: { color: colors.accent, fontSize: 9.5, fontWeight: '800', letterSpacing: 1.2 },
    goTextOff: { color: colors.subtext, opacity: 0.6 },
    modeRow: { flexDirection: 'row', marginTop: 10 },
    chip: {
      paddingHorizontal: 14,
      height: 30,
      borderRadius: 15,
      borderWidth: 1,
      borderColor: colors.outline,
      backgroundColor: colors.surface,
      alignItems: 'center',
      justifyContent: 'center',
      marginRight: 8,
    },
    chipOn: {
      borderColor: withAlpha(colors.primary, 0.6),
      backgroundColor: withAlpha(colors.primary, 0.12),
    },
    chipText: {
      color: colors.subtext,
      fontSize: 9.5,
      fontWeight: '800',
      letterSpacing: 1.6,
    },
    chipTextOn: { color: colors.accent },
    creditRow: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 8,
    },
    linkRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.success, 0.35),
      backgroundColor: withAlpha(colors.success, 0.06),
      padding: 10,
    },
    linkIcon: {
      width: 36,
      height: 36,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.success, 0.12),
      marginRight: 10,
    },
    linkGlyph: { color: colors.primary, fontSize: 13, marginLeft: 2 },
    linkTitle: { color: colors.text, fontSize: 13.5, fontWeight: '700' },
    linkSub: { color: colors.subtext, fontSize: 11, marginTop: 2 },
    fallback: {
      marginTop: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.warning, 0.4),
      backgroundColor: withAlpha(colors.warning, 0.08),
      padding: 12,
    },
    fallbackTitle: {
      color: colors.warning,
      fontSize: 9,
      fontWeight: '800',
      letterSpacing: 1.6,
    },
    fallbackText: {
      color: colors.subtext,
      fontSize: 11.5,
      lineHeight: 17,
      marginTop: 6,
    },
    fallbackActions: { flexDirection: 'row', alignItems: 'center', marginTop: 10 },
    fallbackBtn: {
      paddingHorizontal: 12,
      height: 32,
      borderRadius: 10,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.warning, 0.16),
      borderWidth: 1,
      borderColor: withAlpha(colors.warning, 0.45),
      marginRight: 8,
    },
    fallbackBtnText: {
      color: colors.warning,
      fontSize: 9.5,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    fallbackBtnGhost: {
      paddingHorizontal: 10,
      height: 32,
      alignItems: 'center',
      justifyContent: 'center',
    },
    fallbackGhostText: {
      color: colors.subtext,
      fontSize: 9.5,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    errorBox: {
      marginTop: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: withAlpha(colors.error, 0.35),
      backgroundColor: withAlpha(colors.error, 0.07),
      padding: 10,
    },
    errorText: { color: colors.danger, fontSize: 12 },
    retryBtn: { marginTop: 6, alignSelf: 'flex-start' },
    retryText: { color: colors.accent, fontSize: 10.5, fontWeight: '800', letterSpacing: 1.4 },
    list: { flex: 1, marginTop: 12 },
    listContent: { paddingBottom: 16 },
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
    thumb: { width: 76, height: 46, borderRadius: 8, backgroundColor: colors.background },
    rowBody: { flex: 1, marginLeft: 10, marginRight: 8 },
    rowTitle: { color: colors.text, fontSize: 13, fontWeight: '600', lineHeight: 17 },
    rowSub: { color: colors.subtext, fontSize: 11, marginTop: 2 },
    chevron: { color: colors.subtext, fontSize: 22 },
    empty: { color: colors.subtext, fontSize: 12.5, textAlign: 'center', marginTop: 24 },
    credit: {
      color: withAlpha(colors.onSurface, 0.3),
      fontSize: 10,
      lineHeight: 15,
      textAlign: 'center',
      marginTop: 8,
      flexShrink: 1,
    },
    quota: {
      color: colors.accentDim,
      fontSize: 8.5,
      fontWeight: '800',
      letterSpacing: 1.2,
      marginLeft: 8,
      textAlign: 'center',
      marginTop: 8,
    },
  });
