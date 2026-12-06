// proto3 JSON for the hub's WebSocket (the app's hubws/HubProtoSchema + HubProtoJson): the hub's WebSocket speaks only
// JSON (Go protojson), never binary protobuf. Each call's JSON is turned into the protobuf bytes the hub would have sent
// over gRPC (and requests the other way), so HubRpc, callHubRaw / streamRaw and the raw byte patches (patchMessage)
// work on the WebSocket exactly as they do over gRPC.
//
// The schema is read from this proto copy (protobufjs reflection), which differs from the hub's JSON in a few ways:
//  - Timestamp, Duration, Any and Empty are local copies of google.protobuf's, which have their own JSON forms
//    ("2026-11-29T12:52:37.696Z", "1.5s", {"@type": …}). Struct / Value / ListValue / Field are NOT: they are genai.*
//    messages with plain message JSON.
//  - Enum constants that collided in the flattened package carry the enum's name in front (MODELTIER_MODEL_TIER_FLASH
//    for MODEL_TIER_FLASH): the hub's name is accepted too. Requests send enum numbers.
//  - Fields Google renamed after this copy was made (same number): RENAMED.
//  - Fields newer than this copy that the extension reads from the raw bytes (grouped_models): EXTRA.
//  - Every other key this copy doesn't know, and a singular enum whose name it doesn't know, is KEPT: written into the
//    message's bytes as one private field (KEPT_FIELD, the hub's own JSON for those keys) and written back into the
//    message's JSON when it goes to the hub again. protobufjs skips that field like any unknown one, and a
//    read-modify-write of the hub's settings (writeUser, writeProject, archive) keeps the fields this copy doesn't
//    know, as over gRPC (a newer agy's settings would otherwise be reset by every write).
import protobuf from 'protobufjs';

const PKG = '.exa.language_server_pb.';

/** The private field number of kept keys (the highest field number protobuf allows: no hub message uses it). */
export const KEPT_FIELD = 536_870_911;

type Scalar = 'double' | 'float' | 'int32' | 'uint32' | 'sint32' | 'fixed32' | 'sfixed32' | 'int64' | 'uint64' | 'sint64' | 'fixed64' | 'sfixed64' | 'bool' | 'string' | 'bytes';
const SCALARS = new Set<string>(['double', 'float', 'int32', 'uint32', 'sint32', 'fixed32', 'sfixed32', 'int64', 'uint64', 'sint64', 'fixed64', 'sfixed64', 'bool', 'string', 'bytes']);

interface EnumInfo {
  name: string;
  /** Names (ours and the hub's) → number. */
  byName: Map<string, number>;
  /** Number → the hub's name (readable output for tests and diffs; the hub is sent numbers). */
  hubName: Map<number, string>;
  /** google.protobuf.NullValue: JSON `null`. */
  isNullValue: boolean;
}

/** Message kinds are resolved when first used, so messages that contain themselves (Value → Struct → Field → Value) work. */
class MsgKind {
  readonly kind = 'msg';
  private s: MessageSchema | null = null;
  constructor(private load: () => MessageSchema) {}
  get schema(): MessageSchema {
    return (this.s ??= this.load());
  }
}
type ValueKind = { kind: 'scalar'; type: Scalar } | { kind: 'enum'; info: EnumInfo } | MsgKind;

interface FieldSchema {
  tag: number;
  /** The name written to the hub: its current JSON name. */
  jsonName: string;
  /** Every name accepted from the hub (the JSON name, the proto name, the old name of a renamed field). */
  acceptNames: string[];
  repeated: boolean;
  /** Map fields: the key's type (the value is `value`). */
  mapKey: Scalar | null;
  value: ValueKind;
}

type WellKnown = 'none' | 'timestamp' | 'duration' | 'any' | 'empty';

export interface MessageSchema {
  name: string;
  wellKnown: WellKnown;
  fields: FieldSchema[];
  byTag: Map<number, FieldSchema>;
  byName: Map<string, FieldSchema>;
}

/**
 * Fields Google renamed after this proto copy was made, by number: our message name → (field number → the hub's JSON
 * name). Over gRPC only numbers count; over JSON a renamed field would be lost without its entry here. Checked against
 * agy 1.5.20 (the app's regenerated proto) and the live hub (dev/test-agy-ws-live.ts).
 */
const RENAMED: Record<string, Record<number, string>> = {
  ManageTaskCallStep: { 2: 'taskId' }, // call_id
  Task: { 1: 'taskId' }, // call_id
};

