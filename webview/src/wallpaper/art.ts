// The themes' drawn wallpapers: a Canvas2D port of the AntiGem app's Compose art (app/src/main/java/ai/antigem/theme/
// ThemeArt.kt and the starryNight / oceanDusk / mountainMist functions of ThemeExtras.kt). Each function keeps the
// Kotlin name (see the `// ThemeArt.kt …` comments) and draws the same scene: the same java.util.Random seeds, the same
// order of random draws, the same geometry, colours and gradients.
//
// Float32: Kotlin does this math in Float. Where Float rounding decides how often a loop runs (and so how many random
// numbers it takes) or how many stars there are, the port rounds every step with Math.fround, so the loops run exactly
// as often as on the phone. Elsewhere it computes in double: at most a few millionths of a pixel apart.
//
// Coordinates are device pixels; `dp(x)` = x dp in pixels (`x.dp.toPx()`). The caller fills the theme's background
// first (the app's `drawRect(base)`), then calls drawArt.

import { JavaRandom } from './javaRandom';

/** A canvas gradient (CanvasGradient fits). */
export interface ArtGradient {
    addColorStop(offset: number, color: string): void;
}

/** The parts of CanvasRenderingContext2D the art uses: pass a real 2D context (it fits this type). */
export interface ArtContext {
    fillStyle: unknown;
    strokeStyle: unknown;
    lineWidth: number;
    lineCap: string;
    lineJoin: string;
    miterLimit: number;
    globalAlpha: number;
    globalCompositeOperation: string;
    shadowBlur: number;
    shadowColor: string;
    filter?: string;
    save(): void;
    restore(): void;
    translate(x: number, y: number): void;
    rotate(angle: number): void;
    setLineDash(segments: number[]): void;
    beginPath(): void;
    closePath(): void;
    moveTo(x: number, y: number): void;
    lineTo(x: number, y: number): void;
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void;
    arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
    ellipse(x: number, y: number, radiusX: number, radiusY: number, rotation: number, startAngle: number, endAngle: number, counterclockwise?: boolean): void;
    fill(): void;
    stroke(): void;
    fillRect(x: number, y: number, w: number, h: number): void;
    createLinearGradient(x0: number, y0: number, x1: number, y1: number): ArtGradient;
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): ArtGradient;
}

// --------------------------------------------------------------------------------------------------------------------
// Kotlin Float and Compose basics

const f = Math.fround;
/** Kotlin's `PI.toFloat()`. */
const PI_F = f(Math.PI);
const FULL = Math.PI * 2;

/** Kotlin `Float.toInt()`: toward zero, NaN = 0, clamped to Int. */
function toInt(v: number): number {
    if (Number.isNaN(v)) return 0;
    if (v >= 2147483647) return 2147483647;
    if (v <= -2147483648) return -2147483648;
    return Math.trunc(v);
}

const coerceIn = (v: number, lo: number, hi: number): number => Math.min(Math.max(v, lo), hi);

// Colours are Compose's Color(0xAARRGGBB) as numbers.
const WHITE = 0xffffffff;
const TRANSPARENT = 0x00000000; // Compose Color.Transparent: transparent black (gradients fade toward black, as in Compose)

/** Compose `color.copy(alpha = a)`: alpha stored in 8 bits as (a * 255f + 0.5f).toInt(). */
function alpha(argb: number, a: number): number {
    const byte = Math.trunc(f(f(coerceIn(f(a), 0, 1) * 255) + 0.5));
    return ((byte << 24) | (argb & 0xffffff)) >>> 0;
}

const hex2 = (n: number): string => (n < 16 ? '0' : '') + n.toString(16);

/** CSS #rrggbbaa: the exact 8-bit channels. */
function css(argb: number): string {
    return '#' + hex2((argb >>> 16) & 255) + hex2((argb >>> 8) & 255) + hex2(argb & 255) + hex2((argb >>> 24) & 255);
}

type Paint = string | ArtGradient;

/** The drawing: context, size (px, Float) and density (px per dp, Float). */
class Scope {
    readonly W: number;
    readonly H: number;
    private readonly density: number;

    constructor(readonly ctx: ArtContext, width: number, height: number, density: number) {
        this.W = f(width);
        this.H = f(height);
        this.density = f(density);
    }

    /** `x.dp.toPx()`: Dp(x.toFloat()) * density, in Float. */
    dp(x: number): number {
        return f(f(x) * this.density);
    }
}

// --------------------------------------------------------------------------------------------------------------------
// DrawScope calls

/** `Brush.verticalGradient(colors, startY, endY)` (endY = Infinity: the drawing's height); [stops] for `0f to c, …`. */
function vertical(s: Scope, colors: number[], startY = 0, endY = Infinity, stops?: number[]): ArtGradient {
    const g = s.ctx.createLinearGradient(0, startY === Infinity ? s.H : startY, 0, endY === Infinity ? s.H : endY);
    addStops(g, colors, stops);
    return g;
}

/** `Brush.linearGradient(colors, start, end)`. */
function linear(s: Scope, colors: number[], x0: number, y0: number, x1: number, y1: number): ArtGradient {
    const g = s.ctx.createLinearGradient(x0, y0, x1, y1);
    addStops(g, colors);
    return g;
}

/** `Brush.radialGradient(colors, center, radius)`. */
function radial(s: Scope, colors: number[], cx: number, cy: number, radius: number): ArtGradient {
    const g = s.ctx.createRadialGradient(cx, cy, 0, cx, cy, radius);
    addStops(g, colors);
    return g;
}

/** Stops as Compose spreads them when none are given: evenly from 0 to 1. */
function addStops(g: ArtGradient, colors: number[], stops?: number[]): void {
    const n = colors.length;
    for (let i = 0; i < n; i++) g.addColorStop(stops ? stops[i] : n === 1 ? 0 : i / (n - 1), css(colors[i]));
}

/** Compose paint alpha (the `alpha =` of a draw call): stored as round(a * 255). */
const paintAlpha = (a: number): number => Math.round(a * 255) / 255;

/** `drawCircle(color or brush, radius, center, alpha)`. */
function circle(s: Scope, paint: Paint, radius: number, cx: number, cy: number, a = 1): void {
    const c = s.ctx;
    c.beginPath();
    c.arc(cx, cy, radius, 0, FULL);
    c.fillStyle = paint;
    if (a !== 1) c.globalAlpha = paintAlpha(a);
    c.fill();
    if (a !== 1) c.globalAlpha = 1;
}

/** `drawCircle(color, radius, center, style = Stroke(width))`. */
function circleStroke(s: Scope, color: number, radius: number, cx: number, cy: number, width: number): void {
    const c = s.ctx;
    c.beginPath();
    c.arc(cx, cy, radius, 0, FULL);
    c.strokeStyle = css(color);
    c.lineWidth = width;
    c.stroke();
}

/** `drawRect(color or brush, topLeft, size)`. */
function rect(s: Scope, paint: Paint, x: number, y: number, w: number, h: number): void {
    s.ctx.fillStyle = paint;
    s.ctx.fillRect(x, y, w, h);
}

