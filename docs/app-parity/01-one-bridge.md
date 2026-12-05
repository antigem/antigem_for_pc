# 01 · One bridge for the app and VS Code

## Why

`antigem-vscode/bridge/` is a fork of `agy_ide_bridge/` taken on 2026-11-10. Since then the app's bridge kept moving
and the fork did not:

| | App bridge `agy_ide_bridge/` | VS Code fork `antigem-vscode/bridge/` |
|---|---|---|
| Go lines (no tests) | ~40 900 | ~25 800 |
| Reported version | 2.0.6 / 2.0.7-beta.4 (from the app's `version.json`) | **1.1.6** (a frozen copy) |
| Routes only here | `/api/dsh/`, `/api/attention`, `/api/agy/step`, `/api/agy/web`, `/api/debug/report`, `/api/fs/site`, `/api/localllm/`, `/connect-websocket` | none |
| Packages only here | `dsh`, `attention`, `localllm`, `relocate`, `androidcerts`, `androiddns`, `claude/history_media.go`, `codex/providers.go`, `opencode/capabilities.go`, `plugins/community.go`, `plugins/approvals.go`, `hub/webproxy.go`, `hub/agy_linux_build.go`, `handlers/agy_step.go`, `handlers/fs_site.go`, `handlers/debug_report.go` | `nativehost` (Chrome native messaging host), `procgroup` (Windows/macOS process groups, hidden consoles) |

Inside the routes both have, the fork also misses the security hardening of 2026-11-25 (token and phone-tools key
kept out of `ps`, `LocalServerAuth`, `--no-proxy-headers`, masked token in logs), Claude tool-result pictures for
reopened chats (`?media=refs`), the subagent "parent CLI still alive" check, Codex custom providers and the community
plugin store.

**Connect to PC is where it hurts.** Pairing still works (the SPAKE2/SSH protocol in
`docs/connect-to-pc-protocol.md` has not changed since 2026-11-11). But after pairing, the phone uses the PC's bridge
as if it were its own, and the app expects the bridge version to equal its own (`data/remote/BridgeInfo.kt`: "its
version, which must be the app's version"). Against the 1.1.6 fork the phone shows an old-bridge warning, and every
newer route fails: Antigravity cards that load their diff on open (`/api/agy/step`), the needs-you state
(`/api/attention`), DeepSeek Harness, multi-file HTML sites, Troubleshoot's report, and so on.

## Decision (proposed)

**One source: `agy_ide_bridge/`.** VS Code stops carrying its own copy. The few PC-only parts of the fork move into
`agy_ide_bridge` behind flags, so the same code runs on the phone, on a server and next to VS Code. The VS Code
build compiles the bridge from the app repo and embeds the same `version.json`, so the PC bridge always has the app's
version.

Not chosen:
- *Keep the fork and copy changes by hand.* That is what happened; 15k lines of drift in three weeks.
- *Git subtree/submodule of the bridge inside antigem-vscode.* Still two places to commit; the bridge lives with the
  app (its version, its Gradle copy step, its tests).

## What moves from the fork into `agy_ide_bridge`

| Fork piece | Where it goes | Notes |
|---|---|---|
| `pkg/procgroup` (`Setup`, `Terminate`, `HideConsole`, unix + windows files) | new `agy_ide_bridge/pkg/procgroup` | Replaces the direct `syscall.SysProcAttr{Setpgid}` / `syscall.Kill(-pgid, …)` in `hub/manager.go`, `opencode/manager.go`, `codex/manager.go`, `dsh/manager.go`. Without this the bridge does not build for Windows. |
| `pkg/nativehost` + the `--native-host` / `chrome-extension://` dispatch at the top of `main()` | new `agy_ide_bridge/pkg/nativehost` | Harmless on the phone (Chrome never starts it there). |
| `--no-agy-patch` | `main.go` + `pkg/hub` | Desktop: never patch the agy binary; the hub keeps `x-codeium-csrf-token`. |
| `--agy-data-dir <name>` | `main.go` | Which `~/.gemini/<name>` history the hub uses (antigravity-cli / antigravity / antigravity-ide). |
| Fork-only response shapes the VS Code host relies on (e.g. `/api/claude/sessions/{id}/subagents` returning `SubagentSummary` with `background`, `finished`, `running`, `tool_use_id`) | merged into the app bridge's handlers, as extra fields | The app's own client ignores unknown fields; nothing changes for the phone. |
| `pkg/*/crew.go` changes | dropped | Crew is removed from VS Code (see 04-teams.md). |

## How VS Code builds it

- `antigem-vscode/scripts/build-bridge.sh` builds from `${ANTIGEM_BRIDGE_SRC:-../agy_ide_bridge}` (antigem-vscode
  sits inside the app repo folder), after copying `../version.json` into `pkg/buildinfo/` like
  `scripts/agy_ide_bridge_builder.sh` does. Output names stay `bin/antigem-bridge-<target>`, so `BridgeManager.ts`
  and packaging do not change.
- Targets stay the same five: linux x64/arm64, darwin x64/arm64, win32 x64 (`CGO_ENABLED=0`).
- The extension's About/Settings shows the bridge version next to the extension version.
- After the switch, `antigem-vscode/bridge/` is deleted.

## Steps

1. **API audit.** List every bridge route and field the VS Code host uses (`grep -rhoE "['\"\`]/api/[A-Za-z_/-]+" src`,
   about 90 uses: Claude 56, OpenCode 7, MCP 7, agy 5, Codex 4, rest small) and compare request/response with the app
   bridge. Write the differences down before changing code.
2. **Port the PC pieces** (table above) into `agy_ide_bridge`. Compile check for all five targets
   (`GOOS=windows/darwin/linux go build ./...` into a temp dir, one at a time).
3. **Make the app bridge desktop-safe.** 13 files mention Android/Termux paths (`git/service.go`, `hub/manager.go`,
   `hub/webproxy.go`, `hub/agy_linux_build.go`, `handlers/handlers.go`, `handlers/agy_accounts.go`,
   `handlers/debug_report.go`, `security/security.go`, `claude/config.go`, `claude/handlers.go`, `checkpoint/git.go`,
   `relocate/relocate.go`, `androiddns`). Most are already guarded because the bridge runs on Linux servers; check each for
   macOS/Windows.
4. **Switch the VS Code build** to the shared source; run the extension against it on the test ports (1254/1255, see
   the "installed copy" testing note) and walk every feature: four agents, subagents, MCP, plugins, checkpoints,
   memory, phone pairing.
5. **Phone test:** pair the phone with the PC, check the version matches (no old-bridge warning), open an
   Antigravity chat and expand a step card (lazy `/api/agy/step`), a Claude chat with pictures, Troubleshoot report.
6. Delete `antigem-vscode/bridge/`.

## The Windows / macOS fixes, and why Android stays the same

The fork's PC fixes are almost all in one commit, antigem-vscode `442aa72` ("Fix to make it proplery work in macos
and windows", 2026-11-11, ~400 lines in 20 files), plus `pkg/procgroup` and `pkg/nativehost`. None of them is in
`agy_ide_bridge` today (checked: `lookPathWindows`, `PrependPath`, `agyFileName`, `keychainCredentials`, `rg --json`,
`install.ps1`, `/opt/homebrew`, `sandbox-exec`, `HideConsole`, Codex darwin builds, `gitCommand`: 0 hits). They are
ported from that commit, not worked out again:

- **Windows:** `agy.exe`/`claude.exe` names and `exec.LookPath` with PATHEXT; `Path` spelled that way with `;`
  (`config.PrependPath`); no `sh`, so agy and git start directly; Claude installs with PowerShell (`install.ps1`),
  Codex install says to use npm; no console windows (`procgroup.HideConsole`); stop = kill the process tree; file
  search with `rg --json` (`C:\…` broke the `path:line:text` split); Chrome starting the native host itself.
- **macOS:** `/opt/homebrew/bin` lookup (editors started from the Dock lack it); Claude login from the Keychain;
  sandbox check with `sandbox-exec`; Codex darwin download.
- **Also needed now, newer than the fork:** 12 Unix-only process calls (`Setpgid`, `syscall.Kill(-pgid)`) in the hub,
  OpenCode, Codex and dsh managers, and dsh's own spawns. Today `agy_ide_bridge` does not even compile for Windows
  because of them. dsh on Windows may say "not supported on Windows yet" until tested (like Codex install there).
- The fork's other bridge work (memory, agent skills, crew.go) already went into `agy_ide_bridge`, which has the newer
  versions. 012e081's "a `--x-bin` path is the only place looked at" says "like the app": confirm in the audit.

**Android rules for every change in the merge:**
1. Go compiles only the current OS's files: the Android binary contains no `_windows.go` / `_darwin.go` code.
2. OS-specific code is a `_windows.go` / `_darwin.go` file, or an `if runtime.GOOS == "windows"` / `"darwin"` branch
   whose `else` is today's code unchanged. On Android `runtime.GOOS` is `"android"`.
3. **Never** put PC code in a `_linux.go` file or behind `GOOS == "linux"`: Go also compiles `_linux.go` files for
   Android.
4. New flags (`--no-agy-patch`, `--agy-data-dir`, `--native-host`) are off unless passed; the app never passes them.
5. Three fork fixes change behaviour on every OS: ripgrep JSON search, Codex "new binary must start before it replaces
   the old one", and the procgroup switch. In the merge the first two apply to Windows/macOS only (Android keeps its
   old code); moving them to Android is a separate, phone-tested change later. The procgroup switch keeps the exact
   same calls on Unix/Android (`procgroup_unix.go`), it only moves them.
6. One commit per step: (a) procgroup + call sites, (b) Windows/macOS branches, (c) flags + native host, (d) VS Code
   build switch, (e) delete the fork.
7. Checks: the bridge's Go tests; compile for android/arm64 and android/amd64 (the app's builder script) and for the
   five desktop targets; then a phone run with a **debug** build (never release): every agent chats, Stop and kill,
   hub start/stop, git diff and checkpoints, file search, Codex and dsh install, Connect to PC.

## Risks

- The app bridge does things a PC must not do: patch agy, relocate Termux `.deb`s, Android DNS/certs. Each must stay
  behind its flag or its `GOOS == "android"` check; step 3 covers it.
- dsh on a PC needs its own install path (no Termux Node fixes): see 03-agents.md.
- A bridge change now affects both products at once. The app's Go tests plus a compile check for the five desktop
  targets become part of every bridge change.
