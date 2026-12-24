// Fairy's hands — the device tool layer (main process only).
//
// A Type-III general-purpose intelligence that cannot touch its own machine is
// a chat toy. This module gives Fairy REAL capabilities against the device she
// lives on, each one a named tool the model can call:
//
//   read: system_info, power_status, window_list, fs_search, fs_read_text,
//         net_diagnostics, screen_info
//   act:  shell_open, command_run (behind Master's explicit toggle),
//         pointer (v1.6 — behind Master's separate pointer-control toggle)
//
// Privacy model: tool results may reach the cloud provider as tool messages.
// They are therefore 'internal' scope data and only flow to providers whose
// allowedDataScopes include 'internal' (the existing gateway policy). Anything
// that looks like credential material is withheld from the model entirely —
// over-blocking reads is the safe direction; Fairy is protective of Master.
//
// The registry is electron-free with every side effect injected (SystemDeps),
// so the whole layer is unit-testable under plain Node.
import { promises as fsp } from 'node:fs';
import * as os from 'node:os';
import type { LocationFix } from './location.js';
import { systemTimezone } from './location.js';
import path from 'node:path';
import type { CloudToolSpec } from '../providers/cloud.js';
import {
  parsePointerButton,
  type PointerActionOutcome,
  type PointerButton,
  type PointerInfo,
} from './pointer.js';

// ── Types ───────────────────────────────────────────────────────────────────

export type ToolRisk = 'read' | 'act';

export interface ToolSpec {
  name: string;
  /** Short human label for the UI activity chip. */
  label: string;
  description: string;
  /** JSON Schema for the parameters object (OpenAI function format). */
  parameters: Record<string, unknown>;
  risk: ToolRisk;
}

export interface ToolExecContext {
  /** Master's toggle — command_run refuses (with a correction hint) when off. */
  allowCommandExecution: boolean;
  /** Master's separate toggle (v1.6) — pointer refuses when off. */
  allowPointerControl: boolean;
}

export interface ToolExecResult {
  ok: boolean;
  /** JSON-encoded payload — returned to the model verbatim as the tool message. */
  json: string;
  /** One-line summary for the activity chip; capped, never contains file contents. */
  summary: string;
  durationMs: number;
}

export interface BatteryStatus {
  hasBattery: boolean;
  isCharging: boolean;
  percent: number;
}

export interface WindowInfo {
  handle: number;
  title: string;
  process: string;
}

export interface SystemDeps {
  versions(): { node: string; electron: string; chrome: string };
  battery(): BatteryStatus | null;
  displays(): { width: number; height: number }[];
  openExternal(url: string): Promise<void>;
  /** Resolves with '' on success or an error description (mirrors shell.openPath). */
  openPath(p: string): Promise<string>;
  /** Windows enumeration through the native broker; null when the broker is offline. */
  brokerWindows(): Promise<WindowInfo[] | null>;
  /** Measures a TCP connect in ms; rejects on failure/timeout. */
  tcpConnect(host: string, port: number, timeoutMs: number): Promise<number>;
  dnsResolve(host: string): Promise<string[]>;
  spawn(
    command: string,
    args: string[],
    opts: { timeoutMs: number; cwd: string; env: NodeJS.ProcessEnv },
  ): Promise<{ code: number; stdout: string; stderr: string; timedOut: boolean }>;
  /** Absolute roots Fairy may read/open within (default: Master's home). */
  roots(): string[];
  /** Live web search; resolves to the evidence block (see system/web.ts). */
  webSearch(query: string): Promise<string>;
  /** Read one public page; resolves to a labelled text extract. */
  webFetch(url: string): Promise<string>;
  /** Multi-source research (v1.3): three angles plus the pages that survive. */
  research(question: string): Promise<string>;
  /** Durable task queue (v1.3). */
  tasks: {
    add(title: string, detail: string): { id: number };
    list(): { id: number; title: string; status: string }[];
    requeue(id: number): boolean;
  };
  /** Durable reminders (v1.2). Injected so the tool layer stays storage-free. */
  reminders: {
    add(text: string, dueAt: number): { id: number; dueAt: number };
    pending(): { id: number; text: string; dueAt: number }[];
    cancel(id: number): boolean;
  };
  /**
   * Desktop pointer (v1.6). Electron-free by injection: the main process
   * provides screen geometry + the native injector; the tool layer only gates
   * and validates. Coordinates are screen DIPs.
   */
  pointer: {
    info(): Promise<PointerInfo>;
    move(x: number, y: number): Promise<PointerActionOutcome>;
    click(x: number, y: number, button: PointerButton, count: number): Promise<PointerActionOutcome>;
  };
  now(): number;
}

// ── Safety: credential material is never handed to the model ────────────────

const SENSITIVE_PATH_FRAGMENTS = [
  '/.ssh/', '/.aws/', '/.gnupg/', '/.kube/', '/.docker/',
  '/.config/fairy', '/.config/gnome-keyring', '/.gnome/keyring',
  'keychain', '.kdbx', 'ntuser.dat',
];
const SENSITIVE_FILE_PATTERN =
  /^(id_[\w.-]+|[\w.-]*_rsa[\w.-]*|[\w.-]*\.pem|[\w.-]*\.key|[\w.-]*\.p12|[\w.-]*\.pfx|[\w.-]*\.crt|[\w.-]*\.kdbx|authorized_keys[\w.-]*|known_hosts[\w.-]*|[\w.-]*credentials[\w.-]*|[\w.-]*secret[\w.-]*|[\w.-]*token[\w.-]*|[\w.-]*password[\w.-]*|\.env[\w.-]*)$/i;

