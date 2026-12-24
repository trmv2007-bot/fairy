// The console (v0.7): one continuous interface instead of a settings drawer.
// A vertical rail (Chat / Status / Providers), a transmission log, measured
// readouts, and one persistent composer. Dialog + accessibility contracts are
// unchanged so the Electron e2e suite still drives the same flows.
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Chat } from './Chat.js';
import { Tasks } from './Tasks.js';
import { Browser } from './Browser.js';
import { Tests } from './Tests.js';
import { ProcessStrip } from './ProcessStrip.js';
import { DeviceReadout, PoolReadout } from './Readouts.js';
import { SettingsPanel } from '../settings-ui.js';
import { THEMES, ACCENTS, type ThemeId, type AccentId } from './appearance.js';
import { STATE_LABELS } from './Orb.js';
import {
  COMMANDS, HANDS, WEB_HANDS, HAND_GATES, categoryLabel, commandPrompt, matchCommands, needsDesktop,
  parseCommand, sectionFor, usageLine, type CommandSpec, type LocalAction,
} from './commands.js';
import { addFact, forgetFacts, loadMemory, loadTranscript } from './preview-memory.js';
import type { OsGateKey, SaveProviderPayload, PersistedConfigWire, SystemSnapshot } from '../bridge.js';
import type { ChatController } from './use-chat.js';
import type { ConsoleSection, OrbState } from './types.js';

export interface ConsoleProps {
  section: ConsoleSection;
  onSection: (s: ConsoleSection) => void;
  onClose: () => void;
  state: OrbState;
  config: PersistedConfigWire | null;
  brokerOnline: boolean;
  chat: ChatController;
  hasProvider: boolean;
  onOpenProviders: () => void;
  saving: boolean;
  notice: string | null;
  onSaveProvider: (p: SaveProviderPayload) => void;
  onDeleteProvider: (id: string) => void;
  onTogglePoolMember: (id: string) => void;
  onToggleCommandExecution: (enabled: boolean) => void;
  onTogglePointerControl: (enabled: boolean) => void;
  onToggleOsGate?: (gate: OsGateKey, enabled: boolean) => void;
  onToggleLaunchAtLogin?: (enabled: boolean) => void;
  onToggleFloatingOrb: (enabled: boolean) => void;
  onSuspend: () => void;
  onResume: () => void;
  theme: ThemeId;
  accent: AccentId;
  onTheme: (t: ThemeId) => void;
  onAccent: (a: AccentId) => void;
}

const TABS: { id: ConsoleSection; label: string; code: string; hint: string }[] = [
  { id: 'chat', label: 'Chat', code: '01', hint: 'transmission' },
  { id: 'tasks', label: 'Tasks', code: '02', hint: 'queue' },
  { id: 'browser', label: 'Browser', code: '03', hint: 'reader' },
  { id: 'tests', label: 'Tests', code: '04', hint: 'self-check' },
  { id: 'status', label: 'Status', code: '05', hint: 'telemetry' },
  { id: 'providers', label: 'Providers', code: '06', hint: 'routes' },
];

const rowStyle: React.CSSProperties = { marginBottom: 6 };

// v1.7 OS gates: one row per capability, one journalled switch each.
const OS_GATES: { gate: OsGateKey; id: string; label: string; detail: string }[] = [
  {
    gate: 'allowKeyboardControl', id: 'keyboard-control', label: 'Keyboard control',
    detail: 'type text and press key combos in the focused window — Windows/macOS full Unicode, Linux X11 printable ASCII',
  },
  {
    gate: 'allowClipboardControl', id: 'clipboard-control', label: 'Clipboard access',
    detail: 'read or replace clipboard text — clipboard contents may be sensitive',
  },
  {
    gate: 'allowWindowControl', id: 'window-control', label: 'Window control',
    detail: 'focus, minimize, maximize or restore a window by title/process; macOS asks for Accessibility',
  },
  {
    gate: 'allowFileWrite', id: 'file-write', label: 'File writing',
    detail: 'write or append UTF-8 text under home — overwrite needs overwrite:true, credential paths refused',
  },
  {
    gate: 'allowScreenCapture', id: 'screen-capture', label: 'Screen capture',
    detail: 'save the primary display as PNG under home/Fairy/screenshots — pixels stay local',
  },
];

