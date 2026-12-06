// Reading a pack from a zip (port of the app's PackImport.kt): dsh-Go packs (pack.json + sheets, at the root or in one
// folder) and Codex pets (pet.json + one 8-column atlas, converted to schema 1 here). Nothing is extracted by its archive
// path: only pack.json and the sheets it names are copied, each with a size cap that counts real bytes (a lying zip
// header can't get past it).
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { PackError, PackLimits, parsePack, safeSheetName } from '../../../shared/petPack';
import { isObj, javaHash, optArr, optBool, optDouble, optInt, optObj, optString, itemInt, type J } from './util';

/** What a zip held, copied into a folder (pack.json's object + sheets); [origin] "dsh" / "codex". */
export interface Staged {
  json: J;
  origin: string;
  notes: string[];
}

interface ZipEntry {
  name: string;
  isDir: boolean;
  size: number;
  compSize: number;
  method: number;
  flags: number;
  local: number;
}

/** The central directory of a zip held in memory. */
function zipEntries(buf: Buffer): ZipEntry[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65_557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new PackError('archive-invalid', 'not a zip file');
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  if (count === 0xffff || p === 0xffffffff) throw new PackError('archive-invalid', 'ZIP64 archives are not supported');
  const out: ZipEntry[] = [];
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.length || buf.readUInt32LE(p) !== 0x02014b50) throw new PackError('archive-invalid', 'not a zip file');
    const flags = buf.readUInt16LE(p + 8);
    const nameLen = buf.readUInt16LE(p + 28);
    const name = buf.subarray(p + 46, p + 46 + nameLen).toString(flags & 0x800 ? 'utf8' : 'latin1');
    out.push({
      name,
      isDir: name.endsWith('/'),
      flags,
      method: buf.readUInt16LE(p + 10),
      compSize: buf.readUInt32LE(p + 20),
      size: buf.readUInt32LE(p + 24),
      local: buf.readUInt32LE(p + 42),
    });
    p += 46 + nameLen + buf.readUInt16LE(p + 30) + buf.readUInt16LE(p + 32);
  }
  return out;
}

/** An entry's bytes, at most [max] real bytes ([tooBig]: the error then). */
function entryBytes(buf: Buffer, e: ZipEntry, max: number, tooBig: () => PackError): Buffer {
  if (e.flags & 1) throw new PackError('archive-invalid', `${e.name} is encrypted`);
  if (e.local + 30 > buf.length || buf.readUInt32LE(e.local) !== 0x04034b50) throw new PackError('archive-invalid', 'damaged zip');
  const start = e.local + 30 + buf.readUInt16LE(e.local + 26) + buf.readUInt16LE(e.local + 28);
  const raw = buf.subarray(start, Math.min(buf.length, start + e.compSize));
  if (e.method === 0) {
    if (raw.length > max) throw tooBig();
    return Buffer.from(raw);
  }
  if (e.method !== 8) throw new PackError('archive-invalid', `${e.name}: unsupported compression`);
  try {
    return zlib.inflateRawSync(raw, { maxOutputLength: max });
  } catch (x) {
    if (x instanceof RangeError || (x as NodeJS.ErrnoException)?.code === 'ERR_BUFFER_TOO_LARGE') throw tooBig();
    throw new PackError('archive-invalid', `${e.name} is damaged`);
  }
}

