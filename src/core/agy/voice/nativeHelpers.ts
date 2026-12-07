// The small audio programs a voice call runs on macOS and Windows (nothing is shipped in the VSIX: they are written
// out and built on the computer the first time a call needs them).
//
// Both speak the same pipe protocol with the extension host (audio.ts):
//   stdout: the microphone, 16 kHz 16-bit little-endian mono PCM, as it comes
//   stdin:  frames [type u8][length u32 LE][payload]: 1 = play (24 kHz 16-bit LE mono PCM), 2 = stop playing now
//           (the user talked over the voice), 3 = quit
//   stderr: text lines: "ready aec=<0|1> …" once the microphone runs, "error <what> …", "note …"
// A closed stdin (VS Code went away) ends them.

/**
 * macOS: AVAudioEngine with Apple's voice processing (echo cancellation: the voice played here is taken out of the
 * microphone, so the voice agent does not hear itself through the speakers). Built once with the Xcode command line
 * tools (`swiftc`); the microphone prompt names VS Code, which started it.
 */
export const SWIFT_SOURCE = String.raw`import AVFoundation
import Foundation

signal(SIGPIPE, SIG_IGN)

func say(_ s: String) {
  FileHandle.standardError.write((s + "\n").data(using: .utf8)!)
}

func writeAll(_ p: UnsafeRawPointer, _ n: Int) -> Bool {
  var off = 0
  while off < n {
    let w = write(1, p + off, n - off)
    if w < 0 && errno == EINTR { continue }
    if w <= 0 { return false }
    off += w
  }
  return true
}

/** A flag a callback can set (newer SDKs mark the converter's callback @Sendable: no captured var may change in it). */
final class Flag {
  var on = false
}

func readFully(_ n: Int) -> [UInt8]? {
  if n <= 0 { return [] }
  var buf = [UInt8](repeating: 0, count: n)
  var off = 0
  while off < n {
    let r = buf.withUnsafeMutableBytes { raw -> Int in read(0, raw.baseAddress! + off, n - off) }
    if r < 0 && errno == EINTR { continue }
    if r <= 0 { return nil }
    off += r
  }
  return buf
}

// the microphone permission (asked once; the prompt names the app that started this: VS Code)
if AVCaptureDevice.authorizationStatus(for: .audio) == .notDetermined {
  say("note asking for the microphone")
  let sem = DispatchSemaphore(value: 0)
  AVCaptureDevice.requestAccess(for: .audio) { _ in sem.signal() }
  sem.wait()
}
if AVCaptureDevice.authorizationStatus(for: .audio) != .authorized {
  say("error mic-denied")
  exit(3)
}

let engine = AVAudioEngine()
let input = engine.inputNode
var aec = false
if #available(macOS 10.15, *) {
  do {
    try input.setVoiceProcessingEnabled(true)
    aec = true
  } catch {
    say("note voice processing unavailable: \(error)")
  }
}
let hw = input.outputFormat(forBus: 0)
if hw.sampleRate <= 0 || hw.channelCount == 0 {
  say("error no-mic")
  exit(4)
}
let micFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true)!
guard let conv = AVAudioConverter(from: hw, to: micFormat) else {
  say("error no-converter \(hw)")
  exit(4)
}
if hw.channelCount > 1 { conv.channelMap = [NSNumber(value: 0)] }

input.installTap(onBus: 0, bufferSize: 1600, format: hw) { buf, _ in
  let cap = AVAudioFrameCount(Double(buf.frameLength) * 16000.0 / hw.sampleRate) + 64
  guard let out = AVAudioPCMBuffer(pcmFormat: micFormat, frameCapacity: cap) else { return }
  let given = Flag()
  var err: NSError?
  let st = conv.convert(to: out, error: &err) { _, status in
    if given.on {
      status.pointee = .noDataNow
      return nil
    }
    given.on = true
    status.pointee = .haveData
    return buf
  }
  if st == .error { return }
  let n = Int(out.frameLength)
  if n > 0, let ch = out.int16ChannelData {
    if !writeAll(UnsafeRawPointer(ch[0]), n * 2) { exit(0) }
  }
}

let player = AVAudioPlayerNode()
let playFormat = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: 24000, channels: 1, interleaved: false)!
engine.attach(player)
engine.connect(player, to: engine.mainMixerNode, format: playFormat)

// another microphone or speaker (headphones plugged in): the host starts this helper again
NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: nil) { _ in
  say("error device-changed")
  exit(6)
}

do {
  try engine.start()
} catch {
  say("error engine \(error)")
  exit(5)
}
player.play()
say("ready aec=\(aec ? 1 : 0) rate=\(Int(hw.sampleRate)) channels=\(hw.channelCount)")

let reader = Thread {
  while true {
    guard let head = readFully(5) else { exit(0) }
    let len = Int(head[1]) | (Int(head[2]) << 8) | (Int(head[3]) << 16) | (Int(head[4]) << 24)
    guard let body = readFully(len) else { exit(0) }
    switch head[0] {
    case 1:
      let n = body.count / 2
      if n == 0 { continue }
      guard let pb = AVAudioPCMBuffer(pcmFormat: playFormat, frameCapacity: AVAudioFrameCount(n)) else { continue }
      pb.frameLength = AVAudioFrameCount(n)
      let f = pb.floatChannelData![0]
      for i in 0..<n {
        let v = Int16(bitPattern: UInt16(body[2 * i]) | (UInt16(body[2 * i + 1]) << 8))
        f[i] = Float(v) / 32768.0
      }
      player.scheduleBuffer(pb, completionHandler: nil)
      if !player.isPlaying { player.play() }
    case 2:
      player.stop()
      player.play()
    case 3:
      exit(0)
    default:
      break
    }
  }
}
reader.start()
RunLoop.main.run()
`;

