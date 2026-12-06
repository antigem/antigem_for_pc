// The pets' shared simulation: port of the app's ui/components/pet/PetSim.kt (springs, fling physics, bounce, dizzy,
// particles, moods, tricks, wander, sleep, blink, treats and each pet's signature move). Field and method names are
// the Kotlin ones, so the pet drawers (kinds/*.ts) read the same things as on the phone.
//
// Power (as the app): full frame rate only while something moves (capped by "while moving"), the hover rate while
// just floating. After "goes still after" without interaction it eases into a still pose and the loop requests no
// frames at all (zero CPU), waking only for a blink (every 3–7 s), an idle trick, a snore while asleep or an effect
// while the agent works; a pointer, an agent state change or a settings change wakes it at once. PetLoop.stop()
// parks it while the view is hidden. Particles live in fixed arrays.
//
// Positions are px in the overlay's coordinates; (x, y) = the body center. `d` = px per dp times the user's size (the
// webview's CSS px play the app's dp). Haptics do not exist here: light() / strong() do nothing.
import { PetArt } from './art';
import type { PetLines } from './kinds';

export const MAX_PARTICLES = 48;
export const P_HEART = 0;
export const P_SPARKLE = 1;
export const P_Z = 2;
export const P_FX = 3; // the pet's own effect (foxfire, snowflake, bubble...): which one is the particle's variant

/** "Never" for times in seconds (still far from the limits when added to the clock). */
export const NEVER_S = 1e8;

export type Mood = 'NORMAL' | 'HAPPY' | 'LOVE' | 'SURPRISED' | 'DIZZY' | 'SLEEP' | 'ANGRY' | 'THINKING';
export type Trick = 'NONE' | 'WANDER' | 'WAVE' | 'HOP' | 'SPIN' | 'DANCE' | 'LOOK_AROUND' | 'YAWN' | 'SPECIAL' | 'EAT';

/** The user's Settings → Pets choices that change how a pet behaves (not how it looks). */
export interface PetTuning {
  restAfterS: number; // NEVER_S: never goes still
  sleepAfterS: number; // NEVER_S: never falls asleep by itself
  trickEvery: number; // multiplies the 18–42 s gap between idle tricks; 0 = no tricks of its own
  wander: boolean;
  speech: boolean;
  bubbleTime: number;
  agentReact: boolean;
  effects: boolean;
  idleFps: number;
  moveFps: number; // 0 = every screen frame
}
export const DEFAULT_TUNING: PetTuning = {
  restAfterS: 5,
  sleepAfterS: 50,
  trickEvery: 1,
  wander: true,
  speech: true,
  bubbleTime: 1,
  agentReact: true,
  effects: true,
  idleFps: 30,
  moveFps: 0,
};

const rnd = Math.random;
const rndInt = (n: number) => Math.floor(Math.random() * n);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const hypot = Math.hypot;
const { abs, min, max, sin, cos, exp } = Math;
const PI_F = Math.PI;

/** A damped spring on one value (semi-implicit Euler). */
export class Spring1 {
  v = 0;
  vel = 0;
  private target = 0;

  step(target: number, k: number, c: number, dt: number) {
    this.target = target;
    this.vel += (k * (target - this.v) - c * this.vel) * dt;
    this.v += this.vel * dt;
  }

  settled(eps: number) {
    return abs(this.vel) < eps * 4 && abs(this.v - this.target) < eps;
  }

  reset() {
    this.v = 0;
    this.vel = 0;
    this.target = 0;
  }
}

/** Options of PetSim.fx (Kotlin's named arguments). */
export interface FxOptions {
  gravity?: number;
  drag?: number;
  spin?: number;
  wobble?: number;
  rot?: number;
  slow?: boolean;
}

/** All pet state. The view reads the plain fields after each frame (PetLoop's onFrame). */
export class PetSim {
  d: number;
  speechText = '';
  speechVisible = false;
  menuOpen = false;
  hideRequested = false;

  /** Set by PetLoop: ends a deep rest (the app's wakeSignal). */
  onWake: () => void = () => {};

  private artField: PetArt | null = null;
  /** The look being drawn: gives the signature move its timing and effects. */
  get art(): PetArt | null {
    return this.artField;
  }
  set art(v: PetArt | null) {
    if (this.artField === v) return;
    this.artField?.detach(this);
    this.artField = v;
    v?.attach(this);
  }
  tuning: PetTuning = { ...DEFAULT_TUNING };
  lines!: PetLines;

  get r() {
    return 24 * this.d; // body radius
  }
  get half() {
    return 32 * this.d; // half of the 64dp touch box
  }

  boundsW = 0;
  boundsH = 0;

  x = -1;
  y = -1;
  vx = 0;
  vy = 0;
  time = 0; // real seconds; drives timers (kept exact across rests, see syncClock)
  greet = true; // the first frame says hello (not in previews)

  /** Clock for cosmetic motion (bob, breathing, glow...). Advances at `liveliness` speed, so it eases to a halt
   *  before a rest and resumes from the same phase afterwards: the still pose never jumps. */
  animT = 0;
  liveliness = 1;

  // Deep rest: the frame loop requests no frames until a timer or a poke.
  private resting = false;
  private restStartMs = 0;
  private restStartTime = 0;
  private aliveParticles = 0;

  held = false;
  /** Which half of the body the last touch landed on: -1 left, 1 right, 0 not known (picture pets' tap reactions). */
  touchSide = 0;
  private heldTime = 0;
  private prevX = 0;
  private prevY = 0;
  dragVx = 0;
  dragVy = 0;
  private shakeFlips = 0;
  private lastDragSign = 0;

  readonly squash = new Spring1(); // >0 flatter/wider, <0 thinner/taller
  readonly tilt = new Spring1(); // degrees
  readonly antenna = new Spring1(); // degrees: the pet's springy part (antenna, ears, tails, gills, scarf...)
  readonly legs = new Spring1(); // degrees
  readonly pose = new Spring1(); // the pet's own pose, -1..1 (fox tails gathered → fanned, cat tail curled → up...)
  hop = 0; // visual vertical offset (px, negative = up)
  private hopV = 0;
  spin = 0;
  wave = 0; // 0..1 right arm raised and waving
  yawn = 0;
  mouthOpen = 0; // 0..1 (treats, fire, bubbles)

