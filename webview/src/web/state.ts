// The browser version's layout (antigem-web), worked out like VS Code's: the chat list and the explorer (Files /
// Changes) on either side, the editor (file and diff tabs) beside the chat, the terminal below (or at a side, or
// floating). Every part can be resized and moved; sizes and places are remembered. A part with no room on a narrow
// window opens over the chat instead. Everything here is off inside VS Code (`web` is false there): App.tsx only reads
// these signals, and the parts themselves are separate files loaded only in a browser (WebLayer.tsx).
import { batch, createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import { host, isVsCode } from '../host';
import type { IdeOp, WebHostToView, WebViewToHost } from '@shared/web';

export const web = !isVsCode;

export type Side = 'left' | 'right';
export type TermPos = 'bottom' | 'left' | 'right';

/** The chat itself never gets narrower than this beside other parts. */
const CHAT_MIN = 360;
/** The editor beside the chat at least this wide (else it opens over the chat). */
const EDITOR_MIN = 380;
/** What a side part leaves for the middle (chat + editor) at least; with less room it opens over the chat. */
const CENTER_MIN = 520;
const SIDE_MIN = 200;
const TERM_MIN_H = 110;
const TERM_MIN_W = 300;

const DEFAULTS = {
  chatsWidth: 300,
  chatsSide: 'left' as Side,
  explorerWidth: 340,
  explorerSide: 'left' as Side,
  chatWidth: 520,
  chatSide: 'right' as Side,
  termPos: 'bottom' as TermPos,
  termHeight: 300,
  termWidth: 520,
};

const KEY = 'antigem-web-layout';
interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}
interface Saved {
  collapsed?: boolean;
  panel?: boolean;
  panelWidth?: number;
  tab?: 'files' | 'changes';
  chatsWidth?: number;
  chatsSide?: Side;
  explorerSide?: Side;
  chatWidth?: number;
  chatSide?: Side;
  editorHidden?: boolean;
  termOpen?: boolean;
  termPos?: TermPos;
  termFloat?: boolean;
  termMax?: boolean;
  termHeight?: number;
  termWidth?: number;
  termRect?: Rect;
}
const saved: Saved = (() => {
  if (!web) return {};
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Saved;
  } catch {
    return {};
  }
})();
const side = (s: unknown, def: Side): Side => (s === 'left' || s === 'right' ? s : def);
const num = (n: unknown, def: number) => (typeof n === 'number' && Number.isFinite(n) ? n : def);

const [width, setWidth] = createSignal(web ? window.innerWidth : 0);
const [height, setHeight] = createSignal(web ? window.innerHeight : 0);
if (web)
  window.addEventListener('resize', () =>
    batch(() => {
      setWidth(window.innerWidth);
      setHeight(window.innerHeight);
    }),
  );
export const windowSize = () => ({ w: width(), h: height() });

/** The chat list folded away on a wide window (☰ shows it again). */
export const [dockCollapsed, setDockCollapsed] = createSignal(!!saved.collapsed);
export const [chatsWidth, setChatsWidth] = createSignal(num(saved.chatsWidth, DEFAULTS.chatsWidth));
export const [chatsSide, setChatsSide] = createSignal(side(saved.chatsSide, DEFAULTS.chatsSide));
/** The explorer wanted beside the chat (wide window; remembered). */
const [panelWanted, setPanelWanted] = createSignal(saved.panel ?? true);
/** The explorer open over the chat (no room beside it; not remembered). */
const [panelOver, setPanelOver] = createSignal(false);
export const [panelWidth, setPanelWidth] = createSignal(num(saved.panelWidth, DEFAULTS.explorerWidth));
export const [explorerSide, setExplorerSide] = createSignal(side(saved.explorerSide, DEFAULTS.explorerSide));
export const [panelTab, setPanelTab] = createSignal<'files' | 'changes'>(saved.tab ?? 'files');
/** The chat's width beside the editor, and on which side of it. */
export const [chatWidth, setChatWidth] = createSignal(num(saved.chatWidth, DEFAULTS.chatWidth));
export const [chatSide, setChatSide] = createSignal(side(saved.chatSide, DEFAULTS.chatSide));
/** Open editor tabs (the editor's own store sets it): the editor shows only while there are some. */
export const [editorTabCount, setEditorTabCount] = createSignal(0);
export const [editorHidden, setEditorHidden] = createSignal(!!saved.editorHidden);
export const [termOpen, setTermOpen] = createSignal(!!saved.termOpen);
export const [termPos, setTermPos] = createSignal<TermPos>(saved.termPos === 'left' || saved.termPos === 'right' ? saved.termPos : 'bottom');
export const [termFloat, setTermFloat] = createSignal(!!saved.termFloat);
export const [termMax, setTermMax] = createSignal(!!saved.termMax);
export const [termHeight, setTermHeight] = createSignal(num(saved.termHeight, DEFAULTS.termHeight));
export const [termWidth, setTermWidth] = createSignal(num(saved.termWidth, DEFAULTS.termWidth));
export const [termRect, setTermRect] = createSignal<Rect | null>(saved.termRect ?? null);

