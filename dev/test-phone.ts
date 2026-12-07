// Offline checks of Settings → Connect phone's phone list (src/core/phone): removing one phone, removing all, the
// "one phone" mode, and two AntiGem apps on one phone (debug + release) as two rows. No sshd, no network: the keys file,
// the token file and the bridge restart are stand-ins in a temp folder.
//   npx esbuild dev/test-phone.ts --bundle --platform=node --target=node20 --outfile=dist/test-phone.js && node dist/test-phone.js
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { PhoneAccess, type PairedPhone } from '../src/core/phone';
import { keyLine } from '../src/core/phone/sshd';
import type { KeyValueStore } from '../src/core/types';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-phone-test-'));
const results: string[] = [];
let passed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}\n     ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
}

const key = (id: string) => `ecdsa-sha2-nistp256 AAAAE2VjZHNhLXNoYTItbmlzdHAyNTYAAAAIbmlzdHAyNTY${id.replace(/-/g, '')} antigem-phone:${id}`;
const phone = (id: string, name: string, pairedAt: number, app?: string): PairedPhone => ({ id, name, publicKey: key(id), pairedAt, ...(app ? { app } : {}) });

function setup(phones: PairedPhone[], mode: 'one' | 'several' = 'several') {
  const mem = new Map<string, unknown>([
    ['phone.access.phones', phones],
    ['phone.access.mode', mode],
  ]);
  const store: KeyValueStore = { get: <T>(k: string) => mem.get(k) as T | undefined, set: (k, v) => void mem.set(k, v) };
  const keyFilePath = path.join(TMP, `authorized_keys-${Math.random().toString(36).slice(2)}`);
  const other = 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIOther user@laptop';
  fs.writeFileSync(keyFilePath, [other, ...phones.map((p) => keyLine(p.publicKey, [1244, 1245], false))].join('\n') + '\n');
  const tokenFile = path.join(TMP, `token-${Math.random().toString(36).slice(2)}`);
  fs.writeFileSync(tokenFile, 'abcdefghijkl');
  let restarts = 0;
  const access = new PhoneAccess({
    store,
    log: () => undefined,
    ports: () => ({ bridge: 1244, hub: 1245 }),
    restartBridge: async () => void restarts++,
    confirm: async () => true,
    keyFilePath,
    tokenFile,
    sshPort: 1,
  });
  return { access, keyFilePath, tokenFile, other, restarts: () => restarts };
}

async function main() {
  const A = 'aaaaaaaa-1111-4111-8111-111111111111';
  const B = 'bbbbbbbb-2222-4222-8222-222222222222';

  await test('Remove on a phone row: its key line goes, the other lines stay, a new token, the bridge restarts, the row goes', async () => {
    const t = setup([phone(A, 'Samsung SM-S918B', 1, 'ai.antigem'), phone(B, 'Samsung SM-S918B', 2, 'ai.antidev')]);
    const msg = await t.access.action('phone', 'phone.phones', A, 'remove');
    assert.match(String(msg), /removed/);
    assert.deepEqual(
      t.access.phones().map((p) => p.id),
      [B],
    );
    const lines = fs.readFileSync(t.keyFilePath, 'utf8').trim().split('\n');
    assert.equal(lines.length, 2);
    assert.equal(lines[0], t.other);
    assert.ok(lines[1].endsWith(`antigem-phone:${B}`));
    assert.notEqual(fs.readFileSync(t.tokenFile, 'utf8'), 'abcdefghijkl');
    assert.equal(t.restarts(), 1);
    const page = await t.access.page('phone');
    const list = page.sections.flatMap((s) => s.items).find((i) => i.id === 'phone.phones') as { rows: { id: string }[] };
    assert.deepEqual(
      list.rows.map((r) => r.id),
      [B],
    );
  });

  await test('Remove all phones: only the AntiGem lines go', async () => {
    const t = setup([phone(A, 'Pixel 9', 1), phone(B, 'Pixel 9', 2)]);
    await t.access.action('phone', 'phone.removeAll');
    assert.equal(t.access.phones().length, 0);
    assert.equal(fs.readFileSync(t.keyFilePath, 'utf8').trim(), t.other);
  });

  await test('two AntiGem apps on one phone (release + debug) are two rows, each named by its app', async () => {
    const t = setup([phone(A, 'Samsung SM-S918B', 1, 'ai.antigem'), phone(B, 'Samsung SM-S918B', 2, 'ai.antidev')]);
    const page = await t.access.page('phone');
    const list = page.sections.flatMap((s) => s.items).find((i) => i.id === 'phone.phones') as { rows: { id: string; title: string; subtitle?: string | null }[] };
    assert.equal(list.rows.length, 2);
    const shown = list.rows.map((r) => `${r.title} ${r.subtitle ?? ''}`);
    assert.notEqual(shown[0], shown[1], `rows look the same: ${shown.join(' / ')}`);
    assert.match(shown[1], /debug|antidev/i);
  });

  await test('"One phone" mode: switching from several keeps the newest and removes the rest', async () => {
    const t = setup([phone(A, 'Pixel 9', 1), phone(B, 'Pixel 9', 2)]);
    await t.access.change('phone', 'phone.mode', 'one');
    assert.deepEqual(
      t.access.phones().map((p) => p.id),
      [B],
    );
    assert.ok(!fs.readFileSync(t.keyFilePath, 'utf8').includes(A));
  });

  fs.rmSync(TMP, { recursive: true, force: true });
  console.log(results.join('\n'));
  const failed = results.filter((r) => r.startsWith('FAIL')).length;
  console.log(`\n${passed} passed, ${failed} failed`);
  process.exit(failed ? 1 : 0);
}

void main();
