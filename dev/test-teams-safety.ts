// Offline tests for Teams safety + Needs you (8.5): safety/policy.ts (levels, outward, risky, folders, team tools,
// Always keys), safety/broker.ts (Needs-you items that a turn waits on, Allow once / Always / Deny, cancel, stale items,
// raised access under the ceiling), safety/needs.ts (setup, budget, question answers), safety/budget.ts, and through the
// scheduler with a fake agent that asks for approvals: a group turn and a task turn waiting on the user, the daily budget
// holding member-started work, a pause stopping a running task turn (back to To do without using a try) and resuming.
//   npx esbuild dev/test-teams-safety.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-teams-safety.mjs && node dist/test-teams-safety.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AgentKind, ChatMessage } from '../shared/model';
import type { ApprovalView } from '../shared/protocol';
import { TaskStatus, taskSettled, type NewMember } from '../shared/teams';
import type { AgentBackend, ChatState, SendRequest } from '../src/core/types';
import { attachChats, type TeamChats } from '../src/core/teams/chats';
import { TeamDms, type DmHostApi } from '../src/core/teams/dms';
import { TeamBroker, approvalPayload } from '../src/core/teams/safety/broker';
import { budgetExhausted, today } from '../src/core/teams/safety/budget';
import { addBudgetNeed, answerNeed } from '../src/core/teams/safety/needs';
import { describeApproval } from '../src/core/jarvis/controller';
import { decide } from '../src/core/teams/safety/policy';
import { TeamCore } from '../src/core/teams/TeamCore';

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-teams-safety-'));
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

// ------------------------------------------------------------------ approvals as the backends show them

let keyN = 0;
const bash = (cmd: string): ApprovalView => ({
  key: `a${++keyN}`,
  agent: 'CLAUDE',
  icon: 'terminal',
  title: 'Run a command?',
  subtitle: 'Bash',
  preview: `$ ${cmd}`,
  primary: { id: 'allow', label: 'Allow' },
  secondary: [],
  always: [],
  denyLabel: 'Deny',
  denyPlaceholder: '',
});
const edit = (file: string): ApprovalView => ({ ...bash(''), key: `a${++keyN}`, icon: 'edit', title: 'Edit a file?', subtitle: 'Edit', target: file, preview: '+ x' });
const mcp = (tool: string): ApprovalView => ({ ...bash(''), key: `a${++keyN}`, icon: 'mcp', title: 'Use a tool?', subtitle: tool, preview: null });

// ------------------------------------------------------------------ a fake agent that may ask first

interface Reply {
  text: string;
  delayMs?: number;
  /** Asked before it answers: the reply comes once every one is answered. */
  approvals?: ApprovalView[];
}
type Script = (who: string, req: SendRequest) => Reply | string;

const msg = (role: 'USER' | 'ASSISTANT', content: string): ChatMessage =>
  ({ id: `${role}-${Math.random()}`, conversationId: 'x', role, content, toolCalls: [], attachments: [], isStreaming: false, createdAt: Date.now() }) as ChatMessage;
const stateOf = (messages: ChatMessage[], isStreaming: boolean, approvals: ApprovalView[] = []) => ({ messages, isStreaming, isLoading: false, approvals, question: null }) as unknown as ChatState;

