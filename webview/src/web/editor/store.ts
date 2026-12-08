// The browser version's editor tabs: what is open, which tab is in front, unsaved changes, and the safe save the
// AntiGem app's IDE has (IdeScreen.kt):
// - a save sends the hash of the text the tab was opened with; a file changed on disk since then is not overwritten
//   (the bridge answers "conflict"): the tab offers Compare / Overwrite / Use the disk version;
// - files changed on disk while open (an agent, another program) come in by themselves when the tab has no unsaved
//   changes; with unsaved changes the tab says so and asks;
// - closing a tab with unsaved changes asks first; unsaved text survives a page reload (kept in this browser).
// The text itself lives in Monaco's models (monaco.ts, loaded with the first file); this store keeps the rest.
import { batch, createSignal } from 'solid-js';
import { createStore, produce } from 'solid-js/store';
import type * as Monaco from 'monaco-esm/editor/editor.api.js';
import { ide, setEditorHidden, setEditorTabCount } from '../state';
import { showToast } from '../../state/store';
import { previewTabs } from './prefs';
import type { IdeFile, IdeSaveResult, IdeStat } from '@shared/web';

type MonacoModule = typeof import('./monaco');
let mod: MonacoModule | null = null;
let loading: Promise<MonacoModule> | null = null;
/** Monaco, loaded once (the first open file). */
export function loadMonaco(): Promise<MonacoModule> {
  loading ??= import('./monaco').then((m) => (mod = m));
  return loading;
}
export const monacoLoaded = () => mod;

export interface DiffRef {
  project: string;
  file: string;
  staged: boolean;
  untracked?: boolean;
  /** A commit's change to the file (its parent ↔ it; [project] is the repository's top folder). */
  commit?: string;
}

export type TabKind = 'file' | 'diff' | 'text' | 'compare' | 'chat';

export interface Tab {
  key: string;
  kind: TabKind;
  title: string;
  /** file / compare: the file; diff: the changed file (absolute). */
  path: string;
  /** Opened by a single click: the next single click replaces it (italic title); editing or a double click keeps it. */
  preview: boolean;
  state: 'idle' | 'loading' | 'ready' | 'image' | 'binary' | 'error';
  error?: string;
  dirty: boolean;
  readOnly: boolean;
  /** Only the start of a large file was read (read-only). */
  truncated?: boolean;
  size?: number;
  mime?: string;
  saving: boolean;
  saveError?: string;
  /** What happened on disk while the tab was open (conflict: a save found the file changed). */
  disk?: { kind: 'changed' | 'deleted' | 'conflict'; content?: string; hash?: string };
  /** A short note under the tabs ("Updated from disk"). */
  notice?: string;
  diff?: DiffRef;
  /** The diff shown as git's text (the two versions could not be read). */
  diffFallback?: boolean;
  /** Lines to show and select (a link from the chat); [reveal] changes for each request. */
  line?: number;
  endLine?: number;
  reveal?: number;
  /** text tabs: the language the host named. */
  language?: string | null;
  /** A Markdown file shown rendered (the tab bar's Preview button); its text stays editable underneath. */
  mdPreview?: boolean;
  /** chat tabs: the chat it shows now (null: a new chat), its agent, and whether a reply is running there. */
  chatId?: string | null;
  chatAgent?: string;
  busy?: boolean;
  /** The chat's project folder (the Files folder switcher offers it). */
  chatFolder?: string | null;
}

interface FileState {
  baseHash?: string;
  mtime: number;
  size: number;
  /** Monaco's version of the text as last saved / read (dirty = the model's version differs). */
  savedVersion: number;
  deleted?: boolean;
}

const [s, set] = createStore<{ tabs: Tab[]; active: string | null }>({ tabs: [], active: null });
export const editor = s;
/** Counts saves (the explorer looks at git again after one). */
export const [savedTick, setSavedTick] = createSignal(0);

/** Monaco's text of each file / text tab (by key), and the two sides of diff and compare tabs. */
const models = new Map<string, Monaco.editor.ITextModel>();
const diffModels = new Map<string, { original: Monaco.editor.ITextModel; modified: Monaco.editor.ITextModel }>();
const files = new Map<string, FileState>();
const images = new Map<string, string>();
/** Tab keys in the order they were last in front (closing one shows the one before). */
let mru: string[] = [];
let applying = false;
let seq = 0;
const savingPaths = new Set<string>();
/** Unsaved text read back from this browser (restored tabs). */
let restoredDirty: Record<string, { content: string; baseHash?: string }> = {};

