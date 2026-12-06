// Live, read-only check of the Antigravity chat strip (app-parity Phase 6, the app's AgyControlsStrip): the hub's
// thinking-level families and context limits in the model list, the preset / thinking / context / browser chips, the
// context card. Opens the newest chats of the user's Antigravity history; nothing is sent to a model, nothing is
// written (the browser card only asks the bridge for a one-time link).
// Runs on the TEST ports only (never the user's bridge on 1244, whose restart would cut their own chats):
//   npx esbuild dev/test-agy-chips.ts --bundle --platform=node --target=node20 --format=cjs --outfile=dist/test-agy-chips.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 node dist/test-agy-chips.js
// (save and restore ~/.antigem_bridge/launched-binary.json around it)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { AgyBackend } from '../src/core/agy/AgyBackend';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = path.join(os.tmpdir(), 'antigem-test-ws');
const port = Number(process.env.ANTIGEM_BRIDGE_PORT);
const hubPort = Number(process.env.ANTIGEM_HUB_PORT);
const CHATS = Number(process.env.CHATS) || 4;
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
const chipLine = (c: { id: string; label: string; kind: string; value: string; options?: unknown[] }) =>
  `${c.id}=${JSON.stringify(c.label)} (${c.kind}${c.options ? `, ${c.options.length} options` : ''})`;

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
  const backend = new AgyBackend(bridge, kv, () => undefined, { openUrl: (u) => log(`[openUrl] ${u.slice(0, 60)}…`), openFile: () => undefined });
  backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
  backend.start();
  check(await until(() => backend.status().state === 'online', 90_000), `hub online (${backend.status().state})`);

  // models: families the hub groups by thinking level, and each model's compaction limit
  check(await until(() => backend.models().models.length > 0, 60_000), 'models listed');
  const models = backend.models().models;
  const fams = new Map<string, string[]>();
  for (const m of models) if (m.groupKey) fams.set(m.groupKey, [...(fams.get(m.groupKey) ?? []), `${m.tier}(${m.levelKey})`]);
  log(`${models.length} models; ${fams.size} level families: ${[...fams].map(([k, v]) => `${k}: ${v.join(' ')}`).join(' | ') || '-'}`);
  for (const m of models) log(`   ${m.displayName} · base "${m.baseName}" · tier ${m.tier ?? '-'} · limit ${m.contextLimit || '-'}${m.isDefault ? ' · default' : ''}`);
  check(models.some((m) => (m.contextLimit ?? 0) > 0), 'some model has a context limit');

  // the new-chat strip: the preset arrives once the hub's settings are read
  await until(() => (backend.controls(null) ?? []).some((c) => c.id === 'preset'), 20_000);
  const fresh = backend.controls(null);
  log(`new chat chips: ${fresh.map(chipLine).join(', ')}`);
  check(fresh.some((c) => c.id === 'preset'), 'preset chip (hub settings read)');
  check(fresh.some((c) => c.id === 'browser'), 'browser chip');

  await until(() => backend.conversations().length > 0, 60_000);
  const convs = backend
    .conversations()
    .filter((c) => c.cloudProjectId == null && !c.parentConversationId)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, CHATS);
  let withContext = 0;
  for (const c of convs) {
    let last: ChatState | null = null;
    const unsub = backend.subscribe(c.id, (s) => {
      last = s;
    });
    const state = () => last as ChatState | null;
    await until(() => !!state() && !state()!.isLoading && (state()!.messages.length ?? 0) > 0, 45_000);
    await until(() => !!state()?.controls?.some((x) => x.id === 'context'), 8_000);
    const chips = state()?.controls ?? [];
    log(`"${c.title.slice(0, 40)}": ${chips.map(chipLine).join(', ')}`);
    if (chips.some((x) => x.id === 'context')) {
      withContext++;
      const card = await backend.chipDetails(c.id, 'context');
      log(`   card: ${card?.headline?.value} · ${card?.headline?.caption} · parts ${card?.breakdown?.parts.map((p) => `${p.label} ${p.text}`).join(', ')} · rows ${card?.rows?.length ?? 0} · actions ${card?.actions?.map((a) => a.id).join(',') || '-'}`);
      check(!!card?.headline && (card?.breakdown?.parts.length ?? 0) > 1, 'context card has a headline and parts');
    }
    unsub();
  }
  check(withContext > 0, `a chat has a context reading (${withContext}/${convs.length})`);

  const browser = await backend.chipDetails(convs[0]?.id ?? null, 'browser').catch((e) => ({ error: String(e) }) as any);
  log(`browser card: ${browser?.note ?? browser?.error} · actions ${browser?.actions?.map((a: any) => a.id).join(',') || '-'}`);
  check(!!browser && !browser.error, 'browser card answers');

  backend.dispose();
  await bridge.shutdown();
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
