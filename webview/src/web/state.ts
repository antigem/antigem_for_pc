// The browser version's layout (antigem-web), worked out like VS Code's, in two groups that always stay together:
// - the code group: the explorer (Files / Changes) at the window's edge and the editor (file and diff tabs) next to it,
//   so files open beside the explorer they were picked in;
// - the chat group: the chat and its chat list, the list right beside the chat (left or right of it).
// By default: side panel | editor | chat (VS Code's sidebar, editor and a chat on the right), the chat list opening
// over the chat with ☰ (docked beside the chat is a choice). The editor's room
// stays when its last tab closes (an empty editor, as in VS Code) until it is hidden. The terminal goes below the editor
// (VS Code's panel; below the chat group when there is no editor), or at a side, floating, maximized. Every part can be
// resized and moved; sizes and places are remembered. The chat list either takes room ("docked") or opens over the chat
// with ☰ ("overlay"); any part with no room on a narrow window opens over the chat instead. Everything here is off
// inside VS Code (`web` is false there): App.tsx only reads these signals, and the parts themselves are separate files
// loaded only in a browser (WebLayer.tsx).
import { batch, createEffect, createMemo, createRoot, createSignal } from 'solid-js';
import { host, isVsCode } from '../host';
import type { IdeOp, WebHostToView, WebViewToHost } from '@shared/web';
import type { MenuItem } from '../ui/primitives';

export const web = !isVsCode;
/**
 * This page is a chat in one of the main page's editor tabs (`?embed=chat`, an iframe EditorArea makes): only the chat,
 * its list over it with ☰ (never docked: one per chat tab would crowd the page); no side panel, editor, terminal, pet or
 * start-up notices; it never reads or writes the main page's saved layout, and passes file / terminal actions up.
 */
export const embedded = web && new URLSearchParams(location.search).get('embed') === 'chat';
/** The main page's tab this chat is in. */
export const embedTab = embedded ? (new URLSearchParams(location.search).get('tab') ?? '') : '';

export type Side = 'left' | 'right';
/** The side panel's tabs: Files, Changes (git), Chats (the chat list there too). */
export type PanelTab = 'files' | 'changes' | 'chats';
export type TermPos = 'bottom' | 'left' | 'right';
/** The chat list takes room beside the chat (docked) or opens over it with ☰ (overlay). */
export type ListMode = 'docked' | 'overlay';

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
  chatsWidth: 270,
  chatsSide: 'left' as Side,
  chatsMode: 'overlay' as ListMode,
  explorerWidth: 290,
  explorerSide: 'left' as Side,
  chatWidth: 520,
  termPos: 'bottom' as TermPos,
  termHeight: 300,
  termWidth: 520,
};

// 4: side panel | editor | chat, the chat list over the chat with ☰ (overlay; docked is a choice), for everyone
// (2026-12-08). Older saved layouts are dropped, not read: their sides and sizes were made for other defaults.
const KEY = 'antigem-web-layout4';
const OLD_KEYS = ['antigem-web-layout', 'antigem-web-layout2', 'antigem-web-layout3'];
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
  tab?: PanelTab;
  chatsWidth?: number;
  chatsSide?: Side;
  chatsMode?: ListMode;
  explorerSide?: Side;
  chatWidth?: number;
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
  if (!web || embedded) return {};
  try {
    for (const k of OLD_KEYS) localStorage.removeItem(k);
  } catch {
    /* private mode */
  }
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Saved;
  } catch {
    return {};
  }
})();
const side = (s: unknown, def: Side): Side => (s === 'left' || s === 'right' ? s : def);
const num = (n: unknown, def: number) => (typeof n === 'number' && Number.isFinite(n) ? n : def);
export const otherSide = (s: Side): Side => (s === 'left' ? 'right' : 'left');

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

