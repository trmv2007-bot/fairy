import React, { useEffect, useState } from 'react';
import { STATE_LABELS } from './Orb.js';
import { HoloCore } from './HoloCore.js';
import { AgentAvatar } from './AgentAvatar.js';
import type { ChatController } from './use-chat.js';
import type { PersistedConfigWire, SystemSnapshot } from '../bridge.js';
import type { ConsoleSection, OrbState } from './types.js';

export interface StageProps {
  state: OrbState;
  config: PersistedConfigWire | null;
  brokerOnline: boolean;
  chat: ChatController;
  onOpen: (section: ConsoleSection) => void;
}

interface Observation {
  code: string;
  body: React.ReactNode;
  action: string;
  section: ConsoleSection;
}

/** One honest, actionable observation — derived from measured state only. */
function observe(config: PersistedConfigWire | null, brokerOnline: boolean, snap: SystemSnapshot | null): Observation {
  const providers = config?.cloudProviders.length ?? 0;
  if (providers === 0) {
    return {
      code: 'LINK.00',
      body: <>No model endpoint is linked. I am eloquent, Master, but not omniscient. <em>Authorize a route</em> and I will do the rest.</>,
      action: 'Authorize link',
      section: 'providers',
    };
  }
  if (config?.allowCommandExecution !== true) {
    return {
      code: 'GATE.01',
      body: <>Your command gate is disarmed. I can see the machine; I cannot act on it. <em>You have chosen restraint.</em> I have noted it.</>,
      action: 'Inspect gate',
      section: 'status',
    };
  }
  if (!brokerOnline) {
    return {
      code: 'H.D.D. 02',
      body: <>The native broker is offline. Window enumeration is, for now, <em>a theoretical pleasure</em>. Chat and diagnostics remain available.</>,
      action: 'Read status',
      section: 'status',
    };
  }
  if (snap !== null && snap.memoryTotalMb > 0) {
    const used = Math.round(((snap.memoryTotalMb - snap.memoryFreeMb) / snap.memoryTotalMb) * 100);
    if (used >= 82) {
      return {
        code: 'LOAD.03',
        body: <>Memory pressure is at <em>{used}%</em>. I have already deprioritized myself. It changes nothing, but it is polite.</>,
        action: 'Device readout',
        section: 'status',
      };
    }
  }
  if (config?.allowPointerControl !== true) {
    return {
      code: 'GATE.02',
      body: <>Command execution is armed, but the pointer gate is not. I can run diagnostics; I cannot yet move the cursor for you. <em>Two switches, Master.</em></>,
      action: 'Inspect gates',
      section: 'status',
    };
  }
  const osArmed = config?.allowKeyboardControl === true
    || config?.allowClipboardControl === true
    || config?.allowWindowControl === true
    || config?.allowFileWrite === true
    || config?.allowScreenCapture === true;
  if (!osArmed) {
    return {
      code: 'GATE.03',
      body: <>Pointer control is armed, but the keyboard, clipboard, window, file-write and screenshot gates are not. I can point; I cannot yet type. <em>Seven switches, Master.</em></>,
      action: 'Inspect gates',
      section: 'status',
    };
  }
  return {
    code: 'IDLE.04',
    body: <>All systems nominal. The electricity meter is turning, as agreed. <em>Awaiting instruction.</em></>,
    action: 'Open transmission log',
    section: 'chat',
  };
}

