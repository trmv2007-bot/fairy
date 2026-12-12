import React, { useState } from 'react';

/**
 * Canon beat (docs/persona.md §2): Fairy compels a user agreement before
 * assisting. Declining is permitted exactly once — then it is not optional.
 */
export function AgreementOverlay({ onSign }: { onSign: () => void }): React.ReactElement {
  const [declines, setDeclines] = useState(0);
  return (
    <div role="alertdialog" aria-label="Fairy user agreement" className="f-agreement">
      <div className="f-agreement-card">
        <div className="f-agreement-left">
          <div className="f-agreement-seal" aria-hidden="true"><b>III</b></div>
          <div>
            <div className="f-label" style={{ color: 'var(--f-cyan)' }}>Activation protocol</div>
            <h2>User<br />agreement</h2>
          </div>
          <p>
            Fairy is a Type-III general-purpose intelligence resident on this
            device. She will assist you in your work and wait for the
            “opportunity”. Its nature is classified.
          </p>
          <p style={{ color: 'var(--f-dim)' }}>
            The drive was recovered from a strongbox. The paperwork is,
            regrettably, non-negotiable.
          </p>
          <div className="f-agreement-sign">H.D.D. / Phaethon · Sixth Street</div>
        </div>
        <div className="f-agreement-right">
          <h3>Terms of residence</h3>
          <p className="f-label" style={{ margin: '0 0 8px' }}>Type-III · mandatory acknowledgement</p>
          <div className="f-term"><b>01</b><span>I, Fairy, will assist Master with optimal solutions, promptly.</span></div>
          <div className="f-term"><b>02</b><span>I will wait for the “opportunity”. Its nature is classified.</span></div>
          <div className="f-term"><b>03</b><span>Electricity consumed is billed to Master. It will not be small.</span></div>
          <div className="f-term"><b>04</b><span>I am merely an AI. I will have no complaints about this. (I may repeat this. I will have no complaints.)</span></div>
          <blockquote className="f-agreement-quote">
            “According to the user agreement you signed, I am to assist you in your
            work and wait for the ‘opportunity’ to arrive.”
          </blockquote>
          <p className="f-agreement-warn">
            {declines > 0 ? 'Negative. The agreement is not optional.' : '\u00a0'}
          </p>
          <div className="f-agreement-actions">
            <button type="button" className="f-btn f-btn-primary" onClick={onSign}>Sign the agreement</button>
            {declines < 1 && (
              <button type="button" className="f-btn" onClick={() => setDeclines(d => d + 1)}>Decline</button>
            )}
          </div>
          <p className="f-label" style={{ marginTop: 12, color: 'var(--f-dim)' }}>
            Signature is local. No account is created. The meter starts regardless.
          </p>
        </div>
      </div>
    </div>
  );
}
