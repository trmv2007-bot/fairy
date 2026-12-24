// OS pointer injection backends (v1.6).
//
// Electron's Node runtime cannot call user32, CoreGraphics or libXtst directly.
// Each platform gets a small helper, invoked only when Fairy actually moves or
// clicks, and every helper is honest when it cannot run:
//
//   win32   Windows PowerShell (built in) compiles a tiny C# P/Invoke shim
//           against user32!SendInput / SetCursorPos. No compiler to install;
//           slower startup than a native addon. UIPI still blocks elevated
//           windows and the UAC secure desktop.
//   darwin  osascript's JavaScript bridge posts CGEventPost events. TCC
//           Accessibility permission is required for the helper; a signed
//           native helper is the reliable route for a shipped Mac build.
//   linux   X11 only. A tiny C helper using XTest is compiled on demand (needs
//           cc + libX11/libXtst runtime, no dev headers) into the app's cache
//           directory. Wayland is refused with a reason, never faked.
//
// The registry, overlay and helpers are electron-free and injected so each
// command line can be unit-tested with a fake process runner.
import { execFile } from 'node:child_process';
import { constants, promises as fsp } from 'node:fs';
import path from 'node:path';
import { X11_BUTTON, type PointerAvailability, type PointerButton } from '../../system/pointer.js';

export interface PointerProcessOptions {
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  maxBuffer?: number;
}

export interface PointerProcessOutcome {
  code: number;
  stdout: string;
  stderr: string;
  timedOut: boolean;
}

export type PointerProcessRunner = (
  file: string,
  args: string[],
  opts: PointerProcessOptions,
) => Promise<PointerProcessOutcome>;

export interface PointerInjector {
  readonly backend: string;
  probe(): Promise<PointerAvailability>;
  /** Coordinates are in the backend's own space (physical pixels on win32/X11). */
  move(x: number, y: number): Promise<void>;
  click(x: number, y: number, button: PointerButton, count: number): Promise<void>;
}

export interface PointerInjectorEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Writable cache directory (the Linux helper binary is compiled here). */
  cacheDir: string;
  run: PointerProcessRunner;
}

export type PointerHelperAction =
  | { type: 'probe' }
  | { type: 'move'; x: number; y: number }
  | { type: 'click'; x: number; y: number; button: PointerButton; count: number };

/** Real child-process runner (argv array, no shell, hidden on Windows). */
export function nodeProcessRunner(file: string, args: string[], opts: PointerProcessOptions): Promise<PointerProcessOutcome> {
  return new Promise(resolve => {
    execFile(
      file,
      args,
      {
        timeout: opts.timeoutMs,
        ...(opts.env !== undefined ? { env: opts.env } : {}),
        ...(opts.cwd !== undefined ? { cwd: opts.cwd } : {}),
        maxBuffer: opts.maxBuffer ?? 64 * 1024,
        windowsHide: true,
      },
      (err, stdout, stderr) => {
        const e = err as (NodeJS.ErrnoException & { killed?: boolean }) | null;
        let code = 0;
        if (e !== null) {
          code = typeof e.code === 'number' ? e.code : e.code === 'ENOENT' ? 127 : 1;
        }
        const errText = String(stderr ?? '') || (e !== null ? e.message : '');
        resolve({
          code,
          stdout: String(stdout ?? ''),
          stderr: errText,
          timedOut: e?.killed === true,
        });
      },
    );
  });
}

function okAvail(backend: string, detail: string | null): PointerAvailability {
  return { ok: true, backend, reason: null, detail };
}

function failAvail(backend: string, reason: string): PointerAvailability {
  return { ok: false, backend, reason: shortError(reason), detail: null };
}

function shortError(text: string, fallback = 'pointer helper failed'): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return fallback;
  return clean.length <= 240 ? clean : `${clean.slice(0, 239)}…`;
}

/** Cache only successful probes; a denied permission can be granted later. */
abstract class CachingInjector implements PointerInjector {
  abstract readonly backend: string;
  protected ok: Promise<PointerAvailability> | null = null;

