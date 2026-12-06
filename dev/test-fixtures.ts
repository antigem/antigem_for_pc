// The app's chat fixtures through the VS Code mappers: no agent, no bridge, no login.
//   npx esbuild dev/test-fixtures.ts --bundle --platform=node --target=node20 --outfile=dist/test-fixtures.js && node dist/test-fixtures.js [-v]
//
// The fixtures are the app's own (app/src/debug/assets/fixtures, removed from the app in a1ed9b14, kept here in
// dev/fixtures/). They are fed the way the app's FixtureLoader.kt fed them:
//   - Claude Code: JSONL. History lines go through applyHistory + finishHistory; stream-json lines (they carry
//     `session_id`) through applyLive.
//   - OpenCode: {"items": [...]}, the stored messages as /session/{id}/message returns them: loadHistory.
//   - Antigravity: {"steps": [...]}, proto JSON steps: one idle agent-state update.
// Prints what each chat shows, writes the messages to dist/fixtures-out/<name>.json (for the mock UI) and runs the
// checks below. Exit code 1 when a check fails.
import fs from 'node:fs';
import path from 'node:path';
import type { ChatMessage, ToolCall } from '../shared/model';
import { agentResultText, ClaudeTranscript, cliNoteCardText, contentText, isRoutinePermission, permissionText, systemCardText, unescapeXml, webSearchText } from '../src/core/claude/ClaudeTranscript';
import { NumberedLines } from '../src/core/numberedLines';
import { OpenCodeTranscript } from '../src/core/opencode/OpenCodeTranscript';
import { TrajectoryEngine } from '../src/core/agy/trajectory';
import { hiddenPlacement } from '../src/core/host';
import { HostSettings } from '../src/core/settings';

const ROOT = path.resolve(__dirname, '..');
const FIX = path.join(ROOT, 'dev', 'fixtures');
const OUT = path.join(ROOT, 'dist', 'fixtures-out');
const VERBOSE = process.argv.includes('-v');
const ID = 'fixture';

type Host = 'claude' | 'opencode' | 'agy';
interface Loaded {
  name: string;
  host: Host;
  messages: ChatMessage[];
  note: string;
}

function loadClaude(name: string, text: string): Loaded {
  const lines = text
    .split('\n')
    .filter((l) => l.trim())
    .map((l) => {
      try {
        return JSON.parse(l);
      } catch {
        return null;
      }
    })
    .filter(Boolean);
  const live = lines.some((o: any) => 'session_id' in o || o.type === 'stream_event' || o.type === 'result');
  const t = new ClaudeTranscript();
  t.reset(ID);
  if (live) for (const o of lines) t.applyLive(o);
  else {
    for (const o of lines) t.applyHistory(o);
    t.finishHistory();
  }
  return { name, host: 'claude', messages: t.toChatMessages(), note: `${lines.length} line(s) · ${live ? 'live stream' : 'history'}` };
}

function loadOpenCode(name: string, items: any[]): Loaded {
  const t = new OpenCodeTranscript(ID);
  t.loadHistory(items, false);
  return { name, host: 'opencode', messages: t.toChatMessages(ID), note: `${items.length} stored message(s)` };
}

function loadAgy(name: string, steps: any[]): Loaded {
  const e = new TrajectoryEngine();
  e.reset(ID, true);
  e.ingestAgentStateUpdate({
    conversation_id: ID,
    status: 'CASCADE_RUN_STATUS_IDLE',
    fully_idle: true,
    main_trajectory_update: { steps_update: { steps, total_length: steps.length } },
  });
  return { name, host: 'agy', messages: e.toChatMessages(ID), note: `${steps.length} step(s)` };
}

function load(file: string): Loaded {
  const name = path.relative(FIX, file).replace(/\\/g, '/');
  const text = fs.readFileSync(file, 'utf8');
  const trimmed = text.trim();
  if (file.endsWith('.json')) {
    const root = JSON.parse(trimmed);
    if (Array.isArray(root.steps)) return loadAgy(name, root.steps);
    if (Array.isArray(root.items)) return loadOpenCode(name, root.items);
  }
  return loadClaude(name, trimmed);
}

const clip = (s: string | null | undefined, n = 110) => {
  const v = (s ?? '').replace(/\n/g, '⏎');
  return v.length > n ? `${v.slice(0, n)}…(${v.length})` : v;
};

function print(l: Loaded) {
  console.log(`\n── ${l.name}  [${l.host}] ${l.note} → ${l.messages.length} message(s)`);
  for (const m of l.messages) {
    console.log(`  [${m.role}]${m.isStreaming ? ' (streaming)' : ''} ${clip(m.content, VERBOSE ? 400 : 90)}`);
    for (const c of m.toolCalls) {
      const exit = c.exitCode != null ? ` exit=${c.exitCode}` : '';
      console.log(`     · ${c.toolType}/${c.name} ${c.status}${exit}: ${clip(c.command, 80)}`);
      if (VERBOSE && c.output) console.log(`         out: ${clip(c.output, 300)}`);
    }
  }
}

// ---- checks ---------------------------------------------------------------------------------------------------------

let failures = 0;
const check = (ok: boolean, what: string, detail = '') => {
  if (!ok) failures++;
  console.log(`${ok ? 'PASS' : 'FAIL'} ${what}${!ok && detail ? `\n     ${detail}` : ''}`);
};
const tools = (l: Loaded): ToolCall[] => l.messages.flatMap((m) => m.toolCalls);