/** `drawRect(brush)`: the whole drawing. */
function fillAll(s: Scope, paint: Paint): void {
    rect(s, paint, 0, 0, s.W, s.H);
}

/** `drawOval(color, topLeft, size)` (fill) or with `style = Stroke(width)`. */
function oval(s: Scope, color: number, x: number, y: number, w: number, h: number, strokeWidth?: number): void {
    const c = s.ctx;
    c.beginPath();
    c.ellipse(x + w / 2, y + h / 2, w / 2, h / 2, 0, 0, FULL);
    if (strokeWidth === undefined) {
        c.fillStyle = css(color);
        c.fill();
    } else {
        c.strokeStyle = css(color);
        c.lineWidth = strokeWidth;
        c.stroke();
    }
}

/** `drawLine(color, start, end, strokeWidth)` (cap Butt). */
function line(s: Scope, color: number, x0: number, y0: number, x1: number, y1: number, width: number): void {
    const c = s.ctx;
    c.beginPath();
    c.moveTo(x0, y0);
    c.lineTo(x1, y1);
    c.strokeStyle = css(color);
    c.lineWidth = width;
    c.stroke();
}

/** `drawPath(path, color or brush)`: [trace] adds the path (moveTo/lineTo/…), filled NonZero as Compose's Path. */
function fillPath(s: Scope, paint: Paint, trace: (c: ArtContext) => void): void {
    const c = s.ctx;
    c.beginPath();
    trace(c);
    c.fillStyle = paint;
    c.fill();
}

/** `drawPath(path, color, style = Stroke(width))` (cap Butt, join Miter, miter 4). */
function strokePath(s: Scope, color: number, width: number, trace: (c: ArtContext) => void): void {
    const c = s.ctx;
    c.beginPath();
    trace(c);
    c.strokeStyle = css(color);
    c.lineWidth = width;
    c.stroke();
}

/** `rotate(degrees, pivot) { … }`: clockwise degrees around the pivot. */
function rotated(s: Scope, degrees: number, px: number, py: number, body: () => void): void {
    const c = s.ctx;
    c.save();
    c.translate(px, py);
    c.rotate((degrees * Math.PI) / 180);
    c.translate(-px, -py);
    body();
    c.restore();
}

/**
 * `Path().op(circle A, circle B, PathOperation.Difference)` traced as one outline: A's arc outside B, then B's arc
 * inside A backwards (the crescent moons). The same area as Compose's op, so one anti-aliased fill like on the phone.
 */
function circleMinusCircle(c: ArtContext, ax: number, ay: number, ar: number, bx: number, by: number, br: number): void {
    const dx = bx - ax;
    const dy = by - ay;
    const d = Math.hypot(dx, dy);
    if (d >= ar + br) {
        c.arc(ax, ay, ar, 0, FULL); // apart: all of A
        return;
    }
    if (d + ar <= br) return; // A inside B: nothing left
    if (d + br <= ar) {
        // B inside A: A with a hole (B the other way round, NonZero)
        c.arc(ax, ay, ar, 0, FULL);
        c.closePath();
        c.moveTo(bx + br, by);
        c.arc(bx, by, br, 0, -FULL, true);
        c.closePath();
        return;
    }
    const phi = Math.atan2(dy, dx); // from A's center toward B's
    const alpha = Math.acos((d * d + ar * ar - br * br) / (2 * d * ar)); // where they cross, seen from A
    const beta = Math.acos((d * d + br * br - ar * ar) / (2 * d * br)); // the same points, seen from B
    const psi = phi + Math.PI; // from B's center toward A's
    c.arc(ax, ay, ar, phi + alpha, phi + FULL - alpha, false);
    c.arc(bx, by, br, psi + beta, psi - beta, true);
    c.closePath();
}

// --------------------------------------------------------------------------------------------------------------------
// ThemeArt.kt helpers

const starTints = [WHITE, 0xffdce4ff, 0xfffff1d6];

// ThemeArt.kt starField
function starField(s: Scope, seed: number, top = 0, bottom = 1, every = 36, maxAlpha = 0.6, tints: number[] = starTints): void {
    top = f(top);
    bottom = f(bottom);
    maxAlpha = f(maxAlpha);
    const rnd = new JavaRandom(seed);
    const h = f(s.H * f(bottom - top));
    const e = s.dp(every);
    const count = coerceIn(toInt(f(f(s.W * h) / f(e * e))), 20, 300);
    for (let n = 0; n < count; n++) {
        const px = rnd.nextFloat() * s.W;
        const py = s.H * top + rnd.nextFloat() * h;
        const r = s.dp(0.5 + rnd.nextFloat() * rnd.nextFloat() * 1.2);
        const tint = tints[rnd.nextInt(tints.length)];
        circle(s, css(alpha(tint, 0.15 + rnd.nextFloat() * (maxAlpha - f(0.15)))), r, px, py);
    }
}

// ThemeArt.kt glow
function glow(s: Scope, cx: number, cy: number, radius: number, color: number): void {
    circle(s, radial(s, [color, TRANSPARENT], cx, cy, radius), radius, cx, cy);
}

// ThemeArt.kt brightStars
function brightStars(s: Scope, seed: number, count: number, top = 0, bottom = 0.6, tint = 0xffdce4ff): void {
    top = f(top);
    bottom = f(bottom);
    const rnd = new JavaRandom(seed);
    for (let n = 0; n < count; n++) {
        const px = rnd.nextFloat() * s.W;
        const py = s.H * (top + rnd.nextFloat() * (bottom - top));
        glow(s, px, py, s.dp(9), alpha(tint, 0.28));
        const l = s.dp(4 + rnd.nextFloat() * 4);
        line(s, alpha(tint, 0.35), px - l, py, px + l, py, s.dp(0.8));
        line(s, alpha(tint, 0.35), px, py - l, px, py + l, s.dp(0.8));
        circle(s, css(alpha(WHITE, 0.8)), s.dp(1.4), px, py);
    }
}

// ThemeArt.kt rollingRidge
function rollingRidge(s: Scope, base: number, amp: number, waves: number, phase: number, brush: Paint): void {
    const y0 = s.H * f(base);
    waves = f(waves);
    phase = f(phase);
    fillPath(s, brush, (c) => {
        c.moveTo(0, s.H);
        c.lineTo(0, y0);
        const end = f(s.W + 6);
        for (let x = 0; x <= end; x = f(x + 6)) {
            const t = x / s.W;
            const y = y0 + amp * (0.65 * Math.sin(t * waves * 2 * PI_F + phase) + 0.35 * Math.sin(t * waves * 3.3 * PI_F + phase * 1.7));
            c.lineTo(x, y);
        }
        c.lineTo(s.W, s.H);
        c.closePath();
    });
}

interface Peak {
    x: number;
    y: number;
}

