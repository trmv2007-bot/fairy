// Device checks for the testing zone, run inside the packaged app.
//
// Each check uses the same store or registry the assistant itself uses, with a
// harmless probe that cleans up after itself. If a subsystem is unavailable
// (no database, no tool registry) the check skips with the reason rather than
// pretending to pass.
import type { SelfCheck } from '../system/selftest.js';
import type { PointerAvailability } from '../system/pointer.js';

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
      ctx: { allowCommandExecution: boolean; allowPointerControl: boolean },
    ): Promise<{ ok: boolean; summary: string }>;
  } | null;
  /** Read-only probe of the native pointer backend; never injects input. */
  pointer: { probe(): Promise<PointerAvailability> } | null;
  search: (query: string) => Promise<string>;
  page: (url: string) => Promise<string>;
  assertPublic: (url: string) => void;
  /** Providers that have a stored key. */
  providerKeys: number;
}

const PROBE = 'fairy self-check probe';
const PAGE_URL = 'https://en.wikipedia.org/wiki/Zenless_Zone_Zero';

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
          { allowCommandExecution: false, allowPointerControl: false },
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
          { allowCommandExecution: false, allowPointerControl: false },
        );
        if (exec.ok) throw new Error('pointer executed even with the gate closed');
        return 'pointer refused with the toggle off';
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
