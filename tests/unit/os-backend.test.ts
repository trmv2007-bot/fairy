// v1.7 OS keyboard + window control backends: the three platform helper command
// lines, honest probes, cached-success behaviour and the real Linux C helpers
// (compiled with the system compiler and checked for honest failures without X).
import { describe, it, expect } from 'vitest';
import { mkdtempSync, rmSync, existsSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import {
  ACCESSIBILITY_REASON,
  DARWIN_KEYBOARD_BACKEND,
  DARWIN_KEYCODES,
  DARWIN_MODIFIER_KEYCODES,
  DARWIN_WINDOW_BACKEND,
  LINUX_KEYBOARD_BACKEND,
  LINUX_KEYBOARD_SOURCE,
  LINUX_WINDOW_BACKEND,
  LINUX_WINDOW_SOURCE,
  WIN32_KEYBOARD_BACKEND,
  WIN32_MODIFIER_VK,
  WIN32_VK,
  WIN32_WINDOW_BACKEND,
  WIN32_WINDOW_CSHARP,
  buildDarwinKeyboardArgs,
  buildDarwinWindowArgs,
  buildLinuxKeyboardArgs,
  buildLinuxWindowArgs,
  buildWin32KeyboardScript,
  buildWin32WindowScript,
  createKeyboardInjector,
  createWindowController,
  darwinComboKeycodes,
  describeNoMatch,
  linuxCompileArgs,
  linuxKeyboardUnavailableReason,
  linuxWindowUnavailableReason,
  nodeProcessRunner,
  parseWindowHelperLine,
  win32ComboVks,
  win32PowerShellArgs,
  type KeyboardInjector,
  type OsBackendEnv,
  type PointerProcessOptions,
  type PointerProcessOutcome,
  type PointerProcessRunner,
  type WindowController,
} from '../../src/desktop/os/backend.js';
import { nodeProcessRunner as pointerNodeProcessRunner } from '../../src/desktop/pointer/backend.js';
import { parseKeyCombo } from '../../src/system/os-control.js';

// ── helpers ─────────────────────────────────────────────────────────────────

interface Call { file: string; args: string[]; opts: PointerProcessOptions }

function fakeRunner(handler: (file: string, args: string[], opts: PointerProcessOptions) => Partial<PointerProcessOutcome> | Promise<Partial<PointerProcessOutcome>>) {
  const calls: Call[] = [];
  const run: PointerProcessRunner = async (file, args, opts) => {
    calls.push({ file, args, opts });
    const r = await handler(file, args, opts);
    return { code: 0, stdout: '', stderr: '', timedOut: false, ...r };
  };
  return { run, calls };
}

const OK: Partial<PointerProcessOutcome> = { code: 0, stdout: 'ok\n' };

function envFor(platform: NodeJS.Platform, run: PointerProcessRunner, extra: Partial<OsBackendEnv> = {}): OsBackendEnv {
  return { platform, env: {}, cacheDir: '/unused-should-not-be-created', run, ...extra };
}

function decodePowerShell(args: string[]): string {
  const idx = args.indexOf('-EncodedCommand');
  return Buffer.from(args[idx + 1] ?? '', 'base64').toString('utf16le');
}

/** Fake compiler: touches the -o output when allowed, like the pointer tests. */
function fakeCompiler(allow: () => boolean) {
  return (file: string, args: string[]): Partial<PointerProcessOutcome> | null => {
    if (file !== 'cc' && file !== 'gcc') return null;
    if (!allow()) return { code: 127, stderr: '' };
    const out = args[args.indexOf('-o') + 1] ?? '';
    writeFileSync(out, '#!/bin/sh\necho ok\n', { mode: 0o700 });
    return { code: 0 };
  };
}

describe('JXA scripts are syntactically valid JavaScript', () => {
  const scripts: [string, string][] = [
    ['darwin keyboard probe', buildDarwinKeyboardArgs({ type: 'probe' })[3] ?? ''],
    ['darwin keyboard type', buildDarwinKeyboardArgs({ type: 'type', text: 'x' })[3] ?? ''],
    ['darwin keyboard press', buildDarwinKeyboardArgs({ type: 'press', combo: parseKeyCombo('ctrl+shift+t') })[3] ?? ''],
    ['darwin window probe', buildDarwinWindowArgs({ type: 'probe' })[3] ?? ''],
    ['darwin window control', buildDarwinWindowArgs({ type: 'control', request: { action: 'focus', process: 'x' } })[3] ?? ''],
  ];
  for (const [name, src] of scripts) {
    it(`${name} parses and defines run()`, () => {
      expect(() => new vm.Script(src)).not.toThrow();
      expect(src).toContain('function run(');
    });
  }
});

// ── backend names + unsupported platforms ───────────────────────────────────

describe('OS backend naming and unsupported platforms', () => {
  it('re-exports the pointer process runner', () => {
    expect(nodeProcessRunner).toBe(pointerNodeProcessRunner);
  });

  it('names the native backend for each supported platform', () => {
    const { run } = fakeRunner(() => OK);
    expect(createKeyboardInjector(envFor('win32', run)).backend).toBe(WIN32_KEYBOARD_BACKEND);
    expect(createKeyboardInjector(envFor('win32', run)).backend).toBe('win32-sendinput-keyboard');
    expect(createKeyboardInjector(envFor('darwin', run)).backend).toBe(DARWIN_KEYBOARD_BACKEND);
    expect(createKeyboardInjector(envFor('darwin', run)).backend).toBe('darwin-cgevent-keyboard');
    expect(createKeyboardInjector(envFor('linux', run)).backend).toBe(LINUX_KEYBOARD_BACKEND);
    expect(createKeyboardInjector(envFor('linux', run)).backend).toBe('linux-xtest-keyboard');
    expect(createWindowController(envFor('win32', run)).backend).toBe(WIN32_WINDOW_BACKEND);
    expect(createWindowController(envFor('win32', run)).backend).toBe('win32-user32-window');
    expect(createWindowController(envFor('darwin', run)).backend).toBe(DARWIN_WINDOW_BACKEND);
    expect(createWindowController(envFor('darwin', run)).backend).toBe('darwin-system-events-window');
    expect(createWindowController(envFor('linux', run)).backend).toBe(LINUX_WINDOW_BACKEND);
    expect(createWindowController(envFor('linux', run)).backend).toBe('linux-x11-window');
  });

  it('fails honestly and never throws on unsupported platforms', async () => {
    const { run, calls } = fakeRunner(() => OK);
    const kb: KeyboardInjector = createKeyboardInjector(envFor('aix' as NodeJS.Platform, run));
    const win: WindowController = createWindowController(envFor('aix' as NodeJS.Platform, run));
    expect(kb.backend).toBe('unsupported-aix');
    expect(win.backend).toBe('unsupported-aix');

    const kp = await kb.probe();
    expect(kp).toMatchObject({ ok: false, backend: 'unsupported-aix', detail: null });
    expect(kp.reason).toContain('not implemented');
    expect((await kb.type('hi')).ok).toBe(false);
    expect((await kb.press(parseKeyCombo('ctrl+c'))).error).toMatch(/not implemented/);

    const wp = await win.probe();
    expect(wp.ok).toBe(false);
    expect(wp.reason).toContain('not implemented');
    const outcome = await win.control({ action: 'focus', titleContains: 'x' });
    expect(outcome).toMatchObject({
      ok: false,
      backend: 'unsupported-aix',
      action: 'focus',
      matchedTitle: null,
      matchedProcess: null,
    });
    expect(outcome.error).toMatch(/not implemented/);
    expect(calls).toHaveLength(0);
  });
});

// ── Windows keyboard ────────────────────────────────────────────────────────

describe('Windows keyboard helper (win32-sendinput-keyboard)', () => {
  it('embeds typed text as UTF-8 base64 and never interpolates it raw', () => {
    const text = `héllo "world"; $(rm -rf /) ' ✓\nline2`;
    const script = buildWin32KeyboardScript({ type: 'type', text });
    const encoded = Buffer.from(text, 'utf8').toString('base64');
    expect(script).toContain(`[FairyKeyboard]::Type('${encoded}')`);
    expect(script).not.toContain('rm -rf');
    expect(script).not.toContain('héllo');
    expect(script).not.toContain('line2');
    expect(script).toContain('Convert.FromBase64String');
    expect(script).toContain('Encoding.UTF8.GetString');
    // SendInput flags: KEYEVENTF_UNICODE = 4, KEYEVENTF_KEYUP = 2, KEYEVENTF_EXTENDEDKEY = 1
    expect(script).toContain('Send(0, (ushort)ch, 0x0004)');
    expect(script).toContain('(ushort)ch, 0x0004 | 0x0002');
    expect(script).toContain('0x0001u');
    expect(script).toContain('SendInput');
    expect(script).toContain('KEYBDINPUT');
    expect(script).toContain('user32.dll');
  });

  it('carries the required virtual-key codes', () => {
    expect(WIN32_VK['a']).toBe(0x41);
    expect(WIN32_VK['z']).toBe(0x5a);
    expect(WIN32_VK['0']).toBe(0x30);
    expect(WIN32_VK['9']).toBe(0x39);
    expect(WIN32_VK['enter']).toBe(0x0d);
    expect(WIN32_VK['tab']).toBe(0x09);
    expect(WIN32_VK['esc']).toBe(0x1b);
    expect(WIN32_VK['space']).toBe(0x20);
    expect(WIN32_VK['backspace']).toBe(0x08);
    expect(WIN32_VK['delete']).toBe(0x2e);
    expect(WIN32_VK['insert']).toBe(0x2d);
    expect(WIN32_VK['up']).toBe(0x26);
    expect(WIN32_VK['down']).toBe(0x28);
    expect(WIN32_VK['left']).toBe(0x25);
    expect(WIN32_VK['right']).toBe(0x27);
    expect(WIN32_VK['home']).toBe(0x24);
    expect(WIN32_VK['end']).toBe(0x23);
    expect(WIN32_VK['pageup']).toBe(0x21);
    expect(WIN32_VK['pagedown']).toBe(0x22);
    for (let i = 1; i <= 12; i++) expect(WIN32_VK[`f${i}`]).toBe(0x6f + i);
    expect(WIN32_MODIFIER_VK).toEqual({ ctrl: 0x11, alt: 0x12, shift: 0x10, meta: 0x5b });
  });

  it('builds combo scripts with modifiers first, key last, and Shift added when needed', () => {
    expect(win32ComboVks(parseKeyCombo('ctrl+shift+esc'))).toEqual([0x11, 0x10, 0x1b]);
    expect(win32ComboVks(parseKeyCombo('alt+f4'))).toEqual([0x12, 0x73]);
    expect(win32ComboVks(parseKeyCombo('meta+up'))).toEqual([0x5b, 0x26]);
    expect(win32ComboVks(parseKeyCombo('ctrl++'))).toEqual([0x11, 0x10, 0xbb]);
    expect(win32ComboVks(parseKeyCombo('ctrl+shift+t'))).toEqual([0x11, 0x10, 0x54]);

    const script = buildWin32KeyboardScript({ type: 'press', combo: parseKeyCombo('ctrl+shift+t') });
    expect(script).toContain('[FairyKeyboard]::Combo(@(17, 16, 84))');
    expect(decodePowerShell(win32PowerShellArgs(script))).toBe(script);
    expect(() => win32ComboVks({ modifiers: [], key: 'f13' })).toThrow(/unknown key/);
  });

  it('probes, caches success, and returns action failures without throwing', async () => {
    const { run, calls } = fakeRunner((_file, args) => {
      const script = decodePowerShell(args);
      if (script.includes('PSVersion')) return { code: 0, stdout: 'windows-powershell 5.1.17763.1' };
      if (script.includes('[FairyKeyboard]::Type(')) return { code: 0, stdout: 'ok' };
      if (script.includes('[FairyKeyboard]::Combo(')) return { code: 1, stderr: 'SendInput failed (error 5)' };
      return OK;
    });
    const kb = createKeyboardInjector(envFor('win32', run));

    const probe = await kb.probe();
    expect(probe).toEqual({ ok: true, backend: WIN32_KEYBOARD_BACKEND, reason: null, detail: 'windows-powershell 5.1.17763.1' });
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[0]?.args.slice(0, 7)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    expect(decodePowerShell(calls[0]?.args ?? [])).not.toContain('FairyKeyboard');

    // success cached: a second probe spawns nothing
    const before = calls.length;
    await kb.probe();
    expect(calls.length).toBe(before);

    const typed = await kb.type('hello');
    expect(typed).toEqual({ ok: true, backend: WIN32_KEYBOARD_BACKEND, error: null });

    // action failure resets the probe cache and returns the helper's error
    const failed = await kb.press(parseKeyCombo('ctrl+v'));
    expect(failed).toEqual({ ok: false, backend: WIN32_KEYBOARD_BACKEND, error: 'SendInput failed (error 5)' });
    const countAfterFail = calls.length;
    await kb.probe();
    expect(calls.length).toBe(countAfterFail + 1);

    // unknown key is rejected without spawning
    const unknown = await kb.press({ modifiers: [], key: 'f13' });
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toMatch(/unknown key/);
    expect(calls.length).toBe(countAfterFail + 1);
  });

  it('reports a missing PowerShell honestly and does not cache the failure', async () => {
    let available = false;
    const { run, calls } = fakeRunner(() => (available ? { code: 0, stdout: 'windows-powershell 5.1' } : { code: 127, stderr: 'powershell.exe not found' }));
    const kb = createKeyboardInjector(envFor('win32', run));
    const first = await kb.probe();
    expect(first.ok).toBe(false);
    expect(first.reason).toContain('Windows PowerShell is unavailable');
    expect(first.reason).toContain('powershell.exe not found');
    available = true;
    expect((await kb.probe()).ok).toBe(true);
    expect(calls).toHaveLength(2);
  });
});

// ── macOS keyboard ──────────────────────────────────────────────────────────

describe('macOS keyboard helper (darwin-cgevent-keyboard)', () => {
  it('passes typed text as a plain argv element and uses CGEvent unicode, never the clipboard', () => {
    const text = 'Héllo "world" ✓ $(whoami)';
    const args = buildDarwinKeyboardArgs({ type: 'type', text });
    expect(args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(args.slice(4)).toEqual(['type', text]);
    expect(args[4]).toBe('type');
    expect(args[5]).toBe(text);
    const script = args[3] ?? '';
    expect(script).toContain('CGEventCreateKeyboardEvent');
    expect(script).toContain('CGEventKeyboardSetUnicodeString');
    expect(script).toContain('kCGHIDEventTap');
    expect(script).not.toMatch(/NSPasteboard|pbcopy|pbpaste|clipboard/i);
  });

  it('maps canonical keys and modifiers to macOS virtual keycodes', () => {
    expect(DARWIN_KEYCODES['a']).toBe(0);
    expect(DARWIN_KEYCODES['s']).toBe(1);
    expect(DARWIN_KEYCODES['z']).toBe(6);
    expect(DARWIN_KEYCODES['q']).toBe(12);
    expect(DARWIN_KEYCODES['1']).toBe(18);
    expect(DARWIN_KEYCODES['0']).toBe(29);
    expect(DARWIN_KEYCODES['enter']).toBe(36);
    expect(DARWIN_KEYCODES['tab']).toBe(48);
    expect(DARWIN_KEYCODES['space']).toBe(49);
    expect(DARWIN_KEYCODES['backspace']).toBe(51);
    expect(DARWIN_KEYCODES['esc']).toBe(53);
    expect(DARWIN_KEYCODES['delete']).toBe(117);
    expect(DARWIN_KEYCODES['insert']).toBe(114);
    expect(DARWIN_KEYCODES['left']).toBe(123);
    expect(DARWIN_KEYCODES['right']).toBe(124);
    expect(DARWIN_KEYCODES['down']).toBe(125);
    expect(DARWIN_KEYCODES['up']).toBe(126);
    expect(DARWIN_KEYCODES['home']).toBe(115);
    expect(DARWIN_KEYCODES['end']).toBe(119);
    expect(DARWIN_KEYCODES['pageup']).toBe(116);
    expect(DARWIN_KEYCODES['pagedown']).toBe(121);
    expect(DARWIN_KEYCODES['f1']).toBe(122);
    expect(DARWIN_KEYCODES['f12']).toBe(111);
    expect(DARWIN_MODIFIER_KEYCODES).toEqual({ ctrl: 59, alt: 58, shift: 56, meta: 55 });
    // every single-character key parseKeyCombo accepts must resolve
    for (const k of 'abcdefghijklmnopqrstuvwxyz0123456789+-.,;\'/[\\]`='.split('')) {
      expect(DARWIN_KEYCODES[k], `keycode for ${k}`).toBeTypeOf('number');
    }

    expect(darwinComboKeycodes(parseKeyCombo('ctrl+shift+t'))).toEqual([59, 56, 17]);
    expect(darwinComboKeycodes(parseKeyCombo('meta+space'))).toEqual([55, 49]);
    expect(darwinComboKeycodes(parseKeyCombo('alt+left'))).toEqual([58, 123]);
    expect(darwinComboKeycodes(parseKeyCombo('ctrl++'))).toEqual([59, 56, 24]);
    const args = buildDarwinKeyboardArgs({ type: 'press', combo: parseKeyCombo('cmd+c') });
    expect(args.slice(4)).toEqual(['press', '55', '8']);
  });

  it('maps a denied probe to the Accessibility reason, does not cache it, and runs actions via argv', async () => {
    let denied = true;
    const { run, calls } = fakeRunner((_file, args) => {
      if (args.join(' ').includes('CGPreflightPostEventAccess')) return { code: 0, stdout: denied ? 'denied\n' : 'ok\n' };
      return OK;
    });
    const kb = createKeyboardInjector(envFor('darwin', run));
    const first = await kb.probe();
    expect(first.ok).toBe(false);
    expect(first.reason).toBe(ACCESSIBILITY_REASON);
    expect(first.reason).toContain('Accessibility permission is not granted');
    expect(first.reason).toContain('System Settings → Privacy & Security → Accessibility');

    denied = false;
    const second = await kb.probe();
    expect(second).toMatchObject({ ok: true, backend: DARWIN_KEYBOARD_BACKEND, detail: 'CGPreflightPostEventAccess confirmed' });
    const before = calls.length;
    await kb.probe();
    expect(calls.length).toBe(before); // cached

    const typed = await kb.type('hi there');
    expect(typed).toEqual({ ok: true, backend: DARWIN_KEYBOARD_BACKEND, error: null });
    expect(calls.at(-1)?.file).toBe('osascript');
    expect(calls.at(-1)?.args.slice(-2)).toEqual(['type', 'hi there']);
  });

  it('returns osascript failures as results and resets the cached probe', async () => {
    let failing = false;
    const { run, calls } = fakeRunner((_file, args) => {
      if (args.join(' ').includes('CGPreflightPostEventAccess')) return { code: 0, stdout: 'ok' };
      if (failing) return { code: 1, stderr: 'execution error: Accessibility is not allowed (-1743)' };
      return OK;
    });
    const kb = createKeyboardInjector(envFor('darwin', run));
    await kb.probe();
    failing = true;
    const res = await kb.press(parseKeyCombo('meta+v'));
    expect(res.ok).toBe(false);
    expect(res.error).toBe(ACCESSIBILITY_REASON);
    const count = calls.length;
    failing = false;
    await kb.probe();
    expect(calls.length).toBe(count + 1);
  });
});

// ── Linux keyboard ──────────────────────────────────────────────────────────

describe('Linux keyboard helper (linux-xtest-keyboard)', () => {
  it('refuses Wayland and a missing DISPLAY with keyboard-specific wording', () => {
    expect(linuxKeyboardUnavailableReason({ DISPLAY: ':0' })).toBeNull();
    expect(linuxKeyboardUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' })).toBeNull();
    expect(linuxKeyboardUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' })).toContain('Wayland');
    expect(linuxKeyboardUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' })).toContain('keyboard');
    expect(linuxKeyboardUnavailableReason({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' })).toContain('Wayland');
    expect(linuxKeyboardUnavailableReason({})).toContain('no X11 DISPLAY');
    expect(linuxKeyboardUnavailableReason({})).toContain('keyboard');
    expect(linuxKeyboardUnavailableReason({ WAYLAND_DISPLAY: 'wayland-0' })).toContain('Wayland'); // Wayland wins
  });

  it('builds helper argv with base64 text and modifier names', () => {
    expect(buildLinuxKeyboardArgs({ type: 'probe' })).toEqual(['probe']);
    const text = 'Hello, 世界!\n';
    const args = buildLinuxKeyboardArgs({ type: 'type', text });
    expect(args[0]).toBe('type');
    expect(args[1]).toBe(Buffer.from(text, 'utf8').toString('base64'));
    expect(args[1]).not.toContain('Hello');
    expect(buildLinuxKeyboardArgs({ type: 'press', combo: parseKeyCombo('ctrl+alt+delete') })).toEqual(['press', 'ctrl', 'alt', 'delete']);
    expect(buildLinuxKeyboardArgs({ type: 'press', combo: parseKeyCombo('ctrl++') })).toEqual(['press', 'ctrl', '+']);
    expect(linuxCompileArgs('/a/src.c', '/a/out')).toEqual(['-O2', '-o', '/a/out', '/a/src.c', '-ldl']);
  });

  it('never invokes a compiler or helper on Wayland or without DISPLAY', async () => {
    const { run, calls } = fakeRunner(() => OK);
    for (const env of [{ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }, { DISPLAY: '' }, {}]) {
      const kb = createKeyboardInjector({ platform: 'linux', env, cacheDir: '/nonexistent-should-not-be-created', run });
      const a = await kb.probe();
      expect(a.ok).toBe(false);
      expect(a.backend).toBe(LINUX_KEYBOARD_BACKEND);
      expect(a.reason).toMatch(/Wayland|no X11 DISPLAY/);
      const res = await kb.type('x');
      expect(res.ok).toBe(false);
      expect(res.error).toMatch(/Wayland|no X11 DISPLAY/);
    }
    expect(calls).toHaveLength(0);
  });

  it('retries the build when the compiler is missing, then compiles, probes, types and presses', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-kb-build-'));
    try {
      let haveCompiler = false;
      const compile = fakeCompiler(() => haveCompiler);
      const { run, calls } = fakeRunner((file, args) => {
        const c = compile(file, args);
        if (c !== null) return c;
        return OK;
      });
      const kb = createKeyboardInjector({ platform: 'linux', env: { DISPLAY: ':0' }, cacheDir: dir, run });

      const noCompiler = await kb.probe();
      expect(noCompiler.ok).toBe(false);
      expect(noCompiler.reason).toContain('could not build the X11 keyboard helper');
      expect(noCompiler.reason).toContain('cc not found');
      expect(existsSync(path.join(dir, 'fairy-keyboard-v1.c'))).toBe(true);
      expect(existsSync(path.join(dir, 'fairy-keyboard-v1'))).toBe(false);

      haveCompiler = true;
      const built = await kb.probe();
      expect(built).toMatchObject({ ok: true, backend: LINUX_KEYBOARD_BACKEND, detail: 'compiled helper reached an X server with XTest' });
      const bin = path.join(dir, 'fairy-keyboard-v1');
      expect(statSync(bin).mode & 0o111).not.toBe(0);
      expect(calls.at(-1)?.file).toBe(bin);
      expect(calls.at(-1)?.args).toEqual(['probe']);

      const typed = await kb.type('Hi ✓');
      expect(typed).toEqual({ ok: true, backend: LINUX_KEYBOARD_BACKEND, error: null });
      expect(calls.at(-1)?.args).toEqual(['type', Buffer.from('Hi ✓', 'utf8').toString('base64')]);

      const pressed = await kb.press(parseKeyCombo('ctrl+shift+s'));
      expect(pressed.ok).toBe(true);
      expect(calls.at(-1)?.args).toEqual(['press', 'ctrl', 'shift', 's']);

      // cached probe: no recompile or re-probe
      const before = calls.length;
      await kb.probe();
      expect(calls.length).toBe(before);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('surfaces helper errors on actions and resets the cached probe', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-kb-err-'));
    try {
      let fail = false;
      const compile = fakeCompiler(() => true);
      const { run, calls } = fakeRunner((file, args) => {
        const c = compile(file, args);
        if (c !== null) return c;
        if (fail) return { code: 1, stderr: 'X11 helper can type printable ASCII only; character U+2713 is unsupported' };
        return OK;
      });
      const kb = createKeyboardInjector({ platform: 'linux', env: { DISPLAY: ':0' }, cacheDir: dir, run });
      expect((await kb.probe()).ok).toBe(true);
      fail = true;
      const res = await kb.type('✓');
      expect(res.ok).toBe(false);
      expect(res.error).toBe('X11 helper can type printable ASCII only; character U+2713 is unsupported');
      fail = false;
      const before = calls.length;
      await kb.probe();
      expect(calls.length).toBe(before + 1); // cache was reset by the failure
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

// ── Linux C helpers (real compiler) ─────────────────────────────────────────

async function compileHelper(dir: string, name: string, source: string): Promise<string | null> {
  const src = path.join(dir, `${name}.c`);
  const bin = path.join(dir, name);
  writeFileSync(src, source, 'utf8');
  for (const cc of ['cc', 'gcc']) {
    const r = await nodeProcessRunner(cc, linuxCompileArgs(src, bin), { timeoutMs: 30_000 });
    if (r.code === 0) return bin;
    if (r.code !== 127) throw new Error(`compile failed: ${r.stderr || r.stdout}`);
  }
  return null;
}

describe('Linux C helpers compiled with the system compiler', () => {
  it('keyboard helper: validates text before touching X; types every printable ASCII char', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-kb-cc-'));
    try {
      const bin = await compileHelper(dir, 'kb', LINUX_KEYBOARD_SOURCE);
      if (bin === null) return; // no compiler on this machine: the fake-runner tests cover the build path
      const noX = { PATH: process.env['PATH'] ?? '', DISPLAY: '' };

      // Unsupported Unicode is rejected before any display library is loaded.
      const uni = await nodeProcessRunner(bin, ['type', Buffer.from('ok ✓', 'utf8').toString('base64')], { timeoutMs: 8_000, env: noX });
      expect(uni.code).toBe(1);
      expect(uni.stdout).not.toContain('ok');
      expect(uni.stderr).toContain('X11 helper can type printable ASCII only; character U+2713 is unsupported');

      const emoji = await nodeProcessRunner(bin, ['type', Buffer.from('😀', 'utf8').toString('base64')], { timeoutMs: 8_000, env: noX });
      expect(emoji.code).toBe(1);
      expect(emoji.stderr).toContain('character U+1F600 is unsupported');

      const badB64 = await nodeProcessRunner(bin, ['type', 'not base64!'], { timeoutMs: 8_000, env: noX });
      expect(badB64.code).toBe(2);

      // Every printable ASCII char plus newline/tab must pass validation: the
      // failure with no DISPLAY must be about X, not about an "unsupported" char.
      let all = '';
      for (let c = 0x20; c <= 0x7e; c++) all += String.fromCharCode(c);
      all += '\n\t';
      const printable = await nodeProcessRunner(bin, ['type', Buffer.from(all, 'utf8').toString('base64')], { timeoutMs: 8_000, env: noX });
      expect(printable.code).not.toBe(0);
      expect(printable.stderr).not.toContain('unsupported');
      expect(printable.stderr).toMatch(/libX11\.so\.6 not found|libXtst\.so\.6 not found|cannot open X display|XTest extension is not available/);

      // Bad press arguments are rejected before touching X too.
      const badKey = await nodeProcessRunner(bin, ['press', 'ctrl', 'notakey'], { timeoutMs: 8_000, env: noX });
      expect(badKey.code).toBe(2);
      expect(badKey.stderr).toContain('unknown key notakey');
      const badMod = await nodeProcessRunner(bin, ['press', 'hyper', 'a'], { timeoutMs: 8_000, env: noX });
      expect(badMod.code).toBe(2);
      expect(badMod.stderr).toContain('unknown modifier hyper');
      const usage = await nodeProcessRunner(bin, ['bogus'], { timeoutMs: 8_000, env: noX });
      expect(usage.code).toBe(2);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45_000);

  it('window helper: refuses maximize and bad filters before X, and fails honestly without X', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-win-cc-'));
    try {
      const bin = await compileHelper(dir, 'win', LINUX_WINDOW_SOURCE);
      if (bin === null) return;
      const noX = { PATH: process.env['PATH'] ?? '', DISPLAY: '' };

      const maximize = await nodeProcessRunner(bin, ['control', 'maximize', 'Term', ''], { timeoutMs: 8_000, env: noX });
      expect(maximize.code).toBe(1);
      expect(maximize.stderr).toContain('maximize is not supported by the X11 helper (no window manager protocol)');

      const noFilter = await nodeProcessRunner(bin, ['control', 'focus', '', ''], { timeoutMs: 8_000, env: noX });
      expect(noFilter.code).toBe(2);

      const badAction = await nodeProcessRunner(bin, ['control', 'explode', 'x', ''], { timeoutMs: 8_000, env: noX });
      expect(badAction.code).toBe(2);
      expect(badAction.stderr).toContain('unknown window action');

      const probe = await nodeProcessRunner(bin, ['probe'], { timeoutMs: 8_000, env: noX });
      expect(probe.code).not.toBe(0);
      expect(probe.stdout).not.toContain('ok');
      expect(probe.stderr).toMatch(/libX11\.so\.6 not found|cannot open X display/);

      const focus = await nodeProcessRunner(bin, ['control', 'focus', 'Term', 'xterm'], { timeoutMs: 8_000, env: noX });
      expect(focus.code).not.toBe(0);
      expect(focus.stderr).toMatch(/libX11\.so\.6 not found|cannot open X display/);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45_000);
});

// ── Windows window control ──────────────────────────────────────────────────

describe('Windows window helper (win32-user32-window)', () => {
  it('embeds title/process filters as UTF-8 base64 and never raw', () => {
    const req = { action: 'focus' as const, titleContains: 'Untitled — Notepad', process: 'notepad.exe' };
    const script = buildWin32WindowScript({ type: 'control', request: req });
    const titleB64 = Buffer.from(req.titleContains, 'utf8').toString('base64');
    const procB64 = Buffer.from(req.process, 'utf8').toString('base64');
    expect(script).toContain(`[FairyWindow]::Run('focus', '${titleB64}', '${procB64}')`);
    expect(script).not.toContain('Notepad');
    expect(script).not.toContain('notepad');
    expect(script).not.toContain('Untitled');
    const decoded = decodePowerShell(win32PowerShellArgs(script));
    expect(decoded).toBe(script);
    expect(decoded).not.toContain('Untitled');

    const other = buildWin32WindowScript({ type: 'control', request: { action: 'minimize', process: 'chrome' } });
    expect(other).toContain("[FairyWindow]::Run('minimize', '', ");
    expect(() => buildWin32WindowScript({ type: 'control', request: { action: 'explode' as never, process: 'x' } })).toThrow(/unknown window action/);
    expect(buildWin32WindowScript({ type: 'probe' })).toContain('PSVersion.Major -lt 5');
    expect(buildWin32WindowScript({ type: 'probe' })).not.toContain('FairyWindow');
  });

  it('covers the required user32 calls, ShowWindow codes and .exe stripping', () => {
    for (const needle of [
      'EnumWindows', 'IsWindowVisible', 'GetWindowText', 'GetWindowThreadProcessId',
      'ShowWindow', 'SetForegroundWindow', 'IsIconic', 'Process.GetProcessById((int)pid).ProcessName',
      'ShowWindow(found, 9)', 'ShowWindow(found, 6)', 'ShowWindow(found, 3)',
      'SetForegroundWindow(found)', 'EndsWith(".exe"', 'GetWindowTextLength', 'CharSet = CharSet.Unicode',
    ]) {
      expect(WIN32_WINDOW_CSHARP, needle).toContain(needle);
    }
  });

  it('parses ok|Title|proc and returns match/error outcomes', async () => {
    expect(parseWindowHelperLine('ok|Untitled - Notepad|notepad\n')).toEqual({ title: 'Untitled - Notepad', proc: 'notepad' });
    expect(parseWindowHelperLine('ok|A|B|C')).toEqual({ title: 'A', proc: 'B|C' });
    expect(parseWindowHelperLine('ok|only-two')).toBeNull();
    expect(parseWindowHelperLine('garbage')).toBeNull();

    let mode: 'ok' | 'nomatch' | 'fail' = 'ok';
    const { run, calls } = fakeRunner((_file, args) => {
      const script = decodePowerShell(args);
      if (script.includes('PSVersion')) return { code: 0, stdout: 'windows-powershell 5.1' };
      if (mode === 'ok') return { code: 0, stdout: 'ok|Untitled - Notepad|notepad' };
      if (mode === 'nomatch') return { code: 1, stderr: 'no window matched the given title/process filter' };
      return { code: 1, stderr: 'SetForegroundWindow was refused by the foreground lock' };
    });
    const win = createWindowController(envFor('win32', run));

    const focused = await win.control({ action: 'focus', titleContains: 'notepad', process: 'notepad.exe' });
    expect(focused).toEqual({
      ok: true,
      backend: WIN32_WINDOW_BACKEND,
      action: 'focus',
      matchedTitle: 'Untitled - Notepad',
      matchedProcess: 'notepad',
      error: null,
    });

    mode = 'nomatch';
    const none = await win.control({ action: 'minimize', titleContains: 'nothing-like-this' });
    expect(none.ok).toBe(false);
    expect(none.matchedTitle).toBeNull();
    expect(none.matchedProcess).toBeNull();
    expect(none.error).toContain('no window matched');

    mode = 'fail';
    const denied = await win.control({ action: 'restore', process: 'notepad' });
    expect(denied.ok).toBe(false);
    expect(denied.error).toContain('SetForegroundWindow was refused');

    // validation happens before spawning
    const count = calls.length;
    const missing = await win.control({ action: 'focus' });
    expect(missing.ok).toBe(false);
    expect(missing.error).toMatch(/at least one filter/);
    const blank = await win.control({ action: 'focus', titleContains: '   ', process: '' });
    expect(blank.ok).toBe(false);
    expect(calls.length).toBe(count);
  });
});

// ── macOS window control ────────────────────────────────────────────────────

describe('macOS window helper (darwin-system-events-window)', () => {
  it('passes action and filters as plain argv and scripts System Events', () => {
    const args = buildDarwinWindowArgs({ type: 'control', request: { action: 'maximize', titleContains: 'Inbox', process: 'Mail' } });
    expect(args.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(args.slice(4)).toEqual(['maximize', 'Inbox', 'Mail']);
    const script = args[3] ?? '';
    for (const needle of ['System Events', 'backgroundOnly: false', 'AXRaise', 'AXMinimized', 'AXZoomWindow', 'frontmost', 'toLowerCase']) {
      expect(script, needle).toContain(needle);
    }
    const probe = buildDarwinWindowArgs({ type: 'probe' });
    expect(probe.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(probe[4]).toBeUndefined();
    expect(probe).toHaveLength(4);
  });

  it('maps a denied probe to the Accessibility reason and does not cache it', async () => {
    let denied = true;
    const { run, calls } = fakeRunner(() => (denied
      ? { code: 1, stderr: 'execution error: System Events got an error: osascript is not allowed assistive access. (-1719)' }
      : { code: 0, stdout: 'ok:Finder\n' }));
    const win = createWindowController(envFor('darwin', run));
    const first = await win.probe();
    expect(first.ok).toBe(false);
    expect(first.reason).toBe(ACCESSIBILITY_REASON);
    denied = false;
    const second = await win.probe();
    expect(second.ok).toBe(true);
    expect(second.detail).toContain('Finder');
    const before = calls.length;
    await win.probe();
    expect(calls.length).toBe(before);
  });

  it('parses ok|title|process, reports no match and surfaces AXZoomWindow refusals', async () => {
    let reply: Partial<PointerProcessOutcome> = { code: 0, stdout: 'ok|Inbox — Mail|Mail\n' };
    const { run } = fakeRunner(() => reply);
    const win = createWindowController(envFor('darwin', run));

    const ok = await win.control({ action: 'focus', titleContains: 'inbox' });
    expect(ok).toEqual({ ok: true, backend: DARWIN_WINDOW_BACKEND, action: 'focus', matchedTitle: 'Inbox — Mail', matchedProcess: 'Mail', error: null });

    reply = { code: 0, stdout: 'nomatch\n' };
    const none = await win.control({ action: 'restore', process: 'Mail' });
    expect(none.ok).toBe(false);
    expect(none.matchedTitle).toBeNull();
    expect(none.error).toBe(describeNoMatch({ process: 'Mail' }));
    expect(none.error).toContain('no window matched');

    reply = { code: 0, stdout: 'error|Mail refused AXZoomWindow: the window cannot be zoomed\n' };
    const refused = await win.control({ action: 'maximize', process: 'Mail' });
    expect(refused.ok).toBe(false);
    expect(refused.error).toContain('refused AXZoomWindow');

    reply = { code: 1, stderr: 'execution error: System Events got an error: osascript is not allowed assistive access. (-1719)' };
    const permission = await win.control({ action: 'focus', process: 'Mail' });
    expect(permission.ok).toBe(false);
    expect(permission.error).toBe(ACCESSIBILITY_REASON);
  });
});

// ── Linux window control ────────────────────────────────────────────────────

describe('Linux window helper (linux-x11-window)', () => {
  it('refuses Wayland and a missing DISPLAY with window-specific wording', () => {
    expect(linuxWindowUnavailableReason({ DISPLAY: ':0' })).toBeNull();
    expect(linuxWindowUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' })).toContain('Wayland');
    expect(linuxWindowUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' })).toContain('window');
    expect(linuxWindowUnavailableReason({ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' })).toContain('Wayland');
    expect(linuxWindowUnavailableReason({})).toContain('no X11 DISPLAY');
    expect(linuxWindowUnavailableReason({})).toContain('window');
  });

  it('builds helper argv for probe and control', () => {
    expect(buildLinuxWindowArgs({ type: 'probe' })).toEqual(['probe']);
    expect(buildLinuxWindowArgs({ type: 'control', request: { action: 'focus', titleContains: 'Term', process: 'xterm' } }))
      .toEqual(['control', 'focus', 'Term', 'xterm']);
    expect(buildLinuxWindowArgs({ type: 'control', request: { action: 'maximize', titleContains: ' Term ', process: 'xterm' } }))
      .toEqual(['control', 'maximize', 'Term', 'xterm']);
    expect(buildLinuxWindowArgs({ type: 'control', request: { action: 'minimize', process: 'firefox' } }))
      .toEqual(['control', 'minimize', '', 'firefox']);
    expect(LINUX_WINDOW_SOURCE).toContain('XQueryTree');
    expect(LINUX_WINDOW_SOURCE).toContain('XGetWindowAttributes');
    expect(LINUX_WINDOW_SOURCE).toContain('XFetchName');
    expect(LINUX_WINDOW_SOURCE).toContain('_NET_WM_PID');
    expect(LINUX_WINDOW_SOURCE).toContain('/proc/%lu/comm');
    expect(LINUX_WINDOW_SOURCE).toContain('XRaiseWindow');
    expect(LINUX_WINDOW_SOURCE).toContain('XSetInputFocus');
    expect(LINUX_WINDOW_SOURCE).toContain('XIconifyWindow');
    expect(LINUX_WINDOW_SOURCE).toContain('XMapRaised');
    expect(LINUX_WINDOW_SOURCE).not.toContain('libXtst');
  });

  it('never spawns on Wayland or without DISPLAY and validates filters first', async () => {
    const { run, calls } = fakeRunner(() => OK);
    for (const env of [{ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }, {}]) {
      const win = createWindowController({ platform: 'linux', env, cacheDir: '/nonexistent-should-not-be-created', run });
      const res = await win.control({ action: 'focus', titleContains: 'Term' });
      expect(res.ok).toBe(false);
      expect(res.backend).toBe(LINUX_WINDOW_BACKEND);
      expect(res.action).toBe('focus');
      expect(res.matchedTitle).toBeNull();
      expect(res.matchedProcess).toBeNull();
      expect(res.error).toMatch(/Wayland|no X11 DISPLAY/);
      expect((await win.probe()).ok).toBe(false);
    }
    expect(calls).toHaveLength(0);

    const win = createWindowController(envFor('linux', run, { env: { DISPLAY: ':0' } }));
    const noFilter = await win.control({ action: 'focus' });
    expect(noFilter.ok).toBe(false);
    expect(noFilter.error).toMatch(/at least one filter/);
    expect(calls).toHaveLength(0);
  });

  it('compiles, probes, parses matches, and surfaces no-match and maximize refusals', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-win-build-'));
    try {
      const compile = fakeCompiler(() => true);
      const { run, calls } = fakeRunner((file, args) => {
        const c = compile(file, args);
        if (c !== null) return c;
        const action = args[1];
        if (args[0] === 'probe') return OK;
        if (action === 'maximize') return { code: 1, stderr: 'maximize is not supported by the X11 helper (no window manager protocol)' };
        if (action === 'minimize' && args[2] === 'Missing') return { code: 1, stderr: 'no window matched the given title/process filter' };
        return { code: 0, stdout: 'ok|Terminal — bash|xterm\n' };
      });
      const win = createWindowController({ platform: 'linux', env: { DISPLAY: ':0' }, cacheDir: dir, run });
      const probe = await win.probe();
      expect(probe).toMatchObject({ ok: true, backend: LINUX_WINDOW_BACKEND, detail: 'compiled helper reached an X server' });
      const bin = path.join(dir, 'fairy-window-v1');
      expect(calls.at(-1)?.file).toBe(bin);
      expect(existsSync(path.join(dir, 'fairy-window-v1.c'))).toBe(true);

      const focused = await win.control({ action: 'focus', titleContains: 'term', process: 'xterm' });
      expect(focused).toEqual({
        ok: true,
        backend: LINUX_WINDOW_BACKEND,
        action: 'focus',
        matchedTitle: 'Terminal — bash',
        matchedProcess: 'xterm',
        error: null,
      });
      expect(calls.at(-1)?.args).toEqual(['control', 'focus', 'term', 'xterm']);
      expect(calls.at(-1)?.opts.env).toEqual({ DISPLAY: ':0' });

      // cached probe: no second compile/probe after a successful action
      const before = calls.length;
      await win.probe();
      expect(calls.length).toBe(before);

      const none = await win.control({ action: 'minimize', titleContains: 'Missing' });
      expect(none.ok).toBe(false);
      expect(none.matchedTitle).toBeNull();
      expect(none.matchedProcess).toBeNull();
      expect(none.error).toBe('no window matched title contains "Missing"');

      const maximize = await win.control({ action: 'maximize', titleContains: 'term' });
      expect(maximize.ok).toBe(false);
      expect(maximize.error).toBe('maximize is not supported by the X11 helper (no window manager protocol)');

      // a failed action resets the cached probe, so the next probe asks again
      const afterFail = calls.length;
      await win.probe();
      expect(calls.length).toBe(afterFail + 1);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('reports a missing compiler honestly and retries once one appears', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-win-nocc-'));
    try {
      let haveCompiler = false;
      const compile = fakeCompiler(() => haveCompiler);
      const { run, calls } = fakeRunner((file, args) => compile(file, args) ?? OK);
      const win = createWindowController({ platform: 'linux', env: { DISPLAY: ':0' }, cacheDir: dir, run });
      const first = await win.control({ action: 'restore', process: 'xterm' });
      expect(first.ok).toBe(false);
      expect(first.error).toContain('could not build the X11 window helper');
      expect(first.error).toContain('cc not found');
      expect(first.matchedTitle).toBeNull();
      haveCompiler = true;
      expect((await win.probe()).ok).toBe(true);
      expect(calls.some(c => c.file === path.join(dir, 'fairy-window-v1'))).toBe(true);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
