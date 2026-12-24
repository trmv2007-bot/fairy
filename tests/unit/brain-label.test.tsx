// v1.6.1 "Which brain is answering?" — the chat labels the browser preview's
// model plainly: DEMO MODEL for the free keyless public model, LIVE MODEL for a
// custom upstream, SCRIPTED DEMO when no dev bridge is present, and nothing at
// all in the packaged Electron app (its route is Master's own).
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createRoot, type Root } from 'react-dom/client';
import { act } from 'react';
import { Chat } from '../../src/desktop/ui/Chat.js';
import { brainDetail, brainLabel, brainTag, readBrain } from '../../src/desktop/ui/brain.js';
import type { ChatController } from '../../src/desktop/ui/use-chat.js';
import type { ChatMessageWire } from '../../src/desktop/bridge.js';
import { previewBrain } from '../../server/preview-api.mjs';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const exchange: ChatMessageWire[] = [
  { id: 'u1', role: 'user', content: 'MASTER_ASKS' },
  { id: 'a1', role: 'assistant', content: 'FAIRY_ANSWERS' },
];

function controller(messages: ChatMessageWire[]): ChatController {
  return {
    messages, streaming: false, error: null, tools: [], conversations: [], activeConversationId: '',
    send: async () => {}, stop: async () => {}, steer: async () => false,
    steps: [], steers: [],
    clear: async () => {}, refreshConversations: async () => {}, openConversation: async () => {},
    searchConversations: async () => {}, deleteConversation: async () => {},
    voiceOn: false, voiceSupported: false, toggleVoice: () => {},
  };
}

const renderChat = (messages: ChatMessageWire[] = exchange): string =>
  renderToStaticMarkup(<Chat chat={controller(messages)} hasProvider onOpenProviders={() => {}} onSuggestion={() => {}} />);

function setPreview(mode: string | undefined, demo?: boolean, model?: string): void {
  const d = document.documentElement.dataset;
  if (mode === undefined) delete d.demoMode; else d.demoMode = mode;
  if (demo === undefined) delete d.demoModel; else d.demoModel = demo ? 'true' : 'false';
  if (model === undefined) delete d.demoModelName; else d.demoModelName = model;
}

describe('previewBrain (dev bridge truth)', () => {
  it('calls the default keyless public upstream a demo model', () => {
    expect(previewBrain({})).toMatchObject({ model: 'openai', key: '', demoModel: true });
    expect(previewBrain({ FAIRY_PREVIEW_API_KEY: '   ' }).demoModel).toBe(true);
    // an explicitly set default URL is still the demo upstream
    expect(previewBrain({ FAIRY_PREVIEW_LLM_URL: 'https://text.pollinations.ai/openai' }).demoModel).toBe(true);
  });

  it('does not call a keyed or custom upstream a demo model', () => {
    expect(previewBrain({ FAIRY_PREVIEW_API_KEY: 'sk-test' }).demoModel).toBe(false);
    expect(previewBrain({ FAIRY_PREVIEW_LLM_URL: 'https://models.example.com/v1', FAIRY_PREVIEW_MODEL: 'house-model' }))
      .toMatchObject({ model: 'house-model', demoModel: false });
    expect(previewBrain({ FAIRY_PREVIEW_API_KEY: 'sk-test', FAIRY_PREVIEW_MODEL: 'gpt-x' }))
      .toMatchObject({ model: 'gpt-x', key: 'sk-test', demoModel: false });
  });
});

describe('readBrain / labels', () => {
  it('reads the demo bridge attributes and ignores everything else', () => {
    const el = document.createElement('div');
    expect(readBrain(el)).toEqual({ kind: 'app', model: '' }); // no attributes: Electron
    el.dataset['demoMode'] = 'simulation';
    expect(readBrain(el)).toEqual({ kind: 'scripted', model: '' });
    el.dataset['demoMode'] = 'live';
    el.dataset['demoModel'] = 'false';
    el.dataset['demoModelName'] = 'house-model';
    expect(readBrain(el)).toEqual({ kind: 'live', model: 'house-model' });
    el.dataset['demoModel'] = 'true';
    expect(readBrain(el)).toEqual({ kind: 'demo', model: 'house-model' });
    // a scripted page never claims a model, even if stale attributes linger
    el.dataset['demoMode'] = 'simulation';
    expect(readBrain(el)).toEqual({ kind: 'scripted', model: '' });
  });

  it('maps each kind to a visible label, detail and per-message tag', () => {
    expect(brainLabel('demo')).toBe('DEMO MODEL');
    expect(brainLabel('live')).toBe('LIVE MODEL');
    expect(brainLabel('scripted')).toBe('SCRIPTED DEMO');
    expect(brainLabel('app')).toBeNull();
    expect(brainDetail('demo')).toContain('free public model');
    expect(brainDetail('demo')).toContain('not your provider');
    expect(brainDetail('scripted')).toContain('no model');
    expect(brainDetail('app')).toBe('');
    expect(brainTag({ kind: 'demo', model: 'openai' })).toBe('demo model');
    expect(brainTag({ kind: 'live', model: 'x' })).toBe('live model');
    expect(brainTag({ kind: 'scripted', model: '' })).toBe('scripted');
    expect(brainTag({ kind: 'app', model: '' })).toBe('');
  });
});

