// The Teams page: port of the app's ui/teams/TeamsScreen.kt + TeamsHomeLists.kt (docs/teams/08-ui.md). People (each
// team as a section, then members in no team), Chats, Tasks and Activity tabs; a member's page; the member editor.
// Like the Notes screen it covers the chat and stays alive while hidden (its tab and scroll survive a trip to a chat).
// Pages slide in from the right and back out; the main action is a fixed button at the bottom (the app's FAB).
import { createEffect, createSignal, For, Match, on, onMount, Show, Switch } from 'solid-js';
import type { MemberView, TeamPlan } from '@shared/teams';
import { host } from '../host';
import { Dialog, DropdownMenu, Icon, IconButton } from '../ui/primitives';
import { faceStateOf, MemberFace } from './MemberFace';
import { MemberEditor } from './MemberEditor';
import { MemberPage } from './MemberPage';
import { ExportDialog, importTeam, TeamPlanPage } from './Plan';
import { RoutinesPage } from './Routines';
import { TeamsSettingsPage } from './TeamsSettings';
import { GroupDialog, TeamDialog, TeamPage } from './TeamPage';
import { TeamChatPage } from './TeamChat';
import { NewTaskDialog, TaskPage, TasksList } from './Tasks';
import { chatWith } from './MemberStrip';
import { NeedsSheet, NeedsStrip } from './Needs';
import {
  closeTeams,
  openTeams,
  openTeamsNeeds,
  popTeams,
  pushTeams,
  teams,
  teamsAct,
  teamsEverOpened,
  teamsForward,
  teamsLoaded,
  teamsOpen,
  teamsRoute,
  type TeamsRoute,
} from './state';
import { fmt, plural, T } from './texts';
import { openConversation, state } from '../state/store';
import '../styles/teams.css';

export const agentName = (agent: string) =>
  ({ CLAUDE: 'Claude Code', CODEX: 'Codex', OPENCODE: 'OpenCode', AGY: 'Antigravity', DSH: 'DeepSeek Harness', LOCAL: 'On-device' })[agent] ?? agent;

/** "3 min ago" (the app's relativeTime). */
export function relativeTime(at: number, now = Date.now()): string {
  if (at <= 0) return '';
  const d = now - at;
  if (d < 60_000) return T.screen.justNow;
  if (d < 3_600_000) return T.screen.valueMinAgo.replace('{value}', String(Math.floor(d / 60_000)));
  if (d < 86_400_000) return T.screen.valueHAgo.replace('{value}', String(Math.floor(d / 3_600_000)));
  return T.screen.valueDAgo.replace('{value}', String(Math.floor(d / 86_400_000)));
}

/** A DM topic's name: the chat's own title from its agent, else when it started (the app's topicTitle). */
export function topicTitle(nativeId: string, createdAt: number): string {
  const t = state.conversations.find((c) => c.id === nativeId)?.title?.trim();
  return t && t !== 'New Chat' && !t.startsWith('◆') ? t : fmt(T.screen.chatFromRelativetime, { relativeTime: relativeTime(createdAt) });
}

/** "Mon 14:05" (the Activity feeds' time). */
export function dayTime(at: number): string {
  const d = new Date(at);
  return `${d.toLocaleDateString(undefined, { weekday: 'short' })} ${d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit', hour12: false })}`;
}

/** The second line of a member row: paused, what it does, why it can't work, or role · agent. */
export function memberLine(v: MemberView): string {
  const m = v.member;
  if (v.paused) return T.homeLists.paused;
  if (v.working) return v.working.charAt(0).toUpperCase() + v.working.slice(1);
  if (!v.health.ok) return T.homeLists.cantWorkReason.replace('{reason}', v.health.reason);
  return [m.role, agentName(m.agent)].filter((x) => x.trim()).join(' · ');
}

export function TeamsTopBar(props: { title: string; onBack: () => void; actions?: any }) {
  return (
    <div class="tm-bar">
      <IconButton icon="arrow_back" title={T.screen.back} onClick={props.onBack} />
      <div class="tm-bar-title">{props.title}</div>
      {props.actions}
    </div>
  );
}

