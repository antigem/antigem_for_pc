// Offline test of the custom Jarvis avatar's host side (src/core/jarvis/avatar.ts + JarvisEngine.avatarRequest): file
// layout, checks of what the view sends, atomic writes, per-state lookup, folder import, the switch / size prefs and the
// state the views get. Everything lives in a temp folder (never ~/.antigem); no bridge, no agents.
//   npx esbuild dev/test-jarvis-avatar.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-jarvis-avatar.mjs && node dist/test-jarvis-avatar.mjs
/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AVATAR_SLOTS, AvatarError, JarvisAvatar, pngSize } from '../src/core/jarvis/avatar';
import { JarvisEngine } from '../src/core/jarvis/engine';
import type { KeyValueStore } from '../src/core/types';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 300)}` : ''}`);
  }
}
const throws = (f: () => unknown) => {
  try {
    f();
    return null;
  } catch (e) {
    return e;
  }
};

// ------------------------------------------------------------------------------------------------ fake pictures

/** Just enough of a PNG for the header check: signature + IHDR with this size. */
function png(w: number, h: number, extra = 64): Buffer {
  const b = Buffer.alloc(33 + extra);
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(b, 0);
  b.writeUInt32BE(13, 8);
  b.write('IHDR', 12, 'latin1');
  b.writeUInt32BE(w, 16);
  b.writeUInt32BE(h, 20);
  return b;
}
const jpeg = (n = 200) => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(n, 7)]);
const url = (mime: string, b: Buffer) => `data:${mime};base64,${b.toString('base64')}`;
const ROUND = url('image/png', png(288, 288));
const SOURCE = url('image/jpeg', jpeg());

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'jarvis-avatar-test-'));
const files = (dir: string) => (fs.existsSync(dir) ? fs.readdirSync(dir).sort() : []);

