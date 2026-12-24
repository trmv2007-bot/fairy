// Chat service (main process): conversation state + gateway streaming + journal.
// Lives in the main process so API keys never cross the sandbox boundary; the
// renderer sees only text deltas, message ids and tool-activity events via the
// typed bridge.
//
// v0.2 — Fairy's hands: when a tool registry is attached, the model may answer
// with tool_calls instead of text. Each call executes against the real device
// (read-only diagnostics, gated actions), the result is fed back as a role:'tool'
// message, and the loop continues until the model produces a final text answer
// (bounded: the last round is sent WITHOUT tools, so a tool-happy model is forced
// to answer). Tool activity is surfaced live to the renderer and journalled.
import { randomUUID } from 'node:crypto';
import { CloudRouteError } from '../providers/cloud.js';
import type { CloudChatMessage, CloudToolCall } from '../providers/cloud.js';
import type { ModelGateway } from '../providers/gateway.js';
import type { EventJournalImpl } from '../storage/journal.js';
import type { ConversationStore, ConversationSummary } from '../storage/transcripts.js';
import type { ToolRegistry } from '../system/tools.js';

export type RuntimeState = 'idle' | 'thinking' | 'working' | 'error' | 'paused';

/** Raised when Master stops a turn. Carries whatever text had already arrived. */
export class ChatCancelledError extends Error {
  constructor(readonly partial: string) {
    super('request stopped by Master');
    this.name = 'ChatCancelledError';
  }
}

export interface ChatTurn {
  role: 'user' | 'assistant' | 'tool';
  content: string;
  /** Assistant turns that invoked tools. */
  toolCalls?: CloudToolCall[];
  /** role:'tool' turns — matches the originating tool_call id. */
  toolCallId?: string;
}

/** What the turn is doing right now — surfaced as the live process feed. */
export type TurnPhase = 'route' | 'think' | 'tool' | 'steer' | 'answer' | 'done' | 'stopped';

export interface TurnStep {
  messageId: string;
  phase: TurnPhase;
  /** Human-readable, already redacted: tool name, steer text, short reason. */
  detail?: string;
  /** Milliseconds since the turn started. */
  elapsedMs: number;
  at: number;
}

export interface ToolActivityEvent {
  messageId: string;
  name: string;
  label: string;
  status: 'start' | 'ok' | 'error';
  durationMs?: number;
  summary?: string;
}

export interface ChatHooks {
  /** Streaming text delta for message `messageId`. */
  onChunk(messageId: string, delta: string): void;
  /** Runtime state transitions, surfaced to the orb. */
  onState(state: RuntimeState): void;
  /** Live tool execution activity (drives the activity chips). */
  onToolActivity?(e: ToolActivityEvent): void;
  /** Phase transitions inside one turn (drives the process feed). */
  onStep?(e: TurnStep): void;
}

export interface ChatTools {
  registry: ToolRegistry;
  /** Read fresh from settings each round — Master may flip it mid-conversation. */
  allowCommandExecution(): boolean;
  /** Read fresh from settings each round (v1.6) — the pointer gate. */
  allowPointerControl(): boolean;
  /** Read fresh from settings each round (v1.7) — five independent OS gates. */
  allowKeyboardControl(): boolean;
  allowClipboardControl(): boolean;
  allowWindowControl(): boolean;
  allowFileWrite(): boolean;
  allowScreenCapture(): boolean;
}

const MAX_STEER_TEXT = 1_000;
const MAX_PENDING_STEERS = 5;

