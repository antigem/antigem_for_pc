// The browser version's own parts (antigem-web; App.tsx loads this file only outside VS Code): the side panel with
// Files / Changes and the viewer, the stand-ins for VS Code's dialogs, and what the server asks the browser to do
// (copy, open a link, download, notify).
import { createEffect, createSignal, on, onCleanup, onMount, Show } from 'solid-js';
import { Dialog, Icon } from '../ui/primitives';
import { chatWorkspaceUri, newChatProjectUri, openConversation, showToast, state } from '../state/store';
import { FilesTree } from './Files';
import { ChangesView } from './Changes';
import { Viewer } from './Viewer';
import { actionToast, ask, cancelAsk, showCommand, WebDialogs, answer } from './Dialogs';
import { ide, onWeb, openInViewer, panelDocked, panelOverlay, panelShown, panelTab, panelWidth, sendWeb, setPanelTab, setPanelWidth, setViewer, togglePanel, viewer } from './state';
import { chooseFiles, copyText, downloadBase64, shortPath, uriPath } from './util';
import type { GitStatus, WebHostToView, WebRequest } from '@shared/web';
import './web.css';

const [info, setInfo] = createSignal<{ workspace: string; version: string; logFile: string } | null>(null);

/** The folder the panel shows: the open chat's, else the one a new chat would use, else where antigem-web started. */
const root = () => uriPath(chatWorkspaceUri()) ?? uriPath(newChatProjectUri()) ?? info()?.workspace ?? '';

/** ☰-row button: shows / hides the side panel. */
export function PanelToggle() {
  return (
    <button class="header-icon" classList={{ 'web-toggle-on': panelShown() }} title={panelShown() ? 'Hide files and changes' : 'Files and changes'} onClick={() => togglePanel()}>
      <svg width="19" height="19" viewBox="0 0 24 24" aria-hidden="true">
        <rect x="3.5" y="4.5" width="17" height="15" rx="2.5" fill="none" stroke="currentColor" stroke-width="1.8" />
        <rect x="13.5" y="5.4" width="6.1" height="13.2" rx="1" fill="currentColor" opacity={panelShown() ? 0.9 : 0.25} />
      </svg>
    </button>
  );
}

