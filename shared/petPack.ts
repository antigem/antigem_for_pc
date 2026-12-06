// A picture pet ("pet pack"): one pack.json plus PNG/WebP sprite sheets. Port of the app's
// ui/components/pet/pack/PackManifest.kt: dsh-Go's schema 1 (their packs import unchanged and ours open there), plus one
// optional "antigem" block with what only AntiGem uses (moves for the menu and the tricks, speech lines, colour looks,
// frame events, body motion). Unknown keys are kept and ignored. The author guide is the app's docs/pets/pack-format.md.
// Shared by the host (import, pet_mcp, the store) and the webview (the sprite player): no Node or DOM here.

/** A problem that stops an import; `code` is stable (shown with `detail` to the user and to models). */
export class PackError extends Error {
  constructor(
    readonly code: string,
    readonly detail = '',
  ) {
    super(detail ? `${code}: ${detail}` : code);
  }
}

/** Limits on everything a pack may bring (zip bombs, giant pictures, huge JSON). */
export const PackLimits = {
  ZIP_BYTES: 64 * 1024 * 1024,
  EXPANDED_BYTES: 96 * 1024 * 1024,
  ENTRIES: 512,
  JSON_BYTES: 512 * 1024,
  SHEETS: 96,
  SHEET_BYTES: 12 * 1024 * 1024,
  SHEET_SIDE: 4096,
  /** One decoded sheet (w × h × 4). */
  SHEET_DECODED: 24 * 1024 * 1024,
  NAME_CHARS: 120,
  FRAMES: 4096,
  ANIMS: 256,
} as const;

/** A box in art pixels. */
export interface PBox {
  x: number;
  y: number;
  w: number;
  h: number;
}
export const boxRight = (b: PBox) => b.x + b.w;
export const boxBottom = (b: PBox) => b.y + b.h;
export function boxUnion(a: PBox, o: PBox): PBox {
  const l = Math.min(a.x, o.x);
  const t = Math.min(a.y, o.y);
  return { x: l, y: t, w: Math.max(boxRight(a), boxRight(o)) - l, h: Math.max(boxBottom(a), boxBottom(o)) - t };
}

export interface PFrame {
  cell: number;
  ms: number;
}

export interface PAnim {
  name: string;
  sheet: string;
  frameW: number;
  frameH: number;
  cols: number;
  /** Where a cell sits on the canvas (art px); a cell is frameW × frameH sheet px drawn into it. */
  box: PBox;
  frames: PFrame[];
  loop: boolean;
  totalMs: number;
}
export const usedCells = (a: PAnim) => Math.max(...a.frames.map((f) => f.cell)) + 1;
export const animRows = (a: PAnim) => Math.ceil(usedCells(a) / a.cols);

export interface PTier {
  min: number;
  anim: string;
}
export interface PIdleItem {
  anim: string;
  ms: number;
  weight: number;
}
export interface PBonus {
  anims: string[];
  chance: number;
}
export interface PHitBoxes {
  default: PBox | null;
  wide: PBox | null;
  sleeping: PBox | null;
  byAnim: Record<string, PBox>;
  wideAnims: Set<string>;
  sleepingAnims: Set<string>;
}

/** Body motion AntiGem adds on top of the pictures (the code-drawn pets' bob, squash, tilt...); 0 = off. */
export interface PackMotion {
  bob: number;
  breathe: number;
  squash: number;
  tilt: number;
  spin: boolean;
  shadow: number;
  /** Body height multiplier (the pack's contentBox drawn this much bigger). */
  size: number;
}

/** Something that happens when an animation reaches a frame: an effect, a haptic tick, a line. */
export interface PackEvent {
  frame: number;
  fx: string | null;
  count: number;
  haptic: string | null;
  say: string | null;
}

/** A colour look made from the pack's own pictures (a colour filter while drawing: no extra memory). */
export interface PackLookDef {
  name: string;
  hue: number;
  sat: number;
  bright: number;
  contrast: number;
}

