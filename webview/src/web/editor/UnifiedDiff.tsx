// A diff as git's text, coloured (the editor shows this when the two versions of a file cannot be read: a binary
// file, a very large one, no git).
import { createResource, Match, Show, Switch } from 'solid-js';
import { highlight } from '../../markdown/highlight';
import { ide } from '../state';
import type { GitDiff } from '@shared/web';
import type { DiffRef } from './store';

const HIGHLIGHT_MAX = 900_000;
const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

export function UnifiedDiff(props: { target: DiffRef; reload: number }) {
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
                <code innerHTML={d.diff.length <= HIGHLIGHT_MAX ? highlight(d.diff, 'diff') : esc(d.diff)} />
              </pre>
            </div>
          </Show>
        )}
      </Match>
    </Switch>
  );
}