export default function WebLayer() {
  // the tab's focus and notification permission (the server notifies only about chats not looked at)
  const report = () =>
    sendWeb({
      type: 'web.focus',
      visible: document.visibilityState === 'visible',
      focused: document.hasFocus(),
      notify: 'Notification' in window ? Notification.permission : 'unsupported',
    });
  onMount(() => {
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
  });
  onCleanup(() => {
    document.removeEventListener('visibilitychange', report);
    window.removeEventListener('focus', report);
    window.removeEventListener('blur', report);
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
        return openInViewer({ kind: 'file', path: m.path, line: m.line, endLine: m.endLine });
      case 'web.openText':
        return openInViewer({ kind: 'text', title: m.title, content: m.content, language: m.language });
      case 'web.download':
        return downloadBase64(m.name, m.base64, m.mime);
      case 'web.notify':
        if (m.actionId && m.actionLabel) {
          const actionId = m.actionId;
          actionToast(m.message, m.level ?? 'info', m.actionLabel, () => sendWeb({ type: 'web.notifyAction', actionId }));
        } else showToast(m.message, m.level ?? 'info');
        return;
      case 'web.command':
        return showCommand({ command: m.command, cwd: m.cwd });
      case 'web.badge':
        document.title = m.count > 0 ? `(${m.count}) AntiGem` : 'AntiGem';
        return;
      case 'web.openChatTab': {
        const w = window.open(`${location.origin}${location.pathname}#chat=${encodeURIComponent(m.conversationId)}`, '_blank');
        if (w) w.opener = null;
        return;
      }
    }
  };
  onMount(() => onCleanup(onWeb(handle)));

  return (
    <>
      <SidePanel />
      <WebDialogs />
      <UpdateNotice />
    </>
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
            {restarting() ? 'Restarting…' : `AntiGem ${update()!.version} is ready. It starts the next time AntiGem starts.`}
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
          {state.chat.isStreaming ? 'An agent is still working in this chat. ' : ''}Any chat that is still working stops. The page comes back by itself in a few seconds with
          version {update()?.version}.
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

function SidePanel() {
  const [refresh, setRefresh] = createSignal(0);
  const [git, setGit] = createSignal<GitStatus | null>(null);
  const [gitError, setGitError] = createSignal('');
  const [gitLoading, setGitLoading] = createSignal(false);
  const [expanded, setExpanded] = createSignal(false);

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

  // another project: its own changes (and the viewer closes)
  createEffect(
    on(root, (r, prev) => {
      setGit(null);
      setGitError('');
      if (prev !== undefined && r !== prev) setViewer(null);
      void loadGit();
    }),
  );
  createEffect(on(panelShown, (shown) => shown && void loadGit(), { defer: true }));
  // a reply finished: the agent may have changed files
  createEffect(
    on(
      () => state.chat.isStreaming,
      (streaming, was) => {
        if (was && !streaming) void loadGit();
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
  // the chat's width beside a docked panel (App.tsx: .app.web-panel-docked .screen)
  createEffect(() => document.documentElement.style.setProperty('--web-panel-w', `${panelWidth()}px`));

  const count = () => {
    const g = git();
    return g?.isGitRepo ? g.stagedFiles.length + g.unstagedFiles.length + g.untrackedFiles.length : 0;
  };
  const selectedFile = () => {
    const v = viewer();
    return v?.kind === 'file' ? v.path : null;
  };

  // drag the left edge to resize (the chat keeps at least 360px)
  const startResize = (e: PointerEvent) => {
    e.preventDefault();
    const el = e.currentTarget as HTMLElement;
    el.setPointerCapture(e.pointerId);
    const move = (ev: PointerEvent) => setPanelWidth(Math.round(Math.min(Math.max(window.innerWidth - ev.clientX, 320), Math.min(1200, window.innerWidth - 360))));
    const up = () => {
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('pointercancel', up);
    };
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('pointercancel', up);
  };

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || !panelShown()) return;
    if (expanded()) setExpanded(false);
    else if (panelOverlay()) togglePanel(false);
  };
  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => document.removeEventListener('keydown', onKey));

  return (
    <>
      <Show when={panelOverlay() || (expanded() && panelShown())}>
        <div class="web-panel-scrim" onClick={() => (expanded() ? setExpanded(false) : togglePanel(false))} />
      </Show>
      <aside
        class="web-panel"
        classList={{ shown: panelShown(), docked: panelDocked() && !expanded(), overlay: panelOverlay() || expanded(), expanded: expanded() }}
        style={{ width: expanded() ? 'min(1100px, 92vw)' : panelOverlay() ? 'min(520px, 94vw)' : `${panelWidth()}px` }}
        aria-hidden={!panelShown()}
      >
        <Show when={panelDocked() && !expanded()}>
          <div class="web-panel-resize" onPointerDown={startResize} title="Drag to resize" />
        </Show>
        <div class="wp-head">
          <div class="wp-tabs" role="tablist">
            <button
              class="wp-tab"
              classList={{ on: panelTab() === 'files' && !viewer() }}
              role="tab"
              onClick={() => {
                setPanelTab('files');
                setViewer(null);
              }}
            >
              Files
            </button>
            <button
              class="wp-tab"
              classList={{ on: panelTab() === 'changes' && !viewer() }}
              role="tab"
              onClick={() => {
                setPanelTab('changes');
                setViewer(null);
                void loadGit();
              }}
            >
              Changes
              <Show when={count() > 0}>
                <span class="wp-count">{count() > 999 ? '999+' : count()}</span>
              </Show>
            </button>
          </div>
          <span class="wp-spacer" />
          <Show when={!viewer()}>
            <button
              class="icon-btn wp-btn"
              title="Refresh"
              onClick={() => {
                setRefresh((n) => n + 1);
                void loadGit();
              }}
            >
              <Icon name="refresh" size={17} />
            </button>
          </Show>
          <button class="icon-btn wp-btn" title="Close" onClick={() => (expanded() ? setExpanded(false) : togglePanel(false))}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div class="wp-root" title={root()}>
          <Icon name="folder_o" size={14} />
          {/* a long path is cut at its start (rtl box), the text itself stays left-to-right */}
          <span>
            <bdi dir="ltr">{shortPath(root(), '') || 'No project folder'}</bdi>
          </span>
        </div>
        <div class="wp-body">
          {/* both lists stay mounted (open folders, scroll) while the viewer or the other tab is shown */}
          <div class="wp-pane" classList={{ hidden: !!viewer() || panelTab() !== 'files' }}>
            <FilesTree root={root()} selected={selectedFile()} refresh={refresh()} />
          </div>
          <div class="wp-pane" classList={{ hidden: !!viewer() || panelTab() !== 'changes' }}>
            <ChangesView root={root()} status={git()} error={gitError()} loading={gitLoading()} onChanged={() => void loadGit()} />
          </div>
          <Show when={viewer()}>
            <Viewer root={root()} expanded={expanded()} onExpand={() => setExpanded((x) => !x)} />
          </Show>
        </div>
      </aside>
    </>
  );
}
