// The side panel's Files tab (browser version only): the project's folders, read one level at a time from the bridge
// (/api/tree?depth=1, as the Android app's IDE). A file opens in an editor tab (a single click: a preview tab, a double click keeps it).
// Right click (on a row, or the empty space for the project folder): new file / folder, rename, duplicate, delete (to
// the Trash; if that fails, it asks to delete for good), copy the path, add to the chat. A name is typed in place, as
// in VS Code. F2 renames, Delete (Cmd+Backspace on a Mac) deletes the focused row. The server does these (src/web/ide.ts)
// and never overwrites an existing name.
import { createEffect, createSignal, For, on, onMount, Show } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import { Dialog, DropdownMenu, Icon, type MenuItem } from '../ui/primitives';
import { showToast } from '../state/store';
import { addComposerAttachments, fileChip } from '../components/InputBar';
import { ide } from './state';
import { copyText } from './util';
import { filesDeleted, filesMoved, openFile } from './editor/store';
import type { IdeNode } from '@shared/web';

interface DirState {
  entries?: IdeNode[];
  error?: string;
  loading?: boolean;
}

/** A name being typed: a rename of [node], or a new file / folder in [dir]. */
type Editing = { mode: 'rename'; node: IdeNode; dir: string } | { mode: 'file' | 'folder'; dir: string };

/** A question before deleting: to the Trash first; [permanent] after the Trash failed ([why]). */
interface Deleting {
  node: IdeNode;
  dir: string;
  permanent?: boolean;
  why?: string;
}

