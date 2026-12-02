import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  cancelRecording,
  ensureMicPermission,
  formatDuration,
  hasMicPermission,
  onAudioEvent,
  playAudio,
  startRecording,
  stopAudio,
  stopRecording,
  supportsVoice,
  type Take,
} from '../audio';
import { fetchSyncedLyrics, type KaraokeMeta } from '../karaoke';
import YoutubePlayer, { type YoutubePlayerHandle, type YtState } from '../components/YoutubePlayer';
import YoutubePicker from '../components/YoutubePicker';
import SyncedLyrics from '../components/SyncedLyrics';
import { haptic } from '../haptics';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme, useTheme } from '../theme';
import { type YoutubeVideo } from '../youtube';

type YoutubeBacking = {
  source: 'youtube';
  videoId: string;
  title: string;
  artist: string;
  artUrl: string;
  durationMs: number;
};

type Props = {
  visible: boolean;
  onClose: () => void;
  onSend: (payload: {
    take: Take;
    backing: YoutubeBacking;
    meta: KaraokeMeta;
  }) => Promise<void> | void;
};

const RECORD_MAX_MS = 5 * 60 * 1000;
const OFFSET_STEP = 50;
const OFFSET_MAX = 400;

/**
 * Karaoke composer, backed by YouTube.
 *
 * Search returns embeddable karaoke videos; the official IFrame player plays
 * one on screen while the microphone records the user's voice. Only the vocal
 * is uploaded — the video is never downloaded or re-hosted, and the recipient
 * plays the same video in sync with the take.
 *
 * Wired headphones are the physical requirement: with the speaker on, the mic
 * captures the video too and the two cannot be separated.
 */
