// Live, read-only dual run of the hub WebSocket transport (src/core/agy/hubSocket.ts + hubJson.ts): the same calls
// over gRPC and over the hub's WebSocket must give the same answers (the app did the same check: 21/21 same).
//  1. unary reads (account, models, MCP, skills, plugins, projects, two chats' steps) and the first frame of every
//     stream the backend uses (summaries, user settings, projects, two chats' state) — decoded and compared;
//  2. nothing lost for a write: the hub's own JSON of the settings / projects / summaries goes back unchanged from the
//     bytes the WebSocket made (what writeUser / writeProject / archive would send);
//  3. errors: a wrong CSRF token is an auth error on both, a chat the hub can't open is the same code on both, an unknown
//     procedure fails on both;
//  4. the backend end to end on each transport (models, chats, a chat's messages, the settings pages), and the
//     switch's Reconnect;
//  5. (information) the hub web UI's own descriptors against this proto copy: renamed fields, fields it lacks.
// Nothing is sent to a model and nothing is written (settings / projects writes are only built and compared); with
// --send, ONE short new chat in a /tmp folder goes over the WebSocket (StartCascade, SendUserCascadeMessage, the live
// stream) and is deleted again.
// Runs on the TEST ports only (never the user's bridge on 1244, whose restart would cut their own chats):
//   npx esbuild dev/test-agy-ws-live.ts --bundle --platform=node --format=cjs --outfile=dist/test-agy-ws-live.js
//   ANTIGEM_BRIDGE_PORT=1254 ANTIGEM_HUB_PORT=1255 ANTIGEM_MCP_PORT=1256 node dist/test-agy-ws-live.js [--send]
// (save and restore ~/.antigem_bridge/launched-binary.json around it)
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import protobuf from 'protobufjs';
import { BridgeManager } from '../src/core/bridge/BridgeManager';
import { AgyBackend } from '../src/core/agy/AgyBackend';
import { GrpcClient, GrpcError } from '../src/core/agy/grpc';
import { anyTypeOf, jsonNameOf, protoToHubJson, hubJsonToProto, schemaOf } from '../src/core/agy/hubJson';
import { HubWsClient, statusOf } from '../src/core/agy/hubSocket';
import { groupedModels } from '../src/core/agy/modelGroups';
import { HubRpc, decodeAs, encodeAs, loadRoot } from '../src/core/agy/proto';
import type { ChatState, KeyValueStore } from '../src/core/types';

const ROOT = path.resolve(__dirname, '..');
const WS_DIR = path.join(os.tmpdir(), 'antigem-test-ws');
const port = Number(process.env.ANTIGEM_BRIDGE_PORT);
const hubPort = Number(process.env.ANTIGEM_HUB_PORT);
const SERVICE = '/exa.language_server_pb.LanguageServerService/';
const t0 = Date.now();
const log = (l: string) => console.log(`${((Date.now() - t0) / 1000).toFixed(1).padStart(6)}s ${l}`);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const SEND = process.argv.includes('--send');

let failures = 0;
let passes = 0;
const check = (ok: boolean, what: string) => {
  if (ok) passes++;
  else failures++;
  log(`${ok ? 'PASS' : 'FAIL'} ${what}`);
};
async function until(fn: () => boolean | Promise<boolean>, ms: number) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (await fn()) return true;
    await sleep(250);
  }
  return false;
}

/** Up to `max` paths where a and b differ. */
function diffs(a: unknown, b: unknown, at = '$', out: string[] = [], max = 6): string[] {
  if (out.length >= max) return out;
  if (a === b || (Number.isNaN(a) && Number.isNaN(b))) return out;
  if (typeof a !== typeof b || a === null || b === null || typeof a !== 'object') {
    out.push(`${at}: ${JSON.stringify(a)?.slice(0, 80)} ≠ ${JSON.stringify(b)?.slice(0, 80)}`);
    return out;
  }
  if (Array.isArray(a) !== Array.isArray(b)) {
    out.push(`${at}: array vs object`);
    return out;
  }
  const keys = new Set([...Object.keys(a as object), ...Object.keys(b as object)]);
  for (const k of keys) diffs((a as any)[k], (b as any)[k], `${at}.${k}`, out, max);
  return out;
}
const size = (b: Uint8Array) => `${(b.length / 1024).toFixed(0)} KB`;