if (web)
  createRoot(() =>
    createEffect(() => {
      const s: Saved = {
        collapsed: dockCollapsed(),
        panel: panelWanted(),
        panelWidth: panelWidth(),
        tab: panelTab(),
        chatsWidth: chatsWidth(),
        chatsSide: chatsSide(),
        explorerSide: explorerSide(),
        chatWidth: chatWidth(),
        chatSide: chatSide(),
        editorHidden: editorHidden(),
        termOpen: termOpen(),
        termPos: termPos(),
        termFloat: termFloat(),
        termMax: termMax(),
        termHeight: termHeight(),
        termWidth: termWidth(),
        termRect: termRect() ?? undefined,
      };
      try {
        localStorage.setItem(KEY, JSON.stringify(s));
      } catch {
        /* private mode */
      }
    }),
  );

/** Everything back to how it starts (sizes, sides, terminal at the bottom). */
export function resetLayout() {
  batch(() => {
    setChatsWidth(DEFAULTS.chatsWidth);
    setChatsSide(DEFAULTS.chatsSide);
    setPanelWidth(DEFAULTS.explorerWidth);
    setExplorerSide(DEFAULTS.explorerSide);
    setChatWidth(DEFAULTS.chatWidth);
    setChatSide(DEFAULTS.chatSide);
    setTermPos(DEFAULTS.termPos);
    setTermHeight(DEFAULTS.termHeight);
    setTermWidth(DEFAULTS.termWidth);
    setTermFloat(false);
    setTermMax(false);
    setTermRect(null);
    setDockCollapsed(false);
    setPanelWanted(true);
    setEditorHidden(false);
  });
}

// ------------------------------------------------------------------------------------------------ the layout

export interface Part extends Rect {
  /** Beside the chat (else over it). */
  docked: boolean;
}
export interface Splitter extends Rect {
  id: 'chats' | 'explorer' | 'chat' | 'term';
  /** col: dragged sideways; row: up and down. */
  dir: 'col' | 'row';
  /** Which way a drag to the right / down grows the part (+1) or shrinks it (-1). */
  sign: 1 | -1;
}
export interface Layout {
  chats: Part | null;
  explorer: Part | null;
  /** The chat (App.tsx's .screen). */
  chat: Rect;
  editor: Part | null;
  term: (Rect & { mode: 'bottom' | 'left' | 'right' | 'float' | 'max' }) | null;
  splitters: Splitter[];
}

const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(v, Math.max(lo, hi)));

/** The explorer is wanted on screen (beside the chat, or over it on a narrow window). */
const explorerWanted = () => panelWanted() || panelOver();

