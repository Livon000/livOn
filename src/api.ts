import { supabase } from './supabase';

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
};

export type ChatSummary = {
  id: string;
  user: User;
  lastMessage: {
    id: string;
    text: string;
    senderId: string;
    createdAt: number;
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
});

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

      // Get last message
      const { data: lastMsg } = await supabase
        .from('messages')
        .select('*')
        .eq('chat_id', chat.id)
        .order('created_at', { ascending: false })
        .limit(1)
        .single();

      // Count unread
      const { count } = await supabase
        .from('messages')
        .select('*', { count: 'exact', head: true })
        .eq('chat_id', chat.id)
        .neq('sender_id', user.id)
        .is('read_at', null);

      result.push({
        id: chat.id,
        user: mapUser(otherUser),
        lastMessage: lastMsg
          ? {
              id: lastMsg.id,
              text: lastMsg.text,
              senderId: lastMsg.sender_id,
              createdAt: new Date(lastMsg.created_at).getTime(),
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
    let query = supabase
      .from('messages')
      .select('*')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: false })
      .limit(50);

    if (before) {
      query = query.lt('created_at', new Date(before).toISOString());
    }

    const { data, error } = await query;
    if (error) throw new ApiError(error.message, 400);

    const messages = (data || []).reverse().map(mapMessage);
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
