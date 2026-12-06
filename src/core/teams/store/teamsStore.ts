// Everything of Teams that changes often: the app's `teams.db` (data/teams/store/TeamsDb.kt) as plain JSON files, since
// VS Code 1.90's Node has no SQLite (user decision 4, docs/app-parity/00-README.md). Same tables, same method names,
// so a fix on one side is easy to find on the other. Under ~/.antigem/teams/db/:
//   seq.json                                 counters (lines, life, signals, growth, activity: like AUTOINCREMENT)
//   sessions.json chats.json tasks.json letters.json needs.json routines.json allow.json seen.json growth.json
//                                            one JSON object per table (id → row), rewritten whole (temp + rename)
//   lines/<chatId>.ndjson                    a chat's transcript (an edit rewrites that chat's file)
//   life/<memberId>.ndjson                   a member's life log
//   signals.ndjson activity.ndjson usage.ndjson   append-only logs (old rows trimmed)
// Reads are cached until the file changes on disk (another window wrote it); a write re-reads the newest file first,
// so two windows lose nothing but a same-millisecond race. Only the leader window runs members, so almost every write
// comes from one process.
import fs from 'node:fs';
import path from 'node:path';
import type {
  ActivityRow,
  HeldView,
  RoundView,
  ChatLine,
  GrowthRow,
  LifeLine,
  Letter,
  NeedRow,
  Routine,
  Signal,
  TeamChat,
  TeamSession,
  TeamTask,
  UsageRow,
} from '../models';
import { safeId } from './teamFiles';
import { appendLine, writeAtomic } from './fsx';

type Seqs = { line: number; life: number; signal: number; growth: number; activity: number };

/** Delivered letters are kept this long (the mailbox only needs pending ones). */
const LETTER_KEEP_MS = 7 * 86_400_000;
/** Usage rows older than this go (the budget counts one day; stats a week). */
const USAGE_KEEP_MS = 35 * 86_400_000;
/** The Activity feed keeps about this many of its newest lines. */
const ACTIVITY_KEEP = 2_000;

/** One cached file: parsed once per change on disk. */
class Cached<T> {
  private mtime = -1;
  private size = -1;
  private value: T | null = null;

  constructor(
    readonly file: string,
    private readonly parse: (text: string) => T,
    private readonly empty: () => T,
  ) {}

  get(): T {
    let st: fs.Stats | null = null;
    try {
      st = fs.statSync(this.file);
    } catch {
      /* missing */
    }
    if (!st) {
      if (this.mtime !== 0 || this.value === null) {
        this.value = this.empty();
        this.mtime = 0;
        this.size = 0;
      }
      return this.value;
    }
    if (this.value !== null && st.mtimeMs === this.mtime && st.size === this.size) return this.value;
    let v: T;
    try {
      v = this.parse(fs.readFileSync(this.file, 'utf8'));
    } catch {
      v = this.empty();
    }
    this.value = v;
    this.mtime = st.mtimeMs;
    this.size = st.size;
    return v;
  }

  /** The cached value when it still matches the file on disk (null: not loaded, or the file changed since). */
  fresh(): T | null {
    if (this.value === null) return null;
    try {
      const st = fs.statSync(this.file);
      return st.mtimeMs === this.mtime && st.size === this.size ? this.value : null;
    } catch {
      return this.mtime === 0 ? this.value : null;
    }
  }

  /** Remembers what was just written (the next get() still re-reads if another window changed it since). */
  wrote(v: T) {
    this.value = v;
    try {
      const st = fs.statSync(this.file);
      this.mtime = st.mtimeMs;
      this.size = st.size;
    } catch {
      this.mtime = -1;
    }
  }
}

/** A table: id → row, one JSON file. */
class Table<T> {
  private c: Cached<Record<string, T>>;

  constructor(readonly file: string) {
    this.c = new Cached(file, (t) => {
      const o = JSON.parse(t) as unknown;
      return o && typeof o === 'object' && !Array.isArray(o) ? (o as Record<string, T>) : {};
    }, () => ({}));
  }

  all(): Record<string, T> {
    return this.c.get();
  }

  rows(): T[] {
    return Object.values(this.c.get());
  }

  get(id: string): T | undefined {
    return this.c.get()[id];
  }

