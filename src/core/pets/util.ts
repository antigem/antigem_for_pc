// Small helpers the picture-pet port shares: org.json's lenient readers (the Kotlin reads tool arguments and pack.json
// with optInt / optString…, so numbers given as text still work), PackParser.safeId, and file-system bits.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export type J = Record<string, unknown>;

export const isObj = (v: unknown): v is J => !!v && typeof v === 'object' && !Array.isArray(v);
export const has = (o: J | null | undefined, k: string) => !!o && Object.prototype.hasOwnProperty.call(o, k) && o[k] !== undefined;
export const optObj = (o: J | null | undefined, k: string): J | null => (o && isObj(o[k]) ? (o[k] as J) : null);
export const optArr = (o: J | null | undefined, k: string): unknown[] | null => (o && Array.isArray(o[k]) ? (o[k] as unknown[]) : null);

const numberOf = (v: unknown): number => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

export function optDouble(o: J | null | undefined, k: string, def: number): number {
  const n = numberOf(o?.[k]);
  return Number.isFinite(n) ? n : def;
}

/** Whole numbers like Java's (int) cast: toward zero. */
export function optInt(o: J | null | undefined, k: string, def: number): number {
  const n = numberOf(o?.[k]);
  return Number.isFinite(n) ? Math.trunc(n) : def;
}

export function optBool(o: J | null | undefined, k: string, def: boolean): boolean {
  const v = o?.[k];
  if (typeof v === 'boolean') return v;
  if (typeof v === 'string' && /^(true|false)$/i.test(v)) return v.toLowerCase() === 'true';
  return def;
}

export function optString(o: J | null | undefined, k: string, def = ''): string {
  const v = o?.[k];
  if (v == null) return def;
  if (typeof v === 'string') return v;
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
}

/** One array item as text (JSONArray.optString). */
export const itemString = (v: unknown): string => (v == null ? '' : typeof v === 'string' ? v : typeof v === 'object' ? JSON.stringify(v) : String(v));
export const itemInt = (v: unknown, def: number): number => {
  const n = numberOf(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
};

export const clamp = (v: number, lo: number, hi: number) => (v < lo ? lo : v > hi ? hi : v);

/** A number as pack.json writes it: whole numbers stay whole, others keep 3 decimals. */
export const num = (v: number): number => (Number.isInteger(v) ? v : Math.round(v * 1000) / 1000);

/** A deep copy of plain JSON. */
export const copyJson = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T;

/**
 * PackParser.safeId: a pack id that is a safe folder name. A plain id (a-z, 0-9, single dashes, ≤ 48) stays as it is;
 * anything else becomes a slug plus 8 hex of its SHA-256 (so two odd ids never collide).
 */
export function safeId(raw: string): string {
  const t = raw.trim();
  if (t.length >= 1 && t.length <= 48 && /^[a-z0-9]+(-[a-z0-9]+)*$/.test(t)) return t;
  const slug =
    t
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 32) || 'pet';
  return `${slug}-${createHash('sha256').update(t, 'utf8').digest('hex').slice(0, 8)}`;
}

/** Java's String.hashCode (Codex pets without an id get "codex-<hash>" as in the app). */
export function javaHash(s: string): number {
  let h = 0;
  for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
  return h;
}

/** Bytes of every file under [dir]. */
export function dirBytes(dir: string): number {
  let n = 0;
  let list: fs.Dirent[];
  try {
    list = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  for (const e of list) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) n += dirBytes(p);
    else if (e.isFile()) n += fs.statSync(p).size;
  }
  return n;
}

/** Runs jobs one at a time (the app's Mutex around imports). */
export class SerialQueue {
  private tail: Promise<unknown> = Promise.resolve();
  run<T>(job: () => Promise<T> | T): Promise<T> {
    const r = this.tail.then(job, job);
    this.tail = r.catch(() => undefined);
    return r;
  }
}

/** A unique-enough suffix for temporary names. */
export const nanoName = () => `${process.hrtime.bigint().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