/** Tabs that remember the last one and follow a horizontal swipe / trackpad scroll (the app's TabRow + pager). */
export function TeamsTabs(props: { labels: string[]; tab: number; onTab: (i: number) => void }) {
  return (
    <div class="tm-tabs" role="tablist">
      <For each={props.labels}>
        {(label, i) => (
          <button class="tm-tab" classList={{ on: props.tab === i() }} role="tab" aria-selected={props.tab === i()} onClick={() => props.onTab(i())}>
            {label}
          </button>
        )}
      </For>
      <div class="tm-tab-ink" style={{ width: `${100 / props.labels.length}%`, transform: `translateX(${props.tab * 100}%)` }} />
    </div>
  );
}

/** A horizontal two-finger swipe moves to the next / previous tab (one step per gesture). */
export function swipeTabs(el: HTMLElement, count: () => number, tab: () => number, setTab: (i: number) => void) {
  let acc = 0;
  let lock = 0;
  el.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaX) <= Math.abs(e.deltaY)) return;
      const now = Date.now();
      if (now < lock) return;
      acc += e.deltaX;
      if (Math.abs(acc) > 80) {
        const next = Math.max(0, Math.min(count() - 1, tab() + (acc > 0 ? 1 : -1)));
        acc = 0;
        lock = now + 450;
        if (next !== tab()) setTab(next);
      }
    },
    { passive: true },
  );
}

export function TeamsScreen() {
  // a Teams button / status bar item / command asks for the page
  onMount(() =>
    host.onMessage((m) => {
      if (m.type === 'teamsShow') {
        openTeams(m.memberId ?? undefined);
        if (m.needs) openTeamsNeeds();
      }
    }),
  );
  let root: HTMLDivElement | undefined;
  createEffect(on(teamsOpen, (o) => o && root?.focus({ preventScroll: true }), { defer: true }));
  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape' || e.defaultPrevented) return;
    e.stopPropagation();
    if (teamsRoute().kind === 'home') closeTeams();
    else popTeams();
  };
  return (
    <div
      ref={root}
      class="tm-screen"
      classList={{ shown: teamsOpen() }}
      tabIndex={-1}
      aria-hidden={teamsOpen() ? undefined : 'true'}
      onClick={(e) => e.stopPropagation()}
      onKeyDown={onKey}
    >
      <Show when={teamsEverOpened()}>
        <Show when={teamsRoute()} keyed>
          {(r: TeamsRoute) => (
            <div class="tm-page" classList={{ 'slide-fwd': teamsForward(), 'slide-back': !teamsForward() }}>
              <Switch>
                <Match when={r.kind === 'home'}>
                  <TeamsHome />
                </Match>
                <Match when={r.kind === 'member' && r}>
                  {(mr) => <MemberPage memberId={(mr() as { id: string }).id} onBack={() => popTeams(r)} onEdit={(id) => pushTeams({ kind: 'edit', id })} />}
                </Match>
                <Match when={r.kind === 'settings'}>
                  <TeamsSettingsPage onBack={() => popTeams(r)} />
                </Match>
                <Match when={r.kind === 'routines'}>
                  <RoutinesPage onBack={() => popTeams(r)} />
                </Match>
                <Match when={r.kind === 'plan' && r}>
                  {(pr) => (
                    <TeamPlanPage
                      imported={(pr() as { imported: TeamPlan | null }).imported}
                      onBack={() => popTeams(r)}
                      onCreated={(id) => {
                        popTeams(r);
                        if (id) pushTeams({ kind: 'member', id });
                      }}
                    />
                  )}
                </Match>
                <Match when={r.kind === 'team' && r}>
                  {(tr) => <TeamPage teamId={(tr() as { id: string }).id} onBack={() => popTeams(r)} />}
                </Match>
                <Match when={r.kind === 'task' && r}>
                  {(kr) => <TaskPage taskId={(kr() as { id: string }).id} onBack={() => popTeams(r)} />}
                </Match>
                <Match when={r.kind === 'chat' && r}>
                  {(cr) => <TeamChatPage chatId={(cr() as { id: string }).id} onBack={() => popTeams(r)} />}
                </Match>
                <Match when={r.kind === 'edit' && r}>
                  {(er) => (
                    <MemberEditor
                      memberId={(er() as { id: string | null }).id}
                      onDone={(created) => {
                        popTeams(r);
                        if (created) pushTeams({ kind: 'member', id: created });
                      }}
                    />
                  )}
                </Match>
              </Switch>
            </div>
          )}
        </Show>
        {/* over any Teams page (the strip, the pet's glance and the status bar item open it) */}
        <NeedsSheet />
      </Show>
    </div>
  );
}

const [homeTab, setHomeTab] = createSignal(0);

