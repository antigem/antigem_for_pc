// The host side of every view (VS Code sidebar, editor tabs, or a browser tab in dev): routes view requests to the
// agent backends and sends each view only what changed in the chat it shows.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import type { AgentKind, ChatAttachment, ChatMessage, Conversation } from '../../shared/model';
import type { ChatPatch, ChatSearchHit, EditorContextView, FileSuggestion, HostToView, ProjectView, SettingItem, SettingsIndexEntry, SettingsPage, SettingsSection, UiPrefs, ViewToHost, WorkspaceFolder } from '../../shared/protocol';
import path from 'node:path';
import { HostSettings } from './settings';
import { ChatNotifier, type ChatAlert } from './notifications';
import { absPath, baseName, expandHome, folderKey, pathToUri, tildePath, uriToPath } from './paths';
import type { NotesStore } from './mcp/notes';
import type { JarvisHooks, JarvisHostApi } from './jarvis/types';
import type { BrowserHooks } from './browser/settings';
import type { PluginHooks } from './plugins/types';
import type { MemoryHooks } from './memory/types';
import { selectionBlock } from './text';
import { defaultCliPaths, type BridgeManager } from './bridge/BridgeManager';
import { AttentionFeed } from './attention';
import type { AgyBackend } from './agy/AgyBackend';
import type { PreviewServer } from './preview/server';
import type { PhoneAccess } from './phone';
import type { TeamCore } from './teams/TeamCore';
import type { TeamDms } from './teams/dms';
import { transcriptOf } from './teams/run/turnNotes';
import * as Share from './teams/share/teamShare';
import { buildSettingsIndex } from './settingsIndex';
import type { Member, MemberHealthView, TeamsAction } from './teams/models';
import type { AgentBackend, ChatState, HiddenPlacement, KeyValueStore, Logger, SendRequest } from './types';
import { RenderBundle } from './render/bundle';
import { stemAction, stemChange, stemSettingsPage } from './render/settings';
import { EgmManager } from './egm/manager';
import { egmAction, egmChange, egmGuide, egmPage, egmRootItem } from './egm/settings';
import { setupChatRequest, slashFolderOf } from './skills';
import { checkpoints, CheckpointsHost, isCheckpointPage } from './checkpoints';
import type { Pets } from './pets';
import { decodePng } from './pets/codec/png';
import type { Rgba } from './pets/codec/image';
import { PackError } from '../../shared/petPack';
import { VoiceHost } from './agy/voice/VoiceHost';
import type { VoiceAction } from '../../shared/voice';

/** What the embedding environment (VS Code or the dev server) provides. */
const IMAGE_MIME: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', svg: 'image/svg+xml', bmp: 'image/bmp' };

export interface Platform {
  workspaceFolders(): WorkspaceFolder[];
  defaultAgent(): AgentKind;
  openFile(path: string, line?: number): void;
  openUrl(url: string): void;
  copy(text: string): void;
  pickAttachments(): Promise<ChatAttachment[]>;
  searchFiles(query: string): Promise<FileSuggestion[]>;
  /** Save text with a save dialog (chat export). */
  saveText(suggestedName: string, content: string): Promise<void>;
  /** Run a command in a terminal (code block ▶). */
  runInTerminal(command: string, cwd?: string | null): void;
  /** Open text in an editor tab (diffs, long outputs). */
  openText(title: string, content: string, language?: string | null): void;
  /** Two versions side by side in a diff editor: a file on disk or text (left) against text (right, read-only). */
  openDiff?(title: string, left: { path?: string | null; text?: string | null }, right: { text: string; name: string }): void;
  /** Open a file and select a line range. */
  revealRange(path: string, startLine: number, endLine: number): void;
  openInEditor(conversationId: string): void;
  /** A modal yes / no; [action] = the yes button's label (default "Delete"). */
  confirm(message: string, action?: string): Promise<boolean>;
  prompt(message: string, value: string): Promise<string | undefined>;
  /** Stops and starts the bridge again (its hub too). */
  restartBridge(): Promise<void>;
  /** Drawer ⏻: stop the bridge + agents and keep them off; powerOn() allows starting again. */
  powerOff(): Promise<void>;
  powerOn(): void;
  isOff(): boolean;
  /**
   * The enabled agents changed (saved already): restart a running bridge started for other agents. [firstChoice]: the
   * first-run picker (nothing to ask). False = the user kept the old agents.
   */
  applyAgents?(firstChoice: boolean): Promise<boolean>;
  /** Shows the host log (VS Code output channel); absent in dev. */
  showLogs?(): void;
  bridgeInfo(): { port: number; hubPort: number; logFile: string };
  /** Folder chooser (absolute path, or null when cancelled). */
  pickFolder(): Promise<string | null>;
  /** The bridge's saved project list (shared with the AntiGem app). */
  savedProjects(): Promise<{ name: string; path: string }[]>;
  saveProject(path: string): Promise<void>;
  forgetProject(path: string): Promise<void>;
  /** Where the bridge found each agent's CLI (path, version). */
  cliStatus(): Promise<Partial<Record<AgentKind, { installed: boolean; path: string; version: string }>>>;
  /** "Save a copy" of a file the agent produced (artifact download). */
  saveCopy(path: string): Promise<void>;
  /** "Save a copy" of a file on the web: a save dialog, then the download (absent in dev). */
  downloadUrl?(url: string, name: string): Promise<void>;
  /** File chooser (absolute path, or null when cancelled); `filters` = label → extensions. */
  pickFile?(opts: { title?: string; filters?: Record<string, string[]> }): Promise<string | null>;
  /** Saves bytes with a save dialog (a pet pack's zip): the saved path, or null when cancelled. */
  saveBytes?(suggestedName: string, data: Uint8Array, filters?: Record<string, string[]>): Promise<string | null>;
  /** A modal choice between buttons: the picked label, undefined when cancelled. */
  choose?(message: string, options: string[]): Promise<string | undefined>;
  /** A system notification (VS Code toast), optionally with one action button. */
  notify?(message: string, action?: { label: string; run: () => void }): void;
  /** The VS Code window has the focus (absent = always). */
  windowFocused?(): boolean;
  /** A chat alert as a VS Code pop-up; [open] shows the chat (its "Open" button; [viewId]: the view where it was pressed). */
  chatAlert?(alert: ChatAlert, open: (viewId?: string) => void): void;
  /** A chat alert as a desktop notification (a click opens the chat); false when it could not be shown. */
  systemAlert?(alert: ChatAlert): Promise<boolean>;
  /** Why desktop notifications cannot be shown here (null = they can; absent = never). */
  systemAlertUnavailable?(): string | null;
  /** The count on the AntiGem icon (0 = none). */
  setBadge?(count: number, tooltip: string): void;
}

export interface ViewPort {
  kind: 'sidebar' | 'panel' | 'browser';
  post(msg: HostToView): void;
  /** The shown chat's title changed (editor tabs use it as their tab title). */
  onTitle?: (title: string) => void;
  /** Conversation an editor panel opens with. */
  initialConversationId?: string | null;
  /** On screen now (the side bar is open on it / the editor tab is the visible one); absent = always. */
  isVisible?(): boolean;
  /** Brings the view to the front. */
  reveal?(): void;
}

/** A settings page one platform adds (see AppHost.attachSettingsAddon). */
export interface SettingsAddon {
  /** Its page id (also the id of its row on the root). */
  id: string;
  rootItem(): SettingItem;
  page(): Promise<SettingsPage>;
  /** A setting on its page changed (throws to show an error). */
  change(id: string, value: unknown): boolean;
  /** A button on its page: the message to show, or null. */
  action(id: string): Promise<string | null>;
}

interface ViewState {
  id: string;
  port: ViewPort;
  conversationId: string | null;
  agent: AgentKind;
  unsubscribe: (() => void) | null;
  sent: Map<string, { ref: ChatMessage; json: string }>;
  order: string[];
  meta: Record<string, string>;
  /** Settings page the view shows (null = settings closed). */
  settingsPage: string | null;
}

const META_KEYS = ['conversation', 'isStreaming', 'isLoading', 'error', 'queued', 'approvals', 'question', 'artifacts', 'workingLabel', 'controls', 'notice', 'modelId', 'readOnly'] as const;

export class AppHost {
  private views = new Map<string, ViewState>();
  private unsubs: Array<() => void> = [];
  private settings: HostSettings;
  /** Local server for Interactive Apps, local videos and YouTube embeds (set by the embedder; absent = not shown). */
  preview: PreviewServer | null = null;
  private editorCtx: EditorContextView | null = null;
  /** The view the user interacted with last (VS Code commands deliver chips there). */
  private lastActive: string | null = null;
  /** Tells the user when a chat they sent finishes or needs them (and they are not looking at it). */
  private notifier: ChatNotifier;
  /** Settings → STEM & diagrams (src/core/render): the render bundle, the chat's STEM blocks, what agents are told. */
  private render: RenderBundle;
  /** Settings → Agents → EGM (src/core/egm): install, settings and the `/egm` commands. */
  private egm: EgmManager;
  /** Project checkpoints (src/core/checkpoints): the chats' restore points, the restore sheet, Settings → Project checkpoints. */
  private checkpoints: CheckpointsHost;
  /** Antigravity voice calls (src/core/agy/voice): one call at a time in this window. */
  private voice: VoiceHost;

  constructor(
    private backends: Partial<Record<AgentKind, AgentBackend>>,
    private platform: Platform,
    private log: Logger,
    private store: KeyValueStore,
  ) {
    this.settings = new HostSettings(store);
    this.render = new RenderBundle(store, log, () => this.preview);
    this.egm = new EgmManager(store, log);
    this.settings.renderContext = () => this.render.promptSection();
    this.settings.egm = this.egm;
    this.checkpoints = new CheckpointsHost(checkpoints, {
      conversations: () => this.rawConversations(),
      openDiff: platform.openDiff && ((t, l, r) => platform.openDiff!(t, l, r)),
      openText: (t, c, l) => platform.openText(t, c, l),
      refreshPages: () => this.refreshPages((p) => p === 'root' || isCheckpointPage(p)),
      log,
    });
    this.render.onChange(() => {
      this.broadcast({ type: 'renderState', state: this.render.view() });
      this.refreshPages((p) => p === 'stem');
    });
    let egmCommands = JSON.stringify(this.egm.slashItems());
    this.egm.onChange(() => {
      this.refreshPages((p) => p === 'egm' || p === 'agents');
      // installed, removed, switched on / off: the `/` lists change
      const now = JSON.stringify(this.egm.slashItems());
      if (now === egmCommands) return;
      egmCommands = now;
      for (const b of this.active()) this.broadcast({ type: 'commands', agent: b.kind, commands: this.commandsFor(b.kind) });
    });
    // once: the default look became "VS Code" (its own theme colors). Saved prefs always carry the mode (any pref
    // change saves them whole), so an install that was on the old default Auto moves to the new default.
    const saved = store.get<Record<string, unknown>>('ui.prefs');
    if (saved && !store.get<boolean>('ui.themeDefaultVscode')) {
      if (saved.theme == null || saved.theme === 'auto') store.set('ui.prefs', { ...saved, theme: 'vscode' });
    }
    store.set('ui.themeDefaultVscode', true);
    this.notifier = new ChatNotifier({
      backend: (k) => this.backendFor(k),
      chatTitle: (id) => this.rawConversations().find((c) => c.id === id)?.title || 'Chat',
      isWatching: (id) => this.isWatching(id),
      windowFocused: () => this.platform.windowFocused?.() ?? true,
      prefs: () => this.settings.notifyPrefs(),
      system: platform.systemAlert && ((a) => (platform.systemAlertUnavailable?.() ? Promise.resolve(false) : platform.systemAlert!(a))),
      inApp: platform.chatAlert && ((a) => platform.chatAlert!(a, (viewId) => this.revealChat(a.conversationId, viewId))),
      setBadge: platform.setBadge && ((n, tip) => platform.setBadge!(n, tip)),
      log,
    });
    for (const b of Object.values(this.backends)) {
      if (!b) continue;
      this.unsubs.push(
        b.onChange((what) => {
          // (members' health follows their agents)
          if (what === 'status' || what === 'models') this.teams?.bump();
          if (what === 'status') this.broadcast({ type: 'agents', agents: this.agentStatuses() });
          else if (what === 'conversations') this.broadcast({ type: 'conversations', conversations: this.allConversations() });
          else if (what === 'models') this.broadcast({ type: 'models', state: b.models() });
          else if (what === 'commands') this.broadcast({ type: 'commands', agent: b.kind, commands: this.commandsFor(b.kind) });
          else if (what === 'settings') this.refreshSettings();
          else if (what === 'controls') {
            // new-chat screens of this agent show its default controls
            for (const v of this.views.values())
              if (!v.conversationId && v.agent === b.kind) v.port.post({ type: 'chat', conversationId: null, patch: { controls: b.controls?.(null) ?? [] } });
          }
          if (what === 'status' || what === 'models') this.refreshSettings(true);
        }),
      );
      b.setNotifier?.((level, message) => this.broadcast({ type: 'toast', level, message }));
      if (this.isEnabled(b.kind)) b.start();
    }
    this.voice = new VoiceHost({
      agy: () => this.backendFor('AGY') as AgyBackend | undefined,
      store,
      log,
      broadcast: (msg) => this.broadcast(msg),
      // the voice agent moved the call to a chat it started: the views showing the call's chat go there
      moveViews: (from, to) => {
        for (const v of this.views.values()) if (v.conversationId === from) this.show(v, to, 'AGY');
      },
    });
    this.voice.attach(this.backends.AGY as AgyBackend | undefined);
  }

