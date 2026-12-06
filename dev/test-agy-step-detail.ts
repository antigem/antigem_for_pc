// Live, read-only check of Antigravity cards whose step came without its detail (app-parity 02-chat.md §5 item 13).
// The live stream asks the hub for its PROD_UI view, which leaves out an edit's diff, a read file's text and a
// picture's data: those cards say "detailPending", and opening one asks for that one step in full (bridge
// /api/agy/step, else the hub). Opens the newest chats of the user's Antigravity history, "opens" one such card per
// chat (toolDetail) and checks it fills in. Nothing is sent to a model, nothing is written.
// Runs on the TEST ports only (never the user's bridge on 1244, whose restart would cut their own chats):
//   npx esbuild dev/test-agy-step-detail.ts --bundle --platform=node --target=node20 --format=cjs --outfile=dist/test-agy-step-detail.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 node dist/test-agy-step-detail.js
// (save and restore ~/.antigem_bridge/launched-binary.json around it; stop the test bridge by PID afterwards)
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { ToolCall } from '../shared/model';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { AgyBackend } from '../src/core/agy/AgyBackend';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = path.join(os.tmpdir(), 'antigem-test-ws');
const port = Number(process.env.ANTIGEM_BRIDGE_PORT);
const hubPort = Number(process.env.ANTIGEM_HUB_PORT);
const CHATS = Number(process.env.CHATS) || 6;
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
  const backend = new AgyBackend(bridge, kv, () => undefined, { openUrl: () => undefined, openFile: () => undefined });
  backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
  backend.start();
  check(await until(() => backend.status().state === 'online', 90_000), `hub online (${backend.status().state})`);
  await until(() => backend.conversations().length > 0, 60_000);
  const convs = backend.conversations().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, CHATS);
  log(`${backend.conversations().length} chats; opening the newest ${convs.length}`);

  let slimSeen = 0;
  let filled = 0;
  for (const c of convs) {
    let last: ChatState | null = null;
    const unsub = backend.subscribe(c.id, (s) => {
      last = s;
    });
    const state = () => last as ChatState | null;
    const tools = () => (state()?.messages ?? []).flatMap((m) => m.toolCalls);
    await until(() => !!state() && !state()!.isLoading && (state()!.messages.length ?? 0) > 0, 45_000);
    await sleep(1500);
    const pending = tools().filter((t) => t.detailPending);
    const byType = (l: ToolCall[]) => [...new Set(l.map((t) => t.toolType))].join(',');
    log(`"${c.title.slice(0, 40)}": ${tools().length} cards, ${pending.length} without detail (${byType(pending) || '-'})`);
    slimSeen += pending.length;
    const pick = pending.find((t) => t.toolType === 'EDIT_FILE') ?? pending[0];
    if (pick) {
      const before = pick.output;
      await backend.toolDetail(c.id, pick.id);
      const ok = await until(() => tools().find((t) => t.id === pick.id)?.detailPending !== true, 20_000);
      const after = tools().find((t) => t.id === pick.id);
      const grew = (after?.output.length ?? 0) > before.length || (after?.images?.length ?? 0) > (pick.images?.length ?? 0);
      log(`   opened ${pick.toolType} "${pick.command.slice(0, 50)}": ${before.length} → ${after?.output.length ?? 0} chars, ${after?.images?.length ?? 0} picture(s)${after?.output ? ` · ${JSON.stringify(after.output.slice(0, 80))}` : ''}`);
      check(ok, `card ${pick.id} stops waiting once opened`);
      if (ok && grew) filled++;
      // opening it again reads nothing more
      const asked = (backend as any).sessions.get(c.id)?.engine.askFullStep(Number(pick.id));
      check(asked === false, `card ${pick.id} is not read twice`);
    }
    unsub();
  }
  log(`cards without detail seen: ${slimSeen}; filled in when opened: ${filled}`);
  if (slimSeen) check(filled > 0, 'at least one opened card got its diff / text / picture');
  else log('NOTE: none of these chats had a card without its detail (nothing to open)');
  backend.dispose();
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
