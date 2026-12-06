// When a routine runs: port of the app's data/teams/timers/RoutineSchedule.kt (docs/teams/04-tasks.md § Recurring).
// Pure (dev/test-teams-routines.ts), in the computer's local time; the host's timers/routines.ts and the webview's
// Routines page share it. Specs are short strings, the same as on the phone:
// "daily 09:00", "weekdays 09:00", "weekly mon,thu 09:00", "every 3h", "once 2026-12-06 09:00".
// Days are JS's getDay() numbers (0 = Sunday … 6 = Saturday) where the app uses Calendar.MONDAY…; the strings match.

export type Spec =
  | { kind: 'daily'; minute: number }
  | { kind: 'weekdays'; minute: number }
  | { kind: 'weekly'; days: Set<number>; minute: number }
  | { kind: 'every'; hours: number }
  | { kind: 'once'; at: number };

export const DAY_KEYS: [string, number][] = [
  ['mon', 1],
  ['tue', 2],
  ['wed', 3],
  ['thu', 4],
  ['fri', 5],
  ['sat', 6],
  ['sun', 0],
];

export function parse(spec: string): Spec | null {
  const p = spec.trim().toLowerCase().split(/\s+/);
  switch (p[0]) {
    case 'daily': {
      const m = p[1] !== undefined ? minuteOf(p[1]) : null;
      return m === null ? null : { kind: 'daily', minute: m };
    }
    case 'weekdays': {
      const m = p[1] !== undefined ? minuteOf(p[1]) : null;
      return m === null ? null : { kind: 'weekdays', minute: m };
    }
    case 'weekly': {
      const days = new Set((p[1] ?? '').split(',').flatMap((d) => DAY_KEYS.filter(([k]) => k === d).map(([, n]) => n)));
      const m = p[2] !== undefined ? minuteOf(p[2]) : null;
      return !days.size || m === null ? null : { kind: 'weekly', days, minute: m };
    }
    case 'every': {
      const h = /^\d+$/.test((p[1] ?? '').replace(/h$/, '')) ? parseInt((p[1] ?? '').replace(/h$/, ''), 10) : NaN;
      return h >= 1 && h <= 24 ? { kind: 'every', hours: h } : null;
    }
    case 'once': {
      const d = (p[1] ?? '').split('-').map((x) => (/^\d+$/.test(x) ? parseInt(x, 10) : NaN));
      const m = p[2] !== undefined ? minuteOf(p[2]) : null;
      if (d.length !== 3 || d.some((x) => Number.isNaN(x)) || m === null) return null;
      return { kind: 'once', at: new Date(d[0], d[1] - 1, d[2], Math.floor(m / 60), m % 60, 0, 0).getTime() };
    }
    default:
      return null;
  }
}

const dayList = (days: Set<number>) => DAY_KEYS.filter(([, n]) => days.has(n)).map(([k]) => k);

export function format(s: Spec): string {
  switch (s.kind) {
    case 'daily':
      return `daily ${hhmm(s.minute)}`;
    case 'weekdays':
      return `weekdays ${hhmm(s.minute)}`;
    case 'weekly':
      return `weekly ${dayList(s.days).join(',')} ${hhmm(s.minute)}`;
    case 'every':
      return `every ${s.hours}h`;
    case 'once': {
      const d = new Date(s.at);
      return `once ${ymd(d)} ${hhmm(d.getHours() * 60 + d.getMinutes())}`;
    }
  }
}

/** The first run strictly after `after` (null: a one-time routine whose time has passed). */
export function next(s: Spec, after: number): number | null {
  if (s.kind === 'once') return s.at > after ? s.at : null;
  if (s.kind === 'every') return after + s.hours * 3_600_000;
  const d = new Date(after);
  d.setHours(Math.floor(s.minute / 60), s.minute % 60, 0, 0);
  for (let i = 0; i < 9; i++) {
    if (d.getTime() > after && fits(s, d.getDay())) return d.getTime();
    d.setDate(d.getDate() + 1);
    d.setHours(Math.floor(s.minute / 60), s.minute % 60, 0, 0);
  }
  return null;
}

function fits(s: Spec, dow: number): boolean {
  if (s.kind === 'weekdays') return dow !== 6 && dow !== 0;
  if (s.kind === 'weekly') return s.days.has(dow);
  return true;
}

/** In plain English (for members: briefs and tool replies; the screens word it themselves). */
export function describe(s: Spec): string {
  switch (s.kind) {
    case 'daily':
      return `every day at ${hhmm(s.minute)}`;
    case 'weekdays':
      return `every weekday at ${hhmm(s.minute)}`;
    case 'weekly':
      return `every ${dayList(s.days)
        .map((k) => k[0].toUpperCase() + k.slice(1))
        .join(', ')} at ${hhmm(s.minute)}`;
    case 'every':
      return s.hours === 1 ? 'every hour' : `every ${s.hours} hours`;
    case 'once':
      return `once, ${format(s).replace(/^once /, '')}`;
  }
}

