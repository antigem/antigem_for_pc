// Messages between the extension host (or the dev server) and the webview.
// The webview never touches the network: every agent call happens on the host side and arrives here as data.
import type {
  AgentKind,
  AiModel,
  ArtifactSnapshot,
  ChatAttachment,
  ChatMessage,
  ChoiceQuestionnaire,
  Conversation,
  QueuedMessage,
} from './model';
import type { MemberDetailView, TeamChatLinesView, TeamsAction, TeamsSnapshot } from './teams';
import type { VoiceAction, VoiceCallView, VoiceChatRecord, VoicePrefsView } from './voice';

export type AgentRunState = 'online' | 'starting' | 'offline' | 'error' | 'disabled' | 'not_installed';

export interface AgentStatus {
  kind: AgentKind;
  label: string;
  state: AgentRunState;
  detail?: string | null;
  /** Logged-in account, when known. */
  account?: string | null;
  /** CLI version ("1.5.3"), when known. */
  version?: string | null;
  /** Subscription / plan ("Google AI Pro", "Max", "Free"), when known. */
  plan?: string | null;
  /** Settings page that installs / signs in / fixes this agent ('agy.cli', 'claude.cli'…), for "Install" buttons. */
  setupPage?: string | null;
  /**
   * Installed but nobody is signed in, or the sign-in expired: the chat shows "Sign in" instead of an error. The
   * page's sign-in button is `<agent>.signin` (agy.signin, claude.signin, codex.signin); sign-out `<agent>.signout`.
   */
  signedOut?: boolean | null;
  /** A sign-in that is under way (started from the chat or from Settings): the chat shows its progress in place. */
  signIn?: SignInProgress | null;
}

/** A sign-in waiting for the browser. */
export interface SignInProgress {
  /** The sign-in page (to open it again); null while its address is still coming. */
  url?: string | null;
  /** Codex device-code sign-in: the code to type on that page. */
  code?: string | null;
  /** Claude Code: the page that shows a code to paste back, for a browser that cannot return to the CLI. */
  codeUrl?: string | null;
}

export interface WorkspaceFolder {
  name: string;
  /** file:// URI */
  uri: string;
  path: string;
}

/** One choice button of an approval card (mirrors the app's ApprovalChoice). */
export interface ApprovalChoiceView {
  id: string;
  label: string;
  description?: string | null;
}

/** A pending tool approval, already built on the host (mirrors the app's ApprovalItem). */
export interface ApprovalView {
  key: string;
  agent: AgentKind;
  /** Icon hint: 'terminal' | 'file' | 'edit' | 'web' | 'mcp' | 'plan' | 'shield' */
  icon: string;
  title: string;
  subtitle?: string | null;
  target?: string | null;
  /** Monospace body; lines starting with "+ " / "- " are colored as a diff. */
  preview?: string | null;
  markdown?: string | null;
  reason?: string | null;
  primary: ApprovalChoiceView;
  secondary: ApprovalChoiceView[];
  always: ApprovalChoiceView[];
  denyLabel: string;
  denyPlaceholder: string;
}

export interface QuestionView {
  key: string;
  agent: AgentKind;
  questionnaire: ChoiceQuestionnaire;
}

/** One chip of an agent's controls strip above the composer (the app's Claude/Codex/OpenCode ControlsStrip). */
export interface ControlChipView {
  id: string;
  /** Short label ("Auto", "Effort · High", "Thinking"). */
  label: string;
  /** Title of the chip's picker sheet ("Permission mode"); defaults to the label. */
  title?: string | null;
  /** Footnote under the picker sheet's options ("Switching applies to the next message…"). */
  note?: string | null;
  /** 'select' opens a menu of `options`; 'toggle' flips `value` between "on" / "off"; 'info' is display only
   *  (tapping it may open its details: the host answers setControl {value:'details'} with a toast/dialog);
   *  'action' runs at once (setControl with value 'run'). */
  kind: 'select' | 'toggle' | 'info' | 'action';
  value: string;
  /** `newChat`: picking it also opens an empty chat of this agent in the chat's folder (Codex's provider switch). */
  options?: { value: string; label: string; description?: string | null; newChat?: boolean }[];
  /** Material icon name hint ('bolt', 'psychology', 'shield', 'speed', 'timer'…). */
  icon?: string | null;
  tone?: 'accent' | 'warn' | 'danger' | 'success' | 'muted' | null;
  disabled?: boolean;
}

// ------------------------------------------------------------------------------------------------ chip details
// A click on an 'info' chip (context, cache, usage…) sends setControl {value: 'details'}; a backend that can describe
// it answers with a `chipDetails` card the view shows anchored to the chip (like Claude Code's own VS Code extension
// shows the context window), instead of a toast.

export type DetailTone = 'ok' | 'warn' | 'error' | 'muted' | 'accent' | null;

export interface ChipDetailsView {
  /** The chip it belongs to (ControlChipView.id). */
  chipId: string;
  conversationId: string | null;
  title: string;
  /** Under the title ("Claude Code · Opus 5.5"). */
  subtitle?: string | null;
  /** The main figure ("124.3k / 200k tokens", "4 min left") with a caption and a tone. */
  headline?: { value: string; caption?: string | null; tone?: DetailTone } | null;
  /**
   * One stacked bar with a legend (the context window by category). `total` = the whole bar; a part with `free` is
   * drawn as empty space. `text` = the value as shown ("12.4k").
   */
  breakdown?: { total: number; parts: { label: string; value: number; text?: string | null; color?: string | null; free?: boolean }[] } | null;
  /** Bars (usage windows, cache time left): `used` from 0 to 1; `text` on the right ("62% used"), `detail` under it ("resets in 2 h"). */
  meters?: { label: string; used: number; text?: string | null; detail?: string | null; tone?: DetailTone }[];
  /** Label / value lines. */
  rows?: { label: string; value: string; tone?: DetailTone }[];
  /** Small text at the bottom. */
  note?: string | null;
  /** Buttons: setControl {id: chipId, value: 'action:<id>'} (e.g. "Compact now"). */
  actions?: { id: string; label: string; primary?: boolean }[];
  /** Still being read: the view shows a spinner until the full card comes. */
  loading?: boolean;
  error?: string | null;
}