function useSnapshot(): SystemSnapshot | null {
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  useEffect(() => {
    let alive = true;
    const read = (): void => {
      window.fairy.system.snapshot().then(res => {
        if (alive && res.ok && res.snapshot) setSnap(res.snapshot);
      }).catch(() => { /* readout stays as-is */ });
    };
    read();
    const timer = window.setInterval(read, 12_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);
  return snap;
}

function useClock(): string {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const t = window.setInterval(() => setNow(new Date()), 1_000);
    return () => window.clearInterval(t);
  }, []);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${pad(now.getHours())}:${pad(now.getMinutes())}:${pad(now.getSeconds())}`;
}

function TopBar({ state, config, brokerOnline }: { state: OrbState; config: PersistedConfigWire | null; brokerOnline: boolean }): React.ReactElement {
  const clock = useClock();
  const links = config?.activeProviderIds?.length ?? 0;
  const registered = config?.cloudProviders.length ?? 0;
  return (
    <header className="f-topbar">
      <div className="f-brand">
        <span className="f-brand-mark" aria-hidden="true" />
        <div style={{ minWidth: 0 }}>
          <div className="f-brand-name f-wordmark">FAIRY</div>
          <div className="f-brand-sub">Type-III integrated intelligence</div>
        </div>
      </div>
      <div className="f-topmeta">
        <div className="f-topstat">
          <span className="f-label">H.D.D. link</span>
          <strong><span className="f-live-dot" data-off={!brokerOnline} />{brokerOnline ? 'Online' : 'Offline'}</strong>
        </div>
        <div className="f-topstat" data-warn={registered === 0}>
          <span className="f-label">Model route</span>
          <strong>{registered === 0 ? 'Unlinked' : `${links || registered} key${(links || registered) === 1 ? '' : 's'}`}</strong>
        </div>
        <div className="f-topstat">
          <span className="f-label">Assistant state</span>
          <strong style={{ color: state === 'error' || state === 'approval-needed' ? 'var(--f-warn)' : undefined }}>{STATE_LABELS[state]}</strong>
        </div>
        <span className="f-clock" aria-label="Local time">{clock}</span>
      </div>
    </header>
  );
}

function SidePanel({ config, brokerOnline, snap, chat, state, onOpen }: StageProps & { snap: SystemSnapshot | null }): React.ReactElement {
  const obs = observe(config, brokerOnline, snap);
  const lastFairy = [...chat.messages].reverse().find(m => m.role === 'assistant');
  const providers = config?.cloudProviders.length ?? 0;
  const usedPct = snap && snap.memoryTotalMb > 0
    ? Math.round(((snap.memoryTotalMb - snap.memoryFreeMb) / snap.memoryTotalMb) * 100)
    : 0;

  return (
    <aside className="f-side" aria-label="Fairy presence panel">
      <div className="f-side-head">
        <span className="f-label">Presence / live</span>
        <span className="f-label" style={{ color: 'var(--f-cyan)' }}>◈ {STATE_LABELS[state]}</span>
      </div>

      <section className="f-card f-corners" aria-label="Fairy observation">
        <span className="f-card-index" aria-hidden="true">{obs.code.split('.')[0]?.slice(-2)}</span>
        <div className="f-heading">Fairy observes</div>
        <p className="f-observe-text">{obs.body}</p>
        <div className="f-observe-actions">
          <button type="button" className="f-btn" onClick={() => onOpen(obs.section)}>{obs.action}</button>
          <button type="button" className="f-btn f-btn-ghost" onClick={() => onOpen('chat')}>Reply</button>
        </div>
      </section>

      <section className="f-card" aria-label="Last transmission">
        <div className="f-heading">Last transmission</div>
        {lastFairy ? (
          <>
            <div className="f-quote">{lastFairy.content}</div>
            <div className="f-quote-meta">
              <span className="f-label">Fairy · just now</span>
              <button type="button" className="f-btn f-btn-ghost" style={{ padding: '2px 0' }} onClick={() => onOpen('chat')}>Open log ▸</button>
            </div>
          </>
        ) : (
          <p className="f-observe-text" style={{ margin: 0 }}>
            No transmission on record. Say the word and I will begin one — I have
            already prepared the first draft, naturally.
          </p>
        )}
      </section>

      <section className="f-card" aria-label="Link telemetry">
        <div className="f-heading">Terminal telemetry</div>
        <dl className="f-metric">
          <dt>Place</dt>
          <dd>
            {snap
              ? [snap.location?.city, snap.location?.region, snap.location?.country].filter(Boolean).join(', ') || (snap.location?.source === 'none' ? 'not measured' : '—')
              : 'measuring…'}
            {snap?.location?.source && snap.location.source !== 'none' && (
              <span className="f-label" style={{ display: 'block', color: 'var(--f-dim)' }}>fix: {snap.location.source}</span>
            )}
          </dd>
          <dt>Timezone</dt><dd>{snap?.timezone ?? '—'}</dd>
          <dt>Host</dt><dd>{snap ? `${snap.hostname} · ${snap.arch}` : 'measuring…'}</dd>
          <dt>System</dt><dd>{snap ? snap.os : '—'}</dd>
          <dt>CPU</dt><dd>{snap ? `${snap.cpuModel} · ${snap.cores} cores` : '—'}</dd>
          {snap?.gpu && (<><dt>GPU</dt><dd style={{ wordBreak: 'break-word' }}>{snap.gpu}</dd></>)}
          <dt>Memory</dt><dd>{snap ? `${usedPct}%${snap.memoryApproximate ? ' · reported' : ''}` : '—'}</dd>
          <div className="f-mini-bar" aria-label="memory bar"><i style={{ transform: `scaleX(${usedPct / 100})` }} /></div>
          <dt>Power</dt><dd style={{ color: 'var(--f-warn)' }}>{snap?.battery?.hasBattery ? `${Math.round(snap.battery.percent)}%` : 'mains'}</dd>
          <dt>Route</dt><dd>{providers === 0 ? 'none' : `${providers} registered`}</dd>
          <dt>Broker</dt><dd style={{ color: brokerOnline ? 'var(--f-ok)' : 'var(--f-dim)' }}>{brokerOnline ? 'linked' : 'offline'}</dd>
        </dl>
      </section>

      <div className="f-side-foot">
        <span className="f-label">RopeNet alias · Wishing Sprite</span>
        <span className="f-label">Squad Bangboo · Eous standby</span>
        <span className="f-label">Power draw 24/7 · the bill is Master&apos;s</span>
      </div>
    </aside>
  );
}

export function Stage(props: StageProps): React.ReactElement {
  const snap = useSnapshot();
  const { state, onOpen } = props;
  return (
    <>
      <TopBar state={state} config={props.config} brokerOnline={props.brokerOnline} />
      <main className="f-main">
        <section className="f-stage" aria-label="Fairy projection stage">
          <div className="f-stage-top">
            <span className="f-stage-tag">Hollow Deep Dive System · <b>resident intelligence</b></span>
            <span className="f-stage-index">SYS / 03</span>
          </div>
          <div className="f-stage-rail" aria-hidden="true">INTER-KNOT // H.D.D. TERMINAL // {STATE_LABELS[state]}</div>
          <HoloCore state={state} onClick={() => onOpen('chat')} label="stage" />
          <div className="f-stage-foot">
            <button type="button" className="f-engage" onClick={() => onOpen('chat')}>
              Open interface
            </button>
            <span className="f-stage-hint">Tap the sigil or enter the console · she is already listening</span>
          </div>
        </section>
        <SidePanel {...props} snap={snap} />
        <AgentAvatar
          steps={props.chat.steps}
          running={props.chat.streaming}
          onOpen={() => onOpen('chat')}
        />
      </main>
      <footer className="f-ticker" aria-label="Terminal ticker">
        <span className="f-ticker-tag">Inter-Knot wire</span>
        <div className="f-ticker-track">
          <span>
            {tickerFacts(snap)}
          </span>
        </div>
      </footer>
    </>
  );
}

/** Ticker copy built only from measured facts — never a fictional address. */
function tickerFacts(snap: SystemSnapshot | null): React.ReactNode {
  if (snap === null) return <>MEASURING DEVICE <b>…</b> · AWAITING GROUND TRUTH</>;
  const place = [snap.location?.city, snap.location?.region, snap.location?.country].filter(Boolean).join(' / ');
  const memGb = snap.memoryTotalMb > 0 ? (snap.memoryTotalMb / 1024).toFixed(1) : null;
  const items: { label: string; value: string }[] = [];
  items.push({ label: 'LOCATION', value: place === '' ? (snap.timezone ?? 'not measured') : place });
  if (snap.location?.source) items.push({ label: 'FIX', value: snap.location.source.toUpperCase() });
  if (snap.timezone) items.push({ label: 'TZ', value: snap.timezone });
  items.push({ label: 'HOST', value: `${snap.hostname} · ${snap.arch}` });
  items.push({ label: 'OS', value: snap.os });
  items.push({ label: 'CPU', value: `${snap.cores} logical cores` });
  if (memGb !== null) items.push({ label: 'MEM', value: `${memGb} GB${snap.memoryApproximate ? ' (reported)' : ''}` });
  if (snap.gpu) items.push({ label: 'GPU', value: snap.gpu });
  if (snap.battery?.hasBattery) items.push({ label: 'POWER', value: `${Math.round(snap.battery.percent)}% ${snap.battery.isCharging ? 'CHARGING' : 'DISCHARGING'}` });
  items.push({ label: 'TIME', value: new Date().toLocaleTimeString() });
  return (
    <>
      {items.map((item, i) => (
        <React.Fragment key={item.label}>
          {i > 0 ? ' · ' : ''}
          {item.label} <b>{item.value}</b>
        </React.Fragment>
      ))}
    </>
  );
}
