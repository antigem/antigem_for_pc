// Antigravity voice calls in the extension host: the call (call.ts), its settings (the app's AgyVoicePreferences),
// voice samples (AgyVoicePreview: agy serves three per voice at /voices/<name>_<1..3>.mp3, the views play them), the
// calls the hub saved per chat (AgyVoiceChats: GET /voice/chats) and the views' requests (shared/voice.ts VoiceAction).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { HostToView } from '../../../../shared/protocol';
import { AGY_VOICES, VOICE_SPEEDS, type VoiceAction, type VoiceCallView, type VoiceChatRecord, type VoicePrefsView } from '../../../../shared/voice';
import type { KeyValueStore, Logger } from '../../types';
import type { AgyBackend } from '../AgyBackend';
import { VoiceCall, isLanguage, modelNumber } from './call';

const PREFS_KEY = 'agy.voice.prefs';

export interface VoiceHostDeps {
  agy: () => AgyBackend | undefined;
  store: KeyValueStore;
  log: Logger;
  broadcast: (msg: HostToView) => void;
  /** Views showing chat `from` show chat `to` now (the voice agent moved the call to a new chat). */
  moveViews: (from: string, to: string) => void;
}

export class VoiceHost {
  readonly call: VoiceCall;
  private stateTimer: NodeJS.Timeout | null = null;
  private levelTimer: NodeJS.Timeout | null = null;
  private lastLevels = '';
  private lastLog: string[] | null = null;
  private chats = new Map<string, VoiceChatRecord[]>();
  private nextSample = new Map<string, number>();
  /** Views playing a voice sample now (the microphone sends silence meanwhile). */
  private samplesPlaying = new Set<string>();
  private unsub: (() => void) | null = null;

  constructor(private d: VoiceHostDeps) {
    this.call = new VoiceCall({
      log: d.log,
      hubBase: () => d.agy()?.hubBase() ?? 'http://127.0.0.1:1245',
      hubHeaders: () => d.agy()?.hubHeaders() ?? {},
      bridgeJson: (p) => {
        const a = d.agy();
        if (!a) return Promise.reject(new Error('Antigravity is off'));
        return a.bridgeJson(p);
      },
      agyVersion: () => d.agy()?.settings.cliVersion() ?? null,
      speed: () => this.prefs().speed,
      isWorking: (id) => !!d.agy()?.conversations().find((c) => c.id === id)?.isRunning,
      changed: () => this.scheduleState(),
      moved: (from, to) => {
        d.moveViews(from, to);
        this.scheduleState();
      },
      ended: (id) => void this.fetchChats(id, 'all'),
    });
    // (views get the whole log on ready; later messages carry it only when it changed)
    this.lastLog = this.call.state().log;
  }

  /** Follows the chat list (the agent working in the call's chat shows in the call's status). */
  attach(a: AgyBackend | undefined) {
    if (!a || this.unsub) return;
    this.unsub = a.onChange((w) => {
      if (w === 'conversations' && this.call.active) this.scheduleState();
    });
  }

  dispose() {
    this.unsub?.();
    this.call.dispose();
    if (this.stateTimer) clearTimeout(this.stateTimer);
    if (this.levelTimer) clearInterval(this.levelTimer);
  }

  // ---------------------------------------------------------------------------------------------- settings

  prefs(): VoicePrefsView {
    const p = this.d.store.get<Partial<VoicePrefsView>>(PREFS_KEY) ?? {};
    return {
      voice: AGY_VOICES.some((v) => v.name === p.voice) ? p.voice! : AGY_VOICES[0].name,
      speed: VOICE_SPEEDS.includes(p.speed as number) ? (p.speed as number) : 1,
      captions: p.captions !== false,
      language: p.language && isLanguage(p.language) ? p.language : 'auto',
      picked: !!p.picked,
    };
  }

