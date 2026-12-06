// The Teams core in the extension host: port of the app's data/teams/TeamCore.kt (the only entry for the UI). Phase 8.0
// holds the company, members and teams (files) and the store (store/teamsStore.ts); member turns, chats, tasks,
// growth, safety and routines join it in 8.1 – 8.7 (docs/app-parity/04-teams.md, 06-phases.md).
//
// Several VS Code windows: every window reads the same ~/.antigem/teams and may change members / teams (whole-file
// atomic writes); only the leader window (the one that owns the MCP port) will run members. A write stamps
// `.changed`; the other windows see the stamp and reload, so every Teams page stays current.
import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {
  Access,
  ChatKind,
  type CompanySettings,
  defaultLook,
  type Member,
  type MemberDetailView,
  type MemberHealthView,
  type NewMember,
  Place,
  type Team,
  type TeamChat,
  type TeamsAction,
  type GrowthRow,
  type TeamSession,
  type TeamsSnapshot,
} from './models';
import { MEMBER_FILES, TeamFiles, teamsRoot } from './store/teamFiles';
import { TeamsStore } from './store/teamsStore';
import { TeamSecret } from './secret';
import { writeAtomic } from './store/fsx';
import type { TeamBroker } from './safety/broker';
import { usedToday } from './safety/budget';
import { answerNeed, SETUP_NEED } from './safety/needs';
import * as Routines from './timers/routines';
import * as Share from './share/teamShare';
import { sharedTools } from './engine/setup';

/** Agents a member can run on in VS Code (DeepSeek Harness joins in Phase 9). */
export const MEMBER_AGENTS = ['CLAUDE', 'CODEX', 'OPENCODE', 'AGY'] as const;

const AGENT_NAMES: Record<string, string> = {
  CLAUDE: 'Claude Code',
  CODEX: 'Codex',
  OPENCODE: 'OpenCode',
  AGY: 'Antigravity',
  DSH: 'DeepSeek Harness',
  LOCAL: 'On-device',
};

export const agentName = (agent: string) => AGENT_NAMES[agent] ?? agent;

/** Turn errors that mean the member can't work for a while (the app's blockingError). */
const BLOCKING_ERROR = /credit|billing|quota|insufficient|payment|subscribe|usage limit|unauthori[sz]ed|\b401\b|\b403\b|signed out|not logged in|model .*(not found|does not exist|unavailable)/i;

/** How often other windows' changes are looked for. */
const STAMP_POLL_MS = 1000;
/** A member's tools still answer this long after its turn ended (the agent's last tool call may arrive late). */
const TOOL_GRACE_MS = 15_000;

/** The chat engine (src/core/teams/chats): runs in the window that runs members; the others forward to it. */
export interface TeamChatsApi {
  postUser(chatId: string, text: string, replyTo?: number | null): void;
  dropQueued(chatId: string, index: number): void;
  stop(chatId: string): void;
  hold(chatId: string, memberId: string, on: boolean): void;
  continueHeld(): void;
  dropHeld(): void;
}

/** The task engine (src/core/teams/tasks): runs where members run (the leader); other windows forward to it. */
export interface TeamTasksApi {
  /** A task the user gives; returns its id (throws with a message the page shows). */
  createByUser(n: { to: string; title: string; brief: string; doneWhen: string | null; reviewer: string | null; cardChat: string | null; userWords: string | null }): string;
  answer(taskId: string, answer: string): void;
  retry(taskId: string): void;
  cancel(taskId: string): void;
  reassign(taskId: string, to: string): void;
  /** A run of a routine the user set (timers/routines.ts): a task for the member, no card, its words go to the routine's chat. */
  startRoutineRun(n: { memberId: string; title: string; brief: string; userWords: string; routineId: string }): string;
}

/** Growth (src/core/teams/growth): feedback, lessons, the journal with Undo (any window; files and the store). */
export interface TeamGrowthApi {
  react(seq: number, reaction: 'up' | 'down' | null): void;
  tellWrong(seq: number, text: string): void;
  praise(memberId: string): void;
  undo(growthId: number): void;
  resetGrowth(memberId: string): void;
  markSeen(memberId: string): void;
  grew(memberId: string): boolean;
  history(memberId: string): GrowthRow[];
  /** Feedback recorded for the member's next turn (not handed over yet). */
  pendingFeedback(memberId: string): number;
  /** Global Agent Memory notes into YOU.md, each once; returns how many were added. */
  importMemories(list: { name: string; description: string; text: string }[]): number;
  youLines(): string[];
  removeYouLine(line: string): void;
  answerRule(needId: string, accept: boolean, text?: string | null): void;
  answerLesson(needId: string, keep: boolean, text?: string | null): void;
}

