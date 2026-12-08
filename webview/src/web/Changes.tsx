// The side panel's Changes tab (browser version only), laid out like VS Code's Source Control: the branch (switch,
// create, pull, push), the commit box (✨ message, "Committing…" while it runs), then "Staged Changes" and "Changes"
// as folding sections (untracked files are in Changes with U, as in VS Code). Rows show the file's icon, its name tinted
// by what happened (M changed, U new, A added, D deleted, R renamed) and its folder; under the pointer: open the file,
// discard, stage / unstage. A list or a folder tree (remembered). A file opens its diff in an editor tab. The project's
// git changes come from the bridge (/api/git/*, as the Android app's Git screen).
import { batch, createEffect, createMemo, createSignal, For, on, Show, type JSX } from 'solid-js';
import { Dialog, DropdownMenu, Icon, type MenuItem } from '../ui/primitives';
import { showToast } from '../state/store';
import { ide } from './state';
import { activeTab, openDiff, openFile } from './editor/store';
import { FileIcon } from './icons/fileIcons';
import { Codicon } from './codicons';
import { CommitsPane } from './Commits';
import type { GitBranch, GitFile, GitStatus } from '@shared/web';

type Op = 'gitStage' | 'gitUnstage' | 'gitDiscard';
type Section = 'staged' | 'changes';

const PREFS = 'antigem-web-scm';
const prefs: { tree?: boolean; closed?: Section[] } = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) ?? '{}');
  } catch {
    return {};
  }
})();
const [treeView, setTreeView] = createSignal(!!prefs.tree);
const [closed, setClosed] = createSignal<Section[]>(Array.isArray(prefs.closed) ? prefs.closed : []);
createEffect(() => {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ tree: treeView(), closed: closed() }));
  } catch {
    /* private mode */
  }
});

const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const nameOf = (p: string) => p.split('/').pop() ?? p;
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
/** The letter VS Code shows (git's '?' for a new file is U). */
const letterOf = (f: GitFile, section: Section) => (f.status && f.status !== '?' ? f.status : section === 'changes' ? 'U' : 'M');
const TITLES: Record<string, string> = { M: 'Modified', U: 'Untracked', A: 'Added', D: 'Deleted', R: 'Renamed', C: 'Copied', '!': 'Conflict' };

