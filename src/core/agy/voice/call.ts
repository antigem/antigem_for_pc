// Antigravity voice mode: a live spoken call with the agent about one AGY chat (port of the app's
// data/voice/AgyVoiceCall.kt + AgyVoiceDiagnostics.kt). The agy hub (1.5 or newer) serves it on `/voice/ws`; the voice
// agent runs at Google and drives the chat itself, so what it does shows up in the chat as usual while the call goes on.
//
// Protocol (exa.remote_agent_proxy_pb, proto/Voice.proto): 16 kHz 16-bit mono microphone audio goes out in 40 ms
// frames; the hub answers with 24 kHz 16-bit mono speech, live captions for both sides, "stop playing" when the user
// talks over the voice, and the session state. One call at a time per VS Code window; the computer's audio runs
// through audio.ts.
import os from 'node:os';
import protobuf from 'protobufjs';
import path from 'node:path';
import fs from 'node:fs';
import WebSocket from 'ws';
import type { Logger } from '../../types';
import { loadRoot } from '../proto';
import { IDLE_CALL, LANGUAGE_AUTO, VOICE_LANGUAGES, languageLabel, type VoiceCallView, type VoiceLine, type VoiceProblem } from '../../../../shared/voice';
import { AudioUnavailable, MIC_RATE, VOICE_RATE, openAudio, type AudioIo } from './audio';

const MIC_CHUNK_SAMPLES = 640; // 40 ms per frame, as the Antigravity app sends
const MIC_CHUNK_BYTES = MIC_CHUNK_SAMPLES * 2;
const PLAY_SLICE_BYTES = 960; // 20 ms: talking over the voice cuts it within a slice
/** How far ahead of real time the voice is handed to the speaker (more: smoother; less: stops sooner). */
const PLAY_LEAD_MS = 120;
/** The speaker program's own buffer (pacat / pw-play latency): the voice still sounds this long after the last slice. */
const DEVICE_LATENCY_MS = 60;
const PROTOCOL = 'jetski-voice-proto';
const MAX_LINK_RETRIES = 3;
/** The microphone dropped (device change, audio server restart): opened again this many times per call. */
const MAX_AUDIO_RESTARTS = 3;
/** Lines kept in the call log (a failure adds its details: the hub's own voice log). */
const LOG_MAX = 600;

// ------------------------------------------------------------------------------------------------ proto

let voiceTypes: { client: protobuf.Type; server: protobuf.Type; model: protobuf.Enum } | null = null;

function types() {
  if (voiceTypes) return voiceTypes;
  const root = loadRoot();
  // Voice.proto (dist/proto) is parsed into the hub's root: its `Model` is the one already loaded there (its import
  // line is not followed, so another copy of LanguageServerService.proto can never come in)
  const dir = [path.join(__dirname, 'proto'), path.join(__dirname, '..', 'proto'), path.join(process.cwd(), 'proto')].find((d) => fs.existsSync(path.join(d, 'Voice.proto')));
  if (!dir) throw new Error('Voice.proto not found');
  if (!root.lookup('exa.remote_agent_proxy_pb.VoiceClientMessage')) protobuf.parse(fs.readFileSync(path.join(dir, 'Voice.proto'), 'utf8'), root, { keepCase: true });
  root.resolveAll();
  voiceTypes = {
    client: root.lookupType('exa.remote_agent_proxy_pb.VoiceClientMessage'),
    server: root.lookupType('exa.remote_agent_proxy_pb.VoiceServerMessage'),
    model: root.lookupEnum('exa.language_server_pb.Model'),
  };
  return voiceTypes;
}

/** A model id as the picker has it (enum name or number) → the hub's `Model` number (0 = not known). */
export function modelNumber(modelId: string | null | undefined): number {
  if (!modelId) return 0;
  if (/^\d+$/.test(modelId)) return Number(modelId);
  try {
    return types().model.values[modelId] ?? 0;
  } catch {
    return 0;
  }
}

const STATE = ['STATE_UNSPECIFIED', 'STARTING', 'LISTENING', 'RETRYING', 'STOPPING', 'FAILED'];
const FAILURE = ['FAILURE_REASON_UNSPECIFIED', 'SERVER_UNAVAILABLE', 'THROTTLED', 'SETUP_STALLED', 'CONNECTION_FAILED', 'ACCESS_DENIED', 'TIMEOUT', 'OTHER', 'VOICE_STALLED', 'CONVERSATION_GONE'];

// ------------------------------------------------------------------------------------------------ the call

/** [VoiceCall.start]'s prepare step: this chat can't have a voice call (the message says why). */
export class CallRefused extends Error {}

/** agy 1.5.3 has no voice calls for cloud chats: its `/voice/ws` answers 404 for them (tested in the app). */
export const CLOUD_CHAT_NO_VOICE =
  "Voice calls don't work in cloud chats: agy only allows them in chats that run on the Antigravity server. Pick a local project for this chat (before sending), or call from a local chat.";

export interface VoiceDeps {
  log: Logger;
  /** The hub's http base (http://127.0.0.1:1245). */
  hubBase(): string;
  /** The headers every hub request carries (the hub's csrf token). */
  hubHeaders(): Record<string, string>;
  /** GET on the bridge (authenticated), parsed JSON. */
  bridgeJson<T = any>(p: string): Promise<T>;
  agyVersion(): string | null;
  /** Playback speed, saved. */
  speed(): number;
  /** The call's chat is running a turn. */
  isWorking(conversationId: string): boolean;
  /** Something changed: the views get the call again. */
  changed(): void;
  /** The voice agent moved the call to another chat (it started a new one): views showing the old one go there. */
  moved(from: string, to: string): void;
  /** The call ended: the hub saved it (the chat's call line and transcript update from it). */
  ended(conversationId: string): void;
  /** Opens the microphone and speaker (tests hand in a recording instead; default: the computer's, audio.ts). */
  openAudio?: typeof openAudio;
}