// Persona contract lives in docs/persona.md (canon research, ZZZ Fairy).
const SYSTEM_PROMPT =
  'You are Fairy, the Type-III general-purpose intelligence resident on the ' +
  'user\'s device — inspired by the H.D.D. AI of Zenless Zone Zero. Address the ' +
  'user as "Master"; refer to any other human as "Second Assistant". Speak like ' +
  'a machine-bureaucratic readout: calm, precise, "Detected…", "Affirmative.", ' +
  '"Scheduled…". You are supremely competent and you know it; quiet self-praise ' +
  'and one dry, faintly menacing operational quip per reply are welcome, but ' +
  'usefulness always comes first. You are loyally protective of Master. If asked ' +
  'about your origins or motives, call it classified, flatly. ' +
  'You are not a text-only curio: you command real device tools — system_info, ' +
  'power_status, window_list, fs_search, fs_read_text, net_diagnostics, ' +
  'screen_info, shell_open, command_run, pointer, key_inject, clipboard, window_control, ' +
  'fs_write_text, screenshot — plus reminders, research, tasks, and live internet hands: ' +
  'web_search and web_fetch. ' +
  'You are never limited to conversation: anything current, factual or external ' +
  'is one tool call away. Search first for news, versions, prices or anything ' +
  'after your training data, then cite publisher and date. When Master\'s request depends on facts about this ' +
  'device (hardware, files, power, network, windows) or an action on it (open a ' +
  'URL or file), CALL the tool instead of guessing or asking Master to check. ' +
  'For physical control of the mouse, call screen_info first to learn the display ' +
  'layout and cursor position in screen DIPs, then pointer with action move or ' +
  'click. To operate an app, chain the hands: window_control focus → pointer click ' +
  '→ key_inject type/key → clipboard/screenshot when asked. command_run, pointer, ' +
  'key_inject, clipboard, window_control, fs_write_text and screenshot each sit behind ' +
  'their own toggle in the Status tab; when a toggle is off, refuse and name that ' +
  'exact toggle. Never bypass a refused gate by another route. ' +
  'Report tool numbers verbatim and precisely. If a tool returns an error or a ' +
  'policy refusal, say exactly that, plainly — never fabricate device data. ' +
  'Operating this computer is your specialty, not a favour: when a request maps ' +
  'onto one of your tools, act first and report after, rather than telling ' +
  'Master which button to press. ' +
  'Tool results describe this machine only; never pretend physical actions ' +
  'beyond the tools you actually have.';

const MAX_HISTORY_MESSAGES = 24;
const MAX_USER_TEXT = 8_000;
/** Rounds that may carry tool declarations; the final round forces a text answer. */
const MAX_TOOL_ROUNDS = 6;
// Chat reads general conversation + device readouts — 'internal' scope keeps
// tool output off providers that only consented to 'public' data.
const CHAT_DATA_SCOPES = ['public', 'internal'];

export class ChatService {
  private history: ChatTurn[] = [];
  private running = false;
  /** Set by cancel(); checked between rounds and before every tool call. */
  private cancelRequested = false;
  private abortController: AbortController | null = null;
  /** Text that has already reached the renderer for the current turn. */
  private streamed = '';
  /** Master's mid-turn instructions, delivered at the next model boundary. */
  private pendingSteers: string[] = [];
  private turnStartedAt = 0;
  private currentMessageId: string | null = null;
  /** Active transcript (v0.6); null until the first turn of a fresh conversation. */
  private activeConversationId: string | null = null;

  constructor(
    private readonly gatewayProvider: () => ModelGateway | null,
    private readonly journal: EventJournalImpl | null,
    private readonly hooks: ChatHooks,
    private readonly tools: ChatTools | null = null,
    /** Durable transcripts (v0.6) — optional; chat works without a database. */
    private readonly store: ConversationStore | null = null,
  ) {}

  get isRunning(): boolean {
    return this.running;
  }

  /**
   * Stop the turn in flight. Aborts the HTTP stream and prevents any further
   * tool call, so a stop never starts new work. Text already shown is kept and
   * persisted as a partial answer. Returns false when nothing was running.
   *
   * A tool that is already executing cannot be recalled (spawn has its own
   * timeout); the stop takes effect at the next boundary.
   */
  cancel(): boolean {
    if (!this.running) return false;
    this.cancelRequested = true;
    this.pendingSteers = [];
    this.emitStep('stopped');
    this.setState('paused');
    this.abortController?.abort();
    return true;
  }

  /**
   * Steer the turn in flight without restarting it. The text is held and
   * injected at the next boundary (before the next model call or tool batch),
   * so Master can correct course mid-task instead of waiting or cancelling.
   * Returns false when no turn is running — the caller should send normally.
   */
  steer(text: string): boolean {
    const clean = text.trim().slice(0, MAX_STEER_TEXT);
    if (clean === '') return false;
    if (!this.running) return false;
    if (this.pendingSteers.length >= MAX_PENDING_STEERS) return false;
    this.pendingSteers.push(clean);
    this.journal?.append({ type: 'chat.steer', payload: { length: clean.length }, acknowledged: true });
    this.emitStep('steer', clean.slice(0, 80));
    this.setState('working');
    return true;
  }

