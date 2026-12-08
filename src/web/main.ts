// antigem-web: AntiGem in a browser tab, without VS Code. One program runs the same host code as the VS Code extension
// (bridge, the four agents, MCP servers, Teams, Jarvis, plugins) and serves the UI and its socket on one port.
//   antigem [folder] [--port 1270] [--host 127.0.0.1] [--open]   (the installed command, also `agm`; it runs this in the
//   background unless --fg; from the repository: node dist/web-server.js, always in the foreground)
// Ports differ from VS Code's (1244-1247) so both run side by side. The page needs the key printed at start (a cookie
// keeps it after that): any other website could otherwise talk to the socket on 127.0.0.1 and drive the agents.
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { WebSocketServer, type WebSocket } from 'ws';
import { AppHost } from '../core/host';
import { agentFlags, BridgeManager, cliPathArgs } from '../core/bridge/BridgeManager';
import { PhoneAccess } from '../core/phone';
import { McpHost } from '../core/mcp/server';
import { NotesStore, notesMcp } from '../core/mcp/notes';
import { themeMcp } from '../core/mcp/theme';
import { setPresetEnv } from '../core/mcp/presets';
import { Pets } from '../core/pets';
import { JarvisEngine } from '../core/jarvis/engine';
import { jarvisMcp } from '../core/jarvis/mcp';
import { AgentMemory } from '../core/memory/memory';
import { MemoryClient } from '../core/memory/client';
import { BrowserBridge } from '../core/browser/bridge';
import { browserMcp } from '../core/browser/mcp';
import { BrowserSettings } from '../core/browser/settings';
import { chromeExtensionBrowser, setupPlugins } from '../core/plugins';
import { AgyBackend } from '../core/agy/AgyBackend';
import { CodexBackend } from '../core/codex/CodexBackend';
import { ClaudeBackend } from '../core/claude/ClaudeBackend';
import { OpenCodeBackend } from '../core/opencode/OpenCodeBackend';
import { PreviewServer } from '../core/preview/server';
import { checkpoints } from '../core/checkpoints';
import { TeamCore } from '../core/teams/TeamCore';
import { createGrowth } from '../core/teams/growth/growth';
import { TeamDms } from '../core/teams/dms';
import { teamMcp } from '../core/teams/mcp';
import { attachChats, forwardToLeader, type TeamChats } from '../core/teams/chats';
import type { KeyValueStore } from '../core/types';
import type { WebHostToView, WebViewToHost } from '../../shared/web';
import { WebTabs } from './tabs';
import { saveUploadsIn, webPlatform, tildify } from './platform';
import { runIdeOp } from './ide';
import { proxyTerminal } from './terminal';
import { CommitGenerator } from './commitGen';
import { RESTART_CODE, Updater } from './update';

// ------------------------------------------------------------------------------------------------ options

const HELP = `AntiGem in your browser

Usage: antigem [folder] [options]      (agm is the same command)

  folder               the project to start in (default: the current folder)
  --port <n>           the page's port (default 1270)
  --host <address>     listen on this address (default 127.0.0.1; 0.0.0.0 = other devices too)
  --no-open            do not open the page in the browser (it opens by itself when this computer has a screen)
  --open               open it even when no screen is found
  --bridge-port <n>    the bridge's port (default 1274; its Antigravity hub uses the next one)
  --mcp-port <n>       the built-in MCP servers' port (default 1276)
  --preview-port <n>   chat previews (Interactive Apps, videos) (default 1277)
  --key                print the page's link (with its key) and quit
  --new-key            make a new key (pages opened with the old one must use the new link)
  --verbose            print the log here too (it is always in ~/.antigem-web/state/server.log)
  --no-update          do not look for a newer version this time
  --auto-update on|off download newer versions by themselves (default on; they start the next time it starts)
  --version            print the version
  -h, --help           this help

Running it (installed version):
  antigem [folder] [options]        starts in the background (closing the terminal keeps it running) and prints
                                    its link; already running there: prints that one's link (Linux / macOS)
  antigem --fg [folder] [options]   in this terminal instead (also --foreground; Ctrl+C stops it)
  antigem --ps                      list the ones running in the background
  antigem --stop [port|all]         stop one running in the background
  antigem --update                  update now, if there is a newer version (also: antigem update)
  antigem uninstall
`;

