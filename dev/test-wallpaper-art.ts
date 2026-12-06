// The theme wallpapers (webview/src/wallpaper/art.ts) without a browser: a fake 2D context records every call.
//   npx esbuild dev/test-wallpaper-art.ts --bundle --platform=node --outfile=/tmp/wallpaper-check/test.js && node /tmp/wallpaper-check/test.js [--no-java] [-v]
//
// Part 1 (fake context), for every art id at 1080x2340 px / density 2.75 and 400x800 px / density 1 (and a few more
// sizes): no exception, no NaN/Infinity anywhere (path points, rects, gradients, stops, widths, alpha, transform), no
// call a real canvas would throw on (negative radius, stop offset outside 0..1, bad colour), every id draws something,
// two runs give the same call list, and the context's state (incl. save/restore depth and transform) is as before.
//
// Part 2 (Java reference, skipped with --no-java): the loops where Kotlin's Float rounding decides how many random
// numbers are taken (star counts, the city's windows, jagged ridges, the lava trail, the misty ridges, the moon's path,
// kelp points) written again in Java with real float math and java.util.Random, compared with what the port drew.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { ART_IDS, drawArt, hasArt, type ArtContext, type ArtGradient } from '../webview/src/wallpaper/art';

const DIR = '/tmp/wallpaper-check';
const verbose = process.argv.includes('-v');
const COLOR = /^#[0-9a-f]{8}$/;

const EXPECTED_IDS = [
    'starry_night', 'nebula', 'moonlit_lake', 'ocean_dusk', 'firefly_forest', 'dune_night', 'neon_skyline', 'deep_sea', 'ember_peaks',
    'winter_night', 'twilight_peaks', 'mountain_mist', 'sunny_sky', 'green_meadow', 'seaside', 'desert_dawn', 'lavender_fields', 'autumn_leaves',
];

// ------------------------------------------------------------------------------------------------------------------
// the fake context

type Seg = { t: 'M' | 'L' | 'Q' | 'A' | 'E' | 'Z'; a: number[] };
interface Op {
    kind: 'fill' | 'stroke' | 'fillRect';
    style: string; // a colour or a gradient's description
    solid: boolean;
    alpha: number;
    lineWidth?: number;
    m: number[];
    path?: Seg[];
    rect?: number[];
}

interface State {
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
    filter: string;
    dash: number[];
    m: number[]; // a b c d e f
}

// odd values: drawArt must reset what it uses and put all of it back
const initialState = (): State => ({
    fillStyle: '#123456',
    strokeStyle: '#654321',
    lineWidth: 7,
    lineCap: 'round',
    lineJoin: 'bevel',
    miterLimit: 10,
    globalAlpha: 0.5,
    globalCompositeOperation: 'multiply',
    shadowBlur: 3,
    shadowColor: 'red',
    filter: 'blur(1px)',
    dash: [2, 2],
    m: [1, 0, 0, 1, 5, 5],
});

class FakeGradient implements ArtGradient {
    readonly stops: [number, string][] = [];
    constructor(private readonly ctx: FakeCtx, readonly kind: string, readonly args: number[]) {}
    addColorStop(offset: number, color: string): void {
        this.ctx.nums('addColorStop', [offset]);
        if (!(offset >= 0 && offset <= 1)) this.ctx.problem(`addColorStop offset ${offset} outside 0..1 (a canvas throws)`);
        if (!COLOR.test(color)) this.ctx.problem(`addColorStop colour "${color}"`);
        this.stops.push([offset, color]);
    }
    describe(): string {
        return `${this.kind}(${this.args.join(',')})[${this.stops.map(([o, c]) => `${o}:${c}`).join(' ')}]`;
    }
}

class FakeCtx implements ArtContext {
    private st: State = initialState();
    private readonly stack: State[] = [];
    private path: Seg[] = [];
    readonly ops: Op[] = [];
    readonly problems: string[] = [];
    nonFinite = 0;
    gradients = 0;

