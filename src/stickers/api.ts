/**
 * Sticker packs and stickers, over Supabase.
 *
 * Layout in storage:
 *   stickers/<uid>/<id>.webp          public, what the chat and tray render
 *   stickers/<uid>/<id>-thumb.webp    public, tray icon
 *   sticker-originals/<uid>/<id>.jpg  private, untouched source
 *
 * Only the rendered WebP is ever readable by another account, and only when a
 * pack has been shared (the pack token plus the unguessable path). Originals and
 * editor documents stay behind RLS.
 */

import { supabase, SUPABASE_URL } from '../supabase';
import { storageObjectUrl, uploadFile } from '../media';
import { NativeModules } from 'react-native';
import { newId } from '../ids';
import type { StickerKind } from './model';

const Native: any = NativeModules.LivonMedia;

export type StickerDoc = {
  version: 1;
  frame?: { x: number; y: number; scale: number; rot: number };
  outline?: { on: boolean; color: string; width: number };
  layers?: Array<Record<string, unknown>>;
  shape?: string;
  mask?: string;
};

export type Sticker = {
  id: string;
  packId: string;
  ownerId: string;
  kind: StickerKind;
  webpPath: string;
  webpUrl: string;
  originalPath: string | null;
  thumbPath: string | null;
  layers: StickerDoc;
  width: number;
  height: number;
  sizeBytes: number;
  durationMs: number | null;
  audioPath: string | null;
  sortOrder: number;
  createdAt: number;
};

export type StickerPack = {
  id: string;
  name: string;
  icon: string | null;
  isDefault: boolean;
  shareToken: string | null;
  moderation: 'pending' | 'approved' | 'rejected';
  createdAt: number;
  stickers: Sticker[];
};

type PackRow = {
  id: string;
  owner_id: string;
  name: string;
  icon: string | null;
  is_default: boolean;
  share_token: string | null;
  moderation: 'pending' | 'approved' | 'rejected';
  created_at: string;
};

type StickerRow = {
  id: string;
  pack_id: string;
  owner_id: string;
  kind: StickerKind;
  webp_path: string;
  original_path: string | null;
  thumb_path: string | null;
  layers: StickerDoc | null;
  width: number;
  height: number;
  size_bytes: number;
  duration_ms: number | null;
  audio_path: string | null;
  sort_order: number;
  created_at: string;
};

export const publicStickerUrl = (path: string): string =>
  `${SUPABASE_URL}/storage/v1/object/public/stickers/${path.split('/').map(encodeURIComponent).join('/')}`;

const mapSticker = (row: StickerRow): Sticker => ({
  id: row.id,
  packId: row.pack_id,
  ownerId: row.owner_id,
  kind: row.kind,
  webpPath: row.webp_path,
  webpUrl: publicStickerUrl(row.webp_path),
  originalPath: row.original_path,
  thumbPath: row.thumb_path,
  layers: row.layers ?? { version: 1 },
  width: row.width,
  height: row.height,
  sizeBytes: row.size_bytes,
  durationMs: row.duration_ms,
  audioPath: row.audio_path,
  sortOrder: row.sort_order,
  createdAt: new Date(row.created_at).getTime(),
});

const mapPack = (row: PackRow): StickerPack => ({
  id: row.id,
  name: row.name,
  icon: row.icon,
  isDefault: row.is_default,
  shareToken: row.share_token,
  moderation: row.moderation,
  createdAt: new Date(row.created_at).getTime(),
  stickers: [],
});

/** data URL -> cache file the native uploader can stream. */
export async function writeStickerFile(dataUrl: string, ext: string): Promise<string> {
  if (!Native?.writeBase64) throw new Error('Saving images is not available on this build.');
  return Native.writeBase64(dataUrl, ext);
}

export const ensureDefaultPack = async (): Promise<string> => {
  const { data, error } = await supabase.rpc('ensure_default_sticker_pack');
  if (error) throw new Error(error.message);
  return data as string;
};

