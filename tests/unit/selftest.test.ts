import { describe, it, expect, vi } from 'vitest';
import { runSelfChecks, type CheckOutcome, type SelfCheck } from '../../src/system/selftest.js';
import { deviceChecks, type DeviceCheckDeps } from '../../src/runtime/device-checks.js';
import { previewChecks, type PreviewCheckDeps } from '../../src/desktop/ui/preview-checks.js';

describe('runSelfChecks', () => {
  it('records pass, fail and skip in order, timing each check', async () => {
    let clock = 0;
    const checks: SelfCheck[] = [
      { id: 'a', label: 'A', run: () => { clock += 10; return 'fine'; } },
      { id: 'b', label: 'B', run: () => { clock += 25; throw new Error('broke'); } },
      { id: 'c', label: 'C', run: () => ({ skip: 'not here' }) },
    ];
    const seen: CheckOutcome[] = [];
    const report = await runSelfChecks(checks, o => seen.push(o), () => clock);

    expect(report.results.map(r => r.status)).toEqual(['pass', 'fail', 'skip']);
    expect(report.passed).toBe(1);
    expect(report.failed).toBe(1);
    expect(report.skipped).toBe(1);
    expect(report.results[1]?.detail).toBe('broke');
    expect(report.results[2]?.detail).toBe('not here');
    expect(report.results[0]?.durationMs).toBe(10);
    expect(seen).toHaveLength(3);
    expect(report.totalMs).toBe(35);
    expect(report.at).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('keeps going after a failure and truncates long details', async () => {
    const report = await runSelfChecks([
      { id: 'one', label: 'One', run: () => { throw new Error('x'.repeat(400)); } },
      { id: 'two', label: 'Two', run: () => 'still ran' },
    ]);
    expect(report.results).toHaveLength(2);
    expect(report.results[1]?.status).toBe('pass');
    expect(report.results[0]?.detail.length).toBeLessThanOrEqual(240);
    expect(report.results[0]?.detail.endsWith('…')).toBe(true);
  });

  it('treats an empty detail as ok', async () => {
    const report = await runSelfChecks([{ id: 'e', label: 'E', run: () => '   ' }]);
    expect(report.results[0]?.detail).toBe('ok');
  });
});

function deviceDeps(overrides: Partial<DeviceCheckDeps> = {}): DeviceCheckDeps {
  const store: { id: number; title: string }[] = [];
  return {
    fileProbe: async () => 'write → read → delete',
    tasks: {
      add: (title) => { const t = { id: store.length + 1, title }; store.push(t); return t; },
      list: () => [...store],
      remove: (id) => { const i = store.findIndex(t => t.id === id); if (i < 0) return false; store.splice(i, 1); return true; },
    },
    reminders: {
      add: () => ({ id: 7 }),
      cancel: (id) => id === 7,
    },
    registry: {
      specs: () => [{}, {}],
      declarations: () => [{}, {}],
      execute: async () => ({ ok: false, summary: 'refused' }),
    },
    pointer: {
      probe: async () => ({ ok: true, backend: 'test-backend', reason: null, detail: 'stub probe' }),
    },
    keyboard: {
      probe: async () => ({ ok: true, backend: 'test-keyboard', reason: null, detail: 'stub keyboard' }),
    },
    windows: {
      probe: async () => ({ ok: true, backend: 'test-windows', reason: null, detail: 'stub windows' }),
    },
    clipboard: { available: () => true },
    screenCapture: { available: () => true },
    search: async () => 'x'.repeat(120),
    page: async () => 'y'.repeat(120),
    assertPublic: () => { throw new Error('not on the public internet'); },
    providerKeys: 1,
    ...overrides,
  };
}

describe('deviceChecks', () => {
  it('passes every check when the subsystems behave', async () => {
    const report = await runSelfChecks(deviceChecks(deviceDeps()));
    expect(report.failed, JSON.stringify(report.results)).toBe(0);
    expect(report.passed).toBe(16);
    expect(report.skipped).toBe(0);
  });

  it('skips every v1.7 backend check with an honest reason when the optional probes are absent', async () => {
    const { keyboard, windows, clipboard, screenCapture: _screenCapture, ...base } = deviceDeps();
    expect([keyboard, windows, clipboard]).toHaveLength(3);
    const report = await runSelfChecks(deviceChecks(base));
    const byId = Object.fromEntries(report.results.map(r => [r.id, r]));
    for (const id of ['keyboard.backend', 'windows.backend', 'clipboard.backend', 'screenshot.backend']) {
      expect(byId[id]?.status, id).toBe('skip');
      expect(byId[id]?.detail.length, id).toBeGreaterThan(8);
    }
    expect(byId['keyboard.backend']?.detail).toContain('not attached');
    expect(byId['windows.backend']?.detail).toContain('not attached');
    expect(byId['clipboard.backend']?.detail).toContain('not attached');
    expect(byId['screenshot.backend']?.detail).toContain('not attached');
    expect(report.failed, JSON.stringify(report.results)).toBe(0);
    expect(report.skipped).toBe(4);
  });

  it('skips keyboard and windows backends with the probe reason when the probe refuses', async () => {
    const report = await runSelfChecks(deviceChecks(deviceDeps({
      keyboard: { probe: async () => ({ ok: false, backend: 'linux-xdotool', reason: 'Wayland session: blocked', detail: null }) },
      windows: { probe: async () => ({ ok: false, backend: 'linux-xdotool', reason: 'xdotool not installed', detail: null }) },
      clipboard: { available: () => false },
      screenCapture: { available: () => false },
    })));
    const byId = Object.fromEntries(report.results.map(r => [r.id, r]));
    expect(byId['keyboard.backend']?.status).toBe('skip');
    expect(byId['keyboard.backend']?.detail).toBe('Wayland session: blocked');
    expect(byId['windows.backend']?.status).toBe('skip');
    expect(byId['windows.backend']?.detail).toBe('xdotool not installed');
    expect(byId['clipboard.backend']?.status).toBe('skip');
    expect(byId['screenshot.backend']?.status).toBe('skip');
    expect(report.failed, JSON.stringify(report.results)).toBe(0);
  });

  it('fails a backend check honestly when its probe throws', async () => {
    const report = await runSelfChecks(deviceChecks(deviceDeps({
      keyboard: { probe: async () => { throw new Error('probe exploded'); } },
      windows: { probe: async () => { throw new Error('window probe exploded'); } },
      clipboard: { available: () => { throw new Error('clipboard probe exploded'); } },
      screenCapture: { available: () => { throw new Error('capture probe exploded'); } },
    })));
    const byId = Object.fromEntries(report.results.map(r => [r.id, r]));
    expect(byId['keyboard.backend']?.status).toBe('fail');
    expect(byId['keyboard.backend']?.detail).toContain('probe exploded');
    expect(byId['windows.backend']?.status).toBe('fail');
    expect(byId['windows.backend']?.detail).toContain('window probe exploded');
    expect(byId['clipboard.backend']?.status).toBe('fail');
    expect(byId['clipboard.backend']?.detail).toContain('clipboard probe exploded');
    expect(byId['screenshot.backend']?.status).toBe('fail');
    expect(byId['screenshot.backend']?.detail).toContain('capture probe exploded');
    expect(report.passed).toBe(12);
  });

  it('fails the os.gates check if any v1.7 gated tool executes with every gate closed, and passes when all are refused', async () => {
    const v17Tools = ['key_inject', 'clipboard', 'window_control', 'fs_write_text', 'screenshot'];
    for (const leaky of v17Tools) {
      const deps = deviceDeps({
        registry: {
          specs: () => [{}],
          declarations: () => [{}],
          execute: async (name) => ({ ok: name === leaky, summary: name === leaky ? 'ran anyway' : 'refused' }),
        },
      });
      const report = await runSelfChecks(deviceChecks(deps));
      const check = report.results.find(r => r.id === 'os.gates');
      expect(check?.status, leaky).toBe('fail');
      expect(check?.detail, leaky).toContain(leaky);
    }

    const refused = await runSelfChecks(deviceChecks(deviceDeps()));
    const pass = refused.results.find(r => r.id === 'os.gates');
    expect(pass?.status).toBe('pass');
    expect(pass?.detail).toContain('key_inject');
    expect(pass?.detail).toContain('screenshot');
  });

  it('passes every closed gate to the registry for the os.gates check (all seven switches false)', async () => {
    const seen: Record<string, unknown>[] = [];
    const deps = deviceDeps({
      registry: {
        specs: () => [{}],
        declarations: () => [{}],
        execute: async (_name, _args, ctx) => { seen.push({ ...ctx }); return { ok: false, summary: 'refused' }; },
      },
    });
    const report = await runSelfChecks(deviceChecks(deps));
    expect(report.results.find(r => r.id === 'os.gates')?.status).toBe('pass');
    expect(seen.length).toBeGreaterThanOrEqual(5);
    for (const ctx of seen) {
      expect(Object.keys(ctx).sort()).toEqual([
        'allowClipboardControl',
        'allowCommandExecution',
        'allowFileWrite',
        'allowKeyboardControl',
        'allowPointerControl',
        'allowScreenCapture',
        'allowWindowControl',
      ]);
      for (const value of Object.values(ctx)) expect(value).toBe(false);
    }
  });

  it('reports the pointer backend honestly: pass when the probe answers, skip with the reason when it refuses', async () => {
    const working = await runSelfChecks(deviceChecks(deviceDeps()));
    const pass = working.results.find(r => r.id === 'pointer.backend');
    expect(pass?.status).toBe('pass');
    expect(pass?.detail).toContain('test-backend');

    const wayland = await runSelfChecks(deviceChecks(deviceDeps({
      pointer: { probe: async () => ({ ok: false, backend: 'linux-xtest', reason: 'Wayland session: blocked', detail: null }) },
    })));
    const skipped = wayland.results.find(r => r.id === 'pointer.backend');
    expect(skipped?.status).toBe('skip');
    expect(skipped?.detail).toContain('Wayland');

    const detached = await runSelfChecks(deviceChecks(deviceDeps({ pointer: null })));
    expect(detached.results.find(r => r.id === 'pointer.backend')?.status).toBe('skip');
  });

  it('fails the pointer gate if pointer executes with the toggle off', async () => {
    const deps = deviceDeps({
      registry: {
        specs: () => [{}], declarations: () => [{}],
        execute: async () => ({ ok: true, summary: 'clicked anyway' }),
      },
    });
    const report = await runSelfChecks(deviceChecks(deps));
    expect(report.results.find(r => r.id === 'pointer.gate')?.status).toBe('fail');
  });

  it('cleans up the probe task and reminder it created', async () => {
    const deps = deviceDeps();
    let cancelled: number | null = null;
    const reminders = { add: () => ({ id: 42 }), cancel: (id: number) => { cancelled = id; return true; } };
    const report = await runSelfChecks(deviceChecks({ ...deps, reminders }));
    expect(report.results.find(r => r.id === 'storage.reminders')?.status).toBe('pass');
    expect(cancelled).toBe(42);
    expect(deps.tasks?.list()).toEqual([]);
  });

  it('skips unavailable subsystems with the reason instead of passing them', async () => {
    const report = await runSelfChecks(deviceChecks(deviceDeps({
      fileProbe: null, tasks: null, reminders: null, registry: null, pointer: null, providerKeys: 0,
    })));
    const byId = Object.fromEntries(report.results.map(r => [r.id, r]));
    expect(byId['files']?.status).toBe('skip');
    expect(byId['storage.tasks']?.status).toBe('skip');
    expect(byId['storage.reminders']?.status).toBe('skip');
    expect(byId['tools']?.status).toBe('skip');
    expect(byId['pointer.gate']?.status).toBe('skip');
    expect(byId['pointer.backend']?.status).toBe('skip');
    expect(byId['route']?.status).toBe('skip');
    expect(byId['route']?.detail).toContain('Providers');
    // Web checks do not depend on the database and still run.
    expect(byId['web.search']?.status).toBe('pass');
  });

  it('fails the command gate if command_run executes with the toggle off', async () => {
    const deps = deviceDeps({
      registry: {
        specs: () => [{}], declarations: () => [{}],
        execute: async () => ({ ok: true, summary: 'ran anyway' }),
      },
    });
    const report = await runSelfChecks(deviceChecks(deps));
    expect(report.results.find(r => r.id === 'gate')?.status).toBe('fail');
  });

  it('fails the URL guard if loopback is accepted', async () => {
    const report = await runSelfChecks(deviceChecks(deviceDeps({ assertPublic: () => {} })));
    expect(report.results.find(r => r.id === 'web.guard')?.status).toBe('fail');
  });

  it('fails web checks when the index or page returns nothing', async () => {
    const report = await runSelfChecks(deviceChecks(deviceDeps({
      search: async () => 'tiny', page: async () => { throw new Error('HTTP 404'); },
    })));
    expect(report.results.find(r => r.id === 'web.search')?.status).toBe('fail');
    const page = report.results.find(r => r.id === 'web.page');
    expect(page?.status).toBe('fail');
    expect(page?.detail).toContain('404');
  });
});

function previewDeps(overrides: Partial<PreviewCheckDeps> = {}): PreviewCheckDeps {
  let store: { id: number; title: string }[] = [];
  let nextId = 1;
  return {
    health: async () => ({ ok: true, mode: 'live', model: 'openai', multiStep: true }),
    search: async () => ({ ok: true, result: 'z'.repeat(140) }),
    browse: async (url) => {
      if (url.includes('127.0.0.1')) return { ok: false, error: 'destination is not on the public internet' };
      return { ok: true, page: { title: 'Zenless Zone Zero', text: 'w'.repeat(200) } };
    },
    tasks: {
      add: async (title) => { const t = { id: nextId++, title }; store.push(t); return { ok: true, id: t.id }; },
      list: async () => ({ ok: true, tasks: store.map(t => ({ ...t })) }),
      remove: async (id) => { const before = store.length; store = store.filter(t => t.id !== id); return { ok: store.length < before }; },
    },
    ...overrides,
  };
}

describe('previewChecks', () => {
  it('passes all five preview checks and leaves the queue as it found it', async () => {
    const deps = previewDeps();
    const report = await runSelfChecks(previewChecks(deps));
    expect(report.failed, JSON.stringify(report.results)).toBe(0);
    expect(report.passed).toBe(5);
    expect((await deps.tasks.list()).tasks).toEqual([]);
    const link = report.results.find(r => r.id === 'link');
    expect(link?.detail).toContain('multi-step');
  });

  it('fails the guard check when loopback is allowed through', async () => {
    const report = await runSelfChecks(previewChecks(previewDeps({
      browse: async () => ({ ok: true, page: { title: 'local', text: 'w'.repeat(200) } }),
    })));
    expect(report.results.find(r => r.id === 'web.guard')?.status).toBe('fail');
  });

  it('fails honestly when the bridge is offline or search errors', async () => {
    const report = await runSelfChecks(previewChecks(previewDeps({
      health: async () => ({ ok: false, mode: 'offline' }),
      search: async () => ({ ok: false, error: 'limit reached' }),
    })));
    expect(report.results.find(r => r.id === 'link')?.status).toBe('fail');
    const search = report.results.find(r => r.id === 'web.search');
    expect(search?.status).toBe('fail');
    expect(search?.detail).toBe('limit reached');
  });
});
