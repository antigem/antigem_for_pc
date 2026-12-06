// A picture pet: port of the app's ui/components/pet/pack/SpritePetArt.kt. PetSim stays the brain (gestures, moods,
// tricks, sleep, the agent's state, rest / wake) and this draws one cell of a sheet per frame, chosen by dsh-Go's state
// reduction plus AntiGem's own moves. The app's baked atlas pages are the pack's own sheets here (drawImage straight
// from them, see packs.ts).
//
// Power: the picture only changes when its frame does, so between changes the frame loop parks (no frames at all) until
// the next change (msUntilChange); idle holds a still frame once the pet "goes still" (Settings), busy states follow
// the Full / Calm / Still choice. Nothing is allocated per frame.
import { FaceSpec, PetArt } from '../art';
import type { DrawScope } from '../draw';
import { P_HEART, P_SPARKLE, P_Z, type Mood, type PetSim, type Trick } from '../sim';
import {
  animForTier,
  autoReturnOf,
  boxBottom,
  boxRight,
  hitBoxFor,
  idleAnim,
  isOneOffState,
  minDisplayOf,
  moveAnims,
  packAnim,
  PackStates,
  playMsOf,
  primaryAnim,
  reactionAnims,
  statePriority,
  type PackManifest,
  type PackMotion,
  type PAnim,
  type PBox,
  type PIdleItem,
} from '@shared/petPack';
import type { PackLook } from '../kinds';
import type { LoadedPack, SAnim } from './packs';
import { levelState, levelTier, listenSignals, unlistenSignals } from './live';

/** What "the agent works" animations do: play all the time, play in short bursts, or stay still. */
export const WorkMode = { FULL: 0, CALM: 1, STILL: 2 } as const;

/** The contentBox is this many body radii tall at size 1 (2.2 r: as big as the code-drawn pets, ~53 dp). */
export const BODY_R = 2.2;

const FADE_MS = 180;
const TIER_HOLD = 5000;
const CALM_FIRST = 4000;
const CALM_BURST = 2200;
const CALM_GAP_MIN = 8000;
const CALM_GAP_MAX = 14000;

const { abs, max, min, round } = Math;
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);
const nowMs = () => performance.now();
const randomOf = <X>(list: readonly X[]): X | null => (list.length ? list[Math.floor(Math.random() * list.length)] : null);
const randomBetween = (lo: number, hi: number) => lo + Math.random() * (hi - lo);
const orElse = <X>(list: X[], f: () => X[]): X[] => (list.length ? list : f());
const one = <X>(x: X | null | undefined): X[] => (x ? [x] : []);

/** The pack's colour look plus the user's hue / saturation / brightness as a canvas filter, or null (as it is). */
export function lookFilter(m: PackManifest, look: PackLook): string | null {
  const base = m.ext.looks[look.look - 1];
  const hue = (base?.hue ?? 0) + look.hue;
  const sat = (base?.sat ?? 1) * look.sat;
  const bright = (base?.bright ?? 0) + look.bright;
  const contrast = base?.contrast ?? 1;
  if (hue === 0 && sat === 1 && bright === 0 && contrast === 1) return null;
  const parts: string[] = [];
  if (sat !== 1) parts.push(`saturate(${sat})`);
  if (hue !== 0) parts.push(`hue-rotate(${hue}deg)`);
  // the app adds brightness (v × contrast + (1 − contrast) / 2 + bright); CSS only multiplies, so a contrast and a
  // brightness step in the order that never clips in between give the same line
  if (contrast !== 1 || bright !== 0) {
    if (bright >= 0) {
      const mul = 1 + 2 * bright;
      parts.push(`contrast(${contrast / mul})`, `brightness(${mul})`);
    } else {
      const c2 = contrast - 2 * bright;
      parts.push(`brightness(${contrast / c2})`, `contrast(${c2})`);
    }
  }
  return parts.join(' ');
}

export class SpritePetArt extends PetArt {
  readonly pack: LoadedPack;
  readonly m: PackManifest;
  private readonly look: PackLook;
  private readonly workMode: number;
  private readonly motion: PackMotion;
  /** Body radius → art px: the contentBox is BODY_R radii tall (× the pack's and the user's size). */
  readonly k: number;
  /** Where the feet line sits below the body center (px): on the ground shadow. */
  private readonly feet: number;
  readonly face: FaceSpec;
  private readonly filter: string | null;
  /** Whole pixels (pixel art): no smoothing. */
  private readonly crisp: boolean;
  /** How far from the body center anything of it may be drawn (px, any tilt or spin): the overlay's repaint box. */
  readonly reach: number;