  /** Starts the bridge again after the drawer's ⏻ (Reconnect, or the view opened again) and retries every agent. */
  reconnect() {
    if (this.platform.isOff()) {
      this.platform.powerOn();
      this.broadcast({ type: 'agents', agents: this.agentStatuses() });
      this.broadcast({ type: 'toast', level: 'info', message: 'Starting AntiGem…' });
    }
    for (const b of this.active()) b.retry();
  }

  /** Sends a message to every view. */
  broadcastAll(msg: HostToView) {
    this.broadcast(msg);
  }

  // ------------------------------------------------------------------ chat notifications

  /** The user has this chat on screen: VS Code focused and a visible view shows it. */
  private isWatching(conversationId: string): boolean {
    if (!(this.platform.windowFocused?.() ?? true)) return false;
    for (const v of this.views.values()) if (v.conversationId === conversationId && (v.port.isVisible?.() ?? true)) return true;
    return false;
  }

  // ------------------------------------------------------------------ the pet's attention feed

  private attention: AttentionFeed | null = null;
  private attentionTimer: NodeJS.Timeout | null = null;

  /** Follows what every chat needs the user for (the pet's badge, reactions and glance); never a notification. */
  attachAttention(bridge: BridgeManager) {
    if (this.attention) return;
    this.attention = new AttentionFeed({
      bridge,
      agy: () => this.backends.AGY as AgyBackend | undefined,
      onChange: () => {
        // a burst of steps is one message
        if (this.attentionTimer) return;
        this.attentionTimer = setTimeout(() => {
          this.attentionTimer = null;
          this.broadcast({ type: 'attention', chats: this.attention?.chats() ?? [] });
        }, 250);
      },
      log: this.log,
    });
    this.attention.start();
  }

  /** Stops a chat that may not be open anywhere: it is followed for a moment so its own stop works (Jarvis' driver). */
  private async stopAnywhere(agent: AgentKind, id: string) {
    const b = this.backendFor(agent);
    if (!b) return;
    let unsub: () => void = () => undefined;
    const loaded = new Promise<void>((res) => {
      unsub = b.subscribe(id, (st) => {
        if (!st.isLoading) res();
      });
    });
    await Promise.race([loaded, new Promise((r) => setTimeout(r, 3000))]);
    try {
      await b.stop(id);
    } finally {
      setTimeout(unsub, 30_000);
    }
  }

  /** Window focus or a view's visibility changed: chats now on screen are read. */
  attentionChanged() {
    this.notifier.seen();
  }

  /**
   * A notification was clicked: show the chat (the view that has it, else the side bar, else an editor tab). [viewId]:
   * the view where it was clicked; a browser tab (antigem-web) shows the chat itself instead of opening another tab.
   */
  revealChat(conversationId: string, viewId?: string) {
    if (!conversationId) return;
    const views = [...this.views.values()];
    const showing = views.find((v) => v.conversationId === conversationId && v.port.reveal);
    const asked = viewId ? this.views.get(viewId) : undefined;
    if (asked && asked.port.kind === 'browser') {
      if (asked.conversationId !== conversationId) this.show(asked, conversationId, this.agentOf(conversationId) ?? asked.agent);
    } else if (showing) {
      showing.port.reveal!();
    } else {
      const side = views.find((v) => v.port.kind === 'sidebar');
      if (side) {
        this.show(side, conversationId, this.agentOf(conversationId) ?? side.agent);
        side.port.reveal?.();
      } else this.platform.openInEditor(conversationId);
    }
    this.notifier.markRead(conversationId);
  }

  // ------------------------------------------------------------------ shared prefs (theme MCP) and notes

  getUiPrefs(): Record<string, unknown> {
    return this.uiPrefs() as Record<string, unknown>;
  }

  /** Changes shared view prefs and re-themes every view (theme_mcp, settings). */
  patchUiPrefs(patch: Record<string, unknown>) {
    const prefs = { ...this.uiPrefs(), ...patch } as UiPrefs;
    this.store.set('ui.prefs', prefs);
    this.broadcast({ type: 'uiPrefs', prefs });
  }

  private notes: NotesStore | null = null;

  /** The notes store the Notes screen and notes_mcp share; every change reaches open views. */
  attachNotes(store: NotesStore) {
    this.notes = store;
    store.onChange((all) => this.broadcast({ type: 'notes', notes: all }));
  }

  // ------------------------------------------------------------------ picture pets (src/core/pets)

  private pets: Pets | null = null;
  /** Views showing the Pet Store: they get its state on every change. */
  private petStoreViews = new Set<string>();
  private petStoreTimer: NodeJS.Timeout | null = null;
  /** SVG frames (pet_create) waiting for a view to draw them. */
  private rasterWaits = new Map<string, { resolve: (img: Rgba) => void; reject: (e: Error) => void; timer: NodeJS.Timeout }>();

  /** Picture pets: the packs (Settings → Pets), the Pet Store, and what pet_mcp needs from the views. */
  attachPets(p: Pets) {
    this.pets = p;
    p.bind({
      prefs: () => this.getUiPrefs(),
      patchPrefs: (patch) => this.patchUiPrefs(patch),
      play: (what, ms) => {
        if (!this.views.size) return false;
        this.broadcast({ type: 'petPlay', what, ms });
        return this.uiPrefs().gemmyEnabled !== false;
      },
      rasterize: (svg, width, height) => this.rasterize(svg, width, height),
    });
    p.packs.onChange((packs) => {
      this.broadcast({ type: 'petPacks', packs });
      this.postPetStore();
    });
    p.store.onChange(() => this.postPetStore());
    // another VS Code window may serve pet_mcp: its packs show here too
    p.packs.watch();
  }

  /** The Pet Store's state to the views that show it (download progress ticks are batched). */
  private postPetStore() {
    if (!this.pets || !this.petStoreViews.size || this.petStoreTimer) return;
    this.petStoreTimer = setTimeout(() => {
      this.petStoreTimer = null;
      if (!this.pets) return;
      const store = this.pets.store.view();
      for (const id of this.petStoreViews) this.views.get(id)?.port.post({ type: 'petStore', store });
    }, 120);
  }