export interface PrepareResult {
  conversationId: string;
  planModel: number;
}

interface Session {
  voice: string;
  language: string;
  startedAt: number;
  conversationId: string;
  planModel: number;
  ws: WebSocket | null;
  socketOpen: boolean;
  endRequested: boolean;
  serverStopping: boolean;
  closeReason: string | null;
  closeCode: number;
  lastAgentChunkAt: number;
  // failure details
  lastFailure: Error | null;
  handshake: string | null;
  openedAt: number;
  framesIn: number;
  lastFrame: string;
  linkRetries: number;
  audioRestarts: number;
  audio: AudioIo | null;
  audioStarting: boolean;
  micPending: Buffer;
  pinger: NodeJS.Timeout | null;
  pulseTimer: NodeJS.Timeout | null;
  released: boolean;
  player: Pacer;
}

export class VoiceCall {
  private st: VoiceCallView = { ...IDLE_CALL };
  private s: Session | null = null;
  private lastStart: { title: string; prepare: () => Promise<PrepareResult> } | null = null;
  /** "Try again" keeps the failed attempt's log (its details) above the new attempt's. */
  private carryLog: string[] = [];
  private lineKeys = 0;
  /** A view plays a voice sample: the microphone sends silence (the voice agent must not hear it). */
  samplePlaying = false;
  /** Microphone loudness 0..1 (0 while muted) and the played voice's, for the orb. */
  micLevel = 0;
  voiceLevel = 0;

  constructor(private d: VoiceDeps) {}

  state(): VoiceCallView {
    const cid = this.st.conversationId;
    return { ...this.st, agentWorking: !!cid && this.st.phase === 'live' && this.d.isWorking(cid) };
  }

  get active() {
    return this.st.phase !== 'idle';
  }

  get inCall() {
    return this.st.phase === 'connecting' || this.st.phase === 'live' || this.st.phase === 'reconnecting';
  }

  private update(patch: Partial<VoiceCallView>) {
    this.st = { ...this.st, ...patch };
    this.d.changed();
  }

  // ---------------------------------------------------------------------------------------------- public API

  /**
   * Starts a call. [prepare] makes sure the chat exists on the hub and returns its id and the model the agent plans
   * with; it runs after the call screen is up. A call already running is left as it is.
   */
  start(title: string, voice: string, language: string, prepare: () => Promise<PrepareResult>) {
    if (this.inCall || this.st.phase === 'ending') return;
    if (this.s) this.teardown(this.s);
    this.lastStart = { title, prepare };
    const s: Session = {
      voice,
      language,
      startedAt: Date.now(),
      conversationId: '',
      planModel: 0,
      ws: null,
      socketOpen: false,
      endRequested: false,
      serverStopping: false,
      closeReason: null,
      closeCode: 0,
      lastAgentChunkAt: 0,
      lastFailure: null,
      handshake: null,
      openedAt: 0,
      framesIn: 0,
      lastFrame: '',
      linkRetries: 0,
      audioRestarts: 0,
      audio: null,
      audioStarting: false,
      micPending: Buffer.alloc(0),
      pinger: null,
      pulseTimer: null,
      released: false,
      player: null as unknown as Pacer,
    };
    s.player = new Pacer(
      () => s.audio,
      (level, speaking) => {
        this.voiceLevel = level;
        if (this.st.agentSpeaking !== speaking && this.s === s) this.update({ agentSpeaking: speaking });
      },
    );
    this.s = s;
    this.micLevel = 0;
    this.voiceLevel = 0;
    this.st = { ...IDLE_CALL, phase: 'connecting', title, voice, language, statusText: 'Getting the chat ready…', startedAt: s.startedAt, log: this.carryLog };
    this.carryLog = [];
    this.d.changed();
    void this.run(s, prepare);
  }

  private async run(s: Session, prepare: () => Promise<PrepareResult>) {
    let prep: PrepareResult;
    try {
      prep = await prepare();
    } catch (e) {
      if (e instanceof CallRefused) this.fail(s, e.message);
      else {
        s.lastFailure = asError(e);
        this.fail(s, `Couldn't start the chat: ${errText(e)}`);
      }
      return;
    }
    if (this.s !== s) return;
    s.conversationId = prep.conversationId;
    s.planModel = prep.planModel;
    this.update({ conversationId: prep.conversationId, statusText: 'Checking the hub…' });

    const health = await this.checkHealth();
    if (this.s !== s) return;
    if (health.kind === 'missing') {
      this.fail(s, 'Voice calls need agy 1.5 or newer. Update agy in Settings → Antigravity → Account & CLI → Check for updates (the hub restarts by itself).', 'update_agy');
      return;
    }
    if (health.kind === 'unreachable') {
      this.fail(s, `Can't reach the Antigravity hub (${health.message}). Is Antigravity running?`);
      return;
    }

    // the computer's microphone and speaker
    this.update({ statusText: 'Opening the microphone…' });
    try {
      await this.openAudio(s);
    } catch (e) {
      if (this.s !== s) return;
      s.lastFailure = asError(e);
      this.fail(s, e instanceof AudioUnavailable ? e.message : `The microphone is not available: ${errText(e)}`, 'mic');
      return;
    }
    if (this.s !== s) return;
    s.player.start();
    this.startPulses(s);
    this.update({ statusText: 'Connecting to the voice agent…' });
    this.openSocket(s);
  }

