// The hub's WebSocket transport (the app's hubws/HubWebSocket + WebSocketGrpcClient): ONE socket to
// ws://<hub>/connect-websocket carries every call, as in the hub's own web UI (agy 1.5.19+). Verified live on the
// phone (agy 1.5.19 / 1.5.20) and here (dev/test-agy-ws-live.ts):
//
//  - The upgrade needs no token; each call carries its own headers (the CSRF one too) inside its frames.
//  - start: {"streamId","type":"start","procedure":"/exa.language_server_pb.LanguageServerService/X","stream":bool,
//    "headers":{"Content-Type":["application/json" | "application/connect+json"],…},"payload":{proto3 JSON}}
//  - the hub: {"streamId","type":"data","payload":{…}} (one per message), then
//    {"streamId","type":"end","statusCode":200} or statusCode >= 400 with "error":{"code":"unauthenticated",…};
//    an unknown procedure ends with 404 and no error.
//  - cancel: {"streamId","type":"cancel"}; {"type":"ping"} is answered with {"type":"pong"}; WebSocket pings too.
//  - Only proto3 JSON works (binary protobuf is fed to the hub's JSON codec and fails), and a call sends one request
//    message (every stream the extension uses is server-streaming). hubJson.ts converts both ways.
//  - The hub closes the WHOLE socket on a frame over 32 MiB or on invalid JSON: frames over MAX_FRAME_BYTES are
//    refused before they are sent, and every frame is built here.
//
// HubWsClient has GrpcClient's interface (request bytes in, reply bytes out) with the same GrpcError codes, so HubRpc
// and every caller work on it unchanged. When the socket drops, every call on it ends with UNAVAILABLE and the
// backend's stream loops reconnect as they do when the HTTP/2 connection drops; the next call dials again (spaced out
// after failed dials).
import { randomUUID } from 'node:crypto';
import type protobuf from 'protobufjs';
import WebSocket from 'ws';
import { GrpcError, type GrpcClientOptions } from './grpc';
import { hubJsonToProto, protoToHubJson } from './hubJson';
import { loadRoot } from './proto';

const SERVICE = 'exa.language_server_pb.LanguageServerService';
/** Requests above this are refused here (the hub closes the socket on 32 MiB). */
export const MAX_FRAME_BYTES = 15 * 1024 * 1024;
/** A long chat arrives as one frame (30 MB seen): the hub's replies are not limited here. */
const MAX_REPLY_BYTES = 512 * 1024 * 1024;
const DIAL_TIMEOUT_MS = 10_000;
const MAX_BACKOFF_MS = 5_000;

/** The hub's JSON error code ("unauthenticated", "invalid_argument", …), or else its HTTP status, as a gRPC code. */
export function statusOf(statusCode: number, code: string | null | undefined): number {
  if (code) {
    switch (code.trim().toLowerCase().replace(/-/g, '_')) {
      case 'canceled':
      case 'cancelled':
        return 1;
      case 'unknown':
        return 2;
      case 'invalid_argument':
        return 3;
      case 'deadline_exceeded':
        return 4;
      case 'not_found':
        return 5;
      case 'already_exists':
        return 6;
      case 'permission_denied':
        return 7;
      case 'resource_exhausted':
        return 8;
      case 'failed_precondition':
        return 9;
      case 'aborted':
        return 10;
      case 'out_of_range':
        return 11;
      case 'unimplemented':
        return 12;
      case 'internal':
        return 13;
      case 'unavailable':
        return 14;
      case 'data_loss':
        return 15;
      case 'unauthenticated':
        return 16;
    }
  }
  if (statusCode >= 200 && statusCode <= 299) return code ? 2 : 0;
  switch (statusCode) {
    case 400:
      return 13;
    case 401:
      return 16;
    case 403:
      return 7;
    case 404:
    case 501:
      return 12; // the hub's answer for a procedure it doesn't have
    case 408:
      return 4;
    case 429:
    case 502:
    case 503:
    case 504:
      return 14;
    default:
      return 2;
  }
}

/** "http://127.0.0.1:1245" → "ws://127.0.0.1:1245/connect-websocket" ("https" → "wss"). */
export function socketUrlOf(hubHttpUrl: string): string {
  const base = hubHttpUrl.replace(/\/+$/, '');
  const ws = /^https:\/\//i.test(base) ? 'wss://' + base.slice(8) : /^http:\/\//i.test(base) ? 'ws://' + base.slice(7) : 'ws://' + base;
  return `${ws}/connect-websocket`;
}

/** One call on the socket. */
export interface CallSink {
  /** A reply message, as the hub's JSON (parsed). */
  onData(payload: unknown): void;
  onEnd(statusCode: number, errorCode: string | null, errorMessage: string | null): void;
  onClosed(error: GrpcError): void;
}

