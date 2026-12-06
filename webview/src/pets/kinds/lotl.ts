// Port of the app's ui/components/pet/PetLotl.kt.
import { crossed, FaceSpec, PetArt, PI_F, smooth } from '../art';
import { drawArms, drawFace, drawFeet } from '../artDraw';
import { Brush, Color, Offset, Path, Size, Stroke, type DrawScope } from '../draw';
import type { Mood, PetSim } from '../sim';

const { sin, cos, max } = Math;
const FX_BUBBLE = 1;

/**
 * Lotl: a smiley axolotl with a wide head, three feathery gills on each side and a little fin tail. The gills wiggle
 * (fluff up when happy, flare when annoyed), bubbles rise while the agent works. Signature move: "Bubble" (blows a big
 * bubble that wobbles and pops into little ones).
 */
export class LotlArt extends PetArt {
  private readonly skin: Color[];
  private readonly gill: Color;
  private readonly gillDark: Color;
  private readonly bellyC: Color;
  private readonly ink: Color;
  private readonly spots: boolean;

  readonly face: FaceSpec;

  private readonly bubbleC = new Color(0xff8fd3ff);
  private readonly skinMid: Color;
  private readonly bodyBrush: Brush;
  private readonly bubbleStroke: Stroke;

  private readonly bodyPath = new Path();
  /** One gill pointing right from (0, 0): a stalk with a frilly edge. */
  private readonly gillPath = new Path();
  private readonly tailPath = new Path();
  private readonly shrimp = new Path();

  constructor(d: number, palette: number) {
    super(d);
    switch (palette) {
      case 1:
        this.skin = [new Color(0xffdde8c8), new Color(0xffb7c99a), new Color(0xff8fa474)];
        this.gill = new Color(0xffd06c8c);
        this.gillDark = new Color(0xffa54766);
        this.bellyC = new Color(0xffeef2de);
        this.ink = new Color(0xff3a4a2a);
        this.spots = true;
        break;
      case 2:
        this.skin = [new Color(0xfffff3cc), new Color(0xffffe39a), new Color(0xfff5c04a)];
        this.gill = new Color(0xffff8a5b);
        this.gillDark = new Color(0xffd9603a);
        this.bellyC = new Color(0xfffff8e0);
        this.ink = new Color(0xff6e4a12);
        this.spots = false;
        break;
      case 3:
        this.skin = [new Color(0xffe4f2ff), new Color(0xffbfe0ff), new Color(0xff8fc0f5)];
        this.gill = new Color(0xff5c7bff);
        this.gillDark = new Color(0xff3a55d0);
        this.bellyC = new Color(0xfff0f8ff);
        this.ink = new Color(0xff1e3a6e);
        this.spots = false;
        break;
      default:
        this.skin = [new Color(0xffffe6ee), new Color(0xffffc2d6), new Color(0xffff9cbc)];
        this.gill = new Color(0xffff5c8a);
        this.gillDark = new Color(0xffd93a6a);
        this.bellyC = new Color(0xfffff0f5);
        this.ink = new Color(0xff7a2a4a);
        this.spots = false;
    }
    this.face = new FaceSpec({
      eyeY: -0.14,
      eyeDX: 0.5,
      eyeW: 0.075,
      eyeH: 0.09,
      mouthY: 0.14,
      mouthScale: 1.5,
      cheekY: 0.0,
      cheekDX: 0.66,
      plainEyes: true,
      headTop: -0.9,
      pupil: new Color(0xff241b2b),
      cheek: new Color(0xffff7fa8),
      ink: this.ink,
    });

    const r = this.r;
    this.skinMid = this.skin[1];
    this.bodyBrush = Brush.verticalGradient({ colors: this.skin, startY: -r, endY: r });
    this.bubbleStroke = new Stroke({ width: 1.4 * d });

    const b = this.bodyPath;
    b.moveTo(0, -0.82 * r);
    b.cubicTo(0.72 * r, -0.82 * r, 1.08 * r, -0.45 * r, 1.08 * r, 0.12 * r);
    b.cubicTo(1.08 * r, 0.72 * r, 0.65 * r, 0.96 * r, 0, 0.96 * r);
    b.cubicTo(-0.65 * r, 0.96 * r, -1.08 * r, 0.72 * r, -1.08 * r, 0.12 * r);
    b.cubicTo(-1.08 * r, -0.45 * r, -0.72 * r, -0.82 * r, 0, -0.82 * r);
    b.close();

    const g = this.gillPath;
    g.moveTo(0, -0.07 * r);
    g.quadraticTo(0.3 * r, -0.13 * r, 0.5 * r, -0.1 * r);
    g.quadraticTo(0.62 * r, -0.04 * r, 0.56 * r, 0.04 * r);
    g.quadraticTo(0.3 * r, 0.12 * r, 0, 0.07 * r);
    g.close();

    const sh = this.shrimp;
    sh.moveTo(0.7, -0.6);
    sh.cubicTo(-0.4, -1.0, -1.0, 0.2, -0.2, 0.75);
    sh.lineTo(0.05, 0.45);
    sh.cubicTo(-0.5, 0.1, -0.2, -0.55, 0.55, -0.25);
    sh.close();
  }

