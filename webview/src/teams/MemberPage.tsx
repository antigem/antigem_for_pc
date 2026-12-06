// A member's page: port of the app's ui/teams/MemberPage.kt. Face and state, Message (a new DM topic), ⋮ Edit / Pause /
// Delete, and the tabs Chats (its DM topics: a click opens one) · Activity · Notes. Notes becomes Growth (feedback, Undo
// history) with step 8.4 — until then it edits the member's Lessons, About people and Memory files.
import { createEffect, createSignal, For, Match, on, onMount, Show, Switch } from 'solid-js';
import { openConversation } from '../state/store';
import { Dialog, DropdownMenu, Icon, IconButton } from '../ui/primitives';
import { faceStateOf, MemberFace } from './MemberFace';
import { chatWith } from './MemberStrip';
import { closeTeams, memberDetail, memberView, requestMember, teams, teamsAct } from './state';
import { fmt, T } from './texts';
import { agentName, dayTime, relativeTime, swipeTabs, TeamsTabs, TeamsTopBar, topicTitle } from './TeamsScreen';

const [pageTab, setPageTab] = createSignal(0);

export function MemberPage(props: { memberId: string; onBack: () => void; onEdit: (id: string) => void }) {
  const v = () => memberView(props.memberId);
  // the member is gone (deleted here or in another window): back to the list
  createEffect(() => {
    if (teams.version >= 0 && !v()) props.onBack();
  });
  // its files, topics and life log: again after each change
  createEffect(on(() => [props.memberId, teams.version] as const, ([id]) => requestMember(id)));
  let more: HTMLButtonElement | undefined;
  let body: HTMLDivElement | undefined;
  const [menu, setMenu] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const labels = [T.member.chats, T.member.activity, 'Notes'];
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
                  <MemberNotes id={m().id} name={m().name} />
                </Match>
              </Switch>
            </div>
            {/* the main action, fixed at the bottom (the app's FAB): a new DM topic */}
            <button class="tm-fab" onClick={() => (closeTeams(), chatWith(m().id))}>
              <Icon name="chat_bubble" size={20} />
              <span>{T.member.message}</span>
            </button>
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

function MemberNotes(props: { id: string; name: string }) {
  const files = () => memberDetail(props.id)?.files;
  return (
    <div class="tm-notes">
      <EditableBlock title={T.member.lessons} sub={fmt(T.member.habitsAndLessonsNamePicksUp, { name: props.name })} text={files()?.['SELF.md'] ?? ''} onSave={(t) => void teamsAct({ kind: 'writeFile', id: props.id, name: 'SELF.md', text: t })} />
      <EditableBlock title={T.member.aboutPeople} sub={fmt(T.member.whatNameNotedAboutColleaguesAnd, { name: props.name })} text={files()?.['PEOPLE.md'] ?? ''} onSave={(t) => void teamsAct({ kind: 'writeFile', id: props.id, name: 'PEOPLE.md', text: t })} />
      <EditableBlock title={T.member.memory} sub={fmt(T.member.factsNameSavedForItself, { name: props.name })} text={files()?.['MEMORY.md'] ?? ''} onSave={(t) => void teamsAct({ kind: 'writeFile', id: props.id, name: 'MEMORY.md', text: t })} />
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
