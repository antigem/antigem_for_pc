// Port of the Android app's domain/chat/TrajectoryEngine.kt: turns the hub's StreamAgentStateUpdates frames into the
// shared ChatMessage list. Two-tier cache like the app: finished turns are immutable (and their ChatMessage objects are
// cached, so unchanged messages keep their identity and are never re-sent to the UI); only the active turn is rebuilt.
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { ArtifactSnapshot, ChatAttachment, ChatMessage, ChoiceQuestionnaire, TokenUsage, ToolCall, ToolType } from '../../../shared/model';
import { decodeAs } from './proto';
import { NumberedLines } from '../numberedLines';
import { displayUserText, parseVoiceTurn } from '../text';
import { baseName, uriToPath } from '../paths';

export const CLIENT_MSG_TAG_PREFIX = 'client_msg:';

type Step = any;

interface UserTurn {
  kind: 'user';
  stepIndex: number;
  text: string;
  rawText: string;
  attachments: ChatAttachment[];
  createdAt: number | null;
  /** The app's id of the message when AntiGem sent it (its `client_msg:` tag): its project checkpoint key. */
  clientMessageId?: string | null;
}

type TurnBlock =
  | { kind: 'thinking'; stepIndex: number; thought: string; durationMs: number | null; isStreaming: boolean }
  | { kind: 'text'; stepIndex: number; markdown: string; isStreaming: boolean }
  | { kind: 'tool'; stepIndex: number; toolCall: ToolCall }
  | { kind: 'notice'; stepIndex: number; title: string; content: string; linked?: string | null }
  /** A compaction (`/compact`, or Antigravity's own when the context fills): a summary row where it happened. */
  | { kind: 'checkpoint'; stepIndex: number; number: number; stepCount: number; summary: string; fallback: boolean; createdAt: number | null }
  | {
      kind: 'error';
      stepIndex: number;
      title: string;
      userMessage: string;
      shortError: string;
      fullError: string;
      errorCode: number | null;
      errorId: string;
    };

interface AssistantTurn {
  kind: 'assistant';
  turnId: string;
  blocks: TurnBlock[];
  isStreaming: boolean;
  tokenUsage: TokenUsage | null;
  modelId: string | null;
}

type ChatTurn = UserTurn | AssistantTurn;

export interface QueuedEntry {
  id: string;
  text: string;
  media: any[];
  deliveryStrategy: string;
  tags: string[];
}

const S = {
  DONE: 'CORTEX_STEP_STATUS_DONE',
  RUNNING: 'CORTEX_STEP_STATUS_RUNNING',
  ERROR: 'CORTEX_STEP_STATUS_ERROR',
  WAITING: 'CORTEX_STEP_STATUS_WAITING',
  CANCELED: 'CORTEX_STEP_STATUS_CANCELED',
  /** A call the hub could not run (unknown tool, arguments that are not valid JSON). */
  INVALID: 'CORTEX_STEP_STATUS_INVALID',
  /** Stopped while it ran (the user pressed Stop, the run ended). */
  INTERRUPTED: 'CORTEX_STEP_STATUS_INTERRUPTED',
  PENDING: 'CORTEX_STEP_STATUS_PENDING',
  GENERATING: 'CORTEX_STEP_STATUS_GENERATING',
  QUEUED: 'CORTEX_STEP_STATUS_QUEUED',
  /** Done, its output since dropped from the model's context (e.g. a finished `schedule` timer). */
  CLEARED: 'CORTEX_STEP_STATUS_CLEARED',
  UNSPECIFIED: 'CORTEX_STEP_STATUS_UNSPECIFIED',
};
const T = (s: string) => `CORTEX_STEP_TYPE_${s}`;

