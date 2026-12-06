// A group, team chat or side chat: port of the app's ui/teams/TeamChatScreen.kt (docs/teams/08-ui.md § Team chat
// screen). The lines with faces (members' words in Markdown, the "what it did" digest, replies), the speaker row with
// Stop, the user's queued messages (✕ drops one), @ suggestions, reply, and the members sheet with holds. A mouse
// instead of long-press: each line shows 👍 / 👎 / Tell … what was wrong / Reply / Copy on hover (the reaction stays
// under the line); a task card opens its task.
import { createEffect, createMemo, createSignal, For, on, onMount, Show } from 'solid-js';
import type { ChatLine } from '@shared/teams';
import { MarkdownContent } from '../components/Markdown';
import { MSwitch } from '../components/Settings';
import { copyText, showToast } from '../state/store';
import { Dialog, DropdownMenu, Icon, IconButton } from '../ui/primitives';
import { faceStateOf, MemberFace } from './MemberFace';
import { closeWhenGone, linesOf, memberView, pushTeams, requestChat, teams, teamsAct, teamsOpen } from './state';
import { fmt, T } from './texts';
import { TeamsTopBar } from './TeamsScreen';

const C = T.teamChat;

const chatOf = (id: string) => teams.chats.find((c) => c.chat.id === id)?.chat;

export function TeamChatPage(props: { chatId: string; onBack: () => void }) {
  const chat = () => chatOf(props.chatId);
  // the chat is gone (deleted, its team deleted): back
  closeWhenGone(() => !!chat(), props.onBack);
  let more: HTMLButtonElement | undefined;
  const [menu, setMenu] = createSignal(false);
  const [people, setPeople] = createSignal(false);
  const [confirmDelete, setConfirmDelete] = createSignal(false);
  const muted = () => (chat()?.mutedUntil ?? 0) > Date.now();
  const mute = (until: number) => (setMenu(false), void teamsAct({ kind: 'muteChat', chatId: props.chatId, until }));
  return (
    <Show when={chat()}>
      {(c) => (
        <div class="tm-home">
          <TeamsTopBar
            title={c().title}
            onBack={props.onBack}
            actions={
              <>
                <IconButton icon="more_vert" title={C.more} ref={(el) => (more = el)} onClick={() => setMenu(true)} />
                <DropdownMenu
                  anchor={() => more}
                  open={menu()}
                  onClose={() => setMenu(false)}
                  align="end"
                  items={[
                    { label: C.membersHere, icon: 'groups', onClick: () => (setMenu(false), setPeople(true)) },
                    ...(muted()
                      ? [{ label: C.unmute, onClick: () => mute(0) }]
                      : [
                          { label: C.muteFor1Hour, onClick: () => mute(Date.now() + 3_600_000) },
                          { label: C.muteFor8Hours, onClick: () => mute(Date.now() + 8 * 3_600_000) },
                          { label: C.muteUntilIUnmute, onClick: () => mute(Number.MAX_SAFE_INTEGER) },
                        ]),
                    ...(c().kind !== 'team' ? [{ label: C.deleteChat, icon: 'delete' as const, color: 'var(--danger)', iconColor: 'var(--danger)', divider: true, onClick: () => (setMenu(false), setConfirmDelete(true)) }] : []),
                  ]}
                />
              </>
            }
          />
          <TeamChatContent chatId={props.chatId} />
          <HoldsDialog chatId={props.chatId} open={people()} onClose={() => setPeople(false)} />
          <Dialog
            open={confirmDelete()}
            onClose={() => setConfirmDelete(false)}
            title={C.deleteThisChat}
            actions={
              <>
                <button class="text-btn" onClick={() => setConfirmDelete(false)}>
                  {C.cancel}
                </button>
                <button class="filled-btn" onClick={() => (setConfirmDelete(false), void teamsAct({ kind: 'deleteChat', chatId: props.chatId }))}>
                  {C.delete}
                </button>
              </>
            }
          >
            {C.itsLinesAreDeletedTheMembers}
          </Dialog>
        </div>
      )}
    </Show>
  );
}

