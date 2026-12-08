// The browser version's own parts (antigem-web; App.tsx loads this file only outside VS Code), laid out like VS Code
// (state.ts works out where each goes): the explorer (Files / Changes), the editor (editor/), the terminal (terminal/),
// the splitters between them, the stand-ins for VS Code's dialogs, and what the server asks the browser to do (copy,
// open a link, a file, run a command, notify).
import { batch, createEffect, createMemo, createRoot, createSignal, Index, lazy, on, onCleanup, onMount, Show } from 'solid-js';
import { Dialog, DropdownMenu, Icon, type MenuItem } from '../ui/primitives';
import { pathBaseName, samePath } from '../util/paths';
import { chatWorkspaceUri, newChatProjectUri, openConversation, pickFolder, requestProjects, showToast, state } from '../state/store';
import { FilesTree, type Decor } from './Files';
import { Drawer } from '../components/Drawer';
import { WebDrops } from './drops';
import { Codicon } from './codicons';
import { MdViewer, openMdViewer } from './MdViewer';
import { ChangesView } from './Changes';
import { EditorArea } from './editor/EditorArea';
import { isMac, openQuickOpen, QuickOpen, quickOpenKey } from './QuickOpen';
import { activeFilePath, chatTabState, checkDisk, editor, editorStarted, openChatTab, openFile, openText, refreshDiffs, restoreTabs, savedTick } from './editor/store';
import { actionToast, ask, cancelAsk, WebDialogs, answer } from './Dialogs';
import { PartDropPreview, startPartDrag } from './partDrag';
import {
  chatsMode,
  chatsSide,
  dockCollapsed,
  editorHidden,
  editorTabCount,
  embedded,
  pinnedRoot,
  setChatMenuExtra,
  setPinnedRoot,
  embedTab,
  explorerSide,
  ide,
  layout,
  onWeb,
  panelShown,
  panelTab,
  partSize,
  resetLayout,
  resetPart,
  resizePart,
  sendWeb,
  setChatsMode,
  setChatsSide,
  setDockCollapsed,
  setEditorHidden,
  setExplorerSide,
  setPanelTab,
  setTermFloat,
  setTermMax,
  setTermPos,
  termFloat,
  termOpen,
  termPos,
  togglePanel,
  toggleTerminal,
  type Splitter,
} from './state';
import { chooseFiles, copyText, downloadBase64, shortPath, uriPath } from './util';
import type { GitFile, GitStatus, WebHostToView, WebRequest } from '@shared/web';
import type { ProjectView } from '@shared/protocol';
import './web.css';

const TerminalPanel = lazy(() => import('./terminal/TerminalPanel'));
const terminalModule = () => import('./terminal/sessions');

const [info, setInfo] = createSignal<{ workspace: string; version: string; logFile: string } | null>(null);
/** The terminal's code is loaded (the first time it opens, or a command runs). */
const [termLoaded, setTermLoaded] = createSignal(termOpen());

/**
 * The folder the panel shows: the open chat's, else the one a new chat would use, else where antigem-web started.
 * A memo: it reads the whole chat list and the shared prefs, which change with every message, model switch… while
 * the folder stays the same; only a real change of folder reaches the explorer (whose folders would close and load
 * again), the Changes tab, the editor and Go to file.
 */
const followRoot = createRoot(() => createMemo(() => uriPath(chatWorkspaceUri()) ?? uriPath(newChatProjectUri()) ?? info()?.workspace ?? ''));
/** What the panel shows: a folder picked by hand (the Files folder switcher, "Show in Files"), else the main chat's. */
const root = createRoot(() => createMemo(() => pinnedRoot() ?? followRoot()));

/** This page's chat's folder (null: a chat without one). */
const chatFolder = () => uriPath(chatWorkspaceUri()) ?? uriPath(newChatProjectUri()) ?? null;

/** The side panel on [path] (the main chat's own folder: back to following it), Files in front. */
function showFolder(path: string) {
  batch(() => {
    setPinnedRoot(samePath(path, followRoot()) ? null : path);
    setPanelTab('files');
    togglePanel(true);
  });
}

/** "Show in Files" in the chat's ⋮ menu (main chat and chat tabs). */
const showInFilesItem = (): MenuItem[] => {
  const f = chatFolder();
  if (!f) return [];
  return [
    {
      label: 'Show in Files',
      icon: 'folder_open',
      description: 'Files, Changes and new terminals use this chat’s folder',
      divider: true,
      onClick: () => (embedded ? toParent({ kind: 'showFolder', path: f }) : showFolder(f)),
    },
  ];
};

