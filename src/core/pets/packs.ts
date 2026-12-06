// The picture pets on this computer (port of the app's PetPacks.kt): ~/.antigem/pets/packs/<id>/ holds pack.json, its
// sheets and a small meta.json (origin, importedAt, notes, where the Pet Store had it). The phone also bakes atlas
// pages; the views here draw the sheets as they are, so a pack is ready as soon as it is copied in. One import at a
// time: a pack is put together in a dot folder next to the others and swapped in with a rename.
import fs from 'node:fs';
import path from 'node:path';
import type { PetPackInfo } from '../../../shared/protocol';
import { PackError, PackLimits, PackStates, parsePack, parsePackText, type PackManifest } from '../../../shared/petPack';
import { zipFiles } from '../plugins/zip';
import { imageInfo, IMAGE_MIME } from './codec/size';
import { packFromZip } from './import';
import { dirBytes, isObj, nanoName, safeId, SerialQueue, type J } from './util';

export interface ImportResult {
  info: PetPackInfo;
  warnings: string[];
  replaced: boolean;
}

/** Where the Pet Store had a pack (meta.json "store"). */
export interface StoreOrigin {
  source: string;
  entry: string;
  version: string;
  sha256: string;
}

export class PetPacks {
  private list: PetPackInfo[] = [];
  private listeners = new Set<(packs: PetPackInfo[]) => void>();
  private queue = new SerialQueue();
  private watcher: fs.FSWatcher | null = null;
  private watchTimer: NodeJS.Timeout | null = null;

  /** [root]: the packs folder (…/pets/packs). */
  constructor(readonly root: string) {
    try {
      fs.mkdirSync(root, { recursive: true });
    } catch {
      /* not writable: no packs, imports say why */
    }
    removeLeftovers(root, /^\.(import|old)-/);
    this.refresh();
  }

  packs(): PetPackInfo[] {
    return this.list;
  }

  info(id: string): PetPackInfo | undefined {
    return this.list.find((p) => p.id === id);
  }