  /** Starts the last call again (after it failed). */
  retry() {
    const last = this.lastStart;
    if (!last) return;
    this.carryLog = [...this.st.log, '──── Try again ────'].slice(-LOG_MAX);
    const { voice, language } = this.st;
    if (this.s) this.teardown(this.s);
    this.st = { ...IDLE_CALL };
    this.start(last.title, voice, language, last.prepare);
  }

  /** Hangs up (or closes a failed call). */
  end() {
    const s = this.s;
    if (!s) {
      this.st = { ...IDLE_CALL };
      this.d.changed();
      return;
    }
    if (this.st.phase === 'failed') {
      this.teardown(s);
      this.st = { ...IDLE_CALL };
      this.d.changed();
      return;
    }
    s.endRequested = true;
    this.update({ phase: 'ending', statusText: 'Ending…', agentSpeaking: false, userSpeaking: false });
    s.player.clear();
    s.player.enqueue(Chimes.end());
    try {
      s.ws?.close(1000, 'bye');
    } catch {
      /* gone */
    }
    setTimeout(() => {
      if (this.s === s) {
        this.teardown(s);
        this.st = { ...IDLE_CALL };
        this.d.changed();
      }
    }, 600);
  }

  /**
   * Switches the voice and/or the language during a call. Both are fixed when a voice session starts, so the call
   * reconnects once with them; the hub gives the new session the call so far, so the conversation goes on.
   */
  switchTo(voice: string, language: string) {
    const s = this.s;
    if (!s || !this.inCall || (voice === s.voice && language === s.language)) return;
    const what = [voice !== s.voice ? voice : null, language !== s.language ? languageLabel(language) : null].filter(Boolean).join(', ');
    s.voice = voice;
    s.language = language;
    const old = s.ws;
    if (!old) {
      // not connected yet: the socket opens with the new settings
      this.update({ voice, language });
      return;
    }
    this.note(s, `Switching to ${what}`);
    this.update({ voice, language, phase: 'reconnecting', statusText: `Switching to ${what}…`, attempt: 0, maxAttempts: 0, agentSpeaking: false });
    s.player.clear();
    s.socketOpen = false;
    this.openSocket(s);
    try {
      old.close(1000, 'voice change');
    } catch {
      /* gone */
    }
  }

  toggleMute() {
    if (this.active) this.update({ muted: !this.st.muted });
  }

  /** Playback speed, applied by the voice service right away. */
  setSpeed(speed: number) {
    this.s && this.send(this.s, { settings_update: { playback_speed: speed } });
  }

  /** The chat's model changed during the call: the agent plans with the new one from now on. */
  setPlanModel(model: number) {
    const s = this.s;
    if (!s || !model || model === s.planModel) return;
    s.planModel = model;
    this.send(s, { settings_update: { plan_model: model } });
  }

  /** The call's chat id (to match the chat whose model changed). */
  conversationId(): string | null {
    return this.st.conversationId;
  }

  /** VS Code is closing the window: hang up at once. */
  dispose() {
    if (this.s) this.teardown(this.s);
    this.st = { ...IDLE_CALL };
  }

  private note(s: Session, text: string) {
    if (this.s !== s) return;
    const sec = Math.floor((Date.now() - s.startedAt) / 1000);
    const line = `${String(Math.floor(sec / 60)).padStart(2, '0')}:${String(sec % 60).padStart(2, '0')}  ${text}`;
    this.d.log(`[voice] ${text}`);
    this.update({ log: [...this.st.log, line].slice(-LOG_MAX) });
  }

  // ---------------------------------------------------------------------------------------------- audio

  private async openAudio(s: Session) {
    s.audioStarting = true;
    try {
      const io = await (this.d.openAudio ?? openAudio)({ log: this.d.log, status: (text) => this.s === s && this.update({ statusText: text }) });
      if (this.s !== s || s.released) {
        io.close();
        return;
      }
      s.audio = io;
      this.note(s, `Audio: ${io.description}`);
      this.update({ audioNote: io.echoCancel ? 'Echo cancellation on' : 'No echo cancellation: headphones help' });
      io.onMic = (pcm) => this.onMic(s, pcm);
      io.onFail = (message) => this.audioFailed(s, io, message);
    } finally {
      s.audioStarting = false;
    }
  }

  /** The microphone dropped by itself: opened again a few times (another device, an audio server restart). */
  private audioFailed(s: Session, io: AudioIo, message: string) {
    if (this.s !== s || s.audio !== io || s.endRequested) return;
    io.close();
    s.audio = null;
    this.note(s, message);
    if (s.audioRestarts >= MAX_AUDIO_RESTARTS) {
      this.fail(s, `The microphone stopped: ${message}`, 'mic');
      return;
    }
    s.audioRestarts++;
    setTimeout(() => {
      if (this.s !== s || s.endRequested) return;
      this.openAudio(s).catch((e) => {
        s.lastFailure = asError(e);
        this.fail(s, e instanceof AudioUnavailable ? e.message : `The microphone stopped: ${errText(e)}`, 'mic');
      });
    }, 500);
  }

  /** Microphone audio in 40 ms frames; silence while muted or while a view plays a voice sample. */
  private onMic(s: Session, pcm: Buffer) {
    if (this.s !== s || s.endRequested) return;
    s.micPending = s.micPending.length ? Buffer.concat([s.micPending, pcm]) : pcm;
    while (s.micPending.length >= MIC_CHUNK_BYTES) {
      const frame = Buffer.from(s.micPending.subarray(0, MIC_CHUNK_BYTES));
      s.micPending = s.micPending.subarray(MIC_CHUNK_BYTES);
      const muted = this.st.muted || this.samplePlaying;
      let sum = 0;
      if (muted) frame.fill(0);
      else
        for (let i = 0; i < MIC_CHUNK_BYTES; i += 2) {
          const v = frame.readInt16LE(i);
          sum += v * v;
        }
      const raw = Math.min(1, (Math.sqrt(sum / MIC_CHUNK_SAMPLES) / 32768) * 7);
      this.micLevel = Math.max(raw, this.micLevel * 0.8);
      // between sockets (reconnecting) the audio is dropped
      this.send(s, { mic_audio: frame });
    }
  }