export const layout = createMemo<Layout>(() => {
  const W = width();
  const H = height();
  let rest = W;
  // the side parts take their room while the middle keeps CENTER_MIN
  const fits = (w: number) => rest - w >= CENTER_MIN;
  const cw = clamp(chatsWidth(), SIDE_MIN, W * 0.4);
  const chatsDocked = !dockCollapsed() && W >= 1000 && fits(cw);
  if (chatsDocked) rest -= cw;
  const ew = clamp(panelWidth(), SIDE_MIN + 60, W * 0.5);
  const explorerDocked = panelWanted() && fits(ew);
  if (explorerDocked) rest -= ew;
  const termShown = termOpen();
  const termSide = termShown && !termFloat() && !termMax() && termPos() !== 'bottom';
  const tw = clamp(termWidth(), TERM_MIN_W, W * 0.6);
  const termSideDocked = termSide && fits(tw);
  if (termSideDocked) rest -= tw;

  // left to right: the outer part of each side first (the chat list outside the explorer, as in VS Code's bars)
  const splitters: Splitter[] = [];
  let left = 0;
  let right = W;
  let chats: Part | null = null;
  let explorer: Part | null = null;
  const place = (id: 'chats' | 'explorer', w: number, s: Side): Part => {
    if (s === 'left') {
      const p = { x: left, y: 0, w, h: H, docked: true };
      left += w;
      splitters.push({ id, dir: 'col', sign: 1, x: left - 3, y: 0, w: 6, h: H });
      return p;
    }
    right -= w;
    splitters.push({ id, dir: 'col', sign: -1, x: right - 3, y: 0, w: 6, h: H });
    return { x: right, y: 0, w, h: H, docked: true };
  };
  if (chatsDocked) chats = place('chats', cw, chatsSide());
  if (explorerDocked) explorer = place('explorer', ew, explorerSide());
  // not docked: over the chat, from its side
  if (!explorerDocked && explorerWanted() && panelOver()) {
    const w = Math.min(520, W * 0.94);
    explorer = { x: explorerSide() === 'left' ? 0 : W - w, y: 0, w, h: H, docked: false };
  }

  let term: Layout['term'] = null;
  if (termSideDocked) {
    if (termPos() === 'left') {
      term = { x: left, y: 0, w: tw, h: H, mode: 'left' };
      left += tw;
      splitters.push({ id: 'term', dir: 'col', sign: 1, x: left - 3, y: 0, w: 6, h: H });
    } else {
      right -= tw;
      term = { x: right, y: 0, w: tw, h: H, mode: 'right' };
      splitters.push({ id: 'term', dir: 'col', sign: -1, x: right - 3, y: 0, w: 6, h: H });
    }
  }

  // the middle: chat and editor, the terminal below them
  const cx = left;
  const cW = Math.max(0, right - left);
  let cH = H;
  if (termShown && termMax() && !termFloat()) {
    term = { x: cx, y: 0, w: cW, h: H, mode: 'max' };
  } else if (termShown && !termFloat() && (termPos() === 'bottom' || !termSideDocked)) {
    const th = clamp(termHeight(), TERM_MIN_H, H - 160);
    cH = H - th;
    term = { x: cx, y: cH, w: cW, h: th, mode: 'bottom' };
    splitters.push({ id: 'term', dir: 'row', sign: -1, x: cx, y: cH - 3, w: cW, h: 6 });
  } else if (termShown && termFloat()) {
    const r = termRect() ?? { w: Math.min(760, W - 80), h: Math.min(420, H - 120), x: W - Math.min(760, W - 80) - 40, y: H - Math.min(420, H - 120) - 40 };
    const w = clamp(r.w, 320, W - 16);
    const h = clamp(r.h, 160, H - 16);
    term = { x: clamp(r.x, 0, W - w), y: clamp(r.y, 0, H - h), w, h, mode: 'float' };
  }

  let chat: Rect = { x: cx, y: 0, w: cW, h: cH };
  let editor: Part | null = null;
  if (editorTabCount() > 0 && !editorHidden()) {
    if (cW >= CHAT_MIN + EDITOR_MIN) {
      const chw = clamp(chatWidth(), CHAT_MIN, cW - EDITOR_MIN);
      if (chatSide() === 'right') {
        editor = { x: cx, y: 0, w: cW - chw, h: cH, docked: true };
        chat = { x: cx + cW - chw, y: 0, w: chw, h: cH };
        splitters.push({ id: 'chat', dir: 'col', sign: -1, x: chat.x - 3, y: 0, w: 6, h: cH });
      } else {
        chat = { x: cx, y: 0, w: chw, h: cH };
        editor = { x: cx + chw, y: 0, w: cW - chw, h: cH, docked: true };
        splitters.push({ id: 'chat', dir: 'col', sign: 1, x: editor.x - 3, y: 0, w: 6, h: cH });
      }
    } else {
      // no room beside the chat: over it (the chat comes back when the editor is hidden)
      editor = { x: cx, y: 0, w: cW, h: cH, docked: false };
    }
  }
  return { chats, explorer, chat, editor, term, splitters };
});

/** A splitter drag: the part's new size from its size at the start and how far the pointer moved. */
export function resizePart(id: Splitter['id'], dir: Splitter['dir'], start: number) {
  const W = width();
  const H = height();
  return (delta: number) => {
    const v = Math.round(start + delta);
    if (id === 'chats') setChatsWidth(clamp(v, SIDE_MIN, W * 0.4));
    else if (id === 'explorer') setPanelWidth(clamp(v, SIDE_MIN + 60, W * 0.5));
    else if (id === 'chat') setChatWidth(Math.max(CHAT_MIN, v));
    else if (dir === 'row') setTermHeight(clamp(v, TERM_MIN_H, H - 160));
    else setTermWidth(clamp(v, TERM_MIN_W, W * 0.6));
  };
}

