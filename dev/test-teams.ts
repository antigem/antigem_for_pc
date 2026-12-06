// Offline tests for the Teams core (src/core/teams): the JSON store that stands in for the app's teams.db, the files
// (member.json / team.json / company.json in the phone's layout), TeamCore's members / teams / company actions, and a
// second window seeing the first one's changes. Everything happens in a temp folder (ANTIGEM_TEAMS_DIR).
//   npx esbuild dev/test-teams.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams.mjs && node dist/test-teams.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { normalizeCompany, normalizeMember, type NewMember } from '../shared/teams';
import { cleanName, TeamCore } from '../src/core/teams/TeamCore';
import { TeamFiles } from '../src/core/teams/store/teamFiles';
import { TeamsStore } from '../src/core/teams/store/teamsStore';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-test-'));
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
const root = (n: string) => path.join(TMP, n);
const nm = (over: Partial<NewMember> = {}): NewMember => ({
  name: 'Raj',
  agent: 'CLAUDE',
  role: 'Developer',
  about: 'backend',
  model: 'claude-haiku-4-5',
  effort: '',
  soul: 'You write clean code.',
  access: 'edit',
  folder: null,
  look: { kind: 'pet', pet: 'KITSU', colorSet: 1, packId: null, emoji: '', color: '' },
  workModel: '',
  workEffort: '',
  ...over,
});
const quiet = { log: () => {} };

await test('a phone member.json reads with the app defaults; unknown keys are dropped', () => {
  const m = normalizeMember({ id: 'm_1', name: 'Lin', agent: 'CODEX', look: { pet: 'FROST' }, someFutureKey: 1 });
  assert.ok(m);
  assert.equal(m.access, 'edit');
  assert.equal(m.notify, 'smart');
  assert.equal(m.growth, true);
  assert.deepEqual(m.talk, { model: '', effort: '' });
  assert.equal(m.work, null);
  assert.equal(m.look.kind, 'pet');
  assert.equal(m.look.pet, 'FROST');
  assert.equal((m as unknown as Record<string, unknown>).someFutureKey, undefined);
  assert.equal(normalizeMember({ name: 'x' }), null);
  const c = normalizeCompany({ quiet: { from: '22:00' }, fresh: { CLAUDE: { mode: 'continue' } } });
  assert.equal(c.workingAtOnce, 2);
  assert.equal(c.quiet.from, '22:00');
  assert.equal(c.quiet.to, '07:00');
  assert.equal(c.fresh.CLAUDE.mode, 'continue');
  assert.equal(c.fresh.CLAUDE.keepLines, 10);
});

await test('names: one word, letters / digits / - / _', () => {
  assert.equal(cleanName('  Raj Kumar '), 'Raj');
  assert.equal(cleanName('Dr.Who!'), 'DrWho');
  assert.equal(cleanName('Ölaf_2'), 'Ölaf_2');
  assert.equal(cleanName('x'.repeat(40)).length, 24);
});