/** The top bar's buttons (beside "New chat"): files and changes, the terminal, the editor (when hidden), the layout. */
export function WebTopButtons() {
  const [layoutOpen, setLayoutOpen] = createSignal(false);
  let layoutBtn!: HTMLButtonElement;
  const duplicate = (
    <button
      class="header-icon"
      title={state.chat.conversationId ? 'Open this chat again in a new tab (beside your files), to run chats side by side' : 'Another new chat in a new tab (beside your files)'}
      aria-label="Open in a new tab"
      onClick={duplicateChat}
    >
      <Codicon name="duplicate" size={18} />
    </button>
  );
  if (embedded) return duplicate;
  return (
    <>
      {duplicate}
      <Show when={editorTabCount() > 0 && (editorHidden() || !layout().editor)}>
        <button class="header-icon web-editor-btn" title="Show the editor" onClick={() => setEditorHidden(false)}>
          <Icon name="description_o" size={18} />
          <span class="web-badge">{editorTabCount()}</span>
        </button>
      </Show>
      <button class="header-icon" title={`Go to file (${quickOpenKey})`} aria-label="Go to file" onClick={openQuickOpen}>
        <Icon name="search" size={18} />
      </button>
      <button class="header-icon" classList={{ 'web-toggle-on': panelShown() }} title={`${panelShown() ? 'Hide files and changes' : 'Files and changes'} (${isMac ? '⌘' : 'Ctrl+'}B)`} onClick={() => togglePanel()}>
        <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
          <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8" />
          <rect x="13.5" y="5.4" width="6.1" height="13.2" rx="1" fill="currentColor" opacity={panelShown() ? 0.9 : 0.25} />
        </svg>
      </button>
      <button class="header-icon" classList={{ 'web-toggle-on': termOpen() }} title={`${termOpen() ? 'Hide the terminal' : 'Terminal'} (${isMac ? '⌘' : 'Ctrl+'}J)`} onClick={() => toggleTerminal()}>
        <Icon name="terminal_o" size={19} />
      </button>
      <button class="header-icon" ref={layoutBtn} classList={{ 'web-toggle-on': layoutOpen() }} title="Layout: show, hide and move the parts" onClick={() => setLayoutOpen((o) => !o)}>
        <Icon name="view_quilt" size={19} />
      </button>
      <DropdownMenu anchor={() => layoutBtn} open={layoutOpen()} onClose={() => setLayoutOpen(false)} align="end" minWidth={300} class="wl-menu">
        <LayoutMenu />
      </DropdownMenu>
    </>
  );
}

/** The chat on screen again in a new editor tab (a new chat: another new chat), from the header's button. */
function duplicateChat() {
  const id = state.chat.conversationId;
  const agent = state.chat.agent;
  const title = state.chat.conversation?.title ?? undefined;
  if (embedded) toParent({ kind: 'open', chatId: id, agent, title });
  else openChatTab(id, agent, title);
}

/** A message from a chat tab's page to the main page (same origin only). */
type ChatTabMsg =
  | { kind: 'state'; chatId: string | null; agent: string; title: string; busy: boolean; folder: string | null }
  | { kind: 'showFolder'; path: string }
  | { kind: 'open'; chatId: string | null; agent: string; title?: string }
  | { kind: 'web'; msg: WebHostToView };
function toParent(m: ChatTabMsg) {
  if (window.parent !== window) window.parent.postMessage({ source: 'antigem-chat-tab', tab: embedTab, ...m }, location.origin);
}

/** In the chat list's header: put the list on the other side of its chat (also in the Layout menu, or drag the header). */
export function WebChatsSide() {
  return (
    <button
      class="header-round web-chats-side"
      title={chatsSide() === 'left' ? 'Move the chat list to the right of the chat' : 'Move the chat list to the left of the chat'}
      aria-label="Move the chat list to the other side of the chat"
      onClick={() => batch(() => (setChatsSide(chatsSide() === 'left' ? 'right' : 'left'), setDockCollapsed(false)))}
    >
      <Icon name="swap_horiz" size={18} />
    </button>
  );
}

