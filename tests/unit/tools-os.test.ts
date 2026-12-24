import { describe, it, expect, beforeEach, afterEach, vi, type Mock } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, mkdirSync, readFileSync, symlinkSync, existsSync, statSync, readdirSync, realpathSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  ToolRegistry,
  type SystemDeps,
  type ToolExecContext,
} from '../../src/system/tools.js';
import type { PointerInfo } from '../../src/system/pointer.js';
import type {
  ClipboardReadResult,
  OsActionResult,
  OsKeyCombo,
  ScreenCaptureOutcome,
  WindowControlOutcome,
  WindowControlRequest,
} from '../../src/system/os-control.js';

let root = '';
let outside = '';

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'fairy-os-tools-'));
  outside = mkdtempSync(path.join(tmpdir(), 'fairy-os-outside-'));
});
afterEach(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

const PNG_HEAD = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');

interface Spies {
  type: Mock<(text: string) => Promise<OsActionResult>>;
  press: Mock<(combo: OsKeyCombo) => Promise<OsActionResult>>;
  clipRead: Mock<() => Promise<ClipboardReadResult>>;
  clipWrite: Mock<(text: string) => Promise<OsActionResult>>;
  control: Mock<(req: WindowControlRequest) => Promise<WindowControlOutcome>>;
  capture: Mock<() => Promise<ScreenCaptureOutcome>>;
}

function makeDeps(over: Partial<SystemDeps> = {}): { deps: SystemDeps; spy: Spies } {
  const spy: Spies = {
    type: vi.fn(async (_text: string): Promise<OsActionResult> => ({ ok: true, backend: 'test-keyboard', error: null })),
    press: vi.fn(async (_combo: OsKeyCombo): Promise<OsActionResult> => ({ ok: true, backend: 'test-keyboard', error: null })),
    clipRead: vi.fn(async (): Promise<ClipboardReadResult> => ({ ok: true, text: 'clip', error: null })),
    clipWrite: vi.fn(async (_text: string): Promise<OsActionResult> => ({ ok: true, backend: 'test-clipboard', error: null })),
    control: vi.fn(async (req: WindowControlRequest): Promise<WindowControlOutcome> => ({
      ok: true, backend: 'test-windows', error: null, action: req.action,
      matchedTitle: 'Notes — Stub', matchedProcess: 'stub.exe',
    })),
    capture: vi.fn(async (): Promise<ScreenCaptureOutcome> => ({
      ok: true, pngBase64: PNG_HEAD.toString('base64'), width: 640, height: 360, sourceName: 'Stub Screen', error: null,
    })),
  };
  const deps: SystemDeps = {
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
    webSearch: async (q: string) => `web_search("${q}") at 2026-12-12T00:00:00.000Z\n\nstub`,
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
        availability: { ok: false, backend: 'test-backend', reason: 'not attached', detail: null },
        displays: [], cursor: null,
      }),
      move: async () => ({
        ok: true, action: 'move', x: 0, y: 0, clamped: false, displayId: '1', button: null, count: null, backend: 'test', error: null, durationMs: 1,
      }),
      click: async () => ({
        ok: true, action: 'click', x: 0, y: 0, clamped: false, displayId: '1', button: 'left', count: 1, backend: 'test', error: null, durationMs: 1,
      }),
    },
    keyboard: { type: (text) => spy.type(text), press: (combo) => spy.press(combo) },
    clipboard: { read: () => spy.clipRead(), write: (text) => spy.clipWrite(text) },
    windows: { control: (req) => spy.control(req) },
    screenCapture: { capture: () => spy.capture() },
    ...over,
  };
  return { deps, spy };
}

const GATE_KEYS: (keyof ToolExecContext)[] = [
  'allowCommandExecution', 'allowPointerControl', 'allowKeyboardControl', 'allowClipboardControl',
  'allowWindowControl', 'allowFileWrite', 'allowScreenCapture',
];

