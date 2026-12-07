// The computer's microphone and speaker for a voice call (the app uses Android's AudioRecord / AudioTrack). VS Code's
// views may not use the microphone (their frames get no "microphone" permission), so the extension host runs the
// computer's own audio tools; nothing is shipped in the VSIX:
//   Linux:   PipeWire / PulseAudio (parecord + pacat through a call-only echo canceller when pactl can load one; else
//            pw-record / pw-play, arecord / aplay, or ffmpeg / ffplay)
//   macOS:   a small Swift helper built once with the Xcode command line tools (Apple's voice processing: echo
//            cancellation); else ffmpeg / ffplay or sox
//   Windows: a small C# helper compiled by Windows PowerShell (winmm, the default devices); else ffmpeg / ffplay
// Without echo cancellation the voice agent can hear itself through the speakers (headphones help).
import { execFile, execFileSync, spawn, type ChildProcess } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { Logger } from '../../types';
import { CSHARP_SOURCE, SWIFT_SOURCE } from './nativeHelpers';

export const MIC_RATE = 16_000;
export const VOICE_RATE = 24_000;

export interface AudioIo {
  /** What runs the audio, for the call log ("parecord + pacat, echo cancellation (PipeWire)"). */
  readonly description: string;
  readonly echoCancel: boolean;
  /** Microphone audio (16 kHz 16-bit little-endian mono), as it comes. */
  onMic: (pcm: Buffer) => void;
  /** The microphone stopped by itself, with why (the call decides whether to open the audio again). */
  onFail: (message: string) => void;
  /** 24 kHz 16-bit little-endian mono for the speaker (paced by the caller: a little ahead of real time). */
  play(pcm: Buffer): void;
  /** Stops playing right away: what the speaker still has queued is dropped. */
  clear(): void;
  close(): void;
}

/** The audio could not start: [message] says what to do (install a tool, allow the microphone…). */
export class AudioUnavailable extends Error {}

export interface OpenOptions {
  log: Logger;
  /** A step the user waits for ("Preparing the Mac's audio (first call only)…"). */
  status: (text: string) => void;
}

/** Opens the microphone and speaker: the best way this computer has, the next one when it fails to start. */
export async function openAudio(o: OpenOptions): Promise<AudioIo> {
  const candidates = process.platform === 'win32' ? await windowsCandidates(o) : process.platform === 'darwin' ? await macCandidates(o) : await linuxCandidates(o);
  const errors: string[] = [];
  for (const c of candidates) {
    try {
      const io = await c.open();
      o.log(`[voice] audio: ${io.description}`);
      return io;
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      o.log(`[voice] audio: ${c.name} failed: ${m}`);
      errors.push(`${c.name}: ${m}`);
      // the user said no to the microphone: no other way will do better
      if (e instanceof MicDenied) throw new AudioUnavailable(m);
    }
  }
  throw new AudioUnavailable(noAudioText(errors));
}

class MicDenied extends Error {}

interface Candidate {
  name: string;
  open(): Promise<AudioIo>;
}

function noAudioText(errors: string[]): string {
  const how =
    process.platform === 'win32'
      ? 'Windows PowerShell could not start the audio helper, and ffmpeg was not found. Check Settings → Privacy & security → Microphone ("Let desktop apps access your microphone"), or install ffmpeg (winget install ffmpeg).'
      : process.platform === 'darwin'
        ? 'Voice calls on a Mac need the Xcode command line tools (run: xcode-select --install) or ffmpeg (brew install ffmpeg).'
        : 'No audio tool found. Install PipeWire or PulseAudio tools (pipewire / pulseaudio-utils), alsa-utils, or ffmpeg.';
  return `Couldn't open the microphone. ${how}${errors.length ? ` (${errors.join('; ').slice(0, 400)})` : ''}`;
}

// ------------------------------------------------------------------------------------------------ tools

