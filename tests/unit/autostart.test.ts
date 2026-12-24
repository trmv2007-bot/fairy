// v1.7 launch-at-login: pure helpers (Exec quoting, XDG path, .desktop entry)
// and read/apply against a real temp dir for the XDG entry, plus injected
// win32/darwin login-item fakes. No Electron, no OS registry, no network.
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  applyAutostart,
  buildLinuxAutostartEntry,
  linuxAutostartPath,
  quoteDesktopExecArg,
  readAutostart,
  type AutostartDeps,
  type AutostartOutcome,
} from '../../src/desktop/autostart.js';

let root: string;
let homeDir: string;
let xdgDir: string;

beforeEach(() => {
  root = mkdtempSync(path.join(tmpdir(), 'fairy-autostart-'));
  homeDir = path.join(root, 'home');
  xdgDir = path.join(root, 'xdg');
  mkdirSync(homeDir, { recursive: true });
  mkdirSync(xdgDir, { recursive: true });
});

afterEach(() => {
  // Restore permissions on anything a test may have locked down so cleanup works.
  for (const dir of [
    path.join(xdgDir, 'autostart'),
    path.join(xdgDir, 'autostart', 'fairy.desktop'),
    path.join(homeDir, '.config', 'autostart'),
    path.join(homeDir, '.config'),
    xdgDir,
  ]) {
    try { chmodSync(dir, 0o755); } catch { /* absent or not a dir */ }
  }
  rmSync(root, { recursive: true, force: true });
});

/** AutostartDeps for the linux XDG-entry branch, with spies for the login-item hooks. */
function linuxDeps(overrides: Partial<AutostartDeps> = {}): AutostartDeps {
  return {
    platform: 'linux',
    env: { XDG_CONFIG_HOME: xdgDir } as NodeJS.ProcessEnv,
    homedir: () => homeDir,
    execPath: '/opt/Fairy/fairy',
    appPath: '/home/u/src/fairy',
    isPackaged: false,
    setLoginItem: vi.fn(),
    getLoginItem: vi.fn(() => ({ openAtLogin: false })),
    ...overrides,
  };
}

/** AutostartDeps for win32/darwin backed by a mutable fake login-item state. */
function loginItemDeps(platform: 'win32' | 'darwin', initiallyEnabled: boolean) {
  const state = { openAtLogin: initiallyEnabled };
  const setLoginItem = vi.fn((openAtLogin: boolean) => {
    state.openAtLogin = openAtLogin;
  });
  const getLoginItem = vi.fn(() => ({ openAtLogin: state.openAtLogin }));
  const deps: AutostartDeps = {
    platform,
    env: {},
    homedir: () => homeDir,
    execPath: platform === 'win32' ? 'C:\\Program Files\\Fairy\\Fairy.exe' : '/Applications/Fairy.app/Contents/MacOS/Fairy',
    appPath: platform === 'win32' ? 'C:\\src\\fairy' : '/Users/u/src/fairy',
    isPackaged: true,
    setLoginItem,
    getLoginItem,
  };
  return { deps, state, setLoginItem, getLoginItem };
}

const xdgEntryFile = () => path.join(xdgDir, 'autostart', 'fairy.desktop');

// ---------------------------------------------------------------------------
// quoteDesktopExecArg
// ---------------------------------------------------------------------------

