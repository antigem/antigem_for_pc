// Picture pets on the host (the app's ui/components/pet/pack, PC port): the packs on this computer, the Pet Store and
// pet_mcp. Everything lives under ~/.antigem/pets (packs/, store/; ANTIGEM_PETS_DIR points tests elsewhere). The host
// binds what only it can do: the shared view prefs, the pet on screen (pet_play) and drawing SVG in an open view.
import os from 'node:os';
import path from 'node:path';
import type { McpServerDef } from '../mcp/server';
import type { Rgba } from './codec/image';
import type { FrameContext } from './frames';
import { petMcp } from './mcp';
import { PetPacks, removeLeftovers } from './packs';
import { DRAWN_PETS, readPetSettings, showPetPatch, withoutPack, withPet } from './prefs';
import { PetStore } from './store';

export interface PetsHostApi {
  /** The shared view prefs (uiPrefs). */
  prefs(): Record<string, unknown>;
  /** Changes them and tells every view. */
  patchPrefs(patch: Record<string, unknown>): void;
  /** Shows a state / reaction / move / animation on the pet for [ms]; false when no view shows a pet now. */
  play(what: string, ms: number): boolean;
  /** An open view draws [svg] at width × height; throws when none can. */
  rasterize(svg: string, width: number, height: number): Promise<Rgba>;
}

export interface PetsOptions {
  /** The pets folder (default ANTIGEM_PETS_DIR, else ~/.antigem/pets). */
  dir?: string;
  /** false: no built-in AntiGem Pets source (tests). */
  builtInStore?: boolean;
}

export class Pets {
  readonly dir: string;
  readonly packs: PetPacks;
  readonly store: PetStore;
  /** Downloads and pet_create's work folders. */
  readonly tmpDir: string;
  private api: PetsHostApi | null = null;

  constructor(opts: PetsOptions = {}) {
    this.dir = opts.dir ?? process.env.ANTIGEM_PETS_DIR ?? path.join(os.homedir(), '.antigem', 'pets');
    this.tmpDir = path.join(this.dir, '.tmp');
    removeLeftovers(this.tmpDir, /^pet-/);
    this.packs = new PetPacks(path.join(this.dir, 'packs'));
    this.store = new PetStore(path.join(this.dir, 'store'), this.packs, opts.builtInStore ?? true);
  }

  bind(api: PetsHostApi) {
    this.api = api;
  }

  get host(): PetsHostApi | null {
    return this.api;
  }

  /** What pet_create needs from the views (SVG frames, WebP / JPEG pictures). */
  frameContext(): FrameContext {
    const api = this.api;
    return api ? { rasterize: (svg, w, h) => api.rasterize(svg, w, h) } : {};
  }

  prefs(): Record<string, unknown> {
    return this.api?.prefs() ?? {};
  }

  /** Uses drawn pet or pack [id] and turns the pet on (false: no such pet). */
  use(id: string): boolean {
    if (!(DRAWN_PETS as readonly string[]).includes(id) && !this.packs.info(id)) return false;
    this.api?.patchPrefs(showPetPatch(withPet(readPetSettings(this.prefs()), id)));
    return true;
  }

  /** Deletes pack [id]; the pet goes back to Gemmy when it was the one in use. */
  async deletePack(id: string): Promise<boolean> {
    if (!(await this.packs.delete(id))) return false;
    const next = withoutPack(readPetSettings(this.prefs()), id);
    if (next) this.api?.patchPrefs({ petSettings: JSON.stringify(next) });
    return true;
  }

  /** pet_mcp, served at /pet. */
  mcp(): McpServerDef {
    return petMcp(this);
  }

  dispose() {
    this.packs.unwatch();
  }
}
