// Port of the app's ui/components/pet/PetFrost.kt.
import { crossed, FaceSpec, PetArt, smooth } from '../art';
import { armAngle, drawFace, drawFeet } from '../artDraw';
import { Brush, clamp, Color, CornerRadius, Offset, Path, Size, type DrawScope } from '../draw';
import type { Mood, PetSim } from '../sim';

const { sin } = Math;
const FX_SNOW = 1;
const FX_CHIP = 2;
const HITS = [0.7, 1.2, 1.7];
const REST = -58; // axe up by its shoulder
const UP = -105; // raised overhead
const DOWN = 35; // the blade down in front

/**
 * Frost: a round polar bear cub in a striped scarf, carrying a little wood axe (can be switched off). Small dark eyes,
 * a big muzzle, round ears; the scarf end swings when it moves. Snowflakes drift down while the agent works.
 * Signature move: "Chop!" (three chops with flying wood chips and snow) or, without the axe, "Stomp" (snow stomps).
 */
export class FrostArt extends PetArt {
  private readonly fur: Color[];
  private readonly muzzle: Color;
  private readonly innerEar: Color;
  private readonly scarf: Color;
  private readonly stripe: Color;
  private readonly ink: Color;

  readonly face: FaceSpec;

  private readonly furMid: Color;
  private readonly pad: Color;
  private readonly bodyBrush: Brush;
  private readonly snow = new Color(0xffe6f6ff);
  private readonly wood = new Color(0xffb07a45);
  private readonly woodDark = new Color(0xff7a4e26);
  private readonly steel = new Color(0xffc9d3de);
  private readonly steelDark = new Color(0xff8e9aaa);

  private readonly bodyPath = new Path();
  private readonly scarfBand = new Path();
  /** The hanging end, from its knot (0, 0) down. */
  private readonly scarfEnd = new Path();
  /** Axe head at the far end of the handle (arm space: the arm and handle point along +x), edge on the +y side,
   *  which leads when the arm swings down. */
  private readonly blade = new Path();
  private readonly fish = new Path();
  private readonly snowflakeArm = new Path();

