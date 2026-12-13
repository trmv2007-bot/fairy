import { describe, it, expect, vi } from 'vitest';
import { openInMemoryDatabase } from '../../src/storage/database.js';
import { TaskStore } from '../../src/storage/tasks.js';
import { TaskRunner } from '../../src/runtime/tasks.js';

const T0 = Date.UTC(2026, 11, 13, 9, 0, 0);
const store = (): TaskStore => new TaskStore(openInMemoryDatabase());

describe('TaskStore', () => {
  it('queues in insertion order and hands out the next one', () => {
    const s = store();
    s.add('first', '', T0);
    s.add('second', 'detail', T0);
    expect(s.next()?.title).toBe('first');
    s.markRunning(s.next()!.id);
    expect(s.next()?.title).toBe('second');
  });

  it('moves through running -> done and keeps the result', () => {
    const s = store();
    const t = s.add('work', '', T0);
    s.markRunning(t.id, T0);
    s.complete(t.id, 'did it', T0);
    const after = s.get(t.id);
    expect(after?.status).toBe('done');
    expect(after?.result).toBe('did it');
  });

  it('refuses empty titles and removes only non-running tasks', () => {
    const s = store();
    expect(() => s.add('   ', '', T0)).toThrow(/title is required/);
    const a = s.add('a', '', T0);
    const b = s.add('b', '', T0);
    s.markRunning(a.id, T0);
    expect(s.remove(a.id)).toBe(false);
    expect(s.remove(b.id)).toBe(true);
  });

  it('recovers tasks left running by a crash and can requeue failures', () => {
    const s = store();
    const t = s.add('x', '', T0);
    s.markRunning(t.id, T0);
    expect(s.recover(T0)).toBe(1);
    expect(s.next()?.id).toBe(t.id);
    s.markRunning(t.id, T0);
    s.fail(t.id, 'boom', T0);
    expect(s.requeue(t.id, T0)).toBe(true);
    expect(s.next()?.id).toBe(t.id);
  });
});

describe('TaskRunner', () => {
  it('runs queued tasks one after another, never overlapping', async () => {
    const s = store();
    s.add('one', '', T0);
    s.add('two', '', T0);
    let inFlight = 0;
    let maxInFlight = 0;
    const order: number[] = [];
    const runner = new TaskRunner({
      store: s,
      isBusy: () => false,
      runTask: async (id) => {
        inFlight++;
        maxInFlight = Math.max(maxInFlight, inFlight);
        order.push(id);
        await new Promise(resolve => setTimeout(resolve, 5));
        inFlight--;
        return `done ${id}`;
      },
      onChange: () => {},
    });
    runner.start();
    await vi.waitFor(() => {
      expect(s.list().every(t => t.status === 'done')).toBe(true);
      expect(runner.isActive).toBe(false);
    }, { timeout: 2000 });
    expect(order).toHaveLength(2);
    expect(maxInFlight).toBe(1);
  });

  it('does not start while a turn is in flight', () => {
    const s = store();
    s.add('later', '', T0);
    const runTask = vi.fn(async () => 'x');
    let busy = true;
    const runner = new TaskRunner({ store: s, isBusy: () => busy, runTask, onChange: () => {} });
    runner.start();
    expect(runTask).not.toHaveBeenCalled();
    busy = false;
    runner.pump();
    expect(runTask).toHaveBeenCalledTimes(1);
  });

  it('halts the queue when a task fails', async () => {
    const s = store();
    s.add('bad', '', T0);
    s.add('next', '', T0);
    const runTask = vi.fn(async () => { throw new Error('route down'); });
    const runner = new TaskRunner({ store: s, isBusy: () => false, runTask, onChange: () => {} });
    runner.start();
    await vi.waitFor(() => {
      expect(s.list().some(t => t.status === 'failed')).toBe(true);
    }, { timeout: 2000 });
    expect(runner.isActive).toBe(false);
    expect(runTask).toHaveBeenCalledTimes(1);
    expect(s.next()?.title).toBe('next');
  });

  it('stop() prevents further tasks from starting', () => {
    const s = store();
    s.add('a', '', T0);
    const runner = new TaskRunner({ store: s, isBusy: () => true, runTask: vi.fn(async () => 'x'), onChange: () => {} });
    runner.start();
    runner.stop();
    expect(runner.isActive).toBe(false);
  });
});
