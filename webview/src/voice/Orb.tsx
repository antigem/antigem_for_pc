// The call's living orb in the voice's colours (the app's OrbCanvas): it breathes while idle, swells with the voice,
// ripples when you talk, swirls faster while the agent works, and a ring spins while connecting.
import { onCleanup, onMount } from 'solid-js';
import type { AgyVoice } from '@shared/voice';

export const hex = (v: number, a = 1) => `rgba(${(v >> 16) & 255}, ${(v >> 8) & 255}, ${v & 255}, ${a})`;

export function Orb(props: {
  voice: () => AgyVoice;
  connecting: () => boolean;
  /** Loudness 0..1 of the microphone and of the voice (read every frame; `t` = seconds since the orb appeared). */
  mic: (t: number) => number;
  out: (t: number) => number;
  working?: () => boolean;
  dimmed?: () => boolean;
  class?: string;
  onClick?: () => void;
}) {
  let canvas!: HTMLCanvasElement;
  let raf = 0;
  onMount(() => {
    const ctx = canvas.getContext('2d')!;
    const start = performance.now();
    let last = start;
    // animated values (Compose's animateFloatAsState: 110 ms for the levels, 600 ms work, 400 ms dim)
    let micA = 0;
    let outA = 0;
    let work = 0;
    let dim = 1;
    const ease = (from: number, to: number, dt: number, ms: number) => from + (to - from) * Math.min(1, dt / ms);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(100, now - last);
      last = now;
      const t = (now - start) / 1000;
      micA = ease(micA, props.mic(t), dt, 110);
      outA = ease(outA, props.out(t), dt, 110);
      work = ease(work, props.working?.() ? 1 : 0, dt, 600);
      dim = ease(dim, props.dimmed?.() ? 0.55 : 1, dt, 400);
      const dpr = window.devicePixelRatio || 1;
      const w = Math.round(canvas.clientWidth * dpr);
      const h = Math.round(canvas.clientHeight * dpr);
      if (!w || !h) return;
      if (canvas.width !== w || canvas.height !== h) {
        canvas.width = w;
        canvas.height = h;
      }
      draw(ctx, w, h, dpr, t, props.voice(), props.connecting(), micA, outA, work, dim);
    };
    raf = requestAnimationFrame(frame);
  });
  onCleanup(() => cancelAnimationFrame(raf));
  return <canvas ref={canvas} class={props.class} onClick={() => props.onClick?.()} aria-hidden="true" />;
}

function radial(ctx: CanvasRenderingContext2D, x: number, y: number, r: number, stops: string[]) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, Math.max(1, r));
  stops.forEach((c, i) => g.addColorStop(stops.length === 1 ? 0 : i / (stops.length - 1), c));
  return g;
}

function draw(ctx: CanvasRenderingContext2D, w: number, h: number, dpr: number, t: number, v: AgyVoice, connecting: boolean, micA: number, outA: number, work: number, dim: number) {
  ctx.clearRect(0, 0, w, h);
  ctx.save();
  ctx.globalAlpha = dim;
  const cx = w / 2;
  const cy = h / 2;
  const base = (Math.min(w, h) / 2) * 0.58;
  const energy = Math.max(outA, micA * 0.75);
  const r = base * (1 + 0.025 * Math.sin(t * 1.6)) * (1 + 0.2 * outA + 0.08 * micA);

  // glow
  ctx.fillStyle = radial(ctx, cx, cy, r * 2, [hex(v.core, 0.3 + 0.35 * energy), hex(v.core, 0)]);
  ctx.beginPath();
  ctx.arc(cx, cy, r * 2, 0, Math.PI * 2);
  ctx.fill();

  // ripples while you talk (and a slow pulse while connecting)
  const ripple = Math.max(micA, connecting ? 0.35 : 0);
  if (ripple > 0.02) {
    ctx.lineWidth = 2 * dpr;
    for (let i = 0; i < 3; i++) {
      const p = (t * (connecting ? 0.45 : 0.8) + i / 3) % 1;
      ctx.strokeStyle = hex(v.glint, (1 - p) * 0.45 * ripple);
      ctx.beginPath();
      ctx.arc(cx, cy, r * (1.05 + p * 0.85), 0, Math.PI * 2);
      ctx.stroke();
    }
  }

  // body: three wobbling layers
  const speed = 1 + energy * 2.2 + work * 1.4;
  for (let layer = 0; layer < 3; layer++) {
    const lr = r * (1 - layer * 0.13);
    const amp = 0.035 + 0.11 * energy + 0.03 * work + layer * 0.012;
    blobPath(ctx, cx, cy, lr, t * speed * (0.55 + layer * 0.3), amp, layer * 1.7);
    const sx = Math.cos(t * 0.7 + layer * 2) * lr * 0.18;
    const sy = Math.sin(t * 0.9 + layer) * lr * 0.18;
    ctx.save();
    ctx.globalAlpha = dim * (0.55 + 0.15 * layer);
    ctx.fillStyle = radial(ctx, cx + sx - lr * 0.25, cy + sy - lr * 0.3, lr * 1.5, [hex(v.glint), hex(v.core), hex(v.deep)]);
    ctx.fill();
    ctx.restore();
  }

  // highlight
  const hx = cx - r * 0.32;
  const hy = cy - r * 0.38;
  ctx.fillStyle = radial(ctx, hx, hy, r * 0.55, ['rgba(255,255,255,0.32)', 'rgba(255,255,255,0)']);
  ctx.beginPath();
  ctx.arc(hx, hy, r * 0.55, 0, Math.PI * 2);
  ctx.fill();

  if (connecting) {
    const sr = r * 1.22;
    const a0 = (((t * 260) % 360) * Math.PI) / 180;
    ctx.strokeStyle = hex(v.glint, 0.85);
    ctx.lineWidth = 3 * dpr;
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.arc(cx, cy, sr, a0, a0 + (70 * Math.PI) / 180);
    ctx.stroke();
  }
  ctx.restore();
}

function blobPath(ctx: CanvasRenderingContext2D, cx: number, cy: number, r: number, t: number, amp: number, seed: number) {
  const n = 72;
  const xs = new Float32Array(n);
  const ys = new Float32Array(n);
  for (let k = 0; k < n; k++) {
    const a = (2 * Math.PI * k) / n;
    const wobble = 0.55 * Math.sin(3 * a + t * 1.3 + seed) + 0.3 * Math.sin(5 * a - t * 1.7 + seed * 2) + 0.35 * Math.sin(2 * a + t * 0.7 - seed);
    const rr = r * (1 + amp * wobble);
    xs[k] = cx + rr * Math.cos(a);
    ys[k] = cy + rr * Math.sin(a);
  }
  ctx.beginPath();
  ctx.moveTo((xs[n - 1] + xs[0]) / 2, (ys[n - 1] + ys[0]) / 2);
  for (let k = 0; k < n; k++) {
    const j = (k + 1) % n;
    ctx.quadraticCurveTo(xs[k], ys[k], (xs[k] + xs[j]) / 2, (ys[k] + ys[j]) / 2);
  }
  ctx.closePath();
}
