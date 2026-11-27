import { countUnsent, pendingMessages, localDb } from '../src/localDb';
import { execSql } from '../src/localDb';

// Helper to insert messages with specific statuses
const insertMessage = (db: any, status: string, chatId = 'test-chat', overDue = false) => {
  const now = Date.now();
  db.executeSync(
    `INSERT INTO messages (local_id, chat_id, sender_id, body, kind, status, created_at, updated_at, delivered_at, read_at, retry_count, next_retry_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`msg-${status}-1`, chatId, 'user-1', 'test body', 'text', status, now, overDue ? now - 86400000 : now, null, null, 0, overDue ? now - 86400000 : 0]
  );
};

describe('countUnsent', () => {
  afterEach(() => {
    // Clean up test data
    localDb().executeSync(`DELETE FROM messages WHERE local_id LIKE 'msg-%%'`);
  });

  it('counts pending rows only', () => {
    const db = localDb();
    insertMessage(db, 'pending');
    insertMessage(db, 'pending');
    insertMessage(db, 'failed');
    expect(countUnsent()).toBe(3);
  });

  it('counts failed rows only', () => {
    const db = localDb();
    insertMessage(db, 'failed');
    insertMessage(db, 'failed');
    expect(countUnsent()).toBe(2);
  });

  it('ignores delivered rows', () => {
    const db = localDb();
    insertMessage(db, 'delivered');
    insertMessage(db, 'read');
    expect(countUnsent()).toBe(0);
  });

  it('respects the 50-row limit of pendingMessages vs countUnsent', () => {
    const db = localDb();
    // Insert 60 pending rows with old next_retry_at (beyond the 50 limit)
    for (let i = 0; i < 60; i++) {
      insertMessage(db, 'pending', 'chat-' + i, true); // overDue = true means next_retry_at is old
    }
    // pendingMessages(50) should return at most 50
    const pending50 = pendingMessages(50);
    expect(pending50.length).toBeLessThanOrEqual(50);
    // countUnsent should count ALL of them
    expect(countUnsent()).toBe(60);
  });

  it('counts rows past the 50-limit correctly', () => {
    const db = localDb();
    // Insert exactly 55 pending rows
    for (let i = 0; i < 55; i++) {
      insertMessage(db, 'pending', 'chat-' + i, true); // all over due
    }
    expect(countUnsent()).toBe(55);
    // pendingMessages(50) would only return 50
    expect(pendingMessages(50).length).toBe(50);
  });
});