  /** Changes the newest copy of the table and writes it whole. */
  update(change: (rows: Record<string, T>) => void) {
    const next = { ...this.c.get() };
    change(next);
    writeAtomic(this.file, `${JSON.stringify(next)}\n`);
    this.c.wrote(next);
  }
}

/** An append-only NDJSON log, cached. */
class Log<T> {
  private c: Cached<T[]>;

  constructor(readonly file: string) {
    this.c = new Cached(file, parseLines<T>, () => []);
  }

  rows(): T[] {
    return this.c.get();
  }

  append(row: T) {
    const before = this.c.fresh();
    appendLine(this.file, row);
    // the cache matched the file before this append: add the row instead of re-reading everything (else the next
    // read loads the file again, with this row and whatever another window added)
    if (before) this.c.wrote([...before, row]);
  }

  rewrite(rows: T[]) {
    writeAtomic(this.file, rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
    this.c.wrote(rows);
  }
}

function parseLines<T>(text: string): T[] {
  const out: T[] = [];
  for (const line of text.split('\n')) {
    if (!line.trim()) continue;
    try {
      out.push(JSON.parse(line) as T);
    } catch {
      /* a half-written last line: skipped */
    }
  }
  return out;
}

export class TeamsStore {
  readonly dir: string;
  private sessionsT: Table<TeamSession>;
  private chatsT: Table<TeamChat>;
  private tasksT: Table<TeamTask>;
  private lettersT: Table<Letter>;
  private needsT: Table<NeedRow>;
  private routinesT: Table<Routine>;
  private allowT: Table<{ memberId: string; key: string; createdAt: number }>;
  private seenT: Table<number>;
  private growthT: Table<GrowthRow>;
  private seqT: Table<number>;
  private liveT: Table<{ startedAt: number; endedAt: number }>;
  private roundsT: Table<RoundView>;
  private heldT: Table<HeldView>;
  private signalsL: Log<Signal>;
  private activityL: Log<ActivityRow>;
  private usageL: Log<UsageRow>;
  private lineLogs = new Map<string, Log<ChatLine>>();
  private lifeLogs = new Map<string, Log<LifeLine>>();
  /** Called after every write (TeamCore bumps its version and tells other windows). */
  onWrite: (() => void) | null = null;

  constructor(teamsRoot: string) {
    this.dir = path.join(teamsRoot, 'db');
    const f = (n: string) => path.join(this.dir, n);
    this.sessionsT = new Table(f('sessions.json'));
    this.chatsT = new Table(f('chats.json'));
    this.tasksT = new Table(f('tasks.json'));
    this.lettersT = new Table(f('letters.json'));
    this.needsT = new Table(f('needs.json'));
    this.routinesT = new Table(f('routines.json'));
    this.allowT = new Table(f('allow.json'));
    this.seenT = new Table(f('seen.json'));
    this.growthT = new Table(f('growth.json'));
    this.seqT = new Table(f('seq.json'));
    this.liveT = new Table(f('live.json'));
    this.roundsT = new Table(f('rounds.json'));
    this.heldT = new Table(f('held.json'));
    this.signalsL = new Log(f('signals.ndjson'));
    this.activityL = new Log(f('activity.ndjson'));
    this.usageL = new Log(f('usage.ndjson'));
  }

  private changed() {
    this.onWrite?.();
  }

  /** The next number of a counter (1, 2, …), like an AUTOINCREMENT key. */
  private next(kind: keyof Seqs): number {
    let n = 0;
    this.seqT.update((s) => {
      n = (s[kind] ?? 0) + 1;
      s[kind] = n;
    });
    return n;
  }

  private linesLog(chatId: string): Log<ChatLine> {
    let l = this.lineLogs.get(chatId);
    if (!l) this.lineLogs.set(chatId, (l = new Log(path.join(this.dir, 'lines', `${safeId(chatId)}.ndjson`))));
    return l;
  }

  private lifeLog(memberId: string): Log<LifeLine> {
    let l = this.lifeLogs.get(memberId);
    if (!l) this.lifeLogs.set(memberId, (l = new Log(path.join(this.dir, 'life', `${safeId(memberId)}.ndjson`))));
    return l;
  }