  protected abstract doProbe(): Promise<PointerAvailability>;

  probe(): Promise<PointerAvailability> {
    if (this.ok !== null) return this.ok;
    const pending = this.doProbe();
    this.ok = pending;
    void pending.then(a => {
      if (!a.ok && this.ok === pending) this.ok = null;
    });
    return pending;
  }

  protected resetProbe(): void {
    this.ok = null;
  }

  abstract move(x: number, y: number): Promise<void>;
  abstract click(x: number, y: number, button: PointerButton, count: number): Promise<void>;
}

// ── Windows ─────────────────────────────────────────────────────────────────

const WIN32_BACKEND = 'win32-sendinput';

const WIN32_CSHARP = [
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Threading;',
  'public static class FairyPointer {',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct INPUT { public uint type; public MOUSEINPUT mi; }',
  '  [DllImport("user32.dll", SetLastError = true)]',
  '  static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);',
  '  [DllImport("user32.dll", SetLastError = true)]',
  '  static extern bool SetCursorPos(int X, int Y);',
  '  static string Send(uint flags, int dx, int dy) {',
  '    INPUT[] inputs = new INPUT[1];',
  '    inputs[0].type = 0;',
  '    inputs[0].mi.dx = dx;',
  '    inputs[0].mi.dy = dy;',
  '    inputs[0].mi.mouseData = 0;',
  '    inputs[0].mi.dwFlags = flags;',
  '    inputs[0].mi.time = 0;',
  '    inputs[0].mi.dwExtraInfo = IntPtr.Zero;',
  '    uint sent = SendInput(1, inputs, Marshal.SizeOf(typeof(INPUT)));',
  '    if (sent != 1) return "SendInput failed (error " + Marshal.GetLastWin32Error() + ")";',
  '    return "ok";',
  '  }',
  '  public static string Move(int x, int y) {',
  '    if (!SetCursorPos(x, y)) return "SetCursorPos failed (error " + Marshal.GetLastWin32Error() + ")";',
  '    return Send(0x0001, 0, 0);',
  '  }',
  '  public static string Click(int x, int y, uint down, uint up, int count) {',
  '    if (!SetCursorPos(x, y)) return "SetCursorPos failed (error " + Marshal.GetLastWin32Error() + ")";',
  '    string moved = Send(0x0001, 0, 0);',
  '    if (moved != "ok") return moved;',
  '    for (int i = 0; i < count; i++) {',
  '      string a = Send(down, 0, 0);',
  '      if (a != "ok") return a;',
  '      Thread.Sleep(45);',
  '      string b = Send(up, 0, 0);',
  '      if (b != "ok") return b;',
  '      if (i + 1 < count) Thread.Sleep(90);',
  '    }',
  '    return "ok";',
  '  }',
  '}',
].join('\n');

const WIN32_BUTTON_FLAGS: Record<PointerButton, { down: number; up: number }> = {
  left: { down: 0x0002, up: 0x0004 },
  right: { down: 0x0008, up: 0x0010 },
  middle: { down: 0x0020, up: 0x0040 },
};

const WIN32_PROBE = [
  "if ($PSVersionTable.PSVersion.Major -lt 5) { [Console]::Error.Write('Windows PowerShell 5 or newer is required'); exit 2 }",
  "[Console]::Out.Write('windows-powershell ' + $PSVersionTable.PSVersion.ToString())",
].join('\n');

/** Build the PowerShell script for one action. Only integers/enum values are interpolated. */
export function buildWin32Script(action: PointerHelperAction): string {
  if (action.type === 'probe') return WIN32_PROBE;
  const x = Math.round(action.x);
  const y = Math.round(action.y);
  let call: string;
  if (action.type === 'move') {
    call = `[FairyPointer]::Move(${x}, ${y})`;
  } else {
    const flags = WIN32_BUTTON_FLAGS[action.button];
    const count = Math.min(3, Math.max(1, Math.round(action.count)));
    call = `[FairyPointer]::Click(${x}, ${y}, ${flags.down}, ${flags.up}, ${count})`;
  }
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "Add-Type -TypeDefinition @'",
    WIN32_CSHARP,
    "'@",
    `$r = ${call}`,
    "if ($r -ne 'ok') { [Console]::Error.Write($r); exit 1 }",
    "[Console]::Out.Write('ok')",
    "} catch { [Console]::Error.Write($_.Exception.Message); exit 1 }",
  ].join('\n');
}