  lookX = 0;
  lookY = 0;
  private lookTX = 0;
  private lookTY = 0;
  private nextGlance = 1.5;
  blink = 0;
  private blinkT = -1;
  private nextBlink = 2.5;

  private tempMood: Mood = 'NORMAL';
  private tempMoodUntil = 0;
  sleeping = false;
  private agentWorkingField = false;
  get agentWorking() {
    return this.agentWorkingField;
  }
  private workStartedAt = 0;
  private celebratedAt = -10;
  /** Chats waiting for the user (approvals, questions): a badge on the pet; 0 = none. */
  private waitingBadgeField = 0;
  get waitingBadge() {
    return this.waitingBadgeField;
  }
  trick: Trick = 'NONE';
  trickT = 0;
  private trickDurField = 0;
  get trickDur() {
    return this.trickDurField;
  }
  private lastBeat = -1;
  private wanderTX = 0;
  private wanderTY = 0;
  private nextTrickAt = 8;
  private lastInteraction = 0;
  private wokeAt = -10;
  private pokes = 0;
  private lastPokeAt = -10;
  private speechUntil = 0;
  private menuUntil = 0;
  private nextFx = 0;

  // Particle pool (overlay coordinates), reused round-robin: no allocations while animating.
  readonly pX = new Float32Array(MAX_PARTICLES);
  readonly pY = new Float32Array(MAX_PARTICLES);
  private readonly pVX = new Float32Array(MAX_PARTICLES);
  private readonly pVY = new Float32Array(MAX_PARTICLES);
  readonly pLife = new Float32Array(MAX_PARTICLES);
  readonly pMax = new Float32Array(MAX_PARTICLES);
  readonly pRot = new Float32Array(MAX_PARTICLES);
  readonly pSize = new Float32Array(MAX_PARTICLES);
  readonly pType = new Int32Array(MAX_PARTICLES);
  readonly pVar = new Int32Array(MAX_PARTICLES);
  private readonly pGrav = new Float32Array(MAX_PARTICLES);
  private readonly pDrag = new Float32Array(MAX_PARTICLES);
  private readonly pSpin = new Float32Array(MAX_PARTICLES);
  private readonly pWobble = new Float32Array(MAX_PARTICLES);
  private readonly pSlow = new Uint8Array(MAX_PARTICLES);
  private nextSlot = 0;
  private busyParticles = 0;

  constructor(d0: number) {
    this.d = d0;
  }

  mood(): Mood {
    if (this.time < this.tempMoodUntil) return this.tempMood;
    if (this.held) return this.heldTime < 0.9 || hypot(this.dragVx, this.dragVy) > 900 * this.d ? 'SURPRISED' : 'HAPPY';
    if (this.sleeping) return 'SLEEP';
    if (this.trick === 'DANCE' || this.trick === 'EAT') return 'HAPPY';
    if (this.trick === 'SPECIAL') return this.art?.specialMood(this) ?? 'HAPPY';
    if (this.agentWorking) return 'THINKING';
    return 'NORMAL';
  }

  /** 0..1 progress of the running trick. */
  trickP(): number {
    return this.trickDur > 0 ? clamp(this.trickT / this.trickDur, 0, 1) : 0;
  }

  /** -1 when the pet is on the right half (so it faces the middle of the screen), else 1. */
  facing(): number {
    return this.boundsW > 0 && this.x > this.boundsW * 0.5 + 1 ? -1 : 1;
  }

  private minX() {
    return this.r * 1.3;
  }
  private maxX() {
    return max(this.minX(), this.boundsW - this.r * 1.3);
  }
  private minY() {
    return this.r * 1.9; // room for the antenna / ears
  }
  private maxY() {
    return max(this.minY(), this.boundsH - this.r * 1.5);
  }

  /** Puts the pet at ([x], [y]) (clamped to the bounds; a saved place, or the bounds shrank). */
  place(x: number, y: number) {
    this.x = clamp(x, this.minX(), this.maxX());
    this.y = clamp(y, this.minY(), this.maxY());
    this.prevX = this.x;
    this.prevY = this.y;
  }

  /** The bounds changed (view resized): keeps the pet inside. */
  setBounds(w: number, h: number) {
    this.boundsW = w;
    this.boundsH = h;
    if (this.x >= 0) this.place(this.x, this.y);
    this.poke();
  }

  // ---- frame step ----

  step(dt: number) {
    this.time += dt;
    if (this.boundsW <= 0 || this.boundsH <= 0) return;
    if (this.x < 0) {
      this.x = this.maxX() - 6 * this.d;
      this.y = clamp(this.boundsH * 0.62, this.minY(), this.maxY());
      this.prevX = this.x;
      this.prevY = this.y;
      this.lastInteraction = this.time;
      this.nextTrickAt = this.time + 6;
      if (this.greet) {
        this.setMood('HAPPY', 1.2);
        this.say(this.lines.hello(), 2);
        this.jump(240);
      }
    }

    if (this.speechVisible && this.time > this.speechUntil) this.speechVisible = false;
    if (this.menuOpen && this.time > this.menuUntil) this.menuOpen = false;

    this.stepBody(dt);
    this.stepFace(dt);
    this.stepBehaviour(dt);
    this.stepParticles(dt);

    const targetLife = this.restEligible() ? 0 : 1;
    this.liveliness = this.liveliness < targetLife ? min(targetLife, this.liveliness + dt * 2.5) : max(targetLife, this.liveliness - dt * 2.5);
    this.animT += dt * this.liveliness;
    this.art?.afterStep(this);
  }

  // ---- low-power rest ----

  private idleFor() {
    return this.time - this.lastInteraction;
  }
  /** Seconds since the last touch or agent news. */
  get idleTime() {
    return this.time - this.lastInteraction;
  }

  /** Untouched for the user's "goes still after" time and nothing moving or flying around (an open menu may stay). */
  private restEligible(): boolean {
    return (
      this.idleFor() > this.tuning.restAfterS &&
      !this.held &&
      this.trick === 'NONE' &&
      this.hop === 0 &&
      this.hopV === 0 &&
      this.vx === 0 &&
      this.vy === 0 &&
      this.wave === 0 &&
      this.aliveParticles === 0 &&
      this.squash.settled(0.004) &&
      this.tilt.settled(0.3) &&
      this.antenna.settled(0.3) &&
      this.legs.settled(0.3) &&
      this.pose.settled(0.01)
    );
  }

