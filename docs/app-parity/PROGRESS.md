# Progress

Updated after every step. Newest entries on top in the log. Plan: [00-README.md](00-README.md), phases:
[06-phases.md](06-phases.md).

## Phases

| Phase | State | Notes |
|---|---|---|
| 0 · Fixes the user hit (subagents, usage/context, sign-in, Antigravity diff bugs) | done | VSIX not installed yet |
| 1 · One bridge | done (phone test pending) | app commit cb45a5a1; fork deleted |
| 2 · Chat: Claude | done | webview 0f01efe, mapper 919c366, bridge-restart fix 534a897; live checks pass |
| 3 · Chat: OpenCode + Antigravity | done | Antigravity 2e2a23d + adc0361 + a82a452 + 4f6c7df + 69cd728; OpenCode 964f52e. Live `/compact` passed |
| 4 · Chat: rest of the screen | done | 7bc03c9 (small items), eb62366 (Prompts chip), e504270 (⋮ header), a5b5308 (back from child chat), c733599 (multi-file sites, /playground). Browser-checked in the mock |
| 5 · Themes, wallpapers, agent chooser | done | a193639 (themes from AppTheme.kt + the 18 drawn wallpapers, helper-ported, Java-checked), 4ceccf1 (wallpaper behind chat / sidebar / Notes, Chat wallpaper card, intro, theme_mcp), ac83b69 (agent badges). Default dark stays Dark Modern. Browser-checked in the mock |
| 6 · Per-agent features | done | 2868bcd (AGY strip + /context + levels, provider chips, OpenCode effort/thinking, Claude subagent rename/delete, on/off switches), cedd48f (Codex custom providers + official client switch + Codex plugin switch), app 46c5ee81 (bridge: subagent title). Chat backups dropped by the user (not for VS Code). `@` mentions already matched the app |
| 7 · Pets | done | 5905ff4 (7a sim + 8 pets + Settings → Pets), c504609 (7b attention + glance), 7c picture pets + pet_mcp + Pet Store (this commit). Mock-checked |
| 8 · Teams replaces Crew | 8.0 done | 86359e9 (Crew/Groups removed), Teams core + JSON store + Teams page shell (the commit after it). 8.1–8.7 next |
| 9 · DeepSeek Harness | not started | |
| 10 · Finishing | not started | |

## Resume here (next chat) — state at 2026-12-06 (evening)

Phases 0–7 done (7a pets 5905ff4, 7b attention c504609, 7c picture pets 0009a51, plugin approvals 2a1cf6f). Newest
build for the user: `antigem-vscode-extension-linux-x64-0.2.1-app-parity-phase7.vsix` (their VS Code still runs the
2026-11-22 build).

**Phase 8.0 done and committed** (user OK'd): 86359e9 = Crew removal (121 files, −25k lines; the 14 kept files
moved with `git mv` into `src/core/teams/{engine,run,safety,store}/`, `locks.ts`, `usage.ts`), then the Teams commit:
`shared/teams.ts`, `src/core/teams/{models,TeamCore}.ts`, `store/{teamFiles,teamsStore}.ts`, host / extension /
dev-server wiring, `shared/protocol.ts` Teams messages, `webview/src/teams/*`, `styles/teams.css`, the drawer's
Teams button + `groups` icon, mock (`webview/src/dev/mockTeams.ts`), `scripts/gen-team-texts.mjs`,
`dev/test-teams.ts`, `package.json` command. Nothing uncommitted.

