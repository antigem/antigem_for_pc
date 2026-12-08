// The browser version's side panel (Files / Changes): answered by the bridge, with the endpoints the Android app's IDE
// and Git screens use (/api/tree, /api/file/read, /api/git/*). Only the browser version sends these (web.ide).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { BridgeManager } from '../core/bridge/BridgeManager';
import type { GitDiff, GitStatus, IdeFile, IdeFileList, IdeNode, IdeOp, IdeSaveResult, IdeStat, TermInfo } from '../../shared/web';

/** Text shown at most (a longer file shows its start). */
const TEXT_MAX = 2 * 1024 * 1024;
/** Pictures shown at most. */
const IMAGE_MAX = 10 * 1024 * 1024;

const q = (s: string) => encodeURIComponent(s);
const home = (p: string) => (p === '~' ? os.homedir() : p.startsWith('~/') ? path.join(os.homedir(), p.slice(2)) : p);

const byName = (a: IdeNode, b: IdeNode) => (a.isDir === b.isDir ? a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) : a.isDir ? -1 : 1);

export async function runIdeOp(bridge: BridgeManager, op: IdeOp): Promise<unknown> {
  switch (op.op) {
    case 'tree': {
      await bridge.ensureRunning();
      const list = await bridge.json<IdeNode[]>(`/api/tree?depth=1&dir=${q(home(op.dir))}`);
      return (Array.isArray(list) ? list : []).map((n) => ({ name: n.name, path: n.path, isDir: !!n.isDir, size: n.size ?? 0 })).sort(byName);
    }
    case 'read':
      return readFile(bridge, home(op.path));
    case 'save':
      return saveFile(bridge, home(op.path), op.content, op.expectedHash, op.force);
    case 'stat':
      return op.paths.slice(0, 500).map(statOf);
    case 'gitShow':
      return { text: await gitShow(home(op.project), op.file, op.ref) };
    case 'termList': {
      await bridge.ensureRunning();
      const r = await bridge.json<{ sessions?: TermInfo[] }>('/api/term/list');
      return r?.sessions ?? [];
    }
    case 'termKill': {
      await bridge.ensureRunning();
      await post(bridge, '/api/term/kill', { id: op.id });
      return true;
    }
    case 'browse':
      return browse(home(op.dir));
    case 'files':
      return listFiles(home(op.project));
    case 'gitStatus': {
      await bridge.ensureRunning();
      return bridge.json<GitStatus>(`/api/git/status?project=${q(home(op.project))}`);
    }
    case 'gitDiff': {
      await bridge.ensureRunning();
      return bridge.json<GitDiff>(`/api/git/diff?project=${q(home(op.project))}&file=${q(op.file)}&staged=${op.staged}`);
    }
    case 'gitStage':
    case 'gitUnstage':
    case 'gitDiscard': {
      await bridge.ensureRunning();
      const route = op.op === 'gitStage' ? 'stage' : op.op === 'gitUnstage' ? 'unstage' : 'discard';
      const r = await post(bridge, `/api/git/${route}`, { project: home(op.project), paths: op.paths });
      if (!r?.success) throw new Error(r?.error || `git ${route} failed`);
      return true;
    }
    case 'gitCommit': {
      await bridge.ensureRunning();
      const r = await post(bridge, '/api/git/commit', { project: home(op.project), message: op.message });
      if (!r?.success) throw new Error(r?.error || 'git commit failed');
      return r.output ?? '';
    }
  }
}

function post(bridge: BridgeManager, route: string, body: unknown): Promise<{ success?: boolean; error?: string; output?: string }> {
  return bridge.json(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(60_000) });
}