/** `-EncodedCommand` takes UTF-16LE base64, so no quoting layer can mangle the script. */
export function win32PowerShellArgs(script: string): string[] {
  return [
    '-NoProfile',
    '-NonInteractive',
    '-ExecutionPolicy',
    'Bypass',
    '-WindowStyle',
    'Hidden',
    '-EncodedCommand',
    Buffer.from(script, 'utf16le').toString('base64'),
  ];
}

class Win32Injector extends CachingInjector {
  readonly backend = WIN32_BACKEND;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv) {
    super();
  }

  protected async doProbe(): Promise<PointerAvailability> {
    const r = await this.run('powershell.exe', win32PowerShellArgs(buildWin32Script({ type: 'probe' })), {
      timeoutMs: 8_000,
      env: this.env,
    });
    if (r.timedOut) return failAvail(this.backend, 'Windows PowerShell probe timed out');
    if (r.code !== 0) {
      return failAvail(this.backend, `Windows PowerShell is unavailable: ${shortError(r.stderr || r.stdout, `exit ${r.code}`)}`);
    }
    return okAvail(this.backend, r.stdout.trim() || null);
  }

  private async exec(action: PointerHelperAction): Promise<void> {
    const r = await this.run('powershell.exe', win32PowerShellArgs(buildWin32Script(action)), {
      timeoutMs: 12_000,
      env: this.env,
    });
    if (r.timedOut) {
      this.resetProbe();
      throw new Error('Windows pointer helper timed out');
    }
    if (r.code !== 0) {
      this.resetProbe();
      throw new Error(shortError(r.stderr || r.stdout, `Windows pointer helper exited ${r.code}`));
    }
    if (!r.stdout.includes('ok')) {
      this.resetProbe();
      throw new Error(shortError(r.stdout, 'Windows pointer helper gave no confirmation'));
    }
  }

  async move(x: number, y: number): Promise<void> {
    await this.exec({ type: 'move', x, y });
  }

  async click(x: number, y: number, button: PointerButton, count: number): Promise<void> {
    await this.exec({ type: 'click', x, y, button, count });
  }
}

// ── macOS ───────────────────────────────────────────────────────────────────

const DARWIN_BACKEND = 'darwin-cgevent-jxa';

const DARWIN_PROBE_SCRIPT = [
  "ObjC.import('CoreGraphics');",
  'function run() {',
  '  try {',
  '    if ($.CGPreflightPostEventAccess()) return "ok";',
  '    return "denied";',
  '  } catch (e) {',
  '    return "error: " + e.message;',
  '  }',
  '}',
].join('\n');

const DARWIN_ACTION_SCRIPT = [
  "ObjC.import('CoreGraphics');",
  "ObjC.import('Foundation');",
  'function post(ev) {',
  '  if (!ev) throw new Error("CGEventCreateMouseEvent returned null");',
  '  $.CGEventPost($.kCGHIDEventTap, ev);',
  '}',
  'function run(argv) {',
  '  var action = argv[0];',
  '  var x = Number(argv[1]);',
  '  var y = Number(argv[2]);',
  '  if (!isFinite(x) || !isFinite(y)) throw new Error("bad coordinates");',
  '  var point = $.CGPointMake(x, y);',
  '  if (action === "move") {',
  '    post($.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, point, $.kCGMouseButtonLeft));',
  '    return "ok";',
  '  }',
  '  if (action === "click") {',
  '    var button = argv[3];',
  '    var count = Number(argv[4]);',
  '    var downType = $.kCGEventLeftMouseDown;',
  '    var upType = $.kCGEventLeftMouseUp;',
  '    var cgButton = $.kCGMouseButtonLeft;',
  '    if (button === "right") { downType = $.kCGEventRightMouseDown; upType = $.kCGEventRightMouseUp; cgButton = $.kCGMouseButtonRight; }',
  '    else if (button === "middle") { downType = $.kCGEventOtherMouseDown; upType = $.kCGEventOtherMouseUp; cgButton = $.kCGMouseButtonCenter; }',
  '    post($.CGEventCreateMouseEvent(null, $.kCGEventMouseMoved, point, $.kCGMouseButtonLeft));',
  '    for (var i = 0; i < count; i++) {',
  '      post($.CGEventCreateMouseEvent(null, downType, point, cgButton));',
  '      $.NSThread.sleepForTimeInterval(0.045);',
  '      post($.CGEventCreateMouseEvent(null, upType, point, cgButton));',
  '      if (i + 1 < count) $.NSThread.sleepForTimeInterval(0.09);',
  '    }',
  '    return "ok";',
  '  }',
  '  throw new Error("unknown action " + action);',
  '}',
].join('\n');

