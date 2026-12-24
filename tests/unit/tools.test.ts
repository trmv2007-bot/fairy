import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFile } from 'node:child_process';
import {
  ToolRegistry,
  buildSystemSnapshot,
  isSensitivePath,
  toolDeclarations,
  type SystemDeps,
  type ToolExecContext,
} from '../../src/system/tools.js';
import type { PointerActionOutcome, PointerButton, PointerInfo } from '../../src/system/pointer.js';
import type { OsActionResult, OsAvailability, ClipboardReadResult, ScreenCaptureOutcome, WindowControlOutcome, WindowControlRequest } from '../../src/system/os-control.js';

let root = '';

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'fairy-tools-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function fakeDeps(over: Partial<SystemDeps> = {}): SystemDeps {
  return {
    versions: () => ({ node: '24.0.0', electron: '45.0.0', chrome: '1.0' }),
    battery: () => null,
    displays: () => [{ width: 1920, height: 1080 }],
    openExternal: async () => {},
    openPath: async () => '',
    brokerWindows: async () => null,
    tcpConnect: async () => 12,
    dnsResolve: async () => ['1.1.1.1'],
    spawn: async () => ({ code: 0, stdout: 'stub-out', stderr: '', timedOut: false }),
    roots: () => [root],
    now: () => Date.now(),
    webSearch: async (q: string) => `web_search("${q}") at 2026-12-12T00:00:00.000Z\n\nNEWS: stub`,
    webFetch: async (u: string) => `web_fetch(${u}) at 2026-12-12T00:00:00.000Z\n\nstub page`,
    research: async (q: string) => `deep_research("${q}") at 2026-12-12T00:00:00.000Z`,
    tasks: {
      add: (title: string) => ({ id: 1, title } as { id: number }),
      list: () => [{ id: 1, title: 'stub', status: 'queued' }],
      requeue: () => true,
    },
    reminders: {
      add: (text: string, dueAt: number) => ({ id: 1, dueAt, text } as { id: number; dueAt: number }),
      pending: () => [{ id: 1, text: 'stub', dueAt: 1_800_000_000_000 }],
      cancel: (id: number) => id === 1,
    },
    pointer: {
      info: async (): Promise<PointerInfo> => ({
        availability: { ok: false, backend: 'test-backend', reason: 'not attached in this test double', detail: null },
        displays: [{ id: '1', label: 'Primary', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true }],
        cursor: null,
      }),
      move: async (x: number, y: number): Promise<PointerActionOutcome> => ({
        ok: true, action: 'move', x, y, clamped: false, displayId: '1', button: null, count: null, backend: 'test-backend', error: null, durationMs: 1,
      }),
      click: async (x: number, y: number, button: PointerButton, count: number): Promise<PointerActionOutcome> => ({
        ok: true, action: 'click', x, y, clamped: false, displayId: '1', button, count, backend: 'test-backend', error: null, durationMs: 1,
      }),
    },
    keyboard: {
      type: async (_text: string): Promise<OsActionResult> => ({ ok: true, backend: 'test-keyboard', error: null }),
      press: async (_combo): Promise<OsActionResult> => ({ ok: true, backend: 'test-keyboard', error: null }),
    },
    clipboard: {
      read: async (): Promise<ClipboardReadResult> => ({ ok: true, text: 'clip', error: null }),
      write: async (_text: string): Promise<OsActionResult> => ({ ok: true, backend: 'test-clipboard', error: null }),
    },
    windows: {
      control: async (req: WindowControlRequest): Promise<WindowControlOutcome> => ({
        ok: true, backend: 'test-windows', error: null, action: req.action,
        matchedTitle: 'Stub Window', matchedProcess: 'stub',
      }),
    },
    screenCapture: {
      capture: async (): Promise<ScreenCaptureOutcome> => ({
        ok: true, pngBase64: Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex').toString('base64'),
        width: 640, height: 360, sourceName: 'Stub Screen', error: null,
      }),
    },
    ...over,
  };
}

