// Reminders (v1.2): the one assistant primitive a chat window cannot fake.
//
// Stored in the same SQLite file as transcripts, so a restart keeps them. A
// reminder is only marked fired once the notifier returns; if the app was
// closed when it came due, it fires on the next launch (late beats lost).
import type { DatabaseHandle } from './database.js';

export interface Reminder {
  id: number;
  text: string;
  /** Epoch milliseconds. */
  dueAt: number;
  createdAt: number;
  firedAt: number | null;
}

interface Row {
  id: number;
  text: string;
  due_at: number;
  created_at: number;
  fired_at: number | null;
}

const MAX_TEXT = 280;
const MAX_AHEAD_MS = 366 * 24 * 60 * 60 * 1000;

function toReminder(row: Row): Reminder {
  return {
    id: row.id,
    text: row.text,
    dueAt: row.due_at,
    createdAt: row.created_at,
    firedAt: row.fired_at,
  };
}

export class ReminderStore {
  constructor(private readonly db: DatabaseHandle) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS reminders (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        text TEXT NOT NULL,
        due_at INTEGER NOT NULL,
        created_at INTEGER NOT NULL,
        fired_at INTEGER
      );
      CREATE INDEX IF NOT EXISTS idx_reminders_due ON reminders (fired_at, due_at);
    `);
  }

  add(text: string, dueAt: number, now = Date.now()): Reminder {
    const clean = text.trim().slice(0, MAX_TEXT);
    if (clean === '') throw new Error('reminder text is required');
    if (!Number.isFinite(dueAt)) throw new Error('due time is not a timestamp');
    if (dueAt <= now) throw new Error('due time is in the past');
    if (dueAt - now > MAX_AHEAD_MS) throw new Error('due time is more than a year away');
    const info = this.db
      .prepare('INSERT INTO reminders (text, due_at, created_at, fired_at) VALUES (?, ?, ?, NULL)')
      .run(clean, Math.round(dueAt), now);
    const id = Number((info as { lastInsertRowid?: number }).lastInsertRowid ?? 0);
    return { id, text: clean, dueAt: Math.round(dueAt), createdAt: now, firedAt: null };
  }

  /** Unfired reminders whose time has come, oldest first. */
  due(now = Date.now(), limit = 20): Reminder[] {
    const rows = this.db
      .prepare('SELECT * FROM reminders WHERE fired_at IS NULL AND due_at <= ? ORDER BY due_at ASC LIMIT ?')
      .all(now, limit) as Row[];
    return rows.map(toReminder);
  }

  /** Pending reminders, soonest first. */
  pending(limit = 50): Reminder[] {
    const rows = this.db
      .prepare('SELECT * FROM reminders WHERE fired_at IS NULL ORDER BY due_at ASC LIMIT ?')
      .all(limit) as Row[];
    return rows.map(toReminder);
  }

  markFired(id: number, at = Date.now()): void {
    this.db.prepare('UPDATE reminders SET fired_at = ? WHERE id = ? AND fired_at IS NULL').run(at, id);
  }

  /** Cancel (delete) one unfired reminder. Returns false when it was already gone. */
  cancel(id: number): boolean {
    const info = this.db.prepare('DELETE FROM reminders WHERE id = ? AND fired_at IS NULL').run(id);
    return info.changes > 0;
  }

  /** Keep the table from growing forever: drop reminders fired over 30 days ago. */
  prune(now = Date.now()): number {
    const cutoff = now - 30 * 24 * 60 * 60 * 1000;
    const info = this.db.prepare('DELETE FROM reminders WHERE fired_at IS NOT NULL AND fired_at < ?').run(cutoff);
    return info.changes;
  }
}
