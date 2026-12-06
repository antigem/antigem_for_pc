// pet_mcp (port of the app's PetMcp.kt), served at /pet: lets a model make, change, preview, show, import, export and
// choose the floating pet. Packs made here are normal dsh-Go-compatible pet packs (pack.json + sheets) and go through
// the same checks as a zip the user imports. Tool names and texts are the app's; only what is about the phone (paths,
// vibration, over other apps) says this computer instead.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PackError, PackLimits, PackStates, primaryAnim } from '../../../shared/petPack';
import { T } from '../../../webview/src/pets/texts';
import { S, errorResult, jsonResult, text, type McpResult, type McpServerDef, type McpTool } from '../mcp/server';
import { buildPack, sourceFile } from './frames';
import type { Pets } from './index';
import { packPreview } from './preview';
import { DRAWN_PETS, packLookOf, petInUse, readPetSettings, withPackLook } from './prefs';
import { clamp, has, itemString, nanoName, optArr, optBool, optDouble, optInt, optString, type J } from './util';

export const INSTRUCTIONS =
  "Controls AntiGem's floating pet and makes picture pets (pet packs). Call pet_format once before making a pet: it " +
  'explains the states, reactions, moves and the ways to give pictures. pet_create builds a pack from pixel-art text grids, SVG, ' +
  'PNG frames, a sprite sheet, a GIF or an APNG; read its coverage and warnings, look at the picture it returns (or pet_preview), fix ' +
  'with pet_update, and show states live with pet_play. pet_import takes dsh-Go pet zips and Codex pets. Paths are absolute paths on this ' +
  'computer, https links or data: URIs. Ask the user before pet_delete.';

const prop = S.prop;
const idProp = { id: prop('string', 'Pack id (see pet_list)') };
const buildProps = {
  name: prop('string', 'Shown name, e.g. Bun'),
  author: prop('string', 'Who made it'),
  license: prop('string', 'e.g. CC-BY-4.0, CC0-1.0, MIT'),
  source: prop('string', 'https link to where it comes from'),
  description: prop('string', 'One line about it'),
  pixel_art: prop('boolean', 'true: drawn with sharp whole pixels (pixel grids, small PNGs); false: smooth art'),
  palette: prop('object', 'Shared palette for pixels frames: {"a": "#ff8800", "k": "#000000"}; \'.\' and \' \' are see-through'),
  fps: prop('number', 'Default frames per second for every animation (default 8)'),
  width: prop('number', 'SVG frames: picture width in art px'),
  height: prop('number', 'SVG frames: picture height in art px'),
  scale: prop('number', 'SVG frames: picture px per art px (default 4)'),
  animations: prop(
    'object',
    'name → frames. Each: {pixels: {frames: [[rows...]...], palette?}} | {svg: ["<svg…>"...]} | {png: [path...]} | ' +
      '{sheet: {src, frameW, frameH, cols?, count?}} | {gif: path} | {apng: path}; plus fps or ms (number or per-frame list), loop (default true), ' +
      'order (frame indices, e.g. [0,1,2,1]), scale (picture px per art px). Names that match a state/reaction/move are bound to it.',
  ),
  states: prop('object', 'state → [animation names] (idle required). States: idle, thinking, working, juggling, sweeping, notification, attention, error, carrying, sleeping, waking'),
  reactions: prop('object', 'tapLeft / tapRight / tickle / annoyed / drag → animation name or list'),
  roam: prop('object', '{anim, faces: left|right|front}: the walking animation and which way the art faces'),
  tiers: prop('object', 'busy tiers: {working: [{min: 3, anim}, {min: 2, anim}, {min: 1, anim}]}'),
  timings: prop('object', '{minDisplay: {state: ms}, autoReturn: {state: ms}, playMs: {anim: ms}, wakeMs}'),
  idlePool: prop('object', '{anims: [{anim, ms, weight}]}: idle extras'),
  bonus: prop('object', 'state → {anims: [...], chance: 0..1}: an intro clip when the state starts (chance 1 = always)'),
  hitBoxes: prop('object', 'body boxes for touches (art px): {default, wide, sleeping, byAnim: {anim: box}}'),
  contentBox: prop('object', 'the idle body box {x,y,w,h} in art px (default: measured from the idle picture)'),
  anchor: prop('object', '{x, baseline}: body centre and feet line (default: measured)'),
  antigem: prop(
    'object',
    'AntiGem extras: moves {dance, special, eat, wave, hop, spin, yawn, look, love, happy, surprised, dizzy, angry → anim}, ' +
      'lines {hello, tap, work, done, waiting ({chat}), error, wake, grab, dance, eat, special, nap, bye, name → [texts]}, motion {bob, breathe, squash, tilt, spin, shadow, size}, ' +
      'events {anim: [{frame, fx: hearts|sparkles|z, count, haptic: light|strong, say}]}, looks [{name, hue, sat, bright, contrast}], ' +
      'emoji, tag, about, treat (emoji), special {name, emoji, anim, line}',
  ),
  apply: prop('boolean', 'Make it the pet now (pet_create default true)'),
  preview: prop('boolean', 'Return a picture of the result (default true)'),
};

