import { supabase } from './supabase';
import { decodeKaraokeText } from './karaoke';
import { markOnline } from './netState';
import { localFirstEnabled } from './localFlag';
import { markChatRead } from './localDb';
import { emitLocalChange } from './localEvents';
import type { Message, User } from './api';

let channels: any[] = [];

/** Supabase realtime is always connected once the app has a session. */
export function connectSocket(_token?: string) {
  return { connected: true };
}

/** Kept for compatibility — there is no socket object anymore. */
export function getSocket() {
  return null;
}

export function disconnectSocket() {
  channels.forEach(c => supabase.removeChannel(c));
  channels = [];
  typingChannels.forEach(entry => {
    try {
      supabase.removeChannel(entry.channel);
    } catch {
      // best effort
    }
  });
  typingChannels.clear();
  stopPresence();
}

/** Postgres row -> app Message. */
export function mapRow(m: any): Message {
  return {
    id: m.id,
    chatId: m.chat_id,
    senderId: m.sender_id,
    text: m.text,
    createdAt: new Date(m.created_at).getTime(),
    deliveredAt: m.delivered_at ? new Date(m.delivered_at).getTime() : null,
    readAt: m.read_at ? new Date(m.read_at).getTime() : null,
    kind:
      m.kind === 'voice' || m.kind === 'image' || m.kind === 'video' ? m.kind : 'text',
    audioPath: m.audio_path ?? null,
    audioDurationMs: m.audio_duration_ms ?? null,
    waveform: Array.isArray(m.audio_waveform) ? m.audio_waveform : null,
    mediaPath: m.media_path ?? null,
    mediaKind: m.media_kind === 'image' || m.media_kind === 'video' ? m.media_kind : null,
    mediaThumbPath: m.media_thumb_path ?? null,
    mediaWidth: m.media_width ?? null,
    mediaHeight: m.media_height ?? null,
    mediaDurationMs: m.media_duration_ms ?? null,
    backdrop: m.media_backdrop ?? null,
    musicPath: m.music_path ?? null,
    musicUrl: m.music_url ?? null,
    musicTitle: m.music_title ?? null,
    musicArtist: m.music_artist ?? null,
    musicArt: m.music_art ?? null,
    karaoke: decodeKaraokeText(m.text),
    viewLimit: m.view_limit ?? 0,
    viewCount: m.view_count ?? 0,
    consumedAt: m.consumed_at ? new Date(m.consumed_at).getTime() : null,
    deletedAt: m.deleted_at ? new Date(m.deleted_at).getTime() : null,
    replyTo: m.reply_to ?? null,
    forwarded: m.forwarded === true,
    editedAt: m.edited_at ? new Date(m.edited_at).getTime() : null,
    // Realtime rows must carry these too: dropping them here would erase the
    // reactions on screen every time somebody reacts.
    reactions:
      m.reactions && typeof m.reactions === 'object'
        ? (m.reactions as Record<string, string>)
        : null,
  };
}

export async function sendMessage(chatId: string, toUserId: string, text: string): Promise<Message> {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const { data, error } = await supabase
    .from('messages')
    .insert({
      chat_id: chatId,
      sender_id: user.id,
      text: text.trim(),
    })
    .select()
    .single();

  if (error) throw new Error(error.message);
  return mapRow(data);
}

export const markRead = async (chatId: string) => {
  // Reading is a fact about this device, so it is recorded before the request:
  // the badge clears even when the network call fails.
  if (localFirstEnabled()) {
    try {
      markChatRead(chatId, Date.now());
      emitLocalChange(chatId);
    } catch {
      // The network path below still records it on the server.
    }
  }
  const { api } = await import('./api');
  await api.markRead(chatId);
};

export const sendTyping = (chatId: string, isTyping: boolean, userId?: string) => {
  if (!userId) return;
  const entry = getTypingChannel(chatId);
  entry.channel
    .send?.({ type: 'broadcast', event: 'typing', payload: { chatId, userId, isTyping } })
    .catch(() => {});
};

