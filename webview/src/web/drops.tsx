// Dragging files in the browser version (antigem-web), as in VS Code. Where the pointer is decides what a drop does:
// - Files (the explorer): files / folders from another app are written into the folder under the pointer (asks before
//   replacing); an explorer row moves there (Undo in the pop-up);
// - the editor: a picture or a text file from another app opens in a tab, without being saved anywhere; an explorer row opens;
// - the terminal: an explorer row's path is typed in;
// - anywhere else (the chat): attached to the message (pictures as pictures, other files uploaded to the server's
//   uploads folder; an explorer row as a file / folder chip).
// The shared DropZone (VS Code's "hold Shift") is off in a browser; this one is mounted by WebLayer.
import { createSignal, onCleanup, onMount, Show } from 'solid-js';
import { Dialog, Icon } from '../ui/primitives';
import { setFocusTick, showToast } from '../state/store';
import { addComposerAttachments, fileChip, imageFilesToChips } from '../components/InputBar';
import { ide, layout, panelTab } from './state';
import { filesMoved, openFile, openLocalFile } from './editor/store';
import { actionToast } from './Dialogs';
import { readUpload } from './util';
import type { ChatAttachment } from '@shared/model';

/** An explorer row being dragged: { path, isDir }. */
export const INTERNAL_DRAG = 'application/x-antigem-path';

const changeListeners = new Set<(dirs: string[], reveal?: string[]) => void>();
/** Folders whose files changed (a drop wrote or moved some): the explorer lists them again, [reveal] opened. */
export function onFilesChanged(f: (dirs: string[], reveal?: string[]) => void) {
  changeListeners.add(f);
  return () => changeListeners.delete(f);
}
function filesChanged(dirs: string[], reveal?: string[]) {
  for (const f of changeListeners) f(dirs, reveal);
}

/** Sent to the server at most per message (the socket takes 256 MB; base64 makes a third more). */
const BATCH = 24 * 1024 * 1024;
/** A drop larger than this is refused. */
const DROP_MAX = 500 * 1024 * 1024;

const sep = (p: string) => (p.includes('\\') && !p.includes('/') ? '\\' : '/');
const join = (dir: string, name: string) => `${dir.replace(/[\\/]+$/, '')}${sep(dir)}${name}`;
const baseName = (p: string) => p.replace(/[\\/]+$/, '').split(/[\\/]/).pop() || p;
const parentOf = (p: string) => p.replace(/[\\/]+$/, '').replace(/[\\/][^\\/]*$/, '') || p;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const mb = (n: number) => `${Math.max(1, Math.round(n / 1048576))} MB`;

type Zone = { kind: 'explorer'; dir: string; row: HTMLElement | null } | { kind: 'editor' } | { kind: 'terminal' } | { kind: 'chat' };

/** What a drag carries: an explorer row, files from another app, or something else (text: left alone). */
function carried(dt: DataTransfer | null): 'internal' | 'files' | null {
  if (!dt) return null;
  const types = Array.from(dt.types);
  if (types.includes(INTERNAL_DRAG)) return 'internal';
  if (types.includes('Files')) return 'files';
  return null;
}

function zoneAt(target: EventTarget | null, what: 'internal' | 'files'): Zone | null {
  const el = target instanceof Element ? target : null;
  if (!el) return { kind: 'chat' };
  if (el.closest('.web-panel')) {
    if (panelTab() !== 'files') return null;
    const row = el.closest<HTMLElement>('[data-drop-dir]');
    const dir = row?.dataset.dropDir;
    if (!dir) return null;
    return { kind: 'explorer', dir, row: row.classList.contains('wf-row') ? row : null };
  }
  if (el.closest('.we')) return { kind: 'editor' };
  if (el.closest('.wt')) return what === 'internal' ? { kind: 'terminal' } : null;
  // dialogs, menus, the update notice: nothing
  if (el.closest('.dialog-scrim, .web-update, .qo')) return null;
  return { kind: 'chat' };
}

interface Entry {
  rel: string;
  file?: File;
  dir?: boolean;
}

