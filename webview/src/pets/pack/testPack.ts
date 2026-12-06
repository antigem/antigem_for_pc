// Dev only (the `?mock` host and the pets gallery): picture pets drawn at runtime with plain canvas shapes, so the
// picture-pet player, Settings and the Pet Store can be clicked through without any real pack art in the repo.
// "Bloop" is an animated pixel-art blob with every state, reactions, moves, events and two colour looks; "Puff" is a
// smooth single-picture cloud (AntiGem's own body motion brings it to life).

type Ctx = CanvasRenderingContext2D;

export interface TestPackFiles {
  id: string;
  name: string;
  packJson: string;
  sheets: Record<string, string>;
  /** A store picture (its idle pose, bigger). */
  preview: string;
  pixelArt: boolean;
  animations: number;
  frames: number;
  states: string[];
  reactions: string[];
  looks: string[];
  emoji: string;
  treat: string;
  specialName: string;
  about: string;
  author: string;
}

// ---------------------------------------------------------------------------------------------- Bloop (pixel art)

interface Pose {
  dy?: number;
  lean?: number;
  sq?: number;
  eyes?: 'open' | 'blink' | 'happy' | 'x' | 'closed' | 'wide' | 'left' | 'right' | 'up' | 'angry';
  mouth?: 'smile' | 'open' | 'flat' | 'o' | 'frown' | 'munch';
  extra?: string[];
}

export interface BloopColors {
  body: string;
  dark: string;
  belly: string;
}

const PX = 32;
const COLS = 8;

function ell(c: Ctx, cx: number, cy: number, rx: number, ry: number, color: string) {
  c.fillStyle = color;
  for (let y = Math.floor(cy - ry - 1); y <= cy + ry + 1; y++)
    for (let x = Math.floor(cx - rx - 1); x <= cx + rx + 1; x++) {
      const dx = (x + 0.5 - cx) / rx;
      const dy = (y + 0.5 - cy) / ry;
      if (dx * dx + dy * dy <= 1) c.fillRect(x, y, 1, 1);
    }
}

function px(c: Ctx, color: string, pts: [number, number][]) {
  c.fillStyle = color;
  for (const [x, y] of pts) c.fillRect(x, y, 1, 1);
}

