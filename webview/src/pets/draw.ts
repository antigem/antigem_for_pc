// A small Compose-like DrawScope on a canvas 2D context, so the app's pet drawers (ui/components/pet/Pet*.kt) port
// almost line by line: Color(0xAARRGGBB) with copy(alpha), Path (moveTo / lineTo / quadraticTo / cubicTo / close /
// reset), Stroke, Brush.verticalGradient / radialGradient, and drawPath / drawCircle / drawOval / drawRoundRect /
// drawRect / drawLine / drawArc / withTransform with Compose's defaults (a rotate / scale pivot defaults to the
// centre of the drawing area, as in Compose). Kotlin's named arguments become one options object.
//
// Angles are degrees, 0 = 3 o'clock, clockwise (y points down), as in Compose.

const DEG = Math.PI / 180;

/** An ARGB colour (Compose's Color): `new Color(0xFF7A5CFF)`; `copy(alpha)` gives the same colour at another alpha. */
export class Color {
  readonly r: number;
  readonly g: number;
  readonly b: number;
  readonly a: number;
  private cssCache: string | null = null;

  constructor(argb: number);
  constructor(r: number, g: number, b: number, a?: number);
  constructor(x: number, g?: number, b?: number, a?: number) {
    if (g === undefined) {
      // 0xAARRGGBB: a number above 2^31, so no bit operators on the whole value
      this.a = Math.floor(x / 0x1000000) / 255;
      this.r = Math.floor(x / 0x10000) % 256;
      this.g = Math.floor(x / 0x100) % 256;
      this.b = x % 256;
    } else {
      this.r = x;
      this.g = g;
      this.b = b ?? 0;
      this.a = a ?? 1;
    }
  }

  /** The same colour with [alpha] (0..1), as Compose's `copy(alpha = …)`. */
  copy(alpha: number): Color {
    return new Color(this.r, this.g, this.b, alpha < 0 ? 0 : alpha > 1 ? 1 : alpha);
  }

  get alpha(): number {
    return this.a;
  }

  get css(): string {
    if (this.cssCache === null) this.cssCache = this.a >= 1 ? `rgb(${this.r},${this.g},${this.b})` : `rgba(${this.r},${this.g},${this.b},${+this.a.toFixed(4)})`;
    return this.cssCache;
  }

  static readonly White = new Color(255, 255, 255, 1);
  static readonly Black = new Color(0, 0, 0, 1);
  static readonly Transparent = new Color(0, 0, 0, 0);
}

export interface Offset {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export const Offset = (x: number, y: number): Offset => ({ x, y });
Offset.Zero = { x: 0, y: 0 } as Offset;
export const Size = (width: number, height: number): Size => ({ width, height });
/** Compose's CornerRadius(x, y = x). */
export const CornerRadius = (x: number, y: number = x) => ({ x, y });
export type CornerRadius = { x: number; y: number };
/** Compose's Rect(left, top, right, bottom). */
export const Rect = (left: number, top: number, right: number, bottom: number) => ({ left, top, right, bottom });
export type Rect = { left: number; top: number; right: number; bottom: number };

export type StrokeCap = 'butt' | 'round' | 'square';
export type StrokeJoin = 'miter' | 'round' | 'bevel';
export const StrokeCap = { Butt: 'butt', Round: 'round', Square: 'square' } as const;
export const StrokeJoin = { Miter: 'miter', Round: 'round', Bevel: 'bevel' } as const;

/** Compose's Stroke(width, miter = 4, cap = Butt, join = Miter). Fill = no style. */
export class Stroke {
  readonly width: number;
  readonly cap: StrokeCap;
  readonly join: StrokeJoin;
  readonly miter: number;
  constructor(o: { width?: number; cap?: StrokeCap; join?: StrokeJoin; miter?: number } = {}) {
    this.width = o.width ?? 0;
    this.cap = o.cap ?? 'butt';
    this.join = o.join ?? 'miter';
    this.miter = o.miter ?? 4;
  }
}
export type DrawStyle = Stroke | null | undefined;

/** Compose's Brush.verticalGradient / radialGradient (made into a CanvasGradient when drawn). */
export class Brush {
  private constructor(
    readonly kind: 'vertical' | 'radial',
    readonly colors: Color[],
    readonly a: number,
    readonly b: number,
    readonly cx = 0,
    readonly cy = 0,
  ) {}

  /** Top-to-bottom from [startY] to [endY] (Compose's defaults: 0 and the drawing's height, given as ±Infinity here). */
  static verticalGradient(o: { colors: Color[]; startY?: number; endY?: number }): Brush {
    return new Brush('vertical', o.colors, o.startY ?? 0, o.endY ?? Number.POSITIVE_INFINITY);
  }

