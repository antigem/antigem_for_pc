// ui/components/ToolCardText.kt: how a tool card shows paths, line numbers and long outputs.

/** Lines a card shows before "Show all N lines" (an edit's diff gets more: it is what the card was opened for). */
export const CARD_FOLD_LINES = 12;
export const CARD_FOLD_DIFF_LINES = 40;
/** A command longer than this many lines folds until "Show full command". */
export const COMMAND_FOLD_LINES = 3;
/** "… (lines 10-20)" at the end of a file card's command. */
export const LINE_RANGE = /\s*\(lines [^)]*\)$/;

const HOME = /^(\/home\/[^/]+|\/Users\/[^/]+|[A-Za-z]:\\Users\\[^\\]+|\/root)(?=[/\\]|$)/;

/**
 * A path as a card shows it: relative to the chat's project folder when it is inside it, "~/…" in the home folder,
 * else as it is.
 */
export function shortPath(path: string, project: string | null | undefined): string {
  let p = path.replace(/^file:\/\//, '');
  try {
    p = decodeURIComponent(p);
  } catch {
    /* as it is */
  }
  if (p.length > 1) p = p.replace(/[/\\]+$/, '');
  let proj = project?.replace(/^file:\/\//, '').replace(/[/\\]+$/, '') ?? '';
  try {
    proj = decodeURIComponent(proj);
  } catch {
    /* as it is */
  }
  if (proj) {
    if (p === proj) return './';
    if (p.startsWith(proj + '/') || p.startsWith(proj + '\\')) return p.slice(proj.length + 1);
  }
  const h = HOME.exec(p);
  if (h) return '~' + p.slice(h[0].length);
  return p;
}

/** A short path's folder ("~/projects/app/", shortened in the middle when long) and its name. */
export function splitPath(short: string, maxFolder = 40): [string, string] {
  const trimmed = short.replace(/[/\\]+$/, '');
  const i = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  if (i < 0) return ['', short];
  const sep = trimmed[i];
  let folder = short.slice(0, i + 1);
  const name = short.slice(i + 1);
  if (folder.length > maxFolder) {
    const parts = folder.replace(/[/\\]+$/, '').split(sep);
    if (parts.length > 4) folder = [...parts.slice(0, 2), '…', ...parts.slice(-2)].join(sep) + sep;
  }
  return [folder, name];
}

/** The folder all of paths are in, shortened like shortPath; null when they are in different folders. */
export function commonFolder(paths: string[], project: string | null | undefined): string | null {
  if (!paths.length) return null;
  const folders = [...new Set(paths.map((p) => shortPath(p, project).replace(/[/\\][^/\\]*$/, '')))];
  return folders.length === 1 && folders[0] ? `${folders[0]}/` : null;
}

export const lineCount = (text: string) => text.split('\n').length;

/** The first n lines of text. */
export function headLines(text: string, n: number): string {
  let i = -1;
  for (let k = 0; k < n; k++) {
    i = text.indexOf('\n', i + 1);
    if (i < 0) return text;
  }
  return text.slice(0, i);
}

/** The last n lines of text: where a failed command says why. */
export function tailLines(text: string, n: number): string {
  let i = text.length;
  for (let k = 0; k < n; k++) {
    i = text.lastIndexOf('\n', i - 1);
    if (i < 0) return text;
  }
  return text.slice(i + 1);
}

/** text with its line numbers ("  12 │ code") counting from first: the rows as [number, line] pairs. */
export function numberedRows(text: string, first: number): { width: number; rows: [string, string][] } {
  const lines = text.split('\n');
  const width = String(first + lines.length - 1).length;
  return { width, rows: lines.map((l, i) => [String(first + i).padStart(width), l]) };
}
