// Growth (docs/teams/05-growth.md): port of the app's data/teams/growth/Growth.kt. Feedback recorded by code
// (reactions, corrections, praise, reviews, answers to suggestions) reaches the member's next normal turn with a nudge
// to save a lasting lesson; every change a member makes to its files is journaled with Undo; leads suggest team rules
// the user accepts; a lesson waits in Needs you when the user asked to see lessons first. No nightly run.
//
// The module functions take the core (team_note uses them in any window). TeamGrowth (createGrowth) is `core.growth`:
// the Teams page's growth actions (TeamGrowthApi) plus the hooks the turns call (feedbackFor, onDmMessage,
// onChatReply, onReview, statsLine); code reaches it with growthOf(core) and does nothing while it is null.
import { randomUUID } from 'node:crypto';
import { Place, type ChatLine, type GrowthRow, type Member, type NeedRow, type Signal, type TeamChat, type TeamTask } from '../models';
import type { TeamCore, TeamGrowthApi } from '../TeamCore';
import { redact } from '../mcp';
import * as GrowthText from './text';

export const UP = 'up';
export const DOWN = 'down';
export const CORRECTION = 'correction';
export const PRAISE = 'praise';
export const REVIEW_PASS = 'review_pass';
export const REVIEW_ISSUES = 'review_issues';
export const RULE_YES = 'rule_yes';
export const RULE_NO = 'rule_no';
export const LESSON_YES = 'lesson_yes';
export const LESSON_NO = 'lesson_no';
export const FEEDBACK: ReadonlySet<string> = new Set([UP, DOWN, CORRECTION, PRAISE, REVIEW_PASS, REVIEW_ISSUES, RULE_YES, RULE_NO, LESSON_YES, LESSON_NO]);

export const SELF_MAX_LINES = 40;
export const SELF_MAX_CHARS = 3_000;
export const PERSON_MAX_LINES = 12;
export const PEOPLE_MAX_CHARS = 6_000;
export const MEMORY_MAX_LINES = 120;
export const MEMORY_MAX_CHARS = 8_000;
/** At most this many feedback items in one turn (the newest). */
const FEEDBACK_MAX = 8;
/** The stats line's facts are read again after this long. */
const FACTS_MS = 20_000;

/** A member by id only (a line's speaker "user" / "core" is never a member, whatever the members are called). */
const byId = (core: TeamCore, id: string | null | undefined): Member | null => (id ? (core.members.find((m) => m.id === id) ?? null) : null);

const name = (core: TeamCore, id: string | null | undefined) => byId(core, id)?.name ?? 'A former member';

/** A signal's data (JSON; the app's Growth.data: only the given keys, text ≤ 600 and ref ≤ 300 chars). */
function data(o: { text?: string | null; where?: string | null; ref?: string | null; task?: string | null; team?: string | null }): string {
  const d: Record<string, string> = {};
  if (o.text != null) d.text = GrowthText.clip(o.text, 600);
  if (o.where != null) d.where = o.where;
  if (o.ref != null) d.ref = GrowthText.clip(o.ref, 300);
  if (o.task != null) d.task = o.task;
  if (o.team != null) d.team = o.team;
  return JSON.stringify(d);
}

const chatWhere = (core: TeamCore, chatId: string) => {
  const chat = core.db.chat(chatId);
  return chat ? `in "${chat.title}"` : 'in a chat';
};

// ------------------------------------------------------------------ journal, files

/** One row of the member's growth journal (the store tells every window; the Growth tab lists it with Undo). */
export function journal(core: TeamCore, memberId: string, file: string, op: string, before: string | null, after: string | null, because: string | null): number {
  const id = core.db.addGrowth(memberId, file, op, before, after, because);
  core.bump();
  return id;
}

/** SELF.md, PEOPLE.md#Name, MEMORY.md, notes/x.md, YOU.md, TEAM.md#teamId. */
export function read(core: TeamCore, memberId: string, file: string): string {
  if (file === 'YOU.md') return core.files.readYou();
  if (file.startsWith('TEAM.md#')) return core.files.readTeamNotes(file.slice(file.indexOf('#') + 1));
  if (file.startsWith('PEOPLE.md')) return core.files.readMemberFile(memberId, 'PEOPLE.md');
  return core.files.readMemberFile(memberId, file);
}