// ThemeArt.kt jaggedRidge (Float throughout: the loop's length decides how many peaks, and emberPeaks picks the
// highest one)
function jaggedRidge(s: Scope, seed: number, base: number, minH: number, maxH: number, minW: number, maxW: number, brush: Paint): Peak[] {
    [base, minH, maxH, minW, maxW] = [f(base), f(minH), f(maxH), f(minW), f(maxW)];
    const rnd = new JavaRandom(seed);
    const y0 = f(s.H * base);
    const peaks: Peak[] = [];
    fillPath(s, brush, (c) => {
        c.moveTo(0, s.H);
        c.lineTo(0, y0);
        let x = 0;
        while (x < s.W) {
            const w = s.dp(f(minW + f(rnd.nextFloat() * f(maxW - minW))));
            const px = f(x + f(w * f(f(0.4) + f(rnd.nextFloat() * f(0.2)))));
            const py = f(y0 - s.dp(f(minH + f(rnd.nextFloat() * f(maxH - minH)))));
            // a shoulder on the way up makes it look like rock, not a zigzag
            c.lineTo(f(x + f(f(px - x) * f(0.55))), f(y0 - f(f(y0 - py) * f(f(0.45) + f(rnd.nextFloat() * f(0.25))))));
            c.lineTo(px, py);
            peaks.push({ x: px, y: py });
            c.lineTo(f(x + w), f(y0 - f(rnd.nextFloat() * s.dp(8))));
            x = f(x + w);
        }
        c.lineTo(s.W, s.H);
        c.closePath();
    });
    return peaks;
}

// ThemeArt.kt pine
function pine(s: Scope, fx: number, fy: number, h: number, color: number, snow?: number): void {
    const w = h * 0.42;
    rect(s, css(color), fx - w * 0.06, fy - h * 0.14, w * 0.12, h * 0.14);
    for (let i = 0; i < 3; i++) {
        const tierBottom = fy - h * (0.12 + i * 0.24);
        const tierTop = tierBottom - h * 0.42;
        const half = w * (0.5 - i * 0.12);
        fillPath(s, css(color), (c) => {
            c.moveTo(fx, tierTop);
            c.lineTo(fx + half, tierBottom);
            c.lineTo(fx - half, tierBottom);
            c.closePath();
        });
        if (snow !== undefined) {
            fillPath(s, css(snow), (c) => {
                c.moveTo(fx, tierTop);
                c.lineTo(fx + half * 0.38, tierTop + h * 0.16);
                c.lineTo(fx - half * 0.38, tierTop + h * 0.16);
                c.closePath();
            });
        }
    }
}

// --------------------------------------------------------------------------------------------------------------------
// ThemeExtras.kt arts

// ThemeExtras.kt starryNight
function starryNight(s: Scope): void {
    const { W, H } = s;
    // a deeper sky at the top
    fillAll(s, vertical(s, [0x40050816, TRANSPARENT], 0, H * 0.5));
    // the Milky Way: a soft band from bottom left to top right
    const band = Math.min(W, H) * 0.32;
    const cx = W / 2;
    const cy = H / 2;
    rotated(s, -32, cx, cy, () => {
        rect(s, vertical(s, [TRANSPARENT, 0x1c9fb4ff, TRANSPARENT], cy - band, cy + band, [0, 0.5, 1]), -W, cy - band, W * 3, band * 2);
    });
    const rnd = new JavaRandom(11);
    const area = f(W * H);
    const unit = s.dp(34);
    const count = coerceIn(toInt(f(area / f(unit * unit))), 90, 320);
    const tints = [WHITE, 0xffdce4ff, 0xfffff1d6];
    for (let n = 0; n < count; n++) {
        const px = rnd.nextFloat() * W;
        const py = rnd.nextFloat() * H;
        const r = s.dp(0.5 + rnd.nextFloat() * rnd.nextFloat() * 1.3);
        const tint = tints[rnd.nextInt(tints.length)];
        circle(s, css(alpha(tint, 0.18 + rnd.nextFloat() * 0.45)), r, px, py);
    }
    // a few bright stars with a glow
    for (let n = 0; n < 7; n++) {
        const px = rnd.nextFloat() * W;
        const py = rnd.nextFloat() * H;
        circle(s, radial(s, [0x40dce4ff, TRANSPARENT], px, py, s.dp(9)), s.dp(9), px, py);
        circle(s, css(alpha(WHITE, 0.75)), s.dp(1.5), px, py);
    }
    // the crescent moon, below the top bar on the right, with a warm glow
    const mx = W * 0.8;
    const my = H * 0.17;
    const mr = s.dp(22);
    circle(s, radial(s, [0x2effe3a3, TRANSPARENT], mx, my, mr * 3.2), mr * 3.2, mx, my);
    fillPath(s, css(alpha(0xffffe3a3, 0.55)), (c) => circleMinusCircle(c, mx, my, mr, mx + mr * 0.48, my - mr * 0.22, mr * 0.92));
}

// ThemeExtras.kt oceanDusk
function oceanDusk(s: Scope): void {
    const { W, H } = s;
    fillAll(s, radial(s, [0x33ff8a65, 0x14f472b6, TRANSPARENT], W * 0.5, -H * 0.02, Math.max(W, H) * 0.6));
    // three waves, back to front: lighter and higher behind, deeper in front
    const waves: [number, number, number][] = [
        [0.68, 0x1a38bdf8, 0.0],
        [0.74, 0x2214b8a6, 1.3],
        [0.8, 0x2e0ea5e9, 2.4],
    ];
    for (const [top, color, phase] of waves) {
        const y0 = H * f(top);
        const amp = s.dp(9);
        const len = W / f(1.6);
        fillPath(s, css(color), (c) => {
            c.moveTo(0, H);
            c.lineTo(0, y0);
            for (let x = 0; x <= W; x = f(x + 6)) c.lineTo(x, y0 + amp * Math.sin((x / len) * 2 * PI_F + f(phase)));
            c.lineTo(W, H);
            c.closePath();
        });
    }
    // a few sparkles on the water
    const rnd = new JavaRandom(5);
    for (let n = 0; n < 26; n++) {
        const px = rnd.nextFloat() * W;
        const py = H * (0.7 + rnd.nextFloat() * 0.16);
        const color = css(alpha(0xffffe0c2, 0.1 + rnd.nextFloat() * 0.18));
        circle(s, color, s.dp(0.6 + rnd.nextFloat()), px, py);
    }
}

// ThemeExtras.kt mountainMist
function mountainMist(s: Scope): void {
    const { W, H } = s;
    const sx = W * 0.76;
    const sy = H * 0.22;
    circle(s, radial(s, [0x40ffd89a, TRANSPARENT], sx, sy, s.dp(90)), s.dp(90), sx, sy);
    circle(s, css(alpha(0xffffe2b0, 0.45)), s.dp(26), sx, sy);
    const ridges: [number, number, number][] = [
        [0.64, alpha(0xff9fb3c8, 0.22), 21],
        [0.72, alpha(0xff7f97b0, 0.26), 22],
        [0.8, alpha(0xff5e7a96, 0.3), 23],
    ];
    for (const [top, color, seed] of ridges) {
        const rnd = new JavaRandom(seed);
        const base = f(H * f(top));
        // Float throughout: the loop's length decides how many random numbers each ridge takes
        fillPath(s, css(color), (c) => {
            c.moveTo(0, H);
            let x = 0;
            c.lineTo(0, base);
            while (x < W) {
                const w = s.dp(f(50 + f(rnd.nextFloat() * 70)));
                const peak = f(base - s.dp(f(18 + f(rnd.nextFloat() * 46))));
                c.lineTo(f(x + f(w * f(0.5))), peak);
                c.lineTo(f(x + w), f(base - f(rnd.nextFloat() * s.dp(10))));
                x = f(x + w);
            }
            c.lineTo(W, H);
            c.closePath();
        });
        // mist rising off the ridge
        rect(s, vertical(s, [TRANSPARENT, 0x33f4f7fa, TRANSPARENT], base - s.dp(40), base + s.dp(30)), 0, base - s.dp(40), W, s.dp(70));
    }
}