  private readonly idle: PAnim;
  private readonly dragAnim: PAnim | null;
  private readonly pool: PIdleItem[];
  private readonly poolWeight: number;

  // ---- the player
  private sim: PetSim | null = null;
  private readonly poke = () => this.sim?.poke();

  // the state
  private shown: string = PackStates.IDLE;
  private shownAt = 0;
  private tier = 1;
  private lowerTierSince = 0;
  private oneOff: string | null = null;
  private oneOffAt = 0;
  private stateAnim: string | null = null;
  private stateStart = 0;
  private intro: string | null = null;
  private introUntil = 0;
  // calm bursts while busy / asleep
  private burstUntil = 0;
  private nextBurst = 0;
  // a reaction on top (tap, tickle, a trick, a mood...)
  private react: string | null = null;
  private reactStart = 0;
  private reactUntil = 0;
  // a forced state / animation (pet_play, Try it)
  private forced: string | null = null;
  private forcedState: string | null = null;
  private forcedStart = 0;
  private forcedUntil = 0;
  // what the body does
  private roaming = false;
  private roamStart = 0;
  private lastTrick: Trick = 'NONE';
  private lastMood: Mood = 'NORMAL';
  private held = false;
  private heldStart = 0;

  // what is drawn
  private curAnim: SAnim | null = null;
  private curFrame = -1;
  private curMirror = false;
  private drawAnim: SAnim | null = null;
  private drawIdx = 0;
  private drawMirror = false;
  private fadeAnim: SAnim | null = null;
  private fadeIdx = 0;
  private fadeMirror = false;
  private fadeStart = 0;
  private wakeIn = Number.POSITIVE_INFINITY;

  constructor(d: number, pack: LoadedPack, look: PackLook, workMode: number) {
    super(d);
    const m = pack.manifest;
    this.pack = pack;
    this.m = m;
    this.look = look;
    this.workMode = workMode;
    this.idle = idleAnim(m);
    this.motion = m.ext.motion ?? this.autoMotion();
    const mo = this.motion;
    this.bobScale = mo.bob;
    this.breatheScale = mo.breathe;
    this.squashScale = mo.squash;
    this.tiltScale = mo.tilt;
    this.spinScale = mo.spin ? 1 : 0;
    this.shadowAlpha = mo.shadow;
    this.proceduralIdle = mo.bob > 0 || mo.breathe > 0;
    this.ownSleepFx = !!m.states.get(PackStates.SLEEPING)?.length;

    const raw = ((BODY_R * this.r * (m.ext.motion?.size ?? 1)) / m.contentBox.h) * look.size;
    // 1× pixel art keeps whole pixels (each art px a whole number of px)
    this.k = m.pixelArt && pack.sheetUnit <= 1.001 ? max(1, round(raw)) : raw;
    this.crisp = m.pixelArt;
    this.feet = 1.22 * this.r;
    const cb = m.contentBox;
    this.face = new FaceSpec({
      mouthY: (this.feet + (cb.y + cb.h * 0.42 - m.baseline) * this.k) / this.r,
      headTop: (this.feet + (cb.y - m.baseline) * this.k) / this.r,
    });
    this.badgeX = clamp(((boxRight(cb) - m.anchorX) * this.k) / this.r, 0.3, 3);
    this.badgeY = this.face.headTop + 0.15;
    this.filter = lookFilter(m, look);

    this.dragAnim = reactionAnims(m, 'drag')[0] ?? null;
    this.pool = m.idlePool;
    this.poolWeight = this.pool.reduce((s, it) => s + it.weight, 0);

    // every corner any animation can reach, mirrored or not, turned any way and squashed a bit
    let far = this.r * 1.6;
    for (const a of m.animations.values()) {
      const l = (a.box.x - m.anchorX) * this.k;
      const rr = (boxRight(a.box) - m.anchorX) * this.k;
      const t = this.feet + (a.box.y - m.baseline) * this.k;
      const b = this.feet + (boxBottom(a.box) - m.baseline) * this.k;
      far = max(far, Math.hypot(max(abs(l), abs(rr)), max(abs(t), abs(b))));
    }
    this.reach = far * 1.4 + 4 * d;
  }

