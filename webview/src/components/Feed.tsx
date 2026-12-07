// The chat feed of ui/chat/ChatScreen.kt: the LazyColumn of feed items, the working row, auto-follow while the
// agent works, the floating scroll button, and the empty / loading / error states.
import { batch, createEffect, createMemo, createRoot, createSignal, For, Match, on, onCleanup, onMount, Show, Switch } from 'solid-js';
import type { ChatMessage } from '@shared/model';
import { agentStatus, awaitingReply, enabledAgents, messages, pickAgent, send, setAwaitingReply, setComposerInsert, state } from '../state/store';
import { AssistantMessage, SummaryCard, UserBubble, WaveDivider } from './Messages';
import { WorkingSpinner } from './WorkingSpinner';
import { AgentSetupPrompt as SetupCard, notInstalledText } from './AgentSetup';
import { JarvisChatWelcome, JarvisEventCard } from './JarvisCommand';
import { jarvisDraft } from '../state/jarvis';
import { agentNeed, cancelSignIn, installAgent, openSetupPage, reopenSignIn, signInAgent } from '../state/agentSetup';
import { AgentMark, AgentPicker } from './AgentStatus';
import { Fade, Icon } from '../ui/primitives';
import { fontScale } from '../theme';
import { agentAccent, agentLabel, dayKey, dayLabel, shortModelName, stateColor } from '../util/format';
import { TeamMemberPickerRow } from '../teams/MemberStrip';
import { callItems, VoiceCallMarker, type CallItem } from '../voice/Transcript';

/** The top bar draws its bottom line when the chat is scrolled under it. */
export const [feedScrolled, setFeedScrolled] = createSignal(false);

const WINDOW = 60;
const GAP_DIVIDER_MS = 60 * 60 * 1000;
const scrollCache = new Map<string, { top: number; atBottom: boolean }>();

const msgOf = (id: string): ChatMessage | undefined => messages[id] ?? state.chat.pending.find((m) => m.id === id);

const { feedIds, lastMsg, isRunning, promptIds } = createRoot(() => {
  /** Every message id the feed shows: the host's order, then prompts sent from here that it has not listed yet. */
  const feedIds = createMemo(() => [...state.chat.order, ...state.chat.pending.map((m) => m.id)]);
  const lastMsg = createMemo(() => {
    const ids = feedIds();
    return ids.length ? msgOf(ids[ids.length - 1]) : undefined;
  });
  // a prompt was sent and the agent has not answered yet: the working row stays up through the host's first patches
  // (which can briefly list the prompt before the reply or the streaming flag), so it never blinks out and back
  createEffect(() => {
    if (!awaitingReply()) return;
    const last = lastMsg();
    if (state.chat.isStreaming || last?.role === 'ASSISTANT' || state.chat.error) setAwaitingReply(false);
  });
  /** The agent works (or a prompt from here is on its way). */
  const isRunning = createMemo(
    () => state.chat.isStreaming || !!lastMsg()?.isStreaming || state.chat.pending.length > 0 || awaitingReply(),
  );
  /** The user's prompts among them, oldest first (the Prompts chip and arrows). */
  const promptIds = createMemo(() => feedIds().filter((id) => msgOf(id)?.role === 'USER'));
  return { feedIds, lastMsg, isRunning, promptIds };
});
export { isRunning, promptIds, msgOf };

// ---- prompt navigation (PromptNavigator.kt): the feed on screen jumps and tells where its top is

/** Where the top of the chat is among its prompts: [current] 1-based (0 = before the first), and the ids to jump to. */
export interface PromptPosition {
  current: number;
  total: number;
  previous: string | null;
  next: string | null;
}
interface FeedNav {
  jumpTo(id: string): void;
  position(): PromptPosition;
}
let feedNav: FeedNav | null = null;
/** Jumps the chat to a message (its start at the top); follow-the-reply pauses until the user is back at the end. */
export function jumpToMessage(id: string) {
  feedNav?.jumpTo(id);
}
export function promptPosition(): PromptPosition {
  return feedNav?.position() ?? { current: 0, total: promptIds().length, previous: null, next: null };
}
/** The previous / next prompt arrows over the chat (a jump from the list turns them on). */
export const [promptArrowsOn, setPromptArrowsOn] = createSignal(false);
/** The list of the user's prompts (the Prompts chip, or the arrows' count). */
export const [promptListOpen, setPromptListOpen] = createSignal(false);

