// Port of the app's ui/components/pet/PetMist.kt.
import { crossed, FaceSpec, PetArt, PI_F, smooth } from '../art';
import { drawArms, drawFace } from '../artDraw';
import { Brush, clamp, Color, Offset, Path, Rect, Size, type DrawScope } from '../draw';
import type { Mood, PetSim } from '../sim';

const { sin, cos } = Math;
const FX_WISP = 1;
const SIDES = [-1, 1];

/**
 * Mist: a small friendly ghost. It floats higher and bobs more than the others (and casts only a faint shadow), its
 * hem ripples, and it glows while the agent works. Signature move: "Vanish" (fades almost away, then pops back with
 * a "Boo!").
 */
export class MistArt extends PetArt {
  private readonly sheet: Color[];
  private readonly ink: Color;
  private readonly glow: Color;

  readonly face: FaceSpec;
  bobScale = 2.2;
  shadowAlpha = 0.45;

  private readonly bodyBrush: Brush;
  private readonly sheetMid: Color;
  private readonly bodyPath = new Path();
  private readonly wrapper = new Path();
  private readonly glowBrush: Brush;
  private readonly layerRect: Rect;

  constructor(d: number, palette: number) {
    super(d);
    switch (palette) {
      case 1:
        this.sheet = [new Color(0xfff2fff9), new Color(0xffcff7e6), new Color(0xffa2e9ce)];
        this.ink = new Color(0xff2f6b57);
        this.glow = new Color(0xffb8ffe6);
        break;
      case 2:
        this.sheet = [new Color(0xfff8f2ff), new Color(0xffe2d4ff), new Color(0xffc3abff)];
        this.ink = new Color(0xff4e3a7a);
        this.glow = new Color(0xffe0d0ff);
        break;
      case 3:
        this.sheet = [new Color(0xfffff4e6), new Color(0xffffddb5), new Color(0xffffb067)];
        this.ink = new Color(0xff7a4318);
        this.glow = new Color(0xffffd08a);
        break;
      default:
        this.sheet = [new Color(0xffffffff), new Color(0xfff4f6ff), new Color(0xffdde3fa)];
        this.ink = new Color(0xff5b5f8a);
        this.glow = new Color(0xffc8d2ff);
    }
    this.face = new FaceSpec({
      eyeY: -0.14,
      eyeDX: 0.34,
      eyeW: 0.12,
      eyeH: 0.17,
      mouthY: 0.24,
      mouthScale: 0.85,
      cheekY: 0.06,
      cheekDX: 0.58,
      plainEyes: true,
      headTop: -1.0,
      pupil: new Color(0xff26233d),
      ink: this.ink,
    });
    this.sparkleColor = this.glow;

    const r = this.r;
    this.bodyBrush = Brush.verticalGradient({ colors: this.sheet.map((it) => it.copy(0.95)), startY: -r, endY: r });
    this.sheetMid = this.sheet[1];
    this.glowBrush = Brush.radialGradient({ colors: [this.glow.copy(0.55), this.glow.copy(0.18), Color.Transparent], center: Offset.Zero, radius: 1.5 * r });
    this.layerRect = Rect(-2.2 * r, -2.4 * r, 2.2 * r, 2.2 * r);
  }

  // ---- behaviour ----

  specialDur = 2.2;

  /** How visible it is during Vanish: 1 → almost gone → back. */
  private visibility(s: PetSim): number {
    if (s.trick !== 'SPECIAL') return 1;
    const t = s.trickT;
    if (t < 0.6) return 1 - 0.92 * smooth(0, 0.6, t);
    if (t < 1.35) return 0.08 + 0.04 * sin(t * 12);
    return 0.08 + 0.92 * smooth(1.35, 1.5, t);
  }

