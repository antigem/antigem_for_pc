// Needs you: port of the app's data/teams/safety/Needs.kt (docs/teams/08-ui.md § Needs you sheet). Everything waiting on
// the user from every member, one list in the store (needs.json): approvals of members' own chats (broker.ts), task
// questions (tasks/engine.ts), the daily budget, setup questions (Antigravity's global Teams tools), a lead's team rule
// suggestions and lessons the user sees first (growth). Each item says who, what and why; the user's answer goes back
// where it came from. No notifications (the user's rule for VS Code): the Teams page's strip, the drawer's dot, the
// status bar count and the pet show them.
import type { TeamCore } from '../TeamCore';
import { answerSuggestion } from '../timers/routines';
import { today } from './budget';

/** The one budget item of a day ("budget-2026-12-06"): after "Wait until tomorrow" it does not come back that day. */
export const BUDGET_NEED = 'budget-';
/** The one setup item per agent ("setup-AGY"). */
export const SETUP_NEED = 'setup-';

/** The scheduler held work members started because today's budget is used: one item a day. */
export function addBudgetNeed(core: TeamCore) {
  const id = `${BUDGET_NEED}${today()}`;
  if (core.db.needById(id)) return;
  core.db.putNeed({
    id,
    kind: 'budget',
    memberId: null,
    taskId: null,
    chatId: null,
    payload: JSON.stringify({
      item: '',
      text: `Today's team budget (${core.company.dayTurnCap} member turns) is used. Work members started waits until tomorrow; your own chats still answer.`,
      tool: 'budget',
      why: 'the daily budget in Teams settings',
      options: [],
    }),
    level: 3,
  });
  core.db.addActivity('budget', `Today's team budget (${core.company.dayTurnCap} member turns) is used: work members started waits`);
  core.bump();
}

/**
 * The user's answer: approval → approve / always / deny (text: why not); question → the answer (text, or an option);
 * setup → allow / decline; budget → raise / wait; rule, lesson → accept / no (text: the user's edit); routine → accept / no.
 */
export function answerNeed(core: TeamCore, needId: string, action: string, text?: string | null) {
  const row = core.db.openNeeds().find((n) => n.id === needId);
  // answered already (another window, a second click)
  if (!row) return;
  let item = '';
  try {
    item = String((JSON.parse(row.payload) as { item?: unknown }).item ?? '');
  } catch {
    /* an old or hand-edited row */
  }
  switch (row.kind) {
    case 'approval':
      if (core.broker) {
        core.broker.answer(row.id, action === 'deny' ? 'deny' : action === 'always' ? 'always' : 'approve', text);
        return;
      }
      // no turn waits on it here any more (the window that ran it closed): it just goes
      break;
    case 'question': {
      const answer = (text ?? action).trim();
      if (!answer) throw new Error('Write the answer');
      if (row.taskId) {
        if (!core.tasks) throw new Error('Teams runs in another VS Code window');
        // the task engine drops its question item itself
        core.tasks.answer(row.taskId, answer);
        return;
      }
      break;
    }
    case 'setup': {
      if (item) {
        const co = core.files.readCompany();
        core.saveCompany({ ...co, globalTools: { ...co.globalTools, [item]: action === 'allow' ? 'allowed' : 'declined' } });
        core.db.addActivity('setup', action === 'allow' ? `You added the Teams tools to ${item === 'AGY' ? 'Antigravity' : item}` : `You did not add the Teams tools to ${item === 'AGY' ? 'Antigravity' : item}`);
      }
      break;
    }
    case 'budget':
      if (action === 'raise') {
        core.saveCompany({ ...core.files.readCompany(), capRaisedOn: today() });
        core.db.addActivity('budget', 'You lifted the daily budget for today');
        core.kick?.();
      }
      break;
    case 'routine':
      // a member's suggestion: only the user's Accept creates it (docs/teams/04-tasks.md § Recurring)
      answerSuggestion(core, row, action === 'accept');
      break;
    case 'rule':
    case 'lesson': {
      const g = core.growth;
      if (!g) throw new Error('Growth is not ready yet');
      const yes = action === 'accept' || action === 'keep';
      const edited = text?.trim() ? text.trim() : null;
      // growth resolves the item itself
      if (row.kind === 'rule') g.answerRule(row.id, yes, edited);
      else g.answerLesson(row.id, yes, edited);
      return;
    }
    default:
      break;
  }
  core.db.resolveNeed(row.id);
  core.bump();
}
