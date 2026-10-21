import React, { useState } from 'react';
import {
  Alert,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { launchImageLibrary } from 'react-native-image-picker';
import { api, ApiError } from '../api';
import { useSession } from '../SessionContext';
import { Avatar } from '../ui';
import { colors, glow } from '../theme';

export default function SettingsScreen({ navigation }: any) {
  const { user, updateUser, signOut } = useSession();
  const [name, setName] = useState(user?.name ?? '');
  const [about, setAbout] = useState(user?.about ?? '');
  const [saving, setSaving] = useState(false);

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

  const pickPhoto = async () => {
    const res = await launchImageLibrary({ mediaType: 'photo', quality: 0.8, selectionLimit: 1 });
    if (res.didCancel || !res.assets?.length) return;
    const asset = res.assets[0];
    if (!asset.uri) return;
    try {
      const { user: updated } = await api.uploadPhoto(
        asset.uri,
        asset.fileName ?? 'photo.jpg',
        asset.type ?? 'image/jpeg'
      );
      updateUser(updated);
    } catch (e) {
      Alert.alert('Upload failed', e instanceof ApiError ? e.message : 'Try again');
    }
  };

  const confirmSignOut = () => {
    Alert.alert('Sign out', 'You will need to verify your number again.', [
      { text: 'Cancel', style: 'cancel' },
      {
        text: 'Sign out',
        style: 'destructive',
        onPress: () => {
          void signOut();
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
        <TouchableOpacity style={styles.photoWrap} onPress={pickPhoto} activeOpacity={0.8}>
          <Avatar user={user} size={110} />
          <Text style={styles.photoHint}>Tap to change photo</Text>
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

        <TouchableOpacity style={styles.save} onPress={save} disabled={saving} activeOpacity={0.85}>
          <Text style={styles.saveText}>{saving ? 'Saving…' : 'Save profile'}</Text>
        </TouchableOpacity>

        <TouchableOpacity style={styles.signOut} onPress={confirmSignOut}>
          <Text style={styles.signOutText}>Sign out</Text>
        </TouchableOpacity>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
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
