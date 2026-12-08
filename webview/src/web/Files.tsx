// The side panel's Files tab (browser version only): the project's folders, read one level at a time from the bridge
// (/api/tree?depth=1, as the Android app's IDE). A file opens in an editor tab (a single click: a preview tab, a double click keeps it).
import { createEffect, createSignal, For, on, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { Icon } from '../ui/primitives';
import { ide } from './state';
import { openFile } from './editor/store';
import type { IdeNode } from '@shared/web';

interface DirState {
  entries?: IdeNode[];
  error?: string;
  loading?: boolean;
}

export function FilesTree(props: { root: string; selected: string | null; refresh: number }) {
  const [dirs, setDirs] = createStore<Record<string, DirState>>({});
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());

  const load = async (dir: string) => {
    setDirs(dir, (d) => ({ ...(d ?? {}), loading: true }));
    try {
      const entries = await ide<IdeNode[]>({ op: 'tree', dir });
      setDirs(dir, { entries, loading: false });
    } catch (e) {
      setDirs(dir, { error: e instanceof Error ? e.message : String(e), loading: false });
    }
  };

  createEffect(
    on(
      () => props.root,
      (root) => {
        setDirs(reconcile({}));
        setOpen(new Set<string>());
        if (root) void load(root);
      },
    ),
  );
  // ⟳: the root and every open folder again
  createEffect(
    on(
      () => props.refresh,
      () => {
        if (!props.root) return;
        void load(props.root);
        for (const d of open()) void load(d);
      },
      { defer: true },
    ),
  );

  const toggle = (dir: string) => {
    const next = new Set(open());
    if (next.has(dir)) next.delete(dir);
    else {
      next.add(dir);
      if (!dirs[dir]?.entries) void load(dir);
    }
    setOpen(next);
  };

  const Level = (p: { dir: string; depth: number }) => (
    <>
      <Show when={dirs[p.dir]?.error}>
        <div class="wf-note error" style={{ 'padding-left': `${12 + p.depth * 14}px` }}>
          {dirs[p.dir]!.error}
        </div>
      </Show>
      <Show when={dirs[p.dir]?.loading && !dirs[p.dir]?.entries}>
        <div class="wf-note" style={{ 'padding-left': `${12 + p.depth * 14}px` }}>
          Loading…
        </div>
      </Show>
      <Show when={dirs[p.dir]?.entries?.length === 0}>
        <div class="wf-note" style={{ 'padding-left': `${12 + p.depth * 14}px` }}>
          Empty
        </div>
      </Show>
      <For each={dirs[p.dir]?.entries ?? []}>
        {(n) => {
          const isOpen = () => n.isDir && open().has(n.path);
          return (
            <>
              <button
                class="wf-row"
                classList={{ sel: props.selected === n.path, dir: n.isDir }}
                style={{ 'padding-left': `${6 + p.depth * 14}px` }}
                title={n.path}
                onClick={() => (n.isDir ? toggle(n.path) : openFile(n.path, { preview: true }))}
                onDblClick={() => !n.isDir && openFile(n.path)}
              >
                <span class="wf-chev" classList={{ open: isOpen() }}>
                  <Show when={n.isDir}>
                    <Icon name="chevron_right" size={16} />
                  </Show>
                </span>
                <Icon name={n.isDir ? (isOpen() ? 'folder_open' : 'folder') : 'description_o'} size={16} class="wf-icon" />
                <span class="wf-name">{n.name}</span>
              </button>
              <Show when={isOpen()}>
                <Level dir={n.path} depth={p.depth + 1} />
              </Show>
            </>
          );
        }}
      </For>
    </>
  );

  return (
    <div class="wf">
      <Show when={props.root} fallback={<div class="wf-note">No project folder</div>}>
        <Level dir={props.root} depth={0} />
      </Show>
    </div>
  );
}
