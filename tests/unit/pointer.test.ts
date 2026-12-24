// v1.6 desktop pointer: pure geometry, the three native helper command lines,
// the visible overlay's motion/lifecycle and the service ordering guarantee
// (nothing is injected until the overlay is on screen).
import { describe, it, expect, vi, afterEach } from 'vitest';
import { mkdtempSync, rmSync, existsSync, statSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  clampPointerTarget,
  parsePointerButton,
  X11_BUTTON,
  type PointerAvailability,
  type PointerButton,
  type PointerDisplay,
} from '../../src/system/pointer.js';
import {
  LINUX_BACKEND,
  LINUX_POINTER_SOURCE,
  buildDarwinArgs,
  buildLinuxArgs,
  buildWin32Script,
  createPointerInjector,
  linuxCompileArgs,
  linuxUnavailableReason,
  nodeProcessRunner,
  win32PowerShellArgs,
  type PointerInjector,
  type PointerProcessOptions,
  type PointerProcessOutcome,
  type PointerProcessRunner,
} from '../../src/desktop/pointer/backend.js';
import { PointerOverlay, type OverlaySurface, type Point } from '../../src/desktop/pointer/overlay.js';
import { PointerService } from '../../src/desktop/pointer/service.js';

const D = (id: string, x: number, y: number, width: number, height: number, primary = false): PointerDisplay => ({
  id, label: id, bounds: { x, y, width, height }, scaleFactor: 1, primary,
});

describe('pointer geometry', () => {
  const displays = [D('main', 0, 0, 1920, 1080, true), D('left', -1280, 0, 1280, 1024)];

  it('passes exact hits through untouched (and rounds fractions)', () => {
    expect(clampPointerTarget(displays, 100, 200)).toEqual({ x: 100, y: 200, displayId: 'main', clamped: false });
    expect(clampPointerTarget(displays, 100.4, 200.6)).toEqual({ x: 100, y: 201, displayId: 'main', clamped: false });
    // negative space on a display placed left of the primary
    expect(clampPointerTarget(displays, -500, 300)).toEqual({ x: -500, y: 300, displayId: 'left', clamped: false });
    expect(clampPointerTarget(displays, -1, 5)).toEqual({ x: -1, y: 5, displayId: 'left', clamped: false });
    // edges are inclusive on the last pixel
    expect(clampPointerTarget(displays, 0, 0)).toMatchObject({ displayId: 'main', clamped: false });
    expect(clampPointerTarget(displays, 1919, 1079)).toEqual({ x: 1919, y: 1079, displayId: 'main', clamped: false });
    expect(clampPointerTarget(displays, -1280, 0)).toMatchObject({ displayId: 'left', clamped: false });
  });

  it('right/bottom edges are exclusive: width rolls into the next display or clamps to width - 1', () => {
    // x = 1920 is one past the main display: no neighbour on the right, so it clamps to 1919.
    expect(clampPointerTarget(displays, 1920, 500)).toEqual({ x: 1919, y: 500, displayId: 'main', clamped: true });
    // Contiguous displays: x = 0 belongs to main (checked first), x = -1280..-1 belongs to left.
    expect(clampPointerTarget(displays, -1281, 500)).toEqual({ x: -1280, y: 500, displayId: 'left', clamped: true });
    const two = [D('a', 0, 0, 1920, 1080, true), D('b', 1920, 0, 1920, 1080)];
    // x + width of display a is the first pixel of display b: an exact hit, not a clamp.
    expect(clampPointerTarget(two, 1920, 10)).toEqual({ x: 1920, y: 10, displayId: 'b', clamped: false });
    expect(clampPointerTarget(two, 3840, 10)).toEqual({ x: 3839, y: 10, displayId: 'b', clamped: true });
  });

  it('pulls points in the desktop gap or far outside to the nearest display pixel', () => {
    // Display above the primary with a gap column at x 100..150, y -500..-1.
    const withGap = [D('main', 0, 0, 1920, 1080, true), D('top', 200, -400, 800, 400)];
    // In the gap: nearest display is `top` (x=200, y=-1) for (150, -100); main is (150, 0).
    const gap = clampPointerTarget(withGap, 150, -100);
    expect(gap.clamped).toBe(true);
    expect(gap.displayId).toBe('top');
    expect(gap).toMatchObject({ x: 200, y: -100 });
    // Far outside right and below: nearest corner of the top display vs. main — Euclidean.
    const far = clampPointerTarget(withGap, 500, -2000);
    expect(far).toEqual({ x: 500, y: -400, displayId: 'top', clamped: true });
    const farRight = clampPointerTarget(withGap, 99999, 99999);
    expect(farRight).toEqual({ x: 1919, y: 1079, displayId: 'main', clamped: true });
    const farLeft = clampPointerTarget(displays, -99999, -99999);
    expect(farLeft).toEqual({ x: -1280, y: 0, displayId: 'left', clamped: true });
  });

  it('refuses empty geometry and non-finite coordinates', () => {
    expect(() => clampPointerTarget([], 0, 0)).toThrow(/no display geometry/);
    expect(() => clampPointerTarget(displays, Number.NaN, 0)).toThrow(/finite/);
    expect(() => clampPointerTarget(displays, 0, Number.POSITIVE_INFINITY)).toThrow(/finite/);
  });

  it('validates button names and maps X11 button numbers', () => {
    expect(parsePointerButton('left')).toBe('left');
    expect(parsePointerButton('right')).toBe('right');
    expect(parsePointerButton('middle')).toBe('middle');
    for (const bad of ['LEFT', 'primary', '', null, undefined, 1, {}]) {
      expect(parsePointerButton(bad)).toBeNull();
    }
    expect(X11_BUTTON).toEqual({ left: 1, middle: 2, right: 3 });
  });
});