/** A splitter's part size now (where a drag starts). */
export function partSize(id: Splitter['id'], dir: Splitter['dir']): number {
  const l = layout();
  if (id === 'chats') return l.chats?.w ?? chatsWidth();
  if (id === 'explorer') return l.explorer?.w ?? panelWidth();
  if (id === 'chat') return l.chat.w;
  return dir === 'row' ? (l.term?.h ?? termHeight()) : (l.term?.w ?? termWidth());
}

/** Double-click on a splitter: the part's first size again. */
export function resetPart(id: Splitter['id'], dir: Splitter['dir']) {
  if (id === 'chats') setChatsWidth(DEFAULTS.chatsWidth);
  else if (id === 'explorer') setPanelWidth(DEFAULTS.explorerWidth);
  else if (id === 'chat') setChatWidth(DEFAULTS.chatWidth);
  else if (dir === 'row') setTermHeight(DEFAULTS.termHeight);
  else setTermWidth(DEFAULTS.termWidth);
}

/** The chat list sits beside the chat. */
export const docked = () => web && !!layout().chats;
/** The window is wide enough to dock the chat list (☰ folds / unfolds it instead of sliding it in). */
export const dockRoom = () => web && width() >= 1000 && width() - clamp(chatsWidth(), SIDE_MIN, width() * 0.4) >= CENTER_MIN;
/** The explorer sits beside the chat. */
export const panelDocked = () => web && !!layout().explorer?.docked;
/** The explorer is open over the chat. */
export const panelOverlay = () => web && !!layout().explorer && !layout().explorer!.docked;
export const panelShown = () => panelDocked() || panelOverlay();
/** The editor is on screen (beside the chat or over it). */
export const editorShown = () => web && !!layout().editor;

export function togglePanel(open?: boolean) {
  const want = open ?? !panelShown();
  batch(() => {
    if (!want) {
      setPanelWanted(false);
      setPanelOver(false);
      return;
    }
    setPanelWanted(true);
    // no room beside the chat: over it
    setPanelOver(!layout().explorer?.docked);
  });
}

export function toggleTerminal(open?: boolean) {
  setTermOpen((o) => open ?? !o);
}

// the chat's place: App.tsx's .screen and the docked chat list follow these (web.css: .app.web-layout)
if (web)
  createRoot(() =>
    createEffect(() => {
      const l = layout();
      const s = document.documentElement.style;
      s.setProperty('--wl-chat-x', `${l.chat.x}px`);
      s.setProperty('--wl-chat-w', `${l.chat.w}px`);
      s.setProperty('--wl-chat-h', `${l.chat.h}px`);
      s.setProperty('--wl-chats-x', `${l.chats?.x ?? 0}px`);
      s.setProperty('--wl-chats-w', `${l.chats?.w ?? chatsWidth()}px`);
    }),
  );

// ------------------------------------------------------------------------------------------------ messages

/** A web.* message to antigem-web. */
export function sendWeb(msg: WebViewToHost) {
  host.send(msg as never);
}

/** web.* messages from antigem-web (they come through the same channel as the rest). */
export function onWeb(listener: (msg: WebHostToView) => void): () => void {
  return host.onMessage((m) => {
    const t = (m as { type?: unknown }).type;
    if (typeof t === 'string' && t.startsWith('web.')) listener(m as unknown as WebHostToView);
  }) as () => void;
}

let seq = 0;
const waiting = new Map<string, { resolve(v: unknown): void; reject(e: Error): void }>();
if (web)
  onWeb((m) => {
    if (m.type !== 'web.ide.res') return;
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.ok) w.resolve(m.data);
    else w.reject(new Error(m.error || 'failed'));
  });

/** Files, git and terminals through the bridge (src/web/ide.ts). */
export function ide<T>(op: IdeOp): Promise<T> {
  const id = `ide-${++seq}-${Date.now().toString(36)}`;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    sendWeb({ type: 'web.ide', id, op });
    setTimeout(() => {
      if (waiting.delete(id)) reject(new Error('No answer (is AntiGem still running?)'));
    }, 70_000);
  });
}
