// Teams ⋮ → Routines: port of the app's ui/teams/RoutinesUi.kt (docs/teams/04-tasks.md § Recurring). The switch for all
// of them, what happens to a missed run, and each routine as a sentence with its on / off switch and ⋮ Run now / Edit /
// its chat / Delete; the New routine dialog. Only routines the user added or accepted exist (src/core/teams/timers).
// VS Code wording: routines run while VS Code runs (no notification keeps them alive); "Notify me" is "Show as a
// message" (a message line the pet tells you about, else only unread); no quiet hours (VS Code has none).
import { createEffect, createSignal, For, on, Show } from 'solid-js';
import * as RS from '@shared/routineSchedule';
import type { Routine } from '@shared/teams';
import { showToast } from '../state/store';
import { MSwitch } from '../components/Settings';
import { Dialog, DropdownMenu, Icon, IconButton } from '../ui/primitives';
import { MemberFace } from './MemberFace';
import { memberView, pushTeams, teams, teamsAct } from './state';
import { fmt, plural, T } from './texts';
import { TeamsTopBar } from './TeamsScreen';

const U = T.routinesUi;

/** The run's stats as the engine keeps them (timers/routines.ts RoutineStats). */
function lastOf(r: Routine): string {
  try {
    const s = JSON.parse(r.stats || '{}') as { last?: unknown };
    return typeof s.last === 'string' ? s.last : '';
  } catch {
    return '';
  }
}

const dayName = (d: number) => new Date(2026, 10, 1 + d).toLocaleDateString(undefined, { weekday: 'short' }); // 1 Nov 2026 was a Sunday

