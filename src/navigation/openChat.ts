import { api } from '../api';
import { navigationRef, runWhenReady } from './navigationRef';

/** Deep link used when a locally-posted notification is tapped. */
export const CHAT_DEEP_LINK = 'livon://open-chat';

/**
 * Opens a chat room, resolving the other participant's profile from the
 * database. Returns false when the chat could not be opened.
 */
export async function openChat(chatId: string, peerId: string): Promise<boolean> {
  try {
    const peer = peerId ? (await api.getUser(peerId)).user : null;

    // The navigator may still be mounting on a cold start, in which case the
    // navigation is replayed as soon as it is ready.
    runWhenReady(() => navigationRef.navigate('ChatRoom', { chatId, peer }));
    return true;
  } catch {
    // Peer not resolvable — fall back to the chat list.
    runWhenReady(() => {
      try {
        navigationRef.navigate('Home');
      } catch {
        // The Home screen only exists once signed in.
      }
    });
    return false;
  }
}

/** Parses `livon://open-chat?chatId=..&peerId=..`. */
export function parseChatDeepLink(
  url: string
): { chatId: string; peerId: string } | null {
  if (!url || !url.startsWith('livon://open-chat')) return null;

  const queryIndex = url.indexOf('?');
  if (queryIndex < 0) return null;

  const params = new URLSearchParams(url.slice(queryIndex + 1));
  const chatId = params.get('chatId');
  if (!chatId) return null;

  return { chatId, peerId: params.get('peerId') ?? '' };
}

/** Builds the deep link that opens a specific chat. */
export function chatDeepLink(chatId: string, peerId: string): string {
  return `${CHAT_DEEP_LINK}?chatId=${encodeURIComponent(chatId)}&peerId=${encodeURIComponent(
    peerId
  )}`;
}
