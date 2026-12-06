// Teams' data shapes, shared by the extension host (src/core/teams) and the webview (webview/src/teams): port of the
// app's data/teams/TeamModels.kt (docs/teams/01-concepts.md, 10-storage-and-tools.md). Same field names and defaults
// as the app's JSON, so member.json / team.json / company.json and `.antigem-team.md` files read the same on the phone
// and here. Every read goes through a normalize* (unknown keys dropped, missing ones get the app's defaults), like
// kotlinx's `ignoreUnknownKeys` + defaults. The view types the Teams page gets are at the end.

/** A model and its thinking level on the member's agent ("" = the agent's default). */
export interface ModelChoice {
  model: string;
  effort: string;
}

/** A member's face: a pet (kind + colour set, or a picture pet pack), or an emoji on a colour. */
export interface MemberLook {
  /** "pet" | "pack" | "emoji" */
  kind: string;
  /** The app's PetKind name ("GEMMY", "KITSU", …). */
  pet: string;
  colorSet: number;
  packId?: string | null;
  emoji: string;
  color: string;
}

/** Access levels (docs/teams/09-safety.md). */
export const Access = {
  TALK: 'talk',
  READ: 'read',
  EDIT: 'edit',
  AUTO: 'auto',
  FULL: 'full',
  ORDER: ['talk', 'read', 'edit', 'auto', 'full'] as const,
  rank(level: string): number {
    const i = (Access.ORDER as readonly string[]).indexOf(level);
    return i < 0 ? (Access.ORDER as readonly string[]).indexOf('edit') : i;
  },
};
export type AccessLevel = (typeof Access.ORDER)[number];

/** One "after X idle, when bigger than Y, start fresh" row. */
export interface FreshRule {
  idleMinutes: number;
  minTokens: number;
}

/** The user's fresh-chat settings for one agent (or one model, or one member). Every field is user-controlled. */
export interface FreshCard {
  /** "smart" (the rules) | "continue" (never fresh) | "fresh" (fresh after the first rule's idle time, any size) */
  mode: string;
  /** Checked top to bottom; the first match starts fresh. */
  rules: FreshRule[];
  /** Sessions smaller than this always continue. */
  neverBelowTokens: number;
  /** Start fresh whenever the session passes this size, idle or not (0 = off). */
  hardLimitTokens: number;
  dms: boolean;
  chats: boolean;
  side: boolean;
  tasks: boolean;
  /** About how long the summary of the old chat is (300 – 8,000). */
  summaryTokens: number;
  /** Newest lines of the old chat copied word for word after the summary (0 – 50). */
  keepLines: number;
  withLifeLog: boolean;
  withOpenTasks: boolean;
  withNotes: boolean;
  /** Model that writes the summary ("" = the member's talk model). */
  summaryModel: string;
  /** A short line in the new chat's activity ("Started fresh · saved ~92k tokens"). */
  showInChat: boolean;
}

export interface Member {
  id: string;
  /** One word, unique in the company, @-mentionable. */
  name: string;
  role: string;
  about: string;
  look: MemberLook;
  /** Team ids; the first is the home team. */
  teams: string[];
  reportsTo?: string | null;
  /** The app's AgentKind name (CLAUDE, CODEX, OPENCODE, AGY, DSH…). One agent per member. */
  agent: string;
  /** Model and thinking level for chats. */
  talk: ModelChoice;
  /** Model and thinking level for tasks (null = same as talk). */
  work?: ModelChoice | null;
  backupModels: string[];
  access: string;
  accessCeiling: string;
  folder?: string | null;
  /** The user's own MCP servers this member may use (names). */
  mcpServers: string[];
  browser: boolean;
  growth: boolean;
  askBeforeSelf: boolean;
  /** "smart" | "needs_you" | "off" */
  notify: string;
  paused: boolean;
  /** Own fresh-chat rules (null = the agent's card in Settings → Teams → Fresh chats). */
  fresh?: FreshCard | null;
  createdAt: number;
  updatedAt: number;
}

export const workChoice = (m: Member): ModelChoice => m.work ?? m.talk;

