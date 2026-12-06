// Dev only: the mock host's side of the custom Jarvis avatar (src/core/jarvis/avatar.ts kept in memory). Pictures
// picked in the browser are cropped and saved as in VS Code; "Import a folder" pretends the folder had idle.png and
// thinking.jpg (drawn here).
//   ?jarvisavatar   the avatar on, with drawn idle / thinking / banner pictures (drawer icons, panel orb, badge)
//   ?jarvislook     open Settings → Jarvis → Screen & look after start
import type { HostToView, JarvisAvatarSlot, JarvisState, ViewToHost } from '@shared/protocol';

type Post = (m: HostToView) => void;

const params = new URLSearchParams(location.search);
const SLOTS: JarvisAvatarSlot[] = ['idle', 'thinking', 'banner'];

/** A made-up photo: a gradient, a few soft blobs and a big emoji off-centre (so cropping has something to do). */
function samplePhoto(colors: [string, string], emoji: string, w = 900, h = 640): HTMLCanvasElement {
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const ctx = c.getContext('2d')!;
  const g = ctx.createLinearGradient(0, 0, w, h);
  g.addColorStop(0, colors[0]);
  g.addColorStop(1, colors[1]);
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, w, h);
  for (let i = 0; i < 7; i++) {
    ctx.fillStyle = `rgba(255, 255, 255, ${0.06 + (i % 3) * 0.04})`;
    ctx.beginPath();
    ctx.arc(((i * 137) % w) + 40, ((i * 241) % h) + 30, 60 + ((i * 53) % 90), 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.font = `${Math.round(h * 0.62)}px "Apple Color Emoji","Segoe UI Emoji","Noto Color Emoji",sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(emoji, w * 0.56, h * 0.54);
  return c;
}

/** The round 288 px picture cut from the middle (what a folder import makes). */
function roundOf(src: HTMLCanvasElement): string {
  const o = 288;
  const s = o / Math.min(src.width, src.height);
  const c = document.createElement('canvas');
  c.width = o;
  c.height = o;
  const ctx = c.getContext('2d')!;
  ctx.beginPath();
  ctx.arc(o / 2, o / 2, o / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.drawImage(src, o / 2 - (src.width * s) / 2, o / 2 - (src.height * s) / 2, src.width * s, src.height * s);
  return c.toDataURL('image/png');
}

const SAMPLES: Record<JarvisAvatarSlot, () => HTMLCanvasElement> = {
  idle: () => samplePhoto(['#4f46e5', '#ec4899'], '😎'),
  thinking: () => samplePhoto(['#7c3aed', '#0ea5e9'], '🤔'),
  banner: () => samplePhoto(['#0f766e', '#facc15'], '🦊'),
};

export function createMockJarvisAvatar(post: Post, jstate: JarvisState) {
  const rounds: Partial<Record<JarvisAvatarSlot, string>> = {};
  const sources: Partial<Record<JarvisAvatarSlot, string>> = {};
  let enabled = params.has('jarvisavatar');
  let scale = 0.92;
  let version = 1;
  if (enabled)
    for (const s of SLOTS) {
      const src = SAMPLES[s]();
      rounds[s] = roundOf(src);
      sources[s] = src.toDataURL('image/jpeg', 0.9);
    }

  const view = () => ({ enabled, scale, version, slots: enabled ? SLOTS.filter((s) => rounds[s]) : [] });
  jstate.avatar = view();
  const push = () => {
    jstate.avatar = view();
    setTimeout(() => post({ type: 'jarvis', state: { avatar: JSON.parse(JSON.stringify(jstate.avatar)) } }), 120);
  };
  const answer = (reqId: string, r: Omit<Extract<HostToView, { type: 'jarvisAvatarDone' }>, 'type' | 'reqId'>, delay = 80) =>
    setTimeout(() => post({ type: 'jarvisAvatarDone', reqId, ...r }), delay);

  return {
    ready() {
      if (params.has('jarvislook')) setTimeout(() => post({ type: 'jarvisNavigate', screen: 'settings', settingsPage: 'local:jarvis.look' }), 700);
    },
    handle(m: ViewToHost): boolean {
      if (m.type !== 'jarvisAvatar') return false;
      const slot = m.slot && SLOTS.includes(m.slot) ? m.slot : null;
      switch (m.action) {
        case 'files':
          answer(m.reqId, { ok: true, pictures: { ...rounds } });
          break;
        case 'source':
          answer(m.reqId, slot ? { ok: true, source: sources[slot] ?? null } : { ok: false, error: 'no slot' });
          break;
        case 'save':
          if (!slot || !m.round?.startsWith('data:image/png;base64,') || !m.source?.startsWith('data:image/jpeg;base64,')) {
            answer(m.reqId, { ok: false, error: 'not a picture' });
            break;
          }
          rounds[slot] = m.round;
          sources[slot] = m.source;
          enabled = true;
          version++;
          push();
          answer(m.reqId, { ok: true });
          break;
        case 'remove':
          if (slot) {
            delete rounds[slot];
            delete sources[slot];
            version++;
            push();
          }
          answer(m.reqId, { ok: true });
          break;
        case 'set':
          if (typeof m.on === 'boolean') enabled = m.on;
          if (typeof m.scale === 'number') scale = Math.round(Math.max(0.6, Math.min(1, m.scale)) * 100) / 100;
          push();
          answer(m.reqId, { ok: true });
          break;
        case 'pickFolder': {
          // the "folder": idle.png and thinking.jpg (the view cuts them round and saves them)
          const files: Partial<Record<JarvisAvatarSlot, string>> = {
            idle: samplePhoto(['#16a34a', '#2563eb'], '🐼', 640, 900).toDataURL('image/png'),
            thinking: samplePhoto(['#ea580c', '#9333ea'], '🧠').toDataURL('image/jpeg', 0.9),
          };
          answer(m.reqId, { ok: true, files }, 500);
          break;
        }
      }
      return true;
    },
  };
}