// --port=1280 is read as --port 1280
const argv = process.argv.slice(2).flatMap((a) => (/^--[a-z-]+=/.test(a) ? [a.slice(0, a.indexOf('=')), a.slice(a.indexOf('=') + 1)] : [a]));
const flag = (name: string) => argv.includes(name);
const opt = (name: string): string | undefined => {
  const i = argv.indexOf(name);
  return i >= 0 ? argv[i + 1] : undefined;
};
const num = (name: string, env: string, def: number) => {
  const v = Number(opt(name) ?? process.env[env] ?? def);
  if (!Number.isInteger(v) || v <= 0 || v > 65535) {
    console.error(`${name}: not a port number`);
    process.exit(2);
  }
  return v;
};

const ROOT = path.resolve(__dirname, '..');
const version = (() => {
  try {
    return String(JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')).version ?? '');
  } catch {
    return '';
  }
})();
if (flag('-h') || flag('--help')) {
  process.stdout.write(HELP);
  process.exit(0);
}
if (flag('--version')) {
  console.log(version || 'unknown');
  process.exit(0);
}

const valued = new Set(['--port', '--host', '--bridge-port', '--mcp-port', '--preview-port', '--auto-update']);
/** Options without a value (--fg / --bg come from the antigem command; run directly, this always runs in the foreground). */
const switches = new Set(['-h', '--help', '--version', '--open', '--no-open', '--key', '--new-key', '--verbose', '--no-update', '--fg', '--foreground', '--bg', '--background']);
{
  const unknown = argv.filter((a, i) => a.startsWith('-') && !valued.has(a) && !switches.has(a) && !valued.has(argv[i - 1] ?? ''));
  if (unknown.length) {
    console.error(`antigem: unknown option ${unknown.join(', ')}\n(antigem --help lists them)`);
    process.exit(2);
  }
  const missing = argv.findIndex((a, i) => valued.has(a) && (argv[i + 1] === undefined || argv[i + 1].startsWith('--')));
  if (missing >= 0) {
    console.error(`antigem: ${argv[missing]} needs a value\n(antigem --help lists them)`);
    process.exit(2);
  }
}
const positional = argv.filter((a, i) => !a.startsWith('-') && !valued.has(argv[i - 1] ?? ''));
const workspace = path.resolve(positional[0] ?? process.cwd());
if (positional.length > 1) {
  console.error(`antigem: one folder at most (got ${positional.map((p) => `"${p}"`).join(', ')})\n(antigem --help lists the options)`);
  process.exit(2);
}
if (!fs.existsSync(workspace) || !fs.statSync(workspace).isDirectory()) {
  console.error(`antigem: no such folder: ${workspace}\n(antigem --help lists the options)`);
  process.exit(2);
}

const PORT = num('--port', 'ANTIGEM_WEB_PORT', 1270);
const HOST = opt('--host') ?? process.env.ANTIGEM_WEB_HOST ?? '127.0.0.1';
const BRIDGE_PORT = num('--bridge-port', 'ANTIGEM_WEB_BRIDGE_PORT', 1274);
const HUB_PORT = BRIDGE_PORT + 1;
const MCP_PORT = num('--mcp-port', 'ANTIGEM_WEB_MCP_PORT', 1276);
const PREVIEW_PORT = num('--preview-port', 'ANTIGEM_WEB_PREVIEW_PORT', 1277);
/** VS Code's built-in MCP port: while AntiGem runs in VS Code, it runs the team members (see teamsLeader). */
const VSCODE_MCP_PORT = 1246;

// ------------------------------------------------------------------------------------------------ files

const HOME = process.env.ANTIGEM_WEB_HOME ?? path.join(os.homedir(), '.antigem-web');
const stateDir = path.join(HOME, 'state');
fs.mkdirSync(stateDir, { recursive: true });
const logFile = path.join(stateDir, 'server.log');
try {
  if (fs.statSync(logFile).size > 5 * 1024 * 1024) fs.renameSync(logFile, `${logFile}.1`);
} catch {
  /* new */
}
const logStream = fs.createWriteStream(logFile, { flags: 'a' });
const verbose = flag('--verbose') || !!process.env.ANTIGEM_WEB_VERBOSE;
const log = (l: string) => {
  const line = `${new Date().toISOString().slice(0, 19).replace('T', ' ')} ${l}`;
  logStream.write(line + '\n');
  if (verbose) console.log(line);
};

/** Settings and state (the extension keeps them in VS Code's storage): one JSON file, written on each change. */
const stateFile = path.join(stateDir, 'state.json');
const kvData: Record<string, unknown> = (() => {
  try {
    return JSON.parse(fs.readFileSync(stateFile, 'utf8'));
  } catch {
    return {};
  }
})();
const kv: KeyValueStore = {
  get: <T>(k: string) => kvData[k] as T | undefined,
  set: (k, v) => {
    if (v === undefined) delete kvData[k];
    else kvData[k] = v;
    const tmp = `${stateFile}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(kvData, null, 2));
    fs.renameSync(tmp, stateFile);
  },
};

// --auto-update on|off: remembered
const autoUpdateArg = opt('--auto-update');
if (autoUpdateArg !== undefined) {
  if (autoUpdateArg !== 'on' && autoUpdateArg !== 'off') {
    console.error('--auto-update: on or off');
    process.exit(2);
  }
  kv.set('web.autoUpdate', autoUpdateArg === 'on');
  console.log(autoUpdateArg === 'on' ? 'Newer versions are downloaded by themselves (they start the next time AntiGem starts).' : 'AntiGem no longer downloads newer versions by itself (antigem update still does).');
  process.exit(0);
}
/**
 * Started by the installed antigem command (it switches to a downloaded version and starts this program again
 * when it ends with RESTART_CODE): only such a copy updates itself.
 */
const samePath = (a: string, b: string) => (process.platform === 'win32' ? path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase() : path.resolve(a) === path.resolve(b));
const installed = process.env.ANTIGEM_WEB_INSTALLED === '1' && samePath(ROOT, path.join(HOME, 'app'));

/** The page's key: kept, so a bookmarked link keeps working (--new-key makes another). */
const tokenFile = path.join(stateDir, 'token');
let token = '';
try {
  token = flag('--new-key') ? '' : fs.readFileSync(tokenFile, 'utf8').trim();
} catch {
  /* new */
}
if (token.length < 32) {
  token = randomBytes(24).toString('hex');
  fs.writeFileSync(tokenFile, token, { mode: 0o600 });
}
/** The page's address with its key. */
const link = () => {
  const shown = HOST === '0.0.0.0' || HOST === '::' ? '127.0.0.1' : HOST.includes(':') ? `[${HOST}]` : HOST;
  return `http://${shown}:${PORT}/?token=${token}`;
};
/** A link printed to a terminal as a terminal hyperlink (OSC 8): clickable even when the long line wraps; a log file or a
 *  pipe gets the plain text, and terminals without OSC 8 show the plain text. */
const clickable = (url: string, out: NodeJS.WriteStream) => (out.isTTY ? `\u001b]8;;${url}\u0007${url}\u001b]8;;\u0007` : url);
if (flag('--key')) {
  console.log(link());
  process.exit(0);
}

// ------------------------------------------------------------------------------------------------ host

const exe = process.platform === 'win32' ? '.exe' : '';
const ownBin = path.join(ROOT, 'bin', `antigem-bridge-${process.platform}-${process.arch}${exe}`);
// Windows on ARM runs the x64 bridge (Windows emulates it)
const binPath = process.platform === 'win32' && !fs.existsSync(ownBin) ? path.join(ROOT, 'bin', 'antigem-bridge-win32-x64.exe') : ownBin;
const bridge = new BridgeManager({
  binPath,
  port: BRIDGE_PORT,
  hubPort: HUB_PORT,
  workspaceDir: os.homedir(),
  extraArgs: () => cliPathArgs(kv.get('cli.paths')),
  agentFlags: () => agentFlags(kv.get<string[]>('agents.enabled')),
  launchedFlags: { get: () => kv.get<string>('bridge.agentFlags'), set: (f) => kv.set('bridge.agentFlags', f) },
  agyDataDir: () => kv.get<string>('agy.dataDir') ?? 'antigravity-ide',
  logFile: path.join(stateDir, 'bridge.log'),
  log,
  // its own marker files: stopping or updating this bridge never touches VS Code's
  instance: `web-${BRIDGE_PORT}`,
});
// project checkpoints: every agent asks the bridge for one right before a message goes out
checkpoints.attach(bridge, log);

const tabs = new WebTabs();
let host: AppHost | null = null;
const platform = webPlatform({ tabs, bridge, workspace, uploadsDir: path.join(stateDir, 'uploads'), logFile, host: () => host, kv, log });

// projectDir: the folder antigem-web was started in (Claude's "This project" MCP servers and memory)
const backendOpts = { openUrl: platform.openUrl, openFile: platform.openFile, copy: platform.copy, projectDir: () => workspace };
host = new AppHost(
  {
    AGY: new AgyBackend(bridge, kv, log, backendOpts),
    CLAUDE: new ClaudeBackend(bridge, kv, log, backendOpts),
    CODEX: new CodexBackend(bridge, kv, log, backendOpts),
    OPENCODE: new OpenCodeBackend(bridge, kv, log, backendOpts),
  },
  platform,
  log,
  kv,
);
const app = host;

// the theme: Discord for everyone, once (2026-12-08); whatever they pick after that stays. Only this program's own
// settings (VS Code keeps its own).
if (kv.get<number>('web.themeDefault') !== 1) {
  app.patchUiPrefs({ theme: 'dark', darkTheme: 'discord' });
  kv.set('web.themeDefault', 1);
}
// Settings → Git commit generator (browser version only): the Changes tab's ✨ button, with the Copilot CLI
let commitGenChanged = () => {};
const commitGen = new CommitGenerator(kv, log, () => commitGenChanged());
commitGenChanged = app.attachSettingsAddon(commitGen);
app.attachAttention(bridge);
tabs.onAttention = () => app.attentionChanged();

// Interactive Apps, local videos and YouTube embeds (the same port as last time: Interactive Apps keep their storage)
const preview = new PreviewServer(log);
void preview
  .start(kv.get<number>('preview.port') ?? PREVIEW_PORT)
  .then((port) => {
    kv.set('preview.port', port);
    app.preview = preview;
  })
  .catch((e) => log(`[preview] not available: ${e instanceof Error ? e.message : String(e)}`));

// built-in MCP servers (notes, theme, pets, Teams, Jarvis, plugins, browser): this program's own port
let deviceId = kv.get<string>('mcp.deviceId');
if (!deviceId) {
  deviceId = randomBytes(16).toString('hex');
  kv.set('mcp.deviceId', deviceId);
}
const mcp = new McpHost({ port: MCP_PORT, deviceId, log });
const notes = new NotesStore();
app.attachNotes(notes);
mcp.register(notesMcp(notes));
mcp.register(themeMcp({ get: () => app.getUiPrefs(), set: (p) => app.patchUiPrefs(p), pictureDir: path.join(stateDir, 'theme_wallpapers') }));
const pets = new Pets();
app.attachPets(pets);
mcp.register(pets.mcp());
// Teams: ~/.antigem/teams, shared with AntiGem in VS Code (see teamsLeader)
const teams = new TeamCore({
  log,
  health: (m, work) => app.memberHealth(m, work),
  agentMemories: async () =>
    (await new MemoryClient(bridge).list()).memories.filter((x) => x.scope !== 'project').map((x) => ({ name: x.file.replace(/\.md$/, ''), description: x.description, text: x.text })),
});
teams.start();
teams.growth = createGrowth(teams);
const teamDms = new TeamDms(teams, { backend: (a) => app.agentBackend(a), mcpUrl: (p) => mcp.url(p), mcpHeaders: () => mcp.headers(), log });
app.attachTeams(teams, teamDms, (a) => forwardToLeader((p) => mcp.url(p), mcp.headers(), a));
let teamChats: TeamChats | null = null;
mcp.register(teamMcp(teams));
// Jarvis (its missions are this program's own): the loops run here
const jarvis = new JarvisEngine({ host: app.jarvisApi(), store: kv, log, bridge, mcp });
app.attachJarvis(jarvis);
mcp.register(jarvisMcp(jarvis));
app.attachMemory(new AgentMemory({ bridge, store: kv, log }));
const plugins = setupPlugins(app, { bridge, store: kv, log, mcp, platform });
// the AntiGem Chrome extension link (one per user: while VS Code holds it, it stays VS Code's)
const browserBridge = new BrowserBridge({ log });
plugins.setBrowser(chromeExtensionBrowser(browserBridge));
mcp.register(browserMcp(browserBridge, { workspace: () => workspace }));
app.attachBrowser(
  new BrowserSettings({
    bridge: browserBridge,
    binPath,
    extensionDir: path.join(__dirname, 'chrome-extension'),
    openFolder: (p) => platform.openFile(p),
    openUrl: platform.openUrl,
    copy: platform.copy,
    log,
    mcpPort: mcp.port,
  }),
);
// Settings → Connect phone: the AntiGem app on a phone uses this computer's agents
app.attachPhone(
  new PhoneAccess({
    store: kv,
    log,
    ports: () => ({ bridge: bridge.opts.port, hub: bridge.opts.hubPort }),
    restartBridge: async () => {
      await bridge.restart();
      app.reconnect();
    },
    confirm: platform.confirm,
  }),
);
setPresetEnv({ port: mcp.port, deviceId, served: (p) => mcp.serves(p) });

/** Something answers on 127.0.0.1:[port]. */
const listening = (port: number) =>
  new Promise<boolean>((resolve) => {
    const s = net.connect(port, '127.0.0.1');
    s.setTimeout(1000, () => (s.destroy(), resolve(false)));
    s.once('connect', () => (s.destroy(), resolve(true)));
    s.once('error', () => resolve(false));
  });

/**
 * Team members, their chats, rounds and mailbox run in one program at a time: Teams' files are shared with AntiGem in
 * VS Code, and two programs running them would answer every message twice. While VS Code's AntiGem serves its MCP port
 * it runs them; this program takes over when it is gone (checked every 20 s), and steps back when it comes again.
 */
let mcpBound = false;
let teamsLead = false;
const teamsLeader = async () => {
  const lead = mcpBound && (MCP_PORT === VSCODE_MCP_PORT || !(await listening(VSCODE_MCP_PORT)));
  if (lead === teamsLead) return;
  teamsLead = lead;
  teams.setLeader(lead);
  if (lead) teamChats = attachChats(teams, teamDms, { backend: (a) => app.agentBackend(a), mcpUrl: (p) => mcp.url(p), mcpHeaders: () => mcp.headers(), log });
  else {
    teamChats?.detach();
    teamChats = null;
  }
  log(lead ? '[teams] team members run here' : '[teams] AntiGem in VS Code runs the team members');
};
void mcp.start().then((bound) => {
  mcpBound = bound;
  if (!bound) console.error(`! Port ${MCP_PORT} is in use: the built-in MCP servers are off (start with --mcp-port <another>)`);
  jarvis.setLeader(bound);
  plugins.setLeader(bound);
  void teamsLeader();
  setInterval(() => void teamsLeader(), 20_000).unref();
  if (bound) void browserBridge.start();
});

// ------------------------------------------------------------------------------------------------ page + socket

const webDir = path.join(__dirname, 'webview');
/** Files only the browser version uses (web-assets/: the terminal's icon font), kept out of the page's build (and the VS Code extension). */
const assetsDir = path.join(ROOT, 'web-assets');
const cookieName = `antigem_web_${PORT}`;
const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.ttf': 'font/ttf',
  '.wasm': 'application/wasm',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.mp4': 'video/mp4',
  '.webm': 'video/webm',
};

const sameToken = (t: string | undefined | null) => {
  if (!t) return false;
  const a = Buffer.from(t);
  const b = Buffer.from(token);
  return a.length === b.length && timingSafeEqual(a, b);
};
const cookieToken = (req: http.IncomingMessage) => {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === cookieName) return decodeURIComponent(v.join('='));
  }
  return null;
};
const localOnly = HOST === '127.0.0.1' || HOST === 'localhost' || HOST === '::1';
/** Bound to this computer only: the page must be asked for by one of its own names (no DNS rebinding). */
const hostOk = (h: string | undefined) => !localOnly || !!h && [`127.0.0.1:${PORT}`, `localhost:${PORT}`, `[::1]:${PORT}`].includes(h.toLowerCase());

