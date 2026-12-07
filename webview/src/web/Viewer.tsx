// The side panel's viewer (browser version only): a file of the project with line numbers and the chat's code colours,
// a picture, a git diff, or text the host sends (VS Code would open these in an editor tab). Read-only.
import { createEffect, createMemo, createResource, createSignal, Match, on, Show, Switch } from 'solid-js';
import { highlight } from '../markdown/highlight';
import { Icon } from '../ui/primitives';
import { showToast } from '../state/store';
import { ide, openInViewer, setViewer, viewer, type ViewerTarget } from './state';
import { copyText, shortPath } from './util';
import type { GitDiff, IdeFile } from '@shared/web';

/** Longer text is shown without colours (colouring it would freeze the page). */
const HIGHLIGHT_MAX = 300_000;

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/** The highlighter's language for a file (it knows most by their extension). */
function langFor(p: string): string {
  const base = (p.split(/[\\/]/).pop() ?? '').toLowerCase();
  if (base === 'dockerfile' || base.startsWith('dockerfile.')) return 'dockerfile';
  if (/^\.(bash|zsh)rc$|^\.profile$/.test(base)) return 'sh';
  const ext = base.includes('.') ? base.slice(base.lastIndexOf('.') + 1) : '';
  return ({ mts: 'ts', cts: 'ts', gradle: 'kotlin' } as Record<string, string>)[ext] ?? ext;
}

