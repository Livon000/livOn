import React, { useState } from 'react';
import {
  ActivityIndicator,
  Linking,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { api, ApiError } from '../api';
import { AUTH_REDIRECT } from '../SessionContext';
import { glow, TYPOGRAPHY, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { Logo, GlowDivider } from '../ui';

export default function PhoneScreen({ navigation }: any) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // Dev builds can sign in with a password instead of the OAuth browser: the
  // Google chooser is unreliable on some networks, and a real session is the
  // only way to exercise the app against real data.
  const [devOpen, setDevOpen] = useState(false);
  const [devEmail, setDevEmail] = useState('');
  const [devPassword, setDevPassword] = useState('');
  const [devBusy, setDevBusy] = useState(false);
  const [devMessage, setDevMessage] = useState<string | null>(null);

  const devSignIn = async () => {
    if (devBusy) return;
    setDevBusy(true);
    setDevMessage(null);
    try {
      await api.signInWithPassword(devEmail, devPassword);
      // SessionContext's auth listener takes over from here.
    } catch (e) {
      setDevMessage(e instanceof ApiError ? e.message : 'Could not sign in');
      setDevBusy(false);
    }
  };

  const devSignUp = async () => {
    if (devBusy) return;
    setDevBusy(true);
    setDevMessage(null);
    try {
      const { needsConfirmation } = await api.signUpWithPassword(devEmail, devPassword, 'Dev Tester');
      setDevMessage(
        needsConfirmation
          ? 'Account created — confirm the email, then sign in.'
          : 'Account created and signed in.'
      );
    } catch (e) {
      setDevMessage(e instanceof ApiError ? e.message : 'Could not create the account');
    } finally {
      setDevBusy(false);
    }
  };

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

        {__DEV__ ? (
          <View style={styles.dev}>
            <TouchableOpacity onPress={() => setDevOpen(v => !v)} activeOpacity={0.7}>
              <Text style={styles.devToggle}>
                {devOpen ? 'Hide test account' : 'Use a test account'}
              </Text>
            </TouchableOpacity>
            {devOpen ? (
              <View style={styles.devForm}>
                <TextInput
                  style={styles.devInput}
                  value={devEmail}
                  onChangeText={setDevEmail}
                  placeholder="test@example.com"
                  placeholderTextColor={colors.subtext}
                  keyboardType="email-address"
                  autoCapitalize="none"
                  autoCorrect={false}
                />
                <TextInput
                  style={styles.devInput}
                  value={devPassword}
                  onChangeText={setDevPassword}
                  placeholder="Password"
                  placeholderTextColor={colors.subtext}
                  secureTextEntry
                />
                <View style={styles.devRow}>
                  <TouchableOpacity
                    style={[styles.devButton, devBusy && styles.buttonDisabled]}
                    onPress={devSignIn}
                    disabled={devBusy}
                    activeOpacity={0.85}>
                    <Text style={styles.devButtonText}>{devBusy ? '…' : 'Sign in'}</Text>
                  </TouchableOpacity>
                  <TouchableOpacity
                    style={[styles.devButtonGhost, devBusy && styles.buttonDisabled]}
                    onPress={devSignUp}
                    disabled={devBusy}
                    activeOpacity={0.85}>
                    <Text style={styles.devButtonGhostText}>Create</Text>
                  </TouchableOpacity>
                </View>
                {devMessage ? <Text style={styles.devMessage}>{devMessage}</Text> : null}
              </View>
            ) : null}
          </View>
        ) : null}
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
      ...TYPOGRAPHY.heading,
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
      color: colors.onPrimary,
      fontSize: 17,
      fontWeight: '900',
    },
    button: {
      marginTop: 8,
      backgroundColor: colors.primary,
      borderRadius: 10,
      paddingVertical: 15,
      alignItems: 'center',
      minHeight: 52,
      justifyContent: 'center',
      ...glow(colors.accent, 16, 0.7),
    },
    buttonDisabled: { opacity: 0.5, shadowOpacity: 0 },
    buttonText: { color: colors.onPrimary, fontSize: 15, fontWeight: '800', letterSpacing: 1.5 },
    error: { color: colors.danger, marginTop: 0, marginBottom: 14, fontSize: 14, textAlign: 'center' },
    hint: { color: colors.subtext, fontSize: 12, textAlign: 'center', letterSpacing: 0.3, lineHeight: 17 },
    dev: { marginTop: 22, alignItems: 'center' },
    devToggle: {
      color: colors.subtext,
      fontSize: 13,
      fontWeight: '600',
      textDecorationLine: 'underline',
    },
    devForm: { alignSelf: 'stretch', marginTop: 12, gap: 8 },
    devInput: {
      ...TYPOGRAPHY.body,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 10,
      color: colors.text,
    },
    devRow: { flexDirection: 'row', gap: 10 },
    devButton: {
      flex: 1,
      backgroundColor: colors.primary,
      borderRadius: 12,
      paddingVertical: 12,
      alignItems: 'center',
      minHeight: 44,
      justifyContent: 'center',
    },
    devButtonText: { color: colors.onPrimary, fontSize: 14, fontWeight: '700' },
    devButtonGhost: {
      flex: 1,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 12,
      paddingVertical: 12,
      alignItems: 'center',
      minHeight: 44,
      justifyContent: 'center',
    },
    devButtonGhostText: { color: colors.text, fontSize: 14, fontWeight: '600' },
    devMessage: { color: colors.subtext, fontSize: 12.5, textAlign: 'center', lineHeight: 18 },
  });