const keyPage = `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>AntiGem</title>
<style>body{font:15px/1.5 system-ui,sans-serif;background:#111217;color:#e6e8ee;display:grid;place-items:center;height:100vh;margin:0}
main{max-width:460px;padding:24px}code{background:#22252d;padding:2px 6px;border-radius:6px}</style></head>
<body><main><h2>AntiGem needs its key</h2><p>Open the link that <code>antigem</code> printed in the terminal (it ends with <code>?token=…</code>).
The key keeps other websites from reaching your agents.</p><p>Lost it? Run <code>antigem --key</code>.</p></main></body></html>`;

const server = http.createServer((req, res) => {
  if (!hostOk(req.headers.host)) {
    res.writeHead(403).end('Forbidden');
    return;
  }
  const url = new URL(req.url ?? '/', 'http://localhost');
  // the link with the key: remember it in a cookie, then the clean address
  const given = url.searchParams.get('token');
  if (given !== null) {
    if (!sameToken(given)) {
      res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }).end(keyPage);
      return;
    }
    url.searchParams.delete('token');
    res.writeHead(302, {
      'set-cookie': `${cookieName}=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Strict; Max-Age=31536000`,
      location: url.pathname + (url.search || ''),
    });
    res.end();
    return;
  }
  if (!sameToken(cookieToken(req))) {
    res.writeHead(401, { 'content-type': 'text/html; charset=utf-8' }).end(keyPage);
    return;
  }
  let rel: string;
  try {
    rel = decodeURIComponent(url.pathname);
  } catch {
    res.writeHead(400).end();
    return;
  }
  // the browser asks for /favicon.ico before the page names its icon
  if (rel === '/favicon.ico') rel = '/web-assets/icon.png';
  const base = rel.startsWith('/web-assets/') ? assetsDir : webDir;
  const file = path.resolve(base, '.' + (rel === '/' ? '/index.html' : base === assetsDir ? rel.slice('/web-assets'.length) : rel));
  if (!file.startsWith(base + path.sep)) {
    res.writeHead(403).end();
    return;
  }
  fs.stat(file, (err, st) => {
    if (err || !st.isFile()) {
      res.writeHead(404).end('Not found');
      return;
    }
    const mtime = st.mtime.toUTCString();
    if (req.headers['if-modified-since'] === mtime) {
      res.writeHead(304).end();
      return;
    }
    res.writeHead(200, {
      'content-type': TYPES[path.extname(file).toLowerCase()] ?? 'application/octet-stream',
      'content-length': st.size,
      'cache-control': 'no-cache',
      'last-modified': mtime,
      'x-content-type-options': 'nosniff',
      'referrer-policy': 'no-referrer',
    });
    if (req.method === 'HEAD') res.end();
    else fs.createReadStream(file).pipe(res);
  });
});

