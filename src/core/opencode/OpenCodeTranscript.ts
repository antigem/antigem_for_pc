// Port of the app's OpenCodeTranscript.kt: one OpenCode chat as the chat UI shows it. OpenCode's v2 messages
// (`GET /session/{id}/message`) and its live events (`/event`) describe the same thing — user prompts, assistant steps
// made of text / reasoning / tool parts — so both are folded into the same model here and rendered into ChatMessages.
// Consecutive assistant steps after a prompt become one assistant message (like a Claude turn), with their usage summed.
//
// Unchanged messages keep their ChatMessage object between renders (each Msg carries a revision), so the host never
// re-sends them to the views.
import type { ApiCallUsage, ChatAttachment, ChatMessage, ChoiceOption, ChoiceQuestion, ChoiceQuestionnaire, TokenUsage, ToolActionView, ToolCall, ToolType } from '../../../shared/model';
import { NumberedLines } from '../numberedLines';
import { displayUserText } from '../text';
import { arr, bool, modelRef, num, obj, str, type Json } from './common';

type PartKind = 'TEXT' | 'REASONING' | 'TOOL';

/**
 * A tool's metadata, as far as the card shows it: the signal that killed a shell, the id of a shell left running in the
 * background, a code-mode run (execute) that failed although its status says completed, a cut output (and where the
 * whole of it is), the calls a code-mode run made, an edit's diff (metadata.files[].patch), a subagent's child chat.
 */
export interface ToolMeta {
  signal: string | null;
  backgroundShell: string | null;
  failed: boolean;
  truncated: boolean;
  truncatedPath: string | null;
  innerCalls: string[];
  diff: string | null;
  /** A subagent call's child session (metadata.sessionID). */
  childSession: string | null;
}

/** The tool name of the system cards made from OpenCode's own messages (see noticeMsg). */
export const SYSTEM_TOOL = 'system_notice';
const SUBAGENT_TOOLS = new Set(['subagent', 'task', 'agent']);
const READ_TOOLS = new Set(['read', 'view']);

class Part {
  text = '';
  streaming = false;
  // tool
  toolName = '';
  toolStatus = 'RUNNING';
  toolInput: Json = {};
  toolOutput = '';
  toolError: string | null = null;
  startedAt: number | null = null;
  endedAt: number | null = null;
  exitCode: number | null = null;
  /** The `question` tool's answers, one list per question (its metadata.answers). */
  toolAnswers: string[][] | null = null;
  /** Waiting for a permission reply (status shown as such; the request itself is in pendingPermissions). */
  awaitingPermission = false;
  /** The shell command a running `shell` tool waits on (OpenCode's /api/shell id, from the tool's metadata). */
  shellID: string | null = null;
  /** Stopped from its card: its failure shows as stopped. */
  stopped = false;
  /** How long the call waited before it ran (stored chats: time.ran − time.created). */
  waitedMs: number | null = null;
  /** What the tool's metadata tells beyond its text (stored and live alike). */
  toolMeta: ToolMeta | null = null;
  /** Pictures in the result (an image read). */
  toolImages: ChatAttachment[] = [];
  /** A notice about another chat (a subagent's result): its card links there. */
  linkedSession: string | null = null;
  /**
   * A read whose toolOutput had its line numbers taken off when it arrived (keepReadLines): the number of its first
   * line, and how many lines it has.
   */
  readFirstLine: number | null = null;
  readLineCount = 0;
  constructor(
    readonly key: string,
    readonly kind: PartKind,
  ) {}
}

class Msg {
  rev = 0;
  // user
  text = '';
  attachmentNames: string[] = [];
  /** Images sent with the prompt, shown as previews (OpenCode keeps their data with the message). */
  images: ChatAttachment[] = [];
  // assistant
  parts: Part[] = [];
  model: string | null = null;
  agent: string | null = null;
  inputTokens = 0;
  outputTokens = 0;
  reasoningTokens = 0;
  cacheRead = 0;
  cacheWrite = 0;
  cost = 0;
  completed: number | null = null;
  finish: string | null = null;
  error: string | null = null;
  errorTitle: string | null = null;
  /** The provider rejected the account (expired sign-in, invalid key): the card offers to reconnect. */
  errorAuth = false;
  /** The user message was sent from here and is not confirmed by OpenCode yet. */
  pending = false;
  /** Made here (a prompt just sent, an error card): kept until the stored history has it. */
  local = false;
  constructor(
    readonly id: string,
    /** notice: only a system card (a background result, a model / agent switch), shown with the replies around it */
    readonly role: 'user' | 'assistant' | 'summary' | 'notice',
    public created: number,
  ) {}
}

export interface Permission {
  id: string;
  sessionId: string;
  action: string;
  resources: string[];
  save: string[];
  toolCallId: string | null;
  messageId: string | null;
  metadata: Json;
}

export interface Form {
  id: string;
  sessionId: string;
  title: string;
  fields: Json[];
}

/** Retries of a busy / rate-limited provider before the turn is stopped (OpenCode itself keeps going). */
export const MAX_RETRIES = 3;

const UNSAFE_ID = /[^A-Za-z0-9_-]/g;
/** Tool ids as the chat renderer's markers accept them (some providers use ':' or '.'). */
export const safeId = (raw: string) => raw.replace(UNSAFE_ID, '_');
export const formToolId = (formId: string) => `form_${safeId(formId)}`;

const strings = (a: Json[]) => a.filter((x) => typeof x === 'string' || typeof x === 'number').map(String);

export class OpenCodeTranscript {
  private messages = new Map<string, Msg>();
  readonly pendingPermissions = new Map<string, Permission>();
  readonly pendingForms = new Map<string, Form>();
  private revCounter = 0;
  private formsRev = 0;
  /** Tool parts (by key) stopped from their card. */
  private stoppedKeys = new Set<string>();
  private cache = new Map<string, { key: string; msg: ChatMessage }>();
  /** A background shell's result (by shell id), shown on the card of the command that started it too. */
  private shellResults = new Map<string, string>();
  /** A background subagent's result (by its child session), shown on the subagent card too. */
  private subagentResults = new Map<string, string>();
  /** Ids of the live notices (the reloaded history replaces them with the stored ones). */
  private liveNotices = 0;

  /** A turn is running (OpenCode's execution.started … succeeded / failed / interrupted). */
  isTurnActive = false;
  /** Last retry notice while the provider is busy ("The provider is busy — retry 2 of 3: overloaded"). */
  retryNotice: string | null = null;
  compacting = false;
  lastTitle: string | null = null;
  /** Retries OpenCode scheduled in the current turn (provider busy / rate limited). */
  retries = 0;
  /** The last retry's reason (shown when giving up). */
  lastRetryError = '';

  constructor(public sessionId = '') {}

  private touch(m: Msg | null | undefined) {
    if (m) m.rev = ++this.revCounter;
  }
  private touchAll() {
    for (const m of this.messages.values()) this.touch(m);
  }

  reset(id: string) {
    this.sessionId = id;
    this.messages.clear();
    this.shellResults.clear();
    this.subagentResults.clear();
    this.pendingPermissions.clear();
    this.pendingForms.clear();
    this.formsRev++;
    this.stoppedKeys.clear();
    this.cache.clear();
    this.isTurnActive = false;
    this.retryNotice = null;
    this.compacting = false;
    this.lastTitle = null;
  }

  get isEmpty() {
    return this.messages.size === 0;
  }

  // ------------------------------------------------------------------ history

