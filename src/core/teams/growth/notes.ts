// `team_note` (docs/teams/10-storage-and-tools.md § team_mcp): port of the app's data/teams/growth/MemberNotes.kt. A
// member's memory, lessons, notes about people and the user, and topic notes; same targets, caps and messages as the
// phone. Every write is journaled in the store's growth table, so the user can Undo it on the Growth tab. A lead's team
// rule suggestion (about="team") and a lesson the user wants to see first wait as quiet Needs-you items (growth.ts).
import fs from 'node:fs';
import path from 'node:path';
import type { Member } from '../models';
import type { TeamCore } from '../TeamCore';
import { redact } from '../mcp';
import * as Growth from './growth';
import * as GrowthText from './text';

const NOTE_MAX = 600;

/** org.json's optString: "" when missing or null, the text of a number / boolean. */
const optString = (o: Record<string, unknown>, k: string): string => {
  const v = o[k];
  if (v === undefined || v === null) return '';
  return typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v);
};

interface Target {
  kind: 'memory' | 'lesson' | 'you' | 'team' | 'person' | 'topic';
  file: string;
  name: string;
}

/** ok + what the tool tells the member. */
export function call(core: TeamCore, me: Member, sessionId: string | null, args: Record<string, unknown>): { ok: boolean; msg: string } {
  const action = optString(args, 'action').trim().toLowerCase() || 'add';
  const raw = optString(args, 'text').trim();
  if (action === 'search') return { ok: true, msg: search(core, me.id, raw) };
  const text = redact(raw).replace(/\s+/g, ' ').slice(0, NOTE_MAX);
  if (!text) return { ok: false, msg: 'text is empty.' };
  const about = optString(args, 'about').trim() || 'me';
  const target = targetOf(core, me, about);
  if (!target) return { ok: false, msg: "about must be me, lesson, you, team, a colleague's name or a topic word." };
  if (action === 'forget') return forget(core, me, target, text);
  if (action !== 'add') return { ok: false, msg: 'action must be add, forget or search.' };
  const where = Growth.whereOf(core, sessionId);
  const day = Growth.day();
  switch (target.kind) {
    case 'lesson':
      return Growth.saveLesson(core, me, sessionId, text);
    case 'team':
      return Growth.suggestRule(core, me, sessionId, text);
    case 'memory': {
      const cur = core.files.readMemberFile(me.id, 'MEMORY.md');
      if (GrowthText.lineCount(cur) >= Growth.MEMORY_MAX_LINES || cur.length > Growth.MEMORY_MAX_CHARS)
        return { ok: false, msg: 'Your memory is full. Save it under a topic word instead, or forget an old line.' };
      return add(core, me, 'MEMORY.md', cur, `- ${day} · ${text}`, where);
    }
    case 'you':
      return add(core, me, 'YOU.md', core.files.readYou(), `- ${text} (added by ${me.name}, ${day})`, where);
    case 'person': {
      const cur = core.files.readMemberFile(me.id, 'PEOPLE.md');
      if (cur.length > Growth.PEOPLE_MAX_CHARS) return { ok: false, msg: 'Your notes about people are full. Forget an old one first.' };
      if (GrowthText.linesOf(cur, target.name).filter((l) => l.trim()).length >= Growth.PERSON_MAX_LINES)
        return { ok: false, msg: `You have ${Growth.PERSON_MAX_LINES} notes about ${target.name}. Forget one first.` };
      const line = `- ${day} · ${text}`;
      Growth.write(core, me.id, 'PEOPLE.md', GrowthText.addUnder(cur, target.name, line));
      Growth.journal(core, me.id, `PEOPLE.md#${target.name}`, 'add', null, line, where);
      core.recordNote(me.id, target.name, text);
      return { ok: true, msg: 'Saved.' };
    }
    default:
      return add(core, me, target.file, Growth.read(core, me.id, target.file) || `# ${target.name}\n`, `- ${day} · ${text}`, where);
  }
}

