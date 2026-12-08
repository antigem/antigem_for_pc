// The browser version's editor (antigem-web): file and diff tabs beside the chat, like VS Code's editor. Monaco shows
// and edits the text (Ctrl+S saves); the tabs scroll sideways; each tab keeps its cursor and scroll. A file changed on
// disk, a save that would overwrite someone else's change and closing with unsaved changes are handled like the
// AntiGem app's IDE (store.ts). With no tab open the editor keeps its room (an empty editor with the keys, as VS Code's)
// until it is hidden. Markdown files have a Preview button (rendered by the chat's own Markdown renderer).
import { createEffect, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from 'solid-js';
import type * as Monaco from 'monaco-esm/editor/editor.api.js';
import { Dialog, DropdownMenu, Icon, type MenuItem } from '../../ui/primitives';
import { setEditorContext, showToast } from '../../state/store';
import { MarkdownContent } from '../../components/Markdown';
import { editorShown, explorerSide, layout, otherSide, setEditorHidden, setExplorerSide, setPanelTab, togglePanel, toggleTerminal } from '../state';
import { FileIcon } from '../icons/fileIcons';
import { Codicon } from '../codicons';
import { isMac, openQuickOpen } from '../QuickOpen';
import { copyText, shortPath } from '../util';
import { UnifiedDiff } from './UnifiedDiff';
import { startPartDrag } from '../partDrag';
import { inlineDiff, minimap, previewTabs, setInlineDiff, setMinimap, setPreviewTabs, setStickyScroll, setWrap, stickyScroll, wrap } from './prefs';
import {
  activateTab,
  activeTab,
  closeAsk,
  closeTab,
  closeTabs,
  diffModelsOf,
  editor,
  fileKey,
  imageOf,
  keepMine,
  loadMonaco,
  modelOf,
  onTabDispose,
  openCompare,
  openFile,
  overwrite,
  pinTab,
  reloadTab,
  replaceWithFile,
  saveTab,
  toggleMdPreview,
  tabOf,
  useDiskVersion,
  viewStates,
  type Tab,
} from './store';

type MonacoModule = Awaited<ReturnType<typeof loadMonaco>>;

/** A selection's text sent with a message at most (as VS Code's extension.ts). */
const MAX_SELECTION = 40_000;

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

/** The name a tab's icon is chosen by (its file's name; a text tab's title). */
const iconName = (t: Tab) => (t.path ? (t.path.split(/[\\/]/).pop() ?? t.title) : t.title);
export const isMarkdown = (name: string) => /\.(md|markdown|mdown|mkd|mdx)$/i.test(name);

export function EditorArea(props: { root: string }) {
  const rect = () => layout().editor;
  const [m, setM] = createSignal<MonacoModule | null>(null);
  let codeHost!: HTMLDivElement;
  let diffHost!: HTMLDivElement;
  let code: Monaco.editor.IStandaloneCodeEditor | null = null;
  let diff: Monaco.editor.IStandaloneDiffEditor | null = null;
  /** What Monaco shows now ('code' | 'diff' | null) and for which tab. */
  let shownKey: string | null = null;
  const [mode, setMode] = createSignal<'code' | 'diff' | null>(null);

  const mono = () => getComputedStyle(document.documentElement).getPropertyValue('--mono').trim() || 'monospace';

  // Monaco comes with the first tab
  createEffect(() => {
    if (!editor.tabs.length || m()) return;
    void loadMonaco().then((mod) => {
      if (m()) return;
      const common: Monaco.editor.IEditorOptions = {
        automaticLayout: true,
        fontFamily: mono(),
        fontSize: 13,
        lineHeight: 20,
        fontLigatures: false,
        minimap: { enabled: minimap(), renderCharacters: false, maxColumn: 100 },
        scrollBeyondLastLine: false,
        smoothScrolling: true,
        cursorBlinking: 'smooth',
        cursorSmoothCaretAnimation: 'on',
        renderLineHighlight: 'all',
        wordWrap: wrap() ? 'on' : 'off',
        stickyScroll: { enabled: stickyScroll() },
        bracketPairColorization: { enabled: true },
        padding: { top: 6, bottom: 6 },
        fixedOverflowWidgets: true,
        scrollbar: { verticalScrollbarSize: 12, horizontalScrollbarSize: 12, useShadows: false },
        mouseWheelZoom: true,
      };
      code = mod.monaco.editor.create(codeHost, { ...common, model: null, theme: 'antigem' });
      diff = mod.monaco.editor.createDiffEditor(diffHost, {
        ...common,
        theme: 'antigem',
        readOnly: true,
        originalEditable: false,
        renderSideBySide: !inlineDiff(),
        useInlineViewWhenSpaceIsLimited: true,
        ignoreTrimWhitespace: false,
        renderOverviewRuler: true,
        hideUnchangedRegions: { enabled: false },
      });
      const save = () => {
        if (editor.active) void saveTab(editor.active);
      };
      const KS = mod.monaco.KeyMod.CtrlCmd | mod.monaco.KeyCode.KeyS;
      code.addCommand(KS, save);
      diff.getModifiedEditor().addCommand(KS, save);
      code.onDidChangeCursorSelection(offerSoon);
      code.onDidChangeModel(offerSoon);
      setM(mod);
    });
  });

  // the file in front and its selected lines: the composer's offer chip, as VS Code's editor gives it (extension.ts
  // editorContext). Selections change with every cursor move: worked out once they settle, and only a real change
  // reaches the composer.
  let offerTimer: ReturnType<typeof setTimeout> | undefined;
  let offered = '';
  const offerSoon = () => {
    clearTimeout(offerTimer);
    offerTimer = setTimeout(offer, 120);
  };
  const offer = () => {
    const t = activeTab();
    const model = code?.getModel();
    if (!t || t.kind !== 'file' || mode() !== 'code' || !model || !editorShown()) {
      if (offered) setEditorContext(null);
      offered = '';
      return;
    }
    const sel = code!.getSelection();
    let selection: { startLine: number; endLine: number; text: string } | null = null;
    if (sel && !sel.isEmpty()) {
      // a selection that ends at column 1 of the next line covers only the lines above it
      const endLine = sel.endColumn === 1 && sel.endLineNumber > sel.startLineNumber ? sel.endLineNumber - 1 : sel.endLineNumber;
      const text = model.getValueInRange(sel);
      selection = { startLine: sel.startLineNumber, endLine, text: text.length > MAX_SELECTION ? text.slice(0, MAX_SELECTION) : text };
    }
    const key = `${t.path}:${selection ? `${selection.startLine}-${selection.endLine}:${selection.text.length}` : ''}`;
    if (key === offered) return;
    offered = key;
    const root = props.root.replace(/\/+$/, '');
    const relativePath = root && t.path.startsWith(`${root}/`) ? t.path.slice(root.length + 1) : t.path;
    setEditorContext({ path: t.path, relativePath, name: t.title, languageId: model.getLanguageId(), selection });
  };
  createEffect(on([() => activeTab()?.key, mode, editorShown], offerSoon, { defer: true }));
  onCleanup(() => {
    clearTimeout(offerTimer);
    if (offered) setEditorContext(null);
  });

  // a tab's models are about to go: Monaco lets go of them first
  onMount(() =>
    onCleanup(
      onTabDispose((key) => {
        if (shownKey !== key) return;
        saveView();
        code?.setModel(null);
        diff?.setModel(null);
        shownKey = null;
        setMode(null);
      }),
    ),
  );

  const saveView = () => {
    if (!shownKey) return;
    if (mode() === 'code' && code?.getModel()) viewStates.set(shownKey, code.saveViewState());
    if (mode() === 'diff' && diff?.getModel()) viewStates.set(shownKey, diff.saveViewState());
  };

  // the tab in front into Monaco
  createEffect(() => {
    const mod = m();
    const t = activeTab();
    const key = t?.key ?? null;
    const state = t?.state;
    const fallback = t?.diffFallback;
    const readOnly = t?.readOnly;
    if (!mod || !code || !diff) return;
    const want: 'code' | 'diff' | null =
      !t || state !== 'ready' || t.kind === 'chat' ? null : t.kind === 'file' || t.kind === 'text' ? 'code' : t.kind === 'diff' && fallback ? null : 'diff';
    if (shownKey !== key || mode() !== want) saveView();
    if (want === 'code') {
      const model = modelOf(key!);
      if (!model) return;
      const changed = code.getModel() !== model;
      if (changed) code.setModel(model);
      code.updateOptions({ readOnly: !!readOnly, readOnlyMessage: { value: t!.truncated ? 'Only the start of this large file is shown: it cannot be edited here' : 'This text cannot be edited' } });
      if (changed || shownKey !== key) {
        const vs = viewStates.get(key!) as Monaco.editor.ICodeEditorViewState | undefined;
        if (vs) code.restoreViewState(vs);
      }
    } else if (want === 'diff') {
      const dm = diffModelsOf(key!);
      if (!dm) return;
      const cur = diff.getModel();
      if (cur?.original !== dm.original || cur?.modified !== dm.modified) {
        diff.setModel({ original: dm.original, modified: dm.modified });
        const vs = viewStates.get(key!) as Monaco.editor.IDiffEditorViewState | undefined;
        if (vs) diff.restoreViewState(vs);
      }
      diff.updateOptions({ readOnly: t!.kind !== 'compare', originalEditable: false });
    } else if (shownKey && mode() !== null) {
      code.setModel(null);
      diff.setModel(null);
    }
    shownKey = want ? key : null;
    setMode(want);
  });

  createEffect(() => {
    const w = wrap();
    const mm = minimap();
    const sticky = stickyScroll();
    if (!m()) return;
    const o = { wordWrap: (w ? 'on' : 'off') as 'on' | 'off', minimap: { enabled: mm, renderCharacters: false, maxColumn: 100 }, stickyScroll: { enabled: sticky } };
    code?.updateOptions(o);
    diff?.updateOptions(o);
  });
  createEffect(() => {
    const inline = inlineDiff();
    if (m()) diff?.updateOptions({ renderSideBySide: !inline });
  });

  // a link from the chat: show those lines, selected (once per request)
  const revealed = new Map<string, number>();
  createEffect(
    on(
      () => [activeTab()?.reveal, activeTab()?.state, mode()] as const,
      ([reveal, state]) => {
        const t = activeTab();
        if (!reveal || state !== 'ready' || !t?.line || mode() !== 'code' || !code || revealed.get(t.key) === reveal) return;
        const model = code.getModel();
        if (!model) return;
        const a = Math.min(Math.max(1, t.line), model.getLineCount());
        const b = Math.min(Math.max(a, t.endLine ?? a), model.getLineCount());
        code.setSelection({ startLineNumber: a, startColumn: 1, endLineNumber: b, endColumn: model.getLineMaxColumn(b) });
        code.revealLinesInCenterIfOutsideViewport(a, b);
        revealed.set(t.key, reveal);
      },
    ),
  );

  // Ctrl+S anywhere while a file is in front (the browser would save the page)
  const onKey = (e: KeyboardEvent) => {
    if (!(e.ctrlKey || e.metaKey) || e.altKey || e.key.toLowerCase() !== 's' || !editorShown()) return;
    const t = activeTab();
    if (!t || (t.kind !== 'file' && t.kind !== 'compare')) return;
    e.preventDefault();
    void saveTab(t.key);
  };
  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => {
    document.removeEventListener('keydown', onKey);
    code?.dispose();
    diff?.dispose();
  });

  return (
    <section
      class="we"
      classList={{ shown: !!rect(), overlay: !!rect() && !rect()!.docked }}
      style={rect() ? { left: `${rect()!.x}px`, top: `${rect()!.y}px`, width: `${rect()!.w}px`, height: `${rect()!.h}px` } : undefined}
      aria-hidden={!rect()}
    >
      <EditorHead root={props.root} docked={!!rect()?.docked} />
      <Show when={activeTab()?.kind !== 'chat' && activeTab()} keyed>
        {(t) => <Status tab={t} root={props.root} />}
      </Show>
      <div class="we-body">
        {/* monaco-component: Monaco's theme colors (--vscode-*) are set on .monaco-editor and .monaco-component; its
            right-click menu sits beside .monaco-editor (a shadow root in this box) and takes them from here (without
            them: no background, black text) */}
        <div class="we-monaco monaco-component" ref={codeHost} classList={{ hidden: mode() !== 'code' || !!activeTab()?.mdPreview }} />
        <div class="we-monaco monaco-component" ref={diffHost} classList={{ hidden: mode() !== 'diff' }} />
        <Show when={activeTab()?.kind !== 'chat' && activeTab()} keyed>
          {(t) => <Other tab={t} monacoReady={!!m()} />}
        </Show>
        {/* chat tabs: each its own live chat page, kept while another tab is in front */}
        <For each={editor.tabs.filter((t) => t.kind === 'chat')}>{(t) => <ChatFrame tab={t} active={editor.active === t.key} />}</For>
        <Show when={activeTab()?.mdPreview && activeTab()?.state === 'ready' && m() ? activeTab()!.key : null} keyed>
          {(key) => <MdPreview tabKey={key} />}
        </Show>
      </div>
      <Show when={!editor.tabs.length}>
        <EmptyEditor docked={!!rect()?.docked} />
      </Show>
      <CloseDialog />
    </section>
  );
}