/** A file for the viewer: the bridge reads it and says what it is (text, picture, other). */
async function readFile(bridge: BridgeManager, file: string): Promise<IdeFile> {
  await bridge.ensureRunning();
  const res = await bridge.fetch(`/api/file/read?path=${q(file)}&max=${IMAGE_MAX}`);
  if (res.status === 413) {
    // larger than asked: a text file shows its start, anything else only its size
    const info = (await res.json().catch(() => ({}))) as { size?: number; category?: string; mime?: string };
    const category = cat(info.category);
    const out: IdeFile = { path: file, size: info.size ?? 0, category, mime: info.mime ?? '', truncated: true };
    if (category === 'text') out.text = readStart(file, TEXT_MAX);
    return out;
  }
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { error?: string } | null;
    throw new Error(err?.error || `cannot read the file (HTTP ${res.status})`);
  }
  const category = cat(res.headers.get('X-File-Category'));
  const mime = res.headers.get('X-File-Mime') ?? res.headers.get('Content-Type') ?? '';
  const data = Buffer.from(await res.arrayBuffer());
  const size = Number(res.headers.get('X-File-Size') ?? data.length) || data.length;
  if (category === 'image') return { path: file, size, category, mime, base64: data.toString('base64') };
  if (category === 'text') {
    const truncated = data.length > TEXT_MAX;
    const out: IdeFile = { path: file, size, category, mime, text: data.subarray(0, TEXT_MAX).toString('utf8'), truncated, mtime: mtimeOf(file) };
    if (!truncated) out.hash = sha256(data);
    return out;
  }
  return { path: file, size, category, mime };
}

const sha256 = (b: Buffer | string) => createHash('sha256').update(b).digest('hex');

function mtimeOf(file: string): number {
  try {
    return fs.statSync(file).mtimeMs;
  } catch {
    return 0;
  }
}

function statOf(p: string): IdeStat {
  const file = home(p);
  try {
    const st = fs.statSync(file);
    return { path: p, exists: st.isFile(), mtime: st.mtimeMs, size: st.size };
  } catch {
    return { path: p, exists: false, mtime: 0, size: 0 };
  }
}

/**
 * The editor's save, through the bridge's /api/file/save (the app's IDE uses it too): with [expectedHash] the bridge
 * writes only when the file on disk is still the one the editor opened, else it answers 409 with what is on disk now.
 */
async function saveFile(bridge: BridgeManager, file: string, content: string, expectedHash?: string, force?: boolean): Promise<IdeSaveResult> {
  await bridge.ensureRunning();
  const res = await bridge.fetch('/api/file/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ path: file, content, ...(expectedHash ? { expectedHash } : {}), ...(force ? { force: true } : {}) }),
    signal: AbortSignal.timeout(60_000),
  });
  const body = (await res.json().catch(() => ({}))) as { hash?: string; error?: string; message?: string; diskHash?: string; diskContent?: string };
  if (res.status === 409) {
    return { ok: false, conflict: true, diskHash: body.diskHash ?? '', diskContent: body.diskContent ?? '', message: body.message ?? 'The file changed on disk' };
  }
  if (!res.ok) throw new Error(body.error || `Cannot save (HTTP ${res.status})`);
  return { ok: true, hash: body.hash || sha256(content), mtime: mtimeOf(file) };
}

/** A file's text at HEAD or in the index (null: not there, e.g. a new file). */
async function gitShow(project: string, file: string, ref: 'HEAD' | 'INDEX'): Promise<string | null> {
  const abs = path.isAbsolute(file) ? file : path.join(project, file);
  const top = (await git(project, ['rev-parse', '--show-toplevel'])).trim();
  if (!top) return null;
  // git wants forward slashes, relative to the repository's top folder
  const rel = path.relative(fs.realpathSync(top), realpathOr(abs)).split(path.sep).join('/');
  try {
    return await git(top, ['show', `${ref === 'HEAD' ? 'HEAD' : ''}:${rel}`], true);
  } catch {
    return null;
  }
}

function realpathOr(p: string): string {
  try {
    return fs.realpathSync(p);
  } catch {
    // a deleted file: its folder still exists
    try {
      return path.join(fs.realpathSync(path.dirname(p)), path.basename(p));
    } catch {
      return p;
    }
  }
}