/** Every gate closed (the default state after install). */
const noGate: ToolExecContext = {
  allowCommandExecution: false, allowPointerControl: false,
  allowKeyboardControl: false, allowClipboardControl: false, allowWindowControl: false,
  allowFileWrite: false, allowScreenCapture: false,
};
/** Command gate armed; every other gate closed (the v1.6 default). */
const armed: ToolExecContext = { ...noGate, allowCommandExecution: true };
/** Pointer gate armed; command gate closed. */
const pointerArmed: ToolExecContext = { ...noGate, allowPointerControl: true };
/** Just the named v1.7 gate armed (for the independence tests). */
function onlyGate(gate: keyof ToolExecContext): ToolExecContext {
  return { ...noGate, [gate]: true };
}

describe('ToolRegistry specs', () => {
  it('exposes twenty tools with JSON-serializable OpenAI declarations', () => {
    const reg = new ToolRegistry(fakeDeps());
    const specs = reg.specs();
    expect(specs.map(s => s.name).sort()).toEqual([
      'clipboard', 'command_run', 'fs_read_text', 'fs_search', 'fs_write_text',
      'key_inject', 'net_diagnostics', 'pointer', 'power_status', 'reminder', 'research',
      'screen_info', 'screenshot', 'shell_open', 'system_info', 'task', 'web_fetch',
      'web_search', 'window_control', 'window_list',
    ]);
    const decl = reg.declarations();
    expect(decl.length).toBe(20);
    for (const d of decl) {
      expect(d.type).toBe('function');
      expect(d.function.name.length).toBeGreaterThan(0);
      expect(d.function.description.length).toBeGreaterThan(0);
      // must round-trip through JSON without loss
      expect(JSON.parse(JSON.stringify(d))).toEqual(d);
    }
    expect(toolDeclarations(specs).length).toBe(specs.length);
  });

  it('marks only the writing tools as act-risk', () => {
    const reg = new ToolRegistry(fakeDeps());
    const acts = reg.specs().filter(s => s.risk === 'act').map(s => s.name);
    // reminder is act-risk: it writes durable state even though it is harmless.
    // pointer is act-risk: it drives the real mouse. The v1.7 OS hands (keyboard,
    // clipboard, window control, file writing, screenshots) all change the real
    // machine, so they are act-risk too. screen_info stays read-only.
    expect(acts.sort()).toEqual([
      'clipboard', 'command_run', 'fs_write_text', 'key_inject', 'pointer',
      'reminder', 'screenshot', 'shell_open', 'task', 'window_control',
    ]);
    expect(reg.specs().find(s => s.name === 'screen_info')?.risk).toBe('read');
  });
});

describe('isSensitivePath', () => {
  it('withholds credential-like paths in both notations', () => {
    expect(isSensitivePath('/home/z/.ssh/id_rsa')).toBe(true);
    expect(isSensitivePath('C:\\Users\\z\\.ssh\\id_rsa')).toBe(true);
    expect(isSensitivePath('/home/z/.aws/credentials')).toBe(true);
    expect(isSensitivePath('/home/z/secrets/token.txt')).toBe(true);
    expect(isSensitivePath('/home/z/backup.pem')).toBe(true);
    expect(isSensitivePath('/home/z/.env')).toBe(true);
    expect(isSensitivePath('/home/z/.config/fairy/fairy-keys.json')).toBe(true);
  });
  it('passes ordinary files', () => {
    expect(isSensitivePath('/home/z/Documents/notes.txt')).toBe(false);
    expect(isSensitivePath('/home/z/thesis_final_v2.docx')).toBe(false);
  });
});

describe('system_info / power_status / window_list', () => {
  it('system_info reports real measured values from this process', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('system_info', '{}', noGate);
    expect(r.ok).toBe(true);
    const payload = JSON.parse(r.json) as { platform: string; hostname: string; cpu: { cores: number } };
    expect(payload.platform).toBe(process.platform);
    expect(payload.hostname.length).toBeGreaterThan(0);
    expect(payload.cpu.cores).toBeGreaterThan(0);
    expect(r.summary).toContain('cores');
  });

  it('power_status is honest about mains power and about batteries', async () => {
    const mains = new ToolRegistry(fakeDeps());
    const r1 = await mains.execute('power_status', '{}', noGate);
    expect(r1.ok).toBe(true);
    expect(JSON.parse(r1.json)).toMatchObject({ hasBattery: false, power: 'mains' });

    const charged = new ToolRegistry(fakeDeps({ battery: () => ({ hasBattery: true, isCharging: false, percent: 57 }) }));
    const r2 = await charged.execute('power_status', '{}', noGate);
    expect(JSON.parse(r2.json)).toMatchObject({ hasBattery: true, percent: 57, charging: false });
    expect(r2.summary).toContain('57%');
  });

  it('window_list reports the H.D.D. link honestly when the broker is offline', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('window_list', '{}', noGate);
    expect(r.ok).toBe(true);
    expect(JSON.parse(r.json)).toMatchObject({ available: false });
    expect(r.summary).toContain('offline');
  });

  it('window_list enumerates broker windows when the link is up', async () => {
    const reg = new ToolRegistry(fakeDeps({
      brokerWindows: async () => [
        { handle: 1, title: 'Deep Space Nine - S02E14', process: 'vlc' },
        { handle: 2, title: 'work.xlsx - Excel', process: 'excel' },
      ],
    }));
    const r = await reg.execute('window_list', '{}', noGate);
    const payload = JSON.parse(r.json) as { available: boolean; count: number; windows: { title: string }[] };
    expect(payload.available).toBe(true);
    expect(payload.count).toBe(2);
    expect(payload.windows[0]?.title).toContain('Deep Space');
  });
});