describe('quoteDesktopExecArg', () => {
  it('wraps plain arguments in double quotes without altering them', () => {
    expect(quoteDesktopExecArg('/usr/bin/fairy')).toBe('"/usr/bin/fairy"');
    expect(quoteDesktopExecArg('fairy')).toBe('"fairy"');
    expect(quoteDesktopExecArg('--enable-features=WebGPU')).toBe('"--enable-features=WebGPU"');
    expect(quoteDesktopExecArg('/opt/Fairy/fairy-1.7.0')).toBe('"/opt/Fairy/fairy-1.7.0"');
    expect(quoteDesktopExecArg('')).toBe('""');
  });

  it('keeps spaces inside the surrounding double quotes (no extra escaping)', () => {
    expect(quoteDesktopExecArg('/home/me/My Apps/fairy')).toBe('"/home/me/My Apps/fairy"');
    expect(quoteDesktopExecArg('two words')).toBe('"two words"');
    expect(quoteDesktopExecArg('  leading and trailing  ')).toBe('"  leading and trailing  "');
  });

  it('escapes embedded double quotes with a backslash', () => {
    expect(quoteDesktopExecArg('a"b')).toBe('"a\\"b"');
    expect(quoteDesktopExecArg('say "hi"')).toBe('"say \\"hi\\""');
  });

  it('doubles embedded backslashes', () => {
    expect(quoteDesktopExecArg('back\\slash')).toBe('"back\\\\slash"');
    expect(quoteDesktopExecArg('C:\\Apps\\Fairy\\Fairy.exe')).toBe('"C:\\\\Apps\\\\Fairy\\\\Fairy.exe"');
    expect(quoteDesktopExecArg('trailing\\')).toBe('"trailing\\\\"');
  });

  it('escapes dollar signs and backticks (no shell expansion in Exec)', () => {
    expect(quoteDesktopExecArg('$HOME')).toBe('"\\$HOME"');
    expect(quoteDesktopExecArg('100$')).toBe('"100\\$"');
    expect(quoteDesktopExecArg('tick`tock')).toBe('"tick\\`tock"');
    expect(quoteDesktopExecArg('`id`')).toBe('"\\`id\\`"');
  });

  it('escapes exactly the freedesktop reserved set (\\, ", `, $) and nothing else', () => {
    expect(quoteDesktopExecArg("it's a;test %20 & | > < (x)")).toBe('"it\'s a;test %20 & | > < (x)"');
    // One of each reserved character in a single argument, including spaces.
    expect(quoteDesktopExecArg('/opt/$HOME/a b`c"d\\e')).toBe('"/opt/\\$HOME/a b\\`c\\"d\\\\e"');
  });
});

// ---------------------------------------------------------------------------
// linuxAutostartPath
// ---------------------------------------------------------------------------

describe('linuxAutostartPath', () => {
  it('honours XDG_CONFIG_HOME when set', () => {
    expect(linuxAutostartPath({ XDG_CONFIG_HOME: '/custom/config' }, '/home/me')).toBe(
      '/custom/config/autostart/fairy.desktop',
    );
    expect(linuxAutostartPath({ XDG_CONFIG_HOME: xdgDir }, homeDir)).toBe(xdgEntryFile());
  });

  it('falls back to ~/.config/autostart/fairy.desktop when XDG_CONFIG_HOME is unset or blank', () => {
    const expected = path.join('/home/me', '.config', 'autostart', 'fairy.desktop');
    expect(linuxAutostartPath({}, '/home/me')).toBe(expected);
    expect(linuxAutostartPath({ XDG_CONFIG_HOME: '' }, '/home/me')).toBe(expected);
    expect(linuxAutostartPath({ XDG_CONFIG_HOME: '   ' }, '/home/me')).toBe(expected);
    expect(linuxAutostartPath({ XDG_CONFIG_HOME: undefined }, '/home/me')).toBe(expected);
  });

  it('ignores unrelated environment variables', () => {
    expect(linuxAutostartPath({ HOME: '/home/other', XDG_CONFIG_DIRS: '/etc/xdg' }, '/home/me')).toBe(
      path.join('/home/me', '.config', 'autostart', 'fairy.desktop'),
    );
  });

  it('always ends in autostart/fairy.desktop', () => {
    for (const xdg of ['/a', '/a/b/c', xdgDir]) {
      expect(path.basename(linuxAutostartPath({ XDG_CONFIG_HOME: xdg }, homeDir))).toBe('fairy.desktop');
      expect(path.basename(path.dirname(linuxAutostartPath({ XDG_CONFIG_HOME: xdg }, homeDir)))).toBe('autostart');
    }
  });
});

// ---------------------------------------------------------------------------
// buildLinuxAutostartEntry
// ---------------------------------------------------------------------------

