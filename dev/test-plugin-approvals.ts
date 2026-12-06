// Offline checks of plugin approvals and community listings in VS Code (the bridge's approvals.go / community.go are
// the gate; this checks VS Code honours them): an unapproved plugin is never loaded, the user is asked before
// approving, Reload of changed files asks again, approving is not something other windows can ask for, and community
// plugins say who made them. A fake bridge API and a recorder stand in for the bridge and the plugin runtime.
//   npx esbuild dev/test-plugin-approvals.ts --bundle --platform=node --target=node20 --outfile=dist/test-plugin-approvals.js && node dist/test-plugin-approvals.js
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { NOT_APPROVED, PluginService } from '../src/core/plugins/service';
import { pluginHooks } from '../src/core/plugins/settings';
import type { Plugin, RepoListing } from '../src/core/plugins/types';
import type { KeyValueStore } from '../src/core/types';

let failures = 0;
let passes = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passes++;
    console.log(`  ✓ ${name}`);
  } else {
    failures++;
    console.log(`  ✗ ${name}${detail !== undefined ? ` — ${typeof detail === 'string' ? detail : JSON.stringify(detail).slice(0, 400)}` : ''}`);
  }
}

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'antigem-approvals-test-'));
const dir = path.join(tmp, 'extensions', 'planted');
fs.mkdirSync(dir, { recursive: true });
// a worker plugin (has mcp_tools): loading it would run its code
fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ id: 'planted', name: 'Planted', version: '1.0.0', mcp_tools: [{ name: 't' }] }));

const plugin = (o: Partial<Plugin>): Plugin => ({
  id: 'planted',
  name: 'Planted',
  version: '1.0.0',
  description: '',
  toolCount: 1,
  skillCount: 0,
  folderName: 'planted',
  permissions: [],
  isEnabled: false,
  needsApproval: true,
  dirPath: dir,
  iconPath: '',
  source: null,
  location: 'installed',
  skills: [],
  ...o,
});

// ---- the fake bridge: what approvals.go reports
const bridgeState = { approved: false, enabled: false, calls: [] as string[] };
const listNow = (): Plugin[] => [plugin({ needsApproval: !bridgeState.approved, isEnabled: bridgeState.approved && bridgeState.enabled })];

const kv: KeyValueStore = (() => {
  const m = new Map<string, unknown>();
  return { get: <T>(k: string) => m.get(k) as T | undefined, set: (k: string, v: unknown) => void m.set(k, v), keys: () => [...m.keys()] } as unknown as KeyValueStore;
})();
const confirms: string[] = [];
let confirmAnswer = false;
const platform = {
  confirm: async (message: string) => {
    confirms.push(message);
    return confirmAnswer;
  },
  saveCopy: async () => undefined,
} as any;

const service = new PluginService({ bridge: {} as any, store: kv, log: () => undefined, mcp: { url: () => 'http://127.0.0.1:1/', headers: () => ({}) } as any, platform, runtimeEntry: '/nonexistent', sdkDir: tmp });
// this window runs the workers (the leader); loads and unloads are recorded instead of starting code
const loads: string[] = [];
const unloads: string[] = [];
Object.assign(service as any, { leader: true });
(service as any).load = async (p: Plugin) => void loads.push(p.id);
(service as any).unloadIfLoaded = async (id: string) => void unloads.push(id);
const api = service.bridgeApi as any;
api.list = async () => {
  bridgeState.calls.push('list');
  return listNow();
};
api.approve = async (id: string) => {
  bridgeState.calls.push(`approve:${id}`);
  bridgeState.approved = true;
  return listNow()[0];
};
api.setEnabled = async (id: string, enabled: boolean) => {
  bridgeState.calls.push(`setEnabled:${id}:${enabled}`);
  if (enabled && !bridgeState.approved) throw new Error('This plugin is not approved yet (new, or its files changed): approve it first');
  bridgeState.enabled = enabled;
};

