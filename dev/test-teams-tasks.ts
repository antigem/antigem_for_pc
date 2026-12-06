// Offline tests for tasks (8.3): tasks/engine.ts (the app's TeamsPhase3Test cases + guards, needs, review, reports,
// questions, cancel / retry / reassign, dropped trees, the per-request guards), tasks/tool.ts (`team_task` and its
// ownership checks), tasks/turns.ts through the scheduler (the owner's hidden task session on its work model, the brief
// card, evidence, implicit finish, news during a turn, a cut turn, the reviewer's turn, a lead that splits), `/task` in a
// chat, a member's report back to its chat seat, and held task letters. A fake agent backend answers every message by
// itself with scripted replies per member (tool calls are simulated by calling the tool directly); all in a temp folder.
//   npx esbuild dev/test-teams-tasks.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-tasks.mjs && node dist/test-teams-tasks.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ChatMessage, ToolCall, ToolType } from '../shared/model';
import { ChatKind, Place, TaskStatus, taskSettled, type NewMember, type TeamSession, type TeamTask } from '../shared/teams';
import type { McpResult } from '../src/core/mcp/server';
import type { AgentBackend, ChatState, SendRequest } from '../src/core/types';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms, type DmHostApi } from '../src/core/teams/dms';
import { call } from '../src/core/teams/mcp';
import { TOOL_LINES } from '../src/core/teams/run/persona';
import { guard, MAX_DEPTH, MAX_TASKS_PER_ROOT, qaLine, statusWord, TaskEngine, titleOf } from '../src/core/teams/tasks/engine';
import { TASK_RULES, taskEvidence } from '../src/core/teams/tasks/turns';
import { TeamCore } from '../src/core/teams/TeamCore';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-tasks-'));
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

// ------------------------------------------------------------------ a fake agent (as in test-teams-chats.ts)

interface Reply {
  text: string;
  delayMs?: number;
  calls?: ToolCall[];
  /** The chat's error when the turn ends (the agent said no credits). */
  error?: string;
}
type Script = (who: string, req: SendRequest) => Reply | string;

const msg = (role: 'USER' | 'ASSISTANT', content: string, toolCalls: ToolCall[] = []): ChatMessage =>
  ({ id: `${role}-${Math.random()}`, conversationId: 'x', role, content, toolCalls, attachments: [], isStreaming: false, createdAt: Date.now() }) as ChatMessage;
const stateOf = (messages: ChatMessage[], isStreaming: boolean) => ({ messages, isStreaming, isLoading: false, approvals: [], question: null }) as unknown as ChatState;
let callN = 0;
const tc = (toolType: ToolType, command: string, status = 'SUCCESS', exitCode: number | null = 0): ToolCall => ({
  id: `t${++callN}`,
  name: toolType.toLowerCase(),
  toolType,
  command,
  status,
  output: '',
  exitCode,
});

/** Answers every message by itself: the member is read from the setup ("# You are Raj"), the reply from the script. */
class FakeBackend {
  states = new Map<string, ChatState>();
  subs = new Map<string, Set<(s: ChatState) => void>>();
  sent: { who: string; req: SendRequest }[] = [];
  stopped: string[] = [];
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
    let rep: Reply;
    try {
      const x = this.script(who, r);
      rep = typeof x === 'string' ? { text: x } : x;
    } catch (e) {
      rep = { text: `script failed: ${(e as Error).message}` };
    }
    this.timers.set(
      r.conversationId,
      setTimeout(() => {
        this.timers.delete(r.conversationId);
        this.set(r.conversationId, [...base, msg('ASSISTANT', rep.text, rep.calls ?? [])], false, rep.error);
      }, rep.delayMs ?? 120),
    );
  }
  async stop(id: string) {
    this.stopped.push(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.set(id, this.getState(id).messages, false);
  }
  async approval() {}
  async answer() {}
  async conversationAction() {}
  set(id: string, messages: ChatMessage[], isStreaming: boolean, error?: string) {
    const s = error ? ({ ...stateOf(messages, isStreaming), error } as ChatState) : stateOf(messages, isStreaming);
    this.states.set(id, s);
    for (const cb of this.subs.get(id) ?? []) cb(s);
  }
  /** What was sent to member `who` (oldest first). */
  to(who: string) {
    return this.sent.filter((x) => x.who === who).map((x) => x.req);
  }
}

// ------------------------------------------------------------------ companies

const nm = (name: string, role: string, workModel = ''): NewMember => ({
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
  workModel,
  workEffort: '',
});

const ok = (r: McpResult) => {
  assert.notEqual(r.isError, true, r.content[0]?.type === 'text' ? r.content[0].text : '');
  return r.content[0].type === 'text' ? r.content[0].text : '';
};
const err = (r: McpResult) => {
  assert.equal(r.isError, true, r.content[0]?.type === 'text' ? r.content[0].text : '');
  return r.content[0].type === 'text' ? r.content[0].text : '';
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

/** A company with the task engine alone (no scheduler: letters wait, nothing runs). */
function bare(name: string) {
  const core = new TeamCore({ log: () => undefined }, path.join(TMP, name));
  core.start();
  const raj0 = core.createMember(nm('Raj', 'Developer'));
  const lin = core.createMember(nm('Lin', 'Reviewer'));
  const ola = core.createMember(nm('Ola', 'Writer'));
  const tess = core.createMember(nm('Tess', 'Tester'));
  const ava = core.createMember(nm('Ava', 'Designer'));
  const team = core.createTeam('Core', 'the app', raj0.id, [raj0.id, lin.id]);
  const raj = core.member(raj0.id)!;
  const e = new TaskEngine(core);
  const stops: string[] = [];
  e.stopTurn = (m, t) => stops.push(`${core.member(m)?.name} #${core.db.task(t)?.num}`);
  core.tasks = e;
  const g = core.createGroup('G', [raj.id, lin.id], raj.id);
  const user = (to: string, brief: string, extra: Partial<Parameters<TaskEngine['create']>[0]> = {}) =>
    e.create({ requester: 'user', requesterSession: null, to, title: '', brief, cardChat: g.id, ...extra });
  const letters = (to?: string) => core.db.pendingLetters().filter((l) => !to || l.to === to);
  const lines = (chatId = g.id) => core.db.lines(chatId);
  const task = (num: number) => core.db.taskByNum(num)!;
  const tool = (sid: string, args: Record<string, unknown>) => call(core, sid, 'team_task', args);
  return { core, e, stops, raj, lin, ola, tess, ava, team, g, user, letters, lines, task, tool };
}

/** A company with the scheduler, chat and task turns and a fake agent. */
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
  const be = new FakeBackend('CLAUDE');
  const api: DmHostApi = {
    backend: (a) => (a === 'CLAUDE' ? (be as unknown as AgentBackend) : undefined),
    mcpUrl: (p) => `http://127.0.0.1:9${p}`,
    mcpHeaders: () => ({ 'X-Device-Id': 'dev' }),
    log: (m) => logs.push(m),
  };
  const dms = new TeamDms(core, api);
  const raj0 = core.createMember(nm('Raj', 'Developer', 'claude-opus-work'));
  const lin = core.createMember(nm('Lin', 'Reviewer', 'lin-work'));
  const ola = core.createMember(nm('Ola', 'Writer'));
  const team = core.createTeam('Core', 'the app', raj0.id, [raj0.id, lin.id, ola.id]);
  const raj = core.member(raj0.id)!;
  const teamChat = core.db.chats().find((c) => c.kind === ChatKind.TEAM && c.teamId === team.id)!;
  let chats: TeamChats | null = null;
  const attach = () => (chats = attachChats(core, dms, api, { settleMs: 250 }));
  const idle = () =>
    until(() => !Object.keys(core.db.rounds()).length && !core.db.pendingLetters().length && chats!.scheduler.runningCount === 0, 'the company to go quiet', 30_000);
  const close = () => {
    chats?.detach();
    dms.dispose();
    core.dispose();
  };
  const said = (chatId: string) =>
    core.db.lines(chatId).map((l) => `${l.speaker === 'user' || l.speaker === 'core' ? l.speaker : (core.member(l.speaker)?.name ?? l.speaker)}${l.level}: ${l.text}`);
  const sidOf = (req: SendRequest) => core.db.sessionByNative(req.conversationId)!.id;
  const task = (num: number) => core.db.taskByNum(num)!;
  const settled = (num: number) => () => !!core.db.taskByNum(num) && taskSettled(core.db.taskByNum(num)!);
  return { core, be, api, dms, logs, raj, lin, ola, team, teamChat, attach, idle, close, said, sidOf, task, settled, chats: () => chats! };
}