export const fileKey = (path: string) => `file:${path}`;
export const diffKey = (d: DiffRef) => `diff:${d.commit ? `c${d.commit}` : d.untracked ? 'n' : d.staged ? 's' : 'u'}:${joinPath(d.project, d.file)}`;
const baseName = (p: string) => p.split(/[\\/]/).pop() || p;

export function joinPath(dir: string, file: string) {
  if (/^([a-zA-Z]:)?[\\/]/.test(file)) return file;
  return `${dir.replace(/[\\/]+$/, '')}/${file}`;
}

export const tabOf = (key: string | null | undefined) => (key ? s.tabs.find((t) => t.key === key) : undefined);
export const activeTab = () => tabOf(s.active);
export const modelOf = (key: string) => models.get(key);
export const diffModelsOf = (key: string) => diffModels.get(key);
export const imageOf = (key: string) => images.get(key);
/** The file shown in front (the explorer marks it). */
export const activeFilePath = () => {
  const t = activeTab();
  return t && (t.kind === 'file' || t.kind === 'compare') ? t.path : null;
};

const patch = (key: string, p: Partial<Tab>) => {
  const i = s.tabs.findIndex((t) => t.key === key);
  if (i >= 0) set('tabs', i, p);
};

const count = () => setEditorTabCount(s.tabs.length);

function activate(key: string) {
  batch(() => {
    set('active', key);
    setEditorHidden(false);
  });
  mru = [key, ...mru.filter((k) => k !== key)];
  persistSoon();
  const t = tabOf(key);
  if (t?.state === 'idle') void load(key);
  else if (t?.kind === 'diff' && t.state === 'ready' && staleDiffs.delete(key)) void loadDiff(key, true);
}
export { activate as activateTab };

/** Adds a tab after the one in front, or in place of the preview tab when [preview]. */
function insert(tab: Tab) {
  set(
    produce((st) => {
      const pi = tab.preview ? st.tabs.findIndex((t) => t.preview && !t.dirty) : -1;
      if (pi >= 0) {
        const old = st.tabs[pi].key;
        disposeTab(old);
        mru = mru.filter((k) => k !== old);
        st.tabs[pi] = tab;
        return;
      }
      const ai = st.tabs.findIndex((t) => t.key === st.active);
      st.tabs.splice(ai >= 0 ? ai + 1 : st.tabs.length, 0, tab);
    }),
  );
  count();
}

const blank = (key: string, kind: TabKind, title: string, path: string, preview: boolean): Tab => ({
  key,
  kind,
  title,
  path,
  preview,
  state: 'idle',
  dirty: false,
  readOnly: kind !== 'file',
  saving: false,
});

// ------------------------------------------------------------------------------------------------ opening

/** Opens a file of the server's computer (or shows its tab), optionally at [line]..[endLine]. */
export function openFile(path: string, o: { line?: number; endLine?: number; preview?: boolean } = {}) {
  // preview tabs turned off (the editor's ⋯ menu): every file keeps its tab
  if (!previewTabs()) o = { ...o, preview: false };
  const key = fileKey(path);
  const existing = tabOf(key);
  if (existing) {
    if (!o.preview && existing.preview) patch(key, { preview: false });
  } else insert(blank(key, 'file', baseName(path), path, !!o.preview));
  if (o.line) patch(key, { line: o.line, endLine: o.endLine, reveal: ++seq });
  activate(key);
}

/** A file's changes in git, both versions side by side (or inline). */
export function openDiff(d: DiffRef, o: { preview?: boolean } = {}) {
  if (!previewTabs()) o = { ...o, preview: false };
  const key = diffKey(d);
  const existing = tabOf(key);
  if (existing) {
    if (!o.preview && existing.preview) patch(key, { preview: false });
    // opened again: the changes may be newer
    if (existing.state === 'ready') staleDiffs.add(key);
  } else {
    const t = blank(key, 'diff', baseName(d.file), joinPath(d.project, d.file), !!o.preview);
    t.diff = d;
    if (d.commit) t.title = `${baseName(d.file)} (${d.commit.slice(0, 7)})`;
    insert(t);
  }
  activate(key);
}

/** Text the host sends (VS Code would open it in an untitled editor). */
export function openText(title: string, content: string, language?: string | null) {
  const key = `text:${++seq}`;
  const t = blank(key, 'text', title, '', false);
  t.language = language;
  insert(t);
  pendingText.set(key, content);
  activate(key);
}
const pendingText = new Map<string, string>();

/** The file next to its version on disk (after a conflict): the right side is the tab's own text, still editable. */
export function openCompare(path: string) {
  const fk = fileKey(path);
  const ft = tabOf(fk);
  if (!ft?.disk?.content && ft?.disk?.kind !== 'deleted') return;
  const key = `compare:${path}`;
  if (!tabOf(key)) {
    const t = blank(key, 'compare', `${baseName(path)} ↔ disk`, path, false);
    t.readOnly = false;
    insert(t);
  }
  activate(key);
}

