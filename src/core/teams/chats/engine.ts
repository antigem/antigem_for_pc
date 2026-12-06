// Turn-taking in groups, team chats and side chats: port of the app's data/teams/chats/ChatEngine.kt (docs/teams/
// 03-conversations.md § Turn-taking): one round of answers per user message, one speaker at a time, chains of
// @mentions (≤ 3 hops), ≤ 6 member lines per user message, the user's queued messages, holds and Stop. Members act
// only on letters (mail/scheduler.ts runs them; chats/turns.ts is one member's turn).
// Runs in the window that runs members. Rounds live in memory; each chat's {speaking, queued} is mirrored into the
// store (rounds.json) on every change, so every window's Teams page shows "Raj is answering…" and the queue strip.
// `/task @Name|@Team …` gives the user's task (tasks/engine.ts) with its card in the chat.
// A user reply to a member's line that starts like a correction is growth feedback for that member (8.4). VS Code has
// no notifications.
import { randomBytes } from 'node:crypto';
import { ChatKind, Place, type ChatLine, type Letter, type Member, type RoundView, type TeamChat } from '../models';
import type { TeamChatsApi, TeamCore } from '../TeamCore';
import type { Scheduler } from '../mail/scheduler';
import type { TaskEngine } from '../tasks/engine';
import { growthOf } from '../growth/growth';
import * as Router from './router';

export const MAX_HOPS = 3;
export const MAX_LINES_PER_ROUND = 6;
/** Member lines in a side chat since the user last read it. */
export const MAX_SIDE_LINES = 6;
/** team_message calls a member may make in a minute. */
const MESSAGES_PER_MINUTE = 6;

const letterId = () => `l_${randomBytes(6).toString('hex')}`;

class Round {
  /** member → why it is woken */
  readonly queue: [string, string][] = [];
  hops = 0;
  lines = 0;
  speaking: string | null = null;

  constructor(
    readonly chatId: string,
    readonly userSeq: number,
    readonly everyone: boolean,
    readonly addressed: Set<string>,
  ) {}
}

export class ChatEngine implements TeamChatsApi {
  private readonly rounds = new Map<string, Round>();
  /** Chat id → the user's messages waiting for the speaker to finish (the strip above the composer). */
  private readonly queued = new Map<string, string[]>();
  private readonly messageTimes = new Map<string, number[]>();
  /** Set by attachChats (the engine and the scheduler need each other). */
  scheduler: Scheduler | null = null;
  /** Set by attachChats: `/task` gives tasks with it. */
  tasks: TaskEngine | null = null;

  constructor(private readonly core: TeamCore) {}

  /** Chat id → the member speaking now (the "Raj is answering…" row). */
  speaking(): Record<string, string> {
    const out: Record<string, string> = {};
    for (const [k, r] of this.rounds) if (r.speaking) out[k] = r.speaking;
    return out;
  }

  /** The user's messages waiting in chatId. */
  queuedIn(chatId: string): string[] {
    return [...(this.queued.get(chatId) ?? [])];
  }

  private kick() {
    this.scheduler?.kick();
  }

  /** Every window sees this chat's round (rounds.json). */
  private mirror(chatId: string) {
    const r = this.rounds.get(chatId);
    const q = this.queued.get(chatId) ?? [];
    const view: RoundView | null = r || q.length ? { speaking: r?.speaking ?? null, queued: [...q] } : null;
    this.core.db.putRound(chatId, view);
  }

  private post(l: Omit<Letter, 'id' | 'createdAt'>) {
    this.core.db.addLetter({ ...l, id: letterId(), createdAt: Date.now() });
    this.core.bump();
  }

  private addLine(l: Omit<ChatLine, 'seq' | 'createdAt' | 'mentions' | 'level'> & Partial<Pick<ChatLine, 'mentions' | 'level'>>): number {
    return this.core.db.addLine({ mentions: [], level: 0, ...l, createdAt: Date.now() });
  }

  // ------------------------------------------------------------------ the user