export interface Team {
  id: string;
  name: string;
  purpose: string;
  lead?: string | null;
  members: string[];
  folder?: string | null;
  /** "leads" | "everyone" */
  reach: string;
  paused: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface MorningSummary {
  on: boolean;
  /** "HH:mm" */
  at: string;
}

/** Quiet hours: notifications held, one summary when they end (docs/teams/06-notifications.md § Step 5). */
export interface QuietHours {
  followDnd: boolean;
  ownHours: boolean;
  /** "HH:mm" */
  from: string;
  to: string;
  /** Still tell me when work is blocked on me (Needs you) during quiet hours. */
  stillBlocked: boolean;
}

export interface CompanySettings {
  schema: number;
  workingAtOnce: number;
  chiefId?: string | null;
  /** Show member-made team chats in the normal chat list too (power users). */
  showTeamChatsInList: boolean;
  /** Antigravity / DeepSeek Harness need a global MCP entry: "ask" | "allowed" | "declined" per agent name. */
  globalTools: Record<string, string>;
  /**
   * Fresh-chat rules (docs/teams/02-runtime.md § Fresh chats): one card per agent (AgentKind name) and optional cards
   * for one model ("CLAUDE:claude-opus-4-5"); a model card wins over its agent's card; no card = FreshCard defaults.
   */
  fresh: Record<string, FreshCard>;
  /** Everyone paused (Teams ⋮ → Pause all): no member starts work; DMs the user writes still answer. */
  paused: boolean;
  /** Let members work with fewer questions for a while: null (each its own level) | "auto" | "full" (never above a ceiling). */
  raiseTo?: string | null;
  /** Member turns a day for work the user didn't directly ask for (0 = no limit). */
  dayTurnCap: number;
  /** The day the cap was raised for ("yyyy-MM-dd"): no cap that day. */
  capRaisedOn?: string | null;
  /** "smart" | "needs_you" | "off" (docs/teams/06-notifications.md § Step 5). */
  notifyMode: string;
  quiet: QuietHours;
  /** Routines run at all (docs/teams/04-tasks.md § Recurring). Only routines the user added or accepted exist. */
  routinesOn: boolean;
  /** A run missed while AntiGem was closed: false = skip it; true = run the newest once when AntiGem runs again (≤ 12 h late). */
  catchUpMissed: boolean;
  /** One summary at a time of day with what happened since the last one (off unless the user turns it on). */
  morning: MorningSummary;
  createdAt: number;
  updatedAt: number;
}

/** Where a session works (docs/teams/02-runtime.md § Sessions). */
export const Place = {
  DM: 'dm',
  CHAT: 'chat',
  SIDE: 'side',
  TASK: 'task',
  HELPER: 'helper',
} as const;

/** One native agent chat a member works in (the app's `sessions` table). */
export interface TeamSession {
  id: string;
  memberId: string;
  /** AgentKind name. */
  agent: string;
  nativeChatId: string;
  place: string;
  chatId?: string | null;
  taskId?: string | null;
  title: string;
  /** A DM the user opened: listed in the normal chat list. */
  listed: boolean;
  setupHash: string;
  /** Last known size of the session's context (estimated from its messages when the agent gives none). */
  contextTokens: number;
  /** The member's last life-log line this session was told about ("since you were last here"). */
  lastLifeSeq: number;
  /** The last chat line (Teams transcript) this session has seen. */
  lastLineSeq: number;
  /** The session this one continues (a fresh start), and how many fresh starts the topic had. */
  freshFrom?: string | null;
  freshCount: number;
  archived: boolean;
  createdAt: number;
  lastTurnAt: number;
}

/** Chat kinds of Teams' own transcripts (DMs are native chats, see TeamSession). */
export const ChatKind = {
  GROUP: 'group',
  TEAM: 'team',
  SIDE: 'side',
} as const;

/** A group, team chat or side chat (docs/teams/03-conversations.md). */
export interface TeamChat {
  id: string;
  kind: string;
  title: string;
  memberIds: string[];
  /** Answers when nobody is named (the lead of a team chat). */
  hostId?: string | null;
  teamId?: string | null;
  mutedUntil: number;
  /** "default" | "all" | "off" */
  notifyMode: string;
  /** The newest line the user has seen (unread = level ≥ 1 lines after it). */
  lastReadSeq: number;
  /** Members held in this chat ("pause @Raj here"): skipped until released. */
  holds: string[];
  createdAt: number;
  updatedAt: number;
}

/** One line of a chat transcript: only final words cross between members. */
export interface ChatLine {
  seq: number;
  chatId: string;
  /** "user", "core" or a member id. */
  speaker: string;
  text: string;
  replyTo?: number | null;
  /** Member ids named in the line. */
  mentions: string[];
  /** "[What Raj did: ran 3 commands, edited 2 files]" (made by code). */
  digest?: string | null;
  taskRef?: string | null;
  reactions?: string | null;
  /** 0 log · 1 badge · 2 message · 3 needs you (docs/teams/06-notifications.md). */
  level: number;
  /** The user line (seq) this line belongs to (one round of answers). */
  round?: number | null;
  createdAt: number;
}

/** Everything that makes a member act (docs/teams/02-runtime.md § Letters and mailboxes). */
export interface Letter {
  id: string;
  /** Member id. */
  to: string;
  /** message | answer | system */
  kind: string;
  chatId?: string | null;
  taskId?: string | null;
  /** "user", "core" or a member id. */
  from: string;
  text: string;
  /** The session an answer goes back to (a side-chat answer resumes the asker where it asked). */
  replyToSession?: string | null;
  priority: number;
  rootId?: string | null;
  createdAt: number;
  deliveredAt?: number | null;
}

/** Task statuses (docs/teams/04-tasks.md § States). */
export const TaskStatus = {
  TODO: 'todo',
  DOING: 'doing',
  WAITING: 'waiting',
  NEEDS_YOU: 'needs_you',
  REVIEW: 'review',
  DONE: 'done',
  FAILED: 'failed',
  CANCELLED: 'cancelled',
  SETTLED: new Set(['done', 'failed', 'cancelled']),
} as const;

/** The one way work is handed out (docs/teams/04-tasks.md). */
export interface TeamTask {
  id: string;
  num: number;
  title: string;
  brief: string;
  doneWhen?: string | null;
  owner: string;
  team?: string | null;
  /** "user" or a member id. */
  requester: string;
  /** Where the requester asked (a session id; null for the user). The report goes back there. */
  requesterSession?: string | null;
  /** The chat whose card shows this task (and where a user's report is posted). */
  cardChat?: string | null;
  cardSeq?: number | null;
  parent?: string | null;
  rootId: string;
  depth: number;
  needs: string[];
  reviewer?: string | null;
  status: string;
  /** One line about the latest change ("Raj: writing the endpoint", "Review found 2 issues"). */
  note: string;
  result: string;
  evidence: string;
  question?: string | null;
  sessionId?: string | null;
  /** Owner turns run on this task. */
  attempts: number;
  rework: number;
  /** The user's own words that started the tree (quoted in every brief card). */
  userWords?: string | null;
  /** Questions asked on this task and their answers, one per line (the reviewer reads them too). */
  qa: string;
  /** The routine this task is a run of (its result goes to the routine's chat, not a report). */
  routineId?: string | null;
  createdAt: number;
  startedAt?: number | null;
  doneAt?: number | null;
  updatedAt: number;
}

export const taskSettled = (t: TeamTask) => TaskStatus.SETTLED.has(t.status);

/**
 * A routine (docs/teams/04-tasks.md § Recurring): the user's recurring work for one member. Only the user makes them
 * (or accepts a member's suggestion); each run is a task whose final words go to postTo ("NOTHING NEW" posts nothing).
 */
export interface Routine {
  id: string;
  memberId: string;
  title: string;
  /** "daily 09:00", "weekdays 09:00", "weekly mon,thu 09:00", "every 3h", "once 2026-12-06 09:00". */
  schedule: string;
  instructions: string;
  /** The Teams chat its results go to. */
  postTo?: string | null;
  /** Results as level 2 (a message) instead of level 1 (a badge). */
  notify: boolean;
  alsoAtNight: boolean;
  paused: boolean;
  lastRunAt: number;
  nextRunAt: number;
  /** JSON: runs, skipped, nothingNew, fails, failsInRow, last ("what happened last"), day + runsToday. */
  stats: string;
  createdAt: number;
}

/** One life-log line of a member (where it was, what happened). */
export interface LifeLine {
  seq: number;
  memberId: string;
  at: number;
  place: string;
  text: string;
  sessionId?: string | null;
}

/** A growth signal (docs/teams/05-growth.md): a reaction, a correction, a review result… */
export interface Signal {
  id: number;
  kind: string;
  memberId: string;
  otherId?: string | null;
  taskId?: string | null;
  lineSeq?: number | null;
  data?: string | null;
  at: number;
}

/** One change to a member's files (file: SELF.md, PEOPLE.md#Name, MEMORY.md, notes/x.md, YOU.md, TEAM.md#teamId). */
export interface GrowthRow {
  id: number;
  memberId: string;
  file: string;
  op: string;
  before?: string | null;
  after?: string | null;
  because?: string | null;
  at: number;
  undoneAt?: number | null;
}

/** A Needs-you item (approval / question / cant_work / proposal / budget / failure / setup). */
export interface NeedRow {
  id: string;
  kind: string;
  memberId?: string | null;
  taskId?: string | null;
  chatId?: string | null;
  /** JSON of the item (its text, options, why…). */
  payload: string;
  level: number;
  createdAt: number;
  resolvedAt?: number | null;
}

/** One line of the level-0 feed (Teams page → Activity). */
export interface ActivityRow {
  seq: number;
  at: number;
  kind: string;
  memberId?: string | null;
  teamId?: string | null;
  chatId?: string | null;
  taskId?: string | null;
  text: string;
}

/** One member turn counted for the daily budget and usage ("user" = the user asked; "free" = members' own work). */
export interface UsageRow {
  turnId: string;
  memberId: string;
  place: string;
  tokensIn: number;
  tokensOut: number;
  tokensCached: number;
  cost?: number | null;
  at: number;
}

// ------------------------------------------------------------------ defaults (the app's Kotlin defaults)

export const defaultLook = (): MemberLook => ({ kind: 'pet', pet: 'GEMMY', colorSet: 0, packId: null, emoji: '', color: '' });

export const defaultFreshCard = (): FreshCard => ({
  mode: 'smart',
  rules: [{ idleMinutes: 60, minTokens: 40_000 }],
  neverBelowTokens: 8_000,
  hardLimitTokens: 0,
  dms: true,
  chats: true,
  side: true,
  tasks: false,
  summaryTokens: 1_500,
  keepLines: 10,
  withLifeLog: true,
  withOpenTasks: true,
  withNotes: true,
  summaryModel: '',
  showInChat: true,
});

export const defaultCompany = (now = Date.now()): CompanySettings => ({
  schema: 1,
  workingAtOnce: 2,
  chiefId: null,
  showTeamChatsInList: false,
  globalTools: {},
  fresh: {},
  paused: false,
  raiseTo: null,
  dayTurnCap: 300,
  capRaisedOn: null,
  notifyMode: 'smart',
  quiet: { followDnd: true, ownHours: false, from: '23:00', to: '07:00', stillBlocked: false },
  routinesOn: true,
  catchUpMissed: false,
  morning: { on: false, at: '08:00' },
  createdAt: now,
  updatedAt: now,
});

// ------------------------------------------------------------------ normalize (lenient reads of hand-edited / phone files)

type Raw = Record<string, unknown>;
const isObj = (v: unknown): v is Raw => !!v && typeof v === 'object' && !Array.isArray(v);
const str = (v: unknown, d = ''): string => (typeof v === 'string' ? v : d);
const strOrNull = (v: unknown): string | null => (typeof v === 'string' ? v : null);
const num = (v: unknown, d = 0): number => (typeof v === 'number' && Number.isFinite(v) ? v : d);
const bool = (v: unknown, d = false): boolean => (typeof v === 'boolean' ? v : d);
const strList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export function normalizeChoice(v: unknown): ModelChoice {
  const r = isObj(v) ? v : {};
  return { model: str(r.model), effort: str(r.effort) };
}

export function normalizeLook(v: unknown): MemberLook {
  const r = isObj(v) ? v : {};
  const d = defaultLook();
  return {
    kind: str(r.kind, d.kind),
    pet: str(r.pet, d.pet),
    colorSet: num(r.colorSet, d.colorSet),
    packId: strOrNull(r.packId),
    emoji: str(r.emoji),
    color: str(r.color),
  };
}

export function normalizeFresh(v: unknown): FreshCard {
  const r = isObj(v) ? v : {};
  const d = defaultFreshCard();
  const rules = Array.isArray(r.rules)
    ? r.rules.filter(isObj).map((x) => ({ idleMinutes: num(x.idleMinutes, 60), minTokens: num(x.minTokens, 40_000) }))
    : d.rules;
  return {
    mode: str(r.mode, d.mode),
    rules,
    neverBelowTokens: num(r.neverBelowTokens, d.neverBelowTokens),
    hardLimitTokens: num(r.hardLimitTokens, d.hardLimitTokens),
    dms: bool(r.dms, d.dms),
    chats: bool(r.chats, d.chats),
    side: bool(r.side, d.side),
    tasks: bool(r.tasks, d.tasks),
    summaryTokens: num(r.summaryTokens, d.summaryTokens),
    keepLines: num(r.keepLines, d.keepLines),
    withLifeLog: bool(r.withLifeLog, d.withLifeLog),
    withOpenTasks: bool(r.withOpenTasks, d.withOpenTasks),
    withNotes: bool(r.withNotes, d.withNotes),
    summaryModel: str(r.summaryModel, d.summaryModel),
    showInChat: bool(r.showInChat, d.showInChat),
  };
}

/** A member from member.json (null: not a member file: no id, name or agent). */
export function normalizeMember(v: unknown): Member | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const name = str(v.name);
  const agent = str(v.agent);
  if (!id || !name || !agent) return null;
  const now = Date.now();
  return {
    id,
    name,
    role: str(v.role),
    about: str(v.about),
    look: normalizeLook(v.look),
    teams: strList(v.teams),
    reportsTo: strOrNull(v.reportsTo),
    agent,
    talk: normalizeChoice(v.talk),
    work: isObj(v.work) ? normalizeChoice(v.work) : null,
    backupModels: strList(v.backupModels),
    access: str(v.access, Access.EDIT),
    accessCeiling: str(v.accessCeiling, Access.EDIT),
    folder: strOrNull(v.folder),
    mcpServers: strList(v.mcpServers),
    browser: bool(v.browser),
    growth: bool(v.growth, true),
    askBeforeSelf: bool(v.askBeforeSelf),
    notify: str(v.notify, 'smart'),
    paused: bool(v.paused),
    fresh: isObj(v.fresh) ? normalizeFresh(v.fresh) : null,
    createdAt: num(v.createdAt, now),
    updatedAt: num(v.updatedAt, now),
  };
}

