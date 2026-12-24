// OS keyboard + window-control backends (v1.7).
//
// Same shape as the pointer backends (src/desktop/pointer/backend.ts): every
// platform gets a small native helper, invoked only when Fairy acts, that is
// honest when it cannot run:
//
//   win32   Windows PowerShell (built in) compiles C# P/Invoke shims against
//           user32!SendInput (KEYEVENTF_UNICODE typing + VK combos) and
//           user32!EnumWindows/ShowWindow/SetForegroundWindow. Text and window
//           filters are embedded as UTF-8 base64, never interpolated raw.
//           UIPI still blocks elevated windows and the UAC secure desktop.
//   darwin  osascript's JavaScript bridge (JXA) posts CGEvent keyboards and
//           drives System Events for window control. TCC Accessibility is
//           required; a signed native helper is the reliable route for a
//           shipped Mac build.
//   linux   X11 only. Two tiny C helpers (keyboard via libX11 + libXtst, window
//           control via libX11 alone) are compiled on demand into the app's
//           cache directory. Wayland is refused with a reason, never faked.
//
// Everything here is electron-free and takes an injected process runner so
// each command line can be unit-tested with a fake runner.
import { constants, promises as fsp } from 'node:fs';
import path from 'node:path';
import {
  formatKeyCombo,
  type OsActionResult,
  type OsAvailability,
  type OsKeyCombo,
  type OsModifier,
  type WindowControlAction,
  type WindowControlOutcome,
  type WindowControlRequest,
} from '../../system/os-control.js';
import {
  nodeProcessRunner,
  type PointerProcessOptions,
  type PointerProcessOutcome,
  type PointerProcessRunner,
} from '../pointer/backend.js';

export { nodeProcessRunner };
export type { PointerProcessOptions, PointerProcessOutcome, PointerProcessRunner };

export interface KeyboardInjector {
  readonly backend: string;
  probe(): Promise<OsAvailability>;
  /** Type unicode text into the focused window. */
  type(text: string): Promise<OsActionResult>;
  /** Press modifiers + key, then release in reverse order. */
  press(combo: OsKeyCombo): Promise<OsActionResult>;
}

export interface WindowController {
  readonly backend: string;
  probe(): Promise<OsAvailability>;
  control(req: WindowControlRequest): Promise<WindowControlOutcome>;
}

export interface OsBackendEnv {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  /** Writable cache directory (Linux helpers are compiled here). */
  cacheDir: string;
  run: PointerProcessRunner;
}

// ── Shared helpers ──────────────────────────────────────────────────────────

function okAvail(backend: string, detail: string | null): OsAvailability {
  return { ok: true, backend, reason: null, detail };
}

function failAvail(backend: string, reason: string): OsAvailability {
  return { ok: false, backend, reason: shortError(reason), detail: null };
}

function shortError(text: string, fallback = 'OS helper failed'): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean === '') return fallback;
  return clean.length <= 240 ? clean : `${clean.slice(0, 239)}…`;
}

/** Cache only successful probes; a denied permission can be granted later. */
abstract class CachingProbe {
  abstract readonly backend: string;
  protected ok: Promise<OsAvailability> | null = null;

  protected abstract doProbe(): Promise<OsAvailability>;

