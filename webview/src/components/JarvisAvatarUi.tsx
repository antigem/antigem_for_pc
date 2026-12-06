// Settings → Jarvis → Screen & look: the custom avatar (the app's JarvisAvatarSection in JarvisSettingsScreen.kt and
// ui/jarvis/JarvisAvatarUi.kt). The switch, one picture per state (click an empty one: pick and crop; a filled one:
// Change / Adjust / Remove), the picture's size in the orb with a live orb, and Import a folder. The view opens, crops
// and cuts the pictures round on a canvas; the host checks and keeps the files (src/core/jarvis/avatar.ts).
// The app's Listening / Speaking (voice orb) and Needs you (floating orb) pictures are left out: VS Code draws neither.
import { createEffect, createSignal, createUniqueId, For, on, onCleanup, Show } from 'solid-js';
import type { JarvisAvatarSlot } from '@shared/protocol';
import { jarvis } from '../state/jarvis';
import { avatarRequest } from '../state/jarvisAvatar';
import { showToast } from '../state/store';
import { Dialog, DropdownMenu } from '../ui/primitives';
import { JARVIS_CYAN, JarvisBot } from './JarvisBot';
import { MSwitch } from './Settings';
import '../styles/jarvisavatar.css';

/** The page's id (Settings → Jarvis links to it; the view draws it). */
export const LOCAL_JARVIS_LOOK = 'local:jarvis.look';

// the app's en.json (jarvis.settings.*), "tap" → "click", "phone" → "computer"
const T = {
  customAvatar: 'Custom avatar',
  customAvatarHint:
    'Your own picture instead of the robot on the orb, the panel and the Jarvis icons. Turn it off to see the robot again: your pictures are kept.',
  slotsHint: 'Idle is used for every state without its own picture. Click a picture to change, adjust or remove it.',
  noIdleHint: 'Add an idle picture: until then Jarvis shows the robot while idle.',
  size: 'Picture size in the orb',
  importFolder: 'Import a folder',
  importFolderHint: 'Uses the pictures named idle, thinking and banner (PNG, JPG…), centred. Click one afterwards to adjust it.',
  imported: (n: number) => (n === 1 ? `Imported ${n} picture` : `Imported ${n} pictures`),
  noneFound: 'No picture in this folder is named idle, thinking or banner.',
  couldNotRead: "Couldn't open this picture.",
  couldNotSave: "Couldn't save the picture.",
  noPicker: 'No app on this computer can pick it.',
  change: 'Change',
  adjust: 'Adjust',
  remove: 'Remove',
  adjustTitle: 'Crop your Jarvis picture',
  adjustHint: 'Drag to move it, scroll, pinch or use the slider to zoom. The circle is what Jarvis shows.',
  rotate: 'Rotate',
  reset: 'Reset',
  cancel: 'Cancel',
  save: 'Save',
};

const SLOTS: { slot: JarvisAvatarSlot; label: string }[] = [
  { slot: 'idle', label: 'Idle' },
  { slot: 'thinking', label: 'Thinking' },
  { slot: 'banner', label: 'Banner' },
];

/** Side of a saved round picture (the app's OUT_PX) and the longest side of a kept original (SRC_MAX). */
const OUT_PX = 288;
const SRC_MAX = 1280;
const MAX_ZOOM = 6;
/** A picked file bigger than this is not opened (a browser would decode it whole). */
const FILE_MAX_BYTES = 60 * 1024 * 1024;

// ------------------------------------------------------------------------------------------------ pictures

/**
 * Opens a picture (a picked file or a data URL) at most SRC_MAX px on its longest side, upright (the browser applies a
 * camera's rotation). Only the first frame of an animated one. Null when it can't be read.
 */
function openPicture(src: Blob | string): Promise<HTMLCanvasElement | null> {
  return new Promise((resolve) => {
    const url = typeof src === 'string' ? src : URL.createObjectURL(src);
    const done = (c: HTMLCanvasElement | null) => {
      if (typeof src !== 'string') URL.revokeObjectURL(url);
      resolve(c);
    };
    const img = new Image();
    img.onload = () => {
      try {
        const w = img.naturalWidth;
        const h = img.naturalHeight;
        if (!w || !h) return done(null);
        const k = Math.min(1, SRC_MAX / Math.max(w, h));
        const c = document.createElement('canvas');
        c.width = Math.max(1, Math.round(w * k));
        c.height = Math.max(1, Math.round(h * k));
        const ctx = c.getContext('2d');
        if (!ctx) return done(null);
        ctx.imageSmoothingQuality = 'high';
        ctx.drawImage(img, 0, 0, c.width, c.height);
        // a picture the canvas can't give back fails here, not on Save
        ctx.getImageData(0, 0, 1, 1);
        done(c);
      } catch {
        done(null);
      }
    };
    img.onerror = () => done(null);
    img.src = url;
  });
}