/** Reads a dsh-Go pack or a Codex pet from [zipFile] into [into] (pack.json is not written: the caller does). */
export function packFromZip(zipFile: string, into: string): Staged {
  const st = fs.statSync(zipFile);
  if (st.size > PackLimits.ZIP_BYTES) throw new PackError('pack-size', 'the zip is over 64 MB');
  const buf = fs.readFileSync(zipFile);
  const entries = zipEntries(buf);
  if (entries.length > PackLimits.ENTRIES) throw new PackError('archive-entries', `more than ${PackLimits.ENTRIES} files`);
  let declared = 0;
  const files = new Map<string, ZipEntry>();
  for (const e of entries) {
    const n = e.name;
    if (n.startsWith('/') || n.includes('\\') || n.includes('\0') || n.split('/').some((s) => s === '..' || (s === '.' && n !== './'))) {
      throw new PackError('archive-path', n);
    }
    if (e.isDir) continue;
    if (e.size > 0) declared += e.size;
    if (declared > PackLimits.EXPANDED_BYTES) throw new PackError('archive-expanded-size', 'over 96 MB unpacked');
    // macOS adds __MACOSX/ copies: never the pack
    if (n.startsWith('__MACOSX/') || (n.split('/').pop() ?? '').startsWith('._')) continue;
    files.set(n, e);
  }
  const manifests = (name: string) =>
    [...files.keys()].filter((k) => {
      const parts = k.split('/');
      return (parts.length === 1 && parts[0] === name) || (parts.length === 2 && parts[1] === name);
    });
  fs.mkdirSync(into, { recursive: true });
  const copy = (e: ZipEntry, to: string) =>
    fs.writeFileSync(
      to,
      entryBytes(buf, e, PackLimits.SHEET_BYTES, () => new PackError('sheet-size', `${e.name} is over 12 MB`)),
    );
  const readText = (e: ZipEntry) =>
    entryBytes(buf, e, PackLimits.JSON_BYTES, () => new PackError('archive-member-size', `${e.name} is too big`))
      .toString('utf8')
      .replace(/^﻿/, '');

  const packs = manifests('pack.json');
  if (packs.length > 1) throw new PackError('archive-pack-count', 'more than one pack.json');
  if (packs.length === 1) {
    const p = packs[0];
    const prefix = p.slice(0, -'pack.json'.length);
    let json: unknown;
    try {
      json = JSON.parse(readText(files.get(p)!));
    } catch (e) {
      if (e instanceof PackError) throw e;
      throw new PackError('json-invalid', e instanceof Error ? e.message : String(e));
    }
    if (!isObj(json)) throw new PackError('json-invalid', 'not an object');
    const m = parsePack(json); // throws for a broken pack: never falls back to pet.json
    for (const sheet of new Set([...m.animations.values()].map((a) => a.sheet))) {
      const e = files.get(prefix + sheet);
      if (!e) throw new PackError('sheet-missing', sheet);
      copy(e, path.join(into, sheet));
    }
    return { json, origin: 'dsh', notes: [] };
  }
  const pets = manifests('pet.json');
  if (pets.length > 1) throw new PackError('codex-manifest', 'more than one pet.json');
  if (pets.length === 1) {
    const p = pets[0];
    let meta: unknown;
    try {
      meta = JSON.parse(readText(files.get(p)!));
    } catch (e) {
      if (e instanceof PackError) throw e;
      throw new PackError('codex-metadata', e instanceof Error ? e.message : String(e));
    }
    if (!isObj(meta)) throw new PackError('codex-metadata', 'not an object');
    const prefix = p.slice(0, -'pet.json'.length);
    return codex(meta, (name) => files.get(prefix + name), copy, into);
  }
  throw new PackError('archive-no-pack', 'no pack.json (or Codex pet.json) at the top of the zip or in one folder');
}

// ------------------------------------------------------------------------------------------ Codex pets

interface Track {
  frames: [number, number][];
  loop: boolean;
}
const duration = (t: Track) => t.frames.reduce((s, f) => s + f[1], 0);

function defaultTracks(): Map<string, Track> {
  const row = (r: number, count: number, ms: number, lastMs: number): Track => ({
    frames: Array.from({ length: count }, (_, c) => [r * 8 + c, c === count - 1 ? lastMs : ms] as [number, number]),
    loop: true,
  });
  return new Map<string, Track>([
    [
      'idle',
      {
        frames: [
          [0, 1680],
          [1, 660],
          [2, 660],
          [3, 840],
          [4, 840],
          [5, 1920],
        ],
        loop: true,
      },
    ],
    ['running-right', row(1, 8, 120, 220)],
    ['running-left', row(2, 8, 120, 220)],
    ['waving', row(3, 4, 140, 280)],
    ['jumping', row(4, 5, 140, 280)],
    ['failed', row(5, 8, 140, 240)],
    ['waiting', row(6, 6, 150, 260)],
    ['running', row(7, 6, 120, 220)],
    ['review', row(8, 6, 150, 280)],
  ]);
}

/**
 * Codex CLI pet.json (spriteVersionNumber 1: 1536×1872, 8×9 cells of 192×208; 2: 1536×2288, 8×11) → schema 1, bound
 * to the pet's states as dsh-Go does (thinking/notification → waiting, working → running, attention → review...).
 */