export function Feed() {
  // (a voice call in a new chat shows its line before the first message comes)
  const hasMessages = () => feedIds().length > 0 || callItems().length > 0;
  return (
    <Switch>
      <Match when={!hasMessages() && state.chat.error && state.chat.conversationId}>
        <LoadError />
      </Match>
      <Match when={!hasMessages() && state.chat.isLoading && state.chat.conversationId}>
        <ConversationSkeleton />
      </Match>
      <Match when={!hasMessages()}>
        <EmptyChat />
      </Match>
      <Match when={hasMessages()}>
        <FeedList />
      </Match>
    </Switch>
  );
}

function FeedList() {
  let scroller!: HTMLDivElement;
  let content!: HTMLDivElement;
  const [limit, setLimit] = createSignal(WINDOW);
  const [follow, setFollow] = createSignal(true);
  const [atBottom, setAtBottom] = createSignal(true);
  const [atTop, setAtTop] = createSignal(true);
  const [showButton, setShowButton] = createSignal(false);
  const [direction, setDirection] = createSignal<'up' | 'down'>('down');
  // the arrows' position is worked out again on scroll (only while they are on screen)
  const [navTick, setNavTick] = createSignal(0);

  const visibleIds = createMemo(() => {
    const ids = feedIds();
    return ids.length > limit() ? ids.slice(ids.length - limit()) : ids;
  });

  // voice calls (ChatFeedCache.buildFeedItems' addCall): each before the first message after its start, the rest at
  // the end
  const calls = createMemo(() => {
    const before = new Map<string, CallItem[]>();
    const end: CallItem[] = [];
    const items = callItems();
    if (!items.length) return { before, end };
    let i = 0;
    for (const id of feedIds()) {
      const m = msgOf(id);
      if (!m) continue;
      while (i < items.length && items[i].startedAt <= m.createdAt) {
        const l = before.get(id) ?? [];
        l.push(items[i++]);
        before.set(id, l);
      }
    }
    while (i < items.length) end.push(items[i++]);
    return { before, end };
  });

  // dividers (ChatFeedCache.buildFeedItems with dividers = true): a new day / an hour's gap before a prompt, and
  // "Switched to <model>" before the prompt whose reply used another model
  const dividers = createMemo(() => {
    const out = new Map<string, string[]>();
    let lastDay: string | null = null;
    let lastPromptAt = 0;
    let lastModel: string | null = null;
    let promptId: string | null = null;
    const add = (id: string, label: string, front = false) => {
      const l = out.get(id) ?? [];
      if (front) l.unshift(label);
      else l.push(label);
      out.set(id, l);
    };
    for (const id of feedIds()) {
      const m = msgOf(id);
      if (!m) continue;
      if (m.role === 'USER') {
        const day = dayKey(m.createdAt);
        if (day !== lastDay) {
          add(id, dayLabel(m.createdAt));
          lastDay = day;
        } else if (lastPromptAt > 0 && m.createdAt - lastPromptAt >= GAP_DIVIDER_MS) {
          add(id, dayLabel(m.createdAt));
        }
        lastPromptAt = m.createdAt;
        promptId = id;
      }
      if (m.role === 'ASSISTANT' && m.modelId) {
        if (lastModel != null && m.modelId !== lastModel) add(promptId ?? id, `Switched to ${modelName(m.modelId)}`, true);
        lastModel = m.modelId;
      }
      if (m.role === 'ASSISTANT') promptId = null;
    }
    return out;
  });

  // ---- the working row (ChatScreen: showWorkingRow / holdingTail)
  const footerShown = () => {
    const m = lastMsg();
    return !!m && m.role === 'ASSISTANT' && !m.isStreaming && m.content.length > 0;
  };
  const lastIsAssistantWithText = () => {
    const m = lastMsg();
    return !!m && m.role === 'ASSISTANT' && m.content.length > 0;
  };
  const [tailFinishing, setTailFinishing] = createSignal(false);
  let tailTimer: number | undefined;
  createEffect(
    on(isRunning, (running, was) => {
      clearTimeout(tailTimer);
      if (was && !running) {
        setTailFinishing(true);
        tailTimer = window.setTimeout(() => setTailFinishing(false), 1000);
      } else setTailFinishing(false);
    }),
  );
  createEffect(() => {
    if (tailFinishing() && (footerShown() || !lastIsAssistantWithText())) {
      clearTimeout(tailTimer);
      tailTimer = window.setTimeout(() => setTailFinishing(false), 300);
    }
  });
  onCleanup(() => clearTimeout(tailTimer));
  const waitingForUser = () =>
    state.chat.approvals.length > 0 ||
    !!state.chat.question ||
    !!lastMsg()?.toolCalls.some((t) => t.status === 'PENDING_APPROVAL' || t.status === 'AWAITING_CHOICE');
  const holdingTail = () => tailFinishing() && lastIsAssistantWithText() && !footerShown();
  const showWorking = () => (isRunning() || holdingTail()) && !waitingForUser() && !footerShown();

  // ---- scrolling
  let userInput = 0; // time of the last wheel / key / touch / drag
  let lastTop = 0;
  let hideTimer: number | undefined;
  const markUser = () => (userInput = performance.now());
  const toBottom = () => {
    scroller.scrollTop = scroller.scrollHeight;
  };
  const measure = () => {
    const bottom = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 4;
    setAtBottom(bottom);
    setAtTop(scroller.scrollTop <= 0);
    setFeedScrolled(scroller.scrollTop > 0);
    if (bottom) setFollow(true);
  };
  const onScroll = () => {
    const top = scroller.scrollTop;
    const user = performance.now() - userInput < 400;
    if (user) {
      const dir = top < lastTop ? 'up' : top > lastTop ? 'down' : null;
      if (dir) setDirection(dir);
      if (dir === 'up') setFollow(false);
      setShowButton(true);
      clearTimeout(hideTimer);
      hideTimer = window.setTimeout(() => setShowButton(false), 4000);
    }
    lastTop = top;
    measure();
    if (promptArrowsOn()) setNavTick((n) => n + 1);
    // older messages come in as the top gets near
    if (top < 300 && limit() < feedIds().length) {
      setLimit((l) => l + WINDOW);
    }
  };

  // follow the tail in the same frame the content grows (ResizeObserver runs before paint); right after the chat
  // opens (or a prompt is sent) heights still settle (content-visibility, images, highlighting): stay pinned then too
  let settleUntil = performance.now() + 1500;
  const following = () => follow() && (isRunning() || tailFinishing() || performance.now() < settleUntil);
  onMount(() => {
    const convId = state.chat.conversationId;
    const saved = convId ? scrollCache.get(convId) : undefined;
    if (saved && !saved.atBottom) {
      scroller.scrollTop = saved.top;
      setFollow(false);
    } else toBottom();
    lastTop = scroller.scrollTop;
    measure();
    const ro = new ResizeObserver(() => {
      if (following()) toBottom();
      measure();
    });
    ro.observe(content);
    ro.observe(scroller);
    onCleanup(() => {
      ro.disconnect();
      if (convId) scrollCache.set(convId, { top: scroller.scrollTop, atBottom: atBottom() });
      setFeedScrolled(false);
    });
  });
  onCleanup(() => clearTimeout(hideTimer));

  // ---- prompt navigation
  /** A message row's top relative to the top of the chat's view (null: not rendered, older than the window). */
  const rowTop = (id: string): number | null => {
    const el = content.querySelector<HTMLElement>(`[data-msg-id="${CSS.escape(id)}"]`);
    return el ? el.getBoundingClientRect().top - scroller.getBoundingClientRect().top : null;
  };
  const jumpTo = (id: string) => {
    const ids = feedIds();
    const idx = ids.indexOf(id);
    if (idx < 0) return;
    batch(() => {
      // a jump pauses follow-the-reply (released when the user is back at the end, see measure)
      setFollow(false);
      if (ids.length - idx > limit()) setLimit(ids.length - idx + 2);
    });
    settleUntil = 0;
    // rows above may still settle their height (content-visibility placeholders): place it again for a few frames
    let tries = 0;
    const place = () => {
      const top = rowTop(id);
      if (top != null && Math.abs(top - 8) > 2) scroller.scrollTop += top - 8;
      measure();
      setNavTick((n) => n + 1);
      if (++tries < 4) requestAnimationFrame(place);
    };
    // now (the rows are in the DOM once the batch above ran), then again on the next frames
    place();
  };
  const position = (): PromptPosition => {
    const ids = promptIds();
    // prompts at or above the top of the view (a prompt older than the rendered window is above it)
    let current = 0;
    while (current < ids.length && (rowTop(ids[current]) ?? -Infinity) <= 12) current++;
    const next = current < ids.length ? ids[current] : null;
    // the prompt being read scrolled partly away: "previous" brings back its start, else the one before it
    let previous: string | null = null;
    if (current >= 1) {
      const top = rowTop(ids[current - 1]) ?? -Infinity;
      previous = top < -4 ? ids[current - 1] : current >= 2 ? ids[current - 2] : null;
    }
    return { current, total: ids.length, previous, next };
  };
  onMount(() => {
    feedNav = { jumpTo, position };
    onCleanup(() => {
      if (feedNav?.jumpTo === jumpTo) feedNav = null;
    });
  });
  // the arrows close once the user is back at the end of the chat (after having left it)
  let leftEnd = false;
  createEffect(() => {
    if (!promptArrowsOn()) {
      leftEnd = false;
      return;
    }
    if (!atBottom()) leftEnd = true;
    else if (leftEnd) setPromptArrowsOn(false);
  });
  const arrowPos = createMemo(() => (navTick(), promptArrowsOn() ? position() : null));

  // the user sent a message: jump to the end and follow again
  createEffect(
    on(
      () => state.chat.sentTick,
      () => {
        batch(() => {
          setFollow(true);
          setLimit(WINDOW);
        });
        settleUntil = performance.now() + 1500;
        // now, in the same task as the new bubble: the next paint already shows the end of the chat
        toBottom();
      },
      { defer: true },
    ),
  );

  const jump = () => {
    setShowButton(false);
    if (direction() === 'up') {
      setLimit(feedIds().length);
      requestAnimationFrame(() => (scroller.scrollTop = 0));
    } else {
      setFollow(true);
      toBottom();
    }
  };
  const showUp = () => showButton() && direction() === 'up' && !atTop();
  const showDown = () => showButton() && direction() === 'down' && !atBottom();

  return (
    <div class="feed-wrap">
      <div
        class="feed-scroll"
        classList={{ pinned: follow() }}
        style={{ '--sp': `calc(0.965px * ${fontScale()})` }}
        ref={scroller}
        onScroll={onScroll}
        onWheel={markUser}
        onTouchMove={markUser}
        onPointerDown={markUser}
        onKeyDown={markUser}
        tabIndex={-1}
      >
        <div class="feed-content" ref={content}>
          <For each={visibleIds()}>
            {(id, i) => (
              <>
                <For each={calls().before.get(id) ?? []}>{(c) => <VoiceCallMarker item={c} />}</For>
                <For each={dividers().get(id) ?? []}>{(label) => <WaveDivider label={label} />}</For>
                <MessageItem id={id} recent={i() >= visibleIds().length - RECENT} />
              </>
            )}
          </For>
          <For each={calls().end}>{(c) => <VoiceCallMarker item={c} />}</For>
          <Show when={showWorking()}>
            <WorkingSpinner
              color={agentAccent(state.chat.agent)}
              compacting={/compact/i.test(state.chat.workingLabel ?? '')}
              label={state.chat.workingLabel}
            />
          </Show>
          <div class="feed-bottom" />
        </div>
      </div>
      {/* previous / next prompt (PromptNavigator.kt PromptArrows) */}
      <Show when={arrowPos()}>
        {(p) => (
          <div class="prompt-arrows" role="toolbar" aria-label="Prompts">
            <button class="pa-btn" disabled={!p().previous} title="Previous prompt" onClick={() => p().previous && jumpTo(p().previous!)}>
              <Icon name="chevron_up" size={20} />
            </button>
            <button class="pa-count" title="Your prompts" aria-label={`Prompt ${Math.max(1, p().current)} of ${p().total}`} onClick={() => setPromptListOpen(true)}>
              {p().total ? Math.max(1, p().current) : 0}/{p().total}
            </button>
            <button class="pa-btn" disabled={!p().next} title="Next prompt" onClick={() => p().next && jumpTo(p().next!)}>
              <Icon name="chevron_down" size={20} />
            </button>
            <button class="pa-btn pa-close" title="Close prompt arrows" onClick={() => setPromptArrowsOn(false)}>
              <Icon name="close" size={15} />
            </button>
          </div>
        )}
      </Show>
      <Fade when={(showUp() || showDown()) && feedIds().length > 1} class="scroll-btn-wrap" scale={0.8}>
        <button class="scroll-btn" onClick={jump} title={showUp() ? 'Jump to Top' : 'Jump to Bottom'}>
          <Icon name={showUp() ? 'chevron_up' : 'chevron_down'} size={22} color="var(--primary)" />
        </button>
      </Fade>
    </div>
  );
}

