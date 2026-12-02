import { supabase, SUPABASE_URL } from './supabase';
import { readFileBase64 } from './audio';
import { newId } from './ids';
import { MESSAGE_PAGE_SIZE } from './chatWindow';
import { decodeKaraokeText, encodeKaraokeText, type KaraokeBacking, type KaraokeMeta } from './karaoke';
import { encodeCallLog, type CallLog } from './call/callLogMessage';
import {
  onUploadProgress,
  storageObjectUrl,
  supportsMedia,
  uploadFile,
  type MediaKind,
  type PickedMedia,
} from './media';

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
  kind: 'text' | 'voice' | 'image' | 'video' | 'sticker' | 'call';
  /** User-created sticker: its rendered file travels on the message itself. */
  stickerId?: string | null;
  stickerUrl?: string | null;
  stickerKind?: 'static' | 'animated' | null;
  stickerDurationMs?: number | null;
  stickerAudioUrl?: string | null;
  /** Storage path inside the private `voice` bucket. */
  audioPath: string | null;
  audioDurationMs: number | null;
  /** 32-step amplitude envelope captured while recording. */
  waveform: number[] | null;

  /** Photo/video storage path inside the private `media` bucket. */
  mediaPath: string | null;
  mediaKind: MediaKind | null;
  mediaThumbPath: string | null;
  mediaWidth: number | null;
  mediaHeight: number | null;
  mediaDurationMs: number | null;
  /** `self` (dimmed copy) or `#hex:#hex`. */
  backdrop: string | null;
  /** Background music, played alongside the media. */
  musicPath: string | null;
  musicUrl: string | null;
  musicTitle: string | null;
  musicArtist: string | null;
  musicArt: string | null;
  /** Decoded karaoke block; present only on karaoke drops. */
  karaoke?: KaraokeMeta | null;
  /** 0 = unlimited, 1 = view once, 2 = view twice. */
  viewLimit: number;
  viewCount: number;
  /** The view limit was reached and the files were deleted. */
  consumedAt: number | null;

  /** Local file while a voice note is still uploading (never from the server). */
  localUri?: string;
  /** Local poster frame for an unsent video. */
  localThumbUri?: string | null;
  /** Upload/insert still in flight. */
  pending?: boolean;
  /** The message exists but its full-quality file is still streaming. */
  uploading?: boolean;
  /** 0..1 while the media uploads. */
  progress?: number;
  /** Upload or insert failed — offer a retry. */
  failed?: boolean;
  /** Set once either side deleted the message for everyone. */
  deletedAt: number | null;
  /** Message ID being replied to (null if this is a regular message). */
  replyTo?: string | null;
  /** Reactions: emoji -> comma-separated sender IDs who reacted. */
  reactions?: Record<string, string> | null;
  /** A copy of someone else's message — the bubble labels it "Forwarded". */
  forwarded?: boolean;
  /** When the sender last changed the text; the bubble then shows "Edited". */
  editedAt?: number | null;
};

/** Music attached to an outgoing photo/video. */
export type MediaMusic =
  | { source: 'file'; path: string; title: string; durationMs: number; mime: string }
  | {
      source: 'catalog';
      title: string;
      artist: string;
      artUrl: string;
      url: string;
      durationMs: number;
    };

export type MediaDraft = {
  media: PickedMedia;
  backdrop: string;
  music: MediaMusic | null;
  /** 0 = unlimited, 1 = view once, 2 = view twice. */
  viewLimit: number;
  caption: string;
};

export type ChatSummary = {
  id: string;
  user: User;
  lastMessage: {
    id: string;
    text: string;
    senderId: string;
    createdAt: number;
    kind?: 'text' | 'voice' | 'image' | 'video' | 'sticker' | 'call';
    /** The preview points at a tombstone. */
    deleted?: boolean;
    /** 0 / 1 / 2 — drives "view once" copy in the preview. */
    viewLimit?: number;
    /** Peer's read receipt — only meaningful when this user sent the message. */
    readAt?: number | null;
  } | null;
  unread: number;
};

/** A private group chat that only a QR invite can open the door to. */
export type CoromSummary = {
  id: string;
  name: string;
  /** Public avatar URL inside the `avatars` bucket, if one was set. */
  avatarUrl: string | null;
  /** True only for the member who created the corom. */
  isCreator: boolean;
  memberCount: number;
  lastMessage: ChatSummary['lastMessage'];
  unread: number;
};

