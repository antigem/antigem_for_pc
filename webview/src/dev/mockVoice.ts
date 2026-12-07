// `?mock`: a pretend Antigravity voice call for the browser (src/core/agy/voice is the real one): connecting steps,
// the voice agent listening, captions from both sides, the orb's levels, a voice switch, a saved call in the chat
// "Refactor the bridge websocket hub". `&voicefail=1`: the call fails while connecting (the failure card + call log).
import type { HostToView, ViewToHost } from '@shared/protocol';
import { IDLE_CALL, type VoiceCallView, type VoiceChatRecord, type VoicePrefsView } from '@shared/voice';

type Post = (m: HostToView) => void;

export function createMockVoice(post: Post) {
  const params = new URLSearchParams(location.search);
  let prefs: VoicePrefsView = { voice: 'Fola', speed: 1, captions: true, language: 'auto', picked: params.has('voicepicked') };
  let st: VoiceCallView = { ...IDLE_CALL };
  let timers: number[] = [];
  let levelTimer = 0;
  let key = 0;
  const later = (ms: number, f: () => void) => timers.push(window.setTimeout(f, ms));
  const clear = () => {
    timers.forEach(clearTimeout);
    timers = [];
    clearInterval(levelTimer);
    levelTimer = 0;
  };
  const t0 = Date.now();
  const stamp = () => {
    const s = Math.floor((Date.now() - st.startedAt) / 1000);
    return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
  };
  const push = (p: Partial<VoiceCallView>, note?: string) => {
    st = { ...st, ...p, log: note ? [...st.log, `${stamp()}  ${note}`] : st.log };
    post({ type: 'voiceCall', call: st, prefs });
  };
  const levels = (speaking: () => boolean, talking: () => boolean) => {
    clearInterval(levelTimer);
    levelTimer = window.setInterval(() => {
      const t = (Date.now() - t0) / 1000;
      const voice = speaking() ? 0.25 + 0.45 * Math.abs(Math.sin(t * 6.1)) * Math.abs(Math.sin(t * 1.7)) : 0;
      const mic = st.muted ? 0 : talking() ? 0.3 + 0.4 * Math.abs(Math.sin(t * 5.3)) : 0.03 * Math.random();
      post({ type: 'voiceLevels', mic, voice });
    }, 50);
  };
  const say = (role: 'user' | 'agent', text: string, interim = false) => {
    const lines = [...st.lines];
    const last = lines[lines.length - 1];
    if (last && last.role === role && (last.interim || role === 'agent') && interim !== undefined && last.text && text.startsWith(last.text)) lines[lines.length - 1] = { ...last, text, interim };
    else lines.push({ key: ++key, role, seq: key, text, interim });
    push({ lines, userSpeaking: role === 'user' && interim, agentSpeaking: role === 'agent' });
  };

  const live = () => {
    push({ phase: 'live', connectedAt: st.connectedAt || Date.now(), statusText: '', attempt: 0, maxAttempts: 0 }, 'Voice agent: listening');
    let speaking = false;
    let talking = false;
    levels(
      () => speaking,
      () => talking,
    );
    const script: [number, () => void][] = [
      [1200, () => ((talking = true), say('user', 'Can you', true))],
      [1700, () => say('user', 'Can you check why the', true)],
      [2300, () => say('user', 'Can you check why the hub tests fail?', true)],
      [3000, () => ((talking = false), say('user', 'Can you check why the hub tests fail?', false), push({}, 'Heard you: “Can you check why the hub tests fail?”'))],
      [3600, () => ((speaking = true), say('agent', 'Sure, I’ll ask the agent'), push({}, 'The voice answers'))],
      [4300, () => say('agent', 'Sure, I’ll ask the agent to run the hub tests and')],
      [5200, () => say('agent', 'Sure, I’ll ask the agent to run the hub tests and look at the failures. I’ll tell you what it finds.')],
      [7000, () => ((speaking = false), push({ agentSpeaking: false, agentWorking: true }))],
      [13000, () => push({ agentWorking: false })],
    ];
    for (const [ms, f] of script) later(ms, f);
  };

  const start = () => {
    clear();
    key = 0;
    st = { ...IDLE_CALL, phase: 'connecting', title: 'Refactor the bridge websocket hub', voice: prefs.voice, language: prefs.language, startedAt: Date.now(), statusText: 'Getting the chat ready…', conversationId: 'agy-refactor', log: [] };
    push({});
    later(500, () => push({ statusText: 'Checking the hub…' }));
    later(900, () => push({ statusText: 'Opening the microphone…' }));
    later(1300, () => push({ statusText: 'Connecting to the voice agent…', audioNote: 'Echo cancellation on' }, 'Audio: parecord + pacat, echo cancellation on (PipeWire / PulseAudio)'));
    later(1900, () => push({}, `Connected to the hub (voice ${prefs.voice}, language en-US)`));
    if (params.get('voicefail') === '1') {
      later(3200, () =>
        push(
          { phase: 'failed', error: 'The voice service is unavailable right now.', problem: 'none', statusText: '' },
          'Call failed: The voice service is unavailable right now.',
        ),
      );
      later(3300, () => push({ log: [...st.log, '──── Details of the failure (Copy, or screenshot this) ────', 'Error shown: The voice service is unavailable right now.', 'Hub link: accepted (HTTP 101), 1.2 s before the failure', '──── End of details ────'] }));
      return;
    }
    later(2600, () => push({}, 'Voice agent: starting'));
    later(3400, live);
  };

  const saved: VoiceChatRecord = {
    startedAt: new Date(Date.now() - 20 * 60_000).toISOString(),
    stoppedAt: new Date(Date.now() - 17 * 60_000 + 1000).toISOString(),
    lines: [
      { role: 'ROLE_USER', text: 'Split the hub into a reader and a writer goroutine.', time: new Date(Date.now() - 20 * 60_000 + 4000).toISOString() },
      { role: 'ROLE_VOICE', text: 'Got it. I’ll have the agent split the hub and keep one lock for the client map.', time: new Date(Date.now() - 20 * 60_000 + 9000).toISOString() },
      { role: 'ROLE_HANDOFF', text: '', time: new Date(Date.now() - 20 * 60_000 + 11000).toISOString() },
      { role: 'ROLE_USER', text: 'And add a test for the shutdown path.', time: new Date(Date.now() - 18 * 60_000).toISOString() },
      { role: 'ROLE_VOICE', text: 'Added that to the list.', time: new Date(Date.now() - 18 * 60_000 + 3000).toISOString() },
    ],
  };

  // a short soft tone as a "sample" (the real ones are agy's mp3s)
  const sampleUrl = (() => {
    const rate = 16000;
    const n = rate;
    const buf = new DataView(new ArrayBuffer(44 + n * 2));
    const w = (o: number, s: string) => [...s].forEach((c, i) => buf.setUint8(o + i, c.charCodeAt(0)));
    w(0, 'RIFF');
    buf.setUint32(4, 36 + n * 2, true);
    w(8, 'WAVEfmt ');
    buf.setUint32(16, 16, true);
    buf.setUint16(20, 1, true);
    buf.setUint16(22, 1, true);
    buf.setUint32(24, rate, true);
    buf.setUint32(28, rate * 2, true);
    buf.setUint16(32, 2, true);
    buf.setUint16(34, 16, true);
    w(36, 'data');
    buf.setUint32(40, n * 2, true);
    for (let i = 0; i < n; i++) buf.setInt16(44 + i * 2, Math.round(Math.sin((2 * Math.PI * 330 * i) / rate) * 1500 * Math.min(1, (n - i) / 2000)), true);
    let bin = '';
    new Uint8Array(buf.buffer).forEach((b) => (bin += String.fromCharCode(b)));
    return `data:audio/wav;base64,${btoa(bin)}`;
  })();

  return {
    ready() {
      post({ type: 'voiceCall', call: st, prefs });
    },
    handle(m: ViewToHost): boolean {
      if (m.type !== 'voice') return false;
      switch (m.action) {
        case 'start':
          if (st.phase === 'idle') start();
          break;
        case 'end':
          if (st.phase === 'failed') {
            clear();
            st = { ...IDLE_CALL };
            push({});
            break;
          }
          clear();
          push({ phase: 'ending', statusText: 'Ending…', agentSpeaking: false });
          later(600, () => {
            st = { ...IDLE_CALL };
            push({});
            post({ type: 'voiceLevels', mic: 0, voice: 0 });
            post({ type: 'voiceChats', conversationId: 'agy-refactor', chats: [saved, { startedAt: new Date(Date.now() - 60_000).toISOString(), stoppedAt: new Date().toISOString(), lines: [{ role: 'ROLE_USER', text: 'Can you check why the hub tests fail?' }, { role: 'ROLE_VOICE', text: 'Sure, I’ll ask the agent to run the hub tests.' }] }] });
          });
          break;
        case 'retry':
          start();
          break;
        case 'mute':
          push({ muted: !st.muted });
          break;
        case 'captions':
          prefs = { ...prefs, captions: m.on };
          push({});
          break;
        case 'speed':
          prefs = { ...prefs, speed: m.speed };
          push({});
          break;
        case 'pick':
          prefs = { ...prefs, voice: m.voice, picked: true };
          if (st.phase === 'live' && m.voice !== st.voice) {
            push({ phase: 'reconnecting', voice: m.voice, statusText: `Switching to ${m.voice}…` }, `Switching to ${m.voice}`);
            later(1200, () => push({ phase: 'live', statusText: '' }, 'Voice agent: listening'));
          } else push({});
          break;
        case 'switch':
          prefs = { ...prefs, voice: m.voice, language: m.language };
          if (st.phase === 'live') {
            push({ phase: 'reconnecting', voice: m.voice, language: m.language, statusText: `Switching to ${m.voice}…` }, `Switching to ${m.voice}`);
            later(1200, () => push({ phase: 'live', statusText: '' }, 'Voice agent: listening'));
          } else push({});
          break;
        case 'sample':
          setTimeout(() => post({ type: 'voiceSample', voice: m.voice, dataUrl: sampleUrl }), 250);
          break;
        case 'chats':
          if (m.conversationId === 'agy-refactor') post({ type: 'voiceChats', conversationId: m.conversationId, chats: [saved] });
          break;
      }
      return true;
    },
  };
}