export default function KaraokeScreen({ visible, onClose, onSend }: Props) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const insets = useSafeAreaInsets();

  const [picker, setPicker] = useState(false);
  const [video, setVideo] = useState<YoutubeVideo | null>(null);
  const [lrc, setLrc] = useState('');
  const [lyricsBusy, setLyricsBusy] = useState(false);
  /** null until a take has been stopped. */
  const [take, setTake] = useState<Take | null>(null);
  const [recording, setRecording] = useState(false);
  const [recordMs, setRecordMs] = useState(0);
  const [level, setLevel] = useState(0);
  const [offsetMs, setOffsetMs] = useState(0);
  const [sending, setSending] = useState(false);
  /** Headphone pre-flight. Inline rather than an Alert: closing a dialog on
   * Android leaves the hosting Modal deaf to touches. */
  const [confirming, setConfirming] = useState(false);
  /** True between "START SINGING" and the video's first audible frame. */
  const [arming, setArming] = useState(false);
  const [notice, setNotice] = useState('');
  const [videoError, setVideoError] = useState(false);
  /** Video position, drives lyric highlight and the vocal after offset. */
  const [videoMs, setVideoMs] = useState(0);
  const [previewing, setPreviewing] = useState(false);

  const playerRef = useRef<YoutubePlayerHandle>(null);
  const recordingRef = useRef(false);
  const previewingRef = useRef(false);
  const vocalStartedRef = useRef(false);
  const takeRef = useRef<Take | null>(null);
  /** Waiting for the backing to actually play before the mic opens. */
  const pendingStartRef = useRef(false);
  const armTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const playerStateRef = useRef<YtState>('unstarted');
  /** Latest player position, readable without waiting for a re-render. */
  const videoMsRef = useRef(0);
  /** Where in the backing track this take begins — sent with the drop. */
  const startMsRef = useRef(0);

  takeRef.current = take;

  const clearArmTimer = useCallback(() => {
    if (armTimerRef.current) {
      clearTimeout(armTimerRef.current);
      armTimerRef.current = null;
    }
  }, []);

  const stopPreview = useCallback(() => {
    previewingRef.current = false;
    setPreviewing(false);
    stopAudio();
    playerRef.current?.pause();
    playerRef.current?.seek(0);
    videoMsRef.current = 0;
    setVideoMs(0);
  }, []);

  const reset = useCallback(() => {
    if (recordingRef.current) {
      recordingRef.current = false;
      cancelRecording().catch(() => {});
    }
    clearArmTimer();
    pendingStartRef.current = false;
    playerStateRef.current = 'unstarted';
    videoMsRef.current = 0;
    startMsRef.current = 0;
    previewingRef.current = false;
    playerRef.current?.pause();
    stopAudio();
    setPicker(false);
    setVideo(null);
    setLrc('');
    setTake(null);
    setRecording(false);
    setArming(false);
    setRecordMs(0);
    setLevel(0);
    setOffsetMs(0);
    setVideoMs(0);
    setPreviewing(false);
    setLyricsBusy(false);
    setConfirming(false);
    setNotice('');
    setVideoError(false);
  }, [clearArmTimer]);

  useEffect(() => {
    if (visible) return;
    reset();
  }, [visible, reset]);

  useEffect(
    () => () => {
      // The sheet can be swiped away mid-take; never leave the recorder live.
      if (recordingRef.current) cancelRecording().catch(() => {});
      if (armTimerRef.current) clearTimeout(armTimerRef.current);
      pendingStartRef.current = false;
      previewingRef.current = false;
      stopAudio();
    },
    []
  );

  const choose = async (picked: YoutubeVideo) => {
    setPicker(false);
    setVideo(picked);
    setLrc('');
    setTake(null);
    setVideoMs(0);
    setVideoError(false);
    setNotice('');
    setLyricsBusy(true);
    try {
      // Karaoke uploads often carry "(Karaoke Version)" in the title, which
      // confuses a strict match; LRCLIB still resolves the original song.
      const found = await fetchSyncedLyrics(picked.title, picked.channel, picked.durationMs);
      setLrc(found ?? '');
    } finally {
      setLyricsBusy(false);
    }
  };

  /** Mic permission, then the headphone warning; no system dialog involved. */
  const requestStart = async () => {
    if (!video || !supportsVoice) return;
    setNotice('');
    const granted = (await hasMicPermission()) || (await ensureMicPermission());
    if (!granted) {
      setNotice('Allow microphone access to record your take.');
      return;
    }
    setConfirming(true);
  };

  /**
   * Opens the microphone on the video's first audible frame, so the take
   * starts exactly where the backing does. Anything buffered before that point
   * is simply not part of the recording — which is why `startMs` below is
   * measured instead of assumed.
   */
  const beginTake = useCallback(async () => {
    if (recordingRef.current) return;
    try {
      await startRecording(RECORD_MAX_MS);
    } catch {
      setArming(false);
      setNotice('The microphone is busy. Try again.');
      playerRef.current?.pause();
      return;
    }
    // We always start the backing from zero, so anything a stale position tick
    // left behind would desync the take. Trust only a plausible value.
    const measured = videoMsRef.current;
    startMsRef.current = measured > 0 && measured < 3000 ? measured : 0;
    setTake(null);
    setRecordMs(0);
    setLevel(0);
    setArming(false);
    recordingRef.current = true;
    setRecording(true);
    haptic('medium');
  }, []);

  /**
   * Asks the backing to play from the top; the mic opens when the player
   * reports `playing`. Starting the recorder first would make the vocal lead
   * the music by however long the video took to buffer.
   */
  const startTake = () => {
    if (!video || pendingStartRef.current) return;
    setConfirming(false);
    setVideoError(false);
    setVideoMs(0);
    setNotice('');
    setArming(true);
    pendingStartRef.current = true;
    clearArmTimer();

    const begin = () => {
      // Forget the old position before the seek so a queued tick cannot be
      // mistaken for the new start point.
      videoMsRef.current = 0;
      setVideoMs(0);
      playerRef.current?.seek(0);
      playerRef.current?.play();
    };

    // A player that is already rolling will not emit another `playing` event,
    // so bounce it through paused first (e.g. right after a preview).
    if (playerStateRef.current === 'playing') {
      playerRef.current?.pause();
      setTimeout(begin, 150);
    } else {
      begin();
    }

    // Never leave the user staring at "GET READY" if the video is blocked.
    armTimerRef.current = setTimeout(() => {
      if (!pendingStartRef.current) return;
      pendingStartRef.current = false;
      setArming(false);
      setVideoError(true);
      setNotice("The video didn't start. Pick another karaoke upload.");
      playerRef.current?.pause();
    }, 10000);
  };

  /** Abandons a start that has not reached the microphone yet. */
  const cancelStart = () => {
    if (!pendingStartRef.current) return;
    pendingStartRef.current = false;
    clearArmTimer();
    setArming(false);
    playerRef.current?.pause();
    playerRef.current?.seek(0);
    videoMsRef.current = 0;
    setVideoMs(0);
  };

  const finish = useCallback(async (discard = false) => {
    if (!recordingRef.current) return;
    recordingRef.current = false;
    setRecording(false);
    setLevel(0);
    playerRef.current?.pause();
    playerRef.current?.seek(0);
    if (discard) {
      await cancelRecording().catch(() => {});
      setRecordMs(0);
      return;
    }
    try {
      const next = await stopRecording();
      if (next.durationMs < 700) {
        setRecordMs(0);
        return;
      }
      setTake(next);
      setRecordMs(next.durationMs);
      haptic('light');
    } catch {
      setRecordMs(0);
    }
  }, []);

  useEffect(() => {
    if (!supportsVoice) return;
    const offs = [
      onAudioEvent('onRecordingProgress', p => {
        if (!recordingRef.current) return;
        setRecordMs(p.durationMs);
        setLevel(Math.min(1, Math.sqrt(Math.max(0, p.amplitude) / 32767)));
      }),
      onAudioEvent('onRecordingMax', () => finish(false)),
    ];
    return () => offs.forEach(off => off());
  }, [finish]);

  /** Video clock: song position for lyrics, and the vocal cue while auditioning. */
  const onVideoProgress = (positionMs: number) => {
    videoMsRef.current = positionMs;
    setVideoMs(positionMs);
    if (!previewingRef.current) return;
    const current = takeRef.current;
    if (!current) return;
    const cue = Math.max(0, startMsRef.current + offsetMs);
    if (!vocalStartedRef.current && positionMs >= cue) {
      vocalStartedRef.current = true;
      playAudio(current.path).catch(() => {
        previewingRef.current = false;
        setPreviewing(false);
        playerRef.current?.pause();
      });
    }
    if (vocalStartedRef.current && positionMs >= cue + current.durationMs) {
      stopPreview();
    }
  };

  const audition = () => {
    if (!take) return;
    if (previewingRef.current) {
      stopPreview();
      return;
    }
    previewingRef.current = true;
    vocalStartedRef.current = false;
    setPreviewing(true);
    setVideoMs(startMsRef.current);
    playerRef.current?.seek(startMsRef.current / 1000);
    playerRef.current?.play();
  };

  const send = async () => {
    if (!take || !video || sending) return;
    setSending(true);
    try {
      previewingRef.current = false;
      stopAudio();
      playerRef.current?.pause();
      await onSend({
        take,
        backing: {
          source: 'youtube',
          videoId: video.videoId,
          title: video.title,
          artist: video.channel,
          artUrl: video.thumbnail,
          durationMs: video.durationMs,
        },
        meta: {
          startMs: Math.max(0, startMsRef.current),
          offsetMs,
          lrc,
          title: video.title,
          artist: video.channel,
          videoId: video.videoId,
        },
      });
      reset();
      onClose();
    } finally {
      setSending(false);
    }
  };

  const nudge = (delta: number) => {
    setOffsetMs(prev => Math.max(-OFFSET_MAX, Math.min(OFFSET_MAX, prev + delta)));
  };

  return (
    <Modal visible={visible} animationType="slide" statusBarTranslucent onRequestClose={onClose}>
      <View style={styles.backdrop}>
        <LinearGradient
          colors={gradients.voiceGlass}
          locations={[0, 0.5, 1]}
          style={[styles.sheet, { paddingTop: insets.top + 14, paddingBottom: insets.bottom + 16 }]}>
          <View style={styles.header}>
            <View>
              <Text style={styles.eyebrow}>KARAOKE</Text>
              <Text style={styles.title}>Sing it your way</Text>
            </View>
            <Pressable
              onPress={() => {
                if (recording) finish(true);
                onClose();
              }}
              style={styles.closeBtn}>
              <Text style={styles.closeText}>✕</Text>
            </Pressable>
          </View>

          {!video ? (
            <View style={styles.intro}>
              <Text style={styles.introGlyph}>🎤</Text>
              <Text style={styles.introTitle}>Any karaoke track on YouTube</Text>
              <Text style={styles.introText}>
                Search YouTube for an instrumental or karaoke version, watch the lyrics on the
                video, and record your voice over it. Your take is sent as one karaoke bubble — the
                other side hears you with the same video.
              </Text>
              <Pressable
                onPress={() => {
                  haptic('light');
                  setPicker(true);
                }}
                style={styles.pickBtn}>
                <LinearGradient
                  colors={gradients.cta}
                  start={{ x: 0, y: 0 }}
                  end={{ x: 1, y: 1 }}
                  style={styles.pickFill}>
                  <Text style={styles.pickText}>FIND A SONG</Text>
                </LinearGradient>
              </Pressable>
            </View>
          ) : (
            <ScrollView
              style={styles.body}
              contentContainerStyle={styles.bodyContent}
              showsVerticalScrollIndicator={false}
              keyboardShouldPersistTaps="handled">
              <View style={styles.trackCard}>
                <View style={styles.trackInfo}>
                  <Text style={styles.trackEyebrow}>KARAOKE VIDEO</Text>
                  <Text style={styles.trackTitle} numberOfLines={1}>
                    {video.title}
                  </Text>
                  <Text style={styles.trackArtist} numberOfLines={1}>
                    {video.channel}
                    {video.durationMs ? ` · ${formatDuration(video.durationMs)}` : ''}
                  </Text>
                </View>
                <Pressable
                  onPress={() => {
                    if (recording) return;
                    stopPreview();
                    setPicker(true);
                  }}
                  style={styles.changeBtn}>
                  <Text style={styles.changeText}>CHANGE</Text>
                </Pressable>
              </View>

              <View style={styles.playerCard}>
                <YoutubePlayer
                  ref={playerRef}
                  videoId={video.videoId}
                  height={200}
                  onProgress={onVideoProgress}
                  onError={() => {
                    setVideoError(true);
                    if (recordingRef.current) finish(false);
                    else if (pendingStartRef.current) cancelStart();
                  }}
                  onState={state => {
                    playerStateRef.current = state;
                    if (state === 'playing' && pendingStartRef.current) {
                      // The backing is audible now: open the mic on this frame.
                      pendingStartRef.current = false;
                      clearArmTimer();
                      beginTake();
                    }
                    if (state === 'ended') {
                      if (recordingRef.current) finish(false);
                      else if (previewingRef.current) stopPreview();
                    }
                  }}
                />
                {videoError ? (
                  <Text style={styles.playerError}>
                    This video won't play here. Pick another karaoke upload.
                  </Text>
                ) : null}
              </View>

              <View style={[styles.lyricsPanel, !lrc && styles.lyricsPanelEmpty]}>
                {lyricsBusy ? (
                  <View style={styles.lyricsBusy}>
                    <ActivityIndicator size="small" color={colors.accent} />
                    <Text style={styles.lyricsBusyText}>Finding synced lyrics…</Text>
                  </View>
                ) : lrc ? (
                  <SyncedLyrics
                    lrc={lrc}
                    positionMs={recording || previewing ? videoMs : 0}
                    rows={3}
                    variant="large"
                  />
                ) : (
                  <Text style={styles.noLyrics}>
                    Lyrics are in the video — sing along on screen.
                  </Text>
                )}
              </View>

              <View style={styles.offsetRow}>
                <View style={{ flex: 1 }}>
                  <Text style={styles.offsetLabel}>VOICE SYNC</Text>
                  <Text style={styles.offsetHint}>Bluetooth late? Nudge the vocal.</Text>
                </View>
                <Pressable onPress={() => nudge(-OFFSET_STEP)} style={styles.nudge}>
                  <Text style={styles.nudgeText}>−</Text>
                </Pressable>
                <Text style={styles.offsetValue}>
                  {offsetMs > 0 ? '+' : ''}
                  {offsetMs}ms
                </Text>
                <Pressable onPress={() => nudge(OFFSET_STEP)} style={styles.nudge}>
                  <Text style={styles.nudgeText}>+</Text>
                </Pressable>
              </View>

              {confirming ? (
                <View style={styles.confirmCard}>
                  <Text style={styles.confirmTitle}>Wear wired headphones</Text>
                  <Text style={styles.confirmText}>
                    The video plays out loud while you record. Wired headphones keep the mic on
                    your voice only; with Bluetooth, fix the delay with the sync slider afterwards.
                  </Text>
                  <View style={styles.actions}>
                    <Pressable
                      onPress={() => setConfirming(false)}
                      style={[styles.action, styles.actionGhost]}>
                      <Text style={styles.actionGhostText}>CANCEL</Text>
                    </Pressable>
                    <Pressable onPress={startTake} style={[styles.action, styles.actionHot]}>
                      <Text style={styles.actionHotText}>START SINGING</Text>
                    </Pressable>
                  </View>
                </View>
              ) : take ? (
                <View style={styles.review}>
                  <View style={styles.reviewHead}>
                    <Text style={styles.reviewTime}>{formatDuration(take.durationMs)}</Text>
                    <Text style={styles.reviewHint}>Your take is ready</Text>
                    <Pressable
                      onPress={() => {
                        if (previewing) stopPreview();
                        setTake(null);
                        setRecordMs(0);
                        setVideoMs(0);
                      }}>
                      <Text style={styles.redo}>REDO</Text>
                    </Pressable>
                  </View>
                  <View style={styles.actions}>
                    <Pressable onPress={audition} style={[styles.action, styles.actionGhost]}>
                      <Text style={styles.actionGhostText}>{previewing ? 'STOP' : 'PREVIEW'}</Text>
                    </Pressable>
                    <Pressable
                      onPress={send}
                      disabled={sending}
                      style={[styles.action, styles.actionHot]}>
                      {sending ? (
                        <ActivityIndicator size="small" color={colors.onPrimary} />
                      ) : (
                        <Text style={styles.actionHotText}>SEND</Text>
                      )}
                    </Pressable>
                  </View>
                </View>
              ) : recording ? (
                <View style={styles.recordLive}>
                  <View style={styles.liveDot} />
                  <Text style={styles.liveText}>RECORDING · {formatDuration(recordMs)}</Text>
                  <View style={styles.meter}>
                    {[0.4, 0.7, 1, 0.7, 0.4].map((m, i) => (
                      <View key={i} style={[styles.meterBar, { height: 4 + level * 20 * m }]} />
                    ))}
                  </View>
                  <Pressable onPress={() => finish(false)} style={[styles.action, styles.actionHot]}>
                    <Text style={styles.actionHotText}>STOP & KEEP</Text>
                  </Pressable>
                </View>
              ) : arming ? (
                <View style={styles.armingCard}>
                  <ActivityIndicator size="small" color={colors.accent} />
                  <Text style={styles.armingText}>GET READY — recording starts with the video</Text>
                  <Pressable onPress={cancelStart} style={styles.armingCancel}>
                    <Text style={styles.armingCancelText}>CANCEL</Text>
                  </Pressable>
                </View>
              ) : (
                <Pressable onPress={requestStart} style={styles.recordBtn} disabled={videoError}>
                  <LinearGradient
                    colors={gradients.cta}
                    start={{ x: 0, y: 0 }}
                    end={{ x: 1, y: 1 }}
                    style={styles.recordFill}>
                    <Text style={styles.recordGlyph}>●</Text>
                    <Text style={styles.recordText}>START SINGING</Text>
                  </LinearGradient>
                </Pressable>
              )}

              {notice ? <Text style={styles.notice}>{notice}</Text> : null}

              <Text style={styles.tip}>
                Only your vocal is uploaded. The video plays from YouTube on both phones.
              </Text>
            </ScrollView>
          )}
        </LinearGradient>
      </View>

      <YoutubePicker
        visible={picker}
        inline
        onClose={() => setPicker(false)}
        onSelect={choose}
      />
    </Modal>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    backdrop: { flex: 1, backgroundColor: colors.bg },
    sheet: { flex: 1, paddingHorizontal: 18 },
    header: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
    eyebrow: { color: colors.accentDim, fontSize: 10, letterSpacing: 2.4, fontWeight: '700' },
    title: { color: colors.text, fontSize: 22, fontWeight: '800', marginTop: 2 },
    closeBtn: {
      width: 36,
      height: 36,
      borderRadius: 18,
      borderWidth: 1,
      borderColor: 'rgba(30, 77, 107, 0.7)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    closeText: { color: colors.subtext, fontSize: 15 },
    intro: { flex: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 12 },
    introGlyph: { fontSize: 52, marginBottom: 14 },
    introTitle: { color: colors.text, fontSize: 19, fontWeight: '700', textAlign: 'center' },
    introText: {
      color: colors.subtext,
      fontSize: 13,
      lineHeight: 20,
      textAlign: 'center',
      marginTop: 10,
    },
    pickBtn: { marginTop: 24, borderRadius: 16, overflow: 'hidden' },
    pickFill: { paddingHorizontal: 30, paddingVertical: 14 },
    pickText: { color: colors.onPrimary, fontSize: 12, fontWeight: '800', letterSpacing: 1.6 },
    body: { flex: 1, marginTop: 16 },
    bodyContent: { paddingBottom: 12 },
    trackCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 16,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.22)',
      backgroundColor: 'rgba(9, 15, 27, 0.7)',
      padding: 12,
    },
    trackInfo: { flex: 1 },
    trackEyebrow: {
      color: colors.accentDim,
      fontSize: 9,
      fontWeight: '800',
      letterSpacing: 1.8,
    },
    trackTitle: { color: colors.text, fontSize: 15, fontWeight: '700', marginTop: 3 },
    trackArtist: { color: colors.subtext, fontSize: 11.5, marginTop: 2 },
    changeBtn: { paddingHorizontal: 10, paddingVertical: 6 },
    changeText: { color: colors.accent, fontSize: 9.5, fontWeight: '800', letterSpacing: 1.4 },
    playerCard: { marginTop: 12 },
    playerError: {
      color: colors.danger,
      fontSize: 11,
      lineHeight: 16,
      marginTop: 6,
      textAlign: 'center',
    },
    lyricsPanel: {
      marginTop: 12,
      minHeight: 110,
      justifyContent: 'center',
      borderRadius: 18,
      borderWidth: 1,
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(4, 8, 16, 0.6)',
      paddingVertical: 12,
      paddingHorizontal: 12,
    },
    lyricsPanelEmpty: { minHeight: 54 },
    lyricsBusy: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
    lyricsBusyText: { color: colors.subtext, fontSize: 12, marginLeft: 8 },
    noLyrics: {
      color: colors.subtext,
      fontSize: 12,
      lineHeight: 17,
      textAlign: 'center',
    },
    offsetRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: 'rgba(22, 36, 61, 0.9)',
      backgroundColor: 'rgba(9, 15, 27, 0.6)',
      paddingHorizontal: 12,
      paddingVertical: 10,
    },
    offsetLabel: { color: colors.text, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
    offsetHint: { color: colors.subtext, fontSize: 10.5, marginTop: 2 },
    nudge: {
      width: 30,
      height: 30,
      borderRadius: 9,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.3)',
      alignItems: 'center',
      justifyContent: 'center',
    },
    nudgeText: { color: colors.accent, fontSize: 16, fontWeight: '700', marginTop: -1 },
    offsetValue: {
      color: colors.accent,
      fontSize: 12,
      fontWeight: '700',
      width: 62,
      textAlign: 'center',
      fontVariant: ['tabular-nums'],
    },
    confirmCard: {
      marginTop: 14,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: 'rgba(255, 176, 32, 0.4)',
      backgroundColor: 'rgba(255, 176, 32, 0.07)',
      padding: 14,
    },
    confirmTitle: { color: colors.text, fontSize: 14, fontWeight: '700' },
    confirmText: {
      color: colors.subtext,
      fontSize: 11.5,
      lineHeight: 17,
      marginTop: 6,
    },
    notice: {
      color: colors.warning,
      fontSize: 11.5,
      textAlign: 'center',
      marginTop: 10,
    },
    recordBtn: { marginTop: 14, borderRadius: 16, overflow: 'hidden' },
    recordFill: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 15,
    },
    recordGlyph: { color: colors.onPrimary, fontSize: 13, marginRight: 9 },
    recordText: { color: colors.onPrimary, fontSize: 12.5, fontWeight: '800', letterSpacing: 1.8 },
    recordLive: {
      marginTop: 14,
      alignItems: 'center',
      borderRadius: 16,
      borderWidth: 1,
      borderColor: 'rgba(255, 77, 109, 0.4)',
      backgroundColor: 'rgba(255, 77, 109, 0.06)',
      padding: 14,
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
    },
    liveDot: {
      width: 8,
      height: 8,
      borderRadius: 4,
      backgroundColor: colors.danger,
      marginRight: 8,
    },
    liveText: { color: colors.text, fontSize: 12, fontWeight: '700', letterSpacing: 1.2 },
    armingCard: {
      marginTop: 14,
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 16,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.32)',
      backgroundColor: 'rgba(0, 229, 255, 0.06)',
      paddingVertical: 12,
      paddingHorizontal: 14,
    },
    armingText: {
      flex: 1,
      color: colors.text,
      fontSize: 11,
      fontWeight: '700',
      letterSpacing: 0.6,
      marginLeft: 10,
    },
    armingCancel: { paddingHorizontal: 8, paddingVertical: 6 },
    armingCancelText: {
      color: colors.accent,
      fontSize: 9.5,
      fontWeight: '800',
      letterSpacing: 1.2,
    },
    meter: { flexDirection: 'row', alignItems: 'center', marginHorizontal: 12, height: 24 },
    meterBar: { width: 3, borderRadius: 2, backgroundColor: colors.accent, marginHorizontal: 1.5 },
    review: { marginTop: 14 },
    reviewHead: { flexDirection: 'row', alignItems: 'center' },
    reviewTime: { color: colors.text, fontSize: 15, fontWeight: '700' },
    reviewHint: { color: colors.subtext, fontSize: 11.5, marginLeft: 8, flex: 1 },
    redo: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 1.4 },
    actions: { flexDirection: 'row', marginTop: 12 },
    action: {
      flex: 1,
      height: 46,
      borderRadius: 14,
      alignItems: 'center',
      justifyContent: 'center',
      marginHorizontal: 4,
    },
    actionGhost: {
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.3)',
      backgroundColor: 'rgba(0, 229, 255, 0.06)',
    },
    actionGhostText: { color: colors.accent, fontSize: 11.5, fontWeight: '800', letterSpacing: 1.6 },
    actionHot: {
      backgroundColor: colors.accent,
      ...glow(colors.accent, 12, 0.4),
    },
    actionHotText: { color: colors.onPrimary, fontSize: 11.5, fontWeight: '800', letterSpacing: 1.6 },
    tip: {
      color: 'rgba(107, 140, 174, 0.7)',
      fontSize: 10,
      lineHeight: 15,
      textAlign: 'center',
      marginTop: 12,
      paddingHorizontal: 10,
    },
  });
