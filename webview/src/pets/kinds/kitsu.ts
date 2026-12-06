// Port of the app's ui/components/pet/PetKitsu.kt.
import { crossed, FaceSpec, PetArt, PI_F } from '../art';
import { drawFace, drawFeet, unit } from '../artDraw';
import { Brush, Color, Offset, Path, Size, Stroke, type DrawScope } from '../draw';
import { P_SPARKLE, type Mood, type PetSim } from '../sim';

const { sin, cos, abs } = Math;
const FX_GLINT = PetArt.FX_GLINT;
const FX_FIRE = 1;

/**
 * Kitsu: a fox spirit with up to nine tails. The tails are the show: gathered to one side when calm, fanned into a
 * halo when happy (or angry, puffed up), curled around it asleep, waving when it says hi. Head reactions: the ears
 * flatten, droop, perk up and twitch with each blink. Foxfire wisps circle it while the agent works.
 * Signature move: "Tail fan" (the tails flare and throw rings of foxfire).
 */
export class KitsuArt extends PetArt {
  private readonly fur: Color[];
  private readonly cream: Color;
  private readonly tip: Color;
  private readonly innerEar: Color;
  private readonly socks: Color;
  private readonly ink: Color;
  private readonly fire: Color;

  readonly face: FaceSpec;

  private readonly furMid: Color;
  private readonly bodyBrush: Brush;
  private readonly tailStroke: Stroke;

  private readonly bodyPath = new Path();
  /** The cream cheeks and muzzle, rising to a point between the eyes. */
  private readonly maskPath = new Path();
  /** A fluffy chest tuft under the chin. */
  private readonly chestPath = new Path();
  /** Right ear around its base (0, 0); mirrored for the left one. */
  private readonly earPath = new Path();
  private readonly earInner = new Path();
  private readonly tailPath = new Path();
  private readonly tipPath = new Path();