function modelName(id: string): string {
  for (const s of Object.values(state.models)) {
    const m = s?.models.find((x) => x.id === id);
    if (m) return m.displayName;
  }
  return shortModelName(id);
}

/**
 * The newest messages never get content-visibility: a message added below the screen would otherwise be laid out at
 * its placeholder height (160px) and snap to its real height a frame later, which shakes the chat on every send.
 */
const RECENT = 6;

function MessageItem(props: { id: string; recent: boolean }) {
  const m = () => msgOf(props.id);
  return (
    <Show when={m()}>
      {(msg) => (
        <div class="msg" classList={{ cv: !props.recent }} data-msg-id={props.id}>
          <Switch>
            {/* Jarvis' news to a Jarvis chat: the app's event card instead of a user bubble */}
            <Match when={msg().role === 'USER' && msg().jarvisEvents?.length}>
              <JarvisEventCard content={msg().content} events={msg().jarvisEvents!} />
            </Match>
            <Match when={msg().role === 'USER'}>
              <UserBubble msg={msg()} />
            </Match>
            <Match when={msg().role === 'ASSISTANT'}>
              <AssistantMessage msg={msg()} />
            </Match>
            <Match when={msg().role === 'SUMMARY'}>
              <SummaryCard msg={msg()} />
            </Match>
          </Switch>
        </div>
      )}
    </Show>
  );
}

