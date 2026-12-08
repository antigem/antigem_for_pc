# AntiGem for VS Code

**One chat for all your coding agents.** AntiGem puts **Antigravity (agy)**, **Claude Code**, **Codex** and
**OpenCode** in one sidebar inside VS Code. They share one chat UI, one chat list and one settings screen. You can
use them one at a time or all at once.

It is the VS Code version of the [AntiGem Android app](https://github.com/Santoshkurmi/antigem), with the same look,
animations and features, adapted to the editor. With **Connect phone**, the app on your phone can use the agents
running here (the same chats on both), and the [AntiGem Browser Bridge](https://github.com/Santoshkurmi/antigem-browser-extension) Chrome extension lets agents use your
real browser.

**Install:** [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=santoshkurmi.antigem-vscode-extension) · [Open VSX](https://open-vsx.org/extension/santoshkurmi/antigem-vscode-extension) (for VSCodium, Cursor, Windsurf and other VS Code
based editors). Or search **AntiGem** in the Extensions view.

![AntiGem next to the editor: a chat about the open file, with the file attached as a chip](media/screenshots/vscode-chat.png)

<p>
  <img src="media/screenshots/vscode-chat-list.png" width="49%" alt="The chat list with every agent's chats">
  <img src="media/screenshots/vscode-choose-agents.png" width="49%" alt="First start: choose your agents">
</p>

---

## What's new in 0.3.0

AntiGem for VS Code now matches the Android app much more closely:
- **[Teams](#teams-ai-colleagues):** AI members you work with like colleagues: their own chats, teams with a lead,
  group chats, tasks with reviews and reports, routines you set, and templates you can share with the phone.
- **[Pets](#pets):** Gemmy and 7 more drawn pets, or your own picture pets, float over the chat and follow every chat
  for you.
- **The app's themes:** the whole theme gallery, drawn wallpaper scenes, or your own picture behind the chat.
- **Richer chat cards:** pictures with a gallery, file paths you can open, line numbers, diffs, and each reply's API
  calls and cost.
- **More per agent:** Antigravity's preset, thinking level, context meter, `/context` and `/compact`; provider chips;
  OpenCode effort and thinking; Codex custom providers; your own on/off switches for each agent's skills, MCP servers
  and plugins.
- **Settings search, an app text size, a custom Jarvis avatar,** and a one-time security review.
- **One bridge:** the extension now uses the app's own bridge, so the phone's *Connect to PC* always matches.

## Supported agents

| Agent | What AntiGem uses | You need |
|---|---|---|
| **Antigravity (agy)** | The Antigravity CLI's hub, the same backend as the Antigravity IDE | `agy`, signed in to your Google account |
| **Claude Code** | The `claude` CLI | `claude`, signed in (Claude subscription or API key), or a custom Anthropic-compatible provider |
| **Codex** | The `codex` CLI (`app-server`) | `codex`, signed in with ChatGPT or an API key |
| **OpenCode** | The `opencode` CLI (`opencode serve`) | `opencode` with at least one provider configured |

You only need the agents you want to use. On first start AntiGem asks which ones to show.

- **Install the CLIs from AntiGem:** each agent's *Account & CLI* page shows the version and sign-in state, and has
  Install / Update buttons that install the vendor's official build.
- **Custom CLI locations:** set them under *Settings → Agents*.
- **Antigravity chat history:** AntiGem shows your **Antigravity IDE** history by default. You can switch to the
  Antigravity app's history, or the agy CLI's, under *Settings → Antigravity → Chat history*.
- **Antigravity connection:** gRPC by default. *Settings → Antigravity → Account & CLI → WebSocket connection* switches
  to the hub's WebSocket instead (a preview, off by default; it never switches by itself).

## Features

### Chat
- **Live replies:** streaming answers, collapsible thinking, and a card for every tool call (commands, file edits with
  diffs, searches, web fetches, MCP calls) with its status, output and duration.
  - Cards show pictures (click for a gallery), file paths you can open, line numbers and folding.
  - Runs of thinking and tool calls fold into one progress pill (*Settings → Appearance → Group Agent Steps*).
  - Under each reply: tokens, cache and time for every API call, and the cost if you turn on *Show cost*.
- **Approvals and questions:**
  - Allow once, always, or deny.
  - Answer the agent's multiple-choice questions.
  - Review plans before they run.
- **Rich content:**
  - Markdown with syntax-highlighted code.
  - **LaTeX math** (KaTeX).
  - **Mermaid diagrams**.
  - Tables, images and links.
- **Run code blocks:** ▶ runs a shell block in an *AntiGem* terminal. Long output and diffs open in an editor tab.
- **Live pages in the chat:** an `html_app` block runs as an interactive page right in the chat, including sites of
  several files.
- **Your prompts:** the *Prompts* chip lists what you asked in a long chat and jumps between them.
- **Edit and retry:** edit an earlier message and continue from there, or regenerate a reply. With Claude Code you
  can also restore the files changed since that message.
- **Queue messages:** send while the agent is still working; your message waits its turn.
- **Per-chat controls:** model, reasoning effort, thinking, permission mode and fast mode, depending on what the
  agent supports.
  - **Antigravity:** permission preset, thinking level, how full the context is, `/context` and `/compact`.
  - **Claude Code and OpenCode:** chips to switch between your third-party providers.
  - **OpenCode:** each model's effort and thinking variants.
  - **Codex:** your own OpenAI-compatible providers, with an option to present them as the official Codex client.
- **Sign in from the chat:** a signed-out agent signs in right there, without a trip to Settings.
- **Models with usage limits:** the model picker shows each plan's remaining quota (5-hour and weekly windows) and
  when it resets.
- **Slash commands:** each agent's own commands plus your custom commands. A *global context* can be added to every
  message.
- **Compaction:** when a conversation is compacted, a *Context Memory* card shows the summary at the point where it
  happened.
- **Subagents:**
  - Claude Code subagents and Antigravity subagent chats appear nested under their chat in the sidebar.
  - Open one to read its full run (read-only). Rename or delete Claude Code subagent chats.
  - Background agents show live status, then their final report.

### Built into VS Code
| What | How |
|---|---|
| Selection → chat | Select code: the composer offers it as a chip (`file.ts:12-30`), included by default; ✕ removes it |
| Add selection / file | `Ctrl+Alt+K` (`Cmd+Alt+K` on macOS), or right-click → *Add Selection to AntiGem Chat* / *Add to AntiGem Chat* (editor, editor tab, explorer: files and folders) |
| `@` mentions | Type `@` in the composer: open editors first, then workspace files and folders (fuzzy) |
| Drag and drop | Drag files or folders from the explorer onto the chat (hold `Shift`, as in every VS Code webview) |
| Paste images | Paste a screenshot straight into the composer |
| Focus the chat | `Ctrl+Alt+G` (`Cmd+Alt+G`); new chat with `Ctrl+Alt+N` (`Cmd+Alt+N`) while the chat has focus |
| Chats side by side | ⋮ → *Open in editor tab*: each chat in its own tab, the sidebar keeps working |

### Chat list
- **One list:** chats of every agent together, with agent tabs, grouped by project folder.
- **Search:** finds titles and what was said in the chats.
- **Chat actions:** rename, archive, fork, delete, and export as **Markdown** or **standalone HTML**.
- **New chats:** a project picker, with the current workspace folder first.
- **Power button:** stops the bridge and the agents when you are done.

### Settings, all inside the sidebar
No trips to the VS Code settings page. Everything is in AntiGem's own settings:
- **Agents:** choose which agents to show and where their CLIs are.
- **Each agent's own pages:** account and CLI, models, MCP servers, and more. For Claude Code, for example:
  permissions, `CLAUDE.md` memory, plugins and custom providers.
- **MCP servers for every agent:**
  - Server status, tool counts, Test and Refresh.
  - One-tap **presets** (see below), or add any stdio / HTTP / SSE server.
- **Chat:** custom slash commands and global context.
- **Your switches:** turn each agent's skills, MCP servers and plugins on or off.
- **Themes and wallpapers:** the app's whole theme gallery (over 40), drawn wallpaper scenes, your own picture behind
  the chat, light / dark / follow VS Code, and custom themes.
- **Appearance:** an app text size for every page, menu and dialog, and a separate chat text size.
- **Search:** the box at the top of Settings finds any setting; a result opens its page and shows where it is.
- **Pets, Teams and Jarvis** each have their own pages.
- **Bridge and connection.**

### Built-in MCP servers
AntiGem runs a few MCP servers of its own on `127.0.0.1`. Add any of them to any agent with one tap on its MCP page:

| Preset | What the agent can do |
|---|---|
| **Notes & To-dos** | Read and edit your notes and to-do lists. AntiGem has a Notes screen for them too. |
| **Theme** | Create, change and switch AntiGem themes and wallpapers |
| **Pets** | Make, change and choose the floating pet (picture pets too) |
| **Jarvis** | Let Jarvis hand tasks to your agents (see below) |
| **Browser** | Control Chrome through the AntiGem Chrome extension |
| **Plugin Developer** | Build, package, install and test AntiGem plugins |
| **Custom Plugin MCP** | Use an installed plugin's skills and tools |
| **Stitch** | Google Stitch UI design (your API key) |
| **Google Flow** | Veo and Imagen through the DeepX Chrome extension |

Team members get their own team tools automatically (see [Teams](#teams-ai-colleagues)); they are not a preset.

### Jarvis mode
A manager chat that works with your other agents:
- **Delegates:** it breaks a mission into tasks and assigns them to Antigravity, Claude Code, Codex or OpenCode chats.
- **Watches progress:** it follows each task, answers approvals and questions by your policy, and reports back.
- **Shows you everything:** a command strip with mission progress, a task board, event cards in the chat, an
  activity overlay and a Jarvis panel.
- **Your choice:** pick the Jarvis agent and model, its personality, the approval policy, and whether Jarvis chats
  appear in the list.
- **Custom avatar:** your own picture for each state instead of the robot, with crop and size (*Settings → Jarvis →
  Screen & look*).
- **Teams:** Jarvis can read your Teams, hand your request to a member or a team, and answer what waits on you, when
  you ask it to.

There is no voice on the desktop; everything else works like the app.

### Teams: AI colleagues
The app's Teams, in VS Code. A member is an AI colleague with a name, a face, a role and a personality you write,
running on the agent and model you pick. Open it from the people button at the bottom of the chat list.
- **Members as people:** each keeps its own memory, what it learned about you and its colleagues, and a life log, and
  is told "since you were last here" when you come back.
- **Chats:** message a member directly, or put several in a group or team chat. `@Name` asks one, `@all` asks
  everyone, and members can pull each other in.
- **Teams with a lead:** work for a team goes to its lead, who splits it into tasks for the others.
- **Tasks:** a board with owners, reviews by a colleague, questions back to you, and one report when it is done.
- **Growth:** 👍 / 👎 and "Tell them what was wrong" become lessons the member keeps; every change can be undone.
- **Routines:** work at set times, only the ones you add or accept (members can only suggest). They run while VS Code
  is open.
- **Templates and sharing:** start from Dev squad, Research desk or Review pair, or export a team as a
  `.antigem-team.md` file and import it here or on the phone. You pick each member's agent and model before anything
  is made.
- **Safety:**
  - Each member has an access level (talk only, read, edit, auto, full).
  - Outward actions (`git push`, publishing, sending messages) always ask you, at every level.
  - Everything that waits on you is in one *Needs you* list.
  - A daily budget limits the work members start by themselves.
- **No notifications:** the status bar, the chat list and the pet show what is going on.

### Pets
- **A floating buddy:** Gemmy and 7 more pets, drawn like the app's, over the chat. Pick one and change its look,
  size and behaviour in *Settings → Pets*.
- **It follows your chats:** a badge counts chats waiting for you, it reacts when one finishes or fails, a long press
  shows them with Approve / Deny, and a double-click opens the one waiting longest.
- **Picture pets:** your own PNG, GIF or APNG pets, the Pet Store, or pets imported from other apps. Ask an agent to
  make one with the *Pets* MCP.

### Browser control: the AntiGem Chrome extension
- **Your real browser:** agents can use Chrome (or Brave / Edge) through the bundled AntiGem Chrome extension and
  the *Browser* MCP.
  - The tools: tabs, page reading, clicks and typing, forms, screenshots, JavaScript, console and network logs,
    dialogs and file uploads.
- **Limits you control:**
  - Agents only act in tabs of the **“AntiGem” tab group**.
  - Any other tab asks you first.
  - Banking, payment and password-manager sites are blocked by default; the blocklist is editable.
  - A tab can be locked while the agent works on it, so stray clicks don't interfere.
- **Private connection:** Chrome talks to VS Code through **Chrome native messaging** and a per-user local socket.
  There is no open network port.
- **Setup:** *Settings → Browser*. Install [AntiGem Browser Bridge](https://chromewebstore.google.com/detail/antigem-browser-bridge/kbdjcdlfeoijcchepbldpldeaeijgibi) from the Chrome Web Store, then
  *Register with Chrome*. Without the Web Store: open the extension folder there and *Load unpacked* it in
  `chrome://extensions`.
- **Needed for:** the *Browser* MCP and plugins that use the browser (for example Google Flow). Everything else works
  without it. The VSIX ships a copy; its source is the [AntiGem Browser Bridge](https://github.com/Santoshkurmi/antigem-browser-extension) repository.

### Connect phone: use these agents from your phone
- **What the phone gets:** the [AntiGem Android app](https://github.com/Santoshkurmi/antigem) shows the same chats as this sidebar, live, with every
  agent, its subagents, images and files. A chat started on one side continues on the other.
- **Files both ways:** the app's Files screen gets a *This phone* tab next to this PC's files, to copy and move files
  and folders between them.
- **Terminal (optional):** with *Allow terminal from phone* on, the app's terminal and Run configurations open on this
  PC. Off by default.
- **Setup, once:**
  1. Turn on this PC's SSH server. *Settings → Connect phone* checks it and shows the steps: Linux `openssh-server`,
     macOS *System Settings → General → Sharing → Remote Login*, Windows *Settings → Optional features → OpenSSH
     Server* (and set the Wi-Fi to *Private*).
  2. *Settings → Connect phone → Start pairing* shows a 6-digit code for 2 minutes and announces this PC on the Wi-Fi.
  3. In the app: *Settings → Connect to PC → Add a PC*, pick this PC (or type the address shown here), type the code.
- **Security:**
  - The code is checked with SPAKE2: someone on the Wi-Fi cannot learn or guess it offline.
  - The phone logs in over SSH with its own key; no password is stored on the phone.
  - Its key is limited to reading the bridge token and tunnels to the bridge and hub ports (a shell only with the
    terminal option).
  - Nothing else listens on the network: the pairing port and its announcement exist only while pairing is open.
  - *Phones allowed: One* (the default) replaces the old phone when a new one pairs. *Remove* takes a phone's key out
    and restarts the bridge with a new token, ending a connection it has open.
  - On Windows, for an administrator account, adding the key asks for one admin (UAC) prompt: the key goes in
    `C:\ProgramData\ssh\administrators_authorized_keys`, as Windows' SSH server requires.
- The protocol: [docs/connect-to-pc-protocol.md](https://github.com/Santoshkurmi/antigem/blob/master/docs/connect-to-pc-protocol.md) in the app's
  repository.

### Custom plugins
- **Compatible with the app:** AntiGem plugins work here too. They are skills plus optional MCP tools.
- **Install:** from a ZIP, or from GitHub repositories (two community repositories are included), with update checks.
- **Use skills:** in any chat with `/plu:<plugin>:<skill>`. The popup browses plugins first, then that plugin's
  skills.
- **Plugin tools:** they reach your agents as an MCP server.
- **Build your own:** with the *Plugin Developer* MCP. Ask an agent to write, package, install and test a plugin for
  you.
- **You approve new code:** a plugin that is new in a folder, or whose files changed, stays off until you approve it.
  Community plugins say who made them.

---

## Getting started

1. Install AntiGem from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=santoshkurmi.antigem-vscode-extension) or [Open VSX](https://open-vsx.org/extension/santoshkurmi/antigem-vscode-extension).
2. Install at least one agent CLI: `agy`, `claude`, `codex` or `opencode` (or use *Install* in AntiGem's settings).
3. Click the **AntiGem** icon in the activity bar.
4. Pick the agents you want to use, then sign in to each one in its own CLI or from its *Account & CLI* page.
   A short security review comes once, after that: what agents can do on your computer and how to stay safe.
5. Start a chat. Pick the project folder, model and agent, then type.

AntiGem starts its local bridge automatically. All VS Code windows share one bridge, so chats keep running while you
switch windows.

## Use it without VS Code: AntiGem in your browser

AntiGem also runs as a normal web page, with no VS Code needed. You start it with one command in a terminal and open
the link it prints. It is the same app with the same agents and chats, plus a layout for big screens:

- **The chat list right beside its chat** (left or right of it). It takes room, or, set to *Overlay* in the Layout
  menu, ☰ opens it over the chat. ☰ folds a docked list away.
- **Files / Changes at one side of the window, the editor next to it,** the chat on the other side. Browse the project,
  see the git changes, then stage, unstage, discard and commit.
- **An editor next to the files:** files and diffs open in tabs (Monaco, VS Code's own editor). Edit and save with
  Ctrl+S. A file that changed on disk since you opened it is never overwritten without asking, a tab with unsaved
  changes asks before it closes, and unsaved text survives a page reload.
- **A terminal:** real shells in tabs, at the bottom, at a side or floating over the page (Ctrl+` shows it). They keep
  running when the page reloads or closes; closing a tab ends its shell.
- **A layout like VS Code's:** drag the lines between parts to resize them, drag a part's header to move it (the files
  and the editor move together; the chat and its list go to the other side), or use the Layout button in the top bar.
  Sizes and places are remembered.
- **It runs next to VS Code.** It has its own ports and settings, and both see the same chats.

**What you need:** Node.js 20 or newer, and the agent CLIs you want to use (`agy`, `claude`, `codex`, `opencode`).
Nothing is compiled on your computer: the download holds the finished programs (about 10 MB, only the one for your
system).

### Linux

1. **Node.js 20 or newer.** Check with `node -v`. To install it:
   - Arch: `sudo pacman -S nodejs npm`
   - Fedora: `sudo dnf install nodejs`
   - Debian / Ubuntu: the packaged version can be too old; take it from [nodejs.org](https://nodejs.org/en/download)
     or with [nvm](https://github.com/nvm-sh/nvm).
2. **Install AntiGem:**
   ```sh
   curl --connect-timeout 4 -fsSL https://raw.githubusercontent.com/antigem/antigem_vscode_extension/master/install-web.sh | sh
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

### macOS

1. **Node.js 20 or newer:** `brew install node`, or the installer from [nodejs.org](https://nodejs.org/en/download).
2. **Install AntiGem** (Intel and Apple silicon):
   ```sh
   curl --connect-timeout 4 -fsSL https://raw.githubusercontent.com/antigem/antigem_vscode_extension/master/install-web.sh | sh
   ```
3. **The `antigem` command** goes to `~/.local/bin`, which macOS does not put on the PATH by itself. Add it once (zsh,
   the default shell), then open a new terminal:
   ```sh
   echo 'export PATH="$HOME/.local/bin:$PATH"' >> ~/.zshrc
   ```
4. **Start it:** `cd ~/my-project && antigem`, then open the link it prints.

### Windows 10 / 11

1. **Node.js 20 or newer:** `winget install OpenJS.NodeJS.LTS`, or the installer from
   [nodejs.org](https://nodejs.org/en/download).
2. **Install AntiGem** in PowerShell:
   ```powershell
   irm https://raw.githubusercontent.com/antigem/antigem_vscode_extension/master/install-web.ps1 | iex
   ```
3. **The `antigem` command** goes to `%USERPROFILE%\.antigem-web\bin`, and the installer adds that folder to your PATH.
   Open a **new** terminal window so it sees it.
4. **Start it:** `cd C:\path\to\my-project`, then `antigem`, and open the link it prints.

The Windows installer is new and has not been tested on a Windows PC yet. Windows on ARM runs the x64 build.

### Using it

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

## Commands

| Command | Default key |
|---|---|
| AntiGem: New Chat | `Ctrl+Alt+N` / `Cmd+Alt+N` (chat focused) |
| AntiGem: Focus Chat Input | `Ctrl+Alt+G` / `Cmd+Alt+G` |
| AntiGem: Add Selection to AntiGem Chat | `Ctrl+Alt+K` / `Cmd+Alt+K` (editor focused) |
| AntiGem: Add to AntiGem Chat | explorer / editor / tab context menu |
| AntiGem: Open This Chat in an Editor Tab | |
| AntiGem: Restart Bridge | |
| AntiGem: Show Logs | |

## VS Code settings

Almost everything is configured inside AntiGem. Only the local ports and the default agent are VS Code settings:

| Setting | Default | What it is |
|---|---|---|
| `antigem.bridgePort` | `1244` | Port of AntiGem's local bridge (`127.0.0.1`) |
| `antigem.hubPort` | `1245` | Port of the Antigravity hub the bridge starts |
| `antigem.mcpPort` | `1246` | Port of the built-in MCP servers |
| `antigem.defaultAgent` | `AGY` | Agent picked for a new chat |

## Privacy and security

- **Local only:**
  - The bridge, the Antigravity hub and the built-in MCP servers listen on `127.0.0.1` only.
  - Every request needs a secret token that is stored in your home folder.
  - Web pages are refused: there is no CORS, and any request carrying an `Origin` header is rejected.
- **No telemetry:** AntiGem does not collect or send usage data.
- **Your agents talk to their own providers:** Google, Anthropic, OpenAI, or your OpenCode provider, exactly as
  their CLIs do.
- **AntiGem's own network requests:**
  - Plugin repositories on GitHub (listing and update checks).
  - The Pet Store, only when you open it (each pet pinned to a commit and checked with SHA-256).
  - Official CLI installers, only when you press *Install* or *Update*.
  - Images that appear in chats.
- **The agy binary is never modified.** On the desktop AntiGem starts it as it is.
- **Team members are limited:** by their access level, and outward actions always ask you. Team exports never include
  chats, and keys and passwords are removed from them.
- **Source included:** the source code of the extension and of its bridge ships inside the package.
  [ARCHITECTURE.md](ARCHITECTURE.md) explains every process, port, file and permission.

## Platforms

Bridge binaries are included for **Linux** (x64, arm64), **macOS** (Intel, Apple silicon) and **Windows** (x64).
32-bit systems are not supported.

AntiGem is developed and tested mostly on Linux. The Chrome extension's native connection works on Linux and macOS;
on Windows it uses a named pipe and the registry, and has not been tested on a Windows PC yet.

## Known limitations

- No voice (Jarvis voice and dictation are phone-only).
- Antigravity cloud agents are not shown.
- The phone app's terminal MCP and Android-only tools are not part of the desktop version.
- With several VS Code windows open, the first window runs the built-in MCP servers, Jarvis, plugins, the browser
  link and Teams (members' turns and routines) for all of them.
- Routines run only while VS Code is open. There are no system notifications.
- DeepSeek Harness, the app's fifth agent, is not in the desktop version.
- *Connect phone* is tested on Linux. On macOS and Windows it is written for them (the SSH key file, the admin prompt,
  the Wi-Fi announcement) but not tested on a real PC yet; if the phone does not list the PC, type the address shown in
  *Settings → Connect phone*.

## Troubleshooting

- **An agent shows as unavailable:** open *Settings → that agent → Account & CLI*. It shows whether the CLI was
  found, its version and sign-in state, and offers Install / Sign in.
- **Nothing loads:** run **AntiGem: Show Logs**, then **AntiGem: Restart Bridge**.
- **A port is taken:** change `antigem.bridgePort`, `antigem.hubPort` or `antigem.mcpPort`, then restart the bridge.

## Related projects

AntiGem comes in three parts that link to each other:

| Project | What it is | Repository |
|---|---|---|
| **AntiGem** (Android app) | The coding agents, a Linux terminal, an editor and a browser on your phone. With **Connect to PC** it also uses the agents of a PC that runs AntiGem for VS Code. | [Santoshkurmi/antigem](https://github.com/Santoshkurmi/antigem) |
| **AntiGem for VS Code** | The same agents and chat in a VS Code sidebar. Its **Connect phone** lets the app on your phone use them. | [Santoshkurmi/antigem_vscode_extension](https://github.com/Santoshkurmi/antigem_vscode_extension) · install: [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=santoshkurmi.antigem-vscode-extension), [Open VSX](https://open-vsx.org/extension/santoshkurmi/antigem-vscode-extension) |
| **AntiGem Browser Bridge** (Chrome extension) | Lets agents in AntiGem for VS Code use your real Chrome. Not needed by the Android app, which has its own browser. | [Santoshkurmi/antigem-browser-extension](https://github.com/Santoshkurmi/antigem-browser-extension) · install: [Chrome Web Store](https://chromewebstore.google.com/detail/antigem-browser-bridge/kbdjcdlfeoijcchepbldpldeaeijgibi) (or *Load unpacked* from AntiGem for VS Code) |

## Links

- AntiGem Android app: <https://github.com/Santoshkurmi/antigem>
- This extension's source and issues: <https://github.com/Santoshkurmi/antigem_vscode_extension>
- Install: [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=santoshkurmi.antigem-vscode-extension) · [Open VSX](https://open-vsx.org/extension/santoshkurmi/antigem-vscode-extension)
- AntiGem Browser Bridge (Chrome extension): <https://github.com/Santoshkurmi/antigem-browser-extension>
- For reviewers and contributors:
  - [ARCHITECTURE.md](ARCHITECTURE.md): how it works and where everything is.
  - [BUILDING.md](BUILDING.md): how to build and package it.

## License

[GPL-3.0](LICENSE)
