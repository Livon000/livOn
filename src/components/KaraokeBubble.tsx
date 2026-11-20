import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, StyleSheet, Text, TouchableOpacity, View } from 'react-native';
import { signedMediaUrl, voiceUrl, type Message } from '../api';
import { onAudioEvent, playAudio, stopAudio, supportsVoice } from '../audio';
import { haptic } from '../haptics';
import { registerKaraokeStopper, stopOtherKaraoke } from '../karaokePlayback';
import { previewAudioUrl, stopPreview } from '../media';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { NeonSpectrum, envelopeFromWaveform } from './NeonSpectrum';
import SyncedLyrics from './SyncedLyrics';
import KaraokeVideoBubble from './KaraokeVideoBubble';

type Props = {
  message: Message;
  mine: boolean;
  onRetry?: (message: Message) => void;
};

/**
 * A karaoke drop: the sender's vocal take plus the backing track, played as a
 * duet. The backing streams from the catalog (or the signed `media` object for
 * an imported file) while the vocal comes from the private `voice` bucket.
 *
 * The two halves are separate players, so the vocal is started after
 * `startMs + offsetMs` — the same gap the recording had. Lyric time is derived
 * from the vocal's own progress, which keeps the highlight locked to the words
 * even if the backing buffered for a moment.
 */
export function KaraokeBubble({ message, mine: _mine, onRetry }: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const meta = message.karaoke;
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(0);
  const [backingUrl, setBackingUrl] = useState<string | null>(message.musicUrl);
  const [playError, setPlayError] = useState(false);

  const owns = useRef(false);
  const vocalTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const pending = !!message.pending;
  const failed = !!message.failed;

  // Imported backing tracks live in the private media bucket.
  useEffect(() => {
    let alive = true;
    if (message.musicUrl || !message.musicPath) return;
    signedMediaUrl(message.musicPath).then(url => {
      if (alive) setBackingUrl(url);
    });
    return () => {
      alive = false;
    };
  }, [message.musicUrl, message.musicPath]);

  const stopAll = useCallback(() => {
    if (vocalTimer.current) {
      clearTimeout(vocalTimer.current);
      vocalTimer.current = null;
    }
    stopAudio();
    stopPreview();
    setPlaying(false);
    setPosition(0);
  }, []);

  /** Stops this performance, but only if this bubble owns it. */
  const stopMe = useCallback(() => {
    if (!owns.current) return;
    owns.current = false;
    stopAll();
  }, [stopAll]);

  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onPlaybackProgress', p => {
        if (owns.current) setPosition(p.positionMs);
      }),
      onAudioEvent('onPlaybackEnd', () => {
        if (!owns.current) return;
        owns.current = false;
        stopAll();
      }),
      onAudioEvent('onPlaybackError', () => {
        if (!owns.current) return;
        owns.current = false;
        stopAll();
        setPlayError(true);
      }),
    ];
    // Registered so a second karaoke anywhere on screen can silence this one.
    const unregister = registerKaraokeStopper(stopMe);
    return () => {
      offs.forEach(off => off());
      unregister();
    };
  }, [stopAll, stopMe]);

  // Leaving the room must not leave a backing track playing.
  useEffect(
    () => () => {
      if (owns.current) {
        owns.current = false;
        stopAll();
      }
    },
    [stopAll]
  );

  const toggle = useCallback(async () => {
    if (!meta || pending || failed) return;
    haptic('light');
    setPlayError(false);

    if (owns.current) {
      owns.current = false;
      stopAll();
      return;
    }

    setBusy(true);
    try {
      // Silence any other karaoke bubble before this one starts.
      stopOtherKaraoke(stopMe);
      await stopAudio();
      stopPreview();
      const vocalSource =
        message.localUri ?? (message.audioPath ? await voiceUrl(message.audioPath) : null);
      if (!vocalSource || !backingUrl) throw new Error('missing audio');

      owns.current = true;
      setPosition(0);
      // Backing first, then the vocal at the same point it entered the take.
      previewAudioUrl(backingUrl);
      const delay = Math.max(0, meta.startMs + meta.offsetMs);
      vocalTimer.current = setTimeout(() => {
        if (!owns.current) return;
        playAudio(vocalSource).catch(() => {
          owns.current = false;
          stopAll();
          setPlayError(true);
        });
      }, delay);
      setPlaying(true);
    } catch {
      owns.current = false;
      stopAll();
      setPlayError(true);
    } finally {
      setBusy(false);
    }
  }, [backingUrl, failed, message.audioPath, message.localUri, meta, pending, stopAll, stopMe]);

  // The same colorful bars a Neural Drop uses, fed by the vocal's envelope.
  const envelope = useMemo(
    () => envelopeFromWaveform(message.waveform, message.id),
    [message.id, message.waveform]
  );

  if (!meta) return null;
  // YouTube-backed drops own their playback (and their embed), so they render
  // through a separate bubble instead of the audio-duet path below.
  if (meta.videoId) return <KaraokeVideoBubble message={message} onRetry={onRetry} />;

  const lyricMs = meta.startMs + meta.offsetMs + position;
  const waveProgress = playing
    ? Math.min(1, position / Math.max(1, message.audioDurationMs ?? 0))
    : 0;
  const caption = pending
    ? 'UPLINK…'
    : failed
    ? 'RETRY UPLINK'
    : playError
    ? 'SIGNAL LOST'
    : 'KARAOKE';

  return (
    <TouchableOpacity
      activeOpacity={0.85}
      onPress={() => {
        if (failed && onRetry) onRetry(message);
        else toggle();
      }}
      accessibilityLabel={playing ? 'Stop karaoke' : 'Play karaoke'}>
      <View style={styles.card}>
        {/* Same compact row as a Neural Drop: button, spectrum, caption. */}
        <View style={styles.row}>
          <View style={[styles.play, playing && styles.playOn]}>
            {busy ? (
              <ActivityIndicator size="small" color={colors.accent} />
            ) : playing ? (
              <View style={styles.stopDot} />
            ) : (
              <Text style={styles.playGlyph}>▶</Text>
            )}
          </View>

          <View style={styles.body}>
            <NeonSpectrum values={envelope} progress={waveProgress} playing={playing} />
            <View style={styles.footer}>
              <Text
                style={[
                  styles.caption,
                  (pending || failed || playError) && styles.captionBusy,
                  playing && styles.captionLive,
                ]}
                numberOfLines={1}>
                {caption}
              </Text>
              <Text style={styles.time}>
                {playing
                  ? clock(Math.max(0, (message.audioDurationMs ?? 0) - position))
                  : clock(message.audioDurationMs ?? 0)}
              </Text>
            </View>
          </View>
        </View>

        {meta.lrc ? (
          <View style={styles.lyrics}>
            <SyncedLyrics lrc={meta.lrc} positionMs={lyricMs} rows={3} />
          </View>
        ) : null}
      </View>
    </TouchableOpacity>
  );
}