  /** Called with the new list on every change (import, pet_mcp, store install, delete, another window's change). */
  onChange(fn: (packs: PetPackInfo[]) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** The folder of pack [id] (it may not exist). Ids are safe names, anything else is refused. */
  dirOf(id: string): string {
    if (!id || id !== safeId(id)) throw new PackError('not-found', `no pack "${id}"`);
    return path.join(this.root, id);
  }

  /**
   * Follows the folder for changes made by another VS Code window (which may serve pet_mcp): pack folders are only
   * ever renamed in or removed, so watching the folder itself is enough.
   */
  watch() {
    if (this.watcher) return;
    try {
      this.watcher = fs.watch(this.root, () => {
        if (this.watchTimer) clearTimeout(this.watchTimer);
        this.watchTimer = setTimeout(() => {
          this.watchTimer = null;
          this.refresh();
        }, 300);
      });
      this.watcher.on('error', () => this.unwatch());
    } catch {
      this.watcher = null;
    }
  }

  unwatch() {
    this.watcher?.close();
    this.watcher = null;
    if (this.watchTimer) clearTimeout(this.watchTimer);
    this.watchTimer = null;
  }

  // ------------------------------------------------------------------------------------------------ listing

  /** Reads the folder again; listeners hear about it only when something changed. */
  refresh() {
    let names: string[] = [];
    try {
      names = fs
        .readdirSync(this.root, { withFileTypes: true })
        .filter((d) => d.isDirectory() && !d.name.startsWith('.'))
        .map((d) => d.name);
    } catch {
      /* gone: no packs */
    }
    const list = names
      .map((n) => {
        try {
          return this.infoOf(n);
        } catch {
          return null;
        }
      })
      .filter((p): p is PetPackInfo => !!p)
      .sort((a, b) => a.importedAt - b.importedAt);
    const changed = JSON.stringify(list) !== JSON.stringify(this.list);
    this.list = list;
    if (changed) this.emit();
  }

  private emit() {
    for (const fn of this.listeners) {
      try {
        fn(this.list);
      } catch {
        /* a listener's problem */
      }
    }
  }

  private infoOf(id: string): PetPackInfo | null {
    const dir = path.join(this.root, id);
    const src = path.join(dir, 'pack.json');
    if (!fs.existsSync(src)) return null;
    const text = fs.readFileSync(src, 'utf8');
    const m = parsePackText(text);
    let meta: J | null = null;
    try {
      const v = JSON.parse(fs.readFileSync(path.join(dir, 'meta.json'), 'utf8'));
      meta = isObj(v) ? v : null;
    } catch {
      meta = null;
    }
    let raw: J | null = null;
    try {
      raw = JSON.parse(text);
    } catch {
      raw = null;
    }
    const store = meta && isObj(meta.store) ? (meta.store as J) : null;
    const importedAt = typeof meta?.importedAt === 'number' ? meta.importedAt : Math.round(fs.statSync(dir).mtimeMs);
    return {
      id,
      name: m.name,
      author: m.author,
      license: m.license,
      source: m.source,
      about: m.ext.about || (typeof raw?.description === 'string' ? raw.description.slice(0, 400) : ''),
      emoji: m.ext.emoji,
      tag: m.ext.tag,
      pixelArt: m.pixelArt,
      animations: m.animations.size,
      frames: [...m.animations.values()].reduce((s, a) => s + a.frames.length, 0),
      diskBytes: dirBytes(dir),
      states: PackStates.ALL.filter((s) => (m.states.get(s)?.length ?? 0) > 0),
      reactions: PackStates.REACTIONS.filter((r) => (m.reactions.get(r)?.length ?? 0) > 0),
      warnings: Array.isArray(meta?.warnings) ? (meta.warnings as unknown[]).map((w) => String(w)) : [],
      origin: typeof meta?.origin === 'string' ? meta.origin : 'zip',
      importedAt,
      looks: m.ext.looks.map((l) => l.name),
      specialName: m.ext.specialName,
      treat: m.ext.treat,
      storeSource: typeof store?.source === 'string' ? store.source : '',
      storeVersion: typeof store?.version === 'string' ? store.version : '',
      storeSha: typeof store?.sha256 === 'string' ? store.sha256 : '',
      // every change writes a new meta.json with a new importedAt
      version: importedAt,
    };
  }

  // ------------------------------------------------------------------------------------------------ reading

  /** The pack.json object (to read or change), or null. */
  sourceJson(id: string): J | null {
    try {
      const v = JSON.parse(fs.readFileSync(path.join(this.dirOf(id), 'pack.json'), 'utf8'));
      return isObj(v) ? v : null;
    } catch {
      return null;
    }
  }

  manifest(id: string): PackManifest | null {
    try {
      return parsePackText(fs.readFileSync(path.join(this.dirOf(id), 'pack.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  /** What a view needs to draw pack [id]: pack.json's text and every sheet as a data URL. */
  files(id: string): { version: number; packJson: string; sheets: Record<string, string> } {
    const dir = this.dirOf(id);
    const info = this.info(id);
    const packJson = fs.readFileSync(path.join(dir, 'pack.json'), 'utf8');
    const m = parsePackText(packJson);
    const sheets: Record<string, string> = {};
    for (const sheet of new Set([...m.animations.values()].map((a) => a.sheet))) {
      const f = path.join(dir, sheet);
      if (!fs.existsSync(f)) continue;
      const data = fs.readFileSync(f);
      const mime = IMAGE_MIME[imageInfo(data)?.format ?? (sheet.toLowerCase().endsWith('.webp') ? 'webp' : 'png')];
      sheets[sheet] = `data:${mime};base64,${data.toString('base64')}`;
    }
    return { version: info?.version ?? 0, packJson, sheets };
  }

  /** Every sheet's decoded size (what drawing the whole pack takes in memory). */
  sheetBytes(id: string): number {
    const m = this.manifest(id);
    if (!m) return 0;
    let n = 0;
    for (const sheet of new Set([...m.animations.values()].map((a) => a.sheet))) {
      try {
        const head = Buffer.alloc(4096);
        const fd = fs.openSync(path.join(this.dirOf(id), sheet), 'r');
        const got = fs.readSync(fd, head, 0, head.length, 0);
        fs.closeSync(fd);
        const i = imageInfo(head.subarray(0, got));
        if (i) n += i.width * i.height * 4;
      } catch {
        /* missing sheet */
      }
    }
    return n;
  }

  // ------------------------------------------------------------------------------------------------ import

  /** Imports a zip (dsh-Go pack or Codex pet). Throws [PackError] with what is wrong. */
  importZip(zipFile: string, origin?: string, store?: StoreOrigin): Promise<ImportResult> {
    return this.queue.run(() => {
      const staging = path.join(this.root, `.import-${nanoName()}`);
      try {
        const staged = packFromZip(zipFile, staging);
        return this.installLocked(staging, staged.json, origin ?? staged.origin, staged.notes, store);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    });
  }

  /** Installs a folder made by pet_mcp ([sourceDir]: the sheets; [json]: pack.json). */
  importFolder(sourceDir: string, json: J, origin: string): Promise<ImportResult> {
    return this.queue.run(() => {
      const staging = path.join(this.root, `.import-${nanoName()}`);
      try {
        fs.mkdirSync(staging, { recursive: true });
        const m = parsePack(json);
        for (const sheet of new Set([...m.animations.values()].map((a) => a.sheet))) {
          const f = path.join(sourceDir, sheet);
          if (!fs.existsSync(f)) throw new PackError('sheet-missing', sheet);
          fs.copyFileSync(f, path.join(staging, sheet));
        }
        return this.installLocked(staging, json, origin, []);
      } finally {
        fs.rmSync(staging, { recursive: true, force: true });
      }
    });
  }

  /** [staging] holds the sheets; checks them, writes pack.json and meta.json, then swaps the folder in. */
  private installLocked(staging: string, json0: J, origin: string, notes: string[], store?: StoreOrigin): ImportResult {
    const id = safeId(typeof json0.id === 'string' ? json0.id : String(json0.id ?? ''));
    const json: J = { ...JSON.parse(JSON.stringify(json0)), id };
    const text = JSON.stringify(json, null, 2);
    if (Buffer.byteLength(text) > PackLimits.JSON_BYTES) throw new PackError('pack-size', 'pack.json is over 512 KB');
    const m = parsePack(json);
    const sheetWarnings = checkSheets(staging, m);
    fs.writeFileSync(path.join(staging, 'pack.json'), text);
    const warnings = [...notes, ...m.warnings, ...sheetWarnings];
    fs.writeFileSync(
      path.join(staging, 'meta.json'),
      JSON.stringify({ origin, importedAt: Date.now(), warnings, ...(store ? { store } : {}) }),
    );
    const target = path.join(this.root, id);
    const replaced = fs.existsSync(target);
    const old = path.join(this.root, `.old-${nanoName()}`);
    if (replaced) {
      try {
        fs.renameSync(target, old);
      } catch {
        fs.rmSync(target, { recursive: true, force: true });
      }
    }
    try {
      fs.renameSync(staging, target);
    } catch (e) {
      // put the old one back rather than lose it
      if (fs.existsSync(old) && !fs.existsSync(target)) fs.renameSync(old, target);
      throw new PackError('storage', `could not save the pack (${e instanceof Error ? e.message : String(e)})`);
    }
    fs.rmSync(old, { recursive: true, force: true });
    const info = this.infoOf(id);
    if (!info) throw new PackError('storage', 'the pack could not be read back');
    this.list = [...this.list.filter((p) => p.id !== id), info].sort((a, b) => a.importedAt - b.importedAt);
    this.emit();
    return { info, warnings, replaced };
  }

  // ------------------------------------------------------------------------------------------------ export / delete

  /** The pack as a zip anyone can import (here, on the phone or in dsh-Go): pack.json and its sheets. */
  exportZip(id: string): Buffer {
    const dir = this.dirOf(id);
    const jsonFile = path.join(dir, 'pack.json');
    if (!fs.existsSync(jsonFile)) throw new PackError('not-found', `no pack "${id}"`);
    const text = fs.readFileSync(jsonFile);
    const m = parsePackText(text.toString('utf8'));
    const files = [{ name: 'pack.json', data: text }];
    for (const sheet of new Set([...m.animations.values()].map((a) => a.sheet))) {
      const f = path.join(dir, sheet);
      if (fs.existsSync(f)) files.push({ name: sheet, data: fs.readFileSync(f) });
    }
    return zipFiles(files);
  }

  delete(id: string): Promise<boolean> {
    return this.queue.run(() => {
      let dir: string;
      try {
        dir = this.dirOf(id);
      } catch {
        return false;
      }
      if (!fs.existsSync(dir)) return false;
      // renamed away first, so a reader never sees half a pack
      const gone = path.join(this.root, `.old-${nanoName()}`);
      try {
        fs.renameSync(dir, gone);
      } catch {
        fs.rmSync(dir, { recursive: true, force: true });
      }
      fs.rmSync(gone, { recursive: true, force: true });
      this.list = this.list.filter((p) => p.id !== id);
      this.emit();
      return true;
    });
  }
}

/**
 * What the phone's bake checks about the sheets, from their headers: present, a PNG or WebP, at most 4096 px a side
 * and 24 MB decoded (errors); cells outside their sheet are warnings (they draw empty).
 */
export function checkSheets(dir: string, m: PackManifest): string[] {
  const warnings: string[] = [];
  const sizes = new Map<string, { width: number; height: number }>();
  for (const sheet of new Set([...m.animations.values()].map((a) => a.sheet))) {
    const f = path.join(dir, sheet);
    if (!fs.existsSync(f)) throw new PackError('sheet-missing', sheet);
    const size = fs.statSync(f).size;
    if (size > PackLimits.SHEET_BYTES) throw new PackError('sheet-size', `${sheet} is over 12 MB`);
    const head = Buffer.alloc(Math.min(size, 64 * 1024));
    const fd = fs.openSync(f, 'r');
    try {
      fs.readSync(fd, head, 0, head.length, 0);
    } finally {
      fs.closeSync(fd);
    }
    const info = imageInfo(head);
    if (!info || (info.format !== 'png' && info.format !== 'webp') || info.width <= 0 || info.height <= 0) {
      throw new PackError('png-invalid', `${sheet} is not a PNG or WebP picture`);
    }
    if (info.width > PackLimits.SHEET_SIDE || info.height > PackLimits.SHEET_SIDE) throw new PackError('sheet-size', `${sheet} is over 4096 px on a side`);
    if (info.width * info.height * 4 > PackLimits.SHEET_DECODED) throw new PackError('sheet-size', `${sheet} is too big decoded`);
    sizes.set(sheet, info);
  }
  for (const a of m.animations.values()) {
    const s = sizes.get(a.sheet)!;
    for (const cell of new Set(a.frames.map((f) => f.cell))) {
      const cx = (cell % a.cols) * a.frameW;
      const cy = Math.floor(cell / a.cols) * a.frameH;
      if (cx + a.frameW > s.width || cy + a.frameH > s.height) warnings.push(`${a.name}: cell ${cell} is outside ${a.sheet} (drawn empty)`);
    }
  }
  return warnings;
}

/** Work folders a stopped VS Code left behind (older than 10 minutes: another window may be using a new one). */
export function removeLeftovers(dir: string, name: RegExp) {
  let list: fs.Dirent[];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of list) {
    if (!name.test(e.name)) continue;
    const p = path.join(dir, e.name);
    try {
      if (Date.now() - fs.statSync(p).mtimeMs > 10 * 60_000) fs.rmSync(p, { recursive: true, force: true });
    } catch {
      /* gone already */
    }
  }
}
