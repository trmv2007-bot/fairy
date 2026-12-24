import { describe, it, expect, beforeEach, vi } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Stage } from '../../src/desktop/ui/Stage.js';
import { HoloCore } from '../../src/desktop/ui/HoloCore.js';
import { AgreementOverlay } from '../../src/desktop/ui/Agreement.js';
import { Console } from '../../src/desktop/ui/Console.js';
import type { ChatController } from '../../src/desktop/ui/use-chat.js';
import type { PersistedConfigWire } from '../../src/desktop/bridge.js';

const config: PersistedConfigWire = {
  cloudProviders: [
    { endpointId: 'groq', baseUrl: 'https://api.groq.com/openai/v1', authHandle: 'h', includedCost: true, allowedDataScopes: ['public', 'internal'], keyPresent: true },
  ],
  allowLocalModels: false,
  activeProviderIds: ['groq'],
  agreementAcceptedAt: '2026-12-12T00:00:00.000Z',
};

function controller(): ChatController {
  return {
    messages: [], streaming: false, error: null, tools: [],
    conversations: [], activeConversationId: '',
    send: async () => {}, stop: async () => {}, steer: async () => false, steps: [], steers: [],
    clear: async () => {},
    refreshConversations: async () => {}, openConversation: async () => {},
    searchConversations: async () => {}, deleteConversation: async () => {},
    voiceOn: false, voiceSupported: false, toggleVoice: () => {},
  };
}

beforeEach(() => {
  vi.stubGlobal('window', Object.assign(globalThis.window, {
    fairy: {
      system: { snapshot: async () => ({ ok: true, snapshot: null }) },
      settings: { poolStatus: async () => ({ ok: true }) },
    },
  }));
});

describe('v0.7 presence shell', () => {
  it('stage renders the projection sigil, presence panel and ticker', () => {
    const html = renderToStaticMarkup(
      <Stage state="idle" config={config} brokerOnline chat={controller()} onOpen={() => {}} />,
    );
    expect(html).toContain('Fairy projection stage');
    expect(html).toContain('Fairy observes');
    expect(html).toContain('Last transmission');
    expect(html).toContain('Terminal telemetry');
    expect(html).toContain('Inter-Knot wire');
    expect(html).toContain('aria-label="Fairy orb: idle - stage"');
  });

  it('observation is honest when no route exists', () => {
    const html = renderToStaticMarkup(
      <Stage state="idle" config={{ cloudProviders: [], allowLocalModels: false }} brokerOnline={false} chat={controller()} onOpen={() => {}} />,
    );
    expect(html).toContain('No model endpoint is linked');
  });

  it('HoloCore carries a state voice line and the bare sigil control', () => {
    const html = renderToStaticMarkup(<HoloCore state="thinking" onClick={() => {}} />);
    expect(html).toContain('Processing.');
    expect(html).toContain('f-orb-bare');
    expect(html).toContain('f-projection');
  });

  it('agreement keeps the canon quote and one permitted decline', () => {
    const html = renderToStaticMarkup(<AgreementOverlay onSign={() => {}} />);
    expect(html).toContain('According to the user agreement you signed');
    expect(html).toContain('Sign the agreement');
    expect(html).toContain('Decline');
    expect(html).toContain('billed to Master');
  });

  it('console exposes the three rails, one textarea and a heading named Fairy', () => {
    const html = renderToStaticMarkup(
      <Console
        section="chat" onSection={() => {}} onClose={() => {}} state="idle" config={config}
        brokerOnline chat={controller()} hasProvider onOpenProviders={() => {}} saving={false}
        notice={null} onSaveProvider={() => {}} onDeleteProvider={() => {}} onTogglePoolMember={() => {}}
        onToggleCommandExecution={() => {}} onTogglePointerControl={() => {}} onToggleFloatingOrb={() => {}} onSuspend={() => {}} onResume={() => {}}
        theme="dark" accent="fairy" onTheme={() => {}} onAccent={() => {}}
      />,
    );
    expect(html).toContain('Command interface');
    expect(html).toContain('Transmission log');
    expect((html.match(/<textarea/g) ?? []).length).toBe(1);
    expect(html).toContain('aria-label="Command bar"');
    expect(html).toContain('Chat');
    expect(html).toContain('Providers');
    expect(html).toContain('Tests');
  });

  it('testing zone renders with a run control and an honest empty state', () => {
    const html = renderToStaticMarkup(
      <Console
        section="tests" onSection={() => {}} onClose={() => {}} state="idle" config={config}
        brokerOnline chat={controller()} hasProvider onOpenProviders={() => {}} saving={false}
        notice={null} onSaveProvider={() => {}} onDeleteProvider={() => {}} onTogglePoolMember={() => {}}
        onToggleCommandExecution={() => {}} onTogglePointerControl={() => {}} onToggleFloatingOrb={() => {}} onSuspend={() => {}} onResume={() => {}}
        theme="dark" accent="fairy" onTheme={() => {}} onAccent={() => {}}
      />,
    );
    expect(html).toContain('Testing zone');
    expect(html).toContain('Run checks');
    expect(html).toContain('Nothing tested yet');
    expect(html).toContain('Real checks, not a demo');
  });
});
