// Port of the app's ui/components/pet/PetMochi.kt.
import { crossed, FaceSpec, PetArt, smooth } from '../art';
import { drawArms, drawFace, drawFeet } from '../artDraw';
import { Brush, Color, CornerRadius, Offset, Path, Rect, Size, Stroke, type DrawScope } from '../draw';
import { P_HEART, type Mood, type PetSim } from '../sim';

const { sin } = Math;
const FX_GLINT = PetArt.FX_GLINT;
const FX_NOTE = 1;
const FX_PAW = 2;
const SIDES = [-1, 1];

/**
 * Mochi: a round, soft cat. Ears flatten and perk up, whiskers twitch, the tail swishes (straight up with a curl when
 * happy, puffed when annoyed, wrapped around its feet asleep). Optional collar bell. Paw prints while the agent works.
 * Signature move: "Stretch" (a long stretch and yawn, then a purr with little notes).
 */
export class MochiArt extends PetArt {
  private readonly fur: Color[];
  private readonly ink: Color;
  private readonly innerEar: Color;
  private readonly nose: Color;
  private readonly stripes: Color | null;
  private readonly muzzle: Color | null;
  private readonly whisker: Color;

  readonly face: FaceSpec;
  private readonly noteColor = new Color(0xffb48cff);
  private readonly pawColor = new Color(0xffff9fc0);

  private readonly furMid: Color;
  private readonly bodyBrush: Brush;
  private readonly tailW: number;
  private readonly tailOutline: Stroke;
  private readonly tailFill: Stroke;
  private readonly tailOutlinePuff: Stroke;
  private readonly tailFillPuff: Stroke;
  private readonly stripeStroke: Stroke;

  private readonly bodyPath = new Path();
  private readonly muzzlePath = new Path();
  /** Right ear around its base (0, 0); mirrored for the left. */
  private readonly earPath = new Path();
  private readonly earInner = new Path();
  private readonly nosePath = new Path();
  private readonly note = new Path();
  private readonly tailPath = new Path();