function add(core: TeamCore, me: Member, file: string, cur: string, line: string, where: string): { ok: boolean; msg: string } {
  Growth.write(core, me.id, file, GrowthText.appendLine(cur, line));
  Growth.journal(core, me.id, file, 'add', null, line, where);
  core.recordNote(me.id, Growth.fileLabel(core, file), line.replace(/^- /, ''));
  return { ok: true, msg: 'Saved.' };
}

/** `action=forget`: removes the one line of the target that contains words. */
function forget(core: TeamCore, me: Member, t: Target, words: string): { ok: boolean; msg: string } {
  if (t.kind === 'team') return { ok: false, msg: 'Team rules are changed by the user on the team page.' };
  const section = t.kind === 'person' ? t.name : null;
  const cur = Growth.read(core, me.id, t.file);
  const hits = GrowthText.matching(cur, words, section)
    // YOU.md: only lines this member added
    .filter((l) => t.kind !== 'you' || l.includes(`(added by ${me.name},`));
  if (!hits.length) return { ok: false, msg: `No line of yours there contains "${words}".` };
  if (hits.length > 1) return { ok: false, msg: `${hits.length} lines match; give more words:\n${hits.slice(0, 6).join('\n')}` };
  const next = GrowthText.removeLine(cur, hits[0], section);
  if (next === null) return { ok: false, msg: 'That line is gone already.' };
  Growth.write(core, me.id, t.kind === 'person' ? 'PEOPLE.md' : t.file, next);
  Growth.journal(core, me.id, t.file, 'forget', hits[0].trim(), null, `forgotten by ${me.name}`);
  return { ok: true, msg: 'Forgotten.' };
}

function targetOf(core: TeamCore, me: Member, about: string): Target | null {
  const a = about.trim();
  const is = (...words: string[]) => words.some((w) => a.toLowerCase() === w);
  if (is('me', 'memory')) return { kind: 'memory', file: 'MEMORY.md', name: '' };
  if (is('lesson', 'self', 'lessons')) return { kind: 'lesson', file: 'SELF.md', name: '' };
  if (is('you', 'user')) return { kind: 'you', file: 'YOU.md', name: '' };
  if (is('team')) return { kind: 'team', file: 'TEAM.md', name: '' };
  const bare = (a.startsWith('@') ? a.slice(1) : a).toLowerCase();
  const who = core.members.find((m) => m.name.toLowerCase() === bare);
  if (who && who.id === me.id) return { kind: 'memory', file: 'MEMORY.md', name: '' };
  if (who) return { kind: 'person', file: `PEOPLE.md#${who.name}`, name: who.name };
  // a topic word: letters, digits, '-' and '_' only, so it stays a file inside notes/
  const topic = [...a.toLowerCase()]
    .filter((ch) => /[\p{L}\p{Nd}_-]/u.test(ch))
    .join('')
    .slice(0, 40);
  return topic ? { kind: 'topic', file: `notes/${topic}.md`, name: topic } : null;
}

function search(core: TeamCore, memberId: string, query: string): string {
  const words = query
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length > 1);
  if (!words.length) return 'Give some words to look for.';
  const dir = core.files.memberDir(memberId);
  const notesDir = path.join(dir, 'notes');
  let notes: string[] = [];
  try {
    notes = fs
      .readdirSync(notesDir)
      .sort()
      .map((n) => path.join(notesDir, n));
  } catch {
    /* no notes yet */
  }
  const sources = [path.join(dir, 'MEMORY.md'), path.join(dir, 'SELF.md'), path.join(dir, 'PEOPLE.md'), ...notes];
  const hits: string[] = [];
  for (const f of sources) {
    let body: string;
    try {
      if (!fs.statSync(f).isFile()) continue;
      body = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const lines = body.split(/\r\n|\n|\r/);
    // File.readLines(): no empty last line after the final newline
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    for (const l of lines) if (words.some((w) => l.toLowerCase().includes(w))) hits.push(`${path.basename(f)}: ${l.trim()}`);
  }
  const out = hits.slice(0, 20).join('\n');
  return out.trim() ? out : 'Nothing found.';
}
