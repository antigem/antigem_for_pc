// The browser version's terminals: xterm.js (the terminal VS Code uses) on a socket to antigem-web's /term, which
// passes it to the shell running in the bridge (agy_ide_bridge pkg/term). The shells outlive the page: after a reload
// each tab attaches to its shell again and shows its recent output. A tab whose shell ends with code 0 closes, as in
// VS Code; other endings stay so the output can be read (Enter starts a new shell there).
import { Terminal, type ITheme } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { FitAddon } from '@xterm/addon-fit';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { Unicode11Addon } from '@xterm/addon-unicode11';
import { WebglAddon } from '@xterm/addon-webgl';
import { batch, createEffect, createRoot } from 'solid-js';
import { createStore } from 'solid-js/store';
import { allThemes, currentTheme } from '../../theme';
import { luminance, resolveTheme } from '../../themes';
import { ide, setTermOpen, termOpen } from '../state';
import { copyText } from '../util';
import type { TermInfo } from '@shared/web';

export interface TermTab {
  id: string;
  title: string;
  /** Named by the person (the shell's name does not replace it). */
  custom?: boolean;
  status: 'connecting' | 'live' | 'ended' | 'error';
  exitCode?: number;
}

interface Session {
  id: string;
  term: Terminal;
  fit: FitAddon;
  ws: WebSocket | null;
  el: HTMLDivElement | null;
  cwd: string;
  /** Typed into a new shell once it is ready ("Run in terminal"). */
  input?: string;
  connected: boolean;
  retry: number;
  timer?: number;
  closed: boolean;
  ended: boolean;
}

const [st, set] = createStore<{ tabs: TermTab[]; active: string | null }>({ tabs: [], active: null });
export const terms = st;
const sessions = new Map<string, Session>();
const enc = new TextEncoder();

/** Where a new terminal starts (the chat's project; WebLayer sets it). */
let cwdOf: () => string = () => '';
export const setTerminalCwd = (f: () => string) => (cwdOf = f);

