import { supabase } from './supabase';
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
    kind: m.kind === 'voice' ? 'voice' : 'text',
    audioPath: m.audio_path ?? null,
    audioDurationMs: m.audio_duration_ms ?? null,
    waveform: Array.isArray(m.audio_waveform) ? m.audio_waveform : null,
    deletedAt: m.deleted_at ? new Date(m.deleted_at).getTime() : null,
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
  const { api } = await import('./api');
  await api.markRead(chatId);
};

export const sendTyping = (_chatId: string, _isTyping: boolean) => {
  // Typing indicators can be added with Supabase Presence later if needed.
};

export type IncomingMessage = { message: Message; chat: { id: string }; from: User };

/** Stream INSERT (and tombstone UPDATE) events for one open chat. */
export function subscribeToChat(
  chatId: string,
  onMessage: (msg: Message) => void,
  onUpdate?: (msg: Message) => void
) {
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
    .subscribe();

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
 */
export function subscribeToAllMessages(onEvent: (e: RealtimeMessage) => void) {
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
    .subscribe();

  channels.push(channel);
  return () => {
    supabase.removeChannel(channel);
  };
}
