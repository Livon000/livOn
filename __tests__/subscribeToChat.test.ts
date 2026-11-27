/**
 * Regression guard for the chat channel lifecycle.
 *
 * Opening a chat must leave exactly one realtime channel behind, closing it
 * must remove that channel, and reopening (even before the previous remove has
 * settled on the wire) must never stack `postgres_changes` handlers on a
 * subscribed channel — Supabase throws when that happens.
 */
const mockChannels: any[] = [];

jest.mock('../src/supabase', () => ({
  supabase: {
    channel: (name: string) => {
      const channel: any = {
        name,
        topic: `realtime:${name}`,
        subscribed: false,
        handlerCount: 0,
        on() {
          if (this.subscribed) {
            throw new Error(`cannot add postgres_changes callbacks after subscribe()`);
          }
          this.handlerCount += 1;
          return this;
        },
        subscribe(cb?: (status: string) => void) {
          this.subscribed = true;
          cb?.('SUBSCRIBED');
          return this;
        },
      };
      mockChannels.push(channel);
      return channel;
    },
    removeChannel: (channel: any) => {
      const i = mockChannels.indexOf(channel);
      if (i >= 0) mockChannels.splice(i, 1);
      channel.removed = true;
    },
    getChannels: () => [...mockChannels],
  },
}));

jest.mock('../src/netState', () => ({ markOnline: jest.fn() }));
jest.mock('../src/localFlag', () => ({ localFirstEnabled: () => false }));
jest.mock('../src/localDb', () => ({ markChatRead: jest.fn() }));
jest.mock('../src/localEvents', () => ({ emitLocalChange: jest.fn() }));

import { supabase } from '../src/supabase';
import { subscribeToChat } from '../src/socket';

beforeEach(() => {
  mockChannels.length = 0;
});

it('leaves one channel per open and none after close, five times over', () => {
  for (let i = 0; i < 5; i += 1) {
    const close = subscribeToChat('c-aisha', () => {});
    expect(supabase.getChannels()).toHaveLength(1);
    expect((supabase.getChannels()[0] as any).handlerCount).toBe(2); // INSERT + UPDATE
    close();
    expect(supabase.getChannels()).toHaveLength(0);
  }
});

it('replaces a channel that is still subscribed instead of throwing', () => {
  const first = subscribeToChat('c-1', () => {});
  // Fast reopen: the previous cleanup has not run yet (deep link, double tap).
  const second = subscribeToChat('c-1', () => {});
  expect(supabase.getChannels()).toHaveLength(1);
  second();
  expect(supabase.getChannels()).toHaveLength(0);
  first();
  expect(supabase.getChannels()).toHaveLength(0);
});

it('keeps separate rooms separate', () => {
  const a = subscribeToChat('c-aisha', () => {});
  const b = subscribeToChat('c-leo', () => {});
  expect(supabase.getChannels()).toHaveLength(2);
  a();
  expect(supabase.getChannels()).toHaveLength(1);
  b();
  expect(supabase.getChannels()).toHaveLength(0);
});