  constructor(
    d: number,
    palette: number,
    private readonly bell: boolean,
  ) {
    super(d);
    switch (palette) {
      case 1:
        this.fur = [new Color(0xffffddb0), new Color(0xffffb36b), new Color(0xfff08a3c)];
        this.ink = new Color(0xff6b3412);
        this.innerEar = new Color(0xffffb8a0);
        this.nose = new Color(0xffff8f8f);
        this.stripes = new Color(0xffc9601e);
        this.muzzle = new Color(0xfffff1e0);
        this.whisker = new Color(0xff6b3412);
        break;
      case 2:
        this.fur = [new Color(0xff5e5e6e), new Color(0xff3a3a48), new Color(0xff26262f)];
        this.ink = new Color(0xff15151c);
        this.innerEar = new Color(0xffff9fb8);
        this.nose = new Color(0xffff8fa8);
        this.stripes = null;
        this.muzzle = new Color(0xffffffff);
        this.whisker = new Color(0xffe6e6ee);
        break;
      case 3:
        this.fur = [new Color(0xffdde1e8), new Color(0xffb4bac8), new Color(0xff8e95a6)];
        this.ink = new Color(0xff3a3f4d);
        this.innerEar = new Color(0xfff5b7c8);
        this.nose = new Color(0xffe88fa0);
        this.stripes = new Color(0xff6e7486);
        this.muzzle = new Color(0xfff2f3f7);
        this.whisker = new Color(0xff3a3f4d);
        break;
      default:
        this.fur = [new Color(0xffffffff), new Color(0xfff6f2fa), new Color(0xffe2daec)];
        this.ink = new Color(0xff4a3f5c);
        this.innerEar = new Color(0xffffb8cc);
        this.nose = new Color(0xffff8fa8);
        this.stripes = null;
        this.muzzle = null;
        this.whisker = new Color(0xff4a3f5c);
    }
    this.face = new FaceSpec({
      eyeY: -0.14,
      eyeDX: 0.38,
      eyeW: 0.2,
      eyeH: 0.23,
      mouthY: 0.27,
      mouthScale: 0.85,
      cheekY: 0.1,
      cheekDX: 0.66,
      animalMouth: true,
      headTop: -0.95,
      ink: this.ink,
    });

    const r = this.r;
    this.furMid = this.fur[1];
    this.bodyBrush = Brush.verticalGradient({ colors: this.fur, startY: -r, endY: r });
    this.tailW = 0.22 * r;
    this.tailOutline = new Stroke({ width: this.tailW + 2.6 * d, cap: 'round' });
    this.tailFill = new Stroke({ width: this.tailW, cap: 'round' });
    this.tailOutlinePuff = new Stroke({ width: this.tailW * 1.6 + 2.6 * d, cap: 'round' });
    this.tailFillPuff = new Stroke({ width: this.tailW * 1.6, cap: 'round' });
    this.stripeStroke = new Stroke({ width: 0.07 * r, cap: 'round' });

    const b = this.bodyPath;
    b.moveTo(0, -0.86 * r);
    b.cubicTo(0.66 * r, -0.86 * r, 1.05 * r, -0.45 * r, 1.05 * r, 0.18 * r);
    b.cubicTo(1.05 * r, 0.74 * r, 0.62 * r, 0.96 * r, 0, 0.96 * r);
    b.cubicTo(-0.62 * r, 0.96 * r, -1.05 * r, 0.74 * r, -1.05 * r, 0.18 * r);
    b.cubicTo(-1.05 * r, -0.45 * r, -0.66 * r, -0.86 * r, 0, -0.86 * r);
    b.close();

    const m = this.muzzlePath;
    m.moveTo(0, 0.02 * r);
    m.cubicTo(0.3 * r, -0.04 * r, 0.62 * r, 0.08 * r, 0.7 * r, 0.36 * r);
    m.cubicTo(0.72 * r, 0.7 * r, 0.4 * r, 0.94 * r, 0, 0.94 * r);
    m.cubicTo(-0.4 * r, 0.94 * r, -0.72 * r, 0.7 * r, -0.7 * r, 0.36 * r);
    m.cubicTo(-0.62 * r, 0.08 * r, -0.3 * r, -0.04 * r, 0, 0.02 * r);
    m.close();

    const e = this.earPath;
    e.moveTo(-0.26 * r, 0.08 * r);
    e.quadraticTo(-0.1 * r, -0.36 * r, 0.08 * r, -0.56 * r);
    e.quadraticTo(0.26 * r, -0.24 * r, 0.27 * r, 0.1 * r);
    e.close();
    const ei = this.earInner;
    ei.moveTo(-0.13 * r, 0.04 * r);
    ei.quadraticTo(-0.04 * r, -0.24 * r, 0.07 * r, -0.38 * r);
    ei.quadraticTo(0.16 * r, -0.16 * r, 0.15 * r, 0.06 * r);
    ei.close();

    const n = this.nosePath;
    n.moveTo(-0.07 * r, 0.1 * r);
    n.lineTo(0.07 * r, 0.1 * r);
    n.lineTo(0, 0.18 * r);
    n.close();

    const nt = this.note;
    nt.addOval(Rect(-0.75, 0.2, 0.05, 0.85));
    nt.moveTo(-0.05, 0.5);
    nt.lineTo(-0.05, -0.9);
    nt.lineTo(0.6, -0.6);
    nt.lineTo(0.6, -0.35);
    nt.lineTo(0.05, -0.6);
    nt.lineTo(0.05, 0.5);
    nt.close();
  }

  // ---- behaviour ----

  specialDur = 2.5;

  poseTarget(s: PetSim, mood: Mood): number {
    if (mood === 'SLEEP') return -1;
    if (s.trick === 'SPECIAL' || mood === 'HAPPY' || mood === 'LOVE') return 1;
    if (mood === 'ANGRY' || mood === 'SURPRISED') return 0.6;
    return 0;
  }

