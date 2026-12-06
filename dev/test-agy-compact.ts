// Live check of Antigravity compactions (app-parity 02-chat.md §5 item 14) on the TEST ports only (never the user's
// bridge on 1244, whose restart would cut their own chats):
//   npx esbuild dev/test-agy-compact.ts --bundle --platform=node --target=node20 --format=cjs --outfile=dist/test-agy-compact.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 node dist/test-agy-compact.js          read-only
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 LIVE=1 node dist/test-agy-compact.js   + a real /compact (model use)
// Read-only: the hub's "/" list (GetSlashCommands, with `compact`), and the newest chats that hold checkpoints show
// them as summary rows with their summary and caption. Nothing is sent, nothing is written.
// LIVE=1: ONE new chat in a scratch workspace: a one-word reply, then `/compact` (sent as its scope item): the label
// shows, a summary row comes, the label goes. The chat is deleted at the end. Uses the user's Antigravity quota.
// (save and restore ~/.antigem_bridge/launched-binary.json around it; stop the test bridge by PID afterwards)
import { randomUUID } from 'node:crypto';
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
  const backend = new AgyBackend(bridge, kv, (l) => (process.env.LIVE === '1' || l.includes('slash') || l.includes('checkpoint') ? log(l) : undefined), { openUrl: () => undefined, openFile: () => undefined });
  backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
  backend.start();
  check(await until(() => backend.status().state === 'online', 90_000), `hub online (${backend.status().state})`);
  await until(() => backend.conversations().length > 0, 60_000);

  // the hub's "/" list
  backend.slashFolder(WS, true);
  await until(() => backend.commands().some((c) => c.command === '/compact'), 20_000);
  const cmds = backend.commands();
  log(`"/" list: ${cmds.length} (${cmds.filter((c) => c.kind === 'command').map((c) => c.command).join(' ')}) + ${cmds.filter((c) => c.kind === 'skill').length} skills`);
  check(cmds.some((c) => c.command === '/compact' && c.kind === 'command'), "the hub's list has /compact as a command");
  check(backend.hiddenPlacement('/compact') === 'hold' && backend.hiddenPlacement('/plan fix it') === 'after' && backend.hiddenPlacement('/nope x') === 'after', 'placement: /compact holds the context, a command with text gets it after');

  // checkpoints in the newest chats
  const convs = backend.conversations().sort((a, b) => b.updatedAt - a.updatedAt).slice(0, Number(process.env.CHATS) || 12);
  let rows = 0;
  for (const c of convs) {
    let last: ChatState | null = null;
    const unsub = backend.subscribe(c.id, (s) => {
      last = s;
    });
    const st = () => last as ChatState | null;
    await until(() => !!st() && !st()!.isLoading && st()!.messages.length > 0, 45_000);
    const summaries = () => (st()?.messages ?? []).filter((m) => m.id.startsWith('checkpoint_'));
    if (summaries().length) {
      // their data is read after the stream (it leaves it out)
      await until(() => summaries().every((m) => !!m.content), 15_000);
      for (const m of summaries()) log(`   "${c.title.slice(0, 30)}": row ${m.id.split('_').pop()} caption=${JSON.stringify(m.rawContent)} summary=${JSON.stringify(m.content.slice(0, 70))}`);
      check(summaries().every((m) => !!m.content && !!m.rawContent), `"${c.title.slice(0, 30)}": its checkpoint rows got their summary and caption`);
      rows += summaries().length;
    }
    unsub();
  }
  log(`checkpoint rows in the newest ${convs.length} chats: ${rows}`);

  if (process.env.LIVE === '1') {
    const id = randomUUID();
    await until(() => backend.models().models.length > 0, 60_000);
    const models = backend.models().models;
    const flash = models.filter((m) => /flash/i.test(`${m.key} ${m.displayName}`)).sort((a, b) => (a.tier === 'Low' ? -1 : b.tier === 'Low' ? 1 : 0))[0] ?? models[0];
    log(`LIVE: new chat ${id} with ${flash?.displayName ?? '?'} (signed in: ${backend.settings.signedIn()})`);
    let last: ChatState | null = null;
    const unsub = backend.subscribe(id, (s) => {
      last = s;
    });
    const st = () => last as ChatState | null;
    const done = () => !!st() && !st()!.isStreaming && !!st()!.messages.length;
    const dump = (what: string) => {
      const x = st();
      log(`   ${what}: streaming=${x?.isStreaming} error=${JSON.stringify(x?.error ?? null)} label=${JSON.stringify(x?.workingLabel ?? null)} messages=${JSON.stringify((x?.messages ?? []).map((m) => `${m.role}:${m.content.slice(0, 60)}`))}`);
    };
    try {
      await backend.send({ conversationId: id, isNew: true, text: 'Reply exactly: ONE', attachments: [], modelId: flash?.id ?? null, workspaceUri: `file://${WS}` });
      const one = await until(() => done() && /ONE/.test(st()!.messages[st()!.messages.length - 1].content), 120_000);
      if (!one) dump('turn 1');
      check(one, 'turn 1 replied ONE');
      if (!one) throw new Error('no reply: the /compact part is skipped');
      await backend.send({ conversationId: id, isNew: false, text: '/compact', attachments: [], modelId: null, workspaceUri: null });
      check(await until(() => st()?.workingLabel === 'Compacting the conversation…', 10_000), 'the compacting label shows');
      const rowCame = await until(() => (st()?.messages ?? []).some((m) => m.id.startsWith('checkpoint_') && !!m.content), 180_000);
      if (!rowCame) dump('after /compact');
      check(rowCame, 'a summary row with the summary comes');
      check(await until(() => st()?.workingLabel == null, 60_000), 'the label goes');
      const row = st()!.messages.find((m) => m.id.startsWith('checkpoint_'));
      log(`   row caption=${JSON.stringify(row?.rawContent)} summary=${JSON.stringify(row?.content.slice(0, 100))}`);
      // a model that answered the command as a prompt would have written a reply after it
      const after = st()!.messages.slice(st()!.messages.indexOf(row!) + 1).filter((m) => m.role === 'ASSISTANT' && m.content.trim());
      check(after.length === 0, 'the hub compacted (no reply to "/compact" as a prompt)');
    } catch (e) {
      log(`   ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      unsub();
      try {
        await backend.conversationAction(id, 'delete');
        log('test chat deleted');
      } catch (e) {
        log(`delete failed: ${e instanceof Error ? e.message : String(e)}`);
      }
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