/** State of the chat a view shows. Every field is optional in a patch: absent = unchanged. */
export interface ChatPatch {
  /** Replace everything (new conversation opened). Fields not in the patch reset to defaults. */
  reset?: boolean;
  conversation?: Conversation | null;
  agent?: AgentKind;
  /** Full ordered list of message ids, sent when the order or membership changed. */
  order?: string[];
  /** Messages that are new or changed since the last patch (matched by id). */
  upserts?: ChatMessage[];
  isStreaming?: boolean;
  isLoading?: boolean;
  error?: string | null;
  queued?: QueuedMessage[];
  approvals?: ApprovalView[];
  question?: QuestionView | null;
  artifacts?: ArtifactSnapshot[];
  /** Status line under the working spinner (e.g. "Running command…"). */
  workingLabel?: string | null;
  /** The agent's controls strip (also sent for a new, empty chat). */
  controls?: ControlChipView[];
  /** One-line notice above the strip (Codex / OpenCode: "Model rerouted…", provider hiccups). */
  notice?: string | null;
  /** The model this chat uses (per-chat model agents such as Claude); the model pill prefers it. */
  modelId?: string | null;
  /**
   * The chat cannot take messages (a Claude subagent's transcript: it is driven by its parent chat). The text says why;
   * the composer is replaced by it (and a link to the parent chat when the conversation has parentConversationId).
   */
  readOnly?: string | null;
}

/** What the user has open / selected in the VS Code editor (the composer offers it as a chip). */
export interface EditorContextView {
  path: string;
  relativePath: string;
  name: string;
  languageId: string;
  /** null = nothing selected (just the active file). */
  selection: { startLine: number; endLine: number; text: string } | null;
}

/** A chat found by "search in chats". */
export interface ChatSearchHit {
  conversationId: string;
  agent: AgentKind;
  title: string;
  snippet: string;
  updatedAt: number;
}

/** A file / folder the `@` popup offers. */
export interface FileSuggestion {
  path: string;
  relativePath: string;
  /** Default 'file'. */
  kind?: 'file' | 'folder';
  /** Open in an editor tab right now (listed first). */
  isOpen?: boolean;
}

export interface ModelsState {
  agent: AgentKind;
  models: AiModel[];
  selectedId: string | null;
  /** Optional: model picker sections (models whose `group` equals `name`), each with its usage limits on top. */
  groups?: ModelGroupView[];
  /** Optional: the host is reloading the list (the picker's refresh icon spins). */
  refreshing?: boolean;
}

/** One usage limit of a quota group, shown as a small meter ("5h ▬▬▭ 85% · 2h 4m"). */
export interface QuotaWindowView {
  label: string;
  /** 0..1 share left. */
  remaining: number;
  /** Time until it resets, already formatted ("2h 20m"). */
  resetText?: string | null;
  /** Share left, already formatted the agent's way ("48.8%" for Antigravity, "75%" for Claude). Prefer it. */
  text?: string | null;
}

/** A section of the model picker (mirrors the app's QuotaGroupHeader). */
export interface ModelGroupView {
  name: string;
  windows?: QuotaWindowView[];
}

/** One entry of the `/` command picker (mirrors the app's SlashCommandItem). */
export interface SlashCommandView {
  /** What is typed, with the slash: "/compact". */
  command: string;
  description?: string | null;
  argumentHint?: string | null;
  /** Picker group: 'command' (agent commands), 'skill', 'custom', 'plugin', 'app'. Default 'command'. */
  kind?: 'command' | 'skill' | 'custom' | 'plugin' | 'app';
  pluginName?: string | null;
  /** A tap sends it right away (no argument needed) instead of putting it in the box. */
  runsOnTap?: boolean;
}

// ------------------------------------------------------------------------------------------------ settings
// The host describes the settings pages; the view draws them in the app's style (SettingsRows.kt) and reports edits.
// Ids are opaque to the view: it sends them back in settingChange / settingAction.

export interface SettingOption {
  value: string;
  label: string;
  description?: string | null;
}

/** A row of a settings list (MCP server, plugin, model…). */
export interface SettingListRow {
  id: string;
  title: string;
  subtitle?: string | null;
  /** Small status chip ("Connected", "Error"…). */
  status?: string | null;
  statusTone?: 'ok' | 'warn' | 'error' | 'muted' | null;
  /** A switch on the row (sends settingChange {id: item.id, rowId, value}). */
  toggle?: boolean | null;
  /** Row buttons / ⋮ menu entries (send settingAction {id: item.id, rowId, actionId}). With `form`, the view shows
   *  the form first (prefilled) and sends its values with the action ("Edit"). */
  actions?: { id: string; label: string; danger?: boolean; confirm?: string | null; form?: SettingFormField[] | null }[];
}

/** A field of an "add / edit" form (settingAction carries the typed values). */
export interface SettingFormField {
  id: string;
  label: string;
  /** checklist: several of `options` ticked; value = the ticked values joined with ",". */
  kind: 'text' | 'multiline' | 'select' | 'toggle' | 'password' | 'checklist';
  placeholder?: string | null;
  value?: string | null;
  options?: SettingOption[];
  /** Must be filled (only checked while the field is shown). */
  required?: boolean;
  /** Shown only while the form's field `field` has one of `values` (an MCP server's command for type stdio, its URL
   *  for http / sse). A hidden field's value is still sent. */
  showWhen?: { field: string; values: string[] } | null;
}

