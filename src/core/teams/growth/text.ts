// The pure text parts of growth (docs/teams/05-growth.md): port of the app's data/teams/growth/GrowthText.kt (same
// function names and wording; no files, no store), so team_note, Undo and the feedback block edit lines the same way
// on the phone and here.

const correctionStart = new RegExp(
  "^(no\\b|nope\\b|nah\\b|wrong\\b|incorrect\\b|that'?s (not|wrong|incorrect)\\b|this is (not|wrong)\\b|it'?s (not|wrong)\\b|" +
    "not (what|right|quite|correct|like)\\b|instead\\b|don'?t\\b|do not\\b|stop\\b|you (forgot|missed|broke|ignored)\\b|why did you\\b)",
);
const notCorrection = /^(no (problem|worries|thanks|thank you)|don'?t (forget|worry))\b/;

/** Kotlin's String.lines(): splits on \r\n, \n and \r. */
const linesOfText = (s: string) => s.split(/\r\n|\n|\r/);
const isBlank = (s: string) => s.trim().length === 0;
const eqIgnoreCase = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();

/** Does a message to a member start like a correction ("no", "wrong", "instead", "don't" …)? A cheap check: the member judges. */
export function isCorrection(text: string): boolean {
  const t = text
    .trim()
    .toLowerCase()
    .replace(/^\P{L}+/u, '')
    .replace(/’/g, "'");
  if (!t || notCorrection.test(t)) return false;
  return correctionStart.test(t);
}

/** "If one of these is a lasting lesson…": the hidden block a member's next turn gets (items already worded). */
export function feedbackBlock(items: string[]): string | null {
  if (!items.length) return null;
  return (
    'Feedback since your last turn:\n' +
    items.map((it) => `- ${it}\n`).join('') +
    'If one of these is a lasting lesson (how you should work from now on), save it in one short line with team_note ' +
    'about="lesson"; about a colleague or the user: about="<name>" / about="you". Don\'t save one-off details, and don\'t ' +
    'mention this note to anyone.'
  );
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "worked together 7× · last 3 Dec · your reviews of them: 5 pass, 1 issues" (null: nothing to say). */
export function statsLine(together: number, lastAt: number | null, myPass: number, myIssues: number, theirPass: number, theirIssues: number): string | null {
  const parts: string[] = [];
  if (together > 0) {
    parts.push(`worked together ${together}×`);
    if (lastAt != null) {
      const d = new Date(lastAt);
      parts.push(`last ${d.getDate()} ${MONTHS[d.getMonth()]}`);
    }
  }
  if (myPass + myIssues > 0) parts.push(`your reviews of them: ${myPass} pass, ${myIssues} issues`);
  if (theirPass + theirIssues > 0) parts.push(`their reviews of you: ${theirPass} pass, ${theirIssues} issues`);
  return parts.length ? parts.join(' · ') : null;
}

// ------------------------------------------------------------------ line edits (team_note, Undo)

export function appendLine(cur: string, line: string): string {
  return (isBlank(cur) ? '' : `${cur.trimEnd()}\n`) + line + '\n';
}

/** Adds line under `## name` (made when missing). */
export function addUnder(cur: string, name: string, line: string): string {
  const lines = linesOfText(cur);
  const head = lines.findIndex((l) => eqIgnoreCase(l.trim(), `## ${name}`));
  if (head < 0) return (isBlank(cur) ? '' : `${cur.trimEnd()}\n\n`) + `## ${name}\n${line}\n`;
  let end = head + 1;
  while (end < lines.length && !lines[end].trim().startsWith('## ')) end++;
  while (end > head + 1 && isBlank(lines[end - 1])) end--;
  lines.splice(end, 0, line);
  return `${lines.join('\n').trimEnd()}\n`;
}

/** The lines of cur (inside `## section` when given) that contain words, case-insensitive. */
export function matching(cur: string, words: string, section: string | null = null): string[] {
  const w = words.trim().toLowerCase();
  if (!w) return [];
  return linesOf(cur, section).filter((l) => !isBlank(l) && !l.trim().startsWith('#') && l.toLowerCase().includes(w));
}

/** cur without the first line equal to line (inside `## section` when given); null when it isn't there. */
export function removeLine(cur: string, line: string, section: string | null = null): string | null {
  const lines = linesOfText(cur);
  let from = 0;
  let to = lines.length;
  if (section != null) {
    const head = lines.findIndex((l) => eqIgnoreCase(l.trim(), `## ${section}`));
    if (head < 0) return null;
    from = head + 1;
    to = lines.length;
    for (let i = from; i < lines.length; i++)
      if (lines[i].trim().startsWith('## ')) {
        to = i;
        break;
      }
  }
  let at = -1;
  for (let i = from; i < to; i++)
    if (lines[i].trim() === line.trim()) {
      at = i;
      break;
    }
  if (at < 0) return null;
  lines.splice(at, 1);
  // a person's section with no lines left goes too
  if (section != null) {
    const head = lines.findIndex((l) => eqIgnoreCase(l.trim(), `## ${section}`));
    let end = lines.length;
    for (let i = head + 1; i < lines.length; i++)
      if (lines[i].trim().startsWith('## ')) {
        end = i;
        break;
      }
    if (head >= 0 && lines.slice(head + 1, end).every(isBlank)) lines.splice(head, end - head);
  }
  const out = lines.join('\n').trim();
  return out ? `${out}\n` : '';
}

/** Undo of a reset: the old file, plus lines written since that the old file doesn't have. */
export function mergeBack(before: string, now: string): string {
  const have = new Set(linesOfText(before).map((l) => l.trim()));
  const extra = linesOfText(now).filter((l) => !isBlank(l) && !have.has(l.trim()) && !l.trim().startsWith('## '));
  return extra.length ? appendLine(before, extra.join('\n')) : before;
}

export function lineCount(text: string): number {
  return linesOfText(text).filter((l) => !isBlank(l) && !l.trim().startsWith('#')).length;
}

/** Lines of one `## section` (or the whole text). */
export function linesOf(cur: string, section: string | null): string[] {
  const lines = linesOfText(cur);
  if (section == null) return lines;
  const head = lines.findIndex((l) => eqIgnoreCase(l.trim(), `## ${section}`));
  if (head < 0) return [];
  let end = lines.length;
  for (let i = head + 1; i < lines.length; i++)
    if (lines[i].trim().startsWith('## ')) {
      end = i;
      break;
    }
  return lines.slice(head + 1, end);
}

export function clip(s: string, max: number): string {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}
