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

function runChecks(all: Loaded[]) {
  console.log('\n── checks');
  claudeChecks(all);
  agyChecks(all);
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
runChecks(loaded);
{
  const l = loaded.find((x) => x.name === 'extra/agy-edit-diff')!;
  const edit = tools(l).find((c) => c.output.includes('print('));
  check(!!edit && edit.output.split('\n').join('|') === ' def main():|-    print("old")|+    print("new")', 'extra/agy-edit-diff: edit diff is signed', clip(edit?.output));
}
console.log(`\n${failures ? `${failures} check(s) FAILED` : 'all checks passed'} · ${loaded.length} fixture(s) · output in ${path.relative(ROOT, OUT)}/`);
process.exit(failures ? 1 : 0);
