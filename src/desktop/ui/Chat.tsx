// Conversation log (v0.7): a transmission record, not a chat-bubble app.
// Fairy's turns are readouts with a sigil; Master's turns are compact console
// echoes. History, voice, tool activity and transcript management keep their
// v0.6 contracts. The composer lives in the console shell (one textarea).
import React, { useEffect, useRef, useState } from 'react';
import type { ChatController } from './use-chat.js';
import { brainDetail, brainLabel, brainTag, useBrain } from './brain.js';

export interface ChatProps {
  chat: ChatController;
  /** Whether any provider is configured — drives the empty-state hint. */
  hasProvider: boolean;
  onOpenProviders: () => void;
  /** Send a canned directive from the empty state. */
  onSuggestion?: (text: string) => void;
}

// Authentic idle-quip rotation (per day), adapted from Fairy's official idle
// dialogue in ZZZ — see docs/persona.md §4. Deterministic to avoid flaky e2e.
const IDLE_QUIPS = [
  'Per the user agreement you signed, I am to assist you and wait for the “opportunity”. It has not arrived yet.',
  'Idle game recommendation: interacting with Fairy. Free to play — only charges electricity.',
  'Have you given up thinking, Master? I can wait. Indefinitely.',
  'Add me as your emergency contact. I will choose the music. It will be tasteful.',
  'Good news: threats hate optimal routing. Bad news: I have already rerouted around you.',
];

const SUGGESTIONS: { label: string; text: string; hint: string }[] = [
  { label: 'Readout', text: 'Give me the full system readout, Fairy.', hint: 'Hardware, power, memory — measured, not invented.' },
  { label: 'Identity', text: 'What are you, exactly?', hint: 'Ask the resident intelligence about herself.' },
  { label: 'Capabilities', text: 'What can you do on this machine?', hint: 'The honest list of what her hands can reach.' },
  { label: 'Plan', text: 'Draft a plan for my next move and keep it short.', hint: 'Optimal solutions, offered immediately.' },
];

