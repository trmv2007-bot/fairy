// v1.7 pure OS-control primitives: key-combo parsing/formatting and the
// canonical window-action list. No Electron, no native helpers, no OS calls.
import { describe, it, expect } from 'vitest';
import {
  WINDOW_ACTIONS,
  formatKeyCombo,
  parseKeyCombo,
  type OsKeyCombo,
  type OsModifier,
} from '../../src/system/os-control.js';

describe('parseKeyCombo — keys', () => {
  it('parses single lowercase letters', () => {
    for (const letter of 'abcdefghijklmnopqrstuvwxyz') {
      expect(parseKeyCombo(letter)).toEqual({ modifiers: [], key: letter });
    }
  });

  it('parses single digits', () => {
    for (const digit of '0123456789') {
      expect(parseKeyCombo(digit)).toEqual({ modifiers: [], key: digit });
    }
  });

  it('parses every named key without modifiers', () => {
    const named = [
      'enter', 'tab', 'esc', 'space', 'backspace', 'delete', 'insert',
      'up', 'down', 'left', 'right', 'home', 'end', 'pageup', 'pagedown',
      'f1', 'f2', 'f3', 'f4', 'f5', 'f6', 'f7', 'f8', 'f9', 'f10', 'f11', 'f12',
    ];
    for (const key of named) {
      expect(parseKeyCombo(key)).toEqual({ modifiers: [], key });
    }
  });

  it('maps every documented key alias to its canonical name', () => {
    const aliases: Array<[string, string]> = [
      ['return', 'enter'],
      ['escape', 'esc'],
      ['spacebar', 'space'],
      ['del', 'delete'],
      ['ins', 'insert'],
      ['pgup', 'pageup'],
      ['pgdn', 'pagedown'],
      ['arrowup', 'up'],
      ['arrowdown', 'down'],
      ['arrowleft', 'left'],
      ['arrowright', 'right'],
    ];
    for (const [alias, canonical] of aliases) {
      expect(parseKeyCombo(alias)).toEqual({ modifiers: [], key: canonical });
      // The alias also works behind a modifier.
      expect(parseKeyCombo(`ctrl+${alias}`)).toEqual({ modifiers: ['ctrl'], key: canonical });
    }
  });

  it('accepts single punctuation keys that live on the keyboard', () => {
    for (const key of ['-', '.', ',', ';', "'", '/', '[', ']', '\\', '`', '=']) {
      expect(parseKeyCombo(key)).toEqual({ modifiers: [], key });
      expect(parseKeyCombo(`ctrl+${key}`)).toEqual({ modifiers: ['ctrl'], key });
    }
  });

  describe("'plus' key handling", () => {
    it("maps 'plus' to the literal '+' key", () => {
      expect(parseKeyCombo('plus')).toEqual({ modifiers: [], key: '+' });
      expect(parseKeyCombo('ctrl+plus')).toEqual({ modifiers: ['ctrl'], key: '+' });
      expect(parseKeyCombo('shift+plus')).toEqual({ modifiers: ['shift'], key: '+' });
    });

    it("accepts a trailing '++' as the literal '+' key (e.g. ctrl++)", () => {
      expect(parseKeyCombo('ctrl++')).toEqual({ modifiers: ['ctrl'], key: '+' });
      expect(parseKeyCombo('ctrl+shift++')).toEqual({ modifiers: ['ctrl', 'shift'], key: '+' });
      expect(parseKeyCombo('meta++')).toEqual({ modifiers: ['meta'], key: '+' });
    });

    it("rejects a bare '+' (ambiguous: empty parts) with a hint to use 'plus'", () => {
      expect(() => parseKeyCombo('+')).toThrow(Error);
      expect(() => parseKeyCombo('+')).toThrow(/empty part.*plus/);
      // Two plus signs collapse into an empty leading part, not the plus key.
      expect(() => parseKeyCombo('++')).toThrow(Error);
      expect(() => parseKeyCombo('ctrl+++')).toThrow(Error);
    });

    it('rejects a plus key combined with another non-modifier key', () => {
      expect(() => parseKeyCombo('ctrl+plus+a')).toThrow(Error);
      expect(() => parseKeyCombo('plus+plus')).toThrow(Error);
      expect(() => parseKeyCombo('a++')).toThrow(Error);
    });
  });
});

