// ui/components/AgentToolCallCard.kt (+ ToolCallExpansionCache.kt): a flat one-line row — rotating chevron, status
// icon, action verb, command — that expands into the terminal-style output (a diff for file edits).
// Question tools (ASK_CHOICE) show ChoiceQuestionnaireCard's compact states (the questions themselves are answered in
// the docked question panel).
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import type { ChoiceQuestionnaire, ToolCall } from '@shared/model';
import { Collapse, Dialog, Icon, IconButton, type IconName } from '../ui/primitives';
import { alpha, formatDuration } from '../util/format';
import { chatWorkspaceUri, copyText, openLinkedConversation, readImage, send, sendMessage, state, stop } from '../state/store';
import { DiffView, looksLikeDiff } from './CodeBlock';
import { ToolPictures } from './ToolPictures';
import { CARD_FOLD_DIFF_LINES, CARD_FOLD_LINES, COMMAND_FOLD_LINES, LINE_RANGE, commonFolder, headLines, lineCount, numberedRows, shortPath, splitPath, tailLines } from './toolCardText';
import { hasIcon } from '../ui/iconData';
import { fileLinkToPath } from '../util/paths';

// the agent's own icon names (agy's step_render_info) → the icons this UI has
const AGENT_ICON: Record<string, IconName> = {
  task_alt: 'check_circle_o',
  task: 'checklist',
  send: 'forum',
  mail: 'forum',
  message: 'forum',
  chat: 'chat',
  alarm: 'schedule',
  hourglass_empty: 'hourglass',
  travel_explore: 'language',
  web: 'language',
  article: 'description',
  note: 'edit_note',
  smart_toy: 'smart_toy',
};
const agentIcon = (name: string | null | undefined): IconName | null => {
  if (!name) return null;
  const n = name.trim().toLowerCase();
  return AGENT_ICON[n] ?? (hasIcon(n) ? n : null);
};
import { openImageViewer } from './Media';
import { createResource } from 'solid-js';

// ToolCallExpansionCache: survives re-renders; cleared when another chat opens
const [expansion, setExpansion] = createSignal<Record<string, boolean>>({});
// parts of an opened card the user unfolded ("lines": all of a long output, "command": a long command)
const [parts, setParts] = createSignal<Record<string, boolean>>({});
export const clearToolExpansion = () => {
  setExpansion({});
  setParts({});
};
/** The open cards (and their unfolded parts) of the chat on screen, to come back to (ChatViewStash). */
export const toolExpansionSnapshot = () => ({ cards: expansion(), parts: parts() });
export const restoreToolExpansion = (s: { cards: Record<string, boolean>; parts: Record<string, boolean> }) => {
  setExpansion(s.cards);
  setParts(s.parts);
};
const keyOf = (t: ToolCall) => (t.stepIndex != null ? `step_${t.stepIndex}` : `id_${t.id}`);
const partOpen = (t: ToolCall, part: string) => parts()[`${keyOf(t)}:${part}`] === true;
const togglePart = (t: ToolCall, part: string) => setParts((m) => ({ ...m, [`${keyOf(t)}:${part}`]: !m[`${keyOf(t)}:${part}`] }));

/** The text a tool returns with a picture and nothing else to say (ToolCardText.kt IMAGE_FILLER). */
const IMAGE_FILLER =
  /^\s*(showing binary file of type \S+|image read successfully\.?|\[image]|\(file inspected by model\)|read image file[^\n]*|image file read[^\n]*)\s*$/is;
const isImageFiller = (o: string) => !o.trim() || IMAGE_FILLER.test(o);
const BADGE_IMAGE_EXTS = /\.(png|jpe?g|gif|webp|bmp|svg|ico|heic|avif)$/i;
/** manage_task → manage task (AgentToolCallCard.kt readableToolName). */
const readableToolName = (n: string) => n.trim().replace(/_/g, ' ').replace(/\s+/g, ' ') || 'tool';

const MAX_OUTPUT_LINES = 2000;

// ChatScreen's "Command Terminated" dialog after the stop button: new instructions for the agent, or stop the turn
const [terminated, setTerminated] = createSignal<{ command: string } | null>(null);

