# Progress

Updated after every step. Newest entries on top in the log. Plan: [00-README.md](00-README.md), phases:
[06-phases.md](06-phases.md).

## Phases

| Phase | State | Notes |
|---|---|---|
| 0 · Fixes the user hit (subagents, usage/context, sign-in, Antigravity diff bugs) | done | VSIX not installed yet |
| 1 · One bridge | not started | Android rules in 01 |
| 2 · Chat: Claude | not started | |
| 3 · Chat: OpenCode + Antigravity | not started | |
| 4 · Chat: rest of the screen | not started | |
| 5 · Themes, wallpapers, agent chooser | not started | default theme unchanged |
| 6 · Per-agent features | not started | |
| 7 · Pets | not started | |
| 8 · Teams replaces Crew | not started | |
| 9 · DeepSeek Harness | not started | |
| 10 · Finishing | not started | |

## Phase 0 checklist

- [x] Fixture harness (`dev/fixtures/`, `dev/test-fixtures.ts`): the app's 11 fixtures + built-in extra cases, 16 checks
- [x] Claude subagent running state: card ended (task notification / TaskStop / Stop) wins for background ones too, a foreground one only runs inside its turn, an idle live process no longer keeps rows "running", rows recompute on `task_notification` / `background_tasks_changed`, the subagent's own view no longer overrides with the bridge's guess. Live-tested: TaskStop → card TERMINATED, row idle at once
- [x] Claude context refreshed every minute while a turn runs (usage refresh + "Updated … ago" already existed). Live-tested
- [x] Sign in from the chat: Claude's sign-in dialog (port of ClaudeLoginDialog: account kind, waiting, code), Antigravity / Codex start in place and the card shows "Finish signing in in your browser" with Open / Cancel; no trip to Settings. `AgentStatus.signIn` carries the progress. Mock-tested (`?mock&empty&signedout=CLAUDE|AGY`); not tested against a real sign-out (would sign the user's account out)
- [x] Antigravity: signed diffs (`signedDiff`), INVALID → failed with the reason, INTERRUPTED → stopped, no "(lines 0-0)" (CLEARED stays "done" on purpose)

## Working rules (user, 2026-12-05)

- Commit each step (no push), with the line `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. VS Code work on branch `app-parity` of antigem-vscode; bridge
  work on the antiGem repo's current branch (`standalone`).
- Test the VS Code side as we go (dev server on test ports 1254/1255/1256). **Phone testing at the end**, after all
  VS Code phases: then run the Android checklist of 01 (debug build, never release).
- Windows / macOS: no machine here; port the fixes that already work in the VS Code copy and check by reading the code
  plus a compile for each target.
- Helper agents: at most 2 at a time.

## Waiting on the user

- Phone test of the shared bridge (after the VS Code phases).

## Open issues found while working

- `dev/test-claude.ts(64,41)` has a type error from before this work (TS2366); `tsc -p tsconfig.json` reports it. Not
  touched.

## Log

- 2026-12-05 · Phase 0 done: subagent state, context refresh, sign-in in the chat. Live test `dev/test-claude-live-state.ts` all pass.
- 2026-12-05 · Phase 0: fixture harness + Antigravity fixes; `node dist/test-fixtures.js` all 16 checks pass.
- 2026-12-05 · Study done, plan written (00–06), decisions recorded in 00-README. Nothing built yet.
