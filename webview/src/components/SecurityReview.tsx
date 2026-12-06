// The security review: port of the app's ui/onboarding/SecurityReviewDialog.kt (62ac9822, docs/safety.md). Once, after
// the first-run agent picker, a screen over the whole view that can't be closed: what AntiGem's agents can do, a
// 7-question check (options shuffled on every try), the result. Only "every answer right" or an explicit "proceed
// anyway" (confirmed on a sheet) ends it; closing VS Code before that shows it again next time. The answer is kept in the
// shared view preferences (securityReview: "passed" | "skipped"), so every AntiGem view knows. The Gemmy and wallpaper
// intros wait for it. "Read the full guide" opens the app's guide (English / हिन्दी) on GitHub, as the app does.
import { createMemo, createSignal, For, Match, Show, Switch } from 'solid-js';
import { host } from '../host';
import { setUiPref } from '../state/settings';
import { firstRun } from '../state/store';
import { uiPrefs } from '../theme';
import { Icon } from '../ui/primitives';
import { S } from '../safety/texts';
import '../styles/safety.css';

const GUIDE_URL = 'https://github.com/antigem/antigem/blob/standalone/docs/safety.md';

interface Question {
  topic: string;
  question: string;
  /** The right one first (the screen always shows them shuffled). */
  options: string[];
}

const QUESTIONS: Question[] = [
  { topic: S.q1Topic, question: S.q1Question, options: [S.q1OptionA, S.q1OptionB, S.q1OptionC] },
  { topic: S.q2Topic, question: S.q2Question, options: [S.q2OptionA, S.q2OptionB, S.q2OptionC] },
  { topic: S.q3Topic, question: S.q3Question, options: [S.q3OptionA, S.q3OptionB, S.q3OptionC] },
  { topic: S.q4Topic, question: S.q4Question, options: [S.q4OptionA, S.q4OptionB, S.q4OptionC] },
  { topic: S.q5Topic, question: S.q5Question, options: [S.q5OptionA, S.q5OptionB, S.q5OptionC] },
  { topic: S.q6Topic, question: S.q6Question, options: [S.q6OptionA, S.q6OptionB, S.q6OptionC] },
  { topic: S.q7Topic, question: S.q7Question, options: [S.q7OptionA, S.q7OptionB, S.q7OptionC] },
];

const fill = (t: string, a: Record<string, string | number>) => t.replace(/\{(\w+)\}/g, (m, k: string) => (k in a ? String(a[k]) : m));

/** A fresh random order of every question's options (indexes; 0 is the right one). */
function shuffled(): number[][] {
  return QUESTIONS.map((q) => {
    const order = q.options.map((_, i) => i);
    for (let i = order.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      [order[i], order[j]] = [order[j], order[i]];
    }
    return order;
  });
}

/** The review is still to do (the preferences are loaded, the agent picker is done, no answer yet). */
export const securityReviewDue = () => {
  const p = uiPrefs();
  return !!p && !firstRun() && p.securityReview !== 'passed' && p.securityReview !== 'skipped';
};

type Stage = { kind: 'intro' } | { kind: 'quiz'; index: number } | { kind: 'result'; wrong: number };

export function SecurityReview() {
  return (
    <Show when={securityReviewDue()}>
      <SecurityReviewFlow onComplete={(passed) => setUiPref('securityReview', passed ? 'passed' : 'skipped')} />
    </Show>
  );
}

