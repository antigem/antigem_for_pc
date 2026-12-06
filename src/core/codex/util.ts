// Small helpers shared by the Codex backend, transcript and settings: tolerant JSON access, the approval modes
// (port of the app's CodexPreferences.kt) and the labels of the Codex controls strip (CodexChatUi.kt).
/* eslint-disable @typescript-eslint/no-explicit-any */
import type { QuotaWindowView } from '../../../shared/protocol';
import { countdownText } from '../agy/quota';
import { remainingText } from '../agy/settingsKit';

export type J = Record<string, any>;

/** An object field (null when absent or not an object). */
export function obj(v: any): J | null {
  return v != null && typeof v === 'object' && !Array.isArray(v) ? (v as J) : null;
}
export function o(x: any, k: string): J | null {
  return obj(obj(x)?.[k]);
}
export function arr(x: any, k: string): any[] {
  const v = obj(x)?.[k];
  return Array.isArray(v) ? v : [];
}
/** A string field (numbers and booleans as text, like kotlinx's `content`). */
export function str(x: any, k: string): string | null {
  const v = obj(x)?.[k];
  if (typeof v === 'string') return v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  return null;
}
export function num(x: any, k: string): number | null {
  const v = obj(x)?.[k];
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() && Number.isFinite(Number(v))) return Number(v);
  return null;
}
export function bool(x: any, k: string): boolean | null {
  const v = obj(x)?.[k];
  return typeof v === 'boolean' ? v : v === 'true' ? true : v === 'false' ? false : null;
}
export const nonBlank = (s: string | null | undefined): string | null => (s && s.trim() ? s : null);
export const errText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Whether Codex can be used (the app's CodexState). */
export type CodexStateName = 'CHECKING' | 'READY' | 'SIGNED_OUT' | 'NOT_INSTALLED' | 'DISABLED' | 'OUTDATED' | 'OFFLINE' | 'ERROR';

export const STATE_LABEL: Record<CodexStateName, string> = {
  CHECKING: 'Checking…',
  READY: 'Ready',
  SIGNED_OUT: 'Not signed in',
  NOT_INSTALLED: 'Not installed',
  DISABLED: 'Turned off on the bridge',
  OUTDATED: 'Bridge update needed',
  OFFLINE: 'Bridge offline',
  ERROR: 'Error',
};

// ------------------------------------------------------------------------------------------------ approval modes

/** Reads the project; asks before any change or command that needs more. */
export const MODE_READ_ONLY = 'read-only';
/** Edits the project; asks before every command that is not a known safe one. */
export const MODE_ASK = 'ask';
/** Codex's default: edits and runs commands inside the project; asks before going outside it or online. */
export const MODE_AUTO = 'auto';
/** No sandbox and no questions. */
export const MODE_FULL = 'full';
export const MODES = [MODE_READ_ONLY, MODE_ASK, MODE_AUTO, MODE_FULL];

/** `approvalPolicy` of a mode (thread/start, turn/start). */
export function approvalPolicy(mode: string): string {
  return mode === MODE_ASK ? 'untrusted' : mode === MODE_FULL ? 'never' : 'on-request';
}

/** `sandbox` of a mode for thread/start. */
export function sandboxMode(mode: string): string {
  return mode === MODE_READ_ONLY ? 'read-only' : mode === MODE_FULL ? 'danger-full-access' : 'workspace-write';
}

/** `sandboxPolicy` of a mode for turn/start (applies to that turn and the next ones). */
export function sandboxPolicy(mode: string): J {
  if (mode === MODE_READ_ONLY) return { type: 'readOnly', networkAccess: false };
  if (mode === MODE_FULL) return { type: 'dangerFullAccess' };
  return { type: 'workspaceWrite', writableRoots: [], networkAccess: false, excludeTmpdirEnvVar: false, excludeSlashTmp: false };
}

export function modeLabel(mode: string): string {
  return mode === MODE_READ_ONLY ? 'Read only' : mode === MODE_ASK ? 'Ask first' : mode === MODE_FULL ? 'Full access' : 'Auto';
}

export function modeDescription(mode: string): string {
  switch (mode) {
    case MODE_READ_ONLY:
      return 'Reads the project. Asks before changing files or running anything that needs more.';
    case MODE_ASK:
      return 'Edits files in the project; asks before running commands (except known safe ones).';
    case MODE_FULL:
      return 'No sandbox and no questions: Codex can change anything and use the network.';
    default:
      return "Codex's default: edits and runs commands inside the project; asks before going outside it or online.";
  }
}

export function modeIcon(mode: string): string {
  return mode === MODE_READ_ONLY ? 'lock' : mode === MODE_ASK ? 'pan_tool' : mode === MODE_FULL ? 'warning' : 'verified_user';
}

export function effortLabel(effort: string): string {
  if (!effort) return 'Default';
  if (effort === 'xhigh') return 'Extra high';
  return effort.charAt(0).toUpperCase() + effort.slice(1);
}

export function effortDescription(effort: string): string {
  if (effort === 'low' || effort === 'minimal' || effort === 'none') return 'Fast answers for simple tasks.';
  if (effort === 'medium') return 'Balanced: the usual choice.';
  if (effort === 'high') return 'Thinks longer on hard problems (uses more of your limits).';
  return 'Longest thinking (uses the most of your limits).';
}

// ------------------------------------------------------------------------------------------------ usage limits

/** One usage-limit window (`account/rateLimits/read`): share used, its length and when it resets (epoch seconds). */
export interface LimitWindow {
  usedPercent: number;
  windowMinutes: number | null;
  resetsAt: number | null;
}

export interface RateLimits {
  primary: LimitWindow | null;
  secondary: LimitWindow | null;
  plan: string | null;
  /** The metered bucket ("codex"); null when Codex did not say. */
  limitId?: string | null;
}

export function limitsOf(x: J | null): RateLimits | null {
  if (!x) return null;
  const w = (v: J | null): LimitWindow | null => (v ? { usedPercent: num(v, 'usedPercent') ?? 0, windowMinutes: num(v, 'windowDurationMins'), resetsAt: num(v, 'resetsAt') } : null);
  return { primary: w(o(x, 'primary')), secondary: w(o(x, 'secondary')), plan: str(x, 'planType'), limitId: str(x, 'limitId') };
}

/**
 * A live `account/rateLimits/updated` is sparse: a missing window or plan keeps the one already known, and an update
 * of another bucket (a model's own limit) does not replace the plan's limits shown.
 */
export function mergeLimits(prev: RateLimits | null, next: RateLimits): RateLimits {
  if (!prev) return next;
  if (prev.limitId && next.limitId && prev.limitId !== next.limitId) return prev;
  return {
    primary: next.primary ?? prev.primary,
    secondary: next.secondary ?? prev.secondary,
    plan: next.plan ?? prev.plan,
    limitId: next.limitId ?? prev.limitId ?? null,
  };
}

/** "5h", "7d", "30d", "45m" (the app's codexQuotaWindows label). */
export function windowLabel(minutes: number | null): string {
  if (minutes == null) return 'Limit';
  if (minutes >= 60 * 24) return `${Math.round(minutes / (60 * 24))}d`;
  if (minutes >= 60) return `${Math.round(minutes / 60)}h`;
  return `${minutes}m`;
}

/** The plan's limits as quota meters: the primary window, then the secondary one. */
export function quotaWindows(limits: RateLimits | null): QuotaWindowView[] {
  return [limits?.primary, limits?.secondary]
    .filter((w): w is LimitWindow => w != null)
    .map((w) => {
      const remaining = Math.max(0, Math.min(1, 1 - w.usedPercent / 100));
      // share left in whole percents ("72%"), as the app's codexQuotaWindows (oneDecimal = false)
      return { label: windowLabel(w.windowMinutes), remaining, resetText: countdownText(w.resetsAt != null ? w.resetsAt * 1000 : null), text: remainingText(remaining, false) };
    });
}

export const capitalize = (s: string) => (s ? s.charAt(0).toUpperCase() + s.slice(1) : s);

// ------------------------------------------------------------------------------------------------ custom providers

/** One model of a custom provider (the bridge's pkg/codex/providers.go; the app's CodexProviders.kt). */
export interface CodexProviderModel {
  id: string;
  name?: string | null;
  /** Context window in tokens; 0 = the provider's default, else Codex's 272K. */
  context_length?: number;
  max_output_tokens?: number;
  /** Reasoning efforts the model takes, least first; empty = no reasoning parameter is sent. */
  efforts?: string[];
  default_effort?: string;
  /** The model reads images. */
  images?: boolean;
  /** Where a fetched model's capabilities came from ("endpoint + models.dev"); not saved. */
  detected?: string;
}

/**
 * An OpenAI Responses-compatible API (Sail, OpenRouter, a gateway, a local server). Codex calls {base_url}/responses.
 * The bridge never sends the key back, only `api_key_hint`.
 */
export interface CodexProvider {
  id: string;
  name: string;
  base_url: string;
  /** Only sent when saving; blank keeps the saved key. */
  api_key?: string;
  api_key_hint?: string | null;
  /** The key is read by Codex from this environment variable on the server instead. */
  env_key?: string;
  headers?: Record<string, string>;
  query_params?: Record<string, string>;
  /** Send the Codex CLI's client name ("codex_cli_rs") instead of "antigem", for relays that only take official clients. */
  official_client?: boolean;
  /** 0 = Codex's default, -1 = never retry, otherwise 1..10. */
  max_retries?: number;
  /** A reply whose stream sends nothing for this long ends (0 = Codex's default). */
  idle_timeout_sec?: number;
  /** Context window of models that have none of their own; 0 = Codex's 272K. */
  default_context?: number;
  /** The id it had in config.toml when it was imported (chats started there keep working). */
  config_id?: string;
  models: CodexProviderModel[];
}

/** A provider set up by hand in config.toml (offered for import). */
export interface CodexConfigProvider {
  id: string;
  name: string;
  base_url: string;
  /** config.toml's model_provider is this one: every chat on Codex's own models goes to it. */
  default: boolean;
  imported: boolean;
}

/** "@provider/model" → the provider id; "" for a model of Codex's own provider. */
export function providerOf(modelId: string | null | undefined): string {
  if (!modelId || !modelId.startsWith('@')) return '';
  const i = modelId.indexOf('/');
  return i > 1 ? modelId.slice(1, i) : '';
}

/** "@provider/model" → "model"; anything else as it is. */
export function rawModel(modelId: string): string {
  return providerOf(modelId) ? modelId.slice(modelId.indexOf('/') + 1) : modelId;
}

/** "1M" / "1.5M" / "384K" / "900". */
export function tokenLabel(n: number): string {
  if (n >= 1_000_000) {
    const m = Math.round(n / 100_000) / 10;
    return Number.isInteger(m) ? `${m}M` : `${m.toFixed(1)}M`;
  }
  if (n >= 1000) return `${Math.floor((n + 500) / 1000)}K`;
  return String(n);
}

/** "1M context · 384K output", or null when the window is not known (the model's own, else the provider's default). */
export function sizeLabel(m: CodexProviderModel, p?: CodexProvider | null): string | null {
  const ctx = (m.context_length ?? 0) > 0 ? m.context_length! : (p?.default_context ?? 0) > 0 ? p!.default_context! : 0;
  if (!ctx) return null;
  return (m.max_output_tokens ?? 0) > 0 ? `${tokenLabel(ctx)} context · ${tokenLabel(m.max_output_tokens!)} output` : `${tokenLabel(ctx)} context`;
}

/** "efforts low–max" or "no reasoning". */
export function effortRangeLabel(m: CodexProviderModel): string {
  const e = m.efforts ?? [];
  if (!e.length) return 'no reasoning';
  return `efforts ${e.length === 1 ? e[0] : `${e[0]}–${e[e.length - 1]}`}`;
}
