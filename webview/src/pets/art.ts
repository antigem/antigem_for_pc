// How a pet looks and what its signature move does: port of the app's ui/components/pet/PetArt.kt (the PetArt base
// class and FaceSpec; the shared drawing — drawPet, drawFace, drawParticles, drawArms, drawFeet — is in artDraw.ts).
// Every shape is built once per pet, look and size. All pets share the face, the particle look and the frame, so each
// pet file (kinds/*.ts) only draws its body and its own effects.
import { Color, Path, Stroke, type DrawScope } from './draw';
import type { Mood, PetSim, Trick } from './sim';

export const PI_F = Math.PI;

/** Where the face sits and how it looks, in body radii (r = 1) around the body center. */
export class FaceSpec {
  eyeY = -0.12;
  eyeDX = 0.36;
  eyeW = 0.23; // half width
  eyeH = 0.27; // half height
  mouthY = 0.3;
  mouthScale = 1;
  cheekY = 0.11;
  cheekDX = 0.6;
  plainEyes = false; // dark eyes without whites (bear, ghost, axolotl...)
  animalMouth = false; // a little "ω" when calm (fox, bear, cat)
  headTop = -1.0; // for the dizzy stars and the sleeping "z"
  pupil = new Color(0xff1b1840);
  cheek = new Color(0xffff8fb8);
  tongue = new Color(0xffff7a9a);
  ink = new Color(0xff2e2a6b);

  /** Kotlin's FaceSpec(eyeY = …, plainEyes = …): only the given fields change. */
  constructor(o: Partial<Omit<FaceSpec, never>> = {}) {
    Object.assign(this, o);
  }
}

/** The pet's look: a subclass per pet (kinds/*.ts). [d] = px per dp times the user's size. */
export abstract class PetArt {
  readonly d: number;
  readonly r: number;

  abstract readonly face: FaceSpec;
  heartColor = new Color(0xffff5c8a);
  sparkleColor = new Color(0xffffe27a);
  zColor = new Color(0xffa9b4ff);
  starColor = new Color(0xffffd45e);
  /** Floating pets (ghost) bob more and cast a fainter shadow. */
  bobScale = 1;
  shadowAlpha = 1;
  /** How much of the shared body motion a pet takes (picture pets: from their pack; 1 = as the code-drawn pets). */
  breatheScale = 1;
  squashScale = 1;
  tiltScale = 1;
  spinScale = 1;
  /** The waiting badge's place, in body radii around the body center. */
  badgeX = 0.8;
  badgeY = -0.95;

  // ---- picture pets (packs); the code-drawn pets keep these defaults ----

  /** false: no bob, breathing or blinking of its own, so the loop may park between picture changes. */
  proceduralIdle = true;
  /** The pet draws its own sleeping look (no floating "z" from the simulation). */
  ownSleepFx = false;
  attach(_s: PetSim) {}
  detach(_s: PetSim) {}
  /** After every simulation step. */
  afterStep(_s: PetSim) {}
  /** ms until the picture changes by itself (Infinity: it doesn't). */
  msUntilChange(_s: PetSim): number {
    return Number.POSITIVE_INFINITY;
  }
  /** Needs every screen frame right now (a crossfade). */
  needsFrames(): boolean {
    return false;
  }
  /** A trick that moves nothing for this pet (its picture shows it): the loop may rest through it. */
  quietTrick(_t: Trick): boolean {
    return false;
  }
  /** A gesture or event (CUE_TAP…): the code-drawn pets show these through moods, picture pets play a reaction. */
  onCue(_s: PetSim, _cue: number) {}
  /** pet_play / Try it: a state, reaction or animation by name; true when this pet has it. */
  onRemote(_s: PetSim, _what: string, _ms: number): boolean {
    return false;
  }

  readonly outlineStroke: Stroke;
  readonly thinStroke: Stroke;
  readonly featureStroke: Stroke;
  readonly mouthStroke: Stroke;

  // Unit-size shapes (about -1..1), drawn with a scale transform; their strokes are in unit space.
  readonly unitOutline = new Stroke({ width: 0.16, join: 'round' });
  readonly unitThin = new Stroke({ width: 0.12, cap: 'round', join: 'round' });
  readonly zStroke = new Stroke({ width: 0.32, cap: 'round', join: 'round' });

  readonly heart = new Path();
  readonly sparkle = new Path();
  readonly star = new Path();
  readonly zPath = new Path();
  /** A flame pointing up: a main tip with a smaller tongue on the left, round base around y = 0.6. */
  readonly flame = new Path();