await test('create, update, pause and delete a member (files in the phone layout)', () => {
  const core = new TeamCore(quiet, root('a'));
  core.start();
  const m = core.createMember(nm());
  assert.match(m.id, /^m_[0-9a-f]{10}$/);
  const dir = path.join(root('a'), 'members', m.id);
  const raw = JSON.parse(fs.readFileSync(path.join(dir, 'member.json'), 'utf8'));
  assert.equal(raw.name, 'Raj');
  assert.equal(raw.agent, 'CLAUDE');
  assert.equal('reportsTo' in raw, false, 'nulls are left out like the app (explicitNulls = false)');
  assert.equal(fs.readFileSync(path.join(dir, 'SOUL.md'), 'utf8'), 'You write clean code.\n');
  assert.throws(() => core.createMember(nm({ name: 'raj' })), /already a member called raj/);
  assert.throws(() => core.createMember(nm({ name: '  ' })), /one-word name/);
  assert.throws(() => core.createMember(nm({ name: 'Dee', agent: 'LOCAL' })), /can't run team members/);
  core.updateMember({ ...m, role: 'Lead' }, 'New soul');
  assert.equal(core.member('RAJ')?.role, 'Lead');
  assert.equal(core.readFile(m.id, 'SOUL.md'), 'New soul\n');
  core.setMemberPaused(m.id, true);
  assert.equal(core.isPaused(core.member(m.id)!), true);
  assert.throws(() => core.writeFile(m.id, '../../evil.md', 'x'), /Not a member file/);
  core.writeFile(m.id, 'MEMORY.md', '- likes tea\n');
  assert.equal(core.memberDetail(m.id).files['MEMORY.md'], '- likes tea\n');
  core.deleteMember(m.id);
  assert.equal(core.member(m.id), null);
  assert.equal(fs.existsSync(dir), false);
  const feed = core.snapshot().activity.map((a) => a.text);
  assert.deepEqual(feed.slice(0, 3), ['Raj left', 'Raj was paused', 'Raj joined']);
  core.dispose();
});

await test('teams: members join, the team chat follows the lead, delete leaves members', () => {
  const core = new TeamCore(quiet, root('b'));
  core.start();
  const raj = core.createMember(nm());
  const lin = core.createMember(nm({ name: 'Lin', agent: 'CODEX' }));
  const t = core.createTeam('Backend', 'APIs', lin.id, [raj.id, lin.id, 'm_gone']);
  assert.deepEqual(t.members, [lin.id, raj.id]);
  assert.deepEqual(core.member(raj.id)?.teams, [t.id]);
  const chat = core.db.chats().find((c) => c.teamId === t.id);
  assert.equal(chat?.kind, 'team');
  assert.equal(chat?.hostId, lin.id);
  assert.deepEqual(chat?.memberIds, [lin.id, raj.id]);
  assert.throws(() => core.createTeam('backend', '', null, []), /already a team/);
  core.updateTeam({ ...core.teams[0], members: [raj.id], lead: raj.id, name: 'Core' });
  assert.deepEqual(core.member(lin.id)?.teams, []);
  assert.equal(core.db.chats()[0].title, 'Core');
  assert.equal(core.db.chats()[0].hostId, raj.id);
  core.setTeamPaused(t.id, true);
  assert.equal(core.isPaused(core.member(raj.id)!), true);
  assert.equal(core.isPaused(core.member(lin.id)!), false);
  core.setPausedAll(true);
  assert.equal(core.isPaused(core.member(lin.id)!), true);
  assert.equal(core.files.readCompany().paused, true);
  core.deleteMember(raj.id);
  assert.deepEqual(core.teams[0].members, [], 'a deleted member leaves its teams');
  assert.equal(core.teams[0].lead ?? null, null);
  core.deleteTeam(t.id);
  assert.equal(core.teams.length, 0);
  assert.equal(core.db.chats().length, 0);
  assert.equal(core.member(lin.id)?.name, 'Lin');
  core.dispose();
});

await test('store: lines, seq across chats, unread, reactions, life, letters, needs, growth, routines', () => {
  const db = new TeamsStore(root('c'));
  const now = Date.now();
  const chat = { id: 'c_1', kind: 'group', title: 'G', memberIds: ['m_a'], hostId: 'm_a', teamId: null, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: now, updatedAt: now };
  db.putChat(chat);
  db.putChat({ ...chat, id: 'c_2' });
  const s1 = db.addLine({ chatId: 'c_1', speaker: 'user', text: 'hi', mentions: [], level: 2, createdAt: now });
  const s2 = db.addLine({ chatId: 'c_2', speaker: 'm_a', text: 'yo', mentions: [], level: 1, createdAt: now });
  const s3 = db.addLine({ chatId: 'c_1', speaker: 'm_a', text: 'hello', mentions: [], level: 1, createdAt: now });
  assert.deepEqual([s1, s2, s3], [1, 2, 3], 'one counter for every chat, like AUTOINCREMENT');
  assert.equal(db.lastLineSeq('c_1'), 3);
  assert.equal(db.unreadFor('c_1', 0), 1, "the user's own line is not unread");
  assert.deepEqual(db.lines('c_1', 0, 1).map((l) => l.text), ['hello']);
  db.setReaction(3, 'up');
  db.updateLineText(2, 'yo!', 0);
  assert.equal(db.line(3)?.reactions, 'up');
  assert.equal(db.line(2)?.text, 'yo!');
  assert.equal(db.line(2)?.level, 0);
  assert.equal(db.lines('c_1').length, 2);
  db.deleteChat('c_2');
  assert.equal(db.line(2), null);
  assert.equal(db.addLife('m_a', 'DM', 'talked', 's_1'), 1);
  db.addLife('m_a', 'team chat', 'answered', 's_2');
  assert.deepEqual(db.lifeSince('m_a', 0, 50, 's_1').map((l) => l.text), ['answered']);
  assert.equal(db.lastLifeSeq('m_a'), 2);
  db.addLetter({ id: 'l1', to: 'm_a', kind: 'message', from: 'user', text: 'do x', priority: 5, createdAt: now });
  db.addLetter({ id: 'l2', to: 'm_b', kind: 'message', from: 'user', text: 'do y', priority: 5, createdAt: now + 1 });
  db.markDelivered(['l1']);
  assert.deepEqual(db.pendingLetters().map((l) => l.id), ['l2']);
  db.dropLettersOf('m_b');
  assert.equal(db.pendingLetters().length, 0);
  db.putNeed({ id: 'n1', kind: 'question', memberId: 'm_a', taskId: null, chatId: null, payload: '{}', level: 3 });
  db.putNeed({ id: 'n1', kind: 'other', memberId: 'm_a', taskId: null, chatId: null, payload: '{}', level: 3 });
  assert.equal(db.openNeeds()[0].kind, 'question', 'a second put of the same id is ignored');
  db.resolveNeed('n1');
  assert.equal(db.openNeeds().length, 0);
  const g = db.addGrowth('m_a', 'SELF.md', 'add', null, '- test first', 'review');
  db.addGrowth('m_a', 'MEMORY.md', 'add', null, '- x', null);
  assert.equal(db.lastGrewId('m_a'), g);
  db.markUndone(g);
  assert.equal(db.lastGrewId('m_a'), 0);
  assert.equal(db.growthOf('m_a').length, 2);
  const sig = db.addSignal('up', 'm_a', { lineSeq: 3 });
  db.addSignal('down', 'm_a', { lineSeq: 9 });
  assert.equal(db.signalsOf('m_a', sig).length, 1);
  db.deleteLineSignals(3, ['up']);
  assert.deepEqual(db.signalsOfKinds(['up', 'down']).map((s) => s.kind), ['down']);
  db.addAllow('m_a', 'npm test');
  db.addAllow('m_a', 'npm test');
  assert.deepEqual([...db.allowKeys('m_a')], ['npm test']);
  db.removeAllow('m_a', 'npm test');
  assert.equal(db.allowRules().length, 0);
  db.addUsage({ turnId: 't1', memberId: 'm_a', place: 'free', tokensIn: 0, tokensOut: 0, tokensCached: 0 });
  db.addUsage({ turnId: 't2', memberId: 'm_a', place: 'user', tokensIn: 0, tokensOut: 0, tokensCached: 0 });
  assert.deepEqual(db.turnsSince(now - 1000), { all: 2, free: 1 });
  db.setSeen('growth:m_a', 7);
  assert.equal(db.seen('growth:m_a'), 7);
  db.putRoutine({ id: 'r1', memberId: 'm_a', title: 'Daily', schedule: 'daily 09:00', instructions: 'check', postTo: null, notify: false, alsoAtNight: false, paused: false, lastRunAt: 0, nextRunAt: 0, stats: '{}', createdAt: now });
  assert.equal(db.routines().length, 1);
  db.deleteRoutine('r1');
  assert.equal(db.routine('r1'), null);
  // a fresh store on the same folder reads the same (a reload of the window)
  const again = new TeamsStore(root('c'));
  assert.deepEqual(again.lines('c_1').map((l) => [l.seq, l.reactions ?? null]), [[1, null], [3, 'up']]);
  assert.equal(again.addLine({ chatId: 'c_1', speaker: 'user', text: 'more', mentions: [], level: 2, createdAt: now }), 4);
  // the first store sees the other one's append (another window wrote the file)
  assert.equal(db.lastLineSeq('c_1'), 4);
});

await test('sessions: one per native chat, listed DMs', () => {
  const db = new TeamsStore(root('d'));
  const s = { id: 's1', memberId: 'm_a', agent: 'CLAUDE', nativeChatId: 'n1', place: 'dm', title: '', listed: true, setupHash: '', contextTokens: 0, lastLifeSeq: 0, lastLineSeq: 0, freshCount: 0, archived: false, createdAt: 1, lastTurnAt: 0 };
  db.putSession(s);
  db.putSession({ ...s, id: 's2', createdAt: 2 });
  assert.deepEqual(db.sessions().map((x) => x.id), ['s2'], 'the same native chat replaces its old row');
  db.putSession({ ...s, id: 's3', nativeChatId: 'n3', archived: true, createdAt: 3 });
  assert.equal(db.sessions('m_a').length, 1);
  assert.equal(db.sessions('m_a', true).length, 2);
  const ids = db.allNativeIds();
  assert.deepEqual([...ids.all].sort(), ['n1', 'n3']);
  assert.deepEqual([...ids.listed], ['n1']);
  assert.equal(db.listedMembers().get('n1'), 'm_a');
  assert.equal(db.sessionByNative('n3')?.id, 's3');
  db.deleteSessionsOf('m_a');
  assert.equal(db.sessions(null, true).length, 0);
});

await test('a second window sees members another window makes (the .changed stamp)', async () => {
  const a = new TeamCore(quiet, root('e'));
  const b = new TeamCore(quiet, root('e'));
  a.start();
  b.start();
  let told = 0;
  b.onChange(() => told++);
  a.createMember(nm({ name: 'Ava', agent: 'OPENCODE' }));
  for (let i = 0; i < 40 && !b.member('Ava'); i++) await sleep(100);
  assert.equal(b.member('Ava')?.agent, 'OPENCODE');
  await sleep(80);
  assert.ok(told > 0, 'b told its views');
  a.dispose();
  b.dispose();
});

await test('the act() entry runs the page actions and returns new ids', () => {
  const core = new TeamCore(quiet, root('f'));
  core.start();
  const { id } = core.act({ kind: 'createMember', member: nm({ name: 'Ola', agent: 'AGY' }) });
  assert.ok(id && core.member(id));
  const t = core.act({ kind: 'createTeam', name: 'Docs', purpose: '', lead: id!, members: [] });
  assert.ok(t.id);
  core.act({ kind: 'pauseAll', paused: true });
  assert.equal(core.snapshot().company.paused, true);
  assert.equal(core.snapshot().members[0].paused, true);
  // an Antigravity member: the one-time question about its global Teams tools (8.5)
  assert.equal(core.statusLine(), 'Teams: 1 needs you');
  core.act({ kind: 'answerNeed', needId: 'setup-AGY', action: 'decline' });
  assert.equal(core.files.readCompany().globalTools.AGY, 'declined');
  assert.equal(core.statusLine(), null);
  core.db.putNeed({ id: 'n', kind: 'question', memberId: id!, taskId: null, chatId: null, payload: '{}', level: 3 });
  core.working.set(id!, 'answering you');
  assert.equal(core.statusLine(), 'Teams: 1 working · 1 needs you');
  core.dispose();
});

await test('a member on an agent this computer lacks shows why it cannot work', () => {
  const files = new TeamFiles(root('g'));
  const now = Date.now();
  files.writeMember(normalizeMember({ id: 'm_dsh', name: 'Dee', agent: 'DSH', createdAt: now })!);
  const core = new TeamCore(quiet, root('g'));
  core.start();
  const v = core.snapshot().members[0];
  assert.equal(v.health.ok, false);
  assert.match(v.health.reason, /DeepSeek Harness is not on this computer/);
  core.dispose();
});

for (const r of results) console.log(r);
fs.rmSync(TMP, { recursive: true, force: true });
const failed = results.length - passed;
console.log(failed ? `${failed} failed, ${passed} passed` : `all passed · ${passed} checks`);
process.exit(failed ? 1 : 0);