/**
 * Windows: the system's own audio API (winmm waveIn / waveOut on the default devices), compiled by Windows PowerShell's
 * Add-Type (C# 5: the .NET Framework compiler every Windows 10 / 11 has). No echo cancellation.
 */
export const CSHARP_SOURCE = String.raw`using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;

public static class AntiGemVoiceIo
{
    [StructLayout(LayoutKind.Sequential, Pack = 2)]
    public struct WaveFormat
    {
        public ushort tag;
        public ushort channels;
        public uint rate;
        public uint bytesPerSec;
        public ushort blockAlign;
        public ushort bits;
        public ushort extra;
    }

    [StructLayout(LayoutKind.Sequential)]
    public struct WaveHdr
    {
        public IntPtr data;
        public uint length;
        public uint recorded;
        public IntPtr user;
        public uint flags;
        public uint loops;
        public IntPtr next;
        public IntPtr reserved;
    }

    [DllImport("winmm.dll")] static extern int waveInOpen(out IntPtr h, int dev, ref WaveFormat f, IntPtr cb, IntPtr inst, int flags);
    [DllImport("winmm.dll")] static extern int waveInPrepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInAddBuffer(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveInStart(IntPtr h);
    [DllImport("winmm.dll")] static extern int waveOutOpen(out IntPtr h, int dev, ref WaveFormat f, IntPtr cb, IntPtr inst, int flags);
    [DllImport("winmm.dll")] static extern int waveOutPrepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutUnprepareHeader(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutWrite(IntPtr h, IntPtr hdr, int size);
    [DllImport("winmm.dll")] static extern int waveOutReset(IntPtr h);

    const int WAVE_MAPPER = -1;
    const int CALLBACK_NULL = 0;
    const int CALLBACK_EVENT = 0x50000;
    const uint WHDR_DONE = 1;
    const int MIC_CHUNK = 1280;
    const int MIC_BUFFERS = 8;

    static readonly int HdrSize = Marshal.SizeOf(typeof(WaveHdr));
    static readonly int FlagsOffset = (int)Marshal.OffsetOf(typeof(WaveHdr), "flags");
    static readonly int RecordedOffset = (int)Marshal.OffsetOf(typeof(WaveHdr), "recorded");
    static readonly object outLock = new object();
    static readonly List<IntPtr> playing = new List<IntPtr>();
    static IntPtr waveOut = IntPtr.Zero;

    static WaveFormat Format(uint rate)
    {
        WaveFormat f = new WaveFormat();
        f.tag = 1;
        f.channels = 1;
        f.rate = rate;
        f.bits = 16;
        f.blockAlign = 2;
        f.bytesPerSec = rate * 2;
        f.extra = 0;
        return f;
    }

    static IntPtr NewHeader(int bytes)
    {
        IntPtr hdr = Marshal.AllocHGlobal(HdrSize);
        WaveHdr h = new WaveHdr();
        h.data = Marshal.AllocHGlobal(bytes);
        h.length = (uint)bytes;
        Marshal.StructureToPtr(h, hdr, false);
        return hdr;
    }

    static void FreeHeader(IntPtr hdr)
    {
        WaveHdr h = (WaveHdr)Marshal.PtrToStructure(hdr, typeof(WaveHdr));
        Marshal.FreeHGlobal(h.data);
        Marshal.FreeHGlobal(hdr);
    }

    static uint Flags(IntPtr hdr)
    {
        return (uint)Marshal.ReadInt32(hdr, FlagsOffset);
    }

    static void Say(string s)
    {
        try
        {
            Console.Error.WriteLine(s);
            Console.Error.Flush();
        }
        catch (Exception)
        {
        }
    }

    public static int Run()
    {
        Stream stdout = Console.OpenStandardOutput();
        Stream stdin = Console.OpenStandardInput();
        WaveFormat outFormat = Format(24000);
        int r = waveOutOpen(out waveOut, WAVE_MAPPER, ref outFormat, IntPtr.Zero, IntPtr.Zero, CALLBACK_NULL);
        if (r != 0)
        {
            Say("note no-speaker " + r);
            waveOut = IntPtr.Zero;
        }
        AutoResetEvent micEvent = new AutoResetEvent(false);
        WaveFormat inFormat = Format(16000);
        IntPtr waveIn;
        r = waveInOpen(out waveIn, WAVE_MAPPER, ref inFormat, micEvent.SafeWaitHandle.DangerousGetHandle(), IntPtr.Zero, CALLBACK_EVENT);
        if (r != 0)
        {
            Say("error mic " + r);
            return 3;
        }
        IntPtr[] bufs = new IntPtr[MIC_BUFFERS];
        for (int i = 0; i < MIC_BUFFERS; i++)
        {
            bufs[i] = NewHeader(MIC_CHUNK);
            waveInPrepareHeader(waveIn, bufs[i], HdrSize);
            waveInAddBuffer(waveIn, bufs[i], HdrSize);
        }
        r = waveInStart(waveIn);
        if (r != 0)
        {
            Say("error mic-start " + r);
            return 3;
        }
        Thread reader = new Thread(new ParameterizedThreadStart(ReadCommands));
        reader.IsBackground = true;
        reader.Start(stdin);
        Say("ready aec=0");
        byte[] chunk = new byte[MIC_CHUNK];
        int next = 0;
        while (true)
        {
            micEvent.WaitOne(200);
            // the buffers come back in the order they were given
            while ((Flags(bufs[next]) & WHDR_DONE) != 0)
            {
                IntPtr hdr = bufs[next];
                int got = Marshal.ReadInt32(hdr, RecordedOffset);
                WaveHdr h = (WaveHdr)Marshal.PtrToStructure(hdr, typeof(WaveHdr));
                if (got > 0)
                {
                    if (got > chunk.Length) chunk = new byte[got];
                    Marshal.Copy(h.data, chunk, 0, got);
                    try
                    {
                        stdout.Write(chunk, 0, got);
                        stdout.Flush();
                    }
                    catch (Exception)
                    {
                        return 0;
                    }
                }
                Marshal.WriteInt32(hdr, FlagsOffset, (int)(Flags(hdr) & ~WHDR_DONE));
                waveInAddBuffer(waveIn, hdr, HdrSize);
                next = (next + 1) % MIC_BUFFERS;
            }
            CollectPlayed();
        }
    }

    static bool ReadFully(Stream s, byte[] b, int n)
    {
        int off = 0;
        while (off < n)
        {
            int r = s.Read(b, off, n - off);
            if (r <= 0) return false;
            off += r;
        }
        return true;
    }

    static void ReadCommands(object o)
    {
        Stream stdin = (Stream)o;
        byte[] head = new byte[5];
        while (true)
        {
            if (!ReadFully(stdin, head, 5)) Environment.Exit(0);
            int len = head[1] | (head[2] << 8) | (head[3] << 16) | (head[4] << 24);
            byte[] body = new byte[len];
            if (len > 0 && !ReadFully(stdin, body, len)) Environment.Exit(0);
            if (head[0] == 1) Play(body);
            else if (head[0] == 2) Clear();
            else if (head[0] == 3) Environment.Exit(0);
        }
    }

    static void Play(byte[] pcm)
    {
        if (pcm.Length == 0) return;
        lock (outLock)
        {
            if (waveOut == IntPtr.Zero) return;
            IntPtr hdr = NewHeader(pcm.Length);
            WaveHdr h = (WaveHdr)Marshal.PtrToStructure(hdr, typeof(WaveHdr));
            Marshal.Copy(pcm, 0, h.data, pcm.Length);
            waveOutPrepareHeader(waveOut, hdr, HdrSize);
            waveOutWrite(waveOut, hdr, HdrSize);
            playing.Add(hdr);
        }
    }

    static void Clear()
    {
        lock (outLock)
        {
            if (waveOut == IntPtr.Zero) return;
            waveOutReset(waveOut);
        }
        CollectPlayed();
    }

    static void CollectPlayed()
    {
        lock (outLock)
        {
            for (int i = playing.Count - 1; i >= 0; i--)
            {
                IntPtr hdr = playing[i];
                if ((Flags(hdr) & WHDR_DONE) == 0) continue;
                waveOutUnprepareHeader(waveOut, hdr, HdrSize);
                FreeHeader(hdr);
                playing.RemoveAt(i);
            }
        }
    }
}
`;