/** Text dropped on the editor from another app, shown at most (larger: not opened). */
const LOCAL_TEXT_MAX = 5 * 1024 * 1024;

/**
 * A file from another app dropped on the editor: a picture, or text in a read-only tab (nothing is written anywhere;
 * dropping it on Files copies it into the project).
 */
export async function openLocalFile(f: File) {
  const isImage = f.type.startsWith('image/') || /\.(png|jpe?g|gif|webp|bmp|svg|ico|avif)$/i.test(f.name);
  if (isImage) {
    const key = `local:${++seq}`;
    const t = blank(key, 'text', f.name, '', false);
    Object.assign(t, { state: 'image', size: f.size, mime: f.type || 'image' });
    images.set(key, URL.createObjectURL(f));
    insert(t);
    activate(key);
    return;
  }
  if (f.size > LOCAL_TEXT_MAX) {
    showToast(`${f.name} is too large to show here (${(f.size / 1048576).toFixed(1)} MB)`, 'warning');
    return;
  }
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(await f.arrayBuffer());
  } catch {
    showToast(`${f.name} cannot be read (a folder?)`, 'warning');
    return;
  }
  if (bytes.subarray(0, 8000).includes(0)) {
    showToast(`${f.name} is not text: it cannot be shown here`, 'warning');
    return;
  }
  openText(f.name, new TextDecoder().decode(bytes));
}

/** A diff tab's file, opened in the diff tab's place (the diff closes). */
export function replaceWithFile(key: string) {
  const t = tabOf(key);
  if (!t?.path) return;
  const fk = fileKey(t.path);
  if (tabOf(fk)) {
    activate(fk);
    void closeTabs([key], true);
    return;
  }
  disposeTab(key);
  const tab = blank(fk, 'file', baseName(t.path), t.path, false);
  set(
    produce((st) => {
      const i = st.tabs.findIndex((x) => x.key === key);
      if (i >= 0) st.tabs[i] = tab;
    }),
  );
  mru = mru.map((k) => (k === key ? fk : k));
  set('active', null);
  activate(fk);
}

/** Markdown tabs: rendered, or the text. */
export function toggleMdPreview(key: string) {
  const t = tabOf(key);
  if (t) patch(key, { mdPreview: !t.mdPreview });
  persistSoon();
}

// ------------------------------------------------------------------------------------------------ chat tabs

let chatSeq = 0;
/**
 * A chat in an editor tab, beside the files (the chat's own page in a frame: it runs by itself, live): the same chat
 * as another view of it, or a new chat ([id] null). Every call makes a new tab, so one chat can be open twice.
 */
export function openChatTab(id: string | null, agent: string, title?: string) {
  const key = `chat:${Date.now().toString(36)}${++chatSeq}`;
  const t = blank(key, 'chat', title || (id ? 'Chat' : 'New Chat'), '', false);
  Object.assign(t, { chatId: id, chatAgent: agent, readOnly: true });
  insert(t);
  activate(key);
}

/** What a chat tab's page reports: its chat, title and whether it is replying. */
export function chatTabState(key: string, p: { chatId: string | null; agent: string; title: string; busy: boolean; folder: string | null }) {
  const t = tabOf(key);
  if (!t || t.kind !== 'chat') return;
  if (t.chatId === p.chatId && t.title === p.title && t.busy === p.busy && t.chatAgent === p.agent && t.chatFolder === p.folder) return;
  patch(key, { chatId: p.chatId, chatAgent: p.agent, title: p.title || 'New Chat', busy: p.busy, chatFolder: p.folder });
  persistSoon();
}

/** Keeps a preview tab open (double click, or an edit). */
export function pinTab(key: string) {
  patch(key, { preview: false });
}

// ------------------------------------------------------------------------------------------------ loading

async function readFile(path: string): Promise<IdeFile> {
  return ide<IdeFile>({ op: 'read', path });
}