/** Who is in the chat; switch one off to hold them here ("pause @Raj here"). */
function HoldsDialog(props: { chatId: string; open: boolean; onClose: () => void }) {
  const chat = () => chatOf(props.chatId);
  return (
    <Dialog open={props.open} onClose={props.onClose} title={C.membersHere} actions={<button class="text-btn" onClick={props.onClose}>{C.done}</button>}>
      <div class="tm-small muted">{C.aMemberSwitchedOffIsOn}</div>
      <For each={(chat()?.memberIds ?? []).map((id) => memberView(id)).filter((v) => !!v)}>
        {(v) => (
          <div class="tm-set-row">
            <MemberFace look={v!.member.look} name={v!.member.name} size={30} />
            <span class="tm-switch-title">{v!.member.id === chat()?.hostId ? fmt(C.nameHost, { name: v!.member.name }) : v!.member.name}</span>
            <MSwitch checked={!chat()?.holds.includes(v!.member.id)} onChange={(on) => void teamsAct({ kind: 'hold', chatId: props.chatId, memberId: v!.member.id, on: !on })} label={v!.member.name} />
          </div>
        )}
      </For>
    </Dialog>
  );
}

const speakerName = (l: ChatLine) => (l.speaker === 'user' ? 'you' : l.speaker === 'core' ? 'AntiGem' : (memberView(l.speaker)?.member.name ?? C.aFormerMember));

