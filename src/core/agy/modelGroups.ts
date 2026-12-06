// Antigravity model details this proto copy does not know (the app's AgyModelService.groupedModels / contextLimitOf):
// the hub's thinking-level families ("Gemini 4 Hydrogen": Low … Extra High) and each model's compaction limit.
import { rawFields } from './proto';

/** A family the hub groups by thinking level: key "gemini-4-hydrogen", its name and its levels ("xhigh", "Extra High"). */
export interface ModelFamilyGroup {
  key: string;
  name: string;
  levels: { key: string; name: string }[];
}

const utf8 = new TextDecoder();

/**
 * `FetchAvailableModelsResponse.grouped_models` (field 16; field 1 of GetAvailableModelsResponse): map<string, {1:
 * display_name, 2: repeated {1: thinking_suffix, 2: thinking_display_name}}>. Field numbers read from agy 1.5.20 by
 * the app. Empty on a hub without it, or when unreadable.
 */
export function groupedModels(raw: Uint8Array): ModelFamilyGroup[] {
  try {
    const inner = rawFields(raw).find((f) => f.id === 1 && f.payload)?.payload;
    if (!inner) return [];
    const out: ModelFamilyGroup[] = [];
    for (const entry of rawFields(inner)) {
      if (entry.id !== 16 || !entry.payload) continue;
      let key = '';
      let value: Uint8Array | null = null;
      for (const e of rawFields(entry.payload)) {
        if (e.id === 1 && e.payload) key = utf8.decode(e.payload);
        else if (e.id === 2 && e.payload) value = e.payload;
      }
      let name = '';
      const levels: { key: string; name: string }[] = [];
      if (value)
        for (const g of rawFields(value)) {
          if (g.id === 1 && g.payload) name = utf8.decode(g.payload);
          else if (g.id === 2 && g.payload) {
            let suffix = '';
            let levelName = '';
            for (const l of rawFields(g.payload)) {
              if (l.id === 1 && l.payload) suffix = utf8.decode(l.payload);
              else if (l.id === 2 && l.payload) levelName = utf8.decode(l.payload);
            }
            if (suffix.trim()) levels.push({ key: suffix, name: levelName.trim() || suffix });
          }
        }
      if (key.trim() && levels.length) out.push({ key, name, levels });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * The most context Antigravity lets a chat with this model use before compacting it: `max_token_limit` of the
 * model's checkpoint settings (256k for Gemini 3.8 Flash, 512k for Gemini 4 Hydrogen; the hub reports the same number
 * in a chat's context reading). 0 when the model has none.
 */
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function contextLimitOf(details: any): number {
  const json = details?.model_experiments?.experiments?.CASCADE_USE_EXPERIMENT_CHECKPOINTER?.string_value;
  if (typeof json !== 'string' || !json.trim()) return 0;
  try {
    const n = Number(JSON.parse(json)?.max_token_limit);
    return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
  } catch {
    return 0;
  }
}

/** Thinking levels low to high (sorting a family's levels); one not known here goes last. */
export function levelRank(level: string | null | undefined): number {
  switch ((level ?? '').toLowerCase()) {
    case 'minimal':
      return 0;
    case 'low':
      return 1;
    case 'medium':
    case 'med':
      return 2;
    case 'high':
      return 3;
    case 'xhigh':
    case 'extra high':
      return 4;
    case 'max':
      return 5;
    default:
      return 6;
  }
}
