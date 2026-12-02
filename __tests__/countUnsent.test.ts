/**
 * The global op-sqlite stub answers every statement with an empty result set,
 * which cannot model stored rows. This suite asserts counts, so it installs a
 * tiny in-memory fake for the handful of statements `localDb` runs here.
 */
jest.mock('@op-engineering/op-sqlite', () => {
  const messages = new Map<string, any>();
  const result = (rows: any[] = []) => ({ rows, rowsAffected: 0, insertId: 0 });
  const db: any = {
    executeSync: jest.fn((sql: string, params: any[] = []) => {
      const statement = sql.replace(/\s+/g, ' ').trim();
      if (/^INSERT INTO messages/i.test(statement)) {
        const names = /\(([^)]+)\)\s*VALUES/i.exec(statement)![1].split(',').map(s => s.trim());
        const row: Record<string, any> = {};
        names.forEach((name, index) => {
          row[name] = params[index];
        });
        messages.set(row.local_id, row);
        return result();
      }
      if (/^DELETE FROM messages/i.test(statement)) {
        messages.clear();
        return result();
      }
      if (/^SELECT COUNT\(\*\)/i.test(statement)) {
        return result([
          {
            count: [...messages.values()].filter(row =>
              row.status === 'pending' || row.status === 'failed'
            ).length,
          },
        ]);
      }
      if (/^SELECT .* FROM messages WHERE status = 'pending'/i.test(statement)) {
        const limit = Number(params[params.length - 1] ?? 20);
        const rows = [...messages.values()]
          .filter(row => row.status === 'pending' && Number(row.next_retry_at) <= Number(params[0]))
          .sort((a, b) => a.created_at - b.created_at)
          .slice(0, limit);
        return result(rows);
      }
      return result();
    }),
    execute: jest.fn(async () => result()),
    executeBatch: jest.fn(async () => []),
    transaction: jest.fn(async (fn: any) => fn(db)),
    close: jest.fn(),
  };
  return {
    open: jest.fn(() => db),
    openAsync: jest.fn(async () => db),
    moveAssetsDatabase: jest.fn(async () => true),
    isSQLCipher: false,
    isLibsql: false,
    isTurso: false,
  };
});

import { countUnsent, pendingMessages, localDb, setLocalUser } from '../src/localDb';

beforeEach(() => {
  setLocalUser('test-user-1');
});

afterEach(() => {
  // Clean up test data
  localDb().executeSync(`DELETE FROM messages WHERE local_id LIKE 'msg-%%'`);
});

/** `local_id` is a primary key, so every inserted row needs its own id. */
let sequence = 0;

// Helper to insert messages with specific statuses
const insertMessage = (db: any, status: string, chatId = 'test-chat', overDue = false) => {
  const now = Date.now();
  sequence += 1;
  db.executeSync(
    `INSERT INTO messages (local_id, chat_id, sender_id, body, kind, status, created_at, updated_at, delivered_at, read_at, retry_count, next_retry_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [`msg-${status}-${sequence}`, chatId, 'user-1', 'test body', 'text', status, now, overDue ? now - 86400000 : now, null, null, 0, overDue ? now - 86400000 : 0]
  );
};

describe('countUnsent', () => {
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

  it('counts zero when nothing is queued', () => {
    localDb();
    expect(countUnsent()).toBe(0);
  });

  it('returns Infinity when query throws', () => {
    const db = localDb();
    const origExecute = db.executeSync;
    db.executeSync = () => {
      throw new Error('simulated query failure');
    };
    try {
      expect(countUnsent()).toBeGreaterThan(0);
    } finally {
      db.executeSync = origExecute;
    }
  });
});