const EXTRA_DIRS =
  process.platform === 'darwin' ? ['/opt/homebrew/bin', '/usr/local/bin', '/opt/local/bin'] : process.platform === 'win32' ? [] : ['/usr/bin', '/bin', '/usr/local/bin'];

const toolCache = new Map<string, string | null>();

/** A program's full path (PATH and the usual install folders), or null. */
export function findTool(name: string): string | null {
  if (toolCache.has(name)) return toolCache.get(name)!;
  const exts = process.platform === 'win32' ? ['.exe', '.cmd', '.bat', ''] : [''];
  const dirs = [...(process.env.PATH ?? '').split(path.delimiter), ...EXTRA_DIRS];
  let found: string | null = null;
  outer: for (const d of dirs) {
    if (!d) continue;
    for (const e of exts) {
      const p = path.join(d, name + e);
      try {
        const st = fs.statSync(p);
        if (!st.isFile()) continue;
        if (process.platform !== 'win32') fs.accessSync(p, fs.constants.X_OK);
        found = p;
        break outer;
      } catch {
        /* not here */
      }
    }
  }
  toolCache.set(name, found);
  return found;
}

function run(cmd: string, args: string[], timeoutMs = 8000): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 << 20 }, (err, stdout, stderr) => {
      const code = err ? (typeof (err as any).code === 'number' ? (err as any).code : -1) : 0;
      resolve({ code, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') || (err && code === -1 ? err.message : '') });
    });
  });
}

/** ~/.antigem/voice: the macOS / Windows helpers. */
function voiceDir(): string {
  const d = path.join(os.homedir(), '.antigem', 'voice');
  fs.mkdirSync(d, { recursive: true });
  return d;
}

const hashOf = (s: string) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

// ------------------------------------------------------------------------------------------------ separate programs

interface Cmd {
  cmd: string;
  args: string[];
}

/**
 * A recorder program writing raw PCM to stdout and a player program reading it from stdin (Linux, and the ffmpeg /
 * sox ways elsewhere). Stopping the voice ends the player (it would play what it buffered); the next audio starts a
 * new one.
 */
class ProcessAudio implements AudioIo {
  onMic: (pcm: Buffer) => void = () => undefined;
  onFail: (message: string) => void = () => undefined;
  private rec: ChildProcess | null = null;
  private player: ChildProcess | null = null;
  private closed = false;
  private playerFailures = 0;

  constructor(
    readonly description: string,
    readonly echoCancel: boolean,
    private recorder: Cmd,
    private playerCmd: Cmd,
    private log: Logger,
    private cleanup: (() => void) | null = null,
  ) {}