class FakeBackend {
  states = new Map<string, ChatState>();
  subs = new Map<string, Set<(s: ChatState) => void>>();
  sent: { who: string; req: SendRequest }[] = [];
  stopped: string[] = [];
  answered: { chatId: string; key: string; deny: boolean; note?: string }[] = [];
  pending = new Map<string, { base: ChatMessage[]; rep: Reply; left: ApprovalView[] }>();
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
    const x = this.script(who, r);
    const rep = typeof x === 'string' ? { text: x } : x;
    const left = [...(rep.approvals ?? [])];
    this.pending.set(r.conversationId, { base, rep, left });
    this.set(r.conversationId, base, true, left);
    if (!left.length) this.finishSoon(r.conversationId);
  }
  private finishSoon(id: string) {
    const p = this.pending.get(id);
    if (!p) return;
    this.timers.set(
      id,
      setTimeout(() => {
        this.timers.delete(id);
        this.pending.delete(id);
        this.set(id, [...p.base, msg('ASSISTANT', p.rep.text)], false);
      }, p.rep.delayMs ?? 120),
    );
  }
  async stop(id: string) {
    this.stopped.push(id);
    clearTimeout(this.timers.get(id));
    this.timers.delete(id);
    this.pending.delete(id);
    this.set(id, this.getState(id).messages, false);
  }
  async approval(chatId: string, key: string, _choice?: string, deny?: boolean, note?: string) {
    this.answered.push({ chatId, key, deny: !!deny, note });
    const p = this.pending.get(chatId);
    if (!p) return;
    p.left = p.left.filter((a) => a.key !== key);
    if (deny) p.rep = { ...p.rep, text: `${p.rep.text} (without it)` };
    this.set(chatId, p.base, true, p.left);
    if (!p.left.length) this.finishSoon(chatId);
  }
  async answer() {}
  async conversationAction() {}
  set(id: string, messages: ChatMessage[], isStreaming: boolean, approvals: ApprovalView[] = []) {
    const s = stateOf(messages, isStreaming, approvals);
    this.states.set(id, s);
    for (const cb of this.subs.get(id) ?? []) cb(s);
  }
}

const nm = (name: string, role: string, agent: AgentKind = 'CLAUDE', access = 'edit'): NewMember => ({
  name,
  agent,
  role,
  about: '',
  model: 'claude-haiku-4-5',
  effort: '',
  soul: '',
  access,
  folder: null,
  look: { kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' },
  workModel: '',
  workEffort: '',
});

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
  const raj = core.createMember(nm('Raj', 'Developer'));
  const lin = core.createMember(nm('Lin', 'Reviewer'));
  let chats: TeamChats | null = null;
  const attach = () => (chats = attachChats(core, dms, api, { settleMs: 250 }));
  const close = () => {
    chats?.detach();
    dms.dispose();
    core.dispose();
  };
  const needs = (kind?: string) => core.db.openNeeds().filter((n) => !kind || n.kind === kind);
  return { core, be, logs, raj, lin, attach, close, needs, chats: () => chats! };
}

// ------------------------------------------------------------------ policy (pure)

