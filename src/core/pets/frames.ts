// Pictures for packs made by a model through pet_mcp (port of the app's PackFrames.kt): pixel-art text grids, SVG,
// PNG frames, a sprite sheet to cut, an animated GIF or APNG. buildPack turns them into a normal schema-1 pack (one
// sheet per animation, identical frames stored once), so what a model makes opens on the phone and in dsh-Go too, and
// goes through the same checks as any import. Node can't draw SVG (nor decode WebP / JPEG): those go to an open
// AntiGem view, which draws them and sends a PNG back.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { PackError, PackLimits, PackStates, boxJson, type PBox } from '../../../shared/petPack';
import { decodeApng } from './codec/apng';
import { decodeGif, type DecodedFrames } from './codec/gif';
import { blit, createRgba, opaqueBounds, pixelKey, type Rgba } from './codec/image';
import { decodePng, encodePng } from './codec/png';
import { imageInfo, IMAGE_MIME } from './codec/size';
import { clamp, copyJson, has, isObj, itemInt, itemString, nanoName, num, optArr, optBool, optDouble, optInt, optObj, optString, type J } from './util';

/** What the host gives the builder: an open view that draws SVG (and pictures Node can't decode) to RGBA. */
export interface FrameContext {
  rasterize?(svg: string, width: number, height: number): Promise<Rgba>;
}

export interface Frames {
  images: Rgba[];
  ms: number[];
  /** Picture px per art px. */
  scale: number;
}

const MAX_FRAMES = 256;
const MAX_SIDE = 1024;

// ------------------------------------------------------------------------------------------ sources

/** Reads a path on this computer, a file:// / http(s) link or a data: URI (at most [max] bytes). */
export async function sourceBytes(src: string, max = 24 * 1024 * 1024): Promise<Buffer> {
  const s = src.trim();
  if (s.startsWith('data:')) {
    const comma = s.indexOf(',');
    if (comma < 0 || !s.slice(0, comma).includes('base64')) throw new PackError('source', 'a data: URI must be base64');
    const b = Buffer.from(s.slice(comma + 1), 'base64');
    if (b.length > max) throw new PackError('source', 'too big');
    return b;
  }
  if (s.startsWith('http://') || s.startsWith('https://')) {
    let res: Response;
    try {
      res = await fetch(s, { redirect: 'follow', headers: { 'User-Agent': 'AntiGem' }, signal: AbortSignal.timeout(45_000) });
    } catch (e) {
      throw new PackError('source', `could not download ${s} (${e instanceof Error ? e.message : String(e)})`);
    }
    if (res.status < 200 || res.status > 299) throw new PackError('source', `HTTP ${res.status} for ${s}`);
    const parts: Buffer[] = [];
    let total = 0;
    const reader = res.body?.getReader();
    if (reader)
      for (;;) {
        const r = await reader.read();
        if (r.done) break;
        total += r.value.length;
        if (total > max) {
          void reader.cancel();
          throw new PackError('archive-member-size', `${s} is too big`);
        }
        parts.push(Buffer.from(r.value));
      }
    return Buffer.concat(parts);
  }
  const f = localPath(s);
  if (!f) throw new PackError('source', `give an absolute path on this computer, an http(s) link or a data: URI (got "${s.slice(0, 60)}")`);
  let st: fs.Stats;
  try {
    st = fs.statSync(f);
  } catch {
    throw new PackError('source', `no file at ${s}`);
  }
  if (!st.isFile()) throw new PackError('source', `no file at ${s}`);
  if (st.size > max) throw new PackError('source', `${s} is too big`);
  try {
    return fs.readFileSync(f);
  } catch {
    throw new PackError('source', `AntiGem can't read ${s}`);
  }
}

