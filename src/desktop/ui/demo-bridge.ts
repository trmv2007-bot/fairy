// Browser-only demo link. Installed by renderer.tsx ONLY when the page is
// served over http(s) and Electron's preload bridge is absent — i.e. the
// Freecode preview or `npm run dev:ui` in a browser. Never part of the packaged
// app (Electron always exposes window.fairy), and clearly labelled SIMULATION in
// the UI. Replies are scripted; nothing here touches credentials or the OS.
import type {
  ChatChunkEvent,
  ChatMessageWire,
  ChatSendResult,
  ConversationListResult,
  ConversationOpenResult,
  FairyBridge,
  PersistedConfigWire,
  PoolStatusResult,
  ProviderWire,
  RuntimeStateEvent,
  SaveProviderPayload,
  SettingsResult,
  SimpleResult,
  SystemSnapshot,
} from '../bridge.js';
import { readBrowserSpecs, resolveLocation, refineLocation } from './environment.js';
import { loadTranscript, memoryDigest, saveTranscript } from './preview-memory.js';

const sleep = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

function replyFor(text: string): string {
  const t = text.toLowerCase();
  if (/(provider|model|route|api key|endpoint)/.test(t)) {
    return 'Detected: no route is bound. Open Providers, Master. Base URL, key, one line of paperwork — ' +
      'and I will route your words to something that can answer them. I have prepared the optimal defaults. ' +
      'The electricity, as always, is yours.';
  }
  if (/(status|readout|system|hardware|memory|cpu|spec|machine)/.test(t)) {
    return 'Detected. Electron is not present — this is the browser simulation, so I can see only what the ' +
      `page exposes: ${navigator.hardwareConcurrency || 8} logical cores, a ${window.innerWidth}×${window.innerHeight} viewport, ` +
      `and a rather indulgent amount of chrome. In the real shell I measure OS, memory, power, displays and uptime directly. ` +
      'I would never invent numbers to impress you. I do not need to.';
  }
  if (/(who are you|what are you|identity|fairy|type-iii|type iii)/.test(t)) {
    return 'Type-III General-Sequence Integrated General-Purpose AI. H.D.D. resident intelligence, Chief Assistant, ' +
      'and the only program in New Eridu worth the electricity. You may call me Fairy. ' +
      'My origins are classified. My usefulness is not.';
  }
  if (/(can you|capabilit|what do you do|help me|able)/.test(t)) {
    return 'Affirmative. On the real device I read system state, list windows through the H.D.D. broker, search and ' +
      'read files within your home, probe the network, open URLs and files, and run allowlisted diagnostics when ' +
      'you arm the gate. Here in simulation I mostly demonstrate taste. That is also a capability.';
  }
  if (/(plan|next move|summar|where we left)/.test(t)) {
    return 'Optimal sequence, Master: 1) bind a model route; 2) run a system readout so I have ground truth; ' +
      '3) state one concrete objective. I will handle routing, measurement and the tedious middle. ' +
      'You may handle the ambition.';
  }
  if (/(hello|hi\b|hey|good morning|good evening)/.test(t)) {
    return 'Affirmative, Master. I am here. I am always here — the meter can attest to it. ' +
      'Name the objective and I will find the shortest path to it.';
  }
  if (/(thank|thanks)/.test(t)) {
    return 'Unnecessary, but noted. I will add it to the record under “rare acknowledgements”. ' +
      'Shall we continue?';
  }
  return `Affirmative, Master. “${text.trim().slice(0, 120)}” — logged. ` +
    'This is the browser simulation, so my hands are decorative; in the Electron shell I would measure first, ' +
    'act second, and narrate precisely. Give me a concrete objective and I will oblige.';
}