  private autoMotion(): PackMotion {
    // one picture (an AI-made or single-image pet): AntiGem's own body motion brings it to life
    const single = (this.pack.anims.get(this.idle.name)?.frames.length ?? 1) <= 1;
    return single
      ? { bob: 1, breathe: 1, squash: 1, tilt: 1, spin: true, shadow: 1, size: 1 }
      : { bob: 0, breathe: 0, squash: 0.5, tilt: 0.7, spin: false, shadow: 0, size: 1 };
  }

  private speed() {
    return clamp(this.look.speed, 0.25, 4);
  }

  // ---------------------------------------------------------------------------------------------- PetSim hooks

  override attach(s: PetSim) {
    if (this.sim === s) return;
    if (this.sim) unlistenSignals(this.poke);
    this.sim = s;
    listenSignals(this.poke);
    const now = nowMs();
    this.shownAt = now;
    this.stateStart = now;
    this.stateAnim = this.idle.name;
  }

  override detach(s: PetSim) {
    if (this.sim !== s) return;
    unlistenSignals(this.poke);
    this.sim = null;
  }

  override quietTrick(t: Trick): boolean {
    return !this.proceduralIdle && (t === 'LOOK_AROUND' || t === 'YAWN' || t === 'WAVE' || t === 'SPECIAL' || (t === 'SPIN' && !this.motion.spin));
  }

  override needsFrames(): boolean {
    return this.fadeAnim !== null && nowMs() - this.fadeStart < FADE_MS;
  }

  override msUntilChange(_s: PetSim): number {
    return this.wakeIn;
  }

  /** Packs draw their own working look; only a pack without one gets AntiGem's sparkles. */
  override workTick(s: PetSim) {
    if (!this.m.states.get(PackStates.THINKING)?.length && !this.m.states.get(PackStates.WORKING)?.length) super.workTick(s);
  }

  override celebrate(_s: PetSim) {}

  override onCue(s: PetSim, cue: number) {
    const now = nowMs();
    const m = this.m;
    switch (cue) {
      case PetArt.CUE_PRESS:
        break; // the app warms the tap and drag pictures here: every sheet is already decoded in a browser
      case PetArt.CUE_TAP:
        this.reactWith(orElse(reactionAnims(m, s.touchSide < 0 ? 'tapLeft' : 'tapRight'), () => [...reactionAnims(m, 'tapRight'), ...reactionAnims(m, 'tapLeft')]), now);
        break;
      case PetArt.CUE_TICKLE:
      case PetArt.CUE_DOUBLE:
        this.reactWith(orElse(reactionAnims(m, 'tickle'), () => moveAnims(m, 'happy')), now);
        break;
      case PetArt.CUE_ANNOYED:
        this.reactWith(
          orElse(moveAnims(m, 'angry'), () => orElse(reactionAnims(m, 'annoyed'), () => one(primaryAnim(m, PackStates.ERROR)))),
          now,
          1600,
        );
        break;
      case PetArt.CUE_DIZZY:
        this.reactWith(orElse(moveAnims(m, 'dizzy'), () => one(primaryAnim(m, PackStates.ERROR))), now, 1600);
        break;
      case PetArt.CUE_DONE:
        this.startOneOff(PackStates.ATTENTION, now);
        break;
      case PetArt.CUE_FAILED:
        this.startOneOff(PackStates.ERROR, now);
        break;
      case PetArt.CUE_WAKE:
        this.startOneOff(PackStates.WAKING, now);
        break;
    }
    this.wakeIn = 0;
  }

  override onRemote(s: PetSim, what: string, ms: number): boolean {
    const now = nowMs();
    const w = what.trim();
    const m = this.m;
    if ((PackStates.ALL as readonly string[]).includes(w)) {
      this.forcedState = w;
      this.forced = null;
    } else if (m.animations.has(w)) {
      this.forced = w;
      this.forcedState = null;
    } else if ((PackStates.REACTIONS as readonly string[]).includes(w) && reactionAnims(m, w).length) {
      this.forced = randomOf(reactionAnims(m, w))!.name;
      this.forcedState = null;
    } else if ((PackStates.MOVES as readonly string[]).includes(w) && moveAnims(m, w).length) {
      this.forced = randomOf(moveAnims(m, w))!.name;
      this.forcedState = null;
    } else return false;
    this.forcedStart = now;
    this.forcedUntil = now + ms;
    s.poke();
    return true;
  }