  /** Rest eligible, motion fully eased out, and no blink or glance in progress. */
  canDeepRest(): boolean {
    const a = this.art;
    // a picture pet with no idle motion of its own: rest as soon as the body is still; its frames wake the loop
    if (a && !a.proceduralIdle) return this.pictureSettled(a) && !a.needsFrames();
    return this.liveliness <= 0 && this.blinkT < 0 && this.restEligible() && abs(this.lookTX - this.lookX) < 0.01 && abs(this.lookTY - this.lookY) < 0.01;
  }

  /** Nothing a picture pet shows is moving: no drag, hop, fling, spring, spin or particle (a quiet trick may run). */
  private pictureSettled(a: PetArt): boolean {
    return (
      !this.held &&
      (this.trick === 'NONE' || a.quietTrick(this.trick)) &&
      this.hop === 0 &&
      this.hopV === 0 &&
      this.vx === 0 &&
      this.vy === 0 &&
      this.aliveParticles === 0 &&
      (a.squashScale === 0 || this.squash.settled(0.004)) &&
      (a.tiltScale === 0 || this.tilt.settled(0.3)) &&
      (a.spinScale === 0 || this.spin === 0)
    );
  }

  /** How long the loop may sleep: until the next blink, trick, snore/effect, falling asleep, bubble or mood change. */
  msUntilNextWake(): number {
    let wake = this.time + 60;
    const a = this.art;
    const picture = !!a && !a.proceduralIdle;
    if (!this.sleeping && !picture) wake = min(wake, this.nextBlink);
    if (picture && this.trick !== 'NONE') wake = min(wake, this.time + max(0, this.trickDur - this.trickT));
    if (!this.sleeping && !this.agentWorking) {
      wake = min(wake, this.nextTrickAt);
      wake = min(wake, this.lastInteraction + this.tuning.sleepAfterS);
    }
    if (this.sleeping || this.agentWorking) wake = min(wake, this.nextFx);
    if (this.speechVisible) wake = min(wake, this.speechUntil);
    if (this.menuOpen) wake = min(wake, this.menuUntil);
    if (this.tempMoodUntil > this.time) wake = min(wake, this.tempMoodUntil);
    let ms = Math.floor((wake - this.time) * 1000);
    if (a) ms = min(ms, a.msUntilChange(this));
    return clamp(ms, picture ? 15 : 30, 60_000);
  }

  beginRest() {
    this.resting = true;
    this.restStartMs = performance.now();
    this.restStartTime = this.time;
  }

  endRest() {
    this.syncClock();
    this.resting = false;
    // a quiet trick ran on while resting (picture pets): it has aged by the real time
    if (this.trick !== 'NONE') this.trickT = min(this.trickDur, this.trickT + (this.time - this.restStartTime));
  }

  /** While resting no frames run, so bring `time` up to the real clock before anything reads it. */
  private syncClock() {
    if (this.resting) this.time = this.restStartTime + (performance.now() - this.restStartMs) / 1000;
  }

  /** Wakes the loop from a rest (pointer, agent state, bounds or settings change). */
  poke() {
    this.syncClock();
    this.onWake();
  }

  /** Frames per second wanted now: 0 = every screen frame. */
  targetFps(): number {
    if (this.art?.needsFrames()) return 0;
    const busy =
      this.held ||
      this.trick !== 'NONE' ||
      this.hop !== 0 ||
      this.hopV !== 0 ||
      this.vx !== 0 ||
      this.vy !== 0 ||
      !this.squash.settled(0.004) ||
      !this.tilt.settled(0.3) ||
      !this.antenna.settled(0.3) ||
      !this.legs.settled(0.3) ||
      !this.pose.settled(0.01) ||
      this.busyParticles > 0;
    if (busy) return this.tuning.moveFps;
    if (this.sleeping) return min(this.tuning.idleFps, 20);
    return this.tuning.idleFps;
  }

  private stepBody(dt: number) {
    const d = this.d;
    if (this.held) {
      this.heldTime += dt;
      const k = min(1, dt * 14);
      this.dragVx += ((this.x - this.prevX) / dt - this.dragVx) * k;
      this.dragVy += ((this.y - this.prevY) / dt - this.dragVy) * k;
      this.prevX = this.x;
      this.prevY = this.y;
      // Quick left/right reversals = being shaken.
      const sign = this.dragVx > 350 * d ? 1 : this.dragVx < -350 * d ? -1 : 0;
      if (sign !== 0 && sign !== this.lastDragSign) {
        if (this.lastDragSign !== 0) this.shakeFlips += 1;
        this.lastDragSign = sign;
      }
      this.shakeFlips = max(0, this.shakeFlips - dt * 1.2);
      if (this.shakeFlips >= 4) this.setMood('DIZZY', 2.6);
      this.tilt.step(clamp((this.dragVx / d) * 0.05, -32, 32), 160, 9, dt);
      this.legs.step(clamp((this.dragVx / d) * 0.08, -45, 45), 120, 6, dt);
      this.antenna.step(clamp((-this.dragVx / d) * 0.06, -40, 40), 90, 4, dt);
    } else {
      if (this.trick === 'WANDER') {
        const dx = this.wanderTX - this.x;
        const dy = this.wanderTY - this.y;
        const dist = hypot(dx, dy);
        if (dist < 5 * d) {
          this.endTrick();
        } else {
          const sp = min(70 * d, dist * 1.8);
          const k = min(1, dt * 4);
          this.vx += ((dx / dist) * sp - this.vx) * k;
          this.vy += ((dy / dist) * sp - this.vy) * k;
        }
      }
      if (this.trick !== 'WANDER') {
        const f = exp(-2.2 * dt);
        this.vx *= f;
        this.vy *= f;
        if (abs(this.vx) < 3 * d && abs(this.vy) < 3 * d) {
          this.vx = 0;
          this.vy = 0;
        }
      }
      this.x += this.vx * dt;
      this.y += this.vy * dt;
      this.collide();
      this.dragVx = 0;
      this.dragVy = 0;
      this.prevX = this.x;
      this.prevY = this.y;
      const tiltTarget = this.trick === 'DANCE' ? sin(this.trickT * 9) * 14 : clamp((this.vx / d) * 0.045, -22, 22);
      this.tilt.step(tiltTarget, 140, 10, dt);
      this.legs.step(0, 90, 5, dt);
      this.antenna.step(clamp((-this.vx / d) * 0.06, -35, 35), 90, 4, dt);
    }
    this.squash.step(0, 320, 13, dt);
    this.pose.step(this.art?.poseTarget(this, this.mood()) ?? 0, 70, 12, dt);

    // Little hop: a visual offset with gravity, independent of the world position.
    if (this.hop < 0 || this.hopV !== 0) {
      this.hopV += 2200 * d * dt;
      this.hop += this.hopV * dt;
      if (this.hop >= 0) {
        if (this.hopV > 150 * d) this.squash.vel += min(this.hopV / d / 110, 5);
        this.hop = 0;
        this.hopV = 0;
      }
    }
  }