export const TOOLS: McpTool[] = [
  S.tool('pet_format', 'How picture pets work: the pack format, states, reactions, AntiGem\'s moves, the ways to give pictures, sizes and tips. Read it once before pet_create.', [], {}),
  S.tool('pet_list', 'The pets: the drawn ones and every picture pet pack (with memory, states it has, warnings), and which one is in use.', [], {}),
  S.tool('pet_get', 'One pack: its pack.json, what each state shows (own animation or which one it borrows), memory and warnings.', ['id'], idProp),
  S.tool(
    'pet_create',
    'Make a picture pet from frames (pixel text, SVG, PNG, sheet, GIF, APNG). Checks it, prepares it for AntiGem, returns coverage, warnings and a picture of every animation.',
    ['animations'],
    { id: prop('string', 'Pack id (letters, digits, -). Same id again replaces it.'), ...buildProps },
  ),
  S.tool('pet_update', 'Change a pack: give only what changes (animations add or replace, remove [names], states, reactions, antigem extras, name...).', ['id'], {
    ...idProp,
    remove: S.strings('Animation names to remove'),
    ...buildProps,
  }),
  S.tool('pet_preview', 'A picture of a pack\'s animations (one row each, its frames in order) to check the art.', ['id'], {
    ...idProp,
    anims: S.strings('Only these animations (default: all, up to 24)'),
    frames: prop('number', 'Frames per row at most (default 10)'),
  }),
  S.tool(
    'pet_play',
    'Shows something on the pet on screen for a while: a state (thinking, working, juggling, sweeping, notification, attention, error, sleeping, waking), ' +
      'a reaction (tapLeft, tapRight, tickle, annoyed, drag), a move (dance, special, eat, wave...), or an animation by name.',
    ['what'],
    { what: prop('string', 'What to show'), seconds: prop('number', 'How long (default 5)') },
  ),
  S.tool('pet_apply', 'Use a pet: a pack id, or a drawn pet (gemmy, kitsu, frost, beep, mochi, cinder, mist, lotl). Turns the pet on.', ['id'], idProp),
  S.tool('pet_settings', 'Read or change pet settings. Give only what changes. Picture pet look options apply to the pack in use (or pack).', [], {
    pack: prop('string', 'The pack whose look to change (default: the one in use)'),
    size: prop('number', 'Pet size 0.6–1.6'),
    opacity: prop('number', '0.35–1'),
    working_animation: prop('string', 'Picture pets while an agent works', ['full', 'calm', 'still']),
    speech: prop('boolean', 'Speech bubbles'),
    effects: prop('boolean', 'Hearts and sparkles'),
    go_still_after: prop('number', 'Seconds (0 = never)'),
    nickname: prop('string', "Picture pet's name"),
    look: prop('number', "0 = original, 1… = the pack's looks"),
    hue: prop('number', 'Colour turn −180…180'),
    saturation: prop('number', '0–2'),
    brightness: prop('number', '−0.5–0.5'),
    speed: prop('number', 'Animation speed 0.25–3'),
    mirror: prop('boolean', 'Face the other way'),
    pack_size: prop('number', 'Picture pet size on top of the pet size, 0.5–2'),
  }),
  S.tool('pet_import', 'Import a pet zip: a dsh-Go pack (pack.json + sheets) or a Codex pet (pet.json + spritesheet).', ['src'], {
    src: prop('string', 'Absolute path on this computer, https link, or data: URI of the zip'),
    apply: prop('boolean', 'Use it now (default false)'),
  }),
  S.tool('pet_export', 'Save a pack as a zip (works here and in dsh-Go).', ['id'], {
    ...idProp,
    path: prop('string', 'Where to save (default: ~/.antigem/pets/exports/<id>.zip)'),
  }),
  S.tool('pet_delete', 'Delete a pack. Ask the user first.', ['id'], idProp),
  S.tool(
    'pet_store_list',
    'The Pet Store: pets published on GitHub (AntiGem Pets and any repositories the user added), with whether each is installed or has an update.',
    [],
    { refresh: prop('boolean', 'Fetch the lists again (default true)'), source: prop('string', 'Only this source (its key from the list)') },
  ),
  S.tool('pet_store_install', 'Get (or update) a pet from the Pet Store; then pet_apply to use it.', ['id'], {
    id: prop('string', "The pet's id in the store"),
    source: prop('string', 'Its source key when several sources have that id'),
    apply: prop('boolean', 'Use it right away (default false)'),
  }),
  S.tool('pet_store_add_source', 'Add a GitHub repository (or an index.json link) as a Pet Store source. Ask the user first.', ['link'], {
    link: prop('string', 'e.g. https://github.com/user/repo or user/repo'),
  }),
];

