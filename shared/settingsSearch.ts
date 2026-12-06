// Settings search: matching (shared by the webview, which filters as the user types, and the host's tests).
import type { SettingsIndexEntry } from './protocol';

/** Results for query: every word must match (label, description, section, the way there); label matches first. */
export function searchIndex(entries: SettingsIndexEntry[], query: string, limit = 40): SettingsIndexEntry[] {
  const q = query.toLowerCase().trim().split(/\s+/).filter(Boolean);
  if (!q.length) return [];
  const scored: { e: SettingsIndexEntry; score: number }[] = [];
  for (const e of entries) {
    const label = e.label.toLowerCase();
    const hay = `${label} ${(e.description ?? '').toLowerCase()} ${(e.section ?? '').toLowerCase()} ${e.trail.join(' ').toLowerCase()}`;
    if (!q.every((w) => hay.includes(w))) continue;
    const all = q.join(' ');
    const score = (label.startsWith(all) ? 4 : 0) + (label.includes(all) ? 2 : 0) + q.filter((w) => label.includes(w)).length + (e.item ? 0 : 0.5) - e.trail.length * 0.1;
    scored.push({ e, score });
  }
  return scored
    .sort((a, b) => b.score - a.score || a.e.label.localeCompare(b.e.label))
    .slice(0, limit)
    .map((x) => x.e);
}