const byName = (all: Loaded[], name: string) => all.find((x) => x.name === name);
const toolOf = (l: Loaded | undefined, id: string) => (l ? tools(l).find((c) => c.id === id) : undefined);
const systemCards = (l: Loaded | undefined) => (l ? tools(l).filter((c) => c.toolType === 'SYSTEM_NOTIFICATION') : []);
const replies = (l: Loaded | undefined) => (l ? l.messages.filter((m) => m.role === 'ASSISTANT') : []);
const users = (l: Loaded | undefined) => (l ? l.messages.filter((m) => m.role === 'USER') : []);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The ported Claude mapping (app ClaudeTranscript.kt), with the expectations of the app's own tests. */
function claudeChecks(all: Loaded[]) {
  // p1 history: exit codes, tool_use_error tags, skill text, CLI rows, system cards, read numbers, reply details
  {
    const l = byName(all, 'claude/p1-history.jsonl');
    const t1 = toolOf(l, 't1');
    check(t1?.exitCode === 3 && t1?.status === 'FAILED', 'claude p1-history: Bash shows its real exit code (3)', `${t1?.status} exit=${t1?.exitCode}`);
    check(toolOf(l, 't8')?.exitCode === 0, 'claude p1-history: a Bash that worked has exit code 0');
    check(toolOf(l, 't2')?.exitCode == null && toolOf(l, 't4')?.exitCode == null, 'claude p1-history: other tools have no exit code');
    const t3 = toolOf(l, 't3');
    check(!!t3 && !t3.output.includes('tool_use_error') && t3.output.includes('String to replace not found'), 'claude p1-history: <tool_use_error> tags are stripped', clip(t3?.output));
    check(!!toolOf(l, 't5')?.output.includes('# Keybindings Skill'), 'claude p1-history: skill instructions go under their Skill card', clip(toolOf(l, 't5')?.output));
    check(users(l).length === 1, 'claude p1-history: CLI rows and reports are no user bubbles', users(l).map((m) => clip(m.content, 50)).join(' | '));
    check(!l?.messages.some((m) => m.content.includes('[Image: original')), 'claude p1-history: "[Image: original" rows are dropped');
    const sys = systemCards(l);
    check(sys.length === 2 && sys[0].command.includes('Monitor event') && sys[0].name === 'system_notice', 'claude p1-history: task notification is a system card', sys.map((c) => c.command).join(' | '));
    check(sys[1]?.command === 'Subagent report · ae7668f33c8de41e1' && sys[1]?.output === 'Files: hello.py (245 B).\nhello.py is 15 lines long.', 'claude p1-history: subagent report is a system card', `${sys[1]?.command} / ${clip(sys[1]?.output)}`);
    check(replies(l).length === 1, 'claude p1-history: one reply (notifications do not split it)', `${replies(l).length} replies`);
    const t2 = toolOf(l, 't2');
    check(t2?.firstLine === 1 && t2?.output === 'line one\nline two' && t2?.command === 'notes.txt' && t2?.filePath === '/tmp/notes.txt', 'claude p1-history: Read keeps its first line number and full path', `${t2?.firstLine} ${t2?.command} ${t2?.filePath} ${clip(t2?.output)}`);
    check(t1?.durationMs === 1000, 'claude p1-history: tool duration from the row timestamps', String(t1?.durationMs));
    const u = replies(l)[0]?.tokenUsage;
    check(u?.durationMs === 6000 && u?.stopReason === 'end_turn' && u?.apiCalls?.length === 2, 'claude p1-history: reply time from its rows, stop reason, 2 api calls', JSON.stringify(u));
  }
  // p1 live: the skill text of a live isSynthetic row, a notification inside the running reply
  {
    const l = byName(all, 'claude/p1-live.jsonl');
    check(users(l).length === 1, 'claude p1-live: the isSynthetic skill row is no user bubble', users(l).map((m) => clip(m.content, 50)).join(' | '));
    check(!!toolOf(l, 'lt1')?.output.includes('# Keybindings Skill'), 'claude p1-live: skill instructions go under the Skill card', clip(toolOf(l, 'lt1')?.output));
    const sys = systemCards(l);
    check(sys.length === 1 && sys[0].command === 'Background command "Print ticks" completed (exit code 0)', 'claude p1-live: task notification is a system card', sys.map((c) => c.command).join(' | '));
    check(replies(l).length === 1, 'claude p1-live: one reply', `${replies(l).length} replies`);
  }
  // p2a history: pictures, created files, paths
  {
    const l = byName(all, 'claude/p2a-history.jsonl');
    const r1 = toolOf(l, 'r1');
    const img = r1?.images?.[0];
    check(r1?.images?.length === 1 && img?.isImage === true && img.mimeType === 'image/png' && !!img.base64 && !img.base64.startsWith('data:') && img.path === '/tmp/p2a/checker.png', 'claude p2a-history: a Read picture goes on its card', JSON.stringify({ ...img, base64: img?.base64?.slice(0, 12) }));
    check(!!r1 && !r1.output.includes('[image]'), 'claude p2a-history: no "[image]" line under a shown picture', clip(r1?.output));
    const shot = toolOf(l, 'm1t');
    check(shot?.images?.length === 1 && shot.output === 'Screenshot of https://example.com', 'claude p2a-history: an MCP screenshot goes on its card', `${shot?.images?.length} ${clip(shot?.output)}`);
    check(toolOf(l, 'w1')?.createdFile === true && !toolOf(l, 'w2')?.createdFile && !toolOf(l, 'e1')?.createdFile, 'claude p2a-history: only the Write that made a file is createdFile');
    check(toolOf(l, 'e1')?.filePath === '/tmp/p2a/app.py' && toolOf(l, 'w1')?.filePath === '/tmp/p2a/new_file.py', 'claude p2a-history: file tools carry the full path');
    check(toolOf(l, 'f1')?.status === 'FAILED' && toolOf(l, 'f1')?.exitCode == null, 'claude p2a-history: a failed MCP call has no exit code');
  }
  // p3 history: subagent link, permission lines, durations, ToolSearch, reply details (ClaudeP3Test)
  {
    const l = byName(all, 'claude/p3-history.jsonl');
    const ag = toolOf(l, 'ag1');
    check(ag?.durationMs === 12_000 && ag?.permission === 'Allowed by the auto-mode check' && ag?.subagentConversationId === 'fixture:agent-ae7668f33c8de41e1', 'claude p3-history: Agent duration, permission line, subagent link', `${ag?.durationMs} ${ag?.permission} ${ag?.subagentConversationId}`);
    const b1 = toolOf(l, 'b1');
    check(b1?.permission === 'You allowed it (once)' && b1?.durationMs === 4000 && b1?.exitCode === 0, 'claude p3-history: Bash permission line and duration', `${b1?.permission} ${b1?.durationMs} ${b1?.exitCode}`);
    const ts = toolOf(l, 'ts1');
    check(ts?.command === 'select:WebSearch,WebFetch' && ts?.output === 'Loaded: WebSearch, WebFetch' && ts?.permission == null, 'claude p3-history: ToolSearch is shown with its query', `${ts?.command} / ${ts?.output}`);
    const u = replies(l)[0]?.tokenUsage;
    check(u?.durationMs === 19_000 && u?.stopReason === 'end_turn' && same(u?.requestIds, ['req_p3_one', 'req_p3_two']) && u?.permissionMode === 'acceptEdits', 'claude p3-history: reply time, stop reason, request ids, permission mode', JSON.stringify(u));
    check(u?.apiCalls?.length === 2 && same(u.apiCalls[0], { input: 120, output: 40, cacheRead: 2000, cacheWrite: 0, requestId: 'req_p3_one' }), 'claude p3-history: per-call usage of a two-call reply', JSON.stringify(u?.apiCalls));
  }
  // p3 live: a reply the CLI starts after its result continues the turn: one footer, results added up
  {
    const l = byName(all, 'claude/p3-live.jsonl');
    const r = replies(l);
    const u = r[0]?.tokenUsage;
    check(r.length === 1 && !r[0].isStreaming && r[0].content.includes('Started it') && r[0].content.includes('The build finished'), 'claude p3-live: the CLI\'s own reply continues the last turn', `${r.length} replies`);
    check(u?.outputTokens === 32 && u?.durationMs === 3500 && Math.abs((u?.costUsd ?? 0) - 0.02) < 1e-9, 'claude p3-live: one footer with both results added up', JSON.stringify(u));
    const sys = systemCards(l);
    check(sys.length === 1 && sys[0].command === 'Background command "build" completed' && sys[0].status === 'SUCCESS', 'claude p3-live: task notification is a system card', sys.map((c) => c.command).join(' | '));
  }
  // cases from the app's unit tests (ClaudeP4Test, ClaudeTranscriptExposureTest, ClaudeP3Test)
  {
    const l = byName(all, 'extra/claude-read-lines-background');
    const rd = toolOf(l, 'rd');
    check(rd?.output === 'val a = 1\nval b = 2' && rd?.firstLine === 40 && rd?.command === 'a.kt (lines 40-41)', 'claude extra: a partial Read gets its range and first line', `${rd?.command} ${rd?.firstLine} ${clip(rd?.output)}`);
    const rn = toolOf(l, 'rn');
    check(rn?.output === 'x\ny' && rn?.firstLine === 5 && rn?.command === 'b.kt (lines 5-6)', 'claude extra: numbered lines are stripped when the result has no file', `${rn?.command} ${rn?.firstLine} ${clip(rn?.output)}`);
    const bg = toolOf(l, 'bg');
    check(!!bg?.output.endsWith('── Result when the task ended ──\nBackground command "sleep" completed (exit code 0)') && bg?.exitCode === 0, 'claude extra: a background result goes on the card that started it', clip(bg?.output, 200));
    check(systemCards(l).length === 1, 'claude extra: the notification is also a system card');
  }
  {
    const l = byName(all, 'extra/claude-cli-notes');
    const all2 = tools(l!);
    const skill = all2.find((c) => c.name === 'Skill');
    check(!!skill?.output.includes('# Keybindings Skill') && !skill.output.includes('Stop after the tests'), 'claude extra: a CLI note without its tool is not part of an earlier Skill card', clip(skill?.output));
    const sys = systemCards(l);
    check(sys[0]?.command === 'The coordinator sent a message while you were working' && sys[0]?.output === 'Stop after the tests.', 'claude extra: a CLI note is a system card titled by its header line', `${sys[0]?.command} / ${sys[0]?.output}`);
    check(!!sys[1]?.command.includes('ae76') && sys[1]?.output === '15 lines', 'claude extra: a report under a header line is a system card', `${sys[1]?.command} / ${sys[1]?.output}`);
    check(users(l).length === 1, 'claude extra: no CLI note becomes a user bubble');
    const b1 = toolOf(l, 'b1');
    check(b1?.status === 'SUCCESS' && b1?.output === 'a.txt' && b1?.permission == null, 'claude extra: a permissionDecision of another shape keeps the result', `${b1?.status} ${b1?.output} ${b1?.permission}`);
  }
  {
    const l = byName(all, 'extra/claude-live-cli-rows');
    check(users(l).length === 1, 'claude extra live: CLI rows are no user bubbles', users(l).map((m) => clip(m.content, 50)).join(' | '));
    check(same(systemCards(l).map((c) => c.command), ['Your response above was stopped by a safety classifier.']), 'claude extra live: notes for the model are left out, others are system cards', systemCards(l).map((c) => c.command).join(' | '));
    check(!l?.messages.some((m) => m.content.includes('note for the model') || m.content.includes('# A skill')), 'claude extra live: system reminders and skill bases are dropped');
  }
  {
    const l = byName(all, 'extra/claude-live-synthetic-turn');
    const r = replies(l);
    check(r.length === 3 && same(r[2]?.tokenUsage?.requestIds, ['req_live']) && r[1].content.includes('Set model to Opus') && !r[2].content.includes('Set model'), 'claude extra live: a reply after a synthetic turn does not continue it', `${r.length} replies ${JSON.stringify(r[2]?.tokenUsage?.requestIds)}`);
  }
  {
    const l = byName(all, 'extra/claude-live-background-agent');
    const r = replies(l);
    const ag = toolOf(l, 'ag1');
    check(r.length === 1 && !r[0].isStreaming, 'claude extra live: the reply to a background agent continues the turn', `${r.length} replies`);
    check(ag?.status === 'SUCCESS' && ag.exitCode == null && ag.output.startsWith('- notes.py: 30') && ag.output.endsWith('── Result when the task ended ──\nAgent "Explore" completed') && ag.durationMs === 13198, 'claude extra live: the hand-back report and the result on the Agent card', `${ag?.status} ${ag?.exitCode} ${ag?.durationMs} ${clip(ag?.output, 200)}`);
    const sys = systemCards(l);
    check(sys.length === 2 && sys[0].command === 'Subagent report · a58c' && sys[0].output === '- notes.py: 30', 'claude extra live: the peer hand-back is also a system card', sys.map((c) => `${c.command}: ${clip(c.output, 60)}`).join(' | '));
    check(sys[1]?.command === 'Agent "Explore" completed' && !!sys[1]?.output.includes('usage: 19.7k tokens · 4 tool uses · 13.2s') && !sys[1]?.output.includes('tool-use-id'), 'claude extra live: notification card body (usage as one line, ids hidden)', clip(sys[1]?.output, 200));
  }
  // helpers, with the app's test values
  {
    check(same(NumberedLines.strip('    12→a\n    13→\n    14→b'), [12, 'a\n\nb']) && same(NumberedLines.strip('1: x: 1\n2: y\n'), [1, 'x: 1\ny']), 'numberedLines: strip keeps the first number');
    check(NumberedLines.strip('plain text\n2: y') == null && NumberedLines.strip('1: a\n3: b') == null && NumberedLines.range(12, 3) === ' (lines 12-14)', 'numberedLines: not numbered → null; range');
    const handback =
      '  This agent\'s report was delivered to you as a message from "a58c" (its SubagentHandback call). Read it there; it is not repeated here.\n  \n' +
      "  [Harness note, not part of the agent's report: WebFetch saved no files during this run.]\n" +
      "agentId: a58c (use SendMessage with to: 'a58c', summary: '<5-10 word recap>' to continue this agent)\n" +
      '<usage>subagent_tokens: 19690\ntool_uses: 4\nduration_ms: 13198</usage>';
    check(agentResultText(handback, null) === '19.7k tokens · 4 tool uses · 13.2s', 'agentResultText: notes stripped, one usage line', agentResultText(handback, null));
    check(agentResultText(handback, { agentId: 'a58c', handbackReport: { text: '- notes.py: 30' } }) === '- notes.py: 30\n\n19.7k tokens · 4 tool uses · 13.2s', 'agentResultText: handbackReport.text is the report');
    check(agentResultText('Found 5 files.', null) === 'Found 5 files.' && agentResultText('Found 5 files.', { handbackReport: { text: ['not', 'a', 'string'] } }) === 'Found 5 files.', 'agentResultText: a plain report stays');
    const search =
      'Web search results for query: "python"\n\nLinks: [{"title":"Active Python releases","url":"https://www.python.org/downloads/"},{"title":"dup","url":"https://www.python.org/downloads/"},{"title":"Python 3.14.0","url":"https://python.org/downloads/release/python-3140"}]\n\n' +
      'The latest is 3.15.\n\n\nREMINDER: You MUST include the sources above in your response to the user using markdown hyperlinks.';
    const ws = webSearchText(search);
    check(ws.includes('Links:\n• Active Python releases: https://www.python.org/downloads/\n• Python 3.14.0: https://python.org/downloads/release/python-3140') && !ws.includes('REMINDER') && !ws.includes('[{') && ws.endsWith('The latest is 3.15.'), 'webSearchText: links as a list, no reminder', clip(ws, 300));
    check(webSearchText('Links: [{"title":"ok","url":"https://a.example"},{"title":{"x":1},"url":["b"]}]') === 'Links:\n• ok: https://a.example', 'webSearchText: links of another shape are skipped');
    check(contentText([{ type: 'tool_reference', tool_name: 'WebSearch' }]) === 'Loaded: WebSearch' && contentText([{ type: 'text', text: { x: 1 } }, { type: 'tool_reference', tool_name: ['x'] }, { type: 'text', text: 'kept' }]) === 'kept', 'contentText: tool_reference, fields of another shape skipped');
    check(permissionText({ decision: 'reject', source: 'config', reasonCode: 'unknown' })?.startsWith('Denied') === true && permissionText({ source: 'config' }) == null, 'permissionText: denied, no decision → none');
    check(permissionText({ decision: 'accept', source: 'config', reasonType: 'mode' }) === 'Allowed by your permission mode' && permissionText({ decision: 'accept', source: 'config', reasonType: 'other' }) === 'Allowed by your settings' && permissionText({ decision: 'accept', grantScope: 'once', reasonCode: 'workingDir', source: 'user_temporary' }) === 'You allowed it (once)', 'permissionText: the app\'s wording');
    check(isRoutinePermission({ decision: 'accept', source: 'config', reasonType: 'mode' }) && isRoutinePermission({ decision: 'accept', source: 'config', reasonType: 'other' }) && !isRoutinePermission({ decision: 'accept', source: 'config', reasonType: 'classifier' }) && !isRoutinePermission({ decision: 'accept', grantScope: 'once', source: 'user_temporary' }) && !isRoutinePermission({ decision: 'reject', source: 'config', reasonCode: 'unknown' }), 'isRoutinePermission: only mode/settings allows are routine');
    const [title] = systemCardText('<task-notification>\n<status>completed</status>\n<summary>Background command "cd x &amp;&amp; make &gt; log" completed</summary>\n</task-notification>');
    check(title.includes('cd x && make > log') && unescapeXml('&amp;lt;') === '&lt;', 'systemCardText: values are unescaped', title);
    const note = 'x'.repeat(100);
    const [t2, b2] = cliNoteCardText(note);
    check(t2.length === 80 && t2.endsWith('…') && b2 === note, 'cliNoteCardText: a long note gets a short title');
  }
}