const withImage = (o: unknown, png: Buffer | null): McpResult => ({
  content: [{ type: 'text', text: JSON.stringify(o, null, 2) }, ...(png ? [{ type: 'image' as const, mimeType: 'image/png', data: png.toString('base64') }] : [])],
});

export function petMcp(pets: Pets): McpServerDef {
  return {
    path: '/pet',
    name: 'pet_mcp',
    instructions: INSTRUCTIONS,
    tools: () => TOOLS,
    call: (name, args) => callTool(pets, name, args),
  };
}

export async function callTool(pets: Pets, name: string, args: J): Promise<McpResult> {
  try {
    switch (name) {
      case 'pet_format':
        return text(FORMAT);
      case 'pet_list':
        return jsonResult(list(pets));
      case 'pet_get': {
        const id = optString(args, 'id');
        const src = pets.packs.info(id) ? pets.packs.sourceJson(id) : null;
        if (!src) throw new PackError('not-found', `no pack "${id}"`);
        return jsonResult({ ...report(pets, id), pack_json: src });
      }
      case 'pet_create':
        return await build(pets, args, false);
      case 'pet_update':
        return await build(pets, args, true);
      case 'pet_preview': {
        const id = optString(args, 'id');
        const m = pets.packs.info(id) ? pets.packs.manifest(id) : null;
        if (!m) return errorResult(`no pack "${id}"`);
        const only = optArr(args, 'anims')?.map(itemString) ?? null;
        const p = await packPreview(pets.packs.dirOf(id), m, only, clamp(optInt(args, 'frames', 10), 1, 24), pets.frameContext());
        if (!p.rows.length) return errorResult(`no such animations in "${id}"`);
        return withImage(
          {
            id,
            note: 'One row per animation, frames left to right (repeats shown once).',
            rows: p.rows.map((r) => `${r.name}: ${r.frames} f · ${r.ms} ms${r.loop ? '' : ' · once'}`),
            ...(p.note ? { picture: p.note } : {}),
          },
          p.png,
        );
      }
      case 'pet_play': {
        const what = optString(args, 'what').trim();
        if (!what) return errorResult('what to show?');
        const shown = pets.host?.play(what, clamp(Math.round(optDouble(args, 'seconds', 5) * 1000), 300, 60_000)) ?? false;
        return jsonResult({
          ok: true,
          shown_on: shown ? 'the pet on screen' : 'nothing: no pet is on screen now (open AntiGem, and turn the pet on in Settings → Pets)',
        });
      }
      case 'pet_apply':
        return apply(pets, optString(args, 'id'));
      case 'pet_settings':
        return settings(pets, args);
      case 'pet_import': {
        const { file, temp } = await sourceFile(optString(args, 'src'), PackLimits.ZIP_BYTES, '.zip', pets.tmpDir);
        try {
          const r = await pets.packs.importZip(file);
          if (optBool(args, 'apply', false)) pets.use(r.info.id);
          return jsonResult({ ...report(pets, r.info.id), replaced: r.replaced, warnings: r.warnings });
        } finally {
          if (temp) fs.rmSync(file, { force: true });
        }
      }
      case 'pet_export': {
        const id = optString(args, 'id');
        if (!pets.packs.info(id)) return errorResult(`no pack "${id}"`);
        let out = optString(args, 'path').trim() || path.join(pets.dir, 'exports', `${id}.zip`);
        if (out === '~' || out.startsWith('~/')) out = path.join(os.homedir(), out.slice(1));
        if (!path.isAbsolute(out)) return errorResult('path must be an absolute path on this computer');
        const zip = pets.packs.exportZip(id);
        fs.mkdirSync(path.dirname(out), { recursive: true });
        fs.writeFileSync(out, zip);
        return jsonResult({ saved: out, bytes: zip.length });
      }
      case 'pet_store_list': {
        if (optBool(args, 'refresh', true)) await pets.store.refresh();
        const only = optString(args, 'source');
        const stateText = { get: 'not installed', other: 'another pet with this id is installed', installed: 'installed', update: 'update' } as const;
        return jsonResult({
          sources: pets.store.allSources().map((s) => {
            const c = pets.store.catalogOf(s.key);
            return { key: s.key, name: s.name, link: s.page, pets: c?.entries.length ?? 0, ...(c?.error ? { error: c.error } : {}) };
          }),
          pets: pets.store.all(only || undefined).map((e) => ({
            id: e.id,
            name: e.name,
            version: e.version,
            description: e.description,
            authors: e.authors,
            license: e.license,
            tags: e.tags,
            size_kb: Math.trunc(e.size / 1024),
            source: e.source.key,
            state: stateText[pets.store.stateOf(e)],
          })),
        });
      }
      case 'pet_store_install': {
        const id = optString(args, 'id');
        const src = optString(args, 'source');
        if (!pets.store.all().some((e) => e.id === id)) await pets.store.refresh();
        const e = pets.store.all().find((x) => x.id === id && (!src || x.source.key === src));
        if (!e) return errorResult(`no pet "${id}" in the store (see pet_store_list)`);
        let r;
        try {
          r = await pets.store.install(e, pets.tmpDir);
        } catch (x) {
          return errorResult(x instanceof Error ? x.message : String(x));
        }
        if (optBool(args, 'apply', false)) pets.use(r.info.id);
        return jsonResult({ ...report(pets, r.info.id), version: e.version, replaced: r.replaced });
      }
      case 'pet_store_add_source': {
        let s;
        try {
          s = await pets.store.addSource(optString(args, 'link'));
        } catch (x) {
          return errorResult((x instanceof Error && x.message) || 'could not add it');
        }
        return jsonResult({ added: s.key, pets: pets.store.catalogOf(s.key)?.entries.length ?? 0 });
      }
      case 'pet_delete': {
        const id = optString(args, 'id');
        if (!(await pets.deletePack(id))) return errorResult(`no pack "${id}"`);
        return jsonResult({ deleted: id });
      }
      default:
        return errorResult(`unknown tool ${name}`);
    }
  } catch (e) {
    if (e instanceof PackError) return errorResult(`${e.code}: ${e.detail}`);
    return errorResult(e instanceof Error ? e.message : String(e));
  }
}

