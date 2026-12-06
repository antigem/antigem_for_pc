// Tasks: port of the app's ui/teams/TasksUi.kt (docs/teams/04-tasks.md, 08-ui.md). The task list (Teams → Tasks, a
// team's Board) with filter chips and children folded under their task; a task's page (state, brief, done when, what
// it waits for, the Answer box when it needs you, the report with what the app saw first and the owner's own words
// labelled, handed-out tasks, Open work / Retry / Give to someone else / Cancel); the New task dialog.
import { createEffect, createSignal, For, on, Show } from 'solid-js';
import { TaskStatus, taskSettled, type TeamTask } from '@shared/teams';
import { MarkdownContent } from '../components/Markdown';
import { openConversation } from '../state/store';
import { Dialog } from '../ui/primitives';
import { MemberFace } from './MemberFace';
import { closeTeams, closeWhenGone, memberView, openTeamTask, pushTeams, teams, teamsAct } from './state';
import { fmt, T } from './texts';
import { TeamsTopBar } from './TeamsScreen';

const U = T.tasksUi;

/** The app's TaskEngine.statusWord. */
export function statusWord(s: string): string {
  return s === 'todo' ? 'to do' : s === 'doing' ? 'doing' : s === 'waiting' ? 'waiting' : s === 'needs_you' ? 'needs you' : s === 'review' ? 'in review' : s === 'done' ? 'done ✓' : s === 'failed' ? 'failed' : 'cancelled';
}

/** The app's TaskEngine.nameOf. */
export function nameOf(id: string | null | undefined): string {
  if (!id) return 'nobody';
  if (id === 'user') return 'the user';
  if (id === 'core') return 'AntiGem';
  return memberView(id)?.member.name ?? 'a former member';
}

const FILTERS = ['open', 'mine', 'todo', 'doing', 'waiting', 'needs_you', 'review', 'done'] as const;
type Filter = (typeof FILTERS)[number];
const filterLabel = (f: Filter) => ({ open: U.open, mine: U.mine, todo: U.toDo, doing: U.doing, waiting: U.waiting, needs_you: U.needsYou, review: U.review, done: U.done })[f];
const matches = (t: TeamTask, f: Filter) => (f === 'open' ? !taskSettled(t) : f === 'mine' ? t.requester === 'user' : f === 'done' ? taskSettled(t) : t.status === f);
const bad = (t: TeamTask) => t.status === TaskStatus.NEEDS_YOU || t.status === TaskStatus.FAILED;

/** The filter chosen per list (Teams' Tasks tab: '', a team's Board: its id). */
const [filters, setFilters] = createSignal<Record<string, Filter>>({});

