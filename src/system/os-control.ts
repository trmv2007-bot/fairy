// OS control primitives (v1.7) — pure, electron-free types and validation
// shared by the tool layer, the main process and the native helpers.

export type OsModifier = 'ctrl' | 'alt' | 'shift' | 'meta';

export interface OsKeyCombo {
  modifiers: OsModifier[];
  /** Canonical key name: a-z, 0-9, enter, tab, esc, space, arrows, home, end, pageup, pagedown, f1-f12, + */
  key: string;
}

export interface OsAvailability {
  ok: boolean;
  /** Native route that answered: win32-sendinput, darwin-cgevent, linux-xtest… */
  backend: string;
  reason: string | null;
  detail: string | null;
}

export interface OsActionResult {
  ok: boolean;
  backend: string;
  error: string | null;
}

export interface ClipboardReadResult {
  ok: boolean;
  text: string;
  error: string | null;
}

export interface WindowControlRequest {
  action: WindowControlAction;
  /** Case-insensitive substring of the window title. */
  titleContains?: string;
  /** Case-insensitive process name (without or with extension). */
  process?: string;
}

export type WindowControlAction = 'focus' | 'minimize' | 'maximize' | 'restore';

export interface WindowControlOutcome extends OsActionResult {
  action: WindowControlAction;
  matchedTitle: string | null;
  matchedProcess: string | null;
}

export interface ScreenCaptureOutcome {
  ok: boolean;
  /** PNG bytes, base64. Absent on failure. */
  pngBase64: string | null;
  width: number;
  height: number;
  sourceName: string | null;
  error: string | null;
}

export const WINDOW_ACTIONS: WindowControlAction[] = ['focus', 'minimize', 'maximize', 'restore'];

const MODIFIER_ALIASES: Record<string, OsModifier> = {
  ctrl: 'ctrl',
  control: 'ctrl',
  alt: 'alt',
  option: 'alt',
  opt: 'alt',
  shift: 'shift',
  meta: 'meta',
  cmd: 'meta',
  command: 'meta',
  super: 'meta',
  win: 'meta',
  windows: 'meta',
};

const KEY_ALIASES: Record<string, string> = {
  return: 'enter',
  escape: 'esc',
  spacebar: 'space',
  del: 'delete',
  ins: 'insert',
  pgup: 'pageup',
  pgdn: 'pagedown',
  arrowup: 'up',
  arrowdown: 'down',
  arrowleft: 'left',
  arrowright: 'right',
  plus: '+',
};

const NAMED_KEYS = new Set([
  'enter', 'tab', 'esc', 'space', 'backspace', 'delete', 'insert',
  'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
  'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
]);

/**
 * Parse a human key combination such as "ctrl+shift+t", "enter" or "alt+f4".
 * Throws a model-facing Error on anything ambiguous or unsupported.
 */
export function parseKeyCombo(raw: string): OsKeyCombo {
  const text = raw.trim().toLowerCase();
  if (text.length === 0 || text.length > 64) throw new Error("'combo' must be 1-64 characters, e.g. ctrl+shift+t");
  // "ctrl++" / "ctrl+plus" mean the plus key: protect a trailing empty token.
  const parts = text.endsWith('++') ? [...text.slice(0, -2).split('+'), '+'] : text.split('+');
  if (parts.some(p => p.trim() === '')) throw new Error("combo has an empty part; use 'plus' for the plus key");
  const modifiers: OsModifier[] = [];
  let key: string | null = null;
  for (const rawPart of parts) {
    const part = rawPart.trim();
    const mod = MODIFIER_ALIASES[part];
    if (mod !== undefined) {
      if (!modifiers.includes(mod)) modifiers.push(mod);
      continue;
    }
    const mapped = KEY_ALIASES[part] ?? part;
    const isSingle = mapped.length === 1 && /[a-z0-9+\-.,;'/[\]\\`=]/.test(mapped);
    if (!isSingle && !NAMED_KEYS.has(mapped)) {
      throw new Error(`unknown key '${part}' in combo; use letters, digits, f1-f12 or named keys (enter, tab, esc, space, up…)`);
    }
    if (key !== null) throw new Error('combo must contain exactly one non-modifier key');
    key = mapped;
  }
  if (key === null) throw new Error('combo needs a non-modifier key, e.g. ctrl+c');
  // Stable modifier order so backends and tests see one canonical form.
  const order: OsModifier[] = ['ctrl', 'alt', 'shift', 'meta'];
  return { modifiers: order.filter(m => modifiers.includes(m)), key };
}

/** Canonical display form ("ctrl+shift+t", "ctrl++", "plus"). */
export function formatKeyCombo(combo: OsKeyCombo): string {
  // A bare "+" key would format as "+" / "ctrl+++" and fail to re-parse; the
  // parser accepts "plus" with no modifiers and a trailing "++" with modifiers.
  if (combo.key === '+') return combo.modifiers.length === 0 ? 'plus' : `${combo.modifiers.join('+')}++`;
  return [...combo.modifiers, combo.key].join('+');
}
