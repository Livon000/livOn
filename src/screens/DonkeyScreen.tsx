/**
 * Donkey (Kazhutakali) table.
 *
 * Plays on the server (see supabase/donkey.sql); this screen is a view over
 * the public state plus the caller's own hand. It can be opened from a chat
 * header or from a live call — the call collapses into a floating bar so the
 * table keeps the screen.
 */
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  ScrollView,
  Share,
  StyleSheet,
  Text,
  TextInput,
  TouchableOpacity,
  View,
} from 'react-native';
import LinearGradient from 'react-native-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import PlayingCard from '../components/PlayingCard';
import {
  canPlay,
  cardLabel,
  currentPlayer,
  fetchDonkeyGame,
  findDonkeyGame,
  createDonkeyGame,
  isMyTurn,
  joinDonkeyByCode,
  joinDonkeyGame,
  leaveDonkeyGame,
  opponents,
  playDonkeyCard,
  snapshotFromRow,
  sortHand,
  startDonkeyGame,
  subscribeToDonkey,
  SUIT_GLYPH,
  SUIT_NAME,
  type DonkeyPlayer,
  type DonkeySnapshot,
  type DonkeyState,
} from '../donkey';
import { haptic } from '../haptics';
import { useSession } from '../SessionContext';
import { useCallStore } from '../call/callStore';
import {
  avatarColor,
  brand,
  initials,
  useThemeColors,
  useThemedStyles,
  type ResolvedTheme,
} from '../theme';

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message) return error.message;
  return 'Something went wrong';
}

const STATUS_LABEL: Record<string, string> = {
  lobby: 'LOBBY',
  playing: 'IN PLAY',
  finished: 'ROUND OVER',
};

type PlayerChipProps = {
  player: DonkeyPlayer;
  state: DonkeyState;
  isMe: boolean;
};

function PlayerChip({ player, state, isMe }: PlayerChipProps) {
  const styles = useThemedStyles(makeStyles);
  const active = state.status === 'playing' && state.turn === player.seat;
  const loser = state.status === 'finished' && state.loser === player.id;
  const color = avatarColor(player.id || player.name);

  return (
    <View
      style={[
        styles.chip,
        active && styles.chipActive,
        loser && styles.chipLoser,
        player.left && styles.chipLeft,
      ]}>
      <View
        style={[
          styles.chipAvatar,
          { borderColor: color, shadowColor: color },
          active && styles.chipAvatarActive,
        ]}>
        <Text style={[styles.chipInitial, { color }]}>
          {initials(player.name)}
        </Text>
      </View>
      <Text numberOfLines={1} style={styles.chipName}>
        {isMe ? 'YOU' : player.name}
      </Text>
      <Text
        style={[
          styles.chipCount,
          active && styles.chipCountActive,
          loser && styles.chipCountLoser,
          player.out && !loser && styles.chipCountSafe,
        ]}>
        {player.left
          ? 'LEFT'
          : loser
          ? 'DONKEY'
          : player.out
          ? 'SAFE'
          : `${player.cardCount} ${player.cardCount === 1 ? 'CARD' : 'CARDS'}`}
      </Text>
      {active ? <View style={styles.chipDot} /> : null}
    </View>
  );
}

