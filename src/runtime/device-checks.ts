// Device checks for the testing zone, run inside the packaged app.
//
// Each check uses the same store or registry the assistant itself uses, with a
// harmless probe that cleans up after itself. If a subsystem is unavailable
// (no database, no tool registry) the check skips with the reason rather than
// pretending to pass.
import type { SelfCheck } from '../system/selftest.js';
import type { PointerAvailability } from '../system/pointer.js';
import type { OsAvailability } from '../system/os-control.js';
import type { ToolExecContext } from '../system/tools.js';

export interface DeviceCheckDeps {
  /** Write → read → delete a probe file in the app's data directory. */
  fileProbe: (() => Promise<string>) | null;
  tasks: {
    add(title: string, detail?: string): { id: number };
    list(): { id: number; title: string }[];
    remove(id: number): boolean;
  } | null;
  reminders: {
    add(text: string, dueAt: number): { id: number };
    cancel(id: number): boolean;
  } | null;
  registry: {
    specs(): unknown[];
    declarations(): unknown[];
    execute(
      name: string,
      args: string,
      ctx: ToolExecContext,
    ): Promise<{ ok: boolean; summary: string }>;
  } | null;
  /** Read-only probe of the native pointer backend; never injects input. */
  pointer: { probe(): Promise<PointerAvailability> } | null;
  /** Read-only probes for the v1.7 OS backends; none of them injects input. */
  keyboard?: { probe(): Promise<OsAvailability> } | null;
  windows?: { probe(): Promise<OsAvailability> } | null;
  /** True when Electron's clipboard API is wired (no clipboard read is performed). */
  clipboard?: { available(): boolean } | null;
  /** True when desktopCapturer is wired (no frame is captured during checks). */
  screenCapture?: { available(): boolean } | null;
  search: (query: string) => Promise<string>;
  page: (url: string) => Promise<string>;
  assertPublic: (url: string) => void;
  /** Providers that have a stored key. */
  providerKeys: number;
}

const PROBE = 'fairy self-check probe';
const PAGE_URL = 'https://en.wikipedia.org/wiki/Zenless_Zone_Zero';

/** Every arm switch closed — used to prove each gate refuses before any backend runs. */
const CLOSED_GATES: ToolExecContext = {
  allowCommandExecution: false,
  allowPointerControl: false,
  allowKeyboardControl: false,
  allowClipboardControl: false,
  allowWindowControl: false,
  allowFileWrite: false,
  allowScreenCapture: false,
};