  private collide() {
    const lx = this.minX();
    const hx = this.maxX();
    const ly = this.minY();
    const hy = this.maxY();
    if (this.x < lx) {
      this.x = lx;
      if (this.vx < 0) {
        this.impact(-this.vx, true);
        this.vx = -this.vx * 0.55;
      }
    } else if (this.x > hx) {
      this.x = hx;
      if (this.vx > 0) {
        this.impact(this.vx, true);
        this.vx = -this.vx * 0.55;
      }
    }
    if (this.y < ly) {
      this.y = ly;
      if (this.vy < 0) {
        this.impact(-this.vy, false);
        this.vy = -this.vy * 0.55;
      }
    } else if (this.y > hy) {
      this.y = hy;
      if (this.vy > 0) {
        this.impact(this.vy, false);
        this.vy = -this.vy * 0.55;
      }
    }
  }

  private impact(speed: number, sideWall: boolean) {
    const s = speed / this.d;
    if (s < 120) return;
    const amt = min(s / 280, 8);
    if (sideWall) this.squash.vel -= amt;
    else this.squash.vel += amt;
    this.antenna.vel += (sideWall ? amt : -amt) * 28;
    if (s > 700) {
      this.light();
      this.burst(P_SPARKLE, 3);
    }
    if (s > 1700) {
      this.setMood('DIZZY', 2.2);
      if (!this.speechVisible) this.say(this.lines.ouch(), 1.4);
    }
  }

  private stepFace(dt: number) {
    if (this.held) {
      this.lookTX = clamp(this.dragVx / (500 * this.d), -1, 1);
      this.lookTY = clamp(this.dragVy / (500 * this.d), -1, 1);
    } else if (this.mood() === 'THINKING') {
      this.lookTX = 0.55 + sin(this.animT * 1.3) * 0.3; // eased clock: settles when resting
      this.lookTY = -0.85;
    } else if (this.trick === 'LOOK_AROUND') {
      this.lookTX = this.trickT < 0.7 ? -1 : this.trickT < 1.5 ? 1 : 0;
      this.lookTY = 0.1;
    } else if (this.trick === 'EAT') {
      this.lookTX = 0;
      this.lookTY = this.trickT < 0.7 ? -0.9 : 0.2; // watches the treat fall
    } else if (this.vx !== 0 || this.vy !== 0) {
      const sp = hypot(this.vx, this.vy);
      this.lookTX = this.vx / sp;
      this.lookTY = (this.vy / sp) * 0.7;
    } else if (this.time > this.nextGlance) {
      if (rndInt(3) === 0) {
        this.lookTX = 0;
        this.lookTY = 0.15;
      } else {
        this.lookTX = rnd() * 1.6 - 0.8;
        this.lookTY = rnd() - 0.4;
      }
      this.nextGlance = this.time + 1.2 + rnd() * 2.8;
    }
    const k = min(1, dt * 10);
    this.lookX += (this.lookTX - this.lookX) * k;
    this.lookY += (this.lookTY - this.lookY) * k;

    if (this.blinkT >= 0) {
      this.blinkT += dt;
      const halfBlink = 0.075;
      this.blink = clamp(this.blinkT < halfBlink ? this.blinkT / halfBlink : 1 - (this.blinkT - halfBlink) / halfBlink, 0, 1);
      if (this.blinkT >= halfBlink * 2) {
        this.blinkT = -1;
        this.blink = 0;
      }
    } else if (this.time > this.nextBlink && !this.sleeping) {
      this.blinkT = 0;
      const idle = this.idleFor() > this.tuning.restAfterS;
      this.nextBlink =
        this.time +
        (rndInt(5) === 0
          ? 0.3 // double blink
          : idle
            ? 3 + rnd() * 4 // rarer while resting: each blink is a short wake
            : 2 + rnd() * 3.5);
    }
  }

