// The pet's glance (long-press / right-click on the pet): port of the app's ui/components/pet/PetGlance.kt and the
// pet parts of data/attention/AgentNotifier.kt (glanceChats, bestChatToOpen, describe). The chats that need the user or
// work right now, without opening them: chips switch between chats (waiting ones first); the selected one shows its
// status, its step and what it waits for, with Approve / Deny or a simple question's answers, Open chat and Stop. The
// pet's own menu stays underneath. Built from the host's attention feed: nothing is read or polled for it.
import { createMemo, createRoot, createSignal, For, onCleanup, Show } from 'solid-js';
import type { AttentionChatView, AttentionItemView } from '@shared/protocol';
import { attentionChats, state } from '../state/store';
import { agentLabel } from '../util/format';
import { fmt, T } from '../pets/texts';

const A = T.attention;

/** A chat of the feed with the title the chat list shows. */
export interface GlanceChat {
  chat: AttentionChatView;
  title: string;
}

/** The feed's chats that are in the chat list (a Jarvis chat, or one not listed, is not the pet's business). */
export const titledChats = createRoot(() =>
  createMemo(
  () => {
    const titles = new Map(state.conversations.map((c) => [c.id, c.title] as const));
    return attentionChats()
      .map((chat) => ({ chat, title: titles.get(chat.id)?.trim() ?? '' }))
      .filter((g) => g.title);
  },
  undefined,
  // a new list only when something the pet shows changed
  { equals: (a, b) => a.length === b.length && a.every((x, i) => x.chat === b[i].chat && x.title === b[i].title) },
  ),
);

/**
 * The chats the glance shows: waiting for the user (longest first), working (newest first), then finished in the last
 * half hour (newest first); at most [max].
 */
export function glanceChats(list: GlanceChat[], max = 6): GlanceChat[] {
  const recent = Date.now() - 30 * 60_000;
  const rank = (c: AttentionChatView) => (c.waiting.length ? 0 : c.state === 'working' ? 1 : 2);
  const key = (c: AttentionChatView) => (rank(c) === 0 ? Math.min(...c.waiting.map((w) => w.since)) : rank(c) === 1 ? -c.started : -c.ended);
  return list
    .filter(({ chat: c }) => c.waiting.length || c.state === 'working' || ((c.state === 'done' || c.state === 'error') && c.ended >= recent))
    .sort((a, b) => rank(a.chat) - rank(b.chat) || key(a.chat) - key(b.chat))
    .slice(0, max);
}

/** The chat a double-click on the pet opens: the one waiting for the user the longest; null: none. */
export function bestChatToOpen(list: GlanceChat[]): GlanceChat | null {
  const waiting = list.filter((g) => g.chat.waiting.length);
  if (!waiting.length) return null;
  return waiting.reduce((a, b) => (Math.min(...a.chat.waiting.map((w) => w.since)) <= Math.min(...b.chat.waiting.map((w) => w.since)) ? a : b));
}

const COMMAND_TOOLS = new Set(['Bash', 'bash', 'shell', 'run_command', 'item/commandExecution/requestApproval', 'execCommandApproval']);
const EDIT_TOOLS = new Set(['Edit', 'Write', 'MultiEdit', 'NotebookEdit', 'edit', 'write', 'patch', 'item/fileChange/requestApproval', 'applyPatchApproval']);

/** One line: what the chat waits for (AgentNotifier.describe). */
export function describe(item: AttentionItemView): string {
  const N = A.notifier;
  if (item.kind === 'question') return item.text.trim() ? fmt(N.asksValue, { value: item.text }) : N.asksAQuestion;
  if (item.kind === 'plan') return N.planReady;
  const t = item.text;
  if (COMMAND_TOOLS.has(item.tool) && t.trim()) return fmt(N.wantsToRunValue, { value: t });
  if (EDIT_TOOLS.has(item.tool)) return t.trim() ? fmt(N.wantsToEditValue, { value: t }) : N.wantsToEditFiles;
  return t.trim() ? fmt(N.wantsToUseValue, { value: t }) : N.wantsYourApproval;
}

