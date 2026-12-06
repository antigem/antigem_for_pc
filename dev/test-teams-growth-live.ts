// Live check of growth (Phase 8.4) against a TEST bridge (ports 1254/1255, never the user's 1244/1245) and a test MCP
// host on 1256, like the app's phone test: a talk-only Claude member on haiku answers in a DM; the user corrects it
// ("no, wrong style: …"); the correction reaches the member in that same turn with the nudge, and it saves ONE lesson
// with team_note (SELF.md + the journal), and follows it. Temp Teams folder; the chat is deleted, the test bridge
// stopped and ~/.antigem_bridge/launched-binary.json restored at the end.
//   npx esbuild dev/test-teams-growth-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-growth-live.js && node dist/test-teams-growth-live.js
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import { McpHost } from '../src/core/mcp/server';
import { TeamDms } from '../src/core/teams/dms';
import { createGrowth } from '../src/core/teams/growth/growth';
import { teamMcp } from '../src/core/teams/mcp';
import { TeamCore } from '../src/core/teams/TeamCore';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-growth-live-'));
const WS = path.join(TMP, 'ws');
fs.mkdirSync(WS);
const LAUNCHED = path.join(os.homedir(), '.antigem_bridge', 'launched-binary.json');
const launchedBefore = fs.existsSync(LAUNCHED) ? fs.readFileSync(LAUNCHED) : null;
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
    await sleep(300);
  }
  log(`timeout waiting for ${what}`);
  return false;
}

async function main() {
  const port = Number(process.env.ANTIGEM_BRIDGE_PORT) || 1254;
  if (port === 1244) throw new Error('never on the user’s bridge port');
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort: Number(process.env.ANTIGEM_HUB_PORT) || 1255,
    workspaceDir: WS,
    logFile: path.join(TMP, 'bridge.log'),
    log: (l) => (/error|fail/i.test(l) ? log(`[bridge] ${l}`) : undefined),
  });
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-growth-live-test', log: () => {} });
  const core = new TeamCore({ log }, path.join(TMP, 'teams'));
  let backend: ClaudeBackend | null = null;
  const chatId = randomUUID();
  try {
    await bridge.ensureRunning();
    backend = new ClaudeBackend(bridge, kv, log, { openUrl: (u) => log(`[openUrl] ${u}`) });
    backend.start();
    await until('Claude status', () => backend!.status().state !== 'starting', 90_000);
    await until('Claude sessions', () => backend!.sessionsLoaded, 30_000);
    core.start();
    core.setLeader(true);
    core.growth = createGrowth(core);
    const dms = new TeamDms(core, { backend: (a) => (a === 'CLAUDE' ? backend! : undefined), mcpUrl: (p) => mcp.url(p), mcpHeaders: () => mcp.headers(), log });
    mcp.register(teamMcp(core));
    check(await mcp.start(), 'test MCP host on its port');
    const look = { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' };
    const lin = core.createMember({ name: 'Lin', agent: 'CLAUDE', role: 'Helper', about: '', model: 'haiku', effort: '', soul: 'You are brief: one short line per answer.', access: 'talk', folder: WS, look, workModel: '', workEffort: '' });
    let last: ChatState | null = null;
    const unsub = backend.subscribe(chatId, (s) => (last = s));
    const lastReply = () => {
      const s = last as ChatState | null;
      return s ? ([...s.messages].reverse().find((m) => m.role === 'ASSISTANT')?.content ?? '') : '';
    };
    const turnDone = (users: number) => () => {
      const s = last as ChatState | null;
      const a = s ? [...s.messages].reverse().find((m) => m.role === 'ASSISTANT') : null;
      return !!s && s.messages.filter((m) => m.role === 'USER').length >= users && !s.isStreaming && !!a && !a.isStreaming && !!a.tokenUsage;
    };
    const say = async (text: string, isNew: boolean, users: number) => {
      const out = await dms.prepareSend({ conversationId: chatId, isNew, text, attachments: [], modelId: null, workspaceUri: `file://${WS}` }, 'CLAUDE', text, isNew ? lin.id : null);
      await backend!.send(out!.req);
      await until(`answer ${users}`, turnDone(users), 180_000);
      await until('the turn to settle', () => !core.working.has(lin.id), 30_000);
      return out!.req.text;
    };
    await say('Name a function that deletes a user. Answer with the name only.', true, 1);
    log(`first answer: ${lastReply().replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, 80)}`);
    const sent = await say('no, wrong style: function names are always snake_case in this company. Name a function that lists users. Answer with the name only.', false, 2);
    check(sent.includes('Feedback since your last turn') && sent.includes('snake_case'), 'the correction reached Lin in the same turn, with the nudge');
    const answer = lastReply().replace(/<!--[\s\S]*?-->/g, '').trim();
    log(`second answer: ${answer.slice(0, 120)}`);
    check(/list_users|list_all_users|get_users/.test(answer), 'Lin follows it (snake_case)');
    const self = core.readFile(lin.id, 'SELF.md');
    log(`SELF.md: ${self.trim().split('\n').pop()}`);
    check(/snake/i.test(self), 'Lin saved the lesson in SELF.md');
    check(core.db.growthOf(lin.id).some((g) => g.file === 'SELF.md' && g.op === 'add'), 'the lesson is journaled (Growth tab, Undo)');
    check(core.growth!.grew(lin.id), 'the "new lesson" mark is on');
    check(core.growth!.pendingFeedback(lin.id) === 0, 'the feedback was handed over once');
    unsub();
    dms.dispose();
  } finally {
    if (backend) await backend.conversationAction(chatId, 'delete').catch(() => undefined);
    backend?.dispose();
    core.dispose();
    mcp.stop();
    await bridge.shutdown().catch(() => undefined);
    if (launchedBefore) fs.writeFileSync(LAUNCHED, launchedBefore);
    fs.rmSync(TMP, { recursive: true, force: true });
  }
}

main()
  .then(() => {
    log(failures ? `${failures} check(s) failed` : 'all live checks passed');
    process.exit(failures ? 1 : 0);
  })
  .catch((e) => {
    if (launchedBefore) fs.writeFileSync(LAUNCHED, launchedBefore);
    log(`error: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
    process.exit(1);
  });
