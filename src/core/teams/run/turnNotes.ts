// The changing part of a member's turn: port of the app's data/teams/run/TurnNotes.kt (docs/teams/02-runtime.md § What
// a member gets in a turn) — "since you were last here", and the fresh-chat rules (§ Fresh chats) with the helpers
// that size a session and write its transcript for a summary.
import type { ChatMessage } from '../../../../shared/model';
import { defaultFreshCard, type CompanySettings, type FreshCard, type LifeLine, type Member, Place } from '../models';
import { finalReply } from './runner';

const pad = (n: number) => String(n).padStart(2, '0');
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** "14:05" today, "Mon 14:05" another day. */
export function whenText(at: number, now = Date.now()): string {
  const d = new Date(at);
  const n = new Date(now);
  const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
  return d.toDateString() === n.toDateString() ? hm : `${DAYS[d.getDay()]} ${hm}`;
}

/**
 * "Since you were last here": the member's life lines written elsewhere since this session's last turn, newest last,
 * at most maxLines / maxChars; older ones folded into "…and N earlier things". Null when there are none.
 */
export function sinceLastHere(lines: LifeLine[], now = Date.now(), maxLines = 8, maxChars = 1_500): string | null {
  if (!lines.length) return null;
  const shown: string[] = [];
  let chars = 0;
  for (const l of [...lines].reverse()) {
    const line = `${whenText(l.at, now)} ${l.place} · ${l.text}`;
    if (shown.length >= maxLines || chars + line.length > maxChars) break;
    shown.push(line);
    chars += line.length + 1;
  }
  const earlier = lines.length - shown.length;
  const out = ['Since you were last in this chat, elsewhere you:'];
  if (earlier > 0) out.push(`…and ${earlier} earlier things`);
  for (const s of shown.reverse()) out.push(`- ${s}`);
  return out.join('\n').trim();
}

/** Hidden blocks (`<antigem-expansion …>`) out of a message, the way the chat shows it. */
export function collapseHidden(text: string): string {
  return text.replace(/<antigem-expansion\b[^>]*>[\s\S]*?<\/antigem-expansion>/g, ' ').replace(/\s+/g, ' ').trim();
}

/** A hidden block the chat does not show (the app's PromptExpansion.hidden). */
export function hiddenBlock(notes: string): string {
  return `<antigem-expansion command="">\n${notes}\n</antigem-expansion>\n\n`;
}

export function clip(s: string, max: number): string {
  const t = s.trim().replace(/\s+/g, ' ');
  return t.length <= max ? t : `${t.slice(0, max - 1).trimEnd()}…`;
}

// ------------------------------------------------------------------ fresh chats

/** The member's own card, else a card for its model, else its agent's card, else the defaults. */
export function freshCardFor(company: CompanySettings, member: Member, model: string): FreshCard {
  return member.fresh ?? company.fresh[`${member.agent}:${model}`] ?? company.fresh[member.agent] ?? defaultFreshCard();
}

export function freshAppliesTo(card: FreshCard, place: string): boolean {
  if (place === Place.DM) return card.dms;
  if (place === Place.CHAT) return card.chats;
  if (place === Place.SIDE) return card.side;
  if (place === Place.TASK) return card.tasks;
  return false;
}

/** Start fresh before this turn? idleMs since the session's last turn, tokens its last known size. */
export function shouldStartFresh(card: FreshCard, place: string, idleMs: number, tokens: number): boolean {
  if (!freshAppliesTo(card, place) || card.mode === 'continue') return false;
  const first = card.rules[0];
  if (!first) return false;
  if (card.mode === 'fresh') return idleMs >= first.idleMinutes * 60_000;
  if (card.hardLimitTokens > 0 && tokens >= card.hardLimitTokens) return true;
  if (tokens < card.neverBelowTokens) return false;
  return card.rules.some((r) => idleMs >= r.idleMinutes * 60_000 && tokens >= r.minTokens);
}

/** A session's size when the agent reports none: about 4 characters a token over everything in its messages. */
export function estimateTokens(messages: ChatMessage[], persona = 0): number {
  let chars = persona;
  for (const m of messages) {
    chars += m.content.length;
    chars += m.thoughtText?.length ?? 0;
    for (const t of m.toolCalls ?? []) chars += (t.command?.length ?? 0) + (t.output?.length ?? 0);
  }
  return Math.floor(chars / 4);
}

/** What the helper is asked to write from the old chat. */
export function summaryPrompt(memberName: string, transcript: string, summaryTokens: number): string {
  return (
    `Summarize this chat between the user and ${memberName} so ${memberName} can continue it in a new chat. Keep decisions, ` +
    `open questions, file names, numbers and what was promised. About ${Math.floor((summaryTokens * 3) / 4)} words at most. Write only the ` +
    `summary.\n\n${transcript}`
  );
}

/** The chat as plain lines (final words only, newest kept when too long). */
export function transcriptOf(messages: ChatMessage[], maxChars = 60_000): string {
  const lines: string[] = [];
  for (const m of messages) {
    const who = m.role === 'USER' ? 'User' : m.role === 'ASSISTANT' ? 'Member' : null;
    if (!who) continue;
    const text = m.role === 'ASSISTANT' ? finalReply(m.content).text : collapseHidden(m.content);
    if (text.trim()) lines.push(`${who}: ${text.trim()}`);
  }
  const all = lines.join('\n\n');
  return all.length <= maxChars ? all : `…${all.slice(all.length - maxChars)}`;
}

/** The newest n lines of the old chat, word for word. */
export function lastLines(messages: ChatMessage[], n: number): string {
  return n <= 0 ? '' : transcriptOf(messages).split('\n\n').slice(-n).join('\n\n');
}
