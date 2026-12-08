// The single screen of the app (ui/chat/ChatScreen.kt): drawer, top bar, chat feed, the panels docked above the
// input, and the input bar. Sidebar = phone layout; an editor tab centers the same column (max 820px).
import { createEffect, createSignal, For, lazy, on, onCleanup, onMount, Show } from 'solid-js';
import { SecurityReview } from './components/SecurityReview';
import { Drawer } from './components/Drawer';
import { TopBar } from './components/TopBar';
import { Feed } from './components/Feed';
import { ComposerPopups, InputBar } from './components/InputBar';
import { ApprovalPanel, QuestionPanel } from './components/Panels';
import { ModelSheet } from './components/ModelSheet';
import { SettingsScreen } from './components/Settings';
import { ThemeQuickPanel } from './components/Themes';
import { ProjectPicker } from './components/ProjectPicker';
import { ConnectionBanner } from './components/ConnectionBanner';
import { ArtifactsDrawer } from './components/Artifacts';
import { ControlsStrip } from './components/ControlsStrip';
import { ImageViewerHost } from './components/Media';
import { DropZone } from './components/DropZone';
import { TerminatedDialogHost } from './components/ToolCallCard';
import { TokenDetailsHost } from './components/TokenDetails';
import { AccountsDialog } from './components/Accounts';
import { ClaudeSignInDialog } from './components/ClaudeSignIn';
import { themePanelOpen, setThemePanelOpen } from './state/settings';
import { clearToolExpansion, restoreToolExpansion, toolExpansionSnapshot } from './components/ToolCallCard';
import { clearThoughtState, restoreThoughts, thoughtSnapshot } from './components/Thinking';
import { clearCodeState, codeSnapshot, restoreCode } from './components/CodeBlock';
import { restoreRuns, runsSnapshot } from './state/stepGroups';
import { chooseFirstAgents, firstRun, inputExpanded, openLinkedConversation, send, setLeaveForLinkHook, setState, state } from './state/store';
import { FirstRunAgents } from './components/AgentSetup';
import { NotesScreen, setNotesOpen } from './components/Notes';
import { TeamsScreen } from './teams/TeamsScreen';
import { MemberPickHost, TeamMemberStrip } from './teams/MemberStrip';
import { GiveTaskHost } from './teams/Tasks';
import { JarvisCommandStrip } from './components/JarvisCommand';
import { JarvisOverlay } from './components/JarvisOverlay';
import { JarvisPanel } from './components/JarvisPanel';
import { PetLayer } from './components/Pet';
import { CheckpointsLayer } from './components/Checkpoints';
import { host } from './host';
import { openSettings } from './state/settings';
import { openConversation } from './state/store';
import { PromptListDialog } from './components/PromptNav';
import { WallpaperThemesIntro } from './components/WallpaperUi';
import { Icon } from './ui/primitives';
import { VoiceCallPill } from './voice/CallScreen';
import { VoiceLayer } from './voice/Transcript';
import { chatMenuExtra, chatsSide, docked, dockRoom, embedded, setDockCollapsed, web } from './web/state';

// the browser version's layout (explorer, editor, terminal), dialogs and top-bar buttons (antigem-web): loaded only
// outside VS Code
const WebLayer = lazy(() => import('./web/WebLayer'));
const WebTopButtons = lazy(() => import('./web/WebLayer').then((m) => ({ default: m.WebTopButtons })));
const WebChatsSide = lazy(() => import('./web/WebLayer').then((m) => ({ default: m.WebChatsSide })));