function SecurityReviewFlow(props: { onComplete: (passed: boolean) => void }) {
  const [stage, setStage] = createSignal<Stage>({ kind: 'intro' });
  const [order, setOrder] = createSignal(shuffled());
  const [picked, setPicked] = createSignal<number | null>(null);
  const [wrong, setWrong] = createSignal(0);
  const [confirm, setConfirm] = createSignal(false);
  const total = QUESTIONS.length;
  const start = () => {
    setOrder(shuffled());
    setPicked(null);
    setWrong(0);
    setStage({ kind: 'quiz', index: 0 });
  };
  const next = (index: number) => {
    const p = picked();
    if (p === null) return;
    // option 0 is the right one (order() maps the shown position to the option)
    const w = wrong() + (order()[index][p] === 0 ? 0 : 1);
    setWrong(w);
    setPicked(null);
    setStage(index + 1 < total ? { kind: 'quiz', index: index + 1 } : { kind: 'result', wrong: w });
  };
  const accent = createMemo(() => {
    const s = stage();
    return s.kind === 'result' ? (s.wrong === 0 ? 'var(--success)' : 'var(--danger)') : 'var(--claude)';
  });
  const guide = () => host.send({ type: 'openUrl', url: GUIDE_URL });
  return (
    <div
      class="sec-review"
      role="dialog"
      aria-modal="true"
      aria-label={S.title}
      style={{ '--sec-accent': accent() }}
      onKeyDown={(e) => {
        // Escape only closes the confirmation: it never skips the review
        if (e.key === 'Escape') {
          e.stopPropagation();
          setConfirm(false);
        }
      }}
    >
      <div class="sec-scroll">
        <Switch>
          <Match when={stage().kind === 'intro'}>
            <div class="sec-page sec-center">
              <div class="sec-badge">
                <Icon name="shield" size={40} />
              </div>
              <div class="sec-title">{S.title}</div>
              <div class="sec-lead">{S.introLead}</div>
              <div class="sec-body">{fill(S.introBody, { count: total })}</div>
              <div class="sec-covers">
                <div class="sec-covers-title">{S.coversTitle}</div>
                <div class="sec-covers-list">{S.coversList}</div>
              </div>
              <button class="sec-primary" onClick={start}>
                {S.startQuiz}
              </button>
              <button class="sec-text" onClick={() => setConfirm(true)}>
                {S.skipReview}
              </button>
            </div>
          </Match>
          <Match when={stage().kind === 'quiz' && (stage() as { index: number })}>
            {(q) => {
              const i = () => q().index;
              const item = () => QUESTIONS[i()];
              return (
                <div class="sec-page">
                  <div class="sec-progress-head">
                    <span class="sec-progress-text">{fill(S.questionProgress, { number: i() + 1, total })}</span>
                    <span class="sec-topic">{item().topic}</span>
                  </div>
                  <div class="sec-steps">
                    <For each={QUESTIONS}>{(_, j) => <span class="sec-step" classList={{ done: j() < i(), now: j() === i() }} />}</For>
                  </div>
                  <div class="sec-question">{item().question}</div>
                  <div class="sec-options" role="radiogroup" aria-label={item().question}>
                    <For each={order()[i()]}>
                      {(opt, pos) => (
                        <button class="sec-option" role="radio" aria-checked={picked() === pos()} classList={{ on: picked() === pos() }} onClick={() => setPicked(pos())}>
                          <span class="sec-radio" />
                          <span>{item().options[opt]}</span>
                        </button>
                      )}
                    </For>
                  </div>
                  <button class="sec-primary" disabled={picked() === null} onClick={() => next(i())}>
                    {i() + 1 < total ? S.nextQuestion : S.seeResults}
                    <Icon name="chevron_right" size={18} />
                  </button>
                </div>
              );
            }}
          </Match>
          <Match when={stage().kind === 'result' && (stage() as { wrong: number })}>
            {(r) => {
              const passed = () => r().wrong === 0;
              return (
                <div class="sec-page sec-center">
                  <div class="sec-badge">
                    <Icon name={passed() ? 'verified_user' : 'error_o'} size={40} />
                  </div>
                  <div class="sec-title">{passed() ? S.passedTitle : S.failedTitle}</div>
                  <div class="sec-score">
                    {passed() ? fill(S.scorePassed, { correct: total, total }) : fill(S.scoreFailed, { wrong: r().wrong, correct: total - r().wrong, total })}
                  </div>
                  <div class="sec-body">{passed() ? S.passedBody : fill(S.failedBody, { wrong: r().wrong, total })}</div>
                  <Show
                    when={passed()}
                    fallback={
                      <>
                        <button class="sec-primary" onClick={guide}>
                          <Icon name="open_in_new" size={18} />
                          {S.readGuide}
                        </button>
                        <button class="sec-outline" onClick={start}>
                          <Icon name="replay" size={18} />
                          {S.retakeQuiz}
                        </button>
                        <button class="sec-text danger" onClick={() => setConfirm(true)}>
                          {S.ignoreWarning}
                        </button>
                      </>
                    }
                  >
                    <button class="sec-primary" onClick={() => props.onComplete(true)}>
                      {S.continueToApp}
                    </button>
                    <button class="sec-text" onClick={guide}>
                      {S.learnSecurity}
                    </button>
                  </Show>
                </div>
              );
            }}
          </Match>
        </Switch>
      </div>
      {/* "Proceed without the check?": a sheet over this screen */}
      <Show when={confirm()}>
        <div class="sec-scrim" onClick={() => setConfirm(false)} />
        <div class="sec-sheet" role="alertdialog" aria-label={S.skipConfirmTitle}>
          <div class="sec-handle" />
          <div class="sec-sheet-title">
            <Icon name="warning_o" size={22} />
            {S.skipConfirmTitle}
          </div>
          <div class="sec-body">{S.skipConfirmText}</div>
          <div class="sec-sheet-actions">
            <button class="sec-outline" onClick={() => setConfirm(false)}>
              {S.goBack}
            </button>
            <button class="sec-danger" onClick={() => props.onComplete(false)}>
              {S.proceedAnyway}
            </button>
          </div>
        </div>
      </Show>
    </div>
  );
}
