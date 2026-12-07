// Antigravity voice calls (a live spoken call with the agent about one AGY chat): what the extension host
// (src/core/agy/voice) and the webview (webview/src/voice) share. Port of the app's data/voice/AgyVoicePreferences.kt
// (voices, languages, speeds) and the call state of AgyVoiceCall.kt.

/** One of Antigravity's voice-mode voices (the list the Antigravity desktop app offers), with its orb colours. */
export interface AgyVoice {
  name: string;
  tone: string;
  /** Orb colours as 0xRRGGBB: the dark edge, the body and the highlight. */
  deep: number;
  core: number;
  glint: number;
}

export const AGY_VOICES: AgyVoice[] = [
  { name: 'Fola', tone: 'Clear and friendly', deep: 0x1e2e6c, core: 0x688ee4, glint: 0xcedefa },
  { name: 'Arlo', tone: 'Confident and clear', deep: 0x5c3c1c, core: 0xe4b468, glint: 0xf8e4bc },
  { name: 'Cleo', tone: 'Warm and engaging', deep: 0x50244e, core: 0xc87ec0, glint: 0xf0d0ec },
  { name: 'Finn', tone: 'Warm and approachable', deep: 0x1c4844, core: 0x68b0a2, glint: 0xc8ece2 },
  { name: 'Gero', tone: 'Clear and friendly', deep: 0x5e302e, core: 0xe29280, glint: 0xf8d4c8 },
  { name: 'Lora', tone: 'Clear and friendly', deep: 0x1a445e, core: 0x72b6dc, glint: 0xd0ecf8 },
  { name: 'Neno', tone: 'Deep and velvety', deep: 0x2a4026, core: 0x8cb274, glint: 0xd8eac8 },
  { name: 'Olin', tone: 'Light and precise', deep: 0x3a3068, core: 0x9e8ee2, glint: 0xe0dafa },
  { name: 'Tari', tone: 'Confident and clear', deep: 0x4c481c, core: 0xc4be60, glint: 0xeeecc4 },
];

export const voiceOf = (name: string): AgyVoice => AGY_VOICES.find((v) => v.name === name) ?? AGY_VOICES[0];

/** Playback speeds the voice service accepts. */
export const VOICE_SPEEDS = [0.75, 1, 1.25, 1.5, 1.75, 2];

/** "auto" = the computer's languages. */
export const LANGUAGE_AUTO = 'auto';

/** Languages offered for calls: BCP 47 tag, name in that language, English name. */
export const VOICE_LANGUAGES: [tag: string, own: string, english: string][] = [
  ['en-US', 'English', 'English'],
  ['hi-IN', 'हिन्दी', 'Hindi'],
  ['ne-NP', 'नेपाली', 'Nepali'],
  ['bn-IN', 'বাংলা', 'Bengali'],
  ['ur-PK', 'اردو', 'Urdu'],
  ['mr-IN', 'मराठी', 'Marathi'],
  ['ta-IN', 'தமிழ்', 'Tamil'],
  ['te-IN', 'తెలుగు', 'Telugu'],
  ['gu-IN', 'ગુજરાતી', 'Gujarati'],
  ['kn-IN', 'ಕನ್ನಡ', 'Kannada'],
  ['ml-IN', 'മലയാളം', 'Malayalam'],
  ['pa-IN', 'ਪੰਜਾਬੀ', 'Punjabi'],
  ['es-ES', 'Español', 'Spanish'],
  ['fr-FR', 'Français', 'French'],
  ['de-DE', 'Deutsch', 'German'],
  ['pt-BR', 'Português', 'Portuguese'],
  ['it-IT', 'Italiano', 'Italian'],
  ['ru-RU', 'Русский', 'Russian'],
  ['ar-SA', 'العربية', 'Arabic'],
  ['id-ID', 'Bahasa Indonesia', 'Indonesian'],
  ['ja-JP', '日本語', 'Japanese'],
  ['ko-KR', '한국어', 'Korean'],
  ['zh-CN', '中文', 'Chinese'],
];

/** Short name of a language setting for the call screen. */
export function languageLabel(tag: string): string {
  if (tag === LANGUAGE_AUTO) return 'Computer language';
  return VOICE_LANGUAGES.find((l) => l[0] === tag)?.[1] ?? tag;
}

export type VoicePhase = 'idle' | 'connecting' | 'live' | 'reconnecting' | 'ending' | 'failed';

/** What a failure needs from the user, beyond trying again. */
export type VoiceProblem = 'none' | 'update_agy' | 'mic' | 'other';