    get fillStyle(): unknown { return this.st.fillStyle; }
    set fillStyle(v: unknown) { this.st.fillStyle = v; }
    get strokeStyle(): unknown { return this.st.strokeStyle; }
    set strokeStyle(v: unknown) { this.st.strokeStyle = v; }
    get lineWidth(): number { return this.st.lineWidth; }
    set lineWidth(v: number) { this.nums('lineWidth', [v]); if (!(v > 0)) this.problem(`lineWidth ${v}`); this.st.lineWidth = v; }
    get lineCap(): string { return this.st.lineCap; }
    set lineCap(v: string) { this.st.lineCap = v; }
    get lineJoin(): string { return this.st.lineJoin; }
    set lineJoin(v: string) { this.st.lineJoin = v; }
    get miterLimit(): number { return this.st.miterLimit; }
    set miterLimit(v: number) { this.st.miterLimit = v; }
    get globalAlpha(): number { return this.st.globalAlpha; }
    set globalAlpha(v: number) { this.nums('globalAlpha', [v]); if (!(v >= 0 && v <= 1)) this.problem(`globalAlpha ${v}`); this.st.globalAlpha = v; }
    get globalCompositeOperation(): string { return this.st.globalCompositeOperation; }
    set globalCompositeOperation(v: string) { this.st.globalCompositeOperation = v; }
    get shadowBlur(): number { return this.st.shadowBlur; }
    set shadowBlur(v: number) { this.st.shadowBlur = v; }
    get shadowColor(): string { return this.st.shadowColor; }
    set shadowColor(v: string) { this.st.shadowColor = v; }
    get filter(): string { return this.st.filter; }
    set filter(v: string) { this.st.filter = v; }

    problem(msg: string): void {
        if (this.problems.length < 20) this.problems.push(msg);
        else if (this.problems.length === 20) this.problems.push('…');
    }
    nums(where: string, a: number[]): void {
        for (const v of a) {
            if (!Number.isFinite(v)) {
                this.nonFinite++;
                this.problem(`${where}: non-finite ${v}`);
            }
        }
    }
    snapshot(): State {
        return { ...this.st, dash: [...this.st.dash], m: [...this.st.m] };
    }
    depth(): number {
        return this.stack.length;
    }

    save(): void { this.stack.push(this.snapshot()); }
    restore(): void {
        const s = this.stack.pop();
        if (!s) this.problem('restore() without save()');
        else this.st = s;
    }
    translate(x: number, y: number): void {
        this.nums('translate', [x, y]);
        const [a, b, c, d, e, f] = this.st.m;
        this.st.m = [a, b, c, d, a * x + c * y + e, b * x + d * y + f];
    }
    rotate(angle: number): void {
        this.nums('rotate', [angle]);
        const [a, b, c, d, e, f] = this.st.m;
        const cos = Math.cos(angle);
        const sin = Math.sin(angle);
        this.st.m = [a * cos + c * sin, b * cos + d * sin, -a * sin + c * cos, -b * sin + d * cos, e, f];
    }
    setLineDash(segments: number[]): void { this.st.dash = [...segments]; }

    beginPath(): void { this.path = []; }
    closePath(): void { this.path.push({ t: 'Z', a: [] }); }
    moveTo(x: number, y: number): void { this.seg('M', [x, y]); }
    lineTo(x: number, y: number): void { this.seg('L', [x, y]); }
    quadraticCurveTo(cpx: number, cpy: number, x: number, y: number): void { this.seg('Q', [cpx, cpy, x, y]); }
    arc(x: number, y: number, r: number, s: number, e: number, ccw?: boolean): void {
        if (r < 0) this.problem(`arc radius ${r} (a canvas throws)`);
        this.seg('A', [x, y, r, s, e, ccw ? 1 : 0]);
    }
    ellipse(x: number, y: number, rx: number, ry: number, rot: number, s: number, e: number, ccw?: boolean): void {
        if (rx < 0 || ry < 0) this.problem(`ellipse radii ${rx},${ry} (a canvas throws)`);
        this.seg('E', [x, y, rx, ry, rot, s, e, ccw ? 1 : 0]);
    }
    private seg(t: Seg['t'], a: number[]): void {
        this.nums(t, a);
        this.path.push({ t, a });
    }