export type SettingItem =
  | { kind: 'toggle'; id: string; label: string; description?: string | null; value: boolean; disabled?: boolean }
  /** Several of `options` can be ticked (checkboxes); settingChange value = string[] of ticked values. */
  | { kind: 'checklist'; id: string; label: string; description?: string | null; values: string[]; options: SettingOption[]; disabled?: boolean }
  | { kind: 'select'; id: string; label: string; description?: string | null; value: string; options: SettingOption[]; disabled?: boolean }
  | {
      kind: 'text';
      id: string;
      label: string;
      description?: string | null;
      value: string;
      placeholder?: string | null;
      multiline?: boolean;
      disabled?: boolean;
      /** Visible rows of a multiline field (a settings.json editor wants ~24). */
      rows?: number | null;
      /** Monospace code editor look (JSON / config files). */
      code?: boolean;
    }
  | { kind: 'info'; id: string; label: string; value: string; tone?: 'ok' | 'warn' | 'error' | 'muted' | null; description?: string | null }
  | {
      kind: 'button';
      id: string;
      label: string;
      description?: string | null;
      style?: 'primary' | 'danger' | 'default';
      /** Ask before running (dialog text). */
      confirm?: string | null;
      /** Show a form first; its values go with the action. */
      form?: SettingFormField[] | null;
      disabled?: boolean;
    }
  | {
      kind: 'list';
      id: string;
      label: string;
      description?: string | null;
      rows: SettingListRow[];
      emptyText?: string | null;
      /** "Add" button with a form (settingAction {id, actionId: 'add', values}). */
      addLabel?: string | null;
      addForm?: SettingFormField[] | null;
      /**
       * How the rows show: 'rows' (default); 'tiles', a grid of cards; 'search', one button (labelled `label`) that opens
       * a searchable sheet of the rows. With tiles and search a tap on a row runs its action, or asks which one first
       * when it has several (status 'Connected' marks a tile as added).
       */
      display?: 'rows' | 'tiles' | 'search' | null;
      /** display 'search': the sheet's title ("Connect a provider"). */
      searchTitle?: string | null;
      /** Tiles / the search button: accent token or hex ('opencode', '#D97757'…). */
      accent?: string | null;
      /** Tiles: Material icon name. */
      icon?: string | null;
    }
  /**
   * An agent CLI's card (the app's AgyCliCard), the same on every agent's Account & CLI page: the title with a refresh
   * icon, the version and path (or "not installed" / why it could not be checked), its buttons (Install / Check for
   * updates / Restart: settingAction {id: action.id}), the install / update job with its log, and a footnote.
   */
  | {
      kind: 'cli';
      id: string;
      /** "Claude Code CLI" */
      label: string;
      state: 'checking' | 'installed' | 'missing' | 'error';
      /** Installed version ("2.1.3"); null: unknown. */
      version?: string | null;
      /** Where the binary is (or would be installed). */
      path?: string | null;
      /** Why it is missing / could not be checked, or a note on its state ("server running"). */
      message?: string | null;
      /** The install / update running or last run. */
      job?: { kind: string; running: boolean; ok?: boolean | null; exitCode?: number | null; log?: string | null } | null;
      actions: { id: string; label: string; style?: 'primary' | 'danger' | 'default'; confirm?: string | null; disabled?: boolean; busy?: boolean }[];
      /** The refresh icon's settingAction id (check the CLI again); null: no icon. */
      refreshId?: string | null;
      /** How it is installed / updated (small text at the bottom). */
      note?: string | null;
    }
  /** Opens a sub-page (the view sends requestSettings {page: id}). */
  | { kind: 'page'; id: string; label: string; description?: string | null; icon?: string | null; badge?: string | null }
  /** Usage meters (account quota). */
  | { kind: 'quota'; id: string; label: string; groups: ModelGroupView[] }
  /**
   * The app's ModelsCard: providers with their models, each provider a collapsible row (switch + "3 of 12 models on");
   * opened: All on / All off, a search when it has many, a switch per model. Changes: settingChange {id, rowId:
   * 'provider:<group id>' | 'model:<model id>', value: boolean}; All on / off: settingAction {id, rowId: group id,
   * actionId: 'allOn' | 'allOff'}.
   */
  | {
      kind: 'modelGroups';
      id: string;
      label: string;
      description?: string | null;
      emptyText?: string | null;
      /** Accent token or hex for the switches ('opencode'). */
      accent?: string | null;
      groups: { id: string; name: string; on: boolean; models: { id: string; name: string; detail?: string | null; on: boolean }[] }[];
    }
  /**
   * The app's MCP preset tiles (Custom Plugin MCP, Plugin Developer, Browser, Notes & To-dos, Jarvis, Theme, Stitch,
   * Google Flow, Custom server…): a grid of cards; a tap sends settingAction {id: item.id, actionId: tile.id, values?}
   * after the tile's form (e.g. Stitch API key) when it has one. `added` shows the app's "Added" state.
   */
  | {
      kind: 'presets';
      id: string;
      label: string;
      description?: string | null;
      tiles: {
        id: string;
        name: string;
        subtitle: string;
        /** Material icon name (extension, developer_mode, language, edit_note, record_voice_over, palette, add…). */
        icon: string;
        /** Accent token or hex ('primary', 'info', 'warning', '#D97757'…). */
        accent?: string | null;
        added?: boolean;
        disabled?: boolean;
        form?: SettingFormField[] | null;
      }[];
    };

export interface SettingsSection {
  id: string;
  title: string;
  description?: string | null;
  /** Agent the section belongs to (tints its header with the agent accent). */
  agent?: AgentKind | null;
  items: SettingItem[];
}

export interface SettingsPage {
  /** 'root' = the main settings screen; other ids come from `page` items. */
  id: string;
  title: string;
  sections: SettingsSection[];
  /** The host is loading this page's data (show a spinner on the header). */
  loading?: boolean;
  /** The page could not be built (agent offline, CLI missing…): show this with a Retry (re-sends requestSettings). */
  error?: string | null;
}

/** One search result of Settings (src/core/settingsIndex.ts): a page link (item null) or a setting on a page. */
export interface SettingsIndexEntry {
  /** The page to open. */
  page: string;
  pageTitle: string;
  /** Page titles on the way there, from the root ("Claude Code", "Advanced"). */
  trail: string[];
  /** The setting to scroll to and flash (null: the page itself). */
  item: string | null;
  label: string;
  description?: string | null;
  section?: string | null;
}

/** View preferences shared by every view (sidebar + editor tabs), kept by the host. */
export interface UiPrefs {
  /** Theme id ('auto' = follow VS Code light/dark). */
  theme: string;
  /** Other view preferences the UI keeps (font scale, compact tool rows…). */
  [key: string]: unknown;
}

/** A folder a chat can work in (the project picker; mirrors the app's ProjectPickerDialog). */
export interface ProjectView {
  name: string;
  /** file:// URI (what `send.workspaceUri` takes). */
  uri: string;
  path: string;
  /** 'workspace' = open in this VS Code window, 'saved' = the bridge's project list, 'recent' = used by a chat. */
  source: 'workspace' | 'saved' | 'recent';
  /** Last chat activity in this folder (ms), when known. */
  lastUsed?: number | null;
  /** Number of chats that ran in this folder. */
  chats?: number | null;
}

/** A note or to-do list (the Notes screen; same shape notes_mcp stores). */
export interface NoteView {
  id: string;
  kind: 'note' | 'todo';
  title: string;
  text: string;
  items: { id: string; text: string; done: boolean }[];
  pinned: boolean;
  createdAt: number;
  updatedAt: number;
}

// ------------------------------------------------------------------------------------------------ Jarvis
// The command center (port of the app's data/jarvis/* minus voice). Every Jarvis chat is a normal chat of an agent
// ("manager", keyed by its chat id) that plans, hands tasks to other chats and gets their news back. The host owns
// the whole state and pushes it as `jarvis` messages; the view only draws it and sends `jarvisAction`s.
// See docs/JARVIS.md for the exact shapes and which Kotlin UI files to port.

export type JarvisTaskState = 'starting' | 'running' | 'waiting_approval' | 'asking' | 'no_progress' | 'done' | 'failed' | 'stopped';

export interface JarvisStepView {
  n: number;
  text: string;
  status: 'todo' | 'doing' | 'done' | 'blocked';
  note: string;
}

export interface JarvisMissionView {
  goal: string;
  doneWhen: string;
  steps: JarvisStepView[];
  status: 'active' | 'done' | 'paused';
  autopilot: boolean;
  notes: string;
  /** Steps done (the strip's "3/7"). */
  doneCount: number;
  updatedAt: number;
}