/** "Every weekday at 09:00" (the app's sentence()). */
export function sentence(schedule: string): string {
  const s = RS.parse(schedule);
  if (!s) return schedule;
  switch (s.kind) {
    case 'daily':
      return fmt(U.everyDayAtTime, { time: RS.hhmm(s.minute) });
    case 'weekdays':
      return fmt(U.everyWeekdayAtTime, { time: RS.hhmm(s.minute) });
    case 'weekly':
      return fmt(U.everyDaysAtTime, {
        days: RS.DAY_KEYS.filter(([, n]) => s.days.has(n))
          .map(([, n]) => dayName(n))
          .join(', '),
        time: RS.hhmm(s.minute),
      });
    case 'every':
      return plural(U.everyCountHours, s.hours);
    case 'once': {
      const d = new Date(s.at);
      return fmt(U.onceDateAtTime, { date: d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' }), time: RS.hhmm(d.getHours() * 60 + d.getMinutes()) });
    }
  }
}

function whenText(t: number): string {
  const d = new Date(t);
  const time = RS.hhmm(d.getHours() * 60 + d.getMinutes());
  return RS.ymd(d) === RS.ymd(new Date()) ? time : `${d.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })} ${time}`;
}

export function RoutinesPage(props: { onBack: () => void }) {
  const [editing, setEditing] = createSignal<Routine | null>(null);
  const [creating, setCreating] = createSignal(false);
  const [deleting, setDeleting] = createSignal<Routine | null>(null);
  const company = () => teams.company;
  return (
    <div class="tm-home">
      <TeamsTopBar title={U.routines} onBack={props.onBack} />
      <div class="tm-body">
        <div class="tm-settings">
          <Show when={company()}>
            {(c) => (
              <>
                <div class="tm-set-row">
                  <span class="tm-switch-text">
                    <span class="tm-switch-title">{U.runRoutines}</span>
                    <span class="tm-switch-sub">Routines run only while VS Code is open. Nothing runs unless you add a routine or accept a member's suggestion.</span>
                  </span>
                  <MSwitch checked={c().routinesOn} label={U.runRoutines} onChange={(v) => void teamsAct({ kind: 'saveCompany', company: { ...c(), routinesOn: v } })} />
                </div>
                <div class="tm-set-row">
                  <span class="tm-switch-text">
                    <span class="tm-switch-title">{U.runAMissedRoutineLater}</span>
                    <span class="tm-switch-sub">
                      Off: a run missed while VS Code was closed (or the computer slept) is skipped. On: the newest missed run (up to 12 hours late) runs once when VS Code is open again.
                    </span>
                  </span>
                  <MSwitch checked={c().catchUpMissed} label={U.runAMissedRoutineLater} onChange={(v) => void teamsAct({ kind: 'saveCompany', company: { ...c(), catchUpMissed: v } })} />
                </div>
              </>
            )}
          </Show>
          <Show when={!teams.leader}>
            <div class="tm-small muted">Members run in another VS Code window: its clock runs the routines.</div>
          </Show>
        </div>
        <div class="tm-divider" />
        <div class="tm-list">
          <Show when={teams.routines.length} fallback={<div class="tm-empty">{U.noRoutinesYetARoutineIs}</div>}>
            <For each={teams.routines}>{(r) => <RoutineRow r={r} onEdit={() => setEditing(r)} onDelete={() => setDeleting(r)} />}</For>
          </Show>
        </div>
      </div>
      <button class="tm-fab" disabled={!teams.members.length} title={teams.members.length ? undefined : 'Add a member first'} onClick={() => setCreating(true)}>
        <Icon name="add" size={20} />
        <span>{U.newRoutine}</span>
      </button>
      <RoutineDialog open={creating() || !!editing()} existing={editing()} onClose={() => (setCreating(false), setEditing(null))} />
      <Dialog
        open={!!deleting()}
        onClose={() => setDeleting(null)}
        title={fmt(U.deleteTitle, { title: deleting()?.title ?? '' })}
        actions={
          <>
            <button class="text-btn" onClick={() => setDeleting(null)}>
              {U.cancel}
            </button>
            <button
              class="filled-btn"
              onClick={() => {
                const r = deleting();
                setDeleting(null);
                if (r) void teamsAct({ kind: 'deleteRoutine', id: r.id });
              }}
            >
              {U.delete}
            </button>
          </>
        }
      >
        <div class="tm-small">{U.itStopsForGoodItsPast}</div>
      </Dialog>
    </div>
  );
}

function RoutineRow(props: { r: Routine; onEdit: () => void; onDelete: () => void }) {
  let more: HTMLButtonElement | undefined;
  const [menu, setMenu] = createSignal(false);
  const m = () => memberView(props.r.memberId)?.member;
  const chat = () => (props.r.postTo ? teams.chats.find((c) => c.chat.id === props.r.postTo)?.chat : undefined);
  const next = () => (props.r.paused ? U.paused : props.r.nextRunAt <= 0 ? U.doneItRanOnce : fmt(U.nextTime, { time: whenText(props.r.nextRunAt) }));
  const last = () => (lastOf(props.r) ? fmt(U.lastWhat, { what: lastOf(props.r) }) : null);
  const runNow = async () => {
    setMenu(false);
    const res = await teamsAct({ kind: 'runRoutine', id: props.r.id });
    if (res.ok) showToast(fmt(U.nameIsOnIt, { name: m()?.name ?? '' }), 'success');
    else showToast(fmt(U.couldntRunItError, { error: res.error ?? '' }), 'error');
  };
  return (
    <div class="tm-row">
      <Show when={m()}>{(mm) => <MemberFace look={mm().look} name={mm().name} size={36} />}</Show>
      <span class="tm-row-text">
        <span class="tm-row-title">{props.r.title}</span>
        <span class="tm-row-sub wrap">{[sentence(props.r.schedule), m()?.name].filter(Boolean).join(' · ')}</span>
        <span class="tm-row-sub wrap">{[next(), last()].filter(Boolean).join(' · ')}</span>
      </span>
      <MSwitch checked={!props.r.paused} label={props.r.title} onChange={(on) => void teamsAct({ kind: 'setRoutinePaused', id: props.r.id, paused: !on })} />
      <IconButton icon="more_vert" title={U.more} ref={(el) => (more = el)} onClick={() => setMenu(true)} />
      <DropdownMenu
        anchor={() => more}
        open={menu()}
        onClose={() => setMenu(false)}
        align="end"
        items={[
          { label: U.runNow, icon: 'play_arrow', onClick: () => void runNow() },
          { label: U.edit, icon: 'edit', onClick: () => (setMenu(false), props.onEdit()) },
          ...(chat() ? [{ label: chat()!.title, icon: 'forum' as const, onClick: () => (setMenu(false), pushTeams({ kind: 'chat', id: chat()!.id })) }] : []),
          { label: U.delete, icon: 'delete', onClick: () => (setMenu(false), props.onDelete()) },
        ]}
      />
    </div>
  );
}

type Kind = 'daily' | 'weekdays' | 'weekly' | 'every' | 'once';

/** New / edit: member, name, what to do, when, where results go, show as a message. */
function RoutineDialog(props: { open: boolean; existing: Routine | null; onClose: () => void }) {
  const [memberId, setMemberId] = createSignal('');
  const [title, setTitle] = createSignal('');
  const [instructions, setInstructions] = createSignal('');
  const [kind, setKind] = createSignal<Kind>('daily');
  const [time, setTime] = createSignal('09:00');
  const [days, setDays] = createSignal<Set<number>>(new Set([1]));
  const [hours, setHours] = createSignal('3');
  const [date, setDate] = createSignal('');
  const [postTo, setPostTo] = createSignal<string | null>(null);
  const [notify, setNotify] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  createEffect(
    on(
      () => props.open,
      (o) => {
        if (!o) return;
        const r = props.existing;
        const s = r ? RS.parse(r.schedule) : null;
        setMemberId(r?.memberId ?? teams.members[0]?.member.id ?? '');
        setTitle(r?.title ?? '');
        setInstructions(r?.instructions ?? '');
        setKind(s?.kind ?? 'daily');
        setTime(s && 'minute' in s ? RS.hhmm(s.minute) : s?.kind === 'once' ? RS.format(s).split(' ')[2] : '09:00');
        setDays(s?.kind === 'weekly' ? new Set(s.days) : new Set([1]));
        setHours(String(s?.kind === 'every' ? s.hours : 3));
        setDate(s?.kind === 'once' ? RS.format(s).split(' ')[1] : RS.ymd(new Date(Date.now() + 86_400_000)));
        setPostTo(r?.postTo ?? null);
        setNotify(r?.notify ?? false);
        setError(null);
      },
    ),
  );
  const spec = () => {
    switch (kind()) {
      case 'weekdays':
        return `weekdays ${time()}`;
      case 'weekly':
        return `weekly ${RS.DAY_KEYS.filter(([, n]) => days().has(n))
          .map(([k]) => k)
          .join(',')} ${time()}`;
      case 'every':
        return `every ${hours()}h`;
      case 'once':
        return `once ${date()} ${time()}`;
      default:
        return `daily ${time()}`;
    }
  };
  const valid = () => !!memberId() && !!instructions().trim() && !!RS.parse(spec());
  // its chats for results: the member's routines chat, or a group / team chat it is in (not side chats)
  const chats = () => teams.chats.map((c) => c.chat).filter((c) => c.memberIds.includes(memberId()) && c.kind !== 'side' && !c.title.startsWith('⏰'));
  const ownChat = () => postTo() === null || !!teams.chats.find((c) => c.chat.id === postTo())?.chat.title.startsWith('⏰');
  const name = () => memberView(memberId())?.member.name ?? '';
  const save = async () => {
    if (!valid()) return setError(!instructions().trim() ? 'Say what to do' : 'When should it run?');
    const r = props.existing;
    // the member's routines chat is made by the host (null = that one)
    const to = ownChat() ? null : postTo();
    const res = r
      ? await teamsAct({ kind: 'updateRoutine', routine: { ...r, memberId: memberId(), title: title().trim() || r.title, schedule: spec(), instructions: instructions().trim(), postTo: to ?? (r.memberId === memberId() && ownChat() ? r.postTo : null), notify: notify() } })
      : await teamsAct({ kind: 'createRoutine', draft: { memberId: memberId(), title: title(), schedule: spec(), instructions: instructions(), postTo: to, notify: notify() } });
    if (!res.ok) return setError(res.error ?? 'Could not save it');
    props.onClose();
  };
  // (on is read inside the JSX: chips made in a <For> stay live)
  const chip = (on: () => boolean, label: string, click: () => void) => (
    <button class="control-chip" classList={{ on: on() }} onClick={click}>
      {label}
    </button>
  );
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={props.existing ? U.editRoutine : U.newRoutine}
      actions={
        <>
          <button class="text-btn" onClick={props.onClose}>
            {U.cancel}
          </button>
          <button class="filled-btn" disabled={!valid()} onClick={() => void save()}>
            {U.save}
          </button>
        </>
      }
    >
      <div class="tm-dialog-form">
        <Show when={error()}>
          <div class="tm-error">{error()}</div>
        </Show>
        <div class="tm-set-sub">{U.member}</div>
        <div class="tm-chip-row wrap">
          <For each={teams.members}>{(v) => chip(() => memberId() === v.member.id, v.member.name, () => (setMemberId(v.member.id), setPostTo(null)))}</For>
        </div>
        <label class="tm-field">
          <span class="tm-field-label">{U.name}</span>
          <input class="tm-input" value={title()} onInput={(e) => setTitle(e.currentTarget.value)} />
        </label>
        <label class="tm-field">
          <span class="tm-field-label">{U.whatToDoEachTime}</span>
          <textarea class="tm-input tm-area" rows={3} value={instructions()} onInput={(e) => setInstructions(e.currentTarget.value)} />
        </label>
        <div class="tm-set-sub">{U.whenText}</div>
        <div class="tm-chip-row wrap">
          {(
            [
              ['daily', U.everyDay],
              ['weekdays', U.weekdays],
              ['weekly', U.weekly],
              ['every', U.everyFewHours],
              ['once', U.once],
            ] as [Kind, string][]
          ).map(([k, label]) => chip(() => kind() === k, label, () => setKind(k)))}
        </div>
        <Show when={kind() === 'weekly'}>
          <div class="tm-chip-row wrap">
            <For each={RS.DAY_KEYS}>
              {([, d]) =>
                chip(() => days().has(d), dayName(d), () => {
                  const s = new Set(days());
                  if (s.has(d) && s.size > 1) s.delete(d);
                  else s.add(d);
                  setDays(s);
                })
              }
            </For>
          </div>
        </Show>
        <Show
          when={kind() !== 'every'}
          fallback={
            <label class="tm-field">
              <span class="tm-field-label">{U.everyHowManyHours}</span>
              <input class="tm-input" inputMode="numeric" value={hours()} onInput={(e) => setHours(e.currentTarget.value.replace(/\D/g, '').slice(0, 2))} />
            </label>
          }
        >
          <div class="tm-field-pair">
            <Show when={kind() === 'once'}>
              <label class="tm-field">
                <span class="tm-field-label">{U.dateYyyyMmDd}</span>
                <input class="tm-input" type="date" value={date()} onInput={(e) => setDate(e.currentTarget.value)} />
              </label>
            </Show>
            <label class="tm-field">
              <span class="tm-field-label">{U.timeHhMm}</span>
              <input class="tm-input" type="time" value={time()} onInput={(e) => setTime(e.currentTarget.value)} />
            </label>
          </div>
        </Show>
        <div class="tm-set-sub">{U.postResultsIn}</div>
        <div class="tm-chip-row wrap">
          {chip(ownChat, fmt(U.nameSRoutinesChat, { name: name() }), () => setPostTo(null))}
          <For each={chats()}>{(c) => chip(() => postTo() === c.id, c.title, () => setPostTo(c.id))}</For>
        </div>
        <div class="tm-set-row">
          <span class="tm-switch-text">
            <span class="tm-switch-title">Show as a message</span>
            <span class="tm-switch-sub">Each result is a message the pet tells you about; otherwise it only shows as unread.</span>
          </span>
          <MSwitch checked={notify()} label="Show as a message" onChange={setNotify} />
        </div>
      </div>
    </Dialog>
  );
}
