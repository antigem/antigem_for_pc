// Shared chat model: a TypeScript mirror of the Android app's domain/model/Models.kt.
// Every agent backend (agy, Claude, Codex, OpenCode) produces these shapes; the webview only renders them.
// `ChatMessage.content` uses the same inline markers as the app (parsed by the app's MarkdownContent.kt):
//   <!-- thought[:streaming] -->…<!-- /thought -->, <!-- tool_call:ID -->, <!-- error -->{json}<!-- /error -->

export type AgentKind = 'AGY' | 'CLAUDE' | 'OPENCODE' | 'CODEX';

export type MessageRole = 'USER' | 'ASSISTANT' | 'TOOL' | 'SYSTEM' | 'SUMMARY';

export type ToolType =
  | 'BASH'
  | 'VIEW_FILE'
  | 'EDIT_FILE'
  | 'LIST_DIR'
  | 'GREP_SEARCH'
  | 'FIND'
  | 'SEARCH_WEB'
  | 'READ_URL'
  | 'GENERATE_IMAGE'
  | 'MCP'
  | 'ASK_CHOICE'
  | 'MATH'
  | 'SYSTEM_NOTIFICATION'
  | 'UNKNOWN';

export type ToolStatus = 'RUNNING' | 'SUCCESS' | 'FAILED' | 'TERMINATED' | string;

export interface ChoiceOption {
  id: string;
  label: string;
  description?: string | null;
  icon?: string | null;
  isCustomInput?: boolean;
  nestedQuestions?: ChoiceQuestion[];
}

export interface ChoiceQuestion {
  id: string;
  prompt: string;
  description?: string | null;
  isMultiSelect: boolean;
  options: ChoiceOption[];
  allowCustomAnswer: boolean;
}

export interface ChoiceQuestionnaire {
  title: string;
  description?: string | null;
  questions: ChoiceQuestion[];
  allowCustomNote: boolean;
}

export interface ToolCall {
  id: string;
  name: string;
  toolType: ToolType;
  command: string;
  status: ToolStatus;
  output: string;
  exitCode?: number | null;
  durationMs?: number | null;
  stepIndex?: number | null;
  trajectoryId?: string | null;
  interactionType?: string | null;
  questionnaire?: ChoiceQuestionnaire | null;
  /** A subagent run (Claude Agent/Task tool): the conversation that shows its own transcript (in the drawer under the chat). */
  subagentConversationId?: string | null;
  /** The agent's own verb for a tool the card has no type for ("Checked", "Messaged"); shown instead of a generic one. */
  label?: string | null;
  /** The agent's own icon name for such a tool (Material name, e.g. task_alt, send, schedule). */
  icon?: string | null;
  /**
   * Buttons the agent offers on this card; a click sends toolAction {action: id}. Unset: the card's default (a stop
   * button on a running BASH card). [] = none (Claude Code cannot stop a single command: a stop would end the reply).
   * Claude: "Background" while a command runs in the foreground, "Stop" for a command running in the background.
   */
  actions?: ToolActionView[] | null;
  /** Pictures the tool returned (an image read, a screenshot), drawn under the card's header (Models.kt). */
  images?: ChatAttachment[] | null;
  /** A file edit that made a new file: the card says "Created file" instead of "Edited file". */
  createdFile?: boolean;
  /** How the call was allowed or denied, when the agent records it ("Allowed · config · classifier"). */
  permission?: string | null;
  /** The file or folder the tool worked on, as a full path (the card shows it shortened under its header). */
  filePath?: string | null;
  /** A file read: the number of the first line of `output` (the card draws line numbers from it). */
  firstLine?: number | null;
  /**
   * Antigravity: the live stream sent this step without its detail (an edit's diff, a read file's text, a picture).
   * Opening the card asks for that one step in full (`toolDetail`); nothing is read for cards never opened.
   */
  detailPending?: boolean;
}

export interface ToolActionView {
  id: string;
  label: string;
  /** Material icon name (stop, move_down…). */
  icon?: string | null;
  /** Tooltip. */
  title?: string | null;
  danger?: boolean;
}

export interface TokenUsage {
  promptTokens: number;
  outputTokens: number;
  cachedTokens: number;
  cacheCreationTokens: number;
  totalTokens: number;
  durationMs: number;
  isEstimated: boolean;
  costUsd?: number | null;
  model?: string | null;
  /** Thinking tokens, when the agent counts them apart (OpenCode; already part of outputTokens). */
  reasoningTokens?: number;
  /** Why the model stopped ("end_turn", "tool_use", "max_tokens"…), when known. */
  stopReason?: string | null;
  /** The API requests that made the reply (Claude history). */
  requestIds?: string[];
  /** The permission mode the prompt was sent in (Claude: "auto", "acceptEdits", "plan"…). */
  permissionMode?: string | null;
  /** What each API call of the reply used, in order, when the reply took more than one. */
  apiCalls?: ApiCallUsage[];
}

/** One API call of a reply: its tokens (input without the cache, output, cache read and written). */
export interface ApiCallUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
  requestId?: string | null;
  /** What the call cost, when the agent says (OpenCode). */
  cost?: number | null;
}