function EmptyState({ onOpenProviders }: { onOpenProviders: () => void }): React.ReactElement {
  return (
    <div className="f-empty">
      <div className="f-empty-ghost" aria-hidden="true">FAIRY</div>
      <div className="f-empty-kicker">Link status · unbound</div>
      <h3>No route, Master.</h3>
      <p>I am resident, not omniscient. Register a model endpoint — base URL, key, one line of paperwork — and I will handle the rest.</p>
      <button type="button" className="f-btn f-btn-primary" onClick={onOpenProviders}>Authorize a model link</button>
    </div>
  );
}

export function Console(props: ConsoleProps): React.ReactElement {
  const {
    section, onSection, onClose, state, config, brokerOnline, chat, hasProvider,
    onOpenProviders, saving, notice, onSaveProvider, onDeleteProvider, onTogglePoolMember,
    onToggleCommandExecution, onTogglePointerControl, onToggleOsGate, onToggleLaunchAtLogin, onToggleFloatingOrb,
    onSuspend, onResume, theme, accent, onTheme, onAccent,
  } = props;
  const [cmd, setCmd] = useState('');
  const [browserUrl, setBrowserUrl] = useState('');
  const [testsRun, setTestsRun] = useState(0);
  const [paletteIndex, setPaletteIndex] = useState(0);
  const [paletteDismissed, setPaletteDismissed] = useState(false);
  const [note, setNote] = useState<{ title: string; lines: string[] } | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const poolIds = config?.activeProviderIds ?? [];
  const previewShell = document.documentElement.dataset.demo === 'true';

  const matches = useMemo(() => (paletteDismissed ? [] : matchCommands(cmd)), [cmd, paletteDismissed]);
  const paletteOpen = matches.length > 0 && cmd.trim().startsWith('/') && !cmd.includes(' ');

  useEffect(() => { setPaletteIndex(0); }, [cmd]);

  const describe = (snap: SystemSnapshot): string[] => {
    const loc = snap.location;
    const place = loc === null || loc === undefined
      ? 'not measured'
      : [loc.city, loc.region, loc.country].filter(Boolean).join(', ') || 'not measured';
    const coords = loc?.latitude !== null && loc?.latitude !== undefined && loc?.longitude !== null && loc?.longitude !== undefined
      ? `${loc.latitude.toFixed(4)}, ${loc.longitude.toFixed(4)}`
      : 'no coordinates';
    return [
      `place: ${place}`,
      `fix: ${loc?.source ?? 'unknown'} · ${coords}`,
      `timezone: ${snap.timezone ?? '—'} · locale: ${snap.locale ?? '—'}`,
    ];
  };

  const runLocal = async (action: LocalAction, args = ''): Promise<void> => {
    switch (action) {
      case 'tasks': {
        onSection('tasks');
        return;
      }
      case 'browse': {
        const target = args.trim();
        onSection('browser');
        if (target !== '') setBrowserUrl(/^https?:\/\//i.test(target) ? target : `https://${target}`);
        return;
      }
      case 'tests': {
        onSection('tests');
        setTestsRun(n => n + 1);
        return;
      }
      case 'status':
      case 'providers': {
        const section = sectionFor(action);
        if (section !== null) onSection(section);
        return;
      }
      case 'clear':
        await chat.clear();
        setNote({ title: 'transcript closed', lines: ['A clean page. The old one is on record.'] });
        return;
      case 'voice':
        chat.toggleVoice();
        setNote({ title: 'voice', lines: [`spoken replies: ${chat.voiceOn ? 'off' : 'on'} (this session)`] });
        return;
      case 'pin': {
        const refine = window.fairy.system.refineLocation;
        if (!refine) {
          setNote({ title: 'location', lines: ['This shell cannot re-measure location.'] });
          return;
        }
        setNote({ title: 'measuring position', lines: ['Waiting for the device to answer…'] });
        const res = await refine();
        if (res.ok && res.snapshot) {
          const src = res.snapshot.location?.source ?? 'unknown';
          setNote({
            title: `location · fix: ${src}`,
            lines: describe(res.snapshot).concat(src === 'device' ? [] : ['Device position was refused; the timezone fix stands.']),
          });
        } else {
          setNote({ title: 'location', lines: [res.error ?? 'refresh failed'] });
        }
        return;
      }
      case 'where':
      case 'time': {
        const res = await window.fairy.system.snapshot();
        if (!res.ok || !res.snapshot) {
          setNote({ title: 'measurement', lines: [res.error ?? 'no snapshot'] });
          return;
        }
        setNote(
          action === 'where'
            ? { title: 'location', lines: describe(res.snapshot) }
            : {
                title: 'clock',
                lines: [
                  `local time: ${new Date().toLocaleTimeString()}`,
                  `timezone: ${res.snapshot.timezone ?? '—'}`,
                  `locale: ${res.snapshot.locale ?? '—'}`,
                ],
              },
        );
        return;
      }
      case 'search': {
        const q = args.trim();
        if (q === '') { setNote({ title: 'search', lines: ['Usage: /search <query>'] }); return; }
        setNote({ title: `searching: ${q}`, lines: ['Contacting the live index…'] });
        try {
          const res = await fetch(`/api/search?q=${encodeURIComponent(q)}`, {
            ...(typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(25_000) } : {}),
          });
          const body = await res.json() as { ok?: boolean; result?: string; error?: string };
          setNote({
            title: body.ok === true ? `search · ${q}` : `search failed · ${q}`,
            lines: (body.result ?? body.error ?? 'no response').split('\n').slice(0, 26),
          });
        } catch {
          setNote({ title: 'search', lines: ['The preview link is offline; use the desktop app for live search.'] });
        }
        return;
      }
      case 'readurl': {
        const target = args.trim();
        if (!/^https?:\/\//i.test(target)) {
          setNote({ title: 'page', lines: ['Usage: /page https://… (public http/https only)'] });
          return;
        }
        setNote({ title: `reading: ${target}`, lines: ['Fetching the page…'] });
        try {
          const res = await fetch(`/api/fetch?url=${encodeURIComponent(target)}`, {
            ...(typeof AbortSignal.timeout === 'function' ? { signal: AbortSignal.timeout(25_000) } : {}),
          });
          const body = await res.json() as { ok?: boolean; result?: string; error?: string };
          setNote({
            title: body.ok === true ? 'page · extracted text' : 'page · failed',
            lines: (body.result ?? body.error ?? 'no response').split('\n').slice(0, 30),
          });
        } catch {
          setNote({ title: 'page', lines: ['The preview link is offline; use the desktop app for live reading.'] });
        }
        return;
      }
      case 'remember': {
        const fact = args.trim();
        if (fact === '') { setNote({ title: 'memory', lines: ['Usage: /remember <fact>'] }); return; }
        const memory = addFact(fact);
        setNote({ title: 'remembered', lines: [`stored (${memory.facts.length} total): ${fact.slice(0, 200)}`] });
        return;
      }
      case 'memory': {
        const memory = loadMemory();
        const turns = loadTranscript().length;
        setNote({
          title: 'memory · persisted on this device',
          lines: memory.facts.length === 0
            ? [`no facts stored yet · ${turns} transcript turn${turns === 1 ? '' : 's'} kept`]
            : memory.facts.slice(-12).map(f => `· ${f.text}`).concat([`${turns} transcript turn${turns === 1 ? '' : 's'} kept`]),
        });
        return;
      }
      case 'forget': {
        forgetFacts();
        setNote({ title: 'memory', lines: ['Remembered facts erased. The transcript is untouched.'] });
        return;
      }
      case 'help': {
        setNote({
          title: 'harness · commands',
          lines: COMMANDS.map(c => `${usageLine(c).padEnd(22)} ${c.summary}${needsDesktop(c) ? ' [desktop]' : ''}`),
        });
        return;
      }
    }
  };

  const sendNow = async (text: string): Promise<void> => {
    const trimmed = text.trim();
    if (trimmed === '' || chat.streaming) return;
    if (!hasProvider) {
      setNote({ title: 'no route', lines: ['Authorize a model link first; nothing was sent.'] });
      onOpenProviders();
      return;
    }
    setCmd('');
    setNote(null);
    await chat.send(trimmed);
  };

  const submit = async (): Promise<void> => {
    const text = cmd.trim();
    if (text === '') return;

    // Mid-turn input is a steer, not a new request: it reaches the model at the
    // next boundary. That is the difference between waiting and correcting.
    if (chat.streaming) {
      if (text.startsWith('/')) {
        setNote({ title: 'busy', lines: ['A turn is running. Send plain text to steer it, or press Esc to stop first.'] });
        return;
      }
      const accepted = await chat.steer(text);
      setCmd('');
      setNote(accepted
        ? { title: 'steering queued', lines: ['Delivered at the next model boundary. Esc stops the turn entirely.'] }
        : { title: 'not accepted', lines: ['The steering queue is full (5). Let the turn finish or stop it.'] });
      return;
    }

    if (!hasProvider) return;

    if (text.startsWith('/')) {
      const parsed = parseCommand(text);
      if (parsed === null) {
        const name = text.slice(1).split(/\s+/)[0] ?? '';
        const near = matchCommands(name).slice(0, 4).map(c => `/${c.name}`).join(', ');
        setNote({
          title: `unknown command: /${name}`,
          lines: [near === '' ? 'Type /help for the full harness.' : `Did you mean: ${near}? Or /help for the full harness.`],
        });
        return;
      }
      const { command, args } = parsed;
      setCmd('');
      setPaletteDismissed(false);

      if (command.effect === 'local' && command.local !== undefined) {
        // /search and /page are local in the preview (it owns /api); in the
        // packaged app the same command becomes a directive for the real tool.
        if (previewShell || command.prompt === undefined) {
          await runLocal(command.local, args);
          return;
        }
      }
      if (command.effect === 'electron' && previewShell) {
        setNote({
          title: `${usageLine(command)} · needs the desktop shell`,
          lines: [
            'This is the browser preview: it has no OS access, so nothing was executed.',
            'In the Electron app this calls a real tool, and the result is reported verbatim.',
            `${HANDS.find(h => h.label.toLowerCase().startsWith(command.name.slice(0, 4)))?.detail ?? command.summary}`,
          ],
        });
        return;
      }
      const directive = commandPrompt(command, args);
      if (directive === null) return;
      await sendNow(directive);
      return;
    }

    setCmd('');
    await chat.send(text);
  };

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>): void => {
    if (paletteOpen) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setPaletteIndex(i => (i + 1) % matches.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setPaletteIndex(i => (i - 1 + matches.length) % matches.length);
        return;
      }
      if (e.key === 'Tab') {
        e.preventDefault();
        const pick = matches[paletteIndex];
        if (pick !== undefined) setCmd(`/${pick.name}${pick.args !== undefined && pick.args !== '—' ? ' ' : ''}`);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setPaletteDismissed(true);
        return;
      }
      if (e.key === 'Enter' && !e.shiftKey) {
        e.preventDefault();
        const pick = matches[paletteIndex];
        if (pick !== undefined && cmd.trim() !== `/${pick.name}`) {
          setCmd(`/${pick.name}${pick.args !== undefined && pick.args !== '—' ? ' ' : ''}`);
          return;
        }
        void submit();
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  return (
    <>
      <header className="f-console-head">
        <div className="f-console-title">
          <h2>Fairy</h2>
          <span className="f-label">Command interface · H.D.D.</span>
        </div>
        <div className="f-console-status">
          <span className="f-chip f-chip-info" title="Runtime state">{STATE_LABELS[state]}</span>
          <span className="f-chip f-chip-info" title="Native broker — optional; chat works without it">
            broker {brokerOnline ? 'online' : 'offline'}
          </span>
          <button type="button" onClick={onClose} aria-label="Close panel" className="f-btn" style={{ padding: '5px 10px' }}>✕</button>
        </div>
      </header>

      <div className="f-console-body">
        <nav className="f-rail" aria-label="Console sections">
          {TABS.map(t => (
            <button
              key={t.id}
              type="button"
              aria-label={t.label}
              aria-pressed={section === t.id}
              onClick={() => onSection(t.id)}
            >
              <small aria-hidden="true">{t.code} / {t.hint}</small>
              <span>{t.label}</span>
            </button>
          ))}
          <div className="f-rail-foot">
            <span className="f-label">v1.6 · Type-III</span>
            <span className="f-label" style={{ color: 'var(--f-dim)' }}>Eous · standby</span>
          </div>
        </nav>

        <div className="f-page">
          {section === 'chat' && (
            <>
              {hasProvider ? (
                <>
                  <Chat
                    chat={chat}
                    hasProvider={hasProvider}
                    onOpenProviders={onOpenProviders}
                    onSuggestion={(text) => { void chat.send(text); }}
                  />
                  <div className="f-composer-wrap">
                    <div className="f-suggests">
                      <button type="button" className="f-chip" onClick={() => { void sendNow('Give me the full system readout, Fairy: OS, CPU, memory, GPU, display, power, uptime. Measured values only.'); }}>System readout</button>
                      <button type="button" className="f-chip" onClick={() => { void sendNow('List what you can do on this machine right now, exactly as wired: reads, acts, and what the command gate blocks. No embellishment.'); }}>Capabilities</button>
                      <button type="button" className="f-chip" onClick={() => { void sendNow('Summarize where we left off and give me the next optimal move.'); }}>Next move</button>
                      <button type="button" className="f-chip" onClick={() => { setCmd('/'); setPaletteDismissed(false); textareaRef.current?.focus(); }}>/ commands</button>
                    </div>

                    <ProcessStrip steps={chat.steps} steers={chat.steers} running={chat.streaming} />

                    {note !== null && (
                      <div className="f-harness-note" role="status">
                        <div className="f-harness-head">
                          <span>{note.title}</span>
                          <button type="button" className="f-btn f-btn-ghost" style={{ padding: '1px 6px' }} aria-label="Dismiss command output" onClick={() => setNote(null)}>✕</button>
                        </div>
                        {note.lines.map((line, i) => (
                          <div className="f-harness-line" key={`${line}-${i}`}>{line}</div>
                        ))}
                      </div>
                    )}

                    <form
                      className="f-composer"
                      onSubmit={(e) => { e.preventDefault(); void submit(); }}
                      onKeyDown={(e) => {
                        // Esc stops a running turn, matching the Stop control.
                        if (e.key === 'Escape' && chat.streaming) { e.preventDefault(); void chat.stop(); }
                      }}
                    >
                      <span className="f-composer-prompt" aria-hidden="true">&gt;</span>
                      <textarea
                        ref={textareaRef}
                        aria-label="Command bar"
                        rows={1}
                        value={cmd}
                        placeholder="Speak to Fairy… or type / for commands (Enter sends, Shift+Enter new line)"
                        onChange={e => { setCmd(e.target.value); setPaletteDismissed(false); }}
                        onKeyDown={onKeyDown}
                        disabled={false}
                      />
                      {chat.streaming ? (
                        <button
                          type="button"
                          className="f-send f-stop"
                          aria-label="Stop"
                          title="Stop (Esc)"
                          onClick={() => { void chat.stop(); }}
                        >
                          ■
                        </button>
                      ) : null}
                      <button
                        type="submit"
                        className={`f-send${chat.streaming ? ' f-send-steer' : ''}`}
                        aria-label={chat.streaming ? 'Steer' : 'Send'}
                        title={chat.streaming ? 'Steer the running turn (Enter)' : 'Send (Enter)'}
                        disabled={cmd.trim().length === 0}
                      >
                        {chat.streaming ? '↪' : '▸'}
                      </button>
                    </form>

                    {paletteOpen && (
                      <div className="f-palette" role="listbox" aria-label="Command palette">
                        {matches.map((c: CommandSpec, i: number) => (
                          <button
                            key={c.name}
                            type="button"
                            role="option"
                            aria-selected={i === paletteIndex}
                            className="f-palette-row"
                            onMouseEnter={() => setPaletteIndex(i)}
                            onClick={() => {
                              setCmd(`/${c.name}${c.args !== undefined && c.args !== '—' ? ' ' : ''}`);
                              textareaRef.current?.focus();
                            }}
                          >
                            <b>{usageLine(c)}</b>
                            <span>{c.summary}</span>
                            <em>{categoryLabel(c.category)}{needsDesktop(c) ? ' · desktop' : ''}</em>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                </>
              ) : (
                <EmptyState onOpenProviders={onOpenProviders} />
              )}
            </>
          )}

          {section === 'tasks' && (
            <div className="f-page-scroll">
              <Tasks />
            </div>
          )}

          {section === 'browser' && (
            <div className="f-page-scroll">
              <Browser seedUrl={browserUrl} onSeedConsumed={() => setBrowserUrl('')} />
            </div>
          )}

          {section === 'tests' && (
            <div className="f-page-scroll">
              <Tests runSignal={testsRun} />
            </div>
          )}

          {section === 'status' && (
            <div className="f-page-scroll">
              <div className="f-heading" style={{ marginTop: 0 }}>Operational status</div>
              <div className="f-row" style={rowStyle}><span className="f-label">Assistant state</span><strong style={{ color: 'var(--f-cyan)' }}>{STATE_LABELS[state]}</strong></div>
              <div className="f-row" style={rowStyle}><span className="f-label">H.D.D. link (native broker)</span><strong style={{ color: brokerOnline ? 'var(--f-ok)' : 'var(--f-dim)' }}>{brokerOnline ? 'online' : 'offline'}</strong></div>
              <div className="f-row" style={rowStyle}><span className="f-label">RopeNet alias</span><strong style={{ color: 'var(--f-muted)' }}>Wishing Sprite</strong></div>
              <div className="f-row" style={rowStyle}><span className="f-label">Squad Bangboo</span><strong>Eous · standby</strong></div>
              <div className="f-row" style={rowStyle}><span className="f-label">Power draw</span><strong style={{ color: 'var(--f-warn)' }}>24/7 · the bill is Master&apos;s</strong></div>
              <div className="f-row" style={rowStyle}><span className="f-label">Providers configured</span><strong>{config?.cloudProviders.length ?? 0}</strong></div>

              <div className="f-heading">Master&apos;s gates</div>
              <div className="f-row" style={{ ...rowStyle, cursor: 'pointer' }}>
                <label htmlFor="cmd-exec" style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
                  <input
                    id="cmd-exec"
                    type="checkbox"
                    checked={config?.allowCommandExecution === true}
                    onChange={e => onToggleCommandExecution(e.target.checked)}
                  />
                  <span>
                    <strong>Controlled command execution</strong>
                    <br />
                    <span style={{ color: 'var(--f-muted)', fontSize: 11 }}>allowlisted diagnostics only — Fairy asks, Master arms</span>
                  </span>
                </label>
                <strong style={{ color: config?.allowCommandExecution === true ? 'var(--f-warn)' : 'var(--f-dim)' }}>
                  {config?.allowCommandExecution === true ? 'ARMED' : 'disarmed'}
                </strong>
              </div>
              <div className="f-row" style={{ ...rowStyle, cursor: 'pointer' }}>
                <label htmlFor="pointer-control" style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
                  <input
                    id="pointer-control"
                    type="checkbox"
                    checked={config?.allowPointerControl === true}
                    onChange={e => onTogglePointerControl(e.target.checked)}
                  />
                  <span>
                    <strong>Desktop pointer control</strong>
                    <br />
                    <span style={{ color: 'var(--f-muted)', fontSize: 11 }}>real cursor move and click — a visible Fairy cursor marks every target; macOS asks for Accessibility</span>
                  </span>
                </label>
                <strong style={{ color: config?.allowPointerControl === true ? 'var(--f-warn)' : 'var(--f-dim)' }}>
                  {config?.allowPointerControl === true ? 'ARMED' : 'disarmed'}
                </strong>
              </div>
              {OS_GATES.map(g => {
                const armed = config?.[g.gate] === true;
                return (
                  <div className="f-row" style={{ ...rowStyle, cursor: 'pointer' }} key={g.gate}>
                    <label htmlFor={g.id} style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
                      <input
                        id={g.id}
                        type="checkbox"
                        checked={armed}
                        disabled={onToggleOsGate === undefined}
                        onChange={e => onToggleOsGate?.(g.gate, e.target.checked)}
                      />
                      <span>
                        <strong>{g.label}</strong>
                        <br />
                        <span style={{ color: 'var(--f-muted)', fontSize: 11 }}>{g.detail}</span>
                      </span>
                    </label>
                    <strong style={{ color: armed ? 'var(--f-warn)' : 'var(--f-dim)' }}>
                      {armed ? 'ARMED' : 'disarmed'}
                    </strong>
                  </div>
                );
              })}
              <div style={{ display: 'flex', gap: 8, marginTop: 8 }}>
                <button type="button" className="f-btn" onClick={onSuspend}>Suspend operations</button>
                <button type="button" className="f-btn" onClick={onResume}>Resume</button>
              </div>

              <div className="f-heading">Shell presence</div>
              <div className="f-row" style={{ ...rowStyle, cursor: 'pointer' }}>
                <label htmlFor="floating-orb" style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
                  <input
                    id="floating-orb"
                    type="checkbox"
                    checked={config?.floatingOrb === true}
                    onChange={e => onToggleFloatingOrb(e.target.checked)}
                  />
                  <span>
                    <strong>Floating sigil</strong>
                    <br />
                    <span style={{ color: 'var(--f-muted)', fontSize: 11 }}>borderless always-on-top projection — click to summon, drag to park</span>
                  </span>
                </label>
                <strong style={{ color: config?.floatingOrb === true ? 'var(--f-cyan)' : 'var(--f-dim)' }}>{config?.floatingOrb === true ? 'on' : 'off'}</strong>
              </div>
              <div className="f-row" style={{ ...rowStyle, cursor: 'pointer' }}>
                <label htmlFor="launch-at-login" style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
                  <input
                    id="launch-at-login"
                    type="checkbox"
                    checked={config?.launchAtLogin === true}
                    disabled={onToggleLaunchAtLogin === undefined}
                    onChange={e => onToggleLaunchAtLogin?.(e.target.checked)}
                  />
                  <span>
                    <strong>Start with system</strong>
                    <br />
                    <span style={{ color: 'var(--f-muted)', fontSize: 11 }}>real OS login item on Windows/macOS · XDG autostart entry on Linux · verified by reading it back</span>
                  </span>
                </label>
                <strong style={{ color: config?.launchAtLogin === true ? 'var(--f-cyan)' : 'var(--f-dim)' }}>{config?.launchAtLogin === true ? 'on' : 'off'}</strong>
              </div>
              <p className="f-label" style={{ margin: '4px 0 0' }}>Tray icon · always available · Ctrl/Cmd+Shift+F summons the console</p>

              <div className="f-heading">Appearance</div>
              <div className="f-row" style={rowStyle}>
                <span className="f-label">Lens</span>
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {THEMES.map(t => (
                    <button
                      key={t.id}
                      type="button"
                      className={theme === t.id ? 'f-chip f-chip-active' : 'f-chip'}
                      aria-label={`Theme: ${t.label}`}
                      aria-pressed={theme === t.id}
                      onClick={() => onTheme(t.id)}
                    >{t.label}</button>
                  ))}
                </span>
              </div>
              <div className="f-row" style={rowStyle}>
                <span className="f-label">Signal</span>
                <span style={{ display: 'flex', gap: 6, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                  {ACCENTS.map(a => (
                    <button
                      key={a.id}
                      type="button"
                      className={accent === a.id ? 'f-chip f-chip-active' : 'f-chip'}
                      aria-label={`Accent: ${a.label}`}
                      aria-pressed={accent === a.id}
                      onClick={() => onAccent(a.id)}
                    >{a.label}</button>
                  ))}
                </span>
              </div>

              <div className="f-heading">Computer use · Fairy’s hands</div>
              <p style={{ margin: '0 0 8px', color: 'var(--f-muted)', fontSize: 11.5, lineHeight: 1.6 }}>
                {previewShell
                  ? 'Browser preview: these hands are listed but not attached. The packaged app runs them in the main process.'
                  : 'Each hand is a real OS call in the main process, journaled and scoped to your home directory.'}
              </p>
              {[...HANDS, ...WEB_HANDS].map(hand => {
                const web = WEB_HANDS.some(h => h.tool === hand.tool);
                const gate = HAND_GATES[hand.tool];
                const armed = gate === undefined ? true : config?.[gate] === true;
                const live = web || (!previewShell && armed);
                const blocked = hand.broker === true && !brokerOnline;
                return (
                  <div className="f-row" style={{ alignItems: 'flex-start', marginBottom: 5 }} key={hand.tool}>
                    <span className="f-label" style={{ maxWidth: '58%' }}>
                      {hand.label}
                      <span style={{ display: 'block', color: 'var(--f-dim)', fontSize: 10, lineHeight: 1.5 }}>{hand.detail}</span>
                    </span>
                    <strong style={{ color: live && !blocked ? 'var(--f-ok)' : 'var(--f-dim)', fontSize: 10.5, letterSpacing: '0.12em', textTransform: 'uppercase' }}>
                      {live ? hand.effect : previewShell ? 'preview · detached' : blocked ? 'broker offline' : hand.gated && !live ? 'gate disarmed' : hand.effect}
                    </strong>
                  </div>
                );
              })}

              <div className="f-heading">Device</div>
              <DeviceReadout />
              <PoolReadout />

              <p style={{ color: 'var(--f-dim)', fontSize: 11.5, lineHeight: 1.6, marginTop: 14 }}>
                Device readout is measured live in the main process. Tool results are
                &apos;internal&apos;-scope data: they flow only to providers that allow that
                scope, and credential-like paths are withheld from the model entirely.
              </p>
            </div>
          )}

          {section === 'providers' && (
            <div className="f-page-scroll">
              <div className="f-heading" style={{ marginTop: 0 }}>Cloud routes</div>
              <p className="f-label" style={{ margin: '0 0 10px' }}>
                Key pool: {poolIds.length} of {config?.cloudProviders.length ?? 0} active · round-robin with failover
              </p>
              {(config?.cloudProviders ?? []).map(p => (
                <div key={p.endpointId} className="f-row" style={rowStyle}>
                  <label style={{ display: 'flex', alignItems: 'center', gap: 9, cursor: 'pointer' }}>
                    <input
                      type="checkbox"
                      aria-label={`Pool member ${p.endpointId}`}
                      checked={poolIds.includes(p.endpointId)}
                      onChange={() => onTogglePoolMember(p.endpointId)}
                    />
                    <span>
                      <strong>{p.endpointId}</strong>
                      <br />
                      <span style={{ color: 'var(--f-muted)', fontSize: 11.5 }}>
                        {p.baseUrl} · {p.model ?? 'default model'} · {p.keyless ? 'local · no key' : p.keyPresent ? 'key vaulted' : 'no key this session'}
                      </span>
                    </span>
                  </label>
                  <button
                    type="button"
                    className="f-btn"
                    aria-label={`Remove provider ${p.endpointId}`}
                    onClick={() => onDeleteProvider(p.endpointId)}
                    style={{ color: 'var(--f-danger)', borderColor: 'transparent', background: 'transparent', padding: '2px 8px' }}
                  >✕</button>
                </div>
              ))}
              {(config?.cloudProviders ?? []).length === 0 && (
                <p style={{ color: 'var(--f-muted)', fontSize: 12.5 }}>No providers registered yet.</p>
              )}
              <div className="f-heading">Add route</div>
              <SettingsPanel onSave={onSaveProvider} saving={saving} />
              <p style={{ color: 'var(--f-dim)', fontSize: 11.5, lineHeight: 1.6, marginTop: 14 }}>
                Every key you save joins the active pool: Fairy routes round-robin across
                all ticked keys, fails over when one is rate-limited or dead, and cools it
                down while the rest carry the load. Keys are encrypted by the OS and never
                stored in plain text; the persisted config keeps opaque handles only.
              </p>
            </div>
          )}
        </div>
      </div>

      {notice && <p className="f-console-notice">{notice}</p>}
    </>
  );
}