try {
  // ---------------------------------------------------------------------------------------------- storage
  console.log('storage');
  {
    const dir = path.join(tmp, 'store', 'jarvis_avatar');
    const a = new JarvisAvatar(dir);
    check('the slots VS Code draws', AVATAR_SLOTS.join() === 'idle,thinking,banner', AVATAR_SLOTS);
    check('switch off: no slots and nothing read', a.view(false, 1).slots.length === 0 && !fs.existsSync(dir));
    check('switch on, no folder yet: no slots, nothing created', a.view(true, 1).slots.length === 0 && !fs.existsSync(dir));
    check('pngSize reads the header', JSON.stringify(pngSize(png(288, 288))) === '{"width":288,"height":288}' && pngSize(jpeg()) === null);

    // what the view must send
    const bad: [string, () => unknown][] = [
      ['a slot that is not drawn here', () => a.save('listening' as any, ROUND, SOURCE)],
      ['round not a data URL', () => a.save('idle', 'hello', SOURCE)],
      ['round as JPEG', () => a.save('idle', url('image/jpeg', jpeg()), SOURCE)],
      ['round claims PNG but is not one', () => a.save('idle', url('image/png', jpeg()), SOURCE)],
      ['round not square', () => a.save('idle', url('image/png', png(288, 200)), SOURCE)],
      ['round too large in px', () => a.save('idle', url('image/png', png(2048, 2048)), SOURCE)],
      ['round too many bytes', () => a.save('idle', url('image/png', png(288, 288, 1100 * 1024)), SOURCE)],
      ['source not a JPEG', () => a.save('idle', ROUND, url('image/jpeg', png(10, 10)))],
      ['source as PNG', () => a.save('idle', ROUND, url('image/png', png(10, 10)))],
      ['source too big', () => a.save('idle', ROUND, url('image/jpeg', jpeg(7 * 1024 * 1024)))],
      ['empty source', () => a.save('idle', ROUND, 'data:image/jpeg;base64,')],
    ];
    for (const [name, f] of bad) check(`refused: ${name}`, throws(f) instanceof AvatarError, String(throws(f)));
    check('nothing written by refused saves', files(dir).length === 0, files(dir));

    const v0 = a.stamp;
    a.save('idle', ROUND, SOURCE);
    check('save writes <slot>.png and <slot>_src.jpg, no temp file left', files(dir).join() === 'idle.png,idle_src.jpg', files(dir));
    check('save bumps the version', a.stamp > v0);
    check('slots after save', a.view(true, 1).slots.join() === 'idle');
    check('switch off still hides the slots', a.view(false, 1).slots.length === 0);
    const pics = a.pictures();
    check('pictures: the round PNG as a data URL', pics.idle === ROUND && Object.keys(pics).join() === 'idle', Object.keys(pics));
    check('source: the kept original', a.source('idle') === SOURCE);
    check('source of a state without a picture: null', a.source('thinking') === null);

    a.save('banner', ROUND, SOURCE);
    check('slots keep the fixed order', a.view(true, 1).slots.join() === 'idle,banner');
    // saving again replaces the files
    const round2 = url('image/png', png(256, 256, 10));
    a.save('idle', round2, SOURCE);
    check('a second save replaces the picture', a.pictures().idle === round2);

    // a file that can't be used is left out (that state falls back)
    fs.writeFileSync(path.join(dir, 'thinking.png'), 'not a png');
    const p2 = a.pictures();
    check('a broken file is skipped, the rest still loads', !p2.thinking && !!p2.idle && !!p2.banner, Object.keys(p2));

    // another window wrote / replaced / removed a file: the next read sees it and bumps the version
    fs.rmSync(path.join(dir, 'thinking.png'));
    let v1 = a.stamp;
    a.pictures();
    check('a picture removed by another window goes (version bumped)', a.stamp > v1 && !a.view(true, 1).slots.includes('thinking'));
    v1 = a.stamp;
    fs.writeFileSync(path.join(dir, 'thinking.png'), png(288, 288));
    a.pictures();
    check('a picture from another window shows up (version bumped)', a.stamp > v1 && a.view(true, 1).slots.includes('thinking'));
    v1 = a.stamp;
    a.pictures();
    check('reading again without a change keeps the version', a.stamp === v1);
    fs.writeFileSync(path.join(dir, 'thinking.png'), png(288, 288, 500));
    a.pictures();
    check('a picture replaced by another window (version bumped)', a.stamp > v1);
    a.save('banner', ROUND, SOURCE);
    v1 = a.stamp;
    a.pictures();
    check("this window's own save is not read as another window's", a.stamp === v1);

    a.remove('banner');
    check('remove deletes both files', !files(dir).includes('banner.png') && !files(dir).includes('banner_src.jpg'), files(dir));
    check('remove updates the slots', a.view(true, 1).slots.join() === 'idle,thinking');
    a.remove('banner');
    check('removing again is harmless', a.view(true, 1).slots.join() === 'idle,thinking');

    // a fresh instance reads the folder
    const b = new JarvisAvatar(dir);
    check('a new host finds the saved pictures', b.view(true, 1).slots.join() === 'idle,thinking');
  }

  // ---------------------------------------------------------------------------------------------- folder import
  console.log('folder import');
  {
    const src = path.join(tmp, 'pick');
    fs.mkdirSync(src);
    fs.writeFileSync(path.join(src, 'Idle.PNG'), png(400, 300));
    fs.writeFileSync(path.join(src, 'thinking.jpg'), jpeg());
    fs.writeFileSync(path.join(src, 'THINKING.webp'), Buffer.from('RIFF0000WEBP'));
    fs.writeFileSync(path.join(src, ' banner .jpeg'), jpeg());
    fs.writeFileSync(path.join(src, 'listening.png'), png(10, 10));
    fs.writeFileSync(path.join(src, 'banner.txt'), 'not a picture');
    fs.writeFileSync(path.join(src, 'notes.png'), png(10, 10));
    fs.writeFileSync(path.join(src, 'empty.png'), '');
    fs.mkdirSync(path.join(src, 'idle.png.d'));
    const a = new JarvisAvatar(path.join(tmp, 'unused'));
    const got = a.readFolder(src);
    check('picks idle, thinking and banner (any case, trimmed)', Object.keys(got).sort().join() === 'banner,idle,thinking', Object.keys(got));
    check('keeps the picture type', got.idle!.startsWith('data:image/png;base64,') && got.banner!.startsWith('data:image/jpeg;base64,'));
    check('one file per state (the first by name)', got.thinking!.startsWith('data:image/webp;base64,'), got.thinking?.slice(0, 30));
    check('voice / floating-orb states and other files ignored', !('listening' in got));
    check('a folder that does not exist: nothing', Object.keys(a.readFolder(path.join(tmp, 'nope'))).length === 0);
    check('reading a folder writes nothing', !fs.existsSync(path.join(tmp, 'unused')));
  }

  // ---------------------------------------------------------------------------------------------- engine
  console.log('engine');
  {
    const mem = new Map<string, unknown>();
    const store: KeyValueStore = { get: <T>(k: string) => mem.get(k) as T | undefined, set: (k, v) => void mem.set(k, v) };
    const broadcasts: any[] = [];
    // only what the avatar paths touch; anything else would show up as a failure
    const host = new Proxy(
      { broadcast: (m: unknown) => broadcasts.push(m), conversations: () => [], refreshConversations: () => undefined, refreshSettings: () => undefined },
      { get: (t: any, k) => (k in t ? t[k] : () => undefined) },
    );
    const dir = path.join(tmp, 'engine', 'jarvis_avatar');
    const j = new JarvisEngine({
      host,
      store,
      log: (l) => process.env.VERBOSE && console.log(l),
      bridge: { json: async () => ({}) as any },
      mcp: { url: (p: string) => `http://127.0.0.1:1/${p}`, headers: () => ({}), boundPort: null },
      avatarDir: dir,
    });
    const req = (m: Record<string, unknown>, pick: () => Promise<string | null> = async () => null) => j.avatarRequest({ type: 'jarvisAvatar', reqId: 'r', ...m } as any, pick);

    const s0 = j.snapshot().avatar!;
    check('off by default: robot, size 100 %, no slots', s0.enabled === false && s0.scale === 1 && s0.slots.length === 0, s0);
    check('the settings link to Screen & look', JSON.stringify(await j.settings.page('jarvis')).includes('"local:jarvis.look"'));

    const f0 = await req({ action: 'files' });
    check('files with nothing saved', f0.ok && Object.keys(f0.pictures ?? {}).length === 0, f0);

    const bad = await req({ action: 'save', slot: 'idle', round: 'data:image/png;base64,AAAA', source: SOURCE });
    check('a bad picture: ok false with the reason, switch stays off', !bad.ok && !!bad.error && !j.prefs.get('avatarEnabled'), bad);
    const badSlot = await req({ action: 'save', slot: 'speaking', round: ROUND, source: SOURCE });
    check('an unknown slot: ok false', !badSlot.ok, badSlot);

    const saved = await req({ action: 'save', slot: 'thinking', round: ROUND, source: SOURCE });
    check('save: ok', saved.ok, saved);
    check('saving the first picture turns the avatar on', j.prefs.get('avatarEnabled') === true);
    const s1 = j.snapshot().avatar!;
    check('state: on, the slot listed, a new version', s1.enabled && s1.slots.join() === 'thinking' && s1.version > s0.version, s1);

    const files = await req({ action: 'files' });
    check('files: the saved pictures', files.ok && files.pictures?.thinking === ROUND && !files.pictures?.idle, Object.keys(files.pictures ?? {}));
    const src = await req({ action: 'source', slot: 'thinking' });
    check('source: the original for Adjust', src.ok && src.source === SOURCE);
    const none = await req({ action: 'source', slot: 'idle' });
    check('source without a picture: null', none.ok && none.source === null, none);

    await req({ action: 'set', scale: 0.3 });
    check('size is kept within 60 … 100 %', j.prefs.get('avatarScale') === 0.6 && j.snapshot().avatar!.scale === 0.6);
    await req({ action: 'set', scale: 0.834 });
    check('size rounded to whole percents', j.prefs.get('avatarScale') === 0.83, j.prefs.get('avatarScale'));
    await req({ action: 'set', scale: Number.NaN });
    check('a bad size is ignored', j.prefs.get('avatarScale') === 0.83);
    mem.set('jarvis.prefs', { ...(mem.get('jarvis.prefs') as object), avatarScale: 7 });
    check('a stored size out of range is clamped in the state', new JarvisEngine({ host, store, log: () => undefined, bridge: { json: async () => ({}) as any }, mcp: { url: () => '', headers: () => ({}), boundPort: null }, avatarDir: dir }).snapshot().avatar!.scale === 1);

    await req({ action: 'set', on: false });
    const s2 = j.snapshot().avatar!;
    check('switch off: the robot again, pictures kept', !s2.enabled && s2.slots.length === 0 && fs.existsSync(path.join(dir, 'thinking.png')));
    await req({ action: 'set', on: true });
    check('switch on again: the slots are back', j.snapshot().avatar!.slots.join() === 'thinking');

    const cancelled = await req({ action: 'pickFolder' }, async () => null);
    check('folder dialog cancelled', cancelled.ok && cancelled.cancelled === true, cancelled);
    const picked = await req({ action: 'pickFolder' }, async () => path.join(tmp, 'pick'));
    check('folder picked: its pictures by state', picked.ok && Object.keys(picked.files ?? {}).sort().join() === 'banner,idle,thinking', Object.keys(picked.files ?? {}));

    const rm = await req({ action: 'remove', slot: 'thinking' });
    check('remove: ok, gone from the state', rm.ok && j.snapshot().avatar!.slots.length === 0, j.snapshot().avatar);
    const unknown = await req({ action: 'explode' });
    check('an unknown action: ok false', !unknown.ok, unknown);

    // the views get the change (flush runs 250 ms later)
    await new Promise((r) => setTimeout(r, 400));
    const last = broadcasts.filter((m) => m.type === 'jarvis' && m.state.avatar).pop();
    check('views get the avatar state', !!last && Array.isArray(last.state.avatar.slots), broadcasts.length);
    j.dispose();
  }
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}

console.log(`\n${passes} passed, ${failures} failed`);
process.exit(failures ? 1 : 0);
