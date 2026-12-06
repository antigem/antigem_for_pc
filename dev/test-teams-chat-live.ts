// Live check of a group chat (Phase 8.2) against a TEST bridge (ports 1254/1255, never the user's 1244/1245) and a test
// MCP host on 1256: two talk-only Claude members on haiku in a group; "@all" makes both answer in turn (host first);
// a chain: the host pulls the other in with @Name and it answers. Temp Teams folder; the members' hidden chats are
// deleted, the test bridge stopped and ~/.antigem_bridge/launched-binary.json restored at the end.
//   npx esbuild dev/test-teams-chat-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-chat-live.js && node dist/test-teams-chat-live.js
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
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-chat-live-'));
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
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-chat-live-test', log: () => {} });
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
    const mk = (name: string, soul: string) =>
      core.createMember({ name, agent: 'CLAUDE', role: 'Helper', about: '', model: 'haiku', effort: '', soul, access: 'talk', folder: WS, look, workModel: '', workEffort: '' });
    const zed = mk('Zed', 'You are very brief: one short line per message.');
    await sleep(5);
    const yan = mk('Yan', 'You are very brief: one short line per message. You are good at arithmetic.');
    const group = core.createGroup('Pair', [zed.id, yan.id], zed.id);
    const lines = () => core.db.lines(group.id);
    const memberLines = () => lines().filter((l) => l.speaker !== 'user' && l.speaker !== 'core');
    const idle = () => !core.db.rounds()[group.id];

    // 1. @all: the host first, then the other; each one line
    core.chats!.postUser(group.id, '@all say your own name and nothing else.');
    await until('both answer', () => memberLines().length >= 2 && idle(), 240_000);
    const first = memberLines();
    log(`lines: ${first.map((l) => `${core.member(l.speaker)?.name}: ${l.text.slice(0, 60)}`).join(' | ')}`);
    check(first[0]?.speaker === zed.id && first[1]?.speaker === yan.id, '@all: Zed (host) first, then Yan');
    check(/zed/i.test(first[0]?.text ?? '') && /yan/i.test(first[1]?.text ?? ''), 'each says its own name');
    check(first[0]?.level === 2 && first[1]?.level === 1, 'levels: the first answer 2, the next 1');

    // 2. a chain: the host is told to ask its colleague with @Yan; Yan answers in the same round
    const before = memberLines().length;
    // (no "@" in the user's own words: a mention there would go to Yan directly, as in the app)
    core.chats!.postUser(group.id, 'Zed, ask Yan what 6 times 7 is: put an at sign right before her name in your message. Do not answer it yourself.');
    await until('the chain', () => memberLines().length >= before + 2 && idle(), 240_000);
    const chain = memberLines().slice(before);
    log(`chain: ${chain.map((l) => `${core.member(l.speaker)?.name}: ${l.text.slice(0, 80)}`).join(' | ')}`);
    check(chain[0]?.speaker === zed.id && /@Yan/i.test(chain[0]?.text ?? ''), 'Zed pulled Yan in with @Yan');
    check(chain.some((l) => l.speaker === yan.id && /42/.test(l.text)), 'Yan answered 42 in the same round');
    check(core.lifeOf(yan.id).length >= 2, `Yan's life log has its chat lines (${core.lifeOf(yan.id).length})`);
    const seats = core.db.sessions(null, true).filter((s) => s.chatId === group.id);
    check(seats.length === 2 && seats.every((s) => !s.listed && s.place === 'chat'), 'each member has one hidden seat in the group');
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