await test('policy: levels, outward at every level, risky, folders, team tools, Always keys', () => {
  const d = (access: string, a: ApprovalView, folders: string[] = [], keys: string[] = []) =>
    decide({ access: access as 'edit', approval: a, folders, allowed: (k) => keys.includes(k) });
  assert.equal(d('edit', bash('git push origin main')).verdict, 'ask');
  assert.equal(d('edit', bash('git push origin main')).outward, true);
  assert.equal(d('edit', bash('git push origin main')).key, 'Bash(git push)');
  assert.equal(d('full', bash('git push')).verdict, 'ask');
  assert.equal(d('full', bash('git push'), [], ['Bash(git push)']).verdict, 'allow');
  assert.equal(d('edit', bash('npm test')).verdict, 'allow');
  assert.equal(d('edit', bash('rm -rf build')).verdict, 'ask');
  assert.equal(d('auto', bash('rm -rf build')).verdict, 'ask');
  assert.equal(d('full', bash('rm -rf build')).verdict, 'allow');
  assert.equal(d('auto', bash('npm test')).verdict, 'allow');
  assert.equal(d('talk', bash('ls')).verdict, 'deny');
  assert.equal(d('talk', bash('git push')).verdict, 'deny');
  assert.equal(d('read', bash('cat README.md')).verdict, 'allow');
  assert.equal(d('read', bash('npm test')).verdict, 'deny');
  assert.equal(d('edit', bash('curl -X POST https://example.com/api')).verdict, 'ask');
  assert.equal(d('edit', bash('curl https://example.com')).verdict, 'allow');
  // its own team tools, even talk-only
  assert.equal(d('talk', mcp('mcp__team__team_info')).verdict, 'allow');
  // MCP tools that send ask
  assert.equal(d('full', mcp('mcp__slack__send_message')).verdict, 'ask');
  // edits: inside its folder at Edit, outside asks
  assert.equal(d('edit', edit('/work/app/src/a.ts'), ['/work/app']).verdict, 'allow');
  assert.equal(d('edit', edit('/etc/hosts'), ['/work/app']).verdict, 'ask');
  assert.equal(d('auto', edit('/etc/hosts'), ['/work/app']).verdict, 'allow');
  // Claude's card: the command, then "# <description>"; its usual commit has the push after a heredoc
  const commit = bash(`git add a.ts && git commit -m "$(cat <<'EOF'\nfix: a\nEOF\n)" && git push origin main\n# Commit and push`);
  assert.equal(d('edit', commit).verdict, 'ask');
  assert.equal(d('auto', commit).outward, true);
  assert.equal(d('edit', bash('git status\n# Show the status')).key, 'Bash(git status)');
  // "Always" on a chained command remembers that exact command, not its first words
  assert.equal(d('edit', bash('cd /work/app && git push origin main')).key, 'Bash(git push)');
  assert.equal(d('edit', bash('git status && git push')).key, 'Bash(git status && git push)');
  assert.equal(d('edit', bash('cd /work/app && npm test && git push')).key, 'Bash(npm test && git push)');
  assert.equal(d('edit', bash('cd /work/app && rm -rf ~'), [], ['Bash(cd)', 'Bash(cd /work/app)']).verdict, 'ask');
  assert.equal(d('edit', bash('git status; git push'), [], ['Bash(git status)']).verdict, 'ask');
  assert.equal(d('edit', bash('cd /work/app && git push'), [], ['Bash(git push)']).verdict, 'allow');
  // a read is one line
  assert.equal(d('read', bash('cat a.txt\nnode run.js')).verdict, 'deny');
  assert.equal(d('read', bash('cat a.txt\n# Show it')).verdict, 'allow');
  // Jarvis' view of the same cards (its own risk rules): the whole command, a one-line summary
  assert.equal(describeApproval(commit).risk, 'RISKY');
  assert.equal(describeApproval(commit).summary, `run the command: git add a.ts && git commit -m "$(cat <<'EOF' …`);
  assert.equal(describeApproval(bash('ls\nrm x')).risk, 'RISKY');
  assert.equal(describeApproval(bash('ls\nnode x.js')).risk, 'NORMAL');
  assert.equal(describeApproval(bash('git status\n# Show the status')).risk, 'READ');
  assert.equal(describeApproval(bash('git status\n# Show the status')).summary, 'run the command: git status');
});

// ------------------------------------------------------------------ the broker