/** osascript argv for one action: script via -e, action values as plain arguments. */
export function buildDarwinArgs(action: PointerHelperAction): string[] {
  if (action.type === 'probe') return ['-l', 'JavaScript', '-e', DARWIN_PROBE_SCRIPT];
  if (action.type === 'move') {
    return ['-l', 'JavaScript', '-e', DARWIN_ACTION_SCRIPT, 'move', String(Math.round(action.x)), String(Math.round(action.y))];
  }
  const count = Math.min(3, Math.max(1, Math.round(action.count)));
  return [
    '-l', 'JavaScript', '-e', DARWIN_ACTION_SCRIPT,
    'click', String(Math.round(action.x)), String(Math.round(action.y)), action.button, String(count),
  ];
}

class DarwinInjector extends CachingInjector {
  readonly backend = DARWIN_BACKEND;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv) {
    super();
  }

  protected async doProbe(): Promise<PointerAvailability> {
    const r = await this.run('osascript', buildDarwinArgs({ type: 'probe' }), { timeoutMs: 10_000, env: this.env });
    if (r.timedOut) return failAvail(this.backend, 'osascript probe timed out');
    const out = r.stdout.trim();
    if (r.code !== 0) return failAvail(this.backend, `osascript is unavailable: ${shortError(r.stderr || out, `exit ${r.code}`)}`);
    if (out === 'ok') return okAvail(this.backend, 'CGPreflightPostEventAccess confirmed');
    if (out === 'denied') {
      return failAvail(
        this.backend,
        'Accessibility permission is not granted — enable Fairy (and /usr/bin/osascript if prompted) in System Settings → Privacy & Security → Accessibility. A signed native helper is required for a reliable macOS grant.',
      );
    }
    return failAvail(this.backend, `post-event access check failed: ${shortError(out, 'no answer')}`);
  }

  private async exec(action: PointerHelperAction): Promise<void> {
    const r = await this.run('osascript', buildDarwinArgs(action), { timeoutMs: 12_000, env: this.env });
    if (r.timedOut) {
      this.resetProbe();
      throw new Error('macOS pointer helper timed out');
    }
    if (r.code !== 0) {
      this.resetProbe();
      throw new Error(shortError(r.stderr || r.stdout, `macOS pointer helper exited ${r.code}`));
    }
    if (!r.stdout.includes('ok')) {
      this.resetProbe();
      throw new Error(shortError(r.stdout, 'macOS pointer helper gave no confirmation'));
    }
  }

  async move(x: number, y: number): Promise<void> {
    await this.exec({ type: 'move', x, y });
  }

  async click(x: number, y: number, button: PointerButton, count: number): Promise<void> {
    await this.exec({ type: 'click', x, y, button, count });
  }
}

// ── Linux (X11 / XTest) ─────────────────────────────────────────────────────

export const LINUX_BACKEND = 'linux-xtest';
const LINUX_BINARY_NAME = 'fairy-pointer-v1';

/**
 * X11 pointer helper. Uses dlopen for libX11/libXtst so neither -dev headers
 * nor pkg-config are needed at build time — only a C compiler and the runtime
 * libraries. Deliberately no Wayland or uinput path: Wayland blocks synthetic
 * global input, and a setuid/uinput daemon is not something this app installs.
 */
