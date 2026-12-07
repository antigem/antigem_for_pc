// The voice picker (the app's AgyVoicePicker.kt, as in the Antigravity desktop app): one big orb per voice; flip
// through them (arrows, ← / →, or a swipe) to hear each one, then use it. Shown before the first voice call, and from
// the call's Voice panel ("Browse voices").
import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import { Portal } from 'solid-js/web';
import { AGY_VOICES } from '@shared/voice';
import { Icon } from '../ui/primitives';
import { Orb, hex } from './Orb';
import { voiceSwatch } from './CallScreen';
import { beginCall, call, pickerOpen, playSample, sampleLoading, samplePlaying, setPickerOpen, stopSample, voiceAction, voicePrefs } from './state';

const PAD = 56;

export function VoicePickerHost() {
  return (
    <Show when={pickerOpen()} keyed>
      {(mode) => (
        <Portal>
          <Picker mode={mode} />
        </Portal>
      )}
    </Show>
  );
}

function Picker(props: { mode: 'first' | 'call' }) {
  const voices = AGY_VOICES;
  const startName = props.mode === 'call' && call().phase !== 'idle' ? call().voice : voicePrefs().voice;
  const [page, setPage] = createSignal(Math.max(0, voices.findIndex((v) => v.name === startName)));
  const [width, setWidth] = createSignal(320);
  const [drag, setDrag] = createSignal(0);
  const current = () => voices[page()];
  let pager!: HTMLDivElement;

  // landing on a voice plays it
  createEffect(
    on(page, (p) => {
      const t = setTimeout(() => playSample(voices[p].name), 220);
      onCleanup(() => clearTimeout(t));
    }),
  );
  onCleanup(stopSample);

  const close = () => {
    stopSample();
    setPickerOpen(null);
  };
  const choose = () => {
    stopSample();
    const name = current().name;
    setPickerOpen(null);
    voiceAction({ action: 'pick', voice: name });
    if (props.mode === 'first') beginCall();
  };
  const go = (d: number) => setPage((p) => Math.min(voices.length - 1, Math.max(0, p + d)));

  const onKey = (e: KeyboardEvent) => {
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowLeft') go(-1);
    else if (e.key === 'ArrowRight') go(1);
    else if (e.key === 'Enter') choose();
    else return;
    e.preventDefault();
    e.stopPropagation();
  };
  onMount(() => {
    document.addEventListener('keydown', onKey, true);
    const ro = new ResizeObserver(() => setWidth(pager.clientWidth));
    ro.observe(pager);
    setWidth(pager.clientWidth);
    onCleanup(() => ro.disconnect());
  });
  onCleanup(() => document.removeEventListener('keydown', onKey, true));

  // a swipe: the pages follow the pointer, then settle on the nearest one
  let x0 = 0;
  let dragging = false;
  const down = (e: PointerEvent) => {
    if ((e.target as HTMLElement).closest('button')) return;
    dragging = true;
    x0 = e.clientX;
    pager.setPointerCapture(e.pointerId);
  };
  const move = (e: PointerEvent) => dragging && setDrag(e.clientX - x0);
  const up = () => {
    if (!dragging) return;
    dragging = false;
    const dx = drag();
    setDrag(0);
    if (dx < -40) go(1);
    else if (dx > 40) go(-1);
  };

  const pageW = () => Math.max(160, width() - PAD * 2);
  const speakingLevel = (name: string, i: number) => (t: number) =>
    samplePlaying() === name ? 0.22 + 0.38 * Math.abs(Math.sin(t * 7.3)) * (0.55 + 0.45 * Math.abs(Math.sin(t * 2.1 + i))) : 0;

  return (
    <div class="vp-screen" style={{ 'background-color': hex(current().deep) }} role="dialog" aria-label="Choose a voice">
      <div class="vp-top">
        <button class="vc-icon" title="Close (Esc)" aria-label="Close" onClick={close}>
          <Icon name="close" size={24} />
        </button>
      </div>
      <div class="vp-title" role="heading">
        Choose a voice
      </div>
      <div class="vp-sub">
        {props.mode === 'call' ? 'Flip through to hear each voice (← →). The call switches to the one you pick.' : 'Flip through to hear each voice (← →). You can change it during a call too.'}
      </div>
      <div class="vp-pager" ref={pager} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={up}>
        <div class="vp-track" classList={{ dragging: drag() !== 0 }} style={{ transform: `translateX(${PAD - page() * pageW() + drag()}px)` }}>
          <For each={voices}>
            {(v, i) => {
              const near = () => Math.abs(i() - page()) <= 1;
              return (
                <div class="vp-page" classList={{ current: i() === page() }} style={{ width: `${pageW()}px` }} aria-hidden={i() !== page()} onClick={() => i() !== page() && setPage(i())}>
                  <div class="vp-orb-box">
                    <Show when={near()} fallback={<span class="vp-dot-orb" style={{ background: voiceSwatch(v) }} />}>
                      <Orb class="vp-orb" voice={() => v} connecting={() => false} mic={() => 0} out={speakingLevel(v.name, i())} />
                    </Show>
                  </div>
                  <div class="vp-name">{v.name}</div>
                  <div class="vp-tone">{v.tone}</div>
                  <button class="vc-pill-btn" style={{ 'margin-top': '14px' }} tabIndex={i() === page() ? 0 : -1} onClick={() => playSample(v.name)}>
                    <Show when={sampleLoading() === v.name} fallback={<Icon name="replay" size={16} />}>
                      <span class="vp-spin" />
                    </Show>
                    {samplePlaying() === v.name ? 'Playing…' : 'Play again'}
                  </button>
                </div>
              );
            }}
          </For>
        </div>
        {/* arrows for those who prefer clicking */}
        <button class="vc-icon vp-arrow left" disabled={page() === 0} aria-label="Previous voice" onClick={() => go(-1)}>
          <Icon name="chevron_left" size={28} />
        </button>
        <button class="vc-icon vp-arrow right" disabled={page() === voices.length - 1} aria-label="Next voice" onClick={() => go(1)}>
          <Icon name="chevron_right" size={28} />
        </button>
      </div>
      <div class="vp-dots">
        <For each={voices}>{(v, i) => <span class="vp-pdot" classList={{ on: i() === page() }} style={i() === page() ? { background: hex(v.core) } : undefined} />}</For>
      </div>
      <button class="vp-choose" onClick={choose}>
        {props.mode === 'first' ? `Call with ${current().name}` : `Use ${current().name}`}
      </button>
    </div>
  );
}
