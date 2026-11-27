import React, { useEffect, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { launchCamera, launchImageLibrary } from 'react-native-image-picker';
import { api, ApiError } from '../api';
import { useSession } from '../SessionContext';
import { pickerErrorText } from '../media';
import { haptic } from '../haptics';
import { Avatar } from '../ui';
import {
  contrast,
  TYPOGRAPHY,
  useTheme,
  useThemeColors,
  useThemeStore,
  useThemedStyles,
  withAlpha,
  type AppearanceChoice,
  type ResolvedTheme,
} from '../theme';
import { UPDATER_AVAILABLE, getCurrentVersion, requestUpdateCheck } from '../updates';
import codePush from '@revopush/react-native-code-push';
import AvatarSheet from '../components/AvatarSheet';

/** Shared image-picker options: a single compressed JPEG for the avatar. */
const PICK_OPTIONS = {
  mediaType: 'photo' as const,
  quality: 0.8 as const,
  selectionLimit: 1,
};

const APPEARANCE_OPTIONS: { mode: AppearanceChoice; label: string }[] = [
  { mode: 'light', label: 'Light' },
  { mode: 'dark', label: 'Dark' },
  { mode: 'system', label: 'System' },
];

export default function SettingsScreen({ navigation }: any) {
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const theme = useTheme();
  const { user, updateUser, signOut } = useSession();
  const [name, setName] = useState(user?.name ?? '');
  const [about, setAbout] = useState(user?.about ?? '');
  const [saving, setSaving] = useState(false);
  const [photoBusy, setPhotoBusy] = useState(false);
  const [sheetVisible, setSheetVisible] = useState(false);
  const appearance = useThemeStore(state => state.appearance);
  const setAppearance = useThemeStore(state => state.setAppearance);
  const [version, setVersion] = useState('');
  // Label of the silent JS bundle currently running (absent when the app is
  // running the bundle that shipped inside the APK).
  const [otaLabel, setOtaLabel] = useState('');

  useEffect(() => {
    getCurrentVersion()
      .then(current => setVersion(current.versionName))
      .catch(() => {});
    codePush
      .getUpdateMetadata()
      .then(pkg => setOtaLabel(pkg?.label ?? ''))
      .catch(() => {});
  }, []);

  const save = async () => {
    setSaving(true);
    try {
      const { user: updated } = await api.updateMe({ name, about });
      updateUser(updated);
      Alert.alert('Saved', 'Your profile has been updated.');
    } catch (e) {
      Alert.alert('Could not save', e instanceof ApiError ? e.message : 'Try again');
    } finally {
      setSaving(false);
    }
  };

  /** The native uploader surfaces raw "HTTP …" messages — show something human. */
  const readableUploadError = (e: unknown): string => {
    const message = e instanceof Error ? e.message : '';
    if (message.startsWith('HTTP ')) return 'The server rejected the upload. Try again.';
    return message || 'Try again';
  };

  /** Uploads a picked image and refreshes the session user. */
  const applyPhoto = async (asset: {
    uri?: string | null;
    fileName?: string | null;
    type?: string | null;
  }) => {
    if (!asset.uri) return;
    setPhotoBusy(true);
    try {
      const { user: updated } = await api.uploadPhoto(
        asset.uri,
        asset.fileName ?? 'photo.jpg',
        asset.type ?? 'image/jpeg'
      );
      updateUser(updated);
    } catch (e) {
      Alert.alert('Upload failed', readableUploadError(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const pickFromLibrary = async () => {
    setSheetVisible(false);
    try {
      const res = await launchImageLibrary(PICK_OPTIONS);
      if (res.didCancel || !res.assets?.length) return;
      if (res.errorCode) {
        Alert.alert('Could not open gallery', pickerErrorText(res.errorCode, res.errorMessage));
        return;
      }
      await applyPhoto(res.assets[0]);
    } catch (e) {
      Alert.alert('Could not open gallery', e instanceof Error ? e.message : 'Try again');
    }
  };

  const takePhoto = async () => {
    setSheetVisible(false);
    try {
      const res = await launchCamera({ ...PICK_OPTIONS, cameraType: 'back', saveToPhotos: false });
      if (res.didCancel || !res.assets?.length) return;
      if (res.errorCode) {
        Alert.alert('Could not open camera', pickerErrorText(res.errorCode, res.errorMessage));
        return;
      }
      await applyPhoto(res.assets[0]);
    } catch (e) {
      Alert.alert('Could not open camera', e instanceof Error ? e.message : 'Try again');
    }
  };

  const removePhoto = async () => {
    setSheetVisible(false);
    setPhotoBusy(true);
    try {
      const { user: updated } = await api.updateMe({ photoUrl: null });
      updateUser(updated);
    } catch (e) {
      Alert.alert('Could not remove photo', readableUploadError(e));
    } finally {
      setPhotoBusy(false);
    }
  };

  const confirmSignOut = () => {
    Alert.alert('Sign out', 'You will need to verify your number again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: () => {
          signOut();
        },
      },
    ]);
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <ScrollView contentContainerStyle={styles.body} showsVerticalScrollIndicator={false}>
        <Text style={styles.greeting}>Account and look</Text>
        <Text style={styles.title}>Settings</Text>

        <View style={styles.card}>
          <TouchableOpacity
            style={styles.profile}
            onPress={() => setSheetVisible(true)}
            disabled={photoBusy}
            activeOpacity={0.8}>
            <View>
              <Avatar user={user} size={64} />
              {photoBusy && (
                <View style={styles.photoOverlay}>
                  <ActivityIndicator color={colors.accent} size="small" />
                </View>
              )}
            </View>
            <View style={styles.profileBody}>
              <Text style={styles.profileName} numberOfLines={1}>
                {user?.name?.trim() || 'Your profile'}
              </Text>
              <Text style={styles.profileHint}>{photoBusy ? 'Uploading…' : 'Tap to change photo'}</Text>
            </View>
          </TouchableOpacity>

          <View style={styles.divider} />

          <Text style={styles.fieldLabel}>Name</Text>
          <TextInput
            style={styles.input}
            value={name}
            onChangeText={setName}
            placeholder="Your name"
            placeholderTextColor={colors.subtext}
            maxLength={40}
          />

          <Text style={styles.fieldLabel}>About</Text>
          <TextInput
            style={styles.input}
            value={about}
            onChangeText={setAbout}
            placeholder="Hey there! I am using livOn"
            placeholderTextColor={colors.subtext}
            maxLength={140}
          />

          <Text style={styles.fieldLabel}>Account</Text>
          <Text style={styles.readonlyText} numberOfLines={1}>
            {user?.email || user?.phone}
          </Text>
        </View>

        <Text style={styles.groupLabel}>Style</Text>
        <TouchableOpacity
          style={styles.rowCard}
          onPress={() => {
            haptic('light');
            navigation.navigate('LivAi');
          }}
          activeOpacity={0.8}>
          <View style={styles.glyph}>
            <Text style={styles.glyphText}>✦</Text>
          </View>
          <View style={styles.rowBody}>
            <Text style={styles.rowTitle}>Liv AI</Text>
            <Text style={styles.rowHint} numberOfLines={2}>
              Current: {theme.name}
              {theme.customised ? ' (custom)' : ''} · tap to restyle livOn by chatting
            </Text>
          </View>
          <Text style={styles.chevron}>›</Text>
        </TouchableOpacity>

        <Text style={styles.groupLabel}>Appearance</Text>
        <View style={styles.segment}>
          {APPEARANCE_OPTIONS.map(({ mode, label }) => {
            const active = appearance === mode;
            return (
              <TouchableOpacity
                key={mode}
                style={[styles.segmentItem, active && styles.segmentItemActive]}
                onPress={() => {
                  haptic('light');
                  setAppearance(mode);
                }}
                accessibilityRole="button"
                accessibilityState={{ selected: active }}
                activeOpacity={0.85}>
                <Text style={[styles.segmentText, active && styles.segmentTextActive]}>{label}</Text>
              </TouchableOpacity>
            );
          })}
        </View>

        {UPDATER_AVAILABLE && (
          <>
            <Text style={styles.groupLabel}>App</Text>
            <TouchableOpacity style={styles.rowCard} onPress={requestUpdateCheck} activeOpacity={0.8}>
              <View style={styles.rowBody}>
                <Text style={styles.rowTitle}>Check for updates</Text>
                <Text style={styles.rowHint}>
                  livOn {version || '…'}
                  {otaLabel ? ` · update ${otaLabel}` : ''}
                </Text>
              </View>
              <Text style={styles.chevron}>›</Text>
            </TouchableOpacity>
          </>
        )}

        <TouchableOpacity style={styles.save} onPress={save} disabled={saving} activeOpacity={0.85}>
          <Text style={styles.saveText}>{saving ? 'Saving…' : 'Save profile'}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.signOut} onPress={confirmSignOut}>
          <Text style={styles.signOutText}>Sign out</Text>
        </TouchableOpacity>
      </ScrollView>

      <AvatarSheet
        visible={sheetVisible}
        hasPhoto={!!user?.photoUrl}
        onClose={() => setSheetVisible(false)}
        onCamera={takePhoto}
        onLibrary={pickFromLibrary}
        onRemove={removePhoto}
      />
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    body: { paddingHorizontal: 20, paddingTop: 6, paddingBottom: 120 },
    greeting: { ...TYPOGRAPHY.greeting, color: colors.subtext },
    title: { ...TYPOGRAPHY.display, color: colors.text, marginTop: 2 },
    card: {
      marginTop: 18,
      borderRadius: 20,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
      paddingHorizontal: 16,
      paddingVertical: 6,
    },
    profile: { flexDirection: 'row', alignItems: 'center', paddingVertical: 14 },
    profileBody: { flex: 1, marginLeft: 14 },
    profileName: { ...TYPOGRAPHY.heading, color: colors.text },
    profileHint: { ...TYPOGRAPHY.caption, color: colors.link, marginTop: 3 },
    photoOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: 32,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(2, 4, 10, 0.45)',
    },
    divider: { height: 1, backgroundColor: colors.border },
    fieldLabel: { ...TYPOGRAPHY.label, color: colors.subtext, marginTop: 16 },
    input: {
      ...TYPOGRAPHY.body,
      color: colors.text,
      marginTop: 6,
      marginBottom: 10,
      paddingVertical: 11,
      paddingHorizontal: 14,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panelAlt,
    },
    readonlyText: { ...TYPOGRAPHY.body, color: colors.subtext, paddingVertical: 12 },
    groupLabel: {
      ...TYPOGRAPHY.label,
      color: colors.subtext,
      marginTop: 22,
      marginBottom: 10,
      marginLeft: 4,
    },
    rowCard: {
      flexDirection: 'row',
      alignItems: 'center',
      borderRadius: 18,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: colors.panel,
      paddingHorizontal: 14,
      paddingVertical: 14,
      minHeight: 44,
    },
    glyph: {
      width: 36,
      height: 36,
      borderRadius: 18,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: withAlpha(colors.accent, 0.14),
      marginRight: 12,
    },
    glyphText: { color: colors.accent, fontSize: 17, fontWeight: '800' },
    rowBody: { flex: 1 },
    rowTitle: { ...TYPOGRAPHY.rowTitle, color: colors.text },
    rowHint: { ...TYPOGRAPHY.caption, color: colors.subtext, marginTop: 2 },
    chevron: { color: colors.subtext, fontSize: 24, marginLeft: 8 },
    save: {
      marginTop: 28,
      backgroundColor: colors.success,
      borderRadius: 16,
      paddingVertical: 15,
      minHeight: 50,
      alignItems: 'center',
      justifyContent: 'center',
    },
    saveText: { ...TYPOGRAPHY.button, color: '#FFFFFF', fontWeight: '700' },
    segment: {
      flexDirection: 'row',
      backgroundColor: colors.panel,
      borderRadius: 16,
      borderWidth: 1,
      borderColor: colors.border,
      padding: 4,
    },
    segmentItem: {
      flex: 1,
      minHeight: 44,
      alignItems: 'center',
      justifyContent: 'center',
      borderRadius: 12,
    },
    segmentItemActive: { backgroundColor: colors.accent },
    segmentText: { ...TYPOGRAPHY.button, fontSize: 13.5, color: colors.subtext },
    segmentTextActive: {
      // Whichever of white/near-black clears AA on the accent background.
      color: contrast('#FFFFFF', colors.accent) >= 4.5 ? '#FFFFFF' : '#140B23',
    },
    signOut: { marginTop: 22, alignItems: 'center', minHeight: 44, justifyContent: 'center' },
    signOutText: { ...TYPOGRAPHY.button, color: colors.danger },
  });