  /** Replaces everything with the stored messages (`items` newest or oldest first, both work). */
  loadHistory(items: Json[], active: boolean) {
    // prompts sent a moment ago (and local error cards) that the stored list does not show yet stay visible
    const storedIds = new Set(items.map((m) => str(m, 'id')).filter(Boolean));
    const keep = [...this.messages.values()].filter((m) => (m.local || m.pending) && !storedIds.has(m.id));
    this.messages.clear();
    this.shellResults.clear();
    this.subagentResults.clear();
    const sorted = [...items].sort((a, b) => (num(obj(a, 'time'), 'created') ?? 0) - (num(obj(b, 'time'), 'created') ?? 0) || (str(a, 'id') ?? '').localeCompare(str(b, 'id') ?? ''));
    for (const m of sorted) this.applyStored(m);
    if (keep.length) {
      const merged = [...this.messages.values(), ...keep].sort((a, b) => a.created - b.created);
      this.messages.clear();
      for (const m of merged) this.messages.set(m.id, m);
    }
    this.isTurnActive = active;
    if (!active) {
      for (const msg of this.messages.values())
        for (const part of msg.parts) {
          part.streaming = false;
          if (part.kind === 'TOOL' && part.toolStatus === 'RUNNING') part.toolStatus = 'TERMINATED';
        }
    }
    // commands stopped from their card stay shown as stopped
    if (this.stoppedKeys.size) for (const msg of this.messages.values()) for (const part of msg.parts) if (this.stoppedKeys.has(part.key)) part.stopped = true;
    this.touchAll();
  }

  private applyStored(m: Json) {
    const id = str(m, 'id');
    if (!id) return;
    const created = num(obj(m, 'time'), 'created') ?? 0;
    switch (str(m, 'type')) {
      case 'user': {
        const msg = new Msg(id, 'user', created);
        msg.text = str(m, 'text') ?? str(obj(m, 'payload'), 'text') ?? '';
        const files = (Array.isArray(m.files) ? m.files : arr(obj(m, 'payload'), 'files')).filter((f: Json) => f && typeof f === 'object');
        // a stored file is {data (base64), mime, source, name}: images become previews, the rest a name
        msg.images = files
          .map((f: Json, i: number) => {
            const mime = str(f, 'mime') ?? '';
            const data = str(f, 'data') ?? '';
            if (!mime.startsWith('image/') || !data) return null;
            return { id: `${id}_img_${i}`, name: str(f, 'name') ?? 'image', path: '', isImage: true, isAudio: false, size: 0, mimeType: mime, base64: data } satisfies ChatAttachment;
          })
          .filter((x: ChatAttachment | null): x is ChatAttachment => x != null);
        msg.attachmentNames = files
          .filter((f: Json) => !((str(f, 'mime') ?? '').startsWith('image/') && str(f, 'data')))
          .map((f: Json) => str(f, 'name') ?? str(f, 'uri')?.split(/[\\/]/).pop())
          .filter((x: string | undefined): x is string => !!x);
        this.messages.set(id, msg);
        break;
      }
      case 'assistant': {
        const msg = new Msg(id, 'assistant', created);
        msg.model = modelRef(obj(m, 'model'));
        msg.agent = str(m, 'agent') ?? null;
        msg.completed = num(obj(m, 'time'), 'completed') ?? null;
        msg.finish = str(m, 'finish') ?? null;
        this.applyTokens(msg, obj(m, 'tokens'), num(m, 'cost'));
        const err = obj(m, 'error');
        if (err) this.setError(msg, err);
        // the provider failed and OpenCode tried again: say so (live it was only a passing notice)
        const retry = obj(m, 'retry');
        if (retry) msg.parts.push(noticePart(`retry:${id}`, `Retried (attempt ${Math.trunc(num(retry, 'attempt') ?? 2)})`, str(obj(retry, 'error'), 'message') ?? '', 'SUCCESS'));
        let textN = 0;
        let reasoningN = 0;
        for (const co of arr(m, 'content')) {
          if (!co || typeof co !== 'object') continue;
          switch (str(co, 'type')) {
            case 'text': {
              const p = new Part(`text:${textN++}`, 'TEXT');
              p.text = str(co, 'text') ?? '';
              msg.parts.push(p);
              break;
            }
            case 'reasoning': {
              const p = new Part(`reasoning:${reasoningN++}`, 'REASONING');
              p.text = str(co, 'text') ?? '';
              msg.parts.push(p);
              break;
            }
            case 'tool': {
              const p = new Part(`tool:${str(co, 'id')}`, 'TOOL');
              p.toolName = str(co, 'name') ?? '';
              const state = obj(co, 'state');
              const input = obj(state, 'input');
              if (input) p.toolInput = input;
              p.toolOutput = contentText(arr(state, 'content'));
              const st = str(state, 'status');
              p.toolStatus = st === 'completed' ? 'SUCCESS' : st === 'error' || st === 'failed' ? 'FAILED' : 'RUNNING';
              const e = obj(state, 'error');
              if (e) {
                p.toolError = str(e, 'message') ?? null;
                if (p.toolStatus === 'RUNNING') p.toolStatus = 'FAILED';
              }
              const md = obj(state, 'metadata');
              p.toolAnswers = answersOf(md);
              p.shellID = str(md, 'shellID') ?? null;
              const exit = num(md, 'exit');
              if (exit != null) p.exitCode = Math.trunc(exit);
              p.toolMeta = toolMetaOf(md);
              p.toolImages = contentImages(arr(state, 'content'), p.key);
              keepReadLines(p);
              const time = obj(co, 'time');
              const ran = num(time, 'ran');
              const made = num(time, 'created');
              p.startedAt = ran ?? made ?? null;
              p.waitedMs = ran != null && made != null && ran - made > 0 ? ran - made : null;
              p.endedAt = num(time, 'completed') ?? null;
              msg.parts.push(p);
              break;
            }
          }
        }
        this.messages.set(id, msg);
        break;
      }
      case 'idle': {
        // a failed run leaves its error on the idle marker
        if (str(m, 'outcome') === 'failed') {
          const err = obj(m, 'error');
          const last = this.lastAssistant();
          if (err && last) this.setError(last, err);
        }
        break;
      }
      // background results, subagent results, model / agent switches: a system card each
      case 'synthetic':
        this.messages.set(id, this.syntheticNotice(id, created, m));
        break;
      case 'system':
        // instruction updates ("Today's date is…", AGENTS.md changed) come with every prompt: not shown
        if (str(obj(m, 'metadata'), 'notice') !== 'instructions') this.messages.set(id, noticeMsg(id, created, str(m, 'description') ?? 'System note', str(m, 'text') ?? ''));
        break;
      case 'model-switched':
        this.messages.set(id, switchNotice(id, created, 'Model', modelRef(obj(m, 'previous')), modelRef(obj(m, 'model'))));
        break;
      case 'agent-switched':
        this.messages.set(id, switchNotice(id, created, 'Agent', str(m, 'previous') ?? null, str(m, 'agent') ?? null));
        break;
      case 'compaction':
      case 'summary': {
        const msg = new Msg(id, 'summary', created);
        msg.text = str(m, 'text') ?? str(m, 'summary') ?? 'The conversation was compacted.';
        this.messages.set(id, msg);
        break;
      }
    }
  }

  // ------------------------------------------------------------------ live events

  /** The prompt was sent from here: shown at once (OpenCode confirms it with the same id). */
  addLocalPrompt(id: string, text: string, attachmentNames: string[], images: ChatAttachment[] = []) {
    const msg = new Msg(id, 'user', Date.now());
    msg.text = text;
    msg.attachmentNames = attachmentNames;
    msg.images = images;
    msg.pending = true;
    msg.local = true;
    this.touch(msg);
    this.messages.set(id, msg);
    this.isTurnActive = true;
    this.retries = 0;
    this.touch(this.lastAssistant());
  }

  /** The prompt the assistant message `assistantId` answers (the user message right before its turn). */
  promptBefore(assistantId: string): { id: string; text: string; local: boolean } | null {
    let lastUser: Msg | null = null;
    for (const m of this.messages.values()) {
      if (m.id === assistantId) return lastUser ? { id: lastUser.id, text: lastUser.text, local: lastUser.local } : null;
      if (m.role === 'user') lastUser = m;
    }
    return null;
  }