const size = (n: number) => (n < 1024 ? `${n} B` : n < 1048576 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1048576).toFixed(1)} MB`);

export function Viewer(props: { root: string; expanded: boolean; onExpand: () => void }) {
  const t = () => viewer() as ViewerTarget;
  const path = () => {
    const v = t();
    return v.kind === 'file' ? v.path : v.kind === 'diff' ? joinPath(v.project, v.file) : '';
  };
  const title = () => {
    const v = t();
    return v.kind === 'text' ? v.title : (path().split(/[\\/]/).pop() ?? path());
  };
  const sub = () => {
    const v = t();
    if (v.kind === 'text') return '';
    const dir = path().slice(0, Math.max(0, path().length - title().length - 1));
    return (v.kind === 'diff' ? (v.staged ? 'Staged · ' : 'Changes · ') : '') + shortPath(dir, props.root);
  };
  const [reload, setReloadCount] = createSignal(0);
  const setReload = () => setReloadCount((n) => n + 1);

  return (
    <div class="wv">
      <div class="wv-head">
        <button class="icon-btn wv-btn" title="Back" onClick={() => setViewer(null)}>
          <Icon name="arrow_back" size={18} />
        </button>
        <div class="wv-title">
          <span class="wv-name" title={path() || title()}>
            {title()}
          </span>
          <Show when={sub()}>
            <span class="wv-sub">{sub()}</span>
          </Show>
        </div>
        <Show when={t().kind === 'diff' && !(t() as { untracked?: boolean }).untracked}>
          <button class="icon-btn wv-btn" title="Open the file" onClick={() => openInViewer({ kind: 'file', path: path() })}>
            <Icon name="description_o" size={17} />
          </button>
        </Show>
        <Show when={path()}>
          <button
            class="icon-btn wv-btn"
            title="Copy the path"
            onClick={() => {
              copyText(path());
              showToast('Path copied', 'success');
            }}
          >
            <Icon name="copy" size={16} />
          </button>
          <button class="icon-btn wv-btn" title="Reload" onClick={setReload}>
            <Icon name="refresh" size={17} />
          </button>
        </Show>
        <button class="icon-btn wv-btn" title={props.expanded ? 'Narrower' : 'Wider'} onClick={props.onExpand}>
          <Icon name={props.expanded ? 'close_fullscreen' : 'open_in_full'} size={16} />
        </button>
      </div>
      <Switch>
        <Match when={t().kind === 'file' && (t() as Extract<ViewerTarget, { kind: 'file' }>)} keyed>
          {(f) => <FileBody path={f.path} line={f.line} endLine={f.endLine} reload={reload()} />}
        </Match>
        <Match when={t().kind === 'text' && (t() as Extract<ViewerTarget, { kind: 'text' }>)} keyed>
          {(x) => <CodeView text={x.content} lang={x.language || langFor(x.title)} />}
        </Match>
        <Match when={t().kind === 'diff' && (t() as Extract<ViewerTarget, { kind: 'diff' }>)} keyed>
          {(d) => <DiffBody target={d} reload={reload()} />}
        </Match>
      </Switch>
    </div>
  );
}

function joinPath(dir: string, file: string) {
  if (/^([a-zA-Z]:)?[\\/]/.test(file)) return file;
  return `${dir.replace(/[\\/]+$/, '')}/${file}`;
}

function FileBody(props: { path: string; line?: number; endLine?: number; reload: number }) {
  const [file] = createResource(
    () => [props.path, props.reload] as const,
    ([p]) => ide<IdeFile>({ op: 'read', path: p }),
  );
  return (
    <Switch>
      <Match when={file.error}>
        <div class="wv-note error">{(file.error as Error)?.message ?? 'Cannot open the file'}</div>
      </Match>
      <Match when={file.loading && !file.latest}>
        <div class="wv-note">Opening…</div>
      </Match>
      <Match when={file.latest} keyed>
        {(f) => (
          <Switch>
            <Match when={f.category === 'image' && f.base64}>
              <div class="wv-image">
                <img src={`data:${f.mime || 'image/png'};base64,${f.base64}`} alt={props.path} />
                <span class="wv-meta">
                  {f.mime} · {size(f.size)}
                </span>
              </div>
            </Match>
            <Match when={f.category === 'text' && f.text !== undefined}>
              <Show when={f.truncated}>
                <div class="wv-banner">Large file ({size(f.size)}): showing its start</div>
              </Show>
              <CodeView text={f.text!} lang={langFor(props.path)} line={props.line} endLine={props.endLine} />
            </Match>
            <Match when={true}>
              <div class="wv-note">
                {f.category === 'image' ? 'This picture is too large to show here' : 'This file is not text: it cannot be shown here'} ({size(f.size)}
                {f.mime ? `, ${f.mime}` : ''})
              </div>
            </Match>
          </Switch>
        )}
      </Match>
    </Switch>
  );
}

function DiffBody(props: { target: Extract<ViewerTarget, { kind: 'diff' }>; reload: number }) {
  const [diff] = createResource(
    () => [props.target, props.reload] as const,
    ([d]) => ide<GitDiff>({ op: 'gitDiff', project: d.project, file: d.file, staged: d.staged }),
  );
  return (
    <Switch>
      <Match when={diff.error}>
        <div class="wv-note error">{(diff.error as Error)?.message ?? 'Cannot read the changes'}</div>
      </Match>
      <Match when={diff.loading && !diff.latest}>
        <div class="wv-note">Opening…</div>
      </Match>
      <Match when={diff.latest} keyed>
        {(d) => (
          <Show when={d.diff.trim()} fallback={<div class="wv-note">No changes to show (a binary file, or a change of permissions only)</div>}>
            <div class="wv-banner diff">
              <span class="wv-add">+{d.additions}</span> <span class="wv-del">−{d.deletions}</span>
            </div>
            <div class="wv-code">
              <pre class="code-body wv-text wv-diff">
                <code innerHTML={d.diff.length <= HIGHLIGHT_MAX * 3 ? highlight(d.diff, 'diff') : esc(d.diff)} />
              </pre>
            </div>
          </Show>
        )}
      </Match>
    </Switch>
  );
}

/** Text with line numbers; [line]..[endLine] marked and scrolled to. */
function CodeView(props: { text: string; lang: string; line?: number; endLine?: number }) {
  const lines = createMemo(() => props.text.split('\n').length);
  const html = createMemo(() => (props.text.length <= HIGHLIGHT_MAX ? highlight(props.text, props.lang) : esc(props.text)));
  const gutter = createMemo(() => {
    const out: string[] = new Array(lines());
    for (let i = 0; i < out.length; i++) out[i] = String(i + 1);
    return out.join('\n');
  });
  let box: HTMLDivElement | undefined;
  let code: HTMLPreElement | undefined;
  createEffect(
    on([() => props.line, html], ([line]) => {
      if (!line || !box) return;
      requestAnimationFrame(() => {
        if (!box || !code) return;
        const lh = code.scrollHeight / Math.max(1, lines());
        box.scrollTop = Math.max(0, (line - 1) * lh - box.clientHeight / 3);
      });
    }),
  );
  return (
    <div class="wv-code" ref={box}>
      <div class="wv-code-inner">
        <pre class="wv-gutter" aria-hidden="true">
          {gutter()}
        </pre>
        <pre class="code-body wv-text" ref={code}>
          <code innerHTML={html()} />
        </pre>
        <Show when={props.line}>
          <div
            class="wv-mark"
            style={{
              top: `calc(${props.line! - 1} * var(--wv-lh) + 12px)`,
              height: `calc(${Math.max(1, (props.endLine ?? props.line!) - props.line! + 1)} * var(--wv-lh))`,
            }}
          />
        </Show>
      </div>
    </div>
  );
}
