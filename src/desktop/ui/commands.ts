// The harness: every instruction Fairy can take, in one typed list.
//
// Two audiences share this file:
//   • the composer palette — typing "/" lists what is available, and
//   • the Status page — a capability matrix that states, per hand, whether it
//     is live in this shell or needs the Electron process.
//
// Effects are explicit:
//   'local'    the UI performs it (open a page, clear the log, pin location)
//   'model'    it becomes a directive the model answers from measured context
//   'electron' the model must call a real OS tool, which only exists in the
//              packaged app. The preview refuses rather than pretending.
import type { ConsoleSection } from './types.js';

export type CommandCategory = 'session' | 'measure' | 'files' | 'network' | 'control';
export type CommandEffect = 'local' | 'model' | 'electron';
export type LocalAction =
  | 'status'
  | 'providers'
  | 'help'
  | 'clear'
  | 'voice'
  | 'pin'
  | 'where'
  | 'time'
  | 'search'
  | 'readurl'
  | 'remember'
  | 'memory'
  | 'forget'
  | 'browse'
  | 'tasks'
  | 'tests';

export interface CommandSpec {
  /** Typed after the slash. */
  name: string;
  /** Argument hint shown in the palette, without angle brackets. */
  args?: string;
  summary: string;
  category: CommandCategory;
  effect: CommandEffect;
  /** Local UI action, required when effect is 'local'. */
  local?: LocalAction;
  /** Model directive, required when effect is 'model' or 'electron'. */
  prompt?: (args: string) => string;
  /** True when the Electron command gate must be armed first. */
  gated?: boolean;
  /** Local action needs the preview HTTP bridge (/api), not the desktop app. */
  previewOnly?: boolean;
}

