import { supabase } from './supabase';
import { readFileBase64 } from './audio';

export type User = {
  id: string;
  name: string;
  about: string;
  photoUrl: string | null;
  phone: string;
  email: string;
};

export type Message = {
  id: string;
  chatId: string;
  senderId: string;
  text: string;
  createdAt: number;
  deliveredAt: number | null;
  readAt: number | null;
  /** Voice notes carry an audio file instead of text. */
  kind: 'text' | 'voice';
  /** Storage path inside the private `voice` bucket. */
  audioPath: string | null;
  audioDurationMs: number | null;
  /** 32-step amplitude envelope captured while recording. */
  waveform: number[] | null;
  /** Local file while a voice note is still uploading (never from the server). */
  localUri?: string;
  /** Upload/insert still in flight. */
  pending?: boolean;
  /** Upload or insert failed — offer a retry. */
  failed?: boolean;
  /** Set once either side deleted the message for everyone. */
  deletedAt: number | null;
};

export type ChatSummary = {
  id: string;
  user: User;
  lastMessage: {
    id: string;
    text: string;
    senderId: string;
    createdAt: number;
    kind?: 'text' | 'voice';
    /** The preview points at a tombstone. */
    deleted?: boolean;
  } | null;
  unread: number;
};

export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

const mapUser = (u: any): User => ({
  id: u.id,
  name: u.name || '',
  about: u.about || '',
  photoUrl: u.photo_url || null,
  phone: u.phone || '',
  email: u.email || '',
});

const mapMessage = (m: any): Message => ({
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
});

/**
 * base64 -> bytes. Hermes has `atob`, but its output is a binary string that
 * would still need a second pass, and a 1 MB note makes that pass the slowest
 * part of sending. A direct table lookup keeps uploads instant.
 */
const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const decodeBase64 = (input: string): Uint8Array => {
  const clean = input.replace(/[^A-Za-z0-9+/]/g, '');
  const len = clean.length;
  const out = new Uint8Array(Math.floor((len * 3) / 4));
  let o = 0;
  for (let i = 0; i < len; i += 4) {
    const a = B64.indexOf(clean[i]);
    const b = B64.indexOf(clean[i + 1]);
    const c = B64.indexOf(clean[i + 2]);
    const d = B64.indexOf(clean[i + 3]);
    out[o++] = (a << 2) | (b >> 4);
    if (c > -1) out[o++] = ((b & 15) << 4) | (c >> 2);
    if (d > -1) out[o++] = ((c & 3) << 6) | d;
  }
  return out.subarray(0, o);
};

/**
 * Signed URLs for the private `voice` bucket. Playback happens moments after a
 * bubble is tapped, so the URLs are cached for their full hour instead of being
 * reissued per render.
 */
const voiceUrlCache = new Map<string, { url: string; expiresAt: number }>();
const VOICE_URL_TTL_S = 3600;

/**
 * Messages this user hid with "delete for me". Kept server-side (not in
 * AsyncStorage) so the same account sees the same chat on any device.
 */
const hiddenMessageIds = async (chatId: string, userId: string): Promise<string[]> => {
  const { data } = await supabase
    .from('message_deletions')
    .select('message_id')
    .eq('chat_id', chatId)
    .eq('user_id', userId);
  return (data ?? []).map(row => row.message_id as string);
};

const idFilter = (ids: string[]) => `(${ids.join(',')})`;

export async function voiceUrl(path: string): Promise<string> {
  const hit = voiceUrlCache.get(path);
  if (hit && hit.expiresAt - Date.now() > 60_000) return hit.url;

  const { data, error } = await supabase.storage.from('voice').createSignedUrl(path, VOICE_URL_TTL_S);
  if (error || !data?.signedUrl) {
    throw new ApiError(error?.message || 'Could not load voice note', 400);
  }
  voiceUrlCache.set(path, {
    url: data.signedUrl,
    expiresAt: Date.now() + VOICE_URL_TTL_S * 1000,
  });
  return data.signedUrl;
}

