// The drawing every pet shares: port of the free functions of the app's ui/components/pet/PetArt.kt (armAngle,
// drawArms, drawFeet, unit, drawPet, drawWaitingBadge, drawParticles, drawFace). Each pet file (kinds/*.ts) only draws
// its body and its own effects; the face (eyes, mouth, blush for every mood), the particle look and the frame are here.
import { PI_F, type PetArt } from './art';
import { clamp, Color, Offset, Size, type DrawScope } from './draw';
import { MAX_PARTICLES, P_FX, P_HEART, P_Z, type Mood, type PetSim } from './sim';

const { sin, cos, max, min } = Math;

/** Arm angle for [side] (0 left, 1 right): > 0 down, < 0 up; waves, dances, flails while held. */
export function armAngle(s: PetSim, mood: Mood, side: number): number {
  const t = s.animT;
  let ang = 28 + sin(t * 2.1 + side) * 4;
  if (s.held) ang = -55 + sin(t * 16 + side * PI_F) * 14;
  else if (s.trick === 'DANCE') ang = -60 + sin(t * 9 + side * PI_F) * 45;
  else if (mood === 'ANGRY') ang = 60;
  else if (mood === 'HAPPY' || mood === 'LOVE') ang = -20 + sin(t * 10 + side * PI_F) * 10;
  if (side === 1 && s.wave > 0) ang += (-125 + sin(t * 15) * 22 - ang) * s.wave;
  return ang;
}

/** Two oval arms anchored at (±[ax], [ay]) (in r), [len] × [thick] (in r). */
export function drawArms(
  ds: DrawScope,
  s: PetSim,
  a: PetArt,
  mood: Mood,
  fill: Color,
  outline: Color,
  o: { ax?: number; ay?: number; len?: number; thick?: number; extra?: number } = {},
) {
  const ax = o.ax ?? 0.88;
  const ay = o.ay ?? 0.12;
  const len = o.len ?? 0.46;
  const thick = o.thick ?? 0.26;
  const extra = o.extra ?? 0;
  const r = a.r;
  for (let side = 0; side <= 1; side++) {
    const sgn = side === 0 ? -1 : 1;
    const ang = armAngle(s, mood, side) + extra;
    ds.withTransform(
      (t) => {
        t.translate(sgn * ax * r, ay * r);
        t.scale(sgn, 1, Offset.Zero);
        t.rotate(ang, Offset.Zero);
      },
      () => {
        ds.drawOval(fill, { topLeft: Offset(-0.06 * r, (-thick / 2) * r), size: Size(len * r, thick * r) });
        ds.drawOval(outline, { topLeft: Offset(-0.06 * r, (-thick / 2) * r), size: Size(len * r, thick * r), style: a.thinStroke });
      },
    );
  }
}

/** Two feet at (±[dx], [y]) (in r): paddle while wandering, dangle and swing while held. */
export function drawFeet(ds: DrawScope, s: PetSim, a: PetArt, fill: Color, outline: Color, o: { dx?: number; y?: number; w?: number; h?: number } = {}) {
  const dx = o.dx ?? 0.42;
  const y = o.y ?? 0.84;
  const w = o.w ?? 0.42;
  const h = o.h ?? 0.3;
  const r = a.r;
  const t = s.animT;
  for (let side = 0; side <= 1; side++) {
    const sgn = side === 0 ? -1 : 1;
    const lift = s.trick === 'WANDER' ? max(0, sin(t * 11 + side * PI_F)) * 0.14 * r : 0;
    const dangle = s.held ? 0.12 * r : 0;
    const swing = s.legs.v + (s.held ? sin(t * 9 + side * PI_F) * 6 : 0);
    ds.withTransform(
      (tr) => {
        tr.translate(sgn * dx * r, y * r + dangle - lift);
        tr.rotate(swing, Offset(0, -0.35 * r));
      },
      () => {
        ds.drawOval(fill, { topLeft: Offset((-w / 2) * r, -0.12 * r), size: Size(w * r, h * r) });
        ds.drawOval(outline, { topLeft: Offset((-w / 2) * r, -0.12 * r), size: Size(w * r, h * r), style: a.thinStroke });
      },
    );
  }
}

