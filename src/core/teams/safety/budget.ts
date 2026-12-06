// The daily turn budget: port of the app's Budget (data/teams/safety/Broker.kt, docs/teams/09-safety.md § Budgets).
// Work members started themselves (handing out, side chats, routines) stops when today's turns are used; the user's own
// DMs, chats and tasks go on. "No limit today" lifts it until midnight.
import type { TeamCore } from '../TeamCore';

/** Today in the computer's own time, "2026-12-06". */
export function today(now = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${now.getFullYear()}-${p(now.getMonth() + 1)}-${p(now.getDate())}`;
}

function startOfDay(): number {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  return d.getTime();
}

/** Member turns today: all, and those on work members started themselves. */
export function usedToday(core: TeamCore): { all: number; free: number } {
  return core.db.turnsSince(startOfDay());
}

/** Work members start themselves may not start now. */
export function budgetExhausted(core: TeamCore): boolean {
  const co = core.company;
  if (co.dayTurnCap <= 0 || co.capRaisedOn === today()) return false;
  return usedToday(core).free >= co.dayTurnCap;
}
