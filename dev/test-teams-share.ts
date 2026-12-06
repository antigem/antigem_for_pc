// Offline tests for Teams 8.7: share/teamShare.ts (export with / without memory, redaction, the Markdown file, parse of
// ours / the phone's / bad files, create after the review: names checked first, renames, access capped at Edit, teams
// de-duplicated, memory only when ticked, routines paused) and jarvisTeams.ts (overview with Needs-you ids, send as a
// task / to a team's chat / to a member's DM, answer), plus Jarvis' tool gate.
//   npx esbuild dev/test-teams-share.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-share.mjs && node dist/test-teams-share.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { freeName, normalizePlan, type NewMember, type PlanPick, type TeamPlan } from '../shared/teams';
import type { AgentBackend } from '../src/core/types';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms, type DmHostApi } from '../src/core/teams/dms';
import * as JT from '../src/core/teams/jarvisTeams';
import * as Share from '../src/core/teams/share/teamShare';
import { TeamCore } from '../src/core/teams/TeamCore';
import * as R from '../src/core/teams/timers/routines';
import { jarvisTools } from '../src/core/jarvis/mcp';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-share-'));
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

const nm = (name: string, role: string, agent = 'CLAUDE', access = 'edit'): NewMember => ({
  name,
  agent,
  role,
  about: `${name} does ${role.toLowerCase()} work.`,
  model: 'claude-haiku-4-5',
  effort: 'low',
  soul: `You are ${name}. My api_key=sk-live-12345678901234567890 is secret.`,
  access,
  folder: null,
  look: { kind: 'pet', pet: 'KITSU', colorSet: 2, packId: null, emoji: '', color: '' },
  workModel: 'claude-sonnet-5-5',
  workEffort: 'high',
});

function company(name: string) {
  const core = new TeamCore(
    { log: () => undefined, health: (m, work) => ({ ok: true, reason: '', fix: 'NONE', model: (work ? (m.work ?? m.talk) : m.talk).model, onBackup: false, effort: '' }) },
    path.join(TMP, name),
  );
  core.start();
  return core;
}

/** Raj (lead, full access) + Lin in "Backend" with notes, memory and a routine; Ava in no team. */
function seeded(name: string) {
  const core = company(name);
  const raj = core.createMember(nm('Raj', 'Lead', 'CLAUDE', 'full'));
  const lin = core.createMember(nm('Lin', 'Developer', 'CODEX'));
  const ava = core.createMember(nm('Ava', 'Reviewer'));
  const team = core.createTeam('Backend', 'APIs and the database', raj.id, [raj.id, lin.id]);
  core.writeTeamNotes(team.id, '- Every API change gets a test.\n');
  core.files.writeMemberFile(lin.id, 'SELF.md', '- I use snake_case.\n');
  core.files.writeMemberFile(lin.id, 'MEMORY.md', '- The deploy password: hunter2secret\n');
  R.create(core, { memberId: lin.id, title: 'Deps', schedule: 'weekdays 09:00', instructions: 'Check outdated dependencies.' });
  return { core, raj, lin, ava, team };
}

// ------------------------------------------------------------------ export / parse

await test('export: one team (its members, notes, routines), everyone, memory only when ticked, secrets removed', () => {
  const { core } = seeded('export');
  const team = core.teams[0];
  const p = Share.planOf(core, [team.id], false);
  assert.deepEqual(
    p.members.map((m) => m.name),
    ['Raj', 'Lin'],
  );
  assert.equal(p.teams[0].lead, 'Raj');
  assert.deepEqual(p.teams[0].members, ['Raj', 'Lin']);
  assert.equal(p.teams[0].notes, '- Every API change gets a test.');
  assert.equal(p.routines.length, 1);
  assert.equal(p.routines[0].member, 'Lin');
  assert.equal(p.members[1].self, '');
  assert.match(p.members[0].soul, /\[secret removed\]/);
  assert.doesNotMatch(p.members[0].soul, /sk-live/);
  assert.equal(p.members[1].agent, 'CODEX');
  assert.equal(p.members[0].workModel, 'claude-sonnet-5-5');
  const withMem = Share.planOf(core, [team.id], true);
  assert.equal(withMem.members[1].self, '- I use snake_case.');
  assert.match(withMem.members[1].memory, /\[secret removed\]/);
  assert.doesNotMatch(withMem.members[1].memory, /hunter2/);
  const all = Share.planOf(core, [], false);
  assert.deepEqual(
    all.members.map((m) => m.name),
    ['Raj', 'Lin', 'Ava'],
  );
  core.dispose();
});