  /** Round, from [center] out to [radius]. */
  static radialGradient(o: { colors: Color[]; center: Offset; radius: number }): Brush {
    return new Brush('radial', o.colors, 0, o.radius, o.center.x, o.center.y);
  }

  /** The gradient for [ctx] (made per draw: a brush's gradient lives in the space it is drawn in). */
  paint(ctx: CanvasRenderingContext2D, alpha: number, areaH: number): CanvasGradient {
    const g =
      this.kind === 'vertical'
        ? ctx.createLinearGradient(0, this.a, 0, Number.isFinite(this.b) ? this.b : areaH)
        : ctx.createRadialGradient(this.cx, this.cy, 0, this.cx, this.cy, Math.max(0.0001, this.b));
    const n = this.colors.length;
    this.colors.forEach((c, i) => g.addColorStop(n === 1 ? 0 : i / (n - 1), alpha >= 1 ? c.css : c.copy(c.a * alpha).css));
    return g;
  }
}

/** Compose's Path on a Path2D: built once, `reset()` starts it over (the dynamic shapes rebuild it every frame). */
export class Path {
  p = new Path2D();
  moveTo(x: number, y: number) {
    this.p.moveTo(x, y);
  }
  lineTo(x: number, y: number) {
    this.p.lineTo(x, y);
  }
  quadraticTo(x1: number, y1: number, x2: number, y2: number) {
    this.p.quadraticCurveTo(x1, y1, x2, y2);
  }
  /** Compose's quadraticBezierTo (same thing). */
  quadraticBezierTo(x1: number, y1: number, x2: number, y2: number) {
    this.p.quadraticCurveTo(x1, y1, x2, y2);
  }
  cubicTo(x1: number, y1: number, x2: number, y2: number, x3: number, y3: number) {
    this.p.bezierCurveTo(x1, y1, x2, y2, x3, y3);
  }
  close() {
    this.p.closePath();
  }
  reset() {
    this.p = new Path2D();
  }
  /** An oval in [r], counterclockwise as Compose's addOval(Rect) (it matters for the nonzero fill of overlaps). */
  addOval(r: Rect) {
    const rx = (r.right - r.left) / 2;
    const ry = (r.bottom - r.top) / 2;
    this.p.moveTo(r.left + 2 * rx, r.top + ry);
    this.p.ellipse(r.left + rx, r.top + ry, Math.abs(rx), Math.abs(ry), 0, 0, -Math.PI * 2, true);
    this.p.closePath();
  }
}

type Paint = Color | Brush;

/** What withTransform's first block may call (in this order, as in Compose). */
export interface Transform {
  translate(left?: number, top?: number): void;
  /** [degrees] clockwise around [pivot] (default: the centre of the drawing area). */
  rotate(degrees: number, pivot?: Offset): void;
  /** [sx] × [sy] around [pivot] (default: the centre of the drawing area); scale(s) = both. */
  scale(sx: number, sy?: number, pivot?: Offset): void;
}

/**
 * The drawing area: `size` is the canvas size in px of the drawing (not counting devicePixelRatio, which the caller
 * set on the context). Every draw call saves and restores the canvas state it changes.
 */
export class DrawScope implements Transform {
  size: Size;
  constructor(
    readonly ctx: CanvasRenderingContext2D,
    width: number,
    height: number,
  ) {
    this.size = { width, height };
  }

  get center(): Offset {
    return { x: this.size.width / 2, y: this.size.height / 2 };
  }

  // ---- transforms ----

  translate(left = 0, top = 0) {
    this.ctx.translate(left, top);
  }
  rotate(degrees: number, pivot: Offset = this.center) {
    if (!degrees) return;
    this.ctx.translate(pivot.x, pivot.y);
    this.ctx.rotate(degrees * DEG);
    this.ctx.translate(-pivot.x, -pivot.y);
  }
  scale(sx: number, sy: number = sx, pivot: Offset = this.center) {
    this.ctx.translate(pivot.x, pivot.y);
    this.ctx.scale(sx, sy);
    this.ctx.translate(-pivot.x, -pivot.y);
  }

  /** Compose's withTransform({ translate(…); rotate(…); scale(…) }) { draw }. */
  withTransform(transform: (t: Transform) => void, draw: () => void) {
    this.ctx.save();
    transform(this);
    draw();
    this.ctx.restore();
  }

