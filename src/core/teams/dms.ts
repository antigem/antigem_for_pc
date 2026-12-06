// A member's DMs: port of the app's data/teams/TeamTurns.kt for the chat screen (docs/teams/03-conversations.md § DMs).
// A DM is a normal chat of the member's agent shown in the chat view. Its first message (an empty chat linked to the
// member: Message, a face in an empty chat, Continue with a member) makes a new DM topic; every message of a member's
// chat goes with the member's setup (persona, team_mcp identity, access) and a hidden note (why it runs, "since you were
// last here", a handed-over chat), without the global context or Agent memory (members have their own). The turn is
// watched until it settles (its team tools answer only then), then the life log gets a line made by code.
// A topic idle past its fresh-chat rule (Settings → Teams → Fresh chats), or one the user asked to "Start fresh now",
// continues in a new chat that starts with a summary of the old one (written by a hidden helper turn), its last lines
// and what the member did elsewhere; the view switches to it. Growth (8.4): the note hands over the feedback recorded
// for the member since its last turn, and a message in an existing topic that starts like a correction ("no, …") is
// recorded first, so it is handed over in this very turn (the app's Growth.onDmMessage / feedbackFor).
import { randomBytes, randomUUID } from 'node:crypto';
import os from 'node:os';
import type { AgentKind, ChatMessage } from '../../../shared/model';
import { pathToUri } from '../paths';
import type { AgentBackend, ChatState, SendRequest, ThreadSetup } from '../types';
import { effectiveAccess, memberSetup, sharedTools } from './engine/setup';
import { growthOf } from './growth/growth';
import { Place, type FreshCard, type Member, type MemberHealthView, type TeamSession } from './models';
import { buildPersona, TOOL_LINES } from './run/persona';
import { countUsers, finalReply, runTurn } from './run/runner';
import {
  clip,
  collapseHidden,
  estimateTokens,
  freshCardFor,
  hiddenBlock,
  lastLines,
  shouldStartFresh,
  sinceLastHere,
  summaryPrompt,
  transcriptOf,
  whenText,
} from './run/turnNotes';
import type { TeamCore } from './TeamCore';

/** A DM turn that never showed any work is over after this long (the send failed, the agent is down). */
const START_TIMEOUT_MS = 120_000;
/** Quiet this long after running = the turn is over. */
const SETTLE_MS = 2_000;
/** A turn is followed at most this long. */
const MAX_TURN_MS = 60 * 60_000;

export interface DmHostApi {
  backend(agent: AgentKind): AgentBackend | undefined;
  mcpUrl(path: string): string;
  mcpHeaders(): Record<string, string>;
  log(msg: string): void;
}

const newSessionId = () => `s_${randomBytes(6).toString('hex')}`;

/** What prepareSend gives the host: the request for the agent, and the chat the view moves to (a fresh start). */
export interface TeamSend {
  req: SendRequest;
  /** The message went to a fresh chat with a summary (not the chat on screen): show this one. */
  switchTo?: string | null;
}

export class TeamDms {
  /** Turns being followed (session id → stop). */
  private tracking = new Map<string, () => void>();
  /** A handed-over chat waiting for the member's next new DM (member id → hidden text). */
  private carry = new Map<string, string>();
  /** Topics whose next message starts fresh (chat ⋮ → Start fresh now): session ids. */
  private forceFresh = new Set<string>();

  constructor(
    private readonly core: TeamCore,
    private readonly api: DmHostApi,
  ) {}

