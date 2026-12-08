// The only bridge between the UI and the outside world.
// In VS Code: the webview postMessage channel. In a normal browser (dev): a WebSocket to dev/server.ts,
// which runs the same host-side code as the extension. The UI never calls the network itself.
import type { HostToView, ViewToHost } from '@shared/protocol';

type Listener = (msg: HostToView) => void;

declare function acquireVsCodeApi(): {
  postMessage(msg: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
};

const listeners = new Set<Listener>();
const reconnectListeners = new Set<() => void>();
const emit = (msg: HostToView) => listeners.forEach((l) => l(msg));

export const isVsCode = typeof (globalThis as any).acquireVsCodeApi === 'function';

let sendImpl: (msg: ViewToHost) => void;
let getStateImpl: () => unknown = () => undefined;
let setStateImpl: (s: unknown) => void = () => {};

if (isVsCode) {
  const api = acquireVsCodeApi();
  sendImpl = (m) => api.postMessage(m);
  getStateImpl = () => api.getState();
  setStateImpl = (s) => api.setState(s);
  // only the extension (VS Code's webview frame, same origin); never a frame inside the chat: an Interactive App or a
  // video player (other origins) must not be able to fake chats, toasts or settings
  window.addEventListener('message', (e) => {
    if (e.origin !== location.origin) return;
    emit(e.data as HostToView);
  });
} else {
  // A browser tab: the Vite dev page talks to dev/server.ts; the built page is served by antigem-web (src/web), whose
  // socket is on the same address as the page.
  const env = (import.meta as any).env ?? {};
  const url = env.VITE_DEV_HOST ?? (env.DEV ? 'ws://127.0.0.1:5199' : `${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`);
  let ws: WebSocket | null = null;
  let outbox: ViewToHost[] = [];
  let opened = false;
  const connect = () => {
    ws = new WebSocket(url);
    ws.onopen = () => {
      // connected again (sleep, a network drop, the server restarted): the server made a new view for this socket,
      // which knows nothing about this page yet; the page says what it shows first (else the open chat gets no more
      // updates and a running reply looks stuck until a reload), then what was waiting
      if (opened) for (const f of reconnectListeners) f();
      opened = true;
      const pending = outbox;
      outbox = [];
      pending.forEach((m) => ws!.send(JSON.stringify(m)));
    };
    ws.onmessage = (e) => emit(JSON.parse(e.data as string));
    ws.onclose = () => setTimeout(connect, 1000);
  };
  connect();
  sendImpl = (m) => {
    if (ws && ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify(m));
    else outbox.push(m);
  };
  getStateImpl = () => {
    try {
      return JSON.parse(localStorage.getItem('antigem-view-state') ?? 'null');
    } catch {
      return undefined;
    }
  };
  setStateImpl = (s) => {
    try {
      localStorage.setItem('antigem-view-state', JSON.stringify(s));
    } catch {
      /* ignore */
    }
  };
}

export const host = {
  send: (msg: ViewToHost) => sendImpl(msg),
  /** The browser's socket connected again (never in VS Code): [f] runs before the waiting messages go out. */
  onReconnect: (f: () => void) => {
    reconnectListeners.add(f);
    return () => reconnectListeners.delete(f);
  },
  onMessage: (l: Listener) => {
    listeners.add(l);
    return () => listeners.delete(l);
  },
  /** Small per-view UI state that survives the webview being hidden (drawer open, filter…). */
  getState: <T>() => getStateImpl() as T | undefined,
  setState: (s: unknown) => setStateImpl(s),
};
