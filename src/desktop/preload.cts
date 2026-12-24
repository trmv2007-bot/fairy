// Preload bridge (T02). Runs in the sandboxed renderer: CJS (emitted from .cts to
// preload.cjs), exposes ONLY the typed surface below via contextBridge.
// No Node APIs, no fs, no process — the main process validates every call.
import { contextBridge, ipcRenderer } from 'electron';
import type {
  BrokerStateEvent,
  ChatChunkEvent,
  FairyBridge,
  PointerEffectEvent,
  ReminderDueEvent,
  RuntimeStateEvent,
  SaveProviderPayload,
  TurnStep,
  ToolActivityEvent,
} from './bridge.js';

function subscribe<T>(channel: string, cb: (e: T) => void): () => void {
  const listener = (_event: unknown, payload: unknown): void => {
    cb(payload as T);
  };
  ipcRenderer.on(channel, listener as never);
  return () => {
    ipcRenderer.removeListener(channel, listener as never);
  };
}

const bridge: FairyBridge = {
  settings: {
    load: () => ipcRenderer.invoke('settings:load'),
    saveProvider: (p: SaveProviderPayload) => ipcRenderer.invoke('settings:saveProvider', p),
    deleteProvider: (id: string) => ipcRenderer.invoke('settings:deleteProvider', id),
    selectProvider: (id: string | null) => ipcRenderer.invoke('settings:selectProvider', id),
    setActiveProviders: (ids: string[]) => ipcRenderer.invoke('settings:setActiveProviders', ids),
    poolStatus: () => ipcRenderer.invoke('settings:poolStatus'),
    acceptAgreement: () => ipcRenderer.invoke('settings:acceptAgreement'),
    setCommandExecution: (enabled: boolean) => ipcRenderer.invoke('settings:setCommandExecution', enabled),
    setPointerControl: (enabled: boolean) => ipcRenderer.invoke('settings:setPointerControl', enabled),
    setOsGate: (gate, enabled: boolean) => ipcRenderer.invoke('settings:setOsGate', { gate, enabled }),
    setLaunchAtLogin: (enabled: boolean) => ipcRenderer.invoke('settings:setLaunchAtLogin', enabled),
    setFloatingOrb: (enabled: boolean) => ipcRenderer.invoke('settings:setFloatingOrb', enabled),
    onChanged: (cb) => subscribe<import('./bridge.js').PersistedConfigWire>('settings:changed', cb),
  },
  pointer: {
    onEffect: (cb: (e: PointerEffectEvent) => void) => subscribe<PointerEffectEvent>('pointer:fx', cb),
  },
  chat: {
    send: (text: string) => ipcRenderer.invoke('chat:send', text),
    cancel: () => ipcRenderer.invoke('chat:cancel'),
    steer: (text: string) => ipcRenderer.invoke('chat:steer', text),
    clear: () => ipcRenderer.invoke('chat:clear'),
    history: (limit?: number) => ipcRenderer.invoke('chat:history', limit),
    search: (query: string) => ipcRenderer.invoke('chat:search', query),
    open: (id: string | null) => ipcRenderer.invoke('chat:open', id),
    deleteConversation: (id: string) => ipcRenderer.invoke('chat:delete', id),
    onChunk: (cb: (e: ChatChunkEvent) => void) => subscribe<ChatChunkEvent>('chat:chunk', cb),
    onState: (cb: (e: RuntimeStateEvent) => void) => subscribe<RuntimeStateEvent>('runtime:state', cb),
    onBrokerState: (cb: (e: BrokerStateEvent) => void) => subscribe<BrokerStateEvent>('broker:state', cb),
    onToolActivity: (cb: (e: ToolActivityEvent) => void) => subscribe<ToolActivityEvent>('chat:tool', cb),
    onReminder: (cb: (e: ReminderDueEvent) => void) => subscribe<ReminderDueEvent>('chat:reminder', cb),
    onStep: (cb: (e: TurnStep) => void) => subscribe<TurnStep>('chat:step', cb),
  },
  tasks: {
    list: () => ipcRenderer.invoke('tasks:list'),
    add: (title: string, detail: string) => ipcRenderer.invoke('tasks:add', { title, detail }),
    remove: (id: number) => ipcRenderer.invoke('tasks:remove', id),
    rerun: (id: number) => ipcRenderer.invoke('tasks:rerun', id),
    start: () => ipcRenderer.invoke('tasks:start'),
    stop: () => ipcRenderer.invoke('tasks:stop'),
    onChange: (cb: () => void) => subscribe<null>('tasks:changed', () => cb()),
  },
  browse: {
    open: (url: string) => ipcRenderer.invoke('browse:open', url),
  },
  tests: {
    run: () => ipcRenderer.invoke('tests:run'),
  },
  system: {
    snapshot: () => ipcRenderer.invoke('system:snapshot'),
    refineLocation: () => ipcRenderer.invoke('system:refineLocation'),
  },
  shell: {
    togglePanel: () => ipcRenderer.invoke('shell:togglePanel'),
  },
};

contextBridge.exposeInMainWorld('fairy', bridge);
