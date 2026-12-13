// Live process strip (v1.3) — the Console's own view of what Fairy is doing.
//
// The corner sigil is for glances away from the app; this sits where Master is
// actually reading, so a long turn never looks like a frozen window. It shows
// the current phase, the last few steps, and anything queued as a steer.
import React from 'react';
import type { StepLine } from './use-chat.js';

export interface ProcessStripProps {
  steps: StepLine[];
  steers: string[];
  running: boolean;
}

const PHASE_LABEL: Record<string, string> = {
  route: 'routing',
  think: 'thinking',
  tool: 'acting',
  steer: 'steering',
  answer: 'writing',
  done: 'complete',
  stopped: 'stopped',
};

function fmt(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

export function ProcessStrip({ steps, steers, running }: ProcessStripProps): React.ReactElement | null {
  const recent = steps.slice(-3);
  const last = steps.at(-1);
  if (!running && recent.length === 0) return null;

  return (
    <div className="f-process" data-running={running} aria-live="polite">
      <div className="f-process-head">
        <span className="f-process-dot" aria-hidden="true" />
        <b>{running ? (PHASE_LABEL[last?.phase ?? 'think'] ?? 'working') : 'last turn'}</b>
        {last !== undefined && <span className="f-process-clock">{fmt(last.elapsedMs)}</span>}
        {steers.length > 0 && (
          <span className="f-process-steer">{steers.length} steer queued</span>
        )}
      </div>
      {recent.length > 0 && (
        <ol className="f-process-steps">
          {recent.map(step => (
            <li key={step.key} data-phase={step.phase}>
              <span>{PHASE_LABEL[step.phase] ?? step.phase}</span>
              {step.detail !== undefined && <small>{step.detail}</small>}
            </li>
          ))}
        </ol>
      )}
      {steers.length > 0 && (
        <ul className="f-process-queue">
          {steers.map((s, i) => (
            <li key={`${s}-${i}`}>↪ {s}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
