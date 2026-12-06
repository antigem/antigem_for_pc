// What every agent chat needs the user for, without opening it (the app's data/attention/AttentionHub.kt): working,
// waiting for an approval or an answer, finished or failed, the step it is on. Claude, OpenCode and Codex chats come
// from the bridge's attention feed (GET /api/attention after connecting, then `attention` messages on its /ws socket,
// only when something changes); Antigravity chats from the chat-list stream AgyBackend follows anyway. Nothing here
// polls or reads a chat. Only the floating pet uses it (badge, reactions, glance): it never sends a notification.
import WebSocket from 'ws';
import type { AgentKind } from '../../shared/model';
import type { AttentionChatView, AttentionItemView } from '../../shared/protocol';
import type { BridgeManager } from './bridge/BridgeManager';
import type { AgyBackend } from './agy/AgyBackend';
import type { Logger } from './types';

const FROM_BRIDGE: Record<string, AgentKind> = { claude: 'CLAUDE', opencode: 'OPENCODE', codex: 'CODEX' };
const TO_BRIDGE: Partial<Record<AgentKind, string>> = { CLAUDE: 'claude', OPENCODE: 'opencode', CODEX: 'codex' };
/** Finished chats are kept this long (the glance shows the last half hour). */
const KEEP_ENDED_MS = 30 * 60_000;

const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const str = (v: unknown) => (typeof v === 'string' ? v : '');
const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : 0);

/** The item can be answered without opening the chat (the app's AttentionHub.canAnswerOutside). */
function answerable(agent: AgentKind, kind: AttentionItemView['kind'], options: string[]): boolean {
  if (kind === 'approval') return true;
  if (kind === 'question') return agent === 'CLAUDE' && options.length > 0;
  return false; // a plan review: DeepSeek Harness only
}

function parseChat(o: any): { seq: number; chat: AttentionChatView } | null {
  const agent = FROM_BRIDGE[str(o?.agent)];
  const id = str(o?.id);
  if (!agent || !id) return null;
  const waiting: AttentionItemView[] = (Array.isArray(o.waiting) ? o.waiting : [])
    .map((w: any): AttentionItemView | null => {
      const wid = str(w?.id);
      if (!wid) return null;
      const kind = (['approval', 'question', 'plan'].includes(w.kind) ? w.kind : 'approval') as AttentionItemView['kind'];
      const options = (Array.isArray(w.options) ? w.options : []).map(str).filter((x: string) => x.trim());
      return { id: wid, kind, tool: str(w.tool), text: str(w.text), detail: str(w.detail), options, since: num(w.since), answerable: answerable(agent, kind, options) };
    })
    .filter(Boolean);
  const state = (['working', 'done', 'error', 'stopped'].includes(o.state) ? o.state : 'done') as AttentionChatView['state'];
  const step = o.step && str(o.step.kind) ? { kind: str(o.step.kind), text: str(o.step.text) } : null;
  return {
    seq: num(o.seq),
    chat: { agent, id, state, step, waiting, started: num(o.started), ended: num(o.ended), final: str(o.final), error: str(o.error) },
  };
}

export interface AttentionDeps {
  bridge: BridgeManager;
  agy(): AgyBackend | undefined;
  /** Something changed (the host sends the list to the views, coalesced). */
  onChange(): void;
  log: Logger;
}

export class AttentionFeed {
  /** The bridge's chats by "agent\0id". */
  private fromBridge = new Map<string, { seq: number; chat: AttentionChatView }>();
  private ws: WebSocket | null = null;
  private retry: NodeJS.Timeout | null = null;
  private backoff = 1000;
  private disposed = false;

  constructor(private deps: AttentionDeps) {
    const agy = deps.agy();
    if (agy) agy.attentionChanged = () => deps.onChange();
  }

  /** Every chat that works, waits, or finished in the last half hour. */
  chats(): AttentionChatView[] {
    const cutoff = Date.now() - KEEP_ENDED_MS;
    const all = [...[...this.fromBridge.values()].map((e) => e.chat), ...(this.deps.agy()?.attentionChats() ?? [])];
    return all.filter((c) => c.state === 'working' || c.waiting.length > 0 || c.ended >= cutoff);
  }