  probe(): Promise<OsAvailability> {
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

const WIN32_PROBE = [
  "if ($PSVersionTable.PSVersion.Major -lt 5) { [Console]::Error.Write('Windows PowerShell 5 or newer is required'); exit 2 }",
  "[Console]::Out.Write('windows-powershell ' + $PSVersionTable.PSVersion.ToString())",
].join('\n');

/** UTF-8 base64 for embedding untrusted text inside a helper script. */
function b64(text: string): string {
  return Buffer.from(text, 'utf8').toString('base64');
}

function failResult(backend: string, error: string): OsActionResult {
  return { ok: false, backend, error: shortError(error) };
}

function failWindow(
  backend: string,
  action: WindowControlAction,
  error: string,
  title: string | null = null,
  proc: string | null = null,
): WindowControlOutcome {
  return { ok: false, backend, action, matchedTitle: title, matchedProcess: proc, error: shortError(error) };
}

// ── Windows keyboard (win32-sendinput-keyboard) ─────────────────────────────

export const WIN32_KEYBOARD_BACKEND = 'win32-sendinput-keyboard';

export const WIN32_VK: Record<string, number> = {
  ...Object.fromEntries('abcdefghijklmnopqrstuvwxyz'.split('').map((c, i) => [c, 0x41 + i])),
  ...Object.fromEntries('0123456789'.split('').map((c, i) => [c, 0x30 + i])),
  enter: 0x0d,
  tab: 0x09,
  esc: 0x1b,
  space: 0x20,
  backspace: 0x08,
  delete: 0x2e,
  insert: 0x2d,
  up: 0x26,
  down: 0x28,
  left: 0x25,
  right: 0x27,
  home: 0x24,
  end: 0x23,
  pageup: 0x21,
  pagedown: 0x22,
  f1: 0x70, f2: 0x71, f3: 0x72, f4: 0x73, f5: 0x74, f6: 0x75,
  f7: 0x76, f8: 0x77, f9: 0x78, f10: 0x79, f11: 0x7a, f12: 0x7b,
  '-': 0xbd, '=': 0xbb, '[': 0xdb, ']': 0xdd, '\\': 0xdc, ';': 0xba,
  "'": 0xde, '`': 0xc0, ',': 0xbc, '.': 0xbe, '/': 0xbf, '+': 0xbb,
};

export const WIN32_MODIFIER_VK: Record<OsModifier, number> = {
  ctrl: 0x11,
  alt: 0x12,
  shift: 0x10,
  meta: 0x5b,
};

/** Keysyms whose Windows virtual key needs the extended-key flag. */
const WIN32_EXTENDED_VK = new Set([0x21, 0x22, 0x23, 0x24, 0x25, 0x26, 0x27, 0x28, 0x2d, 0x2e]);

/** Keys that need Shift held to produce the character on a US layout. */
const SHIFT_CHARS = new Set('!@#$%^&*()_+{}|:"<>?~'.split(''));

const WIN32_KEYBOARD_CSHARP = [
  'using System;',
  'using System.Runtime.InteropServices;',
  'using System.Text;',
  'using System.Threading;',
  'public static class FairyKeyboard {',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct MOUSEINPUT { public int dx; public int dy; public uint mouseData; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct KEYBDINPUT { public ushort wVk; public ushort wScan; public uint dwFlags; public uint time; public IntPtr dwExtraInfo; }',
  '  [StructLayout(LayoutKind.Explicit)]',
  '  public struct INPUTUNION { [FieldOffset(0)] public MOUSEINPUT mi; [FieldOffset(0)] public KEYBDINPUT ki; }',
  '  [StructLayout(LayoutKind.Sequential)]',
  '  public struct INPUT { public uint type; public INPUTUNION u; }',
  '  [DllImport("user32.dll", SetLastError = true)]',
  '  static extern uint SendInput(uint nInputs, INPUT[] pInputs, int cbSize);',
  '  static string Send(ushort vk, ushort scan, uint flags) {',
  '    INPUT[] a = new INPUT[1];',
  '    a[0].type = 1;',
  '    a[0].u.ki.wVk = vk;',
  '    a[0].u.ki.wScan = scan;',
  '    a[0].u.ki.dwFlags = flags;',
  '    a[0].u.ki.time = 0;',
  '    a[0].u.ki.dwExtraInfo = IntPtr.Zero;',
  '    uint sent = SendInput(1, a, Marshal.SizeOf(typeof(INPUT)));',
  '    if (sent != 1) return "SendInput failed (error " + Marshal.GetLastWin32Error() + ")";',
  '    return "ok";',
  '  }',
  '  static bool IsExt(ushort vk) {',
  '    return vk == 0x21 || vk == 0x22 || vk == 0x23 || vk == 0x24 || vk == 0x25 || vk == 0x26 || vk == 0x27 || vk == 0x28 || vk == 0x2D || vk == 0x2E;',
  '  }',
  '  public static string Type(string data) {',
  '    string text = Encoding.UTF8.GetString(Convert.FromBase64String(data));',
  '    foreach (char ch in text) {',
  '      string r = Send(0, (ushort)ch, 0x0004);',
  '      if (r != "ok") return r;',
  '      r = Send(0, (ushort)ch, 0x0004 | 0x0002);',
  '      if (r != "ok") return r;',
  '      Thread.Sleep(4);',
  '    }',
  '    return "ok";',
  '  }',
  '  public static string Combo(int[] keys) {',
  '    for (int i = 0; i < keys.Length; i++) {',
  '      ushort vk = (ushort)(keys[i] & 0xFFFF);',
  '      string r = Send(vk, 0, IsExt(vk) ? 0x0001u : 0u);',
  '      if (r != "ok") return r;',
  '      Thread.Sleep(15);',
  '    }',
  '    for (int i = keys.Length - 1; i >= 0; i--) {',
  '      ushort vk = (ushort)(keys[i] & 0xFFFF);',
  '      string r = Send(vk, 0, (IsExt(vk) ? 0x0001u : 0u) | 0x0002u);',
  '      if (r != "ok") return r;',
  '      Thread.Sleep(8);',
  '    }',
  '    return "ok";',
  '  }',
  '}',
].join('\n');

export type Win32KeyboardAction =
  | { type: 'probe' }
  | { type: 'type'; text: string }
  | { type: 'press'; combo: OsKeyCombo };

/**
 * Virtual-key codes for a combo, modifiers first and the key last; Shift is
 * inserted when the key character needs it on a US layout. Throws on unknown keys.
 */
export function win32ComboVks(combo: OsKeyCombo): number[] {
  const key = WIN32_VK[combo.key];
  if (key === undefined) throw new Error(`unknown key '${combo.key}' for the Windows keyboard helper`);
  const mods = new Set<OsModifier>(combo.modifiers);
  if (SHIFT_CHARS.has(combo.key)) mods.add('shift');
  const order: OsModifier[] = ['ctrl', 'alt', 'shift', 'meta'];
  return [...order.filter(m => mods.has(m)).map(m => WIN32_MODIFIER_VK[m]), key];
}

/** Build the PowerShell script for one keyboard action. Text is embedded as UTF-8 base64. */
export function buildWin32KeyboardScript(action: Win32KeyboardAction): string {
  if (action.type === 'probe') return WIN32_PROBE;
  let call: string;
  if (action.type === 'type') {
    call = `[FairyKeyboard]::Type('${b64(action.text)}')`;
  } else {
    call = `[FairyKeyboard]::Combo(@(${win32ComboVks(action.combo).join(', ')}))`;
  }
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "Add-Type -TypeDefinition @'",
    WIN32_KEYBOARD_CSHARP,
    "'@",
    `$r = ${call}`,
    "if ($r -ne 'ok') { [Console]::Error.Write($r); exit 1 }",
    "[Console]::Out.Write('ok')",
    "} catch { [Console]::Error.Write($_.Exception.Message); exit 1 }",
  ].join('\n');
}

class Win32KeyboardInjector extends CachingProbe implements KeyboardInjector {
  readonly backend = WIN32_KEYBOARD_BACKEND;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv) {
    super();
  }

  protected async doProbe(): Promise<OsAvailability> {
    const r = await this.run('powershell.exe', win32PowerShellArgs(buildWin32KeyboardScript({ type: 'probe' })), {
      timeoutMs: 8_000,
      env: this.env,
    });
    if (r.timedOut) return failAvail(this.backend, 'Windows PowerShell probe timed out');
    if (r.code !== 0) {
      return failAvail(this.backend, `Windows PowerShell is unavailable: ${shortError(r.stderr || r.stdout, `exit ${r.code}`)}`);
    }
    return okAvail(this.backend, r.stdout.trim() || null);
  }

  private async exec(action: Win32KeyboardAction): Promise<OsActionResult> {
    let script: string;
    try {
      script = buildWin32KeyboardScript(action);
    } catch (err) {
      return failResult(this.backend, err instanceof Error ? err.message : String(err));
    }
    const r = await this.run('powershell.exe', win32PowerShellArgs(script), { timeoutMs: 20_000, env: this.env });
    if (r.timedOut) {
      this.resetProbe();
      return failResult(this.backend, 'Windows keyboard helper timed out');
    }
    if (r.code !== 0) {
      this.resetProbe();
      return failResult(this.backend, shortError(r.stderr || r.stdout, `Windows keyboard helper exited ${r.code}`));
    }
    if (!r.stdout.includes('ok')) {
      this.resetProbe();
      return failResult(this.backend, shortError(r.stdout, 'Windows keyboard helper gave no confirmation'));
    }
    return { ok: true, backend: this.backend, error: null };
  }

  type(text: string): Promise<OsActionResult> {
    return this.exec({ type: 'type', text });
  }

  press(combo: OsKeyCombo): Promise<OsActionResult> {
    return this.exec({ type: 'press', combo });
  }
}

// ── macOS keyboard (darwin-cgevent-keyboard) ────────────────────────────────

export const DARWIN_KEYBOARD_BACKEND = 'darwin-cgevent-keyboard';

export const ACCESSIBILITY_REASON =
  'Accessibility permission is not granted — enable Fairy (and /usr/bin/osascript if prompted) in System Settings → Privacy & Security → Accessibility. A signed native helper is required for a reliable macOS grant.';

/** Standard US-layout macOS virtual keycodes (Carbon kVK_* values). */
export const DARWIN_KEYCODES: Record<string, number> = {
  a: 0, s: 1, d: 2, f: 3, h: 4, g: 5, z: 6, x: 7, c: 8, v: 9, b: 11,
  q: 12, w: 13, e: 14, r: 15, y: 16, t: 17,
  '1': 18, '2': 19, '3': 20, '4': 21, '6': 22, '5': 23, '=': 24, '9': 25, '7': 26, '-': 27, '8': 28, '0': 29,
  ']': 30, o: 31, u: 32, '[': 33, i: 34, p: 35, enter: 36, l: 37, j: 38, "'": 39, k: 40, ';': 41, '\\': 42,
  ',': 43, '/': 44, n: 45, m: 46, '.': 47, tab: 48, space: 49, '`': 50, backspace: 51, esc: 53,
  '+': 24, // kVK_ANSI_Equal with Shift held (Shift is inserted automatically)
  pageup: 116, pagedown: 121, home: 115, end: 119, left: 123, right: 124, down: 125, up: 126,
  delete: 117, insert: 114, // kVK_ForwardDelete (117) and kVK_Help (114, the PC Insert position)
  f1: 122, f2: 120, f3: 99, f4: 118, f5: 96, f6: 97, f7: 98, f8: 100, f9: 101, f10: 109, f11: 103, f12: 111,
};

export const DARWIN_MODIFIER_KEYCODES: Record<OsModifier, number> = {
  ctrl: 59, alt: 58, shift: 56, meta: 55,
};

/** Keycodes for a combo: modifiers in canonical order, then the key (Shift added for '+' etc.). */
export function darwinComboKeycodes(combo: OsKeyCombo): number[] {
  const key = DARWIN_KEYCODES[combo.key];
  if (key === undefined) throw new Error(`unknown key '${combo.key}' for the macOS keyboard helper`);
  const mods = new Set<OsModifier>(combo.modifiers);
  if (SHIFT_CHARS.has(combo.key)) mods.add('shift');
  const order: OsModifier[] = ['ctrl', 'alt', 'shift', 'meta'];
  return [...order.filter(m => mods.has(m)).map(m => DARWIN_MODIFIER_KEYCODES[m]), key];
}

const DARWIN_KEYBOARD_PROBE_SCRIPT = [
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

// JXA CoreGraphics keyboard events. Untested on the Linux dev box: written
// against the CGEventCreateKeyboardEvent / CGEventKeyboardSetUnicodeString
// signatures. Never uses the clipboard.
const DARWIN_KEYBOARD_SCRIPT = [
  "ObjC.import('CoreGraphics');",
  "ObjC.import('Foundation');",
  'function postKey(code, down, flags) {',
  '  var ev = $.CGEventCreateKeyboardEvent(null, code, down);',
  '  if (!ev) throw new Error("CGEventCreateKeyboardEvent returned null");',
  '  if (flags) $.CGEventSetFlags(ev, flags);',
  '  $.CGEventPost($.kCGHIDEventTap, ev);',
  '}',
  'function flagsFor(codes) {',
  '  var f = 0;',
  '  for (var i = 0; i < codes.length; i++) {',
  '    if (codes[i] === 56) f |= $.kCGEventFlagMaskShift;',
  '    if (codes[i] === 59) f |= $.kCGEventFlagMaskControl;',
  '    if (codes[i] === 58) f |= $.kCGEventFlagMaskAlternate;',
  '    if (codes[i] === 55) f |= $.kCGEventFlagMaskCommand;',
  '  }',
  '  return f;',
  '}',
  'function postUnicode(unit, down) {',
  '  var ev = $.CGEventCreateKeyboardEvent(null, 0, down);',
  '  if (!ev) throw new Error("CGEventCreateKeyboardEvent returned null");',
  '  var buf = $.NSMutableData.dataWithLength(2);',
  '  var ptr = buf.mutableBytes;',
  '  ptr[0] = unit & 0xFF;',
  '  ptr[1] = (unit >> 8) & 0xFF;',
  '  $.CGEventKeyboardSetUnicodeString(ev, 1, ptr);',
  '  $.CGEventPost($.kCGHIDEventTap, ev);',
  '}',
  'function run(argv) {',
  '  var action = argv[0];',
  '  if (action === "type") {',
  '    var text = argv[1] === undefined ? "" : String(argv[1]);',
  '    for (var i = 0; i < text.length; i++) {',
  '      var unit = text.charCodeAt(i);',
  '      postUnicode(unit, true);',
  '      postUnicode(unit, false);',
  '      $.NSThread.sleepForTimeInterval(0.004);',
  '    }',
  '    return "ok";',
  '  }',
  '  if (action === "press") {',
  '    var codes = [];',
  '    for (var j = 1; j < argv.length; j++) codes.push(Number(argv[j]));',
  '    if (codes.length === 0) throw new Error("no keycodes");',
  '    var mods = codes.slice(0, codes.length - 1);',
  '    var main = codes[codes.length - 1];',
  '    for (var m = 0; m < mods.length; m++) {',
  '      postKey(mods[m], true, flagsFor(mods.slice(0, m + 1)));',
  '      $.NSThread.sleepForTimeInterval(0.012);',
  '    }',
  '    postKey(main, true, flagsFor(mods));',
  '    $.NSThread.sleepForTimeInterval(0.02);',
  '    postKey(main, false, flagsFor(mods));',
  '    for (var r = mods.length - 1; r >= 0; r--) {',
  '      postKey(mods[r], false, flagsFor(mods.slice(0, r)));',
  '      $.NSThread.sleepForTimeInterval(0.008);',
  '    }',
  '    return "ok";',
  '  }',
  '  throw new Error("unknown action " + action);',
  '}',
].join('\n');

export type DarwinKeyboardAction =
  | { type: 'probe' }
  | { type: 'type'; text: string }
  | { type: 'press'; combo: OsKeyCombo };

/** osascript argv for one keyboard action: script via -e, text/keycodes as plain arguments. */
export function buildDarwinKeyboardArgs(action: DarwinKeyboardAction): string[] {
  if (action.type === 'probe') return ['-l', 'JavaScript', '-e', DARWIN_KEYBOARD_PROBE_SCRIPT];
  if (action.type === 'type') {
    return ['-l', 'JavaScript', '-e', DARWIN_KEYBOARD_SCRIPT, 'type', action.text];
  }
  return ['-l', 'JavaScript', '-e', DARWIN_KEYBOARD_SCRIPT, 'press', ...darwinComboKeycodes(action.combo).map(String)];
}

class DarwinKeyboardInjector extends CachingProbe implements KeyboardInjector {
  readonly backend = DARWIN_KEYBOARD_BACKEND;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv) {
    super();
  }

  protected async doProbe(): Promise<OsAvailability> {
    const r = await this.run('osascript', buildDarwinKeyboardArgs({ type: 'probe' }), { timeoutMs: 10_000, env: this.env });
    if (r.timedOut) return failAvail(this.backend, 'osascript probe timed out');
    const out = r.stdout.trim();
    if (r.code !== 0) return failAvail(this.backend, `osascript is unavailable: ${shortError(r.stderr || out, `exit ${r.code}`)}`);
    if (out === 'ok') return okAvail(this.backend, 'CGPreflightPostEventAccess confirmed');
    if (out === 'denied') return failAvail(this.backend, ACCESSIBILITY_REASON);
    return failAvail(this.backend, `post-event access check failed: ${shortError(out, 'no answer')}`);
  }

  private async exec(action: DarwinKeyboardAction): Promise<OsActionResult> {
    let args: string[];
    try {
      args = buildDarwinKeyboardArgs(action);
    } catch (err) {
      return failResult(this.backend, err instanceof Error ? err.message : String(err));
    }
    const r = await this.run('osascript', args, { timeoutMs: 20_000, env: this.env });
    if (r.timedOut) {
      this.resetProbe();
      return failResult(this.backend, 'macOS keyboard helper timed out');
    }
    if (r.code !== 0) {
      this.resetProbe();
      const combined = `${r.stderr} ${r.stdout}`;
      if (isDarwinPermissionMessage(combined)) return failResult(this.backend, ACCESSIBILITY_REASON);
      return failResult(this.backend, r.stderr || r.stdout || `macOS keyboard helper exited ${r.code}`);
    }
    if (!r.stdout.includes('ok')) {
      this.resetProbe();
      return failResult(this.backend, shortError(r.stdout, 'macOS keyboard helper gave no confirmation'));
    }
    return { ok: true, backend: this.backend, error: null };
  }

  type(text: string): Promise<OsActionResult> {
    return this.exec({ type: 'type', text });
  }

  press(combo: OsKeyCombo): Promise<OsActionResult> {
    return this.exec({ type: 'press', combo });
  }
}

// ── Linux keyboard (linux-xtest-keyboard) ───────────────────────────────────

export const LINUX_KEYBOARD_BACKEND = 'linux-xtest-keyboard';
const LINUX_KEYBOARD_BINARY = 'fairy-keyboard-v1';

/** Non-null when this session cannot honestly inject keyboard input via XTest. */
export function linuxKeyboardUnavailableReason(env: NodeJS.ProcessEnv): string | null {
  const session = (env['XDG_SESSION_TYPE'] ?? '').toLowerCase();
  const wayland = (env['WAYLAND_DISPLAY'] ?? '') !== '';
  if (session === 'wayland' || wayland) {
    return 'Wayland session: global keyboard injection is blocked by the compositor (X11/XTest is required; the RemoteDesktop portal is not implemented)';
  }
  if ((env['DISPLAY'] ?? '') === '') {
    return 'no X11 DISPLAY is set — desktop keyboard injection needs an X11 session';
  }
  return null;
}

/**
 * X11 keyboard helper. Uses dlopen for libX11/libXtst (no dev headers or
 * pkg-config), types printable ASCII plus newline/tab through an explicit
 * char→keysym table, and presses combos via XTestFakeKeyEvent.
 */
export const LINUX_KEYBOARD_SOURCE = `/* Fairy desktop keyboard helper (X11 XTest). Built on demand by the app. */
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
  int (*fake_key)(Display *, unsigned int, int, unsigned long);
  int (*query_extension)(Display *, int *, int *, int *, int *);
  unsigned long (*string_to_keysym)(const char *);
  unsigned char (*keysym_to_keycode)(Display *, unsigned long);
} Fk;

typedef struct { unsigned char ch; const char *keysym; int shift; } KeyChar;

/* Every printable ASCII character (0x20..0x7E), explicit keysym + shift flag. */
static const KeyChar KEY_CHARS[] = {
  { 'a', "a", 0 }, { 'b', "b", 0 }, { 'c', "c", 0 }, { 'd', "d", 0 }, { 'e', "e", 0 }, { 'f', "f", 0 },
  { 'g', "g", 0 }, { 'h', "h", 0 }, { 'i', "i", 0 }, { 'j', "j", 0 }, { 'k', "k", 0 }, { 'l', "l", 0 },
  { 'm', "m", 0 }, { 'n', "n", 0 }, { 'o', "o", 0 }, { 'p', "p", 0 }, { 'q', "q", 0 }, { 'r', "r", 0 },
  { 's', "s", 0 }, { 't', "t", 0 }, { 'u', "u", 0 }, { 'v', "v", 0 }, { 'w', "w", 0 }, { 'x', "x", 0 },
  { 'y', "y", 0 }, { 'z', "z", 0 },
  { 'A', "a", 1 }, { 'B', "b", 1 }, { 'C', "c", 1 }, { 'D', "d", 1 }, { 'E', "e", 1 }, { 'F', "f", 1 },
  { 'G', "g", 1 }, { 'H', "h", 1 }, { 'I', "i", 1 }, { 'J', "j", 1 }, { 'K', "k", 1 }, { 'L', "l", 1 },
  { 'M', "m", 1 }, { 'N', "n", 1 }, { 'O', "o", 1 }, { 'P', "p", 1 }, { 'Q', "q", 1 }, { 'R', "r", 1 },
  { 'S', "s", 1 }, { 'T', "t", 1 }, { 'U', "u", 1 }, { 'V', "v", 1 }, { 'W', "w", 1 }, { 'X', "x", 1 },
  { 'Y', "y", 1 }, { 'Z', "z", 1 },
  { '0', "0", 0 }, { '1', "1", 0 }, { '2', "2", 0 }, { '3', "3", 0 }, { '4', "4", 0 },
  { '5', "5", 0 }, { '6', "6", 0 }, { '7', "7", 0 }, { '8', "8", 0 }, { '9', "9", 0 },
  { ' ', "space", 0 },
  { '-', "minus", 0 }, { '=', "equal", 0 }, { '[', "bracketleft", 0 }, { ']', "bracketright", 0 },
  { '\\\\', "backslash", 0 }, { ';', "semicolon", 0 }, { '\\'', "apostrophe", 0 }, { '\`', "grave", 0 },
  { ',', "comma", 0 }, { '.', "period", 0 }, { '/', "slash", 0 },
  { '!', "exclam", 1 }, { '@', "at", 1 }, { '#', "numbersign", 1 }, { '$', "dollar", 1 }, { '%', "percent", 1 },
  { '^', "asciicircum", 1 }, { '&', "ampersand", 1 }, { '*', "asterisk", 1 }, { '(', "parenleft", 1 },
  { ')', "parenright", 1 }, { '_', "underscore", 1 }, { '+', "plus", 1 }, { '{', "braceleft", 1 },
  { '}', "braceright", 1 }, { '|', "bar", 1 }, { ':', "colon", 1 }, { '"', "quotedbl", 1 },
  { '<', "less", 1 }, { '>', "greater", 1 }, { '?', "question", 1 }, { '~', "asciitilde", 1 },
};

static const KeyChar *char_lookup(unsigned char ch) {
  size_t n = sizeof(KEY_CHARS) / sizeof(KEY_CHARS[0]);
  for (size_t i = 0; i < n; i++) if (KEY_CHARS[i].ch == ch) return &KEY_CHARS[i];
  return NULL;
}

static const char *named_keysym(const char *key) {
  static const struct { const char *name; const char *keysym; } NAMED[] = {
    { "enter", "Return" }, { "tab", "Tab" }, { "esc", "Escape" }, { "space", "space" },
    { "backspace", "BackSpace" }, { "delete", "Delete" }, { "insert", "Insert" },
    { "up", "Up" }, { "down", "Down" }, { "left", "Left" }, { "right", "Right" },
    { "home", "Home" }, { "end", "End" }, { "pageup", "Prior" }, { "pagedown", "Next" },
    { "f1", "F1" }, { "f2", "F2" }, { "f3", "F3" }, { "f4", "F4" }, { "f5", "F5" }, { "f6", "F6" },
    { "f7", "F7" }, { "f8", "F8" }, { "f9", "F9" }, { "f10", "F10" }, { "f11", "F11" }, { "f12", "F12" },
  };
  size_t n = sizeof(NAMED) / sizeof(NAMED[0]);
  for (size_t i = 0; i < n; i++) if (strcmp(NAMED[i].name, key) == 0) return NAMED[i].keysym;
  return NULL;
}

static const char *modifier_keysym(const char *name) {
  if (strcmp(name, "ctrl") == 0) return "Control_L";
  if (strcmp(name, "alt") == 0) return "Alt_L";
  if (strcmp(name, "shift") == 0) return "Shift_L";
  if (strcmp(name, "meta") == 0) return "Super_L";
  return NULL;
}

static int b64_val(int c) {
  if (c >= 'A' && c <= 'Z') return c - 'A';
  if (c >= 'a' && c <= 'z') return c - 'a' + 26;
  if (c >= '0' && c <= '9') return c - '0' + 52;
  if (c == '+') return 62;
  if (c == '/') return 63;
  return -1;
}

static int b64_decode(const char *in, unsigned char *out, size_t max) {
  size_t len = strlen(in), n = 0;
  if (len % 4 != 0) return -1;
  for (size_t i = 0; i < len; i += 4) {
    int a = b64_val((unsigned char)in[i]);
    int b = b64_val((unsigned char)in[i + 1]);
    int c = in[i + 2] == '=' ? -2 : b64_val((unsigned char)in[i + 2]);
    int d = in[i + 3] == '=' ? -2 : b64_val((unsigned char)in[i + 3]);
    if (a < 0 || b < 0 || c == -1 || d == -1) return -1;
    if (n + 3 > max) return -1;
    out[n++] = (unsigned char)((a << 2) | (b >> 4));
    if (c >= 0) out[n++] = (unsigned char)(((b & 15) << 4) | (c >> 2));
    if (d >= 0) { if (c < 0) return -1; out[n++] = (unsigned char)(((c & 3) << 6) | d); }
  }
  return (int)n;
}

/* Next UTF-8 code point; malformed bytes come back as their byte value. */
static unsigned long utf8_next(const unsigned char *s, int len, int *i) {
  unsigned char c = s[*i];
  if (c < 0x80) { (*i)++; return c; }
  int need = 0;
  unsigned long cp = 0;
  if ((c & 0xE0) == 0xC0) { need = 1; cp = c & 0x1F; }
  else if ((c & 0xF0) == 0xE0) { need = 2; cp = c & 0x0F; }
  else if ((c & 0xF8) == 0xF0) { need = 3; cp = c & 0x07; }
  else { (*i)++; return c; }
  if (*i + need >= len) { (*i)++; return c; }
  for (int k = 1; k <= need; k++) {
    unsigned char cc = s[*i + k];
    if ((cc & 0xC0) != 0x80) { (*i)++; return c; }
    cp = (cp << 6) | (cc & 0x3F);
  }
  *i += need + 1;
  return cp;
}

static int load_fk(Fk *fk, char *err, size_t n) {
  memset(fk, 0, sizeof(*fk));
  fk->x11 = dlopen("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!fk->x11) { snprintf(err, n, "libX11.so.6 not found"); return 0; }
  fk->xtst = dlopen("libXtst.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!fk->xtst) { snprintf(err, n, "libXtst.so.6 not found (install libxtst6)"); return 0; }
  fk->open_display = (Display *(*)(const char *))dlsym(fk->x11, "XOpenDisplay");
  fk->close_display = (int (*)(Display *))dlsym(fk->x11, "XCloseDisplay");
  fk->sync = (int (*)(Display *, int))dlsym(fk->x11, "XSync");
  fk->string_to_keysym = (unsigned long (*)(const char *))dlsym(fk->x11, "XStringToKeysym");
  fk->keysym_to_keycode = (unsigned char (*)(Display *, unsigned long))dlsym(fk->x11, "XKeysymToKeycode");
  fk->fake_key = (int (*)(Display *, unsigned int, int, unsigned long))dlsym(fk->xtst, "XTestFakeKeyEvent");
  fk->query_extension = (int (*)(Display *, int *, int *, int *, int *))dlsym(fk->xtst, "XTestQueryExtension");
  if (!fk->open_display || !fk->close_display || !fk->sync || !fk->string_to_keysym || !fk->keysym_to_keycode || !fk->fake_key || !fk->query_extension) {
    snprintf(err, n, "X11 or XTest symbols are missing from the loaded libraries");
    return 0;
  }
  return 1;
}

static Display *open_checked(Fk *fk, char *err, size_t n) {
  Display *dpy = fk->open_display(NULL);
  int a = 0, b = 0, c = 0, d = 0;
  if (!dpy) { snprintf(err, n, "cannot open X display (is DISPLAY set?)"); return NULL; }
  if (!fk->query_extension(dpy, &a, &b, &c, &d)) {
    fk->close_display(dpy);
    snprintf(err, n, "XTest extension is not available on this X server");
    return NULL;
  }
  return dpy;
}

static int keycode_for(Fk *fk, Display *dpy, const char *name, unsigned char *out) {
  unsigned long sym = fk->string_to_keysym(name);
  if (sym == 0) { fprintf(stderr, "unknown keysym %s\\n", name); return 0; }
  unsigned char code = fk->keysym_to_keycode(dpy, sym);
  if (code == 0) { fprintf(stderr, "no keycode for keysym %s\\n", name); return 0; }
  *out = code;
  return 1;
}

static void usage(void) {
  fprintf(stderr, "usage: fairy-keyboard probe|type base64-text|press [modifier...] key\\n");
}

#define MAX_TYPE 8192
#define MAX_KEYS 16

int main(int argc, char **argv) {
  if (argc < 2) { usage(); return 2; }
  const char *mode = argv[1];
  int is_type = strcmp(mode, "type") == 0;
  int is_press = strcmp(mode, "press") == 0;
  int is_probe = strcmp(mode, "probe") == 0;
  if (!is_type && !is_press && !is_probe) { usage(); return 2; }

  /* Resolve and validate everything before touching the display, so bad input
     fails the same way with or without an X server. */
  static const char *type_syms[MAX_TYPE];
  static unsigned char type_shift[MAX_TYPE];
  int type_count = 0;
  static const char *press_syms[MAX_KEYS];
  int press_count = 0;
  int press_shift = 0;

  if (is_type) {
    if (argc != 3) { usage(); return 2; }
    static unsigned char buf[16384];
    int len = b64_decode(argv[2], buf, sizeof(buf));
    if (len < 0) { fprintf(stderr, "type argument is not valid base64\\n"); return 2; }
    if (len > MAX_TYPE) { fprintf(stderr, "text is too long for the X11 helper (max %d characters)\\n", MAX_TYPE); return 1; }
    int i = 0;
    while (i < len) {
      unsigned long cp = utf8_next(buf, len, &i);
      const char *sym = NULL;
      int shift = 0;
      if (cp == '\\n') sym = "Return";
      else if (cp == '\\t') sym = "Tab";
      else if (cp >= 0x20 && cp <= 0x7E) {
        const KeyChar *kc = char_lookup((unsigned char)cp);
        if (!kc) { fprintf(stderr, "X11 helper can type printable ASCII only; character U+%04lX is unsupported\\n", cp); return 1; }
        sym = kc->keysym;
        shift = kc->shift;
      } else {
        fprintf(stderr, "X11 helper can type printable ASCII only; character U+%04lX is unsupported\\n", cp);
        return 1;
      }
      type_syms[type_count] = sym;
      type_shift[type_count] = (unsigned char)shift;
      type_count++;
    }
  } else if (is_press) {
    if (argc < 4) { usage(); return 2; }
    for (int i = 2; i < argc - 1; i++) {
      const char *ms = modifier_keysym(argv[i]);
      if (!ms) { fprintf(stderr, "unknown modifier %s\\n", argv[i]); return 2; }
      if (press_count >= MAX_KEYS - 1) { fprintf(stderr, "too many modifiers\\n"); return 2; }
      press_syms[press_count++] = ms;
    }
    const char *key = argv[argc - 1];
    const char *ks = named_keysym(key);
    if (!ks && strlen(key) == 1) {
      const KeyChar *kc = char_lookup((unsigned char)key[0]);
      if (kc) { ks = kc->keysym; press_shift = kc->shift; }
    }
    if (!ks) { fprintf(stderr, "unknown key %s\\n", key); return 2; }
    if (press_shift) {
      /* Shift must be held before the key: insert right after other modifiers. */
      press_syms[press_count++] = "Shift_L";
    }
    press_syms[press_count++] = ks;
  }

  Fk fk;
  char err[256];
  err[0] = '\\0';
  if (!load_fk(&fk, err, sizeof(err))) { fprintf(stderr, "%s\\n", err); return 1; }
  Display *dpy = open_checked(&fk, err, sizeof(err));
  if (!dpy) { fprintf(stderr, "%s\\n", err); return 1; }

  int rc = 0;
  if (is_probe) {
    printf("ok\\n");
  } else if (is_type) {
    unsigned char ctrl_code = 0;
    if (!keycode_for(&fk, dpy, "Shift_L", &ctrl_code)) rc = 1;
    for (int i = 0; i < type_count && rc == 0; i++) {
      unsigned char code = 0;
      if (!keycode_for(&fk, dpy, type_syms[i], &code)) { rc = 1; break; }
      if (type_shift[i]) { fk.fake_key(dpy, ctrl_code, 1, 0); fk.sync(dpy, 0); }
      if (!fk.fake_key(dpy, code, 1, 0)) { fprintf(stderr, "XTestFakeKeyEvent press failed\\n"); rc = 1; break; }
      fk.sync(dpy, 0);
      if (!fk.fake_key(dpy, code, 0, 0)) { fprintf(stderr, "XTestFakeKeyEvent release failed\\n"); rc = 1; break; }
      if (type_shift[i]) fk.fake_key(dpy, ctrl_code, 0, 0);
      fk.sync(dpy, 0);
    }
  } else if (is_press) {
    unsigned char codes[MAX_KEYS];
    for (int i = 0; i < press_count && rc == 0; i++) {
      if (!keycode_for(&fk, dpy, press_syms[i], &codes[i])) rc = 1;
    }
    for (int i = 0; i < press_count && rc == 0; i++) {
      if (!fk.fake_key(dpy, codes[i], 1, 0)) { fprintf(stderr, "XTestFakeKeyEvent press failed\\n"); rc = 1; break; }
      fk.sync(dpy, 0);
      usleep(15000);
    }
    for (int i = press_count - 1; i >= 0 && rc == 0; i--) {
      if (!fk.fake_key(dpy, codes[i], 0, 0)) { fprintf(stderr, "XTestFakeKeyEvent release failed\\n"); rc = 1; break; }
      fk.sync(dpy, 0);
      usleep(8000);
    }
  }
  if (rc == 0) { fk.sync(dpy, 0); printf("ok\\n"); }
  fk.close_display(dpy);
  return rc;
}
`;

export type LinuxKeyboardAction =
  | { type: 'probe' }
  | { type: 'type'; text: string }
  | { type: 'press'; combo: OsKeyCombo };

/** argv for the compiled X11 keyboard helper. Typed text travels as UTF-8 base64. */
export function buildLinuxKeyboardArgs(action: LinuxKeyboardAction): string[] {
  if (action.type === 'probe') return ['probe'];
  if (action.type === 'type') return ['type', b64(action.text)];
  return ['press', ...action.combo.modifiers, action.combo.key];
}

/** Compiler invocation used once per cache directory. */
export function linuxCompileArgs(sourcePath: string, outputPath: string): string[] {
  return ['-O2', '-o', outputPath, sourcePath, '-ldl'];
}

async function ensureLinuxBinary(
  cacheDir: string,
  run: PointerProcessRunner,
  name: string,
  sourceText: string,
  what: string,
): Promise<{ path: string | null; error: string | null }> {
  try {
    await fsp.mkdir(cacheDir, { recursive: true, mode: 0o700 });
    const binary = path.join(cacheDir, name);
    try {
      await fsp.access(binary, constants.X_OK);
      return { path: binary, error: null };
    } catch {
      // not built yet
    }
    const source = path.join(cacheDir, `${name}.c`);
    const tmp = path.join(cacheDir, `${name}.${process.pid}.tmp`);
    await fsp.writeFile(source, sourceText, { encoding: 'utf8', mode: 0o600 });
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
    return { path: null, error: `could not build the X11 ${what} helper: ${lastError}` };
  } catch (err) {
    return { path: null, error: `could not prepare the X11 ${what} helper: ${shortError(err instanceof Error ? err.message : String(err))}` };
  }
}

class LinuxKeyboardInjector extends CachingProbe implements KeyboardInjector {
  readonly backend = LINUX_KEYBOARD_BACKEND;
  private binary: Promise<{ path: string | null; error: string | null }> | null = null;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv, private readonly cacheDir: string) {
    super();
  }