export class Connection {
  open = false;
  closed = false;
  /** Replaced (the client was closed, or the hub restarted): it closes once its last call ends. */
  retired = false;
  readonly calls = new Map<string, CallSink>();
  constructor(readonly ws: WebSocket) {}
  send(text: string): boolean {
    if (this.ws.readyState !== WebSocket.OPEN) return false;
    this.ws.send(text);
    return true;
  }
}

const quote = (s: string) => JSON.stringify(s);

export class HubSocket {
  url: string;
  private current: Connection | null = null;
  private dialing: Promise<Connection> | null = null;
  /** Counts close(): a dial that ends after one is handed to its waiting calls, then retired. */
  private generation = 0;
  private dialFailures = 0;
  private lastDialFailureAt = 0;

  constructor(
    hubHttpUrl: string,
    private log: (line: string) => void = () => undefined,
  ) {
    this.url = socketUrlOf(hubHttpUrl);
  }

  /** The open socket, or a new one (shared by every call waiting at the same time). */
  connection(): Promise<Connection> {
    const c = this.current;
    if (c && c.open && !c.closed && !c.retired) return Promise.resolve(c);
    if (this.dialing) return this.dialing;
    const wait = this.dialFailures > 0 ? Math.max(0, this.lastDialFailureAt + Math.min(MAX_BACKOFF_MS, 250 << Math.min(this.dialFailures - 1, 5)) - Date.now()) : 0;
    const gen = this.generation;
    const dial = new Promise<Connection>((resolve, reject) => {
      setTimeout(() => this.dial(gen, resolve, reject), wait);
    });
    this.dialing = dial;
    const clear = () => {
      if (this.dialing === dial) this.dialing = null;
    };
    dial.then(clear, clear);
    return dial;
  }