  /** The setup of member m's session (persona from its files now, its token, its access). */
  setupFor(m: Member, sessionId: string): ThreadSetup {
    const c = this.core;
    const shared = sharedTools(m.agent);
    const globalAllowed = c.company.globalTools[m.agent] === 'allowed';
    const token = c.secret.token(sessionId);
    const persona = buildPersona({
      member: m,
      soul: c.files.readMemberFile(m.id, 'SOUL.md'),
      self: c.files.readMemberFile(m.id, 'SELF.md'),
      people: c.files.readMemberFile(m.id, 'PEOPLE.md'),
      memory: c.files.readMemberFile(m.id, 'MEMORY.md'),
      you: c.files.readYou(),
      teams: c.teams,
      teamNotes: Object.fromEntries(c.teams.map((t) => [t.id, c.files.readTeamNotes(t.id)])),
      roster: c.members,
      hasTools: !shared || globalAllowed,
      meToken: shared ? token : null,
      // "Facts (by the app): worked together 3× · …" next to each colleague (docs/teams/05-growth.md)
      stats: growthOf(c)?.statsFor(m.id),
      tools: [TOOL_LINES.team_info, TOOL_LINES.team_message, TOOL_LINES.team_task, TOOL_LINES.team_note, TOOL_LINES.team_later],
    });
    return memberSetup(m, sessionId, persona, token, effectiveAccess(m, c.company.raiseTo), {
      mcpUrl: (p) => this.api.mcpUrl(p),
      mcpHeaders: this.api.mcpHeaders(),
      globalAllowed,
    });
  }

  /** "Continue with a member…": the end of chat `title` goes hidden into memberId's next new DM. */
  handOver(memberId: string, title: string, messages: ChatMessage[]) {
    const tail = transcriptOf(messages, 12_000);
    this.carry.set(
      memberId,
      `The user handed you their chat "${title.slice(0, 80)}" to continue. Its end ("Member" = the agent that worked there, not you):\n\n${tail}\n\n` +
        'Say in two or three lines what you understood and what you would do next.',
    );
  }

  /** Chat ⋮ → Start fresh now: the member chat's next message continues in a fresh chat with a summary. */
  startFreshNext(nativeId: string): boolean {
    const s = this.core.db.sessionByNative(nativeId);
    if (!s || s.place !== Place.DM) return false;
    this.forceFresh.add(s.id);
    return true;
  }

