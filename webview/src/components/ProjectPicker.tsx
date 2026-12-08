// ui/components/ProjectPickerBottomSheet.kt (ProjectPickerDialog): "Select Workspace" — General (no folder), every
// known folder (open in VS Code, saved, used by chats), and "Browse or Open Other Folder…". Compact one-line rows
// (name, path, how many chats), a filter box and the arrow keys, as VS Code's quick pick.
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import type { ProjectView } from '@shared/protocol';
import { chooseProject, newChatProjectUri, pickFolder, requestProjects, send, showToast } from '../state/store';
import { Icon, IconButton, nextFrame } from '../ui/primitives';
import { alpha, relativeTime } from '../util/format';
import { pathBaseName, samePath } from '../util/paths';

export const [projectPickerOpen, setProjectPickerOpen] = createSignal(false);

export function ProjectPicker() {
  const [mounted, setMounted] = createSignal(false);
  const [shown, setShown] = createSignal(false);
  const [projects, setProjects] = createSignal<ProjectView[] | null>(null);
  const [query, setQuery] = createSignal('');
  /** The row the arrow keys are on (Enter picks it). */
  const [cursor, setCursor] = createSignal(0);
  let timer: number | undefined;
  let list: HTMLDivElement | undefined;
  let input: HTMLInputElement | undefined;

  const load = () => {
    setProjects(null);
    requestProjects((p) => setProjects(p));
  };
  createEffect(
    on(projectPickerOpen, (o) => {
      clearTimeout(timer);
      if (o) {
        setQuery('');
        load();
        setMounted(true);
        nextFrame(() => {
          setShown(true);
          input?.focus({ preventScroll: true });
        });
      } else {
        setShown(false);
        timer = window.setTimeout(() => setMounted(false), 160);
      }
    }),
  );
  const close = () => setProjectPickerOpen(false);
  onCleanup(() => clearTimeout(timer));

  const active = () => newChatProjectUri();
  const pick = (uri: string | null) => {
    chooseProject(uri);
    close();
  };
  const browse = () => {
    close();
    pickFolder((p) => {
      if (p) chooseProject(p.uri);
    });
  };
  const forget = (p: ProjectView) => {
    send({ type: 'forgetProject', path: p.path });
    setProjects((list) => list?.filter((x) => x.path !== p.path) ?? null);
    if (samePath(active(), p.uri)) chooseProject(null);
    showToast(`Removed ${p.name} from the list`);
  };

  /** Every row in order: the editor's own folder(s), General, the rest; the filter keeps the ones whose name or path has it. */
  type Row = { kind: 'general' } | { kind: 'project'; p: ProjectView; current: boolean };
  const rows = createMemo<Row[]>(() => {
    const all = projects() ?? [];
    const q = query().trim().toLowerCase();
    const has = (p: ProjectView) => !q || (p.name || '').toLowerCase().includes(q) || p.path.toLowerCase().includes(q);
    const out: Row[] = all.filter((p) => p.source === 'workspace' && has(p)).map((p) => ({ kind: 'project' as const, p, current: true }));
    if (!q || 'general no workspace'.includes(q)) out.push({ kind: 'general' });
    for (const p of all) if (p.source !== 'workspace' && has(p)) out.push({ kind: 'project', p, current: false });
    return out;
  });
  // the active folder under the cursor when the list arrives; the first match while filtering
  createEffect(
    on([projects, query], ([p, q]) => {
      if (!p) return;
      const i = q.trim() ? 0 : rows().findIndex((r) => (r.kind === 'general' ? !active() : samePath(active(), r.p.uri)));
      setCursor(Math.max(0, i));
      queueMicrotask(() => list?.querySelector('.proj-row.cursor')?.scrollIntoView({ block: 'nearest' }));
    }),
  );
  const choose = (r: Row | undefined) => r && pick(r.kind === 'general' ? null : r.p.uri);
  const onKey = (e: KeyboardEvent) => {
    if (!projectPickerOpen()) return;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const n = rows().length;
      if (!n) return;
      setCursor((c) => (c + (e.key === 'ArrowDown' ? 1 : n - 1)) % n);
      queueMicrotask(() => list?.querySelector('.proj-row.cursor')?.scrollIntoView({ block: 'nearest' }));
    } else if (e.key === 'Enter' && document.activeElement === input) {
      e.preventDefault();
      choose(rows()[cursor()]);
    }
  };
  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => document.removeEventListener('keydown', onKey));

  const count = () => (projects() ?? []).length;

  return (
    <Show when={mounted()}>
      <Portal>
        <div class="dialog-scrim proj-scrim" classList={{ shown: shown() }} onClick={(e) => (e.stopPropagation(), close())}>
          <div class="proj-dialog dialog" onClick={(e) => e.stopPropagation()}>
            <div class="proj-head">
              <div class="proj-titles">
                <div class="proj-title">Select Workspace</div>
                <div class="proj-sub">{projects() ? `${count()} folder${count() === 1 ? '' : 's'}` : 'Loading…'}</div>
              </div>
              <IconButton icon="refresh_f" size={30} iconSize={17} color={alpha('var(--on-surface-variant)', 0.8)} title="Refresh" onClick={load} />
              <IconButton icon="close_o" size={30} iconSize={17} color={alpha('var(--on-surface-variant)', 0.8)} title="Close" onClick={close} />
            </div>
            <label class="proj-search">
              <Icon name="search" size={16} />
              <input ref={input} placeholder="Filter folders" value={query()} onInput={(e) => setQuery(e.currentTarget.value)} spellcheck={false} />
            </label>
            <div class="proj-list" ref={list}>
              <For each={rows()}>
                {(r, i) =>
                  r.kind === 'general' ? (
                    <ProjectRow
                      selected={!active()}
                      cursor={cursor() === i()}
                      general
                      name="General"
                      detail="no folder"
                      onHover={() => setCursor(i())}
                      onClick={() => pick(null)}
                    />
                  ) : (
                    <ProjectRow
                      selected={samePath(active(), r.p.uri)}
                      cursor={cursor() === i()}
                      current={r.current}
                      name={r.p.name || pathBaseName(r.p.path) || 'Workspace'}
                      detail={r.p.path}
                      chats={r.p.chats ?? undefined}
                      used={r.p.lastUsed ? relativeTime(r.p.lastUsed) : undefined}
                      onHover={() => setCursor(i())}
                      onClick={() => pick(r.p.uri)}
                      onForget={r.p.source === 'saved' ? () => forget(r.p) : undefined}
                    />
                  )
                }
              </For>
              <Show when={!projects()}>
                <div class="proj-loading">
                  <span class="head-spinner" />
                </div>
              </Show>
              <Show when={projects() && !rows().length}>
                <div class="proj-empty">No folder matches “{query()}”</div>
              </Show>
            </div>
            <button class="proj-browse" onClick={browse}>
              <Icon name="folder_open" size={17} />
              Browse or open another folder…
            </button>
          </div>
        </div>
      </Portal>
    </Show>
  );
}

