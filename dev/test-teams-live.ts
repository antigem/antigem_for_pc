// Live check of a member's DM (Phase 8.1) against a TEST bridge (ports 1254/1255, never the user's 1244/1245) and a
// test MCP host on 1256: a talk-only Claude member on haiku answers in persona, calls team_info (sees a colleague) and
// team_note (saves a memory line), and the life log gets its line. Everything Teams writes goes to a temp folder; the
// chat is deleted, the test bridge stopped and ~/.antigem_bridge/launched-binary.json restored at the end.
//   npx esbuild dev/test-teams-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-teams-live.js && node dist/test-teams-live.js
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { ClaudeBackend } from '../src/core/claude/ClaudeBackend';
import { McpHost } from '../src/core/mcp/server';
import { TeamDms } from '../src/core/teams/dms';
import { teamMcp } from '../src/core/teams/mcp';
import { TeamCore } from '../src/core/teams/TeamCore';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-live-'));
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
    await sleep(250);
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
  const mcp = new McpHost({ port: Number(process.env.ANTIGEM_MCP_PORT) || 1256, deviceId: 'teams-live-test', log: () => {} });
  const core = new TeamCore({ log }, path.join(TMP, 'teams'));
  let backend: ClaudeBackend | null = null;
  let chatId: string | null = null;
  try {
    await bridge.ensureRunning();
    backend = new ClaudeBackend(bridge, kv, log, { openUrl: (u) => log(`[openUrl] ${u}`) });
    backend.setNotifier((level, message) => log(`[toast ${level}] ${message}`));
    backend.start();
    await until('Claude status', () => backend!.status().state !== 'starting', 90_000);
    await until('Claude sessions', () => backend!.sessionsLoaded, 30_000);
    log(`Claude: ${backend.status().state} ${backend.status().detail ?? ''}`);
    core.start();
    core.setLeader(true);
    const dms = new TeamDms(core, { backend: (a) => (a === 'CLAUDE' ? backend! : undefined), mcpUrl: (p) => mcp.url(p), mcpHeaders: () => mcp.headers(), log });
    mcp.register(teamMcp(core));
    check(await mcp.start(), 'test MCP host on its port');
    const look = { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' };
    const zed = core.createMember({ name: 'Zed', agent: 'CLAUDE', role: 'Helper', about: '', model: 'haiku', effort: '', soul: 'You are cheerful and very brief. Start every reply with "[Zed]".', access: 'talk', folder: null, look, workModel: '', workEffort: '' });
    core.createMember({ name: 'Linnea', agent: 'CODEX', role: 'Reviewer', about: 'reviews code', model: '', effort: '', soul: '', access: 'edit', folder: null, look, workModel: '', workEffort: '' });
    chatId = randomUUID();
    const text = 'Use your team_info tool and tell me the names of your colleagues. Then use your team_note tool to save this memory: the user likes green tea. Reply in one short line.';
    const out = await dms.prepareSend({ conversationId: chatId, isNew: true, text, attachments: [], modelId: null, workspaceUri: `file://${WS}` }, 'CLAUDE', text, zed.id);
    check(!!out && !out.switchTo && !!out.req.setup, 'the new chat became Zed’s DM with a setup');
    let last: ChatState | null = null;
    const asked: string[] = [];
    const unsub = backend.subscribe(chatId, (s) => {
      last = s;
      for (const a of s.approvals ?? []) if (!asked.includes(a.key)) asked.push(a.key);
    });
    await backend.send(out!.req);
    const done = () => {
      const s = last as ChatState | null;
      const a = s ? [...s.messages].reverse().find((m) => m.role === 'ASSISTANT') : null;
      return !!s && !s.isStreaming && !!a && !a.isStreaming && !!a.content.trim() && !!a.tokenUsage;
    };
    await until('Zed’s answer', done, 240_000);
    const s = last as ChatState | null;
    const reply = s ? [...s.messages].reverse().find((m) => m.role === 'ASSISTANT')?.content ?? '' : '';
    const calls = s ? s.messages.flatMap((m) => m.toolCalls.map((t) => `${t.name} ${t.command}`)) : [];
    log(`reply: ${reply.replace(/<!--[\s\S]*?-->/g, '').trim().slice(0, 300)}`);
    log(`tool calls: ${calls.join(', ') || 'none'}; approvals asked: ${asked.length}`);
    check(/\[Zed\]/.test(reply), 'answers in persona ([Zed])');
    check(/Linnea/.test(reply), 'team_info: knows its colleague Linnea');
    check(calls.some((c) => /team_info/.test(c)) && calls.some((c) => /team_note/.test(c)), 'called team_info and team_note');
    check(asked.length === 0, 'its team tools never ask');
    // a note about the user may go to its memory (about=me) or to what every member knows about the user (about=you)
    const memory = core.readFile(zed.id, 'MEMORY.md');
    const you = core.files.readYou();
    const where = /green tea/i.test(memory) ? 'MEMORY.md' : /green tea/i.test(you) ? 'YOU.md' : null;
    check(!!where, `the note was saved (${where ?? 'nowhere'}: ${(where === 'YOU.md' ? you : memory).trim().split('\n').pop()?.slice(0, 90)})`);
    check(core.db.growthOf(zed.id).some((g) => g.file === where), `the note is journaled (Growth: ${core.db.growthOf(zed.id).map((g) => g.file).join(', ')})`);
    await until('the life line', () => core.lifeOf(zed.id).length > 0, 15_000);
    const life = core.lifeOf(zed.id)[0];
    check(!!life && /the user asked: "Use your team_info tool/.test(life.text), `life log: ${life?.place} · ${life?.text.slice(0, 100)}`);
    const row = core.db.sessionByNative(chatId);
    check(!!row && row.listed && row.lastTurnAt > 0 && row.setupHash === out!.req.setup!.key, 'the session is listed and up to date');
    check(!core.isTurnLive(row!.id) || Date.now() - (core.db.turnMark(row!.id)?.endedAt ?? 0) < 15_000, 'the turn ended');
    unsub();
    dms.dispose();
  } finally {
    if (backend && chatId) await backend.conversationAction(chatId, 'delete').catch((e) => log(`delete chat: ${(e as Error).message}`));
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