export const listPacks = async (): Promise<StickerPack[]> => {
  const { data: packs, error } = await supabase
    .from('sticker_packs')
    .select('*')
    .order('created_at', { ascending: true });
  if (error) throw new Error(error.message);
  if (!packs?.length) return [];

  const { data: rows, error: stickersError } = await supabase
    .from('stickers')
    .select('*')
    .in(
      'pack_id',
      packs.map(pack => pack.id)
    )
    .order('sort_order', { ascending: true })
    .order('created_at', { ascending: true });
  if (stickersError) throw new Error(stickersError.message);

  const byPack = new Map<string, Sticker[]>();
  (rows ?? []).forEach(row => {
    const list = byPack.get(row.pack_id) ?? [];
    list.push(mapSticker(row as StickerRow));
    byPack.set(row.pack_id, list);
  });

  return (packs as PackRow[]).map(pack => ({
    ...mapPack(pack),
    stickers: byPack.get(pack.id) ?? [],
  }));
};

export const createPack = async (name: string, icon?: string | null): Promise<StickerPack> => {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');
  const { data, error } = await supabase
    .from('sticker_packs')
    .insert({ name, icon: icon ?? null, owner_id: user.id })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return mapPack(data as PackRow);
};

export const renamePack = async (id: string, name: string, icon?: string | null) => {
  const patch: Record<string, unknown> = { name };
  if (icon !== undefined) patch.icon = icon;
  const { error } = await supabase.from('sticker_packs').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
};

export const deletePack = async (id: string) => {
  const { error } = await supabase.from('sticker_packs').delete().eq('id', id);
  if (error) throw new Error(error.message);
};

export const setPackShare = async (id: string, token: string | null, moderation?: string) => {
  const patch: Record<string, unknown> = { share_token: token };
  if (moderation) patch.moderation = moderation;
  const { error } = await supabase.from('sticker_packs').update(patch).eq('id', id);
  if (error) throw new Error(error.message);
};

export const reorderStickers = async (packId: string, ids: string[]) => {
  const { error } = await supabase.rpc('reorder_stickers', {
    p_pack_id: packId,
    p_ids: ids,
  });
  if (error) throw new Error(error.message);
};

export const deleteSticker = async (sticker: Sticker) => {
  const { error } = await supabase.from('stickers').delete().eq('id', sticker.id);
  if (error) throw new Error(error.message);
  // Files are best-effort: a failed cleanup must not break the delete.
  try {
    await supabase.storage
      .from('stickers')
      .remove([sticker.webpPath, ...(sticker.thumbPath ? [sticker.thumbPath] : [])]);
    if (sticker.originalPath) {
      await supabase.storage.from('sticker-originals').remove([sticker.originalPath]);
    }
  } catch {}
};

export type NewSticker = {
  packId: string;
  kind: StickerKind;
  /** `data:image/webp;base64,...` */
  webpDataUrl: string;
  /** Original source frame, kept for re-editing. */
  originalDataUrl?: string | null;
  layers: StickerDoc;
  sizeBytes: number;
  width?: number;
  height?: number;
  durationMs?: number | null;
  audioPath?: string | null;
  sortOrder?: number;
};

const extFor = (dataUrl: string): string => {
  const m = /^data:image\/([a-z0-9+.-]+);/i.exec(dataUrl);
  if (!m) return 'webp';
  return m[1] === 'jpeg' ? 'jpg' : m[1];
};

/**
 * Uploads the rendered sticker (and its source, when given) then inserts the
 * row. The row is only written after every upload succeeded, so a flaky
 * connection cannot leave a sticker pointing at a missing file.
 */
