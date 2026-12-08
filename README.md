<div align="center">

<img src="media/icon.png" alt="AntiGem icon" width="96">

# AntiGem for PC

*The AntiGem app on your computer: as a VS Code extension, or lightweight in any browser without VS Code.*

**Antigravity, Claude Code, Codex and OpenCode in one chat, almost exactly like the [AntiGem Android app](https://github.com/antigem/antigem): the same chat cards, themes, pets, Jarvis and Teams.**

[![VS Code Marketplace](https://img.shields.io/visual-studio-marketplace/v/santoshkurmi.antigem-vscode-extension?style=flat-square&label=VS%20Code&logo=visualstudiocode&logoColor=white)](https://marketplace.visualstudio.com/items?itemName=santoshkurmi.antigem-vscode-extension)
[![Open VSX](https://img.shields.io/open-vsx/v/santoshkurmi/antigem-vscode-extension?style=flat-square&label=Open%20VSX)](https://open-vsx.org/extension/santoshkurmi/antigem-vscode-extension)
[![License](https://img.shields.io/badge/License-GPLv3-blue?style=flat-square)](LICENSE)
[![Discord](https://img.shields.io/badge/Discord-join-5865F2?style=flat-square&logo=discord&logoColor=white)](https://discord.gg/pJvvTDTc6G)

[Install](#install) · [Features](docs/guide/features.md) · [Browser version](docs/guide/browser.md) · [Reference](docs/guide/reference.md) · [Privacy](docs/guide/privacy.md) · [AntiGem app](https://github.com/antigem/antigem) · [Website](https://antigem.github.io/)

</div>

![AntiGem in VS Code: a chat about the open file](media/screenshots/vscode-chat.png)

---

## Install

### In VS Code

Search **AntiGem** in the Extensions view, or install it from the
[VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=santoshkurmi.antigem-vscode-extension)
([Open VSX](https://open-vsx.org/extension/santoshkurmi/antigem-vscode-extension) for VSCodium, Cursor, Windsurf…).
Then click the AntiGem icon in the activity bar and pick your agents.

### In a browser, without VS Code

Needs [Node.js 20+](https://nodejs.org). **Linux and macOS:**

```sh
curl -fsSL https://raw.githubusercontent.com/antigem/antigem_for_pc/master/install-web.sh | sh
```

If `curl` sits at connecting for a long time: some networks give several GitHub addresses, and `curl` can keep trying
one that does not answer for 30 seconds or more. Add a connect timeout so it moves on to the next one quickly (the
installer does the same for its own downloads):

```sh
curl --connect-timeout 5 -fsSL https://raw.githubusercontent.com/antigem/antigem_for_pc/master/install-web.sh | sh
```

**Windows** (PowerShell):

```powershell
irm https://raw.githubusercontent.com/antigem/antigem_for_pc/master/install-web.ps1 | iex
```

Then, in a project folder:

```sh
antigem        # or: agm
```

It starts in the background, opens the page in your browser and copies its link. `antigem --stop` stops it,
`antigem --fg` keeps it in the terminal, `antigem --help` lists the rest. It updates itself.
[More about the browser version →](docs/guide/browser.md)

![AntiGem in the browser: files with git colors, a file open, a new chat](media/screenshots/browser.jpg)

---

## Agents

| Agent | You need |
|---|---|
| **Antigravity (agy)** | the `agy` CLI, signed in to Google |
| **Claude Code** | the `claude` CLI (a Claude plan, an API key, or another Anthropic-compatible provider) |
| **Codex** | the `codex` CLI (ChatGPT or an API key) |
| **OpenCode** | the `opencode` CLI with a provider |

Use one or all of them. AntiGem can install and update each CLI for you (*Settings → the agent → Account & CLI*).

## What you get

- **One chat for every agent:** live tool cards, diffs, to-dos, approvals, plans, pictures, models and usage.
- **One chat list** for all agents, grouped by project, with search, archive, fork and export.
- **The app's look:** every AntiGem theme and wallpaper, and Gemmy and the other pets watching your chats.
- **Jarvis** (one agent that runs the others) and **Teams** (AI members with their own chats, tasks and routines).
- **Built-in tools for the agents:** notes and to-dos, themes, pets, plugins, and your real Chrome through the AntiGem
  extension.
- **Connect phone:** the AntiGem app on your phone uses the agents running here, with the same chats.
- **In the browser, a small VS Code:** files with git colors, git changes with commit history, push and pull, an
  editor with diffs and Markdown preview, terminals, chats side by side in tabs, and drag-and-drop from other apps.

Every feature: [docs/guide/features.md](docs/guide/features.md).

<p>
  <img src="media/screenshots/vscode-chat-list.png" width="49%" alt="The chat list with every agent's chats">
  <img src="media/screenshots/vscode-choose-agents.png" width="49%" alt="First start: choose your agents">
</p>

## Docs

- [Features](docs/guide/features.md): chat, chat list, settings, MCP servers, Jarvis, Teams, pets, Chrome, phone, plugins
- [Browser version](docs/guide/browser.md): install per OS, using it, options, where its files are
- [Reference](docs/guide/reference.md): getting started, commands, VS Code settings, platforms, known limits, troubleshooting
- [Privacy and security](docs/guide/privacy.md)
- [Building from source](BUILDING.md) · [Architecture](ARCHITECTURE.md)

## Privacy

Everything runs on your computer, with no telemetry. Your agents talk to their own providers, as their CLIs do; AntiGem
itself only fetches plugin lists, the Pet Store, CLI installers and its own updates. More in
[Privacy and security](docs/guide/privacy.md).

## Community

Questions, ideas and new releases: [Discord](https://discord.gg/pJvvTDTc6G) ·
[Issues](https://github.com/antigem/antigem_for_pc/issues).

## License

[GPL-3.0](LICENSE)
