// Pointer service (v1.6): the one path from a tool call to real input.
//
// Order is deliberate: gate (caller) → backend available → clamp to a real
// display → glide the visible Fairy cursor → inject the OS event → pulse the
// overlay → hold briefly and hide. If the overlay cannot be shown, nothing is
// clicked: Master sees every action before it lands.
import {
  clampPointerTarget,
  type PointerActionOutcome,
  type PointerAvailability,
  type PointerButton,
  type PointerCursorInfo,
  type PointerDisplay,
  type PointerInfo,
} from '../../system/pointer.js';
import type { PointerInjector } from './backend.js';

export interface PointerOverlayDriver {
  glideTo(target: { x: number; y: number }, from?: { x: number; y: number } | null): Promise<void>;
  pulse(button: PointerButton, count: number): Promise<void>;
  hold(): void;
  hideNow(): void;
}

export interface PointerServiceDeps {
  host: {
    displays(): PointerDisplay[];
    cursor(): PointerCursorInfo | null;
    /** Convert a clamped DIP point into the injector's coordinate space. */
    toBackendPoint(point: { x: number; y: number }): { x: number; y: number };
  };
  injector: PointerInjector;
  overlay: PointerOverlayDriver;
  journal?: { append(event: { type: string; payload: Record<string, unknown>; acknowledged: boolean }): void } | null;
}

export class PointerService {
  private chain: Promise<void> = Promise.resolve();

  constructor(private readonly deps: PointerServiceDeps) {}

  backend(): string {
    return this.deps.injector.backend;
  }

  /** Serialises actions so two tool calls can never fight over the overlay. */
  private enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = this.chain.then(work, work);
    this.chain = run.then(() => undefined, () => undefined);
    return run;
  }

  async info(): Promise<PointerInfo> {
    const availability = await this.deps.injector.probe();
    let displays: PointerDisplay[] = [];
    let cursor: PointerCursorInfo | null = null;
    try {
      displays = this.deps.host.displays();
    } catch {
      displays = [];
    }
    try {
      cursor = this.deps.host.cursor();
    } catch {
      cursor = null;
    }
    return { availability, displays, cursor };
  }

  probe(): Promise<PointerAvailability> {
    return this.deps.injector.probe();
  }

  move(x: number, y: number): Promise<PointerActionOutcome> {
    return this.enqueue(() => this.run('move', x, y, null, null));
  }

  click(x: number, y: number, button: PointerButton, count: number): Promise<PointerActionOutcome> {
    return this.enqueue(() => this.run('click', x, y, button, count));
  }

  /** Hide the cursor now (gate disarmed, app quitting). */
  hide(): void {
    this.deps.overlay.hideNow();
  }

  private async run(
    action: 'move' | 'click',
    x: number,
    y: number,
    button: PointerButton | null,
    count: number | null,
  ): Promise<PointerActionOutcome> {
    const started = Date.now();
    const base = {
      action,
      x,
      y,
      clamped: false,
      displayId: '',
      button,
      count,
      backend: this.deps.injector.backend,
    };
    const failed = (error: string, patch: Partial<PointerActionOutcome> = {}): PointerActionOutcome => ({
      ok: false,
      ...base,
      ...patch,
      error,
      durationMs: Date.now() - started,
    });
    const finish = (ok: boolean, error: string | null, patch: Partial<PointerActionOutcome> = {}): PointerActionOutcome => {
      const outcome: PointerActionOutcome = {
        ok,
        ...base,
        ...patch,
        error,
        durationMs: Date.now() - started,
      };
      try {
        this.deps.journal?.append({
          type: 'pointer.action',
          payload: {
            action,
            requested: { x, y },
            landed: { x: outcome.x, y: outcome.y },
            clamped: outcome.clamped,
            displayId: outcome.displayId,
            button: outcome.button,
            count: outcome.count,
            backend: outcome.backend,
            ok: outcome.ok,
            durationMs: outcome.durationMs,
          },
          acknowledged: outcome.ok,
        });
      } catch {
        // A journal failure must never undo or hide a completed action.
      }
      return outcome;
    };

    let availability: PointerAvailability;
    try {
      availability = await this.deps.injector.probe();
    } catch (err) {
      return finish(false, err instanceof Error ? err.message : String(err));
    }
    if (!availability.ok) {
      return finish(false, availability.reason ?? 'pointer backend unavailable');
    }

    let target: ReturnType<typeof clampPointerTarget>;
    try {
      target = clampPointerTarget(this.deps.host.displays(), x, y);
    } catch (err) {
      return finish(false, err instanceof Error ? err.message : String(err));
    }
    const located: Partial<PointerActionOutcome> = { x: target.x, y: target.y, clamped: target.clamped, displayId: target.displayId };

    const from = this.deps.host.cursor();
    try {
      await this.deps.overlay.glideTo({ x: target.x, y: target.y }, from);
    } catch (err) {
      this.deps.overlay.hideNow();
      return finish(false, `cursor overlay unavailable: ${err instanceof Error ? err.message : String(err)}`, located);
    }

    let native: { x: number; y: number };
    try {
      native = this.deps.host.toBackendPoint({ x: target.x, y: target.y });
    } catch (err) {
      this.deps.overlay.hideNow();
      return finish(false, `coordinate conversion failed: ${err instanceof Error ? err.message : String(err)}`, located);
    }

    try {
      if (action === 'click') {
        const b = button ?? 'left';
        await this.deps.injector.click(native.x, native.y, b, Math.min(3, Math.max(1, Math.round(count ?? 1))));
      } else {
        await this.deps.injector.move(native.x, native.y);
      }
    } catch (err) {
      this.deps.overlay.hideNow();
      return finish(false, err instanceof Error ? err.message : String(err), located);
    }

    if (action === 'click') {
      try {
        await this.deps.overlay.pulse(button ?? 'left', Math.min(3, Math.max(1, Math.round(count ?? 1))));
      } catch {
        // The click already landed; a cosmetic pulse failure is not an action failure.
      }
    }
    this.deps.overlay.hold();
    return finish(true, null, located);
  }
}