describe('parseKeyCombo — modifiers', () => {
  it('maps every modifier alias to its canonical modifier', () => {
    const aliases: Array<[string, OsModifier]> = [
      ['ctrl', 'ctrl'],
      ['control', 'ctrl'],
      ['alt', 'alt'],
      ['option', 'alt'],
      ['opt', 'alt'],
      ['shift', 'shift'],
      ['meta', 'meta'],
      ['cmd', 'meta'],
      ['command', 'meta'],
      ['super', 'meta'],
      ['win', 'meta'],
      ['windows', 'meta'],
    ];
    for (const [alias, canonical] of aliases) {
      expect(parseKeyCombo(`${alias}+a`)).toEqual({ modifiers: [canonical], key: 'a' });
    }
  });

  it('is case-insensitive for modifiers, keys and aliases', () => {
    expect(parseKeyCombo('CTRL+SHIFT+T')).toEqual({ modifiers: ['ctrl', 'shift'], key: 't' });
    expect(parseKeyCombo('Alt+F4')).toEqual({ modifiers: ['alt'], key: 'f4' });
    expect(parseKeyCombo('CMD+Return')).toEqual({ modifiers: ['meta'], key: 'enter' });
    expect(parseKeyCombo('Option+PgDn')).toEqual({ modifiers: ['alt'], key: 'pagedown' });
    expect(parseKeyCombo('CTRL+P')).toEqual({ modifiers: ['ctrl'], key: 'p' });
  });

  it('tolerates surrounding and internal whitespace', () => {
    expect(parseKeyCombo('  ctrl+shift+t  ')).toEqual({ modifiers: ['ctrl', 'shift'], key: 't' });
    expect(parseKeyCombo(' ctrl + shift + t ')).toEqual({ modifiers: ['ctrl', 'shift'], key: 't' });
    expect(parseKeyCombo('\talt + f4\n')).toEqual({ modifiers: ['alt'], key: 'f4' });
    expect(parseKeyCombo(' Control + Alt + Delete ')).toEqual({
      modifiers: ['ctrl', 'alt'],
      key: 'delete',
    });
  });

  it('always returns modifiers in canonical ctrl, alt, shift, meta order regardless of input order', () => {
    expect(parseKeyCombo('shift+ctrl+a')).toEqual({ modifiers: ['ctrl', 'shift'], key: 'a' });
    expect(parseKeyCombo('meta+shift+ctrl+a')).toEqual({
      modifiers: ['ctrl', 'shift', 'meta'],
      key: 'a',
    });
    expect(parseKeyCombo('alt+ctrl+a')).toEqual({ modifiers: ['ctrl', 'alt'], key: 'a' });
    expect(parseKeyCombo('meta+shift+alt+ctrl+a')).toEqual({
      modifiers: ['ctrl', 'alt', 'shift', 'meta'],
      key: 'a',
    });
    expect(parseKeyCombo('shift+alt+meta+x')).toEqual({
      modifiers: ['alt', 'shift', 'meta'],
      key: 'x',
    });
    // Aliases are canonicalised before ordering too.
    expect(parseKeyCombo('win+option+control+a')).toEqual({
      modifiers: ['ctrl', 'alt', 'meta'],
      key: 'a',
    });
    expect(parseKeyCombo('command+shift+control+a')).toEqual({
      modifiers: ['ctrl', 'shift', 'meta'],
      key: 'a',
    });
  });

  it('deduplicates repeated modifiers (same canonical modifier from different aliases)', () => {
    expect(parseKeyCombo('ctrl+ctrl+a')).toEqual({ modifiers: ['ctrl'], key: 'a' });
    expect(parseKeyCombo('cmd+meta+super+a')).toEqual({ modifiers: ['meta'], key: 'a' });
    expect(parseKeyCombo('control+ctrl+shift+SHIFT+a')).toEqual({
      modifiers: ['ctrl', 'shift'],
      key: 'a',
    });
  });

  it('parses every modifier combination of the canonical order', () => {
    const combos: Array<[string, OsModifier[]]> = [
      ['alt+ctrl+t', ['ctrl', 'alt']],
      ['meta+alt+t', ['alt', 'meta']],
      ['meta+ctrl+t', ['ctrl', 'meta']],
      ['shift+meta+t', ['shift', 'meta']],
      ['ctrl+alt+meta+t', ['ctrl', 'alt', 'meta']],
      ['ctrl+shift+meta+t', ['ctrl', 'shift', 'meta']],
      ['alt+shift+meta+t', ['alt', 'shift', 'meta']],
    ];
    for (const [raw, modifiers] of combos) {
      expect(parseKeyCombo(raw)).toEqual({ modifiers, key: 't' });
    }
  });
});

