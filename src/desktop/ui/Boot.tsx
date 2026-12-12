import React, { useEffect, useRef, useState } from 'react';
import { EyeMark } from './Orb.js';

export interface BootProps {
  /** Whether the user agreement was already signed — picks Fairy's greeting. */
  agreementSigned: boolean;
  /** Fires exactly once, when the sequence auto-completes or is skipped. */
  onDone: () => void;
}

/**
 * In-universe power-on readout (persona.md §2): the drive from the strongbox
 * mounts, the H.D.D. handshakes, and Fairy wakes before demanding the
 * agreement. Text and timings are canon contracts (unit-tested); only the
 * frames changed in v0.7 — projection aperture, oversized ghost wordmark, and
 * a scan sheet instead of a generic modal.
 */
const BOOT_LINES = [
  'H.D.D. POWER ON',
  'ETHER GRID HANDSHAKE ........ LOCKED',
  'KERNEL 3.7.1 · TYPE-III CHASSIS ........ OK',
  'MEMORY LATTICE ........ MOUNTED',
  'GENERAL-PURPOSE INTELLIGENCE CORE ........ LOADED',
  'DEVICE INTERFACE · H.D.D. LINK ........ ONLINE',
  'ACTIVATION KEY VERIFIED',
] as const;

const LINE_MS = 200;
const WAKE_MS = BOOT_LINES.length * LINE_MS + 120;
const READY_MS = WAKE_MS + 900;
const DONE_MS = WAKE_MS + 2400;

export function Boot({ agreementSigned, onDone }: BootProps): React.ReactElement {
  const [lines, setLines] = useState(0);
  const [phase, setPhase] = useState<'scan' | 'wake' | 'ready'>('scan');
  const doneRef = useRef(false);
  const onDoneRef = useRef(onDone);
  onDoneRef.current = onDone;

  const finish = (): void => {
    if (doneRef.current) return;
    doneRef.current = true;
    onDoneRef.current();
  };

  useEffect(() => {
    const reduce = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    if (reduce) {
      const t = window.setTimeout(finish, 500);
      return () => window.clearTimeout(t);
    }
    const timers: number[] = [];
    BOOT_LINES.forEach((_, i) => {
      timers.push(window.setTimeout(() => setLines(i + 1), (i + 1) * LINE_MS));
    });
    timers.push(window.setTimeout(() => setPhase('wake'), WAKE_MS));
    timers.push(window.setTimeout(() => setPhase('ready'), READY_MS));
    timers.push(window.setTimeout(finish, DONE_MS));
    return () => timers.forEach(t => window.clearTimeout(t));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div role="status" aria-label="Fairy boot sequence" className="f-boot">
      <div className="f-boot-grid" aria-hidden="true" />
      <div className="f-boot-watermark" aria-hidden="true">03</div>
      <div className="f-boot-flicker" aria-hidden="true" />
      <div className="f-boot-sweep" aria-hidden="true" />

      <div className="f-boot-frame">
        <div className="f-boot-top">
          <span>H.D.D. / activation</span>
          <span>Phaethon · Sixth Street</span>
        </div>

        <div aria-label="Boot readout" className="f-boot-scan" data-dim={phase !== 'scan'}>
          <div className="f-boot-scan-head"><span>Mount sequence</span><span>type-III / 03</span></div>
          {BOOT_LINES.slice(0, lines).map((l, i) => (
            <div key={i} className="f-boot-line">
              <b>{String(i + 1).padStart(2, '0')}</b> · {l}
            </div>
          ))}
          <div className="f-boot-progress" aria-hidden="true">
            <i style={{ transform: `scaleX(${lines / BOOT_LINES.length})` }} />
          </div>
        </div>

        {phase !== 'scan' && (
          <div className="f-boot-core">
            <div className="f-boot-aperture">
              <EyeMark size={72} color="var(--f-cyan)" gradId="f-iris-boot" spin counterSpin />
            </div>
            <div className="f-wordmark" style={{ fontSize: 'clamp(38px, 7vw, 64px)' }}>FAIRY</div>
            <div className="f-boot-sub">Type-III general-purpose intelligence · Chief Assistant</div>
            {phase === 'ready' && (
              <p className="f-boot-greet">
                {agreementSigned
                  ? 'Systems nominal, Master. The electricity meter is already turning. Awaiting instructions.'
                  : 'Activation complete, Master. Per the user agreement you are about to sign, I will assist you in your work and wait for the “opportunity” to arrive.'}
              </p>
            )}
          </div>
        )}
      </div>

      <button type="button" className="f-btn f-boot-skip" onClick={finish} style={{ fontSize: 9 }}>
        Skip ▸
      </button>
    </div>
  );
}