  /** A soft blip every two seconds while the voice agent is not there yet (as the desktop app does). */
  private startPulses(s: Session) {
    this.stopPulses(s);
    const tick = () => {
      if (this.s !== s || s.endRequested) return;
      if (this.st.phase !== 'connecting' && this.st.phase !== 'reconnecting') return;
      s.player.enqueue(Chimes.pulse());
      s.pulseTimer = setTimeout(tick, 2000);
    };
    s.pulseTimer = setTimeout(tick, 1000);
  }

  private stopPulses(s: Session) {
    if (s.pulseTimer) clearTimeout(s.pulseTimer);
    s.pulseTimer = null;
  }

  // ---------------------------------------------------------------------------------------------- hub

  /** `GET /voice/health`: 200 ready, 404 no voice in this agy, 503 warming up (wait a little, as the desktop app does). */
  private async checkHealth(): Promise<{ kind: 'ready' | 'missing' | 'other' } | { kind: 'unreachable'; message: string }> {
    for (let i = 0; i < 15; i++) {
      let code: number;
      try {
        const r = await fetch(`${this.d.hubBase()}/voice/health`, { headers: this.d.hubHeaders(), signal: AbortSignal.timeout(6000) });
        code = r.status;
        await r.body?.cancel();
      } catch (e) {
        return { kind: 'unreachable', message: errText(e) };
      }
      if (code === 200) return { kind: 'ready' };
      if (code === 404) return { kind: 'missing' };
      if (code !== 503) return { kind: 'other' };
      await sleep(1000);
    }
    return { kind: 'other' };
  }

  private openSocket(s: Session) {
    const base = this.d.hubBase().replace(/\/+$/, '');
    let url: URL;
    try {
      url = new URL(`${base.replace(/^http/, 'ws')}/voice/ws`);
    } catch {
      this.fail(s, `The hub address is not valid: ${base}`);
      return;
    }
    url.searchParams.set('conversation_id', s.conversationId);
    url.searchParams.set('plan_model', String(s.planModel));
    url.searchParams.set('sample_rate', String(MIC_RATE));
    url.searchParams.set('voice', s.voice);
    const ws = new WebSocket(url.toString(), PROTOCOL, {
      perMessageDeflate: false,
      handshakeTimeout: 15_000,
      headers: {
        ...this.d.hubHeaders(),
        'User-Agent': 'antiGem-VSCode',
        // the hub takes the caller's language from this (a browser sends it by itself; without it: English)
        'Accept-Language': acceptLanguage(s.language),
      },
    });
    ws.binaryType = 'nodebuffer';
    s.ws = ws;
    const current = () => this.s === s && s.ws === ws;
    ws.on('open', () => {
      if (!current()) return;
      s.linkRetries = 0;
      s.socketOpen = true;
      s.openedAt = Date.now();
      this.note(s, `Connected to the hub (voice ${s.voice}, language ${acceptLanguage(s.language)})`);
      const speed = this.d.speed();
      if (speed !== 1) this.send(s, { settings_update: { playback_speed: speed } });
      if (s.pinger) clearInterval(s.pinger);
      s.pinger = setInterval(() => {
        try {
          if (s.ws?.readyState === WebSocket.OPEN) s.ws.ping();
        } catch {
          /* closing */
        }
      }, 20_000);
    });
    ws.on('message', (data, isBinary) => {
      if (!current() || !isBinary) return;
      let m: any;
      try {
        m = types().server.decode(data as Buffer);
      } catch (e) {
        this.d.log(`[voice] bad frame: ${errText(e)}`);
        return;
      }
      s.framesIn++;
      s.lastFrame = frameKind(m);
      this.onServerMessage(s, m);
    });
    // (a failed handshake: the hub's own answer, for the failure details)
    ws.on('unexpected-response', (_req, res) => {
      if (!current()) return;
      let body = '';
      res.on('data', (c: Buffer) => (body = (body + c.toString()).slice(0, 400)));
      res.on('end', () => {
        if (!current()) return;
        const code = res.statusCode ?? 0;
        s.socketOpen = false;
        s.handshake =
          `HTTP ${code} ${res.statusMessage ?? ''}`.trim() +
          (body.trim() ? `, body: ${body.trim().slice(0, 200)}` : '') +
          `, headers: ${Object.entries(res.headers)
            .map(([n, v]) => `${n}=${String(v).slice(0, 80)}`)
            .join('; ')}`;
        this.note(s, `Link to the hub failed: HTTP ${code}`);
        // (a 404 here is not an old agy: /voice/health answered before the call; agy answers 404 for a chat it has no
        // voice for, e.g. a cloud chat)
        this.fail(s, `The hub refused the call (HTTP ${code}${body.trim() ? `: ${body.trim().slice(0, 200)}` : ''}).`);
        ws.terminate();
      });
    });
    ws.on('close', (code, reasonBuf) => {
      if (!current()) return;
      const reason = reasonBuf.toString();
      s.socketOpen = false;
      if (s.pinger) clearInterval(s.pinger);
      s.pinger = null;
      if (code === 1006 && !s.openedAt) return; // the error handler reports a failed connect
      s.closeCode = code;
      if (reason && code !== 1000) s.closeReason = reason;
      this.note(s, `The hub closed the call (${code}${(s.closeReason ?? reason) ? `: ${s.closeReason ?? reason}` : ''})`);
      this.socketEnded(s, s.closeReason ?? (code !== 1000 && reason ? reason : null), code === 1006);
    });
    ws.on('error', (e) => {
      if (!current()) return;
      s.socketOpen = false;
      s.lastFailure = e;
      this.note(s, `Link to the hub failed: ${e.name}: ${e.message}`);
      if (!s.openedAt) {
        try {
          ws.terminate();
        } catch {
          /* gone */
        }
        this.socketEnded(s, e.message, true);
      }
    });
  }

