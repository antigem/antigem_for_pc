// Live check of background work in a Claude chat (on haiku, test ports only):
//   node esbuild.mjs --dev >/dev/null; npx esbuild dev/test-claude-bg-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-claude-bg-live.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 node dist/test-claude-bg-live.js
// ONE new chat in a scratch workspace, deleted at the end:
//   1. a background Bash timer: when it ends, the live chat shows the task notification as a system card (before
//      Claude's answer to it), as the history does;
//   2. two background subagents that each wait 60 s in one command: their drawer rows and Agent cards stay "running"
//      the whole time (they flipped to done after a few seconds while still working), and end once they report.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import { ClaudeTranscript } from '../src/core/claude/ClaudeTranscript';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = path.join(os.tmpdir(), 'antigem-bg-test-ws');
fs.mkdirSync(WS, { recursive: true });
const stateDir = path.join(os.homedir(), '.antigem-vscode-dev');
const t0 = Date.now();
const log = (l: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${l}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mem = new Map<string, unknown>();
const kv: KeyValueStore = { get: <T>(k: string) => mem.get(k) as T | undefined, set: (k, v) => void mem.set(k, v) };

const port = Number(process.env.ANTIGEM_BRIDGE_PORT);
if (!port || port === 1244) {
  console.error('Run on the test ports: ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 (1244 is the user’s own bridge)');
  process.exit(2);
}

// every live line the chat's process sends (type/subtype), to see what the stream carries
const frames: string[] = [];
const origApplyLive = ClaudeTranscript.prototype.applyLive;
ClaudeTranscript.prototype.applyLive = function (data: any) {
  const t = String(data?.type ?? '');
  if (t && t !== 'stream_event' && data?.subtype !== 'thinking_tokens') {
    const c = data?.message?.content;
    const text = typeof c === 'string' ? c : Array.isArray(c) ? c.map((b: any) => b?.text ?? b?.type).join('|') : '';
    if (process.env.RAW && /^task_/.test(String(data?.subtype ?? ''))) frames.push(`RAW ${JSON.stringify(data).slice(0, 900)}`);
    frames.push(`${t}${data?.subtype ? `/${data.subtype}` : ''}${data?.origin ? ` origin=${JSON.stringify(data.origin)}` : ''}${data?.isSynthetic ? ' synthetic' : ''} ${text.slice(0, 70).replace(/\n/g, '⏎')}`);
  }
  return origApplyLive.call(this, data);
};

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
  const launched = path.join(os.homedir(), '.antigem_bridge', 'launched-binary.json');
  const launchedBefore = fs.existsSync(launched) ? fs.readFileSync(launched) : null;
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort: Number(process.env.ANTIGEM_HUB_PORT) || 1255,
    workspaceDir: WS,
    logFile: path.join(stateDir, 'bridge-test.log'),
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
  const allTools = () => (state()?.messages ?? []).flatMap((m) => m.toolCalls);
  const systemCards = () => allTools().filter((t) => t.name === 'system_notice');
  const lastReply = () => [...(state()?.messages ?? [])].reverse().find((m) => m.role === 'ASSISTANT');
  const idle = () => !!state() && !state()!.isStreaming && !lastReply()?.isStreaming;
  const send = (text: string) => backend.send({ conversationId: id, isNew: !state()?.messages.length, text, attachments: [], modelId: 'haiku', workspaceUri: `file://${WS}` });
  try {
    // ---------------------------------------------------------------- 1. background Bash timer → system card
    if (process.env.ONLY !== 'agents') {
      await send('Run the Bash command `sleep 8 && echo TIMER-DONE` with run_in_background set to true. Reply exactly STARTED and stop. When you are told it finished, reply exactly: FINISHED');
      await until('STARTED', () => /STARTED/.test(lastReply()?.content ?? '') && idle(), 120_000);
      const cardsBefore = systemCards().length;
      const startedAt = state()?.messages.length ?? 0;
      log(`timer started; system cards so far: ${cardsBefore}`);
      await until('the Bash card to end', () => allTools().some((t) => t.toolType === 'BASH' && t.status !== 'RUNNING'), 60_000);
      await until('FINISHED', () => /FINISHED/.test(lastReply()?.content.split('STARTED').pop() ?? '') && idle(), 90_000);
      await sleep(1500);
      log(`messages: ${startedAt} → ${state()?.messages.length}`);
      const cards = systemCards();
      for (const c of cards) log(`   system card: ${c.command || ''} | ${c.output?.slice(0, 80) ?? ''}`);
      check(cards.length > cardsBefore, 'live: the task notification shows as a system card');
      const bash = allTools().find((t) => t.toolType === 'BASH');
      check(bash?.status === 'SUCCESS', `live: the background Bash card ended (${bash?.status})`);
      log('live frames after STARTED:');
      for (const f of frames.slice(-12)) log(`   ${f}`);
    }

    // ---------------------------------------------------------------- 2. background subagents keep "running"
    if (process.env.ONLY !== 'timer') {
      frames.length = 0;
      const n0 = state()?.messages.length ?? 0;
      await send(
        'In ONE message, start two subagents with the Agent tool, both with run_in_background set to true and subagent_type "general-purpose": ' +
          'description "waiter one" and description "waiter two", each with the prompt: ' +
          '"Run this one Bash command in the foreground and wait for it: python3 -c \\"import time; time.sleep(60)\\" . Then reply DONE." ' +
          'Then reply exactly LAUNCHED and stop. When both have reported back, reply exactly: BOTH-DONE',
      );
      const rows = () => backend.conversations().filter((c) => c.id.startsWith(`${id}:agent-`));
      const agentCards = () => allTools().filter((t) => /^(Agent|Task)$/.test(t.name));
      await until('LAUNCHED', () => (state()?.messages.length ?? 0) > n0 && /LAUNCHED/.test(lastReply()?.content ?? '') && idle(), 120_000);
      await until('two subagent rows', () => rows().length >= 2, 20_000);
      const launchedAt = Date.now();
      let flipped = '';
      // watch until both cards end (their reports arrive ~60 s after launch)
      while (Date.now() - launchedAt < 150_000) {
        const r = rows();
        const cards = agentCards();
        const doneCards = cards.filter((c) => c.status !== 'RUNNING').length;
        const line = `rows ${r.map((c) => (c.isRunning ? 'R' : '-')).join('')} · cards ${cards.map((c) => c.status[0]).join('')} · reports ${systemCards().length}`;
        if (Math.round((Date.now() - launchedAt) / 1000) % 10 === 0) log(`   ${line}`);
        const elapsed = Date.now() - launchedAt;
        // a subagent waits 60 s in its command: before 45 s nothing may look finished
        if (!flipped && elapsed < 45_000 && (r.some((c) => !c.isRunning) || doneCards > 0)) {
          flipped = `${(elapsed / 1000).toFixed(0)} s after launch: ${line}`;
          log(`   FLIPPED ${flipped}`);
        }
        if (flipped && elapsed < 3000) for (const c of cards) log(`      ${c.name} [${c.status}] ${c.command.slice(0, 50)} → ${c.output.slice(0, 120).replace(/\n/g, '⏎')}`);
        if (cards.length >= 2 && doneCards >= 2 && r.every((c) => !c.isRunning)) break;
        await sleep(1000);
      }
      check(!flipped, `the working subagents stayed "running" until they reported${flipped ? ` (flipped ${flipped})` : ''}`);
      const cards = agentCards();
      check(cards.length >= 2 && cards.every((c) => c.status === 'SUCCESS'), `both Agent cards ended as done (${cards.map((c) => c.status).join(', ')})`);
      check(rows().every((c) => !c.isRunning), 'no drawer row stays running after the reports');
      await until('BOTH-DONE', () => (state()?.messages ?? []).some((m) => m.role === 'ASSISTANT' && /BOTH-DONE/.test(m.content)) && idle(), 60_000);
      // a report that came in during Claude's reply is replayed just after it: let it land before the next prompt
      await sleep(3000);
      log('live frames (last 16):');
      for (const f of frames.slice(-16)) log(`   ${f}`);
    }
    // ---------------------------------------------------------------- 3. a background subagent stopped with TaskStop
    if (process.env.ONLY !== 'timer' && process.env.ONLY !== 'agents') {
      const n0 = state()?.messages.length ?? 0;
      const before = new Set(backend.conversations().filter((c) => c.id.startsWith(`${id}:agent-`)).map((c) => c.id));
      await send(
        'Start one subagent with the Agent tool, with run_in_background set to true, subagent_type "general-purpose", description "sleeper", ' +
          'prompt "Run the Bash command: python3 -c \\"import time; time.sleep(300)\\" , then reply DONE.". As soon as it has started, stop it with the TaskStop tool (use the task id ' +
          'the Agent tool gave you). Do nothing else. Then reply exactly: STOPPED',
      );
      await until('STOPPED', () => (state()?.messages.length ?? 0) > n0 && /STOPPED/.test(lastReply()?.content ?? '') && idle(), 180_000);
      const sleeperRows = () => backend.conversations().filter((c) => c.id.startsWith(`${id}:agent-`) && !before.has(c.id));
      await until('the sleeper row', () => sleeperRows().length > 0, 20_000);
      const settled = await until('the sleeper row not running', () => sleeperRows().length > 0 && sleeperRows().every((c) => !c.isRunning), 30_000);
      check(settled, 'the stopped background subagent is not shown as running (drawer row)');
      const card = lastReply()?.toolCalls.find((t) => /^(Agent|Task)$/.test(t.name));
      const stopped = lastReply()?.toolCalls.some((t) => /TaskStop|KillShell/.test(t.name));
      if (!card || !stopped) log('NOTE: the model did not run the scenario as asked');
      if (card) check(card.status !== 'RUNNING', `its Agent card ended (${card.status})`);
      // the live event names it "sleeper · stopped", the saved row "Agent "sleeper" was stopped by Claude · killed"
      check(systemCards().some((t) => /sleeper/i.test(t.command) && /stopped|killed/i.test(t.command)), 'live: the stop shows as a system card');
    }

    // the same chat read back from its transcript (as reopening it does): the same system cards, in the same places
    await sleep(2000);
    // straight from the transcript file (the bridge's /history gives the same rows)
    const projDir = path.join(os.homedir(), '.claude', 'projects');
    const file = fs.readdirSync(projDir).map((d) => path.join(projDir, d, `${id}.jsonl`)).find((f) => fs.existsSync(f));
    const entries = file ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : [];
    log(`transcript ${file ?? 'not found'}: ${entries.length} rows`);
    if (file) fs.copyFileSync(file, path.join(os.tmpdir(), 'antigem-bg-test-last.jsonl'));
    const fresh = new ClaudeTranscript();
    fresh.reset(id);
    for (const e of entries) fresh.applyHistory(e);
    fresh.finishHistory();
    // (a stopped subagent's card is worded differently live, see part 3)
    const shape = (msgs: ChatState['messages']) => msgs.filter((m) => m.role === 'ASSISTANT').map((m) => m.toolCalls.filter((t) => t.name === 'system_notice' && !/sleeper/i.test(t.command)).map((t) => t.command).join(' + ') || '·').join(' | ');
    const liveShape = shape(state()?.messages ?? []);
    const histShape = shape(fresh.toChatMessages());
    if (process.env.DUMP) {
      const dump = (msgs: ChatState['messages']) => msgs.map((m) => `${m.role[0]}:${m.content.slice(0, 30).replace(/\n/g, ' ')}${m.toolCalls.length ? ` [${m.toolCalls.map((t) => (t.name === 'system_notice' ? `card:${t.command.slice(0, 18)}` : t.name)).join(', ')}]` : ''}`).join('\n        ');
      log(`live dump:\n        ${dump(state()?.messages ?? [])}`);
      log(`history dump:\n        ${dump(fresh.toChatMessages())}`);
    }
    log(`live:    ${liveShape}`);
    log(`history: ${histShape}`);
    check(liveShape === histShape, 'live system cards match the reopened chat');
  } finally {
    unsub();
    try {
      await backend.conversationAction(id, 'delete');
      log('test chat deleted');
    } catch (e) {
      log(`delete failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    backend.dispose();
    await bridge.shutdown().catch(() => undefined);
    if (launchedBefore) fs.writeFileSync(launched, launchedBefore);
  }
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