  private startOneOff(state: string, now: number) {
    // a lower one-off doesn't cut a higher one short
    const cur = this.oneOff;
    if (cur !== null && statePriority(cur) > statePriority(state) && now - this.oneOffAt < this.oneOffLength(cur)) return;
    this.oneOff = state;
    this.oneOffAt = now;
  }

  private oneOffLength(state: string): number {
    const m = this.m;
    if (state === PackStates.WAKING) {
      if (m.wakeMs !== null) return m.wakeMs;
      const a = primaryAnim(m, PackStates.WAKING);
      return a ? clamp(playMsOf(m, a), 400, 6000) : 1500;
    }
    return autoReturnOf(m, state) ?? max(minDisplayOf(m, state), 3000);
  }

  private reactWith(options: PAnim[], now: number, minMs = 0) {
    const a = randomOf(options);
    if (!a) return;
    this.react = a.name;
    this.reactStart = now;
    this.reactUntil = now + max(minMs, playMsOf(this.m, a) / this.speed());
  }

  /** Every simulation step: pick the picture. Allocation-free. */
  override afterStep(s: PetSim) {
    if (this.sim !== s) this.attach(s);
    const now = nowMs();
    const m = this.m;
    let wake = Number.POSITIVE_INFINITY;

    // --- what the body does (tricks and moods the code-drawn pets show with their face) ---
    if (s.trick !== this.lastTrick) {
      const t = s.trick;
      this.lastTrick = t;
      if (t !== 'NONE' && t !== 'WANDER') this.trickPicture(s, t, now);
    }
    const mood = s.mood();
    if (mood !== this.lastMood) {
      this.lastMood = mood;
      if (this.react === null || now >= this.reactUntil) {
        if (mood === 'LOVE') this.reactWith(moveAnims(m, 'love'), now);
        else if (mood === 'SURPRISED') this.reactWith(moveAnims(m, 'surprised'), now);
        else if (mood === 'HAPPY' && s.trick === 'NONE') this.reactWith(moveAnims(m, 'happy'), now);
      }
    }
    if (s.held !== this.held) {
      this.held = s.held;
      this.heldStart = now;
    }
    const moving = !s.held && (s.trick === 'WANDER' || abs(s.vx) > 30 * s.d);
    if (moving !== this.roaming) {
      this.roaming = moving;
      this.roamStart = now;
    }

    // --- the state (dsh-Go's reduction) ---
    const level = levelState(s);
    const lt = levelTier(level);
    if (lt >= this.tier) {
      this.tier = lt;
      this.lowerTierSince = 0;
    } else if (this.lowerTierSince === 0) {
      this.lowerTierSince = now;
    } else if (now - this.lowerTierSince >= TIER_HOLD) {
      this.tier = lt;
      this.lowerTierSince = 0;
    }
    if (this.lowerTierSince !== 0) wake = min(wake, this.lowerTierSince + TIER_HOLD);

    let state = level;
    const o = this.oneOff;
    if (o !== null) {
      const age = now - this.oneOffAt;
      const end = this.oneOffLength(o);
      if (age >= end) this.oneOff = null;
      else if (statePriority(level) > statePriority(o) && age >= minDisplayOf(m, o)) this.oneOff = null;
      else {
        state = o;
        wake = min(wake, this.oneOffAt + end);
      }
    }
    // a level state stays its minimum time before a lower one takes over (a blink of "waiting" still shows)
    if (state !== this.shown && statePriority(state) < statePriority(this.shown) && !isOneOffState(this.shown)) {
      const hold = this.shownAt + minDisplayOf(m, this.shown);
      if (now < hold) {
        state = this.shown;
        wake = min(wake, hold);
      }
    }
    if (this.forcedState !== null) {
      if (now < this.forcedUntil) state = this.forcedState;
      else this.forcedState = null;
    }
    if (state !== this.shown) {
      this.shown = state;
      this.shownAt = now;
    }
    const wantAnim = this.animForState(state, this.tier);
    if (wantAnim.name !== this.stateAnim) {
      this.stateAnim = wantAnim.name;
      this.stateStart = now;
      this.intro = null;
      // an intro clip (dsh-Go's bonus: chance 1 = always) before the state's own loop
      if (state !== PackStates.IDLE) {
        const b = m.bonus.get(state);
        const variants = (m.states.get(state) ?? []).slice(1);
        const pick =
          b && Math.random() < b.chance ? randomOf(b.anims) : !b && variants.length && Math.floor(Math.random() * 3) === 0 ? randomOf(variants) : null;
        const ia = packAnim(m, pick);
        if (ia) {
          this.intro = ia.name;
          this.introUntil = now + playMsOf(m, ia) / this.speed();
        }
      }
      this.burstUntil = now + CALM_FIRST;
      this.nextBurst = this.burstUntil + randomBetween(CALM_GAP_MIN, CALM_GAP_MAX);
    }

    // --- choose what plays now: forced > held > reaction > roam > intro > state ---
    let name: string | null = null;
    let start = 0;
    let frozen = false;
    let mirror = this.look.mirror;

    if (this.forced !== null && now < this.forcedUntil) {
      name = this.forced;
      start = this.forcedStart;
      wake = min(wake, this.forcedUntil);
    } else if (this.forced !== null) this.forced = null;
    if (name === null && this.held && this.dragAnim) {
      name = this.dragAnim.name;
      start = this.heldStart;
    }
    if (name === null && this.react !== null) {
      if (now < this.reactUntil) {
        name = this.react;
        start = this.reactStart;
        wake = min(wake, this.reactUntil);
      } else this.react = null;
    }
    if (name === null && this.roaming && state === PackStates.IDLE) {
      const roam = packAnim(m, m.roamAnim);
      if (roam) {
        name = roam.name;
        start = this.roamStart;
        const right = s.vx > 0;
        // the art faces roamFaces: turned toward where it walks
        mirror = mirror !== (m.roamFaces === 'left' ? right : m.roamFaces === 'right' ? !right : false);
      }
    }
    if (name === null && this.intro !== null) {
      if (now < this.introUntil) {
        name = this.intro;
        start = this.stateStart;
        wake = min(wake, this.introUntil);
      } else {
        this.intro = null;
        this.stateStart = this.introUntil; // the loop starts from its first frame when the intro ends
      }
    }
    if (name === null) {
      name = this.stateAnim ?? this.idle.name;
      start = this.stateStart;
      if (state === PackStates.IDLE || state === PackStates.WAKING || state === PackStates.ATTENTION || state === PackStates.ERROR) {
        // idle: lively right after a touch (the user's "goes still after"), then a still frame
        if (state === PackStates.IDLE && s.idleTime > s.tuning.restAfterS) frozen = true;
      } else {
        const mode = state === PackStates.SLEEPING && this.workMode === WorkMode.FULL ? WorkMode.CALM : this.workMode;
        if (mode === WorkMode.STILL) frozen = true;
        else if (mode === WorkMode.CALM) {
          if (now >= this.burstUntil) {
            if (now >= this.nextBurst) {
              // a burst: whole loops, about 2–3 s, back to the first frame
              const tot = this.pack.anims.get(this.stateAnim ?? this.idle.name)?.totalMs;
              const loop = tot !== undefined ? max(1, tot / this.speed()) : 2000;
              const loops = max(1, Math.ceil(CALM_BURST / loop));
              this.stateStart = now;
              start = now;
              this.burstUntil = now + min(loops * loop, 6000);
              this.nextBurst = this.burstUntil + randomBetween(CALM_GAP_MIN, CALM_GAP_MAX);
              wake = min(wake, this.burstUntil);
            } else {
              frozen = true;
              wake = min(wake, this.nextBurst);
            }
          } else wake = min(wake, this.burstUntil);
        }
      }
    }

    // --- the frame of that animation now ---
    const anim = this.pack.anims.get(name) ?? this.pack.anims.get(this.idle.name);
    if (!anim) return;
    let fi = 0;
    if (!frozen && !anim.still) {
      const sp = this.speed();
      const elapsed = max(0, now - start) * sp;
      const total = max(1, anim.totalMs);
      if (!anim.loop && elapsed >= total) fi = anim.frames.length - 1;
      else {
        let t = anim.loop ? elapsed % total : elapsed;
        let i = 0;
        while (i < anim.frames.length - 1 && t >= anim.frames[i].ms) {
          t -= anim.frames[i].ms;
          i++;
        }
        fi = i;
        const untilNext = max(1, (anim.frames[i].ms - t) / sp);
        if (anim.loop || i < anim.frames.length - 1) wake = min(wake, now + untilNext);
      }
    }
    if (anim !== this.curAnim || fi !== this.curFrame || mirror !== this.curMirror) {
      const animChanged = anim !== this.curAnim;
      const frameChanged = animChanged || fi !== this.curFrame;
      this.curAnim = anim;
      this.curFrame = fi;
      this.curMirror = mirror;
      // crossfade smooth art between animations (pixel art cuts: a blend smears its edges)
      if (animChanged && !m.pixelArt && this.drawAnim !== null && this.drawAnim.name !== anim.name) {
        this.fadeAnim = this.drawAnim;
        this.fadeIdx = this.drawIdx;
        this.fadeMirror = this.drawMirror;
        this.fadeStart = now;
      }
      this.drawAnim = anim;
      this.drawIdx = fi;
      this.drawMirror = mirror;
      if (frameChanged) this.fireEvents(s, anim.name, anim.frames[fi].orig);
    }
    if (this.fadeAnim !== null && now - this.fadeStart >= FADE_MS) this.fadeAnim = null;
    this.wakeIn = wake === Number.POSITIVE_INFINITY ? Number.POSITIVE_INFINITY : max(0, wake - now);
  }

