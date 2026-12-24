// Launch at login (v1.7) — Fairy's body, not just her hands.
//
//   win32 / darwin  Electron's login-item registry (app.setLoginItemSettings).
//                   The result is read back from the OS: if the flag did not
//                   stick (unsigned dev build, managed device) we say so.
//   linux           Electron has no Linux login-item API, so we own the
//                   freedesktop autostart entry: ~/.config/autostart/fairy.desktop.
//                   Exec points at the real Electron binary (+ app path when
//                   running unpackaged).
//
// Electron-free by injection so every branch is unit-testable on any machine.
import { promises as fsp } from 'node:fs';
import path from 'node:path';

export interface AutostartDeps {
  platform: NodeJS.Platform;
  env: NodeJS.ProcessEnv;
  homedir(): string;
  execPath: string;
  appPath: string;
  isPackaged: boolean;
  setLoginItem(openAtLogin: boolean): void;
  getLoginItem(): { openAtLogin: boolean };
}

export interface AutostartOutcome {
  ok: boolean;
  enabled: boolean;
  /** How the state is realised: 'login-item' or 'xdg-autostart'. */
  mechanism: string;
  /** The real file/registry target, when known. */
  target: string | null;
  error: string | null;
}

/** Quote one Exec argument per the freedesktop Desktop Entry spec. */
export function quoteDesktopExecArg(arg: string): string {
  const escaped = arg.replace(/([\\"`$])/g, '\\$1');
  return `"${escaped}"`;
}

export function linuxAutostartPath(env: NodeJS.ProcessEnv, homedir: string): string {
  const base = env['XDG_CONFIG_HOME'] && env['XDG_CONFIG_HOME'].trim() !== ''
    ? env['XDG_CONFIG_HOME']
    : path.join(homedir, '.config');
  return path.join(base, 'autostart', 'fairy.desktop');
}

export function buildLinuxAutostartEntry(deps: AutostartDeps): string {
  const args = deps.isPackaged ? [deps.execPath] : [deps.execPath, deps.appPath];
  return [
    '[Desktop Entry]',
    'Type=Application',
    'Version=1.0',
    'Name=Fairy',
    'Comment=Resident Type-III desktop intelligence',
    `Exec=${args.map(quoteDesktopExecArg).join(' ')}`,
    'Terminal=false',
    'X-GNOME-Autostart-enabled=true',
    '',
  ].join('\n');
}

/** Read the current state without changing anything. */
export async function readAutostart(deps: AutostartDeps): Promise<AutostartOutcome> {
  if (deps.platform === 'linux') {
    const file = linuxAutostartPath(deps.env, deps.homedir());
    try {
      const st = await fsp.stat(file);
      if (!st.isFile()) {
        // A directory (or other non-file) at the entry path is not a valid
        // autostart entry: report it honestly instead of reading it as "on".
        return {
          ok: false, enabled: false, mechanism: 'xdg-autostart', target: file,
          error: `autostart path exists but is not a regular file: ${file}`,
        };
      }
      return { ok: true, enabled: true, mechanism: 'xdg-autostart', target: file, error: null };
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return { ok: true, enabled: false, mechanism: 'xdg-autostart', target: file, error: null };
      }
      // EACCES/EPERM (unreadable), ENOTDIR (a parent path is a file) and
      // anything else: we do not know the state, so say so.
      return {
        ok: false, enabled: false, mechanism: 'xdg-autostart', target: file,
        error: `could not read the autostart entry ${file}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (deps.platform === 'win32' || deps.platform === 'darwin') {
    try {
      return {
        ok: true,
        enabled: deps.getLoginItem().openAtLogin === true,
        mechanism: 'login-item',
        target: null,
        error: null,
      };
    } catch (err) {
      return {
        ok: false,
        enabled: false,
        mechanism: 'login-item',
        target: null,
        error: `could not read the login-item state: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return {
    ok: false,
    enabled: false,
    mechanism: 'unsupported',
    target: null,
    error: `launch at login is not implemented for platform "${deps.platform}"`,
  };
}

/** Turn launch-at-login on or off and verify the OS actually applied it. */
export async function applyAutostart(enabled: boolean, deps: AutostartDeps): Promise<AutostartOutcome> {
  if (deps.platform === 'linux') {
    const file = linuxAutostartPath(deps.env, deps.homedir());
    try {
      if (enabled) {
        await fsp.mkdir(path.dirname(file), { recursive: true });
        // A stale directory/symlink at the entry path would make writeFile
        // follow it or fail; replace it with our own regular file.
        const existing = await fsp.lstat(file).catch(() => null);
        if (existing !== null && !existing.isFile()) await fsp.rm(file, { recursive: true, force: true });
        await fsp.writeFile(file, buildLinuxAutostartEntry(deps), { encoding: 'utf8', mode: 0o644 });
      } else {
        await fsp.rm(file, { force: true });
      }
      const check = await readAutostart(deps);
      if (!check.ok || check.enabled !== enabled) {
        return {
          ok: false,
          enabled: check.enabled,
          mechanism: 'xdg-autostart',
          target: file,
          error: `autostart entry did not apply: ${file}`,
        };
      }
      return { ...check, target: file };
    } catch (err) {
      return {
        ok: false,
        enabled: false,
        mechanism: 'xdg-autostart',
        target: file,
        error: `could not update ${file}: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  if (deps.platform === 'win32' || deps.platform === 'darwin') {
    try {
      deps.setLoginItem(enabled);
      const actual = deps.getLoginItem().openAtLogin === true;
      if (actual !== enabled) {
        return {
          ok: false,
          enabled: actual,
          mechanism: 'login-item',
          target: null,
          error: enabled
            ? 'the OS did not register Fairy as a login item (an unsigned or development build may be refused)'
            : 'the OS still reports Fairy as a login item',
        };
      }
      return { ok: true, enabled: actual, mechanism: 'login-item', target: null, error: null };
    } catch (err) {
      return {
        ok: false,
        enabled: false,
        mechanism: 'login-item',
        target: null,
        error: `login-item update failed: ${err instanceof Error ? err.message : String(err)}`,
      };
    }
  }
  return {
    ok: false,
    enabled: false,
    mechanism: 'unsupported',
    target: null,
    error: `launch at login is not implemented for platform "${deps.platform}"`,
  };
}