export interface JarvisTeamView {
  name: string;
  agent: AgentKind;
  /** Model id ("" = the agent's default). */
  model: string;
  role: string;
  /** Project path ("" = the active project at the time). */
  project: string;
  /** Its tasks working right now. */
  runningTasks: number;
}

export interface JarvisTaskView {
  /** The task's chat id (open it like any chat). */
  id: string;
  title: string;
  goal: string;
  agent: AgentKind;
  state: JarvisTaskState;
  /** "waiting for approval", "no progress"… */
  stateLabel: string;
  /** Still working (starting, running, waiting for approval, asking, no progress). */
  active: boolean;
  /** Waiting for a decision (approval or question): amber. */
  needsUser: boolean;
  /** The Jarvis chat (manager) that runs it. */
  owner: string;
  team: string;
  project: string;
  /** One line about the latest change ("Finished", "Waiting for an approval"). */
  note: string;
  createdAt: number;
  updatedAt: number;
  followUps: number;
}

export interface JarvisManagerView {
  /** The Jarvis chat's id (also its manager_id). */
  chatId: string;
  agent: AgentKind;
  /** The chat's title (from the chat list), when known. */
  title: string | null;
  /** null = no mission yet. */
  mission: JarvisMissionView | null;
  teams: JarvisTeamView[];
  /** What it says it is doing right now (jarvis_status, the tool it uses, a task's news); null = nothing. */
  status: string | null;
  /** thinking = its turn runs (the model writes), working = its turn runs a tool, idle = waiting for the user / news. */
  phase: 'thinking' | 'working' | 'idle';
  /** The last few status lines, newest last (the activity card). */
  steps: { text: string; at: number; done: boolean }[];
  /** Its tasks still working. */
  activeTasks: number;
  /** One of its tasks waits for a decision. */
  needsAttention: boolean;
  /** Its agent answered that it has no jarvis_mcp tools: show "Add the Jarvis MCP server" (Settings → Jarvis → Setup). */
  toolsMissing: boolean;
  /** News queued for it (delivered when its turn ends). */
  pendingEvents: number;
}

export interface JarvisNoticeView {
  id: string;
  text: string;
  level: 'info' | 'warning' | 'error';
  /** What tapping it does: 'setup' (Settings → Jarvis → Setup), 'settings' (Settings → Jarvis), 'chat' (open chatId). */
  action: 'setup' | 'settings' | 'chat' | null;
  chatId?: string | null;
  at: number;
}

export interface JarvisLogEntry {
  at: number;
  /** task (started / finished…), event (news delivered), approval, notice, mission, chat */
  kind: 'task' | 'event' | 'approval' | 'notice' | 'mission' | 'chat';
  text: string;
  chatId?: string | null;
  taskId?: string | null;
}

export interface JarvisState {
  /** Settings → Jarvis → Turn on Jarvis. Off: no Jarvis tab, no strip, the MCP answers "Jarvis is turned off". */
  enabled: boolean;
  /** Jarvis chats in All / the agent tabs too: none (only under Jarvis), text (the Jarvis chats you opened), all. */
  listMode: 'none' | 'text' | 'all';
  /** Agent / model of new Jarvis chats (null = the agent new chats use / its default model). */
  agent: AgentKind | null;
  modelId: string | null;
  /** Every Jarvis chat id (same as conversations with isJarvis). */
  chatIds: string[];
  managers: JarvisManagerView[];
  /** Newest first, at most 30. */
  tasks: JarvisTaskView[];
  /** Short-lived notices for the overlay (they expire by themselves; dismissNotice removes one). */
  notices: JarvisNoticeView[];
  /** What Jarvis did, newest last (at most 200 here; 500 are kept). */
  log: JarvisLogEntry[];
  timers: { id: number; label: string; endsAt: number }[];
  /** Some task is working. */
  anyActive: boolean;
  /** Settings → Jarvis → Screen & look → Custom avatar (src/core/jarvis/avatar.ts). Missing: an older host, the robot. */
  avatar?: JarvisAvatarView;
}

/** A Jarvis state with a picture of its own (the app's JarvisAvatar.Slot minus the voice / floating orb ones). */
export type JarvisAvatarSlot = 'idle' | 'thinking' | 'banner';

/** The custom avatar: the robot or the user's pictures (loaded with jarvisAvatar {action: 'files'}, per `version`). */
export interface JarvisAvatarView {
  /** The switch: off = the robot (the pictures are kept). */
  enabled: boolean;
  /** How much of the orb's disc a picture fills, 0.6 … 1. */
  scale: number;
  /** Changes whenever a picture is saved or removed. */
  version: number;
  /** The states with a picture of their own; empty while the switch is off. */
  slots: JarvisAvatarSlot[];
}

/** What a Jarvis button asks for (`jarvisAction`). */
export type JarvisActionKind =
  /** Drawer's "New Jarvis chat" (agent: optional): the host answers with `jarvisNewChat`. */
  | 'newChat'
  /** taskId */
  | 'stopTask'
  | 'openTask'
  | 'dismissTask'
  | 'clearFinished'
  /** chatId (the manager) */
  | 'pauseMission'
  | 'resumeMission'
  | 'clearMission'
  /** chatId + on */
  | 'setAutopilot'
  /** chatId + teamName */
  | 'removeTeam'
  /** chatId: stop that Jarvis chat's turn and its tasks; no chatId: every Jarvis chat and task */
  | 'stopAll'
  /** noticeId */
  | 'dismissNotice'
  | 'clearLog'
  /** agent: register jarvis_mcp with that agent (Settings → Jarvis → Setup) */
  | 'setup'
  /** Open Settings → Jarvis (or settingsPage) in this view */
  | 'openSettings';

// ------------------------------------------------------------------------------------------------ STEM & diagrams
// Settings → STEM & diagrams (src/core/render, webview/src/components/Stem.tsx): chemistry in math, and ```smiles,
// ```functionplot, ```jsxgraph, ```matter, ```tikz blocks drawn in frames from the local preview server.

/** What chats render now. */
export interface RenderStateView {
  /** The render bundle is downloaded. */
  installed: boolean;
  /** The parts that render: switched on, and downloaded when they need the bundle (chem, smiles, functionplot, jsxgraph, matter, tikz). */
  active: string[];
}

// ------------------------------------------------------------------------------------------------ project checkpoints
// src/core/checkpoints (the app's ProjectCheckpoints.kt) and webview/src/components/Checkpoints.tsx: the bridge saves a
// hidden copy of the project right before each message (any agent); a message's restore point puts the files back.

/** A checkpoint (CheckpointSummary). kind 'pre-restore' = the copy made right before a restore (restoring it undoes it). */
export interface CheckpointView {
  id: string;
  time: number;
  kind: string;
  /** claude | agy | codex | opencode */
  agent?: string | null;
  title?: string | null;
  midTurn?: boolean;
  late?: boolean;
  repos?: number;
}