/** Defense in depth: true when a path looks like credential/secret material. */
export function isSensitivePath(p: string): boolean {
  const norm = p.replaceAll('\\', '/');
  const lower = norm.toLowerCase();
  for (const frag of SENSITIVE_PATH_FRAGMENTS) {
    if (lower.includes(frag)) return true;
  }
  const base = path.basename(norm);
  if (base.length > 0 && SENSITIVE_FILE_PATTERN.test(base)) return true;
  return false;
}

// ── Safety: command allowlist (spawned WITHOUT a shell, argv array only) ────

const COMMAND_ALLOWLIST: Record<string, { maxArgs: number }> = {
  whoami: { maxArgs: 0 },
  hostname: { maxArgs: 0 },
  ver: { maxArgs: 0 },
  uname: { maxArgs: 2 },
  systeminfo: { maxArgs: 0 },
  tasklist: { maxArgs: 2 },
  ps: { maxArgs: 3 },
  ipconfig: { maxArgs: 1 },
  ifconfig: { maxArgs: 1 },
  ping: { maxArgs: 4 },
  df: { maxArgs: 2 },
  ls: { maxArgs: 2 },
  dir: { maxArgs: 2 },
};
/** Each argument must match this — structurally no shell metacharacters can pass. */
const COMMAND_ARG_PATTERN = /^[\w.:/\\=-]{1,64}$/;

// ── Caps ────────────────────────────────────────────────────────────────────

const MAX_TOOL_JSON_CHARS = 6_000;
const FS_SEARCH_MAX_RESULTS = 25;
const FS_SEARCH_MAX_VISIT = 4_000;
const FS_SEARCH_DEPTH = 6;
const FS_SEARCH_BUDGET_MS = 1_500;
const FS_READ_MAX_BYTES = 32_768;
const NET_CONNECT_TIMEOUT_MS = 3_000;
const COMMAND_TIMEOUT_MS = 10_000;
const COMMAND_OUTPUT_CAP = 8_192;
const WINDOW_LIST_CAP = 32;

function capString(s: string, max: number): string {
  return s.length <= max ? s : s.slice(0, max) + `…(+${s.length - max} chars)`;
}

function result(ok: boolean, payload: unknown, summary: string, startedMs: number): ToolExecResult {
  return {
    ok,
    json: capString(JSON.stringify(payload), MAX_TOOL_JSON_CHARS),
    summary: capString(summary, 160),
    durationMs: Math.max(0, Math.round(startedMs >= 0 ? Date.now() - startedMs : 0)),
  };
}

function err(payload: Record<string, unknown>, summary: string, startedMs: number): ToolExecResult {
  return result(false, payload, summary, startedMs);
}

// ── Tool specs (descriptions are written FOR the model, in Fairy's dossier) ─

