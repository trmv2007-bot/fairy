// Fairy's browser (v1.3). A reader, not a renderer: it fetches a page, shows
// the readable text and the links that actually exist, then navigates by
// following one. The cursor marks where she clicks, so the action is visible
// instead of implied.
import React, { useCallback, useEffect, useState } from 'react';
import type { BrowsedPageWire } from '../bridge.js';

export interface BrowserProps {
  /** URL to open when the panel mounts or when a command supplies one. */
  seedUrl: string;
  onSeedConsumed?: () => void;
}

export function Browser({ seedUrl, onSeedConsumed }: BrowserProps): React.ReactElement {
  const [input, setInput] = useState('');
  const [page, setPage] = useState<BrowsedPageWire | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [cursorLink, setCursorLink] = useState<number | null>(null);

  const open = useCallback(async (target: string) => {
    const url = target.trim();
    if (url === '') return;
    const normalized = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    setLoading(true);
    setError(null);
    setCursorLink(null);
    try {
      const res = await window.fairy.browse.open(normalized);
      if (res.ok && res.page !== undefined) {
        setPage(res.page);
        setInput(res.page.url);
      } else {
        setError(res.error ?? 'page could not be read');
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'browse failed');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (seedUrl.trim() === '') return;
    onSeedConsumed?.();
    void open(seedUrl);
  }, [seedUrl, open, onSeedConsumed]);

  const follow = (href: string, index: number): void => {
    // Show the click before taking it: the cursor lands, then the page changes.
    setCursorLink(index);
    window.setTimeout(() => { void open(href); }, 320);
  };

  return (
    <div className="f-browser">
      <form
        className="f-browser-bar"
        onSubmit={(e) => { e.preventDefault(); void open(input); }}
      >
        <span className="f-label" aria-hidden="true">URL</span>
        <input
          className="f-input f-browser-input"
          value={input}
          onChange={(e) => setInput(e.target.value)}
          placeholder="example.com"
          aria-label="Address"
          spellCheck={false}
        />
        <button type="submit" className="f-btn" disabled={loading || input.trim() === ''}>
          {loading ? 'reading…' : 'open'}
        </button>
      </form>

      <p className="f-browser-note">
        Reader mode: scripts never run, text and links only. Every destination is checked
        against the public-internet guard first.
      </p>

      {error !== null && <div className="f-browser-error" role="alert">{error}</div>}

      {page !== null && (
        <div className="f-browser-page">
          <h3 className="f-browser-title">{page.title}</h3>
          <div className="f-browser-meta">
            <span>{new URL(page.url).hostname}</span>
            <span>read {new Date(page.at).toLocaleTimeString()}</span>
          </div>
          <div className="f-browser-text">{page.text}</div>
          {page.links.length > 0 && (
            <div className="f-browser-links">
              <div className="f-label">Links on this page</div>
              <ul>
                {page.links.map((link, i) => (
                  <li key={link.href} data-cursor={cursorLink === i}>
                    <button type="button" onClick={() => follow(link.href, i)} disabled={loading}>
                      <span className="f-browser-link-text">{link.text}</span>
                      <span className="f-browser-link-host">{safeHost(link.href)}</span>
                    </button>
                    {cursorLink === i && <span className="f-cursor" aria-hidden="true">➤</span>}
                  </li>
                ))}
              </ul>
              {cursorLink !== null && (
                <p className="f-browser-click" aria-live="polite">
                  following link {cursorLink + 1}…
                </p>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

function safeHost(href: string): string {
  try { return new URL(href).hostname; } catch { return ''; }
}
