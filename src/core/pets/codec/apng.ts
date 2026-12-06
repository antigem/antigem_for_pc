// APNG → full RGBA frames (blend and dispose applied) and their delays: a port of PackFrames.apng in the app. A plain
// PNG is one frame of 100 ms. Frames are decoded straight from their fdAT data with the shared PNG decoder.
import { blit, clearRect, cloneRgba, createRgba, type Rgba } from './image';
import { decodeImageData, decodePng, parseIhdr, readChunks } from './png';
import type { DecodedFrames } from './gif';

export function decodeApng(b: Buffer, opts: { maxSide?: number; maxFrames?: number } = {}): DecodedFrames {
  const maxSide = opts.maxSide ?? 1024;
  const maxFrames = opts.maxFrames ?? 256;
  const chunks = readChunks(b);
  const ihdr = chunks.find((c) => c.type === 'IHDR');
  if (!ihdr) throw new Error('PNG without IHDR');
  const hdr = parseIhdr(ihdr.data);
  const { width: w, height: h } = hdr;
  if (w <= 0 || h <= 0 || w > maxSide || h > maxSide) throw new Error(`PNG size ${w}×${h}`);
  if (!chunks.some((c) => c.type === 'acTL')) return { frames: [decodePng(b, { maxSide })], delays: [100] };
  const plte = chunks.find((c) => c.type === 'PLTE')?.data ?? null;
  const trns = chunks.find((c) => c.type === 'tRNS')?.data ?? null;
  const canvas = createRgba(w, h);
  const frames: Rgba[] = [];
  const delays: number[] = [];
  let i = 0;
  while (i < chunks.length) {
    const c = chunks[i];
    if (c.type !== 'fcTL' || c.data.length < 26) {
      i++;
      continue;
    }
    const d = c.data;
    const fw = d.readUInt32BE(4);
    const fh = d.readUInt32BE(8);
    const fx = d.readUInt32BE(12);
    const fy = d.readUInt32BE(16);
    const num = d.readUInt16BE(20);
    const den = d.readUInt16BE(22) || 100;
    const dispose = d[24];
    const blend = d[25];
    const parts: Buffer[] = [];
    let j = i + 1;
    while (j < chunks.length && chunks[j].type !== 'fcTL' && chunks[j].type !== 'IEND') {
      if (chunks[j].type === 'IDAT') parts.push(chunks[j].data);
      else if (chunks[j].type === 'fdAT' && chunks[j].data.length > 4) parts.push(chunks[j].data.subarray(4));
      j++;
    }
    if (!parts.length) throw new Error('an APNG frame has no image data');
    let part: Rgba;
    try {
      part = decodeImageData({ ...hdr, width: fw, height: fh }, plte, trns, Buffer.concat(parts), { maxSide });
    } catch (e) {
      throw new Error(`an APNG frame could not be decoded (${e instanceof Error ? e.message : String(e)})`);
    }
    const before = dispose === 2 ? cloneRgba(canvas) : null;
    blit(canvas, part, fx, fy, blend === 0 ? 'src' : 'over');
    frames.push(cloneRgba(canvas));
    delays.push(Math.max(16, Math.trunc((num * 1000) / den)));
    if (dispose === 1) clearRect(canvas, fx, fy, fw, fh);
    else if (dispose === 2 && before) canvas.data.set(before.data);
    if (frames.length > maxFrames) throw new Error(`APNG has over ${maxFrames} frames`);
    i = j;
  }
  if (!frames.length) throw new Error('the APNG has no frames');
  return { frames, delays };
}
