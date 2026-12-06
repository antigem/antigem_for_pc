// A plain RGBA picture (8 bits per channel, straight alpha) and the few drawing steps picture pets need on the host:
// copy, crop, composite, scale for previews, and finding the opaque part. No canvas in Node, so this is all by hand.
import { createHash } from 'node:crypto';

export interface Rgba {
  width: number;
  height: number;
  /** width × height × 4 bytes: R, G, B, A. */
  data: Uint8Array;
}

export function createRgba(width: number, height: number): Rgba {
  if (width <= 0 || height <= 0) throw new Error(`picture size ${width}×${height}`);
  return { width, height, data: new Uint8Array(width * height * 4) };
}

export const cloneRgba = (img: Rgba): Rgba => ({ width: img.width, height: img.height, data: new Uint8Array(img.data) });

/** A part of [img] (clipped to it; outside is transparent). */
export function crop(img: Rgba, x: number, y: number, w: number, h: number): Rgba {
  const out = createRgba(w, h);
  blit(out, img, -x, -y, 'src');
  return out;
}

/**
 * Draws [src] at (dx, dy) on [dst], clipped. 'src' replaces the pixels (APNG blend SOURCE, a transparent sheet), 'over'
 * composites with alpha.
 */
export function blit(dst: Rgba, src: Rgba, dx: number, dy: number, mode: 'src' | 'over') {
  const x0 = Math.max(0, dx);
  const y0 = Math.max(0, dy);
  const x1 = Math.min(dst.width, dx + src.width);
  const y1 = Math.min(dst.height, dy + src.height);
  if (x1 <= x0 || y1 <= y0) return;
  const d = dst.data;
  const s = src.data;
  for (let y = y0; y < y1; y++) {
    let di = (y * dst.width + x0) * 4;
    let si = ((y - dy) * src.width + (x0 - dx)) * 4;
    if (mode === 'src') {
      d.set(s.subarray(si, si + (x1 - x0) * 4), di);
      continue;
    }
    for (let x = x0; x < x1; x++, di += 4, si += 4) over(d, di, s[si], s[si + 1], s[si + 2], s[si + 3]);
  }
}

/** Source-over of one straight-alpha colour onto d[i..i+3]. */
function over(d: Uint8Array, i: number, r: number, g: number, b: number, a: number) {
  if (a === 0) return;
  if (a === 255) {
    d[i] = r;
    d[i + 1] = g;
    d[i + 2] = b;
    d[i + 3] = 255;
    return;
  }
  const da = d[i + 3];
  const outA = a + (da * (255 - a)) / 255;
  if (outA <= 0) return;
  const k = (da * (255 - a)) / 255;
  d[i] = Math.round((r * a + d[i] * k) / outA);
  d[i + 1] = Math.round((g * a + d[i + 1] * k) / outA);
  d[i + 2] = Math.round((b * a + d[i + 2] * k) / outA);
  d[i + 3] = Math.round(outA);
}

/** Makes a rectangle transparent (clipped). */
export function clearRect(img: Rgba, x: number, y: number, w: number, h: number) {
  const x0 = Math.max(0, x);
  const y0 = Math.max(0, y);
  const x1 = Math.min(img.width, x + w);
  const y1 = Math.min(img.height, y + h);
  for (let yy = y0; yy < y1; yy++) img.data.fill(0, (yy * img.width + x0) * 4, (yy * img.width + x1) * 4);
}

export function fillRect(img: Rgba, x: number, y: number, w: number, h: number, rgba: [number, number, number, number]) {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(img.width, Math.floor(x + w));
  const y1 = Math.min(img.height, Math.floor(y + h));
  for (let yy = y0; yy < y1; yy++) for (let xx = x0; xx < x1; xx++) over(img.data, (yy * img.width + xx) * 4, rgba[0], rgba[1], rgba[2], rgba[3]);
}

/** A one-pixel outline. */
export function strokeRect(img: Rgba, x: number, y: number, w: number, h: number, rgba: [number, number, number, number]) {
  fillRect(img, x, y, w, 1, rgba);
  fillRect(img, x, y + h - 1, w, 1, rgba);
  fillRect(img, x, y + 1, 1, h - 2, rgba);
  fillRect(img, x + w - 1, y + 1, 1, h - 2, rgba);
}

/** The smallest box holding every non-transparent pixel ([right] / [bottom] exclusive), or null when it is empty. */
export function opaqueBounds(img: Rgba): { left: number; top: number; right: number; bottom: number } | null {
  const { width: w, height: h, data } = img;
  let l = w;
  let t = h;
  let r = -1;
  let b = -1;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (data[(y * w + x) * 4 + 3] !== 0) {
        if (x < l) l = x;
        if (x > r) r = x;
        if (y < t) t = y;
        b = y;
      }
  return r < 0 ? null : { left: l, top: t, right: r + 1, bottom: b + 1 };
}

/** A key that is equal for pixel-identical pictures (frames stored once). */
export function pixelKey(img: Rgba): string {
  return `${img.width}x${img.height}:` + createHash('sha1').update(img.data).digest('hex');
}

/**
 * Draws the [sx, sy, sw, sh] part of [src] into the [dx, dy, dw, dh] box of [dst] (floats allowed), composited over
 * what is there. [smooth] false = whole pixels (pixel art); true = an area average (good when shrinking).
 */
export function drawScaled(dst: Rgba, src: Rgba, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number, smooth: boolean) {
  if (sw <= 0 || sh <= 0 || dw <= 0 || dh <= 0) return;
  const kx = sw / dw;
  const ky = sh / dh;
  const x0 = Math.max(0, Math.floor(dx));
  const y0 = Math.max(0, Math.floor(dy));
  const x1 = Math.min(dst.width, Math.ceil(dx + dw));
  const y1 = Math.min(dst.height, Math.ceil(dy + dh));
  // samples per destination pixel and axis when smoothing (more when shrinking a lot)
  const nx = smooth ? Math.min(6, Math.max(1, Math.ceil(kx))) : 1;
  const ny = smooth ? Math.min(6, Math.max(1, Math.ceil(ky))) : 1;
  const s = src.data;
  for (let y = y0; y < y1; y++) {
    for (let x = x0; x < x1; x++) {
      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;
      let n = 0;
      for (let j = 0; j < ny; j++) {
        const fy = sy + (y + (j + 0.5) / ny - dy) * ky;
        const py = Math.floor(fy);
        if (py < sy || py >= sy + sh || py < 0 || py >= src.height) continue;
        for (let i = 0; i < nx; i++) {
          const fx = sx + (x + (i + 0.5) / nx - dx) * kx;
          const px = Math.floor(fx);
          n++;
          if (px < sx || px >= sx + sw || px < 0 || px >= src.width) continue;
          const o = (py * src.width + px) * 4;
          const al = s[o + 3];
          r += s[o] * al;
          g += s[o + 1] * al;
          b += s[o + 2] * al;
          a += al;
        }
      }
      if (!n || a === 0) continue;
      over(dst.data, (y * dst.width + x) * 4, Math.round(r / a), Math.round(g / a), Math.round(b / a), Math.round(a / n));
    }
  }
}