export interface ChatAttachment {
  id: string;
  name: string;
  path: string;
  isImage: boolean;
  isAudio: boolean;
  localUri?: string | null;
  size: number;
  url?: string | null;
  durationSeconds?: number;
  mimeType?: string | null;
  /** Base64 data (no data: prefix). Images the webview may show inline. */
  base64?: string | null;
  /** Opened in place by the agent (real path); never uploaded. */
  reference?: boolean;
  /** What the chip is: a file / folder by path, an image, or a selection from the editor. */
  kind?: 'file' | 'folder' | 'image' | 'selection' | null;
  /** Selection chips: 1-based line range and the selected text (sent to the agent with the message). */
  lineStart?: number | null;
  lineEnd?: number | null;
  selectionText?: string | null;
  languageId?: string | null;
}

export interface ChatMessage {
  id: string;
  conversationId: string;
  role: MessageRole;
  content: string;
  thoughtText?: string | null;
  thoughtDurationMs?: number | null;
  toolCalls: ToolCall[];
  isStreaming: boolean;
  tokenUsage?: TokenUsage | null;
  rawContent?: string | null;
  contextSummary?: string | null;
  stepIndex?: number | null;
  attachments: ChatAttachment[];
  createdAt: number;
  modelId?: string | null;
  /**
   * Jarvis: this USER message is news Jarvis' app sent to a Jarvis chat (its `content` is the one-line label
   * "⚡ Jarvis · Build: done"). Render it as the event card (the app's JarvisEventCard), not as a user bubble.
   */
  jarvisEvents?: JarvisEventView[] | null;
  /** A user message: the id its project checkpoint was saved under, when the agent's transcript knows it (Models.kt). */
  checkpointKey?: string | null;
  /** A user message whose `content` the chat shows collapsed (hidden parts removed): the text as it was sent (Models.kt). */
  sentContent?: string | null;
}

/** Jarvis: one piece of news inside a labelled Jarvis message (the app's JarvisEvents.Parsed). */
export interface JarvisEventView {
  /** task_done | task_failed | task_stalled | task_approval | task_question | nudge | autopilot_paused */
  kind: string;
  /** The task's title ("" for mission news: show "Mission"). */
  title: string;
  team: string;
  /** claude | agy | opencode | codex ("" for mission news). */
  agent: string;
  /** The task's chat id ("" for mission news): the card's ↗ opens it while the task is still listed. */
  taskId: string;
  /** What the sub-agent reported (its reply, the error, the question, the action waiting for approval). */
  text: string;
}

export interface Conversation {
  id: string;
  title: string;
  modelId: string;
  createdAt: number;
  updatedAt: number;
  isRunning: boolean;
  notFullyIdle: boolean;
  hasActivity: boolean;
  runStatus: string;
  stepCount: number;
  workspaceUri: string;
  parentConversationId?: string | null;
  subagentRole?: string | null;
  subagentTypeName?: string | null;
  /**
   * Can only be read (a Claude Code subagent's transcript): no sending, fork, archive or rewind; the drawer can still
   * copy its id, rename, export and delete it (delete not while it runs).
   */
  readOnly?: boolean;
  nestingDepth: number;
  agent: AgentKind;
  archived: boolean;
  cloudProjectId?: string | null;
  /** Jarvis: a Jarvis chat (listed under the drawer's Jarvis tab, drawn with the bot icon). */
  isJarvis?: boolean;
  /** Jarvis: leave it out of All and the agent tabs (Settings → Jarvis → "Jarvis chats in the chat list"). */
  jarvisHidden?: boolean;
  /** Group chats: a bot's hidden chat (never listed in the drawer; the group's member menu opens it). */
  groupBot?: boolean;
  /** Crew: the user's DM with a crew bot (not listed in the drawer; the Crew screen opens it; the chat shows its face). */
  crew?: CrewChatTag | null;
}

/** Crew (src/core/crew): the bot a DM belongs to, drawn above its chat. */
export interface CrewChatTag {
  botId: string;
  threadId: string;
  name: string;
  title: string;
  emoji: string;
  color: string;
  /** talk | read | edit | auto | full: what it may do (as it runs now). */
  access: string;
  /** What is only asked of the model, not enforced on its engine (null = all enforced). */
  softNote: string | null;
}

export interface QueuedMessage {
  id: string;
  text: string;
  attachmentCount: number;
  canSendNow: boolean;
  canDelete: boolean;
  isPending: boolean;
}

export type ModelFamily = 'CLAUDE' | 'GEMINI' | 'OTHER';

export interface AiModel {
  id: string;
  /** The agent's own key for the model ("gemini-4-argon-medium"), when it differs from id. */
  key?: string | null;
  displayName: string;
  family: ModelFamily;
  description: string;
  isDefault: boolean;
  baseName: string;
  tier?: string | null;
  /** 0..1 share of quota left, when the agent reports it. */
  quotaRemaining?: number | null;
  quotaText?: string | null;
  /** Grouping label in the model picker (e.g. quota group). */
  group?: string | null;
  /** Antigravity: the hub's family of this model when it groups it by thinking level ("gemini-4-hydrogen"). */
  groupKey?: string | null;
  /** That thinking level's id ("xhigh"); `tier` is its name ("Extra High"). */
  levelKey?: string | null;
  /** Antigravity: the most context a chat with this model may use before it is compacted (tokens; 0 / absent = unknown). */
  contextLimit?: number | null;
}

export interface ArtifactSnapshot {
  name: string;
  absoluteUri: string;
  lastEdited: string;
  summary: string;
  requestFeedback: boolean;
  userFacing: boolean;
}