export interface TeamCoreDeps {
  log(msg: string): void;
  /** Can this member work now? (the agents' own states; until 8.1 every member is fine). */
  health?(m: Member, work?: boolean): MemberHealthView;
  /** The user's global Agent Memory notes (Import from Agent Memory). */
  agentMemories?(): Promise<{ name: string; description: string; text: string }[]>;
}

const newId = (prefix: string, n: number) => `${prefix}_${randomBytes(Math.ceil(n / 2)).toString('hex').slice(0, n)}`;

/** The host first, then the others in the chat's order (the app's ChatRouter.ordered). */
export function orderedMembers(ids: string[], hostId: string | null | undefined): string[] {
  return hostId && ids.includes(hostId) ? [hostId, ...ids.filter((x) => x !== hostId)] : ids;
}

/** A member's name: one word of letters, digits, '-' and '_', at most 24. */
export function cleanName(raw: string): string {
  const first = raw.trim().split(/\s+/)[0] ?? '';
  return [...first]
    .filter((c) => /[\p{L}\p{N}_-]/u.test(c))
    .join('')
    .slice(0, 24);
}

export class TeamCore {
  readonly files: TeamFiles;
  readonly db: TeamsStore;
  /** Signs member sessions' team_mcp tokens (shared by every window). */
  readonly secret: TeamSecret;
  members: Member[] = [];
  teams: Team[] = [];
  company: CompanySettings;
  version = 0;
  leader = false;
  /** Member id → what it is doing now ("answering you"); filled by member turns (8.1). */
  readonly working = new Map<string, string>();
  /** The chat engine of this window (set only where members run: the leader). */
  chats: TeamChatsApi | null = null;
  /** The task engine of this window (set only where members run: the leader). */
  tasks: TeamTasksApi | null = null;
  /** Growth (every window). */
  growth: TeamGrowthApi | null = null;
  /** The approval broker (set only where members run: the leader; safety/broker.ts). */
  broker: TeamBroker | null = null;
  /** Looks at the mailbox now (set only where members run: the leader). */
  kick: (() => void) | null = null;
  /** Member id → why it can't work for a while (no credits, signed out, model gone) and until when. */
  private blocked = new Map<string, { why: string; until: number }>();
  private listeners = new Set<() => void>();
  private emitTimer: NodeJS.Timeout | null = null;
  private stampTimer: NodeJS.Timeout | null = null;
  private readonly stampFile: string;
  private readonly me = `${process.pid}-${randomBytes(3).toString('hex')}`;
  private lastStamp = '';
  private watching = false;
  private disposed = false;

  constructor(
    readonly deps: TeamCoreDeps,
    root = teamsRoot(),
  ) {
    this.files = new TeamFiles(root);
    this.db = new TeamsStore(root);
    this.secret = new TeamSecret(root);
    this.stampFile = path.join(root, '.changed');
    this.company = this.files.readCompany();
    const wrote = () => this.changed(true);
    this.files.onWrite = wrote;
    this.db.onWrite = wrote;
  }

  /** Loads everything and starts following other windows' changes. */
  start() {
    try {
      fs.mkdirSync(this.files.root, { recursive: true });
    } catch (e) {
      this.deps.log(`teams: ${(e as Error).message}`);
    }
    this.reload();
    this.lastStamp = this.readStamp();
    if (!this.watching) {
      this.watching = true;
      fs.watchFile(this.stampFile, { interval: STAMP_POLL_MS, persistent: false }, () => {
        const s = this.readStamp();
        if (s === this.lastStamp) return;
        this.lastStamp = s;
        if (!s.startsWith(`${this.me} `)) {
          this.reload();
        }
      });
    }
  }

  /** This window owns the MCP port: it runs members (8.1+) and tidies the store. */
  setLeader(on: boolean) {
    if (on === this.leader) return;
    this.leader = on;
    if (on) {
      try {
        this.db.tidy();
      } catch (e) {
        this.deps.log(`teams: tidy: ${(e as Error).message}`);
      }
    }
    this.emitSoon();
  }

  dispose() {
    this.disposed = true;
    if (this.watching) fs.unwatchFile(this.stampFile);
    if (this.emitTimer) clearTimeout(this.emitTimer);
    if (this.stampTimer) clearTimeout(this.stampTimer);
    this.listeners.clear();
  }

