// `team_mcp`: the tools a team member has (docs/teams/10-storage-and-tools.md § team_mcp). Port of the app's
// data/teams/mcp/TeamMcp.kt + TeamTools.kt: same tool names, descriptions, refusals and texts: team_info, team_message
// (8.2), team_task (8.3, tasks/tool.ts), team_note and team_later (8.6, timers/routines.ts) (the list stays the same for
// every member, byte for byte, so prompt caches stay warm; refusals come at call time).
// One hidden tool, `_teams_forward` (never listed): another VS Code window runs a Teams chat action here, in the window
// that runs members (chats/index.ts forwardToLeader).
//
// Served by the MCP host at `/team`. Who calls, in this order: a member's own entry `/team?s=<token>` (Claude, Codex;
// the phone's `/team/s/<token>`), else the `me` argument (Antigravity's shared entry), else OpenCode's session id in
// `_meta`. A call only counts while that member's turn runs (any window's turn; + a short grace).
import type { Member, TeamsAction } from './models';
import { taskSettled } from './models';
import { agentName, type TeamCore } from './TeamCore';
import type { ChatEngine } from './chats/engine';
import { growthOf } from './growth/growth';
import * as MemberNotes from './growth/notes';
import { peopleNotes } from './run/persona';
import { statusWord } from './tasks/engine';
import * as TaskTool from './tasks/tool';
import * as Routines from './timers/routines';
import { errorResult, text, type McpResult, type McpServerDef, type McpTool } from '../mcp/server';

export const INSTRUCTIONS =
  "Your tools as a member of the user's AI company in AntiGem: who your colleagues are, your tasks, and " +
  'your memory. Only for team members; other chats are refused.';

const refuse = errorResult;

/** The hidden tool other windows run Teams chat actions with (chats/index.ts forwardToLeader). */
export const TEAMS_FORWARD_TOOL = '_teams_forward';

/** A member's own entry: `<base>/team?s=<token>` (mcpUrl = the host's url(path)). */
export function tokenUrl(mcpUrl: (p: string) => string, token: string): string {
  return mcpUrl(`/team?s=${encodeURIComponent(token)}`);
}

// ------------------------------------------------------------------ the tools

function tool(name: string, description: string, props: Record<string, unknown>, required: string[] = []): McpTool {
  return {
    name,
    description,
    inputSchema: {
      type: 'object',
      // the shared entries (Antigravity, DeepSeek Harness) identify the caller with `me`
      properties: { ...props, me: { type: 'string', description: 'Your member token, only if your instructions gave you one' } },
      ...(required.length ? { required } : {}),
    },
  };
}

export function tools(): McpTool[] {
  return [
    tool(
      'team_info',
      'Who is who in your company: your colleagues (role, what they do, what they are doing now, your notes about them), ' +
        'your teams, and you. Optional `about` = a colleague\'s or team\'s name for details of just that one.',
      { about: { type: 'string', description: "A colleague's or team's name (optional)" } },
    ),
    tool(
      'team_message',
      "Write to a colleague, a team or a chat. to=a colleague's name: a private side chat (the user can read it); their " +
        'answer comes back to you as your next turn where you asked, so end your turn after sending if you need it. ' +
        "to=a team's name: posted in that team's chat for its lead. to=the name of a chat you are in: posted there.",
      {
        to: { type: 'string', description: "A colleague's name, a team's name, or a chat you are in" },
        text: { type: 'string', description: 'Your message: short and complete' },
      },
      ['to', 'text'],
    ),
    tool(
      'team_task',
      'Tasks: the one way to hand out work. action=create (to: a colleague or a team\'s name, title, brief: self-contained, ' +
        'done_when, needs: task numbers that must be done first, reviewer: a colleague who checks it) — their report comes ' +
        'back to you where you asked, so end your turn after handing out. On your own task: action=finish (summary), ' +
        'action=ask (question for your requester), action=block (reason), action=update (note). action=answer (task, answer) ' +
        "answers a colleague's question about a task you gave. action=reassign / cancel (task, to) for tasks you gave. " +
        'action=list: your tasks.',
      {
        action: { type: 'string', enum: ['create', 'finish', 'ask', 'block', 'update', 'answer', 'reassign', 'cancel', 'list'] },
        to: { type: 'string', description: "create / reassign: a colleague's or team's name" },
        title: { type: 'string' },
        brief: { type: 'string', description: 'What to do, complete on its own' },
        done_when: { type: 'string' },
        needs: { type: 'string', description: 'Task numbers that must be done first, comma separated' },
        reviewer: { type: 'string' },
        task: { type: 'string', description: 'A task number (answer, reassign, cancel)' },
        summary: { type: 'string' },
        question: { type: 'string' },
        answer: { type: 'string' },
        reason: { type: 'string' },
        note: { type: 'string' },
      },
      ['action'],
    ),
    tool(
      'team_note',
      'Your memory and growth. action=add saves one short line: about="me" (a fact for yourself), "lesson" (how you will ' +
        'work from now on, e.g. after the user or a reviewer corrected you), a colleague\'s name (how they work, what you agreed), ' +
        '"you" (something every member should know about the user), "team" (leads: suggest a rule for your team; the user ' +
        'accepts it), or a topic word (a topic note). action=forget removes your line containing text (same about). ' +
        'action=search finds earlier notes. Never save secrets (keys, passwords, tokens).',
      {
        action: { type: 'string', enum: ['add', 'forget', 'search'], description: 'add (default), forget or search' },
        about: { type: 'string', description: "me | lesson | you | team | a colleague's name | a topic word" },
        text: { type: 'string', description: 'The note (add) or words to look for (search)' },
      },
      ['text'],
    ),
    tool(
      'team_later',
      'Suggest a routine to the user: work you would do at set times (for example when the user asks for something every ' +
        'morning). Nothing is scheduled unless the user accepts it in the app, so never promise it will run. when: "every ' +
        'weekday 9:00", "every day 18:30", "every monday 9:00", "every 3 hours", "tomorrow 9:00", "in 2 hours". ' +
        'instructions: what to do on each run, complete on its own (if nothing is new, the run answers NOTHING NEW).',
      {
        when: { type: 'string' },
        title: { type: 'string', description: 'A short name' },
        instructions: { type: 'string' },
        post_to: { type: 'string', description: 'A chat you are in for the results (optional)' },
        notify_me: { type: 'boolean', description: 'The user gets a notification for each result' },
      },
      ['when', 'instructions'],
    ),
  ];
}