export function write(core: TeamCore, memberId: string, file: string, text: string) {
  if (file === 'YOU.md') core.files.writeYou(text);
  else if (file.startsWith('TEAM.md#')) core.writeTeamNotes(file.slice(file.indexOf('#') + 1), text);
  else if (file.startsWith('PEOPLE.md')) core.files.writeMemberFile(memberId, 'PEOPLE.md', text);
  else core.files.writeMemberFile(memberId, file, text);
  core.bump();
}

const sectionOf = (file: string) => (file.startsWith('PEOPLE.md#') ? file.slice(file.indexOf('#') + 1) : null);

/** The file part of a history row, in words (data, English like the life log). */
export function fileLabel(core: TeamCore, file: string): string {
  if (file === 'SELF.md') return 'lesson';
  if (file === 'PEOPLE.md') return 'notes about people';
  if (file.startsWith('PEOPLE.md#')) return `note about ${file.slice(file.indexOf('#') + 1)}`;
  if (file === 'MEMORY.md') return 'memory';
  if (file === 'YOU.md') return 'about you';
  if (file.startsWith('TEAM.md#')) {
    const id = file.slice(file.indexOf('#') + 1);
    return `team rule (${core.teams.find((t) => t.id === id)?.name ?? 'a team'})`;
  }
  if (file.startsWith('notes/')) return `topic ${file.slice('notes/'.length).replace(/\.md$/, '')}`;
  return file;
}

// ------------------------------------------------------------------ Needs-you items (the app's TeamNeeds.add / Item)

/** A Needs-you row with its payload read (the app's TeamNeeds.Item). */
export interface NeedItem {
  id: string;
  kind: string;
  memberId: string | null;
  taskId: string | null;
  chatId: string | null;
  itemId: string;
  text: string;
  tool: string;
  why: string;
  options: string[];
  createdAt: number;
}

export function needItem(n: NeedRow): NeedItem {
  let p: Record<string, unknown> = {};
  try {
    const v = JSON.parse(n.payload || '{}') as unknown;
    if (v && typeof v === 'object') p = v as Record<string, unknown>;
  } catch {
    /* an old or hand-edited row: no payload */
  }
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    id: n.id,
    kind: n.kind,
    memberId: n.memberId ?? null,
    taskId: n.taskId ?? null,
    chatId: n.chatId ?? null,
    itemId: s(p.item),
    text: s(p.text),
    tool: s(p.tool),
    why: s(p.why),
    options: Array.isArray(p.options) ? p.options.filter((o): o is string => typeof o === 'string') : [],
    createdAt: n.createdAt,
  };
}

/** quiet: a level-1 item (team rule suggestions, lessons to approve): in the list, never a notification. */
function addNeed(core: TeamCore, n: { id: string; kind: string; memberId: string | null; itemId: string; text: string; tool: string; why: string }, quiet: boolean) {
  core.db.putNeed({
    id: n.id,
    kind: n.kind,
    memberId: n.memberId,
    taskId: null,
    chatId: null,
    payload: JSON.stringify({ item: n.itemId, text: n.text.slice(0, 2_000), tool: n.tool, why: n.why, options: [] }),
    level: quiet ? 1 : 3,
  });
  core.bump();
}

/** "lesson-1a2b3c4d-5" (the app's "lesson-" + UUID.take(10)). */
const needId = (prefix: string) => `${prefix}-${randomUUID().slice(0, 10)}`;

// ------------------------------------------------------------------ lessons and team rules