/**
 * A unit-space shape at ([x], [y]) (px, body space), [size] px, rotated [rot] degrees (Kotlin's `unit(x, y, size,
 * rot = 0f) { … }`: the rotation may be left out).
 */
export function unit(ds: DrawScope, x: number, y: number, size: number, rot: number, block: () => void): void;
export function unit(ds: DrawScope, x: number, y: number, size: number, block: () => void): void;
export function unit(ds: DrawScope, x: number, y: number, size: number, rotOrBlock: number | (() => void), block?: () => void) {
  const rot = typeof rotOrBlock === 'number' ? rotOrBlock : 0;
  const draw = typeof rotOrBlock === 'number' ? block! : rotOrBlock;
  ds.withTransform(
    (t) => {
      t.translate(x, y);
      if (rot !== 0) t.rotate(rot, Offset.Zero);
      t.scale(size, size, Offset.Zero);
    },
    draw,
  );
}

/**
 * The whole frame: ground shadow, the pet with its bob / squash / tilt, the falling treat, then the particles
 * ([particles] false: not them; they may go on a canvas of their own).
 */
export function drawPet(ds: DrawScope, s: PetSim, a: PetArt, particles = true) {
  const d = a.d;
  const r = a.r;
  const t = s.animT;
  const mood = s.mood();
  const sleeping = mood === 'SLEEP';
  const bobSpeed = mood === 'SLEEP' ? 1.3 : mood === 'THINKING' ? 3.2 : 2.1;
  const bob = s.held || a.bobScale === 0 ? 0 : sin(t * bobSpeed) * (sleeping ? 1.5 : 3) * d * a.bobScale;
  const breathe = a.breatheScale === 0 ? 0 : sin(t * bobSpeed + 1.1) * (sleeping ? 0.035 : 0.018) * a.breatheScale;
  const size = ds.size;
  const cx = size.width / 2;
  const cy = size.height / 2 + bob + s.hop;

  // Soft shadow on the "ground" line: shrinks while it hops, faint while held.
  if (a.shadowAlpha > 0) {
    const lift = clamp(-(bob + s.hop) / (40 * d), 0, 1);
    const shadowW = r * 1.5 * (1 - 0.35 * lift);
    ds.drawOval(Color.Black.copy(0.16 * a.shadowAlpha * (1 - 0.5 * lift) * (s.held ? 0.4 : 1)), {
      topLeft: Offset(cx - shadowW / 2, size.height / 2 + r * 1.18),
      size: Size(shadowW, r * 0.32),
    });
  }

  const sq = clamp(s.squash.v * a.squashScale, -0.35, 0.35);
  const sx = (1 + sq) * (1 - breathe * 0.5);
  const sy = (1 - sq) * (1 + breathe);
  const rot = s.tilt.v * a.tiltScale + s.spin * a.spinScale;
  ds.withTransform(
    (tr) => {
      tr.translate(cx, cy);
      if (rot !== 0) tr.rotate(rot, Offset.Zero);
      if (sx !== 1 || sy !== 1) tr.scale(sx, sy, Offset.Zero);
    },
    () => {
      a.drawCharacter(ds, s, mood);
      const ty = s.treatY(a.face.mouthY * r);
      if (ty !== null) unit(ds, 0, ty, 0.32 * r, sin(s.trickT * 9) * 12, () => a.drawTreat(ds));
    },
  );

  // chats waiting for the user: a count at the top right, upright whatever the pet does
  if (s.waitingBadge > 0) drawWaitingBadge(ds, s.waitingBadge, cx + r * a.badgeX, cy + r * a.badgeY, r * 0.36);

  // The canvas center is where the body is (overlay: the box around x/y; preview: a zoomed canvas).
  if (particles) drawParticles(ds, s, a, s.x - size.width / 2, s.y - size.height / 2);
}

const BadgeAmber = new Color(0xfff5a524);
const BadgeRing = new Color(0xff1b1840);
const badgeLabels = Array.from({ length: 10 }, (_, i) => (i === 0 ? '' : String(i)));