const clock = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    card: { width: 210, paddingVertical: 2 },
    row: { flexDirection: 'row', alignItems: 'center' },
    body: { flex: 1 },
    play: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.4)',
      backgroundColor: 'rgba(0, 229, 255, 0.1)',
      marginRight: 10,
    },
    playOn: {
      borderColor: colors.accent,
      backgroundColor: 'rgba(0, 229, 255, 0.18)',
      ...glow(colors.accent, 8, 0.4),
    },
    playGlyph: { color: colors.accent, fontSize: 13, marginLeft: 2 },
    stopDot: { width: 11, height: 11, borderRadius: 2, backgroundColor: colors.accent },
    footer: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginTop: 1,
      paddingLeft: 2,
    },
    caption: {
      fontSize: 9,
      fontWeight: '700',
      letterSpacing: 1.4,
      color: colors.accent,
      opacity: 0.78,
    },
    captionBusy: { color: colors.warning, opacity: 0.9 },
    captionLive: { opacity: 1 },
    time: {
      fontSize: 11,
      color: colors.subtext,
      letterSpacing: 0.4,
      fontVariant: ['tabular-nums'],
    },
    lyrics: {
      marginTop: 9,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(4, 8, 16, 0.55)',
      paddingVertical: 7,
      paddingHorizontal: 8,
    },
  });
