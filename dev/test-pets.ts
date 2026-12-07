// Offline tests for the host side of picture pets (src/core/pets): PNG / GIF / APNG codecs, pet_create / pet_update /
// pet_export / pet_import / pet_delete / pet_list / pet_get through pet_mcp, Codex pet import, and the Pet Store against
// a local http server. Everything happens in a temp folder (ANTIGEM_PETS_DIR); ImageMagick / ffmpeg (when present) are
// only used as independent references for the decoders.
//   npx esbuild dev/test-pets.ts --bundle --platform=node --target=node20 --outfile=dist/test-pets.js && node dist/test-pets.js
import assert from 'node:assert/strict';
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { parsePackText } from '../shared/petPack';
import { decodeApng } from '../src/core/pets/codec/apng';
import { decodeGif } from '../src/core/pets/codec/gif';
import { createRgba, type Rgba } from '../src/core/pets/codec/image';
import { decodePng, encodePng, PNG_SIG, pngChunk, readChunks } from '../src/core/pets/codec/png';
import { imageInfo } from '../src/core/pets/codec/size';
import { fitSvg } from '../src/core/pets/frames';
import { Pets } from '../src/core/pets';
import { callTool } from '../src/core/pets/mcp';
import { parseIndex, parseSourceLink } from '../src/core/pets/store';
import { safeId } from '../src/core/pets/util';
import { McpHost } from '../src/core/mcp/server';
import { zipFiles } from '../src/core/plugins/zip';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-pets-test-'));
process.env.ANTIGEM_PETS_DIR = path.join(TMP, 'pets');
let passed = 0;
const results: string[] = [];
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
}
const has = (cmd: string) => {
  try {
    execFileSync('which', [cmd], { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
};
const IM = has('magick');
const FFMPEG = has('ffmpeg');

/** A test picture: colour gradients and an alpha ramp with fully transparent and fully opaque parts. */
function sample(w: number, h: number, seed = 1): Rgba {
  const img = createRgba(w, h);
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) >> 8) & 0xff;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      img.data[i] = (x * 255) / Math.max(1, w - 1);
      img.data[i + 1] = (y * 255) / Math.max(1, h - 1);
      img.data[i + 2] = rnd();
      img.data[i + 3] = x < 2 ? 0 : x > w - 3 ? 255 : rnd();
    }
  return img;
}

function sameRgba(a: Rgba, b: Rgba, tol = 0, what = '') {
  assert.equal(a.width, b.width, `${what} width`);
  assert.equal(a.height, b.height, `${what} height`);
  for (let i = 0; i < a.data.length; i += 4) {
    const alphaA = a.data[i + 3];
    const alphaB = b.data[i + 3];
    assert.ok(Math.abs(alphaA - alphaB) <= tol, `${what} alpha at px ${i / 4}: ${alphaA} vs ${alphaB}`);
    if (alphaA === 0 && alphaB === 0) continue; // colour under full transparency does not matter
    for (let c = 0; c < 3; c++) assert.ok(Math.abs(a.data[i + c] - b.data[i + c]) <= tol, `${what} channel ${c} at px ${i / 4} (${(i / 4) % a.width},${Math.floor(i / 4 / a.width)}): ${a.data[i + c]} vs ${b.data[i + c]}`);
  }
}

/** ImageMagick's own decoding of a file as RGBA 8-bit (the reference). */
function imRgba(file: string): Rgba {
  const [w, h] = execFileSync('magick', ['identify', '-format', '%w %h', file]).toString().trim().split(' ').map(Number);
  const raw = execFileSync('magick', [file, '-depth', '8', 'rgba:-'], { maxBuffer: 1 << 28 });
  return { width: w, height: h, data: new Uint8Array(raw) };
}

// ------------------------------------------------------------------------------------------------ a raw PNG writer
// (independent of the decoder: filter 0 only, any colour type / bit depth, optional Adam7 and tRNS)