Teams checks: `npx esbuild dev/test-teams.ts --bundle --platform=node --target=node20 --format=esm
--outfile=dist/test-teams.mjs && node dist/test-teams.mjs` → "all passed · 9 checks". Mock UI: `?mock&empty&teams=page`
(`&member=m_raj` opens a member's page; `?teams` alone seeds members without opening the page). Browser-checked: the
People list (still pet faces, team section, working ring, can't-work "!") and a member page (Chats / Activity /
Notes). Not looked at in the browser: the member editor (the user took over the automated tab).

Fixture checks: `npx esbuild dev/test-fixtures.ts --bundle --platform=node --target=node20
--outfile=dist/test-fixtures.js --log-level=warning && node dist/test-fixtures.js` → "all checks passed · 23
fixture(s)". Type check: `npx tsc --noEmit -p tsconfig.json` (only the old test-claude.ts(64,41) error allowed) and
`npx tsc --noEmit -p webview/tsconfig.json`.

**Live Claude checks run on the TEST ports only** (`ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255`), never on 1244
(the user's own chat). Save/restore `~/.antigem_bridge/launched-binary.json`; stop the test bridge with its
`/api/shutdown` (auth header `x-ag<token padded to 12>_9qx: true`, token in ~/.antigem_bridge/csrf_token.txt).

**Next steps, in order:**
1. Phase 8.1 (DMs + member faces). App sources: `data/teams/{TeamTurns,run/Persona,run/TurnNotes,engine/EngineRunner,
   engine/EngineSessions,mcp/TeamMcp,mcp/TeamTools,health/MemberHealth,TeamSecret}.kt` and the app's
   docs/teams/PROGRESS.md "Phase 1". VS Code pieces: `setupFor(member, session)` → `ThreadSetup` (Persona port) for
   the moved `teams/engine/*` adapters; `team_mcp` at `/team` (+ `/team/s/<token>`) on `src/core/mcp/server.ts` with
   `team_info` + `team_note`; MemberHealth from the host's agent states (`TeamCoreDeps.health`); member chats hidden
   from the drawer (a `Conversation` flag from `db.allNativeIds()`; listed DMs show the face); the send intercept at
   `// Teams' send intercept goes here (Phase 8.1)` in host.ts; the Message button + "Continue with a member…".
   Then 8.2–8.7 per 06-phases.md, then 9–10 (dsh in 9 with its Browser chip).
   When the app's themes change: `node scripts/gen-app-themes.mjs`; pet texts: `node scripts/gen-pet-texts.mjs`;
   Teams texts: `node scripts/gen-team-texts.mjs`.

Test recipes: mock UI `cd antigem-vscode && npx vite --config webview/vite.config.ts --port 5173`, then
`http://127.0.0.1:5173/?mock&cards` (every kind of tool card) or `?mock&empty&signedout=CLAUDE|AGY` (sign-in flow).
Real backends: `node esbuild.mjs --dev`, then `ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 ANTIGEM_MCP_PORT=1256 node
dist/dev-server.js <existing workspace dir>` and open `http://127.0.0.1:5173/` (save and restore
`~/.antigem_bridge/launched-binary.json`; stop test servers by PID from `ss -ltnp`). Shell heredocs containing `$${…}`
are blocked by the safety checker: use the Edit/Write tools for such edits.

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

- Ghost Antigravity chat 9f1d483e ("Reply With One", workspace /tmp/antigem-test-ws) from a live test: its trajectory
  is gone but its summary row stays in conversation_summaries.db; DeleteCascadeTrajectory on either hub answers {} and
  leaves it (two other ghosts went away after a delete on a fresh hub). Not edited by hand (two hubs had the db open).
  It may need removing from the db while no hub runs (the user's decision).
- The webview's `toolDetail` request (a card opened) is only unit-checked; the open → read → fill path was live-tested
  from Node (dev/test-agy-step-detail.ts), not by clicking in the browser.

- Android app: the bridge-restart fix of VS Code 534a897 ported to `ClaudeChatBackend.kt` (2026-12-06, user OK'd;
  committed on `standalone` after the debug compile check; not phone-tested).

- Bridge switch, left for later (from the API audit): a `--x-bin` path is not the only place looked at in the app
  bridge (it falls back to PATH; the fork stopped there), plugins in `~/extensions` now need hash approval and VS Code
  has no Approve button yet (Phase 10), Codex `thread/list` now lists every provider's threads, OpenCode renames a
  custom provider whose id equals a built-in one (`openrouter` → `openrouter-custom`), VS Code does not pass `--no-dsh`
  (nothing runs until dsh is used).

- `dev/test-claude.ts(64,41)` has a type error from before this work (TS2366); `tsc -p tsconfig.json` reports it. Not
  touched.
- `dev/test-jarvis.ts` fails at "newChat answers jarvisNewChat" (`TypeError … reading 'text'`); it fails the same on
  an untouched copy of HEAD from before the Crew removal (found by the removal helper, 2026-12-06). Not touched.
- Left after the Crew removal: `host.ts` `agentBackend()` has no callers now (Teams 8.1 may use it);
  `src/core/types.ts:46` cites the deleted docs/crew/PLAN.md; ARCHITECTURE.md still describes Crew.

## Log

- 2026-12-06 · Phase 8.0 (86359e9 + the Teams commit; the first commit try was refused by the permission check, the
  user then OK'd it). Crew, Group chats, Mission
  Control, Inbox, Automations and src/crewEvents.ts removed by a helper (staged; users' ~/.antigem/crew and groups
  untouched; kept pieces git-mv'd into src/core/teams/). Teams core: `shared/teams.ts` (TeamModels port, lenient
  normalize* for phone files, view types, TeamsAction), `store/teamFiles.ts` (the phone's folder layout, atomic
  writes), `store/teamsStore.ts` (teams.db's tables as JSON / NDJSON under ~/.antigem/teams/db/, same method names,
  one seq counter per kind), `TeamCore.ts` (members / teams / company / pause, a team chat per team, activity,
  snapshot, a `.changed` stamp so other VS Code windows reload, leader flag), host messages `teams*`, status bar item
  "Teams: n working · n need you" (`antigem.teams.open`, shown only while something goes on), the drawer's Teams
  button with a Needs-you dot. Webview `webview/src/teams/`: Teams page (People by team · Chats · Tasks · Activity,
  ⋮ Pause everyone, New member), member page (Chats · Activity · Notes, ⋮ Edit / Pause / Delete), member editor
  (faces, colours, role chips → soul, agent, models + thinking, advanced access / folder), still pet faces (one frame
  per look, cached). Texts generated from the app's en.json (`scripts/gen-team-texts.mjs`; "tap" → "click", "phone"
  → "computer"). `dev/test-teams.ts` 9 checks. Message (DMs) comes in 8.1, so a member page's "Click Message" text
  points at a button that is not there yet.

- 2026-12-06 · Phase 7c: picture pets (two helpers + integration). Host `src/core/pets/`: PNG / GIF / APNG codecs on
  Node's zlib (no new dependency; checked against ImageMagick / ffmpeg), packs in `~/.antigem/pets/packs/<id>/`
  (`ANTIGEM_PETS_DIR` for tests), import of dsh-Go packs and Codex pets, export, `pet_mcp` at `/pet` (all 15 tools) +
  the "Pets" preset tile, the Pet Store (pinned commit + SHA-256). SVG / WebP frames are drawn by an open view
  (`petRasterize`). Webview `webview/src/pets/pack/`: SpritePetArt port drawing the sheets with drawImage, looks via
  ctx.filter, PackLive signals from the attention feed; Settings → Pets picture-pet section, each pack's page, the Pet
  Store page; Make with AI puts the prompt in the new chat's box (as the app's draft). `petImported` answers Import;
  "phone" → "computer" in the generated texts. Tests: `dev/test-pets.ts` (23), mock `?mock&empty&pets[=settings|pack|
  store]&usepack`. Not tried with a real agent making a pet, nor a real Pet Store install from GitHub.
- 2026-12-06 · Plugins (user asked): approval of new / changed plugin files before they run (2a1cf6f; VS Code loaded a
  plugin before the bridge's check), community labels, antigem/antigem_plugins default; `dev/test-plugin-approvals.ts`.

- 2026-12-06 · Phase 7b: the pet follows every chat (no notifications). Host `src/core/attention.ts`: the bridge's
  attention feed (GET /api/attention + `attention` on its /ws) for Claude / Codex / OpenCode, Antigravity from its
  summaries stream (`waiting_steps`, `not_fully_idle`, task boundary; AgyBackend.answerWaiting answers a waiting step
  without opening the chat, `interactionFor` shared with approval()). Host → view `attention`, view → host
  `attentionAnswer` / `attentionStop` (a closed chat is followed for a moment so its own stop works). Pet: badge =
  waiting chats, reactions when another chat needs you / finishes / fails, long-press = glance above the menu
  (PetGlance.tsx: chips, status, step, Approve / Deny / options, Open chat, Stop; beside the pet when it fits neither
  above nor below), double-click opens the longest-waiting chat (else spin). Mock: `?mock&empty&attention`. Not
  live-tested against a real waiting chat (the test bridge has none of the user's running chats).

- 2026-12-06 · Phase 7a: pets. `webview/src/pets/` = PetSim port (sim.ts, same names as Kotlin), a Compose-like
  DrawScope on Canvas2D (draw.ts), PetArt base (art.ts), shared drawing + the 8 drawers (artDraw.ts, kinds/*, helper,
  line by line), kinds.ts (PetKind / PetLook / PetPower / PetSettings in the phone's JSON as uiPrefs.petSettings,
  PetLines), texts.ts generated from the app's en.json (`node scripts/gen-pet-texts.mjs`). Pet.tsx replaces Gemmy.tsx
  (overlay with the phone's 2×3 menu incl. Settings, size / opacity / tuning live, PetPreview + controller, Meet Gemmy
  intro kept); Settings → Pets (gallery, size & look, behaviour, battery & smoothness) and each pet's page (Try it,
  name, colours, option); the Gemmy card left Appearance (as on the phone). Phone-only parts left out: haptics, hide
  while typing, over other apps. Dev gallery: `http://127.0.0.1:5173/pets-gallery.html` (`?only=`, `mood=`, `do=`,
  `at=`). Browser-checked in the mock (the automated tab gets no rAF while in the background: patch
  requestAnimationFrame with setTimeout and toggle a fake visibilitychange to restart the loop).

- 2026-12-06 · Before Phase 7 (user): agent chooser says "Claude" (one line; "Claude Code" wrapped), the Antigravity
  strip checked live on 1254/1255 (Turbo · Thinking · High · Context 25% · Browser · Prompts on a real chat; the
  /context card fills), Browser card: no "Nothing to show." spinner above a note-only card, + "Copy the link" (the
  phone dialog has it), mock host shows the Antigravity chips too. dsh Browser chip noted for Phase 9. "Turn on and
  open" not pressed live (it would switch on browser access in the bridge state the user's own bridge shares).
  VSIX phase6 built.

- 2026-12-06 · Phase 6 done: Codex custom providers (helper; cedd48f): page, presets, test / fetch / import, provider
  models in the sheet ("@provider/model", provider chips), switch-provider chip (move = bridge fork, view follows via
  ChatState.movedTo), Codex plugin switch. `dev/test-codex-providers.ts` passes read-only on 1254/1255 (the user has no
  providers, so add / test / fetch / switch were only checked offline by the helper with canned bridge replies).

- 2026-12-06 · Phase 6 part 1 (2868bcd): Antigravity strip (preset / thinking level / context % + /context card /
  Browser / Update agy), hub level families read raw (field 16) + compaction limits; model sheet provider chips;
  OpenCode variants as Effort + Thinking chips; Claude subagent rename/delete (bridge 46c5ee81 adds `title` to the
  per-session list); switches for skills (all agents), Claude MCP, Codex plugins (not committed yet: with the Codex
  work), Antigravity plugins. `dev/test-agy-chips.ts` passes live on 1254/1255 (4 levels of Gemini 4 Hydrogen, 512k
  limit, context cards). Mock UI checked (provider chips, level row). Not live-tested: OpenCode variants, subagent
  rename/delete, switches (they write the user's agent configs). User: no chat backups in VS Code.

- 2026-12-06 · Phase 5 done: theme list generated from the app's AppTheme.kt (31 old themes identical; + Discord + 18
  wallpaper themes), the 18 scenes ported to Canvas2D by a helper (java.util.Random bit-identical, checked against
  Java 21), one shared wallpaper behind the chat / sidebar / Notes, Chat wallpaper card (own picture, fade with its
  readability minimum, soften), theme card scenes + badges, the one-time intro, theme_mcp wallpaper tools, agent
  badges pinned at the bottom (draft carries over between agents). Browser-checked in the mock; theme_mcp from node.
- 2026-12-06 · Phase 4 done: Prompts chip + arrows, ⋮ chat header menu, back from a child chat restores open cards
  and scroll, multi-file html_app sites (preview server `site` entry) + /playground; browser-checked in the mock UI
  (the automated Chrome tab draws no frames while hidden: scroll / rAF behaviour checked with synthetic scroll events).
- 2026-12-06 · User OK'd all three: live `/compact` passed (after a test fix: it sent an empty model id; product fix
  69cd728: empty id = picker's model, a queued /compact shows its label); global context sent again after any
  compaction (1c36fc1); app port of the bridge-restart fix. Phase 4 small items (7bc03c9).
- 2026-12-06 · Antigravity §5 done: each model call + thinking tokens (adc0361); cards without their detail read
  their step when opened (a82a452; the user's newest 6 chats had 217 such cards, edits showed no diff before);
  `/compact` via the hub's command list as a scope item, "Compacting…" label, checkpoint summary rows with captions
  (4f6c7df; a real compaction row of the user's shows "#1 · 437 steps summarized"); hidden context placement like
  the app for every agent (hold for a lone command and /compact).
- 2026-12-06 · OpenCode mapper: all 11 items of 02-chat.md §3 (964f52e), the app's OpenCode unit tests ported as
  extra fixtures + live-event cases (38 checks; the "result reaches an older reply" one fails without its fix).
  Read-only run on the test bridge: the user's 18 OpenCode chats list, 3 open cleanly. A plan-mode reminder
  (synthetic `<system-reminder>`) shows as a "System note" card, as in the app.
- 2026-12-06 · Live checks on the test bridge pass (context mid-turn, stopped subagent). Committed the Claude mapper
  (919c366) and the Antigravity mapper (2e2a23d). Found + fixed the bug the user hit when the first live check
  restarted their bridge: a Claude chat dropped all lines of a restarted bridge and stayed on "Starting Claude Code…"
  (534a897, `dev/test-claude-bridge-restart.ts` fails without the fix, passes with it). The app has the same bug (open
  issues).
- 2026-12-06 · Claude mapper (helper, all 15 items) + Antigravity mapper (step types, failed cards, pictures, paths,
  results on cards) done, 17 fixtures / ~100 checks pass; NOT committed yet (live check waits for the user's OK).
- 2026-12-05 · Phase 2 webview: tool cards like the app's (pictures + gallery viewer, file paths + Open file, line
  numbers, folding, diffs) and reply details with each API call; Show cost setting; `?mock&cards`. Committed 0f01efe.
- 2026-12-05 · Phase 1: one bridge. agy_ide_bridge got the PC pieces (procgroup, Windows/macOS fixes, desktop flags, VS Code's subagent API); VS Code builds from ../agy_ide_bridge and the fork is deleted. Checked: Go tests, 7 targets compile, dev server on 1254 (bridge 2.0.7-beta.4, hub unpatched on antigravity-ide, all 4 agents online, Claude subagents + Antigravity chats load), live Claude test passes on it.
- 2026-12-05 · Phase 0 done: subagent state, context refresh, sign-in in the chat. Live test `dev/test-claude-live-state.ts` all pass.
- 2026-12-05 · Phase 0: fixture harness + Antigravity fixes; `node dist/test-fixtures.js` all 16 checks pass.
- 2026-12-05 · Study done, plan written (00–06), decisions recorded in 00-README. Nothing built yet.