function drawBloop(c: Ctx, p: Pose, col: BloopColors) {
  const ink = '#1b1840';
  const cx = 16 + (p.lean ?? 0);
  const cy = 22 + (p.dy ?? 0);
  const sq = p.sq ?? 0;
  const rx = 9 + sq;
  const ry = 7.5 - sq;
  const ex = p.extra ?? [];
  // feet, antenna, body with outline, belly
  if (!ex.includes('nofeet')) {
    c.fillStyle = col.dark;
    c.fillRect(Math.round(cx - 6), Math.round(22 + ry), 4, 2);
    c.fillRect(Math.round(cx + 2), Math.round(22 + ry), 4, 2);
  }
  c.fillStyle = col.dark;
  const top = Math.round(cy - ry);
  c.fillRect(Math.round(cx), top - 3, 1, 3);
  ell(c, cx + 0.5, top - 4, 1.6, 1.6, '#ffd45e');
  ell(c, cx, cy, rx + 1, ry + 1, col.dark);
  ell(c, cx, cy, rx, ry, col.body);
  ell(c, cx, cy + 3, rx - 4, ry - 3.5, col.belly);
  // arms up (dance) or a laptop to type on
  if (ex.includes('arms')) {
    px(c, col.dark, [
      [Math.round(cx - rx - 2), Math.round(cy - 4)],
      [Math.round(cx - rx - 1), Math.round(cy - 3)],
      [Math.round(cx + rx + 1), Math.round(cy - 4)],
      [Math.round(cx + rx), Math.round(cy - 3)],
    ]);
  }
  // eyes
  const ey = Math.round(cy - 2);
  for (const sx of [Math.round(cx - 5), Math.round(cx + 3)]) {
    switch (p.eyes ?? 'open') {
      case 'blink':
      case 'closed':
        c.fillStyle = ink;
        c.fillRect(sx, ey + 1, 2, 1);
        break;
      case 'happy':
        px(c, ink, [
          [sx, ey + 1],
          [sx + 1, ey],
        ]);
        break;
      case 'x':
        px(c, ink, [
          [sx - 1, ey - 1],
          [sx + 1, ey - 1],
          [sx, ey],
          [sx - 1, ey + 1],
          [sx + 1, ey + 1],
        ]);
        break;
      case 'wide':
        c.fillStyle = '#ffffff';
        c.fillRect(sx - 1, ey - 1, 3, 3);
        c.fillStyle = ink;
        c.fillRect(sx, ey, 1, 1);
        break;
      case 'angry':
        c.fillStyle = '#ffffff';
        c.fillRect(sx, ey, 2, 2);
        c.fillStyle = ink;
        c.fillRect(sx + (sx < cx ? 1 : 0), ey + 1, 1, 1);
        // the brows slant down toward the middle
        c.fillRect(sx, ey - 1, 2, 1);
        c.fillRect(sx < cx ? sx + 1 : sx, ey - 2 + (sx < cx ? 1 : 0), 1, 1);
        break;
      default: {
        c.fillStyle = '#ffffff';
        c.fillRect(sx, ey - 1, 2, 3);
        c.fillStyle = ink;
        const look = p.eyes === 'left' ? 0 : p.eyes === 'right' ? 1 : sx < cx ? 1 : 0;
        c.fillRect(sx + look, p.eyes === 'up' ? ey - 1 : ey, 1, 2);
      }
    }
  }
  // mouth
  const my = Math.round(cy + 2);
  const mx = Math.round(cx);
  switch (p.mouth ?? 'smile') {
    case 'open':
      c.fillStyle = ink;
      c.fillRect(mx - 1, my, 3, 2);
      c.fillStyle = '#ff7a9a';
      c.fillRect(mx, my + 1, 1, 1);
      break;
    case 'munch':
      c.fillStyle = ink;
      c.fillRect(mx - 1, my + 1, 3, 1);
      break;
    case 'o':
      c.fillStyle = ink;
      c.fillRect(mx - 1, my, 2, 2);
      break;
    case 'flat':
      c.fillStyle = ink;
      c.fillRect(mx - 1, my + 1, 3, 1);
      break;
    case 'frown':
      px(c, ink, [
        [mx - 2, my + 2],
        [mx - 1, my + 1],
        [mx, my + 1],
        [mx + 1, my + 2],
      ]);
      break;
    default:
      px(c, ink, [
        [mx - 2, my],
        [mx - 1, my + 1],
        [mx, my + 1],
        [mx + 1, my],
      ]);
  }
  // cheeks
  if (p.eyes === 'happy' || ex.includes('blush')) px(c, '#ff8fb8', [[Math.round(cx - 7), my - 1], [Math.round(cx + 6), my - 1]]);
  // overlays
  for (const e of ex) {
    if (e.startsWith('dots')) {
      const n = +e.slice(4);
      const dots: [number, number, number][] = [
        [22, 10, 1],
        [25, 7, 2],
        [28, 3, 3],
      ];
      dots.slice(0, n).forEach(([x, y, s]) => ell(c, x + s / 2, y + s / 2, s / 2 + 0.3, s / 2 + 0.3, '#e8e6ff'));
    } else if (e === 'bang') {
      c.fillStyle = '#f5a524';
      c.fillRect(25, 2, 2, 6);
      c.fillRect(25, 9, 2, 2);
    } else if (e === 'z1' || e === 'z2') {
      const o = e === 'z2' ? -2 : 0;
      px(c, '#a9b4ff', [
        [23, 6 + o],
        [24, 6 + o],
        [25, 6 + o],
        [24, 7 + o],
        [23, 8 + o],
        [24, 8 + o],
        [25, 8 + o],
      ]);
    } else if (e === 'heart') {
      px(c, '#ff5c8a', [
        [24, 4],
        [26, 4],
        [23, 5],
        [24, 5],
        [25, 5],
        [26, 5],
        [27, 5],
        [24, 6],
        [25, 6],
        [26, 6],
        [25, 7],
      ]);
    } else if (e === 'spark1' || e === 'spark2') {
      const [x, y] = e === 'spark1' ? [5, 6] : [26, 9];
      px(c, '#ffe27a', [
        [x, y - 1],
        [x - 1, y],
        [x, y],
        [x + 1, y],
        [x, y + 1],
      ]);
    } else if (e === 'laptop' || e === 'laptop2') {
      c.fillStyle = '#5d6475';
      c.fillRect(9, 25, 14, 5);
      c.fillStyle = '#9aa4b8';
      c.fillRect(8, 29, 16, 2);
      c.fillStyle = e === 'laptop2' ? '#7ef0c0' : '#5ad1ff';
      c.fillRect(11, 26, e === 'laptop2' ? 7 : 5, 1);
      c.fillRect(11, 28, e === 'laptop2' ? 4 : 8, 1);
    } else if (e === 'sweat') {
      px(c, '#7fd3ff', [
        [Math.round(cx + rx - 1), Math.round(cy - ry + 1)],
        [Math.round(cx + rx - 1), Math.round(cy - ry + 2)],
        [Math.round(cx + rx), Math.round(cy - ry + 2)],
      ]);
    } else if (e === 'cookie') {
      ell(c, mx + 0.5, my + 4, 2.5, 2, '#c98b4a');
      px(c, '#5a3a1a', [
        [mx - 1, my + 3],
        [mx + 1, my + 4],
      ]);
    } else if (e === 'vein') {
      px(c, '#ff4d4d', [
        [Math.round(cx + 5), Math.round(cy - ry + 1)],
        [Math.round(cx + 7), Math.round(cy - ry + 1)],
        [Math.round(cx + 6), Math.round(cy - ry + 2)],
      ]);
    }
  }
}