// --------------------------------------------------------------------------------------------------------------------
// ThemeArt.kt dark worlds

// ThemeArt.kt nebula
function nebula(s: Scope): void {
    const { W, H } = s;
    glow(s, W * 0.88, H * 0.16, W * 0.75, 0x2ef472b6);
    glow(s, W * 0.12, H * 0.3, W * 0.8, 0x26a855f7);
    glow(s, W * 0.75, H * 0.78, W * 0.65, 0x1a22d3ee);
    glow(s, W * 0.3, H * 0.92, W * 0.6, 0x1fc084fc);
    // wisps of dust around the clouds
    const rnd = new JavaRandom(41);
    const wisps = [0xfff472b6, 0xffa855f7, 0xff60a5fa];
    for (let n = 0; n < 22; n++) {
        const cx = rnd.nextFloat() * W;
        const cy = rnd.nextFloat() * H;
        const radius = s.dp(40 + rnd.nextFloat() * 90);
        glow(s, cx, cy, radius, alpha(wisps[rnd.nextInt(wisps.length)], 0.06));
    }
    starField(s, 42, 0, 1, 30, 0.65);
    brightStars(s, 43, 6, 0, 1, 0xfff5d0fe);
    // the planet, high on the left under the header: a lit side, a dark side and a tilted ring
    const px = W * 0.17;
    const py = H * 0.19;
    const pr = s.dp(20);
    glow(s, px, py, pr * 2.6, 0x22c084fc);
    circle(s, linear(s, [0xffb99af5, 0xff3b2a6b], px - pr, py - pr, px + pr, py + pr), pr, px, py, 0.75);
    rotated(s, -18, px, py, () => {
        oval(s, alpha(0xffe9d5ff, 0.45), px - pr * 1.9, py - pr * 0.42, pr * 3.8, pr * 0.84, s.dp(1.6));
    });
}

// ThemeArt.kt moonlitLake
function moonlitLake(s: Scope): void {
    const { W, H } = s;
    starField(s, 51, 0, 0.7, 46, 0.5);
    const mx = W * 0.7;
    const my = H * 0.16;
    const mr = s.dp(26);
    glow(s, mx, my, mr * 5, 0x24f5f1e1);
    circle(s, css(alpha(0xfff5f1e1, 0.72)), mr, mx, my);
    // faint craters
    const rnd = new JavaRandom(52);
    for (let n = 0; n < 6; n++) {
        const cx = mx + (rnd.nextFloat() - 0.5) * mr * 1.2;
        const cy = my + (rnd.nextFloat() - 0.5) * mr * 1.2;
        circle(s, css(alpha(0xffb8b2a0, 0.22)), s.dp(2 + rnd.nextFloat() * 4), cx, cy);
    }
    // the far shore: two rows of hills
    const horizon = f(0.7);
    rollingRidge(s, horizon - f(0.05), s.dp(18), 1.6, 0.8, vertical(s, [0xff1a2b47, 0xff13203a], H * (horizon - f(0.1)), H * horizon));
    rollingRidge(s, horizon - f(0.015), s.dp(12), 2.4, 2.2, vertical(s, [0xff0e1830, 0xff0a1428], H * (horizon - f(0.06)), H * horizon));
    // the lake
    const lakeTop = f(H * horizon);
    rect(s, vertical(s, [0xff0f1d33, 0xff0a1424], lakeTop, H), 0, lakeTop, W, H - lakeTop);
    // the moon's path on the water: short lines, wider and fainter further down (Float: the loop's length decides how
    // many random numbers it takes)
    let y = f(lakeTop + s.dp(5));
    let i = 0;
    while (y < H) {
        const spread = s.dp(8 + i * 3.2);
        const w = s.dp(6 + rnd.nextFloat() * 18);
        const x = mx + (rnd.nextFloat() - 0.5) * spread * 2;
        line(s, alpha(0xfff5f1e1, Math.max(0.45 - i * 0.018, 0.08)), x - w / 2, y, x + w / 2, y, s.dp(1.4));
        y = f(y + s.dp(f(3 + f(rnd.nextFloat() * 3))));
        i++;
    }
}

// ThemeArt.kt fireflyForest
function fireflyForest(s: Scope): void {
    const { W, H } = s;
    glow(s, W * 0.5, H * 1.02, W * 0.9, 0x2484cc16);
    const tree = css(0xf0050c08);
    // trees on both sides: a trunk and layered round canopies, reaching in from the edges
    const rnd = new JavaRandom(61);
    for (const side of [-1, 1]) {
        for (let i = 0; i < 3; i++) {
            const x = side < 0 ? s.dp(4 + i * 22 + rnd.nextFloat() * 8) : W - s.dp(4 + i * 22 + rnd.nextFloat() * 8);
            const top = H * (0.05 + rnd.nextFloat() * 0.25);
            const trunkW = s.dp(5 + rnd.nextFloat() * 5);
            rect(s, tree, x - trunkW / 2, top, trunkW, H - top);
            for (let k = 0; k < 4; k++) {
                const cy = top + k * s.dp(34) + rnd.nextFloat() * s.dp(12);
                const r = s.dp(18 + rnd.nextFloat() * 16);
                circle(s, tree, r, x + side * -r * 0.3 + (rnd.nextFloat() - 0.5) * s.dp(14), cy);
            }
        }
    }
    // the forest floor: ferns and bushes
    rollingRidge(s, 0.93, s.dp(10), 3.2, 0.4, vertical(s, [0xf2060e09, 0xff040a06], H * 0.9, H));
    // fireflies: a soft glow and a bright core, more of them low and near the trees
    const fly = 0xffd9f99d;
    for (let n = 0; n < 46; n++) {
        const edge = rnd.nextFloat() < f(0.6);
        const x = edge ? (rnd.nextBoolean() ? rnd.nextFloat() * W * 0.28 : W * (0.72 + rnd.nextFloat() * 0.28)) : rnd.nextFloat() * W;
        const y = H * Math.min(0.15 + rnd.nextFloat() * Math.max(rnd.nextFloat(), f(0.3)) * 0.85, f(0.97));
        const a = 0.25 + rnd.nextFloat() * 0.35;
        glow(s, x, y, s.dp(6 + rnd.nextFloat() * 6), alpha(fly, a * 0.6));
        circle(s, css(alpha(fly, a + 0.2)), s.dp(1.3), x, y);
    }
}

