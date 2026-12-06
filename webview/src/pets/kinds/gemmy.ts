// Port of the app's ui/components/pet/PetGemmy.kt.
import { crossed, FaceSpec, PetArt, PI_F } from '../art';
import { drawArms, drawFace, drawFeet } from '../artDraw';
import { Brush, Color, Offset, Path, Size, type DrawScope } from '../draw';
import { P_SPARKLE, type Mood, type PetSim } from '../sim';

const { sin, cos, min } = Math;
const FX_GLINT = PetArt.FX_GLINT;

/** Gemmy: the gumdrop gem buddy with a star antenna. Signature move: "Sparkle" (the star flares and showers sparkles). */
export class GemmyArt extends PetArt {
  private readonly body: Color[];
  private readonly limb: Color;
  private readonly ink: Color;
  private readonly gem: Color;

  readonly face: FaceSpec;

  /** Gumdrop body, centered on (0, 0). */
  private readonly bodyPath = new Path();
  private readonly bodyBrush: Brush;
  private readonly antennaPath = new Path();

  constructor(d: number, palette: number) {
    super(d);
    switch (palette) {
      case 1:
        this.body = [new Color(0xffd2ffee), new Color(0xff6fe3b8), new Color(0xff22a884)];
        this.limb = new Color(0xff1e9a78);
        this.ink = new Color(0xff1c4a3e);
        this.gem = new Color(0xffffd45e);
        break;
      case 2:
        this.body = [new Color(0xffffdcc8), new Color(0xffff9c7a), new Color(0xfff0607a)];
        this.limb = new Color(0xffe0566e);
        this.ink = new Color(0xff5a2236);
        this.gem = new Color(0xffffe27a);
        break;
      case 3:
        this.body = [new Color(0xff9aa6e6), new Color(0xff4b4f9e), new Color(0xff2a2b66)];
        this.limb = new Color(0xff3a3c88);
        this.ink = new Color(0xff14153a);
        this.gem = new Color(0xff7ff3ff);
        break;
      default:
        this.body = [new Color(0xffc9bcff), new Color(0xff8f7dff), new Color(0xff5b57e0)];
        this.limb = new Color(0xff5b52d6);
        this.ink = new Color(0xff2e2a6b);
        this.gem = new Color(0xffffd45e);
    }
    this.face = new FaceSpec({ ink: this.ink });
    this.starColor = this.gem;

    const r = this.r;
    const b = this.bodyPath;
    b.moveTo(0, -1.05 * r);
    b.cubicTo(0.62 * r, -1.05 * r, 1.02 * r, -0.45 * r, 1.02 * r, 0.15 * r);
    b.cubicTo(1.02 * r, 0.7 * r, 0.6 * r, 0.98 * r, 0, 0.98 * r);
    b.cubicTo(-0.6 * r, 0.98 * r, -1.02 * r, 0.7 * r, -1.02 * r, 0.15 * r);
    b.cubicTo(-1.02 * r, -0.45 * r, -0.62 * r, -1.05 * r, 0, -1.05 * r);
    b.close();
    this.bodyBrush = Brush.verticalGradient({ colors: this.body, startY: -r, endY: r });
  }

  // ---- signature move: Sparkle ----

  specialDur = 1.6;

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 1.6);
    s.jump(240);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    if (crossed(prev, t, 0.35)) {
      s.light();
      for (let i = 0; i < 8; i++) {
        const a = (i * PI_F) / 4;
        s.fx(FX_GLINT, s.x, s.y - s.r * 1.7 + s.hop, cos(a) * 170, sin(a) * 170, 0.8, 5, { drag: 2.5, spin: 240 });
      }
    }
    if (crossed(prev, t, 0.9)) s.burst(P_SPARKLE, 6);
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_GLINT, 4, s.x, s.y + s.hop, 90, 0.5, 3);
  }

  drawTreat(ds: DrawScope) {
    ds.drawPath(this.star, new Color(0xffffc85a));
    ds.drawPath(this.star, this.ink, { style: this.unitOutline });
    ds.drawCircle(new Color(0xff9a5a1e), { radius: 0.09, center: Offset(-0.15, -0.05) });
    ds.drawCircle(new Color(0xff9a5a1e), { radius: 0.08, center: Offset(0.18, 0.12) });
  }

  // ---- drawing ----

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    drawFeet(ds, s, this, this.limb, this.ink);
    drawArms(ds, s, this, mood, this.limb, this.ink, { extra: s.trick === 'SPECIAL' ? -70 * sin(s.trickP() * PI_F) : 0 });
    ds.drawPath(this.bodyPath, this.bodyBrush);
    if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.28));
    ds.drawOval(Color.White.copy(0.16), { topLeft: Offset(-0.55 * r, 0.18 * r), size: Size(1.1 * r, 0.66 * r) });
    ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
    ds.drawOval(Color.White.copy(0.6), { topLeft: Offset(-0.68 * r, -0.82 * r), size: Size(0.36 * r, 0.2 * r) });
    this.drawAntenna(ds, s, mood);
    drawFace(ds, s, this, mood);
  }

  private drawAntenna(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    const baseY = -1.02 * r;
    const len = 0.62 * r;
    const ang = s.antenna.v * (PI_F / 180);
    const tipX = sin(ang) * len;
    const tipY = baseY - cos(ang) * len;
    const ap = this.antennaPath;
    ap.reset();
    ap.moveTo(0, baseY);
    ap.quadraticTo(sin(ang * 0.4) * len * 0.5, baseY - len * 0.55, tipX, tipY);
    ds.drawPath(ap, this.ink, { style: this.featureStroke });

    const flare = s.trick === 'SPECIAL' ? sin(s.trickP() * PI_F) : 0;
    const pulse = (mood === 'THINKING' ? 0.55 + 0.45 * sin(t * 7) : mood === 'SLEEP' ? 0.15 : 0.35 + 0.1 * sin(t * 2)) + flare * 0.6;
    ds.drawCircle(this.gem.copy(min(0.35 * pulse, 0.7)), {
      radius: 0.42 * r * (0.8 + pulse * 0.4 + flare * 0.5),
      center: Offset(tipX, tipY),
    });
    ds.withTransform(
      (tr) => {
        tr.translate(tipX, tipY);
        tr.rotate(t * 40 + flare * 360, Offset.Zero);
        tr.scale(0.24 * r * (1 + flare * 0.7), 0.24 * r * (1 + flare * 0.7), Offset.Zero);
      },
      () => {
        ds.drawPath(this.star, this.gem);
        ds.drawPath(this.star, this.ink, { style: this.unitOutline });
      },
    );

    if (mood === 'THINKING') {
      for (let i = 0; i <= 2; i++) {
        const o = t * 3 + i * 2.094;
        ds.drawCircle(Color.White, { radius: 0.07 * r, center: Offset(tipX + cos(o) * 0.5 * r, tipY + sin(o) * 0.22 * r) });
      }
    }
  }
}