  userMessage(id: string): { id: string; text: string; local: boolean } | null {
    const m = this.messages.get(id);
    return m && m.role === 'user' ? { id: m.id, text: m.text, local: m.local } : null;
  }

  /** The user's prompts in this chat, oldest first (as sent: hidden blocks included). */
  userPrompts(): string[] {
    return [...this.messages.values()].filter((m) => m.role === 'user').map((m) => m.text);
  }

  /**
   * The turn waits for the model itself: no command or tool is running, nothing waits for the user. Only then does a
   * long silence mean the provider is stuck.
   */
  get isWaitingOnModel(): boolean {
    return (
      this.isTurnActive &&
      this.pendingPermissions.size === 0 &&
      this.pendingForms.size === 0 &&
      !this.compacting &&
      ![...this.messages.values()].some((m) => m.parts.some((p) => p.kind === 'TOOL' && p.toolStatus === 'RUNNING' && !p.awaitingPermission))
    );
  }

  setNotice(text: string | null) {
    this.retryNotice = text;
  }

  removeLocalPrompt(id: string) {
    if (this.messages.get(id)?.pending) this.messages.delete(id);
  }

  /** Removes a prompt shown before OpenCode had it (a command: OpenCode adds its own message for it). */
  dropLocal(id: string) {
    if (this.messages.get(id)?.local) this.messages.delete(id);
  }

