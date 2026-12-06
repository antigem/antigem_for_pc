// Offline tests for team_mcp (src/core/teams/mcp.ts) and team_note (growth/notes.ts, growth/growth.ts, growth/text.ts):
// who is calling (entry token, `me`, OpenCode's `_meta`), the refusals, team_info and every team_note target with its
// caps, journal rows and redaction. Everything happens in a temp folder; the server is called directly and once through
// a real McpHost on a random high port.
//   npx esbuild dev/test-teams-mcp.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-mcp.mjs && node dist/test-teams-mcp.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { NewMember, TeamSession, TeamTask } from '../shared/teams';
import { McpHost, type McpResult, type McpServerDef } from '../src/core/mcp/server';
import * as GrowthText from '../src/core/teams/growth/text';
import { INSTRUCTIONS, redact, teamMcp, tokenUrl } from '../src/core/teams/mcp';
import { TeamCore } from '../src/core/teams/TeamCore';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-mcp-test-'));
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

const nm = (name: string, agent: string, role = '', about = '', soul = ''): NewMember => ({
  name,
  agent,
  role,
  about,
  model: '',
  effort: '',
  soul,
  access: 'edit',
  folder: null,
  look: { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' },
  workModel: '',
  workEffort: '',
});
const session = (id: string, memberId: string, agent: string, nativeChatId: string, place: string, extra: Partial<TeamSession> = {}): TeamSession => ({
  id,
  memberId,
  agent,
  nativeChatId,
  place,
  chatId: null,
  taskId: null,
  title: id,
  listed: false,
  setupHash: '',
  contextTokens: 0,
  lastLifeSeq: 0,
  lastLineSeq: 0,
  freshFrom: null,
  freshCount: 0,
  archived: false,
  createdAt: Date.now(),
  lastTurnAt: 0,
  ...extra,
});
const task = (id: string, num: number, title: string, owner: string, status: string): TeamTask => {
  const now = Date.now();
  return {
    id,
    num,
    title,
    brief: title,
    doneWhen: null,
    owner,
    team: null,
    requester: 'user',
    requesterSession: null,
    cardChat: null,
    cardSeq: null,
    parent: null,
    rootId: id,
    depth: 0,
    needs: [],
    reviewer: null,
    status,
    note: '',
    result: '',
    evidence: '',
    question: null,
    sessionId: null,
    attempts: 0,
    rework: 0,
    userWords: null,
    qa: '',
    routineId: null,
    createdAt: now,
    startedAt: null,
    doneAt: null,
    updatedAt: now,
  };
};
const txt = (r: McpResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
const ok = (r: McpResult) => {
  assert.ok(!r.isError, `expected success, got: ${txt(r)}`);
  return txt(r);
};
const err = (r: McpResult) => {
  assert.equal(r.isError, true, `expected a refusal, got: ${txt(r)}`);
  return txt(r);
};

// ------------------------------------------------------------------ the company

const ROOT = path.join(TMP, 'teams');
const core = new TeamCore({ log() {} }, ROOT);
core.start();
// members made in the same millisecond list in (random) folder order: one millisecond apart keeps the roster's order
const nextMs = () => {
  const t = Date.now();
  while (Date.now() === t);
};
const raj = core.createMember(nm('Raj', 'CLAUDE', 'Developer', 'backend', 'You write clean code.'));
nextMs();
const tess = core.createMember(nm('Tess', 'CODEX', 'Tester'));
nextMs();
const ava = core.createMember(nm('Ava', 'OPENCODE'));
nextMs();
const ola = core.createMember(nm('Ola', 'AGY', 'Writer'));
const team = core.createTeam('Core', 'The API', raj.id, [raj.id, tess.id]);
const teamChat = core.db.chats().find((c) => c.teamId === team.id)!;
core.db.putTask(task('t1', 1, 'Write API', raj.id, 'doing'));
core.db.putTask(task('t2', 2, 'Old thing', raj.id, 'done'));
core.db.putTask(task('t3', 3, 'Docs pass', ava.id, 'todo'));
core.db.putSession(session('s_raj', raj.id, 'CLAUDE', 'claude-1', 'dm'));
core.db.putSession(session('s_tess', tess.id, 'CODEX', 'codex-1', 'chat', { chatId: teamChat.id }));
core.db.putSession(session('s_ava', ava.id, 'OPENCODE', 'oc-1', 'task', { taskId: 't3' }));
core.db.putSession(session('s_ola', ola.id, 'AGY', 'agy-1', 'dm'));
core.db.putSession(session('s_idle', raj.id, 'CLAUDE', 'claude-idle', 'dm'));
core.db.putSession(session('s_gone', 'm_gone', 'CLAUDE', 'claude-gone', 'dm'));
for (const s of ['s_raj', 's_tess', 's_ava', 's_ola', 's_gone']) core.db.turnStarted(s);

const def = teamMcp(core);
const bound = async (token: string): Promise<McpServerDef> => {
  const d = await def.resolve!(new URLSearchParams({ s: token }));
  assert.ok(!('status' in d));
  return d as McpServerDef;
};
const tok = (sessionId: string) => core.secret.token(sessionId);
const callAs = async (sessionId: string, name: string, args: Record<string, unknown>): Promise<McpResult> => (await bound(tok(sessionId))).call(name, args, { meta: null });
const asRaj = (name: string, args: Record<string, unknown>) => callAs('s_raj', name, args);
const note = (args: Record<string, unknown>) => asRaj('team_note', args);
const day = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};
const memberFile = (id: string, f: string) => core.files.readMemberFile(id, f);

// ------------------------------------------------------------------ the server

await test('the server: /team, team_mcp, the app instructions, team_info, team_message, team_task, team_note and team_later (each with `me`)', async () => {
  assert.equal(def.path, '/team');
  assert.equal(def.name, 'team_mcp');
  assert.equal(def.instructions, INSTRUCTIONS);
  assert.match(INSTRUCTIONS, /^Your tools as a member of the user's AI company in AntiGem/);
  const list = await def.tools();
  assert.deepEqual(
    list.map((t) => t.name),
    ['team_info', 'team_message', 'team_task', 'team_note', 'team_later'],
  );
  for (const t of list) {
    const props = (t.inputSchema as { properties: Record<string, { description: string }> }).properties;
    assert.equal(props.me.description, 'Your member token, only if your instructions gave you one');
  }
  assert.deepEqual((list[1].inputSchema as { required: string[] }).required, ['to', 'text']);
  assert.deepEqual((list[2].inputSchema as { required: string[] }).required, ['action']);
  assert.deepEqual((list[3].inputSchema as { required: string[] }).required, ['text']);
  assert.equal((list[0].inputSchema as { required?: string[] }).required, undefined);
  // byte for byte the same for every member (a bound server lists the same tools)
  assert.equal(JSON.stringify(await (await bound(tok('s_raj'))).tools()), JSON.stringify(await (await bound(tok('s_tess'))).tools()));
});

await test('tokenUrl: a member entry is /team?s=<token>', () => {
  const t = tok('s_raj');
  const u = tokenUrl((p) => `http://127.0.0.1:5555${p}`, t);
  assert.equal(u, `http://127.0.0.1:5555/team?s=${t}`);
  assert.equal(new URL(u).searchParams.get('s'), t);
});

// ------------------------------------------------------------------ who is calling

await test('caller: the entry token, then `me`, then OpenCode _meta', async () => {
  assert.match(ok(await asRaj('team_info', {})), /^You: Raj · Developer/);
  // Antigravity's shared entry: `me`
  assert.match(ok(await def.call('team_info', { me: tok('s_ola') }, { meta: null })), /^You: Ola · Writer/);
  // OpenCode names its chat in _meta
  assert.match(ok(await def.call('team_info', {}, { meta: { 'ai.opencode/sessionID': 'oc-1' } })), /^You: Ava/);
  // the entry token wins over `me`
  assert.match(ok(await (await bound(tok('s_raj'))).call('team_info', { me: tok('s_ola') }, { meta: null })), /^You: Raj/);
  // a `me` that doesn't verify falls through to _meta
  assert.match(ok(await def.call('team_info', { me: 's_ola.0000' }, { meta: { 'ai.opencode/sessionID': 'oc-1' } })), /^You: Ava/);
});

await test('refusals: no caller, a forged token, an unknown OpenCode chat, a deleted member', async () => {
  const notMember = "Not a team member's chat: these tools only work for AntiGem team members.";
  assert.equal(err(await def.call('team_info', {}, { meta: null })), notMember);
  assert.equal(err(await def.call('team_info', { me: 'nonsense' }, { meta: null })), notMember);
  assert.equal(err(await def.call('team_info', { me: `s_raj.${'0'.repeat(32)}` }, { meta: null })), notMember);
  // a bad entry token is refused even with a good `me` (the entry decides, like the app's path token)
  assert.equal(err(await (await bound('s_raj.bad')).call('team_info', { me: tok('s_ola') }, { meta: null })), notMember);
  assert.equal(err(await (await bound('')).call('team_info', {}, { meta: null })), notMember);
  assert.equal(err(await def.call('team_info', {}, { meta: { 'ai.opencode/sessionID': 'oc-unknown' } })), notMember);
  assert.equal(err(await callAs('s_gone', 'team_info', {})), 'Your member was deleted.');
  assert.equal(err(await asRaj('team_bogus', {})), 'Unknown tool team_bogus.');
});

await test('refusals: not a live turn; the 15 s grace after a turn ends; then refused', async () => {
  const notLive = "Not a team member's turn right now.";
  assert.equal(err(await callAs('s_idle', 'team_info', {})), notLive);
  core.db.turnStarted('s_idle');
  assert.match(ok(await callAs('s_idle', 'team_info', {})), /^You: Raj/);
  core.db.turnEnded('s_idle');
  assert.match(ok(await callAs('s_idle', 'team_info', {})), /^You: Raj/);
  const realNow = Date.now;
  try {
    Date.now = () => realNow() + 14_000;
    assert.match(ok(await callAs('s_idle', 'team_info', {})), /^You: Raj/);
    Date.now = () => realNow() + 16_000;
    assert.equal(err(await callAs('s_idle', 'team_info', {})), notLive);
    assert.equal(err(await callAs('s_idle', 'team_note', { text: 'x y' })), notLive);
  } finally {
    Date.now = realNow;
  }
});

// ------------------------------------------------------------------ team_info

await test('team_info: the roster, my teams, chats and open tasks', async () => {
  core.working.set(tess.id, 'answering you in a DM');
  const t = ok(await asRaj('team_info', {}));
  core.working.delete(tess.id);
  assert.equal(
    t,
    [
      'You: Raj · Developer',
      'Your teams: Core',
      '',
      'Colleagues:',
      '- Tess · Tester · answering you in a DM',
      '- Ava · free',
      '- Ola · Writer · free',
      '',
      'Your chats: Core',
      '',
      'Your open tasks:',
      '- #1 Write API · doing',
    ].join('\n'),
  );
  const a = ok(await callAs('s_ava', 'team_info', {}));
  assert.match(a, /Your teams: none yet/);
  assert.match(a, /Your open tasks:\n- #3 Docs pass · to do$/);
  assert.doesNotMatch(a, /Your chats/);
  const o = ok(await callAs('s_ola', 'team_info', {}));
  assert.match(o, /Your open tasks: none\.$/);
});

await test('team_info about=: a colleague (case-insensitive), a team, an unknown name', async () => {
  core.files.writeMemberFile(raj.id, 'PEOPLE.md', '## Tess\n- 2026-12-01 · wants tests first\n- 2026-12-02 · strict on auth\n');
  assert.equal(
    ok(await asRaj('team_info', { about: 'tess' })),
    ['Tess · Tester', 'Agent: Codex', 'Now: free', 'Teams: Core', 'Your notes: 2026-12-01 · wants tests first 2026-12-02 · strict on auth'].join('\n'),
  );
  assert.equal(ok(await asRaj('team_info', { about: 'Raj' })), ['Raj · Developer', 'backend', 'Agent: Claude Code', 'Now: free', 'Teams: Core'].join('\n'));
  assert.equal(ok(await asRaj('team_info', { about: ' CORE ' })), ['Core', 'The API', 'Lead: Raj', 'Members: Raj, Tess'].join('\n'));
  assert.equal(ok(await asRaj('team_info', { about: 'Zed' })), 'Nobody and no team is called "Zed". Colleagues: Tess, Ava, Ola.');
  // roster shows my notes next to the colleague
  assert.match(ok(await asRaj('team_info', {})), /- Tess · Tester · free\n {2}Your notes: 2026-12-01 · wants tests first/);
  core.files.writeMemberFile(raj.id, 'PEOPLE.md', '');
});

await test('team_info alone in the company: Colleagues: none yet.', async () => {
  const c2 = new TeamCore({ log() {} }, path.join(TMP, 'solo'));
  c2.start();
  const m = c2.createMember(nm('Solo', 'CLAUDE'));
  c2.db.putSession(session('s1', m.id, 'CLAUDE', 'n1', 'dm'));
  c2.db.turnStarted('s1');
  const d = (await teamMcp(c2).resolve!(new URLSearchParams({ s: c2.secret.token('s1') }))) as McpServerDef;
  assert.equal(ok(await d.call('team_info', {}, { meta: null })), 'You: Solo\nYour teams: none yet\n\nColleagues: none yet.\n\nYour open tasks: none.');
  assert.equal(ok(await d.call('team_info', { about: 'x' }, { meta: null })), 'Nobody and no team is called "x". Colleagues: none yet.');
  c2.dispose();
});

// ------------------------------------------------------------------ team_note

await test('team_note memory: about=me (default), my own name, the journal and the activity line', async () => {
  assert.equal(ok(await note({ text: '  The   repo uses pnpm  ' })), 'Saved.');
  assert.equal(ok(await note({ about: 'Me', text: 'deploy via make' })), 'Saved.');
  assert.equal(ok(await note({ about: '@raj', text: 'my own name means memory' })), 'Saved.');
  assert.equal(memberFile(raj.id, 'MEMORY.md'), `- ${day()} · The repo uses pnpm\n- ${day()} · deploy via make\n- ${day()} · my own name means memory\n`);
  const g = core.db.growthOf(raj.id)[0];
  assert.equal(g.file, 'MEMORY.md');
  assert.equal(g.op, 'add');
  assert.equal(g.before, null);
  assert.equal(g.after, `- ${day()} · my own name means memory`);
  assert.equal(g.because, 'in a DM with the user');
  assert.ok(core.db.activity(5).some((a) => a.text === `Raj noted about memory: ${day()} · my own name means memory`));
});

await test('team_note memory caps: 120 lines or 8,000 chars', async () => {
  const full = 'Your memory is full. Save it under a topic word instead, or forget an old line.';
  core.files.writeMemberFile(tess.id, 'MEMORY.md', `# Memory\n${Array.from({ length: 120 }, (_, i) => `- line ${i}`).join('\n')}\n`);
  assert.equal(err(await callAs('s_tess', 'team_note', { text: 'one more' })), full);
  core.files.writeMemberFile(tess.id, 'MEMORY.md', `- ${'x'.repeat(8_001)}\n`);
  assert.equal(err(await callAs('s_tess', 'team_note', { text: 'one more' })), full);
  core.files.writeMemberFile(tess.id, 'MEMORY.md', `${Array.from({ length: 119 }, (_, i) => `- line ${i}`).join('\n')}\n`);
  assert.equal(ok(await callAs('s_tess', 'team_note', { text: 'one more' })), 'Saved.');
  // Tess works in the Core team chat
  assert.equal(core.db.growthOf(tess.id)[0].because, 'in "Core"');
  core.files.writeMemberFile(tess.id, 'MEMORY.md', '');
});

await test('team_note lesson: SELF.md, journal, activity; duplicate, soul, full, ask-first', async () => {
  assert.equal(ok(await note({ about: 'lesson', text: 'Run the tests before saying done.' })), 'Saved.');
  assert.equal(memberFile(raj.id, 'SELF.md'), '- Run the tests before saying done.\n');
  const g = core.db.growthOf(raj.id)[0];
  assert.deepEqual([g.file, g.op, g.after, g.because], ['SELF.md', 'add', '- Run the tests before saying done.', 'in a DM with the user']);
  assert.ok(core.db.activity(5).some((a) => a.text === 'Raj learned: Run the tests before saying done.'));
  // the same lesson again (any case): fine, nothing written
  assert.equal(ok(await note({ about: 'Lessons', text: 'run the tests before saying DONE.' })), 'You already have that lesson.');
  // already in SOUL.md ("You write clean code.")
  assert.equal(ok(await note({ about: 'self', text: 'You write clean code.' })), 'That is already in your soul.');
  assert.equal(GrowthText.lineCount(memberFile(raj.id, 'SELF.md')), 1);
  // Ava works on task #3
  assert.equal(ok(await callAs('s_ava', 'team_note', { about: 'lesson', text: 'Ask before big rewrites' })), 'Saved.');
  assert.equal(core.db.growthOf(ava.id)[0].because, 'on task #3 "Docs pass"');
  // full: 40 lines
  core.files.writeMemberFile(ola.id, 'SELF.md', `${Array.from({ length: 40 }, (_, i) => `- lesson ${i}`).join('\n')}\n`);
  assert.equal(
    err(await callAs('s_ola', 'team_note', { about: 'lesson', text: 'one more lesson' })),
    'Your lessons are full (40 lines). Forget one first: team_note action=forget about=lesson text=<words of it>.',
  );
  // full: 3,000 chars
  core.files.writeMemberFile(ola.id, 'SELF.md', `- ${'y'.repeat(2_990)}\n`);
  assert.match(err(await callAs('s_ola', 'team_note', { about: 'lesson', text: 'one more lesson' })), /^Your lessons are full/);
  core.files.writeMemberFile(ola.id, 'SELF.md', '');
  // "ask me before changing Self": a quiet Needs-you item, nothing written yet (test-teams-growth.ts answers it)
  core.updateMember({ ...core.member(ola.id)!, askBeforeSelf: true });
  const before = core.db.growthOf(ola.id).length;
  assert.equal(ok(await callAs('s_ola', 'team_note', { about: 'lesson', text: 'a lesson' })), 'Saved for the user to approve (they see your lessons first).');
  assert.equal(memberFile(ola.id, 'SELF.md'), '');
  assert.equal(core.db.growthOf(ola.id).length, before);
  const waiting = core.db.openNeeds().find((n) => n.kind === 'lesson' && n.memberId === ola.id)!;
  assert.deepEqual([waiting.level, JSON.parse(waiting.payload).text], [1, 'a lesson']);
  core.db.resolveNeed(waiting.id);
  core.updateMember({ ...core.member(ola.id)!, askBeforeSelf: false });
});

await test('team_note about a colleague: PEOPLE.md section, journal PEOPLE.md#Name, caps, forget', async () => {
  assert.equal(ok(await note({ about: 'tess', text: 'wants tests first' })), 'Saved.');
  assert.equal(ok(await note({ about: '@Ola', text: 'writes the docs' })), 'Saved.');
  assert.equal(ok(await note({ about: 'Tess', text: 'strict on auth' })), 'Saved.');
  assert.equal(memberFile(raj.id, 'PEOPLE.md'), `## Tess\n- ${day()} · wants tests first\n- ${day()} · strict on auth\n\n## Ola\n- ${day()} · writes the docs\n`);
  const g = core.db.growthOf(raj.id)[0];
  assert.deepEqual([g.file, g.op, g.after], ['PEOPLE.md#Tess', 'add', `- ${day()} · strict on auth`]);
  assert.ok(core.db.activity(5).some((a) => a.text === 'Raj noted about Tess: strict on auth'));
  assert.match(ok(await asRaj('team_info', { about: 'Tess' })), /Your notes: .*wants tests first .*strict on auth/);
  // two lines match "s"… → more words please
  assert.equal(
    err(await note({ action: 'forget', about: 'Tess', text: 'st' })),
    `2 lines match; give more words:\n- ${day()} · wants tests first\n- ${day()} · strict on auth`,
  );
  assert.equal(err(await note({ action: 'forget', about: 'Tess', text: 'writes the docs' })), 'No line of yours there contains "writes the docs".');
  assert.equal(ok(await note({ action: 'forget', about: 'Tess', text: 'AUTH' })), 'Forgotten.');
  const f = core.db.growthOf(raj.id)[0];
  assert.deepEqual([f.file, f.op, f.before, f.after, f.because], ['PEOPLE.md#Tess', 'forget', `- ${day()} · strict on auth`, null, 'forgotten by Raj']);
  // the last line of a section takes the section with it
  assert.equal(ok(await note({ action: 'forget', about: 'ola', text: 'docs' })), 'Forgotten.');
  assert.equal(memberFile(raj.id, 'PEOPLE.md'), `## Tess\n- ${day()} · wants tests first\n`);
  // 12 notes about one person
  for (let i = 1; i < 12; i++) ok(await note({ about: 'Tess', text: `note ${i}` }));
  assert.equal(err(await note({ about: 'Tess', text: 'note 12' })), 'You have 12 notes about Tess. Forget one first.');
  // 6,000 chars of notes about people
  core.files.writeMemberFile(tess.id, 'PEOPLE.md', `## Ava\n- ${'z'.repeat(6_000)}\n`);
  assert.equal(err(await callAs('s_tess', 'team_note', { about: 'Raj', text: 'quick' })), 'Your notes about people are full. Forget an old one first.');
  core.files.writeMemberFile(tess.id, 'PEOPLE.md', '');
});

await test('team_note about=you: YOU.md "added by", forget only my own lines', async () => {
  assert.equal(ok(await note({ about: 'you', text: 'prefers short answers' })), 'Saved.');
  assert.equal(ok(await callAs('s_tess', 'team_note', { about: 'user', text: 'prefers dark themes' })), 'Saved.');
  assert.equal(core.files.readYou(), `- prefers short answers (added by Raj, ${day()})\n- prefers dark themes (added by Tess, ${day()})\n`);
  const g = core.db.growthOf(tess.id)[0];
  assert.deepEqual([g.file, g.op, g.after], ['YOU.md', 'add', `- prefers dark themes (added by Tess, ${day()})`]);
  assert.ok(core.db.activity(5).some((a) => a.text.startsWith('Tess noted about about you: prefers dark themes (added by Tess')));
  // Raj can't forget Tess's line
  assert.equal(err(await note({ action: 'forget', about: 'you', text: 'dark themes' })), 'No line of yours there contains "dark themes".');
  // "prefers" is in both; only Raj's counts
  assert.equal(ok(await note({ action: 'forget', about: 'you', text: 'prefers' })), 'Forgotten.');
  assert.equal(core.files.readYou(), `- prefers dark themes (added by Tess, ${day()})\n`);
  const f = core.db.growthOf(raj.id)[0];
  assert.deepEqual([f.file, f.op, f.before, f.because], ['YOU.md', 'forget', `- prefers short answers (added by Raj, ${day()})`, 'forgotten by Raj']);
});

await test('team_note topic words: notes/<topic>.md with a heading; names can never leave notes/', async () => {
  assert.equal(ok(await note({ about: 'Deploy Steps!', text: 'build, then push the tag' })), 'Saved.');
  assert.equal(memberFile(raj.id, 'notes/deploysteps.md'), `# deploysteps\n- ${day()} · build, then push the tag\n`);
  assert.equal(ok(await note({ about: 'deploysteps', text: 'then announce' })), 'Saved.');
  assert.equal(memberFile(raj.id, 'notes/deploysteps.md'), `# deploysteps\n- ${day()} · build, then push the tag\n- ${day()} · then announce\n`);
  const g = core.db.growthOf(raj.id)[0];
  assert.deepEqual([g.file, g.op], ['notes/deploysteps.md', 'add']);
  assert.ok(core.db.activity(5).some((a) => a.text === `Raj noted about topic deploysteps: ${day()} · then announce`));
  ok(await note({ about: 'Café_api-2', text: 'unicode topic' }));
  assert.ok(fs.existsSync(path.join(core.files.memberDir(raj.id), 'notes', 'café_api-2.md')));
  ok(await note({ about: 'x'.repeat(60), text: 'long topic' }));
  assert.ok(fs.existsSync(path.join(core.files.memberDir(raj.id), 'notes', `${'x'.repeat(40)}.md`)));
  // path escapes
  ok(await note({ about: '../../../evil', text: 'escape 1' }));
  ok(await note({ about: '..\\..\\x/../y', text: 'escape 2' }));
  ok(await note({ about: '/etc/passwd', text: 'escape 3' }));
  const notes = fs.readdirSync(path.join(core.files.memberDir(raj.id), 'notes')).sort();
  assert.deepEqual(notes, ['café_api-2.md', 'deploysteps.md', 'etcpasswd.md', 'evil.md', 'xy.md', `${'x'.repeat(40)}.md`].sort());
  assert.ok(!fs.existsSync(path.join(TMP, 'evil.md')) && !fs.existsSync(path.join(ROOT, 'evil.md')) && !fs.existsSync(path.join(ROOT, 'members', 'evil.md')));
  const aboutMsg = "about must be me, lesson, you, team, a colleague's name or a topic word.";
  assert.equal(err(await note({ about: '../..', text: 'nothing left' })), aboutMsg);
  assert.equal(err(await note({ about: '!!!', text: 'nothing left' })), aboutMsg);
  // forget in a topic
  assert.equal(ok(await note({ action: 'forget', about: 'deploysteps', text: 'announce' })), 'Forgotten.');
  assert.equal(memberFile(raj.id, 'notes/deploysteps.md'), `# deploysteps\n- ${day()} · build, then push the tag\n`);
  assert.equal(core.db.growthOf(raj.id)[0].file, 'notes/deploysteps.md');
});

await test('team_note about=team: a lead suggests (one open per team), others are told who leads; team rules are the user\'s', async () => {
  assert.equal(ok(await note({ about: 'team', text: 'always add tests' })), "Suggested to the user. It goes into Core's team notes if they accept.");
  assert.equal(err(await note({ about: 'team', text: 'and docs' })), 'Your earlier suggestion for Core still waits for the user.');
  assert.equal(err(await callAs('s_tess', 'team_note', { about: 'team', text: 'mine' })), "Only a team's lead can suggest team rules. Suggest it to Raj with team_message.");
  assert.equal(err(await callAs('s_ava', 'team_note', { about: 'team', text: 'mine' })), "Only a team's lead can suggest team rules.");
  assert.equal(core.files.readTeamNotes(team.id), '', 'nothing written before the user accepts');
  for (const n of core.db.openNeeds()) if (n.kind === 'rule') core.db.resolveNeed(n.id);
  assert.equal(err(await note({ action: 'forget', about: 'TEAM', text: 'tests' })), 'Team rules are changed by the user on the team page.');
});

await test('team_note: secrets are removed, spaces folded, 600 chars at most; bad input', async () => {
  ok(
    await note({
      about: 'secrets',
      text: 'key sk-abcdefghijklmnopqrstu gh ghp_abcdefghijklmnopqrstuvwxyz aws AKIAABCDEFGHIJKLMNOP\npassword: hunter2 card 4111 1111 1111 1111 jwt eyJhbGciOiJIUzI1.eyJzdWIiOiIxMjM0.SflKxwRJSMeKKF2QT4',
    }),
  );
  const saved = memberFile(raj.id, 'notes/secrets.md').split('\n')[1];
  assert.equal(
    saved,
    `- ${day()} · key [secret removed] gh [secret removed] aws [secret removed] [secret removed] card [secret removed] jwt [secret removed]`,
  );
  ok(await note({ about: 'long', text: 'w'.repeat(1_000) }));
  assert.equal(memberFile(raj.id, 'notes/long.md').split('\n')[1], `- ${day()} · ${'w'.repeat(600)}`);
  assert.equal(err(await note({ text: '   ' })), 'text is empty.');
  assert.equal(err(await note({})), 'text is empty.');
  assert.equal(err(await note({ action: 'remove', text: 'x' })), 'action must be add, forget or search.');
  assert.equal(err(await note({ action: 'forget', text: 'nothing like this' })), 'No line of yours there contains "nothing like this".');
  assert.equal(redact('API_KEY = abc'), '[secret removed]');
  assert.equal(redact('nothing here'), 'nothing here');
});

await test('team_note search: memory, lessons, people and topic notes; not other members\'', async () => {
  const s = ok(await note({ action: 'search', text: 'tests pnpm' }));
  assert.ok(s.includes(`MEMORY.md: - ${day()} · The repo uses pnpm`), s);
  assert.ok(s.includes('SELF.md: - Run the tests before saying done.'), s);
  assert.ok(s.includes(`PEOPLE.md: - ${day()} · wants tests first`), s);
  assert.ok(!s.includes('Ask before big rewrites'));
  assert.ok(ok(await note({ action: 'search', text: 'TAG' })).includes(`deploysteps.md: - ${day()} · build, then push the tag`));
  assert.equal(ok(await note({ action: 'search', text: 'zebra' })), 'Nothing found.');
  assert.equal(ok(await note({ action: 'search', text: 'a b' })), 'Give some words to look for.');
  assert.equal(ok(await note({ action: 'search', text: '' })), 'Give some words to look for.');
  // at most 20 hits
  assert.equal(ok(await note({ action: 'search', text: 'note' })).split('\n').length, 11);
  for (let i = 0; i < 30; i++) core.files.writeMemberFile(raj.id, `notes/many${i}.md`, '- needle\n');
  assert.equal(ok(await note({ action: 'search', text: 'needle' })).split('\n').length, 20);
  // searching saves nothing and is not journaled
  const n = core.db.growthOf(raj.id).length;
  ok(await note({ action: 'search', text: 'needle' }));
  assert.equal(core.db.growthOf(raj.id).length, n);
});

await test('every team_note write is journaled (Growth tab rows)', () => {
  const files = new Set(core.db.growthOf(raj.id, 500).map((g) => g.file));
  for (const f of ['MEMORY.md', 'SELF.md', 'PEOPLE.md#Tess', 'PEOPLE.md#Ola', 'YOU.md', 'notes/deploysteps.md', 'notes/secrets.md']) assert.ok(files.has(f), f);
  assert.ok(core.db.lastGrewId(raj.id) > 0);
});

// ------------------------------------------------------------------ GrowthText

await test('GrowthText: line edits, corrections, stats line, clip', () => {
  assert.equal(GrowthText.appendLine('', '- a'), '- a\n');
  assert.equal(GrowthText.appendLine('# T\n\n\n', '- a'), '# T\n- a\n');
  assert.equal(GrowthText.addUnder('', 'Raj', '- x'), '## Raj\n- x\n');
  assert.equal(GrowthText.addUnder('## Raj\n- x\n\n## Ola\n- y\n', 'raj', '- z'), '## Raj\n- x\n- z\n\n## Ola\n- y\n');
  assert.equal(GrowthText.addUnder('## Raj\n- x\n', 'Ola', '- y'), '## Raj\n- x\n\n## Ola\n- y\n');
  assert.equal(GrowthText.removeLine('## Raj\n- x\n\n## Ola\n- y\n', '- x', 'Raj'), '## Ola\n- y\n');
  assert.equal(GrowthText.removeLine('## Raj\n- x\n', '- y', 'Raj'), null);
  assert.equal(GrowthText.removeLine('- a\n- b\n', '- a'), '- b\n');
  assert.equal(GrowthText.removeLine('- a\n', '- a'), '');
  assert.deepEqual(GrowthText.matching('# H\n- Apple\n- pear\n', 'APP'), ['- Apple']);
  assert.deepEqual(GrowthText.matching('- a\n', '  '), []);
  assert.equal(GrowthText.mergeBack('- a\n', '## X\n- a\n- b\n'), '- a\n- b\n');
  assert.equal(GrowthText.lineCount('# H\n\n- a\n- b\n'), 2);
  assert.equal(GrowthText.clip('  a   b  ', 10), 'a b');
  assert.equal(GrowthText.clip('abcdefghij', 5), 'abcd…');
  assert.ok(GrowthText.isCorrection('No, that is wrong'));
  assert.ok(GrowthText.isCorrection('> don’t do that'));
  assert.ok(GrowthText.isCorrection('You forgot the tests'));
  assert.ok(!GrowthText.isCorrection('No problem, thanks'));
  assert.ok(!GrowthText.isCorrection('Nothing to add'));
  assert.equal(GrowthText.feedbackBlock([]), null);
  assert.match(GrowthText.feedbackBlock(['one'])!, /^Feedback since your last turn:\n- one\nIf one of these is a lasting lesson/);
  assert.equal(GrowthText.statsLine(0, null, 0, 0, 0, 0), null);
  assert.equal(GrowthText.statsLine(7, new Date(2026, 11, 3).getTime(), 5, 1, 0, 0), 'worked together 7× · last 3 Dec · your reviews of them: 5 pass, 1 issues');
});

// ------------------------------------------------------------------ through a real MCP host

await test('through McpHost: X-Device-Id, initialize, tools/list, a member entry, OpenCode _meta, unknown tool', async () => {
  const port = 18_000 + Math.floor(Math.random() * 10_000);
  const host = new McpHost({ port, deviceId: 'test-device', log: () => undefined });
  host.register(teamMcp(core));
  assert.equal(await host.start(), true);
  try {
    const rpc = async (url: string, body: unknown, device = 'test-device') => {
      const r = await fetch(url, { method: 'POST', headers: { 'X-Device-Id': device, 'content-type': 'application/json' }, body: JSON.stringify(body) });
      return { status: r.status, json: (await r.json()) as any };
    };
    const entry = tokenUrl((p) => host.url(p), tok('s_raj'));
    assert.equal((await rpc(entry, { jsonrpc: '2.0', id: 1, method: 'tools/list' }, 'wrong')).status, 401);
    const init = await rpc(entry, { jsonrpc: '2.0', id: 1, method: 'initialize', params: {} });
    assert.equal(init.json.result.serverInfo.name, 'team_mcp');
    assert.equal(init.json.result.instructions, INSTRUCTIONS);
    const list = await rpc(host.url('/team'), { jsonrpc: '2.0', id: 2, method: 'tools/list' });
    assert.deepEqual(
      list.json.result.tools.map((t: { name: string }) => t.name),
      ['team_info', 'team_message', 'team_task', 'team_note', 'team_later'],
    );
    const info = await rpc(entry, { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'team_info', arguments: {} } });
    assert.match(info.json.result.content[0].text, /^You: Raj · Developer/);
    const oc = await rpc(host.url('/team'), {
      jsonrpc: '2.0',
      id: 4,
      method: 'tools/call',
      params: { name: 'team_info', arguments: {}, _meta: { 'ai.opencode/sessionID': 'oc-1' } },
    });
    assert.match(oc.json.result.content[0].text, /^You: Ava/);
    const none = await rpc(host.url('/team'), { jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'team_info', arguments: {} } });
    assert.equal(none.json.result.isError, true);
    const noted = await rpc(entry, { jsonrpc: '2.0', id: 6, method: 'tools/call', params: { name: 'team_note', arguments: { about: 'http', text: 'over the wire' } } });
    assert.equal(noted.json.result.content[0].text, 'Saved.');
    assert.equal(memberFile(raj.id, 'notes/http.md'), `# http\n- ${day()} · over the wire\n`);
    const later = await rpc(entry, { jsonrpc: '2.0', id: 7, method: 'tools/call', params: { name: 'team_later', arguments: { when: 'every day 9:00', instructions: 'x' } } });
    assert.match(later.json.result.content[0].text, /^Suggested to the user\. Nothing is scheduled unless they accept it/);
    assert.ok(core.db.openNeeds().some((n) => n.kind === 'routine' && n.memberId === raj.id));
    const unknown = await rpc(entry, { jsonrpc: '2.0', id: 8, method: 'tools/call', params: { name: 'team_bogus', arguments: {} } });
    assert.equal(unknown.json.error.code, -32601);
  } finally {
    host.stop();
  }
});

core.dispose();
for (const r of results) console.log(r);
fs.rmSync(TMP, { recursive: true, force: true });
const failed = results.length - passed;
console.log(failed ? `${failed} failed, ${passed} passed` : `all passed · ${passed} checks`);
process.exit(failed ? 1 : 0);
