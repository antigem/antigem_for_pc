// Live, read-only check of Codex custom providers (app-parity Phase 6): the bridge's provider list (with config.toml's
// own providers detected), the model list with provider models, the Settings → Codex → Custom providers page.
// Nothing is saved, no model is called.
// Runs on the TEST ports only (never the user's bridge on 1244):
//   npx esbuild dev/test-codex-providers.ts --bundle --platform=node --target=node20 --format=cjs --outfile=dist/test-codex-providers.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 node dist/test-codex-providers.js
// (save and restore ~/.antigem_bridge/launched-binary.json around it)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { CodexBackend } from '../src/core/codex/CodexBackend';
import type { KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = path.join(os.tmpdir(), 'antigem-test-ws');
const port = Number(process.env.ANTIGEM_BRIDGE_PORT);
const hubPort = Number(process.env.ANTIGEM_HUB_PORT);
const t0 = Date.now();
const log = (l: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${l}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mem = new Map<string, unknown>();
const kv: KeyValueStore = { get: <T>(k: string) => mem.get(k) as T | undefined, set: (k, v) => void mem.set(k, v) };

let failures = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failures++;
  log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
async function until(fn: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(200);
  }
  return false;
}

async function main() {
  if (!port || !hubPort || port === 1244) throw new Error('set ANTIGEM_BRIDGE_PORT / ANTIGEM_HUB_PORT to test ports (e.g. 1254 / 1255)');
  fs.mkdirSync(WS, { recursive: true });
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort,
    workspaceDir: WS,
    logFile: path.join(os.homedir(), '.antigem-vscode-dev', 'bridge.log'),
    agyDataDir: () => 'antigravity-ide',
    log,
  });
  await bridge.ensureRunning();
  const backend = new CodexBackend(bridge, kv, (l) => log(l), { openUrl: () => undefined });
  backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
  backend.start();
  check(await until(() => backend.status().state === 'online', 90_000), `codex up (${backend.status().state})`);

  const list = await backend.client.providers(true);
  log(`bridge providers: ${list.providers.map((p) => `${p.id} (${p.models.length} models)`).join(', ') || 'none'}; config.toml: ${list.configProviders?.map((p) => p.id).join(', ') || 'none'}; default ${list.configDefault ?? '-'}`);
  check(Array.isArray(list.providers), 'GET /api/codex/providers answers');

  await until(() => backend.models().models.length > 0, 30_000);
  const ms = backend.models();
  log(`models (${ms.models.length}): ${ms.models.map((m) => `${m.id}${m.group ? ` [${m.group}]` : ''}`).join(', ')}`);
  check(ms.models.length > 0, 'model list');
  const custom = ms.models.filter((m) => m.id.startsWith('@'));
  check(custom.length === list.providers.reduce((n, p) => n + p.models.length, 0), `provider models listed (${custom.length})`);

  const page = await backend.settings!.page('codex.providers');
  log(`page "${page?.title}": ${(page?.sections ?? []).map((s) => `${s.title || s.id}[${s.items.map((i) => `${i.kind}:${i.id}`).join(' ')}]`).join(' · ')}`);
  check(!!page && (page.sections?.length ?? 0) > 0, 'Custom providers page builds');
  const main = await backend.settings!.page('codex');
  const row = main?.sections.flatMap((s) => s.items).find((i) => i.id === 'codex.providers');
  log(`Codex main page row: ${row ? `${row.label} · ${(row as any).badge ?? (row as any).description ?? ''}` : 'missing'}`);
  check(!!row, 'Codex page links to Custom providers');

  backend.dispose();
  await bridge.shutdown();
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