export function App() {
  const [drawerOpen, setDrawerOpen] = createSignal(false);

  // expansion caches are per chat (ToolCallExpansionCache.setChat): another chat starts with all folded, except back
  // from a chat opened from this one (a subagent's, a chat link): what was open is open again (ChatViewStash), and the
  // feed's own scroll cache brings back where the card was tapped
  const stash = new Map<string, { tools: ReturnType<typeof toolExpansionSnapshot>; thoughts: Map<string, boolean>; code: Map<string, boolean>; runs: ReadonlySet<string> }>();
  setLeaveForLinkHook((chatId) => {
    stash.delete(chatId);
    stash.set(chatId, { tools: toolExpansionSnapshot(), thoughts: thoughtSnapshot(), code: codeSnapshot(), runs: runsSnapshot() });
    // (a deep chain of links keeps the newest few)
    if (stash.size > 10) stash.delete(stash.keys().next().value!);
  });
  createEffect(
    on(
      () => state.chat.conversationId,
      (id) => {
        clearToolExpansion();
        clearThoughtState();
        clearCodeState();
        restoreRuns(new Set());
        const s = id ? stash.get(id) : undefined;
        if (s) {
          stash.delete(id!);
          restoreToolExpansion(s.tools);
          restoreThoughts(s.thoughts);
          restoreCode(s.code);
          restoreRuns(s.runs);
        }
      },
      { defer: true },
    ),
  );

  // links, file paths and chat links in any rendered markdown
  const onClick = (e: MouseEvent) => {
    const el = (e.target as HTMLElement).closest<HTMLElement>('[data-file],[data-url],[data-conv]');
    if (!el) {
      if ((e.target as HTMLElement).closest('a[href]')) e.preventDefault();
      return;
    }
    e.preventDefault();
    e.stopPropagation();
    if (el.dataset.conv) openLinkedConversation(el.dataset.conv);
    else if (el.dataset.url) send({ type: 'openUrl', url: el.dataset.url });
    else if (el.dataset.file) send({ type: 'openFile', path: el.dataset.file, line: el.dataset.line ? +el.dataset.line : undefined });
  };

  // Jarvis (a tool, a notice) asks for a screen: a chat, the notes, a settings page
  onMount(() =>
    host.onMessage((m) => {
      if (m.type !== 'jarvisNavigate') return;
      setDrawerOpen(false);
      if (m.screen === 'notes') setNotesOpen(true);
      else if (m.screen === 'settings') openSettings(m.settingsPage && m.settingsPage !== 'root' ? { id: m.settingsPage, title: 'Settings' } : undefined);
      else if (m.screen === 'chat' && m.conversationId) {
        setNotesOpen(false);
        openConversation(m.conversationId);
      }
    }),
  );

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    if (themePanelOpen()) setThemePanelOpen(false);
    else if (drawerOpen()) setDrawerOpen(false);
  };
  onMount(() => document.addEventListener('keydown', onKey));
  onCleanup(() => document.removeEventListener('keydown', onKey));

  return (
    <div
      class="app"
      classList={{ wide: state.viewKind !== 'sidebar', 'web-layout': web, 'web-dock': docked(), 'web-chats-right': web && chatsSide() === 'right' }}
      onClick={onClick}
    >
      <div class="screen">
        {/* browser on a wide window: ☰ folds / unfolds the chat list beside the chat instead of sliding it in */}
        <TopBar
          onMenu={() => (dockRoom() ? setDockCollapsed((c) => !c) : setDrawerOpen(true))}
          extra={web ? <WebTopButtons /> : undefined}
          menuExtra={web ? () => chatMenuExtra()?.() ?? [] : undefined}
        />
        <main class="column" classList={{ 'input-expanded': inputExpanded() }}>
          {/* a member's chat (Teams): the member's face, role and state; click → its page */}
          <TeamMemberStrip />
          <div class="feed-area">
            <Feed />
            <ComposerPopups />
          </div>
          <ConnectionBanner />
          <ApprovalPanel />
          <QuestionPanel />
          {/* a Jarvis chat's command strip (mission, steps, autopilot, tasks; the board) */}
          <Show when={!state.chat.readOnly && state.chat.conversationId} keyed>
            {(id) => <JarvisCommandStrip chatId={id} />}
          </Show>
          {/* an Antigravity voice call minimized here (or open in another view): the bar above the message box */}
          <VoiceCallPill />
          {/* the agent's controls strip (ClaudeControlsStrip / CodexControlsStrip / OpenCodeControlsStrip) */}
          <Show when={!state.chat.readOnly}>
            <ControlsStrip />
          </Show>
          <InputBar />
        </main>
        <PromptListDialog />
        {/* (a chat in an editor tab of the browser version: none of the start-up notices, the pet or the first-run steps) */}
        <Show when={!embedded}>
          <WallpaperThemesIntro />
        </Show>
      </div>
      <Drawer
        open={docked() || drawerOpen()}
        onClose={() => setDrawerOpen(false)}
        onNotes={() => (setDrawerOpen(false), setNotesOpen(true))}
        headerExtra={web ? <WebChatsSide /> : undefined}
      />
      <Show when={web}>
        <WebLayer onNotes={() => setNotesOpen(true)} />
      </Show>
      <NotesScreen />
      <TeamsScreen />
      <MemberPickHost />
      <GiveTaskHost />
      <JarvisOverlay />
      <SettingsScreen />
      <ModelSheet />
      <ThemeQuickPanel />
      <ProjectPicker />
      <ArtifactsDrawer />
      <TokenDetailsHost />
      <AccountsDialog onOpenSettings={() => setDrawerOpen(false)} />
      <ClaudeSignInDialog />
      <ImageViewerHost />
      {/* the browser version has its own (drops.tsx: Files, the editor and the chat each take a drop) */}
      <Show when={!web}>
        <DropZone />
      </Show>
      <TerminatedDialogHost />
      {/* project checkpoints: the restore sheet and the ask-once question */}
      <CheckpointsLayer />
      <JarvisPanel />
      {/* Antigravity voice calls: the call screen, the voice picker, a call's transcript */}
      <VoiceLayer />
      {/* Gemmy, the floating buddy over every screen, and its one-time intro (GemmyOverlay) */}
      <Show when={!embedded}>
        <PetLayer />
      </Show>
      <Show when={firstRun() && !embedded}>
        <FirstRunAgents onDone={chooseFirstAgents} />
      </Show>
      {/* once, after the agent picker: what agents can do and a short check (the app's SecurityReviewDialog) */}
      <Show when={!embedded}>
        <SecurityReview />
      </Show>
      <Toasts />
    </div>
  );
}

/** ChatToastBanner: bottom-centered, slides up + fades in. */
function Toasts() {
  return (
    <div class="toasts">
      <For each={state.toasts}>
        {(t) => (
          <div class={`toast ${t.level}`}>
            <Icon
              name={t.level === 'success' ? 'check_circle' : t.level === 'error' ? 'error_o' : t.level === 'warning' ? 'warning_o' : 'info_o'}
              size={20}
              class="toast-icon"
            />
            <span class="toast-text">{t.message}</span>
            <button class="icon-btn" style={{ width: '24px', height: '24px' }} onClick={() => setState('toasts', (l) => l.filter((x) => x.id !== t.id))}>
              <Icon name="close_o" size={16} />
            </button>
          </div>
        )}
      </For>
    </div>
  );
}
