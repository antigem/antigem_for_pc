// The browser tabs connected to antigem-web: what VS Code does with its own dialogs, pickers and pop-ups, the browser
// version asks a tab to do (web.req → web.res). A question goes to every open tab; the first answer wins and the
// others close it.
import { randomUUID } from 'node:crypto';
import type { WebHostToView, WebRequest, WebViewToHost } from '../../shared/web';

interface Tab {
  id: string;
  send(msg: WebHostToView): void;
  visible: boolean;
  focused: boolean;
  /** Desktop notifications in this browser: granted, denied, default (not asked yet) or unsupported. */
  notify: string;
  /** Last time the person did something in it. */
  at: number;
}

interface Pending {
  tabs: Set<string>;
  resolve(value: unknown): void;
  fallback: unknown;
  timer?: NodeJS.Timeout;
}

export class WebTabs {
  private tabs = new Map<string, Tab>();
  private pending = new Map<string, Pending>();
  /** Pop-up buttons: what each runs, given the tab where it was pressed. */
  private actions = new Map<string, (tabId: string) => void>();
  /** Focus or visibility changed (chat notifications only for chats not looked at). */
  onAttention: () => void = () => {};

  add(id: string, send: (msg: WebHostToView) => void) {
    this.tabs.set(id, { id, send, visible: true, focused: true, notify: 'default', at: Date.now() });
  }

  remove(id: string) {
    this.tabs.delete(id);
    // a question only this tab had: answered with its fallback
    for (const [rid, p] of this.pending) {
      p.tabs.delete(id);
      if (!p.tabs.size) this.finish(rid, p.fallback);
    }
    this.onAttention();
  }

  /** The tab did something (each message it sends). */
  touch(id: string) {
    const t = this.tabs.get(id);
    if (t) t.at = Date.now();
  }

  get count() {
    return this.tabs.size;
  }

  /** The tab the person works in: the focused one, else the one used last. */
  private active(): Tab | undefined {
    let best: Tab | undefined;
    for (const t of this.tabs.values()) {
      if (!best || Number(t.focused) - Number(best.focused) > 0 || (t.focused === best.focused && t.at > best.at)) best = t;
    }
    return best;
  }

  /** To the tab the person works in. */
  post(msg: WebHostToView) {
    this.active()?.send(msg);
  }

  broadcast(msg: WebHostToView) {
    for (const t of this.tabs.values()) t.send(msg);
  }

  isVisible(id: string): boolean {
    return this.tabs.get(id)?.visible ?? false;
  }

  anyFocused(): boolean {
    for (const t of this.tabs.values()) if (t.focused && t.visible) return true;
    return false;
  }

  /** Why desktop notifications cannot be shown (null = they can, or no tab is open to tell). */
  alertUnavailable(): string | null {
    const states = [...this.tabs.values()].map((t) => t.notify);
    if (!states.length || states.includes('granted')) return null;
    if (states.includes('default')) return 'Press "Send a test notification" and allow notifications when the browser asks';
    if (states.includes('denied')) return "Notifications are blocked for this page: allow them in the browser's site settings";
    return 'This browser cannot show notifications';
  }

  /**
   * Asks every open tab (or only the active one); resolves with the first answer, or [fallback] when no tab is open,
   * every tab asked closes, or [timeoutMs] passes.
   */
  request<T>(req: WebRequest, fallback: T, opts: { onlyActive?: boolean; timeoutMs?: number } = {}): Promise<T> {
    const targets = opts.onlyActive ? [this.active()].filter((t): t is Tab => !!t) : [...this.tabs.values()];
    if (!targets.length) return Promise.resolve(fallback);
    const id = randomUUID();
    return new Promise<T>((resolve) => {
      const p: Pending = { tabs: new Set(targets.map((t) => t.id)), resolve: resolve as (v: unknown) => void, fallback };
      if (opts.timeoutMs) p.timer = setTimeout(() => this.finish(id, fallback), opts.timeoutMs);
      this.pending.set(id, p);
      for (const t of targets) t.send({ type: 'web.req', id, req });
    });
  }

  /** A button on a pop-up (web.notify): runs [run] when pressed. */
  action(run: (tabId: string) => void): string {
    const id = randomUUID();
    this.actions.set(id, run);
    // pop-ups are short-lived: old buttons are forgotten
    if (this.actions.size > 50) this.actions.delete(this.actions.keys().next().value!);
    return id;
  }

  /** A web.* message from tab [id]. */
  handle(id: string, msg: WebViewToHost) {
    switch (msg.type) {
      case 'web.res': {
        const p = this.pending.get(msg.id);
        if (p) this.finish(msg.id, msg.value === undefined ? p.fallback : msg.value);
        return;
      }
      case 'web.focus': {
        const t = this.tabs.get(id);
        if (!t) return;
        t.visible = !!msg.visible;
        t.focused = !!msg.focused;
        if (typeof msg.notify === 'string') t.notify = msg.notify;
        if (t.focused) t.at = Date.now();
        this.onAttention();
        return;
      }
      case 'web.notifyAction': {
        const run = this.actions.get(msg.actionId);
        this.actions.delete(msg.actionId);
        run?.(id);
        return;
      }
    }
  }

  private finish(id: string, value: unknown) {
    const p = this.pending.get(id);
    if (!p) return;
    this.pending.delete(id);
    if (p.timer) clearTimeout(p.timer);
    for (const tid of p.tabs) this.tabs.get(tid)?.send({ type: 'web.cancel', id });
    p.resolve(value);
  }
}