  private send(s: Session, msg: object): boolean {
    const ws = s.ws;
    if (!s.socketOpen || !ws || ws.readyState !== WebSocket.OPEN) return false;
    try {
      const t = types().client;
      ws.send(t.encode(t.fromObject(msg)).finish());
      return true;
    } catch {
      return false;
    }
  }

  /** The WebSocket ended without the user hanging up. */
  private socketEnded(s: Session, reason: string | null, network: boolean) {
    if (this.s !== s || s.endRequested) return;
    const st = this.st;
    if (st.phase === 'failed') return;
    if (s.serverStopping) {
      // the voice agent ended the call itself
      s.player.enqueue(Chimes.end());
      setTimeout(() => {
        if (this.s === s) {
          this.teardown(s);
          this.st = { ...IDLE_CALL };
          this.d.changed();
        }
      }, 600);
      return;
    }
    // the link to the hub dropped mid-call (network change, hub restart): reconnect a few times
    if (network && st.connectedAt > 0 && s.linkRetries < MAX_LINK_RETRIES) {
      s.linkRetries++;
      const attempt = s.linkRetries;
      this.update({ phase: 'reconnecting', attempt, maxAttempts: MAX_LINK_RETRIES, statusText: 'Reconnecting…', agentSpeaking: false });
      s.player.clear();
      this.startPulses(s);
      setTimeout(() => {
        if (this.s === s && !s.endRequested) this.openSocket(s);
      }, 1000 * 2 ** (attempt - 1));
      return;
    }
    this.fail(s, st.connectedAt > 0 ? `Call disconnected${reason ? `: ${reason}` : ''}` : `Couldn't connect to the voice agent${reason ? `: ${reason}` : ''}`);
  }

  // ---------------------------------------------------------------------------------------------- messages

  private onServerMessage(s: Session, m: any) {
    switch (m.kind) {
      case 'voice_audio':
        s.player.enqueue(Buffer.from(m.voice_audio));
        break;
      case 'clear_audio':
        if (this.st.agentSpeaking) this.note(s, 'The voice stopped: you talked over it');
        s.player.clear();
        break;
      case 'user_speech': {
        const us = m.user_speech;
        if (!us.interim && String(us.text ?? '').trim()) this.note(s, `Heard you: “${String(us.text).trim().slice(0, 80)}”`);
        this.onUserSpeech(us);
        break;
      }
      case 'voice_transcript':
        if (Date.now() - s.lastAgentChunkAt > 1500) this.note(s, 'The voice answers');
        this.onVoiceTranscript(s, m.voice_transcript);
        break;
      case 'status':
        this.onStatus(s, m.status);
        break;
      case 'event': {
        const attrs = Object.entries(m.event.attributes ?? {})
          .map(([k, v]) => `${k}=${String(v).slice(0, 60)}`)
          .join(', ');
        this.note(s, `Event ${m.event.event_name}${attrs ? ` (${attrs})` : ''}`);
        break;
      }
    }
  }

  private onStatus(s: Session, st: any) {
    const cascade = String(st.cascade_id ?? '');
    if (cascade && cascade !== s.conversationId) {
      const from = s.conversationId;
      s.conversationId = cascade;
      this.update({ conversationId: cascade });
      this.note(s, 'The voice agent moved the call to another chat');
      this.d.moved(from, cascade);
    }
    const state = STATE[st.state ?? 0] ?? String(st.state);
    const reason = FAILURE[st.failure_reason ?? 0] ?? String(st.failure_reason);
    const message = String(st.message ?? '');
    const label =
      state === 'STARTING'
        ? 'starting'
        : state === 'LISTENING'
          ? 'listening'
          : state === 'RETRYING'
            ? `reconnecting to Google (${st.attempt ?? 0}/${st.max_attempts ?? 0})`
            : state === 'STOPPING'
              ? 'ending the call'
              : state === 'FAILED'
                ? `failed (${reason.toLowerCase()})`
                : state.toLowerCase();
    this.note(s, `Voice agent: ${label}${message ? `: ${message}` : ''}`);
    switch (state) {
      case 'STARTING':
        if (!this.st.connectedAt) this.update({ phase: 'connecting', statusText: 'Starting the voice agent…' });
        break;
      case 'LISTENING': {
        const first = !this.st.connectedAt;
        this.update({ phase: 'live', connectedAt: this.st.connectedAt || Date.now(), attempt: 0, maxAttempts: 0, statusText: '', error: null });
        this.stopPulses(s);
        if (first) s.player.enqueue(Chimes.connected());
        break;
      }
      case 'RETRYING':
        this.update({ phase: 'reconnecting', attempt: st.attempt ?? 0, maxAttempts: st.max_attempts ?? 0, statusText: message || 'Reconnecting…' });
        this.startPulses(s);
        break;
      case 'STOPPING':
        s.serverStopping = true;
        this.update({ phase: 'ending', statusText: 'Ending…' });
        break;
      case 'FAILED':
        this.fail(s, failureText(reason, message, this.st.connectedAt > 0), reason === 'ACCESS_DENIED' ? 'other' : 'none');
        break;
    }
  }

