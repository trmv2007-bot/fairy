// Fairy's visible cursor (v1.6): the whole renderer of the 80×80 borderless,
// click-through overlay window (`?view=cursor`). The main process moves that
// window; this component draws the glyph, plays one pulse ring per click and
// nothing else. It never reads chat state, so the overlay stays silent.
import React, { useEffect, useRef, useState } from 'react';
import type { PointerButton } from '../../system/pointer.js';

interface Pulse {
  id: number;
  button: PointerButton;
}

/** Arrow glyph in window pixels — the tip sits on the hotspot (26, 26). */
const ARROW_PATH = 'M26 26 L26 44.5 L30.6 40.4 L33.8 47.4 L36.8 46 L33.7 39.2 L39.6 38.8 Z';

export function CursorDock(): React.ReactElement {
  const [pulses, setPulses] = useState<Pulse[]>([]);
  const seq = useRef(0);
  const timers = useRef<number[]>([]);

  useEffect(() => {
    const off = window.fairy.pointer.onEffect(e => {
      if (e.type !== 'pulse') return;
      const id = ++seq.current;
      setPulses(prev => [...prev.slice(-2), { id, button: e.button }]);
      // Remove the ring after its 0.55s animation so stale rings cannot pile up.
      const timer = window.setTimeout(() => {
        setPulses(prev => prev.filter(p => p.id !== id));
        timers.current = timers.current.filter(t => t !== timer);
      }, 560);
      timers.current.push(timer);
    });
    return () => {
      off();
      for (const t of timers.current) window.clearTimeout(t);
      timers.current = [];
    };
  }, []);

  return (
    <div className="f-cursor-dock" aria-hidden="true">
      {pulses.map(p => (
        <span key={p.id} className="f-cursor-pulse" data-button={p.button} />
      ))}
      <svg className="f-cursor-glyph" viewBox="0 0 80 80" width="80" height="80">
        <defs>
          <linearGradient id="f-cursor-fill" x1="0" y1="0" x2="1" y2="1">
            <stop offset="0" stopColor="var(--f-ice)" />
            <stop offset="1" stopColor="var(--f-cyan)" />
          </linearGradient>
        </defs>
        <path className="f-cursor-arrow" d={ARROW_PATH} fill="url(#f-cursor-fill)" />
        <circle className="f-cursor-tip" cx="26" cy="26" r="2.2" />
      </svg>
      <span className="f-cursor-tag">Fairy</span>
    </div>
  );
}
