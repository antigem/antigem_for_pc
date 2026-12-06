// Types of a bot turn (moved from src/core/crew/types.ts with the turn runner).

/** What a bot turn did, from its tool calls (run/evidence.ts): the facts behind its words. */
export interface Evidence {
  /** Shell commands with their exit codes (null = unknown, e.g. still running when the turn ended). */
  commands: { cmd: string; exit: number | null; ok: boolean }[];
  filesChanged: string[];
  filesRead: number;
  searches: number;
  web: number;
  /** Every tool call but the crew_* ones. */
  toolCalls: number;
  failedCalls: number;
  /** Up to 3 failure texts. */
  errors: string[];
  /** MCP calls that reach outside (send, post, push…). */
  outward: string[];
}