export function normalizeTeam(v: unknown): Team | null {
  if (!isObj(v)) return null;
  const id = str(v.id);
  const name = str(v.name);
  if (!id || !name) return null;
  const now = Date.now();
  return {
    id,
    name,
    purpose: str(v.purpose),
    lead: strOrNull(v.lead),
    members: strList(v.members),
    folder: strOrNull(v.folder),
    reach: str(v.reach, 'leads'),
    paused: bool(v.paused),
    createdAt: num(v.createdAt, now),
    updatedAt: num(v.updatedAt, now),
  };
}

export function normalizeCompany(v: unknown): CompanySettings {
  const r = isObj(v) ? v : {};
  const d = defaultCompany();
  const q = isObj(r.quiet) ? r.quiet : {};
  const mo = isObj(r.morning) ? r.morning : {};
  const fresh: Record<string, FreshCard> = {};
  if (isObj(r.fresh)) for (const [k, c] of Object.entries(r.fresh)) fresh[k] = normalizeFresh(c);
  const globalTools: Record<string, string> = {};
  if (isObj(r.globalTools)) for (const [k, s] of Object.entries(r.globalTools)) if (typeof s === 'string') globalTools[k] = s;
  return {
    schema: num(r.schema, d.schema),
    workingAtOnce: num(r.workingAtOnce, d.workingAtOnce),
    chiefId: strOrNull(r.chiefId),
    showTeamChatsInList: bool(r.showTeamChatsInList, d.showTeamChatsInList),
    globalTools,
    fresh,
    paused: bool(r.paused),
    raiseTo: strOrNull(r.raiseTo),
    dayTurnCap: num(r.dayTurnCap, d.dayTurnCap),
    capRaisedOn: strOrNull(r.capRaisedOn),
    notifyMode: str(r.notifyMode, d.notifyMode),
    quiet: {
      followDnd: bool(q.followDnd, d.quiet.followDnd),
      ownHours: bool(q.ownHours, d.quiet.ownHours),
      from: str(q.from, d.quiet.from),
      to: str(q.to, d.quiet.to),
      stillBlocked: bool(q.stillBlocked, d.quiet.stillBlocked),
    },
    routinesOn: bool(r.routinesOn, d.routinesOn),
    catchUpMissed: bool(r.catchUpMissed, d.catchUpMissed),
    morning: { on: bool(mo.on, d.morning.on), at: str(mo.at, d.morning.at) },
    createdAt: num(r.createdAt, d.createdAt),
    updatedAt: num(r.updatedAt, d.updatedAt),
  };
}

