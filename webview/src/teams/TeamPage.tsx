// A team: port of the app's ui/teams/TeamPage.kt (docs/teams/08-ui.md § Team page). The office strip (a working
// member's pet plays while the page shows; the others hold still), then Chat · People · Notes (TEAM.md, editable). The
// Board tab is the team's tasks; Export comes with 8.7. Also the New team / Edit team and New group dialogs.
import { createEffect, createSignal, For, Match, on, onMount, Show, Switch } from 'solid-js';
import type { Team } from '@shared/teams';
import { PetPreview } from '../components/Pet';
import { DEFAULT_LOOK, PET_KINDS, type PetKindId } from '../pets/kinds';
import { Dialog, DropdownMenu, IconButton } from '../ui/primitives';
import { faceStateOf, MemberFace } from './MemberFace';
import { closeWhenGone, pushTeams, teams, teamsAct, teamsOpen } from './state';
import { TeamChatContent } from './TeamChat';
import { TasksList } from './Tasks';
import { NeedRowView, openNeeds } from './Needs';
import { ExportDialog } from './Plan';
import { fmt, T } from './texts';
import { agentName, swipeTabs, TeamsTabs, TeamsTopBar } from './TeamsScreen';

const TM = T.team;
const [teamTab, setTeamTab] = createSignal(0);

export function TeamPage(props: { teamId: string; onBack: () => void }) {
  const team = () => teams.teams.find((t) => t.id === props.teamId);
  closeWhenGone(() => !!team(), props.onBack);
  const chatId = () => teams.chats.find((c) => c.chat.kind === 'team' && c.chat.teamId === props.teamId)?.chat.id;
  let more: HTMLButtonElement | undefined;
  let body: HTMLDivElement | undefined;
  const [menu, setMenu] = createSignal(false);
  const [edit, setEdit] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const [exporting, setExporting] = createSignal(false);
  const labels = [TM.chat, TM.board, TM.people, TM.notes];
  // (the chat tab keeps horizontal scrolling for its own content: swipe only on the other tabs)
  onMount(() => body && swipeTabs(body, () => labels.length, teamTab, (i) => teamTab() !== 0 && setTeamTab(i)));
  return (
    <Show when={team()}>
      {(t) => (
        <div class="tm-home">
          <TeamsTopBar
            title={t().name}
            onBack={props.onBack}
            actions={
              <>
                <IconButton icon="more_vert" title={TM.more} ref={(el) => (more = el)} onClick={() => setMenu(true)} />
                <DropdownMenu
                  anchor={() => more}
                  open={menu()}
                  onClose={() => setMenu(false)}
                  align="end"
                  items={[
                    { label: TM.editTeam, icon: 'edit', onClick: () => (setMenu(false), setEdit(true)) },
                    { label: t().paused ? TM.resumeTeam : TM.pauseTeam, icon: t().paused ? 'play_arrow' : 'pause', onClick: () => (setMenu(false), void teamsAct({ kind: 'pauseTeam', id: t().id, paused: !t().paused })) },
                    { label: TM.exportTeam, icon: 'upload', onClick: () => (setMenu(false), setExporting(true)) },
                    { label: TM.deleteTeam, icon: 'delete', color: 'var(--danger)', iconColor: 'var(--danger)', divider: true, onClick: () => (setMenu(false), setConfirmDelete(true)) },
                  ]}
                />
              </>
            }
          />
          <OfficeStrip team={t()} chatId={chatId() ?? null} />
          <Show when={t().purpose.trim()}>
            <div class="tm-team-purpose">{t().purpose}</div>
          </Show>
          <TeamsTabs labels={labels} tab={teamTab()} onTab={setTeamTab} />
          <div class="tm-body tm-team-body" classList={{ 'no-scroll': teamTab() === 0 }} ref={body}>
            <Switch>
              <Match when={teamTab() === 0 && chatId()}>{(id) => <TeamChatContent chatId={id()} visible={() => teamTab() === 0} />}</Match>
              <Match when={teamTab() === 1}>
                <TasksList teamId={t().id} />
              </Match>
              <Match when={teamTab() === 2}>
                <div class="tm-list">
                  <For each={teams.members.filter((v) => t().members.includes(v.member.id))}>
                    {(v) => (
                      <button class="tm-row" onClick={() => pushTeams({ kind: 'member', id: v.member.id })}>
                        <MemberFace look={v.member.look} name={v.member.name} size={40} state={faceStateOf(v.paused, !!v.working, v.health.ok)} />
                        <span class="tm-row-text">
                          <span class="tm-row-title">{v.member.name + (v.member.id === t().lead ? ' · lead' : '')}</span>
                          <span class="tm-row-sub">{[v.member.role, agentName(v.member.agent)].filter((x) => x.trim()).join(' · ')}</span>
                        </span>
                      </button>
                    )}
                  </For>
                </div>
              </Match>
              <Match when={teamTab() === 3}>
                <TeamNotes teamId={t().id} />
              </Match>
            </Switch>
          </div>
          <TeamDialog open={edit()} existing={t()} onClose={() => setEdit(false)} />
          <ExportDialog open={exporting()} teamIds={[t().id]} title={t().name} onClose={() => setExporting(false)} />
          <Dialog
            open={confirmDelete()}
            onClose={() => setConfirmDelete(false)}
            title={fmt(TM.deleteName, { name: t().name })}
            actions={
              <>
                <button class="text-btn" onClick={() => setConfirmDelete(false)}>
                  {TM.cancel}
                </button>
                <button class="filled-btn" onClick={() => (setConfirmDelete(false), void teamsAct({ kind: 'deleteTeam', id: t().id }))}>
                  {TM.delete}
                </button>
              </>
            }
          >
            {TM.theTeamItsChatAndIts}
          </Dialog>
        </div>
      )}
    </Show>
  );
}

