// Fairy's visible cursor (v1.6) — the overlay's animation, electron-free.
//
// The real injection happens in a native helper; this class drives the small
// always-on-top, click-through window that glides to the target, pulses when
// the OS click fires and then disappears. Everything is injected (surface,
// timers, clock) so the motion and lifecycle are unit-tested without Electron.
import type { PointerButton } from '../../system/pointer.js';

export interface Point {
  x: number;
  y: number;
}

export interface OverlaySurface {
  /** Move the overlay window so the glyph hotspot sits at (x, y) in DIPs. */
  setOrigin(x: number, y: number): void | Promise<void>;
  /** Show without stealing focus. */
  show(): void | Promise<void>;
  hide(): void;
  /** Tell the renderer to play a click pulse for this button. */
  pulse(button: PointerButton): void;
}

export interface OverlayOptions {
  /** Window edge in DIPs; must match the BrowserWindow that hosts the view. */
  size: number;
  /** Glyph tip inside the window, in DIPs. */
  hotspot: Point;
  moveMs?: number;
  frameMs?: number;
  holdMs?: number;
  /** Fallback start point when the OS cursor position is unknown. */
  startOffset?: Point;
  clickGapMs?: number;
}

export class PointerOverlay {
  private pos: Point | null = null;
  private hideTimer: ReturnType<typeof setTimeout> | null = null;
  private generation = 0;
  private readonly moveMs: number;
  private readonly frameMs: number;
  private readonly holdMs: number;
  private readonly clickGapMs: number;
  private readonly startOffset: Point;

  constructor(private readonly surface: OverlaySurface, private readonly opts: OverlayOptions) {
    this.moveMs = opts.moveMs ?? 260;
    this.frameMs = opts.frameMs ?? 16;
    this.holdMs = opts.holdMs ?? 1100;
    this.clickGapMs = opts.clickGapMs ?? 110;
    this.startOffset = opts.startOffset ?? { x: 48, y: 36 };
  }

  private originFor(pos: Point): Point {
    return {
      x: Math.round(pos.x - this.opts.hotspot.x),
      y: Math.round(pos.y - this.opts.hotspot.y),
    };
  }

  private cancelHide(): void {
    if (this.hideTimer !== null) {
      clearTimeout(this.hideTimer);
      this.hideTimer = null;
    }
  }

  /**
   * Glide from the last overlay position (or `from`, the real OS cursor) to
   * `target`. Resolves after the final frame. A newer glide supersedes an
   * older one; the older promise resolves early.
   */
  async glideTo(target: Point, from?: Point | null): Promise<void> {
    this.cancelHide();
    const generation = ++this.generation;
    const start: Point = this.pos ?? from ?? {
      x: target.x - this.startOffset.x,
      y: target.y - this.startOffset.y,
    };
    const startedAt = Date.now();
    this.pos = { ...start };
    const startOrigin = this.originFor(start);
    await this.surface.setOrigin(startOrigin.x, startOrigin.y);
    await this.surface.show();
    if (this.moveMs <= 0) {
      this.pos = { ...target };
      const targetOrigin = this.originFor(target);
      await this.surface.setOrigin(targetOrigin.x, targetOrigin.y);
      return;
    }

    return await new Promise<void>(resolve => {
      const tick = (): void => {
        if (generation !== this.generation) {
          resolve();
          return;
        }
        const t = Math.min(1, Math.max(0, (Date.now() - startedAt) / this.moveMs));
        const eased = 1 - Math.pow(1 - t, 3);
        const at: Point = t >= 1
          ? { ...target }
          : {
              x: start.x + (target.x - start.x) * eased,
              y: start.y + (target.y - start.y) * eased,
            };
        this.pos = at;
        const origin = this.originFor(at);
        // The window is already loaded after the awaited first call above, so
        // frame updates are fire-and-forget position writes.
        void Promise.resolve(this.surface.setOrigin(origin.x, origin.y)).catch(() => {});
        if (t >= 1) resolve();
        else setTimeout(tick, this.frameMs);
      };
      setTimeout(tick, this.frameMs);
    });
  }

  /** Pulse the ring once per click, matching the helper's press cadence. */
  async pulse(button: PointerButton, count: number): Promise<void> {
    const total = Math.max(1, Math.round(count));
    for (let i = 0; i < total; i++) {
      this.surface.pulse(button);
      if (i + 1 < total) await new Promise<void>(resolve => setTimeout(resolve, this.clickGapMs));
    }
  }

  /** Keep the cursor visible briefly after the action, then hide it. */
  hold(): void {
    this.cancelHide();
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null;
      this.hideNow();
    }, this.holdMs);
  }

  /** Hide immediately, dropping any pending glide or hold timer. */
  hideNow(): void {
    this.generation += 1;
    this.cancelHide();
    this.surface.hide();
  }

  /** Last animated position in screen DIPs (tests + diagnostics). */
  position(): Point | null {
    return this.pos === null ? null : { ...this.pos };
  }
}