describe('chat brain label', () => {
  afterEach(() => { setPreview(undefined, undefined, undefined); });

  it('Electron (no demo bridge): no preview label anywhere in the log', () => {
    setPreview(undefined, undefined, undefined);
    const html = renderChat();
    expect(html).toContain('FAIRY_ANSWERS');
    expect(html).not.toContain('DEMO MODEL');
    expect(html).not.toContain('f-brain');
    expect(html).not.toContain('f-msg-brain');
  });

  it('free keyless preview: header pill says DEMO MODEL and every Fairy turn is tagged', () => {
    setPreview('live', true, 'openai');
    const html = renderChat();
    expect(html).toContain('data-brain="demo"');
    expect(html).toMatch(/f-brain"[^>]*>.*<b>DEMO MODEL<\/b><span>free public model<\/span>/);
    expect(html).toContain('aria-label="DEMO MODEL — a free public model answers here');
    // Exactly one tag — on Fairy's turn, not on Master's echo.
    expect(html.match(/class="f-msg-brain"/g) ?? []).toHaveLength(1);
    expect(html).toMatch(/<b>Fairy<\/b>[\s\S]*?<span class="f-msg-brain" data-brain="demo">demo model<\/span>/);
    // The old generic wording must not appear while the demo brain answers.
    expect(html).not.toContain('LIVE MODEL');
    expect(html).not.toContain('SCRIPTED DEMO');
  });

  it('preview with a key or custom upstream: LIVE MODEL with its name, no demo wording', () => {
    setPreview('live', false, 'house-model');
    const html = renderChat();
    expect(html).toMatch(/<b>LIVE MODEL<\/b><span>house-model<\/span>/);
    expect(html).toContain('<span class="f-msg-brain" data-brain="live">live model</span>');
    expect(html).not.toContain('DEMO MODEL');
    expect(html).not.toContain('demo model');
  });

  it('preview without the dev bridge: SCRIPTED DEMO, and no model is claimed', () => {
    setPreview('simulation', undefined, undefined);
    const html = renderChat();
    expect(html).toMatch(/<b>SCRIPTED DEMO<\/b><span>no model<\/span>/);
    expect(html).toContain('<span class="f-msg-brain" data-brain="scripted">scripted</span>');
    expect(html).not.toMatch(/DEMO MODEL<\/b><span>free public model/);
  });

  it('empty state (no provider) is honest too: unbound in Electron, labeled in the demo link', () => {
    setPreview(undefined, undefined, undefined);
    const electron = renderToStaticMarkup(
      <Chat chat={controller([])} hasProvider={false} onOpenProviders={() => {}} onSuggestion={() => {}} />,
    );
    expect(electron).toContain('No route, Master.');
    expect(electron).not.toContain('DEMO MODEL');
    // In the demo link a provider is bound, so the empty state is the idle quip — still labeled.
    setPreview('live', true, 'openai');
    const demo = renderChat([]);
    expect(demo).toContain('Awaiting instructions, Master.');
    expect(demo).toContain('<b>DEMO MODEL</b>');
  });
});

describe('chat brain label updates live', () => {
  let host: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    // jsdom has no layout, so scrollIntoView is missing; Chat calls it on every update.
    Object.defineProperty(Element.prototype, 'scrollIntoView', { value: () => {}, configurable: true, writable: true });
    host = document.createElement('div');
    document.body.appendChild(host);
    root = createRoot(host);
    setPreview('simulation', undefined, undefined);
  });

  afterEach(() => {
    act(() => { root.unmount(); });
    host.remove();
    setPreview(undefined, undefined, undefined);
  });

  it('switches from SCRIPTED DEMO to DEMO MODEL when the bridge links to the live upstream', () => {
    act(() => {
      root.render(<Chat chat={controller(exchange)} hasProvider onOpenProviders={() => {}} onSuggestion={() => {}} />);
    });
    expect(host.textContent).toContain('SCRIPTED DEMO');
    expect(host.textContent).not.toContain('DEMO MODEL');

    // The demo bridge finishes its /api/health check and announces the change.
    act(() => {
      setPreview('live', true, 'openai');
      window.dispatchEvent(new CustomEvent('fairy:demo-mode', { detail: { mode: 'live', model: 'openai', demoModel: true } }));
    });
    expect(host.textContent).toContain('DEMO MODEL');
    expect(host.textContent).toContain('free public model');
    expect(host.querySelectorAll('.f-msg-brain')).toHaveLength(1);
    expect(host.querySelector('.f-msg-brain')?.textContent).toBe('demo model');
    expect(host.textContent).not.toContain('SCRIPTED DEMO');
  });

  it('ignores unrelated events and falls back to LIVE MODEL when the linked upstream is keyed', () => {
    act(() => {
      root.render(<Chat chat={controller(exchange)} hasProvider onOpenProviders={() => {}} onSuggestion={() => {}} />);
    });
    act(() => { window.dispatchEvent(new Event('resize')); });
    expect(host.textContent).toContain('SCRIPTED DEMO');

    act(() => {
      setPreview('live', false, 'gpt-x');
      window.dispatchEvent(new CustomEvent('fairy:demo-mode', { detail: { mode: 'live', model: 'gpt-x', demoModel: false } }));
    });
    expect(host.textContent).toContain('LIVE MODEL');
    expect(host.textContent).toContain('gpt-x');
    expect(host.querySelector('.f-msg-brain')?.textContent).toBe('live model');
  });
});
