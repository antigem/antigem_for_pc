// The browser version's side panel (Files / Changes): answered by the bridge, with the endpoints the Android app's IDE
// and Git screens use (/api/tree, /api/file/read, /api/git/*). Only the browser version sends these (web.ide).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import type { BridgeManager } from '../core/bridge/BridgeManager';
import type { GitBranch, GitCommit, GitCommitDetails, GitDiff, GitLog, GitStatus, IdeFile, IdeFileList, IdeNode, IdeOp, IdeSaveResult, IdeStat, TermInfo } from '../../shared/web';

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
      return { text: await gitShow(home(op.project), op.file, op.ref, !!op.fromTop) };
    case 'gitLog': {
      await bridge.ensureRunning();
      const project = home(op.project);
      const limit = Math.max(1, Math.min(200, Math.floor(op.limit) || 30));
      const skip = Math.max(0, Math.floor(op.skip) || 0);
      const [r, top] = await Promise.all([
        bridge.json<{ commits?: GitCommit[] }>(`/api/git/log?project=${q(project)}&limit=${limit}&skip=${skip}`),
        git(project, ['rev-parse', '--show-toplevel']).then((t) => t.trim(), () => project),
      ]);
      return { top: top || project, commits: r?.commits ?? [] } satisfies GitLog;
    }
    case 'gitCommitDetails': {
      if (!/^[0-9a-f]{4,64}$/i.test(op.hash)) throw new Error('Not a commit');
      await bridge.ensureRunning();
      return bridge.json<GitCommitDetails>(`/api/git/commit/details?project=${q(home(op.project))}&hash=${q(op.hash)}`);
    }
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
    case 'create':
      return createEntry(home(op.path), op.isDir);
    case 'rename':
      return renameEntry(home(op.path), home(op.newPath));
    case 'duplicate':
      return duplicateEntry(home(op.path));
    case 'trash':
      return trashEntry(home(op.path));
    case 'delete':
      guard(home(op.path));
      await fs.promises.rm(home(op.path), { recursive: true });
      return true;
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
    case 'gitBranches': {
      await bridge.ensureRunning();
      const r = await bridge.json<{ branches?: GitBranch[] }>(`/api/git/branches?project=${q(home(op.project))}`);
      return r?.branches ?? [];
    }
    case 'gitCheckout': {
      await bridge.ensureRunning();
      const r = await post(bridge, op.create ? '/api/git/branch/create' : '/api/git/checkout', { project: home(op.project), branch: op.branch, create: !!op.create });
      if (!r?.success) throw new Error(r?.error || 'git checkout failed');
      return true;
    }
    case 'gitPush':
    case 'gitPull':
    case 'gitInit': {
      await bridge.ensureRunning();
      const route = op.op === 'gitPush' ? 'push' : op.op === 'gitPull' ? 'pull' : 'init';
      // push / pull wait for the network (the bridge gives git its time)
      const r = await post(bridge, `/api/git/${route}`, { project: home(op.project) }, 5 * 60_000);
      if (!r?.success) throw new Error([r?.error, r?.output].filter(Boolean).join('\n').trim() || `git ${route} failed`);
      return r.output ?? '';
    }
    case 'writeFiles':
      return writeFiles(home(op.dir), op.files, !!op.overwrite, !!op.check);
  }
}

