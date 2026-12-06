# 03 · Agents: the three reported bugs, per-agent features, DeepSeek Harness

## A. Bugs the user reported

### A1. Claude subagent shows "running" after it was stopped or killed

**Cause.** Three layers each guess, and none of them reads the end signal of a background subagent:

- Bridge (fork, `bridge/pkg/claude/subagents.go`): `running` = no `finished` in `agent-<id>.meta.json` **and** the
  transcript changed in the last **15 min**. Claude Code never writes `finished` for a subagent that was stopped,
  killed, or whose process died. The app's bridge adds "the chat's CLI is still alive" (`subagentRunning`, 10 min);
  the fork has no such check.
- Host (`src/core/claude/ClaudeBackend.ts` `subagentCanRun`, ~line 1241): a **foreground** subagent whose Agent call
  has a result is done (good). For anything else it returns `true` while `s.processLive || s.transcript.isTurnActive`.
  The Claude process stays alive **between turns** (stream-json), so:
  - a **background** subagent stopped with TaskStop, or killed, keeps showing running while the chat's process lives;
  - a **foreground** subagent cut by Stop gets no tool result, so it also stays "running" while the process lives.
- The transcript already knows the truth: `ClaudeTranscript.ts` reads `<task-notification>` status
  (`completed|failed|killed|stopped`, ~line 963) and `background_tasks_changed` (~line 745). That knowledge is not used by
  `subagentCanRun`.

**Fix.**
1. `subagentCanRun` decides in this order:
   - its Agent call ended (`toolStatus(tool_use_id)` not RUNNING/PENDING_APPROVAL), for **background ones too**: a
     task notification or TaskStop result ends it → not running;
   - foreground subagent and the chat's turn is not active → not running (a foreground subagent only lives inside a turn);
   - background subagent: running only while the process lives **and** the task is still in the live
     `background_tasks` set (when that set is known);
   - a chat run by another program: keep the 2-minute "still being written" rule.
2. Bridge (after 01-one-bridge.md): use the app bridge's rule (parent CLI alive) plus the fork's `background`/`tool_use_id`
   fields.
3. A Stop on the chat ends all its foreground subagents at once in the drawer (no wait for the next list).
4. Test: start a background Agent, TaskStop it; start a foreground Agent, press Stop; kill the process. All three rows
   leave "running" within one refresh.

### A2. Context size and usage limits frozen during a long turn

**Cause.** Claude: `ClaudeSession.refreshContextUsage()` runs only on `result` (turn end), `system/init` and
`bridge_state attached`. Usage limits: only the live `rate_limit_event` and the after-turn refresh. A single turn that
runs commands for hours shows the numbers of the previous turn until the user clicks a chip. (The app does the same:
`ClaudeChatBackend.refreshContextUsage()` on `result`, `refreshUsage` from `onTurnFinished`, so this is new for both.)

Other agents are already better: Antigravity reloads its quota every 3 min while a chat works
(`AgyBackend.ts` ~line 927); Codex gets live `thread/tokenUsage/updated` and `account/rateLimits/updated`;
OpenCode's context comes from the live transcript.

**Found while fixing (2026-12-05):** the usage limits were already refreshed while a Claude turn runs (every ~4 min,
`ClaudeBackend` countdown timer, with "Updated … ago" in the usage popover). The gap was only the **context** chip.

**Fix (done in Phase 0).** The same minute timer asks the live process for its context (`refreshContextUsage`,
a control request that works mid-turn) for every chat on screen whose turn runs. Checked live
(`dev/test-claude-live-state.ts`): read mid-turn in ~0.3 s, refreshed by the timer ~60 s into a 70 s command.
Not done: an estimate from each model call's `usage` (the exact refresh is enough and keeps the popover's
categories consistent).

### A3. "Sign in" in the chat sends the user to Settings

**Cause.** `webview/src/state/agentSetup.ts` `signInAgent()` always calls `openSetupPage(agent)` first. For Claude it
then sends nothing (the subscription/Console choice is on the settings page), so the user presses Sign in twice. For
Antigravity and Codex it starts the sign-in but still navigates away from the chat.

