// v1.6 CursorDock: the whole renderer of the 80×80 click-through overlay.
// It must paint the Fairy arrow (tip on the 26,26 hotspot) plus a "Fairy" tag,
// and play one pulse ring per pointer:fx event, then clean up.
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { CursorDock } from '../../src/desktop/ui/CursorDock.js';
import type { PointerEffectEvent } from '../../src/desktop/bridge.js';

// React 18/19 act() environment flag for createRoot in tests.
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('CursorDock static render', () => {
  it('draws the arrow with its tip at the hotspot, plus the Fairy tag, marked decorative', () => {
    const html = renderToStaticMarkup(<CursorDock />);
    expect(html).toContain('f-cursor-dock');
    expect(html).toContain('aria-hidden="true"');
    expect(html).toContain('class="f-cursor-glyph"');
    expect(html).toContain('M26 26 L'); // arrow tip starts on the hotspot
    expect(html).toContain('cx="26" cy="26"');
    expect(html).toContain('class="f-cursor-tag">Fairy<');
    expect(html).not.toContain('f-cursor-pulse'); // no ring until a click happens
    // The overlay never shows terminal chrome or chat — just the glyph.
    expect(html).not.toContain('command');
  });
});

describe('CursorDock live behaviour', () => {
  let host: HTMLDivElement;
  let root: Root;
  let emit: ((e: PointerEffectEvent) => void) | null;
  let listenerCount: number;
  let unsubscribed: number;
  let previous: unknown;

  beforeEach(() => {
    vi.useFakeTimers();
    emit = null;
    listenerCount = 0;
    unsubscribed = 0;
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    previous = (window as unknown as { fairy?: unknown }).fairy;
    (window as unknown as { fairy: unknown }).fairy = {
      pointer: {
        onEffect: (cb: (e: PointerEffectEvent) => void) => {
          emit = cb;
          listenerCount++;
          return () => { unsubscribed++; };
        },
      },
    };
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
    (window as unknown as { fairy?: unknown }).fairy = previous;
    vi.useRealTimers();
  });

  const render = () => { act(() => { root.render(<CursorDock />); }); };

  it('subscribes on mount, pulses per click (matching the button), and unsubscribes on unmount', () => {
    render();
    expect(listenerCount).toBe(1);
    expect(host.querySelectorAll('.f-cursor-pulse')).toHaveLength(0);

    act(() => { emit?.({ type: 'pulse', button: 'left' }); });
    let rings = host.querySelectorAll('.f-cursor-pulse');
    expect(rings).toHaveLength(1);
    expect(rings[0]?.getAttribute('data-button')).toBe('left');

    act(() => { emit?.({ type: 'pulse', button: 'right' }); });
    rings = host.querySelectorAll('.f-cursor-pulse');
    expect(rings).toHaveLength(2);
    expect(rings[1]?.getAttribute('data-button')).toBe('right');

    // The ring is removed by its own timer after the 0.55s animation window.
    act(() => { vi.advanceTimersByTime(559); });
    expect(host.querySelectorAll('.f-cursor-pulse')).toHaveLength(2);
    act(() => { vi.advanceTimersByTime(1); });
    expect(host.querySelectorAll('.f-cursor-pulse')).toHaveLength(0);

    // Ignored effect types and a burst never accumulate more than three rings.
    act(() => { emit?.({ type: 'noise' } as unknown as PointerEffectEvent); });
    act(() => {
      for (let i = 0; i < 6; i++) emit?.({ type: 'pulse', button: 'middle' });
    });
    expect(host.querySelectorAll('.f-cursor-pulse')).toHaveLength(3);

    act(() => { root.unmount(); });
    expect(unsubscribed).toBe(1);
    // Re-create root so afterEach's unmount is harmless.
    root = createRoot(document.createElement('div'));
  });

  it('clears pending ring timers on unmount (no state update after teardown)', () => {
    render();
    act(() => { emit?.({ type: 'pulse', button: 'left' }); });
    expect(vi.getTimerCount()).toBeGreaterThan(0);
    act(() => { root.unmount(); });
    expect(unsubscribed).toBe(1);
    expect(vi.getTimerCount()).toBe(0);
    root = createRoot(document.createElement('div'));
  });
});
