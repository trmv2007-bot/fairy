// Shared IPC contract between the Electron main process and the renderer.
// Types only — imported by preload (type-only, erased at runtime) and the UI.
// The renderer has NO Node access: everything it can do is listed here.
import type { ToolActivityEvent, TurnStep } from './chat.js';
import type { SystemSnapshot } from '../system/tools.js';
import type { PointerButton } from '../system/pointer.js';

export type { ToolActivityEvent, TurnStep, SystemSnapshot };

/** Overlay-only effect messages (v1.6): the cursor window plays one click pulse. */
export interface PointerEffectEvent {
  type: 'pulse';
  button: PointerButton;
}

export interface ProviderWire {
  endpointId: string;
  baseUrl: string;
  authHandle: string; // opaque handle — raw keys never cross this bridge
  includedCost: boolean;
  allowedDataScopes: string[];
  model?: string;
  supportsVision?: boolean;
  /** Local keyless endpoint (Ollama) — no credential exists or is needed. */
  keyless?: boolean;
  /** true when a key for this handle is present in the session vault */
  keyPresent: boolean;
}

export interface PersistedConfigWire {
  cloudProviders: ProviderWire[];
  selectedProviderId?: string;
  /** Effective key-pool member ids (explicit pool, else legacy selection). */
  activeProviderIds?: string[];
  allowLocalModels: boolean;
  /** ISO timestamp of the user-agreement signing; absent until the user signs. */
  agreementAcceptedAt?: string;
  /** Master's opt-in for the command_run tool; absent = off. */
  allowCommandExecution?: boolean;
  /** Master's opt-in for the pointer tool (v1.6); absent = off. */
  allowPointerControl?: boolean;
  /** v1.7 OS control gates; absent = off. */
  allowKeyboardControl?: boolean;
  allowClipboardControl?: boolean;
  allowWindowControl?: boolean;
  allowFileWrite?: boolean;
  allowScreenCapture?: boolean;
  /** Body (v1.7): launch at OS login; absent = off. */
  launchAtLogin?: boolean;
  /** Floating orb widget enabled; absent = off. */
  floatingOrb?: boolean;
}

/** Independent v1.7 OS-control gates toggled through one journalled IPC call. */
export type OsGateKey =
  | 'allowKeyboardControl'
  | 'allowClipboardControl'
  | 'allowWindowControl'
  | 'allowFileWrite'
  | 'allowScreenCapture';

export interface SaveProviderPayload {
  endpointId: string;
  baseUrl: string;
  /** Present only when adding/replacing a key. Vaulted in the main process, never persisted. */
  apiKey?: string;
  model?: string;
  includedCost: boolean;
  allowedDataScopes: string[];
  /** Local keyless endpoint — saved without a key (loopback/private hosts only). */
  keyless?: boolean;
}

export interface SettingsResult {
  ok: boolean;
  error?: string;
  config?: PersistedConfigWire;
}

// ── Key pool (v0.4) ─────────────────────────────────────────────────────────

/** Live routing state of the key pool — measured in the main process. */
export interface PoolStatusWire {
  activeIds: string[];
  registered: number;
  lastUsedId?: string;
  cooling: { id: string; untilMs: number; reason: string }[];
  requests: number;
  failovers: number;
}

export interface PoolStatusResult {
  ok: boolean;
  error?: string;
  status?: PoolStatusWire;
}

export interface SystemSnapshotResult {
  ok: boolean;
  error?: string;
  snapshot?: SystemSnapshot;
}

// ── Chat ────────────────────────────────────────────────────────────────────

export interface ChatMessageWire {
  id: string;
  role: 'user' | 'assistant';
  content: string;
}

// ── Conversation transcripts (v0.6) ────────────────────────────────────────

export interface ConversationWire {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
}

export interface ConversationListResult {
  ok: boolean;
  error?: string;
  conversations?: ConversationWire[];
}

export interface ConversationOpenResult {
  ok: boolean;
  error?: string;
  /** Active conversation id after the open ('' when the store is empty). */
  id?: string;
  messages?: ChatMessageWire[];
}

export interface ChatChunkEvent {
  messageId: string;
  delta: string;
}

export interface RuntimeStateEvent {
  state: 'idle' | 'thinking' | 'working' | 'error' | 'paused';
}

export interface BrokerStateEvent {
  online: boolean;
}

export interface ChatSendResult {
  ok: boolean;
  error?: string;
  /** Final assistant message (absent on error). */
  message?: ChatMessageWire;
  model?: string;
  /** Transcript the exchange landed in (v0.6) — '' when persistence is off. */
  conversationId?: string;
  /** Master stopped the turn; `partial` is the text that had already arrived. */
  cancelled?: boolean;
  partial?: string;
}

/** A reminder that came due while the app was open (v1.2). */
export interface ReminderDueEvent {
  id: number;
  text: string;
  dueAt: number;
}

export interface TaskWire {
  id: number;
  title: string;
  detail: string;
  status: 'queued' | 'running' | 'done' | 'failed';
  result: string | null;
  error: string | null;
  updatedAt: number;
}

export interface TasksResult {
  ok: boolean;
  error?: string;
  tasks: TaskWire[];
  counts?: Record<string, number>;
  running?: boolean;
}

export interface BrowsedLinkWire { text: string; href: string }

export interface BrowsedPageWire {
  url: string;
  title: string;
  text: string;
  links: BrowsedLinkWire[];
  at: string;
}

export interface BrowseResult {
  ok: boolean;
  error?: string;
  page?: BrowsedPageWire;
}