  specialMood(s: PetSim): Mood {
    return s.trickT < 1.35 ? 'HAPPY' : 'SURPRISED';
  }

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 1.3);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    if (crossed(prev, t, 0.3) || crossed(prev, t, 0.7) || crossed(prev, t, 1.1)) {
      s.fxBurst(FX_WISP, 2, s.x, s.y, 60, 0.9, 5, { upBias: 30 });
    }
    s.mouthOpen = t >= 1.35 && t <= 1.95 ? 1 - smooth(1.75, 1.95, t) : 0;
    if (crossed(prev, t, 1.35)) {
      s.say(s.lines.special2(), 1.4);
      s.jump(280);
      s.squash.vel -= 7;
      s.light();
      s.fxBurst(FX_WISP, 6, s.x, s.y, 170, 0.8, 5);
    }
  }

  workTick(s: PetSim) {
    const a = Math.random() * 2 * PI_F;
    s.fx(FX_WISP, s.x + cos(a) * s.r * 1.1, s.y + sin(a) * s.r * 0.6, 0, -28, 1.5, 4.5, { wobble: 20, slow: true });
  }

  celebrate(s: PetSim) {
    s.fxBurst(FX_WISP, 8, s.x, s.y - s.r * 0.3, 160, 1.0, 5, { upBias: 40 });
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_WISP, 3, s.x, s.y + s.r * 0.3 + s.hop, 60, 0.6, 3.5);
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_WISP) {
      ds.drawCircle(this.glow.copy(alpha * 0.45), { radius: 1, center: Offset.Zero });
      ds.drawCircle(Color.White.copy(alpha * 0.85), { radius: 0.45, center: Offset.Zero });
    } else {
      ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
    }
  }

  drawTreat(ds: DrawScope) {
    // a wrapped candy
    const c = new Color(0xffff8fb8);
    ds.drawCircle(c, { radius: 0.55, center: Offset.Zero });
    ds.drawLine(Color.White.copy(0.8), Offset(-0.3, -0.3), Offset(0.3, 0.3), { strokeWidth: 0.14, cap: 'round' });
    for (const sgn of SIDES) {
      const w = this.wrapper;
      w.reset();
      w.moveTo(sgn * 0.5, 0);
      w.lineTo(sgn * 1, -0.4);
      w.lineTo(sgn * 1, 0.4);
      w.close();
      ds.drawPath(w, new Color(0xffffd3e4));
      ds.drawPath(w, this.ink, { style: this.unitOutline });
    }
    ds.drawCircle(this.ink, { radius: 0.55, center: Offset.Zero, style: this.unitOutline });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const vis = this.visibility(s);
    if (vis < 0.99) {
      // Canvas.saveLayer(layerRect, paint with alpha = vis): the ghost fades as one piece
      ds.withLayer(vis, this.layerRect, () => this.drawGhost(ds, s, mood));
    } else {
      this.drawGhost(ds, s, mood);
    }
  }

  private drawGhost(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    // glow while thinking or showing off
    if (mood === 'THINKING' || s.trick === 'SPECIAL') {
      const pulse = 0.6 + 0.4 * sin(t * 4);
      ds.drawCircle(this.glowBrush, { radius: 1.5 * r, center: Offset.Zero, alpha: pulse });
    }
    drawArms(ds, s, this, mood, this.sheetMid, this.ink, { ax: 0.86, ay: 0.18, len: 0.32, thick: 0.22 });
    this.buildBody(s, t);
    ds.drawPath(this.bodyPath, this.bodyBrush);
    if (mood === 'ANGRY') ds.drawPath(this.bodyPath, new Color(0xffff3b3b).copy(0.2));
    ds.drawPath(this.bodyPath, this.ink, { style: this.outlineStroke });
    ds.drawOval(Color.White.copy(0.7), { topLeft: Offset(-0.6 * r, -0.78 * r), size: Size(0.3 * r, 0.16 * r) });
    drawFace(ds, s, this, mood);
  }

  /** Dome on top, a rippling four-scallop hem at the bottom that trails behind when it moves. */
  private buildBody(s: PetSim, t: number) {
    const r = this.r;
    const trail = clamp(s.antenna.v * 0.012, -0.35, 0.35) * r;
    const hemY = 0.78 * r;
    const b = this.bodyPath;
    b.reset();
    b.moveTo(-0.92 * r, 0.3 * r);
    b.cubicTo(-0.92 * r, -0.6 * r, -0.5 * r, -0.98 * r, 0, -0.98 * r);
    b.cubicTo(0.5 * r, -0.98 * r, 0.92 * r, -0.6 * r, 0.92 * r, 0.3 * r);
    b.lineTo(0.94 * r + trail, hemY + sin(t * 5) * 0.05 * r);
    for (let k = 1; k <= 4; k++) {
      const x0 = 0.94 * r - (k - 1) * 0.47 * r + trail;
      const x1 = 0.94 * r - k * 0.47 * r + trail;
      const wob = sin(t * 5 + k * 1.3) * 0.05 * r;
      b.quadraticTo((x0 + x1) / 2, hemY + 0.26 * r + wob, x1, hemY + wob * 0.5);
    }
    b.close();
  }
}