/** member.json as the app writes it (encodeDefaults, explicitNulls = false: null fields left out). */
export function memberJson(m: Member): Raw {
  return dropNulls({ ...m });
}

export function teamJson(t: Team): Raw {
  return dropNulls({ ...t });
}

export function companyJson(c: CompanySettings): Raw {
  return dropNulls({ ...c });
}

function dropNulls(o: Raw): Raw {
  for (const k of Object.keys(o)) if (o[k] === null || o[k] === undefined) delete o[k];
  return o;
}

// ------------------------------------------------------------------ views (host → the Teams page)

/** What the user can do about a member that can't work (the UI turns each into a button). */
export type HealthFix = 'NONE' | 'TURN_ON_AGENT' | 'OPEN_TROUBLESHOOT' | 'INSTALL' | 'SIGN_IN' | 'PICK_MODEL' | 'WAIT';

/** Can this member work right now? (the app's MemberHealth.Status) */
export interface MemberHealthView {
  ok: boolean;
  /** One short sentence for the member's face ("Signed out of Claude"). Empty when ok. */
  reason: string;
  fix: HealthFix;
  /** The model the member will really run on (a backup when the main one is gone). */
  model: string;
  onBackup: boolean;
  /** The thinking level, moved to the nearest offered one when the model lacks it. */
  effort: string;
}