function ProjectRow(props: {
  selected: boolean;
  cursor: boolean;
  general?: boolean;
  current?: boolean;
  name: string;
  detail: string;
  /** Chats in this folder. */
  chats?: number;
  used?: string;
  onHover: () => void;
  onClick: () => void;
  onForget?: () => void;
}) {
  return (
    <div
      class="proj-row"
      classList={{ on: props.selected, cursor: props.cursor }}
      role="button"
      tabIndex={-1}
      title={`${props.detail}${props.used ? `\nLast used ${props.used}` : ''}`}
      onMouseMove={props.onHover}
      onClick={props.onClick}
    >
      <span class="proj-icon" classList={{ current: !!props.current }}>
        <Icon name={props.general ? 'public' : props.current ? 'folder_special' : 'folder'} size={17} />
      </span>
      <span class="proj-name">{props.name}</span>
      <Show when={props.current}>
        <span class="proj-tag">current</span>
      </Show>
      <span class="proj-detail" classList={{ path: !props.general }}>
        <bdi dir="ltr">{props.detail}</bdi>
      </span>
      <Show when={props.chats}>
        <span class="proj-chats" title={`${props.chats} chat${props.chats === 1 ? '' : 's'} in this folder`}>
          <Icon name="chat_bubble" size={11} />
          {props.chats}
        </span>
      </Show>
      <Show when={props.onForget && !props.selected}>
        <IconButton
          class="proj-forget"
          icon="close_o"
          size={24}
          iconSize={14}
          title="Remove from the list"
          onClick={(e) => {
            e.stopPropagation();
            props.onForget!();
          }}
        />
      </Show>
      <span class="proj-check" classList={{ shown: props.selected }}>
        <Show when={props.selected}>
          <Icon name="check" size={15} />
        </Show>
      </span>
    </div>
  );
}