// uploads (files attached from the browser) come over the socket
const wss = new WebSocketServer({ noServer: true, maxPayload: 256 * 1024 * 1024, perMessageDeflate: false });
// the Terminal panel: one socket per terminal, passed through to the bridge's shell (terminal.ts)
const termWss = new WebSocketServer({ noServer: true, maxPayload: 16 * 1024 * 1024, perMessageDeflate: false });
server.on('upgrade', (req, socket, head) => {
  const url = new URL(req.url ?? '/', 'http://localhost');
  const origin = req.headers.origin ?? '';
  // only the page itself: same address as it was loaded from, with the key's cookie
  const ok =
    (url.pathname === '/ws' || url.pathname === '/term') &&
    hostOk(req.headers.host) &&
    (origin === `http://${req.headers.host}` || origin === `https://${req.headers.host}`) &&
    sameToken(cookieToken(req));
  if (!ok) {
    socket.write('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
    socket.destroy();
    return;
  }
  if (url.pathname === '/term') termWss.handleUpgrade(req, socket, head, (ws) => proxyTerminal(ws, url, bridge, log));
  else wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req));
});

wss.on('connection', (ws: WebSocket) => {
  const send = (m: unknown) => {
    if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(m));
  };
  let id = '';
  id = app.attachView({ kind: 'browser', post: send, isVisible: () => tabs.isVisible(id) });
  tabs.add(id, send as (m: WebHostToView) => void);
  send({ type: 'web.info', workspace, version, logFile } satisfies WebHostToView);
  if (updater?.ready) send({ type: 'web.update', version: updater.ready, canRestart: installed } satisfies WebHostToView);
  ws.on('message', (data) => {
    let msg: any;
    try {
      msg = JSON.parse(String(data));
    } catch {
      return;
    }
    tabs.touch(id);
    if (typeof msg?.type === 'string' && msg.type.startsWith('web.')) {
      const m = msg as WebViewToHost;
      if (m.type === 'web.ide') {
        // the Git commit generator answers its own two (it has the settings and the Copilot CLI); the bridge the rest
        const op = m.op;
        const job =
          op.op === 'commitGenEnabled'
            ? Promise.resolve(commitGen.enabled())
            : op.op === 'commitMessage'
              ? commitGen.generate(op.project)
              : op.op === 'upload'
                ? // files dropped on the chat: saved like picked ones, answered as attachments
                  Promise.resolve().then(() => app.attachmentsForPaths(saveUploadsIn(path.join(stateDir, 'uploads'), op.files)))
                : runIdeOp(bridge, op);
        job.then(
          (result) => send({ type: 'web.ide.res', id: m.id, ok: true, data: result } satisfies WebHostToView),
          (e) => send({ type: 'web.ide.res', id: m.id, ok: false, error: e instanceof Error ? e.message : String(e) } satisfies WebHostToView),
        );
      } else if (m.type === 'web.restart') {
        // the antigem command switches to the downloaded version and starts it again (the page reconnects)
        if (installed) void stop(RESTART_CODE);
        else send({ type: 'web.notify', level: 'warning', message: 'Start AntiGem again yourself to use the new version' } satisfies WebHostToView);
      } else tabs.handle(id, m);
      return;
    }
    void app.handle(id, msg);
  });
  ws.on('close', () => {
    tabs.remove(id);
    app.detachView(id);
  });
});

