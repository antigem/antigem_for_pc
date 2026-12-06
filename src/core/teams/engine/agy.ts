// A member's setup on Antigravity, which has no per-chat system prompt, MCP config or tool limits: team_mcp is one
// global entry of its mcp_config.json (the member passes `me` in every call), and the persona goes in a hidden block
// in front of the message: on the chat's first message and again whenever the setup changes (the app's
// TeamTurns.notesFor for agents without a system prompt).
// (moved from src/core/crew/engines/agy.ts)
import type { ThreadSetup } from '../../types';

/** team_mcp's name in Antigravity's mcp_config.json (the app's EngineRunner.GLOBAL_NAME). */
export const AGY_TEAM_SERVER = 'antigem_team';

export function softPreamble(setup: ThreadSetup): string {
  return `<antigem-expansion command="">\nYour identity and rules (keep them for this whole chat):\n${setup.instructions}\n</antigem-expansion>\n\n`;
}
