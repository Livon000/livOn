import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, Text, View } from 'react-native';
import { voiceUrl, type Message } from '../api';
import { onAudioEvent, playAudio, stopAudio, supportsVoice } from '../audio';
import { haptic } from '../haptics';
import { registerKaraokeStopper, stopOtherKaraoke } from '../karaokePlayback';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import YoutubePlayer, { type YoutubePlayerHandle } from './YoutubePlayer';
import { NeonSpectrum, envelopeFromWaveform } from './NeonSpectrum';
import SyncedLyrics from './SyncedLyrics';

type Props = {
  message: Message;
  onRetry?: (message: Message) => void;
};

/**
 * A karaoke drop, presented as an audio message — never a video.
 *
 * What is sent is only the vocal take (the private `voice` file); the backing
 * is referenced by video id, never uploaded. Tapping play starts the YouTube
 * backing and the vocal together, so the receiver hears the whole performance:
 * their voice mixed over the tune, with nothing but an audio row on screen.
 *
 * The backing player has to exist to make sound, so it is mounted off-screen
 * (not layered over the bubble) for the duration of playback and torn down on
 * stop, which is also the only way to keep YouTube from pausing it.
 *
 * Ownership is tracked in `owns` rather than inferred from state: the audio
 * events are global, and a bubble that did not start the vocal must never stop
 * the one that did.
 */
export default function KaraokeVideoBubble({ message, onRetry }: Props) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const meta = message.karaoke;

  const [active, setActive] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [busy, setBusy] = useState(false);
  const [position, setPosition] = useState(0);
  const [playError, setPlayError] = useState(false);

  const playerRef = useRef<YoutubePlayerHandle>(null);
  const vocalStarted = useRef(false);
  const vocalSource = useRef<string | null>(null);
  /** True only while this bubble is the one performing. */
  const owns = useRef(false);

  const pending = !!message.pending;
  const failed = !!message.failed;
  const videoId = meta?.videoId ?? null;

  const stop = useCallback(() => {
    owns.current = false;
    vocalStarted.current = false;
    stopAudio();
    playerRef.current?.pause();
    setPlaying(false);
    setPosition(0);
    setActive(false);
  }, []);

  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onPlaybackEnd', () => {
        if (owns.current) stop();
      }),
      onAudioEvent('onPlaybackError', () => {
        if (!owns.current) return;
        setPlayError(true);
        stop();
      }),
    ];
    // A second karaoke breathing near this one must silence it too.
    const unregister = registerKaraokeStopper(stop);
    return () => {
      offs.forEach(off => off());
      unregister();
    };
  }, [stop]);

  useEffect(() => () => stop(), [stop]);

  const toggle = async () => {
    if (!meta || !videoId || pending || failed) return;
    haptic('light');
    setPlayError(false);

    if (owns.current) {
      stop();
      return;
    }

    setBusy(true);
    try {
      // Never let two performances overlap.
      stopOtherKaraoke(stop);
      await stopAudio();
      if (!vocalSource.current) {
        vocalSource.current =
          message.localUri ?? (message.audioPath ? await voiceUrl(message.audioPath) : null);
      }
      if (!vocalSource.current) throw new Error('missing vocal');
      vocalStarted.current = false;
      owns.current = true;
      setPosition(0);
      setActive(true);
      setPlaying(true);
    } catch {
      owns.current = false;
      setPlayError(true);
      setPlaying(false);
      setActive(false);
    } finally {
      setBusy(false);
    }
  };

  /**
   * The video timeline is the shared clock: the vocal starts at `startMs` (the
   * point in the backing where the recording began) shifted by the sender's
   * calibration.
   */
  const cueMs = Math.max(0, (meta?.startMs ?? 0) + (meta?.offsetMs ?? 0));

  const onProgress = (positionMs: number) => {
    if (!owns.current) return;
    setPosition(positionMs);
    if (!vocalStarted.current && positionMs >= cueMs && vocalSource.current) {
      vocalStarted.current = true;
      playAudio(vocalSource.current).catch(() => {
        setPlayError(true);
        stop();
      });
    }
  };

  // Same colorful bars as a Neural Drop, drawn from the vocal's envelope.
  const envelope = useMemo(
    () => envelopeFromWaveform(message.waveform, message.id),
    [message.id, message.waveform]
  );

  if (!meta) return null;

  const caption = pending
    ? 'UPLINK…'
    : failed
    ? 'RETRY UPLINK'
    : playError
    ? 'SIGNAL LOST'
    : 'KARAOKE';

  const takeMs = message.audioDurationMs ?? 0;
  const totalMs = Math.max(1, cueMs + takeMs);
  const progress = playing ? Math.min(1, position / totalMs) : 0;

  return (
    <Pressable
      onPress={() => {
        if (failed && onRetry) onRetry(message);
        else toggle();
      }}
      accessibilityLabel={playing ? 'Stop karaoke' : 'Play karaoke'}
      style={({ pressed }) => [styles.card, pressed && styles.pressed]}>
      {/* Audio only: the backing plays from off-screen so no video shows. */}
      {active && videoId ? (
        <View style={styles.hiddenPlayer} pointerEvents="none">
          <YoutubePlayer
            ref={playerRef}
            videoId={videoId}
            height={PLAYER_SIZE}
            playOnReady
            onProgress={onProgress}
            onState={state => {
              if (!owns.current) return;
              if (state === 'ended') stop();
            }}
            onError={() => {
              if (!owns.current) return;
              setPlayError(true);
              stop();
            }}
          />
        </View>
      ) : null}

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
          <NeonSpectrum values={envelope} progress={progress} playing={playing} />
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
              {playing ? clock(Math.max(0, takeMs - position)) : clock(takeMs)}
            </Text>
          </View>
        </View>
      </View>

      {meta.lrc ? (
        <View style={styles.lyrics}>
          {/* LRC timestamps are the video's own timeline. */}
          <SyncedLyrics lrc={meta.lrc} positionMs={position} rows={3} />
        </View>
      ) : null}
    </Pressable>
  );
}

const clock = (ms: number) => {
  const total = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`;
};

/** The IFrame player needs a real viewport to start audio; it lives off-card. */
const PLAYER_SIZE = 200;

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    card: { width: 210, overflow: 'hidden', paddingVertical: 2 },
    pressed: { opacity: 0.9 },
    row: { flexDirection: 'row', alignItems: 'center' },
    body: { flex: 1 },
    hiddenPlayer: {
      position: 'absolute',
      top: 0,
      left: -PLAYER_SIZE - 8,
      width: PLAYER_SIZE,
      height: PLAYER_SIZE,
      opacity: 0.01,
      backgroundColor: '#000',
    },
    play: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.4)',
      backgroundColor: 'rgba(0, 229, 255, 0.10)',
      marginRight: 10,
    },
    playOn: {
      borderColor: colors.accent,
      backgroundColor: 'rgba(0, 229, 255, 0.16)',
      ...glow(colors.accent, 8, 0.35),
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
      marginTop: 8,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(4, 8, 16, 0.55)',
      paddingVertical: 6,
      paddingHorizontal: 8,
    },
  });
