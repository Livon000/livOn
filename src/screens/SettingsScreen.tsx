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
import { glow, useTheme, useThemeColors, useThemedStyles, type ResolvedTheme } from '../theme';
import { UPDATER_AVAILABLE, getCurrentVersion, requestUpdateCheck } from '../updates';
import codePush from '@revopush/react-native-code-push';
import AvatarSheet from '../components/AvatarSheet';

/** Shared image-picker options: a single compressed JPEG for the avatar. */
const PICK_OPTIONS = {
  mediaType: 'photo' as const,
  quality: 0.8 as const,
  selectionLimit: 1,
};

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
      <View style={styles.header}>
        <Text style={styles.headerTitle}>Settings</Text>
      </View>
      <ScrollView contentContainerStyle={styles.body}>
        <TouchableOpacity
          style={styles.photoWrap}
          onPress={() => setSheetVisible(true)}
          disabled={photoBusy}
          activeOpacity={0.8}>
          <View>
            <Avatar user={user} size={110} />
            {photoBusy && (
              <View style={styles.photoOverlay}>
                <ActivityIndicator color={colors.accent} size="large" />
              </View>
            )}
          </View>
          <Text style={styles.photoHint}>
            {photoBusy ? 'Uploading…' : 'Tap to change photo'}
          </Text>
        </TouchableOpacity>

        <Text style={styles.label}>Name</Text>
        <TextInput
          style={styles.input}
          value={name}
          onChangeText={setName}
          placeholder="Your name"
          placeholderTextColor={colors.subtext}
          maxLength={40}
        />

        <Text style={styles.label}>About</Text>
        <TextInput
          style={styles.input}
          value={about}
          onChangeText={setAbout}
          placeholder="Hey there! I am using livOn"
          placeholderTextColor={colors.subtext}
          maxLength={140}
        />

        <Text style={styles.label}>Account</Text>
        <View style={styles.readonly}>
          <Text style={styles.readonlyText}>{user?.email || user?.phone}</Text>
        </View>

        <Text style={styles.label}>Style</Text>
        <TouchableOpacity
          style={styles.livai}
          onPress={() => {
            haptic('light');
            navigation.navigate('LivAi');
          }}
          activeOpacity={0.85}>
          <View style={styles.livaiGlyph}>
            <Text style={styles.livaiGlyphText}>✦</Text>
          </View>
          <View style={styles.updateBody}>
            <Text style={styles.updateTitle}>Liv AI</Text>
            <Text style={styles.updateHint}>
              Current: {theme.name}
              {theme.customised ? ' (custom)' : ''} · tap to restyle livOn by chatting
            </Text>
          </View>
          <Text style={styles.updateChevron}>›</Text>
        </TouchableOpacity>

        {UPDATER_AVAILABLE && (
          <>
            <Text style={styles.label}>App</Text>
            <TouchableOpacity style={styles.update} onPress={requestUpdateCheck} activeOpacity={0.8}>
              <View style={styles.updateBody}>
                <Text style={styles.updateTitle}>Check for updates</Text>
                <Text style={styles.updateHint}>
                  livOn {version || '…'}
                  {otaLabel ? ` · update ${otaLabel}` : ''}
                </Text>
              </View>
              <Text style={styles.updateChevron}>›</Text>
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
    header: {
      backgroundColor: colors.header,
      paddingHorizontal: 18,
      paddingVertical: 14,
      borderBottomWidth: 1,
      borderBottomColor: colors.borderGlow,
    },
    headerTitle: { color: colors.accent, fontSize: 22, fontWeight: '800', letterSpacing: 3, textShadowColor: colors.accent, textShadowRadius: 12 },
    body: { padding: 22, paddingBottom: 60 },
    photoWrap: { alignItems: 'center', marginBottom: 10 },
    photoOverlay: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      borderRadius: 55,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(2, 4, 10, 0.55)',
    },
    photoHint: { color: colors.link, marginTop: 14, fontSize: 13, letterSpacing: 1 },
    label: { color: colors.accent, fontSize: 12, fontWeight: '700', marginTop: 24, marginBottom: 6, letterSpacing: 2 },
    input: {
      borderBottomWidth: 1,
      borderBottomColor: colors.borderGlow,
      paddingVertical: 8,
      fontSize: 17,
      color: colors.text,
    },
    readonly: {
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      paddingVertical: 8,
    },
    readonlyText: { fontSize: 17, color: colors.subtext },
    update: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.borderGlow,
      backgroundColor: colors.panel,
      borderRadius: 12,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    updateBody: { flex: 1 },
    updateTitle: { color: colors.text, fontSize: 15, fontWeight: '600' },
    updateHint: { color: colors.subtext, fontSize: 12, marginTop: 2 },
    updateChevron: { color: colors.subtext, fontSize: 24, marginLeft: 8 },
    livai: {
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.accent,
      backgroundColor: colors.panelAlt,
      borderRadius: 14,
      paddingHorizontal: 14,
      paddingVertical: 13,
      ...glow(colors.accent, 12, 0.4),
    },
    livaiGlyph: {
      width: 34,
      height: 34,
      borderRadius: 17,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: colors.accent,
      backgroundColor: colors.panel,
      marginRight: 12,
    },
    livaiGlyphText: { color: colors.accent, fontSize: 18, fontWeight: '800' },
    save: {
      marginTop: 36,
      backgroundColor: colors.accent,
      borderRadius: 10,
      paddingVertical: 15,
      alignItems: 'center',
      ...glow(colors.accent, 14, 0.7),
    },
    saveText: { color: colors.bg, fontSize: 16, fontWeight: '800', letterSpacing: 2 },
    signOut: { marginTop: 24, alignItems: 'center' },
    signOutText: { color: colors.danger, fontSize: 15, fontWeight: '700', letterSpacing: 1 },
  });
