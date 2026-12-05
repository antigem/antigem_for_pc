# 04 · Teams replaces Crew

## What Teams is in the app

Built 2026-12-05 (commits 29794aa4, a1c6a6a7, 2c315cfb, 97ee4e0d, c4a180cb); design in `docs/teams/00-README.md` …
`11-phases.md`, `docs/teams/PROGRESS.md` (phases 0–7 done and phone-tested). About 9 900 Kotlin lines:
`app/.../data/teams/` (~7 200) and `ui/teams/` (~2 700).

- **Members are people.** `SOUL.md` (written by the user), `SELF.md` (lessons), `PEOPLE.md`, `MEMORY.md` + `notes/`,
  a life log; each turn starts with "since you were last here". One agent per member, separate talk and work models.
- **Teams** have a lead and `TEAM.md`; the org chart routes work.
- **Chats:** DMs (normal agent chats), groups, team chats, side chats. `chats/ChatRouter` decides who answers;
  `ChatEngine` stops chains at 3 hops / 6 lines.
- **Tasks** (`tasks/TaskEngine`): needs, a reviewer, one report, guards.
- **Growth:** 👍/👎 and corrections handed to the member's next turn, with an Undo journal. No nightly reflection.
- **Safety:** `safety/Policy` + `Broker` (outward actions always ask), daily budget, quiet hours, pause; Needs-you items.
- **Nothing runs on its own** (the user's rule): `team_later` only *suggests* a routine (Accept / No); work from before
  a restart waits with Continue / Drop; routines run only while AntiGem runs.
- **Storage:** `~/.antigem/teams/` (`company.json`, `YOU.md`, `members/<id>/…`, `teams/<id>/team.json` + `TEAM.md`)
  and SQLite `teams.db` (chats, lines, letters, sessions, turns, tasks, life, signals, growth, needs, routines, usage,
  allow).
- **Tools:** `team_mcp` (7 tools: `team_info`, `team_message`, `team_task`, `team_ask`, `team_note`, `team_later`,
  `team_manage`) on the app's local MCP server at `/team` and `/team/s/<token>`; Jarvis gets `jarvis_teams`,
  `jarvis_teams_send`, `jarvis_teams_answer`. Share as `.antigem-team.md`; templates (Dev squad, Research desk, Review
  pair).
- **UI:** Teams page (People · Chats · Tasks · Activity), member page (Chats / Activity / Growth), member editor, team
  page with office strip, team chat, tasks, routines, needs, plan; member faces in an empty chat; chat ⋮ "Continue with a
  member…" and "Give as task…"; Settings → Teams with "Open the Teams page". Member faces are pets.
- **Where it runs:** Kotlin in the app process (Teams decision #1). The bridge only gives Claude `CrewSpawn`
  (`pkg/claude/crew.go`) and `/api/opencode/crew` (`pkg/opencode/crew.go`), byte-identical to the VS Code fork's apart
  from comments: the app kept the fork's wire names on purpose.

## How VS Code gets it

**A TypeScript port of `data/teams` in the extension host** (`src/core/teams/`), no bridge change. Codex and
Antigravity setup already exist in the VS Code backends (`ThreadSetup`, `crewPreamble`).

- `src/core/teams/`: store, mail/scheduler, run, engine, chats, tasks, growth, health, safety, timers, mcp, share,
  mirroring the app's package layout and file names, so a fix on one side is easy to find on the other.
- `team_mcp` on `src/core/mcp/server.ts` (`/team`), plus a preset tile.
- Only the leader window (the one that owns the MCP port, like Crew's `notLeader` today) runs the scheduler and
  user-set routines; other windows only show.
- Member chats are hidden from the normal drawer by a `Conversation` flag (replaces `groupBot` / `crew`).
- The send intercept goes where `crew.prepareSend` is today (`src/core/host.ts` ~1128).
- Jarvis: the three `jarvis_teams*` tools in `src/core/jarvis/mcp.ts`.
- Webview: a `Teams.tsx` family (Teams page, member page/editor, team page, team chat, tasks, routines, needs),
  `teams*` messages in `shared/protocol.ts`.
- **No system notifications** (user decision). Needs-you shows the way the app shows it inside its own UI: the
  Teams page's Needs-you strip, the badge on the Teams entry, and the pet (05). Small VS Code touch: the status bar
  item Crew uses today becomes "Teams: 2 working · 1 needs you" (click opens the Teams page).
- Texts: copy the English from the app's `en.json` `teams.*` (454 strings), so wording matches.

**Rule:** the phone's Teams features and behaviour; small VS Code-friendly improvements are fine, no big extras.

**Storage:** the extension targets `vscode ^1.90`, whose Node has no `node:sqlite`. Proposed: the same folder layout,
with JSON / NDJSON files and atomic writes (`crew/store/fsx.ts`) in place of `teams.db`. `.antigem-team.md` export /
import then works both ways between phone and PC. (Alternative: sql.js with the app's schema; more weight, only worth
it if phone and PC should ever share one live Teams.)

## Removing Crew

**Delete:**
- `src/core/crew/**` (~14 100 lines) except the pieces listed under *Move*.
- `src/crewEvents.ts` (editor-event automations; Teams has no equivalent, see decision below).
- `src/extension.ts`: Crew imports, `crewItem` / `crewStatus`, the CrewEngine / RoomEngine / groupsMcp wiring, the
  `antigem.crew.open` command.
- `src/core/host.ts`: `attachGroups`, `attachCrew`, `openCrew`, the `crew` / `groups` fields, `crew.decorate` /
  `groups.isBotChat` in `allConversations`, `forgetView`, `prepareSend`, the Crew/Groups message cases, their dispose.
- `src/core/notifications.ts` `setCrew` (replaced by the Teams count).
- `src/core/mcp/presets.ts` tiles `groups`, `crew_admin`.
- `shared/protocol.ts`: Group chats, Crew, Crew packages, Automations, Inbox, Jobs sections, `crewDm`, `crewThread`.
- `shared/model.ts`: `CrewChatTag`, `crew?`, `groupBot?` (replaced by a member tag).
- Webview: `components/{Crew,CrewGuide,CrewImport,CrewSpend,MissionControl,Inbox,Groups,Automations}.tsx`,
  `state/{crew,inbox,jobs,automations,groups}.ts`, `styles/{crew,groups}.css`, `dev/mockCrew.ts`, `util/speech.ts`
  (only Groups/Crew use it); `App.tsx` `GroupsScreen` / `CrewChatHeader` / `setGroupsOpen`; `main.tsx` imports;
  `Drawer.tsx` footer button and filters (become Teams); `state/store.ts` `chat.crew`, `crewThread`.
- Dev: `dev/server.ts` Crew wiring, `test-{crew,crew-engine,rooms,jobs,groups,access,automations,chief,packages,polish,memory-share}.ts`,
  `smoke-{crew,crew-opencode,access,room4,rooms-jobs}.ts`; `docs/crew/PLAN.md`.

**Move into `src/core/teams/` (Teams needs them):**
- `src/core/crew/engines/{setup,caps,claude,codex,opencode,agy}.ts`, `store/fsx.ts`, `turns/{runner,evidence,cheap}.ts`,
  `access/{policy,outward,broker}.ts`, `locks.ts`, `usage.ts`.
- `ThreadSetup` / `CrewAccess` in `src/core/types.ts` (rename later).

**Keep as they are:**
- Backend hooks: `ClaudeBackend` + `ClaudeSession.applyCrew`, `CodexBackend.crewPersonaChanged` and its thread params,
  `OpenCodeBackend.applyCrew` + `opencode/client.ts crewChange`, `AgyBackend.crewPreamble` +
  `AgySettings.ensureMcpServer`, the deny rule in `opencode/common.ts:135` (renamed to `antigem_team_*`).
- Bridge `pkg/claude/crew.go`, `pkg/opencode/crew.go` (the app uses them for Teams).
- `docs/crew/ENGINES.md`, `OPENMAUSBOT_NOTES.md` (the app's Teams docs cite them).
- Jarvis does not import Crew (only the `crew_admin` preset tile goes).

**Groups goes too.** VS Code's group chats live inside `crew/rooms` and their bots are Crew bots. Teams' groups and
team chats replace them.

**Existing users' data:** `~/.antigem/crew` is left on disk untouched (never deleted). No Crew → Teams import: the
phone app has none (port rule).

## Order

Port in the app's phase order (`docs/teams/11-phases.md`), each phase usable on its own:
0. storage + member model + Teams page shell (and remove Crew in the same phase, so there is never both);
1. DMs with members (normal agent chats with the persona) + member faces;
2. groups and team chats (router, hop limits);
3. tasks + reviewer + report;
4. growth (feedback, corrections, undo);
5. safety (broker, budget, quiet hours, pause) + needs-you;
6. suggested routines (Accept / No) + Continue / Drop after restart;
7. share/import `.antigem-team.md`, templates, Jarvis tools.

Effort: **L+**, the biggest item of the plan. Members can use only the four agents until dsh exists in VS Code (03 C).