describe('fs_search', () => {
  it('finds files case-insensitively under the root', async () => {
    mkdirSync(path.join(root, 'deep', 'nested'), { recursive: true });
    writeFileSync(path.join(root, 'notes.txt'), 'hello');
    writeFileSync(path.join(root, 'deep', 'nested', 'Photo.JPG'), 'img');
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('fs_search', JSON.stringify({ query: 'photo' }), noGate);
    expect(r.ok).toBe(true);
    const payload = JSON.parse(r.json) as { matches: { name: string; path: string }[]; truncated: boolean };
    expect(payload.matches.length).toBe(1);
    expect(payload.matches[0]?.name).toBe('Photo.JPG');
    expect(payload.truncated).toBe(false);
  });

  it('excludes sensitive files from results', async () => {
    writeFileSync(path.join(root, 'notes.txt'), 'hello');
    writeFileSync(path.join(root, 'auth_token.txt'), 'secret');
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('fs_search', JSON.stringify({ query: 'token' }), noGate);
    const payload = JSON.parse(r.json) as { matches: unknown[] };
    expect(payload.matches.length).toBe(0);
  });

  it('rejects path-shaped queries and bad arguments', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const slash = await reg.execute('fs_search', JSON.stringify({ query: 'a/b' }), noGate);
    expect(slash.ok).toBe(false);
    const bad = await reg.execute('fs_search', '{not json', noGate);
    expect(bad.ok).toBe(false);
    expect(JSON.parse(bad.json)).toMatchObject({ error: expect.stringContaining('not valid JSON') });
  });
});

describe('fs_read_text', () => {
  it('reads a text file inside the root and reports its size', async () => {
    writeFileSync(path.join(root, 'report.txt'), 'Detected: all systems nominal.');
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('fs_read_text', JSON.stringify({ path: path.join(root, 'report.txt') }), noGate);
    expect(r.ok).toBe(true);
    const payload = JSON.parse(r.json) as { content: string; bytes: number };
    expect(payload.content).toContain('nominal');
    expect(payload.bytes).toBeGreaterThan(10);
  });

  it('refuses paths that escape the root', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('fs_read_text', JSON.stringify({ path: '/etc/passwd' }), noGate);
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.json)).toMatchObject({ error: expect.stringContaining('inside') });
  });

  it('withholds credential-like files even inside the root', async () => {
    writeFileSync(path.join(root, 'id_rsa'), 'PRIVATE KEY MATERIAL');
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('fs_read_text', JSON.stringify({ path: path.join(root, 'id_rsa') }), noGate);
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.json)).toMatchObject({ error: expect.stringContaining('withheld') });
  });

  it('refuses binary files', async () => {
    writeFileSync(path.join(root, 'blob.bin'), Buffer.from([0x00, 0x01, 0x02, 0x00]));
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('fs_read_text', JSON.stringify({ path: path.join(root, 'blob.bin') }), noGate);
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.json)).toMatchObject({ error: expect.stringContaining('binary') });
  });
});

