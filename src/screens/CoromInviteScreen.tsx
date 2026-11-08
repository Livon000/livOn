import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Image,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import LinearGradient from 'react-native-linear-gradient';
import { api, type User } from '../api';
import { useSession } from '../SessionContext';
import { CoromAvatar } from '../components/CoromAvatar';
import { Avatar } from '../ui';
import { haptic } from '../haptics';
import { colors, glow, gradients } from '../theme';
import { generateQr, invitePayload, supportsQr } from '../qr';

export default function CoromInviteScreen({ route, navigation }: any) {
  const chatId: string = route.params.chatId;
  const isCreatorParam: boolean = !!route.params.isCreator;
  const fresh: boolean = !!route.params.fresh;
  const { user } = useSession();

  const [name, setName] = useState<string>(route.params.name || 'Corom');
  const [createdBy, setCreatedBy] = useState<string | null>(null);
  const [members, setMembers] = useState<User[]>([]);
  const [loading, setLoading] = useState(true);
  const [qr, setQr] = useState<string | null>(null);
  const [token, setToken] = useState<string | null>(null);
  const [generating, setGenerating] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const autoRan = useRef(false);

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const info = await api.chatInfo(chatId);
        if (alive && info) {
          setCreatedBy(info.createdBy);
          if (info.name?.trim()) setName(info.name.trim());
        }
        const res = await api.coromMembers(chatId);
        if (alive) setMembers(res.members);
      } catch (e: any) {
        if (alive) setError(e?.message || 'Could not load this corom');
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [chatId]);

  const generate = useCallback(async () => {
    if (generating) return;
    if (!supportsQr) {
      setError('QR codes need the livOn Android app.');
      return;
    }
    haptic('light');
    setGenerating(true);
    setError(null);
    try {
      const freshToken = await api.createCoromInvite(chatId);
      const uri = await generateQr(invitePayload(freshToken), 620);
      setToken(freshToken);
      setQr(uri);
    } catch (e: any) {
      setError(e?.message || 'Could not create the QR code');
    } finally {
      setGenerating(false);
    }
  }, [chatId, generating]);

  // Trust the database for permissions; the route param only covers the brief
  // window before chatInfo lands (and stops a tampered param from minting QR).
  const isCreator = createdBy ? createdBy === user?.id : isCreatorParam;

  // Right after creating a corom, hand the creator a QR immediately.
  useEffect(() => {
    if (!fresh || !isCreator || autoRan.current) return;
    autoRan.current = true;
    generate();
  }, [fresh, isCreator, generate]);

  const creator = members.find(m => m.id === createdBy);
  const creatorName =
    creator?.name?.trim() || creator?.phone || (createdBy ? 'the creator' : 'the creator');

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'bottom']}>
      <LinearGradient
        colors={gradients.glassHeader}
        start={{ x: 0, y: 0 }}
        end={{ x: 0, y: 1 }}
        style={styles.header}>
        <TouchableOpacity onPress={() => navigation.goBack()} style={styles.back}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
        <View style={styles.headerText}>
          <Text style={styles.headerTitle}>COROM INVITE</Text>
          <Text style={styles.headerSub}>one person · one code</Text>
        </View>
      </LinearGradient>

      <ScrollView contentContainerStyle={styles.content} showsVerticalScrollIndicator={false}>
        <View style={styles.hero}>
          <CoromAvatar name={name} size={64} />
          <Text style={styles.heroName} numberOfLines={2}>
            {name}
          </Text>
          <Text style={styles.heroSub}>
            {loading
              ? 'loading members…'
              : `${members.length} member${members.length === 1 ? '' : 's'} · invite only`}
          </Text>
        </View>

        {isCreator ? (
          <>
            <View style={styles.qrCard}>
              {qr ? (
                <Image source={{ uri: qr }} style={styles.qrImage} resizeMode="contain" />
              ) : (
                <View style={styles.qrPlaceholder}>
                  {generating ? (
                    <ActivityIndicator color={colors.bg} />
                  ) : (
                    <Text style={styles.qrPlaceholderGlyph}>▣</Text>
                  )}
                  <Text style={styles.qrPlaceholderText}>
                    {generating ? 'Drawing your code…' : 'Generate a code for one person'}
                  </Text>
                </View>
              )}
            </View>

            {qr ? (
              <>
                <Text style={styles.qrNote}>
                  Have them scan this once. The code burns on join and stops working after
                  24 hours — never share it in a group.
                </Text>
                {!!token && (
                  <Text selectable style={styles.tokenText} numberOfLines={1}>
                    {token}
                  </Text>
                )}
                <TouchableOpacity
                  style={styles.secondaryBtn}
                  onPress={generate}
                  disabled={generating}
                  activeOpacity={0.8}>
                  {generating ? (
                    <ActivityIndicator size="small" color={colors.accent} />
                  ) : (
                    <Text style={styles.secondaryText}>NEW QR FOR ANOTHER PERSON</Text>
                  )}
                </TouchableOpacity>
              </>
            ) : (
              <TouchableOpacity
                style={[styles.primaryBtn, generating && { opacity: 0.6 }]}
                onPress={generate}
                disabled={generating}
                activeOpacity={0.8}>
                {generating ? (
                  <ActivityIndicator size="small" color={colors.bg} />
                ) : (
                  <Text style={styles.primaryText}>GENERATE INVITE QR</Text>
                )}
              </TouchableOpacity>
            )}
          </>
        ) : (
          <View style={styles.lockedCard}>
            <Text style={styles.lockedGlyph}>🔒</Text>
            <Text style={styles.lockedTitle}>Invites belong to the creator</Text>
            <Text style={styles.lockedText}>
              Only {creatorName} can generate QR codes for this corom. Ask them for your own
              single-use code.
            </Text>
          </View>
        )}

        {!!error && <Text style={styles.errorText}>{error}</Text>}

        <Text style={styles.section}>MEMBERS</Text>
        <View style={styles.memberList}>
          {loading ? (
            <ActivityIndicator color={colors.accent} style={{ marginVertical: 18 }} />
          ) : members.length === 0 ? (
            <Text style={styles.memberEmpty}>No members yet.</Text>
          ) : (
            members.map((member, index) => {
              const title = member.name?.trim() || member.phone || member.email || 'Member';
              const isOwner = member.id === createdBy;
              return (
                <View
                  key={member.id}
                  style={[styles.memberRow, index === members.length - 1 && styles.memberLast]}>
                  <Avatar user={member} size={40} />
                  <View style={styles.memberBody}>
                    <Text style={styles.memberName} numberOfLines={1}>
                      {title}
                    </Text>
                    {isOwner ? <Text style={styles.ownerTag}>CREATOR · can invite</Text> : null}
                  </View>
                </View>
              );
            })
          )}
        </View>

        <Text style={styles.footnote}>
          Coroms are invisible to non-members. The only way in is a creator-generated QR —
          there is no search, no link preview, no public list.
        </Text>
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  header: {
    paddingHorizontal: 12,
    paddingVertical: 12,
    flexDirection: 'row',
    alignItems: 'center',
    borderBottomWidth: 1,
    borderBottomColor: 'rgba(0, 229, 255, 0.32)',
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
    textShadowColor: colors.accent,
    textShadowRadius: 12,
  },
  headerSub: { color: colors.subtext, fontSize: 10.5, letterSpacing: 0.6, marginTop: 2 },

  content: { padding: 18, paddingBottom: 40 },
  hero: { alignItems: 'center', marginTop: 6 },
  heroName: {
    color: colors.text,
    fontSize: 22,
    fontWeight: '700',
    letterSpacing: 0.3,
    marginTop: 12,
    textAlign: 'center',
  },
  heroSub: { color: colors.subtext, fontSize: 12, marginTop: 4, letterSpacing: 0.3 },

  qrCard: {
    marginTop: 20,
    backgroundColor: '#ffffff',
    borderRadius: 22,
    padding: 14,
    aspectRatio: 1,
    alignItems: 'center',
    justifyContent: 'center',
    ...glow(colors.accent, 18, 0.28),
  },
  qrImage: { width: '100%', height: '100%' },
  qrPlaceholder: { alignItems: 'center', justifyContent: 'center' },
  qrPlaceholderGlyph: { color: '#0b1220', fontSize: 46, marginBottom: 10 },
  qrPlaceholderText: { color: '#334155', fontSize: 12.5, fontWeight: '600', textAlign: 'center' },
  qrNote: {
    color: colors.subtext,
    fontSize: 12.5,
    lineHeight: 18,
    marginTop: 14,
    textAlign: 'center',
  },
  tokenText: {
    color: 'rgba(120, 150, 180, 0.9)',
    fontSize: 10.5,
    textAlign: 'center',
    marginTop: 8,
    letterSpacing: 0.4,
  },

  primaryBtn: {
    marginTop: 16,
    paddingVertical: 14,
    borderRadius: 14,
    alignItems: 'center',
    backgroundColor: colors.accent,
    ...glow(colors.accent, 12, 0.6),
  },
  primaryText: { color: colors.bg, fontSize: 12.5, fontWeight: '800', letterSpacing: 1.5 },
  secondaryBtn: {
    marginTop: 14,
    paddingVertical: 13,
    borderRadius: 14,
    alignItems: 'center',
    borderWidth: 1,
    borderColor: 'rgba(0, 229, 255, 0.42)',
    backgroundColor: 'rgba(0, 229, 255, 0.06)',
  },
  secondaryText: { color: colors.accent, fontSize: 11.5, fontWeight: '800', letterSpacing: 1.3 },

  lockedCard: {
    marginTop: 20,
    borderRadius: 18,
    borderWidth: 1,
    borderColor: 'rgba(0, 229, 255, 0.22)',
    backgroundColor: 'rgba(0, 229, 255, 0.05)',
    padding: 20,
    alignItems: 'center',
  },
  lockedGlyph: { fontSize: 26, marginBottom: 8 },
  lockedTitle: { color: colors.text, fontSize: 16, fontWeight: '700', letterSpacing: 0.2 },
  lockedText: {
    color: colors.subtext,
    fontSize: 12.5,
    lineHeight: 19,
    textAlign: 'center',
    marginTop: 8,
  },

  errorText: { color: '#ff9db0', fontSize: 12.5, textAlign: 'center', marginTop: 14 },

  section: {
    color: colors.subtext,
    fontSize: 10,
    fontWeight: '800',
    letterSpacing: 2,
    marginTop: 28,
    marginBottom: 8,
  },
  memberList: {
    borderRadius: 16,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: 'rgba(7, 12, 22, 0.55)',
    paddingHorizontal: 12,
  },
  memberRow: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingVertical: 10,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  memberLast: { borderBottomWidth: 0 },
  memberBody: { flex: 1, marginLeft: 12 },
  memberName: { color: colors.text, fontSize: 15, fontWeight: '600' },
  ownerTag: { color: colors.accent, fontSize: 9, fontWeight: '800', letterSpacing: 1.2, marginTop: 2 },
  memberEmpty: { color: colors.subtext, fontSize: 13, paddingVertical: 16, textAlign: 'center' },

  footnote: {
    color: 'rgba(120, 150, 180, 0.8)',
    fontSize: 11,
    lineHeight: 17,
    marginTop: 26,
    textAlign: 'center',
    paddingHorizontal: 8,
  },
});
