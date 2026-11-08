import type { Message } from '../src/api';
import { mergeMessage, reconcileMessages } from '../src/messageReconcile';

const message = (overrides: Partial<Message> = {}): Message => ({
  id: 'm1',
  chatId: 'c1',
  senderId: 'u1',
  text: 'hello',
  createdAt: 1_000,
  deliveredAt: null,
  readAt: null,
  kind: 'text',
  audioPath: null,
  audioDurationMs: null,
  waveform: null,
  mediaPath: null,
  mediaKind: null,
  mediaThumbPath: null,
  mediaWidth: null,
  mediaHeight: null,
  mediaDurationMs: null,
  backdrop: null,
  musicPath: null,
  musicUrl: null,
  musicTitle: null,
  musicArtist: null,
  musicArt: null,
  viewLimit: 0,
  viewCount: 0,
  consumedAt: null,
  deletedAt: null,
  ...overrides,
});

describe('reconcileMessages', () => {
  it('keeps the current array and row objects when a refresh changes nothing', () => {
    const current = [
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', text: 'world', createdAt: 2_000 }),
    ];
    const fresh = [
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', text: 'world', createdAt: 2_000 }),
    ];

    const next = reconcileMessages(current, fresh, { hasMore: false });

    expect(next).toBe(current);
    expect(next[0]).toBe(current[0]);
    expect(next[1]).toBe(current[1]);
  });

  it('replaces only the row that changed', () => {
    const current = [
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', text: 'world', createdAt: 2_000 }),
    ];
    const fresh = [
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', text: 'world', createdAt: 2_000, readAt: 5_000 }),
    ];

    const next = reconcileMessages(current, fresh, { hasMore: false });

    expect(next).not.toBe(current);
    expect(next[0]).toBe(current[0]);
    expect(next[1]).not.toBe(current[1]);
    expect(next[1].readAt).toBe(5_000);
  });

  it('keeps optimistic local rows and their device-only fields', () => {
    const pending = message({
      id: 'temp-1',
      createdAt: 3_000,
      pending: true,
      localUri: 'file://photo.jpg',
      localThumbUri: 'file://thumb.jpg',
      progress: 0.4,
    });
    const current = [message({ id: 'm1', createdAt: 1_000 }), pending];

    const next = reconcileMessages(current, [message({ id: 'm1', createdAt: 1_000 })], {
      hasMore: false,
    });

    expect(next).toBe(current);
    expect(next[1]).toBe(pending);
  });

  it('preserves local preview state when the server row catches up', () => {
    const current = [
      message({
        id: 'm1',
        mediaPath: null,
        uploading: true,
        progress: 0.7,
        localUri: 'file://photo.jpg',
      }),
    ];
    const fresh = [message({ id: 'm1', mediaPath: 'chat/photo.jpg' })];

    const next = reconcileMessages(current, fresh, { hasMore: false });

    expect(next[0].mediaPath).toBe('chat/photo.jpg');
    expect(next[0].localUri).toBe('file://photo.jpg');
    expect(next[0].uploading).toBe(true);
    expect(next[0].progress).toBe(0.7);
  });

  it('lets an explicit upload-finished update clear local progress', () => {
    const current = [
      message({ id: 'm1', uploading: true, progress: 0.7, localUri: 'file://photo.jpg' }),
    ];
    const finished = message({ id: 'm1', uploading: false, localUri: 'file://photo.jpg' });

    const next = mergeMessage(current[0], finished);

    expect(next.uploading).toBe(false);
    expect(next.progress).toBeUndefined();
    expect(next.localUri).toBe('file://photo.jpg');
  });

  it('keeps older paged rows when the server returned only the newest page', () => {
    const current = [
      message({ id: 'old', createdAt: 500 }),
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', createdAt: 2_000 }),
    ];
    const latestPage = [
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', createdAt: 2_000, text: 'updated' }),
    ];

    const next = reconcileMessages(current, latestPage, { hasMore: true });

    expect(next.map(m => m.id)).toEqual(['old', 'm1', 'm2']);
    expect(next[0]).toBe(current[0]);
    expect(next[1]).toBe(current[1]);
    expect(next[2].text).toBe('updated');
  });

  it('drops missing server rows when the snapshot is the complete history', () => {
    const current = [
      message({ id: 'hidden', createdAt: 500 }),
      message({ id: 'm1', createdAt: 1_000 }),
    ];

    const next = reconcileMessages(current, [message({ id: 'm1', createdAt: 1_000 })], {
      hasMore: false,
    });

    expect(next.map(m => m.id)).toEqual(['m1']);
  });

  it('appends an older page without disturbing newer rows', () => {
    const current = [
      message({ id: 'm2', createdAt: 2_000 }),
      message({ id: 'm3', createdAt: 3_000 }),
    ];
    const olderPage = [
      message({ id: 'm1', createdAt: 1_000 }),
      message({ id: 'm2', createdAt: 2_000 }),
    ];

    const next = reconcileMessages(current, olderPage, { older: true });

    expect(next.map(m => m.id)).toEqual(['m1', 'm2', 'm3']);
    expect(next[1]).toBe(current[0]);
    expect(next[2]).toBe(current[1]);
  });
});
