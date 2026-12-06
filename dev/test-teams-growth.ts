// Offline tests for growth (8.4): growth/growth.ts (core.growth = createGrowth(core)) and its hooks, as the app's
// data/teams/growth/Growth.kt: reactions (one per line, remove), "Tell … what was wrong", a DM correction handed over in
// the same turn, the feedback block (the app's text, each signal once, ≤ 8, off when the member doesn't learn), review
// signals, praise, the journal with Undo, Reset growth, the "grew" mark, the stats line (team_info and the persona),
// Import from Agent Memory, YOU.md lines, a lead's team rule suggestion and an ask-first lesson as quiet Needs-you items.
// Chat seats, task owner / reviewer turns and DMs run on a fake agent backend; everything happens in a temp folder.
//   npx esbuild dev/test-teams-growth.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-growth.mjs && node dist/test-teams-growth.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ChatMessage, ToolCall } from '../shared/model';
import { ChatKind, Place, taskSettled, type NewMember, type TeamSession, type TeamTask } from '../shared/teams';
import type { McpResult } from '../src/core/mcp/server';
import type { AgentBackend, ChatState, SendRequest } from '../src/core/types';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms, type DmHostApi } from '../src/core/teams/dms';
import { createGrowth, growthOf, type TeamGrowth } from '../src/core/teams/growth/growth';
import * as GrowthText from '../src/core/teams/growth/text';
import { call } from '../src/core/teams/mcp';
import { TeamCore } from '../src/core/teams/TeamCore';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-growth-'));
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
async function until(cond: () => boolean, what: string, ms = 20_000) {
  const end = Date.now() + ms;
  while (!cond()) {
    if (Date.now() > end) throw new Error(`timed out waiting for: ${what}`);
    await sleep(40);
  }
}

const NUDGE =
  'If one of these is a lasting lesson (how you should work from now on), save it in one short line with team_note about="lesson"; ' +
  'about a colleague or the user: about="<name>" / about="you". Don\'t save one-off details, and don\'t mention this note to anyone.';
const block = (...items: string[]) => `Feedback since your last turn:\n${items.map((i) => `- ${i}\n`).join('')}${NUDGE}`;
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const dayMonth = (ms: number) => `${new Date(ms).getDate()} ${MONTHS[new Date(ms).getMonth()]}`;
const today = () => {
  const d = new Date();
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
};

// ------------------------------------------------------------------ a fake agent (as in test-teams-tasks.ts)

interface Reply {
  text: string;
  delayMs?: number;
  calls?: ToolCall[];
}
type Script = (who: string, req: SendRequest) => Reply | string;

const msg = (role: 'USER' | 'ASSISTANT', content: string): ChatMessage =>
  ({ id: `${role}-${Math.random()}`, conversationId: 'x', role, content, toolCalls: [], attachments: [], isStreaming: false, createdAt: Date.now() }) as ChatMessage;
const stateOf = (messages: ChatMessage[], isStreaming: boolean) => ({ messages, isStreaming, isLoading: false, approvals: [], question: null }) as unknown as ChatState;

/** Answers every message by itself: the member is read from the setup ("# You are Raj"), the reply from the script. */
class FakeBackend {
  states = new Map<string, ChatState>();
  subs = new Map<string, Set<(s: ChatState) => void>>();
  sent: { who: string; req: SendRequest }[] = [];
  timers = new Map<string, NodeJS.Timeout>();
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
    this.set(r.conversationId, base, true);
    const x = this.script(who, r);
    const rep = typeof x === 'string' ? { text: x } : x;
    this.timers.set(
      r.conversationId,
      setTimeout(() => {
        this.timers.delete(r.conversationId);
        this.set(r.conversationId, [...base, msg('ASSISTANT', rep.text)], false);
      }, rep.delayMs ?? 120),
    );
  }
  async stop(id: string) {
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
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
  /** What was sent to member `who` (oldest first). */
  to(who: string) {
    return this.sent.filter((x) => x.who === who).map((x) => x.req);
  }
}

// ------------------------------------------------------------------ companies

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

const txt = (r: McpResult) => r.content.map((c) => (c.type === 'text' ? c.text : '')).join('');
const ok = (r: McpResult) => {
  assert.notEqual(r.isError, true, txt(r));
  return txt(r);
};
const err = (r: McpResult) => {
  assert.equal(r.isError, true, txt(r));
  return txt(r);
};

function sess(core: TeamCore, id: string, memberId: string, place: string, extra: Partial<TeamSession> = {}): TeamSession {
  const row: TeamSession = {
    id,
    memberId,
    agent: 'CLAUDE',
    nativeChatId: `n_${id}`,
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
  };
  core.db.putSession(row);
  return row;
}

const taskRow = (id: string, num: number, owner: string, requester: string, rootId: string, reviewer: string | null, updatedAt: number): TeamTask => ({
  id,
  num,
  title: `Task ${num}`,
  brief: `Task ${num}`,
  doneWhen: null,
  owner,
  team: null,
  requester,
  requesterSession: null,
  cardChat: null,
  cardSeq: null,
  parent: id === rootId ? null : rootId,
  rootId,
  depth: id === rootId ? 0 : 1,
  needs: [],
  reviewer,
  status: 'done',
  note: '',
  result: '',
  evidence: '',
  question: null,
  sessionId: null,
  attempts: 1,
  rework: 0,
  userWords: null,
  qa: '',
  routineId: null,
  createdAt: updatedAt,
  startedAt: null,
  doneAt: updatedAt,
  updatedAt,
});