// ThemeArt.kt duneNight
function duneNight(s: Scope): void {
    const { W, H } = s;
    starField(s, 71, 0, 0.7, 32, 0.6, [WHITE, 0xfffff1d6, 0xffffe4c4]);
    brightStars(s, 72, 4, 0.05, 0.5, 0xfffff1d6);
    // the crescent, high on the left
    const mx = W * 0.2;
    const my = H * 0.15;
    const mr = s.dp(18);
    glow(s, mx, my, mr * 3.5, 0x26ffe3a3);
    fillPath(s, css(alpha(0xffffe3a3, 0.6)), (c) => circleMinusCircle(c, mx, my, mr, mx - mr * 0.45, my - mr * 0.2, mr * 0.92));
    // a warm haze over the horizon
    fillAll(s, vertical(s, [TRANSPARENT, 0x1ff5b971], H * 0.52, H * 0.72));
    // three rows of dunes: far ones cooler, near ones warmer
    const dunes: [number, number, number][] = [
        [0.7, 0xff3a2a44, 0xff2a1f35],
        [0.76, 0xff5a3b3e, 0xff3b2630],
        [0.82, 0xff7a4e38, 0xff4a2e26],
    ];
    dunes.forEach(([base, light, dark], i) => {
        rollingRidge(s, base, s.dp(14 - i * 2), 1.2 + i * 0.5, 0.6 + i * 1.9, vertical(s, [alpha(light, 0.75), alpha(dark, 0.9)], H * (f(base) - f(0.03)), H));
    });
}

// ThemeArt.kt neonSkyline (Float throughout the loops: they decide how many random numbers the windows take)
function neonSkyline(s: Scope): void {
    const { W, H } = s;
    starField(s, 81, 0, 0.6, 44, 0.5);
    const horizon = f(H * f(0.8));
    // the glow on the horizon
    fillAll(s, vertical(s, [TRANSPARENT, 0x33f472b6, 0x2622d3ee], H * 0.55, horizon));
    // the sun: warm at the top, pink at the bottom, cut by thin stripes
    const scx = f(W * f(0.5));
    const scy = f(horizon - s.dp(18));
    const sr = s.dp(62);
    glow(s, scx, scy, sr * 2.2, 0x26fb923c);
    circle(s, vertical(s, [0xfffdba74, 0xfff472b6], scy - sr, scy + sr), sr, scx, scy, 0.42);
    let sy = f(scy + f(sr * f(0.05)));
    let gap = s.dp(2);
    const sunBottom = f(scy + sr);
    while (sy < sunBottom) {
        rect(s, css(0xff0f0b1e), scx - sr, sy, sr * 2, gap);
        sy = f(sy + f(gap + s.dp(6)));
        gap = f(gap + s.dp(1.2));
    }
    // the city: buildings of every height with lit windows
    const rnd = new JavaRandom(82);
    const building = 0xf707050f;
    const lights = [0xfffde68a, 0xff67e8f9, 0xfff9a8d4];
    let x = -s.dp(6);
    while (x < W) {
        const w = s.dp(f(18 + f(rnd.nextFloat() * 26)));
        const top = f(horizon - s.dp(f(16 + f(rnd.nextFloat() * 78))));
        rect(s, css(building), x, top, f(w - s.dp(2)), f(H - top));
        if (rnd.nextFloat() < f(0.25)) {
            const ax = f(x + f(w / 2));
            line(s, building, ax, top, ax, f(top - s.dp(14)), s.dp(1.5));
            circle(s, css(alpha(0xfff43f5e, 0.8)), s.dp(1.6), ax, f(top - s.dp(14)));
        }
        let wy = f(top + s.dp(5));
        const rowsEnd = f(H - s.dp(4));
        while (wy < rowsEnd) {
            let wx = f(x + s.dp(4));
            const colsEnd = f(f(x + w) - s.dp(7));
            while (wx < colsEnd) {
                if (rnd.nextFloat() < f(0.22)) {
                    const light = lights[rnd.nextInt(lights.length)];
                    rect(s, css(alpha(light, 0.35 + rnd.nextFloat() * 0.3)), wx, wy, s.dp(2.5), s.dp(3.5));
                }
                wx = f(wx + s.dp(6));
            }
            wy = f(wy + s.dp(8));
        }
        x = f(x + w);
    }
}

// ThemeArt.kt deepSea
function deepSea(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [0x2e2dd4bf, TRANSPARENT], 0, H * 0.5));
    // light rays from the surface
    const rnd = new JavaRandom(91);
    for (let n = 0; n < 6; n++) {
        const x = W * (0.05 + rnd.nextFloat() * 0.9);
        const topW = s.dp(10 + rnd.nextFloat() * 20);
        const len = H * (0.45 + rnd.nextFloat() * 0.3);
        const lean = (rnd.nextFloat() - f(0.3)) * W * 0.25;
        fillPath(s, vertical(s, [0x1fcffafe, TRANSPARENT], 0, len), (c) => {
            c.moveTo(x - topW / 2, 0);
            c.lineTo(x + topW / 2, 0);
            c.lineTo(x + lean + topW * 2.2, len);
            c.lineTo(x + lean - topW * 0.6, len);
            c.closePath();
        });
    }
    // bubbles: rings with a little highlight
    for (let n = 0; n < 34; n++) {
        const px = rnd.nextFloat() * W;
        const py = rnd.nextFloat() * H;
        const r = s.dp(1.5 + rnd.nextFloat() * rnd.nextFloat() * 5);
        const a = 0.18 + rnd.nextFloat() * 0.2;
        circleStroke(s, alpha(0xffcffafe, a), r, px, py, s.dp(1));
        circle(s, css(alpha(WHITE, a)), r * 0.28, px - r * 0.35, py - r * 0.35);
    }
    // the sea floor
    fillAll(s, vertical(s, [TRANSPARENT, 0x40103a3a], H * 0.88, H));
    // kelp: swaying strands rising from both bottom corners
    const kelp = [0xff14532d, 0xff166534, 0xff0f766e];
    for (const side of [0, 1]) {
        for (let n = 0; n < 5; n++) {
            const x0 = side === 0 ? s.dp(6 + rnd.nextFloat() * 70) : W - s.dp(6 + rnd.nextFloat() * 70);
            const h = H * (0.18 + rnd.nextFloat() * 0.22);
            const sway = s.dp(8 + rnd.nextFloat() * 10);
            const color = alpha(kelp[rnd.nextInt(kelp.length)], 0.6);
            const width = s.dp(3 + rnd.nextFloat() * 3);
            strokePath(s, color, width, (c) => {
                c.moveTo(x0, H);
                // t in Float, as `t += 0.04f` (the number of points)
                for (let t = 0; t <= 1; t = f(t + f(0.04))) c.lineTo(x0 + sway * Math.sin(t * 3 * PI_F + side * 2), H - h * t);
            });
        }
    }
}

