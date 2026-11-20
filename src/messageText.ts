import type { Message } from './api';
import { decodeKaraokeText } from './karaoke';

/** One-line description used by the chat list and the message action sheet. */
export function messagePreview(m: {
  kind?: Message['kind'];
  text: string;
  viewLimit?: number;
  deleted?: boolean;
}): string {
  if (m.deleted) {
    return m.kind === 'voice' ? '🧠 Neural Drop deleted' : 'This message was deleted';
  }
  if (m.kind === 'voice') {
    const karaoke = decodeKaraokeText(m.text);
    // Karaoke is described by its type alone — the song name never leaks here.
    if (karaoke) return '🎤 Karaoke';
    return '🧠 Neural Drop';
  }
  if (m.kind === 'image' || m.kind === 'video') {
    const base = m.kind === 'image' ? '📷 Photo' : '🎬 Video';
    if (m.viewLimit === 1) return `${base} · view once`;
    if (m.viewLimit === 2) return `${base} · view twice`;
    return base;
  }
  return m.text;
}

/** Card label for a photo/video bubble, including its view limit. */
export function mediaLabel(m: Pick<Message, 'kind' | 'viewLimit'>): string {
  const noun = m.kind === 'video' ? 'Video' : 'Photo';
  if (m.viewLimit === 1) return `${noun} · view once`;
  if (m.viewLimit === 2) return `${noun} · view twice`;
  return noun;
}
