// Port of the app's ClaudeTranscript.kt: builds the chat feed of one Claude conversation from stream-json events (live)
// and transcript entries (history), producing the same ChatMessage / ToolCall shapes the Antigravity engine produces.
// Also tracks what the chat controls need: permission mode, model, prompt-cache timing, plan limits.
// Finished turns keep their ChatMessage object between calls (cached per turn version), so the host sends only diffs.
/* eslint-disable @typescript-eslint/no-explicit-any */
import fs from 'node:fs';
import nodePath from 'node:path';
import type { ChatAttachment, ChatMessage, ChoiceQuestionnaire, TokenUsage, ToolActionView, ToolCall, ToolType } from '../../../shared/model';
import { NumberedLines } from '../numberedLines';
import { displayUserText } from '../text';
import { num, str, type UnifiedWindow } from './protocol';

/** A permission prompt (`can_use_tool`) waiting for the user. */
export interface PendingPermission {
  requestId: string;
  toolUseId: string;
  toolName: string;
  input: Record<string, any>;
  suggestions: any[] | null;
  reason: string | null;
  blockedPath: string | null;
}

/** Prompt-cache state for the "cache warm, N min left" indicator. */
export interface CacheInfo {
  anchorMs: number;
  ttlMs: number;
  recacheTokens: number;
  compacted: boolean;
}

interface Usage {
  input_tokens: number;
  output_tokens: number;
  cache_read_input_tokens: number;
  cache_creation_input_tokens: number;
  eph1h: number;
  eph5m: number;
}

function usageOf(u: any): Usage | null {
  if (!u || typeof u !== 'object') return null;
  return {
    input_tokens: num(u.input_tokens),
    output_tokens: num(u.output_tokens),
    cache_read_input_tokens: num(u.cache_read_input_tokens),
    cache_creation_input_tokens: num(u.cache_creation_input_tokens),
    eph1h: num(u.cache_creation?.ephemeral_1h_input_tokens),
    eph5m: num(u.cache_creation?.ephemeral_5m_input_tokens),
  };
}

type Part =
  | { kind: 'thinking'; text: string; streaming: boolean }
  | { kind: 'text'; text: string }
  | { kind: 'tool'; toolUseId: string }
  | { kind: 'error'; title: string; message: string };

interface TurnBase {
  version: number;
  cached: ChatMessage | null;
  cachedVersion: number;
}

interface UserTurn extends TurnBase {
  kind: 'user';
  uuid: string;
  text: string;
  attachments: ChatAttachment[];
  createdAt: number;
  stepIndex: number;
  /** Transcript message right before this prompt; rewinding to it drops this prompt and everything after. */
  parentUuid: string | null;
  /** The prompt as sent, when the chat shows it collapsed ("View full prompt"). */
  sent?: string;
}

interface SummaryTurn extends TurnBase {
  kind: 'summary';
  id: string;
  text: string;
  createdAt: number;
}

interface AssistantTurn extends TurnBase {
  kind: 'assistant';
  id: string;
  parts: Part[];
  partByKey: Map<string, Part>;
  blockCounts: Map<string, number>;
  isStreaming: boolean;
  lastMessageUsage: Usage | null;
  /** The model that wrote this reply, as the API reported it (`assistant.message.model`). */
  model: string | null;
  resultUsage: TokenUsage | null;
  createdAt: number;
  timed: boolean;
  /** History: the first and last row of the reply (its duration when no `result` says it). */
  firstAt: number | null;
  lastAt: number | null;
  /** Why the model stopped its last message, the API requests it made, the mode its prompt was sent in. */
  stopReason: string | null;
  requestIds: Set<string>;
  /** Each API call's usage, by message id (a message's rows repeat its usage: the last one counts). */
  callUsage: Map<string, { u: Usage; requestId: string | null }>;
  permissionMode: string | null;
}

type Turn = UserTurn | SummaryTurn | AssistantTurn;

interface ToolState {
  id: string;
  name: string;
  input: Record<string, any> | null;
  stepIndex: number;
  turn: AssistantTurn;
  status: string;
  output: string;
  progress: string | null;
  exitCode: number | null;
  startedAt: number;
  durationMs: number | null;
  /** Agent/Task: the subagent's id (links the card to its transcript); background = launched with run_in_background. */
  agentId?: string | null;
  background?: boolean;
  /** The report the subagent's hand-back put on the card (kept when the tool result only points to it). */
  handback?: string;
  /** Pictures in the tool's result (an image Read, an MCP screenshot). */
  images: ChatAttachment[];
  /** A Read: the number of its first line, and " (lines a-b)" when only a part of the file was read. */
  firstLine: number | null;
  lineRange: string;
  /** How the background task this call started ended (from its task notification). */
  backgroundResult: string | null;
  /** A Write that made a new file (its result says type "create"). */
  createdFile: boolean;
  /** How the call was allowed (history: permissionDecision). */
  permission: string | null;
}

/** What the bridge knows about a subagent run (from the session list). */
export interface SubagentInfo {
  agentId: string;
  toolUseId: string;
  running: boolean;
  finished: boolean;
}

/** Internal tools that are not interesting to show as cards. */
// ToolSearch shows as a card of its own now (it was hidden: "which tools got loaded" is worth seeing)
const HIDDEN_TOOLS = new Set<string>();
/** The name of the cards made from task notifications, subagent reports and other CLI notes (see addSystemCard). */
export const SYSTEM_TOOL = 'system_notice';
const TOOL_USE_ERROR_TAG = /<\/?tool_use_error>/g;
const NOTIFICATION_HIDDEN = new Set(['summary', 'tool-use-id', 'note']);
const TOOL_USE_ID = /<tool-use-id>([\s\S]*?)<\/tool-use-id>/;
const BASH_EXIT_CODE = /^\s*(?:Error: )?Exit code (-?\d+)/;
const XML_FIELD = /<([a-z][a-z-]*)>([\s\S]*?)<\/\1>/g;
const AGENT_MESSAGE = /<agent-message from="([^"]+)">([\s\S]*?)(?:<\/agent-message>|$)/;
const SUBAGENT_TOKENS = /<subagent_tokens>(\d+)/;
const SUBAGENT_TOOL_USES = /<tool_uses>(\d+)/;
const SUBAGENT_DURATION = /<duration_ms>(\d+)/;
const BACKGROUND_RESULT_HEADER = '── Result when the task ended ──';
const OPEN_STATUSES = new Set(['RUNNING', 'PENDING_APPROVAL', 'AWAITING_CHOICE']);
const CONTEXT_TAG_RE = /<(ide_selection|ide_opened_file|system-reminder)>[\s\S]*?<\/(ide_selection|ide_opened_file|system-reminder)>/g;

const obj = (v: any): Record<string, any> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v : null);
const parseTime = (ts: unknown): number | null => {
  if (typeof ts !== 'string') return null;
  const t = Date.parse(ts);
  return Number.isFinite(t) ? t : null;
};

export class ClaudeTranscript {
  conversationId = '';
  sessionModel: string | null = null;
  permissionMode: string | null = null;
  cacheInfo: CacheInfo | null = null;
  /** Live plan-limit windows from `rate_limit_event` (key → utilization 0..1, resetsAt seconds). A new object per event. */
  rateLimits: Record<string, UnifiedWindow> = {};
  /** Cumulative session cost reported by the last `result`. */
  sessionCostUsd = 0;
  /** True while the chat runs on a custom provider's model: its errors are the provider's, not a Claude sign-in problem. */
  isCustomProvider: () => boolean = () => false;
  /** The last turn failed because the CLI is not signed in. */
  needsLogin = false;

  private turns: Turn[] = [];
  private seenUuids = new Set<string>();
  private tools = new Map<string, ToolState>();
  /** The status of tool call [id] in this chat (undefined = not in it). */
  toolStatus(id: string): string | undefined {
    return this.tools.get(id)?.status;
  }

  /** The background task that runs tool call [toolId]'s command, while it runs. */
  backgroundTaskOf(toolId: string): string | null {
    for (const [task, tool] of this.taskToTool) if (tool === toolId && this.bgTasks.has(task)) return task;
    return null;
  }

  /** The process ended: its background tasks (commands, subagents) ended with it. */
  clearBackgroundTasks() {
    this.flushHeldNotes();
    for (const t of this.tools.values()) {
      if (!t.background || t.status !== 'RUNNING') continue;
      t.status = 'TERMINATED';
      t.progress = null;
      this.touch(t.turn);
    }
    if (!this.bgTasks.size) return;
    for (const id of this.bgTasks) {
      const t = this.tools.get(this.taskToTool.get(id) ?? '');
      if (t) this.touch(t.turn);
    }
    this.bgTasks.clear();
  }

  /**
   * A Bash card's buttons: Claude Code cannot stop one command (a stop ends the reply), so a running one offers
   * "Background" (it keeps running, Claude goes on) and one running in the background offers "Stop".
   */
  private bashActions(t: ToolState): ToolActionView[] {
    if (t.status === 'RUNNING' && !t.background && this.isTurnActive)
      return [{ id: 'background', label: 'Background', icon: 'move_down', title: 'Move this command to the background: it keeps running and Claude goes on' }];
    if (this.backgroundTaskOf(t.id)) return [{ id: 'stopTask', label: 'Stop', icon: 'stop', title: 'Stop this background command', danger: true }];
    return [];
  }
  private pending = new Map<string, PendingPermission>();
  private taskToTool = new Map<string, string>();
  /** Background tasks of the running process (background_tasks_changed); its commands' cards offer Stop. */
  private bgTasks = new Set<string>();
  /** Tasks whose end already has its system card (the live event and a `<task-notification>` row both may tell it). */
  private notifiedTasks = new Set<string>();
  /** Agent card id → its live task notification, shown once the subagent's report is in (as the history orders them). */
  private heldNotes = new Map<string, string>();

