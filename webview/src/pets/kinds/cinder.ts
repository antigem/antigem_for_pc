// Port of the app's ui/components/pet/PetCinder.kt.
import { crossed, FaceSpec, PetArt, smooth } from '../art';
import { drawArms, drawFace, drawFeet, unit } from '../artDraw';
import { Brush, Color, Offset, Path, Size, Stroke, type DrawScope } from '../draw';
import type { Mood, PetSim } from '../sim';

const { sin, max, min, hypot } = Math;
const FX_FIRE = 1;
const FX_SMOKE = 2;

/**
 * Cinder: a baby dragon with little horns, a belly plate, bat wings and a spade-tipped tail. The wings flap while it
 * flies (held, flung or hopping), smoke puffs from its nose while the agent works and when it's annoyed, and a tiny
 * fang shows when it grins. Signature move: "Fire puff" (it breathes in, then a stream of flames toward the middle of
 * the screen, then smoke).
 */
export class CinderArt extends PetArt {
  private readonly scales: Color[];
  private readonly belly: Color;
  private readonly horn: Color;
  private readonly wing: Color;
  private readonly ink: Color;

  readonly face: FaceSpec;

  private readonly fireOuter = new Color(0xffff8a3d);
  private readonly fireCore = new Color(0xffffe27a);
  private readonly smoke = new Color(0xffb9b9c8);
  private readonly scaleMid: Color;
  private readonly bodyBrush: Brush;
  private readonly tailW: number;
  private readonly tailOutline: Stroke;
  private readonly tailFill: Stroke;

  private readonly bodyPath = new Path();
  /** Right wing from its root (0, 0): two scallops along the trailing edge. */
  private readonly wingPath = new Path();
  private readonly wingBone = new Path();
  /** Right horn from its base (0, 0). */
  private readonly hornPath = new Path();
  private readonly spade = new Path();
  private readonly chili = new Path();
  private readonly fang = new Path();
  private readonly tailPath = new Path();

  constructor(d: number, palette: number) {
    super(d);
    switch (palette) {
      case 1:
        this.scales = [new Color(0xffc2f7d8), new Color(0xff5fd394), new Color(0xff2e9e63)];
        this.belly = new Color(0xfff3f8c8);
        this.horn = new Color(0xfffff8dc);
        this.wing = new Color(0xff8fe6b0);
        this.ink = new Color(0xff13422a);
        break;
      case 2:
        this.scales = [new Color(0xffcde6ff), new Color(0xff7fb2ff), new Color(0xff3e6fe0)];
        this.belly = new Color(0xffe2f1ff);
        this.horn = new Color(0xfffff6e0);
        this.wing = new Color(0xff9cc4ff);
        this.ink = new Color(0xff152b5e);
        break;
      case 3:
        this.scales = [new Color(0xffe8d4ff), new Color(0xffb38aff), new Color(0xff7f4fd9)];
        this.belly = new Color(0xffffe3f6);
        this.horn = new Color(0xfffff2dc);
        this.wing = new Color(0xffc8a8ff);
        this.ink = new Color(0xff32185e);
        break;
      default:
        this.scales = [new Color(0xffffbc9a), new Color(0xffff7a4f), new Color(0xffd9472e)];
        this.belly = new Color(0xffffe2b0);
        this.horn = new Color(0xfffff1d6);
        this.wing = new Color(0xffff9a6b);
        this.ink = new Color(0xff5a1e12);
    }
    this.face = new FaceSpec({ eyeY: -0.18, eyeDX: 0.35, eyeW: 0.21, eyeH: 0.25, mouthY: 0.3, cheekY: 0.08, cheekDX: 0.62, headTop: -1.05, ink: this.ink });

    const r = this.r;
    this.scaleMid = this.scales[1];
    this.bodyBrush = Brush.verticalGradient({ colors: this.scales, startY: -r, endY: r });
    this.tailW = 0.2 * r;
    this.tailOutline = new Stroke({ width: this.tailW + 2.6 * d, cap: 'round' });
    this.tailFill = new Stroke({ width: this.tailW, cap: 'round' });

    const b = this.bodyPath;
    b.moveTo(0, -0.98 * r);
    b.cubicTo(0.58 * r, -0.98 * r, 0.98 * r, -0.4 * r, 0.98 * r, 0.2 * r);
    b.cubicTo(0.98 * r, 0.74 * r, 0.6 * r, 0.98 * r, 0, 0.98 * r);
    b.cubicTo(-0.6 * r, 0.98 * r, -0.98 * r, 0.74 * r, -0.98 * r, 0.2 * r);
    b.cubicTo(-0.98 * r, -0.4 * r, -0.58 * r, -0.98 * r, 0, -0.98 * r);
    b.close();

    const w = this.wingPath;
    w.moveTo(0, 0.05 * r);
    w.quadraticTo(0.35 * r, -0.62 * r, 0.98 * r, -0.62 * r);
    w.lineTo(0.84 * r, -0.32 * r);
    w.quadraticTo(0.78 * r, -0.12 * r, 0.6 * r, -0.08 * r);
    w.quadraticTo(0.5 * r, 0.12 * r, 0.3 * r, 0.12 * r);
    w.quadraticTo(0.15 * r, 0.2 * r, 0, 0.05 * r);
    w.close();

    const wb = this.wingBone;
    wb.moveTo(0.05 * r, 0);
    wb.quadraticTo(0.4 * r, -0.5 * r, 0.96 * r, -0.6 * r);
    wb.moveTo(0.45 * r, -0.43 * r);
    wb.lineTo(0.6 * r, -0.08 * r);

    const h = this.hornPath;
    h.moveTo(-0.11 * r, 0.04 * r);
    h.quadraticTo(-0.02 * r, -0.2 * r, 0.12 * r, -0.36 * r);
    h.quadraticTo(0.14 * r, -0.12 * r, 0.12 * r, 0.06 * r);
    h.close();

    const sp = this.spade;
    sp.moveTo(0, -1);
    sp.quadraticTo(0.9, -0.2, 0.25, 0.5);
    sp.lineTo(0, 0.25);
    sp.lineTo(-0.25, 0.5);
    sp.quadraticTo(-0.9, -0.2, 0, -1);
    sp.close();

    const c = this.chili;
    c.moveTo(-0.7, -0.55);
    c.quadraticTo(0.3, -0.6, 0.75, 0.2);
    c.quadraticTo(0.95, 0.7, 0.55, 0.8);
    c.quadraticTo(0.35, 0.1, -0.75, -0.2);
    c.close();

    const f = this.fang;
    f.moveTo(0.09 * r, 0.3 * r);
    f.lineTo(0.15 * r, 0.3 * r);
    f.lineTo(0.12 * r, 0.39 * r);
    f.close();
  }