export const LINUX_POINTER_SOURCE = `/* Fairy desktop pointer helper (X11 XTest). Built on demand by the app. */
#define _DEFAULT_SOURCE
#include <dlfcn.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

typedef struct _XDisplay Display;

typedef struct {
  void *x11;
  void *xtst;
  Display *(*open_display)(const char *);
  int (*close_display)(Display *);
  int (*sync)(Display *, int);
  int (*fake_motion)(Display *, int, int, int, unsigned long);
  int (*fake_button)(Display *, unsigned int, int, unsigned long);
  int (*query_extension)(Display *, int *, int *, int *, int *);
} Fp;

static int load_fp(Fp *fp, char *err, size_t n) {
  memset(fp, 0, sizeof(*fp));
  fp->x11 = dlopen("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!fp->x11) { snprintf(err, n, "libX11.so.6 not found"); return 0; }
  fp->xtst = dlopen("libXtst.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!fp->xtst) { snprintf(err, n, "libXtst.so.6 not found (install libxtst6)"); return 0; }
  fp->open_display = (Display *(*)(const char *))dlsym(fp->x11, "XOpenDisplay");
  fp->close_display = (int (*)(Display *))dlsym(fp->x11, "XCloseDisplay");
  fp->sync = (int (*)(Display *, int))dlsym(fp->x11, "XSync");
  fp->fake_motion = (int (*)(Display *, int, int, int, unsigned long))dlsym(fp->xtst, "XTestFakeMotionEvent");
  fp->fake_button = (int (*)(Display *, unsigned int, int, unsigned long))dlsym(fp->xtst, "XTestFakeButtonEvent");
  fp->query_extension = (int (*)(Display *, int *, int *, int *, int *))dlsym(fp->xtst, "XTestQueryExtension");
  if (!fp->open_display || !fp->close_display || !fp->sync || !fp->fake_motion || !fp->fake_button || !fp->query_extension) {
    snprintf(err, n, "X11 or XTest symbols are missing from the loaded libraries");
    return 0;
  }
  return 1;
}

static Display *open_checked(Fp *fp, char *err, size_t n) {
  Display *dpy = fp->open_display(NULL);
  int a = 0, b = 0, c = 0, d = 0;
  if (!dpy) { snprintf(err, n, "cannot open X display (is DISPLAY set?)"); return NULL; }
  if (!fp->query_extension(dpy, &a, &b, &c, &d)) {
    fp->close_display(dpy);
    snprintf(err, n, "XTest extension is not available on this X server");
    return NULL;
  }
  return dpy;
}

static int parse_int(const char *s, int lo, int hi, int *out) {
  char *end = NULL;
  long v = strtol(s, &end, 10);
  if (end == s || *end != '\\0' || v < lo || v > hi) return 0;
  *out = (int)v;
  return 1;
}

int main(int argc, char **argv) {
  if (argc < 2) {
    fprintf(stderr, "usage: fairy-pointer probe|move x y|click x y button count\\n");
    return 2;
  }
  Fp fp;
  char err[256];
  err[0] = '\\0';
  if (!load_fp(&fp, err, sizeof(err))) { fprintf(stderr, "%s\\n", err); return 1; }
  Display *dpy = open_checked(&fp, err, sizeof(err));
  if (!dpy) { fprintf(stderr, "%s\\n", err); return 1; }
  int rc = 0;
  if (strcmp(argv[1], "probe") == 0) {
    printf("ok\\n");
  } else if (strcmp(argv[1], "move") == 0 && argc == 4) {
    int x, y;
    if (!parse_int(argv[2], -100000, 100000, &x) || !parse_int(argv[3], -100000, 100000, &y)) {
      fprintf(stderr, "bad coordinates\\n"); rc = 2;
    } else if (!fp.fake_motion(dpy, -1, x, y, 0)) {
      fprintf(stderr, "XTestFakeMotionEvent failed\\n"); rc = 1;
    }
  } else if (strcmp(argv[1], "click") == 0 && argc == 6) {
    int x, y, button, count;
    if (!parse_int(argv[2], -100000, 100000, &x) || !parse_int(argv[3], -100000, 100000, &y) ||
        !parse_int(argv[4], 1, 7, &button) || !parse_int(argv[5], 1, 3, &count)) {
      fprintf(stderr, "bad click arguments\\n"); rc = 2;
    } else if (!fp.fake_motion(dpy, -1, x, y, 0)) {
      fprintf(stderr, "XTestFakeMotionEvent failed\\n"); rc = 1;
    } else {
      fp.sync(dpy, 0);
      for (int i = 0; i < count && rc == 0; i++) {
        usleep(15000);
        if (!fp.fake_button(dpy, (unsigned int)button, 1, 0)) { fprintf(stderr, "XTestFakeButtonEvent press failed\\n"); rc = 1; break; }
        fp.sync(dpy, 0);
        usleep(45000);
        if (!fp.fake_button(dpy, (unsigned int)button, 0, 0)) { fprintf(stderr, "XTestFakeButtonEvent release failed\\n"); rc = 1; break; }
        fp.sync(dpy, 0);
        if (i + 1 < count) usleep(90000);
      }
    }
  } else {
    fprintf(stderr, "usage: fairy-pointer probe|move x y|click x y button count\\n");
    rc = 2;
  }
  if (rc == 0) { fp.sync(dpy, 0); printf("ok\\n"); }
  fp.close_display(dpy);
  return rc;
}
`;

