// The user's own picture for Jarvis (port of the app's data/jarvis/JarvisAvatar.kt): Settings → Jarvis → Screen & look →
// Custom avatar, shown instead of the robot face on the panel's orb, the Jarvis icons and the banner badge. One picture
// per state; a state without its own uses the idle one, and with no idle picture (or the switch off) the robot is drawn.
//
// The host has no way to decode pictures (no canvas in Node): the view opens, crops and cuts them round
// (JarvisAvatarUi.tsx) and sends the results. This side checks them and keeps the files where the app keeps its own
// (files/jarvis_avatar), under ~/.antigem/jarvis_avatar: `<slot>.png` (the round picture) and `<slot>_src.jpg` (the
// original it was cut from, for "Adjust"). Nothing is read from disk while the switch is off.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { JarvisAvatarSlot, JarvisAvatarView } from '../../../shared/protocol';

/**
 * The states VS Code draws. The app also has listening, speaking (the voice orb) and attention (the floating orb's
 * "needs you"); this port has no voice and no floating orb, so a picture for them would never show.
 */
export const AVATAR_SLOTS: readonly JarvisAvatarSlot[] = ['idle', 'thinking', 'banner'];

/** Side of a saved round picture in px (the app's OUT_PX). The view makes them; bigger ones are refused. */
export const AVATAR_OUT_PX = 288;
const ROUND_MAX_PX = 1024;
/** A round PNG is ~100–200 KB at 288 px; the kept original a JPEG of at most 1280 px. */
const ROUND_MAX_BYTES = 1024 * 1024;
const SOURCE_MAX_BYTES = 6 * 1024 * 1024;
/** A picture of an imported folder goes to the view whole (it shrinks it): huge files are skipped. */
const FOLDER_FILE_MAX_BYTES = 25 * 1024 * 1024;

const PICTURE_MIME: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  svg: 'image/svg+xml',
};

export const isAvatarSlot = (s: unknown): s is JarvisAvatarSlot => typeof s === 'string' && (AVATAR_SLOTS as readonly string[]).includes(s);

/** Why a picture was not kept (the view shows "Couldn't save the picture."; the log gets the detail). */
export class AvatarError extends Error {}

/** A `data:<mime>;base64,…` URL's bytes, when it has that type and is not bigger than [max]. */
function decodeDataUrl(url: unknown, mime: string, max: number): Buffer {
  if (typeof url !== 'string') throw new AvatarError('no picture');
  const prefix = `data:${mime};base64,`;
  if (!url.startsWith(prefix)) throw new AvatarError(`not a ${mime} data URL`);
  // base64 is 4/3 of the bytes: refuse a huge string before decoding it
  if (url.length - prefix.length > Math.ceil((max * 4) / 3) + 4) throw new AvatarError('too big');
  const bytes = Buffer.from(url.slice(prefix.length), 'base64');
  if (!bytes.length) throw new AvatarError('empty');
  if (bytes.length > max) throw new AvatarError('too big');
  return bytes;
}