// ThemeArt.kt emberPeaks
function emberPeaks(s: Scope): void {
    const { W, H } = s;
    // smoke at the top
    glow(s, W * 0.3, 0, W * 0.7, 0x1a57534e);
    starField(s, 101, 0, 0.45, 60, 0.4, [0xffffe4c4, WHITE]);
    // the glow behind the peaks
    glow(s, W * 0.5, H * 0.86, W * 0.95, 0x40f97316);
    glow(s, W * 0.62, H * 0.8, W * 0.45, 0x33f43f5e);
    jaggedRidge(s, 102, 0.8, 40, 110, 70, 130, vertical(s, [0xe61a0f0c, 0xf20a0605], H * 0.62, H));
    const front = jaggedRidge(s, 103, 0.88, 18, 60, 50, 100, vertical(s, [0xf20d0806, 0xff070403], H * 0.78, H));
    // a lava trail down the tallest front peak (minByOrNull: the first of the lowest y)
    let peak: Peak | undefined;
    for (const p of front) if (peak === undefined || p.y < peak.y) peak = p;
    if (peak !== undefined) {
        const pk = peak;
        const lava = (c: ArtContext): void => {
            c.moveTo(pk.x, pk.y + s.dp(2));
            let y = pk.y;
            let x = pk.x;
            const rnd = new JavaRandom(104);
            while (y < H) {
                y = f(y + s.dp(10));
                x = f(x + f(f(rnd.nextFloat() - f(0.4)) * s.dp(8)));
                c.lineTo(x, y);
            }
        };
        strokePath(s, alpha(0xfffb923c, 0.22), s.dp(6), lava);
        strokePath(s, alpha(0xfffdba74, 0.55), s.dp(1.8), lava);
    }
    // embers rising, most of them low
    const rnd = new JavaRandom(105);
    const embers = [0xfffb923c, 0xfffdba74, 0xfff43f5e];
    for (let n = 0; n < 48; n++) {
        const px = rnd.nextFloat() * W;
        const py = H * (1 - rnd.nextFloat() * rnd.nextFloat() * 0.85);
        const c = embers[rnd.nextInt(embers.length)];
        const a = 0.25 + rnd.nextFloat() * 0.4;
        glow(s, px, py, s.dp(4), alpha(c, a * 0.5));
        circle(s, css(alpha(c, a)), s.dp(0.8 + rnd.nextFloat()), px, py);
    }
}

// ThemeArt.kt winterNight
function winterNight(s: Scope): void {
    const { W, H } = s;
    const mx = W * 0.22;
    const my = H * 0.15;
    glow(s, mx, my, s.dp(80), 0x22e0f2fe);
    circle(s, css(alpha(0xfff1f5f9, 0.55)), s.dp(16), mx, my);
    starField(s, 111, 0, 0.5, 56, 0.4);
    // two snowy hills
    rollingRidge(s, 0.73, s.dp(20), 0.9, 2.6, vertical(s, [0x30e0ecfa, 0x1ae0ecfa], H * 0.69, H));
    rollingRidge(s, 0.8, s.dp(14), 1.3, 0.7, vertical(s, [0x47e8f0fa, 0x2ee8f0fa], H * 0.76, H));
    // pines with snow on them, on both sides
    const rnd = new JavaRandom(112);
    const pineColor = 0xe606101c;
    const snowCap = 0xb3f1f5f9;
    for (let i = 0; i < 7; i++) {
        const left = i % 2 === 0;
        const x = left ? s.dp(8 + rnd.nextFloat() * 110) : W - s.dp(8 + rnd.nextFloat() * 110);
        const foot = H * (0.78 + rnd.nextFloat() * 0.05);
        pine(s, x, foot, s.dp(36 + rnd.nextFloat() * 34), pineColor, snowCap);
    }
    // the cabin, on the right hill: walls, a snowy roof and a warm window
    const cx = W * 0.66;
    const cy = H * 0.79;
    const cw = s.dp(30);
    const ch = s.dp(20);
    rect(s, css(0xf00a1220), cx - cw / 2, cy - ch, cw, ch);
    fillPath(s, css(0xd9e8f0fa), (c) => {
        c.moveTo(cx - cw * 0.62, cy - ch);
        c.lineTo(cx, cy - ch - s.dp(15));
        c.lineTo(cx + cw * 0.62, cy - ch);
        c.closePath();
    });
    glow(s, cx + cw * 0.18, cy - ch * 0.5, s.dp(18), 0x55fbbf24);
    rect(s, css(alpha(0xfffcd34d, 0.85)), cx + cw * 0.08, cy - ch * 0.68, s.dp(7), s.dp(6));
    // falling snow everywhere: tiny and faint where the replies are
    for (let n = 0; n < 130; n++) {
        const px = rnd.nextFloat() * W;
        const py = rnd.nextFloat() * H;
        const r = s.dp(0.7 + rnd.nextFloat() * rnd.nextFloat() * 2);
        circle(s, css(alpha(WHITE, 0.12 + rnd.nextFloat() * 0.35)), r, px, py);
    }
}

// ThemeArt.kt twilightPeaks
function twilightPeaks(s: Scope): void {
    const { W, H } = s;
    starField(s, 121, 0, 0.5, 50, 0.5);
    // the evening star, low on the left
    const vx = W * 0.14;
    const vy = H * 0.64;
    glow(s, vx, vy, s.dp(14), 0x55fff1d6);
    circle(s, css(alpha(WHITE, 0.85)), s.dp(2), vx, vy);
    // the twilight band
    rect(s, vertical(s, [TRANSPARENT, 0x24f9a8d4, 0x38fdba74], H * 0.45, H * 0.8, [0, f(0.55), 1]), 0, H * 0.45, W, H * 0.35);
    jaggedRidge(s, 122, 0.76, 50, 120, 80, 150, vertical(s, [0xb33b2f63, 0xcc2a2150], H * 0.6, H));
    jaggedRidge(s, 123, 0.84, 30, 80, 60, 120, vertical(s, [0xe02a2150, 0xeb1e183d], H * 0.7, H));
    jaggedRidge(s, 124, 0.91, 16, 46, 40, 90, vertical(s, [0xf219142f, 0xff120f24], H * 0.82, H));
}

// --------------------------------------------------------------------------------------------------------------------
// ThemeArt.kt light worlds

// ThemeArt.kt cloud
function cloud(s: Scope, cx: number, cy: number, w: number, a: number): void {
    const h = w * 0.34;
    const shade = alpha(0xffd6e4f2, a);
    const white = alpha(WHITE, a);
    oval(s, shade, cx - w / 2, cy - h * 0.15, w, h * 0.55);
    circle(s, css(white), h * 0.55, cx - w * 0.22, cy);
    circle(s, css(white), h * 0.75, cx + w * 0.02, cy - h * 0.25);
    circle(s, css(white), h * 0.5, cx + w * 0.27, cy + h * 0.02);
    oval(s, white, cx - w / 2, cy - h * 0.05, w, h * 0.45);
}