// Antigravity (TrajectoryEngine.kt): step types, failed steps keeping their card, pictures, paths, results on cards
function agyChecks(all: Loaded[]) {
  const p1 = byName(all, 'agy/p1-steps.json');
  const p2a = byName(all, 'agy/p2a-steps.json');
  const p3 = byName(all, 'agy/p3-steps.json');
  const p1t = p1 ? tools(p1) : [];
  const read = p1t.find((c) => c.name === 'read_file');
  check(read?.toolType === 'VIEW_FILE' && read.command === 'notes.txt' && read.firstLine === 1 && read.output === 'line one\nline two', 'agy p1: the CLI read_file is a file card with its line numbers taken off', JSON.stringify(read));
  check(p1t.find((c) => c.name === 'run_workflow')?.exitCode === 3, 'agy p1: a generic tool gets its exit code from "Command exited with code N"');
  const kill = p1t.find((c) => c.name === 'manage_task');
  check(kill?.status === 'FAILED' && /cannot kill task/.test(kill.output), 'agy p1: a failed tool keeps its card with the error added', JSON.stringify(kill));
  check(p1t.find((c) => c.name === 'invoke_subagent')?.status === 'TERMINATED', 'agy p1: an interrupted subagent shows as stopped');
  const p2t = p2a ? tools(p2a) : [];
  check(p2t.filter((c) => (c.images?.length ?? 0) > 0).length === 3, 'agy p2a: screenshot, image view and MCP picture carry their pictures', String(p2t.map((c) => c.images?.length ?? 0)));
  check(p2t.find((c) => c.name === 'view_file')?.filePath === '/tmp/p2a/checker.png', 'agy p2a: the image read has its full path');
  const p3t = p3 ? tools(p3) : [];
  const names = p3t.map((c) => c.name);
  for (const n of ['command_status', 'send_command_input', 'read_terminal', 'view_file_outline', 'file_change', 'subagent'])
    check(names.includes(n), `agy p3: ${n} step has its card`);
  check(p3t.some((c) => c.name === 'file_change' && c.createdFile && c.command === 'new_module.kt'), 'agy p3: a created file says so');
  check(p3t.every((c) => c.name !== 'file_change' || !!c.filePath), 'agy p3: file change cards carry their full path');
  check(/The subagent's reply ──\nThe slow test/.test(p3t.find((c) => c.name === 'subagent')?.output ?? ''), "agy p3: the subagent's reply is on its card");
  const notices = systemCards(p3).map((c) => c.command);
  for (const n of ['Task · Refactor the parser', 'Task result · task-3', 'Subagent reply', 'Waited 5s', 'Agent update', 'Changes accepted'])
    check(notices.includes(n), `agy p3: notice "${n}"`);
  check(systemCards(p3).find((c) => c.command === 'Subagent reply')?.subagentConversationId === '11111111-2222-3333-4444-555555555555', 'agy p3: the subagent reply links to its chat');
  check(!names.includes('ephemeral_message') && !/EPHEMERAL/i.test(JSON.stringify(p3t)), 'agy p3: the ephemeral step is hidden');
}

// OpenCode: the app's OpenCodeNoticesTest / OpenCodeP4Test / OpenCodeToolMetaTest (extra/opencode-*) and its fixtures
function opencodeChecks(all: Loaded[]) {
  const byId = (l: Loaded | undefined) => new Map((l ? tools(l) : []).map((c) => [c.id, c]));
  const replies = (l: Loaded | undefined) => (l ? l.messages.filter((m) => m.role === 'ASSISTANT') : []);

  const n = byName(all, 'extra/opencode-notices');
  const nt = n ? tools(n) : [];
  const notices = nt.filter((c) => c.toolType === 'SYSTEM_NOTIFICATION');
  check(nt.find((c) => c.name === 'subagent')?.subagentConversationId === 'ses_child', 'opencode: a subagent call links to its chat');
  const bg = notices.find((c) => c.output.includes('ready'));
  check(bg?.status === 'TERMINATED' && !bg.output.includes('background-result'), 'opencode: a background shell killed by a signal is a stopped notice, its wrapper tag gone', JSON.stringify(bg));
  check(notices.find((c) => c.output.includes('report'))?.subagentConversationId === 'ses_child', "opencode: the subagent's result notice links to its chat");
  check(!notices.some((c) => c.output === 'date'), 'opencode: instruction updates stay hidden');
  check(notices.some((c) => c.command.includes('build → plan')), 'opencode: the agent switch is a notice');
  check(notices.some((c) => c.output.includes('Connection lost')), 'opencode: a stored retry is a notice');
  const u = replies(n)[0]?.tokenUsage;
  check(u?.reasoningTokens === 7, 'opencode: thinking tokens are counted apart', JSON.stringify(u));
  check(u?.durationMs === 699, "opencode: notices after the reply don't stretch its time (2001 → 2700)", String(u?.durationMs));

  const b = byName(all, 'extra/opencode-background');
  const bt = b ? tools(b) : [];
  const shell = bt.find((c) => c.name === 'shell');
  const so = shell?.output ?? '';
  check(so.includes('Ran in the background (shell sh_7)') && !so.includes('Still running'), 'opencode: a background shell that ended says it ran in the background', so);
  check(so.endsWith('── Result when the shell ended ──\nExit code 0\ndone-bg'), "opencode: the background shell's result is on its card", so);
  check(so.startsWith('Waited 3.5s before it ran') && !so.includes('PID'), 'opencode: the wait before running is noted, the lines meant for the model are not', so);
  check(bt.find((c) => c.name === 'skill')?.output === '# Skill: image-forensics\nUse it.', 'opencode: a skill shows without its <skill_content> wrapper');
  const sub = bt.find((c) => c.name === 'subagent')?.output ?? '';
  check(sub.startsWith('Running in the background (ses_child1)') && !sub.includes('DO NOT'), 'opencode: a background subagent says so', sub);

  const r = byName(all, 'extra/opencode-read');
  const read = r ? tools(r).find((c) => c.name === 'read') : undefined;
  check(read?.output === 'x = 1\ny = 2' && read.firstLine === 5 && read.command === 'a.py (lines 5-6)', 'opencode: a read loses its header, footer and line numbers, the range goes on the command', JSON.stringify(read));
  check(read?.filePath === '/p/a.py', 'opencode: a read has its full path');
  check((r ? tools(r).find((c) => c.name === 'subagent')?.output : '')?.endsWith("── The subagent's result ──\nnotes.py: 30") === true, "opencode: the subagent's result is on its card");

  const m = byId(byName(all, 'extra/opencode-meta'));
  const s1 = m.get('s1');
  check(s1?.status === 'TERMINATED' && s1.output.startsWith('Ended by SIGTERM') && s1.output.includes('Exit code: 143'), 'opencode: a killed shell is stopped and says why', JSON.stringify(s1));
  check(m.get('s2')?.status === 'SUCCESS' && !!m.get('s2')?.output.includes('Still running in the background (shell sh_abc)'), 'opencode: a background shell says it is still running', JSON.stringify(m.get('s2')));
  const x1 = m.get('x1');
  check(x1?.status === 'FAILED' && ['↳ read (completed)', '↳ jarvis.update (error)', 'Error: boom'].every((s) => x1.output.includes(s)), 'opencode: a failed code run is failed and lists its calls', JSON.stringify(x1));
  check(!!m.get('r1')?.output.includes('Output truncated (full output: /data/tool-output/tool_1)'), 'opencode: a cut output says where the rest is');
  check(m.get('e1')?.output === '@@ -1,2 +1,2 @@\n keep\n-x = 1\n+x = 2' && !m.get('e1')?.createdFile, "opencode: an edit shows its diff from metadata.files", clip(m.get('e1')?.output));
  check(!!m.get('e2')?.output.includes('▸ a.py\n@@') && !!m.get('e2')?.output.includes('▸ b.py\n@@ -1 +1 @@\n-b\n+c'), 'opencode: a patch of several files names each file', clip(m.get('e2')?.output));
  check(m.get('w1')?.createdFile === true && m.get('w1')?.output === '+# S\n+line', 'opencode: a new file shows its lines as added', JSON.stringify(m.get('w1')));
  const r2 = m.get('r2');
  check(r2?.images?.length === 1 && r2.images[0].name === 'a.png' && !!r2.images[0].base64 && r2.output === 'Image read successfully', 'opencode: a read picture is on the card', JSON.stringify(r2)?.slice(0, 300));

  const two = replies(byName(all, 'extra/opencode-two-calls'))[0]?.tokenUsage;
  check(two?.apiCalls?.length === 2 && two.apiCalls[0].cost === 0.01 && two.apiCalls[1].output === 9 && Math.abs((two.costUsd ?? 0) - 0.03) < 1e-9, 'opencode: each step with tokens is one API call of the reply, with its cost', JSON.stringify(two));

  // fixtures
  const p1 = byId(byName(all, 'opencode/p1-history.json'));
  check(p1.get('c6')?.toolType === 'GENERATE_IMAGE', 'opencode p1: generate_image is an image card');
  const p3 = byName(all, 'opencode/p3-history.json');
  const p3n = p3 ? tools(p3).filter((c) => c.toolType === 'SYSTEM_NOTIFICATION').map((c) => c.command) : [];
  for (const want of ['Model: sail/ds-v4.1-flash → nano-gpt/deepseek-v4.1-flash', 'Background shell · npm run dev', 'Subagent result · Explore', 'Image generation result', 'Agent: build → plan', 'Retried (attempt 2)'])
    check(p3n.includes(want), `opencode p3: notice "${want}"`, p3n.join(' | '));
  check(!p3n.some((c) => c.startsWith('Instructions updated')), 'opencode p3: the instructions notice stays hidden');

  // live events
  const ev = (t: OpenCodeTranscript, type: string, d: any) => t.apply(type, { sessionID: ID, ...d });
  {
    const t = new OpenCodeTranscript(ID);
    ev(t, 'session.execution.started', {});
    ev(t, 'session.step.started', { assistantMessageID: 'msg_a' });
    ev(t, 'session.tool.called', { assistantMessageID: 'msg_a', id: 'r1', name: 'read', input: { path: '/p/a.py', offset: 5, limit: 2 } });
    ev(t, 'session.tool.success', { assistantMessageID: 'msg_a', id: 'r1', name: 'read', content: [{ type: 'text', text: 'Read file /p/a.py, lines 5-6\n5: x = 1\n6: y = 2' }] });
    const first = t.toChatMessages(ID).flatMap((x) => x.toolCalls)[0];
    ev(t, 'session.text.delta', { assistantMessageID: 'msg_a', delta: 'Done' });
    const again = t.toChatMessages(ID).flatMap((x) => x.toolCalls)[0];
    check([first, again].every((c) => c?.output === 'x = 1\ny = 2' && c.firstLine === 5 && c.command === 'a.py (lines 5-6)'), 'opencode live: a read loses its line numbers once and stays so while the reply streams', JSON.stringify([first, again]));
  }
  {
    const t = new OpenCodeTranscript(ID);
    ev(t, 'session.synthetic', { text: '<background-result kind="image">\nfailed\n</background-result>', metadata: { source: 'generate_image', state: 'error' } });
    ev(t, 'session.model.selected', { model: { id: 'b', providerID: 'p' }, previous: { id: 'a', providerID: 'p' } });
    const calls = t.toChatMessages(ID).flatMap((x) => x.toolCalls);
    check(calls.find((c) => c.output.includes('failed'))?.status === 'FAILED', 'opencode live: a failed image job is a failed notice');
    check(calls.some((c) => c.command.includes('p/a → p/b')), 'opencode live: a model switch is a notice');
  }
  {
    // the result of a shell sent to the background lands on its card, also when a new prompt came in between
    const t = new OpenCodeTranscript(ID);
    ev(t, 'session.execution.started', {});
    ev(t, 'session.step.started', { assistantMessageID: 'msg_a' });
    ev(t, 'session.tool.called', { assistantMessageID: 'msg_a', id: 'b1', name: 'shell', input: { command: 'sleep 5 && echo hi' } });
    ev(t, 'session.tool.success', { assistantMessageID: 'msg_a', id: 'b1', name: 'shell', content: [{ type: 'text', text: 'Command moved to the background (shell ID: sh_9)' }], metadata: { shellID: 'sh_9', status: 'running' } });
    ev(t, 'session.execution.succeeded', {});
    t.addLocalPrompt('u2', 'next', []);
    // made (and cached) as an older reply before the result comes
    const before = t.toChatMessages(ID).flatMap((x) => x.toolCalls).find((c) => c.name === 'shell');
    ev(t, 'session.synthetic', { description: 'sleep 5', text: '<background-result kind="shell">\nhi\n</background-result>', metadata: { source: 'shell', shellID: 'sh_9', state: 'completed', exit: 0 } });
    const after = t.toChatMessages(ID).flatMap((x) => x.toolCalls).find((c) => c.name === 'shell');
    check(!!before?.output.includes('Still running in the background (shell sh_9)'), 'opencode live: a shell sent to the background says it still runs', before?.output);
    check(!!after?.output.includes('Ran in the background (shell sh_9)') && !!after?.output.endsWith('── Result when the shell ended ──\nExit code 0\nhi'), 'opencode live: its result reaches its card after a new prompt (the cached reply is made anew)', after?.output);
  }
}

function runChecks(all: Loaded[]) {
  console.log('\n── checks');
  claudeChecks(all);
  agyChecks(all);
  opencodeChecks(all);
  for (const l of all) {
    // a saved (finished) chat has nothing running: interrupted / invalid / failed steps end, they do not spin
    if (l.note.includes('live stream')) continue;
    const running = tools(l).filter((c) => c.status === 'RUNNING');
    check(running.length === 0, `${l.name}: no tool left RUNNING in a finished chat`, running.map((c) => `${c.name}: ${clip(c.command, 60)}`).join(' | '));
  }
  for (const l of all.filter((x) => x.host === 'agy')) {
    const zero = tools(l).filter((c) => /\(lines 0-0\)/.test(c.command));
    check(zero.length === 0, `${l.name}: no "(lines 0-0)" on file reads`, zero.map((c) => c.command).join(' | '));
    // every diff the chat shows keeps its +/- marks (the hub's unified_diff lines carry the kind in `type`)
    const diffs = tools(l).filter((c) => /^(@@|[+-] |[+-]$)/m.test(c.output) || c.toolType === 'EDIT_FILE');
    for (const c of diffs) {
      const lines = c.output.split('\n').filter((x) => x.length);
      if (!lines.length) continue;
      const signed = lines.every((x) => /^[+\- @\\]/.test(x));
      check(signed, `${l.name}: ${c.name} diff lines keep their +/- marks`, clip(c.output, 160));
    }
  }
}

// ---- main -----------------------------------------------------------------------------------------------------------

const files: string[] = [];
for (const host of ['claude', 'opencode', 'agy']) {
  const dir = path.join(FIX, host);
  if (!fs.existsSync(dir)) continue;
  for (const f of fs.readdirSync(dir).sort()) files.push(path.join(dir, f));
}
fs.mkdirSync(OUT, { recursive: true });
const loaded: Loaded[] = [];
for (const f of files) {
  try {
    const l = load(f);
    loaded.push(l);
    print(l);
    fs.writeFileSync(path.join(OUT, l.name.replace(/[\\/]/g, '__') + '.out.json'), JSON.stringify(l.messages, null, 1));
  } catch (e) {
    failures++;
    console.log(`FAIL ${path.relative(FIX, f)}: ${(e as Error).stack ?? e}`);
  }
}
// cases the app's fixtures do not cover (built here, the shape the hub sends)
const extraAgy: { name: string; steps: any[] }[] = [
  {
    name: 'extra/agy-edit-diff',
    steps: [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', user_input: { query: 'edit a file' } },
      {
        type: 'CORTEX_STEP_TYPE_CODE_ACTION',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { tool_call: { name: 'replace_file_content' } },
        code_action: {
          action_spec: { create_file: { path: { absolute_uri: 'file:///tmp/app.py' } } },
          action_result: {
            edit: {
              absolute_uri: 'file:///tmp/app.py',
              diff: {
                unified_diff: {
                  lines: [
                    { text: 'def main():', type: 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED' },
                    { text: '    print("old")', type: 'UNIFIED_DIFF_LINE_TYPE_DELETE' },
                    { text: '    print("new")', type: 'UNIFIED_DIFF_LINE_TYPE_INSERT' },
                  ],
                },
              },
            },
          },
        },
      },
      {
        type: 'CORTEX_STEP_TYPE_VIEW_FILE',
        status: 'CORTEX_STEP_STATUS_DONE',
        metadata: { tool_call: { name: 'view_file' } },
        view_file: { absolute_path_uri: 'file:///tmp/app.py', start_line: '0', end_line: 0, content: 'def main():' },
      },
    ],
  },
  {
    // two model calls (a reply that ran a tool): each call's usage and the thinking tokens (app 55185530)
    name: 'extra/agy-usage',
    steps: [
      { type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', user_input: { query: 'list' } },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        planner_response: { thinking: 'List it.', response: '' },
        metadata: { model_usage: { input_tokens: '1000', output_tokens: '40', cache_read_tokens: '500', cache_write_tokens: '100', thinking_output_tokens: '25', response_id: 'resp_1' } },
      },
      {
        type: 'CORTEX_STEP_TYPE_PLANNER_RESPONSE',
        status: 'CORTEX_STEP_STATUS_DONE',
        planner_response: { response: 'Done.' },
        metadata: { model_usage: { input_tokens: '1200', output_tokens: '10', cache_read_tokens: '900', cache_write_tokens: '0', thinking_output_tokens: '5', response_id: '' } },
      },
    ],
  },
];
for (const x of extraAgy) {
  const l = loadAgy(x.name, x.steps);
  loaded.push(l);
  print(l);
}
// Claude cases from the app's unit tests (history rows, or stream-json rows when they carry session_id)
const cPrompt = { type: 'user', uuid: 'u1', message: { role: 'user', content: [{ type: 'text', text: 'go' }] } };
const cAssistant = (uuid: string, ...uses: any[]) => ({ type: 'assistant', uuid, message: { id: `m_${uuid}`, role: 'assistant', model: 'claude-opus-5-5', content: uses } });
const cUse = (id: string, name: string, input: any = {}) => ({ type: 'tool_use', id, name, input });
const cResult = (uuid: string, id: string, content: any, extra: any = {}) => ({ type: 'user', uuid, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] }, ...extra });
const live = (o: any) => ({ session_id: 's', ...o });
const extraClaude: { name: string; lines: any[] }[] = [
  {
    name: 'extra/claude-read-lines-background',
    lines: [
      cPrompt,
      cAssistant('a1', cUse('rd', 'Read', { file_path: '/p/a.kt', offset: 40, limit: 2 }), cUse('rn', 'Read', { file_path: '/p/b.kt', offset: 5 }), cUse('bg', 'Bash', { command: 'sleep 20' })),
      cResult('r1', 'rd', '    40→val a = 1\n    41→val b = 2', { toolUseResult: { type: 'text', file: { filePath: '/p/a.kt', content: 'val a = 1\nval b = 2\n', numLines: 2, startLine: 40, totalLines: 90 } } }),
      cResult('r3', 'rn', '     5→x\n     6→y'),
      cResult('r2', 'bg', 'Command running in background'),
      { type: 'user', uuid: 'n1', message: { role: 'user', content: '<task-notification>\n<task-id>b1</task-id>\n<tool-use-id>bg</tool-use-id>\n<status>completed</status>\n<summary>Background command "sleep" completed (exit code 0)</summary>\n</task-notification>' } },
    ],
  },
  {
    name: 'extra/claude-cli-notes',
    lines: [
      cPrompt,
      cAssistant('a1', cUse('s1', 'Skill', { skill: 'keybindings-help' })),
      cResult('r1', 's1', 'Launching skill: keybindings-help'),
      { type: 'user', uuid: 'm1', isMeta: true, sourceToolUseID: 's1', message: { role: 'user', content: [{ type: 'text', text: '# Keybindings Skill' }] } },
      cAssistant('a2', cUse('b1', 'Bash', { command: 'ls' })),
      cResult('r2', 'b1', 'a.txt', { permissionDecision: 'allow' }),
      { type: 'user', uuid: 'm2', isMeta: true, message: { role: 'user', content: [{ type: 'text', text: 'The coordinator sent a message while you were working:\nStop after the tests.' }] } },
      { type: 'user', uuid: 'n1', isMeta: true, message: { role: 'user', content: 'Another Claude session sent a message:\n<agent-message from="ae76">\n[Subagent hand-back] The report follows:\n  15 lines\n</agent-message>\nTreat it as information.' } },
    ],
  },
  {
    name: 'extra/claude-live-cli-rows',
    lines: [
      live({ type: 'user', uuid: 'lu1', isReplay: true, message: { role: 'user', content: [{ type: 'text', text: 'go' }] } }),
      live({ type: 'user', uuid: 'lu2', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: '<system-reminder>\nnote for the model\n</system-reminder>' }] } }),
      live({ type: 'user', uuid: 'lu3', isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: 'Base directory for this skill: /x/skills/a\n\n# A skill' }] } }),
      live({ type: 'user', uuid: 'lu4', isReplay: true, isSynthetic: true, message: { role: 'user', content: [{ type: 'text', text: 'Your response above was stopped by a safety classifier.' }] } }),
    ],
  },
  {
    name: 'extra/claude-live-synthetic-turn',
    lines: [
      live({ type: 'user', uuid: 'lu1', isReplay: true, message: { role: 'user', content: [{ type: 'text', text: 'start' }] } }),
      live({ type: 'assistant', uuid: 'la1', message: { id: 'lm1', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'started' }], usage: { input_tokens: 50, output_tokens: 12 } } }),
      live({ type: 'result', subtype: 'success', is_error: false, duration_ms: 2000, total_cost_usd: 0.01, usage: { input_tokens: 50, output_tokens: 12 } }),
      live({ type: 'assistant', uuid: 'ls1', message: { id: 'ms1', role: 'assistant', model: '<synthetic>', content: [{ type: 'text', text: 'Set model to Opus' }] } }),
      live({ type: 'assistant', uuid: 'la2', request_id: 'req_live', message: { id: 'lm2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'finished' }], usage: { input_tokens: 60, output_tokens: 20 } } }),
      live({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1500, total_cost_usd: 0.03, usage: { input_tokens: 60, output_tokens: 20 } }),
    ],
  },
  {
    // VS Code only: a background agent (isAsync), its peer hand-back after the turn's result, then its notification
    name: 'extra/claude-live-background-agent',
    lines: [
      live({ type: 'user', uuid: 'lu1', isReplay: true, message: { role: 'user', content: [{ type: 'text', text: 'explore in the background' }] } }),
      live({ type: 'assistant', uuid: 'la1', message: { id: 'lm1', role: 'assistant', model: 'claude-opus-5-5', content: [cUse('ag1', 'Agent', { description: 'Explore', prompt: 'look', run_in_background: true })], usage: { input_tokens: 10, output_tokens: 5 } } }),
      live({ type: 'user', uuid: 'lu2', message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'ag1', content: 'Async agent launched successfully.\nagentId: a58c' }] }, tool_use_result: { isAsync: true, status: 'async_launched', agentId: 'a58c' } }),
      live({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1000, total_cost_usd: 0.01, usage: { input_tokens: 10, output_tokens: 5 } }),
      live({ type: 'user', uuid: 'lu3', origin: { kind: 'peer', from: 'a58c', handback: true, handbackReportText: '[harness: safety banner]\n- notes.py: 30' }, message: { role: 'user', content: '<agent-message from="a58c">\n[Subagent hand-back] The report follows:\n  - notes.py: 30\n</agent-message>' } }),
      live({ type: 'user', uuid: 'lu4', message: { role: 'user', content: '<task-notification>\n<task-id>a58c</task-id>\n<tool-use-id>ag1</tool-use-id>\n<status>completed</status>\n<summary>Agent "Explore" completed</summary>\n<usage><subagent_tokens>19690</subagent_tokens><tool_uses>4</tool_uses><duration_ms>13198</duration_ms></usage>\n</task-notification>' } }),
      live({ type: 'assistant', uuid: 'la2', message: { id: 'lm2', role: 'assistant', model: 'claude-opus-5-5', content: [{ type: 'text', text: 'Got the report.' }], usage: { input_tokens: 20, output_tokens: 8 } } }),
      live({ type: 'result', subtype: 'success', is_error: false, duration_ms: 900, total_cost_usd: 0.02, usage: { input_tokens: 20, output_tokens: 8 } }),
    ],
  },
];
for (const x of extraClaude) {
  const l = loadClaude(x.name, x.lines.map((o) => JSON.stringify(o)).join('\n'));
  loaded.push(l);
  print(l);
}
// OpenCode cases from the app's unit tests (stored messages)
const oUser = (id: string, created: number, text = 'go') => ({ id, type: 'user', time: { created }, text });
const oTool = (id: string, name: string, status: string, input: any, content: any[], metadata: any, time: any = { created: 1000, ran: 1010, completed: 1500 }) => ({
  type: 'tool',
  id,
  name,
  state: { status, input, content, metadata },
  time,
});
const oText = (text: string) => ({ type: 'text', text });
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
const PATCH = 'Index: a.py\n===\n--- a.py\n+++ a.py\n@@ -1,2 +1,2 @@\n keep\n-x = 1\n+x = 2\n';
const extraOpenCode: { name: string; items: any[] }[] = [
  {
    name: 'extra/opencode-notices',
    items: [
      oUser('msg_u1', 2000),
      { id: 'msg_a1', type: 'assistant', time: { created: 2001, completed: 2700 }, tokens: { input: 10, output: 4, reasoning: 7, cache: { read: 0, write: 0 } }, content: [oTool('sa1', 'subagent', 'completed', { description: 'Explore' }, [], { sessionID: 'ses_child', status: 'running' })] },
      { id: 'msg_syn1', type: 'synthetic', time: { created: 3000 }, description: 'npm run dev', metadata: { source: 'shell', shellID: 'sh_1', state: 'completed', signal: 'SIGTERM' }, text: '<background-result kind="shell" id="sh_1" state="completed">\nready\n</background-result>' },
      { id: 'msg_syn2', type: 'synthetic', time: { created: 3100 }, metadata: { source: 'subagent', childID: 'ses_child', agent: 'Explore', state: 'completed' }, text: '<background-result kind="subagent">\nreport\n</background-result>' },
      { id: 'msg_sys', type: 'system', time: { created: 3200 }, metadata: { notice: 'instructions' }, text: 'date', description: 'Instructions updated' },
      { id: 'msg_as', type: 'agent-switched', time: { created: 3300 }, agent: 'plan', previous: 'build' },
      oUser('msg_u2', 4000, 'again'),
      { id: 'msg_a2', type: 'assistant', time: { created: 4001, completed: 4500 }, retry: { attempt: 2, error: { message: 'Connection lost' } }, content: [oText('ok')] },
    ],
  },
  {
    name: 'extra/opencode-background',
    items: [
      oUser('msg_u1', 2000),
      {
        id: 'msg_a1',
        type: 'assistant',
        time: { created: 2001, completed: 9000 },
        content: [
          oTool('b1', 'shell', 'completed', { command: 'sleep 20 && echo done-bg' }, [oText('Command moved to the background (shell ID: sh_7)\nPID: 1\nYou will be notified automatically when the command finishes.')], { shellID: 'sh_7', status: 'running' }, { created: 2100, ran: 5600, completed: 5700 }),
          oTool('sk1', 'skill', 'completed', { id: 'image-forensics' }, [oText('<skill_content name="image-forensics">\n# Skill: image-forensics\nUse it.\n</skill_content>')], undefined, {}),
          oTool('sa1', 'subagent', 'completed', { description: 'Count lines' }, [oText('The subagent is working in the background (sessionID: ses_child1). You will receive a message.\nDO NOT sleep, poll, proactively check on its progress.')], { sessionID: 'ses_child1', status: 'running' }, {}),
        ],
      },
      { id: 'msg_syn1', type: 'synthetic', time: { created: 30000 }, description: 'sleep 20', metadata: { source: 'shell', shellID: 'sh_7', state: 'completed', exit: 0 }, text: '<background-result kind="shell" id="sh_7" state="completed">\ndone-bg\n</background-result>' },
    ],
  },
  {
    name: 'extra/opencode-read',
    items: [
      oUser('msg_u1', 2000),
      {
        id: 'msg_a1',
        type: 'assistant',
        time: { created: 2001, completed: 9000 },
        tokens: { input: 10, output: 4, reasoning: 0, cache: { read: 0, write: 0 } },
        content: [
          oTool('r1', 'read', 'completed', { path: '/p/a.py', offset: 5, limit: 2 }, [oText('Read file /p/a.py, lines 5-6\n5: x = 1\n6: y = 2\n[Output truncated. Continue reading with offset: 7]')], undefined, {}),
          oTool('sa1', 'subagent', 'completed', { description: 'Count' }, [], { sessionID: 'ses_c', status: 'running' }, {}),
        ],
      },
      { id: 'msg_syn', type: 'synthetic', time: { created: 9500 }, metadata: { source: 'subagent', childID: 'ses_c', agent: 'Explore', state: 'completed' }, text: '<background-result kind="subagent">\nnotes.py: 30\n</background-result>' },
    ],
  },
  {
    name: 'extra/opencode-meta',
    items: [
      oUser('msg_u1', 1000),
      {
        id: 'msg_a1',
        type: 'assistant',
        time: { created: 1001, completed: 2000 },
        content: [
          oTool('s1', 'shell', 'completed', { command: 'sleep 9' }, [oText('Exit code: 143 (SIGTERM)')], { status: 'completed', signal: 'SIGTERM' }),
          oTool('s2', 'shell', 'completed', { command: 'serve' }, [], { status: 'running', shellID: 'sh_abc', truncated: false }),
          oTool('x1', 'execute', 'completed', { code: 'x' }, [oText('Error: boom')], { toolCalls: [{ tool: 'read', status: 'completed' }, { tool: 'jarvis.update', status: 'error' }], error: true }),
          oTool('r1', 'read', 'completed', { filePath: '/tmp/a.html' }, [oText('1: <html>')], { truncated: true, outputPath: '/data/tool-output/tool_1' }),
          oTool('e1', 'edit', 'completed', { path: '/tmp/a.py' }, [oText('Edited a.py (1 replacement)')], { files: [{ file: 'a.py', patch: PATCH }] }),
          oTool('e2', 'apply_patch', 'completed', { patchText: 'x' }, [oText('ok')], { files: [{ file: 'a.py', patch: PATCH }, { file: 'b.py', patch: '@@ -1 +1 @@\n-b\n+c\n' }] }),
          oTool('w1', 'write', 'completed', { path: '/tmp/S.md', content: '# S\nline\n' }, [oText('Created file successfully: S.md')], {}),
          oTool('r2', 'read', 'completed', { filePath: '/tmp/a.png' }, [oText('Image read successfully'), { type: 'file', uri: `data:image/png;base64,${PNG}`, mime: 'image/png', name: '/tmp/a.png' }], { truncated: false }),
        ],
      },
    ],
  },
  {
    name: 'extra/opencode-two-calls',
    items: [
      oUser('msg_u1', 1000),
      { id: 'msg_a1', type: 'assistant', time: { created: 1001, completed: 1400 }, tokens: { input: 100, output: 5, reasoning: 0, cache: { read: 0, write: 0 } }, cost: 0.01, content: [oTool('l1', 'list', 'completed', { path: '/p' }, [oText('a.py')], undefined, {})] },
      { id: 'msg_a2', type: 'assistant', time: { created: 1401, completed: 2000 }, tokens: { input: 20, output: 6, reasoning: 3, cache: { read: 100, write: 0 } }, cost: 0.02, content: [oText('Done.')] },
    ],
  },
];
for (const x of extraOpenCode) {
  const l = loadOpenCode(x.name, x.items);
  loaded.push(l);
  print(l);
}
runChecks(loaded);
{
  const l = loaded.find((x) => x.name === 'extra/agy-edit-diff')!;
  const edit = tools(l).find((c) => c.output.includes('print('));
  check(!!edit && edit.output.split('\n').join('|') === ' def main():|-    print("old")|+    print("new")', 'extra/agy-edit-diff: edit diff is signed', clip(edit?.output));
}
{
  const u = loaded.find((x) => x.name === 'extra/agy-usage')?.messages.find((m) => m.role === 'ASSISTANT')?.tokenUsage;
  const c = u?.apiCalls ?? [];
  check(u?.reasoningTokens === 30 && c.length === 2 && c[0].input === 1000 && c[0].cacheWrite === 100 && c[0].requestId === 'resp_1' && c[1].requestId === null && c[1].output === 10, 'extra/agy-usage: each model call of the reply and the thinking tokens', JSON.stringify(u));
}
{
  // Antigravity: steps the live stream (PROD_UI) sent without their detail. Their cards say so; opening one reads
  // that step in full (askFullStep / applyFullStep, app TrajectoryEngine.kt)
  const at = (sec: number) => ({ seconds: String(sec), nanos: 5 });
  const diffLines = { lines: [{ text: 'a = 1', type: 'UNIFIED_DIFF_LINE_TYPE_DELETE' }, { text: 'a = 2', type: 'UNIFIED_DIFF_LINE_TYPE_INSERT' }] };
  const edit = (withDiff: boolean) => ({
    type: 'CORTEX_STEP_TYPE_CODE_ACTION',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { created_at: at(100) },
    code_action: { action_spec: { create_file: { path: { absolute_uri: 'file:///tmp/a.py' } } }, action_result: { edit: { absolute_uri: 'file:///tmp/a.py', ...(withDiff ? { diff: { unified_diff: diffLines } } : {}) } } },
  });
  const read = (content: string) => ({
    type: 'CORTEX_STEP_TYPE_VIEW_FILE',
    status: 'CORTEX_STEP_STATUS_DONE',
    metadata: { created_at: at(101) },
    view_file: { absolute_path_uri: 'file:///tmp/b.py', content },
  });
  const steps = [{ type: 'CORTEX_STEP_TYPE_USER_INPUT', status: 'CORTEX_STEP_STATUS_DONE', user_input: { query: 'edit' } }, edit(false), read('')];
  const e = new TrajectoryEngine();
  e.reset(ID, true);
  e.ingestAgentStateUpdate({ conversation_id: ID, status: 'CASCADE_RUN_STATUS_IDLE', fully_idle: true, main_trajectory_update: { steps_update: { steps, total_length: steps.length } } });
  const cards = () => new Map(e.toChatMessages(ID).flatMap((m) => m.toolCalls).map((c) => [c.id, c]));
  const before = cards();
  check(before.get('1')?.detailPending === true && before.get('2')?.detailPending === true, 'agy slim: an edit without its diff and a read without its text say their detail is still to come', JSON.stringify([...before.values()].map((c) => [c.id, c.detailPending])));
  check(e.askFullStep(1) && !e.askFullStep(1), 'agy slim: a step is asked for once');
  check(!e.askFullStep(0), 'agy slim: a step the stream sent whole is never asked for');
  // the hub sends the reply's first step and the one at the index; only the very same step (kind + time) is used
  e.applyFullStep(1, [{ ...edit(true), metadata: { created_at: at(999) } }, edit(true)]);
  const after = cards().get('1');
  check(after?.detailPending !== true && /a = 2/.test(after?.output ?? ''), "agy slim: the full copy's diff shows on the card", JSON.stringify(after));
  // a read whose full copy has nothing more: the card stops waiting
  check(e.askFullStep(2), 'agy slim: the read is asked for');
  e.applyFullStep(2, [read('')]);
  check(cards().get('2')?.detailPending !== true, 'agy slim: a full copy with nothing more ends the wait');
  // a failed read is asked again when the card is opened again
  const e2 = new TrajectoryEngine();
  e2.reset(ID, true);
  e2.ingestAgentStateUpdate({ conversation_id: ID, status: 'CASCADE_RUN_STATUS_IDLE', fully_idle: true, main_trajectory_update: { steps_update: { steps, total_length: steps.length } } });
  e2.toChatMessages(ID);
  e2.askFullStep(2);
  e2.forgetFullStepAsk(2);
  check(e2.askFullStep(2), 'agy slim: after a failed read the card asks again');
}
{
  // Antigravity compactions: a checkpoint is a summary row where it happened, the live stream leaves its data out
  const step = (type: string, extra: any) => ({ type: `CORTEX_STEP_TYPE_${type}`, status: 'CORTEX_STEP_STATUS_DONE', ...extra });
  const steps = [
    step('USER_INPUT', { user_input: { query: 'go' } }),
    step('PLANNER_RESPONSE', { planner_response: { response: 'Before.' } }),
    step('CHECKPOINT', { checkpoint: {} }),
    step('CHECKPOINT', { checkpoint: { intent_only: true, user_intent: 'x' } }),
    step('PLANNER_RESPONSE', { planner_response: { response: 'After.' } }),
  ];
  const e = new TrajectoryEngine();
  e.reset(ID, true);
  e.ingestAgentStateUpdate({ conversation_id: ID, status: 'CASCADE_RUN_STATUS_IDLE', fully_idle: true, main_trajectory_update: { steps_update: { steps, total_length: steps.length } } });
  const rows = () => e.toChatMessages(ID).map((m) => `${m.role}:${m.content.slice(0, 20)}`);
  check(JSON.stringify(rows()) === JSON.stringify(['USER:go', 'ASSISTANT:Before.', 'SUMMARY:', 'ASSISTANT:After.']), 'agy compaction: the checkpoint is a summary row between the parts of the reply; an intent-only one is hidden', JSON.stringify(rows()));
  check(e.takeLiveCheckpoints() === 0, "agy compaction: checkpoints of the chat's history are not new compactions");
  check(JSON.stringify(e.takeCheckpointsToLoad()) === '[2]' && e.takeCheckpointsToLoad().length === 0, "agy compaction: each checkpoint's data is read once");
  const msgs = e.toChatMessages(ID);
  check(msgs[1].tokenUsage == null, 'agy compaction: the part before the checkpoint carries no usage');
  e.applyCheckpointDetails(2, { checkpoint_index: 1, session_summary: '<summary>The work so far.</summary>', included_step_index_start: 0, included_step_index_end: 2 });
  const row = e.toChatMessages(ID).find((m) => m.role === 'SUMMARY');
  check(row?.id === `checkpoint_${ID}_2` && row.content === 'The work so far.' && row.rawContent === '#2 · 2 steps summarized', 'agy compaction: its data fills the row (summary without the tags, caption)', JSON.stringify(row));
  // a live one (a later frame) counts
  e.ingestAgentStateUpdate({ conversation_id: ID, status: 'CASCADE_RUN_STATUS_RUNNING', main_trajectory_update: { steps_update: { steps: [step('CHECKPOINT', { checkpoint: {} })], indices: [5], total_length: 6 } } });
  check(e.takeLiveCheckpoints() === 1, 'agy compaction: a checkpoint that arrives live counts as a new compaction');
}
{
  // where the hidden context goes on a message (the app's HiddenPlacement)
  const fake = (agent: string, cmds: { command: string; kind?: any }[], own?: (t: string) => any) => ({ commands: () => cmds, ...(own ? { hiddenPlacement: own } : {}) }) as any;
  const claude = fake('CLAUDE', [{ command: '/compact', kind: 'command' }, { command: '/review', kind: 'skill' }]);
  const codex = fake('CODEX', [{ command: '/compact', kind: 'command' }, { command: '/doc', kind: 'skill' }]);
  check(hiddenPlacement(claude, 'CLAUDE', 'fix the bug') === 'front', 'placement: a normal message gets the context in front');
  check(hiddenPlacement(claude, 'CLAUDE', '/compact') === 'hold' && hiddenPlacement(claude, 'CLAUDE', '/review this') === 'hold', "placement: Claude's own command or skill holds the context for the next message");
  check(hiddenPlacement(codex, 'CODEX', '/compact') === 'hold' && hiddenPlacement(codex, 'CODEX', '/doc it') === 'after', 'placement: Codex holds it only for a command (a skill takes the text along)');
  check(hiddenPlacement(claude, 'CLAUDE', '/tmp/a.txt is broken') === 'front', 'placement: a path is not a command (context in front, as in the app)');
  check(hiddenPlacement(claude, 'CLAUDE', '/unknown thing') === 'after', 'placement: an unknown "/name" keeps the context after it');
  check(hiddenPlacement(fake('AGY', [], () => 'hold'), 'AGY', '/compact') === 'hold', "placement: Antigravity's backend decides for its commands");
  check(hiddenPlacement(claude, 'CLAUDE', '/playground a game', ['/playground']) === 'front', "placement: AntiGem's own commands (expanded to text) get the context in front");
}
{
  // global context: sent on a new chat, not again while unchanged, again after the chat was compacted
  const store = new Map<string, unknown>();
  const st = new HostSettings({ get: <T>(k: string) => store.get(k) as T | undefined, set: (k: string, v: unknown) => void store.set(k, v) });
  const has = (t: string) => t.includes('AntiGem app context');
  check(has(st.wrap('hi', true, 'c1', 'CLAUDE', 'front', 0)), 'context: a new chat gets it');
  check(!has(st.wrap('more', false, 'c1', 'CLAUDE', 'front', 0)), 'context: not again while unchanged');
  check(!has(st.wrap('/compact', false, 'c1', 'CLAUDE', 'hold', 0)), 'context: a lone command holds it');
  const after = st.wrap('next', false, 'c1', 'CLAUDE', 'front', 1);
  check(has(after) && after.includes('Follow it from now on in this chat'), 'context: after a compaction it goes again', clip(after, 200));
  check(!has(st.wrap('again', false, 'c1', 'CLAUDE', 'front', 1)), 'context: and not a third time');
}
console.log(`\n${failures ? `${failures} check(s) FAILED` : 'all checks passed'} · ${loaded.length} fixture(s) · output in ${path.relative(ROOT, OUT)}/`);
process.exit(failures ? 1 : 0);
