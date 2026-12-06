// Routines: port of the app's data/teams/timers/Routines.kt (docs/teams/04-tasks.md § Recurring). Work a member does at
// set times. **Only the user makes them** (or accepts a member's `team_later` suggestion); nothing else in Teams
// schedules work. They run only while VS Code runs Teams (the window that runs members has the clock); a run missed
// while VS Code was closed or the computer slept is skipped unless the user turned on catch-up. Each run is a task; its
// final words go to the routine's chat as one message, "NOTHING NEW" posts nothing.
// Differences from the app: no alarm (a timer set for the next routine's time), no quiet hours / battery checks (VS Code
// has no notifications and runs on a computer), "notify me" = a message line (level 2: the pet tells you) instead of a
// notification. The user's controls (create / edit / pause / delete) work in any window (they only change the store);
// Run now and the clock run where the task engine is (the host forwards Run now there).
import { randomBytes } from 'node:crypto';
import { ChatKind, TaskStatus, type Member, type NeedRow, type Routine, type TeamChat, type TeamTask } from '../models';
import { budgetExhausted } from '../safety/budget';
import { titleOf } from '../tasks/engine';
import type { TeamCore } from '../TeamCore';
import * as S from '../../../../shared/routineSchedule';

export const MAX_ROUTINES = 20;
export const MAX_RUNS_PER_DAY = 24;
export const CATCH_UP_MS = 12 * 3_600_000;
export const FAILS_TO_TELL = 3;
/** Ids of a member's routine suggestion in Needs you. */
export const ROUTINE_NEED = 'routine-';

export interface RoutineStats {
  runs?: number;
  skipped?: number;
  nothingNew?: number;
  fails?: number;
  failsInRow?: number;
  /** What happened last ("posted", "nothing new", "skipped: …", "missed while VS Code was closed"). */
  last?: string;
  /** Its words last time (the next run's brief quotes them). */
  result?: string;
  day?: string;
  runsToday?: number;
}

export function stats(r: Routine): RoutineStats {
  try {
    const o = JSON.parse(r.stats || '{}') as unknown;
    return o && typeof o === 'object' ? (o as RoutineStats) : {};
  } catch {
    return {};
  }
}

const day = (t: number) => S.ymd(new Date(t));

function save(core: TeamCore, r: Routine, change: (s: RoutineStats) => void) {
  const st = stats(r);
  change(st);
  core.db.putRoutine({ ...r, stats: JSON.stringify(st) });
  core.bump();
}

// ------------------------------------------------------------------ the user's controls

export interface RoutineDraft {
  memberId: string;
  title: string;
  schedule: string;
  instructions: string;
  postTo?: string | null;
  notify?: boolean;
  alsoAtNight?: boolean;
}

export function create(core: TeamCore, d: RoutineDraft): Routine {
  const m = core.member(d.memberId);
  if (!m) throw new Error('No member');
  if (core.db.routines().length >= MAX_ROUTINES) throw new Error(`At most ${MAX_ROUTINES} routines`);
  const spec = S.parse(d.schedule);
  if (!spec) throw new Error('When should it run?');
  if (!d.instructions.trim()) throw new Error('Say what to do');
  const now = Date.now();
  const postTo = d.postTo && core.db.chat(d.postTo) ? d.postTo : routinesChatOf(core, m).id;
  const r: Routine = {
    id: `r_${randomBytes(5).toString('hex')}`,
    memberId: m.id,
    title: (d.title.trim() || titleOf(d.instructions)).slice(0, 60),
    schedule: S.format(spec),
    instructions: d.instructions.trim().slice(0, 4_000),
    postTo,
    notify: !!d.notify,
    alsoAtNight: !!d.alsoAtNight,
    paused: false,
    lastRunAt: 0,
    nextRunAt: S.next(spec, now) ?? 0,
    stats: '{}',
    createdAt: now,
  };
  core.db.putRoutine(r);
  core.db.addActivity('routine', `Routine added: "${r.title}" for ${m.name}, ${S.describe(spec)}`, { memberId: m.id });
  core.bump();
  return r;
}

export function update(core: TeamCore, r: Routine) {
  const old = core.db.routine(r.id);
  if (!old) throw new Error('No routine');
  const spec = S.parse(r.schedule);
  if (!spec) throw new Error('When should it run?');
  const m = core.member(r.memberId);
  if (!m) throw new Error('No member');
  if (!r.instructions.trim()) throw new Error('Say what to do');
  const schedule = S.format(spec);
  // a new member without a chat of its own: its routines chat
  const postTo = r.postTo && core.db.chat(r.postTo) && core.db.chat(r.postTo)!.memberIds.includes(m.id) ? r.postTo : routinesChatOf(core, m).id;
  core.db.putRoutine({
    ...old,
    memberId: m.id,
    title: (r.title.trim() || old.title).slice(0, 60),
    schedule,
    instructions: r.instructions.trim().slice(0, 4_000),
    postTo,
    notify: !!r.notify,
    alsoAtNight: !!r.alsoAtNight,
    nextRunAt: old.schedule !== schedule || old.nextRunAt <= 0 ? (S.next(spec, Date.now()) ?? 0) : old.nextRunAt,
  });
  core.bump();
}

