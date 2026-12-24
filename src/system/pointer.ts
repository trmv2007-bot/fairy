// Desktop pointer primitives (v1.6) — pure, electron-free, shared by the tool
// layer and the Electron main process.
//
// Coordinates are screen DIPs (device-independent pixels): origin at the
// primary display's top-left, negative values on displays placed left of or
// above it. Electron's screen API, the overlay window and the model all speak
// this space; only the injector converts to physical pixels when a platform
// needs it.

export type PointerButton = 'left' | 'right' | 'middle';

export interface PointerRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface PointerDisplay {
  id: string;
  label: string;
  bounds: PointerRect;
  /** DIP → physical pixel factor for this display. */
  scaleFactor: number;
  primary: boolean;
}

export interface PointerAvailability {
  ok: boolean;
  /** Which native route answered: win32-sendinput, darwin-cgevent, linux-xtest… */
  backend: string;
  /** Human-readable why-not when ok is false. */
  reason: string | null;
  /** Extra measured detail when ok is true (e.g. PowerShell version). */
  detail: string | null;
}

export interface PointerCursorInfo {
  x: number;
  y: number;
}

export interface PointerInfo {
  availability: PointerAvailability;
  displays: PointerDisplay[];
  cursor: PointerCursorInfo | null;
}

export interface PointerActionOutcome {
  ok: boolean;
  action: 'move' | 'click';
  /** Final coordinates after clamping to a real display, in screen DIPs. */
  x: number;
  y: number;
  clamped: boolean;
  displayId: string;
  button: PointerButton | null;
  count: number | null;
  backend: string;
  error: string | null;
  durationMs: number;
}

export interface ClampedPointerTarget {
  x: number;
  y: number;
  displayId: string;
  clamped: boolean;
}

function displayBounds(display: PointerDisplay): { left: number; top: number; right: number; bottom: number } {
  const { x, y, width, height } = display.bounds;
  return { left: x, top: y, right: x + Math.max(1, width) - 1, bottom: y + Math.max(1, height) - 1 };
}

/**
 * Keep a requested point on a real display. Exact hits pass through; a point
 * in a gap or off the desktop is pulled to the nearest pixel (right/bottom
 * edges are exclusive, so `x + width` lands inside the neighbour or clamps to
 * width - 1 rather than falling off the display).
 */
export function clampPointerTarget(displays: PointerDisplay[], x: number, y: number): ClampedPointerTarget {
  if (displays.length === 0) throw new Error('no display geometry is available');
  if (!Number.isFinite(x) || !Number.isFinite(y)) throw new Error('pointer coordinates must be finite numbers');
  const px = Math.round(x);
  const py = Math.round(y);

  for (const d of displays) {
    const b = displayBounds(d);
    if (px >= b.left && px <= b.right && py >= b.top && py <= b.bottom) {
      return { x: px, y: py, displayId: d.id, clamped: false };
    }
  }

  let best: { display: PointerDisplay; x: number; y: number; dist: number } | null = null;
  for (const d of displays) {
    const b = displayBounds(d);
    const cx = Math.min(b.right, Math.max(b.left, px));
    const cy = Math.min(b.bottom, Math.max(b.top, py));
    const dx = px - cx;
    const dy = py - cy;
    const dist = dx * dx + dy * dy;
    if (best === null || dist < best.dist) {
      best = { display: d, x: cx, y: cy, dist };
    }
  }
  if (best === null) throw new Error('no display geometry is available');
  return { x: best.x, y: best.y, displayId: best.display.id, clamped: true };
}

/** Validate the model-facing button name; returns null for anything else. */
export function parsePointerButton(raw: unknown): PointerButton | null {
  return raw === 'left' || raw === 'right' || raw === 'middle' ? raw : null;
}

/** X11 button numbers for XTest. */
export const X11_BUTTON: Record<PointerButton, number> = { left: 1, middle: 2, right: 3 };