const sep = (p: string) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');
const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}${sep(dir)}${name}`;
const parentOf = (p: string) => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '') || p;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const isMac = /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);

export function FilesTree(props: { root: string; selected: string | null; refresh: number; onChanged?: () => void }) {
  const [dirs, setDirs] = createStore<Record<string, DirState>>({});
  const [open, setOpen] = createSignal<ReadonlySet<string>>(new Set());
  const [menu, setMenu] = createSignal<{ x: number; y: number; node: IdeNode | null; dir: string } | null>(null);
  const [editing, setEditing] = createSignal<Editing | null>(null);
  const [deleting, setDeleting] = createSignal<Deleting | null>(null);
  let menuAnchor!: HTMLDivElement;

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
      (root, prev) => {
        // the same folder again (something else it was worked out from changed): keep the open folders
        if (root === prev) return;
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
  const expand = (dir: string) => {
    if (dir === props.root || open().has(dir)) return;
    toggle(dir);
  };

  // ---- actions

  /** After a change in [dir]: its list again, and the Changes tab. */
  const changed = (...dirsChanged: string[]) => {
    for (const d of new Set(dirsChanged)) if (d === props.root || open().has(d) || dirs[d]) void load(d);
    props.onChanged?.();
  };

  const relative = (p: string) => {
    const root = props.root.replace(/[\\/]+$/, '');
    return p.startsWith(`${root}/`) || p.startsWith(`${root}\\`) ? p.slice(root.length + 1) : p;
  };

  const startNew = (dir: string, mode: 'file' | 'folder') => {
    expand(dir);
    setEditing({ mode, dir });
  };

  const commit = async (e: Editing, value: string) => {
    setEditing(null);
    const name = value.trim();
    if (!name) return;
    try {
      if (e.mode === 'rename') {
        if (name === e.node.name) return;
        if (/[\\/]/.test(name)) throw new Error('A name cannot contain / or \\');
        const to = join(e.dir, name);
        await ide({ op: 'rename', path: e.node.path, newPath: to });
        // open folders inside follow the new name
        if (e.node.isDir) setOpen((o) => new Set([...o].map((d) => (d === e.node.path || d.startsWith(`${e.node.path}/`) ? to + d.slice(e.node.path.length) : d))));
        filesMoved(e.node.path, to);
        changed(e.dir);
      } else {
        // "a/b.ts" makes the folder a too
        const p = join(e.dir, name.replace(/^[\\/]+/, ''));
        await ide({ op: 'create', path: p, isDir: e.mode === 'folder' });
        const first = join(e.dir, name.replace(/^[\\/]+/, '').split(/[\\/]/)[0]);
        if (first !== p) expand(first);
        changed(e.dir, parentOf(p));
        if (e.mode === 'file') openFile(p);
        else expand(p);
      }
    } catch (err) {
      showToast(message(err), 'error');
    }
  };

  const remove = async (d: Deleting) => {
    setDeleting(null);
    try {
      await ide({ op: d.permanent ? 'delete' : 'trash', path: d.node.path });
      filesDeleted(d.node.path);
      changed(d.dir);
      showToast(d.permanent ? `Deleted ${d.node.name}` : `Moved ${d.node.name} to the ${isMac ? 'Trash' : 'trash'}`, 'success');
    } catch (err) {
      // the Trash could not take it: ask about deleting for good
      if (!d.permanent) setDeleting({ ...d, permanent: true, why: message(err) });
      else showToast(message(err), 'error');
    }
  };

  const duplicate = async (node: IdeNode, dir: string) => {
    try {
      const to = await ide<string>({ op: 'duplicate', path: node.path });
      changed(dir);
      if (!node.isDir) openFile(to);
    } catch (err) {
      showToast(message(err), 'error');
    }
  };

  const copy = (text: string, what: string) => {
    copyText(text);
    showToast(`${what} copied`, 'success');
  };

  const menuItems = (): MenuItem[] => {
    const m = menu();
    if (!m) return [];
    const n = m.node;
    // new items go in the folder clicked, or beside the file clicked
    const into = n?.isDir ? n.path : m.dir;
    const items: MenuItem[] = [];
    if (n && !n.isDir) {
      items.push({ label: 'Open', icon: 'description_o', onClick: () => openFile(n.path) });
    }
    if (n) {
      items.push({ label: 'Add to chat', icon: 'add', description: n.isDir ? 'As a folder chip' : 'As a file chip', onClick: () => addComposerAttachments([fileChip(n.path, n.isDir ? 'folder' : 'file')]) });
    }
    items.push(
      { label: 'New file…', icon: 'file', divider: !!n, onClick: () => startNew(into, 'file') },
      { label: 'New folder…', icon: 'folder_o', onClick: () => startNew(into, 'folder') },
    );
    if (n) {
      items.push(
        { label: 'Rename…', icon: 'edit', description: 'F2', divider: true, onClick: () => setEditing({ mode: 'rename', node: n, dir: m.dir }) },
        { label: 'Duplicate', icon: 'copy', onClick: () => void duplicate(n, m.dir) },
      );
    }
    const target = n?.path ?? props.root;
    items.push(
      { label: 'Copy path', icon: 'copy', divider: true, onClick: () => copy(target, 'Path') },
      { label: 'Copy relative path', icon: 'copy', onClick: () => copy(n ? relative(n.path) : '.', 'Relative path') },
    );
    if (n) {
      items.push({
        label: isMac ? 'Move to Trash' : 'Delete',
        icon: 'delete',
        color: 'var(--danger)',
        iconColor: 'var(--danger)',
        description: isMac ? '⌘⌫' : 'Del',
        divider: true,
        onClick: () => setDeleting({ node: n, dir: m.dir }),
      });
    }
    return items;
  };

  const openMenu = (e: MouseEvent, node: IdeNode | null, dir: string) => {
    e.preventDefault();
    e.stopPropagation();
    menuAnchor.style.left = `${e.clientX}px`;
    menuAnchor.style.top = `${e.clientY}px`;
    setMenu({ x: e.clientX, y: e.clientY, node, dir });
  };

  const onRowKey = (e: KeyboardEvent, n: IdeNode, dir: string) => {
    if (e.key === 'F2') {
      e.preventDefault();
      setEditing({ mode: 'rename', node: n, dir });
    } else if (e.key === 'Delete' || (isMac && e.metaKey && e.key === 'Backspace')) {
      e.preventDefault();
      setDeleting({ node: n, dir });
    }
  };

  // ---- the tree

  /** The box a name is typed in (Enter: done, Escape: cancel, leaving it: done). */
  const NameInput = (p: { edit: Editing; depth: number; initial: string; isDir: boolean }) => {
    let input!: HTMLInputElement;
    let done = false;
    const finish = (save: boolean) => {
      if (done) return;
      done = true;
      if (save) void commit(p.edit, input.value);
      else setEditing(null);
    };
    onMount(() => {
      input.focus();
      // a rename selects the name without its extension, as VS Code does
      const dot = p.initial.lastIndexOf('.');
      input.setSelectionRange(0, p.isDir || dot <= 0 ? p.initial.length : dot);
    });
    return (
      <div class="wf-row wf-editing" style={{ 'padding-left': `${6 + p.depth * 14}px` }}>
        <span class="wf-chev" />
        <Icon name={p.isDir ? 'folder' : 'description_o'} size={16} class="wf-icon" />
        <input
          ref={input}
          class="wf-input"
          value={p.initial}
          spellcheck={false}
          autocomplete="off"
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Enter') {
              e.preventDefault();
              finish(true);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              finish(false);
            }
          }}
          onBlur={() => finish(true)}
        />
      </div>
    );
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
      {/* a new file / folder being named here */}
      <Show
        when={(() => {
          const e = editing();
          return e && e.mode !== 'rename' && e.dir === p.dir ? e : null;
        })()}
        keyed
      >
        {(e) => <NameInput edit={e} depth={p.depth} initial="" isDir={e.mode === 'folder'} />}
      </Show>
      <Show when={dirs[p.dir]?.entries?.length === 0 && !(editing() && editing()!.mode !== 'rename' && editing()!.dir === p.dir)}>
        <div class="wf-note" style={{ 'padding-left': `${12 + p.depth * 14}px` }}>
          Empty
        </div>
      </Show>
      <For each={dirs[p.dir]?.entries ?? []}>
        {(n) => {
          const isOpen = () => n.isDir && open().has(n.path);
          const renaming = () => {
            const e = editing();
            return e?.mode === 'rename' && e.node.path === n.path ? e : null;
          };
          return (
            <>
              <Show
                when={renaming()}
                keyed
                fallback={
                  <button
                    class="wf-row"
                    classList={{ sel: props.selected === n.path, dir: n.isDir, menu: menu()?.node?.path === n.path }}
                    style={{ 'padding-left': `${6 + p.depth * 14}px` }}
                    title={n.path}
                    onClick={() => (n.isDir ? toggle(n.path) : openFile(n.path, { preview: true }))}
                    onDblClick={() => !n.isDir && openFile(n.path)}
                    onContextMenu={(e) => openMenu(e, n, p.dir)}
                    onKeyDown={(e) => onRowKey(e, n, p.dir)}
                  >
                    <span class="wf-chev" classList={{ open: isOpen() }}>
                      <Show when={n.isDir}>
                        <Icon name="chevron_right" size={16} />
                      </Show>
                    </span>
                    <Icon name={n.isDir ? (isOpen() ? 'folder_open' : 'folder') : 'description_o'} size={16} class="wf-icon" />
                    <span class="wf-name">{n.name}</span>
                  </button>
                }
              >
                {(e) => <NameInput edit={e} depth={p.depth} initial={n.name} isDir={n.isDir} />}
              </Show>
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
    <div class="wf" onContextMenu={(e) => props.root && openMenu(e, null, props.root)}>
      <Show when={props.root} fallback={<div class="wf-note">No project folder</div>}>
        <Level dir={props.root} depth={0} />
      </Show>
      {/* the right-click menu opens at the mouse */}
      <div ref={menuAnchor} class="wf-menu-anchor" />
      <DropdownMenu anchor={() => menuAnchor} open={!!menu()} onClose={() => setMenu(null)} minWidth={230} items={menuItems()} />
      <Dialog
        open={!!deleting()}
        onClose={() => setDeleting(null)}
        title={deleting()?.permanent ? `Delete “${deleting()?.node.name}” for good?` : `Move “${deleting()?.node.name}” to the ${isMac ? 'Trash' : 'trash'}?`}
        radius={18}
        background="var(--surface-container-high)"
        actions={
          <>
            <button class="text-btn" onClick={() => setDeleting(null)}>
              Cancel
            </button>
            <button
              class="filled-btn"
              style={{
                background: deleting()?.permanent ? 'var(--error)' : 'var(--primary)',
                color: deleting()?.permanent ? 'var(--on-error)' : 'var(--on-primary)',
                'border-radius': '10px',
              }}
              onClick={() => deleting() && void remove(deleting()!)}
            >
              {deleting()?.permanent ? 'Delete for good' : isMac ? 'Move to Trash' : 'Move to trash'}
            </button>
          </>
        }
      >
        <Show
          when={deleting()?.permanent}
          fallback={<>{deleting()?.node.isDir ? 'The folder and everything in it go to the trash. ' : ''}You can restore it from there.</>}
        >
          It could not go to the trash ({deleting()?.why}). Deleting it cannot be undone.
        </Show>
        <div class="wf-dialog-path">{deleting() ? relative(deleting()!.node.path) : ''}</div>
      </Dialog>
    </div>
  );
}