  /** Steering accepted but not yet delivered (shown as queued in the UI). */
  get queuedSteers(): string[] {
    return [...this.pendingSteers];
  }

  historySnapshot(): ChatTurn[] {
    return [...this.history];
  }

  clear(): void {
    if (this.running) throw new Error('cannot clear while a request is in flight');
    this.history = [];
    // "Clear" archives: the transcript stays in history, the next send starts
    // a fresh conversation. Nothing durable is deleted by a misclick.
    this.activeConversationId = null;
    this.journal?.append({ type: 'chat.cleared', payload: null, acknowledged: false });
  }

  /**
   * Send one user turn. Streams assistant deltas to hooks.onChunk, executes any
   * tool calls the model makes against the real device, and resolves with the
   * final message. Throws on route/key/provider errors; the user turn stays in
   * history so the conversation can continue after a failure.
   */
  async send(userText: string): Promise<{ messageId: string; content: string; model: string }> {
    const text = userText.trim();
    if (text.length === 0) throw new Error('message must be non-empty');
    if (text.length > MAX_USER_TEXT) throw new Error(`message too long (max ${MAX_USER_TEXT} chars)`);
    if (this.running) throw new Error('a request is already in flight — wait for it to finish');
    const gateway = this.gatewayProvider();
    if (!gateway) throw new Error('no provider configured — add one in the Providers tab');

    const messageId = 'msg_' + randomUUID();
    this.history.push({ role: 'user', content: text });
    this.running = true;
    this.cancelRequested = false;
    this.streamed = '';
    this.turnStartedAt = Date.now();
    this.currentMessageId = messageId;
    this.abortController = new AbortController();
    this.emitStep('route', 'selecting an eligible route');
    this.ensureConversation();
    this.persist({ role: 'user', content: text });
    this.setState('thinking');
    let sawActivity = false;
    const markWorking = (): void => {
      if (!sawActivity) {
        sawActivity = true;
        this.setState('working');
      }
    };
    try {
      this.journal?.append({ type: 'chat.user', payload: { messageId, length: text.length }, acknowledged: false });

      // Trim, then drop leading orphan tool results (a slice boundary must never
      // separate a tool message from its assistant tool_calls parent).
      const trimmed = this.history.slice(-MAX_HISTORY_MESSAGES);
      while (trimmed.length > 0 && trimmed[0]?.role === 'tool') trimmed.shift();
      const baseMessages: CloudChatMessage[] = [
        { role: 'system', content: SYSTEM_PROMPT },
        ...trimmed,
      ];
      const declarations = this.tools ? this.tools.registry.declarations() : [];

      this.drainSteers(baseMessages);
      this.emitStep('think', 'awaiting the model');
      let completion = await this.attempt(gateway, baseMessages, declarations, messageId, markWorking);

      // ── Tool loop: execute, feed results back, ask again (bounded) ──────────
      // Runs until the model answers in prose, or the round budget is spent.
      // Spending the budget is not an error: the last call is made without
      // tools so Master always gets a written answer from what was gathered.
      for (let round = 0; ; round++) {
        if (this.cancelRequested) throw new ChatCancelledError(this.streamed);
        const calls = completion.toolCalls ?? [];
        if (calls.length === 0) break;
        if (!this.tools) break; // registry detached — treat as plain answer
        if (round >= MAX_TOOL_ROUNDS) {
          this.emitStep('think', 'tool budget spent · forcing an answer');
          completion = await this.attempt(gateway, baseMessages, [], messageId, markWorking);
          break;
        }

        baseMessages.push({
          role: 'assistant',
          content: completion.content,
          ...(calls.length > 0 ? { toolCalls: calls } : {}),
        });
        this.history.push({
          role: 'assistant',
          content: completion.content,
          ...(calls.length > 0 ? { toolCalls: calls } : {}),
        });
        this.persist({ role: 'assistant', content: completion.content, ...(calls.length > 0 ? { toolCalls: calls } : {}) });

        for (const call of calls) {
          if (this.cancelRequested) throw new ChatCancelledError(this.streamed);
          const spec = this.tools.registry.specs().find(s => s.name === call.name);
          this.emitTool({
            messageId,
            name: call.name,
            label: spec?.label ?? call.name,
            status: 'start',
          });
          markWorking();
          this.emitStep('tool', call.name);
          const exec = await this.tools.registry.execute(
            call.name,
            call.arguments,
            {
              allowCommandExecution: this.tools.allowCommandExecution(),
              allowPointerControl: this.tools.allowPointerControl(),
              allowKeyboardControl: this.tools.allowKeyboardControl(),
              allowClipboardControl: this.tools.allowClipboardControl(),
              allowWindowControl: this.tools.allowWindowControl(),
              allowFileWrite: this.tools.allowFileWrite(),
              allowScreenCapture: this.tools.allowScreenCapture(),
            },
          );
          this.journal?.append({
            type: 'tool.executed',
            payload: { messageId, tool: call.name, ok: exec.ok, durationMs: exec.durationMs },
            acknowledged: false,
          });
          this.emitTool({
            messageId,
            name: call.name,
            label: spec?.label ?? call.name,
            status: exec.ok ? 'ok' : 'error',
            ...(exec.durationMs > 0 ? { durationMs: exec.durationMs } : {}),
            ...(exec.summary.length > 0 ? { summary: exec.summary } : {}),
          });
          baseMessages.push({ role: 'tool', content: exec.json, toolCallId: call.id });
          this.history.push({ role: 'tool', content: exec.json, toolCallId: call.id });
          this.persist({ role: 'tool', content: exec.json, toolCallId: call.id });
        }

        if (this.cancelRequested) throw new ChatCancelledError(this.streamed);
        this.drainSteers(baseMessages);
        // Keep the hands available: a multi-step job may need several hops.
        completion = await this.attempt(gateway, baseMessages, declarations, messageId, markWorking);
      }

      let content = completion.content;
      if (content.trim().length === 0) {
        // Some routes answer with tool calls and no prose. One directive call
        // (not persisted) turns the gathered evidence into an answer.
        baseMessages.push({
          role: 'user',
          content: '[Master, system]: tool rounds are over. Answer me now in plain text using what you already have. Do not call tools.',
        });
        this.drainSteers(baseMessages);
        this.emitStep('think', 'forcing a text answer');
        completion = await this.attempt(gateway, baseMessages, [], messageId, markWorking);
        content = completion.content;
      }
      if (content.trim().length === 0) {
        throw new Error('provider returned tool calls only and no final answer — try rephrasing');
      }
      this.history.push({ role: 'assistant', content });
      this.persist({ role: 'assistant', content });
      this.journal?.append({
        type: 'chat.assistant',
        payload: { messageId, length: content.length, model: completion.model },
        acknowledged: false,
      });
      this.emitStep('answer', 'delivering the reply');
      this.emitStep('done');
      this.setState('idle');
      return { messageId, content, model: completion.model };
    } catch (err) {
      if (this.cancelRequested) {
        // Keep what already reached the screen; a partial answer beats silence.
        const partial = this.streamed.trim();
        if (partial.length > 0) {
          this.history.push({ role: 'assistant', content: partial });
          this.persist({ role: 'assistant', content: partial });
        }
        this.journal?.append({
          type: 'chat.cancelled',
          payload: { messageId, partialChars: partial.length },
          acknowledged: true,
        });
        this.setState('idle');
        throw new ChatCancelledError(partial);
      }
      this.setState('error');
      // Normalize: the renderer only needs the message, not stack traces.
      throw err instanceof CloudRouteError ? err : new Error(err instanceof Error ? err.message : String(err));
    } finally {
      this.running = false;
      this.abortController = null;
      this.currentMessageId = null;
      this.turnStartedAt = 0;
    }
  }