/** [src] turned a quarter to the right (the crop screen's Rotate). */
function rotate90(src: HTMLCanvasElement): HTMLCanvasElement | null {
  try {
    const c = document.createElement('canvas');
    c.width = src.height;
    c.height = src.width;
    const ctx = c.getContext('2d');
    if (!ctx) return null;
    ctx.translate(c.width, 0);
    ctx.rotate(Math.PI / 2);
    ctx.drawImage(src, 0, 0);
    return c;
  } catch {
    return null;
  }
}

/**
 * Cuts the round picture out of [src] as the crop screen shows it (JarvisAvatar.renderRound): a square viewport of
 * [viewport] px, the picture drawn at [scale] (picture px → viewport px) with its centre moved by ([offX], [offY]) from the
 * viewport's centre. A PNG data URL, OUT_PX square, transparent outside the circle.
 */
function renderRound(src: HTMLCanvasElement, viewport: number, scale: number, offX: number, offY: number): string {
  const o = OUT_PX;
  const k = o / viewport;
  const w = src.width * scale * k;
  const h = src.height * scale * k;
  const c = document.createElement('canvas');
  c.width = o;
  c.height = o;
  const ctx = c.getContext('2d');
  if (!ctx) throw new Error('no canvas');
  ctx.beginPath();
  ctx.arc(o / 2, o / 2, o / 2, 0, Math.PI * 2);
  ctx.clip();
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, o / 2 + offX * k - w / 2, o / 2 + offY * k - h / 2, w, h);
  return c.toDataURL('image/png');
}

/** The round picture filling the circle, centred (folder import: adjust it later). */
const renderCentered = (src: HTMLCanvasElement) => renderRound(src, OUT_PX, OUT_PX / Math.max(1, Math.min(src.width, src.height)), 0, 0);

/** The original kept for Adjust (the app keeps it as a JPEG too). */
const sourceJpeg = (src: HTMLCanvasElement) => src.toDataURL('image/jpeg', 0.9);

// ------------------------------------------------------------------------------------------------ crop screen

/**
 * Crop screen for a new or existing picture (AvatarCropDialog): drag to move it, scroll / pinch / the slider to zoom,
 * rotate in quarter turns; the circle shows what the orb will show. [onSave] gets the (possibly rotated) original and
 * the round result.
 */