  /**
   * A message from the chat view. A member's chat (a session's chat, or a new chat linked to teamMember): the request
   * with the member's setup and hidden note, on its model / folder when it starts the chat; its turn is followed. A
   * topic past its fresh-chat rule continues in a fresh chat (switchTo). `text` is the user's words with their editor
   * selections (no global context). null = not a member's chat. `onNote` tells the user what is going on.
   */
  async prepareSend(req: SendRequest, agent: AgentKind, text: string, teamMember: string | null | undefined, onNote?: (text: string) => void): Promise<TeamSend | null> {
    const c = this.core;
    let row = c.db.sessionByNative(req.conversationId);
    let m: Member | null = row ? c.member(row.memberId) : null;
    // a message in a topic that already exists (not the first message of a new DM) may be a correction
    const existing = !!row;
    let carry: string | null = null;
    let switchTo: string | null = null;
    if (row && m && row.place === Place.DM && !req.isNew) {
      // a fresh start: the old topic is summarized into the first turn of a new chat
      const h = c.health(m);
      const card = freshCardFor(c.company, m, h.model);
      const idle = Date.now() - (row.lastTurnAt > 0 ? row.lastTurnAt : row.createdAt);
      const forced = this.forceFresh.delete(row.id);
      if (forced || shouldStartFresh(card, Place.DM, idle, row.contextTokens)) {
        onNote?.(`${m.name}'s chat continues in a fresh chat with a summary…`);
        const sum = await this.carryOver(m, row, card, h, agent).catch((e) => {
          this.api.log(`[teams] fresh start summary: ${(e as Error).message}`);
          return null;
        });
        if (sum) {
          const old = row;
          c.db.putSession({ ...old, archived: true });
          c.db.addActivity('fresh', `${m.name}'s chat started fresh (it was ~${Math.round(old.contextTokens / 1000)}k tokens, idle ${Math.round(idle / 60_000)} min)`, { memberId: m.id });
          const now = Date.now();
          row = {
            ...old,
            id: newSessionId(),
            nativeChatId: randomUUID(),
            setupHash: '',
            contextTokens: 0,
            lastLineSeq: 0,
            // the fresh chat knows everything up to now through its carry-over
            lastLifeSeq: c.db.lastLifeSeq(m.id),
            freshFrom: old.id,
            freshCount: old.freshCount + 1,
            archived: false,
            createdAt: now,
            lastTurnAt: 0,
          };
          c.db.putSession(row);
          carry = sum;
          switchTo = row.nativeChatId;
          req = { ...req, conversationId: row.nativeChatId, isNew: true };
        } else if (forced) onNote?.(`Could not read ${m.name}'s chat for a summary: it continues as it is`);
      }
    }
    if (!row) {
      if (!teamMember || !req.isNew) return null;
      m = c.member(teamMember);
      if (!m || m.agent !== agent) return null;
      const now = Date.now();
      row = {
        id: newSessionId(),
        memberId: m.id,
        agent: m.agent,
        nativeChatId: req.conversationId,
        place: Place.DM,
        title: `◆ ${m.name} · DM`,
        listed: true,
        setupHash: '',
        contextTokens: 0,
        lastLifeSeq: 0,
        lastLineSeq: 0,
        freshFrom: null,
        freshCount: 0,
        archived: false,
        createdAt: now,
        lastTurnAt: 0,
      };
      carry = this.carry.get(m.id) ?? null;
      this.carry.delete(m.id);
      c.db.putSession(row);
      c.db.addActivity('dm', `You started a chat with ${m.name}`, { memberId: m.id });
    }
    if (!m) return null;
    // Antigravity members: the one-time question about its global Teams tools (Needs you)
    c.askGlobalToolsOnce(m.agent);
    const setup = this.setupFor(m, row.id);
    const growth = growthOf(c);
    // "no, that's wrong…": recorded, and handed over with the nudge in this very turn (docs/teams/05-growth.md)
    if (existing) growth?.onDmMessage(m, collapseHidden(text));
    const notes: string[] = [];
    if (carry) notes.push(carry);
    else {
      const since = sinceLastHere(c.db.lifeSince(m.id, row.lastLifeSeq, 50, row.id));
      if (since) notes.push(since);
    }
    const feedback = growth?.feedbackFor(m);
    if (feedback) notes.push(feedback);
    notes.push('The user writes to you in your DM.');
    const out: SendRequest = { ...req, text: hiddenBlock(notes.join('\n\n')) + text, setup };
    if (req.isNew) {
      const h = c.health(m);
      const model = h.model.trim() || m.talk.model.trim();
      if (model) out.modelId = model;
      const effort = h.effort.trim() || m.talk.effort.trim();
      if (effort) out.effort = effort;
      if (m.folder?.trim()) out.workspaceUri = pathToUri(m.folder.trim());
    }
    this.follow(m, row, setup, agent, collapseHidden(text));
    return { req: out, switchTo };
  }

  /** Summary + last lines (+ life log) of the old topic for a fresh chat's first turn; null when it can't be read. */
  private async carryOver(m: Member, old: TeamSession, card: FreshCard, h: MemberHealthView, agent: AgentKind): Promise<string | null> {
    const be = this.api.backend(agent);
    if (!be) return null;
    let msgs: ChatMessage[] = [];
    for (let i = 0; i < 16; i++) {
      try {
        msgs = be.getState(old.nativeChatId).messages;
      } catch {
        msgs = [];
      }
      if (msgs.length) break;
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!msgs.length) return null;
    const summary = await this.summarize(m, transcriptOf(msgs), card, h, be, agent);
    if (!summary) return null;
    const out = ['This chat continues an earlier chat with the user (it got long, so it was summarized).', 'Summary of the earlier chat:', summary.trim()];
    const tail = lastLines(msgs, card.keepLines);
    if (tail.trim()) out.push('', 'Its last lines, word for word:', tail);
    if (card.withLifeLog) {
      const since = sinceLastHere(this.core.db.lifeSince(m.id, old.lastLifeSeq, 50, old.id));
      if (since) out.push('', since);
    }
    return out.join('\n').trim();
  }

