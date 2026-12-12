// Floating sigil dock (v0.7): the whole renderer of the borderless projection
// window. Transparent, always-on-top, draggable; clicking the sigil summons the
// console. State mirrors the main window live over the shared broadcast.
import React, { useEffect, useState } from 'react';
import { HoloCore } from './HoloCore.js';
import type { OrbState } from './types.js';

export function OrbDock(): React.ReactElement {
  const [state, setState] = useState<OrbState>('idle');
  useEffect(() => {
    const off = window.fairy.chat.onState(e => setState(e.state as OrbState));
    return () => { off(); };
  }, []);
  return (
    <div
      className="f-orb-dock"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      <div className="f-dock-core" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
        <HoloCore
          state={state}
          compact
          label="dock"
          onClick={() => { void window.fairy.shell.togglePanel(); }}
        />
        <span className="f-dock-badge">Fairy · tap to interface</span>
      </div>
    </div>
  );
}
