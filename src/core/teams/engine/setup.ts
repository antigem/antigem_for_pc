// A member session's setup for the agents (the app's EngineRunner.Setup + claudeSetup / codexSetup / applyOpenCodeAgent /
// the global entry): its persona, its own team_mcp identity, its access. Each backend applies the ThreadSetup as hard
// as its agent allows (engine/caps.ts): Claude = process flags (the bridge's CrewSpawn), Codex = thread config, OpenCode
// = a hidden agent "crew-<session>", Antigravity = the global "antigem_team" entry + the persona as a hidden block.
import { createHash } from 'node:crypto';
import type { CrewAccess, ThreadSetup } from '../../types';
import { Access, type Member } from '../models';

/** team_mcp's name in a member's own MCP config (Claude, Codex): tools show as mcp__team__team_info. */
export const TEAM_MCP_NAME = 'team';
export const TEAM_MCP_PATH = '/team';

/** Agents that only get the persona as a hidden block in the message (no system prompt of their own). */
export const personaInMessage = (agent: string) => agent === 'AGY' || agent === 'DSH';

/** Agents whose team_mcp is one shared global entry: calls carry `me`. */
export const sharedTools = (agent: string) => agent === 'AGY' || agent === 'DSH';

export interface SetupEnv {
  /** http://127.0.0.1:<port><path> of the extension's MCP host. */
  mcpUrl(path: string): string;
  mcpHeaders: Record<string, string>;
  /** Antigravity: the user allowed the global antigem_team entry (else its members talk only). */
  globalAllowed: boolean;
}

/** The access a member really runs at: its own level, raised by Teams' "raise to" switch, never above its ceiling. */
export function effectiveAccess(m: Member, raiseTo: string | null | undefined): CrewAccess {
  let a = (Access.ORDER as readonly string[]).includes(m.access) ? m.access : Access.EDIT;
  // a talk-only or read-only member is that by design: only Edit and up are raised
  if (raiseTo && Access.rank(a) >= Access.rank(Access.EDIT) && Access.rank(raiseTo) > Access.rank(a)) a = raiseTo;
  const ceiling = (Access.ORDER as readonly string[]).includes(m.accessCeiling) ? m.accessCeiling : Access.EDIT;
  return (Access.rank(a) <= Access.rank(ceiling) ? a : ceiling) as CrewAccess;
}

/** The URL of a member's own team_mcp (Claude, Codex): its token says who calls. */
export const ownTeamUrl = (env: SetupEnv, token: string) => env.mcpUrl(`${TEAM_MCP_PATH}?s=${encodeURIComponent(token)}`);

export function memberSetup(m: Member, sessionId: string, persona: string, token: string, access: CrewAccess, env: SetupEnv): ThreadSetup {
  const own = m.agent === 'CLAUDE' || m.agent === 'CODEX' ? [{ name: TEAM_MCP_NAME, url: ownTeamUrl(env, token), headers: env.mcpHeaders }] : [];
  // OpenCode: one server for every member (its _meta names the calling chat); Antigravity: the global entry (`me`)
  const shared =
    m.agent === 'OPENCODE' || (sharedTools(m.agent) && env.globalAllowed) ? { url: env.mcpUrl(TEAM_MCP_PATH), headers: env.mcpHeaders } : null;
  const base = {
    instructions: persona,
    mcp: own,
    sharedMcp: shared,
    access,
    // a talk-only member gets none of the user's MCP servers (their tools would be tools)
    onlyOwnMcp: access === 'talk',
    addDirs: [] as string[],
  };
  const key = createHash('sha256').update(JSON.stringify(base)).digest('hex').slice(0, 16);
  return { id: sessionId, key, ...base };
}
