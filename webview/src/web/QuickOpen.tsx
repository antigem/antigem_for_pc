// Go to file (browser version): Cmd+P on a Mac, Ctrl+P elsewhere, or the search button in the top bar, like VS Code's
// Quick Open. The project's file list comes from the server once per opening (IdeOp 'files': git's list, or the
// folders walked); matching happens here as you type, so typing never waits for the server. The list is kept per
// project for the page's life, so the next opening shows results at once while a fresh list loads.
// "name:12" opens at line 12.
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { Icon } from '../ui/primitives';
import { FileIcon } from './icons/fileIcons';
import { ide } from './state';
import { editor, openFile } from './editor/store';
import type { IdeFileList } from '@shared/web';

const [shown, setShown] = createSignal(false);
export const openQuickOpen = () => setShown(true);
export const toggleQuickOpen = () => setShown((s) => !s);

export const isMac = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform || navigator.userAgent);
/** The shortcut as the user's keyboard writes it. */
export const quickOpenKey = isMac ? '⌘P' : 'Ctrl+P';

/** Results shown at most. */
const SHOWN = 60;

/** Each project's last list (the next opening starts with it). */
const lists = new Map<string, IdeFileList>();

interface Hit {
  rel: string;
  score: number;
  /** Matched character positions in rel (highlighted). */
  marks: number[];
}

const BOUNDARY = /[/\\._\-\s]/;

/**
 * One search word against a relative path: the word as one piece of the file's name (best), of the path, or its
 * letters in order (fuzzy, like VS Code: "edarea" finds EditorArea.tsx). null = not found.
 */
function matchWord(word: string, rel: string, lower: string, nameAt: number): { score: number; marks: number[] } | null {
  const run = (at: number) => Array.from({ length: word.length }, (_, i) => at + i);
  const inName = lower.indexOf(word, nameAt);
  if (inName >= 0) {
    const exact = inName === nameAt && lower.length - nameAt === word.length;
    const start = inName === nameAt;
    return { score: 1000 + (exact ? 1000 : 0) + (start ? 400 : 0) - (inName - nameAt), marks: run(inName) };
  }
  const inPath = lower.indexOf(word);
  if (inPath >= 0) return { score: 500 - Math.min(inPath, 200) + (inPath === 0 || BOUNDARY.test(rel[inPath - 1]) ? 100 : 0), marks: run(inPath) };
  // letters in order, in the name (better) or else the path; letters scattered in too many pieces are no match
  return fuzzy(word, rel, lower, nameAt, 300) ?? fuzzy(word, rel, lower, 0, 100);
}

/** A word start: the first letter, after / . _ - or a space, or a capital after a small letter (EditorArea). */
const wordStart = (rel: string, p: number) => p === 0 || BOUNDARY.test(rel[p - 1]) || (rel[p] !== rel[p].toLowerCase() && rel[p - 1] === rel[p - 1].toLowerCase());

/** [word]'s letters in order from [from]: each at the next word start that comes before the next plain match. */
function fuzzy(word: string, rel: string, lower: string, from: number, base: number): { score: number; marks: number[] } | null {
  const marks: number[] = [];
  let pos = from;
  for (const c of word) {
    const next = lower.indexOf(c, pos);
    if (next < 0) return null;
    // a word start a little further on reads better than a letter in the middle of a word ("ea" -> Editor·Area)
    let p = next;
    if (!wordStart(rel, next) && (marks.length === 0 || next !== marks[marks.length - 1] + 1)) {
      for (let q = lower.indexOf(c, next + 1); q >= 0 && q - next < 24; q = lower.indexOf(c, q + 1)) {
        if (wordStart(rel, q)) {
          p = q;
          break;
        }
      }
    }
    marks.push(p);
    pos = p + 1;
  }
  let runs = 1;
  let starts = 0;
  for (let i = 0; i < marks.length; i++) {
    if (i > 0 && marks[i] !== marks[i - 1] + 1) runs++;
    if (wordStart(rel, marks[i])) starts++;
  }
  if (runs > Math.max(2, Math.ceil(word.length / 2))) return null;
  return { score: base + starts * 20 - runs * 25 - (marks[marks.length - 1] - marks[0]) * 0.5, marks };
}

function search(files: string[], query: string): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: Hit[] = [];
  for (const rel of files) {
    const lower = rel.toLowerCase();
    const nameAt = lower.lastIndexOf('/') + 1;
    let score = 0;
    const marks: number[] = [];
    let ok = true;
    for (const w of words) {
      const m = matchWord(w, rel, lower, nameAt);
      if (!m) {
        ok = false;
        break;
      }
      score += m.score;
      marks.push(...m.marks);
    }
    if (ok) hits.push({ rel, score: score - rel.length * 0.5, marks });
  }
  hits.sort((a, b) => b.score - a.score || a.rel.length - b.rel.length);
  return hits.slice(0, SHOWN);
}

/** "src/a.ts:12" or "a.ts:12:4": the search and the line. */
function parseQuery(q: string): { text: string; line?: number } {
  const m = /^(.*?):(\d+)(?::\d+)?$/.exec(q.trim());
  return m ? { text: m[1], line: Number(m[2]) || undefined } : { text: q.trim() };
}

