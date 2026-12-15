// Testing zone (v1.5): real checks on the things Fairy claims she can do.
//
// Nothing here is a mock. Each check touches the live dependency — the task
// store, the reminder store, the tool registry, the public internet — and a
// check that cannot run says "skip" with the reason instead of passing. The
// runner is pure and injected, so the suite itself is unit-tested without a
// network or an Electron process.

export type CheckStatus = 'pass' | 'fail' | 'skip';

export interface CheckOutcome {
  id: string;
  label: string;
  status: CheckStatus;
  durationMs: number;
  detail: string;
}

export interface SelfTestReport {
  results: CheckOutcome[];
  passed: number;
  failed: number;
  skipped: number;
  totalMs: number;
  at: string;
}

/** Returned by a check that cannot run in this shell (not a failure). */
export interface Skip {
  skip: string;
}

export interface SelfCheck {
  id: string;
  label: string;
  /** Returns a short detail line on pass, `{ skip }` if it cannot run, or throws to fail. */
  run: () => Promise<string | Skip> | string | Skip;
}

const MAX_DETAIL = 240;

function isSkip(value: unknown): value is Skip {
  return value !== null && typeof value === 'object' && typeof (value as Skip).skip === 'string';
}

function short(value: string): string {
  const clean = value.replace(/\s+/g, ' ').trim();
  return clean.length <= MAX_DETAIL ? clean : `${clean.slice(0, MAX_DETAIL - 1)}…`;
}

/**
 * Run every check in order, timing each one. One failure never stops the
 * rest: Master wants the whole picture, not the first broken thing.
 */
export async function runSelfChecks(
  checks: SelfCheck[],
  onOutcome?: (outcome: CheckOutcome) => void,
  now: () => number = () => Date.now(),
): Promise<SelfTestReport> {
  const startedAt = now();
  const results: CheckOutcome[] = [];

  for (const check of checks) {
    const began = now();
    let outcome: CheckOutcome;
    try {
      const value = await check.run();
      const durationMs = now() - began;
      if (isSkip(value)) {
        outcome = { id: check.id, label: check.label, status: 'skip', durationMs, detail: short(value.skip) };
      } else {
        outcome = {
          id: check.id,
          label: check.label,
          status: 'pass',
          durationMs,
          detail: short(typeof value === 'string' && value.trim() !== '' ? value : 'ok'),
        };
      }
    } catch (err) {
      outcome = {
        id: check.id,
        label: check.label,
        status: 'fail',
        durationMs: now() - began,
        detail: short(err instanceof Error ? err.message : String(err)),
      };
    }
    results.push(outcome);
    onOutcome?.(outcome);
  }

  return {
    results,
    passed: results.filter(r => r.status === 'pass').length,
    failed: results.filter(r => r.status === 'fail').length,
    skipped: results.filter(r => r.status === 'skip').length,
    totalMs: now() - startedAt,
    at: new Date().toISOString(),
  };
}
