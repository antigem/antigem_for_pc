// antigem-web updates itself: an installed copy (~/.antigem-web/app) looks for a newer GitHub release now and then,
// downloads its package for this computer in the background (each time it starts, then every 6 hours), checks it against the release's SHA-256 and unpacks it
// to ~/.antigem-web/app.next. The running program is never replaced (that would stop running chats): the antigem
// command switches to app.next the next time it starts (install-web.sh / install-web.ps1 write that command), or when
// the page's "Restart now" ends this program with RESTART_CODE (the command then switches and starts it again).
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';

export const UPDATE_REPO = process.env.ANTIGEM_WEB_REPO ?? 'antigem/antigem_vscode_extension';
/** Exit code that asks the antigem command to switch to the downloaded version and start again. */
export const RESTART_CODE = 75;
const EVERY = 6 * 60 * 60 * 1000;

/** This computer's package name (Windows on ARM runs the x64 build). */
export function packageTarget(): string | null {
  const arch = process.arch === 'x64' || process.arch === 'arm64' ? process.arch : null;
  if (!arch) return null;
  if (process.platform === 'win32') return 'win32-x64';
  if (process.platform === 'linux' || process.platform === 'darwin') return `${process.platform}-${arch}`;
  return null;
}

export function packageFile(target: string): string {
  return `antigem-web-${target}.${target.startsWith('win32') ? 'zip' : 'tar.gz'}`;
}

/** -1 / 0 / 1 for a < b / a = b / a > b ("0.3.10" > "0.3.9"; "0.4.0-beta.1" < "0.4.0"). */
export function compareVersions(a: string, b: string): number {
  const split = (v: string) => {
    const [main, pre] = v.replace(/^v/, '').split('-', 2);
    return { nums: main.split('.').map((x) => Number(x) || 0), pre: pre ?? null };
  };
  const x = split(a);
  const y = split(b);
  for (let i = 0; i < Math.max(x.nums.length, y.nums.length); i++) {
    const d = (x.nums[i] ?? 0) - (y.nums[i] ?? 0);
    if (d) return d > 0 ? 1 : -1;
  }
  if (x.pre === y.pre) return 0;
  if (x.pre === null) return 1;
  if (y.pre === null) return -1;
  return x.pre.localeCompare(y.pre, undefined, { numeric: true }) > 0 ? 1 : -1;
}

interface Release {
  tag_name: string;
  draft?: boolean;
  prerelease?: boolean;
  assets: { name: string; browser_download_url: string; digest?: string | null }[];
}

export interface UpdaterOptions {
  /** ~/.antigem-web */
  home: string;
  version: string;
  kv: { get<T>(k: string): T | undefined; set(k: string, v: unknown): void };
  log: (line: string) => void;
  /** A newer version is unpacked and starts next time. */
  onReady: (version: string) => void;
}

export class Updater {
  /** The downloaded version waiting in app.next (null = none). */
  ready: string | null = null;
  private busy = false;
  private timers: NodeJS.Timeout[] = [];

  constructor(private o: UpdaterOptions) {}

  private get next() {
    return path.join(this.o.home, 'app.next');
  }

  start() {
    // one downloaded earlier (this program was not restarted since)
    try {
      const v = fs.readFileSync(path.join(this.next, '.ready'), 'utf8').trim();
      if (v && compareVersions(v, this.o.version) > 0) {
        this.ready = v;
        this.o.onReady(v);
      }
    } catch {
      /* none */
    }
    // every start looks right away (a few seconds in: the page and the bridge come first), then every 6 hours
    const t = setTimeout(() => void this.check(true), 4_000);
    const every = setInterval(() => void this.check(), EVERY);
    t.unref();
    every.unref();
    this.timers.push(t, every);
  }

  stop() {
    for (const t of this.timers) clearTimeout(t);
    this.timers = [];
  }