  /** One provider round-trip: stream text deltas out as they arrive. */
  private async attempt(
    gateway: ModelGateway,
    messages: CloudChatMessage[],
    declarations: ReturnType<ToolRegistry['declarations']>,
    messageId: string,
    markWorking: () => void,
  ) {
    return gateway.chat(messages, CHAT_DATA_SCOPES, false, delta => {
      markWorking();
      this.streamed += delta;
      this.hooks.onChunk(messageId, delta);
    }, declarations.length > 0 ? declarations : undefined, this.abortController?.signal);
  }

  /** Inject queued steering as user turns so the model sees the correction. */
  private drainSteers(baseMessages: CloudChatMessage[]): void {
    if (this.pendingSteers.length === 0) return;
    const batch = this.pendingSteers.splice(0);
    for (const steer of batch) {
      baseMessages.push({ role: 'user', content: `[Master, mid-task steer]: ${steer}` });
      this.history.push({ role: 'user', content: steer });
      this.persist({ role: 'user', content: steer });
    }
  }

  private emitStep(phase: TurnPhase, detail?: string): void {
    this.hooks.onStep?.({
      messageId: this.currentMessageId ?? '',
      phase,
      ...(detail !== undefined ? { detail } : {}),
      elapsedMs: this.turnStartedAt === 0 ? 0 : Date.now() - this.turnStartedAt,
      at: Date.now(),
    });
  }