// ------------------------------------------------------------------------------------------------ tools

const DRAWN_NAMES: Record<string, { name: string; tag: string }> = T.pets as unknown as Record<string, { name: string; tag: string }>;

function list(pets: Pets) {
  const s = readPetSettings(pets.prefs());
  return {
    in_use: petInUse(s),
    drawn_pets: DRAWN_PETS.map((id) => ({ id, name: DRAWN_NAMES[id]?.name ?? id, about: DRAWN_NAMES[id]?.tag ?? '' })),
    packs: pets.packs.packs().map((p) => ({
      id: p.id,
      name: p.name,
      author: p.author,
      license: p.license,
      animations: p.animations,
      frames: p.frames,
      memory_mb: (pets.packs.sheetBytes(p.id) / 1048576).toFixed(1),
      states: p.states,
      origin: p.origin,
      warnings: p.warnings.length,
    })),
  };
}

/** What a pack shows for every state, reaction and move, its memory and how often its pictures change. */
function report(pets: Pets, id: string): J {
  const info = pets.packs.info(id);
  const m = pets.packs.manifest(id);
  const o: J = { id };
  if (info) {
    o.name = info.name;
    o.memory_mb = (pets.packs.sheetBytes(id) / 1048576).toFixed(2);
    o.disk_kb = Math.trunc(info.diskBytes / 1024);
  }
  if (!m) return { ...o, note: 'its pack.json could not be read' };
  const pictures = new Set<string>();
  for (const a of m.animations.values()) for (const f of a.frames) pictures.add(`${a.sheet}#${a.frameW}x${a.frameH}#${a.cols}#${f.cell}`);
  o.distinct_pictures = pictures.size;
  const states: J = {};
  for (const s of PackStates.ALL) {
    const own = primaryAnim(m, s);
    if (own) states[s] = own.name;
    else {
      const borrowed = (PackStates.FALLBACK[s] ?? []).map((x) => primaryAnim(m, x)).find((a) => !!a);
      states[s] = borrowed ? `(borrows ${borrowed.name})` : '(idle)';
    }
  }
  o.states = states;
  o.reactions = Object.fromEntries(PackStates.REACTIONS.map((r) => [r, m.reactions.get(r)?.join(', ') ?? '(none: the body motion only)']));
  o.moves = Object.fromEntries(PackStates.MOVES.filter((mv) => m.ext.moves[mv]).map((mv) => [mv, m.ext.moves[mv].join(', ')]));
  o.roam = m.roamAnim ?? '(none)';
  const rates: J = {};
  for (const a of m.animations.values()) {
    const still = new Set(a.frames.map((f) => f.cell)).size <= 1;
    if (still || a.totalMs <= 0) continue;
    // repeated frames in a row are one picture change
    const changes = a.frames.filter((f, i) => i === 0 || f.cell !== a.frames[i - 1].cell).length;
    rates[a.name] = `${((changes * 1000) / a.totalMs).toFixed(1)}/s`;
  }
  o.picture_changes = rates;
  o.pixel_art = m.pixelArt;
  if (m.warnings.length) o.warnings = m.warnings;
  return o;
}