  /** Called on every change (debounced). Returns the unsubscribe. */
  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  reload() {
    this.members = this.files.listMembers();
    this.teams = this.files.listTeams();
    this.company = this.files.readCompany();
    this.bump();
  }

  bump() {
    this.version++;
    this.emitSoon();
  }

  /** A file of ours changed: reload the lists when it was a profile, tell other windows. */
  private changed(stamp: boolean) {
    this.bump();
    if (stamp) this.stampSoon();
  }

  private emitSoon() {
    if (this.emitTimer || this.disposed) return;
    this.emitTimer = setTimeout(() => {
      this.emitTimer = null;
      for (const fn of [...this.listeners]) {
        try {
          fn();
        } catch (e) {
          this.deps.log(`teams: listener: ${(e as Error).message}`);
        }
      }
    }, 30);
  }

  private stampSoon() {
    if (this.stampTimer || this.disposed) return;
    this.stampTimer = setTimeout(() => {
      this.stampTimer = null;
      const s = `${this.me} ${Date.now()}`;
      try {
        writeAtomic(this.stampFile, s);
        this.lastStamp = s;
      } catch {
        /* the next write tries again */
      }
    }, 150);
  }

  private readStamp(): string {
    try {
      return fs.readFileSync(this.stampFile, 'utf8');
    } catch {
      return '';
    }
  }

  // ------------------------------------------------------------------ reads

  /** A member by id or (case-insensitive) name. */
  member(idOrName: string | null | undefined): Member | null {
    if (!idOrName) return null;
    const k = idOrName.toLowerCase();
    return this.members.find((m) => m.id === idOrName || m.name.toLowerCase() === k) ?? null;
  }

  /** A member is paused now: by itself, by a paused team, or everyone. */
  isPaused(m: Member): boolean {
    return m.paused || this.company.paused || this.teams.some((t) => t.paused && m.teams.includes(t.id));
  }

  isWorking(memberId: string) {
    return this.working.has(memberId);
  }

  /**
   * After every member turn (the app's TeamCore.afterTurn): a failure the agent's own state can't see (no credits, quota,
   * signed out, model gone) marks the member "can't work" for 30 min, or until a good turn or a model change.
   */
  afterTurn(memberId: string, ok: boolean, error: string | null) {
    if (ok) {
      if (this.blocked.delete(memberId)) this.bump();
      return;
    }
    if (!error || !BLOCKING_ERROR.test(error)) return;
    const first = !this.blocked.has(memberId);
    this.blocked.set(memberId, { why: error.trim().slice(0, 140), until: Date.now() + 30 * 60_000 });
    if (first) this.db.addActivity('health', `${this.member(memberId)?.name ?? 'A member'} can't work: ${error.slice(0, 120)}`, { memberId });
    this.bump();
  }

  /** Why a member can't work for a while (null: it can, as far as its turns tell). */
  blockedReason(memberId: string): string | null {
    const b = this.blocked.get(memberId);
    if (!b) return null;
    if (Date.now() > b.until) {
      this.blocked.delete(memberId);
      return null;
    }
    return b.why;
  }

  health(m: Member, work = false): MemberHealthView {
    if (!(MEMBER_AGENTS as readonly string[]).includes(m.agent)) return { ok: false, reason: `${agentName(m.agent)} is not on this computer`, fix: 'NONE', model: '', onBackup: false, effort: '' };
    const choice = work ? (m.work ?? m.talk) : m.talk;
    const h = this.deps.health?.(m, work) ?? { ok: true, reason: '', fix: 'NONE' as const, model: choice.model, onBackup: false, effort: choice.effort };
    if (!h.ok) return h;
    const why = this.blockedReason(m.id);
    return why ? { ...h, ok: false, reason: why, fix: 'PICK_MODEL' } : h;
  }

  /** "Teams: 2 working · 1 needs you" (the status bar item), null while nothing is going on. */
  statusLine(): string | null {
    const w = this.working.size;
    const n = this.db.openNeeds().length;
    if (!w && !n) return null;
    const parts = [w ? `${w} working` : null, n ? `${n} ${n === 1 ? 'needs' : 'need'} you` : null].filter(Boolean);
    return `Teams: ${parts.join(' · ')}`;
  }

  /** What a member is doing, in words, for its colleagues and the page ("in a DM with you", "paused", "free"). */
  stateLine(memberId: string): string {
    const m = this.member(memberId);
    if (!m) return 'gone';
    if (this.isPaused(m)) return 'paused';
    const w = this.working.get(memberId);
    if (w) return w;
    const h = this.health(m);
    return h.ok ? 'free' : `can't work: ${h.reason}`;
  }

