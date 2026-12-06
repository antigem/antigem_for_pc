// What Jarvis can do with Teams: port of the app's data/teams/JarvisTeams.kt (docs/teams/11-phases.md, Phase 7). See who
// is who and what waits on the user, hand the user's request to a member or team, answer a Needs-you item. Only when the
// user asks Jarvis; nothing runs by itself. Jarvis' MCP is served by the window that owns the MCP port, the same window
// that runs members, so the task and chat engines are here.
import { ChatKind, TaskStatus } from './models';
import { answerNeed } from './safety/needs';
import { statusWord } from './tasks/engine';
import { agentName, type TeamCore } from './TeamCore';

/** A member's DM from code (the host sends it the way the chat screen does: a new listed chat of that member). */
export type SendToMember = (memberId: string, text: string) => Promise<void>;

const nameOf = (core: TeamCore, id: string | null | undefined) => (id === 'user' ? 'you' : (core.member(id)?.name ?? 'someone'));

export function overview(core: TeamCore): string {
  const members = core.members;
  if (!members.length) return 'Teams has no members yet. The user can make some on the Teams page (Teams → New).';
  const out: string[] = ['Members:'];
  for (const m of members) out.push(`- ${m.name}${m.role.trim() ? ` · ${m.role}` : ''} · ${agentName(m.agent)} · ${core.stateLine(m.id)}`);
  if (core.teams.length) {
    out.push('Teams:');
    for (const t of core.teams)
      out.push(
        `- ${t.name} (lead ${core.member(t.lead)?.name ?? 'none'}): ${t.members
          .map((id) => core.member(id)?.name)
          .filter(Boolean)
          .join(', ')}`,
      );
  }
  const open = core.db.tasks((t) => !TaskStatus.SETTLED.has(t.status), 300);
  out.push(open.length ? 'Open tasks:' : 'Open tasks: none.');
  for (const t of open.slice(0, 10)) out.push(`- #${t.num} ${t.title} · ${nameOf(core, t.owner)} · ${statusWord(t.status)}`);
  const needs = core.db.openNeeds();
  out.push(needs.length ? 'Needs you (answer with jarvis_teams_answer id=…):' : 'Needs you: nothing.');
  for (const n of needs) {
    let p: { text?: string; why?: string } = {};
    try {
      p = JSON.parse(n.payload) as typeof p;
    } catch {
      /* an old row */
    }
    out.push(`- id=${n.id} · ${n.kind} · ${core.member(n.memberId)?.name ?? 'Teams'}: ${(p.text ?? '').slice(0, 200).replace(/\n/g, ' ')} (${p.why ?? ''})`);
  }
  return out.join('\n').trim();
}

/** The user's request to `to` (a member or team): as a task (default) or a message. Returns at once. */
export async function send(core: TeamCore, sendToMember: SendToMember | null, to: string, text: string, asTask: boolean, title: string | null): Promise<string> {
  if (!text.trim()) throw new Error('text is empty');
  const key = to.trim().replace(/^@/, '');
  const flat = (s: string) => s.replace(/\s+/g, '').toLowerCase();
  const team = core.teams.find((t) => flat(t.name) === flat(key)) ?? null;
  const member = team ? null : core.member(key);
  if (!team && !member) throw new Error(`Nobody and no team is called "${to}". Members: ${core.members.map((m) => m.name).join(', ')}.`);
  const tid = team?.id ?? member?.teams[0] ?? null;
  const chat = tid ? (core.db.chats().find((c) => c.kind === ChatKind.TEAM && c.teamId === tid) ?? null) : null;
  if (asTask) {
    const tasks = core.tasks;
    if (!tasks) throw new Error('Teams runs in another VS Code window');
    const id = tasks.createByUser({ to: team?.id ?? member!.id, title: title ?? '', brief: text.trim(), doneWhen: null, reviewer: null, cardChat: chat?.id ?? null, userWords: text.trim() });
    const t = core.db.task(id)!;
    return `Task #${t.num} "${t.title}" given to ${nameOf(core, t.owner)}${chat ? ` (its card and report are in the ${chat.title} chat)` : ' (its report is on the task page in Teams)'}.`;
  }
  if (team) {
    if (!chat) throw new Error(`${team.name} has no team chat`);
    const engine = core.chats;
    if (!engine) throw new Error('Teams runs in another VS Code window');
    engine.postUser(chat.id, text.trim());
    return `Posted in the ${chat.title} chat; ${core.member(team.lead)?.name ?? 'the lead'} answers there.`;
  }
  if (!sendToMember) throw new Error('Messages to a member are not available here');
  void sendToMember(member!.id, text.trim()).catch(() => undefined);
  return `Sent to ${member!.name} in their DM; the answer shows there.`;
}

/** Answers one Needs-you item (action: approve / deny / always / accept / no / answer / allow / decline / raise / wait). */
export function answer(core: TeamCore, id: string, action: string, text: string | null): string {
  if (!core.db.openNeeds().some((n) => n.id === id)) throw new Error('No such item (it may be answered already). Call jarvis_teams for the list.');
  answerNeed(core, id, action.trim().toLowerCase(), text?.trim() ? text.trim() : null);
  return 'Done.';
}
