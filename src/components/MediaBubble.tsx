import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, Image, StyleSheet, Text, View } from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { signedMediaUrl, type Message } from '../api';
import { useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { MediaGlyph } from '../ui';
import { mediaLabel } from '../messageText';

const ABS = { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 };

/** Loads a signed Storage URL for a path, once. */
function useSignedUrl(path?: string | null): string | null {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    if (!path) {
      setUrl(null);
      return;
    }
    signedMediaUrl(path).then(next => {
      if (alive) setUrl(next);
    });
    return () => {
      alive = false;
    };
  }, [path]);
  return url;
}

const formatClock = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

type Props = {
  message: Message;
  mine: boolean;
};

/**
 * Photo / video bubble. Three states share the same footprint so the list
 * doesn't jump: playable media, a locked "view once" card, and an opened card.
 */
export default function MediaBubble({ message, mine }: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const signedMedia = useSignedUrl(message.mediaPath);
  const signedThumb = useSignedUrl(message.mediaThumbPath);
  const isVideo = message.kind === 'video';

  const [localBroken, setLocalBroken] = useState(false);
  const [remoteBroken, setRemoteBroken] = useState(false);

  useEffect(() => {
    setLocalBroken(false);
    setRemoteBroken(false);
  }, [
    message.id,
    message.localUri,
    message.localThumbUri,
    message.mediaPath,
    message.mediaThumbPath,
  ]);

  // The sender already has the file: always prefer it over a network round
  // trip. If that cache entry disappears, fall back to the signed URL.
  // Never hand a video file to <Image>; if its poster is missing we show the
  // explicit video placeholder below instead of a blank card.
  const local = isVideo
    ? message.localThumbUri ?? null
    : message.localUri ?? message.localThumbUri ?? null;
  const remote = isVideo ? signedThumb : signedMedia ?? signedThumb;
  const source = !localBroken && local ? local : remoteBroken ? null : remote;
  const busy = !!message.pending || !!message.uploading;

  const onImageError = () => {
    if (local && !localBroken) setLocalBroken(true);
    else setRemoteBroken(true);
  };

  const consumed = !!message.consumedAt;
  const limited = message.viewLimit > 0;
  const locked = limited && !consumed && !mine;

  const size = useMemo(() => {
    const w = 236;
    const ratio =
      message.mediaWidth && message.mediaHeight ? message.mediaHeight / message.mediaWidth : 0.75;
    return { width: w, height: Math.max(150, Math.min(300, Math.round(w * ratio))) };
  }, [message.mediaWidth, message.mediaHeight]);

  const gradient = [colors.incoming, colors.panel];

  if (consumed) {
    return (
      <View style={[styles.card, styles.ghost, { width: size.width }]}>
        <Text style={styles.ghostGlyph}>👁</Text>
        <Text style={styles.ghostTitle}>{isVideo ? 'Video opened' : 'Photo opened'}</Text>
        <Text style={styles.ghostHint}>This one is gone.</Text>
      </View>
    );
  }

  if (locked) {
    return (
      <LinearGradient
        colors={['rgba(12, 26, 44, 0.96)', 'rgba(6, 12, 24, 0.98)']}
        style={[styles.card, styles.locked, { width: size.width }]}>
        <View style={styles.lockRow}>
          <Text style={styles.lockGlyph}>◉</Text>
          <View style={styles.lockBadge}>
            <Text style={styles.lockBadgeText}>{message.viewLimit === 1 ? '1×' : '2×'}</Text>
          </View>
        </View>
        <Text style={styles.lockTitle}>{mediaLabel(message)}</Text>
        <Text style={styles.lockHint}>
          {message.viewLimit === 1 ? 'Opens once, then disappears' : 'Two views, then it goes'}
        </Text>
        {!!message.musicTitle && (
          <Text style={styles.lockMusic} numberOfLines={1}>
            ♪ {message.musicTitle}
          </Text>
        )}
        <Text style={styles.lockCta}>TAP TO VIEW</Text>
      </LinearGradient>
    );
  }

  return (
    <View style={{ width: size.width }}>
      <LinearGradient
        colors={message.backdrop === 'self' ? ['#0A1220', '#05080F'] : gradient}
        style={[styles.card, styles.mediaCard, { width: size.width, height: size.height }]}>
        {message.backdrop === 'self' && source ? (
          <Image
            source={{ uri: source }}
            style={styles.media}
            resizeMode="cover"
            blurRadius={1}
            onError={onImageError}
          />
        ) : null}
        {source ? (
          <Image
            source={{ uri: source }}
            style={[styles.media, message.backdrop === 'self' && styles.mediaInset]}
            resizeMode={message.backdrop === 'self' ? 'contain' : 'cover'}
            onError={onImageError}
          />
        ) : (
          <View style={styles.placeholder}>
            {isVideo && !message.mediaThumbPath && !local ? (
              <>
                <MediaGlyph kind="video" color={colors.subtext} size={30} />
                <Text style={styles.placeholderText}>Video</Text>
              </>
            ) : remoteBroken || (!message.mediaPath && !local) ? (
              <>
                <MediaGlyph
                  kind={isVideo ? 'video' : 'photo'}
                  color={colors.subtext}
                  size={30}
                />
                <Text style={styles.placeholderText}>
                  {remoteBroken ? 'Tap to open' : isVideo ? 'Video' : 'Photo'}
                </Text>
              </>
            ) : (
              <ActivityIndicator color={colors.accent} />
            )}
          </View>
        )}

        {isVideo && (
          <View style={styles.videoOverlay}>
            <View style={styles.playDot}>
              <Text style={styles.playGlyph}>▶</Text>
            </View>
            {!!message.mediaDurationMs && (
              <View style={styles.duration}>
                <Text style={styles.durationText}>{formatClock(message.mediaDurationMs)}</Text>
              </View>
            )}
          </View>
        )}

        {!!message.musicTitle && (
          <View style={styles.musicChip}>
            <Text style={styles.musicText} numberOfLines={1}>
              ♪ {message.musicTitle}
            </Text>
          </View>
        )}

        {limited && mine && !message.pending && !message.failed && (
          <View style={styles.limitChip}>
            <Text style={styles.limitText}>
              {message.viewLimit === 1 ? '1×' : '2×'} ·{' '}
              {message.viewCount > 0 ? 'opened' : 'unopened'}
            </Text>
          </View>
        )}

        {busy && (
          <View style={styles.progressWrap}>
            <View style={[styles.progressFill, { width: `${Math.round((message.progress ?? 0) * 100)}%` }]} />
            <Text style={styles.progressText}>
              {message.uploading && !message.pending ? 'UPLOADING · ' : ''}
              {Math.round((message.progress ?? 0) * 100)}%
            </Text>
          </View>
        )}

        {message.failed && (
          <View style={styles.failedStrip}>
            <Text style={styles.failedText}>Full file upload failed</Text>
          </View>
        )}
      </LinearGradient>

      {!!message.text && <Text style={styles.caption}>{message.text}</Text>}
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    card: {
      borderRadius: 16,
      overflow: 'hidden',
      borderWidth: 1,
      borderColor: colors.border,
    },
    mediaCard: {
      backgroundColor: colors.incoming,
      justifyContent: 'center',
    },
    media: {
      ...ABS,
      width: undefined,
      height: undefined,
    },
    mediaInset: {
      margin: 10,
      borderRadius: 12,
    },
    placeholder: {
      ...ABS,
      alignItems: 'center',
      justifyContent: 'center',
    },
    placeholderGlyph: { fontSize: 26, opacity: 0.85 },
    placeholderText: {
      color: colors.subtext,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.6,
      marginTop: 6,
    },
    videoOverlay: {
      ...ABS,
      alignItems: 'center',
      justifyContent: 'center',
    },
    playDot: {
      width: 52,
      height: 52,
      borderRadius: 26,
      backgroundColor: 'rgba(3, 8, 16, 0.62)',
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.55)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    playGlyph: {
      color: colors.accent,
      fontSize: 18,
      marginLeft: 3,
    },
    duration: {
      position: 'absolute',
      right: 10,
      bottom: 10,
      backgroundColor: 'rgba(3, 8, 16, 0.72)',
      borderRadius: 7,
      paddingHorizontal: 7,
      paddingVertical: 3,
    },
    durationText: { color: colors.text, fontSize: 10, fontWeight: '700' },
    musicChip: {
      position: 'absolute',
      left: 8,
      bottom: 8,
      maxWidth: '72%',
      backgroundColor: 'rgba(3, 8, 16, 0.74)',
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    musicText: { color: '#CFF6FF', fontSize: 10, fontWeight: '600' },
    limitChip: {
      position: 'absolute',
      top: 8,
      left: 8,
      backgroundColor: 'rgba(3, 8, 16, 0.74)',
      borderRadius: 8,
      paddingHorizontal: 8,
      paddingVertical: 4,
    },
    limitText: { color: colors.warning, fontSize: 10, fontWeight: '700', letterSpacing: 0.4 },
    progressWrap: {
      position: 'absolute',
      left: 0,
      right: 0,
      bottom: 0,
      height: 26,
      backgroundColor: 'rgba(3, 7, 14, 0.72)',
      justifyContent: 'center',
    },
    progressFill: {
      position: 'absolute',
      left: 0,
      top: 0,
      bottom: 0,
      backgroundColor: 'rgba(0, 229, 255, 0.35)',
    },
    progressText: {
      textAlign: 'center',
      color: colors.text,
      fontSize: 10,
      fontWeight: '700',
      letterSpacing: 0.8,
    },
    failedStrip: {
      position: 'absolute',
      left: 0,
      right: 0,
      top: 0,
      paddingVertical: 6,
      paddingHorizontal: 8,
      backgroundColor: 'rgba(42, 7, 14, 0.9)',
      alignItems: 'center',
    },
    failedText: { color: colors.danger, fontSize: 10, fontWeight: '800', letterSpacing: 0.4 },
    caption: {
      color: colors.text,
      fontSize: 14,
      lineHeight: 20,
      marginTop: 8,
    },
    locked: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 22,
      paddingHorizontal: 16,
      borderColor: 'rgba(0, 229, 255, 0.38)',
    },
    lockRow: { flexDirection: 'row', alignItems: 'center', marginBottom: 10 },
    lockGlyph: { color: colors.accent, fontSize: 26 },
    lockBadge: {
      marginLeft: 8,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.5)',
      paddingHorizontal: 6,
      paddingVertical: 1,
    },
    lockBadgeText: { color: colors.accent, fontSize: 10, fontWeight: '800' },
    lockTitle: { color: colors.text, fontSize: 14, fontWeight: '700', letterSpacing: 0.3 },
    lockHint: { color: colors.subtext, fontSize: 11, marginTop: 4, textAlign: 'center' },
    lockMusic: { color: '#9BE8FF', fontSize: 11, marginTop: 8, maxWidth: '90%' },
    lockCta: {
      color: colors.accent,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.8,
      marginTop: 14,
    },
    ghost: {
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 24,
      backgroundColor: 'rgba(9, 14, 24, 0.86)',
      borderColor: 'rgba(30, 77, 107, 0.5)',
    },
    ghostGlyph: { fontSize: 20, opacity: 0.7, marginBottom: 6 },
    // Placeholder card for opened/gone media: surface token with subtext for readability
    ghostBackground: { backgroundColor: colors.panel, padding: 8, borderRadius: 8 },
    ghostTitle: { color: colors.subtext, fontSize: 13, fontWeight: '700' },
    ghostHint: { color: colors.subtext, fontSize: 11, marginTop: 3 },
    reactionRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 4,
    },
    reactionGlyph: {
      fontSize: 12,
      color: colors.accent,
      marginHorizontal: 2,
    },
    reactionCount: {
      fontSize: 10,
      color: colors.subtext,
      marginLeft: 4,
    },
  });