/** One caption line: what you said, or what the voice said. */
export interface VoiceLine {
  key: number;
  role: 'user' | 'agent';
  seq: number;
  text: string;
  interim: boolean;
}

/** The call as the views draw it (one call at a time per VS Code window). */
export interface VoiceCallView {
  phase: VoicePhase;
  conversationId: string | null;
  title: string;
  voice: string;
  /** LANGUAGE_AUTO or a tag of VOICE_LANGUAGES. */
  language: string;
  /** Epoch ms when the voice agent first said it was listening (0 = not yet): the call timer. */
  connectedAt: number;
  /** Epoch ms the call was started (the chat's "Voice call started" line). */
  startedAt: number;
  muted: boolean;
  agentSpeaking: boolean;
  userSpeaking: boolean;
  /** The call's chat is running a turn right now. */
  agentWorking: boolean;
  attempt: number;
  maxAttempts: number;
  statusText: string;
  error: string | null;
  problem: VoiceProblem;
  lines: VoiceLine[];
  /** What happened in the call ("mm:ss  text"), newest last. */
  log: string[];
  /** How the computer's audio runs (shown under the title): "Echo cancellation on", "Use headphones…". */
  audioNote: string | null;
}

export const IDLE_CALL: VoiceCallView = {
  phase: 'idle',
  conversationId: null,
  title: '',
  voice: AGY_VOICES[0].name,
  language: LANGUAGE_AUTO,
  connectedAt: 0,
  startedAt: 0,
  muted: false,
  agentSpeaking: false,
  userSpeaking: false,
  agentWorking: false,
  attempt: 0,
  maxAttempts: 0,
  statusText: '',
  error: null,
  problem: 'none',
  lines: [],
  log: [],
  audioNote: null,
};

/** Voice call settings (saved in the extension's store). */
export interface VoicePrefsView {
  voice: string;
  speed: number;
  captions: boolean;
  language: string;
  /** A voice was chosen in the voice picker (shown before the first call). */
  picked: boolean;
}

/** One line of a saved voice call: what the user said, what the voice said, or the voice handing work to the agent. */
export interface VoiceChatLine {
  /** ROLE_USER | ROLE_VOICE | ROLE_HANDOFF */
  role: string;
  text: string;
  time?: string | null;
}

/** A voice call the hub saved for a chat (`GET /voice/chats`). */
export interface VoiceChatRecord {
  startedAt?: string | null;
  stoppedAt?: string | null;
  lines: VoiceChatLine[];
}

/** What a view asks of the call. */
export type VoiceAction =
  | { action: 'start'; conversationId: string; isNew: boolean; title: string; modelId: string | null; workspaceUri: string | null }
  | { action: 'end' }
  | { action: 'retry' }
  | { action: 'mute' }
  | { action: 'captions'; on: boolean }
  | { action: 'speed'; speed: number }
  /** Voice and/or language (saved; a call going on reconnects once with them). */
  | { action: 'switch'; voice: string; language: string }
  /** The voice picker's choice (saved; the picker is not shown before calls any more). */
  | { action: 'pick'; voice: string }
  /** A voice sample to play (the next of its three each time): answered with voiceSample. */
  | { action: 'sample'; voice: string }
  /** A view plays (or stopped playing) a voice sample: the microphone sends silence meanwhile. */
  | { action: 'samplePlaying'; playing: boolean }
  /** The saved calls of a chat: answered with voiceChats. */
  | { action: 'chats'; conversationId: string };

/** RFC 3339 time as the hub writes it ("2026-11-09T14:11:44.019094858Z", or with an offset) → epoch ms. */
export function parseIsoMillis(s: string | null | undefined): number | null {
  if (!s || s.length < 19) return null;
  // Date.parse takes at most milliseconds: cut the fraction to 3 digits
  const t = Date.parse(s.replace(/(\.\d{3})\d+/, '$1'));
  // (Go's zero time, "0001-01-01T00:00:00Z", means not set)
  return Number.isFinite(t) && t > 0 ? t : null;
}

export function recordStartMs(r: VoiceChatRecord): number | null {
  return parseIsoMillis(r.startedAt);
}

export function recordDurationMs(r: VoiceChatRecord): number | null {
  const s = parseIsoMillis(r.startedAt);
  const e = parseIsoMillis(r.stoppedAt);
  return s != null && e != null ? Math.max(0, e - s) : null;
}

/** "3m 01s" / "42s", as the Antigravity app writes call lengths. */
export function voiceCallLength(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  const m = Math.floor(s / 60);
  return m > 0 ? `${m}m ${String(s % 60).padStart(2, '0')}s` : `${s}s`;
}