  private dial(gen: number, resolve: (c: Connection) => void, reject: (e: Error) => void) {
    const url = this.url;
    let ws: WebSocket;
    try {
      ws = new WebSocket(url, { perMessageDeflate: false, maxPayload: MAX_REPLY_BYTES, handshakeTimeout: DIAL_TIMEOUT_MS, headers: { 'User-Agent': 'antiGem-VSCode' } });
    } catch (e) {
      this.dialFailed();
      reject(new GrpcError(14, `could not connect to the hub's WebSocket (${url}): ${e instanceof Error ? e.message : String(e)}`));
      return;
    }
    const conn = new Connection(ws);
    let settled = false;
    const failed = (why: string) => {
      if (settled) return;
      settled = true;
      this.dialFailed();
      this.log(`[agy] could not open the hub WebSocket ${url}: ${why}`);
      reject(new GrpcError(14, `could not connect to the hub's WebSocket (${url}): ${why}`));
    };
    ws.on('open', () => {
      settled = true;
      conn.open = true;
      this.dialFailures = 0;
      // closed in the meantime: the calls that waited for it still use it, new ones dial again
      if (gen !== this.generation) conn.retired = true;
      else this.current = conn;
      this.log(`[agy] hub WebSocket connected (${url})`);
      resolve(conn);
      // a retired socket nobody started a call on (they start right after the resolve) is not kept open
      setTimeout(() => this.callEnded(conn), 0);
    });
    ws.on('message', (data: WebSocket.RawData) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.isBuffer(data) ? data : Buffer.from(data);
      this.dispatch(conn, buf.toString('utf8'));
    });
    ws.on('error', (e: Error) => {
      failed(e.message);
      this.closed(conn, e.message);
    });
    ws.on('close', (code: number, reason: Buffer) => {
      const why = `closed (${reason.length ? `${code} ${reason.toString()}` : code})`;
      failed(why);
      this.closed(conn, why);
    });
  }

  private dialFailed() {
    this.dialFailures++;
    this.lastDialFailureAt = Date.now();
  }

  private closed(conn: Connection, reason: string) {
    if (conn.closed) return;
    conn.closed = true;
    conn.open = false;
    if (this.current === conn) this.current = null;
    if (conn.calls.size) this.log(`[agy] hub WebSocket closed with ${conn.calls.size} calls open: ${reason}`);
    const error = new GrpcError(14, `WebSocket to the hub closed: ${reason}`);
    const sinks = [...conn.calls.values()];
    conn.calls.clear();
    for (const s of sinks) {
      try {
        s.onClosed(error);
      } catch {
        /* the call's own problem */
      }
    }
  }

  /** Reads a frame and hands it to its call. */
  private dispatch(conn: Connection, text: string) {
    let f: { streamId?: unknown; type?: unknown; payload?: unknown; statusCode?: unknown; error?: { code?: unknown; message?: unknown } | null };
    try {
      f = JSON.parse(text);
    } catch (e) {
      this.log(`[agy] unreadable hub WebSocket frame (${text.length} chars): ${e instanceof Error ? e.message : e}`);
      const id = /"streamId"\s*:\s*"([^"]+)"/.exec(text.slice(0, 300))?.[1];
      const sink = id ? conn.calls.get(id) : undefined;
      if (id && sink) {
        conn.calls.delete(id);
        sink.onEnd(500, 'internal', `unreadable reply from the hub: ${e instanceof Error ? e.message : e}`);
        this.callEnded(conn);
      }
      return;
    }
    if (f?.type === 'ping') {
      conn.send('{"type":"pong"}');
      return;
    }
    const id = typeof f?.streamId === 'string' ? f.streamId : null;
    const sink = id ? conn.calls.get(id) : undefined;
    if (!id || !sink) return;
    if (f.type === 'data') sink.onData(f.payload ?? {});
    else if (f.type === 'end') {
      conn.calls.delete(id);
      const err = f.error && typeof f.error === 'object' ? f.error : null;
      sink.onEnd(Number(f.statusCode) || 0, typeof err?.code === 'string' ? err.code : null, typeof err?.message === 'string' ? err.message : null);
      this.callEnded(conn);
    }
  }

  /** The start frame of a call: [payloadJson] is the request as proto3 JSON, [headers] the call's metadata (the CSRF one). */
  startFrame(id: string, procedure: string, stream: boolean, payloadJson: string, headers: Record<string, string>, timeoutMs: number | null): string {
    const h: Record<string, string[]> = { 'Content-Type': [stream ? 'application/connect+json' : 'application/json'] };
    if (timeoutMs != null) h['Connect-Timeout-Ms'] = [String(Math.min(Math.max(1, Math.round(timeoutMs)), 9_999_999_999))];
    for (const [k, v] of Object.entries(headers)) if (!(k in h)) h[k] = [v];
    return `{"streamId":${quote(id)},"type":"start","procedure":${quote(procedure)},"stream":${stream},"headers":${JSON.stringify(h)},"payload":${payloadJson}}`;
  }

  /** Sends a call's start frame; the error (nothing sent) when it is too big for the socket or the socket is gone. */
  start(conn: Connection, id: string, sink: CallSink, frame: string): GrpcError | null {
    const size = Buffer.byteLength(frame, 'utf8');
    if (size > MAX_FRAME_BYTES) return new GrpcError(8, `request too large for the hub's WebSocket (${Math.round(size / 1024 / 1024)} MB)`);
    conn.calls.set(id, sink);
    if (conn.send(frame)) return null;
    conn.calls.delete(id);
    return new GrpcError(14, 'WebSocket to the hub closed before the call was sent');
  }

  /** Tells the hub to stop a call (its replies are not wanted any more). */
  cancel(conn: Connection, id: string) {
    if (!conn.calls.delete(id)) return;
    conn.send(`{"streamId":${quote(id)},"type":"cancel"}`);
    this.callEnded(conn);
  }

  /** A call left the socket: a retired one closes with its last call. */
  private callEnded(conn: Connection) {
    if (conn.retired && conn.calls.size === 0 && !conn.closed) conn.ws.close(1000);
  }

  /**
   * New calls go to a new socket; calls running on the current one go on until they end (like closing an HTTP/2
   * session), then it closes.
   */
  close() {
    this.generation++;
    this.dialing = null;
    const c = this.current;
    this.current = null;
    if (!c) return;
    c.retired = true;
    if (c.calls.size === 0 && !c.closed) c.ws.close(1000);
  }
}

/** A failure before the call reached the hub, as the GrpcError the callers expect. */
function asGrpc(e: unknown): GrpcError {
  if (e instanceof GrpcError) return e;
  return new GrpcError(14, e instanceof Error ? e.message : String(e));
}

/** A reply as bytes (protobufjs's writer already gives a Buffer in Node: no copy then). */
function replyBytes(type: protobuf.Type, payload: unknown): Buffer {
  const b = hubJsonToProto(type, payload);
  return Buffer.isBuffer(b) ? b : Buffer.from(b.buffer, b.byteOffset, b.byteLength);
}

/** GrpcClient's interface over the hub's WebSocket (requests and replies are converted with hubJson.ts). */
export class HubWsClient {
  private socket: HubSocket;
  private methods = new Map<string, { req: protobuf.Type; res: protobuf.Type }>();

  constructor(
    private opts: GrpcClientOptions,
    log?: (line: string) => void,
  ) {
    this.socket = new HubSocket(opts.baseUrl, log);
  }

  setBaseUrl(url: string) {
    if (url === this.opts.baseUrl) return;
    this.opts.baseUrl = url;
    this.socket.close();
    this.socket.url = socketUrlOf(url);
  }

  close() {
    this.socket.close();
  }

