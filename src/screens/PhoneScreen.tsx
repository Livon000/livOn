import React, { useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, ApiError } from '../api';
import { AUTH_REDIRECT } from '../SessionContext';
import { glow, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { Logo, GlowDivider } from '../ui';

export default function PhoneScreen({ navigation }: any) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const { url } = await api.signInWithGoogle(AUTH_REDIRECT);
      // Open Google's consent screen in the system browser.
      await Linking.openURL(url);
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Could not start Google sign-in');
      setBusy(false);
    }
    // On success the deep link returns and SessionContext flips `token`,
    // which unmounts this screen — no need to clear `busy` here.
  };

  return (
    <SafeAreaView style={styles.safe}>
      <View style={styles.body}>
        <View style={styles.logoWrap}>
          <Logo size={92} />
        </View>
        <Text style={styles.title}>SECURE ACCESS</Text>
        <Text style={styles.subtitle}>
          Sign in with your Google account to enter the network.
        </Text>

        {error ? <Text style={styles.error}>{error}</Text> : null}

        <TouchableOpacity
          style={[styles.button, busy && styles.buttonDisabled]}
          onPress={submit}
          disabled={busy}
          activeOpacity={0.85}>
          {busy ? (
            <ActivityIndicator color={colors.bg} />
          ) : (
            <View style={styles.buttonRow}>
              <Text style={styles.gGlyph}>G</Text>
              <Text style={styles.buttonText}>CONTINUE WITH GOOGLE</Text>
            </View>
          )}
        </TouchableOpacity>

        <GlowDivider />
        <Text style={styles.hint}>
          You'll be redirected to Google to choose an account. No password needed on livOn.
        </Text>
      </View>
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    flex: { flex: 1 },
    body: { flex: 1, paddingHorizontal: 24, justifyContent: 'center' },
    logoWrap: { alignItems: 'center', marginBottom: 30 },
    title: {
      fontSize: 22,
      fontWeight: '800',
      color: colors.accent,
      letterSpacing: 4,
      textAlign: 'center',
    },
    subtitle: {
      fontSize: 14,
      color: colors.subtext,
      textAlign: 'center',
      marginTop: 10,
      marginBottom: 30,
      lineHeight: 20,
    },
    buttonRow: { flexDirection: 'row', alignItems: 'center', gap: 10 },
    gGlyph: {
      color: colors.bg,
      fontSize: 17,
      fontWeight: '900',
    },
    button: {
      marginTop: 8,
      backgroundColor: colors.accent,
      borderRadius: 10,
      paddingVertical: 15,
      alignItems: 'center',
      minHeight: 52,
      justifyContent: 'center',
      ...glow(colors.accent, 16, 0.7),
    },
    buttonDisabled: { opacity: 0.5, shadowOpacity: 0 },
    buttonText: { color: colors.bg, fontSize: 15, fontWeight: '800', letterSpacing: 1.5 },
    error: { color: colors.danger, marginTop: 0, marginBottom: 14, fontSize: 14, textAlign: 'center' },
    hint: { color: colors.subtext, fontSize: 12, textAlign: 'center', letterSpacing: 0.3, lineHeight: 17 },
  });
