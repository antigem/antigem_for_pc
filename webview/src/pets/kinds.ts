// Every pet, its looks and the user's Settings → Pets choices: port of the app's ui/components/pet/PetKinds.kt
// (PetKind, PetLook, PetPower, PetSettings with the same JSON as the phone's pet_settings_json, createPetArt, PetLines,
// the menu labels) and the picture-pet parts of it (PackLook, createArtFor / createPackArt, packLines). Texts are the
// app's English ones (texts.ts, generated from en.json).
import type { PetArt } from './art';
import { SpritePetArt } from './pack/spriteArt';
import { loadedPack, packInfo, requestPack } from './pack/packs';
import { NEVER_S, type PetTuning } from './sim';
import { T, fmt } from './texts';
import { GemmyArt } from './kinds/gemmy';
import { KitsuArt } from './kinds/kitsu';
import { FrostArt } from './kinds/frost';
import { BeepArt } from './kinds/beep';
import { MochiArt } from './kinds/mochi';
import { CinderArt } from './kinds/cinder';
import { MistArt } from './kinds/mist';
import { LotlArt } from './kinds/lotl';

const FM = T.floatingMascot;
const P = T.pets;

export type PetKindId = 'gemmy' | 'kitsu' | 'frost' | 'beep' | 'mochi' | 'cinder' | 'mist' | 'lotl' | 'pack';

/** One pet: [id] is what Settings saves; [emoji] follows its name in "I'm …!", [treatEmoji] is on the menu's Treat chip. */
export interface PetKind {
  id: PetKindId;
  emoji: string;
  treatEmoji: string;
  specialEmoji: string;
  displayName: string;
  /** A few words under the name in the pet grid. */
  tag: string;
  /** What it is and does (the pet's own settings page). */
  about: string;
  /** The color sets (palette index = position); each pet's art has the same count. */
  lookNames: string[];
  /** The pet's one extra choice (tail count, axe, bell), or null. */
  optionLabel: string | null;
  optionValues: string[];
  defaultOption: number;
}

const L = P.looks;
const kind = (k: PetKind) => k;

export const PET_KINDS: Record<PetKindId, PetKind> = {
  gemmy: kind({ id: 'gemmy', emoji: '💜', treatEmoji: '⭐', specialEmoji: '✨', displayName: P.gemmy.name, tag: P.gemmy.tag, about: P.gemmy.about, lookNames: [L.classic, L.mint, L.sunset, L.midnight], optionLabel: null, optionValues: [], defaultOption: 0 }),
  kitsu: kind({ id: 'kitsu', emoji: '🦊', treatEmoji: '🍣', specialEmoji: '🔥', displayName: P.kitsu.name, tag: P.kitsu.tag, about: P.kitsu.about, lookNames: [L.amber, L.snow, L.spirit, L.shadow], optionLabel: P.kitsu.option, optionValues: ['1', '3', '5', '7', '9'], defaultOption: 4 }),
  frost: kind({ id: 'frost', emoji: '🐻‍❄️', treatEmoji: '🐟', specialEmoji: '🪓', displayName: P.frost.name, tag: P.frost.tag, about: P.frost.about, lookNames: [L.polar, L.arctic, L.honey, L.cocoa], optionLabel: P.frost.option, optionValues: ['On', 'Off'], defaultOption: 0 }),
  beep: kind({ id: 'beep', emoji: '🤖', treatEmoji: '🔋', specialEmoji: '📡', displayName: P.beep.name, tag: P.beep.tag, about: P.beep.about, lookNames: [L.silver, L.retro, L.rose, L.gold], optionLabel: null, optionValues: [], defaultOption: 0 }),
  mochi: kind({ id: 'mochi', emoji: '🐱', treatEmoji: '🥛', specialEmoji: '😽', displayName: P.mochi.name, tag: P.mochi.tag, about: P.mochi.about, lookNames: [L.snow, L.ginger, L.tuxedo, L.tabby], optionLabel: P.mochi.option, optionValues: ['On', 'Off'], defaultOption: 0 }),
  cinder: kind({ id: 'cinder', emoji: '🐉', treatEmoji: '🌶️', specialEmoji: '🔥', displayName: P.cinder.name, tag: P.cinder.tag, about: P.cinder.about, lookNames: [L.ember, L.jade, L.sapphire, L.amethyst], optionLabel: null, optionValues: [], defaultOption: 0 }),
  mist: kind({ id: 'mist', emoji: '👻', treatEmoji: '🍬', specialEmoji: '🌫️', displayName: P.mist.name, tag: P.mist.tag, about: P.mist.about, lookNames: [L.classic, L.mint, L.lilac, L.pumpkin], optionLabel: null, optionValues: [], defaultOption: 0 }),
  lotl: kind({ id: 'lotl', emoji: '🦎', treatEmoji: '🦐', specialEmoji: '🫧', displayName: P.lotl.name, tag: P.lotl.tag, about: P.lotl.about, lookNames: [L.pink, L.wild, L.gold, L.blue], optionLabel: null, optionValues: [], defaultOption: 0 }),
  // a picture pet from a pet pack (Phase 7c); its name, treat and move come from the pack
  pack: kind({ id: 'pack', emoji: '🐾', treatEmoji: '🍪', specialEmoji: '✨', displayName: P.packs.kindName, tag: P.packs.kindTag, about: P.packs.kindAbout, lookNames: [], optionLabel: null, optionValues: [], defaultOption: 0 }),
};

