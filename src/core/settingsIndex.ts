// Settings search (the app's ui/settings/search, docs/app-parity/05 § E). The app tags its rows at build time; here the
// host's settings pages are already data, so the index is made at run time: walk the pages from the root (each one
// built the way it is when the user opens it), keep every page link and every setting with its page and the way there.
// The webview adds its own pages (Themes, Appearance, Pets, Teams) and filters as the user types; a result opens its page,
// scrolls to the setting and flashes it.
// Left out: pages that fetch from the internet or list the user's own data (the plugin store, the MCP catalog, chat
// history), the rows of lists (each server, plugin, provider: user data), and guides (local doc pages).
import type { SettingItem, SettingsIndexEntry, SettingsPage } from '../../shared/protocol';

export { searchIndex } from '../../shared/settingsSearch';

/** Pages never built for the index (network or the user's own data). */
const SKIP = new Set(['plugins.store', 'agy.mcp.catalog', 'memory.history']);
const MAX_PAGES = 120;
const MAX_DEPTH = 4;
const PAGE_MS = 5_000;
const TOTAL_MS = 25_000;
const AT_ONCE = 4;

export interface IndexOptions {
  build(page: string): Promise<SettingsPage>;
  /** A page that can't be built now (its agent is offline): left out without trying. */
  skip?(page: string): boolean;
  /** Pages the root doesn't link but the view's own root rows do ("STEM & diagrams"): walked too. */
  extra?: { id: string; title: string }[];
  now?(): number;
}

/** Text of an item a search can match (its label and description; a select's options too). */
function words(it: SettingItem): string | null {
  const d = 'description' in it && it.description ? it.description : '';
  const extra = it.kind === 'select' || it.kind === 'checklist' ? it.options.map((o) => o.label).join(' ') : '';
  return [d, extra].filter(Boolean).join(' ') || null;
}

/** Every page link and setting reachable from the root (breadth first, a few pages at a time). */
export async function buildSettingsIndex(o: IndexOptions): Promise<SettingsIndexEntry[]> {
  const now = o.now ?? Date.now;
  const end = now() + TOTAL_MS;
  const out: SettingsIndexEntry[] = [];
  const seen = new Set<string>(['root', ...(o.extra ?? []).map((x) => x.id)]);
  let level: { id: string; trail: string[] }[] = [{ id: 'root', trail: [] }, ...(o.extra ?? []).map((x) => ({ id: x.id, trail: [] }))];
  let built = 0;
  for (let depth = 0; depth <= MAX_DEPTH && level.length && now() < end; depth++) {
    const next: { id: string; trail: string[] }[] = [];
    for (let i = 0; i < level.length && built < MAX_PAGES && now() < end; i += AT_ONCE) {
      const batch = level.slice(i, i + AT_ONCE).filter((p) => !o.skip?.(p.id));
      built += batch.length;
      const pages = await Promise.all(
        batch.map((p) =>
          Promise.race([o.build(p.id), new Promise<null>((r) => setTimeout(() => r(null), PAGE_MS))])
            .catch(() => null)
            .then((page) => ({ p, page })),
        ),
      );
      for (const { p, page } of pages) {
        if (!page || page.error) continue;
        const title = p.id === 'root' ? '' : page.title;
        const trail = title ? [...p.trail, title] : p.trail;
        for (const s of page.sections)
          for (const it of s.items) {
            if (it.kind === 'page') {
              if (it.id.startsWith('local:')) continue;
              out.push({ page: it.id, pageTitle: it.label, trail, item: null, label: it.label, description: it.description ?? null, section: s.title || null });
              if (!SKIP.has(it.id) && !seen.has(it.id)) {
                seen.add(it.id);
                next.push({ id: it.id, trail });
              }
              continue;
            }
            // a list's rows are the user's own things: only the list itself
            if (!it.label?.trim() || p.id === 'root') continue;
            out.push({ page: p.id, pageTitle: page.title, trail, item: it.id, label: it.label, description: words(it), section: s.title || null });
          }
      }
    }
    level = next;
  }
  // the same page linked from two places: once (the shorter way)
  const key = (e: SettingsIndexEntry) => `${e.page}\u0000${e.item ?? ''}\u0000${e.label}`;
  const best = new Map<string, SettingsIndexEntry>();
  for (const e of out) {
    const k = key(e);
    const had = best.get(k);
    if (!had || e.trail.length < had.trail.length) best.set(k, e);
  }
  return [...best.values()];
}
