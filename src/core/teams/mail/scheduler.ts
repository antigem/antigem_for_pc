// The mailbox scheduler: port of the app's data/teams/mail/Scheduler.kt (docs/teams/02-runtime.md § The scheduler):
// members with letters, not busy, not paused, able to work, at most "members working at once" together; all letters of
// one member for the same place go into one turn. Letters stay in the store until their turn ran. Letters left from
// before this window started running members (a closed window, a cut turn) are **held**: nothing runs by itself after a
// restart; the user sees them and picks Continue or Drop.
// Runs only in the window that runs members (the leader). The daily budget (safety/budget.ts): work members started
// themselves waits once today's turns are used (one Needs-you item); the user's own work goes on. Pausing a member, a
// team or everyone stops their running turns (stopPaused). Not here: the phone's low-power rule (VS Code has no
// battery). A task's letters run as task turns (tasks/turns.ts, chosen by deps.run).
import type { HeldView, Letter, Member } from '../models';
import type { TeamCore } from '../TeamCore';
import { budgetExhausted } from '../safety/budget';
import { addBudgetNeed } from '../safety/needs';

/** The scheduler looks again this often even without a kick. */
const TICK_MS = 30_000;

export interface SchedulerDeps {
  /** Runs the letters of one place for m (resolves when the turn is over). */
  run(m: Member, batch: Letter[]): Promise<void>;
  /** Stops m's running turn in chat chatId. */
  stopSession(memberId: string, chatId: string): void;
  /** The user dropped held work: the task tree under rootId is cancelled without reports (tasks/engine.ts). */
  dropTree?(rootId: string, why: string): void;
  /** m was paused while its turn ran: stop it (chatId: the chat it speaks in, null for a task). */
  stopMember?(memberId: string, chatId: string | null): void;
  log(msg: string): void;
}

/** The user directly asked for this: a round they started, or a task whose request came from them. */
export function userWork(core: TeamCore, batch: Letter[]): boolean {
  return batch.some((l) => {
    if (l.taskId) {
      const t = core.db.task(l.taskId);
      return !!t && core.db.task(t.rootId)?.requester === 'user';
    }
    if (l.chatId) return (l.from === 'core' && l.kind === 'message') || l.kind === 'report';
    return false;
  });
}

const placeOf = (l: Letter) => (l.taskId ? `t:${l.taskId}` : l.chatId ? `c:${l.chatId}` : l.replyToSession ? `s:${l.replyToSession}` : 'x');

export class Scheduler {
  private readonly running = new Map<string, Promise<void>>();
  /** Member id → the chat its running turn is in (Stop). */
  private readonly runningChat = new Map<string, string>();
  /** Members whose running turn was stopped by a pause (stopped once). */
  private readonly pauseStopped = new Set<string>();
  /** When this window started running members: letters older than this are held until the user decides. */
  startedAt = Date.now();
  private released = false;
  private started = false;
  private timer: NodeJS.Timeout | null = null;
  private kickTimer: NodeJS.Timeout | null = null;
  private disposed = false;

  constructor(
    private readonly core: TeamCore,
    private readonly deps: SchedulerDeps,
  ) {}

  start() {
    if (this.started) return;
    this.started = true;
    this.startedAt = Date.now();
    this.timer = setInterval(() => this.tick(), TICK_MS);
    this.kick();
  }

  /** Stops looking at letters (turns already running end by themselves). */
  dispose() {
    this.disposed = true;
    if (this.timer) clearInterval(this.timer);
    if (this.kickTimer) clearTimeout(this.kickTimer);
    this.timer = null;
    this.kickTimer = null;
  }

  /** Look at the letters soon (a new letter, a turn ended, a member came back). */
  kick() {
    if (this.kickTimer || this.disposed) return;
    this.kickTimer = setTimeout(() => {
      this.kickTimer = null;
      this.tick();
    }, 0);
  }

  isRunning(memberId: string) {
    return this.running.has(memberId);
  }

  /** How many turns the scheduler runs now. */
  get runningCount() {
    return this.running.size;
  }

  /**
   * Pause a member, a team or everyone (any window: the leader sees the change): their running turns stop, as in the
   * app's TeamCore.stopRunning (DM answers go on). A stopped task goes back to To do and waits for the member.
   */
  stopPaused() {
    for (const id of this.running.keys()) {
      const m = this.core.member(id);
      if (!m || !this.core.isPaused(m) || this.pauseStopped.has(id)) continue;
      this.pauseStopped.add(id);
      this.deps.log(`[teams] ${m.name} was paused: its turn stops`);
      this.deps.stopMember?.(id, this.runningChat.get(id) ?? null);
    }
  }

  /** Stop the member's turn in chatId (the chat's Stop button). */
  stopTurn(memberId: string, chatId: string) {
    if (this.runningChat.get(memberId) !== chatId) return;
    this.deps.stopSession(memberId, chatId);
  }

  private isHeld(l: Letter) {
    return !this.released && l.createdAt < this.startedAt;
  }