    fill(): void { this.draw('fill', this.st.fillStyle, { path: this.path.slice() }); }
    stroke(): void {
        if (this.st.lineCap !== 'butt' || this.st.lineJoin !== 'miter' || this.st.miterLimit !== 4) this.problem('stroke without butt caps / miter 4');
        this.draw('stroke', this.st.strokeStyle, { path: this.path.slice(), lineWidth: this.st.lineWidth });
    }
    fillRect(x: number, y: number, w: number, h: number): void {
        this.nums('fillRect', [x, y, w, h]);
        this.draw('fillRect', this.st.fillStyle, { rect: [x, y, w, h] });
    }
    private draw(kind: Op['kind'], style: unknown, extra: Partial<Op>): void {
        const s = this.st;
        if (s.globalCompositeOperation !== 'source-over' || s.shadowBlur !== 0 || s.dash.length !== 0 || s.filter !== 'none') {
            this.problem(`${kind} with a leftover state (composite ${s.globalCompositeOperation}, shadow ${s.shadowBlur}, dash ${s.dash}, filter ${s.filter})`);
        }
        this.nums('matrix', s.m);
        let desc: string;
        let solid = false;
        if (typeof style === 'string') {
            if (!COLOR.test(style)) this.problem(`${kind} colour "${style}"`);
            desc = style;
            solid = true;
        } else if (style instanceof FakeGradient) {
            if (style.stops.length < 2) this.problem(`${kind} gradient with ${style.stops.length} stops`);
            desc = style.describe();
        } else {
            this.problem(`${kind} with style ${String(style)}`);
            desc = String(style);
        }
        this.ops.push({ kind, style: desc, solid, alpha: s.globalAlpha, m: [...s.m], ...extra });
    }

    createLinearGradient(x0: number, y0: number, x1: number, y1: number): ArtGradient {
        this.nums('createLinearGradient', [x0, y0, x1, y1]);
        this.gradients++;
        return new FakeGradient(this, 'lin', [x0, y0, x1, y1]);
    }
    createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): ArtGradient {
        this.nums('createRadialGradient', [x0, y0, r0, x1, y1, r1]);
        if (r0 < 0 || r1 < 0) this.problem(`radial gradient radius ${r0},${r1} (a canvas throws)`);
        this.gradients++;
        return new FakeGradient(this, 'rad', [x0, y0, r0, x1, y1, r1]);
    }
}

/** A representative point of an op (in the art's own pixels, the initial translate(5,5) taken off). */
function opPoint(op: Op): [number, number] | undefined {
    let x: number;
    let y: number;
    if (op.rect) [x, y] = [op.rect[0] + op.rect[2] / 2, op.rect[1] + op.rect[3] / 2];
    else {
        const first = op.path?.find((s) => s.t !== 'Z');
        if (!first) return undefined;
        [x, y] = first.t === 'Q' ? [first.a[2], first.a[3]] : [first.a[0], first.a[1]];
    }
    const [a, b, c, d, e, f] = op.m;
    return [a * x + c * y + e - 5, b * x + d * y + f - 5];
}

interface RunResult {
    ctx: FakeCtx;
    ok: boolean;
    error?: string;
    json: string;
}

function run(id: string, w: number, h: number, density: number): RunResult {
    const ctx = new FakeCtx();
    const before = JSON.stringify(ctx.snapshot());
    let ok = false;
    let error: string | undefined;
    try {
        ok = drawArt(ctx, id, w, h, density);
    } catch (e) {
        error = e instanceof Error ? `${e.name}: ${e.message}` : String(e);
    }
    if (ctx.depth() !== 0) ctx.problem(`save/restore depth ${ctx.depth()} after drawArt`);
    if (JSON.stringify(ctx.snapshot()) !== before) ctx.problem('context state differs after drawArt');
    return { ctx, ok, error, json: JSON.stringify(ctx.ops) };
}

