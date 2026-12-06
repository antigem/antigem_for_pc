// Tasks: port of the app's data/teams/tasks/TaskEngine.kt (docs/teams/04-tasks.md), the one way work is handed out.
// Creates them (with the guards), starts them when their owner is free and what they need is done, takes results and
// reviews, and sends whoever asked ONE report when everything it handed out from the same place has settled. Every
// change updates the task's card in place (one core line per top task in its chat, children folded under it).
// Runs in the window that runs members (attachChats sets it as core.tasks). A reviewer's verdict is a growth signal for
// the owner (8.4, core.growth), routine runs (8.6, onRoutineSettled → timers/routines.ts). No notifications (VS Code has none).
import { randomBytes } from 'node:crypto';
import { ChatKind, Place, TaskStatus, taskSettled, type Letter, type TeamTask } from '../models';
import type { TeamCore, TeamTasksApi } from '../TeamCore';
import { growthOf } from '../growth/growth';

export const MAX_DEPTH = 3;
export const MAX_TASKS_PER_ROOT = 12;
export const MAX_TURNS_PER_ROOT = 40;
export const MAX_FAILS_IN_ROW = 5;
export const MAX_REWORK = 2;

/** Every task (the store's default limit is for pages). */
const ALL = 1_000_000;
/** Needs-you items of task questions (`taskq_<task>_<time>`). */
const QUESTION_NEED = 'taskq_';

export interface NewTask {
  requester: string;
  requesterSession: string | null;
  /** A member or team (id or name). */
  to: string;
  title: string;
  brief: string;
  doneWhen?: string | null;
  /** Task numbers or ids that must be done first. */
  needs?: string[];
  reviewer?: string | null;
  parent?: string | null;
  cardChat?: string | null;
  userWords?: string | null;
  /** A run of this routine (docs/teams/04-tasks.md § Recurring). */
  routineId?: string | null;
}

// ------------------------------------------------------------------ pure helpers (dev/test-teams-tasks.ts)

/** Why a new task for owner under parent may not be made (null: it may). ancestors: tasks above, nearest first. */
export function guard(owner: string, requester: string, parent: TeamTask | null, ancestors: TeamTask[], tasksInRoot: number): string | null {
  if (owner === requester) return "That's you: do it yourself, or pick a colleague.";
  const depth = (parent?.depth ?? -1) + 1;
  if (depth > MAX_DEPTH) return `Too deep: tasks can only be split ${MAX_DEPTH} levels down. Do this part yourself.`;
  if (ancestors.some((a) => a.owner === owner || a.requester === owner))
    return "That colleague is above you in this task's chain: work can't go back up. Do it yourself or ask your requester.";
  if (tasksInRoot >= MAX_TASKS_PER_ROOT) return `This request already has ${MAX_TASKS_PER_ROOT} tasks: finish with what you have, or tell your requester.`;
  return null;
}

export function statusWord(s: string): string {
  switch (s) {
    case TaskStatus.TODO:
      return 'to do';
    case TaskStatus.DOING:
      return 'doing';
    case TaskStatus.WAITING:
      return 'waiting';
    case TaskStatus.NEEDS_YOU:
      return 'needs you';
    case TaskStatus.REVIEW:
      return 'in review';
    case TaskStatus.DONE:
      return 'done ✓';
    case TaskStatus.FAILED:
      return 'failed';
    default:
      return 'cancelled';
  }
}

/** A title from a brief: its first sentence, at most 60 characters. */
export function titleOf(brief: string): string {
  const first = (brief.trim().split(/(?<=[.!?])\s|\n/)[0] ?? '').trim().replace(/\.+$/, '');
  return first.length <= 60 ? first : `${first.slice(0, 57).trimEnd()}…`;
}

/** One more question or answer on a task (the newest 4,000 characters are kept). */
export function qaLine(cur: string, line: string): string {
  const all = (cur.trim() ? `${cur.trimEnd()}\n` : '') + line.replace(/\n/g, ' ');
  return all.slice(Math.max(0, all.length - 4_000));
}

const letterId = () => `l_${randomBytes(6).toString('hex')}`;
const newTaskId = () => `k_${randomBytes(5).toString('hex')}`;
const flat = (s: string) => s.split(' ').join('').toLowerCase();