  /** An open view draws [svg] at width × height (the first answer wins); no answer in 10 s is an error. */
  private rasterize(svg: string, width: number, height: number): Promise<Rgba> {
    if (!this.views.size) {
      return Promise.reject(new PackError('frames', 'SVG frames are drawn by an open AntiGem view and none is open: open AntiGem, or send PNG frames or pixel text'));
    }
    const reqId = randomUUID();
    return new Promise<Rgba>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.rasterWaits.delete(reqId);
        reject(new PackError('frames', 'no AntiGem view drew the SVG frame within 10 s: open AntiGem, or send PNG frames or pixel text'));
      }, 10_000);
      this.rasterWaits.set(reqId, { resolve, reject, timer });
      this.broadcast({ type: 'petRasterize', reqId, svg, width, height });
    });
  }

  private rasterized(reqId: string, dataUrl: string | null, error?: string) {
    const w = this.rasterWaits.get(reqId);
    if (!w) return;
    this.rasterWaits.delete(reqId);
    clearTimeout(w.timer);
    const m = dataUrl ? /^data:image\/png;base64,(.*)$/s.exec(dataUrl) : null;
    if (!m) {
      w.reject(new PackError('frames', `an SVG frame could not be drawn: ${error || 'the view sent no picture'}`));
      return;
    }
    try {
      w.resolve(decodePng(Buffer.from(m[1], 'base64'), { maxSide: 4096 }));
    } catch (e) {
      w.reject(new PackError('frames', `an SVG frame could not be drawn: ${e instanceof Error ? e.message : String(e)}`));
    }
  }

  /** Settings → Pets: import a zip, export a pack, delete one. */
  private async petPackAction(v: ViewState, action: 'import' | 'export' | 'delete', id?: string) {
    const pets = this.pets;
    if (!pets) throw new Error('Picture pets are not available here');
    const explain = (e: unknown) => (e instanceof PackError ? `${e.code}: ${e.detail}` : e instanceof Error ? e.message : String(e));
    if (action === 'import') {
      if (!this.platform.pickFile) throw new Error('Importing a pack is not available here');
      const file = await this.platform.pickFile({ title: 'Import a pet pack', filters: { 'Pet pack (.zip)': ['zip'] } });
      if (!file) {
        v.port.post({ type: 'petImported', id: null });
        return;
      }
      try {
        // the view shows the result (stats, notes, Use), as the app's dialog does
        const r = await pets.packs.importZip(file);
        v.port.post({ type: 'petImported', id: r.info.id });
      } catch (e) {
        v.port.post({ type: 'petImported', id: null });
        this.toast(v, 'error', `Could not import the pack: ${explain(e)}`);
      }
      return;
    }
    const info = id ? pets.packs.info(id) : undefined;
    if (!id || !info) throw new Error(`No pack "${id ?? ''}"`);
    if (action === 'export') {
      if (!this.platform.saveBytes) throw new Error('Exporting a pack is not available here');
      const saved = await this.platform.saveBytes(`${id}.zip`, pets.packs.exportZip(id), { 'Pet pack (.zip)': ['zip'] });
      if (saved) this.toast(v, 'info', `Saved ${baseName(saved)}`);
      return;
    }
    if (!(await this.platform.confirm(`Delete ${info.name}? It is removed from this computer. A zip you exported stays.`, 'Delete'))) return;
    await pets.deletePack(id);
  }

  /** The Pet Store page. */
  private async petStoreAction(v: ViewState, action: 'open' | 'close' | 'refresh' | 'install' | 'addSource' | 'removeSource' | 'picture', key?: string, link?: string) {
    const pets = this.pets;
    if (!pets) throw new Error('The Pet Store is not available here');
    const store = pets.store;
    const send = () => v.port.post({ type: 'petStore', store: store.view() });
    switch (action) {
      case 'open':
        this.petStoreViews.add(v.id);
        send();
        // the app reads the lists each time the store opens; a quick reopen uses the last ones
        if (store.age() > 2 * 60_000) await store.refresh();
        return;
      case 'close':
        this.petStoreViews.delete(v.id);
        return;
      case 'refresh':
        await store.refresh();
        send();
        return;
      case 'install': {
        const e = store.all().find((x) => `${x.source.key}#${x.id}` === key);
        if (!e) throw new Error('That pet is not in the store lists any more: refresh and try again');
        try {
          const r = await store.install(e, pets.tmpDir);
          this.toast(v, 'info', `${r.info.name} is ready`);
        } catch (x) {
          this.toast(v, 'error', `Could not get it: ${x instanceof PackError ? `${x.code}: ${x.detail}` : x instanceof Error ? x.message : String(x)}`);
        }
        return;
      }
      case 'addSource':
        try {
          await store.addSource(link ?? '');
          send();
        } catch (x) {
          // the add dialog shows the reason it finds under the link it sent
          const view = store.view();
          v.port.post({ type: 'petStore', store: { ...view, errors: { ...view.errors, [(link ?? '').trim()]: x instanceof Error ? x.message : String(x) } } });
        }
        return;
      case 'removeSource':
        if (key) store.removeSource(key);
        send();
        return;
      case 'picture': {
        const e = store.all().find((x) => `${x.source.key}#${x.id}` === key);
        if (!e?.previewUrl) return;
        v.port.post({ type: 'petStorePicture', previewUrl: e.previewUrl, dataUrl: await store.picture(e) });
        return;
      }
    }
  }

  // ------------------------------------------------------------------ Jarvis (src/core/jarvis): hooks both ways

  private jarvis: JarvisHooks | null = null;

  // ------------------------------------------------------------------ AntiGem browser extension (src/core/browser)

  private browser: BrowserHooks | null = null;

  // ------------------------------------------------------------------ Connect phone (src/core/phone)

  private phone: PhoneAccess | null = null;

  // ------------------------------------------------------------------ settings pages one platform adds

  private addons: SettingsAddon[] = [];

  /**
   * A settings page only one platform has (antigem-web: Git commit generator): a row on the settings root, its page,
   * its changes and buttons. Returns what to call when the add-on's status changed (its page is drawn again).
   */
  attachSettingsAddon(a: SettingsAddon): () => void {
    this.addons.push(a);
    return () => {
      for (const v of this.views.values()) if (v.settingsPage === 'root' || v.settingsPage === a.id) void this.postSettings(v);
    };
  }

  /** Settings → Connect phone (page 'phone'): the AntiGem app on a phone uses this PC's agents. */
  attachPhone(p: PhoneAccess) {
    this.phone = p;
    p.onChange(() => {
      for (const v of this.views.values()) if (v.settingsPage === 'root' || v.settingsPage === 'phone') void this.postSettings(v);
    });
  }

  // ------------------------------------------------------------------ Teams (src/core/teams)

  private teams: TeamCore | null = null;
  private teamDms: TeamDms | null = null;
  /** Another window runs members: its chat actions go there (src/core/teams/chats forwardToLeader). */
  private teamsForward: ((a: TeamsAction) => Promise<{ ok: boolean; id?: string | null; error?: string | null; text?: string | null }>) | null = null;
  /** The member chats the list knew last time (a change re-sends the chat list). */
  private teamChatsKey = '';

  /** Teams: every change reaches the open views (their Teams page, the drawer's badge, member chats in the list). */
  attachTeams(core: TeamCore, dms: TeamDms, forward?: (a: TeamsAction) => Promise<{ ok: boolean; id?: string | null; error?: string | null; text?: string | null }>) {
    this.teams = core;
    this.teamDms = dms;
    this.teamsForward = forward ?? null;
    this.unsubs.push(
      core.onChange(() => {
        this.broadcast({ type: 'teams', snap: core.snapshot() });
        // a new DM, a renamed / deleted member: the chat list draws member chats differently
        const key = JSON.stringify([[...core.db.listedMembers()], core.members.map((m) => [m.id, m.name, m.look])]);
        if (key !== this.teamChatsKey) {
          this.teamChatsKey = key;
          this.broadcast({ type: 'conversations', conversations: this.allConversations() });
        }
      }),
    );
  }

  /**
   * Can this member work right now? (the app's MemberHealth.check, from the agents' own states, so it costs nothing):
   * the reason names what is wrong and the fix the UI offers.
   */
  memberHealth(m: Member, work = false): MemberHealthView {
    const agent = m.agent as AgentKind;
    const names: Record<string, string> = { CLAUDE: 'Claude Code', CODEX: 'Codex', OPENCODE: 'OpenCode', AGY: 'Antigravity' };
    const name = names[agent] ?? agent;
    const choice = work ? (m.work ?? m.talk) : m.talk;
    const bad = (reason: string, fix: MemberHealthView['fix']): MemberHealthView => ({ ok: false, reason, fix, model: choice.model, onBackup: false, effort: choice.effort });
    const b = this.backends[agent];
    if (!b) return bad(`${name} is not on this computer`, 'NONE');
    if (!this.isEnabled(agent)) return bad(`${name} is turned off`, 'TURN_ON_AGENT');
    const st = b.status();
    if (st.state === 'not_installed') return bad(`${name} is not installed`, 'INSTALL');
    if (st.signedOut) return bad(`Signed out of ${agent === 'CLAUDE' ? 'Claude' : name}`, 'SIGN_IN');
    if (st.state === 'offline' || st.state === 'error') return bad(agent === 'AGY' ? 'Antigravity is not reachable' : `${name}: ${st.detail?.trim() || st.label}`, 'OPEN_TROUBLESHOOT');
    const models = b.models().models;
    // the list is not loaded yet: trust the member's choice (the agent itself reports a wrong one)
    if (!choice.model.trim() || !models.length) return { ok: true, reason: '', fix: 'NONE', model: choice.model, onBackup: false, effort: choice.effort };
    const has = (id: string) => models.some((x) => x.id === id || x.key === id);
    if (has(choice.model)) return { ok: true, reason: '', fix: 'NONE', model: choice.model, onBackup: false, effort: choice.effort };
    const backup = m.backupModels.find(has);
    if (backup) return { ok: true, reason: '', fix: 'NONE', model: backup, onBackup: true, effort: choice.effort };
    return bad(`Model ${choice.model} is no longer offered`, 'PICK_MODEL');
  }

  /** Opens the Teams page in the views (a member's page on top when memberId is given). */
  openTeams(memberId?: string | null) {
    this.broadcast({ type: 'teamsShow', memberId: memberId ?? null });
  }

  /** Settings → Browser (pages 'browser*'); its status changes refresh the pages that show it. */
  attachBrowser(b: BrowserHooks) {
    this.browser = b;
    b.onChange(() => {
      for (const v of this.views.values()) if (v.settingsPage === 'root' || v.settingsPage?.startsWith('browser')) void this.postSettings(v);
    });
  }

  // ------------------------------------------------------------------ custom AntiGem plugins (src/core/plugins)

  private plugins: PluginHooks | null = null;

  /** Custom plugins: `/plu:` items and expansion, Settings → Custom AntiGem Plugins. */
  attachPlugins(p: PluginHooks) {
    this.plugins = p;
    this.settings.pluginGuide = (id, skill) => p.guide(id, skill);
    p.bind({
      broadcast: (msg) => this.broadcast(msg),
      // only the pages that show plugins (install progress ticks must not rebuild an agent's page)
      refreshSettings: () => {
        for (const v of this.views.values()) if (v.settingsPage === 'root' || v.settingsPage === 'plugins' || v.settingsPage?.startsWith('plugins.')) void this.postSettings(v);
      },
      refreshCommands: () => {
        for (const b of this.active()) this.broadcast({ type: 'commands', agent: b.kind, commands: this.commandsFor(b.kind) });
      },
      openSettings: (page) => {
        const id = this.activeViewId();
        if (id) this.views.get(id)?.port.post({ type: 'jarvisNavigate', screen: 'settings', settingsPage: page });
      },
    });
  }

  // ------------------------------------------------------------------ Agent memory (src/core/memory)

  private memory: MemoryHooks | null = null;

  /** Agent memory: the memory text of a chat's first message, syncing chats, the chips, Settings → Agents → Agent memory. */
  attachMemory(m: MemoryHooks) {
    this.memory = m;
    m.bind({
      backend: (k) => this.backendFor(k),
      allBackends: () => Object.values(this.backends).filter((b): b is AgentBackend => !!b),
      conversations: () => this.rawConversations(),
      isJarvisChat: (id) => this.jarvis?.isJarvisTarget(id, false, false) ?? false,
      isShown: (id) => [...this.views.values()].some((v) => v.conversationId === id),
      broadcast: (msg) => this.broadcast(msg),
      refreshPages: () => this.refreshPages((p) => p === 'agents' || p === 'memory' || p.startsWith('memory.')),
      openText: (title, content, language) => this.platform.openText(title, content, language),
      workspaceFolder: () => this.platform.workspaceFolders()[0]?.path ?? null,
    });
  }

  /** The Jarvis engine: wraps sends to Jarvis chats, tags the chat list, owns the 'jarvis' settings pages. */
  attachJarvis(j: JarvisHooks) {
    this.jarvis = j;
    this.broadcast({ type: 'jarvis', state: j.snapshot(), full: true });
    this.broadcast({ type: 'conversations', conversations: this.allConversations() });
  }

  /** What the Jarvis engine may use of the host. */
  jarvisApi(): JarvisHostApi {
    const lastView = () => {
      const id = this.activeViewId();
      return id ? (this.views.get(id) ?? null) : null;
    };
    return {
      backend: (k) => this.backendFor(k),
      enabledKinds: () => this.enabledKinds(),
      conversations: () => this.rawConversations(),
      defaultAgent: () => this.defaultAgent(),
      setDefaultAgent: (k) => this.store.set('chat.defaultAgent', k),
      projects: () => this.projects(),
      workspaceFolders: () => this.platform.workspaceFolders(),
      saveProject: (p) => this.platform.saveProject(p),
      screenChat: () => {
        const v = lastView();
        return v ? { conversationId: v.conversationId, agent: v.agent } : null;
      },
      showChat: (id, agent) => {
        const v = lastView();
        if (!v) return;
        this.show(v, id, id ? (agent ?? this.agentOf(id) ?? v.agent) : (agent ?? v.agent));
        if (id) v.port.post({ type: 'jarvisNavigate', screen: 'chat', conversationId: id, settingsPage: null });
      },
      postActive: (msg) => lastView()?.port.post(msg),
      broadcast: (msg) => this.broadcast(msg),
      refreshConversations: () => this.broadcast({ type: 'conversations', conversations: this.allConversations() }),
      refreshSettings: () => this.refreshSettings(),
      expand: (t) => this.settings.expand(t),
      contextEntries: () => this.settings.contextEntries(),
      builtInContext: (h, agent) => this.settings.builtInFor(agent, h),
      uiPrefs: () => this.getUiPrefs(),
      patchUiPrefs: (p) => this.patchUiPrefs(p),
      editorContext: () => this.editorCtx,
      openFile: (p, line) => this.platform.openFile(p, line),
      openUrl: (u) => this.platform.openUrl(u),
      searchFiles: (q) => this.platform.searchFiles(q),
      isOff: () => this.platform.isOff(),
      teams: () => this.teams,
      sendToMember: (memberId, text) => this.sendToMember(memberId, text),
    };
  }

  /** A member's DM from code (Jarvis' jarvis_teams_send as=message): a new listed chat of that member, as the chat screen sends it. */
  private async sendToMember(memberId: string, text: string): Promise<void> {
    const m = this.teams?.member(memberId);
    if (!m || !this.teamDms) throw new Error('No such member');
    const agent = m.agent as AgentKind;
    const backend = this.backendFor(agent);
    if (!backend) throw new Error(`${agent} is not on`);
    const req: SendRequest = { conversationId: randomUUID(), isNew: true, text, attachments: [], modelId: null, workspaceUri: this.platform.workspaceFolders()[0]?.uri ?? null };
    const team = await this.teamDms.prepareSend(req, agent, text, memberId);
    if (!team) throw new Error(`${m.name} can't take messages now`);
    this.notifier.track(team.req.conversationId, agent);
    await backend.send(team.req);
  }

  /** The editor's active file / selection (every view shows it as an offer chip). */
  setEditorContext(ctx: EditorContextView | null) {
    this.editorCtx = ctx;
    this.broadcast({ type: 'editorContext', context: ctx });
  }

  /** The view the user used last, if it is still open. */
  activeViewId(): string | null {
    if (this.lastActive && this.views.has(this.lastActive)) return this.lastActive;
    return this.views.keys().next().value ?? null;
  }

  // ------------------------------------------------------------------ attachments, search, files

  /** A dropped / picked path as a composer chip (images inline when small). */
  private attachmentFor(p: string, i: number): ChatAttachment | null {
    let st: fs.Stats;
    try {
      st = fs.statSync(p);
    } catch {
      return null;
    }
    const name = path.basename(p) || p;
    if (st.isDirectory()) return { id: `att_${Date.now()}_${i}`, name, path: p, isImage: false, isAudio: false, size: 0, reference: true, kind: 'folder', mimeType: 'inode/directory' };
    const ext = path.extname(p).slice(1).toLowerCase();
    const mime = IMAGE_MIME[ext] ?? null;
    const isImage = !!mime && st.size <= 5 * 1024 * 1024;
    return {
      id: `att_${Date.now()}_${i}`,
      name,
      path: p,
      isImage,
      isAudio: false,
      size: st.size,
      mimeType: mime,
      base64: isImage ? fs.readFileSync(p).toString('base64') : null,
      reference: !isImage,
      kind: isImage ? 'image' : 'file',
    };
  }

  attachmentsForPaths(paths: string[]): ChatAttachment[] {
    return paths.map((p, i) => this.attachmentFor(p, i)).filter((a): a is ChatAttachment => !!a);
  }

  private async searchChats(query: string): Promise<ChatSearchHit[]> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    const hits = new Map<string, ChatSearchHit>();
    const all = this.allConversations();
    for (const c of all) {
      if (c.title.toLowerCase().includes(q)) hits.set(c.id, { conversationId: c.id, agent: c.agent, title: c.title, snippet: c.title, updatedAt: c.updatedAt });
    }
    const results = await Promise.all(this.active().map((b) => (b.search ? b.search(query).catch(() => []) : Promise.resolve([]))));
    for (const list of results)
      for (const h of list) {
        const c = all.find((x) => x.id === h.conversationId);
        if (!c) continue;
        hits.set(c.id, { conversationId: c.id, agent: c.agent, title: c.title, snippet: h.snippet, updatedAt: c.updatedAt });
      }
    return [...hits.values()].sort((a, b) => b.updatedAt - a.updatedAt).slice(0, 100);
  }

  // ------------------------------------------------------------------ enabled agents

  private static ALL: AgentKind[] = ['AGY', 'CLAUDE', 'CODEX', 'OPENCODE'];

  /**
   * Agents switched on in Settings → Agents. None until the first-run picker saved a choice: nothing starts (no
   * bridge, no agent CLI) before the user said which agents to use.
   */
  private enabledKinds(): AgentKind[] {
    const saved = this.store.get<AgentKind[]>('agents.enabled');
    if (!saved) return [];
    return AppHost.ALL.filter((k) => this.backends[k] && saved.includes(k));
  }

  private isEnabled(kind: AgentKind): boolean {
    return this.enabledKinds().includes(kind);
  }

  /** Backends that are registered and enabled. */
  private active(): AgentBackend[] {
    return this.enabledKinds().map((k) => this.backends[k]!).filter(Boolean);
  }

  /** Returns false when the user kept the old agents (declined the bridge restart the change needs). */
  private async setEnabled(kinds: AgentKind[]): Promise<boolean> {
    const next = AppHost.ALL.filter((k) => kinds.includes(k) && this.backends[k]);
    if (!next.length) throw new Error('Keep at least one agent enabled');
    const before = this.store.get<AgentKind[]>('agents.enabled');
    this.store.set('agents.enabled', next);
    // the bridge runs only the enabled agents (--no-hub, --no-claude…): a running one is restarted for the new set
    if (!(await (this.platform.applyAgents?.(before === undefined) ?? Promise.resolve(true)))) {
      this.store.set('agents.enabled', before);
      return false;
    }
    for (const k of next) this.backends[k]?.start();
    for (const b of this.active()) b.retry();
    // a new-chat screen on an agent that is now off (the first-run choice, or one turned off) moves to an enabled one
    for (const v of this.views.values()) if (!v.conversationId && !next.includes(v.agent)) this.show(v, null, this.defaultAgent());
    this.broadcast({ type: 'agents', agents: this.agentStatuses() });
    this.broadcast({ type: 'conversations', conversations: this.allConversations() });
    for (const b of this.active()) this.broadcast({ type: 'models', state: b.models() });
    return true;
  }

  /** Agent of a new chat: the one picked last (remembered), if still enabled, else the first enabled one. */
  private defaultAgent(): AgentKind {
    const enabled = this.enabledKinds();
    const last = this.settings.defaultAgent(this.platform.defaultAgent());
    return enabled.includes(last) ? last : (enabled[0] ?? 'AGY');
  }

  /** Custom commands (every agent) + the agent's own. */
  private commandsFor(agent: AgentKind) {
    return [...(this.plugins?.slashItems() ?? []), ...this.settings.slashItems(), ...(this.backendFor(agent)?.commands() ?? [])];
  }

  // ------------------------------------------------------------------ settings

  private backendForPage(page: string, id: string): AgentBackend | undefined {
    const key = page === 'root' ? id : page;
    const prefix = key.split('.')[0];
    const map: Record<string, AgentKind> = { agy: 'AGY', claude: 'CLAUDE', codex: 'CODEX', opencode: 'OPENCODE' };
    return map[prefix] ? this.backends[map[prefix]] : undefined;
  }

  private async buildSettings(page: string): Promise<SettingsPage> {
    if (page === 'root') {
      // the root only links to pages (as the app): each agent, chat features, connection
      // as the app's main menu: one card with "Agents" (choose agents, CLI paths) and each enabled agent's page
      const agentRows = this.active()
        .map((b) => b.settings?.rootItem())
        .filter((s): s is SettingItem => !!s);
      const sections: SettingsSection[] = [
        { id: 'agents', title: '', items: [{ kind: 'page', id: 'agents', label: 'Agents', icon: 'smart_toy', description: `${this.enabledKinds().length} enabled` }, ...agentRows] },
        this.settings.chatSection(),
        ...(this.browser ? [{ id: 'browser', title: '', items: [this.browser.rootItem()] } satisfies SettingsSection] : []),
        ...(this.plugins ? [{ id: 'plugins', title: '', items: [this.plugins.settings.rootItem()] } satisfies SettingsSection] : []),
        { id: 'checkpoints', title: '', items: [this.checkpoints.settings.rootItem()] },
        ...this.addons.map((a) => ({ id: a.id, title: '', items: [a.rootItem()] }) satisfies SettingsSection),
        ...(this.jarvis ? [{ id: 'jarvis', title: '', items: [this.jarvis.settings.rootItem()] } satisfies SettingsSection] : []),
        {
          id: 'system',
          title: '',
          items: [
            { kind: 'page', id: 'connection', label: 'Bridge & connection', icon: 'lan', description: `127.0.0.1:${this.platform.bridgeInfo().port}` },
            ...(this.phone ? [this.phone.rootItem()] : []),
          ],
        },
      ];
      return { id: 'root', title: 'Settings', sections };
    }
    if (page === 'agents') {
      const labels: Record<AgentKind, string> = { AGY: 'Antigravity', CLAUDE: 'Claude Code', CODEX: 'Codex', OPENCODE: 'OpenCode' };
      return {
        id: 'agents',
        title: 'Agents',
        sections: [
          {
            id: 'enabled',
            title: '',
            items: [
              {
                kind: 'checklist',
                id: 'agents.enabled',
                label: 'Enabled agents',
                description: 'The agents you can start chats with',
                values: this.enabledKinds(),
                options: AppHost.ALL.map((k) => ({
                  value: k,
                  label: labels[k],
                  description: this.backends[k] ? (this.backends[k]!.status().detail ?? null) : 'Not available yet',
                })),
              },
            ],
          },
          // EGM design reviews (src/core/egm), under the agents like the app's EgmEntryRow
          { id: 'egm', title: '', items: [egmRootItem(this.egm)] },
          // Agent memory & history (src/core/memory), the app's AgentMemoryEntryRow
          ...(this.memory ? [{ id: 'memory', title: '', items: [this.memory.settings.rootItem()] }] : []),
          await this.cliLocationsSection(),
        ],
      };
    }
    if (page === 'connection') return this.settings.connectionPage(this.platform.bridgeInfo(), !!this.platform.showLogs);
    if (page === 'notifications')
      return this.settings.notificationsPage(this.platform.systemAlert ? (this.platform.systemAlertUnavailable?.() ?? null) : 'Not available here');
    if (page === 'agy') {
      // Antigravity page + which agy history the hub uses (host-owned: switching restarts the bridge)
      const p = (await this.backendForPage(page, '')?.settings?.page(page)) ?? { id: page, title: 'Antigravity', sections: [] };
      return { ...p, sections: [...p.sections, this.agyHistorySection()] };
    }
    if (this.jarvis && (page === 'jarvis' || page.startsWith('jarvis.'))) return this.jarvis.settings.page(page);
    if (this.browser && (page === 'browser' || page.startsWith('browser.'))) return this.browser.page(page);
    if (this.phone && page === 'phone') return this.phone.page(page);
    if (this.plugins && (page === 'plugins' || page.startsWith('plugins.'))) return this.plugins.settings.page(page);
    if (page === 'stem') return stemSettingsPage(this.render);
    if (page === 'egm') return egmPage(this.egm);
    if (isCheckpointPage(page)) return this.checkpoints.settings.page(page);
    if (this.memory && (page === 'memory' || page.startsWith('memory.'))) return this.memory.settings.page(page);
    const addon = this.addons.find((a) => a.id === page);
    if (addon) return addon.page();
    const own = this.settings.page(page);
    if (own) return own;
    const backend = this.backendForPage(page, '');
    const p = await backend?.settings?.page(page);
    return p ?? { id: page, title: 'Settings', sections: [] };
  }

  /** Antigravity → Chat history: which ~/.gemini/<folder> the hub reads and writes. */
  private agyHistorySection(): SettingsSection {
    const home = os.homedir();
    const count = (name: string) => {
      try {
        return fs.readdirSync(path.join(home, '.gemini', name, 'conversations')).filter((f) => !f.startsWith('.')).length;
      } catch {
        return 0;
      }
    };
    const current = this.store.get<string>('agy.dataDir') ?? 'antigravity-ide';
    const opts = [
      { value: 'antigravity-ide', label: 'Antigravity IDE', what: '~/.gemini/antigravity-ide' },
      { value: 'antigravity', label: 'Antigravity app', what: '~/.gemini/antigravity' },
      { value: 'antigravity-cli', label: 'agy CLI (as the AntiGem app)', what: '~/.gemini/antigravity-cli' },
    ];
    return {
      id: 'agy-history',
      title: '',
      agent: 'AGY',
      items: [
        {
          kind: 'select',
          id: 'agy.dataDir',
          label: 'Chat history',
          description: 'Which Antigravity history the sidebar shows and new chats are saved to. Switching restarts the bridge.',
          value: current,
          options: opts.map((o) => ({ value: o.value, label: o.label, description: `${o.what} · ${count(o.value)} chats` })),
        },
      ],
    };
  }

  /**
   * Settings → Agents → CLI locations: the CLI each agent runs. By default the fixed path its installer uses (as the
   * app: nothing is searched for); the user may set another one. Empty = back to the default.
   */
  private async cliLocationsSection(): Promise<SettingsSection> {
    const labels: Record<AgentKind, string> = { AGY: 'Antigravity CLI path (agy)', CLAUDE: 'Claude Code CLI path (claude)', CODEX: 'Codex CLI path (codex)', OPENCODE: 'OpenCode CLI path (opencode)' };
    const custom = this.store.get<Partial<Record<AgentKind, string>>>('cli.paths') ?? {};
    const defaults = defaultCliPaths();
    const found = await this.platform.cliStatus().catch(() => ({}) as Awaited<ReturnType<Platform['cliStatus']>>);
    const tilde = tildePath;
    const items: SettingItem[] = AppHost.ALL.filter((k) => this.backends[k] && this.isEnabled(k)).map((k) => {
      const f = found[k];
      const used = custom[k] || defaults[k];
      // what the running bridge reports for this path (it may still run an older path until it restarts)
      const same = !!f?.path && path.resolve(f.path) === path.resolve(used);
      const state = !f || !same ? '' : f.installed ? ` · installed${f.version ? ` (${f.version})` : ''}` : ' · not installed there yet';
      return {
        kind: 'text' as const,
        id: `cli.path.${k}`,
        label: labels[k],
        description: custom[k] ? `Your path${state}. Clear it to use the default (${tilde(defaults[k])}).` : `Default path${state}`,
        value: tilde(used),
        placeholder: tilde(defaults[k]),
      };
    });
    items.push({
      kind: 'button',
      id: 'cli.apply',
      label: 'Restart bridge to apply',
      description: 'New paths are used when the bridge starts again',
      confirm: 'Restart the bridge? Running chats are stopped.',
    });
    return { id: 'cli-paths', title: '', items };
  }

  private async postSettings(v: ViewState) {
    const page = v.settingsPage;
    if (!page) return;
    const titleOf = (id: string) => {
      const map: Record<string, string> = { agy: 'Antigravity', claude: 'Claude Code', codex: 'Codex', opencode: 'OpenCode' };
      return map[id.split('.')[0]] ?? 'Settings';
    };
    try {
      // never spin forever: an agent that is down (CLI uninstalled, hub offline) answers with an error page
      const built = await Promise.race([
        this.buildSettings(page),
        new Promise<never>((_, rej) => setTimeout(() => rej(new Error(this.offlineReason(page) ?? 'Not responding — is the agent running?')), 12_000)),
      ]);
      if (v.settingsPage === page) v.port.post({ type: 'settings', page: built });
    } catch (e) {
      const msg = e instanceof Error ? e.message : String(e);
      this.log(`[host] settings ${page}: ${msg}`);
      if (v.settingsPage === page) v.port.post({ type: 'settings', page: { id: page, title: titleOf(page), sections: [], error: this.offlineReason(page) ?? msg } });
    }
  }

  private searchIndex: { at: number; entries: Promise<SettingsIndexEntry[]> } | null = null;

  /** Settings search: every page link and setting, walked from the root (kept 2 minutes; an offline agent's pages skipped). */
  private settingsIndex(): Promise<SettingsIndexEntry[]> {
    if (this.searchIndex && Date.now() - this.searchIndex.at < 120_000) return this.searchIndex.entries;
    const entries = buildSettingsIndex({
      build: (p) => this.buildSettings(p),
      skip: (p) => p !== 'root' && !!this.offlineReason(p),
      // (the webview's root rows link it)
      extra: [{ id: 'stem', title: 'STEM & diagrams' }],
    }).catch((e) => {
      this.log(`[host] settings index: ${e instanceof Error ? e.message : String(e)}`);
      return [];
    });
    this.searchIndex = { at: Date.now(), entries };
    return entries;
  }

  /** Why an agent's settings page can't load (its status), or null when it looks fine. */
  private offlineReason(page: string): string | null {
    if (this.platform.isOff()) return 'AntiGem is turned off — press Reconnect to start it.';
    const b = this.backendForPage(page, '');
    if (!b) return null;
    const st = b.status();
    if (st.state === 'online') return null;
    if (st.state === 'not_installed') return `${st.label} is not installed. Install it from its CLI page.`;
    return `${st.label} is ${st.state === 'starting' ? 'still starting' : 'not running'}${st.detail ? `: ${st.detail}` : ''}.`;
  }

  /** Re-sends open settings pages (light: only pages built from cached state — status / usage changes — never the
   *  pages that re-read the hub). */
  private refreshSettings(light = false) {
    const cheap = new Set(['root', 'agents', 'agy', 'claude', 'codex', 'opencode', 'connection', 'slash', 'context']);
    for (const v of this.views.values()) if (v.settingsPage && (!light || cheap.has(v.settingsPage))) void this.postSettings(v);
  }

  /** Re-sends only the open settings pages [match] picks (a download's progress must not rebuild an agent's page). */
  private refreshPages(match: (page: string) => boolean) {
    for (const v of this.views.values()) if (v.settingsPage && match(v.settingsPage)) void this.postSettings(v);
  }

  /** Project picker: this window's folders, the saved projects, and folders recent chats ran in. */
  private async projects(): Promise<ProjectView[]> {
    // one entry per folder, however its link or path is written (file:///c%3A/… from VS Code, C:\… from an agent)
    const stats = new Map<string, { path: string; lastUsed: number; chats: number }>();
    for (const c of this.allConversations()) {
      if (!c.workspaceUri) continue;
      const key = folderKey(c.workspaceUri);
      const s = stats.get(key) ?? { path: uriToPath(c.workspaceUri), lastUsed: 0, chats: 0 };
      s.lastUsed = Math.max(s.lastUsed, c.updatedAt);
      s.chats++;
      stats.set(key, s);
    }
    const out = new Map<string, ProjectView>();
    const add = (p: string, name: string, source: ProjectView['source']) => {
      const clean = uriToPath(p).replace(/(?<=.)[\\/]+$/, '');
      const key = folderKey(clean);
      if (out.has(key)) return;
      const s = stats.get(key);
      out.set(key, { name, path: clean, uri: pathToUri(clean), source, lastUsed: s?.lastUsed ?? null, chats: s?.chats ?? 0 });
    };
    for (const f of this.platform.workspaceFolders()) add(f.path, f.name, 'workspace');
    const saved = await this.platform.savedProjects().catch(() => []);
    for (const p of saved) add(p.path, p.name, 'saved');
    // folders chats ran in, when they exist on this machine (a chat started on the phone has a phone path)
    for (const { path: p } of [...stats.values()].sort((a, b) => b.lastUsed - a.lastUsed)) {
      let isDir = false;
      try {
        isDir = fs.statSync(p).isDirectory();
      } catch {
        isDir = false;
      }
      if (isDir) add(p, baseName(p), 'recent');
    }
    const rank = { workspace: 0, saved: 1, recent: 2 } as const;
    return [...out.values()].sort((a, b) => rank[a.source] - rank[b.source] || (b.lastUsed ?? 0) - (a.lastUsed ?? 0));
  }

  private uiPrefs(): UiPrefs {
    // the default look matches VS Code's own theme
    return { theme: 'vscode', ...(this.store.get<Partial<UiPrefs>>('ui.prefs') ?? {}) } as UiPrefs;
  }

  private agentStatuses() {
    const all: AgentKind[] = ['AGY', 'CLAUDE', 'OPENCODE', 'CODEX'];
    const labels: Record<AgentKind, string> = { AGY: 'Antigravity', CLAUDE: 'Claude', OPENCODE: 'OpenCode', CODEX: 'Codex' };
    const off = this.platform.isOff();
    return all.map((k) =>
      this.backends[k] && this.isEnabled(k)
        ? off
          ? { ...this.backends[k]!.status(), state: 'offline' as const, detail: 'AntiGem is turned off' }
          : this.backends[k]!.status()
        : { kind: k, label: labels[k], state: 'disabled' as const, detail: this.backends[k] ? 'Turned off in Settings → Agents' : 'Not available yet' },
    );
  }

  private allConversations(): Conversation[] {
    const list = this.teamChats(this.rawConversations());
    return this.jarvis ? this.jarvis.decorateConversations(list) : list;
  }

  /**
   * Teams: chats members made themselves (and old topics) stay out of the list; the DMs the user opened show with the
   * member's face (the app's HiddenChats gate + memberOfListedChat).
   */
  private teamChats(list: Conversation[]): Conversation[] {
    const t = this.teams;
    if (!t) return list;
    const { all, listed } = t.db.allNativeIds();
    if (!all.size) return list;
    const byChat = t.db.listedMembers();
    const out: Conversation[] = [];
    for (const c of list) {
      if (!all.has(c.id)) out.push(c);
      else {
        // a deleted member's chats stay in their agent, out of the list
        const m = listed.has(c.id) ? t.member(byChat.get(c.id)) : null;
        if (m) out.push({ ...c, teamMember: { id: m.id, name: m.name, look: m.look } });
        else if (t.company.showTeamChatsInList) out.push(c);
      }
    }
    return out;
  }

  /** Every chat of the enabled agents, newest first (without the Jarvis tags). */
  private rawConversations(): Conversation[] {
    return this.active()
      .flatMap((b) => b.conversations())
      .sort((a, b) => b.updatedAt - a.updatedAt);
  }

  /** An enabled agent's backend (team members' DMs run on it). */
  agentBackend(agent: AgentKind): AgentBackend | undefined {
    return this.backendFor(agent);
  }

  private backendFor(agent: AgentKind | undefined): AgentBackend | undefined {
    return agent && this.isEnabled(agent) ? this.backends[agent] : undefined;
  }

  private agentOf(conversationId: string): AgentKind | undefined {
    for (const b of this.active()) if (b.conversations().some((c) => c.id === conversationId)) return b.kind;
    return undefined;
  }

  private broadcast(msg: HostToView) {
    for (const v of this.views.values()) v.port.post(msg);
  }

  attachView(port: ViewPort): string {
    const id = randomUUID();
    this.views.set(id, {
      id,
      port,
      conversationId: null,
      agent: this.defaultAgent(),
      unsubscribe: null,
      sent: new Map(),
      order: [],
      meta: {},
      settingsPage: null,
    });
    return id;
  }

  detachView(id: string) {
    const v = this.views.get(id);
    v?.unsubscribe?.();
    this.views.delete(id);
    this.checkpoints.forgetView(id);
    this.petStoreViews.delete(id);
    this.voice.viewGone(id);
  }

  /** Conversation shown by a view (for "Open in editor"). */
  viewConversation(id: string): string | null {
    return this.views.get(id)?.conversationId ?? null;
  }

  postTo(id: string, msg: HostToView) {
    this.views.get(id)?.port.post(msg);
  }

  /** The view's "+" button: an empty new-chat screen. */
  newChat(id: string) {
    const v = this.views.get(id);
    if (v) this.show(v, null, v.agent);
  }

  private sendInit(v: ViewState) {
    v.port.post({
      type: 'init',
      viewKind: v.port.kind,
      workspaceFolders: this.platform.workspaceFolders(),
      conversationId: v.port.initialConversationId ?? null,
      defaultAgent: this.defaultAgent(),
      firstRun: this.store.get('agents.enabled') === undefined,
    });
    v.port.post({ type: 'uiPrefs', prefs: this.uiPrefs() });
    v.port.post({ type: 'editorContext', context: this.editorCtx });
    v.port.post({ type: 'agents', agents: this.agentStatuses() });
    v.port.post({ type: 'conversations', conversations: this.allConversations() });
    for (const b of this.active()) v.port.post({ type: 'models', state: b.models() });
    if (this.jarvis) v.port.post({ type: 'jarvis', state: this.jarvis.snapshot(), full: true });
  }

  /** Points a view at a conversation (or an empty new chat) and streams its state. */
  private show(v: ViewState, conversationId: string | null, agent: AgentKind) {
    v.unsubscribe?.();
    v.unsubscribe = null;
    v.conversationId = conversationId;
    v.agent = agent;
    v.sent.clear();
    v.order = [];
    v.meta = {};
    const reset: ChatPatch = {
      reset: true,
      agent,
      conversation: null,
      order: [],
      upserts: [],
      isStreaming: false,
      isLoading: conversationId != null,
      error: null,
      queued: [],
      approvals: [],
      question: null,
      artifacts: [],
      workingLabel: null,
      controls: conversationId ? [] : (this.backendFor(agent)?.controls?.(null) ?? []),
    };
    v.port.post({ type: 'chat', conversationId, patch: reset });
    v.port.onTitle?.(conversationId ? (this.allConversations().find((c) => c.id === conversationId)?.title ?? 'Chat') : 'New Chat');
    // the agent's "/" list follows the chat's project (src/core/skills/slashFolder.ts)
    this.backendFor(agent)?.slashFolder?.(slashFolderOf(conversationId, this.rawConversations(), this.uiPrefs().lastProject, this.platform.workspaceFolders()), false);
    if (!conversationId) return;
    this.notifier.seen();
    const backend = this.backendFor(agent);
    if (!backend) {
      v.port.post({ type: 'chat', conversationId, patch: { isLoading: false, error: `${agent} chats are not supported yet in the extension.` } });
      return;
    }
    v.unsubscribe = backend.subscribe(conversationId, (state) => this.push(v, conversationId, state));
    // Agent memory: catch up on turns that finished while no one followed this chat
    this.memory?.opened(conversationId, agent);
  }

  private push(v: ViewState, conversationId: string, state: ChatState) {
    if (v.conversationId !== conversationId) return;
    // the chat continues under another id (a Codex chat moved to another provider): the view follows it
    if (state.movedTo && state.movedTo !== conversationId) {
      this.show(v, state.movedTo, state.agent);
      return;
    }
    // Jarvis' labelled news messages carry their parsed events (the view draws them as event cards)
    if (this.jarvis) state = { ...state, messages: this.jarvis.decorateMessages(conversationId, state.messages) };
    // the user messages' restore points (project checkpoints), sent apart from the messages
    this.checkpoints.onChat(v.id, (m) => v.port.post(m), conversationId, state);
    const patch: ChatPatch = {};
    let any = false;
    const order = state.messages.map((m) => m.id);
    if (order.length !== v.order.length || order.some((id, i) => id !== v.order[i])) {
      patch.order = order;
      v.order = order;
      any = true;
      const keep = new Set(order);
      for (const id of [...v.sent.keys()]) if (!keep.has(id)) v.sent.delete(id);
    }
    const upserts: ChatMessage[] = [];
    for (const m of state.messages) {
      const prev = v.sent.get(m.id);
      if (prev?.ref === m) continue;
      const json = JSON.stringify(m);
      if (prev && prev.json === json) {
        prev.ref = m;
        continue;
      }
      v.sent.set(m.id, { ref: m, json });
      upserts.push(m);
    }
    if (upserts.length) {
      patch.upserts = upserts;
      any = true;
    }
    for (const k of META_KEYS) {
      const json = JSON.stringify(state[k] ?? null);
      if (v.meta[k] !== json) {
        v.meta[k] = json;
        if (k === 'conversation' && state.conversation?.title) v.port.onTitle?.(state.conversation.title);
        (patch as Record<string, unknown>)[k] = state[k] ?? null;
        any = true;
      }
    }
    if (any) v.port.post({ type: 'chat', conversationId, patch });
  }

  private toast(v: ViewState, level: 'info' | 'warning' | 'error', message: string) {
    v.port.post({ type: 'toast', level, message });
  }

  async handle(viewId: string, msg: ViewToHost) {
    const v = this.views.get(viewId);
    if (!v) return;
    // (a view drawing an SVG frame or loading a pack's pictures is not the user acting there)
    if (msg.type !== 'ready' && msg.type !== 'petRasterized' && msg.type !== 'petPackFiles') this.lastActive = viewId;
    const isSetting = msg.type === 'settingChange' || msg.type === 'settingAction';
    const done = (ok: boolean, error: string | null) => {
      if (!isSetting) return;
      v.port.post({
        type: 'settingDone',
        page: msg.page,
        id: msg.id,
        rowId: msg.rowId ?? null,
        actionId: msg.type === 'settingAction' ? (msg.actionId ?? null) : null,
        ok,
        error,
      });
    };
    try {
      await this.dispatch(v, msg);
      done(true, null);
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      this.log(`[host] ${msg.type}: ${m}`);
      this.toast(v, 'error', m);
      done(false, m);
      // a settings change that failed: show the page as it really is again
      if (isSetting) void this.postSettings(v);
    }
  }

  private async dispatch(v: ViewState, msg: ViewToHost) {
    switch (msg.type) {
      case 'ready': {
        this.sendInit(v);
        if (this.attention) v.port.post({ type: 'attention', chats: this.attention.chats() });
        if (this.pets) v.port.post({ type: 'petPacks', packs: this.pets.packs.packs() });
        v.port.post(this.voice.message(true));
        // a reloaded webview (hidden editor tab shown again) gets back what it showed
        // (a browser tab that reconnected names the chat it shows)
        const target = v.conversationId ?? msg.conversationId ?? v.port.initialConversationId ?? null;
        if (target) this.show(v, target, v.conversationId ? v.agent : (this.agentOf(target) ?? (msg.agent && this.isEnabled(msg.agent) ? msg.agent : v.agent)));
        else this.show(v, null, v.agent);
        return;
      }
      case 'openConversation': {
        if (msg.id == null) {
          const agent = msg.agent && this.isEnabled(msg.agent) ? msg.agent : this.defaultAgent();
          if (msg.agent) this.store.set('chat.defaultAgent', agent);
          this.show(v, null, agent);
          return;
        }
        this.show(v, msg.id, msg.agent ?? this.agentOf(msg.id) ?? v.agent);
        return;
      }
      case 'send': {
        const backend = this.backendFor(msg.agent);
        if (!backend) {
          this.toast(v, 'warning', `${msg.agent} is not available in the extension yet.`);
          return;
        }
        if (v.conversationId !== msg.conversationId) {
          // a new chat: start showing it before the first frame arrives
          v.unsubscribe?.();
          v.conversationId = msg.conversationId;
          v.agent = msg.agent;
          v.sent.clear();
          v.order = [];
          v.meta = {};
          v.unsubscribe = backend.subscribe(msg.conversationId, (state) => this.push(v, msg.conversationId, state));
        }
        // tell the user when this turn is over / it needs them, if they are not looking then
        this.notifier.track(msg.conversationId, msg.agent);
        // editor selections travel as text (a hidden block the chat shows as chips); files go to the backend
        const selections = msg.attachments.filter((a) => a.kind === 'selection' || a.selectionText != null);
        const others = msg.attachments.filter((a) => !selections.includes(a));
        const withSel = selections.length ? `${msg.text}${selectionBlock(selections)}` : msg.text;
        // a Jarvis chat carries Jarvis' hidden note (guide, rules, live context, mission) instead of the global context
        // (and EGM's commands tell Jarvis to run the reviewers as task chats)
        const expanded = this.settings.expand(withSel, this.jarvis?.isJarvisTarget(msg.conversationId, msg.isNew, msg.jarvis === true) ?? false);
        // a member's chat (Teams): its setup and hidden note; no global context or Agent memory (members have their own)
        const team = await this.teamDms?.prepareSend(
          { conversationId: msg.conversationId, isNew: msg.isNew, text: expanded, attachments: others, modelId: msg.modelId, workspaceUri: msg.workspaceUri ?? this.platform.workspaceFolders()[0]?.uri ?? null },
          msg.agent,
          expanded,
          msg.teamMember,
          (note) => this.toast(v, 'info', note),
        );
        if (team) {
          // a fresh start: the message went to a new chat with a summary; this view shows that one now
          if (team.switchTo && v.conversationId === msg.conversationId) {
            const to = team.switchTo;
            v.unsubscribe?.();
            v.conversationId = to;
            v.agent = msg.agent;
            v.sent.clear();
            v.order = [];
            v.meta = {};
            // a reset with the new id moves the view (the message shows there once the agent has it)
            v.port.post({
              type: 'chat',
              conversationId: to,
              patch: { reset: true, agent: msg.agent, conversation: null, order: [], upserts: [], isStreaming: false, isLoading: false, error: null, queued: [], approvals: [], question: null, artifacts: [], workingLabel: null, controls: [] },
            });
            v.unsubscribe = backend.subscribe(to, (state) => this.push(v, to, state));
            this.notifier.track(to, msg.agent);
          }
          await backend.send(team.req);
          return;
        }
        const jarvisText = this.jarvis?.wrapSend(msg.conversationId, msg.agent, expanded, msg.isNew, msg.jarvis === true) ?? null;
        // a message that starts with the agent's own command: the hidden context goes after it, or waits
        const placement = hiddenPlacement(backend, msg.agent, msg.text, this.settings.slashItems().map((c) => c.command));
        const req: SendRequest = {
          conversationId: msg.conversationId,
          isNew: msg.isNew,
          // (the chat's compactions so far: after one the context goes again)
          text: jarvisText ?? this.settings.wrap(expanded, msg.isNew, msg.conversationId, msg.agent, placement, msg.isNew ? 0 : summaryCount(backend, msg.conversationId)),
          attachments: others,
          modelId: msg.modelId,
          workspaceUri: msg.workspaceUri ?? this.platform.workspaceFolders()[0]?.uri ?? null,
        };
        // Agent memory (src/core/memory): a normal chat's first message also carries the memory text (it waits briefly)
        await (this.memory && jarvisText == null ? this.memory.send(req, msg.agent, msg.text, (r) => backend.send(r), placement) : backend.send(req));
        return;
      }
      case 'attentionAnswer':
        try {
          await this.attention?.answer(msg.agent, msg.chatId, msg.itemId, msg.action, msg.answer);
        } catch (e) {
          this.toast(v, 'error', e instanceof Error ? e.message : String(e));
        }
        return;
      case 'petPackFiles': {
        const pets = this.pets;
        try {
          if (!pets) throw new Error('Picture pets are not available here');
          const f = pets.packs.files(msg.id);
          v.port.post({ type: 'petPackFiles', id: msg.id, version: f.version, packJson: f.packJson, sheets: f.sheets, error: null });
        } catch (e) {
          const error = e instanceof PackError ? `${e.code}: ${e.detail}` : e instanceof Error ? e.message : String(e);
          v.port.post({ type: 'petPackFiles', id: msg.id, version: 0, packJson: '', sheets: {}, error });
        }
        return;
      }
      case 'petPackAction':
        await this.petPackAction(v, msg.action, msg.id);
        return;
      case 'teamsOpen':
        if (this.teams) v.port.post({ type: 'teams', snap: this.teams.snapshot() });
        return;
      case 'teamsMember':
        if (this.teams) v.port.post({ type: 'teamsMember', detail: this.teams.memberDetail(msg.id) });
        return;
      case 'teamsChat':
        if (this.teams) v.port.post({ type: 'teamsChatLines', view: { chatId: msg.id, lines: this.teams.db.lines(msg.id, 0, 300) } });
        return;
      case 'teamsAction': {
        const t = this.teams;
        if (!t) {
          v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: false, error: 'Teams is not ready yet' });
          return;
        }
        try {
          const a = msg.action;
          if (a.kind === 'startFresh') {
            if (!this.teamDms?.startFreshNext(a.conversationId)) throw new Error('Not a member chat');
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null });
            return;
          }
          if (a.kind === 'importAgentMemory') {
            // Settings → Teams → Growth: global Agent Memory notes into what members know about the user
            if (!t.growth || !t.deps.agentMemories) throw new Error('Agent memory is not available here');
            const n = t.growth.importMemories(await t.deps.agentMemories());
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null, text: String(n) });
            return;
          }
          if (a.kind === 'exportTeams') {
            // Teams ⋮ → Export everyone / a team's ⋮ → Export team: a .antigem-team.md file the user picks (8.7)
            if (!this.platform.saveBytes) throw new Error('Exporting is not available here');
            const text = Share.toMarkdown(a.title, Share.planOf(t, a.teamIds, a.includeMemory));
            const name = `${a.title.replace(/[^\p{L}\p{N} ]/gu, '').trim().replace(/ +/g, '-') || 'team'}.antigem-team.md`;
            const saved = await this.platform.saveBytes(name, new TextEncoder().encode(text), { 'AntiGem team (.md)': ['md'] });
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null, text: saved });
            return;
          }
          if (a.kind === 'importTeamFile') {
            // Teams ⋮ → Import a team: the plan goes to the review page (nothing is made until Create)
            if (!this.platform.pickFile) throw new Error('Importing is not available here');
            const file = await this.platform.pickFile({ title: 'Import a team', filters: { 'AntiGem team (.md)': ['md', 'json'], 'Any file': ['*'] } });
            if (!file) {
              v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null, text: null });
              return;
            }
            if (fs.statSync(file).size > 4_000_000) throw new Error('That file is too big for a team file');
            const plan = Share.parse(fs.readFileSync(file, 'utf8'));
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null, text: JSON.stringify(plan) });
            return;
          }
          if (a.kind === 'chatTail') {
            // "Give as task…": the end of a normal chat for the task's brief
            const agent = this.agentOf(a.conversationId);
            const b = agent ? this.backendFor(agent) : undefined;
            if (!b) throw new Error('That chat is not open here');
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null, text: transcriptOf(b.getState(a.conversationId).messages, 6_000) });
            return;
          }
          if (a.kind === 'handOver') {
            // "Continue with a member…": the chat's end goes hidden into the member's next new DM
            const agent = this.agentOf(a.conversationId);
            const b = agent ? this.backendFor(agent) : undefined;
            if (!b || !this.teamDms) throw new Error('That chat is not open here');
            const title = b.conversations().find((c) => c.id === a.conversationId)?.title ?? 'a chat';
            this.teamDms.handOver(a.memberId, title, b.getState(a.conversationId).messages);
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: null });
            return;
          }
          // group / team chat actions run where members run: another window's, when this one doesn't (an approval or a
          // task question waits on a turn there too)
          const needThere = a.kind === 'answerNeed' && ['approval', 'question'].includes(t.db.openNeeds().find((n) => n.id === a.needId)?.kind ?? '');
          if (!t.chats && (TEAM_CHAT_ACTIONS.has(a.kind) || needThere) && this.teamsForward) {
            const r = await this.teamsForward(a);
            v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: r.ok, id: r.id ?? null, error: r.error ?? null, text: r.text ?? null });
            return;
          }
          const r = t.act(a);
          v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: true, id: r.id ?? null, text: r.text ?? null });
        } catch (e) {
          v.port.post({ type: 'teamsDone', reqId: msg.reqId, ok: false, error: e instanceof Error ? e.message : String(e) });
        }
        return;
      }
      case 'petStore':
        await this.petStoreAction(v, msg.action, msg.key, msg.link);
        return;
      case 'petRasterized':
        this.rasterized(msg.reqId, msg.dataUrl, msg.error);
        return;
      case 'attentionStop':
        this.notifier.stopped(msg.chatId);
        try {
          await this.stopAnywhere(msg.agent, msg.chatId);
        } catch (e) {
          this.toast(v, 'error', `Could not stop: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      case 'stop':
        this.notifier.stopped(msg.conversationId);
        await this.backendFor(this.agentOf(msg.conversationId) ?? v.agent)?.stop(msg.conversationId);
        return;
      case 'approval':
        await this.backendFor(this.agentOf(msg.conversationId) ?? v.agent)?.approval(msg.conversationId, msg.key, msg.choiceId, msg.deny === true, msg.feedback);
        return;
      case 'answer': {
        const answers: Record<string, string[]> = { ...msg.answers };
        for (const [q, text] of Object.entries(msg.custom ?? {})) if (text.trim()) answers[q] = [...(answers[q] ?? []), text.trim()];
        await this.backendFor(this.agentOf(msg.conversationId) ?? v.agent)?.answer(
          msg.conversationId,
          msg.key,
          answers,
          msg.note,
          msg.skip === true || msg.cancel === true,
          msg.cancel === true,
        );
        return;
      }
      case 'selectModel':
        this.backendFor(msg.agent)?.selectModel(msg.conversationId, msg.modelId);
        // a voice call in this chat: the agent plans with the new model from now on
        if (msg.agent === 'AGY') this.voice.modelChanged(msg.conversationId, msg.modelId);
        return;
      case 'voice': {
        const { type: _type, ...action } = msg;
        // a call from a new chat: this view shows that chat from now on (as a first message does)
        if (action.action === 'start') {
          const agy = this.backendFor('AGY');
          if (agy && v.conversationId !== action.conversationId) {
            v.unsubscribe?.();
            v.conversationId = action.conversationId;
            v.agent = 'AGY';
            v.sent.clear();
            v.order = [];
            v.meta = {};
            v.unsubscribe = agy.subscribe(action.conversationId, (state) => this.push(v, action.conversationId, state));
          }
        }
        await this.voice.action(v.id, action as VoiceAction, (m) => v.port.post(m));
        return;
      }
      case 'requestModels': {
        const b = this.backendFor(msg.agent);
        if (b) {
          v.port.post({ type: 'models', state: b.models() });
          b.refreshModels();
        }
        return;
      }
      case 'requestCommands':
        v.port.post({ type: 'commands', agent: msg.agent, commands: this.commandsFor(msg.agent) });
        return;
      case 'slashMenuOpened':
        this.backendFor(msg.agent)?.slashFolder?.(slashFolderOf(v.conversationId, this.rawConversations(), this.uiPrefs().lastProject, this.platform.workspaceFolders()), true);
        return;
      case 'requestSettings':
        v.settingsPage = msg.page;
        await this.postSettings(v);
        return;
      case 'requestSettingsIndex':
        v.port.post({ type: 'settingsIndex', entries: await this.settingsIndex() });
        return;
      case 'closeSettings':
        v.settingsPage = null;
        return;
      case 'settingChange': {
        const addon = this.addons.find((a) => a.id === msg.page);
        if (addon) {
          addon.change(msg.id, msg.value);
          this.refreshSettings();
          return;
        }
        if (this.phone && msg.page === 'phone') {
          await this.phone.change(msg.page, msg.id, msg.value);
          this.refreshSettings();
          return;
        }
        if (this.browser && (msg.page === 'browser' || msg.page.startsWith('browser.'))) {
          await this.browser.change(msg.page, msg.id, msg.value);
          this.refreshSettings();
          return;
        }
        if (this.plugins && (msg.page === 'plugins' || msg.page.startsWith('plugins.'))) {
          await this.plugins.settings.change(msg.page, msg.id, msg.value, msg.rowId);
          this.refreshSettings();
          return;
        }
        if (isCheckpointPage(msg.page)) {
          await this.checkpoints.settings.change(msg.page, msg.id, msg.value, msg.rowId);
          this.refreshSettings();
          return;
        }
        if (this.memory && (msg.page === 'memory' || msg.page.startsWith('memory.'))) {
          await this.memory.settings.change(msg.page, msg.id, msg.value, msg.rowId);
          this.refreshSettings();
          return;
        }
        if (this.jarvis && (msg.page === 'jarvis' || msg.page.startsWith('jarvis.'))) {
          await this.jarvis.settings.change(msg.page, msg.id, msg.value, msg.rowId);
          this.refreshSettings();
          return;
        }
        // Settings → STEM & diagrams, Settings → Agents → EGM
        if ((msg.page === 'stem' && stemChange(this.render, msg.id, msg.value)) || (msg.page === 'egm' && egmChange(this.egm, msg.id, msg.value))) {
          this.refreshSettings();
          return;
        }
        if (msg.id === 'agy.dataDir') {
          const name = String(msg.value);
          if (!['antigravity-ide', 'antigravity', 'antigravity-cli'].includes(name)) return;
          if (name === (this.store.get<string>('agy.dataDir') ?? 'antigravity-ide')) return;
          this.store.set('agy.dataDir', name);
          this.toast(v, 'info', 'Switching Antigravity history… (restarting the bridge)');
          await this.platform.restartBridge();
          for (const b of this.active()) b.retry();
          this.refreshSettings();
          return;
        }
        if (msg.id.startsWith('cli.path.')) {
          const kind = msg.id.slice('cli.path.'.length) as AgentKind;
          const value = expandHome(String(msg.value ?? '').trim());
          // the default path itself (or empty) = no path of your own
          if (!value || path.resolve(value) === path.resolve(defaultCliPaths()[kind])) {
            const paths = { ...(this.store.get<Partial<Record<AgentKind, string>>>('cli.paths') ?? {}) };
            const had = !!paths[kind];
            delete paths[kind];
            this.store.set('cli.paths', paths);
            if (had) this.toast(v, 'info', 'Back to the default path — restart the bridge to use it');
            this.refreshSettings();
            return;
          }
          if (value) {
            let ok = false;
            try {
              fs.accessSync(value, fs.constants.X_OK);
              ok = fs.statSync(value).isFile();
            } catch {
              ok = false;
            }
            if (!ok) throw new Error(`Not an executable file: ${value}`);
          }
          const paths = { ...(this.store.get<Partial<Record<AgentKind, string>>>('cli.paths') ?? {}) };
          if (value) paths[kind] = value;
          else delete paths[kind];
          this.store.set('cli.paths', paths);
          this.toast(v, 'info', 'Saved — restart the bridge to use it');
          this.refreshSettings();
          return;
        }
        if (msg.id === 'agents.enabled') {
          if (!(await this.setEnabled(Array.isArray(msg.value) ? (msg.value as AgentKind[]) : []))) this.toast(v, 'info', 'Agents unchanged');
          this.refreshSettings();
          return;
        }
        if (!this.settings.change(msg.page, msg.id, msg.value, msg.rowId)) {
          await this.backendForPage(msg.page, msg.id)?.settings?.change(msg.page, msg.id, msg.value, msg.rowId);
        } else if (msg.page === 'notifications') this.notifier.refreshBadge();
        this.refreshSettings();
        return;
      }
      case 'settingAction': {
        // Skills → "Set up with AI": a new chat of the chosen agent with the setup request (src/core/skills)
        const setup = setupChatRequest(msg.id, msg.values);
        if (setup) {
          if (!this.isEnabled(setup.agent)) throw new Error('That agent is turned off in Settings → Agents: turn it on, or pick another one.');
          v.port.post({ type: 'startChat', ...setup });
          return;
        }
        let result: string | void | null = null;
        if (msg.id === 'conn.restart' || msg.id === 'cli.apply') {
          await this.platform.restartBridge();
          for (const b of this.active()) b.retry();
          result = 'Bridge restarted';
        } else if (msg.id === 'conn.logs') {
          this.platform.showLogs?.();
        } else if (msg.id === 'notify.test') {
          result = await this.notifier.test();
        } else if (this.addons.some((a) => a.id === msg.page)) {
          result = await this.addons.find((a) => a.id === msg.page)!.action(msg.id);
        } else if (this.jarvis && (msg.page === 'jarvis' || msg.page.startsWith('jarvis.'))) {
          result = await this.jarvis.settings.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values);
        } else if (this.phone && msg.page === 'phone') {
          result = await this.phone.action(msg.page, msg.id, msg.rowId, msg.actionId);
        } else if (this.browser && (msg.page === 'browser' || msg.page.startsWith('browser.'))) {
          result = await this.browser.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values);
        } else if (this.plugins && (msg.page === 'plugins' || msg.page.startsWith('plugins.'))) {
          result = await this.plugins.settings.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values);
        } else if (isCheckpointPage(msg.page)) {
          result = await this.checkpoints.settings.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values, (m) => v.port.post(m));
        } else if (this.memory && (msg.page === 'memory' || msg.page.startsWith('memory.'))) {
          result = await this.memory.settings.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values);
        } else if (msg.page === 'stem' || msg.page === 'egm') {
          result =
            msg.page === 'stem'
              ? stemAction(this.render, msg.id)
              : await egmAction(this.egm, msg.id, (u) => this.platform.openUrl(u), msg.rowId, msg.actionId, msg.values);
        } else {
          result = this.settings.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values);
          if (result === null) result = await this.backendForPage(msg.page, msg.id)?.settings?.action(msg.page, msg.id, msg.rowId, msg.actionId, msg.values);
          if (msg.page === 'slash') for (const b of this.active()) this.broadcast({ type: 'commands', agent: b.kind, commands: this.commandsFor(b.kind) });
        }
        if (result) this.toast(v, 'info', result);
        this.refreshSettings();
        return;
      }
      case 'conversationAction':
        await this.conversationAction(v, msg.id, msg.action, msg.value);
        return;
      case 'queueAction':
        await this.backendFor(this.agentOf(msg.conversationId) ?? v.agent)?.queueAction(msg.conversationId, msg.id, msg.action);
        return;
      case 'openFile':
        this.platform.openFile(msg.path, msg.line);
        return;
      case 'openUrl':
        this.platform.openUrl(msg.url);
        return;
      case 'copy':
        this.platform.copy(msg.text);
        return;
      case 'pickAttachments': {
        const attachments = await this.platform.pickAttachments();
        v.port.post({ type: 'attachments', reqId: msg.reqId, attachments });
        return;
      }
      case 'searchFiles': {
        const files = await this.platform.searchFiles(msg.query);
        v.port.post({ type: 'fileSearchResult', reqId: msg.reqId, files });
        return;
      }
      case 'retryConnections':
        this.reconnect();
        return;
      case 'restartBridge': {
        if (!(await this.platform.confirm('Restart the AntiGem bridge? Its agents and the Antigravity hub stop and start again; running chats stop in every VS Code window.', 'Restart')))
          return;
        this.toast(v, 'info', 'Restarting the bridge…');
        try {
          await this.platform.restartBridge();
          for (const b of this.active()) b.retry();
          this.broadcast({ type: 'agents', agents: this.agentStatuses() });
          this.toast(v, 'info', 'Bridge restarted');
        } catch (e) {
          this.toast(v, 'error', `The bridge did not start: ${e instanceof Error ? e.message : String(e)}`);
        }
        return;
      }
      case 'powerOff': {
        if (
          !(await this.platform.confirm(
            'Stop AntiGem? The bridge, every agent and the Antigravity hub stop (running chats stop) in every VS Code window. Press ▶ in the side bar to start them again.',
            'Stop',
          ))
        )
          return;
        await this.platform.powerOff();
        this.broadcast({ type: 'agents', agents: this.agentStatuses() });
        this.broadcast({ type: 'toast', level: 'info', message: 'AntiGem stopped — press ▶ in the side bar to start it' });
        return;
      }
      case 'toolAction':
        await this.backendFor(this.agentOf(msg.conversationId) ?? v.agent)?.toolAction?.(msg.conversationId, msg.toolId, msg.action);
        return;
      case 'toolDetail':
        await this.backendFor(this.agentOf(msg.conversationId) ?? v.agent)?.toolDetail?.(msg.conversationId, msg.toolId);
        return;
      case 'setQuotaGroup':
        this.backendFor(msg.agent)?.setQuotaGroup?.(msg.modelId, msg.group);
        return;
      case 'requestJarvis':
        if (this.jarvis) v.port.post({ type: 'jarvis', state: this.jarvis.snapshot(), full: true });
        return;
      case 'jarvisAction': {
        if (!this.jarvis) throw new Error('Jarvis is not available in this window');
        const r = await this.jarvis.action(msg, v.id);
        if (r) this.toast(v, 'info', r);
        return;
      }
      case 'jarvisAvatar': {
        // Settings → Jarvis → Screen & look → Custom avatar: always answered (the view waits for it)
        const r = this.jarvis
          ? await this.jarvis.avatarRequest(msg, () => this.platform.pickFolder())
          : { ok: false, error: 'Jarvis is not available in this window' };
        v.port.post({ type: 'jarvisAvatarDone', reqId: msg.reqId, ...r });
        return;
      }
      case 'readImage': {
        let dataUrl: string | null = null;
        try {
          const p = uriToPath(msg.path);
          const st = fs.statSync(p);
          const mime = IMAGE_MIME[path.extname(p).slice(1).toLowerCase()];
          if (mime && st.size <= 8 * 1024 * 1024) dataUrl = `data:${mime};base64,${fs.readFileSync(p).toString('base64')}`;
        } catch {
          dataUrl = null;
        }
        v.port.post({ type: 'imageData', reqId: msg.reqId, dataUrl });
        return;
      }
      case 'mediaUrl': {
        const srv = this.preview;
        let url: string | null = null;
        let error: string | null = null;
        try {
          if (!srv) throw new Error('Previews are not available here');
          url =
            msg.kind === 'html'
              ? srv.html(msg.value)
              : msg.kind === 'site'
                ? (() => {
                    const v = JSON.parse(msg.value) as { files: Record<string, string>; entry: string };
                    return srv.site(v.files, v.entry);
                  })()
                : msg.kind === 'htmlFile'
                ? srv.htmlFile(msg.value)
                : msg.kind === 'file'
                  ? srv.file(msg.value)
                  : msg.kind === 'player'
                    ? srv.player(msg.value)
                    : srv.youtube(msg.value, msg.start ?? 0);
        } catch (e) {
          error = e instanceof Error ? (/ENOENT/.test(e.message) ? 'File not found' : e.message) : String(e);
        }
        v.port.post({ type: 'mediaUrl', reqId: msg.reqId, url, error });
        return;
      }
      // STEM & diagrams (src/core/render): what chats render, the pages of STEM blocks; and the guides settings show
      case 'requestRender':
      case 'stemPage':
      case 'stemSvg':
        this.render.handle(msg, (m) => v.port.post(m));
        return;
      case 'requestDoc':
        v.port.post({ type: 'doc', id: msg.id, markdown: msg.id === 'stem-guide' ? this.render.guideText() : msg.id === 'egm-guide' ? egmGuide(this.egm) : null });
        return;
      case 'checkpoint':
        await this.checkpoints.request(msg.reqId, msg.request, (m) => v.port.post(m));
        return;
      case 'memoryRequest':
        v.port.post(
          this.memory
            ? await this.memory.request(msg, v.conversationId ? { id: v.conversationId, agent: v.agent } : null)
            : { type: 'memoryResult', reqId: msg.reqId, applied: null, enabled: false, error: 'Agent memory is not available here' },
        );
        return;
      case 'resolveDrop': {
        const paths = msg.uris
          .map((u) => u.trim())
          .filter(Boolean)
          .map((u) => {
            try {
              return absPath(u);
            } catch {
              return null;
            }
          })
          .filter((p): p is string => !!p);
        v.port.post({ type: 'attachments', reqId: msg.reqId, attachments: this.attachmentsForPaths(paths) });
        return;
      }
      case 'searchChats':
        v.port.post({ type: 'chatSearchResult', reqId: msg.reqId, results: await this.searchChats(msg.query) });
        return;
      case 'saveFile':
        await this.platform.saveText(msg.suggestedName, msg.content);
        return;
      case 'runInTerminal':
        this.platform.runInTerminal(msg.command, msg.cwd);
        return;
      case 'openText':
        this.platform.openText(msg.title, msg.content, msg.language);
        return;
      case 'revealRange':
        this.platform.revealRange(msg.path, msg.startLine, msg.endLine);
        return;
      case 'saveArtifact':
        await this.platform.saveCopy(uriToPath(msg.path));
        return;
      case 'downloadUrl':
        if (!/^https?:\/\//i.test(msg.url)) throw new Error('Only web addresses can be downloaded');
        if (!this.platform.downloadUrl) throw new Error('Downloads are not available here');
        await this.platform.downloadUrl(msg.url, msg.name);
        return;
      case 'setControl': {
        const b = this.backendFor(msg.agent);
        // an info chip: the agent's card (ChipDetailsView) when it has one, else its old toast
        if (msg.value === 'details' && b?.chipDetails) {
          const details = await b.chipDetails(msg.conversationId, msg.id).catch((e) => ({
            chipId: msg.id,
            conversationId: msg.conversationId,
            title: 'Details',
            error: e instanceof Error ? e.message : String(e),
          }));
          if (details) {
            v.port.post({ type: 'chipDetails', details });
            return;
          }
        }
        // an option that opens a settings page ("settings:agy.permissions"): the view goes there, the agent may note it
        if (msg.value.startsWith('settings:')) v.port.post({ type: 'jarvisNavigate', screen: 'settings', settingsPage: msg.value.slice('settings:'.length) });
        await b?.setControl?.(msg.conversationId, msg.id, msg.value);
        return;
      }
      case 'requestNotes':
        v.port.post({ type: 'notes', notes: this.notes?.all() ?? [] });
        return;
      case 'notesAction': {
        const n = this.notes;
        if (!n) return;
        const note = msg.note;
        if (msg.action === 'create') {
          if (note.id && !n.get(note.id)) {
            // the screen made the note (its id, its rows — blank ones too, it is still being typed): keep it as it is
            const now = Date.now();
            n.restore({
              id: note.id,
              kind: note.kind === 'todo' ? 'todo' : 'note',
              title: note.title ?? '',
              text: note.text ?? '',
              items: (note.items ?? []).map((i) => ({ id: i.id || randomUUID(), text: i.text ?? '', done: i.done === true })),
              pinned: note.pinned === true,
              createdAt: note.createdAt ?? now,
              updatedAt: now,
            });
          } else n.create(note.kind === 'todo' ? 'todo' : 'note', note.title ?? '', note.text ?? '', (note.items ?? []).map((i) => i.text), note.pinned === true);
        } else if (msg.action === 'update' && note.id) {
          n.update(note.id, (cur) => ({
            ...cur,
            kind: note.kind ?? cur.kind,
            title: note.title ?? cur.title,
            text: note.text ?? cur.text,
            items: note.items ?? cur.items,
            pinned: note.pinned ?? cur.pinned,
          }));
        } else if (msg.action === 'delete' && note.id) {
          n.delete(note.id);
        } else if (msg.action === 'restore' && note.id && note.createdAt) {
          n.restore(note as Parameters<NotesStore['restore']>[0]);
        }
        return;
      }
      case 'requestProjects':
        v.port.post({ type: 'projects', reqId: msg.reqId, projects: await this.projects() });
        return;
      case 'pickFolder': {
        const p = await this.platform.pickFolder();
        if (p) await this.platform.saveProject(p).catch(() => undefined);
        const project: ProjectView | null = p ? { name: baseName(p), uri: pathToUri(p), path: p, source: 'saved' } : null;
        v.port.post({ type: 'folderPicked', reqId: msg.reqId, project });
        return;
      }
      case 'forgetProject':
        await this.platform.forgetProject(msg.path);
        return;
      case 'setUiPref': {
        const prefs = { ...this.uiPrefs(), [msg.key]: msg.value };
        this.store.set('ui.prefs', prefs);
        this.broadcast({ type: 'uiPrefs', prefs });
        // the chat pill's 5h / 7d choice changes every model's pill text
        if (msg.key === 'quotaPillWindow') for (const b of this.active()) this.broadcast({ type: 'models', state: b.models() });
        return;
      }
      case 'retry': {
        const b = this.backendFor(this.agentOf(msg.conversationId) ?? v.agent);
        if (!b?.retryMessage) {
          this.toast(v, 'info', 'Regenerate is not available for this agent yet.');
          return;
        }
        const t = await b.retryMessage(msg.conversationId, msg.messageId);
        if (t) this.toast(v, 'info', t);
        return;
      }
      case 'rewind': {
        const b = this.backendFor(this.agentOf(msg.conversationId) ?? v.agent);
        if (!b?.rewind) {
          this.toast(v, 'info', 'Edit & rewind is not available for this agent yet.');
          return;
        }
        const wasFirst = b.getState(msg.conversationId).messages.find((m) => m.role === 'USER')?.id === msg.messageId;
        const prompt = await b.rewind(msg.conversationId, msg.messageId, msg.restoreFiles === true);
        // rewinding the first prompt deletes the chat (as in the app): continue on a new chat with that prompt
        if (v.conversationId === msg.conversationId && !b.conversations().some((c) => c.id === msg.conversationId)) this.show(v, null, b.kind);
        // ... or the chat stays under the same id but starts over (Claude, OpenCode, Codex): its next message is a first
        // message again, with the global context and the Agent memory text
        if (wasFirst && prompt != null && b.conversations().some((c) => c.id === msg.conversationId)) {
          this.settings.restartContext(msg.conversationId);
          this.memory?.forget(msg.conversationId);
        }
        if (prompt != null) v.port.post({ type: 'insertText', text: prompt });
        return;
      }
    }
  }

  private async conversationAction(v: ViewState, id: string, action: string, value?: string) {
    if (action === 'copyId') {
      // the agent's own id (Codex thread / OpenCode session), not the alias the views use
      const b = this.backendFor(this.agentOf(id));
      this.platform.copy(b?.externalId?.(id) ?? id);
      this.toast(v, 'info', 'Chat ID copied');
      return;
    }
    if (action === 'openInEditor') {
      this.platform.openInEditor(id);
      return;
    }
    const backend = this.backendFor(this.agentOf(id));
    if (!backend) return;
    // delete: the view already asked (the drawer's "Delete Conversation?" dialog), so no second VS Code dialog here
    let arg = value;
    if (action === 'rename' && !arg) {
      const current = backend.conversations().find((c) => c.id === id)?.title ?? '';
      arg = await this.platform.prompt('Rename chat', current);
      if (!arg) return;
    }
    const res = await backend.conversationAction(id, action as 'delete' | 'fork' | 'rename' | 'archive' | 'unarchive', arg);
    if (action === 'delete') this.jarvis?.onChatDeleted(id);
    // Agent memory: its history file goes too (memories it saved stay)
    if (action === 'delete') this.memory?.onChatDeleted(id);
    if (action === 'delete' && v.conversationId === id) this.show(v, null, v.agent);
    if (action === 'fork' && typeof res === 'string' && res) this.show(v, res, backend.kind);
  }

  dispose() {
    this.voice.dispose();
    this.attention?.dispose();
    if (this.attentionTimer) clearTimeout(this.attentionTimer);
    this.notifier.dispose();
    this.phone?.dispose();
    for (const v of this.views.values()) v.unsubscribe?.();
    this.views.clear();
    this.jarvis?.dispose();
    this.plugins?.dispose();
    this.checkpoints.dispose();
    this.memory?.dispose();
    this.pets?.dispose();
    this.teamDms?.dispose();
    this.teams?.dispose();
    if (this.petStoreTimer) clearTimeout(this.petStoreTimer);
    for (const w of this.rasterWaits.values()) clearTimeout(w.timer);
    this.rasterWaits.clear();
    this.unsubs.forEach((u) => u());
    for (const b of Object.values(this.backends)) b?.dispose();
  }
}

/** Teams actions the chat engine runs (only where members run; other windows forward them). */
const TEAM_CHAT_ACTIONS = new Set<string>(['postLine', 'dropQueued', 'stopChat', 'hold', 'continueHeld', 'dropHeld', 'createTask', 'answerTask', 'retryTask', 'cancelTask', 'reassignTask', 'runRoutine']);

/** A command at the start of a message: "/name" followed by a space or the end. */
const LEADING_COMMAND = /^\/([A-Za-z0-9][A-Za-z0-9_.:-]*)(?=\s|$)/;

/**
 * Where the hidden context (global context, Agent memory) goes on a message (the app's ChatViewModel.hiddenPlacement).
 * A message that starts with the agent's own command must reach it with the command first: Claude Code runs a command
 * only from text that starts with "/" (reading all text after it as the command's argument), Codex and OpenCode run
 * theirs without the text, Antigravity only from the message's first item (its backend decides). So a known command
 * keeps the context for the chat's next message ('hold'); an unknown "/name" gets it after the text, the rest in front.
 */
export function hiddenPlacement(backend: AgentBackend, agent: string, typed: string, ownCommands: string[] = []): HiddenPlacement {
  const text = typed.trimStart();
  const name = LEADING_COMMAND.exec(text)?.[1]?.toLowerCase();
  if (!name) return 'front';
  // AntiGem's own commands (/playground, the user's custom ones) become text before the agent sees them
  if (ownCommands.some((c) => c.replace(/^\//, '').toLowerCase() === name)) return 'front';
  if (backend.hiddenPlacement) return backend.hiddenPlacement(text);
  // (Codex's and OpenCode's skills are attached and the text goes along: the context can go with them)
  const commandsOnly = agent === 'CODEX' || agent === 'OPENCODE';
  const known = backend
    .commands()
    .some((c) => c.command.replace(/^\//, '').toLowerCase() === name && c.kind !== 'app' && (!commandsOnly || c.kind !== 'skill'));
  return known ? 'hold' : 'after';
}

/** How many summary rows (compactions) the chat shows now; undefined when its state can't be read. */
function summaryCount(backend: AgentBackend, conversationId: string): number | undefined {
  try {
    return backend.getState(conversationId).messages.filter((m) => m.role === 'SUMMARY' && !m.isStreaming).length;
  } catch {
    return undefined;
  }
}