  private getBinary(): Promise<{ path: string | null; error: string | null }> {
    if (this.binary === null) {
      const pending = ensureLinuxBinary(this.cacheDir, this.run, LINUX_KEYBOARD_BINARY, LINUX_KEYBOARD_SOURCE, 'keyboard');
      this.binary = pending;
      void pending.then(res => {
        if (res.path === null && this.binary === pending) this.binary = null; // retry after installing a compiler
      });
    }
    return this.binary;
  }

  protected async doProbe(): Promise<OsAvailability> {
    const reason = linuxKeyboardUnavailableReason(this.env);
    if (reason !== null) return failAvail(this.backend, reason);
    const built = await this.getBinary();
    if (built.path === null) return failAvail(this.backend, built.error ?? 'X11 keyboard helper unavailable');
    const r = await this.run(built.path, buildLinuxKeyboardArgs({ type: 'probe' }), { timeoutMs: 8_000, env: this.env });
    if (r.timedOut) return failAvail(this.backend, 'X11 keyboard helper probe timed out');
    if (r.code !== 0) return failAvail(this.backend, shortError(r.stderr || r.stdout, `X11 keyboard helper exited ${r.code}`));
    return okAvail(this.backend, 'compiled helper reached an X server with XTest');
  }

  private async exec(action: LinuxKeyboardAction): Promise<OsActionResult> {
    const reason = linuxKeyboardUnavailableReason(this.env);
    if (reason !== null) return failResult(this.backend, reason);
    const built = await this.getBinary();
    if (built.path === null) return failResult(this.backend, built.error ?? 'X11 keyboard helper unavailable');
    const r = await this.run(built.path, buildLinuxKeyboardArgs(action), { timeoutMs: 15_000, env: this.env });
    if (r.timedOut) {
      this.resetProbe();
      return failResult(this.backend, 'X11 keyboard helper timed out');
    }
    if (r.code !== 0) {
      this.resetProbe();
      return failResult(this.backend, r.stderr || r.stdout || `X11 keyboard helper exited ${r.code}`);
    }
    if (!r.stdout.includes('ok')) {
      this.resetProbe();
      return failResult(this.backend, r.stdout || 'X11 keyboard helper gave no confirmation');
    }
    return { ok: true, backend: this.backend, error: null };
  }