export class TaskEngine implements TeamTasksApi {
  /** Root id → tasks that failed in a row there. */
  private readonly failsInRow = new Map<string, number>();
  /** Look at the letters soon (attachChats: the scheduler's kick). */
  kick: () => void = () => undefined;
  /** Stops memberId's running turn on taskId (cancel, reassign; attachChats: TaskTurns.stop). */
  stopTurn: (memberId: string, taskId: string) => void = () => undefined;
  /** A routine's run settled: its words go to the routine's chat, no report (timers/routines.ts). */
  onRoutineSettled: ((t: TeamTask) => void) | null = null;
  /** A reviewer's verdict (also told to core.growth: review signals for the owner and the stats line). */
  onReview: ((t: TeamTask, reviewer: string, pass: boolean, text: string) => void) | null = null;

  constructor(private readonly core: TeamCore) {}

  private all(where: (t: TeamTask) => boolean): TeamTask[] {
    return this.core.db.tasks(where, ALL);
  }

  private post(l: Omit<Letter, 'id' | 'createdAt'>) {
    this.core.db.addLetter({ ...l, id: letterId(), createdAt: Date.now() });
    this.core.bump();
  }

  ancestorsOf(t: TeamTask | null): TeamTask[] {
    const out: TeamTask[] = [];
    let p = t;
    while (p && out.length < 10) {
      out.push(p);
      p = p.parent ? this.core.db.task(p.parent) : null;
    }
    return out;
  }

  // ------------------------------------------------------------------ create and start

  /** A new task (throws with the guard's or the lookup's words). The same brief to the same member under one parent: the task that exists. */
  create(n: NewTask): TeamTask {
    const c = this.core;
    const bare = n.to.trim().replace(/^@/, '');
    const team = c.teams.find((x) => x.id === n.to || flat(x.name) === flat(bare)) ?? null;
    const owner = (team?.lead ? c.member(team.lead) : null) ?? c.member(bare);
    if (!owner) throw new Error(`Nobody and no team is called "${n.to}". Colleagues: ${c.members.map((m) => m.name).join(', ')}.`);
    const parent = n.parent ? c.db.task(n.parent) : null;
    const root = parent?.rootId ?? null;
    const inRoot = root ? this.all((x) => x.rootId === root).length : 0;
    const why = guard(owner.id, n.requester, parent, this.ancestorsOf(parent), inRoot);
    if (why) throw new Error(why);
    // the same brief to the same member under one parent: the task that exists (a routine's runs are each their own)
    if (!n.routineId) {
      const same = this.all((x) => x.owner === owner.id && x.status !== TaskStatus.CANCELLED).find(
        (x) => (x.parent ?? null) === (n.parent ?? null) && x.requester === n.requester && x.brief.trim().toLowerCase() === n.brief.trim().toLowerCase(),
      );
      if (same) return same;
    }
    const needs = (n.needs ?? [])
      .map((k) => {
        const s = k.trim();
        const byNum = /^#?-?\d+$/.test(s) ? c.db.taskByNum(parseInt(s.replace(/^#/, ''), 10)) : null;
        return (byNum ?? c.db.task(s))?.id ?? null;
      })
      .filter((x): x is string => !!x);
    const r = n.reviewer?.trim() ? c.member(n.reviewer.trim().replace(/^@/, ''))?.id : null;
    const reviewer = r && r !== owner.id ? r : null;
    const id = newTaskId();
    const now = Date.now();
    const title = n.title.trim().slice(0, 60);
    const cardChat = n.cardChat && c.db.chat(n.cardChat) ? n.cardChat : null;
    let t: TeamTask = {
      id,
      num: c.db.nextTaskNum(),
      title: title.trim() ? title : titleOf(n.brief),
      brief: n.brief.trim().slice(0, 8_000),
      doneWhen: n.doneWhen?.trim() || null,
      owner: owner.id,
      team: team?.id ?? owner.teams[0] ?? null,
      requester: n.requester,
      requesterSession: n.requesterSession ?? null,
      cardChat,
      cardSeq: null,
      parent: parent?.id ?? null,
      rootId: root ?? id,
      depth: (parent?.depth ?? -1) + 1,
      needs,
      reviewer,
      status: TaskStatus.TODO,
      note: `given to ${owner.name}`,
      result: '',
      evidence: '',
      question: null,
      sessionId: null,
      attempts: 0,
      rework: 0,
      userWords: n.userWords ?? parent?.userWords ?? null,
      qa: '',
      routineId: n.routineId ?? null,
      createdAt: now,
      startedAt: null,
      doneAt: null,
      updatedAt: now,
    };
    if (cardChat) {
      const seq = c.db.addLine({ chatId: cardChat, speaker: 'core', text: this.cardText(t), taskRef: t.id, level: 0, mentions: [], createdAt: now });
      t = { ...t, cardSeq: seq };
    }
    c.db.putTask(t);
    c.db.addActivity('task', `#${t.num} "${t.title}" given to ${owner.name} by ${this.nameOf(t.requester)}`, { memberId: owner.id, taskId: t.id });
    if (parent?.status === TaskStatus.DOING) c.db.putTask({ ...parent, status: TaskStatus.WAITING, note: 'waiting on colleagues', updatedAt: Date.now() });
    this.dispatchIfReady(t);
    this.refreshCards(t);
    return t;
  }