/** Show / hide each part and choose its side. */
function LayoutMenu() {
  const Seg = <T extends string>(p: { value: T; options: [T, string][]; set: (v: T) => void }) => (
    <span class="wl-seg">
      {p.options.map(([v, label]) => (
        <button classList={{ on: p.value === v }} onClick={() => p.set(v)}>
          {label}
        </button>
      ))}
    </span>
  );
  const Row = (p: { label: string; on: boolean; disabled?: boolean; toggle: () => void; children?: unknown }) => (
    <div class="wl-row" classList={{ disabled: p.disabled }}>
      <button class="wl-check" disabled={p.disabled} onClick={p.toggle}>
        <Icon name={p.on ? 'check_box' : 'check_box_blank'} size={18} />
        <span>{p.label}</span>
      </button>
      {p.children as never}
    </div>
  );
  return (
    <div class="wl">
      <Row
        label="Chat list"
        on={chatsMode() === 'docked' && !dockCollapsed()}
        disabled={chatsMode() === 'overlay'}
        toggle={() => setDockCollapsed((c) => !c)}
      >
        <Seg value={chatsSide()} options={[['left', 'Left'], ['right', 'Right']]} set={(v) => (setChatsSide(v), setDockCollapsed(false))} />
      </Row>
      <div class="wl-sub">
        <span class="wl-sub-label">{chatsMode() === 'docked' ? 'Beside the chat, taking room' : '☰ opens it over the chat'}</span>
        <Seg
          value={chatsMode()}
          options={[
            ['docked', 'Docked'],
            ['overlay', 'Overlay'],
          ]}
          set={(v) => (setChatsMode(v), setDockCollapsed(false))}
        />
      </div>
      <Row label="Files and changes" on={panelShown()} toggle={() => togglePanel()}>
        <Seg value={explorerSide()} options={[['left', 'Left'], ['right', 'Right']]} set={(v) => (setExplorerSide(v), togglePanel(true))} />
      </Row>
      <Row label={editorTabCount() ? `Editor (${editorTabCount()} open)` : 'Editor (no file open)'} on={!editorHidden()} toggle={() => setEditorHidden((h) => !h)}>
        <span class="wl-note">next to the files</span>
      </Row>
      <Row label="Terminal" on={termOpen()} toggle={() => toggleTerminal()}>
        <Seg
          value={termFloat() ? 'float' : termPos()}
          options={[
            ['bottom', 'Bottom'],
            ['left', 'Left'],
            ['right', 'Right'],
            ['float', 'Float'],
          ]}
          set={(v) =>
            batch(() => {
              setTermMax(false);
              if (v === 'float') setTermFloat(true);
              else {
                setTermFloat(false);
                setTermPos(v);
              }
              toggleTerminal(true);
            })
          }
        />
      </Row>
      <p class="wl-hint">
        The chat list stays beside its chat, the editor beside the files; moving the files moves the chat to the other side. Drag a header to move a part,
        drag the lines between parts to resize them (double-click one for its first size). Keys: {isMac ? '⌘' : 'Ctrl+'}B files, {isMac ? '⌘' : 'Ctrl+'}J terminal,{' '}
        {quickOpenKey} go to file.
      </p>
      <button class="text-btn wl-reset" onClick={resetLayout}>
        Reset the layout
      </button>
    </div>
  );
}