/** Files and folders of a drop, folders walked (read during the drop event: the browser forgets them after it). */
async function entriesOf(dt: DataTransfer): Promise<Entry[]> {
  const roots = Array.from(dt.items)
    .filter((i) => i.kind === 'file')
    .map((i) => (i as DataTransferItem & { webkitGetAsEntry?: () => FileSystemEntry | null }).webkitGetAsEntry?.() ?? null);
  const files = Array.from(dt.files);
  // no entries API: plain files
  if (!roots.some(Boolean)) return files.map((f) => ({ rel: f.name, file: f }));
  const out: Entry[] = [];
  const walk = async (e: FileSystemEntry, rel: string): Promise<void> => {
    if (e.isFile) {
      const file = await new Promise<File>((res, rej) => (e as FileSystemFileEntry).file(res, rej));
      out.push({ rel, file });
      return;
    }
    out.push({ rel, dir: true });
    const reader = (e as FileSystemDirectoryEntry).createReader();
    // readEntries gives at most 100 at a time
    for (;;) {
      const batch = await new Promise<FileSystemEntry[]>((res, rej) => reader.readEntries(res, rej));
      if (!batch.length) break;
      for (const c of batch) await walk(c, `${rel}/${c.name}`);
    }
  };
  for (const r of roots) if (r) await walk(r, r.name);
  return out;
}