/** What a restore would do (CheckpointPreview); a restore's answer also has its errors and the undo checkpoint. */
export interface CheckpointPreviewView {
  checkpoint: CheckpointView;
  /** change: modified | deleted (made after the checkpoint: removed) | recreated (deleted after it: comes back) */
  files: { path: string; change: string; added: number; removed: number; binary?: boolean }[];
  modified: number;
  deleted: number;
  recreated: number;
  warnings: { kind: string; text: string }[];
  laterChats: { agent?: string | null; title?: string | null; time: number; turns: number }[];
  errors?: string[];
  undoId?: string | null;
  /** Other chats (any agent) still running in this project. */
  otherRunning?: number;
}

/** The ask-once question's project (CheckpointProjectState). */
export interface CheckpointProjectView {
  path: string;
  isGit: boolean;
  shouldAsk: boolean;
}

export type CheckpointRequest =
  /** The new chat's project: should it ask "Keep checkpoints for …?" */
  | { action: 'project'; project: string }
  | { action: 'decide'; project: string; decision: 'on' | 'off' }
  /** conversationId: the chat the sheet was opened from (not counted as another running chat). */
  | { action: 'preview'; project: string; id: string; conversationId?: string | null }
  | { action: 'restore'; project: string; id: string }
  /** Opens the file's change in a diff editor tab (now ↔ checkpoint). */
  | { action: 'diff'; project: string; id: string; file: string; change: string }
  | { action: 'delete'; project: string; id: string };

// ------------------------------------------------------------------------------------------------ Agent memory
// src/core/memory (the app's AgentMemory.kt / MemorySync.kt) and webview/src/components/MemoryChip.tsx: an
// ```antigem-memory block in a reply is drawn as a chip telling what the bridge did with it (with Undo).

/** What became of one memory block (the bridge's /api/memory/applied). */
export interface MemoryAppliedView {
  key: string;
  /** The bridge has seen the block (false: not synced yet). */
  found: boolean;
  /** saved | updated | deleted | error */
  action?: string;
  /** The memory file under the memory folder ("global/x.md", "projects/<dir>/x.md"). */
  id?: string;
  description?: string;
  error?: string;
  undone?: boolean;
  at?: number;
}

