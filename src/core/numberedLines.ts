// Port of the app's domain/chat/NumberedLines.kt: a file read as agents return it, with a number before each line
// ("   12→text", "12\ttext", "12: text"): the text without the numbers and the number of its first line, so a card can
// draw the numbers as a gutter.

const LINE = /^\s*(\d+)(?:→|\t|\| ?|:(?: |$))(.*)$/;

/** [first line number, text without the numbers]; null when [text] is not numbered lines counting up by one. */
export function strip(text: string): [number, string] | null {
  const lines = text.replace(/\n+$/, '').split('\n');
  if (!lines.length || !lines[0].trim()) return null;
  let first = -1;
  let expected = -1;
  const out: string[] = [];
  for (const line of lines) {
    const m = LINE.exec(line.replace(/\r+$/, ''));
    if (!m) return null;
    const n = Number(m[1]);
    if (!Number.isSafeInteger(n) || n > 2_147_483_647) return null;
    if (first < 0) {
      first = n;
      expected = n;
    }
    if (n !== expected) return null;
    expected++;
    out.push(m[2]);
  }
  return [first, out.join('\n')];
}

/** " (lines 12-40)" for a card's command: the part of the file that was read. */
export function range(first: number, count: number): string {
  return count <= 0 ? '' : ` (lines ${first}-${first + count - 1})`;
}

export const NumberedLines = { strip, range };