await test('broker: an outward request waits in Needs you; Allow once / Always / Deny; cancel; stale items; activity', async () => {
  const c = company('broker');
  const { core, raj } = c;
  const b = new TeamBroker(core);
  const ask = (a: ApprovalView, chatId = 'n1') => b.approve({ member: raj, approval: a, folders: ['/w'], why: 'in Core', taskId: null, chatId });
  // within its level: at once, no item
  assert.deepEqual(ask(bash('npm test')), { allow: true });
  assert.equal(c.needs().length, 0);
  // outward: an item with who, what, why, the key
  const r1 = ask(bash('git push origin main'));
  assert.ok('wait' in r1);
  const n1 = c.needs('approval');
  assert.equal(n1.length, 1);
  assert.equal(n1[0].memberId, raj.id);
  assert.equal(n1[0].chatId, 'n1');
  assert.equal(n1[0].level, 3);
  const p1 = approvalPayload(n1[0])!;
  assert.equal(p1.key, 'Bash(git push)');
  assert.equal(p1.outward, true);
  assert.equal(p1.text, 'run the command: git push origin main');
  assert.match(p1.why, /^in Core · it reaches outside/);
  assert.match(p1.detail ?? '', /git push origin main/);
  b.answer(n1[0].id, 'approve');
  assert.deepEqual(await (r1 as { wait: Promise<unknown> }).wait, { allow: true });
  assert.equal(c.needs().length, 0);
  // once only: the next push asks again
  const r2 = ask(bash('git push'));
  const r3 = ask(bash('git push --tags'), 'n2');
  assert.ok('wait' in r2 && 'wait' in r3);
  assert.equal(c.needs('approval').length, 2);
  // Always: remembered for Raj + "Bash(git push)"; the other waiting push goes too
  b.answer(c.needs('approval')[0].id, 'always');
  assert.deepEqual(await r2.wait, { allow: true });
  assert.deepEqual(await r3.wait, { allow: true });
  assert.equal(c.needs().length, 0);
  assert.deepEqual(core.db.allowRules(), [[raj.id, 'Bash(git push)']]);
  assert.deepEqual(ask(bash('git push origin x')), { allow: true });
  // ...for Raj only
  assert.ok('wait' in b.approve({ member: c.lin, approval: bash('git push'), folders: [], why: 'in Core', taskId: null, chatId: 'n3' }));
  // Deny: the member is told
  const r4 = ask(bash('npm publish'));
  const id4 = c.needs('approval').find((n) => n.memberId === raj.id)!.id;
  b.answer(id4, 'deny');
  const v4 = (await (r4 as { wait: Promise<{ allow: boolean; note?: string }> }).wait);
  assert.equal(v4.allow, false);
  assert.match(v4.note ?? '', /^The user said no/);
  // cancel (the request went away by itself): the item goes
  const r5 = ask(bash('docker push img'));
  assert.ok('wait' in r5);
  assert.equal(c.needs('approval').filter((n) => n.memberId === raj.id).length, 1);
  r5.cancel();
  assert.equal(c.needs('approval').filter((n) => n.memberId === raj.id).length, 0);
  // a new window running members: earlier items (Lin's) have no turn any more
  new TeamBroker(core).dropStale();
  assert.equal(c.needs('approval').length, 0);
  // a second answer of the same item does nothing
  b.answer(id4, 'approve');
  const act = core.db.activity(50).map((a) => a.text);
  assert.ok(act.some((t) => t === 'Raj wants to run the command: git push origin main → asks you'), act.join('\n'));
  assert.ok(act.some((t) => t === 'You always allow Raj: run the command: git push'), act.join('\n'));
  assert.ok(act.some((t) => t === 'You refused Raj: run the command: npm publish'), act.join('\n'));
  // talk-only: refused with the note, no item
  const talk = core.createMember(nm('Tia', 'Writer', 'CLAUDE', 'talk'));
  const rt = b.approve({ member: talk, approval: bash('ls'), folders: [], why: 'in Core', taskId: null, chatId: 'n9' });
  assert.deepEqual(rt, { allow: false, note: 'You are talk-only here. Do not use tools; just reply.' });
  c.close();
});

await test('broker: "fewer questions for a while" raises Edit members, never above their highest level', () => {
  const c = company('raise');
  const { core, raj } = c;
  const b = new TeamBroker(core);
  const rm = () => b.decision({ member: core.member(raj.id)!, approval: bash('rm -rf build'), folders: [] }).verdict;
  assert.equal(rm(), 'ask');
  core.saveCompany({ ...core.files.readCompany(), raiseTo: 'full' });
  // its highest level is Edit (made at Edit)
  assert.equal(rm(), 'ask');
  core.updateMember({ ...core.member(raj.id)!, accessCeiling: 'full' });
  assert.equal(rm(), 'allow');
  // outward still asks at Full
  assert.equal(b.decision({ member: core.member(raj.id)!, approval: bash('git push'), folders: [] }).verdict, 'ask');
  c.close();
});

// ------------------------------------------------------------------ Needs-you answers, setup, budget

await test('setup: an Antigravity member asks once; Add them / Not now land in company.json; never again', () => {
  const c = company('setup');
  const { core } = c;
  assert.equal(c.needs('setup').length, 0);
  core.createMember(nm('Ada', 'Researcher', 'AGY'));
  core.createMember(nm('Bo', 'Researcher', 'AGY'));
  const s = c.needs('setup');
  assert.equal(s.length, 1);
  assert.equal(s[0].id, 'setup-AGY');
  assert.match(JSON.parse(s[0].payload).text, /^Add the Teams tools to Antigravity\?/);
  core.act({ kind: 'answerNeed', needId: 'setup-AGY', action: 'allow' });
  assert.equal(core.files.readCompany().globalTools.AGY, 'allowed');
  assert.equal(c.needs('setup').length, 0);
  core.askGlobalToolsOnce('AGY');
  core.askGlobalToolsOnce('CLAUDE');
  assert.equal(c.needs('setup').length, 0);
  c.close();
});

