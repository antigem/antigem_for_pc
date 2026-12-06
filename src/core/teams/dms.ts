// A member's DMs: port of the app's data/teams/TeamTurns.kt for the chat screen (docs/teams/03-conversations.md § DMs).
// A DM is a normal chat of the member's agent shown in the chat view. Its first message (an empty chat linked to the
// member: Message, a face in an empty chat, Continue with a member) makes a new DM topic; every message of a member's
// chat goes with the member's setup (persona, team_mcp identity, access) and a hidden note (why it runs, "since you were
// last here", a handed-over chat), without the global context or Agent memory (members have their own). The turn is
// watched until it settles (its team tools answer only then), then the life log gets a line made by code.
// Not yet (later steps): fresh starts after a long idle (8.1b), growth feedback in the note (8.4).
import { randomBytes } from 'node:crypto';
import type { AgentKind, ChatMessage } from '../../../shared/model';
import { pathToUri } from '../paths';
import type { AgentBackend, ChatState, SendRequest, ThreadSetup } from '../types';
import { effectiveAccess, memberSetup, sharedTools } from './engine/setup';
import { Place, type Member, type TeamSession } from './models';
import { buildPersona, TOOL_LINES } from './run/persona';
import { countUsers, finalReply } from './run/runner';
import { clip, collapseHidden, estimateTokens, hiddenBlock, sinceLastHere, transcriptOf, whenText } from './run/turnNotes';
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

export class TeamDms {
  /** Turns being followed (session id → stop). */
  private tracking = new Map<string, () => void>();
  /** A handed-over chat waiting for the member's next new DM (member id → hidden text). */
  private carry = new Map<string, string>();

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
      tools: [TOOL_LINES.team_info, TOOL_LINES.team_note],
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

  /**
   * A message from the chat view. A member's chat (a session's chat, or a new chat linked to teamMember): the request
   * with the member's setup and hidden note, on its model / folder when it starts the chat; its turn is followed.
   * `text` is the user's words with their editor selections (no global context). null = not a member's chat.
   */
  prepareSend(req: SendRequest, agent: AgentKind, text: string, teamMember: string | null | undefined): SendRequest | null {
    const c = this.core;
    let row = c.db.sessionByNative(req.conversationId);
    let m: Member | null = row ? c.member(row.memberId) : null;
    let carry: string | null = null;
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
    const setup = this.setupFor(m, row.id);
    const notes: string[] = [];
    if (carry) notes.push(carry);
    else {
      const since = sinceLastHere(c.db.lifeSince(m.id, row.lastLifeSeq, 50, row.id));
      if (since) notes.push(since);
    }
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
    return out;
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
}