/** `team_note about="lesson"`: a line in SELF.md (or a quiet Needs-you item when the user asked to see lessons first). */
export function saveLesson(core: TeamCore, m: Member, sessionId: string | null, text: string): { ok: boolean; msg: string } {
  const cur = core.files.readMemberFile(m.id, 'SELF.md');
  const line = `- ${text}`;
  if (cur.split(/\r\n|\n|\r/).some((l) => l.trim().toLowerCase() === line.toLowerCase())) return { ok: true, msg: 'You already have that lesson.' };
  if (GrowthText.lineCount(cur) >= SELF_MAX_LINES || cur.length + line.length > SELF_MAX_CHARS)
    return { ok: false, msg: `Your lessons are full (${SELF_MAX_LINES} lines). Forget one first: team_note action=forget about=lesson text=<words of it>.` };
  const soul = core.files.readMemberFile(m.id, 'SOUL.md').toLowerCase();
  if (text.length > 20 && soul.includes(text.toLowerCase().replace(/\.+$/, ''))) return { ok: true, msg: 'That is already in your soul.' };
  const where = whereOf(core, sessionId);
  if (m.askBeforeSelf) {
    addNeed(core, { id: needId('lesson'), kind: 'lesson', memberId: m.id, itemId: m.id, text, tool: 'lesson', why: where }, true);
    return { ok: true, msg: 'Saved for the user to approve (they see your lessons first).' };
  }
  writeLesson(core, m, text, where);
  return { ok: true, msg: 'Saved.' };
}

function writeLesson(core: TeamCore, m: Member, text: string, because: string) {
  const line = `- ${text}`;
  core.files.writeMemberFile(m.id, 'SELF.md', GrowthText.appendLine(core.files.readMemberFile(m.id, 'SELF.md'), line));
  journal(core, m.id, 'SELF.md', 'add', null, line, because);
  core.db.addActivity('growth', `${m.name} learned: ${GrowthText.clip(text, 100)}`, { memberId: m.id });
}

/** The user's answer to a lesson waiting in Needs you (text: the user's edit, null = the member's words). */
export function answerLesson(core: TeamCore, item: NeedItem, keep: boolean, text: string | null) {
  const m = byId(core, item.memberId);
  if (!m) return;
  const t = GrowthText.clip(redact(text ?? item.text), 300);
  if (keep) writeLesson(core, m, t, `${item.why} · kept by you`);
  core.db.addSignal(keep ? LESSON_YES : LESSON_NO, m.id, { data: data({ text: t }) });
}

/** `team_note about="team"`: a lead suggests a rule for its team (a quiet Needs-you item; TEAM.md on Accept). */
export function suggestRule(core: TeamCore, m: Member, sessionId: string | null, text: string): { ok: boolean; msg: string } {
  const led = core.teams.filter((t) => t.lead === m.id);
  if (!led.length) {
    let lead: Member | null = null;
    for (const tid of m.teams) {
      lead = byId(core, core.teams.find((t) => t.id === tid)?.lead);
      if (lead) break;
    }
    return { ok: false, msg: `Only a team's lead can suggest team rules.${lead ? ` Suggest it to ${lead.name} with team_message.` : ''}` };
  }
  const s = sessionId ? core.db.session(sessionId) : null;
  const here = s?.chatId ? (core.db.chat(s.chatId)?.teamId ?? null) : null;
  const team = led.find((t) => t.id === here) ?? led[0];
  if (core.db.openNeeds().some((n) => n.kind === 'rule' && needItem(n).itemId === team.id))
    return { ok: false, msg: `Your earlier suggestion for ${team.name} still waits for the user.` };
  addNeed(core, { id: needId('rule'), kind: 'rule', memberId: m.id, itemId: team.id, text, tool: 'rule', why: `for team ${team.name}` }, true);
  core.db.addActivity('growth', `${m.name} suggested a rule for ${team.name}: ${GrowthText.clip(text, 100)}`, { memberId: m.id, teamId: team.id });
  return { ok: true, msg: `Suggested to the user. It goes into ${team.name}'s team notes if they accept.` };
}