await test('budget: used / lifted for today / off; one item a day; "No limit today"', () => {
  const c = company('budget');
  const { core, raj } = c;
  core.saveCompany({ ...core.files.readCompany(), dayTurnCap: 2 });
  const use = (place: string) => core.db.addUsage({ turnId: `u${Math.random()}`, memberId: raj.id, place, tokensIn: 0, tokensOut: 0, tokensCached: 0 });
  use('user');
  use('user');
  use('free');
  assert.equal(budgetExhausted(core), false);
  use('free');
  assert.equal(budgetExhausted(core), true);
  assert.deepEqual(core.snapshot().usedToday, { all: 4, free: 2 });
  addBudgetNeed(core);
  addBudgetNeed(core);
  const items = c.needs('budget');
  assert.equal(items.length, 1);
  assert.equal(items[0].id, `budget-${today()}`);
  answerNeed(core, items[0].id, 'raise');
  assert.equal(core.files.readCompany().capRaisedOn, today());
  assert.equal(budgetExhausted(core), false);
  // "Wait until tomorrow" (or a lift) keeps it away for the rest of the day
  addBudgetNeed(core);
  assert.equal(c.needs('budget').length, 0);
  core.saveCompany({ ...core.files.readCompany(), capRaisedOn: null, dayTurnCap: 0 });
  assert.equal(budgetExhausted(core), false);
  c.close();
});

// ------------------------------------------------------------------ through the scheduler

await test('a group turn: the outward request waits in Needs you, the answer (from the Teams page) lets it run', async () => {
  const c = company('group');
  const { core, be, raj } = c;
  c.attach();
  be.script = (who) => (who === 'Raj' ? { text: 'Pushed.', approvals: [bash('npm test'), bash('git push origin main')] } : 'ok');
  const g = core.createGroup('G', [raj.id], raj.id);
  core.act({ kind: 'postLine', chatId: g.id, text: 'push it please' });
  await until(() => c.needs('approval').length === 1, 'the push to wait in Needs you');
  // the ordinary command was answered at once
  assert.deepEqual(
    be.answered.map((a) => a.deny),
    [false],
  );
  const n = c.needs('approval')[0];
  assert.equal(approvalPayload(n)!.why.split(' · ')[0], 'in G');
  assert.equal(core.snapshot().needs, 1);
  assert.match(core.statusLine() ?? '', /1 needs you/);
  // the turn waits (not timed out, still running)
  await sleep(400);
  assert.equal(c.chats().scheduler.runningCount, 1);
  core.act({ kind: 'answerNeed', needId: n.id, action: 'approve' });
  await until(() => core.db.lines(g.id).some((l) => l.speaker === raj.id), "Raj's line");
  assert.equal(core.db.lines(g.id).find((l) => l.speaker === raj.id)!.text, 'Pushed.');
  assert.equal(be.answered.length, 2);
  assert.equal(be.answered[1].deny, false);
  assert.equal(c.needs().length, 0);
  c.close();
});