/** All gates armed except the ones named. */
function gatesOff(...off: (keyof ToolExecContext)[]): ToolExecContext {
  const ctx = Object.fromEntries(GATE_KEYS.map(k => [k, true])) as unknown as ToolExecContext;
  for (const k of off) ctx[k] = false;
  return ctx;
}
const allOff: ToolExecContext = gatesOff(...GATE_KEYS);

function payload(res: { json: string }): Record<string, unknown> {
  return JSON.parse(res.json) as Record<string, unknown>;
}

// ── Gate-before-backend matrix ──────────────────────────────────────────────

describe('v1.7 gates: each switch guards exactly its own tool, before any backend runs', () => {
  const cases: { tool: string; args: Record<string, unknown>; gate: keyof ToolExecContext; toggle: string; spy: keyof Spies }[] = [
    { tool: 'key_inject', args: { action: 'type', text: 'hi' }, gate: 'allowKeyboardControl', toggle: 'Keyboard control', spy: 'type' },
    { tool: 'key_inject', args: { action: 'key', combo: 'ctrl+c' }, gate: 'allowKeyboardControl', toggle: 'Keyboard control', spy: 'press' },
    { tool: 'clipboard', args: { op: 'read' }, gate: 'allowClipboardControl', toggle: 'Clipboard access', spy: 'clipRead' },
    { tool: 'clipboard', args: { op: 'write', text: 'x' }, gate: 'allowClipboardControl', toggle: 'Clipboard access', spy: 'clipWrite' },
    { tool: 'window_control', args: { action: 'focus', titleContains: 'Notes' }, gate: 'allowWindowControl', toggle: 'Window control', spy: 'control' },
    { tool: 'screenshot', args: {}, gate: 'allowScreenCapture', toggle: 'Screen capture', spy: 'capture' },
  ];

  for (const c of cases) {
    it(`${c.tool} ${JSON.stringify(c.args)} refuses with only ${c.gate} off, even when the other six gates are armed`, async () => {
      const { deps, spy } = makeDeps();
      const reg = new ToolRegistry(deps);
      const res = await reg.execute(c.tool, JSON.stringify(c.args), gatesOff(c.gate));
      expect(res.ok).toBe(false);
      const body = payload(res);
      expect(String(body['error'])).toContain('disabled');
      expect(String(body['hint'])).toContain(c.toggle);
      expect(String(body['hint'])).toContain('Status tab');
      expect(spy[c.spy]).not.toHaveBeenCalled();
      expect(res.summary).toContain('needs Master');
    });
  }

  it('fs_write_text refuses with only allowFileWrite off and writes nothing', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'never.txt');
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'x' }), gatesOff('allowFileWrite'));
    expect(res.ok).toBe(false);
    expect(String(payload(res)['hint'])).toContain('File writing');
    expect(existsSync(target)).toBe(false);
  });

  it('the legacy command gate does not arm any v1.7 hand, and every gate closed refuses all five tools', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const calls: [string, Record<string, unknown>][] = [
      ['key_inject', { action: 'key', combo: 'enter' }],
      ['clipboard', { op: 'read' }],
      ['window_control', { action: 'minimize', process: 'notepad' }],
      ['fs_write_text', { path: path.join(root, 'a.txt'), content: 'a' }],
      ['screenshot', {}],
    ];
    for (const ctx of [allOff, gatesOff('allowPointerControl', 'allowKeyboardControl', 'allowClipboardControl', 'allowWindowControl', 'allowFileWrite', 'allowScreenCapture')]) {
      for (const [name, args] of calls) {
        const res = await reg.execute(name, JSON.stringify(args), ctx);
        expect(res.ok).toBe(false);
      }
    }
    for (const k of ['type', 'press', 'clipRead', 'clipWrite', 'control', 'capture'] as const) expect(spy[k]).not.toHaveBeenCalled();
    expect(existsSync(path.join(root, 'a.txt'))).toBe(false);
  });

  it('a closed gate wins even when the arguments are invalid (gate is checked first)', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const out = await reg.execute('key_inject', JSON.stringify({ action: 'explode', bogus: 1, text: 'x'.repeat(5000) }), allOff);
    expect(out.ok).toBe(false);
    expect(String(payload(out)['error'])).toContain('disabled');
    expect(spy.type).not.toHaveBeenCalled();
    expect(spy.press).not.toHaveBeenCalled();
  });
});

