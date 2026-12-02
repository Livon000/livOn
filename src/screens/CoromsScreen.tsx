import React, { useCallback, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  FlatList,
  KeyboardAvoidingView,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { useFocusEffect } from '@react-navigation/native';
import { createMMKV } from 'react-native-mmkv';
import { api, type CoromSummary } from '../api';
import { useSession } from '../SessionContext';
import { useChatStore } from '../chatStore';
import { CoromAvatar } from '../components/CoromAvatar';
import { messagePreview } from '../messageText';
import { haptic } from '../haptics';
import { formatListTime, glow, TYPOGRAPHY, useThemeColors, useThemedStyles, withAlpha, type ResolvedTheme, useTheme } from '../theme';
import { parseInviteToken, scanQr, supportsQr } from '../qr';

/**
 * Last successful corom list, per account.
 *
 * `api.coroms()` needs a memberships call plus one round trip per corom, so a
 * cold tab spends a second or two with nothing to show. MMKV reads
 * synchronously, so the list the user saw last is on screen in the first frame
 * and the fetch only refreshes it — no spinner flash between visits.
 */
const coromCache = (() => {
  try {
    return createMMKV({ id: 'livon-coroms' });
  } catch {
    return null;
  }
})();

function cachedCoroms(userId?: string): CoromSummary[] {
  if (!coromCache || !userId) return [];
  try {
    const raw = coromCache.getString(`coroms:${userId}`);
    const parsed = raw ? JSON.parse(raw) : null;
    return Array.isArray(parsed) ? (parsed as CoromSummary[]) : [];
  } catch {
    return [];
  }
}

function storeCoroms(userId: string | undefined, list: CoromSummary[]) {
  if (!coromCache || !userId) return;
  try {
    coromCache.set(`coroms:${userId}`, JSON.stringify(list));
  } catch {
    // Best effort: a cold tab just shows the spinner again.
  }
}

export default function CoromsScreen({ navigation }: any) {
  const colors = useThemeColors();
  const gradients = useTheme().gradients;
  const styles = useThemedStyles(makeStyles);
  const { user } = useSession();
  // Seeded from the cache so a returning user never sees an empty list flash.
  const [coroms, setCoroms] = useState<CoromSummary[]>(() => cachedCoroms(user?.id));
  const [loading, setLoading] = useState(() => cachedCoroms(user?.id).length === 0);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [joining, setJoining] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [name, setName] = useState('Corom');
  const [creating, setCreating] = useState(false);

  // `load` is memoised with no deps; the id it writes the cache under is read
  // from a ref so a sign-in that lands later still files the list correctly.
  const userIdRef = React.useRef(user?.id);
  userIdRef.current = user?.id;

  // The session restores after the first render, so the cached list is picked
  // up as soon as the account is known — still well before `api.coroms()`.
  React.useEffect(() => {
    if (!user?.id || coroms.length > 0) return;
    const cached = cachedCoroms(user.id);
    if (cached.length === 0) return;
    setCoroms(cached);
    setLoading(false);
  }, [user?.id, coroms.length]);

  const load = useCallback(async () => {
    try {
      const res = await api.coroms();
      setCoroms(res.coroms);
      storeCoroms(userIdRef.current, res.coroms);
      // Same head start the 1:1 list gets: opening a corom should hit the
      // persisted history instead of a spinner.
      useChatStore
        .getState()
        .warmChatIds(res.coroms.slice(0, 4).map(corom => corom.id))
        .catch(() => {});
      setError(null);
    } catch (e: any) {
      setError(e?.message || 'Could not load your coroms');
    }
  }, []);

  useFocusEffect(
    useCallback(() => {
      let alive = true;
      setLoading(true);
      load().finally(() => {
        if (alive) setLoading(false);
      });
      return () => {
        alive = false;
      };
    }, [load])
  );

  const onRefresh = async () => {
    setRefreshing(true);
    try {
      await load();
    } finally {
      setRefreshing(false);
    }
  };

  const openCorom = (corom: CoromSummary) => {
    haptic('light');
    navigation.navigate('ChatRoom', { chatId: corom.id, coromName: corom.name });
  };

  const openInvite = (corom: CoromSummary) => {
    haptic('light');
    navigation.navigate('CoromInvite', {
      chatId: corom.id,
      name: corom.name,
      isCreator: corom.isCreator,
    });
  };

  const startCreate = () => {
    haptic('light');
    setName('Corom');
    setCreateOpen(true);
  };

  const create = async () => {
    if (creating) return;
    setCreating(true);
    try {
      const created = await api.createCorom(name);
      setCreateOpen(false);
      await load();
      navigation.navigate('CoromInvite', {
        chatId: created.id,
        name: created.name,
        isCreator: true,
        fresh: true,
      });
    } catch (e: any) {
      Alert.alert('Could not create corom', e?.message || 'Try again.');
    } finally {
      setCreating(false);
    }
  };

  const join = async () => {
    if (joining) return;
    if (!supportsQr) {
      Alert.alert('Scanner unavailable', 'Scanning corom invites needs the livOn Android app.');
      return;
    }
    setJoining(true);
    try {
      const raw = await scanQr();
      if (!raw) return;
      const token = parseInviteToken(raw);
      if (!token) {
        Alert.alert('Not a corom invite', 'That QR code does not contain a livOn corom invite.');
        return;
      }
      const joined = await api.joinCorom(token);
      await load();
      navigation.navigate('ChatRoom', { chatId: joined.chatId, coromName: joined.name });
    } catch (e: any) {
      Alert.alert('Could not join', e?.message || 'Ask the creator for a fresh QR code.');
    } finally {
      setJoining(false);
    }
  };

  const renderItem = ({ item }: { item: CoromSummary }) => {
    const preview = item.lastMessage
      ? messagePreview(item.lastMessage)
      : 'No messages yet — say hello';
    return (
      <TouchableOpacity
        style={styles.row}
        activeOpacity={0.7}
        onPress={() => openCorom(item)}>
        <CoromAvatar name={item.name} size={52} uri={item.avatarUrl} />
        <View style={styles.rowBody}>
          <View style={styles.rowTop}>
            <Text style={styles.rowTitle} numberOfLines={1}>
              {item.name}
            </Text>
            {item.lastMessage ? (
              <Text style={[styles.time, item.unread > 0 && styles.timeUnread]}>
                {formatListTime(item.lastMessage.createdAt)}
              </Text>
            ) : null}
            {item.isCreator ? (
              <Pressable
                hitSlop={8}
                onPress={() => openInvite(item)}
                style={({ pressed }) => [styles.qrPill, pressed && styles.qrPillPressed]}>
                <Text style={styles.qrPillText}>QR</Text>
              </Pressable>
            ) : null}
          </View>
          <View style={styles.rowBottom}>
            <Text
              style={[styles.preview, item.lastMessage?.deleted && styles.previewDeleted]}
              numberOfLines={1}>
              {preview}
            </Text>
            {item.unread > 0 ? (
              <View style={styles.badge}>
                <Text style={styles.badgeText}>{item.unread}</Text>
              </View>
            ) : null}
          </View>
          <Text style={styles.members}>
            {item.memberCount === 1
              ? '1 member · just you'
              : `${item.memberCount} members · private`}
            {item.isCreator ? ' · you invite' : ''}
          </Text>
        </View>
      </TouchableOpacity>
    );
  };

  return (
    <SafeAreaView style={styles.safe} edges={['top']}>
      <LinearGradient
        colors={gradients.glassHeader}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={styles.header}>
        {navigation.getState()?.type !== 'tab' && navigation.canGoBack() ? (
          <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
            <Text style={styles.backText}>‹</Text>
          </TouchableOpacity>
        ) : (
          // Coroms is a tab destination: as the root of its tab there is
          // nothing behind it, so the slot stays but the chevron goes.
          <View style={styles.back} />
        )}
        <View style={styles.headerText}>
          <Text style={styles.headerTitle}>COROM CHATS</Text>
          <Text style={styles.headerSub}>private groups · invite by QR only</Text>
        </View>
        <TouchableOpacity onPress={startCreate} style={styles.addBtn} activeOpacity={0.75}>
          <Text style={styles.addGlyph}>＋</Text>
        </TouchableOpacity>
      </LinearGradient>

      <TouchableOpacity
        activeOpacity={0.8}
        onPress={join}
        disabled={joining}
        style={styles.joinBar}>
        <View style={styles.joinGlyphWrap}>
          <Text style={styles.joinGlyph}>▣</Text>
        </View>
        <View style={styles.joinBody}>
          <Text style={styles.joinTitle}>SCAN QR TO JOIN</Text>
          <Text style={styles.joinSub}>Got a code from a corom creator? Point your camera at it.</Text>
        </View>
        {joining ? (
          <ActivityIndicator size="small" color={colors.accent} />
        ) : (
          <Text style={styles.joinArrow}>›</Text>
        )}
      </TouchableOpacity>

      {!!error && (
        <View style={styles.errorBox}>
          <Text style={styles.errorText}>{error}</Text>
          <Pressable onPress={load} style={styles.retryBtn}>
            <Text style={styles.retryText}>RETRY</Text>
          </Pressable>
        </View>
      )}

      {loading && coroms.length === 0 ? (
        <View style={styles.loading}>
          <ActivityIndicator color={colors.accent} />
        </View>
      ) : (
        <FlatList
          data={coroms}
          keyExtractor={c => c.id}
          renderItem={renderItem}
          refreshControl={
            <RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor="#fff" />
          }
          ItemSeparatorComponent={() => <View style={styles.sep} />}
          ListEmptyComponent={
            <View style={styles.empty}>
              <CoromAvatar name="Corom" size={72} />
              <Text style={styles.emptyTitle}>No coroms yet</Text>
              <Text style={styles.emptyText}>
                A corom is a private group. Create one, then hand each person their own QR
                code — nobody else can see it, find it, or join without that scan.
              </Text>
              <TouchableOpacity style={styles.emptyBtn} onPress={startCreate} activeOpacity={0.8}>
                <Text style={styles.emptyBtnText}>CREATE A COROM</Text>
              </TouchableOpacity>
            </View>
          }
          contentContainerStyle={[
            styles.listContent,
            coroms.length === 0 && styles.emptyContent,
          ]}
        />
      )}

      <Modal
        visible={createOpen}
        transparent
        animationType="fade"
        statusBarTranslucent
        onRequestClose={() => {
          if (!creating) setCreateOpen(false);
        }}>
        <KeyboardAvoidingView
          style={styles.modalBackdrop}
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <Pressable
            style={StyleSheet.absoluteFill}
            onPress={() => {
              if (!creating) setCreateOpen(false);
            }}
          />
          <LinearGradient
            colors={gradients.voiceGlass}
            start={{ x: 0, y: 0 }}
            end={{ x: 0, y: 1 }}
            style={styles.modalCard}>
            <Text style={styles.modalKicker}>{user?.name ? `HELLO, ${user.name.split(' ')[0].toUpperCase()}` : 'NEW COROM'}</Text>
            <Text style={styles.modalTitle}>Name your corom</Text>
            <Text style={styles.modalHint}>
              Only people you scan with will ever know this exists.
            </Text>
            <TextInput
              value={name}
              onChangeText={setName}
              maxLength={40}
              autoFocus
              selectTextOnFocus
              returnKeyType="done"
              onSubmitEditing={create}
              placeholder="Corom"
              placeholderTextColor={colors.subtext}
              style={styles.input}
            />
            <View style={styles.modalActions}>
              <TouchableOpacity
                style={styles.cancelBtn}
                onPress={() => setCreateOpen(false)}
                disabled={creating}>
                <Text style={styles.cancelText}>CANCEL</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.createBtn, creating && { opacity: 0.6 }]}
                onPress={create}
                disabled={creating}>
                {creating ? (
                  <ActivityIndicator size="small" color={colors.bg} />
                ) : (
                  <Text style={styles.createText}>CREATE</Text>
                )}
              </TouchableOpacity>
            </View>
          </LinearGradient>
        </KeyboardAvoidingView>
      </Modal>
    </SafeAreaView>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    safe: { flex: 1, backgroundColor: colors.bg },
    header: {
      paddingHorizontal: 12,
      paddingVertical: 12,
      flexDirection: 'row',
      alignItems: 'center',
      borderBottomWidth: 1,
      borderBottomColor: colors.border,
      ...glow(colors.glow, 14, 0.28),
    },
    back: { width: 38, height: 38, alignItems: 'center', justifyContent: 'center' },
    backText: { color: colors.accent, fontSize: 30, lineHeight: 32, marginTop: -2 },
    headerText: { flex: 1, marginLeft: 2 },
    headerTitle: {
      color: colors.accent,
      fontSize: 19,
      fontWeight: '800',
      letterSpacing: 2.4,
      textShadowColor: colors.glowInk,
      textShadowRadius: 12,
    },
    headerSub: { ...TYPOGRAPHY.caption, color: colors.subtext, fontSize: 10.5, marginTop: 2 },
    addBtn: {
      width: 38,
      height: 38,
      borderRadius: 19,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: withAlpha(colors.accent, 0.45),
      backgroundColor: withAlpha(colors.accent, 0.10),
    },
    addGlyph: { color: colors.accent, fontSize: 20, fontWeight: '700', marginTop: -1 },

    joinBar: {
      marginHorizontal: 14,
      marginTop: 12,
      padding: 12,
      borderRadius: 16,
      flexDirection: 'row',
      alignItems: 'center',
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: withAlpha(colors.accent, 0.06),
    },
    joinGlyphWrap: {
      width: 38,
      height: 38,
      borderRadius: 12,
      alignItems: 'center',
      justifyContent: 'center',
      borderWidth: 1,
      borderColor: withAlpha(colors.accent, 0.35),
    },
    joinGlyph: { color: colors.accent, fontSize: 18 },
    joinBody: { flex: 1, marginLeft: 12 },
    joinTitle: { ...TYPOGRAPHY.label, color: colors.accent, fontSize: 12, letterSpacing: 1.6 },
    joinSub: { ...TYPOGRAPHY.caption, color: colors.subtext, marginTop: 2 },
    joinArrow: { color: colors.accent, fontSize: 24, marginLeft: 6 },

    row: {
      flexDirection: 'row',
      paddingHorizontal: 16,
      paddingVertical: 12,
      backgroundColor: colors.bg,
    },
    rowBody: { flex: 1, marginLeft: 14, justifyContent: 'center' },
    rowTop: { flexDirection: 'row', alignItems: 'center' },
    rowTitle: { ...TYPOGRAPHY.rowTitle, flex: 1, color: colors.text },
    time: { fontSize: 12, color: colors.subtext, marginLeft: 8 },
    timeUnread: { color: colors.accent, fontWeight: '700' },
    qrPill: {
      marginLeft: 8,
      paddingHorizontal: 8,
      paddingVertical: 3,
      borderRadius: 8,
      borderWidth: 1,
      borderColor: withAlpha(colors.accent, 0.4),
      backgroundColor: withAlpha(colors.accent, 0.10),
    },
    qrPillPressed: { opacity: 0.6 },
    qrPillText: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 1 },
    rowBottom: { flexDirection: 'row', alignItems: 'center', marginTop: 3 },
    preview: { flex: 1, fontSize: 14, color: colors.subtext },
    previewDeleted: { fontStyle: 'italic', opacity: 0.85 },
    members: { fontSize: 10.5, color: 'rgba(120, 150, 180, 0.85)', marginTop: 3, letterSpacing: 0.3 },
    badge: {
      minWidth: 22,
      height: 22,
      borderRadius: 11,
      backgroundColor: colors.primary,
      alignItems: 'center',
      justifyContent: 'center',
      paddingHorizontal: 6,
      marginLeft: 8,
      ...glow(colors.primary, 10, 0.8),
    },
    badgeText: { color: colors.onPrimary, fontSize: 12, fontWeight: '800' },
    sep: { height: 1, backgroundColor: colors.border, marginLeft: 82 },

    loading: { flex: 1, alignItems: 'center', justifyContent: 'center' },
    // Room for the floating tab bar the list scrolls under.
    listContent: { paddingBottom: 120 },
    emptyContent: { flexGrow: 1 },
    empty: { flex: 1, alignItems: 'center', justifyContent: 'center', padding: 34 },
    emptyTitle: {
      fontSize: 18,
      fontWeight: '700',
      color: colors.accent,
      letterSpacing: 1,
      marginTop: 18,
    },
    emptyText: {
      fontSize: 14,
      color: colors.subtext,
      marginTop: 10,
      textAlign: 'center',
      lineHeight: 21,
    },
    emptyBtn: {
      marginTop: 22,
      paddingHorizontal: 22,
      paddingVertical: 12,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.accent, 0.45),
      backgroundColor: withAlpha(colors.accent, 0.10),
    },
    emptyBtnText: { color: colors.accent, fontSize: 12, fontWeight: '800', letterSpacing: 1.6 },

    errorBox: {
      marginHorizontal: 14,
      marginTop: 10,
      padding: 12,
      borderRadius: 12,
      borderWidth: 1,
      borderColor: 'rgba(255, 90, 120, 0.5)',
      backgroundColor: 'rgba(255, 90, 120, 0.08)',
      flexDirection: 'row',
      alignItems: 'center',
    },
    errorText: { flex: 1, color: colors.danger, fontSize: 12.5 },
    retryBtn: { marginLeft: 10, paddingHorizontal: 10, paddingVertical: 6 },
    retryText: { color: colors.accent, fontSize: 11, fontWeight: '800', letterSpacing: 1 },

    modalBackdrop: {
      flex: 1,
      justifyContent: 'center',
      padding: 22,
      backgroundColor: 'rgba(2, 5, 10, 0.7)',
    },
    modalCard: {
      borderRadius: 22,
      padding: 20,
      borderWidth: 1,
      borderColor: 'rgba(0, 229, 255, 0.3)',
      ...glow(colors.glow, 18, 0.3),
    },
    modalKicker: { color: colors.accent, fontSize: 10, fontWeight: '800', letterSpacing: 2, opacity: 0.8 },
    modalTitle: { color: colors.text, fontSize: 21, fontWeight: '700', marginTop: 6, letterSpacing: 0.3 },
    modalHint: { color: colors.subtext, fontSize: 12.5, lineHeight: 18, marginTop: 6 },
    input: {
      marginTop: 16,
      borderRadius: 14,
      borderWidth: 1,
      borderColor: withAlpha(colors.accent, 0.35),
      backgroundColor: 'rgba(2, 6, 12, 0.7)',
      color: colors.text,
      fontSize: 17,
      paddingHorizontal: 14,
      paddingVertical: 12,
    },
    modalActions: { flexDirection: 'row', justifyContent: 'flex-end', marginTop: 18 },
    cancelBtn: { paddingHorizontal: 16, paddingVertical: 11, justifyContent: 'center' },
    cancelText: { color: colors.subtext, fontSize: 12, fontWeight: '700', letterSpacing: 1 },
    createBtn: {
      minWidth: 108,
      paddingHorizontal: 18,
      paddingVertical: 11,
      borderRadius: 12,
      backgroundColor: colors.primary,
      alignItems: 'center',
      ...glow(colors.primary, 10, 0.5),
    },
    createText: { color: colors.onPrimary, fontSize: 12, fontWeight: '800', letterSpacing: 1.4 },
  });