// TrajectoryEngine.kt companion constants
/** A generic tool's result says how a command ended. */
const GENERIC_EXIT_CODE = /Command exited with code (-?\d+)/;
/** The hub starts an agent message with "[Message] timestamp=… sender=…". */
const MESSAGE_HEADER = /^\[Message\][^\n]*\n?/;
/** The hub starts a result with when it was made ("Created At: … / Completed At: …"): the card shows the time. */
const TIMING_HEADER = /^(?:(?:Created|Completed) At: [^\n]*\n)+\n?/;
const ARG_PATH = /"Path"\s*:\s*"([^"]+)"/;
/** Code actions that have a card of their own in extractToolCall; the others get the generic code-action card. */
const CODE_ACTION_TOOLS_WITH_CARDS = new Set(['write_to_file', 'replace_file_content', 'multi_replace_file_content']);
/** A background task's id as the hub names the sender of its result. */
const TASK_ID = /task-\d+/;
const OFFLOADED_IMAGE = /\[Resource offloaded to (file:\/\/[^\]\s]+\.(?:png|jpe?g|webp|gif))\]/gi;
const IMAGE_PATH = /\.(?:png|jpe?g|webp|gif)$/i;
/** Bookkeeping steps of the agent: never a card. */
const INTERNAL_STEP_TYPES = new Set(
  ['EPHEMERAL_MESSAGE', 'FINISH', 'SUGGESTED_RESPONSES', 'PLAN_INPUT', 'DUMMY', 'CIDER_AGENT_DUMMY', 'CONVERSATION_HISTORY', 'KNOWLEDGE_ARTIFACTS', 'DIRECTORY_RULES'].map(T),
);
const FILE_TOOL_TYPES = new Set<ToolType>(['VIEW_FILE', 'EDIT_FILE', 'LIST_DIR', 'GREP_SEARCH', 'FIND']);
const MOVED_TO_BACKGROUND = (task: string) => `Moved to the background (${task})`;
const fileNameOf = (uri: string) => {
  const p = uri.replace(/^file:\/\//, '');
  return p.slice(p.lastIndexOf('/') + 1) || p;
};
const formatWait = (ms: number) => (ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s` : ms >= 1000 ? `${Math.floor(ms / 1000)}s` : `${ms}ms`);

/**
 * The hub's unified_diff lines as diff text: each line gets its +/-/space mark from its `type` (the line text has none),
 * unless the texts already carry the marks (TrajectoryEngine.kt signedDiff).
 */
export function signedDiff(lines: any[] | null | undefined): string {
  if (!lines?.length) return '';
  const mark = (t: unknown) =>
    t === 'UNIFIED_DIFF_LINE_TYPE_INSERT' ? '+' : t === 'UNIFIED_DIFF_LINE_TYPE_DELETE' ? '-' : t === 'UNIFIED_DIFF_LINE_TYPE_UNCHANGED' ? ' ' : null;
  const typed = lines.filter((l) => mark(l?.type) != null);
  const alreadyMarked = typed.length > 0 && typed.every((l) => String(l.text ?? '').startsWith(mark(l.type)!));
  return lines.map((l) => (alreadyMarked ? String(l.text ?? '') : (mark(l?.type) ?? '') + String(l?.text ?? ''))).join('\n');
}

/** manage_task → Manage task (a tool agy did not title itself). */
const prettyToolName = (n: string) => {
  const t = n.replace(/^mcp_/, '').replace(/[_-]+/g, ' ').trim();
  return t ? t[0].toUpperCase() + t.slice(1) : 'Tool';
};
const nonBlank = (s: unknown): string | null => (typeof s === 'string' && s.trim() !== '' ? s : null);
const tsMillis = (ts: any): number | null => (ts ? Number(ts.seconds ?? 0) * 1000 + Math.floor(Number(ts.nanos ?? 0) / 1e6) : null);
const durMillis = tsMillis;

/** The error, if it says anything (cloud chats send empty errors with every frame). */
export function realError(e: any): any | null {
  if (!e) return null;
  const has =
    nonBlank(e.user_error_message) ||
    nonBlank(e.short_error) ||
    nonBlank(e.full_error) ||
    nonBlank(e.model_error_message) ||
    nonBlank(e.details) ||
    (e.error_code ?? 0) !== 0 ||
    (e.structured_error_parts?.length ?? 0) > 0;
  return has ? e : null;
}

/** A step that ran a tool (as opposed to a planner reply, a message or an error report). */
function isToolStep(step: Step): boolean {
  return !!nonBlank(step.metadata?.tool_call?.name) || !!step.generic || !!step.run_command || !!step.view_file || !!step.code_action || !!step.mcp_tool;
}

/** Bookkeeping steps of the agent: never a card ("Ran unknown tool" before). */
function isInternalStep(step: Step): boolean {
  return (
    INTERNAL_STEP_TYPES.has(step.type) ||
    !!step.ephemeral_message ||
    !!step.finish ||
    !!step.suggested_responses ||
    !!step.plan_input ||
    step.generic?.result?.step_render_info?.hidden === true
  );
}

/** The file or folder a tool step worked on, as a full path (TrajectoryEngine.kt stepPath). */
function stepPath(step: Step, args: Record<string, string>): string | null {
  const c = step.code_action;
  const raw = [
    args.AbsolutePath, args.Path, args.TargetFile, args.DirectoryPath, args.SearchPath, args.SearchDirectory,
    step.view_file?.absolute_path_uri,
    c?.action_spec?.create_file?.path?.absolute_uri, c?.action_spec?.command?.file_?.absolute_uri, c?.action_result?.edit?.absolute_uri,
    step.file_change?.absolute_path_uri, step.view_file_outline?.absolute_path_uri, step.view_code_item?.absolute_uri,
    step.list_directory?.directory_path_uri, step.grep_search?.search_path_uri, step.find?.search_directory,
  ].find((x) => typeof x === 'string' && x.trim());
  if (!raw) return null;
  const plain = String(raw).replace(/^file:\/\//, '');
  if (!plain.includes('%')) return plain;
  try {
    return decodeURIComponent(plain.replace(/\+/g, '%2B'));
  } catch {
    return plain;
  }
}

/**
 * The pictures a tool step returned (TrajectoryEngine.kt toolImages): a generic tool's media, an MCP tool's images (or
 * the files the hub offloaded them to), an image file viewed, a browser screenshot. Inline data comes as base64.
 */
function toolImages(step: Step, stepIndex: number): ChatAttachment[] {
  const media: any[] = [];
  const imageData: any[] = [];
  // where a source has both (newer Media, older ImageData) they are the same pictures: the Media win
  const add = (m: any[], d: any[]) => (m.length ? media.push(...m) : imageData.push(...d));
  const list = (x: any) => (Array.isArray(x) ? x : x ? [x] : []);
  if (step.generic?.result) add(list(step.generic.result.media), []);
  if (step.mcp_tool) add(list(step.mcp_tool.media), list(step.mcp_tool.images));
  if (step.view_file) add(list(step.view_file.media_data), list(step.view_file.binary_data));
  if (step.capture_browser_screenshot) add(list(step.capture_browser_screenshot.media_screenshot), list(step.capture_browser_screenshot.screenshot));
  const out: ChatAttachment[] = [];
  media.forEach((m, i) => {
    const path = String(m?.uri ?? '').replace(/^file:\/\//, '');
    const mime = String(m?.mime_type ?? '');
    const isImage = mime.startsWith('image/') || (!mime && IMAGE_PATH.test(path));
    const data = typeof m?.inline_data === 'string' ? m.inline_data : '';
    if (!isImage || (!data && !path)) return;
    out.push({
      id: `tool_${stepIndex}_media_${i}`,
      name: nonBlank(m?.display_name) ?? (path.slice(path.lastIndexOf('/') + 1) || `image_${i + 1}`),
      path,
      isImage: true,
      isAudio: false,
      size: data ? Math.floor((data.length * 3) / 4) : 0,
      mimeType: mime || 'image/png',
      base64: data || null,
      kind: 'image',
    });
  });
  imageData.forEach((d, i) => {
    const path = String(d?.uri ?? '').replace(/^file:\/\//, '');
    const data = nonBlank(d?.base64_data);
    if (!data && !path) return;
    out.push({
      id: `tool_${stepIndex}_img_${i}`,
      name: nonBlank(d?.caption) ?? (path.slice(path.lastIndexOf('/') + 1) || `image_${i + 1}`),
      path,
      isImage: true,
      isAudio: false,
      size: data ? Math.floor((data.length * 3) / 4) : 0,
      mimeType: nonBlank(d?.mime_type) ?? 'image/png',
      base64: data ?? null,
      kind: 'image',
    });
  });
  if (!out.length && typeof step.mcp_tool?.result_string === 'string') {
    let i = 0;
    for (const m of step.mcp_tool.result_string.matchAll(OFFLOADED_IMAGE)) {
      const path = m[1].replace(/^file:\/\//, '');
      out.push({ id: `tool_${stepIndex}_file_${i++}`, name: path.slice(path.lastIndexOf('/') + 1), path, isImage: true, isAudio: false, size: 0, kind: 'image' });
    }
  }
  return out;
}

/**
 * A checkpoint step as a block; null for an intent-only one. Data the live stream left out (all of it, until
 * applyCheckpointDetails) gives number 0: the row then shows no caption rather than a guessed one.
 */
function checkpointBlock(stepIndex: number, c: any, createdAt: number | null): TurnBlock | null {
  if (c?.intent_only) return null;
  const summary =
    String(c?.session_summary ?? '')
      .trim()
      .replace(/^<summary>/, '')
      .replace(/<\/summary>$/, '')
      .trim() || String(c?.user_intent ?? '').trim();
  const start = Number(c?.included_step_index_start ?? 0);
  const end = Number(c?.included_step_index_end ?? 0);
  const index = Number(c?.checkpoint_index ?? 0);
  const loaded = !!summary || end > 0 || index > 0;
  return {
    kind: 'checkpoint',
    stepIndex,
    number: loaded ? index + 1 : 0,
    stepCount: loaded ? Math.max(0, end - start) : 0,
    summary,
    fallback: !!(c?.model_summarization_failed || c?.used_fallback_summary),
    createdAt: createdAt && createdAt > 0 ? createdAt : null,
  };
}

/** An Antigravity checkpoint as the chat's summary row: the summary, and "#2 · 5 steps summarized" as its caption. */
function checkpointMessage(convId: string, c: Extract<TurnBlock, { kind: 'checkpoint' }>): ChatMessage {
  const caption =
    c.number <= 0
      ? null
      : [`#${c.number}`, c.stepCount > 0 ? `${c.stepCount} ${c.stepCount === 1 ? 'step' : 'steps'} summarized` : null, c.fallback ? "fallback summary (the model's own failed)" : null]
          .filter(Boolean)
          .join(' · ');
  return {
    id: `checkpoint_${convId}_${c.stepIndex}`,
    conversationId: convId,
    role: 'SUMMARY',
    content: c.summary,
    contextSummary: c.summary,
    toolCalls: [],
    isStreaming: false,
    attachments: [],
    stepIndex: c.stepIndex,
    createdAt: c.createdAt ?? Date.now(),
    // the summary card's caption (Antigravity checkpoints only)
    rawContent: caption,
  };
}

/**
 * What makes a step this step: its kind and when it was made. Not its tool call's id: the live stream's PROD_UI copy
 * leaves `metadata.tool_call` out entirely, so only fields both copies carry can be compared.
 */
function stepKey(step: Step): string {
  return `${step?.type}|${JSON.stringify(step?.metadata?.created_at ?? null)}`;
}

/** A finished edit without its diff, or a viewed file without content or picture: the stream left them out. */
function isSlimStep(step: Step): boolean {
  if (step?.status !== S.DONE) return false;
  if (step.code_action) return !(step.code_action.action_result?.edit?.diff?.unified_diff?.lines?.length > 0);
  if (step.view_file) return !nonBlank(step.view_file.content) && !step.view_file.media_data && !step.view_file.binary_data;
  if (step.generic?.result) return !nonBlank(step.generic.result.result) && !!nonBlank(step.generic.result.full_output_uri);
  return false;
}

function isUserInput(step: Step): boolean {
  return step.type === T('USER_INPUT') || step.user_input != null;
}

function isAskChoice(step: Step): boolean {
  return (
    step.metadata?.tool_call?.name === 'ask_question' ||
    (step.generic?.args && 'ask_question' in step.generic.args) ||
    step.ask_question != null ||
    step.requested_interaction?.ask_question != null
  );
}

function isWaitingStep(step: Step): boolean {
  return (
    step.status === S.WAITING ||
    step.requested_interaction != null ||
    (isAskChoice(step) && step.status !== S.DONE && step.status !== S.CANCELED && step.status !== S.ERROR)
  );
}

/** RequestedInteraction kinds answered by `{confirm: bool}` (same field name in CascadeUserInteraction). */
export const CONFIRM_INTERACTIONS = [
  'mcp',
  'read_url_content',
  'browser_action',
  'approval_interaction',
  'run_command',
  'send_command_input',
  'open_browser_url',
  'run_extension_code',
  'execute_browser_javascript',
  'capture_browser_screenshot',
  'click_browser_pixel',
  'open_browser_setup',
  'confirm_browser_setup',
] as const;

/**
 * Which CascadeUserInteraction field answers a step's requested interaction (the field of RequestedInteraction that is
 * set; same names on both messages). The app's default is 'permission'.
 */
export function interactionTypeOf(step: Step | undefined): string {
  const ri = step?.requested_interaction;
  if (!ri) return 'permission';
  if (ri.permission) return 'permission';
  if (ri.file_permission) return 'file_permission';
  for (const k of CONFIRM_INTERACTIONS) if (ri[k]) return k;
  if (ri.deploy) return 'deploy';
  if (ri.elicitation) return 'elicitation';
  return 'permission';
}

function readableModelName(slug: string): string {
  const parts = slug.split('-').filter(Boolean);
  const levels = new Set(['low', 'medium', 'high', 'minimal', 'max', 'xhigh']);
  const last = parts[parts.length - 1];
  const level = last && levels.has(last.toLowerCase()) ? last : null;
  const words = (level ? parts.slice(0, -1) : parts).map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
  return level ? `${words} (${level.charAt(0).toUpperCase() + level.slice(1)})` : words;
}

function extractTitleFromSystemMessage(msgText: string): string {
  const clean = msgText.trim();
  if (/^schedule timer/i.test(clean)) return 'Schedule Timer';
  if (/^timer has expired/i.test(clean)) return 'Timer Expired';
  if (/^task completed:/i.test(clean)) return 'Task Completed';
  if (/\[message\]/i.test(clean)) {
    const prefix = clean.slice(0, clean.toLowerCase().indexOf('[message]')).trim().replace(/:$/, '');
    if (prefix && prefix.length <= 40) return prefix;
    return 'System Notification';
  }
  const firstLine = clean.split('\n')[0]?.trim() ?? '';
  const colon = firstLine.indexOf(':');
  if (colon >= 3 && colon <= 40) {
    const candidate = firstLine.slice(0, colon).trim();
    if (candidate.length <= 40) return candidate;
  }
  return firstLine && firstLine.length <= 40 ? firstLine : 'System Notification';
}

const stripFile = uriToPath;

export class TrajectoryEngine {
  /** Model enum name → display name (set by the backend from its model list). */
  modelDisplayName: (id: string) => string = (id) => id;
  /** Cloud model name → listed model enum (set by the backend). */
  modelEnumForCloudName: (name: string) => string | null = () => null;

  artifacts: ArtifactSnapshot[] = [];
  trajectoryId = '';
  conversationId = '';
  isRunning = false;
  isWaitingInteraction = false;
  fullyIdle = true;
  totalStepsLength = 0;
  /** The hub's latest context window reading for the chat (ContextWindowUsage, the context chip); null until sent. */
  contextUsage: any = null;

  readonly userRespondedStepIndices = new Set<number>();

  private completedTurns: ChatTurn[] = [];
  private activeStepsMap = new Map<number, Step>();
  private activeTurnStartStep = 0;
  private pendingUserTurn: UserTurn | null = null;
  private pendingAgentMessages: any[] = [];
  private seenClientTags = new Set<string>();
  /** Finished turn → its ChatMessages (stable identity for unchanged messages; a compacted turn has several). */
  private messageCache = new WeakMap<ChatTurn, ChatMessage[]>();

  /** Rebuild every message on the next toChatMessages (the model list changed: usage pills name the model). */
  invalidateMessages() {
    this.messageCache = new WeakMap();
  }

  // checkpoint steps seen; the ones that arrived live (not with the chat's history) count in liveCheckpoints
  private seenCheckpoints = new Set<number>();
  private liveCheckpoints = 0;
  // checkpoints' full data by step: the live stream sends a checkpoint step without its summary and counts
  private checkpointDetails = new Map<number, any>();
  private checkpointDetailsAsked = new Set<number>();

  /** Checkpoint steps whose full data is still to be read (each is returned once). */
  takeCheckpointsToLoad(): number[] {
    const out: number[] = [];
    for (const i of this.seenCheckpoints) {
      if (this.checkpointDetails.has(i) || this.checkpointDetailsAsked.has(i)) continue;
      this.checkpointDetailsAsked.add(i);
      out.push(i);
    }
    return out;
  }

  /** A checkpoint step's full data arrived: its summary row shows the summary and counts now. */
  applyCheckpointDetails(stepIndex: number, checkpoint: any) {
    this.checkpointDetails.set(stepIndex, checkpoint);
    for (let i = 0; i < this.completedTurns.length; i++) {
      const turn = this.completedTurns[i];
      if (turn.kind !== 'assistant' || !turn.blocks.some((b) => b.kind === 'checkpoint' && b.stepIndex === stepIndex)) continue;
      this.completedTurns[i] = {
        ...turn,
        blocks: turn.blocks.flatMap((b) => {
          if (b.kind !== 'checkpoint' || b.stepIndex !== stepIndex) return [b];
          const nb = checkpointBlock(stepIndex, checkpoint, b.createdAt);
          return nb ? [nb] : [];
        }),
      };
    }
  }

  /** How many compactions finished live since the last call (each ends the "Compacting…" label). */
  takeLiveCheckpoints(): number {
    const n = this.liveCheckpoints;
    this.liveCheckpoints = 0;
    return n;
  }

  /**
   * A local error bubble after the last turn (a message that could not be delivered), like the app's
   * formatStructuredErrorMessage reply. Dropped by the next full sync.
   */
  addLocalError(title: string, userMessage: string, shortError = userMessage) {
    this.cancelRunning();
    this.localErrorCount++;
    this.completedTurns.push({
      kind: 'assistant',
      turnId: `${this.conversationId}_local_error_${this.localErrorCount}`,
      blocks: [{ kind: 'error', stepIndex: this.totalStepsLength + this.localErrorCount, title, userMessage, shortError, fullError: '', errorCode: null, errorId: '' }],
      isStreaming: false,
      tokenUsage: null,
      modelId: null,
    });
  }
  private localErrorCount = 0;

  /** The step with this index, when it is in the active turn (for approvals). */
  activeStep(stepIndex: number): Step | undefined {
    return this.activeStepsMap.get(stepIndex);
  }

  queuedMessages(): QueuedEntry[] {
    const out: QueuedEntry[] = [];
    for (const m of this.pendingAgentMessages) {
      if (!nonBlank(m?.id) || m.hide_from_user) continue;
      let step: Step | null = null;
      try {
        step = m.step_payload ? decodeAs('Step', Buffer.from(m.step_payload, 'base64')) : null;
      } catch {
        step = null;
      }
      const input = step?.user_input;
      if (!input) continue;
      const items = (input.items ?? []).map((i: any) => nonBlank(i.text)).filter(Boolean).join('\n');
      const text = items || input.query || '';
      out.push({
        id: m.id,
        text: (() => {
          const v = parseVoiceTurn(text, input.tags ?? []);
          return v ? v.spoken || v.voiceLine || 'Voice request' : displayUserText(text, `q_${m.id}`).text;
        })(),
        media: input.media ?? [],
        deliveryStrategy: m.delivery_strategy ?? '',
        tags: input.tags ?? [],
      });
    }
    return out;
  }

  hasSeenClientTag(tag: string): boolean {
    return this.seenClientTags.has(tag);
  }

  private applyPendingMessagesUpdate(u: any) {
    const len = Number(u.total_length ?? 0);
    const next: any[] = new Array(len).fill(null);
    this.pendingAgentMessages.forEach((m, i) => {
      if (i < len) next[i] = m;
    });
    (u.indices ?? []).forEach((idx: number, k: number) => {
      if (idx >= 0 && idx < len && k < (u.pending_agent_messages?.length ?? 0)) next[idx] = u.pending_agent_messages[k];
    });
    this.pendingAgentMessages = next.map((m) => m ?? {});
  }

  /** A background task's result (by task id, "task-24") or a subagent's reply ("chat:<id>"), shown on the card that started it too. */
  private taskResults = new Map<string, string>();

  /**
   * Steps the live stream sent without their detail: it asks for the hub's PROD_UI verbosity, which leaves out an
   * edit's diff, a viewed file's content and a picture's data. Their cards say so (ToolCall.detailPending), and only a
   * card the user opens reads its one step in full (askFullStep, applyFullStep): opening a long chat reads nothing
   * more, and only the steps looked at are kept. (App: TrajectoryEngine.kt.)
   */
  private fullSteps = new Map<number, Step>();
  /** The stream's copy of each such step as a fingerprint (stepKey): a full copy is used only for the very same step. */
  private slimStepKeys = new Map<number, string>();
  private fullStepsAsked = new Set<number>();
  /** Steps whose full copy has nothing more either (by stepKey): their cards stop waiting for it. */
  private noDetailSteps = new Map<number, string>();

  /** True once per step, when its full copy is to be read now (false: already asked, or the stream sent it whole). */
  askFullStep(stepIndex: number): boolean {
    if (!this.slimStepKeys.has(stepIndex) || this.fullSteps.has(stepIndex) || this.fullStepsAsked.has(stepIndex)) return false;
    this.fullStepsAsked.add(stepIndex);
    return true;
  }

  /** Reading a step's full copy failed: opening its card again tries again. */
  forgetFullStepAsk(stepIndex: number) {
    this.fullStepsAsked.delete(stepIndex);
  }

  /**
   * A step's full copy arrived: of [candidates], the one that is the same step as the stream's (same stepKey) and
   * really has its detail is kept, and the card shows the diff / file / picture now. When none does (the hub has
   * nothing more, or sent another step) the card stops waiting. False when the step is not one without its detail
   * (the chat moved on). A finished turn gets that step's blocks made again in place; the running turn is made from
   * its steps on every read anyway.
   */
  applyFullStep(stepIndex: number, candidates: Step[]): boolean {
    const key = this.slimStepKeys.get(stepIndex);
    if (key == null) return false;
    const step = candidates.find((c) => c && !isSlimStep(c) && stepKey(c) === key);
    if (step) this.fullSteps.set(stepIndex, step);
    else this.noDetailSteps.set(stepIndex, key);
    if (this.activeStepsMap.has(stepIndex)) return true;
    let target = -1;
    for (let i = this.completedTurns.length - 1; i >= 0 && target < 0; i--) {
      const t = this.completedTurns[i];
      if (t.kind === 'assistant' && t.blocks.some((b) => b.stepIndex === stepIndex)) target = i;
    }
    if (target < 0) return true;
    const turn = this.completedTurns[target] as AssistantTurn;
    let blocks: TurnBlock[];
    if (step) {
      blocks = [];
      this.extractStepBlocks(step, stepIndex, false, blocks);
    } else {
      blocks = turn.blocks
        .filter((b) => b.stepIndex === stepIndex)
        .map((b) => (b.kind === 'tool' ? { ...b, toolCall: { ...b.toolCall, detailPending: false } } : b));
    }
    this.completedTurns[target] = { ...turn, blocks: [...turn.blocks.filter((b) => b.stepIndex !== stepIndex), ...blocks].sort((a, b) => a.stepIndex - b.stepIndex) };
    return true;
  }

  reset(newConversationId = '', force = false) {
    if (!force && this.pendingUserTurn && (!this.conversationId || this.conversationId === newConversationId)) {
      if (newConversationId) this.conversationId = newConversationId;
      this.trajectoryId = '';
      this.userRespondedStepIndices.clear();
      this.activeStepsMap.clear();
      return;
    }
    this.conversationId = newConversationId;
    this.trajectoryId = '';
    this.isRunning = false;
    this.isWaitingInteraction = false;
    this.fullyIdle = true;
    this.totalStepsLength = 0;
    this.pendingAgentMessages = [];
    this.seenClientTags.clear();
    this.contextUsage = null;
    this.activeTurnStartStep = 0;
    this.userRespondedStepIndices.clear();
    this.completedTurns = [];
    this.activeStepsMap.clear();
    this.pendingUserTurn = null;
    this.artifacts = [];
    this.taskResults.clear();
    this.fullSteps.clear();
    this.slimStepKeys.clear();
    this.fullStepsAsked.clear();
    this.noDetailSteps.clear();
    this.seenCheckpoints.clear();
    this.liveCheckpoints = 0;
    this.checkpointDetails.clear();
    this.checkpointDetailsAsked.clear();
  }

  /** Shows the user's prompt at once, before the hub echoes it back. */
  submitUserPrompt(text: string, attachments: ChatAttachment[], convId: string) {
    if (convId) this.conversationId = convId;
    this.finalizeActiveTurn();
    const shown = displayUserText(text, `att_${this.activeTurnStartStep}`);
    this.pendingUserTurn = {
      kind: 'user',
      stepIndex: this.activeTurnStartStep,
      text: shown.text,
      rawText: text,
      attachments: [...attachments, ...shown.cards],
      createdAt: Date.now(),
    };
  }

  cancelRunning() {
    this.isRunning = false;
    const pending = this.pendingUserTurn;
    if (pending && !this.completedTurns.some((t) => t.kind === 'user' && t.stepIndex === pending.stepIndex)) {
      this.completedTurns.push(pending);
    }
    this.pendingUserTurn = null;
  }

  markStepResponded(i: number) {
    this.userRespondedStepIndices.add(i);
  }
  unmarkStepResponded(i: number) {
    this.userRespondedStepIndices.delete(i);
  }

  optimisticUpdateStepStatus(stepIndex: number, status: string, output?: string) {
    const existing = this.activeStepsMap.get(stepIndex);
    if (!existing) return;
    const up = status.toUpperCase();
    const protoStatus =
      up === 'DONE' || up === 'SUCCESS'
        ? S.DONE
        : up === 'RUNNING'
          ? S.RUNNING
          : up === 'ERROR' || up === 'FAILED'
            ? S.ERROR
            : up === 'WAITING' || up === 'PENDING_APPROVAL' || up === 'AWAITING_CHOICE'
              ? S.WAITING
              : up === 'CANCELED' || up === 'REJECTED' || up === 'TERMINATED'
                ? S.CANCELED
                : S.UNSPECIFIED;
    const updated = {
      ...existing,
      status: protoStatus,
      run_command: output != null && existing.run_command ? { ...existing.run_command, stdout: output } : existing.run_command,
    };
    this.activeStepsMap.set(stepIndex, updated);
  }

  ingestAgentStateUpdate(update: any) {
    const convId = nonBlank(update.conversation_id);
    const trajId = nonBlank(update.trajectory_id);
    if (convId) this.conversationId = convId;
    if (trajId) this.trajectoryId = trajId;

    const metas = update.main_trajectory_update?.executor_metadatas_update?.executor_metadatas ?? [];
    const executorMeta = metas[metas.length - 1];
    const liveTerminationReason: string | undefined = executorMeta?.termination_reason;
    const executionError: string | undefined = executorMeta?.execution_error;

    // Hub rule: a conversation is running iff its own `status` is RUNNING (executor metadata may be stale).
    const daemonRunning = update.status === 'CASCADE_RUN_STATUS_RUNNING';
    const daemonIdle = update.status === 'CASCADE_RUN_STATUS_IDLE' || update.fully_idle === true;
    this.fullyIdle = update.fully_idle === true;

    if (update.pending_agent_messages_update) this.applyPendingMessagesUpdate(update.pending_agent_messages_update);
    if (update.context_window_usage) this.contextUsage = update.context_window_usage;

    const stepsUpdate = update.main_trajectory_update?.steps_update;
    const effectiveSteps: Step[] = stepsUpdate?.steps ?? [];
    const effectiveIndices: number[] = stepsUpdate?.indices?.length ? stepsUpdate.indices : effectiveSteps.map((_, i) => i);
    const totalLength = stepsUpdate ? Number(stepsUpdate.total_length ?? 0) : 0;
    if (stepsUpdate) this.totalStepsLength = totalLength;
    for (const s of effectiveSteps) for (const t of s.user_input?.tags ?? []) if (t.startsWith(CLIENT_MSG_TAG_PREFIX)) this.seenClientTags.add(t);

    if (effectiveSteps.length) {
      const isInitialFullSync = effectiveIndices[0] === 0 || (this.completedTurns.length === 0 && this.activeStepsMap.size === 0);
      effectiveSteps.forEach((st, i) => {
        const idx = effectiveIndices[i];
        if (idx == null || st?.type !== T('CHECKPOINT') || st.checkpoint?.intent_only === true || st.status !== S.DONE || this.seenCheckpoints.has(idx)) return;
        this.seenCheckpoints.add(idx);
        // the history (a chat opened, a reconnect) brings old ones: only a new one in a running chat counts
        if (!isInitialFullSync) this.liveCheckpoints++;
      });
      if (isInitialFullSync) this.ingestInitialFullSync(effectiveIndices, effectiveSteps, daemonRunning);
      else this.ingestIncrementalDeltas(effectiveIndices, effectiveSteps, totalLength);
    }

    const frameLastStepError = realError(update.main_trajectory_update?.last_step_error);
    let terminationErrorMsg: string | null = null;
    if (!daemonRunning) {
      switch (liveTerminationReason) {
        case 'EXECUTOR_TERMINATION_REASON_ERROR':
          terminationErrorMsg = nonBlank(executionError) ?? 'Execution encountered an error';
          break;
        case 'EXECUTOR_TERMINATION_REASON_MAX_INVOCATIONS':
          terminationErrorMsg = 'Maximum step limit reached (max generator invocations)';
          break;
        case 'EXECUTOR_TERMINATION_REASON_MAX_FORCED_INVOCATIONS':
          terminationErrorMsg = 'Maximum forced invocation limit reached';
          break;
        case 'EXECUTOR_TERMINATION_REASON_MAX_TOKEN_BUDGET_EXCEEDED':
          terminationErrorMsg = 'Maximum token budget exceeded';
          break;
      }
    }
    const effectiveError =
      frameLastStepError ??
      (terminationErrorMsg ? { user_error_message: terminationErrorMsg, short_error: terminationErrorMsg, full_error: terminationErrorMsg } : null);

    const lastIdx = executorMeta?.last_step_idx;
    const keys = [...this.activeStepsMap.keys()];
    const targetIdx = typeof lastIdx === 'number' && lastIdx >= 0 ? lastIdx : keys.length ? Math.max(...keys) : this.activeTurnStartStep;
    const isTargetInActiveTurn = targetIdx >= this.activeTurnStartStep || this.activeStepsMap.has(targetIdx);

    if (effectiveError && isTargetInActiveTurn) {
      const existingStep = this.activeStepsMap.get(targetIdx);
      if (existingStep && (realError(existingStep.error_message?.error) || realError(existingStep.error))) {
        const curErr = existingStep.error_message?.error ?? existingStep.error;
        const base = curErr ?? effectiveError;
        const enriched = {
          ...base,
          full_error: nonBlank(curErr?.full_error) ?? effectiveError.full_error ?? '',
          short_error: nonBlank(curErr?.short_error) ?? effectiveError.short_error ?? '',
          user_error_message: nonBlank(curErr?.user_error_message) ?? effectiveError.user_error_message ?? '',
          error_code: curErr?.error_code ?? effectiveError.error_code,
          error_id: nonBlank(curErr?.error_id) ?? effectiveError.error_id ?? '',
        };
        this.activeStepsMap.set(targetIdx, { ...existingStep, error_message: { error: enriched, should_show_user: true }, error: enriched });
      } else if (
        ![...this.activeStepsMap.values()].some(
          (s) => realError(s.error_message?.error) || realError(s.error) || s.type === T('ERROR_MESSAGE'),
        )
      ) {
        this.activeStepsMap.set(targetIdx, {
          type: T('ERROR_MESSAGE'),
          status: S.DONE,
          error_message: { error: effectiveError, should_show_user: true },
          error: effectiveError,
        });
      }
    }

    this.isRunning = daemonRunning;
    if (daemonIdle && effectiveSteps.length) this.pendingUserTurn = null;

    let waiting = false;
    for (const [idx, step] of this.activeStepsMap) if (isWaitingStep(step) && !this.userRespondedStepIndices.has(idx)) waiting = true;
    this.isWaitingInteraction = waiting;

    const snaps = update.artifact_snapshots_update?.artifact_snapshots ?? [];
    if (snaps.length) {
      const current = [...this.artifacts];
      for (const snap of snaps) {
        const incoming: ArtifactSnapshot = {
          name: snap.artifact_name ?? '',
          absoluteUri: snap.artifact_absolute_uri ?? '',
          lastEdited: snap.last_edited ? String(snap.last_edited.seconds ?? '') : '',
          summary: snap.artifact_metadata?.summary ?? '',
          requestFeedback: snap.artifact_metadata?.request_feedback === true,
          userFacing: snap.artifact_metadata?.user_facing === true,
        };
        const i = current.findIndex(
          (a) => (a.absoluteUri && a.absoluteUri === incoming.absoluteUri) || (a.name && a.name === incoming.name),
        );
        if (i >= 0) current[i] = incoming;
        else current.push(incoming);
      }
      this.artifacts = current;
    }
  }

  private ingestInitialFullSync(indices: number[], steps: Step[], cascadeRunning: boolean) {
    const savedPending = this.pendingUserTurn;
    this.completedTurns = [];
    this.activeStepsMap.clear();
    this.activeTurnStartStep = 0;
    this.pendingUserTurn = null;

    let currentBlocks: TurnBlock[] = [];
    let currentSteps: Step[] = [];
    let lastUserArrayIndex = -1;
    let hasUserInputStep = false;

    for (let i = 0; i < steps.length; i++) {
      const stepIndex = indices[i] ?? i;
      const step = steps[i];
      if (isUserInput(step)) {
        hasUserInputStep = true;
        if (currentBlocks.length) {
          const prevUserStepIdx = lastUserArrayIndex >= 0 ? (indices[lastUserArrayIndex] ?? lastUserArrayIndex) : -1;
          this.completedTurns.push({
            kind: 'assistant',
            turnId: `${this.conversationId}_${prevUserStepIdx + 1}`,
            blocks: currentBlocks,
            isStreaming: false,
            tokenUsage: this.computeTokenUsage(currentSteps),
            modelId: this.turnModel(currentSteps),
          });
          currentBlocks = [];
          currentSteps = [];
        }
        this.completedTurns.push(this.userTurnOf(step, stepIndex));
        lastUserArrayIndex = i;
        this.activeTurnStartStep = stepIndex + 1;
      } else {
        currentSteps.push(step);
        this.extractStepBlocks(step, stepIndex, false, currentBlocks);
      }
    }

    if (!hasUserInputStep && savedPending) this.pendingUserTurn = savedPending;

    const hasActiveWork =
      cascadeRunning || currentBlocks.some((b) => b.kind === 'tool' && b.toolCall.status === 'PENDING_APPROVAL');
    if (hasActiveWork && currentBlocks.length) {
      const startIdx = lastUserArrayIndex >= 0 ? lastUserArrayIndex + 1 : 0;
      for (let i = startIdx; i < steps.length; i++) this.activeStepsMap.set(indices[i] ?? i, steps[i]);
    } else if (currentBlocks.length) {
      const lastUserStepIdx = lastUserArrayIndex >= 0 ? (indices[lastUserArrayIndex] ?? lastUserArrayIndex) : -1;
      this.completedTurns.push({
        kind: 'assistant',
        turnId: `${this.conversationId}_${lastUserStepIdx + 1}`,
        blocks: currentBlocks,
        isStreaming: false,
        tokenUsage: this.computeTokenUsage(currentSteps),
        modelId: this.turnModel(currentSteps),
      });
    }
  }

  private ingestIncrementalDeltas(indices: number[], steps: Step[], totalLength: number) {
    if (totalLength >= 1 && totalLength <= this.activeStepsMap.size) {
      for (const k of [...this.activeStepsMap.keys()]) if (k >= totalLength) this.activeStepsMap.delete(k);
    }
    for (let i = 0; i < steps.length; i++) {
      const stepIndex = indices[i] ?? this.activeTurnStartStep + i;
      const step = steps[i];
      if (isUserInput(step)) {
        this.finalizeActiveTurn();
        this.pendingUserTurn = null;
        const userTurn = this.userTurnOf(step, stepIndex);
        const existingIdx = this.completedTurns.findIndex((t) => t.kind === 'user' && t.stepIndex === stepIndex);
        if (existingIdx >= 0) this.completedTurns[existingIdx] = userTurn;
        else this.completedTurns.push(userTurn);
        this.activeTurnStartStep = stepIndex + 1;
        this.activeStepsMap.clear();
      } else {
        this.activeStepsMap.set(stepIndex, step);
      }
    }
  }

  private turnModel(steps: Iterable<Step>): string | null {
    let last: string | null = null;
    for (const s of steps) last = this.stepModel(s) ?? last;
    return last;
  }

  private stepModel(step: Step): string | null {
    const meta = step.metadata;
    if (!meta) return null;
    const gen: unknown = meta.generator_model;
    // a model enum newer than this proto copy arrives as a number (Wire: UNSPECIFIED)
    if (typeof gen !== 'string' || !gen || gen.includes('UNSPECIFIED')) return null;
    if (gen !== 'MODEL_GOOGLE_GEMINI_INTERNAL_BYOM') return gen;
    const cloudName = nonBlank(meta.model_info?.display_name) ?? nonBlank(meta.model_info?.model_name);
    if (!cloudName) return null;
    return this.modelEnumForCloudName(cloudName) ?? readableModelName(cloudName);
  }

  private computeTokenUsage(steps: Iterable<Step>): TokenUsage | null {
    const all = [...steps];
    const planner = all.filter((s) => s.type === T('PLANNER_RESPONSE') && s.status === S.DONE && s.metadata?.model_usage);
    const starts = all.map((s) => tsMillis(s.metadata?.created_at) ?? tsMillis(s.metadata?.started_at)).filter((x): x is number => x != null);
    const ends = all
      .map((s) => tsMillis(s.metadata?.completed_at) ?? tsMillis(s.metadata?.finished_generating_at))
      .filter((x): x is number => x != null);
    let durationMs = 0;
    if (starts.length && ends.length) {
      const st = Math.min(...starts);
      const en = Math.max(...ends);
      durationMs = en >= st ? en - st : 0;
    }
    if (!planner.length && durationMs === 0) return null;
    const outputTokens = planner.reduce((a, s) => a + Number(s.metadata?.model_usage?.output_tokens ?? 0), 0);
    const promptTokens = Number(planner[planner.length - 1]?.metadata?.model_usage?.input_tokens ?? 0);
    const cachedTokens = planner.reduce((a, s) => a + Number(s.metadata?.model_usage?.cache_read_tokens ?? 0), 0);
    if (!outputTokens && !promptTokens && !cachedTokens && !durationMs) return null;
    const usageOf = (s: Step) => s.metadata?.model_usage;
    const reasoningTokens = planner.reduce((a, s) => a + Number(usageOf(s)?.thinking_output_tokens ?? 0), 0);
    // what each model call of the reply used, when it took more than one (a reply that ran tools)
    const apiCalls =
      planner.length > 1
        ? planner.map((s) => {
            const u = usageOf(s);
            const requestId = typeof u?.response_id === 'string' && u.response_id.trim() ? u.response_id : null;
            return { input: Number(u?.input_tokens ?? 0), output: Number(u?.output_tokens ?? 0), cacheRead: Number(u?.cache_read_tokens ?? 0), cacheWrite: Number(u?.cache_write_tokens ?? 0), requestId };
          })
        : [];
    return {
      promptTokens,
      outputTokens,
      cachedTokens,
      cacheCreationTokens: 0,
      totalTokens: promptTokens + outputTokens,
      durationMs,
      isEstimated: false,
      ...(reasoningTokens ? { reasoningTokens } : {}),
      ...(apiCalls.length ? { apiCalls } : {}),
    };
  }

  private finalizeActiveTurn() {
    if (!this.activeStepsMap.size) return;
    const blocks: TurnBlock[] = [];
    for (const [idx, step] of [...this.activeStepsMap].sort((a, b) => a[0] - b[0])) this.extractStepBlocks(step, idx, false, blocks);
    if (blocks.length) {
      const turnId = `${this.conversationId}_${this.activeTurnStartStep}`;
      const tokenUsage = this.computeTokenUsage(this.activeStepsMap.values());
      const modelId = this.turnModel(this.activeStepsMap.values());
      let existingIndex = -1;
      for (let i = this.completedTurns.length - 1; i >= 0; i--) {
        const t = this.completedTurns[i];
        if (t.kind === 'assistant' && t.turnId === turnId) {
          existingIndex = i;
          break;
        }
      }
      if (existingIndex >= 0) {
        const ex = this.completedTurns[existingIndex] as AssistantTurn;
        const merged = [...ex.blocks.filter((eb) => !blocks.some((b) => b.stepIndex === eb.stepIndex)), ...blocks].sort(
          (a, b) => a.stepIndex - b.stepIndex,
        );
        this.completedTurns[existingIndex] = { ...ex, blocks: merged, isStreaming: false, tokenUsage: tokenUsage ?? ex.tokenUsage, modelId: modelId ?? ex.modelId };
      } else {
        this.completedTurns.push({ kind: 'assistant', turnId, blocks, isStreaming: false, tokenUsage, modelId });
      }
    }
    this.activeStepsMap.clear();
    this.isWaitingInteraction = false;
  }

  /** Completed turns (cached) + the active turn (rebuilt). */
  getTurns(): ChatTurn[] {
    const pending = this.pendingUserTurn;
    const baseTurns: ChatTurn[] =
      pending && !this.completedTurns.some((t) => t.kind === 'user' && t.stepIndex === pending.stepIndex)
        ? [...this.completedTurns, pending]
        : [...this.completedTurns];

    const nextAssistantStartStep = pending ? this.activeTurnStartStep + 1 : this.activeTurnStartStep;
    const turnId = `${this.conversationId}_${nextAssistantStartStep}`;
    let existingIdx = -1;
    for (let i = baseTurns.length - 1; i >= 0; i--) {
      const t = baseTurns[i];
      if (t.kind === 'assistant' && t.turnId === turnId) {
        existingIdx = i;
        break;
      }
    }

    if (!this.activeStepsMap.size) {
      if ((this.isRunning || pending) && !this.isWaitingInteraction) {
        if (existingIdx >= 0) {
          const ex = baseTurns[existingIdx] as AssistantTurn;
          baseTurns[existingIdx] = { ...ex, isStreaming: true };
          return baseTurns;
        }
        return [...baseTurns, { kind: 'assistant', turnId, blocks: [], isStreaming: true, tokenUsage: null, modelId: null }];
      }
      return baseTurns;
    }

    const activeBlocks: TurnBlock[] = [];
    let waitingFound = false;
    for (const [idx, step] of [...this.activeStepsMap].sort((a, b) => a[0] - b[0])) {
      const stepRunning = step.status === S.RUNNING || step.status === S.PENDING || step.status === S.GENERATING || step.status === S.QUEUED;
      if (isWaitingStep(step) && !this.userRespondedStepIndices.has(idx)) waitingFound = true;
      this.extractStepBlocks(step, idx, stepRunning && this.isRunning, activeBlocks);
    }
    this.isWaitingInteraction = waitingFound;

    const finalBlocks =
      existingIdx >= 0
        ? [
            ...(baseTurns[existingIdx] as AssistantTurn).blocks.filter((eb) => !activeBlocks.some((b) => b.stepIndex === eb.stepIndex)),
            ...activeBlocks,
          ].sort((a, b) => a.stepIndex - b.stepIndex)
        : activeBlocks;

    if (finalBlocks.length || (this.isRunning && !this.isWaitingInteraction)) {
      const activeTurn: AssistantTurn = {
        kind: 'assistant',
        turnId,
        blocks: finalBlocks,
        isStreaming: this.isRunning && !this.isWaitingInteraction,
        tokenUsage: this.computeTokenUsage(this.activeStepsMap.values()),
        modelId: this.turnModel(this.activeStepsMap.values()),
      };
      if (existingIdx >= 0) baseTurns[existingIdx] = activeTurn;
      else baseTurns.push(activeTurn);
    }
    return baseTurns;
  }

  toChatMessages(convId = this.conversationId): ChatMessage[] {
    const turns = this.getTurns();
    const messages: ChatMessage[] = [];
    const seen = new Set<string>();
    for (const turn of turns) {
      const cached = this.messageCache.get(turn);
      if (cached && cached.every((m) => m.conversationId === convId && !seen.has(m.id))) {
        for (const m of cached) {
          seen.add(m.id);
          messages.push(m);
        }
        continue;
      }
      let out: ChatMessage[];
      if (turn.kind === 'user') {
        const uId = `user_${convId}_${turn.stepIndex}`;
        if (seen.has(uId)) continue;
        out = [{
          id: uId,
          conversationId: convId,
          role: 'USER',
          content: turn.text,
          rawContent: turn.rawText,
          toolCalls: [],
          isStreaming: false,
          attachments: turn.attachments,
          stepIndex: turn.stepIndex,
          createdAt: turn.createdAt ?? Date.now(),
          ...(turn.clientMessageId ? { checkpointKey: turn.clientMessageId } : {}),
        }];
      } else {
        out = this.assistantMessages(turn, convId, seen);
      }
      for (const m of out) {
        seen.add(m.id);
        messages.push(m);
      }
      this.messageCache.set(turn, out);
    }
    return messages;
  }

  /**
   * An assistant turn as its messages. Antigravity compacted the chat in it: each checkpoint is a summary row where it
   * happened, between the parts of the reply before and after it (only the last part carries the usage).
   */
  private assistantMessages(turn: AssistantTurn, convId: string, seen: Set<string>): ChatMessage[] {
    const aId = this.assistantId(turn, convId, seen);
    if (!turn.blocks.some((b) => b.kind === 'checkpoint')) return [this.assistantMessage(turn, convId, aId, turn.blocks, turn.isStreaming, true)];
    const out: ChatMessage[] = [];
    let part: TurnBlock[] = [];
    let partId = aId;
    turn.blocks.forEach((block, i) => {
      if (block.kind === 'checkpoint') {
        if (part.length) out.push(this.assistantMessage(turn, convId, partId, part, false, false));
        part = [];
        out.push(checkpointMessage(convId, block));
        partId = `${aId}_after_${block.stepIndex}`;
      } else part.push(block);
      if (i === turn.blocks.length - 1 && part.length) out.push(this.assistantMessage(turn, convId, partId, part, turn.isStreaming, true));
    });
    return out;
  }

  private assistantId(turn: AssistantTurn, convId: string, seen: Set<string>): string {
    let aId = turn.turnId || `asst_${convId}_${this.activeTurnStartStep}`;
    let counter = 1;
    while (seen.has(aId)) aId = `${turn.turnId}_${counter++}`;
    return aId;
  }

  private assistantMessage(turn: AssistantTurn, convId: string, aId: string, blocks: TurnBlock[], streaming: boolean, withUsage: boolean): ChatMessage {
    const thoughts: string[] = [];
    let maxDuration: number | null = null;
    const toolCalls: ToolCall[] = [];
    const parts: string[] = [];
    for (const block of blocks) {
      switch (block.kind) {
        case 'thinking': {
          const t = block.thought.trim();
          const streamTag = block.isStreaming ? ':streaming' : '';
          const durTag = block.durationMs && block.durationMs > 0 ? `:${block.durationMs}` : '';
          if (t) {
            parts.push(`<!-- thought${streamTag}${durTag} -->\n${t}\n<!-- /thought -->`);
            thoughts.push(t);
          }
          if (block.durationMs && block.durationMs > 0) maxDuration = Math.max(maxDuration ?? 0, block.durationMs);
          break;
        }
        case 'text':
          if (block.markdown.trim()) parts.push(block.markdown.trim());
          break;
        case 'tool':
          if (!toolCalls.some((t) => t.stepIndex === block.stepIndex)) {
            toolCalls.push(this.withTaskResult(block.toolCall));
            parts.push(`<!-- tool_call:${block.toolCall.id} -->`);
          }
          break;
        case 'error': {
          const err: Record<string, unknown> = {
            title: block.title,
            userMessage: block.userMessage,
            shortError: block.shortError,
            fullError: block.fullError,
          };
          if (block.errorCode != null) err.errorCode = block.errorCode;
          if (block.errorId) err.errorId = block.errorId;
          parts.push(`<!-- error:${block.stepIndex} -->\n${JSON.stringify(err)}\n<!-- /error -->`);
          break;
        }
        case 'notice': {
          if (!block.content.trim()) break;
          const id = `notice_${block.stepIndex}`;
          if (!toolCalls.some((t) => t.id === id || t.stepIndex === block.stepIndex)) {
            toolCalls.push({
              id,
              name: 'system_notice',
              toolType: 'SYSTEM_NOTIFICATION',
              command: block.title || 'System Notification',
              status: 'SUCCESS',
              output: block.content,
              exitCode: 0,
              stepIndex: block.stepIndex,
              ...(block.linked ? { subagentConversationId: block.linked } : {}),
            });
            parts.push(`<!-- tool_call:${id} -->`);
          }
          break;
        }
      }
    }
    const usage = withUsage && turn.tokenUsage ? (turn.modelId ? { ...turn.tokenUsage, model: this.modelDisplayName(turn.modelId) } : turn.tokenUsage) : null;
    return {
      id: aId,
      conversationId: convId,
      role: 'ASSISTANT',
      content: parts.join('\n\n').trim(),
      thoughtText: thoughts.join('\n\n').trim() || null,
      thoughtDurationMs: maxDuration,
      toolCalls,
      isStreaming: streaming,
      tokenUsage: usage,
      attachments: [],
      createdAt: Date.now(),
      modelId: turn.modelId,
    };
  }

  /**
   * The blocks of one step. A step the stream sent without its detail: its full copy when a card asked for it
   * (applyFullStep), else its cards say the detail is still to be read (opening one reads it; nothing is read before).
   */
  private extractStepBlocks(streamStep: Step, stepIndex: number, isStreaming: boolean, blocks: TurnBlock[]) {
    const full = this.fullSteps.get(stepIndex);
    let step = streamStep;
    if (full && full !== streamStep) {
      if (stepKey(full) === stepKey(streamStep)) step = full;
      else {
        // another step is at this index now (a revert, a run again): the old full copy is not about it
        this.fullSteps.delete(stepIndex);
        this.fullStepsAsked.delete(stepIndex);
      }
    }
    if (step !== streamStep || !isSlimStep(streamStep)) {
      this.extractStepBlocksOf(step, stepIndex, isStreaming, blocks);
      return;
    }
    const key = stepKey(streamStep);
    const prev = this.slimStepKeys.get(stepIndex);
    this.slimStepKeys.set(stepIndex, key);
    if (prev != null && prev !== key) this.fullStepsAsked.delete(stepIndex);
    if (this.noDetailSteps.get(stepIndex) === key) {
      // its full copy had nothing more: the card shows what there is
      this.extractStepBlocksOf(streamStep, stepIndex, isStreaming, blocks);
      return;
    }
    const from = blocks.length;
    this.extractStepBlocksOf(streamStep, stepIndex, isStreaming, blocks);
    for (let i = from; i < blocks.length; i++) {
      const b = blocks[i];
      if (b.kind === 'tool') blocks[i] = { ...b, toolCall: { ...b.toolCall, detailPending: true } };
    }
  }

  private extractStepBlocksOf(step: Step, stepIndex: number, isStreaming: boolean, blocks: TurnBlock[]) {
    if (isUserInput(step)) return;

    // a compaction (`/compact`, or Antigravity's own when the context fills): its summary replaced the steps before
    // it. Intent-only checkpoints just note what the user wants and replace nothing, so they are not shown.
    if (step.type === T('CHECKPOINT') || step.checkpoint != null) {
      const b = checkpointBlock(stepIndex, this.checkpointDetails.get(stepIndex) ?? step.checkpoint ?? {}, tsMillis(step.metadata?.created_at));
      if (b) blocks.push(b);
      return;
    }

    if (step.type === T('PLANNER_RESPONSE') || step.planner_response != null) {
      const thinking = nonBlank(step.planner_response?.thinking);
      const response = nonBlank(step.planner_response?.response);
      const dur = durMillis(step.planner_response?.thinking_duration);
      if (thinking) blocks.push({ kind: 'thinking', stepIndex, thought: thinking, durationMs: dur, isStreaming });
      if (response) blocks.push({ kind: 'text', stepIndex, markdown: response, isStreaming });
      return;
    }

    if (step.type === T('SYSTEM_MESSAGE') || step.system_message != null) {
      const sys = step.system_message;
      const agentMsg = sys?.agent_message;
      const rawText = nonBlank(sys?.message) ?? nonBlank(agentMsg?.content) ?? '';
      // the card's title says who sent it, so the "[Message] timestamp=… sender=…" header goes
      const msgText = rawText.replace(MESSAGE_HEADER, '').trim();
      // who sent it: a background task ("task-3") or another chat (a subagent's reply)
      const sender = nonBlank(agentMsg?.sender);
      const source = agentMsg?.source_metadata;
      const other = nonBlank(source?.conversation_id) ?? nonBlank(source?.tool?.conversation_id);
      const otherChat = other && other !== this.conversationId && other !== this.trajectoryId ? other : null;
      const taskId = sender ? TASK_ID.exec(sender)?.[0] : undefined;
      const title =
        (nonBlank(sys?.render_info?.title) && sys.render_info.title !== 'System' ? sys.render_info.title : null) ??
        nonBlank(agentMsg?.render_details?.message_title) ??
        (taskId ? `Task result · ${taskId}` : null) ??
        (otherChat ? 'Subagent reply' : null) ??
        nonBlank(source?.tool?.title) ??
        extractTitleFromSystemMessage(rawText);
      const hidden = sys?.render_info?.hidden === true || agentMsg?.hide_from_user === true;
      const lower = msgText.toLowerCase();
      const bgStop =
        lower.includes('subagents and background tasks have been stopped') ||
        lower.includes('server restart') ||
        lower.includes('stopped due to server restart');
      // a subagent's reply also on the subagent card that started it, a background task's result on its command card
      if (!bgStop && msgText) {
        if (otherChat) this.taskResults.set(`chat:${otherChat}`, msgText);
        if (taskId) this.taskResults.set(taskId, msgText);
      }
      if (!hidden && !bgStop && msgText) blocks.push({ kind: 'notice', stepIndex, title, content: msgText, linked: otherChat });
      return;
    }

    const stepError = realError(step.error_message?.error) ?? realError(step.error);
    if (step.type === T('ERROR_MESSAGE') || step.status === S.ERROR || stepError) {
      const userMsg = nonBlank(stepError?.user_error_message) ?? 'Agent Execution Error';
      const shortErr = nonBlank(stepError?.short_error) ?? nonBlank(stepError?.model_error_message) ?? '';
      const fullErr = nonBlank(stepError?.full_error) ?? '';
      const code: number | null = stepError?.error_code ?? null;
      const s = shortErr.toLowerCase();
      const u = userMsg.toLowerCase();
      const cancelled = s.includes('cancel') || u.includes('cancel') || u.includes('stopped by user');
      // a problem of the agent itself (sign-in, quota, model, network), not of what the tool did
      const agentTitle = cancelled
        ? null
        : s.includes('auth') || u.includes('auth')
          ? 'Authentication Required'
          : s.includes('quota') || s.includes('credit') || code === 429
            ? 'Quota / Usage Limit Exceeded'
            : s.includes('model not found') || s.includes('unknown model')
              ? 'Model Configuration Error'
              : s.includes('network') || s.includes('connect')
                ? 'Network / Server Connection Error'
                : null;
      // a tool that failed keeps its card (command, output, exit code) with the error added, instead of a generic
      // error notice. When the agent itself hit a problem while the tool ran, the card only says it failed and the
      // notice below it says why.
      if (step.type !== T('ERROR_MESSAGE') && isToolStep(step)) {
        const special = this.specialStepBlock(step, stepIndex);
        const failed = (special?.kind === 'tool' ? special.toolCall : null) ?? this.extractToolCall(step, stepIndex);
        if (failed) {
          const errText = agentTitle
            ? ''
            : [...new Set([stepError?.user_error_message ?? '', shortErr, fullErr].map((x) => x.trim()).filter(Boolean))].join('\n');
          blocks.push({
            kind: 'tool',
            stepIndex,
            toolCall: { ...failed, status: cancelled ? 'TERMINATED' : 'FAILED', output: [failed.output, errText].filter((x) => x.trim()).join('\n\n') },
          });
          if (!agentTitle) return;
        }
      }
      const title = cancelled ? 'Generation Stopped by User' : (agentTitle ?? 'Agent Execution Error');
      blocks.push({
        kind: 'error',
        stepIndex,
        title,
        userMessage: userMsg,
        shortError: shortErr,
        fullError: fullErr,
        errorCode: code,
        errorId: stepError?.error_id ?? '',
      });
      return;
    }

    // steps the agent keeps for itself (no card), and steps that are not tools at all (a row, or their own card)
    if (isInternalStep(step)) return;
    const special = this.specialStepBlock(step, stepIndex);
    if (special) {
      blocks.push(special);
      return;
    }

    const tc = this.extractToolCall(step, stepIndex);
    if (tc) blocks.push({ kind: 'tool', stepIndex, toolCall: tc });
  }

  /**
   * A card with what came back later (TrajectoryEngine.kt patchTaskCards): a subagent card gets its subagent's reply,
   * a command moved to the background (its first line says so) the task's result.
   */
  private withTaskResult(tool: ToolCall): ToolCall {
    if (!this.taskResults.size) return tool;
    if (tool.name === 'subagent' && tool.subagentConversationId) {
      const reply = this.taskResults.get(`chat:${tool.subagentConversationId}`);
      return reply ? { ...tool, output: `${tool.output}\n\n── The subagent's reply ──\n${reply}` } : tool;
    }
    if (tool.toolType !== 'BASH') return tool;
    const head = tool.output.slice(0, 200).split('\n')[0];
    const taskId = TASK_ID.exec(head)?.[0];
    if (!taskId || head !== MOVED_TO_BACKGROUND(taskId)) return tool;
    const result = this.taskResults.get(taskId);
    if (!result) return tool;
    const code = GENERIC_EXIT_CODE.exec(result.slice(0, 300));
    return {
      ...tool,
      output: `${tool.output}\n\n── Result when the task ended ──\n${result}`,
      exitCode: tool.exitCode ?? (code ? Number(code[1]) : null),
    };
  }

  /**
   * Steps that are not plain tools (TrajectoryEngine.kt specialStepBlock): a task boundary, a notice to the user, a wait
   * or a code review answer become a System row; terminal, file-view, file-change and subagent steps get the card of
   * their kind. Null: a normal tool.
   */
  private specialStepBlock(step: Step, stepIndex: number): TurnBlock | null {
    const notice = (title: string, content: string): TurnBlock => ({ kind: 'notice', stepIndex, title, content: content.trim() ? content : title });
    const t = step.task_boundary;
    if (t) {
      const body = [nonBlank(t.task_status), nonBlank(t.task_summary) ?? nonBlank(t.delta_summary)].filter(Boolean).join('\n\n');
      return notice(`Task · ${nonBlank(t.task_name) ?? '…'}`, body);
    }
    const n = step.notify_user;
    if (n) {
      const files = ((n.review_absolute_uris ?? []) as string[]).map((u) => `• ${fileNameOf(u)}`).join('\n');
      return notice('Agent update', [nonBlank(n.notification_content) ?? '', files].filter(Boolean).join('\n\n'));
    }
    if (step.wait) return notice(`Waited ${formatWait(Number(step.wait.duration_ms ?? 0))}`, '');
    const ack = step.code_acknowledgement;
    if (ack) return notice(ack.is_accept ? 'Changes accepted' : 'Changes rejected', nonBlank(ack.written_feedback) ?? '');
    // the rest are tool cards: the base card (status, time, pictures) with their own command and output
    const codeActionName = nonBlank(step.metadata?.tool_call?.name) ?? '';
    const ownCard =
      step.command_status ||
      step.send_command_input ||
      step.read_terminal ||
      step.view_file_outline ||
      step.view_code_item ||
      step.view_content_chunk ||
      (step.code_action && !CODE_ACTION_TOOLS_WITH_CARDS.has(codeActionName)) ||
      step.file_change ||
      step.invoke_subagent ||
      step.browser_subagent;
    if (!ownCard) return null;
    const base = this.extractToolCall(step, stepIndex, true);
    if (!base) return null;
    const path = stepPath(step, step.generic?.args ?? {});
    const card = (name: string, toolType: ToolType, command: string, output: string, extra: Partial<ToolCall> = {}): TurnBlock => ({
      kind: 'tool',
      stepIndex,
      toolCall: {
        ...base,
        name,
        toolType,
        command: command.trim() ? command : name,
        output,
        exitCode: null,
        label: null,
        icon: null,
        filePath: FILE_TOOL_TYPES.has(toolType) ? path : null,
        ...extra,
      },
    });
    const cs = step.command_status;
    if (cs) {
      const out = nonBlank(cs.combined) ?? [cs.stdout, cs.stderr].filter((x: any) => nonBlank(x)).join('\n');
      const done = cs.status === S.DONE;
      return card('command_status', 'BASH', `Checked command ${cs.command_id ?? ''}`.trim(), out, { exitCode: done && cs.exit_code != null ? Number(cs.exit_code) : null });
    }
    const sci = step.send_command_input;
    if (sci) {
      const cmd = sci.terminate ? `Stop command ${sci.command_id ?? ''}`.trim() : String(sci.input ?? '').trim();
      const out = nonBlank(sci.output?.full) ?? nonBlank(sci.output?.truncated) ?? '';
      return card('send_command_input', 'BASH', cmd, out, { exitCode: !sci.running && out && sci.exit_code != null ? Number(sci.exit_code) : null });
    }
    const rt = step.read_terminal;
    if (rt) return card('read_terminal', 'BASH', nonBlank(rt.name) ?? nonBlank(rt.process_id) ?? '', rt.contents ?? '');
    const vfo = step.view_file_outline;
    if (vfo) {
      const out = ((vfo.outline_items ?? []) as string[]).join('\n') || (vfo.contents ?? '');
      return card('view_file_outline', 'VIEW_FILE', `${fileNameOf(vfo.absolute_path_uri ?? '')} (outline)`, out, { firstLine: null });
    }
    const vci = step.view_code_item;
    if (vci) {
      const nodes = ((vci.node_paths ?? []) as string[]).join(', ');
      return card('view_code_item', 'VIEW_FILE', fileNameOf(vci.absolute_uri ?? '') + (nodes ? ` · ${nodes}` : ''), base.output, { firstLine: null });
    }
    const vcc = step.view_content_chunk;
    if (vcc) return card('view_content_chunk', 'VIEW_FILE', `${vcc.document_id ?? ''} #${vcc.position ?? 0}`, base.output, { firstLine: null });
    // the CLI's write_file / edit_file (and other code actions without a card of their own): the file and its diff
    const ca = step.code_action;
    if (ca && !CODE_ACTION_TOOLS_WITH_CARDS.has(codeActionName)) {
      const uri =
        nonBlank(ca.action_spec?.create_file?.path?.absolute_uri) ??
        nonBlank(ca.action_spec?.command?.file_?.absolute_uri) ??
        nonBlank(ca.action_result?.edit?.absolute_uri) ??
        ARG_PATH.exec(step.metadata?.tool_call?.arguments_json ?? '')?.[1] ??
        '';
      const diff = signedDiff(ca.action_result?.edit?.diff?.unified_diff?.lines);
      // a new file: made by create_file, and nothing of an old one removed (an overwrite shows the old lines go)
      const created = !!ca.action_spec?.create_file && !diff.split('\n').some((l) => l.startsWith('-'));
      return card(codeActionName || 'code_action', 'EDIT_FILE', fileNameOf(uri), diff || nonBlank(ca.description) || (ca.code_instruction ?? ''), { createdFile: created });
    }
    const fc = step.file_change;
    if (fc) {
      const created = fc.file_change_type === 'FILE_CHANGE_TYPE_CREATE';
      return card('file_change', 'EDIT_FILE', fileNameOf(fc.absolute_path_uri ?? ''), signedDiff(fc.diff?.unified_diff?.lines) || (fc.instruction ?? ''), { createdFile: created });
    }
    const sub = step.invoke_subagent;
    if (sub) {
      const spec = (sub.subagents ?? [])[0];
      const who = [spec?.role, spec?.type_name, sub.subagent_name].map((x: any) => nonBlank(x)).find(Boolean) ?? '';
      const prompt = nonBlank(sub.prompt) ?? nonBlank(spec?.initial_prompt) ?? '';
      const linked = ((sub.results ?? []) as any[]).map((r) => nonBlank(r?.conversation_id)).find(Boolean) ?? nonBlank(sub.conversation_id) ?? null;
      return card('subagent', 'UNKNOWN', who, prompt || base.output, { subagentConversationId: linked, label: 'Subagent', icon: 'smart_toy' });
    }
    const bs = step.browser_subagent;
    if (bs) {
      const out = [nonBlank(bs.result), nonBlank(bs.task_summary)].filter(Boolean).join('\n\n') || (bs.task ?? '');
      return card('browser_subagent', 'UNKNOWN', nonBlank(bs.task_name) ?? String(bs.task ?? '').slice(0, 80), out, { label: 'Browser agent', icon: 'language' });
    }
    return null;
  }

  /** [force]: a step with its own card (specialStepBlock) always gets a base card, even without a tool name. */
  private extractToolCall(step: Step, stepIndex: number, force = false): ToolCall | null {
    const meta = step.metadata;
    const args: Record<string, string> = step.generic?.args ?? {};
    const typeName: Record<string, string> = {
      [T('RUN_COMMAND')]: 'run_command',
      [T('VIEW_FILE')]: 'view_file',
      [T('CODE_ACTION')]: 'code_action',
      [T('LIST_DIRECTORY')]: 'list_dir',
      [T('GREP_SEARCH')]: 'grep_search',
      [T('FIND')]: 'find',
      [T('SEARCH_WEB')]: 'search_web',
      [T('READ_URL_CONTENT')]: 'read_url',
      [T('READ_RESOURCE')]: 'read_url',
      [T('GENERATE_IMAGE')]: 'generate_image',
      [T('MCP_TOOL')]: 'call_mcp_tool',
      [T('ASK_QUESTION')]: 'ask_question',
      [T('INVOKE_SUBAGENT')]: 'invoke_subagent',
      [T('BROWSER_SUBAGENT')]: 'browser_subagent',
    };
    // how agy itself titles a generic tool (manage_task, schedule, send_message…): "Checked" + "Task: Compile…", an icon
    const render = step.generic?.result?.step_render_info;
    const renderTitle =
      nonBlank(render?.title) ??
      nonBlank(
        (render?.title_parts ?? [])
          .map((p: any) => p?.text ?? '')
          .join('')
          .trim(),
      );
    // bookkeeping steps (checkpoints, conversation history, knowledge items…) have no tool, no title and nothing to show
    if (
      !force &&
      !nonBlank(meta?.tool_call?.name) &&
      !typeName[step.type] &&
      !renderTitle &&
      !nonBlank(meta?.tool_summary) &&
      !nonBlank(meta?.tool_action) &&
      !(
        step.run_command ||
        step.view_file ||
        step.code_action ||
        step.write_to_file ||
        step.list_directory ||
        step.grep_search ||
        step.find ||
        step.search_web ||
        step.read_url_content ||
        step.generate_image ||
        step.mcp_tool ||
        step.invoke_subagent ||
        step.ask_question ||
        step.requested_interaction
      )
    )
      return null;
    const rawName: string =
      nonBlank(meta?.tool_call?.name) ??
      typeName[step.type] ??
      (step.run_command
        ? 'run_command'
        : step.view_file
          ? 'view_file'
          : step.code_action
            ? 'code_action'
            : step.write_to_file
              ? 'write_to_file'
              : step.list_directory
                ? 'list_dir'
                : step.grep_search
                  ? 'grep_search'
                  : step.find
                    ? 'find'
                    : step.search_web
                      ? 'search_web'
                      : step.read_url_content
                        ? 'read_url'
                        : step.generate_image
                          ? 'generate_image'
                          : step.mcp_tool
                            ? 'call_mcp_tool'
                            : step.ask_question || step.requested_interaction?.ask_question
                              ? 'ask_question'
                              : step.invoke_subagent
                                ? 'invoke_subagent'
                                : (nonBlank(meta?.tool_summary) ?? 'tool'));

    const kind = rawName === 'read_file' && step.view_file ? 'view_file' : rawName;
    const toolType: ToolType = (() => {
      switch (kind) {
        case 'run_command':
        case 'bash':
        case 'terminal':
          return 'BASH';
        case 'view_file':
        case 'read_file':
          return 'VIEW_FILE';
        case 'write_file':
        case 'write_to_file':
        case 'replace_file_content':
        case 'multi_replace_file_content':
        case 'edit_file':
        case 'code_action':
        case 'codeaction':
          return 'EDIT_FILE';
        case 'list_dir':
        case 'list_directory':
          return 'LIST_DIR';
        case 'grep_search':
          return 'GREP_SEARCH';
        case 'find':
        case 'find_by_name':
          return 'FIND';
        case 'search_web':
          return 'SEARCH_WEB';
        case 'read_url':
        case 'read_url_content':
        case 'read_resource':
          return 'READ_URL';
        case 'generate_image':
          return 'GENERATE_IMAGE';
        case 'call_mcp_tool':
        case 'mcp_tool':
          return 'MCP';
        case 'ask_choices':
        case 'ask_question':
        case 'user_choice':
          return 'ASK_CHOICE';
        case 'system_notice':
        case 'system_notification':
        case 'system_message':
          return 'SYSTEM_NOTIFICATION';
        default:
          return rawName.startsWith('mcp_') ? 'MCP' : 'UNKNOWN';
      }
    })();

    const fullOutputUri: string | undefined = step.generic?.result?.full_output_uri;
    const runCmd = step.run_command;
    const codeAct = step.code_action;
    const viewF = step.view_file;
    const listDir = step.list_directory;
    const searchW = step.search_web;
    const grepS = step.grep_search;
    const findF = step.find;
    const readUrl = step.read_url_content;
    const genImg = step.generate_image;
    const mcp = step.mcp_tool;
    const askQ = step.ask_question;
    const summary = nonBlank(meta?.tool_summary);
    const diffOf = () => signedDiff(codeAct?.action_result?.edit?.diff?.unified_diff?.lines);

    let command = '';
    let output = '';
    let exitCode: number | null = null;
    let questionnaire: ChoiceQuestionnaire | null = null;
    let subagentConversationId: string | null = null;
    let label: string | null = null;
    let icon: string | null = null;

    let firstLine: number | null = null;
    switch (kind) {
      case 'run_command':
      case 'bash':
      case 'terminal':
        command = nonBlank(runCmd?.command_line) ?? nonBlank(runCmd?.proposed_command_line) ?? args.CommandLine ?? summary ?? 'run_command';
        output = nonBlank(runCmd?.combined_output?.full) ?? runCmd?.stdout ?? '';
        // sent to the background (its result comes later as a "task finished" message)
        if (nonBlank(step.task_details?.id)) {
          const note = MOVED_TO_BACKGROUND(String(step.task_details.id).slice(String(step.task_details.id).lastIndexOf('/') + 1));
          output = output.trim() ? `${note}\n\n${output}` : note;
        }
        exitCode = runCmd ? Number(runCmd.exit_code ?? 0) : null;
        break;
      case 'view_file': {
        const p = stripFile(args.AbsolutePath ?? viewF?.absolute_path_uri ?? '');
        const fileName = baseName(p);
        // 0 is an unset proto field, not a line ("checker.png (lines 0-0)")
        const pos = (v: unknown) => (Number(v) > 0 ? Number(v) : undefined);
        const start = args.StartLine ? Number(args.StartLine) : pos(viewF?.start_line);
        const end = args.EndLine ? Number(args.EndLine) : pos(viewF?.end_line);
        const range = start != null && end != null ? ` (lines ${start}-${end})` : end != null ? ` (lines 1-${end})` : '';
        command = fileName ? `${fileName}${range}` : (summary ?? 'view_file');
        output = nonBlank(viewF?.content) ?? (fullOutputUri ? `[File content at ${fullOutputUri}]` : '');
        // the file's text gets line numbers on the card: its own when it comes numbered, else from the range read
        if (nonBlank(viewF?.content)) {
          const numbered = NumberedLines.strip(output);
          if (numbered) [firstLine, output] = numbered;
          else firstLine = start ?? 1;
        }
        break;
      }
      case 'write_to_file': {
        const p = stripFile(args.TargetFile ?? codeAct?.action_spec?.create_file?.path?.absolute_uri ?? codeAct?.action_result?.edit?.absolute_uri ?? '');
        command = p ? baseName(p) : (summary ?? 'write_to_file');
        output = diffOf() || (args.CodeContent ?? '');
        break;
      }
      case 'replace_file_content': {
        const p = stripFile(args.TargetFile ?? codeAct?.action_spec?.command?.file?.absolute_uri ?? codeAct?.action_result?.edit?.absolute_uri ?? '');
        const start = args.StartLine ? Number(args.StartLine) : codeAct?.action_spec?.command?.line_range?.start_line;
        const end = args.EndLine ? Number(args.EndLine) : codeAct?.action_spec?.command?.line_range?.end_line;
        const range = start != null && end != null ? ` (lines ${start}-${end})` : '';
        command = p ? `${baseName(p)}${range}` : (summary ?? 'replace_file_content');
        output =
          diffOf() ||
          (() => {
            const target = args.TargetContent ?? '';
            const repl = args.ReplacementContent ?? '';
            return target || repl ? `--- Target (${start ?? 1}-${end ?? '?'}):\n${target}\n\n+++ Replacement:\n${repl}` : '';
          })();
        break;
      }
      case 'multi_replace_file_content': {
        const p = stripFile(args.TargetFile ?? codeAct?.action_spec?.command?.file?.absolute_uri ?? codeAct?.action_result?.edit?.absolute_uri ?? '');
        command = p ? `${baseName(p)} (multi-replace)` : (summary ?? 'multi_replace_file_content');
        output = diffOf() || (args.ReplacementChunks ?? '');
        break;
      }
      case 'list_dir': {
        const d = stripFile(args.DirectoryPath ?? listDir?.directory_path_uri ?? '');
        command = d ? baseName(d) : (summary ?? 'list_dir');
        if (listDir?.results?.length) {
          output = listDir.results
            .map((e: any) => `${e.is_dir ? '📁' : '📄'} ${e.name ?? ''}${Number(e.size_bytes ?? 0) > 0 ? ` (${e.size_bytes} B)` : ''}`)
            .join('\n');
        } else if (listDir?.children?.length) output = listDir.children.map((c: string) => `📄 ${c}`).join('\n');
        break;
      }
      case 'grep_search': {
        const query = args.Query ?? grepS?.query ?? '';
        const sp = stripFile(args.SearchPath ?? grepS?.search_path_uri ?? '');
        const pd = sp ? baseName(sp) : '';
        command = query && pd ? `"${query}" in ${pd}` : query || summary || 'grep_search';
        output = grepS?.results?.length
          ? grepS.results.map((r: any) => `${r.relative_path || r.absolute_path || ''}:${r.line_number ?? 0}: ${r.content ?? ''}`).join('\n')
          : grepS
            ? (grepS.raw_output ?? '')
            : '';
        break;
      }
      case 'find':
      case 'find_by_name': {
        const pattern = args.Pattern ?? findF?.pattern ?? '*';
        const dir = baseName(stripFile(args.SearchDirectory ?? findF?.search_directory ?? ''));
        command = dir ? `${pattern} in ${dir}` : `find ${pattern}`;
        output = nonBlank(findF?.truncated_output) ?? (findF ? (findF.raw_output ?? '') : '');
        break;
      }
      case 'search_web': {
        const query = args.query ?? searchW?.query ?? '';
        command = query || summary || 'search_web';
        let o = searchW?.summary?.trim() ? searchW.summary : '';
        if (searchW?.web_documents?.length) {
          if (o) o += '\n\n';
          for (const r of searchW.web_documents) o += `• ${r.title ?? ''} (${r.url ?? ''})\n  ${r.summary || r.text || ''}\n`;
        }
        output = o;
        break;
      }
      case 'read_url':
      case 'read_url_content':
        command = args.Url ?? readUrl?.url ?? summary ?? 'read_url';
        output = nonBlank(readUrl?.web_document?.text) ?? readUrl?.web_document?.summary ?? '';
        break;
      case 'generate_image': {
        command = args.Prompt ?? genImg?.prompt ?? summary ?? 'generate_image';
        const inline = genImg?.generated_media?.inline_data;
        const imgB64 = nonBlank(genImg?.generated_image?.base64_data);
        if (inline) output = `data:${nonBlank(genImg?.generated_media?.mime_type) ?? 'image/png'};base64,${inline}`;
        else if (imgB64) output = `data:${nonBlank(genImg?.generated_image?.mime_type) ?? 'image/png'};base64,${imgB64}`;
        else output = nonBlank(genImg?.generated_media?.uri) ?? nonBlank(genImg?.generated_image?.uri) ?? '';
        break;
      }
      case 'call_mcp_tool': {
        const sName = args.ServerName ?? mcp?.server_name ?? '';
        const tName = args.ToolName ?? mcp?.tool_call?.name ?? '';
        command = sName && tName ? `${sName} / ${tName}` : tName || summary || 'call_mcp_tool';
        output = nonBlank(mcp?.result_string) ?? (mcp?.result_uri ? `[Result at ${mcp.result_uri}]` : '');
        break;
      }
      case 'ask_choices':
      case 'ask_question':
      case 'user_choice': {
        const qs: any[] | undefined = askQ?.questions?.length
          ? askQ.questions
          : step.requested_interaction?.ask_question?.questions?.length
            ? step.requested_interaction.ask_question.questions
            : undefined;
        const title = nonBlank(meta?.tool_action) ?? summary ?? 'Questionnaire';
        if (qs?.length) {
          questionnaire = {
            title: title || 'Clarification & Options',
            description: meta?.tool_action && meta.tool_action !== title ? meta.tool_action : null,
            allowCustomNote: true,
            questions: qs.map((q, i) => ({
              id: String(i + 1),
              prompt: q.question ?? '',
              isMultiSelect: q.is_multi_select === true,
              allowCustomAnswer: true,
              options: (q.options ?? []).map((o: any, j: number) => ({ id: nonBlank(o.id) ?? String(j + 1), label: o.text ?? '' })),
            })),
          };
        }
        command = title;
        const answerOf = (q: any) => {
          const sel: string[] = q.selected_option_ids ?? [];
          const matched = (q.options ?? []).filter((o: any) => sel.includes(o.id) || sel.includes(o.text));
          return q.skipped
            ? 'Skipped'
            : matched.length
              ? matched.map((o: any) => o.text).join(', ')
              : nonBlank(q.write_in_response)
                ? `Other: "${q.write_in_response}"`
                : sel.length
                  ? sel.join(', ')
                  : 'Submitted';
        };
        const completed = (step.completed_interactions ?? [])
          .flatMap((c: any) => c.response?.ask_question?.responses ?? [])
          .filter((r: any) => nonBlank(r.question));
        if (completed.length) output = completed.map((r: any) => `• ${r.question}: ${answerOf(r)}`).join('\n\n');
        else if (qs?.length) {
          const answered = qs.filter((q) => (q.selected_option_ids?.length ?? 0) > 0 || nonBlank(q.write_in_response) || q.skipped);
          output = answered.length
            ? answered.map((q) => `• ${q.question}: ${answerOf(q)}`).join('\n\n')
            : qs.map((q) => `${q.question}\n${(q.options ?? []).map((o: any) => `• ${o.text}`).join('\n')}`).join('\n\n');
        }
        break;
      }
      case 'invoke_subagent': {
        const subs: any[] = step.invoke_subagent?.subagents ?? [];
        const results: any[] = step.invoke_subagent?.results ?? [];
        command =
          subs
            .map((a) => {
              const role = nonBlank(a?.role);
              const type = nonBlank(a?.type_name);
              return role && type ? `${role} (${type})` : (role ?? type ?? '');
            })
            .filter(Boolean)
            .join(', ') ||
          nonBlank(meta?.tool_action) ||
          summary ||
          'Subagent';
        output = subs.map((a) => nonBlank(a?.initial_prompt)).filter(Boolean).join('\n\n---\n\n');
        subagentConversationId = nonBlank(results[0]?.conversation_id);
        break;
      }
      case 'browser_subagent':
        command = nonBlank(args.TaskName) ?? summary ?? nonBlank(meta?.tool_action) ?? 'Browser';
        output = nonBlank(args.Task) ?? '';
        label = 'Browser agent';
        icon = 'language';
        break;
      default: {
        // read_file / write_file (agy CLI tools): the file name, like the other file cards
        const filePathArg = rawName === 'read_file' || rawName === 'write_file' ? nonBlank(args.Path) ?? nonBlank(args.AbsolutePath) : null;
        command = (filePathArg ? baseName(stripFile(filePathArg)) : null) ?? renderTitle ?? nonBlank(meta?.tool_action) ?? summary ?? prettyToolName(rawName);
        label = nonBlank(render?.title_prefix) ?? (renderTitle ? null : prettyToolName(rawName));
        icon = nonBlank(render?.icon);
        const blocks: string[] = (render?.content_blocks ?? []).map((b: any) => nonBlank(b?.markdown) ?? nonBlank(b?.text) ?? '').filter(Boolean);
        const resultMeta = step.generic?.result?.metadata;
        output =
          // the tool's own text result ("Command exited with code N.", file contents, a reply…)
          nonBlank(step.generic?.result?.result) ||
          blocks.join('\n\n') ||
          (resultMeta && typeof resultMeta === 'object' && Object.keys(resultMeta).length
            ? Object.entries(resultMeta)
                .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${typeof v === 'string' ? v : JSON.stringify(v)}`)
                .join('\n')
            : '') ||
          (fullOutputUri ? `[Output at ${fullOutputUri}]` : '');
        const code = GENERIC_EXIT_CODE.exec(output.slice(0, 300));
        if (code) exitCode = Number(code[1]);
        if (rawName === 'read_file' && output) {
          const numbered = NumberedLines.strip(output);
          if (numbered) [firstLine, output] = numbered;
        }
      }
    }
    if (!command.trim()) command = nonBlank(meta?.tool_action) ?? summary ?? rawName;
    // the hub starts a result with when it was made ("Created At: … / Completed At: …"): the card shows the time
    output = output.replace(TIMING_HEADER, '');

    // a call the hub could not run (unknown tool, arguments that are not valid JSON): say so instead of "no output"
    if (!output.trim() && step.status === S.INVALID) {
      const call = nonBlank(mcp?.tool_call?.invalid_json_err) || nonBlank(mcp?.tool_call?.invalid_json_str) ? mcp.tool_call : meta?.tool_call;
      const err = nonBlank(call?.invalid_json_err);
      const raw = nonBlank(call?.invalid_json_str);
      output = err ?? (raw ? `The hub could not read this call's arguments:\n${raw}` : '(The hub could not run this call: unknown tool or bad arguments)');
    }

    const images = toolImages(step, stepIndex);
    const responded = this.userRespondedStepIndices.has(stepIndex);
    let status: string;
    switch (step.status) {
      case S.DONE:
      case S.CLEARED:
        this.userRespondedStepIndices.delete(stepIndex);
        status = 'SUCCESS';
        break;
      case S.ERROR:
      case S.INVALID:
        this.userRespondedStepIndices.delete(stepIndex);
        status = 'FAILED';
        break;
      case S.INTERRUPTED:
        this.userRespondedStepIndices.delete(stepIndex);
        status = 'TERMINATED';
        break;
      case S.CANCELED: {
        this.userRespondedStepIndices.delete(stepIndex);
        const lo = output.toLowerCase();
        status = lo.includes('rejected')
          ? 'REJECTED'
          : lo.includes('terminated') || lo.includes('stopped')
            ? 'TERMINATED'
            : step.requested_interaction
              ? 'REJECTED'
              : 'TERMINATED';
        break;
      }
      case S.WAITING:
        status = responded ? 'RUNNING' : toolType === 'ASK_CHOICE' ? 'AWAITING_CHOICE' : 'PENDING_APPROVAL';
        break;
      case S.RUNNING:
      case S.PENDING:
      case S.GENERATING:
      case S.QUEUED:
        status = toolType === 'ASK_CHOICE' && !responded ? 'AWAITING_CHOICE' : 'RUNNING';
        break;
      default:
        status =
          step.requested_interaction || toolType === 'ASK_CHOICE'
            ? responded
              ? 'RUNNING'
              : toolType === 'ASK_CHOICE'
                ? 'AWAITING_CHOICE'
                : 'PENDING_APPROVAL'
            : 'RUNNING';
    }

    const startMs = tsMillis(meta?.started_at) ?? tsMillis(meta?.created_at);
    const endMs = tsMillis(meta?.completed_at) ?? tsMillis(meta?.finished_generating_at);
    return {
      id: String(stepIndex),
      name: rawName,
      toolType,
      command,
      output,
      status,
      exitCode,
      durationMs: startMs != null && endMs != null && endMs >= startMs ? endMs - startMs : null,
      stepIndex,
      trajectoryId: this.trajectoryId,
      interactionType: interactionTypeOf(step),
      questionnaire,
      ...(subagentConversationId ? { subagentConversationId } : {}),
      ...(label ? { label } : {}),
      ...(icon ? { icon } : {}),
      ...(FILE_TOOL_TYPES.has(toolType) && stepPath(step, args) ? { filePath: stepPath(step, args) } : {}),
      ...(firstLine != null ? { firstLine } : {}),
      ...(images.length ? { images } : {}),
    };
  }

  private userTurnOf(step: Step, stepIndex: number): UserTurn {
    const input = step.user_input;
    const raw = nonBlank(input?.user_response) ?? nonBlank(input?.query) ?? (input?.items ?? []).map((i: any) => nonBlank(i.text)).filter(Boolean).join('\n');
    const shown = displayUserText(raw, `att_${stepIndex}`);
    const voice = parseVoiceTurn(raw, input?.tags ?? []);
    const clientMessageId = ((input?.tags ?? []) as string[]).find((t) => t.startsWith(CLIENT_MSG_TAG_PREFIX))?.slice(CLIENT_MSG_TAG_PREFIX.length) || null;
    if (voice) {
      return {
        kind: 'user',
        stepIndex,
        text: voice.spoken || voice.voiceLine || 'Voice request',
        rawText: raw,
        attachments: this.userAttachments(input, stepIndex).filter((a) => !a.isAudio),
        createdAt: tsMillis(step.metadata?.created_at) || null,
        clientMessageId,
      };
    }
    return {
      kind: 'user',
      stepIndex,
      text: shown.text,
      rawText: raw,
      attachments: [...this.userAttachments(input, stepIndex), ...shown.cards],
      createdAt: tsMillis(step.metadata?.created_at) || null,
      clientMessageId,
    };
  }

  private userAttachments(input: any, stepIndex: number): ChatAttachment[] {
    if (!input) return [];
    const list: ChatAttachment[] = [];
    (input.media ?? []).forEach((m: any, idx: number) => {
      const mime: string = m.mime_type ?? '';
      const uri = stripFile(m.uri ?? '');
      const b64: string = m.inline_data ?? '';
      if (!mime && !uri && !b64) return;
      const isAud = mime.startsWith('audio/') || /\.(m4a|mp3|wav|ogg)$/i.test(uri);
      const isImg = mime.startsWith('image/') || /\.(png|jpe?g|webp|gif|svg)$/i.test(uri);
      const dur = Math.floor(Number(m.duration_seconds ?? 0));
      const name =
        nonBlank(m.display_name) && !m.display_name.startsWith('attachment_')
          ? m.display_name
          : (nonBlank(m.description) ??
            (isAud ? (dur > 0 ? `Voice Note (${Math.floor(dur / 60)}:${String(dur % 60).padStart(2, '0')})` : 'Voice Note') : isImg ? 'Image' : `attachment_${idx}`));
      list.push({
        id: `att_${stepIndex}_${idx}`,
        name,
        path: uri,
        isImage: isImg,
        isAudio: isAud,
        size: 0,
        durationSeconds: dur,
        mimeType: mime || (isAud ? 'audio/mp4' : isImg ? 'image/jpeg' : ''),
        base64: b64 || null,
      });
    });
    (input.images ?? []).forEach((img: any, idx: number) => {
      const uri = stripFile(img.uri ?? '');
      const b64: string = img.base64_data ?? '';
      if (!uri && !b64) return;
      list.push({
        id: `att_${stepIndex}_img_${idx}`,
        name: nonBlank(img.caption) ?? 'Image',
        path: uri,
        isImage: true,
        isAudio: false,
        size: 0,
        mimeType: nonBlank(img.mime_type) ?? 'image/jpeg',
        base64: b64 || null,
      });
    });
    return list;
  }
}