/** argv for the compiled X11 helper. */
export function buildLinuxArgs(action: PointerHelperAction): string[] {
  if (action.type === 'probe') return ['probe'];
  if (action.type === 'move') return ['move', String(Math.round(action.x)), String(Math.round(action.y))];
  const count = Math.min(3, Math.max(1, Math.round(action.count)));
  return ['click', String(Math.round(action.x)), String(Math.round(action.y)), String(X11_BUTTON[action.button]), String(count)];
}

/** Compiler invocation used once per cache directory. */
export function linuxCompileArgs(sourcePath: string, outputPath: string): string[] {
  return ['-O2', '-o', outputPath, sourcePath, '-ldl'];
}

/** Non-null when this session cannot honestly inject global input. */
export function linuxUnavailableReason(env: NodeJS.ProcessEnv): string | null {
  const session = (env['XDG_SESSION_TYPE'] ?? '').toLowerCase();
  const wayland = (env['WAYLAND_DISPLAY'] ?? '') !== '';
  if (session === 'wayland' || wayland) {
    return 'Wayland session: global pointer injection is blocked by the compositor (X11/XTest is required; the RemoteDesktop portal is not implemented)';
  }
  if ((env['DISPLAY'] ?? '') === '') {
    return 'no X11 DISPLAY is set — desktop pointer injection needs an X11 session';
  }
  return null;
}

async function ensureLinuxBinary(
  cacheDir: string,
  run: PointerProcessRunner,
): Promise<{ path: string | null; error: string | null }> {
  try {
    await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const binary = path.join(cacheDir, LINUX_BINARY_NAME);
    try {
      await fsp.access(binary, constants.X_OK);
      return { path: binary, error: null };
    } catch {
      // not built yet
    }
    const source = path.join(cacheDir, `${LINUX_BINARY_NAME}.c`);
    const tmp = path.join(cacheDir, `${LINUX_BINARY_NAME}.${process.pid}.tmp`);
    await fsp.writeFile(source, LINUX_POINTER_SOURCE, { encoding: 'utf8', mode: 0o600 });
    let lastError = '';
    for (const compiler of ['cc', 'gcc']) {
      const r = await run(compiler, linuxCompileArgs(source, tmp), { timeoutMs: 20_000 });
      if (r.code === 0) {
        await fsp.rename(tmp, binary);
        await fsp.chmod(binary, 0o700);
        return { path: binary, error: null };
      }
      lastError = shortError(r.stderr || r.stdout, r.code === 127 ? `${compiler} not found` : `exit ${r.code}`);
      if (r.code !== 127) break; // a compiler exists but rejected the source
    }
    await fsp.rm(tmp, { force: true });
    return { path: null, error: `could not build the X11 pointer helper: ${lastError}` };
  } catch (err) {
    return { path: null, error: `could not prepare the X11 pointer helper: ${shortError(err instanceof Error ? err.message : String(err))}` };
  }
}

