// Offline test of the hub WebSocket's JSON codec (src/core/agy/hubJson.ts) and frames (hubSocket.ts): no hub, no
// bridge. A small proto in the hub's flattened package covers every scalar, the well-known types, maps and the
// flattener's enum prefixes; the real proto covers the renamed fields, grouped_models and a settings write (writeUser's
// byte patch) that must keep the keys this proto copy doesn't know.
//   npx esbuild dev/test-agy-ws.ts --bundle --platform=node --format=cjs --outfile=dist/test-agy-ws.js
//   node dist/test-agy-ws.js        (from the repo root: it reads proto/LanguageServerService.proto)
import assert from 'node:assert/strict';
import protobuf from 'protobufjs';
import { hubJsonToProto, KEPT_FIELD, parseDuration, parseTimestamp, protoToHubJson, formatDuration, formatTimestamp } from '../src/core/agy/hubJson';
import { HubSocket, statusOf, socketUrlOf } from '../src/core/agy/hubSocket';
import { groupedModels } from '../src/core/agy/modelGroups';
import { decodeAs, lengthDelimited, patchMessage, rawFields, type } from '../src/core/agy/proto';

let failures = 0;
let passed = 0;
function test(name: string, fn: () => void) {
  try {
    fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    failures++;
    console.log(`FAIL ${name}\n     ${e instanceof Error ? e.message.split('\n').join('\n     ') : e}`);
  }
}

const SYNTH = `
syntax = "proto3";
package exa.language_server_pb;
message Timestamp { int64 seconds = 1; int32 nanos = 2; }
message Duration { int64 seconds = 1; int32 nanos = 2; }
message Any { string type_url = 1; bytes value = 2; }
message Empty {}
enum NullValue { NULL_VALUE = 0; }
enum ModelTier { MODELTIER_MODEL_TIER_UNSPECIFIED = 0; MODELTIER_MODEL_TIER_FLASH_LITE = 2; MODELTIER_MODEL_TIER_FLASH = 3; }
enum Model { MODEL_UNSPECIFIED = 0; MODEL_MODEL_X = 7; MODEL_PLACEHOLDER_M26 = 26; }
message Struct { repeated Field fields = 1; }
message Field { string name = 1; Value value = 2; }
message Value { NullValue null_value = 1; double number_value = 2; string string_value = 3; bool bool_value = 4; Struct struct_value = 5; ListValue list_value = 6; }
message ListValue { repeated Value values = 1; }
message Inner { string name = 1; int32 n = 2; ModelTier tier = 3; }
message Outer_Nested { string text = 1; }
message All {
  double d = 1; float f = 2; int32 i32 = 3; uint32 u32 = 4; sint32 s32 = 5; fixed32 fx32 = 6; sfixed32 sfx32 = 7;
  int64 i64 = 8; uint64 u64 = 9; sint64 s64 = 10; fixed64 fx64 = 11; sfixed64 sfx64 = 12;
  bool b = 13; string s = 14; bytes by = 15;
  ModelTier tier = 16; Model model = 17; repeated ModelTier tiers = 18;
  Timestamp at = 19; Duration took = 20; Any any = 21; Empty nothing = 22;
  Inner inner = 23; repeated Inner inners = 24;
  map<string, Inner> by_name = 25; map<int32, string> by_int = 26; map<bool, ModelTier> by_bool = 27; map<int64, int64> by_long = 28;
  repeated int32 nums = 29; repeated sint64 snums = 30; repeated double ds = 31;
  Value value = 32; Struct st = 33;
}
`;
const synth = protobuf.parse(SYNTH, { keepCase: true }).root;
synth.resolveAll();
const All = synth.lookupType('exa.language_server_pb.All');
const asObj = (t: protobuf.Type, b: Uint8Array) => t.toObject(t.decode(b), { longs: String, enums: String, bytes: String, defaults: false, arrays: false, objects: false });
const toHub = (t: protobuf.Type, obj: object, enumNames = false) => JSON.parse(protoToHubJson(t, t.encode(t.fromObject(obj)).finish(), { enumNames }));
const fromHub = (t: protobuf.Type, json: unknown) => asObj(t, hubJsonToProto(t, json));
/** The kept keys of a message's bytes (the private field). */
const keptOf = (b: Uint8Array) => {
  const f = rawFields(b).find((x) => x.id === KEPT_FIELD);
  return f?.payload ? JSON.parse(Buffer.from(f.payload).toString('utf8')) : null;
};