function TeamsHome() {
  let more: HTMLButtonElement | undefined;
  let body: HTMLDivElement | undefined;
  let fab: HTMLButtonElement | undefined;
  const [menu, setMenu] = createSignal(false);
  const [newMenu, setNewMenu] = createSignal(false);
  const [newTeam, setNewTeam] = createSignal(false);
  const [newGroup, setNewGroup] = createSignal(false);
  const [pickChat, setPickChat] = createSignal(false);
  const [newTask, setNewTask] = createSignal(false);
  const [exportAll, setExportAll] = createSignal(false);
  const labels = [T.screen.people, T.screen.chats, T.screen.tasks, T.screen.activity];
  onMount(() => body && swipeTabs(body, () => labels.length, homeTab, setHomeTab));
  return (
    <div class="tm-home">
      <TeamsTopBar
        title={T.screen.teams}
        onBack={closeTeams}
        actions={
          <>
            <IconButton icon="more_vert" title={T.screen.more} ref={(el) => (more = el)} onClick={() => setMenu(true)} />
            <DropdownMenu
              anchor={() => more}
              open={menu()}
              onClose={() => setMenu(false)}
              align="end"
              items={[
                { label: T.screen.routines, icon: 'schedule', onClick: () => (setMenu(false), pushTeams({ kind: 'routines' })) },
                { label: T.screen.importATeam, icon: 'download', onClick: () => (setMenu(false), void importTeam()) },
                ...(teams.members.length ? [{ label: T.screen.exportEveryone, icon: 'upload' as const, onClick: () => (setMenu(false), setExportAll(true)) }] : []),
                { label: T.screen.settings, icon: 'settings', onClick: () => (setMenu(false), pushTeams({ kind: 'settings' })) },
                {
                  label: teams.company?.paused ? T.screen.resumeEveryone : T.screen.pauseEveryone,
                  icon: teams.company?.paused ? 'play_arrow' : 'pause',
                  onClick: () => {
                    setMenu(false);
                    void teamsAct({ kind: 'pauseAll', paused: !teams.company?.paused });
                  },
                },
              ]}
            />
          </>
        }
      />
      <Show when={!teams.leader && teamsLoaded()}>
        <div class="tm-note">Members run in another VS Code window; this one shows them.</div>
      </Show>
      <HeldStrip />
      <NeedsStrip />
      <TeamsTabs labels={labels} tab={homeTab()} onTab={setHomeTab} />
      <div class="tm-body" ref={body}>
        <Switch>
          <Match when={homeTab() === 0}>
            <PeopleByTeam />
          </Match>
          <Match when={homeTab() === 1}>
            <ChatsAll />
          </Match>
          <Match when={homeTab() === 2}>
            <TasksList teamId={null} />
          </Match>
          <Match when={homeTab() === 3}>
            <ActivityFeed />
          </Match>
        </Switch>
      </div>
      {/* the main action, fixed at the bottom: New member, or the New menu once there are members */}
      <button class="tm-fab" ref={(el) => (fab = el)} onClick={() => setNewMenu(true)}>
        <Icon name="add" size={20} />
        <span>{T.screen.new}</span>
      </button>
      <DropdownMenu
        anchor={() => fab}
        open={newMenu()}
        onClose={() => setNewMenu(false)}
        align="end"
        items={[
          { label: T.screen.newMember, icon: 'person', onClick: () => (setNewMenu(false), pushTeams({ kind: 'edit', id: null })) },
          // (also with no members: a whole team at once)
          { label: T.screen.fromATemplate, icon: 'auto_awesome', onClick: () => (setNewMenu(false), pushTeams({ kind: 'plan', imported: null })) },
          ...(teams.members.length
            ? [
                { label: T.screen.newTeam, icon: 'groups' as const, onClick: () => (setNewMenu(false), setNewTeam(true)) },
                { label: T.screen.newGroupChat, icon: 'forum' as const, onClick: () => (setNewMenu(false), setNewGroup(true)) },
                { label: T.screen.newTask, icon: 'checklist' as const, onClick: () => (setNewMenu(false), setNewTask(true)) },
                { label: T.screen.chatWithAMember, icon: 'chat_bubble' as const, onClick: () => (setNewMenu(false), setPickChat(true)) },
              ]
            : []),
        ]}
      />
      <ExportDialog open={exportAll()} teamIds={[]} title={T.screen.everyone} onClose={() => setExportAll(false)} />
      <TeamDialog open={newTeam()} existing={null} onClose={() => setNewTeam(false)} onCreated={(id) => pushTeams({ kind: 'team', id })} />
      <GroupDialog open={newGroup()} onClose={() => setNewGroup(false)} onCreated={(id) => pushTeams({ kind: 'chat', id })} />
      <NewTaskDialog open={newTask()} onClose={() => setNewTask(false)} onCreated={(id) => pushTeams({ kind: 'task', id })} />
      <Dialog open={pickChat()} onClose={() => setPickChat(false)} title={T.screen.chatWith} actions={<button class="text-btn" onClick={() => setPickChat(false)}>{T.screen.cancel}</button>}>
        <div class="tm-pick-list">
          <For each={teams.members}>
            {(v) => (
              <button class="tm-row" onClick={() => (setPickChat(false), closeTeams(), chatWith(v.member.id))}>
                <MemberFace look={v.member.look} name={v.member.name} size={36} />
                <span class="tm-row-text">
                  <span class="tm-row-title">{v.member.name}</span>
                  <span class="tm-row-sub">{[v.member.role, agentName(v.member.agent)].filter((x) => x.trim()).join(' · ')}</span>
                </span>
              </button>
            )}
          </For>
        </div>
      </Dialog>
    </div>
  );
}