/** The lines, the speaker row, the queue strip and the composer (embedded in the team page too). */
export function TeamChatContent(props: { chatId: string; visible?: () => boolean }) {
  const chat = () => chatOf(props.chatId);
  const lines = () => linesOf(props.chatId) ?? [];
  const round = () => teams.rounds[props.chatId];
  const speaking = () => memberView(round()?.speaking);
  const queued = () => round()?.queued ?? [];
  const [text, setText] = createSignal('');
  const [replyTo, setReplyTo] = createSignal<ChatLine | null>(null);
  const shown = () => teamsOpen() && (props.visible?.() ?? true);
  let list: HTMLDivElement | undefined;
  let box: HTMLTextAreaElement | undefined;
  // its lines again after each change; seen while on screen (no unread dot)
  createEffect(on(() => [props.chatId, teams.version] as const, ([id]) => requestChat(id)));
  createEffect(
    on(
      () => [lines().length, shown()] as const,
      ([n, vis]) => {
        if (n && list) requestAnimationFrame(() => list && (list.scrollTop = list.scrollHeight));
        if (vis && n && (chat()?.lastReadSeq ?? 0) < lines()[n - 1].seq) void teamsAct({ kind: 'markRead', chatId: props.chatId });
      },
    ),
  );
  onMount(() => box?.focus({ preventScroll: true }));
  const word = createMemo(() => {
    const t = text();
    const w = t.slice(Math.max(t.lastIndexOf(' '), t.lastIndexOf('\n')) + 1);
    return w.startsWith('@') ? w : null;
  });
  const suggestions = () => {
    const w = word();
    if (w === null) return [];
    const names = [...(chat()?.memberIds ?? []).map((id) => memberView(id)?.member.name).filter((n): n is string => !!n), 'all'];
    return names.filter((n) => n.toLowerCase().startsWith(w.slice(1).toLowerCase()));
  };
  const sendNow = () => {
    const t = text().trim();
    if (!t) return;
    void teamsAct({ kind: 'postLine', chatId: props.chatId, text: t, replyTo: replyTo()?.seq ?? null }).then((r) => !r.ok && setText((cur) => cur || t));
    setText('');
    setReplyTo(null);
    if (box) box.style.height = '';
  };
  const byId = createMemo(() => new Map(lines().map((l) => [l.seq, l])));
  return (
    <div class="tm-chat">
      <Show when={chat()?.kind === 'side'}>
        <div class="tm-side-banner">{C.aSideChatBetweenColleaguesYou}</div>
      </Show>
      <div class="tm-lines" ref={list}>
        <Show when={!lines().length}>
          <div class="tm-empty">{chat()?.kind === 'team' ? C.theTeamChatWriteToThe : C.writeToStartNameAsksOne}</div>
        </Show>
        <For each={lines()}>{(l) => <LineRow line={l} replied={l.replyTo ? byId().get(l.replyTo) : undefined} onReply={() => (setReplyTo(l), box?.focus())} />}</For>
      </div>
      <Show when={speaking()}>
        {(v) => {
          const state = () => v().working ?? '';
          const elsewhere = () => state().startsWith('in ') && state() !== `in ${chat()?.title}`;
          return (
            <div class="tm-speaking">
              <MemberFace look={v().member.look} name={v().member.name} size={22} state="WORKING" />
              <span class="tm-speaking-text">{elsewhere() ? fmt(C.nameWillAnswerWhenFreeState, { name: v().member.name, state: state() }) : fmt(C.nameIsAnswering, { name: v().member.name })}</span>
              <button class="text-btn" onClick={() => void teamsAct({ kind: 'stopChat', chatId: props.chatId })}>
                {C.stop}
              </button>
            </div>
          );
        }}
      </Show>
      <Show when={queued().length}>
        <div class="tm-chip-strip">
          <For each={queued()}>
            {(q, i) => (
              <button class="control-chip tm-queued" title={C.removeFromTheQueue} onClick={() => void teamsAct({ kind: 'dropQueued', chatId: props.chatId, index: i() })}>
                <span>{q.slice(0, 40)}</span>
                <Icon name="close" size={14} />
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={suggestions().length}>
        <div class="tm-chip-strip">
          <For each={suggestions()}>
            {(n) => (
              <button class="control-chip" onClick={() => (setText(text().slice(0, text().length - (word()?.length ?? 0)) + `@${n} `), box?.focus())}>
                @{n}
              </button>
            )}
          </For>
        </div>
      </Show>
      <Show when={replyTo()}>
        {(r) => (
          <div class="tm-replying">
            <span>{fmt(C.replyingToSpeakernameValue, { speakerName: speakerName(r()), value: r().text.slice(0, 50) })}</span>
            <IconButton icon="close" size={28} iconSize={16} title={C.cancelReply} onClick={() => setReplyTo(null)} />
          </div>
        )}
      </Show>
      <div class="tm-compose">
        <textarea
          ref={box}
          class="tm-input tm-compose-box"
          rows={1}
          placeholder={chat()?.kind === 'team' ? C.writeToTheTeam : C.writeToTheGroup}
          value={text()}
          onInput={(e) => {
            setText(e.currentTarget.value);
            e.currentTarget.style.height = '';
            e.currentTarget.style.height = `${Math.min(160, e.currentTarget.scrollHeight)}px`;
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
              e.preventDefault();
              sendNow();
            }
          }}
        />
        <IconButton icon="arrow_up" title={C.send} disabled={!text().trim()} onClick={sendNow} class="tm-send" />
      </div>
    </div>
  );
}

function LineRow(props: { line: ChatLine; replied?: ChatLine; onReply: () => void }) {
  const l = () => props.line;
  const [tellWrong, setTellWrong] = createSignal(false);
  const [wrong, setWrong] = createSignal('');
  const isMember = () => !!memberView(l().speaker);
  const react = (r: 'up' | 'down') => void teamsAct({ kind: 'react', seq: l().seq, reaction: l().reactions === r ? null : r });
  const actions = (
    <span class="tm-line-actions">
      {/* 👍 / 👎 and "Tell … what was wrong": quiet feedback for the member's next turn (docs/teams/05-growth.md) */}
      <Show when={isMember()}>
        <button class="tm-line-act" classList={{ on: l().reactions === 'up' }} onClick={() => react('up')} title={l().reactions === 'up' ? C.removeReaction : C.good}>
          👍
        </button>
        <button class="tm-line-act" classList={{ on: l().reactions === 'down' }} onClick={() => react('down')} title={l().reactions === 'down' ? C.removeReaction : C.notGood}>
          👎
        </button>
        <button class="tm-line-act" onClick={() => (setWrong(''), setTellWrong(true))} title={fmt(C.tellNameWhatWasWrong, { name: speakerName(l()) })}>
          <Icon name="edit_note" size={15} />
        </button>
      </Show>
      <Show when={l().speaker !== 'user'}>
        <button class="tm-line-act" onClick={props.onReply} title={C.reply}>
          <Icon name="reply" size={15} />
        </button>
      </Show>
      <button class="tm-line-act" onClick={() => copyText(l().text)} title={C.copy}>
        <Icon name="copy" size={15} />
      </button>
    </span>
  );
  return (
    <Show
      when={l().speaker !== 'core'}
      fallback={
        // a task card: one line that updates in place; click → the task
        <Show when={l().taskRef} fallback={<div class="tm-note-line">{l().text}</div>}>
          <button class="tm-task-card" onClick={() => pushTeams({ kind: 'task', id: l().taskRef! })}>
            {l().text}
          </button>
        </Show>
      }
    >
      <Show
        when={l().speaker !== 'user'}
        fallback={
          <div class="tm-line user">
            {actions}
            <div class="tm-bubble">
              <Show when={props.replied}>
                <div class="tm-reply-ref">↪ {speakerName(props.replied!)}</div>
              </Show>
              <div class="tm-bubble-text">{l().text}</div>
            </div>
          </div>
        }
      >
        {(() => {
          const v = () => memberView(l().speaker);
          return (
            <div class="tm-line member">
              <Show when={v()} fallback={<span class="tm-face-gap" />}>
                <MemberFace look={v()!.member.look} name={v()!.member.name} size={30} state={faceStateOf(v()!.paused, !!v()!.working, v()!.health.ok)} />
              </Show>
              <div class="tm-line-main">
                <div class="tm-line-head">
                  <span class="tm-line-name">{v()?.member.name ?? C.aFormerMember}</span>
                  <Show when={props.replied}>
                    <span class="tm-reply-ref">↪ {speakerName(props.replied!)}</span>
                  </Show>
                  {actions}
                </div>
                <MarkdownContent text={l().text} />
                <Show when={l().digest}>
                  <div class="tm-digest">{l().digest}</div>
                </Show>
                {/* the user's reaction (quiet feedback for the member's next turn) */}
                <Show when={l().reactions}>
                  <div class="tm-digest">{l().reactions === 'up' ? C.good : C.notGood}</div>
                </Show>
                <Dialog
                  open={tellWrong()}
                  onClose={() => setTellWrong(false)}
                  title={fmt(C.tellNameWhatWasWrong, { name: speakerName(l()) })}
                  actions={
                    <>
                      <button class="text-btn" onClick={() => setTellWrong(false)}>
                        {C.cancel}
                      </button>
                      <button
                        class="filled-btn"
                        disabled={!wrong().trim()}
                        onClick={() => {
                          setTellWrong(false);
                          void teamsAct({ kind: 'tellWrong', seq: l().seq, text: wrong().trim() }).then((r) => r.ok && showToast(fmt(C.nameGetsThisInTheNext, { name: speakerName(l()) }), 'info'));
                        }}
                      >
                        {C.send}
                      </button>
                    </>
                  }
                >
                  <div class="tm-small muted">{fmt(C.nameGetsThisInTheNext, { name: speakerName(l()) })}</div>
                  <textarea class="tm-input tm-area" rows={3} placeholder={C.whatWasWrongInALine} value={wrong()} onInput={(e) => setWrong(e.currentTarget.value)} />
                </Dialog>
              </div>
            </div>
          );
        })()}
      </Show>
    </Show>
  );
}