const SIZES: [number, number, number][] = [
    [1080, 2340, 2.75],
    [400, 800, 1],
    // more phones / a landscape window, for the Java part's loops
    [1440, 3120, 3.5],
    [720, 1600, 2],
    [1600, 900, 1.5],
    [393, 851, 2.625],
];

let failures = 0;
const fail = (msg: string): void => {
    failures++;
    console.log(`FAIL ${msg}`);
};

/** id -> size key -> the recorded ops (for part 2). */
const recorded = new Map<string, Map<string, Op[]>>();
const sizeKey = ([w, h, d]: [number, number, number]): string => `${w}x${h}@${d}`;

function part1(): void {
    console.log('Part 1: fake 2D context');
    if (JSON.stringify(ART_IDS) !== JSON.stringify(EXPECTED_IDS)) fail(`ART_IDS = ${JSON.stringify(ART_IDS)}`);
    for (const id of EXPECTED_IDS) if (!hasArt(id)) fail(`hasArt(${id}) false`);
    for (const bad of ['', 'nope', 'constructor', 'toString', 'STARRY_NIGHT']) {
        const r = run(bad, 400, 800, 1);
        if (r.ok || r.ctx.ops.length > 0 || hasArt(bad)) fail(`unknown id "${bad}" drew or returned true`);
    }
    for (const size of SIZES) {
        const [w, h, d] = size;
        const main = size === SIZES[0] || size === SIZES[1];
        if (main) console.log(`  ${sizeKey(size)}`);
        for (const id of EXPECTED_IDS) {
            const a = run(id, w, h, d);
            const b = run(id, w, h, d);
            const ops = a.ctx.ops;
            const fills = ops.filter((o) => o.kind === 'fill').length;
            const strokes = ops.filter((o) => o.kind === 'stroke').length;
            const rects = ops.filter((o) => o.kind === 'fillRect').length;
            const pts = ops.map(opPoint).filter((p): p is [number, number] => p !== undefined);
            const inside = pts.filter(([x, y]) => x >= 0 && x <= w && y >= 0 && y <= h).length;
            const issues: string[] = [];
            if (a.error) issues.push(`threw ${a.error}`);
            if (!a.ok) issues.push('returned false');
            if (ops.length === 0) issues.push('drew nothing');
            if (inside === 0) issues.push('nothing inside the canvas');
            if (a.ctx.nonFinite > 0) issues.push(`${a.ctx.nonFinite} NaN/Infinity`);
            if (a.ctx.problems.length > 0) issues.push(...a.ctx.problems);
            if (a.json !== b.json) issues.push('second run differs (not deterministic)');
            const line = `${id.padEnd(16)} ops ${String(ops.length).padStart(5)} (fill ${fills}, stroke ${strokes}, fillRect ${rects}, gradients ${a.ctx.gradients}), inside ${inside}/${pts.length}, NaN/Inf ${a.ctx.nonFinite}, deterministic ${a.json === b.json ? 'yes' : 'NO'}`;
            if (issues.length > 0) fail(`${sizeKey(size)} ${id}: ${issues.join('; ')}`);
            if (main || verbose) console.log(`    ${issues.length > 0 ? 'FAIL' : 'ok  '} ${line}`);
            if (!recorded.has(id)) recorded.set(id, new Map());
            recorded.get(id)!.set(sizeKey(size), ops);
        }
    }
    if (failures === 0) console.log(`  all ${EXPECTED_IDS.length} ids x ${SIZES.length} sizes ok (sizes beyond the first two checked the same way, quietly)`);
}

// ------------------------------------------------------------------------------------------------------------------
// Part 2: Java reference for the Float loops

