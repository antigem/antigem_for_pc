// Growth (docs/teams/05-growth.md): port of the parts of the app's data/teams/growth/Growth.kt that team_note uses so
// far: the caps, the journal (every write a member makes, for Undo on the Growth tab), reading and writing the files
// a journal row names, their labels, where a session works, and saving a lesson. Feedback signals, Undo, Reset, the
// stats line and "ask me first" lessons (a Needs-you item) come in later steps, with the same names.
import { type Member, Place } from '../models';
import type { TeamCore } from '../TeamCore';
import * as GrowthText from './text';

export const SELF_MAX_LINES = 40;
export const SELF_MAX_CHARS = 3_000;
export const PERSON_MAX_LINES = 12;
export const PEOPLE_MAX_CHARS = 6_000;
export const MEMORY_MAX_LINES = 120;
export const MEMORY_MAX_CHARS = 8_000;

/** One row of the member's growth journal (the store tells every window; the Growth tab lists it with Undo). */
export function journal(core: TeamCore, memberId: string, file: string, op: string, before: string | null, after: string | null, because: string | null): number {
  return core.db.addGrowth(memberId, file, op, before, after, because);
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
}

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

/**
 * `team_note about="lesson"`: a line in SELF.md. When the user asked to see lessons first (askBeforeSelf), the app
 * makes a quiet Needs-you item; that comes in a later step, so here such a lesson is refused for now.
 */
export function saveLesson(core: TeamCore, m: Member, sessionId: string | null, text: string): { ok: boolean; msg: string } {
  const cur = core.files.readMemberFile(m.id, 'SELF.md');
  const line = `- ${text}`;
  if (cur.split(/\r\n|\n|\r/).some((l) => l.trim().toLowerCase() === line.toLowerCase())) return { ok: true, msg: 'You already have that lesson.' };
  if (GrowthText.lineCount(cur) >= SELF_MAX_LINES || cur.length + line.length > SELF_MAX_CHARS)
    return { ok: false, msg: `Your lessons are full (${SELF_MAX_LINES} lines). Forget one first: team_note action=forget about=lesson text=<words of it>.` };
  const soul = core.files.readMemberFile(m.id, 'SOUL.md').toLowerCase();
  if (text.length > 20 && soul.includes(text.toLowerCase().replace(/\.+$/, ''))) return { ok: true, msg: 'That is already in your soul.' };
  const where = whereOf(core, sessionId);
  if (m.askBeforeSelf) return { ok: false, msg: "Lessons wait for the user's OK; that comes in a later step." };
  writeLesson(core, m, text, where);
  return { ok: true, msg: 'Saved.' };
}

function writeLesson(core: TeamCore, m: Member, text: string, because: string) {
  const line = `- ${text}`;
  core.files.writeMemberFile(m.id, 'SELF.md', GrowthText.appendLine(core.files.readMemberFile(m.id, 'SELF.md'), line));
  journal(core, m.id, 'SELF.md', 'add', null, line, because);
  core.db.addActivity('growth', `${m.name} learned: ${GrowthText.clip(text, 100)}`, { memberId: m.id });
}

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
