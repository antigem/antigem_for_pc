// The browser version's layout (antigem-web): on a wide window the chat list stays beside the chat and a side panel
// (Files / Changes) sits on the right. Everything here is off inside VS Code (`web` is false there): App.tsx only reads
// these signals, and the panel itself is a separate file loaded only in a browser (WebLayer.tsx).
import { createEffect, createRoot, createSignal } from 'solid-js';
import { host, isVsCode } from '../host';
import type { IdeOp, WebHostToView, WebViewToHost } from '@shared/web';

export const web = !isVsCode;

/** Room for the chat list beside the chat. */
const DOCK_MIN = 1000;
/** Room for the side panel beside the chat too (narrower: it opens over the chat). */
const PANEL_MIN = 1280;

const KEY = 'antigem-web-layout';
interface Saved {
  collapsed?: boolean;
  panel?: boolean;
  panelWidth?: number;
  tab?: 'files' | 'changes';
}
const saved: Saved = (() => {
  if (!web) return {};
  try {
    return JSON.parse(localStorage.getItem(KEY) ?? '{}') as Saved;
  } catch {
    return {};
  }
})();

const [width, setWidth] = createSignal(web ? window.innerWidth : 0);
if (web) window.addEventListener('resize', () => setWidth(window.innerWidth));

/** The chat list folded away on a wide window (☰ shows it again). */
export const [dockCollapsed, setDockCollapsed] = createSignal(!!saved.collapsed);
/** The side panel open beside the chat (wide window; remembered). */
const [panelWanted, setPanelWanted] = createSignal(saved.panel ?? true);
/** The side panel open over the chat (narrower window; not remembered). */
const [panelOver, setPanelOver] = createSignal(false);
export const [panelWidth, setPanelWidth] = createSignal(Math.min(Math.max(saved.panelWidth ?? 440, 320), 1200));
export const [panelTab, setPanelTab] = createSignal<'files' | 'changes'>(saved.tab ?? 'files');

if (web)
  createRoot(() =>
    createEffect(() => {
      const s: Saved = { collapsed: dockCollapsed(), panel: panelWanted(), panelWidth: panelWidth(), tab: panelTab() };
      try {
        localStorage.setItem(KEY, JSON.stringify(s));
      } catch {
        /* private mode */
      }
    }),
  );

/** The chat list sits beside the chat. */
export const docked = () => web && width() >= DOCK_MIN && !dockCollapsed();
/** The window is wide enough to dock the chat list (☰ folds / unfolds it instead of sliding it in). */
export const dockRoom = () => web && width() >= DOCK_MIN;
/** The side panel sits beside the chat. */
export const panelDocked = () => web && width() >= PANEL_MIN && panelWanted();
/** The side panel is open over the chat. */
export const panelOverlay = () => web && width() < PANEL_MIN && panelOver();
export const panelShown = () => panelDocked() || panelOverlay();

export function togglePanel(open?: boolean) {
  if (width() >= PANEL_MIN) setPanelWanted((o) => open ?? !o);
  else setPanelOver((o) => open ?? !o);
}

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

/** Files and git through the bridge (src/web/ide.ts). */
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

// ------------------------------------------------------------------------------------------------ viewer

export type ViewerTarget =
  | { kind: 'file'; path: string; line?: number; endLine?: number }
  | { kind: 'text'; title: string; content: string; language?: string | null }
  | { kind: 'diff'; project: string; file: string; staged: boolean; untracked?: boolean };

/** What the side panel's viewer shows (null = the Files / Changes list). */
export const [viewer, setViewer] = createSignal<ViewerTarget | null>(null);

/** Shows a file (or text, or a diff) in the side panel, opening it if needed. */
export function openInViewer(t: ViewerTarget) {
  setViewer(t);
  if (!panelShown()) togglePanel(true);
}
