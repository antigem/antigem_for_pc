// The browser version's Platform: what VS Code does with its own windows (dialogs, file pickers, the clipboard,
// notifications, editor tabs) done by the browser tab instead (src/web/tabs.ts).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { AppHost, Platform } from '../core/host';
import type { BridgeManager } from '../core/bridge/BridgeManager';
import type { AgentKind } from '../../shared/model';
import type { FileSuggestion } from '../../shared/protocol';
import type { WebUpload } from '../../shared/web';
import type { WebTabs } from './tabs';

/** Files saved from the browser ("Save a copy"…) at most. */
const DOWNLOAD_MAX = 100 * 1024 * 1024;

export interface WebPlatformDeps {
  tabs: WebTabs;
  bridge: BridgeManager;
  /** The folder antigem-web was started in. */
  workspace: string;
  /** Where files picked in the browser are put (the agents read them from there). */
  uploadsDir: string;
  logFile: string;
  host: () => AppHost | null;
  kv: { get<T>(k: string): T | undefined };
  log: (line: string) => void;
}

/** Files picked or dropped in the browser: written under [uploadsDir] (each time its own folder, names kept). */
export function saveUploadsIn(uploadsDir: string, files: WebUpload[] | null): string[] {
  if (!files?.length) return [];
  const dir = path.join(uploadsDir, randomUUID().slice(0, 8));
  fs.mkdirSync(dir, { recursive: true });
  return files.map((f) => {
    const name = path.basename(f.name || 'file').replace(/[\0/\\]/g, '_') || 'file';
    const out = path.join(dir, name);
    fs.writeFileSync(out, Buffer.from(f.base64, 'base64'));
    return out;
  });
}

