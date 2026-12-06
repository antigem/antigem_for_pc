# 06 · Phases

Each phase ends usable and tested on its own. Details for every item are in files 01–05.

**How to work (all phases)**
- One build at a time; no builds while a helper agent runs (the PC has ~7 GB RAM).
- Test with the dev server on the test ports (`ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 ANTIGEM_MCP_PORT=1256`),
  never restart the installed bridge on 1244 (the user's own chat runs through it). Installing the VSIX is left to the user.
- Mapper changes are checked against the app's fixtures (02 §7) before they ship.
- No system notifications anywhere in this plan.

## Phase 0 · Fixes for what the user hit (TS only, small; can start now)

1. Fixture harness: copy the app's fixtures into `dev/fixtures/`, add `dev/test-fixtures.ts` (02 §7).
2. Claude subagent "still running" after stop/kill (03 A1).
3. Claude context live from each model call + 60 s refresh while a turn runs; usage every 5 min while working;
   "updated N min ago" in the chip popover (03 A2).
4. Sign in from the chat card itself, no jump to Settings; Claude's account choice on the card (03 A3).
5. Antigravity bugs: diff lines without +/- (02 §5 #1); INVALID / INTERRUPTED steps stuck on RUNNING (#4);
   "(lines 0-0)" (#7).

Test: background Agent + TaskStop, foreground Agent + Stop, process kill; a long Claude turn shows its context
rising; sign in to each agent from a signed-out chat; an Antigravity chat with an edit, an interrupted step.

## Phase 1 · One bridge (01)

API audit → move procgroup / nativehost / `--no-agy-patch` / `--agy-data-dir` into `agy_ide_bridge` → desktop-safe
checks → compile for the 5 targets → VS Code builds from `../agy_ide_bridge` with the app's `version.json` → walk all
features on the test ports → pair the phone (no old-bridge warning; Antigravity step cards open; Troubleshoot report)
→ delete `antigem-vscode/bridge/`.

Unblocks: dsh, community plugins, Claude history pictures (`media=refs`), Codex providers, subagent rename/delete.

## Phase 2 · Chat: Claude end to end (02 §1, §2, parts of §6)

Model fields in `shared/model.ts`; Claude mapper items 1–15; webview pieces they need: tool pictures in cards +
gallery viewer, file cards with full path and Open file, permission line, read line numbers, folding, reply details
sheet with per-call usage and full-digit cost, cost under the reply (setting), diff detection + unchanged-line folding.

## Phase 3 · Chat: OpenCode and Antigravity mappers (02 §3, §5)

OpenCode 1–11; Antigravity 2–6, 8–14 incl. on-demand step detail (`toolDetail`) and compaction rows. Codex: nothing
required (optional paged history).

## Phase 4 · Chat: the rest of the screen (02 §6)

Prompts chip with list and previous/next; ⋮ menu in the chat header; expand button in the input; back from a child
chat restores cards and returns to the tapped card; one eye button on code blocks; ```diff colouring; footnotes;
"$5 and $6" fix; "+N context" marker; copy on the compaction summary; multi-file `html_app` sites; `/playground`.

## Phase 5 · Themes, wallpapers, home page (05 B, C)

Theme generator from `AppTheme.kt`; discord + 18 wallpaper themes; Canvas2D wallpaper art identical to the app;
shared page wallpaper; chat wallpaper card (own picture, fade, soften); recommended marks + intro; theme MCP
wallpaper params; agent chooser as bottom-pinned badges. (Webview only: can run in parallel with phases 2–4.)

## Phase 6 · Per-agent features (03 B)

Antigravity `/compact`, `/context` and its chips; Codex custom providers + official client identity; OpenCode
variants and effort; provider chips for Claude / OpenCode; subagent rename / share / delete; chat backups; `@`
mention rules; agent on/off switches check.

## Phase 7 · Pets (05 A)

7a: pet sim + nine pets + Settings → Pets. 7b: `attention` state, badge/cues, long-press glance with Approve / Deny /
Open / Stop, double-click opens the longest-waiting chat. 7c: picture pets (packs, import, `pet_mcp`) and the Pet Store.

## Phase 8 · Teams replaces Crew (04)

8.0 storage + member model + Teams page shell, **and Crew/Groups removed in the same phase**; 8.1 DMs + member faces;
8.2 groups and team chats; 8.3 tasks; 8.4 growth; 8.5 safety + needs-you (as in the app: strip, badge, pet, plus the
status bar count; no notifications); 8.6 suggested routines + Continue / Drop; 8.7 share/import, templates, Jarvis tools.

## Phase 9 · DeepSeek Harness (03 C)

Desktop install path in the bridge; `src/core/dsh/` backend, transcript, settings pages; chooser badge; controls strip
with the Browser chip (user, 2026-12-06); Teams members may use it.

## Phase 10 · Finishing

Settings search (05 E); custom Jarvis avatar; safety guide; UI text size; community plugins consent + labels (05 D,
the bridge part came with phase 1); Antigravity WebSocket transport (03 B, behind a switch, off by default).

## Dependencies

```
0 ──────────────────────────────────────────────►
1 ──► 2 ──► 3 ──► 4
1 ──► 6 (Codex providers, subagent rename) ; 1 ──► 9 ; 1 ──► 10 (plugins)
5 (independent, webview)
7 ──► 8 (member faces; emoji fallback if 8 comes first)
9 ──► Teams members on dsh
```