/**
 * The office strip (docs/teams/07-pets.md § 3): the members' pets in a row. A member at work moves (its pet plays, only
 * while the page shows); the others hold still. Its state word sits under it; click → its page.
 */
function OfficeStrip(props: { team: Team; chatId: string | null }) {
  const members = () => teams.members.filter((v) => props.team.members.includes(v.member.id));
  return (
    <div class="tm-office">
      <For each={members()}>
        {(v) => {
          const working = () => !!v.working || (!!props.chatId && teams.rounds[props.chatId]?.speaking === v.member.id);
          const pet = () => (v.member.look.kind === 'pet' ? (v.member.look.pet.toLowerCase() as PetKindId) : null);
          return (
            <button class="tm-office-seat" onClick={() => pushTeams({ kind: 'member', id: v.member.id })} title={v.member.name}>
              <Show
                when={working() && teamsOpen() && pet() && pet()! in PET_KINDS}
                fallback={<MemberFace look={v.member.look} name={v.member.name} size={52} state={faceStateOf(v.paused, working(), v.health.ok)} />}
              >
                <span class="tm-office-live">
                  <PetPreview kind={pet()!} look={{ ...DEFAULT_LOOK, palette: v.member.look.colorSet }} zoom={0.62} interactive={false} showBubble={false} />
                </span>
              </Show>
              <span class="tm-office-name">{v.member.name + (v.member.id === props.team.lead ? ' ★' : '')}</span>
              <span class="tm-office-state">{v.paused ? 'paused' : working() ? 'working' : !v.health.ok ? TM.cantWork : 'ready'}</span>
            </button>
          );
        }}
      </For>
    </div>
  );
}

/** TEAM.md: how this team works and what it decided (every member reads it before each turn). */
function TeamNotes(props: { teamId: string }) {
  const [text, setText] = createSignal('');
  const [dirty, setDirty] = createSignal(false);
  const [loaded, setLoaded] = createSignal(false);
  // the notes come from the host with the team's details
  createEffect(
    on(
      () => props.teamId,
      (id) => {
        setLoaded(false);
        void teamsAct({ kind: 'readTeamNotes', id }).then((r) => {
          if (!dirty()) setText(r.text ?? '');
          setLoaded(true);
        });
      },
    ),
  );
  return (
    <div class="tm-notes">
      {/* the lead's rule suggestions for this team (Accept puts them in the notes, docs/teams/05-growth.md) */}
      <For each={openNeeds((i) => i.kind === 'rule' && i.itemId === props.teamId)}>{(i) => <NeedRowView item={i} />}</For>
      <div class="tm-small muted">{TM.teamNotesHowThisTeamWorks}</div>
      <textarea class="tm-input tm-area" rows={8} placeholder={TM.forExampleEveryApiChangeGets} value={text()} disabled={!loaded()} onInput={(e) => (setText(e.currentTarget.value), setDirty(true))} />
      <Show when={dirty()}>
        <button class="text-btn" onClick={() => (void teamsAct({ kind: 'writeTeamNotes', id: props.teamId, text: text().trim() ? `${text().trim()}\n` : '' }), setDirty(false))}>
          {TM.save}
        </button>
      </Show>
    </div>
  );
}