  /** One short hidden helper turn on the member's agent (its summary model or talk model) that writes the summary. */
  private async summarize(m: Member, transcript: string, card: FreshCard, h: MemberHealthView, be: AgentBackend, agent: AgentKind): Promise<string | null> {
    const c = this.core;
    const chatId = randomUUID();
    // the helper's chat is a member session nobody sees (out of the chat list, never notifies)
    c.db.putSession({
      id: `h_${randomBytes(6).toString('hex')}`,
      memberId: m.id,
      agent: m.agent,
      nativeChatId: chatId,
      place: Place.HELPER,
      title: '◆ summary',
      listed: false,
      setupHash: '',
      contextTokens: 0,
      lastLifeSeq: 0,
      lastLineSeq: 0,
      freshFrom: null,
      freshCount: 0,
      archived: true,
      createdAt: Date.now(),
      lastTurnAt: 0,
    });
    try {
      const res = await runTurn({
        backend: be,
        agent,
        chatId,
        isNew: true,
        text: `You write short, faithful summaries of chats. No tools.\n\n${summaryPrompt(m.name, transcript, card.summaryTokens)}`,
        modelId: card.summaryModel.trim() || h.model.trim() || m.talk.model.trim() || null,
        folder: m.folder?.trim() || os.homedir(),
        access: 'talk',
        cancelled: () => false,
        isRunning: agent === 'AGY' ? () => !!be.conversations().find((x) => x.id === chatId)?.isRunning : undefined,
        reask: false,
        settleMs: 300,
        timeoutMs: 180_000,
      });
      return res.text.trim() && !res.cancelled ? res.text.trim() : null;
    } finally {
      setTimeout(() => void be.conversationAction(chatId, 'delete').catch(() => undefined), 1500);
    }
  }

  /** Marks the turn live (team tools answer), shows the member working, and writes the life log when it settles. */
  private follow(m: Member, row: TeamSession, setup: ThreadSetup, agent: AgentKind, asked: string) {
    const be = this.api.backend(agent);
    const c = this.core;
    this.tracking.get(row.id)?.();
    c.db.turnStarted(row.id);
    c.working.set(m.id, 'in a DM with you');
    c.bump();
    if (!be) return;
    let state: ChatState | null = null;
    const unsub = be.subscribe(row.nativeChatId, (s) => (state = s));
    const started = Date.now();
    // a turn too quick to be seen streaming still counts once its reply is there
    let usersBefore = -1;
    try {
      usersBefore = countUsers(be.getState(row.nativeChatId));
    } catch {
      /* not loaded yet: only streaming counts */
    }
    let ran = false;
    let quiet = 0;
    let done = false;
    const stop = () => {
      if (done) return;
      done = true;
      clearInterval(timer);
      unsub();
      if (this.tracking.get(row.id) === stop) this.tracking.delete(row.id);
      c.db.turnEnded(row.id);
      if (c.working.get(m.id) === 'in a DM with you') c.working.delete(m.id);
      try {
        this.afterTurn(m, row.id, setup, asked, ran ? (state as ChatState | null) : null, agent);
      } catch (e) {
        this.api.log(`[teams] after a DM turn: ${(e as Error).message}`);
      }
      c.bump();
    };
    const timer = setInterval(() => {
      const s = state as ChatState | null;
      const running = agent === 'AGY' && !!be.conversations().find((x) => x.id === row.nativeChatId)?.isRunning;
      if (s?.isStreaming || s?.approvals.length || s?.question || running) {
        ran = true;
        quiet = 0;
        return;
      }
      if (!ran && s && usersBefore >= 0 && countUsers(s) > usersBefore && s.messages[s.messages.length - 1]?.role === 'ASSISTANT') ran = true;
      if (Date.now() - started > MAX_TURN_MS) return stop();
      if (!ran && Date.now() - started < START_TIMEOUT_MS) return;
      quiet ||= Date.now();
      if (!ran || Date.now() - quiet > SETTLE_MS) stop();
    }, 500);
    this.tracking.set(row.id, stop);
  }