  /** Applies one event of this session; returns true when something visible changed. */
  apply(type: string, d: Json): boolean {
    switch (type) {
      case 'session.execution.started':
        this.isTurnActive = true;
        this.retryNotice = null;
        this.retries = 0;
        this.touch(this.lastAssistant());
        return true;
      case 'session.execution.succeeded':
      case 'session.idle':
      case 'session.execution.interrupted':
        this.endTurn(null);
        return true;
      case 'session.execution.failed':
        this.endTurn(obj(d, 'error') ?? null);
        return true;
      case 'session.inbox.enqueued': {
        const id = str(d, 'inboxID');
        if (!id) return false;
        const item = obj(d, 'item');
        if (str(item, 'type') !== 'user') return false;
        const existing = this.messages.get(id);
        if (existing) {
          existing.pending = false;
          this.touch(existing);
          return true;
        }
        const msg = new Msg(id, 'user', Date.now());
        msg.text = str(obj(item, 'payload'), 'text') ?? '';
        this.touch(msg);
        this.messages.set(id, msg);
        return true;
      }
      case 'session.inbox.delivered': {
        const m = this.messages.get(str(d, 'inboxID') ?? '');
        if (!m) return false;
        m.pending = false;
        this.touch(m);
        return true;
      }
      case 'session.inbox.cancelled':
        return this.messages.delete(str(d, 'inboxID') ?? '');
      case 'session.step.started': {
        this.isTurnActive = true;
        this.retryNotice = null;
        const aid = str(d, 'assistantMessageID');
        if (!aid) return false;
        const msg = this.assistant(aid, num(d, 'started') ?? null);
        msg.model = modelRef(obj(d, 'model')) ?? msg.model;
        msg.agent = str(d, 'agent') ?? msg.agent;
        this.touch(msg);
        return true;
      }
      case 'session.step.ended': {
        const msg = this.messages.get(str(d, 'assistantMessageID') ?? '');
        if (!msg) return false;
        msg.finish = str(d, 'finish') ?? null;
        msg.completed = Date.now();
        this.applyTokens(msg, obj(d, 'tokens'), num(d, 'cost'));
        for (const p of msg.parts) p.streaming = false;
        this.touch(msg);
        return true;
      }
      case 'session.step.failed': {
        const msg = this.messages.get(str(d, 'assistantMessageID') ?? '');
        if (!msg) return false;
        const err = obj(d, 'error');
        if (err) this.setError(msg, err);
        for (const p of msg.parts) p.streaming = false;
        this.touch(msg);
        return true;
      }
      case 'session.text.started':
      case 'session.text.delta':
      case 'session.text.ended':
      case 'session.reasoning.started':
      case 'session.reasoning.delta':
      case 'session.reasoning.ended': {
        const aid = str(d, 'assistantMessageID');
        if (!aid) return false;
        const msg = this.assistant(aid, null);
        const reasoning = type.startsWith('session.reasoning');
        const key = `${reasoning ? 'reasoning:' : 'text:'}${num(d, 'ordinal') ?? 0}`;
        let part = msg.parts.find((p) => p.key === key);
        if (!part) {
          part = new Part(key, reasoning ? 'REASONING' : 'TEXT');
          msg.parts.push(part);
        }
        if (type.endsWith('.started')) part.streaming = true;
        else if (type.endsWith('.delta')) {
          part.text += str(d, 'delta') ?? '';
          part.streaming = true;
        } else {
          const t = str(d, 'text');
          if (t != null) part.text = t;
          part.streaming = false;
        }
        this.touch(msg);
        return true;
      }
      case 'session.tool.input.started':
      case 'session.tool.input.ended':
      case 'session.tool.called':
      case 'session.tool.progress':
      case 'session.tool.success':
      case 'session.tool.failed': {
        const aid = str(d, 'assistantMessageID');
        const toolId = str(d, 'id');
        if (!aid || !toolId) return false;
        const msg = this.assistant(aid, null);
        const key = `tool:${toolId}`;
        let part = msg.parts.find((p) => p.key === key);
        if (!part) {
          part = new Part(key, 'TOOL');
          msg.parts.push(part);
        }
        const name = str(d, 'name');
        if (name) part.toolName = name;
        switch (type) {
          case 'session.tool.input.started':
            part.toolStatus = 'RUNNING';
            part.startedAt = Date.now();
            break;
          case 'session.tool.input.ended': {
            const t = str(d, 'text');
            if (t != null) {
              try {
                const parsed = JSON.parse(t);
                if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) part.toolInput = parsed;
              } catch {
                /* partial input */
              }
            }
            break;
          }
          case 'session.tool.called': {
            const input = obj(d, 'input');
            if (input) part.toolInput = input;
            break;
          }
          case 'session.tool.progress': {
            const md = obj(d, 'metadata');
            const out = str(md, 'output') ?? str(md, 'stdout');
            if (out != null) part.toolOutput = out;
            // the shell tool names its command first ({shellID}): its card can stop or background it
            const shell = str(md, 'shellID');
            if (shell) part.shellID = shell;
            break;
          }
          case 'session.tool.success': {
            part.toolStatus = 'SUCCESS';
            part.awaitingPermission = false;
            part.toolOutput = contentText(arr(d, 'content')) || part.toolOutput;
            const md = obj(d, 'metadata');
            part.toolAnswers = answersOf(md) ?? part.toolAnswers;
            const exit = num(md, 'exit');
            if (exit != null) part.exitCode = Math.trunc(exit);
            part.toolMeta = toolMetaOf(md) ?? part.toolMeta;
            const images = contentImages(arr(d, 'content'), part.key);
            if (images.length) part.toolImages = images;
            keepReadLines(part);
            part.endedAt = Date.now();
            break;
          }
          case 'session.tool.failed':
            part.toolStatus = 'FAILED';
            part.awaitingPermission = false;
            part.toolError = str(obj(d, 'error'), 'message') ?? null;
            part.toolOutput = contentText(arr(d, 'content')) || part.toolOutput;
            part.toolMeta = toolMetaOf(obj(d, 'metadata')) ?? part.toolMeta;
            part.endedAt = Date.now();
            break;
        }
        this.touch(msg);
        return true;
      }
      case 'session.retry.scheduled': {
        // "attempt" is the attempt about to run: attempt 2 is the first retry
        const attempt = num(d, 'attempt');
        this.retries = attempt != null ? Math.trunc(attempt) - 1 : this.retries + 1;
        const why = (str(obj(d, 'error'), 'message') ?? '').slice(0, 160);
        this.retryNotice = `The provider is busy — retry ${this.retries} of ${MAX_RETRIES}${why ? `: ${why}` : ''}`;
        this.lastRetryError = why;
        return true;
      }
      case 'session.compaction.started':
        this.compacting = true;
        return true;
      case 'session.compaction.ended':
      case 'session.compaction.failed':
        this.compacting = false;
        return true;
      case 'session.renamed':
        this.lastTitle = str(d, 'title') ?? null;
        return true;
      case 'permission.asked': {
        const id = str(d, 'id');
        if (!id) return false;
        this.addPermission(permissionOf(d, this.sessionId)!);
        return true;
      }
      case 'permission.replied': {
        const perm = this.pendingPermissions.get(str(d, 'requestID') ?? '');
        if (!perm) return false;
        this.pendingPermissions.delete(perm.id);
        const hit = this.findTool(perm.toolCallId);
        if (hit) {
          hit.part.awaitingPermission = false;
          if (str(d, 'reply') === 'reject') {
            hit.part.toolStatus = 'REJECTED';
            hit.part.endedAt = Date.now();
          }
          this.touch(hit.msg);
        }
        return true;
      }
      case 'form.created': {
        const f = obj(d, 'form');
        const id = str(f, 'id');
        if (!f || !id) return false;
        this.addForm({ id, sessionId: str(f, 'sessionID') ?? this.sessionId, title: str(f, 'title') ?? '', fields: arr(f, 'fields').filter((x) => x && typeof x === 'object') });
        return true;
      }
      case 'form.replied':
      case 'form.cancelled':
        this.removeForm(str(d, 'formID') ?? str(d, 'id') ?? str(obj(d, 'form'), 'id') ?? '');
        return true;
      // the same notices as the stored ones (the reloaded history replaces them)
      case 'session.synthetic': {
        const id = `live_syn_${++this.liveNotices}`;
        this.messages.set(id, this.syntheticNotice(id, Date.now(), d));
        return true;
      }
      case 'session.model.selected': {
        const to = modelRef(obj(d, 'model'));
        if (!to) return false;
        const id = `live_model_${++this.liveNotices}`;
        this.messages.set(id, switchNotice(id, Date.now(), 'Model', modelRef(obj(d, 'previous')), to));
        return true;
      }
      case 'session.agent.selected': {
        const to = str(d, 'agent');
        if (!to) return false;
        const id = `live_agent_${++this.liveNotices}`;
        this.messages.set(id, switchNotice(id, Date.now(), 'Agent', str(d, 'previous') ?? null, to));
        return true;
      }
      default:
        return false;
    }
  }

  /**
   * A synthetic message: a background shell's or image job's result, a subagent's result (linked to its chat), or a
   * note OpenCode put into the chat (plan-mode reminders, a fork notice). A shell's or subagent's result also goes on
   * the card of the call that started it.
   */
  private syntheticNotice(id: string, created: number, m: Json): Msg {
    const md = obj(m, 'metadata');
    const description = str(m, 'description')?.trim() || null;
    const body = (str(m, 'text') ?? '').replace(BACKGROUND_RESULT_TAG, '').trim();
    const state = str(md, 'state');
    const signal = str(md, 'signal') ?? null;
    const exitRaw = num(md, 'exit');
    const exit = exitRaw != null ? Math.trunc(exitRaw) : null;
    const status = state === 'error' || (exit != null && exit !== 0) ? 'FAILED' : state === 'cancelled' || signal != null ? 'TERMINATED' : 'SUCCESS';
    const source = str(md, 'source');
    const title =
      source === 'shell'
        ? `Background shell · ${description ?? str(md, 'shellID') ?? ''}`
        : source === 'subagent'
          ? `Subagent result · ${str(md, 'agent') ?? description ?? 'subagent'}`
          : source === 'generate_image'
            ? 'Image generation result'
            : (description ?? 'System note');
    const note = signal ? `Ended by ${signal}\n\n` : '';
    const child = str(md, 'childID')?.trim() || null;
    if (source === 'subagent' && body && child) {
      this.subagentResults.set(child, body);
      this.touchHolder((meta) => meta.childSession === child);
    }
    const shell = source === 'shell' ? str(md, 'shellID')?.trim() || null : null;
    if (shell) {
      const end = [exit != null ? `Exit code ${exit}` : null, signal ? `Ended by ${signal}` : null].filter((x): x is string => x != null);
      this.shellResults.set(shell, [...end, ...(body ? [body] : [])].join('\n'));
      this.touchHolder((meta) => meta.backgroundShell === shell);
    }
    return noticeMsg(id, created, title, note + body, status, child, exit);
  }

  /** A result came for a call shown earlier: its message is made anew (its card shows the result). */
  private touchHolder(match: (meta: ToolMeta) => boolean) {
    for (const msg of this.messages.values()) if (msg.parts.some((p) => p.toolMeta && match(p.toolMeta))) this.touch(msg);
  }

  addPermission(p: Permission) {
    this.pendingPermissions.set(p.id, p);
    const hit = this.findTool(p.toolCallId);
    if (hit) {
      hit.part.awaitingPermission = true;
      this.touch(hit.msg);
    }
  }

  addForm(f: Form) {
    this.pendingForms.set(f.id, f);
    this.formsRev++;
  }

  removePermission(id: string, rejected: boolean) {
    const perm = this.pendingPermissions.get(id);
    if (!perm) return;
    this.pendingPermissions.delete(id);
    const hit = this.findTool(perm.toolCallId);
    if (hit) {
      hit.part.awaitingPermission = false;
      if (rejected) {
        hit.part.toolStatus = 'REJECTED';
        hit.part.endedAt = Date.now();
      }
      this.touch(hit.msg);
    }
  }

  removeForm(id: string) {
    if (this.pendingForms.delete(id)) this.formsRev++;
  }

  /** A failure found here (could not send, gave up after retries, no answer): an error card at the end. */
  addError(title: string, message: string) {
    const id = `err_${process.hrtime.bigint()}`;
    const msg = new Msg(id, 'assistant', Date.now());
    msg.errorTitle = title;
    msg.error = message;
    msg.local = true;
    this.touch(msg);
    this.messages.set(id, msg);
  }

  private endTurn(error: Json | null) {
    this.isTurnActive = false;
    this.retryNotice = null;
    this.compacting = false;
    for (const msg of this.messages.values()) {
      msg.pending = false;
      for (const p of msg.parts) {
        p.streaming = false;
        if (p.kind === 'TOOL' && p.toolStatus === 'RUNNING') p.toolStatus = 'TERMINATED';
      }
    }
    if (error) {
      const target = this.lastAssistant();
      if (target && target.error == null) this.setError(target, error);
      else if (!target) this.addError(errorTitle(error), str(error, 'message') ?? '');
    }
    this.touchAll();
  }

  private assistant(id: string, started: number | null): Msg {
    let m = this.messages.get(id);
    if (!m) {
      m = new Msg(id, 'assistant', started ?? Date.now());
      this.messages.set(id, m);
    }
    return m;
  }

  private lastAssistant(): Msg | undefined {
    return [...this.messages.values()].reverse().find((m) => m.role === 'assistant');
  }

  private findTool(toolId: string | null): { msg: Msg; part: Part } | null {
    if (!toolId) return null;
    const key = `tool:${toolId}`;
    for (const msg of [...this.messages.values()].reverse()) {
      const part = msg.parts.find((p) => p.key === key);
      if (part) return { msg, part };
    }
    return null;
  }

  /** The running shell command behind a tool card (its card id), if OpenCode named it. */
  shellOf(toolCardId: string): string | null {
    for (const msg of this.messages.values())
      for (const p of msg.parts)
        if (p.kind === 'TOOL' && safeId(p.key.replace(/^tool:/, '')) === toolCardId) return p.toolStatus === 'RUNNING' ? p.shellID : null;
    return null;
  }

  /** A command was stopped from its card: its card says "Stopped" once OpenCode ends it (also after a reload). */
  markStopped(toolCardId: string) {
    for (const msg of this.messages.values())
      for (const p of msg.parts)
        if (p.kind === 'TOOL' && safeId(p.key.replace(/^tool:/, '')) === toolCardId) {
          p.stopped = true;
          this.stoppedKeys.add(p.key);
          this.touch(msg);
        }
  }

  /**
   * The context window as of the last model step (as OpenCode's own footer counts it: every token of the newest reply
   * step that has any); null before the first reply, or when the chat was compacted since.
   */
  contextUsage(): { tokens: number; input: number; cacheRead: number; cacheWrite: number; output: number; model: string | null } | null {
    const all = [...this.messages.values()];
    for (let i = all.length - 1; i >= 0; i--) {
      const m = all[i];
      if (m.role === 'summary') return null;
      if (m.role !== 'assistant' || m.local) continue;
      const output = m.outputTokens + m.reasoningTokens;
      const tokens = m.inputTokens + m.cacheRead + m.cacheWrite + output;
      if (tokens > 0) return { tokens, input: m.inputTokens, cacheRead: m.cacheRead, cacheWrite: m.cacheWrite, output, model: m.model };
    }
    return null;
  }

  private applyTokens(msg: Msg, t: Json | undefined, cost: number | undefined) {
    if (!t) return;
    msg.inputTokens = num(t, 'input') ?? 0;
    msg.outputTokens = num(t, 'output') ?? 0;
    msg.reasoningTokens = num(t, 'reasoning') ?? 0;
    msg.cacheRead = num(obj(t, 'cache'), 'read') ?? 0;
    msg.cacheWrite = num(obj(t, 'cache'), 'write') ?? 0;
    if (cost != null) msg.cost = cost;
  }

  private setError(msg: Msg, err: Json) {
    msg.errorTitle = errorTitle(err);
    msg.error = str(err, 'message') ?? JSON.stringify(err);
    msg.errorAuth = isAuthError(err);
    this.touch(msg);
  }

  // ------------------------------------------------------------------ output

  toChatMessages(conversationId: string): ChatMessage[] {
    const out: ChatMessage[] = [];
    let group: Msg[] = [];
    const all = [...this.messages.values()];
    const flush = (trailing: boolean) => {
      if (group.length) out.push(this.assistantMessage(conversationId, group, trailing));
      group = [];
    };
    for (const m of all) {
      if (m.role === 'user') {
        flush(false);
        out.push(this.cached(`${conversationId}|${m.id}`, `u${m.rev}`, () => {
          // files sent by path are listed in the message's hidden text: shown as cards
          const { text, cards } = displayUserText(m.text, m.id);
          return {
            id: m.id,
            conversationId,
            role: 'USER',
            content: text + (m.attachmentNames.length ? `\n\n📎 ${m.attachmentNames.join(', ')}` : ''),
            toolCalls: [],
            isStreaming: false,
            attachments: [...m.images, ...cards],
            createdAt: m.created,
            // the text as sent ("View full prompt")
            ...(text !== m.text.trim() ? { sentContent: m.text } : {}),
          };
        }));
      } else if (m.role === 'summary') {
        flush(false);
        out.push(
          this.cached(`${conversationId}|${m.id}`, `s${m.rev}`, () => ({
            id: m.id,
            conversationId,
            role: 'SUMMARY',
            content: m.text,
            contextSummary: m.text,
            toolCalls: [],
            isStreaming: false,
            attachments: [],
            createdAt: m.created,
          })),
        );
      } else group.push(m);
    }
    flush(true);
    // forget messages that are gone (reloaded history, removed prompts)
    if (this.cache.size > out.length) {
      const keep = new Set(out.map((m) => `${conversationId}|${m.id}`));
      for (const k of [...this.cache.keys()]) if (!keep.has(k)) this.cache.delete(k);
    }
    return out;
  }

  private cached(id: string, key: string, build: () => ChatMessage): ChatMessage {
    const hit = this.cache.get(id);
    if (hit && hit.key === key) return hit.msg;
    const msg = build();
    this.cache.set(id, { key, msg });
    return msg;
  }

  private assistantMessage(conversationId: string, steps: Msg[], trailing: boolean): ChatMessage {
    // only the reply after the newest prompt streams: right after a new prompt (before its reply has a step) the
    // previous reply is finished and keeps its usage card and actions
    const active = this.isTurnActive && trailing;
    const forms = trailing ? [...this.pendingForms.values()] : [];
    const key = `${steps.map((s) => `${s.id}:${s.rev}`).join(',')}|${active}|${trailing ? this.formsRev : ''}`;
    return this.cached(`${conversationId}|${steps[0].id}`, key, () => this.buildAssistant(conversationId, steps, active, forms));
  }

  private buildAssistant(conversationId: string, steps: Msg[], active: boolean, forms: Form[]): ChatMessage {
    const content: string[] = [];
    const thoughts: string[] = [];
    const tools: ToolCall[] = [];
    let prompt = 0;
    let output = 0;
    let cached = 0;
    let cacheWrite = 0;
    let reasoning = 0;
    let cost = 0;
    let model: string | null = null;
    const calls: ApiCallUsage[] = [];
    const results = { shell: this.shellResults, subagent: this.subagentResults };
    for (const step of steps) {
      model = step.model ?? model;
      for (const p of step.parts) {
        if (p.kind === 'REASONING') {
          const t = p.text.trim();
          if (t) {
            const tag = p.streaming && active ? ':streaming' : '';
            content.push(`<!-- thought${tag} -->\n${t}\n<!-- /thought -->`);
            thoughts.push(t);
          }
        } else if (p.kind === 'TEXT') {
          const t = p.text.trim();
          if (t) content.push(t);
        } else {
          const call = toolCall(p, results);
          if (!tools.some((t) => t.id === call.id)) {
            tools.push(call);
            content.push(`<!-- tool_call:${call.id} -->`);
          }
        }
      }
      if (step.error != null) {
        const err: Record<string, string> = {
          title: step.errorTitle ?? 'OpenCode error',
          userMessage: step.error,
          shortError: step.error,
          fullError: '',
        };
        if (step.errorAuth) err.action = 'opencode_providers';
        content.push(`<!-- error -->\n${JSON.stringify(err)}\n<!-- /error -->`);
      }
      prompt += step.inputTokens;
      output += step.outputTokens + step.reasoningTokens;
      cached += step.cacheRead;
      cacheWrite += step.cacheWrite;
      reasoning += step.reasoningTokens;
      cost += step.cost;
      // each step with tokens is one API call of the reply
      if (step.inputTokens + step.outputTokens + step.cacheRead > 0)
        calls.push({ input: step.inputTokens, output: step.outputTokens + step.reasoningTokens, cacheRead: step.cacheRead, cacheWrite: step.cacheWrite, cost: step.cost > 0 ? step.cost : null });
    }
    // a question (form) is shown as a choice card at the end of the reply
    for (const f of forms) {
      const q = questionnaireOf(f);
      if (!q) continue;
      const id = formToolId(f.id);
      tools.push({ id, name: 'question', toolType: 'ASK_CHOICE', command: f.title || 'Question', status: 'AWAITING_CHOICE', output: '', interactionType: 'opencode', questionnaire: q });
      content.push(`<!-- tool_call:${id} -->`);
    }
    const first = steps[0];
    const started = first.created;
    // the reply's time is its own steps': a notice in it (a background result, a model switch) can come long after
    const own = steps.filter((s) => s.role !== 'notice');
    const timed = own.length ? own : steps;
    const timedFrom = timed[0].created;
    const ends = timed.map((s) => s.completed).filter((c): c is number => c != null);
    const ended = ends.length ? Math.max(...ends) : null;
    const total = prompt + output + cached + cacheWrite;
    const usage: TokenUsage | null =
      active || total === 0
        ? null
        : {
            promptTokens: prompt,
            outputTokens: output,
            cachedTokens: cached,
            cacheCreationTokens: cacheWrite,
            totalTokens: total,
            durationMs: ended != null && ended > timedFrom ? ended - timedFrom : 0,
            isEstimated: false,
            costUsd: cost > 0 ? cost : null,
            model,
            reasoningTokens: reasoning,
            ...(calls.length > 1 ? { apiCalls: calls } : {}),
          };
    const thought = thoughts.join('\n\n').trim();
    return {
      id: first.id,
      conversationId,
      role: 'ASSISTANT',
      content: content.join('\n\n').trim(),
      thoughtText: thought || null,
      toolCalls: tools,
      isStreaming: active,
      tokenUsage: usage,
      attachments: [],
      createdAt: started,
      modelId: model,
    };
  }
}