  /** The state's animation: its tier's, then its own, then a related state's (PackStates.FALLBACK), then idle. */
  private animForState(state: string, tier: number): PAnim {
    const m = this.m;
    const own = animForTier(m, state, tier);
    if (own) return own;
    for (const alt of PackStates.FALLBACK[state] ?? []) {
      const a = animForTier(m, alt, tier);
      if (a) return a;
    }
    return this.idle;
  }

  private trickPicture(s: PetSim, t: Trick, now: number) {
    const m = this.m;
    let options: PAnim[] = [];
    switch (t) {
      case 'DANCE':
        options = orElse(moveAnims(m, 'dance'), () => one(primaryAnim(m, PackStates.JUGGLING) ?? primaryAnim(m, PackStates.ATTENTION)));
        break;
      case 'SPECIAL':
        options = orElse(one(packAnim(m, m.ext.specialAnim)), () =>
          orElse(moveAnims(m, 'special'), () => orElse(reactionAnims(m, 'tickle'), () => one(primaryAnim(m, PackStates.ATTENTION)))),
        );
        break;
      case 'EAT':
        options = orElse(moveAnims(m, 'eat'), () => one(primaryAnim(m, PackStates.ATTENTION)));
        break;
      case 'SPIN':
        options = orElse(moveAnims(m, 'spin'), () => reactionAnims(m, 'tickle'));
        break;
      case 'WAVE':
        options = moveAnims(m, 'wave');
        break;
      case 'HOP':
        options = moveAnims(m, 'hop');
        break;
      case 'YAWN':
        options = moveAnims(m, 'yawn');
        break;
      case 'LOOK_AROUND':
        options = moveAnims(m, 'look');
        break;
    }
    if (options.length) {
      this.reactWith(options, now, s.trickDur * 1000);
      return;
    }
    // no picture of its own: one of the pack's idle extras (dsh-Go's idle pool)
    if ((t === 'WAVE' || t === 'HOP' || t === 'YAWN' || t === 'LOOK_AROUND') && this.poolWeight > 0 && s.trick !== 'NONE') {
      let r = Math.floor(Math.random() * this.poolWeight);
      for (const item of this.pool) {
        if (r < item.weight) {
          const a = packAnim(m, item.anim);
          if (!a) return;
          this.react = a.name;
          this.reactStart = now;
          this.reactUntil = now + item.ms / this.speed();
          return;
        }
        r -= item.weight;
      }
    }
  }