  private setPrefs(patch: Partial<VoicePrefsView>) {
    this.d.store.set(PREFS_KEY, { ...this.prefs(), ...patch });
    this.scheduleState();
  }

  // ---------------------------------------------------------------------------------------------- views

  /** The call and the settings, to one view (it just opened) or every view. */
  message(full: boolean): HostToView {
    const st = this.call.state();
    const logChanged = st.log !== this.lastLog;
    const call: Omit<VoiceCallView, 'log'> & { log?: string[] } = { ...st };
    if (!full && !logChanged) delete call.log;
    return { type: 'voiceCall', call, prefs: this.prefs() };
  }

  private scheduleState() {
    if (this.stateTimer) return;
    // (captions arrive in small pieces: one message per frame or so)
    this.stateTimer = setTimeout(() => {
      this.stateTimer = null;
      const msg = this.message(false);
      this.lastLog = this.call.state().log;
      this.d.broadcast(msg);
      this.levels();
    }, 30);
  }

  /** The orb's loudness for the views, ~20 times a second while a call runs. */
  private levels() {
    if (this.call.active && !this.levelTimer) {
      this.levelTimer = setInterval(() => {
        if (!this.call.active) {
          if (this.levelTimer) clearInterval(this.levelTimer);
          this.levelTimer = null;
          this.d.broadcast({ type: 'voiceLevels', mic: 0, voice: 0 });
          this.lastLevels = '';
          return;
        }
        const mic = this.call.state().muted ? 0 : Math.round(this.call.micLevel * 100) / 100;
        const voice = Math.round(this.call.voiceLevel * 100) / 100;
        const key = `${mic}/${voice}`;
        if (key === this.lastLevels) return;
        this.lastLevels = key;
        this.d.broadcast({ type: 'voiceLevels', mic, voice });
      }, 50);
    }
  }

  /** A view's request (shared/voice.ts VoiceAction). [post] answers that view only. */
  async action(viewId: string, a: VoiceAction, post: (msg: HostToView) => void) {
    switch (a.action) {
      case 'start': {
        const agy = this.d.agy();
        if (!agy) throw new Error('Antigravity is not turned on (Settings → Agents).');
        const p = this.prefs();
        this.call.start(a.title || 'Voice chat', p.voice, p.language, async () => {
          const modelId = await agy.prepareVoiceCall(a.conversationId, { modelId: a.modelId, workspaceUri: a.workspaceUri });
          return { conversationId: a.conversationId, planModel: modelNumber(modelId) };
        });
        return;
      }
      case 'end':
        this.call.end();
        return;
      case 'retry':
        this.call.retry();
        return;
      case 'mute':
        this.call.toggleMute();
        return;
      case 'captions':
        this.setPrefs({ captions: a.on });
        return;
      case 'speed':
        if (!VOICE_SPEEDS.includes(a.speed)) return;
        this.setPrefs({ speed: a.speed });
        this.call.setSpeed(a.speed);
        return;
      case 'switch':
        if (!AGY_VOICES.some((v) => v.name === a.voice) || !isLanguage(a.language)) return;
        this.setPrefs({ voice: a.voice, language: a.language });
        this.call.switchTo(a.voice, a.language);
        return;
      case 'pick':
        if (!AGY_VOICES.some((v) => v.name === a.voice)) return;
        this.setPrefs({ voice: a.voice, picked: true });
        this.call.switchTo(a.voice, this.call.state().language);
        return;
      case 'sample':
        await this.sample(a.voice, post);
        return;
      case 'samplePlaying':
        if (a.playing) this.samplesPlaying.add(viewId);
        else this.samplesPlaying.delete(viewId);
        this.call.samplePlaying = this.samplesPlaying.size > 0;
        return;
      case 'chats': {
        const known = this.chats.get(a.conversationId);
        if (known) post({ type: 'voiceChats', conversationId: a.conversationId, chats: known });
        void this.fetchChats(a.conversationId, post);
        return;
      }
    }
  }