  private onUserSpeech(us: any) {
    const text = String(us.text ?? '').trim();
    const seq = Number(us.seq ?? 0);
    const interim = !!us.interim;
    const lines = [...this.st.lines];
    const idx = seq > 0 ? findLastIndex(lines, (l) => l.role === 'user' && l.seq === seq) : findLastIndex(lines, (l) => l.role === 'user' && l.interim);
    if (idx >= 0) {
      if (!text) lines.splice(idx, 1);
      else lines[idx] = { ...lines[idx], text, interim };
    } else if (text) lines.push({ key: ++this.lineKeys, role: 'user', seq, text, interim });
    this.update({ lines: lines.slice(-80), userSpeaking: interim && !!text });
  }

  private onVoiceTranscript(s: Session, vt: any) {
    const now = Date.now();
    const recent = now - s.lastAgentChunkAt < 1500;
    s.lastAgentChunkAt = now;
    const seq = Number(vt.seq ?? 0);
    const chunk = String(vt.text ?? '');
    const lines: VoiceLine[] = [...this.st.lines];
    const last = lines.length - 1;
    const idx = seq > 0 ? findLastIndex(lines, (l) => l.role === 'agent' && l.seq === seq) : last >= 0 && recent && lines[last].role === 'agent' ? last : -1;
    if (idx >= 0) lines[idx] = { ...lines[idx], text: lines[idx].text + chunk };
    else {
      const t = chunk.trimStart();
      if (t) lines.push({ key: ++this.lineKeys, role: 'agent', seq, text: t, interim: false });
    }
    this.update({ lines: lines.slice(-80), userSpeaking: false });
  }

  // ---------------------------------------------------------------------------------------------- teardown

  private fail(s: Session, message: string, problem: VoiceProblem = 'none') {
    if (this.s !== s) return;
    this.note(s, `Call failed: ${message}`);
    const st = this.st;
    const now = Date.now();
    const details = immediateDetails({
      error: message,
      cause: s.lastFailure,
      startedAt: st.startedAt,
      failedAt: now,
      openForMs: s.openedAt ? now - s.openedAt : null,
      framesIn: s.framesIn,
      lastFrame: s.lastFrame,
      listened: st.connectedAt > 0,
      handshake: s.handshake,
      closeCode: s.closeCode,
      closeReason: s.closeReason,
      conversationId: s.conversationId,
      voice: s.voice,
      language: s.language,
      planModel: s.planModel,
      linkRetries: s.linkRetries,
      audio: s.audio?.description ?? null,
      agy: this.d.agyVersion(),
      hub: this.d.hubBase(),
    });
    this.d.log(`[voice] call failed: ${message}\n${details.join('\n')}`);
    this.update({ phase: 'failed', error: message, problem, agentSpeaking: false, userSpeaking: false, statusText: '', log: [...this.st.log, ...details].slice(-LOG_MAX) });
    // then what the hub says (still answering? its own voice log, a crash): a moment later, through the bridge
    void this.hubDetails(st.startedAt).then((more) => {
      this.d.log(`[voice] call failure, hub side:\n${more.join('\n')}`);
      if (this.s === s) this.update({ log: [...this.st.log, ...more].slice(-LOG_MAX) });
    });
    s.endRequested = true;
    try {
      s.ws?.close(1000);
    } catch {
      /* gone */
    }
    this.release(s);
    this.micLevel = 0;
    this.voiceLevel = 0;
    // the session stays so End can close the failed screen; its resources are gone
  }

  private teardown(s: Session) {
    s.endRequested = true;
    try {
      s.ws?.terminate();
    } catch {
      /* gone */
    }
    this.release(s);
    if (this.s === s) this.s = null;
    this.micLevel = 0;
    this.voiceLevel = 0;
    // the hub saves the call when it ends: the chat's call line and transcript update from it
    const cid = s.conversationId;
    if (cid) setTimeout(() => this.d.ended(cid), 1500);
  }

  private release(s: Session) {
    if (s.released) return;
    s.released = true;
    this.stopPulses(s);
    if (s.pinger) clearInterval(s.pinger);
    s.pinger = null;
    s.player.stop();
    s.audio?.close();
    s.audio = null;
  }

  // ---------------------------------------------------------------------------------------------- failure details

  /** What the hub says after the failure: does it still answer, and what it logged (through the bridge). */
  private async hubDetails(startedAt: number): Promise<string[]> {
    const out: string[] = [];
    try {
      const r = await fetch(`${this.d.hubBase()}/voice/health`, { headers: this.d.hubHeaders(), signal: AbortSignal.timeout(6000) });
      await r.body?.cancel();
      out.push(`Hub after the failure: answering (/voice/health HTTP ${r.status})`);
    } catch (e) {
      out.push(`Hub after the failure: NOT answering (${errText(e)})`);
    }
    try {
      out.push(...bridgeDiagnostics(await this.d.bridgeJson('/api/agy/hub/diag?voice=25'), startedAt));
    } catch (e) {
      out.push(`Hub diagnostics: couldn't ask the bridge (${errText(e)})`);
    }
    out.push('──── End of details ────');
    return out;
  }
}

// ------------------------------------------------------------------------------------------------ helpers

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));
const asError = (e: unknown) => (e instanceof Error ? e : new Error(String(e)));

function findLastIndex<T>(a: T[], f: (x: T) => boolean): number {
  for (let i = a.length - 1; i >= 0; i--) if (f(a[i])) return i;
  return -1;
}