  /** The user writes in chatId (a group, team chat, or a side chat they joined). */
  postUser(chatId: string, text: string, replyTo: number | null = null) {
    const c = this.core;
    const chat0 = c.db.chat(chatId);
    if (!chat0) throw new Error('This chat is gone');
    let chat = chat0;
    if (chat0.kind === ChatKind.SIDE) {
      chat = { ...chat0, kind: ChatKind.GROUP, hostId: chat0.memberIds[0] ?? null };
      c.db.putChat(chat);
    }
    // "/task @Raj fix the login": a task for that member (or team, or the host), its card in this chat
    if (/^\/task /i.test(text.trimStart())) {
      const body = text.trimStart().slice(6).trim();
      const mt = Router.mentions(body, c.members, c.teams);
      const to = mt.teams[0] ?? mt.members[0] ?? chat.hostId ?? chat.memberIds[0];
      if (!to) return;
      this.addLine({ chatId, speaker: 'user', text });
      const brief = body.replace(/(?<![\w@])@[\p{L}\p{N}_-]+\s*/gu, '').trim() || body;
      try {
        if (!this.tasks) throw new Error('Teams runs in another VS Code window');
        this.tasks.create({ requester: 'user', requesterSession: null, to, title: '', brief, cardChat: chatId, userWords: text });
      } catch (e) {
        this.note(chatId, `Could not make the task: ${(e as Error).message}`, null);
      }
      c.bump();
      return;
    }
    if (this.rounds.get(chatId)?.speaking) {
      this.queued.set(chatId, [...(this.queued.get(chatId) ?? []), text]);
      this.mirror(chatId);
      c.bump();
      return;
    }
    this.startRound(chat, text, replyTo);
  }

  dropQueued(chatId: string, index: number) {
    const list = [...(this.queued.get(chatId) ?? [])];
    if (index >= 0 && index < list.length) list.splice(index, 1);
    if (list.length) this.queued.set(chatId, list);
    else this.queued.delete(chatId);
    this.mirror(chatId);
    this.core.bump();
  }

  private startRound(chat: TeamChat, text: string, replyTo: number | null) {
    const c = this.core;
    const seq = this.addLine({ chatId: chat.id, speaker: 'user', text, replyTo });
    c.db.putChat({ ...chat, lastReadSeq: seq, updatedAt: Date.now() });
    const replied = replyTo != null ? c.db.line(replyTo) : null;
    const replySpeaker = replied && replied.chatId === chat.id ? replied.speaker : null;
    // a reply that starts like a correction is feedback for that member (docs/teams/05-growth.md)
    if (replied && replySpeaker && c.members.some((x) => x.id === replySpeaker)) growthOf(c)?.onChatReply(chat, replied, text);
    const pick = Router.pick(chat, text, replySpeaker, c.members, c.teams, (id) => this.unavailable(id));
    for (const n of pick.notes) this.note(chat.id, n, seq);
    const round = new Round(chat.id, seq, pick.everyone, new Set(pick.responders));
    for (const id of pick.responders) {
      const why = pick.everyone
        ? 'The user asked everyone in this chat. Say only what is new compared with what others already said; answer PASS alone if you have nothing to add.'
        : replySpeaker === id
          ? 'The user replied to your line.'
          : id === chat.hostId && pick.responders.length === 1 && !text.includes('@')
            ? 'You host this chat: answer the user. Pull a colleague in by writing @Name when they own the topic.'
            : 'The user mentioned you.';
      round.queue.push([id, why]);
    }
    this.rounds.set(chat.id, round);
    c.bump();
    this.next(chat.id);
  }

  // ------------------------------------------------------------------ rounds

  private next(chatId: string) {
    const c = this.core;
    const round = this.rounds.get(chatId);
    if (!round) return;
    round.speaking = null;
    // the user wrote meanwhile: their messages go out together and start a new round
    const waiting = this.queued.get(chatId) ?? [];
    if (waiting.length) {
      this.queued.delete(chatId);
      this.rounds.delete(chatId);
      this.mirror(chatId);
      const chat = c.db.chat(chatId);
      if (chat) this.startRound(chat, waiting.join('\n\n'), null);
      return;
    }
    if (round.lines >= MAX_LINES_PER_ROUND && round.queue.length) {
      round.queue.length = 0;
      this.note(chatId, 'The team is waiting for you.', round.userSeq, 1);
    }
    const item = round.queue.shift();
    if (!item) {
      this.rounds.delete(chatId);
      this.mirror(chatId);
      c.bump();
      return;
    }
    const [memberId, why] = item;
    round.speaking = memberId;
    this.mirror(chatId);
    this.post({ to: memberId, kind: 'message', chatId, from: 'core', text: why, priority: 2, rootId: String(round.userSeq) });
    this.kick();
  }

