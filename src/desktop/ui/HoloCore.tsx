import React from 'react';
import { Orb, type OrbState } from './Orb.js';

/**
 * Fairy's presence in the room: the eye-sigil suspended in a projection field.
 * The sigil itself is the control (canon: she lives on the screen). Everything
 * around it is scenery — rings, orbital shards, light shaft, ground pad — so the
 * same component works at 190px in the floating dock and 440px on the stage.
 */
export const VOICE_LINES: Record<OrbState, string> = {
  idle: 'Standing by, Master.',
  listening: 'I am listening.',
  thinking: 'Processing.',
  working: 'Executing.',
  'approval-needed': 'Authorization required.',
  paused: 'Operations suspended.',
  error: 'Signal fault detected.',
};

export interface HoloCoreProps {
  state: OrbState;
  onClick?: () => void;
  label?: string;
  /** Compact dock rendering: no caption, no waveform. */
  compact?: boolean;
}

export function HoloCore({ state, onClick, label, compact = false }: HoloCoreProps): React.ReactElement {
  return (
    <div className={compact ? 'f-core' : 'f-core f-core-float'} data-state={state}>
      <div className="f-beam" aria-hidden="true" />
      <div className="f-halo f-halo-ticks" aria-hidden="true" />
      <div className="f-halo f-halo-ring" aria-hidden="true" />
      <div className="f-halo f-halo-dash" aria-hidden="true" />
      <div className="f-halo f-halo-sweep" aria-hidden="true" />
      <div className="f-halo f-halo-sweep b" aria-hidden="true" />
      <div className="f-orbit" aria-hidden="true"><i /></div>
      <div className="f-orbit" aria-hidden="true"><i /></div>
      <div className="f-orbit" aria-hidden="true"><i /></div>
      <div className="f-eye-frame">
        <Orb
          state={state}
          bare
          size={240}
          {...(label !== undefined ? { label } : {})}
          {...(onClick !== undefined ? { onClick } : {})}
        />
      </div>
      <div className="f-projection" aria-hidden="true" />
      {!compact && (
        <div className="f-core-caption">
          <div className="f-voice-line" aria-live="polite">{VOICE_LINES[state]}</div>
          <div className="f-wave" aria-hidden="true">
            {Array.from({ length: 22 }, (_, i) => <i key={i} />)}
          </div>
        </div>
      )}
    </div>
  );
}