export default function DonkeyScreen({ route, navigation }: any) {
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const styles = useThemedStyles(makeStyles);
  const { user } = useSession();
  const callMinimized = useCallStore(
    state => state.phase === 'inCall' && state.minimized
  );

  const chatId: string | undefined = route?.params?.chatId;
  const chatName: string | undefined = route?.params?.chatName;
  const initialGameId: string | undefined = route?.params?.gameId;

  const [gameId, setGameId] = useState<string | null>(initialGameId ?? null);
  const [game, setGame] = useState<DonkeySnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [picked, setPicked] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [joinCode, setJoinCode] = useState('');

  const busyRef = useRef(false);
  const gameIdRef = useRef<string | null>(initialGameId ?? null);
  const gameRef = useRef<DonkeySnapshot | null>(null);
  gameIdRef.current = gameId;
  gameRef.current = game;

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(null), 3800);
    return () => clearTimeout(timer);
  }, [notice]);

  const refresh = useCallback(async (id?: string | null, silent = false) => {
    const target = id ?? gameIdRef.current;
    if (!target) return;
    try {
      const snapshot = await fetchDonkeyGame(target);
      setGame(snapshot);
      setGameId(target);
      setPicked(prev =>
        prev && snapshot.hand.includes(prev) ? prev : null
      );
    } catch (error) {
      const message = errorMessage(error);
      if (/not found/i.test(message)) {
        setGame(null);
        setGameId(null);
      }
      if (!silent) setNotice(message);
    }
  }, []);

  // First paint: explicit game → that table; otherwise discover the chat's
  // open table so the header button doubles as "resume".
  useEffect(() => {
    let alive = true;
    (async () => {
      setLoading(true);
      try {
        if (initialGameId) {
          await refresh(initialGameId);
        } else if (chatId) {
          const found = await findDonkeyGame(chatId);
          if (!alive) return;
          if (found) await refresh(found);
        }
      } catch (error) {
        if (alive) setNotice(errorMessage(error));
      } finally {
        if (alive) setLoading(false);
      }
    })();
    return () => {
      alive = false;
    };
  }, [initialGameId, chatId, refresh]);

  // Realtime public state + own hand. The poll is a belt-and-braces resync for
  // a mobile network that silently drops the socket mid-round.
  useEffect(() => {
    if (!gameId) return;
    const unsubscribe = subscribeToDonkey(gameId, {
      onGame: row => {
        setGame(prev =>
          snapshotFromRow(row, user?.id ?? null, prev?.hand ?? [])
        );
      },
      onHand: cards => {
        setGame(prev => (prev ? { ...prev, hand: cards } : prev));
        setPicked(prev => (prev && !cards.includes(prev) ? null : prev));
      },
      onResync: () => {
        void refresh(gameId, true);
      },
    });

    const poll = setInterval(() => {
      if (gameRef.current?.status !== 'playing') return;
      if (busyRef.current) return;
      void refresh(gameId, true);
    }, 12000);

    return () => {
      unsubscribe();
      clearInterval(poll);
    };
  }, [gameId, refresh, user?.id]);

  const run = useCallback(async (action: () => Promise<void>) => {
    if (busyRef.current) return;
    busyRef.current = true;
    setBusy(true);
    setNotice(null);
    try {
      await action();
    } catch (error) {
      setNotice(errorMessage(error));
      void refresh(gameIdRef.current, true);
    } finally {
      busyRef.current = false;
      setBusy(false);
    }
  }, [refresh]);

  const create = () =>
    run(async () => {
      const id = await createDonkeyGame(chatId ?? null);
      await refresh(id);
      haptic('success');
    });

  const join = () =>
    run(async () => {
      if (!gameId) return;
      const snapshot = await joinDonkeyGame(gameId, game?.code ?? null);
      setGame(snapshot);
      haptic('success');
    });

  const joinWithCode = () =>
    run(async () => {
      const code = joinCode.trim();
      if (!code) {
        setNotice('Type the table code first.');
        return;
      }
      const snapshot = await joinDonkeyByCode(code);
      setGame(snapshot);
      setGameId(snapshot.gameId);
      setJoinCode('');
      haptic('success');
    });

  const start = () =>
    run(async () => {
      if (!gameId) return;
      const snapshot = await startDonkeyGame(gameId);
      setGame(snapshot);
      setPicked(null);
      haptic('success');
    });

  const play = () =>
    run(async () => {
      if (!gameId || !picked) return;
      const snapshot = await playDonkeyCard(gameId, picked);
      setGame(snapshot);
      setPicked(null);
      haptic(snapshot.status === 'finished' ? 'success' : 'medium');
    });

  const pick = (card: string) => {
    if (!game) return;
    const state = game.state;
    if (!isMyTurn(state, game.me)) {
      setNotice(
        `Wait for ${currentPlayer(state)?.name ?? 'your turn'} to play.`
      );
      return;
    }
    if (!canPlay(game.hand, card, state.leadSuit)) {
      setNotice(
        state.leadSuit
          ? `You must follow ${SUIT_NAME[state.leadSuit]} while you have one.`
          : 'That card is not available.'
      );
      haptic('error');
      return;
    }
    setNotice(null);
    setPicked(prev => (prev === card ? null : card));
    haptic('light');
  };

  const leave = () =>
    run(async () => {
      if (gameId) await leaveDonkeyGame(gameId);
      navigation.goBack();
    });

  const confirmLeave = () => {
    if (!game) {
      navigation.goBack();
      return;
    }
    if (game.status === 'playing' && game.me != null) {
      Alert.alert(
        'Leave the table?',
        'Leaving mid-round makes you the Donkey and ends the round for everyone.',
        [
          { text: 'STAY', style: 'cancel' },
          { text: 'LEAVE', style: 'destructive', onPress: () => void leave() },
        ]
      );
      return;
    }
    void leave();
  };

  const share = () => {
    if (!game) return;
    void Share.share({
      message:
        `Join my Donkey table on livOn.\n` +
        `Table code: ${game.code}\n` +
        `Open livOn, tap ♣ in a chat, then JOIN WITH CODE.`,
    }).catch(() => {});
  };

  const state = game?.state ?? null;
  const myTurn = state ? isMyTurn(state, game?.me ?? null) : false;
  const playerCount = state
    ? state.players.filter(player => !player.left).length
    : 0;
  const isHost = !!game && !!user && game.hostId === user.id;
  const seated = game?.me != null;

  const renderLanding = () => (
    <ScrollView
      style={styles.flex}
      contentContainerStyle={styles.landing}
      keyboardShouldPersistTaps="handled">
      <Text style={styles.suits}>♠ ♥ ♦ ♣</Text>
      <Text style={styles.landingTitle}>DONKEY</Text>
      <Text style={styles.landingSub}>KAZHUTAKALI</Text>
      <Text style={styles.landingBlurb}>
        Follow suit. Cut when you have none. Empty your hand to escape — the
        last player still holding cards is the Donkey.
      </Text>

      <TouchableOpacity
        activeOpacity={0.85}
        onPress={create}
        disabled={busy}
        style={[styles.primary, busy && styles.primaryOff]}>
        <Text style={styles.primaryText}>
          {busy ? 'OPENING…' : 'CREATE A TABLE'}
        </Text>
      </TouchableOpacity>

      <View style={styles.joinRow}>
        <TextInput
          style={styles.joinInput}
          value={joinCode}
          onChangeText={setJoinCode}
          placeholder="TABLE CODE"
          placeholderTextColor={colors.subtext}
          autoCapitalize="characters"
          autoCorrect={false}
          maxLength={8}
          returnKeyType="done"
          onSubmitEditing={joinWithCode}
        />
        <TouchableOpacity
          activeOpacity={0.8}
          onPress={joinWithCode}
          disabled={busy}
          style={styles.joinBtn}>
          <Text style={styles.joinBtnText}>JOIN</Text>
        </TouchableOpacity>
      </View>

      <Text style={styles.landingHint}>
        On a call? Tap GAME in the call overlay. The call shrinks to a bar and
        the table takes the screen, so you can talk while you play.
      </Text>
    </ScrollView>
  );

  const renderLobby = () => {
    if (!game || !state) return null;
    return (
      <ScrollView
        style={styles.flex}
        contentContainerStyle={styles.lobby}
        keyboardShouldPersistTaps="handled">
        <Text style={styles.sectionLabel}>
          {chatName ? chatName.toUpperCase() : 'OPEN TABLE'}
        </Text>
        <Text style={styles.codeBig}>{game.code}</Text>
        <Text style={styles.lobbyMeta}>
          {playerCount}/8 SEATS · 3 MINIMUM
        </Text>

        <View style={styles.playersWrap}>
          {state.players.map(player => (
            <PlayerChip
              key={player.id}
              player={player}
              state={state}
              isMe={player.id === user?.id}
            />
          ))}
        </View>

        {seated ? (
          isHost ? (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={start}
              disabled={busy || playerCount < 3}
              style={[
                styles.primary,
                (busy || playerCount < 3) && styles.primaryOff,
              ]}>
              <Text style={styles.primaryText}>
                {playerCount < 3
                  ? `NEED ${3 - playerCount} MORE`
                  : 'START THE ROUND'}
              </Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.waiting}>WAITING FOR THE HOST TO START…</Text>
          )
        ) : (
          <TouchableOpacity
            activeOpacity={0.85}
            onPress={join}
            disabled={busy}
            style={[styles.primary, busy && styles.primaryOff]}>
            <Text style={styles.primaryText}>TAKE A SEAT</Text>
          </TouchableOpacity>
        )}

        <View style={styles.rowButtons}>
          <TouchableOpacity onPress={share} style={styles.ghostBtn}>
            <Text style={styles.ghostText}>SHARE CODE</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={confirmLeave} style={styles.ghostBtn}>
            <Text style={styles.ghostTextDanger}>
              {seated ? 'LEAVE' : 'CANCEL'}
            </Text>
          </TouchableOpacity>
        </View>

        <Text style={styles.lobbyHint}>
          Friends in this chat can open it and tap ♣ to take a seat. Anyone
          else needs the code above.
        </Text>
      </ScrollView>
    );
  };

  const renderTable = () => {
    if (!game || !state) return null;
    const active = currentPlayer(state);
    return (
      <>
        <View style={styles.opponents}>
          {opponents(state, game.me).map(player => (
            <PlayerChip
              key={player.id}
              player={player}
              state={state}
              isMe={false}
            />
          ))}
        </View>

        <LinearGradient
          colors={['rgba(0, 243, 255, 0.06)', 'rgba(3, 7, 13, 0.2)']}
          style={styles.felt}>
          <View style={styles.feltHead}>
            <Text style={styles.lead}>
              {state.leadSuit
                ? `LEAD ${SUIT_GLYPH[state.leadSuit]} ${SUIT_NAME[
                    state.leadSuit
                  ].toUpperCase()}`
                : 'NEW TRICK'}
            </Text>
            <Text style={styles.tableCount}>
              {state.pile.length} ON TABLE
            </Text>
          </View>

          <View style={styles.pile}>
            {state.pile.length ? (
              state.pile.slice(-7).map((entry, index) => (
                <View
                  key={`${entry.seat}-${entry.card}`}
                  style={[
                    styles.pileCard,
                    index > 0 && styles.pileCardOverlap,
                    { transform: [{ rotate: `${(index - 2) * 2}deg` }] },
                  ]}>
                  <PlayingCard card={entry.card} size="pile" />
                </View>
              ))
            ) : (
              <Text style={styles.pileEmpty}>—</Text>
            )}
          </View>

          <Text numberOfLines={3} style={styles.message}>
            {state.last?.message ?? 'Throw the first card.'}
          </Text>
          <Text style={styles.trickLine}>
            {state.leadSuit
              ? `Follow ${SUIT_NAME[state.leadSuit]} if you can.`
              : 'Any card may lead the next trick.'}
          </Text>
        </LinearGradient>

        <View style={styles.turnBar}>
          <Text style={[styles.turnText, myTurn && styles.turnMine]}>
            {state.status !== 'playing'
              ? 'ROUND OVER'
              : myTurn
              ? 'YOUR TURN'
              : `${(active?.name ?? '…').toUpperCase()}'S TURN`}
          </Text>
          <Text style={styles.turnSub}>
            {state.players.filter(p => p.cardCount === 0 && !p.left).length}{' '}
            SAFE · {state.players.filter(p => p.cardCount > 0).length} HOLDING
          </Text>
        </View>

        <View style={styles.handArea}>
          <View style={styles.handHead}>
            <Text style={styles.sectionLabel}>
              {game.me == null
                ? 'WATCHING'
                : `YOUR HAND · ${game.hand.length}`}
            </Text>
            {game.me != null ? (
              <TouchableOpacity onPress={confirmLeave} hitSlop={8}>
                <Text style={styles.leaveLink}>LEAVE</Text>
              </TouchableOpacity>
            ) : null}
          </View>

          {game.me == null ? (
            <Text style={styles.safeText}>
              This table is already playing. Ask the host for the code to join
              the next round.
            </Text>
          ) : game.hand.length === 0 ? (
            <Text style={styles.safeText}>
              {state.status === 'finished'
                ? 'SAFE — you emptied your hand this round.'
                : 'SAFE — you are out of cards. Stay sharp: a cut can still send the pile back to you.'}
            </Text>
          ) : (
            <>
              <ScrollView
                horizontal
                showsHorizontalScrollIndicator={false}
                contentContainerStyle={styles.handScroll}>
                {sortHand(game.hand).map(card => (
                  <PlayingCard
                    key={card}
                    card={card}
                    size="hand"
                    selected={picked === card}
                    disabled={
                      !myTurn || !canPlay(game.hand, card, state.leadSuit)
                    }
                    onPress={() => pick(card)}
                    style={styles.handCard}
                  />
                ))}
              </ScrollView>

              {myTurn && picked ? (
                <TouchableOpacity
                  activeOpacity={0.85}
                  onPress={play}
                  disabled={busy}
                  style={[styles.primary, busy && styles.primaryOff]}>
                  <Text style={styles.primaryText}>
                    PLAY {cardLabel(picked)}
                  </Text>
                </TouchableOpacity>
              ) : (
                <Text style={styles.handHint}>
                  {!myTurn
                    ? 'Wait for your turn.'
                    : 'Tap a card to pick it, then tap PLAY.'}
                </Text>
              )}
            </>
          )}
        </View>
      </>
    );
  };

  const renderResult = () => {
    if (!game || !state || state.status !== 'finished') return null;
    const iLost = !!user && state.loser === user.id;
    return (
      <View style={styles.resultHost}>
        <View style={styles.resultCard}>
          <Text style={styles.resultKicker}>ROUND OVER</Text>
          {state.loser ? (
            <>
              <Text style={[styles.resultName, iLost && styles.resultLose]}>
                {iLost
                  ? 'YOU ARE THE DONKEY'
                  : `${(state.loserName ?? 'SOMEONE').toUpperCase()} IS THE DONKEY`}
              </Text>
              <Text style={styles.resultSub}>
                {iLost
                  ? 'Caught holding cards when everyone else got out. Demand a rematch.'
                  : 'They were the last player holding cards.'}
              </Text>
            </>
          ) : (
            <>
              <Text style={styles.resultName}>EVERYONE ESCAPED</Text>
              <Text style={styles.resultSub}>
                The last trick emptied every hand — no Donkey this round.
              </Text>
            </>
          )}

          {isHost ? (
            <TouchableOpacity
              activeOpacity={0.85}
              onPress={start}
              disabled={busy || playerCount < 3}
              style={[
                styles.primary,
                (busy || playerCount < 3) && styles.primaryOff,
              ]}>
              <Text style={styles.primaryText}>
                {playerCount < 3 ? 'NEED 3 PLAYERS' : 'PLAY AGAIN'}
              </Text>
            </TouchableOpacity>
          ) : (
            <Text style={styles.waiting}>WAITING FOR THE HOST…</Text>
          )}

          <TouchableOpacity onPress={confirmLeave} style={styles.ghostBtn}>
            <Text style={styles.ghostTextDanger}>LEAVE TABLE</Text>
          </TouchableOpacity>
        </View>
      </View>
    );
  };

  return (
    <View
      style={[
        styles.screen,
        { paddingTop: insets.top + (callMinimized ? 58 : 8) },
      ]}>
      <View style={styles.header}>
        <TouchableOpacity
          onPress={() => navigation.goBack()}
          style={styles.back}
          hitSlop={{ top: 10, bottom: 10, left: 10, right: 10 }}>
          <Text style={styles.backText}>‹</Text>
        </TouchableOpacity>
        <View style={styles.headerText}>
          <Text style={styles.title}>DONKEY</Text>
          <Text style={styles.subtitle}>
            {game
              ? `${STATUS_LABEL[game.status] ?? game.status} · ${game.code}`
              : 'KAZHUTAKALI'}
          </Text>
        </View>
        {game ? (
          <TouchableOpacity onPress={share} style={styles.shareBtn} hitSlop={8}>
            <Text style={styles.shareText}>SHARE</Text>
          </TouchableOpacity>
        ) : null}
      </View>

      {loading ? (
        <View style={styles.centerFill}>
          <ActivityIndicator size="large" color={colors.accent} />
        </View>
      ) : !game ? (
        renderLanding()
      ) : game.status === 'lobby' ? (
        renderLobby()
      ) : (
        renderTable()
      )}

      {renderResult()}

      {notice ? (
        <View style={styles.noticeWrap} pointerEvents="none">
          <Text style={styles.noticeText}>{notice}</Text>
        </View>
      ) : null}
    </View>
  );
}