const FULL = {
  d: 1.25,
  f: 0.1,
  i32: -5,
  u32: 4294967295,
  s32: -123456,
  fx32: 4000000000,
  sfx32: -7,
  i64: '-9223372036854775808',
  u64: '18446744073709551615',
  s64: '-4611686018427387904',
  fx64: '9007199254740993',
  sfx64: '-1',
  b: true,
  s: 'hé "quoted" \\ line\nnext ',
  by: Buffer.from([0, 1, 2, 250, 251, 252, 253, 254, 255]).toString('base64'),
  tier: 'MODELTIER_MODEL_TIER_FLASH',
  model: 'MODEL_MODEL_X',
  tiers: ['MODELTIER_MODEL_TIER_FLASH_LITE', 'MODELTIER_MODEL_TIER_FLASH'],
  at: { seconds: '1795431157', nanos: 696000000 },
  took: { seconds: '-1', nanos: -500000000 },
  any: { type_url: 'type.googleapis.com/exa.cortex_pb.Inner', value: Buffer.from(synth.lookupType('exa.language_server_pb.Inner').encode({ name: 'in any', n: 3 }).finish()).toString('base64') },
  nothing: {},
  inner: { name: 'x', n: 1, tier: 'MODELTIER_MODEL_TIER_FLASH_LITE' },
  inners: [{ name: 'a' }, { n: 2 }],
  by_name: { k: { name: 'v' } },
  by_int: { '-3': 'minus three', '7': 'seven' },
  by_bool: { true: 'MODELTIER_MODEL_TIER_FLASH' },
  by_long: { '-9000000000000': '9000000000001' },
  nums: [1, -2, 300000],
  snums: ['-1', '9223372036854775807'],
  ds: [0.5, -1e300],
  value: { struct_value: { fields: [{ name: 'k', value: { list_value: { values: [{ string_value: 's' }, { null_value: 'NULL_VALUE' }] } } }] } },
  st: { fields: [{ name: 'n', value: { number_value: 2 } }] },
};

// ------------------------------------------------------------------ scalars, enums, well-known types

test('request JSON: 64-bit as strings, bytes base64, enums as numbers, WKTs in their JSON forms', () => {
  const j = toHub(All, FULL);
  assert.equal(j.i64, '-9223372036854775808');
  assert.equal(j.u64, '18446744073709551615');
  assert.equal(j.s64, '-4611686018427387904');
  assert.equal(j.fx64, '9007199254740993');
  assert.equal(j.sfx64, '-1');
  assert.equal(j.u32, 4294967295);
  assert.equal(j.fx32, 4000000000);
  assert.equal(j.s32, -123456);
  assert.equal(j.f, 0.1, 'a float as its shortest text');
  assert.equal(j.by, FULL.by);
  assert.equal(j.s, FULL.s);
  assert.equal(j.tier, 3);
  assert.deepEqual(j.tiers, [2, 3], 'packed enums');
  assert.deepEqual(j.nums, [1, -2, 300000], 'packed ints');
  assert.deepEqual(j.snums, ['-1', '9223372036854775807']);
  assert.equal(j.at, '2026-11-23T10:52:37.696Z');
  assert.equal(j.took, '-1.500s', 'Go trims zeros in groups of three');
  assert.deepEqual(j.nothing, {});
  assert.deepEqual(j.any, { '@type': 'type.googleapis.com/exa.cortex_pb.Inner', name: 'in any', n: 3 });
  assert.deepEqual(j.byInt, { '-3': 'minus three', '7': 'seven' });
  assert.deepEqual(j.byBool, { true: 3 });
  assert.deepEqual(j.byLong, { '-9000000000000': '9000000000001' });
  assert.equal(j.value.structValue.fields[0].value.listValue.values[0].stringValue, 's', 'genai Struct / Value: plain message JSON');
  assert.ok('byName' in j && !('by_name' in j), 'camelCase JSON names');
});