/** The user's answer to a rule suggestion: Accept (maybe edited) → TEAM.md, journaled under the lead. */
export function answerRule(core: TeamCore, item: NeedItem, accept: boolean, text: string | null) {
  const team = core.teams.find((t) => t.id === item.itemId);
  if (!team) return;
  const lead = item.memberId;
  if (!lead) return;
  const rule = GrowthText.clip(redact(text ?? item.text), 300);
  if (accept) {
    const line = `- ${rule} (suggested by ${name(core, lead)}, ${day()})`;
    core.writeTeamNotes(team.id, GrowthText.appendLine(core.files.readTeamNotes(team.id), line));
    journal(core, lead, `TEAM.md#${team.id}`, 'add', null, line, 'your suggestion, accepted by the user');
    core.db.addActivity('growth', `New team rule for ${team.name}: ${GrowthText.clip(rule, 100)}`, { memberId: lead, teamId: team.id });
  }
  core.db.addSignal(accept ? RULE_YES : RULE_NO, lead, { data: data({ text: rule, team: team.name }) });
  core.bump();
}

// ------------------------------------------------------------------ helpers

/** Where a session works, in words ("in \"Core\"", "on task #4 …", "in a DM with the user"). */
export function whereOf(core: TeamCore, sessionId: string | null): string {
  const s = sessionId ? core.db.session(sessionId) : null;
  if (!s) return 'in a chat';
  if (s.place === Place.DM) return 'in a DM with the user';
  if (s.place === Place.TASK) {
    const t = s.taskId ? core.db.task(s.taskId) : null;
    return t ? `on task #${t.num} "${GrowthText.clip(t.title, 40)}"` : 'on a task';
  }
  const chat = s.chatId ? core.db.chat(s.chatId) : null;
  return chat ? `in "${chat.title}"` : 'in a chat';
}