/** The "antigem" block. Everything optional. */
export interface PackExt {
  emoji: string;
  tag: string;
  about: string;
  treat: string;
  specialName: string;
  specialEmoji: string;
  specialAnim: string | null;
  specialLine: string;
  /** AntiGem's own moves and moods → animations: dance, special, eat, wave, hop, spin, yawn, look, love, happy, surprised, dizzy, angry. */
  moves: Record<string, string[]>;
  /** null: worked out from the pictures (a single picture gets bob, breathing and a shadow). */
  motion: PackMotion | null;
  events: Record<string, PackEvent[]>;
  lines: Record<string, string[]>;
  looks: PackLookDef[];
}
export const EMPTY_EXT: PackExt = {
  emoji: '🐾',
  tag: '',
  about: '',
  treat: '🍪',
  specialName: '',
  specialEmoji: '✨',
  specialAnim: null,
  specialLine: '',
  moves: {},
  motion: null,
  events: {},
  lines: {},
  looks: [],
};

export interface PackManifest {
  id: string;
  name: string;
  author: string;
  license: string;
  source: string;
  pixelArt: boolean;
  scale: number;
  canvasW: number;
  canvasH: number;
  anchorX: number;
  baseline: number;
  contentBox: PBox;
  /** In pack.json's order. */
  animations: Map<string, PAnim>;
  states: Map<string, string[]>;
  tiers: Map<string, PTier[]>;
  minDisplay: Record<string, number>;
  autoReturn: Record<string, number>;
  playMs: Record<string, number>;
  wakeMs: number | null;
  reactions: Map<string, string[]>;
  roamAnim: string | null;
  /** Which way the art faces: "left", "right" or "front" (never mirrored). */
  roamFaces: 'left' | 'right' | 'front';
  sleepAfterMs: number | null;
  hitBoxes: PHitBoxes | null;
  idlePool: PIdleItem[];
  bonus: Map<string, PBonus>;
  ext: PackExt;
  /** Things that were left out (bad references...): the pack still works. */
  warnings: string[];
}

/** dsh-Go's state names, priorities and default timings. */
export const PackStates = {
  IDLE: 'idle',
  THINKING: 'thinking',
  WORKING: 'working',
  JUGGLING: 'juggling',
  SWEEPING: 'sweeping',
  NOTIFICATION: 'notification',
  ATTENTION: 'attention',
  ERROR: 'error',
  CARRYING: 'carrying',
  SLEEPING: 'sleeping',
  WAKING: 'waking',
  ROAM: 'roam',
  ALL: ['idle', 'thinking', 'working', 'juggling', 'sweeping', 'notification', 'attention', 'error', 'carrying', 'sleeping', 'waking'],
  REACTIONS: ['tapLeft', 'tapRight', 'tickle', 'annoyed', 'drag'],
  MOVES: ['dance', 'special', 'eat', 'wave', 'hop', 'spin', 'yawn', 'look', 'love', 'happy', 'surprised', 'dizzy', 'angry'],
  LINES: ['hello', 'name', 'tap', 'work', 'done', 'waiting', 'error', 'wake', 'grab', 'fling', 'ouch', 'dizzy', 'angry', 'dance', 'eat', 'special', 'nap', 'bye'],
  DEFAULT_MIN_DISPLAY: { attention: 5200, error: 4800, sweeping: 5600, notification: 3200, carrying: 3200, working: 1000, thinking: 1000 } as Record<string, number>,
  DEFAULT_AUTO_RETURN: { attention: 5200, error: 4800, sweeping: 300_000, carrying: 3200 } as Record<string, number>,
  /** A state with no animation of its own borrows the first of these that the pack has (dsh-Go: always idle). */
  FALLBACK: {
    thinking: ['working'],
    working: ['thinking'],
    juggling: ['working', 'thinking'],
    sweeping: ['working', 'thinking'],
    carrying: ['working', 'thinking'],
    notification: ['attention'],
    attention: [],
    error: [],
    sleeping: [],
    waking: [],
  } as Record<string, string[]>,
} as const;

