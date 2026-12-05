// Live check of two Claude Code fixes (app-parity Phase 0) against the running bridge (reused, never started/stopped):
//   npx esbuild dev/test-claude-live-state.ts --bundle --platform=node --format=cjs --outfile=dist/test-claude-live-state.js && node dist/test-claude-live-state.js
// ONE new chat in the scratch workspace on haiku, deleted at the end:
//   1. a turn that waits in a foreground 70 s python sleep (Claude Code blocks a bare `sleep N`): the context usage can be read from the live process mid-turn, and
//      the backend's 60 s timer refreshes it while the turn runs (it used to be read only at turn end);
//   2. a background subagent stopped with TaskStop: its drawer row and Agent card leave "running" (it used to stay
//      running while the chat's process lived).
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = '/tmp/claude-1000/-home-cat-agy-cli-hub-antiGem/b3105e30-1c88-43b9-a135-671615f51faa/scratchpad/agy-test-ws';
const stateDir = path.join(os.homedir(), '.antigem-vscode-dev');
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
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    // ANTIGEM_BRIDGE_PORT: a test bridge (the dev server's 1254) instead of the user's running one
    port: Number(process.env.ANTIGEM_BRIDGE_PORT) || 1244,
    hubPort: Number(process.env.ANTIGEM_HUB_PORT) || 1245,
    workspaceDir: WS,
    logFile: path.join(stateDir, 'bridge.log'),
    log,
  });
  await bridge.ensureRunning();
  const backend = new ClaudeBackend(bridge, kv, log, { openUrl: (u) => log(`[openUrl] ${u}`) });
  backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
  backend.start();
  await until('status', () => backend.status().state !== 'starting', 90_000);
  await until('sessions', () => backend.sessionsLoaded, 30_000);

  const id = randomUUID();
  log(`new chat ${id}`);
  let last: ChatState | null = null;
  // every tool approval of this scratch chat is allowed once (the test answers like a user pressing Allow)
  const answered = new Set<string>();
  const unsub = backend.subscribe(id, (s) => {
    last = s;
    for (const a of s.approvals ?? []) {
      if (answered.has(a.key)) continue;
      answered.add(a.key);
      log(`   (allowing ${a.title}${a.target ? `: ${a.target.slice(0, 50)}` : ''})`);
      void backend.approval(id, a.key, a.primary.id, false);
    }
  });
  const state = () => last as ChatState | null;
  const session = () => (backend as any).sessions.get(id) as { contextUsage: unknown; refreshContextUsage(): Promise<unknown>; transcript: { isTurnActive: boolean } } | undefined;
  const turnDone = () => {
    const s = state();
    const a = s ? [...s.messages].reverse().find((m) => m.role === 'ASSISTANT') : null;
    return !!s && !s.isStreaming && !!a && !a.isStreaming && !!a.tokenUsage;
  };
  try {
    // ---------------------------------------------------------------- 1. context mid-turn
    await backend.send({ conversationId: id, isNew: true, text: 'Run this Bash command in the foreground (not in the background, no timeout change): python3 -c "import time; time.sleep(70)" . Then reply exactly: SLEPT', attachments: [], modelId: 'haiku', workspaceUri: `file://${WS}` });
    await until('the sleep to start', () => !!state()?.messages.some((m) => m.toolCalls.some((t) => t.toolType === 'BASH' && t.status === 'RUNNING')), 90_000);
    const before = session()?.contextUsage ?? null;
    log(`context when the sleep started: ${JSON.stringify(before)?.slice(0, 120)}`);
    await sleep(5_000);
    {
      const x = session() as any;
      log(`mid-turn session: processLive=${x?.processLive} wantSocket=${x?.wantSocket} turnActive=${x?.transcript.isTurnActive} listeners=${x?.listeners?.size}`);
      const tr = x?.transcript;
      const at = tr?.activeTurn;
      for (const m of state()?.messages ?? []) for (const tc of m.toolCalls) log(`   card ${tc.name} [${tc.status}] actions=${JSON.stringify(tc.actions?.map((a) => a.id))} cmd=${tc.command.slice(0, 50)} out=${tc.output.slice(0, 160).replace(/\n/g, " ")}`);
      log(`   activeTurn=${at ? `{kind:${at.kind} streaming:${at.isStreaming} parts:${at.parts?.length}}` : 'null'} turns=${tr?.turns?.map((u: any) => `${u.kind}${u.isStreaming ? '*' : ''}`).join(',')} chatState.isStreaming=${state()?.isStreaming}`);
    }
    const t = Date.now();
    const mid = (await Promise.race([session()?.refreshContextUsage(), sleep(20_000).then(() => 'timeout')])) as any;
    check(!!mid && mid !== 'timeout' && session()?.transcript.isTurnActive === true, `context read from the live process mid-turn in ${Date.now() - t} ms (${mid?.totalTokens ?? '?'} tokens)`);
    // the backend's own minute timer does the same while the turn runs
    const marker = session()?.contextUsage;
    const refreshed = await until('timer refresh', () => session()?.contextUsage !== marker, 65_000);
    check(refreshed && session()?.transcript.isTurnActive === true, 'the backend refreshed the context by itself while the turn ran');
    await until('turn 1 end', turnDone, 120_000);
    check(/SLEPT/.test([...(state()?.messages ?? [])].reverse().find((m) => m.role === 'ASSISTANT')?.content ?? ''), 'turn 1 ended with SLEPT');

    // ONLY_CONTEXT=1: part 1 only
    if (process.env.ONLY_CONTEXT === '1') return;
    // ---------------------------------------------------------------- 2. background subagent stopped with TaskStop
    const n0 = state()?.messages.length ?? 0;
    await backend.send({
      conversationId: id,
      isNew: false,
      text:
        'Start one subagent with the Agent tool, with run_in_background set to true, subagent_type "general-purpose", description "sleeper", ' +
        'prompt "Run the Bash command sleep 300, then reply DONE.". As soon as it has started, stop it with the TaskStop tool (use the task id ' +
        'the Agent tool gave you). Do nothing else. Then reply exactly: STOPPED',
      attachments: [],
      modelId: 'haiku',
      workspaceUri: `file://${WS}`,
    });
    await until('turn 2', () => (state()?.messages.length ?? 0) > n0 + 1 && turnDone(), 180_000);
    const reply = [...(state()?.messages ?? [])].reverse().find((m) => m.role === 'ASSISTANT');
    for (const tc of reply?.toolCalls ?? []) log(`   ⚙ ${tc.name} [${tc.status}] ${tc.command.slice(0, 60)}`);
    const agentCard = reply?.toolCalls.find((tc) => /^(Agent|Task)$/.test(tc.name));
    const stopped = reply?.toolCalls.some((tc) => /TaskStop|KillShell/.test(tc.name));
    log(`agent card: ${agentCard?.status ?? 'none'} · TaskStop used: ${stopped}`);
    if (!agentCard || !stopped) log('NOTE: the model did not run the scenario as asked; the running-state check below is still made');
    // the subagent list (bridge) + our rules: no row of this chat may stay running
    const rows = () => backend.conversations().filter((c) => c.parentConversationId === id || c.id.startsWith(`${id}:agent-`));
    await until('subagent rows', () => rows().length > 0, 20_000);
    const settled = await until('rows not running', () => rows().length > 0 && rows().every((c) => !c.isRunning), 20_000);
    log(`subagent rows: ${rows().map((c) => `${c.title}=${c.isRunning ? 'running' : 'idle'}`).join(', ') || 'none'}`);
    check(settled, 'the stopped background subagent is not shown as running (drawer row)');
    if (agentCard) check(agentCard.status !== 'RUNNING', `its Agent card ended (${agentCard.status})`);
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