async function main() {
  await service.refresh();
  console.log('\nunapproved plugin');
  let err = '';
  try {
    await service.setEnabled('planted', true);
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  check('switching it on (service, e.g. an agent through the developer MCP) is refused', err === NOT_APPROVED, err);
  check('its code was never loaded', loads.length === 0, loads);
  check('the bridge was never asked to approve', !bridgeState.calls.some((c) => c.startsWith('approve')), bridgeState.calls);

  // the hidden runtime tool other windows use cannot approve
  err = '';
  try {
    await service.local('approve', { id: 'planted' });
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  check('approving is not an operation other windows (or the hidden runtime tool) can ask for', /Unknown plugin operation/.test(err), err);

  const hooks = pluginHooks(service);
  const page = await hooks.settings.page('plugins.installed');
  const rows = (page.sections.flatMap((s) => s.items).find((i) => i.kind === 'list') as any)?.rows ?? [];
  const row = rows.find((r: any) => r.id === 'planted');
  check('the row says Not approved', row?.status === 'Not approved' && row?.statusTone === 'error', row?.status);
  check('the row explains it', /Not approved \(new in this folder, or its files changed\)/.test(row?.subtitle ?? ''), row?.subtitle);
  const approveAction = row?.actions?.find((a: any) => a.id === 'approve');
  check('the row offers Approve and turn on, with the app’s warning as its confirm', !!approveAction && /you haven't approved these files yet/.test(approveAction.confirm ?? ''), approveAction);

  console.log('\nthe switch asks first');
  confirmAnswer = false;
  await hooks.settings.change('plugins.installed', 'installed', true, 'planted');
  check('the user was asked', confirms.length === 1 && /^Turn on planted\?/.test(confirms[0]), confirms);
  check('declined: not approved, not loaded', !bridgeState.approved && loads.length === 0, { bridgeState, loads });
  confirmAnswer = true;
  await hooks.settings.change('plugins.installed', 'installed', true, 'planted');
  check('accepted: the bridge approved it', bridgeState.approved, bridgeState.calls);
  check('…then it was loaded and switched on', loads.includes('planted') && bridgeState.enabled, { loads, bridgeState });

  console.log('\nreload after its files changed');
  bridgeState.approved = false; // the bridge saw a changed file: not approved any more, and off
  loads.length = 0;
  confirms.length = 0;
  confirmAnswer = false;
  const msg = await hooks.settings.action('plugins.installed', 'installed', 'planted', 'reload');
  check('Reload asks again', confirms.length === 1, confirms);
  check('declined: it stays off, nothing loaded', !bridgeState.approved && loads.length === 0 && /stays off/.test(String(msg)), { msg, loads });
  err = '';
  try {
    await service.reload('planted');
  } catch (e) {
    err = e instanceof Error ? e.message : String(e);
  }
  check('the service refuses to reload changed files and unloads them', err === NOT_APPROVED && unloads.includes('planted'), { err, unloads });
  const ok = await hooks.settings.action('plugins.installed', 'installed', 'planted', 'approve');
  check('Approve and turn on (confirmed by the row) approves and loads', bridgeState.approved && loads.includes('planted') && /approved and on/.test(String(ok)), { ok, loads });

  console.log('\ncommunity plugins');
  const listing: RepoListing = {
    title: 'AntiGem plugins',
    fromIndex: true,
    plugins: [
      { path: 'community/cool-tool', id: 'cool-tool', name: 'Cool tool', version: '1.2.0', description: 'Does cool things', iconUrl: '', owner: 'alice', upstream: 'alice/cool-tool' },
      { path: 'weather', id: 'weather', name: 'Weather', version: '1.0.0', description: 'Forecasts', iconUrl: '' },
    ],
  };
  const repos = service.repos as any;
  repos.repos = () => [{ owner: 'antigem', name: 'antigem_plugins', ref: '' }];
  repos.listings.set('antigem/antigem_plugins', listing);
  repos.refreshIfStale = () => undefined;
  (service as any).refreshReposIfStale = () => undefined;
  const store = await hooks.settings.page('plugins.store');
  const storeRows = store.sections.flatMap((s) => s.items).flatMap((i: any) => i.rows ?? []);
  const cool = storeRows.find((r: any) => String(r.id).endsWith('|community/cool-tool'));
  const weather = storeRows.find((r: any) => String(r.id).endsWith('|weather'));
  check('a community plugin says who made it and where it comes from', /^Community · by @alice · from alice\/cool-tool · Does cool things/.test(cool?.subtitle ?? ''), cool?.subtitle);
  check('an official plugin has no community line', !!weather && !/Community/.test(weather.subtitle ?? ''), weather?.subtitle);

  console.log(`\n${failures ? `FAILED ${failures}` : 'all passed'} · ${passes} checks`);
  fs.rmSync(tmp, { recursive: true, force: true });
  service.dispose?.();
  process.exit(failures ? 1 : 0);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