  /** Shows the held task notification of the Agent card [toolId] (all of them without one). */
  private flushHeldNotes(toolId?: string) {
    for (const [id, xml] of [...this.heldNotes]) {
      if (toolId != null && id !== toolId) continue;
      this.heldNotes.delete(id);
      this.onTaskNotificationMessage(xml);
    }
  }
  private activeTurn: AssistantTurn | null = null;
  private currentStreamMessageId: string | null = null;
  private stepCounter = 0;
  private afterCompactBoundary = false;
  private lastEventUuid: string | null = null;
  private lastResultCost = 0;
  /** The permission mode of the latest prompt (history rows carry it), for the reply's details. */
  private promptMode: string | null = null;
  /**
   * A turn just ended with a `result` and no prompt came since: a reply the CLI starts on its own continues it. Any
   * new turn after it (a prompt, a synthetic message of a model switch, an error card) ends this.
   */
  private resumable = false;
  /**
   * The Skill call whose result was the last tool result: the instructions the CLI writes right after it (live rows
   * don't name their tool) belong to its card. Cleared by the next assistant row and once used.
   */
  private skillResult: ToolState | null = null;
  /** subagent id → its Agent tool card (from the launch result, a task notification or the bridge's list). */
  private agentToTool = new Map<string, string>();
  /** The bridge's subagent list for this chat, by tool use id. */
  private subagentsByTool = new Map<string, SubagentInfo>();
  /** Show sidechain entries: this transcript is a subagent's own (every line is `isSidechain: true`). */
  acceptSidechain = false;
  /** The session the subagent conversations belong to ("<session>:agent-<id>"); the chat itself by default. */
  rootSessionId: string | null = null;

  reset(convId: string) {
    this.conversationId = convId;
    this.turns = [];
    this.seenUuids.clear();
    this.tools.clear();
    this.pending.clear();
    this.taskToTool.clear();
    this.bgTasks.clear();
    this.notifiedTasks.clear();
    this.heldNotes.clear();
    this.activeTurn = null;
    this.resumable = false;
    this.skillResult = null;
    this.promptMode = null;
    this.currentStreamMessageId = null;
    this.stepCounter = 0;
    this.afterCompactBoundary = false;
    this.lastEventUuid = null;
    this.lastResultCost = 0;
    this.agentToTool.clear();
    for (const [toolId, a] of this.subagentsByTool) this.agentToTool.set(a.agentId, toolId);
    this.sessionModel = null;
    this.permissionMode = null;
    this.cacheInfo = null;
    this.rateLimits = {};
    this.sessionCostUsd = 0;
    this.needsLogin = false;
  }

  get isTurnActive(): boolean {
    return this.activeTurn?.isStreaming === true;
  }

  pendingFor(toolUseId: string): PendingPermission | undefined {
    return this.pending.get(toolUseId);
  }

  pendingList(): PendingPermission[] {
    return [...this.pending.values()];
  }

  hasPending(): boolean {
    return this.pending.size > 0;
  }

  get isEmpty(): boolean {
    return this.turns.length === 0;
  }

  userTurnCount(): number {
    return this.turns.filter((t) => t.kind === 'user').length;
  }

  /** uuid of the transcript message right before the prompt with [userUuid] (null for the first prompt). */
  parentOfUser(userUuid: string): string | null {
    const t = this.turns.find((x): x is UserTurn => x.kind === 'user' && x.uuid === userUuid);
    return t?.parentUuid ?? null;
  }

  /** The prompt text of the user message with [userUuid]. */
  userText(userUuid: string): string | null {
    const t = this.turns.find((x): x is UserTurn => x.kind === 'user' && x.uuid === userUuid);
    return t?.text ?? null;
  }

  /** The attachments of the user message with [userUuid] (inline images, files sent by path). */
  userAttachments(userUuid: string): ChatAttachment[] {
    const t = this.turns.find((x): x is UserTurn => x.kind === 'user' && x.uuid === userUuid);
    return t?.attachments ?? [];
  }

  /** The last user prompt before the assistant message [assistantMessageId]. */
  userBefore(assistantMessageId: string): string | null {
    const idx = this.turns.findIndex((t) => t.kind === 'assistant' && t.id === assistantMessageId);
    if (idx < 0) return null;
    for (let i = idx - 1; i >= 0; i--) {
      const t = this.turns[i];
      if (t.kind === 'user') return t.uuid;
    }
    return null;
  }

  /**
   * The bridge's subagent runs of this chat: links Agent cards to their transcripts and tells which background runs are
   * still working (a chat loaded from history has no live task events).
   */
  setSubagents(list: SubagentInfo[]) {
    const next = new Map(list.filter((a) => a.toolUseId).map((a) => [a.toolUseId, a]));
    for (const [toolId, a] of next) {
      const prev = this.subagentsByTool.get(toolId);
      this.agentToTool.set(a.agentId, toolId);
      const tool = this.tools.get(toolId);
      if (!tool) continue;
      let changed = !prev || prev.running !== a.running || prev.finished !== a.finished || tool.agentId !== a.agentId;
      tool.agentId = a.agentId;
      // a background run that ended while nobody watched the stream
      if (tool.background && tool.status === 'RUNNING' && !a.running && !this.isTurnActive) {
        tool.status = a.finished ? 'SUCCESS' : 'TERMINATED';
        tool.progress = null;
        changed = true;
      } else if (tool.background && tool.status === 'TERMINATED' && a.running && !tool.output.trim()) {
        // ended at load time for lack of news, but it still works (another process runs it)
        tool.status = 'RUNNING';
        tool.progress = 'Running in the background';
        changed = true;
      }
      if (changed) this.touch(tool.turn);
    }
    this.subagentsByTool = next;
  }

  /** The conversation id of a subagent run of this chat. */
  subagentConversationId(agentId: string): string {
    return `${this.rootSessionId ?? this.conversationId}:agent-${agentId}`;
  }

  // ------------------------------------------------------------------ local actions

  /** Shows the user's message immediately; the CLI's replay with the same uuid is ignored later. */
  addLocalUserMessage(uuid: string, text: string, attachments: ChatAttachment[], sent?: string) {
    this.addUserTurn(uuid, text, attachments, Date.now(), this.lastEventUuid, sent);
    this.beginAssistantTurn();
    this.needsLogin = false;
  }

  /** A prompt the extension answered itself (`/usage`, `/context`…): shown with its reply, never sent to Claude. */
  addLocalExchange(uuid: string, prompt: string, reply: string) {
    // a reply Claude is writing keeps streaming into its own turn
    const running = this.activeTurn;
    this.addUserTurn(uuid, prompt, [], Date.now(), this.lastEventUuid);
    const turn = this.beginAssistantTurn();
    turn.parts.push({ kind: 'text', text: reply });
    turn.isStreaming = false;
    this.activeTurn = running;
    this.touch(turn);
  }

  markPermissionAnswered(toolUseId: string, newStatus: string, output?: string | null) {
    this.pending.delete(toolUseId);
    const tool = this.tools.get(toolUseId);
    if (tool) {
      tool.status = newStatus;
      if (output != null) tool.output = output;
      this.touch(tool.turn);
    }
  }

  addError(title: string, message: string) {
    const turn = this.activeTurn ?? this.beginAssistantTurn();
    turn.parts.push({ kind: 'error', title, message });
    turn.isStreaming = false;
    this.touch(turn);
  }

  /** The turn is over without a `result` (process exited, interrupted while disconnected…). */
  endTurn() {
    if (this.activeTurn) {
      this.activeTurn.isStreaming = false;
      this.touch(this.activeTurn);
    }
    this.pending.clear();
  }

  // ------------------------------------------------------------------ incoming events

  /** Applies one stream-json line (live). Returns the event type for the caller's bookkeeping. */
  applyLive(data: any): string {
    const type = str(data?.type);
    if (!type) return '';
    switch (type) {
      case 'stream_event':
        this.onStreamEvent(data);
        break;
      case 'assistant':
        // the CLI marks a refused sign-in on the message itself ("Not logged in · Please run /login", "Failed to
        // authenticate: OAuth session expired and could not be refreshed"); a provider's rejected key is not a Claude
        // sign-in problem
        if (data.error === 'authentication_failed' && !this.isCustomProvider()) this.needsLogin = true;
        if (obj(data.message)) this.onAssistant(data);
        break;
      case 'user':
        if (obj(data.message)) this.onUser(data, true);
        break;
      case 'result':
        this.onResult(data);
        break;
      case 'system':
        this.onSystem(data);
        break;
      case 'control_request':
        this.onControlRequest(data);
        break;
      case 'control_cancel_request': {
        const id = str(data.request_id);
        for (const [k, p] of this.pending) {
          if (p.requestId === id) {
            this.markPermissionAnswered(k, 'RUNNING');
            break;
          }
        }
        break;
      }
      case 'rate_limit_event':
        this.onRateLimit(data);
        break;
    }
    return type;
  }

  /** Applies one transcript entry from `/history`. */
  applyHistory(entry: any) {
    switch (str(entry?.type)) {
      case 'assistant':
        if (obj(entry.message)) this.onAssistant(entry);
        break;
      case 'user':
        if (obj(entry.message)) this.onUser(entry, false);
        break;
      case 'system':
        if (entry.subtype === 'local_command' && typeof entry.content === 'string') this.addLocalCommandOutput(entry.content);
        else if (entry.subtype === 'compact_boundary') {
          this.afterCompactBoundary = true;
          if (this.cacheInfo) this.cacheInfo = { ...this.cacheInfo, compacted: true };
        }
        break;
    }
    if (typeof entry?.uuid === 'string') this.lastEventUuid = entry.uuid;
  }

  /** History is complete: nothing is streaming. */
  finishHistory() {
    for (const t of this.turns) {
      if (t.kind === 'assistant' && t.isStreaming) {
        t.isStreaming = false;
        this.touch(t);
      }
    }
    for (const tool of this.tools.values()) {
      if (!OPEN_STATUSES.has(tool.status)) continue;
      const sub = this.subagentsByTool.get(tool.id);
      // a background subagent keeps working after its turn (another process may still run it)
      if (tool.background && sub?.running) continue;
      tool.status = tool.background && sub?.finished ? 'SUCCESS' : 'TERMINATED';
      tool.progress = null;
      this.touch(tool.turn);
    }
    this.activeTurn = null;
  }