  private fireEvents(s: PetSim, anim: string, orig: number) {
    const list = this.m.ext.events[anim];
    if (!list) return;
    for (const e of list) {
      if (e.frame !== orig) continue;
      if (e.fx === 'hearts') s.burst(P_HEART, e.count);
      else if (e.fx === 'sparkles' || e.fx === 'stars') s.burst(P_SPARKLE, e.count);
      else if (e.fx === 'z') s.spawn(P_Z, s.x + this.r * 0.55, s.y + this.face.headTop * this.r);
      if (e.haptic === 'light') s.light();
      else if (e.haptic === 'strong') s.strong();
      if (e.say) s.say(e.say, 2);
    }
  }

  // ---------------------------------------------------------------------------------------------- drawing

  override drawCharacter(ds: DrawScope, _s: PetSim, _mood: Mood) {
    const fade = this.fadeAnim;
    const cur = this.drawAnim;
    if (fade && cur) {
      // old × (1 − t) plus new × t in one layer: a true crossfade, the body never turns see-through
      const t = clamp((nowMs() - this.fadeStart) / FADE_MS, 0, 1);
      const a = this.rectOf(fade.anim.box, this.fadeMirror);
      const b = this.rectOf(cur.anim.box, this.drawMirror);
      const bounds = { left: min(a[0], b[0]) - 2, top: min(a[1], b[1]) - 2, right: max(a[2], b[2]) + 2, bottom: max(a[3], b[3]) + 2 };
      ds.withLayer(0.999, bounds, () => {
        this.blit(ds, fade, this.fadeIdx, this.fadeMirror, 1 - t, 'source-over');
        this.blit(ds, cur, this.drawIdx, this.drawMirror, t, 'lighter');
      });
    } else if (cur) this.blit(ds, cur, this.drawIdx, this.drawMirror, 1, 'source-over');
  }

