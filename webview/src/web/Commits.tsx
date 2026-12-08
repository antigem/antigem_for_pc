// The branch's commits under Changes (browser version only), like VS Code's Source Control Graph / the AntiGem app's
// commit list: folded by default; open, it is a small pane whose top edge drags it taller. Commits come a page at a
// time (more as the list scrolls to its end). A commit opens to its files; a file shows that commit's change in a
// diff tab (its parent ↔ it), the icon beside it opens the file itself.
import { batch, createEffect, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { Icon } from '../ui/primitives';
import { showToast } from '../state/store';
import { ide } from './state';
import { openDiff, openFile } from './editor/store';
import { FileIcon } from './icons/fileIcons';
import { Codicon } from './codicons';
import { copyText } from './util';
import type { GitCommit, GitCommitDetails, GitLog } from '@shared/web';

const PAGE = 30;
const PREFS = 'antigem-web-commits';
const saved: { open?: boolean; height?: number } = (() => {
  try {
    return JSON.parse(localStorage.getItem(PREFS) ?? '{}');
  } catch {
    return {};
  }
})();
const [open, setOpen] = createSignal(!!saved.open);
const [height, setHeight] = createSignal(typeof saved.height === 'number' ? saved.height : 220);
createEffect(() => {
  try {
    localStorage.setItem(PREFS, JSON.stringify({ open: open(), height: height() }));
  } catch {
    /* private mode */
  }
});

const nameOf = (p: string) => p.split('/').pop() ?? p;
/** git's "3 minutes ago" as "3 min" (the list is narrow; the full date is in the row's tooltip and its details). */
const shortDate = (d: string) => {
  const m = /^(\d+) (second|minute|hour|day|week|month|year)s?/.exec(d);
  if (!m) return d.replace(/ ago$/, '');
  const unit: Record<string, string> = { second: 's', minute: 'min', hour: 'h', day: 'd', week: 'wk', month: 'mo', year: 'yr' };
  return m[2] === 'second' ? 'now' : `${m[1]} ${unit[m[2]]}`;
};
const dirOf = (p: string) => (p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '');
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

type Details = GitCommitDetails | 'loading' | { error: string };

/**
 * [changed]: something to read again after (a commit, pull, push, a branch switch). [tracking]: the remote branch
 * ("origin/main"), labelled on the newest commit it has.
 */
export function CommitsPane(props: { root: string; branch: string; tracking?: string; changed: unknown }) {
  const [commits, setCommits] = createSignal<GitCommit[]>([]);
  const [top, setTop] = createSignal('');
  const [loading, setLoading] = createSignal(false);
  const [done, setDone] = createSignal(false);
  const [error, setError] = createSignal('');
  const [expanded, setExpanded] = createSignal<ReadonlySet<string>>(new Set());
  const [details, setDetails] = createSignal<Record<string, Details>>({});
  let pane!: HTMLDivElement;
  let list!: HTMLDivElement;
  let seq = 0;

  const load = async (more: boolean) => {
    if (!props.root || (more && (loading() || done()))) return;
    const n = ++seq;
    setLoading(true);
    try {
      const skip = more ? commits().length : 0;
      const r = await ide<GitLog>({ op: 'gitLog', project: props.root, skip, limit: PAGE });
      if (n !== seq) return;
      batch(() => {
        setTop(r.top);
        setCommits(more ? [...commits(), ...r.commits] : r.commits);
        setDone(r.commits.length < PAGE);
        setError('');
      });
    } catch (e) {
      if (n === seq) setError(message(e));
    } finally {
      if (n === seq) setLoading(false);
    }
  };

  // read when opened, and again after git changed (only while open: a folded pane costs nothing)
  createEffect(
    on([open, () => props.root, () => props.branch, () => props.changed], ([isOpen, root], prev) => {
      if (prev && prev[1] !== root) {
        batch(() => {
          setCommits([]);
          setExpanded(new Set<string>());
          setDetails({});
          setDone(false);
        });
      }
      if (isOpen) void load(false);
    }),
  );

  // the end of the list in view: the next page
  const onScroll = () => {
    if (list.scrollTop + list.clientHeight >= list.scrollHeight - 60) void load(true);
  };

  const toggle = (c: GitCommit) => {
    const next = new Set(expanded());
    if (next.has(c.hash)) next.delete(c.hash);
    else {
      next.add(c.hash);
      if (!details()[c.hash] || 'error' in (details()[c.hash] as object)) {
        setDetails((d) => ({ ...d, [c.hash]: 'loading' }));
        ide<GitCommitDetails>({ op: 'gitCommitDetails', project: props.root, hash: c.hash }).then(
          (r) => setDetails((d) => ({ ...d, [c.hash]: r })),
          (e) => setDetails((d) => ({ ...d, [c.hash]: { error: message(e) } })),
        );
      }
    }
    setExpanded(next);
  };

  // the pane's top edge: drag it up for more room (VS Code's sash)
  const startResize = (e: PointerEvent) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const y0 = e.clientY;
    const h0 = height();
    const max = Math.max(120, (pane.parentElement?.clientHeight ?? 600) - 140);
    document.body.classList.add('web-resizing', 'web-resizing-row');
    const move = (ev: PointerEvent) => {
      // the button is up (its release went elsewhere): the drag is over
      if (ev.buttons === 0) return up();
      setHeight(Math.round(Math.max(90, Math.min(max, h0 - (ev.clientY - y0)))));
    };
    const up = () => {
      document.body.classList.remove('web-resizing', 'web-resizing-row');
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  };
  onCleanup(() => document.body.classList.remove('web-resizing', 'web-resizing-row'));

  const abs = (rel: string) => `${top().replace(/[\\/]+$/, '')}/${rel}`;

  return (
    <div class="wc" ref={pane} classList={{ open: open() }}>
      <Show when={open()}>
        <div class="wc-sash" title="Drag to resize" onPointerDown={startResize} onDblClick={() => setHeight(220)} />
      </Show>
      <div class="wc-head" role="button" aria-expanded={open()} onClick={() => setOpen((o) => !o)}>
        <span class="wg-chev" classList={{ open: open() }}>
          <Icon name="chevron_right" size={16} />
        </span>
        <span class="wg-section-title">Commits</span>
        <Show when={open()}>
          <span class="wc-branch" title={`The commits of ${props.branch}`}>
            <Codicon name="branch" size={13} />
            {props.branch}
          </span>
          <button
            class="icon-btn wg-act"
            title="Read the commits again"
            onClick={(e) => {
              e.stopPropagation();
              void load(false);
            }}
          >
            <Icon name="refresh" size={15} />
          </button>
        </Show>
      </div>
      <Show when={open()}>
        <div class="wc-list" ref={list} style={{ height: `${height()}px` }} onScroll={onScroll}>
          <Show when={error()}>
            <div class="wf-note error">{error()}</div>
          </Show>
          <Show when={!commits().length && !loading() && !error()}>
            <div class="wf-note">No commits yet</div>
          </Show>
          {/* a small graph: one line through the commits, a dot for each (filled: not pushed yet; ringed: the newest) */}
          <For each={commits()}>
            {(c, i) => {
              const isOpen = () => expanded().has(c.hash);
              const d = () => details()[c.hash];
              const last = () => done() && i() === commits().length - 1;
              /** The newest commit the remote has (it carries the remote's label). */
              const remoteHere = () => !!props.tracking && !c.isUnpushed && (i() === 0 || commits()[i() - 1].isUnpushed);
              return (
                <>
                  <div
                    class="wc-row"
                    classList={{ open: isOpen(), head: i() === 0, first: i() === 0, last: last(), unpushed: c.isUnpushed }}
                    title={`${c.message}\n${c.shortHash} · ${c.author} · ${c.date}${c.isUnpushed ? ' · not pushed' : ''}`}
                    onClick={() => toggle(c)}
                  >
                    <span class="wc-rail">
                      <span class="wc-node" classList={{ unpushed: c.isUnpushed }} />
                    </span>
                    <span class="wc-msg">{c.message}</span>
                    <Show when={i() === 0}>
                      <span class="wc-ref" title={`The branch ${props.branch} is here`}>
                        {props.branch}
                      </span>
                    </Show>
                    <Show when={remoteHere()}>
                      <span class="wc-ref remote" title={`${props.tracking} (the remote) is here`}>
                        <Icon name="cloud" size={11} />
                        {props.tracking!.split('/')[0]}
                      </span>
                    </Show>
                    <span class="wc-meta">{shortDate(c.date)}</span>
                  </div>
                  <Show when={isOpen()}>
                    <div class="wc-detail" classList={{ last: last(), unpushed: c.isUnpushed }}>
                      <div class="wc-info">
                        <span>{c.author}</span>
                        <button
                          class="wc-hash"
                          title="Copy the commit's hash"
                          onClick={() => {
                            copyText(c.hash);
                            showToast('Hash copied', 'success');
                          }}
                        >
                          {c.shortHash}
                        </button>
                        <span>{c.date}</span>
                        <Show when={c.isUnpushed}>
                          <span class="wc-tag">not pushed</span>
                        </Show>
                      </div>
                      <Show when={d() && typeof d() === 'object' && 'body' in (d() as object) && (d() as GitCommitDetails).body}>
                        <div class="wc-body">{(d() as GitCommitDetails).body}</div>
                      </Show>
                      <Show when={d() === 'loading'}>
                        <div class="wf-note">Loading…</div>
                      </Show>
                      <Show when={d() && typeof d() === 'object' && 'error' in (d() as object)}>
                        <div class="wf-note error">{(d() as { error: string }).error}</div>
                      </Show>
                      <Show when={d() && typeof d() === 'object' && 'changedFiles' in (d() as object)}>
                        <For each={(d() as GitCommitDetails).changedFiles}>
                          {(f) => {
                            const letter = (f.status || 'M').charAt(0);
                            return (
                              <div
                                class={`wg-row wc-file s-${letter}`}
                                title={`${f.path} • ${letter}`}
                                onClick={(e) => openDiff({ project: top(), file: f.path, staged: false, commit: c.hash }, { preview: !e.shiftKey })}
                                onDblClick={() => openDiff({ project: top(), file: f.path, staged: false, commit: c.hash })}
                              >
                                <FileIcon name={nameOf(f.path)} class="wg-icon" />
                                <span class="wg-name">{nameOf(f.path)}</span>
                                <span class="wg-dir">{dirOf(f.path)}</span>
                                <span class="wg-actions" onClick={(e) => e.stopPropagation()}>
                                  <Show when={letter !== 'D'}>
                                    <button class="icon-btn wg-act" title="Open the file (as it is now)" onClick={() => openFile(abs(f.path))}>
                                      <Codicon name="openFile" size={15} />
                                    </button>
                                  </Show>
                                </span>
                                <span class="wg-status">{letter}</span>
                              </div>
                            );
                          }}
                        </For>
                      </Show>
                    </div>
                  </Show>
                </>
              );
            }}
          </For>
          <Show when={loading()}>
            <div class="wf-note">Loading…</div>
          </Show>
          <Show when={!loading() && !done() && commits().length > 0}>
            <button class="wg-row wg-more" style={{ 'padding-left': '18px' }} onClick={() => void load(true)}>
              Load more
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}
