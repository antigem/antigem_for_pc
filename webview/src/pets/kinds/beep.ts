// Port of the app's ui/components/pet/PetBeep.kt.
import { crossed, FaceSpec, PetArt } from '../art';
import { drawArms, drawFeet, unit } from '../artDraw';
import { Brush, Color, CornerRadius, Offset, Path, Size, Stroke, type DrawScope } from '../draw';
import type { Mood, PetSim } from '../sim';

const { sin, cos, max } = Math;
const FX_BOLT = 1;
const FX_PIXEL = 2;
const SIDES = [-1, 1];
const frac = (v: number) => v - Math.trunc(v);

/**
 * Beep: a little robot whose face is a glowing screen. Every mood has its own screen face (^ ^, X X, heart eyes, a
 * loading bar while the agent works, a red screen when annoyed); the antenna LED blinks while it thinks.
 * Signature move: "Scan" (a scan line sweeps the screen, signal rings leave the antenna, then a check mark).
 */
export class BeepArt extends PetArt {
  private readonly shell: Color[];
  private readonly ink: Color;
  private readonly screen: Color;
  private readonly glow: Color;
  private readonly led: Color;

  readonly face: FaceSpec;
  private readonly bolt = new Color(0xffffd84d);

  private readonly shellBrush: Brush;
  private readonly shellMid: Color;
  private readonly shellDark: Color;
  private readonly glowStroke: Stroke;
  private readonly glowThin: Stroke;
  private readonly ringStroke: Stroke;
  private readonly ringHalo: Stroke;

  private readonly headTL: Offset;
  private readonly headSize: Size;
  private readonly headCorner: CornerRadius;
  private readonly screenTL: Offset;
  private readonly screenSize: Size;
  private readonly screenCorner: CornerRadius;

  private readonly check = new Path();
  private readonly zig = new Path();
  private readonly boltPath = new Path();

  constructor(d: number, palette: number) {
    super(d);
    switch (palette) {
      case 1:
        this.shell = [new Color(0xffe6fff0), new Color(0xffb8efcf), new Color(0xff7fd6a6)];
        this.ink = new Color(0xff23533b);
        this.screen = new Color(0xff0f2a1c);
        this.glow = new Color(0xff9dff7a);
        this.led = new Color(0xffffb347);
        break;
      case 2:
        this.shell = [new Color(0xffffe9f1), new Color(0xffffc4d8), new Color(0xfff59ab8)];
        this.ink = new Color(0xff6a2a45);
        this.screen = new Color(0xff2a1220);
        this.glow = new Color(0xffffc2e0);
        this.led = new Color(0xff7af0ff);
        break;
      case 3:
        this.shell = [new Color(0xfffff4c8), new Color(0xffffe08a), new Color(0xffe3b23c)];
        this.ink = new Color(0xff5e4512);
        this.screen = new Color(0xff2a1f0a);
        this.glow = new Color(0xffffc94d);
        this.led = new Color(0xff7af0ff);
        break;
      default:
        this.shell = [new Color(0xfff4f7fb), new Color(0xffd9e0ea), new Color(0xffb5c0d0)];
        this.ink = new Color(0xff3a4556);
        this.screen = new Color(0xff1b2333);
        this.glow = new Color(0xff5cf2ff);
        this.led = new Color(0xffff6b6b);
    }
    this.face = new FaceSpec({ mouthY: 0.16, headTop: -1.1, ink: this.ink });
    this.sparkleColor = this.glow;

    const r = this.r;
    this.shellBrush = Brush.verticalGradient({ colors: this.shell, startY: -r, endY: r });
    this.shellMid = this.shell[1];
    this.shellDark = this.shell[2];
    this.glowStroke = new Stroke({ width: 0.09 * 24 * d, cap: 'round', join: 'round' });
    this.glowThin = new Stroke({ width: 0.06 * 24 * d, cap: 'round', join: 'round' });
    this.ringStroke = new Stroke({ width: 2.4 * d, cap: 'round' });
    this.ringHalo = new Stroke({ width: 6 * d, cap: 'round' });

    this.headTL = Offset(-0.98 * r, -0.86 * r);
    this.headSize = Size(1.96 * r, 1.66 * r);
    this.headCorner = CornerRadius(0.4 * r);
    this.screenTL = Offset(-0.72 * r, -0.6 * r);
    this.screenSize = Size(1.44 * r, 1.0 * r);
    this.screenCorner = CornerRadius(0.24 * r);

    const c = this.check;
    c.moveTo(-0.3 * r, -0.1 * r);
    c.lineTo(-0.08 * r, 0.12 * r);
    c.lineTo(0.32 * r, -0.3 * r);

    const b = this.boltPath;
    b.moveTo(0.15, -1);
    b.lineTo(-0.45, 0.1);
    b.lineTo(-0.02, 0.1);
    b.lineTo(-0.2, 1);
    b.lineTo(0.5, -0.2);
    b.lineTo(0.06, -0.2);
    b.lineTo(0.3, -1);
    b.close();
  }