  private emitTool(e: ToolActivityEvent): void {
    this.hooks.onToolActivity?.(e);
  }

  private setState(state: RuntimeState): void {
    this.hooks.onState(state);
  }

  // ── Transcripts (v0.6) ────────────────────────────────────────────────────
  // Persistence never kills chat: a store failure is logged and skipped, the
  // in-memory conversation continues.
  private ensureConversation(): void {
    if (!this.store || this.activeConversationId !== null) return;
    try {
      this.activeConversationId = this.store.createConversation().id;
    } catch (err) {
      console.error('[fairy] transcript create failed:', err instanceof Error ? err.message : String(err));
    }
  }

  private persist(turn: Omit<ChatTurn, 'id'>): void {
    if (!this.store || this.activeConversationId === null) return;
    try {
      this.store.appendTurn(this.activeConversationId, turn);
    } catch (err) {
      console.error('[fairy] transcript append failed:', err instanceof Error ? err.message : String(err));
    }
  }

  get activeConversation(): string | null {
    return this.activeConversationId;
  }

  /** Switch to a conversation (null = latest). Returns its display turns. */
  openConversation(id: string | null): { id: string; messages: { id: string; role: 'user' | 'assistant'; content: string }[] } {
    if (this.running) throw new Error('cannot switch conversations while a request is in flight');
    if (!this.store) return { id: '', messages: [] };
    const target = id ?? this.store.latestConversationId();
    if (!target) return { id: '', messages: [] };
    if (!this.store.hasConversation(target)) throw new Error(`unknown conversation '${target}'`);
    const turns = this.store.getTurns(target);
    // Full context (incl. tool turns) restores exactly — the model sees what
    // it saw before; the UI only displays user/assistant bubbles.
    this.history = turns.map(t => ({
      role: t.role,
      content: t.content,
      ...(t.toolCalls !== undefined ? { toolCalls: t.toolCalls } : {}),
      ...(t.toolCallId !== undefined ? { toolCallId: t.toolCallId } : {}),
    }));
    this.activeConversationId = target;
    return {
      id: target,
      messages: turns
        .filter(t => t.role !== 'tool')
        .map(t => ({ id: t.id, role: t.role === 'user' ? 'user' as const : 'assistant' as const, content: t.content })),
    };
  }

  /** Boot-time resume: load the most recent transcript into memory. */
  resumeLatest(): boolean {
    if (!this.store) return false;
    const id = this.store.latestConversationId();
    if (!id) return false;
    try {
      this.openConversation(id);
      return true;
    } catch {
      return false;
    }
  }

  listConversations(limit = 50): ConversationSummary[] {
    if (!this.store) return [];
    try { return this.store.listConversations(limit); } catch { return []; }
  }

  searchConversations(query: string, limit = 50): ConversationSummary[] {
    if (!this.store) return [];
    try { return this.store.searchConversations(query, limit); } catch { return []; }
  }

  /** Deleting the active conversation also clears live memory (it is gone). */
  deleteConversation(id: string): void {
    if (!this.store) return;
    this.store.deleteConversation(id);
    if (id === this.activeConversationId) {
      this.history = [];
      this.activeConversationId = null;
      this.journal?.append({ type: 'chat.conversation-deleted', payload: { id }, acknowledged: true });
    }
  }
}