export const api = {
  /**
   * Starts the Google OAuth flow. Supabase opens the browser; when the user
   * finishes, the deep link `livon://auth-callback` brings them back and
   * `supabase.auth.onAuthStateChange` fires with a session.
   */
  signInWithGoogle: async (redirectTo: string) => {
    const { data, error } = await supabase.auth.signInWithOAuth({
      provider: 'google',
      options: {
        redirectTo,
        skipBrowserRedirect: true,
        queryParams: { prompt: 'select_account' },
      },
    });
    if (error) throw new ApiError(error.message, 400);
    return { url: data.url as string };
  },

  /** Creates the `public.users` row for a freshly signed-in auth user. */
  ensureProfile: async (): Promise<User> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const meta: any = user.user_metadata ?? {};
    const email: string = user.email ?? '';
    const name: string = meta.full_name || meta.name || '';
    const avatar: string | null = meta.avatar_url || meta.picture || null;

    const { data: existing } = await supabase
      .from('users')
      .select('*')
      .eq('id', user.id)
      .single();

    if (existing) return mapUser(existing);

    const { data: created, error } = await supabase
      .from('users')
      .insert({
        id: user.id,
        phone: null,
        name,
        email,
        about: 'Hey there! I am using livOn',
        photo_url: avatar,
      })
      .select()
      .single();

    if (error) throw new ApiError(error.message, 400);
    return mapUser(created);
  },

  me: async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { data: profile } = await supabase
      .from('users')
      .select('*')
      .eq('id', user.id)
      .single();

    return { user: mapUser(profile) };
  },

  updateMe: async (patch: { name?: string; about?: string }) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const updateData: any = {};
    if (patch.name !== undefined) updateData.name = patch.name;
    if (patch.about !== undefined) updateData.about = patch.about;

    const { data: profile, error } = await supabase
      .from('users')
      .update(updateData)
      .eq('id', user.id)
      .select()
      .single();

    if (error) throw new ApiError(error.message, 400);
    return { user: mapUser(profile) };
  },

  uploadPhoto: async (uri: string, fileName = 'photo.jpg', type = 'image/jpeg') => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    // Convert uri to blob
    const response = await fetch(uri);
    const blob = await response.blob();

    const fileExt = fileName.split('.').pop();
    const filePath = `${user.id}/${Date.now()}.${fileExt}`;

    const { error: uploadError } = await supabase.storage
      .from('avatars')
      .upload(filePath, blob, { contentType: type, upsert: true });

    if (uploadError) throw new ApiError(uploadError.message, 400);

    const {
      data: { publicUrl },
    } = supabase.storage.from('avatars').getPublicUrl(filePath);

    const { data: profile, error } = await supabase
      .from('users')
      .update({ photo_url: publicUrl })
      .eq('id', user.id)
      .select()
      .single();

    if (error) throw new ApiError(error.message, 400);
    return { user: mapUser(profile) };
  },

  users: async (q = '') => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    let query = supabase.from('users').select('*').neq('id', user.id).limit(200);

    if (q) {
      query = query.or(`name.ilike.%${q}%,phone.ilike.%${q}%,email.ilike.%${q}%`);
    }

    const { data, error } = await query;
    if (error) throw new ApiError(error.message, 400);
    return { users: (data || []).map(mapUser) };
  },

  /** Look up a single profile by id (used when opening a chat from a push). */
  getUser: async (userId: string) => {
    const { data, error } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .maybeSingle();
    if (error) throw new ApiError(error.message, 400);
    if (!data) throw new ApiError('User not found', 404);
    return { user: mapUser(data) };
  },

  chats: async () => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { data: memberships, error } = await supabase
      .from('chat_members')
      .select('chat_id')
      .eq('user_id', user.id);

    if (error) throw new ApiError(error.message, 400);
    if (!memberships || memberships.length === 0) return { chats: [] };

    const chatIds = memberships.map(m => m.chat_id);

    // One query for every message this user has hidden; the per-chat filters
    // below keep them out of previews and unread counts.
    const { data: hiddenRows } = await supabase
      .from('message_deletions')
      .select('chat_id, message_id')
      .eq('user_id', user.id);

    const hiddenByChat = new Map<string, string[]>();
    for (const row of hiddenRows ?? []) {
      const list = hiddenByChat.get(row.chat_id) ?? [];
      list.push(row.message_id);
      hiddenByChat.set(row.chat_id, list);
    }

    const { data: chatsData, error: chatsError } = await supabase
      .from('chats')
      .select('*')
      .in('id', chatIds)
      .order('created_at', { ascending: false });

    if (chatsError) throw new ApiError(chatsError.message, 400);

    const result: ChatSummary[] = [];

    for (const chat of chatsData || []) {
      // Get other member
      const { data: members } = await supabase
        .from('chat_members')
        .select('user_id')
        .eq('chat_id', chat.id)
        .neq('user_id', user.id);

      const otherId = members?.[0]?.user_id;
      if (!otherId) continue;

      const { data: otherUser } = await supabase
        .from('users')
        .select('*')
        .eq('id', otherId)
        .single();

      // Get last message (skipping anything this user deleted for themselves)
      const hidden = hiddenByChat.get(chat.id) ?? [];
      let lastQuery = supabase
        .from('messages')
        .select('*')
        .eq('chat_id', chat.id)
        .order('created_at', { ascending: false })
        .limit(1);
      if (hidden.length) lastQuery = lastQuery.not('id', 'in', idFilter(hidden));
      const { data: lastMsg } = await lastQuery.maybeSingle();

      // Count unread (hidden and tombstoned messages don't count)
      let unreadQuery = supabase
        .from('messages')
        .select('*', { count: 'exact', head: true })
        .eq('chat_id', chat.id)
        .neq('sender_id', user.id)
        .is('read_at', null)
        .is('deleted_at', null);
      if (hidden.length) unreadQuery = unreadQuery.not('id', 'in', idFilter(hidden));
      const { count } = await unreadQuery;

      result.push({
        id: chat.id,
        user: mapUser(otherUser),
        lastMessage: lastMsg
          ? {
              id: lastMsg.id,
              text: lastMsg.text,
              senderId: lastMsg.sender_id,
              createdAt: new Date(lastMsg.created_at).getTime(),
              kind: lastMsg.kind === 'voice' ? 'voice' : 'text',
              deleted: !!lastMsg.deleted_at,
            }
          : null,
        unread: count || 0,
      });
    }

    // Sort by last message time
    result.sort((a, b) => {
      const at = a.lastMessage?.createdAt || 0;
      const bt = b.lastMessage?.createdAt || 0;
      return bt - at;
    });

    return { chats: result };
  },

  startDirectChat: async (userId: string) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const key = [user.id, userId].sort().join(':');

    // One atomic call creates the chat and both memberships. Doing this with
    // plain inserts hits a chicken-and-egg with RLS: the chats SELECT policy
    // needs membership, but we can't insert membership without the chat id.
    const { data: chatId, error } = await supabase.rpc('join_direct_chat', {
      p_direct_key: key,
      p_other_user: userId,
    });
    if (error) throw new ApiError(error.message, 400);
    if (!chatId) throw new ApiError('Could not create chat', 500);

    const { data: otherUser } = await supabase
      .from('users')
      .select('*')
      .eq('id', userId)
      .maybeSingle();

    return {
      chat: {
        id: chatId as string,
        user: mapUser(otherUser),
        lastMessage: null,
        unread: 0,
      },
    };
  },

  messages: async (chatId: string, before?: number) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const hidden = user ? await hiddenMessageIds(chatId, user.id) : [];

    let query = supabase
      .from('messages')
      .select('*')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (before) {
      query = query.lt('created_at', new Date(before).toISOString());
    }
    if (hidden.length) {
      query = query.not('id', 'in', idFilter(hidden));
    }

    const { data, error } = await query;
    if (error) throw new ApiError(error.message, 400);

    const hiddenSet = new Set(hidden);
    const messages = (data || [])
      .filter(row => !hiddenSet.has(row.id))
      .reverse()
      .map(mapMessage);
    return { messages };
  },

  sendMessage: async (chatId: string, text: string) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { data, error } = await supabase
      .from('messages')
      .insert({
        chat_id: chatId,
        sender_id: user.id,
        text: text.trim(),
      })
      .select()
      .single();

    if (error) throw new ApiError(error.message, 400);
    return mapMessage(data);
  },

  /**
   * Uploads a recorded note to the private `voice` bucket, then inserts the
   * message row. The path is `{chatId}/{userId}-{time}.m4a` so the storage
   * policy can check membership from the first folder.
   */
  sendVoiceMessage: async (
    chatId: string,
    take: { path: string; durationMs: number; waveform?: number[] }
  ): Promise<Message> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const bytes = decodeBase64(await readFileBase64(take.path));
    const filePath = `${chatId}/${user.id}-${Date.now()}.m4a`;

    const { error: uploadError } = await supabase.storage
      .from('voice')
      .upload(filePath, bytes, { contentType: 'audio/mp4', upsert: false });
    if (uploadError) throw new ApiError(uploadError.message, 400);

    const { data, error } = await supabase
      .from('messages')
      .insert({
        chat_id: chatId,
        sender_id: user.id,
        text: '',
        kind: 'voice',
        audio_path: filePath,
        audio_duration_ms: Math.max(0, Math.round(take.durationMs)),
        audio_waveform:
          take.waveform && take.waveform.length ? take.waveform.map(v => Math.round(v)) : null,
      })
      .select()
      .single();

    if (error) {
      // Don't leave an orphaned file paying rent in the bucket.
      await supabase.storage.from('voice').remove([filePath]);
      throw new ApiError(error.message, 400);
    }
    return mapMessage(data);
  },

  /** Hide one message from this account only (every device, after reload). */
  deleteMessageForMe: async (chatId: string, messageId: string) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { error } = await supabase.from('message_deletions').upsert(
      { message_id: messageId, chat_id: chatId, user_id: user.id },
      { onConflict: 'message_id,user_id', ignoreDuplicates: true }
    );
    if (error) throw new ApiError(error.message, 400);
  },

  /**
   * Tombstone a message for both sides: text and audio are wiped, the row stays
   * so realtime UPDATE reaches the other phone and both render the placeholder.
   */
  deleteMessageForEveryone: async (message: Message): Promise<Message> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { data, error } = await supabase
      .from('messages')
      .update({
        text: '',
        deleted_at: new Date().toISOString(),
        audio_path: null,
        audio_duration_ms: null,
        audio_waveform: null,
      })
      .eq('id', message.id)
      .eq('sender_id', user.id)
      .select()
      .single();
    if (error) throw new ApiError(error.message, 400);

    if (message.audioPath) {
      // Best effort — the row is already a tombstone, so a failed unlink only
      // leaves a file nobody points at any more.
      supabase
        .storage.from('voice')
        .remove([message.audioPath])
        .catch(() => undefined);
    }
    return mapMessage(data);
  },

  markRead: async (chatId: string) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) return;

    await supabase
      .from('messages')
      .update({ read_at: new Date().toISOString() })
      .eq('chat_id', chatId)
      .neq('sender_id', user.id)
      .is('read_at', null);
  },
};