// ------------------------------------------------------------------ helpers

export function permissionOf(p: Json, fallbackSession = ''): Permission | null {
  const id = str(p, 'id');
  if (!id) return null;
  const src = obj(p, 'source');
  return {
    id,
    sessionId: str(p, 'sessionID') ?? fallbackSession,
    action: str(p, 'action') ?? '',
    resources: strings(arr(p, 'resources')),
    save: strings(arr(p, 'save')),
    toolCallId: str(src, 'id') ?? null,
    messageId: str(src, 'messageID') ?? null,
    metadata: obj(p, 'metadata') ?? {},
  };
}

function isAuthError(err: Json): boolean {
  const type = (str(err, 'type') ?? '').toLowerCase();
  const status = num(err, 'status');
  const text = `${str(err, 'message') ?? ''} ${str(obj(err, 'response'), 'body') ?? ''}`.toLowerCase();
  return (
    type.includes('auth') ||
    status === 401 ||
    status === 403 ||
    ['unauthorized', 'invalid api key', 'invalid_api_key', 'incorrect api key', 'expired', 'not signed in', 'invalid token', 'authentication'].some((s) => text.includes(s))
  );
}

function errorTitle(err: Json): string {
  const type = str(err, 'type') ?? '';
  if (type.includes('rate-limit')) return 'Rate limited';
  if (type.includes('auth')) return 'Not signed in to the provider';
  if (type.startsWith('provider')) return 'Provider error';
  return 'OpenCode error';
}