/** The code-drawn pets (the gallery), in the app's order. */
export const DRAWN_KINDS: PetKind[] = (['gemmy', 'kitsu', 'frost', 'beep', 'mochi', 'cinder', 'mist', 'lotl'] as const).map((id) => PET_KINDS[id]);

export const kindOf = (id: string | null | undefined): PetKind => PET_KINDS[id as PetKindId] ?? PET_KINDS.gemmy;

/** The signature move's name on the menu and in Settings. */
export function specialLabel(k: PetKind, look: PetLook): string {
  switch (k.id) {
    case 'frost':
      return lookOption(look, k) === 0 ? P.frost.special : P.frost.specialNoAxe;
    case 'pack':
      return P.packs.special;
    default:
      return P[k.id].special;
  }
}

/** One pet's look: color set, its extra option (-1 = the pet's default) and a nickname ("" = its own name). */
export interface PetLook {
  palette: number;
  option: number;
  nickname: string;
}
export const DEFAULT_LOOK: PetLook = { palette: 0, option: -1, nickname: '' };
export const lookOption = (l: PetLook, k: PetKind) => (l.option >= 0 && l.option < k.optionValues.length ? l.option : k.defaultOption);
export const lookName = (l: PetLook, k: PetKind) => l.nickname.trim() || k.displayName;

/** Ready-made battery / smoothness settings: still after [restAfter] s (0 = never), hover and moving frame rates. */
export type PetPowerId = 'SAVER' | 'BALANCED' | 'LIVELY' | 'ALWAYS';
export const PET_POWER: Record<PetPowerId, { restAfter: number; idleFps: number; moveFps: number }> = {
  SAVER: { restAfter: 2, idleFps: 20, moveFps: 30 },
  BALANCED: { restAfter: 5, idleFps: 30, moveFps: 0 },
  LIVELY: { restAfter: 15, idleFps: 30, moveFps: 0 },
  ALWAYS: { restAfter: 0, idleFps: 30, moveFps: 0 },
};

/**
 * Settings → Pets, saved as one JSON text (uiPrefs.petSettings) in the phone's format, so the same JSON works in both.
 * restAfterS / sleepAfterS 0 = never; moveFps 0 = every screen frame; activity 0 off … 3 often. Phone-only values
 * (haptics, hide while typing, over other apps) are kept as they are.
 */
