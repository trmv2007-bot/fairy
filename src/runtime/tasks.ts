// Sequential task runner (v1.3).
// One task at a time, in insertion order. The runner does not own a timer: it is
// pumped by the app (on start, on change, and whenever a chat turn ends), so a
// task never overlaps a turn Master started by hand.
import type { Task, TaskStore } from '../storage/tasks.js';

export interface TaskRunnerDeps {
  store: TaskStore;
  /** Execute one task; resolves with a short result, rejects on failure. */
  runTask(taskId: number, prompt: string): Promise<string>;
  /** True while a conversation turn is in flight. */
  isBusy(): boolean;
  /** Fired whenever a task changes state (UI refresh). */
  onChange(): void;
}

export class TaskRunner {
  private active = false;
  private inFlight = false;

  constructor(private readonly deps: TaskRunnerDeps) {}

  get isActive(): boolean {
    return this.active;
  }

  get isRunning(): boolean {
    return this.inFlight;
  }

  start(): { started: boolean; reason?: string } {
    if (this.active) return { started: false, reason: 'the queue is already running' };
    this.active = true;
    this.deps.onChange();
    this.pump();
    return { started: true };
  }

  stop(): void {
    this.active = false;
    this.deps.onChange();
  }

  /**
   * Run the next task if the queue is running, nothing else is in flight, and
   * chat is idle. Safe to call often — it is the only entry point.
   */
  pump(): void {
    if (!this.active || this.inFlight) return;
    if (this.deps.isBusy()) return;
    let task: Task | null;
    try {
      task = this.deps.store.next();
    } catch {
      this.stop();
      return;
    }
    if (task === null) {
      this.stop();
      return;
    }
    this.inFlight = true;
    this.deps.store.markRunning(task.id);
    this.deps.onChange();

    const prompt = task.detail.trim() === ''
      ? `Execute queued task #${task.id}: ${task.title}`
      : `Execute queued task #${task.id}: ${task.title}\n\nDetail from Master:\n${task.detail}`;

    void this.deps
      .runTask(task.id, `${prompt}\n\nWork it now with your tools. End with one short completion line; keep the rest brief.`)
      .then((result) => {
        this.deps.store.complete(task.id, result.trim() === '' ? 'completed with no summary' : result);
      })
      .catch((err: unknown) => {
        // A failed task stops the queue: failing five times in a row usually
        // means the route or the key is broken, not the task.
        this.deps.store.fail(task.id, err instanceof Error ? err.message : String(err));
        this.active = false;
      })
      .finally(() => {
        this.inFlight = false;
        this.deps.onChange();
        // Yield before the next task so a stop pressed between tasks is honoured
        // and the event loop can breathe.
        if (this.active) setTimeout(() => this.pump(), 250);
      });
  }
}