export const COMMANDS: CommandSpec[] = [
  {
    name: 'help',
    summary: 'List every command, with usage.',
    category: 'session',
    effect: 'local',
    local: 'help',
  },
  {
    name: 'status',
    summary: 'Open operational status and Master’s gates.',
    category: 'session',
    effect: 'local',
    local: 'status',
  },
  {
    name: 'providers',
    summary: 'Open model routes: endpoints, keys, pool.',
    category: 'session',
    effect: 'local',
    local: 'providers',
  },
  {
    name: 'clear',
    summary: 'Close this transcript and start a clean one.',
    category: 'session',
    effect: 'local',
    local: 'clear',
  },
  {
    name: 'voice',
    summary: 'Toggle spoken replies for this session.',
    category: 'session',
    effect: 'local',
    local: 'voice',
  },
  {
    name: 'where',
    args: '—',
    summary: 'Report the measured place, fix source and coordinates.',
    category: 'measure',
    effect: 'local',
    local: 'where',
  },
  {
    name: 'pin',
    summary: 'Re-measure location; asks the device for its real position.',
    category: 'measure',
    effect: 'local',
    local: 'pin',
  },
  {
    name: 'time',
    summary: 'Report local time, timezone and locale.',
    category: 'measure',
    effect: 'local',
    local: 'time',
  },
  {
    name: 'specs',
    summary: 'Full device readout: OS, CPU, memory, GPU, displays.',
    category: 'measure',
    effect: 'model',
    prompt: () => 'Give me the full system readout, Fairy: OS, CPU, memory, GPU, display, power, uptime. Measured values only.',
  },
  {
    name: 'caps',
    summary: 'What Fairy can actually do on this machine, and what is gated.',
    category: 'measure',
    effect: 'model',
    prompt: () => 'List what you can do on this machine right now, exactly as wired: reads, acts, and what the command gate blocks. No embellishment.',
  },
  {
    name: 'windows',
    summary: 'Enumerate open windows through the native broker.',
    category: 'control',
    effect: 'electron',
    prompt: () => 'Sweep the open windows on this machine and report titles and owning processes.',
  },
  {
    name: 'files',
    args: 'query',
    summary: 'Search your home directory by file name.',
    category: 'files',
    effect: 'electron',
    prompt: (args) => args.trim() === ''
      ? 'Search my home directory for files, and tell me what you find.'
      : `Search my home directory for files matching "${args.trim()}".`,
  },
  {
    name: 'read',
    args: 'path',
    summary: 'Read a text file under your home directory.',
    category: 'files',
    effect: 'electron',
    prompt: (args) => args.trim() === ''
      ? 'Ask me which file to read, then read it.'
      : `Read the text file at ${args.trim()} and summarise it.`,
  },
  {
    name: 'net',
    args: 'host',
    summary: 'Probe interfaces, DNS and TCP latency.',
    category: 'network',
    effect: 'electron',
    prompt: (args) => args.trim() === ''
      ? 'Run network diagnostics: interfaces, DNS and TCP latency.'
      : `Run network diagnostics against ${args.trim()}: resolution and TCP latency.`,
  },
  {
    name: 'open',
    args: 'url or path',
    summary: 'Open a URL or a file in its default application.',
    category: 'control',
    effect: 'electron',
    prompt: (args) => args.trim() === ''
      ? 'Ask me what to open.'
      : `Open ${args.trim()} for me.`,
  },
  {
    name: 'run',
    args: 'command',
    summary: 'Run one allowlisted diagnostic — needs the gate armed.',
    category: 'control',
    effect: 'electron',
    gated: true,
    prompt: (args) => args.trim() === ''
      ? 'List the allowlisted diagnostic commands you can run.'
      : `Run the allowlisted diagnostic: ${args.trim()}.`,
  },
  {
    name: 'cursor',
    args: 'move x y · click [left|right|middle] x y',
    summary: 'Move or click the real mouse pointer — needs pointer control armed.',
    category: 'control',
    effect: 'electron',
    gated: true,
    prompt: (args) => {
      const a = args.trim();
      if (a === '') {
        return 'Show me the pointer in action: call screen_info first, then use the pointer tool to glide the cursor to the centre of the primary display. Do not click anything.';
      }
      return `Using the pointer tool (call screen_info first if you need the display layout or cursor position): ${a}. Move the real cursor there, or click at the position I named, and report the outcome verbatim.`;
    },
  },
  {
    name: 'keys',
    args: 'text · ctrl+s',
    summary: 'Type text or press a key combination in the focused window — needs keyboard control armed.',
    category: 'control',
    effect: 'electron',
    gated: true,
    prompt: (args) => {
      const a = args.trim();
      if (a === '') {
        return 'Ask me what to type or which key combination to press, then use the key_inject tool.';
      }
      return `Using the key_inject tool: if "${a}" is a key combination (such as ctrl+s, enter or alt+tab), press it with action:"key"; otherwise type it literally with action:"type". Report the outcome verbatim.`;
    },
  },
  {
    name: 'window',
    args: 'focus · minimize · maximize · restore title',
    summary: 'Focus, minimize, maximize or restore a window — needs window control armed.',
    category: 'control',
    effect: 'electron',
    gated: true,
    prompt: (args) => {
      const a = args.trim();
      if (a === '') {
        return 'Ask me which window and what to do with it (focus, minimize, maximize or restore), then use the window_control tool.';
      }
      return `Using the window_control tool (titleContains/process as needed): ${a}. Report the matched window title or the error verbatim.`;
    },
  },
  {
    name: 'write',
    args: 'path text',
    summary: 'Write a text file under home — needs file writing armed and overwrite:true to replace.',
    category: 'files',
    effect: 'electron',
    gated: true,
    prompt: (args) => {
      const a = args.trim();
      if (a === '') return 'Ask me which file under my home directory to write and what text it should contain, then use the fs_write_text tool.';
      return `Using the fs_write_text tool, write the text I specify to ${a} (the first token is the path; the rest is content). If the file exists, ask before passing overwrite:true. Report the returned path and byte count.`;
    },
  },
  {
    name: 'shot',
    summary: 'Capture the primary display to a PNG under home/Fairy/screenshots — needs screen capture armed.',
    category: 'control',
    effect: 'electron',
    gated: true,
    prompt: () => 'Use the screenshot tool to capture the primary display, then report the saved path, dimensions and byte size verbatim. Do not claim to see the image.',
  },
  {
    name: 'search',
    args: 'query',
    summary: 'Search the live web now and show the raw, dated results.',
    category: 'network',
    effect: 'local',
    local: 'search',
    previewOnly: true,
    prompt: (args) => args.trim() === ''
      ? 'Search the web for something useful and tell me what you find.'
      : `Search the web for "${args.trim()}" and report what you find, with publisher and date.`,
  },
  {
    name: 'page',
    args: 'url',
    summary: 'Fetch one public page and show its readable text.',
    category: 'files',
    effect: 'local',
    local: 'readurl',
    previewOnly: true,
    prompt: (args) => args.trim() === ''
      ? 'Ask me which URL to read.'
      : `Read ${args.trim()} and summarise it, quoting the source.`,
  },
  {
    name: 'remember',
    args: 'fact',
    summary: 'Store a fact that survives restarts on this device.',
    category: 'session',
    effect: 'local',
    local: 'remember',
  },
  {
    name: 'memory',
    summary: 'Show what is remembered, and how much transcript is stored.',
    category: 'session',
    effect: 'local',
    local: 'memory',
  },
  {
    name: 'forget',
    summary: 'Erase remembered facts (the transcript is untouched).',
    category: 'session',
    effect: 'local',
    local: 'forget',
  },
  {
    name: 'remind',
    args: '22:00 dentist',
    summary: 'Set a durable reminder that fires as a notification',
    category: 'session',
    effect: 'model',
    prompt: (args) => args.trim() === ''
      ? 'Ask me what to remind you about and when.'
      : `Set a reminder: ${args.trim()}. Work out the absolute time from my current time and confirm when it will fire.`,
  },
  {
    name: 'reminders',
    summary: 'List pending reminders',
    category: 'session',
    effect: 'model',
    prompt: () => 'List my pending reminders with their local times.',
  },
  {
    name: 'browse',
    args: 'example.com',
    summary: "Open Fairy's reader on a page and show where she clicks",
    category: 'network',
    effect: 'local',
    local: 'browse',
  },
  {
    name: 'tasks',
    summary: 'Open the task queue',
    category: 'session',
    effect: 'local',
    local: 'tasks',
  },
  {
    name: 'test',
    summary: "Testing zone: run real self-checks on Fairy's hands",
    category: 'session',
    effect: 'local',
    local: 'tests',
  },
  {
    name: 'research',
    args: 'fusion energy startups',
    summary: 'Deep research: three angles, pages read, sources cited',
    category: 'network',
    effect: 'model',
    prompt: (args) => args.trim() === ''
      ? 'Ask me what to research in depth.'
      : `Research this properly with the research tool: ${args.trim()}. Then summarise with sources.`,
  },
  {
    name: 'next',
    summary: 'Summarise where we are and give the next optimal move.',
    category: 'session',
    effect: 'model',
    prompt: () => 'Summarize where we left off and give me the next optimal move.',
  },
];

