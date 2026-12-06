// Offline tests for members' DMs (src/core/teams/dms.ts, run/persona.ts, engine/setup.ts, secret.ts): the persona, the
// per-agent setup, the first message of a member's new chat, the hidden note ("since you were last here", a handed-over
// chat), the turn being followed until it settles, and the life log. A fake agent backend stands in for the agents.
//   npx esbuild dev/test-teams-dm.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-dm.mjs && node dist/test-teams-dm.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ChatMessage } from '../shared/model';
import type { NewMember } from '../shared/teams';
import type { AgentBackend, ChatState, SendRequest } from '../src/core/types';
import { TeamDms } from '../src/core/teams/dms';
import { effectiveAccess } from '../src/core/teams/engine/setup';
import { buildPersona, peopleNotes } from '../src/core/teams/run/persona';
import { sinceLastHere, shouldStartFresh } from '../src/core/teams/run/turnNotes';
import { TeamCore } from '../src/core/teams/TeamCore';
import { defaultFreshCard } from '../shared/teams';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-dm-'));
let passed = 0;
const results: string[] = [];
async function test(name: string, fn: () => Promise<void> | void) {
  try {
    await fn();
    passed++;
    results.push(`ok   ${name}`);
  } catch (e) {
    results.push(`FAIL ${name}: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`);
  }
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const nm = (over: Partial<NewMember> = {}): NewMember => ({
  name: 'Raj',
  agent: 'CLAUDE',
  role: 'Developer',
  about: 'backend',
  model: 'claude-haiku-4-5',
  effort: 'low',
  soul: 'You write clean code.',
  access: 'edit',
  folder: null,
  look: { kind: 'pet', pet: 'KITSU', colorSet: 1, packId: null, emoji: '', color: '' },
  workModel: '',
  workEffort: '',
  ...over,
});

/** A fake agent: the test drives each chat's state; subscribers hear every change. */
class FakeBackend {
  states = new Map<string, ChatState>();
  subs = new Map<string, Set<(s: ChatState) => void>>();
  constructor(readonly kind: AgentKind) {}
  conversations() {
    return [];
  }
  getState(id: string): ChatState {
    return this.states.get(id) ?? ({ messages: [], isStreaming: false, approvals: [], question: null } as unknown as ChatState);
  }
  subscribe(id: string, cb: (s: ChatState) => void) {
    let set = this.subs.get(id);
    if (!set) this.subs.set(id, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }
  sent: SendRequest[] = [];
  /** A new chat sent by a helper turn gets this reply. */
  helperReply = 'SUMMARY: they built a parser in parser.ts; tests pending.';
  async send(r: SendRequest) {
    this.sent.push(r);
    if (!r.isNew) return;
    setTimeout(() => this.set(r.conversationId, [msg('USER', r.text), msg('ASSISTANT', this.helperReply)], true), 100);
    setTimeout(() => this.set(r.conversationId, [msg('USER', r.text), msg('ASSISTANT', this.helperReply)], false), 400);
  }
  deleted: string[] = [];
  async conversationAction(id: string, action: string) {
    if (action === 'delete') this.deleted.push(id);
  }
  async approval() {}
  async stop() {}
  set(id: string, messages: ChatMessage[], isStreaming: boolean) {
    const s = { messages, isStreaming, approvals: [], question: null } as unknown as ChatState;
    this.states.set(id, s);
    for (const cb of this.subs.get(id) ?? []) cb(s);
  }
}
const msg = (role: 'USER' | 'ASSISTANT', content: string): ChatMessage => ({ id: `${role}-${Math.random()}`, conversationId: 'x', role, content, toolCalls: [], attachments: [], isStreaming: false, createdAt: Date.now() }) as ChatMessage;

function setupCore(name: string) {
  const core = new TeamCore({ log: () => {} }, path.join(TMP, name));
  core.start();
  const backends: Partial<Record<AgentKind, FakeBackend>> = { CLAUDE: new FakeBackend('CLAUDE'), CODEX: new FakeBackend('CODEX'), OPENCODE: new FakeBackend('OPENCODE'), AGY: new FakeBackend('AGY') };
  const dms = new TeamDms(core, {
    backend: (a) => backends[a] as unknown as AgentBackend,
    mcpUrl: (p) => `http://127.0.0.1:9999${p}`,
    mcpHeaders: () => ({ 'X-Device-Id': 'dev' }),
    log: () => {},
  });
  return { core, dms, backends };
}
/** prepareSend's request for the agent (null: not a member's chat). */
const ps = async (d: TeamDms, ...a: Parameters<TeamDms['prepareSend']>) => (await d.prepareSend(...a))?.req ?? null;
const req = (id: string, text: string, isNew: boolean): SendRequest => ({ conversationId: id, isNew, text, attachments: [], modelId: 'picker-model', workspaceUri: 'file:///work' });

await test('persona: who, soul, rules, colleagues with notes, the user, memory, tools (me token only on shared agents)', () => {
  const { core } = setupCore('p');
  const raj = core.createMember(nm());
  const lin = core.createMember(nm({ name: 'Lin', agent: 'CODEX', role: 'Reviewer' }));
  const team = core.createTeam('Backend', 'APIs', raj.id, [raj.id, lin.id]);
  core.writeTeamNotes(team.id, '- tests before merge');
  const p = buildPersona({
    member: core.member(raj.id)!,
    soul: 'You write clean code.',
    self: '- ask before big refactors',
    people: '## Lin\n- careful reviewer\n## you\n- likes short answers',
    memory: '- repo is in ~/api',
    you: 'The user is Sam.',
    teams: core.teams,
    teamNotes: { [team.id]: '- tests before merge' },
    roster: core.members,
    hasTools: true,
    tools: ['team_info (x)', 'team_note (y)'],
  });
  for (const want of ['# You are Raj', 'You are Raj, Developer,', '## Your soul', 'You write clean code.', '## How you have grown', '## Company rules', '### Backend (lead: you)', '- tests before merge', '- Lin · Reviewer', 'Your notes: careful reviewer', 'The user is Sam.', 'Your notes about the user: likes short answers', '- repo is in ~/api', 'team_info (x), team_note (y)'])
    assert.ok(p.includes(want), `missing: ${want}`);
  assert.ok(!p.includes('Pass me='));
  const agy = buildPersona({ member: core.member(raj.id)!, soul: '', self: '', people: '', memory: '', you: '', teams: [], teamNotes: {}, roster: [], hasTools: true, meToken: 's_1.abc', tools: [] });
  assert.ok(agy.includes('Pass me="s_1.abc"'));
  const none = buildPersona({ member: core.member(raj.id)!, soul: '', self: '', people: '', memory: '', you: '', teams: [], teamNotes: {}, roster: [], hasTools: false, tools: [] });
  assert.ok(none.includes('You have no team tools in this agent yet'));
  assert.deepEqual([...peopleNotes('- Ann: likes tea\n- Bob: tall')], [['ann', 'likes tea'], ['bob', 'tall']]);
  core.dispose();
});

await test('setup per agent: own team server with a token (Claude, Codex), shared /team (OpenCode), AGY only when allowed', () => {
  const { core, dms } = setupCore('s');
  const raj = core.createMember(nm());
  const ola = core.createMember(nm({ name: 'Ola', agent: 'OPENCODE' }));
  const dee = core.createMember(nm({ name: 'Dee', agent: 'AGY' }));
  const s1 = dms.setupFor(core.member(raj.id)!, 's_raj');
  assert.equal(s1.id, 's_raj');
  assert.equal(s1.mcp.length, 1);
  assert.equal(s1.mcp[0].name, 'team');
  assert.match(s1.mcp[0].url, /^http:\/\/127\.0\.0\.1:9999\/team\?s=s_raj\.[0-9a-f]{32}$/);
  assert.equal(core.secret.verify(decodeURIComponent(s1.mcp[0].url.split('s=')[1])), 's_raj');
  assert.equal(s1.sharedMcp, null);
  assert.equal(s1.access, 'edit');
  const s2 = dms.setupFor(core.member(ola.id)!, 's_ola');
  assert.equal(s2.mcp.length, 0);
  assert.equal(s2.sharedMcp?.url, 'http://127.0.0.1:9999/team');
  const s3 = dms.setupFor(core.member(dee.id)!, 's_dee');
  assert.equal(s3.sharedMcp, null, 'Antigravity: no tools until the user allows the global entry');
  assert.ok(s3.instructions.includes('You have no team tools'));
  core.saveCompany({ ...core.company, globalTools: { AGY: 'allowed' } });
  const s4 = dms.setupFor(core.member(dee.id)!, 's_dee');
  assert.equal(s4.sharedMcp?.url, 'http://127.0.0.1:9999/team');
  assert.ok(s4.instructions.includes('Pass me="s_dee.'));
  assert.notEqual(s3.key, s4.key, 'a changed setup has another key');
  assert.equal(dms.setupFor(core.member(raj.id)!, 's_raj').key, s1.key, 'nothing changed: same key (prompt cache stays warm)');
  // access: raised only from Edit up, never above the ceiling
  const m = core.member(raj.id)!;
  assert.equal(effectiveAccess(m, 'full'), 'edit');
  assert.equal(effectiveAccess({ ...m, accessCeiling: 'full' }, 'auto'), 'auto');
  assert.equal(effectiveAccess({ ...m, access: 'read', accessCeiling: 'full' }, 'full'), 'read');
  assert.equal(core.secret.verify('s_raj.0000'), null);
  core.dispose();
});

await test('a new chat linked to a member becomes its DM: setup, hidden note, model, live turn, life log when it settles', async () => {
  const { core, dms, backends } = setupCore('d');
  const raj = core.createMember(nm({ folder: '/srv/api' }));
  assert.equal(await ps(dms, req('c1', 'hi', true), 'CLAUDE', 'hi', null), null, 'a normal chat passes');
  assert.equal(await ps(dms, req('c1', 'hi', true), 'CODEX', 'hi', raj.id), null, 'another agent than the member: not its DM');
  const out = (await ps(dms, req('c1', 'what is 2+2?', true), 'CLAUDE', 'what is 2+2?', raj.id))!;
  assert.ok(out);
  assert.ok(out.text.startsWith('<antigem-expansion command="">\n'));
  assert.ok(out.text.includes('The user writes to you in your DM.'));
  assert.ok(out.text.endsWith('what is 2+2?'));
  assert.equal(out.modelId, 'claude-haiku-4-5');
  assert.equal(out.effort, 'low');
  assert.equal(out.workspaceUri, 'file:///srv/api');
  const row = core.db.sessionByNative('c1')!;
  assert.equal(row.memberId, raj.id);
  assert.equal(row.place, 'dm');
  assert.equal(row.listed, true);
  assert.equal(out.setup?.id, row.id);
  assert.equal(core.isTurnLive(row.id), true);
  assert.equal(core.working.get(raj.id), 'in a DM with you');
  // the agent works, then goes quiet
  const be = backends.CLAUDE!;
  be.set('c1', [msg('USER', out.text), msg('ASSISTANT', '<!-- tool_call: x -->[Raj] It is 4.')], true);
  await sleep(700);
  be.set('c1', [msg('USER', out.text), msg('ASSISTANT', '<!-- tool_call: x -->[Raj] It is 4.')], false);
  for (let i = 0; i < 20 && core.working.has(raj.id); i++) await sleep(250);
  assert.equal(core.working.has(raj.id), false, 'not working after it settled');
  assert.ok(core.db.turnMark(row.id)!.endedAt > 0);
  const life = core.lifeOf(raj.id);
  assert.equal(life.length, 1);
  assert.match(life[0].text, /^the user asked: "what is 2\+2\?" · you answered: "It is 4\."$/);
  assert.match(life[0].place, /^DM "started /);
  const after = core.db.session(row.id)!;
  assert.ok(after.lastTurnAt > 0);
  assert.equal(after.setupHash, out.setup!.key);
  assert.equal(after.lastLifeSeq, core.db.lastLifeSeq(raj.id));
  // a later message in the same chat: the same session, not a new one; no new-chat model / folder
  const again = (await ps(dms, req('c1', 'and 3+3?', false), 'CLAUDE', 'and 3+3?', null))!;
  assert.equal(again.setup?.id, row.id);
  assert.equal(again.modelId, 'picker-model');
  assert.equal(again.workspaceUri, 'file:///work');
  assert.equal(core.db.sessions(raj.id).length, 1);
  dms.dispose();
  core.dispose();
});

await test('"since you were last here" carries what the member did in its other topics; a handed-over chat goes once', async () => {
  const { core, dms } = setupCore('h');
  const raj = core.createMember(nm());
  await ps(dms, req('t1', 'first topic', true), 'CLAUDE', 'first topic', raj.id);
  dms.dispose();
  const t1 = core.db.sessionByNative('t1')!;
  core.db.addLife(raj.id, 'DM "other"', 'you fixed the login bug', 's_elsewhere');
  const two = (await ps(dms, req('t1', 'what did you do?', false), 'CLAUDE', 'what did you do?', null))!;
  assert.ok(two.text.includes('Since you were last in this chat, elsewhere you:'));
  assert.ok(two.text.includes('you fixed the login bug'));
  assert.ok(!two.text.includes('first topic'), "its own topic's lines are left out");
  dms.dispose();
  dms.handOver(raj.id, 'Old chat', [msg('USER', 'make a parser'), msg('ASSISTANT', 'Done: parser.ts')]);
  const three = (await ps(dms, req('t2', 'Continue my chat "Old chat".', true), 'CLAUDE', 'Continue my chat "Old chat".', raj.id))!;
  assert.ok(three.text.includes('The user handed you their chat "Old chat" to continue.'));
  assert.ok(three.text.includes('User: make a parser'));
  assert.ok(three.text.includes('Member: Done: parser.ts'));
  dms.dispose();
  const four = (await ps(dms, req('t3', 'hello', true), 'CLAUDE', 'hello', raj.id))!;
  assert.ok(!four.text.includes('handed you'), 'the hand-over goes once');
  assert.notEqual(core.db.sessionByNative('t2')!.id, t1.id);
  dms.dispose();
  core.dispose();
});

await test('"Make this chat a member\'s": an existing chat of its agent becomes a DM topic; its next message goes with the setup', async () => {
  const { core, dms } = setupCore('a');
  const raj = core.createMember(nm());
  assert.throws(() => core.act({ kind: 'adoptChat', memberId: raj.id, conversationId: 'old1', agent: 'CODEX', title: 'Old' }), /works on another agent/);
  core.act({ kind: 'adoptChat', memberId: raj.id, conversationId: 'old1', agent: 'CLAUDE', title: 'Old' });
  const row = core.db.sessionByNative('old1')!;
  assert.equal(row.listed, true);
  assert.equal(row.place, 'dm');
  assert.throws(() => core.act({ kind: 'adoptChat', memberId: raj.id, conversationId: 'old1', agent: 'CLAUDE', title: 'Old' }), /already belongs/);
  const out = (await ps(dms, req('old1', 'carry on', false), 'CLAUDE', 'carry on', null))!;
  assert.equal(out.setup?.id, row.id);
  assert.ok(out.text.includes('The user writes to you in your DM.'));
  assert.equal(core.snapshot().topics.length, 1);
  assert.equal(core.snapshot().activity[0].text, 'Raj took over the chat "Old"');
  dms.dispose();
  core.dispose();
});

await test('fresh chats: an idle, big topic continues in a new chat with a summary; Start fresh now; "Always continue"', async () => {
  const { core, dms, backends } = setupCore('f');
  const raj = core.createMember(nm());
  const be = backends.CLAUDE!;
  await ps(dms, req('f1', 'build a parser', true), 'CLAUDE', 'build a parser', raj.id);
  dms.dispose();
  be.set('f1', [msg('USER', 'build a parser'), msg('ASSISTANT', 'Done: parser.ts'), msg('USER', 'add tests'), msg('ASSISTANT', 'Tests are next.')], false);
  const old = core.db.sessionByNative('f1')!;
  core.db.addLife(raj.id, 'DM "elsewhere"', 'you reviewed the API', 's_other');
  // 2 hours idle, ~50k tokens: the default card's rule (60 min, 40k) starts fresh
  core.db.putSession({ ...old, contextTokens: 50_000, lastTurnAt: Date.now() - 2 * 3_600_000 });
  const notes: string[] = [];
  const r = (await dms.prepareSend(req('f1', 'and the docs?', false), 'CLAUDE', 'and the docs?', null, (t) => notes.push(t)))!;
  assert.ok(r.switchTo, 'the message goes to a fresh chat');
  assert.equal(r.req.conversationId, r.switchTo);
  assert.equal(r.req.isNew, true);
  assert.ok(r.req.text.includes('This chat continues an earlier chat with the user'));
  assert.ok(r.req.text.includes('SUMMARY: they built a parser'));
  assert.ok(r.req.text.includes('Its last lines, word for word:'));
  assert.ok(r.req.text.includes('Member: Tests are next.'));
  assert.ok(r.req.text.includes('you reviewed the API'), 'what it did elsewhere comes along');
  assert.ok(r.req.text.endsWith('and the docs?'));
  assert.match(notes[0], /continues in a fresh chat with a summary/);
  const helperSent = be.sent.find((x) => x.text.startsWith('You write short, faithful summaries'));
  assert.ok(helperSent, 'a hidden helper turn wrote the summary');
  assert.equal(helperSent!.modelId, 'claude-haiku-4-5', "on the member's model");
  assert.equal(core.db.sessionByNative(helperSent!.conversationId)?.place, 'helper', 'the helper chat is a hidden session');
  const was = core.db.session(old.id)!;
  assert.equal(was.archived, true);
  const now = core.db.sessionByNative(r.switchTo!)!;
  assert.equal(now.freshFrom, old.id);
  assert.equal(now.freshCount, 1);
  assert.equal(now.listed, true);
  assert.deepEqual(core.dmTopics(raj.id).map((x) => x.id), [now.id], 'the old topic leaves the list of topics');
  assert.match(core.snapshot().activity[0].text, /^Raj's chat started fresh \(it was ~50k tokens, idle 120 min\)$/);
  dms.dispose();
  await sleep(1700);
  assert.ok(be.deleted.includes(helperSent!.conversationId), 'the helper chat is deleted afterwards');
  // Start fresh now: a small, busy topic starts fresh on its next message
  be.set(r.switchTo!, [msg('USER', 'and the docs?'), msg('ASSISTANT', 'Docs written.')], false);
  assert.equal(dms.startFreshNext(r.switchTo!), true);
  const forced = (await dms.prepareSend(req(r.switchTo!, 'next', false), 'CLAUDE', 'next', null))!;
  assert.ok(forced.switchTo && forced.switchTo !== r.switchTo);
  assert.equal(core.db.sessionByNative(forced.switchTo!)!.freshCount, 2);
  dms.dispose();
  // "Always continue" for Claude: never fresh
  core.saveCompany({ ...core.company, fresh: { CLAUDE: { ...defaultFreshCard(), mode: 'continue' } } });
  const cur = core.db.sessionByNative(forced.switchTo!)!;
  core.db.putSession({ ...cur, contextTokens: 900_000, lastTurnAt: 1 });
  const kept = (await dms.prepareSend(req(forced.switchTo!, 'more', false), 'CLAUDE', 'more', null))!;
  assert.equal(kept.switchTo, null);
  assert.equal(kept.req.conversationId, forced.switchTo);
  assert.equal(dms.startFreshNext('no-such-chat'), false);
  dms.dispose();
  core.dispose();
});

await test('turn notes: since-last-here folding, fresh-chat rules', () => {
  const now = Date.now();
  const lines = Array.from({ length: 12 }, (_, i) => ({ seq: i + 1, memberId: 'm', at: now - (12 - i) * 60_000, place: 'DM "x"', text: `thing ${i + 1}` }));
  const s = sinceLastHere(lines, now)!;
  assert.ok(s.startsWith('Since you were last in this chat, elsewhere you:'));
  assert.ok(s.includes('…and 4 earlier things'));
  assert.ok(s.includes('thing 12') && !s.includes('thing 4 '));
  assert.equal(sinceLastHere([]), null);
  const card = defaultFreshCard();
  assert.equal(shouldStartFresh(card, 'dm', 61 * 60_000, 50_000), true);
  assert.equal(shouldStartFresh(card, 'dm', 30 * 60_000, 50_000), false);
  assert.equal(shouldStartFresh(card, 'dm', 61 * 60_000, 5_000), false);
  assert.equal(shouldStartFresh({ ...card, mode: 'continue' }, 'dm', 1e9, 1e9), false);
  assert.equal(shouldStartFresh({ ...card, hardLimitTokens: 100_000 }, 'dm', 0, 120_000), true);
  assert.equal(shouldStartFresh(card, 'task', 1e9, 1e9), false);
});

for (const r of results) console.log(r);
fs.rmSync(TMP, { recursive: true, force: true });
const failed = results.length - passed;
console.log(failed ? `${failed} failed, ${passed} passed` : `all passed · ${passed} checks`);
process.exit(failed ? 1 : 0);