/** Files dropped on the explorer: written under [dir], never outside it; taken names only with [overwrite]. */
async function writeFiles(dir: string, files: { rel: string; base64?: string; dir?: boolean }[], overwrite: boolean, check: boolean): Promise<{ written: string[]; exists: string[] }> {
  const base = path.resolve(dir);
  if (!(await fs.promises.stat(base).catch(() => null))?.isDirectory()) throw new Error(`Not a folder: ${base}`);
  const target = (rel: string) => {
    const parts = rel.split(/[\\/]+/).filter(Boolean);
    if (!parts.length || parts.some((x) => x === '..' || x === '.' || x.includes('\0'))) throw new Error(`Not a usable name: ${rel}`);
    const p = path.resolve(base, ...parts);
    if (!p.startsWith(base + path.sep)) throw new Error(`Not a usable name: ${rel}`);
    return p;
  };
  const exists: string[] = [];
  for (const f of files) {
    const p = target(f.rel);
    const st = await fs.promises.lstat(p).catch(() => null);
    // a folder that is there already is fine for a folder; anything else in the way is a taken name
    if (st && !(f.dir && st.isDirectory())) exists.push(f.rel);
  }
  if (check) return { written: [], exists };
  if (exists.length && !overwrite) throw new Error(exists.length === 1 ? `"${exists[0]}" already exists` : `${exists.length} names already exist`);
  const written: string[] = [];
  for (const f of files) {
    const p = target(f.rel);
    if (f.dir) {
      await fs.promises.mkdir(p, { recursive: true });
      continue;
    }
    await fs.promises.mkdir(path.dirname(p), { recursive: true });
    const st = await fs.promises.lstat(p).catch(() => null);
    if (st?.isDirectory()) throw new Error(`"${f.rel}" is a folder`);
    await fs.promises.writeFile(p, Buffer.from(f.base64 ?? '', 'base64'));
    written.push(f.rel);
  }
  return { written, exists: [] };
}

function post(bridge: BridgeManager, route: string, body: unknown, timeoutMs = 60_000): Promise<{ success?: boolean; error?: string; output?: string }> {
  return bridge.json(route, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(timeoutMs) });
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
async function gitShow(project: string, file: string, ref: string, fromTop: boolean): Promise<string | null> {
  // HEAD, INDEX (":path"), a commit, or a commit's parent ("<hash>^"); nothing else reaches git
  if (ref !== 'HEAD' && ref !== 'INDEX' && !/^[0-9a-f]{4,64}\^?$/i.test(ref)) throw new Error('Not a commit');
  const top = (await git(project, ['rev-parse', '--show-toplevel'])).trim();
  if (!top) return null;
  // git wants forward slashes, relative to the repository's top folder
  const rel = fromTop
    ? file.replace(/\\/g, '/').replace(/^\/+/, '')
    : path.relative(fs.realpathSync(top), realpathOr(path.isAbsolute(file) ? file : path.join(project, file))).split(path.sep).join('/');
  if (!rel || rel.split('/').includes('..')) return null;
  try {
    return await git(top, ['show', `${ref === 'INDEX' ? '' : ref}:${rel}`], true);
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

// ------------------------------------------------------------------------------------------------ explorer actions

/** Never on a filesystem root or the home folder itself (a path the page got wrong must not take those). */
function guard(p: string) {
  const abs = path.resolve(p);
  if (abs === path.parse(abs).root || abs === os.homedir() || abs === path.dirname(os.homedir())) throw new Error(`Not allowed on ${abs}`);
}

const exists = (p: string) =>
  fs.promises.lstat(p).then(
    () => true,
    () => false,
  );

const taken = (p: string) => new Error(`"${path.basename(p)}" already exists in ${path.dirname(p)}`);

async function createEntry(p: string, isDir: boolean): Promise<string> {
  guard(p);
  if (await exists(p)) throw taken(p);
  await fs.promises.mkdir(path.dirname(p), { recursive: true });
  if (isDir) await fs.promises.mkdir(p);
  else await fs.promises.writeFile(p, '', { flag: 'wx' });
  return p;
}

async function renameEntry(from: string, to: string): Promise<string> {
  guard(from);
  guard(to);
  if (path.resolve(from) === path.resolve(to)) return to;
  // a name already there is never replaced; only a change of capitals of the same file passes (Readme -> README on a
  // disk that ignores case, where both names are the one file)
  if (await exists(to)) {
    const [a, b] = await Promise.all([fs.promises.lstat(from), fs.promises.lstat(to)]);
    if (a.ino !== b.ino || a.dev !== b.dev) throw taken(to);
  }
  await fs.promises.mkdir(path.dirname(to), { recursive: true });
  await fs.promises.rename(from, to);
  return to;
}

/** "a.ts" -> "a copy.ts", then "a copy 2.ts"… (a folder: "src copy"). */
async function duplicateEntry(from: string): Promise<string> {
  guard(from);
  const dir = path.dirname(from);
  const isDir = (await fs.promises.lstat(from)).isDirectory();
  const name = path.basename(from);
  const ext = isDir ? '' : path.extname(name);
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
  for (let n = 1; n < 1000; n++) {
    const to = path.join(dir, `${stem} copy${n > 1 ? ` ${n}` : ''}${ext && ext !== name ? ext : ''}`);
    if (await exists(to)) continue;
    await fs.promises.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true });
    return to;
  }
  throw new Error('No free name for the copy');
}