export interface PetSettings {
  kind: PetKindId;
  size: number;
  opacity: number;
  activity: number;
  wander: boolean;
  sleepAfterS: number;
  speech: boolean;
  bubbleTime: number;
  agentReact: boolean;
  haptics: boolean;
  effects: boolean;
  hideWithKeyboard: boolean;
  restAfterS: number;
  idleFps: number;
  moveFps: number;
  outside: boolean;
  outsideWhen: number;
  outsideDoubleTap: number;
  looks: Partial<Record<PetKindId, PetLook>>;
  /** The picture pet shown when kind is 'pack' (Phase 7c). */
  packId: string;
  /** Each picture pet's own look, kept as the phone wrote it. */
  packLooks: Record<string, unknown>;
  /** Picture pets while an agent works: 0 full, 1 calm, 2 still. */
  workAnim: number;
}

export const DEFAULT_PET_SETTINGS: PetSettings = {
  kind: 'gemmy',
  size: 1,
  opacity: 1,
  activity: 2,
  wander: true,
  sleepAfterS: 50,
  speech: true,
  bubbleTime: 1,
  agentReact: true,
  haptics: true,
  effects: true,
  hideWithKeyboard: false,
  restAfterS: 5,
  idleFps: 30,
  moveFps: 0,
  outside: false,
  outsideWhen: 0,
  outsideDoubleTap: 0,
  looks: {},
  packId: '',
  packLooks: {},
  workAnim: 1,
};

export const PET_SIZES: [number, number] = [0.6, 1.6];
export const PET_OPACITIES: [number, number] = [0.35, 1];
export const REST_AFTER = [2, 5, 10, 15, 30, 60, 0];
export const SLEEP_AFTER = [30, 50, 120, 300, 0];
export const IDLE_FPS = [15, 20, 30, 60];
export const MOVE_FPS = [30, 60, 0];

export const petLook = (s: PetSettings, k: PetKindId = s.kind): PetLook => s.looks[k] ?? DEFAULT_LOOK;
export const withLook = (s: PetSettings, k: PetKindId, l: PetLook): PetSettings => ({ ...s, looks: { ...s.looks, [k]: l } });
/** The preset these values match, or null (custom). */
export const petPower = (s: PetSettings): PetPowerId | null =>
  (Object.keys(PET_POWER) as PetPowerId[]).find((p) => PET_POWER[p].restAfter === s.restAfterS && PET_POWER[p].idleFps === s.idleFps && PET_POWER[p].moveFps === s.moveFps) ?? null;
export const withPower = (s: PetSettings, p: PetPowerId): PetSettings => ({ ...s, restAfterS: PET_POWER[p].restAfter, idleFps: PET_POWER[p].idleFps, moveFps: PET_POWER[p].moveFps });
/** The pet's name as shown (nickname, the pack's name, or the pet's own). */
export const petDisplayName = (s: PetSettings) =>
  s.kind === 'pack' ? packLook(s).nickname.trim() || packInfo(s.packId)?.name || P.packs.kindName : lookName(petLook(s), kindOf(s.kind));

/** The user's choices for one picture pet (Settings → Pets → its page): the phone's PackLook. */
export interface PackLook {
  /** 0 = the pictures as they are, 1… = the pack's own looks. */
  look: number;
  /** Extra colour on top: hue turn (degrees), saturation (×), brightness (−0.5…0.5). */
  hue: number;
  sat: number;
  bright: number;
  /** Animation speed (×). */
  speed: number;
  /** Faces the other way. */
  mirror: boolean;
  /** Body size on top of the pet size (×). */
  size: number;
  nickname: string;
}
export const DEFAULT_PACK_LOOK: PackLook = { look: 0, hue: 0, sat: 1, bright: 0, speed: 1, mirror: false, size: 1, nickname: '' };
export const packLookCustomColor = (l: PackLook) => l.hue !== 0 || l.sat !== 1 || l.bright !== 0;