export default function WebLayer(props: { onNotes?: () => void }) {
  if (embedded) return <ChatTabLayer />;
  // the tab's focus and notification permission (the server notifies only about chats not looked at)
  const report = () =>
    sendWeb({
      type: 'web.focus',
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      notify: 'Notification' in window ? Notification.permission : 'unsupported',
    });
  onMount(() => {
    // the tab's icon (the page is VS Code's webview page: it names none)
    if (!document.querySelector('link[rel="icon"]')) {
      const icon = document.createElement('link');
      icon.rel = 'icon';
      icon.href = '/web-assets/icon.png';
      document.head.appendChild(icon);
    }
    report();
    document.addEventListener('visibilitychange', report);
    window.addEventListener('focus', report);
    window.addEventListener('blur', report);
    // a chat opened in a new tab ("Open in editor")
    const m = /^#chat=(.+)$/.exec(location.hash);
    if (m) {
      openConversation(decodeURIComponent(m[1]));
      history.replaceState(null, '', location.pathname + location.search);
    }
    restoreTabs();
    editorStarted();
  });
  onCleanup(() => {
    document.removeEventListener('visibilitychange', report);
    window.removeEventListener('focus', report);
    window.removeEventListener('blur', report);
  });

  // the terminal's code: loaded the first time it opens (it starts in the chat's project)
  createEffect(() => {
    if (termOpen()) setTermLoaded(true);
  });
  const run = (command: string, cwd?: string | null) =>
    void terminalModule().then((m) => {
      m.setTerminalCwd(root);
      setTermLoaded(true);
      m.runInTerminal(command, cwd);
    });

  // open files changed on disk (an agent, another program): looked at while the page is in front
  onMount(() => {
    const t = window.setInterval(() => {
      if (document.visibilityState === 'visible' && editor.tabs.length) void checkDisk();
    }, 2500);
    const onFocus = () => void checkDisk();
    window.addEventListener('focus', onFocus);
    onCleanup(() => {
      clearInterval(t);
      window.removeEventListener('focus', onFocus);
    });
  });
  createEffect(
    on(
      () => state.chat.isStreaming,
      (streaming, was) => {
        if (was && !streaming) void checkDisk();
      },
      { defer: true },
    ),
  );

  // VS Code's keys: Ctrl+` and Ctrl/Cmd+J show / hide the terminal (hiding never closes a shell; opening an empty panel
  // starts one), Ctrl+Shift+` opens another one; Ctrl/Cmd+B shows / hides Files and Changes; Ctrl/Cmd+Shift+E: Files,
  // Ctrl/Cmd+Shift+G: Changes. (The terminal lets Ctrl+J / Ctrl+B through only at the shell prompt: sessions.ts.)
  const onKey = (e: KeyboardEvent) => {
    if (e.altKey || e.defaultPrevented) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (e.ctrlKey && !e.metaKey && (e.key === '`' || e.code === 'Backquote')) {
      e.preventDefault();
      if (e.shiftKey) {
        setTermLoaded(true);
        void terminalModule().then((m) => m.newTerminal());
      } else toggleTerminal();
      return;
    }
    if (!mod || (isMac ? e.ctrlKey : e.metaKey)) return;
    const k = e.key.toLowerCase();
    if (!e.shiftKey && k === 'j') {
      e.preventDefault();
      toggleTerminal();
    } else if (!e.shiftKey && k === 'b') {
      e.preventDefault();
      togglePanel();
    } else if (e.shiftKey && (k === 'e' || k === 'g')) {
      e.preventDefault();
      setPanelTab(k === 'e' ? 'files' : 'changes');
      togglePanel(true);
    }
  };
  // the docked chat list moves by its header (Drawer.tsx is shared with VS Code: watched from here)
  const onDown = (e: PointerEvent) => {
    const t = e.target as HTMLElement;
    if (t.closest?.('.app.web-dock .drawer-header') && !t.closest('.wp-pane-chats') && !t.closest('button')) startPartDrag('chats', e);
  };
  onMount(() => {
    document.addEventListener('keydown', onKey);
    document.addEventListener('pointerdown', onDown);
  });
  onCleanup(() => {
    document.removeEventListener('keydown', onKey);
    document.removeEventListener('pointerdown', onDown);
  });

  const handle = (m: WebHostToView) => {
    switch (m.type) {
      case 'web.info':
        // the server came back as another version (updated): this page's code is the old one
        if (info() && info()!.version && m.version && info()!.version !== m.version) {
          location.reload();
          return;
        }
        setInfo({ workspace: m.workspace, version: m.version, logFile: m.logFile });
        // a new connection (the server restarted): it needs this tab's state again
        report();
        return;
      case 'web.update':
        setUpdate({ version: m.version, canRestart: m.canRestart });
        return;
      case 'web.req':
        return void onRequest(m.id, m.req);
      case 'web.cancel':
        return cancelAsk(m.id);
      case 'web.copy':
        return copyText(m.text);
      case 'web.openUrl': {
        const w = window.open(m.url, '_blank');
        if (w) w.opener = null;
        else actionToast(`Open ${m.url.length > 60 ? m.url.slice(0, 57) + '…' : m.url}?`, 'info', 'Open', () => window.open(m.url, '_blank', 'noopener'));
        return;
      }
      case 'web.openFile':
        // a Markdown file linked in the chat: shown rendered over the chat (Edit opens it in the editor), as the app does
        if (!m.line && /\.(md|markdown|mdown|mkd)$/i.test(m.path)) return openMdViewer(m.path);
        return openFile(m.path, { line: m.line, endLine: m.endLine });
      case 'web.openText':
        return openText(m.title, m.content, m.language);
      case 'web.download':
        return downloadBase64(m.name, m.base64, m.mime);
      case 'web.notify':
        if (m.actionId && m.actionLabel) {
          const actionId = m.actionId;
          actionToast(m.message, m.level ?? 'info', m.actionLabel, () => sendWeb({ type: 'web.notifyAction', actionId }));
        } else showToast(m.message, m.level ?? 'info');
        return;
      case 'web.command':
        return run(m.command, m.cwd);
      case 'web.badge':
        document.title = m.count > 0 ? `(${m.count}) AntiGem` : 'AntiGem';
        return;
      case 'web.openChatTab': {
        // "Open in editor": the chat in an editor tab beside the files (as VS Code's chat editor tabs)
        const c = state.conversations.find((x) => x.id === m.conversationId);
        openChatTab(m.conversationId, c?.agent ?? state.chat.agent, c?.title);
        return;
      }
    }
  };
  onMount(() => onCleanup(onWeb(handle)));
  setChatMenuExtra(() => showInFilesItem);

  // the chat tabs' pages: their chat and title, "open in a new tab" pressed in one, and actions meant for this page
  const onChatTab = (e: MessageEvent) => {
    if (e.origin !== location.origin) return;
    const d = e.data as ({ source?: string; tab?: string } & ChatTabMsg) | null;
    if (!d || d.source !== 'antigem-chat-tab' || typeof d.tab !== 'string') return;
    if (d.kind === 'state') chatTabState(d.tab, { chatId: d.chatId, agent: d.agent, title: d.title, busy: d.busy, folder: d.folder });
    else if (d.kind === 'showFolder') showFolder(d.path);
    else if (d.kind === 'open') openChatTab(d.chatId, d.agent, d.title);
    else if (d.kind === 'web') handle(d.msg);
  };
  onMount(() => window.addEventListener('message', onChatTab));
  onCleanup(() => window.removeEventListener('message', onChatTab));

  return (
    <>
      <Explorer onNotes={props.onNotes} />
      <EditorArea root={root()} />
      <QuickOpen root={root} />
      <Show when={termLoaded()}>
        <TerminalPanel cwd={root} />
      </Show>
      <Splitters />
      <PartDropPreview />
      <WebDrops />
      <MdViewer />
      <WebDialogs />
      <UpdateNotice />
    </>
  );
}