/** A hand: one real OS capability, and what it needs to work. */
export interface Hand {
  tool: string;
  label: string;
  effect: 'read' | 'act';
  detail: string;
  gated?: boolean;
  broker?: boolean;
}

export const WEB_HANDS: Hand[] = [
  { tool: 'web_search', label: 'Web search', effect: 'read', detail: 'live news + encyclopedia results, dated' },
  { tool: 'web_fetch', label: 'Page read', effect: 'read', detail: 'public http(s) pages reduced to text' },
];

export const HANDS: Hand[] = [
  { tool: 'web_search', label: 'Web search', effect: 'read', detail: 'live news + encyclopedia results, dated' },
  { tool: 'web_fetch', label: 'Page read', effect: 'read', detail: 'public http(s) pages reduced to text' },
  { tool: 'reminder', label: 'Reminders', effect: 'act', detail: 'durable, fires as an OS notification' },
  { tool: 'research', label: 'Deep research', effect: 'read', detail: 'three angles, pages read, sources cited' },
  { tool: 'task', label: 'Task queue', effect: 'act', detail: 'durable, run one at a time' },
  { tool: 'system_info', label: 'System readout', effect: 'read', detail: 'OS, CPU, memory, uptime, identity' },
  { tool: 'power_status', label: 'Power readout', effect: 'read', detail: 'battery presence, charge, charging state' },
  { tool: 'window_list', label: 'Window sweep', effect: 'read', detail: 'titles and owning processes', broker: true },
  { tool: 'fs_search', label: 'File search', effect: 'read', detail: 'name search under home, credential paths withheld' },
  { tool: 'fs_read_text', label: 'File read', effect: 'read', detail: 'UTF-8 text up to 32 KB under home' },
  { tool: 'net_diagnostics', label: 'Network probe', effect: 'read', detail: 'interfaces, DNS, TCP 443/80 latency' },
  { tool: 'screen_info', label: 'Screen readout', effect: 'read', detail: 'displays, DIP bounds, cursor position, pointer availability' },
  { tool: 'shell_open', label: 'Open target', effect: 'act', detail: 'http(s) URL or a file under home' },
  { tool: 'command_run', label: 'Command run', effect: 'act', detail: 'allowlisted diagnostics only', gated: true },
  { tool: 'pointer', label: 'Desktop pointer', effect: 'act', detail: 'real cursor move and click, marked by a visible Fairy cursor', gated: true },
  { tool: 'key_inject', label: 'Keyboard control', effect: 'act', detail: 'type text and press key combinations in the focused window', gated: true },
  { tool: 'clipboard', label: 'Clipboard', effect: 'act', detail: 'read or replace clipboard text', gated: true },
  { tool: 'window_control', label: 'Window control', effect: 'act', detail: 'focus, minimize, maximize or restore a window by title/process', gated: true },
  { tool: 'fs_write_text', label: 'File write', effect: 'act', detail: 'write or append UTF-8 text under home, overwrite-guarded', gated: true },
  { tool: 'screenshot', label: 'Screen capture', effect: 'act', detail: 'capture the primary display to a PNG under home/Fairy/screenshots', gated: true },
];

