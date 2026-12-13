// Task queue (v1.3): durable work Fairy keeps for herself.
//
// Deliberately simple: a task is a title plus optional detail, and a status from
// 'queued' → 'running' → 'done' | 'failed'. Position is the insertion order so
// "complete one by one" is literal, not a sort that changes under you.
import type { DatabaseHandle } from './database.js';

export type TaskStatus = 'queued' | 'running' | 'done' | 'failed';

export interface Task {
  id: number;
  title: string;
  detail: string;
  status: TaskStatus;
  result: string | null;
  error: string | null;
  createdAt: number;
  updatedAt: number;
}

interface Row {
  id: number;
  title: string;
  detail: string;
  status: string;
  result: string | null;
  error: string | null;
  created_at: number;
  updated_at: number;
}

const MAX_TITLE = 200;
const MAX_DETAIL = 2_000;
const MAX_RESULT = 2_000;

function toTask(row: Row): Task {
  const status: TaskStatus =
    row.status === 'running' || row.status === 'done' || row.status === 'failed' ? row.status : 'queued';
  return {
    id: row.id,
    title: row.title,
    detail: row.detail,
    status,
    result: row.result,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export class TaskStore {
  constructor(private readonly db: DatabaseHandle) {
    db.exec(`
      CREATE TABLE IF NOT EXISTS tasks (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        status TEXT NOT NULL DEFAULT 'queued',
        result TEXT,
        error TEXT,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks (status, id);
    `);
  }

  add(title: string, detail = '', now = Date.now()): Task {
    const clean = title.trim().slice(0, MAX_TITLE);
    if (clean === '') throw new Error('task title is required');
    const d = detail.trim().slice(0, MAX_DETAIL);
    const info = this.db
      .prepare('INSERT INTO tasks (title, detail, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(clean, d, 'queued', now, now);
    return {
      id: Number((info as { lastInsertRowid?: number }).lastInsertRowid ?? 0),
      title: clean,
      detail: d,
      status: 'queued',
      result: null,
      error: null,
      createdAt: now,
      updatedAt: now,
    };
  }

  list(limit = 100): Task[] {
    const rows = this.db
      .prepare("SELECT * FROM tasks WHERE status != 'done' OR id IN (SELECT id FROM tasks WHERE status = 'done' ORDER BY updated_at DESC LIMIT 10) ORDER BY id ASC LIMIT ?")
      .all(limit) as Row[];
    return rows.map(toTask);
  }

  get(id: number): Task | null {
    const row = this.db.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as Row | undefined;
    return row === undefined ? null : toTask(row);
  }

  /** Next queued task in insertion order, or null. */
  next(): Task | null {
    const row = this.db.prepare("SELECT * FROM tasks WHERE status = 'queued' ORDER BY id ASC LIMIT 1").get() as Row | undefined;
    return row === undefined ? null : toTask(row);
  }

  markRunning(id: number, now = Date.now()): void {
    this.db.prepare("UPDATE tasks SET status = 'running', updated_at = ? WHERE id = ?").run(now, id);
  }

  complete(id: number, result: string, now = Date.now()): void {
    this.db
      .prepare("UPDATE tasks SET status = 'done', result = ?, error = NULL, updated_at = ? WHERE id = ?")
      .run(result.slice(0, MAX_RESULT), now, id);
  }

  fail(id: number, error: string, now = Date.now()): void {
    this.db.prepare("UPDATE tasks SET status = 'failed', error = ?, updated_at = ? WHERE id = ?")
      .run(error.slice(0, 500), now, id);
  }

  /** Requeue anything left 'running' by a crash or quit. */
  recover(now = Date.now()): number {
    const info = this.db.prepare("UPDATE tasks SET status = 'queued', updated_at = ? WHERE status = 'running'").run(now);
    return info.changes;
  }

  requeue(id: number, now = Date.now()): boolean {
    const info = this.db
      .prepare("UPDATE tasks SET status = 'queued', error = NULL, result = NULL, updated_at = ? WHERE id = ? AND status IN ('failed', 'done')")
      .run(now, id);
    return info.changes > 0;
  }

  remove(id: number): boolean {
    const info = this.db.prepare('DELETE FROM tasks WHERE id = ? AND status != \'running\'').run(id);
    return info.changes > 0;
  }

  counts(): Record<TaskStatus, number> {
    const rows = this.db.prepare('SELECT status, COUNT(*) AS n FROM tasks GROUP BY status').all() as { status: string; n: number }[];
    const out: Record<TaskStatus, number> = { queued: 0, running: 0, done: 0, failed: 0 };
    for (const row of rows) {
      if (row.status === 'queued' || row.status === 'running' || row.status === 'done' || row.status === 'failed') {
        out[row.status] = Number(row.n);
      }
    }
    return out;
  }
}
