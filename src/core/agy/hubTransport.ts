// Which transport the extension uses to talk to the Antigravity hub (the app's hubws/HubTransport): gRPC over HTTP/2
// (the default, what it always used), or the hub's WebSocket (`/connect-websocket`, what the hub's own web UI uses
// since agy 1.5.19). Google may drop the HTTP gRPC routes one day; then the user turns the WebSocket on (Settings →
// Antigravity → Account & CLI → WebSocket connection). Nothing switches by itself, never on errors either.
//
// The choice is read when the backend's connection starts (the window starts, or the switch's Reconnect).
import { GrpcClient, type GrpcClientOptions } from './grpc';
import { HubWsClient } from './hubSocket';
import type { KeyValueStore } from '../types';

export type HubTransportMode = 'http2' | 'websocket';

/** The saved choice (globalState: every window, from its next connection). */
export const HUB_TRANSPORT_KEY = 'agy.hubTransport';

/** What HubRpc needs from a transport: GrpcClient's calls (request bytes in, reply bytes out). */
export interface HubCallClient {
  unary(path: string, request: Uint8Array, timeoutMs?: number): Promise<Buffer>;
  serverStream(path: string, request: Uint8Array, onMessage: (msg: Buffer) => void, signal?: AbortSignal): Promise<void>;
  setBaseUrl(url: string): void;
  close(): void;
}

/** The saved transport; anything else (nothing saved) is gRPC. */
export function savedHubTransport(store: KeyValueStore): HubTransportMode {
  return store.get<string>(HUB_TRANSPORT_KEY) === 'websocket' ? 'websocket' : 'http2';
}

export function hubClient(mode: HubTransportMode, opts: GrpcClientOptions, log?: (line: string) => void): HubCallClient {
  return mode === 'websocket' ? new HubWsClient(opts, log) : new GrpcClient(opts);
}