  private onStreamEvent(e: any) {
    if (e.parent_tool_use_id != null && !this.acceptSidechain) return;
    const ev = obj(e.event);
    if (!ev) return;
    switch (ev.type) {
      case 'message_start': {
        this.currentStreamMessageId = typeof ev.message?.id === 'string' ? ev.message.id : null;
        this.skillResult = null;
        const u = usageOf(ev.message?.usage);
        if (u) this.recordCache(u, Date.now());
        const turn = this.activeTurn ?? this.resumeOrBeginTurn();
        turn.isStreaming = true;
        this.touch(turn);
        break;
      }
      case 'content_block_start': {
        const turn = this.activeTurn ?? this.resumeOrBeginTurn();
        if (typeof ev.index !== 'number') return;
        const key = this.blockKey(this.currentStreamMessageId, ev.index);
        if (turn.partByKey.has(key)) return;
        const block = obj(ev.content_block);
        if (!block) return;
        let part: Part;
        if (block.type === 'thinking') part = { kind: 'thinking', text: '', streaming: true };
        else if (block.type === 'text') part = { kind: 'text', text: str(block.text) };
        else if (block.type === 'tool_use') {
          const id = str(block.id);
          if (!id) return;
          this.ensureTool(id, str(block.name) || 'tool', obj(block.input), turn);
          part = { kind: 'tool', toolUseId: id };
        } else return;
        turn.partByKey.set(key, part);
        if (part.kind !== 'tool' || !turn.parts.some((p) => p.kind === 'tool' && p.toolUseId === part.toolUseId)) turn.parts.push(part);
        this.touch(turn);
        break;
      }
      case 'content_block_delta': {
        const turn = this.activeTurn;
        if (!turn || typeof ev.index !== 'number') return;
        const part = turn.partByKey.get(this.blockKey(this.currentStreamMessageId, ev.index));
        const delta = obj(ev.delta);
        if (!part || !delta) return;
        if (part.kind === 'text' && delta.type === 'text_delta') part.text += str(delta.text);
        else if (part.kind === 'thinking' && delta.type === 'thinking_delta') part.text += str(delta.thinking);
        else return;
        this.touch(turn);
        break;
      }
      case 'content_block_stop': {
        const turn = this.activeTurn;
        if (!turn || typeof ev.index !== 'number') return;
        const part = turn.partByKey.get(this.blockKey(this.currentStreamMessageId, ev.index));
        if (part?.kind === 'thinking' && part.streaming) {
          part.streaming = false;
          this.touch(turn);
        }
        break;
      }
    }
  }

  private onAssistant(e: any) {
    if (!this.acceptSidechain && (e.parent_tool_use_id != null || e.isSidechain === true)) return;
    const uuid = typeof e.uuid === 'string' ? e.uuid : null;
    // events re-emitted after /compact carry the uuids we already showed
    if (uuid) {
      if (this.seenUuids.has(uuid)) return;
      this.seenUuids.add(uuid);
      this.lastEventUuid = uuid;
    }
    this.skillResult = null;
    const message = e.message;
    const synthetic = message.model === '<synthetic>';
    // a synthetic message outside a turn (e.g. output of a live model switch) is complete on arrival
    let turn = this.activeTurn;
    if (!turn) {
      turn = synthetic ? this.beginAssistantTurn() : this.resumeOrBeginTurn();
      if (synthetic) {
        turn.isStreaming = false;
        this.activeTurn = null;
      }
    }
    const ts = parseTime(e.timestamp);
    // history: when the reply ran, why it stopped, which API requests made it
    if (ts != null) {
      if (turn.firstAt == null) turn.firstAt = ts;
      turn.lastAt = ts;
    }
    if (typeof message.stop_reason === 'string') turn.stopReason = message.stop_reason;
    // (history rows name the API request "requestId", the live stream "request_id")
    const requestId = str(e.requestId) || str(e.request_id) || null;
    if (requestId) turn.requestIds.add(requestId);
    if (!synthetic && typeof message.model === 'string') {
      this.sessionModel = message.model;
      turn.model = message.model;
    }
    if (ts != null && !turn.timed) {
      turn.createdAt = ts;
      turn.timed = true;
    }
    const msgId = str(message.id) || uuid || 'msg';
    const u = usageOf(message.usage);
    if (u && !synthetic) {
      turn.lastMessageUsage = u;
      turn.callUsage.set(msgId, { u, requestId: requestId ?? turn.callUsage.get(msgId)?.requestId ?? null });
      // history: no message_start events, so the cache timer comes from the stored timestamps
      if (ts != null) this.recordCache(u, ts);
    }
    for (const block of Array.isArray(message.content) ? message.content : []) {
      if (!obj(block)) continue;
      const index = turn.blockCounts.get(msgId) ?? 0;
      turn.blockCounts.set(msgId, index + 1);
      const key = this.blockKey(msgId, index);
      const existing = turn.partByKey.get(key);
      if (block.type === 'thinking') {
        const text = str(block.thinking);
        let part = existing?.kind === 'thinking' ? existing : null;
        if (!part) {
          part = { kind: 'thinking', text: '', streaming: false };
          turn.partByKey.set(key, part);
          turn.parts.push(part);
        }
        if (text) part.text = text;
        part.streaming = false;
      } else if (block.type === 'text') {
        let part = existing?.kind === 'text' ? existing : null;
        if (!part) {
          part = { kind: 'text', text: '' };
          turn.partByKey.set(key, part);
          turn.parts.push(part);
        }
        part.text = str(block.text);
      } else if (block.type === 'tool_use') {
        const id = str(block.id);
        if (!id) continue;
        const t = this.ensureTool(id, str(block.name) || 'tool', obj(block.input), turn);
        // history: the call started when its row was written (its duration ends at its result's row)
        if (t.status === 'RUNNING' && ts != null) t.startedAt = ts;
        if (!existing && !turn.parts.some((p) => p.kind === 'tool' && p.toolUseId === id)) {
          const part: Part = { kind: 'tool', toolUseId: id };
          turn.partByKey.set(key, part);
          turn.parts.push(part);
        }
      }
    }
    this.touch(turn);
  }

