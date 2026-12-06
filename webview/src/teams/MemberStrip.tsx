// Members in the chat screen: port of the app's ui/teams/MemberStrip.kt. The strip on a member's chat (face, name, role,
// state; click → the member's page) and, in an empty new chat, "or chat with a team member" faces (a click makes this
// chat that member's new chat: its first message starts it).
import { createSignal, For, Show } from 'solid-js';
import { enabledAgents, sendMessage, showToast, startMemberChat, state } from '../state/store';
import { Dialog } from '../ui/primitives';
import type { AgentKind } from '@shared/model';
import { faceStateOf, MemberFace } from './MemberFace';
import { memberView, openTeams, teams, teamsAct } from './state';
import { fmt, T } from './texts';
import { agentName } from './TeamsScreen';

/** The member of the chat on screen: its DM (the chat list's tag) or the new chat linked to it. */
export const chatMemberId = (): string | null =>
  state.chat.conversation?.teamMember?.id ?? state.conversations.find((c) => c.id === state.chat.conversationId)?.teamMember?.id ?? state.chat.teamMember;

/** Starts a new chat with a member, on its agent (when that agent is on). False: it could not. */
export function chatWith(memberId: string): boolean {
  const v = memberView(memberId);
  if (!v) return false;
  const agent = v.member.agent as AgentKind;
  if (!enabledAgents().includes(agent)) {
    showToast(`${agentName(agent)} is turned off: turn it on in Settings → Agents`, 'warning');
    return false;
  }
  startMemberChat(memberId, agent);
  return true;
}

export function TeamMemberStrip() {
  const id = chatMemberId;
  const isNew = () => !!state.chat.teamMember && !state.chat.order.length && !state.chat.pending.length;
  return (
    <Show when={memberView(id())}>
      {(v) => {
        const m = () => v().member;
        const line = () =>
          isNew()
            ? fmt(T.memberStrip.newChatWithNameYourFirst, { name: m().name })
            : v().paused
              ? T.common.paused
              : v().working
                ? v().working!.charAt(0).toUpperCase() + v().working!.slice(1)
                : !v().health.ok
                  ? fmt(T.memberStrip.cantWorkReason, { reason: v().health.reason })
                  : fmt(T.memberStrip.teamMemberAgentname, { agentName: agentName(m().agent) });
        return (
          <button class="tm-strip" onClick={() => openTeams(m().id)} title={fmt(T.memberStrip.chatWithName, { name: m().name })}>
            <MemberFace look={m().look} name={m().name} size={30} state={faceStateOf(v().paused, !!v().working, v().health.ok)} />
            <span class="tm-strip-text">
              <span class="tm-strip-name">{[m().name, m().role].filter((x) => x.trim()).join(' · ')}</span>
              <span class="tm-strip-sub" classList={{ bad: !isNew() && !v().health.ok && !v().paused }}>
                {line()}
              </span>
            </span>
          </button>
        );
      }}
    </Show>
  );
}

/** In an empty new chat: "or chat with a team member" faces; picking one turns this chat into that member's new chat. */
export function TeamMemberPickerRow() {
  return (
    <Show when={teams.members.length && !state.chat.teamMember}>
      <div class="tm-pick-row">
        <div class="tm-pick-title">{T.memberStrip.orChatWithATeamMember}</div>
        <div class="tm-pick-faces">
          <For each={teams.members}>
            {(v) => (
              <button class="tm-pick-face" onClick={() => chatWith(v.member.id)} aria-label={fmt(T.memberStrip.chatWithName, { name: v.member.name })} title={fmt(T.memberStrip.chatWithName, { name: v.member.name })}>
                <MemberFace look={v.member.look} name={v.member.name} size={40} />
                <span class="tm-pick-name">{v.member.name}</span>
              </button>
            )}
          </For>
        </div>
      </div>
    </Show>
  );
}

// ------------------------------------------------------------------------------------------------ chat ⋮ → a member

type PickFor = { mode: 'continue' | 'adopt'; conversationId: string; title: string; agent: AgentKind };
const [pickFor, setPickFor] = createSignal<PickFor | null>(null);

/** Chat ⋮ → "Continue with a member…": pick who continues this chat in its own new DM. */
export function continueWithMember(conversationId: string, title: string, agent: AgentKind) {
  setPickFor({ mode: 'continue', conversationId, title, agent });
}

/** Chat ⋮ → "Make this chat a member's…": pick whose DM topic this chat becomes (members on its agent). */
export function adoptByMember(conversationId: string, title: string, agent: AgentKind) {
  setPickFor({ mode: 'adopt', conversationId, title, agent });
}

/**
 * The member picker of the chat ⋮ entries (the app's MemberPickDialog + TeamCore.continueWith / adoptChat). Continue:
 * the chat's end goes hidden into the member's new DM, which opens and starts with "Continue my chat …". Make it a
 * member's: the chat gets the member's setup from its next message on.
 */
export function MemberPickHost() {
  const list = () => {
    const p = pickFor();
    return p?.mode === 'adopt' ? teams.members.filter((v) => v.member.agent === p.agent) : teams.members;
  };
  const pick = async (memberId: string) => {
    const p = pickFor();
    setPickFor(null);
    if (!p) return;
    if (p.mode === 'adopt') {
      const r = await teamsAct({ kind: 'adoptChat', memberId, conversationId: p.conversationId, agent: p.agent, title: p.title });
      if (!r.ok) showToast(r.error || T.teamChatMenu.couldNotHandOverTheChat, 'error');
      else showToast(fmt(T.teamChatMenu.thisChatIsNowNameS, { name: memberView(memberId)?.member.name ?? '' }), 'success');
      return;
    }
    const r = await teamsAct({ kind: 'handOver', memberId, conversationId: p.conversationId });
    if (!r.ok) {
      showToast(r.error || T.teamChatMenu.couldNotHandOverTheChat, 'error');
      return;
    }
    if (!chatWith(memberId)) return;
    sendMessage(`Continue my chat "${p.title.slice(0, 60)}".`, []);
  };
  return (
    <Dialog open={!!pickFor()} onClose={() => setPickFor(null)} title={T.screen.chatWith} actions={<button class="text-btn" onClick={() => setPickFor(null)}>{T.screen.cancel}</button>}>
      <Show when={list().length} fallback={<div>{T.screen.createAMemberFirst}</div>}>
        <div class="tm-pick-list">
          <For each={list()}>
            {(v) => (
              <button class="tm-row" onClick={() => void pick(v.member.id)}>
                <MemberFace look={v.member.look} name={v.member.name} size={36} />
                <span class="tm-row-text">
                  <span class="tm-row-title">{v.member.name}</span>
                  <span class="tm-row-sub">{[v.member.role, agentName(v.member.agent)].filter((x) => x.trim()).join(' · ')}</span>
                </span>
              </button>
            )}
          </For>
        </div>
      </Show>
    </Dialog>
  );
}