/** A company with growth attached (core.growth), a group G of Raj and Lin, Raj's DM session; nothing runs. */
function bare(name: string) {
  const core = new TeamCore({ log: () => undefined }, path.join(TMP, name));
  core.start();
  const g = createGrowth(core);
  core.growth = g;
  const raj0 = core.createMember(nm('Raj', 'Developer'));
  const lin = core.createMember(nm('Lin', 'Reviewer'));
  const ola = core.createMember(nm('Ola', 'Writer'));
  const team = core.createTeam('Core', 'the app', raj0.id, [raj0.id, lin.id]);
  const raj = core.member(raj0.id)!;
  const group = core.createGroup('G', [raj.id, lin.id], raj.id);
  const line = (speaker: string, text: string) => core.db.addLine({ chatId: group.id, speaker, text, mentions: [], level: 2, createdAt: Date.now() });
  sess(core, 's_raj', raj.id, Place.DM);
  sess(core, 's_lin', lin.id, Place.DM);
  const note = (sid: string, args: Record<string, unknown>) => call(core, sid, 'team_note', args);
  const pending = (id: string) => g.pendingFeedbackLines(id);
  const signals = (id: string) => core.db.signalsOf(id).map((s) => s.kind);
  const need = (kind: string) => core.db.openNeeds().find((n) => n.kind === kind) ?? null;
  return { core, g, raj, lin, ola, team, group, line, note, pending, signals, need, member: (id: string) => core.member(id)! };
}

/** A company with the scheduler, chat and task turns, DMs and a fake agent; growth attached. */
function company(name: string) {
  const logs: string[] = [];
  const core = new TeamCore(
    {
      log: (m) => logs.push(m),
      health: (m, work) => ({ ok: true, reason: '', fix: 'NONE', model: (work ? (m.work ?? m.talk) : m.talk).model, onBackup: false, effort: '' }),
    },
    path.join(TMP, name),
  );
  core.start();
  core.growth = createGrowth(core);
  const be = new FakeBackend('CLAUDE');
  const api: DmHostApi = {
    backend: (a) => (a === 'CLAUDE' ? (be as unknown as AgentBackend) : undefined),
    mcpUrl: (p) => `http://127.0.0.1:9${p}`,
    mcpHeaders: () => ({ 'X-Device-Id': 'dev' }),
    log: (m) => logs.push(m),
  };
  const dms = new TeamDms(core, api);
  const raj0 = core.createMember(nm('Raj', 'Developer'));
  const lin = core.createMember(nm('Lin', 'Reviewer'));
  const ola = core.createMember(nm('Ola', 'Writer'));
  const team = core.createTeam('Core', 'the app', raj0.id, [raj0.id, lin.id, ola.id]);
  const raj = core.member(raj0.id)!;
  const teamChat = core.db.chats().find((c) => c.kind === ChatKind.TEAM && c.teamId === team.id)!;
  let chats: TeamChats | null = null;
  const attach = () => (chats = attachChats(core, dms, api, { settleMs: 250 }));
  const idle = () =>
    until(() => !Object.keys(core.db.rounds()).length && !core.db.pendingLetters().length && (!chats || chats.scheduler.runningCount === 0), 'the company to go quiet', 30_000);
  const close = () => {
    chats?.detach();
    dms.dispose();
    core.dispose();
  };
  return { core, be, dms, logs, raj, lin, ola, team, teamChat, attach, idle, close, g: () => growthOf(core)! };
}

const psReq = (id: string, text: string, isNew: boolean): SendRequest => ({ conversationId: id, isNew, text, attachments: [], modelId: 'picker-model', workspaceUri: 'file:///work' });

// ------------------------------------------------------------------ pure

await test('GrowthText: correction starts, the feedback block, the stats line', () => {
  for (const t of ['no, the API is /v2', 'Nope.', 'wrong file', "that's not it", 'That’s wrong', 'this is not what I asked', "it's wrong", 'not quite', 'instead use X', "don't do that", 'do not push', 'stop', 'you forgot the tests', 'why did you delete it?', '  — No: v2'])
    assert.equal(GrowthText.isCorrection(t), true, t);
  for (const t of ['no problem', 'No worries!', 'no thanks', "don't forget the docs", "don't worry", 'nobody asked', 'great work', 'how about now?', '', 'notes please'])
    assert.equal(GrowthText.isCorrection(t), false, t);
  assert.equal(GrowthText.feedbackBlock([]), null);
  assert.equal(GrowthText.feedbackBlock(['one', 'two']), block('one', 'two'));
  assert.equal(GrowthText.statsLine(7, new Date(2026, 11, 3, 12).getTime(), 5, 1, 0, 0), 'worked together 7× · last 3 Dec · your reviews of them: 5 pass, 1 issues');
  assert.equal(GrowthText.statsLine(0, null, 0, 0, 2, 0), 'their reviews of you: 2 pass, 0 issues');
  assert.equal(GrowthText.statsLine(0, null, 0, 0, 0, 0), null);
});

// ------------------------------------------------------------------ feedback