server.on('error', (e: NodeJS.ErrnoException) => {
  if (e.code === 'EADDRINUSE') {
    console.error(`Port ${PORT} is in use: is AntiGem already running? Its link: ${clickable(link(), process.stderr)}\n(or start this one with --port <another>)`);
  } else console.error(`Cannot listen on ${HOST}:${PORT}: ${e.message}`);
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  // a fresh start (not "Restart now": that page comes back by itself, and the clipboard stays the person's): the
  // page opens in the browser (--no-open: not), and the link goes to the clipboard in case no page opened
  const fresh = !process.env.ANTIGEM_WEB_RESTARTED;
  const autoOpen = fresh && !flag('--no-open') && !process.env.ANTIGEM_WEB_NO_OPEN && hasScreen();
  const copied = fresh && copyToClipboard(link());
  console.log(`\n  AntiGem ${version ? `${version} ` : ''}is running\n`);
  console.log(`  Open:     ${clickable(link(), process.stdout)}`);
  console.log(`  Project:  ${tildify(workspace)}`);
  console.log(`  Logs:     ${tildify(logFile)}`);
  if (copied) console.log(`\n  The link is copied: ${autoOpen ? 'if no page opened, paste' : 'paste'} it in your browser.`);
  if (!localOnly) console.log(`\n  ! Listening on ${HOST}: other devices on your network can open it with the key.`);
  console.log(`\n  Press Ctrl+C to stop.\n`);
  log(`[web] serving on ${HOST}:${PORT}, workspace ${workspace}, bridge ${BRIDGE_PORT}/${HUB_PORT}, mcp ${MCP_PORT}`);
  // start the bridge now (the first chat opens faster)
  bridge.ensureRunning().catch((e) => log(`[bridge] ${e instanceof Error ? e.message : String(e)}`));
  if (flag('--open') || autoOpen) openBrowser(link());
  if (updater) updater.start();
  else if (installed) log('[update] off (--no-update, ANTIGEM_WEB_NO_UPDATE or --auto-update off)');
});

