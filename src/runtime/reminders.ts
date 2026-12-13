// Reminder delivery (v1.2). Electron-free so the firing rules are testable:
// the OS notification is injected as a hook, not imported here.
//
// A late reminder still fires. If the machine slept or the app was closed, the
// tick that follows delivers it with its original due time attached, so the
// notification can say "scheduled for 09:00" instead of pretending it is now.
import type { Reminder, ReminderStore } from '../storage/reminders.js';

export interface ReminderHooks {
  /** Surface the reminder (OS notification in the packaged app). */
  notify(reminder: Reminder): void;
  /** Also show it inside the app (chat log / activity line). */
  onDue?(reminder: Reminder): void;
}

const TICK_MS = 15_000;

export class ReminderService {
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly store: ReminderStore,
    private readonly hooks: ReminderHooks,
    private readonly now: () => number = () => Date.now(),
  ) {}

  start(tickMs = TICK_MS): void {
    if (this.timer !== null) return;
    this.tick();
    this.timer = setInterval(() => this.tick(), tickMs);
    // Never keep a process alive just for the ticker.
    (this.timer as { unref?: () => void }).unref?.();
  }

  stop(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  /**
   * Deliver everything due. Marking happens AFTER a successful notify, so a
   * notifier that throws leaves the reminder pending rather than silently eaten.
   */
  tick(): Reminder[] {
    const now = this.now();
    let due: Reminder[];
    try {
      due = this.store.due(now);
    } catch {
      return [];
    }
    const delivered: Reminder[] = [];
    for (const reminder of due) {
      try {
        this.hooks.notify(reminder);
        this.hooks.onDue?.(reminder);
        this.store.markFired(reminder.id, now);
        delivered.push(reminder);
      } catch {
        // Leave it pending; the next tick retries.
      }
    }
    return delivered;
  }
}