/** An absolute path, file:// link or ~/ path as a path; null when it is none of these. */
function localPath(s: string): string | null {
  if (s.startsWith('file://')) {
    try {
      return fileURLToPath(s);
    } catch {
      return null;
    }
  }
  if (s === '~' || s.startsWith('~/')) return path.join(os.homedir(), s.slice(1));
  return path.isAbsolute(s) ? s : null;
}

/** A local file for [src] ([temp]: written here, delete it after). */
export async function sourceFile(src: string, max: number, suffix: string, tmpDir: string): Promise<{ file: string; temp: boolean }> {
  const f = localPath(src.trim());
  if (f && !src.trim().startsWith('data:')) {
    if (!fs.existsSync(f) || !fs.statSync(f).isFile()) throw new PackError('source', `no file at ${src.trim()}`);
    return { file: f, temp: false };
  }
  const b = await sourceBytes(src, max);
  fs.mkdirSync(tmpDir, { recursive: true });
  const t = path.join(tmpDir, `pet-src-${nanoName()}${suffix}`);
  fs.writeFileSync(t, b);
  return { file: t, temp: true };
}

// ------------------------------------------------------------------------------------------ frames

const strings = (v: unknown): string[] => (typeof v === 'string' ? [v] : Array.isArray(v) ? v.map(itemString).filter((x) => x.trim() !== '') : []);

/** The frames one animation spec describes (see pet_format). */
export async function framesOf(name: string, a: J, shared: J, ctx: FrameContext): Promise<Frames> {
  const fps = clamp(optDouble(a, 'fps', optDouble(shared, 'fps', 8)), 0.5, 60);
  const defMs = Math.max(16, Math.trunc(1000 / fps));
  const msList = (n: number, own: number[] | null): number[] => {
    const arr = optArr(a, 'ms');
    if (arr) return Array.from({ length: n }, (_, i) => clamp(itemInt(arr[Math.min(i, arr.length - 1)], defMs), 16, 60_000));
    if (has(a, 'ms')) return Array.from({ length: n }, () => clamp(optInt(a, 'ms', defMs), 16, 60_000));
    return own ?? Array.from({ length: n }, () => defMs);
  };
  const ownScale = () => clamp(optInt(a, 'scale', 1), 1, 64);
  let frames: Frames;
  if (has(a, 'pixels')) {
    const p = optObj(a, 'pixels');
    if (!p) throw new PackError('frames', `${name}.pixels must be an object`);
    const imgs = pixels(name, p, shared);
    frames = { images: imgs, ms: msList(imgs.length, null), scale: 1 };
  } else if (has(a, 'svg')) {
    const list = strings(a.svg);
    const w = optInt(a, 'width', optInt(shared, 'width', 0));
    const h = optInt(a, 'height', optInt(shared, 'height', 0));
    const scale = clamp(optInt(a, 'scale', optInt(shared, 'scale', 4)), 1, 16);
    if (w <= 0 || h <= 0) throw new PackError('frames', `${name}: svg frames need width and height (art px)`);
    const imgs: Rgba[] = [];
    for (const s of list) imgs.push(await svgFrame(s, w * scale, h * scale, ctx));
    frames = { images: imgs, ms: msList(imgs.length, null), scale };
  } else if (has(a, 'gif')) {
    const d = decoded(name, decodeGif, await sourceBytes(optString(a, 'gif')));
    frames = { images: d.frames, ms: msList(d.frames.length, d.delays), scale: ownScale() };
  } else if (has(a, 'apng')) {
    const d = decoded(name, decodeApng, await sourceBytes(optString(a, 'apng')));
    frames = { images: d.frames, ms: msList(d.frames.length, d.delays), scale: ownScale() };
  } else if (has(a, 'sheet')) {
    const sh = optObj(a, 'sheet');
    if (!sh) throw new PackError('frames', `${name}.sheet must be an object`);
    const img = await picture(name, await sourceBytes(optString(sh, 'src')), ctx);
    const fw = optInt(sh, 'frameW', 0);
    const fh = optInt(sh, 'frameH', 0);
    if (fw <= 0 || fh <= 0) throw new PackError('frames', `${name}.sheet needs frameW and frameH`);
    const cols = Math.max(1, optInt(sh, 'cols', Math.max(1, Math.floor(img.width / fw))));
    const count = clamp(optInt(sh, 'count', cols * Math.floor(img.height / fh)), 1, MAX_FRAMES);
    const imgs: Rgba[] = [];
    for (let i = 0; i < count; i++) {
      const x = (i % cols) * fw;
      const y = Math.floor(i / cols) * fh;
      if (x + fw > img.width || y + fh > img.height) continue;
      const cell = createRgba(fw, fh);
      blit(cell, img, -x, -y, 'src');
      imgs.push(cell);
    }
    frames = { images: imgs, ms: msList(imgs.length, null), scale: ownScale() };
  } else if (has(a, 'png') || has(a, 'images') || has(a, 'image')) {
    const list = strings(a.png ?? a.images ?? a.image);
    const imgs: Rgba[] = [];
    for (const s of list) imgs.push(await picture(name, await sourceBytes(s), ctx));
    frames = { images: imgs, ms: msList(imgs.length, null), scale: ownScale() };
  } else {
    throw new PackError('frames', `${name}: give pixels, svg, png, sheet, gif or apng`);
  }
  if (!frames.images.length) throw new PackError('frames', `${name} has no frames`);
  if (frames.images.length > MAX_FRAMES) throw new PackError('frames', `${name} has more than ${MAX_FRAMES} frames`);
  // a frame order may repeat or bounce frames ("order": [0,1,2,1])
  const order = optArr(a, 'order');
  if (order && order.length) {
    const idx = order.map((v) => clamp(itemInt(v, 0), 0, frames.images.length - 1));
    return { images: idx.map((i) => frames.images[i]), ms: msList(idx.length, idx.map((i) => frames.ms[i])), scale: frames.scale };
  }
  return frames;
}

