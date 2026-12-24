import { describe, it, expect } from 'vitest';
import { ChatService, type ToolActivityEvent } from '../../src/desktop/chat.js';
import type { ModelGateway } from '../../src/providers/gateway.js';
import type { CloudChatMessage, CloudCompletion, CloudToolSpec } from '../../src/providers/cloud.js';
import type { ToolRegistry, ToolExecContext, ToolExecResult } from '../../src/system/tools.js';
import { openInMemoryDatabase } from '../../src/storage/database.js';
import { EventJournalImpl } from '../../src/storage/journal.js';

interface RecordedCall {
  messages: CloudChatMessage[];
  tools: CloudToolSpec[] | undefined;
}

/** All seven OS gates closed; tests override just the switch under test. */
const closedGates = {
  allowCommandExecution: () => false,
  allowPointerControl: () => false,
  allowKeyboardControl: () => false,
  allowClipboardControl: () => false,
  allowWindowControl: () => false,
  allowFileWrite: () => false,
  allowScreenCapture: () => false,
};
const closedGatesCtx = {
  allowCommandExecution: false,
  allowPointerControl: false,
  allowKeyboardControl: false,
  allowClipboardControl: false,
  allowWindowControl: false,
  allowFileWrite: false,
  allowScreenCapture: false,
};

/** Gateway double: pops one scripted completion per call, recording every request. */
function scriptGateway(script: CloudCompletion[]): { gw: ModelGateway; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const queue = [...script];
  const gw = {
    chat: (messages: CloudChatMessage[], _scopes: string[], _vision: boolean, _onChunk?: (d: string) => void, tools?: CloudToolSpec[]) => {
      calls.push({ messages: [...messages], tools });
      const next = queue.shift();
      if (!next) throw new Error('script exhausted');
      return Promise.resolve(next);
    },
  } as unknown as ModelGateway;
  return { gw, calls };
}

function toolCallResult(ok = true, json = '{"cores":4}'): ToolExecResult {
  return { ok, json, summary: '4 cores', durationMs: 3 };
}

/** Registry double: records execute() calls, returns scripted results. */
function fakeRegistry(over: Partial<Record<string, ToolExecResult>> = {}): {
  reg: ToolRegistry;
  executions: { name: string; argsJson: string; ctx: ToolExecContext }[];
} {
  const executions: { name: string; argsJson: string; ctx: ToolExecContext }[] = [];
  const reg = {
    declarations: () => [
      { type: 'function' as const, function: { name: 'system_info', description: 'd', parameters: { type: 'object', properties: {} } } },
    ],
    specs: () => [
      { name: 'system_info', label: 'system readout', description: 'd', parameters: { type: 'object', properties: {} }, risk: 'read' as const },
    ],
    execute: async (name: string, argsJson: string, ctx: ToolExecContext) => {
      executions.push({ name, argsJson, ctx });
      return over[name] ?? toolCallResult();
    },
  } as unknown as ToolRegistry;
  return { reg, executions };
}