  // ---- behaviour ----

  specialDur = 2.3;

  poseTarget(_s: PetSim, mood: Mood): number {
    switch (mood) {
      case 'HAPPY':
      case 'LOVE':
        return 1;
      case 'ANGRY':
      case 'SURPRISED':
        return 0.7;
      case 'SLEEP':
        return -0.6;
      default:
        return 0;
    }
  }

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 1.5);
  }

  specialMood(s: PetSim): Mood {
    return s.trickT < 1.65 ? 'NORMAL' : 'HAPPY';
  }

  /** The big bubble's radius (in r) while it grows, 0 when there is none. */
  private bubbleR(t: number): number {
    return t < 0.25 || t >= 1.65 ? 0 : 0.85 * smooth(0.25, 1.5, t);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    s.mouthOpen = t >= 0.2 && t <= 1.65 ? 0.35 : 0;
    if (crossed(prev, t, 1.65)) {
      s.say(s.lines.special2(), 1.2);
      s.light();
      s.squash.vel -= 5;
      const br = 0.85 * s.r;
      const cx = s.x;
      const cy = s.y + s.hop + 0.35 * s.r; // the bubble's center when it pops (see drawCharacter)
      for (let i = 0; i < 9; i++) {
        const a = (i * 2 * PI_F) / 9;
        s.fx(FX_BUBBLE, cx + cos(a) * br, cy + sin(a) * br, cos(a) * 110, sin(a) * 110 - 30, 1.1, 3.5 + Math.random() * 2, { drag: 2, wobble: 14 });
      }
    }
  }

  workTick(s: PetSim) {
    s.fx(FX_BUBBLE, s.x + (Math.random() - 0.5) * s.r * 0.8, s.y - s.r * 0.6, 0, -42, 1.7, 3.5 + Math.random() * 1.5, { wobble: 24, slow: true });
  }

  celebrate(s: PetSim) {
    const rnd = Math.random;
    for (let i = 0; i < 8; i++) {
      s.fx(FX_BUBBLE, s.x + (rnd() - 0.5) * s.r * 1.6, s.y, (rnd() - 0.5) * 60, -(90 + rnd() * 90), 1.2, 3 + rnd() * 3, { wobble: 18 });
    }
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_BUBBLE, 3, s.x, s.y + s.hop, 60, 0.7, 3, { upBias: 40 });
  }

  angryTick(s: PetSim) {
    s.fxBurst(FX_BUBBLE, 4, s.x, s.y - s.r * 0.5, 120, 0.7, 3);
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_BUBBLE) {
      ds.drawCircle(this.bubbleC.copy(alpha * 0.18), { radius: 1, center: Offset.Zero });
      ds.drawCircle(this.bubbleC.copy(alpha * 0.9), { radius: 1, center: Offset.Zero, style: this.unitThin });
      ds.drawCircle(Color.White.copy(alpha * 0.9), { radius: 0.25, center: Offset(-0.38, -0.38) });
    } else {
      ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
    }
  }

  drawTreat(ds: DrawScope) {
    ds.drawPath(this.shrimp, new Color(0xffff9c8a));
    ds.drawPath(this.shrimp, new Color(0xffb4473a), { style: this.unitOutline });
    ds.drawCircle(new Color(0xff241b2b), { radius: 0.09, center: Offset(0.45, -0.52) });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    this.drawTail(ds, s, t);
    drawFeet(ds, s, this, this.skin[2], this.ink, { dx: 0.48, y: 0.86, w: 0.32, h: 0.24 });
    this.drawGills(ds, s, mood, t);
    ds.drawPath(this.bodyPath, this.bodyBrush);
    ds.drawOval(this.bellyC, { topLeft: Offset(-0.62 * r, 0.32 * r), size: Size(1.24 * r, 0.6 * r) });
    if (this.spots) {
      const spot = this.ink.copy(0.3);
      ds.drawCircle(spot, { radius: 0.06 * r, center: Offset(-0.2 * r, -0.6 * r) });
      ds.drawCircle(spot, { radius: 0.05 * r, center: Offset(0.25 * r, -0.52 * r) });
      ds.drawCircle(spot, { radius: 0.04 * r, center: Offset(0.62 * r, -0.3 * r) });
      ds.drawCircle(spot, { radius: 0.05 * r, center: Offset(-0.7 * r, -0.2 * r) });
    }
    if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.2));
    ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
    ds.drawOval(Color.White.copy(0.55), { topLeft: Offset(-0.7 * r, -0.66 * r), size: Size(0.34 * r, 0.15 * r) });
    drawArms(ds, s, this, mood, this.skinMid, this.ink, { ax: 0.92, ay: 0.38, len: 0.3, thick: 0.18 });
    drawFace(ds, s, this, mood);
    const br = s.trick === 'SPECIAL' ? this.bubbleR(s.trickT) : 0;
    if (br > 0) {
      // the big bubble, growing in front of the mouth (see-through) and wobbling
      const wob = 1 + 0.05 * sin(s.trickT * 14);
      const cy = (0.14 + 0.25 * br) * r;
      ds.withTransform(
        (tr) => tr.scale(wob, 2 - wob, Offset(0, cy)),
        () => {
          ds.drawCircle(this.bubbleC.copy(0.18), { radius: br * r, center: Offset(0, cy) });
          ds.drawCircle(this.bubbleC, { radius: br * r, center: Offset(0, cy), style: this.bubbleStroke });
          ds.drawCircle(Color.White.copy(0.85), { radius: br * 0.22 * r, center: Offset(-br * 0.42 * r, cy - br * 0.42 * r) });
        },
      );
    }
  }

  private drawGills(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const p = s.pose.v;
    const fluff = 1 + 0.18 * max(p, 0);
    const spread = 1 + 0.3 * p;
    const color = mood === 'ANGRY' ? this.gillDark : this.gill;
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      for (let k = 0; k <= 2; k++) {
        const base = (-48 + k * 34) * spread;
        const wig = sin(t * 4 + k * 1.1 + side * 0.6) * 9 + s.antenna.v * 0.4 * sgn;
        ds.withTransform(
          (tr) => {
            tr.translate(sgn * 0.84 * r, (-0.34 + k * 0.16) * r);
            tr.scale(sgn * fluff, fluff, Offset.Zero);
            tr.rotate(base + wig, Offset.Zero);
          },
          () => {
            ds.drawPath(this.gillPath, color);
            ds.drawLine(Color.White.copy(0.35), Offset(0.05 * r, 0), Offset(0.45 * r, -0.04 * r), { strokeWidth: 0.03 * r, cap: 'round' });
            ds.drawPath(this.gillPath, this.ink, { style: this.thinStroke });
          },
        );
      }
    }
  }

  /** Mirrored toward the middle of the screen, so it never sticks out past the edge the pet is near. */
  private drawTail(ds: DrawScope, s: PetSim, t: number) {
    ds.withTransform(
      (tr) => tr.scale(s.facing(), 1, Offset.Zero),
      () => this.drawTailInner(ds, s, t),
    );
  }

  private drawTailInner(ds: DrawScope, s: PetSim, t: number) {
    const r = this.r;
    const sway = sin(t * 2.6) * 0.12 * r - s.antenna.v * 0.012 * r;
    const tp = this.tailPath;
    tp.reset();
    tp.moveTo(0.55 * r, 0.55 * r);
    tp.quadraticTo(1.25 * r, 0.85 * r + sway * 0.5, 1.5 * r, 0.3 * r + sway);
    tp.quadraticTo(1.2 * r, 0.32 * r + sway * 0.5, 0.7 * r, 0.2 * r);
    tp.close();
    ds.drawPath(tp, this.skin[2]);
    ds.drawPath(tp, this.ink, { style: this.thinStroke });
  }
}