  private onUser(e: any, live: boolean) {
    if (!this.acceptSidechain && (e.parent_tool_use_id != null || e.isSidechain === true)) return;
    const uuid = typeof e.uuid === 'string' ? e.uuid : null;
    if (uuid && this.seenUuids.has(uuid)) return;
    if (uuid) this.seenUuids.add(uuid);
    const content = e.message.content;
    if (content == null) return;
    // transcripts flag the compaction summary; the live stream sends it as a synthetic message after the boundary
    if (e.isCompactSummary === true || (e.isSynthetic === true && this.afterCompactBoundary)) {
      this.afterCompactBoundary = false;
      const text = contentText(content).trim();
      if (text) {
        // the card sits where the compaction happened: the reply so far ends above it, and whatever Claude writes
        // next (an auto-compaction continues the same turn) starts a new message below it
        const running = this.activeTurn;
        const wasStreaming = running?.isStreaming === true;
        if (running) {
          running.isStreaming = false;
          if (!running.parts.length) this.turns.splice(this.turns.indexOf(running), 1);
          else this.touch(running);
          this.activeTurn = null;
        }
        const at = parseTime(e.timestamp) ?? Date.now();
        this.turns.push({ kind: 'summary', id: `summary_${uuid ?? this.turns.length}`, text, createdAt: at, version: 0, cached: null, cachedVersion: -1 });
        if (live && wasStreaming) this.beginAssistantTurn();
      }
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    const origin = obj(e.origin);
    // a subagent's final report (SubagentHandback) goes on its Agent card, and shows as a system card where it came
    if (origin?.kind === 'peer') {
      const text = contentText(content).trim();
      const report = origin.handback === true ? this.onHandback(origin, text) : '';
      const m = AGENT_MESSAGE.exec(text);
      if (m || report) {
        const [title, body] = m ? systemCardText(text) : [`Subagent report · ${str(origin.from) || str(origin.senderTaskId)}`, report];
        this.addSystemCard(title, report || body);
      }
      // its task notification (held until now, see onSystem) follows the report
      const reportTool = this.agentToTool.get(str(origin.from) || str(origin.senderTaskId));
      if (reportTool) this.flushHeldNotes(reportTool);
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    let blocks: any[];
    if (typeof content === 'string') blocks = [{ type: 'text', text: content }];
    else if (Array.isArray(content)) blocks = content.filter((b) => obj(b) && typeof b.type === 'string');
    else return;

    const toolResults = blocks.filter((b) => b.type === 'tool_result');
    if (toolResults.length) {
      const structured = e.tool_use_result ?? e.toolUseResult;
      const at = parseTime(e.timestamp);
      const permission = toolResults.length === 1 ? obj(e.permissionDecision) : null;
      for (const r of toolResults) this.applyToolResult(r, toolResults.length === 1 ? structured : null, at, permission);
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    const joined = blocks
      .filter((b) => b.type === 'text' && typeof b.text === 'string')
      .map((b) => b.text as string)
      .join('\n')
      .trim();
    // rows the CLI writes itself: history marks them isMeta, the live stream isSynthetic (the CLI sets it for
    // exactly those rows, replays of queued ones included). They are never a prompt of the user.
    const cliRow = e.isMeta === true || e.isSynthetic === true;
    // a background task ended (a subagent, a background command): a system card in the current (or last) reply, and
    // its outcome on the card that started it (the notification itself is not the user's message)
    if (origin?.kind === 'task-notification' || joined.startsWith('<task-notification>')) {
      this.onTaskNotificationMessage(joined);
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    // a subagent's report delivered as a user row: a system card too, not the user's bubble (a report can come as a
    // meta row under a header line: "Another Claude session sent a message:")
    if (joined.startsWith('<agent-message ') || (cliRow && joined.startsWith('<agent-message ', joined.indexOf('\n') + 1))) {
      this.addNotificationCard(joined);
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    if (joined.startsWith('[Request interrupted by user')) {
      this.addNotice('Interrupted by user');
      this.endTurn();
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    if (joined.includes('<local-command-stdout>') || joined.includes('<local-command-stderr>')) {
      this.addLocalCommandOutput(joined);
      if (uuid) this.lastEventUuid = uuid;
      return;
    }
    if (joined.startsWith('<local-command-caveat>')) return;
    if (cliRow) {
      this.addCliText(joined, str(e.sourceToolUseID) || null);
      if (uuid) this.lastEventUuid = uuid;
      return;
    }

    const id = uuid ?? `u_${this.turns.length}`;
    // files sent by path are listed in an <attached-files> block: show them as attachments, not text
    const { text: promptText, cards } = displayUserText(joined, id);
    const displayText = commandDisplay(promptText) ?? promptText.replace(CONTEXT_TAG_RE, '').trim();
    const attachments = [...blocks.map((b, i) => toAttachment(b, id, i)).filter((a): a is ChatAttachment => a != null), ...cards.map(withKind)];
    if (!displayText && !attachments.length) return;
    const createdAt = parseTime(e.timestamp) ?? Date.now();
    // a message sent while Claude was replying arrives inside that turn (at a tool boundary): the reply so far
    // stops streaming and continues in a new turn below the message
    if (live && this.activeTurn) {
      this.activeTurn.isStreaming = false;
      this.touch(this.activeTurn);
    }
    if (typeof e.permissionMode === 'string') this.promptMode = e.permissionMode;
    this.addUserTurn(id, displayText, attachments, createdAt, (typeof e.parentUuid === 'string' ? e.parentUuid : null) ?? this.lastEventUuid, joined);
    this.lastEventUuid = id;
    if (live) this.beginAssistantTurn();
    else this.activeTurn = null;
  }

  private onResult(r: any) {
    const turn = this.activeTurn;
    const total = num(r.total_cost_usd);
    const turnCost = total - this.lastResultCost > 0 ? total - this.lastResultCost : null;
    if (total > 0) {
      this.lastResultCost = total;
      this.sessionCostUsd = total;
    }
    if (turn) {
      turn.isStreaming = false;
      const u = usageOf(r.usage);
      const tu = u ? toTokenUsage(u, num(r.duration_ms), turnCost) : null;
      // a reply continued after its first result (see resumeOrBeginTurn) adds its own result to the turn's
      if (tu) turn.resultUsage = turn.resultUsage ? plusUsage(turn.resultUsage, tu) : tu;
      const interrupted = typeof r.terminal_reason === 'string' && r.terminal_reason.startsWith('aborted');
      if (r.is_error === true && !interrupted) {
        const errors: string[] = Array.isArray(r.errors) ? r.errors.map(String) : [];
        const msg = errors.join('\n').trim() || str(r.result).trim() || str(r.subtype);
        const custom = this.isCustomProvider();
        // a provider's rejected key is not a Claude sign-in problem
        // "authenticat": "authentication_error" and "Failed to authenticate: OAuth session expired…"
        if (!custom && /\/login|not logged in|authenticat|OAuth/i.test(msg)) this.needsLogin = true;
        // the CLI also writes the same text as a message of its own: show it once
        const last = turn.parts[turn.parts.length - 1];
        if (last?.kind === 'text' && last.text.trim() === msg.trim()) turn.parts.pop();
        turn.parts.push({ kind: 'error', title: custom ? providerErrorTitle(msg) : errorTitle(str(r.subtype), msg), message: msg });
      }
      this.touch(turn);
    }
    this.pending.clear();
    // tools that never got a result in this turn are no longer running; a background subagent got its launch result
    // and keeps working after the turn (its task notification / hand-back ends it, or the process' exit)
    for (const t of this.tools.values()) if (t.turn === turn && OPEN_STATUSES.has(t.status) && !(t.background && t.status === 'RUNNING')) t.status = 'TERMINATED';
    this.activeTurn = null;
    // a result without a reply (the CLI took in a subagent's report or a task notification and said nothing) leaves
    // the last reply open to continue
    if (turn) this.resumable = true;
  }

  /**
   * The turn for a reply that starts while none is open. The CLI answers a background task's notification (or a
   * subagent's report) on its own after the turn's `result`: that reply continues the last turn, as the history shows
   * it, instead of opening a new one with a footer of its own.
   */
  private resumeOrBeginTurn(): AssistantTurn {
    const last = this.turns[this.turns.length - 1];
    if (this.resumable && last?.kind === 'assistant') {
      this.resumable = false;
      last.isStreaming = true;
      this.activeTurn = last;
      return last;
    }
    return this.beginAssistantTurn();
  }

  private onSystem(s: any) {
    switch (s.subtype) {
      case 'init':
        this.sessionModel = typeof s.model === 'string' ? s.model : this.sessionModel;
        this.permissionMode = typeof s.permissionMode === 'string' ? s.permissionMode : this.permissionMode;
        break;
      case 'status':
        if (typeof s.permissionMode === 'string') this.permissionMode = s.permissionMode;
        break;
      case 'compact_boundary':
        this.afterCompactBoundary = true;
        this.cacheInfo = this.cacheInfo ? { ...this.cacheInfo, compacted: true } : { anchorMs: Date.now(), ttlMs: 0, recacheTokens: 0, compacted: true };
        break;
      case 'permission_denied': {
        const text = str(s.message).split(' IMPORTANT:')[0].trim();
        if (text) this.addNotice(text);
        break;
      }
      case 'task_started': {
        const toolId = str(s.tool_use_id);
        if (!toolId) return;
        if (typeof s.task_id === 'string') {
          this.taskToTool.set(s.task_id, toolId);
          if (!this.agentToTool.has(s.task_id)) this.agentToTool.set(s.task_id, toolId);
        }
        const t = this.tools.get(toolId);
        if (t) {
          t.progress = `Running: ${str(s.description)}`.replace(/[:\s]+$/, '');
          this.touch(t.turn);
        }
        break;
      }
      case 'background_tasks_changed': {
        // the process's current background tasks (a command moved there, run_in_background, background agents)
        const tasks: any[] = Array.isArray(s.tasks) ? s.tasks : [];
        const next = new Set(tasks.filter((t) => typeof t?.task_id === 'string' && !/^(completed|failed|killed|stopped)$/i.test(str(t.status))).map((t) => t.task_id as string));
        for (const id of new Set([...this.bgTasks, ...next])) {
          const t = this.tools.get(this.taskToTool.get(id) ?? '');
          if (t) this.touch(t.turn);
        }
        this.bgTasks = next;
        break;
      }
      case 'task_notification': {
        if (typeof s.task_id === 'string') this.bgTasks.delete(s.task_id);
        const toolId = str(s.tool_use_id) || (typeof s.task_id === 'string' ? this.taskToTool.get(s.task_id) : undefined);
        const t = toolId ? this.tools.get(toolId) : undefined;
        // a task that outlived its call ended (a background command or subagent: its call already has its result).
        // The live stream has no `<task-notification>` row for it (the history does): the same system card and end
        // state come from this event's fields
        if (!t) break;
        if (t.background || t.status !== 'RUNNING') {
          if (!str(s.status)) break;
          let ev: Record<string, any> = s;
          // a background subagent's event only says its report comes as a message; the history's row says
          // `Agent "<description>" finished` and comes after that report: so does this card (held until the report)
          if ((t.name === 'Agent' || t.name === 'Task') && /^This agent's report was delivered/.test(str(s.summary))) {
            const d = str(t.input?.description).trim();
            ev = { ...s, summary: d ? `Agent "${d}" finished` : 'Agent finished' };
            if (!t.handback) {
              this.finishBackgroundTool(t, str(s.status).toLowerCase(), '');
              this.touch(t.turn);
              this.heldNotes.set(t.id, taskNotificationXml(ev));
              break;
            }
          }
          this.onTaskNotificationMessage(taskNotificationXml(ev));
          break;
        }
        // a foreground task (a subagent inside the turn): its card's progress line
        const status = str(s.status);
        t.progress = [status ? status.charAt(0).toUpperCase() + status.slice(1) : null, typeof s.summary === 'string' ? s.summary : null].filter(Boolean).join(': ');
        this.touch(t.turn);
        break;
      }
    }
  }

  private onRateLimit(data: any) {
    const windows = obj(obj(data.rate_limit_info)?.unifiedWindows);
    if (!windows) return;
    const out: Record<string, UnifiedWindow> = {};
    for (const [k, v] of Object.entries(windows)) {
      const o = obj(v);
      if (!o) continue;
      out[k] = { utilization: num(o.utilization), resetsAt: o.resetsAt == null ? null : num(o.resetsAt) };
    }
    this.rateLimits = out;
  }

  private onControlRequest(c: any) {
    const req = obj(c.request);
    if (!req || req.subtype !== 'can_use_tool') return;
    const toolUseId = str(req.tool_use_id);
    if (!toolUseId) return;
    const toolName = str(req.tool_name) || 'tool';
    const input = obj(req.input) ?? {};
    const turn = this.activeTurn ?? this.beginAssistantTurn();
    const tool = this.ensureTool(toolUseId, toolName, input, turn);
    if (!tool.turn.parts.some((p) => p.kind === 'tool' && p.toolUseId === toolUseId)) tool.turn.parts.push({ kind: 'tool', toolUseId });
    tool.input = input;
    tool.status = toolName === 'AskUserQuestion' ? 'AWAITING_CHOICE' : 'PENDING_APPROVAL';
    this.pending.set(toolUseId, {
      requestId: str(c.request_id),
      toolUseId,
      toolName,
      input,
      suggestions: Array.isArray(req.permission_suggestions) ? req.permission_suggestions : null,
      reason: (typeof req.decision_reason === 'string' ? req.decision_reason : null) ?? (typeof req.description === 'string' ? req.description : null),
      blockedPath: typeof req.blocked_path === 'string' ? req.blocked_path : null,
    });
    this.touch(tool.turn);
  }

  // ------------------------------------------------------------------ helpers

  private recordCache(u: Usage, atMs: number) {
    const cached = u.cache_read_input_tokens + u.cache_creation_input_tokens;
    if (cached <= 0) return;
    const ttl = u.eph1h > 0 ? 3_600_000 : u.eph5m > 0 ? 300_000 : this.cacheInfo && this.cacheInfo.ttlMs > 0 ? this.cacheInfo.ttlMs : 300_000;
    this.cacheInfo = { anchorMs: atMs, ttlMs: ttl, recacheTokens: u.input_tokens + u.cache_read_input_tokens + u.cache_creation_input_tokens, compacted: false };
  }

  private beginAssistantTurn(): AssistantTurn {
    let lastUser: UserTurn | null = null;
    for (let i = this.turns.length - 1; i >= 0; i--) {
      const t = this.turns[i];
      if (t.kind === 'user') {
        lastUser = t;
        break;
      }
    }
    const base = `claude_asst_${lastUser?.uuid ?? 'start'}`;
    let id = base;
    let n = 1;
    while (this.turns.some((t) => t.kind === 'assistant' && t.id === id)) id = `${base}_${n++}`;
    const turn: AssistantTurn = {
      kind: 'assistant',
      id,
      parts: [],
      partByKey: new Map(),
      blockCounts: new Map(),
      isStreaming: true,
      lastMessageUsage: null,
      model: null,
      resultUsage: null,
      createdAt: Date.now(),
      timed: false,
      firstAt: null,
      lastAt: null,
      stopReason: null,
      requestIds: new Set(),
      callUsage: new Map(),
      permissionMode: this.promptMode,
      version: 0,
      cached: null,
      cachedVersion: -1,
    };
    this.turns.push(turn);
    this.activeTurn = turn;
    // the turn that ended with a `result` is no longer the last one (see resumable)
    this.resumable = false;
    return turn;
  }

  private addUserTurn(uuid: string, text: string, attachments: ChatAttachment[], createdAt: number, parentUuid: string | null, sent?: string) {
    this.resumable = false;
    this.seenUuids.add(uuid);
    this.turns.push({ kind: 'user', uuid, text, attachments, createdAt, stepIndex: this.stepCounter++, parentUuid, version: 0, cached: null, cachedVersion: -1, ...(sent && sent.trim() !== text.trim() ? { sent } : {}) });
  }

  private ensureTool(id: string, name: string, input: Record<string, any> | null, turn: AssistantTurn): ToolState {
    const existing = this.tools.get(id);
    if (existing) {
      if (input && Object.keys(input).length) existing.input = input;
      if (name.trim()) existing.name = name;
      return existing;
    }
    const t = newToolState(id, name, input, this.stepCounter++, turn);
    this.tools.set(id, t);
    return t;
  }

  private applyToolResult(r: any, structured: any, at: number | null = null, permission: Record<string, any> | null = null) {
    const id = str(r.tool_use_id);
    const tool = id ? this.tools.get(id) : undefined;
    if (!tool) return;
    const readPath = tool.name === 'Read' ? str(tool.input?.file_path) || null : null;
    // pictures in the result are shown on the card: no "[image]" line for them in the text
    tool.images = resultImages(r.content, id, readPath);
    // a picture the history left out: the read file is on this machine, shown from there
    if (!tool.images.length && readPath) tool.images = localImage(readPath, id);
    // a loaded skill's instructions come in the next row (see skillResult)
    this.skillResult = tool.name === 'Skill' ? tool : null;
    const text = contentText(r.content, !tool.images.length).replace(TOOL_USE_ERROR_TAG, '');
    const isError = r.is_error === true;
    const st = obj(structured);
    tool.createdFile = tool.name === 'Write' && !isError && st?.type === 'create';
    // a call your mode or settings simply allowed says nothing new on every card: only the other answers show
    if (permission && !isRoutinePermission(permission)) tool.permission = permissionText(permission);
    if (tool.name === 'Agent' || tool.name === 'Task') {
      const agentId = str(st?.agentId) || /\bagentId:\s*([\w-]+)/.exec(text)?.[1] || this.subagentsByTool.get(id)?.agentId || '';
      if (agentId) {
        tool.agentId = agentId;
        this.agentToTool.set(agentId, id);
      }
      // run_in_background: the result only says it started; the report comes later (hand-back / task notification)
      if (!isError && (st?.isAsync === true || st?.status === 'async_launched' || text.startsWith('Async agent launched'))) {
        tool.background = true;
        tool.status = 'RUNNING';
        tool.progress = 'Running in the background';
        tool.output = '';
        tool.exitCode = null;
        this.pending.delete(id);
        this.touch(tool.turn);
        return;
      }
    }
    tool.output = toolOutput(tool, text, structured);
    if (tool.name === 'Read' && !isError && !tool.images.length) readLines(tool, st);
    tool.progress = null;
    tool.status = !isError ? 'SUCCESS' : /rejected|denied|doesn't want to proceed/i.test(text) ? 'REJECTED' : 'FAILED';
    // only a shell command has an exit code (the one its result names); other tools get no badge
    if (tool.name !== 'Bash' || tool.status === 'REJECTED') tool.exitCode = null;
    else if (!isError) tool.exitCode = 0;
    else {
      const code = Number(BASH_EXIT_CODE.exec(text)?.[1]);
      tool.exitCode = Number.isInteger(code) ? code : 1;
    }
    // history: from the call's row to its result's row; live rows have no timestamp
    const took = (at ?? Date.now()) - tool.startedAt;
    tool.durationMs = took >= 0 ? took : null;
    const lastAt = Math.max(tool.turn.lastAt ?? 0, at ?? 0);
    tool.turn.lastAt = lastAt > 0 ? lastAt : null;
    this.pending.delete(id);
    this.touch(tool.turn);
  }

  private addNotice(text: string) {
    const last = this.turns[this.turns.length - 1];
    let turn = this.activeTurn ?? (last?.kind === 'assistant' ? last : null);
    if (!turn) {
      turn = this.beginAssistantTurn();
      turn.isStreaming = false;
    }
    turn.parts.push({ kind: 'text', text: `_${text}_` });
    this.touch(turn);
  }

  /**
   * A system card ([SYSTEM_TOOL], toolType SYSTEM_NOTIFICATION) in the current (or last) reply: a task notification,
   * a subagent's report, another note the CLI wrote. The command is its [title], the output its [body].
   */
  private addSystemCard(title: string, body: string) {
    const last = this.turns[this.turns.length - 1];
    let turn = this.activeTurn ?? (last?.kind === 'assistant' ? last : null);
    if (!turn) {
      turn = this.beginAssistantTurn();
      turn.isStreaming = false;
    }
    const id = `sys_${turn.parts.length}_${this.stepCounter}`;
    const tool = newToolState(id, SYSTEM_TOOL, { description: title }, this.stepCounter++, turn);
    tool.status = 'SUCCESS';
    tool.output = body;
    this.tools.set(id, tool);
    turn.parts.push({ kind: 'tool', toolUseId: id });
    this.touch(turn);
  }

  /** A `<task-notification>` or `<agent-message>` row as a system card; a notification's outcome also goes on the card of the call that started the task. */
  private addNotificationCard(raw: string) {
    const [title, body] = systemCardText(raw);
    const started = this.tools.get(TOOL_USE_ID.exec(raw)?.[1]?.trim() ?? '');
    if (started) {
      started.backgroundResult = title;
      this.touch(started.turn);
    }
    this.addSystemCard(title, body);
  }

  /**
   * A row the CLI wrote itself (not a prompt of the user):
   *  - a skill's instructions go under the Skill card that loaded them (history names it in sourceToolUseID; live
   *    rows don't, there it is the Skill call whose result came right before, see skillResult);
   *  - notes meant only for the model are left out: system reminders, picture sizes, the instructions of a skill run
   *    by a slash command;
   *  - anything else is shown as a system card, as it tells what happened in the chat: a message of the coordinator
   *    or of another session, a reply stopped by the safety classifier, a retry the CLI asked for.
   */
  private addCliText(text: string, sourceToolUseId: string | null) {
    if (!text.trim() || text.startsWith('<system-reminder>') || text.startsWith('[Image: original')) return;
    const named = sourceToolUseId ? this.tools.get(sourceToolUseId) : undefined;
    const candidate = named ?? this.skillResult;
    const skill = candidate?.name === 'Skill' ? candidate : null;
    this.skillResult = null;
    if (skill) {
      skill.output = [skill.output, text].filter((x) => x.trim()).join('\n\n');
      this.touch(skill.turn);
      return;
    }
    if (text.startsWith('Base directory for this skill:')) return;
    const [title, body] = cliNoteCardText(text);
    this.addSystemCard(title, body);
  }

  /** A subagent handed back its final report: it becomes the output of its Agent card. Returns the report ('' when none). */
  private onHandback(origin: Record<string, any>, content: string): string {
    let report = typeof origin.handbackReportText === 'string' ? origin.handbackReportText : '';
    if (!report) {
      // older CLIs: the report is indented by two spaces after "The report follows:"
      const i = content.indexOf('The report follows:');
      if (i >= 0) report = content.slice(i + 'The report follows:'.length).replace(/<\/agent-message>\s*$/, '').split('\n').map((l) => l.replace(/^ {2}/, '')).join('\n');
    }
    // the CLI's safety banner is for the parent model, not for people
    report = report.replace(/^\s*\[harness:[^\n]*\]\s*/, '').trim();
    if (!report) return '';
    const agentId = str(origin.from) || str(origin.senderTaskId);
    const toolId = agentId ? this.agentToTool.get(agentId) : undefined;
    const tool = toolId ? this.tools.get(toolId) : undefined;
    if (tool) {
      tool.output = report;
      tool.handback = report;
      tool.progress = null;
      if (tool.status === 'RUNNING') tool.status = 'SUCCESS';
      this.touch(tool.turn);
    }
    return report;
  }

  /**
   * `<task-notification>` (a background subagent or command ended), as transcripts and replays carry it: the card that
   * started the task gets its end state and outcome; the notification shows as a system card in the current (or last)
   * reply, and Claude's answer to it continues that reply (see resumeOrBeginTurn).
   */
  private onTaskNotificationMessage(text: string) {
    const tag = (name: string) => new RegExp(`<${name}>([\\s\\S]*?)</${name}>`).exec(text)?.[1]?.trim() ?? '';
    const taskId = tag('task-id');
    const toolId = tag('tool-use-id') || this.taskToTool.get(taskId) || this.agentToTool.get(taskId) || '';
    const status = tag('status').toLowerCase();
    const summary = unescapeXml(tag('summary'));
    const tool = toolId ? this.tools.get(toolId) : undefined;
    const [title, body] = systemCardText(text);
    if (tool) {
      this.finishBackgroundTool(tool, status, summary);
      const result = unescapeXml(tag('result'));
      // the report usually came as a hand-back already ("…delivered to you as a message…")
      if (result && !tool.output.trim() && !/^This agent's report was delivered/.test(result)) tool.output = result;
      const ms = Number(tag('duration_ms'));
      if (Number.isFinite(ms) && ms > 0) tool.durationMs = ms;
      // how the task ended also goes on the card of the call that started it
      tool.backgroundResult = title;
      this.touch(tool.turn);
    }
    if (taskId) {
      const key = `${taskId}|${status}`;
      if (this.notifiedTasks.has(key)) return;
      this.notifiedTasks.add(key);
    }
    this.addSystemCard(title, body);
  }

  /** A background tool's end state from a task notification ("completed", "failed", "killed"…). */
  private finishBackgroundTool(tool: ToolState, status: string, summary: string) {
    if (!status) return;
    if (status === 'completed') tool.status = 'SUCCESS';
    else if (status === 'failed' || status === 'error') tool.status = 'FAILED';
    else if (/kill|stop|cancel|abort/.test(status)) tool.status = 'TERMINATED';
    else return;
    tool.progress = null;
    // how it ended shows under the card's output (the notification's own row gives the same line)
    if (summary && !tool.backgroundResult) tool.backgroundResult = notificationTitle(summary, status);
    // only a shell command has an exit code: the one the notification names ("… completed (exit code 0)")
    if (tool.name === 'Bash') {
      const code = Number(/exit code (-?\d+)/i.exec(summary)?.[1]);
      tool.exitCode = Number.isInteger(code) ? code : tool.status === 'SUCCESS' ? 0 : 1;
    }
  }

  private addLocalCommandOutput(raw: string) {
    const out = raw.replace(/<\/?local-command-(stdout|stderr)>/g, '').trim();
    if (!out) return;
    // a model switch ("Set model to opus (…)", "Kept model as …"): the chat's "Switched to …" divider shows it already
    if (/^(set model to|kept model as)\b/i.test(out.replace(/\x1b\[[0-9;]*m/g, ''))) return;
    // output outside a turn (e.g. a live model switch) is complete on arrival
    let turn = this.activeTurn;
    if (!turn) {
      turn = this.beginAssistantTurn();
      turn.isStreaming = false;
      this.activeTurn = null;
    }
    turn.parts.push({ kind: 'text', text: out });
    this.touch(turn);
  }

  private touch(turn: Turn) {
    turn.version++;
  }

  private blockKey(messageId: string | null, index: number) {
    return `${messageId ?? 'msg'}#${index}`;
  }

  // ------------------------------------------------------------------ output

  toChatMessages(): ChatMessage[] {
    return this.turns.map((turn) => {
      if (turn.cached && turn.cachedVersion === turn.version) return turn.cached;
      let msg: ChatMessage;
      if (turn.kind === 'user') {
        msg = {
          id: `user_${turn.uuid}`,
          conversationId: this.conversationId,
          role: 'USER',
          content: turn.text,
          toolCalls: [],
          isStreaming: false,
          attachments: turn.attachments,
          stepIndex: turn.stepIndex,
          createdAt: turn.createdAt,
          ...(turn.sent ? { sentContent: turn.sent } : {}),
        };
      } else if (turn.kind === 'assistant') {
        msg = this.assistantMessage(turn);
      } else {
        msg = {
          id: turn.id,
          conversationId: this.conversationId,
          role: 'SUMMARY',
          content: turn.text,
          contextSummary: turn.text,
          toolCalls: [],
          isStreaming: false,
          attachments: [],
          createdAt: turn.createdAt,
        };
      }
      turn.cached = msg;
      turn.cachedVersion = turn.version;
      return msg;
    });
  }

  private assistantMessage(turn: AssistantTurn): ChatMessage {
    const contentParts: string[] = [];
    const thoughts: string[] = [];
    const toolCalls: ToolCall[] = [];
    for (const part of turn.parts) {
      if (part.kind === 'thinking') {
        const t = part.text.trim();
        if (t) {
          const tag = part.streaming && turn.isStreaming ? ':streaming' : '';
          contentParts.push(`<!-- thought${tag} -->\n${t}\n<!-- /thought -->`);
          thoughts.push(t);
        }
      } else if (part.kind === 'text') {
        const t = part.text.trim();
        if (t) contentParts.push(t);
      } else if (part.kind === 'tool') {
        const tool = this.tools.get(part.toolUseId);
        if (!tool || HIDDEN_TOOLS.has(tool.name)) continue;
        if (!toolCalls.some((c) => c.id === tool.id)) {
          const agentId = tool.agentId ?? this.subagentsByTool.get(tool.id)?.agentId ?? null;
          toolCalls.push({
            ...toToolCall(tool),
            actions: tool.name === 'Bash' ? this.bashActions(tool) : undefined,
            subagentConversationId: agentId ? this.subagentConversationId(agentId) : null,
          });
          contentParts.push(`<!-- tool_call:${tool.id} -->`);
        }
      } else {
        const err = { title: part.title, userMessage: part.message, shortError: part.message, fullError: '' };
        contentParts.push(`<!-- error -->\n${JSON.stringify(err)}\n<!-- /error -->`);
      }
    }
    // a reopened chat has no `result`: its time comes from the rows' timestamps
    const rowsTime = turn.firstAt != null && turn.lastAt != null && turn.lastAt - turn.firstAt > 0 ? turn.lastAt - turn.firstAt : 0;
    const base = turn.resultUsage ?? (turn.lastMessageUsage ? toTokenUsage(turn.lastMessageUsage, rowsTime) : null);
    const calls = [...turn.callUsage.values()];
    const usage: TokenUsage | null = base
      ? {
          ...base,
          model: turn.model,
          stopReason: turn.stopReason,
          requestIds: [...turn.requestIds],
          permissionMode: turn.permissionMode,
          apiCalls:
            calls.length > 1
              ? calls.map(({ u, requestId }) => ({ input: u.input_tokens, output: u.output_tokens, cacheRead: u.cache_read_input_tokens, cacheWrite: u.cache_creation_input_tokens, requestId }))
              : [],
        }
      : null;
    const thought = thoughts.join('\n\n').trim();
    return {
      id: turn.id,
      conversationId: this.conversationId,
      role: 'ASSISTANT',
      content: contentParts.join('\n\n').trim(),
      thoughtText: thought || null,
      toolCalls,
      isStreaming: turn.isStreaming,
      tokenUsage: turn.isStreaming ? null : usage,
      attachments: [],
      createdAt: turn.createdAt,
      modelId: turn.model,
    };
  }
}

// ---------------------------------------------------------------- static helpers (the Kotlin companion object)

export function toolTypeFor(name: string): ToolType {
  if (name === 'Bash' || name === 'BashOutput' || name === 'KillShell') return 'BASH';
  if (name === 'Read') return 'VIEW_FILE';
  if (name === 'Write' || name === 'Edit' || name === 'MultiEdit' || name === 'NotebookEdit') return 'EDIT_FILE';
  if (name === 'Glob') return 'FIND';
  if (name === 'Grep') return 'GREP_SEARCH';
  if (name === 'LS') return 'LIST_DIR';
  if (name === 'WebSearch') return 'SEARCH_WEB';
  if (name === 'WebFetch') return 'READ_URL';
  if (name === 'AskUserQuestion') return 'ASK_CHOICE';
  if (name === SYSTEM_TOOL) return 'SYSTEM_NOTIFICATION';
  if (name.startsWith('mcp__')) return 'MCP';
  return 'UNKNOWN';
}

/** The file or folder a file tool worked on (a read, an edit, the folder a search ran in), as a full path. */
export function toolPath(name: string, input: Record<string, any>): string | null {
  const s = (k: string) => (typeof input[k] === 'string' && input[k].trim() ? (input[k] as string) : null);
  switch (name) {
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      return s('file_path');
    case 'NotebookEdit':
      return s('notebook_path');
    case 'Glob':
    case 'Grep':
    case 'LS':
      return s('path');
    default:
      return null;
  }
}

export function describeTool(name: string, input: Record<string, any>): string {
  const s = (k: string) => str(input[k]);
  const file = (k: string) => s(k).split(/[\\/]/).pop() || s(k);
  let out: string;
  switch (name) {
    case 'Bash':
      out = s('command');
      break;
    case 'Read':
    case 'Write':
    case 'Edit':
    case 'MultiEdit':
      out = file('file_path');
      break;
    case 'NotebookEdit':
      out = file('notebook_path');
      break;
    case 'Glob':
      out = s('pattern');
      break;
    case 'Grep':
      out = s('pattern') + (s('path') ? ` in ${s('path')}` : '');
      break;
    case 'WebSearch':
    case 'ToolSearch':
      out = s('query');
      break;
    case SYSTEM_TOOL:
      out = s('description');
      break;
    case 'WebFetch':
      out = s('url');
      break;
    case 'Agent':
    case 'Task':
      out = s('description') || 'Subagent';
      break;
    case 'TodoWrite': {
      const todos: any[] = Array.isArray(input.todos) ? input.todos.filter(obj) : [];
      out = `Todo list (${todos.filter((t) => t.status === 'completed').length}/${todos.length} done)`;
      break;
    }
    case 'ExitPlanMode':
      out = 'Plan ready for review';
      break;
    case 'AskUserQuestion':
      out = str(obj(Array.isArray(input.questions) ? input.questions[0] : null)?.question) || 'Question';
      break;
    default:
      out = name.startsWith('mcp__') ? name.slice(5).replace(/__/g, ' · ') : name;
  }
  return out.trim() ? out : name;
}

export function todoChecklist(input: Record<string, any>): string {
  const todos: any[] = Array.isArray(input.todos) ? input.todos.filter(obj) : [];
  return todos.map((t) => `${t.status === 'completed' ? '☑' : t.status === 'in_progress' ? '◐' : '☐'} ${str(t.content)}`).join('\n');
}

export function questionnaireFrom(input: Record<string, any>): ChoiceQuestionnaire {
  const qs: any[] = Array.isArray(input.questions) ? input.questions : [];
  const questions = qs
    .map((q, i) => {
      if (!obj(q)) return null;
      const opts: any[] = Array.isArray(q.options) ? q.options : [];
      return {
        id: String(i + 1),
        prompt: str(q.question),
        description: typeof q.header === 'string' ? q.header : null,
        isMultiSelect: q.multiSelect === true || q.multiSelect === 'true',
        options: opts
          .map((o, j) => (obj(o) ? { id: String(j + 1), label: str(o.label), description: typeof o.description === 'string' ? o.description : null } : null))
          .filter((o): o is NonNullable<typeof o> => o != null),
        allowCustomAnswer: true,
      };
    })
    .filter((q): q is NonNullable<typeof q> => q != null);
  const header = obj(qs[0])?.header;
  return { title: typeof header === 'string' ? header : 'Claude has a question', questions, allowCustomNote: true };
}

/** A tool result's text; a picture in it is an "[image]" line unless [imagePlaceholder] is false (shown on the card). */
export function contentText(content: any, imagePlaceholder = true): string {
  if (content == null) return '';
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((el) => {
        if (!obj(el)) return null;
        // (type checks: a field of another shape is skipped, it never fails the whole row)
        if (el.type === 'text') return typeof el.text === 'string' ? el.text : null;
        if (el.type === 'image') return imagePlaceholder ? '[image]' : null;
        // ToolSearch answers with the tools it loaded
        if (el.type === 'tool_reference') return typeof el.tool_name === 'string' ? `Loaded: ${el.tool_name}` : null;
        return null;
      })
      .filter((x): x is string => x != null)
      .join('\n');
  }
  return typeof content === 'object' ? JSON.stringify(content) : String(content);
}

function newToolState(id: string, name: string, input: Record<string, any> | null, stepIndex: number, turn: AssistantTurn): ToolState {
  return {
    id,
    name,
    input,
    stepIndex,
    turn,
    status: 'RUNNING',
    output: '',
    progress: null,
    exitCode: null,
    startedAt: Date.now(),
    durationMs: null,
    images: [],
    firstLine: null,
    lineRange: '',
    backgroundResult: null,
    createdFile: false,
    permission: null,
  };
}

function toToolCall(t: ToolState): ToolCall {
  const input = t.input ?? {};
  let shown = t.output.trim() ? t.output : t.name === 'TodoWrite' ? todoChecklist(input) : t.name === 'ExitPlanMode' ? str(input.plan) : (t.progress ?? '');
  if (t.backgroundResult) shown = [shown, `${BACKGROUND_RESULT_HEADER}\n${t.backgroundResult}`].filter((x) => x.trim()).join('\n\n');
  const call: ToolCall = {
    id: t.id,
    name: t.name,
    toolType: toolTypeFor(t.name),
    command: describeTool(t.name, input) + t.lineRange,
    status: t.status,
    output: shown,
    exitCode: t.exitCode,
    durationMs: t.durationMs,
    stepIndex: t.stepIndex,
    interactionType: 'claude',
    questionnaire: t.name === 'AskUserQuestion' ? questionnaireFrom(input) : null,
  };
  if (t.images.length) call.images = t.images;
  if (t.createdFile) call.createdFile = true;
  if (t.permission) call.permission = t.permission;
  const filePath = toolPath(t.name, input);
  if (filePath) call.filePath = filePath;
  if (t.firstLine != null) call.firstLine = t.firstLine;
  return call;
}

/** A Read's text without its line numbers (kept as firstLine), and the range when a part was read. */
function readLines(tool: ToolState, structured: Record<string, any> | null) {
  const file = obj(structured?.file);
  const raw = typeof file?.content === 'string' ? (file.content as string) : null;
  const startLine = typeof file?.startLine === 'number' ? file.startLine : typeof file?.startLine === 'string' ? Number(file.startLine) : NaN;
  let first: number;
  let body: string;
  if (raw != null && Number.isInteger(startLine)) {
    first = startLine;
    body = raw.replace(/\n+$/, '');
  } else {
    const s = NumberedLines.strip(tool.output);
    if (!s) return;
    [first, body] = s;
  }
  tool.firstLine = first;
  tool.output = body;
  const partial = tool.input != null && (tool.input.offset != null || tool.input.limit != null);
  if (partial) tool.lineRange = NumberedLines.range(first, body.split('\n').length);
}

function toolOutput(tool: ToolState, text: string, structured: any): string {
  const o = obj(structured);
  switch (tool.name) {
    case 'Edit':
    case 'MultiEdit':
    case 'Write': {
      const patch: any[] | null = Array.isArray(o?.structuredPatch) ? o!.structuredPatch : null;
      if (patch && patch.length) {
        return patch
          .filter(obj)
          .map((h) => {
            const lines: string[] = (Array.isArray(h.lines) ? h.lines : []).filter((l: unknown) => typeof l === 'string');
            return `@@ -${num(h.oldStart)},${num(h.oldLines)} +${num(h.newStart)},${num(h.newLines)} @@\n${lines.join('\n')}`;
          })
          .join('\n');
      }
      if (tool.name === 'Write') {
        const content = typeof o?.content === 'string' ? o.content : str(tool.input?.content);
        if (content) return content.split('\n').map((l) => `+${l}`).join('\n');
      }
      break;
    }
    case 'Bash': {
      const stdout = typeof o?.stdout === 'string' ? o.stdout : null;
      const stderr = typeof o?.stderr === 'string' ? o.stderr : null;
      if (stdout != null || stderr != null) return [stdout, stderr].filter((x): x is string => !!x).join('\n') || text;
      break;
    }
    case 'TodoWrite':
      if (tool.input) return todoChecklist(tool.input);
      break;
    case 'Agent':
    case 'Task':
      return agentResultText(text, o, tool.handback);
    case 'WebSearch':
      return webSearchText(text);
  }
  return text;
}

// ---------------------------------------------------------------- tool pictures

const IMAGE_FILE = /.+\.(png|jpe?g|webp|gif)$/i;
/** The biggest picture file read from this machine for a card (base64 in the chat message). */
const MAX_LOCAL_IMAGE = 5 * 1024 * 1024;

/**
 * The pictures inside a tool result (base64). One the bridge left out ("omitted") has nothing to show and is skipped.
 * A Read's picture is named after the file it read ([readPath]).
 */
function resultImages(content: any, toolUseId: string, readPath: string | null): ChatAttachment[] {
  if (!Array.isArray(content)) return [];
  const out: ChatAttachment[] = [];
  content.forEach((el, i) => {
    if (!obj(el) || el.type !== 'image') return;
    const src = obj(el.source);
    const data = src && src.type === 'base64' && typeof src.data === 'string' ? src.data.trim() : '';
    if (!data) return;
    const known = readPath && out.length === 0;
    out.push({
      id: `tool_${toolUseId}_att_${i}`,
      name: known ? nodePath.basename(readPath) : `image_${i + 1}`,
      path: known ? readPath : '',
      kind: 'image',
      isImage: true,
      isAudio: false,
      size: Math.floor((data.length * 3) / 4),
      mimeType: typeof src!.media_type === 'string' ? src!.media_type : null,
      base64: data.startsWith('data:') && data.includes(';base64,') ? data.slice(data.indexOf(';base64,') + 8) : data,
    });
  });
  return out;
}

/** A picture file on this machine as a tool picture (a Read whose picture the history left out). */
function localImage(p: string, toolUseId: string): ChatAttachment[] {
  if (!nodePath.isAbsolute(p) || !IMAGE_FILE.test(p)) return [];
  try {
    const st = fs.statSync(p);
    if (!st.isFile() || st.size <= 0 || st.size > MAX_LOCAL_IMAGE) return [];
    const ext = nodePath.extname(p).slice(1).toLowerCase();
    return [
      {
        id: `tool_${toolUseId}_local`,
        name: nodePath.basename(p),
        path: p,
        kind: 'image',
        isImage: true,
        isAudio: false,
        size: st.size,
        mimeType: ext === 'png' ? 'image/png' : ext === 'webp' ? 'image/webp' : ext === 'gif' ? 'image/gif' : 'image/jpeg',
        base64: fs.readFileSync(p).toString('base64'),
      },
    ];
  } catch {
    return [];
  }
}

// ---------------------------------------------------------------- system cards

/** XML character references back to their characters (&amp; last, so "&amp;lt;" stays "&lt;"). */
/**
 * A live `task_notification` event as the `<task-notification>` row the history keeps for it (same fields, escaped
 * the same way), so both show the same system card.
 */
export function taskNotificationXml(s: Record<string, any>): string {
  const esc = (v: string) => v.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  const field = (k: string, v: unknown) => (typeof v === 'string' && v.trim() ? `<${k}>${esc(v)}</${k}>` : typeof v === 'number' && Number.isFinite(v) ? `<${k}>${v}</${k}>` : '');
  const u = obj(s.usage);
  const usage = u ? [field('subagent_tokens', u.total_tokens ?? u.subagent_tokens), field('tool_uses', u.tool_uses), field('duration_ms', u.duration_ms)].join('') : '';
  return [
    '<task-notification>',
    field('task-id', s.task_id),
    field('tool-use-id', s.tool_use_id),
    field('output-file', s.output_file),
    field('status', s.status),
    field('summary', s.summary),
    field('result', s.result),
    usage ? `<usage>${usage}</usage>` : '',
    '</task-notification>',
  ]
    .filter(Boolean)
    .join('\n');
}

export function unescapeXml(v: string): string {
  if (!v.includes('&')) return v;
  return v.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#39;/g, "'").replace(/&amp;/g, '&');
}

/** A notification's title: its summary, and its status when the summary doesn't already say it ("… completed (exit code 0)"). */
function notificationTitle(summary: string | undefined, status: string | undefined): string {
  const s = summary ?? 'Task notification';
  const st = status != null && !s.toLowerCase().includes(status.toLowerCase()) ? status : null;
  return st ? `${s} · ${st}` : s;
}

/** 19690 → "19.7k", 1_234_567 → "1.2M" (a subagent's token count). */
function compactCount(n: number): string {
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(1)}M`;
  if (n >= 1_000) return `${(n / 1_000).toFixed(1)}k`;
  return String(n);
}

/** Title and body of a system card: a notification's summary and fields, or a subagent's report. */
export function systemCardText(raw: string): [string, string] {
  const agent = AGENT_MESSAGE.exec(raw);
  if (agent) {
    const msg = agent[2];
    const i = msg.indexOf('The report follows:');
    const report = (i >= 0 ? msg.slice(i + 'The report follows:'.length) : msg)
      .split(/\r\n|\n|\r/)
      .map((l) => (l.startsWith('  ') ? l.slice(2) : l))
      .join('\n')
      .trim();
    return [`Subagent report · ${agent[1]}`, report];
  }
  let inner = raw.startsWith('<task-notification>') ? raw.slice('<task-notification>'.length) : raw;
  const end = inner.lastIndexOf('</task-notification>');
  if (end >= 0) inner = inner.slice(0, end);
  // the CLI escapes the values like XML ("cd x &amp;&amp; make"): shown as written
  const fields = new Map<string, string>();
  for (const m of inner.matchAll(XML_FIELD)) fields.set(m[1], unescapeXml(m[2].trim()));
  const title = notificationTitle(fields.get('summary'), fields.get('status'));
  // ids and notes meant for the model are left out; a subagent's usage becomes one readable line
  const body = [...fields.entries()]
    .filter(([k, v]) => !NOTIFICATION_HIDDEN.has(k) && !(k === 'result' && v.startsWith("This agent's report was delivered")))
    .map(([k, v]) => {
      if (k !== 'usage') return `${k}: ${v}`;
      const n = (re: RegExp) => {
        const x = Number(re.exec(v)?.[1]);
        return Number.isFinite(x) ? x : null;
      };
      const tokens = n(SUBAGENT_TOKENS);
      const uses = n(SUBAGENT_TOOL_USES);
      const ms = n(SUBAGENT_DURATION);
      const line = [tokens != null ? `${compactCount(tokens)} tokens` : null, uses != null ? `${uses} tool uses` : null, ms != null ? `${(ms / 1000).toFixed(1)}s` : null]
        .filter((x): x is string => x != null)
        .join(' · ');
      return `usage: ${line.trim() ? line : v}`;
    })
    .join('\n');
  return [title, body.trim() ? body : raw];
}

/**
 * Title and body of a system card for another note the CLI wrote (see addCliText): its first line is the title
 * ("The coordinator sent a message while you were working"); the body is the rest under such a header line, else the
 * whole note.
 */
export function cliNoteCardText(text: string): [string, string] {
  const note = text.trim();
  const nl = note.indexOf('\n');
  const first = (nl >= 0 ? note.slice(0, nl) : note).trim();
  const rest = nl >= 0 ? note.slice(nl + 1).trim() : '';
  const bare = first.endsWith(':') ? first.slice(0, -1) : first;
  const title = bare.length > 80 ? `${bare.slice(0, 79).trimEnd()}…` : bare;
  return [title, first.endsWith(':') && rest ? rest : note];
}

// ---------------------------------------------------------------- permission lines

const fieldOf = (d: Record<string, any>, k: string): string | null => (typeof d[k] === 'string' && d[k].trim() ? (d[k] as string) : null);

/** True for a call that was allowed by the permission mode or the settings: no prompt, no auto-mode check, no hook. */
export function isRoutinePermission(d: Record<string, any>): boolean {
  const decision = fieldOf(d, 'decision');
  if (decision !== 'accept' && decision !== 'allow') return false;
  const source = fieldOf(d, 'source') ?? '';
  const code = fieldOf(d, 'reasonCode');
  const reason = fieldOf(d, 'reasonType') ?? (code !== 'unknown' ? code : null);
  if (source.startsWith('user') || source === 'hook' || reason === 'hook' || reason === 'classifier') return false;
  return reason === 'mode' || source === 'config' || source === '';
}

/**
 * A tool's permissionDecision as words: "Allowed by your settings", "Allowed by the auto-mode check", "You allowed it
 * (once)", "Denied by your settings".
 */
export function permissionText(d: Record<string, any>): string | null {
  const decision = fieldOf(d, 'decision');
  let allowed: boolean;
  if (decision === 'accept' || decision === 'allow') allowed = true;
  else if (decision === 'reject' || decision === 'deny') allowed = false;
  else if (decision == null) return null;
  else return [decision, fieldOf(d, 'source')].filter((x): x is string => x != null).join(' · ');
  const source = fieldOf(d, 'source') ?? '';
  const code = fieldOf(d, 'reasonCode');
  const reason = fieldOf(d, 'reasonType') ?? (code !== 'unknown' ? code : null);
  const grant = fieldOf(d, 'grantScope');
  let scope: string | null;
  switch (grant) {
    case null:
      scope = null;
      break;
    case 'once':
      scope = '(once)';
      break;
    case 'session':
      scope = '(for this session)';
      break;
    case 'always':
    case 'permanent':
    case 'project':
    case 'user':
    case 'local':
      scope = '(always)';
      break;
    default:
      scope = `(${grant})`;
  }
  let text: string;
  if (source.startsWith('user')) text = allowed ? 'You allowed it' : 'You denied it';
  else if (reason === 'classifier') text = allowed ? 'Allowed by the auto-mode check' : 'Denied by the auto-mode check';
  else if (source === 'hook' || reason === 'hook') text = allowed ? 'Allowed by a hook' : 'Denied by a hook';
  else if (reason === 'mode') text = allowed ? 'Allowed by your permission mode' : 'Denied by your permission mode';
  else if (source === 'config' || source === '') text = allowed ? 'Allowed by your settings' : 'Denied by your settings';
  else text = `${allowed ? 'Allowed' : 'Denied'} · ${source}`;
  return scope ? `${text} ${scope}` : text;
}

// ---------------------------------------------------------------- tool result texts

const HANDBACK_NOTE = /^\s*This agent's report was delivered to you as a message from[\s\S]*?(?=\n\s*\n|\n\s*\[Harness note|\nagentId:|$)/;
const HARNESS_NOTE = /\[Harness note, not part of the agent's report:[\s\S]*?\]\s*(?=\nagentId:|\n\s*\n|$)/g;
const AGENT_ID_LINE = /^agentId: .*$/gm;
const USAGE_BLOCK = /<usage>([\s\S]*?)<\/usage>/g;
const BLANK_LINES = /\n{3,}/g;
const usageNumber = (u: string, k: string): number | null => {
  const x = Number(new RegExp(`^\\s*${k}:\\s*(\\d+)`, 'm').exec(u)?.[1]);
  return Number.isFinite(x) ? x : null;
};

/**
 * A subagent's result as the card shows it: its report (the CLI's hand-back notes, its id line and the raw usage block
 * taken off) and one line of what it used: "20.7k tokens · 2 tool uses · 11.5s". [handedBack]: the report its hand-back
 * already put on the card, kept when the result itself only points to it.
 */
export function agentResultText(text: string, structured: Record<string, any> | null, handedBack = ''): string {
  const hb = obj(structured?.handbackReport);
  const report = typeof hb?.text === 'string' && hb.text.trim() ? (hb.text as string) : null;
  let body = text;
  if (text.startsWith('[Subagent hand-back]')) {
    const i = text.indexOf('\n\n');
    if (i >= 0) body = text.slice(i + 2);
  }
  const usage = new RegExp(USAGE_BLOCK.source).exec(body)?.[1] ?? null;
  body = body
    .replace(USAGE_BLOCK, '')
    .replace(HANDBACK_NOTE, '')
    .replace(HARNESS_NOTE, '')
    .replace(AGENT_ID_LINE, '')
    .split('\n')
    .map((l) => l.trimEnd())
    .join('\n')
    .replace(BLANK_LINES, '\n\n')
    .trim();
  let usageLine: string | null = null;
  if (usage != null) {
    const tokens = usageNumber(usage, 'subagent_tokens') ?? usageNumber(usage, 'total_tokens');
    const uses = usageNumber(usage, 'tool_uses');
    const ms = usageNumber(usage, 'duration_ms');
    const line = [
      tokens != null ? `${compactCount(tokens)} tokens` : null,
      uses != null ? `${uses} tool uses` : null,
      ms != null ? (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`) : null,
    ]
      .filter((x): x is string => x != null)
      .join(' · ');
    usageLine = line.trim() ? line : null;
  }
  const out = [report ?? (body.trim() ? body : handedBack.trim() ? handedBack.trim() : null), usageLine].filter((x): x is string => x != null).join('\n\n');
  return out.trim() ? out : text;
}

const LINKS_LINE = /^Links: (\[.*\])[ \t]*$/m;
const SOURCES_REMINDER = /\s*REMINDER: You MUST include the sources above[\s\S]*$/;

/** WebSearch's result: its links as a list ("• title: url") instead of raw JSON, without the note to the model. */
export function webSearchText(text: string): string {
  let out = text.replace(SOURCES_REMINDER, '');
  const m = LINKS_LINE.exec(out);
  if (m) {
    let links: unknown = null;
    try {
      links = JSON.parse(m[1]);
    } catch {
      links = null;
    }
    if (Array.isArray(links)) {
      const seen = new Set<string>();
      const list: string[] = [];
      for (const el of links) {
        if (!obj(el) || typeof el.url !== 'string') continue;
        if (seen.has(el.url)) continue;
        seen.add(el.url);
        const title = typeof el.title === 'string' ? el.title : '';
        list.push(title.trim() ? `• ${title}: ${el.url}` : `• ${el.url}`);
      }
      out = out.slice(0, m.index) + `Links:\n${list.join('\n')}` + out.slice(m.index + m[0].length);
    }
  }
  return out.trim();
}

/** Two results of one turn added up (a reply the CLI continued on its own after the turn's first result). */
function plusUsage(a: TokenUsage, b: TokenUsage): TokenUsage {
  return {
    ...b,
    promptTokens: a.promptTokens + b.promptTokens,
    outputTokens: a.outputTokens + b.outputTokens,
    cachedTokens: a.cachedTokens + b.cachedTokens,
    cacheCreationTokens: a.cacheCreationTokens + b.cacheCreationTokens,
    totalTokens: a.totalTokens + b.totalTokens,
    durationMs: a.durationMs + b.durationMs,
    costUsd: a.costUsd == null && b.costUsd == null ? null : (a.costUsd ?? 0) + (b.costUsd ?? 0),
  };
}

/** A short title for an error of a custom provider ("API Error: 429 …", "Connection refused…"). */
function providerErrorTitle(msg: string): string {
  const m = /\b(?:API Error:?|HTTP|status)\s*(?:Request rejected\s*)?\(?(\d{3})\b/i.exec(msg);
  const status = m ? Number(m[1]) : null;
  if (status === 429 || /rate limit/i.test(msg)) return 'Provider rate limit';
  if (status === 401 || status === 403) return 'Provider rejected the key';
  if (status === 402 || /insufficient|balance/i.test(msg)) return 'Provider account problem';
  if (status === 404 || (status === 400 && /model/i.test(msg))) return 'Model not available';
  if ((status != null && status >= 500) || /overloaded/i.test(msg)) return 'Provider is having problems';
  if (/Connection refused|ECONN|timed out|ENOTFOUND/i.test(msg)) return 'Cannot reach the provider';
  return 'Provider error';
}

function errorTitle(subtype: string, msg: string): string {
  if (/login|auth/i.test(msg)) return 'Sign-in Required';
  if (/rate|limit/i.test(msg)) return 'Usage Limit Reached';
  if (subtype === 'error_max_turns') return 'Turn Limit Reached';
  return 'Claude Error';
}

function commandDisplay(text: string): string | null {
  const name = /<command-name>([\s\S]*?)<\/command-name>/.exec(text)?.[1]?.trim();
  if (name == null) return null;
  const args = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1]?.trim() ?? '';
  return args ? `${name} ${args}` : name;
}

/** Claude reports cache reads separately; the token pill shows prompt (uncached) + cached + output. */
function toTokenUsage(u: Usage, durationMs = 0, costUsd: number | null = null): TokenUsage | null {
  const prompt = u.input_tokens + u.cache_creation_input_tokens;
  if (prompt + u.cache_read_input_tokens + u.output_tokens === 0) return null;
  return {
    promptTokens: prompt,
    outputTokens: u.output_tokens,
    cachedTokens: u.cache_read_input_tokens,
    cacheCreationTokens: u.cache_creation_input_tokens,
    totalTokens: prompt + u.cache_read_input_tokens + u.output_tokens,
    durationMs,
    isEstimated: false,
    costUsd,
  };
}

/** A file card from the hidden attached-files list: a folder (inode/directory) or a file. */
export function withKind(a: ChatAttachment): ChatAttachment {
  if (a.kind) return a;
  return { ...a, kind: a.mimeType === 'inode/directory' ? 'folder' : a.isImage ? 'image' : 'file' };
}

function toAttachment(b: any, uuid: string, index: number): ChatAttachment | null {
  const src = obj(b.source);
  if (!src) return null;
  if (b.type === 'image') {
    return {
      id: `${uuid}_att_${index}`,
      name: `image_${index + 1}`,
      path: '',
      kind: 'image',
      isImage: true,
      isAudio: false,
      size: 0,
      mimeType: typeof src.media_type === 'string' ? src.media_type : null,
      base64: typeof src.data === 'string' ? src.data : null,
    };
  }
  if (b.type === 'document') {
    return {
      id: `${uuid}_att_${index}`,
      name: typeof b.title === 'string' ? b.title : `document_${index + 1}`,
      path: '',
      kind: 'file',
      isImage: false,
      isAudio: false,
      size: 0,
      mimeType: typeof src.media_type === 'string' ? src.media_type : null,
      base64: src.type === 'base64' && typeof src.data === 'string' ? src.data : null,
    };
  }
  return null;
}