  constructor(
    d: number,
    palette: number,
    private readonly axe: boolean,
  ) {
    super(d);
    switch (palette) {
      case 1:
        this.fur = [new Color(0xfff3fbff), new Color(0xffd6eeff), new Color(0xffa9d4f5)];
        this.muzzle = new Color(0xffffffff);
        this.innerEar = new Color(0xffb8d7ee);
        this.scarf = new Color(0xff1fb5a8);
        this.stripe = new Color(0xffe8fffb);
        this.ink = new Color(0xff23506f);
        break;
      case 2:
        this.fur = [new Color(0xfffff4dc), new Color(0xfff7dfae), new Color(0xffe6bf7a)];
        this.muzzle = new Color(0xfffff8ea);
        this.innerEar = new Color(0xffe3a98f);
        this.scarf = new Color(0xff3daa5c);
        this.stripe = new Color(0xfff2ffe8);
        this.ink = new Color(0xff6a4a22);
        break;
      case 3:
        this.fur = [new Color(0xffc99470), new Color(0xffa9744f), new Color(0xff7e5235)];
        this.muzzle = new Color(0xffe9cba7);
        this.innerEar = new Color(0xff8a5a3c);
        this.scarf = new Color(0xfff2c230);
        this.stripe = new Color(0xfffff6d6);
        this.ink = new Color(0xff3a2414);
        break;
      default:
        this.fur = [new Color(0xffffffff), new Color(0xfff2f6fb), new Color(0xffd5e1ee)];
        this.muzzle = new Color(0xfff7f1e6);
        this.innerEar = new Color(0xffdcc5cf);
        this.scarf = new Color(0xffe5484d);
        this.stripe = new Color(0xffffffff);
        this.ink = new Color(0xff34485c);
    }
    this.face = new FaceSpec({
      eyeY: -0.16,
      eyeDX: 0.36,
      eyeW: 0.085,
      eyeH: 0.11,
      mouthY: 0.36,
      mouthScale: 0.85,
      cheekY: 0.08,
      cheekDX: 0.64,
      plainEyes: true,
      animalMouth: true,
      headTop: -0.95,
      pupil: new Color(0xff1f2a36),
      ink: this.ink,
    });
    this.zColor = new Color(0xff9fd4ff);
    this.specialDur = axe ? 1.95 : 1.7;

    const r = this.r;
    this.furMid = this.fur[1];
    this.pad = this.fur[2];
    this.bodyBrush = Brush.verticalGradient({ colors: this.fur, startY: -r, endY: r });

    const b = this.bodyPath;
    b.moveTo(0, -0.92 * r);
    b.cubicTo(0.62 * r, -0.92 * r, 1.0 * r, -0.5 * r, 1.0 * r, 0.12 * r);
    b.cubicTo(1.0 * r, 0.72 * r, 0.62 * r, 0.98 * r, 0, 0.98 * r);
    b.cubicTo(-0.62 * r, 0.98 * r, -1.0 * r, 0.72 * r, -1.0 * r, 0.12 * r);
    b.cubicTo(-1.0 * r, -0.5 * r, -0.62 * r, -0.92 * r, 0, -0.92 * r);
    b.close();

    const sb = this.scarfBand;
    sb.moveTo(-0.95 * r, 0.36 * r);
    sb.quadraticTo(0, 0.6 * r, 0.95 * r, 0.36 * r);
    sb.lineTo(0.9 * r, 0.6 * r);
    sb.quadraticTo(0, 0.86 * r, -0.9 * r, 0.6 * r);
    sb.close();

    const se = this.scarfEnd;
    se.moveTo(-0.12 * r, 0);
    se.lineTo(0.12 * r, 0);
    se.lineTo(0.16 * r, 0.5 * r);
    se.lineTo(-0.1 * r, 0.52 * r);
    se.close();

    const bl = this.blade;
    bl.moveTo(0.76 * r, 0.03 * r);
    bl.lineTo(1.02 * r, 0.03 * r);
    bl.quadraticTo(1.12 * r, 0.24 * r, 1.08 * r, 0.46 * r);
    bl.quadraticTo(0.89 * r, 0.54 * r, 0.7 * r, 0.46 * r);
    bl.quadraticTo(0.66 * r, 0.24 * r, 0.76 * r, 0.03 * r);
    bl.close();

    const f = this.fish;
    f.moveTo(-0.95, 0);
    f.quadraticTo(-0.3, -0.7, 0.45, -0.1);
    f.lineTo(0.95, -0.45);
    f.lineTo(0.85, 0);
    f.lineTo(0.95, 0.45);
    f.lineTo(0.45, 0.1);
    f.quadraticTo(-0.3, 0.7, -0.95, 0);
    f.close();

    const sa = this.snowflakeArm;
    sa.moveTo(0, 0);
    sa.lineTo(0, -1);
    sa.moveTo(0, -0.55);
    sa.lineTo(-0.28, -0.8);
    sa.moveTo(0, -0.55);
    sa.lineTo(0.28, -0.8);
  }

  // ---- behaviour ----