  constructor(d: number) {
    this.d = d;
    this.r = 24 * d;
    this.outlineStroke = new Stroke({ width: 2.2 * d, join: 'round' });
    this.thinStroke = new Stroke({ width: 1.3 * d, cap: 'round' });
    this.featureStroke = new Stroke({ width: 2.2 * d, cap: 'round' });
    this.mouthStroke = new Stroke({ width: 1.8 * d, cap: 'round' });

    const h = this.heart;
    h.moveTo(0, 0.9);
    h.cubicTo(-0.5, 0.5, -1, 0.15, -1, -0.3);
    h.cubicTo(-1, -0.75, -0.45, -1, 0, -0.55);
    h.cubicTo(0.45, -1, 1, -0.75, 1, -0.3);
    h.cubicTo(1, 0.15, 0.5, 0.5, 0, 0.9);
    h.close();

    const sp = this.sparkle;
    sp.moveTo(0, -1);
    sp.quadraticTo(0.12, -0.12, 1, 0);
    sp.quadraticTo(0.12, 0.12, 0, 1);
    sp.quadraticTo(-0.12, 0.12, -1, 0);
    sp.quadraticTo(-0.12, -0.12, 0, -1);
    sp.close();

    const st = this.star;
    for (let i = 0; i < 10; i++) {
      const rad = i % 2 === 0 ? 1 : 0.45;
      const ang = -PI_F / 2 + (i * PI_F) / 5;
      if (i === 0) st.moveTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
      else st.lineTo(Math.cos(ang) * rad, Math.sin(ang) * rad);
    }
    st.close();

    const z = this.zPath;
    z.moveTo(-0.55, -0.55);
    z.lineTo(0.55, -0.55);
    z.lineTo(-0.55, 0.55);
    z.lineTo(0.55, 0.55);

    const f = this.flame;
    f.moveTo(0.08, -1);
    f.cubicTo(0.3, -0.62, 0.72, -0.42, 0.62, 0.18);
    f.cubicTo(0.54, 0.72, -0.54, 0.74, -0.62, 0.22);
    f.cubicTo(-0.68, -0.16, -0.46, -0.3, -0.4, -0.62);
    f.cubicTo(-0.24, -0.42, -0.08, -0.44, 0.08, -1);
    f.close();
  }

  // ---- behaviour hooks (the signature move and the pet's own effects) ----

  specialDur = 1.6;
  /** Where PetSim.pose springs to (-1..1); what it means is up to the pet. */
  poseTarget(_s: PetSim, _mood: Mood): number {
    return 0;
  }
  specialMood(_s: PetSim): Mood {
    return 'HAPPY';
  }
  specialStart(_s: PetSim) {}
  specialTick(_s: PetSim, _prev: number, _t: number) {}
  /** Called every ~0.75 s (every 4 s once still) while the agent works: one ambient effect. */
  workTick(s: PetSim) {
    s.fx(PetArt.FX_GLINT, s.x, s.y - s.r * 1.7, (Math.random() - 0.5) * 40, -40, 1.1, 3.5, { drag: 2, spin: 200, slow: true });
  }
  celebrate(_s: PetSim) {}
  /** The treat was swallowed. */
  crumbs(_s: PetSim) {}
  angryTick(_s: PetSim) {}

  // ---- drawing ----

  /** The whole pet, in body space: origin at the body center, tilt / squash already applied. */
  abstract drawCharacter(ds: DrawScope, s: PetSim, mood: Mood): void;

  /** The treat, in unit space (about -1..1). */
  abstract drawTreat(ds: DrawScope): void;

  /** One effect particle of [variant], in unit space; FX_GLINT is a sparkle unless a pet draws its own. */
  drawFx(ds: DrawScope, _variant: number, alpha: number) {
    ds.drawPath(this.sparkle, this.sparkleColor.copy(alpha));
  }

  static readonly FX_GLINT = 0;

  static readonly CUE_PRESS = 1;
  static readonly CUE_TAP = 2;
  static readonly CUE_TICKLE = 3;
  static readonly CUE_ANNOYED = 4;
  static readonly CUE_DOUBLE = 5;
  static readonly CUE_DONE = 6;
  static readonly CUE_FAILED = 7;
  static readonly CUE_WAKE = 8;
  static readonly CUE_DIZZY = 9;
  static readonly CUE_NEEDS_YOU = 10;
}

export const crossed = (prev: number, now: number, at: number) => prev < at && now >= at;

/** Smooth 0..1 between [a] and [b]. */
export function smooth(a: number, b: number, v: number): number {
  let p = (v - a) / (b - a);
  p = p < 0 ? 0 : p > 1 ? 1 : p;
  return p * p * (3 - 2 * p);
}