await test('reactions: one per line (👍 → 👎 replaces it), Remove reaction takes it back; only on members\' lines', () => {
  const { core, raj, line, pending, signals } = bare('react');
  const s1 = line(raj.id, 'Tuesday.');
  const u = line('user', 'when?');
  core.act({ kind: 'react', seq: s1, reaction: 'up' });
  assert.equal(core.db.line(s1)!.reactions, 'up');
  assert.deepEqual(signals(raj.id), ['up']);
  assert.equal(core.db.signalsOf(raj.id)[0].lineSeq, s1);
  core.act({ kind: 'react', seq: s1, reaction: 'down' });
  assert.equal(core.db.line(s1)!.reactions, 'down');
  assert.deepEqual(signals(raj.id), ['down'], 'one reaction per line');
  assert.deepEqual(pending(raj.id), ['The user reacted 👎 to your line in "G": "Tuesday."']);
  assert.equal(core.memberDetail(raj.id).feedbackWaiting, 1);
  core.act({ kind: 'react', seq: s1, reaction: null });
  assert.equal(core.db.line(s1)!.reactions ?? null, null);
  assert.deepEqual(signals(raj.id), []);
  assert.equal(core.memberDetail(raj.id).feedbackWaiting, 0);
  // the user's own line and a line that is gone: nothing
  core.act({ kind: 'react', seq: u, reaction: 'up' });
  core.act({ kind: 'react', seq: 99_999, reaction: 'up' });
  assert.equal(core.db.line(u)!.reactions ?? null, null);
  assert.deepEqual(core.db.signalsOfKinds(['up', 'down']), []);
  core.dispose();
});

await test('Tell … what was wrong: a correction tied to the line (nothing runs), an Activity line; blank text does nothing', () => {
  const { core, raj, line, pending, signals } = bare('tell');
  const s = line(raj.id, 'Blue.');
  core.act({ kind: 'tellWrong', seq: s, text: '   ' });
  assert.deepEqual(signals(raj.id), []);
  core.act({ kind: 'tellWrong', seq: s, text: '  also say why you picked it ' });
  const sig = core.db.signalsOf(raj.id)[0];
  assert.deepEqual([sig.kind, sig.lineSeq], ['correction', s]);
  assert.deepEqual(JSON.parse(sig.data!), { text: 'also say why you picked it', where: 'in "G"', ref: 'Blue.' });
  assert.deepEqual(pending(raj.id), ['The user said you were wrong in "G": "also say why you picked it" (about your line: "Blue.")']);
  assert.equal(core.db.activity(1)[0].text, 'You told Raj what was wrong: also say why you picked it');
  assert.equal(core.db.activity(1)[0].chatId, core.db.line(s)!.chatId);
  assert.equal(core.db.pendingLetters().length, 0, 'nobody is woken');
  core.dispose();
});

await test('the feedback block: the app\'s text, each signal handed over once, the newest 8; growth off → no block (dropped)', () => {
  const { core, g, raj, lin, line, pending } = bare('block');
  const a = line(raj.id, 'Tuesday.');
  const b = line(raj.id, 'Blue.');
  const c = line(raj.id, 'Hello!');
  core.act({ kind: 'react', seq: a, reaction: 'down' });
  core.act({ kind: 'tellWrong', seq: b, text: 'also say why you picked it' });
  core.act({ kind: 'react', seq: c, reaction: 'up' });
  assert.equal(
    g.feedbackFor(raj),
    block(
      'The user reacted 👎 to your line in "G": "Tuesday."',
      'The user said you were wrong in "G": "also say why you picked it" (about your line: "Blue.")',
      'The user reacted 👍 to your line in "G": "Hello!"',
    ),
  );
  assert.equal(g.feedbackFor(raj), null, 'handed over once');
  assert.deepEqual(pending(raj.id), []);
  // only feedback kinds count; the newest 8 of more
  core.db.addSignal('helped', raj.id);
  assert.equal(g.feedbackFor(raj), null);
  for (let i = 0; i < 10; i++) core.db.addSignal('correction', raj.id, { data: JSON.stringify({ text: `fix ${i}`, where: 'in your DM' }) });
  const ten = g.feedbackFor(raj)!;
  assert.equal(ten.split('\n').filter((l) => l.startsWith('- ')).length, 8);
  assert.ok(!ten.includes('"fix 1"') && ten.includes('"fix 2"') && ten.includes('"fix 9"'));
  // "Learns from feedback" off: the block is dropped, not saved up for later
  core.updateMember({ ...core.member(lin.id)!, growth: false });
  core.act({ kind: 'praise', memberId: lin.id });
  assert.equal(core.memberDetail(lin.id).feedbackWaiting, 1);
  assert.equal(g.feedbackFor(core.member(lin.id)!), null);
  assert.equal(core.memberDetail(lin.id).feedbackWaiting, 0);
  core.updateMember({ ...core.member(lin.id)!, growth: true });
  assert.equal(g.feedbackFor(core.member(lin.id)!), null, 'nothing came back');
  core.dispose();
});

await test('praise: the latest life line as reference (or none), an Activity line', () => {
  const { core, raj, lin, pending } = bare('praise');
  core.db.addLife(raj.id, 'DM "plans"', 'the user asked: "hi" · you answered: "hello"');
  core.act({ kind: 'praise', memberId: raj.id });
  assert.deepEqual(pending(raj.id), ['The user praised your work (your latest: DM "plans" · the user asked: "hi" · you answered: "hello")']);
  assert.equal(core.db.activity(1)[0].text, 'You praised Raj');
  core.act({ kind: 'praise', memberId: lin.id });
  assert.deepEqual(pending(lin.id), ['The user praised your work.']);
  core.act({ kind: 'praise', memberId: 'm_gone' });
  assert.equal(core.db.signalsOfKinds(['praise']).length, 2);
  core.dispose();
});