/** Whatever is not Monaco: loading, errors, pictures, other files, a diff as text. */
function Other(props: { tab: Tab; monacoReady: boolean }) {
  const t = () => tabOf(props.tab.key) ?? props.tab;
  return (
    <Switch>
      <Match when={t().state === 'idle' || t().state === 'loading' || (t().state === 'ready' && !props.monacoReady)}>
        <div class="wv-note">Opening…</div>
      </Match>
      <Match when={t().state === 'error'}>
        <div class="wv-note error">
          {t().error}
          <button class="text-btn" onClick={() => void reloadTab(t().key)}>
            Try again
          </button>
        </div>
      </Match>
      <Match when={t().state === 'image'}>
        <div class="wv-image">
          <img src={(t().reveal, imageOf(t().key))} alt={t().title} />
          <span class="wv-meta">
            {t().mime} · {size(t().size ?? 0)}
          </span>
        </div>
      </Match>
      <Match when={t().state === 'binary'}>
        <div class="wv-note">
          This file is not text: it cannot be shown here ({size(t().size ?? 0)}
          {t().mime ? `, ${t().mime}` : ''})
        </div>
      </Match>
      <Match when={t().kind === 'diff' && t().diffFallback && t().diff}>
        <div class="we-fallback">
          <UnifiedDiff target={t().diff!} reload={t().reveal ?? 0} />
        </div>
      </Match>
    </Switch>
  );
}