// ------------------------------------------------------------------ the server

/**
 * The `/team` server. The host asks resolve(query) per request: `?s=<token>` gives a server bound to that member
 * session's token (a token that doesn't verify is refused at call time, like the app's path token).
 */
export function teamMcp(core: TeamCore): McpServerDef {
  const make = (token: string | null): McpServerDef => ({
    path: '/team',
    name: 'team_mcp',
    version: '1',
    instructions: INSTRUCTIONS,
    tools,
    hiddenTool: (name) => name === TEAMS_FORWARD_TOOL,
    call: (name, args, ctx) => (name === TEAMS_FORWARD_TOOL ? forward(core, token, args, ctx?.meta ?? null) : callTool(core, token, name, args, ctx?.meta ?? null)),
    resolve: (query) => make(query.has('s') ? (query.get('s') ?? '') : null),
  });
  return make(null);
}

/**
 * `_teams_forward` {action}: runs a Teams action of another VS Code window here (the window that runs members); answers
 * {ok, id, error, text} as JSON text. Never from a member's entry or a member's OpenCode chat.
 */
function forward(core: TeamCore, token: string | null, args: Record<string, unknown>, meta: Record<string, unknown> | null): McpResult {
  const json = (o: { ok: boolean; id: string | null; error: string | null; text?: string | null }) => text(JSON.stringify(o));
  if (token !== null || (typeof args.me === 'string' && args.me) || meta?.['ai.opencode/sessionID']) return refuse('Not available here.');
  const action = args.action as TeamsAction | undefined;
  if (!action || typeof action !== 'object' || typeof action.kind !== 'string') return json({ ok: false, id: null, error: 'No action' });
  try {
    const r = core.act(action);
    return json({ ok: true, id: r.id ?? null, error: null, ...(r.text != null ? { text: r.text } : {}) });
  } catch (e) {
    return json({ ok: false, id: null, error: e instanceof Error ? e.message : String(e) });
  }
}

function callTool(core: TeamCore, token: string | null, name: string, args: Record<string, unknown>, meta: Record<string, unknown> | null): McpResult {
  const sessionId = caller(core, token, args, meta);
  if (!sessionId) return refuse("Not a team member's chat: these tools only work for AntiGem team members.");
  if (!core.isTurnLive(sessionId)) return refuse("Not a team member's turn right now.");
  return call(core, sessionId, name, args);
}

/** Which member session is calling: the token of its entry, `me`, or OpenCode's session id in `_meta`. */
function caller(core: TeamCore, token: string | null, args: Record<string, unknown>, meta: Record<string, unknown> | null): string | null {
  if (token !== null) return core.secret.verify(token);
  const me = typeof args.me === 'string' ? args.me.trim() : '';
  if (me) {
    const id = core.secret.verify(me);
    if (id) return id;
  }
  const oc = meta?.['ai.opencode/sessionID'];
  if (typeof oc !== 'string' || !oc.trim()) return null;
  return core.sessionIdOfNative(oc);
}