// ── key_inject ──────────────────────────────────────────────────────────────

describe('key_inject', () => {
  it('types text and forwards it verbatim to the keyboard backend', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const text = 'Hello, Master — naïve ✓';
    const res = await reg.execute('key_inject', JSON.stringify({ action: 'type', text }), gatesOff());
    expect(res.ok).toBe(true);
    expect(spy.type).toHaveBeenCalledWith(text);
    expect(payload(res)['chars']).toBe(text.length);
    expect(payload(res)['backend']).toBe('test-keyboard');
    expect(res.summary).toBe(`typed ${text.length} chars`);
  });

  it('presses a parsed key combo and reports the canonical label', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('key_inject', JSON.stringify({ action: 'key', combo: 'Shift + Ctrl + T' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(spy.press).toHaveBeenCalledWith({ modifiers: ['ctrl', 'shift'], key: 't' });
    expect(payload(res)['combo']).toBe('ctrl+shift+t');
    expect(res.summary).toBe('key ctrl+shift+t');
  });

  it('rejects unknown keys, extra arguments and mismatched fields before touching the backend', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const bad: Record<string, unknown>[] = [
      { action: 'type', text: 'x', command: 'rm -rf /' },
      { action: 'type' },
      { action: 'type', text: '' },
      { action: 'type', text: 'x'.repeat(2001) },
      { action: 'type', text: 'a\0b' },
      { action: 'type', text: 'x', combo: 'ctrl+c' },
      { action: 'type', text: 42 },
      { action: 'key' },
      { action: 'key', combo: 'ctrl+c', text: 'x' },
      { action: 'key', combo: 'ctrl+ctrl' + 'x'.repeat(70) },
      { action: 'key', combo: 'nonsense+key' },
      { action: 'say', text: 'x' },
    ];
    for (const args of bad) {
      const res = await reg.execute('key_inject', JSON.stringify(args), gatesOff());
      expect(res.ok).toBe(false);
      expect(payload(res)['error']).toBeDefined();
    }
    expect(spy.type).not.toHaveBeenCalled();
    expect(spy.press).not.toHaveBeenCalled();
  });

  it('accepts exactly 2000 typed characters', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('key_inject', JSON.stringify({ action: 'type', text: 'a'.repeat(2000) }), gatesOff());
    expect(res.ok).toBe(true);
    expect((spy.type.mock.calls[0]?.[0] as string).length).toBe(2000);
  });

  it('reports a backend refusal as a failure with the backend error verbatim', async () => {
    const { deps, spy } = makeDeps();
    spy.type.mockResolvedValueOnce({ ok: false, backend: 'linux-xtest-keyboard', error: 'Wayland session: XTest unavailable' });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('key_inject', JSON.stringify({ action: 'type', text: 'é' }), gatesOff());
    expect(res.ok).toBe(false);
    expect(payload(res)['error']).toBe('Wayland session: XTest unavailable');
    expect(res.summary).toContain('Wayland session');
  });

  it('reports a backend transport throw as an error result, not a crash', async () => {
    const { deps, spy } = makeDeps();
    spy.press.mockRejectedValueOnce(new Error('helper binary missing'));
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('key_inject', JSON.stringify({ action: 'key', combo: 'enter' }), gatesOff());
    expect(res.ok).toBe(false);
    expect(String(payload(res)['error'])).toContain('helper binary missing');
  });
});

// ── clipboard ───────────────────────────────────────────────────────────────