/** Newer versions: only an installed copy, unless turned off. */
const updater =
  installed && !flag('--no-update') && !process.env.ANTIGEM_WEB_NO_UPDATE && kv.get<boolean>('web.autoUpdate') !== false
    ? new Updater({
        home: HOME,
        version,
        kv,
        log,
        onReady: (v) => {
          console.log(`\n  ↻ AntiGem web ${v} is downloaded: it starts the next time you run antigem (or press Restart now in the page).\n`);
          tabs.broadcast({ type: 'web.update', version: v, canRestart: installed });
        },
      })
    : null;

/**
 * [text] on this computer's clipboard, when it has one (macOS pbcopy, Windows clip, Linux wl-copy / xclip / xsel on a
 * screen); true when a copier took it. Quick: the Linux copiers keep the text from a process of their own.
 */
function copyToClipboard(text: string): boolean {
  const tries: [string, string[]][] =
    process.platform === 'darwin'
      ? [['pbcopy', []]]
      : process.platform === 'win32'
        ? [['clip', []]]
        : [
            ...(process.env.WAYLAND_DISPLAY ? [['wl-copy', []] as [string, string[]]] : []),
            ...(process.env.DISPLAY
              ? [
                  ['xclip', ['-selection', 'clipboard']] as [string, string[]],
                  ['xsel', ['--clipboard', '--input']] as [string, string[]],
                ]
              : []),
          ];
  for (const [cmd, args] of tries) {
    try {
      // no pipes back: a copier that stays to serve the clipboard must not keep this waiting
      const r = spawnSync(cmd, args, { input: text, stdio: ['pipe', 'ignore', 'ignore'], timeout: 3000, windowsHide: true });
      if (!r.error && r.status === 0) return true;
    } catch {
      /* not here: the next one */
    }
  }
  return false;
}