export function setPaused(core: TeamCore, id: string, paused: boolean) {
  const r = core.db.routine(id);
  if (!r) return;
  const spec = S.parse(r.schedule);
  // resuming starts from now: runs that fell into the pause are not made up
  core.db.putRoutine({ ...r, paused, nextRunAt: !paused && spec ? (S.next(spec, Date.now()) ?? 0) : r.nextRunAt });
  core.bump();
}

export function remove(core: TeamCore, id: string) {
  const r = core.db.routine(id);
  if (!r) return;
  core.db.deleteRoutine(id);
  core.db.addActivity('routine', `Routine deleted: "${r.title}"`, { memberId: r.memberId });
  core.bump();
}

/** Run now (the user clicked it): even when paused or off; the usual checks except the schedule. Needs the task engine. */
export function runNow(core: TeamCore, id: string) {
  const r = core.db.routine(id);
  if (!r) throw new Error('No routine');
  const why = whyNot(core, r, true);
  if (why) throw new Error(why);
  start(core, r);
}

// ------------------------------------------------------------------ runs

/** Why r can't run now (null: it can). */
function whyNot(core: TeamCore, r: Routine, manual: boolean): string | null {
  const m = core.member(r.memberId);
  if (!m) return 'its member was deleted';
  if (core.isPaused(m)) return `${m.name} is paused`;
  const h = core.health(m, true);
  if (!h.ok) return `${m.name} can't work: ${h.reason}`;
  const going = core.db.tasks((t) => t.routineId === r.id && !TaskStatus.SETTLED.has(t.status), 1)[0];
  if (going) return `the last run (#${going.num}) is still going`;
  if (manual) return null;
  if (budgetExhausted(core)) return "today's team budget is used";
  if (runsToday(r) >= MAX_RUNS_PER_DAY) return `${MAX_RUNS_PER_DAY} runs today already`;
  return null;
}

/** One run: a task for the member (the user set it up); its result goes to the routine's chat. */
function start(core: TeamCore, r: Routine) {
  const tasks = core.tasks;
  if (!tasks) throw new Error('Teams runs in another VS Code window');
  const m = core.member(r.memberId);
  if (!m) throw new Error('its member was deleted');
  const spec = S.parse(r.schedule);
  const st = stats(r);
  const chat = (r.postTo ? core.db.chat(r.postTo) : null) ?? routinesChatOf(core, m);
  const brief = [
    `This is a run of your routine "${r.title}" (${spec ? S.describe(spec) : r.schedule}), set up by the user.`,
    `The user's instructions: ${r.instructions}`,
    ...(st.result?.trim() ? [`Your result last time (${day(r.lastRunAt)}): ${st.result}`] : []),
    `Your final words are posted in "${chat.title}" as one message. If there is nothing new since last time, answer exactly NOTHING NEW (then nothing is posted).`,
  ].join('\n');
  tasks.startRoutineRun({ memberId: m.id, title: `⏰ ${r.title}`.slice(0, 60), brief, userWords: r.instructions, routineId: r.id });
  const now = Date.now();
  save(core, { ...(core.db.routine(r.id) ?? r), lastRunAt: now }, (s) => {
    const today = day(now);
    if (s.day !== today) {
      s.day = today;
      s.runsToday = 0;
    }
    s.runs = (s.runs ?? 0) + 1;
    s.runsToday = (s.runsToday ?? 0) + 1;
    s.last = 'running';
  });
}