  /**
   * Draws [draw] into its own layer and puts that down at [alpha] (Canvas.saveLayer with a paint's alpha): overlapping
   * shapes inside do not show through each other. [bounds] in the current coordinates, around what [draw] paints.
   */
  withLayer(alpha: number, bounds: Rect, draw: () => void) {
    if (alpha >= 1) return draw();
    const ctx = this.ctx;
    const m = ctx.getTransform();
    // the layer in device pixels: the bounds' corners through the current matrix
    const pts = [
      [bounds.left, bounds.top],
      [bounds.right, bounds.top],
      [bounds.left, bounds.bottom],
      [bounds.right, bounds.bottom],
    ].map(([x, y]) => ({ x: m.a * x + m.c * y + m.e, y: m.b * x + m.d * y + m.f }));
    const x0 = Math.floor(Math.min(...pts.map((p) => p.x)));
    const y0 = Math.floor(Math.min(...pts.map((p) => p.y)));
    const w = Math.ceil(Math.max(...pts.map((p) => p.x))) - x0;
    const h = Math.ceil(Math.max(...pts.map((p) => p.y))) - y0;
    if (w <= 0 || h <= 0) return;
    const layer = layerCanvas(w, h);
    const lctx = layer.getContext('2d')!;
    lctx.setTransform(1, 0, 0, 1, 0, 0);
    lctx.clearRect(0, 0, w, h);
    lctx.setTransform(m.a, m.b, m.c, m.d, m.e - x0, m.f - y0);
    const inner = new DrawScope(lctx as CanvasRenderingContext2D, this.size.width, this.size.height);
    const saved = (this as { ctx: CanvasRenderingContext2D }).ctx;
    (this as { ctx: CanvasRenderingContext2D }).ctx = inner.ctx;
    try {
      draw();
    } finally {
      (this as { ctx: CanvasRenderingContext2D }).ctx = saved;
    }
    ctx.save();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.globalAlpha = alpha;
    ctx.drawImage(layer, 0, 0, w, h, x0, y0, w, h);
    ctx.restore();
  }

  // ---- shapes ----

  private paint(p: Paint, alpha: number, stroke: Stroke | null) {
    const ctx = this.ctx;
    const style = p instanceof Brush ? p.paint(ctx, alpha, this.size.height) : alpha >= 1 ? p.css : p.copy(p.a * alpha).css;
    if (stroke) {
      ctx.strokeStyle = style;
      ctx.lineWidth = stroke.width || 1e-6;
      ctx.lineCap = stroke.cap;
      ctx.lineJoin = stroke.join;
      ctx.miterLimit = stroke.miter;
    } else ctx.fillStyle = style;
  }

  private finish(stroke: Stroke | null, path?: Path2D) {
    if (stroke) path ? this.ctx.stroke(path) : this.ctx.stroke();
    else path ? this.ctx.fill(path) : this.ctx.fill();
  }

  drawPath(path: Path, paint: Paint, o: { alpha?: number; style?: DrawStyle } = {}) {
    const st = o.style ?? null;
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, st);
    this.finish(st, path.p);
    this.ctx.restore();
  }