export function statePriority(s: string): number {
  switch (s) {
    case 'error':
      return 8;
    case 'notification':
      return 7;
    case 'sweeping':
      return 6;
    case 'attention':
      return 5;
    case 'carrying':
    case 'juggling':
      return 4;
    case 'working':
      return 3;
    case 'thinking':
      return 2;
    case 'idle':
    case 'waking':
      return 1;
    default:
      return 0;
  }
}
export const isOneOffState = (s: string) => s === 'attention' || s === 'error' || s === 'waking';

// ---- lookups (PackManifest's methods)

export const packAnim = (m: PackManifest, name: string | null | undefined): PAnim | null => (name ? (m.animations.get(name) ?? null) : null);

/** The first animation of [state] that exists, or null. */
export function primaryAnim(m: PackManifest, state: string): PAnim | null {
  for (const n of m.states.get(state) ?? []) {
    const a = m.animations.get(n);
    if (a) return a;
  }
  return null;
}

/** The animation for [state] at busy [tier] (largest `min` ≤ tier), else its primary. */
export function animForTier(m: PackManifest, state: string, tier: number): PAnim | null {
  const t = (m.tiers.get(state) ?? []).find((x) => x.min <= tier);
  if (t) {
    const a = m.animations.get(t.anim);
    if (a) return a;
  }
  return primaryAnim(m, state);
}

export const reactionAnims = (m: PackManifest, kind: string): PAnim[] => (m.reactions.get(kind) ?? []).map((n) => m.animations.get(n)).filter((a): a is PAnim => !!a);
export const moveAnims = (m: PackManifest, kind: string): PAnim[] => (m.ext.moves[kind] ?? []).map((n) => m.animations.get(n)).filter((a): a is PAnim => !!a);
export const idleAnim = (m: PackManifest): PAnim => primaryAnim(m, PackStates.IDLE) ?? m.animations.values().next().value!;

/** How long one play of [a] lasts when it is a reaction or a one-off clip. */
export const playMsOf = (m: PackManifest, a: PAnim): number => m.playMs[a.name] ?? (a.loop ? Math.max(a.totalMs, 1200) : a.totalMs);
export const minDisplayOf = (m: PackManifest, state: string): number => m.minDisplay[state] ?? PackStates.DEFAULT_MIN_DISPLAY[state] ?? 0;
export const autoReturnOf = (m: PackManifest, state: string): number | null => m.autoReturn[state] ?? PackStates.DEFAULT_AUTO_RETURN[state] ?? null;

/** The body box touches count on while [a] shows (dsh-Go's lookup: byAnim → sleeping → wide → default → contentBox). */
export function hitBoxFor(m: PackManifest, a: PAnim | null): PBox {
  const h = m.hitBoxes;
  if (!h) return m.contentBox;
  if (a) {
    if (h.byAnim[a.name]) return h.byAnim[a.name];
    if (h.sleepingAnims.has(a.name) && h.sleeping) return h.sleeping;
    if (h.wideAnims.has(a.name) && h.wide) return h.wide;
  }
  return h.default ?? m.contentBox;
}

/** Every frame of every animation. */
export const frameCount = (m: PackManifest) => [...m.animations.values()].reduce((s, a) => s + a.frames.length, 0);

// ---------------------------------------------------------------------------------------------- parsing