/** New team / Edit team: name, purpose, members, lead. */
export function TeamDialog(props: { open: boolean; existing: Team | null; onClose: () => void; onCreated?: (id: string) => void }) {
  const [name, setName] = createSignal('');
  const [purpose, setPurpose] = createSignal('');
  const [picked, setPicked] = createSignal<string[]>([]);
  const [lead, setLead] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(
    on(
      () => props.open,
      (o) => {
        if (!o) return;
        setName(props.existing?.name ?? '');
        setPurpose(props.existing?.purpose ?? '');
        setPicked(props.existing?.members ?? []);
        setLead(props.existing?.lead ?? null);
        setError(null);
      },
    ),
  );
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const save = async () => {
    const leadId = lead() && picked().includes(lead()!) ? lead() : (picked()[0] ?? null);
    const r = props.existing
      ? await teamsAct({ kind: 'updateTeam', team: { ...props.existing, name: name().trim(), purpose: purpose().trim(), lead: leadId, members: picked() } })
      : await teamsAct({ kind: 'createTeam', name: name(), purpose: purpose(), lead: leadId, members: picked() });
    if (!r.ok) return setError(r.error ?? 'Could not save');
    props.onClose();
    if (!props.existing && r.id) props.onCreated?.(r.id);
  };
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={props.existing ? TM.editTeam : TM.newTeam}
      actions={
        <>
          <button class="text-btn" onClick={props.onClose}>
            {TM.cancel}
          </button>
          <button class="filled-btn" onClick={() => void save()}>
            {props.existing ? TM.save : TM.create}
          </button>
        </>
      }
    >
      <div class="tm-dialog-form">
        <Show when={error()}>
          <div class="tm-error">{error()}</div>
        </Show>
        <label class="tm-field">
          <span class="tm-field-label">{TM.name}</span>
          <input class="tm-input" value={name()} onInput={(e) => setName(e.currentTarget.value)} />
        </label>
        <label class="tm-field">
          <span class="tm-field-label">{TM.whatThisTeamDoes}</span>
          <input class="tm-input" value={purpose()} onInput={(e) => setPurpose(e.currentTarget.value)} />
        </label>
        <div class="tm-set-sub">{TM.members}</div>
        <MemberChecks picked={picked()} onToggle={toggle} />
        <Show when={picked().length}>
          <div class="tm-set-sub">{TM.leadAnswersTheTeamChatSplits}</div>
          <div class="tm-chip-row wrap">
            <For each={teams.members.filter((v) => picked().includes(v.member.id))}>
              {(v) => (
                <button class="control-chip" classList={{ on: (lead() ?? picked()[0]) === v.member.id }} onClick={() => setLead(v.member.id)}>
                  {v.member.name}
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Dialog>
  );
}

/** New group chat: who is in it and who hosts it. */
export function GroupDialog(props: { open: boolean; onClose: () => void; onCreated: (id: string) => void }) {
  const [title, setTitle] = createSignal('');
  const [picked, setPicked] = createSignal<string[]>([]);
  const [host, setHost] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(
    on(
      () => props.open,
      (o) => {
        if (!o) return;
        setTitle('');
        setPicked([]);
        setHost(null);
        setError(null);
      },
    ),
  );
  const toggle = (id: string) => setPicked((p) => (p.includes(id) ? p.filter((x) => x !== id) : [...p, id]));
  const create = async () => {
    const r = await teamsAct({ kind: 'createGroup', title: title(), members: picked(), hostId: host() });
    if (!r.ok) return setError(r.error ?? 'Could not make the group');
    props.onClose();
    if (r.id) props.onCreated(r.id);
  };
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={TM.newGroup}
      actions={
        <>
          <button class="text-btn" onClick={props.onClose}>
            {TM.cancel}
          </button>
          <button class="filled-btn" onClick={() => void create()}>
            {TM.create}
          </button>
        </>
      }
    >
      <div class="tm-dialog-form">
        <Show when={error()}>
          <div class="tm-error">{error()}</div>
        </Show>
        <label class="tm-field">
          <span class="tm-field-label">{TM.nameOptional}</span>
          <input class="tm-input" value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <MemberChecks picked={picked()} onToggle={toggle} />
        <Show when={picked().length > 1}>
          <div class="tm-set-sub">{TM.hostAnswersWhenNobodyIsNamed}</div>
          <div class="tm-chip-row wrap">
            <For each={teams.members.filter((v) => picked().includes(v.member.id))}>
              {(v) => (
                <button class="control-chip" classList={{ on: (host() ?? picked()[0]) === v.member.id }} onClick={() => setHost(v.member.id)}>
                  {v.member.name}
                </button>
              )}
            </For>
          </div>
        </Show>
      </div>
    </Dialog>
  );
}

function MemberChecks(props: { picked: string[]; onToggle: (id: string) => void }) {
  return (
    <div class="tm-member-checks">
      <For each={teams.members}>
        {(v) => (
          <label class="tm-check-label tm-member-check">
            <input type="checkbox" class="tm-check" checked={props.picked.includes(v.member.id)} onChange={() => props.onToggle(v.member.id)} />
            <MemberFace look={v.member.look} name={v.member.name} size={26} />
            <span>{v.member.name}</span>
          </label>
        )}
      </For>
    </div>
  );
}
