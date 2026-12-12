// Measured readouts (v0.7 restyle): device snapshot + key-pool routing, both
// pulled live from the main process. Nothing here is invented.
import React, { useEffect, useState } from 'react';
import type { PoolStatusWire, SystemSnapshot } from '../bridge.js';

export function DeviceReadout(): React.ReactElement {
  const [snap, setSnap] = useState<SystemSnapshot | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [pinning, setPinning] = useState(false);
  const [pinNote, setPinNote] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = (): void => {
      window.fairy.system.snapshot().then(res => {
        if (!alive) return;
        if (res.ok && res.snapshot) { setSnap(res.snapshot); setErr(null); }
        else setErr(res.error ?? 'snapshot failed');
      }).catch(() => { if (alive) setErr('snapshot failed'); });
    };
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  const pin = async (): Promise<void> => {
    const refine = window.fairy.system.refineLocation;
    if (!refine) { setPinNote('this shell cannot re-measure location'); return; }
    setPinning(true);
    setPinNote(null);
    try {
      const res = await refine();
      if (res.ok && res.snapshot) {
        setSnap(res.snapshot);
        setPinNote(res.snapshot.location?.source === 'device' ? 'pinned to device position' : 'permission denied — using timezone');
      } else {
        setPinNote(res.error ?? 'location refresh failed');
      }
    } catch {
      setPinNote('location refresh failed');
    } finally {
      setPinning(false);
    }
  };

  if (err) return <p style={{ color: 'var(--f-warn)', fontFamily: 'var(--f-mono)', fontSize: 11 }}>{err}</p>;
  if (!snap) return <p className="f-label">measuring device…</p>;

  const usedMb = Math.max(0, snap.memoryTotalMb - snap.memoryFreeMb);
  const usedPct = snap.memoryTotalMb > 0 ? Math.round((usedMb / snap.memoryTotalMb) * 100) : 0;
  const batteryText = snap.battery === null
    ? 'no battery · mains'
    : snap.battery.hasBattery
      ? `${snap.battery.percent >= 0 ? `${Math.round(snap.battery.percent)}%` : 'level unknown'} · ${snap.battery.isCharging ? 'charging' : 'discharging'}`
      : 'no battery · mains';
  const place = [snap.location?.city, snap.location?.region, snap.location?.country].filter(Boolean).join(', ');
  const memoryTotal = snap.memoryTotalMb > 0
    ? `${usedMb.toLocaleString()} / ${snap.memoryTotalMb.toLocaleString()} MB${snap.memoryApproximate ? ' (reported)' : ''}`
    : 'not exposed in this shell';

  return (
    <div aria-label="Device readout">
      <div className="f-heading" style={{ marginTop: 0 }}>Device readout</div>
      <div className="f-row">
        <span className="f-label">Location</span>
        <strong style={{ textAlign: 'right', fontSize: 12 }}>
          {place !== '' ? place : snap.timezone ?? 'not measured'}
          {snap.location?.source && (
            <span className="f-label" style={{ display: 'block', color: 'var(--f-dim)' }}>
              fix: {snap.location.source}
              {snap.location.latitude !== null && snap.location.longitude !== null
                ? ` · ${snap.location.latitude.toFixed(3)}, ${snap.location.longitude.toFixed(3)}`
                : ''}
            </span>
          )}
          <button
            type="button"
            className="f-btn f-btn-ghost"
            style={{ marginTop: 5, padding: '2px 0', fontSize: 10 }}
            onClick={() => { void pin(); }}
            disabled={pinning}
          >
            {pinning ? 'measuring position…' : 'Use device position'}
          </button>
          {pinNote && <span className="f-label" style={{ display: 'block', color: 'var(--f-warn)' }}>{pinNote}</span>}
        </strong>
      </div>
      <div className="f-row"><span className="f-label">Timezone · locale</span><strong style={{ textAlign: 'right', fontSize: 12 }}>{snap.timezone ?? '—'} · {snap.locale ?? '—'}</strong></div>
      <div className="f-row"><span className="f-label">Operating system</span><strong style={{ textAlign: 'right', wordBreak: 'break-all', fontSize: 12 }}>{snap.os} · {snap.arch}</strong></div>
      <div className="f-row"><span className="f-label">Hostname · user</span><strong>{snap.hostname} · {snap.user}</strong></div>
      <div className="f-row"><span className="f-label">CPU</span><strong style={{ textAlign: 'right', fontSize: 11.5 }}>{snap.cpuModel} ×{snap.cores}</strong></div>
      {snap.gpu && <div className="f-row"><span className="f-label">GPU</span><strong style={{ textAlign: 'right', fontSize: 11.5, wordBreak: 'break-word', maxWidth: '62%' }}>{snap.gpu}</strong></div>}
      <div className="f-row">
        <span className="f-label">Memory</span>
        <strong style={{ textAlign: 'right' }}>
          {memoryTotal}
          {snap.memoryTotalMb > 0 && (
            <span
              aria-label="memory bar"
              style={{ display: 'block', marginTop: 5, height: 3, width: 150, background: 'var(--f-line)', overflow: 'hidden', marginLeft: 'auto' }}
            >
              <span style={{ display: 'block', height: 3, width: `${usedPct}%`, background: usedPct > 85 ? 'var(--f-warn)' : 'var(--f-cyan)' }} />
            </span>
          )}
        </strong>
      </div>
      <div className="f-row"><span className="f-label">Power</span><strong style={{ color: 'var(--f-warn)' }}>{batteryText}</strong></div>
      <div className="f-row"><span className="f-label">{snap.uptimeIsSession ? 'Session' : 'Uptime'}</span><strong>{snap.uptimeHours.toLocaleString()} h</strong></div>
      <div className="f-row">
        <span className="f-label">Display · net ifaces</span>
        <strong style={{ textAlign: 'right' }}>
          {snap.screen
            ? `${snap.screen.width}×${snap.screen.height} @${snap.screen.dpr}x`
            : snap.displays.length > 0
              ? snap.displays.map(d => `${d.width}×${d.height}`).join(' · ')
              : 'unknown'}
          {snap.source === 'electron' ? ` · ${snap.networkInterfaces} iface${snap.networkInterfaces === 1 ? '' : 's'}` : ''}
        </strong>
      </div>
      {snap.connection && <div className="f-row"><span className="f-label">Link</span><strong>{snap.connection}</strong></div>}
      {snap.storageQuotaMb !== undefined && (
        <div className="f-row"><span className="f-label">Storage used</span><strong>{snap.storageUsageMb ?? 0} / {snap.storageQuotaMb} MB</strong></div>
      )}
      <div className="f-row"><span className="f-label">Runtime</span><strong style={{ textAlign: 'right' }}>electron {snap.runtime.electron} · node {snap.runtime.node} · chrome {snap.runtime.chrome}</strong></div>
    </div>
  );
}