test("enum names: the hub's (prefix stripped), ours and numbers are all read; enumNames writes the hub's", () => {
  const named = toHub(All, FULL, true);
  assert.equal(named.tier, 'MODEL_TIER_FLASH');
  assert.equal(named.model, 'MODEL_X', "a one-word enum's doubled prefix is the flattener's");
  assert.equal(toHub(All, { model: 'MODEL_PLACEHOLDER_M26' }, true).model, 'MODEL_PLACEHOLDER_M26', "a one-word enum's own prefix stays");
  assert.deepEqual(named.tiers, ['MODEL_TIER_FLASH_LITE', 'MODEL_TIER_FLASH']);
  for (const v of ['MODEL_TIER_FLASH', 'MODELTIER_MODEL_TIER_FLASH', 3, '3']) assert.equal(fromHub(All, { tier: v }).tier, 'MODELTIER_MODEL_TIER_FLASH', `tier ${JSON.stringify(v)}`);
  assert.equal(fromHub(All, { model: 'MODEL_X' }).model, 'MODEL_MODEL_X');
  assert.deepEqual(fromHub(All, { tiers: ['MODEL_TIER_FLASH', 'MODEL_TIER_NEWER', 2] }).tiers, ['MODELTIER_MODEL_TIER_FLASH', 'MODELTIER_MODEL_TIER_FLASH_LITE'], 'an unknown name in a list is left out');
});

test('round trip: message → request JSON → reply bytes → the same message', () => {
  const back = fromHub(All, toHub(All, FULL));
  assert.deepEqual(back, asObj(All, All.encode(All.fromObject(FULL)).finish()));
});

test("hub JSON variants: URL-safe base64, numbers for int64, exact floats as ints, NaN/Infinity, offsets, lenient lists", () => {
  const o = fromHub(All, {
    by: Buffer.from([250, 251, 252, 253, 254, 255]).toString('base64url'),
    i64: 42,
    u64: '1e3',
    i32: '1e3',
    d: 'NaN',
    f: '-Infinity',
    at: '2026-11-29T18:37:37.123456+05:45',
    took: '-0.000001s',
    nums: 7,
    b: 'true',
  });
  assert.equal(Buffer.from(o.by, 'base64').toString('hex'), 'fafbfcfdfeff');
  assert.equal(o.i64, '42');
  assert.equal(o.u64, '1000');
  assert.equal(o.i32, 1000);
  assert.ok(Number.isNaN(o.d));
  assert.equal(o.f, -Infinity);
  assert.deepEqual(o.at, { seconds: '1795956757', nanos: 123456000 });
  assert.deepEqual(o.took, { nanos: -1000 });
  assert.deepEqual(o.nums, [7]);
  assert.equal(o.b, true);
  assert.equal(toHub(All, { d: NaN, f: Infinity }).d, 'NaN');
});

test('Timestamp / Duration text as Go writes it (0, 3, 6 or 9 digits)', () => {
  assert.equal(formatTimestamp(1795431157, 0), '2026-11-23T10:52:37Z');
  assert.equal(formatTimestamp(1795431157, 696495136), '2026-11-23T10:52:37.696495136Z');
  assert.equal(formatTimestamp(1795431157, 1000), '2026-11-23T10:52:37.000001Z');
  assert.deepEqual(parseTimestamp('2026-11-23T10:52:37.696495136Z'), [1795431157, 696495136]);
  assert.equal(formatDuration(3, 0), '3s');
  assert.equal(formatDuration(0, -1000), '-0.000001s');
  assert.deepEqual(parseDuration('1.5s'), [1, 500000000]);
});

test("NullValue: JSON null is a set field (0); Empty and Any of a well-known type", () => {
  const o = fromHub(All, { value: { nullValue: null }, nothing: {}, any: { '@type': 'type.googleapis.com/google.protobuf.Duration', value: '2.5s' } });
  // a set field 0 in the bytes (protobufjs doesn't show explicit proto3 defaults, over gRPC either)
  const valueBytes = rawFields(hubJsonToProto(All, { value: { nullValue: null } })).find((f) => f.id === 32)!.payload!;
  assert.equal(Buffer.from(valueBytes).toString('hex'), '0800');
  assert.deepEqual(o.nothing, {});
  assert.equal(o.any.type_url, 'type.googleapis.com/google.protobuf.Duration');
  // the bytes as they are (a raw byte patch sends them back): the set field goes back as null
  const back = JSON.parse(protoToHubJson(All, hubJsonToProto(All, { value: { nullValue: null }, any: { '@type': 'type.googleapis.com/google.protobuf.Duration', value: '2.5s' } })));
  assert.deepEqual(back.any, { '@type': 'type.googleapis.com/google.protobuf.Duration', value: '2.500s' });
  assert.deepEqual(back.value, { nullValue: null });
});