describe('clipboard', () => {
  it('reads and returns the text with a sensitivity note', async () => {
    const { deps, spy } = makeDeps();
    spy.clipRead.mockResolvedValueOnce({ ok: true, text: 'secret token abc', error: null });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('clipboard', JSON.stringify({ op: 'read' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(payload(res)).toMatchObject({ op: 'read', text: 'secret token abc', length: 16, truncated: false });
    expect(String(payload(res)['note'])).toContain('sensitive');
    expect(res.summary).toBe('clipboard read · 16 chars');
  });

  it('keeps oversized clipboard reads as valid JSON within the tool-result budget and flags truncation', async () => {
    const { deps, spy } = makeDeps();
    spy.clipRead.mockResolvedValueOnce({ ok: true, text: 'x'.repeat(12_345), error: null });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('clipboard', JSON.stringify({ op: 'read' }), gatesOff());
    expect(res.ok).toBe(true);
    // The envelope must stay parseable JSON (never cut mid-string) and under the 6000-char cap.
    expect(res.json.length).toBeLessThanOrEqual(6000);
    const body = payload(res);
    expect(body['truncated']).toBe(true);
    expect(body['length']).toBe(12_345);
    const shown = body['text'] as string;
    expect(shown.length).toBeGreaterThan(1000);
    expect(shown.length).toBeLessThan(12_345);
    expect(shown.startsWith('x'.repeat(1000))).toBe(true);
    expect(res.summary).toBe('clipboard read · 12345 chars');
  });

  it('keeps a small clipboard read complete and untruncated', async () => {
    const { deps, spy } = makeDeps();
    spy.clipRead.mockResolvedValueOnce({ ok: true, text: 'a'.repeat(4000), error: null });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('clipboard', JSON.stringify({ op: 'read' }), gatesOff());
    const body = payload(res);
    expect(body['truncated']).toBe(false);
    expect(body['text']).toBe('a'.repeat(4000));
    expect(res.json.length).toBeLessThanOrEqual(6000);
  });

  it('escapes hostile clipboard text (control chars, quotes) without breaking the JSON envelope', async () => {
    const { deps, spy } = makeDeps();
    spy.clipRead.mockResolvedValueOnce({ ok: true, text: '\u0001"\\'.repeat(2000), error: null });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('clipboard', JSON.stringify({ op: 'read' }), gatesOff());
    expect(res.json.length).toBeLessThanOrEqual(6000);
    const body = payload(res);
    expect(body['truncated']).toBe(true);
    expect(body['length']).toBe(6000);
  });

  it('reports a failed read honestly', async () => {
    const { deps, spy } = makeDeps();
    spy.clipRead.mockResolvedValueOnce({ ok: false, text: '', error: 'clipboard locked by another process' });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('clipboard', JSON.stringify({ op: 'read' }), gatesOff());
    expect(res.ok).toBe(false);
    expect(payload(res)['error']).toBe('clipboard locked by another process');
  });

  it('writes text and reports the count', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('clipboard', JSON.stringify({ op: 'write', text: 'hello' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(spy.clipWrite).toHaveBeenCalledWith('hello');
    expect(res.summary).toBe('clipboard written · 5 chars');
  });

  it('rejects malformed or mismatched arguments before the backend', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const bad: Record<string, unknown>[] = [
      { op: 'read', text: 'unexpected' },
      { op: 'write' },
      { op: 'write', text: '' },
      { op: 'write', text: 'x'.repeat(12_001) },
      { op: 'write', text: 'a\0b' },
      { op: 'copy', text: 'x' },
      { op: 'read', mime: 'image/png' },
    ];
    for (const args of bad) {
      const res = await reg.execute('clipboard', JSON.stringify(args), gatesOff());
      expect(res.ok).toBe(false);
    }
    expect(spy.clipRead).not.toHaveBeenCalled();
    expect(spy.clipWrite).not.toHaveBeenCalled();
  });
});

// ── window_control ──────────────────────────────────────────────────────────

describe('window_control', () => {
  it('forwards the action and selectors and reports the matched window', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('window_control', JSON.stringify({ action: 'minimize', titleContains: 'Notes', process: 'stub.exe' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(spy.control).toHaveBeenCalledWith({ action: 'minimize', titleContains: 'Notes', process: 'stub.exe' });
    expect(payload(res)).toMatchObject({ action: 'minimize', matchedTitle: 'Notes — Stub', matchedProcess: 'stub.exe' });
    expect(res.summary).toBe('minimize · Notes — Stub');
  });

  it('accepts a process-only selector and a title-only selector', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    await reg.execute('window_control', JSON.stringify({ action: 'focus', process: 'firefox' }), gatesOff());
    expect(spy.control).toHaveBeenLastCalledWith({ action: 'focus', process: 'firefox' });
    await reg.execute('window_control', JSON.stringify({ action: 'restore', titleContains: 'Report' }), gatesOff());
    expect(spy.control).toHaveBeenLastCalledWith({ action: 'restore', titleContains: 'Report' });
  });

  it('rejects missing selectors, unknown actions, oversized selectors and extra keys', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const bad: Record<string, unknown>[] = [
      { action: 'focus' },
      { action: 'close', titleContains: 'Notes' },
      { action: 'focus', titleContains: '' },
      { action: 'focus', titleContains: 't'.repeat(161) },
      { action: 'focus', process: 'p'.repeat(81) },
      { action: 'focus', titleContains: 'Notes', hwnd: 1234 },
      { titleContains: 'Notes' },
    ];
    for (const args of bad) {
      const res = await reg.execute('window_control', JSON.stringify(args), gatesOff());
      expect(res.ok).toBe(false);
    }
    expect(spy.control).not.toHaveBeenCalled();
  });

  it('reports "no match" and unsupported actions verbatim as failures', async () => {
    const { deps, spy } = makeDeps();
    spy.control.mockResolvedValueOnce({
      ok: false, backend: 'win32-user32-window', error: 'no visible window matched titleContains "Nope"',
      action: 'focus', matchedTitle: null, matchedProcess: null,
    });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('window_control', JSON.stringify({ action: 'focus', titleContains: 'Nope' }), gatesOff());
    expect(res.ok).toBe(false);
    expect(payload(res)['matchedTitle']).toBeNull();
    expect(res.summary).toContain('no visible window matched');
    expect(String(payload(res)['error'])).toContain('Nope');
  });
});

// ── fs_write_text ───────────────────────────────────────────────────────────

describe('fs_write_text', () => {
  it('creates a new file and reports path, bytes and created:true', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'note.txt');
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'héllo' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('héllo');
    expect(payload(res)).toMatchObject({ op: 'write', bytes: Buffer.byteLength('héllo', 'utf8'), created: true, overwrote: false });
    expect(res.summary).toBe('wrote 6B → note.txt');
  });

  it('refuses to overwrite an existing file unless overwrite:true, then overwrites when armed', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'existing.txt');
    writeFileSync(target, 'old');
    const refused = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'new' }), gatesOff());
    expect(refused.ok).toBe(false);
    expect(String(payload(refused)['error'])).toContain('overwrite:true');
    expect(readFileSync(target, 'utf8')).toBe('old');
    const ok = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'new', overwrite: true }), gatesOff());
    expect(ok.ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('new');
    expect(payload(ok)).toMatchObject({ created: false, overwrote: true });
  });

  it('appends without needing overwrite', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'log.txt');
    writeFileSync(target, 'line1\n');
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'line2\n', op: 'append' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('line1\nline2\n');
    expect(res.summary).toBe('appended 6B → log.txt');
  });

  it('requires createDirs:true for a missing parent and creates nested folders with it', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'a', 'b', 'c', 'deep.txt');
    const refused = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'x' }), gatesOff());
    expect(refused.ok).toBe(false);
    expect(String(payload(refused)['error'])).toContain('createDirs:true');
    expect(existsSync(target)).toBe(false);
    const ok = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: 'x', createDirs: true }), gatesOff());
    expect(ok.ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('x');
  });

  it('writes an empty file as valid content', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'empty.txt');
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: target, content: '' }), gatesOff());
    expect(res.ok).toBe(true);
    expect(readFileSync(target, 'utf8')).toBe('');
    expect(payload(res)['bytes']).toBe(0);
  });

  it('refuses credential-like paths, traversal and symlink escapes', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const outsideFile = path.join(outside, 'escaped.txt');
    symlinkSync(outside, path.join(root, 'linkdir'));
    symlinkSync(path.join(outside, 'target.txt'), path.join(root, 'dangling'));
    const bad = [
      { path: path.join(root, '.ssh', 'authorized_keys'), content: 'x', createDirs: true },
      { path: path.join(root, '.aws', 'credentials'), content: 'x', createDirs: true },
      { path: path.join(root, '..', path.basename(outside), 'escape.txt'), content: 'x' },
      { path: '../escape.txt', content: 'x' },
      { path: path.join(outside, 'outside.txt'), content: 'x' },
      { path: path.join(root, 'linkdir', 'escaped.txt'), content: 'x' },
      { path: path.join(root, 'dangling'), content: 'x' },
    ];
    for (const args of bad) {
      const res = await reg.execute('fs_write_text', JSON.stringify(args), gatesOff());
      expect(res.ok).toBe(false);
    }
    expect(existsSync(outsideFile)).toBe(false);
    expect(existsSync(path.join(root, '.ssh'))).toBe(false);
    expect(existsSync(path.join(root, '..', 'escape.txt'))).toBe(false);
  });

  it('resolves a relative path inside the root (the tool has no ambient cwd)', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: 'notes/todo.txt', content: 'ok', createDirs: true }), gatesOff());
    expect(res.ok).toBe(true);
    expect(payload(res)['path']).toBe(path.join(root, 'notes', 'todo.txt'));
    expect(readFileSync(path.join(root, 'notes', 'todo.txt'), 'utf8')).toBe('ok');
  });

  it('allows a symlink whose target stays inside the root', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const real = path.join(root, 'real.txt');
    writeFileSync(real, 'v1');
    symlinkSync(real, path.join(root, 'alias.txt'));
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: path.join(root, 'alias.txt'), content: 'v2', overwrite: true }), gatesOff());
    expect(res.ok).toBe(true);
    expect(readFileSync(real, 'utf8')).toBe('v2');
  });

  it('refuses directories and other non-regular targets', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const dir = path.join(root, 'adir');
    mkdirSync(dir);
    const res = await reg.execute('fs_write_text', JSON.stringify({ path: dir, content: 'x', overwrite: true }), gatesOff());
    expect(res.ok).toBe(false);
    expect(String(payload(res)['error'])).toContain('not a regular file');
  });

  it('rejects oversized content, NUL bytes, bad flags and unknown keys', async () => {
    const { deps } = makeDeps();
    const reg = new ToolRegistry(deps);
    const target = path.join(root, 'x.txt');
    const bad: Record<string, unknown>[] = [
      { path: target, content: 'x'.repeat(50_001) },
      { path: target, content: 'a\0b' },
      { path: target, content: 'x', op: 'delete' },
      { path: target, content: 'x', overwrite: 'yes' },
      { path: target, content: 'x', createDirs: 1 },
      { path: target, content: 5 },
      { path: target, content: 'x', mode: '0777' },
      { content: 'x' },
    ];
    for (const args of bad) {
      const res = await reg.execute('fs_write_text', JSON.stringify(args), gatesOff());
      expect(res.ok).toBe(false);
    }
    expect(existsSync(target)).toBe(false);
  });
});