  type(text: string): Promise<OsActionResult> {
    return this.exec({ type: 'type', text });
  }

  press(combo: OsKeyCombo): Promise<OsActionResult> {
    return this.exec({ type: 'press', combo });
  }
}

class UnsupportedKeyboardInjector extends CachingProbe implements KeyboardInjector {
  readonly backend: string;

  constructor(platform: string) {
    super();
    this.backend = `unsupported-${platform}`;
  }

  protected async doProbe(): Promise<OsAvailability> {
    return failAvail(this.backend, `desktop keyboard injection is not implemented for platform "${this.backend.replace('unsupported-', '')}"`);
  }

  async type(text: string): Promise<OsActionResult> {
    void text;
    return failResult(this.backend, `desktop keyboard injection is not implemented for platform "${this.backend.replace('unsupported-', '')}"`);
  }

  async press(combo: OsKeyCombo): Promise<OsActionResult> {
    void combo;
    return failResult(this.backend, `desktop keyboard injection is not implemented for platform "${this.backend.replace('unsupported-', '')}"`);
  }
}

export function createKeyboardInjector(env: OsBackendEnv): KeyboardInjector {
  switch (env.platform) {
    case 'win32': return new Win32KeyboardInjector(env.run, env.env);
    case 'darwin': return new DarwinKeyboardInjector(env.run, env.env);
    case 'linux': return new LinuxKeyboardInjector(env.run, env.env, env.cacheDir);
    default: return new UnsupportedKeyboardInjector(env.platform);
  }
}