export type HostToView =
  | {
      type: 'init';
      viewKind: 'sidebar' | 'panel' | 'browser';
      workspaceFolders: WorkspaceFolder[];
      /** Conversation this view opens with (editor panels); null = last / new chat. */
      conversationId: string | null;
      defaultAgent: AgentKind;
      /** No agents chosen yet: show the app's first-run agent picker (it sends settingChange agents.enabled). */
      firstRun?: boolean;
    }
  | { type: 'agents'; agents: AgentStatus[] }
  | { type: 'conversations'; conversations: Conversation[] }
  | { type: 'chat'; conversationId: string | null; patch: ChatPatch }
  | { type: 'models'; state: ModelsState }
  | { type: 'toast'; level: 'info' | 'warning' | 'error'; message: string }
  | { type: 'insertText'; text: string }
  | { type: 'attachments'; reqId: string; attachments: ChatAttachment[] }
  | { type: 'fileSearchResult'; reqId: string; files: FileSuggestion[] }
  /** Optional: the `/` commands of an agent (sent on `requestCommands`, or whenever they change). */
  | { type: 'commands'; agent: AgentKind; commands: SlashCommandView[] }
  /** A settings page (answer to requestSettings, and again whenever its values change while open). */
  | { type: 'settings'; page: SettingsPage }
  /** Every page link and setting of the host's pages, for Settings search (requestSettingsIndex). */
  | { type: 'settingsIndex'; entries: SettingsIndexEntry[] }
  /** A settingAction / settingChange finished (buttons show "Working…" until then). */
  | { type: 'settingDone'; page: string; id: string; rowId?: string | null; actionId?: string | null; ok: boolean; error?: string | null }
  /** Shared view preferences (theme…), on init and whenever they change. */
  | { type: 'uiPrefs'; prefs: UiPrefs }
  /** Answer to requestProjects. */
  | { type: 'projects'; reqId: string; projects: ProjectView[] }
  /** Answer to pickFolder (null = cancelled). The folder is also saved to the project list. */
  | { type: 'folderPicked'; reqId: string; project: ProjectView | null }
  /** The editor's active file / selection changed (null = no text editor). */
  | { type: 'editorContext'; context: EditorContextView | null }
  /** Add these chips to the composer (VS Code commands: add file, add selection, explorer…). */
  | { type: 'addAttachments'; attachments: ChatAttachment[] }
  /** Answer to readImage (a data: URL, or null when unreadable / too big). */
  | { type: 'imageData'; reqId: string; dataUrl: string | null }
  /** Answer to mediaUrl (null with an error when it cannot be served). */
  | { type: 'mediaUrl'; reqId: string; url: string | null; error?: string | null }
  /** Answer to searchChats. */
  | { type: 'chatSearchResult'; reqId: string; results: ChatSearchHit[] }
  /** Put the cursor in the composer (keyboard shortcut). */
  | { type: 'focusComposer' }
  /** Every note (answer to requestNotes, and again after any change — also when an agent edits them via notes_mcp). */
  | { type: 'notes'; notes: NoteView[] }
  // ---- Skills (src/core/skills)
  /** Settings → "Set up with AI": close the settings and open a new chat of `agent` with `text` in its message box. */
  | { type: 'startChat'; agent: AgentKind; text: string }
  // ---- STEM & diagrams (src/core/render) and pages the view draws from the host's Markdown
  /** What chats render (answer to requestRender, and to every view whenever it changes). */
  | { type: 'renderState'; state: RenderStateView }
  /** Answer to stemPage / stemSvg: the block's page (null with an error). TikZ: the compiled picture or the TeX run. */
  | { type: 'stemPage'; reqId: string; url: string | null; tikz?: 'svg' | 'compile' | null; error?: string | null }
  /** Answer to requestDoc: a guide as Markdown (null = unknown id). */
  | { type: 'doc'; id: string; markdown: string | null }
  // ---- Project checkpoints (src/core/checkpoints)
  /** The open chat's restore points: user message id → its checkpoint (empty while checkpoints are off). */
  | { type: 'checkpoints'; conversationId: string; project: string | null; byMessage: Record<string, CheckpointView> }
  /** Answer to a `checkpoint` request (error = it failed). */
  | { type: 'checkpointReply'; reqId: string; error?: string | null; preview?: CheckpointPreviewView | null; project?: CheckpointProjectView | null }
  /** Settings → Project checkpoints: open a checkpoint's restore sheet (files only; `deletable` = with Delete). */
  | { type: 'checkpointOpen'; project: string; checkpoint: CheckpointView; deletable?: boolean }
  /** Settings → Project checkpoints → a project's History: push that settings page. */
  | { type: 'checkpointHistory'; page: string; title: string; subtitle?: string | null }
  // ---- Agent memory (src/core/memory)
  /** Answer to memoryRequest; `enabled` = Agent memory is on (off: the chip says it was not saved). */
  | { type: 'memoryResult'; reqId: string; applied: MemoryAppliedView | null; enabled: boolean; error?: string | null }
  /** Memories changed (a reply saved one, an Undo, the settings), or memory was switched on / off: chips ask again. */
  | { type: 'memoryChanged'; enabled: boolean }
  // ---- Jarvis
  /** Jarvis state: `full` = the whole state (on init / requestJarvis); otherwise only the fields that changed. */
  | { type: 'jarvis'; state: Partial<JarvisState>; full?: boolean }
  /**
   * Answer to jarvisAction newChat: show an empty new chat of `agent` (preselect `modelId` for it when not null) marked
   * as a Jarvis chat (JarvisChatWelcome + strip); its first `send` carries `jarvis: true`.
   */
  | { type: 'jarvisNewChat'; agent: AgentKind; modelId: string | null }
  /** Jarvis (a tool, a notice) wants this view to show a screen: a chat, the notes, or a settings page. */
  | { type: 'jarvisNavigate'; screen: 'chat' | 'notes' | 'settings'; conversationId?: string | null; settingsPage?: string | null }
  /**
   * Answer to jarvisAvatar (same reqId). files: `pictures` (slot → round PNG data URL); source: the kept original
   * (`source`, null when there is none); pickFolder: the folder's pictures by slot (`files`), or `cancelled`.
   */
  | {
      type: 'jarvisAvatarDone';
      reqId: string;
      ok: boolean;
      error?: string | null;
      pictures?: Partial<Record<JarvisAvatarSlot, string>>;
      source?: string | null;
      files?: Partial<Record<JarvisAvatarSlot, string>>;
      cancelled?: boolean;
    }
  // ---- chip details
  /** Answer to setControl {value: 'details'} when the agent describes the chip (see ChipDetailsView). */
  | { type: 'chipDetails'; details: ChipDetailsView }
  // ---- attention (the pet's badge, reactions and glance; never a notification)
  /** Every chat that works, waits for the user or finished lately (the app's AttentionHub), again on each change. */
  | { type: 'attention'; chats: AttentionChatView[] }
  // ---- picture pets (pet packs, the Pet Store)
  /** Every pack on this computer, again on each change (import, pet_mcp, store install, delete). */
  | { type: 'petPacks'; packs: PetPackInfo[] }
  /** Answer to petPackFiles: pack.json's text and every sheet as a data URL (`error`: it could not be read). */
  | { type: 'petPackFiles'; id: string; version: number; packJson: string; sheets: Record<string, string>; error?: string | null }
  /** pet_play: the pet on screen shows a state, reaction, move or animation by name for `ms`. */
  | { type: 'petPlay'; what: string; ms: number }
  /** The Pet Store page's state (after petStore {open | refresh | install…}, and on each change while open). */
  | { type: 'petStore'; store: PetStoreView }
  /** Answer to petStore {picture}: the entry's store picture (`previewUrl`) as a data URL, null when it cannot be had. */
  | { type: 'petStorePicture'; previewUrl: string; dataUrl: string | null }
  /** pet_create needs an SVG frame drawn: the view draws `svg` at width × height and answers petRasterized. */
  | { type: 'petRasterize'; reqId: string; svg: string; width: number; height: number }
  /** Answer to petPackAction import: the pack it made (its result dialog), or null (cancelled, or failed: a toast says why). */
  | { type: 'petImported'; id: string | null }
  // ---- Teams (src/core/teams, shared/teams.ts)
  /** Everything the Teams page lists: after teamsOpen and again on every change. */
  | { type: 'teams'; snap: TeamsSnapshot }
  /** Answer to teamsMember: one member's files, DM topics and life log. */
  | { type: 'teamsMember'; detail: MemberDetailView }
  /** Answer to teamsAction (same reqId): done, or why not; `id` = what it made (a new member or team). */
  | { type: 'teamsDone'; reqId: string; ok: boolean; id?: string | null; error?: string | null; text?: string | null }
  /** Open the Teams page (the status bar item, a command), on a member's page when memberId is set. */
  | { type: 'teamsShow'; memberId?: string | null; needs?: boolean }
  /** Answer to teamsChat: a group / team / side chat's newest lines. */
  | { type: 'teamsChatLines'; view: TeamChatLinesView }
  // ---- Antigravity voice calls (src/core/agy/voice, shared/voice.ts)
  /** The call (its log only when it changed since the last one) and the call settings. */
  | { type: 'voiceCall'; call: Omit<VoiceCallView, 'log'> & { log?: string[] }; prefs: VoicePrefsView }
  /** The call's microphone and voice loudness (0..1), about 20 times a second while a call runs. */
  | { type: 'voiceLevels'; mic: number; voice: number }
  /** Answer to the voice action `sample`: the sample as a data URL, or why it can't be played. */
  | { type: 'voiceSample'; voice: string; dataUrl: string | null; error?: string }
  /** The voice calls the hub saved for a chat (answer to the voice action `chats`, and after a call ends). */
  | { type: 'voiceChats'; conversationId: string; chats: VoiceChatRecord[] };

/**
 * One thing a chat waits for (the app's AttentionHub.Item): an approval, a question or a plan review. `options`: a
 * simple question's answers (empty: answered in the chat).
 */
export interface AttentionItemView {
  id: string;
  kind: 'approval' | 'question' | 'plan';
  tool: string;
  /** The command, file, address or question. */
  text: string;
  detail: string;
  options: string[];
  /** When it started waiting (ms). */
  since: number;
  /** It can be answered from the glance (approve / deny, or a simple question's option); else "Answer it in the chat". */
  answerable: boolean;
}

/**
 * What a chat needs the user for without opening it (the app's AttentionHub.ChatState): working, waiting, finished or
 * failed, the step it is on. Claude / Codex / OpenCode come from the bridge's attention feed, Antigravity from its
 * chat-list stream. The view takes the title from its chat list (a chat not in it, e.g. Jarvis', is ignored).
 */
export interface AttentionChatView {
  agent: AgentKind;
  id: string;
  state: 'working' | 'done' | 'error' | 'stopped';
  /** What it does now; kind: run, read, edit, search, web, agent, plan, tool. */
  step: { kind: string; text: string } | null;
  waiting: AttentionItemView[];
  started: number;
  ended: number;
  /** The start of the last answer (finished chats). */
  final: string;
  error: string;
}

