# 05 · Pets, themes & wallpapers, home page, plugins, settings search

## A. Pets (with running-chat info, no notifications)

**App now** (`app/.../ui/components/pet/`, ~9 400 lines; commits 2026-11-25 eight pets, ada14c71 waiting chats +
double-tap, 1b0b6951 glance panel, 184868b2 picture pets + `pet_mcp`, 7c254a73 Pet Store, 78658581 community pets):
- `PetSim.kt` (1 225 lines): the brain: drag, fling, tap, double-tap, menu, sleep, cues.
- `PetArt.kt`, `PetKinds.kt` (+ `PetSettings`), one drawer per pet: Gemmy, Kitsu, Frost, Beep, Mochi, Cinder, Mist,
  Lotl, plus the PACK kind (picture pets).
- `PetAttention.kt`: badge and cues from waiting chats / pet events.
- `PetGlance.kt`: chips for waiting and working chats with their status and step, Approve / Deny, answers, Open / Stop.
- `pack/`: manifest, import (dsh-Go and Codex packs), sprite art and frames, `PetMcp`, `PetPacks`, `PetStore`.
- Settings → Pets (`PetsSettingsScreen.kt`, edit page) and `PetStoreScreen.kt`; format in `docs/pets/pack-format.md`;
  Teams hooks in `docs/teams/07-pets.md` (member faces are pets).
- Android-only, not ported: over-other-apps windows (`PetFloating.kt`, `PetHandover`), haptics, battery/FPS rules,
  `PackBaker`/`PackAtlas` memory paging, every notification part.

**VS Code now:** Gemmy only (`webview/src/components/Gemmy.tsx`, `webview/src/gemmy/{sim,draw}.ts`), a port of the
old Gemmy-only sim, switched in Settings → Appearance.

**Port:**
1. Replace `webview/src/gemmy/` with a TS port of `PetSim` and the nine drawers (Canvas2D), `PetKinds`, pet settings.
   Settings → Pets page (pick, edit, size, behaviour).
2. **Running-chat info without notifications:** a host → webview `attention` message, per chat: waiting / working /
   done / failed, current step, what it waits for. Built from the same chat state `src/core/notifications.ts` reads,
   but independent of notification settings (and no system notification is ever sent from it).
   - The pet shows a badge and cues for chats that wait for you or finished.
   - **Long-press (or right-click)** opens the glance popover: waiting and working chats, status, step, Approve /
     Deny / answer, Open, Stop (reusing the existing approval actions).
   - **Double-click** opens the chat that waited longest; the menu lists the others.
3. Picture pets: pack manifest + sprite player (the browser draws sprite sheets directly, no baking), import from
   dsh-Go / Codex packs (host unzip via `src/core/plugins/zip.ts`), `pet_mcp` on the extension's MCP server at `/pet`
   + preset tile.
4. Pet Store: the host reads the `antigem/antigem_pets` index, commit-pinned with SHA-256 (same rule as community
   plugins, B below).
5. Teams member faces use these pets (04).

Effort **L** (the art is ~3 000 lines; packs are M on their own). Watch: webview CSP for sprite images (data URLs or
`asWebviewUri`), drawing cost with several AntiGem views open, zero CPU when the pet rests.

## B. Themes and wallpapers: the same themes as the app

**App now** (`app/.../theme/AppTheme.kt` `BuiltInThemes.all`):
- light: antigem_light, lavender, sky, sakura, mint, linen, paper, solarized_light;
  **light with wallpaper:** mountain_mist, sunny_sky, green_meadow, seaside, desert_dawn, lavender_fields, autumn_leaves;