  /** A routine's run: the user set it up, so it is the user's task (no card: the result goes to the routine's chat). */
  startRoutineRun(n: { memberId: string; title: string; brief: string; userWords: string; routineId: string }): string {
    return this.create({ requester: 'user', requesterSession: null, to: n.memberId, title: n.title, brief: n.brief, userWords: n.userWords, routineId: n.routineId }).id;
  }

  /** The user's task from the Teams page: its card goes to cardChat, else the chat of the team it is for (or the owner's first team). */
  createByUser(n: { to: string; title: string; brief: string; doneWhen: string | null; reviewer: string | null; cardChat: string | null; userWords: string | null }): string {
    const c = this.core;
    const bare = n.to.trim().replace(/^@/, '');
    const team = c.teams.find((x) => x.id === n.to || flat(x.name) === flat(bare)) ?? null;
    const tid = team?.id ?? c.member(bare)?.teams[0] ?? null;
    const chat = n.cardChat ?? (tid ? (c.db.chats().find((x) => x.kind === ChatKind.TEAM && x.teamId === tid)?.id ?? null) : null);
    return this.create({
      requester: 'user',
      requesterSession: null,
      to: n.to,
      title: n.title,
      brief: n.brief,
      doneWhen: n.doneWhen,
      reviewer: n.reviewer,
      cardChat: chat,
      userWords: n.userWords?.trim() || n.brief.trim(),
    }).id;
  }

  /** Starts t when every task it needs is done (else it waits in To do); a need that did not get done fails it. */
  dispatchIfReady(t0: TeamTask) {
    const c = this.core;
    const t = c.db.task(t0.id);
    if (!t || t.status !== TaskStatus.TODO) return;
    const needs = t.needs.map((id) => c.db.task(id)).filter((x): x is TeamTask => !!x);
    if (needs.some((x) => !taskSettled(x))) return;
    if (needs.some((x) => x.status !== TaskStatus.DONE)) {
      this.update({ ...t, status: TaskStatus.FAILED, note: 'a task it needed did not get done' });
      this.settle(c.db.task(t.id)!);
      return;
    }
    this.post({ to: t.owner, kind: 'task', taskId: t.id, from: t.requester, text: `Start task #${t.num}.`, priority: 4, rootId: t.rootId });
    this.kick();
  }

  // ------------------------------------------------------------------ results

  /** The owner's turn ended with summary (its own words) and the evidence the app saw. */
  ownerFinished(t: TeamTask, summary: string) {
    if (taskSettled(t)) return;
    if (t.reviewer && this.core.member(t.reviewer)) {
      this.update({ ...t, status: TaskStatus.REVIEW, result: summary.slice(0, 12_000), note: `review by ${this.nameOf(t.reviewer)}` });
      this.post({ to: t.reviewer, kind: 'review', taskId: t.id, from: 'core', text: `Review task #${t.num}.`, priority: 3, rootId: t.rootId });
      this.kick();
    } else {
      this.update({ ...t, status: TaskStatus.DONE, result: summary.slice(0, 12_000), note: 'done', doneAt: Date.now() });
      this.settle(this.core.db.task(t.id)!);
    }
  }

  /** A review cut by a pause: the reviewer gets it again when it is back. */
  reviewLater(t: TeamTask) {
    if (t.status !== TaskStatus.REVIEW || !t.reviewer) return;
    this.post({ to: t.reviewer, kind: 'review', taskId: t.id, from: 'core', text: `Review task #${t.num}.`, priority: 3, rootId: t.rootId });
  }