/** A run's task settled (TaskEngine.onRoutineSettled): its words to the chat, "NOTHING NEW" nowhere, failures counted. */
export function onRunSettled(core: TeamCore, t: TeamTask) {
  const r = t.routineId ? core.db.routine(t.routineId) : null;
  if (!r) return;
  const m = core.member(r.memberId);
  if (t.status === TaskStatus.DONE) {
    // (names are one plain word: TeamCore cleanName)
    const text = (m ? t.result.trim().replace(new RegExp(`^\\[${m.name}\\]`), '') : t.result).trim();
    if (isNothingNew(text)) {
      save(core, r, (s) => {
        s.nothingNew = (s.nothingNew ?? 0) + 1;
        s.failsInRow = 0;
        s.last = 'nothing new';
      });
    } else {
      const chat = (r.postTo ? core.db.chat(r.postTo) : null) ?? (m ? routinesChatOf(core, m) : null);
      if (!chat) return;
      const now = Date.now();
      core.db.addLine({ chatId: chat.id, speaker: r.memberId, text: `⏰ ${r.title}\n\n${text}`, taskRef: t.id, level: r.notify ? 2 : 1, mentions: [], createdAt: now });
      core.db.putChat({ ...(core.db.chat(chat.id) ?? chat), updatedAt: now });
      save(core, r, (s) => {
        s.failsInRow = 0;
        s.last = 'posted';
        s.result = text.slice(0, 600);
      });
    }
  } else if (t.status === TaskStatus.FAILED) {
    let tell = false;
    save(core, r, (s) => {
      const n = (s.failsInRow ?? 0) + 1;
      tell = n === FAILS_TO_TELL;
      s.fails = (s.fails ?? 0) + 1;
      s.failsInRow = n;
      s.last = `failed: ${t.note.replace(/^failed: /, '').slice(0, 120)}`;
    });
    const chat = r.postTo ? core.db.chat(r.postTo) : null;
    if (tell && chat)
      core.db.addLine({
        chatId: chat.id,
        speaker: 'core',
        level: 1,
        mentions: [],
        createdAt: Date.now(),
        text: `Routine "${r.title}" failed ${FAILS_TO_TELL} times in a row (last: ${t.note.slice(0, 120)}). It stays on; pause it on the Routines page.`,
      });
  } else {
    save(core, r, (s) => {
      s.last = 'cancelled';
    });
  }
  core.bump();
}