// ThemeArt.kt sunnySky
function sunnySky(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [0x99cfe6fa, TRANSPARENT], 0, H * 0.45));
    // below the header (its title, project chip and buttons stay on plain sky)
    const sx = W * 0.8;
    const sy = H * 0.19;
    glow(s, sx, sy, s.dp(110), 0x55ffe3a3);
    circle(s, css(alpha(0xffffe8b5, 0.85)), s.dp(24), sx, sy);
    cloud(s, W * 0.28, H * 0.18, s.dp(130), 0.95);
    cloud(s, W * 0.66, H * 0.27, s.dp(96), 0.85);
    cloud(s, W * 0.12, H * 0.34, s.dp(70), 0.7);
    // low clouds near the bottom, above the input box
    cloud(s, W * 0.8, H * 0.74, s.dp(120), 0.9);
    cloud(s, W * 0.25, H * 0.8, s.dp(150), 0.95);
    fillAll(s, vertical(s, [TRANSPARENT, 0x66dcebfa], H * 0.7, H));
}

// ThemeArt.kt greenMeadow
function greenMeadow(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [0x80d6ecfa, TRANSPARENT], 0, H * 0.4));
    glow(s, W * 0.2, H * 0.1, s.dp(90), 0x44ffe3a3);
    cloud(s, W * 0.62, H * 0.17, s.dp(100), 0.9);
    cloud(s, W * 0.18, H * 0.26, s.dp(70), 0.75);
    rollingRidge(s, 0.66, s.dp(16), 1.1, 0.4, vertical(s, [0xccd3e7c4, 0xccc4deb2], H * 0.62, H));
    // the lone tree on the far hill
    const tx = W * 0.72;
    const ty = H * 0.665;
    rect(s, css(alpha(0xff8a6e4b, 0.7)), tx - s.dp(2), ty - s.dp(22), s.dp(4), s.dp(22));
    circle(s, css(alpha(0xff7db56a, 0.85)), s.dp(15), tx, ty - s.dp(30));
    circle(s, css(alpha(0xff8cc27a, 0.85)), s.dp(11), tx - s.dp(9), ty - s.dp(24));
    rollingRidge(s, 0.73, s.dp(14), 1.6, 2.1, vertical(s, [0xd9b8d9a4, 0xd9a8cf92], H * 0.69, H));
    rollingRidge(s, 0.8, s.dp(12), 2.1, 4.0, vertical(s, [0xe69ccb84, 0xe68bbf72], H * 0.76, H));
    // tiny flowers on the near hills
    const rnd = new JavaRandom(201);
    const flowers = [WHITE, 0xffffe08a, 0xfff7b2d0, 0xffc9b6f2];
    for (let n = 0; n < 60; n++) {
        const px = rnd.nextFloat() * W;
        const py = H * (0.76 + rnd.nextFloat() * 0.1);
        const color = css(alpha(flowers[rnd.nextInt(flowers.length)], 0.9));
        circle(s, color, s.dp(1.2 + rnd.nextFloat() * 1.3), px, py);
    }
}

// ThemeArt.kt seaside
function seaside(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [0x80d3ecf6, TRANSPARENT], 0, H * 0.45));
    const sx = W * 0.78;
    const sy = H * 0.14;
    glow(s, sx, sy, s.dp(90), 0x44ffe3a3);
    circle(s, css(alpha(0xffffebc2, 0.8)), s.dp(20), sx, sy);
    // seagulls: two curved strokes each
    const rnd = new JavaRandom(301);
    for (let n = 0; n < 5; n++) {
        const px = W * (0.12 + rnd.nextFloat() * 0.6);
        const py = H * (0.1 + rnd.nextFloat() * 0.18);
        const w = s.dp(6 + rnd.nextFloat() * 5);
        strokePath(s, alpha(0xff5b7385, 0.55), s.dp(1.4), (c) => {
            c.moveTo(px - w, py);
            c.quadraticCurveTo(px - w * 0.5, py - w * 0.6, px, py);
            c.quadraticCurveTo(px + w * 0.5, py - w * 0.6, px + w, py);
        });
    }
    // the sea
    const seaTop = H * 0.68;
    rect(s, vertical(s, [0xb3bfe6ee, 0xcc92d2e0], seaTop, H * 0.8), 0, seaTop, W, H * 0.12);
    // gentle wave lines on the water
    for (let k = 0; k < 5; k++) {
        const y = seaTop + s.dp(4 + k * 9);
        strokePath(s, alpha(WHITE, 0.45 - k * 0.05), s.dp(1.2), (c) => {
            c.moveTo(0, y);
            for (let x = 0; x <= W; x = f(x + 6)) c.lineTo(x, y + s.dp(2) * Math.sin(x / s.dp(22) + k * 1.3));
        });
    }
    // the shore: sand with a wavy foam edge
    rollingRidge(s, 0.79, s.dp(6), 2.5, 1.0, vertical(s, [0xe6f5e6ca, 0xe6ebd5ae], H * 0.77, H));
    const foamY = H * 0.79;
    strokePath(s, alpha(WHITE, 0.85), s.dp(2.5), (c) => {
        c.moveTo(0, foamY);
        for (let x = 0; x <= W; x = f(x + 6)) {
            const t = x / W;
            c.lineTo(x, foamY + s.dp(6) * (0.65 * Math.sin(t * 2.5 * 2 * PI_F + 1.0) + 0.35 * Math.sin(t * 2.5 * 3.3 * PI_F + 1.7)));
        }
    });
}

// ThemeArt.kt desertDawn
function desertDawn(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [TRANSPARENT, 0x66fbd3b0, 0x33fbd3b0], H * 0.4, H * 0.72));
    const sx = W * 0.64;
    const sy = H * 0.64;
    glow(s, sx, sy, s.dp(140), 0x55ffd9a8);
    circle(s, css(alpha(0xffffd9a8, 0.75)), s.dp(42), sx, sy);
    const rnd = new JavaRandom(401);
    for (let n = 0; n < 4; n++) {
        const px = W * (0.15 + rnd.nextFloat() * 0.4);
        const py = H * (0.18 + rnd.nextFloat() * 0.12);
        const w = s.dp(5 + rnd.nextFloat() * 4);
        strokePath(s, alpha(0xff8c6a52, 0.5), s.dp(1.3), (c) => {
            c.moveTo(px - w, py);
            c.quadraticCurveTo(px - w * 0.5, py - w * 0.6, px, py);
            c.quadraticCurveTo(px + w * 0.5, py - w * 0.6, px + w, py);
        });
    }
    const dunes: [number, number, number][] = [
        [0.68, 0xfff3daba, 0.5],
        [0.74, 0xffedc79a, 2.2],
        [0.8, 0xffe2b07c, 3.7],
    ];
    dunes.forEach(([base, color, phase], i) => {
        rollingRidge(s, base, s.dp(13 - i * 2), 1.1 + i * 0.4, phase, vertical(s, [alpha(color, 0.9), alpha(color, 0.95)], H * (f(base) - f(0.03)), H));
    });
}