/** Picture pet [id]'s look, read from packLooks as the phone writes it ({l, h, s, b, sp, m, z, n}). */
export function packLook(s: PetSettings, id: string = s.packId): PackLook {
  const l = s.packLooks[id] as Record<string, unknown> | undefined;
  if (!l || typeof l !== 'object') return DEFAULT_PACK_LOOK;
  return {
    look: int(l.l, 0, 0, 8),
    hue: num(l.h, 0, -180, 180),
    sat: num(l.s, 1, 0, 2),
    bright: num(l.b, 0, -0.5, 0.5),
    speed: num(l.sp, 1, 0.25, 3),
    mirror: bool(l.m, false),
    size: num(l.z, 1, 0.5, 2),
    nickname: String(l.n ?? '').slice(0, 24),
  };
}
export const withPackLook = (s: PetSettings, id: string, l: PackLook): PetSettings => ({
  ...s,
  packLooks: { ...s.packLooks, [id]: { l: l.look, h: l.hue, s: l.sat, b: l.bright, sp: l.speed, m: l.mirror, z: l.size, n: l.nickname } },
});
/** Shows the picture pet [id]. */
export const withPack = (s: PetSettings, id: string): PetSettings => ({ ...s, kind: 'pack', packId: id });
export const usesPack = (s: PetSettings) => s.kind === 'pack' && !!s.packId;

export function petTuning(s: PetSettings): PetTuning {
  return {
    restAfterS: s.restAfterS <= 0 ? NEVER_S : s.restAfterS,
    sleepAfterS: s.sleepAfterS <= 0 ? NEVER_S : s.sleepAfterS,
    trickEvery: s.activity === 0 ? 0 : s.activity === 1 ? 2 : s.activity === 3 ? 0.5 : 1,
    wander: s.wander,
    speech: s.speech,
    bubbleTime: s.bubbleTime,
    agentReact: s.agentReact,
    effects: s.effects,
    idleFps: s.idleFps,
    moveFps: s.moveFps,
  };
}

const num = (v: unknown, def: number, lo: number, hi: number) => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : def;
  return n < lo ? lo : n > hi ? hi : n;
};
const int = (v: unknown, def: number, lo: number, hi: number) => Math.round(num(v, def, lo, hi));
const bool = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);

export function petSettingsToJson(s: PetSettings): string {
  const looks: Record<string, { p: number; o: number; n: string }> = {};
  for (const [k, l] of Object.entries(s.looks)) if (l) looks[k] = { p: l.palette, o: l.option, n: l.nickname };
  return JSON.stringify({
    kind: s.kind,
    size: s.size,
    opacity: s.opacity,
    activity: s.activity,
    wander: s.wander,
    sleepAfter: s.sleepAfterS,
    speech: s.speech,
    bubble: s.bubbleTime,
    agent: s.agentReact,
    haptics: s.haptics,
    effects: s.effects,
    hideKb: s.hideWithKeyboard,
    restAfter: s.restAfterS,
    idleFps: s.idleFps,
    moveFps: s.moveFps,
    outside: s.outside,
    outsideWhen: s.outsideWhen,
    outsideTap: s.outsideDoubleTap,
    looks,
    pack: s.packId,
    workAnim: s.workAnim,
    packLooks: s.packLooks,
  });
}

export function petSettingsFromJson(json: unknown): PetSettings {
  if (typeof json !== 'string' || !json.trim()) return { ...DEFAULT_PET_SETTINGS };
  try {
    const o = JSON.parse(json) as Record<string, any>;
    const looks: PetSettings['looks'] = {};
    for (const [id, l] of Object.entries((o.looks ?? {}) as Record<string, any>)) {
      if (!(id in PET_KINDS) || !l || typeof l !== 'object') continue;
      looks[id as PetKindId] = { palette: int(l.p, 0, 0, 3), option: int(l.o, -1, -1, 99), nickname: String(l.n ?? '').slice(0, 24) };
    }
    const packId = typeof o.pack === 'string' ? o.pack : '';
    const kind0 = kindOf(o.kind).id;
    return {
      kind: kind0 === 'pack' && !packId ? 'gemmy' : kind0,
      size: num(o.size, 1, PET_SIZES[0], PET_SIZES[1]),
      opacity: num(o.opacity, 1, PET_OPACITIES[0], PET_OPACITIES[1]),
      activity: int(o.activity, 2, 0, 3),
      wander: bool(o.wander, true),
      sleepAfterS: int(o.sleepAfter, 50, 0, 1e9),
      speech: bool(o.speech, true),
      bubbleTime: num(o.bubble, 1, 0.5, 2.5),
      agentReact: bool(o.agent, true),
      haptics: bool(o.haptics, true),
      effects: bool(o.effects, true),
      hideWithKeyboard: bool(o.hideKb, false),
      restAfterS: int(o.restAfter, 5, 0, 1e9),
      idleFps: int(o.idleFps, 30, 10, 120),
      moveFps: int(o.moveFps, 0, 0, 120),
      outside: bool(o.outside, false),
      outsideWhen: int(o.outsideWhen, 0, 0, 1),
      outsideDoubleTap: int(o.outsideTap, 0, 0, 2),
      looks,
      packId,
      packLooks: o.packLooks && typeof o.packLooks === 'object' ? o.packLooks : {},
      workAnim: int(o.workAnim, 1, 0, 2),
    };
  } catch {
    return { ...DEFAULT_PET_SETTINGS };
  }
}