  drawCircle(paint: Paint, o: { radius?: number; center?: Offset; alpha?: number; style?: DrawStyle } = {}) {
    const st = o.style ?? null;
    const c = o.center ?? this.center;
    const rad = o.radius ?? Math.min(this.size.width, this.size.height) / 2;
    if (rad <= 0) return;
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, st);
    this.ctx.beginPath();
    this.ctx.arc(c.x, c.y, rad, 0, Math.PI * 2);
    this.finish(st);
    this.ctx.restore();
  }

  drawOval(paint: Paint, o: { topLeft?: Offset; size?: Size; alpha?: number; style?: DrawStyle } = {}) {
    const st = o.style ?? null;
    const tl = o.topLeft ?? Offset.Zero;
    const sz = o.size ?? { width: this.size.width - tl.x, height: this.size.height - tl.y };
    const rx = Math.abs(sz.width / 2);
    const ry = Math.abs(sz.height / 2);
    if (rx <= 0 || ry <= 0) return;
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, st);
    this.ctx.beginPath();
    this.ctx.ellipse(tl.x + sz.width / 2, tl.y + sz.height / 2, rx, ry, 0, 0, Math.PI * 2);
    this.finish(st);
    this.ctx.restore();
  }

  drawRect(paint: Paint, o: { topLeft?: Offset; size?: Size; alpha?: number; style?: DrawStyle } = {}) {
    const st = o.style ?? null;
    const tl = o.topLeft ?? Offset.Zero;
    const sz = o.size ?? { width: this.size.width - tl.x, height: this.size.height - tl.y };
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, st);
    this.ctx.beginPath();
    this.ctx.rect(tl.x, tl.y, sz.width, sz.height);
    this.finish(st);
    this.ctx.restore();
  }

  drawRoundRect(paint: Paint, o: { topLeft?: Offset; size?: Size; cornerRadius?: CornerRadius; alpha?: number; style?: DrawStyle } = {}) {
    const st = o.style ?? null;
    const tl = o.topLeft ?? Offset.Zero;
    const sz = o.size ?? { width: this.size.width - tl.x, height: this.size.height - tl.y };
    const cr = o.cornerRadius ?? { x: 0, y: 0 };
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, st);
    this.ctx.beginPath();
    const rx = Math.min(Math.abs(cr.x), Math.abs(sz.width) / 2);
    const ry = Math.min(Math.abs(cr.y), Math.abs(sz.height) / 2);
    if (rx === ry) this.ctx.roundRect(tl.x, tl.y, sz.width, sz.height, rx);
    else roundRectXY(this.ctx, tl.x, tl.y, sz.width, sz.height, rx, ry);
    this.finish(st);
    this.ctx.restore();
  }

  drawLine(paint: Paint, start: Offset, end: Offset, o: { strokeWidth?: number; cap?: StrokeCap; alpha?: number } = {}) {
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, new Stroke({ width: o.strokeWidth ?? 0, cap: o.cap ?? 'butt' }));
    this.ctx.beginPath();
    this.ctx.moveTo(start.x, start.y);
    this.ctx.lineTo(end.x, end.y);
    this.ctx.stroke();
    this.ctx.restore();
  }

  drawArc(paint: Paint, o: { startAngle: number; sweepAngle: number; useCenter: boolean; topLeft?: Offset; size?: Size; alpha?: number; style?: DrawStyle }) {
    const st = o.style ?? null;
    const tl = o.topLeft ?? Offset.Zero;
    const sz = o.size ?? { width: this.size.width - tl.x, height: this.size.height - tl.y };
    const cx = tl.x + sz.width / 2;
    const cy = tl.y + sz.height / 2;
    const rx = Math.abs(sz.width / 2);
    const ry = Math.abs(sz.height / 2);
    if (rx <= 0 || ry <= 0 || !o.sweepAngle) return;
    const sweep = Math.max(-360, Math.min(360, o.sweepAngle));
    this.ctx.save();
    this.paint(paint, o.alpha ?? 1, st);
    this.ctx.beginPath();
    if (o.useCenter) this.ctx.moveTo(cx, cy);
    this.ctx.ellipse(cx, cy, rx, ry, 0, o.startAngle * DEG, (o.startAngle + sweep) * DEG, sweep < 0);
    if (o.useCenter) this.ctx.closePath();
    this.finish(st);
    this.ctx.restore();
  }

  /** Text centred on [x] with its baseline at [y] (the waiting badge's number). */
  drawText(text: string, x: number, y: number, o: { size: number; color: Color; bold?: boolean }) {
    this.ctx.save();
    this.ctx.fillStyle = o.color.css;
    this.ctx.textAlign = 'center';
    this.ctx.textBaseline = 'alphabetic';
    this.ctx.font = `${o.bold ? '700 ' : ''}${o.size}px system-ui, sans-serif`;
    this.ctx.fillText(text, x, y);
    this.ctx.restore();
  }
}

function roundRectXY(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, rx: number, ry: number) {
  ctx.moveTo(x + rx, y);
  ctx.lineTo(x + w - rx, y);
  ctx.ellipse(x + w - rx, y + ry, rx, ry, 0, -Math.PI / 2, 0);
  ctx.lineTo(x + w, y + h - ry);
  ctx.ellipse(x + w - rx, y + h - ry, rx, ry, 0, 0, Math.PI / 2);
  ctx.lineTo(x + rx, y + h);
  ctx.ellipse(x + rx, y + h - ry, rx, ry, 0, Math.PI / 2, Math.PI);
  ctx.lineTo(x, y + ry);
  ctx.ellipse(x + rx, y + ry, rx, ry, 0, Math.PI, Math.PI * 1.5);
  ctx.closePath();
}

// one spare canvas for layers (grown when needed): nothing allocated per frame once it is big enough
let spare: HTMLCanvasElement | null = null;
function layerCanvas(w: number, h: number): HTMLCanvasElement {
  if (!spare) spare = document.createElement('canvas');
  if (spare.width < w) spare.width = Math.max(w, 64);
  if (spare.height < h) spare.height = Math.max(h, 64);
  return spare;
}

/** Kotlin's coerceIn. */
export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
