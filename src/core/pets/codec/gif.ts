// Animated GIF → full RGBA frames (disposal applied) and their delays: a port of PackFrames.gif / lzw in the app.
// A GIF cut short keeps the frames read so far.
import type { Rgba } from './image';

export interface DecodedFrames {
  frames: Rgba[];
  /** Per frame, ms. */
  delays: number[];
}

class Truncated extends Error {}

export function decodeGif(b: Uint8Array, opts: { maxSide?: number; maxFrames?: number } = {}): DecodedFrames {
  const maxSide = opts.maxSide ?? 1024;
  const maxFrames = opts.maxFrames ?? 256;
  if (b.length < 13 || String.fromCharCode(b[0], b[1], b[2]) !== 'GIF') throw new Error('not a GIF');
  let p = 6;
  const u8 = () => {
    if (p >= b.length) throw new Truncated();
    return b[p++];
  };
  const u16 = () => {
    const v = u8();
    return v | (u8() << 8);
  };
  const w = u16();
  const h = u16();
  if (w <= 0 || h <= 0 || w > maxSide || h > maxSide) throw new Error(`GIF size ${w}×${h}`);
  const flags = u8();
  u8(); // background index (frames start transparent, as browsers draw them)
  u8();
  let global: Uint8Array | null = null;
  if (flags & 0x80) {
    const n = 2 << (flags & 7);
    global = table(b, p, n);
    p += 3 * n;
  }
  const canvas = new Uint8Array(w * h * 4);
  let previous: Uint8Array | null = null;
  const frames: Rgba[] = [];
  const delays: number[] = [];
  let delay = 100;
  let transparent = -1;
  let dispose = 0;
  try {
    loop: while (p < b.length) {
      switch (u8()) {
        case 0x21: {
          const label = u8();
          if (label === 0xf9) {
            const size = u8();
            const pf = u8();
            delay = u16() * 10;
            const ti = u8();
            p += size - 4;
            u8(); // terminator
            dispose = (pf >> 2) & 7;
            transparent = pf & 1 ? ti : -1;
          } else {
            for (;;) {
              const n = u8();
              if (n === 0) break;
              p += n;
            }
          }
          break;
        }
        case 0x2c: {
          const fx = u16();
          const fy = u16();
          const fw = u16();
          const fh = u16();
          const lf = u8();
          let tbl = global;
          if (lf & 0x80) {
            const n = 2 << (lf & 7);
            tbl = table(b, p, n);
            p += 3 * n;
          }
          if (!tbl) throw new Error('GIF without colours');
          const interlaced = (lf & 0x40) !== 0;
          const minCode = u8();
          const parts: Uint8Array[] = [];
          let size = 0;
          for (;;) {
            const n = u8();
            if (n === 0) break;
            if (p + n > b.length) throw new Truncated();
            parts.push(b.subarray(p, p + n));
            size += n;
            p += n;
          }
          const data = new Uint8Array(size);
          let at = 0;
          for (const part of parts) {
            data.set(part, at);
            at += part.length;
          }
          const idx = lzw(data, minCode, fw * fh);
          if (dispose === 3) previous = canvas.slice();
          const colours = tbl.length / 4;
          for (let i = 0; i < fw * fh; i++) {
            const c = idx[i];
            if (c === transparent) continue;
            let row = Math.floor(i / fw);
            if (interlaced) row = deinterlace(row, fh);
            const x = fx + (i % fw);
            const y = fy + row;
            if (x < w && y < h && c < colours) canvas.set(tbl.subarray(c * 4, c * 4 + 4), (y * w + x) * 4);
          }
          frames.push({ width: w, height: h, data: canvas.slice() });
          delays.push(delay <= 10 ? 100 : delay);
          if (frames.length > maxFrames) throw new Error(`GIF has over ${maxFrames} frames`);
          if (dispose === 2) {
            for (let y = fy; y < Math.min(h, fy + fh); y++) canvas.fill(0, (y * w + fx) * 4, (y * w + Math.min(w, fx + fw)) * 4);
          } else if (dispose === 3 && previous) canvas.set(previous);
          delay = 100;
          transparent = -1;
          dispose = 0;
          break;
        }
        default:
          // 0x3B (trailer) or anything unknown ends the picture
          break loop;
      }
    }
  } catch (e) {
    if (!(e instanceof Truncated)) throw e;
  }
  if (!frames.length) throw new Error('the GIF has no frames');
  return { frames, delays };
}

/** A colour table as RGBA (opaque). */
function table(b: Uint8Array, at: number, n: number): Uint8Array {
  const t = new Uint8Array(n * 4);
  for (let i = 0; i < n; i++) {
    const o = at + i * 3;
    if (o + 2 >= b.length) continue;
    t[i * 4] = b[o];
    t[i * 4 + 1] = b[o + 1];
    t[i * 4 + 2] = b[o + 2];
    t[i * 4 + 3] = 255;
  }
  return t;
}

function deinterlace(row: number, h: number): number {
  const p1 = Math.floor((h + 7) / 8);
  const p2 = Math.floor((h + 3) / 8);
  const p3 = Math.floor((h + 1) / 4);
  if (row < p1) return row * 8;
  if (row < p1 + p2) return (row - p1) * 8 + 4;
  if (row < p1 + p2 + p3) return (row - p1 - p2) * 4 + 2;
  return (row - p1 - p2 - p3) * 2 + 1;
}

function lzw(data: Uint8Array, minCode: number, n: number): Uint8Array {
  const out = new Uint8Array(n);
  if (minCode < 1 || minCode > 11) return out;
  const clear = 1 << minCode;
  const end = clear + 1;
  const prefix = new Int32Array(4096);
  const suffix = new Uint8Array(4096);
  const stack = new Uint8Array(4097);
  let codeSize = minCode + 1;
  let next = clear + 2;
  let old = -1;
  let first = 0;
  let bits = 0;
  let acc = 0;
  let o = 0;
  let i = 0;
  for (let k = 0; k < clear; k++) suffix[k] = k;
  while (o < n) {
    while (bits < codeSize) {
      if (i >= data.length) return out;
      acc |= data[i++] << bits;
      bits += 8;
    }
    const code = acc & ((1 << codeSize) - 1);
    acc >>>= codeSize;
    bits -= codeSize;
    if (code === clear) {
      codeSize = minCode + 1;
      next = clear + 2;
      old = -1;
      continue;
    }
    if (code === end) break;
    if (old === -1) {
      out[o++] = suffix[code];
      old = code;
      first = code;
      continue;
    }
    let c = code;
    let sp = 0;
    if (c >= next) {
      stack[sp++] = first;
      c = old;
    }
    // a damaged stream must not loop forever
    while (c >= clear && sp < 4096) {
      stack[sp++] = suffix[c];
      c = prefix[c];
    }
    first = suffix[c];
    stack[sp++] = first;
    if (next < 4096) {
      prefix[next] = old;
      suffix[next] = first;
      next++;
      if (next === 1 << codeSize && codeSize < 12) codeSize++;
    }
    old = code;
    while (sp > 0 && o < n) out[o++] = stack[--sp];
  }
  return out;
}
