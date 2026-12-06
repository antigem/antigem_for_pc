// A member's page: port of the app's ui/teams/MemberPage.kt. Face and state, Message (a new DM topic), ⋮ Edit / Praise /
// Reset growth / Pause / Delete, and the tabs Chats (its DM topics: a click opens one) · Activity · Growth (learning
// switches, feedback waiting, lessons waiting for the user, Lessons / About people / Memory editable, History with Undo).
import { createEffect, createSignal, For, Match, on, onMount, Show, Switch } from 'solid-js';
import { openConversation, showToast } from '../state/store';
import { MSwitch } from '../components/Settings';
import { NeedRowView, openNeeds } from './Needs';
import { Dialog, DropdownMenu, Icon, IconButton } from '../ui/primitives';
import { faceStateOf, MemberFace } from './MemberFace';
import { chatWith } from './MemberStrip';
import { closeTeams, closeWhenGone, memberDetail, memberView, requestMember, teams, teamsAct } from './state';
import { fmt, plural, T } from './texts';
import { agentName, dayTime, relativeTime, swipeTabs, TeamsTabs, TeamsTopBar, topicTitle } from './TeamsScreen';

const [pageTab, setPageTab] = createSignal(0);

export function MemberPage(props: { memberId: string; onBack: () => void; onEdit: (id: string) => void }) {
  const v = () => memberView(props.memberId);
  // the member is gone (deleted here or in another window): back to the list
  closeWhenGone(() => !!v(), props.onBack);
  // its files, topics and life log: again after each change
  createEffect(on(() => [props.memberId, teams.version] as const, ([id]) => requestMember(id)));
  let more: HTMLButtonElement | undefined;
  let body: HTMLDivElement | undefined;
  const [menu, setMenu] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const [confirmReset, setConfirmReset] = createSignal(false);
  const labels = [T.member.chats, T.member.activity, T.member.growth];
  // opening the Growth tab clears the "new lesson" mark on the Teams page
  createEffect(() => {
    if (pageTab() === 2 && memberView(props.memberId)?.grew) void teamsAct({ kind: 'growthSeen', memberId: props.memberId });
  });
  onMount(() => body && swipeTabs(body, () => labels.length, pageTab, setPageTab));
  return (
    <Show when={v()}>
      {(mv) => {
        const m = () => mv().member;
        const h = () => mv().health;
        const model = () => [h().model.trim() || T.member.defaultModel, h().effort].filter((x) => x.trim()).join(' · ') + (h().onBackup ? T.member.backupModel : '');
        const state = () => (mv().paused ? T.common.paused : mv().working ? mv().working!.charAt(0).toUpperCase() + mv().working!.slice(1) : !h().ok ? fmt(T.member.cantWorkReason, { reason: h().reason }) : T.member.ready);
        return (
          <div class="tm-home">
            <TeamsTopBar
              title={m().name}
              onBack={props.onBack}
              actions={
                <>
                  <IconButton icon="more_vert" title={T.member.more} ref={(el) => (more = el)} onClick={() => setMenu(true)} />
                  <DropdownMenu
                    anchor={() => more}
                    open={menu()}
                    onClose={() => setMenu(false)}
                    align="end"
                    items={[
                      { label: T.member.edit, icon: 'edit', onClick: () => (setMenu(false), props.onEdit(m().id)) },
                      {
                        label: T.member.praise,
                        icon: 'star',
                        onClick: () => {
                          setMenu(false);
                          void teamsAct({ kind: 'praise', memberId: m().id }).then((r) => r.ok && showToast(fmt(T.member.nameGetsYourPraiseInThe, { name: m().name }), 'success'));
                        },
                      },
                      { label: T.member.resetGrowth, icon: 'history', onClick: () => (setMenu(false), setConfirmReset(true)) },
                      {
                        label: m().paused ? T.member.resume : T.member.pause,
                        icon: m().paused ? 'play_arrow' : 'pause',
                        onClick: () => {
                          setMenu(false);
                          void teamsAct({ kind: 'pauseMember', id: m().id, paused: !m().paused });
                        },
                      },
                      { label: T.member.delete, icon: 'delete', color: 'var(--danger)', iconColor: 'var(--danger)', onClick: () => (setMenu(false), setConfirmDelete(true)) },
                    ]}
                  />
                </>
              }
            />
            <div class="tm-member-head">
              <MemberFace look={m().look} name={m().name} size={64} state={faceStateOf(mv().paused, !!mv().working, h().ok)} />
              <div class="tm-member-lines">
                <div class="tm-member-role">{[m().role, agentName(m().agent)].filter((x) => x.trim()).join(' · ')}</div>
                <div class="tm-member-sub">{model()}</div>
                <div class="tm-member-sub" classList={{ bad: !h().ok && !mv().paused }}>
                  {state()}
                </div>
              </div>
            </div>
            <Show when={!h().ok && !mv().paused && h().fix === 'PICK_MODEL'}>
              <button class="tm-outline-btn" onClick={() => props.onEdit(m().id)}>
                {T.member.pickAnotherModel}
              </button>
            </Show>
            <Show when={m().about.trim()}>
              <div class="tm-member-about">{m().about}</div>
            </Show>
            <TeamsTabs labels={labels} tab={pageTab()} onTab={setPageTab} />
            <div class="tm-body" ref={body}>
              <Switch>
                <Match when={pageTab() === 0}>
                  <MemberChats id={m().id} name={m().name} />
                </Match>
                <Match when={pageTab() === 1}>
                  <MemberActivity id={m().id} name={m().name} />
                </Match>
                <Match when={pageTab() === 2}>
                  <MemberGrowth id={m().id} />
                </Match>
              </Switch>
            </div>
            {/* the main action, fixed at the bottom (the app's FAB): a new DM topic */}
            <button class="tm-fab" onClick={() => (closeTeams(), chatWith(m().id))}>
              <Icon name="chat_bubble" size={20} />
              <span>{T.member.message}</span>
            </button>
            <Dialog
              open={confirmReset()}
              onClose={() => setConfirmReset(false)}
              title={fmt(T.member.resetNameSGrowth, { name: m().name })}
              actions={
                <>
                  <button class="text-btn" onClick={() => setConfirmReset(false)}>
                    {T.member.cancel}
                  </button>
                  <button class="filled-btn" onClick={() => (setConfirmReset(false), void teamsAct({ kind: 'resetGrowth', memberId: m().id }))}>
                    {T.member.reset}
                  </button>
                </>
              }
            >
              {T.member.lessonsAndNotesAboutPeopleAre}
            </Dialog>
            <Dialog
              open={confirmDelete()}
              onClose={() => setConfirmDelete(false)}
              title={fmt(T.member.deleteName, { name: m().name })}
              actions={
                <>
                  <button class="text-btn" onClick={() => setConfirmDelete(false)}>
                    {T.member.cancel}
                  </button>
                  <button
                    class="filled-btn"
                    onClick={() => {
                      setConfirmDelete(false);
                      void teamsAct({ kind: 'deleteMember', id: m().id });
                    }}
                  >
                    {T.member.delete}
                  </button>
                </>
              }
            >
              {fmt(T.member.itsPersonalityMemoryAndNotesAre, { agentName: agentName(m().agent) })}
            </Dialog>
          </div>
        );
      }}
    </Show>
  );
}