/** ── Typing broadcast ───────────────────────────────────────────────── */

type TypingListener = (userId: string, isTyping: boolean) => void;

/** Per-chat channel; created lazily, removed once the last listener leaves. */
const typingChannels = new Map<string, { channel: any; listeners: Set<TypingListener> }>();

/**
 * Live typing from the other side. The channel joins the moment either side
 * needs it (sending or receiving) and is dropped when a room's last listener
 * unsubscribes, so a chat left open in the list costs nothing.
 */
function getTypingChannel(chatId: string) {
  let entry = typingChannels.get(chatId);
  if (!entry) {
    const listeners = new Set<TypingListener>();
    const channel = supabase
      .channel(`typing:${chatId}`, { config: { broadcast: { self: false } } })
      .on('broadcast', { event: 'typing' }, ({ payload }: { payload: any }) => {
        const userId = String(payload?.userId ?? '');
        if (!userId) return;
        listeners.forEach(listener => listener(userId, payload.isTyping !== false));
      })
      .subscribe();
    entry = { channel, listeners };
    typingChannels.set(chatId, entry);
  }
  return entry;
}

export function subscribeToTyping(chatId: string, onTyping: TypingListener): () => void {
  const entry = getTypingChannel(chatId);
  entry.listeners.add(onTyping);
  return () => {
    entry.listeners.delete(onTyping);
    if (entry.listeners.size === 0) {
      try {
        supabase.removeChannel(entry.channel);
      } catch {
        // best effort — the channel may have died on its own
      }
      typingChannels.delete(chatId);
    }
  };
}

export type IncomingMessage = { message: Message; chat: { id: string }; from: User };

/**
 * Stream INSERT (and tombstone UPDATE) events for one open chat.
 *
 * `onResync` fires every time the channel rejoins after a drop. Realtime does
 * not replay what it missed, so the room uses that signal to ask for the gap.
 */
export function subscribeToChat(
  chatId: string,
  onMessage: (msg: Message) => void,
  onUpdate?: (msg: Message) => void,
  onResync?: () => void
) {
  let everJoined = false;
  // Reopening a chat (fast back-and-forth, or profile -> Message while the
  // room is still mounted) used to reuse the topic of a channel that had not
  // finished unsubscribing, and Supabase throws on the second `.on()`.
  const topic = `realtime:messages:${chatId}`;
  for (const stale of supabase.getChannels()) {
    if (stale.topic === topic) supabase.removeChannel(stale);
  }
  const channel = supabase
    .channel(`messages:${chatId}`)
    .on(
      'postgres_changes',
      {
        event: 'INSERT',
        schema: 'public',
        table: 'messages',
        filter: `chat_id=eq.${chatId}`,
      },
      payload => onMessage(mapRow(payload.new))
    )
    .on(
      'postgres_changes',
      {
        event: 'UPDATE',
        schema: 'public',
        table: 'messages',
        filter: `chat_id=eq.${chatId}`,
      },
      payload => onUpdate?.(mapRow(payload.new))
    )
    .subscribe((status: string) => {
      // Only SUBSCRIBED matters, and the flag must survive a drop: clearing it
      // on CHANNEL_ERROR makes the reconnection look like a first join, which
      // is exactly the case that must refetch the missed rows.
      if (status !== 'SUBSCRIBED') return;
      // A live channel is proof the network is back, so cached screens may
      // refresh again even if the last request failed a moment ago.
      markOnline();
      const reconnected = everJoined;
      everJoined = true;
      if (reconnected) onResync?.();
    });

  channels.push(channel);
  return () => {
    supabase.removeChannel(channel);
  };
}

export type RealtimeMessage =
  | { type: 'insert'; message: Message }
  | { type: 'update'; message: Message };

/**
 * One channel for every message row visible to us. RLS scopes it to chats we
 * belong to, which is exactly what the chat list needs.
 *
 * `onResync` fires on every rejoin, so the list can refresh and the outbox can
 * drain as soon as the network is back.
 */
