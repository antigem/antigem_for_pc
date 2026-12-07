// Voice calls in the chat (the app's ui/voice/AgyVoiceTranscript.kt): a wavy-line divider per call ("Voice call ·
// 2:11 PM · 3m 01s", click: its transcript; "Voice call started · 2:11 PM" while it goes on, click: the call), the
// transcript sheet, and the layer App mounts (call screen, picker, sheet; asks the host for the open chat's calls).
import { createEffect, createMemo, createRoot, For, on, Show } from 'solid-js';
import { parseIsoMillis, recordDurationMs, recordStartMs, voiceCallLength, type VoiceChatRecord } from '@shared/voice';
import { BottomSheet, Icon } from '../ui/primitives';
import { copyText, state } from '../state/store';
import { VoiceCallScreen } from './CallScreen';
import { VoicePickerHost } from './VoicePicker';
import { call, openTranscript, setOpenTranscript, setScreenOpen, voiceAction, voiceChats } from './state';

export interface CallItem {
  key: string;
  startedAt: number;
  durationMs: number | null;
  live: boolean;
  record: VoiceChatRecord | null;
}

/** The open AGY chat's calls (saved by the hub) and the one going on now, oldest first. */
export const callItems = createRoot(() =>
  createMemo<CallItem[]>(() => {
    const id = state.chat.conversationId;
    if (state.chat.agent !== 'AGY' || !id) return [];
    const c = call();
    const live = c.phase !== 'idle' && c.conversationId === id && c.startedAt > 0;
    const out: CallItem[] = [];
    for (const r of voiceChats()[id] ?? []) {
      const s = recordStartMs(r);
      if (s == null) continue;
      // the call going on now is shown live, not from an unfinished saved copy
      if (live && parseIsoMillis(r.stoppedAt) == null) continue;
      out.push({ key: `${id}_${s}`, startedAt: s, durationMs: recordDurationMs(r), live: false, record: r });
    }
    if (live) out.push({ key: `${id}_live`, startedAt: c.startedAt, durationMs: null, live: true, record: null });
    return out.sort((a, b) => a.startedAt - b.startedAt);
  }),
);

const clockTime = (ms: number) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

let waveIds = 0;

/** A call in the chat, as a wavy-line divider with a headset (blue while it goes on). */
export function VoiceCallMarker(props: { item: CallItem }) {
  const id = `vwave-${++waveIds}`;
  const label = () => {
    const time = clockTime(props.item.startedAt);
    if (props.item.live) return `Voice call started · ${time}`;
    if (props.item.durationMs != null) return `Voice call · ${time} · ${voiceCallLength(props.item.durationMs)}`;
    return `Voice call · ${time}`;
  };
  const wave = () => (
    <svg class="wave" height="7" aria-hidden="true">
      <defs>
        <pattern id={id} width="16" height="7" patternUnits="userSpaceOnUse">
          <path d="M0 3.5 Q4 0 8 3.5 T16 3.5" fill="none" stroke="currentColor" stroke-width="1" />
        </pattern>
      </defs>
      <rect width="100%" height="7" fill={`url(#${id})`} />
    </svg>
  );
  return (
    <button
      class="wave-divider vc-marker"
      classList={{ live: props.item.live }}
      title={props.item.live ? 'Open the call' : 'Show the transcript'}
      onClick={() => (props.item.live ? setScreenOpen(true) : setOpenTranscript(props.item.record))}
    >
      {wave()}
      <span class="wave-label vc-marker-label">
        <Icon name="headset_mic" size={14} />
        {label()}
      </span>
      {wave()}
    </button>
  );
}

/** The transcript of a saved call: what you said, what the voice said, and when it handed work to the agent. */
function TranscriptBody(props: { record: VoiceChatRecord }) {
  const lines = () => props.record.lines.filter((l) => l.role === 'ROLE_HANDOFF' || l.text.trim());
  const subtitle = () => {
    const s = recordStartMs(props.record);
    const d = recordDurationMs(props.record);
    return [s != null ? clockTime(s) : null, d != null ? voiceCallLength(d) : null].filter(Boolean).join(' · ');
  };
  const copy = () => {
    const text = lines()
      .map((l) => {
        const at = parseIsoMillis(l.time);
        const t = at != null ? `[${clockTime(at)}] ` : '';
        if (l.role === 'ROLE_HANDOFF') return `${t}→ Sent to the agent`;
        return l.role === 'ROLE_USER' ? `${t}You: ${l.text}` : `${t}Voice: ${l.text}`;
      })
      .join('\n\n');
    copyText(text, 'Transcript copied');
  };
  return (
    <div class="vt-body">
      <div class="vt-head">
        <Icon name="headset_mic" size={18} color="var(--info)" />
        <div class="vt-titles">
          <div class="vt-title">Voice transcript</div>
          <Show when={subtitle()}>
            <div class="vt-sub">{subtitle()}</div>
          </Show>
        </div>
        <button class="text-btn" onClick={copy}>
          Copy
        </button>
      </div>
      <div class="vt-lines">
        <For each={lines()}>
          {(l) => {
            const at = parseIsoMillis(l.time);
            const time = at != null ? ` · ${clockTime(at)}` : '';
            if (l.role === 'ROLE_HANDOFF')
              return (
                <div class="vt-handoff">
                  <Icon name="arrow_forward" size={13} />
                  Sent to the agent{time}
                </div>
              );
            if (l.role === 'ROLE_USER')
              return (
                <div class="vt-line user">
                  <div class="vt-who">You{time}</div>
                  <div class="vt-bubble">{l.text}</div>
                </div>
              );
            return (
              <div class="vt-line">
                <div class="vt-who voice">Voice{time}</div>
                <div class="vt-text">{l.text}</div>
              </div>
            );
          }}
        </For>
      </div>
    </div>
  );
}

/** Everything of voice calls that floats over the view (App mounts it once). */
export function VoiceLayer() {
  // the open AGY chat's saved calls (a chat the hub has: a new one has none)
  createEffect(
    on(
      () => [state.chat.agent, state.chat.conversationId, state.chat.conversation?.id] as const,
      ([agent, id, onHub]) => {
        if (agent === 'AGY' && id && onHub) voiceAction({ action: 'chats', conversationId: id });
      },
    ),
  );
  return (
    <>
      <VoiceCallScreen />
      <VoicePickerHost />
      <BottomSheet open={!!openTranscript()} onClose={() => setOpenTranscript(null)}>
        <Show when={openTranscript()} keyed>
          {(r) => <TranscriptBody record={r} />}
        </Show>
      </BottomSheet>
    </>
  );
}