function git(cwd: string, args: string[], strict = false): Promise<string> {
  return new Promise((resolve, reject) =>
    execFile('git', ['-C', cwd, ...args], { maxBuffer: 64 * 1024 * 1024, timeout: 20_000, windowsHide: true }, (err, stdout) => {
      if (err) {
        if (strict) reject(err);
        else resolve('');
      } else resolve(stdout);
    }),
  );
}

function cat(c: string | null | undefined): IdeFile['category'] {
  return c === 'text' || c === 'image' ? c : 'binary';
}

function readStart(file: string, max: number): string {
  const fd = fs.openSync(file, 'r');
  try {
    const buf = Buffer.alloc(max);
    const n = fs.readSync(fd, buf, 0, max, 0);
    return buf.subarray(0, n).toString('utf8');
  } finally {
    fs.closeSync(fd);
  }
}

/** The folder picker: a folder's sub-folders (hidden ones last) and its parent. */
/** Go to file lists at most this many files (a bigger project: the first ones; truncated). */
const FILES_MAX = 50_000;
/** Folders the walk leaves out (a folder that is not a git repository): dependencies, builds, caches. */
const SKIP_DIRS = new Set(['node_modules', 'dist', 'build', 'out', 'target', 'vendor', '__pycache__', 'venv', 'Pods', 'DerivedData', 'coverage']);

/** Every file of [project], relative to it with forward slashes (see IdeOp 'files'). */
async function listFiles(project: string): Promise<IdeFileList> {
  const root = path.resolve(project);
  const z = (s: string) => s.split('\0').filter(Boolean);
  // from the project folder, git lists what is under it, relative to it
  const [staged, others, deleted] = await Promise.all([
    git(root, ['ls-files', '-z', '--cached', '--stage']),
    git(root, ['ls-files', '-z', '--others', '--exclude-standard']),
    git(root, ['ls-files', '-z', '--deleted']),
  ]);
  if (staged || others) {
    const gone = new Set(z(deleted));
    const seen = new Set<string>();
    const files: string[] = [];
    const add = (f: string) => {
      if (!gone.has(f) && !seen.has(f)) {
        seen.add(f);
        files.push(f);
      }
    };
    // "<mode> <hash> <stage>\t<path>": 160000 is a submodule (a folder), not a file
    for (const line of z(staged)) {
      const tab = line.indexOf('\t');
      if (tab > 0 && !line.startsWith('160000 ')) add(line.slice(tab + 1));
    }
    for (const f of z(others)) add(f);
    return { root, files: files.slice(0, FILES_MAX), truncated: files.length > FILES_MAX };
  }
  // not a git repository: the folders, hidden and dependency folders left out, for at most 3 s
  const files: string[] = [];
  const until = Date.now() + 3000;
  let truncated = false;
  const walk = async (dir: string, rel: string, depth: number) => {
    if (depth > 12) return;
    let entries: fs.Dirent[];
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      if (files.length >= FILES_MAX || Date.now() > until) {
        truncated = true;
        return;
      }
      const r = rel ? `${rel}/${e.name}` : e.name;
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && !SKIP_DIRS.has(e.name)) await walk(path.join(dir, e.name), r, depth + 1);
      } else if (e.isFile() || e.isSymbolicLink()) files.push(r);
    }
  };
  await walk(root, '', 0);
  return { root, files, truncated };
}

function browse(dir: string): { dir: string; parent: string | null; folders: IdeNode[] } {
  const abs = path.resolve(dir || os.homedir());
  const folders: IdeNode[] = [];
  for (const e of fs.readdirSync(abs, { withFileTypes: true })) {
    let isDir = e.isDirectory();
    if (!isDir && e.isSymbolicLink()) {
      try {
        isDir = fs.statSync(path.join(abs, e.name)).isDirectory();
      } catch {
        /* broken link */
      }
    }
    if (isDir) folders.push({ name: e.name, path: path.join(abs, e.name), isDir: true, size: 0 });
  }
  folders.sort((a, b) => Number(a.name.startsWith('.')) - Number(b.name.startsWith('.')) || byName(a, b));
  const parent = path.dirname(abs);
  return { dir: abs, parent: parent === abs ? null : parent, folders };
}