  /** Looks for a newer release (at most every 6 hours unless [force]: each start) and downloads it. */
  async check(force = false): Promise<void> {
    if (this.busy) return;
    const last = this.o.kv.get<number>('web.update.checkedAt') ?? 0;
    if (!force && Date.now() - last < EVERY - 60_000) return;
    this.busy = true;
    try {
      this.o.kv.set('web.update.checkedAt', Date.now());
      await this.run();
    } catch (e) {
      this.o.log(`[update] ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      this.busy = false;
    }
  }

  private async run() {
    const target = packageTarget();
    if (!target) return;
    // ANTIGEM_WEB_RELEASE_API: another "latest release" JSON (tests)
    const api = process.env.ANTIGEM_WEB_RELEASE_API ?? `https://api.github.com/repos/${UPDATE_REPO}/releases/latest`;
    const rel = (await getJson(api)) as Release;
    if (!rel?.tag_name || rel.draft || rel.prerelease) return;
    const version = rel.tag_name.replace(/^v/, '');
    if (compareVersions(version, this.o.version) <= 0 || this.ready === version) return;
    const name = packageFile(target);
    const asset = rel.assets?.find((a) => a.name === name);
    if (!asset) {
      this.o.log(`[update] ${rel.tag_name} has no ${name}`);
      return;
    }
    // the SHA-256 the release lists (SHA256SUMS.txt, else GitHub's own digest of the file): nothing unchecked is used
    let sha: string | null = null;
    const sums = rel.assets.find((a) => a.name === 'SHA256SUMS.txt');
    if (sums) {
      const text = await getText(sums.browser_download_url);
      sha = new RegExp(`^([0-9a-f]{64})\\s+\\*?${name.replace(/[.]/g, '\\.')}$`, 'mi').exec(text)?.[1]?.toLowerCase() ?? null;
    }
    if (!sha && asset.digest?.startsWith('sha256:')) sha = asset.digest.slice(7).toLowerCase();
    if (!sha) {
      this.o.log(`[update] ${rel.tag_name}: no SHA-256 for ${name}; not downloading it`);
      return;
    }
    this.o.log(`[update] downloading ${rel.tag_name} (${name})`);
    const work = path.join(this.o.home, 'update');
    fs.rmSync(work, { recursive: true, force: true });
    fs.mkdirSync(work, { recursive: true });
    try {
      const file = path.join(work, name);
      const got = await download(asset.browser_download_url, file);
      if (got !== sha) throw new Error(`${name}: the download does not match its SHA-256; not used`);
      const out = path.join(work, 'x');
      fs.mkdirSync(out);
      // tar unpacks both (Windows 10 and later ship a tar that reads zip files)
      await run('tar', ['-xf', file, '-C', out]);
      const dir = path.join(out, `antigem-web-${target}`);
      const pkgVersion = JSON.parse(fs.readFileSync(path.join(dir, 'package.json'), 'utf8')).version;
      if (!fs.existsSync(path.join(dir, 'dist', 'web-server.js')) || pkgVersion !== version) throw new Error(`${name} is not AntiGem web ${version}`);
      fs.rmSync(this.next, { recursive: true, force: true });
      fs.renameSync(dir, this.next);
      // written last: the antigem command switches only to a complete copy
      fs.writeFileSync(path.join(this.next, '.ready'), version);
      this.ready = version;
      this.o.log(`[update] ${version} is ready (starts next time)`);
      this.o.onReady(version);
    } finally {
      fs.rmSync(work, { recursive: true, force: true });
    }
  }
}

const HEADERS = { 'User-Agent': 'antigem-web', Accept: 'application/vnd.github+json' };

async function getJson(url: string): Promise<unknown> {
  const r = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15_000) });
  if (r.status === 404) return null;
  if (!r.ok) throw new Error(`GitHub answered ${r.status} for ${url}`);
  return r.json();
}

async function getText(url: string): Promise<string> {
  const r = await fetch(url, { headers: { 'User-Agent': 'antigem-web' }, signal: AbortSignal.timeout(30_000) });
  if (!r.ok) throw new Error(`download failed (${r.status}): ${url}`);
  return r.text();
}

/** Saves [url] to [file]; its SHA-256 (hex). */
async function download(url: string, file: string): Promise<string> {
  const r = await fetch(url, { headers: { 'User-Agent': 'antigem-web' }, signal: AbortSignal.timeout(10 * 60_000) });
  if (!r.ok || !r.body) throw new Error(`download failed (${r.status}): ${url}`);
  const hash = createHash('sha256');
  const body = Readable.fromWeb(r.body as import('node:stream/web').ReadableStream<Uint8Array>);
  body.on('data', (c: Buffer) => hash.update(c));
  await pipeline(body, fs.createWriteStream(file));
  return hash.digest('hex');
}

function run(cmd: string, args: string[]): Promise<void> {
  return new Promise((resolve, reject) =>
    execFile(cmd, args, { timeout: 5 * 60_000 }, (err, _out, stderr) => (err ? reject(new Error(`${cmd} failed: ${stderr || err.message}`)) : resolve())),
  );
}