/** One tool call of a live member session. */
export function call(core: TeamCore, sessionId: string, name: string, args: Record<string, unknown>): McpResult {
  const me = core.memberOfSession(sessionId);
  if (!me) return refuse('Your member was deleted.');
  switch (name) {
    case 'team_info':
      return text(info(core, me.id, (typeof args.about === 'string' ? args.about : '').trim()));
    case 'team_note': {
      const r = MemberNotes.call(core, me, sessionId, args);
      return r.ok ? text(r.msg) : refuse(r.msg);
    }
    case 'team_message': {
      const to = (typeof args.to === 'string' ? args.to : '').trim();
      const body = (typeof args.text === 'string' ? args.text : '').trim();
      if (!to || !body) return refuse('Give to and text.');
      // the chat engine runs in the window that runs members (it serves this tool too; null only for a moment)
      const engine = core.chats as ChatEngine | null;
      if (!engine || typeof engine.memberWrites !== 'function') return refuse('Teams runs in another VS Code window; try again in a moment.');
      if (!engine.allowMessage(me.id)) return refuse('Too many messages in a short time. Wait a minute, or finish your turn.');
      return text(engine.memberWrites(me, sessionId, to, body.slice(0, 4_000)));
    }
    case 'team_task':
      return TaskTool.call(core, me, sessionId, args);
    case 'team_later': {
      const str = (k: string) => (typeof args[k] === 'string' ? (args[k] as string) : '');
      const r = Routines.suggest(core, me, sessionId, { when: str('when'), title: str('title'), instructions: str('instructions'), postTo: str('post_to').trim() || null, notify: args.notify_me === true });
      return r.ok ? text(r.msg) : refuse(r.msg);
    }
    default:
      return refuse(`Unknown tool ${name}.`);
  }
}

// ------------------------------------------------------------------ team_info

const roleOf = (m: Member) => (m.role.trim() ? ` · ${m.role}` : '');

function info(core: TeamCore, memberId: string, about: string): string {
  const members = core.members;
  const teams = core.teams;
  const me = members.find((m) => m.id === memberId)!;
  const notes = peopleNotes(core.files.readMemberFile(memberId, 'PEOPLE.md'));
  // "worked together 3× · last 5 Dec · …" by code (docs/teams/05-growth.md)
  const stats = (other: string) => growthOf(core)?.statsLine(memberId, other) ?? null;
  const out: string[] = [];
  const line = (s = '') => out.push(s);
  if (about) {
    const k = about.toLowerCase();
    const c = members.find((m) => m.name.toLowerCase() === k);
    if (c) {
      line(`${c.name}${roleOf(c)}`);
      if (c.about.trim()) line(c.about);
      line(`Agent: ${agentName(c.agent)}`);
      line(`Now: ${core.stateLine(c.id)}`);
      const ts = teams
        .filter((t) => c.teams.includes(t.id))
        .map((t) => t.name)
        .join(', ');
      if (ts.trim()) line(`Teams: ${ts}`);
      const n = notes.get(c.name.toLowerCase());
      if (n !== undefined) line(`Your notes: ${n}`);
      const st = stats(c.id);
      if (st) line(`Facts (by the app): ${st}`);
      return out.join('\n').trim();
    }
    const t = teams.find((x) => x.name.toLowerCase() === k);
    if (t) {
      line(t.name);
      if (t.purpose.trim()) line(t.purpose);
      line(`Lead: ${members.find((m) => m.id === t.lead)?.name ?? 'none'}`);
      line(`Members: ${members
        .filter((m) => t.members.includes(m.id))
        .map((m) => m.name)
        .join(', ')}`);
      return out.join('\n').trim();
    }
    const others = members
      .filter((m) => m.id !== memberId)
      .map((m) => m.name)
      .join(', ');
    return `Nobody and no team is called "${about}". Colleagues: ${others.trim() ? others : 'none yet'}.`;
  }
  line(`You: ${me.name}${roleOf(me)}`);
  const myTeams = teams
    .filter((t) => me.teams.includes(t.id))
    .map((t) => t.name)
    .join(', ');
  line(`Your teams: ${myTeams.trim() ? myTeams : 'none yet'}`);
  line();
  const others = members.filter((m) => m.id !== memberId);
  if (!others.length) line('Colleagues: none yet.');
  else {
    line('Colleagues:');
    for (const c of others) {
      line(`- ${c.name}${roleOf(c)} · ${core.stateLine(c.id)}`);
      const n = notes.get(c.name.toLowerCase());
      if (n !== undefined) line(`  Your notes: ${n}`);
      const st = stats(c.id);
      if (st) line(`  Facts (by the app): ${st}`);
    }
  }
  const chats = core.db.chats().filter((c) => c.memberIds.includes(memberId));
  if (chats.length) {
    line();
    line(`Your chats: ${chats.map((c) => c.title).join(', ')}`);
  }
  line();
  const mine = core.db.tasks((t) => t.owner === memberId && !taskSettled(t));
  if (!mine.length) line('Your open tasks: none.');
  else {
    line('Your open tasks:');
    for (const t of mine) line(`- #${t.num} ${t.title} · ${statusWord(t.status)}`);
  }
  return out.join('\n').trim();
}

// ------------------------------------------------------------------ secrets

const secretRe = [
  /(sk|pk|rk)-[a-z0-9_-]{16,}/gi,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /AKIA[0-9A-Z]{16}/g,
  /(password|passwd|pwd|secret|token|api[_-]?key)\s*[:=]\s*\S+/gi,
  /\b\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}\b/g,
  /eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/g,
];

/** Keys, passwords, tokens and card numbers never reach a note (docs/teams/09-safety.md § Secrets). */
export function redact(s: string): string {
  return secretRe.reduce((acc, re) => acc.replace(re, '[secret removed]'), s);
}