  /** A view went away: its sample stops counting. */
  viewGone(viewId: string) {
    if (this.samplesPlaying.delete(viewId)) this.call.samplePlaying = this.samplesPlaying.size > 0;
  }

  /** The model picked for a chat changed: a call in that chat plans with it from now on. */
  modelChanged(conversationId: string | null, modelId: string) {
    if (conversationId && conversationId === this.call.conversationId()) this.call.setPlanModel(modelNumber(modelId));
  }

  // ---------------------------------------------------------------------------------------------- samples

  /** The next of [voice]'s three samples (fetched once from the hub, kept in ~/.antigem/voice/samples). */
  private async sample(voice: string, post: (msg: HostToView) => void) {
    if (!AGY_VOICES.some((v) => v.name === voice)) return;
    const turn = this.nextSample.get(voice) ?? Math.floor(Math.random() * 3);
    this.nextSample.set(voice, turn + 1);
    const name = `${voice.toLowerCase()}_${(turn % 3) + 1}.mp3`;
    const dir = path.join(os.homedir(), '.antigem', 'voice', 'samples');
    const file = path.join(dir, name);
    try {
      let bytes: Buffer;
      if (fs.existsSync(file) && fs.statSync(file).size > 1024) bytes = fs.readFileSync(file);
      else {
        const agy = this.d.agy();
        if (!agy) throw new Error('Antigravity is off');
        const r = await fetch(`${agy.hubBase()}/voices/${name}`, { headers: agy.hubHeaders(), signal: AbortSignal.timeout(20_000) });
        if (r.status === 404) throw new Error('this agy has no voice samples (agy 1.5 or newer has them)');
        if (!r.ok) throw new Error(`the hub answered HTTP ${r.status}`);
        bytes = Buffer.from(await r.arrayBuffer());
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(file, bytes);
      }
      post({ type: 'voiceSample', voice, dataUrl: `data:audio/mpeg;base64,${bytes.toString('base64')}` });
    } catch (e) {
      post({ type: 'voiceSample', voice, dataUrl: null, error: `Couldn't load ${voice}'s sample: ${e instanceof Error ? e.message : e}` });
    }
  }

  // ---------------------------------------------------------------------------------------------- saved calls

  /**
   * The calls the hub saved for a chat (quietly nothing on a hub without them): to every view ('all': a call just
   * ended), or to the asking view when they differ from what it got.
   */
  private async fetchChats(conversationId: string, to: 'all' | ((msg: HostToView) => void)) {
    const agy = this.d.agy();
    if (!agy || !conversationId) return;
    let list: VoiceChatRecord[];
    try {
      const r = await fetch(`${agy.hubBase()}/voice/chats?conversation_id=${encodeURIComponent(conversationId)}`, { headers: agy.hubHeaders(), signal: AbortSignal.timeout(12_000) });
      if (!r.ok) return;
      const o = (await r.json()) as { chats?: VoiceChatRecord[] };
      list = (o.chats ?? [])
        .map((c) => ({ startedAt: c.startedAt ?? null, stoppedAt: c.stoppedAt ?? null, lines: (c.lines ?? []).map((l) => ({ role: String(l.role ?? ''), text: String(l.text ?? ''), time: l.time ?? null })) }))
        .filter((c) => c.lines.some((l) => (l.role === 'ROLE_USER' || l.role === 'ROLE_VOICE') && l.text.trim()))
        .sort((a, b) => (Date.parse(a.startedAt ?? '') || 0) - (Date.parse(b.startedAt ?? '') || 0));
    } catch {
      return;
    }
    const before = JSON.stringify(this.chats.get(conversationId) ?? null);
    this.chats.set(conversationId, list);
    const msg: HostToView = { type: 'voiceChats', conversationId, chats: list };
    if (to === 'all') this.d.broadcast(msg);
    else if (before !== JSON.stringify(list)) to(msg);
  }
}