  /** The request and reply types of "/exa.language_server_pb.LanguageServerService/Name". */
  private types(path: string): { req: protobuf.Type; res: protobuf.Type } {
    let t = this.methods.get(path);
    if (t) return t;
    const name = path.slice(path.lastIndexOf('/') + 1);
    const m = path === `/${SERVICE}/${name}` ? loadRoot().lookupService(SERVICE).methods[name] : undefined;
    if (!m) throw new GrpcError(12, `unknown hub method ${path}`);
    m.resolve();
    t = { req: m.resolvedRequestType!, res: m.resolvedResponseType! };
    this.methods.set(path, t);
    return t;
  }

  /** Unary call: request bytes in, response bytes out. */
  unary(path: string, request: Uint8Array, timeoutMs = 60_000): Promise<Buffer> {
    return new Promise<Buffer>((resolve, reject) => {
      let types: { req: protobuf.Type; res: protobuf.Type };
      let payload: string;
      try {
        types = this.types(path);
        payload = protoToHubJson(types.req, request);
      } catch (e) {
        reject(e);
        return;
      }
      let done = false;
      let conn: Connection | null = null;
      const id = randomUUID();
      const finish = (err: unknown, value?: Buffer) => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        if (err) reject(err);
        else resolve(value!);
      };
      const timer = setTimeout(() => {
        // like the web UI: the hub is told to stop the call
        if (conn) this.socket.cancel(conn, id);
        finish(new GrpcError(4, `deadline exceeded: ${path}`));
      }, timeoutMs);
      this.socket.connection().then(
        (c) => {
          if (done) return;
          conn = c;
          let reply: Buffer | null = null;
          let bad: unknown = null;
          const err = this.socket.start(
            c,
            id,
            {
              onData: (p) => {
                try {
                  reply = replyBytes(types.res, p);
                } catch (e) {
                  bad = e;
                }
              },
              onEnd: (statusCode, code, message) => {
                const status = statusOf(statusCode, code);
                if (status !== 0) finish(new GrpcError(status, message || `HTTP ${statusCode}`));
                else if (bad) finish(new GrpcError(13, `unreadable reply from the hub: ${bad instanceof Error ? bad.message : bad}`));
                // no data frame = the default message (the hub sends {} for an empty reply)
                else finish(null, reply ?? Buffer.alloc(0));
              },
              onClosed: (e) => finish(e),
            },
            this.socket.startFrame(id, path, false, payload, this.opts.headers(), timeoutMs),
          );
          if (err) finish(err);
        },
        (e) => finish(asGrpc(e)),
      );
    });
  }

  /**
   * Server-streaming call. Resolves when the hub ends the stream cleanly; rejects with GrpcError otherwise.
   * Abort `signal` to cancel (resolves quietly).
   */
  serverStream(path: string, request: Uint8Array, onMessage: (msg: Buffer) => void, signal?: AbortSignal): Promise<void> {
    return new Promise<void>((resolve, reject) => {
      if (signal?.aborted) {
        resolve();
        return;
      }
      let types: { req: protobuf.Type; res: protobuf.Type };
      let payload: string;
      try {
        types = this.types(path);
        payload = protoToHubJson(types.req, request);
      } catch (e) {
        reject(e);
        return;
      }
      let done = false;
      let conn: Connection | null = null;
      const id = randomUUID();
      const onAbort = () => {
        if (conn) this.socket.cancel(conn, id);
        finish(null);
      };
      const finish = (err: unknown) => {
        if (done) return;
        done = true;
        signal?.removeEventListener('abort', onAbort);
        if (err && !signal?.aborted) reject(err);
        else resolve();
      };
      signal?.addEventListener('abort', onAbort, { once: true });
      this.socket.connection().then(
        (c) => {
          if (done) return;
          conn = c;
          const err = this.socket.start(
            c,
            id,
            {
              onData: (p) => {
                if (done) return;
                let buf: Buffer;
                try {
                  buf = replyBytes(types.res, p);
                } catch (e) {
                  this.socket.cancel(c, id);
                  finish(new GrpcError(13, `unreadable reply from the hub: ${e instanceof Error ? e.message : e}`));
                  return;
                }
                try {
                  onMessage(buf);
                } catch (e) {
                  this.socket.cancel(c, id);
                  finish(e);
                }
              },
              onEnd: (statusCode, code, message) => {
                const status = statusOf(statusCode, code);
                finish(status === 0 ? null : new GrpcError(status, message || `HTTP ${statusCode}`));
              },
              onClosed: (e) => finish(e),
            },
            this.socket.startFrame(id, path, true, payload, this.opts.headers(), null),
          );
          if (err) finish(err);
        },
        (e) => finish(asGrpc(e)),
      );
    });
  }

  /** The socket itself (tests: raw JSON calls next to the converted ones). */
  get hubSocket(): HubSocket {
    return this.socket;
  }
}