/** The first message of a stream (raw bytes), then the stream is cancelled. */
async function firstFrame(rpc: HubRpc, name: string, req: object, ms = 20_000): Promise<Buffer> {
  const ac = new AbortController();
  let got: Buffer | null = null;
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    await rpc.streamRaw(
      name,
      req,
      (b) => {
        if (got) return;
        got = b;
        ac.abort();
      },
      ac.signal,
    );
  } finally {
    clearTimeout(timer);
  }
  if (!got) throw new Error(`${name}: no frame in ${ms} ms`);
  return got;
}

/** The hub's own JSON for a call (the WebSocket's raw first data frame). */
async function hubJson(ws: HubWsClient, csrf: string, name: string, stream: boolean, payload: object): Promise<unknown> {
  const sock = ws.hubSocket;
  const conn = await sock.connection();
  const id = randomUUID();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name}: no reply`)), 20_000);
    const err = sock.start(
      conn,
      id,
      {
        onData: (p) => {
          clearTimeout(timer);
          if (stream) sock.cancel(conn, id);
          resolve(p);
        },
        onEnd: (code, ec, em) => {
          clearTimeout(timer);
          reject(new Error(`${name}: ended ${code} ${ec ?? ''} ${em ?? ''}`));
        },
        onClosed: (e) => reject(e),
      },
      sock.startFrame(id, SERVICE + name, stream, JSON.stringify(payload), { 'x-codeium-csrf-token': csrf }, stream ? null : 20_000),
    );
    if (err) reject(err);
  });
}

/** The reply type of a method. */
function replyType(name: string): protobuf.Type {
  const m = loadRoot().lookupService('exa.language_server_pb.LanguageServerService').methods[name];
  m.resolve();
  return m.resolvedResponseType!;
}

/** Shut down when the test fails half way. */
let liveBridge: BridgeManager | null = null;

async function main() {
  if (!port || !hubPort || port === 1244 || hubPort === 1245) throw new Error('set ANTIGEM_BRIDGE_PORT / ANTIGEM_HUB_PORT to test ports (e.g. 1254 / 1255)');
  fs.mkdirSync(WS_DIR, { recursive: true });
  const bridge = new BridgeManager({
    binPath: path.join(ROOT, 'bin', 'antigem-bridge-linux-x64'),
    port,
    hubPort,
    workspaceDir: WS_DIR,
    logFile: path.join(os.homedir(), '.antigem-vscode-dev', 'bridge.log'),
    agyDataDir: () => 'antigravity-ide',
    log: () => undefined,
  });
  liveBridge = bridge;
  await bridge.ensureRunning();
  let csrf = '';
  check(
    await until(async () => {
      const hs = await bridge.hubStatus().catch(() => null);
      if (hs?.status === 'online' && hs.csrfToken) csrf = hs.csrfToken;
      return !!csrf;
    }, 90_000),
    'test hub online',
  );
  const headers = () => ({ 'x-codeium-csrf-token': csrf });
  const grpc = new GrpcClient({ baseUrl: bridge.hubUrl, headers });
  const ws = new HubWsClient({ baseUrl: bridge.hubUrl, headers }, log);
  const rg = new HubRpc(grpc);
  const rw = new HubRpc(ws);

  // ---------------------------------------------------------------- 1. the same reads on both
  // the one difference JSON can't avoid: an Any of a type this proto doesn't have arrives as JSON only (kept for writes),
  // so its binary value is missing; nothing in the extension reads those
  const unknownAnys = new Map<string, number>();
  const dropUnknownAnys = (o: any, count: boolean): any => {
    if (Array.isArray(o)) return o.map((x) => dropUnknownAnys(x, count));
    if (!o || typeof o !== 'object') return o;
    const out: any = {};
    for (const [k, v] of Object.entries(o)) out[k] = dropUnknownAnys(v, count);
    if (typeof o.type_url === 'string' && !anyTypeOf(loadRoot(), o.type_url)) {
      delete out.value;
      if (count) unknownAnys.set(o.type_url, (unknownAnys.get(o.type_url) ?? 0) + 1);
    }
    return out;
  };
  const same = async (what: string, name: string, typeName: string, a: Buffer, b: Buffer, extra?: (a: Buffer, b: Buffer) => string[]) => {
    const d = diffs(dropUnknownAnys(decodeAs(typeName, a), true), dropUnknownAnys(decodeAs(typeName, b), false));
    if (extra) d.push(...extra(a, b));
    check(d.length === 0, `${what}: same over gRPC (${size(a)}) and WebSocket (${size(b)})${d.length ? `\n         ${d.join('\n         ')}` : ''}`);
  };
  const unary = async (name: string, req: object, extra?: (a: Buffer, b: Buffer) => string[], label = name) => {
    const m = loadRoot().lookupService('exa.language_server_pb.LanguageServerService').methods[name];
    m.resolve();
    const bytes = encodeAs(m.resolvedRequestType!.name, req);
    try {
      const [a, b] = await Promise.all([rg.callRaw(name, bytes, 30_000), rw.callRaw(name, bytes, 30_000)]);
      await same(label, name, m.resolvedResponseType!.name, a, b, extra);
    } catch (e) {
      check(false, `${label}: ${e instanceof Error ? e.message : e}`);
    }
  };
  const stream = async (name: string, req: () => object, typeName: string, label = name) => {
    try {
      const [a, b] = await Promise.all([firstFrame(rg, name, req()), firstFrame(rw, name, req())]);
      await same(`${label} (first frame)`, name, typeName, a, b);
      return [a, b] as const;
    } catch (e) {
      check(false, `${label}: ${e instanceof Error ? e.message : e}`);
      return null;
    }
  };

  await unary('GetAuthStatus', {});
  await unary('GetUserStatus', { metadata: {} });
  await unary('GetAvailableModels', { force_refresh: false }, (a, b) => {
    // Go writes map entries in a random order (gRPC against gRPC differs the same way)
    const byKey = (x: { key: string }, y: { key: string }) => x.key.localeCompare(y.key);
    const ga = groupedModels(a).sort(byKey);
    const gb = groupedModels(b).sort(byKey);
    log(`   ${ga.length} thinking-level families over gRPC, ${gb.length} over the WebSocket`);
    return diffs(ga, gb, '$groupedModels');
  });
  await unary('GetMcpServerStates', {});
  await unary('GetAllSkills', { workspace_uris: [] });
  await unary('GetAllPlugins', {});
  await unary('GetBuildWithGooglePlugins', {});

  // the chat list comes in several frames, each a random part of a Go map: compare the merged list
  const allSummaries = async (rpc: HubRpc) => {
    const ac = new AbortController();
    const merged: Record<string, unknown> = {};
    let frames = 0;
    let quiet: NodeJS.Timeout = setTimeout(() => ac.abort(), 5000);
    const stop = setTimeout(() => ac.abort(), 15_000);
    await rpc
      .streamRaw(
        'JetboxSubscribeToSummaries',
        {},
        (b) => {
          frames++;
          Object.assign(merged, decodeAs('JetboxSubscribeToSummariesResponse', b).updates ?? {});
          clearTimeout(quiet);
          quiet = setTimeout(() => ac.abort(), 1500);
        },
        ac.signal,
      )
      .finally(() => {
        clearTimeout(quiet);
        clearTimeout(stop);
      });
    return { merged, frames };
  };
  const [sg, sw] = await Promise.all([allSummaries(rg), allSummaries(rw)]);
  {
    const d = diffs(sg.merged, sw.merged);
    check(
      d.length === 0 && Object.keys(sg.merged).length > 0,
      `JetboxSubscribeToSummaries: the same ${Object.keys(sg.merged).length} chats over gRPC (${sg.frames} frames) and WebSocket (${sw.frames} frames)${d.length ? `\n         ${d.join('\n         ')}` : ''}`,
    );
  }
  await stream('JetboxSubscribeToState', () => ({}), 'JetboxSubscribeToStateResponse');
  const projects = await stream('ProjectUpdatesStream', () => ({}), 'ProjectUpdatesStreamResponse');
  const ids: string[] = projects ? (decodeAs('ProjectUpdatesStreamResponse', projects[0]).project_list?.project_ids ?? []) : [];
  if (ids.length) await unary('ReadProjects', { ids });

  // the newest chat stored in this hub's folder and the longest of the recent ones: their steps and their live state
  // (the list also has chats the hub can't open: one of them checks that NOT_FOUND is the same code on both)
  const updates = sg.merged as Record<string, any>;
  const recent = Object.entries(updates)
    .filter(([, s]) => (s?.step_count ?? 0) > 0)
    .sort(([, a], [, b]) => Number(b?.last_modified_time?.seconds ?? 0) - Number(a?.last_modified_time?.seconds ?? 0))
    .slice(0, 15);
  let notStored: string | null = null;
  const probed = new Map<string, boolean>();
  const isStored = async (id: string) => {
    if (!probed.has(id)) probed.set(id, await rg.call('GetCascadeTrajectorySteps', { cascade_id: id }, 20_000).then(() => true, () => false));
    if (!probed.get(id)) notStored ??= id;
    return probed.get(id)!;
  };
  const pick = async (list: [string, any][]) => {
    for (const [id] of list) if (await isStored(id)) return id;
    return null;
  };
  const newest = await pick(recent);
  const longest = await pick([...recent].sort(([, a], [, b]) => Number(b?.step_count ?? 0) - Number(a?.step_count ?? 0)));
  const chats = [...new Set([newest, longest].filter((x): x is string => !!x))];
  for (const [id] of recent) if (!notStored) await isStored(id);
  log(`${Object.keys(updates).length} chats listed; comparing ${chats.length ? chats.map((c) => `${c.slice(0, 8)} (${updates[c]?.step_count} steps)`).join(', ') : 'none (no stored chat)'}`);
  if (notStored) {
    const codeOf = (p: Promise<unknown>) => p.then(() => 0, (e) => (e instanceof GrpcError ? e.code : -1));
    const [a, b] = await Promise.all([codeOf(rg.call('GetCascadeTrajectorySteps', { cascade_id: notStored })), codeOf(rw.call('GetCascadeTrajectorySteps', { cascade_id: notStored }))]);
    check(a === b && a !== 0, `a listed chat the hub can't open: the same error code on both (gRPC ${a}, WebSocket ${b}; 5 = NOT_FOUND)`);
  }
  for (const id of chats) {
    await unary('GetCascadeTrajectorySteps', { cascade_id: id }, undefined, `GetCascadeTrajectorySteps ${id.slice(0, 8)}`);
    await stream(
      'StreamAgentStateUpdates',
      () => ({ conversation_id: id, subscriber_id: randomUUID(), trajectory_verbosity: 'CLIENTTRAJECTORYVERBOSITY_CLIENT_TRAJECTORY_VERBOSITY_PROD_UI' }),
      'StreamAgentStateUpdatesResponse',
      `StreamAgentStateUpdates ${id.slice(0, 8)}`,
    );
  }

  if (unknownAnys.size)
    log(`   (not compared: the binary value of ${[...unknownAnys.values()].reduce((a, b) => a + b, 0)} Any field(s) of types this proto lacks: ${[...unknownAnys.keys()].map((u) => u.slice(u.lastIndexOf('/') + 1)).join(', ')})`);

  // ---------------------------------------------------------------- 2. nothing lost for a write
  // what the hub sent, against what the extension would send back from the WebSocket's bytes (enums by the hub's names)
  const roundTrip = async (label: string, name: string, stream: boolean, req: object) => {
    try {
      const sent = await hubJson(ws, csrf, name, stream, req);
      const t = replyType(name);
      const back = JSON.parse(protoToHubJson(t, hubJsonToProto(t, sent), { enumNames: true }));
      const d = diffs(sent, back);
      check(d.length === 0, `${label}: the hub's JSON (${(JSON.stringify(sent).length / 1024).toFixed(0)} KB) goes back unchanged${d.length ? `\n         ${d.join('\n         ')}` : ''}`);
    } catch (e) {
      check(false, `${label}: ${e instanceof Error ? e.message : e}`);
    }
  };
  await roundTrip('user settings (JetboxSubscribeToState)', 'JetboxSubscribeToState', true, {});
  if (ids.length) await roundTrip('projects (ReadProjects)', 'ReadProjects', false, { ids });
  await roundTrip('chat annotations (JetboxSubscribeToSummaries)', 'JetboxSubscribeToSummaries', true, {});
  await roundTrip('models (GetAvailableModels)', 'GetAvailableModels', false, {});
  if (chats[0]) await roundTrip(`a chat's steps (GetCascadeTrajectorySteps ${chats[0].slice(0, 8)})`, 'GetCascadeTrajectorySteps', false, { cascadeId: chats[0] });

  // ---------------------------------------------------------------- 3. errors
  {
    const bad = () => ({ 'x-codeium-csrf-token': 'not-the-token' });
    const g = new HubRpc(new GrpcClient({ baseUrl: bridge.hubUrl, headers: bad }));
    const wsBad = new HubWsClient({ baseUrl: bridge.hubUrl, headers: bad });
    const w = new HubRpc(wsBad);
    const codeOf = (p: Promise<unknown>) => p.then(() => 0, (e) => (e instanceof GrpcError ? e.code : -1));
    const [cg, cw] = await Promise.all([codeOf(g.call('GetAuthStatus', {}, 10_000)), codeOf(w.call('GetAuthStatus', {}, 10_000))]);
    const isAuth = (c: number) => c === 16 || c === 7;
    check(isAuth(cg) && isAuth(cw), `a wrong CSRF token: an auth error on both (gRPC ${cg}, WebSocket ${cw})`);
    wsBad.close();
    const sock = ws.hubSocket;
    const conn = await sock.connection();
    const id = randomUUID();
    const end = await new Promise<{ code: number; ec: string | null }>((resolve) => {
      sock.start(conn, id, { onData: () => undefined, onEnd: (code, ec) => resolve({ code, ec }), onClosed: () => resolve({ code: -1, ec: null }) }, sock.startFrame(id, SERVICE + 'NoSuchProcedure', false, '{}', headers(), 5000));
    });
    const grpcUnknown = await grpc.unary(SERVICE + 'NoSuchProcedure', new Uint8Array(0), 5000).then(
      () => 0,
      (e) => (e instanceof GrpcError ? e.code : -1),
    );
    // gRPC gets a plain HTTP 404 without a grpc-status (14 here); the WebSocket's 404 is UNIMPLEMENTED (as in the app)
    check(statusOf(end.code, end.ec) === 12 && grpcUnknown !== 0, `an unknown procedure: WebSocket ends ${end.code}${end.ec ? ` ${end.ec}` : ''} → ${statusOf(end.code, end.ec)} (UNIMPLEMENTED), gRPC fails too (${grpcUnknown})`);
  }

  // ---------------------------------------------------------------- 4. the backend on each transport
  const runBackend = async (mode: 'http2' | 'websocket') => {
    const mem = new Map<string, unknown>([['agy.hubTransport', mode]]);
    const kv: KeyValueStore = { get: <T>(k: string) => mem.get(k) as T | undefined, set: (k, v) => void mem.set(k, v) };
    const lines: string[] = [];
    const backend = new AgyBackend(bridge, kv, (l) => lines.push(l), { openUrl: () => undefined, openFile: () => undefined });
    backend.start();
    const online = await until(() => backend.status().state === 'online', 60_000);
    await until(() => backend.models().models.length > 0, 30_000);
    await until(() => backend.conversations().length > 0, 30_000);
    const convs = backend.conversations().filter((c) => chats.includes(c.id));
    const messages: Record<string, number> = {};
    for (const c of convs) {
      let last: ChatState | null = null;
      const unsub = backend.subscribe(c.id, (s) => {
        last = s;
      });
      await until(() => !!last && !(last as ChatState).isLoading && (last as ChatState).messages.length > 0, 45_000);
      messages[c.id.slice(0, 8)] = (last as ChatState | null)?.messages.length ?? -1;
      unsub();
    }
    const perms = await backend.settings.page('agy.permissions');
    await until(() => backend.controls(null).some((x) => x.id === 'preset'), 15_000);
    const preset = backend.controls(null).find((x) => x.id === 'preset')?.value ?? null;
    const cli = await backend.settings.page('agy.cli');
    const result = {
      online,
      inUse: backend.hubTransportInUse(),
      models: backend.models().models.length,
      chats: backend.conversations().length,
      messages,
      permissionsPage: !!perms && !perms.error && perms.sections.length > 0,
      preset,
      switchShown: !!cli?.sections.some((s) => s.items.some((i) => i.id === 'agy.hubTransport')),
    };
    return { backend, kv, result, lines };
  };
  const g = await runBackend('http2');
  log(`backend over gRPC: ${JSON.stringify(g.result)}`);
  g.backend.dispose();
  const w = await runBackend('websocket');
  log(`backend over the WebSocket: ${JSON.stringify(w.result)}`);
  check(w.result.online && w.result.inUse === 'websocket' && w.lines.some((l) => l.includes('hub WebSocket connected')), 'backend online over the WebSocket');
  const { inUse: _a, ...gr } = g.result;
  const { inUse: _b, ...wr } = w.result;
  const bd = diffs(gr, wr);
  check(bd.length === 0, `backend: same models, chats, messages, settings pages on both${bd.length ? `\n         ${bd.join('\n         ')}` : ''}`);
  if (SEND && w.backend.settings.signedIn() === true) await sendOne(w.backend, w.kv);
  // the switch: saved to gRPC, Reconnect moves the running backend
  w.kv.set('agy.hubTransport', 'http2');
  const cliPending = await w.backend.settings.page('agy.cli');
  check(!!cliPending?.sections.some((s) => s.items.some((i) => i.id === 'agy.hubTransport.apply')), 'the switch offers Reconnect while the saved transport is not the one in use');
  const msg = await w.backend.settings.action('agy.cli', 'agy.hubTransport.apply');
  await sleep(1500);
  const after = await until(() => w.backend.status().state === 'online' && w.backend.conversations().length > 0, 30_000);
  const cliAfter = await w.backend.settings.page('agy.cli');
  check(
    after && w.backend.hubTransportInUse() === 'http2' && !cliAfter?.sections.some((s) => s.items.some((i) => i.id === 'agy.hubTransport.apply')),
    `Reconnect: "${msg}", now on ${w.backend.hubTransportInUse()} with ${w.backend.conversations().length} chats`,
  );
  w.backend.dispose();

  // ---------------------------------------------------------------- 5. (information) the hub's own schema
  await schemaReport(bridge.hubUrl).catch((e) => log(`schema check skipped: ${e instanceof Error ? e.message : e}`));

  ws.close();
  grpc.close();
  await bridge.shutdown();
  log(failures ? `${failures} FAILED, ${passes} passed` : `ALL ${passes} PASSED`);
  process.exit(failures ? 1 : 0);
}

