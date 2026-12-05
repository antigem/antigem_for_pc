# Bringing AntiGem for VS Code up to the app

Study of 2026-12-05. The extension was ported from the app around 2026-11-10; its last commit is 2026-11-22. Since then
the app got ~315 commits. This folder says what changed, what VS Code lacks, and in which order to bring it over.

| File | What |
|---|---|
| [01-one-bridge.md](01-one-bridge.md) | Merge the forked bridge back: one `agy_ide_bridge` for phone, server and VS Code |
| [02-chat.md](02-chat.md) | Chat screen: mappers (Claude, OpenCode, Codex, Antigravity), webview rendering, fixtures, what to keep |
| [03-agents.md](03-agents.md) | The three reported bugs (subagents, usage/context, sign-in), per-agent features, DeepSeek Harness |
| [04-teams.md](04-teams.md) | Teams in the extension host; removing Crew (and Groups) |
| [05-pets-themes-home.md](05-pets-themes-home.md) | Pets with running-chat info, themes + wallpapers, agent chooser, plugins, settings search, small features |
| [06-phases.md](06-phases.md) | Phases 0–10, order and dependencies |
| [PROGRESS.md](PROGRESS.md) | What is done, what is next, test results, open issues (updated after every step) |

## What changed in the app since the port (relevant to a PC)

- **Chat cards** (2026-12-01, ~79 commits): real tool names and exit codes, pictures inside tool cards, coloured diffs
  with line numbers, created files, file reads with line numbers, full paths + Open file, subagent and background
  results on the card that started them, notices as their own rows, reply details with per-call usage and cost,
  folding long commands, one eye button for code/preview, prompts navigation, ⋮ in the chat header.
- **Agents:** DeepSeek Harness (5th agent), Antigravity `/compact` + chips + WebSocket transport + account fixes, Codex
  custom providers, OpenCode variants/effort, provider chips, chat backups.
- **Teams** (2026-12-05), **pets** (8 more pets, picture pets, Pet Store, waiting chats, glance), **wallpaper themes**
  (18 drawn wallpapers + your own picture, discord default dark), new **agent chooser**, **settings search**,
  community plugins/pets with pinned commits, plugin approvals, security hardening of the bridge.
- Android-only and left out: chroot, Termux, widgets, vscreen, network interceptor, private space, ADB, file picker,
  floating over other apps, notifications, on-device models.

## Main findings

1. **The bridge fork drifted ~15 000 lines** and still says it is version 1.1.6. That is why Connect to PC is
   unreliable: pairing works, but the phone then calls routes the PC's bridge doesn't have. → one bridge (01).
2. **Reported bugs, causes found:** subagents stay "running" because the end of a background/stopped subagent is
   never checked; Claude's context/usage only refresh at turn end; the chat's Sign in only opens Settings (03 A).
3. **Antigravity cards are worse than they look:** VS Code streams the slim step view and never fetches the full
   step, and its diff lines lose their +/- marks, so Antigravity edits show no real diff. Interrupted/invalid steps
   stay RUNNING forever (02 §5).
4. **Crew and Groups go**; Teams replaces both. Teams core runs in the app's Kotlin, so VS Code needs a TS port in the
   extension host (the biggest item).
5. The app's removed fixture data is still in git and can test the TS mappers against the same inputs (02 §7).

## Rule for the whole plan (user, 2026-12-05)

This is a **port of the app to VS Code**: VS Code gets the app's features and behaviour. It does not have to be a
100% copy: where VS Code allows something a little better (a VS Code-native place for a count, a clearer label, a
smoother flow), that is welcome. What it should not get is big VS Code-only features the app does not have.
No system notifications. Helper agents: at most 2 at a time. Progress is tracked in [PROGRESS.md](PROGRESS.md).

## Decisions (user, 2026-12-05)

1. One shared bridge, VS Code's fork deleted (01), done the Android-safe way (01 § Android stays the same).
2. Themes: add the app's themes and wallpapers, but **the default stays as it is** in VS Code.
3. Crew disappears completely, with Groups, Mission Control, Inbox, Automations and `src/crewEvents.ts`. Teams is the
   app's Teams, the same features, nothing extra.
4. Teams storage: JSON files in the app's folder layout.
5. dsh on a PC: the bridge installs the pinned version itself, like on the phone; `--dsh-bin` for the user's own.
6. Phase order as in 06.

## Status

| Phase | State |
|---|---|
| 0 Fixes | planned |
| 1 One bridge | planned |
| 2–4 Chat | planned |
| 5 Themes, home | planned |
| 6 Agent features | planned |
| 7 Pets | planned |
| 8 Teams | planned |
| 9 dsh | planned |
| 10 Finishing | planned |