// ── Windows window control (win32-user32-window) ────────────────────────────

export const WIN32_WINDOW_BACKEND = 'win32-user32-window';

const WIN32_SHOW: Record<WindowControlAction, number> = {
  focus: 9, // SW_RESTORE if iconic, then SetForegroundWindow
  minimize: 6, // SW_MINIMIZE
  maximize: 3, // SW_MAXIMIZE
  restore: 9, // SW_RESTORE
};

export const WIN32_WINDOW_CSHARP = [
  'using System;',
  'using System.Text;',
  'using System.Diagnostics;',
  'using System.Runtime.InteropServices;',
  'public static class FairyWindow {',
  '  public delegate bool EnumProc(IntPtr hWnd, IntPtr lParam);',
  '  [DllImport("user32.dll")] static extern bool EnumWindows(EnumProc cb, IntPtr lParam);',
  '  [DllImport("user32.dll")] static extern bool IsWindowVisible(IntPtr hWnd);',
  '  [DllImport("user32.dll", CharSet = CharSet.Unicode)] static extern int GetWindowText(IntPtr hWnd, StringBuilder sb, int max);',
  '  [DllImport("user32.dll")] static extern int GetWindowTextLength(IntPtr hWnd);',
  '  [DllImport("user32.dll")] static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint pid);',
  '  [DllImport("user32.dll")] static extern bool ShowWindow(IntPtr hWnd, int cmd);',
  '  [DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);',
  '  [DllImport("user32.dll")] static extern bool IsIconic(IntPtr hWnd);',
  '  static string ProcName(uint pid) {',
  '    try { return Process.GetProcessById((int)pid).ProcessName; } catch { return ""; }',
  '  }',
  '  public static string Run(string action, string titleB64, string procB64) {',
  '    string titleFilter = Encoding.UTF8.GetString(Convert.FromBase64String(titleB64));',
  '    string procFilter = Encoding.UTF8.GetString(Convert.FromBase64String(procB64));',
  '    if (procFilter.EndsWith(".exe", StringComparison.OrdinalIgnoreCase)) procFilter = procFilter.Substring(0, procFilter.Length - 4);',
  '    IntPtr found = IntPtr.Zero;',
  '    string foundTitle = null;',
  '    string foundProc = null;',
  '    EnumWindows(delegate(IntPtr hWnd, IntPtr lParam) {',
  '      if (!IsWindowVisible(hWnd)) return true;',
  '      int len = GetWindowTextLength(hWnd);',
  '      if (len <= 0) return true;',
  '      StringBuilder sb = new StringBuilder(len + 1);',
  '      GetWindowText(hWnd, sb, sb.Capacity);',
  '      string title = sb.ToString();',
  '      uint pid = 0;',
  '      GetWindowThreadProcessId(hWnd, out pid);',
  '      string proc = ProcName(pid);',
  '      if (titleFilter.Length > 0 && title.IndexOf(titleFilter, StringComparison.OrdinalIgnoreCase) < 0) return true;',
  '      if (procFilter.Length > 0 && proc.IndexOf(procFilter, StringComparison.OrdinalIgnoreCase) < 0) return true;',
  '      found = hWnd; foundTitle = title; foundProc = proc;',
  '      return false;',
  '    }, IntPtr.Zero);',
  '    if (found == IntPtr.Zero) return "nomatch";',
  '    // ShowWindow returns the PREVIOUS visibility, so only SetForegroundWindow is a success signal.',
  '    bool ok = true;',
  '    if (action == "focus") {',
  '      if (IsIconic(found)) ShowWindow(found, 9);',
  '      ok = SetForegroundWindow(found);',
  '    } else if (action == "minimize") {',
  '      ShowWindow(found, 6);',
  '    } else if (action == "maximize") {',
  '      ShowWindow(found, 3);',
  '    } else if (action == "restore") {',
  '      ShowWindow(found, 9);',
  '    } else {',
  '      return "error|unknown action " + action;',
  '    }',
  '    if (!ok) return "error|SetForegroundWindow was refused (the target may be elevated or the foreground lock is active)";',
  '    return "ok|" + foundTitle.Replace("|", "/") + "|" + foundProc.Replace("|", "/");',
  '  }',
  '}',
].join('\n');

