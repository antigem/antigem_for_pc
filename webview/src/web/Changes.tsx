// The side panel's Changes tab (browser version only): the project's git changes from the bridge (/api/git/*, as the
// Android app's Git screen). A file opens its diff in an editor tab; stage, unstage, discard and commit without a terminal.
import { createEffect, createSignal, For, on, Show } from 'solid-js';
import { Dialog, Icon } from '../ui/primitives';
import { showToast } from '../state/store';
import { ide } from './state';
import { activeTab, openDiff } from './editor/store';
import type { GitFile, GitStatus } from '@shared/web';

type Op = 'gitStage' | 'gitUnstage' | 'gitDiscard';

export function ChangesView(props: { root: string; status: GitStatus | null; error: string; loading: boolean; onChanged: () => void }) {
  const [busy, setBusy] = createSignal(false);
  const [message, setMessage] = createSignal('');
  const [discard, setDiscard] = createSignal<GitFile[] | null>(null);

  // ✨ Git commit generator (Settings → Git commit generator, src/web/commitGen.ts): shown only when turned on; asked
  // again with each refresh of the changes (cheap: a setting), so turning it on or off shows here without a reload
  const [genOn, setGenOn] = createSignal(false);
  const [generating, setGenerating] = createSignal(false);
  createEffect(
    on(
      () => props.status,
      () => {
        ide<boolean>({ op: 'commitGenEnabled' }).then(setGenOn, () => setGenOn(false));
      },
    ),
  );
  const generate = async () => {
    if (generating()) return;
    setGenerating(true);
    try {
      const m = await ide<string>({ op: 'commitMessage', project: props.root }, 130_000);
      setMessage(m);
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setGenerating(false);
    }
  };

  const run = async (op: Op, files: GitFile[]) => {
    if (!files.length || busy()) return;
    setBusy(true);
    try {
      await ide({ op, project: props.root, paths: files.map((f) => f.path) });
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
      props.onChanged();
    }
  };

  const commit = async () => {
    const m = message().trim();
    if (!m || busy() || !props.status?.stagedFiles.length) return;
    setBusy(true);
    try {
      await ide({ op: 'gitCommit', project: props.root, message: m });
      setMessage('');
      showToast('Committed', 'success');
    } catch (e) {
      showToast(e instanceof Error ? e.message : String(e), 'error');
    } finally {
      setBusy(false);
      props.onChanged();
    }
  };

  const selected = () => {
    const t = activeTab();
    return t?.kind === 'diff' && t.diff ? `${t.diff.staged ? 's' : 'u'}:${t.diff.file}` : null;
  };

  const Row = (p: { f: GitFile; section: 'staged' | 'changes' | 'untracked' }) => {
    const name = () => p.f.path.split('/').pop() ?? p.f.path;
    const dir = () => p.f.path.slice(0, Math.max(0, p.f.path.length - name().length - 1));
    const staged = p.section === 'staged';
    const letter = () => (p.section === 'untracked' ? 'U' : p.f.status || 'M');
    return (
      <div class="wg-row" classList={{ sel: selected() === `${staged ? 's' : 'u'}:${p.f.path}` }}>
        <button
          class="wg-file"
          title={p.f.oldPath ? `${p.f.oldPath} → ${p.f.path}` : p.f.path}
          onClick={() => openDiff({ project: props.root, file: p.f.path, staged, untracked: p.section === 'untracked' }, { preview: true })}
          onDblClick={() => openDiff({ project: props.root, file: p.f.path, staged, untracked: p.section === 'untracked' })}
        >
          <span class="wg-name" classList={{ gone: p.f.status === 'D' }}>
            {name()}
          </span>
          <span class="wg-dir">{dir()}</span>
        </button>
        <span class="wg-actions">
          <Show when={!staged}>
            <button class="icon-btn wg-act" title="Discard the changes" disabled={busy()} onClick={() => setDiscard([p.f])}>
              <Icon name="replay" size={15} />
            </button>
          </Show>
          <button class="icon-btn wg-act" title={staged ? 'Unstage' : 'Stage'} disabled={busy()} onClick={() => void run(staged ? 'gitUnstage' : 'gitStage', [p.f])}>
            <Show when={staged} fallback={<Icon name="add" size={16} />}>
              <Minus />
            </Show>
          </button>
        </span>
        <span class={`wg-status s-${letter()}`}>{letter()}</span>
      </div>
    );
  };

  const Section = (p: { title: string; files: GitFile[]; section: 'staged' | 'changes' | 'untracked' }) => (
    <Show when={p.files.length}>
      <div class="wg-section">
        <span class="wg-section-title">
          {p.title} <span class="wg-count">{p.files.length}</span>
        </span>
        <span class="wg-actions always">
          <Show when={p.section !== 'staged'}>
            <button class="icon-btn wg-act" title="Discard all" disabled={busy()} onClick={() => setDiscard(p.files)}>
              <Icon name="replay" size={15} />
            </button>
          </Show>
          <button
            class="icon-btn wg-act"
            title={p.section === 'staged' ? 'Unstage all' : 'Stage all'}
            disabled={busy()}
            onClick={() => void run(p.section === 'staged' ? 'gitUnstage' : 'gitStage', p.files)}
          >
            <Show when={p.section === 'staged'} fallback={<Icon name="add" size={16} />}>
              <Minus />
            </Show>
          </button>
        </span>
      </div>
      <For each={p.files}>{(f) => <Row f={f} section={p.section} />}</For>
    </Show>
  );

  const total = () => {
    const s = props.status;
    return s ? s.stagedFiles.length + s.unstagedFiles.length + s.untrackedFiles.length : 0;
  };

  return (
    <div class="wg">
      <Show when={props.error}>
        <div class="wf-note error">{props.error}</div>
      </Show>
      <Show when={!props.status && props.loading && !props.error}>
        <div class="wf-note">Loading…</div>
      </Show>
      <Show when={props.status && !props.status.isGitRepo}>
        <div class="wf-note">This folder is not a git repository.</div>
      </Show>
      <Show when={props.status?.isGitRepo && props.status} keyed>
        {(s) => (
          <>
            <div class="wg-branch">
              <Icon name="account_tree" size={15} />
              <span class="wg-branch-name">{s.branch || 'HEAD'}</span>
              <Show when={s.ahead > 0}>
                <span class="wg-ab" title="Commits to push">
                  ↑{s.ahead}
                </span>
              </Show>
              <Show when={s.behind > 0}>
                <span class="wg-ab" title="Commits to pull">
                  ↓{s.behind}
                </span>
              </Show>
            </div>
            <div class="wg-commit">
              <div class="wg-message-box" classList={{ gen: genOn() }}>
                <textarea
                  class="wg-message"
                  rows={2}
                  placeholder={generating() ? 'Copilot is writing a message…' : s.stagedFiles.length ? 'Commit message (Ctrl+Enter)' : 'Stage changes to commit them'}
                  value={message()}
                  disabled={generating()}
                  onInput={(e) => setMessage(e.currentTarget.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
                      e.preventDefault();
                      void commit();
                    }
                  }}
                />
                <Show when={genOn()}>
                  <button
                    class="icon-btn wg-gen"
                    classList={{ busy: generating() }}
                    title={generating() ? 'Writing a commit message…' : 'Write a commit message with Copilot'}
                    aria-label="Generate commit message"
                    disabled={generating() || total() === 0}
                    onClick={() => void generate()}
                  >
                    <Icon name="auto_awesome" size={16} />
                  </button>
                </Show>
              </div>
              <button class="filled-btn wg-commit-btn" disabled={busy() || !message().trim() || !s.stagedFiles.length} onClick={() => void commit()}>
                <Icon name="check" size={16} />
                Commit
                <Show when={s.stagedFiles.length}>
                  <span class="wg-commit-n">{s.stagedFiles.length}</span>
                </Show>
              </button>
            </div>
            <Show when={total() === 0}>
              <div class="wf-note">No changes</div>
            </Show>
            <Section title="Staged" files={s.stagedFiles} section="staged" />
            <Section title="Changes" files={s.unstagedFiles} section="changes" />
            <Section title="Untracked" files={s.untrackedFiles} section="untracked" />
          </>
        )}
      </Show>
      <Dialog
        open={!!discard()}
        onClose={() => setDiscard(null)}
        title="Discard changes?"
        actions={
          <>
            <button class="text-btn" onClick={() => setDiscard(null)}>
              Cancel
            </button>
            <button
              class="text-btn strong danger"
              onClick={() => {
                const files = discard() ?? [];
                setDiscard(null);
                void run('gitDiscard', files);
              }}
            >
              Discard
            </button>
          </>
        }
      >
        <p class="wd-text">
          {discard()?.length === 1 ? `The changes to ${discard()![0].path} are lost.` : `The changes to ${discard()?.length ?? 0} files are lost.`} New (untracked) files are
          deleted. This cannot be undone.
        </p>
      </Dialog>
    </div>
  );
}

/** − (the icon set has no "remove"). */
function Minus() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M5 11h14v2H5z" fill="currentColor" />
    </svg>
  );
}