  private stepBehaviour(dt: number) {
    if (this.trick !== 'NONE') {
      const prevT = this.trickT;
      this.trickT += dt;
      switch (this.trick) {
        case 'WAVE':
          this.wave = min(1, this.trickT * 5) * clamp((this.trickDur - this.trickT) / 0.3, 0, 1);
          break;
        case 'SPIN': {
          const p = clamp(this.trickT / this.trickDur, 0, 1);
          this.spin = 360 * p * p * (3 - 2 * p);
          break;
        }
        case 'DANCE': {
          const beat = Math.floor(this.trickT / 0.42);
          if (beat !== this.lastBeat) {
            this.lastBeat = beat;
            this.jump(160);
            if (beat % 2 === 0) this.burst(P_SPARKLE, 2);
          }
          break;
        }
        case 'HOP': {
          const beat = Math.floor(this.trickT / 0.36);
          if (beat !== this.lastBeat && beat < 3) {
            this.lastBeat = beat;
            this.jump(210);
          }
          break;
        }
        case 'YAWN':
          this.yawn = sin(clamp(this.trickT / this.trickDur, 0, 1) * PI_F);
          break;
        case 'EAT':
          this.stepEat(prevT, this.trickT);
          break;
        case 'SPECIAL':
          this.art?.specialTick(this, prevT, this.trickT);
          break;
      }
      if ((this.trick as Trick) !== 'NONE' && this.trickT >= this.trickDur) this.endTrick(); // a tick may have ended it
    } else if (this.wave > 0) {
      this.wave = max(0, this.wave - dt * 4);
    }

    if (!this.held && !this.sleeping && !this.agentWorking && this.trick === 'NONE') {
      if (this.idleFor() > this.tuning.sleepAfterS) {
        this.sleeping = true;
        this.nextFx = this.time + 0.4;
      } else if (this.time > this.nextTrickAt) {
        if (this.tuning.trickEvery > 0) {
          const roll = rndInt(100);
          let t: Trick =
            roll < 30
              ? 'WANDER'
              : roll < 46
                ? 'LOOK_AROUND'
                : roll < 57
                  ? 'WAVE'
                  : roll < 67
                    ? 'HOP'
                    : roll < 75
                      ? 'SPIN'
                      : roll < 84
                        ? 'YAWN'
                        : roll < 93
                          ? 'SPECIAL'
                          : 'DANCE';
          if (t === 'WANDER' && !this.tuning.wander) t = 'LOOK_AROUND';
          this.startTrick(t);
        }
        this.scheduleNextTrick();
      }
    }

    if (this.time > this.nextFx) {
      const idle = this.idleFor() > this.tuning.restAfterS;
      if (this.sleeping) {
        if (this.art?.ownSleepFx !== true) this.spawn(P_Z, this.x + this.r * 0.55, this.y - this.r * 1.1);
        this.nextFx = this.time + (idle ? 8 + rnd() * 4 : 1.1);
      } else if (this.agentWorking && !this.held) {
        if (this.tuning.effects) this.art?.workTick(this);
        this.nextFx = this.time + (idle ? 4 : 0.75);
      }
    }
  }

  private scheduleNextTrick() {
    this.nextTrickAt = this.tuning.trickEvery <= 0 ? this.time + NEVER_S : this.time + (18 + rnd() * 24) * this.tuning.trickEvery;
  }

  // Treat: falls from above into the mouth (0–0.7 s), chewing (to 1.7 s), then hearts.
  private stepEat(prev: number, t: number) {
    this.mouthOpen = t < 0.7 ? clamp((t - 0.25) / 0.35, 0, 1) : t < 1.7 ? abs(sin((t - 0.7) * 13)) * 0.55 : 0;
    if (prev < 0.7 && t >= 0.7) {
      this.squash.vel += 5;
      this.light();
      this.art?.crumbs(this);
    }
    if (prev < 1.75 && t >= 1.75) {
      this.setMood('LOVE', 1.3);
      this.jump(200);
      this.burst(P_HEART, 4);
      this.say(this.lines.eat(), 1.8);
    }
  }

  /** Where the falling treat is, in body coordinates (y), or null when it is not shown. */
  treatY(mouthY: number): number | null {
    if (this.trick !== 'EAT' || this.trickT >= 0.7) return null;
    const p = clamp(this.trickT / 0.7, 0, 1);
    return -2.6 * this.r + (mouthY + 2.6 * this.r) * p * p;
  }

  private stepParticles(dt: number) {
    let busy = 0;
    let alive = 0;
    const damp = exp(-3 * dt);
    for (let i = 0; i < MAX_PARTICLES; i++) {
      if (this.pLife[i] <= 0) continue;
      this.pLife[i] -= dt;
      switch (this.pType[i]) {
        case P_SPARKLE:
          this.pVX[i] *= damp;
          this.pVY[i] *= damp;
          this.pRot[i] += 200 * dt;
          break;
        case P_FX:
          this.pVY[i] += this.pGrav[i] * dt;
          if (this.pDrag[i] > 0) {
            const f = exp(-this.pDrag[i] * dt);
            this.pVX[i] *= f;
            this.pVY[i] *= f;
          }
          this.pRot[i] += this.pSpin[i] * dt;
          if (this.pWobble[i] !== 0) this.pX[i] += sin((this.pMax[i] - this.pLife[i]) * 6 + i) * this.pWobble[i] * dt;
          break;
        default:
          this.pX[i] += sin((this.pMax[i] - this.pLife[i]) * 5 + i) * 14 * this.d * dt;
      }
      this.pX[i] += this.pVX[i] * dt;
      this.pY[i] += this.pVY[i] * dt;
      if (this.pLife[i] > 0) {
        alive++;
        if (this.pType[i] === P_HEART || this.pType[i] === P_SPARKLE || (this.pType[i] === P_FX && !this.pSlow[i])) busy++;
      }
    }
    this.busyParticles = busy;
    this.aliveParticles = alive;
  }

  // ---- helpers (also used by each pet's signature move) ----

  setMood(m: Mood, dur: number) {
    this.tempMood = m;
    this.tempMoodUntil = this.time + dur;
  }

  /** Shows a speech bubble; [force] shows it even with speech bubbles off (the pet saying its name in Settings). */
  say(text: string, dur = 2.4, force = false) {
    if (!this.tuning.speech && !force) return;
    this.speechText = text;
    this.speechVisible = true;
    this.speechUntil = this.time + dur * this.tuning.bubbleTime;
    this.menuOpen = false;
  }

  jump(power: number) {
    if (this.hop > -4 * this.d) this.hopV = -power * this.d;
  }

  /** Haptics (phone only): nothing here. */
  light() {}
  strong() {}

  private touched() {
    this.lastInteraction = this.time;
    if (this.sleeping) {
      this.sleeping = false;
      this.art?.onCue(this, PetArt.CUE_WAKE);
      this.wokeAt = this.time;
      this.setMood('SURPRISED', 0.9);
      this.jump(240);
      this.say(this.lines.wake(), 1.8);
    }
  }

