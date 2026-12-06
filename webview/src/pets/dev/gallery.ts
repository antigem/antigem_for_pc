// Dev-only pets gallery (webview/pets-gallery.html, served by the Vite dev server; NOT imported by the app): every
// code-drawn pet × its 4 palettes (+ Kitsu with 1 / 9 tails, Frost with / without the axe, Mochi with / without the
// bell), each on its own canvas with its own PetSim + PetLoop, drawn with drawPet, to compare with the phone. The last
// rows are picture pets (the mock's test packs, pets/pack/testPack.ts): Bloop in its original colours, its two looks
// and a custom hue, and Puff (one smooth picture); the label under each shows its state / animation.
//
// URL options (all optional):
//   only=kitsu,frost   groups whose id starts with one of these (gemmy kitsu9 kitsu1 frost frost-noaxe beep mochi
//                      mochi-nobell cinder mist lotl pack-bloop pack-puff)
//   pal=0,2            only these palettes
//   d=2                pet size (canvases grow with it; default 1)
//   bg=#ffffff         canvas background
//   mood=LOVE          forces a mood (setMood(m, 999))
//   do=special         one action on every pet: special treat dance nap think celebrate angry dizzy wave spin held
//   waiting=3          the waiting badge
//   at=0.8             freeze: run the simulation this many seconds (after `do` / `mood`), draw once, no loop
//                      (the buttons start the loops again)
import type { PetArt } from '../art';
import { drawPet } from '../artDraw';
import { DrawScope } from '../draw';
import type { PetLines } from '../kinds';
import { BeepArt } from '../kinds/beep';
import { CinderArt } from '../kinds/cinder';
import { FrostArt } from '../kinds/frost';
import { GemmyArt } from '../kinds/gemmy';
import { KitsuArt } from '../kinds/kitsu';
import { LotlArt } from '../kinds/lotl';
import { MistArt } from '../kinds/mist';
import { MochiArt } from '../kinds/mochi';
import { DEFAULT_TUNING, NEVER_S, PetLoop, PetSim, type Mood } from '../sim';
import { DEFAULT_PACK_LOOK } from '../kinds';
import { decodePack } from '../pack/packs';
import { SpritePetArt, WorkMode } from '../pack/spriteArt';
import { BLOOP_COLORS, makeBloop, makePuff } from '../pack/testPack';