/** The number of chats waiting for the user, in an amber dot ("9+" from ten on). */
export function drawWaitingBadge(ds: DrawScope, n: number, x: number, y: number, rad: number) {
  const c = Offset(x, y);
  ds.drawCircle(BadgeRing, { radius: rad * 1.2, center: c });
  ds.drawCircle(BadgeAmber, { radius: rad, center: c });
  const label = n > 9 ? '9+' : badgeLabels[n];
  const textSize = rad * (n > 9 ? 1.05 : 1.35);
  ds.drawText(label, x, y + textSize * 0.36, { size: textSize, color: BadgeRing, bold: true });
}

/** [ox]/[oy]: where this canvas' origin sits in overlay coordinates (particles live in overlay coordinates). */
export function drawParticles(ds: DrawScope, s: PetSim, a: PetArt, ox: number, oy: number) {
  for (let i = 0; i < MAX_PARTICLES; i++) {
    const life = s.pLife[i];
    if (life <= 0) continue;
    const k = life / s.pMax[i]; // 1 -> 0
    const alpha = min(1, k * 2.5);
    const type = s.pType[i];
    const grow =
      type === P_HEART ? 0.6 + 0.4 * min(1, (1 - k) * 4) : type === P_Z ? 0.6 + 0.6 * (1 - k) : type === P_FX ? 0.55 + 0.45 * min(1, (1 - k) * 5) : k;
    const sz = s.pSize[i] * grow;
    ds.withTransform(
      (t) => {
        t.translate(s.pX[i] - ox, s.pY[i] - oy);
        t.rotate(s.pRot[i], Offset.Zero);
        t.scale(sz, sz, Offset.Zero);
      },
      () => {
        if (type === P_HEART) ds.drawPath(a.heart, a.heartColor.copy(alpha));
        else if (type === P_Z) ds.drawPath(a.zPath, a.zColor.copy(alpha), { style: a.zStroke });
        else if (type === P_FX) a.drawFx(ds, s.pVar[i], alpha);
        else ds.drawPath(a.sparkle, a.sparkleColor.copy(alpha));
      },
    );
  }
}

