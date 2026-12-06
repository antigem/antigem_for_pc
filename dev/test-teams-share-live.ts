// Live check of 8.7 against a TEST bridge (ports 1254/1255, never the user's 1244/1245) and a test MCP host on 1256, the
// app's phone test: the "Review pair" template goes through a real .antigem-team.md file (export → parse), is created as
// two talk-only Claude members on haiku (one renamed on the review), then Jarvis hands the team a task
// (jarvisTeams.send): the lead answers in persona naming its colleague, and the report reaches the team chat. Temp Teams
// folder; the members' hidden chats are deleted, the test bridge stopped and ~/.antigem_bridge/launched-binary.json
// restored at the end.
//   npx esbuild dev/test-teams-share-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-share-live.js && node dist/test-teams-share-live.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizePlan, type TeamPlan } from '../shared/teams';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import { McpHost } from '../src/core/mcp/server';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms } from '../src/core/teams/dms';
import * as JT from '../src/core/teams/jarvisTeams';
import { teamMcp } from '../src/core/teams/mcp';
import * as Share from '../src/core/teams/share/teamShare';
import { TeamCore } from '../src/core/teams/TeamCore';
import type { KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-share-live-'));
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

/** The app's "Review pair" template (PlanUi.kt), as a phone-made file would carry it. */
const TEMPLATE: TeamPlan = normalizePlan({
  teams: [{ name: 'Review pair', purpose: 'One builds, one reviews strictly.', lead: 'Ben', members: ['Ben', 'Vera'] }],
  members: [
    { name: 'Ben', role: 'Builder', soul: 'You write clean, working code and test it before you say it is done. You are very brief.', look: { pet: 'GEMMY', colorSet: 2 }, agent: 'AGY' },
    { name: 'Vera', role: 'Reviewer', soul: 'You review work carefully. You are very brief.', look: { pet: 'GEMMY', colorSet: 5 } },
  ],
});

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
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-share-live-test', log: () => {} });
  const core = new TeamCore({ log }, path.join(TMP, 'teams'));
  let backend: ClaudeBackend | null = null;
  let chats: TeamChats | null = null;
  try {
    // 1. the file round trip (what Export writes, what Import reads)
    const file = path.join(TMP, 'Review-pair.antigem-team.md');
    fs.writeFileSync(file, Share.toMarkdown('Review pair', TEMPLATE));
    const plan = Share.parse(fs.readFileSync(file, 'utf8'));
    check(JSON.stringify(plan) === JSON.stringify(TEMPLATE), 'the file reads back as the same plan');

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

    // 2. the review: both on Claude (the file suggested Antigravity for Ben), haiku, talk-only; Vera renamed "Vee"
    const renamed = normalizePlan({ ...plan, teams: [{ ...plan.teams[0], members: ['Ben', 'Vee'] }], members: plan.members.map((m) => ({ ...m, name: m.name === 'Vera' ? 'Vee' : m.name, access: 'talk' })) });
    const ids = core.act({
      kind: 'createFromPlan',
      plan: renamed,
      picks: [
        { plan: 'Ben', include: true, name: 'Ben', agent: 'CLAUDE', model: 'haiku', effort: '' },
        { plan: 'Vee', include: true, name: 'Vee', agent: 'CLAUDE', model: 'haiku', effort: '' },
      ],
      includeMemory: false,
    });
    const ben = core.member(ids.id!)!;
    const team = core.teams.find((t) => t.name === 'Review pair')!;
    check(!!team && team.lead === ben.id && team.members.length === 2 && core.member('Vee')?.access === 'talk', 'created: team "Review pair", lead Ben, Vee, talk-only');

    // 3. Jarvis hands the team a task: the lead does it, the report reaches the team chat
    const said = await JT.send(core, null, 'Review pair', "Tell me your teammate's name: reply with just that one name.", true, 'Teammate');
    log(`Jarvis: ${said}`);
    const chat = core.db.chats().find((c) => c.teamId === team.id)!;
    const task = core.db.taskByNum(1)!;
    check(/^Task #1 "Teammate" given to Ben \(its card and report are in the Review pair chat\)\.$/.test(said) && task.owner === ben.id, 'a task for the lead, its card in the team chat');
    await until('the report', () => ['done', 'failed'].includes(core.db.task(task.id)!.status) && core.db.lines(chat.id).some((l) => /Report on #1/.test(l.text)), 180_000);
    const done = core.db.task(task.id)!;
    const report = core.db.lines(chat.id).find((l) => /Report on #1/.test(l.text));
    log(`task: ${done.status} · result ${JSON.stringify(done.result)}`);
    log(`report: ${JSON.stringify(report?.text)}`);
    check(done.status === 'done' && /\bVee\b/.test(done.result), 'Ben answered in persona with his teammate (Vee)');
    check(!!report && report.level === 2, 'one level-2 report in the Review pair chat');
    check(/#1 Teammate · Ben · done/.test(JT.overview(core)) === false && /Open tasks: none\./.test(JT.overview(core)), "Jarvis' overview: no open tasks left");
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