test("Any of a nested type (flattened name) and of a type this proto doesn't have (kept whole)", () => {
  const o = fromHub(All, { any: { '@type': 'type.googleapis.com/exa.foo_pb.Outer.Nested', text: 'nested', extra: [1] } });
  const inner = synth.lookupType('exa.language_server_pb.Outer_Nested');
  assert.equal((inner.decode(Buffer.from(o.any.value, 'base64')) as any).text, 'nested');
  assert.deepEqual(toHub(All, o).any, { '@type': 'type.googleapis.com/exa.foo_pb.Outer.Nested', text: 'nested', extra: [1] });
  const unknown = { '@type': 'type.googleapis.com/exa.new_pb.Thing', a: { b: [1, 'x', null] }, c: '12345678901234567890' };
  const bytes = hubJsonToProto(All, { any: unknown });
  assert.deepEqual(JSON.parse(protoToHubJson(All, bytes)).any, unknown);
});

test('maps: string / int / bool / int64 keys, missing values, an unknown enum value is left out', () => {
  const o = fromHub(All, { byName: { a: { name: 'A' }, b: {} }, byInt: { '-1': 'm' }, byBool: { false: 'MODEL_TIER_FLASH', true: 'MODEL_TIER_NEWER' }, byLong: { '12345678901234': '-5' } });
  assert.deepEqual(o.by_name, { a: { name: 'A' }, b: {} });
  assert.deepEqual(o.by_int, { '-1': 'm' });
  assert.deepEqual(o.by_bool, { false: 'MODELTIER_MODEL_TIER_FLASH' });
  assert.deepEqual(o.by_long, { '12345678901234': '-5' });
});

// ------------------------------------------------------------------ keys this proto doesn't know

test('unknown keys are kept in the bytes (top level, nested, in lists and maps) and written back', () => {
  const hub = {
    s: 'known',
    newTop: { deep: [1, 2, { x: 'y' }] },
    inner: { name: 'n', newInner: true },
    inners: [{ name: 'a', newInList: 'L' }],
    byName: { k: { name: 'v', newInMap: 3 } },
    tier: 'MODEL_TIER_FROM_THE_FUTURE',
  };
  const bytes = hubJsonToProto(All, hub);
  assert.deepEqual(keptOf(bytes), { newTop: hub.newTop, tier: 'MODEL_TIER_FROM_THE_FUTURE' });
  const o = asObj(All, bytes);
  assert.equal(o.tier, undefined, 'an unknown enum name is not decoded');
  assert.equal(o.s, 'known');
  const back = JSON.parse(protoToHubJson(All, bytes));
  assert.deepEqual(back, { s: 'known', inner: { name: 'n', newInner: true }, inners: [{ name: 'a', newInList: 'L' }], byName: { k: { name: 'v', newInMap: 3 } }, newTop: hub.newTop, tier: 'MODEL_TIER_FROM_THE_FUTURE' });
});

test('a patched field replaces its kept value (no duplicate key), other kept keys stay', () => {
  const bytes = hubJsonToProto(All, { tier: 'MODEL_TIER_FROM_THE_FUTURE', newTop: 1, b: false });
  const patched = patchMessageOn(All, bytes, { tier: 'MODELTIER_MODEL_TIER_FLASH' });
  const text = protoToHubJson(All, patched);
  assert.equal(text.match(/"tier"/g)?.length, 1, text);
  assert.deepEqual(JSON.parse(text), { b: false, tier: 3, newTop: 1 });
});

/** patchMessage for the synthetic proto (proto.ts's works on the real one): drop the fields, append their new encoding. */
function patchMessageOn(t: protobuf.Type, original: Uint8Array, patch: Record<string, unknown>): Uint8Array {
  const ids = new Set(Object.keys(patch).map((k) => t.fields[k].id));
  const kept = rawFields(original).filter((f) => !ids.has(f.id)).map((f) => f.bytes);
  return Buffer.concat([...kept, t.encode(t.fromObject(patch)).finish()]);
}

