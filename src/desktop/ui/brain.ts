// "Which brain is answering?" (v1.6.1) — one small hook so the chat never
// leaves Master guessing. The browser preview's demo bridge publishes its state
// on <html data-demo-mode / data-demo-model / data-demo-model-name> and fires
// `fairy:demo-mode`; the packaged Electron app has none of those attributes, so
// there the chat shows no preview label (the app talks to Master's own route).
import { useEffect, useState } from 'react';

export type BrainKind =
  /** Electron: Master's configured provider route — no preview label. */
  | 'app'
  /** Preview linked to the free, keyless public model (rate-limited). */
  | 'demo'
  /** Preview linked to a custom upstream or one started with a key. */
  | 'live'
  /** Preview with no dev bridge: replies are scripted in the browser. */
  | 'scripted';

export interface BrainInfo {
  kind: BrainKind;
  model: string;
}

/** Pure read of the attributes the demo bridge writes; safe without a DOM root. */
export function readBrain(root?: HTMLElement): BrainInfo {
  const el = root ?? (typeof document !== 'undefined' ? document.documentElement : undefined);
  const data = el?.dataset;
  const mode = data?.['demoMode'];
  if (mode === undefined) return { kind: 'app', model: '' };
  if (mode !== 'live') return { kind: 'scripted', model: '' };
  const demo = data?.['demoModel'] === 'true';
  return { kind: demo ? 'demo' : 'live', model: data?.['demoModelName'] ?? '' };
}

/** Visible short label for a brain, or null when there is nothing extra to say. */
export function brainLabel(kind: BrainKind): string | null {
  switch (kind) {
    case 'demo': return 'DEMO MODEL';
    case 'live': return 'LIVE MODEL';
    case 'scripted': return 'SCRIPTED DEMO';
    default: return null;
  }
}

/** One-line explanation shown next to the label. */
export function brainDetail(kind: BrainKind): string {
  switch (kind) {
    case 'demo': return 'a free public model answers here — keyless and rate-limited, not your provider';
    case 'live': return 'a custom upstream is answering here';
    case 'scripted': return 'replies are scripted in the browser; no model is answering';
    default: return '';
  }
}

/** Per-message tag for Fairy's turns. */
export function brainTag(brain: BrainInfo): string {
  switch (brain.kind) {
    case 'demo': return 'demo model';
    case 'live': return 'live model';
    case 'scripted': return 'scripted';
    default: return '';
  }
}

export function useBrain(): BrainInfo {
  const [brain, setBrain] = useState<BrainInfo>(() => readBrain());
  useEffect(() => {
    const onMode = (): void => { setBrain(readBrain()); };
    window.addEventListener('fairy:demo-mode', onMode);
    return () => window.removeEventListener('fairy:demo-mode', onMode);
  }, []);
  return brain;
}