// ── helpers for fake runners ────────────────────────────────────────────────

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

// ── Windows ─────────────────────────────────────────────────────────────────

describe('Windows helper (win32-sendinput)', () => {
  it('interpolates only integers and enum flags into the PowerShell script', () => {
    const move = buildWin32Script({ type: 'move', x: -40, y: 12.6 });
    expect(move).toContain('[FairyPointer]::Move(-40, 13)');
    expect(move).toContain('SetCursorPos');
    expect(move).toContain('SendInput');
    expect(move).toContain("if ($r -ne 'ok')");

    const click = buildWin32Script({ type: 'click', x: 300, y: 400, button: 'right', count: 9 });
    expect(click).toContain('[FairyPointer]::Click(300, 400, 8, 16, 3)'); // right down/up flags; count clamped to 3
    expect(buildWin32Script({ type: 'click', x: 1, y: 2, button: 'middle', count: 1 }))
      .toContain('[FairyPointer]::Click(1, 2, 32, 64, 1)');
    expect(buildWin32Script({ type: 'click', x: 1, y: 2, button: 'left', count: 2 }))
      .toContain('[FairyPointer]::Click(1, 2, 2, 4, 2)');

    const probe = buildWin32Script({ type: 'probe' });
    expect(probe).toContain('PSVersion.Major -lt 5');
    expect(probe).not.toContain('FairyPointer');
    // A shell metacharacter can never reach the script from coordinates: they are numbers only.
    expect(buildWin32Script({ type: 'move', x: 0, y: 0 })).not.toContain('; rm');
  });

  it('encodes the script as UTF-16LE base64 behind -EncodedCommand with no profile', () => {
    const script = "Write-Output 'héllo ✓'";
    const args = win32PowerShellArgs(script);
    expect(args.slice(0, 7)).toEqual(['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-EncodedCommand']);
    const decoded = Buffer.from(args[7] ?? '', 'base64').toString('utf16le');
    expect(decoded).toBe(script);
    // no raw newlines or quotes land on the command line
    expect(args[7]).not.toMatch(/[\s'"]/);
  });

  it('probes PowerShell, caches success, and runs move/click through the runner', async () => {
    const { run, calls } = fakeRunner((_file, args) => {
      const decoded = Buffer.from(args[args.length - 1] ?? '', 'base64').toString('utf16le');
      if (decoded.includes('PSVersion')) return { code: 0, stdout: 'windows-powershell 5.1.22621.2506' };
      return OK;
    });
    const inj = createPointerInjector({ platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, cacheDir: '/unused', run });
    expect(inj.backend).toBe('win32-sendinput');

    const a = await inj.probe();
    expect(a).toEqual({ ok: true, backend: 'win32-sendinput', reason: null, detail: 'windows-powershell 5.1.22621.2506' });
    await inj.probe();
    expect(calls).toHaveLength(1); // success cached
    expect(calls[0]?.file).toBe('powershell.exe');
    expect(calls[0]?.opts.env).toEqual({ SystemRoot: 'C:\\Windows' });
    expect(calls[0]?.opts.timeoutMs).toBe(8_000);

    await inj.move(10, 20);
    await inj.click(30, 40, 'right', 2);
    expect(calls.map(c => c.file)).toEqual(['powershell.exe', 'powershell.exe', 'powershell.exe']);
    expect(calls[1]?.opts.timeoutMs).toBe(12_000);
    const moveScript = Buffer.from(calls[1]?.args.at(-1) ?? '', 'base64').toString('utf16le');
    const clickScript = Buffer.from(calls[2]?.args.at(-1) ?? '', 'base64').toString('utf16le');
    expect(moveScript).toContain('[FairyPointer]::Move(10, 20)');
    expect(clickScript).toContain('[FairyPointer]::Click(30, 40, 8, 16, 2)');
  });

  it('reports a missing PowerShell honestly and does not cache the failure', async () => {
    let n = 0;
    const { run } = fakeRunner(() => {
      n++;
      return n === 1
        ? { code: 127, stderr: "'powershell.exe' is not recognized" }
        : { code: 0, stdout: 'windows-powershell 5.1' };
    });
    const inj = createPointerInjector({ platform: 'win32', env: {}, cacheDir: '/unused', run });
    const first = await inj.probe();
    expect(first.ok).toBe(false);
    expect(first.reason).toContain('Windows PowerShell is unavailable');
    const second = await inj.probe();
    expect(second.ok).toBe(true); // a later probe asks again
    expect(n).toBe(2);

    const timeouts = fakeRunner(() => ({ timedOut: true }));
    const t = createPointerInjector({ platform: 'win32', env: {}, cacheDir: '/unused', run: timeouts.run });
    expect((await t.probe()).reason).toContain('timed out');
  });

  it('throws the helper error and invalidates the probe cache when an action fails', async () => {
    let actionFails = true;
    const { run } = fakeRunner((_f, args) => {
      const decoded = Buffer.from(args[args.length - 1] ?? '', 'base64').toString('utf16le');
      if (decoded.includes('PSVersion')) return { code: 0, stdout: 'windows-powershell 5.1' };
      return actionFails ? { code: 1, stderr: 'SendInput failed (error 5)' } : OK;
    });
    const inj = createPointerInjector({ platform: 'win32', env: {}, cacheDir: '/unused', run });
    expect((await inj.probe()).ok).toBe(true);
    await expect(inj.move(1, 2)).rejects.toThrow('SendInput failed (error 5)');
    actionFails = false;
    // Cache was reset by the failure, so the next call asks PowerShell again.
    await inj.move(1, 2);
    await expect(inj.click(1, 2, 'left', 1)).resolves.toBeUndefined();

    const silent = fakeRunner((_f, args) => {
      const decoded = Buffer.from(args[args.length - 1] ?? '', 'base64').toString('utf16le');
      return decoded.includes('PSVersion') ? { code: 0, stdout: 'windows-powershell 5.1' } : { code: 0, stdout: '' };
    });
    const inj2 = createPointerInjector({ platform: 'win32', env: {}, cacheDir: '/unused', run: silent.run });
    await expect(inj2.move(1, 2)).rejects.toThrow(/no confirmation/);
  });
});

// ── macOS ───────────────────────────────────────────────────────────────────

describe('macOS helper (darwin-cgevent-jxa)', () => {
  it('builds osascript argv with action values as plain arguments', () => {
    const probe = buildDarwinArgs({ type: 'probe' });
    expect(probe.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(probe[3]).toContain('CGPreflightPostEventAccess');
    expect(probe).toHaveLength(4);

    const move = buildDarwinArgs({ type: 'move', x: -12.4, y: 30.5 });
    expect(move.slice(0, 3)).toEqual(['-l', 'JavaScript', '-e']);
    expect(move.slice(4)).toEqual(['move', '-12', '31']);
    expect(move[3]).toContain('CGEventPost');
    expect(move[3]).toContain('kCGEventMouseMoved');

    const click = buildDarwinArgs({ type: 'click', x: 5, y: 6, button: 'middle', count: 7 });
    expect(click.slice(4)).toEqual(['click', '5', '6', 'middle', '3']); // count clamped to 3
    expect(click[3]).toContain('kCGEventOtherMouseDown');
    expect(click[3]).toContain('kCGMouseButtonCenter');
    // the script text itself never contains coordinates — they ride in argv
    expect(click[3]).not.toContain('6,');
  });

  it('maps probe answers to honest availability', async () => {
    const answer = (out: string) => fakeRunner(() => ({ code: 0, stdout: out }));
    const mk = (out: string) => createPointerInjector({ platform: 'darwin', env: {}, cacheDir: '/unused', run: answer(out).run });

    const ok = await mk('ok\n').probe();
    expect(ok).toEqual({ ok: true, backend: 'darwin-cgevent-jxa', reason: null, detail: 'CGPreflightPostEventAccess confirmed' });

    const denied = await mk('denied\n').probe();
    expect(denied.ok).toBe(false);
    expect(denied.reason).toContain('Accessibility permission is not granted');
    expect(denied.reason).toContain('System Settings');

    const odd = await mk('error: boom\n').probe();
    expect(odd.ok).toBe(false);
    expect(odd.reason).toContain('post-event access check failed: error: boom');

    const missing = fakeRunner(() => ({ code: 127, stderr: 'osascript: command not found' }));
    const m2 = createPointerInjector({ platform: 'darwin', env: {}, cacheDir: '/unused', run: missing.run });
    expect((await m2.probe()).reason).toContain('osascript is unavailable');

    const slow = fakeRunner(() => ({ timedOut: true }));
    const m3 = createPointerInjector({ platform: 'darwin', env: {}, cacheDir: '/unused', run: slow.run });
    expect((await m3.probe()).reason).toContain('timed out');
  });

  it('does not cache a denied probe, and runs actions via osascript argv', async () => {
    let trusted = false;
    const { run, calls } = fakeRunner((_f, args) => {
      if (args[4] === undefined) return { code: 0, stdout: trusted ? 'ok' : 'denied' };
      return OK;
    });
    const inj = createPointerInjector({ platform: 'darwin', env: {}, cacheDir: '/unused', run });
    expect((await inj.probe()).ok).toBe(false);
    trusted = true; // Master grants Accessibility in System Settings
    expect((await inj.probe()).ok).toBe(true);
    await inj.probe();
    expect(calls.filter(c => c.args[4] === undefined)).toHaveLength(2); // success cached after the grant

    await inj.move(100, 200);
    await inj.click(100, 200, 'left', 1);
    expect(calls.slice(-2).map(c => c.args.slice(4))).toEqual([
      ['move', '100', '200'],
      ['click', '100', '200', 'left', '1'],
    ]);
    expect(calls.at(-1)?.opts.timeoutMs).toBe(12_000);
  });

  it('throws when osascript fails or gives no confirmation', async () => {
    const failing = fakeRunner((_f, args) => (args[4] === undefined ? { code: 0, stdout: 'ok' } : { code: 1, stderr: 'execution error: not authorized (-1743)' }));
    const inj = createPointerInjector({ platform: 'darwin', env: {}, cacheDir: '/unused', run: failing.run });
    await expect(inj.click(1, 2, 'left', 1)).rejects.toThrow('not authorized');
    await expect(inj.click(1, 2, 'left', 1)).rejects.toThrow('not authorized'); // cache was reset, probe replays ok
  });
});

// ── Linux ───────────────────────────────────────────────────────────────────

describe('Linux helper (linux-xtest)', () => {
  it('refuses Wayland and a missing DISPLAY with a named reason', () => {
    expect(linuxUnavailableReason({ DISPLAY: ':0' })).toBeNull();
    expect(linuxUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'x11' })).toBeNull();
    expect(linuxUnavailableReason({ DISPLAY: ':0', XDG_SESSION_TYPE: 'wayland' })).toContain('Wayland');
    expect(linuxUnavailableReason({ DISPLAY: ':0', WAYLAND_DISPLAY: 'wayland-0' })).toContain('Wayland');
    expect(linuxUnavailableReason({})).toContain('no X11 DISPLAY');
    expect(linuxUnavailableReason({ DISPLAY: '' })).toContain('no X11 DISPLAY');
    expect(linuxUnavailableReason({ WAYLAND_DISPLAY: 'wayland-0' })).toContain('Wayland'); // Wayland reason wins
  });

  it('builds helper argv with X11 button numbers and clamped counts', () => {
    expect(buildLinuxArgs({ type: 'probe' })).toEqual(['probe']);
    expect(buildLinuxArgs({ type: 'move', x: -3.6, y: 10 })).toEqual(['move', '-4', '10']);
    expect(buildLinuxArgs({ type: 'click', x: 7, y: 8, button: 'right', count: 2 })).toEqual(['click', '7', '8', '3', '2']);
    expect(buildLinuxArgs({ type: 'click', x: 7, y: 8, button: 'middle', count: 99 })).toEqual(['click', '7', '8', '2', '3']);
    expect(linuxCompileArgs('/a/src.c', '/a/out')).toEqual(['-O2', '-o', '/a/out', '/a/src.c', '-ldl']);
  });

  it('never invokes a compiler or helper on Wayland or without DISPLAY', async () => {
    const { run, calls } = fakeRunner(() => OK);
    for (const env of [{ WAYLAND_DISPLAY: 'wayland-0', DISPLAY: ':0' }, { DISPLAY: '' }, {}]) {
      const inj = createPointerInjector({ platform: 'linux', env, cacheDir: '/nonexistent-should-not-be-created', run });
      const a = await inj.probe();
      expect(a.ok).toBe(false);
      expect(a.backend).toBe(LINUX_BACKEND);
      expect(a.reason).toMatch(/Wayland|no X11 DISPLAY/);
      await expect(inj.move(1, 2)).rejects.toThrow(/Wayland|no X11 DISPLAY/);
    }
    expect(calls).toHaveLength(0);
  });

  it('rebuilds once when the compiler is missing, then works after it appears', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-ptr-build-'));
    try {
      let haveCompiler = false;
      const { run, calls } = fakeRunner((file, args) => {
        if (file === 'cc' || file === 'gcc') {
          if (!haveCompiler) return { code: 127, stderr: '' }; // spawn ENOENT: no message, exit 127
          // emulate the compiler producing the output binary
          const out = args[args.indexOf('-o') + 1] ?? '';
          // touch: exec bit + content 'ok' so probe can "run" it
          writeFileSync(out, '#!/bin/sh\necho ok\n', { mode: 0o700 });
          return { code: 0 };
        }
        return OK;
      });
      const inj = createPointerInjector({ platform: 'linux', env: { DISPLAY: ':0' }, cacheDir: dir, run });
      const noCompiler = await inj.probe();
      expect(noCompiler.ok).toBe(false);
      expect(noCompiler.reason).toContain('could not build the X11 pointer helper');
      expect(noCompiler.reason).toContain('cc not found');
      // source was written for inspection, no half-built binary left behind
      expect(existsSync(path.join(dir, 'fairy-pointer-v1.c'))).toBe(true);
      expect(existsSync(path.join(dir, 'fairy-pointer-v1'))).toBe(false);

      haveCompiler = true;
      const built = await inj.probe();
      expect(built.ok).toBe(true);
      expect(built.detail).toContain('XTest');
      const bin = path.join(dir, 'fairy-pointer-v1');
      expect(statSync(bin).mode & 0o111).not.toBe(0);
      const probeCall = calls.at(-1);
      expect(probeCall?.file).toBe(bin);
      expect(probeCall?.args).toEqual(['probe']);

      await inj.move(5, 6);
      await inj.click(5, 6, 'left', 2);
      expect(calls.slice(-2).map(c => c.args)).toEqual([
        ['move', '5', '6'],
        ['click', '5', '6', '1', '2'],
      ]);
      // cached probe: no second compile or probe
      const before = calls.length;
      await inj.probe();
      expect(calls.length).toBe(before);

      // A failing action resets the cache and surfaces the helper's own error.
      const failing = fakeRunner((file) => (file === bin ? { code: 1, stderr: 'XTestFakeMotionEvent failed' } : OK));
      const inj2 = createPointerInjector({ platform: 'linux', env: { DISPLAY: ':0' }, cacheDir: dir, run: failing.run });
      await expect(inj2.move(1, 1)).rejects.toThrow('XTestFakeMotionEvent failed');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it('compiles the real C source with the system compiler and the binary fails honestly without X', async () => {
    // Real integration probe: no fakes. Skips cleanly when no C compiler exists.
    const dir = mkdtempSync(path.join(tmpdir(), 'fairy-ptr-cc-'));
    try {
      const src = path.join(dir, 'helper.c');
      const bin = path.join(dir, 'helper');
      writeFileSync(src, LINUX_POINTER_SOURCE, 'utf8');
      let compiled = false;
      let lastErr = '';
      for (const cc of ['cc', 'gcc']) {
        const r = await nodeProcessRunner(cc, linuxCompileArgs(src, bin), { timeoutMs: 30_000 });
        if (r.code === 0) { compiled = true; break; }
        lastErr = r.stderr || r.stdout;
        if (r.code !== 127) break;
      }
      if (!compiled) {
        // No compiler on this machine: the injector above already covers the
        // "could not build" path, so nothing is pretended here.
        expect(lastErr === '' || /not found|ENOENT/i.test(lastErr)).toBe(true);
        return;
      }
      expect(existsSync(bin)).toBe(true);

      // Run with DISPLAY cleared: either the X libraries are missing or there is
      // no display — both are honest non-zero failures with a named reason.
      const noDisplay = await nodeProcessRunner(bin, ['probe'], { timeoutMs: 8_000, env: { PATH: process.env['PATH'] ?? '', DISPLAY: '' } });
      expect(noDisplay.code).not.toBe(0);
      expect(noDisplay.stdout).not.toContain('ok');
      expect(noDisplay.stderr).toMatch(/libX11\.so\.6 not found|libXtst\.so\.6 not found|cannot open X display|XTest extension is not available/);

      // Usage errors are rejected before touching any display library.
      const usage = await nodeProcessRunner(bin, ['click', '1', '2', '99', '1'], { timeoutMs: 8_000, env: { PATH: process.env['PATH'] ?? '', DISPLAY: '' } });
      expect(usage.code).not.toBe(0);
      expect(usage.stderr).not.toContain('ok');

      // The source shipped to the cache directory is exactly what was compiled here.
      expect(readFileSync(src, 'utf8')).toBe(LINUX_POINTER_SOURCE);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 45_000);
});

describe('unsupported platforms', () => {
  it('answers with a backend name and an honest refusal, never a fake success', async () => {
    const { run, calls } = fakeRunner(() => OK);
    const inj = createPointerInjector({ platform: 'aix' as NodeJS.Platform, env: {}, cacheDir: '/unused', run });
    expect(inj.backend).toBe('unsupported-aix');
    const a = await inj.probe();
    expect(a.ok).toBe(false);
    expect(a.reason).toContain('not implemented');
    await expect(inj.move(1, 2)).rejects.toThrow(/not implemented/);
    await expect(inj.click(1, 2, 'left', 1)).rejects.toThrow(/not implemented/);
    expect(calls).toHaveLength(0);
  });
});

// ── overlay animation ───────────────────────────────────────────────────────

function fakeSurface() {
  const origins: Point[] = [];
  const pulses: { button: PointerButton }[] = [];
  const events: string[] = [];
  let shown = 0;
  let hidden = 0;
  const surface: OverlaySurface = {
    setOrigin: (x, y) => { origins.push({ x, y }); },
    show: () => { shown++; events.push('show'); },
    hide: () => { hidden++; events.push('hide'); },
    pulse: (button) => { pulses.push({ button }); events.push(`pulse:${button}`); },
  };
  return { surface, origins, pulses, events, shown: () => shown, hidden: () => hidden };
}

describe('PointerOverlay', () => {
  afterEach(() => { vi.useRealTimers(); });

  it('glides from the real cursor to the target, offset by the hotspot, and lands exactly', async () => {
    vi.useFakeTimers();
    const s = fakeSurface();
    const ov = new PointerOverlay(s.surface, { size: 80, hotspot: { x: 26, y: 26 }, moveMs: 100, frameMs: 10 });
    expect(ov.position()).toBeNull();
    const done = ov.glideTo({ x: 300, y: 200 }, { x: 0, y: 0 });
    await vi.advanceTimersByTimeAsync(0);
    expect(s.shown()).toBe(1);
    expect(s.origins[0]).toEqual({ x: -26, y: -26 }); // cursor (0,0) minus hotspot
    await vi.advanceTimersByTimeAsync(120);
    await done;
    expect(s.origins.at(-1)).toEqual({ x: 274, y: 174 }); // target (300,200) minus hotspot
    expect(ov.position()).toEqual({ x: 300, y: 200 });
    // eased path is monotonic and never overshoots
    for (const o of s.origins) {
      expect(o.x).toBeGreaterThanOrEqual(-26);
      expect(o.x).toBeLessThanOrEqual(274);
      expect(o.y).toBeGreaterThanOrEqual(-26);
      expect(o.y).toBeLessThanOrEqual(174);
    }
    // multiple intermediate frames (not a single teleport)
    expect(s.origins.length).toBeGreaterThan(3);
  });

  it('starts offset from the target when the OS cursor is unknown', async () => {
    vi.useFakeTimers();
    const s = fakeSurface();
    const ov = new PointerOverlay(s.surface, { size: 80, hotspot: { x: 26, y: 26 }, moveMs: 0, startOffset: { x: 48, y: 36 } });
    await ov.glideTo({ x: 500, y: 400 }, null);
    expect(s.origins[0]).toEqual({ x: 426, y: 338 }); // started 48/36 up-left of target, hotspot removed
    expect(s.origins.at(-1)).toEqual({ x: 474, y: 374 });
    expect(s.origins).toHaveLength(2); // moveMs 0: no animation frames
    expect(ov.position()).toEqual({ x: 500, y: 400 });
  });

  it('a newer glide supersedes the older one and the old promise resolves early', async () => {
    vi.useFakeTimers();
    const s = fakeSurface();
    const ov = new PointerOverlay(s.surface, { size: 80, hotspot: { x: 26, y: 26 }, moveMs: 200, frameMs: 20 });
    let firstDone = false;
    const first = ov.glideTo({ x: 1000, y: 1000 }, { x: 0, y: 0 }).then(() => { firstDone = true; });
    await vi.advanceTimersByTimeAsync(40);
    expect(firstDone).toBe(false);
    const second = ov.glideTo({ x: 50, y: 60 }, { x: 0, y: 0 });
    // the superseded glide resolves on its next scheduled tick, without reaching 1000
    await vi.advanceTimersByTimeAsync(20);
    await first;
    expect(firstDone).toBe(true);
    expect(ov.position()).not.toEqual({ x: 1000, y: 1000 });
    await vi.advanceTimersByTimeAsync(260);
    await second;
    expect(ov.position()).toEqual({ x: 50, y: 60 });
    expect(s.origins.at(-1)).toEqual({ x: 24, y: 34 });
  });

  it('pulses once per click at the helper cadence (and at least once)', async () => {
    vi.useFakeTimers();
    const s = fakeSurface();
    const ov = new PointerOverlay(s.surface, { size: 80, hotspot: { x: 26, y: 26 }, clickGapMs: 100 });
    const p = ov.pulse('right', 3);
    await vi.advanceTimersByTimeAsync(99);
    expect(s.pulses).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1); // t = 100: second pulse fires
    expect(s.pulses).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(99); // t = 199: the third pulse is not due yet
    expect(s.pulses).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(1); // t = 200: third pulse, promise settles
    await p;
    expect(s.pulses).toEqual([{ button: 'right' }, { button: 'right' }, { button: 'right' }]);
    await ov.pulse('left', 0);
    expect(s.pulses).toHaveLength(4);
  });

  it('holds briefly after an action, then hides; a fresh glide cancels the pending hide', async () => {
    vi.useFakeTimers();
    const s = fakeSurface();
    const ov = new PointerOverlay(s.surface, { size: 80, hotspot: { x: 26, y: 26 }, holdMs: 1000, moveMs: 0 });
    ov.hold();
    await vi.advanceTimersByTimeAsync(999);
    expect(s.hidden()).toBe(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(s.hidden()).toBe(1);

    ov.hold();
    await vi.advanceTimersByTimeAsync(500);
    await ov.glideTo({ x: 10, y: 10 }, { x: 10, y: 10 });
    await vi.advanceTimersByTimeAsync(2000);
    expect(s.hidden()).toBe(1); // the hold from before the glide never fired
  });

  it('hideNow drops a running glide and hides immediately', async () => {
    vi.useFakeTimers();
    const s = fakeSurface();
    const ov = new PointerOverlay(s.surface, { size: 80, hotspot: { x: 26, y: 26 }, moveMs: 500, frameMs: 20 });
    const glide = ov.glideTo({ x: 800, y: 800 }, { x: 0, y: 0 });
    await vi.advanceTimersByTimeAsync(60);
    ov.hideNow();
    expect(s.hidden()).toBe(1);
    await vi.advanceTimersByTimeAsync(20); // the superseded glide resolves on its next tick
    await glide;
    const countAtHide = s.origins.length;
    await vi.advanceTimersByTimeAsync(1000);
    expect(s.origins.length).toBe(countAtHide); // no frames after hide
    expect(ov.position()).not.toEqual({ x: 800, y: 800 });
  });
});

// ── service ordering ────────────────────────────────────────────────────────

const AVAIL_OK: PointerAvailability = { ok: true, backend: 'test-backend', reason: null, detail: null };

function pointerHarness(over: {
  probe?: () => Promise<PointerAvailability>;
  move?: (x: number, y: number) => Promise<void>;
  click?: (x: number, y: number, button: PointerButton, count: number) => Promise<void>;
  glide?: (target: { x: number; y: number }, from?: { x: number; y: number } | null) => Promise<void>;
  displays?: PointerDisplay[];
  cursor?: { x: number; y: number } | null;
  toBackendPoint?: (p: { x: number; y: number }) => { x: number; y: number };
} = {}) {
  const events: string[] = [];
  const injected: unknown[] = [];
  const journal: { type: string; payload: Record<string, unknown>; acknowledged: boolean }[] = [];
  const injector: PointerInjector = {
    backend: 'test-backend',
    probe: async () => {
      events.push('probe');
      return over.probe ? await over.probe() : AVAIL_OK;
    },
    move: async (x, y) => {
      events.push(`inject:move:${x},${y}`);
      injected.push(['move', x, y]);
      if (over.move) await over.move(x, y);
    },
    click: async (x, y, button, count) => {
      events.push(`inject:click:${x},${y}:${button}:${count}`);
      injected.push(['click', x, y, button, count]);
      if (over.click) await over.click(x, y, button, count);
    },
  };
  const overlay = {
    glideTo: async (target: { x: number; y: number }, from?: { x: number; y: number } | null) => {
      events.push(`glide:${target.x},${target.y}`);
      if (over.glide) await over.glide(target, from);
    },
    pulse: async (button: PointerButton, count: number) => { events.push(`pulse:${button}:${count}`); },
    hold: () => { events.push('hold'); },
    hideNow: () => { events.push('hide'); },
  };
  const displays = over.displays ?? [D('main', 0, 0, 1920, 1080, true)];
  const service = new PointerService({
    host: {
      displays: () => displays,
      cursor: () => (over.cursor === undefined ? { x: 10, y: 10 } : over.cursor),
      toBackendPoint: over.toBackendPoint ?? ((p) => ({ x: Math.round(p.x * 2), y: Math.round(p.y * 2) })),
    },
    injector,
    overlay,
    journal: { append: (e) => { journal.push(e); } },
  });
  return { service, events, injected, journal };
}

describe('PointerService', () => {
  it('moves: probe → glide → inject (converted to backend pixels) → hold, and journals the action', async () => {
    const h = pointerHarness();
    const out = await h.service.move(100.4, 50.6);
    expect(out).toMatchObject({ ok: true, action: 'move', x: 100, y: 51, clamped: false, displayId: 'main', button: null, count: null, backend: 'test-backend', error: null });
    expect(h.events).toEqual(['probe', 'glide:100,51', 'inject:move:200,102', 'hold']);
    expect(h.injected).toEqual([['move', 200, 102]]);
    expect(h.journal).toHaveLength(1);
    expect(h.journal[0]).toMatchObject({
      type: 'pointer.action',
      acknowledged: true,
      payload: { action: 'move', requested: { x: 100.4, y: 50.6 }, landed: { x: 100, y: 51 }, clamped: false, displayId: 'main', ok: true },
    });
    expect(h.service.backend()).toBe('test-backend');
  });

  it('clicks: clamps to the nearest display, pulses once per click, then holds', async () => {
    const h = pointerHarness({ displays: [D('main', 0, 0, 1920, 1080, true), D('left', -1280, 0, 1280, 1024)] });
    const out = await h.service.click(-5000, 9000, 'right', 2);
    expect(out).toMatchObject({ ok: true, action: 'click', x: -1280, y: 1023, clamped: true, displayId: 'left', button: 'right', count: 2 });
    expect(h.events).toEqual(['probe', 'glide:-1280,1023', 'inject:click:-2560,2046:right:2', 'pulse:right:2', 'hold']);

    // count is clamped to 1..3 and a missing button falls back to left while pulsing
    const h2 = pointerHarness();
    await h2.service.click(5, 5, 'left', 0);
    await h2.service.click(5, 5, 'middle', 99);
    expect(h2.injected).toEqual([['click', 10, 10, 'left', 1], ['click', 10, 10, 'middle', 3]]);
    expect(h2.events.filter(e => e.startsWith('pulse'))).toEqual(['pulse:left:1', 'pulse:middle:3']);
  });

  it('refuses BEFORE gliding or injecting when the backend is unavailable', async () => {
    const h = pointerHarness({ probe: async () => ({ ok: false, backend: 'test-backend', reason: 'Wayland session: blocked', detail: null }) });
    const out = await h.service.click(10, 20, 'left', 1);
    expect(out).toMatchObject({ ok: false, action: 'click', x: 10, y: 20, error: 'Wayland session: blocked', displayId: '' });
    expect(h.events).toEqual(['probe']);
    expect(h.journal[0]).toMatchObject({ acknowledged: false, payload: { ok: false } });
  });

  it('refuses when the geometry is unusable or the probe itself throws', async () => {
    const noDisplays = pointerHarness({ displays: [] });
    const a = await noDisplays.service.move(1, 2);
    expect(a.ok).toBe(false);
    expect(a.error).toContain('no display geometry');
    expect(noDisplays.events).toEqual(['probe']);

    const probeThrows = pointerHarness({ probe: async () => { throw new Error('spawn ENOENT'); } });
    const b = await probeThrows.service.move(1, 2);
    expect(b).toMatchObject({ ok: false, error: 'spawn ENOENT' });
    expect(probeThrows.injected).toHaveLength(0);
  });

  it('if the visible cursor cannot be shown, NOTHING is injected and the overlay is hidden', async () => {
    const h = pointerHarness({ glide: async () => { throw new Error('cursor overlay failed to load'); } });
    const out = await h.service.click(300, 300, 'left', 1);
    expect(out.ok).toBe(false);
    expect(out.error).toBe('cursor overlay unavailable: cursor overlay failed to load');
    // coordinates are still reported so the model knows where it meant to click
    expect(out).toMatchObject({ x: 300, y: 300, displayId: 'main' });
    expect(h.events).toEqual(['probe', 'glide:300,300', 'hide']);
    expect(h.injected).toHaveLength(0);
  });

  it('a failing coordinate conversion or injector hides the overlay and reports the error', async () => {
    const conv = pointerHarness({ toBackendPoint: () => { throw new Error('dipToScreenPoint failed'); } });
    const a = await conv.service.move(10, 10);
    expect(a).toMatchObject({ ok: false, error: 'coordinate conversion failed: dipToScreenPoint failed' });
    expect(conv.events).toEqual(['probe', 'glide:10,10', 'hide']);
    expect(conv.injected).toHaveLength(0);

    const fail = pointerHarness({ click: async () => { throw new Error('XTestFakeButtonEvent failed'); } });
    const b = await fail.service.click(10, 10, 'left', 1);
    expect(b).toMatchObject({ ok: false, error: 'XTestFakeButtonEvent failed' });
    expect(fail.events).toEqual(['probe', 'glide:10,10', 'inject:click:20,20:left:1', 'hide']);
    expect(fail.journal[0]).toMatchObject({ acknowledged: false });
  });

  it('a pulse failure after the click landed does not turn success into failure', async () => {
    const h = pointerHarness();
    const svc = new PointerService({
      host: { displays: () => [D('main', 0, 0, 100, 100, true)], cursor: () => null, toBackendPoint: p => p },
      injector: { backend: 'test', probe: async () => AVAIL_OK, move: async () => {}, click: async () => {} },
      overlay: {
        glideTo: async () => {},
        pulse: async () => { throw new Error('renderer gone'); },
        hold: () => {},
        hideNow: () => {},
      },
    });
    const out = await svc.click(10, 10, 'left', 1);
    expect(out.ok).toBe(true);
  });

  it('serialises overlapping actions and keeps running after a failure', async () => {
    const order: string[] = [];
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const svc = new PointerService({
      host: { displays: () => [D('main', 0, 0, 500, 500, true)], cursor: () => null, toBackendPoint: p => p },
      injector: {
        backend: 'test',
        probe: async () => AVAIL_OK,
        move: async (x) => {
          order.push(`start:${x}`);
          if (x === 1) await gate;
          if (x === 2) throw new Error('second fails');
          order.push(`end:${x}`);
        },
        click: async () => {},
      },
      overlay: { glideTo: async () => {}, pulse: async () => {}, hold: () => {}, hideNow: () => {} },
    });
    const p1 = svc.move(1, 1);
    const p2 = svc.move(2, 2);
    const p3 = svc.move(3, 3);
    await Promise.resolve();
    await Promise.resolve();
    await Promise.resolve();
    expect(order).toEqual(['start:1']); // second waits for the first
    release();
    expect((await p1).ok).toBe(true);
    expect((await p2).ok).toBe(false);
    expect((await p3).ok).toBe(true); // queue survives a failed action
    expect(order).toEqual(['start:1', 'end:1', 'start:2', 'start:3', 'end:3']);
  });

  it('info() reports availability, displays and cursor, degrading gracefully', async () => {
    const h = pointerHarness({ cursor: null });
    const info = await h.service.info();
    expect(info.availability).toEqual(AVAIL_OK);
    expect(info.displays).toHaveLength(1);
    expect(info.cursor).toBeNull();

    const broken = new PointerService({
      host: {
        displays: () => { throw new Error('screen API not ready'); },
        cursor: () => { throw new Error('screen API not ready'); },
        toBackendPoint: p => p,
      },
      injector: { backend: 'b', probe: async () => AVAIL_OK, move: async () => {}, click: async () => {} },
      overlay: { glideTo: async () => {}, pulse: async () => {}, hold: () => {}, hideNow: () => {} },
    });
    expect(await broken.info()).toEqual({ availability: AVAIL_OK, displays: [], cursor: null });
    expect(await broken.probe()).toEqual(AVAIL_OK);
  });

  it('hide() passes straight through, and a broken journal never hides a completed action', async () => {
    const h = pointerHarness();
    let hidden = 0;
    const svc = new PointerService({
      host: { displays: () => [D('main', 0, 0, 100, 100, true)], cursor: () => null, toBackendPoint: p => p },
      injector: { backend: 'test', probe: async () => AVAIL_OK, move: async () => {}, click: async () => {} },
      overlay: { glideTo: async () => {}, pulse: async () => {}, hold: () => {}, hideNow: () => { hidden++; } },
      journal: { append: () => { throw new Error('disk full'); } },
    });
    expect((await svc.move(5, 5)).ok).toBe(true);
    svc.hide();
    expect(hidden).toBe(1);
    expect(h.service.backend()).toBe('test-backend');
  });
});