function AvatarCropDialog(props: { source: HTMLCanvasElement; onDismiss: () => void; onSave: (source: HTMLCanvasElement, round: string) => void }) {
  const [src, setSrc] = createSignal(props.source);
  const [zoom, setZoom] = createSignal(1);
  const [off, setOff] = createSignal({ x: 0, y: 0 });
  const [busy, setBusy] = createSignal(false);
  // fits a narrow side bar or a short window too: the buttons below need about 260 px
  const sideFor = () => Math.round(Math.max(140, Math.min(320, window.innerWidth - 96, window.innerHeight - 260)));
  const [side, setSide] = createSignal(sideFor());
  const onResize = () => setSide(sideFor());
  window.addEventListener('resize', onResize);
  onCleanup(() => window.removeEventListener('resize', onResize));

  /** viewport px per picture px at zoom 1: the picture's short side fills the square. */
  const base = () => side() / Math.max(1, Math.min(src().width, src().height));
  const clamp = (o: { x: number; y: number }, z: number) => {
    const mx = Math.max(0, (src().width * base() * z - side()) / 2);
    const my = Math.max(0, (src().height * base() * z - side()) / 2);
    return { x: Math.max(-mx, Math.min(mx, o.x)), y: Math.max(-my, Math.min(my, o.y)) };
  };
  /** detectTransformGestures: zoom about the centre by [gz], then move by the pan. */
  const apply = (gz: number, px: number, py: number) => {
    if (busy()) return;
    const z0 = zoom();
    const z = Math.max(1, Math.min(MAX_ZOOM, z0 * gz));
    const o = off();
    setOff(clamp({ x: o.x * (z / z0) + px, y: o.y * (z / z0) + py }, z));
    setZoom(z);
  };

  // the Dialog's portal makes its content after this component's own effects ran: the canvas comes as a signal
  const [canvas, setCanvas] = createSignal<HTMLCanvasElement>();
  createEffect(() => {
    const el = canvas();
    const s = side();
    const pic = src();
    const z = zoom();
    const o = off();
    if (!el) return;
    const dpr = Math.max(1, Math.min(3, window.devicePixelRatio || 1));
    el.width = Math.round(s * dpr);
    el.height = Math.round(s * dpr);
    const ctx = el.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, s, s);
    const k = base() * z;
    const w = pic.width * k;
    const h = pic.height * k;
    ctx.imageSmoothingQuality = 'high';
    ctx.drawImage(pic, s / 2 + o.x - w / 2, s / 2 + o.y - h / 2, w, h);
    // outside the circle darkened, the circle's edge drawn
    ctx.beginPath();
    ctx.rect(0, 0, s, s);
    ctx.arc(s / 2, s / 2, s / 2, 0, Math.PI * 2);
    ctx.fillStyle = 'rgba(0, 0, 0, 0.6)';
    ctx.fill('evenodd');
    ctx.beginPath();
    ctx.arc(s / 2, s / 2, s / 2 - 1, 0, Math.PI * 2);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 1.5;
    ctx.stroke();
  });

  // drag with one pointer, pinch with two (a touch screen)
  const pointers = new Map<number, { x: number; y: number }>();
  const onDown = (e: PointerEvent & { currentTarget: HTMLCanvasElement }) => {
    if (busy()) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  };
  const onMove = (e: PointerEvent) => {
    const p = pointers.get(e.pointerId);
    if (!p) return;
    const now = { x: e.clientX, y: e.clientY };
    const other = [...pointers.entries()].find(([id]) => id !== e.pointerId)?.[1];
    if (other) {
      const d0 = Math.hypot(p.x - other.x, p.y - other.y);
      const d1 = Math.hypot(now.x - other.x, now.y - other.y);
      apply(d0 > 0 ? d1 / d0 : 1, (now.x - p.x) / 2, (now.y - p.y) / 2);
    } else apply(1, now.x - p.x, now.y - p.y);
    pointers.set(e.pointerId, now);
  };
  const onUp = (e: PointerEvent) => pointers.delete(e.pointerId);
  // the wheel zooms (a trackpad pinch comes as ctrl + wheel); not passive, so the page doesn't scroll
  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    apply(Math.exp(-e.deltaY * (e.ctrlKey ? 0.01 : 0.002)), 0, 0);
  };
  createEffect(() => {
    const el = canvas();
    if (!el) return;
    el.addEventListener('wheel', onWheel, { passive: false });
    onCleanup(() => el.removeEventListener('wheel', onWheel));
  });

  const save = () => {
    if (busy()) return;
    setBusy(true);
    let round: string;
    try {
      round = renderRound(src(), side(), base() * zoom(), off().x, off().y);
    } catch {
      setBusy(false);
      showToast(T.couldNotSave, 'error');
      return;
    }
    props.onSave(src(), round);
  };

  return (
    <Dialog
      open
      onClose={() => !busy() && props.onDismiss()}
      title={T.adjustTitle}
      actions={
        <>
          <button class="text-btn" disabled={busy()} onClick={props.onDismiss}>
            {T.cancel}
          </button>
          <button class="filled-btn" disabled={busy()} onClick={save}>
            {T.save}
          </button>
        </>
      }
    >
      <div class="jva-crop-body">
        <canvas
          ref={setCanvas}
          class="jva-crop"
          style={{ width: `${side()}px`, height: `${side()}px` }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerCancel={onUp}
          onLostPointerCapture={onUp}
        />
        <div class="hint jva-crop-hint">{T.adjustHint}</div>
        <input
          class="m-slider jva-crop-zoom"
          type="range"
          min="1"
          max={MAX_ZOOM}
          step="0.01"
          aria-label="Zoom"
          disabled={busy()}
          value={zoom()}
          style={{ '--fill': `${((zoom() - 1) / (MAX_ZOOM - 1)) * 100}%` }}
          onInput={(e) => apply(+e.currentTarget.value / zoom(), 0, 0)}
        />
        <div class="jva-crop-tools">
          <button
            class="text-btn"
            disabled={busy()}
            onClick={() => {
              const t = rotate90(src());
              if (!t) return;
              setSrc(t);
              setZoom(1);
              setOff({ x: 0, y: 0 });
            }}
          >
            {T.rotate}
          </button>
          <button
            class="text-btn"
            disabled={busy()}
            onClick={() => {
              setZoom(1);
              setOff({ x: 0, y: 0 });
            }}
          >
            {T.reset}
          </button>
        </div>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------ the orb preview

/** IdleOrb with the picture at the size being chosen (the slider's live preview); the robot without an idle picture. */
function PreviewOrb(props: { size: number; picture: string | null; fill: number }) {
  const id = createUniqueId();
  const R = () => props.size / 2;
  const r = () => R() * 0.86 * Math.max(0.6, Math.min(1, props.fill));
  return (
    <div class="jva-orb" style={{ width: `${props.size}px`, height: `${props.size}px` }} aria-hidden="true">
      <svg width={props.size} height={props.size} viewBox={`0 0 ${props.size} ${props.size}`}>
        <defs>
          <radialGradient id={`jva${id}`} gradientUnits="userSpaceOnUse" cx={R()} cy={R()} r={R()}>
            <stop offset="0" stop-color="rgba(24, 38, 64, 0.941)" />
            <stop offset="1" stop-color="rgba(10, 15, 28, 0.941)" />
          </radialGradient>
        </defs>
        <circle cx={R()} cy={R() + R() * 0.08} r={R()} fill="rgba(0, 0, 0, 0.28)" />
        <circle cx={R()} cy={R()} r={R() * 0.96} fill={`url(#jva${id})`} />
        <circle cx={R()} cy={R()} r={R() * 0.92} fill="none" stroke={JARVIS_CYAN} stroke-opacity="0.5" stroke-width={R() * 0.06} />
        <Show when={props.picture}>{(p) => <image href={p()} x={R() - r()} y={R() - r()} width={r() * 2} height={r() * 2} />}</Show>
      </svg>
      <Show when={!props.picture}>
        <JarvisBot size={R() * 1.32} />
      </Show>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ the page

/** Settings → Jarvis → Screen & look. Previews are read only while this page shows. */
export function JarvisLookPage() {
  // the switch moves at once; the host's state (a moment later) takes over again
  const [onLocal, setOnLocal] = createSignal<boolean | null>(null);
  createEffect(on(() => jarvis.avatar?.enabled, () => setOnLocal(null), { defer: true }));
  const isOn = () => onLocal() ?? !!jarvis.avatar?.enabled;
  const [previews, setPreviews] = createSignal<Partial<Record<JarvisAvatarSlot, string>>>({});
  // the slider moves the preview at once; the host gets the size when it is let go
  const [fill, setFill] = createSignal(1);
  createEffect(() => setFill(Math.max(0.6, Math.min(1, jarvis.avatar?.scale ?? 1))));
  const [busy, setBusy] = createSignal(false);
  const [crop, setCrop] = createSignal<{ slot: JarvisAvatarSlot; source: HTMLCanvasElement } | null>(null);
  const [menuFor, setMenuFor] = createSignal<JarvisAvatarSlot | null>(null);
  const anchors: Partial<Record<JarvisAvatarSlot, HTMLButtonElement>> = {};
  let input!: HTMLInputElement;
  let pickFor: JarvisAvatarSlot | null = null;

  // (again) after every change of the saved pictures
  let loads = 0;
  createEffect(
    on(
      () => jarvis.avatar?.version ?? 0,
      () => {
        const mine = ++loads;
        void avatarRequest('files').then((r) => {
          if (mine === loads && r.ok) setPreviews(r.pictures ?? {});
        });
      },
    ),
  );
  const any = () => Object.keys(previews()).length > 0;

  const pick = (slot: JarvisAvatarSlot) => {
    pickFor = slot;
    try {
      input.click();
    } catch {
      pickFor = null;
      showToast(T.noPicker, 'error');
    }
  };
  const onFile = async () => {
    const f = input.files?.[0];
    input.value = '';
    const slot = pickFor;
    pickFor = null;
    if (!f || !slot) return;
    setBusy(true);
    const src = f.size <= FILE_MAX_BYTES ? await openPicture(f) : null;
    setBusy(false);
    if (!src) showToast(T.couldNotRead, 'error');
    else setCrop({ slot, source: src });
  };
  const adjust = async (slot: JarvisAvatarSlot) => {
    setBusy(true);
    const r = await avatarRequest('source', { slot });
    const src = r.ok && r.source ? await openPicture(r.source) : null;
    setBusy(false);
    if (!src) showToast(T.couldNotRead, 'error');
    else setCrop({ slot, source: src });
  };
  const remove = async (slot: JarvisAvatarSlot) => {
    setBusy(true);
    const r = await avatarRequest('remove', { slot });
    setBusy(false);
    if (!r.ok) showToast(r.error || T.couldNotSave, 'error');
  };
  const saveCrop = async (slot: JarvisAvatarSlot, source: HTMLCanvasElement, round: string) => {
    setCrop(null);
    setBusy(true);
    let r: Awaited<ReturnType<typeof avatarRequest>> | null = null;
    try {
      // saving the first picture turns the avatar on (the host does it)
      r = await avatarRequest('save', { slot, round, source: sourceJpeg(source) });
    } catch {
      r = null;
    }
    setBusy(false);
    if (!r?.ok) showToast(T.couldNotSave, 'error');
  };
  const importFolder = async () => {
    setBusy(true);
    // the folder dialog waits for the user
    const r = await avatarRequest('pickFolder', {}, 10 * 60_000);
    if (!r.ok || r.cancelled) {
      setBusy(false);
      if (!r.ok) showToast(T.noPicker, 'error');
      return;
    }
    let n = 0;
    for (const { slot } of SLOTS) {
      const data = r.files?.[slot];
      const src = data ? await openPicture(data) : null;
      if (!src) continue;
      try {
        const s = await avatarRequest('save', { slot, round: renderCentered(src), source: sourceJpeg(src) });
        if (s.ok) n++;
      } catch {
        // this one can't be cut: the others still count
      }
    }
    setBusy(false);
    if (n > 0) showToast(T.imported(n));
    else showToast(T.noneFound, 'error');
  };

  const setOn = (v: boolean) => {
    setOnLocal(v);
    void avatarRequest('set', { on: v }).then((r) => !r.ok && setOnLocal(null));
  };

  return (
    <div class="settings-content">
      <div class="settings-card jva-card">
        <div class="toggle-row" onClick={() => setOn(!isOn())}>
          <div class="item-label">
            <div class="item-title">{T.customAvatar}</div>
            <div class="hint">{T.customAvatarHint}</div>
          </div>
          <MSwitch checked={isOn()} onChange={setOn} label={T.customAvatar} />
        </div>

        <div class="jva-slots">
          <For each={SLOTS}>
            {({ slot, label }) => {
              const img = () => previews()[slot] ?? null;
              return (
                <div class="jva-slot">
                  <button
                    ref={(el) => (anchors[slot] = el)}
                    class="jva-slot-pic"
                    classList={{ filled: !!img() }}
                    disabled={busy()}
                    title={label}
                    aria-label={label}
                    onClick={() => (img() ? setMenuFor(slot) : pick(slot))}
                  >
                    <Show when={img()} fallback={<span class="jva-slot-add">+</span>}>
                      {(src) => <img src={src()} alt="" draggable={false} />}
                    </Show>
                  </button>
                  <div class="jva-slot-label">{label}</div>
                  <DropdownMenu
                    anchor={() => anchors[slot]}
                    open={menuFor() === slot}
                    onClose={() => setMenuFor(null)}
                    items={[
                      { label: T.change, onClick: () => pick(slot) },
                      { label: T.adjust, onClick: () => void adjust(slot) },
                      { label: T.remove, color: 'var(--danger)', onClick: () => void remove(slot) },
                    ]}
                  />
                </div>
              );
            }}
          </For>
        </div>
        <div class="hint">{T.slotsHint}</div>
        <Show when={isOn() && !previews().idle}>
          <div class="hint">{T.noIdleHint}</div>
        </Show>

        <Show when={isOn() && any()}>
          <div class="jva-size">
            <div class="jva-size-col">
              <div class="jva-size-head">
                <span class="item-title">{T.size}</span>
                <span class="jva-size-val">{Math.round(fill() * 100)}%</span>
              </div>
              <input
                class="m-slider"
                type="range"
                min="0.6"
                max="1"
                step="0.01"
                aria-label={T.size}
                value={fill()}
                style={{ '--fill': `${((fill() - 0.6) / 0.4) * 100}%` }}
                onInput={(e) => setFill(+e.currentTarget.value)}
                onChange={(e) => void avatarRequest('set', { scale: +e.currentTarget.value })}
              />
            </div>
            <PreviewOrb size={54} picture={previews().idle ?? null} fill={fill()} />
          </div>
        </Show>

        <div>
          <button class="outlined-btn" disabled={busy()} onClick={() => void importFolder()}>
            {T.importFolder}
          </button>
        </div>
        <div class="hint">{T.importFolderHint}</div>
      </div>

      <input ref={input} type="file" accept="image/*" hidden onChange={() => void onFile()} />
      <Show when={crop()} keyed>
        {(c) => <AvatarCropDialog source={c.source} onDismiss={() => setCrop(null)} onSave={(source, round) => void saveCrop(c.slot, source, round)} />}
      </Show>
    </div>
  );
}