  /** Trims logs that only grow (once at start). */
  tidy(now = Date.now()) {
    const usage = this.usageL.rows();
    const keepUsage = usage.filter((u) => now - u.at < USAGE_KEEP_MS);
    if (keepUsage.length < usage.length) this.usageL.rewrite(keepUsage);
    const act = this.activityL.rows();
    if (act.length > ACTIVITY_KEEP * 1.5) this.activityL.rewrite(act.slice(-ACTIVITY_KEEP));
    const old = this.lettersT.rows().filter((l) => l.deliveredAt && now - l.deliveredAt > LETTER_KEEP_MS);
    if (old.length) this.lettersT.update((t) => old.forEach((l) => delete t[l.id]));
  }

  // ------------------------------------------------------------------ sessions

  putSession(s: TeamSession) {
    this.sessionsT.update((t) => {
      // one session per native chat (the app's UNIQUE index on nativeChatId)
      for (const [id, o] of Object.entries(t)) if (id !== s.id && o.nativeChatId === s.nativeChatId) delete t[id];
      t[s.id] = { ...s };
    });
    this.changed();
  }

  /** A member's sessions (all members': null), newest first; archived ones only with includeArchived. */
  sessions(memberId: string | null = null, includeArchived = false): TeamSession[] {
    return this.sessionsT
      .rows()
      .filter((s) => (memberId === null || s.memberId === memberId) && (includeArchived || !s.archived))
      .sort((a, b) => b.createdAt - a.createdAt);
  }

  session(id: string): TeamSession | null {
    return this.sessionsT.get(id) ?? null;
  }

  sessionByNative(nativeChatId: string): TeamSession | null {
    return this.sessionsT.rows().find((s) => s.nativeChatId === nativeChatId) ?? null;
  }

  /** Every native chat id Teams owns (archived ones too: they stay out of the chat list), and the listed ones. */
  allNativeIds(): { all: Set<string>; listed: Set<string> } {
    const all = new Set<string>();
    const listed = new Set<string>();
    for (const s of this.sessionsT.rows()) {
      all.add(s.nativeChatId);
      if (s.listed && !s.archived) listed.add(s.nativeChatId);
    }
    return { all, listed };
  }

  /** Native chat id → member id of the DMs the user opened (listed, not archived): the chat list shows their faces. */
  listedMembers(): Map<string, string> {
    const out = new Map<string, string>();
    for (const s of this.sessionsT.rows()) if (s.listed && !s.archived) out.set(s.nativeChatId, s.memberId);
    return out;
  }

  deleteSessionsOf(memberId: string) {
    this.sessionsT.update((t) => {
      for (const [id, s] of Object.entries(t)) if (s.memberId === memberId) delete t[id];
    });
    this.changed();
  }

  // ------------------------------------------------------------------ chats and lines (docs/teams/03-conversations.md)

  putChat(c: TeamChat) {
    this.chatsT.update((t) => {
      t[c.id] = { ...c };
    });
    this.changed();
  }

  /** Newest first. */
  chats(): TeamChat[] {
    return this.chatsT.rows().sort((a, b) => b.updatedAt - a.updatedAt);
  }

  chat(id: string): TeamChat | null {
    return this.chatsT.get(id) ?? null;
  }

  deleteChat(id: string) {
    fs.rmSync(this.linesLog(id).file, { force: true });
    this.lineLogs.delete(id);
    this.chatsT.update((t) => {
      delete t[id];
    });
    this.changed();
  }

  /** Appends a line; returns its seq. */
  addLine(l: Omit<ChatLine, 'seq'> & { seq?: number }): number {
    const seq = this.next('line');
    this.linesLog(l.chatId).append({ ...l, seq } as ChatLine);
    this.changed();
    return seq;
  }

  /** Lines of chatId after afterSeq, oldest first (at most limit of the newest). */
  lines(chatId: string, afterSeq = 0, limit = 500): ChatLine[] {
    const all = this.linesLog(chatId).rows().filter((l) => l.seq > afterSeq);
    return all.slice(Math.max(0, all.length - limit));
  }

  lastLineSeq(chatId: string): number {
    const rows = this.linesLog(chatId).rows();
    return rows.length ? rows[rows.length - 1].seq : 0;
  }

  /** Lines for the user (level ≥ 1, not the user's own) after afterSeq: the unread count of a chat. */
  unreadFor(chatId: string, afterSeq: number): number {
    return this.linesLog(chatId)
      .rows()
      .filter((l) => l.seq > afterSeq && l.level >= 1 && l.speaker !== 'user').length;
  }