/** Today, "yyyy-MM-dd" (local time). */
export function day(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

// ------------------------------------------------------------------ core.growth

interface Facts {
  /** Task trees with at least two members in them (owner, reviewer, a member requester) and their newest change. */
  trees: { who: Set<string>; at: number }[];
  reviews: Signal[];
  at: number;
}

/** `core.growth`: the Teams page's growth actions and the hooks member turns call. */
export class TeamGrowth implements TeamGrowthApi {
  private facts: Facts | null = null;

  constructor(readonly core: TeamCore) {}

  // ---------------------------------------------------------------- recording feedback

  /** The user's 👍 / 👎 on a member's line (null = take it back). Nothing runs; the member reads it next turn. */
  react(seq: number, reaction: 'up' | 'down' | null) {
    const c = this.core;
    const line = c.db.line(seq);
    if (!line) return;
    const m = byId(c, line.speaker);
    if (!m) return;
    c.db.setReaction(seq, reaction);
    c.db.deleteLineSignals(seq, [UP, DOWN]);
    if (reaction === UP || reaction === DOWN) c.db.addSignal(reaction, m.id, { lineSeq: seq, data: data({ where: chatWhere(c, line.chatId), ref: line.text }) });
    c.bump();
  }

  /** Long-press → "Tell Raj what was wrong": a correction for the member's next turn. */
  tellWrong(seq: number, text: string) {
    const c = this.core;
    const line = c.db.line(seq);
    if (!line) return;
    const m = byId(c, line.speaker);
    if (!m) return;
    const t = text.trim();
    if (!t) return;
    c.db.addSignal(CORRECTION, m.id, { lineSeq: seq, data: data({ text: t, where: chatWhere(c, line.chatId), ref: line.text }) });
    c.db.addActivity('growth', `You told ${m.name} what was wrong: ${GrowthText.clip(t, 100)}`, { memberId: m.id, chatId: line.chatId });
    c.bump();
  }

  /** A DM message to m that starts like a correction: handed over in the same turn (with the nudge). */
  onDmMessage(m: Member, text: string) {
    if (!GrowthText.isCorrection(text)) return;
    this.core.db.addSignal(CORRECTION, m.id, { data: data({ text, where: 'in your DM' }) });
  }

  /** The user replied to a member's line in a chat, starting like a correction. */
  onChatReply(chat: TeamChat, replied: ChatLine, text: string) {
    const m = byId(this.core, replied.speaker);
    if (!m) return;
    if (!GrowthText.isCorrection(text)) return;
    this.core.db.addSignal(CORRECTION, m.id, { lineSeq: replied.seq, data: data({ text, where: `in "${chat.title}"`, ref: replied.text }) });
  }

  /** Member page ⋮ → Praise. */
  praise(memberId: string) {
    const c = this.core;
    const m = byId(c, memberId);
    if (!m) return;
    const last = c.db.lifeSince(m.id, 0, 1).at(-1);
    c.db.addSignal(PRAISE, m.id, { data: data({ ref: last ? `${last.place} · ${last.text}` : null }) });
    c.db.addActivity('growth', `You praised ${m.name}`, { memberId: m.id });
    c.bump();
  }

  /** A reviewer answered on t (owner and reviewer both kept: the stats line counts them). */
  onReview(t: TeamTask, reviewer: string, pass: boolean, text: string) {
    const issues = text.trim();
    this.core.db.addSignal(pass ? REVIEW_PASS : REVIEW_ISSUES, t.owner, {
      otherId: reviewer,
      taskId: t.id,
      data: data({ text: pass ? null : (issues.startsWith('ISSUES:') ? issues.slice('ISSUES:'.length) : issues).trim(), task: `#${t.num} "${GrowthText.clip(t.title, 50)}"` }),
    });
  }

  // ---------------------------------------------------------------- feedback in the next turn

  /** The hidden "Feedback since your last turn" block for m's turn (each signal once), or null. */
  feedbackFor(m: Member): string | null {
    const c = this.core;
    const key = `fb:${m.id}`;
    const list = c.db.signalsOf(m.id, c.db.seen(key)).filter((s) => FEEDBACK.has(s.kind));
    if (!list.length) return null;
    c.db.setSeen(key, Math.max(...list.map((s) => s.id)));
    // learning off: feedback is dropped, not saved up for later
    if (!(byId(c, m.id) ?? m).growth) return null;
    return GrowthText.feedbackBlock(
      list
        .slice(-FEEDBACK_MAX)
        .map((s) => this.describe(s))
        .filter((x): x is string => x !== null),
    );
  }

  /** Feedback that waits for memberId's next turn, in words. */
  pendingFeedbackLines(memberId: string): string[] {
    const c = this.core;
    return c.db
      .signalsOf(memberId, c.db.seen(`fb:${memberId}`))
      .filter((s) => FEEDBACK.has(s.kind))
      .map((s) => this.describe(s))
      .filter((x): x is string => x !== null);
  }

  /** How many feedback items wait for memberId's next turn. */
  pendingFeedback(memberId: string): number {
    return this.pendingFeedbackLines(memberId).length;
  }

  private describe(s: Signal): string | null {
    let d: Record<string, unknown> = {};
    try {
      const v = JSON.parse(s.data || '{}') as unknown;
      if (v && typeof v === 'object') d = v as Record<string, unknown>;
    } catch {
      /* no data */
    }
    const opt = (k: string) => {
      const v = d[k];
      return v === undefined || v === null ? '' : typeof v === 'string' ? v : String(v);
    };
    const text = GrowthText.clip(opt('text'), 300);
    const where = opt('where');
    const ref = GrowthText.clip(opt('ref'), 160);
    switch (s.kind) {
      case UP:
        return `The user reacted 👍 to your line ${where}: "${ref}"`;
      case DOWN:
        return `The user reacted 👎 to your line ${where}: "${ref}"`;
      case CORRECTION:
        return `The user said you were wrong ${where}: "${text}"${ref.trim() ? ` (about your line: "${ref}")` : ''}`;
      case PRAISE:
        return `The user praised your work${ref.trim() ? ` (your latest: ${ref})` : '.'}`;
      case REVIEW_ISSUES:
        return `${name(this.core, s.otherId)}'s review of ${opt('task')} found issues: "${text}"`;
      case REVIEW_PASS:
        return `${name(this.core, s.otherId)}'s review of ${opt('task')} passed.`;
      case RULE_YES:
        return `The user accepted your team rule for ${opt('team')}: "${text}"`;
      case RULE_NO:
        return `The user said no to your team rule suggestion for ${opt('team')}: "${text}"`;
      case LESSON_YES:
        return `The user kept your lesson: "${text}"`;
      case LESSON_NO:
        return `The user did not keep your lesson: "${text}"`;
      default:
        return null;
    }
  }

  // ---------------------------------------------------------------- journal and Undo

  history(memberId: string): GrowthRow[] {
    return this.core.db.growthOf(memberId);
  }

  /** Undo one change: an added line goes, a forgotten line comes back, a reset file is restored (keeping newer lines). Throws with the reason. */
  undo(id: number) {
    const c = this.core;
    const g = c.db.growthRow(id);
    if (!g) throw new Error('That change is gone');
    if (g.undoneAt != null) throw new Error('Already undone');
    const cur = read(c, g.memberId, g.file);
    const section = sectionOf(g.file);
    let next: string;
    if (g.op === 'add') {
      const out = GrowthText.removeLine(cur, g.after ?? '', section);
      if (out === null) throw new Error('That line is not there any more');
      next = out;
    } else if (g.op === 'forget') next = section != null ? GrowthText.addUnder(cur, section, g.before ?? '') : GrowthText.appendLine(cur, g.before ?? '');
    else if (g.op === 'reset') next = GrowthText.mergeBack(g.before ?? '', cur);
    else throw new Error("This change can't be undone");
    write(c, g.memberId, g.file, next);
    c.db.markUndone(id);
    c.db.addActivity('growth', `Undone: ${fileLabel(c, g.file)} · ${GrowthText.clip(g.after ?? g.before ?? '', 80)}`, { memberId: g.memberId !== 'you' ? g.memberId : null });
    c.bump();
  }

  /** Member ⋮ → Reset growth: Self and People emptied (Memory kept), journaled so Undo brings them back. */
  resetGrowth(memberId: string) {
    const c = this.core;
    const m = byId(c, memberId);
    if (!m) return;
    for (const f of ['SELF.md', 'PEOPLE.md']) {
      const cur = c.files.readMemberFile(m.id, f);
      if (!cur.trim()) continue;
      c.files.writeMemberFile(m.id, f, '');
      journal(c, m.id, f, 'reset', cur, null, 'Reset growth (by you)');
    }
    c.db.addActivity('growth', `${m.name}'s growth was reset`, { memberId: m.id });
    c.bump();
  }

  /** "Raj learned something" since the user last opened his Growth tab. */
  grew(memberId: string): boolean {
    return this.core.db.lastGrewId(memberId) > this.core.db.seen(`grew:${memberId}`);
  }

  markSeen(memberId: string) {
    const c = this.core;
    const last = c.db.lastGrewId(memberId);
    if (last > c.db.seen(`grew:${memberId}`)) {
      c.db.setSeen(`grew:${memberId}`, last);
      c.bump();
    }
  }

  // ---------------------------------------------------------------- team rules and lessons in Needs you

  /** A lead's team rule suggestion: Accept (text: the user's edit) → TEAM.md, journaled; No → a signal for the lead. */
  answerRule(needId: string, accept: boolean, text?: string | null) {
    this.answerNeed(needId, 'rule', (item) => answerRule(this.core, item, accept, text?.trim() ? text : null));
  }

  /** A lesson waiting for the user: Keep (text: the user's edit) → SELF.md, journaled; Don't keep → a signal. */
  answerLesson(needId: string, keep: boolean, text?: string | null) {
    this.answerNeed(needId, 'lesson', (item) => answerLesson(this.core, item, keep, text?.trim() ? text : null));
  }

  private answerNeed(needId: string, kind: string, run: (item: NeedItem) => void) {
    const c = this.core;
    const row = c.db.openNeeds().find((n) => n.id === needId);
    // answered already (another window, a second click)
    if (!row) return;
    if (row.kind !== kind) throw new Error(kind === 'rule' ? 'Not a team rule suggestion' : 'Not a lesson');
    run(needItem(row));
    c.db.resolveNeed(row.id);
    c.bump();
  }

  // ---------------------------------------------------------------- YOU.md, Agent Memory

  youLines(): string[] {
    return this.core.files
      .readYou()
      .split(/\r\n|\n|\r/)
      .filter((l) => l.trim());
  }

  removeYouLine(line: string) {
    const c = this.core;
    const next = GrowthText.removeLine(c.files.readYou(), line);
    if (next === null) return;
    c.files.writeYou(next);
    c.db.addGrowth('you', 'YOU.md', 'forget', line, null, 'removed by you');
    c.bump();
  }

  /** Settings → Teams → Import from Agent Memory: the user's global memories into YOU.md, once each. Returns how many. */
  importMemories(list: { name: string; description: string; text: string }[]): number {
    const c = this.core;
    let cur = c.files.readYou();
    let n = 0;
    for (const mem of list) {
      // the memory's name is its file without ".md" (the app's MemoryBridgeClient.Memory.name)
      const mark = `(from Agent Memory: ${mem.name.replace(/\.md$/, '')})`;
      if (cur.includes(mark)) continue;
      const body = (mem.description.trim() ? mem.description : (mem.text.split(/\r\n|\n|\r/).find((l) => l.trim()) ?? '')).trim();
      if (!body) continue;
      const line = `- ${GrowthText.clip(redact(body), 240)} ${mark}`;
      cur = GrowthText.appendLine(cur, line);
      c.db.addGrowth('you', 'YOU.md', 'add', null, line, 'imported from Agent Memory');
      n++;
    }
    if (n > 0) {
      c.files.writeYou(cur);
      c.db.addActivity('growth', `Imported ${n} notes from Agent Memory into what members know about you`);
    }
    c.bump();
    return n;
  }

  // ---------------------------------------------------------------- the stats line (by code, docs/teams/05-growth.md)

  private readFacts(): Facts {
    const now = Date.now();
    if (this.facts && now - this.facts.at < FACTS_MS) return this.facts;
    const roots = new Map<string, TeamTask[]>();
    for (const t of this.core.db.tasks(undefined, 3_000)) {
      const list = roots.get(t.rootId);
      if (list) list.push(t);
      else roots.set(t.rootId, [t]);
    }
    const trees = [...roots.values()]
      .map((ts) => ({
        who: new Set(ts.flatMap((t) => [t.owner, t.reviewer, t.requester !== 'user' ? t.requester : null]).filter((x): x is string => !!x)),
        at: Math.max(...ts.map((t) => t.updatedAt)),
      }))
      .filter((x) => x.who.size >= 2);
    this.facts = { trees, reviews: this.core.db.signalsOfKinds([REVIEW_PASS, REVIEW_ISSUES]), at: now };
    return this.facts;
  }

  /** "worked together 7× · last 3 Dec · your reviews of them: 5 pass, 1 issues" between me and other (null: nothing to say). */
  statsLine(me: string, other: string): string | null {
    const f = this.readFacts();
    const both = f.trees.filter((x) => x.who.has(me) && x.who.has(other));
    const mine = f.reviews.filter((s) => s.otherId === me && s.memberId === other);
    const theirs = f.reviews.filter((s) => s.memberId === me && s.otherId === other);
    return GrowthText.statsLine(
      both.length,
      both.length ? Math.max(...both.map((x) => x.at)) : null,
      mine.filter((s) => s.kind === REVIEW_PASS).length,
      mine.filter((s) => s.kind === REVIEW_ISSUES).length,
      theirs.filter((s) => s.kind === REVIEW_PASS).length,
      theirs.filter((s) => s.kind === REVIEW_ISSUES).length,
    );
  }

  /** Colleague id → stats line, for m's persona roster (the app's TeamCore.setupFor stats). */
  statsFor(memberId: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (const o of this.core.members) {
      if (o.id === memberId) continue;
      const s = this.statsLine(memberId, o.id);
      if (s) out[o.id] = s;
    }
    return out;
  }
}

/** Makes `core.growth` (the extension sets it: `core.growth = createGrowth(core)`). */
export function createGrowth(core: TeamCore): TeamGrowth {
  return new TeamGrowth(core);
}

/** The growth hooks of this core, or null (growth not attached: the hooks do nothing). */
export function growthOf(core: TeamCore): TeamGrowth | null {
  return core.growth instanceof TeamGrowth ? core.growth : null;
}