  /** The user: Continue the work that waited from before AntiGem closed (each turn is told it may have been cut). */
  continueHeld() {
    const db = this.core.db;
    for (const l of db.pendingLetters().filter((x) => this.isHeld(x)))
      db.updateLetterText(l.id, `(AntiGem was closed while this waited or ran: check what is already done before redoing anything.) ${l.text}`);
    this.released = true;
    db.setHeld({ count: 0, places: [] });
    db.addActivity('resume', 'You continued the work that waited from before AntiGem closed');
    this.core.bump();
    this.kick();
  }

  /** The user: Drop it. Its tasks are cancelled quietly (no reports, nobody is woken), chat turns are forgotten. */
  dropHeld() {
    const db = this.core.db;
    const list = db.pendingLetters().filter((x) => this.isHeld(x));
    db.markDelivered(list.map((l) => l.id));
    const roots = new Set<string>();
    for (const l of list) {
      const root = l.taskId ? db.task(l.taskId)?.rootId : null;
      if (root) roots.add(root);
    }
    for (const r of roots) {
      try {
        this.deps.dropTree?.(r, 'dropped: AntiGem closed while it waited');
      } catch (e) {
        this.deps.log(`[teams] drop held task: ${(e as Error).message}`);
      }
    }
    this.released = true;
    db.setHeld({ count: 0, places: [] });
    db.addActivity('resume', `You dropped ${list.length} things that waited from before AntiGem closed`);
    this.core.bump();
  }

  /** What waits from before AntiGem closed: one line per member and place ("Raj · Core", "Lin · task #9"). */
  private publishHeld(pending: Letter[]) {
    if (this.released) return;
    const held = pending.filter((l) => this.isHeld(l));
    const keys = new Map<string, { to: string; place: string }>();
    for (const l of held) {
      const place = placeOf(l);
      keys.set(`${l.to}\n${place}`, { to: l.to, place });
    }
    const places = [...keys.values()].map(({ to, place }) => {
      const name = this.core.member(to)?.name ?? 'A member';
      if (place.startsWith('t:')) return `${name} · task #${this.core.db.task(place.slice(2))?.num ?? '?'}`;
      if (place.startsWith('c:')) return `${name} · ${this.core.db.chat(place.slice(2))?.title ?? 'a chat'}`;
      return `${name} · a DM`;
    });
    const view: HeldView = { count: held.length, places };
    this.core.db.setHeld(view);
  }

  private tick() {
    if (this.disposed) return;
    try {
      this.tickNow();
    } catch (e) {
      this.deps.log(`[teams] scheduler: ${(e as Error).message}`);
    }
  }

  private tickNow() {
    const c = this.core;
    const all = c.db.pendingLetters();
    this.publishHeld(all);
    const pending = all.filter((l) => !this.isHeld(l));
    if (!pending.length) return;
    const limit = Math.min(4, Math.max(1, Math.round(c.company.workingAtOnce) || 1));
    const byMember = new Map<string, Letter[]>();
    for (const l of pending) {
      const list = byMember.get(l.to);
      if (list) list.push(l);
      else byMember.set(l.to, [l]);
    }
    const minOf = (ls: Letter[], f: (l: Letter) => number) => Math.min(...ls.map(f));
    const order = [...byMember.entries()].sort(
      (a, b) => minOf(a[1], (l) => l.priority) - minOf(b[1], (l) => l.priority) || minOf(a[1], (l) => l.createdAt) - minOf(b[1], (l) => l.createdAt),
    );
    for (const [memberId, letters] of order) {
      if (this.running.size >= limit) break;
      if (this.running.has(memberId)) continue;
      const m = c.member(memberId);
      if (!m) {
        c.db.markDelivered(letters.map((l) => l.id));
        continue;
      }
      if (c.isPaused(m)) continue;
      if (!c.health(m).ok) continue;
      // busy in a DM (on screen, or a colleague's answer there): it answers when free
      if (c.working.has(m.id)) continue;
      const first = [...letters].sort((a, b) => a.priority - b.priority || a.createdAt - b.createdAt)[0];
      const place = placeOf(first);
      const batch = letters.filter((l) => placeOf(l) === place);
      // the daily budget: work the user didn't directly ask for waits (docs/teams/09-safety.md § Budgets)
      if (!userWork(c, batch) && budgetExhausted(c)) {
        addBudgetNeed(c);
        continue;
      }
      if (first.chatId) this.runningChat.set(m.id, first.chatId);
      const turn = (async () => {
        try {
          await this.deps.run(m, batch);
        } catch (e) {
          this.deps.log(`[teams] turn of ${m.name}: ${(e as Error).message}`);
        } finally {
          try {
            c.db.markDelivered(batch.map((l) => l.id));
          } catch (e) {
            this.deps.log(`[teams] letters of ${m.name}: ${(e as Error).message}`);
          }
          this.running.delete(m.id);
          this.runningChat.delete(m.id);
          this.pauseStopped.delete(m.id);
          this.kick();
        }
      })();
      this.running.set(m.id, turn);
    }
  }
}