export function TerminatedDialogHost() {
  const [text, setText] = createSignal('');
  const close = () => {
    setTerminated(null);
    setText('');
  };
  return (
    <Dialog
      open={!!terminated()}
      onClose={close}
      radius={16}
      background="var(--surface)"
      title={
        <span class="row-center">
          <Icon name="cancel" size={22} color="var(--danger)" />
          <span style={{ 'margin-left': '8px', 'font-size': 'calc(17 * var(--sp))', 'font-weight': 700 }}>Command Terminated</span>
        </span>
      }
      actions={
        <>
          <button
            class="text-btn"
            style={{ color: 'color-mix(in srgb, var(--on-surface) 70%, transparent)' }}
            onClick={() => {
              close();
              stop();
            }}
          >
            Stop Turn Here
          </button>
          <button
            class="filled-btn small"
            style={{ background: 'var(--primary)', color: '#fff', 'border-radius': '8px' }}
            onClick={() => {
              const t = text().trim();
              close();
              if (t) sendMessage(t, []);
            }}
          >
            Send to AI &amp; Proceed
          </button>
        </>
      }
    >
      <div class="term-text">You stopped the running command:</div>
      <div class="term-cmd">$ {terminated()?.command}</div>
      <div class="term-text" style={{ 'margin-top': '12px' }}>
        Explain why or give new instructions to AI (optional):
      </div>
      <textarea
        class="outlined-field term-input"
        rows={3}
        placeholder="e.g. It was taking too long, please use grep or find a faster way..."
        value={text()}
        onInput={(e) => setText(e.currentTarget.value)}
      />
    </Dialog>
  );
}

export function ToolCallCard(props: { call: ToolCall }) {
  return (
    <Show when={props.call.toolType !== 'ASK_CHOICE'} fallback={<QuestionToolCard call={props.call} />}>
      <ToolRow call={props.call} />
    </Show>
  );
}