/** The lines between parts: drag to resize, double-click for the first size. */
function Splitters() {
  const start = (sp: Splitter, e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const apply = resizePart(sp.id, sp.dir, partSize(sp.id, sp.dir));
    const s0 = sp.dir === 'col' ? e.clientX : e.clientY;
    const sign = sp.sign;
    document.body.classList.add('web-resizing', sp.dir === 'row' ? 'web-resizing-row' : 'web-resizing-col');
    const move = (ev: PointerEvent) => {
      // the button is up (its release went elsewhere): the drag is over
      if (ev.buttons === 0) return up();
      apply(sign * ((sp.dir === 'col' ? ev.clientX : ev.clientY) - s0));
    };
    const up = () => {
      document.body.classList.remove('web-resizing', 'web-resizing-row', 'web-resizing-col');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  return (
    <Index each={layout().splitters}>
      {(sp) => (
        <div
          class="web-split"
          classList={{ row: sp().dir === 'row' }}
          style={{ left: `${sp().x}px`, top: `${sp().y}px`, width: `${sp().w}px`, height: `${sp().h}px` }}
          title="Drag to resize (double-click: first size)"
          onPointerDown={(e) => start(sp(), e)}
          onDblClick={() => resetPart(sp().id, sp().dir)}
        />
      )}
    </Index>
  );
}

const [update, setUpdate] = createSignal<{ version: string; canRestart: boolean } | null>(null);

/** "AntiGem 0.3.2 is ready": it starts next time; Restart now (asks first: working chats stop). */
function UpdateNotice() {
  const [hidden, setHidden] = createSignal<string | null>(null);
  const [asking, setAsking] = createSignal(false);
  const [restarting, setRestarting] = createSignal(false);
  const shown = () => update() && hidden() !== update()!.version;
  return (
    <>
      <Show when={shown()}>
        <div class="web-update">
          <Icon name="download" size={18} class="web-update-icon" />
          <span class="web-update-text">
            {restarting() ? 'Restarting… the page reloads by itself' : `AntiGem ${update()!.version} is downloaded. Restart to use it (or it starts the next time AntiGem starts).`}
          </span>
          <Show when={update()!.canRestart && !restarting()}>
            <button class="text-btn strong" onClick={() => setAsking(true)}>
              Restart now
            </button>
          </Show>
          <Show when={!restarting()}>
            <button class="icon-btn" title="Later" onClick={() => setHidden(update()!.version)}>
              <Icon name="close_o" size={16} />
            </button>
          </Show>
        </div>
      </Show>
      <Dialog
        open={asking()}
        onClose={() => setAsking(false)}
        title="Restart AntiGem now?"
        actions={
          <>
            <button class="text-btn" onClick={() => setAsking(false)}>
              Later
            </button>
            <button
              class="text-btn strong"
              onClick={() => {
                setAsking(false);
                setRestarting(true);
                sendWeb({ type: 'web.restart' });
              }}
            >
              Restart
            </button>
          </>
        }
      >
        <p class="wd-text">
          {state.chat.isStreaming ? 'An agent is still working in this chat. ' : ''}Restarting stops everything running in AntiGem: every chat that is working,
          its agents and the terminals here (their programs end). Then this page reloads by itself in a few seconds with version {update()?.version}.
        </p>
      </Dialog>
    </>
  );
}

async function onRequest(id: string, req: WebRequest) {
  switch (req.kind) {
    case 'systemAlert':
      return answer(id, await systemAlert(req.title, req.body, req.conversationId));
    case 'pickFiles':
      // right after a click in this tab the browser lets the page open its file chooser; otherwise ask first
      if (document.hasFocus() && (navigator as { userActivation?: { isActive: boolean } }).userActivation?.isActive) {
        const files = await chooseFiles(req.multiple, req.accept);
        return answer(id, files);
      }
      return ask({ id, req });
    default:
      return ask({ id, req });
  }
}

async function systemAlert(title: string, body: string, conversationId: string | null): Promise<boolean> {
  if (!('Notification' in window)) return false;
  let permission = Notification.permission;
  if (permission === 'default') {
    try {
      permission = await Notification.requestPermission();
    } catch {
      return false;
    }
    sendWeb({ type: 'web.focus', visible: document.visibilityState === 'visible', focused: document.hasFocus(), notify: permission });
  }
  if (permission !== 'granted') return false;
  try {
    const n = new Notification(title, { body, tag: conversationId ?? undefined });
    n.onclick = () => {
      window.focus();
      if (conversationId) openConversation(conversationId);
      n.close();
    };
    return true;
  } catch {
    return false;
  }
}

/** Files / Changes / Chats: beside the chat on either side (or over it on a narrow window). */
function Explorer(props: { onNotes?: () => void }) {
  const [chatsSeen, setChatsSeen] = createSignal(panelTab() === 'chats');
  createEffect(() => panelTab() === 'chats' && setChatsSeen(true));
  const rect = () => layout().explorer;
  const [refresh, setRefresh] = createSignal(0);
  const [git, setGit] = createSignal<GitStatus | null>(null);
  const [gitError, setGitError] = createSignal('');
  const [gitLoading, setGitLoading] = createSignal(false);
  const [moreOpen, setMoreOpen] = createSignal(false);
  let moreBtn!: HTMLButtonElement;

  let gitSeq = 0;
  const loadGit = async () => {
    const r = root();
    if (!r || !panelShown()) return;
    const n = ++gitSeq;
    setGitLoading(true);
    try {
      const s = await ide<GitStatus>({ op: 'gitStatus', project: r });
      if (n !== gitSeq) return;
      setGit(s);
      setGitError(s.isGitRepo || !s.error || /not a git repository/i.test(s.error) ? '' : s.error);
    } catch (e) {
      if (n === gitSeq) setGitError(e instanceof Error ? e.message : String(e));
    } finally {
      if (n === gitSeq) setGitLoading(false);
    }
  };
  const gitChanged = () => {
    void loadGit();
    refreshDiffs();
  };

  // another project: its own changes
  createEffect(
    on(root, () => {
      setGit(null);
      setGitError('');
      void loadGit();
    }),
  );
  createEffect(on(panelShown, (shown) => shown && void loadGit(), { defer: true }));
  // a reply finished: the agent may have changed files
  createEffect(
    on(
      () => state.chat.isStreaming,
      (streaming, was) => {
        if (was && !streaming) gitChanged();
      },
      { defer: true },
    ),
  );
  // back in this tab (files changed meanwhile)
  let lastFocus = 0;
  const onFocus = () => {
    if (Date.now() - lastFocus < 3000) return;
    lastFocus = Date.now();
    void loadGit();
  };
  onMount(() => window.addEventListener('focus', onFocus));
  onCleanup(() => window.removeEventListener('focus', onFocus));

  const count = () => {
    const g = git();
    return g?.isGitRepo ? g.stagedFiles.length + g.unstagedFiles.length + g.untrackedFiles.length : 0;
  };

  // ---- the folder switcher (the Files header's folder name): the main chat's folder, the chat tabs' folders, recent
  // projects, another folder; a pick stays (📌) until "Follow the main chat"
  const [rootMenu, setRootMenu] = createSignal<HTMLElement | null>(null);
  const [recent, setRecent] = createSignal<ProjectView[]>([]);
  const openRootMenu = (el: HTMLElement) => {
    setRootMenu(el);
    requestProjects((p) => setRecent(p));
  };
  const rootItems = (): MenuItem[] => {
    const here = root();
    const items: MenuItem[] = [
      {
        label: 'Follow the main chat',
        icon: pinnedRoot() ? 'chat_bubble' : 'check',
        description: shortPath(followRoot(), '') || 'its project folder',
        onClick: () => setPinnedRoot(null),
      },
    ];
    const seen = new Set<string>([followRoot()]);
    const tabs = editor.tabs.filter((t) => t.kind === 'chat' && t.chatFolder && !seen.has(t.chatFolder) && (seen.add(t.chatFolder), true));
    tabs.forEach((t, i) =>
      items.push({
        label: pathBaseName(t.chatFolder!),
        icon: samePath(here, t.chatFolder) && pinnedRoot() ? 'check' : 'chat_bubble',
        description: `chat: ${t.title}`,
        divider: i === 0,
        onClick: () => showFolder(t.chatFolder!),
      }),
    );
    recent()
      .filter((p) => !seen.has(p.path) && (seen.add(p.path), true))
      .slice(0, 8)
      .forEach((p, i) =>
        items.push({
          label: p.name || pathBaseName(p.path),
          icon: samePath(here, p.path) && pinnedRoot() ? 'check' : 'folder_o',
          description: shortPath(p.path, ''),
          divider: i === 0,
          onClick: () => showFolder(p.path),
        }),
      );
    items.push({
      label: 'Another folder…',
      icon: 'folder_open',
      divider: true,
      onClick: () => pickFolder((p) => p && showFolder(uriPath(p.uri) ?? p.path)),
    });
    return items;
  };

  // a file saved in the editor: its git state again (a moment later: several saves come at once)
  let saveTimer: ReturnType<typeof setTimeout> | undefined;
  createEffect(
    on(
      savedTick,
      () => {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(() => void loadGit(), 600);
      },
      { defer: true },
    ),
  );
  onCleanup(() => clearTimeout(saveTimer));

  // git's view of each file for the Files tree (VS Code's decorations): the letter on changed files, a dot on the
  // folders they are in
  const decor = createMemo(() => {
    const g = git();
    const files = new Map<string, { letter: string; cls: string }>();
    const dirs = new Map<string, string>();
    if (!g?.isGitRepo) return { files, dirs };
    const r = root().replace(/[\\/]+$/, '');
    const add = (f: GitFile, untracked: boolean) => {
      const letter = untracked || f.status === '?' || !f.status ? 'U' : f.status;
      const abs = `${r}/${f.path.replace(/\/+$/, '')}`;
      if (files.has(abs)) return;
      const cls = `s-${letter === 'U' || letter === 'A' ? 'U' : letter === 'D' ? 'D' : letter === 'C' || letter === '!' ? 'C' : 'M'}`;
      files.set(abs, { letter, cls });
      for (let p = abs.slice(0, abs.lastIndexOf('/')); p.length > r.length; p = p.slice(0, p.lastIndexOf('/'))) if (!dirs.has(p)) dirs.set(p, cls);
    };
    g.unstagedFiles.forEach((f) => add(f, false));
    g.untrackedFiles.forEach((f) => add(f, true));
    g.stagedFiles.forEach((f) => add(f, false));
    return { files, dirs };
  });
  const decorOf = (path: string, isDir: boolean): Decor => {
    const d = decor();
    const f = d.files.get(path);
    if (f) return f;
    const inside = isDir ? d.dirs.get(path) : undefined;
    return inside ? { inside } : null;
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !rect() || rect()!.docked) return;
    if ((e.target as HTMLElement | null)?.closest?.('.xterm, .monaco-editor')) return;
    togglePanel(false);
  };
  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => document.removeEventListener('keydown', onKey));

  return (
    <>
      <Show when={rect() && !rect()!.docked}>
        <div class="web-panel-scrim" onClick={() => togglePanel(false)} />
      </Show>
      <aside
        class="web-panel"
        classList={{ shown: !!rect(), docked: !!rect()?.docked, overlay: !!rect() && !rect()!.docked, left: explorerSide() === 'left' }}
        style={rect() ? { left: `${rect()!.x}px`, top: `${rect()!.y}px`, width: `${rect()!.w}px`, height: `${rect()!.h}px` } : undefined}
        aria-hidden={!rect()}
      >
        <div class="wp-head" onPointerDown={(e) => rect()?.docked && startPartDrag('explorer', e)}>
          {/* icons only, as VS Code's activity bar: Files, Changes (git), Chats (the chat list here too) */}
          <div class="wp-tabs" role="tablist">
            <button
              class="wp-tab"
              classList={{ on: panelTab() === 'files' }}
              role="tab"
              aria-label="Files"
              aria-selected={panelTab() === 'files'}
              title={`Files (${isMac ? '⌘⇧' : 'Ctrl+Shift+'}E)`}
              onClick={() => setPanelTab('files')}
            >
              <Icon name="folder_o" size={19} />
            </button>
            <button
              class="wp-tab"
              classList={{ on: panelTab() === 'changes' }}
              role="tab"
              aria-label="Changes"
              aria-selected={panelTab() === 'changes'}
              title={`Changes: git${count() ? ` (${count()} changed)` : ''} (${isMac ? '⌘⇧' : 'Ctrl+Shift+'}G)`}
              onClick={() => {
                setPanelTab('changes');
                void loadGit();
              }}
            >
              <Codicon name="branch" size={19} />
              <Show when={count() > 0}>
                <span class="wp-count">{count() > 99 ? '99+' : count()}</span>
              </Show>
            </button>
            <button
              class="wp-tab"
              classList={{ on: panelTab() === 'chats' }}
              role="tab"
              aria-label="Chats"
              aria-selected={panelTab() === 'chats'}
              title="Chats (the chat list here; the chat list beside the chat can stay or be hidden)"
              onClick={() => setPanelTab('chats')}
            >
              <Icon name="forum" size={19} />
            </button>
          </div>
          <span class="wp-title">{panelTab() === 'files' ? 'Files' : panelTab() === 'changes' ? 'Changes' : 'Chats'}</span>
          <Show when={pinnedRoot() && panelTab() !== 'chats'}>
            <button class="icon-btn wp-btn wp-pin" title={`Showing ${pinnedRoot()} (picked by hand). Click: follow the main chat's folder again`} onClick={() => setPinnedRoot(null)}>
              <Icon name="push_pin" size={15} />
            </button>
          </Show>
          <span class="wp-spacer" />
          <button
            class="icon-btn wp-btn"
            title="Refresh"
            onClick={() => {
              setRefresh((n) => n + 1);
              gitChanged();
            }}
          >
            <Icon name="refresh" size={17} />
          </button>
          <button class="icon-btn wp-btn" ref={moreBtn} title="More" onClick={() => setMoreOpen((o) => !o)}>
            <Icon name="more_vert" size={17} />
          </button>
          {/* beside the chat it hides with the top bar's button or Ctrl+B; over the chat it needs its own */}
          <Show when={rect() && !rect()!.docked}>
            <button class="icon-btn wp-btn" title="Close" onClick={() => togglePanel(false)}>
              <Icon name="close" size={18} />
            </button>
          </Show>
          <DropdownMenu anchor={() => rootMenu() ?? undefined} open={!!rootMenu()} onClose={() => setRootMenu(null)} minWidth={260} items={rootItems()} />
          <DropdownMenu
            anchor={() => moreBtn}
            open={moreOpen()}
            onClose={() => setMoreOpen(false)}
            align="end"
            minWidth={220}
            items={[
              {
                label: explorerSide() === 'left' ? 'Move to the right' : 'Move to the left',
                description: 'The editor comes along; the chat goes to the other side',
                icon: 'swap_horiz',
                onClick: () => setExplorerSide((s) => (s === 'left' ? 'right' : 'left')),
              },
              {
                label: 'Copy the folder path',
                icon: 'copy',
                onClick: () => {
                  copyText(root());
                  showToast('Path copied', 'success');
                },
              },
              { label: 'Hide this panel', icon: 'close', description: `${isMac ? '⌘' : 'Ctrl+'}B shows it again`, divider: true, onClick: () => togglePanel(false) },
            ]}
          />
        </div>
        <div class="wp-body">
          {/* both lists stay mounted (open folders, scroll) while the other tab is shown */}
          <div class="wp-pane" classList={{ hidden: panelTab() !== 'files' }}>
            <FilesTree
              root={root()}
              selected={activeFilePath()}
              refresh={refresh()}
              onChanged={gitChanged}
              decor={decorOf}
              pinned={!!pinnedRoot()}
              onRootMenu={openRootMenu}
            />
          </div>
          <div class="wp-pane wp-pane-scm" classList={{ hidden: panelTab() !== 'changes' }}>
            <ChangesView root={root()} status={git()} error={gitError()} loading={gitLoading()} onChanged={gitChanged} />
          </div>
          {/* the chat list (the same one as beside the chat), made the first time the tab is opened */}
          <Show when={chatsSeen()}>
            <div class="wp-pane wp-pane-chats" classList={{ hidden: panelTab() !== 'chats' }}>
              <Drawer embedded open={panelTab() === 'chats' && panelShown()} onClose={() => {}} onNotes={props.onNotes} />
            </div>
          </Show>
        </div>
      </aside>
    </>
  );
}

