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
import { ClaudeTranscript } from '../src/core/claude/ClaudeTranscript';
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

function runChecks(all: Loaded[]) {
  console.log('\n── checks');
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
runChecks(loaded);
{
  const l = loaded.find((x) => x.name === 'extra/agy-edit-diff')!;
  const edit = tools(l).find((c) => c.output.includes('print('));
  check(!!edit && edit.output.split('\n').join('|') === ' def main():|-    print("old")|+    print("new")', 'extra/agy-edit-diff: edit diff is signed', clip(edit?.output));
}
console.log(`\n${failures ? `${failures} check(s) FAILED` : 'all checks passed'} · ${loaded.length} fixture(s) · output in ${path.relative(ROOT, OUT)}/`);
process.exit(failures ? 1 : 0);