  startTrick(t: Trick) {
    this.trick = t;
    this.trickT = 0;
    this.lastBeat = -1;
    this.spin = 0;
    this.mouthOpen = 0;
    this.trickDurField =
      t === 'WANDER'
        ? 7
        : t === 'WAVE'
          ? 1.8
          : t === 'HOP'
            ? 1.2
            : t === 'SPIN'
              ? 0.75
              : t === 'DANCE'
                ? 3.4
                : t === 'LOOK_AROUND'
                  ? 2.2
                  : t === 'YAWN'
                    ? 1.8
                    : t === 'EAT'
                      ? 2.1
                      : t === 'SPECIAL'
                        ? (this.art?.specialDur ?? 1.5)
                        : 0;
    if (t === 'WANDER') this.pickWanderTarget();
    else if (t === 'WAVE') {
      if (!this.speechVisible && rndInt(2) === 0) this.say(this.lines.hello(), 1.8);
    } else if (t === 'YAWN') {
      if (!this.speechVisible) this.say('*yawn* 🥱', 1.6);
    } else if (t === 'SPECIAL') this.art?.specialStart(this);
  }

  private endTrick() {
    this.trick = 'NONE';
    this.trickT = 0;
    this.spin = 0;
    this.yawn = 0;
    this.mouthOpen = 0;
    this.lastBeat = -1;
  }

  private pickWanderTarget() {
    const ang = rnd() * 2 * PI_F;
    const dist = (80 + rnd() * 140) * this.d;
    const loY = min(max(this.minY(), this.boundsH * 0.15), this.maxY());
    const hiY = max(min(this.maxY(), this.boundsH * 0.85), loY);
    this.wanderTX = clamp(this.x + cos(ang) * dist, this.minX(), this.maxX());
    this.wanderTY = clamp(this.y + sin(ang) * dist, loY, hiY);
  }

  private slot(): number {
    const i = this.nextSlot;
    this.nextSlot = (this.nextSlot + 1) % MAX_PARTICLES;
    return i;
  }

  spawn(type: number, px: number, py: number) {
    if (!this.tuning.effects && type !== P_Z) return;
    const d = this.d;
    const i = this.slot();
    this.pType[i] = type;
    this.pVar[i] = 0;
    this.pX[i] = px;
    this.pY[i] = py;
    this.pSlow[i] = 0;
    if (type === P_HEART) {
      this.pVX[i] = (rnd() - 0.5) * 70 * d;
      this.pVY[i] = -(60 + rnd() * 50) * d;
      this.pLife[i] = 1.2 + rnd() * 0.4;
      this.pSize[i] = (6 + rnd() * 3) * d;
      this.pRot[i] = (rnd() - 0.5) * 30;
    } else if (type === P_SPARKLE) {
      const a = rnd() * 2 * PI_F;
      const sp = (90 + rnd() * 140) * d;
      this.pVX[i] = cos(a) * sp;
      this.pVY[i] = sin(a) * sp;
      this.pLife[i] = 0.5 + rnd() * 0.3;
      this.pSize[i] = (4.5 + rnd() * 3) * d;
      this.pRot[i] = rnd() * 90;
    } else {
      this.pVX[i] = 14 * d;
      this.pVY[i] = -24 * d;
      this.pLife[i] = 2.4;
      this.pSize[i] = 5 * d;
      this.pRot[i] = -12;
    }
    this.pMax[i] = this.pLife[i];
  }

  /**
   * A pet effect particle (see PetArt.drawFx). Speeds, gravity and wobble are in dp (times `d` here), size in dp.
   * `slow` ones (ambient glints) don't hold the loop at full frame rate.
   */
  fx(variant: number, px: number, py: number, vx: number, vy: number, life: number, size: number, o: FxOptions = {}) {
    if (!this.tuning.effects) return;
    const d = this.d;
    const i = this.slot();
    this.pType[i] = P_FX;
    this.pVar[i] = variant;
    this.pX[i] = px;
    this.pY[i] = py;
    this.pVX[i] = vx * d;
    this.pVY[i] = vy * d;
    this.pLife[i] = life;
    this.pMax[i] = life;
    this.pSize[i] = size * d;
    this.pGrav[i] = (o.gravity ?? 0) * d;
    this.pDrag[i] = o.drag ?? 0;
    this.pSpin[i] = o.spin ?? 0;
    this.pWobble[i] = (o.wobble ?? 0) * d;
    this.pRot[i] = o.rot ?? 0;
    this.pSlow[i] = o.slow ? 1 : 0;
  }

  /** [n] effects shot out from ([px], [py]) in random directions at [speed] dp/s (±40 %). */
  fxBurst(variant: number, n: number, px: number, py: number, speed: number, life: number, size: number, o: { gravity?: number; upBias?: number } = {}) {
    for (let k = 0; k < n; k++) {
      const a = rnd() * 2 * PI_F;
      const sp = speed * (0.6 + rnd() * 0.8);
      this.fx(variant, px, py, cos(a) * sp, sin(a) * sp - (o.upBias ?? 0), life * (0.8 + rnd() * 0.4), size * (0.75 + rnd() * 0.5), {
        gravity: o.gravity ?? 0,
        drag: 2.2,
        spin: (rnd() - 0.5) * 360,
        rot: rnd() * 360,
      });
    }
  }

  burst(type: number, n: number) {
    for (let k = 0; k < n; k++) this.spawn(type, this.x + (rnd() - 0.5) * this.r, this.y - this.r * 0.6 + this.hop);
  }

  // ---- outside events ----

  /** [finished] false: it stopped without the turn finishing (another chat was opened): no cheering (VS Code only). */
  setAgentWorking(working0: boolean, finished = true) {
    const working = working0 && this.tuning.agentReact;
    if (working === this.agentWorking) return;
    this.poke();
    this.agentWorkingField = working;
    this.lastInteraction = this.time;
    if (working) {
      this.workStartedAt = this.time;
      this.sleeping = false;
      if (this.trick === 'WANDER' || this.trick === 'YAWN') this.endTrick();
      if (!this.menuOpen && rndInt(2) === 0) this.say(this.lines.work(), 1.8);
    } else if (finished && this.time - this.workStartedAt > 3 && this.time - this.celebratedAt >= 4) {
      this.celebrate();
    }
  }

  /** The agent finished (or "Done" was tried in Settings): jump, effects and a line. */
  celebrate() {
    this.poke();
    this.celebratedAt = this.time;
    this.touched();
    this.setMood('HAPPY', 2);
    this.jump(300);
    this.burst(P_SPARKLE, 8);
    this.art?.celebrate(this);
    this.art?.onCue(this, PetArt.CUE_DONE);
    // a bubble would close an open menu / glance (it shows the news itself)
    if (!this.menuOpen) this.say(this.lines.done(), 2.2);
  }