/** Which toggle arms a hand; true = always available. */
export type HandGate = 'allowCommandExecution' | 'allowPointerControl' | 'allowKeyboardControl' | 'allowClipboardControl' | 'allowWindowControl' | 'allowFileWrite' | 'allowScreenCapture';

export const HAND_GATES: Record<string, HandGate> = {
  command_run: 'allowCommandExecution',
  pointer: 'allowPointerControl',
  key_inject: 'allowKeyboardControl',
  clipboard: 'allowClipboardControl',
  window_control: 'allowWindowControl',
  fs_write_text: 'allowFileWrite',
  screenshot: 'allowScreenCapture',
};

const BY_NAME = new Map(COMMANDS.map(c => [c.name, c]));

export function findCommand(name: string): CommandSpec | null {
  return BY_NAME.get(name.trim().replace(/^\//, '').toLowerCase()) ?? null;
}

export interface ParsedCommand {
  command: CommandSpec;
  args: string;
  raw: string;
}

/** Parse "/name rest" into a known command. Unknown names return null. */
export function parseCommand(input: string): ParsedCommand | null {
  const text = input.trim();
  if (!text.startsWith('/')) return null;
  const withoutSlash = text.slice(1);
  const match = withoutSlash.match(/^(\S+)(?:\s+([\s\S]*))?$/);
  if (match === null) return null;
  const command = findCommand(match[1] ?? '');
  if (command === null) return null;
  return { command, args: (match[2] ?? '').trim(), raw: text };
}

/** Palette filter for the text currently in the composer. */
export function matchCommands(input: string): CommandSpec[] {
  const text = input.startsWith('/') ? input.slice(1) : input;
  if (text.includes(' ')) return [];
  const needle = text.toLowerCase();
  if (needle === '') return COMMANDS;
  return COMMANDS
    .filter(c => c.name.startsWith(needle))
    .sort((a, b) => Number(b.name === needle) - Number(a.name === needle) || a.name.localeCompare(b.name));
}

/** Whether a command needs the packaged Electron process. */
export function needsDesktop(command: CommandSpec): boolean {
  return command.effect === 'electron';
}

/** The prompt handed to the model for a command, with its arguments. */
export function commandPrompt(command: CommandSpec, args: string): string | null {
  return command.prompt ? command.prompt(args) : null;
}

/** Short usage line, e.g. "/files <query>". */
export function usageLine(command: CommandSpec): string {
  return command.args === undefined ? `/${command.name}` : `/${command.name} <${command.args}>`;
}

/** Category label used by the palette and the help transcript. */
export function categoryLabel(category: CommandCategory): string {
  switch (category) {
    case 'session': return 'session';
    case 'measure': return 'measure';
    case 'files': return 'files';
    case 'network': return 'network';
    case 'control': return 'control';
  }
}

/** Which console page a local action belongs to, if any. */
export function sectionFor(action: LocalAction): ConsoleSection | null {
  if (action === 'status') return 'status';
  if (action === 'providers') return 'providers';
  if (action === 'tests') return 'tests';
  return null;
}