// ------------------------------------------------------------------ a member's words ("every weekday 9:00")

/** Words for each day (a plural "s" is stripped before matching). */
const DAY_WORDS: Record<string, string[]> = {
  mon: ['mon', 'monday'],
  tue: ['tue', 'tues', 'tuesday'],
  wed: ['wed', 'wedne', 'wednesday'],
  thu: ['thu', 'thur', 'thurs', 'thursday'],
  fri: ['fri', 'friday'],
  sat: ['sat', 'saturday'],
  sun: ['sun', 'sunday'],
};

const TIME_RE = /(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)?\b/g;
const IN_RE = /^in\s+(\d+)\s*(m|min|mins|minutes?|h|hrs?|hours?)$/;
const EVERY_HOURS_RE = /^every\s+(\d+)?\s*(h|hrs?|hours?)$/;

/** A spec from words like "every weekday 9:00", "every monday and thursday at 9am", "every 3 hours", "tomorrow 9:00", "in 2h". */
export function fromWords(words: string, now = Date.now()): string | null {
  const w = words.trim().toLowerCase().replace(/\s+/g, ' ').replace(/\.$/, '');
  if (!w) return null;
  const direct = parse(w);
  if (direct) return format(direct);
  const inM = IN_RE.exec(w);
  if (inM) {
    const n = parseInt(inM[1], 10);
    const ms = inM[2].startsWith('m') ? n * 60_000 : n * 3_600_000;
    return format({ kind: 'once', at: roundMinute(now + ms) });
  }
  const evM = EVERY_HOURS_RE.exec(w);
  if (evM) {
    const h = evM[1] ? parseInt(evM[1], 10) : 1;
    return h >= 1 && h <= 24 ? format({ kind: 'every', hours: h }) : null;
  }
  if (w === 'every hour' || w === 'hourly') return format({ kind: 'every', hours: 1 });
  const times = [...w.matchAll(TIME_RE)];
  const last = times[times.length - 1];
  if (!last) return null;
  let h = parseInt(last[1], 10);
  const min = last[2] ? parseInt(last[2], 10) : 0;
  if (last[3] === 'pm' && h < 12) h += 12;
  else if (last[3] === 'am' && h === 12) h = 0;
  if (!(h >= 0 && h <= 23 && min >= 0 && min <= 59)) return null;
  const minute = h * 60 + min;
  const tokens = new Set(
    w
      .split(/[^a-z]+/)
      .filter(Boolean)
      .map((t) => t.replace(/s$/, '')),
  );
  const days = new Set(DAY_KEYS.filter(([k]) => DAY_WORDS[k].some((x) => tokens.has(x))).map(([, n]) => n));
  const every = w.startsWith('every') || w.startsWith('daily') || w.startsWith('each');
  if (every && (w.includes('weekday') || w.includes('workday'))) return format({ kind: 'weekdays', minute });
  if (every && days.size) return format({ kind: 'weekly', days, minute });
  if (every || w.startsWith('daily')) return format({ kind: 'daily', minute });
  if (w.startsWith('tomorrow')) return format({ kind: 'once', at: dayAt(now, 1, minute) });
  if (days.size === 1) {
    // "friday 9:00": the next such day
    const want = [...days][0];
    let add = 0;
    const d = new Date(now);
    while (add < 8 && (d.getDay() !== want || dayAt(now, add, minute) <= now)) {
      d.setDate(d.getDate() + 1);
      add++;
    }
    return format({ kind: 'once', at: dayAt(now, add, minute) });
  }
  // "at 17:00" / "today 17:00": today, or tomorrow when it has passed
  const today = dayAt(now, 0, minute);
  return format({ kind: 'once', at: today <= now ? dayAt(now, 1, minute) : today });
}

function dayAt(now: number, addDays: number, minute: number): number {
  const d = new Date(now);
  d.setDate(d.getDate() + addDays);
  d.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
  return d.getTime();
}

const roundMinute = (t: number) => Math.floor((t + 59_999) / 60_000) * 60_000;

export function minuteOf(s: string): number | null {
  const p = s.trim().split(':');
  const h = /^\d+$/.test(p[0] ?? '') ? parseInt(p[0], 10) : NaN;
  if (Number.isNaN(h)) return null;
  const m = p[1] === undefined ? 0 : /^\d+$/.test(p[1]) ? parseInt(p[1], 10) : NaN;
  return h >= 0 && h <= 23 && m >= 0 && m <= 59 ? h * 60 + m : null;
}

const pad = (n: number) => String(n).padStart(2, '0');
export const hhmm = (minute: number) => `${pad(Math.floor(minute / 60))}:${pad(minute % 60)}`;
export const ymd = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