// ThemeArt.kt lavenderFields
function lavenderFields(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [0x66f6dceb, TRANSPARENT], 0, H * 0.45));
    glow(s, W * 0.25, H * 0.58, s.dp(120), 0x44ffe3c4);
    cloud(s, W * 0.7, H * 0.18, s.dp(100), 0.8);
    rollingRidge(s, 0.63, s.dp(10), 1.2, 1.1, vertical(s, [0x99d9cdeb, 0x99cfc1e6], H * 0.6, H));
    // the field: green ground and lavender rows fanning out from a point on the horizon
    const horizon = H * 0.665;
    rect(s, vertical(s, [0xccd7e6c8, 0xccc5dbb2], horizon, H), 0, horizon, W, H - horizon);
    const vpx = W * 0.5;
    const bottom = H * 0.86;
    const rows = 11;
    const rowX = (i: number): number => -W * 0.6 + i * ((W * 2.2) / (rows - 1));
    for (let i = 0; i < rows; i++) {
        const x0 = rowX(i);
        const half = W * 0.07;
        fillPath(s, vertical(s, [0x80c4a8ec, 0xe6a584db], horizon, bottom), (c) => {
            c.moveTo(vpx + (x0 - vpx) * 0.02, horizon + 1);
            c.lineTo(x0 - half, bottom);
            c.lineTo(x0 + half, bottom);
            c.closePath();
        });
    }
    // flower tips: small dots along the near ends of the rows
    const rnd = new JavaRandom(501);
    for (let n = 0; n < 70; n++) {
        const t = 0.55 + rnd.nextFloat() * 0.45;
        const x0 = rowX(rnd.nextInt(rows));
        const x = vpx + (x0 - vpx) * t + (rnd.nextFloat() - 0.5) * W * 0.12 * t;
        const y = horizon + (bottom - horizon) * t;
        circle(s, css(alpha(0xff9b72d6, 0.7)), s.dp(1 + t * 1.6), x, y);
    }
}

// ThemeArt.kt leaf
function leaf(s: Scope, cx: number, cy: number, len: number, color: number, turn: number): void {
    rotated(s, turn, cx, cy, () => {
        fillPath(s, css(color), (c) => {
            c.moveTo(cx, cy - len / 2);
            c.quadraticCurveTo(cx + len * 0.42, cy, cx, cy + len / 2);
            c.quadraticCurveTo(cx - len * 0.42, cy, cx, cy - len / 2);
            c.closePath();
        });
        line(s, alpha(WHITE, 0.35), cx, cy - len * 0.42, cx, cy + len * 0.48, s.dp(0.8));
    });
}

// ThemeArt.kt autumnLeaves
function autumnLeaves(s: Scope): void {
    const { W, H } = s;
    fillAll(s, vertical(s, [0x55fce3c8, TRANSPARENT], 0, H * 0.4));
    const colors = [0xffe07a3a, 0xffd1492e, 0xffe9a93b, 0xffb8572e];
    // the branch
    strokePath(s, alpha(0xff7a5638, 0.75), s.dp(3), (c) => {
        c.moveTo(-s.dp(6), H * 0.15);
        c.quadraticCurveTo(W * 0.25, H * 0.18, W * 0.48, H * 0.14);
    });
    const rnd = new JavaRandom(601);
    for (let n = 0; n < 14; n++) {
        const t = rnd.nextFloat();
        const x = W * 0.48 * t;
        const y = H * (0.15 + 0.03 * Math.sin(t * PI_F)) + (rnd.nextFloat() - f(0.3)) * s.dp(18);
        const len = s.dp(13 + rnd.nextFloat() * 8);
        const color = alpha(colors[rnd.nextInt(colors.length)], 0.75);
        leaf(s, x, y, len, color, rnd.nextFloat() * 360);
    }
    // falling leaves, a few near the middle, more at the sides
    for (let n = 0; n < 22; n++) {
        const side = rnd.nextFloat() < f(0.65);
        const x = side ? (rnd.nextBoolean() ? rnd.nextFloat() * W * 0.22 : W * (0.78 + rnd.nextFloat() * 0.22)) : rnd.nextFloat() * W;
        const y = H * (0.2 + rnd.nextFloat() * 0.55);
        const len = s.dp(9 + rnd.nextFloat() * 7);
        const color = colors[rnd.nextInt(colors.length)];
        const color2 = alpha(color, 0.45 + rnd.nextFloat() * 0.2);
        leaf(s, x, y, len, color2, rnd.nextFloat() * 360);
    }
    // rust hills and a scatter of fallen leaves
    rollingRidge(s, 0.72, s.dp(14), 1.3, 0.9, vertical(s, [0x99f0c9a0, 0x99e8b88a], H * 0.68, H));
    rollingRidge(s, 0.79, s.dp(12), 1.9, 2.7, vertical(s, [0xcce3a877, 0xccd99560], H * 0.76, H));
    for (let n = 0; n < 30; n++) {
        const px = rnd.nextFloat() * W;
        const py = H * (0.8 + rnd.nextFloat() * 0.06);
        const len = s.dp(6 + rnd.nextFloat() * 4);
        const color = alpha(colors[rnd.nextInt(colors.length)], 0.7);
        leaf(s, px, py, len, color, rnd.nextFloat() * 360);
    }
}

// --------------------------------------------------------------------------------------------------------------------
// ThemeExtras.kt artOf: theme id -> art

const ARTS = new Map<string, (s: Scope) => void>([
    // dark worlds
    ['starry_night', starryNight],
    ['nebula', nebula],
    ['moonlit_lake', moonlitLake],
    ['ocean_dusk', oceanDusk],
    ['firefly_forest', fireflyForest],
    ['dune_night', duneNight],
    ['neon_skyline', neonSkyline],
    ['deep_sea', deepSea],
    ['ember_peaks', emberPeaks],
    ['winter_night', winterNight],
    ['twilight_peaks', twilightPeaks],
    // light ones
    ['mountain_mist', mountainMist],
    ['sunny_sky', sunnySky],
    ['green_meadow', greenMeadow],
    ['seaside', seaside],
    ['desert_dawn', desertDawn],
    ['lavender_fields', lavenderFields],
    ['autumn_leaves', autumnLeaves],
]);

/** The theme ids that have a drawn wallpaper (the app's ThemeExtras.artOf). */
export const ART_IDS: string[] = [...ARTS.keys()];

/** Whether the theme [id] has a drawn wallpaper (`themeHasArt`). */
export function hasArt(id: string): boolean {
    return ARTS.has(id);
}

/**
 * Draws the wallpaper of the theme [id] on [ctx], over a [width] x [height] device-pixel area at the context's current
 * origin (fill the theme's background first, as the app does). [density] = device pixels per dp. Leaves the context's
 * state as it found it. False when [id] has no art.
 */
export function drawArt(ctx: ArtContext, id: string, width: number, height: number, density: number): boolean {
    const art = ARTS.get(id);
    if (!art) return false;
    if (!(width > 0 && height > 0 && density > 0 && Number.isFinite(width) && Number.isFinite(height) && Number.isFinite(density))) return true;
    ctx.save();
    try {
        // a plain paint, as Compose's DrawScope starts every call with
        ctx.globalAlpha = 1;
        ctx.globalCompositeOperation = 'source-over';
        ctx.lineCap = 'butt';
        ctx.lineJoin = 'miter';
        ctx.miterLimit = 4;
        ctx.setLineDash([]);
        ctx.shadowBlur = 0;
        ctx.shadowColor = 'rgba(0,0,0,0)';
        if (ctx.filter !== undefined) ctx.filter = 'none';
        art(new Scope(ctx, width, height, density));
    } finally {
        ctx.restore();
    }
    return true;
}