/** A browser can show up here: macOS / Windows, or Linux with a display (not a plain SSH session). */
function hasScreen(): boolean {
  if (process.platform === 'darwin' || process.platform === 'win32') return true;
  return !!(process.env.DISPLAY || process.env.WAYLAND_DISPLAY);
}

function openBrowser(url: string) {
  const cmd = process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const p = spawn(cmd, args, { stdio: 'ignore', detached: true });
    p.on('error', () => console.log(`  (could not open a browser: open the link above yourself)`));
    p.unref();
  } catch {
    /* printed already */
  }
}

// ------------------------------------------------------------------------------------------------ stop

let stopping = false;
/** [code]: RESTART_CODE = start again with the downloaded version (the antigem command does it). */
async function stop(code = 0) {
  if (stopping) process.exit(1);
  stopping = true;
  console.log(code === RESTART_CODE ? '\n  Restarting AntiGem with the new version…' : '\n  Stopping AntiGem…');
  try {
    updater?.stop();
    teamChats?.detach();
    mcp.stop();
    preview.stop();
    browserBridge.stop();
    app.dispose();
    server.close();
    // the bridge and its agents stop with this program (a running chat ends)
    await Promise.race([bridge.shutdown(), new Promise((r) => setTimeout(r, 8000))]);
  } catch (e) {
    log(`[web] stop: ${e instanceof Error ? e.message : String(e)}`);
  }
  logStream.end();
  process.exit(code);
}
process.on('SIGINT', () => void stop());
process.on('SIGTERM', () => void stop());