export const isNothingNew = (text: string) =>
  text
    .trim()
    .replace(/^[*_`.! "]+|[*_`.! "]+$/g, '')
    .toUpperCase() === 'NOTHING NEW';

function runsToday(r: Routine): number {
  const s = stats(r);
  return s.day === day(Date.now()) ? (s.runsToday ?? 0) : 0;
}

// ------------------------------------------------------------------ the clock (the window that runs members)

/**
 * Looks at the routines when the next one is due (at most a minute apart) while this window runs Teams. A run due
 * before `awakeSince` (this window started running members, or the computer woke from sleep) was missed: skipped unless
 * the user turned on catch-up (only the newest, ≤ 12 h late).
 */
export class RoutineClock {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private due = 0;
  private awakeSince = Date.now();
  private readonly off: () => void;
  private disposed = false;

  constructor(
    private readonly core: TeamCore,
    private readonly log: (l: string) => void,
  ) {
    this.off = core.onChange(() => this.arm());
    // at once: routines due while VS Code was closed are marked missed (or caught up)
    this.timer = setTimeout(() => this.fire(), 0);
  }

  private arm() {
    if (this.disposed) return;
    const now = Date.now();
    const soonest = this.core.db
      .routines()
      .filter((r) => !r.paused && r.nextRunAt > 0)
      .reduce((a, r) => Math.min(a, r.nextRunAt), Infinity);
    // (one still due after a tick is stuck (routines off, a bad spec): look again in a minute, as the app's clock)
    const at = !this.core.company.routinesOn || soonest <= now ? now + 60_000 : Math.min(soonest + 20, now + 60_000);
    // the timer already fires at that time or sooner
    if (this.timer && this.due && this.due <= at) return;
    if (this.timer) clearTimeout(this.timer);
    this.due = at;
    this.timer = setTimeout(() => this.fire(), at - now);
  }

  private fire() {
    if (this.disposed) return;
    const now = Date.now();
    // the timer came much later than set: the computer slept, runs due meanwhile were missed
    if (this.due && now - this.due > 120_000) this.awakeSince = now;
    this.timer = null;
    this.due = 0;
    try {
      tick(this.core, this.awakeSince, now);
    } catch (e) {
      this.log(`[teams] routines: ${(e as Error).message}`);
    }
    this.arm();
  }

  dispose() {
    this.disposed = true;
    this.off();
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
  }
}

/** Due routines run (or are skipped with the reason). runningSince: a run due before it was missed. */
export function tick(core: TeamCore, runningSince: number, now = Date.now()) {
  if (!core.company.routinesOn) return;
  for (const r of core.db.routines()) {
    if (r.paused || r.nextRunAt <= 0 || r.nextRunAt > now) continue;
    const spec = S.parse(r.schedule);
    if (!spec) continue;
    const next = S.next(spec, now) ?? 0;
    const skip = (why: string) =>
      save(core, { ...r, nextRunAt: next }, (s) => {
        s.skipped = (s.skipped ?? 0) + 1;
        s.last = why;
      });
    if (r.nextRunAt < runningSince && (!core.company.catchUpMissed || now - r.nextRunAt > CATCH_UP_MS)) {
      skip('missed while VS Code was closed');
      continue;
    }
    const why = whyNot(core, r, false);
    if (why) {
      skip(`skipped: ${why}`);
      continue;
    }
    try {
      start(core, r);
      const fresh = core.db.routine(r.id);
      if (fresh) {
        core.db.putRoutine({ ...fresh, nextRunAt: next });
        core.bump();
      }
    } catch (e) {
      skip(`skipped: ${(e as Error).message}`);
    }
  }
}

// ------------------------------------------------------------------ members suggest, the user decides

/** `team_later`: a member suggests a routine; it exists only if the user accepts it (a quiet Needs-you item). */
export function suggest(
  core: TeamCore,
  m: Member,
  sessionId: string | null,
  a: { when: string; title: string; instructions: string; postTo: string | null; notify: boolean },
): { ok: boolean; msg: string } {
  if (!a.instructions.trim()) return { ok: false, msg: 'Give instructions: what to do on each run, complete on its own.' };
  const spec = S.fromWords(a.when);
  if (!spec)
    return {
      ok: false,
      msg: `I can't read "${a.when}". Use e.g. "every weekday 9:00", "every monday 9:00", "every 3 hours", "tomorrow 9:00", "in 2 hours".`,
    };
  if (core.db.openNeeds().filter((n) => n.kind === 'routine' && n.memberId === m.id).length >= 3)
    return { ok: false, msg: 'You already have 3 suggestions waiting for the user.' };
  if (core.db.routines().length >= MAX_ROUTINES) return { ok: false, msg: `The company has ${MAX_ROUTINES} routines already.` };
  const here = sessionId ? core.db.session(sessionId)?.chatId : null;
  const p = a.postTo?.trim().toLowerCase();
  const chat =
    (p ? core.db.chats().find((c) => (c.id.toLowerCase() === p || c.title.toLowerCase() === p) && c.memberIds.includes(m.id))?.id : null) ??
    (here && core.db.chat(here) && core.db.chat(here)!.kind !== ChatKind.SIDE ? here : null);
  const title = (a.title.trim() || titleOf(a.instructions)).slice(0, 60);
  const draft = { schedule: spec, title, instructions: a.instructions.trim().slice(0, 4_000), postTo: chat ?? null, notify: a.notify };
  const parsed = S.parse(spec);
  const sentence = parsed ? S.describe(parsed) : spec;
  core.db.putNeed({
    id: `${ROUTINE_NEED}${randomBytes(5).toString('hex')}`,
    kind: 'routine',
    memberId: m.id,
    taskId: null,
    chatId: chat ?? null,
    payload: JSON.stringify({ item: JSON.stringify(draft), text: `"${title}" · ${sentence}\n${a.instructions.trim().slice(0, 600)}`, tool: 'routine', why: `a routine for ${m.name}`, options: [] }),
    // quiet: the strip and the sheet, no pet call-out
    level: 1,
  });
  core.db.addActivity('routine', `${m.name} suggested a routine: "${title}", ${sentence}`, { memberId: m.id });
  core.bump();
  return { ok: true, msg: "Suggested to the user. Nothing is scheduled unless they accept it in the app; don't promise it will run." };
}

/** The user's answer to a suggestion: Accept → a routine (exactly as suggested; the user can edit it after). */
export function answerSuggestion(core: TeamCore, row: NeedRow, accept: boolean) {
  if (!accept) return;
  const m = core.member(row.memberId);
  // its member was deleted: the item just goes
  if (!m) return;
  let d: Partial<{ schedule: string; title: string; instructions: string; postTo: string | null; notify: boolean }> = {};
  try {
    const p = JSON.parse(row.payload) as { item?: string };
    d = JSON.parse(p.item ?? '{}') as typeof d;
  } catch {
    throw new Error('This suggestion can no longer be read');
  }
  create(core, { memberId: m.id, title: d.title ?? '', schedule: d.schedule ?? '', instructions: d.instructions ?? '', postTo: d.postTo ?? null, notify: !!d.notify });
}

// ------------------------------------------------------------------ helpers

/** The member's own chat for routine results ("⏰ Raj · Routines"), made the first time. */
export function routinesChatOf(core: TeamCore, m: Member): TeamChat {
  const have = core.db.chats().find((c) => c.kind === ChatKind.GROUP && c.memberIds.length === 1 && c.memberIds[0] === m.id && c.title.startsWith('⏰'));
  if (have) return have;
  const chat = core.newChat(ChatKind.GROUP, `⏰ ${m.name} · Routines`, [m.id], m.id, null);
  core.db.putChat(chat);
  return chat;
}