describe('net_diagnostics', () => {
  it('probes DNS and TCP latency without transmitting user data', async () => {
    const reg = new ToolRegistry(fakeDeps({
      dnsResolve: async () => ['104.16.132.229'],
      tcpConnect: async () => 23,
    }));
    const r = await reg.execute('net_diagnostics', JSON.stringify({ host: 'example.com' }), noGate);
    expect(r.ok).toBe(true);
    const payload = JSON.parse(r.json) as {
      host: string;
      dns: { ok: boolean; addresses: string[] };
      tcp: { port: number; reachable: boolean; latencyMs: number }[];
    };
    expect(payload.host).toBe('example.com');
    expect(payload.dns.ok).toBe(true);
    expect(payload.tcp.every(t => t.reachable && t.latencyMs === 23)).toBe(true);
  });

  it('reports unreachable ports honestly', async () => {
    const reg = new ToolRegistry(fakeDeps({
      dnsResolve: async () => { throw new Error('NXDOMAIN'); },
      tcpConnect: async () => { throw new Error('connect ECONNREFUSED'); },
    }));
    const r = await reg.execute('net_diagnostics', '{}', noGate);
    expect(r.ok).toBe(true);
    const payload = JSON.parse(r.json) as { dns: { ok: boolean }; tcp: { reachable: boolean }[] };
    expect(payload.dns.ok).toBe(false);
    expect(payload.tcp.every(t => !t.reachable)).toBe(true);
    expect(r.summary).toContain('0/2');
  });
});

describe('shell_open', () => {
  it('opens http(s) URLs through the injected opener', async () => {
    const opened: string[] = [];
    const reg = new ToolRegistry(fakeDeps({ openExternal: async url => { opened.push(url); } }));
    const r = await reg.execute('shell_open', JSON.stringify({ target: 'https://example.com/page' }), noGate);
    expect(r.ok).toBe(true);
    expect(opened).toEqual(['https://example.com/page']);
    expect(JSON.parse(r.json)).toMatchObject({ opened: 'url' });
  });

  it('opens paths inside the root through openPath', async () => {
    const opened: string[] = [];
    writeFileSync(path.join(root, 'doc.pdf'), 'pdf');
    const reg = new ToolRegistry(fakeDeps({ openPath: async p => { opened.push(p); return ''; } }));
    const r = await reg.execute('shell_open', JSON.stringify({ target: path.join(root, 'doc.pdf') }), noGate);
    expect(r.ok).toBe(true);
    expect(opened.length).toBe(1);
    expect(opened[0]).toContain('doc.pdf');
  });

  it('refuses non-http protocols and paths outside the root', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const scheme = await reg.execute('shell_open', JSON.stringify({ target: 'file:///etc/passwd' }), noGate);
    expect(scheme.ok).toBe(false);
    const escaped = await reg.execute('shell_open', JSON.stringify({ target: '/etc/hosts' }), noGate);
    expect(escaped.ok).toBe(false);
  });
});

describe('command_run', () => {
  it('refuses while Master has not armed it, with instructions', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const r = await reg.execute('command_run', JSON.stringify({ command: 'whoami' }), noGate);
    expect(r.ok).toBe(false);
    const payload = JSON.parse(r.json) as { error: string; hint: string };
    expect(payload.error).toContain('disabled');
    expect(payload.hint).toContain('Status tab');
  });

  it('rejects non-allowlisted commands and shell-syntax arguments', async () => {
    const reg = new ToolRegistry(fakeDeps());
    const evil = await reg.execute('command_run', JSON.stringify({ command: 'curl' }), armed);
    expect(evil.ok).toBe(false);
    expect(JSON.parse(evil.json)).toMatchObject({ error: expect.stringContaining('not allowlisted') });

    const injected = await reg.execute(
      'command_run',
      JSON.stringify({ command: 'ls', args: ['-la; rm -rf /'] }),
      armed,
    );
    expect(injected.ok).toBe(false);
    expect(JSON.parse(injected.json)).toMatchObject({ error: expect.stringContaining('rejected') });
  });

  it('runs a real allowlisted command with a stripped environment', async () => {
    process.env.FAIRY_TEST_SECRET = 'leak-me-not';
    const seen: { cmd: string; args: string[]; env: NodeJS.ProcessEnv }[] = [];
    const realSpawn: SystemDeps['spawn'] = (command, args, opts) =>
      new Promise(resolve => {
        seen.push({ cmd: command, args, env: opts.env });
        execFile(command, args, { timeout: opts.timeoutMs, cwd: opts.cwd, env: opts.env }, (err, stdout) => {
          resolve({
            code: err ? 1 : 0,
            stdout: String(stdout ?? ''),
            stderr: '',
            timedOut: false,
          });
        });
      });
    try {
      const reg = new ToolRegistry(fakeDeps({ spawn: realSpawn }));
      const r = await reg.execute('command_run', JSON.stringify({ command: 'whoami' }), armed);
      expect(r.ok).toBe(true);
      const payload = JSON.parse(r.json) as { exitCode: number; stdout: string };
      expect(payload.exitCode).toBe(0);
      expect(payload.stdout.trim().length).toBeGreaterThan(0);
      expect(seen[0]?.env['FAIRY_TEST_SECRET']).toBeUndefined(); // env filtered
      expect(seen[0]?.env['PATH']).toBeDefined();
    } finally {
      delete process.env.FAIRY_TEST_SECRET;
    }
  });
});

