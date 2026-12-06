// pet_preview's picture (port of PetMcp.preview): one row per animation, its distinct frames left to right, drawn from
// the pack's sheets (pixel art with whole pixels). PNG sheets are drawn here; a pack with WebP sheets is drawn by an
// open AntiGem view from an SVG that places the sheets (Node can't decode WebP). Row labels are drawn only on that
// path; the tool's text always lists the rows in order.
import fs from 'node:fs';
import path from 'node:path';
import type { PackManifest, PAnim } from '../../../shared/petPack';
import { createRgba, drawScaled, fillRect, strokeRect, type Rgba } from './codec/image';
import { decodePng, encodePng } from './codec/png';
import { imageInfo, IMAGE_MIME } from './codec/size';
import type { FrameContext } from './frames';

export interface PreviewRow {
  name: string;
  frames: number;
  ms: number;
  loop: boolean;
}

export interface Preview {
  png: Buffer | null;
  rows: PreviewRow[];
  /** Why there is no picture. */
  note?: string;
}

const BG: [number, number, number, number] = [236, 238, 244, 255];
const FRAME: [number, number, number, number] = [200, 202, 214, 255];

export async function packPreview(dir: string, m: PackManifest, only: string[] | null, maxFrames: number, ctx: FrameContext): Promise<Preview> {
  const anims = [...m.animations.values()].filter((a) => !only || only.includes(a.name)).slice(0, 24);
  const rows = anims.map((a) => ({ name: a.name, frames: a.frames.length, ms: a.totalMs, loop: a.loop }));
  if (!anims.length) return { png: null, rows, note: 'no such animations' };
  const sheets = new Map<string, Buffer | null>();
  for (const a of anims) {
    if (sheets.has(a.sheet)) continue;
    try {
      sheets.set(a.sheet, fs.readFileSync(path.join(dir, a.sheet)));
    } catch {
      sheets.set(a.sheet, null);
    }
  }
  const allPng = [...sheets.values()].every((b) => !b || imageInfo(b)?.format === 'png');
  if (allPng) return { png: encodePng(drawLocal(m, anims, sheets, maxFrames)), rows };
  if (!ctx.rasterize) return { png: null, rows, note: 'this pack has WebP sheets: open AntiGem to get its picture' };
  const g = geometry(m, anims, maxFrames, 150);
  try {
    return { png: encodePng(await ctx.rasterize(previewSvg(m, anims, sheets, g), g.w, g.h)), rows };
  } catch (e) {
    return { png: null, rows, note: e instanceof Error ? e.message : String(e) };
  }
}

interface Geometry {
  cellH: number;
  cellW: number;
  gap: number;
  labelW: number;
  cols: number;
  sx: number;
  w: number;
  h: number;
}

function geometry(m: PackManifest, anims: PAnim[], maxFrames: number, labelW: number): Geometry {
  const cellH = 96;
  const gap = 8;
  const sx = cellH / Math.max(1, m.canvasH);
  const cellW = Math.max(24, Math.round(m.canvasW * sx));
  const cols = Math.min(maxFrames, Math.max(...anims.map((a) => new Set(a.frames.map((f) => f.cell)).size)));
  return { cellH, cellW, gap, labelW, cols, sx, w: Math.min(2000, labelW + cols * (cellW + gap) + gap), h: Math.min(3000, anims.length * (cellH + gap * 2) + gap) };
}

const cellsOf = (a: PAnim, cols: number) => [...new Set(a.frames.map((f) => f.cell))].slice(0, cols);

function drawLocal(m: PackManifest, anims: PAnim[], files: Map<string, Buffer | null>, maxFrames: number): Rgba {
  const g = geometry(m, anims, maxFrames, 0);
  const out = createRgba(g.w, g.h);
  fillRect(out, 0, 0, g.w, g.h, BG);
  const decoded = new Map<string, Rgba | null>();
  anims.forEach((a, row) => {
    const y = g.gap + row * (g.cellH + g.gap * 2);
    if (!decoded.has(a.sheet)) {
      const b = files.get(a.sheet);
      let img: Rgba | null = null;
      try {
        img = b ? decodePng(b, { maxSide: 4096 }) : null;
      } catch {
        img = null;
      }
      decoded.set(a.sheet, img);
    }
    const sheet = decoded.get(a.sheet);
    cellsOf(a, g.cols).forEach((cell, i) => {
      const x = g.labelW + g.gap + i * (g.cellW + g.gap);
      strokeRect(out, x, y, g.cellW, g.cellH, FRAME);
      if (!sheet) return;
      const srcX = (cell % a.cols) * a.frameW;
      const srcY = Math.floor(cell / a.cols) * a.frameH;
      drawScaled(out, sheet, srcX, srcY, a.frameW, a.frameH, x + a.box.x * g.sx, y + a.box.y * g.sx, a.box.w * g.sx, a.box.h * g.sx, !m.pixelArt);
    });
  });
  return out;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** The same picture as an SVG (with row labels), for a view to draw. */
function previewSvg(m: PackManifest, anims: PAnim[], files: Map<string, Buffer | null>, g: Geometry): string {
  const defs: string[] = [];
  const ids = new Map<string, { id: string; w: number; h: number }>();
  for (const [name, b] of files) {
    const info = b ? imageInfo(b) : null;
    if (!b || !info) continue;
    const id = `s${ids.size}`;
    ids.set(name, { id, w: info.width, h: info.height });
    defs.push(`<image id="${id}" width="${info.width}" height="${info.height}" href="data:${IMAGE_MIME[info.format]};base64,${b.toString('base64')}"/>`);
  }
  const body: string[] = [];
  const render = m.pixelArt ? ' style="image-rendering:pixelated"' : '';
  anims.forEach((a, row) => {
    const y = g.gap + row * (g.cellH + g.gap * 2);
    body.push(`<text x="8" y="${y + 24}" font-family="sans-serif" font-size="16" fill="#1e1e32">${esc(a.name)}</text>`);
    body.push(`<text x="8" y="${y + 44}" font-family="sans-serif" font-size="12" fill="#5a5a6e">${a.frames.length} f · ${a.totalMs} ms${a.loop ? '' : ' · once'}</text>`);
    const s = ids.get(a.sheet);
    cellsOf(a, g.cols).forEach((cell, i) => {
      const x = g.labelW + g.gap + i * (g.cellW + g.gap);
      body.push(`<rect x="${x + 0.5}" y="${y + 0.5}" width="${g.cellW - 1}" height="${g.cellH - 1}" fill="none" stroke="#c8cad6"/>`);
      if (!s) return;
      const srcX = (cell % a.cols) * a.frameW;
      const srcY = Math.floor(cell / a.cols) * a.frameH;
      body.push(
        `<svg x="${x + a.box.x * g.sx}" y="${y + a.box.y * g.sx}" width="${a.box.w * g.sx}" height="${a.box.h * g.sx}" viewBox="${srcX} ${srcY} ${a.frameW} ${a.frameH}" preserveAspectRatio="none"${render}><use href="#${s.id}"/></svg>`,
      );
    });
  });
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${g.w}" height="${g.h}" viewBox="0 0 ${g.w} ${g.h}">` +
    `<defs>${defs.join('')}</defs><rect width="${g.w}" height="${g.h}" fill="#eceef4"/>${body.join('')}</svg>`
  );
}
