// The presence tell: a small, avatar-sized readout of what Fairy is doing.
//
// The complaint this answers is "I don't know what it's doing while it works".
// The core stage is atmospheric; this is the opposite — a compact sigil with a
// one-line phase, expandable into the full step log. Kept small on purpose:
// presence, not a dashboard.
import React, { useState } from 'react';
import type { StepLine } from './use-chat.js';

export interface AgentAvatarProps {
  steps: StepLine[];
  running: boolean;
  onOpen?: () => void;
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

const PHASE_CODE: Record<string, string> = {
  route: 'LNK',
  think: 'THK',
  tool: 'EXE',
  steer: 'STR',
  answer: 'OUT',
  done: 'OK',
  stopped: 'HALT',
};

function fmtElapsed(ms: number): string {
  if (ms < 1000) return '0s';
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, '0')}s`;
}

export function AgentAvatar({ steps, running, onOpen }: AgentAvatarProps): React.ReactElement {
  const [open, setOpen] = useState(false);
  const last = steps.at(-1);
  const phase = running ? (last?.phase ?? 'think') : last?.phase === 'stopped' ? 'stopped' : 'done';
  const active = running && phase !== 'done' && phase !== 'stopped';
  const label = PHASE_LABEL[phase] ?? 'standby';
  const recent = steps.slice(-8);

  return (
    <div className={`f-agent${open ? ' is-open' : ''}${active ? ' is-live' : ''}`} data-phase={phase}>
      <button
        type="button"
        className="f-agent-orb"
        aria-label={running ? `Fairy is ${label}` : 'Fairy is idle — show last activity'}
        aria-expanded={open}
        onClick={() => setOpen(v => !v)}
      >
        <span className="f-agent-ring" aria-hidden="true" />
        <span className="f-agent-eye" aria-hidden="true" />
        <span className="f-agent-code" aria-hidden="true">{PHASE_CODE[phase] ?? 'IDLE'}</span>
      </button>

      <div className="f-agent-caption" aria-live="polite">
        <b>{label}</b>
        {last !== undefined && <span>{fmtElapsed(last.elapsedMs)}</span>}
      </div>

      {open && (
        <div className="f-agent-panel" role="region" aria-label="Fairy activity">
          <div className="f-agent-panel-head">
            <span className="f-label">Process</span>
            <button type="button" className="f-btn" onClick={() => setOpen(false)} aria-label="Hide activity">✕</button>
          </div>
          {recent.length === 0 ? (
            <p className="f-agent-empty">No turn yet. Say something and this log fills in.</p>
          ) : (
            <ol className="f-agent-log">
              {recent.map(step => (
                <li key={step.key} data-phase={step.phase}>
                  <span className="f-agent-log-code">{step.elapsedMs > 0 ? fmtElapsed(step.elapsedMs) : '—'}</span>
                  <span className="f-agent-log-phase">{PHASE_LABEL[step.phase] ?? step.phase}</span>
                  {step.detail !== undefined && <span className="f-agent-log-detail">{step.detail}</span>}
                </li>
              ))}
            </ol>
          )}
          {onOpen !== undefined && (
            <button
              type="button"
              className="f-btn f-agent-open"
              onClick={() => { setOpen(false); onOpen(); }}
            >
              Open full console
            </button>
          )}
        </div>
      )}
    </div>
  );
}