  constructor(
    d: number,
    palette: number,
    private readonly tails: number,
  ) {
    super(d);
    switch (palette) {
      case 1:
        this.fur = [new Color(0xffffffff), new Color(0xfff1f3ff), new Color(0xffd9def5)];
        this.cream = new Color(0xffffffff);
        this.tip = new Color(0xffc6b8ff);
        this.innerEar = new Color(0xffffc2d6);
        this.socks = new Color(0xffd0d4ee);
        this.ink = new Color(0xff4a4870);
        this.fire = new Color(0xffb9a8ff);
        break;
      case 2:
        this.fur = [new Color(0xffdcd0ff), new Color(0xffa894ff), new Color(0xff7e6bff)];
        this.cream = new Color(0xfff3eeff);
        this.tip = new Color(0xff9ff5ff);
        this.innerEar = new Color(0xffffc2e6);
        this.socks = new Color(0xff5b4fd0);
        this.ink = new Color(0xff2e2a6b);
        this.fire = new Color(0xff9ff5ff);
        break;
      case 3:
        this.fur = [new Color(0xff7a7394), new Color(0xff4b4560), new Color(0xff2e2a40)];
        this.cream = new Color(0xffcfc8e0);
        this.tip = new Color(0xffffb347);
        this.innerEar = new Color(0xffff9fb0);
        this.socks = new Color(0xff1e1a2a);
        this.ink = new Color(0xff15121f);
        this.fire = new Color(0xffffb347);
        break;
      default:
        this.fur = [new Color(0xffffc27e), new Color(0xffff9a3c), new Color(0xffee7420)];
        this.cream = new Color(0xfffff3e0);
        this.tip = new Color(0xffffffff);
        this.innerEar = new Color(0xffffb9a0);
        this.socks = new Color(0xff6b3a1e);
        this.ink = new Color(0xff5a2e12);
        this.fire = new Color(0xff8af0ff);
    }
    this.face = new FaceSpec({
      eyeY: -0.14,
      eyeW: 0.2,
      eyeH: 0.24,
      mouthY: 0.33,
      mouthScale: 0.9,
      cheekY: 0.14,
      cheekDX: 0.62,
      animalMouth: true,
      headTop: -1.05,
      ink: this.ink,
    });
    this.sparkleColor = new Color(0xffffe9a8);

    const r = this.r;
    this.furMid = this.fur[1];
    this.bodyBrush = Brush.verticalGradient({ colors: this.fur, startY: -r, endY: r });
    this.tailStroke = new Stroke({ width: 1.5 * d });

    const b = this.bodyPath;
    b.moveTo(0, -0.95 * r);
    b.cubicTo(0.62 * r, -0.95 * r, 1.0 * r, -0.48 * r, 1.0 * r, 0.12 * r);
    b.cubicTo(1.0 * r, 0.7 * r, 0.6 * r, 0.98 * r, 0, 0.98 * r);
    b.cubicTo(-0.6 * r, 0.98 * r, -1.0 * r, 0.7 * r, -1.0 * r, 0.12 * r);
    b.cubicTo(-1.0 * r, -0.48 * r, -0.62 * r, -0.95 * r, 0, -0.95 * r);
    b.close();

    const m = this.maskPath;
    m.moveTo(0, 0.0);
    m.cubicTo(0.22 * r, -0.06 * r, 0.62 * r, -0.06 * r, 0.99 * r, 0.12 * r);
    m.cubicTo(0.86 * r, 0.42 * r, 0.42 * r, 0.6 * r, 0, 0.6 * r);
    m.cubicTo(-0.42 * r, 0.6 * r, -0.86 * r, 0.42 * r, -0.99 * r, 0.12 * r);
    m.cubicTo(-0.62 * r, -0.06 * r, -0.22 * r, -0.06 * r, 0, 0.0);
    m.close();

    const c = this.chestPath;
    c.moveTo(-0.36 * r, 0.62 * r);
    c.quadraticTo(-0.2 * r, 0.74 * r, -0.12 * r, 0.66 * r);
    c.quadraticTo(0, 0.8 * r, 0.12 * r, 0.66 * r);
    c.quadraticTo(0.2 * r, 0.74 * r, 0.36 * r, 0.62 * r);
    c.quadraticTo(0.3 * r, 0.95 * r, 0, 0.96 * r);
    c.quadraticTo(-0.3 * r, 0.95 * r, -0.36 * r, 0.62 * r);
    c.close();

    const e = this.earPath;
    e.moveTo(-0.27 * r, 0.06 * r);
    e.quadraticTo(-0.08 * r, -0.5 * r, 0.12 * r, -0.74 * r);
    e.quadraticTo(0.3 * r, -0.36 * r, 0.29 * r, 0.08 * r);
    e.close();
    const ei = this.earInner;
    ei.moveTo(-0.14 * r, 0.02 * r);
    ei.quadraticTo(-0.02 * r, -0.34 * r, 0.1 * r, -0.5 * r);
    ei.quadraticTo(0.18 * r, -0.24 * r, 0.17 * r, 0.04 * r);
    ei.close();

    // One fluffy tail from its base (0, 0) up to a flicked tip at (0.1, -1.42); the white tip shares the edges.
    const lx = [-0.16, -0.6, -0.5, 0.1].map((it) => it * r);
    const ly = [0, -0.28, -1.08, -1.42].map((it) => it * r);
    const rx = [0.1, 0.42, 0.6, 0.16].map((it) => it * r);
    const ry = [-1.42, -1.12, -0.32, 0].map((it) => it * r);
    const tp = this.tailPath;
    tp.moveTo(lx[0], ly[0]);
    tp.cubicTo(lx[1], ly[1], lx[2], ly[2], lx[3], ly[3]);
    tp.cubicTo(rx[1], ry[1], rx[2], ry[2], rx[3], ry[3]);
    tp.close();
    const left = splitCubic(lx, ly, 0.84); // second half: from the tip boundary to the tip
    const right = splitCubic(rx, ry, 0.2); // first half: from the tip down to the boundary
    const tip = this.tipPath;
    tip.moveTo(left[8], left[9]);
    tip.cubicTo(left[10], left[11], left[12], left[13], lx[3], ly[3]);
    tip.cubicTo(right[2], right[3], right[4], right[5], right[6], right[7]);
    tip.quadraticTo((left[8] + right[6]) / 2, (left[9] + right[7]) / 2 + 0.16 * r, left[8], left[9]);
    tip.close();
  }

  // ---- behaviour ----

  specialDur = 2.2;