export function WebDrops() {
  const [zone, setZone] = createSignal<Zone | null>(null);
  const [replace, setReplace] = createSignal<{ names: string[]; answer: (yes: boolean) => void } | null>(null);
  const [busy, setBusy] = createSignal('');
  let marked: HTMLElement | null = null;

  const mark = (z: Zone | null) => {
    const row = z?.kind === 'explorer' ? z.row : null;
    if (marked !== row) {
      marked?.classList.remove('drop-into');
      row?.classList.add('drop-into');
      marked = row;
    }
    const cur = zone();
    const same = cur?.kind === z?.kind && (cur?.kind !== 'explorer' || (z?.kind === 'explorer' && cur.dir === z.dir));
    if (!same) setZone(z);
  };
  const clear = () => mark(null);

  const over = (e: DragEvent) => {
    const what = carried(e.dataTransfer);
    if (!what) return;
    // ours: Monaco, xterm and the page itself never get a file drag
    e.preventDefault();
    e.stopPropagation();
    const z = zoneAt(e.target, what);
    if (e.dataTransfer) e.dataTransfer.dropEffect = !z ? 'none' : what === 'internal' && z.kind === 'explorer' ? 'move' : 'copy';
    mark(z);
  };
  const leave = (e: DragEvent) => {
    // left the window
    if (!e.relatedTarget || (e.clientX <= 0 && e.clientY <= 0)) clear();
  };
  const drop = (e: DragEvent) => {
    const what = carried(e.dataTransfer);
    if (!what) return;
    e.preventDefault();
    e.stopPropagation();
    const z = zoneAt(e.target, what);
    clear();
    if (!z || !e.dataTransfer) return;
    if (what === 'internal') {
      let item: { path: string; isDir: boolean };
      try {
        item = JSON.parse(e.dataTransfer.getData(INTERNAL_DRAG));
      } catch {
        return;
      }
      void dropInternal(z, item);
      return;
    }
    // read the entries now: the browser forgets the drop after this event
    const files = Array.from(e.dataTransfer.files);
    const entries = z.kind === 'explorer' ? entriesOf(e.dataTransfer) : null;
    void dropFiles(z, files, entries);
  };

  onMount(() => {
    window.addEventListener('dragenter', over, true);
    window.addEventListener('dragover', over, true);
    window.addEventListener('dragleave', leave, true);
    window.addEventListener('drop', drop, true);
    window.addEventListener('dragend', clear, true);
  });
  onCleanup(() => {
    window.removeEventListener('dragenter', over, true);
    window.removeEventListener('dragover', over, true);
    window.removeEventListener('dragleave', leave, true);
    window.removeEventListener('drop', drop, true);
    window.removeEventListener('dragend', clear, true);
  });

  async function dropInternal(z: Zone, item: { path: string; isDir: boolean }) {
    if (z.kind === 'chat') {
      addComposerAttachments([fileChip(item.path, item.isDir ? 'folder' : 'file')]);
      setFocusTick((n) => n + 1);
    } else if (z.kind === 'editor') {
      if (item.isDir) showToast('Drop a file to open it', 'info');
      else openFile(item.path);
    } else if (z.kind === 'terminal') {
      const m = await import('./terminal/sessions');
      const id = m.terms.active;
      if (id) {
        m.pasteInto(id, /^[\w@%+=:,./-]+$/.test(item.path) ? item.path : `'${item.path.replace(/'/g, `'\\''`)}'`);
        m.focusTerminal(id);
      }
    } else if (z.kind === 'explorer') {
      const from = item.path;
      const to = join(z.dir, baseName(from));
      if (to === from || parentOf(from) === z.dir) return;
      if (item.isDir && (z.dir === from || z.dir.startsWith(`${from}${sep(from)}`))) {
        showToast('A folder cannot go inside itself', 'warning');
        return;
      }
      try {
        await ide({ op: 'rename', path: from, newPath: to });
        filesMoved(from, to);
        filesChanged([parentOf(from), z.dir], [z.dir]);
        actionToast(`Moved ${baseName(from)} to ${baseName(z.dir)}`, 'info', 'Undo', () => {
          void ide({ op: 'rename', path: to, newPath: from }).then(
            () => {
              filesMoved(to, from);
              filesChanged([parentOf(from), z.dir]);
            },
            (err) => showToast(message(err), 'error'),
          );
        });
      } catch (err) {
        showToast(message(err), 'error');
      }
    }
  }

  async function dropFiles(z: Zone, files: File[], entries: Promise<Entry[]> | null) {
    if (z.kind === 'terminal') return;
    if (z.kind === 'editor') {
      if (!files.length) return;
      for (const f of files.slice(0, 12)) void openLocalFile(f);
      if (files.length > 12) showToast(`Opened the first 12 of ${files.length} files`, 'info');
      return;
    }
    if (z.kind === 'chat') {
      if (!files.length) return;
      const total = files.reduce((n, f) => n + f.size, 0);
      if (total > 100 * 1024 * 1024) {
        showToast(`That is ${mb(total)}: attach at most 100 MB at once`, 'error');
        return;
      }
      // a folder from another app shows up as a 0-byte file without a type: it cannot be read
      const images = files.filter((f) => f.type.startsWith('image/'));
      const others = files.filter((f) => !f.type.startsWith('image/'));
      if (images.length) imageFilesToChips(images);
      if (others.length) {
        setBusy(`Attaching ${others.length === 1 ? others[0].name : `${others.length} files`}…`);
        try {
          const uploads = await Promise.all(others.map(readUpload)).catch(() => {
            throw new Error('Folders cannot be attached from another app: drop them in Files first, then drag them here');
          });
          const atts = await ide<ChatAttachment[]>({ op: 'upload', files: uploads }, 300_000);
          if (atts.length) addComposerAttachments(atts);
        } catch (err) {
          showToast(message(err), 'warning');
        } finally {
          setBusy('');
        }
      }
      setFocusTick((n) => n + 1);
      return;
    }
    // the explorer: written into the folder
    let list: Entry[];
    try {
      list = (await entries) ?? [];
    } catch (err) {
      showToast(message(err), 'error');
      return;
    }
    if (!list.length) return;
    const total = list.reduce((n, x) => n + (x.file?.size ?? 0), 0);
    if (total > DROP_MAX) {
      showToast(`That is ${mb(total)}: drop at most ${mb(DROP_MAX)} at once`, 'error');
      return;
    }
    const dir = z.dir;
    const count = list.filter((x) => !x.dir).length;
    setBusy(`Copying ${count === 1 ? list.find((x) => !x.dir)!.rel : `${count} files`} into ${baseName(dir)}…`);
    try {
      // the names taken already: asked once for all
      const check = await ide<{ exists: string[] }>({ op: 'writeFiles', dir, files: list.map((x) => ({ rel: x.rel, dir: x.dir })), check: true });
      let overwrite = false;
      if (check.exists.length) {
        setBusy('');
        overwrite = await new Promise<boolean>((answer) => setReplace({ names: check.exists, answer }));
        setReplace(null);
        if (!overwrite) return;
        setBusy(`Copying into ${baseName(dir)}…`);
      }
      // folders first, then the files in batches
      const dirs = list.filter((x) => x.dir).map((x) => ({ rel: x.rel, dir: true }));
      if (dirs.length) await ide({ op: 'writeFiles', dir, files: dirs, overwrite });
      let batch: { rel: string; base64: string }[] = [];
      let size = 0;
      const flush = async () => {
        if (!batch.length) return;
        await ide({ op: 'writeFiles', dir, files: batch, overwrite }, 300_000);
        batch = [];
        size = 0;
      };
      for (const x of list) {
        if (x.dir || !x.file) continue;
        if (size + x.file.size > BATCH) await flush();
        const up = await readUpload(x.file);
        batch.push({ rel: x.rel, base64: up.base64 });
        size += x.file.size;
      }
      await flush();
      const tops = [...new Set(list.map((x) => x.rel.split('/')[0]))];
      const sub = list.filter((x) => x.dir).map((x) => join(dir, x.rel));
      filesChanged([dir, ...sub], [dir]);
      showToast(`Copied ${count === 1 ? tops[0] : `${count} files`} into ${baseName(dir)}`, 'success');
      // one file: open it, as VS Code does
      if (count === 1 && !list.some((x) => x.dir)) openFile(join(dir, list[0].rel), { preview: true });
    } catch (err) {
      showToast(message(err), 'error');
    } finally {
      setBusy('');
    }
  }

  const rect = () => {
    const z = zone();
    const l = layout();
    if (!z || z.kind === 'explorer' || z.kind === 'terminal') return null;
    const r = z.kind === 'editor' ? l.editor : l.chat;
    return r ? { r, label: z.kind === 'editor' ? 'Drop to open' : 'Drop to attach to the message' } : null;
  };

  return (
    <>
      <Show when={rect()}>
        {(x) => (
          <div class="web-drop-zone" style={{ left: `${x().r.x + 6}px`, top: `${x().r.y + 6}px`, width: `${x().r.w - 12}px`, height: `${x().r.h - 12}px` }}>
            <span>
              <Icon name={zone()?.kind === 'editor' ? 'open_in_full' : 'add'} size={18} />
              {x().label}
            </span>
          </div>
        )}
      </Show>
      <Show when={zone()?.kind === 'explorer' && layout().explorer}>
        {(r) => (
          <div class="web-drop-hint" style={{ left: `${r().x + 8}px`, width: `${r().w - 16}px`, top: `${r().y + r().h - 46}px` }}>
            {(() => {
              const z = zone();
              return z?.kind === 'explorer' ? `Into ${baseName(z.dir)}` : '';
            })()}
          </div>
        )}
      </Show>
      <Show when={busy()}>
        <div class="web-busy">
          <span class="web-busy-spin" />
          {busy()}
        </div>
      </Show>
      <Dialog
        open={!!replace()}
        onClose={() => replace()?.answer(false)}
        title={replace()?.names.length === 1 ? `Replace ${replace()!.names[0]}?` : `Replace ${replace()?.names.length ?? 0} files?`}
        actions={
          <>
            <button class="text-btn" onClick={() => replace()?.answer(false)}>
              Cancel
            </button>
            <button class="text-btn strong danger" onClick={() => replace()?.answer(true)}>
              Replace
            </button>
          </>
        }
      >
        <p class="wd-text">
          {replace()?.names.length === 1 ? 'A file with this name is already in that folder.' : `These are already in that folder: ${replace()?.names.slice(0, 8).join(', ')}${(replace()?.names.length ?? 0) > 8 ? '…' : ''}`}{' '}
          Replacing writes over them.
        </p>
      </Dialog>
    </>
  );
}