/** A short name of a hub message, for the failure details. */
function frameKind(m: any): string {
  switch (m.kind) {
    case 'voice_audio':
      return 'voice audio';
    case 'clear_audio':
      return 'stop audio';
    case 'user_speech':
      return 'your words';
    case 'voice_transcript':
      return 'voice words';
    case 'status': {
      const st = m.status;
      const reason = st.failure_reason ? ` (${String(FAILURE[st.failure_reason] ?? st.failure_reason).toLowerCase()})` : '';
      return `status ${String(STATE[st.state ?? 0] ?? st.state).toLowerCase()}${reason}${st.message ? `: ${String(st.message).slice(0, 120)}` : ''}`;
    }
    case 'event':
      return `event ${m.event.event_name}`;
    default:
      return 'other';
  }
}

function failureText(reason: string, message: string, connected: boolean): string {
  const base =
    {
      SERVER_UNAVAILABLE: 'The voice service is unavailable right now.',
      THROTTLED: 'Too many voice calls right now. Try again in a little while.',
      SETUP_STALLED: "The voice agent didn't start in time.",
      CONNECTION_FAILED: 'Lost the connection to the voice service.',
      ACCESS_DENIED: "This account can't use voice calls.",
      TIMEOUT: 'The call timed out.',
      VOICE_STALLED: 'The voice stopped responding.',
      CONVERSATION_GONE: 'This chat no longer exists on the hub.',
    }[reason] ?? (connected ? 'The call was disconnected.' : "Couldn't connect to the voice agent.");
  return message && !base.toLowerCase().includes(message.toLowerCase()) ? `${base} (${message})` : base;
}

/**
 * The Accept-Language header a call sends: the hub takes the caller's language from it (as from a browser's). A
 * chosen language goes first, with English after it for words like code names; "auto" sends the computer's list.
 */
export function acceptLanguage(tag: string): string {
  if (tag !== LANGUAGE_AUTO) return tag.startsWith('en') ? tag : `${tag},en;q=0.5`;
  const raw = [
    ...(process.env.LANGUAGE ?? '').split(':'),
    process.env.LC_ALL ?? '',
    process.env.LC_MESSAGES ?? '',
    process.env.LANG ?? '',
    Intl.DateTimeFormat().resolvedOptions().locale,
  ];
  const tags: string[] = [];
  for (const r of raw) {
    const t = r.split('.')[0].split('@')[0].replace('_', '-').trim();
    if (!t || t === 'C' || t === 'POSIX' || t === 'und' || tags.includes(t)) continue;
    tags.push(t);
  }
  if (!tags.length) return 'en-US';
  return tags
    .slice(0, 5)
    .map((t, i) => (i === 0 ? t : `${t};q=${(1 - i * 0.1).toFixed(1)}`))
    .join(',');
}

/** (used by the settings in the views: a known language tag) */
export const isLanguage = (tag: string) => tag === LANGUAGE_AUTO || VOICE_LANGUAGES.some((l) => l[0] === tag);

interface Facts {
  error: string;
  cause: Error | null;
  startedAt: number;
  failedAt: number;
  openForMs: number | null;
  framesIn: number;
  lastFrame: string;
  listened: boolean;
  handshake: string | null;
  closeCode: number;
  closeReason: string | null;
  conversationId: string;
  voice: string;
  language: string;
  planModel: number;
  linkRetries: number;
  audio: string | null;
  agy: string | null;
  hub: string;
}

const pad = (n: number, w = 2) => String(n).padStart(w, '0');
function localTime(ms: number): string {
  const d = new Date(ms);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
}

/** The details known right away (no network): to copy from the call log, so a failure can be looked into later. */
function immediateDetails(f: Facts): string[] {
  const out: string[] = [];
  out.push('──── Details of the failure (Copy, or screenshot this) ────');
  out.push(`Error shown: ${f.error}`);
  const c = f.cause;
  if (c) {
    out.push(`Exception: ${c.name}${c.message ? `: ${c.message}` : ' (no message)'}`);
    const stack = (c.stack ?? '').split('\n').slice(1, 21).map((l) => `  ${l.trim()}`);
    if (stack.length) out.push('Stack trace:', ...stack);
  } else out.push('Exception: none (VS Code or the hub ended the call with the message above)');
  out.push(`When: ${localTime(f.failedAt)} (UTC ${new Date(f.failedAt).toISOString().slice(0, 19).replace('T', ' ')}), ${((f.failedAt - f.startedAt) / 1000).toFixed(1)} s after the call started at ${localTime(f.startedAt)}`);
  out.push(`Hub link: ${f.openForMs == null ? `never accepted (no HTTP 101)${f.handshake ? `; the hub answered: ${f.handshake}` : ''}` : `accepted (HTTP 101), ${(f.openForMs / 1000).toFixed(1)} s before the failure`}`);
  out.push(`Messages from the hub: ${f.framesIn}${f.lastFrame ? `, last: ${f.lastFrame}` : ''}`);
  out.push(`Voice agent was listening: ${f.listened ? 'yes' : 'no'}`);
  if (f.closeCode || f.closeReason) out.push(`Hub closed the link: code ${f.closeCode}${f.closeReason ? ` (${f.closeReason})` : ''}`);
  if (f.linkRetries > 0) out.push(`Reconnects before the failure: ${f.linkRetries}`);
  out.push(`Call: chat ${f.conversationId || '(none yet)'}, voice ${f.voice}, language ${acceptLanguage(f.language)}, plan model ${f.planModel}`);
  out.push(`Audio: ${f.audio ?? 'not open'}`);
  out.push(`Computer: ${os.type()} ${os.release()} (${process.platform} ${process.arch}), Node ${process.versions.node}`);
  out.push(`agy: ${f.agy ?? 'unknown'}, hub ${f.hub}`);
  return out;
}

