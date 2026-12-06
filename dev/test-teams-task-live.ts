// Live check of a task (Phase 8.3) against a TEST bridge (ports 1254/1255, never the user's 1244/1245) and a test MCP
// host on 1256: the user gives a talk-only Claude member on haiku (the lead of a one-member team) a small task; it runs in
// the member's own hidden task session, finishes, the task's card in the team chat updates in place and ONE report line
// reaches the chat. Temp Teams folder; the member's chats are deleted, the test bridge stopped and
// ~/.antigem_bridge/launched-binary.json restored at the end.
//   npx esbuild dev/test-teams-task-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-task-live.js && node dist/test-teams-task-live.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import { McpHost } from '../src/core/mcp/server';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms } from '../src/core/teams/dms';
import { teamMcp } from '../src/core/teams/mcp';
import { TeamCore } from '../src/core/teams/TeamCore';
import type { KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-task-live-'));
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
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-task-live-test', log: () => {} });
  const core = new TeamCore({ log }, path.join(TMP, 'teams'));
  let backend: ClaudeBackend | null = null;
  let chats: TeamChats | null = null;
  try {
    await bridge.ensureRunning();
    backend = new ClaudeBackend(bridge, kv, log, { openUrl: (u) => log(`[openUrl] ${u}`) });
    backend.start();
    await until('Claude status', () => backend!.status().state !== 'starting', 90_000);
    await until('Claude sessions', () => backend!.sessionsLoaded, 30_000);
    log(`Claude: ${backend.status().state}`);
    core.start();
    core.setLeader(true);
    const api = { backend: (a: string) => (a === 'CLAUDE' ? backend! : undefined), mcpUrl: (p: string) => mcp.url(p), mcpHeaders: () => mcp.headers(), log };
    const dms = new TeamDms(core, api as never);
    mcp.register(teamMcp(core));
    check(await mcp.start(), 'test MCP host on its port');
    chats = attachChats(core, dms, api as never);
    check(!!core.tasks, 'the task engine runs in this window');
    const look = { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' };
    const zed = core.createMember({ name: 'Zed', agent: 'CLAUDE', role: 'Helper', about: '', model: 'haiku', effort: '', soul: 'You are very brief.', access: 'talk', folder: WS, look, workModel: '', workEffort: '' });
    const team = core.createTeam('Core', 'small things', zed.id, [zed.id]);
    const chat = core.db.chats().find((c) => c.teamId === team.id)!;
    const id = core.tasks!.createByUser({ to: zed.id, title: 'Say ready', brief: 'Reply with exactly the word READY and nothing else.', doneWhen: null, reviewer: null, cardChat: chat.id, userWords: 'say ready' });
    const task = () => core.db.task(id);
    log(`task #${task()?.num} ${task()?.status}`);
    await until('the task to settle', () => !!task() && ['done', 'failed', 'cancelled'].includes(task()!.status), 240_000);
    const t = task()!;
    log(`task: ${t.status} · result "${t.result.slice(0, 80)}" · evidence "${t.evidence.slice(0, 80)}"`);
    check(t.status === 'done', 'the task is done');
    check(/READY/.test(t.result), 'its result has the owner’s words');
    const lines = core.db.lines(chat.id);
    const card = lines.find((l) => l.taskRef === id);
    log(`chat: ${lines.map((l) => `[${l.speaker === 'core' ? 'core' : l.speaker === 'user' ? 'user' : core.member(l.speaker)?.name} L${l.level}${l.taskRef ? ' card' : ''}] ${l.text.replace(/\n/g, ' ⏎ ').slice(0, 90)}`).join(' | ')}`);
    check(!!card && /done/.test(card.text), 'the task card in the team chat shows it done');
    check(lines.filter((l) => l.level === 2).length === 1, 'ONE level-2 report line in the chat');
    const work = core.db.sessions(null, true).find((s) => s.taskId === id);
    check(!!work && work.place === 'task' && !work.listed, 'it ran in the member’s own hidden task session');
    // (a member that finishes with team_task during its turn: the life line comes when the turn returns)
    await until('the life line', () => core.lifeOf(zed.id).length >= 1, 30_000);
    check(core.lifeOf(zed.id).length >= 1, `the life log has the task (${core.lifeOf(zed.id)[0]?.place} · ${core.lifeOf(zed.id)[0]?.text.slice(0, 80)})`);
  } finally {
    chats?.detach();
    if (backend) for (const s of core.db.sessions(null, true)) await backend.conversationAction(s.nativeChatId, 'delete').catch(() => undefined);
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