// ------------------------------------------------------------------------------------------------ empty / loading

function EmptyChat() {
  const agent = () => state.chat.agent;
  const fresh = () => !state.chat.conversation || state.chat.conversation.title === 'New Chat';
  const status = () => agentStatus(agent());
  // down, starting, not installed, or signed out (Antigravity's hub runs then: still not ready to chat)
  const notReady = () => {
    const s = status()?.state;
    return (s && s !== 'online') || !!agentNeed(status());
  };
  return (
    <div class="empty-scroll">
      <div class="empty">
        {/* the greeting or setup card centred in the space above the agent picker (CenteredAbovePinnedLast) */}
        <div class="empty-main">
        <Show
          when={notReady()}
          fallback={
            <Show
              when={jarvisDraft() && !state.chat.conversationId}
              fallback={
                <>
                  <div class="empty-title">How can I help you today?</div>
                  <div class="empty-sub">Ask a question, brainstorm ideas, or start coding</div>
                </>
              }
            >
              {/* a chat opened with "New Jarvis chat": the welcome with its starters (a tap puts one in the box) */}
              <JarvisChatWelcome onStarter={(text) => setComposerInsert({ text, replace: true, n: Date.now() })} />
            </Show>
          }
        >
          <AgentNotReady />
        </Show>
        </div>
        {/* pinned at the bottom: it stays put when the card above changes */}
        <Show when={fresh()}>
          <div class="agent-picker-box">
            <AgentPicker selected={agent()} agents={enabledAgents()} onSelect={pickAgent} />
            {/* Teams: "or chat with a team member" (a face makes this chat that member's new chat) */}
            <TeamMemberPickerRow />
          </div>
        </Show>
      </div>
    </div>
  );
}