  /** The member's turn runs in this session now (or ended moments ago): its team tools answer. Any window's turn. */
  isTurnLive(sessionId: string): boolean {
    const mark = this.db.turnMark(sessionId);
    if (!mark) return false;
    return mark.endedAt === 0 ? Date.now() - mark.startedAt < 6 * 3_600_000 : Date.now() - mark.endedAt < TOOL_GRACE_MS;
  }

  /** The member a session belongs to (null: no such session, or its member was deleted). */
  memberOfSession(sessionId: string): Member | null {
    const s = this.db.session(sessionId);
    return s ? this.member(s.memberId) : null;
  }

  /** Our session id of a native agent chat (OpenCode's team_mcp calls name their chat). */
  sessionIdOfNative(nativeId: string): string | null {
    return this.db.sessionByNative(nativeId)?.id ?? null;
  }

  /** The member whose chat this native chat is (null: not a member's chat). */
  memberOfChat(nativeId: string | null | undefined): Member | null {
    if (!nativeId) return null;
    const s = this.db.sessionByNative(nativeId);
    return s ? this.member(s.memberId) : null;
  }

  /** "Make this chat Raj's": an existing chat of the member's agent becomes one of its DM topics from the next message on. */
  adoptChat(nativeId: string, memberId: string, agent: string, title: string) {
    const m = this.member(memberId);
    if (!m) throw new Error('No member');
    if (this.db.sessionByNative(nativeId)) throw new Error('This chat already belongs to a member');
    if (agent !== m.agent) throw new Error(`${m.name} works on another agent`);
    // an OpenCode chat keeps the agent it started with (a member's is a hidden agent of its own)
    if (agent === 'OPENCODE') throw new Error('An OpenCode chat can only be continued by a member (Continue with a member…)');
    const now = Date.now();
    this.db.putSession({
      id: newId('s', 12),
      memberId: m.id,
      agent: m.agent,
      nativeChatId: nativeId,
      place: Place.DM,
      title,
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
    });
    this.db.addActivity('member', `${m.name} took over the chat "${title.slice(0, 40)}"`, { memberId: m.id });
  }

  /** A member saved a note (the Activity feed shows it). */
  recordNote(memberId: string, about: string, text: string) {
    this.db.addActivity('note', `${this.member(memberId)?.name ?? 'A member'} noted about ${about}: ${text.slice(0, 120)}`, { memberId });
  }

  sessionsOf(memberId: string): TeamSession[] {
    return this.db.sessions(memberId);
  }

  /** The member's DM topics, newest first (the chats the user can open). */
  dmTopics(memberId: string): TeamSession[] {
    return this.db.sessions(memberId).filter((s) => s.place === Place.DM);
  }

  /** The member's life log, newest first (the Activity of its page). */
  lifeOf(memberId: string, limit = 100) {
    return this.db.lifeSince(memberId, 0, limit).reverse();
  }

  readFile(memberId: string, name: string) {
    return this.files.readMemberFile(memberId, name);
  }

  // ------------------------------------------------------------------ members

