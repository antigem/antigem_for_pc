// Port of ui/chat/PromptNavigator.kt: the Prompts chip in the chat's chip row (click: the list of the user's prompts;
// right-click or long press: the previous / next arrows over the chat) and the list itself. A pick jumps the chat to
// that prompt and turns the arrows on; the feed (Feed.tsx) does the jumping and draws the arrows.
import { createEffect, createMemo, createSignal, For, on, onCleanup, Show } from 'solid-js';
import { state } from '../state/store';
import { Dialog, Icon } from '../ui/primitives';
import { jumpToMessage, msgOf, promptIds, promptListOpen, promptPosition, setPromptArrowsOn, setPromptListOpen } from './Feed';
import '../styles/promptnav.css';

const LONG_PRESS_MS = 500;

/** The Prompts chip (last in the chip row): shown while the chat has prompts. */
export function PromptsChip() {
  let timer: number | undefined;
  let long = false;
  const arrows = () => {
    long = true;
    setPromptArrowsOn(true);
  };
  onCleanup(() => clearTimeout(timer));
  return (
    <Show when={promptIds().length > 0}>
      <button
        class="control-chip"
        title="Your prompts (right-click: previous / next arrows)"
        aria-haspopup="dialog"
        onPointerDown={() => {
          long = false;
          clearTimeout(timer);
          timer = window.setTimeout(arrows, LONG_PRESS_MS);
        }}
        onPointerUp={() => clearTimeout(timer)}
        onPointerLeave={() => clearTimeout(timer)}
        onContextMenu={(e) => {
          e.preventDefault();
          clearTimeout(timer);
          arrows();
        }}
        onClick={() => {
          if (long) return;
          setPromptListOpen(true);
        }}
      >
        <Icon name="format_list_numbered" size={13} />
        <span>Prompts</span>
      </button>
    </Show>
  );
}

const sameDay = (a: Date, b: Date) => a.toDateString() === b.toDateString();
function timeOf(at: number): string {
  if (!at) return '';
  const d = new Date(at);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  return sameDay(d, new Date()) ? time : `${d.toLocaleDateString([], { month: 'short', day: 'numeric' })}, ${time}`;
}

/** The list of the user's prompts (made when it opens, from the messages in memory): a pick jumps there. */
export function PromptListDialog() {
  // another chat: the list and the arrows close
  createEffect(
    on(
      () => state.chat.conversationId,
      () => {
        setPromptListOpen(false);
        setPromptArrowsOn(false);
      },
      { defer: true },
    ),
  );
  const [current, setCurrent] = createSignal(0);
  const [cursor, setCursor] = createSignal(0);
  const entries = createMemo(() => {
    if (!promptListOpen()) return [];
    return promptIds().map((id, i) => {
      const m = msgOf(id);
      // only the start is shown: a long pasted prompt is never scanned whole
      const text = (m?.content ?? '').slice(0, 300).trim().replace(/\s+/g, ' ') || (m?.attachments.length ? '📎 Attachment' : '');
      return { id, number: i + 1, text, time: timeOf(m?.createdAt ?? 0) };
    });
  });
  const rowEls: HTMLElement[] = [];
  createEffect(
    on(promptListOpen, (open) => {
      if (!open) return;
      const c = promptPosition().current;
      setCurrent(c);
      setCursor(Math.max(0, c - 1));
      // the prompt being read in view
      requestAnimationFrame(() => rowEls[Math.max(0, c - 1)]?.scrollIntoView({ block: 'center' }));
    }),
  );
  const pick = (id: string) => {
    setPromptListOpen(false);
    jumpToMessage(id);
    setPromptArrowsOn(true);
  };
  const onKey = (e: KeyboardEvent) => {
    const n = entries().length;
    if (!n) return;
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      const i = Math.max(0, Math.min(n - 1, cursor() + (e.key === 'ArrowDown' ? 1 : -1)));
      setCursor(i);
      rowEls[i]?.scrollIntoView({ block: 'nearest' });
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const en = entries()[cursor()];
      if (en) pick(en.id);
    }
  };
  return (
    <Dialog
      open={promptListOpen()}
      onClose={() => setPromptListOpen(false)}
      title={
        <span class="pl-title">
          Your prompts <span class="pl-count">{entries().length}</span>
        </span>
      }
      icon={<Icon name="format_list_numbered" size={20} color="var(--primary)" />}
      width={460}
    >
      <div class="pl-list" role="listbox" aria-label="Your prompts" tabIndex={0} onKeyDown={onKey} ref={(el) => requestAnimationFrame(() => el.focus())}>
        <For each={entries()}>
          {(e, i) => (
            <div
              ref={(el) => (rowEls[i()] = el)}
              class="pl-row"
              classList={{ current: e.number === current(), cursor: cursor() === i() }}
              role="option"
              aria-selected={e.number === current()}
              onPointerMove={() => cursor() !== i() && setCursor(i())}
              onClick={() => pick(e.id)}
            >
              <span class="pl-num">{e.number}</span>
              <span class="pl-text">
                <span class="pl-line">{e.text}</span>
                <Show when={e.time}>
                  <span class="pl-time">{e.time}</span>
                </Show>
              </span>
            </div>
          )}
        </For>
      </div>
    </Dialog>
  );
}