/**
 * The agent is not ready (ChatScreen's AgentSetupPrompt): starting, not installed (Install starts the install and opens
 * its Account & CLI page with the progress), signed out / sign-in expired (Sign in), down (Retry).
 */
function AgentNotReady() {
  const agent = () => state.chat.agent;
  const s = () => agentStatus(agent());
  const setup = () => openSetupPage(agent());
  const expired = () => /expired/i.test(s()?.detail ?? '');
  return (
    <Switch
      fallback={
        <SetupCard
          agent={agent()}
          title={`${agentLabel(agent())} is unavailable`}
          text={s()?.detail ?? 'The agent is not running.'}
          actionLabel="Retry"
          onAction={() => send({ type: 'retryConnections' })}
          secondaryLabel="Open settings"
          onSecondary={setup}
          statusColor={stateColor(s()?.state)}
        />
      }
    >
      <Match when={s()?.state === 'starting'}>
        <SetupCard
          agent={agent()}
          title={`Starting ${agentLabel(agent())}...`}
          text={s()?.detail && !/^starting/i.test(s()!.detail!) ? s()!.detail! : 'Waiting for the server to come up. This takes a few seconds.'}
          actionLabel=""
          onAction={() => {}}
          statusColor={stateColor('starting')}
        />
      </Match>
      <Match when={agentNeed(s()) === 'install'}>
        {(() => {
          const t = notInstalledText(agent());
          return (
            <SetupCard
              agent={agent()}
              title={t.title}
              text={t.text}
              actionLabel={t.action}
              onAction={() => installAgent(agent())}
              secondaryLabel="Check again"
              onSecondary={() => send({ type: 'retryConnections' })}
              statusColor={t.statusColor}
            />
          );
        })()}
      </Match>
      {/* a sign-in under way (started here or in Settings): its progress in place. Claude's shows in its dialog. */}
      <Match when={agentNeed(s()) === 'signIn' && agent() !== 'CLAUDE' && s()?.signIn}>
        {(p) => (
          <SetupCard
            agent={agent()}
            title="Finish signing in in your browser."
            text={
              p().code
                ? `Enter this code on the sign-in page: ${p().code}`
                : agent() === 'AGY'
                  ? 'Sign in with your Google account in the browser that opened. This chat continues once you are signed in.'
                  : 'Sign in with your ChatGPT account in the browser that opened. This chat continues once you are signed in.'
            }
            actionLabel="Open sign-in page"
            onAction={() => reopenSignIn(agent())}
            secondaryLabel="Cancel sign-in"
            onSecondary={() => cancelSignIn(agent())}
            statusColor="#F59E0B"
          />
        )}
      </Match>
      <Match when={agentNeed(s()) === 'signIn'}>
        <SetupCard
          agent={agent()}
          title={expired() ? `${agentLabel(agent())} sign-in expired` : `Sign in to ${agentLabel(agent())}`}
          text={
            expired()
              ? (s()?.detail ?? 'Sign in again to keep chatting.')
              : agent() === 'AGY'
                ? 'Sign in with your Google account to chat with Antigravity.'
                : agent() === 'CODEX'
                  ? 'Sign in with your ChatGPT account to use Codex.'
                  : 'Sign in with your Claude subscription or Anthropic Console account to use Claude Code.'
          }
          actionLabel="Sign in"
          onAction={() => signInAgent(agent())}
          secondaryLabel="Check again"
          onSecondary={() => send({ type: 'retryConnections' })}
          statusColor="#A855F7"
        />
      </Match>
    </Switch>
  );
}

