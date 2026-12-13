import { describe, it, expect, vi } from 'vitest';
import { openInMemoryDatabase } from '../../src/storage/database.js';
import { ReminderStore } from '../../src/storage/reminders.js';
import { ReminderService } from '../../src/runtime/reminders.js';

const T0 = Date.UTC(2026, 11, 13, 9, 0, 0);

function store(): ReminderStore {
  return new ReminderStore(openInMemoryDatabase());
}

describe('ReminderStore', () => {
  it('stores a reminder and returns it as due at the right moment', () => {
    const s = store();
    const r = s.add('drink water', T0 + 60_000, T0);
    expect(r.id).toBeGreaterThan(0);
    expect(s.due(T0 + 59_000)).toEqual([]);
    expect(s.due(T0 + 60_000).map(x => x.text)).toEqual(['drink water']);
    expect(s.pending()).toHaveLength(1);
  });

  it('rejects empty text, past times and absurd horizons', () => {
    const s = store();
    expect(() => s.add('   ', T0 + 1000, T0)).toThrow(/text is required/);
    expect(() => s.add('x', T0, T0)).toThrow(/in the past/);
    expect(() => s.add('x', T0 + 400 * 24 * 3600_000, T0)).toThrow(/more than a year/);
  });

  it('marks fired, cancels pending, and refuses to cancel a fired one', () => {
    const s = store();
    const a = s.add('a', T0 + 1000, T0);
    const b = s.add('b', T0 + 2000, T0);
    s.markFired(a.id, T0 + 1500);
    expect(s.due(T0 + 5000).map(x => x.id)).toEqual([b.id]);
    expect(s.cancel(a.id)).toBe(false);
    expect(s.cancel(b.id)).toBe(true);
    expect(s.pending()).toEqual([]);
  });

  it('prunes only long-fired rows', () => {
    const s = store();
    const old = s.add('old', T0 + 1000, T0);
    s.markFired(old.id, T0 + 2000);
    expect(s.prune(T0 + 31 * 24 * 3600_000)).toBe(1);
  });
});

describe('ReminderService', () => {
  it('notifies once and does not repeat the same reminder', () => {
    const s = store();
    s.add('stand up', T0 + 1000, T0);
    const notify = vi.fn();
    const svc = new ReminderService(s, { notify }, () => T0 + 2000);
    expect(svc.tick()).toHaveLength(1);
    expect(svc.tick()).toHaveLength(0);
    expect(notify).toHaveBeenCalledTimes(1);
  });

  it('keeps a reminder pending when the notifier throws, and late-fires after a restart', () => {
    const s = store();
    s.add('call back', T0 + 1000, T0);
    const failing = new ReminderService(s, { notify: () => { throw new Error('no channel'); } }, () => T0 + 2000);
    expect(failing.tick()).toEqual([]);
    expect(s.pending()).toHaveLength(1);
    const good = new ReminderService(s, { notify: () => {} }, () => T0 + 86_400_000);
    expect(good.tick().map(r => r.text)).toEqual(['call back']);
    expect(s.pending()).toEqual([]);
  });
});