export function contentText(content: Json[]): string {
  return content
    .filter((c) => c && typeof c === 'object' && str(c, 'type') === 'text')
    .map((c) => str(c, 'text') ?? '')
    .join('\n')
    .trim();
}

export function toolTypeFor(name: string): ToolType {
  switch (name.toLowerCase()) {
    case 'shell':
    case 'bash':
    case 'pty':
    case 'terminal':
      return 'BASH';
    case 'read':
    case 'view':
      return 'VIEW_FILE';
    case 'edit':
    case 'write':
    case 'patch':
    case 'apply_patch':
    case 'multiedit':
      return 'EDIT_FILE';
    case 'glob':
    case 'find':
      return 'FIND';
    case 'grep':
    case 'search':
    case 'codesearch':
      return 'GREP_SEARCH';
    case 'list':
    case 'ls':
      return 'LIST_DIR';
    case 'websearch':
    case 'web_search':
      return 'SEARCH_WEB';
    case 'webfetch':
    case 'fetch':
    case 'web_fetch':
      return 'READ_URL';
    case 'question':
      return 'ASK_CHOICE';
    case 'generate_image':
      return 'GENERATE_IMAGE';
    case SYSTEM_TOOL:
      return 'SYSTEM_NOTIFICATION';
    default:
      return name.includes('_') && !name.startsWith('todo') ? 'MCP' : 'UNKNOWN';
  }
}

