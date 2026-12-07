// Antigravity voice calls in a view: the call as the host runs it (src/core/agy/voice), the call settings, the orb's
// levels, the saved calls of the open chat, voice samples, and the call button's flow (the app's ChatScreen
// onStartVoiceCall: voice picker before the first call, refusals for cloud chats and a stopped hub).
import { createSignal } from 'solid-js';
import type { ViewToHost } from '@shared/protocol';
import { IDLE_CALL, type VoiceAction, type VoiceCallView, type VoiceChatRecord, type VoicePrefsView } from '@shared/voice';
import { host } from '../host';
import { agentStatus, chatWorkspaceUri, currentModelId, newChatProjectUri, send, setState, showToast, state } from '../state/store';

export const CLOUD_CHAT_NO_VOICE =
  "Voice calls don't work in cloud chats: agy only allows them in chats that run on the Antigravity server. Pick a local project for this chat (before sending), or call from a local chat.";

export const [call, setCall] = createSignal<VoiceCallView>(IDLE_CALL);
export const [voicePrefs, setVoicePrefs] = createSignal<VoicePrefsView>({ voice: 'Fola', speed: 1, captions: true, language: 'auto', picked: false });
/** Microphone and voice loudness 0..1 (about 20 updates a second while a call runs). */
export const [levels, setLevels] = createSignal({ mic: 0, voice: 0 });
/** Chat id → the calls the hub saved for it, oldest first. */
export const [voiceChats, setVoiceChats] = createSignal<Record<string, VoiceChatRecord[]>>({});
/** This view shows the call screen (it started the call, or opened it); otherwise the bar above the message box. */
export const [screenOpen, setScreenOpen] = createSignal(false);
/** The voice picker: before the first call ('first'), or from the call's Voice panel ('call'). */
export const [pickerOpen, setPickerOpen] = createSignal<'first' | 'call' | null>(null);
export const [openTranscript, setOpenTranscript] = createSignal<VoiceChatRecord | null>(null);
export const [samplePlaying, setSamplePlaying] = createSignal<string | null>(null);
export const [sampleLoading, setSampleLoading] = createSignal<string | null>(null);

export const voiceAction = (a: VoiceAction) => send({ type: 'voice', ...a } as ViewToHost);

export const callActive = () => call().phase !== 'idle';
export const inCall = () => ['connecting', 'live', 'reconnecting'].includes(call().phase);

host.onMessage((m) => {
  switch (m.type) {
    case 'voiceCall': {
      const was = call().phase;
      setCall((prev) => ({ ...m.call, log: m.call.log ?? prev.log }) as VoiceCallView);
      setVoicePrefs(m.prefs);
      // the call is over: its screen closes (a failed call stays open to show why)
      if (m.call.phase === 'idle' && was !== 'idle') setScreenOpen(false);
      break;
    }
    case 'voiceLevels':
      setLevels({ mic: m.mic, voice: m.voice });
      break;
    case 'voiceChats':
      setVoiceChats((all) => ({ ...all, [m.conversationId]: m.chats }));
      break;
    case 'voiceSample':
      onSample(m.voice, m.dataUrl, m.error);
      break;
  }
});

// ------------------------------------------------------------------------------------------------ starting a call

/** The call button in the message box (AGY chats). */
export function onCallButton() {
  if (callActive()) {
    setScreenOpen(true);
    return;
  }
  if (agentStatus('AGY')?.state !== 'online') {
    showToast('Start Antigravity to call it (Settings → Antigravity).', 'error');
    return;
  }
  // agy refuses voice calls for cloud chats (its /voice/ws answers 404 for them)
  if (state.chat.conversation?.cloudProjectId != null) {
    showToast(CLOUD_CHAT_NO_VOICE, 'info');
    return;
  }
  if (!voicePrefs().picked) {
    setPickerOpen('first');
    return;
  }
  beginCall();
}

function uuid(): string {
  if (crypto.randomUUID) return crypto.randomUUID();
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = (Math.random() * 16) | 0;
    return (c === 'x' ? r : (r & 0x3) | 0x8).toString(16);
  });
}

/** Calls Antigravity about the chat on screen (a new chat starts on the hub first). */
export function beginCall() {
  const isNew = !state.chat.conversationId || (!state.chat.order.length && !state.chat.conversation);
  const conversationId = state.chat.conversationId ?? uuid();
  if (!state.chat.conversationId) setState('chat', 'conversationId', conversationId);
  const t = state.chat.conversation?.title;
  setScreenOpen(true);
  voiceAction({
    action: 'start',
    conversationId,
    isNew,
    title: t && t !== 'New Chat' ? t : 'Voice chat',
    modelId: currentModelId('AGY'),
    workspaceUri: chatWorkspaceUri() ?? newChatProjectUri(),
  });
}

// ------------------------------------------------------------------------------------------------ voice samples

let audio: HTMLAudioElement | null = null;

/** Plays [voice]'s next sample (agy serves three per voice; the host fetches and keeps them). */
export function playSample(voice: string) {
  stopSample();
  setSampleLoading(voice);
  voiceAction({ action: 'sample', voice });
}

export function stopSample() {
  if (audio) {
    audio.pause();
    audio = null;
  }
  if (samplePlaying()) voiceAction({ action: 'samplePlaying', playing: false });
  setSamplePlaying(null);
  setSampleLoading(null);
}

function onSample(voice: string, dataUrl: string | null, error?: string) {
  if (sampleLoading() !== voice) return;
  setSampleLoading(null);
  if (!dataUrl) {
    showToast(error ?? `Couldn't load ${voice}'s sample`, 'error');
    return;
  }
  const a = new Audio(dataUrl);
  audio = a;
  a.onended = () => {
    if (audio === a) stopSample();
  };
  a.play().then(
    () => {
      if (audio !== a) return;
      setSamplePlaying(voice);
      // the call's microphone sends silence meanwhile: the voice agent must not hear the sample
      voiceAction({ action: 'samplePlaying', playing: true });
    },
    (e) => {
      if (audio === a) stopSample();
      showToast(`Couldn't play ${voice}'s sample: ${e instanceof Error ? e.message : e}`, 'error');
    },
  );
}

// ------------------------------------------------------------------------------------------------ texts

/** "01:23" (or "1:02:03") since [connectedAt] (epoch ms). */
export function clockText(connectedAt: number, now: number): string {
  const s = Math.max(0, Math.floor((now - connectedAt) / 1000));
  const p = (n: number) => String(n).padStart(2, '0');
  return s >= 3600 ? `${Math.floor(s / 3600)}:${p(Math.floor(s / 60) % 60)}:${p(s % 60)}` : `${p(Math.floor(s / 60))}:${p(s % 60)}`;
}

export function statusLine(st: VoiceCallView): string {
  switch (st.phase) {
    case 'connecting':
      return st.statusText || 'Connecting…';
    case 'reconnecting':
      return st.statusText.startsWith('Switching') ? st.statusText : st.maxAttempts > 0 ? `Reconnecting… (${st.attempt}/${st.maxAttempts})` : 'Reconnecting…';
    case 'ending':
      return 'Ending…';
    case 'failed':
      return 'Call ended';
    case 'idle':
      return '';
    case 'live':
      if (st.muted) return "You're muted";
      if (st.agentSpeaking) return `${st.voice} is speaking · talk to interrupt`;
      if (st.userSpeaking) return 'Listening…';
      if (st.agentWorking) return 'The agent is working on it…';
      return 'Listening';
  }
}