  /** Starts the recorder; resolves on its first audio. */
  start(): Promise<this> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let stderr = '';
      const p = spawn(this.recorder.cmd, this.recorder.args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
      this.rec = p;
      const timer = setTimeout(() => {
        if (settled) return;
        settled = true;
        this.close();
        reject(new Error(`no sound from ${path.basename(this.recorder.cmd)} after 8 s${stderr ? `: ${stderr.trim().slice(0, 200)}` : ''}`));
      }, 8000);
      p.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-2000)));
      p.stdout!.on('data', (d: Buffer) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(this);
        }
        if (!this.closed) this.onMic(d);
      });
      p.on('error', (e) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.close();
        reject(new Error(`${path.basename(this.recorder.cmd)}: ${e.message}`));
      });
      p.on('exit', (code, sig) => {
        const why = `${path.basename(this.recorder.cmd)} ended (${code ?? sig})${stderr ? `: ${stderr.trim().slice(-200)}` : ''}`;
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          this.close();
          reject(new Error(why));
          return;
        }
        if (!this.closed) {
          this.log(`[voice] recorder: ${why}`);
          this.onFail(`The microphone stopped: ${why}`);
        }
      });
    });
  }

  private ensurePlayer(): ChildProcess | null {
    if (this.player || this.closed) return this.player;
    // a player that keeps failing (no speaker): the call goes on without sound rather than spawning forever
    if (this.playerFailures > 5) return null;
    const p = spawn(this.playerCmd.cmd, this.playerCmd.args, { stdio: ['pipe', 'ignore', 'pipe'], windowsHide: true });
    let stderr = '';
    const started = Date.now();
    p.stderr!.on('data', (d: Buffer) => (stderr = (stderr + d.toString()).slice(-1000)));
    p.stdin!.on('error', () => undefined);
    p.on('error', (e) => {
      this.playerFailures++;
      this.log(`[voice] player: ${e.message}`);
    });
    p.on('exit', (code, sig) => {
      if (this.player === p) this.player = null;
      // killed by clear() / close(): expected; an early exit by itself: a problem
      if (sig == null && code !== 0) {
        if (Date.now() - started < 3000) this.playerFailures++;
        this.log(`[voice] player ${path.basename(this.playerCmd.cmd)} ended (${code})${stderr ? `: ${stderr.trim().slice(-200)}` : ''}`);
      }
    });
    this.player = p;
    return p;
  }

  play(pcm: Buffer) {
    const p = this.ensurePlayer();
    if (p?.stdin?.writable) p.stdin.write(pcm);
  }

  clear() {
    const p = this.player;
    this.player = null;
    if (p) {
      p.stdin?.destroy();
      p.kill('SIGKILL');
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    this.clear();
    this.rec?.kill();
    this.rec = null;
    const c = this.cleanup;
    this.cleanup = null;
    c?.();
  }
}

// ------------------------------------------------------------------------------------------------ one helper program

/** The macOS / Windows helper (nativeHelpers.ts): microphone on stdout, framed playback on stdin. */
class HelperAudio implements AudioIo {
  onMic: (pcm: Buffer) => void = () => undefined;
  onFail: (message: string) => void = () => undefined;
  echoCancel = false;
  private p: ChildProcess | null = null;
  private closed = false;

  constructor(
    readonly description: string,
    private cmd: Cmd,
    private log: Logger,
    private readyTimeoutMs: number,
    private status: (text: string) => void,
  ) {}