async function build(pets: Pets, args: J, update: boolean): Promise<McpResult> {
  const id0 = optString(args, 'id').trim();
  const base = update ? (pets.packs.info(id0) ? pets.packs.sourceJson(id0) : null) : null;
  if (update && !base) return errorResult(`no pack "${id0}"`);
  const baseDir = update ? pets.packs.dirOf(id0) : null;
  const work = path.join(pets.tmpDir, `pet-build-${nanoName()}`);
  try {
    const json = await buildPack(args, base, baseDir, work, pets.frameContext());
    if (update) json.id = id0;
    const r = await pets.packs.importFolder(work, json, 'mcp');
    if (optBool(args, 'apply', !update)) pets.use(r.info.id);
    const out: J = { ...report(pets, r.info.id), replaced: r.replaced };
    if (r.warnings.length) out.warnings = r.warnings;
    out.next = 'Look at the picture below; fix with pet_update; show a state live with pet_play.';
    let png: Buffer | null = null;
    if (optBool(args, 'preview', true)) {
      const m = pets.packs.manifest(r.info.id);
      if (m) {
        const p = await packPreview(pets.packs.dirOf(r.info.id), m, null, 8, pets.frameContext());
        png = p.png;
        if (p.note) out.picture = p.note;
      }
    }
    return withImage(out, png);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

function apply(pets: Pets, id: string): McpResult {
  if (!pets.use(id)) return errorResult(`no pet "${id}" (see pet_list)`);
  return jsonResult({ in_use: id });
}

const LOOK_KEYS = ['nickname', 'look', 'hue', 'saturation', 'brightness', 'speed', 'mirror', 'pack_size'];

function settings(pets: Pets, a: J): McpResult {
  let s = readPetSettings(pets.prefs());
  if (has(a, 'size')) s.size = clamp(optDouble(a, 'size', 1), 0.6, 1.6);
  if (has(a, 'opacity')) s.opacity = clamp(optDouble(a, 'opacity', 1), 0.35, 1);
  const work = ['full', 'calm', 'still'].indexOf(optString(a, 'working_animation'));
  if (work >= 0) s.workAnim = work;
  if (has(a, 'speech')) s.speech = optBool(a, 'speech', true);
  if (has(a, 'effects')) s.effects = optBool(a, 'effects', true);
  if (has(a, 'go_still_after')) s.restAfter = Math.max(0, optInt(a, 'go_still_after', 5));
  const pack = optString(a, 'pack').trim() || (typeof s.pack === 'string' ? s.pack : '');
  if (pack && LOOK_KEYS.some((k) => has(a, k))) {
    const l = packLookOf(s, pack);
    if (has(a, 'nickname')) l.nickname = optString(a, 'nickname').slice(0, 24);
    if (has(a, 'look')) l.look = clamp(optInt(a, 'look', 0), 0, 8);
    if (has(a, 'hue')) l.hue = clamp(optDouble(a, 'hue', 0), -180, 180);
    if (has(a, 'saturation')) l.sat = clamp(optDouble(a, 'saturation', 1), 0, 2);
    if (has(a, 'brightness')) l.bright = clamp(optDouble(a, 'brightness', 0), -0.5, 0.5);
    if (has(a, 'speed')) l.speed = clamp(optDouble(a, 'speed', 1), 0.25, 3);
    if (has(a, 'mirror')) l.mirror = optBool(a, 'mirror', false);
    if (has(a, 'pack_size')) l.size = clamp(optDouble(a, 'pack_size', 1), 0.5, 2);
    s = withPackLook(s, pack, l);
  }
  pets.host?.patchPrefs({ petSettings: JSON.stringify(s) });
  const nOr = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const bOr = (v: unknown, d: boolean) => (typeof v === 'boolean' ? v : d);
  const inUse = petInUse(s);
  const out: J = {
    in_use: inUse,
    size: nOr(s.size, 1),
    opacity: nOr(s.opacity, 1),
    working_animation: ['full', 'calm', 'still'][clamp(Math.round(nOr(s.workAnim, 1)), 0, 2)],
    speech: bOr(s.speech, true),
    effects: bOr(s.effects, true),
    go_still_after: nOr(s.restAfter, 5),
  };
  if (s.kind === 'pack' && typeof s.pack === 'string' && s.pack) {
    const l = packLookOf(s, s.pack);
    out.pack_look = { nickname: l.nickname, look: l.look, hue: l.hue, saturation: l.sat, brightness: l.bright, speed: l.speed, mirror: l.mirror, pack_size: l.size };
  }
  return jsonResult(out);
}

export const FORMAT = `# AntiGem picture pets (pet packs)

A picture pet is a normal pet pack: pack.json + sprite sheets, the same schema-1 format as dsh-Go (so packs work in both apps), plus an optional "antigem" block. AntiGem keeps its own brain for every pet (drag, fling, tap, double-tap, long-press menu, waiting badge, the chat glance, sleep), so a pack only says which picture shows when.

## Make one: pet_create
Give "animations": name → frames. Ways to give frames (each animation picks one):
- pixels: {"frames": [["..kk..", ".kyyk.", ...], ...], "palette": {"k": "#222034", "y": "#fbf236"}} - one character per pixel, '.' and ' ' see-through. Best for pixel art made from text. Put a shared "palette" at the top level.
- svg: ["<svg viewBox='0 0 32 32'>…</svg>", ...] with top-level width/height (art px) and scale (picture px per art px, default 4). SVG is drawn by an open AntiGem view.
- png: [path or https or data: URI, ...] - one picture per frame (same size).
- sheet: {"src": path, "frameW": 64, "frameH": 64, "cols": 8, "count": 12}.
- gif: path / apng: path - every frame and its delay.
Per animation: fps (default 8) or ms (number or list), loop (default true), order ([0,1,2,1] to reuse frames).
Name animations after what they are for and they are bound automatically: states (idle, thinking, working, juggling, sweeping, notification, attention, error, sleeping, waking), reactions (tapLeft, tapRight, tickle, annoyed, drag), moves (dance, special, eat, wave, hop, spin, yawn, look, love, happy, surprised, dizzy, angry), roam/walk.

## States (what the agents are doing; idle alone is enough, missing ones borrow a related one, then idle)
idle (nothing runs; holds still after a while, plays idle extras now and then) · thinking (model thinking) · working (tools run / reply streams; tiers by running chats 1/2/3+) · juggling (subagents) · sweeping (compacting) · notification (a chat waits for the user: approval or question) · attention (a turn finished, one-off) · error (a turn failed, one-off) · sleeping · waking (one-off) · carrying (unused).
Priority: error > notification > sweeping > attention > juggling > working > thinking > idle > sleeping.
"bonus": {"thinking": {"anims": ["think-in"], "chance": 1}} plays an intro clip when a state starts.
"tiers": {"working": [{"min": 3, "anim": "building"}, {"min": 1, "anim": "typing"}]}.

## Reactions (touch) and AntiGem moves
tapLeft / tapRight (tap on that half), tickle (3 quick taps or a double-tap), annoyed (5 quick taps), drag (while held). antigem.moves: dance (menu Dance), special (the signature move; antigem.special {name, emoji, anim, line}), eat (Treat; antigem.treat = emoji), wave, hop, spin, yawn, look (idle tricks), love/happy/surprised/dizzy/angry (moods).

## AntiGem extras ("antigem" block)
- lines: {"hello": ["Hop hop!"], "tap": [...], "work": [...], "done": [...], "waiting": ["{chat} needs you!"], "error": [...], "wake": [...], "name": ["I'm Bun 🐰"]}
- motion: {"bob": 1, "breathe": 1, "squash": 1, "tilt": 1, "spin": true, "shadow": 1, "size": 1}. Default: a pet with one idle picture gets all of these; an animated pack only light squash/tilt and no shadow (draw your own shadow, or set shadow).
- events: {"happy": [{"frame": 2, "fx": "hearts", "count": 4, "haptic": "light", "say": "Yay"}]} - things that happen when an animation reaches a frame.
- looks: [{"name": "Night", "hue": 200, "sat": 0.8, "bright": -0.1}] - colour versions without new pictures.
- emoji, tag, about.

## Sizes
The idle body (contentBox, measured from the first idle picture) is drawn about 53 px tall at size 1. Art size is up to you: 24-64 px pixel art, or bigger smooth art with scale. Pixel art is drawn with whole pixels. Keep frame counts sensible: the pet redraws only when the picture changes, so 6-12 fps loops cost less than 20+ fps. Identical frames are stored once, so holding a pose by repeating a frame is free.

## The Pet Store
pet_store_list shows pets published on GitHub (the AntiGem Pets repository and any the user added); pet_store_install gets one. To publish a pet, the user adds it to a pet repository (see https://github.com/antigem/antigem_pets): pet_export gives the zip.

## Check it
pet_create returns what every state shows, warnings and a picture of the frames. Fix with pet_update (give only what changes, e.g. one animation). pet_play shows a state on the pet on screen. pet_export makes a zip to share (works in dsh-Go too).
`;
