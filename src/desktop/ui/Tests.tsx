// Testing zone (v1.5). Real checks, shown honestly: pass, fail, or skip with
// the reason. The shell runs them — this panel only renders what came back.
import React, { useCallback, useEffect, useRef, useState } from 'react';
import type { SelfTestOutcomeWire, SelfTestResult } from '../bridge.js';

export interface TestsProps {
  /** Increment to start a run (the /test command). 0 means "do not auto-run". */
  runSignal?: number;
}

const STATUS_GLYPH: Record<SelfTestOutcomeWire['status'], string> = {
  pass: '✓',
  fail: '✕',
  skip: '–',
};

function fmtMs(ms: number): string {
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)}s`;
}

function fmtClock(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
}

export function Tests({ runSignal = 0 }: TestsProps): React.ReactElement {
  const [report, setReport] = useState<SelfTestResult | null>(null);
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const busy = useRef(false);
  const lastSignal = useRef(runSignal);

  const run = useCallback(async (): Promise<void> => {
    if (busy.current) return;
    busy.current = true;
    setRunning(true);
    setError(null);
    try {
      const res = await window.fairy.tests.run();
      if (res.ok) {
        setReport(res);
      } else {
        setReport(null);
        setError(res.error ?? 'the checks could not run');
      }
    } catch (err) {
      setReport(null);
      setError(err instanceof Error ? err.message : 'the checks could not run');
    } finally {
      busy.current = false;
      setRunning(false);
    }
  }, []);

  // The /test command bumps runSignal once; mounting the tab never auto-runs.
  useEffect(() => {
    if (runSignal > 0 && runSignal !== lastSignal.current) {
      lastSignal.current = runSignal;
      void run();
    }
  }, [runSignal, run]);

  const scopeLabel = report?.scope === 'preview' ? 'preview bridge' : 'this device';

  return (
    <div className="f-tests">
      <div className="f-heading" style={{ marginTop: 0 }}>Testing zone</div>
      <p className="f-tests-note">
        Real checks, not a demo. Each one touches the store, registry or the live internet Fairy
        actually uses, with a probe that cleans up after itself. A check that cannot run in this
        shell says so and why.
      </p>

      <div className="f-tests-controls">
        <button type="button" className="f-btn" onClick={() => { void run(); }} disabled={running}>
          {running ? 'Running checks…' : 'Run checks'}
        </button>
        {report !== null && (
          <span className="f-label" title="Which shell ran these checks">
            scope: {scopeLabel} · {fmtClock(report.at)}
          </span>
        )}
        {running && <span className="f-label" role="status">contacting live services…</span>}
      </div>

      {error !== null && <div className="f-browser-error" role="alert">{error}</div>}

      {report !== null && (
        <>
          <div className="f-tests-summary" role="status" aria-live="polite">
            <span data-kind="pass">{report.passed} passed</span>
            <span data-kind={report.failed > 0 ? 'fail' : 'dim'}>{report.failed} failed</span>
            <span data-kind={report.skipped > 0 ? 'skip' : 'dim'}>{report.skipped} skipped</span>
            <span data-kind="dim">{fmtMs(report.totalMs)}</span>
          </div>

          <ol className="f-test-list">
            {report.results.map(r => (
              <li key={r.id} data-status={r.status}>
                <span className="f-test-glyph" aria-hidden="true">{STATUS_GLYPH[r.status]}</span>
                <span className="f-test-label">{r.label}</span>
                <span className="f-test-ms">{fmtMs(r.durationMs)}</span>
                <span className="f-test-detail">{r.detail}</span>
                <span className="f-test-status">{r.status}</span>
              </li>
            ))}
          </ol>
        </>
      )}

      {report === null && !running && error === null && (
        <p className="f-tests-empty">
          Nothing tested yet. Press <b>Run checks</b> — or type <code>/test</code> from the console.
        </p>
      )}
    </div>
  );
}
