[← AntiGem for PC](../../README.md) · [Features](features.md) · [Browser version](browser.md) · [Reference](reference.md) · [Privacy](privacy.md)

# AntiGem in your browser (no VS Code)

AntiGem also runs as a normal web page, with no VS Code needed. You start it with one command (`antigem`, or `agm`)
and it opens in your browser. It is the same app with the same agents and chats, laid out like VS Code, so the
everyday work needs no editor at all (handy on a small machine, or next to neovim):

![AntiGem in the browser: Files with git colors, a file open, a new chat](../../media/screenshots/browser.jpg)

- **Side panel** (left; Ctrl+B): **Files** (VS Code's file icons, git colors, new / rename / delete, drag & drop),
  **Changes** (git: stage, discard, commit, pull, push, branches, and the commit history with each commit's files),
  **Chats** (the chat list). The folder name on top switches to another chat's folder or a recent project.
- **Editor** (Monaco, VS Code's own editor): file, diff and Markdown tabs; Ctrl+S saves; a file changed on disk is
  never overwritten without asking; unsaved text survives a reload. Ctrl+P finds a file.
- **Chats side by side:** the header's "open in a new tab" button puts a chat (or another new chat) in an editor tab;
  each runs live on its own.
- **Terminal** (Ctrl+J): real shells in tabs, at the bottom, a side, or floating; they keep running across reloads.
- **Drop files** from other apps on Files (copied there), the editor (just shown) or the chat (attached).
- **Your layout:** drag the lines between parts, drag a header to move a part, or use the Layout button. The chat
  list can sit beside the chat or open over it (☰, the default).
- **It runs next to VS Code** with its own ports and settings; both see the same chats.

**What you need:** Node.js 20 or newer, and the agent CLIs you want to use (`agy`, `claude`, `codex`, `opencode`).
Nothing is compiled on your computer: the download holds the finished programs (about 10 MB, only the one for your
system).

## Linux

1. **Node.js 20 or newer.** Check with `node -v`. To install it:
   - Arch: `sudo pacman -S nodejs npm`
   - Fedora: `sudo dnf install nodejs`
   - Debian / Ubuntu: the packaged version can be too old; take it from [nodejs.org](https://nodejs.org/en/download)
     or with [nvm](https://github.com/nvm-sh/nvm).
2. **Install AntiGem:**
   ```sh
   curl --connect-timeout 4 -fsSL https://raw.githubusercontent.com/antigem/antigem_for_pc/master/install-web.sh | sh
   ```
3. **The `antigem` command** goes to `~/.local/bin`. If that folder is not on your PATH yet, the installer says so and
   prints the line to add for your shell, for example:
   ```sh
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.bashrc
   ```
   Then open a new terminal.
4. **Start it** in a project folder and open the link it prints:
   ```sh
   cd ~/my-project
   antigem
   ```

## macOS

1. **Node.js 20 or newer:** `brew install node`, or the installer from [nodejs.org](https://nodejs.org/en/download).
2. **Install AntiGem** (Intel and Apple silicon):
   ```sh
   curl --connect-timeout 4 -fsSL https://raw.githubusercontent.com/antigem/antigem_for_pc/master/install-web.sh | sh
   ```
3. **The `antigem` command** goes to `~/.local/bin`, which macOS does not put on the PATH by itself. Add it once (zsh,
   the default shell), then open a new terminal:
   ```sh
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   ```
4. **Start it:** `cd ~/my-project && antigem`, then open the link it prints.

## Windows 10 / 11

1. **Node.js 20 or newer:** `winget install OpenJS.NodeJS.LTS`, or the installer from
   [nodejs.org](https://nodejs.org/en/download).
2. **Install AntiGem** in PowerShell:
   ```powershell
   irm https://raw.githubusercontent.com/antigem/antigem_for_pc/master/install-web.ps1 | iex
   ```
3. **The `antigem` command** goes to `%USERPROFILE%\.antigem-web\bin`, and the installer adds that folder to your PATH.
   Open a **new** terminal window so it sees it.
4. **Start it:** `cd C:\path\to\my-project`, then `antigem`, and open the link it prints.

The Windows installer is new and has not been tested on a Windows PC yet. Windows on ARM runs the x64 build.

## Using it

- **The link:** it looks like `http://127.0.0.1:1270/?token=…`.
  - The key in it keeps other websites from reaching your agents. The browser remembers it after the first visit.
  - `antigem --key` prints the link again.
- **`agm`** is the same command, shorter to type (`agm`, `agm --stop`, …).
- **It runs in the background** (Linux / macOS): `antigem` prints the link, opens it in your browser, copies it to the
  clipboard (paste it if no page opened) and gives the terminal back; closing the terminal keeps AntiGem running.
  Typing `antigem` again while it runs only prints the same link. `--no-open` leaves the browser alone.
  - `antigem --ps` lists the ones running in the background (port, folder, link).
  - `antigem --stop` stops it. With several running: `antigem --stop <port>` or `antigem --stop all`.
  - `antigem --fg` (or `--foreground`) runs it in the terminal instead; Ctrl+C stops it. On Windows it always runs in
    its terminal window.
  - (`--bg` from older versions still works: it is the default now.)
- **Updates come by themselves.** Each time it starts (and every few hours after that) it looks for a newer version and
  downloads it in the background. The page then offers **Restart now** (everything running in AntiGem stops: chats,
  agents, terminals; the page reloads by itself), or the new version starts the next time you start `antigem`.
  Other ways:
  - `antigem --update` (or `antigem update`) updates right away when there is a newer version.
  - `antigem --auto-update off` stops the automatic downloads.
- **Uninstall:** `antigem uninstall`. Your settings stay in the AntiGem web folder (see below) until you delete it.
- **Options** (`antigem --help` lists them all):

  | Option | What it does |
  |---|---|
  | `antigem <folder>` | Start in that project folder (default: the current folder) |
  | `--port <n>` | The page's port (default `1270`) |
  | `--no-open` | Don't open the page in your browser (it opens by itself when the computer has a screen) |
  | `--host 0.0.0.0` | Let other devices on your network open it (they need the link with its key) |
  | `--bridge-port <n>`, `--mcp-port <n>`, `--preview-port <n>` | Other ports (defaults `1274` (its hub uses the next one), `1276`, `1277`) |
  | `--new-key` | Make a new key (old links stop working) |
  | `--no-update` | Do not look for a newer version this time |
  | `--verbose` | Print the log in the terminal too |

**Where things are:**

| | Linux / macOS | Windows |
|---|---|---|
| Command | `~/.local/bin/antigem` | `%USERPROFILE%\.antigem-web\bin\antigem.cmd` |
| Program | `~/.antigem-web/app` | `%USERPROFILE%\.antigem-web\app` |
| Settings, key, logs | `~/.antigem-web/state` (log: `server.log`) | `%USERPROFILE%\.antigem-web\state` |

**Differences from the VS Code version:**
- File links in chats open in the page's own editor, and *Run in terminal* runs in its Terminal panel.
- Attached files are copied from your browser to the computer AntiGem runs on.
- Desktop notifications come from the browser. Allow them once: *Settings → Notifications → Send a test notification*.
- While AntiGem is also open in VS Code, VS Code runs the Teams members, so team messages are never answered twice.
  The browser version takes over when VS Code closes.
- With `--host 0.0.0.0`:
  - Anyone with the link can use your agents, so share it only on networks you trust.
  - Interactive Apps and videos in chats do not load on the other device yet.