/** Text with the [marks] (positions from [offset]) in <mark>. */
function Marked(p: { text: string; offset: number; marks: Set<number> }) {
  const parts = () => {
    const out: { t: string; on: boolean }[] = [];
    for (let i = 0; i < p.text.length; i++) {
      const on = p.marks.has(p.offset + i);
      const last = out[out.length - 1];
      if (last && last.on === on) last.t += p.text[i];
      else out.push({ t: p.text[i], on });
    }
    return out;
  };
  return <For each={parts()}>{(x) => (x.on ? <mark>{x.t}</mark> : x.t)}</For>;
}

export function QuickOpen(props: { root: () => string }) {
  // Cmd+P (Mac) / Ctrl+P: before the browser (print) and Monaco. In the terminal, Ctrl+P stays the shell's (previous
  // command); Cmd+P on a Mac is not a terminal key.
  const onKey = (e: KeyboardEvent) => {
    const mod = isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey;
    if (!mod || e.altKey || e.shiftKey || e.key.toLowerCase() !== 'p') return;
    if (!isMac && (e.target as HTMLElement | null)?.closest?.('.xterm')) return;
    e.preventDefault();
    e.stopPropagation();
    toggleQuickOpen();
  };
  onMount(() => window.addEventListener('keydown', onKey, true));
  onCleanup(() => window.removeEventListener('keydown', onKey, true));

  return (
    <Show when={shown() && props.root()}>
      <Finder root={props.root()} />
    </Show>
  );
}

function Finder(props: { root: string }) {
  const [list, setList] = createSignal<IdeFileList | null>(lists.get(props.root) ?? null);
  const [error, setError] = createSignal('');
  const [query, setQuery] = createSignal('');
  const [sel, setSel] = createSignal(0);
  let input!: HTMLInputElement;
  let box!: HTMLDivElement;

  // a fresh list each opening (files come and go); the last one shows meanwhile
  void ide<IdeFileList>({ op: 'files', project: props.root })
    .then((l) => {
      lists.set(props.root, l);
      setList(l);
    })
    .catch((e) => {
      if (!list()) setError(e instanceof Error ? e.message : String(e));
    });

  const parsed = createMemo(() => parseQuery(query()));
  /** Nothing typed: the files open in the editor (most recent first), then the project's first files. */
  const hits = createMemo<Hit[]>(() => {
    const l = list();
    const text = parsed().text;
    if (text) return l ? search(l.files, text) : [];
    const root = props.root.replace(/\/+$/, '');
    const open = editor.tabs
      .filter((t) => t.kind === 'file' && t.path.startsWith(`${root}/`))
      .map((t) => t.path.slice(root.length + 1));
    const seen = new Set(open);
    const rest = (l?.files ?? []).filter((f) => !seen.has(f)).slice(0, Math.max(0, SHOWN - open.length));
    return [...open, ...rest].map((rel) => ({ rel, score: 0, marks: [] }));
  });
  createEffect(on(hits, () => setSel(0)));
  // the chosen row stays in view
  createEffect(() => {
    const i = sel();
    box?.querySelector<HTMLElement>(`[data-i="${i}"]`)?.scrollIntoView({ block: 'nearest' });
  });

  const close = () => setShown(false);
  const choose = (h: Hit | undefined) => {
    if (!h) return;
    const root = props.root.replace(/\/+$/, '');
    openFile(`${root}/${h.rel}`, { line: parsed().line });
    close();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    const n = hits().length;
    if (e.key === 'Escape') {
      e.preventDefault();
      close();
    } else if (e.key === 'ArrowDown') {
      e.preventDefault();
      if (n) setSel((i) => (i + 1) % n);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (n) setSel((i) => (i - 1 + n) % n);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      choose(hits()[sel()]);
    }
  };
  onMount(() => input.focus());

  return (
    <>
      <div class="qo-scrim" onPointerDown={close} />
      <div class="qo" role="dialog" aria-label="Go to file">
        <div class="qo-field">
          <Icon name="search" size={16} />
          <input
            ref={input}
            class="qo-input"
            placeholder="Search files by name (name:line goes to a line)"
            value={query()}
            onInput={(e) => setQuery(e.currentTarget.value)}
            onKeyDown={onKeyDown}
            spellcheck={false}
            autocomplete="off"
          />
        </div>
        <div class="qo-list" ref={box} role="listbox">
          <Show when={!list() && !error()}>
            <div class="qo-note">Loading files…</div>
          </Show>
          <Show when={error()}>
            <div class="qo-note">{error()}</div>
          </Show>
          <Show when={list() && parsed().text && !hits().length}>
            <div class="qo-note">No matching files</div>
          </Show>
          <For each={hits()}>
            {(h, i) => {
              const slash = h.rel.lastIndexOf('/');
              const name = h.rel.slice(slash + 1);
              const dir = slash >= 0 ? h.rel.slice(0, slash) : '';
              const marks = new Set(h.marks);
              return (
                <div
                  class="qo-row"
                  classList={{ on: sel() === i() }}
                  data-i={i()}
                  role="option"
                  aria-selected={sel() === i()}
                  onPointerMove={() => setSel(i())}
                  onClick={() => choose(h)}
                >
                  <FileIcon name={name} class="qo-icon" />
                  <span class="qo-name">
                    <Marked text={name} offset={slash + 1} marks={marks} />
                  </span>
                  <Show when={dir}>
                    <span class="qo-dir">
                      <Marked text={dir} offset={0} marks={marks} />
                    </span>
                  </Show>
                </div>
              );
            }}
          </For>
          <Show when={list()?.truncated && parsed().text}>
            <div class="qo-note">Only the first {list()!.files.length.toLocaleString()} files are searched</div>
          </Show>
        </div>
      </div>
    </>
  );
}