const SPECS: ToolSpec[] = [
  {
    name: 'system_info',
    label: 'system readout',
    risk: 'read',
    description:
      'Read the real hardware and runtime identity of this device: OS, architecture, ' +
      'hostname, CPU model and core count, memory totals, uptime, current user, and ' +
      'runtime versions. Use this instead of guessing when Master asks about the machine.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'power_status',
    label: 'power readout',
    risk: 'read',
    description:
      'Battery and power state: whether a battery exists, charge percent, and whether ' +
      'it is charging. Report the numbers verbatim; the electricity bill is Master\'s problem.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'window_list',
    label: 'window sweep',
    risk: 'read',
    description:
      'Enumerate currently open top-level windows (title + owning process) through the ' +
      'native broker. Requires the H.D.D. link; returns available:false when it is offline.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'fs_search',
    label: 'file sweep',
    risk: 'read',
    description:
      'Search for files by name substring under Master\'s home directory (case-insensitive). ' +
      'Returns path, size, and modified time for up to 25 matches. Sensitive locations ' +
      '(.ssh, keychains, credential-like files) are excluded by policy.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'substring of the file name to match', minLength: 1, maxLength: 128 },
        subpath: { type: 'string', description: 'optional subdirectory of home to start from, e.g. "Documents"', maxLength: 128 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'fs_read_text',
    label: 'file read',
    risk: 'read',
    description:
      'Read a UTF-8 text file (up to 32KB) under Master\'s home directory. Binary files ' +
      'are refused; credential-like paths (.ssh, *.pem, keychains, .env) are withheld by policy.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'absolute path under home', minLength: 1, maxLength: 1024 },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'net_diagnostics',
    label: 'net probe',
    risk: 'read',
    description:
      'Network diagnostics: list active (non-internal) interfaces, resolve a hostname via DNS, ' +
      'and measure TCP connect latency to ports 443 and 80. No user data is transmitted — ' +
      'this only opens and closes connections.',
    parameters: {
      type: 'object',
      properties: {
        host: { type: 'string', description: 'hostname or IP to probe (default 1.1.1.1)', maxLength: 253 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'screen_info',
    label: 'screen readout',
    risk: 'read',
    description:
      'Read the display layout and pointer state before using the pointer tool: every display ' +
      '(id, label, bounds in screen DIPs with the origin at the primary display top-left, scale ' +
      'factor, primary flag), the current OS cursor position in the same DIP space, and whether ' +
      'desktop pointer control is actually available on this machine (with the reason when it is ' +
      'not). Coordinates can be negative on monitors placed left of or above the primary one.',
    parameters: { type: 'object', properties: {}, additionalProperties: false },
  },
  {
    name: 'shell_open',
    label: 'open target',
    risk: 'act',
    description:
      'Open a URL in Master\'s default browser (http/https only) or a file/folder under ' +
      'home in its default application. Journaled. Use when Master says "open …".',
    parameters: {
      type: 'object',
      properties: {
        target: { type: 'string', description: 'http(s) URL or absolute path under home', minLength: 1, maxLength: 2048 },
      },
      required: ['target'],
      additionalProperties: false,
    },
  },
  {
    name: 'command_run',
    label: 'command exec',
    risk: 'act',
    description:
      'Run one allowlisted diagnostic command (whoami, hostname, uname, systeminfo, tasklist, ' +
      'ps, ipconfig, ifconfig, ping, df, ls, dir, ver) with plain arguments — no shell. ' +
      'Requires Master to have enabled "Controlled command execution" in the Status tab; ' +
      'otherwise it refuses with instructions.',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'the allowlisted command name', minLength: 1, maxLength: 32 },
        args: { type: 'array', items: { type: 'string', maxLength: 64 }, description: 'plain arguments, no shell syntax', maxItems: 4 },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'pointer',
    label: 'desktop pointer',
    risk: 'act',
    description:
      'Move the real OS mouse cursor or click with it. A visible Fairy cursor glides to the target ' +
      'first, then the native helper injects the input. Coordinates are screen DIPs from screen_info ' +
      '(origin at the primary display top-left; negative on displays left of or above it); a point ' +
      'off the desktop is clamped to the nearest display and the result says so. Use action:"move" ' +
      'to hover and action:"click" to press a button (left default, right, middle; count 1-3 for ' +
      'double/triple click). Requires Master to have enabled "Desktop pointer control" in the Status ' +
      'tab; otherwise it refuses with instructions. If the result has ok:false, report the error ' +
      '(Wayland, Accessibility permission, no display) verbatim — nothing was clicked. Call ' +
      'screen_info first when you do not know the display layout or the current cursor position.',
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: ['move', 'click'], description: 'move the cursor, or click at the point' },
        x: { type: 'integer', minimum: -100000, maximum: 100000, description: 'horizontal screen DIP coordinate' },
        y: { type: 'integer', minimum: -100000, maximum: 100000, description: 'vertical screen DIP coordinate' },
        button: { type: 'string', enum: ['left', 'right', 'middle'], description: 'button for action:"click" (default left)' },
        count: { type: 'integer', minimum: 1, maximum: 3, description: 'click count for action:"click" (default 1)' },
      },
      required: ['action', 'x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'web_search',
    label: 'web search',
    risk: 'read',
    description:
      'Search the live internet for current or post-training facts. Returns recent news items ' +
      '(title, publisher, date, link) from Google News and encyclopedic matches from Wikipedia, ' +
      'stamped with the retrieval time. The query text leaves this machine to reach a public index. ' +
      'Use whenever the answer may have changed since your training data, then cite publisher and date.',
    parameters: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'search terms', minLength: 1, maxLength: 200 },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'web_fetch',
    label: 'page read',
    risk: 'read',
    description:
      'Fetch one public http(s) page and return its readable text with scripts and markup stripped ' +
      '(capped at roughly 6KB). Use after web_search to read a specific source, or on a URL Master named. ' +
      'Private, loopback and local destinations are refused.',
    parameters: {
      type: 'object',
      properties: {
        url: { type: 'string', description: 'absolute http(s) URL', minLength: 8, maxLength: 2000 },
      },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'reminder',
    label: 'reminder',
    risk: 'act',
    description:
      'Set, list or cancel a durable reminder. It survives restarts and fires as an operating-system ' +
      'notification even when the panel is closed, as long as Fairy is running. Use op:"set" with ' +
      'either inMinutes (relative) or at (absolute ISO-8601) and a short text. Resolve "in 20 minutes", ' +
      '"tomorrow at 9" or "at 18:30" into the right field yourself. Use op:"list" before claiming there ' +
      'are none, and op:"cancel" with the id from a list to remove one.',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['set', 'list', 'cancel'], description: 'operation' },
        text: { type: 'string', description: 'what to be reminded of (op:set)', maxLength: 280 },
        inMinutes: { type: 'number', description: 'minutes from now (op:set)', minimum: 1, maximum: 525600 },
        at: { type: 'string', description: 'absolute local ISO-8601 time, e.g. 2026-12-14T09:00 (op:set)' },
        id: { type: 'number', description: 'reminder id to cancel (op:cancel)' },
      },
      required: ['op'],
      additionalProperties: false,
    },
  },
  {
    name: 'research',
    label: 'deep research',
    risk: 'read',
    description:
      'Research a question across three angles: run this when a single web_search is not enough, or ' +
      'when Master asks to look into something properly. Returns dated news findings and readable ' +
      'extracts from the pages that survived, with sources. Slower than web_search (about six ' +
      'requests, a few seconds). After it, synthesise and cite; do not invent what the brief omits.',
    parameters: {
      type: 'object',
      properties: {
        question: { type: 'string', description: 'the question to research', minLength: 3, maxLength: 300 },
      },
      required: ['question'],
      additionalProperties: false,
    },
  },
  {
    name: 'task',
    label: 'task queue',
    risk: 'act',
    description:
      'Maintain the durable task queue Master can run one at a time. op:"add" records work for later, ' +
      'op:"list" shows the queue with statuses, op:"requeue" puts a failed or finished task back in line. ' +
      'Add tasks when Master describes multi-step work; never claim a queued task is done until it is.',
    parameters: {
      type: 'object',
      properties: {
        op: { type: 'string', enum: ['add', 'list', 'requeue'], description: 'operation' },
        title: { type: 'string', description: 'short task title (op:add)', maxLength: 200 },
        detail: { type: 'string', description: 'optional instructions (op:add)', maxLength: 2000 },
        id: { type: 'number', description: 'task id (op:requeue)' },
      },
      required: ['op'],
      additionalProperties: false,
    },
  },
];

