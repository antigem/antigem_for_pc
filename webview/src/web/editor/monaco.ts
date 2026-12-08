// Monaco, VS Code's own editor, for the browser version's editor tabs: the editor, its features (find / replace, go to
// line, folding, multi-cursor, the diff view) and the syntax colours of ~80 languages. No language services (no
// TypeScript / JSON / CSS workers): this is an editor, not an IDE. Loaded the first time a file opens.
import * as monaco from 'monaco-esm/editor/editor.api.js';
import 'monaco-esm/features/register.all.js';
import 'monaco-esm/languages/definitions/register.all.js';
import 'monaco-esm/base/browser/ui/codicons/codicon/codicon.css';
import 'monaco-esm/base/browser/ui/codicons/codicon/codicon-modifiers.css';
import EditorWorker from 'monaco-esm/editor/editor.worker.js?worker';
import { createEffect, createRoot } from 'solid-js';
import { allThemes, currentTheme } from '../../theme';
import { resolveTheme } from '../../themes';

(self as unknown as { MonacoEnvironment: unknown }).MonacoEnvironment = {
  getWorker: () => new EditorWorker(),
};

export { monaco };
export type Monaco = typeof monaco;

// JSON has no plain colouring among Monaco's languages (its JSON support is a language service): a small one
const jsonTokens: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenizer: {
    root: [
      [/"(?:[^"\\]|\\.)*"(?=\s*:)/, 'type'],
      [/"(?:[^"\\]|\\.)*"/, 'string'],
      [/-?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?/, 'number'],
      [/\b(?:true|false|null)\b/, 'keyword'],
      [/\/\/.*$/, 'comment'],
      [/\/\*/, 'comment', '@comment'],
      [/[{}[\],:]/, 'delimiter'],
    ],
    comment: [
      [/[^*/]+/, 'comment'],
      [/\*\//, 'comment', '@pop'],
      [/[*/]/, 'comment'],
    ],
  },
};
if (!monaco.languages.getLanguages().some((l) => l.id === 'json')) {
  monaco.languages.register({ id: 'json', extensions: ['.json', '.jsonc', '.json5', '.webmanifest', '.code-workspace'], filenames: ['.babelrc', '.eslintrc', 'tsconfig.json'], aliases: ['JSON'] });
  monaco.languages.setMonarchTokensProvider('json', jsonTokens);
  monaco.languages.setLanguageConfiguration('json', {
    brackets: [
      ['{', '}'],
      ['[', ']'],
    ],
    autoClosingPairs: [
      { open: '{', close: '}' },
      { open: '[', close: ']' },
      { open: '"', close: '"', notIn: ['string'] },
    ],
    comments: { lineComment: '//', blockComment: ['/*', '*/'] },
  });
}
// a few names Monaco does not know by their extension
const EXTRA: Record<string, string> = { '.mts': 'typescript', '.cts': 'typescript', '.gradle': 'kotlin', '.kts': 'kotlin', '.zshrc': 'shell', '.bashrc': 'shell', '.env': 'ini', '.toml': 'ini' };

/** Monaco's language for a file name ('plaintext' when unknown). */
export function languageFor(name: string): string {
  const base = (name.split(/[\\/]/).pop() ?? '').toLowerCase();
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.')) : '';
  for (const l of monaco.languages.getLanguages()) {
    if (l.filenames?.some((f) => f.toLowerCase() === base)) return l.id;
  }
  if (EXTRA[ext] || EXTRA[base]) return EXTRA[ext] || EXTRA[base];
  for (const l of monaco.languages.getLanguages()) {
    if (ext && l.extensions?.some((e) => e.toLowerCase() === ext)) return l.id;
  }
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile';
  if (base === 'makefile') return 'shell';
  return 'plaintext';
}

/** A language name from the host (web.openText) or a code block, as Monaco knows it. */
export function languageId(lang: string | null | undefined, title: string): string {
  const l = (lang ?? '').toLowerCase();
  if (l) {
    const hit = monaco.languages.getLanguages().find((x) => x.id === l || x.aliases?.some((a) => a.toLowerCase() === l) || x.extensions?.includes('.' + l));
    if (hit) return hit.id;
    if (l === 'ts' || l === 'tsx') return 'typescript';
    if (l === 'js' || l === 'jsx') return 'javascript';
    if (l === 'sh' || l === 'bash' || l === 'zsh') return 'shell';
    if (l === 'diff' || l === 'patch') return 'plaintext';
  }
  return languageFor(title);
}

// ------------------------------------------------------------------------------------------------ the app's colours

const hex6 = (c: number | undefined, fallback: string) => (c === undefined ? fallback : '#' + (c & 0xffffff).toString(16).padStart(6, '0'));
/** #rrggbbaa with [alpha] 0..1. */
const withAlpha = (c: string, alpha: number) => c + Math.round(alpha * 255).toString(16).padStart(2, '0');