/** Bloop's poses (cells in order) and animations: [name, cells, ms per frame, loop]. */
const BLOOP_POSES: Record<string, Pose> = {
  idle: {},
  breathe: { sq: 1 },
  blink: { eyes: 'blink' },
  lookL: { eyes: 'left', lean: -1 },
  lookR: { eyes: 'right', lean: 1 },
  think1: { eyes: 'up', mouth: 'flat', extra: ['dots1'] },
  think2: { eyes: 'up', mouth: 'flat', extra: ['dots2'] },
  think3: { eyes: 'up', mouth: 'flat', extra: ['dots3'] },
  type1: { eyes: 'open', mouth: 'flat', dy: 0, extra: ['laptop', 'nofeet'] },
  type2: { eyes: 'open', mouth: 'flat', dy: -1, extra: ['laptop2', 'nofeet'] },
  rush1: { eyes: 'wide', mouth: 'o', extra: ['laptop', 'sweat', 'nofeet'] },
  rush2: { eyes: 'wide', mouth: 'o', dy: -1, extra: ['laptop2', 'sweat', 'nofeet'] },
  notify1: { eyes: 'wide', mouth: 'o', extra: ['bang'] },
  notify2: { eyes: 'wide', mouth: 'o', dy: -1, extra: ['bang'] },
  yay1: { eyes: 'happy', mouth: 'open', dy: -2, extra: ['arms', 'spark1'] },
  yay2: { eyes: 'happy', mouth: 'open', dy: -5, extra: ['arms', 'spark2'] },
  oops1: { eyes: 'x', mouth: 'frown', lean: -1 },
  oops2: { eyes: 'x', mouth: 'frown', lean: 1 },
  sleep1: { eyes: 'closed', mouth: 'flat', sq: 1, extra: ['z1'] },
  sleep2: { eyes: 'closed', mouth: 'flat', extra: ['z2'] },
  wake1: { eyes: 'blink', mouth: 'o' },
  wake2: { eyes: 'wide', mouth: 'o', dy: -2 },
  tapL: { eyes: 'wide', mouth: 'o', lean: -3, sq: 2 },
  tapR: { eyes: 'wide', mouth: 'o', lean: 3, sq: 2 },
  tick1: { eyes: 'happy', mouth: 'open', lean: -1, extra: ['blush'] },
  tick2: { eyes: 'happy', mouth: 'open', lean: 1, sq: 1, extra: ['blush'] },
  dance1: { eyes: 'happy', lean: -3, dy: -2, extra: ['arms'] },
  dance2: { eyes: 'happy', extra: ['arms'] },
  dance3: { eyes: 'happy', lean: 3, dy: -2, extra: ['arms'] },
  walk1: { eyes: 'right', lean: 1, dy: -1 },
  walk2: { eyes: 'right', lean: 1, sq: 1 },
  love1: { eyes: 'happy', extra: ['heart', 'blush'] },
  love2: { eyes: 'happy', dy: -1, extra: ['heart', 'blush'] },
  munch1: { eyes: 'up', mouth: 'open', extra: ['cookie'] },
  munch2: { eyes: 'happy', mouth: 'munch', sq: 1 },
  bounce1: { sq: 2, eyes: 'happy' },
  bounce2: { dy: -7, eyes: 'happy', mouth: 'open', extra: ['spark1', 'spark2'] },
  angry1: { eyes: 'angry', mouth: 'frown', extra: ['vein'] },
  angry2: { eyes: 'angry', mouth: 'frown', lean: 1, extra: ['vein'] },
};

