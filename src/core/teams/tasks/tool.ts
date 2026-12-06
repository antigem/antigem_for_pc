// `team_task` (docs/teams/04-tasks.md): port of the app's data/teams/mcp/TeamTaskTool.kt. Every task action a member
// has, checked against who it is and where it calls from (its task session: finish / ask / block / update; the tasks it
// gave: answer / reassign / cancel, a team's lead too for reassign / cancel).
import { errorResult, text, type McpResult } from '../../mcp/server';
import { Place, TaskStatus, taskSettled, type Member, type TeamTask } from '../models';
import type { TeamCore } from '../TeamCore';
import { statusWord, type TaskEngine } from './engine';

const refuse = errorResult;

/** An argument as text (the app's optString: a number or boolean becomes its text, a missing one ""). */
function str(args: Record<string, unknown>, k: string): string {
  const v = args[k];
  if (v == null) return '';
  if (Array.isArray(v)) return v.map(String).join(',');
  return typeof v === 'string' ? v : String(v);
}

export function call(core: TeamCore, me: Member, sessionId: string, args: Record<string, unknown>): McpResult {
  const c = core;
  // the task engine runs in the window that runs members (it serves this tool too; null only for a moment)
  const e = c.tasks as TaskEngine | null;
  if (!e || typeof e.create !== 'function') return refuse('Teams runs in another VS Code window; try again in a moment.');
  const row = c.db.session(sessionId);
  // the task this call comes from (the member's task session)
  const current: TeamTask | null = row?.place === Place.TASK && row.taskId ? c.db.task(row.taskId) : null;
  const own = current && current.owner === me.id ? current : null;
  const byNum = (k: string): TeamTask | null => {
    const s = k.trim();
    const n = /^#?-?\d+$/.test(s) ? c.db.taskByNum(parseInt(s.replace(/^#/, ''), 10)) : null;
    return n ?? c.db.task(s);
  };
  const action = str(args, 'action');
  switch (action) {
    case 'create': {
      const to = str(args, 'to').trim();
      const brief = str(args, 'brief').trim();
      if (!to || !brief) return refuse('Give to and brief (complete on its own).');
      let t: TeamTask;
      try {
        t = e.create({
          requester: me.id,
          requesterSession: sessionId,
          to,
          title: str(args, 'title'),
          brief,
          doneWhen: str(args, 'done_when').trim() || null,
          needs: str(args, 'needs')
            .split(',')
            .map((x) => x.trim())
            .filter(Boolean),
          reviewer: str(args, 'reviewer').trim() || null,
          parent: own?.id ?? null,
          // a task given from a chat shows its card there; one given from a task folds into that task's card
          cardChat: own ? null : (row?.chatId ?? null),
        });
      } catch (err) {
        return refuse((err as Error).message || 'Could not make the task.');
      }
      const after = t.needs.length
        ? `, starts when #${t.needs
            .map((id) => c.db.task(id)?.num)
            .filter((n) => n != null)
            .join(', #')} are done`
        : '';
      return text(`Task #${t.num} "${t.title}" given to ${e.nameOf(t.owner)}${after}. The report comes back to you here; end your turn now if you need it.`);
    }
    case 'finish': {
      const t = own;
      if (!t) return refuse('You can only finish a task you own, from its own chat.');
      // a routine's run: its final words are the message (docs/teams/04-tasks.md § Recurring)
      if (t.routineId)
        return refuse("This is a routine run: don't finish it with the tool. End your turn with the message itself (it is posted as you write it), or with exactly NOTHING NEW.");
      const summary = str(args, 'summary').trim();
      if (!summary) return refuse('Give a short summary of what you did.');
      if (c.db.tasks((x) => x.parent === t.id && !taskSettled(x), 1).length) return refuse('Tasks you handed out are still open: wait for their reports first.');
      e.ownerFinished(t, summary);
      return text(t.reviewer ? `Sent for review to ${e.nameOf(t.reviewer)}.` : `Task #${t.num} is done.`);
    }
    case 'ask':
    case 'block': {
      const t = own;
      if (!t) return refuse('Ask or block from the chat of a task you own.');
      const q = (str(args, 'question').trim() ? str(args, 'question') : str(args, 'reason')).trim();
      if (!q) return refuse('Say what you need.');
      e.ask(t, q, action === 'block');
      return text(`Sent to ${e.nameOf(t.requester)}. Their answer comes back here; end your turn now.`);
    }
    case 'update': {
      const t = own;
      if (!t) return refuse('Update a task you own, from its chat.');
      e.update({ ...t, note: str(args, 'note').slice(0, 120) });
      return text('Noted.');
    }
    case 'answer': {
      const t = byNum(str(args, 'task'));
      if (!t) return refuse(`No task ${str(args, 'task')}.`);
      if (t.requester !== me.id) return refuse(`Only who gave task #${t.num} answers its questions.`);
      const answer = str(args, 'answer').trim();
      if (!answer) return refuse('Give the answer.');
      e.answerFrom(t, answer, me.id);
      return text(`Sent to ${e.nameOf(t.owner)}.`);
    }
    case 'reassign':
    case 'cancel': {
      const t = byNum(str(args, 'task'));
      if (!t) return refuse(`No task ${str(args, 'task')}.`);
      const lead = c.teams.some((x) => x.id === t.team && x.lead === me.id);
      if (t.requester !== me.id && !lead) return refuse(`Only who gave task #${t.num} (or its team's lead) can change it.`);
      if (action === 'cancel') {
        e.cancel(t.id);
        return text(`Task #${t.num} cancelled.`);
      }
      try {
        e.reassign(t.id, str(args, 'to'));
      } catch (err) {
        return refuse((err as Error).message || 'Could not reassign.');
      }
      return text(`Task #${t.num} given to ${str(args, 'to')}.`);
    }
    case 'list': {
      const mine = c.db.tasks((x) => (x.owner === me.id || x.requester === me.id) && x.status !== TaskStatus.CANCELLED, 20);
      return text(mine.map((t) => `#${t.num} ${t.title} · ${t.owner === me.id ? 'yours' : `given to ${e.nameOf(t.owner)}`} · ${statusWord(t.status)}`).join('\n') || 'No tasks.');
    }
    default:
      return refuse('action must be create, finish, ask, block, update, answer, reassign, cancel or list.');
  }
}