await test('a task turn: Deny reaches the agent with the note; the why names the task and who asked', async () => {
  const c = company('task');
  const { core, be, raj } = c;
  c.attach();
  be.script = (who) => (who === 'Raj' ? { text: 'Done, but not published.', approvals: [bash('npm publish')] } : 'ok');
  core.act({ kind: 'createTask', to: raj.id, title: 'Release', brief: 'Release the package.', doneWhen: null, reviewer: null, cardChat: null, userWords: null });
  await until(() => c.needs('approval').length === 1, 'the publish to wait');
  const n = c.needs('approval')[0];
  assert.equal(n.taskId, core.db.taskByNum(1)!.id);
  assert.match(approvalPayload(n)!.why, /^for task #1 "Release", asked by you · it reaches outside/);
  core.act({ kind: 'answerNeed', needId: n.id, action: 'deny' });
  await until(() => taskSettled(core.db.taskByNum(1)!), 'the task to settle');
  const ans = be.answered.find((a) => a.deny)!;
  assert.match(ans.note ?? '', /^The user said no/);
  assert.equal(core.db.taskByNum(1)!.status, TaskStatus.DONE);
  c.close();
});

await test('budget through the scheduler: member-started work waits (one item), the user\'s own goes on', async () => {
  const c = company('budget-run');
  const { core, be, raj, lin } = c;
  core.saveCompany({ ...core.files.readCompany(), dayTurnCap: 1 });
  core.db.addUsage({ turnId: 'u1', memberId: raj.id, place: 'free', tokensIn: 0, tokensOut: 0, tokensCached: 0 });
  c.attach();
  be.script = () => 'fine';
  const g = core.createGroup('G2', [raj.id, lin.id], raj.id);
  // Lin writes to Raj in the group on her own: work a member started
  core.db.addLetter({ id: 'l_free', to: raj.id, kind: 'message', chatId: g.id, from: lin.id, text: 'Raj, look at this', priority: 5, createdAt: Date.now() });
  core.kick?.();
  await until(() => c.needs('budget').length === 1, 'the budget item');
  await sleep(300);
  assert.equal(be.sent.length, 0);
  assert.equal(core.db.pendingLetters().length, 1);
  // the user's own message still gets an answer (Lin hosts nothing here: Raj is the host)
  core.db.markDelivered(['l_free']);
  core.act({ kind: 'postLine', chatId: g.id, text: 'hello' });
  await until(() => core.db.lines(g.id).some((l) => l.speaker === raj.id), "Raj's answer to the user");
  c.close();
});

await test('pause: a running task turn stops, the task goes back to To do without using a try, Resume finishes it', async () => {
  const c = company('pause');
  const { core, be, raj } = c;
  c.attach();
  let slow = true;
  be.script = (who) => (who === 'Raj' ? { text: 'All done.', delayMs: slow ? 4_000 : 100 } : 'ok');
  core.act({ kind: 'createTask', to: raj.id, title: 'Long job', brief: 'Do the long job.', doneWhen: null, reviewer: null, cardChat: null, userWords: null });
  await until(() => core.db.taskByNum(1)!.status === TaskStatus.DOING && be.sent.length === 1, 'the task to run');
  core.act({ kind: 'pauseMember', id: raj.id, paused: true });
  await until(() => be.stopped.length === 1, 'the turn to stop');
  await until(() => core.db.taskByNum(1)!.status === TaskStatus.TODO, 'the task back in To do');
  const t = core.db.taskByNum(1)!;
  assert.equal(t.attempts, 0);
  assert.equal(t.note, 'Raj was paused');
  await sleep(500);
  assert.equal(be.sent.length, 1);
  slow = false;
  core.act({ kind: 'pauseMember', id: raj.id, paused: false });
  await until(() => core.db.taskByNum(1)!.status === TaskStatus.DONE, 'the task to finish after Resume');
  assert.ok(core.db.activity(50).some((a) => a.text === 'Raj was paused'));
  c.close();
});

await test('Pause everyone from another window (only the file changes): the running turn stops too', async () => {
  const c = company('pause-all');
  const { core, be, raj } = c;
  c.attach();
  be.script = (who) => (who === 'Raj' ? { text: 'x', delayMs: 4_000 } : 'ok');
  core.act({ kind: 'createTask', to: raj.id, title: 'Job', brief: 'Do it.', doneWhen: null, reviewer: null, cardChat: null, userWords: null });
  await until(() => be.sent.length === 1, 'the task to run');
  // another window wrote company.json: this one reloads (as its stamp watcher does)
  const other = new TeamCore({ log: () => undefined }, core.files.root);
  other.saveCompany({ ...other.files.readCompany(), paused: true });
  core.reload();
  await until(() => be.stopped.length === 1, 'the turn to stop');
  other.dispose();
  c.close();
});

for (const r of results) console.log(r);
console.log(`${passed}/${results.length} passed`);
fs.rmSync(TMP, { recursive: true, force: true });
process.exit(passed === results.length ? 0 : 1);