const BLOOP_ANIMS: [string, string[], number, boolean][] = [
  ['idle', ['idle', 'breathe', 'idle', 'breathe', 'blink'], 520, true],
  ['look', ['lookL', 'lookL', 'lookR', 'lookR', 'idle'], 360, false],
  ['think', ['think1', 'think2', 'think3', 'think3'], 420, true],
  ['type', ['type1', 'type2'], 220, true],
  ['rush', ['rush1', 'rush2'], 110, true],
  ['notify', ['notify1', 'notify2'], 320, true],
  ['yay', ['yay1', 'yay2', 'yay1', 'idle'], 200, true],
  ['oops', ['oops1', 'oops2'], 180, true],
  ['sleep', ['sleep1', 'sleep2'], 900, true],
  ['wake', ['sleep2', 'wake1', 'wake2', 'idle'], 260, false],
  ['tapLeft', ['tapL', 'tapL', 'idle'], 140, false],
  ['tapRight', ['tapR', 'tapR', 'idle'], 140, false],
  ['tickle', ['tick1', 'tick2', 'tick1', 'tick2'], 120, true],
  ['dance', ['dance1', 'dance2', 'dance3', 'dance2'], 210, true],
  ['walk', ['walk1', 'walk2'], 170, true],
  ['love', ['love1', 'love2'], 300, true],
  ['munch', ['munch1', 'munch2', 'munch1', 'munch2', 'love1'], 260, false],
  ['bounce', ['bounce1', 'bounce2', 'bounce1', 'idle'], 180, false],
  ['huff', ['angry1', 'angry2'], 160, true],
];

function sheetCanvas(cells: number, w: number, h: number, cols: number): [HTMLCanvasElement, Ctx] {
  const canvas = document.createElement('canvas');
  canvas.width = cols * w;
  canvas.height = Math.ceil(cells / cols) * h;
  return [canvas, canvas.getContext('2d')!];
}

