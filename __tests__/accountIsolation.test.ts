import { databaseNameFor, localUserId, setLocalUser } from '../src/localDb';
import { useChatStore } from '../src/chatStore';
import type { ChatSummary } from '../src/api';

const chat = (id: string, name: string): ChatSummary =>
  ({
    id,
    user: { id: `user-${name}`, name },
    unread: 0,
  } as ChatSummary);

describe('account isolation', () => {
  afterEach(() => {
    setLocalUser(null);
  });

  it('gives every account its own database file', () => {
    expect(databaseNameFor('account-a')).not.toBe(databaseNameFor('account-b'));
    expect(databaseNameFor(null)).toBe('livon-guest');
    expect(databaseNameFor(null)).not.toBe(databaseNameFor('account-a'));
  });

  it('signing out clears memory and detaches from the account', () => {
    // Signed in as A with A's chats on screen.
    setLocalUser('account-a');
    expect(localUserId()).toBe('account-a');
    useChatStore.setState({ chats: [chat('chat-a', 'A')], messages: { 'chat-a': [] } });
    expect(useChatStore.getState().chats).toHaveLength(1);

    // Sign-out.
    useChatStore.getState().reset();
    expect(useChatStore.getState().chats).toEqual([]);
    expect(useChatStore.getState().messages).toEqual({});
    expect(localUserId()).toBeNull();

    // Signed in as B: none of A's chats are reachable, and B reads a different
    // file even before any cleanup has run.
    setLocalUser('account-b');
    expect(useChatStore.getState().chats).toEqual([]);
    expect(databaseNameFor('account-b')).not.toBe(databaseNameFor('account-a'));
  });
});
