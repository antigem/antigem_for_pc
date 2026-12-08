[← AntiGem for PC](../../README.md) · [Features](features.md) · [Browser version](browser.md) · [Reference](reference.md) · [Privacy](privacy.md)

# Privacy and security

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
  [ARCHITECTURE.md](../../ARCHITECTURE.md) explains every process, port, file and permission.