  specialMood(s: PetSim): Mood {
    return s.trickT > this.specialDur - 0.35 ? 'HAPPY' : 'NORMAL';
  }

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 1.8);
    if (!this.axe) s.jump(260);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    const rnd = Math.random;
    if (this.axe) {
      for (const hit of HITS)
        if (crossed(prev, t, hit)) {
          s.squash.vel += 5;
          s.light();
          // where the blade lands at the bottom of the swing (arm at DOWN degrees)
          const dir = s.facing();
          const hx = s.x + dir * 1.45 * s.r;
          const hy = s.y + 0.95 * s.r + s.hop;
          for (let k = 0; k < 4; k++)
            s.fx(FX_CHIP, hx, hy, dir * (40 + rnd() * 120), -(120 + rnd() * 120), 0.9, 4, { gravity: 700, spin: 500, rot: rnd() * 180 });
          for (let k = 0; k < 3; k++)
            s.fx(FX_SNOW, hx, hy, dir * (rnd() - 0.3) * 140, -(60 + rnd() * 90), 1.1, 5, { gravity: 60, drag: 1.5, spin: 120 });
        }
    } else {
      if (crossed(prev, t, 0.75)) s.jump(260);
      if (crossed(prev, t, 0.5) || crossed(prev, t, 1.25)) {
        s.light();
        s.squash.vel += 6;
        s.fxBurst(FX_SNOW, 6, s.x, s.y + 0.9 * s.r, 150, 1.0, 5, { gravity: 80, upBias: 120 });
      }
    }
  }

  workTick(s: PetSim) {
    const rnd = Math.random;
    s.fx(FX_SNOW, s.x + (rnd() - 0.5) * s.r * 2.4, s.y - s.r * 1.6, (rnd() - 0.5) * 12, 26, 2.2, 4.5, { wobble: 18, spin: 50, slow: true });
  }

  celebrate(s: PetSim) {
    s.fxBurst(FX_SNOW, 8, s.x, s.y - s.r * 0.5, 170, 1.2, 5.5, { gravity: 60, upBias: 80 });
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_SNOW, 3, s.x, s.y + s.r * 0.3 + s.hop, 70, 0.6, 3);
  }

  angryTick(s: PetSim) {
    s.fxBurst(FX_SNOW, 4, s.x, s.y - s.r, 120, 0.8, 4, { gravity: 100, upBias: 60 });
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_CHIP) {
      ds.drawRoundRect(this.wood.copy(alpha), { topLeft: Offset(-0.9, -0.45), size: Size(1.8, 0.9), cornerRadius: CornerRadius(0.3) });
      ds.drawLine(this.woodDark.copy(alpha), Offset(-0.6, 0), Offset(0.6, 0), { strokeWidth: 0.18, cap: 'round' });
    } else if (variant === FX_SNOW) {
      for (let k = 0; k < 6; k++) {
        ds.withTransform(
          (tr) => tr.rotate(k * 60, Offset.Zero),
          () => ds.drawPath(this.snowflakeArm, this.snow.copy(alpha), { style: this.unitThin }),
        );
      }
    } else {
      ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
    }
  }

  drawTreat(ds: DrawScope) {
    ds.drawPath(this.fish, new Color(0xff8fb8de));
    ds.drawPath(this.fish, new Color(0xff3f6587), { style: this.unitOutline });
    ds.drawCircle(new Color(0xff1f2a36), { radius: 0.1, center: Offset(-0.55, -0.08) });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    drawFeet(ds, s, this, this.pad, this.ink, { dx: 0.44, y: 0.86, w: 0.44, h: 0.3 });
    // ears: back a little when angry, flicking on blinks
    const earDrop = mood === 'ANGRY' ? 0.08 * r : 0;
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      const ex = sgn * (0.6 * r + s.antenna.v * 0.004 * r);
      const ey = -0.7 * r + earDrop - (side === 1 ? s.blink * 0.03 * r : 0);
      ds.drawCircle(this.furMid, { radius: 0.25 * r, center: Offset(ex, ey) });
      ds.drawCircle(this.ink, { radius: 0.25 * r, center: Offset(ex, ey), style: this.outlineStroke });
      ds.drawCircle(this.innerEar, { radius: 0.13 * r, center: Offset(ex, ey + 0.02 * r) });
    }
    ds.withTransform(
      (tr) => tr.scale(s.facing(), 1, Offset.Zero),
      () => this.drawLeftArm(ds, s, mood),
    );
    ds.drawPath(this.bodyPath, this.bodyBrush);
    if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.2));
    ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
    ds.drawOval(Color.White.copy(0.55), { topLeft: Offset(-0.64 * r, -0.72 * r), size: Size(0.32 * r, 0.17 * r) });
    // muzzle and nose
    ds.drawOval(this.muzzle, { topLeft: Offset(-0.32 * r, 0.0 * r), size: Size(0.64 * r, 0.46 * r) });
    ds.drawOval(this.ink.copy(0.25), { topLeft: Offset(-0.32 * r, 0.0 * r), size: Size(0.64 * r, 0.46 * r), style: this.thinStroke });
    ds.drawOval(new Color(0xff1f2a36), { topLeft: Offset(-0.11 * r, 0.07 * r), size: Size(0.22 * r, 0.15 * r) });
    ds.drawCircle(Color.White.copy(0.7), { radius: 0.03 * r, center: Offset(-0.04 * r, 0.11 * r) });
    drawFace(ds, s, this, mood);
    this.drawScarf(ds, s);
    // the axe arm is on the side facing the middle of the screen
    ds.withTransform(
      (tr) => tr.scale(s.facing(), 1, Offset.Zero),
      () => this.drawRightArm(ds, s, mood, t),
    );
  }

  private drawScarf(ds: DrawScope, s: PetSim) {
    const r = this.r;
    ds.drawPath(this.scarfBand, this.scarf);
    ds.drawLine(this.stripe, Offset(-0.5 * r, 0.6 * r), Offset(-0.44 * r, 0.75 * r), { strokeWidth: 0.06 * r, cap: 'round' });
    ds.drawLine(this.stripe, Offset(-0.1 * r, 0.66 * r), Offset(-0.06 * r, 0.8 * r), { strokeWidth: 0.06 * r, cap: 'round' });
    ds.drawPath(this.scarfBand, this.ink, { style: this.thinStroke });
    const swing = clamp(s.antenna.v * 0.8 + s.legs.v * 0.4 + sin(s.animT * 2.1) * 4, -60, 60);
    ds.withTransform(
      (tr) => {
        tr.translate(0.42 * r, 0.62 * r);
        tr.rotate(swing, Offset.Zero);
      },
      () => {
        ds.drawPath(this.scarfEnd, this.scarf);
        ds.drawLine(this.stripe, Offset(-0.1 * r, 0.18 * r), Offset(0.13 * r, 0.18 * r), { strokeWidth: 0.05 * r });
        ds.drawLine(this.stripe, Offset(-0.1 * r, 0.32 * r), Offset(0.14 * r, 0.32 * r), { strokeWidth: 0.05 * r });
        ds.drawPath(this.scarfEnd, this.ink, { style: this.thinStroke });
      },
    );
  }

  private drawLeftArm(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const ang = armAngle(s, mood, 0);
    ds.withTransform(
      (tr) => {
        tr.translate(-0.86 * r, 0.2 * r);
        tr.scale(-1, 1, Offset.Zero);
        tr.rotate(ang, Offset.Zero);
      },
      () => {
        ds.drawOval(this.furMid, { topLeft: Offset(-0.06 * r, -0.15 * r), size: Size(0.44 * r, 0.3 * r) });
        ds.drawOval(this.ink, { topLeft: Offset(-0.06 * r, -0.15 * r), size: Size(0.44 * r, 0.3 * r), style: this.thinStroke });
      },
    );
  }

  /** The right arm, holding the axe: on the shoulder, chopping, raised when angry or celebrating. */
  private drawRightArm(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    let ang = armAngle(s, mood, 1);
    if (this.axe) {
      if (s.trick === 'SPECIAL') ang = chopAngle(s.trickT);
      else if (s.held) ang = -70 + sin(t * 16) * 14;
      else if (mood === 'ANGRY') ang = -100 + sin(t * 30) * 6;
      else if (mood === 'HAPPY' || mood === 'LOVE') ang = -85 + sin(t * 10) * 12;
      else if (s.wave > 0) {
        // keeps the waving arm
      } else ang = REST + sin(t * 2.1) * 3;
    }
    ds.withTransform(
      (tr) => {
        tr.translate(0.86 * r, 0.2 * r);
        tr.rotate(ang, Offset.Zero);
      },
      () => {
        if (this.axe) {
          // the handle runs on from the paw along the arm; the head is at its far end
          ds.drawLine(this.woodDark, Offset(0.2 * r, 0), Offset(1.1 * r, 0), { strokeWidth: 0.15 * r, cap: 'round' });
          ds.drawLine(this.wood, Offset(0.2 * r, 0), Offset(1.1 * r, 0), { strokeWidth: 0.09 * r, cap: 'round' });
          ds.drawRoundRect(this.steelDark, { topLeft: Offset(0.8 * r, -0.15 * r), size: Size(0.2 * r, 0.2 * r), cornerRadius: CornerRadius(0.04 * r) });
          ds.drawPath(this.blade, this.steel);
          ds.drawLine(Color.White, Offset(0.76 * r, 0.41 * r), Offset(1.03 * r, 0.42 * r), { strokeWidth: 0.045 * r, cap: 'round' });
          ds.drawPath(this.blade, this.ink, { style: this.thinStroke });
        }
        ds.drawOval(this.furMid, { topLeft: Offset(-0.06 * r, -0.15 * r), size: Size(0.44 * r, 0.3 * r) });
        ds.drawOval(this.ink, { topLeft: Offset(-0.06 * r, -0.15 * r), size: Size(0.44 * r, 0.3 * r), style: this.thinStroke });
      },
    );
  }
}

/** Raise the axe overhead, then a fast swing down to the front, three times (impacts at HITS). */
function chopAngle(t: number): number {
  if (t < 0.2) return REST + (UP - REST) * smooth(0, 0.2, t);
  const x = (t - 0.2) / 0.5;
  const cycle = Math.trunc(x);
  const ph = x - cycle;
  if (cycle >= 3) return DOWN + (REST - DOWN) * smooth(0, 0.25, t - 1.7);
  if (ph < 0.6) {
    return cycle === 0 ? UP : DOWN + (UP - DOWN) * smooth(0, 0.6, ph);
  }
  const k = (ph - 0.6) / 0.4;
  return UP + (DOWN - UP) * (k * k);
}