  /** How many chats wait for the user (the badge); none while the pet does not react to the agent. */
  setWaiting(n: number) {
    const v = this.tuning.agentReact ? max(0, n) : 0;
    if (v === this.waitingBadge) return;
    this.waitingBadgeField = v;
    this.poke(); // redraw with the new badge, also while resting
  }

  private wakeForNews() {
    this.poke();
    this.lastInteraction = this.time;
    if (this.sleeping) {
      this.sleeping = false;
      this.art?.onCue(this, PetArt.CUE_WAKE);
      this.wokeAt = this.time;
    }
  }

  /** A chat asks for an approval or an answer: it perks up and says which one. */
  onChatNeedsYou(line: string) {
    if (!this.tuning.agentReact) return;
    this.wakeForNews();
    if (this.trick === 'WANDER' || this.trick === 'YAWN') this.endTrick();
    this.setMood('SURPRISED', 1.8);
    this.jump(260);
    this.antenna.vel += 320;
    this.art?.onCue(this, PetArt.CUE_NEEDS_YOU);
    if (!this.menuOpen) this.say(line, 2.8);
  }

  /** A chat finished: it cheers, unless it just did (the chat on screen, or the last working one, finishing). */
  onChatDone() {
    if (!this.tuning.agentReact) return;
    this.poke();
    if (this.time - this.celebratedAt < 4) return;
    this.celebrate();
  }

  /** A chat stopped with an error. */
  onChatFailed(line: string) {
    if (!this.tuning.agentReact) return;
    this.wakeForNews();
    this.setMood('DIZZY', 2.2);
    this.tilt.vel += 260;
    this.art?.onCue(this, PetArt.CUE_FAILED);
    if (!this.menuOpen) this.say(line, 2.6);
  }

  /** Before it opens a chat (double-click): one short happy hop. */
  onOpenChat() {
    this.poke();
    this.touched();
    this.menuOpen = false;
    this.setMood('HAPPY', 1);
    this.jump(220);
  }

  // ---- gestures ----

  onPress(side = 0) {
    this.poke();
    this.touchSide = side;
    this.art?.onCue(this, PetArt.CUE_PRESS);
    this.touched();
    this.squash.vel += 3.5;
    this.lookTX = 0;
    this.lookTY = 0.2;
    this.nextGlance = this.time + 1.5;
  }

  onTap() {
    this.poke();
    if (this.menuOpen) {
      this.menuOpen = false;
      return;
    }
    if (this.time - this.wokeAt < 1) return; // this tap just woke it up
    this.pokes = this.time - this.lastPokeAt < 1.3 ? this.pokes + 1 : 1;
    this.lastPokeAt = this.time;
    this.light();
    if (this.pokes >= 5) {
      this.pokes = 0;
      this.angry();
      return;
    }
    // picture pets: a tap on the left / right half, three quick ones tickle (as in dsh-Go)
    this.art?.onCue(this, this.pokes === 3 ? PetArt.CUE_TICKLE : PetArt.CUE_TAP);
    switch (rndInt(5)) {
      case 0:
        this.setMood('HAPPY', 1.4);
        this.jump(260);
        this.burst(P_HEART, 3);
        break;
      case 1:
      case 2:
        this.setMood('HAPPY', 1.6);
        this.jump(200);
        this.say(this.lines.tap());
        break;
      case 3:
        this.setMood('SURPRISED', 0.8);
        this.squash.vel -= 6;
        this.say('Boop! 👉', 1.4);
        break;
      default:
        this.setMood('LOVE', 1.4);
        this.burst(P_HEART, 5);
    }
  }

  angry() {
    this.poke();
    this.touched();
    this.setMood('ANGRY', 2.4);
    this.say(this.lines.angry());
    this.tilt.vel += 260;
    this.squash.vel -= 4;
    this.art?.angryTick(this);
    this.art?.onCue(this, PetArt.CUE_ANNOYED);
  }

  dizzy() {
    this.poke();
    this.touched();
    this.setMood('DIZZY', 2.6);
    this.tilt.vel += 400;
    this.art?.onCue(this, PetArt.CUE_DIZZY);
    this.say(this.lines.dizzy(), 2);
  }

  onDoubleTap() {
    this.poke();
    this.touched();
    this.menuOpen = false;
    this.startTrick('SPIN');
    this.burst(P_SPARKLE, 8);
    this.art?.onCue(this, PetArt.CUE_DOUBLE);
    this.say('Wheee! ✨', 1.4);
    this.light();
  }

  /**
   * pet_play / Try it: a pack state, reaction, move or animation name (picture pets), or one of the moves every pet
   * has (dance, special, treat, nap, wave, spin, celebrate, angry, dizzy, think). False: nothing by that name.
   */
  remote(what: string, ms: number): boolean {
    this.poke();
    if (this.art?.onRemote(this, what, ms)) {
      this.lastInteraction = this.time;
      return true;
    }
    switch (what.trim().toLowerCase()) {
      case 'dance':
        this.dance();
        break;
      case 'special':
        this.special();
        break;
      case 'treat':
      case 'eat':
        this.treat();
        break;
      case 'nap':
      case 'sleep':
      case 'sleeping':
        this.nap();
        break;
      case 'wave':
      case 'hello':
      case 'hi':
        this.waveHello();
        break;
      case 'spin':
      case 'tickle':
        this.onDoubleTap();
        break;
      case 'celebrate':
      case 'done':
      case 'attention':
      case 'happy':
        this.celebrate();
        break;
      case 'angry':
      case 'annoyed':
        this.angry();
        break;
      case 'dizzy':
      case 'error':
        this.dizzy();
        break;
      case 'think':
      case 'thinking':
      case 'working':
        if (!this.agentWorking) this.toggleThinking();
        break;
      case 'stop':
      case 'idle':
        if (this.agentWorking) this.toggleThinking();
        break;
      default:
        return false;
    }
    return true;
  }

  /** Long-press / right-click: its menu, open [menuSeconds]. */
  onLongPress(menuSeconds = 6) {
    this.poke();
    this.touched();
    this.strong();
    this.speechVisible = false;
    this.menuOpen = true;
    this.menuUntil = this.time + menuSeconds;
    this.setMood('LOVE', 1.2);
    this.burst(P_HEART, 2);
  }