export interface MemberView {
  member: Member;
  /** Saved a lesson or a note about someone since the user last opened its Growth tab (the "new lesson" mark). */
  grew?: boolean;
  health: MemberHealthView;
  /** What it is doing now ("answering you in a DM"), null when idle. */
  working: string | null;
  /** Paused by itself, by a paused team, or everyone. */
  paused: boolean;
}

export interface TeamChatView {
  chat: TeamChat;
  unread: number;
  /** The newest line (level: 0 log · 1 badge · 2 message · 3 needs you; the pet reacts to level-2 member lines). */
  last: { seq: number; speaker: string; text: string; at: number; level: number } | null;
}

/** A chat's round right now (src/core/teams/chats): who speaks, and the user's messages waiting for the speaker. */
export interface RoundView {
  /** The member speaking now (null: nobody; the round may still have members waiting their turn). */
  speaking: string | null;
  /** The user's messages typed while a member spoke: they go out together when it finishes. */
  queued: string[];
}

/** Work that waited from before AntiGem closed (letters of a cut turn): nothing runs until the user picks Continue or Drop. */
export interface HeldView {
  count: number;
  /** One line per member and place ("Raj · Core", "Lin · a DM"). */
  places: string[];
}

/** Everything the Teams page lists, again on every change. */
export interface TeamsSnapshot {
  /** Bumps on every change. */
  version: number;
  /** This window runs the members; other VS Code windows only show (and send their changes to it). */
  leader: boolean;
  company: CompanySettings;
  members: MemberView[];
  teams: Team[];
  chats: TeamChatView[];
  /** Every member's DM topics (not the old ones a fresh start replaced), newest first. */
  topics: TeamSession[];
  /** Newest first. */
  activity: { at: number; kind: string; text: string }[];
  /** Open Needs-you items. */
  needs: number;
  /** Chat id → its round now (only chats with one). */
  rounds: Record<string, RoundView>;
  held: HeldView;
  /** The newest tasks (≤ 300), newest change first. */
  tasks: TeamTask[];
  /** Task id → the owner's work chat for it ("Open work"). */
  taskWork: Record<string, { chatId: string; agent: string }>;
  /** Open Needs-you items (team rule suggestions, lessons waiting, task questions…), oldest first. */
  needItems: NeedRow[];
  /** YOU.md: what every member knows about the user, one line each (Settings → Teams → Growth). */
  you: string[];
  /** Member turns today: all, and those on work members started themselves (Settings → Teams → Daily budget). */
  usedToday: { all: number; free: number };
  /** Every "Always for <member>" rule: [member id, key], oldest first (Settings → Teams → Always allowed). */
  allowRules: [string, string][];
  /** Every routine, oldest first (Teams ⋮ → Routines). */
  routines: Routine[];
}