export type ChatInfo = {
  id: string;
  type: 'direct' | 'corom';
  name: string | null;
  createdBy: string | null;
  /** Corom photo; null for direct chats and coroms without one. */
  avatarUrl: string | null;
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

const messageKind = (kind: string): Message['kind'] =>
  kind === 'voice' || kind === 'image' || kind === 'video' || kind === 'sticker' || kind === 'call'
    ? kind
    : 'text';

/** Best-effort file extension for a picked asset. */
const extensionFor = (mime: string, fileName: string, fallback: string): string => {
  const fromName = fileName.includes('.') ? fileName.split('.').pop()!.toLowerCase() : '';
  if (/^[a-z0-9]{1,5}$/.test(fromName)) return fromName;
  const fromMime = mime.split('/')[1]?.split(';')[0]?.toLowerCase() ?? '';
  if (/^[a-z0-9]{1,5}$/.test(fromMime)) return fromMime === 'jpeg' ? 'jpg' : fromMime;
  return fallback;
};

/** One page of the cross-chat delta feed, with the cursor that follows it. */
export type LocalDeltaPage = {
  rows: Array<{ message: Message; updatedAt: number }>;
  /** The row to resume after, or null when the page was empty. */
  cursor: { updatedAt: string; id: string } | null;
  hasMore: boolean;
};

const mapMessage = (m: any): Message => ({
  id: m.id,
  chatId: m.chat_id,
  senderId: m.sender_id,
  text: m.text,
  createdAt: new Date(m.created_at).getTime(),
  deliveredAt: m.delivered_at ? new Date(m.delivered_at).getTime() : null,
  readAt: m.read_at ? new Date(m.read_at).getTime() : null,
  kind: messageKind(m.kind),
  stickerId: m.sticker_id ?? null,
  stickerUrl: m.sticker_url ?? null,
  stickerKind: m.sticker_kind === 'animated' ? 'animated' : m.sticker_kind ? 'static' : null,
  stickerDurationMs: m.sticker_duration_ms ?? null,
  stickerAudioUrl: m.sticker_audio_url ?? null,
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
  reactions:
    m.reactions && typeof m.reactions === 'object'
      ? (m.reactions as Record<string, string>)
      : null,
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

const mediaUrlCache = new Map<string, { url: string; expiresAt: number }>();

/** Signed URL for a private `media` object (photo, video poster, music). */
export async function signedMediaUrl(path?: string | null): Promise<string | null> {
  if (!path) return null;
  const hit = mediaUrlCache.get(path);
  if (hit && hit.expiresAt > Date.now()) return hit.url;

  // A single transient failure used to leave a bubble stuck on an empty frame
  // forever (there is no re-render on its own). Retry briefly before giving up.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const { data } = await supabase.storage.from('media').createSignedUrl(path, 3600);
      if (data?.signedUrl) {
        // Refresh a few minutes early so a bubble never renders a dead link.
        mediaUrlCache.set(path, { url: data.signedUrl, expiresAt: Date.now() + 3500 * 1000 });
        return data.signedUrl;
      }
    } catch {
      // Fall through to the backoff below.
    }
    if (attempt < 2) await new Promise<void>(resolve => setTimeout(resolve, 300 * (attempt + 1)));
  }
  return null;
}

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

/**
 * Every message this user deleted for themselves, across all chats.
 *
 * The delta feed crosses rooms, so it cannot ask per chat; one list is filtered
 * client-side instead. The cap keeps a pathological account from turning this
 * into a megabyte request — past it, the per-chat loaders still hide correctly.
 */
const HIDDEN_LIMIT = 5_000;
const hiddenMessageIdsForUser = async (userId: string): Promise<string[]> => {
  const { data } = await supabase
    .from('message_deletions')
    .select('message_id')
    .eq('user_id', userId)
    .limit(HIDDEN_LIMIT);
  return (data ?? []).map(row => row.message_id as string);
};

const idFilter = (ids: string[]) => `(${ids.join(',')})`;

/**
 * A timestamp that survives a round trip through a query string.
 *
 * Postgres sends `…+00:00`, and a `+` in the value is read as a space by the
 * parser, which silently turns the cursor into an invalid timestamp. Replacing
 * the offset with `Z` keeps the microseconds Postgres sent — rounding them away
 * with toISOString() would put the cursor behind rows we already hold and make
 * the same page come back until the page cap stops the sync.
 */
/** Epoch milliseconds from a Postgres timestamp, never NaN. */
const timestampMs = (value: string | number | null): number => {
  const ms = new Date(String(value ?? '')).getTime();
  return Number.isFinite(ms) ? ms : Date.now();
};

const cursorStamp = (value: string | number | null): string => {
  const text = String(value ?? '');
  if (text.endsWith('+00:00')) return `${text.slice(0, -6)}Z`;
  if (text.includes('+')) return new Date(text).toISOString();
  return text;
};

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

  /**
   * Dev-only email/password sign-in. Supabase treats it exactly like the Google
   * session (onAuthStateChange fires), so the rest of the app cannot tell the
   * difference — it exists so a build can be driven without the OAuth browser.
   */
  signInWithPassword: async (email: string, password: string) => {
    const { data, error } = await supabase.auth.signInWithPassword({
      email: email.trim(),
      password,
    });
    if (error) throw new ApiError(error.message, 400);
    return { userId: data.user?.id ?? null };
  },

  /** Dev-only: creates the test account, if the project allows sign-ups. */
  signUpWithPassword: async (email: string, password: string, name?: string) => {
    const { data, error } = await supabase.auth.signUp({
      email: email.trim(),
      password,
      options: { data: name ? { full_name: name } : undefined },
    });
    if (error) throw new ApiError(error.message, 400);
    return { needsConfirmation: !data.session };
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

  updateMe: async (patch: { name?: string; about?: string; photoUrl?: string | null }) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const updateData: any = {};
    if (patch.name !== undefined) updateData.name = patch.name;
    if (patch.about !== undefined) updateData.about = patch.about;
    // `null` is a deliberate clear ("remove photo") — keep `undefined` out.
    if (patch.photoUrl !== undefined) updateData.photo_url = patch.photoUrl;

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

    const fileExt = extensionFor(type, fileName, 'jpg');
    const filePath = `${user.id}/${Date.now()}.${fileExt}`;

    if (supportsMedia) {
      // Android: stream through the native module, the same proven path as
      // chat media. The JS `fetch().blob()` route does not work on every
      // Hermes build ("undefined is not a function" during upload).
      try {
        await uploadFile(storageObjectUrl('avatars', filePath), uri, type);
      } catch (e) {
        throw new ApiError(e instanceof Error ? e.message : 'Upload failed', 400);
      }
    } else {
      // iOS / no native module: upload via supabase-js.
      const response = await fetch(uri);
      const blob = await response.blob();
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, blob, { contentType: type, upsert: true });
      if (uploadError) throw new ApiError(uploadError.message, 400);
    }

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

  /**
   * Uploads a Corom photo to the public `avatars` bucket and returns its URL.
   * The RPC `set_corom_avatar` is what actually points the chat at it, so an
   * upload alone never changes the corom.
   */
  uploadCoromPhoto: async (
    chatId: string,
    uri: string,
    fileName = 'corom.jpg',
    type = 'image/jpeg'
  ) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const fileExt = extensionFor(type, fileName, 'jpg');
    const filePath = `${user.id}/corom-${chatId}-${Date.now()}.${fileExt}`;

    if (supportsMedia) {
      // Same native streaming path as profile photos: the JS blob route is not
      // available on every Hermes build ("undefined is not a function").
      try {
        await uploadFile(storageObjectUrl('avatars', filePath), uri, type);
      } catch (e) {
        throw new ApiError(e instanceof Error ? e.message : 'Upload failed', 400);
      }
    } else {
      const response = await fetch(uri);
      const blob = await response.blob();
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, blob, { contentType: type, upsert: true });
      if (uploadError) throw new ApiError(uploadError.message, 400);
    }

    const {
      data: { publicUrl },
    } = supabase.storage.from('avatars').getPublicUrl(filePath);
    return { url: publicUrl };
  },

  /**
   * A chat wallpaper picked in Liv AI. It goes to the public `avatars` bucket
   * (the same proven path as profile photos) so the URL survives a restart and
   * `liv-ai-photo` can fetch it to tune the wash.
   */
  uploadBackground: async (
    uri: string,
    fileName = 'background.jpg',
    type = 'image/jpeg'
  ) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const fileExt = extensionFor(type, fileName, 'jpg');
    const filePath = `${user.id}/background-${Date.now()}.${fileExt}`;

    if (supportsMedia) {
      try {
        await uploadFile(storageObjectUrl('avatars', filePath), uri, type);
      } catch (e) {
        throw new ApiError(e instanceof Error ? e.message : 'Upload failed', 400);
      }
    } else {
      const response = await fetch(uri);
      const blob = await response.blob();
      const { error: uploadError } = await supabase.storage
        .from('avatars')
        .upload(filePath, blob, { contentType: type, upsert: true });
      if (uploadError) throw new ApiError(uploadError.message, 400);
    }

    const {
      data: { publicUrl },
    } = supabase.storage.from('avatars').getPublicUrl(filePath);
    return { url: publicUrl };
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

    // Coroms live in `chats` too, but they have no single "peer" and are shown
    // in their own list. Without this filter they would render as bogus direct
    // chats (often under whichever member happened to be fetched first).
    const { data: chatsData, error: chatsError } = await supabase
      .from('chats')
      .select('*')
      .in('id', chatIds)
      .eq('type', 'direct')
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
              kind: messageKind(lastMsg.kind),
              viewLimit: lastMsg.view_limit ?? 0,
              deleted: !!lastMsg.deleted_at,
              // Already selected above; no extra fetch.
              readAt: lastMsg.read_at ? new Date(lastMsg.read_at).getTime() : null,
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

  /** Lightweight metadata used by the room header (works for direct + corom). */
  chatInfo: async (chatId: string): Promise<ChatInfo | null> => {
    const { data, error } = await supabase
      .from('chats')
      .select('id, type, name, created_by, avatar_url')
      .eq('id', chatId)
      .maybeSingle();
    if (error) throw new ApiError(error.message, 400);
    if (!data) return null;
    return {
      id: data.id as string,
      type: data.type === 'corom' ? 'corom' : 'direct',
      name: (data.name as string | null) ?? null,
      createdBy: (data.created_by as string | null) ?? null,
      avatarUrl: (data.avatar_url as string | null) ?? null,
    };
  },

  /**
   * Every corom this user belongs to. Unlike direct chats a corom has a name,
   * a member count and (for the creator) invite controls.
   */
  coroms: async (): Promise<{ coroms: CoromSummary[] }> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { data: memberships, error } = await supabase
      .from('chat_members')
      .select('chat_id')
      .eq('user_id', user.id);
    if (error) throw new ApiError(error.message, 400);
    if (!memberships || memberships.length === 0) return { coroms: [] };

    const chatIds = memberships.map(m => m.chat_id);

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
      .eq('type', 'corom')
      .order('created_at', { ascending: false });
    if (chatsError) throw new ApiError(chatsError.message, 400);

    const result: CoromSummary[] = [];

    for (const chat of chatsData || []) {
      const { count: memberCount } = await supabase
        .from('chat_members')
        .select('*', { count: 'exact', head: true })
        .eq('chat_id', chat.id);

      const hidden = hiddenByChat.get(chat.id) ?? [];
      let lastQuery = supabase
        .from('messages')
        .select('*')
        .eq('chat_id', chat.id)
        .order('created_at', { ascending: false })
        .limit(1);
      if (hidden.length) lastQuery = lastQuery.not('id', 'in', idFilter(hidden));
      const { data: lastMsg } = await lastQuery.maybeSingle();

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
        name: (chat.name as string | null)?.trim() || 'Corom',
        avatarUrl: (chat.avatar_url as string | null) ?? null,
        isCreator: chat.created_by === user.id,
        memberCount: memberCount || 0,
        lastMessage: lastMsg
          ? {
              id: lastMsg.id,
              text: lastMsg.text,
              senderId: lastMsg.sender_id,
              createdAt: new Date(lastMsg.created_at).getTime(),
              kind: messageKind(lastMsg.kind),
              viewLimit: lastMsg.view_limit ?? 0,
              deleted: !!lastMsg.deleted_at,
              // Already selected above; no extra fetch.
              readAt: lastMsg.read_at ? new Date(lastMsg.read_at).getTime() : null,
            }
          : null,
        unread: count || 0,
      });
    }

    result.sort((a, b) => {
      const at = a.lastMessage?.createdAt || 0;
      const bt = b.lastMessage?.createdAt || 0;
      return bt - at;
    });

    return { coroms: result };
  },

  createCorom: async (name: string): Promise<{ id: string; name: string }> => {
    const clean = name.trim() || 'Corom';
    const { data, error } = await supabase.rpc('create_corom', { p_name: clean });
    if (error) throw new ApiError(error.message, 400);
    if (!data) throw new ApiError('Could not create the corom', 500);
    return { id: data as string, name: clean };
  },

  /** Creator-only: mints a fresh single-use token for one person's QR. */
  createCoromInvite: async (chatId: string): Promise<string> => {
    const { data, error } = await supabase.rpc('create_corom_invite', { p_chat_id: chatId });
    if (error) throw new ApiError(error.message, 400);
    if (!data) throw new ApiError('Could not create an invite', 500);
    return data as string;
  },

  /**
   * Creator-only (enforced by the RPC): points the corom at an uploaded photo.
   * The database rejects any URL outside the `avatars` bucket, so a corom can
   * never be redirected at a remote image.
   */
  setCoromAvatar: async (
    chatId: string,
    url: string | null
  ): Promise<{ avatarUrl: string | null }> => {
    const { error } = await supabase.rpc('set_corom_avatar', {
      p_chat_id: chatId,
      p_url: url,
    });
    if (error) throw new ApiError(error.message, 400);
    return { avatarUrl: url };
  },

  /** Redeems a scanned QR token. The token is burned on success. */
  joinCorom: async (token: string): Promise<{ chatId: string; name: string }> => {
    const { data, error } = await supabase.rpc('join_corom', { p_token: token });
    if (error) throw new ApiError(error.message, 400);
    if (!data) throw new ApiError('Could not join this corom', 500);
    const chatId = data as string;

    const { data: chat } = await supabase
      .from('chats')
      .select('name')
      .eq('id', chatId)
      .maybeSingle();

    return {
      chatId,
      name: ((chat?.name as string | null) ?? '').trim() || 'Corom',
    };
  },

  coromMembers: async (chatId: string): Promise<{ members: User[] }> => {
    const { data: rows, error } = await supabase
      .from('chat_members')
      .select('user_id')
      .eq('chat_id', chatId);
    if (error) throw new ApiError(error.message, 400);

    const ids = (rows ?? []).map(row => row.user_id as string);
    if (ids.length === 0) return { members: [] };

    const { data: users, error: usersError } = await supabase
      .from('users')
      .select('*')
      .in('id', ids);
    if (usersError) throw new ApiError(usersError.message, 400);

    const order = new Map(ids.map((id, index) => [id, index]));
    const members = (users ?? []).map(mapUser);
    members.sort((a, b) => (order.get(a.id) ?? 0) - (order.get(b.id) ?? 0));
    return { members };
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
      .limit(MESSAGE_PAGE_SIZE);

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
    return { messages, hasMore: (data?.length ?? 0) >= MESSAGE_PAGE_SIZE };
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
   * Sends a row whose id was generated on the device (see `ids.ts`). Retrying
   * is idempotent: a duplicate primary key means an earlier attempt already
   * stored the row and only its response was lost, so that is reported as
   * `null` rather than as a failure.
   */
  sendMessageWithId: async (
    chatId: string,
    text: string,
    id: string,
    replyTo?: string | null
  ): Promise<Message | null> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const { data, error } = await supabase
      .from('messages')
      .insert({
        id,
        chat_id: chatId,
        sender_id: user.id,
        text: text.trim(),
        reply_to: replyTo ?? null,
      })
      .select()
      .single();

    if (error) {
      // 23505 = unique_violation: this exact message is already on the server.
      if ((error as any).code === '23505') return null;
      throw new ApiError(error.message, 400);
    }
    return mapMessage(data);
  },

  /**
   * Sends a user-created sticker. The rendered URL is copied onto the message
   * so the bubble keeps working even if the pack is later deleted or unshared.
   */
  sendStickerMessage: async (
    chatId: string,
    sticker: {
      id: string;
      webpUrl: string;
      kind: 'static' | 'animated';
      durationMs: number | null;
      audioPath?: string | null;
      webpPath?: string | null;
    },
    replyTo?: string | null
  ): Promise<Message> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);
    if (!chatId) throw new ApiError('No chat to send to', 400);
    // Packs restored from the offline cache were written by older builds that
    // may not carry `webpUrl`; the path is enough to rebuild it. Sending a
    // sticker with no file is worse than refusing: it lands as an empty bubble.
    const stickerUrl =
      sticker.webpUrl ||
      (sticker.webpPath
        ? `${SUPABASE_URL}/storage/v1/object/public/stickers/${sticker.webpPath
            .split('/')
            .map(encodeURIComponent)
            .join('/')}`
        : '');
    if (!stickerUrl) throw new ApiError('This sticker has no image file yet', 400);

    const { data, error } = await supabase
      .from('messages')
      .insert({
        id: newId(),
        chat_id: chatId,
        sender_id: user.id,
        text: '',
        kind: 'sticker',
        sticker_id: sticker.id,
        sticker_url: stickerUrl,
        sticker_kind: sticker.kind,
        sticker_duration_ms: sticker.durationMs,
        sticker_audio_url: sticker.audioPath ?? null,
        reply_to: replyTo ?? null,
      })
      .select()
      .single();

    if (error) throw new ApiError(error.message, 400);
    return mapMessage(data);
  },

  /**
   * Leaves a call entry in the conversation. The row is an ordinary message
   * with `kind = 'call'` whose text is the small call-log document, so the
   * bubble can render a duration and offer a call-back without new columns.
   */
  sendCallLog: async (chatId: string, log: CallLog) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);
    if (!chatId) throw new ApiError('No chat for this call', 400);

    const { data, error } = await supabase
      .from('messages')
      .insert({
        id: newId(),
        chat_id: chatId,
        sender_id: user.id,
        text: encodeCallLog(log),
        kind: 'call',
      })
      .select()
      .single();

    if (error) throw new ApiError(error.message, 400);
    return mapMessage(data);
  },

  /**
   * Everything after `after` in send order, used when a room reconnects after
   * realtime was away. Same RLS and hidden-for-me filter as `messages`.
   */
  messagesSince: async (chatId: string, after: number) => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    const hidden = user ? await hiddenMessageIds(chatId, user.id) : [];

    let query = supabase
      .from('messages')
      .select('*')
      .eq('chat_id', chatId)
      .order('created_at', { ascending: true })
      .gt('created_at', new Date(after).toISOString())
      .limit(MESSAGE_PAGE_SIZE + 1);

    if (hidden.length) {
      query = query.not('id', 'in', idFilter(hidden));
    }

    const { data, error } = await query;
    if (error) throw new ApiError(error.message, 400);

    const hiddenSet = new Set(hidden);
    const messages = (data || [])
      .filter(row => !hiddenSet.has(row.id))
      .map(mapMessage);

    return {
      messages: messages.slice(0, MESSAGE_PAGE_SIZE),
      hasMore: messages.length > MESSAGE_PAGE_SIZE,
    };
  },

  /**
   * Cross-chat delta feed for the on-device cache: every row whose `updated_at`
   * is past the cursor, oldest first.
   *
   * `id` is the tiebreaker, not decoration — receipts and bulk updates can give
   * many rows the same timestamp, and a timestamp-only cursor would either skip
   * the rest of that second or loop on it forever. The cursor always moves to
   * the last row *returned*, including rows filtered out as "deleted for me",
   * so a page can never stop making progress.
   *
   * Throws when the `updated_at` migration has not been applied yet; callers
   * treat that as "delta sync unavailable" rather than an error to show.
   */
  messagesUpdatedSince: async (
    cursor: { updatedAt: string; id: string } | null,
    limit: number
  ): Promise<LocalDeltaPage> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();

    let query = supabase
      .from('messages')
      .select('*')
      .order('updated_at', { ascending: true })
      .order('id', { ascending: true })
      .limit(limit + 1);

    if (cursor) {
      // toISOString() ends in Z: a `+` offset inside the filter value would be
      // read as a space by the query string parser.
      query = query.or(
        `updated_at.gt.${cursor.updatedAt},and(updated_at.eq.${cursor.updatedAt},id.gt.${cursor.id})`
      );
    }

    const { data, error } = await query;
    if (error) throw new ApiError(error.message, 400);

    const raw = data ?? [];
    const hiddenSet = new Set(user ? await hiddenMessageIdsForUser(user.id) : []);
    const page = raw.slice(0, limit);

    const rows = page
      .filter(row => !hiddenSet.has(row.id))
      .map(row => ({
        message: mapMessage(row),
        // Milliseconds, the unit the local row stores. A row without a stamp
        // can only be a pre-migration one, so its creation time is the honest
        // fallback. A malformed stamp must not become NaN: that binds as NULL
        // into a NOT NULL column and would fail the whole page's transaction,
        // every sync, forever.
        updatedAt: timestampMs(row.updated_at ?? row.created_at),
      }));

    const last = page[page.length - 1];
    return {
      rows,
      cursor: last
        ? { updatedAt: cursorStamp(last.updated_at ?? last.created_at), id: last.id }
        : null,
      hasMore: raw.length > limit,
    };
  },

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

  /**
   * A karaoke drop: the vocal take goes to the private `voice` bucket, the
   * backing reference goes into `music_*`, and the timing/lyrics block rides
   * in `text` (see `karaoke.ts`) so the row stays self-describing. Imported
   * backing files live in the private `media` bucket like any other music.
   */
  sendKaraokeMessage: async (
    chatId: string,
    take: { path: string; durationMs: number; waveform?: number[] },
    backing: KaraokeBacking,
    meta: KaraokeMeta
  ): Promise<Message> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const stamp = Date.now();
    const bytes = decodeBase64(await readFileBase64(take.path));
    const vocalPath = `${chatId}/${user.id}-${stamp}-karaoke.m4a`;

    const { error: uploadError } = await supabase.storage
      .from('voice')
      .upload(vocalPath, bytes, { contentType: 'audio/mp4', upsert: false });
    if (uploadError) throw new ApiError(uploadError.message, 400);

    const uploaded: string[] = [];
    let musicPath: string | null = null;
    let musicUrl: string | null = null;
    let musicTitle = backing.title.slice(0, 120);
    let musicArtist: string | null = null;
    let musicArt: string | null = null;

    try {
      if (backing.source === 'catalog') {
        musicUrl = backing.url;
        musicArtist = backing.artist.slice(0, 120);
        musicArt = backing.artUrl;
      } else if (backing.source === 'youtube') {
        musicUrl = `https://www.youtube.com/watch?v=${backing.videoId}`;
        musicArtist = backing.artist.slice(0, 120);
        musicArt = backing.artUrl;
      } else {
        const mime = backing.mime || 'audio/mpeg';
        const ext = extensionFor(mime, backing.title, 'm4a');
        musicPath = `${chatId}/${user.id}-${stamp}-karaoke-backing.${ext}`;
        if (supportsMedia) {
          await uploadFile(storageObjectUrl('media', musicPath), backing.path, mime);
        } else {
          const response = await fetch(backing.path);
          const blob = await response.blob();
          const { error: backingError } = await supabase.storage
            .from('media')
            .upload(musicPath, blob, { contentType: mime, upsert: false });
          if (backingError) throw new ApiError(backingError.message, 400);
        }
        uploaded.push(musicPath);
      }

      const { data, error } = await supabase
        .from('messages')
        .insert({
          chat_id: chatId,
          sender_id: user.id,
          text: encodeKaraokeText(meta),
          kind: 'voice',
          audio_path: vocalPath,
          audio_duration_ms: Math.max(0, Math.round(take.durationMs)),
          audio_waveform:
            take.waveform && take.waveform.length
              ? take.waveform.map(v => Math.round(v))
              : null,
          music_path: musicPath,
          music_url: musicUrl,
          music_title: musicTitle || null,
          music_artist: musicArtist,
          music_art: musicArt,
        })
        .select()
        .single();

      if (error) throw new ApiError(error.message, 400);
      return mapMessage(data);
    } catch (e) {
      // Do not leave orphaned files paying rent in the buckets.
      await supabase.storage.from('voice').remove([vocalPath]);
      if (uploaded.length) await supabase.storage.from('media').remove(uploaded);
      throw e;
    }
  },

  /**
   * Uploads the photo/video (plus poster and music) and inserts the message.
   *
   * Two things keep a large drop from feeling broken:
   *  - Photos are downscaled by the picker before they ever reach this method.
   *  - A video poster is tiny, so it is uploaded first and the message is
   *    inserted immediately. The full clip then streams in the background and
   *    patches the same row — the composer closes, and the other phone sees a
   *    real image, in about a second instead of after a minute-long upload.
   */
  sendMedia: async (
    chatId: string,
    draft: MediaDraft,
    onProgress?: (fraction: number) => void,
    onInserted?: (message: Message) => void
  ): Promise<Message> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const stamp = Date.now();
    const base = `${chatId}/${user.id}-${stamp}`;
    const mediaPath = `${base}.${extensionFor(
      draft.media.mime,
      draft.media.fileName,
      draft.media.kind === 'video' ? 'mp4' : 'jpg'
    )}`;
    let thumbPath = draft.media.thumbUri ? `${base}-thumb.jpg` : null;
    const fileMusic = draft.music?.source === 'file' ? draft.music : null;
    const musicPath = fileMusic
      ? `${base}-music.${extensionFor(fileMusic.mime, fileMusic.title, 'm4a')}`
      : null;

    const mediaUrl = storageObjectUrl('media', mediaPath);
    let thumbUrl = thumbPath ? storageObjectUrl('media', thumbPath) : null;
    const musicUrl = musicPath ? storageObjectUrl('media', musicPath) : null;

    // One aggregate bar across whichever files actually upload. It never
    // moves backwards, even when a retry restarts a file at 0%.
    let mainFraction = 0;
    let thumbFraction = thumbPath ? 0 : 1;
    let musicFraction = musicPath ? 0 : 1;
    let furthest = 0;
    const weights = {
      main: 0.84,
      thumb: thumbPath ? 0.06 : 0,
      music: musicPath ? 0.1 : 0,
    };
    const totalWeight = weights.main + weights.thumb + weights.music || 1;
    const report = () => {
      const fraction =
        (mainFraction * weights.main +
          thumbFraction * weights.thumb +
          musicFraction * weights.music) /
        totalWeight;
      furthest = Math.max(furthest, Math.min(0.99, fraction));
      onProgress?.(furthest);
    };

    const watchers = [
      onUploadProgress((id, sent, total) => {
        if (id === mediaUrl && total > 0) {
          mainFraction = Math.min(1, sent / total);
          report();
        }
      }),
      onUploadProgress((id, sent, total) => {
        if (thumbUrl && id === thumbUrl && total > 0) {
          thumbFraction = Math.min(1, sent / total);
          report();
        }
      }),
      onUploadProgress((id, sent, total) => {
        if (musicUrl && id === musicUrl && total > 0) {
          musicFraction = Math.min(1, sent / total);
          report();
        }
      }),
    ];

    const rowFields = () => ({
      chat_id: chatId,
      sender_id: user.id,
      text: draft.caption.trim().slice(0, 1000),
      kind: draft.media.kind,
      media_kind: draft.media.kind,
      media_width: draft.media.width || null,
      media_height: draft.media.height || null,
      media_duration_ms: draft.media.durationMs || null,
      media_thumb_path: thumbPath,
      media_backdrop: draft.backdrop || null,
      music_title: draft.music ? draft.music.title.slice(0, 120) : null,
      music_url: draft.music?.source === 'catalog' ? draft.music.url : null,
      music_artist: draft.music?.source === 'catalog' ? draft.music.artist.slice(0, 120) : null,
      music_art: draft.music?.source === 'catalog' ? draft.music.artUrl : null,
      view_limit: Math.max(0, Math.min(2, draft.viewLimit)),
    });

    const insertRow = async (paths: {
      media_path: string | null;
      music_path: string | null;
    }): Promise<Message> => {
      const { data, error } = await supabase
        .from('messages')
        .insert({ ...rowFields(), ...paths })
        .select()
        .single();
      if (error) throw new ApiError(error.message, 400);
      return mapMessage(data);
    };

    const patchRow = async (
      id: string,
      patch: { media_path?: string; music_path?: string }
    ): Promise<Message> => {
      const { data, error } = await supabase
        .from('messages')
        .update(patch)
        .eq('id', id)
        .select()
        .single();
      if (error) throw new ApiError(error.message, 400);
      return mapMessage(data);
    };

    /** Streams one file, retrying flaky mobile connections before giving up. */
    const upload = async (url: string, uri: string, mime: string) => {
      let lastError: any;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          await uploadFile(url, uri, mime);
          return;
        } catch (e) {
          lastError = e;
          if (attempt < 3) await new Promise<void>(resolve => setTimeout(resolve, 500 * attempt));
        }
      }
      throw lastError;
    };

    const uploaded: string[] = [];
    let early: Message | null = null;

    try {
      onProgress?.(0);

      // Poster first for videos: it is the only thing the bubble renders.
      let hasPoster = false;
      if (draft.media.kind === 'video' && thumbUrl && draft.media.thumbUri) {
        const posterPath = thumbPath!;
        const posterUrl = thumbUrl;
        try {
          await upload(posterUrl, draft.media.thumbUri, 'image/jpeg');
          uploaded.push(posterPath);
          thumbFraction = 1;
          report();
          hasPoster = true;
        } catch {
          // A missing poster must not fail the whole video.
          thumbPath = null;
          thumbUrl = null;
          thumbFraction = 1;
          report();
        }

        if (hasPoster) {
          early = await insertRow({ media_path: null, music_path: null });
          onInserted?.(early);
        }
      }

      // The visual itself: photos (already downscaled) and videos that have no
      // poster yet. A poster-backed video skips this and uploads below.
      if (draft.media.kind === 'image' || !hasPoster) {
        await upload(mediaUrl, draft.media.uri, draft.media.mime);
        uploaded.push(mediaPath);
        mainFraction = 1;
        report();
      }

      // The photo is safe in Storage — hand it to the room now and finish a
      // picked song in the background.
      if (draft.media.kind === 'image' && fileMusic && musicPath && musicUrl) {
        early = await insertRow({ media_path: mediaPath, music_path: null });
        onInserted?.(early);

        await upload(musicUrl, fileMusic.path, fileMusic.mime);
        uploaded.push(musicPath);
        musicFraction = 1;
        report();

        const updated = await patchRow(early.id, { music_path: musicPath });
        onProgress?.(1);
        return updated;
      }

      // Poster-backed video: stream the clip and the song together, then make
      // the full-quality file available on the message that is already live.
      if (draft.media.kind === 'video' && hasPoster) {
        const jobs: Promise<void>[] = [upload(mediaUrl, draft.media.uri, draft.media.mime)];
        if (fileMusic && musicPath && musicUrl) {
          jobs.push(upload(musicUrl, fileMusic.path, fileMusic.mime));
        }
        await Promise.all(jobs);

        uploaded.push(mediaPath);
        if (musicPath) uploaded.push(musicPath);
        mainFraction = 1;
        if (musicPath) musicFraction = 1;
        report();

        const updated = await patchRow(early!.id, {
          media_path: mediaPath,
          ...(musicPath ? { music_path: musicPath } : {}),
        });
        onProgress?.(1);
        return updated;
      }

      // Photo without a picked song, or video with no usable poster.
      if (fileMusic && musicPath && musicUrl) {
        await upload(musicUrl, fileMusic.path, fileMusic.mime);
        uploaded.push(musicPath);
        musicFraction = 1;
        report();
      }
      const inserted = await insertRow({ media_path: mediaPath, music_path: musicPath });
      onProgress?.(1);
      return inserted;
    } catch (e) {
      // Once a preview row exists it is a real message: never delete the files
      // it points at. Anything unreferenced is safe to clean up.
      if (early) {
        const keep = new Set(
          ([early.mediaPath, early.musicPath, thumbPath].filter(Boolean) as string[])
        );
        const orphans = uploaded.filter(path => !keep.has(path));
        if (orphans.length) {
          supabase.storage.from('media').remove(orphans).catch(() => undefined);
        }
      } else if (uploaded.length) {
        supabase.storage.from('media').remove(uploaded).catch(() => undefined);
      }
      throw e;
    } finally {
      watchers.forEach(off => off());
    }
  },

  /**
   * Spends one view of a limited photo/video. Uses the previous count as an
   * optimistic lock so a double-tap can't burn two views. The files are
   * unlinked when the last view is gone.
   */
  consumeMediaView: async (message: Message): Promise<Message | null> => {
    if (!message.viewLimit) return null;
    const next = message.viewCount + 1;
    const consumed = next >= message.viewLimit;

    const { data, error } = await supabase
      .from('messages')
      .update({
        view_count: next,
        ...(consumed ? { consumed_at: new Date().toISOString() } : {}),
      })
      .eq('id', message.id)
      .eq('view_count', message.viewCount)
      .select()
      .maybeSingle();
    if (error) throw new ApiError(error.message, 400);
    if (!data) return null;

    if (consumed) {
      const paths = [data.media_path, data.media_thumb_path, data.music_path].filter(
        Boolean
      ) as string[];
      if (paths.length) {
        supabase
          .storage.from('media')
          .remove(paths)
          .catch(() => undefined);
      }
    }
    return mapMessage(data);
  },

  /** Hide one message from this account only (every device, after reload). */
  deleteMessageForMe: async (chatId: string, messageId: string) => {    const {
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
  deleteMessageForEveryone: async (message: Message): Promise<Message | null> => {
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
      .select();
    if (error) throw new ApiError(error.message, 400);

    // No row back means the message is already gone server-side (deleted on
    // another device, or a copy that no longer exists). That is not an error:
    // asking single() for it makes PostgREST answer "cannot coerce the result
    // to a single JSON object", which reached the user as "Could not delete".
    const tombstone = data && data.length > 0 ? data[0] : null;
    if (!tombstone) return null;

    if (message.audioPath) {
      // Best effort — the row is already a tombstone, so a failed unlink only
      // leaves a file nobody points at any more.
      supabase
        .storage.from('voice')
        .remove([message.audioPath])
        .catch(() => undefined);
    }
    return mapMessage(tombstone);
  },

  /**
   * Toggle one emoji reaction on a message.
   *
   * Reactions cannot be written with a plain UPDATE: under RLS a message is
   * only writable by its sender, while everyone in the chat must be able to
   * react to everyone's messages. The database function re-checks membership
   * and returns the resulting map, which is what both phones then render.
   */
  toggleReaction: async (
    messageId: string,
    emoji: string
  ): Promise<Record<string, string>> => {
    const { data, error } = await supabase.rpc('toggle_message_reaction', {
      p_message_id: messageId,
      p_emoji: emoji,
    });
    if (error) throw new ApiError(error.message, 400);
    return (data ?? {}) as Record<string, string>;
  },

  /**
   * Rewrites the text of one of our own messages. `edited_at` is what lets the
   * bubble say "Edited", and the UPDATE reaches the other side over realtime.
   * Returns null when the row is gone or no longer ours to change.
   */
  editMessage: async (messageId: string, text: string): Promise<Message | null> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const body = text.trim();
    if (!body) throw new ApiError('A message cannot be empty', 400);

    const { data, error } = await supabase
      .from('messages')
      .update({ text: body, edited_at: new Date().toISOString() })
      .eq('id', messageId)
      .eq('sender_id', user.id)
      .eq('kind', 'text')
      .is('deleted_at', null)
      .select();
    if (error) throw new ApiError(error.message, 400);

    const row = data && data.length > 0 ? data[0] : null;
    if (!row) return null;
    return mapMessage(row);
  },

  /**
   * Forward a message into one or more chats, WhatsApp style: the copy is a
   * new row owned by us and marked `forwarded`.
   *
   * Files are copied inside their bucket into the target chat's folder. Reusing
   * the source path would leave voice notes and media unreadable for everyone
   * in the target chat who is not part of the original conversation.
   */
  forwardMessage: async (
    message: Message,
    targetChatIds: string[]
  ): Promise<{ chatId: string; message: Message }[]> => {
    const {
      data: { user },
    } = await supabase.auth.getUser();
    if (!user) throw new ApiError('Not authenticated', 401);

    const forwarded: { chatId: string; message: Message }[] = [];
    for (const chatId of targetChatIds) {
      if (chatId === message.chatId) continue;
      const stamp = Date.now();

      const copyFile = async (
        bucket: 'voice' | 'media',
        path: string | null
      ): Promise<string | null> => {
        if (!path) return null;
        const ext = path.includes('.') ? path.split('.').pop()!.toLowerCase() : 'bin';
        const destination = `${chatId}/fwd-${user.id}-${stamp}-${Math.random()
          .toString(36)
          .slice(2, 8)}.${ext}`;
        const { error } = await supabase.storage.from(bucket).copy(path, destination);
        if (error) throw new ApiError(error.message, 400);
        return destination;
      };

      const audioPath = await copyFile('voice', message.audioPath);
      const mediaPath = await copyFile('media', message.mediaPath);
      const thumbPath = await copyFile('media', message.mediaThumbPath);
      const musicPath = await copyFile('media', message.musicPath);

      const { data, error } = await supabase
        .from('messages')
        .insert({
          id: newId(),
          chat_id: chatId,
          sender_id: user.id,
          text: message.text,
          kind: message.kind,
          forwarded: true,
          audio_path: audioPath,
          audio_duration_ms: message.audioDurationMs,
          audio_waveform: message.waveform,
          media_path: mediaPath,
          media_kind: message.mediaKind,
          media_thumb_path: thumbPath,
          media_width: message.mediaWidth,
          media_height: message.mediaHeight,
          media_duration_ms: message.mediaDurationMs,
          media_backdrop: message.backdrop,
          music_path: musicPath,
          music_url: message.musicUrl,
          music_title: message.musicTitle,
          music_artist: message.musicArtist,
          music_art: message.musicArt,
          // A forwarded view-once has to stay openable for the new recipients,
          // so the copy arrives as an ordinary message.
          view_limit: 0,
          view_count: 0,
        })
        .select()
        .single();
      if (error) throw new ApiError(error.message, 400);
      forwarded.push({ chatId, message: mapMessage(data) });
    }
    return forwarded;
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