/** A Bloop-shaped pixel pet in [col] colours (the mock's packs: Bloop, and Sprout for Import / the store). */
export function makeBloop(id: string, name: string, col: BloopColors, emoji = '🫧'): TestPackFiles {
  const poseNames = Object.keys(BLOOP_POSES);
  const [canvas, c] = sheetCanvas(poseNames.length, PX, PX, COLS);
  poseNames.forEach((n, i) => {
    c.save();
    c.translate((i % COLS) * PX, Math.floor(i / COLS) * PX);
    drawBloop(c, BLOOP_POSES[n], col);
    c.restore();
  });
  const animations: Record<string, unknown> = {};
  let frames = 0;
  for (const [an, cells, ms, loop] of BLOOP_ANIMS) {
    frames += cells.length;
    animations[an] = {
      sheet: 'bloop.png',
      frameW: PX,
      frameH: PX,
      cols: COLS,
      box: { x: 0, y: 0, w: PX, h: PX },
      loop,
      frames: cells.map((cell, k) => ({ i: poseNames.indexOf(cell), ms: an === 'idle' && cell === 'blink' ? 160 : an === 'idle' && k === 0 ? 900 : ms })),
    };
  }
  const states = { idle: ['idle'], thinking: ['think'], working: ['type'], notification: ['notify'], attention: ['yay'], error: ['oops'], sleeping: ['sleep'], waking: ['wake'] };
  const json = {
    schema: 1,
    id,
    name,
    author: 'AntiGem test kit',
    license: 'CC0-1.0',
    source: 'https://example.com/antigem-test-pets',
    description: `${name}: a test pet drawn by the mock host at runtime.`,
    pixelArt: true,
    scale: 1,
    canvas: { w: PX, h: PX },
    anchor: { x: 16, baseline: 31 },
    contentBox: { x: 6, y: 10, w: 20, h: 21 },
    animations,
    states,
    tiers: { working: [{ min: 3, anim: 'rush' }, { min: 1, anim: 'type' }] },
    reactions: { tapLeft: 'tapLeft', tapRight: 'tapRight', tickle: 'tickle', annoyed: 'huff' },
    roam: { anim: 'walk', faces: 'right' },
    idlePool: { anims: [{ anim: 'look', ms: 1800, weight: 2 }] },
    bonus: { attention: { anims: ['bounce'], chance: 0.5 } },
    timings: { playMs: { tickle: 960 } },
    antigem: {
      version: 1,
      emoji,
      tag: 'A bouncy test blob',
      about: `${name} is drawn by the dev mock: every state, taps, tickles, moves and two colour looks.`,
      treat: '🍪',
      special: { name: 'Boing', emoji: '✨', anim: 'bounce', line: 'Boing! ✨' },
      moves: { dance: 'dance', eat: 'munch', love: 'love', angry: 'huff', look: 'look', happy: 'tickle' },
      lines: { hello: [`Blub! I'm ${name} ${emoji}`], work: ['Typing typing… ⌨️'], done: ['Done! 🎉'], waiting: ['{chat} needs you! ❗'], name: [`I'm {name}! ${emoji}`] },
      events: {
        munch: [{ frame: 4, fx: 'hearts', count: 3, say: 'Yum! 🍪' }],
        bounce: [{ frame: 1, fx: 'sparkles', count: 5 }],
        love: [{ frame: 0, fx: 'hearts', count: 2 }],
      },
      looks: [
        { name: 'Mint', hue: -110, sat: 0.9, bright: 0.05, contrast: 1 },
        { name: 'Night', hue: -25, sat: 0.6, bright: -0.2, contrast: 1.1 },
      ],
    },
  };
  return {
    id,
    name,
    packJson: JSON.stringify(json, null, 1),
    sheets: { 'bloop.png': canvas.toDataURL('image/png') },
    preview: previewOf(canvas, 0, 0, PX, PX, 4, true),
    pixelArt: true,
    animations: BLOOP_ANIMS.length,
    frames,
    states: Object.keys(states),
    reactions: ['tapLeft', 'tapRight', 'tickle', 'annoyed'],
    looks: ['Mint', 'Night'],
    emoji,
    treat: '🍪',
    specialName: 'Boing',
    about: json.antigem.about,
    author: json.author,
  };
}

// ---------------------------------------------------------------------------------------------- Puff (smooth, one picture)

