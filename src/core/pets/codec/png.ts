// PNG on Node's zlib (no dependencies): a decoder for every colour type and bit depth (1–16 bits, palette + tRNS,
// Adam7 interlace) to 8-bit RGBA, and an RGBA 8-bit encoder. Colour profiles and gamma are ignored (browsers mostly
// do the same for sprites). The chunk helpers are shared with the APNG decoder.
import zlib from 'node:zlib';
import { createRgba, type Rgba } from './image';

export const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

export function crc32(parts: Uint8Array[]): number {
  let c = 0xffffffff;
  for (const buf of parts) for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

export interface PngChunk {
  type: string;
  data: Buffer;
}

/** One chunk as written in a file: length, type, data, CRC. */
export function pngChunk(type: string, data: Uint8Array): Buffer {
  const head = Buffer.alloc(8);
  head.writeUInt32BE(data.length, 0);
  head.write(type, 4, 'latin1');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32([head.subarray(4, 8), data]), 0);
  return Buffer.concat([head, data, crc]);
}

export const isPng = (b: Uint8Array) => b.length >= 8 && Buffer.from(b.buffer, b.byteOffset, 8).equals(PNG_SIG);

/** The chunks up to IEND (a truncated last chunk is dropped). */
export function readChunks(buf: Buffer): PngChunk[] {
  if (!isPng(buf)) throw new Error('not a PNG');
  const out: PngChunk[] = [];
  let p = 8;
  while (p + 12 <= buf.length) {
    const len = buf.readUInt32BE(p);
    const type = buf.toString('latin1', p + 4, p + 8);
    if (len > buf.length - p - 12) break;
    out.push({ type, data: buf.subarray(p + 8, p + 8 + len) });
    p += 12 + len;
    if (type === 'IEND') break;
  }
  return out;
}

export interface PngHeader {
  width: number;
  height: number;
  bitDepth: number;
  colorType: number;
  interlace: number;
}

export function parseIhdr(d: Buffer): PngHeader {
  if (d.length < 13) throw new Error('PNG without a proper IHDR');
  const h: PngHeader = { width: d.readUInt32BE(0), height: d.readUInt32BE(4), bitDepth: d[8], colorType: d[9], interlace: d[12] };
  if (d[10] !== 0 || d[11] !== 0) throw new Error('unknown PNG compression or filter method');
  return h;
}

const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
const DEPTHS: Record<number, number[]> = { 0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16] };
/** Adam7: x0, y0, dx, dy of each pass. */
const ADAM7 = [
  [0, 0, 8, 8],
  [4, 0, 8, 8],
  [0, 4, 4, 8],
  [2, 0, 4, 4],
  [0, 2, 2, 4],
  [1, 0, 2, 2],
  [0, 1, 1, 2],
];

export interface DecodeLimits {
  /** Largest width or height accepted (default 16384). */
  maxSide?: number;
  /** Largest width × height × 4 accepted (default 256 MB). */
  maxBytes?: number;
}

/** A PNG file → RGBA (the first frame of an APNG: its default image). */
export function decodePng(buf: Buffer, limits: DecodeLimits = {}): Rgba {
  const chunks = readChunks(buf);
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  if (!ihdr) throw new Error('PNG without IHDR');
  const hdr = parseIhdr(ihdr.data);
  const idat = Buffer.concat(chunks.filter((c) => c.type === 'IDAT').map((c) => c.data));
  if (!idat.length) throw new Error('PNG without image data');
  return decodeImageData(hdr, chunks.find((c) => c.type === 'PLTE')?.data ?? null, chunks.find((c) => c.type === 'tRNS')?.data ?? null, idat, limits);
}