  // ---- behaviour ----

  specialDur = 2.1;

  specialStart(s: PetSim) {
    s.say(s.lines.special(), 1.8);
  }

  specialTick(s: PetSim, prev: number, t: number) {
    if (crossed(prev, t, 0.3) || crossed(prev, t, 0.75) || crossed(prev, t, 1.2)) s.light();
    if (crossed(prev, t, 1.55)) {
      s.jump(220);
      s.fxBurst(FX_BOLT, 4, s.x, s.y - s.r, 170, 0.7, 5);
    }
  }

  specialMood(s: PetSim): Mood {
    return s.trickT > 1.55 ? 'HAPPY' : 'NORMAL';
  }

  workTick(s: PetSim) {
    s.fx(FX_PIXEL, s.x + (Math.random() - 0.5) * s.r * 0.6, s.y - s.r * 1.5, (Math.random() - 0.5) * 30, -38, 1.3, 3.2, { slow: true });
  }

  celebrate(s: PetSim) {
    s.fxBurst(FX_BOLT, 5, s.x, s.y - s.r * 0.4, 180, 0.8, 5.5);
    s.fxBurst(FX_PIXEL, 6, s.x, s.y - s.r * 0.4, 150, 0.8, 3);
  }

  crumbs(s: PetSim) {
    s.fxBurst(FX_PIXEL, 5, s.x, s.y + s.hop, 110, 0.5, 2.6);
  }

  angryTick(s: PetSim) {
    s.fxBurst(FX_BOLT, 3, s.x, s.y - s.r * 1.2, 120, 0.6, 4.5);
  }

  // ---- drawing ----

  drawFx(ds: DrawScope, variant: number, alpha: number) {
    if (variant === FX_BOLT) ds.drawPath(this.boltPath, this.bolt.copy(alpha));
    else if (variant === FX_PIXEL) ds.drawRect(this.glow.copy(alpha), { topLeft: Offset(-0.6, -0.6), size: Size(1.2, 1.2) });
    else ds.drawPath(this.sparkle, this.glow.copy(alpha));
  }

  drawTreat(ds: DrawScope) {
    ds.drawRoundRect(new Color(0xff5bd68a), { topLeft: Offset(-0.5, -0.8), size: Size(1, 1.6), cornerRadius: CornerRadius(0.2) });
    ds.drawRect(new Color(0xff2e7d4f), { topLeft: Offset(-0.18, -0.98), size: Size(0.36, 0.2) });
    ds.withTransform(
      (tr) => tr.scale(0.62, 0.62, Offset.Zero),
      () => ds.drawPath(this.boltPath, new Color(0xfffff3a0)),
    );
    ds.drawRoundRect(new Color(0xff1e5235), { topLeft: Offset(-0.5, -0.8), size: Size(1, 1.6), cornerRadius: CornerRadius(0.2), style: this.unitOutline });
  }

  drawCharacter(ds: DrawScope, s: PetSim, mood: Mood) {
    const r = this.r;
    const t = s.animT;
    drawFeet(ds, s, this, this.shellDark, this.ink, { dx: 0.42, y: 0.86, w: 0.4, h: 0.26 });
    drawArms(ds, s, this, mood, this.shellMid, this.ink, { ax: 0.98, ay: 0.18, len: 0.42, thick: 0.22 });
    this.drawAntenna(ds, s, mood, t);
    // side bolts
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      ds.drawCircle(this.shellDark, { radius: 0.13 * r, center: Offset(sgn * 1.0 * r, -0.08 * r) });
      ds.drawCircle(this.ink, { radius: 0.13 * r, center: Offset(sgn * 1.0 * r, -0.08 * r), style: this.thinStroke });
    }
    ds.drawRoundRect(this.shellBrush, { topLeft: this.headTL, size: this.headSize, cornerRadius: this.headCorner });
    ds.drawRoundRect(this.ink, { topLeft: this.headTL, size: this.headSize, cornerRadius: this.headCorner, style: this.outlineStroke });
    ds.drawOval(Color.White.copy(0.55), { topLeft: Offset(-0.78 * r, -0.8 * r), size: Size(0.34 * r, 0.13 * r) });
    // chest light under the screen
    ds.drawCircle(s.agentWorking && sin(t * 8) > 0 ? this.led : this.shellDark, { radius: 0.06 * r, center: Offset(0, 0.6 * r) });