export function describeTool(name: string, input: Json): string {
  const s = (...keys: string[]) => {
    for (const k of keys) {
      const v = str(input, k);
      if (v && v.trim()) return v;
    }
    return '';
  };
  const file = (...keys: string[]) => {
    const p = s(...keys);
    return p.split(/[\\/]/).pop() || p;
  };
  let out: string;
  switch (name.toLowerCase()) {
    case 'shell':
    case 'bash':
      out = s('command', 'cmd');
      break;
    case 'read':
    case 'view':
    case 'edit':
    case 'write':
    case 'patch':
    case 'multiedit':
      out = file('path', 'filePath', 'file_path');
      break;
    case 'apply_patch':
      out = 'Apply a patch';
      break;
    case 'glob':
    case 'find':
      out = s('pattern', 'glob');
      break;
    case 'grep':
    case 'search': {
      const where = s('path');
      out = s('pattern', 'query') + (where ? ` in ${where}` : '');
      break;
    }
    case 'list':
    case 'ls':
      out = s('path') || '.';
      break;
    case 'websearch':
    case 'web_search':
      out = s('query');
      break;
    case 'webfetch':
    case 'fetch':
      out = s('url');
      break;
    case 'task':
    case 'agent':
    case 'subagent':
      out = s('description', 'prompt').slice(0, 80) || 'Subagent';
      break;
    case 'todowrite': {
      const todos = arr(input, 'todos').filter((t) => t && typeof t === 'object');
      out = `Todo list (${todos.filter((t) => str(t, 'status') === 'completed').length}/${todos.length} done)`;
      break;
    }
    case 'skill':
      out = s('name', 'id');
      break;
    case SYSTEM_TOOL:
      out = s('description');
      break;
    default: {
      const first = Object.values(input ?? {}).find((v) => typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean');
      out = first != null ? String(first).slice(0, 80) : '';
    }
  }
  return out.trim() ? out : name;
}

export function todoChecklist(input: Json): string {
  return arr(input, 'todos')
    .filter((t) => t && typeof t === 'object')
    .map((t) => `${str(t, 'status') === 'completed' ? '☑' : str(t, 'status') === 'in_progress' ? '◐' : '☐'} ${str(t, 'content') ?? ''}`)
    .join('\n');
}

/** metadata.answers of the `question` tool: one list of picked / typed answers per question. */
function answersOf(md: Json | null): string[][] | null {
  const a = arr(md, 'answers');
  return a.length && a.every(Array.isArray) ? (a as unknown[][]).map((l) => l.map(String)) : null;
}

/**
 * A finished `question` tool as the answered questionnaire (its questions are in the input): the card shows each
 * question with its own answer, from metadata.answers when there, else from the "User has answered…" text.
 */
function answeredQuestion(p: Part): { questionnaire: ChoiceQuestionnaire; output: string } | null {
  const qs = arr(p.toolInput, 'questions').filter((q) => q && typeof q === 'object');
  if (!qs.length) return null;
  const questions: ChoiceQuestion[] = qs.map((q, i) => ({
    id: String(i + 1),
    prompt: str(q, 'question') ?? `Question ${i + 1}`,
    description: str(q, 'header') ?? null,
    isMultiSelect: q.multiple === true,
    options: arr(q, 'options')
      .filter((o) => o && typeof o === 'object')
      .map((o, j) => ({ id: String(j + 1), label: str(o, 'label') ?? '', description: str(o, 'description') ?? null })),
    allowCustomAnswer: true,
  }));
  const output = p.toolAnswers
    ? questions.map((q, i) => `• ${q.prompt}: ${(p.toolAnswers![i] ?? []).join(', ') || 'Skipped'}`).join('\n\n')
    : p.toolOutput;
  return { questionnaire: { title: questions[0].description || 'OpenCode asked', questions, allowCustomNote: false }, output };
}

/**
 * A running shell command's card buttons. OpenCode runs each command as a shell of its own (/api/shell): "Stop" ends
 * only that command (its tool fails and OpenCode goes on with the reply); "Background" lets the running commands go on
 * in the background (POST /session/{id}/background) and OpenCode continues, told when they finish.
 */
const SHELL_ACTIONS: ToolActionView[] = [
  { id: 'stop', label: 'Stop', icon: 'stop', title: 'Stop this command (OpenCode goes on with the reply)', danger: true },
  { id: 'background', label: 'Background', icon: 'move_down', title: 'Let the running commands go on in the background; OpenCode goes on with the reply' },
];
/** A command OpenCode has not named yet: only stopping the whole reply ends it (the stop button). */
const NO_ACTIONS: ToolActionView[] = [];

/** Results of background work, by shell id / child session: shown on the card that started it. */
interface Results {
  shell: Map<string, string>;
  subagent: Map<string, string>;
}

function toolCall(p: Part, results: Results): ToolCall {
  const name = p.toolName.toLowerCase();
  const base = p.awaitingPermission && p.toolStatus === 'RUNNING' ? 'PENDING_APPROVAL' : p.toolStatus;
  const meta = p.toolMeta;
  const done = base === 'SUCCESS' || base === 'FAILED';
  // the metadata knows better than "completed": a shell killed by a signal (or stopped from its card) stopped, a
  // code-mode run that threw failed
  const status = (done && meta?.signal) || (p.stopped && base === 'FAILED') ? 'TERMINATED' : base === 'SUCCESS' && meta?.failed ? 'FAILED' : base;
  const actions = status === 'RUNNING' && toolTypeFor(p.toolName) === 'BASH' ? (p.shellID ? SHELL_ACTIONS : NO_ACTIONS) : null;
  // a new file (OpenCode's write says "Created file…"): its contents as added lines
  const created = name === 'write' && base === 'SUCCESS' && p.toolOutput.startsWith('Created file');
  const content = str(p.toolInput, 'content');
  const body =
    meta?.diff ??
    (created
      ? content
        ? content
            .replace(/\n+$/, '')
            .split(/\r?\n|\r/)
            .map((l) => `+${l}`)
            .join('\n')
        : p.toolOutput
      : toolText(name, p.toolOutput, meta));
  // a read: its output is the text without line numbers already (keepReadLines), the first line number kept
  const readFirst = base === 'SUCCESS' ? p.readFirstLine : null;
  const partialRead = p.toolInput?.offset !== undefined || p.toolInput?.limit !== undefined;
  const notes: string[] = [];
  // it waited (for an approval, or for the calls before it) before it ran (not above a diff: a note line there would
  // be read as a line of the file)
  if (p.waitedMs != null && p.waitedMs >= 3000 && meta?.diff == null && !created) notes.push(`Waited ${formatWait(p.waitedMs)} before it ran`);
  if (meta?.signal) notes.push(`Ended by ${meta.signal}`);
  if (base === 'SUCCESS' && meta?.backgroundShell) {
    const shell = meta.backgroundShell;
    notes.push(results.shell.has(shell) ? `Ran in the background (shell ${shell})` : `Still running in the background (shell ${shell})`);
  }
  if (meta?.truncated) notes.push(meta.truncatedPath ? `Output truncated (full output: ${meta.truncatedPath})` : 'Output truncated');
  if (meta?.innerCalls.length) notes.push(`Tool calls made (${meta.innerCalls.length}):\n${meta.innerCalls.join('\n')}`);
  // notes first: they say how the call really ended, before its (possibly long) output
  let output = notes.join('\n');
  if (body) output += (output ? '\n\n' : '') + body;
  if (p.toolError?.trim() && !body.includes(p.toolError)) output += (output ? '\n' : '') + p.toolError;
  if (!output && name === 'todowrite') output = todoChecklist(p.toolInput);
  // a background subagent's result, and a background shell's, when they came
  const child = meta?.childSession && SUBAGENT_TOOLS.has(name) ? meta.childSession : null;
  const subResult = child ? results.subagent.get(child) : undefined;
  if (subResult) output += `${output ? '\n\n' : ''}── The subagent's result ──\n${subResult}`;
  const shellResult = meta?.backgroundShell ? results.shell.get(meta.backgroundShell) : undefined;
  if (shellResult) output += `${output ? '\n\n' : ''}── Result when the shell ended ──\n${shellResult}`;
  // an answered (or dismissed) question: the questions with their answers; a pending one is the form's card
  const asked = name === 'question' && p.toolStatus !== 'RUNNING' ? answeredQuestion(p) : null;
  if (asked) output = asked.output;
  // a subagent call (and a subagent's result notice) opens the child chat
  const link = p.linkedSession ?? child;
  const filePath = toolPath(name, p.toolInput);
  return {
    ...(asked ? { questionnaire: asked.questionnaire } : {}),
    id: safeId(p.key.replace(/^tool:/, '')),
    name: p.toolName || 'tool',
    toolType: toolTypeFor(p.toolName),
    command: describeTool(p.toolName, p.toolInput) + (readFirst != null && partialRead ? NumberedLines.range(readFirst, p.readLineCount) : ''),
    status,
    output,
    exitCode: p.exitCode,
    durationMs: p.startedAt != null && p.endedAt != null ? Math.max(0, p.endedAt - p.startedAt) : null,
    interactionType: 'opencode',
    ...(actions ? { actions } : {}),
    ...(p.toolImages.length ? { images: p.toolImages } : {}),
    ...(created ? { createdFile: true } : {}),
    ...(link ? { subagentConversationId: link } : {}),
    ...(filePath ? { filePath } : {}),
    // line numbers only when the text starts the output (no note lines before it)
    ...(readFirst != null && !notes.length ? { firstLine: readFirst } : {}),
  };
}

// ------------------------------------------------------------------ notices

/** A system card part: [title] on the card, [body] when it is opened. */
function noticePart(key: string, title: string, body: string, status: string, linked: string | null = null, exit: number | null = null): Part {
  const p = new Part(key, 'TOOL');
  p.toolName = SYSTEM_TOOL;
  p.toolStatus = status;
  p.toolInput = { description: title };
  p.toolOutput = body;
  p.linkedSession = linked;
  p.exitCode = exit;
  return p;
}

/** A message that is only a system card (role notice: shown with the replies around it). */
function noticeMsg(id: string, created: number, title: string, body: string, status = 'SUCCESS', linked: string | null = null, exit: number | null = null): Msg {
  const m = new Msg(id, 'notice', created);
  m.completed = created;
  m.parts.push(noticePart(`tool:${id}`, title, body, status, linked, exit));
  return m;
}

function switchNotice(id: string, created: number, title: string, from: string | null | undefined, to: string | null | undefined): Msg {
  const change = [from, to].filter((x): x is string => !!x).join(' → ');
  return noticeMsg(id, created, `${title}: ${change}`, change);
}

/** The wrapper OpenCode puts around a background result: `<background-result kind=… state=…>` … `</background-result>`. */
const BACKGROUND_RESULT_TAG = /<\/?background-result[^>]*>/g;

// ------------------------------------------------------------------ tool metadata, text, pictures

/** What the card shows of a tool's metadata (see ToolMeta); null when there is nothing. */
export function toolMetaOf(md: Json | null | undefined): ToolMeta | null {
  if (!md) return null;
  const signal = str(md, 'signal')?.trim() || null;
  // a shell sent to the background: its call completed while the shell itself keeps running
  const shellID = str(md, 'shellID')?.trim() || null;
  const backgroundShell = shellID && str(md, 'status') === 'running' ? shellID : null;
  const failed = bool(md, 'error') === true;
  const truncated = bool(md, 'truncated') === true;
  const innerCalls = arr(md, 'toolCalls')
    .filter((c) => c && typeof c === 'object')
    .map((c) => `↳ ${str(c, 'tool') ?? str(c, 'name') ?? '?'} (${str(c, 'status') ?? '?'})`);
  const diff = diffOfFiles(arr(md, 'files'));
  const childSession = str(md, 'sessionID')?.trim() || null;
  if (!signal && !backgroundShell && !failed && !truncated && !innerCalls.length && diff == null && !childSession) return null;
  return { signal, backgroundShell, failed, truncated, truncatedPath: truncated ? str(md, 'outputPath') || null : null, innerCalls, diff, childSession };
}

/**
 * An edit's diff from metadata.files[]: each file's patch from its first hunk on (the "Index:", "====", "---" and "+++"
 * header lines dropped), with the file's name above it when several files changed.
 */
export function diffOfFiles(files: Json[]): string | null {
  const list = files.filter((f) => f && typeof f === 'object' && str(f, 'patch')?.trim());
  if (!list.length) return null;
  const parts: string[] = [];
  for (const f of list) {
    const lines = (str(f, 'patch') ?? '').replace(/\n+$/, '').split('\n');
    const firstHunk = lines.findIndex((l) => l.startsWith('@@'));
    if (firstHunk < 0) continue;
    const body = lines.slice(firstHunk).join('\n');
    parts.push(list.length > 1 ? `▸ ${str(f, 'file') ?? ''}\n${body}` : body);
  }
  return parts.length ? parts.join('\n') : null;
}

/** The pictures of a tool result: its `file` items with an image type (a data uri, or a file / web address). */
export function contentImages(content: Json[], idBase: string): ChatAttachment[] {
  const out: ChatAttachment[] = [];
  content.forEach((c, i) => {
    if (!c || typeof c !== 'object' || str(c, 'type') !== 'file') return;
    const uri = str(c, 'uri') ?? '';
    const mime = str(c, 'mime') ?? uri.replace(/^data:/, '').split(';')[0];
    if (!mime.startsWith('image/')) return;
    const named = (str(c, 'name') ?? '').split('/').pop()?.trim();
    const base = { id: safeId(`${idBase}_img_${i}`), name: named || `image_${i + 1}`, isImage: true, isAudio: false, mimeType: mime, kind: 'image' as const };
    if (uri.startsWith('data:') && uri.includes(';base64,')) {
      const data = uri.slice(uri.indexOf(';base64,') + 8);
      out.push({ ...base, path: '', size: Math.floor((data.length * 3) / 4), base64: data });
    } else if (uri.startsWith('http://') || uri.startsWith('https://')) out.push({ ...base, path: '', size: 0, url: uri });
    else if (uri.startsWith('file://')) out.push({ ...base, path: decodeURIComponent(uri.slice(7)), size: 0 });
    else if (uri.startsWith('/')) out.push({ ...base, path: uri, size: 0 });
  });
  return out;
}

const READ_HEADER = /^Read file [^\n]*\n/;
/** "[Output truncated. Continue reading with offset: 61]" after a part of a file. */
const READ_FOOTER = /\n\[[^\n\]]*]\s*$/;