export const saveSticker = async (input: NewSticker): Promise<Sticker> => {
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) throw new Error('Not authenticated');

  const id = newId();
  const webpExt = extFor(input.webpDataUrl);
  const webpPath = `${user.id}/${id}.${webpExt}`;
  const thumbPath = `${user.id}/${id}-thumb.${webpExt}`;

  const webpFile = await writeStickerFile(input.webpDataUrl, webpExt);
  await uploadFile(storageObjectUrl('stickers', webpPath), webpFile, 'image/webp');
  await uploadFile(storageObjectUrl('stickers', thumbPath), webpFile, 'image/webp');

  let originalPath: string | null = null;
  if (input.originalDataUrl) {
    const ext = extFor(input.originalDataUrl);
    originalPath = `${user.id}/${id}.${ext}`;
    const file = await writeStickerFile(input.originalDataUrl, ext);
    await uploadFile(
      storageObjectUrl('sticker-originals', originalPath),
      file,
      input.originalDataUrl.startsWith('data:image/png') ? 'image/png' : 'image/jpeg'
    );
  }

  const { data, error } = await supabase
    .from('stickers')
    .insert({
      id,
      pack_id: input.packId,
      owner_id: user.id,
      kind: input.kind,
      webp_path: webpPath,
      original_path: originalPath,
      thumb_path: thumbPath,
      layers: input.layers,
      width: input.width ?? 512,
      height: input.height ?? 512,
      size_bytes: input.sizeBytes,
      duration_ms: input.durationMs ?? null,
      audio_path: input.audioPath ?? null,
      sort_order: input.sortOrder ?? Date.now() % 100000,
    })
    .select()
    .single();
  if (error) throw new Error(error.message);
  return mapSticker(data as StickerRow);
};

/** Replaces the rendered file and layer document of an existing sticker. */
export const updateSticker = async (
  id: string,
  patch: {
    webpDataUrl?: string;
    layers?: StickerDoc;
    sizeBytes?: number;
    kind?: StickerKind;
    durationMs?: number | null;
    audioPath?: string | null;
  }
): Promise<Sticker> => {
  const update: Record<string, unknown> = {};
  if (patch.layers) update.layers = patch.layers;
  if (patch.sizeBytes) update.size_bytes = patch.sizeBytes;
  if (patch.kind) update.kind = patch.kind;
  if (patch.durationMs !== undefined) update.duration_ms = patch.durationMs;
  if (patch.audioPath !== undefined) update.audio_path = patch.audioPath;

  if (patch.webpDataUrl) {
    const { data: row, error: rowError } = await supabase
      .from('stickers')
      .select('webp_path, owner_id')
      .eq('id', id)
      .single();
    if (rowError) throw new Error(rowError.message);
    const ext = extFor(patch.webpDataUrl);
    // A new object rather than an overwrite: uploads are create-only by
    // design (`x-upsert: false`), so editing a sticker writes a fresh file and
    // then points the row at it.
    const path = `${row.owner_id}/${id}-${Date.now()}.${ext}`;
    const thumbPath = `${row.owner_id}/${id}-${Date.now()}-thumb.${ext}`;
    const file = await writeStickerFile(patch.webpDataUrl, ext);
    await uploadFile(storageObjectUrl('stickers', path), file, 'image/webp');
    await uploadFile(storageObjectUrl('stickers', thumbPath), file, 'image/webp');
    update.webp_path = path;
    update.thumb_path = thumbPath;
  }

  const { data, error } = await supabase
    .from('stickers')
    .update(update)
    .eq('id', id)
    .select()
    .single();
  if (error) throw new Error(error.message);
  return mapSticker(data as StickerRow);
};

/** A shared pack, readable because its token is advertised. */
export const getSharedPack = async (
  token: string
): Promise<{ pack: StickerPack; stickers: Sticker[] } | null> => {
  // RPC rather than a table select: the token is the capability, and it must
  // not be readable (or listable) by every signed-in account.
  const { data, error } = await supabase.rpc('shared_sticker_pack', { p_token: token });
  const body = data as { pack: PackRow; stickers: StickerRow[] } | null;
  if (error || !body?.pack) return null;
  return {
    pack: mapPack(body.pack),
    stickers: (body.stickers ?? []).map(mapSticker),
  };
};

export const importSharedPack = async (token: string): Promise<string> => {
  const { data, error } = await supabase.rpc('import_sticker_pack', { p_token: token });
  if (error) throw new Error(error.message);
  return data as string;
};

/** One sticker by id, for re-editing from the pack screen. */
export const getSticker = async (id: string): Promise<Sticker | null> => {
  const { data, error } = await supabase.from('stickers').select('*').eq('id', id).maybeSingle();
  if (error || !data) return null;
  return mapSticker(data as StickerRow);
};

/** Copy a sticker into another pack (used when re-saving an edited one). */
export const moveSticker = async (id: string, packId: string) => {
  const { error } = await supabase.from('stickers').update({ pack_id: packId }).eq('id', id);
  if (error) throw new Error(error.message);
};