/** One chat's transcript for its page (the newest lines, oldest first). */
export interface TeamChatLinesView {
  chatId: string;
  lines: ChatLine[];
}

/** One member's page: its files, its DM topics and its life log (asked for when the page opens). */
export interface MemberDetailView {
  id: string;
  files: Record<'SOUL.md' | 'SELF.md' | 'PEOPLE.md' | 'MEMORY.md', string>;
  /** Its DM topics, newest first. */
  topics: TeamSession[];
  /** Its life log, newest first. */
  life: LifeLine[];
  /** Every change to its files, newest first (the Growth tab's History with Undo). */
  history: GrowthRow[];
  /** Feedback recorded for its next turn. */
  feedbackWaiting: number;
}

/** A new member from the editor (the app's TeamCore.NewMember). */
export interface NewMember {
  name: string;
  agent: string;
  role: string;
  about: string;
  model: string;
  effort: string;
  soul: string;
  access: string;
  folder?: string | null;
  look: MemberLook;
  workModel: string;
  workEffort: string;
}

// ------------------------------------------------------------------ templates, export, import (the app's TeamShare)

/**
 * What a template or an exported `.antigem-team.md` file proposes (the app's share/TeamShare.kt TeamPlan, same JSON). The
 * user reviews every member (agent, model, name); nothing exists until they click Create. Never chats, letters, the life
 * log or secrets; memory and growth only when the user ticks "include memory".
 */
export interface TeamPlan {
  version: number;
  teams: PlanTeam[];
  members: PlanMember[];
  /** Imported routines arrive paused: the user turns each on (nothing runs that the user didn't set). */
  routines: PlanRoutine[];
}

export interface PlanTeam {
  name: string;
  purpose: string;
  /** A member's name in the plan. */
  lead?: string | null;
  members: string[];
  notes: string;
}