// ── Registry ────────────────────────────────────────────────────────────────

/** OpenAI function-calling tool declarations for the configured specs. */
export function toolDeclarations(specs: ToolSpec[]): CloudToolSpec[] {
  return specs.map(s => ({
    type: 'function' as const,
    function: { name: s.name, description: s.description, parameters: s.parameters },
  }));
}

export class ToolRegistry {
  private readonly byName = new Map(SPECS.map(s => [s.name, s] as const));

  constructor(private readonly deps: SystemDeps) {}

  specs(): ToolSpec[] {
    return [...SPECS];
  }

  declarations(): CloudToolSpec[] {
    return toolDeclarations(this.specs());
  }

  /** Parse and validate `arguments` JSON for a spec; throws Error with a model-facing message. */
  private parseArgs(name: string, argsJson: string): Record<string, unknown> {
    let parsed: unknown;
    try {
      parsed = argsJson.trim().length === 0 ? {} : JSON.parse(argsJson);
    } catch {
      throw new Error(`arguments for '${name}' are not valid JSON`);
    }
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`arguments for '${name}' must be a JSON object`);
    }
    return parsed as Record<string, unknown>;
  }

  private str(a: Record<string, unknown>, key: string, maxLen: number): string {
    const v = a[key];
    if (typeof v !== 'string' || v.length === 0 || v.length > maxLen) {
      throw new Error(`'${key}' must be a non-empty string of at most ${maxLen} chars`);
    }
    if (v.includes('\0')) throw new Error(`'${key}' must not contain NUL bytes`);
    return v;
  }

  /** Strict integer argument within [min, max]; floats, strings and NaN are rejected. */
  private int(a: Record<string, unknown>, key: string, min: number, max: number): number {
    const v = a[key];
    if (typeof v !== 'number' || !Number.isFinite(v) || !Number.isInteger(v)) {
      throw new Error(`'${key}' must be an integer`);
    }
    if (v < min || v > max) throw new Error(`'${key}' must be between ${min} and ${max}`);
    return v;
  }

  /** Resolve a user-supplied path inside an allowed root; throws when it escapes or is sensitive. */
  private resolveInRoots(p: string): string {
    const roots = this.deps.roots();
    for (const root of roots) {
      const resolved = path.resolve(root, p);
      const rel = path.relative(root, resolved);
      const inside = rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
      if (inside) {
        if (isSensitivePath(resolved)) {
          throw new Error('path withheld: looks like credential material. Ask Master to provide it directly.');
        }
        return resolved;
      }
    }
    throw new Error(`path must stay inside: ${roots.join(', ')}`);
  }

  async execute(name: string, argsJson: string, ctx: ToolExecContext): Promise<ToolExecResult> {
    const started = Date.now();
    const spec = this.byName.get(name);
    if (!spec) {
      return err(
        { error: `unknown tool '${name}'`, available: this.specs().map(s => s.name) },
        `unknown tool '${name}'`,
        started,
      );
    }
    let args: Record<string, unknown>;
    try {
      args = this.parseArgs(name, argsJson);
    } catch (e) {
      return err({ error: e instanceof Error ? e.message : String(e) }, `${name}: bad arguments`, started);
    }
    try {
      switch (name) {
        case 'system_info': return await this.systemInfo(started);
        case 'power_status': return await this.powerStatus(started);
        case 'window_list': return await this.windowList(started);
        case 'fs_search': return await this.fsSearch(args, started);
        case 'fs_read_text': return await this.fsReadText(args, started);
        case 'net_diagnostics': return await this.netDiagnostics(args, started);
        case 'screen_info': return await this.screenInfo(started);
        case 'shell_open': return await this.shellOpen(args, started);
        case 'command_run': return await this.commandRun(args, ctx, started);
        case 'pointer': return await this.pointerTool(args, ctx, started);
        case 'web_search': return await this.webSearchTool(args, started);
        case 'web_fetch': return await this.webFetchTool(args, started);
        case 'reminder': return await this.reminderTool(args, started);
        case 'research': return await this.researchTool(args, started);
        case 'task': return await this.taskTool(args, started);
        default: throw new Error(`unhandled tool '${name}'`);
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      return err({ error: message }, `${name}: ${capString(message, 120)}`, started);
    }
  }

  // ── Executors ─────────────────────────────────────────────────────────────

  private async systemInfo(started: number): Promise<ToolExecResult> {
    const cpus = os.cpus();
    const info = {
      platform: process.platform,
      os: `${os.type()} ${os.release()}`,
      osVersion: os.version(),
      arch: process.arch,
      hostname: os.hostname(),
      user: os.userInfo().username,
      cpu: {
        model: (cpus[0]?.model ?? 'unknown').trim(),
        cores: cpus.length,
      },
      memory: {
        totalMb: Math.round(os.totalmem() / 1e6),
        freeMb: Math.round(os.freemem() / 1e6),
      },
      uptimeHours: +(os.uptime() / 3600).toFixed(2),
      loadAvg: os.loadavg().map(l => +l.toFixed(2)),
      runtime: this.deps.versions(),
    };
    return result(true, info, `${info.cpu.cores} cores · ${info.memory.totalMb}MB RAM · ${info.platform}`, started);
  }

  private async powerStatus(started: number): Promise<ToolExecResult> {
    const battery = this.deps.battery();
    if (!battery || !battery.hasBattery) {
      return result(
        true,
        { hasBattery: false, power: 'mains', note: 'No battery detected — workstation class. The electricity bill remains Master\'s.' },
        'no battery · mains power',
        started,
      );
    }
    if (!Number.isFinite(battery.percent) || battery.percent < 0) {
      return result(
        true,
        { hasBattery: true, percent: 'unknown', charging: battery.isCharging },
        `battery · level unknown · ${battery.isCharging ? 'charging' : 'discharging'}`,
        started,
      );
    }
    const pct = Math.round(Math.max(0, Math.min(100, battery.percent)));
    return result(
      true,
      { hasBattery: true, percent: pct, charging: battery.isCharging },
      `${pct}% · ${battery.isCharging ? 'charging' : 'discharging'}`,
      started,
    );
  }

  private async windowList(started: number): Promise<ToolExecResult> {
    const windows = await this.deps.brokerWindows();
    if (!windows) {
      return result(
        true,
        { available: false, reason: 'H.D.D. link (native broker) offline — window enumeration requires it.' },
        'H.D.D. link offline',
        started,
      );
    }
    const capped = windows.slice(0, WINDOW_LIST_CAP).map(w => ({ title: capString(w.title, 120), process: w.process }));
    return result(
      true,
      { available: true, count: windows.length, windows: capped },
      `${windows.length} window${windows.length === 1 ? '' : 's'} detected`,
      started,
    );
  }

  private async fsSearch(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const query = this.str(args, 'query', 128).toLowerCase();
    if (query.includes('/') || query.includes('\\')) throw new Error('query must be a file NAME substring, not a path');
    const roots = this.deps.roots();
    const root = roots[0];
    if (!root) throw new Error('no allowed roots configured');
    let base = root;
    if (typeof args.subpath === 'string' && args.subpath.length > 0) {
      if (args.subpath.includes('\0')) throw new Error('subpath must not contain NUL bytes');
      base = this.resolveInRoots(args.subpath);
    }
    const matches: { name: string; path: string; sizeBytes: number; modified: string }[] = [];
    let visited = 0;
    let truncated = false;
    const deadline = this.deps.now() + FS_SEARCH_BUDGET_MS;
    // Explicit stack BFS — bounded by depth, visited count and wall clock.
    const queue: { dir: string; depth: number }[] = [{ dir: base, depth: 0 }];
    while (queue.length > 0) {
      if (visited >= FS_SEARCH_MAX_VISIT || Date.now() > deadline) { truncated = true; break; }
      const { dir, depth } = queue.shift()!;
      let entries: import('node:fs').Dirent[];
      try {
        entries = await fsp.readdir(dir, { withFileTypes: true });
      } catch {
        continue; // unreadable dir — skip silently
      }
      for (const e of entries) {
        if (visited >= FS_SEARCH_MAX_VISIT) { truncated = true; break; }
        visited++;
        const full = path.join(dir, e.name);
        if (e.isDirectory()) {
          // dot-dirs and known-huge trees are not Fairy's business to crawl
          if (e.name.startsWith('.') || e.name === 'node_modules') continue;
          if (depth + 1 <= FS_SEARCH_DEPTH) queue.push({ dir: full, depth: depth + 1 });
          continue;
        }
        if (!e.name.toLowerCase().includes(query)) continue;
        if (isSensitivePath(full)) continue;
        try {
          const st = await fsp.stat(full);
          if (matches.length < FS_SEARCH_MAX_RESULTS) {
            matches.push({ name: e.name, path: full, sizeBytes: st.size, modified: st.mtime.toISOString() });
          } else {
            truncated = true;
          }
        } catch { /* raced away — skip */ }
      }
    }
    return result(
      true,
      { query, root: base, matches, truncated, note: truncated ? 'results partial — narrow the query or subpath' : 'complete' },
      `${matches.length} match${matches.length === 1 ? '' : 'es'} for “${query}”${truncated ? ' (partial)' : ''}`,
      started,
    );
  }

  private async fsReadText(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const raw = this.str(args, 'path', 1024);
    const resolved = this.resolveInRoots(raw);
    const st = await fsp.stat(resolved).catch(() => {
      throw new Error(`file not found: ${resolved}`);
    });
    if (!st.isFile()) throw new Error(`not a regular file: ${resolved}`);
    if (st.size > FS_READ_MAX_BYTES) {
      throw new Error(`file is ${st.size} bytes; cap is ${FS_READ_MAX_BYTES} — read a smaller file or use fs_search`);
    }
    const buf = await fsp.readFile(resolved);
    if (buf.length > FS_READ_MAX_BYTES) throw new Error('file exceeds read cap');
    const probe = buf.subarray(0, 1024);
    if (probe.includes(0)) throw new Error('refused: file looks binary (NUL bytes in header)');
    const text = buf.toString('utf8');
    return result(
      true,
      { path: resolved, bytes: buf.length, content: text },
      `${buf.length}B from ${path.basename(resolved)}`,
      started,
    );
  }

  private async netDiagnostics(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    let host = '1.1.1.1';
    if (typeof args.host === 'string' && args.host.length > 0) {
      host = this.str(args, 'host', 253);
      if (!/^[a-z0-9._:-]{1,253}$/i.test(host)) throw new Error('host must be a hostname or IP');
    }
    const ifaces = os.networkInterfaces();
    const active = Object.entries(ifaces)
      .filter(([, addrs]) => (addrs ?? []).some(a => !a.internal))
      .map(([name]) => name);
    const dns = await this.deps.dnsResolve(host)
      .then(addrs => ({ ok: true, addresses: addrs.slice(0, 4) }))
      .catch(e => ({ ok: false, error: e instanceof Error ? e.message : String(e) }));
    const probePort = async (port: number): Promise<Record<string, unknown>> => {
      try {
        const ms = await this.deps.tcpConnect(host, port, NET_CONNECT_TIMEOUT_MS);
        return { port, reachable: true, latencyMs: Math.round(ms) };
      } catch (e) {
        return { port, reachable: false, error: capString(e instanceof Error ? e.message : String(e), 120) };
      }
    };
    const tcp443 = await probePort(443);
    const tcp80 = await probePort(80);
    const payload: Record<string, unknown> = {
      host,
      interfaces: { count: active.length, names: active.slice(0, 8) },
      dns,
      tcp: [tcp443, tcp80],
    };
    const reach = [tcp443, tcp80].filter(t => t.reachable === true).length;
    return result(true, payload, `${active.length} iface(s) · dns ${dns.ok ? 'ok' : 'fail'} · ${reach}/2 ports reachable`, started);
  }

  private async shellOpen(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const target = this.str(args, 'target', 2048);
    if (/:\/\//.test(target)) {
      // anything with a URI scheme must be http(s) — file:, javascript:, ftp: are refused
      let u: URL;
      try {
        u = new URL(target);
      } catch {
        throw new Error('target is not a valid URL');
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`protocol '${u.protocol.replace(':', '')}' not allowed — http/https only`);
      await this.deps.openExternal(u.toString());
      return result(true, { opened: 'url', target: u.toString() }, `opened ${u.host}`, started);
    }
    const resolved = this.resolveInRoots(target);
    const openError = await this.deps.openPath(resolved);
    if (openError !== '') throw new Error(`openPath failed: ${openError}`);
    return result(true, { opened: 'path', target: resolved }, `opened ${path.basename(resolved) || resolved}`, started);
  }

  private async commandRun(
    args: Record<string, unknown>,
    ctx: ToolExecContext,
    started: number,
  ): Promise<ToolExecResult> {
    if (!ctx.allowCommandExecution) {
      return err(
        {
          error: 'command execution is disabled',
          hint: 'Master must enable “Controlled command execution” in the Status tab. Tell Master exactly that.',
        },
        'command exec disabled — needs Master\'s toggle',
        started,
      );
    }
    const command = this.str(args, 'command', 32);
    const entry = COMMAND_ALLOWLIST[command];
    if (!entry) {
      return err(
        { error: `command '${command}' is not allowlisted`, allowlist: Object.keys(COMMAND_ALLOWLIST) },
        `“${command}” not allowlisted`,
        started,
      );
    }
    const rawArgs = args.args;
    const cmdArgs = rawArgs === undefined ? [] : rawArgs;
    if (!Array.isArray(cmdArgs)) throw new Error('args must be an array of strings');
    if (cmdArgs.length > entry.maxArgs) {
      throw new Error(`'${command}' accepts at most ${entry.maxArgs} argument(s)`);
    }
    for (const a of cmdArgs) {
      if (typeof a !== 'string' || !COMMAND_ARG_PATTERN.test(a)) {
        throw new Error(`argument '${String(a)}' rejected — plain flags/values only, no shell syntax`);
      }
    }
    const roots = this.deps.roots();
    const env: NodeJS.ProcessEnv = {};
    for (const k of ['PATH', 'Path', 'HOME', 'LANG', 'TERM', 'SYSTEMROOT', 'SYSTEMDRIVE', 'COMSPEC', 'TEMP', 'TMP']) {
      const v = process.env[k];
      if (v !== undefined) env[k] = v;
    }
    const r = await this.deps.spawn(command, cmdArgs.map(String), {
      timeoutMs: COMMAND_TIMEOUT_MS,
      cwd: roots[0] ?? process.cwd(),
      env,
    });
    const payload = {
      command: `${command} ${cmdArgs.join(' ')}`.trim(),
      exitCode: r.code,
      timedOut: r.timedOut,
      stdout: capString(r.stdout, COMMAND_OUTPUT_CAP),
      stderr: capString(r.stderr, 1024),
    };
    return result(
      !r.timedOut && r.code === 0,
      payload,
      `exit ${r.code}${r.timedOut ? ' (timed out)' : ''} · ${capString(command, 40)}`,
      started,
    );
  }

  // ── Desktop pointer (v1.6) ────────────────────────────────────────────────

  private async screenInfo(started: number): Promise<ToolExecResult> {
    const info = await this.deps.pointer.info();
    const avail = info.availability;
    return result(
      true,
      {
        displays: info.displays,
        cursor: info.cursor,
        pointerControl: {
          available: avail.ok,
          backend: avail.backend,
          reason: avail.reason,
          detail: avail.detail,
        },
        coordinateSpace: 'screen DIPs; origin at the primary display top-left, negative on displays left of or above it',
      },
      `${info.displays.length} display${info.displays.length === 1 ? '' : 's'} · pointer ${avail.ok ? 'available' : 'unavailable'}`,
      started,
    );
  }

  private async pointerTool(
    args: Record<string, unknown>,
    ctx: ToolExecContext,
    started: number,
  ): Promise<ToolExecResult> {
    if (!ctx.allowPointerControl) {
      return err(
        {
          error: 'desktop pointer control is disabled',
          hint: 'Master must enable “Desktop pointer control” in the Status tab. Tell Master exactly that.',
        },
        'pointer disabled — needs Master\'s toggle',
        started,
      );
    }
    // Real mouse input is act-risk: reject any argument we do not understand
    // rather than quietly ignoring it, so a confused model cannot smuggle a
    // stray "shell"/"command" key alongside a click and believe it ran.
    const allowedKeys = new Set(['action', 'x', 'y', 'button', 'count']);
    for (const key of Object.keys(args)) {
      if (!allowedKeys.has(key)) throw new Error(`unexpected argument '${capString(key, 32)}' for pointer`);
    }
    const action = this.str(args, 'action', 8);
    if (action !== 'move' && action !== 'click') throw new Error("'action' must be 'move' or 'click'");
    const x = this.int(args, 'x', -100000, 100000);
    const y = this.int(args, 'y', -100000, 100000);
    let button: PointerButton = 'left';
    let count = 1;
    if (action === 'click') {
      if (args['button'] !== undefined) {
        const parsed = parsePointerButton(args['button']);
        if (parsed === null) throw new Error("'button' must be one of left, right, middle");
        button = parsed;
      }
      if (args['count'] !== undefined) count = this.int(args, 'count', 1, 3);
    }
    const outcome = action === 'click'
      ? await this.deps.pointer.click(x, y, button, count)
      : await this.deps.pointer.move(x, y);
    const where = `${outcome.x},${outcome.y}${outcome.clamped ? ' (clamped)' : ''}`;
    const summary = outcome.ok
      ? `${action}${action === 'click' ? ` ${button}${count > 1 ? ` ×${count}` : ''}` : ''} · ${where}`
      : `${action} failed · ${outcome.error ?? 'unknown error'}`;
    return result(outcome.ok, outcome, summary, started);
  }

  // ── Research + task queue ─────────────────────────────────────────────────

  private async researchTool(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const question = this.str(args, 'question', 300);
    const began = Date.now();
    const brief = await this.deps.research(question);
    return result(true, { question, elapsedMs: Date.now() - began, brief },
      `research · ${capString(question, 52)} · ${Math.round((Date.now() - began) / 1000)}s`, started);
  }

  private async taskTool(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const op = this.str(args, 'op', 12);
    if (op === 'add') {
      const title = this.str(args, 'title', 200);
      const detail = typeof args['detail'] === 'string' ? args['detail'].slice(0, 2000) : '';
      const created = this.deps.tasks.add(title, detail);
      return result(true, { id: created.id, title, queued: true }, `task #${created.id} · ${capString(title, 48)}`, started);
    }
    if (op === 'list') {
      const tasks = this.deps.tasks.list();
      return result(true, { count: tasks.length, tasks }, `tasks · ${tasks.length}`, started);
    }
    if (op === 'requeue') {
      const raw = args['id'];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error("op:'requeue' needs a numeric 'id'");
      const ok2 = this.deps.tasks.requeue(Math.trunc(raw));
      return result(ok2, { id: Math.trunc(raw), requeued: ok2 },
        ok2 ? `task #${Math.trunc(raw)} requeued` : `task #${Math.trunc(raw)} cannot be requeued`, started);
    }
    throw new Error(`unknown task op '${op}'`);
  }

  // ── Reminders ─────────────────────────────────────────────────────────────

  private async reminderTool(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const op = this.str(args, 'op', 12);
    if (op === 'set') {
      const text = this.str(args, 'text', 280);
      const now = this.deps.now();
      const inMinutes = args['inMinutes'];
      const at = args['at'];
      let dueAt: number;
      if (typeof inMinutes === 'number' && Number.isFinite(inMinutes)) {
        if (inMinutes < 1 || inMinutes > 525600) throw new Error("'inMinutes' must be between 1 and 525600");
        dueAt = now + Math.round(inMinutes * 60_000);
      } else if (typeof at === 'string' && at.trim() !== '') {
        const parsed = Date.parse(at);
        if (!Number.isFinite(parsed)) throw new Error("'at' is not a parseable ISO-8601 time");
        dueAt = parsed;
      } else {
        throw new Error("op:'set' needs 'inMinutes' or 'at'");
      }
      const created = this.deps.reminders.add(text, dueAt);
      return result(true, {
        id: created.id,
        text,
        dueAt: new Date(created.dueAt).toISOString(),
        inMinutes: Math.round((created.dueAt - now) / 60_000),
      }, `reminder #${created.id} · ${capString(text, 48)}`, started);
    }
    if (op === 'list') {
      const pending = this.deps.reminders.pending();
      return result(true, {
        count: pending.length,
        reminders: pending.map(r => ({ id: r.id, text: r.text, dueAt: new Date(r.dueAt).toISOString() })),
      }, `reminders · ${pending.length} pending`, started);
    }
    if (op === 'cancel') {
      const raw = args['id'];
      if (typeof raw !== 'number' || !Number.isFinite(raw)) throw new Error("op:'cancel' needs a numeric 'id'");
      const done = this.deps.reminders.cancel(Math.trunc(raw));
      return result(done, { id: Math.trunc(raw), cancelled: done },
        done ? `reminder #${Math.trunc(raw)} cancelled` : `no pending reminder #${Math.trunc(raw)}`, started);
    }
    throw new Error(`unknown reminder op '${op}'`);
  }

  // ── Internet ───────────────────────────────────────────────────────────────

  private async webSearchTool(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const query = this.str(args, 'query', 200);
    const startedAt = Date.now();
    const evidence = await this.deps.webSearch(query);
    return result(
      true,
      { query, retrievedAt: new Date(this.deps.now()).toISOString(), evidence },
      `web search · ${capString(query, 60)} · ${Date.now() - startedAt}ms`,
      started,
    );
  }

  private async webFetchTool(args: Record<string, unknown>, started: number): Promise<ToolExecResult> {
    const url = this.str(args, 'url', 2000);
    const startedAt = Date.now();
    const page = await this.deps.webFetch(url);
    return result(
      true,
      { url, retrievedAt: new Date(this.deps.now()).toISOString(), text: page },
      `page read · ${capString(url, 60)} · ${Date.now() - startedAt}ms`,
      started,
    );
  }
}

