# 02 · Chat screen parity

The app's chat changed most on 2026-12-01 (~79 commits): tool cards now show what the agent really did. This file
lists what VS Code must take over, in two layers:

- **Mappers** (host, `src/core/<agent>/*Transcript.ts`): turn each agent's events/transcripts into `ChatMessage` /
  `ToolCall`. Ported from the app's Kotlin mappers; most of the work is here.
- **Webview** (`webview/src/components/*`): draws the new fields.

Short paths: **K** = the app's mapper (`ClaudeTranscript.kt`, `OpenCodeTranscript.kt`, …), **T** = the VS Code one.

## 1. Shared model fields (`shared/model.ts`) first

- `ToolCall`: `images`, `createdFile`, `permission`, `filePath` (full path), `firstLine` (first line number of a
  read). Subagent link: reuse `subagentConversationId` (VS Code's id format stays).
- `TokenUsage`: `reasoningTokens`, `stopReason`, `requestIds`, `permissionMode` (of that prompt), `apiCalls[]`
  (`input, output, cacheRead, cacheWrite, requestId, cost`).
- A TS port of `domain/chat/NumberedLines.kt` (strip `cat -n` style numbers, keep the first line number).

## 2. Claude mapper (`src/core/claude/ClaudeTranscript.ts`)

| # | Change (app K line) | VS Code now | Effort |
|---|---|---|---|
| 1 | Task notifications and subagent reports become **system cards** (K:476-485, `addSystemCard` :776, `systemCardText` :988: unescape XML, hide summary/tool-use-id/note, usage as one line) | partial: updates the starting card, then opens a new turn with an italic note (T:620, :932) | M |
| 2 | Background result also **on the card that started it** (`backgroundResult` K:781, :945) | partial: `finishBackgroundTool` sets status, output only when empty (T:964) | S |
| 3 | **One footer per reply**: a reply the CLI starts by itself continues the last turn (`resumeOrBeginTurn` K:577, `plusUsage` :1174) | missing, VS Code starts a new turn (T:952) | M |
| 4 | CLI-written rows (`isMeta`/`isSynthetic`): skill instructions under their Skill card; system-reminder / image-original / base-directory rows dropped; the rest as a system card (`addCliText` K:475, :498, :802) | missing: isMeta ignored (T:637), a live isSynthetic row shows as a user bubble | M |
| 5 | Real Bash **exit code**, none for other tools, `<tool_use_error>` tags stripped (K:718, :741-746) | missing: `isError ? 1 : 0` (T:893) | S |
| 6 | **Tool-result pictures** (`resultImages` K:1205, `localImage` fallback for a Read :1253) | missing: always "[image]" (T:1191) | S–M |
| 7 | `createdFile` for Write "create" (K:720) | missing | S |
| 8 | **Permission line in words**; a call simply allowed by the mode shows none (`permissionText` K:1144, `isRoutinePermission` :1131) | missing | S |
| 9 | **Durations from row timestamps** (K:429, :747, :902) | missing: `Date.now()` (T:860, :894), wrong in reopened chats | S |
| 10 | Reply details: `stop_reason`, request ids, the prompt's permission mode, per-call `apiCalls` (K:389-400, :683, :908) | missing | M |
| 11 | ToolSearch shown with its query and the tools it loaded (K:1029, :1081, :1194) | missing: hidden (T:125) | S |
| 12 | Agent result text from `handbackReport.text`, harness notes and agentId line stripped, usage line (`agentResultText` K:1276) | partial (T:1251, :923) | S |
| 13 | WebSearch links as a list (`webSearchText` K:1304) | missing | S |
| 14 | Full path on file cards (`toolPath` K:1045) | missing | S |
| 15 | Read line numbers and range, `firstLine` (`readLines` K:754 + NumberedLines) | missing | S–M |

Keep (VS Code-only, do not regress): Bash Background/Stop actions (T:178), background Agent via `isAsync` (:879),
bridge subagent sync (:281-300), peer hand-back via `origin.kind === 'peer'` (:612; the app has no `origin`),
`task_started` / `background_tasks_changed` / `task_notification` (:728-765), compaction summary (:589), cacheInfo,
`finishHistory` keeping background subagents running (:438).
**Conflict to resolve:** items 1 and 3 replace VS Code's "new turn with a note". Take the app's system card and
continued turn, keep `finishBackgroundTool` and the peer hand-back.

Bridge: Claude tool-result pictures for reopened chats (`history_media.go`, `?media=refs`) exist only in the app
bridge. Until 01 is done, `/history` sends raw base64 (works, heavier).

## 3. OpenCode mapper (`src/core/opencode/OpenCodeTranscript.ts`)

| # | Change (app K line) | VS Code now | Effort |
|---|---|---|---|
| 1 | Tool metadata (`toolMetaOf` K:1219): kill signal → TERMINATED, `metadata.error` → FAILED; notes before the output (signal, background shell running/ran, output cut with `outputPath`, inner calls of a code run) | missing: only `shellID`, `exit`, answers (T:243-246, :482-496) | M |
| 2 | Edit diff from `metadata.files[].patch`; "Created file…" as `+` lines + `createdFile` (K:1239, :963) | missing | S |
| 3 | Tool pictures (`contentImages` K:1195) | missing (T:907 text only) | S |
| 4 | `generate_image` → GENERATE_IMAGE card (K:1262) | missing (T:951 makes it MCP) | S |
| 5 | Notices as system rows: retry, synthetic, system (not "instructions"), model/agent switched; live `session.synthetic`, `session.model.selected`, `session.agent.selected` (K:284-336, :533-546) | missing: retry is only a passing notice (T:511) | M |
| 6 | Results on their cards: background shell result, subagent result, subagent link from `metadata.sessionID`/`childID` (K:604-607, :992, :1016) | missing: no OpenCode subagent link at all | M |
| 7 | "Waited before running" note when `ran − created ≥ 3 s` (K:313, :975) | missing | S |
| 8 | `toolText`: unwrap `<skill_content>`, "went to the background", drop "Command moved to the background" (K:1150) | missing | S |
| 9 | Full path (K:1268) | missing | S |
| 10 | Read line numbers: strip "Read file…" header and "[Output truncated…]" footer, add range (K:927, :1140) | missing | S–M |
| 11 | Usage: `reasoningTokens`, per-step `apiCalls` with cost, reply time without notice steps (K:877-900) | missing: sums only (T:819-851) | S |

Keep: shell Stop/Background (T:1068-1077), `stoppedKeys` → TERMINATED (T:174, :1076; combine with the app's
signal rule), retry cap + `retryNotice`, forms, `answeredQuestion`, PENDING_APPROVAL.

## 4. Codex mapper

No mapping gap: since 2026-11-10 the app only changed translated texts and performance (paged history, reuse of
unchanged messages, prompt pictures kept as files). VS Code's `CodexTranscript.ts` has its own revision cache.
Optional: paged history.

## 5. Antigravity mapper (`TrajectoryEngine.kt` → `src/core/agy/trajectory.ts`)

Two items are **bugs today**, not just missing features: 1 and 13.

| # | Change (app line / commit) | VS Code now | Effort |
|---|---|---|---|
| 1 | **Signed diffs**: each diff line keeps its +/- mark (`signedDiff` :1547, f3f2b047) | **bug**: `diffOf` (trajectory.ts:1021) joins `l.text` without the INSERT/DELETE mark, so Antigravity edits never look like a diff | S |
| 2 | Step types as rows and cards (`specialStepBlock` :1448): notices for task_boundary, notify_user, wait, code_acknowledgement; cards for command_status, send_command_input, read_terminal, view_file_outline, view_code_item, view_content_chunk, file_change, browser_subagent; ephemeral hidden | missing | M |
| 3 | Created files (`create_file` without "-" lines, `FILE_CHANGE_TYPE_CREATE` :1512-1521) | missing | S |
| 4 | Failed / invalid / interrupted steps keep their card: ERROR → FAILED card, INVALID says why, INTERRUPTED/CLEARED → TERMINATED (9e41cf61, :1897-1928) | ERROR becomes an error block (:840); INVALID / INTERRUPTED fall to `default` and show **RUNNING forever** (:1235-1270) | S–M |
| 5 | Rejected MCP calls, invalid-call text (c0b94c76) | partial | S |
| 6 | Tool pictures (`toolImages` :2000: generic.result.media, mcp_tool media/images, view_file media/binary data, browser screenshots, offloaded image paths) | only GENERATE_IMAGE | M |
| 7 | Reads: read_file treated as view_file, line numbers + `firstLine`, no "(lines 0-0)" (3f1cc94f, :1640-1679) | shows "(lines 0-0)" (:1045), no numbers | S |
| 8 | Timing header stripped, exit code from "Command exited with code N" (:57, :1893, 2168b575) | missing | S |
| 9 | Background tasks: "Moved to the background (task-N)" note, later result on the starting card (`taskResults` :839-876, d37a5998) | missing | M |
| 10 | System messages named after `agent_message.sender`; subagent `conversation_id` becomes a link; subagent reply also on its invoke_subagent card (:1309-1340, 647c9c9d, be2c8e73) | partial: no link, no reply on the card | M |
| 11 | Generic titles "prefix · parts"; a failed edit names its file; full paths (`stepPath`, 6c2c8c78, d37a5998) | partial | S |
| 12 | Per-model-call usage + reasoning tokens from each planner step (:790, 55185530) | sums only (:573-590) | S |
| 13 | **Slimmed steps filled in on demand** (`detailPending`, `askFullStep`/`applyFullStep` :172-201) | **missing**: VS Code also streams the slim PROD_UI view (AgyBackend.ts:372), so edit/read/picture cards arrive **without** diff, text or pictures | M |
| 14 | Compaction rows (`TurnBlock.Checkpoint` :1198) + `/compact` (4048600b) | missing | M |

Item 13: a `toolDetail` request (webview → host) when a card opens; the host calls
`GetCascadeTrajectorySteps{cascade_id, step_offset}` without verbosity on the local hub and keeps the step whose type
and `created_at` match. The bridge's `/api/agy/step` is not needed for VS Code (it talks to the hub directly); port
`pickAgySteps` only if decoding long chats in Node is slow.

## 6. Webview rendering

| Gap | App | VS Code now | Where | Effort |
|---|---|---|---|---|
| Diff detection: all-"+" new files and hunk-less signed diffs count as diffs | `looksLikeUnifiedDiff` DiffHighlight.kt:27 | `looksLikeDiff` CodeBlock.tsx:296 needs `@@` or ---/+++; hunk-less diffs get no numbers; a removed "-- comment" line is taken as a header | CodeBlock.tsx | S |
| Fold long unchanged stretches ("N unchanged lines", 3 lines of context) | `diffView` :102 | missing (rows exist) | CodeBlock.tsx `DiffView` | S |
| ```diff code blocks coloured | b056e28e | missing | CodeBlock / highlight | S |
| Tool pictures in the card: one picture whole, else 2-column grid with "+N" after 4, names, shared folder line, swipe viewer; picture badge in the header | ToolPictures.kt:62, :180; AgentToolCallCard.kt:369-383 | missing; the viewer (Media.tsx:151) shows one image | new `ToolPictures.tsx` + gallery mode in `Media.tsx` | M |
| Pictures made by shell commands (cd-relative names, cp/mv targets, "Saved:" lines) | `shellImagePaths` ToolCardText.kt | missing | host checks the files exist; webview shows | M |
| File cards: "folder/ **name** (range)", tap copies, details on long press, **Open file**, "Searched in" | AgentToolCallCard.kt:624-718, 1faa72ac | missing (plain `File: cmd`) | ToolCallCard.tsx + `openFile` | S–M |
| Permission line | :720-728 | missing | ToolCallCard.tsx | S |
| Line-number gutter on reads | ToolCardText.kt `numberLines`, ToolOutputText.kt:83-100 | missing | ToolCallCard.tsx | S |
| Folding: 12 lines (40 for diffs) then "Show all N lines"; a failed command shows its end; commands over 3 lines fold ("Show full command") | ToolOutputText.kt:41, a23b0b30 | up to 2000 lines, no command fold | ToolCallCard.tsx | S |
| Small card details: how a call ended when it has no output, "Ran {tool}" for unknown tools, no filler under pictures, tidy READ_URL text | `readableToolName` :835 | partial | ToolCallCard.tsx | S |
| Code block: **one eye button** toggles code/preview; no preview for html under 8 lines or plain xml | 56b4fff7, ea1caf2c | Code/Preview tabs; xml previewable | CodeBlock.tsx | S |
| Reply details: reasoning, stop reason, permission mode, API request rows, each call with its cost, full-digit cost | TokenUsageDetailsSheet.kt:150-207 | missing; `toFixed(4)` (TokenDetails.tsx:51) | TokenDetails.tsx | S–M |
| Cost in the reply footer (setting "Show cost"), tiny costs keep two digits | MessageBubble.kt:1049, :1491 | tooltip only (Messages.tsx:419) | TokenPill + Appearance setting | S |
| Footnotes | `resolveFootnotes` MarkdownContent.kt:3016 | missing | markdown pre-pass | S |
| "$5 and $6" no longer a formula | MarkdownContent.kt:2362 | old regex (markdown/inline.ts:15) | inline.ts | S |
| "+N context" marker beside the user message's copy button | e3bdffd1 | missing | Messages.tsx | S |
| Copy button on the compaction summary | 0dc0e2f9 | missing | ContextCards.tsx | S |
| **Prompts** chip in each agent's chip row: list of this chat's prompts, previous/next arrows, follow-tail held while jumping | PromptNavigator.kt (452 lines) | missing | ControlsStrip.tsx + Feed.tsx | M |
| ⋮ menu in the chat header (the sidebar's long-press actions) | ChatScreen.kt:2343-2380 | missing | TopBar.tsx, reuse Drawer actions | S–M |
| Expand button in the input box from line 3 | ChatInputBar.kt:240/651 | missing | InputBar.tsx | S |
| Back from a child chat keeps open cards / code blocks / step groups and returns to the tapped card | 5b868bd8, 91feac00 | App.tsx:44-52 clears all expansion caches on every chat change; the subagent link has no back stack (ToolCallCard.tsx:386) | per-chat caches + `openLinkedConversation` | S–M |
| Multi-file `html_app` sites (`html_app:<file>` gathers the reply's css/js blocks, Code-tab file picker, "Building the app…") | InteractiveUiSite.kt, 34d986ff | missing (on-disk single pages work) | parse.ts + InteractiveApp.tsx + host preview server | M–L |
| `/playground` | CustomSlashCommands.kt:60 | missing | slash list | S |
| Agent chooser restyle | see 05 | | | |

Already in VS Code: pasting images (InputBar.tsx:508), drag-drop, mention chips.

## 7. Test data: the app's fixtures

The app's fixture screen was removed in a1ed9b14; its data is still in git (`git show a1ed9b14^:<path>`):
- `app/src/debug/assets/fixtures/claude/{p1-history,p2a-history,p3-history,p1-live,p3-live}.jsonl`
- `app/src/debug/assets/fixtures/opencode/{p1,p2a,p3}-history.json` (`{"items":[…]}`)
- `app/src/debug/assets/fixtures/agy/{p1,p2a,p3}-steps.json` (`{"steps":[…]}`)
- loader: `app/src/debug/java/ai/antigem/debug/{FixtureLoader,FixtureActivity}.kt`
- expected values inline in the app's unit tests: `app/src/test/java/ai/antigem/domain/chat/{TrajectoryStepTypesTest,TrajectoryToolImagesTest,TrajectoryToolExposureTest,TrajectoryErrorIngestionTest}.kt`,
  `app/src/test/java/ai/antigem/ui/components/{DiffAndDetailsTest,ToolCardTextTest,FootnoteTest,CodeBlockPreviewTest,ContextBlocksTest}.kt`.

Plan: copy the fixtures into `antigem-vscode/dev/fixtures/`, add `dev/test-fixtures.ts` (esbuild, like
`dev/test-claude.ts`) that runs them through the TS mappers and checks the same expectations as the Kotlin tests, and
load the results in `webview/src/dev/mock.ts` for a visual check. Feeding: Claude → `reset/applyHistory/finishHistory/
toChatMessages` (lines with `session_id` → `applyLive`); OpenCode → `loadHistory(items,false)` + `toChatMessages(id)`;
agy → wrap the steps as `{status:'CASCADE_RUN_STATUS_IDLE', fully_idle:true, main_trajectory_update:{steps_update:{steps,total_length:n}}}`
into `ingestAgentStateUpdate`. Every mapper change in this file is checked against these before it ships.

## 8. VS Code is ahead here: keep

- Per-card actions (Claude/OpenCode Background / Stop) and the agy label/icon from `step_render_info`
  (ToolCallCard.tsx:15-34, 392-420).
- Long output and diffs open as an editor tab (`openText`); cards show up to 2000 lines before that.
- The structured `DiffView` with two line-number columns: extend it (folding, hunk-less) instead of porting the app's
  text gutter.
- "Command Terminated" dialog only for Antigravity, on purpose.
- Code blocks: preview frame with `sandbox=""`, Run in terminal, fullscreen: keep them when adding the eye button.
- `conversation://` back stack (store.ts:401-423), per-chat scroll cache, on-disk html_app pages through the host
  preview server, the subagent "open" icon in the tool header.