  /**
   * A member's turn in chatId ended with text (null: it failed with error, or it was stopped: both null). Posts its
   * line, follows its @mentions, and moves the round on; a side-chat answer goes back to whoever asked.
   */
  onMemberSpoke(chatId: string, m: Member, text: string | null, digest: string | null, letters: Letter[], error: string | null) {
    const c = this.core;
    const chat = c.db.chat(chatId);
    if (!chat) return;
    const round = this.rounds.get(chatId);
    const pass = text !== null && Router.isPass(text);
    if (text !== null && text.trim() && !pass) {
      const level =
        chat.kind === ChatKind.SIDE
          ? 0
          : // the outcome of work handed out for the user: the one message they hear about
            letters.some((l) => l.kind === 'report')
            ? 2
            : !round
              ? 1
              : round.everyone
                ? round.lines === 0
                  ? 2
                  : 1
                : round.addressed.has(m.id) && round.hops === 0
                  ? 2
                  : 1;
      const named = Router.mentions(text, c.members, c.teams).members;
      this.addLine({ chatId, speaker: m.id, text, mentions: named, digest, level, round: round?.userSeq ?? null });
      c.db.putChat({ ...(c.db.chat(chatId) ?? chat), updatedAt: Date.now() });
      if (round) {
        round.lines++;
        if (chat.kind !== ChatKind.SIDE && round.hops < MAX_HOPS) {
          const pulled = Router.chained(chat, m.id, text, c.members, c.teams).filter((id) => !round.queue.some(([q]) => q === id) && this.unavailable(id) === null);
          if (pulled.length) {
            round.hops++;
            for (const id of pulled) round.queue.push([id, `${m.name} mentioned you in this chat.`]);
          }
        }
      }
    } else if (error !== null) {
      this.note(chatId, `${m.name} could not answer: ${error.slice(0, 160)}`, round?.userSeq ?? null);
    }
    // a side-chat question: the answer resumes the asker where it asked
    for (const l of letters) {
      const back = l.replyToSession;
      if (!back || l.from === 'user' || l.from === 'core') continue;
      const asker = c.member(l.from);
      if (!asker) continue;
      const answer =
        text === null ? `${m.name} could not answer (${(error ?? 'stopped').slice(0, 100)}).` : pass ? `${m.name} had nothing to add.` : `${m.name} answered in your side chat: "${text}"`;
      // asked from its task: the answer is news on that task (it keeps the task open until read)
      const from = c.db.session(back);
      const taskId = from?.place === Place.TASK ? (from.taskId ?? null) : null;
      this.post({ to: asker.id, kind: 'answer', from: m.id, text: answer, replyToSession: back, taskId, priority: 3 });
    }
    if (round && round.speaking === m.id) this.next(chatId);
    else c.bump();
    this.kick();
  }

  /** Stop: the speaker stops, nobody else answers this message, the queue is cleared. */
  stop(chatId: string) {
    const round = this.rounds.get(chatId);
    this.rounds.delete(chatId);
    this.queued.delete(chatId);
    const db = this.core.db;
    const list = db.pendingLetters().filter((l) => l.chatId === chatId);
    if (list.length) db.markDelivered(list.map((l) => l.id));
    if (round?.speaking) this.scheduler?.stopTurn(round.speaking, chatId);
    this.mirror(chatId);
    this.core.bump();
  }

  hold(chatId: string, memberId: string, on: boolean) {
    const chat = this.core.db.chat(chatId);
    if (!chat) return;
    const holds = on ? [...new Set([...chat.holds, memberId])] : chat.holds.filter((x) => x !== memberId);
    this.core.db.putChat({ ...chat, holds });
    this.core.bump();
  }

  continueHeld() {
    this.scheduler?.continueHeld();
  }

  dropHeld() {
    this.scheduler?.dropHeld();
  }

  // ------------------------------------------------------------------ members writing (team_message)

  /** At most 6 team_message calls a minute per member (the app's TeamCore.allowMessage). */
  allowMessage(memberId: string, now = Date.now()): boolean {
    const q = (this.messageTimes.get(memberId) ?? []).filter((t) => now - t <= 60_000);
    if (q.length >= MESSAGES_PER_MINUTE) {
      this.messageTimes.set(memberId, q);
      return false;
    }
    q.push(now);
    this.messageTimes.set(memberId, q);
    return true;
  }

