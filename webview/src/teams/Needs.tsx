// Needs you: port of the app's ui/teams/NeedsUi.kt. The strip on the Teams page (only when something waits), the sheet
// with every item (approvals, questions, setup, the daily budget, team rule suggestions, lessons, routines), and one row
// per item: who, what, why, and the user's answer, which goes back where the item came from (TeamCore → safety/needs.ts).
// Growth's kinds also show where they belong (a lead's rule on the team page's Notes, a lesson on the member's Growth tab).
import { createSignal, For, Show } from 'solid-js';
import type { NeedRow } from '@shared/teams';
import { Dialog } from '../ui/primitives';
import { MemberFace } from './MemberFace';
import { memberView, needsSheet, setNeedsSheet, teams, teamsAct, teamsOpen } from './state';
import { fmt, plural, T } from './texts';

const N = T.needsUi;

/** A Needs-you item with its payload read (the app's TeamNeeds.Item). */
export interface NeedItem {
  id: string;
  kind: string;
  memberId: string | null;
  taskId: string | null;
  chatId: string | null;
  itemId: string;
  text: string;
  tool: string;
  why: string;
  options: string[];
  /** Approvals: the command / diff to look at. */
  detail: string | null;
  level: number;
  createdAt: number;
}

export function needItem(n: NeedRow): NeedItem {
  let p: Record<string, unknown> = {};
  try {
    p = JSON.parse(n.payload) as Record<string, unknown>;
  } catch {
    /* an old or hand-edited row: its text only */
  }
  const s = (v: unknown) => (typeof v === 'string' ? v : '');
  return {
    id: n.id,
    kind: n.kind,
    memberId: n.memberId ?? null,
    taskId: n.taskId ?? null,
    chatId: n.chatId ?? null,
    itemId: s(p.item),
    text: s(p.text),
    tool: s(p.tool),
    why: s(p.why),
    options: Array.isArray(p.options) ? p.options.filter((o): o is string => typeof o === 'string') : [],
    detail: s(p.detail) || null,
    level: n.level,
    createdAt: n.createdAt,
  };
}

/** The open items of these kinds (optionally of one team or member). */
export const openNeeds = (match: (i: NeedItem) => boolean): NeedItem[] => teams.needItems.map(needItem).filter(match);

const answer = (it: NeedItem, action: string, text?: string | null) => void teamsAct({ kind: 'answerNeed', needId: it.id, action, text: text ?? null });

/** The Needs-you strip: only when something waits on the user (docs/teams/08-ui.md, no status cards otherwise). */
export function NeedsStrip() {
  const items = () => teams.needItems.map(needItem);
  const first = () => items()[0];
  const name = () => memberView(first()?.memberId)?.member.name ?? N.teams;
  return (
    <Show when={first()}>
      {(f) => (
        <button class="tm-needs-strip" onClick={() => setNeedsSheet(true)}>
          <span class="tm-needs-strip-text">
            {items().length === 1 ? fmt(N.needsYouNameValue, { name: name(), value: f().text.slice(0, 60) }) : fmt(N.needsYouItemscountThingsAreWaiting, { itemsCount: items().length })}
          </span>
          <span class="tm-needs-strip-open">{N.open}</span>
        </button>
      )}
    </Show>
  );
}

/** Every waiting item: who, what, why, and the user's answer. */
export function NeedsSheet() {
  const items = () => teams.needItems.map(needItem);
  return (
    <Dialog
      open={needsSheet() && teamsOpen()}
      onClose={() => setNeedsSheet(false)}
      title={N.needsYou}
      width={520}
      actions={
        <button class="text-btn" onClick={() => setNeedsSheet(false)}>
          {N.close}
        </button>
      }
    >
      <Show when={items().length} fallback={<div class="tm-small muted">{N.nothingIsWaitingOnYou}</div>}>
        <div class="tm-needs-list">
          <For each={items()}>{(i) => <NeedRowView item={i} />}</For>
        </div>
      </Show>
    </Dialog>
  );
}