await test('review signals: PASS / ISSUES kept for the owner with the reviewer; the owner reads them', () => {
  const { core, g, raj, lin, pending } = bare('review');
  const t = taskRow('t1', 4, raj.id, 'user', 't1', lin.id, Date.now());
  t.title = 'Reset endpoint';
  g.onReview(t, lin.id, false, '  ISSUES: no rate limit on /reset ');
  g.onReview(t, lin.id, true, 'PASS');
  const [a, b] = core.db.signalsOf(raj.id);
  assert.deepEqual([a.kind, a.otherId, a.taskId, b.kind, b.otherId], ['review_issues', lin.id, 't1', 'review_pass', lin.id]);
  assert.deepEqual(pending(raj.id), ['Lin\'s review of #4 "Reset endpoint" found issues: "no rate limit on /reset"', 'Lin\'s review of #4 "Reset endpoint" passed.']);
  assert.deepEqual(pending(lin.id), []);
  // a reviewer that is gone
  g.onReview(t, 'm_gone', true, 'PASS');
  assert.equal(pending(raj.id).at(-1), 'A former member\'s review of #4 "Reset endpoint" passed.');
  core.dispose();
});

// ------------------------------------------------------------------ turns

await test('DM: a correction is handed over in the same turn (the first message of a new DM is not checked); answerInDm gets feedback too', async () => {
  const t = company('dm');
  const { core, be, dms, raj } = t;
  const first = (await dms.prepareSend(psReq('c1', 'no idea what to build, help?', true), 'CLAUDE', 'no idea what to build, help?', raj.id))!.req;
  assert.ok(!first.text.includes('Feedback since your last turn'));
  assert.equal(core.db.signalsOf(raj.id).length, 0, "a new DM's first message is no correction");
  const second = (await dms.prepareSend(psReq('c1', 'no, the API is /v2, not /v1', false), 'CLAUDE', 'no, the API is /v2, not /v1', null))!.req;
  assert.ok(
    second.text.includes(`${block('The user said you were wrong in your DM: "no, the API is /v2, not /v1"')}\n\nThe user writes to you in your DM.\n</antigem-expansion>`),
    second.text,
  );
  assert.equal(t.g().pendingFeedback(raj.id), 0, 'used up in this turn');
  // editor selections travel hidden after the words: only the words are kept
  const third = (await dms.prepareSend(psReq('c1', 'wrong file<antigem-expansion command="">\nselected code\n</antigem-expansion>', false), 'CLAUDE', 'wrong file<antigem-expansion command="">\nselected code\n</antigem-expansion>', null))!.req;
  assert.ok(third.text.includes('- The user said you were wrong in your DM: "wrong file"\n'));
  const fourth = (await dms.prepareSend(psReq('c1', 'no worries, thanks', false), 'CLAUDE', 'no worries, thanks', null))!.req;
  assert.ok(!fourth.text.includes('Feedback since your last turn'));
  // a colleague's answer continues the DM: the feedback goes with it
  core.db.addSignal('praise', raj.id);
  be.script = () => 'Thanks, Lin!';
  await dms.answerInDm(core.member(raj.id)!, core.db.sessionByNative('c1')!, 'Lin answered: use /v2.');
  const last = be.to('Raj').at(-1)!;
  assert.ok(last.text.includes(`${block('The user praised your work.')}\n\nLin answered: use /v2.\nContinue where you left off with the user.`), last.text);
  assert.ok(last.text.endsWith('↪ A colleague answered'));
  // growth off: corrections are recorded but never handed over
  core.updateMember({ ...core.member(raj.id)!, growth: false });
  const off = (await dms.prepareSend(psReq('c1', 'stop doing that', false), 'CLAUDE', 'stop doing that', null))!.req;
  assert.ok(!off.text.includes('Feedback since your last turn'));
  t.close();
});

await test('chat seat: 👎 and a reply that starts like a correction reach the member\'s next turn there, once', async () => {
  const t = company('chat');
  const { core, be, raj, lin, teamChat } = t;
  t.attach();
  be.script = (who) => (who === 'Raj' ? 'Tuesday.' : 'PASS');
  core.act({ kind: 'postLine', chatId: teamChat.id, text: 'when is the release?' });
  await t.idle();
  const rajLine = core.db.lines(teamChat.id).find((l) => l.speaker === raj.id)!;
  assert.equal(rajLine.text, 'Tuesday.');
  assert.ok(!be.to('Raj')[0].text.includes('Feedback since'));
  core.act({ kind: 'react', seq: rajLine.seq, reaction: 'down' });
  be.script = (who) => (who === 'Raj' ? 'Sorry, Wednesday.' : 'PASS');
  core.act({ kind: 'postLine', chatId: teamChat.id, text: "no, it's Wednesday", replyTo: rajLine.seq });
  await t.idle();
  const second = be.to('Raj')[1].text;
  assert.ok(
    second.includes(
      block('The user reacted 👎 to your line in "Core": "Tuesday."', 'The user said you were wrong in "Core": "no, it\'s Wednesday" (about your line: "Tuesday.")'),
    ),
    second,
  );
  // its next turn: nothing again
  core.act({ kind: 'postLine', chatId: teamChat.id, text: 'thanks' });
  await t.idle();
  assert.ok(!be.to('Raj')[2].text.includes('Feedback since'));
  // a reply that is no correction, and a reply to the user's own line: no signal
  const userLine = core.db.lines(teamChat.id).find((l) => l.speaker === 'user')!;
  core.act({ kind: 'postLine', chatId: teamChat.id, text: 'great, thanks', replyTo: core.db.lines(teamChat.id).filter((l) => l.speaker === raj.id).at(-1)!.seq });
  await t.idle();
  core.act({ kind: 'postLine', chatId: teamChat.id, text: 'no, wait', replyTo: userLine.seq });
  await t.idle();
  assert.deepEqual(core.db.signalsOfKinds(['correction']).length, 1);
  assert.equal(t.g().pendingFeedback(lin.id), 0);
  t.close();
});