const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];
function rawPng(w: number, h: number, ct: number, depth: number, samples: (x: number, y: number) => number[], opts: { interlace?: boolean; plte?: number[][]; trns?: Buffer } = {}): Buffer {
  const ch = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[ct]!;
  const rows: Buffer[] = [];
  const passes = opts.interlace ? ADAM7 : [[0, 0, 1, 1]];
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((w - x0) / dx);
    const ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    for (let py = 0; py < ph; py++) {
      const row = Buffer.alloc(1 + Math.ceil((pw * ch * depth) / 8));
      let bit = 0;
      for (let px = 0; px < pw; px++) {
        for (const v of samples(x0 + px * dx, y0 + py * dy)) {
          if (depth === 16) row.writeUInt16BE(v, 1 + bit / 8);
          else if (depth === 8) row[1 + bit / 8] = v;
          else row[1 + (bit >> 3)] |= v << (8 - depth - (bit & 7));
          bit += depth;
        }
      }
      rows.push(row);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = depth;
  ihdr[9] = ct;
  ihdr[12] = opts.interlace ? 1 : 0;
  const parts = [PNG_SIG, pngChunk('IHDR', ihdr)];
  if (opts.plte) parts.push(pngChunk('PLTE', Buffer.from(opts.plte.flat())));
  if (opts.trns) parts.push(pngChunk('tRNS', opts.trns));
  parts.push(pngChunk('IDAT', zlib.deflateSync(Buffer.concat(rows))), pngChunk('IEND', Buffer.alloc(0)));
  return Buffer.concat(parts);
}

async function main() {
  // ============================================================================================== PNG
  await test('PNG encode → decode round trip (sizes 1×1 … 64×40)', () => {
    for (const [w, h] of [
      [1, 1],
      [7, 5],
      [33, 17],
      [64, 40],
    ]) {
      const img = sample(w, h, w * 7 + h);
      const back = decodePng(encodePng(img));
      assert.equal(back.width, w);
      assert.deepEqual(Buffer.from(back.data), Buffer.from(img.data));
    }
  });

  await test('PNG raw writer: every colour type / bit depth, plain and Adam7, palette + tRNS, grey / RGB tRNS keys', () => {
    const w = 13;
    const h = 11;
    let cases = 0;
    for (const interlace of [false, true]) {
      // grey 1, 2, 4, 8, 16 with a tRNS key
      for (const d of [1, 2, 4, 8, 16]) {
        const max = (1 << d) - 1;
        const v = (x: number, y: number) => (x * 3 + y * 5) % (max + 1);
        const key = 1 % (max + 1);
        const trns = Buffer.alloc(2);
        trns.writeUInt16BE(key, 0);
        const png = rawPng(w, h, 0, d, (x, y) => [v(x, y)], { interlace, trns });
        const img = decodePng(png);
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const g = d === 16 ? Math.round((v(x, y) * 255) / 65535) : Math.round((v(x, y) * 255) / max);
            assert.equal(img.data[i], g, `grey ${d} ${interlace} (${x},${y})`);
            assert.equal(img.data[i + 3], v(x, y) === key ? 0 : 255, `grey ${d} alpha`);
          }
        cases++;
      }
      // RGB 8 / 16 with a tRNS key
      for (const d of [8, 16]) {
        const f = (x: number, y: number) => (d === 16 ? [x * 4000, y * 5000, (x * y * 300) % 65536] : [x * 19, y * 23, (x * y * 7) % 256]);
        const trns = Buffer.alloc(6);
        const k = f(2, 3);
        trns.writeUInt16BE(k[0], 0);
        trns.writeUInt16BE(k[1], 2);
        trns.writeUInt16BE(k[2], 4);
        const img = decodePng(rawPng(w, h, 2, d, f, { interlace, trns }));
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const e = f(x, y).map((c) => (d === 16 ? Math.round((c * 255) / 65535) : c));
            assert.deepEqual([...img.data.subarray(i, i + 3)], e, `rgb ${d} (${x},${y})`);
            assert.equal(img.data[i + 3], x === 2 && y === 3 ? 0 : 255);
          }
        cases++;
      }
      // palette 1, 2, 4, 8 with tRNS (shorter than the palette)
      for (const d of [1, 2, 4, 8]) {
        const n = 1 << d;
        const plte = Array.from({ length: n }, (_, i) => [(i * 37) % 256, (i * 91) % 256, (i * 53) % 256]);
        const trns = Buffer.from([0, 128]);
        const v = (x: number, y: number) => (x + y * 3) % n;
        const img = decodePng(rawPng(w, h, 3, d, (x, y) => [v(x, y)], { interlace, plte, trns }));
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const p = v(x, y);
            assert.deepEqual([...img.data.subarray(i, i + 4)], [...plte[p], p === 0 ? 0 : p === 1 ? 128 : 255], `palette ${d} (${x},${y})`);
          }
        cases++;
      }
      // grey + alpha and RGBA, 8 / 16
      for (const [ct, d] of [
        [4, 8],
        [4, 16],
        [6, 8],
        [6, 16],
      ]) {
        const n = ct === 4 ? 2 : 4;
        const f = (x: number, y: number) => Array.from({ length: n }, (_, c) => ((x * 31 + y * 17 + c * 59) * (d === 16 ? 257 : 1)) % (d === 16 ? 65536 : 256));
        const img = decodePng(rawPng(w, h, ct, d, f, { interlace }));
        for (let y = 0; y < h; y++)
          for (let x = 0; x < w; x++) {
            const i = (y * w + x) * 4;
            const s = f(x, y).map((c) => (d === 16 ? Math.round((c * 255) / 65535) : c));
            const e = ct === 4 ? [s[0], s[0], s[0], s[1]] : s;
            assert.deepEqual([...img.data.subarray(i, i + 4)], e, `ct ${ct}/${d} (${x},${y})`);
          }
        cases++;
      }
    }
    assert.equal(cases, 30);
  });

  await test(IM ? 'PNG decode against ImageMagick: every colour type / depth it writes, plain + interlaced (filters exercised)' : 'PNG vs ImageMagick (skipped: no magick)', () => {
    if (!IM) return;
    const dir = path.join(TMP, 'im');
    fs.mkdirSync(dir, { recursive: true });
    const src = path.join(dir, 'src.png');
    fs.writeFileSync(src, encodePng(sample(37, 23, 5)));
    // a grey picture for the low-depth grey cases, a 4-colour one for small palettes
    const grey = sample(37, 23, 9);
    for (let i = 0; i < grey.data.length; i += 4) grey.data[i + 1] = grey.data[i + 2] = grey.data[i];
    fs.writeFileSync(path.join(dir, 'grey.png'), encodePng(grey));
    let covered = 0;
    const seen: string[] = [];
    for (const [ct, d] of [
      [0, 1],
      [0, 2],
      [0, 4],
      [0, 8],
      [0, 16],
      [2, 8],
      [2, 16],
      [3, 1],
      [3, 2],
      [3, 4],
      [3, 8],
      [4, 8],
      [4, 16],
      [6, 8],
      [6, 16],
    ]) {
      for (const inter of [false, true]) {
        const out = path.join(dir, `c${ct}d${d}${inter ? 'i' : ''}.png`);
        const input = ct === 0 || ct === 4 ? path.join(dir, 'grey.png') : src;
        const extra = ct === 3 ? ['-colors', String(Math.min(256, 1 << d))] : ct === 0 || ct === 2 ? ['-alpha', 'off'] : [];
        execFileSync('magick', [input, ...extra, '-define', `png:color-type=${ct}`, '-define', `png:bit-depth=${d}`, ...(inter ? ['-interlace', 'PNG'] : []), out]);
        const b = fs.readFileSync(out);
        const got = `${b[25]}/${b[24]}${b[28] ? 'i' : ''}`;
        seen.push(got);
        const mine = decodePng(b);
        sameRgba(mine, imRgba(out), b[24] === 16 ? 1 : 0, path.basename(out));
        covered++;
      }
    }
    const distinct = new Set(seen);
    // every combination must have been written as asked (colour type / depth / interlace)
    assert.ok(distinct.size >= 26, `ImageMagick wrote ${distinct.size} distinct formats: ${[...distinct].join(' ')}`);
    assert.equal(covered, 30);
    results.push(`     (colour type/depth written: ${[...distinct].join(' ')})`);
  });

  // ============================================================================================== GIF
  await test('GIF hand-made (python3): frames, delays, transparency, disposal 1/2/3, interlace', () => {
    const file = path.join(TMP, 'hand.gif');
    const py = String.raw`
import struct, sys
W, H = 4, 8
pal = [(0,0,0),(255,0,0),(0,255,0),(0,0,255)]
def lzw(px):
    # literal codes only, a clear code every 2 pixels: the code size stays 3 bits
    codes = []
    for i, p in enumerate(px):
        if i % 2 == 0: codes.append(4)
        codes.append(p)
    codes.append(5)
    out, acc, bits = bytearray(), 0, 0
    for c in codes:
        acc |= c << bits; bits += 3
        while bits >= 8: out.append(acc & 255); acc >>= 8; bits -= 8
    if bits: out.append(acc & 255)
    data = bytearray([2])
    for i in range(0, len(out), 255):
        chunk = out[i:i+255]; data.append(len(chunk)); data += chunk
    data.append(0)
    return bytes(data)
def gce(delay, dispose, transparent=None):
    flags = (dispose << 2) | (1 if transparent is not None else 0)
    return b'\x21\xf9\x04' + bytes([flags]) + struct.pack('<H', delay) + bytes([transparent or 0, 0])
def image(x, y, w, h, px, interlace=False):
    if interlace:
        rows = [px[r*w:(r+1)*w] for r in range(h)]
        order = list(range(0,h,8)) + list(range(4,h,8)) + list(range(2,h,4)) + list(range(1,h,2))
        px = [p for r in order for p in rows[r]]
    return b'\x2c' + struct.pack('<HHHH', x, y, w, h) + bytes([0x40 if interlace else 0]) + lzw(px)
out = b'GIF89a' + struct.pack('<HH', W, H) + bytes([0x80 | 1, 0, 0]) + b''.join(bytes(c) for c in pal)
# 1: full red/green rows, 100 ms, keep
f1 = [1 if (i // W) % 2 == 0 else 2 for i in range(W*H)]
out += gce(10, 1) + image(0, 0, W, H, f1)
# 2: a 2x2 blue square at (1,1) with one transparent (index 0) pixel, 200 ms, then cleared to transparent
out += gce(20, 2, transparent=0) + image(1, 1, 2, 2, [3, 0, 3, 3])
# 3: a 2x2 red square at (0,6), delay 0 (shown 100 ms), then the canvas before it comes back
out += gce(0, 3) + image(0, 6, 2, 2, [1, 1, 1, 1])
# 4: an interlaced full frame of blue / green columns, 300 ms
f4 = [3 if i % 2 == 0 else 2 for i in range(W*H)]
out += gce(30, 1) + image(0, 0, W, H, f4, interlace=True)
out += b'\x3b'
open(sys.argv[1], 'wb').write(out)
`;
    execFileSync('python3', ['-I', '-c', py, file]);
    const d = decodeGif(fs.readFileSync(file));
    assert.equal(d.frames.length, 4);
    assert.deepEqual(d.delays, [100, 200, 100, 300]);
    const px = (f: number, x: number, y: number) => [...d.frames[f].data.subarray((y * 4 + x) * 4, (y * 4 + x) * 4 + 4)];
    const R = [255, 0, 0, 255];
    const G = [0, 255, 0, 255];
    const B = [0, 0, 255, 255];
    const CLEAR = [0, 0, 0, 0];
    assert.deepEqual(px(0, 0, 0), R);
    assert.deepEqual(px(0, 0, 1), G);
    // frame 2: blue square over frame 1, its transparent pixel shows frame 1 (row 1 = green)
    assert.deepEqual(px(1, 1, 1), B);
    assert.deepEqual(px(1, 2, 1), G);
    assert.deepEqual(px(1, 1, 2), B);
    assert.deepEqual(px(1, 0, 0), R);
    // frame 3: frame 2's square was disposed to transparent
    assert.deepEqual(px(2, 1, 1), CLEAR);
    assert.deepEqual(px(2, 2, 2), CLEAR);
    assert.deepEqual(px(2, 0, 6), R);
    assert.deepEqual(px(2, 0, 7), R);
    assert.deepEqual(px(2, 3, 7), G);
    // frame 4: interlaced rows land in the right place
    for (let y = 0; y < 8; y++) {
      assert.deepEqual(px(3, 0, y), B, `row ${y}`);
      assert.deepEqual(px(3, 1, y), G, `row ${y}`);
    }
    // a cut GIF keeps what it read
    const cut = fs.readFileSync(file).subarray(0, 90);
    assert.ok(decodeGif(cut).frames.length >= 1);
  });

  await test(IM ? 'GIF against ImageMagick -coalesce (optimised sub-frames, LZW with growing codes)' : 'GIF vs ImageMagick (skipped)', () => {
    if (!IM) return;
    const dir = path.join(TMP, 'gif');
    fs.mkdirSync(dir, { recursive: true });
    const frames: string[] = [];
    for (let i = 0; i < 5; i++) {
      const img = createRgba(40, 30);
      for (let y = 0; y < 30; y++)
        for (let x = 0; x < 40; x++) {
          const o = (y * 40 + x) * 4;
          const inside = x >= 5 + i * 5 && x < 15 + i * 5 && y >= 8 && y < 20;
          img.data.set(inside ? [255, (i * 50) % 256, 0, 255] : [20, 40 + y * 5, 200, 255], o);
        }
      const f = path.join(dir, `f${i}.png`);
      fs.writeFileSync(f, encodePng(img));
      frames.push(f);
    }
    const gif = path.join(dir, 'anim.gif');
    // (opaque frames: ImageMagick fills what a first sub-frame leaves out with the GIF's background colour, browsers and
    // the app with transparency; transparency is checked with the hand-made GIF)
    execFileSync('magick', ['-dispose', 'Background', '-delay', '12', ...frames, '-layers', 'Optimize', gif]);
    const d = decodeGif(fs.readFileSync(gif));
    assert.equal(d.frames.length, 5);
    for (const ms of d.delays) assert.equal(ms, 120);
    const ref = execFileSync('magick', [gif, '-coalesce', '-depth', '8', 'rgba:-'], { maxBuffer: 1 << 26 });
    for (let i = 0; i < 5; i++) sameRgba(d.frames[i], { width: 40, height: 30, data: new Uint8Array(ref.subarray(i * 4800, (i + 1) * 4800)) }, 0, `gif frame ${i}`);
  });

  // ============================================================================================== APNG
  const apngFile = path.join(TMP, 'anim.apng.png');
  await test('APNG built from the encoder (fcTL/fdAT): frames, delays, blend SOURCE/OVER, dispose NONE/BACKGROUND/PREVIOUS', () => {
    const W = 6;
    const H = 4;
    const full = (rgba: number[]) => {
      const img = createRgba(W, H);
      for (let i = 0; i < W * H; i++) img.data.set(rgba, i * 4);
      return img;
    };
    const sub = (w: number, h: number, rgba: number[]) => {
      const img = createRgba(w, h);
      for (let i = 0; i < w * h; i++) img.data.set(rgba, i * 4);
      return img;
    };
    const idat = (img: Rgba) => Buffer.concat(readChunks(encodePng(img)).filter((c) => c.type === 'IDAT').map((c) => c.data));
    let seq = 0;
    const fctl = (w: number, h: number, x: number, y: number, num: number, den: number, dispose: number, blend: number) => {
      const b = Buffer.alloc(26);
      b.writeUInt32BE(seq++, 0);
      b.writeUInt32BE(w, 4);
      b.writeUInt32BE(h, 8);
      b.writeUInt32BE(x, 12);
      b.writeUInt32BE(y, 16);
      b.writeUInt16BE(num, 20);
      b.writeUInt16BE(den, 22);
      b[24] = dispose;
      b[25] = blend;
      return pngChunk('fcTL', b);
    };
    const fdat = (img: Rgba) => {
      const s = Buffer.alloc(4);
      s.writeUInt32BE(seq++, 0);
      return pngChunk('fdAT', Buffer.concat([s, idat(img)]));
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(W, 0);
    ihdr.writeUInt32BE(H, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    const actl = Buffer.alloc(8);
    actl.writeUInt32BE(4, 0);
    const file = Buffer.concat([
      PNG_SIG,
      pngChunk('IHDR', ihdr),
      pngChunk('acTL', actl),
      // 1: opaque red, 100 ms (1/10 s), dispose NONE
      fctl(W, H, 0, 0, 1, 10, 0, 0),
      pngChunk('IDAT', idat(full([255, 0, 0, 255]))),
      // 2: half-transparent blue 2×2 at (1,1) blended OVER, 250 ms (den 0 = 1/100 s), dispose PREVIOUS
      fctl(2, 2, 1, 1, 25, 0, 2, 1),
      fdat(sub(2, 2, [0, 0, 255, 128])),
      // 3: half-transparent green 2×2 at (3,2) with SOURCE (replaces), 40 ms, dispose BACKGROUND
      fctl(2, 2, 3, 2, 4, 100, 1, 0),
      fdat(sub(2, 2, [0, 255, 0, 128])),
      // 4: a 1×1 white pixel at (0,0), 5 ms → 16 ms at least
      fctl(1, 1, 0, 0, 1, 200, 0, 0),
      fdat(sub(1, 1, [255, 255, 255, 255])),
      pngChunk('IEND', Buffer.alloc(0)),
    ]);
    fs.writeFileSync(apngFile, file);
    const d = decodeApng(file);
    assert.equal(d.frames.length, 4);
    assert.deepEqual(d.delays, [100, 250, 40, 16]);
    const px = (f: number, x: number, y: number) => [...d.frames[f].data.subarray((y * W + x) * 4, (y * W + x) * 4 + 4)];
    assert.deepEqual(px(0, 0, 0), [255, 0, 0, 255]);
    // blue at 50% over red
    const mixed = px(1, 1, 1);
    assert.ok(Math.abs(mixed[0] - 127) <= 1 && mixed[1] === 0 && Math.abs(mixed[2] - 128) <= 1 && mixed[3] === 255, `over: ${mixed}`);
    assert.deepEqual(px(1, 0, 0), [255, 0, 0, 255]);
    // frame 2 disposed to PREVIOUS: (1,1) red again in frame 3; frame 3's SOURCE square replaces red with 50% green
    assert.deepEqual(px(2, 1, 1), [255, 0, 0, 255]);
    assert.deepEqual(px(2, 3, 2), [0, 255, 0, 128]);
    // frame 3 disposed to BACKGROUND: its square is transparent in frame 4
    assert.deepEqual(px(3, 3, 2), [0, 0, 0, 0]);
    assert.deepEqual(px(3, 0, 0), [255, 255, 255, 255]);
    assert.deepEqual(px(3, 5, 0), [255, 0, 0, 255]);
    // a plain PNG is one frame of 100 ms
    const one = decodeApng(encodePng(full([1, 2, 3, 4])));
    assert.equal(one.frames.length, 1);
    assert.deepEqual(one.delays, [100]);
    if (FFMPEG) {
      // ffmpeg's APNG decoder as a second opinion on the composited frames
      const raw = execFileSync('ffmpeg', ['-v', 'error', '-i', apngFile, '-fps_mode', 'passthrough', '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1 << 24 });
      assert.equal(raw.length, 4 * W * H * 4, 'ffmpeg frame count');
      for (let i = 0; i < 4; i++) sameRgba(d.frames[i], { width: W, height: H, data: new Uint8Array(raw.subarray(i * W * H * 4, (i + 1) * W * H * 4)) }, 1, `apng frame ${i} vs ffmpeg`);
    }
  });

  await test(FFMPEG ? 'imageInfo: PNG, GIF, JPEG and WebP (lossy, lossless, with alpha) sizes from headers' : 'imageInfo (partly skipped: no ffmpeg)', () => {
    const png = encodePng(sample(21, 9));
    assert.deepEqual(imageInfo(png), { format: 'png', width: 21, height: 9 });
    assert.deepEqual(imageInfo(fs.readFileSync(apngFile)), { format: 'png', width: 6, height: 4 });
    if (!FFMPEG) return;
    const src = path.join(TMP, 'info.png');
    fs.writeFileSync(src, png);
    for (const [name, args] of [
      ['lossy.webp', ['-c:v', 'libwebp', '-pix_fmt', 'yuv420p']],
      ['lossless.webp', ['-c:v', 'libwebp', '-lossless', '1']],
      ['alpha.webp', ['-c:v', 'libwebp', '-pix_fmt', 'yuva420p']],
      ['pic.jpg', []],
      ['pic.gif', []],
    ] as const) {
      const out = path.join(TMP, name);
      execFileSync('ffmpeg', ['-v', 'error', '-y', '-i', src, ...args, out]);
      const i = imageInfo(fs.readFileSync(out));
      assert.ok(i, name);
      assert.equal(i!.width, 21, name);
      assert.equal(i!.height, 9, name);
    }
  });

  await test('fitSvg sizes the root <svg> and keeps its drawing scaled', () => {
    const a = fitSvg('<?xml version="1.0"?><svg width="16" height="8"><rect/></svg>', 64, 32);
    assert.match(a, /<svg xmlns="http:\/\/www.w3.org\/2000\/svg" viewBox="0 0 16 8" width="64" height="32">|<svg[^>]*viewBox="0 0 16 8"/);
    assert.match(a, /width="64"/);
    assert.match(a, /height="32"/);
    const b = fitSvg("<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 32 32'><circle/></svg>", 128, 128);
    assert.match(b, /viewBox='0 0 32 32'/);
    assert.match(b, /width="128" height="128"|height="128" width="128"/);
  });

  await test('safeId: plain ids stay, others get a slug + SHA-256', () => {
    assert.equal(safeId('bun'), 'bun');
    assert.equal(safeId('my-pet-2'), 'my-pet-2');
    const odd = safeId('My Pet!');
    assert.match(odd, /^my-pet-[0-9a-f]{8}$/);
    assert.equal(odd, `my-pet-${createHash('sha256').update('My Pet!').digest('hex').slice(0, 8)}`);
    assert.match(safeId('../../etc'), /^etc-[0-9a-f]{8}$/);
    assert.match(safeId('!!!'), /^pet-[0-9a-f]{8}$/);
  });

  // ============================================================================================== pet_mcp
  const prefs: Record<string, unknown> = {};
  const played: { what: string; ms: number }[] = [];
  const rasterized: { svg: string; w: number; h: number }[] = [];
  const pets = new Pets({ builtInStore: false });
  pets.bind({
    prefs: () => prefs,
    patchPrefs: (p) => Object.assign(prefs, p),
    play: (what, ms) => {
      played.push({ what, ms });
      return true;
    },
    // a stand-in view: SVG frames come back as a filled square
    rasterize: async (svg, w, h) => {
      rasterized.push({ svg, w, h });
      const img = createRgba(w, h);
      for (let y = Math.floor(h / 4); y < h; y++) for (let x = Math.floor(w / 4); x < w - Math.floor(w / 4); x++) img.data.set([200, 100, 50, 255], (y * w + x) * 4);
      return img;
    },
  });
  let changes = 0;
  pets.packs.onChange(() => changes++);
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const r = await callTool(pets, name, args);
    const t = r.content.find((c) => c.type === 'text') as { text: string } | undefined;
    if (r.isError) throw new Error(`${name} failed: ${t?.text}`);
    let json: any = null;
    try {
      json = JSON.parse(t?.text ?? '');
    } catch {
      json = t?.text;
    }
    return { json, image: r.content.find((c) => c.type === 'image') as { data: string; mimeType: string } | undefined, raw: r };
  };
  const packDir = (id: string) => path.join(process.env.ANTIGEM_PETS_DIR!, 'packs', id);

  await test('pet_format / tools: the FORMAT text and the 15 tools', async () => {
    const f = await call('pet_format');
    assert.match(f.json, /AntiGem picture pets/);
    const host = new McpHost({ port: 20000 + Math.floor(Math.random() * 20000), deviceId: 'test-device', log: () => undefined });
    host.register(pets.mcp());
    assert.ok(await host.start(), 'test MCP host started');
    try {
      const rpc = async (body: unknown) =>
        (await fetch(host.url('/pet'), { method: 'POST', headers: { 'X-Device-Id': 'test-device', 'content-type': 'application/json' }, body: JSON.stringify(body) })).json() as Promise<any>;
      const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
      assert.equal(init.result.serverInfo.name, 'pet_mcp');
      assert.match(init.result.instructions, /pet_format/);
      const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
      const names = list.result.tools.map((t: { name: string }) => t.name);
      assert.deepEqual(names.sort(), [
        'pet_apply',
        'pet_create',
        'pet_delete',
        'pet_export',
        'pet_format',
        'pet_get',
        'pet_import',
        'pet_list',
        'pet_play',
        'pet_preview',
        'pet_settings',
        'pet_store_add_source',
        'pet_store_install',
        'pet_store_list',
        'pet_update',
      ]);
      const played0 = await rpc({ jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'pet_play', arguments: { what: 'thinking', seconds: 2 } } });
      assert.match(played0.result.content[0].text, /the pet on screen/);
      assert.deepEqual(played.at(-1), { what: 'thinking', ms: 2000 });
    } finally {
      host.stop();
    }
  });

  const bunArgs = {
    id: 'bun',
    name: 'Bun',
    author: 'Test',
    license: 'CC0-1.0',
    palette: { k: '#222034', w: '#ffffff', p: '#ff88aa80' },
    animations: {
      idle: {
        pixels: {
          frames: [
            ['........', '..kkkk..', '.kwwwwk.', '.kwkwkk.', '.kwwwwk.', '..kppk..', '..k..k..', '........'],
            ['........', '........', '..kkkk..', '.kwwwwk.', '.kwkwkk.', '.kwwwwk.', '..kppk..', '..k..k..'],
          ],
        },
        fps: 4,
      },
      thinking: { pixels: { frames: [['..kk....', '.kwwk...', '.kwwk...', '..kk....', '........', '........', '........', '........']] }, ms: 500 },
      tapLeft: {
        pixels: {
          frames: [
            ['k.......', '........', '........', '........', '........', '........', '........', '.......k'],
            ['.k......', '........', '........', '........', '........', '........', '........', '......k.'],
          ],
        },
        order: [0, 1, 0, 1, 0],
      },
      dance: {
        pixels: {
          frames: [
            ['....', '.kk.', '.ww.', '....'],
            ['....', '.ww.', '.kk.', '....'],
          ],
        },
        ms: [100, 300],
      },
    },
  };

  await test('pet_create from pixel text: a valid pack, states/reactions/moves bound by name, measured box, preview picture, applied', async () => {
    const r = await call('pet_create', bunArgs);
    assert.equal(r.json.id, 'bun');
    assert.equal(r.json.replaced, false);
    assert.equal(r.json.states.idle, 'idle');
    assert.equal(r.json.states.thinking, 'thinking');
    assert.equal(r.json.states.working, '(borrows thinking)');
    assert.equal(r.json.states.error, '(idle)');
    assert.equal(r.json.reactions.tapLeft, 'tapLeft');
    assert.equal(r.json.reactions.tickle, '(none: the body motion only)');
    assert.equal(r.json.moves.dance, 'dance');
    assert.equal(r.json.pixel_art, true);
    assert.ok(r.image && r.image.mimeType === 'image/png', 'a preview picture');
    const pic = decodePng(Buffer.from(r.image!.data, 'base64'));
    assert.ok(pic.width > 100 && pic.height > 100, `preview ${pic.width}×${pic.height}`);
    const text = fs.readFileSync(path.join(packDir('bun'), 'pack.json'), 'utf8');
    const m = parsePackText(text);
    assert.equal(m.name, 'Bun');
    assert.deepEqual([...m.animations.keys()].sort(), ['dance', 'idle', 'tapLeft', 'thinking']);
    const idle = m.animations.get('idle')!;
    assert.deepEqual(
      idle.frames.map((f) => f.ms),
      [250, 250],
    );
    // tapLeft: 5 frames from 2 distinct pictures, not looping (a reaction)
    const tap = m.animations.get('tapLeft')!;
    assert.deepEqual(
      tap.frames.map((f) => f.cell),
      [0, 1, 0, 1, 0],
    );
    assert.equal(tap.loop, false);
    assert.deepEqual(
      m.animations.get('dance')!.frames.map((f) => f.ms),
      [100, 300],
    );
    // the 4×4 dance frames sit centred at the bottom of the 8×8 canvas
    assert.deepEqual(m.animations.get('dance')!.box, { x: 2, y: 4, w: 4, h: 4 });
    // body box measured from the first idle frame's opaque pixels (rows 1..6, columns 1..6)
    assert.deepEqual(m.contentBox, { x: 1, y: 1, w: 6, h: 6 });
    assert.equal(m.anchorX, 4);
    assert.equal(m.baseline, 7);
    // sheets decode and hold the drawn pixels
    const sheet = decodePng(fs.readFileSync(path.join(packDir('bun'), 'idle.png')));
    assert.equal(sheet.width, 16);
    assert.equal(sheet.height, 8);
    assert.deepEqual([...sheet.data.subarray((1 * 16 + 2) * 4, (1 * 16 + 2) * 4 + 4)], [0x22, 0x20, 0x34, 255]);
    assert.deepEqual([...sheet.data.subarray((5 * 16 + 3) * 4, (5 * 16 + 3) * 4 + 4)], [0xff, 0x88, 0xaa, 0x80]);
    // applied: kind pack + pack id, pet on
    const s = JSON.parse(prefs.petSettings as string);
    assert.equal(s.kind, 'pack');
    assert.equal(s.pack, 'bun');
    assert.equal(prefs.gemmyEnabled, true);
    assert.ok(changes >= 1, 'listeners heard the new pack');
    const meta = JSON.parse(fs.readFileSync(path.join(packDir('bun'), 'meta.json'), 'utf8'));
    assert.equal(meta.origin, 'mcp');
  });

  await test('pet_create from PNG frames, a sheet, a GIF, an APNG and SVG (via the stand-in view); data: URIs and paths', async () => {
    const f1 = sample(20, 24, 3);
    const f2 = sample(20, 24, 4);
    const p1 = path.join(TMP, 'f1.png');
    fs.writeFileSync(p1, encodePng(f1));
    const sheetImg = createRgba(60, 24);
    for (let i = 0; i < 3; i++) for (let y = 0; y < 24; y++) for (let x = 0; x < 20; x++) sheetImg.data.set([i * 80, 100, 200, 255], (y * 60 + i * 20 + x) * 4);
    const sheetFile = path.join(TMP, 'sheet.png');
    fs.writeFileSync(sheetFile, encodePng(sheetImg));
    const r = await call('pet_create', {
      id: 'Smooth Pal',
      apply: false,
      animations: {
        idle: { png: [p1, `data:image/png;base64,${encodePng(f2).toString('base64')}`], fps: 5 },
        walk: { sheet: { src: `file://${sheetFile}`, frameW: 20, frameH: 24 } },
        error: { gif: path.join(TMP, 'hand.gif') },
        attention: { apng: apngFile, scale: 1 },
        love: { svg: ['<svg viewBox="0 0 10 10"><circle cx="5" cy="5" r="4" fill="red"/></svg>'] },
      },
      width: 10,
      height: 10,
      scale: 2,
    });
    const id = r.json.id;
    assert.match(id, /^smooth-pal-[0-9a-f]{8}$/);
    const m = parsePackText(fs.readFileSync(path.join(packDir(id), 'pack.json'), 'utf8'));
    assert.equal(m.animations.get('idle')!.frames.length, 2);
    assert.equal(m.animations.get('walk')!.frames.length, 3);
    assert.equal(m.roamAnim, 'walk');
    assert.deepEqual(
      m.animations.get('error')!.frames.map((f) => f.ms),
      [100, 200, 100, 300],
    );
    assert.deepEqual(
      m.animations.get('attention')!.frames.map((f) => f.ms),
      [100, 250, 40, 16],
    );
    // svg: drawn at width × height × scale by the view, scale 2 recorded
    assert.equal(rasterized.length, 1);
    assert.equal(rasterized[0].w, 20);
    assert.match(rasterized[0].svg, /width="20"/);
    assert.match(rasterized[0].svg, /height="20"/);
    assert.match(rasterized[0].svg, /viewBox="0 0 10 10"/);
    assert.equal(m.animations.get('love')!.frameW, 20);
    assert.equal(m.scale, 2);
    assert.equal(m.ext.moves.love?.[0], 'love');
    // the idle frames decode back to what was given
    const idleSheet = decodePng(fs.readFileSync(path.join(packDir(id), 'idle.png')));
    const cell0 = createRgba(20, 24);
    for (let y = 0; y < 24; y++) cell0.data.set(idleSheet.data.subarray(y * idleSheet.width * 4, y * idleSheet.width * 4 + 80), y * 80);
    sameRgba(cell0, f1, 0, 'idle frame 0');
    // not applied
    assert.equal(JSON.parse(prefs.petSettings as string).pack, 'bun');
  });

  await test('pet_create without a view for SVG says so; bad input names what is wrong', async () => {
    const lone = new Pets({ builtInStore: false });
    const r = await callTool(lone, 'pet_create', { id: 'svgonly', width: 8, height: 8, animations: { idle: { svg: ['<svg/>'] } } });
    assert.equal(r.isError, true);
    assert.match((r.content[0] as { text: string }).text, /open AntiGem|PNG frames or pixel text/);
    const bad = await callTool(pets, 'pet_create', { id: 'bad', animations: { idle: { pixels: { frames: [['.x.']] } } } });
    assert.equal(bad.isError, true);
    assert.match((bad.content[0] as { text: string }).text, /frames: idle frame 0: "x" is not in the palette/);
    const badName = await callTool(pets, 'pet_create', { id: 'bad', animations: { 'no/slash': { pixels: { frames: [['k']] }, palette: { k: '#000' } } } });
    assert.match((badName.content[0] as { text: string }).text, /animation names are letters/);
  });

  await test('pet_update: add / replace / remove animations, rename, keeps other sheets and settings', async () => {
    const before = parsePackText(fs.readFileSync(path.join(packDir('bun'), 'pack.json'), 'utf8'));
    const thinkingSheet = fs.readFileSync(path.join(packDir('bun'), 'thinking.png'));
    const r = await call('pet_update', {
      id: 'bun',
      name: 'Bunny',
      remove: ['dance'],
      palette: { k: '#000000', y: '#ffff00' },
      animations: { working: { pixels: { frames: [['yyyy', 'yyyy']] }, fps: 10 } },
      antigem: { lines: { hello: ['Hop!'] }, emoji: '🐰' },
    });
    assert.equal(r.json.replaced, true);
    assert.equal(r.json.name, 'Bunny');
    assert.equal(r.json.states.working, 'working');
    const m = parsePackText(fs.readFileSync(path.join(packDir('bun'), 'pack.json'), 'utf8'));
    assert.deepEqual([...m.animations.keys()].sort(), ['idle', 'tapLeft', 'thinking', 'working']);
    assert.equal(m.name, 'Bunny');
    assert.equal(m.ext.emoji, '🐰');
    assert.deepEqual(m.ext.lines.hello, ['Hop!']);
    // the dance move went with its animation (left out with a warning, the pack still works)
    assert.ok(!m.ext.moves.dance);
    // untouched animations keep their sheets byte for byte, and the body box stays
    assert.deepEqual(fs.readFileSync(path.join(packDir('bun'), 'thinking.png')), thinkingSheet);
    assert.deepEqual(m.contentBox, before.contentBox);
    assert.ok(!fs.existsSync(path.join(packDir('bun'), 'dance.png')), 'the removed sheet is gone');
    // update never applies by default
    const r2 = await callTool(pets, 'pet_update', { id: 'nope', name: 'x' });
    assert.equal(r2.isError, true);
  });

  await test('pet_list / pet_get / pet_preview / pet_apply / pet_settings / pet_play', async () => {
    const l = await call('pet_list');
    assert.equal(l.json.in_use, 'bun');
    assert.equal(l.json.drawn_pets.length, 8);
    assert.deepEqual(l.json.drawn_pets[0], { id: 'gemmy', name: 'Gemmy', about: 'Gem buddy' });
    assert.equal(l.json.packs.length, 2);
    const bun = l.json.packs.find((p: { id: string }) => p.id === 'bun');
    assert.equal(bun.animations, 4);
    assert.equal(bun.origin, 'mcp');
    const g = await call('pet_get', { id: 'bun' });
    assert.equal(g.json.pack_json.id, 'bun');
    assert.equal(g.json.roam, '(none)');
    assert.ok(g.json.picture_changes.idle);
    assert.ok(Number(g.json.memory_mb) >= 0);
    const p = await call('pet_preview', { id: 'bun', anims: ['idle', 'tapLeft'], frames: 3 });
    assert.equal(p.json.rows.length, 2);
    assert.ok(p.image);
    const pic = decodePng(Buffer.from(p.image!.data, 'base64'));
    // two rows of 96 px cells
    assert.equal(pic.height, 2 * (96 + 16) + 8);
    assert.equal((await callTool(pets, 'pet_preview', { id: 'ghost' })).isError, true);
    const a = await call('pet_apply', { id: 'kitsu' });
    assert.equal(a.json.in_use, 'kitsu');
    assert.equal(JSON.parse(prefs.petSettings as string).kind, 'kitsu');
    assert.equal((await callTool(pets, 'pet_apply', { id: 'nobody' })).isError, true);
    await call('pet_apply', { id: 'bun' });
    const s = await call('pet_settings', { size: 9, working_animation: 'still', go_still_after: 30, hue: 400, nickname: 'Hoppy', mirror: true });
    assert.equal(s.json.size, 1.6);
    assert.equal(s.json.working_animation, 'still');
    assert.equal(s.json.go_still_after, 30);
    assert.equal(s.json.pack_look.hue, 180);
    assert.equal(s.json.pack_look.nickname, 'Hoppy');
    const saved = JSON.parse(prefs.petSettings as string);
    assert.deepEqual(saved.packLooks.bun, { l: 0, h: 180, s: 1, b: 0, sp: 1, m: true, z: 1, n: 'Hoppy' });
    assert.equal(saved.restAfter, 30);
    assert.equal(saved.workAnim, 2);
    // keys it does not know stay as they were
    prefs.petSettings = JSON.stringify({ ...saved, hideKb: true, outsideTap: 2 });
    await call('pet_settings', { opacity: 0.5 });
    const again = JSON.parse(prefs.petSettings as string);
    assert.equal(again.hideKb, true);
    assert.equal(again.outsideTap, 2);
    assert.equal(again.opacity, 0.5);
    const pl = await call('pet_play', { what: 'dance' });
    assert.equal(pl.json.ok, true);
    assert.deepEqual(played.at(-1), { what: 'dance', ms: 5000 });
  });

  const exported = path.join(TMP, 'out', 'bun.zip');
  await test('pet_export → zip → pet_delete → pet_import gives the same pack', async () => {
    const before = fs.readFileSync(path.join(packDir('bun'), 'pack.json'), 'utf8');
    const sheets = Object.fromEntries(['idle.png', 'thinking.png', 'tapLeft.png', 'working.png'].map((n) => [n, fs.readFileSync(path.join(packDir('bun'), n))]));
    const e = await call('pet_export', { id: 'bun', path: exported });
    assert.equal(e.json.saved, exported);
    assert.ok(fs.statSync(exported).size === e.json.bytes);
    const d = await call('pet_delete', { id: 'bun' });
    assert.equal(d.json.deleted, 'bun');
    assert.ok(!fs.existsSync(packDir('bun')));
    // it was in use: back to Gemmy
    assert.equal(JSON.parse(prefs.petSettings as string).kind, 'gemmy');
    assert.equal((await callTool(pets, 'pet_delete', { id: 'bun' })).isError, true);
    const i = await call('pet_import', { src: exported, apply: true });
    assert.equal(i.json.id, 'bun');
    assert.equal(i.json.replaced, false);
    assert.equal(fs.readFileSync(path.join(packDir('bun'), 'pack.json'), 'utf8'), before);
    for (const [n, b] of Object.entries(sheets)) assert.deepEqual(fs.readFileSync(path.join(packDir('bun'), n)), b, n);
    assert.equal(JSON.parse(fs.readFileSync(path.join(packDir('bun'), 'meta.json'), 'utf8')).origin, 'dsh');
    assert.equal(JSON.parse(prefs.petSettings as string).pack, 'bun');
    // the default export place is inside the pets folder
    const e2 = await call('pet_export', { id: 'bun' });
    assert.equal(e2.json.saved, path.join(process.env.ANTIGEM_PETS_DIR!, 'exports', 'bun.zip'));
    // a data: URI zip too, and one in a folder
    const inFolder = zipFiles([
      { name: 'bun-pack/pack.json', data: Buffer.from(before.replace('"id": "bun"', '"id": "bun-two"')) },
      ...Object.entries(sheets).map(([n, b]) => ({ name: `bun-pack/${n}`, data: b })),
      { name: '__MACOSX/bun-pack/._pack.json', data: Buffer.from('junk') },
    ]);
    const j = await call('pet_import', { src: `data:application/zip;base64,${inFolder.toString('base64')}` });
    assert.equal(j.json.id, 'bun-two');
  });

  await test('pet_import refuses broken zips with the app\'s error codes', async () => {
    const errOf = async (files: { name: string; data: Buffer }[]) => {
      const f = path.join(TMP, `bad-${Math.random().toString(36).slice(2)}.zip`);
      fs.writeFileSync(f, zipFiles(files));
      const r = await callTool(pets, 'pet_import', { src: f });
      assert.equal(r.isError, true);
      return (r.content[0] as { text: string }).text;
    };
    assert.match(await errOf([{ name: 'readme.txt', data: Buffer.from('hi') }]), /^archive-no-pack/);
    assert.match(await errOf([{ name: '../pack.json', data: Buffer.from('{}') }]), /^archive-path/);
    assert.match(await errOf([{ name: 'pack.json', data: Buffer.from('{"schema":1,') }]), /^json-invalid/);
    const pj = JSON.parse(fs.readFileSync(path.join(packDir('bun'), 'pack.json'), 'utf8'));
    assert.match(await errOf([{ name: 'pack.json', data: Buffer.from(JSON.stringify(pj)) }]), /^sheet-missing: /);
    // a sheet that is not a picture
    assert.match(
      await errOf([
        { name: 'pack.json', data: Buffer.from(JSON.stringify({ ...pj, id: 'junk' })) },
        ...['idle.png', 'thinking.png', 'tapLeft.png', 'working.png'].map((n) => ({ name: n, data: Buffer.from('not a png') })),
      ]),
      /^png-invalid/,
    );
    const notZip = path.join(TMP, 'not.zip');
    fs.writeFileSync(notZip, 'hello');
    assert.match(((await callTool(pets, 'pet_import', { src: notZip })).content[0] as { text: string }).text, /^archive-invalid/);
    assert.match(((await callTool(pets, 'pet_import', { src: 'relative/path.zip' })).content[0] as { text: string }).text, /^source: give an absolute path/);
    // a zip bomb's sheet stops at 12 MB of real bytes
    const big = Buffer.alloc(13 * 1024 * 1024);
    assert.match(
      await errOf([
        { name: 'pack.json', data: Buffer.from(JSON.stringify({ ...pj, id: 'bomb' })) },
        { name: 'idle.png', data: big },
      ]),
      /^sheet-size/,
    );
  });

  await test('Codex pet (pet.json + 8×9 atlas) imports as a schema-1 pack bound to the states', async () => {
    const atlas = createRgba(1536, 1872);
    for (let r = 0; r < 9; r++)
      for (let c = 0; c < 8; c++)
        for (let y = 40; y < 180; y++) for (let x = 50; x < 140; x++) atlas.data.set([r * 25, c * 30, 128, 255], ((r * 208 + y) * 1536 + c * 192 + x) * 4);
    const zip = zipFiles([
      { name: 'pet.json', data: Buffer.from(JSON.stringify({ id: 'codex-fox', displayName: 'Codex Fox', description: 'A fox', spritesheetPath: 'spritesheet.png', author: 'OpenAI' })) },
      { name: 'spritesheet.png', data: encodePng(atlas) },
    ]);
    const f = path.join(TMP, 'codex.zip');
    fs.writeFileSync(f, zip);
    const r = await call('pet_import', { src: f });
    assert.equal(r.json.id, 'codex-fox');
    assert.equal(r.json.states.thinking, 'waiting');
    assert.equal(r.json.states.attention, 'review');
    assert.equal(r.json.reactions.tapLeft, 'waving');
    assert.match(r.json.warnings[0], /Converted from a Codex pet \(sprite version 1\)/);
    const m = parsePackText(fs.readFileSync(path.join(packDir('codex-fox'), 'pack.json'), 'utf8'));
    assert.equal(m.name, 'Codex Fox');
    assert.equal(m.animations.get('running')!.frames[0].cell, 56);
    assert.equal(m.animations.get('idle')!.totalMs, 1680 + 660 + 660 + 840 + 840 + 1920);
    assert.equal(m.roamAnim, 'running-right');
    assert.equal(m.roamFaces, 'right');
    const info = pets.packs.info('codex-fox')!;
    assert.equal(info.origin, 'codex');
    assert.equal(info.about, 'A fox');
    // preview of a big smooth sheet: drawn here (PNG)
    const p = await call('pet_preview', { id: 'codex-fox', anims: ['idle'], frames: 2 });
    assert.ok(p.image);
    // a Codex pet with an index outside the atlas is refused
    const badZip = zipFiles([
      { name: 'pet.json', data: Buffer.from(JSON.stringify({ id: 'x', spritesheetPath: 's.png', animations: { idle: { frames: [999] } } })) },
      { name: 's.png', data: encodePng(createRgba(4, 4)) },
    ]);
    fs.writeFileSync(f, badZip);
    assert.match(((await callTool(pets, 'pet_import', { src: f })).content[0] as { text: string }).text, /^codex-frame-index/);
  });

  await test('files() for the views: pack.json text + data URLs and the pack version', () => {
    const f = pets.packs.files('bun');
    assert.equal(JSON.parse(f.packJson).id, 'bun');
    assert.deepEqual(Object.keys(f.sheets).sort(), ['idle.png', 'tapLeft.png', 'thinking.png', 'working.png']);
    assert.match(f.sheets['idle.png'], /^data:image\/png;base64,/);
    assert.equal(f.version, pets.packs.info('bun')!.version);
    assert.throws(() => pets.packs.files('../bun'), /no pack/);
  });

  // ============================================================================================== the store
  await test('store link parsing (GitHub forms, raw links, local index URLs)', () => {
    assert.deepEqual(
      (({ key, rawRepo, ref, path: p, page }) => ({ key, rawRepo, ref, p, page }))(parseSourceLink('someone/pets')!),
      { key: 'someone/pets', rawRepo: 'https://raw.githubusercontent.com/someone/pets', ref: 'HEAD', p: '', page: 'https://github.com/someone/pets' },
    );
    const t = parseSourceLink('https://github.com/someone/pets/tree/dev/packs/')!;
    assert.equal(t.key, 'someone/pets@dev/packs');
    assert.equal(t.path, 'packs/');
    assert.equal(t.page, 'https://github.com/someone/pets/tree/dev/packs');
    const raw = parseSourceLink('https://raw.githubusercontent.com/a/b/main/x/index.json')!;
    assert.equal(raw.key, 'a/b@main/x');
    assert.equal(parseSourceLink('http://example.com/index.json'), null);
    assert.equal(parseSourceLink('not a link'), null);
    assert.equal(parseSourceLink('http://127.0.0.1:9/index.json')!.baseUrl, 'http://127.0.0.1:9/');
  });

  // a small store: index.json + zips served by python3 -m http.server from a temp folder
  const www = path.join(TMP, 'www');
  fs.mkdirSync(www, { recursive: true });
  const zipA = fs.readFileSync(exported);
  fs.writeFileSync(path.join(www, 'bun.zip'), zipA);
  const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
  const index = (pets0: unknown[]) => JSON.stringify({ format: 'antigem-pet-index', format_version: 1, pets: pets0 });
  const bunEntry = { id: 'bun', name: 'Bun', version: '1.0.0', zip: 'bun.zip', sha256: sha(zipA), size: zipA.length, authors: [{ name: 'Test' }], tags: ['rabbit'], preview: 'bun.png' };
  fs.writeFileSync(
    path.join(www, 'index.json'),
    index([
      bunEntry,
      { ...bunEntry, id: 'bun-bad', zip: 'bun.zip', sha256: 'a'.repeat(64) },
      { ...bunEntry, id: 'Not Valid' },
      { ...bunEntry, id: 'escape', zip: '../x.zip' },
      { ...bunEntry, id: 'community', repo: 'someone/pets' }, // no commit: refused
    ]),
  );
  let server: ChildProcess | null = null;
  const port = 30000 + Math.floor(Math.random() * 20000);
  const base = `http://127.0.0.1:${port}`;
  await test('python3 http.server for the store is up', async () => {
    server = spawn('python3', ['-I', '-m', 'http.server', String(port), '--bind', '127.0.0.1', '--directory', www], { stdio: 'ignore' });
    for (let i = 0; i < 50; i++) {
      const ok = await new Promise<boolean>((res) => http.get(`${base}/index.json`, (r) => res((r.resume(), r.statusCode === 200))).on('error', () => res(false)));
      if (ok) return;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error('server did not start');
  });

  await test('parseIndex keeps valid entries only', () => {
    const s = parseSourceLink(`${base}/index.json`)!;
    const list = parseIndex(s, fs.readFileSync(path.join(www, 'index.json'), 'utf8'));
    assert.deepEqual(
      list.map((e) => e.id),
      ['bun', 'bun-bad'],
    );
    assert.equal(list[0].zipUrl, `${base}/bun.zip`);
    assert.equal(list[0].previewUrl, `${base}/bun.png`);
    assert.deepEqual(list[0].authors, ['Test']);
    assert.throws(() => parseIndex(s, '{"format":"other"}'), /format must be antigem-pet-index/);
    assert.throws(() => parseIndex(s, '{"format":"antigem-pet-index","format_version":2}'), /newer AntiGem/);
  });

  await test('store: add source, list with states, install with SHA-256 check, wrong SHA refused, update shown', async () => {
    const bad = await callTool(pets, 'pet_store_add_source', { link: `${base}/missing/index.json` });
    assert.equal(bad.isError, true);
    assert.match((bad.content[0] as { text: string }).text, /no index.json there/);
    const add = await call('pet_store_add_source', { link: `${base}/index.json` });
    assert.equal(add.json.pets, 2);
    const sources = JSON.parse(fs.readFileSync(path.join(process.env.ANTIGEM_PETS_DIR!, 'store', 'sources.json'), 'utf8'));
    assert.deepEqual(sources, [`${base}/index.json`]);
    let l = await call('pet_store_list');
    // bun is installed already, but not from the store: "another pet with this id"
    assert.equal(l.json.pets.find((p: { id: string }) => p.id === 'bun').state, 'another pet with this id is installed');
    assert.equal(l.json.pets.find((p: { id: string }) => p.id === 'bun-bad').state, 'not installed');
    const inst = await call('pet_store_install', { id: 'bun', apply: true });
    assert.equal(inst.json.version, '1.0.0');
    assert.equal(inst.json.replaced, true);
    const meta = JSON.parse(fs.readFileSync(path.join(packDir('bun'), 'meta.json'), 'utf8'));
    assert.equal(meta.origin, 'store');
    assert.deepEqual(meta.store, { source: `${base}/index.json`, entry: 'bun', version: '1.0.0', sha256: sha(zipA) });
    l = await call('pet_store_list', { refresh: false });
    assert.equal(l.json.pets.find((p: { id: string }) => p.id === 'bun').state, 'installed');
    const wrong = await callTool(pets, 'pet_store_install', { id: 'bun-bad' });
    assert.equal(wrong.isError, true);
    assert.match((wrong.content[0] as { text: string }).text, /changed on the store while the list was loading/);
    assert.equal(pets.packs.info('bun-bad'), undefined);
    // a new zip on the store: the installed one shows Update
    const zipB = zipFiles([{ name: 'pack.json', data: fs.readFileSync(path.join(packDir('bun'), 'pack.json')) }, { name: 'README.txt', data: Buffer.from('v1.1') }, ...['idle.png', 'thinking.png', 'tapLeft.png', 'working.png'].map((n) => ({ name: n, data: fs.readFileSync(path.join(packDir('bun'), n)) }))]);
    fs.writeFileSync(path.join(www, 'bun.zip'), zipB);
    fs.writeFileSync(path.join(www, 'index.json'), index([{ ...bunEntry, version: '1.1.0', sha256: sha(zipB), size: zipB.length }]));
    l = await call('pet_store_list');
    assert.equal(l.json.pets.find((p: { id: string }) => p.id === 'bun').state, 'update');
    // the view's state
    const v = pets.store.view();
    assert.equal(v.entries[0].state, 'update');
    assert.equal(v.sources[0].key, `${base}/index.json`);
    assert.ok(v.fetchedAt > 0);
    const up = await call('pet_store_install', { id: 'bun' });
    assert.equal(up.json.version, '1.1.0');
    assert.equal(pets.store.view().entries[0].state, 'installed');
    // the cached list comes back offline in a new store object
    const again = new Pets({ builtInStore: false });
    assert.equal(again.store.all().length, 1);
    again.store.removeSource(`${base}/index.json`);
    assert.equal(again.store.allSources().length, 0);
  });

  await test('store pictures come through the host: data URL, saved copy, offline, not-a-picture refused', async () => {
    const png = fs.readFileSync(path.join(packDir('bun'), 'idle.png'));
    fs.writeFileSync(path.join(www, 'bun.png'), png);
    const e = pets.store.all().find((x) => x.id === 'bun')!;
    assert.equal(e.previewUrl, `${base}/bun.png`);
    const url = await pets.store.picture(e);
    assert.ok(url?.startsWith('data:image/png;base64,'), String(url).slice(0, 40));
    assert.ok(Buffer.from(url!.split(',')[1], 'base64').equals(png));
    const saved = path.join(process.env.ANTIGEM_PETS_DIR!, 'store', 'pictures');
    assert.equal(fs.readdirSync(saved).length, 1);
    // the same link again: one download for the whole store
    assert.equal(await pets.store.picture(e), url);
    // not a picture, or missing: no picture (and nothing kept), asked again next time
    assert.equal(await pets.store.picture({ ...e, previewUrl: `${base}/index.json` }), null);
    assert.equal(await pets.store.picture({ ...e, previewUrl: `${base}/missing.png` }), null);
    assert.equal(fs.readdirSync(saved).length, 1);
    // offline: the saved copy
    if (server) (server as ChildProcess).kill();
    server = null;
    await new Promise((r) => setTimeout(r, 300));
    (pets.store as unknown as { pictures: Map<string, unknown> }).pictures.clear();
    assert.equal(await pets.store.picture(e), url);
    assert.equal(await pets.store.picture({ ...e, previewUrl: `${base}/other.png` }), null);
  });

  if (server) (server as ChildProcess).kill();
  pets.dispose();
  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

void main();