export interface PlanMember {
  name: string;
  role: string;
  about: string;
  soul: string;
  look: MemberLook;
  /** A suggestion: the review keeps it only when that agent is on, else the user's new-chat agent. */
  agent: string;
  model: string;
  effort: string;
  workModel: string;
  workEffort: string;
  access: string;
  self: string;
  people: string;
  memory: string;
}

export interface PlanRoutine {
  member: string;
  title: string;
  schedule: string;
  instructions: string;
  notify: boolean;
  alsoAtNight: boolean;
}

/** One member as the user left it on the review page. */
export interface PlanPick {
  /** The plan member's name (after the review's renames). */
  plan: string;
  include: boolean;
  name: string;
  agent: string;
  model: string;
  effort: string;
}

const planStr = (v: unknown) => (typeof v === 'string' ? v : '');

/** A plan from JSON of any age (the phone's or ours): missing fields get their defaults. */
export function normalizePlan(raw: unknown): TeamPlan {
  const r = isObj(raw) ? raw : {};
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter(isObj) : []);
  return {
    version: typeof r.version === 'number' ? r.version : 1,
    teams: arr(r.teams).map((t) => ({
      name: planStr(t.name),
      purpose: planStr(t.purpose),
      lead: typeof t.lead === 'string' ? t.lead : null,
      members: Array.isArray(t.members) ? t.members.filter((x): x is string => typeof x === 'string') : [],
      notes: planStr(t.notes),
    })),
    members: arr(r.members)
      .map((m) => ({
        name: planStr(m.name),
        role: planStr(m.role),
        about: planStr(m.about),
        soul: planStr(m.soul),
        look: normalizeLook(m.look),
        agent: planStr(m.agent),
        model: planStr(m.model),
        effort: planStr(m.effort),
        workModel: planStr(m.workModel),
        workEffort: planStr(m.workEffort),
        access: planStr(m.access) || Access.EDIT,
        self: planStr(m.self),
        people: planStr(m.people),
        memory: planStr(m.memory),
      }))
      .filter((m) => m.name.trim()),
    routines: arr(r.routines).map((x) => ({
      member: planStr(x.member),
      title: planStr(x.title),
      schedule: planStr(x.schedule),
      instructions: planStr(x.instructions),
      notify: x.notify === true,
      alsoAtNight: x.alsoAtNight === true,
    })),
  };
}

/** A free name like base ("Maya", "Maya2", …) among the existing members' names and taken. */
export function freeName(existing: string[], base: string, taken: string[]): string {
  const all = new Set([...existing, ...taken].map((n) => n.toLowerCase()));
  if (!all.has(base.toLowerCase())) return base;
  let n = 2;
  while (all.has(`${base}${n}`.toLowerCase())) n++;
  return `${base}${n}`;
}

