// Antigravity voice calls (src/core/agy/voice):
//   npx esbuild dev/test-voice.ts --bundle --platform=node --target=node20 --format=cjs --outfile=dist/test-voice.js
//   node dist/test-voice.js                                                     this computer's audio only
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 LIVE=1 node dist/test-voice.js   + a real call on the TEST ports
// Audio: opens the microphone and speaker as a call does (2 s of microphone, 1 s of silence played: nothing audible),
// checks the amount of audio, and that the call-only echo canceller is gone afterwards with the default devices kept.
// LIVE=1: ONE new chat in a scratch workspace and a real voice call in it, the microphone replaced by one of agy's
// voice samples (no speaker, no microphone): the voice agent listens, hears the words, answers with speech and
// captions; hang up; the hub saved the call. The chat is deleted at the end. Uses the user's Antigravity quota.
// (save and restore ~/.antigem_bridge/launched-binary.json around it; stop the test bridge afterwards)
import { execFileSync, spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { AgyBackend } from '../src/core/agy/AgyBackend';
import { findTool, openAudio, type AudioIo } from '../src/core/agy/voice/audio';
import { VoiceCall, acceptLanguage, modelNumber } from '../src/core/agy/voice/call';
import { pathToUri } from '../src/core/paths';
import type { KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS = path.join(os.tmpdir(), 'antigem-test-ws');
const t0 = Date.now();
const log = (l: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${l}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const mem = new Map<string, unknown>();
const kv: KeyValueStore = { get: <T>(k: string) => mem.get(k) as T | undefined, set: (k, v) => void mem.set(k, v) };

let failures = 0;
const check = (ok: boolean, what: string) => {
  if (!ok) failures++;
  log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
async function until(fn: () => boolean, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (fn()) return true;
    await sleep(100);
  }
  return false;
}

async function audioTest() {
  log('---- this computer\'s audio');
  check(acceptLanguage('auto').length > 0 && acceptLanguage('ne-NP') === 'ne-NP,en;q=0.5' && acceptLanguage('en-GB') === 'en-GB', `Accept-Language (auto: ${acceptLanguage('auto')})`);
  check(modelNumber('MODEL_GOOGLE_GEMINI_2_5_PRO') > 0 && modelNumber('1026') === 1026 && modelNumber(null) === 0, 'model id → Model number');
  const pactl = findTool('pactl');
  const defaults = () => (pactl ? `${execFileSync(pactl, ['get-default-source']).toString().trim()} / ${execFileSync(pactl, ['get-default-sink']).toString().trim()}` : '');
  const before = defaults();
  const io = await openAudio({ log, status: (t) => log(`status: ${t}`) });
  log(`audio: ${io.description}`);
  if (process.platform === 'linux' && pactl) check(io.echoCancel, 'echo cancellation on (PipeWire / PulseAudio)');
  check(defaults() === before, `default microphone and speaker kept while the call runs (${before})`);
  let bytes = 0;
  io.onMic = (b) => (bytes += b.length);
  const from = Date.now();
  await sleep(2000);
  const expect = ((Date.now() - from) / 1000) * 32000;
  check(bytes > expect * 0.75 && bytes < expect * 1.3, `microphone: ${bytes} bytes in 2 s (16 kHz 16-bit mono ≈ ${Math.round(expect)})`);
  // silence: nothing audible
  for (let i = 0; i < 10; i++) io.play(Buffer.alloc(960 * 5));
  await sleep(300);
  io.clear();
  io.play(Buffer.alloc(960 * 5));
  await sleep(400);
  io.close();
  await sleep(500);
  if (pactl) {
    const mods = execFileSync(pactl, ['list', 'short', 'modules']).toString();
    check(!mods.includes('antigem_voice_'), 'the echo canceller is unloaded after the call');
    check(defaults() === before, 'default microphone and speaker as before');
  }
}

/** A recording in place of the microphone (it starts talking when [talk] says so) and a speaker that only counts. */
class RecordedAudio implements AudioIo {
  description = 'a recording (test)';
  echoCancel = false;
  onMic: (pcm: Buffer) => void = () => undefined;
  onFail: (m: string) => void = () => undefined;
  played = 0;
  clears = 0;
  private pos = 0;
  private timer: NodeJS.Timeout;
  constructor(
    private pcm: Buffer,
    private talk: () => boolean,
  ) {
    this.timer = setInterval(() => {
      const chunk = Buffer.alloc(1280);
      if (this.talk() && this.pos < this.pcm.length) {
        this.pcm.copy(chunk, 0, this.pos, Math.min(this.pcm.length, this.pos + 1280));
        this.pos += 1280;
      }
      this.onMic(chunk);
    }, 40);
  }
  get done() {
    return this.pos >= this.pcm.length;
  }
  play(b: Buffer) {
    this.played += b.length;
  }
  clear() {
    this.clears++;
  }
  close() {
    clearInterval(this.timer);
  }
}

async function liveTest() {
  const port = Number(process.env.ANTIGEM_BRIDGE_PORT);
  const hubPort = Number(process.env.ANTIGEM_HUB_PORT);
  if (!port || !hubPort || port === 1244) throw new Error('set ANTIGEM_BRIDGE_PORT / ANTIGEM_HUB_PORT to test ports (e.g. 1254 / 1255)');
  log('---- a real call on the test ports');
  fs.mkdirSync(WS, { recursive: true });
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort,
    workspaceDir: WS,
    logFile: path.join(os.homedir(), '.antigem-vscode-dev', 'bridge.log'),
    agyDataDir: () => 'antigravity-ide',
    log,
  });
  await bridge.ensureRunning();
  const backend = new AgyBackend(bridge, kv, () => undefined, { openUrl: () => undefined, openFile: () => undefined });
  backend.start();
  check(await until(() => backend.status().state === 'online', 90_000), `hub online (${backend.status().state})`);

  // the words: one of agy's own voice samples, as 16 kHz mono
  const r = await fetch(`${backend.hubBase()}/voices/fola_1.mp3`, { headers: backend.hubHeaders() });
  check(r.ok, `a voice sample from the hub (HTTP ${r.status})`);
  const mp3 = Buffer.from(await r.arrayBuffer());
  const dec = spawnSync('ffmpeg', ['-v', 'error', '-i', 'pipe:0', '-ac', '1', '-ar', '16000', '-f', 's16le', 'pipe:1'], { input: mp3, maxBuffer: 1 << 26 });
  const speech = dec.stdout;
  log(`sample: ${mp3.length} bytes mp3 → ${(speech.length / 32000).toFixed(1)} s of speech`);

  const id = randomUUID();
  let liveAt = 0;
  const phases: string[] = [];
  let audio = null as RecordedAudio | null;
  let endedId = '';
  const call: VoiceCall = new VoiceCall({
    log: (l) => (/\[voice\]/.test(l) ? log(l) : undefined),
    hubBase: () => backend.hubBase(),
    hubHeaders: () => backend.hubHeaders(),
    bridgeJson: (p) => backend.bridgeJson(p),
    agyVersion: () => backend.settings.cliVersion(),
    speed: () => 1,
    isWorking: (cid) => !!backend.conversations().find((c) => c.id === cid)?.isRunning,
    changed: () => {
      const p = call.state().phase;
      if (phases[phases.length - 1] !== p) phases.push(p);
      if (p === 'live' && !liveAt) liveAt = Date.now();
    },
    moved: (from, to) => log(`moved ${from} → ${to}`),
    ended: (cid) => (endedId = cid),
    openAudio: async () => (audio = new RecordedAudio(speech, () => liveAt > 0 && Date.now() - liveAt > 800)),
  });
  try {
    call.start('Voice test', 'Fola', 'en-US', async () => {
      const modelId = await backend.prepareVoiceCall(id, { modelId: null, workspaceUri: pathToUri(WS) });
      return { conversationId: id, planModel: modelNumber(modelId) };
    });
    check(await until(() => call.state().phase === 'live', 60_000), `the voice agent listens (phases ${phases.join(' → ')})`);
    check(backend.conversations().some((c) => c.id === id), 'the new chat is on the hub (Voice chat)');
    check(await until(() => call.state().lines.some((l) => l.role === 'user' && !l.interim && l.text.length > 3), 40_000), `it heard the words: ${JSON.stringify(call.state().lines.filter((l) => l.role === 'user').map((l) => l.text))}`);
    check(await until(() => !!audio && audio.played > 24_000 * 2 && call.state().lines.some((l) => l.role === 'agent'), 45_000), `it answered: ${((audio?.played ?? 0) / 48_000).toFixed(1)} s of speech, "${call.state().lines.filter((l) => l.role === 'agent').map((l) => l.text).join(' ').slice(0, 160)}"`);
    check(call.micLevel >= 0 && call.state().connectedAt > 0, 'timer and levels');
    call.end();
    check(await until(() => call.state().phase === 'idle', 5000), 'hung up');
    check(await until(() => endedId === id, 5000), 'the saved calls are asked for afterwards');
    let saved: any = null;
    await until(() => false, 1500);
    for (let i = 0; i < 10 && !(saved?.chats?.length); i++) {
      const res = await fetch(`${backend.hubBase()}/voice/chats?conversation_id=${id}`, { headers: backend.hubHeaders() });
      saved = await res.json();
      if (!saved?.chats?.length) await sleep(1000);
    }
    const rec = saved?.chats?.[0];
    check(!!rec && Array.isArray(rec.lines) && rec.lines.length > 0 && !!rec.startedAt, `the hub saved the call (${rec ? `${rec.lines.length} lines, ${rec.startedAt} → ${rec.stoppedAt}, roles ${[...new Set(rec.lines.map((l: any) => l.role))].join(',')}` : JSON.stringify(saved).slice(0, 200)})`);
    log(`call log:\n${call.state().log.map((l) => `      ${l}`).join('\n')}`);
  } finally {
    call.dispose();
    try {
      await backend.conversationAction(id, 'delete');
      log('test chat deleted');
    } catch (e) {
      log(`delete failed: ${e instanceof Error ? e.message : String(e)}`);
    }
    backend.dispose();
  }
}

async function main() {
  await audioTest();
  if (process.env.LIVE === '1') await liveTest();
  log(failures ? `${failures} FAILED` : 'ALL PASSED');
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