/** The pixels of one zlib image stream with [hdr]'s format (also used for APNG frames). */
export function decodeImageData(hdr: PngHeader, plte: Buffer | null, trns: Buffer | null, idat: Buffer, limits: DecodeLimits = {}): Rgba {
  const { width: w, height: h, bitDepth: depth, colorType: ct } = hdr;
  const maxSide = limits.maxSide ?? 16384;
  if (w <= 0 || h <= 0 || w > maxSide || h > maxSide) throw new Error(`PNG size ${w}×${h}`);
  if (w * h * 4 > (limits.maxBytes ?? 256 * 1024 * 1024)) throw new Error(`PNG ${w}×${h} is too big decoded`);
  const ch = CHANNELS[ct];
  if (!ch || !DEPTHS[ct].includes(depth)) throw new Error(`PNG colour type ${ct} with ${depth}-bit samples is not valid`);
  if (ct === 3 && !plte) throw new Error('palette PNG without PLTE');
  if (hdr.interlace > 1) throw new Error('unknown PNG interlace method');
  const bitsPP = ch * depth;
  const bpp = Math.max(1, bitsPP >> 3);
  const passes = hdr.interlace === 1 ? ADAM7 : [[0, 0, 1, 1]];
  let total = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((w - x0) / dx);
    const ph = Math.ceil((h - y0) / dy);
    if (pw > 0 && ph > 0) total += ph * (1 + Math.ceil((pw * bitsPP) / 8));
  }
  let raw: Buffer;
  try {
    raw = zlib.inflateSync(idat, { maxOutputLength: total + 1024 });
  } catch (e) {
    throw new Error(`PNG image data is damaged (${e instanceof Error ? e.message : String(e)})`);
  }
  if (raw.length < total) throw new Error('PNG image data is cut short');

  const out = createRgba(w, h);
  const o = out.data;
  // palette (+ tRNS alphas)
  const pal = new Uint8Array(256 * 4);
  // an index past the palette is drawn opaque black
  const palN = plte ? Math.min(256, Math.floor(plte.length / 3)) : 0;
  if (plte) {
    for (let i = 0; i < palN; i++) {
      pal[i * 4] = plte[i * 3];
      pal[i * 4 + 1] = plte[i * 3 + 1];
      pal[i * 4 + 2] = plte[i * 3 + 2];
      pal[i * 4 + 3] = ct === 3 && trns && i < trns.length ? trns[i] : 255;
    }
  }
  // tRNS for grey / RGB: one colour (at the file's bit depth) is transparent
  const keyG = ct === 0 && trns && trns.length >= 2 ? trns.readUInt16BE(0) : -1;
  const keyR = ct === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(0) : -1;
  const keyGr = ct === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(2) : -1;
  const keyB = ct === 2 && trns && trns.length >= 6 ? trns.readUInt16BE(4) : -1;
  const maxV = (1 << depth) - 1;
  const to8 = (v: number) => (depth === 16 ? (v * 255 + 32895) >> 16 : depth === 8 ? v : Math.round((v * 255) / maxV));

  let pos = 0;
  for (const [x0, y0, dx, dy] of passes) {
    const pw = Math.ceil((w - x0) / dx);
    const ph = Math.ceil((h - y0) / dy);
    if (pw <= 0 || ph <= 0) continue;
    const rowBytes = Math.ceil((pw * bitsPP) / 8);
    let prev: Buffer | null = null;
    for (let y = 0; y < ph; y++) {
      const ft = raw[pos];
      const row = raw.subarray(pos + 1, pos + 1 + rowBytes);
      unfilter(row, prev, bpp, ft);
      prev = row;
      pos += 1 + rowBytes;
      const oy = y0 + y * dy;
      for (let x = 0; x < pw; x++) {
        const oi = (oy * w + x0 + x * dx) * 4;
        if (depth < 8) {
          const bit = x * depth;
          const v = (row[bit >> 3] >> (8 - depth - (bit & 7))) & maxV;
          if (ct === 3) {
            o[oi] = pal[v * 4];
            o[oi + 1] = pal[v * 4 + 1];
            o[oi + 2] = pal[v * 4 + 2];
            o[oi + 3] = v < palN ? pal[v * 4 + 3] : 255;
          } else {
            const g = to8(v);
            o[oi] = o[oi + 1] = o[oi + 2] = g;
            o[oi + 3] = v === keyG ? 0 : 255;
          }
          continue;
        }
        const s = (i: number) => (depth === 16 ? row.readUInt16BE((x * ch + i) * 2) : row[x * ch + i]);
        switch (ct) {
          case 0: {
            const v = s(0);
            o[oi] = o[oi + 1] = o[oi + 2] = to8(v);
            o[oi + 3] = v === keyG ? 0 : 255;
            break;
          }
          case 2: {
            const r = s(0);
            const g = s(1);
            const b = s(2);
            o[oi] = to8(r);
            o[oi + 1] = to8(g);
            o[oi + 2] = to8(b);
            o[oi + 3] = r === keyR && g === keyGr && b === keyB ? 0 : 255;
            break;
          }
          case 3: {
            const v = row[x];
            o[oi] = pal[v * 4];
            o[oi + 1] = pal[v * 4 + 1];
            o[oi + 2] = pal[v * 4 + 2];
            o[oi + 3] = v < palN ? pal[v * 4 + 3] : 255;
            break;
          }
          case 4: {
            const g = to8(s(0));
            o[oi] = o[oi + 1] = o[oi + 2] = g;
            o[oi + 3] = to8(s(1));
            break;
          }
          default: {
            o[oi] = to8(s(0));
            o[oi + 1] = to8(s(1));
            o[oi + 2] = to8(s(2));
            o[oi + 3] = to8(s(3));
          }
        }
      }
    }
  }
  return out;
}