  /** The life log line (made by code, never asked from the model) and the session's bookkeeping after a turn. */
  private afterTurn(m: Member, sessionId: string, setup: ThreadSetup, asked: string, st: ChatState | null, agent: AgentKind) {
    const c = this.core;
    const row = c.db.session(sessionId);
    if (!row) return;
    const msgs = st?.messages ?? [];
    const lastUser = msgs.map((x) => x.role).lastIndexOf('USER');
    const reply = msgs
      .slice(lastUser + 1)
      .filter((x) => x.role === 'ASSISTANT')
      .map((x) => x.content)
      .join('\n');
    const text = reply ? finalReply(reply).text.replace(new RegExp(`^\\[${m.name}\\]\\s*`), '').trim() : '';
    const place = `DM "${clip(this.topicName(row, agent), 40)}"`;
    const q = clip(asked, 120);
    c.db.addLife(m.id, place, text ? `the user asked: "${q}" · you answered: "${clip(text, 220)}"` : `the user asked: "${q}" · the turn ended without an answer`, row.id);
    const tokens = msgs.length ? estimateTokens(msgs, setup.instructions.length) : row.contextTokens;
    c.db.putSession({ ...row, setupHash: setup.key, lastTurnAt: Date.now(), lastLifeSeq: c.db.lastLifeSeq(m.id), contextTokens: tokens });
    c.db.addUsage({ turnId: `u_${randomBytes(5).toString('hex')}`, memberId: m.id, place: 'user', tokensIn: 0, tokensOut: 0, tokensCached: 0 });
    // no credits, signed out, model gone: the member shows "can't work" for a while (the app's TeamCore.afterTurn)
    c.afterTurn(m.id, !!text, text ? null : (st?.error ?? null));
  }

  /** A DM topic's name for the life log: its chat's title, else when it started. */
  private topicName(s: TeamSession, agent: AgentKind): string {
    const t = this.api.backend(agent)?.conversations().find((x) => x.id === s.nativeChatId)?.title?.trim();
    return t && t !== 'New Chat' && !t.startsWith('◆') ? t : `started ${whenText(s.createdAt)}`;
  }

  /** Stops following every turn (the window closes). */
  dispose() {
    for (const stop of [...this.tracking.values()]) stop();
  }

  /**
   * A colleague answered what m asked from its DM row (a side chat, 8.2): the member continues there, in the DM's own
   * chat (the user sees it), with the answers in the hidden note and "↪ A colleague answered" as the visible message
   * (the app's TeamTurns.answerInDm). Resolves when the turn settled.
   */
  async answerInDm(m: Member, row: TeamSession, answers: string): Promise<void> {
    const c = this.core;
    const agent = m.agent as AgentKind;
    const be = this.api.backend(agent);
    if (!be) throw new Error(`${m.name}'s agent is not on this computer`);
    const setup = this.setupFor(m, row.id);
    const notes: string[] = [];
    const since = sinceLastHere(c.db.lifeSince(m.id, row.lastLifeSeq, 50, row.id));
    if (since) notes.push(since);
    const feedback = growthOf(c)?.feedbackFor(m);
    if (feedback) notes.push(feedback);
    notes.push(`${answers}\nContinue where you left off with the user.`);
    // its history loads first, so the agent resumes it
    let state: ChatState | null = null;
    const unsub = be.subscribe(row.nativeChatId, (s) => (state = s));
    try {
      try {
        state = be.getState(row.nativeChatId);
      } catch {
        state = null;
      }
      const until = Date.now() + 10_000;
      while (Date.now() < until && (!state || (state as ChatState).isLoading)) await new Promise((r) => setTimeout(r, 200));
    } finally {
      unsub();
    }
    this.follow(m, row, setup, agent, `(a colleague's answer came back: ${answers.slice(0, 100)})`);
    const stop = this.tracking.get(row.id);
    try {
      await be.send({ conversationId: row.nativeChatId, isNew: false, text: hiddenBlock(notes.join('\n\n')) + '↪ A colleague answered', attachments: [], modelId: null, workspaceUri: null, setup });
    } catch (e) {
      stop?.();
      throw e;
    }
    while (stop && this.tracking.get(row.id) === stop) await new Promise((r) => setTimeout(r, 300));
  }
}