async function load(key: string) {
  const t = tabOf(key);
  if (!t || t.state === 'loading') return;
  if (t.kind === 'chat') {
    patch(key, { state: 'ready' });
    return;
  }
  patch(key, { state: 'loading', error: undefined });
  try {
    if (t.kind === 'file') await loadFile(key, t.path);
    else if (t.kind === 'diff') await loadDiff(key, false);
    else if (t.kind === 'text') {
      const m = await loadMonaco();
      const text = pendingText.get(key) ?? '';
      pendingText.delete(key);
      const model = m.monaco.editor.createModel(text, m.languageId(t.language, t.title), m.monaco.Uri.from({ scheme: 'antigem-text', path: `/${key}/${t.title}` }));
      models.set(key, model);
      patch(key, { state: 'ready' });
    } else if (t.kind === 'compare') {
      const m = await loadMonaco();
      const ft = tabOf(fileKey(t.path));
      const file = models.get(fileKey(t.path));
      if (!ft || !file) throw new Error('The file is no longer open');
      const original = m.monaco.editor.createModel(ft.disk?.content ?? '', file.getLanguageId(), m.monaco.Uri.from({ scheme: 'antigem-disk', path: `/${++seq}${t.path}` }));
      diffModels.set(key, { original, modified: file });
      patch(key, { state: 'ready', dirty: ft.dirty });
    }
  } catch (e) {
    patch(key, { state: 'error', error: e instanceof Error ? e.message : String(e) });
  }
}

async function loadFile(key: string, path: string) {
  const [f, m] = await Promise.all([readFile(path), loadMonaco()]);
  if (!tabOf(key)) return;
  if (f.category === 'image' && f.base64) {
    images.set(key, `data:${f.mime || 'image/png'};base64,${f.base64}`);
    files.set(path, { mtime: f.mtime ?? 0, size: f.size, savedVersion: 0 });
    patch(key, { state: 'image', size: f.size, mime: f.mime, readOnly: true });
    return;
  }
  if (f.category !== 'text' || f.text === undefined) {
    patch(key, { state: 'binary', size: f.size, mime: f.mime, readOnly: true });
    return;
  }
  const uri = m.monaco.Uri.file(path);
  m.monaco.editor.getModel(uri)?.dispose();
  const model = m.monaco.editor.createModel(f.text, m.languageFor(path), uri);
  models.set(key, model);
  const st: FileState = { baseHash: f.hash, mtime: f.mtime ?? 0, size: f.size, savedVersion: model.getAlternativeVersionId() };
  files.set(path, st);
  // unsaved text from before the page reloaded
  const kept = restoredDirty[path];
  delete restoredDirty[path];
  let disk: Tab['disk'];
  if (kept && kept.content !== f.text) {
    applyText(model, kept.content);
    if (kept.baseHash && f.hash && kept.baseHash !== f.hash) {
      // the file changed on disk meanwhile: the unsaved text stays, the tab asks
      disk = { kind: 'changed', content: f.text, hash: f.hash };
      st.baseHash = kept.baseHash;
    }
  }
  model.onDidChangeContent(() => {
    const ver = model.getAlternativeVersionId();
    const dirty = ver !== (files.get(path)?.savedVersion ?? -1);
    const t = tabOf(key);
    if (!t) return;
    if (t.dirty !== dirty || (!applying && t.preview)) patch(key, applying ? { dirty } : { dirty, preview: false });
    const ck = `compare:${path}`;
    if (tabOf(ck)) patch(ck, { dirty });
    persistSoon();
  });
  patch(key, {
    state: 'ready',
    size: f.size,
    truncated: !!f.truncated,
    readOnly: !!f.truncated || !f.hash,
    dirty: model.getAlternativeVersionId() !== st.savedVersion,
    disk,
  });
}

/** Replaces a model's text as one edit (Undo brings the old text back). */
function applyText(model: Monaco.editor.ITextModel, text: string) {
  applying = true;
  try {
    model.pushEditOperations([], [{ range: model.getFullModelRange(), text }], () => null);
    model.pushStackElement();
  } finally {
    applying = false;
  }
}

const staleDiffs = new Set<string>();

async function gitText(d: DiffRef, ref: string): Promise<string | null> {
  const r = await ide<{ text: string | null }>({ op: 'gitShow', project: d.project, file: d.file, ref });
  return r.text;
}