function paeth(a: number, b: number, c: number) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Undoes one row's filter in place ([prev]: the row above, already unfiltered, or null for the first). */
function unfilter(row: Buffer, prev: Buffer | null, bpp: number, ft: number) {
  const n = row.length;
  switch (ft) {
    case 0:
      return;
    case 1:
      for (let i = bpp; i < n; i++) row[i] = (row[i] + row[i - bpp]) & 0xff;
      return;
    case 2:
      if (prev) for (let i = 0; i < n; i++) row[i] = (row[i] + prev[i]) & 0xff;
      return;
    case 3:
      for (let i = 0; i < n; i++) row[i] = (row[i] + (((i >= bpp ? row[i - bpp] : 0) + (prev ? prev[i] : 0)) >> 1)) & 0xff;
      return;
    case 4:
      for (let i = 0; i < n; i++) row[i] = (row[i] + paeth(i >= bpp ? row[i - bpp] : 0, prev ? prev[i] : 0, i >= bpp && prev ? prev[i - bpp] : 0)) & 0xff;
      return;
    default:
      throw new Error(`PNG row filter ${ft} is not valid`);
  }
}

/** RGBA → an 8-bit RGBA PNG (each row's filter picked by the usual smallest-sum rule). */
export function encodePng(img: Rgba, level = 6): Buffer {
  const { width: w, height: h, data } = img;
  const stride = w * 4;
  const out = Buffer.alloc(h * (stride + 1));
  const trial = Buffer.alloc(stride);
  const best = Buffer.alloc(stride);
  for (let y = 0; y < h; y++) {
    const cur = data.subarray(y * stride, (y + 1) * stride);
    const up = y > 0 ? data.subarray((y - 1) * stride, y * stride) : null;
    let bestType = 0;
    let bestSum = Infinity;
    for (let ft = 0; ft <= 4; ft++) {
      let sum = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 4 ? cur[i - 4] : 0;
        const b = up ? up[i] : 0;
        const c = i >= 4 && up ? up[i - 4] : 0;
        const pred = ft === 0 ? 0 : ft === 1 ? a : ft === 2 ? b : ft === 3 ? (a + b) >> 1 : paeth(a, b, c);
        const v = (cur[i] - pred) & 0xff;
        trial[i] = v;
        sum += v < 128 ? v : 256 - v;
        if (sum >= bestSum) break;
      }
      if (sum < bestSum) {
        bestSum = sum;
        bestType = ft;
        trial.copy(best);
      }
    }
    out[y * (stride + 1)] = bestType;
    best.copy(out, y * (stride + 1) + 1);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([PNG_SIG, pngChunk('IHDR', ihdr), pngChunk('IDAT', zlib.deflateSync(out, { level })), pngChunk('IEND', Buffer.alloc(0))]);
}