/** An animated picture decoded; its errors name the animation. */
function decoded(name: string, decode: (b: Buffer) => DecodedFrames, b: Buffer): DecodedFrames {
  try {
    return decode(b);
  } catch (e) {
    throw new PackError('frames', `${name}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** One picture: PNG (and GIF's first frame) here; WebP and JPEG drawn by a view. */
async function picture(name: string, b: Buffer, ctx: FrameContext): Promise<Rgba> {
  const info = imageInfo(b);
  if (!info || info.width <= 0 || info.height <= 0) throw new PackError('frames', `${name}: not a picture AntiGem can open (PNG, GIF, WebP or JPEG)`);
  if (info.width > PackLimits.SHEET_SIDE || info.height > PackLimits.SHEET_SIDE) throw new PackError('frames', `${name}: picture over 4096 px`);
  try {
    if (info.format === 'png') return decodePng(b, { maxSide: PackLimits.SHEET_SIDE });
    if (info.format === 'gif') return decodeGif(b, { maxSide: PackLimits.SHEET_SIDE }).frames[0];
  } catch (e) {
    throw new PackError('frames', `${name}: could not decode a picture (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!ctx.rasterize) throw new PackError('frames', `${name}: ${info.format.toUpperCase()} pictures need an open AntiGem view to be read; send PNG instead`);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="${info.width}" height="${info.height}" viewBox="0 0 ${info.width} ${info.height}">` +
    `<image width="${info.width}" height="${info.height}" href="data:${IMAGE_MIME[info.format]};base64,${b.toString('base64')}" style="image-rendering:pixelated"/></svg>`;
  return ctx.rasterize(svg, info.width, info.height);
}

// ---------------------------------------------------------------------------------------- pixel text

/**
 * {"palette": {"a": "#ff8800", "b": "#000000aa"}, "frames": [["..aa..", ".abba."], ...]}: one character per pixel;
 * "." and " " are see-through unless the palette says otherwise. The palette may be given once for the whole pack.
 */
function pixels(name: string, p: J, shared: J): Rgba[] {
  const pal = new Map<string, number[]>([
    ['.', [0, 0, 0, 0]],
    [' ', [0, 0, 0, 0]],
  ]);
  for (const src of [optObj(shared, 'palette'), optObj(p, 'palette')]) {
    if (!src) continue;
    for (const k of Object.keys(src)) {
      if ([...k].length !== 1 || k.length !== 1) throw new PackError('frames', `palette keys are single characters (got "${k}")`);
      const c = color(itemString(src[k]));
      if (!c) throw new PackError('frames', `palette "${k}": not a colour (#rgb, #rrggbb or #rrggbbaa)`);
      pal.set(k, c);
    }
  }
  const fr = optArr(p, 'frames');
  if (!fr) throw new PackError('frames', `${name}.pixels.frames`);
  const out: Rgba[] = [];
  let w0 = -1;
  let h0 = -1;
  fr.forEach((rows0, i) => {
    if (!Array.isArray(rows0)) throw new PackError('frames', `${name}.pixels.frames[${i}] must be an array of rows`);
    const rows = rows0.map(itemString);
    const h = rows.length;
    const w = rows.reduce((m, r) => Math.max(m, r.length), 0);
    if (w === 0 || h === 0) throw new PackError('frames', `${name} frame ${i} is empty`);
    if (w > MAX_SIDE || h > MAX_SIDE) throw new PackError('frames', `${name} frame ${i} is over ${MAX_SIDE} px`);
    if (w0 >= 0 && (w !== w0 || h !== h0)) throw new PackError('frames', `${name}: every frame must be ${w0}×${h0} (frame ${i} is ${w}×${h})`);
    w0 = w;
    h0 = h;
    const img = createRgba(w, h);
    rows.forEach((row, y) => {
      for (let x = 0; x < row.length; x++) {
        const c = pal.get(row[x]);
        if (!c) throw new PackError('frames', `${name} frame ${i}: "${row[x]}" is not in the palette`);
        img.data.set(c, (y * w + x) * 4);
      }
    });
    out.push(img);
  });
  return out;
}

/** #rgb, #rgba, #rrggbb, #rrggbbaa (CSS order) or "transparent" → [r, g, b, a]. */
export function color(v: string): number[] | null {
  const s = v.trim().toLowerCase();
  if (s === 'transparent' || s === 'none') return [0, 0, 0, 0];
  const h = s.replace(/^#/, '');
  if (!/^[0-9a-f]*$/.test(h)) return null;
  let full: string;
  if (h.length === 3) full = [...h].map((c) => c + c).join('') + 'ff';
  else if (h.length === 4) full = [...h].map((c) => c + c).join('');
  else if (h.length === 6) full = h + 'ff';
  else if (h.length === 8) full = h;
  else return null;
  return [0, 2, 4, 6].map((i) => parseInt(full.slice(i, i + 2), 16));
}

// ---------------------------------------------------------------------------------------- SVG

async function svgFrame(src: string, w: number, h: number, ctx: FrameContext): Promise<Rgba> {
  if (w > MAX_SIDE * 2 || h > MAX_SIDE * 2) throw new PackError('frames', `svg frames are over ${MAX_SIDE * 2} px (lower scale)`);
  const text = src.trimStart().startsWith('<') ? src : (await sourceBytes(src, 4 * 1024 * 1024)).toString('utf8');
  if (!ctx.rasterize) throw new PackError('frames', 'SVG frames need an open AntiGem view to be drawn: open AntiGem, or send PNG frames or pixel text');
  const img = await ctx.rasterize(fitSvg(text, w, h), w, h);
  if (img.width !== w || img.height !== h) {
    // the view drew another size: placed centred on the asked one
    const out = createRgba(w, h);
    blit(out, img, Math.trunc((w - img.width) / 2), Math.trunc((h - img.height) / 2), 'src');
    return out;
  }
  return img;
}

/**
 * The root <svg> sized to [w]×[h] and fitted into it (as the app's SVG loader does): an SVG with only width / height
 * gets them as its viewBox first, so it scales instead of being cut.
 */
export function fitSvg(text: string, w: number, h: number): string {
  const m = /<svg\b[^>]*>/i.exec(text);
  if (!m) return text;
  let tag = m[0];
  const attr = (n: string) => new RegExp(`\\s${n}\\s*=\\s*("([^"]*)"|'([^']*)')`, 'i').exec(tag);
  const val = (n: string) => {
    const a = attr(n);
    return a ? (a[2] ?? a[3] ?? '') : null;
  };
  const ow = parseFloat(val('width') ?? '');
  const oh = parseFloat(val('height') ?? '');
  if (val('viewBox') == null && ow > 0 && oh > 0) tag = tag.replace(/^<svg\b/i, `<svg viewBox="0 0 ${ow} ${oh}"`);
  for (const n of ['width', 'height']) {
    const a = attr(n);
    if (a) tag = tag.replace(a[0], '');
  }
  tag = tag.replace(/^<svg\b/i, `<svg${/\sxmlns\s*=/.test(tag) ? '' : ' xmlns="http://www.w3.org/2000/svg"'} width="${w}" height="${h}"`);
  return text.slice(0, m.index) + tag + text.slice(m.index + m[0].length);
}

// ---------------------------------------------------------------------------------------- the builder

const ROAM_NAMES = ['roam', 'walk', 'run', 'swim', 'fly', 'hop'];

/** [base] with [changes] on top (a key set to null removes it). */
function merged(base: J | null, changes: J | null): J {
  const out: J = copyJson(base ?? {});
  if (changes) for (const k of Object.keys(changes)) if (changes[k] === null) delete out[k];
  else out[k] = changes[k];
  return out;
}

/**
 * Builds a schema-1 pack (pet_create / pet_update) into [work]: one sheet per animation (identical frames stored once),
 * boxes bottom-aligned and centred on one canvas, anchor and contentBox measured from the idle picture. States,
 * reactions, moves and the roam animation are bound by name when the model didn't say (an animation called "thinking"
 * is the thinking state's, "tapLeft" the left-tap reaction's, "dance" the dance move's...). Returns pack.json.
 */
export async function buildPack(args: J, base: J | null, baseDir: string | null, work: string, ctx: FrameContext): Promise<J> {
  fs.rmSync(work, { recursive: true, force: true });
  fs.mkdirSync(work, { recursive: true });
  const json: J = copyJson(base ?? {});
  json.schema = 1;
  const idArg = optString(args, 'id');
  if (idArg.trim()) json.id = idArg;
  if (!optString(json, 'id').trim()) json.id = optString(args, 'name', 'my-pet').trim() || 'my-pet';
  for (const k of ['name', 'author', 'license', 'source', 'description']) {
    const v = optString(args, k);
    if (v.trim()) json[k] = v.trim();
  }
  if (!has(json, 'name')) json.name = optString(json, 'id');
  if (has(args, 'pixel_art')) json.pixelArt = optBool(args, 'pixel_art', true);

  const anims: J = optObj(json, 'animations') ?? {};
  // keep the base's sheets for animations not given again
  if (baseDir)
    for (const k of Object.keys(anims)) {
      const sheet = optString(optObj(anims, k), 'sheet');
      if (!sheet) continue;
      const f = path.join(baseDir, sheet);
      if (fs.existsSync(f) && fs.statSync(f).isFile() && !sheet.includes('/') && !sheet.includes('\\')) fs.copyFileSync(f, path.join(work, sheet));
    }
  for (const r of optArr(args, 'remove') ?? []) delete anims[itemString(r)];

  const given = optObj(args, 'animations') ?? {};
  const made: { name: string; frames: Frames; loop: boolean }[] = [];
  for (const name of Object.keys(given)) {
    if (!/^[A-Za-z0-9_-]{1,40}$/.test(name)) throw new PackError('frames', `animation names are letters, digits, - and _ (got "${name}")`);
    const spec = optObj(given, name);
    if (!spec) throw new PackError('frames', `animations.${name} must be an object`);
    made.push({
      name,
      frames: await framesOf(name, spec, args, ctx),
      loop: optBool(spec, 'loop', !name.startsWith('react') && !['waking', 'tapLeft', 'tapRight', 'tickle'].includes(name)),
    });
  }
  if (Object.keys(anims).length === 0 && made.length === 0) throw new PackError('frames', 'a pack needs at least an idle animation');

  // one canvas for everything (art px): as big as the biggest frame, frames bottom-aligned and centred
  const baseCanvas = optObj(json, 'canvas');
  let cw = optDouble(baseCanvas, 'w', 0);
  let ch = optDouble(baseCanvas, 'h', 0);
  for (const mm of made) {
    const f = mm.frames;
    cw = Math.max(cw, Math.max(...f.images.map((b) => b.width)) / f.scale);
    ch = Math.max(ch, Math.max(...f.images.map((b) => b.height)) / f.scale);
  }
  const argCanvas = optObj(args, 'canvas');
  if (argCanvas) {
    cw = optDouble(argCanvas, 'w', cw);
    ch = optDouble(argCanvas, 'h', ch);
  }
  json.canvas = { w: num(cw), h: num(ch) };
  let maxScale = optInt(json, 'scale', 1);
  // sheet names other animations (kept from the base) still use
  const usedSheets = (except: string) => new Set(Object.keys(anims).filter((k) => k !== except).map((k) => optString(optObj(anims, k), 'sheet')));
  for (const mm of made) {
    const f = mm.frames;
    const fw = Math.max(...f.images.map((b) => b.width));
    const fh = Math.max(...f.images.map((b) => b.height));
    maxScale = Math.max(maxScale, f.scale);
    // identical frames stored once
    const cells: Rgba[] = [];
    const keys = new Map<string, number>();
    const order = f.images.map((b) => {
      const key = pixelKey(b);
      let at = keys.get(key);
      if (at === undefined) {
        cells.push(b);
        at = cells.length - 1;
        keys.set(key, at);
      }
      return at;
    });
    const cols = Math.max(1, Math.min(cells.length, Math.floor(PackLimits.SHEET_SIDE / fw)));
    const rows = Math.ceil(cells.length / cols);
    if (rows * fh > PackLimits.SHEET_SIDE) throw new PackError('frames', `${mm.name}: too many or too big frames for one 4096 px sheet`);
    const sheet = createRgba(cols * fw, rows * fh);
    cells.forEach((b, i) => blit(sheet, b, (i % cols) * fw + Math.trunc((fw - b.width) / 2), Math.floor(i / cols) * fh + (fh - b.height), 'src'));
    // "<name>.png", unless an animation kept from before uses that file
    const taken = usedSheets(mm.name);
    let sheetName = `${mm.name}.png`;
    for (let n = 2; taken.has(sheetName); n++) sheetName = `${mm.name}-${n}.png`;
    fs.writeFileSync(path.join(work, sheetName), encodePng(sheet));
    const bw = fw / f.scale;
    const bh = fh / f.scale;
    const box: PBox = { x: num((cw - bw) / 2), y: num(ch - bh), w: num(bw), h: num(bh) };
    anims[mm.name] = {
      sheet: sheetName,
      frameW: fw,
      frameH: fh,
      cols,
      box: boxJson(box),
      loop: mm.loop,
      frames: order.map((c, i) => ({ i: c, ms: f.ms[i] ?? 125 })),
    };
  }
  json.animations = anims;
  if (!has(json, 'pixelArt')) json.pixelArt = made.every((m) => m.frames.scale === 1 && m.frames.images[0].width <= 128);
  json.scale = maxScale;

  // states / reactions / moves: as given, else bound by animation name; given keys change, the rest stay (pet_update
  // gives only what changes)
  const names = Object.keys(anims);
  const states = merged(optObj(json, 'states'), optObj(args, 'states'));
  if (!has(states, 'idle')) states.idle = [names.includes('idle') ? 'idle' : names[0]];
  for (const s of PackStates.ALL) if (!has(states, s) && names.includes(s)) states[s] = [s];
  json.states = states;
  const reactions = merged(optObj(json, 'reactions'), optObj(args, 'reactions'));
  for (const r of PackStates.REACTIONS) if (!has(reactions, r) && names.includes(r)) reactions[r] = r;
  json.reactions = reactions;
  const roam = optObj(args, 'roam');
  if (roam) json.roam = roam;
  else if (!has(json, 'roam')) {
    const r = ROAM_NAMES.find((n) => names.includes(n));
    if (r) json.roam = { anim: r, faces: 'right' };
  }
  for (const k of ['tiers', 'timings', 'idlePool', 'bonus', 'hitBoxes', 'sleep']) {
    const v = optObj(args, k);
    if (v) json[k] = v;
  }

  const ext: J = optObj(json, 'antigem') ?? {};
  const extArg = optObj(args, 'antigem');
  if (extArg)
    for (const k of Object.keys(extArg)) {
      const v = extArg[k];
      const old = ext[k];
      // objects (lines, moves, events, motion, special) merge one level: a new "wake" line keeps "done"
      if (isObj(v) && isObj(old)) for (const kk of Object.keys(v)) old[kk] = v[kk];
      else ext[k] = v;
    }
  ext.version = 1;
  const moves: J = optObj(ext, 'moves') ?? {};
  for (const mv of PackStates.MOVES) if (!has(moves, mv) && names.includes(mv)) moves[mv] = mv;
  if (Object.keys(moves).length) ext.moves = moves;
  json.antigem = ext;

  // anchor and contentBox from the idle picture (unless given)
  const idleList = optArr(states, 'idle');
  const idleName = idleList?.length ? itemString(idleList[0]) : names[0];
  const idleMade = made.find((m) => m.name === idleName);
  if (idleMade && has(args, 'animations') && (!has(json, 'contentBox') || optBool(args, 'measure', true))) {
    const imgs = idleMade.frames.images;
    const b = imgs[0];
    const s = idleMade.frames.scale;
    const box = optObj(optObj(anims, idleName), 'box')!;
    const ox = optDouble(box, 'x', 0) + (Math.max(...imgs.map((x) => x.width)) - b.width) / 2 / s;
    const oy = optDouble(box, 'y', 0) + (Math.max(...imgs.map((x) => x.height)) - b.height) / s;
    const r = opaqueBounds(b);
    if (r) {
      const cb: PBox = { x: ox + r.left / s, y: oy + r.top / s, w: (r.right - r.left) / s, h: (r.bottom - r.top) / s };
      if (!has(args, 'contentBox')) json.contentBox = { x: num(cb.x), y: num(cb.y), w: num(cb.w), h: num(cb.h) };
      if (!has(args, 'anchor')) json.anchor = { x: num(cb.x + cb.w / 2), baseline: num(cb.y + cb.h) };
    }
  }
  const cbArg = optObj(args, 'contentBox');
  if (cbArg) json.contentBox = cbArg;
  const anchorArg = optObj(args, 'anchor');
  if (anchorArg) json.anchor = anchorArg;
  if (!has(json, 'contentBox')) json.contentBox = { x: 0, y: 0, w: num(cw), h: num(ch) };
  if (!has(json, 'anchor')) json.anchor = { x: num(cw / 2), baseline: num(ch) };
  return json;
}