describe('buildLinuxAutostartEntry', () => {
  it('includes every required freedesktop / GNOME key', () => {
    const entry = buildLinuxAutostartEntry(linuxDeps());
    const lines = entry.split('\n');
    expect(lines[0]).toBe('[Desktop Entry]');
    expect(lines).toContain('Type=Application');
    expect(lines).toContain('Name=Fairy');
    expect(lines).toContain('Version=1.0');
    expect(lines).toContain('Terminal=false');
    expect(lines).toContain('X-GNOME-Autostart-enabled=true');
    expect(lines.filter(l => l.startsWith('Exec='))).toHaveLength(1);
    expect(lines.filter(l => l.startsWith('Name='))).toEqual(['Name=Fairy']);
  });

  it('produces a well-formed key-file: header first, no blank interior lines, one trailing newline', () => {
    const entry = buildLinuxAutostartEntry(linuxDeps());
    expect(entry.endsWith('\n')).toBe(true);
    expect(entry.endsWith('\n\n')).toBe(false);
    const lines = entry.split('\n');
    expect(lines[lines.length - 1]).toBe('');
    expect(lines.slice(0, -1).every(l => /^[A-Za-z][A-Za-z0-9-]*=[^\n]*$/.test(l) || l === '[Desktop Entry]')).toBe(true);
    // Every key appears at most once.
    const keys = lines.slice(1, -1).map(l => l.slice(0, l.indexOf('=')));
    expect(new Set(keys).size).toBe(keys.length);
  });

  it('uses electron execPath plus appPath when NOT packaged', () => {
    const entry = buildLinuxAutostartEntry(
      linuxDeps({ isPackaged: false, execPath: '/opt/electron/electron', appPath: '/home/u/src/fairy' }),
    );
    expect(entry).toContain('Exec="/opt/electron/electron" "/home/u/src/fairy"\n');
  });

  it('uses only execPath when packaged (no appPath)', () => {
    const entry = buildLinuxAutostartEntry(
      linuxDeps({ isPackaged: true, execPath: '/opt/Fairy/fairy', appPath: '/home/u/src/fairy' }),
    );
    expect(entry).toContain('Exec="/opt/Fairy/fairy"\n');
    expect(entry).not.toContain('/home/u/src/fairy');
  });

  it('quotes and escapes paths with spaces and reserved characters', () => {
    const entry = buildLinuxAutostartEntry(
      linuxDeps({ isPackaged: false, execPath: '/home/me/My Apps/electron', appPath: '/home/me/$proj/a"b' }),
    );
    expect(entry).toContain('Exec="/home/me/My Apps/electron" "/home/me/\\$proj/a\\"b"\n');
  });
});

// ---------------------------------------------------------------------------
// readAutostart — linux
// ---------------------------------------------------------------------------