/** The app theme as Monaco's theme (re-made whenever the theme changes). */
function applyTheme() {
  const t = currentTheme();
  const m = resolveTheme(t, allThemes());
  const dark = t.dark;
  const bg = hex6(m.editor_bg ?? m.code_bg, dark ? '#1e1e1e' : '#ffffff');
  const fg = hex6(m.editor_text ?? m.code_text, dark ? '#d4d4d4' : '#1f1f1f');
  const muted = hex6(m.editor_muted, dark ? '#858585' : '#6e7681');
  const panel = hex6(m.editor_panel, dark ? '#252526' : '#f3f3f3');
  const border = hex6(m.editor_border, dark ? '#3c3c3c' : '#d4d4d4');
  const sel = hex6(m.editor_selection, dark ? '#264f78' : '#add6ff');
  const line = hex6(m.editor_line, dark ? '#2a2d2e' : '#f2f2f2');
  const primary = hex6(m.primary, '#4f8cff');
  const added = hex6(m.success, '#3fb950');
  const removed = hex6(m.danger, '#f85149');
  const s = (k: string, f: string) => hex6(m[k], f).slice(1);
  monaco.editor.defineTheme('antigem', {
    base: dark ? 'vs-dark' : 'vs',
    inherit: true,
    rules: [
      { token: '', foreground: fg.slice(1) },
      { token: 'comment', foreground: s('syntax_comment', '6a9955'), fontStyle: 'italic' },
      { token: 'keyword', foreground: s('syntax_keyword', 'c586c0') },
      { token: 'keyword.json', foreground: s('syntax_number', 'b5cea8') },
      { token: 'string', foreground: s('syntax_string', 'ce9178') },
      { token: 'string.escape', foreground: s('syntax_number', 'd7ba7d') },
      { token: 'regexp', foreground: s('syntax_string', 'd16969') },
      { token: 'number', foreground: s('syntax_number', 'b5cea8') },
      { token: 'type', foreground: s('syntax_type', '4ec9b0') },
      { token: 'type.identifier', foreground: s('syntax_type', '4ec9b0') },
      { token: 'tag', foreground: s('syntax_function', '569cd6') },
      { token: 'metatag', foreground: s('syntax_annotation', 'c586c0') },
      { token: 'annotation', foreground: s('syntax_annotation', 'dcdcaa') },
      { token: 'attribute.name', foreground: s('syntax_type', '9cdcfe') },
      { token: 'attribute.value', foreground: s('syntax_string', 'ce9178') },
      { token: 'key', foreground: s('syntax_function', '9cdcfe') },
      { token: 'string.key.json', foreground: s('syntax_function', '9cdcfe') },
      { token: 'predefined', foreground: s('syntax_function', 'dcdcaa') },
      { token: 'delimiter', foreground: s('syntax_punctuation', 'd4d4d4') },
      { token: 'operator', foreground: s('syntax_punctuation', 'd4d4d4') },
      { token: 'variable', foreground: fg.slice(1) },
      { token: 'variable.predefined', foreground: s('syntax_type', '4fc1ff') },
      { token: 'constant', foreground: s('syntax_number', '4fc1ff') },
      { token: 'emphasis', fontStyle: 'italic' },
      { token: 'strong', fontStyle: 'bold' },
      { token: 'header', foreground: s('syntax_keyword', '569cd6'), fontStyle: 'bold' },
    ],
    colors: {
      'editor.background': bg,
      'editor.foreground': fg,
      'editorLineNumber.foreground': withAlpha(muted, 0.75),
      'editorLineNumber.activeForeground': fg,
      'editor.selectionBackground': withAlpha(sel, 0.85),
      'editor.inactiveSelectionBackground': withAlpha(sel, 0.45),
      'editor.lineHighlightBackground': line,
      'editor.lineHighlightBorder': '#00000000',
      'editorCursor.foreground': primary,
      'editorIndentGuide.background1': withAlpha(border, 0.8),
      'editorIndentGuide.activeBackground1': muted,
      'editorWhitespace.foreground': withAlpha(muted, 0.4),
      'editorGutter.background': bg,
      'editorWidget.background': panel,
      'editorWidget.border': border,
      'editorHoverWidget.background': panel,
      'editorHoverWidget.border': border,
      'editorSuggestWidget.background': panel,
      'editorSuggestWidget.border': border,
      // the right-click menu
      'menu.background': panel,
      'menu.foreground': fg,
      'menu.border': border,
      'menu.selectionBackground': withAlpha(primary, 0.28),
      'menu.selectionForeground': fg,
      'menu.separatorBackground': border,
      'input.background': bg,
      'input.border': border,
      'focusBorder': withAlpha(primary, 0.8),
      'minimap.background': bg,
      'scrollbar.shadow': '#00000000',
      'scrollbarSlider.background': withAlpha(muted, 0.25),
      'scrollbarSlider.hoverBackground': withAlpha(muted, 0.4),
      'scrollbarSlider.activeBackground': withAlpha(muted, 0.55),
      'editorOverviewRuler.border': '#00000000',
      'diffEditor.insertedTextBackground': withAlpha(added, 0.22),
      'diffEditor.removedTextBackground': withAlpha(removed, 0.22),
      'diffEditor.insertedLineBackground': withAlpha(added, 0.12),
      'diffEditor.removedLineBackground': withAlpha(removed, 0.12),
      'diffEditorGutter.insertedLineBackground': withAlpha(added, 0.2),
      'diffEditorGutter.removedLineBackground': withAlpha(removed, 0.2),
      'diffEditor.diagonalFill': withAlpha(muted, 0.15),
      'editor.findMatchBackground': withAlpha(hex6(m.warning, '#d18616'), 0.45),
      'editor.findMatchHighlightBackground': withAlpha(hex6(m.warning, '#d18616'), 0.22),
      'editor.wordHighlightBackground': withAlpha(sel, 0.35),
      'editorBracketMatch.background': withAlpha(primary, 0.15),
      'editorBracketMatch.border': withAlpha(primary, 0.6),
    },
  });
  monaco.editor.setTheme('antigem');
}

createRoot(() =>
  createEffect(() => {
    currentTheme();
    applyTheme();
  }),
);