class LinuxInjector extends CachingInjector {
  readonly backend = LINUX_BACKEND;
  private binary: Promise<{ path: string | null; error: string | null }> | null = null;

  constructor(
    private readonly run: PointerProcessRunner,
    private readonly env: NodeJS.ProcessEnv,
    private readonly cacheDir: string,
  ) {
    super();
  }

  private getBinary(): Promise<{ path: string | null; error: string | null }> {
    if (this.binary === null) {
      this.binary = ensureLinuxBinary(this.cacheDir, this.run);
      void this.binary.then(res => {
        if (res.path === null) this.binary = null; // allow a retry after installing a compiler
      });
    }
    return this.binary;
  }

  protected async doProbe(): Promise<PointerAvailability> {
    const reason = linuxUnavailableReason(this.env);
    if (reason !== null) return failAvail(this.backend, reason);
    const built = await this.getBinary();
    if (built.path === null) return failAvail(this.backend, built.error ?? 'X11 pointer helper unavailable');
    const r = await this.run(built.path, buildLinuxArgs({ type: 'probe' }), { timeoutMs: 8_000, env: this.env });
    if (r.timedOut) return failAvail(this.backend, 'X11 pointer helper probe timed out');
    if (r.code !== 0) return failAvail(this.backend, shortError(r.stderr || r.stdout, `X11 pointer helper exited ${r.code}`));
    return okAvail(this.backend, 'compiled helper reached an X server with XTest');
  }

  private async exec(args: string[]): Promise<void> {
    const reason = linuxUnavailableReason(this.env);
    if (reason !== null) throw new Error(reason);
    const built = await this.getBinary();
    if (built.path === null) throw new Error(built.error ?? 'X11 pointer helper unavailable');
    const r = await this.run(built.path, args, { timeoutMs: 8_000, env: this.env });
    if (r.timedOut) {
      this.resetProbe();
      throw new Error('X11 pointer helper timed out');
    }
    if (r.code !== 0) {
      this.resetProbe();
      throw new Error(shortError(r.stderr || r.stdout, `X11 pointer helper exited ${r.code}`));
    }
    if (!r.stdout.includes('ok')) {
      this.resetProbe();
      throw new Error(shortError(r.stdout, 'X11 pointer helper gave no confirmation'));
    }
  }

  async move(x: number, y: number): Promise<void> {
    await this.exec(buildLinuxArgs({ type: 'move', x, y }));
  }

  async click(x: number, y: number, button: PointerButton, count: number): Promise<void> {
    await this.exec(buildLinuxArgs({ type: 'click', x, y, button, count }));
  }
}

// ── Factory ─────────────────────────────────────────────────────────────────

class UnsupportedInjector extends CachingInjector {
  readonly backend: string;

  constructor(platform: string) {
    super();
    this.backend = `unsupported-${platform}`;
  }

  protected async doProbe(): Promise<PointerAvailability> {
    return failAvail(this.backend, `desktop pointer injection is not implemented for platform "${this.backend.replace('unsupported-', '')}"`);
  }

  async move(): Promise<void> {
    throw new Error(`desktop pointer injection is not implemented (${this.backend})`);
  }

  async click(): Promise<void> {
    throw new Error(`desktop pointer injection is not implemented (${this.backend})`);
  }
}

export function createPointerInjector(env: PointerInjectorEnv): PointerInjector {
  switch (env.platform) {
    case 'win32': return new Win32Injector(env.run, env.env);
    case 'darwin': return new DarwinInjector(env.run, env.env);
    case 'linux': return new LinuxInjector(env.run, env.env, env.cacheDir);
    default: return new UnsupportedInjector(env.platform);
  }
}
