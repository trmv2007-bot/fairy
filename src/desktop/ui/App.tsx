import React, { useCallback, useEffect, useState } from 'react';
import { Stage } from './Stage.js';
import { Panel } from './Panel.js';
import { Console } from './Console.js';
import { Boot } from './Boot.js';
import { AgreementOverlay } from './Agreement.js';
import { useChat } from './use-chat.js';
import { readStoredTheme, readStoredAccent, storeTheme, storeAccent, type ThemeId, type AccentId } from './appearance.js';
import type { OsGateKey, SaveProviderPayload, PersistedConfigWire } from '../bridge.js';

const OS_GATE_LABELS: Record<OsGateKey, string> = {
  allowKeyboardControl: 'Keyboard control',
  allowClipboardControl: 'Clipboard access',
  allowWindowControl: 'Window control',
  allowFileWrite: 'File writing',
  allowScreenCapture: 'Screen capture',
};
import type { ConsoleSection, OrbState } from './types.js';

const RUNTIME_STATES: OrbState[] = ['idle', 'thinking', 'working', 'error', 'paused'];

export function App(): React.ReactElement {
  const [open, setOpen] = useState(false);
  const [section, setSection] = useState<ConsoleSection>('chat');
  const [state, setState] = useState<OrbState>('idle');
  const [config, setConfig] = useState<PersistedConfigWire | null>(null);
  const [booted, setBooted] = useState(false);
  const [poweredOn, setPoweredOn] = useState(false);
  const [brokerOnline, setBrokerOnline] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [theme, setTheme] = useState<ThemeId>(readStoredTheme);
  const [accent, setAccent] = useState<AccentId>(readStoredAccent);
  const chat = useChat();
  const demo = document.documentElement.dataset.demo === 'true';
  const [demoMode, setDemoMode] = useState<string>(() => document.documentElement.dataset.demoMode ?? 'simulation');
  const [demoModel, setDemoModel] = useState<boolean>(() => document.documentElement.dataset.demoModel === 'true');
  useEffect(() => {
    if (!demo) return;
    const onMode = (e: Event): void => {
      const detail = (e as CustomEvent<{ mode?: string; demoModel?: boolean }>).detail;
      if (detail?.mode) setDemoMode(detail.mode);
      if (detail?.demoModel !== undefined) setDemoModel(detail.demoModel === true);
    };
    window.addEventListener('fairy:demo-mode', onMode);
    return () => window.removeEventListener('fairy:demo-mode', onMode);
  }, [demo]);

  useEffect(() => {
    window.fairy.settings.load().then(res => {
      if (res.config) setConfig(res.config);
      else setNotice(res.error ?? 'failed to load settings');
      setBooted(true);
    }).catch(() => {
      setNotice('failed to load settings');
      setBooted(true);
    });
    const offState = window.fairy.chat.onState(e => {
      setState(RUNTIME_STATES.includes(e.state as OrbState) ? (e.state as OrbState) : 'idle');
    });
    const offBroker = window.fairy.chat.onBrokerState(e => setBrokerOnline(e.online));
    const offSettings = window.fairy.settings.onChanged?.(cfg => setConfig(cfg));
    return () => { offState(); offBroker(); offSettings?.(); };
  }, []);

  const hasProvider = (config?.cloudProviders.length ?? 0) > 0;
  const agreementSigned = config?.agreementAcceptedAt !== undefined;

  const onSignAgreement = useCallback(async () => {
    try {
      const res = await window.fairy.settings.acceptAgreement();
      if (res.config) setConfig(res.config);
      if (!res.ok) setNotice(res.error ?? 'agreement failed');
    } catch (err) {
      setNotice(`agreement failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onToggleCommandExecution = useCallback(async (enabled: boolean) => {
    try {
      const res = await window.fairy.settings.setCommandExecution(enabled);
      if (res.config) setConfig(res.config);
      if (!res.ok) setNotice(res.error ?? 'toggle failed');
    } catch (err) {
      setNotice(`toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onTogglePointerControl = useCallback(async (enabled: boolean) => {
    try {
      const res = await window.fairy.settings.setPointerControl(enabled);
      if (res.config) setConfig(res.config);
      setNotice(res.ok
        ? (enabled ? 'Desktop pointer control armed — Fairy shows a cursor before every click' : 'Desktop pointer control disarmed')
        : (res.error ?? 'toggle failed'));
    } catch (err) {
      setNotice(`toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onToggleOsGate = useCallback(async (gate: OsGateKey, enabled: boolean) => {
    const setter = window.fairy.settings.setOsGate;
    if (setter === undefined) {
      setNotice('This OS gate is not available in the current shell.');
      return;
    }
    try {
      const res = await setter(gate, enabled);
      if (res.config) setConfig(res.config);
      const label = OS_GATE_LABELS[gate];
      setNotice(res.ok
        ? (enabled ? `${label} armed — the gate is checked before every call` : `${label} disarmed`)
        : (res.error ?? 'toggle failed'));
    } catch (err) {
      setNotice(`toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onToggleLaunchAtLogin = useCallback(async (enabled: boolean) => {
    const setter = window.fairy.settings.setLaunchAtLogin;
    if (setter === undefined) {
      setNotice('Start with system is not available in the current shell.');
      return;
    }
    try {
      const res = await setter(enabled);
      if (res.config) setConfig(res.config);
      setNotice(res.ok
        ? (enabled ? 'Start with system enabled — verified with the OS' : 'Start with system disabled')
        : (res.error ?? 'launch-at-login change failed'));
    } catch (err) {
      setNotice(`launch-at-login change failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onToggleFloatingOrb = useCallback(async (enabled: boolean) => {
    try {
      const res = await window.fairy.settings.setFloatingOrb(enabled);
      if (res.config) setConfig(res.config);
      setNotice(res.ok ? (enabled ? 'Floating sigil deployed — drag it anywhere' : 'Floating sigil dismissed') : (res.error ?? 'toggle failed'));
    } catch (err) {
      setNotice(`toggle failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onSaveProvider = useCallback(async (payload: SaveProviderPayload) => {
    setSaving(true);
    setNotice(null);
    try {
      const res = await window.fairy.settings.saveProvider(payload);
      if (res.config) setConfig(res.config);
      setNotice(res.ok ? `registered '${payload.endpointId}'` : (res.error ?? 'save failed'));
    } catch (err) {
      setNotice(`save failed: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }, []);

  const onDeleteProvider = useCallback(async (id: string) => {
    try {
      const res = await window.fairy.settings.deleteProvider(id);
      if (res.config) setConfig(res.config);
      setNotice(res.ok ? `removed '${id}'` : (res.error ?? 'delete failed'));
    } catch (err) {
      setNotice(`delete failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, []);

  const onTogglePoolMember = useCallback(async (id: string) => {
    const current = config?.activeProviderIds ?? [];
    const next = current.includes(id) ? current.filter(x => x !== id) : [...current, id];
    try {
      const res = await window.fairy.settings.setActiveProviders(next);
      if (res.config) setConfig(res.config);
      else setNotice(res.error ?? 'pool update failed');
    } catch (err) {
      setNotice(`pool update failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }, [config]);

  const openConsole = useCallback((s: ConsoleSection) => {
    setSection(s);
    setOpen(true);
  }, []);

  const pickSection = useCallback((s: ConsoleSection) => {
    setSection(s);
    setNotice(null);
  }, []);

  const onTheme = useCallback((t: ThemeId) => {
    setTheme(t);
    storeTheme(t);
  }, []);

  const onAccent = useCallback((a: AccentId) => {
    setAccent(a);
    storeAccent(a);
  }, []);

  return (
    <div className="f-shell">
      {!poweredOn && <Boot agreementSigned={agreementSigned} onDone={() => setPoweredOn(true)} />}
      {booted && !agreementSigned && <AgreementOverlay onSign={() => void onSignAgreement()} />}
      {demo && (
        <div className="f-demo-badge" role="note">
          {demoMode === 'live' && demoModel ? (
            <><b>DEMO MODEL</b> · browser preview · replies come from a free, keyless public model — not your provider</>
          ) : demoMode === 'live' ? (
            <><b>PREVIEW LINK</b> · browser preview · replies come from a live model, grounded in your reported specs</>
          ) : (
            <><b>SIMULATION</b> · browser preview · replies are scripted; Electron is the real shell</>
          )}
        </div>
      )}

      <Stage
        state={state}
        config={config}
        brokerOnline={brokerOnline}
        chat={chat}
        onOpen={openConsole}
      />

      <Panel open={open} onClose={() => setOpen(false)}>
        <Console
          section={section}
          onSection={pickSection}
          onClose={() => setOpen(false)}
          state={state}
          config={config}
          brokerOnline={brokerOnline}
          chat={chat}
          hasProvider={hasProvider}
          onOpenProviders={() => openConsole('providers')}
          saving={saving}
          notice={notice}
          onSaveProvider={(p) => void onSaveProvider(p)}
          onDeleteProvider={(id) => void onDeleteProvider(id)}
          onTogglePoolMember={(id) => void onTogglePoolMember(id)}
          onToggleCommandExecution={(enabled) => void onToggleCommandExecution(enabled)}
          onTogglePointerControl={(enabled) => void onTogglePointerControl(enabled)}
          onToggleOsGate={(gate, enabled) => void onToggleOsGate(gate, enabled)}
          onToggleLaunchAtLogin={(enabled) => void onToggleLaunchAtLogin(enabled)}
          onToggleFloatingOrb={(enabled) => void onToggleFloatingOrb(enabled)}
          onSuspend={() => setState('paused')}
          onResume={() => setState('idle')}
          theme={theme}
          accent={accent}
          onTheme={onTheme}
          onAccent={onAccent}
        />
      </Panel>
    </div>
  );
}