// ------------------------------------------------------------------ the real proto

test("real proto: StreamAgentStateUpdatesRequest's flattened enum goes as a number, named the hub's way", () => {
  const t = type('StreamAgentStateUpdatesRequest');
  const req = { conversation_id: 'c1', subscriber_id: 's1', trajectory_verbosity: 'CLIENTTRAJECTORYVERBOSITY_CLIENT_TRAJECTORY_VERBOSITY_PROD_UI' };
  assert.deepEqual(toHub(t, req), { conversationId: 'c1', subscriberId: 's1', trajectoryVerbosity: 2 });
  assert.equal(toHub(t, req, true).trajectoryVerbosity, 'CLIENT_TRAJECTORY_VERBOSITY_PROD_UI');
});

test('real proto: renamed fields (call_id → taskId) both ways', () => {
  for (const name of ['ManageTaskCallStep', 'Task']) {
    const t = type(name);
    assert.equal(fromHub(t, { taskId: 't1' }).call_id, 't1', `${name} from taskId`);
    assert.equal(fromHub(t, { callId: 't2' }).call_id, 't2', `${name} from the old callId`);
    assert.equal(toHub(t, { call_id: 't3' }).taskId, 't3', `${name} to taskId`);
  }
});

test('real proto: grouped_models (field 16) lands in the bytes for modelGroups', () => {
  const hub = {
    response: {
      models: { 'gemini-4-hydrogen-high': { displayName: 'Gemini 4 Hydrogen' } },
      defaultAgentModelId: 'gemini-4-hydrogen-high',
      groupedModels: {
        'gemini-4-hydrogen': {
          displayName: 'Gemini 4 Hydrogen',
          supportedThinkingLevels: [
            { thinkingSuffix: 'low', thinkingDisplayName: 'Low' },
            { thinkingSuffix: 'xhigh', thinkingDisplayName: 'Extra High' },
          ],
          defaultThinkingSuffix: 'xhigh',
        },
      },
    },
  };
  const raw = hubJsonToProto(type('GetAvailableModelsResponse'), hub);
  assert.deepEqual(groupedModels(raw), [{ key: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen', levels: [{ key: 'low', name: 'Low' }, { key: 'xhigh', name: 'Extra High' }] }]);
  const res = decodeAs('GetAvailableModelsResponse', raw);
  assert.equal(res.response.default_agent_model_id, 'gemini-4-hydrogen-high');
  assert.equal(JSON.parse(protoToHubJson(type('GetAvailableModelsResponse'), raw)).response.groupedModels['gemini-4-hydrogen'].defaultThinkingSuffix, 'xhigh');
});

test("real proto: a settings write (writeUser's byte patch) keeps the hub's newer settings and explicit false", () => {
  // JetboxSubscribeToState's first frame as the hub writes it: fontSize / contrast / dictationLanguages are newer than this proto copy
  const hub = {
    userConfig: {
      userSettings: {
        autoExecutionPolicy: 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF',
        allowAgentAccessNonWorkspaceFiles: false,
        artifactReviewMode: 'ARTIFACT_REVIEW_MODE_FROM_THE_FUTURE',
        globalPermissionGrants: { allow: ['command(npm test*)'] },
        fontSize: 14,
        contrast: 'CONTRAST_LEVEL_STRONG',
        dictationLanguages: { languageCodes: ['en-US', 'ne-NP'] },
      },
      plugins: { p1: { enabled: true, installDir: '/x' } },
    },
  };
  const buf = hubJsonToProto(type('JetboxSubscribeToStateResponse'), hub);
  // AgySettings.loadUser / writeUser, byte for byte
  const rawUserConfig = rawFields(buf).find((f) => f.id === 3)!.payload!;
  const cfg = decodeAs('UserConfig', rawUserConfig);
  assert.equal(cfg.user_settings.auto_execution_policy, 'CASCADE_COMMANDS_AUTO_EXECUTION_OFF');
  const fields = rawFields(rawUserConfig);
  const settingsRaw = fields.find((f) => f.id === 2)?.payload ?? new Uint8Array(0);
  const newSettings = patchMessage('JetboxState_UserSettings', settingsRaw, { auto_execution_policy: 'CASCADE_COMMANDS_AUTO_EXECUTION_EAGER', enable_terminal_sandbox: false });
  const others = fields.filter((f) => f.id !== 2).map((f) => f.bytes);
  const request = lengthDelimited(3, Buffer.concat([...others, lengthDelimited(2, newSettings)]));
  const text = protoToHubJson(type('JetboxWriteStateRequest'), request);
  const sent = JSON.parse(text);
  const us = sent.userConfig.userSettings;
  const policies = type('JetboxState_UserSettings').fields.auto_execution_policy.resolvedType as protobuf.Enum;
  assert.equal(us.autoExecutionPolicy, policies.values.CASCADE_COMMANDS_AUTO_EXECUTION_EAGER, 'the patched policy, as a number');
  assert.equal(us.allowAgentAccessNonWorkspaceFiles, false, 'explicit false kept');
  assert.equal(us.enableTerminalSandbox, false, 'patched false written');
  assert.equal(us.fontSize, 14);
  assert.equal(us.contrast, 'CONTRAST_LEVEL_STRONG');
  assert.deepEqual(us.dictationLanguages, { languageCodes: ['en-US', 'ne-NP'] });
  assert.equal(us.artifactReviewMode, 'ARTIFACT_REVIEW_MODE_FROM_THE_FUTURE', 'an unknown enum value goes back as it came');
  assert.deepEqual(us.globalPermissionGrants, { allow: ['command(npm test*)'] });
  assert.deepEqual(sent.userConfig.plugins.p1, { enabled: true, installDir: '/x' });
  assert.equal(text.match(/"autoExecutionPolicy"/g)?.length, 1);
});

// ------------------------------------------------------------------ frames

test('frames: start frame shape, socket URL, hub status → gRPC codes', () => {
  const s = new HubSocket('http://127.0.0.1:1255');
  assert.equal(s.url, 'ws://127.0.0.1:1255/connect-websocket');
  assert.equal(socketUrlOf('https://h:1/'), 'wss://h:1/connect-websocket');
  const f = JSON.parse(s.startFrame('id-1', '/exa.language_server_pb.LanguageServerService/GetStatus', false, '{"a":1}', { 'x-codeium-csrf-token': 'tok' }, 8000));
  assert.deepEqual(f, {
    streamId: 'id-1',
    type: 'start',
    procedure: '/exa.language_server_pb.LanguageServerService/GetStatus',
    stream: false,
    headers: { 'Content-Type': ['application/json'], 'Connect-Timeout-Ms': ['8000'], 'x-codeium-csrf-token': ['tok'] },
    payload: { a: 1 },
  });
  const st = JSON.parse(s.startFrame('id-2', '/p', true, '{}', {}, null));
  assert.deepEqual(st.headers, { 'Content-Type': ['application/connect+json'] });
  assert.equal(st.stream, true);
  assert.equal(statusOf(200, null), 0);
  assert.equal(statusOf(401, 'unauthenticated'), 16);
  assert.equal(statusOf(403, 'permission-denied'), 7);
  assert.equal(statusOf(404, null), 12);
  assert.equal(statusOf(503, null), 14);
  assert.equal(statusOf(200, 'internal'), 13);
});

// ------------------------------------------------------------------ size

test('a long chat-sized reply converts in reasonable time', () => {
  const inners = Array.from({ length: 150_000 }, (_, i) => ({ name: `step ${i} ${'x'.repeat(160)}`, n: i, tier: 'MODEL_TIER_FLASH', later: { a: i } }));
  const text = JSON.stringify({ inners, s: 'big' });
  const t0 = Date.now();
  const bytes = hubJsonToProto(All, JSON.parse(text));
  const ms = Date.now() - t0;
  const back = All.decode(bytes) as any;
  console.log(`     ${(text.length / 1e6).toFixed(1)} MB of JSON → ${(bytes.length / 1e6).toFixed(1)} MB of protobuf in ${ms} ms`);
  assert.equal(back.inners.length, inners.length);
  assert.ok(ms < 15_000, `${ms} ms`);
});

console.log(failures ? `${failures} FAILED, ${passed} passed` : `ALL ${passed} PASSED`);
process.exit(failures ? 1 : 0);
