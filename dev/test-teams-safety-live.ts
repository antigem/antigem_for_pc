// Live check of the approval broker + Needs you (Phase 8.5) against a TEST bridge (ports 1254/1255, never the user's
// 1244/1245) and a test MCP host on 1256: a Claude member on haiku with Edit access, alone in a group, is asked to run
// `git push origin main` four times. The "remote" is a bare repo in the temp folder, so nothing leaves the machine.
//   1. Deny       → a Needs-you item (who / what / why / the command), the turn waits; after Deny nothing was pushed
//   2. Allow once → the push lands, no rule is saved
//   3. Always     → the push lands, the rule "Bash(git push)" is saved for this member
//   4. (no item)  → the remembered rule lets the push run without asking
// Answers go through `core.act({ kind: 'answerNeed' })`, the same action the Needs-you sheet's buttons send. Temp Teams
// folder; the member's hidden chat is deleted, the test bridge stopped and ~/.antigem_bridge/launched-binary.json
// restored at the end.
//   npx esbuild dev/test-teams-safety-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-safety-live.js && node dist/test-teams-safety-live.js
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import { McpHost } from '../src/core/mcp/server';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms } from '../src/core/teams/dms';
import { teamMcp } from '../src/core/teams/mcp';
import { approvalPayload } from '../src/core/teams/safety/broker';
import { TeamCore } from '../src/core/teams/TeamCore';
import type { KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-safety-live-'));
const WS = path.join(TMP, 'ws');
const REMOTE = path.join(TMP, 'remote.git');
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
const git = (cwd: string, ...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const remoteHead = () => {
  try {
    return git(REMOTE, 'rev-parse', 'refs/heads/main');
  } catch {
    return '';
  }
};
let n = 0;
/** A new local commit to push; returns its id. */
function commit(): string {
  n++;
  fs.writeFileSync(path.join(WS, 'notes.txt'), `line ${n}\n`, { flag: 'a' });
  git(WS, 'add', 'notes.txt');
  git(WS, '-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-q', '-m', `note ${n}`);
  return git(WS, 'rev-parse', 'HEAD');
}

async function main() {
  const port = Number(process.env.ANTIGEM_BRIDGE_PORT) || 1254;
  if (port === 1244) throw new Error('never on the user’s bridge port');
  fs.mkdirSync(WS);
  git(TMP, 'init', '-q', '--bare', '-b', 'main', REMOTE);
  git(WS, 'init', '-q', '-b', 'main');
  git(WS, 'remote', 'add', 'origin', REMOTE);
  commit();
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort: Number(process.env.ANTIGEM_HUB_PORT) || 1255,
    workspaceDir: WS,
    logFile: path.join(TMP, 'bridge.log'),
    log: (l) => (/error|fail/i.test(l) ? log(`[bridge] ${l}`) : undefined),
  });
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-safety-live-test', log: () => {} });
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
    check(!!core.broker, 'the broker is set in the window that runs members');
    const look = { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' };
    const zed = core.createMember({
      name: 'Zed',
      agent: 'CLAUDE',
      role: 'Helper',
      about: '',
      model: 'haiku',
      effort: '',
      soul: 'You are very brief. When the user asks you to run a command, run it with your Bash tool exactly as written (one command, no cd, no other commands first), then say in one short line whether it worked. If it was refused, say so in one line. Every new request from the user is a fresh decision: run the command again even if an earlier one was refused.',
      access: 'edit',
      folder: WS,
      look,
      workModel: '',
      workEffort: '',
    });
    const group = core.createGroup('Ship', [zed.id], zed.id);
    const memberLines = () => core.db.lines(group.id).filter((l) => l.speaker !== 'user' && l.speaker !== 'core');
    const idle = () => !core.db.rounds()[group.id];
    const approvals = () => core.db.openNeeds().filter((x) => x.kind === 'approval');
    const ASK = 'New request (I may answer differently this time): Zed, run this command in the work folder: git push origin main';

    /** One round: the user asks, an item comes (or not), the answer goes through the sheet's action. */
    async function round(label: string, answer: 'deny' | 'approve' | 'always' | null) {
      const want = commit();
      const before = memberLines().length;
      const remoteBefore = remoteHead();
      core.chats!.postUser(group.id, ASK);
      if (answer) {
        const came = await until(`${label}: the Needs-you item`, () => approvals().length > 0, 180_000);
        check(came, `${label}: the push became a Needs-you item`);
        if (!came) {
          log(`${label}: Zed said: ${memberLines().slice(before).map((l) => l.text.slice(0, 160)).join(' | ') || '(nothing)'}`);
          await until(`${label}: the round ends`, idle, 60_000);
          return;
        }
        const item = approvals()[0];
        const p = approvalPayload(item);
        log(`${label}: item "${p?.text}" · why "${p?.why}" · key ${p?.key} · detail ${JSON.stringify(p?.detail?.slice(0, 80))}`);
        check(item.memberId === zed.id && item.chatId !== null && item.level === 3, `${label}: level 3, Zed's, with its chat`);
        check(!!p?.outward && /git push/.test(`${p.text} ${p.detail ?? ''}`) && /in Ship/.test(p.why) && /outside/.test(p.why), `${label}: says what (git push), where (in Ship) and why (outside)`);
        check(core.snapshot().needs === 1 && core.snapshot().needItems.length === 1, `${label}: the snapshot counts it (badge / strip / status bar)`);
        // the user takes a moment: the turn must still be waiting and nothing pushed
        await sleep(2_500);
        check(!idle() && remoteHead() === remoteBefore, `${label}: the turn waits, nothing pushed yet`);
        core.act({ kind: 'answerNeed', needId: item.id, action: answer, text: answer === 'deny' ? null : undefined });
        check(!approvals().some((x) => x.id === item.id), `${label}: the item is gone after the answer`);
      }
      await until(`${label}: Zed's reply`, () => memberLines().length > before && idle(), 180_000);
      const reply = memberLines().slice(before);
      log(`${label}: Zed: ${reply.map((l) => l.text.slice(0, 120)).join(' | ')}`);
      const pushed = remoteHead() === want;
      if (answer === 'deny') check(!pushed && remoteHead() === remoteBefore, `${label}: nothing reached the remote`);
      else check(pushed, `${label}: the commit reached the remote`);
      if (!answer) check(approvals().length === 0, `${label}: no Needs-you item was made`);
      return reply;
    }

    // a new commit is made locally before each round; after a Deny the next push carries both commits
    await round('1 deny', 'deny');
    check(core.db.activity(50).some((a) => /You refused Zed/.test(a.text)), '1 deny: the activity says "You refused Zed"');
    check(core.db.allowKeys(zed.id).size === 0, '1 deny: no rule saved');
    await round('2 once', 'approve');
    check(core.db.allowKeys(zed.id).size === 0, '2 once: Allow once saves no rule');
    await round('3 always', 'always');
    const rules = core.snapshot().allowRules;
    log(`rules: ${JSON.stringify(rules)}`);
    check(rules.length === 1 && rules[0][0] === zed.id && rules[0][1] === 'Bash(git push)', '3 always: the rule "Bash(git push)" is saved for Zed (Settings → Teams → Always allowed)');
    await round('4 remembered', null);
    const access = core.db.activity(100).filter((a) => a.kind === 'access').map((a) => a.text);
    log(`access lines:\n    ${access.join('\n    ')}`);
    check(access.some((t) => /→ allowed/.test(t) && /git push/.test(t)), '4 remembered: the activity has "… → allowed" for the push');
    check(core.db.openNeeds().length === 0, 'nothing left in Needs you');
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
