# antigem-web polish (2026-12-08)

The browser version (src/web + webview/src/web) made closer to VS Code, so people with little RAM or who code in
neovim can do their everyday work in a browser tab. Status: [ ] to do, [x] done (browser-tested on test ports), [~] partly.

## 1. Layout
- [x] New default for everyone, old saved layouts dropped (key antigem-web-layout4, older keys removed):
      side panel at the left edge | editor | chat; the chat list opens over the chat with ☰ (docked is a choice).
- [x] The editor keeps its room when every tab is closed (empty editor with the keys, × hides it; a file opening
      shows it again). No layout jump on closing the last tab (measured).
- [x] Terminal at the bottom spans the editor (VS Code's panel); with no editor, the chat group.
- [x] Ctrl/Cmd+B side panel, Ctrl/Cmd+J terminal (opens one when none; hiding keeps the shells), Ctrl/Cmd+Shift+E
      Files, Ctrl/Cmd+Shift+G Changes. In a terminal Ctrl+J / Ctrl+B are the page's at the shell prompt, the program's
      in full-screen programs (nvim, tmux, htop).
- [x] Side panel tabs are icons: Files, Changes (badge), Chats (the chat list inside the panel; the chat list beside
      the chat still works). Title of the tab beside the icons; × only when the panel is over the chat.
- [x] Chat list left or right of its chat: ⇄ button in the chat list header (also Layout menu, or drag the header).

## 2. File icons
- [x] Material Icon Theme 5.41.0 (MIT): scripts/gen-file-icons.mjs → web-assets/file-icons/*.svg (served as plain
      files, loaded when shown) + webview/src/web/icons/fileIconMap.gen.ts. Explorer, editor tabs, Go to file,
      Changes, Commits.

## 3. Changes (git), like VS Code's Source Control
- [x] Folding sections Staged Changes / Changes (untracked in Changes with U), counts, section actions.
- [x] Rows: icon, name tinted by status, folder grey, colored letter; hover: open file, discard, stage / unstage.
      Plain list by default; the list/tree icon switches (remembered).
- [x] Commit button: "Committing…" with a spinner; progress line while git works; "Commit all" asks first.
- [x] Branch menu (switch / create), Pull and Push buttons with ↓/↑ counts, Initialize a repository.
- [x] Commits pane at the bottom: folded by default, opens small, its top edge drags it taller; 30 commits a page
      (more on scroll / Load more); a commit opens to author, hash (copy), body and files; a file shows that commit's
      diff (parent ↔ commit), its icon opens the file.
- [x] Diff tab: "Open file" for every diff: the file opens in the diff tab's place.
- [x] One-column diff: added lines were red in the old-line-number column (Monaco's placeholder there uses the
      "deleted" color): now green (web.css). Minimap off by default (editor prefs key antigem-web-editor-prefs2).
- [x] Files tree: git colors + letter on changed files, a dot on folders with changes; refreshed after saves.

## 4. Dropping files from other apps
- [x] On Files (folder under the pointer): written there (asks before replacing), folders included.
- [x] On the editor: pictures / text open in a tab without saving anything.
- [x] On the chat: attached (uploaded to the server's uploads folder; pictures as pictures).
- [x] Explorer rows drag into the chat (chip), the editor (open), the terminal (path typed), onto a folder (move, Undo).

## 5. Markdown
- [x] .md tabs: Preview button (chat's renderer, follows edits, remembered per tab).
- [x] A .md link clicked in the chat: rendered overlay with Edit / Copy / Reload / Close.

## 6. The antigem command and updates
- [x] `antigem` starts in the background by default; `--fg` / `--foreground` (or ANTIGEM_WEB_FOREGROUND=1) in the
      terminal; `--bg` still works with a note. Unknown options / several folders / a missing folder: an error.
- [x] Already running on that port: prints its link (and a downloaded update's note).
- [x] `agm` link beside `antigem` (left alone when another agm exists); Windows: agm.cmd.
- [~] Windows stays in its window (no background there yet: cmd quoting cannot be tested here).
- [x] Every start checks for a newer version (then every 6 h); restart dialog says everything stops and the page reloads.

## 7. Codex: reply finished but the chat still shows the working animation
- [x] CodexBackend: a chat read that began before the turn ended no longer brings the turn back (read again);
      replayed socket events no longer skipped after a drop during replay.
- [x] Browser, all agents: after the page's socket reconnects the page sends `ready` with its chat (the server's new
      view showed nothing live before: spinner until reload).
- [x] A prompt the host never lists (Codex /compact, /review…) no longer keeps the chat busy after the reply ends.
- [ ] Not live-tested with a real Codex turn (needs a Codex login on the test ports).

## 7b. Later asks (2026-12-08 evening)
- [x] Sticky scroll off by default; editor ⋯ menu: Minimap / Sticky scroll / Preview tabs toggles (editor/prefs.ts).
- [x] Shift+click (Files, Changes, Commits) or Enter opens a tab that stays; a plain click is a preview tab.
- [x] Files header buttons (new file / folder, collapse) always visible.
- [x] Theme: Discord for every web user once (kv web.themeDefault), their picks after that stay.
- [x] Fresh start opens the page in the browser (--no-open / ANTIGEM_WEB_NO_OPEN: not; needs a screen) and copies
      the link to the clipboard; not after "Restart now"; an already-running copy only prints its link.
- [x] Frozen extra pets: the pet canvas was not wiped when the pixel ratio changed with the same canvas size (browser
      zoom, another screen); now it is (Pet.tsx, shared with VS Code).

## 7c. Chats (2026-12-08 night)
- [x] A reload brings back the tab's open chat (sessionStorage per tab; a new tab: the last chat, localStorage); a chat
      that is gone falls back to a new chat.
- [x] Project picker (shared with VS Code): compact one-line rows, chat-count pill, filter box + arrow keys.
- [x] Chat tabs: the header's first icon (and "Open in editor" in a chat's ⋯ menu) opens the chat again as an editor
      tab beside the files (a new chat: another new chat). Each tab is the chat's own page in an iframe
      (?embed=chat&tab=<key>#chat=<id>&agent=…): live, its list only as an overlay (☰), no panel / editor / terminal /
      pet / notices; reports title + "replying" to the tab; passes file / terminal / chat-tab actions and Ctrl+B / J /
      P / ` / Shift+E / G up to the main page. Chat tabs come back after a reload (loaded when first shown).
- [ ] Live test with real agents in two chat tabs at once (the test server has no agent installed).
- [x] Which folder the side panel shows: the main chat's, unless picked by hand (per browser tab, sessionStorage
      antigem-web-files-root): the Files header's folder switcher (follow the main chat / the chat tabs' folders /
      recent projects / another folder) or "Show in Files" in a chat's ⋮ menu (main chat and chat tabs; web only);
      📌 in the panel header goes back to following. A chat tab's new-chat folder is its own (it no longer moves the
      main page's new chat through the shared lastProject).

## 8. Finishing touches, performance
- [x] Big folders: 400 rows at a time ("Show more"); Changes: 500 per section. 3000-file folder opens in ~250 ms.
- [x] Tree: arrow keys, Enter keeps the tab; the file in front is revealed in the tree.
- [x] Tab icon (favicon). Idle page: no long tasks.

## Testing
Test server only on ports 1280/1284/1286/1287 with HOME=/tmp/agweb-home ANTIGEM_WEB_HOME=/tmp/agweb-test (never the
installed ~/.antigem-web, never VS Code's 1244-1247). Launcher tests: install a local package into a temp HOME
(ANTIGEM_WEB_TARBALL, ANTIGEM_WEB_BIN) on ports 1290-1297. Browser checks with the AntiGem browser MCP in an own tab.