export interface SelfTestOutcomeWire {
  id: string;
  label: string;
  status: 'pass' | 'fail' | 'skip';
  durationMs: number;
  detail: string;
}

export interface SelfTestResult {
  ok: boolean;
  error?: string;
  /** Which shell ran the checks: the packaged device or the dev preview. */
  scope?: 'device' | 'preview';
  results: SelfTestOutcomeWire[];
  passed: number;
  failed: number;
  skipped: number;
  totalMs: number;
  at: string;
}

export interface SimpleResult {
  ok: boolean;
  error?: string;
}

export interface FairyBridge {
  settings: {
    /** Every call returns a result envelope; I/O errors surface as ok:false, not thrown rejections. */
    load(): Promise<SettingsResult>;
    saveProvider(p: SaveProviderPayload): Promise<SettingsResult>;
    deleteProvider(id: string): Promise<SettingsResult>;
    selectProvider(id: string | null): Promise<SettingsResult>;
    /** Set the ordered key pool (empty array = auto routing, no preference). */
    setActiveProviders(ids: string[]): Promise<SettingsResult>;
    /** Live pool routing state for the Status HUD. */
    poolStatus(): Promise<PoolStatusResult>;
    /** Records the user-agreement signing (idempotent; journal event + persisted timestamp). */
    acceptAgreement(): Promise<SettingsResult>;
    /** Arms or disarms the command_run tool (journaled both ways). */
    setCommandExecution(enabled: boolean): Promise<SettingsResult>;
    /** Arms or disarms the desktop pointer tool (journaled both ways). */
    setPointerControl(enabled: boolean): Promise<SettingsResult>;
    /** Arms or disarms one v1.7 OS-control gate (journaled both ways, never bundled). */
    setOsGate?(gate: OsGateKey, enabled: boolean): Promise<SettingsResult>;
    /** Turns launch-at-login on or off through the real OS mechanism (journaled). */
    setLaunchAtLogin?(enabled: boolean): Promise<SettingsResult>;
    /** Shows or dismisses the floating orb widget (journaled). */
    setFloatingOrb(enabled: boolean): Promise<SettingsResult>;
    /** Fires when the tray changes a setting the renderer did not initiate. */
    onChanged?(cb: (config: PersistedConfigWire) => void): () => void;
  };
  /** Overlay-only (the `?view=cursor` window): click-pulse effects. */
  pointer: {
    onEffect(cb: (e: PointerEffectEvent) => void): () => void;
  };
  chat: {
    /** Send one user turn; resolves with the final assistant message. Deltas arrive via onChunk. */
    send(text: string): Promise<ChatSendResult>;
    /** Stop the turn in flight; no further tool call is started after this. */
    cancel(): Promise<SimpleResult>;
    /** Correct the turn in flight; delivered at the next model boundary. */
    steer(text: string): Promise<SimpleResult>;
    /** Archives the live conversation and starts fresh — nothing durable is deleted. */
    clear(): Promise<SimpleResult>;
    /** Durable conversation list, newest first. */
    history(limit?: number): Promise<ConversationListResult>;
    /** Search conversations by title or content substring. */
    search(query: string): Promise<ConversationListResult>;
    /** Switch to a conversation (null = most recent) and return its display turns. */
    open(id: string | null): Promise<ConversationOpenResult>;
    /** Permanently delete one transcript. */
    deleteConversation(id: string): Promise<SimpleResult>;
    /** Subscribe to streaming deltas. Returns an unsubscribe function. */
    onChunk(cb: (e: ChatChunkEvent) => void): () => void;
    /** Subscribe to runtime state transitions (drives the orb). Returns an unsubscribe function. */
    onState(cb: (e: RuntimeStateEvent) => void): () => void;
    /** Subscribe to broker online/offline transitions. Returns an unsubscribe function. */
    onBrokerState(cb: (e: BrokerStateEvent) => void): () => void;
    /** Subscribe to live tool execution activity (drives the activity chips). */
    onToolActivity(cb: (e: ToolActivityEvent) => void): () => void;
    /** Fires when a reminder comes due (also delivered as an OS notification). */
    onReminder(cb: (e: ReminderDueEvent) => void): () => void;
    /** Phase transitions inside a turn: the live process feed. */
    onStep(cb: (e: TurnStep) => void): () => void;
  };
  tasks: {
    list(): Promise<TasksResult>;
    add(title: string, detail: string): Promise<SimpleResult & { id?: number }>;
    remove(id: number): Promise<SimpleResult>;
    rerun(id: number): Promise<SimpleResult>;
    start(): Promise<SimpleResult>;
    stop(): Promise<SimpleResult>;
    onChange(cb: () => void): () => void;
  };
  browse: {
    /** Fetch a page through Fairy's reader (text + links, URL-guarded). */
    open(url: string): Promise<BrowseResult>;
  };
  tests: {
    /** Run the testing zone's real checks and return pass/fail with timings. */
    run(): Promise<SelfTestResult>;
  };
  system: {
    /** Real device readout for the Status HUD — measured in the main process. */
    snapshot(): Promise<SystemSnapshotResult>;
    /**
     * Refresh the location fix after an explicit user action. Electron re-runs
     * the network lookup; the browser preview asks the device. Optional, so
     * older bridges and test doubles without it stay valid.
     */
    refineLocation?(): Promise<SystemSnapshotResult>;
  };
  shell: {
    /** Summon/dismiss the main panel (floating orb + tray + hotkey entry point). */
    togglePanel(): Promise<SimpleResult>;
  };
}