/** The tab strip and the editor's buttons. */
function EditorHead(props: { root: string; docked: boolean }) {
  let strip!: HTMLDivElement;
  const [menuFor, setMenuFor] = createSignal<{ key: string; el: HTMLElement } | null>(null);
  const [moreOpen, setMoreOpen] = createSignal(false);
  let moreBtn!: HTMLButtonElement;

  // the tab in front stays in view (scrollLeft only: scrollIntoView would move the page around it)
  createEffect(
    on(
      () => [editor.active, editor.tabs.length] as const,
      ([key]) => {
        if (!key) return;
        requestAnimationFrame(() => {
          const el = strip?.querySelector<HTMLElement>(`[data-key="${CSS.escape(key)}"]`);
          if (!el) return;
          const l = el.offsetLeft;
          const r = l + el.offsetWidth;
          if (l < strip.scrollLeft) strip.scrollLeft = l - 8;
          else if (r > strip.scrollLeft + strip.clientWidth) strip.scrollLeft = r - strip.clientWidth + 8;
        });
      },
    ),
  );
  // a mouse wheel scrolls the tabs sideways
  const onWheel = (e: WheelEvent) => {
    if (Math.abs(e.deltaY) <= Math.abs(e.deltaX)) return;
    strip.scrollLeft += e.deltaY;
    e.preventDefault();
  };

  const tabMenu = (): MenuItem[] => {
    const f = menuFor();
    const t = f && tabOf(f.key);
    if (!t) return [];
    const i = editor.tabs.findIndex((x) => x.key === t.key);
    const items: MenuItem[] = [
      { label: 'Close', icon: 'close', onClick: () => void closeTab(t.key) },
      { label: 'Close others', onClick: () => void closeTabs(editor.tabs.filter((x) => x.key !== t.key).map((x) => x.key)) },
      { label: 'Close to the right', onClick: () => void closeTabs(editor.tabs.slice(i + 1).map((x) => x.key)) },
      { label: 'Close saved', onClick: () => void closeTabs(editor.tabs.filter((x) => !x.dirty).map((x) => x.key)) },
      { label: 'Close all', onClick: () => void closeTabs(editor.tabs.map((x) => x.key)) },
    ];
    if (t.preview) items.push({ label: 'Keep open', icon: 'push_pin', divider: true, onClick: () => pinTab(t.key) });
    if (t.path)
      items.push({
        label: 'Copy the path',
        icon: 'copy',
        divider: !t.preview,
        onClick: () => {
          copyText(t.path);
          showToast('Path copied', 'success');
        },
      });
    return items;
  };

  const more = (): MenuItem[] => {
    const t = activeTab();
    const items: MenuItem[] = [];
    if (t && (t.kind === 'file' || t.kind === 'compare') && !t.readOnly) items.push({ label: 'Save', icon: 'save', description: 'Ctrl+S', onClick: () => void saveTab(t.key) });
    if (t && (t.kind === 'file' || t.kind === 'diff'))
      items.push({ label: t.kind === 'diff' ? 'Read the changes again' : 'Reload from disk', icon: 'refresh', description: t.dirty ? 'Unsaved changes are dropped (Undo brings them back)' : undefined, onClick: () => void reloadTab(t.key) });
    items.push(
      { label: wrap() ? 'Word wrap: on' : 'Word wrap: off', icon: 'format_list_numbered', divider: items.length > 0, onClick: () => setWrap((w) => !w) },
      { label: minimap() ? 'Minimap: on' : 'Minimap: off', icon: 'map', onClick: () => setMinimap((x) => !x) },
      {
        label: stickyScroll() ? 'Sticky scroll: on' : 'Sticky scroll: off',
        icon: 'push_pin',
        description: 'The class / function you are in, pinned at the top',
        onClick: () => setStickyScroll((x) => !x),
      },
      {
        label: previewTabs() ? 'Preview tabs: on' : 'Preview tabs: off',
        icon: 'layers',
        description: previewTabs() ? 'A click opens a tab the next click replaces (double-click or Shift+click keeps it)' : 'Every file opened keeps its tab',
        onClick: () => setPreviewTabs((x) => !x),
      },
      {
        label: explorerSide() === 'left' ? 'Move files and editor to the right' : 'Move files and editor to the left',
        description: 'The chat goes to the other side',
        icon: 'swap_horiz',
        divider: true,
        onClick: () => setExplorerSide(otherSide),
      },
      { label: 'Hide the editor', icon: 'close_fullscreen', description: 'The tabs stay open', onClick: () => setEditorHidden(true) },
      { label: 'Close all tabs', icon: 'close', onClick: () => void closeTabs(editor.tabs.map((x) => x.key)) },
    );
    return items;
  };

  return (
    <div class="we-head" onPointerDown={(e) => props.docked && startPartDrag('editor', e)}>
      <Show when={!props.docked}>
        <button class="icon-btn we-btn" title="Back to the chat (the tabs stay open)" onClick={() => setEditorHidden(true)}>
          <Icon name="arrow_back" size={18} />
        </button>
      </Show>
      <div class="we-tabs" ref={strip} onWheel={onWheel} role="tablist">
        <For each={editor.tabs}>
          {(t) => (
            <div
              class="we-tab"
              classList={{ on: editor.active === t.key, preview: t.preview, dirty: t.dirty, gone: t.disk?.kind === 'deleted' }}
              data-key={t.key}
              role="tab"
              aria-selected={editor.active === t.key}
              title={t.path || t.title}
              onClick={() => activateTab(t.key)}
              onDblClick={() => pinTab(t.key)}
              onAuxClick={(e) => {
                if (e.button === 1) {
                  e.preventDefault();
                  void closeTab(t.key);
                }
              }}
              onMouseDown={(e) => e.button === 1 && e.preventDefault()}
              onContextMenu={(e) => {
                e.preventDefault();
                setMenuFor({ key: t.key, el: e.currentTarget });
              }}
            >
              <Show when={t.kind === 'chat'} fallback={<FileIcon name={iconName(t)} class="we-tab-icon" />}>
                <span class="we-tab-chat" classList={{ busy: !!t.busy }} title={t.busy ? 'Replying…' : undefined}>
                  <Icon name="chat_bubble" size={13} />
                </span>
              </Show>
              <span class="we-tab-name">{t.title}</span>
              <Show when={t.kind === 'diff'}>
                <span class="we-tab-tag">{t.diff?.commit ? 'commit' : t.diff?.untracked ? 'new' : t.diff?.staged ? 'staged' : 'changes'}</span>
              </Show>
              <button
                class="we-tab-x"
                title={t.dirty ? 'Unsaved changes. Close' : 'Close'}
                onClick={(e) => {
                  e.stopPropagation();
                  void closeTab(t.key);
                }}
              >
                <span class="we-dot" />
                <Icon name="close" size={14} class="we-x" />
              </button>
            </div>
          )}
        </For>
      </div>
      <Show when={activeTab()?.kind === 'diff' && !activeTab()?.diffFallback}>
        <button class="text-btn we-mode" title="Show the two versions side by side, or the changes in one column" onClick={() => setInlineDiff((x) => !x)}>
          {inlineDiff() ? 'Inline' : 'Side by side'}
        </button>
      </Show>
      <Show when={(activeTab()?.kind === 'file' || activeTab()?.kind === 'text') && activeTab()?.state === 'ready' && isMarkdown(iconName(activeTab()!))}>
        <button
          class="icon-btn we-btn"
          classList={{ live: !!activeTab()?.mdPreview }}
          title={activeTab()?.mdPreview ? 'Show the text' : 'Preview (rendered Markdown)'}
          aria-pressed={!!activeTab()?.mdPreview}
          onClick={() => toggleMdPreview(activeTab()!.key)}
        >
          <Show when={activeTab()?.mdPreview} fallback={<Codicon name="preview" size={17} />}>
            <Icon name="code" size={17} />
          </Show>
        </button>
      </Show>
      <Show when={activeTab()?.kind === 'diff'}>
        <button class="icon-btn we-btn" title="Open the file (in place of the changes)" onClick={() => replaceWithFile(activeTab()!.key)}>
          <Codicon name="goToFile" size={17} />
        </button>
      </Show>
      <Show when={(activeTab()?.kind === 'file' || activeTab()?.kind === 'compare') && !activeTab()?.readOnly}>
        <button class="icon-btn we-btn" classList={{ live: !!tabOf(fileKey(activeTab()!.path))?.dirty }} title="Save (Ctrl+S)" disabled={!tabOf(fileKey(activeTab()!.path))?.dirty} onClick={() => void saveTab(activeTab()!.key)}>
          <Icon name="save" size={17} />
        </button>
      </Show>
      <button class="icon-btn we-btn" ref={moreBtn} title="More" onClick={() => setMoreOpen((o) => !o)}>
        <Icon name="more_vert" size={18} />
      </button>
      <DropdownMenu anchor={() => moreBtn} open={moreOpen()} onClose={() => setMoreOpen(false)} items={more()} align="end" minWidth={240} />
      <DropdownMenu anchor={() => menuFor()?.el} open={!!menuFor()} onClose={() => setMenuFor(null)} items={tabMenu()} minWidth={200} />
    </div>
  );
}