function codex(meta: J, find: (name: string) => ZipEntry | undefined, copy: (e: ZipEntry, to: string) => void, into: string): Staged {
  const version = optInt(meta, 'spriteVersionNumber', 1);
  if (version !== 1 && version !== 2) throw new PackError('codex-version', `spriteVersionNumber ${version}`);
  const sheetName = optString(meta, 'spritesheetPath').trim() || 'spritesheet.webp';
  if (!safeSheetName(sheetName)) throw new PackError('codex-sheet-name', sheetName);
  const e = find(sheetName);
  if (!e) throw new PackError('sheet-missing', sheetName);
  copy(e, path.join(into, sheetName));
  const atlasH = version === 1 ? 1872 : 2288;
  let fw = 192;
  let fh = 208;
  let cols = 8;
  let rows = version === 1 ? 9 : 11;
  const f = optObj(meta, 'frame');
  if (f) {
    if (version === 2) throw new PackError('codex-frame-version', 'frame');
    fw = optInt(f, 'width', fw);
    fh = optInt(f, 'height', fh);
    cols = optInt(f, 'columns', cols);
    rows = optInt(f, 'rows', rows);
    if (fw <= 0 || fh <= 0 || cols <= 0 || rows <= 0 || fw * cols !== 1536 || fh * rows !== atlasH) throw new PackError('codex-frame', 'frame');
  }
  const tracks = defaultTracks();
  const aj = optObj(meta, 'animations');
  if (aj) {
    if (version === 2 && Object.keys(aj).length > 0) throw new PackError('codex-animations-version', 'animations');
    for (const name of Object.keys(aj)) {
      const a = optObj(aj, name);
      if (!a) throw new PackError('codex-animation', name);
      const fr = optArr(a, 'frames');
      if (!fr) throw new PackError('codex-animation', name);
      const fps = optDouble(a, 'fps', 8);
      if (fr.length === 0 || fps <= 0 || fps > 60) throw new PackError('codex-animation', name);
      const ms = Math.max(1, Math.round(1000 / fps));
      const list = fr.map((v): [number, number] => {
        const i = itemInt(v, -1);
        if (i < 0 || i >= cols * rows) throw new PackError('codex-frame-index', name);
        return [i, ms];
      });
      tracks.set(name, { frames: list, loop: optBool(a, 'loop', true) });
    }
  }
  for (const [n, t] of tracks) if (t.frames.some((x) => x[0] >= cols * rows)) throw new PackError('codex-frame-index', n);
  const id = optString(meta, 'id').trim() || `codex-${(javaHash(JSON.stringify(meta)) >>> 0).toString(16)}`;
  const anim = (t: Track) => ({
    sheet: sheetName,
    frameW: fw,
    frameH: fh,
    cols,
    box: { x: 0, y: 0, w: fw, h: fh },
    loop: t.loop,
    frames: t.frames.map(([i, ms]) => ({ i, ms })),
  });
  const anims: J = {};
  for (const [n, t] of tracks) anims[n] = anim(t);
  anims['ag-sleep'] = anim({ frames: [[tracks.get('idle')!.frames[0][0], 1000]], loop: true });
  const json: J = { schema: 1, id, name: optString(meta, 'displayName').trim() || id };
  for (const k of ['author', 'license', 'source']) {
    const v = optString(meta, k);
    if (v.trim()) json[k] = v;
  }
  const desc = optString(meta, 'description');
  if (desc.trim()) json.description = desc;
  Object.assign(json, {
    pixelArt: false,
    scale: 1,
    canvas: { w: fw, h: fh },
    anchor: { x: Math.trunc(fw / 2), baseline: fh },
    contentBox: { x: 0, y: 0, w: fw, h: fh },
    animations: anims,
    states: {
      idle: ['idle'],
      thinking: ['waiting'],
      working: ['running'],
      juggling: ['running'],
      notification: ['waiting'],
      attention: ['review'],
      error: ['failed'],
      sweeping: ['running'],
      carrying: ['running'],
      sleeping: ['ag-sleep'],
      waking: ['jumping'],
    },
    reactions: { tapLeft: 'waving', tapRight: 'waving', tickle: 'jumping', drag: 'running-right' },
    roam: { anim: 'running-right', faces: 'right' },
    timings: { playMs: Object.fromEntries([...tracks].map(([n, t]) => [n, duration(t)])) },
    antigem: {
      version: 1,
      moves: { wave: 'waving', hop: 'jumping', dance: 'jumping', dizzy: 'failed', special: 'review' },
      // Codex pictures have no ground shadow of their own
      motion: { shadow: 0.7, squash: 0.4, tilt: 0.6 },
    },
    codexImport: { spriteVersionNumber: version, sourceSheet: sheetName },
  });
  return { json, origin: 'codex', notes: [`Converted from a Codex pet (sprite version ${version}).`] };
}