const makeStyles = ({ colors }: ResolvedTheme) =>
  StyleSheet.create({
    screen: {
      flex: 1,
      backgroundColor: colors.bg,
      paddingHorizontal: 14,
      paddingBottom: 10,
    },
    flex: { flex: 1 },
    centerFill: { flex: 1, alignItems: 'center', justifyContent: 'center' },

    header: {
      flexDirection: 'row',
      alignItems: 'center',
      paddingBottom: 10,
    },
    back: { paddingHorizontal: 8, paddingVertical: 2 },
    backText: {
      color: colors.accent,
      fontSize: 30,
      lineHeight: 30,
      textShadowColor: colors.glowInk,
      textShadowRadius: 10,
    },
    headerText: { flex: 1, marginLeft: 6 },
    title: {
      color: colors.text,
      fontSize: 19,
      fontWeight: '800',
      letterSpacing: 4,
      textShadowColor: colors.glowInk,
      textShadowRadius: 12,
    },
    subtitle: {
      color: colors.accent,
      fontSize: 10,
      letterSpacing: 2,
      marginTop: 2,
      fontWeight: '700',
    },
    shareBtn: {
      borderWidth: 1,
      borderColor: colors.borderGlow,
      paddingHorizontal: 12,
      paddingVertical: 7,
      borderRadius: 16,
      backgroundColor: 'rgba(0, 229, 255, 0.06)',
    },
    shareText: {
      color: colors.accent,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.6,
    },

    landing: {
      flexGrow: 1,
      alignItems: 'center',
      justifyContent: 'center',
      paddingVertical: 30,
    },
    suits: {
      color: colors.accent,
      fontSize: 22,
      letterSpacing: 8,
      marginBottom: 12,
      opacity: 0.9,
    },
    landingTitle: {
      color: colors.text,
      fontSize: 38,
      fontWeight: '900',
      letterSpacing: 10,
      textShadowColor: colors.glowInk,
      textShadowRadius: 18,
    },
    landingSub: {
      color: colors.accent,
      fontSize: 11,
      letterSpacing: 5,
      marginTop: 4,
      fontWeight: '700',
    },
    landingBlurb: {
      color: colors.subtext,
      fontSize: 14,
      lineHeight: 21,
      textAlign: 'center',
      marginTop: 22,
      marginBottom: 28,
      maxWidth: 330,
    },
    landingHint: {
      color: colors.subtext,
      fontSize: 12,
      lineHeight: 18,
      textAlign: 'center',
      marginTop: 24,
      maxWidth: 330,
      opacity: 0.85,
    },
    joinRow: {
      flexDirection: 'row',
      alignItems: 'center',
      marginTop: 14,
      gap: 8,
      width: '100%',
      maxWidth: 330,
    },
    joinInput: {
      flex: 1,
      backgroundColor: colors.panel,
      borderWidth: 1,
      borderColor: colors.border,
      borderRadius: 22,
      paddingHorizontal: 18,
      paddingVertical: 12,
      color: colors.text,
      fontSize: 14,
      letterSpacing: 3,
      fontWeight: '700',
      textAlign: 'center',
    },
    joinBtn: {
      borderWidth: 1,
      borderColor: brand.edge,
      backgroundColor: 'rgba(0, 243, 255, 0.08)',
      paddingHorizontal: 20,
      paddingVertical: 13,
      borderRadius: 22,
    },
    joinBtnText: {
      color: brand.cyan,
      fontSize: 12,
      fontWeight: '800',
      letterSpacing: 2,
    },

    primary: {
      marginTop: 18,
      borderRadius: 28,
      paddingVertical: 14,
      paddingHorizontal: 30,
      alignItems: 'center',
      borderWidth: 1,
      borderColor: brand.mintEdge,
      backgroundColor: 'rgba(0, 255, 163, 0.1)',
      shadowColor: brand.mint,
      shadowOpacity: 0.35,
      shadowRadius: 14,
      shadowOffset: { width: 0, height: 0 },
      elevation: 4,
    },
    primaryOff: { opacity: 0.38 },
    primaryText: {
      color: brand.mint,
      fontSize: 13,
      fontWeight: '900',
      letterSpacing: 2.4,
    },
    ghostBtn: {
      marginTop: 14,
      paddingVertical: 11,
      paddingHorizontal: 18,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colors.borderGlow,
      alignItems: 'center',
    },
    ghostText: {
      color: colors.accent,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.8,
    },
    ghostTextDanger: {
      color: colors.danger,
      fontSize: 11,
      fontWeight: '800',
      letterSpacing: 1.8,
    },
    rowButtons: {
      flexDirection: 'row',
      gap: 12,
      justifyContent: 'center',
      alignItems: 'center',
    },

    lobby: {
      paddingTop: 4,
      paddingBottom: 30,
      alignItems: 'center',
    },
    sectionLabel: {
      color: colors.accent,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 2.2,
    },
    codeBig: {
      color: colors.text,
      fontSize: 34,
      fontWeight: '900',
      letterSpacing: 9,
      marginTop: 4,
      textShadowColor: colors.glowInk,
      textShadowRadius: 14,
    },
    lobbyMeta: {
      color: colors.subtext,
      fontSize: 10,
      letterSpacing: 1.6,
      marginTop: 4,
      marginBottom: 18,
    },
    playersWrap: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: 10,
      marginVertical: 8,
    },
    waiting: {
      color: colors.subtext,
      fontSize: 11,
      letterSpacing: 1.6,
      marginTop: 20,
      textAlign: 'center',
    },
    lobbyHint: {
      color: colors.subtext,
      fontSize: 12,
      lineHeight: 18,
      textAlign: 'center',
      marginTop: 18,
      maxWidth: 320,
      opacity: 0.85,
    },

    chip: {
      width: 86,
      alignItems: 'center',
      borderRadius: 14,
      borderWidth: 1,
      borderColor: colors.border,
      backgroundColor: 'rgba(11, 18, 32, 0.6)',
      paddingVertical: 8,
      paddingHorizontal: 4,
    },
    chipActive: {
      borderColor: brand.mint,
      backgroundColor: 'rgba(0, 255, 163, 0.08)',
      shadowColor: brand.mint,
      shadowOpacity: 0.45,
      shadowRadius: 12,
      shadowOffset: { width: 0, height: 0 },
      elevation: 4,
    },
    chipLoser: {
      borderColor: colors.danger,
      backgroundColor: 'rgba(255, 77, 109, 0.08)',
    },
    chipLeft: { opacity: 0.4 },
    chipAvatar: {
      width: 38,
      height: 38,
      borderRadius: 19,
      borderWidth: 1.4,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(3, 7, 13, 0.8)',
      shadowOpacity: 0.5,
      shadowRadius: 8,
      shadowOffset: { width: 0, height: 0 },
    },
    chipAvatarActive: { borderWidth: 2 },
    chipInitial: { fontSize: 13, fontWeight: '900', letterSpacing: 1 },
    chipName: {
      color: colors.text,
      fontSize: 10,
      fontWeight: '700',
      marginTop: 5,
      maxWidth: 78,
      textAlign: 'center',
    },
    chipCount: {
      color: colors.subtext,
      fontSize: 8,
      fontWeight: '800',
      letterSpacing: 1,
      marginTop: 2,
    },
    chipCountActive: { color: brand.mint },
    chipCountLoser: { color: colors.danger },
    chipCountSafe: { color: colors.accentDim },
    chipDot: {
      position: 'absolute',
      top: 5,
      right: 6,
      width: 6,
      height: 6,
      borderRadius: 3,
      backgroundColor: brand.mint,
    },

    opponents: {
      flexDirection: 'row',
      flexWrap: 'wrap',
      justifyContent: 'center',
      gap: 8,
      paddingVertical: 6,
    },
    felt: {
      flex: 1,
      marginTop: 8,
      borderRadius: 24,
      borderWidth: 1,
      borderColor: colors.borderGlow,
      padding: 14,
      alignItems: 'center',
      justifyContent: 'center',
      backgroundColor: 'rgba(6, 14, 26, 0.55)',
      overflow: 'hidden',
    },
    feltHead: {
      position: 'absolute',
      top: 12,
      left: 16,
      right: 16,
      flexDirection: 'row',
      justifyContent: 'space-between',
    },
    lead: {
      color: colors.accent,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 2,
    },
    tableCount: {
      color: colors.subtext,
      fontSize: 9,
      fontWeight: '700',
      letterSpacing: 1.4,
    },
    pile: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'center',
      minHeight: 74,
      marginTop: 12,
      marginBottom: 10,
    },
    pileCard: { marginHorizontal: 1 },
    pileCardOverlap: { marginLeft: -16 },
    pileEmpty: {
      color: colors.subtext,
      fontSize: 26,
      opacity: 0.35,
    },
    message: {
      color: colors.text,
      fontSize: 14,
      lineHeight: 20,
      textAlign: 'center',
      fontWeight: '600',
      maxWidth: 320,
    },
    trickLine: {
      color: colors.subtext,
      fontSize: 11,
      letterSpacing: 0.4,
      marginTop: 6,
      textAlign: 'center',
    },

    turnBar: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      paddingHorizontal: 6,
      paddingTop: 12,
      paddingBottom: 4,
    },
    turnText: {
      color: colors.accent,
      fontSize: 12,
      fontWeight: '900',
      letterSpacing: 2,
    },
    turnMine: {
      color: brand.mint,
      textShadowColor: brand.mint,
      textShadowRadius: 10,
    },
    turnSub: {
      color: colors.subtext,
      fontSize: 9,
      fontWeight: '700',
      letterSpacing: 1,
    },

    handArea: {
      paddingTop: 4,
      paddingBottom: 4,
    },
    handHead: {
      flexDirection: 'row',
      alignItems: 'center',
      justifyContent: 'space-between',
      marginBottom: 8,
      paddingHorizontal: 4,
    },
    leaveLink: {
      color: colors.subtext,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 1.4,
    },
    handScroll: {
      alignItems: 'flex-end',
      paddingTop: 12,
      paddingBottom: 2,
      paddingHorizontal: 2,
      gap: 5,
    },
    handCard: { marginRight: 0 },
    handHint: {
      color: colors.subtext,
      fontSize: 12,
      textAlign: 'center',
      marginTop: 10,
      minHeight: 18,
    },
    safeText: {
      color: brand.mint,
      fontSize: 13,
      lineHeight: 19,
      textAlign: 'center',
      paddingVertical: 18,
      paddingHorizontal: 12,
      letterSpacing: 0.4,
    },

    resultHost: {
      position: 'absolute',
      top: 0,
      left: 0,
      right: 0,
      bottom: 0,
      backgroundColor: 'rgba(3, 7, 13, 0.82)',
      alignItems: 'center',
      justifyContent: 'center',
      padding: 22,
      zIndex: 20,
    },
    resultCard: {
      width: '100%',
      maxWidth: 360,
      borderRadius: 22,
      borderWidth: 1,
      borderColor: colors.borderGlow,
      backgroundColor: 'rgba(8, 18, 30, 0.98)',
      padding: 24,
      alignItems: 'center',
      shadowColor: colors.accent,
      shadowOpacity: 0.3,
      shadowRadius: 24,
      shadowOffset: { width: 0, height: 0 },
      elevation: 10,
    },
    resultKicker: {
      color: colors.subtext,
      fontSize: 10,
      fontWeight: '800',
      letterSpacing: 3,
      marginBottom: 10,
    },
    resultName: {
      color: colors.text,
      fontSize: 22,
      fontWeight: '900',
      letterSpacing: 1,
      textAlign: 'center',
    },
    resultLose: {
      color: colors.danger,
      textShadowColor: colors.danger,
      textShadowRadius: 12,
    },
    resultSub: {
      color: colors.subtext,
      fontSize: 13,
      lineHeight: 19,
      textAlign: 'center',
      marginTop: 10,
    },

    noticeWrap: {
      position: 'absolute',
      left: 18,
      right: 18,
      bottom: 18,
      alignItems: 'center',
      zIndex: 30,
    },
    noticeText: {
      color: colors.text,
      backgroundColor: 'rgba(21, 32, 48, 0.96)',
      borderColor: colors.borderGlow,
      borderWidth: 1,
      borderRadius: 14,
      paddingVertical: 10,
      paddingHorizontal: 16,
      fontSize: 12,
      lineHeight: 17,
      textAlign: 'center',
      overflow: 'hidden',
    },
  });