/** The line under the tabs: where the file is, what is going on (saving, read-only), and anything to decide. */
function Status(props: { tab: Tab; root: string }) {
  const t = () => tabOf(props.tab.key) ?? props.tab;
  const ft = () => (t().kind === 'compare' ? tabOf(fileKey(t().path)) : t());
  const dir = () => {
    const p = t().path;
    if (!p) return '';
    const name = p.split(/[\\/]/).pop() ?? p;
    return shortPath(p.slice(0, Math.max(0, p.length - name.length - 1)), props.root);
  };
  const name = () => t().path.split(/[\\/]/).pop() ?? t().title;
  return (
    <>
      <div class="we-crumbs">
        <span class="we-path" title={t().path}>
          <bdi dir="ltr">{dir()}</bdi>
        </span>
        <Show when={ft()?.saving}>
          <span class="we-flag">Saving…</span>
        </Show>
        <Show when={t().readOnly && t().kind === 'file' && t().state === 'ready'}>
          <span class="we-flag">Read-only</span>
        </Show>
        <Show when={t().kind === 'diff'}>
          <span class="we-flag">
            {t().diff?.commit ? `Commit ${t().diff!.commit!.slice(0, 7)}: before ↔ after` : t().diff?.untracked ? 'New file' : t().diff?.staged ? 'Last commit ↔ staged' : 'Staged ↔ your changes'}
          </span>
        </Show>
        <Show when={t().notice}>
          <span class="we-flag info">{t().notice}</span>
        </Show>
      </div>
      <Show when={t().truncated}>
        <div class="we-banner">Large file ({size(t().size ?? 0)}): only its start is shown, and it cannot be edited here.</div>
      </Show>
      <Show when={t().kind === 'compare'}>
        <div class="we-banner info">
          <span class="we-banner-text">Left: the file on disk now. Right: your version (you can still edit it).</span>
          <button class="text-btn" onClick={() => void overwrite(t().key)}>
            Save mine over it
          </button>
          <button class="text-btn" onClick={() => useDiskVersion(t().key)}>
            Use the disk version
          </button>
        </div>
      </Show>
      <Show when={t().kind === 'file' && t().disk} keyed>
        {(d) => (
          <div class="we-banner" classList={{ warn: d.kind !== 'deleted' }}>
            <Icon name="warning_amber" size={16} />
            <span class="we-banner-text">
              {d.kind === 'conflict'
                ? `Not saved: ${name()} was changed on disk after you opened it.`
                : d.kind === 'changed'
                  ? `${name()} was changed on disk, and you have unsaved changes here.`
                  : t().dirty
                    ? `${name()} was deleted on disk. Saving creates it again.`
                    : `${name()} was deleted on disk.`}
            </span>
            <Show when={d.kind !== 'deleted'}>
              <button class="text-btn" onClick={() => openCompare(t().path)}>
                Compare
              </button>
              <Show when={d.kind === 'conflict'} fallback={<button class="text-btn" onClick={() => keepMine(t().key)}>Keep mine</button>}>
                <button class="text-btn" onClick={() => void overwrite(t().key)}>
                  Overwrite
                </button>
              </Show>
              <button class="text-btn" onClick={() => useDiskVersion(t().key)}>
                Use the disk version
              </button>
            </Show>
            <Show when={d.kind === 'deleted' && !t().dirty}>
              <button class="text-btn" onClick={() => void closeTab(t().key)}>
                Close the tab
              </button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={ft()?.saveError}>
        <div class="we-banner error">
          <span class="we-banner-text">Could not save: {ft()!.saveError}</span>
          <button class="text-btn" onClick={() => void saveTab(ft()!.key)}>
            Try again
          </button>
        </div>
      </Show>
    </>
  );
}

/** "Save the changes?" before a tab with unsaved changes closes. */
function CloseDialog() {
  const names = () => (closeAsk()?.keys ?? []).map((k) => tabOf(k)?.title ?? k);
  const answer = (a: 'save' | 'discard' | 'cancel') => closeAsk()?.answer(a);
  return (
    <Dialog
      open={!!closeAsk()}
      onClose={() => answer('cancel')}
      title={names().length > 1 ? `Save the changes to ${names().length} files?` : `Save the changes to ${names()[0] ?? 'this file'}?`}
      actions={
        <>
          <button class="text-btn" onClick={() => answer('cancel')}>
            Cancel
          </button>
          <button class="text-btn" onClick={() => answer('discard')}>
            Don't save
          </button>
          <button class="text-btn strong" onClick={() => answer('save')}>
            {names().length > 1 ? 'Save all' : 'Save'}
          </button>
        </>
      }
    >
      <p class="wd-text">
        {names().length > 1 ? `${names().join(', ')} have changes that are not saved.` : 'Your changes are lost if you close without saving.'}
      </p>
    </Dialog>
  );
}

/** A Markdown tab rendered (the chat's renderer), following the text as it is edited. */
function MdPreview(props: { tabKey: string }) {
  const model = modelOf(props.tabKey);
  const [text, setText] = createSignal(model?.getValue() ?? '');
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sub = model?.onDidChangeContent(() => {
    clearTimeout(timer);
    timer = setTimeout(() => setText(model.getValue()), 150);
  });
  onCleanup(() => {
    clearTimeout(timer);
    sub?.dispose();
  });
  return (
    <div class="we-md">
      <div class="we-md-page markdown-file">
        <MarkdownContent text={text()} />
      </div>
    </div>
  );
}

/** No tab open: the keys to know (VS Code's empty editor), and a way to give the room back to the chat. */
function EmptyEditor(props: { docked: boolean }) {
  const mod = isMac ? '⌘' : 'Ctrl';
  const shift = isMac ? '⇧' : 'Shift';
  const keys: [string, string[], () => void][] = [
    ['Go to file', [mod, 'P'], openQuickOpen],
    ['Show / hide Files', [mod, 'B'], () => togglePanel()],
    ['Changes (git)', [mod, shift, 'G'], () => (setPanelTab('changes'), togglePanel(true))],
    ['Show / hide the terminal', [mod, 'J'], () => toggleTerminal()],
  ];
  return (
    <div class="we-empty">
      <Show when={props.docked}>
        <button class="icon-btn we-empty-hide" title="Hide the editor (it comes back when a file opens)" onClick={() => setEditorHidden(true)}>
          <Icon name="close" size={18} />
        </button>
      </Show>
      <div class="we-empty-mark" aria-hidden="true">
        <Icon name="code" size={64} />
      </div>
      <div class="we-empty-keys">
        {keys.map(([label, key, run]) => (
          <button class="we-empty-row" onClick={run}>
            <span class="we-empty-label">{label}</span>
            <span class="we-empty-key">
              {key.map((k) => (
                <kbd>{k}</kbd>
              ))}
            </span>
          </button>
        ))}
      </div>
      <p class="we-empty-hint">Open a file from Files, or drop one here to view it.</p>
    </div>
  );
}

/** A chat tab: the chat's own page (?embed=chat), made the first time the tab comes to the front, then kept (it stays live). */
function ChatFrame(props: { tab: Tab; active: boolean }) {
  const [seen, setSeen] = createSignal(props.active);
  createEffect(() => props.active && setSeen(true));
  // the address is fixed once: the chat it shows later (picked inside it) does not reload it
  const t = props.tab;
  const src = `/?embed=chat&tab=${encodeURIComponent(t.key)}#${t.chatId ? `chat=${encodeURIComponent(t.chatId)}&` : 'new&'}agent=${encodeURIComponent(t.chatAgent ?? '')}`;
  return (
    <Show when={seen()}>
      <iframe class="we-chat" classList={{ hidden: !props.active }} src={src} title={props.tab.title} />
    </Show>
  );
}