/** One picture pet on this computer (the app's PackInfo). `version` changes whenever its files change. */
export interface PetPackInfo {
  id: string;
  name: string;
  author: string;
  license: string;
  source: string;
  about: string;
  emoji: string;
  tag: string;
  pixelArt: boolean;
  animations: number;
  frames: number;
  diskBytes: number;
  /** dsh-Go states it has an animation of its own for. */
  states: string[];
  reactions: string[];
  warnings: string[];
  /** "dsh", "codex", "mcp" or "zip". */
  origin: string;
  importedAt: number;
  /** Its colour looks' names (the antigem block). */
  looks: string[];
  specialName: string;
  treat: string;
  /** Installed from the Pet Store: the source's key, the store version and the zip's SHA-256 (for Update). */
  storeSource: string;
  storeVersion: string;
  storeSha: string;
  version: number;
}

/** A place pets come from: a GitHub repository (and branch / folder) or an index.json link. */
export interface PetStoreSourceView {
  key: string;
  name: string;
  page: string;
  builtIn: boolean;
}

/** One pet in the Pet Store, with whether it is installed (`state`) and its download progress (0..1) while installing. */
export interface PetStoreEntryView {
  key: string;
  sourceKey: string;
  id: string;
  name: string;
  version: string;
  description: string;
  authors: string[];
  license: string;
  tags: string[];
  emoji: string;
  pixelArt: boolean;
  animations: number;
  frames: number;
  states: string[];
  /** The store picture (https). */
  previewUrl: string;
  size: number;
  link: string;
  state: 'get' | 'installed' | 'update' | 'other';
  progress: number | null;
}

export interface PetStoreView {
  sources: PetStoreSourceView[];
  entries: PetStoreEntryView[];
  /** Source key → why its list could not be read. */
  errors: Record<string, string>;
  loading: boolean;
  /** When the lists were last read (ms; 0 = never). */
  fetchedAt: number;
}

export type ConversationAction = 'delete' | 'fork' | 'rename' | 'archive' | 'unarchive' | 'copyId' | 'openInEditor';

