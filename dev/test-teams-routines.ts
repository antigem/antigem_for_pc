// Offline tests for Teams routines (8.6): shared/routineSchedule.ts (specs, next run, members' words), timers/routines.ts (the
// user's controls, Run now through the task engine with a fake agent, results to the routine's chat, NOTHING NEW, the
// clock's skips / catch-up / budget, 3 failures in a row, `team_later` suggestions → Needs you → Accept / No), and the
// RoutineClock firing on its own at a routine's time.
//   npx esbuild dev/test-teams-routines.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-routines.mjs && node dist/test-teams-routines.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ChatMessage } from '../shared/model';
import { TaskStatus, type NewMember, type TeamTask } from '../shared/teams';
import type { AgentBackend, ChatState, SendRequest } from '../src/core/types';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms, type DmHostApi } from '../src/core/teams/dms';
import { tools } from '../src/core/teams/mcp';
import { TOOL_LINES } from '../src/core/teams/run/persona';
import { answerNeed } from '../src/core/teams/safety/needs';
import { TeamCore } from '../src/core/teams/TeamCore';
import * as R from '../src/core/teams/timers/routines';
import * as S from '../shared/routineSchedule';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-routines-'));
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
async function until(cond: () => boolean, what: string, ms = 15_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await sleep(40);
  }
}
/** Local time. */
const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s, 0).getTime();
const fmtAt = (t: number | null) => (t === null ? null : `${S.ymd(new Date(t))} ${S.hhmm(new Date(t).getHours() * 60 + new Date(t).getMinutes())}`);

// ------------------------------------------------------------------ a fake agent

type Script = (who: string, req: SendRequest) => string;
const msg = (role: 'USER' | 'ASSISTANT', content: string): ChatMessage =>
  ({ id: `${role}-${Math.random()}`, conversationId: 'x', role, content, toolCalls: [], attachments: [], isStreaming: false, createdAt: Date.now() }) as ChatMessage;
const stateOf = (messages: ChatMessage[], isStreaming: boolean) => ({ messages, isStreaming, isLoading: false, approvals: [], question: null }) as unknown as ChatState;

class FakeBackend {
  states = new Map<string, ChatState>();
  subs = new Map<string, Set<(s: ChatState) => void>>();
  sent: { who: string; req: SendRequest }[] = [];
  script: Script = () => 'ok';
  constructor(readonly kind: AgentKind) {}
  conversations() {
    return [];
  }
  getState(id: string): ChatState {
    return this.states.get(id) ?? stateOf([], false);
  }
  subscribe(id: string, cb: (s: ChatState) => void) {
    let set = this.subs.get(id);
    if (!set) this.subs.set(id, (set = new Set()));
    set.add(cb);
    return () => set!.delete(cb);
  }
  async send(r: SendRequest) {
    const who = /^# You are (\S+)/m.exec(r.setup?.instructions ?? '')?.[1] ?? '?';
    this.sent.push({ who, req: r });
    const base = [...this.getState(r.conversationId).messages, msg('USER', r.text)];
    const reply = this.script(who, r);
    this.set(r.conversationId, base, true);
    setTimeout(() => this.set(r.conversationId, [...base, msg('ASSISTANT', reply)], false), 100);
  }
  async stop(id: string) {
    this.set(id, this.getState(id).messages, false);
  }
  async approval() {}
  async answer() {}
  async conversationAction() {}
  set(id: string, messages: ChatMessage[], isStreaming: boolean) {
    const s = stateOf(messages, isStreaming);
    this.states.set(id, s);
    for (const cb of this.subs.get(id) ?? []) cb(s);
  }
}