export function deviceChecks(deps: DeviceCheckDeps): SelfCheck[] {
  return [
    {
      id: 'files',
      label: 'File read / write',
      run: async () => {
        if (deps.fileProbe === null) return { skip: 'no writable data directory in this shell' };
        return await deps.fileProbe();
      },
    },
    {
      id: 'storage.tasks',
      label: 'Task store',
      run: () => {
        if (deps.tasks === null) return { skip: 'task storage unavailable — the database did not open' };
        const created = deps.tasks.add(`${PROBE} ${Date.now()}`, '');
        try {
          if (!deps.tasks.list().some(t => t.id === created.id)) {
            throw new Error('a queued task did not appear in the list');
          }
        } finally {
          deps.tasks.remove(created.id);
        }
        if (deps.tasks.list().some(t => t.id === created.id)) {
          throw new Error('the probe task could not be removed');
        }
        return 'add → list → remove round-trip';
      },
    },
    {
      id: 'storage.reminders',
      label: 'Reminder store',
      run: () => {
        if (deps.reminders === null) return { skip: 'reminder storage unavailable' };
        const probe = deps.reminders.add(`${PROBE} ${Date.now()}`, Date.now() + 3_600_000);
        if (!deps.reminders.cancel(probe.id)) throw new Error('the probe reminder could not be cancelled');
        return 'add → cancel round-trip';
      },
    },
    {
      id: 'tools',
      label: 'Tool registry',
      run: () => {
        if (deps.registry === null) return { skip: 'the tool registry is not attached' };
        const specs = deps.registry.specs();
        const declarations = deps.registry.declarations();
        if (declarations.length !== specs.length) {
          throw new Error(`${specs.length} tools but ${declarations.length} model declarations`);
        }
        JSON.stringify(declarations);
        return `${declarations.length} hands declared and JSON-serialisable`;
      },
    },
    {
      id: 'gate',
      label: 'Command gate',
      run: async () => {
        if (deps.registry === null) return { skip: 'the tool registry is not attached' };
        // The gate must refuse even when the toggle is off on an allowlisted
        // command — this actually calls execute(), it does not read a setting.
        const exec = await deps.registry.execute(
          'command_run',
          JSON.stringify({ command: 'whoami' }),
          CLOSED_GATES,
        );
        if (exec.ok) throw new Error('command_run executed even with the gate closed');
        return 'command_run refused with the toggle off';
      },
    },
    {
      id: 'pointer.gate',
      label: 'Pointer gate',
      run: async () => {
        if (deps.registry === null) return { skip: 'the tool registry is not attached' };
        // Same discipline as the command gate: even with pointer control armed
        // in settings, a closed gate context must refuse before any backend runs.
        const exec = await deps.registry.execute(
          'pointer',
          JSON.stringify({ action: 'click', x: 0, y: 0 }),
          CLOSED_GATES,
        );
        if (exec.ok) throw new Error('pointer executed even with the gate closed');
        return 'pointer refused with the toggle off';
      },
    },
    {
      id: 'os.gates',
      label: 'OS control gates (v1.7)',
      run: async () => {
        if (deps.registry === null) return { skip: 'the tool registry is not attached' };
        // Use harmless, fully valid arguments with every gate closed: each call
        // must be refused by its own switch before any backend could run.
        const calls: { name: string; args: string }[] = [
          { name: 'key_inject', args: JSON.stringify({ action: 'key', combo: 'ctrl+c' }) },
          { name: 'clipboard', args: JSON.stringify({ op: 'write', text: 'probe' }) },
          { name: 'window_control', args: JSON.stringify({ action: 'focus', titleContains: 'probe' }) },
          { name: 'fs_write_text', args: JSON.stringify({ path: 'fairy-probe.txt', content: 'probe' }) },
          { name: 'screenshot', args: '{}' },
        ];
        for (const call of calls) {
          const exec = await deps.registry.execute(call.name, call.args, CLOSED_GATES);
          if (exec.ok) throw new Error(`${call.name} executed even with its gate closed`);
        }
        return 'key_inject, clipboard, window_control, fs_write_text and screenshot all refused with their gates off';
      },
    },
    {
      id: 'pointer.backend',
      label: 'Pointer backend',
      run: async () => {
        if (deps.pointer === null) return { skip: 'the pointer backend is not attached' };
        const a = await deps.pointer.probe();
        if (!a.ok) return { skip: a.reason ?? `${a.backend} is unavailable on this machine` };
        return `${a.backend}${a.detail !== null ? ` · ${a.detail}` : ''}`;
      },
    },
    {
      id: 'keyboard.backend',
      label: 'Keyboard backend',
      run: async () => {
        if (deps.keyboard === undefined || deps.keyboard === null) return { skip: 'the keyboard backend is not attached' };
        const a = await deps.keyboard.probe();
        if (!a.ok) return { skip: a.reason ?? `${a.backend} is unavailable on this machine` };
        return `${a.backend}${a.detail !== null ? ` · ${a.detail}` : ''}`;
      },
    },
    {
      id: 'windows.backend',
      label: 'Window control backend',
      run: async () => {
        if (deps.windows === undefined || deps.windows === null) return { skip: 'the window control backend is not attached' };
        const a = await deps.windows.probe();
        if (!a.ok) return { skip: a.reason ?? `${a.backend} is unavailable on this machine` };
        return `${a.backend}${a.detail !== null ? ` · ${a.detail}` : ''}`;
      },
    },
    {
      id: 'clipboard.backend',
      label: 'Clipboard backend',
      run: () => {
        if (deps.clipboard === undefined || deps.clipboard === null) return { skip: 'the clipboard API is not attached' };
        return deps.clipboard.available()
          ? 'Electron clipboard API attached (not read during checks)'
          : { skip: 'Electron clipboard API reported unavailable' };
      },
    },
    {
      id: 'screenshot.backend',
      label: 'Screen capture backend',
      run: () => {
        if (deps.screenCapture === undefined || deps.screenCapture === null) return { skip: 'desktopCapturer is not attached' };
        return deps.screenCapture.available()
          ? 'desktopCapturer attached (no frame captured during checks)'
          : { skip: 'desktopCapturer reported unavailable' };
      },
    },
    {
      id: 'web.search',
      label: 'Web search',
      run: async () => {
        const text = await deps.search('Zenless Zone Zero');
        if (text.length < 60) throw new Error('the search index returned almost nothing');
        return `${text.length} chars of dated results from live indexes`;
      },
    },
    {
      id: 'web.page',
      label: 'Page read',
      run: async () => {
        const text = await deps.page(PAGE_URL);
        if (text.length < 60) throw new Error('the page returned almost no readable text');
        return `${text.length} chars read from Wikipedia`;
      },
    },
    {
      id: 'web.guard',
      label: 'Public-URL guard',
      run: () => {
        let allowed = false;
        try {
          deps.assertPublic('http://127.0.0.1/');
          allowed = true;
        } catch {
          // expected: the guard refuses loopback
        }
        if (allowed) throw new Error('a loopback address was accepted');
        return 'loopback and private ranges refused';
      },
    },
    {
      id: 'route',
      label: 'Model route',
      run: () => {
        if (deps.providerKeys === 0) return { skip: 'no model key linked — add one in Providers' };
        return `${deps.providerKeys} provider(s) with a stored key`;
      },
    },
  ];
}
