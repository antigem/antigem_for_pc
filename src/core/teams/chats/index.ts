// Groups, team chats, side chats (8.2), tasks (8.3), the approval broker (8.5) and the routines clock (8.6) in the
// window that runs members: the chat engine, the task engine, the mailbox scheduler, the broker and members' chat and
// task turns wired together and set as `core.chats` / `core.tasks` / `core.broker`.
// Other VS Code windows forward their chat and task actions to this window with forwardToLeader (the hidden
// `_teams_forward` tool of the team server, which only the leader serves).
import { Place, type Letter, type TeamsAction } from '../models';
import type { DmHostApi, TeamDms } from '../dms';
import type { TeamCore } from '../TeamCore';
import { Scheduler } from '../mail/scheduler';
import { TaskEngine } from '../tasks/engine';
import { TaskTurns } from '../tasks/turns';
import { ChatEngine } from './engine';
import { ChatTurns, type ChatTurnsOptions } from './turns';
import { TEAMS_FORWARD_TOOL } from '../mcp';
import { TeamBroker } from '../safety/broker';
import { onRunSettled, RoutineClock } from '../timers/routines';

export { ChatEngine } from './engine';
export { Scheduler } from '../mail/scheduler';
export { TaskEngine } from '../tasks/engine';
export { TaskTurns } from '../tasks/turns';

export interface TeamChats {
  engine: ChatEngine;
  scheduler: Scheduler;
  turns: ChatTurns;
  tasks: TaskEngine;
  taskTurns: TaskTurns;
  /** This window stops running members (it closes, or another window took over): rounds and held work are cleared. */
  detach(): void;
}

/** The task a batch of letters belongs to: its taskId, or the task session an answer goes back to. */
function taskOf(core: TeamCore, batch: Letter[]): string | null {
  const withTask = batch.find((l) => l.taskId)?.taskId;
  if (withTask) return withTask;
  const back = batch.find((l) => !l.chatId && l.replyToSession)?.replyToSession;
  const row = back ? core.db.session(back) : null;
  return row?.place === Place.TASK ? (row.taskId ?? null) : null;
}

/** Makes the engines and the scheduler, sets core.chats / core.tasks and starts the scheduler (only the leader window calls it). */
export function attachChats(core: TeamCore, dms: TeamDms, api: DmHostApi, opts: ChatTurnsOptions = {}): TeamChats {
  // rounds of an earlier run are over: nothing is speaking any more
  core.db.clearRounds();
  const engine = new ChatEngine(core);
  const tasks = new TaskEngine(core);
  const turns = new ChatTurns(core, dms, api, engine, opts);
  const taskTurns = new TaskTurns(core, dms, api, tasks, opts);
  const scheduler = new Scheduler(core, {
    run: (m, batch) => {
      const taskId = taskOf(core, batch);
      return taskId ? taskTurns.run(m, batch, taskId) : turns.run(m, batch);
    },
    stopSession: (memberId, chatId) => turns.stop(memberId, chatId),
    dropTree: (rootId, why) => tasks.dropTreeQuietly(rootId, why),
    stopMember: (memberId, chatId) => {
      if (chatId) turns.stop(memberId, chatId);
      taskTurns.stopMember(memberId);
    },
    log: (msg) => api.log(msg),
  });
  // approvals of members' own chats (an earlier window's items went with its turns)
  const broker = new TeamBroker(core);
  broker.dropStale();
  core.broker = broker;
  core.kick = () => scheduler.kick();
  // a pause from any window (the files changed): running turns of paused members stop; a resume looks at the mail
  const pauseKey = () => JSON.stringify([core.company.paused, core.teams.filter((t) => t.paused).map((t) => t.id), core.members.filter((m) => m.paused).map((m) => m.id)]);
  let lastPause = pauseKey();
  const offPause = core.onChange(() => {
    scheduler.stopPaused();
    const k = pauseKey();
    if (k !== lastPause) {
      lastPause = k;
      scheduler.kick();
    }
  });
  engine.scheduler = scheduler;
  engine.tasks = tasks;
  tasks.kick = () => scheduler.kick();
  tasks.stopTurn = (memberId, taskId) => taskTurns.stop(memberId, taskId);
  // routines the user set: a run's words go to its chat; the clock runs them while this window runs members (8.6)
  tasks.onRoutineSettled = (t) => onRunSettled(core, t);
  const clock = new RoutineClock(core, (l) => api.log(l));
  core.chats = engine;
  core.tasks = tasks;
  scheduler.start();
  let detached = false;
  return {
    engine,
    scheduler,
    turns,
    tasks,
    taskTurns,
    detach() {
      if (detached) return;
      detached = true;
      offPause();
      clock.dispose();
      tasks.onRoutineSettled = null;
      scheduler.dispose();
      engine.dispose();
      tasks.kick = () => undefined;
      if (core.chats === engine) core.chats = null;
      if (core.tasks === tasks) core.tasks = null;
      if (core.broker === broker) core.broker = null;
      core.kick = null;
      try {
        core.db.clearRounds();
        core.db.setHeld({ count: 0, places: [] });
      } catch (e) {
        api.log(`[teams] detach: ${(e as Error).message}`);
      }
      core.bump();
    },
  };
}

export interface ForwardResult {
  ok: boolean;
  id: string | null;
  error: string | null;
  /** What the action answered with text (readTeamNotes). */
  text?: string | null;
}

/**
 * Runs a Teams action in the window that runs members (from a window that doesn't): a JSON-RPC tools/call of the
 * hidden `_teams_forward` tool on `<mcp>/team`. mcpUrl: the MCP host's base URL ("http://127.0.0.1:<port>") or its
 * url(path) function; headers: its X-Device-Id header.
 */
export async function forwardToLeader(mcpUrl: string | ((path: string) => string), headers: Record<string, string>, action: TeamsAction): Promise<ForwardResult> {
  const url = typeof mcpUrl === 'function' ? mcpUrl('/team') : `${mcpUrl.replace(/\/+$/, '')}/team`;
  const fail = (error: string): ForwardResult => ({ ok: false, id: null, error });
  try {
    const r = await fetch(url, {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: TEAMS_FORWARD_TOOL, arguments: { action } } }),
      signal: AbortSignal.timeout(15_000),
    });
    if (!r.ok) return fail(`Teams in the other window did not answer (HTTP ${r.status})`);
    const body = (await r.json()) as { result?: { content?: { type: string; text?: string }[]; isError?: boolean }; error?: { message?: string } };
    if (body.error) return fail(body.error.message ?? 'Teams in the other window refused it');
    const text = body.result?.content?.find((x) => x.type === 'text')?.text ?? '';
    let out: Partial<ForwardResult>;
    try {
      out = JSON.parse(text) as Partial<ForwardResult>;
    } catch {
      return fail(text || 'Teams in the other window gave no answer');
    }
    return { ok: !!out.ok, id: out.id ?? null, error: out.error ?? null, ...(out.text != null ? { text: out.text } : {}) };
  } catch (e) {
    return fail(`Teams in the other window did not answer (${(e as Error).message})`);
  }
}