  // ---- behaviour ----

  specialDur = 1.9;

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 1.7);
  }

  specialMood(s: PetSim): Mood {
    return s.trickT < 0.6 ? 'SURPRISED' : 'HAPPY';
  }

  specialTick(s: PetSim, prev: number, t: number) {
    const rnd = Math.random;
    const breathing = t >= 0.6 && t <= 1.35;
    s.mouthOpen = breathing ? 1 : 0;
    if (crossed(prev, t, 0.6)) {
      s.light();
      s.squash.vel -= 5;
    }
    if (breathing) {
      // a flame every 1/20 s while breathing
      const k0 = Math.trunc(prev * 20);
      const k1 = Math.trunc(t * 20);
      if (k1 > k0) {
        const dir = s.facing();
        s.fx(FX_FIRE, s.x + dir * 0.3 * s.r, s.y + 0.3 * s.r + s.hop, dir * (240 + rnd() * 120), (rnd() - 0.6) * 70, 0.55, 6 + rnd() * 3, {
          drag: 1.4,
          rot: dir * 90,
        });
      }
    }
    if (crossed(prev, t, 1.45)) this.puff(s, 3);
  }

  private puff(s: PetSim, n: number) {
    const rnd = Math.random;
    for (let i = 0; i < n; i++) {
      s.fx(FX_SMOKE, s.x + (rnd() - 0.5) * 0.3 * s.r, s.y + 0.1 * s.r + s.hop, (rnd() - 0.5) * 30, -(40 + rnd() * 30), 1.2, 5, { drag: 1, wobble: 12 });
    }
  }

  workTick(s: PetSim) {
    const rnd = Math.random;
    s.fx(FX_SMOKE, s.x + (rnd() - 0.5) * 0.2 * s.r, s.y + 0.08 * s.r, (rnd() - 0.5) * 10, -30, 1.6, 4.5, { drag: 0.4, wobble: 10, slow: true });
  }

  angryTick(s: PetSim) {
    this.puff(s, 3);
  }

  celebrate(s: PetSim) {
    const rnd = Math.random;
    for (let i = 0; i < 6; i++) {
      s.fx(FX_FIRE, s.x, s.y - 0.5 * s.r, (rnd() - 0.5) * 160, -(200 + rnd() * 100), 0.7, 6, { gravity: 300, drag: 0.8, rot: 0 });
    }
  }

  crumbs(s: PetSim) {
    this.puff(s, 2);
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_FIRE) {
      ds.drawCircle(this.fireOuter.copy(alpha * 0.2), { radius: 1.1, center: Offset(0, 0.15) });
      ds.drawPath(this.flame, this.fireOuter.copy(alpha));
      ds.withTransform(
        (tr) => {
          tr.translate(0, 0.25);
          tr.scale(0.55, 0.55, Offset.Zero);
        },
        () => ds.drawPath(this.flame, this.fireCore.copy(alpha)),
      );
    } else if (variant === FX_SMOKE) {
      ds.drawCircle(this.smoke.copy(alpha * 0.6), { radius: 0.9, center: Offset.Zero });
    } else {
      ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
    }
  }

  drawTreat(ds: DrawScope) {
    ds.drawPath(this.chili, new Color(0xffe53935));
    ds.drawPath(this.chili, new Color(0xff7a1414), { style: this.unitOutline });
    ds.drawLine(new Color(0xff3fa34d), Offset(-0.72, -0.4), Offset(-0.95, -0.75), { strokeWidth: 0.2, cap: 'round' });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    const inhale = s.trick === 'SPECIAL' ? smooth(0, 0.55, s.trickT) * (1 - smooth(0.55, 0.7, s.trickT)) : 0;
    this.drawTail(ds, s, mood, t);
    this.drawWings(ds, s, mood, t);
    drawFeet(ds, s, this, this.scales[2], this.ink, { dx: 0.42, y: 0.86, w: 0.42, h: 0.3 });
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      ds.withTransform(
        (tr) => {
          tr.translate(sgn * 0.4 * r, -0.8 * r);
          tr.scale(sgn, 1, Offset.Zero);
          tr.rotate(8 + s.antenna.v * 0.15, Offset.Zero);
        },
        () => {
          ds.drawPath(this.hornPath, this.horn);
          ds.drawPath(this.hornPath, this.ink, { style: this.thinStroke });
        },
      );
    }
    ds.withTransform(
      (tr) => tr.scale(1 + inhale * 0.1, 1 + inhale * 0.08, Offset(0, 0.9 * r)),
      () => {
        ds.drawPath(this.bodyPath, this.bodyBrush);
        // belly plate with its bands
        ds.drawOval(this.belly, { topLeft: Offset(-0.5 * r, 0.0), size: Size(1.0 * r, 0.95 * r) });
        for (let k = 0; k <= 2; k++) {
          const y = 0.28 * r + k * 0.2 * r;
          ds.drawArc(this.ink.copy(0.25), {
            startAngle: 20,
            sweepAngle: 140,
            useCenter: false,
            topLeft: Offset(-0.38 * r, y - 0.1 * r),
            size: Size(0.76 * r, 0.16 * r),
            style: this.thinStroke,
          });
        }
        if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.22));
        ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
        ds.drawOval(Color.White.copy(0.5), { topLeft: Offset(-0.62 * r, -0.78 * r), size: Size(0.32 * r, 0.16 * r) });
        drawArms(ds, s, this, mood, this.scaleMid, this.ink, { ax: 0.84, ay: 0.22, len: 0.36, thick: 0.22 });
        // nostrils
        ds.drawCircle(this.ink, { radius: 0.03 * r, center: Offset(-0.08 * r, 0.12 * r) });
        ds.drawCircle(this.ink, { radius: 0.03 * r, center: Offset(0.08 * r, 0.12 * r) });
        drawFace(ds, s, this, mood);
        if ((mood === 'HAPPY' || mood === 'LOVE') && s.mouthOpen < 0.05) {
          ds.drawPath(this.fang, Color.White); // a tiny fang
        }
      },
    );
  }

  private drawWings(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const d = this.d;
    const speed = hypot(s.vx, s.vy) / d;
    const flying = max(s.held || s.hop < -2 * d || s.trick === 'DANCE' ? 1 : 0, min(1, speed / 500));
    const idleFlap = mood === 'HAPPY' || mood === 'LOVE' ? 0.45 : 0;
    const amt = max(flying, idleFlap);
    const flap = sin(t * 22) * 30 * amt + sin(t * 2) * 4;
    const fold = mood === 'SLEEP' ? 25 : 0;
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      ds.withTransform(
        (tr) => {
          tr.translate(sgn * 0.6 * r, -0.2 * r);
          tr.scale(sgn, 1, Offset.Zero);
          tr.rotate(-6 + fold - flap, Offset.Zero);
        },
        () => {
          ds.drawPath(this.wingPath, this.wing);
          ds.drawPath(this.wingBone, this.ink.copy(0.45), { style: this.thinStroke });
          ds.drawPath(this.wingPath, this.ink, { style: this.thinStroke });
        },
      );
    }
  }

  /** Mirrored toward the middle of the screen, so it never sticks out past the edge the pet is near. */
  private drawTail(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    ds.withTransform(
      (tr) => tr.scale(s.facing(), 1, Offset.Zero),
      () => this.drawTailInner(ds, s, mood, t),
    );
  }

  private drawTailInner(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const sway = sin(t * 2.3) * 0.1 * r - s.antenna.v * 0.01 * r;
    const lift = mood === 'HAPPY' || mood === 'LOVE' ? -0.25 * r : 0;
    const ex = 1.38 * r;
    const ey = 0.5 * r + sway + lift;
    const tp = this.tailPath;
    tp.reset();
    tp.moveTo(0.55 * r, 0.75 * r);
    tp.quadraticTo(1.15 * r, 0.95 * r, ex, ey);
    ds.drawPath(tp, this.ink, { style: this.tailOutline });
    ds.drawPath(tp, this.scaleMid, { style: this.tailFill });
    const ang = -35 + ((sway + lift) / r) * 40;
    unit(ds, ex + 0.02 * r, ey - 0.08 * r, 0.17 * r, ang, () => {
      ds.drawPath(this.spade, this.scales[2]);
      ds.drawPath(this.spade, this.ink, { style: this.unitOutline });
    });
  }
}
