// The custom Jarvis avatar in the view (the app's JarvisAvatar.shown / jarvisAvatar()): while the switch is on and a
// picture is saved, the host's round pictures are loaded once per version and shared by every orb, icon and badge as
// blob: URLs. Null = draw the robot (switch off, nothing saved, or an older host). The settings page talks to the host
// with avatarRequest (src/core/jarvis/avatar.ts keeps the files).
import { createEffect, createRoot, createSignal, on } from 'solid-js';
import type { HostToView, JarvisAvatarSlot, ViewToHost } from '@shared/protocol';
import { host } from '../host';
import { jarvis } from './jarvis';

export type AvatarDone = Extract<HostToView, { type: 'jarvisAvatarDone' }>;
type AvatarMsg = Extract<ViewToHost, { type: 'jarvisAvatar' }>;

const waits = new Map<string, (r: AvatarDone) => void>();
host.onMessage((m) => {
  if (m.type !== 'jarvisAvatarDone') return;
  const w = waits.get(m.reqId);
  if (!w) return;
  waits.delete(m.reqId);
  w(m);
});

let seq = 0;
/**
 * Asks the host (files, source, save, remove, set, pickFolder). Never rejects: no answer within [timeoutMs] (an older
 * host) comes back as ok false.
 */
export function avatarRequest(action: AvatarMsg['action'], fields: Omit<AvatarMsg, 'type' | 'reqId' | 'action'> = {}, timeoutMs = 30_000): Promise<AvatarDone> {
  const reqId = `jva-${Date.now().toString(36)}-${++seq}`;
  return new Promise((resolve) => {
    const timer = window.setTimeout(() => {
      if (waits.delete(reqId)) resolve({ type: 'jarvisAvatarDone', reqId, ok: false, error: 'No answer from the extension' });
    }, timeoutMs);
    waits.set(reqId, (r) => {
      clearTimeout(timer);
      resolve(r);
    });
    host.send({ type: 'jarvisAvatar', reqId, action, ...fields });
  });
}

/** A data: URL as a blob: URL (one decoded copy for every <img>, instead of a long string per element). */
function blobUrl(dataUrl: string): string | null {
  const m = /^data:([^;,]+);base64,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  try {
    const bin = atob(m[2]);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return URL.createObjectURL(new Blob([bytes], { type: m[1] }));
  } catch {
    return null;
  }
}

type Shown = Partial<Record<JarvisAvatarSlot, string>>;

const [shown, setShown] = createSignal<Shown | null>(null);

function replace(next: Shown | null) {
  const old = shown();
  setShown(next);
  // the old pictures go once nothing draws them any more (the next frame)
  if (old) setTimeout(() => Object.values(old).forEach((u) => u && URL.revokeObjectURL(u)), 1000);
}

createRoot(() => {
  let loading = 0;
  createEffect(
    on(
      () => {
        const a = jarvis.avatar;
        return a && a.enabled && a.slots.length > 0 ? `${a.version}|${a.slots.join()}` : '';
      },
      (key) => {
        const mine = ++loading;
        if (!key) {
          replace(null);
          return;
        }
        void avatarRequest('files').then((r) => {
          if (mine !== loading) return;
          const out: Shown = {};
          for (const [slot, data] of Object.entries(r.pictures ?? {})) {
            const u = data ? blobUrl(data) : null;
            if (u) out[slot as JarvisAvatarSlot] = u;
          }
          // nothing could be read: the robot
          replace(r.ok && Object.keys(out).length ? out : null);
        });
      },
    ),
  );
});

/** True while the user's pictures replace the robot. */
export const avatarOn = () => shown() !== null;

/**
 * The picture for a state (a blob: URL), the idle one when the state has none (the app's Images.get), or null: draw the
 * robot.
 */
export function avatarFor(slot: JarvisAvatarSlot): string | null {
  const s = shown();
  return s ? (s[slot] ?? s.idle ?? null) : null;
}

/** How much of the orb's disc a picture fills (0.6 … 1). */
export function avatarScale(): number {
  const v = jarvis.avatar?.scale;
  return typeof v === 'number' && Number.isFinite(v) ? Math.max(0.6, Math.min(1, v)) : 1;
}
