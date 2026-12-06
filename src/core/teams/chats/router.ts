// Who answers a line in a group or team chat: port of the app's data/teams/chats/ChatRouter.kt (docs/teams/
// 03-conversations.md § Who answers): a reply → that member; `@Name` / `@Team` / `@all`; else the host (the team's
// lead). No AI router: the host pulls colleagues in by naming them. Pure code (dev/test-teams-chats.ts, the app's
// TeamsPhase2Test cases).
import type { Member, Team, TeamChat } from '../models';
import { orderedMembers } from '../TeamCore';

export interface Mentions {
  /** Members named, in the order named (ids). */
  members: string[];
  /** Teams named (ids). */
  teams: string[];
  all: boolean;
  /** Names that fit several members ("@R" with Raj and Rio): refused with a note. */
  ambiguous: string[];
  /** Names that fit nobody. */
  unknown: string[];
}

export interface Pick {
  /** Members to answer, in order. */
  responders: string[];
  /** `@all`: everyone answers in turn, each may PASS. */
  everyone: boolean;
  /** Lines the chat shows about who was skipped and why. */
  notes: string[];
}

const MENTION_RE = /(?<![\w@])@([\p{L}\p{N}_-]{1,40})/gu;
const ALL_WORDS = new Set(['all', 'everyone', 'here', 'team']);

const noSpaces = (s: string) => s.split(' ').join('');

export function mentions(text: string, roster: Member[], teams: Team[]): Mentions {
  const members: string[] = [];
  const teamIds: string[] = [];
  const ambiguous: string[] = [];
  const unknown: string[] = [];
  let all = false;
  for (const m of text.matchAll(MENTION_RE)) {
    const word = m[1].replace(/[-_]+$/, '');
    const w = word.toLowerCase();
    if (ALL_WORDS.has(w)) {
      all = true;
      continue;
    }
    const exact = roster.filter((x) => x.name.toLowerCase() === w);
    const team = teams.find((t) => noSpaces(t.name).toLowerCase() === w);
    if (exact.length === 1) {
      if (!members.includes(exact[0].id)) members.push(exact[0].id);
    } else if (team) {
      if (!teamIds.includes(team.id)) teamIds.push(team.id);
    } else {
      const prefix = w.length >= 2 ? roster.filter((x) => x.name.toLowerCase().startsWith(w)) : [];
      if (prefix.length === 1) {
        if (!members.includes(prefix[0].id)) members.push(prefix[0].id);
      } else if (prefix.length === 0) unknown.push(word);
      else ambiguous.push(word);
    }
  }
  return { members, teams: teamIds, all, ambiguous, unknown };
}

const leadsOf = (ids: string[], teams: Team[]) => ids.map((tid) => teams.find((t) => t.id === tid)?.lead).filter((x): x is string => !!x);

/**
 * The answerers of the user's text in chat. replyToSpeaker: the speaker of the line the user replied to. unavailable:
 * why a member can't answer now (paused, can't work), or null.
 */
export function pick(
  chat: TeamChat,
  text: string,
  replyToSpeaker: string | null,
  roster: Member[],
  teams: Team[],
  unavailable: (id: string) => string | null = () => null,
): Pick {
  const inChat = chat.memberIds.filter((id) => roster.some((m) => m.id === id));
  const nameOf = (id: string) => roster.find((m) => m.id === id)?.name ?? id;
  const notes: string[] = [];
  const mt = mentions(text, roster, teams);
  for (const a of mt.ambiguous) notes.push(`"@${a}" fits more than one member: write more of the name.`);
  let everyone = false;
  let wanted: string[];
  if (replyToSpeaker && inChat.includes(replyToSpeaker) && !mt.members.length && !mt.all) wanted = [replyToSpeaker];
  else if (mt.all) {
    everyone = true;
    wanted = ordered(inChat, chat.hostId);
  } else if (mt.members.length || mt.teams.length) {
    wanted = [...new Set([...mt.members, ...leadsOf(mt.teams, teams)])].filter((id) => {
      const ok = inChat.includes(id);
      if (!ok) notes.push(`${nameOf(id)} isn't in this chat.`);
      return ok;
    });
  } else {
    const host = chat.hostId && inChat.includes(chat.hostId) ? chat.hostId : inChat[0];
    wanted = host ? [host] : [];
  }
  const responders = wanted.filter((id) => {
    if (chat.holds.includes(id)) {
      notes.push(`${nameOf(id)} is on hold here.`);
      return false;
    }
    const why = unavailable(id);
    if (why !== null) {
      notes.push(`${nameOf(id)} can't answer: ${why}.`);
      return false;
    }
    return true;
  });
  return { responders, everyone, notes };
}

/** Colleagues a member's line pulls in (named members in the chat, not the speaker, not held). */
export function chained(chat: TeamChat, speaker: string, text: string, roster: Member[], teams: Team[]): string[] {
  const mt = mentions(text, roster, teams);
  return [...new Set([...mt.members, ...leadsOf(mt.teams, teams)])].filter((id) => id !== speaker && chat.memberIds.includes(id) && !chat.holds.includes(id));
}

/** The host first, then the others in the chat's order. */
export const ordered = orderedMembers;

/** A member's whole answer is "PASS": it stays silent. */
export function isPass(text: string): boolean {
  const t = text
    .trim()
    .replace(/^[.!*`"]+|[.!*`"]+$/g, '')
    .trim();
  return t.toUpperCase() === 'PASS' || (t.length < 40 && t.toUpperCase().startsWith('PASS') && t.slice(4).trim().startsWith('('));
}
