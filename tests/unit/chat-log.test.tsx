import { describe, it, expect } from 'vitest';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { Chat } from '../../src/desktop/ui/Chat.js';
import { Console } from '../../src/desktop/ui/Console.js';
import type { ChatController } from '../../src/desktop/ui/use-chat.js';
import type { ChatMessageWire, PersistedConfigWire } from '../../src/desktop/bridge.js';

// Regression guard for "her reply is not visible": whatever else changes, both
// sides of the exchange must reach the rendered log.

const config: PersistedConfigWire = {
  cloudProviders: [
    {
      endpointId: 'groq',
      baseUrl: 'https://api.groq.com/openai/v1',
      authHandle: 'h',
      includedCost: true,
      allowedDataScopes: ['public', 'internal'],
      keyPresent: true,
    },
  ],
  allowLocalModels: false,
  activeProviderIds: ['groq'],
  agreementAcceptedAt: '2026-12-12T00:00:00.000Z',
};

function controller(messages: ChatMessageWire[], error: string | null = null): ChatController {
  return {
    messages,
    streaming: false,
    error,
    tools: [],
    conversations: [],
    activeConversationId: '',
    send: async () => {},
    stop: async () => {},
    steer: async () => false,
    steps: [],
    steers: [],
    clear: async () => {},
    refreshConversations: async () => {},
    openConversation: async () => {},
    searchConversations: async () => {},
    deleteConversation: async () => {},
    voiceOn: false,
    voiceSupported: false,
    toggleVoice: () => {},
  };
}

const exchange: ChatMessageWire[] = [
  { id: 'u1', role: 'user', content: 'MASTER_ASKS_SOMETHING' },
  { id: 'a1', role: 'assistant', content: 'FAIRY_ANSWERS_SOMETHING' },
];

describe('chat log visibility', () => {
  it('renders the master turn and her reply in the same log', () => {
    const html = renderToStaticMarkup(
      <Chat chat={controller(exchange)} hasProvider onOpenProviders={() => {}} onSuggestion={() => {}} />,
    );
    expect(html).toContain('MASTER_ASKS_SOMETHING');
    expect(html).toContain('FAIRY_ANSWERS_SOMETHING');
    // Her reply is body text, not just a meta label.
    expect(html).toMatch(/f-msg-body[^>]*>[^<]*FAIRY_ANSWERS_SOMETHING/);
  });

  it('exposes the reply through the console chat section, not only the Chat atom', () => {
    const html = renderToStaticMarkup(
      <Console
        section="chat" onSection={() => {}} onClose={() => {}} state="idle" config={config}
        brokerOnline chat={controller(exchange)} hasProvider onOpenProviders={() => {}} saving={false}
        notice={null}
        onSaveProvider={() => {}} onDeleteProvider={() => {}} onTogglePoolMember={() => {}}
        onToggleCommandExecution={() => {}} onTogglePointerControl={() => {}} onToggleFloatingOrb={() => {}} onSuspend={() => {}} onResume={() => {}}
        theme="dark" accent="fairy" onTheme={() => {}} onAccent={() => {}}
      />,
    );
    expect(html).toContain('FAIRY_ANSWERS_SOMETHING');
  });

  it('shows the failure note alongside the log instead of replacing it', () => {
    const html = renderToStaticMarkup(
      <Chat
        chat={controller(exchange, 'Live route failed (upstream 429).')}
        hasProvider
        onOpenProviders={() => {}}
        onSuggestion={() => {}}
      />,
    );
    expect(html).toContain('FAIRY_ANSWERS_SOMETHING');
    expect(html).toContain('Live route failed');
  });
});