/** --send: one short chat over the WebSocket, then deleted (the hub stays up a few seconds after, so no ghost row stays). */
async function sendOne(backend: AgyBackend, kv: KeyValueStore) {
  const ms = backend.models();
  const flash = ms.models.filter((m) => /flash/i.test(`${m.key} ${m.displayName}`)).sort((a, b) => (a.tier === 'Low' ? -1 : b.tier === 'Low' ? 1 : 0))[0] ?? ms.models[0];
  // "Ask first" for this chat's prompts (in memory here: the hub's setting is untouched)
  kv.set('agy.autoExecPolicy', 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF');
  const id = randomUUID();
  log(`send: new chat ${id.slice(0, 8)} in ${WS_DIR} with ${flash?.displayName}`);
  let last: ChatState | null = null;
  const unsub = backend.subscribe(id, (st) => {
    last = st;
  });
  const state = () => last as ChatState | null;
  try {
    await backend.send({ conversationId: id, isNew: true, text: 'Reply with exactly: OK', attachments: [], modelId: flash?.id ?? null, workspaceUri: `file://${WS_DIR}` });
    const streamed = await until(() => state()?.isStreaming === true || (state()?.messages.some((m) => m.role !== 'USER') ?? false), 30_000);
    const done = await until(() => !!state() && !state()!.isStreaming && state()!.messages.some((m) => m.role !== 'USER' && /OK/.test(m.content)), 120_000);
    const reply = state()?.messages.filter((m) => m.role !== 'USER').map((m) => m.content.trim()).join(' | ');
    check(streamed && done, `send over the WebSocket: the reply streamed in ("${reply?.slice(0, 60)}")`);
    check(backend.conversations().some((c) => c.id === id), 'the new chat is listed (summaries stream)');
  } finally {
    unsub();
    await backend.conversationAction(id, 'delete').catch((e) => log(`   (delete: ${e instanceof Error ? e.message : e})`));
  }
  const gone = await until(() => !backend.conversations().some((c) => c.id === id), 15_000);
  check(gone, 'the test chat is deleted again');
  // a hub stopped right after a delete leaves a ghost row: it stays up a little
  await sleep(5000);
}

/**
 * The hub web UI's embedded FileDescriptorProtos (base64 in its JS) against this proto copy, by message name: fields
 * whose name differs for the same number (need a RENAMED entry in hubJson.ts) and fields this copy doesn't have (kept).
 */
async function schemaReport(hubUrl: string) {
  const index = await (await fetch(hubUrl + '/', { signal: AbortSignal.timeout(8000) })).text();
  const scripts = [...index.matchAll(/<script[^>]+src="([^"]+\.js)"/g)].map((m) => new URL(m[1], hubUrl + '/').toString());
  if (!scripts.length) throw new Error(`no scripts in the hub's page (${index.length} chars)`);
  const descriptor = (await import('protobufjs/ext/descriptor')) as any;
  const FileDescriptorProto = descriptor.FileDescriptorProto as protobuf.Type;
  // flattened name ("JetboxState_UserSettings") → that message's fields, once per hub package that has the name
  const hubMessages = new Map<string, { name: string; number: number }[][]>();
  for (const src of scripts) {
    const js = await (await fetch(src, { signal: AbortSignal.timeout(15000) })).text();
    for (const m of js.matchAll(/"(C[A-Za-z0-9+/]{40,}={0,2})"/g)) {
      let fd: any;
      try {
        fd = FileDescriptorProto.toObject(FileDescriptorProto.decode(Buffer.from(m[1], 'base64')), { longs: Number, enums: String });
      } catch {
        continue;
      }
      if (!String(fd.name ?? '').endsWith('.proto')) continue;
      const walk = (msgs: any[], prefix: string[]) => {
        for (const d of msgs ?? []) {
          const names = [...prefix, d.name];
          const key = names.join('_');
          hubMessages.set(key, [...(hubMessages.get(key) ?? []), (d.field ?? []).map((f: any) => ({ name: f.name, number: f.number }))]);
          walk(d.nestedType, names);
        }
      };
      walk(fd.messageType, []);
    }
  }
  if (!hubMessages.size) throw new Error(`no descriptors found in ${scripts.length} script(s)`);
  const root = loadRoot();
  let matched = 0;
  const renamed: string[] = [];
  let missing = 0;
  let ambiguous = 0;
  for (const [name, versions] of hubMessages) {
    const t = root.lookup(`exa.language_server_pb.${name}`);
    if (!(t instanceof protobuf.Type)) continue;
    // the same name in several hub packages: the flattener renamed ours, the name says nothing
    if (versions.length > 1) {
      ambiguous++;
      continue;
    }
    const s = schemaOf(t);
    const fields = versions[0];
    const shared = fields.filter((f) => s.byTag.has(f.number));
    const agree = shared.filter((f) => s.byTag.get(f.number)!.acceptNames.includes(jsonNameOf(f.name)));
    // most shared numbers named alike, or it is another message of the same name
    if (shared.length && agree.length * 2 < shared.length) {
      ambiguous++;
      continue;
    }
    matched++;
    for (const f of fields) {
      const ours = s.byTag.get(f.number);
      if (!ours) missing++;
      else if (ours.jsonName !== jsonNameOf(f.name)) renamed.push(`${name}.${f.number}: ours ${ours.jsonName}, hub ${jsonNameOf(f.name)}`);
    }
  }
  log(`schema: ${hubMessages.size} hub message names, ${matched} matched to this proto (${ambiguous} names left out: in several hub packages or unlike ours); ${missing} hub fields this proto lacks (kept); ${renamed.length} renamed without a RENAMED entry`);
  for (const r of renamed.slice(0, 40)) log(`   renamed ${r}`);
}

main().catch(async (e) => {
  console.error(e);
  // the test bridge never stays behind
  await liveBridge?.shutdown().catch(() => undefined);
  process.exit(2);
});