/** A diff tab's two versions: staged = last commit ↔ staged; changes = staged ↔ the file; new file = nothing ↔ the file. */
async function loadDiff(key: string, again: boolean) {
  const t = tabOf(key);
  if (!t?.diff) return;
  const d = t.diff;
  const m = await loadMonaco();
  let original: string | null = null;
  let modified: string | null = null;
  try {
    const working = async () => {
      try {
        const f = await readFile(t.path);
        if (f.category !== 'text' || f.text === undefined || f.truncated) throw new Error('binary');
        return f.text;
      } catch (e) {
        // deleted: nothing on the right
        if (e instanceof Error && e.message === 'binary') throw e;
        return '';
      }
    };
    if (d.commit) {
      // a commit never changes: its parent's text and its own (nothing on a side: added / deleted there)
      original = (await gitText(d, `${d.commit}^`)) ?? '';
      modified = (await gitText(d, d.commit)) ?? '';
    } else if (d.untracked) {
      original = '';
      modified = await working();
    } else if (d.staged) {
      original = (await gitText(d, 'HEAD')) ?? '';
      modified = (await gitText(d, 'INDEX')) ?? '';
    } else {
      original = (await gitText(d, 'INDEX')) ?? (await gitText(d, 'HEAD')) ?? '';
      modified = await working();
    }
  } catch {
    if (!tabOf(key)) return;
    patch(key, { state: 'ready', diffFallback: true });
    return;
  }
  if (!tabOf(key)) return;
  const have = diffModels.get(key);
  if (have && again) {
    if (have.original.getValue() !== original) have.original.setValue(original);
    if (have.modified.getValue() !== modified) have.modified.setValue(modified);
  } else {
    const lang = m.languageFor(t.path);
    const n = ++seq;
    diffModels.set(key, {
      original: m.monaco.editor.createModel(original, lang, m.monaco.Uri.from({ scheme: 'antigem-diff', path: `/${n}/a${t.path}` })),
      modified: m.monaco.editor.createModel(modified, lang, m.monaco.Uri.from({ scheme: 'antigem-diff', path: `/${n}/b${t.path}` })),
    });
  }
  patch(key, { state: 'ready', diffFallback: false });
}

/** Reads a tab again from disk (Reload; a diff: git again). Unsaved changes are dropped (Undo brings them back). */
export async function reloadTab(key: string) {
  const t = tabOf(key);
  if (!t) return;
  if (t.kind === 'diff') {
    if (t.state === 'ready' && !t.diffFallback) await loadDiff(key, true);
    else {
      patch(key, { state: 'idle' });
      await load(key);
    }
    return;
  }
  if (t.kind !== 'file') return;
  const model = models.get(key);
  if (!model) {
    patch(key, { state: 'idle' });
    return load(key);
  }
  try {
    const f = await readFile(t.path);
    if (f.text === undefined) throw new Error('This file can no longer be shown as text');
    takeDisk(key, t.path, model, f.text, f.hash, f.mtime ?? 0, f.size);
    patch(key, { disk: undefined, saveError: undefined });
  } catch (e) {
    patch(key, { saveError: e instanceof Error ? e.message : String(e) });
  }
}

/** The text on disk becomes the tab's text and its new base. */
function takeDisk(key: string, path: string, model: Monaco.editor.ITextModel, text: string, hash: string | undefined, mtime: number, size: number) {
  if (model.getValue() !== text) applyText(model, text);
  const st = files.get(path);
  if (st) {
    st.baseHash = hash;
    st.mtime = mtime;
    st.size = size;
    st.deleted = false;
    st.savedVersion = model.getAlternativeVersionId();
  }
  patch(key, { dirty: false });
  if (tabOf(`compare:${path}`)) patch(`compare:${path}`, { dirty: false });
  persistSoon();
}

// ------------------------------------------------------------------------------------------------ saving

const encoder = new TextEncoder();
const fileTabFor = (key: string) => {
  const t = tabOf(key);
  if (!t) return null;
  return t.kind === 'compare' ? tabOf(fileKey(t.path)) : t.kind === 'file' ? t : null;
};

/**
 * Saves a file tab (or the file of a compare tab). Without [force] the bridge writes only when the file on disk is
 * still the one this tab started from; otherwise the tab gets a conflict to resolve. True when written.
 */
export async function saveTab(key: string, o: { force?: boolean } = {}): Promise<boolean> {
  const t = fileTabFor(key);
  if (!t || t.readOnly || t.state !== 'ready') return false;
  const model = models.get(t.key);
  const st = files.get(t.path);
  if (!model || !st) return false;
  if (t.saving) return false;
  const content = model.getValue();
  const version = model.getAlternativeVersionId();
  patch(t.key, { saving: true, saveError: undefined });
  savingPaths.add(t.path);
  try {
    const r = await ide<IdeSaveResult>({ op: 'save', path: t.path, content, expectedHash: st.deleted ? undefined : st.baseHash, force: o.force });
    if (!r.ok) {
      patch(t.key, { disk: { kind: 'conflict', content: r.diskContent, hash: r.diskHash } });
      return false;
    }
    st.baseHash = r.hash;
    st.mtime = r.mtime;
    st.size = encoder.encode(content).length;
    st.deleted = false;
    st.savedVersion = version;
    const dirty = model.getAlternativeVersionId() !== version;
    patch(t.key, { dirty, disk: undefined, preview: false });
    const ck = `compare:${t.path}`;
    if (tabOf(ck)) patch(ck, { dirty });
    persistSoon();
    setSavedTick((n) => n + 1);
    return true;
  } catch (e) {
    patch(t.key, { saveError: e instanceof Error ? e.message : String(e) });
    return false;
  } finally {
    savingPaths.delete(t.path);
    patch(t.key, { saving: false });
  }
}