/** To the Trash (macOS), the desktop's trash (Linux: gio, else the freedesktop.org trash folder), the Recycle Bin (Windows). */
async function trashEntry(p: string): Promise<true> {
  guard(p);
  const abs = path.resolve(p);
  if (!(await exists(abs))) throw new Error(`${abs} no longer exists`);
  if (process.platform === 'win32') {
    // the path goes in an environment variable (no quoting in the command)
    const script =
      "Add-Type -AssemblyName Microsoft.VisualBasic; $p = $env:ANTIGEM_TRASH; if (Test-Path -LiteralPath $p -PathType Container) { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteDirectory($p, 'OnlyErrorDialogs', 'SendToRecycleBin') } else { [Microsoft.VisualBasic.FileIO.FileSystem]::DeleteFile($p, 'OnlyErrorDialogs', 'SendToRecycleBin') }";
    await run('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { ...process.env, ANTIGEM_TRASH: abs });
    return true;
  }
  if (process.platform === 'darwin') {
    await moveInto(path.join(os.homedir(), '.Trash'), abs);
    return true;
  }
  // Linux: gio knows every trash (other disks too); without it, the home trash folder as the freedesktop.org spec says
  try {
    await run('gio', ['trash', '--', abs]);
    return true;
  } catch {
    /* no gio: below */
  }
  const trash = path.join(process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), 'Trash');
  await fs.promises.mkdir(path.join(trash, 'files'), { recursive: true });
  await fs.promises.mkdir(path.join(trash, 'info'), { recursive: true });
  const name = await freeName(path.join(trash, 'files'), path.basename(abs));
  const info = path.join(trash, 'info', `${name}.trashinfo`);
  const stamp = new Date().toISOString().slice(0, 19);
  await fs.promises.writeFile(info, `[Trash Info]\nPath=${encodeURI(abs)}\nDeletionDate=${stamp}\n`, { flag: 'wx' });
  try {
    await fs.promises.rename(abs, path.join(trash, 'files', name));
  } catch (e) {
    await fs.promises.rm(info, { force: true });
    throw trashFailed(e);
  }
  return true;
}

/** Moves [abs] into the folder [dir] under a free name ("a.ts", else "a 2.ts"…). */
async function moveInto(dir: string, abs: string) {
  try {
    await fs.promises.mkdir(dir, { recursive: true });
    await fs.promises.rename(abs, path.join(dir, await freeName(dir, path.basename(abs))));
  } catch (e) {
    throw trashFailed(e);
  }
}

async function freeName(dir: string, name: string): Promise<string> {
  const ext = path.extname(name);
  const stem = ext && ext !== name ? name.slice(0, -ext.length) : name;
  for (let n = 1; n < 10_000; n++) {
    const candidate = n === 1 ? name : `${stem} ${n}${ext && ext !== name ? ext : ''}`;
    if (!(await exists(path.join(dir, candidate)))) return candidate;
  }
  return `${stem} ${Date.now()}${ext}`;
}

/** EXDEV: on another disk than the trash (a move cannot cross it). */
const trashFailed = (e: unknown) =>
  new Error((e as NodeJS.ErrnoException)?.code === 'EXDEV' ? 'it is on another disk than the Trash' : e instanceof Error ? e.message : String(e));

function run(cmd: string, args: string[], env?: NodeJS.ProcessEnv): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 60_000, windowsHide: true, env }, (err, _out, stderr) => (err ? reject(new Error(String(stderr || err.message).trim())) : resolve())),
  );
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