/** Work that waited from before AntiGem closed: nothing runs by itself; Continue or Drop (the app's HeldStrip). */
function HeldStrip() {
  return (
    <Show when={teams.held.count > 0}>
      <div class="tm-held">
        <div class="tm-held-title">{plural(T.needsUi.countThingsWaitFromBeforeAntigem, teams.held.count)}</div>
        <div class="tm-small">{teams.held.places.slice(0, 4).join(', ')}</div>
        <div class="tm-small">{T.needsUi.nothingRunsByItselfAfterAntigem}</div>
        <div class="tm-chip-row">
          <button class="text-btn" onClick={() => void teamsAct({ kind: 'continueHeld' })}>
            {T.needsUi.continueText}
          </button>
          <button class="text-btn" onClick={() => void teamsAct({ kind: 'dropHeld' })}>
            {T.needsUi.drop}
          </button>
        </div>
      </div>
    </Show>
  );
}

/** People: each team as a section, then members in no team. */
function PeopleByTeam() {
  const inTeams = () => new Set(teams.teams.flatMap((t) => t.members));
  const rest = () => teams.members.filter((v) => !inTeams().has(v.member.id));
  return (
    <Show
      when={teams.members.length}
      fallback={
        <Show when={teamsLoaded()}>
          <div class="tm-first">
            <div class="tm-first-title">{T.homeLists.noMembersYet}</div>
            <div class="tm-first-text">{T.homeLists.membersAreAiColleaguesEachHas}</div>
            <button class="text-btn" onClick={() => pushTeams({ kind: 'edit', id: null })}>
              {T.homeLists.createYourFirstMember}
            </button>
          </div>
        </Show>
      }
    >
      <div class="tm-list">
        <For each={teams.teams}>
          {(t) => (
            <>
              <div class="tm-section tm-team-head">
                <button class="tm-team-name" onClick={() => pushTeams({ kind: 'team', id: t.id })}>
                  <span class="tm-section-name">{t.name.toUpperCase()}</span>
                  <Show when={t.purpose.trim()}>
                    <span class="tm-section-sub">{t.purpose}</span>
                  </Show>
                </button>
                {(() => {
                  const c = () => teams.chats.find((x) => x.chat.kind === 'team' && x.chat.teamId === t.id);
                  return (
                    <Show when={c()}>
                      <button class="tm-team-chat" onClick={() => pushTeams({ kind: 'chat', id: c()!.chat.id })}>
                        {T.homeLists.teamChat}
                        <Show when={c()!.unread > 0}>
                          <span class="tm-dot" />
                        </Show>
                      </button>
                    </Show>
                  );
                })()}
              </div>
              <For each={teams.members.filter((v) => t.members.includes(v.member.id))}>
                {(v) => <PersonRow v={v} badge={v.member.id === t.lead ? T.homeLists.lead : null} />}
              </For>
            </>
          )}
        </For>
        <Show when={rest().length}>
          <Show when={teams.teams.length}>
            <div class="tm-section">
              <div class="tm-section-name muted">{T.homeLists.notInATeam}</div>
            </div>
          </Show>
          <For each={rest()}>{(v) => <PersonRow v={v} badge={null} />}</For>
        </Show>
      </div>
    </Show>
  );
}

