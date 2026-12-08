// The browser version's Terminal panel: the page's terminal socket (/term on antigem-web's own port, behind the same
// key cookie as /ws) is passed through to the bridge, which runs the shells (agy_ide_bridge pkg/term). The page never
// talks to the bridge itself (it has no bridge token). Shells live in the bridge: a page that reloads reattaches.
import os from 'node:os';
import path from 'node:path';
import WebSocket from 'ws';
import type { BridgeManager } from '../core/bridge/BridgeManager';

/** Output waiting for a slow page: past this the bridge's socket pauses (the shell then waits, like a real terminal). */
const PAGE_BUFFER_MAX = 4 * 1024 * 1024;

const home = (p: string) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

export function proxyTerminal(page: WebSocket, url: URL, bridge: BridgeManager, log: (l: string) => void) {
  const q = new URLSearchParams();
  for (const k of ['id', 'cols', 'rows']) {
    const v = url.searchParams.get(k);
    if (v) q.set(k, v);
  }
  const cwd = url.searchParams.get('cwd');
  if (cwd) q.set('cwd', home(cwd));

  // what the page sends before the bridge's socket is open (its first size, a command to run)
  const pending: { data: WebSocket.RawData; binary: boolean }[] = [];
  let upstream: WebSocket | null = null;
  let paused = false;
  let closed = false;

  const fail = (message: string) => {
    if (page.readyState === WebSocket.OPEN) {
      page.send(JSON.stringify({ type: 'error', message }));
      page.close(1011, 'bridge');
    }
  };

  page.on('message', (data, binary) => {
    if (upstream?.readyState === WebSocket.OPEN) upstream.send(data, { binary });
    else if (pending.length < 256) pending.push({ data, binary });
  });
  page.on('close', () => {
    closed = true;
    // the shell keeps running in the bridge (the page may come back)
    upstream?.close();
  });
  page.on('error', () => upstream?.close());

  bridge
    .ensureRunning()
    .then(() => {
      if (closed) return;
      const up = new WebSocket(bridge.wsUrl(`/api/term/ws?${q}`), { headers: bridge.authHeaders(), perMessageDeflate: false, maxPayload: 64 * 1024 * 1024 });
      upstream = up;
      up.on('open', () => {
        for (const p of pending.splice(0)) up.send(p.data, { binary: p.binary });
      });
      up.on('message', (data, binary) => {
        if (page.readyState !== WebSocket.OPEN) return;
        page.send(data, { binary }, () => {
          if (paused && page.bufferedAmount < PAGE_BUFFER_MAX / 4) {
            paused = false;
            up.resume();
          }
        });
        if (!paused && page.bufferedAmount > PAGE_BUFFER_MAX) {
          paused = true;
          up.pause();
        }
      });
      up.on('unexpected-response', (_req, res) => {
        let body = '';
        res.on('data', (c: Buffer) => (body += c.toString('utf8')));
        res.on('end', () => {
          log(`[term] bridge refused the terminal: HTTP ${res.statusCode} ${body.trim()}`);
          fail(body.trim() || `The bridge refused the terminal (HTTP ${res.statusCode})`);
        });
      });
      up.on('error', (e) => fail(`No terminal: ${e.message}`));
      up.on('close', () => {
        if (page.readyState === WebSocket.OPEN) page.close(1000, 'ended');
      });
    })
    .catch((e) => fail(`The bridge is not running: ${e instanceof Error ? e.message : String(e)}`));
}
