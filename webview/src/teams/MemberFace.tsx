// A member's face: port of the app's ui/teams/MemberFace.kt. Its pet holding one pose (drawn once, no frames: a list
// of faces costs nothing), or its emoji on its colour, in a circle with a ring for its state; a picture pet shows its
// name's first letter (the app does the same: pack art is heavy for a list). Decoration only for screen readers.
import { createMemo, Show } from 'solid-js';
import type { MemberLook } from '@shared/teams';
import { PetSim } from '../pets/sim';
import { createPetArt, DEFAULT_LOOK, PET_KINDS, type PetKindId } from '../pets/kinds';
import { drawPet } from '../pets/artDraw';
import { DrawScope } from '../pets/draw';

/** A member's state as its face's ring shows it (docs/teams/02-runtime.md § Member states). */
export type FaceState = 'READY' | 'WORKING' | 'CANT_WORK' | 'PAUSED';

/** The kinds a member can wear (the app's MEMBER_PETS, by its PetKind names). */
export const MEMBER_PETS = ['GEMMY', 'KITSU', 'FROST', 'BEEP', 'MOCHI', 'CINDER', 'MIST', 'LOTL'] as const;

export const faceStateOf = (paused: boolean, working: boolean, healthOk: boolean): FaceState =>
  paused ? 'PAUSED' : working ? 'WORKING' : !healthOk ? 'CANT_WORK' : 'READY';

const petIdOf = (pet: string): PetKindId | null => {
  const id = pet.toLowerCase() as PetKindId;
  return id in PET_KINDS && id !== ('pack' as PetKindId) ? id : null;
};

/** Still faces already drawn (key: pet, colours, size, pixel ratio). */
const stills = new Map<string, string>();

/** The pet holding its resting pose, as an image (the app's PetPreview with live = false). */
function petStill(pet: PetKindId, colorSet: number, size: number): string {
  const dpr = Math.min(3, Math.max(1, window.devicePixelRatio || 1));
  const key = `${pet}|${colorSet}|${size}|${dpr}`;
  const hit = stills.get(key);
  if (hit) return hit;
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(size * dpr);
  canvas.height = Math.round(size * dpr);
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';
  const sim = new PetSim(1);
  sim.boundsW = 100_000;
  sim.boundsH = 100_000;
  sim.x = 50_000;
  sim.y = 50_000;
  sim.greet = false;
  const art = createPetArt(pet, { ...DEFAULT_LOOK, palette: Math.max(0, Math.min(3, colorSet)) }, 1);
  sim.art = art;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const ds = new DrawScope(ctx, size, size);
  // the pet is drawn at a fixed size: small faces zoom out to keep the 30px framing (the app's zoom rule)
  const zoom = size < 30 ? (1.25 * size) / 30 : 1.25;
  ds.withTransform(
    (t) => t.scale(zoom, zoom, ds.center),
    () => drawPet(ds, sim, art, false),
  );
  sim.art = null;
  const url = canvas.toDataURL('image/png');
  stills.set(key, url);
  return url;
}

export function FaceArt(props: { look: MemberLook; size: number; name: string }) {
  const pet = createMemo(() => (props.look.kind === 'pet' ? petIdOf(props.look.pet) : null));
  const src = createMemo(() => {
    const p = pet();
    return p ? petStill(p, props.look.colorSet, props.size) : '';
  });
  return (
    <Show
      when={props.look.kind === 'emoji' && props.look.emoji.trim()}
      fallback={
        <Show when={src()} fallback={<span class="tm-face-letter" style={{ 'font-size': `${props.size * 0.45}px` }}>{props.name.slice(0, 1).toUpperCase()}</span>}>
          <img class="tm-face-img" src={src()} alt="" draggable={false} style={{ width: `${props.size}px`, height: `${props.size}px` }} />
        </Show>
      }
    >
      <span class="tm-face-emoji" style={{ 'font-size': `${props.size * 0.5}px` }}>
        {props.look.emoji}
      </span>
    </Show>
  );
}

/** The face in its circle: ring = working (primary) / can't work (grey + "!") / paused (faint grey). */
export function MemberFace(props: { look: MemberLook; name: string; size: number; state?: FaceState; class?: string }) {
  const state = () => props.state ?? 'READY';
  return (
    <span
      class={`tm-face ${props.class ?? ''}`}
      classList={{ working: state() === 'WORKING', cant: state() === 'CANT_WORK', paused: state() === 'PAUSED' }}
      style={{ width: `${props.size}px`, height: `${props.size}px`, ...(props.look.kind === 'emoji' && props.look.color ? { background: props.look.color } : {}) }}
      aria-hidden="true"
    >
      <FaceArt look={props.look} size={props.size} name={props.name} />
      <Show when={state() === 'CANT_WORK'}>
        <span class="tm-face-bang" style={{ width: `${props.size / 3.2}px`, height: `${props.size / 3.2}px`, 'font-size': `${props.size / 5}px` }}>
          !
        </span>
      </Show>
    </span>
  );
}
