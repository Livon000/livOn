import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  AppState,
  Linking,
  Modal,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme, useTheme } from '../theme';
import {
  UPDATER_AVAILABLE,
  apkUrlFor,
  downloadAndInstall,
  fetchLatestUpdate,
  getCurrentVersion,
  onUpdateProgress,
  registerUpdateCheckHandler,
  type UpdateManifest,
} from '../updates';

type Phase = 'idle' | 'prompt' | 'downloading' | 'error';

/** How often a foregrounding app re-checks the update server. */
const CHECK_INTERVAL_MS = 10 * 60 * 1000;

/**
 * Checks for a newer APK on launch and when the app returns to the foreground,
 * then owns the download / install UI. Mounted once, above the navigator.
 */
export default function UpdateGate() {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const [manifest, setManifest] = useState<UpdateManifest | null>(null);
  const [phase, setPhase] = useState<Phase>('idle');
  const [progress, setProgress] = useState(0);
  const [error, setError] = useState('');
  const [currentName, setCurrentName] = useState('');

  const lastCheck = useRef(0);
  const checking = useRef(false);
  const dismissedVersion = useRef(0);
  const manifestRef = useRef<UpdateManifest | null>(null);
  const apkUrlRef = useRef<string | null>(null);

  const check = useCallback(async (manual: boolean) => {
    if (!UPDATER_AVAILABLE) {
      if (manual) Alert.alert('Updates unavailable', 'In-app updates are only available in the Android app.');
      return;
    }
    if (checking.current) return;
    if (!manual && Date.now() - lastCheck.current < 60000) return;

    checking.current = true;
    try {
      const found = await fetchLatestUpdate();
      lastCheck.current = Date.now();

      if (!found) {
        if (manual) {
          const version = await getCurrentVersion();
          Alert.alert('You are up to date', `livOn ${version.versionName} is the latest version.`);
        }
        return;
      }

      if (!manual && found.versionCode <= dismissedVersion.current) return;

      const url = await apkUrlFor(found);
      if (!url) throw new Error('No APK is available for this device.');

      manifestRef.current = found;
      apkUrlRef.current = url;
      setManifest(found);
      setError('');
      setProgress(0);
      setPhase('prompt');
    } catch (e: any) {
      if (manual) {
        Alert.alert(
          'Could not check for updates',
          e?.message || 'Check your connection and try again.'
        );
      }
    } finally {
      checking.current = false;
    }
  }, []);

  useEffect(() => {
    if (!UPDATER_AVAILABLE) return;

    getCurrentVersion()
      .then(version => setCurrentName(version.versionName))
      .catch(() => {});

    const unregister = registerUpdateCheckHandler(() => check(true));
    const timer = setTimeout(() => check(false), 2500);
    const sub = AppState.addEventListener('change', state => {
      if (state === 'active' && Date.now() - lastCheck.current > CHECK_INTERVAL_MS) {
        check(false);
      }
    });

    return () => {
      clearTimeout(timer);
      unregister();
      sub.remove();
    };
  }, [check]);

  useEffect(() => {
    if (!UPDATER_AVAILABLE) return;
    return onUpdateProgress(value => {
      setProgress(value);
    });
  }, []);

  const later = () => {
    if (manifestRef.current) dismissedVersion.current = manifestRef.current.versionCode;
    setPhase('idle');
  };

  const startDownload = async () => {
    const update = manifestRef.current;
    const url = apkUrlRef.current;
    if (!update || !url) return;

    setError('');
    setProgress(0);
    setPhase('downloading');
    try {
      await downloadAndInstall(url, update.versionName);
      // The system installer is on screen now; hide our sheet.
      setPhase('idle');
    } catch (e: any) {
      setError(
        e?.code === 'install_permission'
          ? 'Allow livOn to install apps in the settings screen that just opened, then tap Update again.'
          : e?.message || 'The update could not be downloaded.'
      );
      setPhase('error');
    }
  };

  const openLink = () => {
    if (apkUrlRef.current) Linking.openURL(apkUrlRef.current).catch(() => {});
  };

  const visible = phase !== 'idle';
  const percent = Math.max(0, Math.min(100, Math.round(progress * 100)));
  const indeterminate = phase === 'downloading' && progress < 0;

  return (
    <Modal
      visible={visible}
      transparent
      animationType="fade"
      statusBarTranslucent
      onRequestClose={() => {
        if (phase === 'prompt' && !manifest?.mandatory) later();
      }}>
      <View style={styles.backdrop}>
        <LinearGradient
          colors={gradients.voiceGlass}
          locations={[0, 0.55, 1]}
          style={styles.panel}>
          <View style={styles.handle} />

          {phase === 'prompt' && manifest ? (
            <>
              <Text style={styles.eyebrow}>UPDATE AVAILABLE</Text>
              <Text style={styles.title}>livOn {manifest.versionName}</Text>
              {currentName ? (
                <Text style={styles.current}>You have {currentName}</Text>
              ) : null}
              <Text style={styles.notes}>
                {manifest.notes?.trim() || 'A new version is ready with fixes and improvements.'}
              </Text>

              <Pressable
                onPress={startDownload}
                style={({ pressed }) => [styles.primary, pressed && styles.pressed]}>
                <Text style={styles.primaryText}>UPDATE NOW</Text>
              </Pressable>

              {!manifest.mandatory && (
                <Pressable
                  onPress={later}
                  style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}>
                  <Text style={styles.secondaryText}>LATER</Text>
                </Pressable>
              )}
            </>
          ) : null}

          {phase === 'downloading' && manifest ? (
            <>
              <Text style={styles.eyebrow}>DOWNLOADING</Text>
              <Text style={styles.title}>livOn {manifest.versionName}</Text>
              <Text style={styles.notes}>
                Keep livOn open. The Android installer will appear when the download finishes.
              </Text>
              <View style={styles.progressTrack}>
                {indeterminate ? (
                  <ActivityIndicator color={colors.accent} style={styles.spinner} />
                ) : (
                  <View style={[styles.progressFill, { width: `${percent}%` }]} />
                )}
              </View>
              <Text style={styles.percent}>{indeterminate ? 'Starting…' : `${percent}%`}</Text>
            </>
          ) : null}

          {phase === 'error' ? (
            <>
              <Text style={[styles.eyebrow, styles.eyebrowError]}>UPDATE FAILED</Text>
              <Text style={styles.title}>Could not update</Text>
              <Text style={styles.notes}>{error}</Text>

              <Pressable
                onPress={startDownload}
                style={({ pressed }) => [styles.primary, pressed && styles.pressed]}>
                <Text style={styles.primaryText}>TRY AGAIN</Text>
              </Pressable>
              <Pressable
                onPress={openLink}
                style={({ pressed }) => [styles.secondary, pressed && styles.pressed]}>
                <Text style={styles.secondaryText}>OPEN DOWNLOAD LINK</Text>
              </Pressable>
              <Pressable onPress={later} style={({ pressed }) => [styles.close, pressed && styles.pressed]}>
                <Text style={styles.closeText}>CLOSE</Text>
              </Pressable>
            </>
          ) : null}
        </LinearGradient>
      </View>
    </Modal>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    backdrop: {
      flex: 1,
      backgroundColor: 'rgba(2, 4, 10, 0.82)',
      justifyContent: 'center',
      paddingHorizontal: 24,
    },
    panel: {
      borderRadius: 24,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.24)',
      paddingHorizontal: 20,
      paddingTop: 12,
      paddingBottom: 20,
      ...glow(colors.glow, 28, 0.3),
    },
    handle: {
      alignSelf: 'center',
      width: 42,
      height: 4,
      borderRadius: 2,
      backgroundColor: 'rgba(107, 140, 174, 0.55)',
      marginBottom: 18,
    },
    eyebrow: {
      color: colors.accentDim,
      fontSize: 10,
      letterSpacing: 2.4,
      fontWeight: '700',
      marginBottom: 6,
    },
    eyebrowError: { color: colors.danger },
    title: { color: colors.text, fontSize: 22, fontWeight: '800', letterSpacing: 0.4 },
    current: { color: colors.subtext, fontSize: 12, marginTop: 4 },
    notes: {
      color: colors.subtext,
      fontSize: 14,
      lineHeight: 21,
      marginTop: 14,
      marginBottom: 20,
    },
    progressTrack: {
      height: 8,
      borderRadius: 4,
      overflow: 'hidden',
      backgroundColor: 'rgba(30, 45, 66, 0.9)',
      justifyContent: 'center',
    },
    progressFill: {
      height: '100%',
      borderRadius: 4,
      backgroundColor: colors.accent,
      ...glow(colors.accent, 10, 0.7),
    },
    spinner: { marginVertical: -6 },
    percent: {
      color: colors.accent,
      fontSize: 12,
      fontWeight: '700',
      letterSpacing: 1.4,
      textAlign: 'center',
      marginTop: 10,
    },
    primary: {
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 15,
      alignItems: 'center',
      ...glow(colors.primary, 14, 0.7),
    },
    primaryText: { color: colors.onPrimary, fontSize: 14, fontWeight: '900', letterSpacing: 2 },
    secondary: {
      marginTop: 8,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(30, 77, 107, 0.9)',
      paddingVertical: 13,
      alignItems: 'center',
    },
    secondaryText: { color: colors.subtext, fontSize: 12, fontWeight: '800', letterSpacing: 2 },
    close: { marginTop: 12, alignItems: 'center', paddingVertical: 6 },
    closeText: { color: colors.subtext, fontSize: 11, letterSpacing: 2, fontWeight: '700' },
    pressed: { opacity: 0.65 },
  });
