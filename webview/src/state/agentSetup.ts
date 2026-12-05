// What an agent needs before it can chat (install, sign in) and the buttons that do it, the same everywhere: the
// chat's not-ready card and banner, the composer, the Accounts dialog. As the app: Install starts the install at once
// and opens the agent's Account & CLI page, where its progress and log show (AgentStatusEntry actions in ChatScreen).
import { createSignal } from 'solid-js';
import type { AgentKind } from '@shared/model';
import type { AgentStatus } from '@shared/protocol';
import { agentStatus, send } from './store';
import { openAgentSettings } from './settings';

/** Settings id prefix of each agent (pages 'claude.cli', buttons 'claude.signin'…). */
const PREFIX: Record<AgentKind, string> = { AGY: 'agy', CLAUDE: 'claude', CODEX: 'codex', OPENCODE: 'opencode' };

/** The agent's Account & CLI page (install, sign-in, update). */
export function setupPageOf(agent: AgentKind): string {
  const page = agentStatus(agent)?.setupPage;
  return page && page.includes('.') ? page : `${PREFIX[agent]}.cli`;
}

/**
 * Installed but signed out (or the sign-in expired). Older hosts had no `signedOut`: there a missing sign-in was an
 * error whose detail said so.
 */
export function isSignedOut(s: AgentStatus | null | undefined): boolean {
  if (!s) return false;
  if (s.signedOut != null) return s.signedOut;
  return s.state === 'error' && /sign[ -]?in required|not signed in|signed out/i.test(s.detail ?? '');
}

/** What the agent needs before it can take a message: 'install', 'signIn', or null (ready, starting or down). */
export function agentNeed(s: AgentStatus | null | undefined): 'install' | 'signIn' | null {
  if (!s) return null;
  if (s.state === 'not_installed') return 'install';
  if (isSignedOut(s)) return 'signIn';
  return null;
}

/** Opens the agent's Account & CLI page. */
export function openSetupPage(agent: AgentKind) {
  openAgentSettings(agent, { id: setupPageOf(agent), title: agent === 'OPENCODE' ? 'OpenCode CLI' : 'Account & CLI' });
}

/** Installs the agent's CLI now; the Account & CLI page shows the progress (the agent starts when it is done). */
export function installAgent(agent: AgentKind) {
  const page = setupPageOf(agent);
  openSetupPage(agent);
  send({ type: 'settingAction', page, id: 'install' });
}

/** Claude Code's sign-in dialog (the app's ClaudeLoginDialog), opened by any "Sign in" for Claude. */
export const [claudeSignInOpen, setClaudeSignInOpen] = createSignal(false);

const action = (agent: AgentKind, id: string, values?: Record<string, string>) =>
  send({ type: 'settingAction', page: setupPageOf(agent), id, ...(values ? { values } : {}) });

/**
 * Sign in where the button is (no trip to Settings): Antigravity and Codex start the browser sign-in at once and the
 * card shows its progress; Claude Code opens its dialog, which asks for the account kind first (subscription or
 * Anthropic Console). OpenCode has no sign-in of its own (each provider has a key): its page opens.
 */
export function signInAgent(agent: AgentKind) {
  if (agent === 'CLAUDE') return void setClaudeSignInOpen(true);
  if (agent === 'OPENCODE') return openSetupPage(agent);
  if (agentStatus(agent)?.signIn) return reopenSignIn(agent);
  action(agent, `${PREFIX[agent]}.signin`);
}

/** A sign-in under way: its page again in the browser. */
export function reopenSignIn(agent: AgentKind) {
  if (agent === 'AGY') action(agent, 'agy.signin.open');
  else if (agent === 'CODEX') action(agent, 'codex.loginOpen');
  // Claude: its sign-in button opens the running sign-in's page again
  else if (agent === 'CLAUDE') action(agent, 'claude.signin');
}

/** Stops a sign-in under way. */
export function cancelSignIn(agent: AgentKind) {
  if (agent === 'AGY') action(agent, 'agy.signin.cancel');
  else if (agent === 'CODEX') action(agent, 'codex.loginCancel');
  else if (agent === 'CLAUDE') action(agent, 'claude.signin.cancel');
}

/** Claude Code: starts the sign-in for a Claude subscription ('claudeai') or an Anthropic Console account. */
export function startClaudeSignIn(method: 'claudeai' | 'console') {
  action('CLAUDE', 'claude.signin', { method });
}

/** Claude Code: the page that shows a code to paste (a browser that cannot come back to the CLI). */
export function openClaudeCodePage() {
  action('CLAUDE', 'claude.signin.manual');
}

/** Claude Code: the code from that page. */
export function submitClaudeCode(code: string) {
  action('CLAUDE', 'claude.signin.code', { code });
}

/** Signs the agent out (Antigravity, Claude Code, Codex). */
export function signOutAgent(agent: AgentKind) {
  if (agent === 'OPENCODE') return;
  send({ type: 'settingAction', page: setupPageOf(agent), id: `${PREFIX[agent]}.signout` });
}

/** The chat's notice for an agent that can't take a message yet (composer toast, banner). */
export function notReadyText(agent: AgentKind, s: AgentStatus | null | undefined, label: string): string {
  const need = agentNeed(s);
  if (need === 'install') return `${label} is not installed. Press Install to set it up.`;
  if (need === 'signIn') return s?.detail && /expired/i.test(s.detail) ? s.detail : `Sign in to ${label} to send messages.`;
  if (s?.state === 'starting') return `${label} is still starting…`;
  return s?.detail ? `${label} is not running: ${s.detail}` : `${label} is not running. Press Reconnect to start it.`;
}