**Fix: sign in where the button is.**
- The chat's sign-in card (`Feed.tsx` ~line 422) and the banner (`ConnectionBanner.tsx`) get the whole flow inline:
  - Claude: two buttons, **Claude subscription** / **Anthropic Console** → `claude.signin` with the method → "Finish in
    your browser…" with **Paste code** field (the bridge's `manual_url` path) and **Cancel**;
  - Antigravity / Codex: start at once → "Finish in your browser…" + Cancel;
  - OpenCode: has no sign-in of its own → its button opens the provider key form (that one stays a settings page).
- Success: the card goes away and the queued message (if any) is sent. Failure: the error stays on the card with Try again.
- Settings → Account & CLI keeps its own sign-in for account switching; it is no longer the only way in.

## B. Per-agent features the app has and VS Code lacks

| Agent | App feature (commit) | VS Code now | Port |
|---|---|---|---|
| Antigravity | `/compact` really compacts, Context Memory row, `/context`, chips for permission preset / thinking level / context fullness, hub slash menu (4048600b, 2026-11-29) | missing (`src/core/agy` has no compact) | host `AgyBackend` + chips in `ControlsStrip.tsx`; M |
| Antigravity | WebSocket transport to the hub (user switch, off by default; future agy may drop gRPC) | missing (gRPC over h2c only) | host transport behind a setting, same messages; M–L |
| Antigravity | old-agy warning (b15effa9), cloud-account switch fixes (7f00285a, 9a502dad, a2f76b88) | partly | host + bridge (comes with 01); S |
| Antigravity | per-model-call usage in reply details (55185530), lazy step diffs (`/api/agy/step`) | missing | see 02-chat.md |
| Codex | custom OpenAI-compatible providers (60378082) and the "official Codex client identity" switch for them (f3908998) | missing | bridge `codex/providers.go` (comes with 01) + settings page; M |
| OpenCode | model variants and effort levels (5df7a4f5) | missing | host model sheet + effort chip; M |
| Claude, OpenCode | provider chips to switch third-party provider in the chat (adbf8a78) | missing | `ControlsStrip.tsx`; S |
| Claude | rename / share / delete for subagent chats (b12573b2) | missing | drawer menu + bridge routes (01); S |
| All | chat backups (6cc2d3fe) | missing | host export/import of each agent's chats; M |
| All | `@` mentions insert the project-relative path, only after a space or at the start (32ae93ae, e332acfa) | check | `InputBar.tsx`; S |
| All | the user's own agent on/off switches for skills / MCP / plugins (2026-11-25) | check | settings pages; S–M |

## C. DeepSeek Harness (dsh) as the fifth agent

The app added dsh on 2026-12-04 (`docs/dsh/`): bridge `pkg/dsh` (~6 100 Go lines: install, JSON-RPC runtime,
sessions on disk with zstd logs, providers, companion plugin with approval modes) and the app side
(~8 100 Kotlin lines: `data/agent/dsh/DshChatBackend.kt`, `DshTranscript.kt`, `DshSettings.kt`, `ui/dsh/*` pages for
providers, MCP, plugins).

dsh is a Node CLI, so it fits a PC better than a phone. Plan:
1. Bridge (after 01): desktop install path. The pinned version stays; the Android patches (28 places mention Termux or
   `GOOS`) only apply on Android. On a PC: use `--dsh-bin` when the user has `dsh` installed, otherwise install the
   pinned version with pnpm into `~/.local/share/dsh` (needs Node on the PC; say so plainly in the setup card).
2. Host: `src/core/dsh/` as an `AgentBackend` (`DshBackend.ts`, `DshTranscript.ts` ported from `DshTranscript.kt`,
   `DshSettings.ts` pages: Install & server, Providers incl. custom OpenAI-compatible ones, MCP, Plugins, approval mode).
3. Webview: agent colour, icon, chooser entry (see 05), settings search tags if search is ported.
   Controls strip like the phone's dsh strip, **including the Browser chip** (dsh's own web page, as the phone's
   dsh browser dialog; the user asked for it 2026-12-06, same card as Antigravity's: Open in your browser / Copy the
   link). Chooser badge "DS" with a one-line short name (e.g. "DeepSeek"), like "Claude" for Claude Code.
4. Test against the same chats on the phone (history paging by `seq`, Stop, questions, approvals; desktop dsh does have
   a sandbox, so approvals happen more often than on the phone).

Effort: L. Do it after the shared bridge and the chat parity, because it reuses both.