function MemberChats(props: { id: string; name: string }) {
  const topics = () => memberDetail(props.id)?.topics ?? [];
  return (
    <Show when={topics().length} fallback={<div class="tm-empty">{fmt(T.member.noChatsWithNameYetTap, { name: props.name })}</div>}>
      <div class="tm-list">
        <For each={topics()}>
          {(s) => (
            <button class="tm-row" onClick={() => (closeTeams(), openConversation(s.nativeChatId))}>
              <span class="tm-row-text">
                <span class="tm-row-title">{topicTitle(s.nativeChatId, s.createdAt)}</span>
                <span class="tm-row-sub">
                  {[relativeTime(Math.max(s.lastTurnAt, s.createdAt)), s.freshCount > 0 ? fmt(T.screen.startedFreshFreshcount, { freshCount: s.freshCount }) : null].filter(Boolean).join(' · ')}
                </span>
              </span>
            </button>
          )}
        </For>
      </div>
    </Show>
  );
}

function MemberActivity(props: { id: string; name: string }) {
  const life = () => memberDetail(props.id)?.life ?? [];
  return (
    <Show when={life().length} fallback={<div class="tm-empty">{fmt(T.member.nothingYetWhatNameDoesShows, { name: props.name })}</div>}>
      <div class="tm-feed">
        <For each={life()}>
          {(l) => (
            <div class="tm-feed-row">
              <div class="tm-feed-time">{`${dayTime(l.at)} · ${l.place}`}</div>
              <div class="tm-feed-text">{l.text}</div>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

/**
 * Growth (docs/teams/05-growth.md): learning switches, feedback waiting for the next turn, lessons waiting for the user,
 * the member's lessons, notes about people and memory (editable), and the history of every change with Undo.
 */
function MemberGrowth(props: { id: string }) {
  const v = () => memberView(props.id);
  const d = () => memberDetail(props.id);
  const files = () => d()?.files;
  const name = () => v()?.member.name ?? '';
  const write = (file: string, text: string) => void teamsAct({ kind: 'writeFile', id: props.id, name: file, text });
  const setFlag = (patch: { growth?: boolean; askBeforeSelf?: boolean }) => {
    const m = v()?.member;
    if (m) void teamsAct({ kind: 'updateMember', member: { ...m, ...patch } });
  };
  const lessons = () => openNeeds((i) => i.kind === 'lesson' && i.memberId === props.id);
  const opLabel = (op: string) => (op === 'add' ? T.member.added : op === 'forget' ? T.member.forgot : T.member.reset);
  const fileLabel = (file: string) =>
    file === 'SELF.md'
      ? 'lesson'
      : file === 'PEOPLE.md'
        ? 'notes about people'
        : file.startsWith('PEOPLE.md#')
          ? `note about ${file.slice(file.indexOf('#') + 1)}`
          : file === 'MEMORY.md'
            ? 'memory'
            : file === 'YOU.md'
              ? 'about you'
              : file.startsWith('TEAM.md#')
                ? `team rule (${teams.teams.find((t) => t.id === file.slice(file.indexOf('#') + 1))?.name ?? 'a team'})`
                : file.startsWith('notes/')
                  ? `topic ${file.slice(6).replace(/\.md$/, '')}`
                  : file;
  const when = (at: number) => {
    const t = new Date(at);
    return `${t.getDate()} ${t.toLocaleString(undefined, { month: 'short' })} ${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}`;
  };
  return (
    <div class="tm-notes">
      <div class="tm-set-row">
        <span class="tm-switch-text">
          <span class="tm-switch-title">{T.member.learnsFromFeedback}</span>
          <span class="tm-switch-sub">{fmt(T.member.yourCorrectionsAndReviewsReachName, { name: name() })}</span>
        </span>
        <MSwitch checked={v()?.member.growth ?? true} onChange={(on) => setFlag({ growth: on })} label={T.member.learnsFromFeedback} />
      </div>
      <div class="tm-set-row">
        <span class="tm-switch-text">
          <span class="tm-switch-title">{T.member.askMeBeforeKeepingALesson}</span>
          <span class="tm-switch-sub">{T.member.newLessonsWaitInNeedsYou}</span>
        </span>
        <MSwitch checked={v()?.member.askBeforeSelf ?? false} onChange={(on) => setFlag({ askBeforeSelf: on })} label={T.member.askMeBeforeKeepingALesson} />
      </div>
      <Show when={(d()?.feedbackWaiting ?? 0) > 0 && v()?.member.growth}>
        <div class="tm-small tm-primary">{plural(T.member.countFeedbackItemsWaitForThe, d()!.feedbackWaiting)}</div>
      </Show>
      <For each={lessons()}>{(i) => <NeedRowView item={i} />}</For>
      <EditableBlock title={T.member.lessons} sub={fmt(T.member.habitsAndLessonsNamePicksUp, { name: name() })} text={files()?.['SELF.md'] ?? ''} onSave={(t) => write('SELF.md', t)} />
      <EditableBlock title={T.member.aboutPeople} sub={fmt(T.member.whatNameNotedAboutColleaguesAnd, { name: name() })} text={files()?.['PEOPLE.md'] ?? ''} onSave={(t) => write('PEOPLE.md', t)} />
      <EditableBlock title={T.member.memory} sub={fmt(T.member.factsNameSavedForItself, { name: name() })} text={files()?.['MEMORY.md'] ?? ''} onSave={(t) => write('MEMORY.md', t)} />
      <div class="tm-set-sub">{T.member.history}</div>
      <Show when={d()?.history.length} fallback={<div class="tm-small muted">{T.member.noChangesYet}</div>}>
        <For each={d()!.history}>
          {(row) => (
            <div class="tm-history-row">
              <div class="tm-row-text">
                <span class="tm-feed-time">{`${when(row.at)} · ${opLabel(row.op)} · ${fileLabel(row.file)}`}</span>
                <Show when={row.op !== 'reset' && (row.after ?? row.before)}>
                  <span class="tm-feed-text">{(row.after ?? row.before ?? '').replace(/^- /, '')}</span>
                </Show>
                <Show when={row.because}>
                  <span class="tm-row-sub wrap">{row.because}</span>
                </Show>
              </div>
              <Show
                when={!row.undoneAt}
                fallback={<span class="tm-small muted">{T.member.undone}</span>}
              >
                <button
                  class="text-btn"
                  onClick={() => void teamsAct({ kind: 'undoGrowth', id: row.id }).then((r) => !r.ok && showToast(fmt(T.member.couldntUndoError, { error: r.error ?? '' }), 'error'))}
                >
                  {T.member.undo}
                </button>
              </Show>
            </div>
          )}
        </For>
      </Show>
    </div>
  );
}

/** A member file shown as text; Edit turns it into a box with Save (the app's EditableBlock). */
function EditableBlock(props: { title: string; sub: string; text: string; onSave: (text: string) => void }) {
  const [editing, setEditing] = createSignal(false);
  const [draft, setDraft] = createSignal('');
  return (
    <div class="tm-block">
      <div class="tm-block-head">
        <div>
          <div class="tm-block-title">{props.title}</div>
          <div class="tm-block-sub">{props.sub}</div>
        </div>
        <Show
          when={editing()}
          fallback={
            <button class="text-btn" onClick={() => (setDraft(props.text), setEditing(true))}>
              {T.member.edit}
            </button>
          }
        >
          <button
            class="text-btn"
            onClick={() => {
              props.onSave(draft().trim() ? `${draft().trim()}\n` : '');
              setEditing(false);
            }}
          >
            {T.member.save}
          </button>
        </Show>
      </div>
      <Show when={editing()} fallback={<pre class="tm-block-text" classList={{ empty: !props.text.trim() }}>{props.text.trim() || '—'}</pre>}>
        <textarea class="tm-input tm-area" rows={6} value={draft()} onInput={(e) => setDraft(e.currentTarget.value)} />
      </Show>
    </div>
  );
}