describe('readAutostart — linux', () => {
  it('reports ok:true enabled:false when the entry is absent (and creates nothing)', async () => {
    const deps = linuxDeps();
    const res = await readAutostart(deps);
    expect(res).toEqual<AutostartOutcome>({
      ok: true,
      enabled: false,
      mechanism: 'xdg-autostart',
      target: xdgEntryFile(),
      error: null,
    });
    expect(existsSync(path.join(xdgDir, 'autostart'))).toBe(false);
    expect(deps.setLoginItem).not.toHaveBeenCalled();
    expect(deps.getLoginItem).not.toHaveBeenCalled();
  });

  it('reports ok:true enabled:true once the entry exists (without reading its contents)', async () => {
    mkdirSync(path.join(xdgDir, 'autostart'), { recursive: true });
    writeFileSync(xdgEntryFile(), '[Desktop Entry]\n');
    const deps = linuxDeps();
    const res = await readAutostart(deps);
    expect(res).toEqual<AutostartOutcome>({
      ok: true,
      enabled: true,
      mechanism: 'xdg-autostart',
      target: xdgEntryFile(),
      error: null,
    });
    expect(deps.setLoginItem).not.toHaveBeenCalled();
  });

  it('uses the ~/.config fallback when XDG_CONFIG_HOME is unset', async () => {
    const deps = linuxDeps({ env: {} as NodeJS.ProcessEnv });
    const file = path.join(homeDir, '.config', 'autostart', 'fairy.desktop');
    expect(await readAutostart(deps)).toEqual({
      ok: true,
      enabled: false,
      mechanism: 'xdg-autostart',
      target: file,
      error: null,
    });
    mkdirSync(path.dirname(file), { recursive: true });
    writeFileSync(file, 'x');
    expect((await readAutostart(deps)).enabled).toBe(true);
  });

  it('reports an honest error when the entry path is unreachable because autostart is a regular file', async () => {
    // ENOTDIR: <xdg>/autostart is a file, so <xdg>/autostart/fairy.desktop cannot
    // exist — but we cannot claim the entry is cleanly disabled either.
    writeFileSync(path.join(xdgDir, 'autostart'), 'not a directory');
    const res = await readAutostart(linuxDeps());
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('xdg-autostart');
    expect(res.target).toBe(xdgEntryFile());
    expect(res.error).toContain('could not read the autostart entry');
  });

  it('an unreadable autostart directory is reported as an honest error, not as "disabled"', async () => {
    mkdirSync(path.join(xdgDir, 'autostart'), { recursive: true });
    chmodSync(path.join(xdgDir, 'autostart'), 0o000);
    try {
      const res = await readAutostart(linuxDeps());
      expect(res.ok).toBe(false);
      expect(res.enabled).toBe(false);
      expect(res.error).not.toBeNull();
    } finally {
      chmodSync(path.join(xdgDir, 'autostart'), 0o755);
    }
  });

  it('a directory at the .desktop path is not read as enabled', async () => {
    mkdirSync(xdgEntryFile(), { recursive: true });
    const res = await readAutostart(linuxDeps());
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.error).toContain('not a regular file');
  });

  it('enabling replaces a stale directory at the .desktop path with a real entry', async () => {
    mkdirSync(xdgEntryFile(), { recursive: true });
    const res = await applyAutostart(true, linuxDeps());
    expect(res.ok).toBe(true);
    expect(res.enabled).toBe(true);
    const again = await readAutostart(linuxDeps());
    expect(again.enabled).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// applyAutostart — linux
// ---------------------------------------------------------------------------

describe('applyAutostart — linux (XDG autostart entry)', () => {
  it('enabled:true writes the .desktop file under XDG_CONFIG_HOME and verifies it', async () => {
    const deps = linuxDeps();
    const res = await applyAutostart(true, deps);
    expect(res).toEqual<AutostartOutcome>({
      ok: true,
      enabled: true,
      mechanism: 'xdg-autostart',
      target: xdgEntryFile(),
      error: null,
    });
    expect(res.mechanism).toContain('xdg');
    expect(existsSync(xdgEntryFile())).toBe(true);
    const text = readFileSync(xdgEntryFile(), 'utf8');
    expect(text).toBe(buildLinuxAutostartEntry(deps));
    expect(text).toContain('Exec="/opt/Fairy/fairy" "/home/u/src/fairy"');
    expect(text).toContain('X-GNOME-Autostart-enabled=true');
    expect(statSync(xdgEntryFile()).isFile()).toBe(true);
    // Readback confirms it, and the login-item hooks are never touched on linux.
    expect(await readAutostart(deps)).toMatchObject({ ok: true, enabled: true });
    expect(deps.setLoginItem).not.toHaveBeenCalled();
    expect(deps.getLoginItem).not.toHaveBeenCalled();
  });

  it('enabled:true creates missing parent directories under the ~/.config fallback', async () => {
    const deps = linuxDeps({ env: {} as NodeJS.ProcessEnv });
    const file = path.join(homeDir, '.config', 'autostart', 'fairy.desktop');
    const res = await applyAutostart(true, deps);
    expect(res).toEqual({
      ok: true,
      enabled: true,
      mechanism: 'xdg-autostart',
      target: file,
      error: null,
    });
    expect(readFileSync(file, 'utf8')).toBe(buildLinuxAutostartEntry(deps));
    expect((await readAutostart(deps)).enabled).toBe(true);
    expect(existsSync(path.join(xdgDir, 'autostart'))).toBe(false);
  });

  it('enabled:true writes the packaged form (no appPath) when isPackaged', async () => {
    const deps = linuxDeps({ isPackaged: true });
    await applyAutostart(true, deps);
    const text = readFileSync(xdgEntryFile(), 'utf8');
    expect(text).toContain('Exec="/opt/Fairy/fairy"\n');
    expect(text).not.toContain('/home/u/src/fairy');
  });

  it('enabled:false removes an existing entry and reports the verified state', async () => {
    const deps = linuxDeps();
    await applyAutostart(true, deps);
    expect(existsSync(xdgEntryFile())).toBe(true);

    const off = await applyAutostart(false, deps);
    expect(off).toEqual<AutostartOutcome>({
      ok: true,
      enabled: false,
      mechanism: 'xdg-autostart',
      target: xdgEntryFile(),
      error: null,
    });
    expect(existsSync(xdgEntryFile())).toBe(false);
    expect(await readAutostart(deps)).toEqual({
      ok: true,
      enabled: false,
      mechanism: 'xdg-autostart',
      target: xdgEntryFile(),
      error: null,
    });
  });

  it('enabled:false when already absent is still ok and creates nothing', async () => {
    const deps = linuxDeps();
    expect(existsSync(xdgEntryFile())).toBe(false);
    const off = await applyAutostart(false, deps);
    expect(off).toEqual({
      ok: true,
      enabled: false,
      mechanism: 'xdg-autostart',
      target: xdgEntryFile(),
      error: null,
    });
    expect(existsSync(xdgEntryFile())).toBe(false);
    expect(existsSync(path.join(xdgDir, 'autostart'))).toBe(false);
  });

  it('enabled:true overwrites a stale entry with a fresh one', async () => {
    const deps = linuxDeps();
    await applyAutostart(true, deps);
    writeFileSync(xdgEntryFile(), 'stale garbage');
    const again = await applyAutostart(true, deps);
    expect(again.ok).toBe(true);
    expect(again.enabled).toBe(true);
    expect(readFileSync(xdgEntryFile(), 'utf8')).toBe(buildLinuxAutostartEntry(deps));
  });

  it('fails honestly (ok:false, enabled:false, error names the file) when autostart is a regular file, not a dir', async () => {
    writeFileSync(path.join(xdgDir, 'autostart'), 'not a directory');
    const deps = linuxDeps();
    const res = await applyAutostart(true, deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('xdg-autostart');
    expect(res.target).toBe(xdgEntryFile());
    expect(res.error).toContain(`could not update ${xdgEntryFile()}`);
    // The blocking file is untouched and read-back reports the state honestly
    // (ok:false with the reason) instead of claiming a clean "disabled".
    expect(readFileSync(path.join(xdgDir, 'autostart'), 'utf8')).toBe('not a directory');
    const check = await readAutostart(deps);
    expect(check.ok).toBe(false);
    expect(check.enabled).toBe(false);
    expect(check.error).toContain('could not read the autostart entry');
  });

  it('fails honestly when the autostart directory is not writable', async () => {
    const dir = path.join(xdgDir, 'autostart');
    mkdirSync(dir, { recursive: true });
    chmodSync(dir, 0o555);
    try {
      const res = await applyAutostart(true, linuxDeps());
      expect(res.ok).toBe(false);
      expect(res.enabled).toBe(false);
      expect(res.target).toBe(xdgEntryFile());
      expect(res.error).toContain(`could not update ${xdgEntryFile()}`);
      expect(existsSync(xdgEntryFile())).toBe(false);
    } finally {
      chmodSync(dir, 0o755);
    }
  });
});

// ---------------------------------------------------------------------------
// win32 / darwin — injected login-item API
// ---------------------------------------------------------------------------

describe.each(['win32', 'darwin'] as const)('readAutostart / applyAutostart — %s login item', platform => {
  it('readAutostart reflects getLoginItem: true', async () => {
    const { deps, setLoginItem } = loginItemDeps(platform, true);
    const res = await readAutostart(deps);
    expect(res).toEqual<AutostartOutcome>({
      ok: true,
      enabled: true,
      mechanism: 'login-item',
      target: null,
      error: null,
    });
    expect(setLoginItem).not.toHaveBeenCalled();
    expect(deps.getLoginItem).toHaveBeenCalledTimes(1);
  });

  it('readAutostart reflects getLoginItem: false', async () => {
    const { deps, setLoginItem } = loginItemDeps(platform, false);
    const res = await readAutostart(deps);
    expect(res).toEqual({
      ok: true,
      enabled: false,
      mechanism: 'login-item',
      target: null,
      error: null,
    });
    expect(setLoginItem).not.toHaveBeenCalled();
  });

  it('readAutostart treats a non-boolean openAtLogin as disabled', async () => {
    const { deps, getLoginItem } = loginItemDeps(platform, false);
    getLoginItem.mockReturnValue({ openAtLogin: 'yes' as unknown as boolean });
    const res = await readAutostart(deps);
    expect(res.ok).toBe(true);
    expect(res.enabled).toBe(false);
  });

  it('readAutostart surfaces a throwing getLoginItem as ok:false with the message', async () => {
    const { deps, getLoginItem } = loginItemDeps(platform, false);
    getLoginItem.mockImplementation(() => { throw new Error('registry unavailable'); });
    const res = await readAutostart(deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('login-item');
    expect(res.target).toBeNull();
    expect(res.error).toContain('could not read the login-item state');
    expect(res.error).toContain('registry unavailable');
  });

  it('applyAutostart(true) calls setLoginItem(true), reads back true, and reports ok:true enabled:true', async () => {
    const { deps, state, setLoginItem, getLoginItem } = loginItemDeps(platform, false);
    const res = await applyAutostart(true, deps);
    expect(res).toEqual<AutostartOutcome>({
      ok: true,
      enabled: true,
      mechanism: 'login-item',
      target: null,
      error: null,
    });
    // The login-item API takes only the boolean on this Electron version;
    // darwin does NOT pass openAsHidden (see AutostartDeps.setLoginItem).
    expect(setLoginItem).toHaveBeenCalledTimes(1);
    expect(setLoginItem).toHaveBeenCalledWith(true);
    expect(getLoginItem).toHaveBeenCalledTimes(1);
    expect(state.openAtLogin).toBe(true);
    expect(await readAutostart(deps)).toMatchObject({ ok: true, enabled: true });
    expect(existsSync(path.join(xdgDir, 'autostart'))).toBe(false);
  });

  it('applyAutostart(true) is honest when the OS still reads back false', async () => {
    const { deps, setLoginItem, getLoginItem } = loginItemDeps(platform, false);
    // The OS silently refuses the change (unsigned / managed device).
    getLoginItem.mockReturnValue({ openAtLogin: false });
    const res = await applyAutostart(true, deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('login-item');
    expect(res.target).toBeNull();
    expect(res.error).toContain('did not register');
    expect(setLoginItem).toHaveBeenCalledWith(true);
    expect(setLoginItem).toHaveBeenCalledTimes(1);
    expect(getLoginItem).toHaveBeenCalled();
    expect((await readAutostart(deps)).enabled).toBe(false);
  });

  it('applyAutostart(true) when already enabled still verifies and returns ok:true', async () => {
    const { deps, setLoginItem } = loginItemDeps(platform, true);
    const res = await applyAutostart(true, deps);
    expect(res).toEqual({
      ok: true,
      enabled: true,
      mechanism: 'login-item',
      target: null,
      error: null,
    });
    expect(setLoginItem).toHaveBeenCalledWith(true);
  });

  it('applyAutostart(false) calls setLoginItem(false), reads back false, and reports ok:true enabled:false', async () => {
    const { deps, state, setLoginItem } = loginItemDeps(platform, true);
    const res = await applyAutostart(false, deps);
    expect(res).toEqual<AutostartOutcome>({
      ok: true,
      enabled: false,
      mechanism: 'login-item',
      target: null,
      error: null,
    });
    expect(setLoginItem).toHaveBeenCalledTimes(1);
    expect(setLoginItem).toHaveBeenCalledWith(false);
    expect(state.openAtLogin).toBe(false);
    expect(await readAutostart(deps)).toMatchObject({ ok: true, enabled: false });
  });

  it('applyAutostart(false) is honest when the OS still reads back true', async () => {
    const { deps, setLoginItem, getLoginItem } = loginItemDeps(platform, true);
    getLoginItem.mockReturnValue({ openAtLogin: true });
    const res = await applyAutostart(false, deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(true);
    expect(res.mechanism).toBe('login-item');
    expect(res.target).toBeNull();
    expect(res.error).toContain('still reports');
    expect(setLoginItem).toHaveBeenCalledWith(false);
    expect((await readAutostart(deps)).enabled).toBe(true);
  });

  it('applyAutostart(false) when already disabled is still ok:true', async () => {
    const { deps, setLoginItem } = loginItemDeps(platform, false);
    const res = await applyAutostart(false, deps);
    expect(res).toEqual({
      ok: true,
      enabled: false,
      mechanism: 'login-item',
      target: null,
      error: null,
    });
    expect(setLoginItem).toHaveBeenCalledWith(false);
  });

  it('applyAutostart surfaces a throwing setLoginItem as ok:false with the message', async () => {
    const { deps, setLoginItem, getLoginItem } = loginItemDeps(platform, false);
    setLoginItem.mockImplementation(() => { throw new Error('access denied by policy'); });
    const res = await applyAutostart(true, deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('login-item');
    expect(res.target).toBeNull();
    expect(res.error).toContain('login-item update failed');
    expect(res.error).toContain('access denied by policy');
    expect(getLoginItem).not.toHaveBeenCalled();
  });

  it('applyAutostart surfaces a throwing getLoginItem during readback as ok:false with the message', async () => {
    const { deps, setLoginItem, getLoginItem } = loginItemDeps(platform, false);
    getLoginItem.mockImplementation(() => { throw new Error('plist read failed'); });
    const res = await applyAutostart(true, deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('login-item');
    expect(res.error).toContain('login-item update failed');
    expect(res.error).toContain('plist read failed');
    expect(setLoginItem).toHaveBeenCalledWith(true);
  });

  it('never touches the filesystem autostart entry', async () => {
    const { deps } = loginItemDeps(platform, false);
    await applyAutostart(true, deps);
    await applyAutostart(false, deps);
    await readAutostart(deps);
    expect(existsSync(path.join(xdgDir, 'autostart'))).toBe(false);
    expect(existsSync(path.join(homeDir, '.config'))).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// unsupported platforms
// ---------------------------------------------------------------------------

describe.each(['freebsd', 'openbsd', 'sunos', 'aix'] as const)('unsupported platform %s', platform => {
  it('readAutostart returns an honest ok:false error naming the platform', async () => {
    const deps = linuxDeps({ platform });
    const res = await readAutostart(deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('unsupported');
    expect(res.target).toBeNull();
    expect(res.error).toContain(`"${platform}"`);
    expect(res.error).toContain('not implemented');
    expect(deps.setLoginItem).not.toHaveBeenCalled();
    expect(deps.getLoginItem).not.toHaveBeenCalled();
  });

  it.each([true, false])('applyAutostart(%s) returns an honest ok:false error naming the platform', async enabled => {
    const deps = linuxDeps({ platform });
    const res = await applyAutostart(enabled, deps);
    expect(res.ok).toBe(false);
    expect(res.enabled).toBe(false);
    expect(res.mechanism).toBe('unsupported');
    expect(res.target).toBeNull();
    expect(res.error).toContain(`"${platform}"`);
    expect(res.error).toContain('not implemented');
    expect(deps.setLoginItem).not.toHaveBeenCalled();
    expect(deps.getLoginItem).not.toHaveBeenCalled();
    // Nothing was written anywhere.
    expect(existsSync(path.join(xdgDir, 'autostart'))).toBe(false);
    expect(existsSync(path.join(homeDir, '.config'))).toBe(false);
  });
});