describe('parseKeyCombo — rejections', () => {
  it('rejects empty and whitespace-only input', () => {
    expect(() => parseKeyCombo('')).toThrow(Error);
    expect(() => parseKeyCombo('')).toThrow(/1-64 characters/);
    expect(() => parseKeyCombo('   ')).toThrow(Error);
    expect(() => parseKeyCombo('\t\n')).toThrow(Error);
  });

  it('rejects input longer than 64 characters', () => {
    expect(() => parseKeyCombo('a'.repeat(65))).toThrow(Error);
    expect(() => parseKeyCombo('a'.repeat(65))).toThrow(/1-64 characters/);
    // Exactly 64 characters (after which the input is trimmed) is still accepted.
    const len64 = `${'ctrl+'.repeat(12)} f12`; // 60 + 4 = 64 chars
    expect(len64).toHaveLength(64);
    expect(parseKeyCombo(len64)).toEqual({ modifiers: ['ctrl'], key: 'f12' });
    const len65 = `${'ctrl+'.repeat(12)}  f12`; // 65 chars, still unambiguous after trim
    expect(len65).toHaveLength(65);
    expect(() => parseKeyCombo(len65)).toThrow(/1-64 characters/);
  });

  it('rejects modifier-only combos', () => {
    for (const raw of ['ctrl', 'shift', 'ctrl+shift', 'ctrl+alt+shift+meta', 'cmd+option', 'control + win']) {
      expect(() => parseKeyCombo(raw)).toThrow(Error);
      expect(() => parseKeyCombo(raw)).toThrow(/needs a non-modifier key/);
    }
  });

  it('rejects unknown keys', () => {
    for (const raw of ['foo', 'ctrl+foo', 'f13', 'f24', 'returnn', 'space ship', 'Shift+NotAKey', 'ctrl+ab']) {
      expect(() => parseKeyCombo(raw)).toThrow(Error);
    }
    expect(() => parseKeyCombo('ctrl+foo')).toThrow(/unknown key 'foo'/);
  });

  it('rejects non-ASCII and control-character keys', () => {
    for (const raw of ['é', 'ctrl+é', 'ctrl+\u0001']) {
      expect(() => parseKeyCombo(raw)).toThrow(Error);
    }
  });

  it('rejects unknown modifiers', () => {
    for (const raw of ['hyper+a', 'fn+a', 'superr+a', 'winndows+a', 'controll+a']) {
      expect(() => parseKeyCombo(raw)).toThrow(Error);
    }
    expect(() => parseKeyCombo('hyper+a')).toThrow(/unknown key 'hyper'/);
  });

  it('rejects combos with more than one non-modifier key', () => {
    for (const raw of ['a+b', 'ctrl+a+b', 'enter+tab', 'ctrl+shift+a+delete', 'f1+f2']) {
      expect(() => parseKeyCombo(raw)).toThrow(Error);
      expect(() => parseKeyCombo(raw)).toThrow(/exactly one non-modifier key/);
    }
  });

  it('rejects empty parts', () => {
    for (const raw of ['ctrl++a', 'ctrl+ +a', 'ctrl+', '+a', 'ctrl+shift+']) {
      expect(() => parseKeyCombo(raw)).toThrow(Error);
      expect(() => parseKeyCombo(raw)).toThrow(/empty part/);
    }
  });
});