/** Builds the art for [k] in [look] at [d] px per dp (already times the user's size). */
export function createPetArt(k: PetKindId, look: PetLook, d: number): PetArt {
  const p = Math.max(0, Math.min(3, look.palette));
  const o = lookOption(look, PET_KINDS[k]);
  switch (k) {
    case 'kitsu':
      return new KitsuArt(d, p, [1, 3, 5, 7, 9][Math.max(0, Math.min(4, o))]);
    case 'frost':
      return new FrostArt(d, p, o === 0);
    case 'beep':
      return new BeepArt(d, p);
    case 'mochi':
      return new MochiArt(d, p, o === 0);
    case 'cinder':
      return new CinderArt(d, p);
    case 'mist':
      return new MistArt(d, p);
    case 'lotl':
      return new LotlArt(d, p);
    default:
      return new GemmyArt(d, p); // gemmy (a picture pet needs its pack: see createArtFor)
  }
}

/**
 * The art for the pet in [s]: a picture pet from its pack, or a code-drawn one. A pack that is missing (deleted) or
 * still loading shows Gemmy meanwhile; the pets rebuild when it is ready (packsVersion).
 */
export function createArtFor(s: PetSettings, d: number): PetArt {
  if (s.kind === 'pack') return createPackArt(s.packId, packLook(s), s.workAnim, d) ?? new GemmyArt(d, 0);
  return createPetArt(s.kind, petLook(s), d);
}

/** Picture pet [packId] in [look], or null while it is not ready (it is asked for). */
export function createPackArt(packId: string, look: PackLook, workAnim: number, d: number): PetArt | null {
  const lp = loadedPack(packId);
  if (lp) return new SpritePetArt(d, lp, look, workAnim);
  requestPack(packId);
  return null;
}

/** What the pet in [s] says (a picture pet: its pack's lines, AntiGem's own where it has none). */
export const linesFor = (s: PetSettings): PetLines =>
  s.kind === 'pack' ? packLines(s.packId, petDisplayName(s)) : new PetLines(kindOf(s.kind), petDisplayName(s), lookOption(petLook(s), kindOf(s.kind)) === 0);

export function packLines(packId: string, name: string): PetLines {
  const ext = loadedPack(packId)?.manifest.ext;
  return new PetLines(PET_KINDS.pack, name, true, ext?.lines ?? {}, ext?.emoji ?? PET_KINDS.pack.emoji, ext?.specialLine ?? '');
}

/** The menu's signature-move and treat chips. */
export interface PetMenuLabels {
  specialEmoji: string;
  specialLabel: string;
  treatEmoji: string;
}
export function menuLabelsFor(s: PetSettings): PetMenuLabels {
  if (s.kind === 'pack') {
    const ext = loadedPack(s.packId)?.manifest.ext;
    return { specialEmoji: ext?.specialEmoji ?? PET_KINDS.pack.specialEmoji, specialLabel: ext?.specialName || P.packs.special, treatEmoji: ext?.treat ?? PET_KINDS.pack.treatEmoji };
  }
  const k = kindOf(s.kind);
  return { specialEmoji: k.specialEmoji, specialLabel: specialLabel(k, petLook(s)), treatEmoji: k.treatEmoji };
}

const pick = <X>(list: readonly X[]): X => list[Math.floor(Math.random() * list.length)];