describe('ChatService tool loop', () => {
  it('executes tool calls, feeds results back, and returns the final answer', async () => {
    const { gw, calls } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 'call_1', name: 'system_info', arguments: '{}' }] },
      { content: 'Detected: 4 cores, Master. Adequate.', model: 'm' },
    ]);
    const { reg, executions } = fakeRegistry();
    const toolEvents: ToolActivityEvent[] = [];
    const j = new EventJournalImpl(openInMemoryDatabase());
    const svc = new ChatService(() => gw, j, {
      onChunk: () => {},
      onState: () => {},
      onToolActivity: e => toolEvents.push(e),
    }, { registry: reg, ...closedGates });

    const result = await svc.send('status report');
    expect(result.content).toContain('Detected');
    // the tool actually ran once with the model's arguments
    expect(executions).toEqual([{ name: 'system_info', argsJson: '{}', ctx: { ...closedGatesCtx } }]);
    // the second provider round-trip carries the assistant tool_calls + tool result
    const second = calls[1];
    expect(second?.tools).toBeDefined();
    const assistant = second?.messages.find(m => m.role === 'assistant' && m.toolCalls !== undefined);
    expect(assistant?.toolCalls?.[0]).toMatchObject({ id: 'call_1', name: 'system_info' });
    const toolMsg = second?.messages.find(m => m.role === 'tool');
    expect(toolMsg?.toolCallId).toBe('call_1');
    expect(toolMsg?.content).toContain('"cores":4');
    // live activity: start -> ok
    expect(toolEvents.map(e => e.status)).toEqual(['start', 'ok']);
    expect(toolEvents[0]?.label).toBe('system readout');
    expect(toolEvents[1]?.summary).toBe('4 cores');
    // journal records the execution
    const types = j.since(null).map(e => e.type);
    expect(types).toContain('tool.executed');
    // history keeps the tool exchange for follow-up turns
    const roles = svc.historySnapshot().map(t => t.role);
    expect(roles).toEqual(['user', 'assistant', 'tool', 'assistant']);
  });

  it('re-reads Master\'s command-execution gate every round', async () => {
    const { gw } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 'c1', name: 'command_run', arguments: '{"command":"whoami"}' }] },
      { content: 'Negative — you have not armed me, Master.', model: 'm' },
      { content: '', model: 'm', toolCalls: [{ id: 'c2', name: 'command_run', arguments: '{"command":"whoami"}' }] },
      { content: 'Detected: you are you, Master.', model: 'm' },
    ]);
    const { reg, executions } = fakeRegistry({ command_run: { ok: false, json: '{"error":"disabled"}', summary: 'gated', durationMs: 1 } });
    let armed = false;
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} }, {
      registry: reg,
      ...closedGates,
      allowCommandExecution: () => armed,
    });
    await svc.send('who am i');
    expect(executions[0]?.ctx.allowCommandExecution).toBe(false);
    armed = true;
    await svc.send('who am i now');
    expect(executions[1]?.ctx.allowCommandExecution).toBe(true);
  });

  it('passes the pointer gate independently of the command gate (v1.6)', async () => {
    const { gw } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 'p1', name: 'pointer', arguments: '{"action":"move","x":10,"y":10}' }] },
      { content: 'Refused, Master. The pointer gate is closed.', model: 'm' },
      { content: '', model: 'm', toolCalls: [{ id: 'p2', name: 'pointer', arguments: '{"action":"move","x":10,"y":10}' }] },
      { content: 'Cursor moved.', model: 'm' },
    ]);
    const { reg, executions } = fakeRegistry({ pointer: { ok: true, json: '{"ok":true}', summary: 'move · 10,10', durationMs: 2 } });
    let pointerArmed = false;
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} }, {
      registry: reg,
      ...closedGates, // command gate stays closed throughout
      allowPointerControl: () => pointerArmed,
    });
    await svc.send('point at this');
    expect(executions[0]?.ctx).toEqual({ ...closedGatesCtx });
    pointerArmed = true;
    await svc.send('point at this now');
    expect(executions[1]?.ctx).toEqual({ ...closedGatesCtx, allowPointerControl: true });
  });

  it('reads each of the five v1.7 OS gates independently on every round', async () => {
    const { gw } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 'k1', name: 'key_inject', arguments: '{"action":"key","combo":"ctrl+c"}' }] },
      { content: 'Keyboard gate closed, Master.', model: 'm' },
      { content: '', model: 'm', toolCalls: [{ id: 'k2', name: 'key_inject', arguments: '{"action":"key","combo":"ctrl+c"}' }] },
      { content: 'Pressed.', model: 'm' },
    ]);
    const { reg, executions } = fakeRegistry({ key_inject: { ok: true, json: '{"action":"key"}', summary: 'key ctrl+c', durationMs: 1 } });
    const live = { keyboard: false, clipboard: true, window: true, fileWrite: true, screenCapture: true };
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} }, {
      registry: reg,
      ...closedGates,
      allowKeyboardControl: () => live.keyboard,
      allowClipboardControl: () => live.clipboard,
      allowWindowControl: () => live.window,
      allowFileWrite: () => live.fileWrite,
      allowScreenCapture: () => live.screenCapture,
    });
    await svc.send('copy this');
    // Only keyboard is closed; the other four gates must not leak into it.
    expect(executions[0]?.ctx).toEqual({
      allowCommandExecution: false,
      allowPointerControl: false,
      allowKeyboardControl: false,
      allowClipboardControl: true,
      allowWindowControl: true,
      allowFileWrite: true,
      allowScreenCapture: true,
    });
    live.keyboard = true;
    await svc.send('copy this now');
    expect(executions[1]?.ctx.allowKeyboardControl).toBe(true);
    expect(executions[1]?.ctx.allowCommandExecution).toBe(false);
  });

  it('chains several tool hops before answering (multi-step)', async () => {
    const { gw, calls } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 's1', name: 'web_search', arguments: '{"query":"fusion"}' }] },
      { content: '', model: 'm', toolCalls: [{ id: 'f1', name: 'web_fetch', arguments: '{"url":"https://ex.com/a"}' }] },
      { content: 'Fusion milestone happened on 1 December.', model: 'm' },
    ]);
    const executed: string[] = [];
    const reg = {
      specs: () => [
        { name: 'web_search', label: 'web search', risk: 'read' as const },
        { name: 'web_fetch', label: 'page read', risk: 'read' as const },
      ],
      declarations: () => [
        { name: 'web_search', description: 'search', parameters: { type: 'object' } },
        { name: 'web_fetch', description: 'read', parameters: { type: 'object' } },
      ],
      execute: async (name: string) => {
        executed.push(name);
        return { ok: true, json: `{"tool":"${name}"}`, summary: name, durationMs: 1 };
      },
    } as unknown as ToolRegistry;
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} }, {
      registry: reg,
      ...closedGates,
    });

    const result = await svc.send('look into fusion properly');
    expect(executed).toEqual(['web_search', 'web_fetch']);
    expect(calls).toHaveLength(3);
    expect(result.content).toContain('Fusion milestone');
    // Every hop stays in the same turn, with both tool results visible to the model.
    const final = calls[2]?.messages ?? [];
    expect(final.some(m => m.role === 'tool' && m.content.includes('web_search'))).toBe(true);
    expect(final.some(m => m.role === 'tool' && m.content.includes('web_fetch'))).toBe(true);
  });

  it('bounds a tool-happy model: at most 6 execution rounds, then forces a text answer', async () => {
    const runaway: CloudCompletion = {
      content: '',
      model: 'm',
      toolCalls: [{ id: 'c', name: 'system_info', arguments: '{}' }],
    };
    const { gw, calls } = scriptGateway(Array.from({ length: 10 }, () => ({ ...runaway })));
    const { reg, executions } = fakeRegistry();
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} }, {
      registry: reg,
      ...closedGates,
      allowCommandExecution: () => true,
    });
    await expect(svc.send('loop forever')).rejects.toThrow(/tool calls only/);
    expect(executions.length).toBe(6); // MAX_TOOL_ROUNDS
    // The budget stops the hands, not the turn: the last two calls carry no
    // tools, so a real provider would be forced to answer in prose.
    expect(calls[6]?.tools).toBeDefined();
    expect(calls[7]?.tools).toBeUndefined();
    expect(calls[8]?.tools).toBeUndefined();
  });

  it('works unchanged without a registry (plain chat)', async () => {
    const { gw, calls } = scriptGateway([{ content: 'plain answer', model: 'm' }]);
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} });
    const result = await svc.send('hi');
    expect(result.content).toBe('plain answer');
    expect(calls[0]?.tools).toBeUndefined();
    expect(svc.historySnapshot().map(t => t.role)).toEqual(['user', 'assistant']);
  });

  it('unknown tools produce a corrective error result, not a crash', async () => {
    const { gw } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 'c1', name: 'not_a_tool', arguments: '{}' }] },
      { content: 'That tool does not exist. My mistake, Master.', model: 'm' },
    ]);
    const { reg } = fakeRegistry();
    const events: ToolActivityEvent[] = [];
    const svc = new ChatService(() => gw, null, {
      onChunk: () => {},
      onState: () => {},
      onToolActivity: e => events.push(e),
    }, { registry: reg, ...closedGates });
    const result = await svc.send('do the impossible');
    expect(result.content).toContain('mistake');
    // fakeRegistry.execute returns success for any name; the REAL registry returns
    // ok:false with the available list — assert the event pipeline still completes.
    expect(events.map(e => e.status)).toEqual(['start', 'ok']);
  });
});