function ToolRow(props: { call: ToolCall }) {
  const t = () => props.call;
  const expanded = () => expansion()[keyOf(t())] ?? false;
  const toggle = () => setExpansion((m) => ({ ...m, [keyOf(t())]: !expanded() }));
  // a card whose step came without its detail (Antigravity): opening it reads that one step (the host asks once; a
  // failed read is tried again when the card is opened again)
  const wantDetail = createMemo(() => expanded() && !!t().detailPending);
  createEffect(
    on(
      wantDetail,
      (ask) => {
        const c = state.chat.conversationId;
        if (ask && c) send({ type: 'toolDetail', conversationId: c, toolId: t().id });
      },
    ),
  );

  const type = () => t().toolType;
  const isSystem = () => type() === 'SYSTEM_NOTIFICATION' || t().name === 'system_notice';
  // a subagent run (Claude Agent / Task): not a shell command, so it is not labelled "Ran bash"
  const isSubagent = () => !!t().subagentConversationId || (t().interactionType === 'claude' && (t().name === 'Agent' || t().name === 'Task'));
  const status = () => t().status;
  const pendingApproval = () => status() === 'PENDING_APPROVAL';
  const running = () => status() === 'RUNNING';
  const terminated = () => status() === 'TERMINATED';
  const rejected = () => status() === 'REJECTED';
  const success = () =>
    status() === 'SUCCESS' || (status() !== 'FAILED' && !terminated() && !rejected() && !pendingApproval() && t().exitCode === 0);
  const failed = () =>
    status() === 'FAILED' || (t().exitCode != null && t().exitCode !== 0 && !terminated() && !rejected());

  const verb = () => {
    const ty = type();
    if (pendingApproval()) return ty === 'MCP' ? 'Approve MCP:' : 'Approve Command:';
    if (running()) {
      if (isSystem()) return 'System event...';
      if (isSubagent()) return 'Subagent working...';
      if (ty === 'UNKNOWN') return t().label ? `${t().label}...` : 'Working...';
      switch (ty) {
        case 'SEARCH_WEB':
          return 'Searching web...';
        case 'READ_URL':
          return 'Fetching page...';
        case 'MATH':
          return 'Evaluating math...';
        case 'VIEW_FILE':
          return 'Reading file...';
        case 'EDIT_FILE':
          return 'Editing file...';
        case 'LIST_DIR':
          return 'Listing directory...';
        case 'FIND':
        case 'GREP_SEARCH':
          return 'Searching code...';
        case 'GENERATE_IMAGE':
          return 'Generating image...';
        case 'MCP':
          return 'Executing MCP tool...';
        default:
          return 'Running command...';
      }
    }
    if (success()) {
      if (isSystem()) return 'System:';
      if (isSubagent()) return 'Subagent';
      // a tool with no type of its own: the agent's verb ("Checked", "Messaged"), never "Ran bash"
      if (ty === 'UNKNOWN') return t().label || `Ran ${readableToolName(t().name)}`;
      switch (ty) {
        case 'SEARCH_WEB':
          return 'Web search';
        case 'READ_URL':
          return 'Read page';
        case 'MATH':
          return 'Math evaluated';
        case 'VIEW_FILE':
          return 'Read file';
        case 'EDIT_FILE':
          return t().createdFile ? 'Created file' : 'Edited file';
        case 'LIST_DIR':
          return 'Listed directory';
        case 'FIND':
        case 'GREP_SEARCH':
          return 'Searched code';
        case 'GENERATE_IMAGE':
          return 'Generated image';
        case 'MCP':
          return 'MCP tool';
        default:
          return 'Ran bash';
      }
    }
    if (terminated()) return 'Stopped:';
    if (rejected()) return 'Rejected:';
    if (failed()) return 'Failed:';
    return 'Tool:';
  };

  const verbColor = () =>
    pendingApproval()
      ? 'var(--warning)'
      : running()
        ? 'var(--primary)'
        : success()
          ? 'var(--on-surface)'
          : terminated() || failed()
            ? 'var(--danger)'
            : rejected()
              ? 'gray'
              : 'var(--on-surface)';

  const toolIcon = (): IconName => {
    if (isSystem()) return /timer|schedule/i.test(t().command) ? 'schedule' : 'notifications';
    if (isSubagent()) return 'smart_toy';
    const own = agentIcon(t().icon);
    if (own) return own;
    switch (type()) {
      case 'SEARCH_WEB':
        return 'search';
      case 'READ_URL':
        return 'language';
      case 'MATH':
        return 'functions';
      case 'VIEW_FILE':
        return 'description';
      case 'EDIT_FILE':
        return 'edit';
      case 'LIST_DIR':
        return 'folder';
      case 'FIND':
      case 'GREP_SEARCH':
        return 'search';
      case 'GENERATE_IMAGE':
        return 'image';
      case 'MCP':
        return 'build';
      case 'UNKNOWN':
        return 'build';
      default:
        return 'terminal';
    }
  };
  const stateIcon = (): { name: IconName; color: string } | null => {
    if (pendingApproval()) return { name: 'hourglass', color: 'var(--warning)' };
    if (running()) return { name: toolIcon(), color: 'var(--primary)' };
    if (success()) return { name: toolIcon(), color: 'var(--success)' };
    if (terminated()) return { name: 'cancel', color: 'var(--danger)' };
    if (rejected()) return { name: 'close', color: 'gray' };
    if (failed()) return { name: 'warning', color: 'red' };
    return null;
  };
  const monoCommand = () => ['BASH', 'MCP', 'VIEW_FILE', 'EDIT_FILE'].includes(type());

  const commandLine = () => {
    const c = t().command;
    if (isSystem()) return `Notification: ${c}`;
    switch (type()) {
      case 'SEARCH_WEB':
        return `Search Query: "${c}"`;
      case 'READ_URL':
        return `URL: ${c}`;
      case 'MATH':
        return `CAS Expr: ${c}`;
      case 'VIEW_FILE':
      case 'EDIT_FILE':
        return `File: ${c}`;
      case 'LIST_DIR':
        return `Directory: ${c}`;
      case 'GREP_SEARCH':
        return `Grep: ${c}`;
      case 'FIND':
        return `Find: ${c}`;
      case 'GENERATE_IMAGE':
        return `Prompt: ${c}`;
      case 'MCP':
        return `MCP: ${c}`;
      default:
        return type() === 'BASH' ? `$ ${c}` : c;
    }
  };
  const emptyMessage = () => {
    const ty = type();
    // its detail is being read (Antigravity: the stream sent the step without it, see the effect below)
    if (t().detailPending) return 'Loading…';
    if (running()) {
      if (ty === 'VIEW_FILE') return 'Reading file contents...';
      if (ty === 'EDIT_FILE') return 'Applying file modifications...';
      if (ty === 'LIST_DIR') return 'Scanning directory...';
      if (ty === 'FIND' || ty === 'GREP_SEARCH') return 'Searching...';
      if (ty === 'GENERATE_IMAGE') return 'Generating image...';
      if (ty === 'MCP') return 'Executing MCP tool...';
      if (ty === 'BASH') return 'Running command...';
      return 'Processing...';
    }
    if (pendingApproval()) return '(Waiting for approval)';
    if (ty === 'VIEW_FILE') return '(File inspected by model)';
    if (ty === 'EDIT_FILE') return '(File modification completed)';
    if (ty === 'LIST_DIR') return '(Directory contents scanned)';
    if (ty === 'FIND' || ty === 'GREP_SEARCH') return '(Search completed - no output)';
    if (ty === 'GENERATE_IMAGE') return '(Image generation completed)';
    if (ty === 'MCP') return '(MCP tool executed - no output)';
    return '(No output returned)';
  };

  const isImageOutput = () =>
    type() === 'GENERATE_IMAGE' || t().output.startsWith('data:image/') || /^(file:\/\/|\/)\S+\.(png|jpe?g|webp|gif|bmp)$/i.test(t().output.trim());
  // a generated image given as a file path: read by the host
  const [fileImage] = createResource(
    () => {
      const o = t().output.trim();
      return isImageOutput() && !running() && o && !o.startsWith('data:image/') && !/^https?:/i.test(o) ? o : null;
    },
    (p) => readImage(p),
  );
  const imageSrc = () => {
    const o = t().output.trim();
    if (o.startsWith('data:image/') || /^https?:/i.test(o)) return o;
    return fileImage() ?? null;
  };
  const imagePath = () => {
    const o = t().output.trim();
    return o.startsWith('data:image/') || /^https?:/i.test(o) ? null : fileLinkToPath(o);
  };
  // long output / a diff opens in an editor tab
  const canOpenText = () => !!t().output && (showDiff() || t().output.split('\n').length > 40 || t().output.length > 4000);
  const openText = () =>
    send({
      type: 'openText',
      title: showDiff() ? `${t().command || 'Changes'}.diff` : `${verb().replace(/[:.…]+$/, '')} ${t().command}`.trim().slice(0, 80),
      content: t().output,
      language: showDiff() ? 'diff' : type() === 'BASH' ? 'shellscript' : null,
    });
  const terminate = (e: MouseEvent) => {
    e.stopPropagation();
    const c = state.chat.conversationId;
    if (!c) return;
    send({ type: 'toolAction', conversationId: c, toolId: t().id, action: 'terminate' });
    // "Command Terminated" (new instructions, or stop the turn) only where the stop ends just this command and the reply
    // goes on: Antigravity. Claude Code and OpenCode (and Codex, mostly) stop the whole reply, as in the app: a dialog
    // asking what to tell the model then came after the chat had already stopped.
    if (state.chat.agent === 'AGY') setTerminated({ command: t().command });
  };
  const stopTitle = () => (state.chat.agent === 'AGY' ? 'Stop command' : 'Stop command (stops the reply)');
  // the agent's own buttons for this card (ToolCall.actions), instead of the default stop
  const runAction = (e: MouseEvent, action: string) => {
    e.stopPropagation();
    const c = state.chat.conversationId;
    if (c) send({ type: 'toolAction', conversationId: c, toolId: t().id, action });
  };
  const output = createMemo(() => {
    const o = t().output;
    if (!o) return { text: '', more: 0 };
    let n = 0;
    let idx = -1;
    for (let i = 0; i < o.length; i++) {
      if (o.charCodeAt(i) === 10 && ++n === MAX_OUTPUT_LINES) {
        idx = i;
        break;
      }
    }
    if (idx < 0) return { text: o, more: 0 };
    const total = o.split('\n').length;
    return { text: o.substring(0, idx), more: total - MAX_OUTPUT_LINES };
  });
  const showDiff = () => type() === 'EDIT_FILE' && !!t().output && looksLikeDiff(t().output);

  // ---- the app's card parts (AgentToolCallCard.kt / ToolOutputText.kt)
  const images = () => t().images ?? [];
  // the header's picture count: an image file read whose step came without its detail counts as 1 until opened
  const badgeCount = () =>
    images().length || (type() === 'VIEW_FILE' && t().detailPending && success() && BADGE_IMAGE_EXTS.test(t().filePath ?? '') ? 1 : 0);
  const project = () => chatWorkspaceUri();
  const isFileCard = () => type() === 'VIEW_FILE' || type() === 'EDIT_FILE' || type() === 'LIST_DIR';
  const isSearchCard = () => type() === 'GREP_SEARCH' || type() === 'FIND';
  /** "File: ~/projects/app/ main.kt": the folder and the name of a file card's full path. */
  const shownPath = () => {
    const p = t().filePath;
    return p && (isFileCard() || isSearchCard()) ? splitPath(shortPath(p, project())) : null;
  };
  const pictureNames = () => images().map((a) => a.name || 'picture');
  const pictureFolder = () => {
    const paths = images().map((a) => a.path).filter((p) => p && /^([/\\]|[A-Za-z]:)/.test(p));
    return images().length > 1 && paths.length === images().length ? commonFolder(paths, project()) : null;
  };
  /** The text under the pictures: none when it only says a picture was read. */
  const shownText = () => (images().length && isImageFiller(t().output) ? '' : t().output);
  const commandOpen = () => partOpen(t(), 'command');
  const commandLong = () => lineCount(commandLine()) > COMMAND_FOLD_LINES;
  const shownCommand = () => (commandLong() && !commandOpen() ? headLines(commandLine(), COMMAND_FOLD_LINES) + ' …' : commandLine());
  /** A long result shows its start (a failed command its end, where the error is) until "Show all". */
  const fold = createMemo(() => {
    const text = shownText();
    const diff = showDiff();
    const foldAt = diff ? CARD_FOLD_DIFF_LINES : CARD_FOLD_LINES;
    const total = lineCount(text);
    const canFold = !!text && total > foldAt + 3;
    const fromEnd = failed() && !diff;
    const open = partOpen(t(), 'lines');
    const folded = canFold && !open;
    const visible = !folded ? text : fromEnd ? tailLines(text, foldAt) : headLines(text, foldAt);
    return { foldAt, total, canFold, fromEnd, open, folded, visible };
  });
  /** A file read: its line numbers as a gutter (from the first line the agent read). */
  const numbered = createMemo(() => {
    const first = t().firstLine;
    if (first == null || type() !== 'VIEW_FILE' || showDiff()) return null;
    const f = fold();
    const start = first + (f.folded && f.fromEnd ? f.total - f.foldAt : 0);
    return numberedRows(f.visible, start);
  });

  return (
    <div class="tool">
      <button class="tool-head" onClick={toggle} aria-expanded={expanded()}>
        <Icon name="chevron_right" size={16} class="chev tool-chev" style={{ transform: expanded() ? 'rotate(90deg)' : 'none' }} />
        <Show when={stateIcon()}>{(s) => <Icon name={s().name} size={14} color={s().color} class="tool-state" />}</Show>
        <span class="tool-verb" style={{ color: verbColor() }}>
          {verb()}
        </span>
        <span class="tool-cmd" classList={{ mono: monoCommand() }}>
          {t().command}
        </span>
        {/* a Claude Agent / Task card: its subagent's own chat */}
        <Show when={t().subagentConversationId}>
          <span
            class="tool-open-sub"
            role="button"
            title="Open subagent"
            onClick={(e) => {
              e.stopPropagation();
              // with a way back (the top bar's back arrow), to this card: a child chat may not be in the chat list
              openLinkedConversation(t().subagentConversationId!, true);
            }}
          >
            <Icon name="open_in_new" size={14} />
          </span>
        </Show>
        {/* the agent's buttons ([] = none); else the running command's stop button (AgentToolCallCard.kt: BASH only) */}
        <Show
          when={t().actions}
          fallback={
            <Show when={running() && type() === 'BASH'}>
              <span class="tool-stop" role="button" title={stopTitle()} onClick={terminate}>
                <Icon name="stop" size={12} />
              </span>
            </Show>
          }
        >
          {(acts) => (
            <For each={acts()}>
              {(a) => (
                <span
                  class="tool-act"
                  classList={{ danger: !!a.danger, bare: !agentIcon(a.icon) }}
                  role="button"
                  title={a.title?.trim() || a.label}
                  aria-label={a.label}
                  onClick={(e) => runAction(e, a.id)}
                >
                  <Show when={agentIcon(a.icon)}>{(i) => <Icon name={i()} size={13} />}</Show>
                  <span class="tool-act-label">{a.label}</span>
                </span>
              )}
            </For>
          )}
        </Show>
        {/* the tool returned pictures: shown when the card is opened */}
        <Show when={badgeCount() > 0}>
          <span class="tool-pics" title={`${badgeCount()} picture${badgeCount() > 1 ? 's' : ''}`}>
            <Icon name="image" size={11} />
            {badgeCount()}
          </span>
        </Show>
        <Show when={t().durationMs && t().durationMs! > 0}>
          <span class="tool-dur">{formatDuration(t().durationMs)}</span>
        </Show>
        <Show
          when={terminated()}
          fallback={
            <Show when={t().exitCode != null && !running() && !pendingApproval() && !rejected()}>
              <span class="tool-exit" classList={{ ok: success() }}>
                exit {t().exitCode}
              </span>
            </Show>
          }
        >
          <span class="tool-exit">stopped</span>
        </Show>
      </button>

      <Show when={isImageOutput() && !running() && t().output.trim()}>
        <div class="tool-image">
          <Show when={imageSrc()} fallback={<div class="tool-image-wait"><span class="mini-spinner" /> Loading image...</div>}>
            <img src={imageSrc()!} alt={t().command} onClick={() => openImageViewer({ src: imageSrc(), path: imagePath(), title: t().command || 'Generated image' })} />
          </Show>
          <div class="tool-image-bar">
            <span class="tool-image-hint">Click image to enlarge · double-click to zoom</span>
            <IconButton icon="open_in_full" size={26} iconSize={15} color="var(--on-surface-variant)" title="Full view" onClick={() => openImageViewer({ src: imageSrc(), path: imagePath(), title: t().command || 'Generated image' })} />
            <IconButton
              icon="download"
              size={26}
              iconSize={16}
              color="var(--on-surface-variant)"
              title="Download"
              onClick={() => {
                const p = imagePath();
                if (p) send({ type: 'saveArtifact', path: p });
                else if (imageSrc()) {
                  const a = document.createElement('a');
                  a.href = imageSrc()!;
                  a.download = 'image.png';
                  a.click();
                }
              }}
            />
          </div>
        </div>
      </Show>

      <Collapse when={expanded()}>
        <div class="tool-out">
          <div class="tool-out-head">
            <Show
              when={shownPath() && isFileCard()}
              fallback={
                <div class="tool-out-cmdwrap">
                  <span class="tool-out-cmd" classList={{ mono: type() === 'BASH' || type() === 'MCP' }}>
                    {shownCommand()}
                  </span>
                  {/* a long command (a heredoc, a script in one line) shows its first lines until it is opened */}
                  <Show when={commandLong()}>
                    <button class="tool-fold" onClick={() => togglePart(t(), 'command')}>
                      {commandOpen() ? 'Show less ▲' : 'Show full command ▼'}
                    </button>
                  </Show>
                </div>
              }
            >
              {/* "File: ~/projects/app/ main.kt (lines 1-40)": the folder dim, the name bold; a click copies the whole path */}
              <span
                class="tool-out-cmd tool-path"
                role="button"
                title={`${t().filePath} (click to copy)`}
                onClick={() => copyText(t().filePath!, 'Path copied')}
              >
                {type() === 'LIST_DIR' ? 'Folder: ' : 'File: '}
                <span class="tool-path-dir">{shownPath()![0]}</span>
                {shownPath()![1] || shownPath()![0] || t().command}
                <span class="tool-path-dir">{LINE_RANGE.exec(t().command)?.[0] ?? ''}</span>
              </span>
            </Show>
            <Show when={t().durationMs && t().durationMs! > 0}>
              <span class="tool-out-dur">⏱️ {formatDuration(t().durationMs)}</span>
            </Show>
            {/* a file card: straight to the file */}
            <Show when={t().filePath && (type() === 'VIEW_FILE' || type() === 'EDIT_FILE')}>
              <IconButton icon="description" size={24} iconSize={13} color="gray" title="Open file" onClick={() => send({ type: 'openFile', path: t().filePath! })} />
            </Show>
            <Show when={canOpenText()}>
              <IconButton icon="open_in_new" size={24} iconSize={13} color="gray" title="Open in editor" onClick={openText} />
            </Show>
            <IconButton icon="copy" size={24} iconSize={13} color="gray" title="Copy Output" onClick={() => copyText(t().output, 'Output copied')} />
          </div>
          {/* a search: the folder it ran in */}
          <Show when={shownPath() && isSearchCard()}>
            <div class="tool-out-note" title={t().filePath!}>
              In {shownPath()![0] + shownPath()![1]}
            </div>
          </Show>
          {/* how the call was allowed (Claude): about the call, so before its result */}
          <Show when={t().permission?.trim()}>
            <div class="tool-out-note">Permission: {t().permission}</div>
          </Show>
          {/* a read's or an image tool's pictures are its result: first. A shell command's come after its text. */}
          <Show when={images().length && type() !== 'BASH'}>
            <ToolPictures images={images()} names={pictureNames()} folder={pictureFolder()} />
          </Show>
          <Show
            when={shownText()}
            fallback={
              <Show when={!images().length || running()}>
                <div class="tool-out-empty">{emptyMessage()}</div>
              </Show>
            }
          >
            <Show
              when={showDiff()}
              fallback={
                <Show
                  when={numbered()}
                  fallback={
                    <pre class="tool-out-text">
                      {fold().folded ? fold().visible : output().text}
                      <Show when={!fold().folded && output().more > 0}>{`\n… ${output().more} more lines`}</Show>
                    </pre>
                  }
                >
                  {(n) => (
                    <pre class="tool-out-text numbered">
                      <For each={n().rows}>
                        {([num, line]) => (
                          <div class="tool-num-row">
                            <span class="tool-num">{num} │ </span>
                            {line}
                          </div>
                        )}
                      </For>
                    </pre>
                  )}
                </Show>
              }
            >
              <DiffView diff={t().output} maxRows={fold().folded ? fold().foldAt : undefined} />
            </Show>
            <Show when={fold().canFold}>
              <button class="tool-fold" onClick={() => togglePart(t(), 'lines')}>
                {fold().open
                  ? 'Show less ▲'
                  : fold().fromEnd
                    ? `Show all ${fold().total} lines (${fold().total - fold().foldAt} earlier) ▲`
                    : `Show all ${fold().total} lines (${fold().total - fold().foldAt} more) ▼`}
              </button>
            </Show>
          </Show>
          <Show when={images().length && type() === 'BASH'}>
            <ToolPictures images={images()} names={pictureNames()} folder={pictureFolder()} />
          </Show>
        </div>
      </Collapse>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ question tools

function QuestionToolCard(props: { call: ToolCall }) {
  const q = () => props.call.questionnaire;
  const completed = () => ['SUCCESS', 'COMPLETED', 'DONE'].includes(props.call.status);
  return (
    <Show
      when={q() && q()!.questions.length}
      fallback={
        <div class="qcard">
          <div class="qcard-title">
            <Icon name="help" size={16} color="var(--primary)" />
            <span>Questionnaire</span>
          </div>
          <div class="qcard-raw">{props.call.command}</div>
        </div>
      }
    >
      <Show when={completed()} fallback={<QuestionStatusRow call={props.call} questionnaire={q()!} />}>
        <AnswerSummary call={props.call} questionnaire={q()!} />
      </Show>
    </Show>
  );
}

/** ChoiceQuestionnaireCard.QuestionPanelStatusRow: the in-chat stand-in while the panel above the input asks. */
function QuestionStatusRow(props: { call: ToolCall; questionnaire: ChoiceQuestionnaire }) {
  const waiting = () => props.call.status === 'AWAITING_CHOICE';
  const look = () =>
    waiting()
      ? { title: 'Waiting for your answer', tint: 'var(--primary)' }
      : props.call.status === 'RUNNING'
        ? { title: 'Answer sent', tint: 'var(--success)' }
        : { title: 'Question dismissed', tint: alpha('var(--on-surface)', 0.5) };
  return (
    <div class="qstatus" style={{ '--tint': look().tint }}>
      <Icon name={waiting() ? 'help' : 'check_circle'} size={17} color={look().tint} />
      <div class="qstatus-text">
        <div class="qstatus-title">{look().title}</div>
        <For each={props.questionnaire.questions.slice(0, 3)}>{(q) => <div class="qstatus-q">• {q.prompt}</div>}</For>
        <Show when={props.questionnaire.questions.length > 3}>
          <div class="qstatus-more">+{props.questionnaire.questions.length - 3} more</div>
        </Show>
        <Show when={waiting()}>
          <div class="qstatus-hint">Answer in the panel above the message box.</div>
        </Show>
      </div>
    </div>
  );
}

/** ChoiceQuestionnaireCard's completed state: "Preferences Submitted" with Q / ↳ A pairs. */
function AnswerSummary(props: { call: ToolCall; questionnaire: ChoiceQuestionnaire }) {
  const pairs = createMemo(() => parseAnswerSummary(props.call.output, props.questionnaire));
  return (
    <div class="qcard done">
      <div class="qcard-title">
        <Icon name="check_circle" size={17} color="var(--success)" />
        <span>Preferences Submitted</span>
      </div>
      <Show when={pairs().length}>
        <div class="qcard-pairs">
          <For each={pairs()}>
            {(p) => (
              <div class="qpair">
                <div class="qpair-row">
                  <span class="qpair-q">Q:</span>
                  <span class="qpair-qtext">{p.q}</span>
                </div>
                <div class="qpair-row">
                  <span class="qpair-a">↳ A:</span>
                  <span class="qpair-atext">{p.a}</span>
                </div>
              </div>
            )}
          </For>
        </div>
      </Show>
    </div>
  );
}

/** Claude Code / OpenCode's answer: `User has answered your questions: "Q1"="A1", "Q2"="A2". You can now…` */
const QA_PAIR = /"((?:[^"\\]|\\.)*)"="((?:[^"\\]|\\.)*)"/g;

function parseAnswerSummary(output: string, q: ChoiceQuestionnaire): { q: string; a: string }[] {
  const res: { q: string; a: string }[] = [];
  // the one-line "Q"="A" form: each question gets its own answer (not the whole line)
  const unq = (x: string) => x.replace(/\\(.)/g, '$1').trim();
  const pairs = [...(output || '').matchAll(QA_PAIR)].map((m) => ({ q: unq(m[1]), a: unq(m[2]) }));
  if (pairs.length) {
    const norm = (x: string) => x.toLowerCase().replace(/\s+/g, ' ').trim();
    for (const qq of q.questions) {
      const hit = pairs.find((p) => norm(p.q) === norm(qq.prompt));
      res.push({ q: qq.prompt.trim(), a: hit ? hit.a || 'Selected' : 'Skipped' });
    }
    // answers to questions the card does not know (an edited question) are still shown
    for (const p of pairs) if (!q.questions.some((qq) => norm(qq.prompt) === norm(p.q))) res.push(p);
    return res;
  }
  const clean = (output || '').replace('[User Clarification & Preferences]:', '').trim();
  const lines = clean
    .split('\n')
    .map((l) => l.trim().replace(/^•/, '').trim())
    .filter(Boolean);
  for (const qq of q.questions) {
    const p = qq.prompt.trim();
    const line = lines.find((l) => l.toLowerCase().startsWith(p.toLowerCase()) || l.toLowerCase().includes(p.toLowerCase()));
    if (line) res.push({ q: p, a: line.substring(line.indexOf(':') + 1).trim() || 'Selected' });
  }
  if (!res.length) {
    for (const l of lines) {
      const i = l.indexOf(':');
      if (i > 0 && l.substring(i + 1).trim()) res.push({ q: l.substring(0, i).trim(), a: l.substring(i + 1).trim() });
    }
  }
  return res;
}
