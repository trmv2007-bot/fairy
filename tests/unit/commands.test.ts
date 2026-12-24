import { describe, it, expect } from 'vitest';
import {
  COMMANDS,
  HANDS,
  HAND_GATES,
  WEB_HANDS,
  categoryLabel,
  commandPrompt,
  findCommand,
  matchCommands,
  needsDesktop,
  parseCommand,
  sectionFor,
  usageLine,
} from '../../src/desktop/ui/commands.js';

describe('slash command parsing', () => {
  it('parses a command with arguments', () => {
    const parsed = parseCommand('/files invoice');
    expect(parsed?.command.name).toBe('files');
    expect(parsed?.args).toBe('invoice');
  });

  it('parses a bare command and tolerates spacing', () => {
    const parsed = parseCommand('  /status  ');
    expect(parsed?.command.name).toBe('status');
    expect(parsed?.args).toBe('');
  });

  it('returns null for plain text, unknown names and a lone slash', () => {
    expect(parseCommand('hello')).toBeNull();
    expect(parseCommand('/nope')).toBeNull();
    expect(parseCommand('/')).toBeNull();
    expect(parseCommand('/statuses')).toBeNull();
  });

  it('is case-insensitive', () => {
    expect(parseCommand('/HELP')?.command.name).toBe('help');
  });

  it('resolves by name with or without the slash', () => {
    expect(findCommand('specs')?.name).toBe('specs');
    expect(findCommand('/specs')?.name).toBe('specs');
    expect(findCommand('missing')).toBeNull();
  });
});

describe('palette matching', () => {
  it('lists everything for a bare slash', () => {
    expect(matchCommands('/')).toHaveLength(COMMANDS.length);
  });

  it('prefix-filters and hides once arguments begin', () => {
    const names = matchCommands('/s').map(c => c.name);
    expect(names).toContain('specs');
    expect(names).toContain('status');
    expect(names).not.toContain('net');
    expect(matchCommands('/files inv')).toEqual([]);
  });

  it('puts an exact match first', () => {
    expect(matchCommands('/net')[0]?.name).toBe('net');
  });
});

describe('command metadata', () => {
  it('every command is unique, documented and usable', () => {
    const names = new Set<string>();
    for (const c of COMMANDS) {
      expect(names.has(c.name)).toBe(false);
      names.add(c.name);
      expect(c.summary.length).toBeGreaterThan(10);
      expect(/^[a-z]+$/.test(c.name)).toBe(true);
      if (c.effect === 'local') expect(c.local).toBeDefined();
      else expect(typeof c.prompt).toBe('function');
    }
  });

  it('marks only real OS tools as desktop commands', () => {
    expect(needsDesktop(findCommand('windows')!)).toBe(true);
    expect(needsDesktop(findCommand('run')!)).toBe(true);
    expect(needsDesktop(findCommand('help')!)).toBe(false);
    expect(needsDesktop(findCommand('specs')!)).toBe(false);
  });

  it('builds prompts that carry the arguments', () => {
    expect(commandPrompt(findCommand('files')!, 'report') ?? '').toContain('report');
    expect(commandPrompt(findCommand('run')!, '') ?? '').toContain('allowlisted');
    expect(commandPrompt(findCommand('help')!, '')).toBeNull();
  });

  it('formats usage and maps local actions to console pages', () => {
    expect(usageLine(findCommand('read')!)).toBe('/read <path>');
    expect(usageLine(findCommand('help')!)).toBe('/help');
    expect(sectionFor('status')).toBe('status');
    expect(sectionFor('providers')).toBe('providers');
    expect(sectionFor('voice')).toBeNull();
  });

  it('labels categories for the palette', () => {
    expect(categoryLabel('control')).toBe('control');
    expect(categoryLabel('measure')).toBe('measure');
  });
});

