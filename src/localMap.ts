import type { ChatSummary, Message, User } from './api';
import type { LocalChat, LocalMessage, LocalStatus, NewLocalMessage } from './localDb';

/**
 * Translation between the app's `Message` shape and a database row.
 *
 * The table stores every field a bubble can draw (voice notes, media, karaoke,
 * reactions, tombstones) — a local-first screen that only knew text and an id
 * would paint empty bubbles for half the conversation.
 */

/** Ids invented on the device that have no server counterpart yet. */
const isLocalOnlyId = (id: string): boolean =>
  id.startsWith('temp-') || id.startsWith('failed-');

/**
 * `pending`/`failed` on a message mean "not on the server yet", so such a row
 * carries no server id. Everything else arrived from Supabase, where the row id
 * *is* the primary key — the same value, so a retry can never double-insert.
 */
const serverIdFor = (message: Message): string | null => {
  if (isLocalOnlyId(message.id)) return null;
  if (message.pending || message.failed) return null;
  return message.id;
};

/** Status implied by the optimistic flags a `Message` already carries. */
export const statusFor = (message: Message): LocalStatus => {
  if (message.failed) return 'failed';
  if (message.pending) return 'pending';
  if (message.readAt) return 'read';
  if (message.deliveredAt) return 'delivered';
  return 'sent';
};

/** App message → database row. */
export const messageToRow = (
  message: Message,
  serverId: string | null = serverIdFor(message)
): NewLocalMessage => ({
  localId: message.id,
  serverId,
  chatId: message.chatId,
  senderId: message.senderId,
  body: message.text ?? '',
  kind: message.kind,
  stickerId: message.stickerId ?? null,
  stickerUrl: message.stickerUrl ?? null,
  stickerKind: message.stickerKind ?? null,
  stickerDurationMs: message.stickerDurationMs ?? null,
  stickerAudioUrl: message.stickerAudioUrl ?? null,
  // A file the sender picked lives only on their device until it uploads.
  mediaLocalPath: message.localUri ?? null,
  mediaPath: message.mediaPath ?? null,
  mediaUrl: null,
  mediaThumbPath: message.mediaThumbPath ?? null,
  mediaKind: message.mediaKind ?? null,
  mediaDurationMs: message.mediaDurationMs ?? null,
  blurhash: null,
  width: message.mediaWidth ?? null,
  height: message.mediaHeight ?? null,
  audioPath: message.audioPath ?? null,
  audioDurationMs: message.audioDurationMs ?? null,
  audioWaveform: message.waveform ?? null,
  backdrop: message.backdrop ?? null,
  musicPath: message.musicPath ?? null,
  musicUrl: message.musicUrl ?? null,
  musicTitle: message.musicTitle ?? null,
  musicArtist: message.musicArtist ?? null,
  musicArt: message.musicArt ?? null,
  viewLimit: message.viewLimit ?? 0,
  viewCount: message.viewCount ?? 0,
  consumedAt: message.consumedAt ?? null,
  deletedAt: message.deletedAt ?? null,
  replyTo: message.replyTo ?? null,
  forwarded: message.forwarded === true,
  editedAt: message.editedAt ?? null,
  reactions: message.reactions ?? null,
  status: statusFor(message),
  createdAt: message.createdAt,
  updatedAt: message.editedAt ?? message.createdAt,
  deliveredAt: message.deliveredAt ?? null,
  readAt: message.readAt ?? null,
});

/** Database row → app message, including the device-only flags bubbles read. */
export const rowToMessage = (row: LocalMessage): Message => {
  const kind =
    row.kind === 'voice' ||
    row.kind === 'image' ||
    row.kind === 'video' ||
    row.kind === 'sticker' ||
    row.kind === 'call'
      ? row.kind
      : 'text';

  const message: Message = {
    id: row.serverId ?? row.localId,
    chatId: row.chatId,
    senderId: row.senderId,
    text: row.body ?? '',
    createdAt: row.createdAt,
    deliveredAt: row.deliveredAt ?? (row.status === 'delivered' || row.status === 'read' ? row.updatedAt : null),
    readAt: row.readAt ?? (row.status === 'read' ? row.updatedAt : null),
    kind,
    stickerId: row.stickerId,
    stickerUrl: row.stickerUrl,
    stickerKind:
      row.stickerKind === 'animated' ? 'animated' : row.stickerKind ? 'static' : null,
    stickerDurationMs: row.stickerDurationMs,
    stickerAudioUrl: row.stickerAudioUrl,
    audioPath: row.audioPath,
    audioDurationMs: row.audioDurationMs,
    waveform: row.audioWaveform,
    mediaPath: row.mediaPath,
    mediaKind: row.mediaKind === 'image' || row.mediaKind === 'video' ? row.mediaKind : null,
    mediaThumbPath: row.mediaThumbPath,
    mediaWidth: row.width,
    mediaHeight: row.height,
    mediaDurationMs: row.mediaDurationMs,
    backdrop: row.backdrop,
    musicPath: row.musicPath,
    musicUrl: row.musicUrl,
    musicTitle: row.musicTitle,
    musicArtist: row.musicArtist,
    musicArt: row.musicArt,
    viewLimit: row.viewLimit,
    viewCount: row.viewCount,
    consumedAt: row.consumedAt,
    deletedAt: row.deletedAt,
    replyTo: row.replyTo,
    forwarded: row.forwarded,
    editedAt: row.editedAt,
    reactions: row.reactions,
  };

  if (row.status === 'pending') message.pending = true;
  if (row.status === 'failed') message.failed = true;
  // The sender's own file keeps painting the bubble while it uploads.
  if (row.mediaLocalPath) message.localUri = row.mediaLocalPath;
  return message;
};

/** Peer profile for a direct chat, rebuilt from the chat row. */
export const chatPeer = (chat: LocalChat): User => ({
  id: chat.peerId ?? '',
  name: chat.peerName ?? '',
  about: '',
  photoUrl: chat.peerPhotoUrl,
  phone: chat.peerPhone ?? '',
  email: chat.peerEmail ?? '',
});

/**
 * A stored chat as the list screen wants it. `newest` is the latest local
 * message, which is what the preview shows — the denormalised preview columns on
 * the chat row are a fallback for a room whose history has not been synced yet.
 */
export const chatToSummary = (chat: LocalChat, newest: LocalMessage | null): ChatSummary => {
  /** The list only distinguishes these; anything else renders as text. */
  const previewKind = (
    kind: string | null
  ): 'text' | 'voice' | 'image' | 'video' | 'sticker' =>
    kind === 'voice' || kind === 'image' || kind === 'video' || kind === 'sticker'
      ? kind
      : 'text';

  const preview = newest
    ? {
        id: newest.serverId ?? newest.localId,
        text: newest.body ?? '',
        senderId: newest.senderId,
        createdAt: newest.createdAt,
        kind: previewKind(newest.kind),
        viewLimit: newest.viewLimit,
        deleted: !!newest.deletedAt,
        readAt: newest.readAt,
      }
    : chat.lastMessageText
    ? {
        id: chat.id,
        text: chat.lastMessageText,
        senderId: '',
        createdAt: chat.lastMessageAt,
        // The stored kind, not a hard-coded 'text': this branch runs on the
        // first paint of a room whose history is not on disk yet, and calling
        // a karaoke payload text is how the raw JSON reached the list.
        kind: previewKind(chat.lastMessageKind),
        viewLimit: 0,
        deleted: chat.lastMessageDeleted,
        readAt: null,
      }
    : null;

  return {
    id: chat.id,
    user: chatPeer(chat),
    lastMessage: preview,
    unread: chat.unreadCount,
  };
};