  /**
   * from writes text to toWho from its session sessionId (docs/teams/03-conversations.md § Side chats): a colleague
   * (side chat, the answer comes back as a turn where it asked), a team (its chat, the lead answers), or a chat it is
   * in. Returns what the tool tells the member.
   */
  memberWrites(from: Member, sessionId: string, toWho: string, text: string): string {
    const c = this.core;
    const members = c.members;
    const bare = toWho.replace(/^@/, '').trim();
    const target = members.find((m) => m.name.toLowerCase() === bare.toLowerCase() || m.id === toWho);
    if (target) {
      if (target.id === from.id) return "That's you.";
      const side = this.sideChatOf(from.id, target.id);
      const since = c.db.lines(side.id, side.lastReadSeq, 50).filter((l) => l.speaker !== 'user').length;
      if (since >= MAX_SIDE_LINES) return `You and ${target.name} already wrote ${since} lines without the user. Stop here and tell your requester what you agreed.`;
      const why = this.unavailable(target.id);
      if (why !== null) return `${target.name} can't answer now (${why}). Ask your lead, or go on without them.`;
      this.addLine({ chatId: side.id, speaker: from.id, text, level: 0 });
      this.post({ to: target.id, kind: 'message', chatId: side.id, from: from.id, text: `${from.name} wrote to you in your side chat.`, replyToSession: sessionId, priority: 4 });
      c.db.addActivity('side', `${from.name} → ${target.name}: ${text.slice(0, 100)}`, { memberId: from.id, chatId: side.id });
      this.kick();
      return `Sent to ${target.name}. The answer comes back as your next turn here. End your turn now if you need it to go on.`;
    }
    const flat = (s: string) => s.split(' ').join('').toLowerCase();
    const team = c.teams.find((t) => flat(t.name) === flat(toWho.replace(/^@/, '')));
    const chat =
      (team ? c.db.chats().find((x) => x.kind === ChatKind.TEAM && x.teamId === team.id) : undefined) ??
      c.db.chats().find((x) => (x.id === toWho || x.title.toLowerCase() === toWho.toLowerCase()) && x.memberIds.includes(from.id));
    if (chat) {
      const lead = team?.lead;
      const leadName = lead ? members.find((m) => m.id === lead)?.name : undefined;
      const withLead = lead && leadName && lead !== from.id && !text.includes('@') ? `@${leadName} ${text}` : text;
      this.addLine({ chatId: chat.id, speaker: from.id, text: withLead, level: 1, mentions: Router.mentions(withLead, members, c.teams).members });
      const pulled = Router.chained(chat, from.id, withLead, members, c.teams).filter((id) => this.unavailable(id) === null);
      for (const id of pulled)
        this.post({ to: id, kind: 'message', chatId: chat.id, from: from.id, text: `${from.name} mentioned you in this chat.`, replyToSession: sessionId, priority: 4 });
      c.bump();
      this.kick();
      return pulled.length
        ? `Posted in ${chat.title}; ${pulled.map((id) => members.find((m) => m.id === id)?.name ?? id).join(', ')} will answer. The answer comes back as your next turn here.`
        : `Posted in ${chat.title}.`;
    }
    return `Nobody, no team and no chat of yours is called "${toWho}". Colleagues: ${members
      .filter((m) => m.id !== from.id)
      .map((m) => m.name)
      .join(', ')}.`;
  }

  /** The side chat of exactly these two members (made the first time). */
  sideChatOf(a: string, b: string): TeamChat {
    const c = this.core;
    const ids = [a, b].sort();
    const same = (x: string[]) => {
      const s = [...x].sort();
      return s.length === ids.length && s.every((v, i) => v === ids[i]);
    };
    const found = c.db.chats().find((x) => (x.kind === ChatKind.SIDE || x.kind === ChatKind.GROUP) && same(x.memberIds) && x.title.startsWith('◇'));
    if (found) return found;
    const names = ids.map((id) => c.member(id)?.name ?? id);
    const now = Date.now();
    const chat: TeamChat = {
      id: `c_${randomBytes(5).toString('hex')}`,
      kind: ChatKind.SIDE,
      title: `◇ ${names.join(' & ')}`,
      memberIds: ids,
      hostId: null,
      teamId: null,
      mutedUntil: 0,
      notifyMode: 'default',
      lastReadSeq: 0,
      holds: [],
      createdAt: now,
      updatedAt: now,
    };
    c.db.putChat(chat);
    return chat;
  }

  /** Why memberId can't answer now (null: it can; busy elsewhere still can, it answers when free). */
  unavailable(memberId: string): string | null {
    const m = this.core.member(memberId);
    if (!m) return 'deleted';
    if (this.core.isPaused(m)) return 'paused';
    const h = this.core.health(m);
    return h.ok ? null : h.reason;
  }

  private note(chatId: string, text: string, round: number | null, level = 0) {
    this.addLine({ chatId, speaker: 'core', text, level, round });
    this.core.bump();
  }

  /** The window stops running members: nothing is speaking here any more (other windows stop showing it). */
  dispose() {
    this.rounds.clear();
    this.queued.clear();
  }
}