export type WindowHelperAction =
  | { type: 'probe' }
  | { type: 'control'; request: WindowControlRequest };

/** Build the PowerShell script for one window action. Filters are UTF-8 base64, never raw. */
export function buildWin32WindowScript(action: WindowHelperAction): string {
  if (action.type === 'probe') return WIN32_PROBE;
  const req = action.request;
  const actionArg = WIN32_ACTION_ARG[req.action];
  if (actionArg === undefined) throw new Error(`unknown window action '${String(req.action)}'`);
  const title = b64(req.titleContains ?? '');
  const proc = b64(req.process ?? '');
  return [
    "$ErrorActionPreference = 'Stop'",
    'try {',
    "Add-Type -TypeDefinition @'",
    WIN32_WINDOW_CSHARP,
    "'@",
    `$r = [FairyWindow]::Run('${actionArg}', '${title}', '${proc}')`,
    "if ($r -eq 'nomatch') { [Console]::Error.Write('no window matched the given title/process filter'); exit 1 }",
    "if ($r.StartsWith('error|')) { [Console]::Error.Write($r.Substring(6)); exit 1 }",
    '[Console]::Out.Write($r)',
    "} catch { [Console]::Error.Write($_.Exception.Message); exit 1 }",
  ].join('\n');
}

const WIN32_ACTION_ARG: Record<WindowControlAction, string> = {
  focus: 'focus',
  minimize: 'minimize',
  maximize: 'maximize',
  restore: 'restore',
};

/** Parse `ok|<title>|<process>` from the Windows window helper. */
export function parseWindowHelperLine(stdout: string): { title: string; proc: string } | null {
  const line = stdout.trim().split(/\r?\n/)[0] ?? '';
  const parts = line.split('|');
  if (parts.length < 3 || parts[0] !== 'ok') return null;
  return { title: parts[1] ?? '', proc: parts.slice(2).join('|') };
}

class Win32WindowController extends CachingProbe implements WindowController {
  readonly backend = WIN32_WINDOW_BACKEND;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv) {
    super();
  }

  protected async doProbe(): Promise<OsAvailability> {
    const r = await this.run('powershell.exe', win32PowerShellArgs(buildWin32WindowScript({ type: 'probe' })), {
      timeoutMs: 8_000,
      env: this.env,
    });
    if (r.timedOut) return failAvail(this.backend, 'Windows PowerShell probe timed out');
    if (r.code !== 0) {
      return failAvail(this.backend, `Windows PowerShell is unavailable: ${shortError(r.stderr || r.stdout, `exit ${r.code}`)}`);
    }
    return okAvail(this.backend, r.stdout.trim() || null);
  }

  async control(req: WindowControlRequest): Promise<WindowControlOutcome> {
    const action = req.action;
    const filterError = validateWindowRequest(req);
    if (filterError !== null) return failWindow(this.backend, action, filterError);
    const r = await this.run('powershell.exe', win32PowerShellArgs(buildWin32WindowScript({ type: 'control', request: req })), {
      timeoutMs: 15_000,
      env: this.env,
    });
    if (r.timedOut) {
      this.resetProbe();
      return failWindow(this.backend, action, 'Windows window helper timed out');
    }
    const out = r.stdout.trim();
    if (r.code !== 0) {
      this.resetProbe();
      return failWindow(this.backend, action, r.stderr || out || `Windows window helper exited ${r.code}`);
    }
    const parsed = parseWindowHelperLine(out);
    if (parsed === null) {
      this.resetProbe();
      return failWindow(this.backend, action, out || 'Windows window helper gave no confirmation');
    }
    return { ok: true, backend: this.backend, action, matchedTitle: parsed.title, matchedProcess: parsed.proc, error: null };
  }
}

function validateWindowRequest(req: WindowControlRequest): string | null {
  if (!(req.action in WIN32_SHOW)) return `unknown window action '${String(req.action)}'`;
  const hasTitle = (req.titleContains ?? '').trim() !== '';
  const hasProc = (req.process ?? '').trim() !== '';
  if (!hasTitle && !hasProc) return 'window control needs at least one filter: titleContains or process';
  return null;
}

// ── macOS window control (darwin-system-events-window) ──────────────────────

export const DARWIN_WINDOW_BACKEND = 'darwin-system-events-window';

const DARWIN_WINDOW_PROBE_SCRIPT = [
  'function run() {',
  '  try {',
  '    var se = Application("System Events");',
  '    var front = se.processes.whose({ frontmost: true })();',
  '    if (!front || front.length === 0) return "nofront";',
  '    return "ok:" + front[0].name();',
  '  } catch (e) {',
  '    return "error: " + e.message;',
  '  }',
  '}',
].join('\n');

const DARWIN_WINDOW_SCRIPT = [
  'function run(argv) {',
  '  var action = argv[0];',
  '  var titleFilter = (argv[1] || "").toLowerCase();',
  '  var procFilter = (argv[2] || "").toLowerCase();',
  '  if (procFilter.length > 4 && procFilter.slice(-4) === ".exe") procFilter = procFilter.slice(0, -4);',
  '  var se;',
  '  try {',
  '    se = Application("System Events");',
  '  } catch (e) {',
  '    throw new Error("System Events is unavailable: " + e.message);',
  '  }',
  '  var procs = se.processes.whose({ backgroundOnly: false })();',
  '  var found = null;',
  '  for (var i = 0; i < procs.length && !found; i++) {',
  '    var p = procs[i];',
  '    var pname = "";',
  '    try { pname = String(p.name()); } catch (e) { continue; }',
  '    if (procFilter.length > 0 && pname.toLowerCase().indexOf(procFilter) < 0) continue;',
  '    var wins = [];',
  '    try { wins = p.windows(); } catch (e) { continue; }',
  '    for (var w = 0; w < wins.length; w++) {',
  '      var win = wins[w];',
  '      var wname = "";',
  '      try { wname = String(win.name()); } catch (e) { continue; }',
  '      if (titleFilter.length > 0 && wname.toLowerCase().indexOf(titleFilter) < 0) continue;',
  '      found = { p: p, pname: pname, win: win, wname: wname };',
  '      break;',
  '    }',
  '  }',
  '  if (!found) return "nomatch";',
  '  var out = "ok|" + found.wname.replace(/\\|/g, "/") + "|" + found.pname.replace(/\\|/g, "/");',
  '  if (action === "focus") {',
  '    found.p.frontmost = true;',
  '    found.win.actions["AXRaise"].perform();',
  '  } else if (action === "minimize") {',
  '    found.win.attributes["AXMinimized"].value = true;',
  '  } else if (action === "restore") {',
  '    found.win.attributes["AXMinimized"].value = false;',
  '    found.p.frontmost = true;',
  '    found.win.actions["AXRaise"].perform();',
  '  } else if (action === "maximize") {',
  '    try {',
  '      found.win.actions["AXZoomWindow"].perform();',
  '    } catch (e) {',
  '      return "error|" + found.pname + " refused AXZoomWindow: " + e.message;',
  '    }',
  '  } else {',
  '    return "error|unknown action " + action;',
  '  }',
  '  return out;',
  '}',
].join('\n');

/** osascript argv for window control: script via -e, filters as plain arguments. */
export function buildDarwinWindowArgs(action: WindowHelperAction): string[] {
  if (action.type === 'probe') return ['-l', 'JavaScript', '-e', DARWIN_WINDOW_PROBE_SCRIPT];
  const req = action.request;
  return ['-l', 'JavaScript', '-e', DARWIN_WINDOW_SCRIPT, req.action, req.titleContains ?? '', req.process ?? ''];
}

function isDarwinPermissionMessage(text: string): boolean {
  return /not authori[sz]ed|assistive access|accessibility|1743|1002/i.test(text);
}

