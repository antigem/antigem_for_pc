// Needs-you items: port of the app's ui/teams/NeedsUi.kt NeedRow. Step 8.4 shows the growth kinds where they belong (a
// lead's team rule suggestion on the team page, a lesson waiting on the member's Growth tab) and task questions; step
// 8.5 adds the Needs-you strip and sheet with every kind (approvals, setup, budget, routines).
import { createSignal, For, Show } from 'solid-js';
import type { NeedRow } from '@shared/teams';
import { MemberFace } from './MemberFace';
import { memberView, teams, teamsAct } from './state';
import { fmt, T } from './texts';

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
    createdAt: n.createdAt,
  };
}

/** The open items of these kinds (optionally of one team or member). */
export const openNeeds = (match: (i: NeedItem) => boolean): NeedItem[] => teams.needItems.map(needItem).filter(match);

export function NeedRowView(props: { item: NeedItem }) {
  const it = () => props.item;
  const m = () => memberView(it().memberId)?.member;
  const [text, setText] = createSignal('');
  // rules and lessons: Edit swaps the text for a field with the same words
  const [editing, setEditing] = createSignal(false);
  const title = () => {
    const name = m()?.name;
    switch (it().kind) {
      case 'question':
        return fmt(N.nameAsks, { name: name ?? N.aMember });
      case 'rule':
        return fmt(N.nameSuggestsATeamRule, { name: name ?? 'A lead' });
      case 'lesson':
        return fmt(N.nameWantsToKeepALesson, { name: name ?? N.aMember });
      default:
        return N.needsYou;
    }
  };
  const answerQuestion = (answer: string) => {
    if (it().taskId) void teamsAct({ kind: 'answerTask', id: it().taskId!, answer });
  };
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
      <Show when={it().kind === 'question'}>
        <Show when={it().options.length}>
          <div class="tm-chip-row wrap">
            <For each={it().options}>{(o) => <button class="tm-outline-btn tm-inline" onClick={() => answerQuestion(o)}>{o}</button>}</For>
          </div>
        </Show>
        <textarea class="tm-input tm-area" rows={2} placeholder={N.yourAnswer} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
        <button class="text-btn" disabled={!text().trim() || !it().taskId} onClick={() => (answerQuestion(text().trim()), setText(''))}>
          {N.send}
        </button>
      </Show>
      <Show when={it().kind === 'rule' || it().kind === 'lesson'}>
        <Show when={editing()}>
          <textarea class="tm-input tm-area" rows={2} value={text()} onInput={(e) => setText(e.currentTarget.value)} />
        </Show>
        <div class="tm-chip-row wrap">
          <button
            class="tm-outline-btn tm-inline"
            onClick={() => {
              const edited = editing() && text().trim() ? text().trim() : null;
              void teamsAct(it().kind === 'rule' ? { kind: 'answerRule', needId: it().id, accept: true, text: edited } : { kind: 'answerLesson', needId: it().id, keep: true, text: edited });
            }}
          >
            {it().kind === 'rule' ? N.accept : N.keep}
          </button>
          <Show when={!editing()}>
            <button class="tm-outline-btn tm-inline" onClick={() => (setText(it().text), setEditing(true))}>
              {N.edit}
            </button>
          </Show>
          <button
            class="tm-outline-btn tm-inline"
            onClick={() => void teamsAct(it().kind === 'rule' ? { kind: 'answerRule', needId: it().id, accept: false } : { kind: 'answerLesson', needId: it().id, keep: false })}
          >
            {it().kind === 'rule' ? N.no : N.dontKeep}
          </button>
        </div>
      </Show>
    </div>
  );
}
