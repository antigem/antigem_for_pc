// Claude Code sign-in in the chat (the app's ui/claude/ClaudeLoginDialog.kt): pick the account kind, the bridge starts
// the CLI's OAuth flow and the browser opens; a code can be pasted when the browser cannot come back to the CLI.
// Opened by every "Sign in" for Claude (chat card, banner, Accounts), so signing in never needs a trip to Settings.
import { createEffect, createSignal, on, Show } from 'solid-js';
import { agentStatus } from '../state/store';
import {
  cancelSignIn,
  claudeSignInOpen,
  openClaudeCodePage,
  reopenSignIn,
  setClaudeSignInOpen,
  startClaudeSignIn,
  submitClaudeCode,
} from '../state/agentSetup';
import { Dialog, Icon } from '../ui/primitives';
import { agentAccent } from '../util/format';

export function ClaudeSignInDialog() {
  const status = () => agentStatus('CLAUDE');
  const progress = () => status()?.signIn ?? null;
  const [starting, setStarting] = createSignal(false);
  const [useCode, setUseCode] = createSignal(false);
  const [code, setCode] = createSignal('');
  const [sent, setSent] = createSignal(false);
  // a sign-in was under way while the dialog was open: its end (signed in) closes the dialog
  const [started, setStarted] = createSignal(false);
  let startTimer: number | undefined;

  const reset = () => {
    setStarting(false);
    setUseCode(false);
    setCode('');
    setSent(false);
    setStarted(false);
    clearTimeout(startTimer);
  };
  const close = () => {
    if (progress()) cancelSignIn('CLAUDE');
    setClaudeSignInOpen(false);
    reset();
  };

  createEffect(
    on(progress, (p) => {
      if (p) {
        setStarting(false);
        setStarted(true);
      }
    }),
  );
  // signed in: the flow is gone and the CLI says signed in
  createEffect(() => {
    if (claudeSignInOpen() && started() && !progress() && status()?.signedOut === false) {
      setClaudeSignInOpen(false);
      reset();
    }
  });

  const start = (method: 'claudeai' | 'console') => {
    setStarting(true);
    clearTimeout(startTimer);
    // the host answers with a toast when it cannot start; the buttons come back after a while either way
    startTimer = window.setTimeout(() => setStarting(false), 30_000);
    startClaudeSignIn(method);
  };

  return (
    <Dialog
      open={claudeSignInOpen()}
      onClose={close}
      title="Sign in to Claude Code"
      actions={
        <button class="text-btn" onClick={close}>
          {progress() ? 'Cancel sign-in' : 'Close'}
        </button>
      }
    >
      <div class="csi" style={{ '--accent': agentAccent('CLAUDE') }}>
        <Show
          when={progress()}
          fallback={
            <>
              <div class="csi-text">Choose how you pay for Claude. You'll finish signing in on claude.com.</div>
              <button class="filled-btn csi-wide csi-accent" disabled={starting()} onClick={() => start('claudeai')}>
                <Icon name="star" size={18} />
                Claude subscription (Pro / Max)
              </button>
              <button class="outlined-btn csi-wide" disabled={starting()} onClick={() => start('console')}>
                <Icon name="key" size={18} />
                Anthropic Console (API billing)
              </button>
              <Show when={starting()}>
                <div class="csi-wait" aria-live="polite">
                  <span class="csi-spin" />
                  Starting…
                </div>
              </Show>
            </>
          }
        >
          <div class="csi-wait" aria-live="polite">
            <span class="csi-spin" />
            Waiting for you to approve in the browser…
          </div>
          <button class="outlined-btn csi-wide" disabled={!progress()?.url} onClick={() => reopenSignIn('CLAUDE')}>
            <Icon name="open_in_new" size={18} />
            Open the sign-in page again
          </button>
          <Show
            when={useCode()}
            fallback={
              <button
                class="text-btn csi-link"
                disabled={!progress()?.codeUrl}
                onClick={() => {
                  setUseCode(true);
                  openClaudeCodePage();
                }}
              >
                Browser can't return to the app? Sign in with a code
              </button>
            }
          >
            <div class="csi-text">After approving, Claude shows a code. Paste it here:</div>
            <input
              ref={(el) => requestAnimationFrame(() => el.focus())}
              class="outlined-field single csi-code"
              placeholder="code#state"
              value={code()}
              onInput={(e) => {
                setCode(e.currentTarget.value);
                setSent(false);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && code().trim()) {
                  submitClaudeCode(code().trim());
                  setSent(true);
                }
              }}
            />
            <div class="csi-row">
              <button class="outlined-btn" onClick={() => openClaudeCodePage()}>
                Open code page
              </button>
              <button
                class="filled-btn csi-accent"
                disabled={!code().trim() || sent()}
                onClick={() => {
                  submitClaudeCode(code().trim());
                  setSent(true);
                }}
              >
                {sent() ? 'Checking…' : 'Submit code'}
              </button>
            </div>
          </Show>
        </Show>
      </div>
    </Dialog>
  );
}