function drawPuff(c: Ctx, asleep: boolean) {
  const g = c.createRadialGradient(56, 62, 8, 64, 72, 60);
  g.addColorStop(0, '#ffffff');
  g.addColorStop(1, '#c9d6ff');
  c.fillStyle = g;
  c.strokeStyle = '#7c8ccf';
  c.lineWidth = 3;
  c.beginPath();
  for (const [x, y, r] of [
    [40, 80, 26],
    [64, 64, 32],
    [90, 80, 24],
    [64, 92, 22],
  ] as const) {
    c.moveTo(x + r, y);
    c.arc(x, y, r, 0, Math.PI * 2);
  }
  c.fill();
  c.beginPath();
  c.arc(64, 64, 32, Math.PI * 1.05, Math.PI * 1.95);
  c.stroke();
  c.fillStyle = '#2e2a6b';
  if (asleep) {
    c.fillRect(46, 72, 10, 3);
    c.fillRect(72, 72, 10, 3);
  } else {
    c.beginPath();
    c.ellipse(51, 72, 5, 7, 0, 0, Math.PI * 2);
    c.ellipse(77, 72, 5, 7, 0, 0, Math.PI * 2);
    c.fill();
    c.fillStyle = '#ffffff';
    c.fillRect(49, 68, 3, 3);
    c.fillRect(75, 68, 3, 3);
  }
  c.fillStyle = 'rgba(255,143,184,0.6)';
  c.beginPath();
  c.ellipse(40, 84, 7, 4, 0, 0, Math.PI * 2);
  c.ellipse(88, 84, 7, 4, 0, 0, Math.PI * 2);
  c.fill();
  c.strokeStyle = '#2e2a6b';
  c.lineWidth = 2.5;
  c.beginPath();
  c.arc(64, 82, 5, 0.15 * Math.PI, 0.85 * Math.PI);
  c.stroke();
}

export function makePuff(): TestPackFiles {
  const [canvas, c] = sheetCanvas(2, 128, 128, 2);
  drawPuff(c, false);
  c.save();
  c.translate(128, 0);
  drawPuff(c, true);
  c.restore();
  const anim = (cell: number) => ({ sheet: 'puff.png', frameW: 128, frameH: 128, cols: 2, box: { x: 0, y: 0, w: 128, h: 128 }, frames: [{ i: cell, ms: 1000 }] });
  const json = {
    schema: 1,
    id: 'puff',
    name: 'Puff',
    author: 'AntiGem test kit',
    license: 'CC0-1.0',
    pixelArt: false,
    canvas: { w: 128, h: 128 },
    anchor: { x: 64, baseline: 114 },
    contentBox: { x: 14, y: 30, w: 100, h: 84 },
    animations: { idle: anim(0), nap: anim(1) },
    states: { idle: ['idle'], sleeping: ['nap'] },
    antigem: { emoji: '☁️', treat: '💧', about: 'One smooth picture: AntiGem bobs, squashes and tilts it.', lines: { hello: ['Puff puff! ☁️'] } },
  };
  return {
    id: 'puff',
    name: 'Puff',
    packJson: JSON.stringify(json),
    sheets: { 'puff.png': canvas.toDataURL('image/png') },
    preview: previewOf(canvas, 0, 0, 128, 128, 1, false),
    pixelArt: false,
    animations: 2,
    frames: 2,
    states: ['idle', 'sleeping'],
    reactions: [],
    looks: [],
    emoji: '☁️',
    treat: '💧',
    specialName: '',
    about: json.antigem.about,
    author: json.author,
  };
}

/** One cell of [sheet] scaled ×[zoom] as a PNG data URL (the store's pictures). */
function previewOf(sheet: HTMLCanvasElement, sx: number, sy: number, w: number, h: number, zoom: number, pixel: boolean): string {
  const c = document.createElement('canvas');
  c.width = w * zoom;
  c.height = h * zoom;
  const ctx = c.getContext('2d')!;
  ctx.imageSmoothingEnabled = !pixel;
  ctx.drawImage(sheet, sx, sy, w, h, 0, 0, w * zoom, h * zoom);
  return c.toDataURL('image/png');
}

export const BLOOP_COLORS: BloopColors = { body: '#8b6cff', dark: '#3b2a8f', belly: '#c9bbff' };
export const SPROUT_COLORS: BloopColors = { body: '#5fd38a', dark: '#1f6b43', belly: '#c8f5d8' };
export const PEBBLE_COLORS: BloopColors = { body: '#a7b0bf', dark: '#4a5263', belly: '#e1e5ec' };
