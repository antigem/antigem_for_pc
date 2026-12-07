// The Pet Store (port of the app's PetStore.kt): pets published in GitHub repositories (antigem/antigem_pets built in,
// plus any the user adds by link). Each repository has an index.json (tools/build.py in antigem_pets writes it, format
// "antigem-pet-index") listing every pet with its store picture and its zip; downloads are pinned to the commit that
// holds them and checked against their SHA-256, then go through the normal pack import. A pet shows Update when the
// store's zip differs from the one installed from it. Lists are fetched when the store opens (or Refresh) and kept in
// …/pets/store/ for offline viewing, with the user's sources.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { PetPackInfo, PetStoreEntryView, PetStoreView } from '../../../shared/protocol';
import { PackError, PackLimits } from '../../../shared/petPack';
import { downloadFile } from '../archive';
import type { ImportResult, PetPacks } from './packs';
import { isObj, itemString, nanoName, optArr, optBool, optInt, optString, type J } from './util';

export const DEFAULT_REPO = 'antigem/antigem_pets';
/** The built-in store's name before it moved to the antigem organization: pets installed then saved this one. */
const OLD_DEFAULT_REPO = 'SantoshKurmi/antigem_pets';
const INDEX_FORMAT = 'antigem-pet-index';
const MAX_INDEX = 4 * 1024 * 1024;
/** A store picture bigger than this is not shown (the emoji is). */
const MAX_PICTURE = 2 * 1024 * 1024;
const COMMIT = /^[0-9a-f]{40}$/;
const REPO = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})\/[A-Za-z0-9._-]{1,100}$/;
/** A file path in a community pet's repository: plain URL-safe names, no "..". */
const COMMUNITY_PATH = /^[A-Za-z0-9_-][A-Za-z0-9._-]*(\/[A-Za-z0-9_-][A-Za-z0-9._-]*)*$/;

/** One place pets come from: a GitHub repository (and branch / folder) or an index.json link. */
export interface StoreSource {
  /** Stable key: "owner/repo", "owner/repo@branch/path" or the index URL. */
  key: string;
  name: string;
  /** Raw files base without the ref ("https://raw.githubusercontent.com/o/r"), null for a plain index URL. */
  rawRepo: string | null;
  ref: string;
  /** Folder inside the repository ("" = root), ending in "/" when set. */
  path: string;
  /** For a plain index URL: its folder. */
  baseUrl: string | null;
  page: string;
  builtIn: boolean;
}

const indexUrl = (s: StoreSource) => (s.rawRepo != null ? `${s.rawRepo}/${s.ref}/${s.path}index.json` : `${s.baseUrl}index.json`);
const fileUrl = (s: StoreSource, file: string, commit: string) => (s.rawRepo != null ? `${s.rawRepo}/${commit || s.ref}/${s.path}${file}` : `${s.baseUrl}${file}`);

export interface StoreEntry {
  source: StoreSource;
  id: string;
  name: string;
  version: string;
  description: string;
  authors: string[];
  license: string;
  tags: string[];
  emoji: string;
  pixelArt: boolean;
  animations: number;
  frames: number;
  states: string[];
  previewUrl: string;
  zipUrl: string;
  /** The same file from the branch, when the pinned commit fails. */
  zipFallbackUrl: string;
  size: number;
  sha256: string;
  link: string;
  minApp: string;
}
export const entryKey = (e: StoreEntry) => `${e.source.key}#${e.id}`;

interface Catalog {
  entries: StoreEntry[];
  error: string | null;
  fetchedAt: number;
  loading: boolean;
}

export type StoreState = 'get' | 'installed' | 'update' | 'other';

function github(owner: string, repo: string, ref: string, p: string, builtIn = false): StoreSource | null {
  const r = repo.replace(/\.git$/, '');
  if (!REPO.test(`${owner}/${r}`)) return null;
  const t = p.replace(/^\/+|\/+$/g, '');
  const folder = t ? `${t}/` : '';
  const special = ref !== 'HEAD' || folder !== '';
  return {
    key: `${owner}/${r}` + (special ? `@${ref}/${folder}`.replace(/\/+$/, '') : ''),
    name: builtIn ? 'AntiGem Pets' : `${owner}/${r}`,
    rawRepo: `https://raw.githubusercontent.com/${owner}/${r}`,
    ref,
    path: folder,
    baseUrl: null,
    page: `https://github.com/${owner}/${r}` + (special ? `/tree/${ref}/${folder}`.replace(/\/+$/, '') : ''),
    builtIn,
  };
}