    ds.drawRoundRect(this.screen, { topLeft: this.screenTL, size: this.screenSize, cornerRadius: this.screenCorner });
    if (mood === 'ANGRY')
      ds.drawRoundRect(new Color(0xffff3b3b).copy(0.3), { topLeft: this.screenTL, size: this.screenSize, cornerRadius: this.screenCorner });
    this.drawScreenFace(ds, s, mood, t);
    ds.drawRoundRect(this.ink, { topLeft: this.screenTL, size: this.screenSize, cornerRadius: this.screenCorner, style: this.thinStroke });
    // glass glare
    ds.drawLine(Color.White.copy(0.12), Offset(-0.55 * r, 0.3 * r), Offset(-0.2 * r, -0.5 * r), { strokeWidth: 0.12 * r, cap: 'round' });
  }

  private drawAntenna(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const ang = s.antenna.v;
    ds.withTransform(
      (tr) => {
        tr.translate(0, -0.86 * r);
        tr.rotate(ang * 0.8, Offset.Zero);
      },
      () => {
        ds.drawLine(this.ink, Offset.Zero, Offset(0, -0.4 * r), { strokeWidth: 0.08 * r, cap: 'round' });
        const on = mood === 'THINKING' ? sin(t * 9) > 0 : mood === 'SLEEP' ? false : true;
        if (on) ds.drawCircle(this.led.copy(0.3), { radius: 0.22 * r, center: Offset(0, -0.46 * r) });
        ds.drawCircle(on ? this.led : this.led.copy(0.35), { radius: 0.11 * r, center: Offset(0, -0.46 * r) });
        ds.drawCircle(this.ink, { radius: 0.11 * r, center: Offset(0, -0.46 * r), style: this.thinStroke });
        // Scan: signal rings leaving the antenna
        if (s.trick === 'SPECIAL' && s.trickT < 1.5) {
          for (let k = 0; k <= 2; k++) {
            const ph = frac(s.trickT * 1.6 + k / 3);
            const rr = (0.25 + ph * 0.85) * r;
            const tl = Offset(-rr, -0.46 * r - rr);
            ds.drawArc(this.glow.copy(0.25 * (1 - ph)), {
              startAngle: 210,
              sweepAngle: 120,
              useCenter: false,
              topLeft: tl,
              size: Size(2 * rr, 2 * rr),
              style: this.ringHalo,
            });
            ds.drawArc(this.glow.copy(1 - ph), { startAngle: 210, sweepAngle: 120, useCenter: false, topLeft: tl, size: Size(2 * rr, 2 * rr), style: this.ringStroke });
          }
        }
      },
    );
  }

  private drawScreenFace(ds: DrawScope, s: PetSim, mood: Mood, t: number) {
    const r = this.r;
    const g = mood === 'SLEEP' ? this.glow.copy(0.45) : this.glow;
    const ex = 0.3 * r;
    const ey = -0.16 * r;
    const lx = s.lookX * 0.09 * r;
    const ly = s.lookY * 0.06 * r;
    const scanning = s.trick === 'SPECIAL' && s.trickT < 1.55;
    if (scanning) {
      // a visor line and a sweeping scan beam
      const sy = -0.5 * r + (0.5 - 0.5 * cos(s.trickT * 4.2)) * 0.8 * r;
      ds.drawLine(g.copy(0.25), Offset(-0.66 * r, sy), Offset(0.66 * r, sy), { strokeWidth: 0.18 * r });
      ds.drawLine(g, Offset(-0.66 * r, sy), Offset(0.66 * r, sy), { strokeWidth: 0.04 * r });
      ds.drawLine(g, Offset(-0.42 * r, ey), Offset(0.42 * r, ey), { strokeWidth: 0.1 * r, cap: 'round' });
    } else if (s.trick === 'SPECIAL') {
      ds.drawPath(this.check, g, { style: this.glowStroke });
    } else if (mood === 'HAPPY') {
      for (const sgn of SIDES) {
        ds.drawLine(g, Offset(sgn * ex - 0.13 * r, ey + 0.06 * r), Offset(sgn * ex, ey - 0.08 * r), { strokeWidth: 0.09 * r, cap: 'round' });
        ds.drawLine(g, Offset(sgn * ex, ey - 0.08 * r), Offset(sgn * ex + 0.13 * r, ey + 0.06 * r), { strokeWidth: 0.09 * r, cap: 'round' });
      }
    } else if (mood === 'LOVE') {
      for (const sgn of SIDES) {
        const hs = 0.16 * r * (1 + 0.12 * sin(t * 10));
        unit(ds, sgn * ex, ey, hs, () => ds.drawPath(this.heart, this.heartColor));
      }
    } else if (mood === 'DIZZY') {
      for (const sgn of SIDES) {
        const cx = sgn * ex;
        const cy = ey;
        ds.drawLine(g, Offset(cx - 0.11 * r, cy - 0.11 * r), Offset(cx + 0.11 * r, cy + 0.11 * r), { strokeWidth: 0.08 * r, cap: 'round' });
        ds.drawLine(g, Offset(cx + 0.11 * r, cy - 0.11 * r), Offset(cx - 0.11 * r, cy + 0.11 * r), { strokeWidth: 0.08 * r, cap: 'round' });
      }
    } else if (mood === 'SLEEP') {
      for (const sgn of SIDES) {
        ds.drawLine(g, Offset(sgn * ex - 0.12 * r, ey), Offset(sgn * ex + 0.12 * r, ey), { strokeWidth: 0.08 * r, cap: 'round' });
      }
    } else if (mood === 'SURPRISED') {
      for (const sgn of SIDES) {
        ds.drawCircle(g, { radius: 0.13 * r, center: Offset(sgn * ex + lx, ey + ly), style: this.glowThin });
        ds.drawCircle(g, { radius: 0.04 * r, center: Offset(sgn * ex + lx, ey + ly) });
      }
    } else if (mood === 'ANGRY') {
      for (const sgn of SIDES) {
        ds.withTransform(
          (tr) => {
            tr.translate(sgn * ex, ey);
            tr.rotate(-sgn * 20, Offset.Zero);
          },
          () => ds.drawRoundRect(g, { topLeft: Offset(-0.15 * r, -0.05 * r), size: Size(0.3 * r, 0.12 * r), cornerRadius: CornerRadius(0.05 * r) }),
        );
      }
    } else {
      const open = max(0.12, (1 - s.blink) * (1 - s.yawn * 0.6));
      const h = 0.3 * r * open;
      for (const sgn of SIDES) {
        ds.drawRoundRect(g.copy(0.22), {
          topLeft: Offset(sgn * ex + lx - 0.13 * r, ey + ly - h / 2 - 0.04 * r),
          size: Size(0.26 * r, h + 0.08 * r),
          cornerRadius: CornerRadius(0.08 * r),
        });
        ds.drawRoundRect(g, { topLeft: Offset(sgn * ex + lx - 0.08 * r, ey + ly - h / 2), size: Size(0.16 * r, h), cornerRadius: CornerRadius(0.06 * r) });
      }
    }

    if (scanning || s.trick === 'SPECIAL') return;
    // mouth row
    const my = 0.2 * r;
    const open = max(s.yawn, s.mouthOpen);
    if (mood === 'THINKING') {
      // loading bar: a block running along a track
      ds.drawRoundRect(g.copy(0.3), { topLeft: Offset(-0.38 * r, my - 0.05 * r), size: Size(0.76 * r, 0.1 * r), cornerRadius: CornerRadius(0.05 * r) });
      const p = frac(t * 0.9);
      ds.drawRoundRect(g, { topLeft: Offset(-0.38 * r + p * 0.52 * r, my - 0.05 * r), size: Size(0.24 * r, 0.1 * r), cornerRadius: CornerRadius(0.05 * r) });
    } else if (open > 0.05) {
      ds.drawRoundRect(g, { topLeft: Offset(-0.12 * r, my - 0.04 * r), size: Size(0.24 * r, (0.06 + 0.18 * open) * r), cornerRadius: CornerRadius(0.06 * r) });
    } else if (mood === 'HAPPY' || mood === 'LOVE') {
      ds.drawArc(g, { startAngle: 0, sweepAngle: 180, useCenter: true, topLeft: Offset(-0.18 * r, my - 0.12 * r), size: Size(0.36 * r, 0.26 * r) });
    } else if (mood === 'SURPRISED') {
      ds.drawCircle(g, { radius: 0.07 * r, center: Offset(0, my + 0.02 * r), style: this.glowThin });
    } else if (mood === 'DIZZY' || mood === 'ANGRY') {
      const z = this.zig;
      z.reset();
      z.moveTo(-0.2 * r, my);
      for (let k = 1; k <= 4; k++) z.lineTo(-0.2 * r + k * 0.1 * r, my + (k % 2 === 1 ? -0.05 : 0.05) * r);
      ds.drawPath(z, g, { style: this.glowThin });
    } else if (mood === 'SLEEP') {
      ds.drawCircle(g, { radius: 0.04 * r, center: Offset(0, my) });
    } else {
      ds.drawArc(g, { startAngle: 20, sweepAngle: 140, useCenter: false, topLeft: Offset(-0.16 * r, my - 0.14 * r), size: Size(0.32 * r, 0.22 * r), style: this.glowThin });
    }
    // asleep: a "z" on the screen corner
    if (mood === 'SLEEP') unit(ds, 0.48 * r, -0.42 * r, 0.08 * r, () => ds.drawPath(this.zPath, g, { style: this.zStroke }));
  }
}