/**
 * Fields newer than this proto copy that the extension reads from the raw bytes: written with their field numbers, so
 * they land in the bytes exactly as over gRPC. `FetchAvailableModelsResponse.grouped_models` (field 16, modelGroups.ts):
 * map<string, ModelVariantList {1 display_name, 2 repeated SupportedThinkingLevel {1 thinking_suffix,
 * 2 thinking_display_name}, 3 default_thinking_suffix}>.
 */
const EXTRA: Record<string, () => FieldSchema[]> = {
  FetchAvailableModelsResponse: () => {
    const level = handMade('SupportedThinkingLevel', [field(1, 'thinking_suffix', str()), field(2, 'thinking_display_name', str())]);
    const list = handMade('ModelVariantList', [
      field(1, 'display_name', str()),
      { ...field(2, 'supported_thinking_levels', new MsgKind(() => level)), repeated: true },
      field(3, 'default_thinking_suffix', str()),
    ]);
    return [{ ...field(16, 'grouped_models', new MsgKind(() => list)), mapKey: 'string' }];
  },
};

function str(): ValueKind {
  return { kind: 'scalar', type: 'string' };
}
function field(tag: number, protoName: string, value: ValueKind): FieldSchema {
  const json = jsonNameOf(protoName);
  return { tag, jsonName: json, acceptNames: [...new Set([json, protoName])], repeated: false, mapKey: null, value };
}
function handMade(name: string, fields: FieldSchema[]): MessageSchema {
  return finish(name, 'none', fields);
}
function finish(name: string, wellKnown: WellKnown, fields: FieldSchema[]): MessageSchema {
  fields.sort((a, b) => a.tag - b.tag);
  const byName = new Map<string, FieldSchema>();
  for (const f of fields) for (const n of f.acceptNames) if (!byName.has(n)) byName.set(n, f);
  return { name, wellKnown, fields, byTag: new Map(fields.map((f) => [f.tag, f])), byName };
}

/** protoc's JSON name: underscores dropped, the letter after one upper-cased ("null_value" → "nullValue"). */
export function jsonNameOf(protoName: string): string {
  let out = '';
  let upper = false;
  for (const c of protoName) {
    if (c === '_') upper = true;
    else if (upper) {
      out += c.toUpperCase();
      upper = false;
    } else out += c;
  }
  return out;
}

