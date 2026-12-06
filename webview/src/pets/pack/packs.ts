// The picture pets this view knows (the host's petPacks list) and the ones ready to draw: port of the loading half of
// the app's ui/components/pet/pack/PetPacks.kt. The app bakes each pack into atlas pages and pages them in and out of
// memory (PackBaker / PackAtlas); a browser simply keeps the pack's own sheets as decoded images and draws cells
// straight from them, so "loaded" here means: pack.json parsed and every sheet decoded.
//
// A pack is asked for once per version (petPackFiles), cached by id, and replaced when the host lists a newer version
// (the old one keeps drawing until the new one is ready, so the pet never flashes Gemmy). A pack gone from the list is
// dropped at once: pets showing it fall back to Gemmy, as in the app.
import { createSignal } from 'solid-js';
import type { PetPackInfo } from '@shared/protocol';
import { parsePackText, type PackManifest, type PAnim } from '@shared/petPack';
import { host } from '../../host';

/** One frame to draw: a cell of the animation's sheet, how long it shows, the pack.json frame it stands for. */
export interface SFrame {
  cell: number;
  ms: number;
  /** The first original frame index this one stands for (frame events use it). */
  orig: number;
  /** The cell's top-left on the sheet (sheet px). */
  sx: number;
  sy: number;
}

/** An animation ready to play (the app's BAnim): repeats of a cell in a row merged into one frame. */
export interface SAnim {
  name: string;
  anim: PAnim;
  img: HTMLImageElement;
  frames: SFrame[];
  totalMs: number;
  loop: boolean;
  /** One picture only: nothing to schedule. */
  still: boolean;
}

/** A pack ready to draw (the app's LoadedPack). */
export interface LoadedPack {
  id: string;
  version: number;
  manifest: PackManifest;
  anims: Map<string, SAnim>;
  /** The finest sheet px per art px over all animations (1 = sheets drawn at art size). */
  sheetUnit: number;
  /** Decoded size of every sheet (what drawing it keeps in memory). */
  bytes: number;
  /** Different pictures (sheet cells) it uses. */
  cells: number;
}

const [petPacks, setList] = createSignal<PetPackInfo[]>([]);
/** Every pack on this computer, as the host lists it. */
export { petPacks };

/** Bumped whenever a pack becomes ready, is replaced or dropped: pets showing packs rebuild their art. */
const [packsVersion, setPacksVersion] = createSignal(0);
export { packsVersion };
const bump = () => setPacksVersion((n) => n + 1);

const loaded = new Map<string, LoadedPack>();
/**
 * id → the listed version already asked for (-1: before the list came). Asked once per listed version, answered or
 * not: a broken pack, or an answer whose version differs from the list's, never makes the pets ask again and again.
 */
const asked = new Map<string, number>();
/** id → why it could not be read. */
const failed = new Map<string, string>();
let listed = false;

/** The host's petPacks message. */
export function setPetPacks(list: PetPackInfo[]) {
  listed = true;
  setList(list);
  let dropped = false;
  for (const [id, lp] of [...loaded]) {
    const info = list.find((p) => p.id === id);
    if (!info) {
      loaded.delete(id);
      dropped = true;
    } else if (info.version !== lp.version) requestPack(id);
  }
  // gone: forgotten (one imported again later is asked for afresh)
  for (const id of [...asked.keys(), ...failed.keys()])
    if (!list.some((p) => p.id === id)) {
      asked.delete(id);
      failed.delete(id);
    }
  if (dropped) bump();
}

/** The pack's listing, or null (not on this computer). */
export const packInfo = (id: string): PetPackInfo | null => petPacks().find((p) => p.id === id) ?? null;

/** The pack ready to draw, or null (not loaded yet, missing or broken). Reactive: reads packsVersion. */
export function loadedPack(id: string): LoadedPack | null {
  packsVersion();
  return loaded.get(id) ?? null;
}