const nm = (name: string, role: string): NewMember => ({
  name,
  agent: 'CLAUDE',
  role,
  about: '',
  model: 'claude-haiku-4-5',
  effort: '',
  soul: '',
  access: 'edit',
  folder: null,
  look: { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' },
  workModel: '',
  workEffort: '',
});

function company(name: string, healthy: () => boolean = () => true) {
  const logs: string[] = [];
  const core = new TeamCore(
    {
      log: (m) => logs.push(m),
      health: (m, work) => ({ ok: healthy(), reason: healthy() ? '' : 'Signed out of Claude', fix: 'NONE', model: (work ? (m.work ?? m.talk) : m.talk).model, onBackup: false, effort: '' }),
    },
    path.join(TMP, name),
  );
  core.start();
  const be = new FakeBackend('CLAUDE');
  const api: DmHostApi = {
    backend: (a) => (a === 'CLAUDE' ? (be as unknown as AgentBackend) : undefined),
    mcpUrl: (p) => `http://127.0.0.1:9${p}`,
    mcpHeaders: () => ({ 'X-Device-Id': 'dev' }),
    log: (m) => logs.push(m),
  };
  const dms = new TeamDms(core, api);
  const raj = core.createMember(nm('Raj', 'Developer'));
  let chats: TeamChats | null = null;
  const attach = () => (chats = attachChats(core, dms, api, { settleMs: 250 }));
  const close = () => {
    chats?.detach();
    dms.dispose();
    core.dispose();
  };
  return { core, be, logs, raj, attach, close };
}

// ------------------------------------------------------------------ schedule (pure)

await test('schedule: parse / format round trip, next run, describe', () => {
  for (const s of ['daily 09:00', 'weekdays 09:00', 'weekly mon,thu 09:30', 'every 3h', 'once 2026-12-24 18:05']) assert.equal(S.format(S.parse(s)!), s);
  assert.equal(S.format(S.parse('Weekly THU,mon 9:30')!), 'weekly mon,thu 09:30');
  for (const bad of ['', 'daily', 'daily 25:00', 'weekly 09:00', 'weekly xyz 09:00', 'every 0h', 'every 25h', 'once 2026-12 09:00', 'hourly']) assert.equal(S.parse(bad), null, bad);
  // 2026-12-04 is a Friday, 12-06 a Sunday
  assert.equal(fmtAt(S.next(S.parse('daily 09:00')!, at(2026, 12, 5, 10))), '2026-12-06 09:00');
  assert.equal(fmtAt(S.next(S.parse('daily 09:00')!, at(2026, 12, 5, 8))), '2026-12-05 09:00');
  assert.equal(fmtAt(S.next(S.parse('weekdays 09:00')!, at(2026, 12, 4, 10))), '2026-12-07 09:00');
  // strictly after: at 09:00 on a Monday the next is Thursday
  assert.equal(fmtAt(S.next(S.parse('weekly mon,thu 09:00')!, at(2026, 12, 7, 9))), '2026-12-10 09:00');
  assert.equal(S.next(S.parse('every 3h')!, 1_000), 1_000 + 3 * 3_600_000);
  assert.equal(S.next(S.parse('once 2026-12-01 09:00')!, at(2026, 12, 6)), null);
  assert.equal(fmtAt(S.next(S.parse('once 2026-12-24 18:05')!, at(2026, 12, 6))), '2026-12-24 18:05');
  assert.equal(S.describe(S.parse('weekly mon,thu 09:30')!), 'every Mon, Thu at 09:30');
  assert.equal(S.describe(S.parse('every 1h')!), 'every hour');
  assert.equal(S.describe(S.parse('weekdays 08:00')!), 'every weekday at 08:00');
});

await test("schedule: a member's words", () => {
  const now = at(2026, 12, 6, 10, 0, 30); // Sunday 10:00:30
  const w = (s: string) => S.fromWords(s, now);
  assert.equal(w('every weekday 9am'), 'weekdays 09:00');
  assert.equal(w('every monday and thursday at 9:30'), 'weekly mon,thu 09:30');
  assert.equal(w('every Mondays 9:00'), 'weekly mon 09:00');
  assert.equal(w('every day 18:30'), 'daily 18:30');
  assert.equal(w('daily at 7pm'), 'daily 19:00');
  assert.equal(w('every 3 hours'), 'every 3h');
  assert.equal(w('hourly'), 'every 1h');
  assert.equal(w('weekdays 08:15'), 'weekdays 08:15');
  assert.equal(w('tomorrow 9:00'), 'once 2026-12-07 09:00');
  assert.equal(w('in 2h'), 'once 2026-12-06 12:01');
  assert.equal(w('in 30 minutes'), 'once 2026-12-06 10:31');
  assert.equal(w('friday 17:00'), 'once 2026-12-11 17:00');
  assert.equal(w('at 8pm'), 'once 2026-12-06 20:00');
  assert.equal(w('at 9:00'), 'once 2026-12-07 09:00');
  assert.equal(w('12am'), 'once 2026-12-07 00:00');
  assert.equal(w('banana'), null);
  assert.equal(w('every 30 hours'), null);
  assert.equal(w(''), null);
});

// ------------------------------------------------------------------ the user's controls

await test("the user's controls: create (own routines chat), errors, edit, pause / resume, delete", () => {
  const c = company('controls');
  const { core, raj } = c;
  const r = R.create(core, { memberId: raj.id, title: '', schedule: 'weekdays 9:00', instructions: 'Summarize the open pull requests.' });
  assert.equal(r.schedule, 'weekdays 09:00');
  assert.equal(r.title, 'Summarize the open pull requests');
  assert.ok(r.nextRunAt > Date.now());
  const chat = core.db.chat(r.postTo!)!;
  assert.equal(chat.title, '⏰ Raj · Routines');
  assert.deepEqual(chat.memberIds, [raj.id]);
  // a second routine reuses that chat
  const r2 = R.create(core, { memberId: raj.id, title: 'Check', schedule: 'every 2h', instructions: 'Check the build.' });
  assert.equal(r2.postTo, r.postTo);
  assert.equal(core.db.chats().filter((x) => x.title.startsWith('⏰')).length, 1);
  assert.throws(() => R.create(core, { memberId: raj.id, title: 'x', schedule: 'sometimes', instructions: 'x' }), /When should it run/);
  assert.throws(() => R.create(core, { memberId: raj.id, title: 'x', schedule: 'daily 09:00', instructions: '  ' }), /Say what to do/);
  assert.throws(() => R.create(core, { memberId: 'nobody', title: 'x', schedule: 'daily 09:00', instructions: 'x' }), /No member/);
  // through the page's actions
  const id = core.act({ kind: 'createRoutine', draft: { memberId: raj.id, title: 'Act', schedule: 'daily 07:00', instructions: 'Say hi.' } }).id!;
  assert.equal(core.snapshot().routines.length, 3);
  const before = core.db.routine(id)!;
  core.act({ kind: 'updateRoutine', routine: { ...before, schedule: 'every 1h', title: 'Hourly' } });
  const after = core.db.routine(id)!;
  assert.equal(after.title, 'Hourly');
  assert.equal(after.schedule, 'every 1h');
  assert.ok(Math.abs(after.nextRunAt - (Date.now() + 3_600_000)) < 5_000);
  core.act({ kind: 'setRoutinePaused', id, paused: true });
  assert.equal(core.db.routine(id)!.paused, true);
  core.db.putRoutine({ ...core.db.routine(id)!, nextRunAt: 5 });
  core.act({ kind: 'setRoutinePaused', id, paused: false });
  // resuming starts from now: runs that fell into the pause are not made up
  assert.ok(core.db.routine(id)!.nextRunAt > Date.now());
  core.act({ kind: 'deleteRoutine', id });
  assert.equal(core.db.routine(id), null);
  const acts = core.db.activity(50).map((a) => a.text);
  assert.ok(acts.some((t) => t === 'Routine added: "Summarize the open pull requests" for Raj, every weekday at 09:00'), acts.join('\n'));
  assert.ok(acts.includes('Routine deleted: "Hourly"'));
  c.close();
});

// ------------------------------------------------------------------ runs

await test('Run now: a task with the routine, the words posted once in its chat (level 1; Notify me → 2), last result in the next brief', async () => {
  const c = company('run');
  const { core, be, raj } = c;
  c.attach();
  let n = 0;
  be.script = () => (++n === 1 ? 'Two PRs are open: #4 and #7.' : 'Now only #7 is open.');
  const r = R.create(core, { memberId: raj.id, title: 'PRs', schedule: 'daily 09:00', instructions: 'List the open pull requests.' });
  core.act({ kind: 'runRoutine', id: r.id });
  await until(() => core.db.lines(r.postTo!).some((l) => l.speaker === raj.id), 'the first result');
  const t1 = core.db.tasks((t) => t.routineId === r.id)[0];
  assert.equal(t1.title, '⏰ PRs');
  assert.equal(t1.requester, 'user');
  assert.equal(t1.cardChat, null);
  assert.match(be.sent[0].req.text, /This is a run of your routine "PRs" \(every day at 09:00\), set up by the user\./);
  assert.match(be.sent[0].req.text, /answer exactly NOTHING NEW/);
  const l1 = core.db.lines(r.postTo!).filter((l) => l.speaker === raj.id);
  assert.equal(l1.length, 1);
  assert.equal(l1[0].text, '⏰ PRs\n\nTwo PRs are open: #4 and #7.');
  assert.equal(l1[0].level, 1);
  assert.equal(l1[0].taskRef, t1.id);
  let st = R.stats(core.db.routine(r.id)!);
  assert.equal(st.runs, 1);
  assert.equal(st.last, 'posted');
  assert.equal(st.result, 'Two PRs are open: #4 and #7.');
  // no report anywhere else, no card
  assert.equal(core.db.chats().filter((x) => core.db.lines(x.id).length).length, 1);
  // the second run quotes the last result; Notify me → a message line
  core.act({ kind: 'updateRoutine', routine: { ...core.db.routine(r.id)!, notify: true } });
  core.act({ kind: 'runRoutine', id: r.id });
  await until(() => core.db.lines(r.postTo!).filter((l) => l.speaker === raj.id).length === 2, 'the second result');
  assert.match(be.sent[1].req.text, /Your result last time \(\d{4}-\d\d-\d\d\): Two PRs are open: #4 and #7\./);
  assert.equal(core.db.lines(r.postTo!).filter((l) => l.speaker === raj.id)[1].level, 2);
  st = R.stats(core.db.routine(r.id)!);
  assert.equal(st.runs, 2);
  assert.equal(st.runsToday, 2);
  c.close();
});

await test('NOTHING NEW posts nothing; a run still going blocks the next; a paused or signed-out member is refused', async () => {
  let healthy = true;
  const c = company('nothing', () => healthy);
  const { core, be, raj } = c;
  c.attach();
  be.script = () => '**Nothing new.**';
  const r = R.create(core, { memberId: raj.id, title: 'Quiet', schedule: 'every 2h', instructions: 'Check for news.' });
  core.act({ kind: 'runRoutine', id: r.id });
  // a second Run now while it runs
  assert.throws(() => core.act({ kind: 'runRoutine', id: r.id }), /the last run \(#1\) is still going/);
  await until(() => R.stats(core.db.routine(r.id)!).last === 'nothing new', 'nothing new');
  assert.equal(core.db.lines(r.postTo!).length, 0);
  assert.equal(R.stats(core.db.routine(r.id)!).nothingNew, 1);
  assert.equal(R.isNothingNew('`NOTHING NEW`'), true);
  assert.equal(R.isNothingNew('Nothing new here, but…'), false);
  core.act({ kind: 'pauseMember', id: raj.id, paused: true });
  assert.throws(() => core.act({ kind: 'runRoutine', id: r.id }), /Raj is paused/);
  core.act({ kind: 'pauseMember', id: raj.id, paused: false });
  healthy = false;
  assert.throws(() => core.act({ kind: 'runRoutine', id: r.id }), /Raj can't work: Signed out of Claude/);
  c.close();
});

await test('the clock: due runs, missed while closed (skipped / caught up), routines off, budget, paused routine', async () => {
  const c = company('tick');
  const { core, be, raj } = c;
  c.attach();
  await sleep(50);
  be.script = () => 'Done.';
  const now = Date.now();
  const due = (title: string) => {
    const r = R.create(core, { memberId: raj.id, title, schedule: 'every 2h', instructions: `Do ${title}.` });
    core.db.putRoutine({ ...r, nextRunAt: now - 5 * 60_000 });
    return r.id;
  };
  // missed: due before this window started running members
  const missed = due('Missed');
  R.tick(core, now - 60_000, now);
  let m = core.db.routine(missed)!;
  assert.equal(R.stats(m).last, 'missed while VS Code was closed');
  assert.equal(R.stats(m).skipped, 1);
  assert.ok(m.nextRunAt > now);
  assert.equal(be.sent.length, 0);
  // catch-up on: the same run goes
  core.saveCompany({ ...core.files.readCompany(), catchUpMissed: true });
  core.db.putRoutine({ ...m, nextRunAt: now - 5 * 60_000 });
  R.tick(core, now - 60_000, now);
  await until(() => R.stats(core.db.routine(missed)!).last === 'posted', 'the caught-up run');
  // ≤ 12 h late only
  m = core.db.routine(missed)!;
  core.db.putRoutine({ ...m, nextRunAt: now - 13 * 3_600_000 });
  R.tick(core, now - 60_000, now);
  assert.equal(R.stats(core.db.routine(missed)!).last, 'missed while VS Code was closed');
  // routines off: nothing happens
  core.saveCompany({ ...core.files.readCompany(), routinesOn: false });
  const off = due('Off');
  R.tick(core, now - 3_600_000, now);
  assert.equal(core.db.routine(off)!.nextRunAt, now - 5 * 60_000);
  core.saveCompany({ ...core.files.readCompany(), routinesOn: true });
  // a paused routine is not run
  core.act({ kind: 'setRoutinePaused', id: off, paused: true });
  core.db.putRoutine({ ...core.db.routine(off)!, nextRunAt: now - 60_000 });
  const sent = be.sent.length;
  R.tick(core, now - 3_600_000, now);
  assert.equal(be.sent.length, sent);
  core.act({ kind: 'deleteRoutine', id: off });
  // today's budget used: skipped with the reason
  core.saveCompany({ ...core.files.readCompany(), dayTurnCap: 1 });
  core.db.addUsage({ turnId: 'u_x', memberId: raj.id, place: 'free', tokensIn: 0, tokensOut: 0, tokensCached: 0, at: Date.now() } as never);
  const busy = due('Budget');
  R.tick(core, now - 3_600_000, now);
  assert.equal(R.stats(core.db.routine(busy)!).last, "skipped: today's team budget is used");
  c.close();
});

await test('3 failures in a row: one line in its chat; a success resets the count', () => {
  const c = company('fails');
  const { core, raj } = c;
  const r = R.create(core, { memberId: raj.id, title: 'Flaky', schedule: 'every 2h', instructions: 'Try.' });
  const run = (status: string, note = 'failed: the build server is down', result = '') =>
    R.onRunSettled(core, { id: `t_${Math.random()}`, routineId: r.id, status, note, result } as unknown as TeamTask);
  run(TaskStatus.FAILED);
  run(TaskStatus.FAILED);
  assert.equal(core.db.lines(r.postTo!).length, 0);
  run(TaskStatus.FAILED);
  const lines = core.db.lines(r.postTo!);
  assert.equal(lines.length, 1);
  assert.equal(lines[0].speaker, 'core');
  assert.match(lines[0].text, /^Routine "Flaky" failed 3 times in a row \(last: failed: the build server is down\)\. It stays on; pause it on the Routines page\.$/);
  run(TaskStatus.FAILED);
  assert.equal(core.db.lines(r.postTo!).length, 1);
  assert.equal(R.stats(core.db.routine(r.id)!).last, 'failed: the build server is down');
  run(TaskStatus.DONE, '', 'Fine now.');
  assert.equal(R.stats(core.db.routine(r.id)!).failsInRow, 0);
  run(TaskStatus.CANCELLED);
  assert.equal(R.stats(core.db.routine(r.id)!).last, 'cancelled');
  c.close();
});

// ------------------------------------------------------------------ members suggest, the user decides

await test('team_later: a quiet Needs-you item; Accept makes exactly that routine, No makes none; limits and bad words refused', () => {
  const c = company('later');
  const { core, raj } = c;
  assert.ok(tools().some((t) => t.name === 'team_later'));
  assert.match(TOOL_LINES.team_later, /suggest a routine; it runs only if the user accepts it/);
  const g = core.createGroup('Core', [raj.id], raj.id);
  const sug = (when: string, instructions = 'Post the open PRs; NOTHING NEW if none changed.', postTo: string | null = 'Core') =>
    R.suggest(core, raj, null, { when, title: 'Morning PRs', instructions, postTo, notify: true });
  const bad = sug('whenever you like');
  assert.equal(bad.ok, false);
  assert.match(bad.msg, /I can't read "whenever you like"/);
  assert.equal(sug('every weekday 9:00', ' ').ok, false);
  const ok = sug('every weekday 9:00');
  assert.equal(ok.ok, true);
  assert.match(ok.msg, /Nothing is scheduled unless they accept it/);
  assert.equal(core.db.routines().length, 0);
  const item = core.db.openNeeds().find((n) => n.kind === 'routine')!;
  assert.equal(item.memberId, raj.id);
  assert.equal(item.level, 1);
  assert.equal(item.chatId, g.id);
  const p = JSON.parse(item.payload) as { item: string; text: string; why: string };
  assert.equal(p.text, '"Morning PRs" · every weekday at 09:00\nPost the open PRs; NOTHING NEW if none changed.');
  assert.equal(p.why, 'a routine for Raj');
  assert.ok(core.db.activity(20).some((a) => a.text === 'Raj suggested a routine: "Morning PRs", every weekday at 09:00'));
  // Accept from the sheet: the routine exactly as suggested, posting to the group
  answerNeed(core, item.id, 'accept');
  const r = core.db.routines()[0];
  assert.equal(r.schedule, 'weekdays 09:00');
  assert.equal(r.title, 'Morning PRs');
  assert.equal(r.postTo, g.id);
  assert.equal(r.notify, true);
  assert.equal(core.db.openNeeds().length, 0);
  // No: nothing
  sug('every 3 hours');
  answerNeed(core, core.db.openNeeds()[0].id, 'no');
  assert.equal(core.db.routines().length, 1);
  assert.equal(core.db.openNeeds().length, 0);
  // at most 3 waiting per member
  sug('daily 8:00');
  sug('daily 9:00');
  sug('daily 10:00');
  const fourth = sug('daily 11:00');
  assert.equal(fourth.ok, false);
  assert.match(fourth.msg, /already have 3 suggestions waiting/);
  // a chat it is not in → its own routines chat on Accept
  for (const n of core.db.openNeeds()) answerNeed(core, n.id, 'no');
  sug('daily 12:00', 'Say hi.', 'Some chat Raj is not in');
  answerNeed(core, core.db.openNeeds()[0].id, 'accept');
  assert.equal(core.db.chat(core.db.routines()[1].postTo!)!.title, '⏰ Raj · Routines');
  c.close();
});

await test('the RoutineClock runs a routine at its time on its own (no tick by hand)', async () => {
  const c = company('clock');
  const { core, be, raj } = c;
  c.attach();
  be.script = () => 'Tick tock.';
  await sleep(50);
  const r = R.create(core, { memberId: raj.id, title: 'Clock', schedule: 'every 2h', instructions: 'Say tick tock.' });
  core.db.putRoutine({ ...core.db.routine(r.id)!, nextRunAt: Date.now() + 1_500 });
  core.bump();
  await sleep(800);
  assert.equal(be.sent.length, 0);
  await until(() => core.db.lines(r.postTo!).some((l) => l.text === '⏰ Clock\n\nTick tock.'), 'the run at its time', 8_000);
  const after = core.db.routine(r.id)!;
  assert.ok(after.nextRunAt > Date.now() + 3_600_000);
  assert.equal(R.stats(after).runs, 1);
  c.close();
});

for (const r of results) console.log(r);
console.log(`${passed}/${results.length} passed`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(passed === results.length ? 0 : 1);
