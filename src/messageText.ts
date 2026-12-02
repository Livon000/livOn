import type { Message } from './api';
import { decodeKaraokeText } from './karaoke';
import { decodeCallLog } from './call/callLogMessage';

type PreviewSource = {
  kind?: Message['kind'];
  text: string;
  viewLimit?: number;
  deleted?: boolean;
};

/** One-line description used by the chat list and the message action sheet. */
export function messagePreview(m: PreviewSource): string {
  // One wording for every kind. A tombstone is a tombstone: naming the dead
  // attachment ("Neural Drop deleted") made the same event read as two
  // different things depending on which row it landed on.
  if (m.deleted) return 'This message was deleted';
  // Karaoke is described by its type alone — the song name never leaks here.
  //
  // The check is on the payload, not on `kind`: a karaoke drop is stored as a
  // `voice` row whose `text` carries the `karaoke:v1:` block, and previews
  // rebuilt from the denormalised chat row (the local-first first paint, before
  // a room's history is on disk) have no kind to trust — only the text. Reading
  // the marker keeps the raw JSON out of the list on every path.
  if (decodeKaraokeText(m.text)) return '🎤 Karaoke';
  if (m.kind === 'voice') return 'Neural Drop';
  if (m.kind === 'sticker') return 'Sticker';
  // A call entry is a document, not copy: the list names it by its kind.
  const call = decodeCallLog(m.text);
  if (call) return call.mode === 'video' ? '📹 Video call' : '📞 Voice call';
  if (m.kind === 'image' || m.kind === 'video') {
    const base = m.kind === 'image' ? 'Photo' : 'Video';
    if (m.viewLimit === 1) return `${base} · view once`;
    if (m.viewLimit === 2) return `${base} · view twice`;
    return base;
  }
  return m.text;
}

/**
 * Glyph the list should draw ahead of the preview, if the copy does not already
 * describe the attachment by itself.
 *
 * Karaoke answers `null` because its label carries the microphone; drawing the
 * waveform next to "🎤 Karaoke" would say the same thing twice. A tombstone
 * answers `null` for the same reason: the attachment is gone, and a waveform
 * beside "This message was deleted" claims there is still a voice note there.
 */
export function previewGlyph(m: PreviewSource): 'voice' | 'image' | 'video' | null {
  if (m.deleted) return null;
  if (m.kind === 'voice') return decodeKaraokeText(m.text) ? null : 'voice';
  if (m.kind === 'image') return 'image';
  if (m.kind === 'video') return 'video';
  if (decodeCallLog(m.text)) return null;
  return null;
}

/** Card label for a photo/video bubble, including its view limit. */
export function mediaLabel(m: Pick<Message, 'kind' | 'viewLimit'>): string {
  const noun = m.kind === 'video' ? 'Video' : 'Photo';
  if (m.viewLimit === 1) return `${noun} · view once`;
  if (m.viewLimit === 2) return `${noun} · view twice`;
  return noun;
}