/** "Nobody and no team is called "Zed". Colleagues: …" with every member once (members made in the same millisecond list in any order). */
const unknownZed = (text: string) => {
  const m = /^Nobody and no team is called "Zed"\. Colleagues: (.+)\.$/.exec(text);
  return !!m && m[1].split(', ').sort().join(',') === 'Ava,Lin,Ola,Raj,Tess';
};

// ------------------------------------------------------------------ pure (the app's TeamsPhase3Test)

const tk = (id: string, owner: string, requester: string, depth: number, parent: string | null = null): TeamTask => ({
  id,
  num: 1,
  title: id,
  brief: 'b',
  doneWhen: null,
  owner,
  team: null,
  requester,
  requesterSession: null,
  cardChat: null,
  cardSeq: null,
  parent,
  rootId: 'r',
  depth,
  needs: [],
  reviewer: null,
  status: TaskStatus.TODO,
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
  createdAt: 0,
  startedAt: null,
  doneAt: null,
  updatedAt: 0,
});

await test('guards (self, depth, back up the chain, 12 per request), status words, titles, qa lines, evidence', () => {
  assert.equal(guard('m_lin', 'user', null, [], 0), null);
  assert.equal(guard('m_raj', 'm_raj', null, [], 0), "That's you: do it yourself, or pick a colleague.");
  const root = tk('a', 'm_maya', 'user', 0);
  const child = tk('b', 'm_raj', 'm_maya', 1, 'a');
  // Raj (owner of b) may not hand work back to Maya (above him)
  assert.equal(guard('m_maya', 'm_raj', child, [child, root], 2), "That colleague is above you in this task's chain: work can't go back up. Do it yourself or ask your requester.");
  assert.equal(guard('m_tess', 'm_raj', child, [child, root], 2), null);
  const deep = tk('d', 'm_x', 'm_y', MAX_DEPTH);
  assert.equal(guard('m_z', 'm_x', deep, [deep], 3), 'Too deep: tasks can only be split 3 levels down. Do this part yourself.');
  assert.equal(guard('m_tess', 'm_raj', child, [child, root], MAX_TASKS_PER_ROOT), 'This request already has 12 tasks: finish with what you have, or tell your requester.');
  assert.deepEqual(
    ['todo', 'doing', 'waiting', 'needs_you', 'review', 'done', 'failed', 'cancelled'].map(statusWord),
    ['to do', 'doing', 'waiting', 'needs you', 'in review', 'done ✓', 'failed', 'cancelled'],
  );
  assert.equal(taskSettled({ ...tk('a', 'o', 'user', 0), status: TaskStatus.FAILED }), true);
  assert.equal(taskSettled({ ...tk('a', 'o', 'user', 0), status: TaskStatus.WAITING }), false);
  assert.equal(titleOf('Plan a password-reset feature. Use team_task three times.'), 'Plan a password-reset feature');
  assert.equal(titleOf('Fix login\nthen test it'), 'Fix login');
  assert.equal(titleOf('Ship it!  Now'), 'Ship it!');
  const long = titleOf('x'.repeat(100));
  assert.ok(long.length <= 60 && long.endsWith('…'));
  assert.equal(qaLine('', 'Raj asks: a\nb'), 'Raj asks: a b');
  assert.equal(qaLine('one', 'two'), 'one\ntwo');
  assert.equal(qaLine('z'.repeat(5_000), 'q').length, 4_000);
  assert.equal(
    taskEvidence([tc('BASH', 'npm test'), tc('BASH', 'npm run lint', 'FAILED', 1), tc('EDIT_FILE', '/p/api/reset.ts'), tc('EDIT_FILE', 'a.ts, b.ts'), tc('MCP', 'x')]),
    '2 commands (1 failed), 3 files changed (reset.ts, a.ts, b.ts), 1 other tool call',
  );
  assert.equal(taskEvidence([]), '');
  assert.equal(TOOL_LINES.team_task, 'team_task (hand work to a colleague or a team; finish, ask about or block your own tasks)');
});

// ------------------------------------------------------------------ the engine alone

await test('create: owner by name / @name / id / team (its lead), unknown names, the same brief, titles, needs, reviewer, the card', () => {
  const b = bare('create');
  const { core, e, raj, lin, ola, team, g, user, letters, task } = b;
  const t1 = user('@raj', 'Fix the login. Then test it.', { userWords: 'please fix the login' });
  assert.equal(t1.num, 1);
  assert.equal(t1.owner, raj.id);
  assert.equal(t1.title, 'Fix the login');
  assert.equal(t1.team, team.id, "the owner's first team");
  assert.equal(t1.rootId, t1.id);
  assert.equal(t1.depth, 0);
  assert.equal(task(1).status, 'todo');
  assert.equal(task(1).note, 'given to Raj');
  assert.equal(task(1).cardChat, g.id);
  const start = letters(raj.id);
  assert.equal(start.length, 1);
  assert.deepEqual([start[0].kind, start[0].taskId, start[0].from, start[0].text, start[0].priority, start[0].rootId], ['task', t1.id, 'user', 'Start task #1.', 4, t1.id]);
  // the card: one core line that knows its task
  const card = core.db.line(task(1).cardSeq!)!;
  assert.deepEqual([card.speaker, card.taskRef, card.level, card.text], ['core', t1.id, 0, '📋 #1 Fix the login · Raj · to do · given to Raj']);
  assert.ok(core.db.activity(5).some((a) => a.text === '#1 "Fix the login" given to Raj by the user'));
  // the same brief to the same member under one parent: the task that exists
  assert.equal(user('Raj', '  fix the LOGIN. then test it.').id, t1.id);
  assert.equal(task(2), null);
  // a team: its lead
  const t2 = user('Core', 'Plan the release', { title: `  ${'T'.repeat(70)}  ` });
  assert.equal(t2.owner, raj.id);
  assert.equal(t2.team, team.id);
  assert.equal(t2.title, 'T'.repeat(60));
  assert.equal(user(team.id, 'by team id').owner, raj.id);
  assert.equal(user(lin.id, 'by member id').owner, lin.id);
  assert.throws(() => user('Zed', 'x'), (x: Error) => unknownZed(x.message));
  // needs (#n, n, an id), a reviewer (never the owner), a card chat that is gone
  const t5 = user('Ola', 'Write the notes', { needs: ['#1', ' 2 ', t1.id, 'nope'], reviewer: '@lin', cardChat: 'c_gone' });
  assert.deepEqual(t5.needs, [t1.id, t2.id, t1.id]);
  assert.equal(t5.reviewer, lin.id);
  assert.equal(t5.cardChat, null);
  assert.equal(letters(ola.id).length, 0, 'it waits for what it needs');
  assert.equal(user('Lin', 'Self review', { reviewer: 'Lin' }).reviewer, null);
  // a member's task under its own: the parent waits on colleagues
  e.update({ ...task(1), status: TaskStatus.DOING });
  const kid = e.create({ requester: raj.id, requesterSession: null, to: 'Lin', title: 'Kid', brief: 'part', parent: t1.id });
  assert.equal(kid.parent, t1.id);
  assert.equal(kid.rootId, t1.id);
  assert.equal(kid.depth, 1);
  assert.equal(kid.userWords, 'please fix the login', "the user's words go down the tree");
  assert.deepEqual([task(1).status, task(1).note], ['waiting', 'waiting on colleagues']);
  core.dispose();
});

