// Offline test for Settings search (src/core/settingsIndex.ts + shared/settingsSearch.ts): the walk from the root
// (page links, settings with their way there, lists' rows left out, skipped / failing / slow pages, extra pages, the same
// page linked twice) and the matching (every word, label first).
//   npx esbuild dev/test-settings-search.ts --bundle --platform=node --target=node20 --format=esm --outfile=dist/test-settings-search.mjs && node dist/test-settings-search.mjs
import assert from 'node:assert/strict';
import type { SettingsPage } from '../shared/protocol';
import { buildSettingsIndex, searchIndex } from '../src/core/settingsIndex';

const pages: Record<string, SettingsPage> = {
  root: {
    id: 'root',
    title: 'Settings',
    sections: [
      { id: 'a', title: '', items: [{ kind: 'page', id: 'claude', label: 'Claude Code', description: 'Online' }, { kind: 'page', id: 'plugins.store', label: 'Plugin store' }, { kind: 'page', id: 'agy', label: 'Antigravity' }] },
    ],
  },
  claude: {
    id: 'claude',
    title: 'Claude Code',
    sections: [
      {
        id: 'perm',
        title: 'Permissions',
        items: [
          { kind: 'select', id: 'claude.mode', label: 'Permission mode', description: 'How Claude asks', value: 'default', options: [{ value: 'plan', label: 'Plan mode' }] },
          { kind: 'list', id: 'claude.mcp', label: 'MCP servers', rows: [{ id: 'my-secret-server', title: 'my-secret-server' }] as never },
          { kind: 'page', id: 'claude.advanced', label: 'Advanced' },
        ],
      },
    ],
  },
  'claude.advanced': { id: 'claude.advanced', title: 'Advanced', sections: [{ id: 'x', title: '', items: [{ kind: 'toggle', id: 'claude.thinking', label: 'Always think', value: false }, { kind: 'page', id: 'claude', label: 'Claude Code' }] }] },
  stem: { id: 'stem', title: 'STEM & diagrams', sections: [{ id: 's', title: '', items: [{ kind: 'toggle', id: 'stem.on.chem', label: 'Chemistry', value: true }] }] },
};
const built: string[] = [];
const entries = await buildSettingsIndex({
  build: async (id) => {
    built.push(id);
    if (id === 'agy') throw new Error('offline');
    const p = pages[id];
    if (!p) throw new Error(`no ${id}`);
    return p;
  },
  skip: (id) => id === 'never',
  extra: [{ id: 'stem', title: 'STEM & diagrams' }],
});
const labels = entries.map((e) => `${e.trail.join(' › ')}|${e.label}|${e.item ?? '-'}`).sort();
assert.ok(!built.includes('plugins.store'), 'the store is never built');
assert.ok(labels.includes('|Claude Code|-'));
assert.ok(labels.includes('Claude Code|Permission mode|claude.mode'));
assert.ok(labels.includes('Claude Code|Advanced|-'));
assert.ok(labels.includes('Claude Code › Advanced|Always think|claude.thinking'));
assert.ok(labels.includes('STEM & diagrams|Chemistry|stem.on.chem'));
assert.ok(labels.includes('|Plugin store|-'), 'its link is still found');
assert.ok(labels.includes('Claude Code|MCP servers|claude.mcp'));
assert.ok(!labels.some((l) => l.includes('my-secret-server')), "a list's rows (user data) are left out");
// Claude Code linked from the root and from Advanced: once, the shorter way
assert.equal(entries.filter((e) => e.label === 'Claude Code' && !e.item).length, 1);
assert.equal(entries.find((e) => e.item === 'claude.mode')!.description, 'How Claude asks Plan mode');
// matching
const r = (q: string) => searchIndex(entries, q).map((e) => e.label);
// (the section "Permissions" matches its rows too; the label match comes first)
assert.deepEqual(r('permission'), ['Permission mode', 'Advanced', 'MCP servers']);
assert.deepEqual(r('plan'), ['Permission mode']);
assert.deepEqual(r('claude think'), ['Always think']);
assert.equal(r('claude')[0], 'Claude Code');
assert.deepEqual(r('nothing like this'), []);
assert.deepEqual(r('   '), []);
// a slow page is given up on, the rest goes on
const slow = await buildSettingsIndex({
  build: (id) => (id === 'claude' ? new Promise<SettingsPage>(() => undefined) : Promise.resolve(pages[id])),
});
assert.ok(slow.some((e) => e.label === 'Claude Code' && !e.item));
assert.ok(!slow.some((e) => e.item === 'claude.mode'));
console.log('all settings search checks passed');