/** Why the pack could not be read, or null. */
export function packError(id: string): string | null {
  packsVersion();
  return failed.get(id) ?? null;
}

/** Asks the host for the pack's files unless the listed version is loaded or was asked for already. */
export function requestPack(id: string) {
  if (!id) return;
  const info = petPacks().find((p) => p.id === id);
  if (listed && !info) return; // deleted: Gemmy shows meanwhile, nothing to ask for
  const want = info?.version ?? -1;
  const have = loaded.get(id);
  if (have && (want < 0 || have.version === want)) return;
  const prev = asked.get(id);
  if (prev !== undefined && (prev === want || want < 0)) return;
  asked.set(id, want);
  host.send({ type: 'petPackFiles', id });
}

/** The host's answer to petPackFiles: parse pack.json, decode every sheet, then the pets showing it can draw it. */
export async function receivePackFiles(msg: { id: string; version: number; packJson: string; sheets: Record<string, string>; error?: string | null }) {
  if (msg.error) {
    fail(msg.id, msg.error);
    return;
  }
  try {
    const lp = await decodePack(msg.id, msg.version, msg.packJson, msg.sheets);
    // deleted or replaced while the sheets decoded
    const info = petPacks().find((p) => p.id === msg.id);
    if (listed && !info) return;
    const cur = loaded.get(msg.id);
    if (cur && cur.version > msg.version) return;
    loaded.set(msg.id, lp);
    failed.delete(msg.id);
    bump();
    // the list moved on meanwhile: ask for the newest
    if (info && info.version !== msg.version) requestPack(msg.id);
  } catch (e) {
    fail(msg.id, e instanceof Error ? e.message : String(e));
  }
}

/** Parses pack.json and decodes every sheet it names (throws what is wrong). The dev gallery uses it directly. */
export async function decodePack(id: string, version: number, packJson: string, sheets: Record<string, string>): Promise<LoadedPack> {
  const manifest = parsePackText(packJson);
  const names = [...new Set([...manifest.animations.values()].map((a) => a.sheet))];
  const imgs = new Map<string, HTMLImageElement>();
  await Promise.all(
    names.map(async (n) => {
      const url = sheets[n];
      if (!url) throw new Error(`sheet-missing: ${n}`);
      const img = new Image();
      img.src = url;
      await img.decode();
      imgs.set(n, img);
    }),
  );
  return build(id, version, manifest, imgs);
}

function fail(id: string, error: string) {
  console.warn(`[pets] pack ${id}: ${error}`);
  failed.set(id, error);
  bump();
}

function build(id: string, version: number, manifest: PackManifest, imgs: Map<string, HTMLImageElement>): LoadedPack {
  const anims = new Map<string, SAnim>();
  const cellKeys = new Set<string>();
  let sheetUnit = 0;
  for (const a of manifest.animations.values()) {
    const img = imgs.get(a.sheet)!;
    const frames: SFrame[] = [];
    a.frames.forEach((f, i) => {
      cellKeys.add(`${a.sheet}\0${a.frameW}\0${a.frameH}\0${a.cols}\0${f.cell}`);
      const last = frames[frames.length - 1];
      if (last && last.cell === f.cell) {
        last.ms += f.ms;
        return;
      }
      frames.push({ cell: f.cell, ms: f.ms, orig: i, sx: (f.cell % a.cols) * a.frameW, sy: Math.floor(f.cell / a.cols) * a.frameH });
    });
    anims.set(a.name, { name: a.name, anim: a, img, frames, totalMs: frames.reduce((s, f) => s + f.ms, 0), loop: a.loop, still: frames.length <= 1 });
    sheetUnit = Math.max(sheetUnit, a.frameW / a.box.w, a.frameH / a.box.h);
  }
  let bytes = 0;
  for (const img of imgs.values()) bytes += img.naturalWidth * img.naturalHeight * 4;
  return { id, version, manifest, anims, sheetUnit: sheetUnit || 1, bytes, cells: cellKeys.size };
}