/** Tasks (Teams home) or a team's Board: top-level tasks with their children folded under them. */
export function TasksList(props: { teamId: string | null }) {
  const filter = () => filters()[props.teamId ?? ''] ?? 'open';
  const inList = (t: TeamTask) => (props.teamId === null || t.team === props.teamId) && !t.parent;
  const shown = () =>
    teams.tasks
      .filter((t) => inList(t) && matches(t, filter()))
      .slice()
      .sort((a, b) => b.num - a.num);
  return (
    <div class="tm-tasks">
      <div class="tm-chip-strip">
        <For each={FILTERS}>
          {(f) => {
            const n = () => teams.tasks.filter((t) => inList(t) && matches(t, f)).length;
            return (
              <button class="control-chip" classList={{ on: filter() === f }} onClick={() => setFilters((m) => ({ ...m, [props.teamId ?? '']: f }))}>
                {n() > 0 && f !== 'done' ? `${filterLabel(f)} ${n()}` : filterLabel(f)}
              </button>
            );
          }}
        </For>
      </div>
      <Show when={shown().length} fallback={<div class="tm-empty">{U.noTasksHereGiveOneWith}</div>}>
        <div class="tm-list">
          <For each={shown()}>
            {(t) => (
              <>
                <TaskRow task={t} indent={0} />
                <For each={teams.tasks.filter((k) => k.parent === t.id).sort((a, b) => a.num - b.num)}>{(k) => <TaskRow task={k} indent={1} />}</For>
              </>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

function TaskRow(props: { task: TeamTask; indent: number }) {
  const t = () => props.task;
  const owner = () => memberView(t().owner)?.member;
  return (
    <button class="tm-row tm-task-row" style={{ 'padding-left': `${16 + props.indent * 28}px` }} onClick={() => pushTeams({ kind: 'task', id: t().id })}>
      <Show when={owner()} fallback={<span class="tm-face-gap" />}>
        <MemberFace look={owner()!.look} name={owner()!.name} size={props.indent ? 26 : 34} />
      </Show>
      <span class="tm-row-text">
        <span class="tm-row-title" classList={{ small: props.indent > 0 }}>{`#${t().num} ${t().title}`}</span>
        <span class="tm-row-sub" classList={{ bad: bad(t()) }}>
          {[owner()?.name, statusWord(t().status), t().note.trim() && !taskSettled(t()) ? t().note : null].filter(Boolean).join(' · ')}
        </span>
      </span>
    </button>
  );
}

/** A task: brief, state, report (what the app saw first, then the owner's own words), children, and the user's actions. */
export function TaskPage(props: { taskId: string; onBack: () => void }) {
  const t = () => teams.tasks.find((x) => x.id === props.taskId);
  closeWhenGone(() => !!t(), props.onBack);
  const kids = () => teams.tasks.filter((k) => k.parent === props.taskId).sort((a, b) => a.num - b.num);
  const [answer, setAnswer] = createSignal('');
  const [reassign, setReassign] = createSignal(false);
  const task = (id: string) => teams.tasks.find((x) => x.id === id);
  createEffect(on(() => props.taskId, () => setAnswer('')));
  return (
    <Show when={t()}>
      {(tk) => (
        <div class="tm-home">
          <TeamsTopBar title={`#${tk().num} ${tk().title}`} onBack={props.onBack} />
          <div class="tm-body tm-task-page">
            <div class="tm-task-state" classList={{ bad: bad(tk()) }}>
              {statusWord(tk().status) + (tk().note.trim() ? ` · ${tk().note}` : '')}
            </div>
            <div class="tm-small muted">
              {fmt(U.forNameofByNameof2ValueValue2, {
                nameOf: nameOf(tk().requester),
                nameOf2: nameOf(tk().owner),
                value: tk().reviewer ? fmt(U.reviewedByNameof, { nameOf: nameOf(tk().reviewer) }) : '',
                value2: tk().parent && task(tk().parent!) ? fmt(U.partOfNum, { num: task(tk().parent!)!.num }) : '',
              })}
            </div>
            <Section title={U.brief}>
              <div class="tm-task-text">{tk().brief}</div>
            </Section>
            <Show when={tk().doneWhen?.trim()}>
              <Section title={U.doneWhen}>
                <div class="tm-task-text">{tk().doneWhen}</div>
              </Section>
            </Show>
            <Show when={tk().needs.length}>
              <Section title={U.startsAfter}>
                <For each={tk().needs.map(task).filter((n): n is TeamTask => !!n)}>
                  {(n) => (
                    <button class="tm-link-row" onClick={() => pushTeams({ kind: 'task', id: n.id })}>
                      {`#${n.num} ${n.title} · ${statusWord(n.status)}`}
                    </button>
                  )}
                </For>
              </Section>
            </Show>
            <Show when={tk().status === TaskStatus.NEEDS_YOU && tk().question}>
              <Section title={fmt(U.nameAsks, { name: nameOf(tk().owner) })}>
                <div class="tm-task-text">{tk().question}</div>
                <textarea class="tm-input tm-area" rows={3} placeholder={U.yourAnswer} value={answer()} onInput={(e) => setAnswer(e.currentTarget.value)} />
                <button class="text-btn" disabled={!answer().trim()} onClick={() => (void teamsAct({ kind: 'answerTask', id: tk().id, answer: answer().trim() }), setAnswer(''))}>
                  {U.sendAnswer}
                </button>
              </Section>
            </Show>
            <Show when={tk().evidence.trim() || tk().result.trim()}>
              <Section title={U.report}>
                <Show when={tk().evidence.trim()}>
                  <div class="tm-task-evidence">{fmt(U.seenByTheAppEvidence, { evidence: tk().evidence })}</div>
                </Show>
                <Show when={tk().result.trim()}>
                  <div class="tm-small muted tm-task-own">{fmt(U.nameofSOwnWordsNotChecked, { nameOf: nameOf(tk().owner) })}</div>
                  <div class="tm-task-result">
                    <MarkdownContent text={tk().result} />
                  </div>
                </Show>
              </Section>
            </Show>
            <Show when={kids().length}>
              <Section title={U.handedOut}>
                <For each={kids()}>
                  {(k) => (
                    <button class="tm-link-row" onClick={() => pushTeams({ kind: 'task', id: k.id })}>
                      <Show when={memberView(k.owner)}>{(v) => <MemberFace look={v().member.look} name={v().member.name} size={24} />}</Show>
                      <span>{`#${k.num} ${k.title} · ${nameOf(k.owner)} · ${statusWord(k.status)}`}</span>
                    </button>
                  )}
                </For>
              </Section>
            </Show>
            <div class="tm-chip-row wrap tm-task-actions">
              <Show when={teams.taskWork[tk().id]}>
                {(w) => (
                  <button class="tm-outline-btn" onClick={() => (closeTeams(), openConversation(w().chatId))}>
                    {U.openWork}
                  </button>
                )}
              </Show>
              <Show when={tk().status === TaskStatus.FAILED || tk().status === TaskStatus.CANCELLED}>
                <button class="tm-outline-btn" onClick={() => void teamsAct({ kind: 'retryTask', id: tk().id })}>
                  {U.retry}
                </button>
              </Show>
              <Show when={!taskSettled(tk())}>
                <button class="tm-outline-btn" onClick={() => setReassign(true)}>
                  {U.giveToSomeoneElse}
                </button>
                <button class="tm-outline-btn" onClick={() => void teamsAct({ kind: 'cancelTask', id: tk().id })}>
                  {U.cancel}
                </button>
              </Show>
            </div>
            <div style={{ height: '40px' }} />
          </div>
          <Dialog open={reassign()} onClose={() => setReassign(false)} title={T.screen.chatWith} actions={<button class="text-btn" onClick={() => setReassign(false)}>{U.cancel}</button>}>
            <div class="tm-pick-list">
              <For each={teams.members.filter((v) => v.member.id !== tk().owner)}>
                {(v) => (
                  <button class="tm-row" onClick={() => (setReassign(false), void teamsAct({ kind: 'reassignTask', id: tk().id, to: v.member.id }))}>
                    <MemberFace look={v.member.look} name={v.member.name} size={32} />
                    <span class="tm-row-text">
                      <span class="tm-row-title">{v.member.name}</span>
                      <span class="tm-row-sub">{v.member.role}</span>
                    </span>
                  </button>
                )}
              </For>
            </div>
          </Dialog>
        </div>
      )}
    </Show>
  );
}

function Section(props: { title: string; children: any }) {
  return (
    <div class="tm-task-section">
      <div class="tm-set-sub">{props.title}</div>
      {props.children}
    </div>
  );
}

/** New task: to a member or a team (its lead splits it), what, done when, who checks it. Its card goes to the team's chat. */
export function NewTaskDialog(props: { open: boolean; presetBrief?: string; onClose: () => void; onCreated: (id: string) => void }) {
  const [to, setTo] = createSignal<string | null>(null);
  const [title, setTitle] = createSignal('');
  const [brief, setBrief] = createSignal('');
  const [doneWhen, setDoneWhen] = createSignal('');
  const [reviewer, setReviewer] = createSignal<string | null>(null);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(
    on(
      () => props.open,
      (o) => {
        if (!o) return;
        setTo(null);
        setTitle('');
        setBrief(props.presetBrief ?? '');
        setDoneWhen('');
        setReviewer(null);
        setError(null);
      },
    ),
  );
  const give = async () => {
    const target = to();
    if (!target) return setError(U.pickWhoDoesIt);
    // its card goes to the chat of the team (or the member's first team)
    const ownerTeam = teams.teams.find((t) => t.id === target)?.id ?? memberView(target)?.member.teams[0];
    const chat = ownerTeam ? teams.chats.find((c) => c.chat.kind === 'team' && c.chat.teamId === ownerTeam)?.chat.id : null;
    const r = await teamsAct({ kind: 'createTask', to: target, title: title(), brief: brief(), doneWhen: doneWhen().trim() || null, reviewer: reviewer(), cardChat: chat ?? null, userWords: brief() });
    if (!r.ok) return setError(r.error ?? 'Could not give the task');
    props.onClose();
    if (r.id) props.onCreated(r.id);
  };
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={U.newTask}
      actions={
        <>
          <button class="text-btn" onClick={props.onClose}>
            {U.cancel}
          </button>
          <button class="filled-btn" onClick={() => void give()}>
            {U.give}
          </button>
        </>
      }
    >
      <div class="tm-dialog-form">
        <Show when={error()}>
          <div class="tm-error">{error()}</div>
        </Show>
        <div class="tm-set-sub">{U.forText}</div>
        <div class="tm-chip-row wrap">
          <For each={teams.teams}>
            {(t) => (
              <button class="control-chip" classList={{ on: to() === t.id }} onClick={() => setTo(t.id)}>
                {fmt(U.nameTeam, { name: t.name })}
              </button>
            )}
          </For>
          <For each={teams.members}>
            {(v) => (
              <button class="control-chip" classList={{ on: to() === v.member.id }} onClick={() => setTo(v.member.id)}>
                {v.member.name}
              </button>
            )}
          </For>
        </div>
        <label class="tm-field">
          <span class="tm-field-label">{U.title}</span>
          <input class="tm-input" value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <label class="tm-field">
          <span class="tm-field-label">{U.whatToDo}</span>
          <textarea class="tm-input tm-area" rows={4} value={brief()} onInput={(e) => setBrief(e.currentTarget.value)} />
        </label>
        <label class="tm-field">
          <span class="tm-field-label">{U.doneWhenOptional}</span>
          <input class="tm-input" value={doneWhen()} onInput={(e) => setDoneWhen(e.currentTarget.value)} />
        </label>
        <div class="tm-set-sub">{U.checkedByOptional}</div>
        <div class="tm-chip-row wrap">
          <button class="control-chip" classList={{ on: reviewer() === null }} onClick={() => setReviewer(null)}>
            {U.nobody}
          </button>
          <For each={teams.members}>
            {(v) => (
              <button class="control-chip" classList={{ on: reviewer() === v.member.id }} onClick={() => setReviewer(v.member.id)}>
                {v.member.name}
              </button>
            )}
          </For>
        </div>
      </div>
    </Dialog>
  );
}

// ------------------------------------------------------------------------------------------------ chat ⋮ → Give as task…

const [giveFor, setGiveFor] = createSignal<{ brief: string } | null>(null);

/** Chat ⋮ → "Give as task…": the chat's end becomes the brief of a new task (the app's TeamChatMenu). */
export async function giveAsTask(conversationId: string, title: string) {
  const r = await teamsAct({ kind: 'chatTail', conversationId });
  setGiveFor({ brief: fmt(T.teamChatMenu.takeOverTheWorkOfMy, { value: title.slice(0, 60), tail: r.text ?? '' }) });
}

/** The New task dialog of "Give as task…" (outside the Teams page); the task's page opens when it is made. */
export function GiveTaskHost() {
  return <NewTaskDialog open={!!giveFor()} presetBrief={giveFor()?.brief ?? ''} onClose={() => setGiveFor(null)} onCreated={(id) => openTeamTask(id)} />;
}