await test('tasks: owner turns get the feedback, reviewer turns don\'t; ISSUES then PASS reach the owner; the stats line counts them', async () => {
  const t = company('task');
  const { core, be, raj, lin } = t;
  t.attach();
  core.act({ kind: 'praise', memberId: raj.id });
  core.act({ kind: 'praise', memberId: lin.id });
  let reviews = 0;
  be.script = (who) => (who === 'Raj' ? 'Added /reset.' : who === 'Lin' ? (++reviews === 1 ? 'ISSUES: no tests' : 'PASS') : 'ok');
  const id = core.act({ kind: 'createTask', to: raj.id, title: '', brief: 'Add POST /reset. Keep it small.', doneWhen: null, reviewer: lin.id, cardChat: null, userWords: null }).id!;
  await until(() => taskSettled(core.db.task(id)!), 'the task to settle');
  await t.idle();
  assert.equal(core.db.task(id)!.status, 'done');
  const owner = be.to('Raj');
  assert.equal(owner.length, 2);
  assert.ok(owner[0].text.includes(block('The user praised your work.')), owner[0].text);
  assert.ok(owner[1].text.includes(block('Lin\'s review of #1 "Add POST /reset" found issues: "no tests"')), owner[1].text);
  const reviewer = be.to('Lin');
  assert.equal(reviewer.length, 2);
  for (const r of reviewer) assert.ok(!r.text.includes('Feedback since'), 'no feedback in a review');
  assert.deepEqual(t.g().pendingFeedbackLines(lin.id), ['The user praised your work.'], "Lin's waits for her next normal turn");
  assert.deepEqual(t.g().pendingFeedbackLines(raj.id), ['Lin\'s review of #1 "Add POST /reset" passed.']);
  // the stats line (a fresh growth: the facts are read again)
  core.growth = createGrowth(core);
  const at = dayMonth(core.db.task(id)!.updatedAt);
  assert.equal(t.g().statsLine(raj.id, lin.id), `worked together 1× · last ${at} · their reviews of you: 1 pass, 1 issues`);
  assert.equal(t.g().statsLine(lin.id, raj.id), `worked together 1× · last ${at} · your reviews of them: 1 pass, 1 issues`);
  assert.equal(t.g().statsLine(raj.id, t.ola.id), null);
  t.close();
});

await test('stats line by code: task trees (owner, reviewer, a member requester), reviews; in team_info and the persona', () => {
  const { core, raj, lin, ola } = bare('stats');
  const dec3 = new Date(2026, 11, 3, 12).getTime();
  const dec5 = new Date(2026, 11, 5, 12).getTime();
  core.db.putTask(taskRow('A', 1, raj.id, 'user', 'A', lin.id, dec3));
  core.db.putTask(taskRow('A2', 2, ola.id, raj.id, 'A', null, dec3));
  core.db.putTask(taskRow('B', 3, lin.id, raj.id, 'B', null, dec5));
  core.db.putTask(taskRow('C', 4, raj.id, 'user', 'C', null, dec5));
  for (const [kind, member, other] of [
    ['review_pass', raj.id, lin.id],
    ['review_pass', raj.id, lin.id],
    ['review_issues', raj.id, lin.id],
    ['review_pass', lin.id, raj.id],
  ])
    core.db.addSignal(kind, member, { otherId: other });
  const g = createGrowth(core);
  core.growth = g;
  const rajLin = 'worked together 2× · last 5 Dec · your reviews of them: 1 pass, 0 issues · their reviews of you: 2 pass, 1 issues';
  assert.equal(g.statsLine(raj.id, lin.id), rajLin);
  assert.equal(g.statsLine(raj.id, ola.id), 'worked together 1× · last 3 Dec');
  assert.equal(g.statsLine(lin.id, ola.id), 'worked together 1× · last 3 Dec');
  assert.deepEqual(g.statsFor(raj.id), { [lin.id]: rajLin, [ola.id]: 'worked together 1× · last 3 Dec' });
  sess(core, 's_info', raj.id, Place.DM);
  core.db.turnStarted('s_info');
  const info = ok(call(core, 's_info', 'team_info', {}));
  assert.ok(info.includes(`- Lin · Reviewer · free\n  Facts (by the app): ${rajLin}\n`), info);
  assert.ok(info.includes('- Ola · Writer · free\n  Facts (by the app): worked together 1× · last 3 Dec\n'), info);
  assert.ok(ok(call(core, 's_info', 'team_info', { about: 'lin' })).endsWith(`Teams: Core\nFacts (by the app): ${rajLin}`));
  // the persona's roster (colleagues of its teams)
  const dms = new TeamDms(core, { backend: () => undefined, mcpUrl: (p) => `http://127.0.0.1:9${p}`, mcpHeaders: () => ({}), log: () => undefined });
  const persona = dms.setupFor(core.member(raj.id)!, 's_info').instructions;
  assert.ok(persona.includes(`- Lin · Reviewer\n  Facts (by the app): ${rajLin}\n`), persona);
  assert.ok(persona.includes('team_note (remember a fact, a lesson about how you work, or a note about a person; leads: suggest a team rule)'));
  // growth not attached: no facts anywhere
  core.growth = null;
  assert.ok(!ok(call(core, 's_info', 'team_info', {})).includes('Facts (by the app)'));
  assert.ok(!dms.setupFor(core.member(raj.id)!, 's_info').instructions.includes('Facts (by the app)'));
  dms.dispose();
  core.dispose();
});