function PersonRow(props: { v: MemberView; badge: string | null }) {
  const m = () => props.v.member;
  return (
    <button class="tm-row" onClick={() => pushTeams({ kind: 'member', id: m().id })}>
      <MemberFace look={m().look} name={m().name} size={42} state={faceStateOf(props.v.paused, !!props.v.working, props.v.health.ok)} />
      <span class="tm-row-text">
        <span class="tm-row-title">
          {m().name + (props.badge ? ` · ${props.badge}` : '')}
          {/* saved a lesson or a note about someone since the user last opened its Growth tab */}
          <Show when={props.v.grew}>
            <span class="tm-grew">{T.homeLists.newLesson}</span>
          </Show>
        </span>
        <span class="tm-row-sub">{memberLine(props.v)}</span>
      </span>
    </button>
  );
}

/** Chats: team chats and groups (dot = something for you), DM topics, then members' side chats (muted). */
function ChatsAll() {
  const talk = () => teams.chats.filter((c) => c.chat.kind !== 'side');
  const side = () => teams.chats.filter((c) => c.chat.kind === 'side');
  const nameOf = (speaker: string) => (speaker === 'user' ? 'You' : speaker === 'core' ? 'AntiGem' : (teams.members.find((v) => v.member.id === speaker)?.member.name ?? ''));
  const Row = (p: { c: (typeof teams.chats)[number]; muted: boolean }) => {
    const faces = () => p.c.chat.memberIds.map((id) => teams.members.find((v) => v.member.id === id)).filter((v): v is MemberView => !!v).slice(0, 3);
    return (
      <button class="tm-row" onClick={() => pushTeams({ kind: 'chat', id: p.c.chat.id })}>
        <span class="tm-faces">
          <For each={faces()}>{(v, i) => <MemberFace look={v.member.look} name={v.member.name} size={26} class={`tm-stack-${i()}`} />}</For>
        </span>
        <span class="tm-row-text">
          <span class="tm-row-title">{p.c.chat.title + (p.c.chat.kind === 'team' ? T.homeLists.teamChat2 : p.c.chat.kind === 'side' ? '' : ' · group')}</span>
          <span class="tm-row-sub">{p.c.last ? `${nameOf(p.c.last.speaker)}: ${p.c.last.text}` : T.homeLists.noMessagesYet}</span>
        </span>
        <Show when={!p.muted && p.c.unread > 0}>
          <span class="tm-dot" />
        </Show>
      </button>
    );
  };
  return (
    <Show when={talk().length || side().length || teams.topics.length} fallback={<div class="tm-empty">{T.homeLists.noChatsYetTapNewTo}</div>}>
      <div class="tm-list">
        <For each={talk()}>{(c) => <Row c={c} muted={false} />}</For>
        <For each={teams.topics}>
          {(s) => (
            <Show when={teams.members.find((v) => v.member.id === s.memberId)}>
              {(v) => (
                <button class="tm-row" onClick={() => (closeTeams(), openConversation(s.nativeChatId))}>
                  <MemberFace look={v().member.look} name={v().member.name} size={36} />
                  <span class="tm-row-text">
                    <span class="tm-row-title">{v().member.name}</span>
                    <span class="tm-row-sub">
                      {[topicTitle(s.nativeChatId, s.createdAt), relativeTime(Math.max(s.lastTurnAt, s.createdAt)), s.freshCount > 0 ? fmt(T.screen.startedFreshFreshcount, { freshCount: s.freshCount }) : null]
                        .filter(Boolean)
                        .join(' · ')}
                    </span>
                  </span>
                </button>
              )}
            </Show>
          )}
        </For>
        <Show when={side().length}>
          <div class="tm-section">
            <div class="tm-section-name muted">{T.homeLists.membersSideChatsYouCanRead}</div>
          </div>
          <For each={side()}>{(c) => <Row c={c} muted />}</For>
        </Show>
      </div>
    </Show>
  );
}

/** Activity: everything members did, quietly (level 0: nothing here ever notifies). */
function ActivityFeed() {
  return (
    <Show when={teams.activity.length} fallback={<div class="tm-empty">{T.homeLists.nothingYetWhatMembersDoShows}</div>}>
      <div class="tm-feed">
        <For each={teams.activity}>
          {(a) => (
            <div class="tm-feed-row">
              <div class="tm-feed-time">{dayTime(a.at)}</div>
              <div class="tm-feed-text">{a.text}</div>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}