// ── screenshot ──────────────────────────────────────────────────────────────

describe('screenshot', () => {
  it('saves the captured PNG under <root>/Fairy/screenshots with owner-only permissions', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('screenshot', '{}', gatesOff());
    expect(res.ok).toBe(true);
    expect(spy.capture).toHaveBeenCalledTimes(1);
    const body = payload(res);
    const saved = String(body['path']);
    const dir = path.join(root, 'Fairy', 'screenshots');
    expect(path.dirname(saved)).toBe(dir);
    expect(path.basename(saved)).toMatch(/^fairy-\d{8}T\d{6}Z-\d+\.png$/);
    expect(readFileSync(saved).equals(PNG_HEAD)).toBe(true);
    expect(body).toMatchObject({ width: 640, height: 360, bytes: PNG_HEAD.length, sourceName: 'Stub Screen' });
    expect(statSync(dir).mode & 0o777).toBe(0o700);
    expect(statSync(saved).mode & 0o777).toBe(0o600);
    expect(res.summary).toContain('640×360');
  });

  it('rejects any argument', async () => {
    const { deps, spy } = makeDeps();
    const reg = new ToolRegistry(deps);
    for (const args of [{ region: 'full' }, { display: 1 }, { save: false }]) {
      const res = await reg.execute('screenshot', JSON.stringify(args), gatesOff());
      expect(res.ok).toBe(false);
      expect(String(payload(res)['error'])).toContain('unexpected argument');
    }
    expect(spy.capture).not.toHaveBeenCalled();
  });

  it('reports capture failures honestly and writes no file', async () => {
    const { deps, spy } = makeDeps();
    spy.capture.mockResolvedValueOnce({
      ok: false, pngBase64: null, width: 0, height: 0, sourceName: null,
      error: 'the OS returned an empty frame — grant Screen Recording permission',
    });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('screenshot', '{}', gatesOff());
    expect(res.ok).toBe(false);
    expect(String(payload(res)['error'])).toContain('Screen Recording');
    expect(existsSync(path.join(root, 'Fairy', 'screenshots'))).toBe(false);
  });

  it('refuses a non-PNG payload and does not save it', async () => {
    const { deps, spy } = makeDeps();
    spy.capture.mockResolvedValueOnce({ ok: true, pngBase64: Buffer.from('not a png at all').toString('base64'), width: 10, height: 10, sourceName: 'X', error: null });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('screenshot', '{}', gatesOff());
    expect(res.ok).toBe(false);
    expect(payload(res)['error']).toBe('capture backend did not return a PNG image');
    const dir = path.join(root, 'Fairy', 'screenshots');
    expect(existsSync(dir) ? readdirSync(dir).length : 0).toBe(0);
  });

  it('refuses an empty payload and an oversized image', async () => {
    const { deps, spy } = makeDeps();
    spy.capture.mockResolvedValueOnce({ ok: true, pngBase64: '', width: 10, height: 10, sourceName: 'X', error: null });
    const reg = new ToolRegistry(deps);
    const empty = await reg.execute('screenshot', '{}', gatesOff());
    expect(empty.ok).toBe(false);
    const huge = Buffer.concat([PNG_HEAD, Buffer.alloc(25 * 1024 * 1024)]);
    spy.capture.mockResolvedValueOnce({ ok: true, pngBase64: huge.toString('base64'), width: 9999, height: 9999, sourceName: 'X', error: null });
    const big = await reg.execute('screenshot', '{}', gatesOff());
    expect(big.ok).toBe(false);
    expect(String(payload(big)['error'])).toContain('cap is');
    const dir = path.join(root, 'Fairy', 'screenshots');
    expect(existsSync(dir) ? readdirSync(dir) : []).toEqual([]);
  });

  it('works when the configured root is itself reached through a symlink (macOS /var → /private/var)', async () => {
    const viaLink = path.join(outside, 'rootlink');
    symlinkSync(root, viaLink);
    const { deps } = makeDeps({ roots: () => [viaLink] });
    const reg = new ToolRegistry(deps);
    const res = await reg.execute('screenshot', '{}', gatesOff());
    expect(res.ok).toBe(true);
    // The write must land in the real root, not beside the link.
    expect(existsSync(path.join(realpathSync(root), 'Fairy', 'screenshots'))).toBe(true);
  });
});