describe('formatKeyCombo', () => {
  it('joins modifiers and key with + in the order given', () => {
    expect(formatKeyCombo({ modifiers: [], key: 'a' })).toBe('a');
    expect(formatKeyCombo({ modifiers: ['ctrl'], key: 'c' })).toBe('ctrl+c');
    expect(formatKeyCombo({ modifiers: ['ctrl', 'shift'], key: 't' })).toBe('ctrl+shift+t');
    expect(formatKeyCombo({ modifiers: ['ctrl', 'alt', 'shift', 'meta'], key: 'f4' })).toBe(
      'ctrl+alt+shift+meta+f4',
    );
    expect(formatKeyCombo({ modifiers: ['alt'], key: 'enter' })).toBe('alt+enter');
  });

  it('produces the canonical form from parsed input (round-trip through parseKeyCombo)', () => {
    expect(formatKeyCombo(parseKeyCombo('Shift + Ctrl + T'))).toBe('ctrl+shift+t');
    expect(formatKeyCombo(parseKeyCombo('win+alt+control+a'))).toBe('ctrl+alt+meta+a');
    expect(formatKeyCombo(parseKeyCombo('CMD+Return'))).toBe('meta+enter');
    expect(formatKeyCombo(parseKeyCombo('ctrl+plus'))).toBe('ctrl++');
    expect(formatKeyCombo(parseKeyCombo('ctrl++'))).toBe('ctrl++');
  });

  it('round-trips parseKeyCombo(formatKeyCombo(x)) deep-equals x for canonical combos', () => {
    const combos: OsKeyCombo[] = [
      { modifiers: [], key: 'a' },
      { modifiers: [], key: '7' },
      { modifiers: [], key: 'enter' },
      { modifiers: [], key: 'f12' },
      { modifiers: [], key: 'pagedown' },
      { modifiers: ['ctrl'], key: 'c' },
      { modifiers: ['alt'], key: 'f4' },
      { modifiers: ['shift'], key: 'tab' },
      { modifiers: ['meta'], key: 'space' },
      { modifiers: ['ctrl', 'shift'], key: 't' },
      { modifiers: ['ctrl', 'alt'], key: 'delete' },
      { modifiers: ['alt', 'meta'], key: 'left' },
      { modifiers: ['ctrl', 'alt', 'shift', 'meta'], key: 'esc' },
      { modifiers: ['ctrl'], key: '-' },
      { modifiers: ['ctrl'], key: '=' },
      { modifiers: ['ctrl', 'shift'], key: '+' },
    ];
    for (const combo of combos) {
      const formatted = formatKeyCombo(combo);
      expect(parseKeyCombo(formatted)).toEqual(combo);
    }
  });

  it('round-trips the bare plus key through formatKeyCombo', () => {
    // parseKeyCombo('plus') → { modifiers: [], key: '+' }; the canonical form
    // of a modifier-less plus key is "plus" (a bare "+" would not re-parse).
    const combo: OsKeyCombo = { modifiers: [], key: '+' };
    expect(formatKeyCombo(combo)).toBe('plus');
    expect(parseKeyCombo(formatKeyCombo(combo))).toEqual(combo);
    const withMods: OsKeyCombo = { modifiers: ['ctrl', 'shift'], key: '+' };
    expect(formatKeyCombo(withMods)).toBe('ctrl+shift++');
    expect(parseKeyCombo(formatKeyCombo(withMods))).toEqual(withMods);
  });
});

describe('WINDOW_ACTIONS', () => {
  it('equals the canonical list of window actions', () => {
    expect(WINDOW_ACTIONS).toEqual(['focus', 'minimize', 'maximize', 'restore']);
  });

  it('is a 4-element array of strings', () => {
    expect(Array.isArray(WINDOW_ACTIONS)).toBe(true);
    expect(WINDOW_ACTIONS).toHaveLength(4);
    expect(WINDOW_ACTIONS.every(a => typeof a === 'string')).toBe(true);
    expect(new Set(WINDOW_ACTIONS).size).toBe(4);
  });
});
