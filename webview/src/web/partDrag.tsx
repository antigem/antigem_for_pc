// Moving a part of the browser layout by dragging its header, as in VS Code: the chat list and the explorer to the
// left or right edge, the terminal to the bottom, a side or floating, the editor to either side of the chat. While
// dragging, the place it would go lights up.
import { createSignal, Show } from 'solid-js';
import { setChatSide, setChatsSide, setDockCollapsed, setExplorerSide, setTermFloat, setTermMax, setTermPos, setTermRect, layout, windowSize, type Side } from './state';

export type DragPart = 'chats' | 'explorer' | 'terminal' | 'editor';
type Zone = 'left' | 'right' | 'bottom' | 'float';

const [drag, setDrag] = createSignal<{ part: DragPart; x: number; y: number; zone: Zone } | null>(null);

function zoneAt(part: DragPart, x: number, y: number): Zone {
  const { w, h } = windowSize();
  if (part === 'terminal') {
    if (y > h * 0.62) return 'bottom';
    if (x < w * 0.3) return 'left';
    if (x > w * 0.7) return 'right';
    return 'float';
  }
  if (part === 'editor') {
    const c = layout().editor;
    const ch = layout().chat;
    const mid = c ? (Math.min(c.x, ch.x) + Math.max(c.x + c.w, ch.x + ch.w)) / 2 : w / 2;
    return x < mid ? 'left' : 'right';
  }
  return x < w / 2 ? 'left' : 'right';
}

/** Starts watching a press on a part's header: past a few pixels it becomes a move. */
export function startPartDrag(part: DragPart, e: PointerEvent) {
  if (e.button !== 0) return;
  const target = e.target as HTMLElement;
  if (target.closest('button, input, textarea, a, [role="tab"]')) return;
  const sx = e.clientX;
  const sy = e.clientY;
  let started = false;
  const move = (ev: PointerEvent) => {
    if (!started && Math.hypot(ev.clientX - sx, ev.clientY - sy) < 8) return;
    if (!started) document.body.classList.add('web-moving');
    started = true;
    setDrag({ part, x: ev.clientX, y: ev.clientY, zone: zoneAt(part, ev.clientX, ev.clientY) });
  };
  const up = (ev: PointerEvent) => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    document.body.classList.remove('web-moving');
    if (started) drop(part, zoneAt(part, ev.clientX, ev.clientY), ev.clientX, ev.clientY);
    setDrag(null);
  };
  const cancel = () => {
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', cancel);
    document.body.classList.remove('web-moving');
    setDrag(null);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', cancel);
}

function drop(part: DragPart, zone: Zone, x: number, y: number) {
  if (part === 'chats') {
    setChatsSide(zone as Side);
    setDockCollapsed(false);
  } else if (part === 'explorer') setExplorerSide(zone as Side);
  else if (part === 'editor') setChatSide(zone === 'left' ? 'right' : 'left');
  else {
    setTermMax(false);
    if (zone === 'float') {
      const r = layout().term;
      const w = Math.min(760, r?.w ?? 760);
      const h = Math.min(420, r?.h ?? 420);
      setTermRect({ x: x - w / 2, y: y - 16, w, h });
      setTermFloat(true);
    } else {
      setTermFloat(false);
      setTermPos(zone);
    }
  }
}

/** Where the dragged part would go. */
function preview(): { x: number; y: number; w: number; h: number; label: string } | null {
  const d = drag();
  if (!d) return null;
  const { w, h } = windowSize();
  const l = layout();
  const side = (pw: number) => (d.zone === 'left' ? { x: 0, y: 0, w: pw, h } : { x: w - pw, y: 0, w: pw, h });
  if (d.part === 'chats') return { ...side(l.chats?.w ?? 300), label: `Chat list on the ${d.zone}` };
  if (d.part === 'explorer') return { ...side(l.explorer?.w ?? 340), label: `Files and changes on the ${d.zone}` };
  if (d.part === 'editor') {
    const e = l.editor;
    if (!e) return null;
    const x0 = Math.min(e.x, l.chat.x);
    const x1 = Math.max(e.x + e.w, l.chat.x + l.chat.w);
    return d.zone === 'left' ? { x: x0, y: 0, w: e.w, h: e.h, label: 'Editor left of the chat' } : { x: x1 - e.w, y: 0, w: e.w, h: e.h, label: 'Editor right of the chat' };
  }
  if (d.zone === 'bottom') return { x: 0, y: h - Math.min(300, h / 3), w, h: Math.min(300, h / 3), label: 'Terminal at the bottom' };
  if (d.zone === 'left') return { x: 0, y: 0, w: Math.min(520, w / 3), h, label: 'Terminal on the left' };
  if (d.zone === 'right') return { x: w - Math.min(520, w / 3), y: 0, w: Math.min(520, w / 3), h, label: 'Terminal on the right' };
  return { x: d.x - 300, y: d.y - 16, w: 600, h: 340, label: 'Floating terminal' };
}

export function PartDropPreview() {
  return (
    <Show when={preview()}>
      {(p) => (
        <div class="web-drop" style={{ left: `${p().x}px`, top: `${p().y}px`, width: `${p().w}px`, height: `${p().h}px` }}>
          <span>{p().label}</span>
        </div>
      )}
    </Show>
  );
}