export function NeedRowView(props: { item: NeedItem }) {
  const it = () => props.item;
  const m = () => memberView(it().memberId)?.member;
  const who = () => m()?.name ?? N.aMember;
  const [text, setText] = createSignal('');
  // rules and lessons: Edit swaps the text for a field with the same words
  const [editing, setEditing] = createSignal(false);
  const title = () => {
    switch (it().kind) {
      case 'approval':
        return fmt(N.valueWantsToRun, { value: who() });
      case 'question':
        return fmt(N.nameAsks, { name: who() });
      case 'budget':
        return N.dailyBudgetUsed;
      case 'rule':
        return fmt(N.nameSuggestsATeamRule, { name: m()?.name ?? 'A lead' });
      case 'lesson':
        return fmt(N.nameWantsToKeepALesson, { name: who() });
      case 'routine':
        return fmt(N.nameSuggestsARoutine, { name: who() });
      default:
        return N.setup;
    }
  };
  const btn = (label: string, onClick: () => void) => (
    <button class="tm-outline-btn tm-inline" onClick={onClick}>
      {label}
    </button>
  );
  return (
    <div class="tm-need">
      <div class="tm-need-head">
        <Show when={m()}>{(mm) => <MemberFace look={mm().look} name={mm().name} size={30} />}</Show>
        <div class="tm-row-text">
          <span class="tm-need-title">{title()}</span>
          <Show when={it().why.trim()}>
            <span class="tm-row-sub wrap">{it().why}</span>
          </Show>
        </div>
      </div>
      <Show when={!editing()}>
        <div class="tm-task-text tm-need-text">{it().text}</div>
      </Show>
      <Show when={it().kind === 'approval'}>
        <Show when={it().detail && it().detail !== it().text}>
          <pre class="tm-need-detail">{it().detail}</pre>
        </Show>
        <div class="tm-chip-row wrap">
          {btn(N.allowOnce, () => answer(it(), 'approve'))}
          {btn(fmt(N.alwaysForValue, { value: m()?.name ?? 'this member' }), () => answer(it(), 'always'))}
          {btn(N.deny, () => answer(it(), 'deny'))}
        </div>
      </Show>
      <Show when={it().kind === 'question'}>
        <Show when={it().options.length}>
          <div class="tm-chip-row wrap">
            <For each={it().options}>{(o) => btn(o, () => answer(it(), o, o))}</For>
          </div>
        </Show>
        <textarea class="tm-input tm-area" rows={2} placeholder={N.yourAnswer} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
        <button class="text-btn" disabled={!text().trim()} onClick={() => (answer(it(), 'answer', text().trim()), setText(''))}>
          {N.send}
        </button>
      </Show>
      <Show when={it().kind === 'setup'}>
        <div class="tm-chip-row wrap">
          {btn(N.addThem, () => answer(it(), 'allow'))}
          {btn(N.notNow, () => answer(it(), 'decline'))}
        </div>
      </Show>
      {/* a lead's team rule (Edit changes the words before it lands in TEAM.md) / a lesson the user sees first */}
      <Show when={it().kind === 'rule' || it().kind === 'lesson'}>
        <Show when={editing()}>
          <textarea class="tm-input tm-area" rows={2} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
        </Show>
        <div class="tm-chip-row wrap">
          {btn(it().kind === 'rule' ? N.accept : N.keep, () => answer(it(), 'accept', editing() && text().trim() ? text().trim() : null))}
          <Show when={!editing()}>{btn(N.edit, () => (setText(it().text), setEditing(true)))}</Show>
          {btn(it().kind === 'rule' ? N.no : N.dontKeep, () => answer(it(), 'no'))}
        </div>
      </Show>
      {/* a member's routine suggestion: it exists only after Accept */}
      <Show when={it().kind === 'routine'}>
        <div class="tm-chip-row wrap">
          {btn(N.accept, () => answer(it(), 'accept'))}
          {btn(N.no, () => answer(it(), 'no'))}
        </div>
      </Show>
      <Show when={it().kind === 'budget'}>
        <div class="tm-chip-row wrap">
          {btn(N.noLimitToday, () => answer(it(), 'raise'))}
          {btn(N.waitUntilTomorrow, () => answer(it(), 'wait'))}
        </div>
      </Show>
    </div>
  );
}

/** "Teams · 2 need you" for the pet's glance (null while nothing waits). */
export function needsLine(): string | null {
  const n = teams.needItems.length;
  return n ? `${N.teams} · ${plural(T.teamCore.countNeedYou, n)}` : null;
}