/** Conflict / change on disk: the disk's text replaces the tab's (Undo brings the tab's back). */
export function useDiskVersion(key: string) {
  const t = fileTabFor(key);
  const model = t && models.get(t.key);
  if (!t || !model) return;
  if (t.disk?.kind === 'deleted' || t.disk?.content === undefined) {
    void reloadTab(t.key);
    return;
  }
  const st = files.get(t.path);
  takeDisk(t.key, t.path, model, t.disk.content, t.disk.hash, st?.mtime ?? 0, st?.size ?? 0);
  patch(t.key, { disk: undefined });
  closeCompare(t.path);
}

/** Change on disk with unsaved changes here: keep this text (the next save replaces the disk's). */
export function keepMine(key: string) {
  const t = fileTabFor(key);
  if (!t) return;
  const st = files.get(t.path);
  if (st && t.disk?.hash) st.baseHash = t.disk.hash;
  patch(t.key, { disk: undefined });
}

/** Writes the tab's text over the file on disk. */
export async function overwrite(key: string) {
  const t = fileTabFor(key);
  if (!t) return;
  if (await saveTab(t.key, { force: true })) closeCompare(t.path);
}

function closeCompare(path: string) {
  const ck = `compare:${path}`;
  if (tabOf(ck)) void closeTabs([ck], true);
}

// ------------------------------------------------------------------------------------------------ closing

/** Asking whether to save before closing: the editor shows the question (EditorArea). */
export const [closeAsk, setCloseAsk] = createSignal<{ keys: string[]; answer: (a: 'save' | 'discard' | 'cancel') => void } | null>(null);

/** Closes tabs; unsaved ones ask first (unless [force]). False when the person cancelled. */
export async function closeTabs(keys: string[], force = false): Promise<boolean> {
  let list = keys.filter((k) => tabOf(k));
  if (!list.length) return true;
  // a compare tab shares its file's text: closing it never loses anything
  const unsaved = force ? [] : list.filter((k) => tabOf(k)!.dirty && tabOf(k)!.kind === 'file');
  if (unsaved.length) {
    const a = await new Promise<'save' | 'discard' | 'cancel'>((answer) => setCloseAsk({ keys: unsaved, answer }));
    setCloseAsk(null);
    if (a === 'cancel') return false;
    if (a === 'save') {
      const failed: string[] = [];
      for (const k of unsaved) if (!(await saveTab(k))) failed.push(k);
      if (failed.length) {
        // not written (conflict, error): those stay open, in front
        list = list.filter((k) => !failed.includes(k));
        activate(failed[0]);
      }
    }
  }
  const closing = new Set(list);
  // a file closing takes its compare tab with it
  for (const k of list) {
    const t = tabOf(k);
    if (t?.kind === 'file' && tabOf(`compare:${t.path}`)) closing.add(`compare:${t.path}`);
  }
  batch(() => {
    for (const k of closing) disposeTab(k);
    set('tabs', (tabs) => tabs.filter((t) => !closing.has(t.key)));
    mru = mru.filter((k) => !closing.has(k));
    if (s.active && closing.has(s.active)) {
      const next = mru.find((k) => tabOf(k)) ?? s.tabs[s.tabs.length - 1]?.key ?? null;
      set('active', null);
      if (next) activate(next);
    }
  });
  count();
  persistSoon();
  return true;
}
export const closeTab = (key: string) => closeTabs([key]);

const under = (p: string, dir: string) => p === dir || p.startsWith(`${dir.replace(/[\\/]+$/, '')}/`);

/**
 * The explorer renamed / moved [from] (a file or a folder) to [to]: its tabs without unsaved changes follow, in the
 * same place, read again from the new path; tabs with unsaved changes stay, and the disk check says their file is gone
 * (saving writes it back at the old path).
 */
export function filesMoved(from: string, to: string) {
  const moving = s.tabs.filter((t) => t.kind === 'file' && !t.dirty && under(t.path, from) && !tabOf(fileKey(to + t.path.slice(from.length))));
  let front: string | null = null;
  batch(() => {
    for (const t of moving) {
      const np = to + t.path.slice(from.length);
      const nk = fileKey(np);
      disposeTab(t.key);
      const tab = blank(nk, 'file', baseName(np), np, t.preview);
      set(
        produce((st) => {
          const i = st.tabs.findIndex((x) => x.key === t.key);
          if (i >= 0) st.tabs[i] = tab;
        }),
      );
      mru = mru.map((k) => (k === t.key ? nk : k));
      if (s.active === t.key) front = nk;
    }
  });
  if (front) {
    set('active', null);
    activate(front);
  }
  if (moving.length) persistSoon();
  void checkDisk();
}