describe('screen_info and pointer (v1.6)', () => {
  it('screen_info reports displays, cursor and honest pointer availability', async () => {
    const base = fakeDeps();
    const reg = new ToolRegistry(fakeDeps({
      pointer: { ...base.pointer, info: async () => ({
        availability: { ok: true, backend: 'linux-xtest', reason: null, detail: 'XTest ok' },
        displays: [
          { id: '1', label: 'Primary', bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1, primary: true },
          { id: '2', label: 'Left', bounds: { x: -1280, y: 0, width: 1280, height: 1024 }, scaleFactor: 1, primary: false },
        ],
        cursor: { x: -20, y: 300 },
      }) },
    }));
    const r = await reg.execute('screen_info', '{}', noGate);
    expect(r.ok).toBe(true);
    const payload = JSON.parse(r.json) as {
      displays: { id: string; bounds: { x: number } }[];
      cursor: { x: number; y: number };
      pointerControl: { available: boolean; backend: string; reason: string | null };
    };
    expect(payload.displays).toHaveLength(2);
    expect(payload.displays[1]?.bounds.x).toBe(-1280);
    expect(payload.cursor).toEqual({ x: -20, y: 300 });
    expect(payload.pointerControl).toMatchObject({ available: true, backend: 'linux-xtest', reason: null });
    expect(r.summary).toBe('2 displays · pointer available');

    const denied = await new ToolRegistry(fakeDeps()).execute('screen_info', '{}', noGate);
    expect(JSON.parse(denied.json)).toMatchObject({ pointerControl: { available: false, reason: 'not attached in this test double' } });
    expect(denied.summary).toContain('pointer unavailable');
  });

  it('pointer refuses while the pointer gate is closed, even when the command gate is armed', async () => {
    let touched = 0;
    const base = fakeDeps();
    const reg = new ToolRegistry(fakeDeps({
      pointer: {
        ...base.pointer,
        move: async () => { touched++; throw new Error('backend must not run while gated'); },
        click: async () => { touched++; throw new Error('backend must not run while gated'); },
      },
    }));
    for (const ctx of [noGate, armed]) {
      const r = await reg.execute('pointer', JSON.stringify({ action: 'click', x: 10, y: 20 }), ctx);
      expect(r.ok).toBe(false);
      const payload = JSON.parse(r.json) as { error: string; hint: string };
      expect(payload.error).toContain('disabled');
      expect(payload.hint).toContain('Desktop pointer control');
      expect(payload.hint).toContain('Status tab');
      expect(r.summary).toContain('needs Master\'s toggle');
    }
    expect(touched).toBe(0);
  });

  it('pointer forwards move and click with validated defaults and rejects write-like extras', async () => {
    const calls: unknown[] = [];
    const base = fakeDeps();
    const reg = new ToolRegistry(fakeDeps({
      pointer: {
        info: base.pointer.info,
        move: async (x, y) => {
          calls.push(['move', x, y]);
          return { ok: true, action: 'move', x, y, clamped: false, displayId: '1', button: null, count: null, backend: 'test-backend', error: null, durationMs: 2 };
        },
        click: async (x, y, button, count) => {
          calls.push(['click', x, y, button, count]);
          return { ok: true, action: 'click', x, y, clamped: false, displayId: '1', button, count, backend: 'test-backend', error: null, durationMs: 3 };
        },
      },
    }));
    const moved = await reg.execute('pointer', JSON.stringify({ action: 'move', x: -40, y: 12 }), pointerArmed);
    expect(moved.ok).toBe(true);
    expect(moved.summary).toBe('move · -40,12');

    const clicked = await reg.execute('pointer', JSON.stringify({ action: 'click', x: 300, y: 400, button: 'right', count: 2 }), pointerArmed);
    expect(clicked.ok).toBe(true);
    expect(JSON.parse(clicked.json)).toMatchObject({ action: 'click', button: 'right', count: 2, x: 300, y: 400, clamped: false });
    expect(clicked.summary).toBe('click right ×2 · 300,400');

    const defaulted = await reg.execute('pointer', JSON.stringify({ action: 'click', x: 5, y: 6 }), pointerArmed);
    expect(defaulted.ok).toBe(true);
    expect(defaulted.summary).toBe('click left · 5,6');

    // The tool layer passes the edge coordinate through untouched; clamping to a
    // real display is the pointer service's job (covered in pointer.test.ts).
    const edge = await reg.execute('pointer', JSON.stringify({ action: 'move', x: 99999, y: 99999 }), pointerArmed);
    expect(edge.ok).toBe(true);
    expect(edge.summary).toBe('move · 99999,99999');

    expect(calls).toEqual([
      ['move', -40, 12],
      ['click', 300, 400, 'right', 2],
      ['click', 5, 6, 'left', 1],
      ['move', 99999, 99999],
    ]);
  });

  it('pointer rejects malformed coordinates, buttons and counts before touching the backend', async () => {
    const base = fakeDeps();
    let touched = 0;
    const reg = new ToolRegistry(fakeDeps({
      pointer: {
        info: base.pointer.info,
        move: async () => { touched++; throw new Error('should not run'); },
        click: async () => { touched++; throw new Error('should not run'); },
      },
    }));
    const bad = [
      { action: 'teleport', x: 0, y: 0 },
      { action: 'move', x: 1.5, y: 0 },
      { action: 'move', x: '10', y: 0 },
      { action: 'move', x: 0, y: 200000 },
      { action: 'click', x: 0, y: 0, button: 'thumb' },
      { action: 'click', x: 0, y: 0, count: 4 },
      { action: 'click', x: 0, y: 0, count: 1.5 },
      { action: 'click', x: 0, y: 0, shell: 'rm -rf' },
    ];
    for (const args of bad) {
      const r = await reg.execute('pointer', JSON.stringify(args), pointerArmed);
      expect(r.ok, JSON.stringify(args)).toBe(false);
    }
    expect(touched).toBe(0);
    // Not JSON at all is still a clean, model-facing refusal.
    const garbage = await reg.execute('pointer', 'not json', pointerArmed);
    expect(garbage.ok).toBe(false);
    expect(JSON.parse(garbage.json)).toMatchObject({ error: expect.stringContaining('not valid JSON') });
  });

  it('pointer reports a backend refusal verbatim and as a failure', async () => {
    const base = fakeDeps();
    const reg = new ToolRegistry(fakeDeps({
      pointer: {
        info: base.pointer.info,
        move: async (x, y) => ({
          ok: false, action: 'move', x, y, clamped: false, displayId: '', button: null, count: null,
          backend: 'linux-xtest', error: 'Wayland session: global pointer injection is blocked', durationMs: 1,
        }),
        click: async () => { throw new Error('unused'); },
      },
    }));
    const r = await reg.execute('pointer', JSON.stringify({ action: 'move', x: 1, y: 2 }), pointerArmed);
    expect(r.ok).toBe(false);
    expect(JSON.parse(r.json)).toMatchObject({ ok: false, error: 'Wayland session: global pointer injection is blocked' });
    expect(r.summary).toContain('failed');
    expect(r.summary).toContain('Wayland');
  });
});

describe('buildSystemSnapshot', () => {
  it('measures the real device this process runs on', () => {
    const snap = buildSystemSnapshot(fakeDeps({
      battery: () => ({ hasBattery: true, isCharging: true, percent: 88 }),
    }));
    expect(snap.platform).toBe(process.platform);
    expect(snap.cores).toBeGreaterThan(0);
    expect(snap.memoryTotalMb).toBeGreaterThan(0);
    expect(snap.battery).toMatchObject({ percent: 88, isCharging: true });
    expect(snap.displays).toEqual([{ width: 1920, height: 1080 }]);
    expect(snap.runtime.node).toBe('24.0.0');
  });
});
