// The Antigravity voice call on screen (the app's ui/voice/AgyVoiceCallUi.kt): the full call screen over the view that
// started (or opened) the call, and the bar above the message box in the other views / while minimized.
// The app's Speaker / Earpiece button is left out: a computer plays through its one chosen output.
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { AGY_VOICES, LANGUAGE_AUTO, VOICE_LANGUAGES, VOICE_SPEEDS, languageLabel, voiceOf, type AgyVoice, type VoiceCallView } from '@shared/voice';
import { Icon, type IconName } from '../ui/primitives';
import { copyText } from '../state/store';
import { openAgentSettings } from '../state/settings';
import { Orb, hex } from './Orb';
import {
  call,
  callActive,
  clockText,
  inCall,
  levels,
  playSample,
  sampleLoading,
  samplePlaying,
  screenOpen,
  setPickerOpen,
  setScreenOpen,
  statusLine,
  stopSample,
  voiceAction,
  voicePrefs,
} from './state';
import '../styles/voice.css';

const INK = '#07080C';

/** Ticks every half second while [on]: the call timer. */
function useNow(on: () => boolean) {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => on() && setNow(Date.now()), 500);
  onCleanup(() => clearInterval(timer));
  return now;
}

const end = () => voiceAction({ action: 'end' });
const toggleMute = () => voiceAction({ action: 'mute' });

/** The full call screen (shown while a call runs and this view has it open). Esc / ⌄ minimizes it to the bar. */
export function VoiceCallScreen() {
  return (
    <Show when={screenOpen() && callActive()}>
      <Portal>
        <CallContent />
      </Portal>
    </Show>
  );
}

function CallContent() {
  const st = call;
  const voice = () => voiceOf(st().voice);
  const failed = () => st().phase === 'failed';
  const captionsOn = () => voicePrefs().captions;
  const [showVoices, setShowVoices] = createSignal(false);
  const [showLog, setShowLog] = createSignal(false);
  const now = useNow(() => st().connectedAt > 0);
  const clock = () => (st().connectedAt > 0 ? clockText(st().connectedAt, now()) : null);
  const minimize = () => (failed() ? end() : setScreenOpen(false));

  const onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    if (showVoices()) setShowVoices(false);
    else if (showLog()) setShowLog(false);
    else minimize();
  };
  onMount(() => document.addEventListener('keydown', onKey, true));
  onCleanup(() => document.removeEventListener('keydown', onKey, true));

  return (
    <div class="vc-screen" style={{ background: `linear-gradient(to bottom, ${hex(voice().deep)}, ${INK} 66%, ${INK})` }} role="dialog" aria-label="Voice call">
      {/* soft colour wash behind the orb */}
      <div class="vc-wash" style={{ background: `radial-gradient(circle at 50% 38%, ${hex(voice().core, 0.22)}, transparent 70%)` }} />
      <div class="vc-col">
        {/* ---- top bar */}
        <div class="vc-top">
          <button class="vc-icon" title="Minimize (Esc)" aria-label="Minimize" onClick={minimize}>
            <Icon name="chevron_down" size={28} />
          </button>
          <div class="vc-titles">
            <div class="vc-title">{st().title || 'Antigravity'}</div>
            <div class="vc-sub">
              Antigravity voice · {voice().name}
              {st().language !== LANGUAGE_AUTO ? ` · ${languageLabel(st().language)}` : ''}
            </div>
          </div>
          <Show when={clock()}>
            {(c) => (
              <div class="vc-clock">
                <span class="vc-live-dot" style={{ background: hex(voice().core) }} />
                {c()}
              </div>
            )}
          </Show>
          <button class="vc-icon small" title="Call log" aria-label="Call log" onClick={() => setShowLog(true)}>
            <Icon name="info_o" size={20} />
          </button>
        </div>

        {/* ---- status */}
        <div class="vc-status" classList={{ live: st().phase === 'live' }} aria-live={st().phase === 'live' ? 'off' : 'polite'}>
          {statusLine(st())}
        </div>
        <Show when={st().audioNote && !st().audioNote!.startsWith('Echo') && !failed()}>
          <div class="vc-note">{st().audioNote}</div>
        </Show>

        {/* ---- orb (a click mutes, as the Mute button) */}
        <div class="vc-orb-box">
          <Orb
            class="vc-orb"
            voice={voice}
            connecting={() => st().phase === 'connecting' || st().phase === 'reconnecting'}
            mic={() => (st().muted ? 0 : levels().mic)}
            out={() => levels().voice}
            working={() => st().agentWorking && st().phase === 'live'}
            dimmed={() => st().muted || failed()}
            onClick={() => st().phase === 'live' && toggleMute()}
          />
        </div>

        {/* ---- failure, or the captions */}
        <Show when={!failed()} fallback={<FailureCard st={st()} onDetails={() => setShowLog(true)} />}>
          <Show when={captionsOn()} fallback={<div style={{ height: '24px' }} />}>
            <Captions st={st()} voice={voice()} />
          </Show>
        </Show>

        {/* ---- controls */}
        <Show when={!failed()}>
          <div class="vc-controls">
            <RoundControl icon={st().muted ? 'mic_off' : 'mic'} label={st().muted ? 'Unmute' : 'Mute'} active={st().muted} onClick={toggleMute} />
            <RoundControl
              icon={captionsOn() ? 'closed_caption' : 'closed_caption_disabled'}
              label="Captions"
              active={captionsOn()}
              toggled={captionsOn()}
              onClick={() => voiceAction({ action: 'captions', on: !captionsOn() })}
            />
            <RoundControl icon="tune" label="Voice" active={false} onClick={() => setShowVoices(true)} />
            <div class="vc-ctl">
              <button class="vc-end" title="End call" aria-label="End call" onClick={end}>
                <Icon name="call_end" size={30} />
              </button>
              <span class="vc-ctl-label" aria-hidden="true">
                End
              </span>
            </div>
          </div>
        </Show>
      </div>

      {/* ---- voice, language and speed */}
      <Show when={showVoices()}>
        <div class="vc-scrim" onClick={() => setShowVoices(false)} />
        <VoicePanel
          onBrowse={() => {
            setShowVoices(false);
            setPickerOpen('call');
          }}
          onClose={() => setShowVoices(false)}
        />
      </Show>

      {/* ---- call log */}
      <Show when={showLog()}>
        <div class="vc-scrim" onClick={() => setShowLog(false)} />
        <CallLogPanel log={st().log} onClose={() => setShowLog(false)} />
      </Show>
    </div>
  );
}