const patch = (id: string, p: Partial<TermTab>) => {
  const i = st.tabs.findIndex((t) => t.id === id);
  if (i >= 0) set('tabs', i, p);
};
const newId = () => `t${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;

// ------------------------------------------------------------------------------------------------ colours

const VS_DARK = ['#000000', '#cd3131', '#0dbc79', '#e5e510', '#2472c8', '#bc3fbc', '#11a8cd', '#e5e5e5', '#666666', '#f14c4c', '#23d18b', '#f5f543', '#3b8eea', '#d670d6', '#29b8db', '#ffffff'];
const VS_LIGHT = ['#000000', '#cd3131', '#107c10', '#949800', '#0451a5', '#bc05bc', '#0598bc', '#555555', '#666666', '#cd3131', '#14ce14', '#b5ba00', '#0451a5', '#bc05bc', '#0598bc', '#a5a5a5'];
const NAMES = ['black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white', 'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue', 'brightMagenta', 'brightCyan', 'brightWhite'] as const;
const hex = (c: number) => '#' + (c & 0xffffff).toString(16).padStart(6, '0');

/** The app theme's terminal colours (terminal_* / ansi_*), else VS Code's terminal palette for that background. */
function themeColors(): ITheme {
  const m = resolveTheme(currentTheme(), allThemes());
  const bgN = m.terminal_bg ?? m.code_bg ?? 0xff1e1e1e;
  const dark = luminance(bgN) < 0.18;
  const base = dark ? VS_DARK : VS_LIGHT;
  const t: ITheme = {
    background: hex(bgN),
    foreground: hex(m.terminal_fg ?? m.code_text ?? (dark ? 0xffcccccc : 0xff333333)),
    cursor: hex(m.terminal_cursor ?? m.primary ?? 0xffffffff),
    cursorAccent: hex(bgN),
    selectionBackground: (m.editor_selection !== undefined ? hex(m.editor_selection) : dark ? '#264f78' : '#add6ff') + 'b0',
    scrollbarSliderBackground: dark ? '#ffffff22' : '#00000022',
    scrollbarSliderHoverBackground: dark ? '#ffffff38' : '#00000038',
    scrollbarSliderActiveBackground: dark ? '#ffffff4a' : '#0000004a',
  };
  NAMES.forEach((n, i) => {
    const v = m[`ansi_${i}`];
    (t as Record<string, string>)[n] = v !== undefined ? hex(v) : base[i];
  });
  return t;
}
/** The terminal's background and text colours (the panel's header uses them too). */
export const terminalColors = () => {
  const t = themeColors();
  return { bg: t.background!, fg: t.foreground! };
};

createRoot(() =>
  createEffect(() => {
    const theme = themeColors();
    for (const s of sessions.values()) s.term.options.theme = theme;
  }),
);

// ------------------------------------------------------------------------------------------------ Nerd Font icons

/**
 * Nerd Font icons (prompts like Starship / Powerlevel10k, eza, lsd, nvim file icons) are in Unicode's private use area,
 * which normal fonts leave empty (the icons showed as boxes). The symbols-only Nerd Font (MIT, web-assets/fonts/) comes after the
 * terminal's own font: it draws only those code points, so letters keep the user's font. Loaded with the first
 * terminal (the terminal's code is only loaded when one opens); a page could not use a font installed on the computer
 * reliably anyway (Safari never lets it). xterm draws on a canvas, which does not wait for fonts: once it is ready,
 * the terminals draw their glyphs again.
 */
const NERD_FONT = 'Symbols Nerd Font Mono';
/** Served by antigem-web from web-assets/ (not part of the page's build, so the VS Code extension does not carry it). */
const NERD_FONT_URL = 'web-assets/fonts/SymbolsNerdFontMono-Regular.ttf';
let nerdFont: Promise<void> | null = null;
function loadNerdFont() {
  nerdFont ??= (async () => {
    try {
      const face = new FontFace(NERD_FONT, `url(${NERD_FONT_URL}) format('truetype')`, {
        // its icons only (Powerline, Font Awesome, Devicons, Codicons… and Material Design in plane 15; ⏻ ♥ ⚡ ⭘)
        unicodeRange: 'U+E000-F8FF, U+F0000-FFFFD, U+23FB-23FE, U+2665, U+26A1, U+2B58',
      });
      document.fonts.add(await face.load());
      for (const s of sessions.values()) {
        s.term.clearTextureAtlas();
        s.term.refresh(0, s.term.rows - 1);
      }
    } catch {
      /* not loaded (offline page, old browser): the icons stay boxes */
    }
  })();
}

// ------------------------------------------------------------------------------------------------ sessions

function make(id: string, cwd: string): Session {
  const mono = getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';
  loadNerdFont();
  const term = new Terminal({
    fontFamily: `${mono}, '${NERD_FONT}'`,
    fontSize: 13,
    lineHeight: 1.15,
    cursorBlink: true,
    cursorStyle: 'block',
    cursorInactiveStyle: 'outline',
    scrollback: 10_000,
    allowProposedApi: true,
    macOptionIsMeta: true,
    drawBoldTextInBrightColors: true,
    minimumContrastRatio: 1,
    theme: themeColors(),
  });
  const fit = new FitAddon();
  term.loadAddon(fit);
  term.loadAddon(new Unicode11Addon());
  term.unicode.activeVersion = '11';
  // links open with Ctrl / Cmd + click (a plain click selects, as in VS Code)
  term.loadAddon(
    new WebLinksAddon((e, uri) => {
      if (!(e.ctrlKey || e.metaKey)) return;
      const w = window.open(uri, '_blank');
      if (w) w.opener = null;
    }),
  );
  const s: Session = { id, term, fit, ws: null, el: null, cwd, connected: false, retry: 0, closed: false, ended: false };
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    const ctrl = e.ctrlKey || e.metaKey;
    // Ctrl+` / Ctrl+Shift+`: the panel's own keys (WebLayer)
    if (e.ctrlKey && (e.key === '`' || e.code === 'Backquote')) return false;
    // Ctrl+J (the terminal) and Ctrl+B (Files and Changes) are the page's at the shell prompt; a full-screen program
    // (nvim, tmux, htop, less: the alternate screen) keeps them. Cmd+J / Cmd+B on a Mac are always the page's.
    const k = e.key.toLowerCase();
    if ((k === 'j' || k === 'b') && !e.altKey && !e.shiftKey && (e.metaKey || (e.ctrlKey && term.buffer.active.type !== 'alternate'))) return false;
    // copy: Ctrl+Shift+C, or Ctrl+C while text is selected (else Ctrl+C stops the program)
    if (ctrl && e.key.toLowerCase() === 'c' && (e.shiftKey || term.hasSelection()) && !e.altKey) {
      if (term.hasSelection()) {
        copyText(term.getSelection());
        term.clearSelection();
      }
      e.preventDefault();
      return false;
    }
    // paste: Ctrl+Shift+V (the browser pastes into xterm's text box); Ctrl+V alone stays a key for the program
    if (e.ctrlKey && e.shiftKey && e.key.toLowerCase() === 'v') return false;
    // a shell that ended: Enter starts a new one in this tab
    if (s.ended && e.key === 'Enter') {
      restart(s.id);
      return false;
    }
    return true;
  });
  term.onData((d) => send(s, d));
  term.onBinary((d) => {
    const b = new Uint8Array(d.length);
    for (let i = 0; i < d.length; i++) b[i] = d.charCodeAt(i) & 0xff;
    if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(b);
  });
  term.onResize(({ cols, rows }) => {
    if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(JSON.stringify({ type: 'resize', cols, rows }));
  });
  term.onTitleChange((title) => {
    const t = st.tabs.find((x) => x.id === id);
    if (t && !t.custom && title.trim()) patch(id, { title: title.trim().slice(0, 40) });
  });
  sessions.set(id, s);
  return s;
}

