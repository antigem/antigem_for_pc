// Groups, team chats and side chats in the window that runs members (8.2): the chat engine, the mailbox scheduler and
// members' chat turns wired together and set as `core.chats`. Other VS Code windows forward their chat actions to this
// window with forwardToLeader (the hidden `_teams_forward` tool of the team server, which only the leader serves).
import type { TeamsAction } from '../models';
import type { DmHostApi, TeamDms } from '../dms';
import type { TeamCore } from '../TeamCore';
import { Scheduler } from '../mail/scheduler';
import { ChatEngine } from './engine';
import { ChatTurns, type ChatTurnsOptions } from './turns';
import { TEAMS_FORWARD_TOOL } from '../mcp';

export { ChatEngine } from './engine';
export { Scheduler } from '../mail/scheduler';

export interface TeamChats {
  engine: ChatEngine;
  scheduler: Scheduler;
  turns: ChatTurns;
  /** This window stops running members (it closes, or another window took over): rounds and held work are cleared. */
  detach(): void;
}

/** Makes the engine and the scheduler, sets core.chats and starts the scheduler (only the leader window calls it). */
export function attachChats(core: TeamCore, dms: TeamDms, api: DmHostApi, opts: ChatTurnsOptions = {}): TeamChats {
  // rounds of an earlier run are over: nothing is speaking any more
  core.db.clearRounds();
  const engine = new ChatEngine(core);
  const turns = new ChatTurns(core, dms, api, engine, opts);
  const scheduler = new Scheduler(core, {
    run: (m, batch) => turns.run(m, batch),
    stopSession: (memberId, chatId) => turns.stop(memberId, chatId),
    log: (msg) => api.log(msg),
  });
  engine.scheduler = scheduler;
  core.chats = engine;
  scheduler.start();
  let detached = false;
  return {
    engine,
    scheduler,
    turns,
    detach() {
      if (detached) return;
      detached = true;
      scheduler.dispose();
      engine.dispose();
      if (core.chats === engine) core.chats = null;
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
