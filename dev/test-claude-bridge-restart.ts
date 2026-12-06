// Live check: a Claude chat keeps working after another program restarted the bridge (another window, an extension
// update). The new bridge numbers the chat's lines from 0 again; the chat used to drop them all as already seen and
// stay on "Starting Claude Code…" until VS Code was reopened.
// Runs on the TEST ports only (never the user's bridge on 1244, whose restart would cut their own chats):
//   npx esbuild dev/test-claude-bridge-restart.ts --bundle --platform=node --format=cjs --outfile=dist/test-claude-bridge-restart.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 node dist/test-claude-bridge-restart.js
// (save and restore ~/.antigem_bridge/launched-binary.json around it; stop the test bridge by PID afterwards)
// ONE new chat in a scratch workspace on haiku, two one-word turns, deleted at the end.
import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = path.join(os.tmpdir(), 'antigem-test-ws');
const stateDir = path.join(os.homedir(), '.antigem-vscode-dev');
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
async function until(what: string, fn: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(200);
  }
  log(`timeout waiting for ${what}`);
  return false;
}

async function main() {
  if (!port || !hubPort || port === 1244) throw new Error('set ANTIGEM_BRIDGE_PORT / ANTIGEM_HUB_PORT to test ports (e.g. 1254 / 1255)');
  fs.mkdirSync(WS, { recursive: true });
  const opts = {
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort,
    workspaceDir: WS,
    logFile: path.join(stateDir, 'bridge.log'),
    log,
  };
  const bridge = new BridgeManager(opts);
  await bridge.ensureRunning();
  const backend = new ClaudeBackend(bridge, kv, log, { openUrl: (u) => log(`[openUrl] ${u}`) });
  backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
  backend.start();
  await until('status', () => backend.status().state !== 'starting', 90_000);
  await until('sessions', () => backend.sessionsLoaded, 30_000);

  const id = randomUUID();
  log(`new chat ${id}`);
  let last: ChatState | null = null;
  const unsub = backend.subscribe(id, (s) => {
    last = s;
  });
  const state = () => last as ChatState | null;
  const lastReply = () => [...(state()?.messages ?? [])].reverse().find((m) => m.role === 'ASSISTANT');
  const turnDone = () => {
    const s = state();
    const a = lastReply();
    return !!s && !s.isStreaming && !!a && !a.isStreaming && !!a.tokenUsage;
  };
  const say = (word: string, isNew: boolean) =>
    backend.send({ conversationId: id, isNew, text: `Reply exactly: ${word}`, attachments: [], modelId: 'haiku', workspaceUri: `file://${WS}` });
  try {
    await say('ONE', true);
    await until('turn 1', () => turnDone() && /ONE/.test(lastReply()?.content ?? ''), 120_000);
    check(/ONE/.test(lastReply()?.content ?? ''), 'turn 1 replied ONE');
    const seqBefore = (backend as any).sessions.get(id)?.lastSeq;

    // another window restarts the bridge (its own manager on the same port)
    const pidOf = () => execSync('ss -ltnp').toString().split('\n').find((l) => l.includes(`127.0.0.1:${port} `))?.match(/pid=(\d+)/)?.[1] ?? null;
    const pid0 = pidOf();
    await new BridgeManager(opts).restart();
    const pid1 = pidOf();
    check(!!pid0 && !!pid1 && pid0 !== pid1, 'the bridge was really restarted');
    log(`bridge restarted (pid ${pid0 ?? '?'} → ${pid1 ?? '?'}), chat had seen line ${seqBefore}`);
    // the chat's socket notices the drop and reconnects (1.5 s)
    await sleep(4_000);

    const n0 = state()?.messages.length ?? 0;
    await say('TWO', false);
    const ok = await until('turn 2', () => (state()?.messages.length ?? 0) > n0 + 1 && turnDone() && /TWO/.test(lastReply()?.content ?? ''), 120_000);
    if (!ok) log(`stuck: isStreaming=${state()?.isStreaming} working=${JSON.stringify((state() as any)?.workingLabel ?? null)} last=${(lastReply()?.content ?? '').slice(0, 80)}`);
    check(ok, 'after the bridge restart, turn 2 shows its reply TWO');
  } finally {
    unsub();
    try {
      await backend.conversationAction(id, 'delete');
      log('test chat deleted');
    } catch (e) {
      log(`delete failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  backend.dispose();
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