// ------------------------------------------------------------------ the journal

await test('a lesson: SELF.md + journal; the "grew" mark until the Growth tab is seen; Undo (once); forget + Undo of a note about someone', () => {
  const { core, g, raj, note, member } = bare('lesson');
  assert.equal(g.grew(raj.id), false);
  assert.equal(ok(note('s_raj', { about: 'lesson', text: 'Always say why I picked a colour.' })), 'Saved.');
  assert.equal(core.files.readMemberFile(raj.id, 'SELF.md'), '- Always say why I picked a colour.\n');
  const h = core.memberDetail(raj.id).history;
  assert.deepEqual([h[0].file, h[0].op, h[0].after, h[0].because], ['SELF.md', 'add', '- Always say why I picked a colour.', 'in a DM with the user']);
  assert.equal(g.grew(raj.id), true);
  assert.equal(core.snapshot().members.find((x) => x.member.id === raj.id)!.grew, true);
  core.act({ kind: 'growthSeen', memberId: raj.id });
  assert.equal(g.grew(raj.id), false);
  assert.equal(core.snapshot().members.find((x) => x.member.id === raj.id)!.grew, false);
  // a memory line is no "grew"
  ok(note('s_raj', { about: 'me', text: 'the repo is ~/api' }));
  assert.equal(g.grew(raj.id), false);
  // Undo the lesson
  core.act({ kind: 'undoGrowth', id: h[0].id });
  assert.equal(core.files.readMemberFile(raj.id, 'SELF.md'), '');
  assert.ok(core.db.growthRow(h[0].id)!.undoneAt! > 0);
  assert.equal(core.db.activity(1)[0].text, 'Undone: lesson · - Always say why I picked a colour.');
  assert.throws(() => core.act({ kind: 'undoGrowth', id: h[0].id }), /^Error: Already undone$/);
  assert.throws(() => core.act({ kind: 'undoGrowth', id: 99_999 }), /^Error: That change is gone$/);
  // a line edited away by hand can't be undone
  ok(note('s_raj', { about: 'lesson', text: 'Short answers.' }));
  const short = core.db.growthOf(raj.id)[0];
  core.files.writeMemberFile(raj.id, 'SELF.md', '- Shorter answers.\n');
  assert.throws(() => g.undo(short.id), /That line is not there any more/);
  // forget a note about Lin, then Undo the forget: back under ## Lin
  ok(note('s_raj', { about: 'Lin', text: 'reviews strictly' }));
  ok(note('s_raj', { about: 'Lin', text: 'wants tests first' }));
  ok(note('s_raj', { action: 'forget', about: 'Lin', text: 'strictly' }));
  const forgot = core.db.growthOf(raj.id)[0];
  assert.deepEqual([forgot.file, forgot.op], ['PEOPLE.md#Lin', 'forget']);
  assert.equal(core.files.readMemberFile(raj.id, 'PEOPLE.md'), `## Lin\n- ${today()} · wants tests first\n`);
  g.undo(forgot.id);
  assert.equal(core.files.readMemberFile(raj.id, 'PEOPLE.md'), `## Lin\n- ${today()} · wants tests first\n- ${today()} · reviews strictly\n`);
  assert.equal(core.db.activity(1)[0].text, `Undone: note about Lin · - ${today()} · reviews strictly`);
  assert.equal(member(raj.id).name, 'Raj');
  core.dispose();
});