// ── HUD snapshot (real device readout for the Status tab) ───────────────────

export interface SystemSnapshot {
  platform: string;
  os: string;
  arch: string;
  hostname: string;
  user: string;
  cpuModel: string;
  cores: number;
  memoryTotalMb: number;
  memoryFreeMb: number;
  uptimeHours: number;
  battery: BatteryStatus | null;
  displays: { width: number; height: number }[];
  networkInterfaces: number;
  runtime: { node: string; electron: string; chrome: string };
  generatedAt: string;

  // ── Optional provenance / browser-only facts (v0.8) ─────────────────────
  /** 'electron' = measured by the main process; 'browser' = reported by the page. */
  source?: 'electron' | 'browser';
  /** Renderer string, when the platform exposes one (browser preview). */
  gpu?: string;
  screen?: { width: number; height: number; dpr: number };
  timezone?: string;
  locale?: string;
  /** True when memory is a browser-capped estimate, not an exact total. */
  memoryApproximate?: boolean;
  /** True when uptime is page/session time rather than OS uptime. */
  uptimeIsSession?: boolean;
  storageQuotaMb?: number;
  storageUsageMb?: number;
  connection?: string;
  /** Real-world place, with its provenance. Absent until measured. */
  location?: LocationFix;
}

export function buildSystemSnapshot(deps: SystemDeps): SystemSnapshot {
  const cpus = os.cpus();
  const ifaces = os.networkInterfaces();
  const activeIfaces = Object.entries(ifaces).filter(([, addrs]) => (addrs ?? []).some(a => !a.internal)).length;
  const timezone = systemTimezone();
  return {
    platform: process.platform,
    os: `${os.type()} ${os.release()}`,
    arch: process.arch,
    hostname: os.hostname(),
    user: os.userInfo().username,
    cpuModel: (cpus[0]?.model ?? 'unknown').trim(),
    cores: cpus.length,
    memoryTotalMb: Math.round(os.totalmem() / 1e6),
    memoryFreeMb: Math.round(os.freemem() / 1e6),
    uptimeHours: +(os.uptime() / 3600).toFixed(1),
    battery: deps.battery(),
    displays: deps.displays(),
    networkInterfaces: activeIfaces,
    runtime: deps.versions(),
    generatedAt: new Date().toISOString(),
    source: 'electron',
    ...(timezone !== null ? { timezone } : {}),
    locale: Intl.DateTimeFormat().resolvedOptions().locale,
  };
}