  poseTarget(s: PetSim, mood: Mood): number {
    if (s.trick === 'SPECIAL' || s.trick === 'DANCE') return 1;
    if (mood === 'SLEEP') return -1;
    if (mood === 'HAPPY' || mood === 'LOVE' || mood === 'SURPRISED' || mood === 'ANGRY') return 1;
    if (mood === 'THINKING') return 0.45;
    return 0;
  }

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 2);
    s.jump(220);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    if (crossed(prev, t, 0.45) || crossed(prev, t, 1.15)) {
      s.light();
      const n = 7;
      const off = t < 1 ? 0 : PI_F / n;
      for (let i = 0; i < n; i++) {
        const a = off + (i * 2 * PI_F) / n;
        s.fx(FX_FIRE, s.x, s.y + s.hop, cos(a) * 150, sin(a) * 150 - 20, 1.0, 7, { drag: 2.2, wobble: 10 });
      }
    }
    if (crossed(prev, t, 1.8)) s.burst(P_SPARKLE, 6);
  }

  workTick(s: PetSim) {
    s.fx(FX_FIRE, s.x + (Math.random() - 0.2) * s.r * 1.6, s.y - s.r * 0.9, 0, -34, 1.4, 5.5, { wobble: 22, slow: true });
  }

  celebrate(s: PetSim) {
    for (let i = 0; i < 6; i++) {
      const a = -PI_F / 2 + (i - 2.5) * 0.42;
      s.fx(FX_FIRE, s.x, s.y - s.r * 0.6, cos(a) * 190, sin(a) * 190, 1.1, 7, { drag: 2, wobble: 12 });
    }
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_GLINT, 4, s.x, s.y + s.hop + s.r * 0.3, 80, 0.45, 3);
  }

  angryTick(s: PetSim) {
    s.fxBurst(FX_FIRE, 3, s.x, s.y - s.r, 70, 0.7, 5, { upBias: 60 });
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_FIRE) {
      this.drawFoxfire(ds, alpha);
    } else {
      ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
    }
  }

  drawTreat(ds: DrawScope) {
    // inari: a golden tofu pouch with rice peeking out
    ds.drawOval(Color.White, { topLeft: Offset(-0.8, -0.78), size: Size(1.6, 0.62) });
    ds.drawOval(new Color(0xffd9993a), { topLeft: Offset(-1, -0.55), size: Size(2, 1.25) });
    ds.drawOval(new Color(0xfff0b85c), { topLeft: Offset(-0.7, -0.42), size: Size(1.1, 0.4) });
    ds.drawOval(this.ink, { topLeft: Offset(-1, -0.55), size: Size(2, 1.25), style: this.unitOutline });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    this.drawTails(ds, s, mood);
    drawFeet(ds, s, this, this.socks, this.ink, { dx: 0.36, y: 0.86, w: 0.36, h: 0.26 });
    this.drawEars(ds, s, mood);
    ds.drawPath(this.bodyPath, this.bodyBrush);
    ds.drawPath(this.maskPath, this.cream);
    ds.drawPath(this.chestPath, this.cream);
    if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.22));
    ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
    ds.drawOval(Color.White.copy(0.45), { topLeft: Offset(-0.66 * r, -0.74 * r), size: Size(0.32 * r, 0.17 * r) });
    // nose
    ds.drawOval(this.ink, { topLeft: Offset(-0.085 * r, 0.1 * r), size: Size(0.17 * r, 0.12 * r) });
    ds.drawCircle(Color.White.copy(0.7), { radius: 0.025 * r, center: Offset(-0.03 * r, 0.13 * r) });
    drawFace(ds, s, this, mood);
    if (mood === 'THINKING') this.drawFoxfireRing(ds, s);
  }

  private drawEars(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    const base =
      mood === 'ANGRY' ? 58 : mood === 'SLEEP' ? 38 : mood === 'DIZZY' ? 30 + sin(t * 9) * 12 : mood === 'SURPRISED' ? 2 : mood === 'THINKING' ? 10 : 14;
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      // a little flick on each blink, the right ear more
      const twitch = s.blink * (side === 1 ? 16 : 6);
      const ang = base + twitch + s.antenna.v * 0.35 * sgn;
      ds.withTransform(
        (tr) => {
          tr.translate(sgn * 0.5 * r, -0.66 * r);
          tr.scale(sgn, 1, Offset.Zero);
          tr.rotate(ang, Offset.Zero);
        },
        () => {
          ds.drawPath(this.earPath, this.furMid);
          ds.drawPath(this.earInner, this.innerEar);
          ds.drawPath(this.earPath, this.ink, { style: this.outlineStroke });
        },
      );
    }
  }

  /** Mirrored toward the middle of the screen, so it never sticks out past the edge the pet is near. */
  private drawTails(ds: DrawScope, s: PetSim, mood: Mood) {
    ds.withTransform(
      (tr) => tr.scale(s.facing(), 1, Offset.Zero),
      () => this.drawTailsInner(ds, s, mood),
    );
  }

  private drawTailsInner(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    const p = s.pose.v;
    // calm: one bushy bundle up to the right; happy: a full fan; asleep: wrapped around the front
    let spread = p >= 0 ? 70 + 140 * p : 70 + 10 * p;
    const center = p >= 0 ? 48 * (1 - p) : 48 - 72 * p;
    if (s.trick === 'SPECIAL') spread *= 1 + 0.12 * sin(s.trickP() * PI_F * 4);
    const puff = mood === 'ANGRY' ? 1.3 : s.trick === 'SPECIAL' ? 1.12 : 1;
    const n = this.tails;
    const sway = mood === 'THINKING' ? 9 : s.trick === 'DANCE' ? 16 : mood === 'SLEEP' ? 2 : 5;
    for (let i = 0; i < n; i++) {
      const f = n === 1 ? 0.5 : i / (n - 1);
      let ang = (n === 1 ? center + 10 : center - spread / 2 + spread * f) + sin(t * 2.2 + i * 0.7) * sway - s.antenna.v * 0.5;
      if (mood === 'ANGRY') ang += sin(t * 40 + i) * 2.5;
      // the outermost right tail does the waving
      if (i === n - 1 && s.wave > 0) ang += s.wave * (-30 + sin(t * 15) * 28);
      const len = 1.45 + (n > 1 ? 0.3 * (1 - abs(f - 0.5) * 2) : 0.3);
      ds.withTransform(
        (tr) => {
          tr.translate(0, 0.4 * r);
          tr.rotate(ang, Offset.Zero);
          tr.scale(puff, len, Offset.Zero);
        },
        () => {
          ds.drawPath(this.tailPath, this.furMid);
          ds.drawPath(this.tipPath, this.tip);
          ds.drawPath(this.tailPath, this.ink, { style: this.tailStroke });
        },
      );
    }
  }

  private drawFoxfireRing(ds: DrawScope, s: PetSim) {
    const r = this.r;
    const t = s.animT;
    for (let i = 0; i <= 2; i++) {
      const o = t * 2.4 + i * 2.094;
      const fx = cos(o) * 1.05 * r;
      const fy = -1.05 * r + sin(o) * 0.3 * r;
      const flick = 1 + 0.15 * sin(t * 13 + i * 2);
      unit(ds, fx, fy, 0.2 * r * flick, sin(t * 7 + i) * 10, () => this.drawFoxfire(ds, 1));
    }
  }

  /** One foxfire in unit space: soft glow, the flame, a white-hot core. */
  private drawFoxfire(ds: DrawScope, alpha: number) {
    ds.drawCircle(this.fire.copy(alpha * 0.22), { radius: 1.15, center: Offset(0, 0.15) });
    ds.drawPath(this.flame, this.fire.copy(alpha * 0.92));
    ds.withTransform(
      (tr) => {
        tr.translate(0, 0.3);
        tr.scale(0.5, 0.5, Offset.Zero);
      },
      () => ds.drawPath(this.flame, Color.White.copy(alpha * 0.95)),
    );
  }
}

/**
 * Splits the cubic Bézier ([xs], [ys]: 4 points) at [t]: returns 16 numbers, the first half's 4 points (x, y) then the
 * second half's 4 points.
 */
export function splitCubic(xs: number[], ys: number[], t: number): number[] {
  const lerp = (a: number, b: number) => a + (b - a) * t;
  const x01 = lerp(xs[0], xs[1]);
  const y01 = lerp(ys[0], ys[1]);
  const x12 = lerp(xs[1], xs[2]);
  const y12 = lerp(ys[1], ys[2]);
  const x23 = lerp(xs[2], xs[3]);
  const y23 = lerp(ys[2], ys[3]);
  const x012 = lerp(x01, x12);
  const y012 = lerp(y01, y12);
  const x123 = lerp(x12, x23);
  const y123 = lerp(y12, y23);
  const xm = lerp(x012, x123);
  const ym = lerp(y012, y123);
  return [xs[0], ys[0], x01, y01, x012, y012, xm, ym, xm, ym, x123, y123, x23, y23, xs[3], ys[3]];
}