- dark: **discord** (the app's default dark), obsidian, the classic set, midnight_aurora, antigem_dark;
  **dark with wallpaper:** starry_night, nebula, moonlit_lake, ocean_dusk, firefly_forest, dune_night, neon_skyline,
  deep_sea, ember_peaks, winter_night, twilight_peaks;
- `RECOMMENDED_COUNT = 3`, a picture badge for wallpaper themes, a custom-theme badge;
- wallpapers are **drawn in code** (`ThemeArt.kt` + `ThemeExtras.kt`, ~1 300 lines, seeded `java.util.Random`);
  `AppTheme.wallpaper` (`art:<id>` or `image`) + `wallpaperFade`; `ChatWallpaper.kt` (none / theme / your own picture,
  fade with a minimum, soften); **one shared image behind every page** (`PageWallpaperCache`, 6293c239);
  `ChatWallpaperCard.kt`, `WallpaperThemesIntro.kt`;
- `lightTerminal()` for the light wallpaper themes (82c99214);
- Theme MCP: `theme_wallpapers` + `wallpaper`, `wallpaper_image`, `wallpaper_fade` params.

**VS Code now:** `webview/src/themes.ts` (same seeded derive, Midnight Aurora) plus VS Code-only themes
(vs_dark_modern = default dark, vs_dark, vs_dark_plus, one_dark_pro, github_dark, monokai, the live "VS Code" theme);
`Themes.tsx` has the custom badge; theme MCP in `src/core/mcp/theme.ts` + `themeTokens.ts` (11 tools).

**Gap:** discord, all 18 wallpaper themes, the wallpaper fields, wallpaper drawing, your-own-picture card, one shared
wallpaper on all pages, `theme_wallpapers` + params, recommended marks, the intro, `lightTerminal` overrides.

**Port:**
1. **One source for the theme list:** a small generator script reads the seeds from `AppTheme.kt` and writes
   `webview/src/themes.app.json`, which `themes.ts` loads next to the VS Code-only themes. Run it whenever the app's
   themes change. (Making the app itself read that JSON is a bigger, separate decision.)
2. **Same pictures, pixel for pixel:** port `ThemeArt.kt` / `ThemeExtras.kt` to Canvas2D with a 48-bit LCG that is
   identical to `java.util.Random`, so every seed draws the same scene. Two `PathOperation` uses need a clip-based
   equivalent.
3. Render the wallpaper once per size into a shared background image (the `PageWallpaperCache` equivalent) used by the
   chat, the drawer, settings and the Teams pages.
4. Settings → Themes: wallpaper badge, recommended marks, "Chat wallpaper" card (none / theme / your own picture, Fade
   slider, Soften switch), the intro card.
5. Theme MCP: `theme_wallpapers` and the three params.
6. Keep the VS Code-only themes. **The default theme does not change** (user decision).

Effort **M** (colours S, art M).

## C. Home page: the new agent chooser

**App** (6e783adb, 2026-12-01; `ui/components/AgentPicker.kt`): a row of round badges (AGY / CC / OC / CX / DS),
each in the agent's colour with its name below, a ring on the chosen one, a cut-out status dot, sideways bounce
scroll; pinned at the **bottom** of the empty chat with the greeting or setup card centred above; typed text carries
over when you switch agent. With Teams: "or chat with a team member" faces under it (`MemberStrip`).

**VS Code:** `Feed.tsx` `EmptyChat` uses `AgentPicker` from `AgentStatus.tsx:171`: text chips with a dot, at the top.

**Port** (webview only, S): badges, pinned to the bottom, draft carried over, the DS badge once dsh exists, member
faces once Teams exists.

## D. Plugins and the community store

**App:** bridge `pkg/plugins/approvals.go` (a plugin in `~/extensions` runs only after its id + file hash were
approved), `community.go` (`community-plugins.json`: items stay in their makers' repos, installed at a pinned commit
with SHA-256), `repo.go` records one commit per install; `http.go`/`manager.go` gain `NeedsApproval`, `Commit`,
`Upstream`; every install/update asks first; "Community · by @owner"; default repo moved to `antigem/antigem_plugins`.

**VS Code:** fork lacks `approvals.go` and `community.go`; `repo.go`, `http.go`, `manager.go` differ; `agentskills.go`
differs by ~478 lines (per-agent skill/MCP on-off); `src/core/plugins/repos.ts` still lists
`Santoshkurmi/antigem_plugins`; no install consent dialog.

**Port:** comes with the shared bridge (01); then host: `owner` / `upstream` on `RepoPlugin`, "Community · by @owner"
label, consent dialog before install/update, default repo `antigem/antigem_plugins`. Mini-app store: skip (VS Code has
no mini apps). Effort S–M.

## E. Settings search

**App** (64c599fd, 86568cfe): `ui/settings/search/`, index generated at build time from `SearchableSetting` tags;
a result scrolls to its row and flashes it; Jarvis-key rows show the live value or a switch.

**VS Code:** host settings pages are already data (`SettingsPage` → items with `id`, `label`, `description`), only
Appearance/Themes in `Settings.tsx` are hand-written. So no tags and no build step: the host walks its pages at run
time (agent pages from their last build), plus a short static list for the local pages. Search box at the Settings
root; a result opens the page, scrolls to the item `id` and flashes it. Effort M.

## F. Smaller app features worth taking

| Feature | App | Port | Effort |
|---|---|---|---|
| Custom Jarvis avatar: a picture per state, crop, size | e9395a91 | Jarvis orb in VS Code | M |
| Chat backups for all agents | 6cc2d3fe, `ChatBackups.kt`, `ChatBackupsDialog.kt` | host zips each agent's folders (`.claude`, `.codex`, `.gemini`, opencode); Windows paths differ | S–M |
| Safety risk guide | 62ac9822, `docs/safety.md`, `SecurityReviewDialog.kt` | first-run dialog + `DocPage` | S |
| Whole-UI text size | 58beace5 | a UI zoom next to the chat `fontScale` | S |
| Show cost under each reply | `ReplyCostSetting.kt` | Appearance switch (see 02) | S |
| Texts | `en.json` (10 914 strings) | do **not** adopt `L.*` wholesale; copy the English for the Teams, Pets and Themes ports so wording matches | — |