const JAVA = `
import java.util.*;

public class ArtRef {
    static float W, H, D;
    static String key;
    static final StringBuilder out = new StringBuilder();

    static float dp(float v) { return v * D; }
    static String fb(float v) { return Integer.toString(Float.floatToRawIntBits(v)); }
    static void p(String s) { out.append(key).append(' ').append(s).append('\\n'); }
    static int alpha(int argb, float a) { int b = (int) (Math.max(0f, Math.min(1f, a)) * 255.0f + 0.5f); return (b << 24) | (argb & 0xffffff); }
    static String hex(int c) { return String.format("#%02x%02x%02x%02x", (c >> 16) & 255, (c >> 8) & 255, c & 255, (c >>> 24) & 255); }
    static int clamp(int v, int lo, int hi) { return Math.max(lo, Math.min(hi, v)); }

    // ThemeArt.kt starField: the count
    static void stars(String art, float top, float bottom, float every) {
        float h = H * (bottom - top);
        int count = clamp((int) (W * h / (dp(every) * dp(every))), 20, 300);
        p("stars " + art + " " + count);
    }

    // ThemeArt.kt jaggedRidge: its points
    static List<float[]> jagged(String name, long seed, float base, float minH, float maxH, float minW, float maxW) {
        Random rnd = new Random(seed);
        float y0 = H * base;
        List<float[]> peaks = new ArrayList<>();
        StringBuilder b = new StringBuilder("ridge " + name + " 0 " + fb(H) + " 0 " + fb(y0));
        float x = 0f;
        while (x < W) {
            float w = dp(minW + rnd.nextFloat() * (maxW - minW));
            float px = x + w * (0.4f + rnd.nextFloat() * 0.2f);
            float py = y0 - dp(minH + rnd.nextFloat() * (maxH - minH));
            float sx = x + (px - x) * 0.55f;
            float sy = y0 - (y0 - py) * (0.45f + rnd.nextFloat() * 0.25f);
            b.append(' ').append(fb(sx)).append(' ').append(fb(sy));
            b.append(' ').append(fb(px)).append(' ').append(fb(py));
            peaks.add(new float[] { px, py });
            float ex = x + w;
            float ey = y0 - rnd.nextFloat() * dp(8f);
            b.append(' ').append(fb(ex)).append(' ').append(fb(ey));
            x += w;
        }
        b.append(' ').append(fb(W)).append(' ').append(fb(H));
        p(b.toString());
        return peaks;
    }

    static void scene() {
        stars("starry_night", 0f, 1f, 34f); // starryNight's own count, below
        stars("nebula", 0f, 1f, 30f);
        stars("moonlit_lake", 0f, 0.7f, 46f);
        stars("dune_night", 0f, 0.70f, 32f);
        stars("neon_skyline", 0f, 0.6f, 44f);
        stars("ember_peaks", 0f, 0.45f, 60f);
        stars("twilight_peaks", 0f, 0.5f, 50f);
        {
            float area = W * H;
            int count = clamp((int) (area / (dp(34f) * dp(34f))), 90, 320);
            p("starsStarry " + count);
        }

        // neonSkyline: every fillRect after the horizon glow (sun stripes, buildings, windows)
        {
            float horizon = H * 0.80f;
            float scx = W * 0.5f;
            float scy = horizon - dp(18f);
            float sr = dp(62f);
            List<String> rects = new ArrayList<>();
            float sy = scy + sr * 0.05f;
            float gap = dp(2f);
            while (sy < scy + sr) {
                rects.add(fb(scx - sr) + " " + fb(sy) + " " + fb(sr * 2f) + " " + fb(gap) + " #0f0b1eff");
                sy += gap + dp(6f);
                gap += dp((float) 1.2);
            }
            Random rnd = new Random(82);
            int building = 0xF707050F;
            int[] lights = { 0xFFFDE68A, 0xFF67E8F9, 0xFFF9A8D4 };
            float x = -dp(6f);
            while (x < W) {
                float w = dp(18f + rnd.nextFloat() * 26f);
                float top = horizon - dp(16f + rnd.nextFloat() * 78f);
                rects.add(fb(x) + " " + fb(top) + " " + fb(w - dp(2f)) + " " + fb(H - top) + " " + hex(building));
                if (rnd.nextFloat() < 0.25f) { /* antenna: a line and a circle */ }
                float wy = top + dp(5f);
                while (wy < H - dp(4f)) {
                    float wx = x + dp(4f);
                    while (wx < x + w - dp(7f)) {
                        if (rnd.nextFloat() < 0.22f) {
                            int c = lights[rnd.nextInt(lights.length)];
                            float a = 0.35f + rnd.nextFloat() * 0.3f;
                            rects.add(fb(wx) + " " + fb(wy) + " " + fb(dp((float) 2.5)) + " " + fb(dp((float) 3.5)) + " " + hex(alpha(c, a)));
                        }
                        wx += dp(6f);
                    }
                    wy += dp(8f);
                }
                x += w;
            }
            p("neonRects " + rects.size());
            for (int i = 0; i < rects.size(); i++) p("neonRect " + i + " " + rects.get(i));
        }

        // emberPeaks: two ridges and the lava trail; twilightPeaks: three ridges
        jagged("ember_peaks", 102, 0.80f, 40f, 110f, 70f, 130f);
        List<float[]> front = jagged("ember_peaks", 103, 0.88f, 18f, 60f, 50f, 100f);
        {
            float[] peak = null;
            for (float[] q : front) if (peak == null || q[1] < peak[1]) peak = q;
            StringBuilder b = new StringBuilder("lava " + fb(peak[0]) + " " + fb(peak[1] + dp(2f)));
            float y = peak[1];
            float x = peak[0];
            Random rnd = new Random(104);
            while (y < H) {
                y += dp(10f);
                x += (rnd.nextFloat() - 0.4f) * dp(8f);
                b.append(' ').append(fb(x)).append(' ').append(fb(y));
            }
            p(b.toString());
        }
        jagged("twilight_peaks", 122, 0.76f, 50f, 120f, 80f, 150f);
        jagged("twilight_peaks", 123, 0.84f, 30f, 80f, 60f, 120f);
        jagged("twilight_peaks", 124, 0.91f, 16f, 46f, 40f, 90f);

        // mountainMist: the three ridges
        {
            float[] tops = { 0.64f, 0.72f, 0.80f };
            long[] seeds = { 21L, 22L, 23L };
            for (int k = 0; k < 3; k++) {
                Random rnd = new Random(seeds[k]);
                float base = H * tops[k];
                StringBuilder b = new StringBuilder("ridge mountain_mist 0 " + fb(H) + " 0 " + fb(base));
                float x = 0f;
                while (x < W) {
                    float w = dp(50f + rnd.nextFloat() * 70f);
                    float peak = base - dp(18f + rnd.nextFloat() * 46f);
                    b.append(' ').append(fb(x + w * 0.5f)).append(' ').append(fb(peak));
                    b.append(' ').append(fb(x + w)).append(' ').append(fb(base - rnd.nextFloat() * dp(10f)));
                    x += w;
                }
                b.append(' ').append(fb(W)).append(' ').append(fb(H));
                p(b.toString());
            }
        }

        // moonlitLake: the moon's path (6 craters take 18 floats first)
        {
            Random rnd = new Random(52);
            for (int i = 0; i < 18; i++) rnd.nextFloat();
            float horizon = 0.70f;
            float mcx = W * 0.70f;
            float lakeTop = H * horizon;
            float y = lakeTop + dp(5f);
            int i = 0;
            StringBuilder b = new StringBuilder();
            while (y < H) {
                float spread = dp(8f + i * 3.2f);
                float w = dp(6f + rnd.nextFloat() * 18f);
                float x = mcx + (rnd.nextFloat() - 0.5f) * spread * 2f;
                b.append(' ').append(fb(x - w / 2f)).append(' ').append(fb(y)).append(' ').append(fb(x + w / 2f));
                y += dp(3f + rnd.nextFloat() * 3f);
                i++;
            }
            p("moonPath " + i + b);
        }

        // deepSea: points per kelp strand (moveTo + the t loop)
        {
            int n = 1;
            float t = 0f;
            while (t <= 1f) { n++; t += 0.04f; }
            p("kelpPoints " + n);
        }
    }

    public static void main(String[] args) {
        for (String a : args) {
            String[] s = a.split(",");
            W = Integer.parseInt(s[0]);
            H = Integer.parseInt(s[1]);
            D = (float) Double.parseDouble(s[2]);
            key = s[0] + "x" + s[1] + "@" + s[2];
            scene();
        }
        System.out.print(out);
    }
}
`;