/** A short time: "40s", "12m", "2h 5m". */
function ago(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  return `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
}

function statusLine(c: AttentionChatView, now: number): string {
  const G = A.glance;
  if (c.waiting.length) return fmt(G.waitingForYouValue, { value: ago(now - Math.min(...c.waiting.map((w) => w.since))) });
  if (c.state === 'working') return fmt(G.workingValue, { value: ago(now - c.started) });
  if (c.state === 'error') return A.notifier.stoppedWithError;
  if (c.state === 'stopped') return G.stopped;
  return fmt(G.finishedAgoValue, { value: ago(now - c.ended) });
}

/** What it does now, in words ("Running: npm test", "Editing App.kt"); null when there is nothing to say. */
function stepLine(s: { kind: string; text: string } | null): string | null {
  const t = s?.text.trim();
  if (!s || !t) return null;
  const G = A.glance;
  switch (s.kind) {
    case 'run':
      return fmt(G.stepRun, { value: t });
    case 'read':
      return fmt(G.stepRead, { value: t });
    case 'edit':
      return fmt(G.stepEdit, { value: t });
    case 'search':
      return fmt(G.stepSearch, { value: t });
    case 'web':
      return fmt(G.stepWeb, { value: t });
    case 'agent':
      return fmt(G.stepAgent, { value: t });
    case 'plan':
      return t;
    default:
      return fmt(G.stepTool, { value: t });
  }
}

const dotClass = (c: AttentionChatView) => (c.waiting.length ? 'waiting' : c.state === 'working' ? 'working' : c.state === 'error' ? 'failed' : 'done');

/**
 * The glance card above the pet's menu. [onTouch]: the user did something here (keeps it open); [onAnswer] /
 * [onOpen] / [onStop] act on the selected chat.
 */
export function PetGlanceCard(props: {
  list: GlanceChat[];
  onTouch: () => void;
  onAnswer: (c: AttentionChatView, item: AttentionItemView, action: 'approve' | 'deny' | 'answer', answer?: string) => void;
  onOpen: (c: AttentionChatView) => void;
  onStop: (c: AttentionChatView) => void;
}) {
  const [selectedId, setSelectedId] = createSignal<string | null>(null);
  const selected = () => props.list.find((g) => g.chat.id === selectedId()) ?? props.list[0];
  // "2m" labels move on while it is open (a tick every 15 s, only then)
  const [now, setNow] = createSignal(Date.now());
  const tick = window.setInterval(() => setNow(Date.now()), 15_000);
  onCleanup(() => clearInterval(tick));
  const item = () => selected()?.chat.waiting[0];
  const yesNo = (i: AttentionItemView) => i.kind === 'approval' || i.kind === 'plan';
  const N = A.notifier;
  return (
    <Show when={selected()}>
      {(g) => {
        const c = () => g().chat;
        return (
          <div class="pet-glance" onPointerDown={props.onTouch}>
            <Show when={props.list.length > 1}>
              <div class="pet-glance-chips">
                <For each={props.list}>
                  {(x) => (
                    <button
                      class="pet-glance-chip"
                      classList={{ on: x.chat.id === c().id }}
                      onClick={(e) => {
                        e.stopPropagation();
                        props.onTouch();
                        setSelectedId(x.chat.id);
                      }}
                    >
                      <span class={`pet-glance-dot ${dotClass(x.chat)}`} />
                      <span class="pet-glance-chip-title">{x.title}</span>
                    </button>
                  )}
                </For>
              </div>
            </Show>
            <div class="pet-glance-head">
              <span class="pet-glance-title">{g().title}</span>
              <span class="pet-glance-agent">{agentLabel(c().agent)}</span>
            </div>
            <div class="pet-glance-status">
              <span class={`pet-glance-dot big ${dotClass(c())}`} />
              <span>{statusLine(c(), now())}</span>
            </div>
            <Show
              when={item()}
              fallback={
                <Show when={c().state === 'working' ? stepLine(c().step) : c().state === 'error' ? c().error.trim() : c().final.trim()}>
                  {(t) => <div class="pet-glance-text muted" classList={{ three: c().state !== 'working' }}>{t()}</div>}
                </Show>
              }
            >
              {(i) => (
                <>
                  <div class="pet-glance-what">{describe(i())}</div>
                  <Show when={i().detail.trim() && i().detail !== i().text}>
                    <div class="pet-glance-text muted">{i().detail}</div>
                  </Show>
                  <Show when={c().waiting.length > 1}>
                    <div class="pet-glance-more">{`+${c().waiting.length - 1} more waiting`}</div>
                  </Show>
                  <Show when={i().answerable} fallback={<div class="pet-glance-more">Answer it in the chat (Open chat).</div>}>
                    <div class="pet-glance-answers">
                      <Show
                        when={yesNo(i())}
                        fallback={
                          <For each={i().options.slice(0, 3)}>
                            {(o) => (
                              <button class="pet-pill solid" onClick={(e) => (e.stopPropagation(), props.onAnswer(c(), i(), 'answer', o))}>
                                {o}
                              </button>
                            )}
                          </For>
                        }
                      >
                        <button class="pet-pill soft" onClick={(e) => (e.stopPropagation(), props.onAnswer(c(), i(), 'deny'))}>
                          {i().kind === 'plan' ? A.agentNotifier.keepPlanning : N.deny}
                        </button>
                        <button class="pet-pill solid" onClick={(e) => (e.stopPropagation(), props.onAnswer(c(), i(), 'approve'))}>
                          {N.approve}
                        </button>
                      </Show>
                    </div>
                  </Show>
                </>
              )}
            </Show>
            <div class="pet-glance-foot">
              <button class="pet-pill ghost" onClick={(e) => (e.stopPropagation(), props.onOpen(c()))}>
                💬 {A.pet.openChat}
              </button>
              <span class="pet-glance-spacer" />
              <Show when={c().state === 'working' && !c().waiting.length}>
                <button class="pet-pill ghost danger" onClick={(e) => (e.stopPropagation(), props.onStop(c()))}>
                  ■ {A.glance.stop}
                </button>
              </Show>
            </div>
          </div>
        );
      }}
    </Show>
  );
}