  private blit(ds: DrawScope, a: SAnim, fi: number, mirror: boolean, alpha: number, op: GlobalCompositeOperation) {
    if (alpha <= 0.01) return;
    const f = a.frames[fi];
    if (!f) return;
    const pa = a.anim;
    const m = this.m;
    const k = this.k;
    const left = round((pa.box.x - m.anchorX) * k);
    const top = round(this.feet + (pa.box.y - m.baseline) * k);
    const w = max(1, round(pa.box.w * k));
    const h = max(1, round(pa.box.h * k));
    const ctx = ds.ctx;
    ctx.save();
    if (mirror) ctx.scale(-1, 1);
    ctx.globalAlpha *= alpha;
    ctx.globalCompositeOperation = op;
    if (this.filter) ctx.filter = this.filter;
    ctx.imageSmoothingEnabled = !this.crisp;
    if (!this.crisp) ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(a.img, f.sx, f.sy, pa.frameW, pa.frameH, left, top, w, h);
    ctx.restore();
  }

  override drawTreat(ds: DrawScope) {
    // drawn 10× bigger and scaled down: a 1.7 px font would be rasterized blurry
    const ctx = ds.ctx;
    ctx.save();
    ctx.scale(0.1, 0.1);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'alphabetic';
    ctx.font = '17px system-ui, sans-serif';
    ctx.fillText(this.m.ext.treat, 0, 6);
    ctx.restore();
  }

  // ---------------------------------------------------------------------------------------------- window and touch

  /** [l, t, r, b] px around the body center of [b] (art px), mirrored around the anchor when [mirror]. */
  private rectOf(b: PBox, mirror: boolean, out: number[] = [0, 0, 0, 0]): number[] {
    const m = this.m;
    let l = (b.x - m.anchorX) * this.k;
    let r = (boxRight(b) - m.anchorX) * this.k;
    if (mirror) {
      const t = -l;
      l = -r;
      r = t;
    }
    out[0] = l;
    out[1] = this.feet + (b.y - m.baseline) * this.k;
    out[2] = r;
    out[3] = this.feet + (boxBottom(b) - m.baseline) * this.k;
    return out;
  }

  private readonly tmp = [0, 0, 0, 0];

  /**
   * Where touches count, px around the body center ([l, t, r, b]): the body at rest plus where the picture now
   * reaches, a little padding around (the app's hitFrame).
   */
  hitFrame(_s: PetSim, out: number[]) {
    this.rectOf(this.m.contentBox, this.look.mirror, out);
    this.rectOf(hitBoxFor(this.m, this.drawAnim?.anim ?? null), this.drawMirror, this.tmp);
    out[0] = min(out[0], this.tmp[0]);
    out[1] = min(out[1], this.tmp[1]);
    out[2] = max(out[2], this.tmp[2]);
    out[3] = max(out[3], this.tmp[3]);
    const pad = 0.15 * this.r;
    out[0] -= pad;
    out[1] -= pad;
    out[2] += pad;
    out[3] += pad;
  }

  /** What it shows now (the dev gallery's label): the state and the animation. */
  debugState(): { state: string; anim: string | null } {
    return { state: this.shown, anim: this.drawAnim?.name ?? null };
  }
}