export type ViewToHost =
  /**
   * The view is up. The browser version sends it again after its socket reconnects, with the chat it shows (the
   * server's new view for that socket starts empty).
   */
  | { type: 'ready'; conversationId?: string | null; agent?: AgentKind }
  /** The pet's glance: approve / deny a waiting item, or pick a simple question's answer. */
  | { type: 'attentionAnswer'; agent: AgentKind; chatId: string; itemId: string; action: 'approve' | 'deny' | 'answer'; answer?: string }
  /** The pet's glance: stop a working chat (open or not). */
  | { type: 'attentionStop'; agent: AgentKind; chatId: string }
  /** A pack's files for drawing it (answer: petPackFiles). */
  | { type: 'petPackFiles'; id: string }
  /** Settings → Pets: import a zip (file picker), export a pack (save dialog), delete one (the host confirms). */
  | { type: 'petPackAction'; action: 'import' | 'export' | 'delete'; id?: string }
  /**
   * The Pet Store: `open` (send the cached lists, fetch when old), `refresh`, `install` an entry (key), `addSource` (link),
   * `removeSource` (key), `picture` (an entry's store picture, downloaded by the host: answered with petStorePicture), `close`.
   */
  | { type: 'petStore'; action: 'open' | 'close' | 'refresh' | 'install' | 'addSource' | 'removeSource' | 'picture'; key?: string; link?: string }
  /** Answer to petRasterize: a PNG data URL of the drawn SVG, or null with an error. */
  | { type: 'petRasterized'; reqId: string; dataUrl: string | null; error?: string }
  /** This view now shows conversation `id` (null = an empty new-chat screen for `agent`). */
  | { type: 'openConversation'; id: string | null; agent?: AgentKind }
  | {
      type: 'send';
      /** Generated by the view for a new chat (a UUID). */
      conversationId: string;
      isNew: boolean;
      agent: AgentKind;
      text: string;
      attachments: ChatAttachment[];
      modelId: string | null;
      workspaceUri: string | null;
      /** Jarvis: a new chat opened with "New Jarvis chat" (jarvisNewChat): it becomes a Jarvis chat. */
      jarvis?: boolean;
      /** Teams: a new chat linked to this member (Message, a face in an empty chat): it becomes the member's DM. */
      teamMember?: string | null;
    }
  | { type: 'stop'; conversationId: string }
  | { type: 'approval'; conversationId: string; key: string; choiceId?: string; deny?: boolean; feedback?: string }
  | {
      type: 'answer';
      conversationId: string;
      key: string;
      /** question id → picked option ids */
      answers: Record<string, string[]>;
      note?: string;
      skip?: boolean;
      /** Optional: question id → typed "Other…" answer. */
      custom?: Record<string, string>;
      /** Optional: the question was dismissed (✕), not skipped. */
      cancel?: boolean;
    }
  | { type: 'selectModel'; agent: AgentKind; conversationId: string | null; modelId: string }
  | { type: 'requestModels'; agent: AgentKind }
  | { type: 'conversationAction'; id: string; action: ConversationAction; value?: string }
  | { type: 'queueAction'; conversationId: string; id: string; action: 'sendNow' | 'delete' }
  | { type: 'openFile'; path: string; line?: number }
  | { type: 'openUrl'; url: string }
  | { type: 'pickAttachments'; reqId: string }
  | { type: 'searchFiles'; reqId: string; query: string }
  | { type: 'copy'; text: string }
  | { type: 'retryConnections' }
  /** Kill the bridge (its agents and the agy hub) and start it again; the host asks first. */
  | { type: 'restartBridge' }
  /** Optional: ask for the agent's `/` commands (answered with `commands`). */
  | { type: 'requestCommands'; agent: AgentKind }
  /** Optional: regenerate this assistant reply (footer ↻). */
  | { type: 'retry'; conversationId: string; messageId: string }
  /** Optional: undo this prompt and everything after it; the host answers with `insertText` of the prompt (bubble ✎). */
  | { type: 'rewind'; conversationId: string; messageId: string; /** Also restore files the agent changed since (Claude checkpoints, OpenCode revert). */ restoreFiles?: boolean }
  /** Open / refresh a settings page ('root' = main screen). */
  | { type: 'requestSettings'; page: string }
  /** Settings search opened: the host walks its pages (cached a while) and answers with settingsIndex. */
  | { type: 'requestSettingsIndex' }
  /** The settings screen was closed (the host stops pushing updates). */
  | { type: 'closeSettings' }
  | { type: 'settingChange'; page: string; id: string; value: unknown; rowId?: string }
  | { type: 'settingAction'; page: string; id: string; rowId?: string; actionId?: string; values?: Record<string, string> }
  /** Save a shared view preference (theme…); the host broadcasts uiPrefs to every view. */
  | { type: 'setUiPref'; key: string; value: unknown }
  /** Folders a new chat can use (answered with `projects`). */
  | { type: 'requestProjects'; reqId: string }
  /** "Browse…": pick a folder with the system dialog (answered with `folderPicked`). */
  | { type: 'pickFolder'; reqId: string }
  /** Remove a folder from the saved project list. */
  | { type: 'forgetProject'; path: string }
  /** Optional: an artifact card's download button: save a copy of the file (e.g. a "Save As" dialog). */
  | { type: 'saveArtifact'; path: string }
  /** Save a file from the web (a video in the chat) with a save dialog; the host downloads it. */
  | { type: 'downloadUrl'; url: string; name: string }
  /** Open the Notes screen: the host answers with `notes` and keeps sending them while it is open. */
  | { type: 'requestNotes' }
  /** Notes screen edits: create (note fields), update (whole note), delete (id), restore (undo a delete). */
  | { type: 'notesAction'; action: 'create' | 'update' | 'delete' | 'restore'; note: Partial<NoteView> & { id?: string } }
  /** Drawer ⏻: stop the bridge and every agent (the app's exit). Reconnect / retryConnections starts them again. */
  | { type: 'powerOff' }
  /** A controls-strip chip changed (conversationId null = defaults for the next new chat). */
  | { type: 'setControl'; agent: AgentKind; conversationId: string | null; id: string; value: string }
  /** Show a local image (artifact / attachment thumbnail): answered with imageData. */
  | { type: 'readImage'; reqId: string; path: string }
  /**
   * An address the chat can frame or play (the local preview server): an Interactive App's HTML (`html`), an app's
   * .html file on disk (`htmlFile`), a local video / audio file (`file`), a player page for one (`player`: what a VS
   * Code webview can play) or a YouTube video id (`youtube`). Answered
   * with mediaUrl.
   */
  | { type: 'mediaUrl'; reqId: string; kind: 'html' | 'site' | 'htmlFile' | 'file' | 'player' | 'youtube'; value: string; start?: number }
  /** Files / folders dropped on the view (VS Code explorer or OS): answered with `attachments {reqId}`. */
  | { type: 'resolveDrop'; reqId: string; uris: string[] }
  /** Search the content of chats (drawer deep search): answered with chatSearchResult. */
  | { type: 'searchChats'; reqId: string; query: string }
  /** Save text the view produced (chat export as Markdown / HTML…) with a save dialog. */
  | { type: 'saveFile'; suggestedName: string; content: string }
  /** Run a code block's command in a VS Code terminal. */
  | { type: 'runInTerminal'; command: string; cwd?: string | null }
  /** Open a diff / text in a VS Code editor tab (tool-card diffs, long outputs). */
  | { type: 'openText'; title: string; content: string; language?: string | null }
  /** Open a file at a line range in the editor and select it (selection chips). */
  | { type: 'revealRange'; path: string; startLine: number; endLine: number }
  /** An action on a tool card ("terminate" a running command, …). */
  | { type: 'toolAction'; conversationId: string; toolId: string; action: 'terminate' | string }
  /** A tool card was opened whose step came without its detail (ToolCall.detailPending): read that step in full. */
  | { type: 'toolDetail'; conversationId: string; toolId: string }
  /** Model sheet edit mode: move a model (by its group key) to another quota group (null = automatic). */
  | { type: 'setQuotaGroup'; agent: AgentKind; modelId: string; group: string | null }
  // ---- Skills (src/core/skills)
  /** The `/` menu opened (at most every 10 s per agent): the agent reads its commands and skills again for the folder
   *  of the chat this view shows (answered with `commands` when they changed). */
  | { type: 'slashMenuOpened'; agent: AgentKind }
  // ---- STEM & diagrams (src/core/render) and pages the view draws from the host's Markdown
  /** What chats render (answered with renderState). */
  | { type: 'requestRender' }
  /**
   * The page of a STEM block (`kind` = smiles, functionplot, jsxgraph, matter or tikz; `fg` = the chat's text color):
   * answered with stemPage. TikZ: the cached picture when there is one, else the TeX run.
   */
  | { type: 'stemPage'; reqId: string; kind: string; code: string; dark: boolean; fg?: string | null; full?: boolean }
  /** A TikZ picture the TeX run finished: the host caches the SVG and answers stemPage with the picture's page. */
  | { type: 'stemSvg'; reqId: string; kind: string; code: string; svg: string; dark: boolean; fg?: string | null }
  /** A guide the settings show ('stem-guide', 'egm-guide'): answered with doc. */
  | { type: 'requestDoc'; id: string }
  // ---- Project checkpoints (src/core/checkpoints): answered with checkpointReply
  | { type: 'checkpoint'; reqId: string; request: CheckpointRequest }
  // ---- Agent memory (src/core/memory): answered with memoryResult
  /** A memory chip: what became of its block (`body` = the block's text), or Undo of what it did. */
  | { type: 'memoryRequest'; reqId: string; op: 'applied' | 'undo'; body: string }
  // ---- Jarvis
  /** Ask for the whole Jarvis state (answered with `jarvis {full: true}`; it is also sent on init). */
  | { type: 'requestJarvis' }
  /** A Jarvis button (drawer, command strip, board, panel, overlay). See JarvisActionKind for which fields go with which action. */
  | {
      type: 'jarvisAction';
      action: JarvisActionKind;
      chatId?: string | null;
      taskId?: string | null;
      agent?: AgentKind | null;
      noticeId?: string | null;
      teamName?: string | null;
      on?: boolean | null;
      settingsPage?: string | null;
    }
  /**
   * Settings → Jarvis → Screen & look → Custom avatar (answered with jarvisAvatarDone): `files` (every saved picture),
   * `source` (slot's kept original, for Adjust), `save` (slot, round = square PNG data URL, source = JPEG data URL; the
   * first picture turns the avatar on), `remove` (slot), `set` (on and / or scale), `pickFolder` (folder import: the
   * host's folder dialog, then the pictures named like a state for the view to cut round and save).
   */
  | {
      type: 'jarvisAvatar';
      reqId: string;
      action: 'files' | 'source' | 'save' | 'remove' | 'set' | 'pickFolder';
      slot?: JarvisAvatarSlot;
      round?: string;
      source?: string;
      on?: boolean;
      scale?: number;
    }
  // ---- Teams (src/core/teams): answered with teams / teamsMember / teamsDone
  /** The Teams page opened: send the snapshot. */
  | { type: 'teamsOpen' }
  /** A member's page opened (again after each change of that member). */
  | { type: 'teamsMember'; id: string }
  /** A group / team / side chat's page shows (again after each change): its newest lines. */
  | { type: 'teamsChat'; id: string }
  | { type: 'teamsAction'; reqId: string; action: TeamsAction }
  /** An Antigravity voice call request (shared/voice.ts). */
  | ({ type: 'voice' } & VoiceAction);