const bitsView = new DataView(new ArrayBuffer(4));
const fromBits = (bits: string): number => (bitsView.setInt32(0, Number(bits)), bitsView.getFloat32(0));

/** Compares numbers: exact float32 equality counted, a difference above [tol] px a failure. */
class Cmp {
    exact = 0;
    close = 0;
    worst = 0;
    constructor(private readonly what: string, private readonly tol = 1e-3) {}
    num(ts: number, javaBits: string, where: string): boolean {
        const j = fromBits(javaBits);
        if (Math.fround(ts) === j) this.exact++;
        else this.close++;
        const d = Math.abs(ts - j);
        this.worst = Math.max(this.worst, d);
        if (!(d <= this.tol)) {
            fail(`${this.what} ${where}: port ${ts}, Java ${j}`);
            return false;
        }
        return true;
    }
    summary(): string {
        return `${this.exact} bit-exact, ${this.close} within ${this.tol} px (worst ${this.worst.toExponential(1)})`;
    }
}

/** The points of a filled path that is a polygon (no arcs): [x0, y0, x1, y1, …]. */
const polygon = (op: Op): number[] | undefined => {
    if (!op.path || op.path.some((s) => s.t === 'A' || s.t === 'E' || s.t === 'Q')) return undefined;
    return op.path.filter((s) => s.t === 'M' || s.t === 'L').flatMap((s) => s.a);
};