  /** The menu is being used: it stays open [seconds] more. */
  keepMenuOpen(seconds: number) {
    this.poke();
    if (this.menuOpen) this.menuUntil = max(this.menuUntil, this.time + seconds);
  }

  closeMenu() {
    this.poke();
    this.menuOpen = false;
  }

  onDragStart() {
    this.poke();
    this.touched();
    this.held = true;
    this.heldTime = 0;
    this.vx = 0;
    this.vy = 0;
    if (this.trick !== 'NONE') this.endTrick();
    this.menuOpen = false;
    this.shakeFlips = 0;
    this.lastDragSign = 0;
    this.prevX = this.x;
    this.prevY = this.y;
    this.dragVx = 0;
    this.dragVy = 0;
    if (rndInt(3) === 0) this.say(this.lines.grab(), 1.6);
    this.light();
  }

  onDrag(dx: number, dy: number) {
    if (!this.held) return;
    this.poke();
    this.x = clamp(this.x + dx, this.minX(), this.maxX());
    this.y = clamp(this.y + dy, this.minY(), this.maxY());
    this.lastInteraction = this.time;
  }

  onDragEnd(velX: number, velY: number) {
    if (!this.held) return;
    this.poke();
    this.held = false;
    this.lastInteraction = this.time;
    const maxV = 4200 * this.d;
    this.vx = clamp(velX, -maxV, maxV);
    this.vy = clamp(velY, -maxV, maxV);
    const speed = hypot(this.vx, this.vy) / this.d;
    if (this.time < this.tempMoodUntil && this.tempMood === 'DIZZY') this.say(this.lines.dizzy(), 2);
    else if (speed > 1400) this.say(this.lines.fling(), 1.4);
    else if (speed < 150) {
      this.vx = 0;
      this.vy = 0;
      this.squash.vel += 5;
      this.setMood('HAPPY', 0.7);
    }
    this.shakeFlips = 0;
    this.lastDragSign = 0;
  }

  // ---- menu (and the "Try it" buttons in Settings) ----

  dance() {
    this.poke();
    this.touched();
    this.startTrick('DANCE');
    this.say(this.lines.dance(), 1.8);
  }

  special() {
    this.poke();
    this.touched();
    this.menuOpen = false;
    this.startTrick('SPECIAL');
  }

  treat() {
    this.poke();
    this.touched();
    this.menuOpen = false;
    this.startTrick('EAT');
  }

  waveHello() {
    this.poke();
    this.touched();
    this.startTrick('WAVE');
    this.say(this.lines.hello(), 1.8);
  }

  nap() {
    this.poke();
    this.menuOpen = false;
    this.endTrick();
    this.sleeping = true;
    this.nextFx = this.time + 0.4;
    this.lastInteraction = this.time;
    this.say(this.lines.nap(), 1.6);
  }

  /** Settings' "Think" button: acts as if the agent were working, until pressed again. */
  toggleThinking(): boolean {
    const was = this.agentWorking;
    this.agentWorkingField = !was;
    this.poke();
    this.lastInteraction = this.time;
    if (!was) {
      this.workStartedAt = this.time;
      this.sleeping = false;
      this.say(this.lines.work(), 1.8);
    } else {
      this.celebrate();
    }
    return this.agentWorking;
  }

  /** Says its name (clicking it in Settings): always shown, even with speech bubbles off. */
  sayName() {
    this.poke();
    this.touched();
    this.setMood('HAPPY', 1.4);
    this.jump(220);
    this.burst(P_HEART, 2);
    this.say(this.lines.name(), 1.8, true);
    this.light();
  }

  hide() {
    this.poke();
    this.touched();
    this.startTrick('WAVE');
    this.say(this.lines.bye(), 1.2);
    this.hideRequested = true;
  }
}

/**
 * The single frame loop: fixed 1/60 s sub-steps, then onFrame (draw and place). Paces itself to the pet's wanted frame
 * rate and parks with no frames at all while it rests (see the header). stop() while the view is hidden.
 */
export class PetLoop {
  private raf = 0;
  private timer: number | undefined;
  private last = 0;
  private resting = false;
  private running = false;

  constructor(
    private readonly sim: PetSim,
    private readonly onFrame: () => void,
  ) {
    sim.onWake = this.wake;
  }

  start() {
    if (this.running) return;
    this.running = true;
    this.resting = false;
    this.sim.art?.attach(this.sim);
    this.sim.endRest();
    this.last = 0;
    this.request();
  }

  stop() {
    if (!this.running) return;
    this.running = false;
    cancelAnimationFrame(this.raf);
    this.raf = 0;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.resting = false;
    this.sim.beginRest(); // the clock keeps running (synced in start)
  }

  private request() {
    if (!this.raf) this.raf = requestAnimationFrame(this.frame);
  }

  private frame = (t: number) => {
    this.raf = 0;
    if (!this.running) return;
    let dt = this.last === 0 ? 1 / 60 : clamp((t - this.last) / 1000, 0, 0.25);
    this.last = t;
    while (dt > 0.0005) {
      const h = min(dt, 1 / 60);
      this.sim.step(h);
      dt -= h;
    }
    this.onFrame();
    if (this.sim.canDeepRest()) {
      // Still pose: request no frames at all until the next scheduled wake or a pointer / agent event.
      this.sim.beginRest();
      this.resting = true;
      this.timer = window.setTimeout(this.wake, this.sim.msUntilNextWake());
    } else {
      const fps = this.sim.targetFps();
      const wait = fps > 0 ? 1000 / fps - (performance.now() - t) - 4 : 0;
      if (wait >= 1) {
        this.timer = window.setTimeout(() => {
          this.timer = undefined;
          this.request();
        }, wait);
      } else this.request();
    }
  };

  private wake = () => {
    if (!this.running) return;
    if (!this.resting) {
      // a poke while waiting out a slow frame: draw now
      if (this.timer !== undefined && !this.raf) {
        clearTimeout(this.timer);
        this.timer = undefined;
        this.request();
      }
      return;
    }
    clearTimeout(this.timer);
    this.timer = undefined;
    this.sim.endRest();
    this.resting = false;
    this.last = 0;
    this.request();
  };
}