/** What a pet says. Shared lines for everyone, plus each pet's own hello, taps, signature move and treat. */
export class PetLines {
  constructor(
    private readonly kind: PetKind,
    private readonly petName: string,
    private readonly axe = true,
    /** A picture pet's own lines by kind (hello, tap, work, done...): used first. */
    private readonly custom: Record<string, string[]> = {},
    private readonly emoji: string = kind.emoji,
    private readonly specialText = '',
  ) {}

  private c(key: string): string | null {
    const l = this.custom[key];
    return l?.length ? pick(l).replaceAll('{name}', this.petName) : null;
  }

  /** The pet's own texts (gemmy, kitsu…), or null for a picture pet. */
  private own() {
    return this.kind.id === 'pack' ? null : P[this.kind.id];
  }

  name(): string {
    return this.c('name') ?? fmt(P.common.imName, { name: this.petName, emoji: this.emoji });
  }

  hello(): string {
    const own = this.own();
    return this.c('hello') ?? (own && 'hello' in own ? pick(['Hi! 👋', own.hello]) : pick(['Hi! 👋', FM.heyThere, FM.helloFriend]));
  }

  tap(): string {
    const c = this.c('tap');
    if (c) return c;
    const own = this.own();
    const list =
      this.kind.id === 'gemmy'
        ? [FM.heheThatTickles, FM.needAHand, FM.letsBuildSomethingCool, FM.bugsWhere, FM.youreDoingGreat, FM.coffeeBreak]
        : own && 'tap1' in own
          ? [own.tap1, own.tap2, own.tap3, own.tap4, own.tap5]
          : [FM.heheThatTickles, FM.needAHand, FM.youreDoingGreat];
    return pick([...list, this.name()]);
  }

  special(): string {
    const c = this.c('special');
    if (c) return c;
    if (this.kind.id === 'pack') return this.specialText || '✨';
    if (this.kind.id === 'frost') return this.axe ? P.frost.specialLine : P.frost.specialLineNoAxe;
    return P[this.kind.id].specialLine;
  }

  /** The second half of a two-part move (the ghost coming back, the bubble popping). */
  special2(): string {
    if (this.kind.id === 'mist') return P.mist.specialLine2;
    if (this.kind.id === 'lotl') return P.lotl.pop;
    return this.special();
  }

  eat(): string {
    const own = this.own();
    return this.c('eat') ?? pick([P.common.yum, own ? own.eat : P.common.yum]);
  }

  work(): string {
    const own = this.own();
    return this.c('work') ?? pick([FM.onIt, 'Thinking… 🤔', FM.agentIsCooking, own && 'work' in own ? own.work : FM.onIt]);
  }

  grab = () => this.c('grab') ?? pick(['Woah! 😲', FM.whereAreWeGoing, FM.upWeGo, FM.carefulWithMe]);
  fling = () => this.c('fling') ?? pick(['Wheeee! 🚀', 'Yaaay! 🎢', FM.woohoo]);
  ouch = () => this.c('ouch') ?? pick(['Ouch! 💫', FM.oof, 'Bonk! 🤕']);
  dizzy = () => this.c('dizzy') ?? pick([FM.woahDizzy, FM.theRoomIsSpinning]);
  angry = () => this.c('angry') ?? pick([FM.heyStopPoking, FM.grrThatsEnough]);
  wake = () => this.c('wake') ?? pick([FM.huhImAwake, FM.fiveMoreMinutes, FM.whaOhHi]);
  done = () => this.c('done') ?? pick(['Done! ✨', FM.taDa, FM.allFinished]);
  dance = () => this.c('dance') ?? FM.letsDance;
  nap = () => this.c('nap') ?? FM.napTime;
  bye = () => this.c('bye') ?? FM.byeBye;
  /** A chat waits for the user ([appLine] is the app's own "X needs you"). */
  waiting = (chatTitle: string, appLine: string) => this.c('waiting')?.replaceAll('{chat}', chatTitle) ?? appLine;
  failed = (line: string) => this.c('error') ?? line;

  static readonly EMPTY = () => new PetLines(PET_KINDS.gemmy, 'Gemmy');
}