type J = Record<string, unknown>;
const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v);
const obj = (o: J | null | undefined, k: string): J | null => (o && isObj(o[k]) ? (o[k] as J) : null);
const has = (o: J, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const numOr = (v: unknown, def: number) => (typeof v === 'number' && Number.isFinite(v) ? v : typeof v === 'string' && v.trim() && Number.isFinite(+v) ? +v : def);
const boolOr = (v: unknown, def: boolean) => (typeof v === 'boolean' ? v : def);
const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

function reqF(o: J, key: string, what: string): number {
  if (!has(o, key)) throw new PackError('pack-schema', `${what}.${key}`);
  const v = numOr(o[key], NaN);
  if (!Number.isFinite(v)) throw new PackError('pack-schema', `${what}.${key}`);
  return v;
}

function reqInt(o: J, key: string, what: string, lo: number, hi: number): number {
  if (!has(o, key)) throw new PackError('pack-schema', `${what}.${key}`);
  const v = numOr(o[key], NaN);
  if (!Number.isFinite(v) || v !== Math.floor(v) || v < lo || v > hi) throw new PackError('pack-schema', `${what}.${key} must be a whole number ${lo}–${hi}`);
  return v;
}

/** org.json's optString + trim + take(maxLen). */
function str(o: J | null | undefined, key: string, maxLen = 400): string {
  const v = o?.[key];
  if (v == null) return '';
  const s = typeof v === 'string' ? v : String(v);
  return (s === 'null' ? '' : s).trim().slice(0, maxLen);
}

/** A string or an array of strings. */
function names(v: unknown): string[] {
  if (typeof v === 'string') return v.trim() ? [v] : [];
  if (Array.isArray(v)) return v.filter((x): x is string => typeof x === 'string' && x.trim() !== '');
  return [];
}

function parseBox(o: J | null, what: string, positive = true): PBox {
  if (!o) throw new PackError('pack-schema', what);
  const b = { x: reqF(o, 'x', what), y: reqF(o, 'y', what), w: reqF(o, 'w', what), h: reqF(o, 'h', what) };
  if (positive && (b.w <= 0 || b.h <= 0)) throw new PackError('pack-schema', `${what}: w and h must be > 0`);
  return b;
}
function optBox(o: J | null): PBox | null {
  if (!o) return null;
  try {
    return parseBox(o, 'box');
  } catch {
    return null;
  }
}

/** A box as pack.json writes it (whole numbers stay whole). */
export const boxJson = (b: PBox) => ({ x: b.x, y: b.y, w: b.w, h: b.h });

/** A safe flat file name for a sheet (no folders, no dot files). */
export function safeSheetName(n: string): boolean {
  const l = n.toLowerCase();
  return (
    n.length > 0 &&
    n.length <= PackLimits.NAME_CHARS &&
    !n.startsWith('.') &&
    !n.includes('/') &&
    !n.includes('\\') &&
    !n.includes('\0') &&
    !n.includes(':') &&
    (l.endsWith('.png') || l.endsWith('.webp'))
  );
}

/** Parses pack.json text (throws PackError). */
export function parsePackText(text: string): PackManifest {
  if (text.length > PackLimits.JSON_BYTES) throw new PackError('pack-size', 'pack.json is over 512 KB');
  let o: unknown;
  try {
    o = JSON.parse(text.replace(/^﻿/, ''));
  } catch (e) {
    throw new PackError('json-invalid', e instanceof Error ? e.message : String(e));
  }
  if (!isObj(o)) throw new PackError('json-invalid', 'not an object');
  return parsePack(o);
}

export function parsePack(o: J): PackManifest {
  const warnings: string[] = [];
  if (numOr(o.schema, -1) !== 1) throw new PackError('pack-schema', 'schema must be 1');
  const id = str(o, 'id', 200);
  if (!id) throw new PackError('pack-schema', 'id');
  const canvas = obj(o, 'canvas');
  if (!canvas) throw new PackError('pack-schema', 'canvas');
  const cw = reqF(canvas, 'w', 'canvas');
  const ch = reqF(canvas, 'h', 'canvas');
  if (cw <= 0 || ch <= 0 || cw > 65536 || ch > 65536) throw new PackError('pack-schema', 'canvas');
  const anchor = obj(o, 'anchor');
  const anchorX = anchor ? numOr(anchor.x, cw / 2) : cw / 2;
  const baseline = anchor ? numOr(anchor.baseline, ch) : ch;
  const contentBox = parseBox(obj(o, 'contentBox'), 'contentBox');
  const s0 = numOr(o.scale, 1);
  const scale = !Number.isFinite(s0) || s0 < 1 || s0 > 4096 ? 1 : Math.trunc(s0);

  // animations
  const animsJ = obj(o, 'animations');
  if (!animsJ) throw new PackError('pack-schema', 'animations');
  const animKeys = Object.keys(animsJ);
  if (!animKeys.length) throw new PackError('pack-schema', 'animations is empty');
  if (animKeys.length > PackLimits.ANIMS) throw new PackError('pack-size', `more than ${PackLimits.ANIMS} animations`);
  const anims = new Map<string, PAnim>();
  let frameTotal = 0;
  const sheets = new Set<string>();
  for (const name of animKeys) {
    const a = obj(animsJ, name);
    if (!a) throw new PackError('pack-schema', `animations.${name}`);
    const what = `animations.${name}`;
    const sheet = typeof a.sheet === 'string' ? a.sheet : '';
    if (!safeSheetName(sheet)) throw new PackError('sheet-name', `${what}.sheet "${sheet}"`);
    sheets.add(sheet);
    const frameW = reqInt(a, 'frameW', what, 1, PackLimits.SHEET_SIDE);
    const frameH = reqInt(a, 'frameH', what, 1, PackLimits.SHEET_SIDE);
    const cols = reqInt(a, 'cols', what, 1, PackLimits.SHEET_SIDE);
    const box = parseBox(obj(a, 'box'), `${what}.box`);
    const fj = Array.isArray(a.frames) ? (a.frames as unknown[]) : null;
    if (!fj || !fj.length) throw new PackError('pack-schema', `frames of ${name}`);
    const frames: PFrame[] = fj.map((f, i) => {
      if (!isObj(f)) throw new PackError('pack-schema', `frames of ${name}`);
      return { cell: reqInt(f, 'i', `${what}.frames[${i}]`, 0, 1_000_000), ms: reqInt(f, 'ms', `${what}.frames[${i}]`, 1, 3_600_000) };
    });
    frameTotal += frames.length;
    if (frameTotal > PackLimits.FRAMES) throw new PackError('pack-size', `more than ${PackLimits.FRAMES} frames`);
    anims.set(name, { name, sheet, frameW, frameH, cols, box, frames, loop: boolOr(a.loop, true), totalMs: frames.reduce((s, f) => s + f.ms, 0) });
  }
  if (sheets.size > PackLimits.SHEETS) throw new PackError('sheet-count', `more than ${PackLimits.SHEETS} sheets`);
  const known = (n: string, where: string) => {
    if (anims.has(n)) return true;
    warnings.push(`${where}: no animation "${n}" (left out)`);
    return false;
  };

  // states
  const statesJ = obj(o, 'states');
  if (!statesJ) throw new PackError('pack-schema', 'states');
  const states = new Map<string, string[]>();
  for (const k of Object.keys(statesJ)) {
    const list = names(statesJ[k]).filter((n) => known(n, `states.${k}`));
    if (list.length) states.set(k, list);
  }
  if (!states.get(PackStates.IDLE)?.length) throw new PackError('pack-schema', 'states.idle must name an animation');

  const tiers = new Map<string, PTier[]>();
  const tj = obj(o, 'tiers');
  if (tj)
    for (const k of Object.keys(tj)) {
      const arr = Array.isArray(tj[k]) ? (tj[k] as unknown[]) : null;
      if (!arr) continue;
      const list = arr
        .map((t): PTier | null => {
          if (!isObj(t)) return null;
          const an = typeof t.anim === 'string' ? t.anim : '';
          return known(an, `tiers.${k}`) ? { min: Math.max(1, Math.trunc(numOr(t.min, 1))), anim: an } : null;
        })
        .filter((x): x is PTier => !!x)
        .sort((a, b) => b.min - a.min);
      if (list.length) tiers.set(k, list);
    }

  const timings = obj(o, 'timings');
  const msMap = (key: string): Record<string, number> => {
    const m: Record<string, number> = {};
    const j = obj(timings, key);
    if (j)
      for (const k of Object.keys(j)) {
        const v = Math.trunc(numOr(j[k], -1));
        if (v >= 1 && v <= 3_600_000) m[k] = v;
      }
    return m;
  };
  const wake = timings ? Math.trunc(numOr(timings.wakeMs, -1)) : -1;
  const wakeMs = wake >= 1 && wake <= 60_000 ? wake : null;

  // reactions: a name or a list; numbered keys (tickle2, tickle3) join their base when it exists
  const reactions = new Map<string, string[]>();
  const rj = obj(o, 'reactions');
  if (rj) {
    const keys = Object.keys(rj);
    for (const k of keys) {
      const base = k.replace(/\d+$/, '');
      const target = base !== k && base && keys.includes(base) ? base : k;
      for (const n of names(rj[k])) if (known(n, `reactions.${k}`)) (reactions.get(target) ?? reactions.set(target, []).get(target)!).push(n);
    }
  }

  const roam = obj(o, 'roam');
  const roamName = roam && typeof roam.anim === 'string' && roam.anim.trim() ? roam.anim : '';
  const roamAnim = (roamName && known(roamName, 'roam.anim') ? roamName : null) ?? states.get(PackStates.ROAM)?.[0] ?? null;
  const facesRaw = roam && typeof roam.faces === 'string' ? roam.faces.toLowerCase() : '';
  const roamFaces: PackManifest['roamFaces'] =
    facesRaw === 'left' || facesRaw === 'right' || facesRaw === 'front' ? facesRaw : roam && has(roam, 'flip') && !boolOr(roam.flip, true) ? 'front' : 'left';

  const hj = obj(o, 'hitBoxes');
  let hitBoxes: PHitBoxes | null = null;
  if (hj) {
    const by: Record<string, PBox> = {};
    const bj = obj(hj, 'byAnim');
    if (bj)
      for (const k of Object.keys(bj)) {
        const b = optBox(obj(bj, k));
        if (b) by[k] = b;
      }
    hitBoxes = {
      default: optBox(obj(hj, 'default')),
      wide: optBox(obj(hj, 'wide')),
      sleeping: optBox(obj(hj, 'sleeping')),
      byAnim: by,
      wideAnims: new Set(names(hj.wideAnims)),
      sleepingAnims: new Set(names(hj.sleepingAnims)),
    };
  }

  const idlePool: PIdleItem[] = [];
  const pool = obj(o, 'idlePool');
  if (pool && Array.isArray(pool.anims))
    for (const it of pool.anims as unknown[]) {
      if (!isObj(it)) continue;
      const an = typeof it.anim === 'string' ? it.anim : '';
      if (!known(an, 'idlePool')) continue;
      const a = anims.get(an)!;
      idlePool.push({ anim: an, ms: clamp(Math.trunc(numOr(it.ms, a.totalMs)), 100, 120_000), weight: clamp(Math.trunc(numOr(it.weight, 1)), 1, 1000) });
    }
  if (!idlePool.length) {
    // dsh-Go: without a pool, the idle state's other animations are the idle extras
    for (const n of (states.get(PackStates.IDLE) ?? []).slice(1)) {
      const a = anims.get(n);
      if (a) idlePool.push({ anim: n, ms: Math.max(a.totalMs, 1500), weight: 1 });
    }
  }

  const bonus = new Map<string, PBonus>();
  const bj = obj(o, 'bonus');
  if (bj)
    for (const k of Object.keys(bj)) {
      const b = obj(bj, k);
      if (!b) continue;
      const list = names(b.anims).filter((n) => known(n, `bonus.${k}`));
      const chance = clamp(numOr(b.chance, 0), 0, 1);
      if (list.length && chance > 0) bonus.set(k, { anims: list, chance });
    }

  const sleep = obj(o, 'sleep');
  const after = sleep ? Math.trunc(numOr(sleep.afterMs, -1)) : -1;

  return {
    id,
    name: str(o, 'name', 80) || id,
    author: str(o, 'author', 256),
    license: str(o, 'license', 256),
    source: str(o, 'source', 2048),
    pixelArt: boolOr(o.pixelArt, true),
    scale,
    canvasW: cw,
    canvasH: ch,
    anchorX,
    baseline,
    contentBox,
    animations: anims,
    states,
    tiers,
    minDisplay: msMap('minDisplay'),
    autoReturn: msMap('autoReturn'),
    playMs: msMap('playMs'),
    wakeMs,
    reactions,
    roamAnim,
    roamFaces,
    sleepAfterMs: after >= 1000 && after <= 86_400_000 ? after : null,
    hitBoxes,
    idlePool,
    bonus,
    ext: parseExt(obj(o, 'antigem'), anims, warnings),
    warnings,
  };
}

function parseExt(e: J | null, anims: Map<string, PAnim>, warnings: string[]): PackExt {
  if (!e) return EMPTY_EXT;
  const moves: Record<string, string[]> = {};
  const mj = obj(e, 'moves');
  if (mj)
    for (const k of Object.keys(mj)) {
      const list = names(mj[k]).filter((n) => {
        const ok = anims.has(n);
        if (!ok) warnings.push(`antigem.moves.${k}: no animation "${n}"`);
        return ok;
      });
      if (list.length) moves[k] = list;
    }
  const m = obj(e, 'motion');
  const motion: PackMotion | null = m
    ? {
        bob: clamp(numOr(m.bob, 0), 0, 3),
        breathe: clamp(numOr(m.breathe, 0), 0, 3),
        squash: clamp(numOr(m.squash, 0.5), 0, 2),
        tilt: clamp(numOr(m.tilt, 1), 0, 2),
        spin: boolOr(m.spin, false),
        shadow: clamp(numOr(m.shadow, 0), 0, 1),
        size: clamp(numOr(m.size, 1), 0.3, 3),
      }
    : null;
  const events: Record<string, PackEvent[]> = {};
  const ej = obj(e, 'events');
  if (ej)
    for (const k of Object.keys(ej)) {
      if (!Array.isArray(ej[k])) continue;
      const list = (ej[k] as unknown[])
        .filter(isObj)
        .map((v): PackEvent => {
          const fx = typeof v.fx === 'string' && ['hearts', 'sparkles', 'z', 'stars'].includes(v.fx) ? v.fx : null;
          const haptic = v.haptic === 'light' || v.haptic === 'strong' ? (v.haptic as string) : null;
          const say = typeof v.say === 'string' ? v.say.trim().slice(0, 80) : '';
          return { frame: Math.max(0, Math.trunc(numOr(v.frame, 0))), fx, count: clamp(Math.trunc(numOr(v.count, 3)), 1, 12), haptic, say: say || null };
        });
      if (list.length) events[k] = list;
    }
  const lines: Record<string, string[]> = {};
  const lj = obj(e, 'lines');
  if (lj)
    for (const k of Object.keys(lj)) {
      const list = names(lj[k])
        .map((s) => s.trim().slice(0, 80))
        .filter(Boolean)
        .slice(0, 20);
      if (list.length) lines[k] = list;
    }
  const looks: PackLookDef[] = [];
  if (Array.isArray(e.looks))
    (e.looks as unknown[]).slice(0, 8).forEach((l, i) => {
      if (!isObj(l)) return;
      looks.push({
        name: (typeof l.name === 'string' ? l.name.trim().slice(0, 24) : '') || `Look ${i + 1}`,
        hue: clamp(numOr(l.hue, 0), -180, 180),
        sat: clamp(numOr(l.sat, 1), 0, 3),
        bright: clamp(numOr(l.bright, 0), -1, 1),
        contrast: clamp(numOr(l.contrast, 1), 0, 3),
      });
    });
  const special = obj(e, 'special');
  const specialAnim = special && typeof special.anim === 'string' && anims.has(special.anim) ? special.anim : null;
  return {
    emoji: str(e, 'emoji', 16) || '🐾',
    tag: str(e, 'tag', 40),
    about: str(e, 'about', 400),
    treat: str(e, 'treat', 16) || '🍪',
    specialName: str(special, 'name', 24),
    specialEmoji: str(special, 'emoji', 16) || '✨',
    specialAnim,
    specialLine: str(special, 'line', 80),
    moves,
    motion,
    events,
    lines,
    looks,
  };
}
