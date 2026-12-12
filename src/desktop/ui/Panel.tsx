import React, { useEffect } from 'react';

export interface PanelProps {
  open: boolean;
  onClose: () => void;
  children?: React.ReactNode;
}

/**
 * The console sheet (v0.7): a sharp H.D.D. interface sliding over the
 * projection stage, with a dimmed backdrop. Escape closes. The dialog role
 * and "Fairy side panel" label remain the accessibility contract.
 */
export function Panel({ open, onClose, children }: PanelProps): React.ReactElement | null {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent): void => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  if (!open) return null;
  return (
    <>
      <div className="f-backdrop" aria-hidden="true" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label="Fairy side panel" className="f-console">
        {children}
      </aside>
    </>
  );
}