/** The explorer deleted [path] (a file or a folder): its tabs close, except ones with unsaved changes (the disk check says the file is gone). */
export function filesDeleted(path: string) {
  const keys = s.tabs.filter((t) => t.kind === 'file' && !t.dirty && under(t.path, path)).map((t) => t.key);
  if (keys.length) void closeTabs(keys, true);
  void checkDisk();
}

/** Called before a tab's models go (the editor lets go of them first). */
const disposeHooks = new Set<(key: string) => void>();
export function onTabDispose(f: (key: string) => void) {
  disposeHooks.add(f);
  return () => disposeHooks.delete(f);
}

function disposeTab(key: string) {
  for (const f of disposeHooks) f(key);
  const t = tabOf(key);
  if (t?.kind === 'compare') {
    diffModels.get(key)?.original.dispose();
  } else {
    diffModels.get(key)?.original.dispose();
    diffModels.get(key)?.modified.dispose();
    models.get(key)?.dispose();
  }
  diffModels.delete(key);
  models.delete(key);
  const img = images.get(key);
  if (img?.startsWith('blob:')) URL.revokeObjectURL(img);
  images.delete(key);
  viewStates.delete(key);
  if (t?.kind === 'file') files.delete(t.path);
}

/** Each tab's cursor and scroll (kept while another tab is in front). */
export const viewStates = new Map<string, unknown>();

// ------------------------------------------------------------------------------------------------ changes on disk

let checking = false;
/**
 * Looks whether open files changed on disk (polled while the page is in front, and after each reply): a tab without
 * unsaved changes takes the new text; one with unsaved changes says so.
 */
export async function checkDisk() {
  if (checking) return;
  const open = s.tabs.filter((t) => (t.kind === 'file' && (t.state === 'ready' || t.state === 'image')) || (t.kind === 'diff' && t.state === 'ready' && !t.diff?.commit));
  if (!open.length) return;
  checking = true;
  try {
    const paths = [...new Set(open.map((t) => t.path))];
    const stats = await ide<IdeStat[]>({ op: 'stat', paths });
    for (const stt of stats) {
      // diff tabs of a changed file: read again when in front, else when shown next
      const diffs = s.tabs.filter((t) => t.kind === 'diff' && t.path === stt.path && !t.diff?.commit);
      const st = files.get(stt.path);
      const t = tabOf(fileKey(stt.path));
      if (!st || !t) {
        if (diffs.length) markDiffs(diffs.map((d) => d.key), stt);
        continue;
      }
      if (savingPaths.has(stt.path)) continue;
      if (!stt.exists) {
        if (!st.deleted) {
          st.deleted = true;
          patch(t.key, { disk: { kind: 'deleted' } });
          markDiffs(diffs.map((d) => d.key), stt);
        }
        continue;
      }
      if (stt.mtime === st.mtime && stt.size === st.size && !st.deleted) continue;
      markDiffs(diffs.map((d) => d.key), stt);
      st.mtime = stt.mtime;
      st.size = stt.size;
      const f = await readFile(stt.path).catch(() => null);
      if (!f) continue;
      if (t.state === 'image') {
        if (f.base64) images.set(t.key, `data:${f.mime || 'image/png'};base64,${f.base64}`);
        patch(t.key, { reveal: ++seq });
        continue;
      }
      const wasDeleted = st.deleted;
      st.deleted = false;
      if (f.hash && f.hash === st.baseHash) {
        if (wasDeleted) patch(t.key, { disk: undefined });
        continue;
      }
      const model = models.get(t.key);
      if (!model || f.text === undefined) continue;
      const cur = tabOf(t.key)!;
      if (!cur.dirty) {
        takeDisk(t.key, t.path, model, f.text, f.hash, f.mtime ?? stt.mtime, f.size);
        notice(t.key, 'Updated: the file changed on disk');
        patch(t.key, { disk: undefined });
      } else {
        patch(t.key, { disk: { kind: 'changed', content: f.text, hash: f.hash } });
      }
    }
  } catch {
    /* offline: next time */
  } finally {
    checking = false;
  }
}

const diffStamps = new Map<string, string>();
function markDiffs(keys: string[], stt: IdeStat) {
  const stamp = `${stt.exists}:${stt.mtime}:${stt.size}`;
  for (const k of keys) {
    const prev = diffStamps.get(k);
    diffStamps.set(k, stamp);
    if (prev === undefined || prev === stamp) continue;
    if (s.active === k) void loadDiff(k, true);
    else staleDiffs.add(k);
  }
}