  /** The line with this seq in any chat. */
  line(seq: number): ChatLine | null {
    for (const c of this.chatsT.rows()) {
      const hit = this.linesLog(c.id)
        .rows()
        .find((l) => l.seq === seq);
      if (hit) return hit;
    }
    return null;
  }

  private editLine(seq: number, change: (l: ChatLine) => ChatLine) {
    const at = this.line(seq);
    if (!at) return;
    const log = this.linesLog(at.chatId);
    log.rewrite(log.rows().map((l) => (l.seq === seq ? change({ ...l }) : l)));
    this.changed();
  }

  /** The user's reaction on a line: "up", "down" or null. */
  setReaction(seq: number, reaction: string | null) {
    this.editLine(seq, (l) => ({ ...l, reactions: reaction }));
  }

  updateLineText(seq: number, text: string, level?: number) {
    this.editLine(seq, (l) => ({ ...l, text, ...(level === undefined ? {} : { level }) }));
  }

  // ------------------------------------------------------------------ tasks (docs/teams/04-tasks.md)

  putTask(task: TeamTask) {
    this.tasksT.update((t) => {
      t[task.id] = { ...task };
    });
    this.changed();
  }

  task(id: string): TeamTask | null {
    return this.tasksT.get(id) ?? null;
  }

  taskByNum(num: number): TeamTask | null {
    return this.tasksT.rows().find((t) => t.num === num) ?? null;
  }

  /** Tasks (filtered), newest change first, at most limit. */
  tasks(where?: (t: TeamTask) => boolean, limit = 500): TeamTask[] {
    return this.tasksT
      .rows()
      .filter((t) => !where || where(t))
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, limit);
  }

  nextTaskNum(): number {
    return this.tasksT.rows().reduce((m, t) => Math.max(m, t.num), 0) + 1;
  }

  // ------------------------------------------------------------------ needs you, allow rules, usage (Phase 4)

  putNeed(n: Omit<NeedRow, 'createdAt' | 'resolvedAt'>) {
    if (this.needsT.get(n.id)) return; // CONFLICT_IGNORE
    this.needsT.update((t) => {
      t[n.id] = { ...n, createdAt: Date.now(), resolvedAt: null };
    });
    this.changed();
  }