await test('the file: front matter, readable body, the data block; parse reads ours, plain JSON and the phone’s; refuses bad files', () => {
  const { core } = seeded('file');
  const plan = Share.planOf(core, [core.teams[0].id], false);
  const md = Share.toMarkdown('Backend', plan, new Date(2026, 11, 6));
  assert.match(md, /^---\nantigem-team: 1\nname: Backend\nexported: 2026-12-06\n---\n\n# Backend\n/);
  assert.match(md, /\n## Team Backend\nAPIs and the database\nLead: Raj\nMembers: Raj, Lin\n/);
  assert.match(md, /\n### Lin · Developer\nLin does developer work\.\n/);
  assert.match(md, /\n## Routines \(arrive paused\)\n- Lin: Deps \(weekdays 09:00\)\n/);
  assert.match(md, /\n```json antigem-team\n\{[\s\S]*\n```\n$/);
  assert.deepEqual(Share.parse(md), plan);
  assert.deepEqual(Share.parse(JSON.stringify(plan)), plan);
  // the phone's file (kotlinx JSON: compact, defaults left out, unknown keys)
  const phone =
    '---\nantigem-team: 1\nname: Review pair\nexported: 2026-12-05\n---\n\n# Review pair\n\n```json antigem-team\n' +
    '{"teams":[{"name":"Review pair","purpose":"One builds, one reviews strictly.","lead":"Ben","members":["Ben","Vera"]}],' +
    '"members":[{"name":"Ben","role":"Builder","soul":"You write clean code.","look":{"pet":"GEMMY","colorSet":2},"agent":"AGY"},' +
    '{"name":"Vera","role":"Reviewer","look":{"pet":"GEMMY","colorSet":5},"futureField":1}]}\n```\n';
  const pp = Share.parse(phone);
  assert.equal(pp.version, 1);
  assert.equal(pp.members[0].access, 'edit');
  assert.equal(pp.members[0].agent, 'AGY');
  assert.equal(pp.members[1].look.colorSet, 5);
  assert.equal(pp.teams[0].notes, '');
  assert.deepEqual(pp.routines, []);
  assert.throws(() => Share.parse('# Just notes'), /not an AntiGem team file/);
  assert.throws(() => Share.parse('---\nantigem-team: 2\n---\n```json antigem-team\n{"members":[{"name":"X"}]}\n```'), /newer AntiGem/);
  assert.throws(() => Share.parse('```json antigem-team\n{"members":[]}\n```'), /no members/);
  assert.throws(() => Share.parse('```json antigem-team\n{nope\n```'), /damaged/);
  core.dispose();
});

// ------------------------------------------------------------------ create after the review

await test('create: names checked first (nothing made), renames, access capped at Edit, memory when ticked, team names de-duplicated, routines paused', () => {
  const { core } = seeded('create-src');
  const plan = Share.planOf(core, [core.teams[0].id], true);
  core.dispose();
  const dst = company('create-dst');
  dst.createMember(nm('Raj', 'Someone else'));
  dst.createTeam('Backend', '', null, [dst.members[0].id]);
  const pick = (p: string, name: string, agent = 'CLAUDE', include = true): PlanPick => ({ plan: p, include, name, agent, model: '', effort: '' });
  // a taken name: nothing is made
  assert.throws(() => Share.create(dst, plan, [pick('Raj', 'Raj'), pick('Lin', 'Lin')], false), /already a member called Raj/);
  assert.equal(dst.members.length, 1);
  assert.throws(() => Share.create(dst, plan, [pick('Raj', 'Raj2'), pick('Lin', 'raj2')], false), /same name/);
  assert.throws(() => Share.create(dst, plan, [pick('Raj', 'Raj2', 'CLAUDE', false)], false), /at least one member/);
  // the review renamed Raj → Raj2 (the page renames the plan too) and moved Lin to Claude
  const renamed: TeamPlan = normalizePlan({
    ...plan,
    teams: plan.teams.map((t) => ({ ...t, lead: 'Raj2', members: ['Raj2', 'Lin'] })),
    members: plan.members.map((m) => (m.name === 'Raj' ? { ...m, name: 'Raj2' } : m)),
  });
  const ids = Share.create(dst, renamed, [pick('Raj2', 'Raj2'), pick('Lin', 'Lin', 'CLAUDE')], true);
  assert.equal(ids.length, 2);
  const raj2 = dst.member(ids[0])!;
  const lin = dst.member(ids[1])!;
  assert.equal(raj2.name, 'Raj2');
  assert.equal(raj2.access, 'edit');
  assert.equal(raj2.work?.model, 'claude-sonnet-5-5');
  // another agent than the file's: its work model is not carried over
  assert.equal(lin.agent, 'CLAUDE');
  assert.equal(lin.work, null);
  assert.equal(dst.files.readMemberFile(lin.id, 'SELF.md'), '- I use snake_case.\n');
  const team = dst.teams.find((t) => t.name === 'Backend 2')!;
  assert.ok(team);
  assert.equal(team.lead, raj2.id);
  assert.equal(dst.files.readTeamNotes(team.id).trim(), '- Every API change gets a test.');
  const rs = dst.db.routines();
  assert.equal(rs.length, 1);
  assert.equal(rs[0].memberId, lin.id);
  assert.equal(rs[0].paused, true);
  // through the page's action (any window)
  const r = dst.act({ kind: 'createFromPlan', plan: normalizePlan({ members: [{ name: 'Zoe', role: 'Writer' }] }), picks: [pick('Zoe', 'Zoe')], includeMemory: false });
  assert.equal(dst.member(r.id!)?.name, 'Zoe');
  assert.equal(freeName(['Raj', 'Raj2'], 'Raj', []), 'Raj3');
  assert.equal(freeName(['Raj'], 'Ben', ['ben']), 'Ben2');
  dst.dispose();
});

// ------------------------------------------------------------------ Jarvis

await test('Jarvis: overview, send as a task / to a team chat / to a member DM, answer; the tools and their gate', async () => {
  const { core, raj, ava } = seeded('jarvis');
  const be = { conversations: () => [], getState: () => ({ messages: [], isStreaming: false, approvals: [] }), subscribe: () => () => undefined, send: async () => undefined, stop: async () => undefined } as unknown as AgentBackend;
  const api: DmHostApi = { backend: () => be, mcpUrl: (p) => `http://127.0.0.1:9${p}`, mcpHeaders: () => ({}), log: () => undefined };
  const dms = new TeamDms(core, api);
  // before the engines run here: a task can't be made
  await assert.rejects(JT.send(core, null, 'Backend', 'Add a health endpoint.', true, null), /another VS Code window/);
  const chats: TeamChats = attachChats(core, dms, api, { settleMs: 50 });
  let ov = JT.overview(core);
  assert.match(ov, /^Members:\n- Raj · Lead · Claude Code · free\n/);
  assert.match(ov, /\nTeams:\n- Backend \(lead Raj\): Raj, Lin\n/);
  assert.match(ov, /Open tasks: none\./);
  const sent = await JT.send(core, null, 'backend', 'Add a health endpoint.', true, 'Health endpoint');
  assert.match(sent, /^Task #1 "Health endpoint" given to Raj \(its card and report are in the Backend chat\)\.$/);
  ov = JT.overview(core);
  assert.match(ov, /Open tasks:\n- #1 Health endpoint · Raj · /);
  const posted = await JT.send(core, null, '@Backend', 'Who owns the login code?', false, null);
  assert.equal(posted, 'Posted in the Backend chat; Raj answers there.');
  assert.ok(core.db.lines(core.db.chats().find((c) => c.teamId === core.teams[0].id)!.id).some((l) => l.speaker === 'user' && l.text === 'Who owns the login code?'));
  const dmTo: string[] = [];
  const dm = await JT.send(core, async (id, t) => void dmTo.push(`${id}:${t}`), 'Ava', 'Please review PR 7.', false, null);
  assert.equal(dm, 'Sent to Ava in their DM; the answer shows there.');
  assert.deepEqual(dmTo, [`${ava.id}:Please review PR 7.`]);
  await assert.rejects(JT.send(core, null, 'Nobody', 'x', true, null), /Nobody and no team is called "Nobody"\. Members: (?=.*Raj)(?=.*Lin)(?=.*Ava)/);
  // Needs you: listed with ids, answered
  R.suggest(core, raj, null, { when: 'every day 9:00', title: 'Digest', instructions: 'Post a digest.', postTo: null, notify: false });
  const item = core.db.openNeeds().find((n) => n.kind === 'routine')!;
  assert.match(JT.overview(core), new RegExp(`Needs you \\(answer with jarvis_teams_answer id=…\\):\\n- id=${item.id} · routine · Raj: "Digest" · every day at 09:00 Post a digest\\. \\(a routine for Raj\\)`));
  assert.equal(JT.answer(core, item.id, 'Accept', null), 'Done.');
  assert.equal(core.db.routines().filter((r) => r.title === 'Digest').length, 1);
  assert.throws(() => JT.answer(core, item.id, 'accept', null), /No such item/);
  // the tools exist; sending and answering need a sure Jarvis caller (another chat with jarvis_mcp can't)
  const names = jarvisTools().map((t) => t.name);
  for (const n of ['jarvis_teams', 'jarvis_teams_send', 'jarvis_teams_answer']) assert.ok(names.includes(n), n);
  const src = fs.readFileSync(path.resolve('src/core/jarvis/mcp.ts'), 'utf8');
  assert.match(src.slice(src.indexOf('const ACTING'), src.indexOf(']);', src.indexOf('const ACTING'))), /'jarvis_teams_send',\n {2}'jarvis_teams_answer',/);
  chats.detach();
  dms.dispose();
  core.dispose();
});

for (const r of results) console.log(r);
console.log(`${passed}/${results.length} passed`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(passed === results.length ? 0 : 1);