class DarwinWindowController extends CachingProbe implements WindowController {
  readonly backend = DARWIN_WINDOW_BACKEND;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv) {
    super();
  }

  protected async doProbe(): Promise<OsAvailability> {
    const r = await this.run('osascript', buildDarwinWindowArgs({ type: 'probe' }), { timeoutMs: 10_000, env: this.env });
    if (r.timedOut) return failAvail(this.backend, 'osascript probe timed out');
    const out = r.stdout.trim();
    const combined = `${r.stderr} ${out}`;
    if (r.code !== 0) {
      if (isDarwinPermissionMessage(combined)) return failAvail(this.backend, ACCESSIBILITY_REASON);
      return failAvail(this.backend, `osascript is unavailable: ${shortError(r.stderr || out, `exit ${r.code}`)}`);
    }
    if (out.startsWith('ok')) return okAvail(this.backend, `System Events frontmost: ${out.slice(3) || 'unknown'}`);
    if (out === 'nofront') return okAvail(this.backend, 'System Events answered (no frontmost process)');
    if (isDarwinPermissionMessage(combined)) return failAvail(this.backend, ACCESSIBILITY_REASON);
    return failAvail(this.backend, `System Events check failed: ${shortError(out || r.stderr, 'no answer')}`);
  }

  async control(req: WindowControlRequest): Promise<WindowControlOutcome> {
    const filterError = validateWindowRequest(req);
    if (filterError !== null) return failWindow(this.backend, req.action, filterError);
    const r = await this.run('osascript', buildDarwinWindowArgs({ type: 'control', request: req }), { timeoutMs: 15_000, env: this.env });
    if (r.timedOut) return failWindow(this.backend, req.action, 'macOS window helper timed out');
    const out = r.stdout.trim();
    if (r.code !== 0) {
      this.resetProbe();
      const combined = `${r.stderr} ${out}`;
      if (isDarwinPermissionMessage(combined)) return failWindow(this.backend, req.action, ACCESSIBILITY_REASON);
      return failWindow(this.backend, req.action, r.stderr || out || `macOS window helper exited ${r.code}`);
    }
    if (out === 'nomatch') {
      return failWindow(this.backend, req.action, describeNoMatch(req));
    }
    if (out.startsWith('error|')) {
      this.resetProbe();
      return failWindow(this.backend, req.action, out.slice(6));
    }
    const parsed = parseWindowHelperLine(out);
    if (parsed === null) {
      this.resetProbe();
      return failWindow(this.backend, req.action, out || 'macOS window helper gave no confirmation');
    }
    return { ok: true, backend: this.backend, action: req.action, matchedTitle: parsed.title, matchedProcess: parsed.proc, error: null };
  }
}

/** Model-facing error when no window matches the filters. */
export function describeNoMatch(req: Pick<WindowControlRequest, 'titleContains' | 'process'>): string {
  const parts: string[] = [];
  if ((req.titleContains ?? '').trim() !== '') parts.push(`title contains "${(req.titleContains ?? '').trim()}"`);
  if ((req.process ?? '').trim() !== '') parts.push(`process contains "${(req.process ?? '').trim()}"`);
  return `no window matched ${parts.join(' and ')}`;
}

// ── Linux window control (linux-x11-window) ─────────────────────────────────

export const LINUX_WINDOW_BACKEND = 'linux-x11-window';
const LINUX_WINDOW_BINARY = 'fairy-window-v1';

/** Non-null when this session cannot honestly control windows via X11. */
export function linuxWindowUnavailableReason(env: NodeJS.ProcessEnv): string | null {
  const session = (env['XDG_SESSION_TYPE'] ?? '').toLowerCase();
  const wayland = (env['WAYLAND_DISPLAY'] ?? '') !== '';
  if (session === 'wayland' || wayland) {
    return 'Wayland session: window control is blocked by the compositor (X11 is required; no Wayland window protocol is implemented)';
  }
  if ((env['DISPLAY'] ?? '') === '') {
    return 'no X11 DISPLAY is set — window control needs an X11 session';
  }
  return null;
}

/**
 * X11 window helper: dlopen libX11.so.6 only. Walks the root's children,
 * keeps viewable top-level windows, matches title/process case-insensitively
 * and focuses/minimizes/restores them. Maximize is refused honestly: X11
 * needs EWMH window-manager messages, which this helper does not send.
 */
export const LINUX_WINDOW_SOURCE = `/* Fairy desktop window helper (X11). Built on demand by the app. */
#define _DEFAULT_SOURCE
#include <dlfcn.h>
#include <ctype.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <strings.h>

typedef struct _XDisplay Display;
typedef unsigned long Window;
typedef unsigned long Atom;

typedef struct {
  int x, y;
  int width, height, border_width;
  int depth;
  void *visual;
  Window root;
  int c_class;
  int bit_gravity, win_gravity;
  int backing_store;
  unsigned long backing_planes, backing_pixel;
  int save_under;
  int colormap;
  int map_installed;
  int map_state;
  long all_event_masks;
  long your_event_mask;
  long do_not_propagate_mask;
  int override_redirect;
  void *screen;
} XWindowAttributes;

typedef struct {
  void *x11;
  Display *(*open_display)(const char *);
  int (*close_display)(Display *);
  int (*sync)(Display *, int);
  Window (*default_root_window)(Display *);
  int (*query_tree)(Display *, Window, Window *, Window *, Window **, unsigned int *);
  int (*get_window_attributes)(Display *, Window, XWindowAttributes *);
  int (*fetch_name)(Display *, Window, char **);
  Atom (*intern_atom)(Display *, const char *, int);
  int (*get_window_property)(Display *, Window, Atom, long, long, int, Atom *, int *, unsigned long *, unsigned long *, unsigned char **);
  int (*raise_window)(Display *, Window);
  int (*set_input_focus)(Display *, Window, int, unsigned long);
  int (*iconify_window)(Display *, Window, int);
  int (*map_raised)(Display *, Window);
  int (*free)(void *);
  int (*default_screen)(Display *);
} Fw;

static int load_fw(Fw *fw, char *err, size_t n) {
  memset(fw, 0, sizeof(*fw));
  fw->x11 = dlopen("libX11.so.6", RTLD_NOW | RTLD_GLOBAL);
  if (!fw->x11) { snprintf(err, n, "libX11.so.6 not found"); return 0; }
  fw->open_display = (Display *(*)(const char *))dlsym(fw->x11, "XOpenDisplay");
  fw->close_display = (int (*)(Display *))dlsym(fw->x11, "XCloseDisplay");
  fw->sync = (int (*)(Display *, int))dlsym(fw->x11, "XSync");
  fw->default_root_window = (Window (*)(Display *))dlsym(fw->x11, "XDefaultRootWindow");
  fw->query_tree = (int (*)(Display *, Window, Window *, Window *, Window **, unsigned int *))dlsym(fw->x11, "XQueryTree");
  fw->get_window_attributes = (int (*)(Display *, Window, XWindowAttributes *))dlsym(fw->x11, "XGetWindowAttributes");
  fw->fetch_name = (int (*)(Display *, Window, char **))dlsym(fw->x11, "XFetchName");
  fw->intern_atom = (Atom (*)(Display *, const char *, int))dlsym(fw->x11, "XInternAtom");
  fw->get_window_property = (int (*)(Display *, Window, Atom, long, long, int, Atom *, int *, unsigned long *, unsigned long *, unsigned char **))dlsym(fw->x11, "XGetWindowProperty");
  fw->raise_window = (int (*)(Display *, Window))dlsym(fw->x11, "XRaiseWindow");
  fw->set_input_focus = (int (*)(Display *, Window, int, unsigned long))dlsym(fw->x11, "XSetInputFocus");
  fw->iconify_window = (int (*)(Display *, Window, int))dlsym(fw->x11, "XIconifyWindow");
  fw->map_raised = (int (*)(Display *, Window))dlsym(fw->x11, "XMapRaised");
  fw->free = (int (*)(void *))dlsym(fw->x11, "XFree");
  fw->default_screen = (int (*)(Display *))dlsym(fw->x11, "XDefaultScreen");
  if (!fw->open_display || !fw->close_display || !fw->sync || !fw->default_root_window || !fw->query_tree ||
      !fw->get_window_attributes || !fw->fetch_name || !fw->intern_atom || !fw->get_window_property ||
      !fw->raise_window || !fw->set_input_focus || !fw->iconify_window || !fw->map_raised || !fw->free || !fw->default_screen) {
    snprintf(err, n, "X11 symbols are missing from libX11.so.6");
    return 0;
  }
  return 1;
}

static int contains_ci(const char *hay, const char *needle) {
  size_t n = strlen(needle);
  if (n == 0) return 1;
  size_t h = strlen(hay);
  if (n > h) return 0;
  for (size_t i = 0; i + n <= h; i++) {
    if (strncasecmp(hay + i, needle, n) == 0) return 1;
  }
  return 0;
}

/* Process name from /proc/<pid>/comm via _NET_WM_PID; empty when unknown. */
static void proc_name(Fw *fw, Display *dpy, Window w, Atom pid_atom, char *out, size_t n) {
  out[0] = '\\0';
  Atom actual = 0; int format = 0; unsigned long items = 0, after = 0;
  unsigned char *data = NULL;
  if (fw->get_window_property(dpy, w, pid_atom, 0, 1, 0, &actual, &format, &items, &after, &data) != 0) return;
  if (data == NULL) return;
  if (actual == 0 || format != 32 || items < 1) { fw->free(data); return; }
  unsigned long pid = 0;
  memcpy(&pid, data, sizeof(unsigned long));
  fw->free(data);
  if (pid == 0) return;
  char pathbuf[64];
  snprintf(pathbuf, sizeof(pathbuf), "/proc/%lu/comm", pid);
  FILE *f = fopen(pathbuf, "r");
  if (!f) return;
  if (fgets(out, (int)n, f)) {
    size_t len = strlen(out);
    while (len > 0 && (out[len - 1] == '\\n' || out[len - 1] == '\\r')) out[--len] = '\\0';
  }
  fclose(f);
}

static void strip_pipe(char *s) {
  for (; *s; s++) if (*s == '|') *s = '/';
}

int main(int argc, char **argv) {
  if (argc < 2) { fprintf(stderr, "usage: fairy-window probe|control action [title] [process]\\n"); return 2; }
  int is_control = strcmp(argv[1], "control") == 0;
  int is_probe = strcmp(argv[1], "probe") == 0;
  if (!is_control && !is_probe) { fprintf(stderr, "usage: fairy-window probe|control action [title] [process]\\n"); return 2; }
  const char *action = "";
  const char *title_filter = "";
  const char *proc_filter = "";
  if (is_control) {
    if (argc != 4 && argc != 5) { fprintf(stderr, "usage: fairy-window control action title process\\n"); return 2; }
    action = argv[2];
    if (strcmp(action, "focus") != 0 && strcmp(action, "minimize") != 0 && strcmp(action, "maximize") != 0 && strcmp(action, "restore") != 0) {
      fprintf(stderr, "unknown window action %s\\n", action); return 2;
    }
    if (strcmp(action, "maximize") == 0) {
      fprintf(stderr, "maximize is not supported by the X11 helper (no window manager protocol)\\n");
      return 1;
    }
    title_filter = argv[3];
    proc_filter = argc == 5 ? argv[4] : "";
    if (title_filter[0] == '\\0' && proc_filter[0] == '\\0') {
      fprintf(stderr, "window control needs at least one filter: title or process\\n"); return 2;
    }
  }

  Fw fw;
  char err[256];
  err[0] = '\\0';
  if (!load_fw(&fw, err, sizeof(err))) { fprintf(stderr, "%s\\n", err); return 1; }
  Display *dpy = fw.open_display(NULL);
  if (!dpy) { fprintf(stderr, "cannot open X display (is DISPLAY set?)\\n"); return 1; }
  Window root = fw.default_root_window(dpy);
  int rc = 0;

  if (is_probe) {
    printf("ok\\n");
  } else {
    Window root_ret = 0, parent_ret = 0;
    Window *children = NULL;
    unsigned int n_children = 0;
    if (!fw.query_tree(dpy, root, &root_ret, &parent_ret, &children, &n_children)) {
      fprintf(stderr, "XQueryTree failed\\n"); rc = 1;
    } else {
      Atom pid_atom = fw.intern_atom(dpy, "_NET_WM_PID", 0);
      Window found = 0;
      char found_title[512];
      char found_proc[256];
      found_title[0] = '\\0'; found_proc[0] = '\\0';
      for (unsigned int i = 0; i < n_children && found == 0; i++) {
        Window w = children[i];
        XWindowAttributes attrs;
        if (!fw.get_window_attributes(dpy, w, &attrs)) continue;
        if (attrs.map_state != 2 /* IsViewable */) continue;
        if (attrs.c_class == 2 /* InputOnly */) continue;
        char *name = NULL;
        if (!fw.fetch_name(dpy, w, &name) || name == NULL) continue;
        char proc[256];
        proc_name(&fw, dpy, w, pid_atom, proc, sizeof(proc));
        int match = contains_ci(name, title_filter) && contains_ci(proc, proc_filter);
        if (match) {
          found = w;
          snprintf(found_title, sizeof(found_title), "%s", name);
          snprintf(found_proc, sizeof(found_proc), "%s", proc);
        }
        fw.free(name);
      }
      if (children) fw.free(children);
      if (found == 0) {
        fprintf(stderr, "no window matched the given title/process filter\\n");
        rc = 1;
      } else {
        int ok = 1;
        if (strcmp(action, "focus") == 0) {
          fw.raise_window(dpy, found);
          fw.set_input_focus(dpy, 1 /* RevertToPointerRoot */, found, 0 /* CurrentTime */);
        } else if (strcmp(action, "minimize") == 0) {
          if (!fw.iconify_window(dpy, found, fw.default_screen(dpy))) { fprintf(stderr, "XIconifyWindow failed\\n"); ok = 0; }
        } else if (strcmp(action, "restore") == 0) {
          fw.map_raised(dpy, found);
          fw.raise_window(dpy, found);
        }
        if (ok) {
          fw.sync(dpy, 0);
          strip_pipe(found_title);
          strip_pipe(found_proc);
          printf("ok|%s|%s\\n", found_title, found_proc);
        } else {
          rc = 1;
        }
      }
    }
  }
  fw.close_display(dpy);
  return rc;
}
`;