export function ChangesView(props: { root: string; status: GitStatus | null; error: string; loading: boolean; onChanged: () => void }) {
  const [busy, setBusy] = createSignal(false);
  /** What git is doing now ("Committing…", "Pushing…"): the button and the progress line say it. */
  const [doing, setDoing] = createSignal('');
  const [working, setWorking] = createSignal<ReadonlySet<string>>(new Set());
  const [text, setText] = createSignal('');
  const [discard, setDiscard] = createSignal<GitFile[] | null>(null);
  const [stageAll, setStageAll] = createSignal(false);
  const [branches, setBranches] = createSignal<GitBranch[] | null>(null);
  const [branchOpen, setBranchOpen] = createSignal(false);
  const [newBranch, setNewBranch] = createSignal<string | null>(null);
  const [moreOpen, setMoreOpen] = createSignal(false);
  let branchBtn!: HTMLButtonElement;
  let moreBtn!: HTMLButtonElement;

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
      setText(await ide<string>({ op: 'commitMessage', project: props.root }, 130_000));
    } catch (e) {
      showToast(message(e), 'error');
    } finally {
      setGenerating(false);
    }
  };

  const staged = () => props.status?.stagedFiles ?? [];
  /** Changes: changed tracked files and new ones, by path (as VS Code lists them). */
  const changes = createMemo(() => {
    const s = props.status;
    if (!s) return [];
    return [...s.unstagedFiles, ...s.untrackedFiles.map((f) => ({ ...f, status: f.status === '?' || !f.status ? 'U' : f.status }))].sort((a, b) => a.path.localeCompare(b.path));
  });
  const total = () => staged().length + changes().length;

  /** git work; [label]: what the progress line says. */
  const job = async (label: string, run: () => Promise<unknown>, paths: string[] = []) => {
    if (busy()) return false;
    batch(() => {
      setBusy(true);
      setDoing(label);
      if (paths.length) setWorking(new Set(paths));
    });
    try {
      await run();
      return true;
    } catch (e) {
      showToast(message(e), 'error');
      return false;
    } finally {
      batch(() => {
        setBusy(false);
        setDoing('');
        setWorking(new Set<string>());
      });
      props.onChanged();
    }
  };

  const run = (op: Op, files: GitFile[]) => {
    if (!files.length) return;
    const label = op === 'gitStage' ? 'Staging…' : op === 'gitUnstage' ? 'Unstaging…' : 'Discarding…';
    void job(label, () => ide({ op, project: props.root, paths: files.map((f) => f.path) }), files.map((f) => f.path));
  };

  const commit = async (all = false) => {
    const m = text().trim();
    if (!m || busy()) return;
    if (!staged().length && !all) {
      if (changes().length) setStageAll(true);
      return;
    }
    const ok = await job(all ? 'Staging and committing…' : 'Committing…', async () => {
      if (all) await ide({ op: 'gitStage', project: props.root, paths: changes().map((f) => f.path) });
      await ide({ op: 'gitCommit', project: props.root, message: m });
    });
    if (ok) {
      setText('');
      showToast('Committed', 'success');
    }
  };

  const remote = async (op: 'gitPush' | 'gitPull') => {
    const ok = await job(op === 'gitPush' ? 'Pushing…' : 'Pulling…', () => ide({ op, project: props.root }, 300_000));
    if (ok) showToast(op === 'gitPush' ? 'Pushed' : 'Pulled', 'success');
  };

  const openBranches = () => {
    setBranchOpen((o) => !o);
    setBranches(null);
    ide<GitBranch[]>({ op: 'gitBranches', project: props.root }).then(setBranches, (e) => {
      setBranches([]);
      showToast(message(e), 'error');
    });
  };
  const checkout = (branch: string, create = false) => {
    void job(create ? `Creating ${branch}…` : `Switching to ${branch}…`, () => ide({ op: 'gitCheckout', project: props.root, branch, create }));
  };
  const branchItems = (): MenuItem[] => {
    const list = branches();
    const items: MenuItem[] = [{ label: 'Create a branch…', icon: 'add', onClick: () => setNewBranch('') }];
    if (!list) return [...items, { label: 'Loading the branches…', divider: true, onClick: () => {} }];
    const local = list.filter((b) => !b.isRemote);
    const remotes = list.filter((b) => b.isRemote && !/\/HEAD$/.test(b.name));
    local.forEach((b, i) =>
      items.push({ label: b.name, icon: b.isCurrent ? 'check' : undefined, description: b.isCurrent ? 'current' : undefined, divider: i === 0, onClick: () => !b.isCurrent && checkout(b.name) }),
    );
    remotes.slice(0, 30).forEach((b, i) =>
      items.push({
        label: b.name,
        icon: 'cloud',
        description: i === 0 ? 'remote' : undefined,
        divider: i === 0,
        // a remote branch: a local one that follows it
        onClick: () => {
          const name = b.name.replace(/^[^/]+\//, '');
          if (local.some((l) => l.name === name)) checkout(name);
          else checkout(name, true);
        },
      }),
    );
    return items;
  };

  const moreItems = (): MenuItem[] => {
    const items: MenuItem[] = [
      { label: 'Pull', icon: 'download', description: 'Get the remote’s commits', onClick: () => void remote('gitPull') },
      { label: 'Push', icon: 'upload', description: 'Send your commits', onClick: () => void remote('gitPush') },
    ];
    if (changes().length && text().trim()) items.push({ label: 'Commit all', icon: 'check', description: 'Stage every change and commit', divider: true, onClick: () => void commit(true) });
    items.push({ label: treeView() ? 'View as list' : 'View as tree', icon: 'account_tree', divider: true, onClick: () => setTreeView((t) => !t) });
    if (changes().length) items.push({ label: 'Stage all changes', icon: 'add', divider: true, onClick: () => run('gitStage', changes()) });
    if (staged().length) items.push({ label: 'Unstage all', divider: !changes().length, onClick: () => run('gitUnstage', staged()) });
    if (changes().length) items.push({ label: 'Discard all changes', icon: 'replay', color: 'var(--danger)', iconColor: 'var(--danger)', onClick: () => setDiscard(changes()) });
    return items;
  };

  const selected = () => {
    const t = activeTab();
    return t?.kind === 'diff' && t.diff ? `${t.diff.staged ? 's' : 'u'}:${t.diff.file}` : null;
  };

  const openChange = (f: GitFile, section: Section, keep: boolean) =>
    openDiff({ project: props.root, file: f.path, staged: section === 'staged', untracked: section === 'changes' && letterOf(f, section) === 'U' }, { preview: !keep });
  const fullPath = (rel: string) => `${props.root.replace(/[\\/]+$/, '')}/${rel}`;

  const Row = (p: { f: GitFile; section: Section; depth?: number; tree?: boolean }) => {
    const letter = () => letterOf(p.f, p.section);
    const isStaged = p.section === 'staged';
    const pad = () => (p.tree ? 8 + (p.depth ?? 0) * 12 : 18);
    return (
      <div
        class={`wg-row s-${letter() === '?' ? 'U' : letter()}`}
        classList={{ sel: selected() === `${isStaged ? 's' : 'u'}:${p.f.path}`, working: working().has(p.f.path) }}
        style={{ 'padding-left': `${pad()}px` }}
        title={`${p.f.oldPath ? `${p.f.oldPath} → ` : ''}${p.f.path} • ${TITLES[letter()] ?? letter()}${isStaged ? ' (staged)' : ''}`}
        onClick={(e) => openChange(p.f, p.section, e.shiftKey)}
        onDblClick={() => openChange(p.f, p.section, true)}
      >
        <FileIcon name={nameOf(p.f.path)} class="wg-icon" />
        <span class="wg-name">{nameOf(p.f.path)}</span>
        <Show when={!p.tree}>
          <span class="wg-dir">{dirOf(p.f.path)}</span>
        </Show>
        <span class="wg-actions" onClick={(e) => e.stopPropagation()} onDblClick={(e) => e.stopPropagation()}>
          <Show when={letter() !== 'D'}>
            <button class="icon-btn wg-act" title="Open the file" onClick={() => openFile(fullPath(p.f.path))}>
              <Codicon name="openFile" size={15} />
            </button>
          </Show>
          <Show when={!isStaged}>
            <button class="icon-btn wg-act" title="Discard the changes" disabled={busy()} onClick={() => setDiscard([p.f])}>
              <Icon name="replay" size={15} />
            </button>
          </Show>
          <button class="icon-btn wg-act" title={isStaged ? 'Unstage' : 'Stage'} disabled={busy()} onClick={() => run(isStaged ? 'gitUnstage' : 'gitStage', [p.f])}>
            <Show when={isStaged} fallback={<Icon name="add" size={16} />}>
              <Minus />
            </Show>
          </button>
        </span>
        <Show when={working().has(p.f.path)} fallback={<span class="wg-status">{letter()}</span>}>
          <span class="wg-spin" />
        </Show>
      </div>
    );
  };

  /** Files as a folder tree; a folder with one folder in it and no files shows as "a/b" (as VS Code). */
  const Tree = (p: { files: GitFile[]; section: Section }) => {
    interface Node {
      name: string;
      path: string;
      dirs: Map<string, Node>;
      files: GitFile[];
    }
    const tree = createMemo(() => {
      const top: Node = { name: '', path: '', dirs: new Map(), files: [] };
      for (const f of p.files) {
        const parts = f.path.split('/');
        let n = top;
        for (let i = 0; i < parts.length - 1; i++) {
          const path = parts.slice(0, i + 1).join('/');
          let c = n.dirs.get(parts[i]);
          if (!c) n.dirs.set(parts[i], (c = { name: parts[i], path, dirs: new Map(), files: [] }));
          n = c;
        }
        n.files.push(f);
      }
      const compact = (n: Node): Node => {
        for (const [k, c] of n.dirs) n.dirs.set(k, compact(c));
        if (n.path && n.dirs.size === 1 && !n.files.length) {
          const only = [...n.dirs.values()][0];
          return { ...only, name: `${n.name}/${only.name}` };
        }
        return n;
      };
      return compact(top);
    });
    const [shut, setShut] = createSignal<ReadonlySet<string>>(new Set());
    const Level = (q: { n: Node; depth: number }): JSX.Element => (
      <>
        <For each={[...q.n.dirs.values()].sort((a, b) => a.name.localeCompare(b.name))}>
          {(d) => (
            <>
              <div
                class="wg-row wg-folder"
                style={{ 'padding-left': `${8 + q.depth * 12}px` }}
                title={d.path}
                onClick={() =>
                  setShut((s) => {
                    const x = new Set(s);
                    if (x.has(d.path)) x.delete(d.path);
                    else x.add(d.path);
                    return x;
                  })
                }
              >
                <span class="wg-chev" classList={{ open: !shut().has(d.path) }}>
                  <Icon name="chevron_right" size={14} />
                </span>
                <FileIcon name={d.name.split('/').pop()!} dir open={!shut().has(d.path)} class="wg-icon" />
                <span class="wg-name">{d.name}</span>
              </div>
              <Show when={!shut().has(d.path)}>
                <Level n={d} depth={q.depth + 1} />
              </Show>
            </>
          )}
        </For>
        <For each={q.n.files}>{(f) => <Row f={f} section={p.section} depth={q.depth + 1} tree />}</For>
      </>
    );
    return <Level n={tree()} depth={0} />;
  };

  const SectionView = (p: { title: string; files: GitFile[]; section: Section }) => {
    const [limit, setLimit] = createSignal(500);
    const isClosed = () => closed().includes(p.section);
    const toggle = () => setClosed((c) => (c.includes(p.section) ? c.filter((x) => x !== p.section) : [...c, p.section]));
    return (
      <Show when={p.files.length}>
        <div class="wg-section" onClick={toggle} role="button" aria-expanded={!isClosed()}>
          <span class="wg-chev" classList={{ open: !isClosed() }}>
            <Icon name="chevron_right" size={16} />
          </span>
          <span class="wg-section-title">{p.title}</span>
          <span class="wg-actions" onClick={(e) => e.stopPropagation()}>
            <Show when={p.section !== 'staged'}>
              <button class="icon-btn wg-act" title="Discard all changes" disabled={busy()} onClick={() => setDiscard(p.files)}>
                <Icon name="replay" size={15} />
              </button>
            </Show>
            <button class="icon-btn wg-act" title={p.section === 'staged' ? 'Unstage all' : 'Stage all'} disabled={busy()} onClick={() => run(p.section === 'staged' ? 'gitUnstage' : 'gitStage', p.files)}>
              <Show when={p.section === 'staged'} fallback={<Icon name="add" size={16} />}>
                <Minus />
              </Show>
            </button>
          </span>
          <span class="wg-badge">{p.files.length}</span>
        </div>
        <Show when={!isClosed()}>
          {/* thousands of changes (a folder that should be ignored): a few hundred at a time */}
          <Show when={treeView()} fallback={<For each={p.files.slice(0, limit())}>{(f) => <Row f={f} section={p.section} />}</For>}>
            <Tree files={p.files.slice(0, limit())} section={p.section} />
          </Show>
          <Show when={p.files.length > limit()}>
            <button class="wg-row wg-more" style={{ 'padding-left': '18px' }} onClick={() => setLimit((n) => n + 2000)}>
              Show more ({p.files.length - limit()} not shown)
            </button>
          </Show>
        </Show>
      </Show>
    );
  };

  const commitLabel = () => {
    if (doing() && /ommit/.test(doing())) return doing();
    return staged().length || !changes().length ? 'Commit' : 'Commit all';
  };

  return (
    <div class="wg">
      <div class="wg-main">
      <div class="wg-progress" classList={{ on: busy() || props.loading }} />
      <Show when={props.error}>
        <div class="wf-note error">{props.error}</div>
      </Show>
      <Show when={!props.status && props.loading && !props.error}>
        <div class="wf-note">Loading…</div>
      </Show>
      <Show when={props.status && !props.status.isGitRepo}>
        <div class="wg-empty">
          <p>This folder is not a git repository.</p>
          <button class="filled-btn wg-commit-btn" disabled={busy()} onClick={() => void job('Initializing…', () => ide({ op: 'gitInit', project: props.root }))}>
            Initialize a repository
          </button>
        </div>
      </Show>
      <Show when={props.status?.isGitRepo && props.status} keyed>
        {(s) => (
          <>
            <div class="wg-bar">
              <button class="wg-branch" ref={branchBtn} title="Switch or create a branch" disabled={busy()} onClick={openBranches}>
                <Codicon name="branch" size={15} />
                <span class="wg-branch-name">{s.branch || 'HEAD'}</span>
                <Icon name="arrow_drop_down" size={16} />
              </button>
              <span class="wp-spacer" />
              {/* pull / push, with how many commits wait each way (no upstream: the bridge counts every commit as
                  "ahead"; Push then publishes the branch) */}
              <button class="wg-remote" title={s.tracking ? `Pull${s.behind ? `: ${s.behind} commit${s.behind === 1 ? '' : 's'} to get` : ''} (from ${s.tracking})` : 'Pull'} disabled={busy()} onClick={() => void remote('gitPull')}>
                <Codicon name="pull" size={15} />
                <Show when={s.tracking && s.behind > 0}>
                  <span>{s.behind}</span>
                </Show>
              </button>
              <button
                class="wg-remote"
                classList={{ due: !!s.tracking && s.ahead > 0 }}
                title={s.tracking ? `Push${s.ahead ? `: ${s.ahead} commit${s.ahead === 1 ? '' : 's'} to send` : ''} (to ${s.tracking})` : 'Push (publishes this branch)'}
                disabled={busy()}
                onClick={() => void remote('gitPush')}
              >
                <Codicon name="push" size={15} />
                <Show when={s.tracking && s.ahead > 0}>
                  <span>{s.ahead}</span>
                </Show>
              </button>
              <button class="icon-btn wg-act" title={treeView() ? 'Show the files as a plain list' : 'Show the files in their folders (tree)'} onClick={() => setTreeView((t) => !t)}>
                <Codicon name={treeView() ? 'listFlat' : 'listTree'} size={15} />
              </button>
              <button class="icon-btn wg-act" ref={moreBtn} title="More git actions" onClick={() => setMoreOpen((o) => !o)}>
                <Icon name="more_vert" size={16} />
              </button>
              <DropdownMenu anchor={() => branchBtn} open={branchOpen()} onClose={() => setBranchOpen(false)} minWidth={240} items={branchItems()} />
              <DropdownMenu anchor={() => moreBtn} open={moreOpen()} onClose={() => setMoreOpen(false)} align="end" minWidth={230} items={moreItems()} />
            </div>
            <div class="wg-commit">
              <div class="wg-message-box" classList={{ gen: genOn() }}>
                <textarea
                  class="wg-message"
                  rows={2}
                  placeholder={generating() ? 'Writing a message…' : `Message (${/Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+'}Enter to commit on “${s.branch || 'HEAD'}”)`}
                  value={text()}
                  disabled={generating()}
                  onInput={(e) => setText(e.currentTarget.value)}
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
              <button
                class="filled-btn wg-commit-btn"
                classList={{ working: /ommit/.test(doing()) }}
                disabled={busy() || !text().trim() || total() === 0}
                title={!text().trim() ? 'Type a commit message first' : staged().length ? `Commit ${staged().length} staged file${staged().length === 1 ? '' : 's'}` : 'Stage every change and commit'}
                onClick={() => void commit()}
              >
                <Show when={/ommit/.test(doing())} fallback={<Icon name="check" size={16} />}>
                  <span class="wg-btn-spin" />
                </Show>
                {commitLabel()}
              </button>
            </div>
            <Show when={total() === 0 && !props.loading}>
              <div class="wf-note">No changes{s.tracking && s.ahead ? ` · ${s.ahead} commit${s.ahead === 1 ? '' : 's'} to push` : ''}</div>
            </Show>
            <SectionView title="Staged Changes" files={staged()} section="staged" />
            <SectionView title="Changes" files={changes()} section="changes" />
          </>
        )}
      </Show>
      </div>
      <Show when={props.status?.isGitRepo}>
        <CommitsPane root={props.root} branch={props.status!.branch || 'HEAD'} tracking={props.status!.tracking} changed={props.status} />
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
                run('gitDiscard', files);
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
      <Dialog
        open={stageAll()}
        onClose={() => setStageAll(false)}
        title="Nothing is staged"
        actions={
          <>
            <button class="text-btn" onClick={() => setStageAll(false)}>
              Cancel
            </button>
            <button
              class="text-btn strong"
              onClick={() => {
                setStageAll(false);
                void commit(true);
              }}
            >
              Stage all and commit
            </button>
          </>
        }
      >
        <p class="wd-text">Stage all {changes().length} changed files and commit them?</p>
      </Dialog>
      <Dialog
        open={newBranch() !== null}
        onClose={() => setNewBranch(null)}
        title="Create a branch"
        actions={
          <>
            <button class="text-btn" onClick={() => setNewBranch(null)}>
              Cancel
            </button>
            <button
              class="text-btn strong"
              disabled={!newBranch()?.trim()}
              onClick={() => {
                const b = newBranch()?.trim();
                setNewBranch(null);
                if (b) checkout(b, true);
              }}
            >
              Create and switch
            </button>
          </>
        }
      >
        <input
          class="wd-input"
          placeholder="Branch name"
          value={newBranch() ?? ''}
          ref={(el) => queueMicrotask(() => el.focus())}
          onInput={(e) => setNewBranch(e.currentTarget.value.replace(/\s+/g, '-'))}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && newBranch()?.trim()) {
              const b = newBranch()!.trim();
              setNewBranch(null);
              checkout(b, true);
            }
          }}
        />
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