await test('Reset growth: Self and People emptied (Memory kept), journaled; Undo brings them back with newer lines', () => {
  const { core, g, raj, note } = bare('reset');
  core.files.writeMemberFile(raj.id, 'SELF.md', '- old lesson\n');
  core.files.writeMemberFile(raj.id, 'PEOPLE.md', '## Lin\n- careful\n');
  core.files.writeMemberFile(raj.id, 'MEMORY.md', '- the repo\n');
  core.act({ kind: 'resetGrowth', memberId: raj.id });
  assert.deepEqual(
    ['SELF.md', 'PEOPLE.md', 'MEMORY.md'].map((f) => core.files.readMemberFile(raj.id, f)),
    ['', '', '- the repo\n'],
  );
  const rows = core.db.growthOf(raj.id);
  assert.deepEqual(
    rows.map((r) => [r.file, r.op, r.before, r.because]),
    [
      ['PEOPLE.md', 'reset', '## Lin\n- careful\n', 'Reset growth (by you)'],
      ['SELF.md', 'reset', '- old lesson\n', 'Reset growth (by you)'],
    ],
  );
  assert.equal(core.db.activity(1)[0].text, "Raj's growth was reset");
  // reset again: empty files are not journaled
  g.resetGrowth(raj.id);
  assert.equal(core.db.growthOf(raj.id).length, 2);
  ok(note('s_raj', { about: 'lesson', text: 'new lesson' }));
  g.undo(rows[1].id);
  assert.equal(core.files.readMemberFile(raj.id, 'SELF.md'), '- old lesson\n- new lesson\n');
  g.undo(rows[0].id);
  assert.equal(core.files.readMemberFile(raj.id, 'PEOPLE.md'), '## Lin\n- careful\n');
  assert.equal(core.db.activity(1)[0].text, 'Undone: notes about people · ## Lin - careful');
  core.dispose();
});

// ------------------------------------------------------------------ YOU.md

await test('Import from Agent Memory: each memory once (by its name), redacted, journaled under "you"; YOU.md lines, Remove + Undo', () => {
  const { core, g } = bare('you');
  core.files.writeYou('- likes tea (added by Raj, 2026-12-01)\n');
  const list = [
    { name: 'answer-style.md', description: 'Likes short answers', text: 'long text' },
    { name: 'deploy', description: '', text: '\n\nDeploy token ghp_abcdefghijklmnopqrstuvwxyz0123 is in the vault\nmore' },
    { name: 'empty', description: ' ', text: '  \n ' },
  ];
  assert.equal(g.importMemories(list), 2);
  const want = ['- likes tea (added by Raj, 2026-12-01)', '- Likes short answers (from Agent Memory: answer-style)', '- Deploy token [secret removed] is in the vault (from Agent Memory: deploy)'];
  assert.deepEqual(g.youLines(), want);
  assert.deepEqual(core.snapshot().you, want);
  assert.equal(g.importMemories(list), 0, 'each once');
  assert.deepEqual(g.youLines(), want);
  const rows = core.db.growthOf('you');
  assert.deepEqual(
    rows.map((r) => [r.file, r.op, r.after, r.because]),
    [
      ['YOU.md', 'add', want[2], 'imported from Agent Memory'],
      ['YOU.md', 'add', want[1], 'imported from Agent Memory'],
    ],
  );
  assert.ok(core.db.activity(5).some((a) => a.text === 'Imported 2 notes from Agent Memory into what members know about you'));
  core.act({ kind: 'removeYouLine', line: want[0] });
  assert.deepEqual(g.youLines(), want.slice(1));
  const removed = core.db.growthOf('you')[0];
  assert.deepEqual([removed.op, removed.before, removed.because], ['forget', want[0], 'removed by you']);
  core.act({ kind: 'removeYouLine', line: 'not there' });
  assert.equal(core.db.growthOf('you').length, 3);
  g.undo(removed.id);
  assert.deepEqual(g.youLines(), [...want.slice(1), want[0]]);
  assert.equal(core.db.activity(1)[0].memberId ?? null, null, 'about the user: no member');
  core.dispose();
});

// ------------------------------------------------------------------ team rules and ask-first lessons

await test('a lead\'s team rule: a quiet Needs-you item (≤ 1 per team) → Accept with the user\'s edit → TEAM.md + journal + the lead\'s next feedback; No', () => {
  const { core, g, raj, lin, team, note, need } = bare('rule');
  assert.equal(
    ok(note('s_raj', { about: 'team', text: 'Every API change gets a Tess review' })),
    "Suggested to the user. It goes into Core's team notes if they accept.",
  );
  const n = need('rule')!;
  assert.deepEqual([n.memberId, n.level, n.taskId ?? null, n.chatId ?? null], [raj.id, 1, null, null]);
  assert.match(n.id, /^rule-[0-9a-f]{8}-[0-9a-f]$/);
  assert.deepEqual(JSON.parse(n.payload), { item: team.id, text: 'Every API change gets a Tess review', tool: 'rule', why: 'for team Core', options: [] });
  assert.equal(core.db.activity(1)[0].text, 'Raj suggested a rule for Core: Every API change gets a Tess review');
  assert.equal(core.db.activity(1)[0].teamId, team.id);
  assert.equal(err(note('s_raj', { about: 'team', text: 'another one' })), 'Your earlier suggestion for Core still waits for the user.');
  assert.equal(err(note('s_lin', { about: 'team', text: 'mine' })), "Only a team's lead can suggest team rules. Suggest it to Raj with team_message.");
  assert.throws(() => core.act({ kind: 'answerLesson', needId: n.id, keep: true }), /Not a lesson/);
  // Accept with the user's edit
  core.act({ kind: 'answerRule', needId: n.id, accept: true, text: ' Every API change gets a Lin review ' });
  const line = `- Every API change gets a Lin review (suggested by Raj, ${today()})`;
  assert.equal(core.files.readTeamNotes(team.id), `${line}\n`);
  assert.equal(need('rule'), null, 'answered');
  const j = core.db.growthOf(raj.id)[0];
  assert.deepEqual([j.file, j.op, j.after, j.because], [`TEAM.md#${team.id}`, 'add', line, 'your suggestion, accepted by the user']);
  assert.equal(core.db.activity(1)[0].text, 'New team rule for Core: Every API change gets a Lin review');
  assert.equal(g.feedbackFor(raj), block('The user accepted your team rule for Core: "Every API change gets a Lin review"'));
  // a second click: nothing more
  core.act({ kind: 'answerRule', needId: n.id, accept: true, text: 'again' });
  assert.equal(core.files.readTeamNotes(team.id), `${line}\n`);
  // Undo takes the rule out of TEAM.md
  g.undo(j.id);
  assert.equal(core.files.readTeamNotes(team.id), '');
  assert.equal(core.db.activity(1)[0].text, `Undone: team rule (Core) · ${line}`);
  // No: TEAM.md stays, the lead hears it next turn
  ok(note('s_raj', { about: 'team', text: 'Deploy on Fridays' }));
  core.act({ kind: 'answerRule', needId: need('rule')!.id, accept: false });
  assert.equal(core.files.readTeamNotes(team.id), '');
  assert.equal(g.feedbackFor(raj), block('The user said no to your team rule suggestion for Core: "Deploy on Fridays"'));
  // a lead of two teams: the team whose chat it writes from
  const web = core.createTeam('Web', 'the site', raj.id, [raj.id, lin.id]);
  const webChat = core.db.chats().find((c) => c.teamId === web.id)!;
  sess(core, 's_raj_web', raj.id, Place.CHAT, { chatId: webChat.id });
  ok(call(core, 's_raj_web', 'team_note', { about: 'team', text: 'Pages load under 1 s' }));
  assert.equal(JSON.parse(need('rule')!.payload).item, web.id);
  ok(note('s_raj', { about: 'team', text: 'Core rule' }));
  assert.equal(core.db.openNeeds().filter((x) => x.kind === 'rule').length, 2, 'one per team');
  assert.equal(lin.id.length > 0, true);
  core.dispose();
});