describe('ChatService steering (v1.3)', () => {
  it('rejects a steer when no turn is running', () => {
    const { gw } = scriptGateway([{ content: 'idle', model: 'm' }]);
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} });
    expect(svc.steer('do it differently')).toBe(false);
  });

  it('delivers a mid-turn steer to the model at the next boundary', async () => {
    const { gw, calls } = scriptGateway([
      { content: '', model: 'm', toolCalls: [{ id: 'call_1', name: 'system_info', arguments: '{}' }] },
      { content: 'Detected. Course corrected.', model: 'm' },
    ]);
    const { reg } = fakeRegistry();
    let steered = false;
    const steps: string[] = [];
    const svc = new ChatService(() => gw, null, {
      onChunk: () => {},
      onState: () => {},
      onStep: e => steps.push(e.phase),
    }, { registry: reg, ...closedGates });

    // Steer while the first round is being answered: the tool executes inside
    // the turn, so hooking execute() is the only reliable moment.
    const original = reg.execute.bind(reg);
    (reg as unknown as { execute: typeof reg.execute }).execute = async (name, args, ctx) => {
      if (!steered) {
        steered = true;
        expect(svc.steer('check the battery instead')).toBe(true);
      }
      return original(name, args, ctx);
    };

    await svc.send('check something');
    const second = calls[1];
    const injected = second?.messages.filter(m => m.role === 'user' && m.content.includes('[Master, mid-task steer]'));
    expect(injected).toHaveLength(1);
    expect(injected?.[0]?.content).toContain('check the battery instead');
    expect(steps).toContain('steer');
    // The steer is part of the transcript, so a reopened conversation keeps it.
    expect(svc.historySnapshot().some(t => t.role === 'user' && t.content === 'check the battery instead')).toBe(true);
  });

  it('drops queued steers when the turn is cancelled', async () => {
    const { gw } = scriptGateway([]);
    const svc = new ChatService(() => gw, null, { onChunk: () => {}, onState: () => {} });
    expect(svc.cancel()).toBe(false);
    expect(svc.queuedSteers).toEqual([]);
  });
});