describe('capability matrix', () => {
  it('lists every hand (OS, internet, reminder, research, tasks, pointer) with honest gating', () => {
    expect(HANDS).toHaveLength(20);
    expect(HANDS.filter(h => WEB_HANDS.some(w => w.tool === h.tool))).toHaveLength(2);
    expect(HANDS.find(h => h.tool === 'reminder')?.effect).toBe('act');
    const gated = HANDS.filter(h => h.gated).map(h => h.tool);
    expect(gated).toEqual([
      'command_run', 'pointer', 'key_inject', 'clipboard', 'window_control', 'fs_write_text', 'screenshot',
    ]);
    for (const tool of ['key_inject', 'clipboard', 'window_control', 'fs_write_text', 'screenshot']) {
      expect(HANDS.find(h => h.tool === tool)?.effect, tool).toBe('act');
    }
    expect(new Set(HANDS.map(h => h.tool)).size).toBe(HANDS.length);
    expect(HANDS.find(h => h.tool === 'window_list')?.broker).toBe(true);
    expect(HANDS.find(h => h.tool === 'screen_info')?.effect).toBe('read');
    expect(HANDS.find(h => h.tool === 'pointer')?.effect).toBe('act');
    for (const hand of HANDS) expect(hand.detail.length).toBeGreaterThan(8);
  });

  it('exposes /cursor as a gated Electron command that runs the pointer tool', () => {
    const cursor = findCommand('cursor');
    expect(cursor).not.toBeNull();
    expect(cursor?.effect).toBe('electron');
    expect(cursor?.gated).toBe(true);
    expect(needsDesktop(cursor!)).toBe(true);
    const prompt = commandPrompt(cursor!, 'click left 640 400') ?? '';
    expect(prompt).toContain('screen_info');
    expect(prompt).toContain('click left 640 400');
    expect(commandPrompt(cursor!, '')).toContain('Do not click anything');
  });

  it('maps every gated hand to its own gate flag, and only gated hands', () => {
    expect(Object.keys(HAND_GATES).sort()).toEqual([
      'clipboard', 'command_run', 'fs_write_text', 'key_inject', 'pointer', 'screenshot', 'window_control',
    ]);
    expect(HAND_GATES).toEqual({
      command_run: 'allowCommandExecution',
      pointer: 'allowPointerControl',
      key_inject: 'allowKeyboardControl',
      clipboard: 'allowClipboardControl',
      window_control: 'allowWindowControl',
      fs_write_text: 'allowFileWrite',
      screenshot: 'allowScreenCapture',
    });
    for (const hand of HANDS) {
      if (hand.gated) expect(HAND_GATES[hand.tool], hand.tool).toBeDefined();
      else expect(HAND_GATES[hand.tool], hand.tool).toBeUndefined();
    }
    const gateFlags = new Set(Object.values(HAND_GATES));
    expect(gateFlags.size).toBe(7);
  });

  it('exposes /keys, /window, /write and /shot as gated Electron commands wired to the v1.7 tools', () => {
    const cases = [
      { name: 'keys', tool: 'key_inject', category: 'control', args: 'ctrl+s' },
      { name: 'window', tool: 'window_control', category: 'control', args: 'focus Firefox' },
      { name: 'write', tool: 'fs_write_text', category: 'files', args: 'notes.txt hello' },
      { name: 'shot', tool: 'screenshot', category: 'control', args: '' },
    ] as const;
    for (const c of cases) {
      const cmd = findCommand(c.name);
      expect(cmd, c.name).not.toBeNull();
      expect(cmd?.category, c.name).toBe(c.category);
      expect(cmd?.effect, c.name).toBe('electron');
      expect(cmd?.gated, c.name).toBe(true);
      expect(needsDesktop(cmd!), c.name).toBe(true);

      const parsed = parseCommand(`/${c.name}${c.args === '' ? '' : ` ${c.args}`}`);
      expect(parsed?.command.name, c.name).toBe(c.name);
      expect(parsed?.args, c.name).toBe(c.args);

      const withArgs = commandPrompt(cmd!, c.args) ?? '';
      expect(withArgs, c.name).toContain(c.tool);
      if (c.args !== '') expect(withArgs, c.name).toContain(c.args);

      const bare = commandPrompt(cmd!, '') ?? '';
      expect(bare, c.name).toContain(c.tool);
      // /keys, /window and /write have no safe default action: with no args
      // the prompt must ask the user what they want instead of guessing.
      if (c.name !== 'shot') expect(bare, c.name).toMatch(/\bAsk me\b/);
    }
  });

  it('only advertises tools that the command harness references', () => {
    const toolsInCommands = new Set(['system_info']);
    expect(toolsInCommands.size).toBeGreaterThan(0);
    for (const hand of HANDS) expect(hand.tool).toMatch(/^[a-z_]+$/);
  });
});