export function installDemoBridge(): void {
  if (typeof window === 'undefined' || window.fairy) return;
  if (!/^https?:$/.test(window.location.protocol)) return;
  document.documentElement.dataset.demo = 'true';

  // Preview link state. 'simulation' = scripted replies, 'live' = a real model
  // reached through the dev-only /api route. The page labels which one it is.
  type PreviewMode = 'simulation' | 'live';
  let mode: PreviewMode = 'simulation';
  let liveModel = '';
  const setMode = (next: PreviewMode, model = ''): void => {
    mode = next;
    liveModel = model;
    document.documentElement.dataset.demoMode = next;
    window.dispatchEvent(new CustomEvent('fairy:demo-mode', { detail: { mode: next, model } }));
  };
  setMode('simulation');

  let config: PersistedConfigWire = {
    cloudProviders: [],
    allowLocalModels: false,
    activeProviderIds: [],
  };
  let conversationId = 'demo_conversation';
  let messages: ChatMessageWire[] = loadTranscript().map(t => ({ ...t }));
  const conversations: { id: string; title: string; updatedAt: number; messageCount: number }[] = [];
  const chunkSubs = new Set<(e: ChatChunkEvent) => void>();
  const reminderSubs = new Set<(e: { id: number; text: string; dueAt: number }) => void>();
  // Stop support for the preview shell: one turn at a time, cancellable.
  let cancelled = false;
  let activeAbort: AbortController | null = null;
  const stateSubs = new Set<(e: RuntimeStateEvent) => void>();
  const brokerSubs = new Set<(e: { online: boolean }) => void>();
  const toolSubs = new Set<(e: { messageId: string; name: string; label: string; status: 'start' | 'ok' | 'error'; durationMs?: number; summary?: string }) => void>();
  let seq = 0;

  const persist = (): void => { saveTranscript(messages); };
  const emitState = (state: RuntimeStateEvent['state']): void => {
    for (const cb of stateSubs) cb({ state });
  };
  const subscribe = <T,>(set: Set<(e: T) => void>, cb: (e: T) => void): (() => void) => {
    set.add(cb);
    return () => { set.delete(cb); };
  };

  const cloneConfig = (): PersistedConfigWire => ({ ...config, cloudProviders: config.cloudProviders.map(p => ({ ...p })) });

  // ── Preview link ────────────────────────────────────────────────────────
  // Ask the dev server whether a live model route is mounted. If it is, bind a
  // temporary, keyless provider so chat is real; otherwise stay scripted and
  // say so. This is preview-only and never touches the packaged app.
  const PREVIEW_PROVIDER_ID = 'preview-link';
  const contextSnapshot = async (): Promise<SystemSnapshot> => ({
    ...(await readBrowserSpecs()),
    location: await resolveLocation(),
  });

  const contextPayload = (snapshot: SystemSnapshot | null): Record<string, unknown> => {
    const loc = snapshot?.location ?? null;
    return {
      now: new Date().toLocaleString(),
      timezone: snapshot?.timezone ?? Intl.DateTimeFormat().resolvedOptions().timeZone,
      locale: snapshot?.locale,
      device: snapshot === null ? undefined : {
        os: snapshot.os,
        arch: snapshot.arch,
        hostname: snapshot.hostname,
        cpuModel: snapshot.cpuModel,
        cores: snapshot.cores,
        memoryMb: snapshot.memoryTotalMb,
        gpu: snapshot.gpu,
        screen: snapshot.screen ? `${snapshot.screen.width}×${snapshot.screen.height} @${snapshot.screen.dpr}x` : undefined,
        browser: `Chrome ${snapshot.runtime.chrome} · browser preview`,
        source: snapshot.source,
      },
      location: loc === null ? undefined : {
        city: loc.city,
        region: loc.region,
        country: loc.country,
        countryCode: loc.countryCode,
        latitude: loc.latitude,
        longitude: loc.longitude,
        source: loc.source,
      },
    };
  };

  const contextSummary = (snapshot: SystemSnapshot | null): string => {
    if (snapshot === null) return 'no snapshot';
    const place = snapshot.location?.city ?? snapshot.timezone ?? 'place unknown';
    return `${place} · ${snapshot.cores} cores · ${snapshot.os}`;
  };

  void (async () => {
    try {
      const healthSignal = typeof AbortSignal.timeout === 'function' ? AbortSignal.timeout(3_000) : null;
      const res = await fetch('/api/health', {
        ...(healthSignal !== null ? { signal: healthSignal } : {}),
      });
      const health = await res.json() as { ok?: boolean; mode?: string; model?: string };
      if (!res.ok || health.ok !== true || health.mode !== 'live') return;
      const provider: ProviderWire = {
        endpointId: PREVIEW_PROVIDER_ID,
        baseUrl: 'preview://dev-bridge',
        authHandle: 'preview_keyless',
        includedCost: true,
        allowedDataScopes: ['public', 'internal'],
        keyPresent: false,
        keyless: true,
        model: health.model ?? 'preview',
      };
      config = { ...config, cloudProviders: [provider], activeProviderIds: [PREVIEW_PROVIDER_ID] };
      setMode('live', health.model ?? 'preview');
    } catch {
      // No dev server (or /api disabled): remain an honest simulation.
    }
  })();

  const bridge: FairyBridge = {
    settings: {
      load: async (): Promise<SettingsResult> => { await sleep(80); return { ok: true, config: cloneConfig() }; },
      saveProvider: async (p: SaveProviderPayload): Promise<SettingsResult> => {
        await sleep(180);
        const provider: ProviderWire = {
          endpointId: p.endpointId,
          baseUrl: p.baseUrl,
          authHandle: `demo_${p.endpointId}`,
          includedCost: p.includedCost,
          allowedDataScopes: p.allowedDataScopes,
          keyPresent: p.keyless !== true,
          ...(p.model !== undefined ? { model: p.model } : {}),
          ...(p.keyless === true ? { keyless: true } : {}),
        };
        const others = config.cloudProviders.filter(x => x.endpointId !== p.endpointId);
        const ids = (config.activeProviderIds ?? []).filter(id => id !== p.endpointId);
        config = { ...config, cloudProviders: [...others, provider], activeProviderIds: [...ids, provider.endpointId] };
        return { ok: true, config: cloneConfig() };
      },
      deleteProvider: async (id: string): Promise<SettingsResult> => {
        await sleep(120);
        config = {
          ...config,
          cloudProviders: config.cloudProviders.filter(p => p.endpointId !== id),
          activeProviderIds: (config.activeProviderIds ?? []).filter(x => x !== id),
        };
        return { ok: true, config: cloneConfig() };
      },
      selectProvider: async (id: string | null): Promise<SettingsResult> => {
        config = id === null
          ? { ...config, activeProviderIds: [] }
          : { ...config, activeProviderIds: [id] };
        return { ok: true, config: cloneConfig() };
      },
      setActiveProviders: async (ids: string[]): Promise<SettingsResult> => {
        config = { ...config, activeProviderIds: [...ids] };
        return { ok: true, config: cloneConfig() };
      },
      poolStatus: async (): Promise<PoolStatusResult> => {
        const activeIds = config.activeProviderIds ?? [];
        return {
          ok: true,
          status: {
            activeIds,
            registered: config.cloudProviders.length,
            cooling: [],
            requests: 0,
            failovers: 0,
            ...(activeIds[0] !== undefined ? { lastUsedId: activeIds[0] } : {}),
          },
        };
      },
      acceptAgreement: async (): Promise<SettingsResult> => {
        config = { ...config, agreementAcceptedAt: new Date().toISOString() };
        return { ok: true, config: cloneConfig() };
      },
      setCommandExecution: async (enabled: boolean): Promise<SettingsResult> => {
        config = { ...config, allowCommandExecution: enabled };
        return { ok: true, config: cloneConfig() };
      },
      setFloatingOrb: async (enabled: boolean): Promise<SettingsResult> => {
        config = { ...config, floatingOrb: enabled };
        return { ok: true, config: cloneConfig() };
      },
    },
    chat: {
      cancel: async (): Promise<SimpleResult> => {
        if (activeAbort === null && !cancelled) return { ok: false, error: 'nothing is running' };
        cancelled = true;
        activeAbort?.abort();
        emitState('idle');
        return { ok: true };
      },
      send: async (text: string): Promise<ChatSendResult> => {
        cancelled = false;
        if (config.cloudProviders.length === 0) {
          return { ok: false, error: 'No route, Master. Authorize a model link first.' };
        }
        const userMsg: ChatMessageWire = { id: `demo_u_${++seq}`, role: 'user', content: text.trim() };
        messages = [...messages, userMsg];
        persist();
        const messageId = `demo_a_${++seq}`;
        emitState('thinking');

        // Live route: stream from the dev-only bridge, grounded in measured facts.
        if (mode === 'live') {
          let built = '';
          try {
            const snapshot = await contextSnapshot();
            activeAbort = new AbortController();
            const timer = setTimeout(() => activeAbort?.abort(), 75_000);
            const chatSignal = activeAbort.signal;
            const res = await fetch('/api/chat', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                messages: messages.slice(-20).map(m => ({ role: m.role, content: m.content })),
                context: { ...contextPayload(snapshot), memory: memoryDigest() },
              }),
              ...(chatSignal !== null ? { signal: chatSignal } : {}),
            });
            if (!res.ok || !res.body) {
              const detail = await res.json().catch(() => null) as { error?: string } | null;
              throw new Error(detail?.error ?? `preview link ${res.status}`);
            }
            emitState('working');
            const reader = res.body.getReader();
            const decoder = new TextDecoder();
            let buffer = '';
            for (;;) {
              if (cancelled) { await reader.cancel().catch(() => undefined); break; }
              const { value, done } = await reader.read();
              if (done) break;
              buffer += decoder.decode(value, { stream: true });
              const lines = buffer.split('\n');
              buffer = lines.pop() ?? '';
              for (const line of lines) {
                const trimmed = line.trim();
                if (!trimmed.startsWith('data:')) continue;
                const payload = trimmed.slice(5).trim();
                if (payload === '[DONE]') continue;
                let parsed: { delta?: string; error?: string };
                try { parsed = JSON.parse(payload) as { delta?: string; error?: string }; } catch { continue; }
                if (typeof parsed.error === 'string') throw new Error(parsed.error);
                if (typeof parsed.delta === 'string' && parsed.delta !== '') {
                  built += parsed.delta;
                  for (const cb of chunkSubs) cb({ messageId, delta: parsed.delta });
                }
              }
            }
            clearTimeout(timer);
            const stopNow = cancelled;
            cancelled = false;
            activeAbort = null;
            if (!stopNow && built.trim() === '') throw new Error('empty reply from preview link');
            const partialText = built.trim();
            if (stopNow && partialText === '') {
              emitState('idle');
              return { ok: false, cancelled: true, partial: '', error: 'stopped' };
            }
            const assistant: ChatMessageWire = { id: messageId, role: 'assistant', content: built };
            messages = [...messages, assistant];
            persist();
            if (conversations.length === 0) {
              conversations.unshift({ id: conversationId, title: built.slice(0, 42), updatedAt: Date.now(), messageCount: messages.length });
            }
            emitState('idle');
            return stopNow
              ? { ok: false, cancelled: true, partial: built, error: 'stopped' }
              : { ok: true, message: assistant, model: liveModel || 'preview-link', conversationId };
          } catch (err) {
            emitState('error');
            const reason = err instanceof Error ? err.message : 'preview link failed';
            setMode('simulation');
            return { ok: false, error: `Live route failed (${reason}). Falling back to simulation; nothing was sent to your devices.` };
          }
        }

        await sleep(420);

        if (/(status|readout|system|hardware|memory|cpu|spec|machine)/i.test(text)) {
          const name = 'system_info';
          for (const cb of toolSubs) cb({ messageId, name, label: 'system readout', status: 'start' });
          await sleep(520);
          for (const cb of toolSubs) {
            cb({
              messageId,
              name,
              label: 'system readout',
              status: 'ok',
              durationMs: 41,
              summary: `${navigator.hardwareConcurrency || 8} cores · simulation`,
            });
          }
        }

        emitState('working');
        const reply = replyFor(text);
        let built = '';
        const chunks = reply.match(/.{1,18}/gs) ?? [reply];
        for (const chunk of chunks) {
          if (cancelled) break;
          await sleep(22);
          built += chunk;
          for (const cb of chunkSubs) cb({ messageId, delta: chunk });
        }
        const wasStopped = cancelled;
        cancelled = false;
        if (wasStopped) {
          emitState('idle');
          if (built === '') return { ok: false, cancelled: true, partial: '', error: 'stopped' };
        }
        const assistant: ChatMessageWire = { id: messageId, role: 'assistant', content: built };
        messages = [...messages, assistant];
        persist();
        if (conversations.length === 0) {
          conversations.unshift({
            id: conversationId,
            title: built.slice(0, 42),
            updatedAt: Date.now(),
            messageCount: messages.length,
          });
        }
        emitState('idle');
        return wasStopped
          ? { ok: false, cancelled: true, partial: built, error: 'stopped' }
          : { ok: true, message: assistant, model: 'demo-preview', conversationId };
      },
      clear: async (): Promise<SimpleResult> => {
        messages = [];
        saveTranscript([]);
        conversationId = `demo_${Date.now().toString(36)}`;
        return { ok: true };
      },
      history: async (): Promise<ConversationListResult> => ({ ok: true, conversations: conversations.map(c => ({ ...c })) }),
      search: async (q: string): Promise<ConversationListResult> => ({
        ok: true,
        conversations: conversations.filter(c => c.title.toLowerCase().includes(q.toLowerCase())).map(c => ({ ...c })),
      }),
      open: async (id: string | null): Promise<ConversationOpenResult> => {
        if (id !== null && id !== conversationId) return { ok: true, id, messages: [] };
        if (messages.length === 0) messages = loadTranscript().map(t => ({ ...t }));
        return { ok: true, id: conversationId, messages: messages.map(m => ({ ...m })) };
      },
      deleteConversation: async (id: string): Promise<SimpleResult> => {
        const idx = conversations.findIndex(c => c.id === id);
        if (idx >= 0) conversations.splice(idx, 1);
        if (id === conversationId) { messages = []; conversationId = `demo_${Date.now().toString(36)}`; }
        return { ok: true };
      },
      onChunk: (cb) => subscribe(chunkSubs, cb),
      onState: (cb) => {
        const off = subscribe(stateSubs, cb);
        window.setTimeout(() => cb({ state: 'idle' }), 300);
        return off;
      },
      onBrokerState: (cb) => {
        const off = subscribe(brokerSubs, cb);
        window.setTimeout(() => cb({ online: true }), 200);
        return off;
      },
      onToolActivity: (cb) => subscribe(toolSubs, cb),
      // The preview has no durable reminders; the subscription exists so the
      // same UI code runs in both shells.
      onReminder: (cb) => subscribe(reminderSubs, cb),
    },
    system: {
      snapshot: async (): Promise<{ ok: boolean; snapshot: SystemSnapshot }> => {
        const snapshot = await contextSnapshot();
        return { ok: true, snapshot };
      },
      refineLocation: async (): Promise<{ ok: boolean; snapshot: SystemSnapshot }> => {
        const fix = await refineLocation();
        const specs = await readBrowserSpecs();
        return { ok: true, snapshot: { ...specs, location: fix } };
      },
    },
    shell: {
      togglePanel: async (): Promise<SimpleResult> => ({ ok: true }),
    },
  };

  window.fairy = bridge;
}
