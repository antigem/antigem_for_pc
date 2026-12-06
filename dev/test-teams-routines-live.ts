// Live check of routines (Phase 8.6) against a TEST bridge (ports 1254/1255, never the user's 1244/1245) and a test MCP
// host on 1256, the app's phone test: a talk-only Claude member on haiku.
//   1. Run now → a task run whose final words are posted once in "⏰ Zed · Routines"
//   2. NOTHING NEW → nothing posted, "nothing new" in its stats
//   3. the clock runs a routine at its time on its own
//   4. in a group the user asks Zed to set something up every weekday → Zed calls team_later → a routine suggestion in
//      Needs you (nothing scheduled) → Accept (the sheet's action) → the routine exists, posting to that group
// Temp Teams folder; the member's hidden chats are deleted, the test bridge stopped and
// ~/.antigem_bridge/launched-binary.json restored at the end.
//   npx esbuild dev/test-teams-routines-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-routines-live.js && node dist/test-teams-routines-live.js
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
import * as R from '../src/core/teams/timers/routines';
import type { KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-routines-live-'));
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
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-routines-live-test', log: () => {} });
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
    const look = { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' };
    const zed = core.createMember({ name: 'Zed', agent: 'CLAUDE', role: 'Helper', about: '', model: 'haiku', effort: '', soul: 'You are very brief.', access: 'talk', folder: WS, look, workModel: '', workEffort: '' });
    const zedLines = (chatId: string) => core.db.lines(chatId).filter((l) => l.speaker === zed.id);

    // 1. Run now: the words posted once in Zed's routines chat
    const clock = R.create(core, { memberId: zed.id, title: 'Clock', schedule: 'every 2h', instructions: 'Reply with exactly the two words: TICK 42' });
    core.act({ kind: 'runRoutine', id: clock.id });
    await until('the first run', () => zedLines(clock.postTo!).length >= 1 && R.stats(core.db.routine(clock.id)!).last !== 'running', 180_000);
    const l1 = zedLines(clock.postTo!);
    log(`posted: ${JSON.stringify(l1.map((l) => l.text))}`);
    check(core.db.chat(clock.postTo!)?.title === '⏰ Zed · Routines', 'the routines chat "⏰ Zed · Routines"');
    check(l1.length === 1 && /^⏰ Clock\n\n[\s\S]*TICK 42/.test(l1[0].text) && l1[0].level === 1, 'Run now: "⏰ Clock" + its words, once, level 1');
    const run1 = core.db.tasks((t) => t.routineId === clock.id)[0];
    check(!!run1 && run1.status === 'done' && run1.requester === 'user' && !run1.cardChat, `its run is a done user task without a card (#${run1?.num} ${run1?.status})`);
    check(R.stats(core.db.routine(clock.id)!).last === 'posted', 'stats: last = posted');

    // 2. NOTHING NEW: nothing posted
    const quiet = R.create(core, { memberId: zed.id, title: 'Quiet', schedule: 'every 2h', instructions: 'There is never anything new to report. Follow the NOTHING NEW rule.' });
    core.act({ kind: 'runRoutine', id: quiet.id });
    await until('the quiet run', () => ['nothing new', 'posted'].includes(R.stats(core.db.routine(quiet.id)!).last ?? '') || /^failed/.test(R.stats(core.db.routine(quiet.id)!).last ?? ''), 180_000);
    const qt = core.db.tasks((t) => t.routineId === quiet.id)[0];
    log(`quiet run result: ${JSON.stringify(qt?.result)} · last: ${R.stats(core.db.routine(quiet.id)!).last}`);
    check(R.stats(core.db.routine(quiet.id)!).last === 'nothing new' && zedLines(clock.postTo!).length === 1, 'NOTHING NEW: nothing posted');

    // 3. the clock runs the first routine at its time on its own
    core.db.putRoutine({ ...core.db.routine(clock.id)!, nextRunAt: Date.now() + 3_000 });
    core.bump();
    await until('the clock run', () => zedLines(clock.postTo!).length >= 2, 180_000);
    check(zedLines(clock.postTo!).length === 2 && /TICK 42/.test(zedLines(clock.postTo!)[1].text), 'the clock ran it at its time (a second post)');
    const after = core.db.routine(clock.id)!;
    check(after.nextRunAt > Date.now() + 3_600_000 && R.stats(after).runs === 2, `next run moved on (${new Date(after.nextRunAt).toLocaleTimeString()}), runs = 2`);

    // 4. a suggestion: team_later → Needs you → Accept
    const group = core.createGroup('Ship', [zed.id], zed.id);
    core.chats!.postUser(
      group.id,
      'Zed, every weekday at 9:00 I want a one-line summary of the open pull requests posted in this chat. Suggest that to me as a routine with your team_later tool, then tell me in one line.',
    );
    await until('the suggestion', () => core.db.openNeeds().some((n) => n.kind === 'routine') && !core.db.rounds()[group.id], 180_000);
    const item = core.db.openNeeds().find((n) => n.kind === 'routine');
    const reply = zedLines(group.id).map((l) => l.text);
    log(`Zed: ${JSON.stringify(reply)}`);
    if (item) {
      const p = JSON.parse(item.payload) as { item: string; text: string };
      log(`item: ${p.text.replace(/\n/g, ' / ')} · draft ${p.item}`);
      const d = JSON.parse(p.item) as { schedule: string; postTo: string | null };
      check(item.memberId === zed.id && item.level === 1, 'a quiet routine item from Zed');
      check(d.schedule === 'weekdays 09:00' && d.postTo === group.id, `as asked: weekdays 09:00, posting in Ship (${d.schedule}, ${d.postTo === group.id ? 'Ship' : d.postTo})`);
      check(core.db.routines().length === 2, 'nothing is scheduled before Accept');
      core.act({ kind: 'answerNeed', needId: item.id, action: 'accept' });
      const made = core.db.routines().find((r) => r.memberId === zed.id && r.schedule === 'weekdays 09:00');
      check(!!made && made.postTo === group.id && core.db.openNeeds().length === 0, 'Accept: the routine exists, posting in Ship; the item is gone');
    } else check(false, 'Zed suggested a routine with team_later');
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