const q = new URLSearchParams(location.search);
const D = Number(q.get('d')) || 1;
const W = Math.round(120 * D);
const H = Math.round(140 * D);
const dpr = window.devicePixelRatio || 1;
const only = (q.get('only') ?? '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const pals = (q.get('pal') ?? '')
  .split(',')
  .filter((s) => s.trim() !== '')
  .map(Number);
const bg = q.get('bg') ?? '#2b2d35';
const freezeAt = q.has('at') ? Number(q.get('at')) : null;

/** Every PetLines method the simulation and the pets call: short fixed lines. */
const stubLines = {
  name: () => 'I am a pet',
  hello: () => 'Hi!',
  tap: () => 'Tap!',
  special: () => 'Special!',
  special2: () => 'Boo!',
  eat: () => 'Yum!',
  work: () => 'Working…',
  grab: () => 'Woah!',
  fling: () => 'Wheee!',
  ouch: () => 'Ouch!',
  dizzy: () => 'Dizzy…',
  angry: () => 'Grr!',
  wake: () => 'Huh?!',
  done: () => 'Done!',
  dance: () => 'Dance!',
  nap: () => 'Nap time',
  bye: () => 'Bye!',
} as unknown as PetLines;

interface Group {
  id: string;
  label: string;
  make: (d: number, palette: number) => PetArt;
}

const GROUPS: Group[] = [
  { id: 'gemmy', label: 'Gemmy', make: (d, p) => new GemmyArt(d, p) },
  { id: 'kitsu9', label: 'Kitsu · 9 tails', make: (d, p) => new KitsuArt(d, p, 9) },
  { id: 'kitsu1', label: 'Kitsu · 1 tail', make: (d, p) => new KitsuArt(d, p, 1) },
  { id: 'frost', label: 'Frost · axe', make: (d, p) => new FrostArt(d, p, true) },
  { id: 'frost-noaxe', label: 'Frost · no axe', make: (d, p) => new FrostArt(d, p, false) },
  { id: 'beep', label: 'Beep', make: (d, p) => new BeepArt(d, p) },
  { id: 'mochi', label: 'Mochi · bell', make: (d, p) => new MochiArt(d, p, true) },
  { id: 'mochi-nobell', label: 'Mochi · no bell', make: (d, p) => new MochiArt(d, p, false) },
  { id: 'cinder', label: 'Cinder', make: (d, p) => new CinderArt(d, p) },
  { id: 'mist', label: 'Mist', make: (d, p) => new MistArt(d, p) },
  { id: 'lotl', label: 'Lotl', make: (d, p) => new LotlArt(d, p) },
];

// picture pets: decoded once, then one art per cell ("palette" 0 original, 1–2 the pack's looks, 3 a custom hue)
const bloopFiles = makeBloop('bloop', 'Bloop', BLOOP_COLORS);
const puffFiles = makePuff();
const bloop = await decodePack('bloop', 1, bloopFiles.packJson, bloopFiles.sheets);
const puff = await decodePack('puff', 1, puffFiles.packJson, puffFiles.sheets);
const packLookFor = (p: number) => ({ ...DEFAULT_PACK_LOOK, look: p < 3 ? p : 0, hue: p === 3 ? 90 : 0 });
GROUPS.push(
  { id: 'pack-bloop', label: 'Picture pet · Bloop (original, Mint, Night, hue 90°)', make: (d, p) => new SpritePetArt(d, bloop, packLookFor(p), WorkMode.FULL) },
  { id: 'pack-puff', label: 'Picture pet · Puff (one smooth picture; hue 0 / 90 / 180 / −90°)', make: (d, p) => new SpritePetArt(d, puff, { ...DEFAULT_PACK_LOOK, hue: [0, 90, 180, -90][p] }, WorkMode.FULL) },
);

interface Cell {
  sim: PetSim;
  art: PetArt;
  loop: PetLoop;
  canvas: HTMLCanvasElement;
  ctx: CanvasRenderingContext2D;
  ds: DrawScope;
  say: HTMLDivElement;
  running: boolean;
}

const cells: Cell[] = [];

function draw(c: Cell) {
  const { ctx, canvas } = c;
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  drawPet(c.ds, c.sim, c.art, true);
  const st = c.art instanceof SpritePetArt ? c.art.debugState() : null;
  c.say.textContent = c.sim.speechVisible ? c.sim.speechText : st ? `${st.state} · ${st.anim}` : '';
}

function makeCell(group: Group, palette: number, parent: HTMLElement): Cell {
  const wrap = document.createElement('div');
  wrap.className = 'cell';
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(W * dpr);
  canvas.height = Math.round(H * dpr);
  canvas.style.width = `${W}px`;
  canvas.style.height = `${H}px`;
  canvas.style.background = bg;
  canvas.title = `${group.label} · palette ${palette} (click: special)`;
  const say = document.createElement('div');
  say.className = 'say';
  wrap.append(canvas, say);
  parent.append(wrap);

  const art = group.make(D, palette);
  const sim = new PetSim(D);
  sim.greet = false;
  // stays put and awake (no idle tricks, no wandering, no falling asleep by itself)
  sim.tuning = { ...DEFAULT_TUNING, trickEvery: 0, wander: false, sleepAfterS: NEVER_S };
  sim.lines = stubLines;
  sim.art = art;
  sim.setBounds(W, H);
  sim.place(W / 2, H * 0.6);
  const ctx = canvas.getContext('2d')!;
  const cell: Cell = { sim, art, canvas, ctx, ds: new DrawScope(ctx, W, H), say, running: false, loop: null as unknown as PetLoop };
  cell.loop = new PetLoop(sim, () => draw(cell));
  canvas.addEventListener('click', () => {
    start(cell);
    sim.special();
  });
  return cell;
}

function start(c: Cell) {
  if (c.running) return;
  c.running = true;
  c.loop.start();
}

/** Runs [seconds] of simulation in 1/60 s steps (as PetLoop does). */
function advance(s: PetSim, seconds: number) {
  let left = seconds;
  while (left > 1e-6) {
    const h = Math.min(left, 1 / 60);
    s.step(h);
    left -= h;
  }
}

type Action = (s: PetSim) => void;
const ACTIONS: Record<string, Action> = {
  special: (s) => s.special(),
  treat: (s) => s.treat(),
  dance: (s) => s.dance(),
  nap: (s) => s.nap(),
  think: (s) => s.toggleThinking(),
  celebrate: (s) => s.celebrate(),
  angry: (s) => s.angry(),
  dizzy: (s) => s.dizzy(),
  wave: (s) => s.waveHello(),
  spin: (s) => s.onDoubleTap(),
  held: (s) => s.onDragStart(),
};

function all(f: Action) {
  for (const c of cells) {
    start(c);
    f(c.sim);
  }
}

// ---- page ----

const grid = document.getElementById('grid')!;
for (const g of GROUPS) {
  if (only.length > 0 && !only.some((o) => g.id.startsWith(o))) continue;
  const box = document.createElement('div');
  box.className = 'group';
  const label = document.createElement('div');
  label.className = 'label';
  label.textContent = g.label;
  const row = document.createElement('div');
  row.className = 'cells';
  box.append(label, row);
  grid.append(box);
  for (let p = 0; p < 4; p++) {
    if (pals.length > 0 && !pals.includes(p)) continue;
    cells.push(makeCell(g, p, row));
  }
}

const bar = document.getElementById('bar')!;
const button = (text: string, f: () => void) => {
  const b = document.createElement('button');
  b.textContent = text;
  b.addEventListener('click', f);
  bar.append(b);
};
button('Special', () => all(ACTIONS.special));
button('Treat', () => all(ACTIONS.treat));
button('Dance', () => all(ACTIONS.dance));
button('Nap', () => all(ACTIONS.nap));
button('Think', () => all(ACTIONS.think));
button('Celebrate', () => all(ACTIONS.celebrate));
button('Angry', () => all(ACTIONS.angry));
button('Dizzy', () => all(ACTIONS.dizzy));
button('Wave', () => all(ACTIONS.wave));
button('Spin', () => all(ACTIONS.spin));
button('Hold / drop', () =>
  all((s) => {
    if (s.held) s.onDragEnd(0, 0);
    else s.onDragStart();
  }),
);
let waiting = 0;
button('Waiting 3', () => {
  waiting = waiting === 3 ? 0 : 3;
  all((s) => s.setWaiting(waiting));
});
const moods: Mood[] = ['NORMAL', 'HAPPY', 'LOVE', 'SURPRISED', 'DIZZY', 'SLEEP', 'ANGRY', 'THINKING'];
const sel = document.createElement('select');
sel.innerHTML = `<option value="">mood…</option>` + moods.map((m) => `<option value="${m}">${m}</option>`).join('');
sel.addEventListener('change', () => {
  const m = sel.value as Mood | '';
  all((s) => s.setMood(m || 'NORMAL', m ? 999 : 0));
});
bar.append(sel);

// ---- URL state ----

const mood = q.get('mood')?.toUpperCase() as Mood | undefined;
const action = q.get('do')?.toLowerCase();
const waitingQ = Number(q.get('waiting')) || 0;
for (const c of cells) {
  if (waitingQ > 0) c.sim.setWaiting(waitingQ);
  if (mood && moods.includes(mood)) c.sim.setMood(mood, 999);
  if (action && ACTIONS[action]) ACTIONS[action](c.sim);
  if (freezeAt !== null) {
    advance(c.sim, freezeAt);
    draw(c);
  } else start(c);
}