/** git changed (a commit, stage, a reply finished): diff tabs read again (the one in front now). */
export function refreshDiffs() {
  for (const t of s.tabs) {
    if (t.kind !== 'diff' || t.state !== 'ready' || t.diff?.commit) continue;
    if (s.active === t.key) void loadDiff(t.key, true);
    else staleDiffs.add(t.key);
  }
}

const noticeTimers = new Map<string, number>();
function notice(key: string, text: string) {
  patch(key, { notice: text });
  clearTimeout(noticeTimers.get(key));
  noticeTimers.set(
    key,
    window.setTimeout(() => patch(key, { notice: undefined }), 3500),
  );
}

// ------------------------------------------------------------------------------------------------ kept in the browser

const KEY = 'antigem-web-editor';
/** Unsaved text kept at most (browsers give a page about 5 MB). */
const KEEP_MAX = 3 * 1024 * 1024;
let persistTimer: number | undefined;
/** Some unsaved text could not be kept: leaving the page asks first. */
let unkept = false;

interface SavedTab {
  key: string;
  kind: 'file' | 'diff' | 'chat';
  path: string;
  title: string;
  preview: boolean;
  diff?: DiffRef;
  md?: boolean;
  chatId?: string | null;
  agent?: string;
  folder?: string | null;
}

function persistSoon() {
  clearTimeout(persistTimer);
  persistTimer = window.setTimeout(persist, 400);
}

function persist() {
  const tabs: SavedTab[] = s.tabs
    .filter((t) => t.kind === 'file' || t.kind === 'diff' || t.kind === 'chat')
    .map((t) => ({
      key: t.key,
      kind: t.kind as 'file' | 'diff' | 'chat',
      path: t.path,
      title: t.title,
      preview: t.preview,
      diff: t.diff ? { ...t.diff } : undefined,
      md: t.mdPreview || undefined,
      chatId: t.kind === 'chat' ? (t.chatId ?? null) : undefined,
      agent: t.kind === 'chat' ? t.chatAgent : undefined,
      folder: t.kind === 'chat' ? (t.chatFolder ?? null) : undefined,
    }));
  const dirty: Record<string, { content: string; baseHash?: string }> = {};
  let used = 0;
  unkept = false;
  for (const t of s.tabs) {
    if (t.kind !== 'file' || !t.dirty) continue;
    const text = models.get(t.key)?.getValue();
    if (text === undefined) continue;
    if (used + text.length * 2 > KEEP_MAX) {
      unkept = true;
      continue;
    }
    used += text.length * 2;
    dirty[t.path] = { content: text, baseHash: files.get(t.path)?.baseHash };
  }
  // restored tabs not shown yet keep their unsaved text too
  for (const [p, v] of Object.entries(restoredDirty)) if (!dirty[p] && tabOf(fileKey(p))) dirty[p] = v;
  try {
    localStorage.setItem(KEY, JSON.stringify({ tabs, active: s.active, dirty }));
  } catch {
    unkept = s.tabs.some((t) => t.dirty);
  }
}

export const hasUnkeptChanges = () => unkept || s.tabs.some((t) => t.saving);

/** The tabs open before the page reloaded (each reads its file when it comes to the front). */
export function restoreTabs() {
  let data: { tabs?: SavedTab[]; active?: string | null; dirty?: Record<string, { content: string; baseHash?: string }> } = {};
  try {
    data = JSON.parse(localStorage.getItem(KEY) ?? '{}');
  } catch {
    return;
  }
  const tabs = (data.tabs ?? []).filter((t) => t && typeof t.key === 'string' && (t.kind === 'file' || t.kind === 'diff' || t.kind === 'chat') && typeof t.path === 'string');
  if (!tabs.length) return;
  restoredDirty = data.dirty ?? {};
  set(
    'tabs',
    tabs.map((t) => {
      const tab = blank(t.key, t.kind, t.title || baseName(t.path), t.path, !!t.preview);
      if (t.diff) tab.diff = t.diff;
      if (t.md) tab.mdPreview = true;
      if (t.kind === 'chat') Object.assign(tab, { chatId: t.chatId ?? null, chatAgent: t.agent ?? 'CLAUDE', chatFolder: t.folder ?? null, readOnly: true });
      if (t.kind === 'file' && restoredDirty[t.path]) tab.dirty = true;
      return tab;
    }),
  );
  count();
  const active = tabOf(data.active ?? '') ? data.active! : tabs[tabs.length - 1].key;
  mru = [active];
  set('active', active);
  void load(active);
}

/** Tabs of files no longer there are fine (they show the error); nothing else to do on start. */
export function editorStarted() {
  window.addEventListener('beforeunload', (e) => {
    persist();
    if (hasUnkeptChanges()) {
      e.preventDefault();
      e.returnValue = '';
    }
  });
}