export function subscribeToAllMessages(
  onEvent: (e: RealtimeMessage) => void,
  onResync?: () => void
) {
  let everJoined = false;
  const channel = supabase
    .channel('messages:all')
    .on(
      'postgres_changes',
      { event: 'INSERT', schema: 'public', table: 'messages' },
      payload => onEvent({ type: 'insert', message: mapRow(payload.new) })
    )
    .on(
      'postgres_changes',
      { event: 'UPDATE', schema: 'public', table: 'messages' },
      payload => onEvent({ type: 'update', message: mapRow(payload.new) })
    )
    .subscribe((status: string) => {
      if (status !== 'SUBSCRIBED') return;
      markOnline();
      const reconnected = everJoined;
      everJoined = true;
      if (reconnected) onResync?.();
    });

  channels.push(channel);
  return () => {
    supabase.removeChannel(channel);
  };
}

/** ── Presence ("Ready to Project") ──────────────────────────────────── */

/** Per-member state on the presence channel. */
export type PresenceState = {
  /** App is open and reachable — the "ghost dot" tier. */
  ready: boolean;
  /** Reserved for Shadow Call: set while a call is in progress. */
  inCall: boolean;
};

let presenceChannel: any = null;
let presenceUserId: string | null = null;
let presenceFlags: PresenceState = { ready: true, inCall: false };
const presenceListeners = new Set<(states: Record<string, PresenceState>) => void>();

/** `presenceState()` is keyed by the presence key (== user id). */
function presenceSnapshot(): Record<string, PresenceState> {
  const states: Record<string, PresenceState> = {};
  const raw = (presenceChannel?.presenceState?.() ?? {}) as Record<string, any[]>;
  for (const [key, metas] of Object.entries(raw)) {
    const meta = (metas as any[])?.[metas.length - 1];
    if (!meta || typeof meta !== 'object') continue;
    states[key] = {
      ready: meta.ready !== false,
      inCall: meta.inCall === true,
    };
  }
  return states;
}

function emitPresence() {
  const snapshot = presenceSnapshot();
  presenceListeners.forEach(listener => {
    try {
      listener(snapshot);
    } catch {
      // a broken screen must not kill the channel
    }
  });
}

/**
 * Joins the app-wide presence channel and starts tracking under `userId`.
 * Idempotent: calling again with the same id is a no-op, with a new id
 * re-joins (sign-out → sign-in). When the app drops, Supabase removes the
 * member automatically — no server-side last_seen needed.
 */
export function startPresence(userId: string) {
  if (presenceChannel && presenceUserId === userId) return;
  stopPresence();
  presenceUserId = userId;
  presenceFlags = { ready: true, inCall: false };
  presenceChannel = supabase.channel('presence:livon', {
    config: { presence: { key: userId } },
  });
  presenceChannel
    .on('presence', { event: 'sync' }, emitPresence)
    .on('presence', { event: 'join' }, () => emitPresence())
    .on('presence', { event: 'leave' }, () => emitPresence())
    .subscribe((status: any) => {
      if (status === 'SUBSCRIBED') {
        presenceChannel?.track(presenceFlags);
        emitPresence();
      }
    });
}

export function stopPresence() {
  if (!presenceChannel) return;
  try {
    supabase.removeChannel(presenceChannel);
  } catch {
    // best effort
  }
  presenceChannel = null;
  presenceUserId = null;
}

/** Flags are additive; future callers pass `{ inCall: true }` before a ring. */
export function setPresenceFlags(partial: Partial<PresenceState>) {
  presenceFlags = { ...presenceFlags, ...partial };
  if (presenceChannel) {
    presenceChannel.track(presenceFlags);
    emitPresence();
  }
}

/** Registers a snapshot listener and fires it once with the current state. */
export function subscribeToPresence(
  onChange: (states: Record<string, PresenceState>) => void
): () => void {
  presenceListeners.add(onChange);
  onChange(presenceSnapshot());
  return () => {
    presenceListeners.delete(onChange);
  };
}