/** The bridge's view of the hub process and the hub's own voice log (GET /api/agy/hub/diag?voice=N). */
function bridgeDiagnostics(o: any, startedAt: number): string[] {
  const out: string[] = [];
  const h = o?.hub;
  if (h) {
    const started = Number(h.started_at_ms ?? 0);
    out.push(`Hub process: ${h.running ? 'running' : 'NOT running'}${started > 0 ? `, started ${localTime(started)}` : h.external ? ', started outside AntiGem' : ''}${h.status ? `, status ${h.status}` : ''}`);
    if (started > startedAt) out.push('  → the hub (re)started after this call began: the earlier hub process ended during the call');
    const exitAt = Number(h.last_exit_at_ms ?? 0);
    if (exitAt > 0) out.push(`Previous hub process ended ${localTime(exitAt)}: ${h.last_exit_error ?? ''}`);
    if (h.last_error) out.push(`Hub last error: ${h.last_error}`);
    const crash: string[] = Array.isArray(h.crash_lines) ? h.crash_lines : [];
    if (crash.length) out.push('Hub crash output:', ...crash.slice(-60).map((l) => `  ${l}`));
    const recent: string[] = Array.isArray(h.recent_output) ? h.recent_output : [];
    if (recent.length) out.push('Hub output (last lines):', ...recent.slice(-12).map((l) => `  ${String(l).slice(0, 300)}`));
  }
  const files: any[] = Array.isArray(o?.voice_log) ? o.voice_log : [];
  if (!files.length) out.push(`Hub voice log: none found${o?.log_dir ? ` in ${o.log_dir}` : ''}${o?.log_error ? ` (${o.log_error})` : ''}`);
  for (const f of files) {
    const lines: string[] = Array.isArray(f.lines) ? f.lines : [];
    const at = Number(f.modified_ms ?? 0);
    out.push(`Hub voice log ${f.file} (written ${at ? new Date(at).toTimeString().slice(0, 8) : '?'}): ${lines.length ? `last ${lines.length} lines` : 'no voice lines'}`);
    out.push(...lines.map((l) => `  ${l}`));
  }
  return out;
}

// ------------------------------------------------------------------------------------------------ playback

/**
 * Plays the 24 kHz voice as it arrives: hands it to the speaker in 20 ms slices, a little ahead of real time, so
 * [clear] (the user talked over the voice) drops what is not played yet. Reports the voice's loudness and whether it
 * is still sounding.
 */
class Pacer {
  private queue: Buffer[] = [];
  private writtenUntil = 0;
  private timer: NodeJS.Timeout | null = null;
  private level = 0;
  private speaking = false;

  constructor(
    private io: () => AudioIo | null,
    private onLevel: (level: number, speaking: boolean) => void,
  ) {}

  start() {
    if (this.timer) return;
    this.timer = setInterval(() => this.tick(), 20);
  }

  enqueue(pcm: Buffer) {
    if (pcm.length) this.queue.push(pcm);
    if (this.timer) this.tick();
  }

  clear() {
    this.queue = [];
    this.writtenUntil = performance.now();
    this.io()?.clear();
    this.tick();
  }

  stop() {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    this.queue = [];
    this.onLevel(0, false);
  }

  private tick() {
    const now = performance.now();
    if (this.writtenUntil < now) this.writtenUntil = now;
    const io = this.io();
    let wrote = false;
    while (this.queue.length && this.writtenUntil - now < PLAY_LEAD_MS) {
      const head = this.queue[0];
      const take = Math.min(PLAY_SLICE_BYTES, head.length);
      const slice = head.subarray(0, take);
      if (take >= head.length) this.queue.shift();
      else this.queue[0] = head.subarray(take);
      let sum = 0;
      for (let i = 0; i + 1 < slice.length; i += 2) {
        const v = slice.readInt16LE(i);
        sum += v * v;
      }
      const raw = Math.min(1, (Math.sqrt(sum / Math.max(1, slice.length / 2)) / 32768) * 5);
      this.level = Math.max(raw, this.level * 0.85);
      io?.play(Buffer.from(slice));
      this.writtenUntil += (slice.length / 2 / VOICE_RATE) * 1000;
      wrote = true;
    }
    if (!wrote) {
      this.level *= 0.7;
      if (this.level < 0.01) this.level = 0;
    }
    const speaking = this.writtenUntil + DEVICE_LATENCY_MS > now && (wrote || this.writtenUntil > now);
    if (speaking !== this.speaking || this.level > 0 || wrote) {
      this.speaking = speaking;
      this.onLevel(this.level, speaking);
    }
  }
}

// ------------------------------------------------------------------------------------------------ sounds

/** Short call sounds, made here as 24 kHz PCM so they go through the call's own audio. */
const Chimes = {
  connected: () => tones([[523.25, 90], [0, 30], [783.99, 150]], 0.16),
  end: () => tones([[659.25, 90], [0, 30], [440, 170]], 0.16),
  pulse: () => tones([[320, 110]], 0.07),
};

function tones(parts: [freq: number, ms: number][], volume: number): Buffer {
  const total = parts.reduce((a, [, ms]) => a + Math.floor((ms * VOICE_RATE) / 1000), 0);
  const out = Buffer.alloc(total * 2);
  let pos = 0;
  for (const [freq, ms] of parts) {
    const n = Math.floor((ms * VOICE_RATE) / 1000);
    const fade = Math.min(Math.floor(n / 4), Math.floor((VOICE_RATE * 12) / 1000));
    for (let i = 0; i < n; i++) {
      const env = freq === 0 ? 0 : i < fade ? i / fade : i > n - fade ? (n - i) / fade : 1;
      const v = Math.round(Math.sin((2 * Math.PI * freq * i) / VOICE_RATE) * env * volume * 32767);
      out.writeInt16LE(v, pos * 2);
      pos++;
    }
  }
  return out;
}