  createMember(n: NewMember): Member {
    const name = cleanName(n.name);
    if (!name) throw new Error('A member needs a one-word name');
    if (this.members.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a member called ${name}`);
    if (!(MEMBER_AGENTS as readonly string[]).includes(n.agent)) throw new Error(`${agentName(n.agent)} can't run team members here`);
    const now = Date.now();
    const access = (Access.ORDER as readonly string[]).includes(n.access) ? n.access : Access.EDIT;
    const m: Member = {
      id: newId('m', 10),
      name,
      role: n.role.trim(),
      about: n.about.trim(),
      look: n.look ?? defaultLook(),
      teams: [],
      reportsTo: null,
      agent: n.agent,
      talk: { model: n.model.trim(), effort: n.effort.trim() },
      work: !n.workModel.trim() && !n.workEffort.trim() ? null : { model: n.workModel.trim(), effort: n.workEffort.trim() },
      backupModels: [],
      access,
      accessCeiling: Access.rank(access) > Access.rank(Access.EDIT) ? access : Access.EDIT,
      folder: n.folder?.trim() || null,
      mcpServers: [],
      browser: false,
      growth: true,
      askBeforeSelf: false,
      notify: 'smart',
      paused: false,
      fresh: null,
      createdAt: now,
      updatedAt: now,
    };
    this.files.writeMember(m);
    if (n.soul.trim()) this.files.writeMemberFile(m.id, 'SOUL.md', `${n.soul.trim()}\n`);
    this.askGlobalToolsOnce(m.agent);
    this.reload();
    this.db.addActivity('member', `${m.name} joined`, { memberId: m.id });
    return m;
  }

  /**
   * Antigravity (and DeepSeek Harness later) members need one global MCP entry: asked once in Needs you
   * (docs/teams/09-safety.md § Agents that need a global change). Without it they talk only.
   */
  askGlobalToolsOnce(agent: string) {
    if (!sharedTools(agent)) return;
    if (this.files.readCompany().globalTools[agent] != null) return;
    const id = `${SETUP_NEED}${agent}`;
    if (this.db.openNeeds().some((n) => n.id === id)) return;
    const name = agentName(agent);
    this.db.putNeed({
      id,
      kind: 'setup',
      memberId: null,
      taskId: null,
      chatId: null,
      payload: JSON.stringify({
        item: agent,
        text:
          `Add the Teams tools to ${name}? Members on it can then see colleagues, write to them and take tasks. ` +
          'It adds one MCP entry to its settings; other chats are refused by the tools themselves.',
        tool: 'setup',
        why: `for members on ${name}`,
        options: [],
      }),
      level: 3,
    });
    this.bump();
  }

  /** Saves m (the persona reaches its chats on their next message: setups are compared by key). */
  updateMember(m: Member, soul?: string | null) {
    const name = cleanName(m.name);
    if (!name) throw new Error('A member needs a one-word name');
    if (this.members.some((o) => o.id !== m.id && o.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a member called ${name}`);
    const old = this.member(m.id);
    if (!old) throw new Error('This member is gone');
    // a changed agent or model: try again at once
    if (old.agent !== m.agent || JSON.stringify(old.talk) !== JSON.stringify(m.talk) || JSON.stringify(old.work) !== JSON.stringify(m.work)) this.blocked.delete(m.id);
    this.files.writeMember({ ...m, name, updatedAt: Date.now() });
    if (soul !== undefined && soul !== null) this.files.writeMemberFile(m.id, 'SOUL.md', soul.trim() ? `${soul.trim()}\n` : '');
    this.reload();
  }

  /** Pause / Resume a member: its running turns stop (the window that runs members sees it, chats/index.ts). */
  setMemberPaused(id: string, paused: boolean) {
    const m = this.member(id);
    if (!m) return;
    this.files.writeMember({ ...m, paused, updatedAt: Date.now() });
    this.reload();
    this.db.addActivity('pause', `${m.name} ${paused ? 'was paused' : 'is back'}`, { memberId: m.id });
    if (!paused) this.kick?.();
  }

  writeFile(memberId: string, name: string, text: string) {
    if (!(MEMBER_FILES as readonly string[]).includes(name) && !/^notes\/[^/]+\.md$/.test(name)) throw new Error(`Not a member file: ${name}`);
    this.files.writeMemberFile(memberId, name, text);
  }

  /** Its files go; its chats stay in their agents, hidden (the sessions keep their ids). */
  deleteMember(id: string) {
    const m = this.member(id);
    if (!m) return;
    for (const t of this.teams)
      if (t.members.includes(id) || t.lead === id)
        this.files.writeTeam({ ...t, members: t.members.filter((x) => x !== id), lead: t.lead === id ? null : t.lead, updatedAt: Date.now() });
    this.files.deleteMember(id);
    this.reload();
    this.db.addActivity('member', `${m.name} left`, { memberId: id });
  }

  // ------------------------------------------------------------------ company

  saveCompany(c: CompanySettings) {
    this.files.writeCompany({ ...c, updatedAt: Date.now() });
    this.company = this.files.readCompany();
    this.bump();
  }

  /** Teams ⋮ → Pause everyone / Resume everyone: running turns stop; DMs the user writes still answer. */
  setPausedAll(paused: boolean) {
    this.saveCompany({ ...this.files.readCompany(), paused });
    this.db.addActivity('pause', paused ? 'You paused everyone' : 'You resumed everyone');
    if (!paused) this.kick?.();
  }

  // ------------------------------------------------------------------ teams

  /** A new team: its notes, its team chat (the lead hosts it), and the members' teams. */
  createTeam(name: string, purpose: string, leadId: string | null, memberIds: string[]): Team {
    const n = name.trim();
    if (!n) throw new Error('A team needs a name');
    if (this.teams.some((t) => t.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a team called ${n}`);
    const ids = [...new Set([...(leadId ? [leadId] : []), ...memberIds])].filter((id) => this.member(id));
    const now = Date.now();
    const t: Team = { id: newId('t', 8), name: n, purpose: purpose.trim(), lead: leadId ?? ids[0] ?? null, members: ids, folder: null, reach: 'leads', paused: false, createdAt: now, updatedAt: now };
    this.files.writeTeam(t);
    for (const id of ids) {
      const m = this.member(id);
      if (m && !m.teams.includes(t.id)) this.files.writeMember({ ...m, teams: [...m.teams, t.id] });
    }
    this.db.putChat(this.newChat(ChatKind.TEAM, t.name, orderedMembers(ids, t.lead), t.lead ?? null, t.id));
    this.reload();
    this.db.addActivity('team', `Team ${t.name} was made`, { teamId: t.id });
    return t;
  }

  updateTeam(t: Team) {
    const old = this.teams.find((x) => x.id === t.id);
    if (!old) throw new Error('No team');
    this.files.writeTeam({ ...t, updatedAt: Date.now() });
    for (const id of old.members.filter((x) => !t.members.includes(x))) {
      const m = this.member(id);
      if (m) this.files.writeMember({ ...m, teams: m.teams.filter((x) => x !== t.id) });
    }
    for (const id of t.members.filter((x) => !old.members.includes(x))) {
      const m = this.member(id);
      if (m && !m.teams.includes(t.id)) this.files.writeMember({ ...m, teams: [...m.teams, t.id] });
    }
    const chat = this.db.chats().find((c) => c.kind === ChatKind.TEAM && c.teamId === t.id);
    if (chat) this.db.putChat({ ...chat, title: t.name, memberIds: orderedMembers(t.members, t.lead), hostId: t.lead ?? null, updatedAt: Date.now() });
    this.reload();
  }

  setTeamPaused(teamId: string, paused: boolean) {
    const t = this.teams.find((x) => x.id === teamId);
    if (!t) return;
    this.files.writeTeam({ ...t, paused });
    this.reload();
    this.db.addActivity('pause', `Team ${t.name} ${paused ? 'was paused' : 'is back'}`, { teamId: t.id });
    if (!paused) this.kick?.();
  }

  writeTeamNotes(teamId: string, text: string) {
    this.files.writeTeamNotes(teamId, text);
  }

  deleteTeam(teamId: string) {
    const t = this.teams.find((x) => x.id === teamId);
    if (!t) return;
    for (const id of t.members) {
      const m = this.member(id);
      if (m) this.files.writeMember({ ...m, teams: m.teams.filter((x) => x !== teamId) });
    }
    for (const c of this.db.chats().filter((c) => c.teamId === teamId)) this.db.deleteChat(c.id);
    this.files.deleteTeam(teamId);
    this.reload();
  }

  // ------------------------------------------------------------------ chats (groups, team chats, side chats)

  /** A group chat of the user and memberIds; hostId answers when nobody is named. */
  createGroup(title: string, memberIds: string[], hostId: string | null): TeamChat {
    const ids = [...new Set(memberIds)].filter((id) => this.member(id));
    if (!ids.length) throw new Error('Pick at least one member');
    const host = hostId && ids.includes(hostId) ? hostId : ids[0];
    const chat = this.newChat(ChatKind.GROUP, title.trim() || ids.map((id) => this.member(id)!.name).join(', '), orderedMembers(ids, host), host, null);
    this.db.putChat(chat);
    this.db.addActivity('chat', `You made the group "${chat.title}"`, { chatId: chat.id });
    return chat;
  }

  /** The page showed the chat up to its newest line. */
  markRead(chatId: string) {
    const chat = this.db.chat(chatId);
    if (!chat) return;
    const last = this.db.lastLineSeq(chatId);
    if (last > chat.lastReadSeq) this.db.putChat({ ...chat, lastReadSeq: last });
  }

  muteChat(chatId: string, until: number) {
    const chat = this.db.chat(chatId);
    if (chat) this.db.putChat({ ...chat, mutedUntil: until });
  }

  renameChat(chatId: string, title: string) {
    const chat = this.db.chat(chatId);
    if (!chat || !title.trim()) return;
    this.db.putChat({ ...chat, title: title.trim().slice(0, 80), updatedAt: Date.now() });
  }

  /** A group or side chat goes (a team's chat goes with its team). The members' sessions there stay hidden. */
  deleteChat(chatId: string) {
    const chat = this.db.chat(chatId);
    if (!chat) return;
    if (chat.kind === ChatKind.TEAM && this.teams.some((t) => t.id === chat.teamId)) throw new Error("A team's chat goes with its team");
    this.db.deleteChat(chatId);
  }

  /** A new chat row (not stored yet). */
  newChat(kind: string, title: string, memberIds: string[], hostId: string | null, teamId: string | null): TeamChat {
    const now = Date.now();
    return { id: newId('c', 10), kind, title, memberIds, hostId, teamId, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: now, updatedAt: now };
  }

  // ------------------------------------------------------------------ the Teams page

  snapshot(): TeamsSnapshot {
    return {
      version: this.version,
      leader: this.leader,
      company: this.company,
      members: this.members.map((m) => ({ member: m, grew: this.growth?.grew(m.id) ?? false, health: this.health(m), working: this.working.get(m.id) ?? null, paused: this.isPaused(m) })),
      teams: this.teams,
      chats: this.db.chats().map((chat) => {
        const last = this.db.lines(chat.id, 0, 1)[0];
        return {
          chat,
          unread: this.db.unreadFor(chat.id, chat.lastReadSeq),
          last: last ? { seq: last.seq, speaker: last.speaker, text: last.text, at: last.createdAt, level: last.level } : null,
        };
      }),
      topics: this.db
        .sessions()
        .filter((s) => s.place === Place.DM && this.member(s.memberId))
        .sort((a, b) => Math.max(b.lastTurnAt, b.createdAt) - Math.max(a.lastTurnAt, a.createdAt)),
      activity: this.db.activity(200).map((a) => ({ at: a.at, kind: a.kind, text: a.text })),
      needs: this.db.openNeeds().length,
      rounds: this.db.rounds(),
      held: this.db.held(),
      tasks: this.db.tasks(undefined, 300),
      taskWork: this.taskWork(),
      needItems: this.db.openNeeds(),
      you: this.growth?.youLines() ?? [],
      usedToday: usedToday(this),
      allowRules: this.db.allowRules(),
      routines: this.db.routines(),
    };
  }

  /** Task id → its owner's work chat (sessions of place task). */
  private taskWork(): Record<string, { chatId: string; agent: string }> {
    const out: Record<string, { chatId: string; agent: string }> = {};
    for (const s of this.db.sessions(null, true)) if (s.place === Place.TASK && s.taskId) out[s.taskId] = { chatId: s.nativeChatId, agent: s.agent };
    return out;
  }

  memberDetail(id: string): MemberDetailView {
    const f = (n: string) => this.files.readMemberFile(id, n);
    return {
      id,
      files: { 'SOUL.md': f('SOUL.md'), 'SELF.md': f('SELF.md'), 'PEOPLE.md': f('PEOPLE.md'), 'MEMORY.md': f('MEMORY.md') },
      topics: this.dmTopics(id),
      life: this.lifeOf(id),
      history: this.growth?.history(id) ?? this.db.growthOf(id),
      feedbackWaiting: this.growth?.pendingFeedback(id) ?? 0,
    };
  }

  /** Runs one action of the Teams page; returns the id it made (a new member or team) or the text it read. */
  act(a: TeamsAction): { id?: string; text?: string } {
    switch (a.kind) {
      case 'createMember':
        return { id: this.createMember(a.member).id };
      case 'updateMember':
        this.updateMember(a.member, a.soul);
        return { id: a.member.id };
      case 'deleteMember':
        this.deleteMember(a.id);
        return {};
      case 'pauseMember':
        this.setMemberPaused(a.id, a.paused);
        return {};
      case 'writeFile':
        this.writeFile(a.id, a.name, a.text);
        return {};
      case 'pauseAll':
        this.setPausedAll(a.paused);
        return {};
      case 'saveCompany':
        this.saveCompany(a.company);
        return {};
      case 'createTeam':
        return { id: this.createTeam(a.name, a.purpose, a.lead, a.members).id };
      case 'updateTeam':
        this.updateTeam(a.team);
        return { id: a.team.id };
      case 'deleteTeam':
        this.deleteTeam(a.id);
        return {};
      case 'pauseTeam':
        this.setTeamPaused(a.id, a.paused);
        return {};
      case 'writeTeamNotes':
        this.writeTeamNotes(a.id, a.text);
        return {};
      case 'readTeamNotes':
        return { text: this.files.readTeamNotes(a.id) };
      case 'handOver':
      case 'startFresh':
        // (the host runs them: they need the chat)
        throw new Error('Not here');
      case 'adoptChat':
        this.adoptChat(a.conversationId, a.memberId, a.agent, a.title);
        return {};
      case 'createGroup':
        return { id: this.createGroup(a.title, a.members, a.hostId).id };
      case 'markRead':
        this.markRead(a.chatId);
        return {};
      case 'muteChat':
        this.muteChat(a.chatId, a.until);
        return {};
      case 'renameChat':
        this.renameChat(a.chatId, a.title);
        return {};
      case 'deleteChat':
        this.deleteChat(a.chatId);
        return {};
      case 'createTask':
      case 'answerTask':
      case 'retryTask':
      case 'cancelTask':
      case 'reassignTask': {
        // the task engine runs where members run (the host forwards from other windows first)
        const e = this.tasks;
        if (!e) throw new Error('Teams runs in another VS Code window');
        if (a.kind === 'createTask')
          return { id: e.createByUser({ to: a.to, title: a.title, brief: a.brief, doneWhen: a.doneWhen ?? null, reviewer: a.reviewer ?? null, cardChat: a.cardChat ?? null, userWords: a.userWords ?? null }) };
        if (a.kind === 'answerTask') e.answer(a.id, a.answer);
        else if (a.kind === 'retryTask') e.retry(a.id);
        else if (a.kind === 'cancelTask') e.cancel(a.id);
        else e.reassign(a.id, a.to);
        return {};
      }
      case 'chatTail':
      case 'importAgentMemory':
        // (the host runs them: they need the chat / Agent Memory)
        throw new Error('Not here');
      case 'answerNeed':
        answerNeed(this, a.needId, a.action, a.text ?? null);
        return {};
      case 'removeAllow':
        this.db.removeAllow(a.memberId, a.key);
        this.bump();
        return {};
      // routines: only the user makes them; Run now needs the task engine (the host forwards it to that window)
      case 'createRoutine':
        return { id: Routines.create(this, a.draft).id };
      case 'updateRoutine':
        Routines.update(this, a.routine);
        return {};
      case 'setRoutinePaused':
        Routines.setPaused(this, a.id, a.paused);
        return {};
      case 'deleteRoutine':
        Routines.remove(this, a.id);
        return {};
      case 'runRoutine':
        Routines.runNow(this, a.id);
        return {};
      // a template or an imported file after the user's review (8.7)
      case 'createFromPlan':
        return { id: Share.create(this, a.plan, a.picks, a.includeMemory)[0] };
      case 'exportTeams':
      case 'importTeamFile':
        // (the host runs them: they need its file dialogs)
        throw new Error('Not here');
      case 'react':
      case 'tellWrong':
      case 'praise':
      case 'undoGrowth':
      case 'resetGrowth':
      case 'growthSeen':
      case 'removeYouLine':
      case 'answerRule':
      case 'answerLesson': {
        const g = this.growth;
        if (!g) throw new Error('Growth is not ready yet');
        if (a.kind === 'react') g.react(a.seq, a.reaction);
        else if (a.kind === 'tellWrong') g.tellWrong(a.seq, a.text);
        else if (a.kind === 'praise') g.praise(a.memberId);
        else if (a.kind === 'undoGrowth') g.undo(a.id);
        else if (a.kind === 'resetGrowth') g.resetGrowth(a.memberId);
        else if (a.kind === 'growthSeen') g.markSeen(a.memberId);
        else if (a.kind === 'removeYouLine') g.removeYouLine(a.line);
        else if (a.kind === 'answerRule') g.answerRule(a.needId, a.accept, a.text ?? null);
        else g.answerLesson(a.needId, a.keep, a.text ?? null);
        return {};
      }
      case 'postLine':
      case 'dropQueued':
      case 'stopChat':
      case 'hold':
      case 'continueHeld':
      case 'dropHeld': {
        // the chat engine runs where members run (the host forwards from other windows first)
        const e = this.chats;
        if (!e) throw new Error('Teams runs in another VS Code window');
        if (a.kind === 'postLine') e.postUser(a.chatId, a.text, a.replyTo ?? null);
        else if (a.kind === 'dropQueued') e.dropQueued(a.chatId, a.index);
        else if (a.kind === 'stopChat') e.stop(a.chatId);
        else if (a.kind === 'hold') e.hold(a.chatId, a.memberId, a.on);
        else if (a.kind === 'continueHeld') e.continueHeld();
        else e.dropHeld();
        return {};
      }
    }
  }
}