/**
 * The browser version's layer in a chat tab's page (?embed=chat): the dialogs and drops of this chat only; it tells the
 * main page which chat it shows, passes up what belongs to the main page (open a file, run in the terminal, open a
 * chat tab) and its keys (Ctrl+B, Ctrl+J, Ctrl+P…).
 */
function ChatTabLayer() {
  const report = () =>
    sendWeb({
      type: 'web.focus',
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      notify: 'Notification' in window ? Notification.permission : 'unsupported',
    });
  createEffect(() =>
    toParent({
      kind: 'state',
      chatId: state.chat.conversationId,
      agent: state.chat.agent,
      title: state.chat.conversation?.title ?? (state.chat.conversationId ? 'Chat' : 'New Chat'),
      busy: state.chat.isStreaming,
      folder: chatFolder(),
    }),
  );
  setChatMenuExtra(() => showInFilesItem);
  // the main page's keys work here too
  const onKey = (e: KeyboardEvent) => {
    const mod = isMac ? e.metaKey : e.ctrlKey;
    const k = e.key.toLowerCase();
    const ours =
      (e.ctrlKey && !e.metaKey && (e.key === '`' || e.code === 'Backquote')) ||
      (mod && !e.altKey && !e.shiftKey && (k === 'b' || k === 'j' || k === 'p')) ||
      (mod && !e.altKey && e.shiftKey && (k === 'e' || k === 'g'));
    if (!ours || window.parent === window) return;
    e.preventDefault();
    e.stopPropagation();
    window.parent.document.dispatchEvent(
      new KeyboardEvent('keydown', { key: e.key, code: e.code, ctrlKey: e.ctrlKey, metaKey: e.metaKey, shiftKey: e.shiftKey, altKey: e.altKey, bubbles: true, cancelable: true }),
    );
  };
  const handle = (m: WebHostToView) => {
    switch (m.type) {
      case 'web.info':
        report();
        return;
      case 'web.req':
        return void onRequest(m.id, m.req);
      case 'web.cancel':
        return cancelAsk(m.id);
      case 'web.copy':
        return copyText(m.text);
      case 'web.download':
        return downloadBase64(m.name, m.base64, m.mime);
      case 'web.notify':
        if (m.actionId && m.actionLabel) {
          const actionId = m.actionId;
          actionToast(m.message, m.level ?? 'info', m.actionLabel, () => sendWeb({ type: 'web.notifyAction', actionId }));
        } else showToast(m.message, m.level ?? 'info');
        return;
      case 'web.openUrl': {
        const w = window.open(m.url, '_blank');
        if (w) w.opener = null;
        return;
      }
      case 'web.openFile':
        // a Markdown file from this chat: shown here; anything else opens in the main page's editor
        if (!m.line && /\.(md|markdown|mdown|mkd)$/i.test(m.path)) return openMdViewer(m.path);
        return toParent({ kind: 'web', msg: m });
      case 'web.openText':
      case 'web.command':
      case 'web.openChatTab':
        return toParent({ kind: 'web', msg: m });
      default:
        return;
    }
  };
  onMount(() => {
    report();
    document.addEventListener('visibilitychange', report);
    window.addEventListener('focus', report);
    window.addEventListener('blur', report);
    document.addEventListener('keydown', onKey, true);
    onCleanup(onWeb(handle));
  });
  onCleanup(() => {
    document.removeEventListener('visibilitychange', report);
    window.removeEventListener('focus', report);
    window.removeEventListener('blur', report);
    document.removeEventListener('keydown', onKey, true);
  });
  return (
    <>
      <WebDrops />
      <MdViewer />
      <WebDialogs />
    </>
  );
}