/**
 * A source from what the user typed: "owner/repo", a GitHub link (…/tree/branch/folder too), a raw.githubusercontent
 * link, or any https link to an index.json (plain http only on this computer, for testing). Null when it is none.
 */
export function parseSourceLink(text: string): StoreSource | null {
  const t = text.trim().replace(/\/$/, '');
  if (REPO.test(t)) return github(t.split('/')[0], t.split('/')[1], 'HEAD', '');
  const gh = /^https?:\/\/(?:www\.)?github\.com\/([^/]+)\/([^/?#]+)(?:\/(?:tree|blob)\/([^/?#]+)((?:\/[^?#]*)?))?/.exec(t);
  if (gh) return github(gh[1], gh[2], gh[3] || 'HEAD', (gh[4] ?? '').replace(/\/index\.json$/, ''));
  const raw = /^https:\/\/raw\.githubusercontent\.com\/([^/]+)\/([^/]+)\/([^/]+)((?:\/[^?#]*)?)$/.exec(t);
  if (raw) return github(raw[1], raw[2], raw[3], raw[4].replace(/index\.json$/, '').replace(/\/+$/, ''));
  const local = t.startsWith('http://127.0.0.1') || t.startsWith('http://localhost');
  if ((t.startsWith('https://') || local) && t.endsWith('.json')) {
    const base = t.slice(0, t.lastIndexOf('/') + 1);
    return { key: t, name: t.split('://')[1].split('/')[0], rawRepo: null, ref: '', path: '', baseUrl: base, page: t, builtIn: false };
  }
  return null;
}

/** An index.json's pets (entries that are not valid are left out). */
export function parseIndex(s: StoreSource, text: string): StoreEntry[] {
  let o: unknown;
  try {
    o = JSON.parse(text);
  } catch (e) {
    throw new Error(`the list is not valid JSON (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!isObj(o) || optString(o, 'format') !== INDEX_FORMAT) throw new Error(`not a pet list (format must be ${INDEX_FORMAT})`);
  if (optInt(o, 'format_version', 1) > 1) throw new Error('this list needs a newer AntiGem');
  const arr = optArr(o, 'pets') ?? [];
  const out: StoreEntry[] = [];
  const seen = new Set<string>();
  for (const p of arr) {
    if (!isObj(p)) continue;
    let e: StoreEntry | null = null;
    try {
      e = entryOf(s, p);
    } catch {
      e = null;
    }
    if (e && !seen.has(e.id)) {
      seen.add(e.id);
      out.push(e);
    }
  }
  return out;
}

function entryOf(s: StoreSource, p: J): StoreEntry | null {
  const req = (k: string) => {
    if (typeof p[k] !== 'string') throw new Error(k);
    return p[k] as string;
  };
  const id = req('id');
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id)) return null;
  const zip = req('zip');
  const sha = req('sha256').toLowerCase();
  if (zip.includes('..') || zip.startsWith('/') || !/^[0-9a-f]{64}$/.test(sha)) return null;
  const commit0 = optString(p, 'commit').toLowerCase();
  const commit = COMMIT.test(commit0) ? commit0 : '';
  const preview = optString(p, 'preview');
  const pc0 = optString(p, 'preview_commit').toLowerCase();
  const previewCommit = COMMIT.test(pc0) ? pc0 : '';
  // A community pet (antigem_pets community/<id>.json): its files are in its maker's repository, always read at the
  // reviewed commit (never a branch), and the zip is still checked against sha256 before it is imported.
  const upstream = optString(p, 'repo') || null;
  if (upstream != null && (!REPO.test(upstream) || !commit || !COMMUNITY_PATH.test(zip))) return null;
  const upstreamUrl = (file: string) => `https://raw.githubusercontent.com/${upstream}/${commit}/${file}`;
  const strings = (k: string) => (optArr(p, k) ?? []).map(itemString).filter((x) => x.trim() !== '');
  const authors = (optArr(p, 'authors') ?? []).map((a) => (isObj(a) ? optString(a, 'name') : '')).filter((x) => x.trim() !== '');
  const link = optString(p, 'source');
  return {
    source: s,
    id,
    name: optString(p, 'name', id).slice(0, 40),
    version: optString(p, 'version').slice(0, 40),
    description: optString(p, 'description').slice(0, 400),
    authors,
    license: optString(p, 'license').slice(0, 40),
    tags: strings('tags').slice(0, 8),
    emoji: optString(p, 'emoji').slice(0, 8),
    pixelArt: optBool(p, 'pixel_art', false),
    animations: optInt(p, 'animations', 0),
    frames: optInt(p, 'frames', 0),
    states: strings('states'),
    previewUrl: !preview.trim() || preview.includes('..') ? '' : upstream != null ? (COMMUNITY_PATH.test(preview) ? upstreamUrl(preview) : '') : fileUrl(s, preview, previewCommit),
    zipUrl: upstream != null ? upstreamUrl(zip) : fileUrl(s, zip, commit),
    zipFallbackUrl: upstream != null ? upstreamUrl(zip) : fileUrl(s, zip, ''),
    size: optInt(p, 'size', 0),
    sha256: sha,
    link: link.startsWith('https://') ? link : s.page,
    minApp: optString(p, 'min_app'),
  };
}

export class PetStore {
  private sources: StoreSource[] = [];
  private catalogs = new Map<string, Catalog>();
  /** Entry key → download progress 0..1 (installing now). */
  private busy = new Map<string, number>();
  private listeners = new Set<() => void>();
  private readonly sourcesFile: string;
  private readonly cacheDir: string;

  /** [dir]: …/pets/store; [builtIn] false leaves AntiGem Pets out (tests). */
  constructor(
    readonly dir: string,
    private packs: PetPacks,
    builtIn = true,
  ) {
    this.sourcesFile = path.join(dir, 'sources.json');
    this.cacheDir = path.join(dir, 'cache');
    this.sources = [...(builtIn ? [github(DEFAULT_REPO.split('/')[0], DEFAULT_REPO.split('/')[1], 'HEAD', '', true)!] : []), ...this.loadCustom()];
    // the last lists, for the store offline
    for (const s of this.sources) {
      try {
        const f = this.cacheFile(s);
        this.catalogs.set(s.key, { entries: parseIndex(s, fs.readFileSync(f, 'utf8')), error: null, fetchedAt: Math.round(fs.statSync(f).mtimeMs), loading: false });
      } catch {
        /* never fetched */
      }
    }
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit() {
    for (const fn of this.listeners) {
      try {
        fn();
      } catch {
        /* a listener's problem */
      }
    }
  }

  allSources(): StoreSource[] {
    return this.sources;
  }

  catalogOf(key: string): { entries: StoreEntry[]; error: string | null } | undefined {
    return this.catalogs.get(key);
  }

  private cacheFile(s: StoreSource) {
    return path.join(this.cacheDir, `${s.key.replace(/[^A-Za-z0-9._-]/g, '_')}.json`);
  }

  private loadCustom(): StoreSource[] {
    try {
      const a = JSON.parse(fs.readFileSync(this.sourcesFile, 'utf8'));
      return Array.isArray(a) ? a.map((x) => parseSourceLink(itemString(x))).filter((s): s is StoreSource => !!s && !s.builtIn) : [];
    } catch {
      return [];
    }
  }

  private saveCustom() {
    fs.mkdirSync(this.dir, { recursive: true });
    fs.writeFileSync(this.sourcesFile, JSON.stringify(this.sources.filter((s) => !s.builtIn).map((s) => s.page)));
  }

  // ------------------------------------------------------------------------------------------------ sources

  /** Adds a source after reading its list once (so a wrong link is caught now). */
  async addSource(text: string): Promise<StoreSource> {
    const s = parseSourceLink(text);
    if (!s) throw new Error('not a GitHub repository link or an index.json link');
    if (this.sources.some((x) => x.key === s.key)) throw new Error('already added');
    const r = await this.refreshOne(s);
    if (r.error != null) {
      this.catalogs.delete(s.key);
      this.emit();
      throw new Error(r.error);
    }
    this.sources = [...this.sources, s];
    this.saveCustom();
    this.emit();
    return s;
  }

  removeSource(key: string) {
    const s = this.sources.find((x) => x.key === key && !x.builtIn);
    if (!s) return;
    this.sources = this.sources.filter((x) => x !== s);
    this.catalogs.delete(key);
    fs.rmSync(this.cacheFile(s), { force: true });
    this.saveCustom();
    this.emit();
  }

  // ------------------------------------------------------------------------------------------------ lists

  /** Fetches every source's list (all at once); [only]: just that source. */
  async refresh(only?: string) {
    await Promise.all(this.sources.filter((s) => !only || s.key === only).map((s) => this.refreshOne(s)));
  }

  private async refreshOne(s: StoreSource): Promise<Catalog> {
    const old = this.catalogs.get(s.key);
    this.catalogs.set(s.key, { entries: old?.entries ?? [], error: null, fetchedAt: old?.fetchedAt ?? 0, loading: true });
    this.emit();
    let result: Catalog;
    try {
      const res = await fetch(indexUrl(s), { headers: { 'Cache-Control': 'no-cache', 'User-Agent': 'AntiGem' }, redirect: 'follow', signal: AbortSignal.timeout(60_000) });
      if (res.status === 404) throw new Error('no index.json there');
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      if (Number(res.headers.get('content-length') ?? 0) > MAX_INDEX) throw new Error('the list is too big');
      const text = await res.text();
      if (text.length > MAX_INDEX) throw new Error('the list is too big');
      const entries = parseIndex(s, text);
      fs.mkdirSync(this.cacheDir, { recursive: true });
      fs.writeFileSync(this.cacheFile(s), text);
      result = { entries, error: null, fetchedAt: Date.now(), loading: false };
    } catch (e) {
      result = { entries: old?.entries ?? [], error: e instanceof Error ? e.message : String(e), fetchedAt: old?.fetchedAt ?? 0, loading: false };
    }
    this.catalogs.set(s.key, result);
    this.emit();
    return result;
  }

  /** Every entry of every source (the built-in one first); [only]: one source. */
  all(only?: string): StoreEntry[] {
    return this.sources.filter((s) => !only || s.key === only).flatMap((s) => this.catalogs.get(s.key)?.entries ?? []);
  }

  stateOf(e: StoreEntry, packs: PetPackInfo[] = this.packs.packs()): StoreState {
    const p = packs.find((x) => x.id === e.id);
    if (!p) return 'get';
    const sameSource = p.storeSource === e.source.key || (e.source.builtIn && p.storeSource.toLowerCase() === OLD_DEFAULT_REPO.toLowerCase());
    if (!sameSource) return 'other';
    return p.storeSha === e.sha256 ? 'installed' : 'update';
  }

  /** The store page's state. */
  view(): PetStoreView {
    const packs = this.packs.packs();
    const errors: Record<string, string> = {};
    let fetchedAt = 0;
    let loading = false;
    for (const s of this.sources) {
      const c = this.catalogs.get(s.key);
      if (!c) continue;
      if (c.error) errors[s.key] = c.error;
      if (c.loading) loading = true;
      fetchedAt = Math.max(fetchedAt, c.fetchedAt);
    }
    const entries: PetStoreEntryView[] = this.all().map((e) => ({
      key: entryKey(e),
      sourceKey: e.source.key,
      id: e.id,
      name: e.name,
      version: e.version,
      description: e.description,
      authors: e.authors,
      license: e.license,
      tags: e.tags,
      emoji: e.emoji,
      pixelArt: e.pixelArt,
      animations: e.animations,
      frames: e.frames,
      states: e.states,
      previewUrl: e.previewUrl,
      size: e.size,
      link: e.link,
      state: this.stateOf(e, packs),
      progress: this.busy.get(entryKey(e)) ?? null,
    }));
    return { sources: this.sources.map((s) => ({ key: s.key, name: s.name, page: s.page, builtIn: s.builtIn })), entries, errors, loading, fetchedAt };
  }

  /** Oldest list's age (ms; Infinity when one was never read). */
  age(): number {
    let oldest = Date.now();
    for (const s of this.sources) oldest = Math.min(oldest, this.catalogs.get(s.key)?.fetchedAt || 0);
    return Date.now() - oldest;
  }

  // ------------------------------------------------------------------------------------------------ install

  /** Downloads [e], checks size and SHA-256, imports it and remembers where it came from (for updates). */
  async install(e: StoreEntry, tmpDir: string): Promise<ImportResult> {
    const key = entryKey(e);
    if (this.busy.has(key)) throw new Error('already downloading');
    this.busy.set(key, 0);
    this.emit();
    fs.mkdirSync(tmpDir, { recursive: true });
    const tmp = path.join(tmpDir, `pet-store-${nanoName()}.zip`);
    try {
      if (e.size > PackLimits.ZIP_BYTES) throw new PackError('pack-size', `${e.name} is over 64 MB`);
      let lastError: Error | null = null;
      let mismatch = false;
      const attempt = async (url: string): Promise<boolean> => {
        try {
          const same = (await this.download(url, tmp, e, key)) === e.sha256;
          if (!same) mismatch = true;
          return same;
        } catch (x) {
          if (x instanceof PackError) throw x;
          lastError = x instanceof Error ? x : new Error(String(x));
          return false;
        }
      };
      let ok = await attempt(e.zipUrl);
      // the pinned commit can lag a fresh push; the branch copy must match the list too
      if (!ok && e.zipFallbackUrl !== e.zipUrl) ok = await attempt(e.zipFallbackUrl);
      if (!ok) {
        // nothing came (no network...): say that rather than "changed"
        if (!mismatch && lastError) throw lastError;
        throw new PackError('store-changed', `${e.name} changed on the store while the list was loading: refresh and try again`);
      }
      return await this.packs.importZip(tmp, 'store', { source: e.source.key, entry: e.id, version: e.version, sha256: e.sha256 });
    } finally {
      fs.rmSync(tmp, { force: true });
      this.busy.delete(key);
      this.emit();
    }
  }

  // ------------------------------------------------------------------------------------------------ pictures

  /** previewUrl → its data URL (null: it could not be had), while the host runs; failures are tried again later. */
  private pictures = new Map<string, Promise<string | null>>();

  /**
   * [e]'s store picture as a data URL. The host downloads it like the lists (a view's own image requests failed on
   * macOS: no pictures, only names) and keeps it in …/pets/store/pictures for the store offline. null: no picture,
   * not a PNG / GIF / JPEG / WebP, over 2 MB, or no network and no copy.
   */
  picture(e: StoreEntry): Promise<string | null> {
    const url = e.previewUrl;
    if (!url) return Promise.resolve(null);
    let job = this.pictures.get(url);
    if (!job) {
      job = this.loadPicture(url).catch(() => null);
      this.pictures.set(url, job);
      void job.then((r) => {
        if (r == null) this.pictures.delete(url);
      });
    }
    return job;
  }

  private async loadPicture(url: string): Promise<string | null> {
    const file = path.join(this.dir, 'pictures', createHash('sha256').update(url).digest('hex').slice(0, 40));
    const saved = (): string | null => {
      try {
        return pictureDataUrl(fs.readFileSync(file));
      } catch {
        return null;
      }
    };
    // a picture pinned to a commit never changes: the saved copy is it; a branch link is read again (copy = offline)
    const pinned = /\/[0-9a-f]{40}\//.test(url);
    if (pinned) {
      const s = saved();
      if (s) return s;
    }
    try {
      const res = await fetch(url, { headers: { 'User-Agent': 'AntiGem' }, redirect: 'follow', signal: AbortSignal.timeout(30_000) });
      if (!res.ok) throw new Error(`the server answered ${res.status}`);
      if (Number(res.headers.get('content-length') ?? 0) > MAX_PICTURE) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      if (buf.length > MAX_PICTURE) return null;
      const dataUrl = pictureDataUrl(buf);
      if (!dataUrl) return null;
      try {
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, buf);
      } catch {
        /* shown, just not kept */
      }
      return dataUrl;
    } catch {
      return pinned ? null : saved();
    }
  }

  /** The zip's SHA-256 (progress shown under [key]); over 64 MB stops it. */
  private async download(url: string, to: string, e: StoreEntry, key: string): Promise<string> {
    fs.rmSync(to, { force: true });
    const ac = new AbortController();
    let last = 0;
    try {
      const r = await downloadFile(url, to, {
        signal: ac.signal,
        onProgress: (done, total0) => {
          if (done > PackLimits.ZIP_BYTES) ac.abort(new PackError('pack-size', `${e.name} is over 64 MB`));
          const total = total0 > 0 ? total0 : e.size;
          if (total <= 0) return;
          const p = Math.min(1, Math.max(0, done / total));
          if (p - last < 0.02 && p < 1) return;
          last = p;
          this.busy.set(key, p);
          this.emit();
        },
      });
      return r.sha256;
    } catch (x) {
      fs.rmSync(to, { force: true });
      throw x;
    }
  }
}

/** [b] as a data URL when it is a PNG, GIF, JPEG or WebP picture (by its first bytes), else null. */
export function pictureDataUrl(b: Buffer): string | null {
  const mime =
    b.length > 8 && b.readUInt32BE(0) === 0x89504e47
      ? 'image/png'
      : b.length > 6 && b.toString('latin1', 0, 4) === 'GIF8'
        ? 'image/gif'
        : b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff
          ? 'image/jpeg'
          : b.length > 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP'
            ? 'image/webp'
            : null;
  return mime ? `data:${mime};base64,${b.toString('base64')}` : null;
}