function LoadError() {
  return (
    <div class="empty">
      <Icon name="cloud_off" size={48} color="var(--error)" />
      <div class="load-error-title">Unable to Load Chat</div>
      <div class="load-error-msg">{state.chat.error || 'Failed to load conversation messages.'}</div>
      <button
        class="filled-btn"
        onClick={() => {
          const id = state.chat.conversationId;
          if (id) send({ type: 'openConversation', id });
          else send({ type: 'retryConnections' });
        }}
      >
        <Icon name="refresh_f" size={16} /> Retry
      </button>
    </div>
  );
}

/** ConversationLoadingSkeleton with the shimmer brush. */
export function ConversationSkeleton() {
  return (
    <div class="skeleton">
      <div class="sk-row end">
        <div class="shimmer sk-user" style={{ width: '200px', height: '44px' }} />
      </div>
      <div class="sk-assistant" style={{ width: '88%' }}>
        <div class="shimmer" style={{ width: '110px', height: '20px', 'border-radius': '10px' }} />
        <div class="shimmer sk-line" style={{ width: '95%' }} />
        <div class="shimmer sk-line" style={{ width: '82%' }} />
        <div class="shimmer sk-line" style={{ width: '58%' }} />
      </div>
      <div class="sk-row end">
        <div class="shimmer sk-user" style={{ width: '160px', height: '40px' }} />
      </div>
      <div class="sk-assistant" style={{ width: '92%' }}>
        <div class="shimmer sk-line" style={{ width: '100%' }} />
        <div class="shimmer sk-line" style={{ width: '88%' }} />
        <div class="shimmer sk-line" style={{ width: '65%' }} />
      </div>
    </div>
  );
}