  start(): Promise<this> {
    return new Promise((resolve, reject) => {
      let settled = false;
      let errLine = '';
      let buf = '';
      const p = spawn(this.cmd.cmd, this.cmd.args, { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      this.p = p;
      const fail = (m: Error) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.close();
        reject(m);
      };
      const timer = setTimeout(() => fail(new Error(`the audio helper did not start in ${Math.round(this.readyTimeoutMs / 1000)} s${errLine ? `: ${errLine}` : ''}`)), this.readyTimeoutMs);
      p.stdin!.on('error', () => undefined);
      p.stdout!.on('data', (d: Buffer) => {
        if (!this.closed && settled) this.onMic(d);
      });
      p.stderr!.on('data', (d: Buffer) => {
        buf += d.toString();
        let nl: number;
        while ((nl = buf.indexOf('\n')) >= 0) {
          const line = buf.slice(0, nl).trim();
          buf = buf.slice(nl + 1);
          if (!line) continue;
          this.log(`[voice] helper: ${line.slice(0, 300)}`);
          if (line.startsWith('ready')) {
            this.echoCancel = /aec=1/.test(line);
            if (!settled) {
              settled = true;
              clearTimeout(timer);
              resolve(this);
            }
          } else if (line.startsWith('note asking')) {
            this.status('Allow the microphone for VS Code (the system asks)…');
          } else if (line.startsWith('error') || /exception|error/i.test(line)) {
            errLine = line.slice(0, 300);
            if (line.startsWith('error mic-denied')) fail(new MicDenied(micDeniedText()));
          }
        }
      });
      p.on('error', (e) => fail(new Error(e.message)));
      p.on('exit', (code, sig) => {
        const why = `the audio helper ended (${code ?? sig})${errLine ? `: ${errLine}` : ''}`;
        if (!settled) {
          fail(new Error(why));
          return;
        }
        if (!this.closed) {
          this.closed = true;
          this.onFail(/device-changed/.test(errLine) ? 'The microphone or speaker changed' : `The microphone stopped: ${why}`);
        }
      });
    });
  }

  private frame(type: number, payload?: Buffer) {
    const p = this.p;
    if (!p?.stdin?.writable) return;
    const head = Buffer.alloc(5);
    head[0] = type;
    head.writeUInt32LE(payload?.length ?? 0, 1);
    p.stdin.write(payload?.length ? Buffer.concat([head, payload]) : head);
  }

  play(pcm: Buffer) {
    if (!this.closed) this.frame(1, pcm);
  }

  clear() {
    if (!this.closed) this.frame(2);
  }

  close() {
    if (this.closed && !this.p) return;
    this.closed = true;
    const p = this.p;
    this.p = null;
    if (!p) return;
    try {
      const head = Buffer.alloc(5);
      head[0] = 3;
      p.stdin?.write(head);
      p.stdin?.end();
    } catch {
      /* gone */
    }
    setTimeout(() => p.kill(), 800).unref?.();
  }
}

function micDeniedText(): string {
  return process.platform === 'darwin'
    ? 'VS Code may not use the microphone. Allow it in System Settings → Privacy & Security → Microphone (Visual Studio Code), then call again.'
    : 'The microphone is not allowed. Check the system privacy settings for the microphone, then call again.';
}

// ------------------------------------------------------------------------------------------------ Linux

async function linuxCandidates(o: OpenOptions): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const pactl = findTool('pactl');
  const parecord = findTool('parecord');
  const pacat = findTool('pacat');
  const players = linuxPlayers();
  if (pactl && parecord && pacat) {
    out.push({
      name: 'parecord + pacat with echo cancellation',
      open: async () => {
        const aec = await pulseEchoCancel(pactl, o.log);
        if (!aec) throw new Error('no echo canceller (pactl load-module module-echo-cancel failed)');
        const io = new ProcessAudio(
          'parecord + pacat, echo cancellation on (PipeWire / PulseAudio)',
          true,
          { cmd: parecord, args: ['--raw', `--device=${aec.source}`, `--rate=${MIC_RATE}`, '--channels=1', '--format=s16le', '--latency-msec=20', '--client-name=AntiGem voice call'] },
          { cmd: pacat, args: ['--playback', '--raw', `--device=${aec.sink}`, `--rate=${VOICE_RATE}`, '--channels=1', '--format=s16le', '--latency-msec=60', '--client-name=AntiGem voice call'] },
          o.log,
          aec.unload,
        );
        return io.start();
      },
    });
  }
  const recorders: { name: string; cmd: Cmd }[] = [];
  const pwRecord = findTool('pw-record');
  if (pwRecord && (await supportsRaw(pwRecord))) recorders.push({ name: 'pw-record', cmd: { cmd: pwRecord, args: ['--raw', '--rate', String(MIC_RATE), '--channels', '1', '--format', 's16', '--latency', '20ms', '-'] } });
  if (parecord) recorders.push({ name: 'parecord', cmd: { cmd: parecord, args: ['--raw', `--rate=${MIC_RATE}`, '--channels=1', '--format=s16le', '--latency-msec=20', '--client-name=AntiGem voice call'] } });
  const arecord = findTool('arecord');
  if (arecord) recorders.push({ name: 'arecord', cmd: { cmd: arecord, args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', String(MIC_RATE), '-c', '1', '-'] } });
  const ffmpeg = findTool('ffmpeg');
  if (ffmpeg) {
    for (const f of ['pulse', 'alsa'])
      recorders.push({ name: `ffmpeg (${f})`, cmd: { cmd: ffmpeg, args: ['-hide_banner', '-loglevel', 'error', '-f', f, '-i', 'default', '-ac', '1', '-ar', String(MIC_RATE), '-f', 's16le', '-'] } });
  }
  const player = players[0];
  if (player) {
    for (const r of recorders) {
      out.push({
        name: `${r.name} + ${player.name}`,
        open: () => new ProcessAudio(`${r.name} + ${player.name} (no echo cancellation: headphones help)`, false, r.cmd, player.cmd, o.log).start(),
      });
    }
  }
  return out;
}

function linuxPlayers(): { name: string; cmd: Cmd }[] {
  const out: { name: string; cmd: Cmd }[] = [];
  const pacat = findTool('pacat');
  if (pacat) out.push({ name: 'pacat', cmd: { cmd: pacat, args: ['--playback', '--raw', `--rate=${VOICE_RATE}`, '--channels=1', '--format=s16le', '--latency-msec=60', '--client-name=AntiGem voice call'] } });
  const pwPlay = findTool('pw-play');
  if (pwPlay) out.push({ name: 'pw-play', cmd: { cmd: pwPlay, args: ['--raw', '--rate', String(VOICE_RATE), '--channels', '1', '--format', 's16', '--latency', '60ms', '-'] } });
  const aplay = findTool('aplay');
  if (aplay) out.push({ name: 'aplay', cmd: { cmd: aplay, args: ['-q', '-t', 'raw', '-f', 'S16_LE', '-r', String(VOICE_RATE), '-c', '1', '-'] } });
  const ffplay = ffplayCmd();
  if (ffplay) out.push({ name: 'ffplay', cmd: ffplay });
  return out;
}

function ffplayCmd(): Cmd | null {
  const ffplay = findTool('ffplay');
  return ffplay ? { cmd: ffplay, args: ['-hide_banner', '-loglevel', 'error', '-nodisp', '-fflags', 'nobuffer', '-f', 's16le', '-sample_rate', String(VOICE_RATE), '-i', 'pipe:0'] } : null;
}

const rawSupport = new Map<string, boolean>();

/** pw-record writes raw PCM to stdout only with --raw (PipeWire 0.3.60+; older ones write a WAV header). */
async function supportsRaw(tool: string): Promise<boolean> {
  if (rawSupport.has(tool)) return rawSupport.get(tool)!;
  const r = await run(tool, ['--help'], 4000);
  const ok = /--raw/.test(r.stdout + r.stderr);
  rawSupport.set(tool, ok);
  return ok;
}

const AEC_PREFIX = 'antigem_voice_';

/**
 * A call-only echo canceller (PipeWire's / PulseAudio's module-echo-cancel, WebRTC): the call records from its source
 * and plays into its sink, so the voice is taken out of the microphone. Loaded per call and unloaded after it; the
 * default microphone and speaker stay as they were (put back if loading it moved them).
 */
async function pulseEchoCancel(pactl: string, log: Logger): Promise<{ source: string; sink: string; unload: () => void } | null> {
  // left behind by a call whose VS Code window went away (another window's running call keeps its own)
  const mods = await run(pactl, ['list', 'short', 'modules'], 5000);
  for (const line of mods.stdout.split('\n')) {
    const m = line.match(new RegExp(`^(\\d+)\\s.*${AEC_PREFIX}mic_(\\d+)_`));
    if (!m || alive(Number(m[2]))) continue;
    await run(pactl, ['unload-module', m[1]], 5000);
    log(`[voice] unloaded a left-over echo canceller (module ${m[1]})`);
  }
  const before = { source: (await run(pactl, ['get-default-source'], 4000)).stdout.trim(), sink: (await run(pactl, ['get-default-sink'], 4000)).stdout.trim() };
  const tag = `${process.pid}_${Date.now().toString(36)}`;
  const source = `${AEC_PREFIX}mic_${tag}`;
  const sink = `${AEC_PREFIX}out_${tag}`;
  const r = await run(pactl, ['load-module', 'module-echo-cancel', 'aec_method=webrtc', `source_name=${source}`, `sink_name=${sink}`], 10_000);
  const id = r.stdout.trim();
  if (r.code !== 0 || !/^\d+$/.test(id)) {
    log(`[voice] echo canceller: ${(r.stderr || r.stdout).trim().slice(0, 200)}`);
    return null;
  }
  // a system without a chosen default may make the new devices its default: put the user's back
  const now = { source: (await run(pactl, ['get-default-source'], 4000)).stdout.trim(), sink: (await run(pactl, ['get-default-sink'], 4000)).stdout.trim() };
  if (before.source && now.source !== before.source) await run(pactl, ['set-default-source', before.source], 4000);
  if (before.sink && now.sink !== before.sink) await run(pactl, ['set-default-sink', before.sink], 4000);
  let unloaded = false;
  const unload = () => {
    if (unloaded) return;
    unloaded = true;
    try {
      // (synchronous: also runs while VS Code shuts the extension down)
      execFileSync(pactl, ['unload-module', id], { timeout: 4000, stdio: 'ignore' });
    } catch (e) {
      log(`[voice] unload echo canceller: ${e instanceof Error ? e.message : e}`);
    }
  };
  return { source, sink, unload };
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return (e as NodeJS.ErrnoException).code === 'EPERM';
  }
}

// ------------------------------------------------------------------------------------------------ macOS

async function macCandidates(o: OpenOptions): Promise<Candidate[]> {
  const out: Candidate[] = [];
  out.push({
    name: 'Swift helper (voice processing)',
    open: async () => {
      const bin = await macHelper(o);
      const io = new HelperAudio('AntiGem audio helper (AVAudioEngine)', { cmd: bin, args: [] }, o.log, 120_000, o.status);
      await io.start();
      return withNote(io, io.echoCancel ? 'AntiGem audio helper (AVAudioEngine), echo cancellation on' : 'AntiGem audio helper (AVAudioEngine), no echo cancellation: headphones help');
    },
  });
  const ffmpeg = findTool('ffmpeg');
  const ffplay = ffplayCmd();
  const sox = findTool('sox');
  const rec = findTool('rec') ?? sox;
  const play = findTool('play') ?? sox;
  const recorders: { name: string; cmd: Cmd }[] = [];
  if (ffmpeg) recorders.push({ name: 'ffmpeg', cmd: { cmd: ffmpeg, args: ['-hide_banner', '-loglevel', 'error', '-f', 'avfoundation', '-i', ':default', '-ac', '1', '-ar', String(MIC_RATE), '-f', 's16le', '-'] } });
  if (rec) recorders.push({ name: 'sox', cmd: { cmd: rec, args: [...(rec === sox ? ['-d'] : []), '-q', '-t', 'raw', '-r', String(MIC_RATE), '-e', 'signed', '-b', '16', '-c', '1', '-'] } });
  const players: { name: string; cmd: Cmd }[] = [];
  if (ffplay) players.push({ name: 'ffplay', cmd: ffplay });
  if (play) players.push({ name: 'sox', cmd: { cmd: play, args: ['-q', '-t', 'raw', '-r', String(VOICE_RATE), '-e', 'signed', '-b', '16', '-c', '1', '-', ...(play === sox ? ['-d'] : [])] } });
  if (players[0]) for (const r of recorders) out.push({ name: `${r.name} + ${players[0].name}`, open: () => new ProcessAudio(`${r.name} + ${players[0].name} (no echo cancellation: headphones help)`, false, r.cmd, players[0].cmd, o.log).start() });
  return out;
}

function withNote<T extends AudioIo>(io: T, description: string): T {
  Object.defineProperty(io, 'description', { value: description });
  return io;
}

let macBuild: Promise<string> | null = null;

/** The Swift helper, built once per version of its source (~/.antigem/voice/antigem-voice-io-<hash>). */
function macHelper(o: OpenOptions): Promise<string> {
  const dir = voiceDir();
  const bin = path.join(dir, `antigem-voice-io-${hashOf(SWIFT_SOURCE)}`);
  if (fs.existsSync(bin)) return Promise.resolve(bin);
  macBuild ??= (async () => {
    // the Xcode command line tools, asked without their install pop-up (xcode-select -p fails when they are missing)
    if ((await run('/usr/bin/xcode-select', ['-p'], 5000)).code !== 0) throw new Error('no Xcode command line tools (xcode-select --install)');
    if ((await run('/usr/bin/xcrun', ['--find', 'swiftc'], 15_000)).code !== 0) throw new Error('swiftc not found (xcode-select --install)');
    o.status("Preparing the Mac's audio (first call only)…");
    const src = path.join(dir, 'antigem-voice-io.swift');
    fs.writeFileSync(src, SWIFT_SOURCE);
    const tmp = `${bin}.tmp`;
    const r = await run('/usr/bin/xcrun', ['swiftc', '-O', '-o', tmp, src], 240_000);
    if (r.code !== 0 || !fs.existsSync(tmp)) throw new Error(`building the audio helper failed: ${(r.stderr || r.stdout).trim().slice(0, 600)}`);
    fs.renameSync(tmp, bin);
    // older builds
    for (const f of fs.readdirSync(dir)) if (f.startsWith('antigem-voice-io-') && path.join(dir, f) !== bin) fs.rmSync(path.join(dir, f), { force: true });
    return bin;
  })().finally(() => {
    macBuild = null;
  });
  return macBuild;
}

// ------------------------------------------------------------------------------------------------ Windows

async function windowsCandidates(o: OpenOptions): Promise<Candidate[]> {
  const out: Candidate[] = [];
  const ps = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const powershell = fs.existsSync(ps) ? ps : findTool('powershell');
  if (powershell) {
    out.push({
      name: 'PowerShell helper (winmm)',
      open: async () => {
        const cs = path.join(voiceDir(), `antigem-voice-io-${hashOf(CSHARP_SOURCE)}.cs`);
        if (!fs.existsSync(cs)) fs.writeFileSync(cs, CSHARP_SOURCE);
        const command = `Add-Type -TypeDefinition ([IO.File]::ReadAllText('${cs.replace(/'/g, "''")}')); exit ([AntiGemVoiceIo]::Run())`;
        const io = new HelperAudio(
          'AntiGem audio helper (Windows audio, no echo cancellation: headphones help)',
          { cmd: powershell, args: ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-Command', command] },
          o.log,
          45_000,
          o.status,
        );
        return io.start();
      },
    });
  }
  const ffmpeg = findTool('ffmpeg');
  const ffplay = ffplayCmd();
  if (ffmpeg && ffplay) {
    out.push({
      name: 'ffmpeg + ffplay',
      open: async () => {
        const mic = await dshowMic(ffmpeg);
        if (!mic) throw new Error('ffmpeg lists no microphone');
        return new ProcessAudio(
          `ffmpeg (${mic}) + ffplay (no echo cancellation: headphones help)`,
          false,
          { cmd: ffmpeg, args: ['-hide_banner', '-loglevel', 'error', '-f', 'dshow', '-i', `audio=${mic}`, '-ac', '1', '-ar', String(MIC_RATE), '-f', 's16le', '-'] },
          ffplay,
          o.log,
        ).start();
      },
    });
  }
  return out;
}

/** The first microphone ffmpeg's DirectShow input lists. */
async function dshowMic(ffmpeg: string): Promise<string | null> {
  const r = await run(ffmpeg, ['-hide_banner', '-list_devices', 'true', '-f', 'dshow', '-i', 'dummy'], 10_000);
  for (const line of (r.stderr + r.stdout).split(/\r?\n/)) {
    const m = line.match(/"([^"]+)"\s*\(audio\)/);
    if (m) return m[1];
  }
  return null;
}