function send(s: Session, d: string) {
  if (s.ended) return;
  if (s.ws?.readyState === WebSocket.OPEN) s.ws.send(enc.encode(d));
}

function connect(s: Session) {
  if (s.closed) return;
  clearTimeout(s.timer);
  const q = new URLSearchParams({ id: s.id, cols: String(Math.max(2, s.term.cols)), rows: String(Math.max(1, s.term.rows)) });
  if (s.cwd) q.set('cwd', s.cwd);
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/term?${q}`);
  ws.binaryType = 'arraybuffer';
  s.ws = ws;
  patch(s.id, { status: 'connecting' });
  ws.onmessage = (ev) => {
    if (typeof ev.data !== 'string') {
      s.term.write(new Uint8Array(ev.data as ArrayBuffer));
      return;
    }
    let msg: { type?: string; created?: boolean; shell?: string; code?: number; message?: string; exited?: boolean };
    try {
      msg = JSON.parse(ev.data);
    } catch {
      return;
    }
    if (msg.type === 'ready') {
      // back after a drop: the recent output comes again, over a clean screen
      if (s.connected && !msg.created) s.term.reset();
      if (s.connected && msg.created) s.term.write('\r\n\x1b[2m[a new shell: the one before had ended]\x1b[0m\r\n');
      s.connected = true;
      s.retry = 0;
      s.ended = !!msg.exited;
      const t = st.tabs.find((x) => x.id === s.id);
      const shell = (msg.shell ?? '').split(/[\\/]/).pop()?.replace(/\.exe$/i, '') || 'shell';
      patch(s.id, { status: msg.exited ? 'ended' : 'live', ...(t && !t.custom && t.title === 'shell' ? { title: shell } : {}) });
      // this page's size (the shell may have had another page's)
      ws.send(JSON.stringify({ type: 'resize', cols: s.term.cols, rows: s.term.rows }));
      if (msg.created && s.input) {
        ws.send(enc.encode(s.input));
        s.input = undefined;
      }
    } else if (msg.type === 'exit') {
      ended(s, msg.code ?? 0);
    } else if (msg.type === 'error') {
      s.term.write(`\r\n\x1b[31m${msg.message ?? 'The terminal could not start'}\x1b[0m\r\n`);
      patch(s.id, { status: 'error' });
    }
  };
  ws.onclose = () => {
    if (s.ws !== ws) return;
    s.ws = null;
    if (s.closed || s.ended) return;
    // AntiGem restarting, the network: try again, slower each time
    patch(s.id, { status: 'connecting' });
    const delay = Math.min(10_000, 800 * 2 ** s.retry++);
    s.timer = window.setTimeout(() => connect(s), delay);
  };
}

function ended(s: Session, code: number) {
  s.ended = true;
  if (code === 0) {
    void closeTerminal(s.id);
    return;
  }
  s.term.write(`\r\n\x1b[2m[the shell ended with code ${code}. Press Enter for a new one]\x1b[0m\r\n`);
  patch(s.id, { status: 'ended', exitCode: code });
}

/** The tab's shell ended: a new shell in the same tab (a new id: the old one is forgotten in the bridge). */
function restart(id: string) {
  const s = sessions.get(id);
  if (!s) return;
  void ide({ op: 'termKill', id }).catch(() => {});
  s.closed = true;
  s.ws?.close();
  const nid = newId();
  sessions.delete(id);
  s.id = nid;
  s.closed = false;
  s.ended = false;
  s.connected = false;
  sessions.set(nid, s);
  const i = st.tabs.findIndex((t) => t.id === id);
  batch(() => {
    if (i >= 0) set('tabs', i, { id: nid, status: 'connecting', exitCode: undefined });
    if (st.active === id) set('active', nid);
  });
  s.term.write('\r\n');
  connect(s);
  persist();
}

/** Puts a terminal into its element (once) and starts its socket. */
export function attach(id: string, el: HTMLDivElement) {
  const s = sessions.get(id);
  if (!s || s.el) return;
  s.el = el;
  s.term.open(el);
  try {
    const gl = new WebglAddon();
    gl.onContextLoss(() => gl.dispose());
    s.term.loadAddon(gl);
  } catch {
    /* no WebGL: the default renderer */
  }
  fitNow(id);
  connect(s);
}

/** Fits the terminal to its element (shown, resized). */
export function fitNow(id: string) {
  const s = sessions.get(id);
  if (!s?.el || !s.el.offsetWidth || !s.el.offsetHeight) return;
  try {
    s.fit.fit();
  } catch {
    /* not shown */
  }
}

export function focusTerminal(id: string) {
  sessions.get(id)?.term.focus();
}

// ------------------------------------------------------------------------------------------------ tabs

/** A new terminal tab (in [cwd], else the chat's project); [input] is typed into it once it is ready. */
export function newTerminal(o: { cwd?: string | null; input?: string; title?: string } = {}) {
  const id = newId();
  const s = make(id, o.cwd || cwdOf());
  s.input = o.input;
  batch(() => {
    set('tabs', (l) => [...l, { id, title: o.title ?? 'shell', status: 'connecting' }]);
    set('active', id);
    setTermOpen(true);
  });
  persist();
  return id;
}

/** "Run in terminal" from the chat: a new tab that runs the command in its folder. */
export function runInTerminal(command: string, cwd?: string | null) {
  newTerminal({ cwd, input: command + '\r', title: command.split(/\s+/)[0]?.slice(0, 24) || 'shell' });
}

export function activateTerminal(id: string) {
  set('active', id);
  persist();
}

export function renameTerminal(id: string, title: string) {
  const t = title.trim();
  patch(id, t ? { title: t.slice(0, 40), custom: true } : { custom: false });
  persist();
}

/** Closes a tab and ends its shell. The panel hides with its last tab. */
export async function closeTerminal(id: string) {
  const s = sessions.get(id);
  if (s) {
    s.closed = true;
    clearTimeout(s.timer);
    s.ws?.close();
    s.term.dispose();
    sessions.delete(id);
  }
  void ide({ op: 'termKill', id }).catch(() => {});
  const i = st.tabs.findIndex((t) => t.id === id);
  batch(() => {
    set('tabs', (l) => l.filter((t) => t.id !== id));
    if (st.active === id) set('active', st.tabs[Math.min(i, st.tabs.length - 1)]?.id ?? null);
    if (!st.tabs.length) setTermOpen(false);
  });
  persist();
}

export function closeAllTerminals() {
  for (const t of [...st.tabs]) void closeTerminal(t.id);
}

export function clearTerminal(id: string) {
  sessions.get(id)?.term.clear();
}

export function selectionOf(id: string) {
  return sessions.get(id)?.term.getSelection() ?? '';
}

export function pasteInto(id: string, text: string) {
  sessions.get(id)?.term.paste(text);
}

export function selectAll(id: string) {
  sessions.get(id)?.term.selectAll();
}

// ------------------------------------------------------------------------------------------------ kept across reloads

const KEY = 'antigem-web-terminals';

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify({ tabs: st.tabs.map((t) => ({ id: t.id, title: t.title, custom: !!t.custom })), active: st.active }));
  } catch {
    /* private mode */
  }
}

let restored = false;
/** The restore has finished (until then an open panel does not start a shell of its own). */
let restoreDone = false;
/** The shells still running in the bridge come back as tabs (in their old order, with their names). */
export async function restoreTerminals() {
  if (restored) return;
  restored = true;
  try {
    await restore();
  } finally {
    restoreDone = true;
    ensureTerminal();
  }
}

async function restore() {
  let saved: { tabs?: { id: string; title: string; custom?: boolean }[]; active?: string | null } = {};
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    /* none */
  }
  let running: TermInfo[] = [];
  try {
    running = await ide<TermInfo[]>({ op: 'termList' });
  } catch {
    return;
  }
  const byId = new Map(running.map((r) => [r.id, r]));
  const order = [...(saved.tabs ?? []).filter((t) => byId.has(t.id)).map((t) => t.id), ...running.map((r) => r.id).filter((id) => !(saved.tabs ?? []).some((t) => t.id === id))];
  const tabs: TermTab[] = [];
  for (const id of order) {
    if (sessions.has(id)) continue;
    const info = byId.get(id)!;
    const old = saved.tabs?.find((t) => t.id === id);
    make(id, info.cwd);
    tabs.push({ id, title: old?.title ?? ((info.shell.split(/[\\/]/).pop() ?? 'shell').replace(/\.exe$/i, '') || 'shell'), custom: old?.custom, status: 'connecting' });
  }
  if (!tabs.length) {
    // nothing running any more: a panel left open starts empty (WebLayer opens a shell when it is shown)
    persist();
    return;
  }
  batch(() => {
    set('tabs', (l) => [...tabs, ...l]);
    set('active', saved.active && tabs.some((t) => t.id === saved.active) ? saved.active : (st.active ?? tabs[0].id));
  });
  persist();
}

/** Opening an empty panel starts a shell (as VS Code does). */
export function ensureTerminal() {
  if (restoreDone && termOpen() && !st.tabs.length) newTerminal();
}