/** The chat list folded away (docked mode; ☰ shows it again). */
export const [dockCollapsed, setDockCollapsed] = createSignal(!!saved.collapsed);
export const [chatsWidth, setChatsWidth] = createSignal(num(saved.chatsWidth, DEFAULTS.chatsWidth));
/** The chat list on this side of the chat. */
export const [chatsSide, setChatsSide] = createSignal(side(saved.chatsSide, DEFAULTS.chatsSide));
export const [chatsMode, setChatsMode] = createSignal<ListMode>(
  embedded ? 'overlay' : saved.chatsMode === 'docked' || saved.chatsMode === 'overlay' ? saved.chatsMode : DEFAULTS.chatsMode,
);
/** The explorer wanted beside the chat (wide window; remembered). */
const [panelWanted, setPanelWanted] = createSignal(!embedded && (saved.panel ?? true));
/** The explorer open over the chat (no room beside it; not remembered). */
const [panelOver, setPanelOver] = createSignal(false);
export const [panelWidth, setPanelWidth] = createSignal(num(saved.panelWidth, DEFAULTS.explorerWidth));
/** The code group's side: the explorer at this edge of the window, the editor next to it; the chat group on the other. */
export const [explorerSide, setExplorerSide] = createSignal(side(saved.explorerSide, DEFAULTS.explorerSide));
/**
 * The folder the side panel (Files, Changes, Go to file, new terminals) shows when picked by hand: the Files header's
 * folder switcher, or a chat's "Show in Files". Null: it follows the main chat. Per browser tab (sessionStorage).
 */
const PIN_KEY = 'antigem-web-files-root';
const [pinned, setPinned] = createSignal<string | null>(
  (() => {
    if (!web || embedded) return null;
    try {
      return sessionStorage.getItem(PIN_KEY);
    } catch {
      return null;
    }
  })(),
);
export const pinnedRoot = pinned;
export function setPinnedRoot(p: string | null) {
  setPinned(p);
  try {
    if (p) sessionStorage.setItem(PIN_KEY, p);
    else sessionStorage.removeItem(PIN_KEY);
  } catch {
    /* private mode */
  }
}
/** More items for the chat header's ⋯ menu (the browser version's "Show in Files"); set by WebLayer. */
export const [chatMenuExtra, setChatMenuExtra] = createSignal<(() => MenuItem[]) | null>(null);

export const [panelTab, setPanelTab] = createSignal<PanelTab>(saved.tab === 'changes' || saved.tab === 'chats' ? saved.tab : 'files');
/** The chat's width while the editor is beside it (the editor takes the rest). */
export const [chatWidth, setChatWidth] = createSignal(num(saved.chatWidth, DEFAULTS.chatWidth));
/** Open editor tabs (the editor's own store sets it). */
export const [editorTabCount, setEditorTabCount] = createSignal(0);
/**
 * The editor hidden by the person (its tabs stay open). Not hidden, it keeps its room even with no tab open (an empty
 * editor, as in VS Code: closing the last tab does not move the chat); opening a file shows it again.
 */
export const [editorHidden, setEditorHidden] = createSignal(embedded || !!saved.editorHidden);
export const [termOpen, setTermOpen] = createSignal(!!saved.termOpen);
export const [termPos, setTermPos] = createSignal<TermPos>(saved.termPos === 'left' || saved.termPos === 'right' ? saved.termPos : 'bottom');
export const [termFloat, setTermFloat] = createSignal(!!saved.termFloat);
export const [termMax, setTermMax] = createSignal(!!saved.termMax);
export const [termHeight, setTermHeight] = createSignal(num(saved.termHeight, DEFAULTS.termHeight));
export const [termWidth, setTermWidth] = createSignal(num(saved.termWidth, DEFAULTS.termWidth));
export const [termRect, setTermRect] = createSignal<Rect | null>(saved.termRect ?? null);