await test('create guards in the tree: to yourself, back up the chain, too deep, 12 per request', () => {
  const { core, e, raj, lin, ola, tess, ava, user } = bare('guards');
  const t1 = user('Raj', 'root');
  const mk = (requester: string, to: string, parent: string, brief: string) => e.create({ requester, requesterSession: null, to, title: '', brief, parent });
  assert.throws(() => mk(raj.id, 'Raj', t1.id, 'me'), { message: "That's you: do it yourself, or pick a colleague." });
  const t2 = mk(raj.id, 'Lin', t1.id, 'l');
  assert.throws(() => mk(lin.id, 'Raj', t2.id, 'back'), /work can't go back up/);
  const t3 = mk(lin.id, 'Ola', t2.id, 'o');
  const t4 = mk(ola.id, 'Tess', t3.id, 't');
  assert.equal(t4.depth, 3);
  assert.throws(() => mk(tess.id, 'Ava', t4.id, 'a'), { message: 'Too deep: tasks can only be split 3 levels down. Do this part yourself.' });
  for (let i = 0; i < 8; i++) mk(raj.id, i % 2 ? 'Ava' : 'Tess', t1.id, `part ${i}`);
  assert.equal(core.db.tasks((x) => x.rootId === t1.id).length, 12);
  assert.throws(() => mk(raj.id, 'Ava', t1.id, 'one more'), /already has 12 tasks/);
  void ava;
  core.dispose();
});

await test('needs: a task starts when what it needs is done; a failed need fails it and what needs that; retry', () => {
  const { core, e, lin, ola, raj, user, letters, task } = bare('needs');
  const a = user('Lin', 'A');
  const b = user('Ola', 'B', { needs: ['1'] });
  const c = user('Raj', 'C', { needs: ['#2'] });
  assert.deepEqual([letters(lin.id).length, letters(ola.id).length, letters(raj.id).length], [1, 0, 0]);
  e.ownerFinished(task(1), 'a done');
  assert.deepEqual([task(1).status, task(1).note, task(1).result], ['done', 'done', 'a done']);
  assert.equal(letters(ola.id)[0].text, 'Start task #2.');
  assert.equal(letters(raj.id).length, 0);
  e.failed(task(2), 'it broke');
  assert.deepEqual([task(2).status, task(2).note], ['failed', 'failed: it broke']);
  assert.deepEqual([task(3).status, task(3).note], ['failed', 'a task it needed did not get done']);
  // retry: B again; C waits for it once retried too
  core.db.markDelivered(letters().map((l) => l.id));
  e.retry(b.id);
  assert.deepEqual([task(2).status, task(2).note, task(2).doneAt], ['todo', 'retry', null]);
  assert.equal(letters(ola.id).length, 1);
  e.retry(c.id);
  assert.equal(task(3).status, 'todo');
  assert.equal(letters(raj.id).length, 0, 'C waits for B');
  e.ownerFinished(task(2), 'b done');
  assert.equal(letters(raj.id)[0].text, 'Start task #3.');
  e.retry(a.id);
  assert.equal(task(1).status, 'done', 'a done task is not retried');
  core.dispose();
});

await test('review: PASS → done; ISSUES → back to the owner (≤ 2 rounds), then done with issues left', () => {
  const { core, e, raj, lin, user, letters, task } = bare('review');
  const seen: string[] = [];
  e.onReview = (t, r, pass, text) => seen.push(`#${t.num} ${core.member(r)!.name} ${pass} ${text}`);
  user('Raj', 'Build it', { reviewer: 'Lin' });
  core.db.markDelivered(letters().map((l) => l.id));
  e.ownerFinished(task(1), 'built');
  assert.deepEqual([task(1).status, task(1).note, task(1).result], ['review', 'review by Lin', 'built']);
  const rl = letters(lin.id);
  assert.deepEqual([rl.length, rl[0].kind, rl[0].taskId, rl[0].from, rl[0].text, rl[0].priority], [1, 'review', task(1).id, 'core', 'Review task #1.', 3]);
  core.db.markDelivered(letters().map((l) => l.id));
  e.reviewVerdict(task(1), lin.id, 'ISSUES: no tests');
  assert.deepEqual([task(1).status, task(1).rework, task(1).note], ['doing', 1, 'review by Lin found issues']);
  const back = letters(raj.id)[0];
  assert.deepEqual([back.kind, back.from, back.text], ['task', lin.id, 'Lin reviewed your work and found issues. Fix them, then finish again:\nISSUES: no tests']);
  e.ownerFinished(task(1), 'tests added');
  e.reviewVerdict(task(1), lin.id, 'ISSUES: flaky');
  assert.equal(task(1).rework, 2);
  e.ownerFinished(task(1), 'fixed');
  e.reviewVerdict(task(1), lin.id, 'ISSUES: still flaky');
  assert.deepEqual([task(1).status, task(1).note], ['done', 'done, review issues left: ISSUES: still flaky']);
  assert.ok(task(1).doneAt);
  // a pass (markdown around it is fine); the reviewer that could not check gives no growth signal
  user('Raj', 'Second', { reviewer: 'Lin' });
  e.ownerFinished(task(2), 'ok');
  e.reviewVerdict(task(2), lin.id, '**PASS**');
  assert.deepEqual([task(2).status, task(2).note], ['done', 'reviewed by Lin: pass']);
  user('Raj', 'Third', { reviewer: 'Lin' });
  e.ownerFinished(task(3), 'ok');
  e.reviewVerdict(task(3), lin.id, 'PASS (the reviewer could not check: timeout)');
  assert.equal(task(3).status, 'done');
  assert.deepEqual(seen, ['#1 Lin false ISSUES: no tests', '#1 Lin false ISSUES: flaky', '#1 Lin false ISSUES: still flaky', '#2 Lin true **PASS**']);
  // a reviewer that is the owner is no reviewer: finishing is done at once
  user('Lin', 'Fourth', { reviewer: 'Lin' });
  e.ownerFinished(task(4), 'ok');
  assert.equal(task(4).status, 'done');
  core.dispose();
});

await test('one report to the user: the card updates in place with the children, one level-2 line in the card chat', () => {
  const { core, e, raj, lin, g, user, letters, lines, task, tool } = bare('report');
  const t1 = user('Raj', 'Plan password reset');
  e.update({ ...task(1), status: TaskStatus.DOING });
  sess(core, 's_r1', raj.id, Place.TASK, { taskId: t1.id });
  assert.equal(ok(tool('s_r1', { action: 'create', to: 'Lin', title: 'Endpoint', brief: 'Write POST /reset' })), 'Task #2 "Endpoint" given to Lin. The report comes back to you here; end your turn now if you need it.');
  assert.equal(
    ok(tool('s_r1', { action: 'create', to: 'Ola', title: 'Screen', brief: 'Draw the screen', needs: '2' })),
    'Task #3 "Screen" given to Ola, starts when #2 are done. The report comes back to you here; end your turn now if you need it.',
  );
  assert.equal(task(2).cardChat, null, "a task given from a task folds into that task's card");
  assert.equal(lines().length, 1, 'one card');
  assert.equal(lines()[0].text, '📋 #1 Plan password reset · Raj · waiting · waiting on colleagues\n   ↳ #2 Endpoint · Lin · to do\n   ↳ #3 Screen · Ola · to do');
  core.db.markDelivered(letters().map((l) => l.id));
  core.db.putTask({ ...task(2), evidence: '1 command' });
  e.ownerFinished(task(2), 'endpoint done');
  assert.equal(letters(raj.id).length, 0, 'no report while #3 is open');
  e.failed(task(3), 'no credits');
  const rep = letters(raj.id);
  assert.equal(rep.length, 1, 'ONE report for both');
  assert.deepEqual([rep[0].kind, rep[0].from, rep[0].taskId, rep[0].chatId, rep[0].replyToSession, rep[0].priority], ['report', 'core', t1.id, null, 's_r1', 3]);
  assert.equal(
    rep[0].text,
    'Report on #2 "Endpoint" · done\nSeen by the app: 1 command\nLin\'s own words (not checked): "endpoint done"\n\nReport on #3 "Screen" · failed · failed: no credits',
  );
  assert.equal(lines().length, 1);
  assert.equal(lines()[0].text, '📋 #1 Plan password reset · Raj · waiting · waiting on colleagues\n   ↳ #2 Endpoint · Lin · done ✓\n   ↳ #3 Screen · Ola · failed');
  e.ownerFinished(task(1), 'the plan is ready');
  const l = lines();
  assert.equal(l.length, 2);
  assert.equal(l[0].text, '📋 #1 Plan password reset · Raj · done ✓\n   ↳ #2 Endpoint · Lin · done ✓\n   ↳ #3 Screen · Ola · failed');
  assert.deepEqual([l[1].speaker, l[1].level, l[1].taskRef, l[1].text], ['core', 2, t1.id, 'Report on #1 "Plan password reset" · done\nRaj\'s own words (not checked): "the plan is ready"']);
  assert.equal(core.db.unreadFor(g.id, 0), 1, 'the report is the one line the user hears about');
  void lin;
  core.dispose();
});

await test('a member requester: its report goes back where it asked (a chat seat, a DM, a side chat)', () => {
  const { core, e, raj, g, letters, lines, task, tool } = bare('member-report');
  sess(core, 's_chat', raj.id, Place.CHAT, { chatId: g.id });
  sess(core, 's_dm', raj.id, Place.DM);
  sess(core, 's_side', raj.id, Place.SIDE, { chatId: 'c_side' });
  ok(tool('s_chat', { action: 'create', to: 'Lin', brief: 'Check the logs.' }));
  assert.equal(task(1).cardChat, g.id, 'given from a chat: its card is there');
  assert.equal(lines()[0].text, '📋 #1 Check the logs · Lin · to do · given to Lin');
  ok(tool('s_dm', { action: 'create', to: 'Lin', brief: 'Read the docs.' }));
  assert.equal(task(2).cardChat, null);
  ok(tool('s_side', { action: 'create', to: 'Lin', brief: 'Ask Ola.' }));
  core.db.markDelivered(letters().map((l) => l.id));
  e.ownerFinished(task(1), 'clean');
  e.ownerFinished(task(2), 'read');
  e.ownerFinished(task(3), 'asked');
  const [r1, r2, r3] = letters(raj.id);
  assert.deepEqual([r1.kind, r1.chatId, r1.taskId, r1.replyToSession], ['report', g.id, null, 's_chat']);
  assert.deepEqual([r2.chatId, r2.taskId, r2.replyToSession], [null, null, 's_dm']);
  assert.deepEqual([r3.chatId, r3.taskId, r3.replyToSession], ['c_side', null, 's_side']);
  assert.equal(lines().length, 1, 'a member requester gets no report line: it tells the chat itself');
  assert.equal(lines()[0].text, '📋 #1 Check the logs · Lin · done ✓');
  core.dispose();
});

await test('ask / block / answer: the user (needs you, a level-2 line, a Needs-you item) and a member (a question letter, team_task answer)', () => {
  const { core, raj, lin, g, user, letters, lines, task, tool } = bare('ask');
  const t1 = user('Raj', 'Set up the server');
  sess(core, 's_r1', raj.id, Place.TASK, { taskId: t1.id });
  core.db.markDelivered(letters().map((l) => l.id));
  assert.equal(ok(tool('s_r1', { action: 'ask', question: 'Which port?' })), 'Sent to the user. Their answer comes back here; end your turn now.');
  assert.deepEqual([task(1).status, task(1).question, task(1).note, task(1).qa], ['needs_you', 'Which port?', 'Raj asks: Which port?', 'Raj asks: Which port?']);
  const asked = lines()[1];
  assert.deepEqual([asked.level, asked.taskRef, asked.text], [2, t1.id, 'Raj asks about #1: Which port?\n(Answer on the task: click its card.)']);
  const needs = core.db.openNeeds();
  assert.equal(needs.length, 1);
  assert.deepEqual([needs[0].kind, needs[0].taskId, needs[0].memberId, needs[0].level], ['question', t1.id, raj.id, 3]);
  assert.deepEqual(JSON.parse(needs[0].payload), { item: t1.id, text: 'Which port?', tool: 'task', why: 'Raj asks about task #1 "Set up the server"', options: [] });
  assert.equal(core.statusLine(), 'Teams: 1 needs you');
  assert.equal(lines()[0].text, '📋 #1 Set up the server · Raj · needs you · Raj asks: Which port?');
  // the user answers on the Teams page
  core.act({ kind: 'answerTask', id: t1.id, answer: ' 8080 ' });
  assert.deepEqual([task(1).status, task(1).question, task(1).note], ['doing', null, 'the user answered']);
  assert.equal(task(1).qa, 'Raj asks: Which port?\nThe user answered (their own words): 8080');
  assert.equal(core.db.openNeeds().length, 0);
  const ans = letters(raj.id)[0];
  assert.deepEqual([ans.kind, ans.taskId, ans.from, ans.text], ['answer', t1.id, 'user', 'the user answered your question about task #1: 8080']);
  assert.throws(() => core.act({ kind: 'answerTask', id: t1.id, answer: '  ' }), /Write the answer/);
  // blocked
  assert.equal(ok(tool('s_r1', { action: 'block', reason: 'no ssh key' })), 'Sent to the user. Their answer comes back here; end your turn now.');
  assert.deepEqual([task(1).status, task(1).note], ['needs_you', 'Raj is blocked: no ssh key']);
  assert.equal(lines().at(-1)!.text, 'Raj is blocked about #1: no ssh key\n(Answer on the task: click its card.)');
  assert.equal(core.db.openNeeds().length, 1);
  assert.equal(err(tool('s_r1', { action: 'ask' })), 'Say what you need.');
  // a member requester: a question letter where it asked; only it answers
  core.act({ kind: 'answerTask', id: t1.id, answer: 'use mine' });
  ok(tool('s_r1', { action: 'create', to: 'Lin', title: 'DB', brief: 'Set up the database' }));
  sess(core, 's_l2', lin.id, Place.TASK, { taskId: task(2).id });
  core.db.markDelivered(letters().map((l) => l.id));
  assert.equal(ok(tool('s_l2', { action: 'ask', question: 'Which DB?' })), 'Sent to Raj. Their answer comes back here; end your turn now.');
  assert.deepEqual([task(2).status, task(2).note], ['waiting', 'asked Raj']);
  const q = letters(raj.id)[0];
  assert.deepEqual([q.kind, q.taskId, q.chatId, q.replyToSession, q.from], ['question', t1.id, null, 's_r1', 'core']);
  assert.equal(q.text, 'Lin asks about task #2 "DB": Which DB?\nAnswer with team_task action=answer task=2 answer=…');
  assert.equal(core.db.openNeeds().length, 0, 'a member answers it, not the user');
  assert.equal(err(tool('s_l2', { action: 'answer', task: '2', answer: 'x' })), 'Only who gave task #2 answers its questions.');
  assert.equal(err(tool('s_r1', { action: 'answer', task: '9', answer: 'x' })), 'No task 9.');
  assert.equal(err(tool('s_r1', { action: 'answer', task: '#2' })), 'Give the answer.');
  assert.equal(ok(tool('s_r1', { action: 'answer', task: '#2', answer: 'Postgres' })), 'Sent to Lin.');
  assert.deepEqual([task(2).status, task(2).qa], ['doing', 'Lin asks: Which DB?\nRaj answered: Postgres']);
  const a2 = letters(lin.id).at(-1)!;
  assert.deepEqual([a2.kind, a2.taskId, a2.from, a2.text], ['answer', task(2).id, raj.id, 'Raj answered your question about task #2: Postgres']);
  void g;
  core.dispose();
});

await test('team_task: ownership checks, update / finish / list / reassign / cancel texts, refusals', () => {
  const { core, e, raj, lin, ola, team, g, user, letters, task, tool } = bare('tool');
  const t1 = user('Raj', 'Root work');
  sess(core, 's_r1', raj.id, Place.TASK, { taskId: t1.id });
  sess(core, 's_lchat', lin.id, Place.CHAT, { chatId: g.id });
  sess(core, 's_ola', ola.id, Place.DM);
  assert.equal(err(tool('s_lchat', { action: 'finish', summary: 'x' })), 'You can only finish a task you own, from its own chat.');
  assert.equal(err(tool('s_lchat', { action: 'ask', question: 'x' })), 'Ask or block from the chat of a task you own.');
  assert.equal(err(tool('s_lchat', { action: 'update', note: 'x' })), 'Update a task you own, from its chat.');
  assert.equal(ok(tool('s_r1', { action: 'update', note: 'writing the endpoint' })), 'Noted.');
  assert.equal(task(1).note, 'writing the endpoint');
  assert.equal(err(tool('s_r1', { action: 'finish' })), 'Give a short summary of what you did.');
  assert.equal(err(tool('s_r1', { action: 'create', to: 'Lin' })), 'Give to and brief (complete on its own).');
  assert.ok(unknownZed(err(tool('s_r1', { action: 'create', to: 'Zed', brief: 'x' }))));
  assert.equal(err(tool('s_r1', { action: 'create', to: 'Raj', brief: 'x' })), "That's you: do it yourself, or pick a colleague.");
  ok(tool('s_r1', { action: 'create', to: 'Lin', title: 'Part', brief: 'a part' }));
  assert.equal(err(tool('s_r1', { action: 'finish', summary: 'all' })), 'Tasks you handed out are still open: wait for their reports first.');
  // reassign / cancel: who gave it, or its team's lead
  ok(tool('s_ola', { action: 'create', to: 'Lin', title: 'Ola asks', brief: 'for Ola' }));
  assert.equal(task(3).team, team.id, "Lin's team: Raj leads it");
  assert.equal(err(tool('s_lchat', { action: 'cancel', task: '3' })), "Only who gave task #3 (or its team's lead) can change it.");
  assert.equal(err(tool('s_r1', { action: 'reassign', task: '3', to: 'Zed' })), 'No member Zed');
  assert.equal(ok(tool('s_r1', { action: 'reassign', task: '3', to: 'Tess' })), 'Task #3 given to Tess.');
  assert.deepEqual([core.member(task(3).owner)!.name, task(3).status, task(3).note], ['Tess', 'todo', 'given to Tess']);
  assert.equal(ok(tool('s_ola', { action: 'cancel', task: '#3' })), 'Task #3 cancelled.');
  assert.equal(task(3).status, 'cancelled');
  assert.equal(err(tool('s_ola', { action: 'reassign', task: '3', to: 'Lin' })), 'The task is already cancelled');
  assert.equal(err(tool('s_ola', { action: 'cancel', task: 'k_nope' })), 'No task k_nope.');
  // list: mine and the ones I gave (not cancelled)
  assert.deepEqual(ok(tool('s_r1', { action: 'list' })).split('\n').sort(), ['#1 Root work · yours · to do', '#2 Part · given to Lin · to do']);
  assert.equal(ok(tool('s_ola', { action: 'list' })), 'No tasks.');
  assert.equal(err(tool('s_r1', { action: 'fly' })), 'action must be create, finish, ask, block, update, answer, reassign, cancel or list.');
  // finish: done at once (no reviewer)
  e.cancel(task(2).id);
  assert.equal(ok(tool('s_r1', { action: 'finish', summary: 'all done' })), 'Task #1 is done.');
  assert.deepEqual([task(1).status, task(1).result], ['done', 'all done']);
  // a routine's run is not finished with the tool
  const r = user('Raj', 'Daily digest', { routineId: 'r_1' });
  sess(core, 's_rr', raj.id, Place.TASK, { taskId: r.id });
  assert.equal(
    err(tool('s_rr', { action: 'finish', summary: 'x' })),
    "This is a routine run: don't finish it with the tool. End your turn with the message itself (it is posted as you write it), or with exactly NOTHING NEW.",
  );
  // team_info lists open tasks with their words
  assert.match(ok(call(core, 's_rr', 'team_info', {})), /Your open tasks:\n- #\d+ Daily digest · to do$/);
  // no task engine in this window
  core.tasks = null;
  assert.equal(err(tool('s_r1', { action: 'list' })), 'Teams runs in another VS Code window; try again in a moment.');
  assert.throws(() => core.act({ kind: 'cancelTask', id: t1.id }), /Teams runs in another VS Code window/);
  void letters;
  core.dispose();
});

await test('cancel cascades (letters go, running turns stop, one report line); reassign stops the old turn; dropTreeQuietly is silent', () => {
  const { core, e, stops, raj, lin, user, letters, lines, task, tool } = bare('cancel');
  const t1 = user('Raj', 'Big job');
  e.update({ ...task(1), status: TaskStatus.DOING });
  sess(core, 's_r1', raj.id, Place.TASK, { taskId: t1.id });
  ok(tool('s_r1', { action: 'create', to: 'Lin', title: 'Two', brief: 'two' }));
  ok(tool('s_r1', { action: 'create', to: 'Ola', title: 'Three', brief: 'three' }));
  sess(core, 's_l2', lin.id, Place.TASK, { taskId: task(2).id });
  e.update({ ...task(2), status: TaskStatus.DOING });
  ok(tool('s_l2', { action: 'create', to: 'Tess', title: 'Four', brief: 'four' }));
  assert.equal(task(4).parent, task(2).id);
  core.act({ kind: 'cancelTask', id: t1.id });
  for (const n of [1, 2, 3, 4]) assert.deepEqual([n, task(n).status, task(n).note], [n, 'cancelled', 'cancelled']);
  assert.equal(letters().length, 0, 'every letter of the tree went (starts and the reports to cancelled tasks)');
  assert.deepEqual(new Set(stops), new Set(['Tess #4', 'Lin #2', 'Ola #3', 'Raj #1']));
  const l = lines();
  assert.equal(l.length, 2);
  assert.equal(l[0].text, '📋 #1 Big job · Raj · cancelled\n   ↳ #2 Two · Lin · cancelled\n   ↳ #3 Three · Ola · cancelled');
  assert.deepEqual([l[1].level, l[1].text], [2, 'Report on #1 "Big job" · cancelled']);
  // retry / reassign from the page
  core.act({ kind: 'retryTask', id: t1.id });
  assert.deepEqual([task(1).status, task(1).note], ['todo', 'retry']);
  assert.equal(letters(raj.id).length, 1);
  stops.length = 0;
  core.act({ kind: 'reassignTask', id: t1.id, to: lin.id });
  assert.deepEqual([task(1).owner, task(1).status, task(1).note, task(1).sessionId], [lin.id, 'todo', 'given to Lin', null]);
  assert.deepEqual(stops, ['Raj #1']);
  assert.equal(letters(lin.id).at(-1)!.text, 'Start task #1.');
  assert.throws(() => core.act({ kind: 'reassignTask', id: 'k_nope', to: lin.id }), /No task/);
  // dropped quietly: no report, no letters, the card says cancelled
  const t5 = user('Raj', 'Old job');
  sess(core, 's_r5', raj.id, Place.TASK, { taskId: t5.id });
  ok(tool('s_r5', { action: 'create', to: 'Lin', title: 'Old part', brief: 'old part' }));
  const before = lines().length;
  e.dropTreeQuietly(t5.id, 'dropped: AntiGem closed while it waited');
  assert.deepEqual([task(5).status, task(5).note, task(6).status], ['cancelled', 'dropped: AntiGem closed while it waited', 'cancelled']);
  assert.equal(lines().length, before, 'no report line');
  assert.equal(core.db.line(task(5).cardSeq!)!.text, '📋 #5 Old job · Raj · cancelled\n   ↳ #6 Old part · Lin · cancelled');
  assert.equal(letters().filter((x) => x.rootId === t5.id).length, 0);
  core.dispose();
});

await test('≤ 5 failures in a row stop the whole request (told once in Activity)', () => {
  const { core, e, raj, user, letters, lines, task, tool } = bare('fails');
  const t1 = user('Raj', 'Many parts');
  e.update({ ...task(1), status: TaskStatus.DOING });
  sess(core, 's_r1', raj.id, Place.TASK, { taskId: t1.id });
  for (let i = 0; i < 7; i++) ok(tool('s_r1', { action: 'create', to: i % 2 ? 'Lin' : 'Ola', title: `P${i}`, brief: `part ${i}` }));
  e.failed(task(2), 'x');
  e.ownerFinished(task(3), 'fine');
  for (const n of [4, 5, 6, 7]) e.failed(task(n), 'x');
  assert.equal(task(8).status, 'todo', 'a success in between resets the count');
  e.failed(task(8), 'x');
  for (let n = 1; n <= 8; n++) assert.ok(taskSettled(task(n)), `#${n} settled`);
  assert.equal(task(1).status, 'cancelled');
  assert.equal(core.db.activity(50).filter((a) => a.text === 'A request was stopped: 5 tasks failed in a row').length, 1);
  assert.equal(letters().filter((l) => l.kind === 'report').length, 0, 'no report goes to a cancelled task');
  assert.equal(lines().filter((l) => l.level === 2).length, 1, 'the user hears once');
  core.dispose();
});

await test('createByUser: the card goes to the given chat, else the chat of the team (or of the owner’s first team); none for a member in no team', () => {
  const { core, ola, team, g, task } = bare('byuser');
  const teamChat = core.db.chats().find((c) => c.kind === ChatKind.TEAM && c.teamId === team.id)!;
  const id1 = core.act({ kind: 'createTask', to: team.id, title: 'Release', brief: 'Ship 1.2', doneWhen: 'tagged', reviewer: null, cardChat: null, userWords: null }).id!;
  assert.equal(core.db.task(id1)!.cardChat, teamChat.id);
  assert.equal(core.db.task(id1)!.userWords, 'Ship 1.2');
  assert.equal(core.db.task(id1)!.doneWhen, 'tagged');
  const id2 = core.act({ kind: 'createTask', to: ola.id, title: '', brief: 'Write docs', cardChat: g.id, userWords: 'please write docs' }).id!;
  assert.deepEqual([core.db.task(id2)!.cardChat, core.db.task(id2)!.userWords], [g.id, 'please write docs']);
  const id3 = core.act({ kind: 'createTask', to: ola.id, title: '', brief: 'Something else' }).id!;
  assert.equal(core.db.task(id3)!.cardChat, null);
  assert.equal(task(3).id, id3);
  assert.equal(core.snapshot().tasks.length, 3);
  core.dispose();
});

// ------------------------------------------------------------------ turns through the scheduler

await test('a user task runs: its own hidden session on the work model, the brief card, evidence, implicit finish, the card, one report line', async () => {
  const t = company('run');
  const { core, be, raj, teamChat } = t;
  t.attach();
  be.script = (who) =>
    who === 'Raj'
      ? { text: 'Added /reset with a rate limit.', calls: [tc('BASH', 'npm test'), tc('BASH', 'npm run lint', 'FAILED', 1), tc('EDIT_FILE', '/p/api/reset.ts')] }
      : 'ok';
  const id = core.act({ kind: 'createTask', to: raj.id, title: '', brief: 'Add POST /reset. Keep it small.', doneWhen: 'tests pass', reviewer: null, cardChat: null, userWords: null }).id!;
  await until(t.settled(1), 'the task to settle');
  await t.idle();
  const k = core.db.task(id)!;
  assert.deepEqual([k.status, k.note, k.result, k.attempts], ['done', 'done', 'Added /reset with a rate limit.', 1]);
  assert.equal(k.evidence, '2 commands (1 failed), 1 file changed (reset.ts)');
  const row = core.db.sessions(raj.id).find((s) => s.taskId === id)!;
  assert.deepEqual([row.place, row.listed, row.title, k.sessionId], [Place.TASK, false, '◆ Raj · #1', row.id]);
  const req = be.to('Raj')[0];
  assert.deepEqual([req.conversationId, req.isNew, req.modelId], [row.nativeChatId, true, 'claude-opus-work']);
  assert.match(req.setup!.instructions, /^# You are Raj/);
  for (const s of [
    'You got task #1 "Add POST /reset" from the user.',
    'The user\'s original words: "Add POST /reset. Keep it small."',
    'Brief: Add POST /reset. Keep it small.',
    'Done when: tests pass',
    TASK_RULES,
  ])
    assert.ok(req.text.includes(s), `the brief card has: ${s}`);
  assert.ok(!req.text.includes('Your identity and rules'), 'Claude has its persona as its system prompt');
  assert.ok(req.text.endsWith('</antigem-expansion>\n\nTask #1: Add POST /reset'));
  assert.deepEqual(t.said(teamChat.id), [
    'core0: 📋 #1 Add POST /reset · Raj · done ✓',
    'core2: Report on #1 "Add POST /reset" · done\nSeen by the app: 2 commands (1 failed), 1 file changed (reset.ts)\nRaj\'s own words (not checked): "Added /reset with a rate limit."',
  ]);
  const life = core.lifeOf(raj.id)[0];
  assert.deepEqual(
    [life.place, life.text, life.sessionId],
    ['task #1 "Add POST /reset"', 'status doing · 2 commands (1 failed), 1 file changed (reset.ts) · you said: "Added /reset with a rate limit."', row.id],
  );
  assert.deepEqual(
    core.db.usageRows().map((u) => [u.memberId, u.place]),
    [[raj.id, 'user']],
  );
  assert.equal(core.working.size, 0);
  assert.equal(core.isTurnLive(row.id), true, 'the grace after the turn');
  assert.equal(core.db.turnMark(row.id)!.endedAt > 0, true);
  assert.equal(core.snapshot().taskWork[id].chatId, row.nativeChatId);
  t.close();
});

await test('/task @Team: the lead splits it with needs and a reviewer, gets ONE report, finishes; the user gets one report line', async () => {
  const t = company('split');
  const { core, be, raj, lin, ola, teamChat, sidOf } = t;
  t.attach();
  const made: string[] = [];
  be.script = (who, req) => {
    if (who === 'Raj') {
      if (req.text.includes('You got task #1')) {
        made.push(ok(call(core, sidOf(req), 'team_task', { action: 'create', to: 'Lin', title: 'Write the endpoint', brief: 'Write POST /reset.', done_when: 'it answers 200' })));
        made.push(ok(call(core, sidOf(req), 'team_task', { action: 'create', to: '@ola', title: 'Test it', brief: 'Test POST /reset.', needs: '2', reviewer: 'Lin' })));
        return 'Handed out to Lin and Ola.';
      }
      return 'Both parts are done: the endpoint works and is tested.';
    }
    if (who === 'Lin') return req.text.includes('Review task #3') ? 'PASS' : { text: 'Endpoint written.', calls: [tc('EDIT_FILE', '/p/api/reset.ts')] };
    return 'Tests pass.';
  };
  core.act({ kind: 'postLine', chatId: teamChat.id, text: '/task @Core plan the password reset' });
  await until(t.settled(1), 'the request to settle', 30_000);
  await t.idle();
  assert.deepEqual(made, [
    'Task #2 "Write the endpoint" given to Lin. The report comes back to you here; end your turn now if you need it.',
    'Task #3 "Test it" given to Ola, starts when #2 are done. The report comes back to you here; end your turn now if you need it.',
  ]);
  const [t1, t2, t3] = [t.task(1), t.task(2), t.task(3)];
  assert.deepEqual([t1.owner, t1.brief, t1.userWords, t1.cardChat, t1.status], [raj.id, 'plan the password reset', '/task @Core plan the password reset', teamChat.id, 'done']);
  assert.deepEqual([t2.parent, t2.depth, t2.cardChat, t2.status, t2.doneWhen], [t1.id, 1, null, 'done', 'it answers 200']);
  assert.deepEqual([t3.needs, t3.reviewer, t3.status, t3.note], [[t2.id], lin.id, 'done', 'reviewed by Lin: pass']);
  // Ola got the results of what it needed; Lin reviewed on its talk model, in a session of its own
  const olaReq = be.to('Ola')[0];
  assert.ok(olaReq.text.includes('You got task #3 "Test it" from Raj (on the user\'s behalf).'));
  assert.ok(olaReq.text.includes('The user\'s original words: "/task @Core plan the password reset"'));
  assert.ok(olaReq.text.includes('Lin reviews it before it counts as done.'));
  assert.ok(olaReq.text.includes('Results of the tasks this one needed:\nReport on #2 "Write the endpoint" · done\nSeen by the app: 1 file changed (reset.ts)'));
  const linReqs = be.to('Lin');
  assert.equal(linReqs.length, 2);
  assert.equal(linReqs[0].modelId, 'lin-work');
  const review = linReqs[1];
  assert.equal(review.modelId, 'claude-haiku-4-5');
  assert.notEqual(review.conversationId, linReqs[0].conversationId);
  for (const s of [
    'Review task #3 "Test it", done by Ola for Raj.',
    'This task used the results of:',
    'Seen by the app: no commands or file changes',
    'Ola\'s own words (not checked): "Tests pass."',
    "Answer PASS alone if it meets the brief and 'done when'",
  ])
    assert.ok(review.text.includes(s), `the review has: ${s}`);
  assert.ok(review.text.endsWith('Review task #3: Test it'));
  // ONE report came back to Raj, in its task's session, as news
  const rajReqs = be.to('Raj');
  assert.equal(rajReqs.length, 2);
  assert.equal(rajReqs[1].conversationId, rajReqs[0].conversationId);
  assert.ok(rajReqs[1].text.includes('Task #1 "plan the password reset" continues.'));
  assert.ok(
    rajReqs[1].text.includes(
      'News:\nReport on #2 "Write the endpoint" · done\nSeen by the app: 1 file changed (reset.ts)\nLin\'s own words (not checked): "Endpoint written."\n\nReport on #3 "Test it" · done · reviewed by Lin: pass\nOla\'s own words (not checked): "Tests pass."',
    ),
  );
  assert.ok(rajReqs[1].text.endsWith('Task #1: news'));
  assert.deepEqual(t.said(teamChat.id), [
    'user0: /task @Core plan the password reset',
    'core0: 📋 #1 plan the password reset · Raj · done ✓\n   ↳ #2 Write the endpoint · Lin · done ✓\n   ↳ #3 Test it · Ola · done ✓',
    'core2: Report on #1 "plan the password reset" · done\nRaj\'s own words (not checked): "Both parts are done: the endpoint works and is tested."',
  ]);
  assert.deepEqual(core.db.rounds(), {}, '/task starts no round');
  // (Lin may start #2 while Raj's first turn still settles: compare without order)
  assert.deepEqual(
    core.db
      .usageRows()
      .map((u) => `${core.member(u.memberId)!.name} ${u.place}`)
      .sort(),
    ['Lin user', 'Lin user', 'Ola user', 'Raj user', 'Raj user'],
  );
  void ola;
  t.close();
});

await test('/task in a group: @Name, no name → the host; a refusal is a note', async () => {
  const t = company('slash');
  const { core, raj, lin } = t;
  const chats = t.attach();
  const g = core.createGroup('G', [raj.id, lin.id], raj.id);
  core.act({ kind: 'postLine', chatId: g.id, text: '/task @Lin tidy the docs' });
  core.act({ kind: 'postLine', chatId: g.id, text: '/task write the release notes' });
  assert.deepEqual([t.task(1).owner, t.task(1).brief, t.task(1).cardChat], [lin.id, 'tidy the docs', g.id]);
  assert.deepEqual([t.task(2).owner, t.task(2).brief], [raj.id, 'write the release notes']);
  await t.idle();
  chats.engine.tasks = null;
  core.act({ kind: 'postLine', chatId: g.id, text: '/task @Lin again' });
  assert.equal(t.said(g.id).at(-1), 'core0: Could not make the task: Teams runs in another VS Code window');
  assert.equal(t.said(g.id).filter((l) => l.startsWith('core2: Report on #')).length, 2, 'each user task reports once');
  t.close();
});

await test('news that arrives during a turn keeps the task open one more turn; a cut turn runs once more, then fails', async () => {
  const t = company('news');
  const { core, be, raj, lin, teamChat, sidOf } = t;
  t.attach();
  let rajTurns = 0;
  be.script = (who, req) => {
    if (who === 'Raj') {
      rajTurns++;
      if (rajTurns === 1) {
        const taskId = core.db.session(sidOf(req))!.taskId!;
        core.db.addLetter({ id: 'l_news', to: raj.id, kind: 'answer', taskId, from: lin.id, text: 'Lin answered: use port 8080.', priority: 3, createdAt: Date.now() });
        return 'Done early.';
      }
      return 'Done on port 8080.';
    }
    // (slow enough to be seen working: a reply with no words at once looks like an agent that never started)
    return { text: '', delayMs: 400 };
  };
  const id = core.act({ kind: 'createTask', to: raj.id, title: 'Server', brief: 'Start the server' }).id!;
  await until(t.settled(1), 'the task to settle');
  await t.idle();
  assert.deepEqual([core.db.task(id)!.status, core.db.task(id)!.result, core.db.task(id)!.attempts], ['done', 'Done on port 8080.', 2]);
  assert.ok(be.to('Raj')[1].text.includes('News:\nLin answered: use port 8080.'));
  // a cut turn (no words) runs once more, then the task fails
  const id2 = core.act({ kind: 'createTask', to: lin.id, title: 'Docs', brief: 'Write the docs' }).id!;
  await until(t.settled(2), 'the second task to settle');
  await t.idle();
  const k = core.db.task(id2)!;
  assert.deepEqual([k.status, k.note, k.attempts], ['failed', 'failed: no answer (done)', 2]);
  assert.equal(be.to('Lin').length, 2);
  assert.ok(be.to('Lin')[1].text.includes('Task #2 "Docs" continues.'));
  assert.equal(t.said(teamChat.id).at(-1), 'core2: Report on #2 "Docs" · failed · failed: no answer (done)');
  t.close();
});

await test('cancel stops the running turn; a "no credits" turn marks the member can\'t work (core.afterTurn)', async () => {
  const t = company('stop');
  const { core, be, raj, lin, teamChat } = t;
  const chats = t.attach();
  be.script = (who) => (who === 'Raj' ? { text: 'never', delayMs: 8_000 } : { text: '' });
  const id = core.act({ kind: 'createTask', to: raj.id, title: 'Slow', brief: 'Slow work' }).id!;
  await until(() => core.working.get(raj.id) === 'on task #1', 'Raj to work on it');
  assert.equal(core.stateLine(raj.id), 'on task #1');
  core.act({ kind: 'cancelTask', id });
  await until(() => chats.scheduler.runningCount === 0, 'the turn to stop');
  assert.equal(be.stopped.length, 1);
  assert.equal(core.db.task(id)!.status, 'cancelled');
  assert.equal(t.said(teamChat.id).at(-1), 'core2: Report on #1 "Slow" · cancelled');
  assert.match(core.lifeOf(raj.id)[0].text, /^status cancelled/);
  // a failed turn whose error says the credits are gone: Lin can't work for a while (its retry waits)
  be.script = () => ({ text: '', error: 'Insufficient credits: purchase pre-paid credits', delayMs: 400 });
  const id2 = core.act({ kind: 'createTask', to: lin.id, title: 'Broke', brief: 'Out of credits' }).id!;
  await until(() => core.blockedReason(lin.id) !== null && chats.scheduler.runningCount === 0, 'Lin to be marked');
  assert.match(core.stateLine(lin.id), /^can't work: Insufficient credits/);
  assert.deepEqual([core.db.task(id2)!.status, core.db.task(id2)!.note], ['todo', 'retrying after: Insufficient credits: purchase pre-paid credits']);
  await sleep(300);
  assert.equal(be.to('Lin').length, 1, 'the retry waits while Lin is marked');
  t.close();
});

await test('ask from a turn: needs you, the user answers on the page, the owner continues in the same session', async () => {
  const t = company('askturn');
  const { core, be, raj, teamChat, sidOf } = t;
  t.attach();
  be.script = (who, req) => {
    if (who !== 'Raj') return 'ok';
    if (req.text.includes('You got task #1')) {
      ok(call(core, sidOf(req), 'team_task', { action: 'ask', question: 'Which port?' }));
      return 'I asked the user.';
    }
    return `Running on port ${req.text.includes('8080') ? '8080' : '?'}.`;
  };
  const id = core.act({ kind: 'createTask', to: raj.id, title: 'Server', brief: 'Start the server' }).id!;
  await until(() => core.db.task(id)!.status === 'needs_you' && t.chats().scheduler.runningCount === 0, 'the question');
  assert.equal(core.db.openNeeds().length, 1);
  assert.equal(t.said(teamChat.id).at(-1), 'core2: Raj asks about #1: Which port?\n(Answer on the task: click its card.)');
  core.act({ kind: 'answerTask', id, answer: '8080' });
  await until(t.settled(1), 'the task to settle');
  await t.idle();
  const k = core.db.task(id)!;
  assert.deepEqual([k.status, k.result, k.qa], ['done', 'Running on port 8080.', 'Raj asks: Which port?\nThe user answered (their own words): 8080']);
  const second = be.to('Raj')[1];
  assert.ok(second.text.includes('News:\nthe user answered your question about task #1: 8080'));
  assert.equal(core.db.openNeeds().length, 0);
  void raj;
  t.close();
});

await test('a member asks in a chat: its task report comes back as its next line there (level 2, "the work you handed out came back")', async () => {
  const t = company('seat');
  const { core, be, raj, lin, sidOf } = t;
  t.attach();
  const g = core.createGroup('G', [raj.id, lin.id], raj.id);
  be.script = (who, req) => {
    if (who === 'Raj') {
      if (req.text.includes('The work you handed out came back')) return 'Lin checked the logs: all clean.';
      ok(call(core, sidOf(req), 'team_task', { action: 'create', to: 'Lin', title: 'Check the logs', brief: 'Check the server logs for errors.' }));
      return 'Lin is on it.';
    }
    return 'Logs are clean.';
  };
  core.act({ kind: 'postLine', chatId: g.id, text: 'check the logs please' });
  await until(() => t.said(g.id).length >= 4, 'the report line', 30_000);
  await t.idle();
  assert.deepEqual(t.said(g.id), [
    'user0: check the logs please',
    'core0: 📋 #1 Check the logs · Lin · done ✓',
    'Raj2: Lin is on it.',
    'Raj2: Lin checked the logs: all clean.',
  ]);
  const second = be.to('Raj')[1];
  assert.ok(second.text.includes('Report on #1 "Check the logs" · done\nLin\'s own words (not checked): "Logs are clean."'));
  assert.ok(second.text.includes('Tell the chat the outcome in a few lines.'));
  assert.equal(second.conversationId, be.to('Raj')[0].conversationId, 'its chat seat');
  t.close();
});

await test('a side-chat answer to a member asking from its task is news on that task', async () => {
  const t = company('sideask');
  const { core, be, raj, lin, sidOf } = t;
  t.attach();
  be.script = (who, req) => {
    if (who === 'Raj') {
      if (req.text.includes('You got task #1')) {
        ok(call(core, sidOf(req), 'team_message', { to: 'Lin', text: 'Which port do we use?' }));
        return 'Asked Lin.';
      }
      return 'Using 8080 as Lin said.';
    }
    return '8080';
  };
  const id = core.act({ kind: 'createTask', to: raj.id, title: 'Port', brief: 'Pick the port' }).id!;
  await until(t.settled(1), 'the task to settle', 30_000);
  await t.idle();
  const k = core.db.task(id)!;
  assert.deepEqual([k.status, k.result, k.attempts], ['done', 'Using 8080 as Lin said.', 2]);
  assert.ok(be.to('Raj')[1].text.includes('News:\nLin answered in your side chat: "8080"'));
  void lin;
  t.close();
});

await test('held task letters wait for Continue or Drop; Drop cancels the tree quietly', async () => {
  const t = company('held');
  const { core, be, raj, teamChat } = t;
  // a task from before this window ran members
  const early = new TaskEngine(core);
  const k = early.create({ requester: 'user', requesterSession: null, to: raj.id, title: 'Old', brief: 'Old work', cardChat: teamChat.id });
  await sleep(5);
  t.attach();
  await until(() => core.db.held().count === 1, 'the held view');
  assert.deepEqual(core.db.held(), { count: 1, places: ['Raj · task #1'] });
  await sleep(300);
  assert.equal(be.sent.length, 0, 'nothing runs by itself');
  core.act({ kind: 'dropHeld' });
  assert.deepEqual([core.db.task(k.id)!.status, core.db.task(k.id)!.note], ['cancelled', 'dropped: AntiGem closed while it waited']);
  assert.deepEqual(t.said(teamChat.id), ['core0: 📋 #1 Old · Raj · cancelled'], 'no report');
  assert.equal(core.db.pendingLetters().length, 0);
  t.close();
  // Continue: it runs
  const c2 = company('held2');
  const k2 = new TaskEngine(c2.core).create({ requester: 'user', requesterSession: null, to: c2.raj.id, title: 'Old', brief: 'Old work', cardChat: null });
  await sleep(5);
  c2.attach();
  await until(() => c2.core.db.held().count === 1, 'the held view');
  c2.be.script = () => 'Picked it up.';
  c2.core.act({ kind: 'continueHeld' });
  await until(c2.settled(1), 'the held task to run');
  assert.equal(c2.core.db.task(k2.id)!.status, 'done');
  c2.close();
});

await test('the per-request turn guard: a request that used 40 member turns fails', async () => {
  const t = company('turns');
  const { core, be, raj, teamChat } = t;
  const chats = t.attach();
  core.setMemberPaused(raj.id, true);
  const id = core.act({ kind: 'createTask', to: raj.id, title: 'Endless', brief: 'Endless work' }).id!;
  core.db.putTask({ ...core.db.task(id)!, attempts: 40 });
  core.setMemberPaused(raj.id, false);
  chats.scheduler.kick();
  await until(t.settled(1), 'the guard');
  await t.idle();
  assert.deepEqual([core.db.task(id)!.status, core.db.task(id)!.note], ['failed', 'failed: this request used its 40 member turns']);
  assert.equal(be.to('Raj').length, 0);
  assert.equal(t.said(teamChat.id).at(-1), 'core2: Report on #1 "Endless" · failed · failed: this request used its 40 member turns');
  t.close();
});

for (const r of results) console.log(r);
fs.rmSync(TMP, { recursive: true, force: true });
const failed = results.length - passed;
console.log(failed ? `${failed} failed, ${passed} passed` : `all passed · ${passed} checks`);
process.exit(failed ? 1 : 0);