/** A PNG's size from its header (IHDR), or null when it is not a PNG. */
export function pngSize(b: Buffer): { width: number; height: number } | null {
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  if (b.length < 24 || sig.some((x, i) => b[i] !== x) || b.toString('latin1', 12, 16) !== 'IHDR') return null;
  return { width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
}

const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;

/** Writes through a temp file and a rename, so a crash never leaves half a picture. */
function writeAtomically(target: string, bytes: Buffer) {
  const tmp = `${target}.tmp`;
  try {
    fs.writeFileSync(tmp, bytes);
    fs.renameSync(tmp, target);
  } catch (e) {
    try {
      fs.rmSync(tmp, { force: true });
    } catch {
      /* nothing left to clean */
    }
    throw e;
  }
}

export class JarvisAvatar {
  /** Bumped on every change of the saved pictures (views load them again). */
  private version = 1;
  /** The slots with a saved picture: read once (when first needed), then kept by save / remove. */
  private saved: JarvisAvatarSlot[] | null = null;
  /** Size and time of each saved picture at the last read (another window may change them). */
  private signature = '';

  constructor(readonly dir = path.join(os.homedir(), '.antigem', 'jarvis_avatar')) {}

  /** The pictures' version (see JarvisAvatarView.version). */
  get stamp(): number {
    return this.version;
  }

  private roundFile(slot: JarvisAvatarSlot) {
    return path.join(this.dir, `${slot}.png`);
  }

  private sourceFile(slot: JarvisAvatarSlot) {
    return path.join(this.dir, `${slot}_src.jpg`);
  }

  /** Slots with a saved picture (from the folder, the first time). */
  slots(): JarvisAvatarSlot[] {
    if (!this.saved) this.saved = this.scan().slots;
    return this.saved;
  }

  private scan(): { slots: JarvisAvatarSlot[]; signature: string } {
    const slots: JarvisAvatarSlot[] = [];
    const sig: string[] = [];
    for (const s of AVATAR_SLOTS) {
      try {
        const st = fs.statSync(this.roundFile(s));
        if (!st.isFile()) continue;
        slots.push(s);
        sig.push(`${s}:${st.size}:${st.mtimeMs}`);
      } catch {
        // no picture for this state
      }
    }
    return { slots, signature: sig.join('|') };
  }

  /** What the views draw: the slots only while the switch is on (off reads nothing). */
  view(enabled: boolean, scale: number): JarvisAvatarView {
    return { enabled, scale, version: this.version, slots: enabled ? [...this.slots()] : [] };
  }

  /**
   * Every saved round picture as a data URL. A file that can't be read is left out (that state falls back to idle /
   * the robot). Reads the folder again: a picture another window saved shows up here too.
   */
  pictures(): Partial<Record<JarvisAvatarSlot, string>> {
    const out: Partial<Record<JarvisAvatarSlot, string>> = {};
    const now = this.scan();
    if (this.signature && now.signature !== this.signature) this.version++;
    this.saved = now.slots;
    this.signature = now.signature;
    for (const s of now.slots) {
      try {
        const b = fs.readFileSync(this.roundFile(s));
        if (b.length <= ROUND_MAX_BYTES && pngSize(b)) out[s] = `data:image/png;base64,${b.toString('base64')}`;
      } catch {
        // unreadable: this state uses the idle picture or the robot
      }
    }
    return out;
  }

  /** The kept original of [slot] (to adjust the crop again), or null. */
  source(slot: JarvisAvatarSlot): string | null {
    try {
      const b = fs.readFileSync(this.sourceFile(slot));
      return b.length <= SOURCE_MAX_BYTES && isJpeg(b) ? `data:image/jpeg;base64,${b.toString('base64')}` : null;
    } catch {
      return null;
    }
  }

  /**
   * Keeps [slot]: the round picture (a square PNG data URL of at most 1024 px) and the original it was cut from (a
   * JPEG data URL). Throws an AvatarError when either is not what the view makes.
   */
  save(slot: JarvisAvatarSlot, round: unknown, source: unknown) {
    if (!isAvatarSlot(slot)) throw new AvatarError(`no picture slot "${String(slot)}"`);
    const png = decodeDataUrl(round, 'image/png', ROUND_MAX_BYTES);
    const size = pngSize(png);
    if (!size) throw new AvatarError('the round picture is not a PNG');
    if (size.width !== size.height || size.width < 1 || size.width > ROUND_MAX_PX) throw new AvatarError(`the round picture is ${size.width}×${size.height}`);
    const jpg = decodeDataUrl(source, 'image/jpeg', SOURCE_MAX_BYTES);
    if (!isJpeg(jpg)) throw new AvatarError('the original is not a JPEG');
    fs.mkdirSync(this.dir, { recursive: true });
    writeAtomically(this.sourceFile(slot), jpg);
    writeAtomically(this.roundFile(slot), png);
    this.changed();
  }

  /** This window changed the folder: read what is there now (so the next read doesn't count it as another window's). */
  private changed() {
    const now = this.scan();
    this.saved = now.slots;
    this.signature = now.signature;
    this.version++;
  }

  remove(slot: JarvisAvatarSlot) {
    if (!isAvatarSlot(slot)) return;
    for (const f of [this.roundFile(slot), this.sourceFile(slot)]) {
      try {
        fs.rmSync(f, { force: true });
      } catch {
        // a file that can't be removed stays; the scan shows the truth
      }
    }
    this.changed();
  }

  /**
   * A folder the user picked: the pictures named like a state ("idle.png", "Thinking.JPG"…, any picture type) as data
   * URLs for the view to cut round (centred) and save; other files are ignored, and so is a second file of a state.
   */
  readFolder(dir: string): Partial<Record<JarvisAvatarSlot, string>> {
    const out: Partial<Record<JarvisAvatarSlot, string>> = {};
    let names: string[];
    try {
      names = fs.readdirSync(dir).sort();
    } catch {
      return out;
    }
    for (const name of names) {
      const ext = path.extname(name).slice(1).toLowerCase();
      const mime = PICTURE_MIME[ext];
      if (!mime) continue;
      const base = path.basename(name, path.extname(name)).trim().toLowerCase();
      if (!isAvatarSlot(base) || out[base]) continue;
      const file = path.join(dir, name);
      try {
        const st = fs.statSync(file);
        if (!st.isFile() || st.size === 0 || st.size > FOLDER_FILE_MAX_BYTES) continue;
        out[base] = `data:${mime};base64,${fs.readFileSync(file).toString('base64')}`;
      } catch {
        // unreadable: skipped like any other file
      }
    }
    return out;
  }
}