if (web && !embedded)
  createRoot(() =>
    createEffect(() => {
      const s: Saved = {
        collapsed: dockCollapsed(),
        panel: panelWanted(),
        panelWidth: panelWidth(),
        tab: panelTab(),
        chatsWidth: chatsWidth(),
        chatsSide: chatsSide(),
        chatsMode: chatsMode(),
        explorerSide: explorerSide(),
        chatWidth: chatWidth(),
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
    setChatsMode(DEFAULTS.chatsMode);
    setPanelWidth(DEFAULTS.explorerWidth);
    setExplorerSide(DEFAULTS.explorerSide);
    setChatWidth(DEFAULTS.chatWidth);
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
  /** The chat list taking room beside the chat (null: folded away, overlay mode, or no room). */
  chats: Part | null;
  /** Where the chat list opens over the chat (overlay mode, or no room to dock it). */
  chatsOver: Rect;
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

type ColId = 'chats' | 'explorer' | 'editor' | 'chat' | 'term';

export const layout = createMemo<Layout>(() => {
  const W = width();
  const H = height();
  // the side parts take their room while the middle (chat + editor) keeps CENTER_MIN
  let rest = W;
  const fits = (w: number) => rest - w >= CENTER_MIN;
  const lw = clamp(chatsWidth(), SIDE_MIN, W * 0.4);
  const chatsDocked = chatsMode() === 'docked' && !dockCollapsed() && W >= 1000 && fits(lw);
  if (chatsDocked) rest -= lw;
  const ew = clamp(panelWidth(), SIDE_MIN + 60, W * 0.5);
  const explorerDocked = panelWanted() && fits(ew);
  if (explorerDocked) rest -= ew;
  const termShown = termOpen();
  const tw = clamp(termWidth(), TERM_MIN_W, W * 0.6);
  const termSideDocked = termShown && !termFloat() && !termMax() && termPos() !== 'bottom' && fits(tw);
  if (termSideDocked) rest -= tw;
  const hasTabs = editorTabCount() > 0;
  const editorWanted = !editorHidden();
  const editorDocked = editorWanted && rest >= CHAT_MIN + EDITOR_MIN;
  const cw = editorDocked ? clamp(chatWidth(), CHAT_MIN, rest - EDITOR_MIN) : rest;

  // left to right: the code group on the explorer's side (explorer at the edge, the editor inside), the chat group on
  // the other (the chat list on its side of the chat); a terminal at a side goes at that edge
  const code = explorerSide();
  const codeCols: [ColId, number][] = [];
  if (explorerDocked) codeCols.push(['explorer', ew]);
  if (editorDocked) codeCols.push(['editor', rest - cw]);
  const chatCols: [ColId, number][] = chatsSide() === 'left' ? [['chats', lw], ['chat', cw]] : [['chat', cw], ['chats', lw]];
  const chatGroup = chatCols.filter(([id]) => id !== 'chats' || chatsDocked);
  const cols: [ColId, number][] = code === 'left' ? [...codeCols, ...chatGroup] : [...chatGroup, ...codeCols.reverse()];
  if (termSideDocked) {
    if (termPos() === 'left') cols.unshift(['term', tw]);
    else cols.push(['term', tw]);
  }
  // full-height bars (the terminal at the bottom spans what is between them): with an editor, everything but the editor
  // (VS Code's panel under the editor); without one, the explorer and a side terminal (the panel under the chat group)
  const bar = (id: ColId) => (editorDocked ? id !== 'editor' : id === 'term' || id === 'explorer');
  let a = 0;
  while (a < cols.length && bar(cols[a][0])) a++;
  let b = cols.length - 1;
  while (b >= a && bar(cols[b][0])) b--;
  const xs: number[] = [];
  let x = 0;
  for (const [, w] of cols) {
    xs.push(x);
    x += w;
  }
  const midX = a <= b ? xs[a] : 0;
  const midW = a <= b ? xs[b] + cols[b][1] - midX : W;

  let term: Layout['term'] = null;
  let midH = H;
  if (termShown && termMax() && !termFloat()) term = { x: midX, y: 0, w: midW, h: H, mode: 'max' };
  else if (termShown && termFloat()) {
    const r = termRect() ?? { w: Math.min(760, W - 80), h: Math.min(420, H - 120), x: W - Math.min(760, W - 80) - 40, y: H - Math.min(420, H - 120) - 40 };
    const w = clamp(r.w, 320, W - 16);
    const h = clamp(r.h, 160, H - 16);
    term = { x: clamp(r.x, 0, W - w), y: clamp(r.y, 0, H - h), w, h, mode: 'float' };
  } else if (termShown && !termSideDocked) {
    const th = clamp(termHeight(), TERM_MIN_H, H - 160);
    midH = H - th;
    term = { x: midX, y: midH, w: midW, h: th, mode: 'bottom' };
  }

  const splitters: Splitter[] = [];
  const rects = new Map<ColId, Rect>();
  cols.forEach(([id, w], i) => rects.set(id, { x: xs[i], y: 0, w, h: i >= a && i <= b ? midH : H }));
  const at = (id: ColId) => rects.get(id);
  const ex = at('explorer');
  const ed = at('editor');
  const ch = at('chat') ?? { x: 0, y: 0, w: W, h: midH };
  const li = at('chats');
  const tc = at('term');
  // resizing: each part by its edge that faces the rest
  if (ex) splitters.push(code === 'left' ? { id: 'explorer', dir: 'col', sign: 1, x: ex.x + ex.w - 3, y: 0, w: 6, h: H } : { id: 'explorer', dir: 'col', sign: -1, x: ex.x - 3, y: 0, w: 6, h: H });
  if (li) splitters.push(chatsSide() === 'left' ? { id: 'chats', dir: 'col', sign: 1, x: li.x + li.w - 3, y: 0, w: 6, h: li.h } : { id: 'chats', dir: 'col', sign: -1, x: li.x - 3, y: 0, w: 6, h: li.h });
  if (ed) {
    // between the editor and the chat group: moves the chat's width
    const edge = code === 'left' ? ed.x + ed.w : ed.x;
    splitters.push({ id: 'chat', dir: 'col', sign: code === 'left' ? -1 : 1, x: edge - 3, y: 0, w: 6, h: ed.h });
  }
  if (tc) splitters.push(termPos() === 'left' ? { id: 'term', dir: 'col', sign: 1, x: tc.x + tc.w - 3, y: 0, w: 6, h: H } : { id: 'term', dir: 'col', sign: -1, x: tc.x - 3, y: 0, w: 6, h: H });
  if (tc) term = { ...tc, mode: termPos() === 'left' ? 'left' : 'right' };
  if (term?.mode === 'bottom') splitters.push({ id: 'term', dir: 'row', sign: -1, x: term.x, y: term.y - 3, w: term.w, h: 6 });

  const chats: Part | null = li ? { ...li, docked: true } : null;
  // over the chat, from its side (the list opens where it would sit)
  const ow = Math.min(lw, Math.max(260, ch.w - 48));
  const chatsOver: Rect = { x: chatsSide() === 'left' ? ch.x : ch.x + ch.w - ow, y: 0, w: ow, h: ch.h };
  let explorer: Part | null = ex ? { ...ex, docked: true } : null;
  if (!explorerDocked && explorerWanted() && panelOver()) {
    const w = Math.min(520, W * 0.94);
    explorer = { x: code === 'left' ? 0 : W - w, y: 0, w, h: H, docked: false };
  }
  // no room beside the chat: over it while a file is open (the chat comes back when the editor is hidden); an empty
  // editor never covers the chat
  const editor: Part | null = ed ? { ...ed, docked: true } : editorWanted && hasTabs ? { ...ch, docked: false } : null;
  return { chats, chatsOver, explorer, chat: ch, editor, term, splitters };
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
/**
 * ☰ folds / unfolds the docked chat list (docked mode with room for it); otherwise it opens the list over the chat.
 */
export const dockRoom = () => web && chatsMode() === 'docked' && width() >= 1000 && width() - clamp(chatsWidth(), SIDE_MIN, width() * 0.4) >= CENTER_MIN;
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

// the chat's place: App.tsx's .screen and the chat list (docked, or over the chat) follow these (web.css)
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
      s.setProperty('--wl-chats-h', `${l.chats?.h ?? l.chat.h}px`);
      s.setProperty('--wl-list-x', `${l.chatsOver.x}px`);
      s.setProperty('--wl-list-w', `${l.chatsOver.w}px`);
      s.setProperty('--wl-list-h', `${l.chatsOver.h}px`);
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
export function ide<T>(op: IdeOp, timeoutMs = 70_000): Promise<T> {
  const id = `ide-${++seq}-${Date.now().toString(36)}`;
  return new Promise<T>((resolve, reject) => {
    waiting.set(id, { resolve: resolve as (v: unknown) => void, reject });
    sendWeb({ type: 'web.ide', id, op });
    setTimeout(() => {
      if (waiting.delete(id)) reject(new Error('No answer (is AntiGem still running?)'));
    }, timeoutMs);
  });
}