/** "taskId" → "task_id": the hub accepts both, and the old proto name of a renamed field is tried too. */
function protoNameOf(json: string): string {
  return json.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/** "ModelTier" → "MODEL_TIER", "Genai_MediaResolution" → "GENAI_MEDIA_RESOLUTION". */
function snakeOf(name: string): string {
  let out = '';
  for (let i = 0; i < name.length; i++) {
    const c = name[i];
    const isUpper = c >= 'A' && c <= 'Z';
    const prev = name[i - 1];
    if (isUpper && i > 0 && prev !== '_' && !(prev >= 'A' && prev <= 'Z')) out += '_';
    out += c.toUpperCase();
  }
  return out;
}

const messages = new Map<protobuf.Type, MessageSchema>();
const enums = new Map<protobuf.Enum, EnumInfo>();

export function schemaOf(t: protobuf.Type): MessageSchema {
  let s = messages.get(t);
  if (!s) {
    s = build(t);
    messages.set(t, s);
  }
  return s;
}

function build(t: protobuf.Type): MessageSchema {
  const short = t.fullName.startsWith(PKG) ? t.fullName.slice(PKG.length) : '';
  const wellKnown: WellKnown = short === 'Timestamp' ? 'timestamp' : short === 'Duration' ? 'duration' : short === 'Any' ? 'any' : short === 'Empty' ? 'empty' : 'none';
  const renamed = RENAMED[short] ?? {};
  const fields: FieldSchema[] = [];
  for (const f of t.fieldsArray) {
    f.resolve();
    const value = kindOf(f.type, f.resolvedType);
    if (!value) continue;
    const isMap = f instanceof protobuf.MapField;
    const mapKey = isMap ? (f as protobuf.MapField).keyType : null;
    if (mapKey != null && !SCALARS.has(mapKey)) continue;
    const ourJson = jsonNameOf(f.name);
    const hubJson = renamed[f.id] ?? null;
    const accept = [hubJson, ourJson, f.name, hubJson ? protoNameOf(hubJson) : null].filter((n): n is string => !!n);
    fields.push({ tag: f.id, jsonName: hubJson ?? ourJson, acceptNames: [...new Set(accept)], repeated: !isMap && f.repeated, mapKey: mapKey as Scalar | null, value });
  }
  for (const e of EXTRA[short]?.() ?? []) if (!fields.some((f) => f.tag === e.tag)) fields.push(e);
  return finish(t.fullName, wellKnown, fields);
}

function kindOf(type: string, resolved: protobuf.ReflectionObject | null): ValueKind | null {
  if (SCALARS.has(type)) return { kind: 'scalar', type: type as Scalar };
  if (resolved instanceof protobuf.Enum) return { kind: 'enum', info: enumOf(resolved) };
  if (resolved instanceof protobuf.Type) return new MsgKind(() => schemaOf(resolved));
  return null;
}

function enumOf(en: protobuf.Enum): EnumInfo {
  let info = enums.get(en);
  if (info) return info;
  const byName = new Map<string, number>();
  const hubName = new Map<number, string>();
  const entries = Object.entries(en.values);
  for (const [n, v] of entries) byName.set(n, v);
  // the flattener's prefix for colliding constants: the enum's name upper-cased ("ModelTier" → "MODELTIER_",
  // "LanguageServer_ClientTrajectoryVerbosity" → "LANGUAGESERVER_CLIENTTRAJECTORYVERBOSITY_")
  const prefix = en.name.toUpperCase() + '_';
  // for a one-word enum ("Model") the same prefix is also the usual one ("MODEL_PLACEHOLDER_M26" is the hub's own
  // name): there only a doubled one ("MODEL_MODEL_X") is the flattener's
  const natural = prefix === snakeOf(en.name) + '_';
  for (const [name, value] of entries) {
    const rest = name.slice(prefix.length);
    const stripped = name.startsWith(prefix) && rest && !byName.has(rest) ? rest : null;
    // both names are accepted from the hub either way
    if (stripped != null) byName.set(stripped, value);
    const hub = stripped != null && (!natural || stripped.startsWith(prefix)) ? stripped : null;
    if (!hubName.has(value)) hubName.set(value, hub ?? name);
  }
  info = { name: en.fullName, byName, hubName, isNullValue: en.fullName === `${PKG}NullValue` };
  enums.set(en, info);
  return info;
}

/** Our message for an Any's type ("type.googleapis.com/exa.cortex_pb.JetboxState.UserSettings" → JetboxState_UserSettings). */
export function anyTypeOf(root: protobuf.Root, typeUrl: string): MessageSchema | null {
  const fullName = typeUrl.slice(typeUrl.lastIndexOf('/') + 1);
  const parts = fullName.split('.');
  const leaf = parts[parts.length - 1];
  if (fullName.startsWith('google.protobuf.') && !['Timestamp', 'Duration', 'Any', 'Empty'].includes(leaf)) return null; // genai copies are not these
  // the flattener joins nested names with "_"; message names start upper-case, package parts don't
  const first = parts.findIndex((p) => /^[A-Z]/.test(p));
  const candidates = [first >= 0 ? parts.slice(first).join('_') : null, leaf].filter((n): n is string => !!n);
  for (const c of candidates) {
    const t = root.lookup(`${PKG}${c}`);
    if (t instanceof protobuf.Type) return schemaOf(t);
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// JSON → protobuf bytes (the hub's replies)
// ---------------------------------------------------------------------------------------------------------------

const VARINT = 0;
const FIXED64 = 1;
const LEN = 2;
const FIXED32 = 5;

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => typeof v === 'object' && v !== null && !Array.isArray(v);

/** The hub's JSON value (parsed) as the protobuf encoding of `type` ("null" / not an object = the default message). */
export function hubJsonToProto(type: protobuf.Type, json: unknown): Uint8Array {
  const w = protobuf.Writer.create();
  writeMessage(w, schemaOf(type), json, type.root as protobuf.Root);
  return w.finish();
}

function tagOf(no: number, wire: number): number {
  return ((no << 3) | wire) >>> 0;
}

function writeMessage(w: protobuf.Writer, schema: MessageSchema, v: unknown, root: protobuf.Root, skipKey?: string) {
  switch (schema.wellKnown) {
    case 'timestamp':
    case 'duration': {
      if (typeof v !== 'string') return;
      const [seconds, nanos] = schema.wellKnown === 'timestamp' ? parseTimestamp(v) : parseDuration(v);
      if (seconds !== 0) w.uint32(tagOf(1, VARINT)).int64(seconds);
      if (nanos !== 0) w.uint32(tagOf(2, VARINT)).int32(nanos);
      return;
    }
    case 'empty':
      return;
    case 'any':
      writeAny(w, v, root);
      return;
  }
  if (!isObj(v)) return; // not an object where a message belongs: left out
  let kept: Obj | null = null;
  for (const key in v) {
    if (key === skipKey) continue;
    const value = v[key];
    const f = schema.byName.get(key);
    if (!f || !writeField(w, f, value, root)) (kept ??= {})[key] = value;
  }
  if (kept) w.uint32(tagOf(KEPT_FIELD, LEN)).string(JSON.stringify(kept));
}

/** Writes a field's JSON value; false when it can't be written and is kept instead (an enum name this copy doesn't know). */
function writeField(w: protobuf.Writer, f: FieldSchema, v: unknown, root: protobuf.Root): boolean {
  if (v === null) {
    // google.protobuf.NullValue fields are written as JSON null: a set field with value 0
    if (!f.mapKey && !f.repeated && f.value.kind === 'enum' && f.value.info.isNullValue) w.uint32(tagOf(f.tag, VARINT)).int32(0);
    return true;
  }
  if (f.mapKey) {
    if (!isObj(v)) return true;
    for (const k in v) {
      const key = scalarOf(f.mapKey, k);
      const value = v[k];
      if (key === undefined) continue;
      if (f.value.kind === 'enum' && value !== null && enumNumber(f.value.info, value) === undefined) continue; // a value this copy doesn't know
      w.uint32(tagOf(f.tag, LEN)).fork();
      putScalar(w, 1, f.mapKey, key);
      if (value !== null) writeValue(w, 2, f.value, value, root);
      w.ldelim();
    }
    return true;
  }
  if (f.repeated) {
    for (const item of Array.isArray(v) ? v : [v]) if (item !== null) writeValue(w, f.tag, f.value, item, root); // lenient: a single value
    return true;
  }
  if (f.value.kind === 'enum') {
    const n = enumNumber(f.value.info, v);
    if (n === undefined) return false;
    w.uint32(tagOf(f.tag, VARINT)).int32(n);
    return true;
  }
  writeValue(w, f.tag, f.value, v, root);
  return true;
}

function enumNumber(info: EnumInfo, v: unknown): number | undefined {
  if (typeof v === 'number') return Number.isInteger(v) ? v : undefined;
  if (typeof v !== 'string') return undefined;
  const n = info.byName.get(v);
  if (n !== undefined) return n;
  return /^-?\d+$/.test(v) ? Number(v) : undefined;
}

function writeValue(w: protobuf.Writer, tag: number, kind: ValueKind, v: unknown, root: protobuf.Root) {
  if (kind.kind === 'scalar') {
    const s = scalarOf(kind.type, v);
    if (s !== undefined) putScalar(w, tag, kind.type, s);
  } else if (kind.kind === 'enum') {
    const n = enumNumber(kind.info, v);
    if (n !== undefined) w.uint32(tagOf(tag, VARINT)).int32(n); // a name this copy doesn't know: left out
  } else {
    w.uint32(tagOf(tag, LEN)).fork();
    writeMessage(w, kind.schema, v, root);
    w.ldelim();
  }
}

/** {"@type": "type.googleapis.com/x.y.Name", …fields} (or "value" for a well-known type inside). */
function writeAny(w: protobuf.Writer, v: unknown, root: protobuf.Root) {
  if (!isObj(v) || typeof v['@type'] !== 'string') return;
  const typeUrl = v['@type'];
  w.uint32(tagOf(1, LEN)).string(typeUrl);
  const inner = anyTypeOf(root, typeUrl);
  if (inner) {
    w.uint32(tagOf(2, LEN)).fork();
    if (inner.wellKnown !== 'none') writeMessage(w, inner, v.value, root);
    else writeMessage(w, inner, v, root, '@type'); // the same object, as the inner message
    w.ldelim();
    if (inner.wellKnown !== 'none') {
      const rest = Object.keys(v).filter((k) => k !== '@type' && k !== 'value');
      if (rest.length) w.uint32(tagOf(KEPT_FIELD, LEN)).string(JSON.stringify(Object.fromEntries(rest.map((k) => [k, v[k]]))));
    }
    return;
  }
  // a type this copy doesn't have: its body is kept as the hub wrote it
  const rest = Object.keys(v).filter((k) => k !== '@type');
  if (rest.length) w.uint32(tagOf(KEPT_FIELD, LEN)).string(JSON.stringify(Object.fromEntries(rest.map((k) => [k, v[k]]))));
}

type Long64 = { low: number; high: number };
type ScalarValue = string | Uint8Array | boolean | number | Long64;

/** A scalar's JSON value as the value to encode; undefined when it doesn't fit the type (the field is left out). */
function scalarOf(type: Scalar, v: unknown): ScalarValue | undefined {
  switch (type) {
    case 'string':
      return typeof v === 'string' ? v : undefined;
    case 'bytes':
      return typeof v === 'string' ? Buffer.from(v, 'base64') : undefined; // standard or URL-safe, padded or not
    case 'bool':
      return v === true || v === 'true' ? true : v === false || v === 'false' ? false : undefined;
    case 'float':
    case 'double':
      return parseDouble(v);
    case 'int32':
    case 'sint32':
    case 'sfixed32':
    case 'uint32':
    case 'fixed32': {
      const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
      return Number.isInteger(n) ? n : undefined;
    }
    default:
      return long64(v, type === 'uint64' || type === 'fixed64');
  }
}

function parseDouble(v: unknown): number | undefined {
  if (typeof v === 'number') return v;
  if (v === 'NaN') return NaN;
  if (v === 'Infinity') return Infinity;
  if (v === '-Infinity') return -Infinity;
  if (typeof v !== 'string' || !v.trim()) return undefined;
  const n = Number(v);
  return Number.isNaN(n) ? undefined : n;
}

/** A 64-bit integer ("123", "-5", "18446744073709551615", or an exact number like 1e3) as its two 32-bit halves. */
function long64(v: unknown, unsigned: boolean): Long64 | undefined {
  let b: bigint;
  try {
    if (typeof v === 'number') {
      if (!Number.isInteger(v)) return undefined;
      b = BigInt(v);
    } else if (typeof v === 'string' && /^-?\d+$/.test(v)) b = BigInt(v);
    else if (typeof v === 'string' && v.trim() && Number.isInteger(Number(v))) b = BigInt(Number(v));
    else return undefined;
  } catch {
    return undefined;
  }
  if (unsigned && b < 0n) return undefined;
  const u = BigInt.asUintN(64, b);
  return { low: Number(u & 0xffffffffn), high: Number(u >> 32n) };
}

function putScalar(w: protobuf.Writer, tag: number, type: Scalar, v: ScalarValue) {
  switch (type) {
    case 'string':
      w.uint32(tagOf(tag, LEN)).string(v as string);
      return;
    case 'bytes':
      w.uint32(tagOf(tag, LEN)).bytes(v as Uint8Array);
      return;
    case 'bool':
      w.uint32(tagOf(tag, VARINT)).bool(v as boolean);
      return;
    case 'float':
      w.uint32(tagOf(tag, FIXED32)).float(v as number);
      return;
    case 'double':
      w.uint32(tagOf(tag, FIXED64)).double(v as number);
      return;
    case 'int32':
      w.uint32(tagOf(tag, VARINT)).int32(v as number);
      return;
    case 'uint32':
      w.uint32(tagOf(tag, VARINT)).uint32((v as number) >>> 0);
      return;
    case 'sint32':
      w.uint32(tagOf(tag, VARINT)).sint32(v as number);
      return;
    case 'fixed32':
      w.uint32(tagOf(tag, FIXED32)).fixed32((v as number) >>> 0);
      return;
    case 'sfixed32':
      w.uint32(tagOf(tag, FIXED32)).sfixed32(v as number);
      return;
    case 'int64':
    case 'uint64':
      w.uint32(tagOf(tag, VARINT)).uint64(v as Long64 as unknown as number);
      return;
    case 'sint64': {
      const { low, high } = v as Long64;
      const x = BigInt.asIntN(64, (BigInt(high) << 32n) | BigInt(low));
      const zz = BigInt.asUintN(64, (x << 1n) ^ (x >> 63n));
      w.uint32(tagOf(tag, VARINT)).uint64({ low: Number(zz & 0xffffffffn), high: Number(zz >> 32n) } as unknown as number);
      return;
    }
    case 'fixed64':
    case 'sfixed64':
      w.uint32(tagOf(tag, FIXED64)).fixed64(v as Long64 as unknown as number);
      return;
  }
}

// ---------------------------------------------------------------------------------------------------------------
// protobuf bytes → JSON (requests)
// ---------------------------------------------------------------------------------------------------------------

/** One field's raw value: [lo, hi] for varints and fixed64, a number for fixed32, the bytes for length-delimited. */
type Raw = [number, number] | number | Uint8Array;

class Reader {
  pos = 0;
  private view: DataView;
  constructor(private b: Uint8Array) {
    this.view = new DataView(b.buffer, b.byteOffset, b.byteLength);
  }
  atEnd(): boolean {
    return this.pos >= this.b.length;
  }
  varint(): [number, number] {
    let lo = 0;
    let hi = 0;
    for (let i = 0; i < 10; i++) {
      if (this.pos >= this.b.length) throw new Error('truncated varint');
      const byte = this.b[this.pos++];
      if (i < 4) lo |= (byte & 0x7f) << (7 * i);
      else if (i === 4) {
        lo |= (byte & 0x0f) << 28;
        hi |= (byte & 0x7f) >> 4;
      } else hi |= (byte & 0x7f) << (7 * i - 32);
      if (!(byte & 0x80)) return [lo >>> 0, hi >>> 0];
    }
    throw new Error('bad varint');
  }
  uint32(): number {
    return this.varint()[0];
  }
  fixed32(): number {
    if (this.pos + 4 > this.b.length) throw new Error('truncated fixed32');
    const v = this.view.getUint32(this.pos, true);
    this.pos += 4;
    return v;
  }
  fixed64(): [number, number] {
    if (this.pos + 8 > this.b.length) throw new Error('truncated fixed64');
    const lo = this.view.getUint32(this.pos, true);
    const hi = this.view.getUint32(this.pos + 4, true);
    this.pos += 8;
    return [lo, hi];
  }
  bytes(): Uint8Array {
    const len = this.uint32();
    if (this.pos + len > this.b.length) throw new Error('truncated field');
    const r = this.b.subarray(this.pos, this.pos + len);
    this.pos += len;
    return r;
  }
  read(wire: number): Raw {
    switch (wire) {
      case VARINT:
        return this.varint();
      case FIXED64:
        return this.fixed64();
      case FIXED32:
        return this.fixed32();
      case LEN:
        return this.bytes();
      default:
        throw new Error(`unsupported wire type ${wire}`);
    }
  }
  /** Calls `on` for each field of the message. */
  each(on: (no: number, wire: number) => void) {
    while (!this.atEnd()) {
      const key = this.uint32();
      on(key >>> 3, key & 7);
    }
  }
}

const utf8 = new TextDecoder();

export interface ToJsonOptions {
  /** The hub's enum names instead of numbers (readable output, diffs). The hub is sent numbers. */
  enumNames?: boolean;
}

/** The protobuf encoding of `type` as the hub's proto3 JSON (64-bit integers as strings, bytes as base64, enums as numbers). */
export function protoToHubJson(type: protobuf.Type, bytes: Uint8Array, opts: ToJsonOptions = {}): string {
  return new ToJson(type.root as protobuf.Root, opts.enumNames === true).message(schemaOf(type), bytes);
}

class ToJson {
  constructor(
    private root: protobuf.Root,
    private enumNames: boolean,
  ) {}

  message(schema: MessageSchema, bytes: Uint8Array): string {
    switch (schema.wellKnown) {
      case 'timestamp':
      case 'duration': {
        let seconds = 0n;
        let nanos = 0;
        const r = new Reader(bytes);
        r.each((no, wire) => {
          if (no === 1 && wire === VARINT) seconds = toBig(r.varint(), true);
          else if (no === 2 && wire === VARINT) nanos = r.varint()[0] | 0;
          else r.read(wire);
        });
        return JSON.stringify(schema.wellKnown === 'timestamp' ? formatTimestamp(seconds, nanos) : formatDuration(seconds, nanos));
      }
      case 'empty':
        return '{}';
      case 'any':
        return this.any(bytes);
    }
    const parts: string[] = [];
    this.fields(schema, bytes, parts);
    return `{${parts.join(',')}}`;
  }

  /** Appends the message's `"name":value` pairs (and its kept keys) to `out`. */
  private fields(schema: MessageSchema, bytes: Uint8Array, out: string[]) {
    // values per field, in the order the schema lists them
    const values = new Map<FieldSchema, Raw[]>();
    let kept: Obj | null = null;
    const r = new Reader(bytes);
    r.each((no, wire) => {
      if (no === KEPT_FIELD && wire === LEN) {
        try {
          const k = JSON.parse(utf8.decode(r.bytes()));
          if (isObj(k)) kept = { ...(kept ?? {}), ...k };
        } catch {
          /* not ours: left out */
        }
        return;
      }
      const f = schema.byTag.get(no);
      if (!f) {
        r.read(wire);
        return;
      }
      let list = values.get(f);
      if (!list) values.set(f, (list = []));
      const k = f.value;
      if (wire === LEN && f.repeated && k.kind !== 'msg' && !(k.kind === 'scalar' && (k.type === 'string' || k.type === 'bytes'))) {
        // packed numbers
        const packed = new Reader(r.bytes());
        const pw = wireOf(k);
        while (!packed.atEnd()) list.push(packed.read(pw));
      } else list.push(r.read(wire));
    });
    for (const f of schema.fields) {
      const list = values.get(f);
      if (!list) continue;
      let v: string;
      if (f.mapKey) {
        const entries: string[] = [];
        for (const entry of list) {
          if (!(entry instanceof Uint8Array)) continue;
          let key: Raw | null = null;
          let value: Raw | null = null;
          const er = new Reader(entry);
          er.each((no, wire) => {
            if (no === 1) key = er.read(wire);
            else if (no === 2) value = er.read(wire);
            else er.read(wire);
          });
          const keyText = key == null ? (f.mapKey === 'bool' ? 'false' : f.mapKey === 'string' ? '' : '0') : this.mapKeyText(f.mapKey, key);
          entries.push(`${JSON.stringify(keyText)}:${value == null ? this.defaultValue(f.value) : this.value(f.value, value)}`);
        }
        v = `{${entries.join(',')}}`;
      } else if (f.repeated) {
        v = `[${list.map((x) => this.value(f.value, x)).join(',')}]`;
      } else if (f.value.kind === 'msg') {
        // a message seen more than once is merged: its encodings concatenated
        v = this.value(f.value, list.length === 1 ? list[0] : Buffer.concat(list.filter((x): x is Uint8Array => x instanceof Uint8Array)));
      } else v = this.value(f.value, list[list.length - 1]);
      out.push(`${JSON.stringify(f.jsonName)}:${v}`);
    }
    // the keys this copy doesn't know, as the hub wrote them; not one whose field is set now (a patched enum)
    if (kept)
      for (const [k, val] of Object.entries(kept as Obj)) {
        const f = schema.byName.get(k);
        if (f && values.has(f)) continue;
        out.push(`${JSON.stringify(k)}:${JSON.stringify(val)}`);
      }
  }

  private value(kind: ValueKind, raw: Raw): string {
    if (kind.kind === 'scalar') return this.scalar(kind.type, raw);
    if (kind.kind === 'enum') {
      const n = Array.isArray(raw) ? raw[0] | 0 : 0;
      if (kind.info.isNullValue) return 'null';
      if (this.enumNames) {
        const name = kind.info.hubName.get(n);
        return name != null ? JSON.stringify(name) : String(n);
      }
      return String(n);
    }
    return this.message(kind.schema, raw instanceof Uint8Array ? raw : new Uint8Array(0));
  }

  private defaultValue(kind: ValueKind): string {
    if (kind.kind === 'scalar') {
      switch (kind.type) {
        case 'string':
        case 'bytes':
          return '""';
        case 'bool':
          return 'false';
        case 'int64':
        case 'uint64':
        case 'sint64':
        case 'fixed64':
        case 'sfixed64':
          return '"0"';
        default:
          return '0';
      }
    }
    if (kind.kind === 'enum') return this.value(kind, [0, 0]);
    return this.message(kind.schema, new Uint8Array(0));
  }

  private scalar(type: Scalar, raw: Raw): string {
    const pair = (Array.isArray(raw) ? raw : [0, 0]) as [number, number];
    switch (type) {
      case 'string':
        return JSON.stringify(raw instanceof Uint8Array ? utf8.decode(raw) : '');
      case 'bytes':
        return JSON.stringify(raw instanceof Uint8Array ? Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength).toString('base64') : '');
      case 'bool':
        return String(pair[0] !== 0 || pair[1] !== 0);
      case 'int32':
        return String(pair[0] | 0);
      case 'uint32':
        return String(pair[0] >>> 0);
      case 'sint32': {
        const v = pair[0];
        return String((v >>> 1) ^ -(v & 1));
      }
      case 'fixed32':
        return String(typeof raw === 'number' ? raw >>> 0 : 0);
      case 'sfixed32':
        return String(typeof raw === 'number' ? raw | 0 : 0);
      case 'int64':
      case 'sfixed64':
        return JSON.stringify(toBig(pair, true).toString());
      case 'uint64':
      case 'fixed64':
        return JSON.stringify(toBig(pair, false).toString());
      case 'sint64': {
        const u = toBig(pair, false);
        return JSON.stringify(((u >> 1n) ^ -(u & 1n)).toString());
      }
      case 'float': {
        const f = new DataView(new ArrayBuffer(4));
        f.setUint32(0, typeof raw === 'number' ? raw : 0, true);
        return number(f.getFloat32(0, true), true);
      }
      case 'double': {
        const d = new DataView(new ArrayBuffer(8));
        d.setUint32(0, pair[0], true);
        d.setUint32(4, pair[1], true);
        return number(d.getFloat64(0, true), false);
      }
    }
  }

  private mapKeyText(type: Scalar, raw: Raw): string {
    if (type === 'string') return raw instanceof Uint8Array ? utf8.decode(raw) : '';
    const json = this.scalar(type, raw);
    return json.startsWith('"') ? (JSON.parse(json) as string) : json;
  }

  private any(bytes: Uint8Array): string {
    let typeUrl = '';
    let body: Uint8Array = new Uint8Array(0);
    let kept: Obj | null = null;
    const r = new Reader(bytes);
    r.each((no, wire) => {
      if (no === 1 && wire === LEN) typeUrl = utf8.decode(r.bytes());
      else if (no === 2 && wire === LEN) body = r.bytes();
      else if (no === KEPT_FIELD && wire === LEN) {
        try {
          const k = JSON.parse(utf8.decode(r.bytes()));
          if (isObj(k)) kept = { ...(kept ?? {}), ...k };
        } catch {
          /* left out */
        }
      } else r.read(wire);
    });
    const parts = [`"@type":${JSON.stringify(typeUrl)}`];
    const inner = typeUrl ? anyTypeOf(this.root, typeUrl) : null;
    if (inner) {
      if (inner.wellKnown !== 'none') parts.push(`"value":${this.message(inner, body)}`);
      else this.fields(inner, body, parts);
    }
    if (kept) for (const [k, v] of Object.entries(kept as Obj)) if (!(inner && inner.wellKnown === 'none' && inner.byName.has(k))) parts.push(`${JSON.stringify(k)}:${JSON.stringify(v)}`);
    return `{${parts.join(',')}}`;
  }
}

function wireOf(kind: ValueKind): number {
  if (kind.kind === 'enum') return VARINT;
  if (kind.kind === 'msg') return LEN;
  switch (kind.type) {
    case 'fixed32':
    case 'sfixed32':
    case 'float':
      return FIXED32;
    case 'fixed64':
    case 'sfixed64':
    case 'double':
      return FIXED64;
    case 'string':
    case 'bytes':
      return LEN;
    default:
      return VARINT;
  }
}

function toBig([lo, hi]: [number, number], signed: boolean): bigint {
  const u = (BigInt(hi >>> 0) << 32n) | BigInt(lo >>> 0);
  return signed ? BigInt.asIntN(64, u) : u;
}

/** A float / double as protojson writes it: integers plainly, NaN and the infinities as strings, a float's shortest text. */
function number(d: number, isFloat: boolean): string {
  if (Number.isNaN(d)) return '"NaN"';
  if (d === Infinity) return '"Infinity"';
  if (d === -Infinity) return '"-Infinity"';
  if (Number.isInteger(d) && Math.abs(d) < 1e15) return String(d);
  if (isFloat) {
    for (let p = 1; p <= 9; p++) {
      const s = d.toPrecision(p);
      if (Math.fround(Number(s)) === d) return String(Number(s));
    }
  }
  return String(d);
}

// ---------------------------------------------------------------------------------------------------------------
// Timestamp / Duration text (as Go's protojson writes them: 0, 3, 6 or 9 fraction digits)
// ---------------------------------------------------------------------------------------------------------------

function fraction(nanos: number): string {
  if (nanos === 0) return '';
  if (nanos % 1_000_000 === 0) return '.' + String(nanos / 1_000_000).padStart(3, '0');
  if (nanos % 1_000 === 0) return '.' + String(nanos / 1_000).padStart(6, '0');
  return '.' + String(nanos).padStart(9, '0');
}

export function formatTimestamp(seconds: bigint | number, nanos: number): string {
  const iso = new Date(Number(seconds) * 1000).toISOString(); // "2026-11-29T12:52:37.000Z"
  return `${iso.slice(0, 19)}${fraction(nanos)}Z`;
}

export function formatDuration(seconds: bigint | number, nanos: number): string {
  const s = BigInt(seconds);
  const negative = s < 0n || nanos < 0;
  return `${negative ? '-' : ''}${(s < 0n ? -s : s).toString()}${fraction(Math.abs(nanos))}s`;
}

/** RFC 3339: "2026-11-29T12:52:37.696495136Z" or with an offset ("…+05:45") → [seconds, nanos]. */
export function parseTimestamp(text: string): [number, number] {
  const m = /^(\d{4})-(\d{2})-(\d{2})[Tt ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|z|[+-]\d{2}:\d{2})$/.exec(text.trim());
  if (!m) throw new Error(`bad timestamp ${text}`);
  const d = new Date(0);
  d.setUTCFullYear(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  d.setUTCHours(Number(m[4]), Number(m[5]), Number(m[6]), 0);
  let seconds = Math.floor(d.getTime() / 1000);
  if (m[8] !== 'Z' && m[8] !== 'z') {
    const sign = m[8][0] === '-' ? -1 : 1;
    seconds -= sign * (Number(m[8].slice(1, 3)) * 3600 + Number(m[8].slice(4, 6)) * 60);
  }
  const nanos = m[7] ? Number(m[7].padEnd(9, '0')) : 0;
  return [seconds, nanos];
}

/** "1.5s", "-0.000001s", "3s" → [seconds, nanos] (both negative for a negative duration). */
export function parseDuration(text: string): [number, number] {
  const m = /^(-)?(\d+)(?:\.(\d{1,9}))?s$/.exec(text.trim());
  if (!m) throw new Error(`bad duration ${text}`);
  const secs = Number(m[2]);
  const nanos = m[3] ? Number(m[3].padEnd(9, '0')) : 0;
  return m[1] ? [-secs, -nanos] : [secs, nanos];
}