  /** Open needs, oldest first. */
  openNeeds(): NeedRow[] {
    return this.needsT
      .rows()
      .filter((n) => !n.resolvedAt)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  /** An item by id, open or answered (null: never made). */
  needById(id: string): NeedRow | null {
    return this.needsT.get(id) ?? null;
  }

  resolveNeed(id: string) {
    if (!this.needsT.get(id)) return;
    this.needsT.update((t) => {
      t[id] = { ...t[id], resolvedAt: Date.now() };
    });
    this.changed();
  }

  addAllow(memberId: string, key: string) {
    const id = `${memberId}\n${key}`;
    if (this.allowT.get(id)) return;
    this.allowT.update((t) => {
      t[id] = { memberId, key, createdAt: Date.now() };
    });
    this.changed();
  }

  allowKeys(memberId: string): Set<string> {
    return new Set(this.allowT.rows().filter((a) => a.memberId === memberId).map((a) => a.key));
  }

  /** (memberId, key) of every Allow-always rule, oldest first. */
  allowRules(): [string, string][] {
    return this.allowT
      .rows()
      .sort((a, b) => a.createdAt - b.createdAt)
      .map((a) => [a.memberId, a.key]);
  }

  removeAllow(memberId: string, key: string) {
    this.allowT.update((t) => {
      delete t[`${memberId}\n${key}`];
    });
    this.changed();
  }

  /** Member turns since `since`: all, and those not the user's own work (place "free"). */
  turnsSince(since: number): { all: number; free: number } {
    let all = 0;
    let free = 0;
    for (const u of this.usageL.rows())
      if (u.at >= since) {
        all++;
        if (u.place === 'free') free++;
      }
    return { all, free };
  }

  addUsage(u: Omit<UsageRow, 'at'>) {
    this.usageL.append({ ...u, at: Date.now() });
  }

  usageRows(since = 0): UsageRow[] {
    return this.usageL.rows().filter((u) => u.at >= since);
  }

  // ------------------------------------------------------------------ letters (docs/teams/02-runtime.md § Letters)

  addLetter(l: Letter) {
    this.lettersT.update((t) => {
      t[l.id] = { ...l, deliveredAt: l.deliveredAt ?? null };
    });
    this.changed();
  }

  /** Letters not delivered yet, oldest first. */
  pendingLetters(): Letter[] {
    return this.lettersT
      .rows()
      .filter((l) => !l.deliveredAt)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  updateLetterText(id: string, text: string) {
    if (!this.lettersT.get(id)) return;
    this.lettersT.update((t) => {
      t[id] = { ...t[id], text };
    });
    this.changed();
  }

  markDelivered(ids: Iterable<string>) {
    const now = Date.now();
    this.lettersT.update((t) => {
      for (const id of ids) if (t[id]) t[id] = { ...t[id], deliveredAt: now };
    });
    this.changed();
  }

  dropLettersOf(memberId: string) {
    this.lettersT.update((t) => {
      for (const [id, l] of Object.entries(t)) if (l.to === memberId && !l.deliveredAt) delete t[id];
    });
    this.changed();
  }

  // ------------------------------------------------------------------ life log, activity

  /** One life-log line (place = where, in words); returns its seq. */
  addLife(memberId: string, place: string, text: string, sessionId: string | null = null, at = Date.now()): number {
    const seq = this.next('life');
    this.lifeLog(memberId).append({ seq, memberId, at, place, text, sessionId });
    this.changed();
    return seq;
  }

  /** The member's life lines after afterSeq (oldest first), at most limit of the newest, leaving out exceptSession's. */
  lifeSince(memberId: string, afterSeq: number, limit = 50, exceptSession: string | null = null): LifeLine[] {
    const rows = this.lifeLog(memberId)
      .rows()
      .filter((l) => l.seq > afterSeq && (!l.sessionId || l.sessionId !== (exceptSession ?? '')));
    return rows.slice(Math.max(0, rows.length - limit));
  }

  lastLifeSeq(memberId: string): number {
    const rows = this.lifeLog(memberId).rows();
    return rows.length ? rows[rows.length - 1].seq : 0;
  }

  addActivity(kind: string, text: string, refs: { memberId?: string | null; teamId?: string | null; chatId?: string | null; taskId?: string | null } = {}) {
    const seq = this.next('activity');
    this.activityL.append({ seq, at: Date.now(), kind, text, memberId: refs.memberId ?? null, teamId: refs.teamId ?? null, chatId: refs.chatId ?? null, taskId: refs.taskId ?? null });
    this.changed();
  }

  /** The newest activity lines, newest first. */
  activity(limit = 200): ActivityRow[] {
    const rows = this.activityL.rows();
    return rows.slice(Math.max(0, rows.length - limit)).reverse();
  }

  // ------------------------------------------------------------------ routines (docs/teams/04-tasks.md § Recurring)

  putRoutine(r: Routine) {
    this.routinesT.update((t) => {
      t[r.id] = { ...r };
    });
    this.changed();
  }

  /** Oldest first. */
  routines(): Routine[] {
    return this.routinesT.rows().sort((a, b) => a.createdAt - b.createdAt);
  }

  routine(id: string): Routine | null {
    return this.routinesT.get(id) ?? null;
  }

  deleteRoutine(id: string) {
    this.routinesT.update((t) => {
      delete t[id];
    });
    this.changed();
  }

  // ------------------------------------------------------------------ growth (docs/teams/05-growth.md)

  addSignal(kind: string, memberId: string, refs: { otherId?: string | null; taskId?: string | null; lineSeq?: number | null; data?: string | null } = {}): number {
    const id = this.next('signal');
    this.signalsL.append({ id, kind, memberId, otherId: refs.otherId ?? null, taskId: refs.taskId ?? null, lineSeq: refs.lineSeq ?? null, data: refs.data ?? null, at: Date.now() });
    this.changed();
    return id;
  }

  /** Signals about memberId after afterId, oldest first (at most limit of the newest). */
  signalsOf(memberId: string, afterId = 0, limit = 200): Signal[] {
    const rows = this.signalsL.rows().filter((s) => s.memberId === memberId && s.id > afterId);
    return rows.slice(Math.max(0, rows.length - limit));
  }

  /** Signals of these kinds, newest first. */
  signalsOfKinds(kinds: Iterable<string>, limit = 5_000): Signal[] {
    const k = new Set(kinds);
    if (!k.size) return [];
    return this.signalsL
      .rows()
      .filter((s) => k.has(s.kind))
      .reverse()
      .slice(0, limit);
  }

  deleteLineSignals(lineSeq: number, kinds: Iterable<string>) {
    const k = new Set(kinds);
    const rows = this.signalsL.rows();
    const keep = rows.filter((s) => !(s.lineSeq === lineSeq && k.has(s.kind)));
    if (keep.length === rows.length) return;
    this.signalsL.rewrite(keep);
    this.changed();
  }

  addGrowth(memberId: string, file: string, op: string, before: string | null, after: string | null, because: string | null): number {
    const id = this.next('growth');
    this.growthT.update((t) => {
      t[String(id)] = { id, memberId, file, op, before, after, because, at: Date.now(), undoneAt: null };
    });
    this.changed();
    return id;
  }

  /** A member's journal, newest first. */
  growthOf(memberId: string, limit = 200): GrowthRow[] {
    return this.growthT
      .rows()
      .filter((g) => g.memberId === memberId)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit);
  }

  growthRow(id: number): GrowthRow | null {
    return this.growthT.get(String(id)) ?? null;
  }

  markUndone(id: number) {
    if (!this.growthT.get(String(id))) return;
    this.growthT.update((t) => {
      t[String(id)] = { ...t[String(id)], undoneAt: Date.now() };
    });
    this.changed();
  }

  /** The newest lesson or note about a person the member saved itself (the "grew" dot). */
  lastGrewId(memberId: string): number {
    let max = 0;
    for (const g of this.growthT.rows())
      if (g.memberId === memberId && g.op === 'add' && !g.undoneAt && (g.file === 'SELF.md' || g.file.startsWith('PEOPLE.md#'))) max = Math.max(max, g.id);
    return max;
  }

  // ------------------------------------------------------------------ live turns (shared by every VS Code window)

  /** A member session's turn runs now (team_mcp answers it; the window serving MCP may not be the one running it). */
  turnStarted(sessionId: string) {
    this.liveT.update((t) => {
      t[sessionId] = { startedAt: Date.now(), endedAt: 0 };
      // old marks go (a window that closed mid-turn leaves one behind)
      for (const [id, v] of Object.entries(t)) if (Date.now() - Math.max(v.startedAt, v.endedAt) > 6 * 3_600_000) delete t[id];
    });
  }

  turnEnded(sessionId: string) {
    if (!this.liveT.get(sessionId)) return;
    this.liveT.update((t) => {
      if (t[sessionId]) t[sessionId] = { ...t[sessionId], endedAt: Date.now() };
    });
  }

  /** The session's turn mark: running (endedAt 0) or when it ended; null = never ran. */
  turnMark(sessionId: string): { startedAt: number; endedAt: number } | null {
    return this.liveT.get(sessionId) ?? null;
  }

  // ------------------------------------------------------------------ rounds and held work (written by the window that runs members)

  /** A chat's round now (null: none); every window's Teams page shows it. */
  putRound(chatId: string, view: RoundView | null) {
    const cur = this.roundsT.get(chatId);
    if (!view && !cur) return;
    if (view && cur && JSON.stringify(view) === JSON.stringify(cur)) return;
    this.roundsT.update((t) => {
      if (view) t[chatId] = view;
      else delete t[chatId];
    });
    this.changed();
  }

  rounds(): Record<string, RoundView> {
    return this.roundsT.all();
  }

  /** Clears every round (the window that ran them starts again: nothing is running any more). */
  clearRounds() {
    if (!Object.keys(this.roundsT.all()).length) return;
    this.roundsT.update((t) => {
      for (const k of Object.keys(t)) delete t[k];
    });
    this.changed();
  }

  setHeld(view: HeldView) {
    const cur = this.heldT.get('held');
    if (cur && JSON.stringify(cur) === JSON.stringify(view)) return;
    this.heldT.update((t) => {
      t.held = view;
    });
    this.changed();
  }

  held(): HeldView {
    return this.heldT.get('held') ?? { count: 0, places: [] };
  }

  seen(key: string): number {
    return this.seenT.get(key) ?? 0;
  }

  setSeen(key: string, value: number) {
    this.seenT.update((t) => {
      t[key] = value;
    });
    this.changed();
  }
}