export function PoolReadout(): React.ReactElement {
  const [snap, setSnap] = useState<PoolStatusWire | null>(null);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => {
    let alive = true;
    const refresh = (): void => {
      window.fairy.settings.poolStatus().then(res => {
        if (!alive) return;
        if (res.ok && res.status) { setSnap(res.status); setErr(null); }
        else setErr(res.error ?? 'pool status failed');
      }).catch(() => { if (alive) setErr('pool status failed'); });
    };
    refresh();
    const timer = window.setInterval(refresh, 10_000);
    return () => { alive = false; window.clearInterval(timer); };
  }, []);

  if (err) return <p style={{ color: 'var(--f-warn)', fontFamily: 'var(--f-mono)', fontSize: 11 }}>{err}</p>;
  if (!snap) return <p className="f-label">reading key pool…</p>;
  const cooling = snap.cooling.map(c => `${c.id} (${c.reason})`).join(' · ');

  return (
    <div aria-label="Key pool readout">
      <div className="f-heading">Key pool</div>
      <div className="f-row">
        <span className="f-label">Active keys</span>
        <strong>
          {snap.activeIds.length} of {snap.registered} · round-robin
          {snap.activeIds.length > 0 && (
            <span style={{ display: 'block', marginTop: 2, fontSize: 10.5, color: 'var(--f-muted)' }}>{snap.activeIds.join(' · ')}</span>
          )}
        </strong>
      </div>
      <div className="f-row"><span className="f-label">Last key used</span><strong>{snap.lastUsedId ?? '—'}</strong></div>
      <div className="f-row">
        <span className="f-label">Cooling keys</span>
        <strong style={{ color: snap.cooling.length > 0 ? 'var(--f-warn)' : 'var(--f-dim)' }}>{snap.cooling.length > 0 ? cooling : 'none'}</strong>
      </div>
      <div className="f-row"><span className="f-label">Routed · failovers</span><strong>{snap.requests} · {snap.failovers}</strong></div>
    </div>
  );
}