await test('"Ask me before keeping a lesson": a quiet Needs-you item → Keep (edited) → SELF.md + journal + feedback; Don\'t keep', () => {
  const { core, g, raj, note, need } = bare('ask');
  core.updateMember({ ...core.member(raj.id)!, askBeforeSelf: true });
  assert.equal(ok(note('s_raj', { about: 'lesson', text: 'Use snake_case for function names.' })), 'Saved for the user to approve (they see your lessons first).');
  assert.equal(core.files.readMemberFile(raj.id, 'SELF.md'), '');
  assert.equal(core.db.growthOf(raj.id).length, 0);
  const n = need('lesson')!;
  assert.deepEqual([n.memberId, n.level], [raj.id, 1]);
  assert.match(n.id, /^lesson-[0-9a-f]{8}-[0-9a-f]$/);
  assert.deepEqual(JSON.parse(n.payload), { item: raj.id, text: 'Use snake_case for function names.', tool: 'lesson', why: 'in a DM with the user', options: [] });
  assert.throws(() => core.act({ kind: 'answerRule', needId: n.id, accept: true }), /Not a team rule suggestion/);
  core.act({ kind: 'answerLesson', needId: n.id, keep: true, text: 'Use snake_case for every function name.' });
  assert.equal(core.files.readMemberFile(raj.id, 'SELF.md'), '- Use snake_case for every function name.\n');
  const j = core.db.growthOf(raj.id)[0];
  assert.deepEqual([j.file, j.op, j.after, j.because], ['SELF.md', 'add', '- Use snake_case for every function name.', 'in a DM with the user · kept by you']);
  assert.equal(core.db.activity(1)[0].text, 'Raj learned: Use snake_case for every function name.');
  assert.equal(g.grew(raj.id), true);
  assert.equal(need('lesson'), null);
  assert.equal(g.feedbackFor(core.member(raj.id)!), block('The user kept your lesson: "Use snake_case for every function name."'));
  // Don't keep (the member's own words, redacted)
  ok(note('s_raj', { about: 'lesson', text: 'Keep token: abc123 handy' }));
  core.act({ kind: 'answerLesson', needId: need('lesson')!.id, keep: false, text: '  ' });
  assert.equal(core.files.readMemberFile(raj.id, 'SELF.md'), '- Use snake_case for every function name.\n');
  assert.equal(g.feedbackFor(core.member(raj.id)!), block('The user did not keep your lesson: "Keep [secret removed] handy"'));
  core.dispose();
});

await test('growth not attached: the page says so, the hooks do nothing', async () => {
  const t = company('none');
  const { core, dms, raj } = t;
  core.growth = null;
  assert.throws(() => core.act({ kind: 'praise', memberId: raj.id }), /Growth is not ready yet/);
  assert.equal(core.memberDetail(raj.id).feedbackWaiting, 0);
  core.db.addSignal('praise', raj.id);
  await dms.prepareSend(psReq('n1', 'hi', true), 'CLAUDE', 'hi', raj.id);
  const r = (await dms.prepareSend(psReq('n1', 'no, wrong', false), 'CLAUDE', 'no, wrong', null))!.req;
  assert.ok(!r.text.includes('Feedback since'));
  assert.equal(core.db.signalsOf(raj.id).length, 1, 'no correction recorded');
  t.close();
});

for (const r of results) console.log(r);
fs.rmSync(TMP, { recursive: true, force: true });
const failed = results.length - passed;
console.log(failed ? `${failed} failed, ${passed} passed` : `all passed · ${passed} checks`);
process.exit(failed ? 1 : 0);