/** Eyes, cheeks and mouth for every mood, placed by [a]'s FaceSpec. */
export function drawFace(ds: DrawScope, s: PetSim, a: PetArt, mood: Mood) {
  const f = a.face;
  const d = a.d;
  const r = a.r;
  const t = s.animT;
  const eyeY = f.eyeY * r;
  const eyeDX = f.eyeDX * r;

  const blush = mood === 'HAPPY' || mood === 'LOVE' ? 0.75 : mood === 'ANGRY' ? 0 : 0.45;
  if (blush > 0) {
    for (let side = 0; side <= 1; side++) {
      const sgn = side === 0 ? -1 : 1;
      ds.drawOval(f.cheek.copy(blush), { topLeft: Offset(sgn * f.cheekDX * r - 0.15 * r, f.cheekY * r), size: Size(0.3 * r, 0.18 * r) });
    }
  }

  const arcW = max(f.eyeW * 1.48, 0.24) * r;
  for (let side = 0; side <= 1; side++) {
    const sgn = side === 0 ? -1 : 1;
    const ex = sgn * eyeDX;
    if (mood === 'HAPPY') {
      ds.drawArc(f.pupil, {
        startAngle: 180,
        sweepAngle: 180,
        useCenter: false,
        topLeft: Offset(ex - arcW / 2, eyeY - 0.08 * r),
        size: Size(arcW, arcW * 0.88),
        style: a.featureStroke,
      });
    } else if (mood === 'LOVE') {
      const hs = max(f.eyeW, 0.16) * 0.87 * r * (1 + 0.12 * sin(t * 10));
      unit(ds, ex, eyeY, hs, () => {
        ds.drawPath(a.heart, a.heartColor);
        ds.drawPath(a.heart, f.ink, { style: a.unitOutline });
      });
    } else if (mood === 'SLEEP') {
      ds.drawArc(f.pupil, {
        startAngle: 0,
        sweepAngle: 180,
        useCenter: false,
        topLeft: Offset(ex - arcW * 0.47, eyeY - 0.12 * r),
        size: Size(arcW * 0.94, arcW * 0.65),
        style: a.featureStroke,
      });
    } else if (mood === 'DIZZY') {
      const rot = t * 600;
      const er = max(f.eyeW, 0.17) * r;
      if (!f.plainEyes) ds.drawCircle(Color.White, { radius: er * 1.04, center: Offset(ex, eyeY) });
      ds.drawArc(f.pupil, {
        startAngle: rot,
        sweepAngle: 280,
        useCenter: false,
        topLeft: Offset(ex - er * 0.83, eyeY - er * 0.83),
        size: Size(er * 1.66, er * 1.66),
        style: a.thinStroke,
      });
      ds.drawArc(f.pupil, {
        startAngle: rot + 180,
        sweepAngle: 260,
        useCenter: false,
        topLeft: Offset(ex - er * 0.4, eyeY - er * 0.4),
        size: Size(er * 0.8, er * 0.8),
        style: a.thinStroke,
      });
    } else {
      const big = mood === 'SURPRISED';
      const open = (1 - s.blink) * (1 - s.yawn * 0.6);
      const ew = f.eyeW * r * (big ? 1.17 : 1);
      const eh0 = f.eyeH * r * (big ? 1.12 : 1);
      if (open < 0.18) {
        ds.drawLine(f.pupil, Offset(ex - ew * 0.8, eyeY), Offset(ex + ew * 0.8, eyeY), { strokeWidth: 2.2 * d, cap: 'round' });
      } else if (f.plainEyes) {
        // dark eyes with a shine; they shift a little toward where the pet looks
        const eh = eh0 * open;
        const px = ex + s.lookX * ew * 0.35;
        const py = eyeY + s.lookY * eh * 0.25;
        ds.drawOval(f.pupil, { topLeft: Offset(px - ew, py - eh), size: Size(2 * ew, 2 * eh) });
        ds.drawCircle(Color.White, { radius: ew * 0.36, center: Offset(px - ew * 0.32, py - eh * 0.42) });
        if (big) ds.drawCircle(Color.White, { radius: ew * 0.16, center: Offset(px + ew * 0.35, py + eh * 0.3) });
      } else {
        const eh = eh0 * open;
        ds.drawOval(Color.White, { topLeft: Offset(ex - ew, eyeY - eh), size: Size(2 * ew, 2 * eh) });
        const pr = min(big ? 0.43 * ew : mood === 'ANGRY' ? 0.52 * ew : 0.65 * ew, eh * 0.9);
        const px = ex + s.lookX * (ew - pr) * 0.7;
        const py = eyeY + s.lookY * (eh - pr) * 0.6;
        ds.drawCircle(f.pupil, { radius: pr, center: Offset(px, py) });
        ds.drawCircle(Color.White, { radius: pr * 0.38, center: Offset(px - pr * 0.35, py - pr * 0.4) });
        ds.drawOval(f.ink, { topLeft: Offset(ex - ew, eyeY - eh), size: Size(2 * ew, 2 * eh), style: a.thinStroke });
      }
      const browH = max(eh0, 0.15 * r);
      if (mood === 'ANGRY') {
        ds.drawLine(f.ink, Offset(ex + sgn * 0.22 * r, eyeY - browH - 0.13 * r), Offset(ex - sgn * 0.18 * r, eyeY - browH + 0.01 * r), {
          strokeWidth: 2.4 * d,
          cap: 'round',
        });
      } else if (mood === 'THINKING' && side === 1) {
        ds.drawLine(f.ink, Offset(ex - 0.16 * r, eyeY - browH - 0.17 * r), Offset(ex + 0.18 * r, eyeY - browH - 0.13 * r), {
          strokeWidth: 2.2 * d,
          cap: 'round',
        });
      }
    }
  }

  // Mouth
  const my = f.mouthY * r;
  const ms = f.mouthScale;
  const open = max(s.yawn, s.mouthOpen);
  if (open > 0.05) {
    const h = (0.1 * r + 0.26 * r * open) * ms;
    const w = (0.2 + 0.08 * open) * r * ms;
    ds.drawOval(f.pupil, { topLeft: Offset(-w / 2, my - h * 0.4), size: Size(w, h) });
    if (open > 0.4) ds.drawOval(f.tongue, { topLeft: Offset(-w * 0.32, my + h * 0.25), size: Size(w * 0.64, h * 0.3) });
  } else if (mood === 'HAPPY' || mood === 'LOVE') {
    ds.drawArc(f.pupil, {
      startAngle: 0,
      sweepAngle: 180,
      useCenter: true,
      topLeft: Offset(-0.22 * r * ms, my - 0.2 * r * ms),
      size: Size(0.44 * r * ms, 0.4 * r * ms),
    });
    ds.drawOval(f.tongue, { topLeft: Offset(-0.1 * r * ms, my + 0.07 * r * ms), size: Size(0.2 * r * ms, 0.1 * r * ms) });
  } else if (mood === 'SURPRISED') {
    ds.drawOval(f.pupil, { topLeft: Offset(-0.08 * r * ms, my - 0.06 * r), size: Size(0.16 * r * ms, 0.2 * r * ms) });
  } else if (mood === 'SLEEP') {
    const h = (0.07 * r + 0.05 * r * (0.5 + 0.5 * sin(t * 1.3))) * ms;
    ds.drawOval(f.pupil, { topLeft: Offset(-0.06 * r * ms, my), size: Size(0.12 * r * ms, h) });
  } else if (mood === 'DIZZY') {
    ds.drawArc(f.pupil, {
      startAngle: 180,
      sweepAngle: 180,
      useCenter: false,
      topLeft: Offset(-0.2 * r * ms, my - 0.06 * r),
      size: Size(0.2 * r * ms, 0.12 * r * ms),
      style: a.featureStroke,
    });
    ds.drawArc(f.pupil, {
      startAngle: 0,
      sweepAngle: 180,
      useCenter: false,
      topLeft: Offset(0, my - 0.06 * r),
      size: Size(0.2 * r * ms, 0.12 * r * ms),
      style: a.featureStroke,
    });
  } else if (mood === 'ANGRY') {
    ds.drawArc(f.pupil, {
      startAngle: 200,
      sweepAngle: 140,
      useCenter: false,
      topLeft: Offset(-0.18 * r * ms, my),
      size: Size(0.36 * r * ms, 0.24 * r * ms),
      style: a.featureStroke,
    });
  } else if (mood === 'THINKING') {
    ds.drawLine(f.pupil, Offset(-0.06 * r * ms, my + 0.04 * r), Offset(0.14 * r * ms, my), { strokeWidth: 2.2 * d, cap: 'round' });
  } else if (f.animalMouth) {
    // "ω"
    const w = 0.15 * r * ms;
    ds.drawArc(f.pupil, { startAngle: 0, sweepAngle: 180, useCenter: false, topLeft: Offset(-w, my - w * 0.5), size: Size(w, w * 0.9), style: a.mouthStroke });
    ds.drawArc(f.pupil, { startAngle: 0, sweepAngle: 180, useCenter: false, topLeft: Offset(0, my - w * 0.5), size: Size(w, w * 0.9), style: a.mouthStroke });
  } else {
    ds.drawArc(f.pupil, {
      startAngle: 20,
      sweepAngle: 140,
      useCenter: false,
      topLeft: Offset(-0.2 * r * ms, my - 0.14 * r * ms),
      size: Size(0.4 * r * ms, 0.28 * r * ms),
      style: a.featureStroke,
    });
  }

  // Dizzy: little stars circling the head.
  if (mood === 'DIZZY') {
    for (let i = 0; i <= 2; i++) {
      const o = t * 4 + i * 2.094;
      unit(ds, cos(o) * 0.95 * r, (f.headTop + 0.05) * r + sin(o) * 0.22 * r, 0.13 * r, () => {
        ds.drawPath(a.star, a.starColor);
        ds.drawPath(a.star, f.ink, { style: a.unitOutline });
      });
    }
  }

  // Asleep: a small static "z" by the head, so the still (resting) pose still reads as sleeping between snores.
  if (mood === 'SLEEP') {
    unit(ds, 0.95 * r, (f.headTop - 0.2) * r, 0.16 * r, -12, () => {
      ds.drawPath(a.zPath, a.zColor, { style: a.zStroke });
    });
  }
}