export type LinuxWindowAction =
  | { type: 'probe' }
  | { type: 'control'; request: WindowControlRequest };

/** argv for the compiled X11 window helper. */
export function buildLinuxWindowArgs(action: LinuxWindowAction): string[] {
  if (action.type === 'probe') return ['probe'];
  const req = action.request;
  return ['control', req.action, (req.titleContains ?? '').trim(), (req.process ?? '').trim()];
}

class LinuxWindowController extends CachingProbe implements WindowController {
  readonly backend = LINUX_WINDOW_BACKEND;
  private binary: Promise<{ path: string | null; error: string | null }> | null = null;

  constructor(private readonly run: PointerProcessRunner, private readonly env: NodeJS.ProcessEnv, private readonly cacheDir: string) {
    super();
  }

  private getBinary(): Promise<{ path: string | null; error: string | null }> {
    if (this.binary === null) {
      const pending = ensureLinuxBinary(this.cacheDir, this.run, LINUX_WINDOW_BINARY, LINUX_WINDOW_SOURCE, 'window');
      this.binary = pending;
      void pending.then(res => {
        if (res.path === null && this.binary === pending) this.binary = null;
      });
    }
    return this.binary;
  }

  protected async doProbe(): Promise<OsAvailability> {
    const reason = linuxWindowUnavailableReason(this.env);
    if (reason !== null) return failAvail(this.backend, reason);
    const built = await this.getBinary();
    if (built.path === null) return failAvail(this.backend, built.error ?? 'X11 window helper unavailable');
    const r = await this.run(built.path, buildLinuxWindowArgs({ type: 'probe' }), { timeoutMs: 8_000, env: this.env });
    if (r.timedOut) return failAvail(this.backend, 'X11 window helper probe timed out');
    if (r.code !== 0) return failAvail(this.backend, shortError(r.stderr || r.stdout, `X11 window helper exited ${r.code}`));
    return okAvail(this.backend, 'compiled helper reached an X server');
  }

  async control(req: WindowControlRequest): Promise<WindowControlOutcome> {
    const filterError = validateWindowRequest(req);
    if (filterError !== null) return failWindow(this.backend, req.action, filterError);
    const reason = linuxWindowUnavailableReason(this.env);
    if (reason !== null) return failWindow(this.backend, req.action, reason);
    const built = await this.getBinary();
    if (built.path === null) return failWindow(this.backend, req.action, built.error ?? 'X11 window helper unavailable');
    const r = await this.run(built.path, buildLinuxWindowArgs({ type: 'control', request: req }), { timeoutMs: 10_000, env: this.env });
    if (r.timedOut) {
      this.resetProbe();
      return failWindow(this.backend, req.action, 'X11 window helper timed out');
    }
    const out = r.stdout.trim();
    if (r.code !== 0) {
      this.resetProbe();
      const err = shortError(r.stderr || out, `X11 window helper exited ${r.code}`);
      // Surface the helper's own no-match sentence with the full filter detail.
      if (/no window matched/i.test(err)) return failWindow(this.backend, req.action, describeNoMatch(req));
      return failWindow(this.backend, req.action, err);
    }
    const parsed = parseWindowHelperLine(out);
    if (parsed === null) {
      this.resetProbe();
      return failWindow(this.backend, req.action, out || 'X11 window helper gave no confirmation');
    }
    return { ok: true, backend: this.backend, action: req.action, matchedTitle: parsed.title, matchedProcess: parsed.proc, error: null };
  }
}

class UnsupportedWindowController extends CachingProbe implements WindowController {
  readonly backend: string;

  constructor(platform: string) {
    super();
    this.backend = `unsupported-${platform}`;
  }

  protected async doProbe(): Promise<OsAvailability> {
    return failAvail(this.backend, `window control is not implemented for platform "${this.backend.replace('unsupported-', '')}"`);
  }

  async control(req: WindowControlRequest): Promise<WindowControlOutcome> {
    return failWindow(
      this.backend,
      req.action,
      `window control is not implemented for platform "${this.backend.replace('unsupported-', '')}"`,
    );
  }
}

export function createWindowController(env: OsBackendEnv): WindowController {
  switch (env.platform) {
    case 'win32': return new Win32WindowController(env.run, env.env);
    case 'darwin': return new DarwinWindowController(env.run, env.env);
    case 'linux': return new LinuxWindowController(env.run, env.env, env.cacheDir);
    default: return new UnsupportedWindowController(env.platform);
  }
}

// Re-exported so callers can format combos for errors/logs without another import.
export { formatKeyCombo };