/** A read's numbered text as [first line number, text]; null when it is not numbered lines. */
export function readLines(output: string): [number, string] | null {
  return NumberedLines.strip(output.replace(READ_HEADER, '').replace(READ_FOOTER, ''));
}

/**
 * A finished read's output ("Read file …, lines 1-23" then numbered lines) as the text alone, its first line number
 * kept: once, when the output arrives, so making the newest reply again on each streaming update parses nothing.
 */
function keepReadLines(p: Part) {
  if (p.toolStatus !== 'SUCCESS' || p.toolImages.length || p.readFirstLine != null || !READ_TOOLS.has(p.toolName.toLowerCase())) return;
  const r = readLines(p.toolOutput);
  if (!r) return;
  p.toolOutput = r[1];
  p.readFirstLine = r[0];
  p.readLineCount = r[1].split('\n').length;
}

const SKILL_TAG = /^\s*<skill_content[^>]*>\s*([\s\S]*?)\s*(?:<\/skill_content>\s*)?$/;
const BACKGROUND_SUBAGENT = /^The subagent is working in the background \(sessionID: ([^)\s]+)\)/;

/**
 * A tool's text as the card shows it: a skill's instructions without their `<skill_content>` wrapper; a shell or a
 * subagent sent to the background says so (instead of OpenCode's instructions to the model about it).
 */
export function toolText(name: string, output: string, meta: ToolMeta | null): string {
  if (name === 'skill') {
    const m = SKILL_TAG.exec(output);
    if (m) return m[1];
  }
  // a shell sent to the background: the card's own note says so; OpenCode's lines to the model are left out
  if (meta?.backgroundShell && output.startsWith('Command moved to the background')) return '';
  if (SUBAGENT_TOOLS.has(name)) {
    const m = BACKGROUND_SUBAGENT.exec(output);
    if (m) return `Running in the background (${meta?.childSession ?? m[1]}). Its result comes as its own card when it is done.`;
  }
  return output;
}

function formatWait(ms: number): string {
  return ms >= 60_000 ? `${Math.floor(ms / 60_000)}m ${Math.floor((ms % 60_000) / 1000)}s` : `${(ms / 1000).toFixed(1)}s`;
}

/** The file or folder a file tool worked on (a read, an edit, the folder a search or listing ran in). */
export function toolPath(name: string, input: Json): string | null {
  const s = (...keys: string[]) => {
    for (const k of keys) {
      const v = str(input, k);
      if (v && v.trim()) return v;
    }
    return null;
  };
  switch (name.toLowerCase()) {
    case 'read':
    case 'view':
    case 'edit':
    case 'write':
    case 'patch':
    case 'multiedit':
      return s('filePath', 'path', 'file_path');
    case 'glob':
    case 'find':
    case 'grep':
    case 'search':
    case 'list':
    case 'ls':
      return s('path');
    default:
      return null;
  }
}

/** A form's fields as choice questions (question id = the field key). */
export function questionnaireOf(f: Form): ChoiceQuestionnaire | null {
  const questions: ChoiceQuestion[] = [];
  for (const field of f.fields) {
    if (bool(field, 'hidden') === true) continue;
    const key = str(field, 'key');
    if (!key) continue;
    const prompt = str(field, 'title') ?? str(field, 'description') ?? key;
    const desc = str(field, 'description');
    const description = desc && desc !== prompt ? desc : null;
    switch (str(field, 'type')) {
      case 'multiselect': {
        const max = num(field, 'maxItems');
        const options: ChoiceOption[] = arr(field, 'options')
          .filter((o) => o && typeof o === 'object' && str(o, 'value') != null)
          .map((o) => ({ id: str(o, 'value')!, label: str(o, 'label') ?? str(o, 'value')!, description: str(o, 'description') ?? null }));
        questions.push({ id: key, prompt, description, isMultiSelect: max == null || max > 1, options, allowCustomAnswer: bool(field, 'custom') !== false });
        break;
      }
      case 'boolean':
        questions.push({
          id: key,
          prompt,
          description,
          isMultiSelect: false,
          options: [
            { id: 'true', label: 'Yes' },
            { id: 'false', label: 'No' },
          ],
          allowCustomAnswer: false,
        });
        break;
      case 'string':
      case 'number':
      case 'integer':
        questions.push({ id: key, prompt, description: description ?? str(field, 'placeholder') ?? null, isMultiSelect: false, options: [], allowCustomAnswer: true });
        break;
    }
  }
  if (!questions.length) return null;
  return { title: f.title || 'OpenCode has a question', questions, allowCustomNote: false };
}