  /** A reviewer's verdict: PASS, or ISSUES (back to the owner, at most MAX_REWORK rounds, then done with issues left). */
  reviewVerdict(t: TeamTask, reviewer: string, text: string) {
    if (taskSettled(t)) return;
    const pass = text.trim().replace(/^[*# ]+/, '').toUpperCase().startsWith('PASS');
    if (!text.startsWith('PASS (the reviewer could not check')) {
      growthOf(this.core)?.onReview(t, reviewer, pass, text);
      this.onReview?.(t, reviewer, pass, text);
    }
    if (pass) {
      this.update({ ...t, status: TaskStatus.DONE, note: `reviewed by ${this.nameOf(reviewer)}: pass`, doneAt: Date.now() });
      this.settle(this.core.db.task(t.id)!);
    } else if (t.rework >= MAX_REWORK) {
      this.update({ ...t, status: TaskStatus.DONE, note: `done, review issues left: ${text.slice(0, 160)}`, doneAt: Date.now() });
      this.settle(this.core.db.task(t.id)!);
    } else {
      this.update({ ...t, status: TaskStatus.DOING, rework: t.rework + 1, note: `review by ${this.nameOf(reviewer)} found issues` });
      this.post({
        to: t.owner,
        kind: 'task',
        taskId: t.id,
        from: reviewer,
        text: `${this.nameOf(reviewer)} reviewed your work and found issues. Fix them, then finish again:\n${text}`,
        priority: 3,
        rootId: t.rootId,
      });
      this.kick();
    }
  }

  failed(t: TeamTask, why: string) {
    if (taskSettled(t)) return;
    this.update({ ...t, status: TaskStatus.FAILED, note: `failed: ${why.slice(0, 160)}` });
    this.settle(this.core.db.task(t.id)!);
  }

  /**
   * A task settled: its card, the tasks that needed it, and — when everything its requester handed out from the same
   * place has settled — one report to the requester.
   */
  settle(t: TeamTask) {
    const c = this.core;
    this.refreshCards(t);
    this.dropQuestion(t.id);
    // a routine's run: its words go to the routine's chat (or nowhere: NOTHING NEW), no report
    if (t.routineId && !t.parent) {
      this.onRoutineSettled?.(t);
      return;
    }
    const fails = t.status === TaskStatus.FAILED ? (this.failsInRow.get(t.rootId) ?? 0) + 1 : 0;
    this.failsInRow.set(t.rootId, fails);
    if (fails >= MAX_FAILS_IN_ROW) this.stopTree(t.rootId, `${MAX_FAILS_IN_ROW} tasks failed in a row`);
    for (const d of this.all((x) => x.status === TaskStatus.TODO && x.needs.includes(t.id))) this.dispatchIfReady(d);
    const siblings = this.all(
      (x) => (x.parent ?? null) === (t.parent ?? null) && x.requester === t.requester && (x.requesterSession ?? null) === (t.requesterSession ?? null) && x.rootId === t.rootId,
    );
    if (siblings.some((x) => !taskSettled(x))) return;
    const report = this.reportOf(siblings.sort((a, b) => a.num - b.num));
    if (t.requester === 'user') {
      const chat = t.cardChat ?? siblings.find((x) => x.cardChat)?.cardChat ?? null;
      if (chat) c.db.addLine({ chatId: chat, speaker: 'core', text: report, taskRef: t.id, level: 2, mentions: [], createdAt: Date.now() });
      c.bump();
      return;
    }
    const row = t.requesterSession ? c.db.session(t.requesterSession) : null;
    // asked from its own task that is over already (cancelled with the tree): nobody reads it there
    const place = row?.place === Place.TASK && row.taskId ? c.db.task(row.taskId) : null;
    if (place && taskSettled(place)) return;
    this.post({
      to: t.requester,
      kind: 'report',
      from: 'core',
      text: report,
      priority: 3,
      rootId: t.rootId,
      taskId: row?.place === Place.TASK ? (row.taskId ?? null) : null,
      chatId: row && (row.place === Place.CHAT || row.place === Place.SIDE) ? (row.chatId ?? null) : null,
      replyToSession: row?.id ?? null,
    });
    this.kick();
  }

  /** "Report on #12 … · done · reviewed …": what the app saw first, then the owner's own words, labelled as such. */
  reportOf(tasks: TeamTask[]): string {
    const out: string[] = [];
    tasks.forEach((t, i) => {
      if (i > 0) out.push('');
      out.push(`Report on #${t.num} "${t.title}" · ${t.status}${t.note.trim() && t.note !== t.status ? ` · ${t.note}` : ''}`);
      if (t.evidence.trim()) out.push(`Seen by the app: ${t.evidence}`);
      if (t.result.trim()) out.push(`${this.nameOf(t.owner)}'s own words (not checked): "${t.result.slice(0, 1_500)}"`);
    });
    return out.join('\n').trim();
  }

  // ------------------------------------------------------------------ questions

  /** The owner asks its requester (the user: Needs you, on the card; a member: a letter where it asked). */
  ask(t0: TeamTask, question: string, blocked = false) {
    const c = this.core;
    const label = blocked ? 'is blocked' : 'asks';
    // kept on the task: the reviewer reads the questions and answers too
    const t: TeamTask = { ...t0, qa: qaLine(t0.qa, `${this.nameOf(t0.owner)} ${label}: ${question.slice(0, 1_000)}`) };
    if (t.requester === 'user') {
      this.update({ ...t, status: TaskStatus.NEEDS_YOU, question: question.slice(0, 2_000), note: `${this.nameOf(t.owner)} ${label}: ${question.slice(0, 100)}` });
      if (t.cardChat) {
        const text = `${this.nameOf(t.owner)} ${label} about #${t.num}: ${question}\n(Answer on the task: click its card.)`;
        c.db.addLine({ chatId: t.cardChat, speaker: 'core', text, taskRef: t.id, level: 2, mentions: [], createdAt: Date.now() });
      }
      this.dropQuestion(t.id);
      c.db.putNeed({
        id: `${QUESTION_NEED}${t.id}_${Date.now().toString(36)}`,
        kind: 'question',
        memberId: t.owner,
        taskId: t.id,
        chatId: null,
        payload: JSON.stringify({ item: t.id, text: question.slice(0, 2_000), tool: 'task', why: `${this.nameOf(t.owner)} ${label} about task #${t.num} "${t.title}"`, options: [] }),
        level: 3,
      });
      c.bump();
      return;
    }
    this.update({ ...t, status: TaskStatus.WAITING, question: question.slice(0, 2_000), note: `asked ${this.nameOf(t.requester)}` });
    const row = t.requesterSession ? c.db.session(t.requesterSession) : null;
    this.post({
      to: t.requester,
      kind: 'question',
      from: 'core',
      priority: 3,
      rootId: t.rootId,
      text: `${this.nameOf(t.owner)} ${label} about task #${t.num} "${t.title}": ${question}\nAnswer with team_task action=answer task=${t.num} answer=…`,
      taskId: row?.place === Place.TASK ? (row.taskId ?? null) : null,
      chatId: row && (row.place === Place.CHAT || row.place === Place.SIDE) ? (row.chatId ?? null) : null,
      replyToSession: row?.id ?? null,
    });
    this.kick();
  }

  /** from (the user or the requesting member) answers t's question: the owner continues with it. */
  answerFrom(t: TeamTask, answer: string, from: string) {
    if (taskSettled(t)) return;
    const who = from === 'user' ? 'The user answered (their own words)' : `${this.nameOf(from)} answered`;
    this.update({ ...t, status: TaskStatus.DOING, question: null, note: `${this.nameOf(from)} answered`, qa: qaLine(t.qa, `${who}: ${answer.slice(0, 1_000)}`) });
    this.dropQuestion(t.id);
    this.post({ to: t.owner, kind: 'answer', taskId: t.id, from, priority: 3, rootId: t.rootId, text: `${this.nameOf(from)} answered your question about task #${t.num}: ${answer}` });
    this.kick();
  }

  /** The task's open Needs-you question goes (answered, settled, given to someone else). */
  private dropQuestion(taskId: string) {
    for (const n of this.core.db.openNeeds()) if (n.taskId === taskId && n.id.startsWith(QUESTION_NEED)) this.core.db.resolveNeed(n.id);
  }

  // ------------------------------------------------------------------ the user's controls (TeamTasksApi)

  /** The user answers a task's question (Needs you). */
  answer(taskId: string, answer: string) {
    const t = this.core.db.task(taskId);
    if (!t) throw new Error('No task');
    if (!answer.trim()) throw new Error('Write the answer');
    this.answerFrom(t, answer.trim(), 'user');
  }

  /** Cancels the task and everything under it; a running turn on it stops. */
  cancel(taskId: string) {
    const c = this.core;
    const t0 = c.db.task(taskId);
    if (!t0 || taskSettled(t0)) return;
    for (const k of this.all((x) => x.parent === t0.id)) this.cancel(k.id);
    const t = c.db.task(taskId) ?? t0;
    this.update({ ...t, status: TaskStatus.CANCELLED, note: 'cancelled' });
    const pending = c.db.pendingLetters().filter((l) => l.taskId === t.id);
    if (pending.length) c.db.markDelivered(pending.map((l) => l.id));
    this.stopTurn(t.owner, t.id);
    this.settle(c.db.task(t.id)!);
  }

  retry(taskId: string) {
    const t = this.core.db.task(taskId);
    if (!t || (t.status !== TaskStatus.FAILED && t.status !== TaskStatus.CANCELLED)) return;
    this.failsInRow.set(t.rootId, 0);
    this.update({ ...t, status: TaskStatus.TODO, note: 'retry', doneAt: null });
    this.dispatchIfReady(this.core.db.task(t.id)!);
  }

  /** Gives the task to another member (throws: no task, no such member, already settled). */
  reassign(taskId: string, to: string) {
    const c = this.core;
    const t = c.db.task(taskId);
    if (!t) throw new Error('No task');
    const m = c.member(to.trim().replace(/^@/, ''));
    if (!m) throw new Error(`No member ${to}`);
    if (taskSettled(t)) throw new Error(`The task is already ${t.status}`);
    this.stopTurn(t.owner, t.id);
    this.dropQuestion(t.id);
    this.update({ ...t, owner: m.id, sessionId: null, status: TaskStatus.TODO, note: `given to ${m.name}` });
    this.dispatchIfReady(c.db.task(t.id)!);
  }

  /**
   * The user dropped work that waited from before this window ran members: every open task of the tree is cancelled
   * without reports or letters (nobody is woken by it).
   */
  dropTreeQuietly(rootId: string, why: string) {
    const c = this.core;
    for (const t of this.all((x) => x.rootId === rootId && !taskSettled(x))) {
      c.db.putTask({ ...t, status: TaskStatus.CANCELLED, note: why, updatedAt: Date.now() });
      this.dropQuestion(t.id);
      this.refreshCards(t);
    }
    const pending = c.db.pendingLetters().filter((l) => l.rootId === rootId);
    if (pending.length) c.db.markDelivered(pending.map((l) => l.id));
    c.bump();
  }

  private stopTree(rootId: string, why: string) {
    for (const t of this.all((x) => x.rootId === rootId && !taskSettled(x))) this.cancel(t.id);
    this.core.db.addActivity('task', `A request was stopped: ${why}`);
  }

  // ------------------------------------------------------------------ cards

  update(t: TeamTask) {
    this.core.db.putTask({ ...t, updatedAt: Date.now() });
    this.refreshCards(t);
  }

  /** The card of this task, and of every task above it that has one (children fold into their parent's card). */
  refreshCards(t: TeamTask) {
    const c = this.core;
    let cur: TeamTask | null = c.db.task(t.id) ?? t;
    let guard = 0;
    while (cur && guard++ < 6) {
      if (cur.cardChat && cur.cardSeq != null) c.db.updateLineText(cur.cardSeq, this.cardText(cur));
      cur = cur.parent ? c.db.task(cur.parent) : null;
    }
    c.bump();
  }

  cardText(t: TeamTask): string {
    let s = `📋 #${t.num} ${t.title} · ${this.nameOf(t.owner)} · ${statusWord(t.status)}`;
    if (t.note.trim() && !taskSettled(t)) s += ` · ${t.note.slice(0, 80)}`;
    const kids = this.all((x) => x.parent === t.id).sort((a, b) => a.num - b.num);
    for (const k of kids) s += `\n   ↳ #${k.num} ${k.title.slice(0, 40)} · ${this.nameOf(k.owner)} · ${statusWord(k.status)}`;
    return s;
  }

  nameOf(id: string | null | undefined): string {
    if (id == null) return 'nobody';
    if (id === 'user') return 'the user';
    if (id === 'core') return 'AntiGem';
    const m = this.core.member(id);
    return m && m.id === id ? m.name : 'a former member';
  }

  /** Turns spent on a request's whole tree (the per-request budget). */
  turnsInRoot(rootId: string): number {
    return this.all((x) => x.rootId === rootId).reduce((n, t) => n + t.attempts, 0);
  }
}