  specialMood(s: PetSim): Mood {
    return s.trickT < 0.95 ? 'NORMAL' : 'HAPPY';
  }

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 2.2);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    const rnd = Math.random;
    s.mouthOpen = this.stretchAmount(t) * 0.9;
    if (t > 1) {
      s.tilt.vel += sin(t * 70) * 30; // the purr
      for (let k = 1.05; k < 2.3; k += 0.4) {
        if (crossed(prev, t, k)) {
          s.light();
          s.fx(FX_NOTE, s.x + (rnd() - 0.5) * s.r, s.y - s.r * 0.9, (rnd() - 0.5) * 40, -55, 1.2, 5, { wobble: 16, rot: (rnd() - 0.5) * 30 });
        }
      }
    }
    if (crossed(prev, t, 2.2)) s.burst(P_HEART, 3);
  }

  private stretchAmount(t: number) {
    return smooth(0.05, 0.4, t) * (1 - smooth(0.7, 0.95, t));
  }

  workTick(s: PetSim) {
    const rnd = Math.random;
    s.fx(FX_PAW, s.x + (rnd() - 0.5) * s.r * 2.2, s.y - s.r * (1.2 + rnd() * 0.5), 0, -10, 1.6, 4.5, { rot: (rnd() - 0.5) * 50, slow: true });
  }

  celebrate(s: PetSim) {
    s.fxBurst(FX_NOTE, 4, s.x, s.y - s.r * 0.6, 120, 1.0, 5, { upBias: 60 });
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_GLINT, 3, s.x, s.y + s.r * 0.3 + s.hop, 70, 0.45, 3);
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_NOTE) {
      ds.drawPath(this.note, this.noteColor.copy(alpha));
    } else if (variant === FX_PAW) {
      const c = this.pawColor.copy(alpha * 0.85);
      ds.drawOval(c, { topLeft: Offset(-0.45, -0.05), size: Size(0.9, 0.75) });
      ds.drawCircle(c, { radius: 0.2, center: Offset(-0.55, -0.3) });
      ds.drawCircle(c, { radius: 0.2, center: Offset(-0.2, -0.62) });
      ds.drawCircle(c, { radius: 0.2, center: Offset(0.2, -0.62) });
      ds.drawCircle(c, { radius: 0.2, center: Offset(0.55, -0.3) });
    } else {
      ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
    }
  }

  drawTreat(ds: DrawScope) {
    // a little milk bottle
    ds.drawRoundRect(Color.White, { topLeft: Offset(-0.5, -0.55), size: Size(1, 1.4), cornerRadius: CornerRadius(0.3) });
    ds.drawRoundRect(new Color(0xff5da9ff), { topLeft: Offset(-0.32, -0.9), size: Size(0.64, 0.4), cornerRadius: CornerRadius(0.1) });
    ds.drawRoundRect(new Color(0xffbfdfff), { topLeft: Offset(-0.5, 0.05), size: Size(1, 0.32) });
    ds.drawRoundRect(this.ink, { topLeft: Offset(-0.5, -0.55), size: Size(1, 1.4), cornerRadius: CornerRadius(0.3), style: this.unitOutline });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    const stretch = s.trick === 'SPECIAL' ? this.stretchAmount(s.trickT) : 0;
    ds.withTransform(
      (tr) => {
        // the stretch: long and low, pivoting on the feet
        tr.scale(1 + 0.22 * stretch, 1 - 0.16 * stretch, Offset(0, 0.9 * r));
      },
      () => {
        this.drawTail(ds, s, mood, t);
        drawFeet(ds, s, this, this.muzzle ?? this.furMid, this.ink, { dx: 0.4, y: 0.86, w: 0.38, h: 0.26 });
        this.drawEars(ds, s, mood, t);
        ds.drawPath(this.bodyPath, this.bodyBrush);
        if (this.muzzle) ds.drawPath(this.muzzlePath, this.muzzle);
        if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.2));
        const st = this.stripes;
        if (st) {
          ds.drawLine(st, Offset(0, -0.82 * r), Offset(0, -0.62 * r), { strokeWidth: 0.07 * r, cap: 'round' });
          ds.drawLine(st, Offset(-0.18 * r, -0.8 * r), Offset(-0.14 * r, -0.64 * r), { strokeWidth: 0.06 * r, cap: 'round' });
          ds.drawLine(st, Offset(0.18 * r, -0.8 * r), Offset(0.14 * r, -0.64 * r), { strokeWidth: 0.06 * r, cap: 'round' });
          for (const sgn of SIDES) {
            ds.drawLine(st, Offset(sgn * 1.03 * r, 0.0), Offset(sgn * 0.82 * r, 0.04 * r), { strokeWidth: 0.06 * r, cap: 'round' });
            ds.drawLine(st, Offset(sgn * 1.03 * r, 0.18 * r), Offset(sgn * 0.84 * r, 0.2 * r), { strokeWidth: 0.06 * r, cap: 'round' });
          }
        }
        ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
        ds.drawOval(Color.White.copy(0.5), { topLeft: Offset(-0.7 * r, -0.68 * r), size: Size(0.32 * r, 0.16 * r) });
        if (this.bell) this.drawCollar(ds, s);
        drawArms(ds, s, this, mood, this.muzzle ?? this.furMid, this.ink, { ax: 0.74, ay: 0.42, len: 0.36, thick: 0.24 });
        ds.drawPath(this.nosePath, this.nose);
        drawFace(ds, s, this, mood);
        this.drawWhiskers(ds, s, t);
      },
    );
  }

  private drawEars(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const base = mood === 'ANGRY' ? 62 : mood === 'SLEEP' ? 24 : mood === 'DIZZY' ? 28 + sin(t * 9) * 10 : mood === 'SURPRISED' ? 0 : 12;
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      const ang = base + s.blink * (side === 0 ? 14 : 4) + s.antenna.v * 0.3 * sgn;
      ds.withTransform(
        (tr) => {
          tr.translate(sgn * 0.55 * r, -0.62 * r);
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

  private drawWhiskers(ds: DrawScope, s: PetSim, t: number) {
    const r = this.r;
    const twitch = s.antenna.v * 0.004 * r + sin(t * 3) * 0.01 * r;
    for (const sgn of SIDES)
      for (let k = 0; k <= 2; k++) {
        const y0 = 0.14 * r + k * 0.07 * r;
        const y1 = 0.02 * r + k * 0.14 * r + twitch;
        ds.drawLine(this.whisker.copy(0.75), Offset(sgn * 0.55 * r, y0), Offset(sgn * 1.2 * r, y1), { strokeWidth: 1.1 * this.d, cap: 'round' });
      }
  }

  private drawCollar(ds: DrawScope, s: PetSim) {
    const r = this.r;
    ds.drawLine(new Color(0xffe5484d), Offset(-0.78 * r, 0.5 * r), Offset(0.78 * r, 0.5 * r), { strokeWidth: 0.12 * r, cap: 'round' });
    const bx = s.antenna.v * 0.004 * r;
    const bcx = bx;
    const bcy = 0.64 * r;
    const bc = Offset(bcx, bcy);
    ds.drawCircle(new Color(0xffffcf4a), { radius: 0.12 * r, center: bc });
    ds.drawLine(new Color(0xff9a6a10), Offset(bcx - 0.06 * r, bcy + 0.03 * r), Offset(bcx + 0.06 * r, bcy + 0.03 * r), { strokeWidth: 1.2 * this.d, cap: 'round' });
    ds.drawCircle(Color.White.copy(0.7), { radius: 0.035 * r, center: Offset(bcx - 0.04 * r, bcy - 0.04 * r) });
    ds.drawCircle(this.ink, { radius: 0.12 * r, center: bc, style: this.thinStroke });
  }

  /** One cubic from the hip; its shape blends calm (side), happy (up with a curl) and asleep (around the feet).
   *  Mirrored toward the middle of the screen, so it never sticks out past the edge the pet is near. */
  private drawTail(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    ds.withTransform(
      (tr) => tr.scale(s.facing(), 1, Offset.Zero),
      () => this.drawTailInner(ds, s, mood, t),
    );
  }

  private drawTailInner(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const p = s.pose.v;
    const sway = sin(t * (mood === 'THINKING' ? 4.5 : 2.4)) * 0.18 * r - s.antenna.v * 0.012 * r;
    // control points: calm, then blended toward up (p > 0) or curled (p < 0)
    let c1x = 1.25;
    let c1y = 0.7;
    let c2x = 1.45;
    let c2y = 0.1;
    let ex = 1.2;
    let ey = -0.35;
    if (p > 0) {
      c1x += (1.05 - c1x) * p;
      c1y += (0.3 - c1y) * p;
      c2x += (1.1 - c2x) * p;
      c2y += (-0.5 - c2y) * p;
      ex += (0.8 - ex) * p;
      ey += (-0.82 - ey) * p;
    } else if (p < 0) {
      const q = -p;
      c1x += (0.95 - c1x) * q;
      c1y += (1.08 - c1y) * q;
      c2x += (0.2 - c2x) * q;
      c2y += (1.18 - c2y) * q;
      ex += (-0.4 - ex) * q;
      ey += (0.98 - ey) * q;
    }
    const tp = this.tailPath;
    tp.reset();
    tp.moveTo(0.7 * r, 0.62 * r);
    tp.cubicTo(c1x * r, c1y * r, c2x * r + sway * 0.5, c2y * r, ex * r + sway, ey * r);
    const puff = mood === 'ANGRY';
    ds.drawPath(tp, this.ink, { style: puff ? this.tailOutlinePuff : this.tailOutline });
    ds.drawPath(tp, this.furMid, { style: puff ? this.tailFillPuff : this.tailFill });
    if (this.stripes) {
      // a dark tip on striped cats
      ds.drawCircle(this.stripes, { radius: this.tailW * 0.5, center: Offset(ex * r + sway, ey * r) });
    }
  }
}