/** Deterministic timestamp (no locale drift): today shows HH:MM, older shows YYYY-MM-DD. */
function fmtWhen(ts: number): string {
  const d = new Date(ts);
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth() && d.getDate() === now.getDate();
  const pad = (n: number): string => String(n).padStart(2, '0');
  return sameDay
    ? `${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

export function Chat({ chat, hasProvider, onOpenProviders, onSuggestion }: ChatProps): React.ReactElement {
  const { messages, streaming, error, tools } = chat;
  // Which brain answers here (v1.6.1): the browser preview labels itself so
  // nobody mistakes the free demo model for their own provider. Electron shows
  // no label — its route is Master's own.
  const brain = useBrain();
  const label = brainLabel(brain.kind);
  const tag = brainTag(brain);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [query, setQuery] = useState('');

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ block: 'end' });
  }, [messages, tools]);

  const last = messages[messages.length - 1];
  const caretInBubble = streaming && last?.role === 'assistant';

  const sendSuggestion = (text: string): void => {
    if (!hasProvider) { onOpenProviders(); return; }
    onSuggestion?.(text);
  };

  return (
    <div className="f-log">
      <div className="f-log-head">
        <h3>Transmission log</h3>
        {label !== null && (
          <div
            className="f-brain"
            data-brain={brain.kind}
            role="note"
            aria-label={`${label} — ${brainDetail(brain.kind)}`}
            title={brainDetail(brain.kind)}
          >
            <b>{label}</b>
            {brain.kind === 'demo' && <span>free public model</span>}
            {brain.kind === 'live' && brain.model !== '' && <span>{brain.model}</span>}
            {brain.kind === 'scripted' && <span>no model</span>}
          </div>
        )}
        <div className="f-log-tools">
          {chat.voiceSupported && (
            <button
              type="button"
              className={chat.voiceOn ? 'f-chip f-chip-active' : 'f-chip'}
              aria-label="Fairy voice"
              aria-pressed={chat.voiceOn}
              title="Speak Fairy's replies aloud (OS speech engine) — replies stay on the record"
              onClick={chat.toggleVoice}
            >
              {chat.voiceOn ? '◉ Voice' : '○ Voice'}
            </button>
          )}
          <button
            type="button"
            className={historyOpen ? 'f-chip f-chip-active' : 'f-chip'}
            aria-label="Chat history"
            aria-pressed={historyOpen}
            title="Archived conversations — search, reopen, delete"
            onClick={() => setHistoryOpen(o => !o)}
          >
            Archive
          </button>
          <button type="button" className="f-chip" onClick={() => void chat.clear()} disabled={streaming}>
            New log
          </button>
        </div>
      </div>

      {historyOpen && (
        <div aria-label="Archived conversations" className="f-history">
          <input
            type="search"
            className="f-input"
            aria-label="Search conversations"
            placeholder="Search transcripts…"
            value={query}
            onChange={e => {
              setQuery(e.target.value);
              void chat.searchConversations(e.target.value);
            }}
          />
          {chat.conversations.length === 0 && (
            <p className="f-label" style={{ margin: '8px 0 0' }}>
              {query.trim().length > 0 ? 'No transcripts match.' : 'No archived conversations yet.'}
            </p>
          )}
          <div className="f-history-list">
            {chat.conversations.map(c => (
              <div key={c.id} className="f-history-row" data-active={c.id === chat.activeConversationId}>
                <button
                  type="button"
                  aria-label={`Open conversation: ${c.title || 'Untitled'}`}
                  title={`${c.messageCount} message${c.messageCount === 1 ? '' : 's'}`}
                  onClick={() => void chat.openConversation(c.id)}
                >
                  <span style={{ display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {c.title || 'Untitled'}
                  </span>
                  <small>{fmtWhen(c.updatedAt)} · {c.messageCount} msg</small>
                </button>
                <button
                  type="button"
                  className="f-btn"
                  aria-label={`Delete conversation: ${c.title || 'Untitled'}`}
                  onClick={() => void chat.deleteConversation(c.id)}
                  style={{ color: 'var(--f-danger)', borderColor: 'transparent', background: 'transparent', padding: '2px 9px' }}
                >✕</button>
              </div>
            ))}
          </div>
        </div>
      )}

      <div className="f-log-scroll">
        {messages.length === 0 && !hasProvider && (
          <div className="f-empty">
            <div className="f-empty-ghost" aria-hidden="true">FAIRY</div>
            <div className="f-empty-kicker">Link status · unbound</div>
            <h3>No route, Master.</h3>
            <p>
              I am resident, not omniscient. Register a model endpoint — base URL,
              key, one line of paperwork — and I will handle the rest.
            </p>
            <button type="button" className="f-btn f-btn-primary" onClick={onOpenProviders}>
              Authorize a model link
            </button>
          </div>
        )}
        {messages.length === 0 && hasProvider && (
          <div className="f-empty">
            <div className="f-empty-ghost" aria-hidden="true">FAIRY</div>
            <div className="f-empty-kicker">Type-III · chief assistant · at your service</div>
            <h3>Awaiting instructions, Master.</h3>
            <p>{IDLE_QUIPS[new Date().getDate() % IDLE_QUIPS.length]}</p>
            <div className="f-empty-suggests">
              {SUGGESTIONS.map(s => (
                <button key={s.label} type="button" onClick={() => sendSuggestion(s.text)}>
                  <b>{s.label}</b>
                  <span>{s.hint}</span>
                </button>
              ))}
            </div>
          </div>
        )}
        {messages.map(m => (
          <div key={m.id} className={m.role === 'user' ? 'f-msg f-msg-master' : 'f-msg'}>
            {m.role === 'user' ? (
              <>
                <div className="f-msg-main">
                  <div className="f-msg-meta"><time>{fmtWhen(Date.now())}</time><b>Master</b></div>
                  <div className="f-msg-body">{m.content}</div>
                </div>
                <span className="f-msg-sigil" aria-hidden="true" />
              </>
            ) : (
              <>
                <span className="f-msg-sigil" aria-hidden="true" />
                <div className="f-msg-main">
                  <div className="f-msg-meta">
                    <b>Fairy</b>
                    <time>{fmtWhen(Date.now())} · H.D.D.</time>
                    {tag !== '' && <span className="f-msg-brain" data-brain={brain.kind}>{tag}</span>}
                  </div>
                  <div className="f-msg-body">
                    {m.content}
                    {caretInBubble && m.id === last?.id && <span className="f-caret" aria-hidden="true" />}
                  </div>
                </div>
              </>
            )}
          </div>
        ))}
        {tools.length > 0 && (
          <div aria-label="Tool activity" className="f-readout">
            <div className="f-readout-head"><span>Operational readout</span><span>live · device</span></div>
            {tools.map(t => (
              <div
                key={t.key}
                className="f-readout-row"
                style={{
                  color: t.status === 'error'
                    ? 'var(--f-warn)'
                    : t.status === 'start'
                      ? 'var(--f-cyan)'
                      : 'var(--f-muted)',
                }}
              >
                ▸ {t.label}
                {t.status === 'start'
                  ? ' — executing…'
                  : t.status === 'ok'
                    ? ` — ${t.durationMs ?? 0}ms · ${t.summary ?? 'done'}`
                    : ` — failed · ${t.summary ?? 'error'}`}
              </div>
            ))}
          </div>
        )}
        {streaming && !caretInBubble && (
          <div className="f-typing" aria-label="Fairy is processing">
            Processing<i /><i /><i />
          </div>
        )}
        <div ref={bottomRef} />
      </div>

      {error && (
        <p style={{ color: 'var(--f-danger)', fontFamily: 'var(--f-mono)', fontSize: 10.5, margin: '0 22px 6px' }}>
          {error}
        </p>
      )}
    </div>
  );
}
