// The pet's choices as the views keep them: uiPrefs.gemmyEnabled / gemmyIntroSeen and uiPrefs.petSettings (one JSON
// text in the phone's pet_settings_json format, see webview/src/pets/kinds.ts). The host edits that JSON in place, so
// every value it doesn't know (phone-only ones too) is kept as it is.
import { isObj, type J } from './util';

/** The drawn pets (pet_apply / pet_list ids). */
export const DRAWN_PETS = ['gemmy', 'kitsu', 'frost', 'beep', 'mochi', 'cinder', 'mist', 'lotl'] as const;

export function readPetSettings(prefs: Record<string, unknown>): J {
  const raw = prefs.petSettings;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const o = JSON.parse(raw);
    return isObj(o) ? o : {};
  } catch {
    return {};
  }
}

/** The pet in use: a pack id or a drawn pet's id. */
export function petInUse(s: J): string {
  const kind = typeof s.kind === 'string' && (DRAWN_PETS as readonly string[]).concat('pack').includes(s.kind) ? s.kind : 'gemmy';
  const pack = typeof s.pack === 'string' ? s.pack : '';
  return kind === 'pack' ? pack || 'gemmy' : kind;
}

/** Uses drawn pet or pack [id] (picture pets: kind "pack" + pack id). */
export function withPet(s: J, id: string): J {
  return (DRAWN_PETS as readonly string[]).includes(id) ? { ...s, kind: id } : { ...s, kind: 'pack', pack: id };
}

/** After pack [id] was deleted: back to Gemmy when it was in use. */
export function withoutPack(s: J, id: string): J | null {
  return s.kind === 'pack' && s.pack === id ? { ...s, kind: 'gemmy' } : null;
}

/** One picture pet's look (the phone's packLooks entry: l look, h hue, s sat, b bright, sp speed, m mirror, z size, n name). */
export interface PackLook {
  look: number;
  hue: number;
  sat: number;
  bright: number;
  speed: number;
  mirror: boolean;
  size: number;
  nickname: string;
}

const n = (v: unknown, def: number, lo: number, hi: number) => {
  const x = typeof v === 'number' && Number.isFinite(v) ? v : def;
  return x < lo ? lo : x > hi ? hi : x;
};

export function packLookOf(s: J, id: string): PackLook {
  const all = isObj(s.packLooks) ? (s.packLooks as J) : {};
  const l = isObj(all[id]) ? (all[id] as J) : {};
  return {
    look: Math.round(n(l.l, 0, 0, 8)),
    hue: n(l.h, 0, -180, 180),
    sat: n(l.s, 1, 0, 2),
    bright: n(l.b, 0, -0.5, 0.5),
    speed: n(l.sp, 1, 0.25, 3),
    mirror: typeof l.m === 'boolean' ? l.m : false,
    size: n(l.z, 1, 0.5, 2),
    nickname: typeof l.n === 'string' ? l.n.slice(0, 24) : '',
  };
}

export function withPackLook(s: J, id: string, l: PackLook): J {
  const all = isObj(s.packLooks) ? { ...(s.packLooks as J) } : {};
  all[id] = { l: l.look, h: l.hue, s: l.sat, b: l.bright, sp: l.speed, m: l.mirror, z: l.size, n: l.nickname };
  return { ...s, packLooks: all };
}

/** The prefs patch that saves [s] and shows the pet. */
export const showPetPatch = (s: J): Record<string, unknown> => ({ petSettings: JSON.stringify(s), gemmyEnabled: true, gemmyIntroSeen: true });