  /** Follows the bridge's feed (idempotent; reconnects while the bridge runs). */
  start() {
    if (this.disposed || this.ws || this.retry) return;
    const bridge = this.deps.bridge;
    if (bridge.suspended || bridge.state !== 'running') return this.later(5000);
    let ws: WebSocket;
    try {
      ws = new WebSocket(bridge.wsUrl('/ws'), { headers: bridge.authHeaders() });
    } catch (e) {
      this.deps.log(`[attention] ${errText(e)}`);
      return this.later(this.backoff);
    }
    this.ws = ws;
    ws.on('open', () => {
      this.backoff = 1000;
      void this.readAll();
    });
    ws.on('message', (data) => {
      let m: any;
      try {
        m = JSON.parse(String(data));
      } catch {
        return;
      }
      if (m?.type !== 'attention') return;
      const c = parseChat(m.chat);
      if (!c) return;
      const k = `${c.chat.agent}\0${c.chat.id}`;
      const cur = this.fromBridge.get(k);
      if (cur && cur.seq >= c.seq) return;
      this.fromBridge.set(k, c);
      this.deps.onChange();
    });
    ws.on('error', () => undefined);
    ws.on('close', () => {
      if (this.ws === ws) this.ws = null;
      if (this.disposed) return;
      const d = this.backoff;
      this.backoff = Math.min(this.backoff * 2, 30_000);
      this.later(d);
    });
  }

  private later(ms: number) {
    if (this.disposed || this.retry) return;
    this.retry = setTimeout(() => {
      this.retry = null;
      this.start();
    }, ms);
  }

  /** After (re)connecting: everything the bridge knows, which replaces what came from it before. */
  private async readAll() {
    try {
      const res = await this.deps.bridge.fetch('/api/attention', { signal: AbortSignal.timeout(10_000) });
      // a bridge from before the feed answers 404: nothing to read
      if (!res.ok) return;
      const o = (await res.json()) as { chats?: unknown[] };
      const next = new Map<string, { seq: number; chat: AttentionChatView }>();
      for (const raw of o.chats ?? []) {
        const c = parseChat(raw);
        if (c) next.set(`${c.chat.agent}\0${c.chat.id}`, c);
      }
      this.fromBridge = next;
      this.deps.onChange();
    } catch (e) {
      this.deps.log(`[attention] reading the feed: ${errText(e)}`);
    }
  }

  /** Approves, denies or answers [itemId] of [chatId] (the app's AttentionHub.answer). */
  async answer(agent: AgentKind, chatId: string, itemId: string, action: 'approve' | 'deny' | 'answer', answer?: string): Promise<void> {
    if (agent === 'AGY') {
      const agy = this.deps.agy();
      if (!agy) throw new Error('Antigravity is not running');
      return agy.answerWaiting(chatId, itemId, action === 'approve');
    }
    const name = TO_BRIDGE[agent];
    if (!name) throw new Error('This agent cannot be answered from here');
    const res = await this.deps.bridge.fetch('/api/attention/answer', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ agent: name, chat_id: chatId, item_id: itemId, action, ...(answer != null ? { answer } : {}) }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      let msg = '';
      try {
        msg = str(JSON.parse(text)?.error);
      } catch {
        /* not JSON */
      }
      throw new Error(msg || `HTTP ${res.status}`);
    }
    // shown as answered at once (the feed says the same a moment later)
    const k = `${agent}\0${chatId}`;
    const cur = this.fromBridge.get(k);
    if (cur) {
      this.fromBridge.set(k, { ...cur, chat: { ...cur.chat, waiting: cur.chat.waiting.filter((w) => w.id !== itemId) } });
      this.deps.onChange();
    }
  }

  dispose() {
    this.disposed = true;
    if (this.retry) clearTimeout(this.retry);
    this.retry = null;
    this.ws?.close();
    this.ws = null;
    const agy = this.deps.agy();
    if (agy) agy.attentionChanged = null;
  }
}