/** The first run of solid-colour circles (the star field drawn first in these arts). */
function firstStarRun(ops: Op[]): number {
    const isStar = (o: Op): boolean => o.kind === 'fill' && o.solid && o.path?.length === 1 && o.path[0].t === 'A';
    const start = ops.findIndex(isStar);
    if (start < 0) return 0;
    let n = 0;
    while (start + n < ops.length && isStar(ops[start + n])) n++;
    return n;
}

function part2(): void {
    console.log('Part 2: Java reference for the Float loops');
    fs.mkdirSync(DIR, { recursive: true });
    const file = path.join(DIR, 'ArtRef.java');
    fs.writeFileSync(file, JAVA);
    const javaOut = execFileSync('java', [file, ...SIZES.map(([w, h, d]) => `${w},${h},${d}`)], { encoding: 'utf8', maxBuffer: 256 * 1024 * 1024 });
    const byKey = new Map<string, string[][]>();
    for (const line of javaOut.trimEnd().split('\n')) {
        const [key, ...rest] = line.split(' ');
        if (!byKey.has(key)) byKey.set(key, []);
        byKey.get(key)!.push(rest);
    }
    const starCmp = { same: 0, total: 0 };
    const neon = new Cmp('neon fillRect');
    const ridges = new Cmp('ridge point');
    const lava = new Cmp('lava point');
    const moon = new Cmp('moon path');
    let neonRects = 0;
    let ridgeCount = 0;
    let moonLines = 0;
    let kelpStrands = 0;
    for (const size of SIZES) {
        const key = sizeKey(size);
        const lines = byKey.get(key) ?? [];
        const ops = (id: string): Op[] => recorded.get(id)?.get(key) ?? [];
        const ridgeQueue = new Map<string, Op[]>();
        for (const id of ['ember_peaks', 'twilight_peaks', 'mountain_mist']) {
            ridgeQueue.set(id, ops(id).filter((o) => o.kind === 'fill' && polygon(o) !== undefined && polygon(o)!.length > 8));
        }
        for (const l of lines) {
            const [what, ...v] = l;
            if (what === 'stars' || what === 'starsStarry') {
                const id = what === 'stars' ? v[0] : 'starry_night';
                if (what === 'stars' && id === 'starry_night') continue; // starryNight has its own count
                const want = Number(what === 'stars' ? v[1] : v[0]);
                const got = firstStarRun(ops(id));
                starCmp.total++;
                if (got === want) starCmp.same++;
                else fail(`${key} ${id}: ${got} stars drawn, Java counts ${want}`);
            } else if (what === 'neonRects') {
                const rects = ops('neon_skyline').filter((o) => o.kind === 'fillRect' && o.solid);
                if (rects.length !== Number(v[0])) fail(`${key} neon_skyline: ${rects.length} solid fillRects, Java ${v[0]}`);
                neonRects += rects.length;
            } else if (what === 'neonRect') {
                const i = Number(v[0]);
                const op = ops('neon_skyline').filter((o) => o.kind === 'fillRect' && o.solid)[i];
                if (!op?.rect) continue;
                for (let k = 0; k < 4; k++) if (!neon.num(op.rect[k], v[1 + k], `${key} #${i}[${k}]`)) break;
                if (op.style !== v[5]) fail(`${key} neon_skyline rect #${i} colour ${op.style}, Java ${v[5]}`);
            } else if (what === 'ridge') {
                const id = v[0];
                const op = ridgeQueue.get(id)?.shift();
                const pts = op ? polygon(op)! : [];
                const want = v.slice(1);
                ridgeCount++;
                if (pts.length !== want.length) {
                    fail(`${key} ${id} ridge: ${pts.length / 2} points, Java ${want.length / 2}`);
                    continue;
                }
                for (let k = 0; k < want.length; k++) if (!ridges.num(pts[k], want[k], `${key} ${id} [${k}]`)) break;
            } else if (what === 'lava') {
                const strokes = ops('ember_peaks').filter((o) => o.kind === 'stroke');
                if (strokes.length !== 2) fail(`${key} ember_peaks: ${strokes.length} lava strokes, want 2`);
                for (const st of strokes) {
                    const pts = st.path!.flatMap((s) => s.a);
                    if (pts.length !== v.length) {
                        fail(`${key} lava: ${pts.length / 2} points, Java ${v.length / 2}`);
                        continue;
                    }
                    for (let k = 0; k < v.length; k++) if (!lava.num(pts[k], v[k], `${key} [${k}]`)) break;
                }
            } else if (what === 'moonPath') {
                const n = Number(v[0]);
                const strokes = ops('moonlit_lake').filter((o) => o.kind === 'stroke');
                moonLines += strokes.length;
                if (strokes.length !== n) {
                    fail(`${key} moonlit_lake: ${strokes.length} lines on the water, Java ${n}`);
                    continue;
                }
                strokes.forEach((st, i) => {
                    const [m, l] = st.path!;
                    moon.num(m.a[0], v[1 + i * 3], `${key} #${i} x0`);
                    moon.num(m.a[1], v[2 + i * 3], `${key} #${i} y`);
                    moon.num(l.a[0], v[3 + i * 3], `${key} #${i} x1`);
                });
            } else if (what === 'kelpPoints') {
                const strands = ops('deep_sea').filter((o) => o.kind === 'stroke' && o.path!.every((s) => s.t === 'M' || s.t === 'L'));
                kelpStrands += strands.length;
                if (strands.length !== 10) fail(`${key} deep_sea: ${strands.length} kelp strands, want 10`);
                for (const st of strands) if (st.path!.length !== Number(v[0])) fail(`${key} kelp strand: ${st.path!.length} points, Java ${v[0]}`);
            }
        }
        for (const [id, rest] of ridgeQueue) if (rest.length > 0) fail(`${key} ${id}: ${rest.length} more ridge-like fills than Java`);
    }
    console.log(`  sizes: ${SIZES.map(sizeKey).join(', ')}`);
    console.log(`  star counts: ${starCmp.same}/${starCmp.total} the same`);
    console.log(`  neon_skyline stripes+buildings+windows: ${neonRects} rects; ${neon.summary()}; colours checked`);
    console.log(`  jagged/misty ridges: ${ridgeCount}; points ${ridges.summary()}`);
    console.log(`  lava trail points: ${lava.summary()}`);
    console.log(`  moon path lines: ${moonLines}; ${moon.summary()}`);
    console.log(`  kelp strands: ${kelpStrands}, points per strand as Java`);
}

part1();
if (!process.argv.includes('--no-java')) part2();
console.log(failures === 0 ? 'ALL OK' : `${failures} FAILURE(S)`);
process.exit(failures === 0 ? 0 : 1);