/** [toggled]: an on/off control (a switch for screen readers; the label then says its state). */
function RoundControl(props: { icon: IconName; label: string; active: boolean; toggled?: boolean; onClick: () => void }) {
  return (
    <div class="vc-ctl">
      <button
        class="vc-round"
        classList={{ active: props.active }}
        title={props.label}
        aria-label={props.label}
        role={props.toggled != null ? 'switch' : undefined}
        aria-checked={props.toggled != null ? props.toggled : undefined}
        onClick={() => props.onClick()}
      >
        <Icon name={props.icon} size={23} />
      </button>
      <span class="vc-ctl-label" aria-hidden="true">
        {props.label}
      </span>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ captions

function Captions(props: { st: VoiceCallView; voice: AgyVoice }) {
  let box!: HTMLDivElement;
  createEffect(
    on(
      () => [props.st.lines.length, props.st.lines[props.st.lines.length - 1]?.text.length],
      () => queueMicrotask(() => box && box.scrollTo({ top: box.scrollHeight, behavior: 'smooth' })),
    ),
  );
  return (
    <Show
      when={props.st.lines.length}
      fallback={<div class="vc-captions-empty">{props.st.phase === 'live' ? 'Say what you want done: the agent works in this chat while you talk.' : ''}</div>}
    >
      <div class="vc-captions" ref={box}>
        <For each={props.st.lines}>
          {(line) => (
            <div class="vc-line" classList={{ user: line.role === 'user' }}>
              <div class="vc-line-who" style={line.role === 'user' ? undefined : { color: hex(props.voice.glint, 0.8) }}>
                {line.role === 'user' ? 'You' : props.voice.name}
              </div>
              <div class="vc-line-text" classList={{ interim: line.interim }}>
                {line.text}
              </div>
            </div>
          )}
        </For>
      </div>
    </Show>
  );
}

function FailureCard(props: { st: VoiceCallView; onDetails: () => void }) {
  return (
    <div class="vc-fail">
      <div class="vc-fail-title" role="heading">
        The call couldn't continue
      </div>
      <div class="vc-fail-text">{props.st.error ?? 'Something went wrong.'}</div>
      <div class="vc-fail-actions">
        <Show
          when={props.st.problem === 'update_agy'}
          fallback={
            <button class="vc-pill-btn primary" onClick={() => voiceAction({ action: 'retry' })}>
              Try again
            </button>
          }
        >
          <button
            class="vc-pill-btn primary"
            onClick={() => {
              end();
              openAgentSettings('AGY', { id: 'agy.cli', title: 'Account & CLI' });
            }}
          >
            Update agy
          </button>
        </Show>
        {/* the full error, how far the call got and what the hub logged: to copy */}
        <button class="vc-pill-btn" onClick={props.onDetails}>
          Details
        </button>
        <button class="vc-pill-btn" onClick={end}>
          Close
        </button>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ voice & speed

export function voiceSwatch(v: AgyVoice) {
  return `radial-gradient(circle at 50% 50%, ${hex(v.glint)}, ${hex(v.core)} 50%, ${hex(v.deep)})`;
}

function VoicePanel(props: { onBrowse: () => void; onClose: () => void }) {
  const callVoice = call().voice;
  const callLanguage = call().language;
  const live = inCall();
  // a click on a voice only marks it and plays its sample (to compare them); the call switches on "Switch to …"
  const [marked, setMarked] = createSignal(callVoice);
  const [markedLanguage, setMarkedLanguage] = createSignal(callLanguage);
  onCleanup(stopSample);
  const voiceChanged = () => marked() !== callVoice;
  const languageChanged = () => markedLanguage() !== callLanguage;
  const changed = () => voiceChanged() || languageChanged();
  const target = () => (voiceChanged() && languageChanged() ? null : voiceChanged() ? marked() : languageLabel(markedLanguage()));
  const languages = [LANGUAGE_AUTO, ...VOICE_LANGUAGES.map((l) => l[0])];
  return (
    <div class="vc-sheet" onClick={(e) => e.stopPropagation()}>
      <div class="vc-sheet-handle" />
      <div class="vc-sheet-head">
        <div class="vc-sheet-title" role="heading">
          Voice
        </div>
        <button class="vc-link" onClick={props.onBrowse}>
          Browse voices
        </button>
      </div>
      <div class="vc-hint">{live ? 'Click a voice to hear it, then switch the call to it.' : 'Click a voice to hear it.'}</div>
      <div class="vc-voices" role="radiogroup">
        <For each={AGY_VOICES}>
          {(v) => {
            const on = () => v.name === marked();
            const inUse = v.name === callVoice;
            return (
              <button
                class="vc-voice"
                role="radio"
                aria-checked={on()}
                style={on() ? { background: hex(v.core, 0.22), 'border-color': hex(v.core) } : undefined}
                onClick={() => {
                  setMarked(v.name);
                  playSample(v.name);
                }}
              >
                <div class="vc-voice-row">
                  <span class="vc-swatch" style={{ background: voiceSwatch(v) }} />
                  <span class="vc-voice-name">{v.name}</span>
                  <Show when={sampleLoading() === v.name || samplePlaying() === v.name} fallback={inUse ? <Icon name="check" size={15} /> : null}>
                    <Icon name="volume_up" size={15} color={hex(v.glint)} title="Playing" />
                  </Show>
                </div>
                <div class="vc-voice-tone" classList={{ inuse: inUse }}>
                  {inUse ? 'In use now' : v.tone}
                </div>
              </button>
            );
          }}
        </For>
      </div>
      <div class="vc-sheet-title" role="heading">
        Language
      </div>
      <div class="vc-hint">The language the voice talks in. Computer language uses your computer's language list.</div>
      <div class="vc-chips" role="radiogroup">
        <For each={languages}>
          {(tag) => {
            const english = VOICE_LANGUAGES.find((l) => l[0] === tag)?.[2];
            const label = languageLabel(tag);
            return (
              <button class="vc-chip" classList={{ on: tag === markedLanguage() }} role="radio" aria-checked={tag === markedLanguage()} onClick={() => setMarkedLanguage(tag)}>
                <Show when={tag === callLanguage}>
                  <Icon name="check" size={13} title="In use" />
                </Show>
                {label + (english && english !== label ? ` · ${english}` : '')}
              </button>
            );
          }}
        </For>
      </div>
      <div class="vc-sheet-title" role="heading">
        Speed
      </div>
      <div class="vc-speeds" role="radiogroup">
        <For each={VOICE_SPEEDS}>
          {(s) => (
            <button class="vc-chip grow" classList={{ on: s === voicePrefs().speed }} role="radio" aria-checked={s === voicePrefs().speed} onClick={() => voiceAction({ action: 'speed', speed: s })}>
              {s}×
            </button>
          )}
        </For>
      </div>
      <div class="vc-sheet-actions">
        <button class="vc-pill-btn wide" onClick={props.onClose}>
          {changed() ? 'Cancel' : 'Done'}
        </button>
        <Show when={changed()}>
          {/* only now the choice is saved and the call reconnects with it (once, for voice and language) */}
          <button
            class="vc-pill-btn primary wide2"
            onClick={() => {
              voiceAction({ action: 'switch', voice: marked(), language: markedLanguage() });
              props.onClose();
            }}
          >
            {target() == null ? 'Apply changes' : live ? `Switch to ${target()}` : `Use ${target()}`}
          </button>
        </Show>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ call log

/** What happened in the call: to tell whether the voice agent heard you and why it did (not) answer. */
function CallLogPanel(props: { log: string[]; onClose: () => void }) {
  let box!: HTMLDivElement;
  createEffect(on(() => props.log.length, () => queueMicrotask(() => box && (box.scrollTop = box.scrollHeight))));
  return (
    <div class="vc-sheet" onClick={(e) => e.stopPropagation()}>
      <div class="vc-sheet-head">
        <div class="vc-sheet-title" role="heading">
          Call log
        </div>
        <button class="vc-link" onClick={() => copyText(`AntiGem voice call log\n${props.log.join('\n')}`, 'Call log copied')}>
          Copy
        </button>
      </div>
      <div class="vc-hint">
        “Heard you” followed by nothing means the voice agent got your words but chose not to answer (that is the voice service). Your words still in italics in the captions mean it still
        thinks you are talking: a quiet place, or a short mute, ends your turn.
      </div>
      <div class="vc-log" ref={box}>
        <For each={props.log}>{(line) => <div class="vc-log-line">{line}</div>}</For>
      </div>
      <button class="vc-pill-btn full" onClick={props.onClose}>
        Done
      </button>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ minimized

/** The call while minimized (or running in another view): a bar above the message box (click: open the call). */
export function VoiceCallPill() {
  const st = call;
  const voice = () => voiceOf(st().voice);
  const now = useNow(() => st().connectedAt > 0);
  const pulse = () => 1 + 0.35 * Math.max(levels().voice, st().muted ? 0 : levels().mic * 0.7);
  return (
    <Show when={callActive() && !screenOpen()}>
      <div class="vc-bar" style={{ background: `linear-gradient(to right, ${hex(voice().deep)}, #15171E)` }} onClick={() => setScreenOpen(true)} role="button" title="Open the call">
        <span class="vc-bar-orb" style={{ background: `radial-gradient(circle, ${hex(voice().glint)}, ${hex(voice().core)} 50%, ${hex(voice().deep)})`, transform: `scale(${pulse()})` }} />
        <div class="vc-bar-text">
          <div class="vc-bar-title">Voice call{st().connectedAt > 0 ? ` · ${clockText(st().connectedAt, now())}` : ''}</div>
          <div class="vc-bar-status">{statusLine(st())}</div>
        </div>
        <Show when={st().phase !== 'failed'}>
          <button
            class="vc-icon small"
            title={st().muted ? 'Unmute' : 'Mute'}
            aria-label={st().muted ? 'Unmute' : 'Mute'}
            onClick={(e) => {
              e.stopPropagation();
              toggleMute();
            }}
          >
            <Icon name={st().muted ? 'mic_off' : 'mic'} size={20} />
          </button>
        </Show>
        <button
          class="vc-bar-end"
          title="End call"
          aria-label="End call"
          onClick={(e) => {
            e.stopPropagation();
            end();
          }}
        >
          <Icon name="call_end" size={18} />
        </button>
      </div>
    </Show>
  );
}