/** What the Teams page asks the host to do (each answered by a teamsDone with the same reqId). */
export type TeamsAction =
  | { kind: 'createMember'; member: NewMember }
  | { kind: 'updateMember'; member: Member; soul?: string | null }
  | { kind: 'deleteMember'; id: string }
  | { kind: 'pauseMember'; id: string; paused: boolean }
  | { kind: 'writeFile'; id: string; name: string; text: string }
  | { kind: 'pauseAll'; paused: boolean }
  | { kind: 'saveCompany'; company: CompanySettings }
  | { kind: 'createTeam'; name: string; purpose: string; lead: string | null; members: string[] }
  | { kind: 'updateTeam'; team: Team }
  | { kind: 'deleteTeam'; id: string }
  | { kind: 'pauseTeam'; id: string; paused: boolean }
  | { kind: 'writeTeamNotes'; id: string; text: string }
  /** TEAM.md of a team (answered in teamsDone's text). */
  | { kind: 'readTeamNotes'; id: string }
  /** "Continue with a member…": the end of this chat goes (hidden) into the member's next new DM. */
  | { kind: 'handOver'; memberId: string; conversationId: string }
  /** "Make this chat a member's…": an existing chat of the member's agent becomes one of its DM topics. */
  | { kind: 'adoptChat'; memberId: string; conversationId: string; agent: string; title: string }
  /** Chat ⋮ → Start fresh now: a member chat's next message continues in a fresh chat with a summary. */
  | { kind: 'startFresh'; conversationId: string }
  // ---- groups, team chats, side chats (8.2)
  /** A group chat of the user and these members; hostId answers when nobody is named. */
  | { kind: 'createGroup'; title: string; members: string[]; hostId: string | null }
  /** The user writes in a group / team chat (a side chat becomes a group the user is in). replyTo: the line's seq. */
  | { kind: 'postLine'; chatId: string; text: string; replyTo?: number | null }
  /** Drops one of the user's queued messages (the ✕ on the strip above the composer). */
  | { kind: 'dropQueued'; chatId: string; index: number }
  /** Stop: the speaker stops, nobody else answers this message, the queue is cleared. */
  | { kind: 'stopChat'; chatId: string }
  /** Hold a member in this chat (skipped until released; its lines wait for it). */
  | { kind: 'hold'; chatId: string; memberId: string; on: boolean }
  /** The chat's page was seen up to its newest line (unread dots go). */
  | { kind: 'markRead'; chatId: string }
  /** Mute a chat until then (0 = unmute). */
  | { kind: 'muteChat'; chatId: string; until: number }
  | { kind: 'renameChat'; chatId: string; title: string }
  | { kind: 'deleteChat'; chatId: string }
  /** Work that waited from before AntiGem closed: run it (each turn told it may have been cut) or drop it. */
  | { kind: 'continueHeld' }
  | { kind: 'dropHeld' }
  // ---- tasks (8.3)
  /** The user gives a task: to a member or a team (its lead splits it); its card goes to cardChat (else the team's chat). */
  | { kind: 'createTask'; to: string; title: string; brief: string; doneWhen?: string | null; reviewer?: string | null; cardChat?: string | null; userWords?: string | null }
  /** The user answers a task's question (Needs you). */
  | { kind: 'answerTask'; id: string; answer: string }
  | { kind: 'retryTask'; id: string }
  | { kind: 'cancelTask'; id: string }
  | { kind: 'reassignTask'; id: string; to: string }
  /** "Give as task…": the end of a normal chat as text for the task's brief (answered in teamsDone's text). */
  | { kind: 'chatTail'; conversationId: string }
  // ---- growth (8.4)
  /** 👍 / 👎 on a member's line (null: remove the reaction). */
  | { kind: 'react'; seq: number; reaction: 'up' | 'down' | null }
  /** "Tell Raj what was wrong": a correction for the member's next turn (nothing runs now). */
  | { kind: 'tellWrong'; seq: number; text: string }
  | { kind: 'praise'; memberId: string }
  /** Undo one change of a member's history. */
  | { kind: 'undoGrowth'; id: number }
  | { kind: 'resetGrowth'; memberId: string }
  /** The Growth tab was seen (the "new lesson" mark goes). */
  | { kind: 'growthSeen'; memberId: string }
  /** Settings → Teams → Growth: global Agent Memory notes into YOU.md (answered with the count in teamsDone's text). */
  | { kind: 'importAgentMemory' }
  | { kind: 'removeYouLine'; line: string }
  /** A lead's team rule suggestion: Accept (with the user's edit) or No. */
  | { kind: 'answerRule'; needId: string; accept: boolean; text?: string | null }
  /** A lesson waiting ("Ask me before keeping a lesson"): Keep (with the user's edit) or Don't keep. */
  | { kind: 'answerLesson'; needId: string; keep: boolean; text?: string | null }
  /**
   * Any Needs-you item (the app's TeamNeeds.answer): approval → approve / always / deny; question → the answer in text;
   * setup → allow / decline; budget → raise / wait; rule, lesson → accept / no (text: the user's edit).
   */
  | { kind: 'answerNeed'; needId: string; action: string; text?: string | null }
  /** Settings → Teams → Always allowed: Remove. */
  | { kind: 'removeAllow'; memberId: string; key: string }
  /** Teams ⋮ → Routines (docs/teams/04-tasks.md § Recurring): only the user makes routines. */
  | { kind: 'createRoutine'; draft: RoutineDraftView }
  | { kind: 'updateRoutine'; routine: Routine }
  | { kind: 'setRoutinePaused'; id: string; paused: boolean }
  | { kind: 'deleteRoutine'; id: string }
  /** Run now (where members run: the host forwards it there). */
  | { kind: 'runRoutine'; id: string }
  /** A template or an imported file, as the user reviewed it: members, then teams, then routines (paused). */
  | { kind: 'createFromPlan'; plan: TeamPlan; picks: PlanPick[]; includeMemory: boolean }
  /** Export teams (empty = everyone) to a `.antigem-team.md` file the user picks (the host's save dialog). */
  | { kind: 'exportTeams'; teamIds: string[]; title: string; includeMemory: boolean }
  /** Pick a team file (the host's open dialog): answered with the plan's JSON in `text` (null: the user cancelled). */
  | { kind: 'importTeamFile' };

/** The New routine dialog's fields. */
export interface RoutineDraftView {
  memberId: string;
  title: string;
  schedule: string;
  instructions: string;
  postTo?: string | null;
  notify?: boolean;
}