export function webPlatform(d: WebPlatformDeps): Platform {
  const { tabs, bridge, log } = d;

  const saveUploads = (files: WebUpload[] | null): string[] => saveUploadsIn(d.uploadsDir, files);

  const download = (name: string, data: Buffer, mime?: string) => {
    if (data.length > DOWNLOAD_MAX) {
      tabs.post({ type: 'web.notify', level: 'error', message: `${name} is too large to download from here (${Math.round(data.length / 1048576)} MB)` });
      return;
    }
    tabs.post({ type: 'web.download', name, base64: data.toString('base64'), mime });
  };

  // @-mentions: the workspace's files, listed again at most every 10 s
  let fileList: { at: number; files: string[] } | null = null;
  const workspaceFiles = (): string[] => {
    if (fileList && Date.now() - fileList.at < 10_000) return fileList.files;
    const out: string[] = [];
    const walk = (dir: string, depth: number) => {
      if (depth > 6 || out.length > 5000) return;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const e of entries) {
        if (e.name.startsWith('.') || e.name === 'node_modules' || e.name === 'dist' || e.name === 'build') continue;
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p, depth + 1);
        else out.push(p);
      }
    };
    walk(d.workspace, 0);
    fileList = { at: Date.now(), files: out };
    return out;
  };

  const accept = (filters?: Record<string, string[]>) =>
    filters
      ? Object.values(filters)
          .flat()
          .map((x) => (x === '*' ? '' : `.${x.replace(/^\./, '')}`))
          .filter(Boolean)
          .join(',')
      : undefined;

  return {
    workspaceFolders: () => [{ name: path.basename(d.workspace) || d.workspace, uri: `file://${d.workspace}`, path: d.workspace }],
    defaultAgent: () => d.kv.get<AgentKind>('web.defaultAgent') ?? 'AGY',
    openFile: (p, line) => {
      const file = p.startsWith('file://') ? decodeURIComponent(new URL(p).pathname) : path.isAbsolute(p) ? p : path.join(d.workspace, p);
      tabs.post({ type: 'web.openFile', path: file, line });
    },
    openUrl: (u) => tabs.post({ type: 'web.openUrl', url: u }),
    copy: (t) => tabs.post({ type: 'web.copy', text: t }),
    pickAttachments: async () => {
      const files = await tabs.request<WebUpload[] | null>({ kind: 'pickFiles', multiple: true, title: 'Attach' }, null);
      return d.host()?.attachmentsForPaths(saveUploads(files)) ?? [];
    },
    searchFiles: async (query) => {
      const ql = query.toLowerCase();
      return workspaceFiles()
        .map((p): FileSuggestion => ({ path: p, relativePath: path.relative(d.workspace, p), kind: 'file' }))
        .filter((f) => f.relativePath.toLowerCase().includes(ql))
        .slice(0, 50);
    },
    saveText: async (name, content) => download(name, Buffer.from(content, 'utf8'), 'text/plain'),
    runInTerminal: (command, cwd) => tabs.post({ type: 'web.command', command, cwd }),
    openText: (title, content, language) => tabs.post({ type: 'web.openText', title, content, language }),
    revealRange: (p, a, b) => tabs.post({ type: 'web.openFile', path: p, line: a, endLine: b }),
    openInEditor: (id) => tabs.post({ type: 'web.openChatTab', conversationId: id }),
    confirm: (message, action = 'Delete') => tabs.request<boolean>({ kind: 'confirm', message, action }, false),
    prompt: (message, value) => tabs.request<string | undefined>({ kind: 'prompt', message, value }, undefined),
    restartBridge: () => bridge.restart(),
    powerOff: async () => {
      await bridge.powerOff();
    },
    powerOn: () => bridge.resume(),
    isOff: () => bridge.suspended,
    applyAgents: async (firstChoice) => {
      if (bridge.state !== 'running' || !bridge.agentFlagsChanged()) return true;
      if (!firstChoice && !(await tabs.request<boolean>({ kind: 'confirm', message: 'Restart the AntiGem bridge to apply the agents? Running chats stop.', action: 'Restart bridge' }, false)))
        return false;
      log('[bridge] restarting for the enabled agents');
      await bridge.restart();
      return true;
    },
    showLogs: () => tabs.post({ type: 'web.openFile', path: d.logFile }),
    bridgeInfo: () => ({ port: bridge.opts.port, hubPort: bridge.opts.hubPort, logFile: bridge.opts.logFile }),
    pickFolder: () => tabs.request<string | null>({ kind: 'pickFolder', start: d.workspace }, null),
    savedProjects: () => bridge.json<{ name: string; path: string }[]>('/api/projects'),
    saveProject: async (p) => {
      await bridge.json('/api/projects/add', { method: 'POST', body: JSON.stringify({ path: p }), headers: { 'content-type': 'application/json' } });
    },
    forgetProject: async (p) => {
      await bridge.json('/api/projects/remove', { method: 'POST', body: JSON.stringify({ path: p }), headers: { 'content-type': 'application/json' } });
    },
    cliStatus: async () => {
      const get = (p: string) => bridge.json<any>(p).catch(() => null);
      const [agy, claude, codex, opencode] = await Promise.all([get('/api/agy/cli'), get('/api/claude/status'), get('/api/codex/status'), get('/api/opencode/status')]);
      const v = (s: unknown) => String(s ?? '').replace(/\s*\(Claude Code\)$/, '');
      return {
        AGY: { installed: !!agy?.installed, path: agy?.path ?? '', version: v(agy?.version) },
        CLAUDE: { installed: !!claude?.installed, path: claude?.bin_path ?? '', version: v(claude?.version) },
        CODEX: { installed: !!codex?.installed, path: codex?.binary ?? '', version: v(codex?.version) },
        OPENCODE: { installed: !!opencode?.installed, path: opencode?.binary ?? '', version: v(opencode?.version) },
      };
    },
    saveCopy: async (p) => {
      try {
        download(path.basename(p), await fs.promises.readFile(p));
      } catch (e) {
        tabs.post({ type: 'web.notify', level: 'error', message: `Cannot read ${path.basename(p)}: ${e instanceof Error ? e.message : String(e)}` });
      }
    },
    // a file on the web: the browser downloads it itself
    downloadUrl: async (url) => tabs.post({ type: 'web.openUrl', url }),
    pickFile: async (opts) => {
      const files = await tabs.request<WebUpload[] | null>({ kind: 'pickFiles', multiple: false, title: opts.title, accept: accept(opts.filters) }, null);
      return saveUploads(files)[0] ?? null;
    },
    saveBytes: async (name, data) => {
      download(name, Buffer.from(data));
      return name;
    },
    choose: (message, options) => tabs.request<string | undefined>({ kind: 'choose', message, options }, undefined),
    notify: (message, action) =>
      tabs.post({ type: 'web.notify', message, ...(action ? { actionLabel: action.label, actionId: tabs.action(action.run) } : {}) }),
    windowFocused: () => tabs.anyFocused(),
    chatAlert: (a, open) =>
      tabs.post({
        type: 'web.notify',
        level: a.kind === 'error' ? 'error' : a.kind === 'done' ? 'info' : 'warning',
        message: `${a.title}: ${a.body.split('\n').join(' — ')}`,
        // Open: the chat in the tab where it was pressed (not a new tab)
        ...(a.conversationId ? { actionLabel: 'Open', actionId: tabs.action((tabId) => open(tabId)) } : {}),
      }),
    systemAlert: (a) => tabs.request<boolean>({ kind: 'systemAlert', title: a.title, body: a.body, conversationId: a.conversationId || null }, false, { onlyActive: true, timeoutMs: 8000 }),
    systemAlertUnavailable: () => tabs.alertUnavailable(),
    setBadge: (count, tooltip) => tabs.broadcast({ type: 'web.badge', count, tooltip }),
  };
}

/** ~ for the home folder in paths shown to the person. */
export function tildify(p: string): string {
  const h = os.homedir();
  return p === h ? '~' : p.startsWith(h + path.sep) ? `~${p.slice(h.length)}` : p;
}
