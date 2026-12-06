// Settings → Codex → Custom providers (port of the app's CodexProvidersPage.kt): OpenAI Responses-compatible APIs
// whose models show up in the Codex model picker next to ChatGPT's ("@provider/model"). A chat on one runs with that
// provider's endpoint, key and model sizes (the bridge passes them to Codex per chat, pkg/codex/providers.go);
// config.toml, the ChatGPT login and other chats are not changed. Presets, the editor (connection, models with their
// sizes, efforts and images, headers, official client identity, query parameters, key variable, retries, timeout),
// connection test, the endpoint's model list with a picker, import of config.toml's own providers, removal.
import type { SettingFormField, SettingItem, SettingListRow, SettingsPage, SettingsSection } from '../../../shared/protocol';
import { Cached } from '../agy/settingsKit';
import type { CodexProviderTestResult } from './client';
import type { CodexBackend } from './CodexBackend';
import { effortRangeLabel, errText, sizeLabel, type CodexConfigProvider, type CodexProvider, type CodexProviderModel } from './util';

const AGENT = 'CODEX' as const;
const PAGE = 'codex.providers';
/** The page waits this long for the providers (config.toml's need Codex, which may have to start). */
const PAGE_WAIT_MS = 8_000;

/** Reasoning efforts Codex knows, least first. */
const EFFORTS = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/** A starting point for a popular endpoint; everything stays editable (and testable) afterwards. */
const PRESETS: { id: string; label: string; note: string; provider: Partial<CodexProvider> }[] = [
  { id: 'sail', label: 'Sail', note: "Sail Research's OpenAI-compatible API.", provider: { name: 'Sail', base_url: 'https://api.sailresearch.com/v1' } },
  { id: 'openrouter', label: 'OpenRouter', note: 'Hundreds of models with one key (its Responses API is in beta).', provider: { name: 'OpenRouter', base_url: 'https://openrouter.ai/api/v1' } },
  { id: 'ollama', label: 'Ollama', note: 'Ollama on this computer or your network.', provider: { name: 'Ollama', base_url: 'http://127.0.0.1:11434/v1' } },
  { id: 'lmstudio', label: 'LM Studio', note: "LM Studio's local server.", provider: { name: 'LM Studio', base_url: 'http://127.0.0.1:1234/v1' } },
  { id: 'custom', label: 'Custom', note: "Any endpoint that serves OpenAI's Responses API.", provider: {} },
];

/** "128k" / "1.5m" / "200000" → tokens; blank → 0; null when it is not a number. */
function parseTokens(text: string | undefined): number | null {
  const t = (text ?? '').trim().toLowerCase().replace(/[,_]/g, '');
  if (!t) return 0;
  const mult = t.endsWith('m') ? 1_000_000 : t.endsWith('k') ? 1000 : 1;
  const n = Number(t.replace(/[km]+$/, ''));
  if (!Number.isFinite(n) || n < 0) return null;
  return Math.floor(n * mult);
}

/** "name<separator>value" lines → a map; the first line that is not like that is an error. */
function parsePairs(text: string | undefined, sep: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of (text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const i = line.indexOf(sep);
    if (i <= 0) throw new Error(`This line is not valid: ${line}`);
    out[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return out;
}

const pairsText = (h: Record<string, string> | undefined, sep: string) =>
  Object.entries(h ?? {})
    .map(([k, v]) => `${k}${sep}${v}`)
    .join('\n');

/** One model per line: `id | name | context | max output | efforts (the default with *) | images`. */
function modelsText(models: CodexProviderModel[]): string {
  return models
    .map((m) => {
      const efforts = (m.efforts ?? []).map((e) => (e === m.default_effort ? `${e}*` : e)).join(' ');
      const cols = [m.id, m.name ?? '', (m.context_length ?? 0) > 0 ? String(m.context_length) : '', (m.max_output_tokens ?? 0) > 0 ? String(m.max_output_tokens) : '', efforts, m.images ? 'images' : ''];
      while (cols.length > 1 && !cols[cols.length - 1]) cols.pop();
      return cols.join(' | ');
    })
    .join('\n');
}

function parseModels(text: string | undefined, old: CodexProviderModel[]): CodexProviderModel[] {
  const out: CodexProviderModel[] = [];
  for (const line of (text ?? '').split('\n').map((l) => l.trim()).filter(Boolean)) {
    const [id, name, ctx, maxOut, effortCol, imagesCol] = line.split('|').map((c) => c.trim());
    if (!id || out.some((m) => m.id === id)) continue;
    if (/\s/.test(id)) throw new Error(`Model id "${id}" must not contain spaces`);
    const context = parseTokens(ctx);
    const output = parseTokens(maxOut);
    if (context == null) throw new Error(`Model ${id}: the context window must be a number (e.g. 128k)`);
    if (output == null) throw new Error(`Model ${id}: the max output must be a number (e.g. 8k)`);
    let def = '';
    const efforts: string[] = [];
    for (const raw of (effortCol ?? '').toLowerCase().split(/[\s,]+/).filter(Boolean)) {
      const e = raw.replace(/\*$/, '');
      if (!EFFORTS.includes(e)) throw new Error(`Model ${id}: "${e}" is not a reasoning effort (${EFFORTS.join(', ')})`);
      if (raw.endsWith('*')) def = e;
      if (!efforts.includes(e)) efforts.push(e);
    }
    efforts.sort((a, b) => EFFORTS.indexOf(a) - EFFORTS.indexOf(b));
    const prev = old.find((m) => m.id === id);
    out.push({
      ...(prev ?? {}),
      id,
      name: name || null,
      context_length: context,
      max_output_tokens: output,
      efforts,
      default_effort: def,
      images: /^(images?|yes|y|true)$/i.test(imagesCol ?? ''),
    });
  }
  return out;
}

/** "GLM 5.3 (glm-5.3 · 1M context · efforts low–high · images)". */
function modelLine(m: CodexProviderModel, p: CodexProvider | null, unknown = 'context unknown (272K assumed)'): string {
  return [m.name?.trim() ? m.id : null, sizeLabel(m, p) ?? unknown, effortRangeLabel(m), m.images ? 'images' : null].filter(Boolean).join(' · ');
}

export class CodexProviders {
  /** config.toml's own providers (GET ?detect=1 starts Codex when it is not running); also refreshes the list. */
  private detect: Cached<{ configProviders: CodexConfigProvider[]; configDefault: string | null }>;
  private busy = new Map<string, string>();
  /** The last connection test of each provider (its row's status chip). */
  private results = new Map<string, CodexProviderTestResult>();
  /** The last model-list fetch: its models (the picker) or its error. */
  private fetched: { providerId: string; models: CodexProviderModel[]; error: string | null; picked: Set<string>; query: string } | null = null;
  /** A provider saved just now: offer to restart Codex (open chats keep the settings they were loaded with). */
  private saved: string | null = null;
  private importing: string | null = null;

  constructor(
    private b: CodexBackend,
    private changed: () => void,
  ) {
    this.detect = new Cached(
      async () => {
        const r = await this.b.client.providers(true);
        this.b.setProviders(r.providers);
        return { configProviders: r.configProviders ?? [], configDefault: r.configDefault };
      },
      () => this.changed(),
      60_000,
    );
  }

  static owns(page: string): boolean {
    return page === PAGE;
  }

  private section(id: string, items: SettingItem[], description: string | null = null): SettingsSection {
    return { id, title: '', agent: AGENT, description, items };
  }

  /** The editor (the app's ProviderEditor) as a form; `p` = the saved provider or a preset. */
  private form(p: Partial<CodexProvider>): SettingFormField[] {
    const retries = p.max_retries ?? 0;
    return [
      { id: 'name', label: 'Name', kind: 'text', value: p.name ?? '', required: true },
      {
        id: 'base_url',
        label: "Base URL (Codex sends requests to <base URL>/responses, OpenAI's Responses API; it usually ends in /v1)",
        kind: 'text',
        value: p.base_url ?? '',
        placeholder: 'https://api.example.com/v1',
        required: true,
      },
      {
        id: 'api_key',
        label: p.api_key_hint ? `API key (blank: unchanged, ${p.api_key_hint})` : 'API key (leave it empty for a local server that needs no key)',
        kind: 'password',
        value: '',
        placeholder: 'sk-…',
      },
      {
        id: 'models',
        label: 'Models, one per line: id | name | context | max output | reasoning efforts (the default with *) | images. They appear in the Codex model picker; no efforts = no reasoning setting is sent.',
        kind: 'multiline',
        value: modelsText(p.models ?? []),
        placeholder: 'deepseek-ai/DeepSeek-V4.1-Flash | DeepSeek V4.1 Flash | 128k | 8k | low medium* high | images',
      },
      { id: 'default_context', label: 'Context window of models without one', kind: 'text', value: (p.default_context ?? 0) > 0 ? String(p.default_context) : '', placeholder: 'e.g. 128k (blank: 272K)' },
      { id: 'headers', label: 'Headers (Name: value, one per line)', kind: 'multiline', value: pairsText(p.headers, ': '), placeholder: 'HTTP-Referer: https://example.com\nX-Title: AntiGem' },
      {
        id: 'official_client',
        label: 'Official Codex client identity: sends codex_cli_rs as the client name (originator and User-Agent) instead of antigem. Turn on for relays that only accept official Codex clients.',
        kind: 'toggle',
        value: p.official_client ? 'true' : 'false',
      },
      { id: 'query_params', label: 'Query parameters (name=value, one per line)', kind: 'multiline', value: pairsText(p.query_params, '='), placeholder: 'api-version=2025-04-01-preview' },
      {
        id: 'env_key',
        label: 'Key from an environment variable (optional): its name on the server, e.g. SAIL_API_KEY. Used when no key is saved here.',
        kind: 'text',
        value: p.env_key ?? '',
        placeholder: 'SAIL_API_KEY',
      },
      // blank = Codex's default, 0 = never retry, 1..10
      { id: 'max_retries', label: 'Retries when a request fails (0 = never)', kind: 'text', value: retries > 0 ? String(retries) : retries < 0 ? '0' : '', placeholder: "Codex's default" },
      { id: 'idle_timeout_sec', label: 'Stream idle timeout (seconds)', kind: 'text', value: (p.idle_timeout_sec ?? 0) > 0 ? String(p.idle_timeout_sec) : '', placeholder: "Codex's default" },
    ];
  }

  /** The provider as the form gives it, or the first problem with it (the app's ProviderEditor.build). */
  private fromForm(v: Record<string, string>, base: Partial<CodexProvider>): CodexProvider {
    const name = (v.name ?? '').trim();
    const baseUrl = (v.base_url ?? '').trim();
    if (!name) throw new Error('Enter a name');
    if (!/^https?:\/\/\S+$/.test(baseUrl)) throw new Error('Enter an http(s) base URL, e.g. https://api.example.com/v1');
    const headers = parsePairs(v.headers, ':');
    const query = parsePairs(v.query_params, '=');
    const rawRetries = (v.max_retries ?? '').trim();
    if (rawRetries && (!/^\d+$/.test(rawRetries) || Number(rawRetries) > 10)) throw new Error('Retries must be a number from 0 to 10.');
    const rawIdle = (v.idle_timeout_sec ?? '').trim();
    if (rawIdle && !/^\d+$/.test(rawIdle)) throw new Error('The timeout must be a number of seconds.');
    const defCtx = parseTokens(v.default_context);
    if (defCtx == null) throw new Error('The context window must be a number (e.g. 128k).');
    const envKey = (v.env_key ?? '').trim();
    if (envKey && !/^[A-Za-z_][A-Za-z0-9_]*$/.test(envKey)) throw new Error(`"${envKey}" is not an environment variable name`);
    const { api_key_hint: _h, ...rest } = base;
    return {
      ...rest,
      id: base.id ?? '',
      name,
      base_url: baseUrl,
      // blank keeps the saved key
      api_key: (v.api_key ?? '').trim() || undefined,
      env_key: envKey,
      headers,
      query_params: query,
      official_client: v.official_client === 'true',
      // 0 (blank) = Codex's default, -1 = never retry
      max_retries: !rawRetries ? 0 : Number(rawRetries) === 0 ? -1 : Number(rawRetries),
      idle_timeout_sec: rawIdle ? Number(rawIdle) : 0,
      default_context: defCtx,
      models: parseModels(v.models, base.models ?? []),
    };
  }

  // ------------------------------------------------------------------ page

  async page(): Promise<SettingsPage> {
    const done = await this.detect.ensure(PAGE_WAIT_MS);
    return this.pageOf(!done);
  }

  private pageOf(loading: boolean): SettingsPage {
    const b = this.b;
    const providers = b.providers;
    const sections: SettingsSection[] = [];
    const about: SettingItem[] = [
      {
        kind: 'info',
        id: 'about',
        label: 'Other OpenAI-compatible APIs',
        value: '',
        tone: 'muted',
        description:
          "Run Codex chats on any API that serves OpenAI's Responses API: Sail, OpenRouter, a company gateway or a model on your computer. Their models appear in the Codex model picker next to ChatGPT's. ChatGPT chats keep your login, and config.toml is not changed.",
      },
    ];
    if (this.detect.error) about.push({ kind: 'info', id: 'error', label: 'Could not read the providers', value: '', tone: 'error', description: this.detect.error });
    about.push({ kind: 'button', id: 'refresh', label: 'Refresh' });
    sections.push(this.section('about', about));

    // ---- providers set up by hand in config.toml
    for (const cp of (this.detect.value?.configProviders ?? []).filter((c) => !c.imported)) {
      const busy = this.importing != null;
      const items: SettingItem[] = [
        {
          kind: 'info',
          id: `config:${cp.id}`,
          label: `config.toml has a provider set up by hand: ${cp.name || cp.id}`,
          value: cp.base_url,
          tone: 'warn',
          description: [
            cp.default ? "config.toml makes it Codex's default: chats on Codex's own models go to it instead of your ChatGPT login." : null,
            'Importing copies it here, with its key and models. Chats you started on it keep working, and its table stays in config.toml, so codex in the terminal works as before.',
          ]
            .filter(Boolean)
            .join(' '),
        },
        { kind: 'button', id: `import:${cp.id}`, label: this.importing === cp.id ? 'Importing…' : 'Import it', disabled: busy },
      ];
      if (cp.default) items.push({ kind: 'button', id: `importChatgpt:${cp.id}`, label: 'Import, and use ChatGPT by default again', disabled: busy });
      sections.push(this.section(`config:${cp.id}`, items));
    }

    // ---- saved just now: open chats keep the settings they were loaded with until Codex restarts
    const saved = this.saved ? b.provider(this.saved) : undefined;
    if (saved) {
      sections.push(
        this.section('saved', [
          {
            kind: 'info',
            id: 'saved',
            label: `Saved ${saved.name}`,
            value: '',
            tone: 'ok',
            description: 'New chats use it right away. Chats already open on it keep the settings they were loaded with until Codex restarts. Restarting Codex ends replies that are running.',
          },
          { kind: 'button', id: 'restartCodex', label: 'Restart Codex now', style: 'primary', confirm: 'Restart Codex? Replies that are running end.' },
          { kind: 'button', id: 'later', label: 'Later' },
        ]),
      );
    }

    // ---- quick start: one button per preset
    sections.push(
      this.section(
        'add',
        PRESETS.map((p) => ({ kind: 'button' as const, id: `add:${p.id}`, label: `+ ${p.label}`, description: p.note, form: this.form(p.provider) })),
        'Add a provider: pick a preset or add your own endpoint. After it is saved, its model list is fetched from the endpoint for you to pick from.',
      ),
    );

    // ---- the providers
    const rows: SettingListRow[] = providers.map((p) => {
      const busy = this.busy.get(p.id);
      const res = this.results.get(p.id);
      const headers = Object.keys(p.headers ?? {}).length;
      const query = Object.keys(p.query_params ?? {});
      const retries = p.max_retries ?? 0;
      const badges = [
        p.api_key_hint ? `key ${p.api_key_hint}` : p.env_key ? `key from ${p.env_key}` : 'no key',
        headers ? `${headers} header${headers === 1 ? '' : 's'}` : null,
        p.official_client ? 'official client' : null,
        query.length ? `?${query.join('&')}` : null,
        retries < 0 ? 'no retries' : retries > 0 ? `retries: ${retries}` : null,
        p.config_id ? 'from config.toml' : null,
      ].filter(Boolean);
      const models = p.models.length
        ? `Models (${p.models.length}): ` +
          p.models
            .slice(0, 5)
            .map((m) => `${m.name?.trim() || m.id} (${modelLine(m, p)})`)
            .join('; ') +
          (p.models.length > 5 ? `; +${p.models.length - 5} more` : '')
        : 'Models (0): none yet. Edit to add model ids, or fetch them from the endpoint.';
      const testForm: SettingFormField[] = p.models.length
        ? [{ id: 'model', label: 'Sends one short message to', kind: 'select', value: p.models[0].id, options: p.models.map((m) => ({ value: m.id, label: m.name?.trim() || m.id })) }]
        : [{ id: 'model', label: 'Sends one short message to this model', kind: 'text', value: '', placeholder: 'model id', required: true }];
      return {
        id: p.id,
        title: p.name,
        subtitle: `${p.base_url}\n${badges.join(' · ')}\n${models}`,
        status: busy ?? (res ? (res.ok ? `Connected · ${res.latency_ms ?? 0} ms` : 'Connection failed') : null),
        statusTone: busy ? 'warn' : res ? (res.ok ? 'ok' : 'error') : null,
        actions: busy
          ? []
          : [
              { id: 'edit', label: 'Edit', form: this.form(p) },
              { id: 'test', label: 'Test connection', form: testForm },
              { id: 'fetch', label: 'Fetch models from the endpoint' },
              { id: 'remove', label: 'Remove', danger: true, confirm: `Remove ${p.name}? Its key and models are deleted here. Chats on it cannot continue until it is added again.` },
            ],
      };
    });
    sections.push(
      this.section(
        'providers',
        [{ kind: 'list', id: 'providers', label: 'Providers', rows, emptyText: 'No custom providers yet. Pick a preset above or add your own endpoint.' }],
        'Changes apply to new chats right away, and to chats already open after Codex restarts.',
      ),
    );

    // ---- the endpoint's model list (the app's FetchedModelsDialog)
    const f = this.fetched;
    const fp = f ? b.provider(f.providerId) : undefined;
    if (f && fp) sections.push(this.section('fetched', this.fetchedItems(f, fp)));
    return { id: PAGE, title: 'Custom providers', sections, loading: loading || this.detect.loading };
  }

  private fetchedItems(f: NonNullable<CodexProviders['fetched']>, p: CodexProvider): SettingItem[] {
    const items: SettingItem[] = [];
    if (f.error || !f.models.length) {
      items.push({ kind: 'info', id: 'fetchError', label: 'Could not fetch the models', value: '', tone: 'error', description: f.error ?? 'The endpoint listed no models.' });
      items.push({ kind: 'button', id: 'closeFetched', label: 'Close' });
      return items;
    }
    const have = new Set(p.models.map((m) => m.id));
    const q = f.query.trim().toLowerCase();
    const fresh = f.models.filter((m) => !have.has(m.id));
    const shown = fresh.filter((m) => !q || m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q));
    if (f.models.length > 8) items.push({ kind: 'text', id: 'fetchedQuery', label: 'Search models', value: f.query, placeholder: 'Search (Enter)' });
    const added = f.models.length - fresh.length;
    items.push({
      kind: 'checklist',
      id: 'fetchedPick',
      label: `${p.name}: ${f.models.length} models`,
      description: [
        'Each model with its context size, reasoning efforts and image support (from the list and from models.dev).',
        added ? `${added} already added.` : null,
        q && shown.length < fresh.length ? `${shown.length} of ${fresh.length} new models match.` : null,
      ]
        .filter(Boolean)
        .join(' '),
      values: shown.filter((m) => f.picked.has(m.id)).map((m) => m.id),
      options: shown.slice(0, 400).map((m) => ({ value: m.id, label: m.name?.trim() || m.id, description: modelLine(m, null, 'context unknown') })),
    });
    if (shown.length) {
      items.push({ kind: 'button', id: 'selectAll', label: 'Select all' });
      items.push({ kind: 'button', id: 'selectNone', label: 'None' });
    }
    items.push({
      kind: 'button',
      id: 'addPicked',
      label: f.picked.size ? `Add ${f.picked.size}` : 'Update details',
      style: 'primary',
      description: 'Also fills in what the models you have already lack (context size, efforts, images).',
    });
    items.push({ kind: 'button', id: 'closeFetched', label: 'Close' });
    return items;
  }

  // ------------------------------------------------------------------ edits

  async change(id: string, value: unknown): Promise<void> {
    const f = this.fetched;
    if (!f) return;
    if (id === 'fetchedQuery') f.query = String(value ?? '');
    else if (id === 'fetchedPick' && Array.isArray(value)) {
      // the ticks of the models shown; picks hidden by the search stay
      const q = f.query.trim().toLowerCase();
      for (const m of f.models) if (!q || m.id.toLowerCase().includes(q) || (m.name ?? '').toLowerCase().includes(q)) f.picked.delete(m.id);
      for (const v of value) f.picked.add(String(v));
    } else return;
    this.changed();
  }

  async action(id: string, rowId?: string, actionId?: string, values?: Record<string, string>): Promise<string | void> {
    const b = this.b;
    if (id === 'refresh') {
      await this.detect.reload(PAGE_WAIT_MS);
      this.changed();
      if (this.detect.error) throw new Error(this.detect.error);
      return;
    }
    if (id === 'later') {
      this.saved = null;
      this.changed();
      return;
    }
    if (id === 'restartCodex') {
      this.saved = null;
      this.changed();
      await b.restartServer();
      return 'Codex restarted';
    }
    if (id.startsWith('import:') || id.startsWith('importChatgpt:')) return this.importConfig(id.slice(id.indexOf(':') + 1), id.startsWith('importChatgpt:'));
    if (id.startsWith('add:') && values) {
      const preset = PRESETS.find((p) => `add:${p.id}` === id);
      const p = this.fromForm(values, { ...(preset?.provider ?? {}), id: '' });
      const saved = await b.client.saveProvider(p);
      await b.loadProviders();
      this.changed();
      // no models yet: the endpoint's list, to pick from (the app's editor fetches before saving)
      const added = saved?.id ? b.provider(saved.id) : undefined;
      if (added && !added.models.length) await this.fetch(added);
      return `Added ${p.name}`;
    }
    if (id === 'closeFetched') {
      this.fetched = null;
      this.changed();
      return;
    }
    if (id === 'selectAll' || id === 'selectNone') {
      const f = this.fetched;
      const p = f ? b.provider(f.providerId) : undefined;
      if (!f || !p) return;
      const q = f.query.trim().toLowerCase();
      for (const m of f.models) {
        if (q && !m.id.toLowerCase().includes(q) && !(m.name ?? '').toLowerCase().includes(q)) continue;
        if (id === 'selectAll' && !p.models.some((x) => x.id === m.id)) f.picked.add(m.id);
        else f.picked.delete(m.id);
      }
      this.changed();
      return;
    }
    if (id === 'addPicked') return this.addPicked();
    if (id !== 'providers' || !rowId) return;
    const p = b.provider(rowId);
    if (!p) return;
    switch (actionId) {
      case 'edit': {
        if (!values) return;
        const next = this.fromForm(values, p);
        await this.work(p.id, 'Saving…', () => b.client.saveProvider(next));
        this.results.delete(p.id);
        // open chats keep the settings they were loaded with: offer to restart Codex
        this.saved = p.id;
        this.changed();
        return `Saved ${next.name}`;
      }
      case 'test': {
        const model = (values?.model ?? p.models[0]?.id ?? '').trim();
        this.results.delete(p.id);
        const res = await this.work(p.id, 'Testing…', () => b.client.testProvider(p, model).catch((e): CodexProviderTestResult => ({ error: errText(e) || 'Failed' })));
        this.results.set(p.id, res);
        this.changed();
        if (res.ok) return `${p.name}: connected · ${res.latency_ms ?? 0} ms · ${res.model || model} answered: "${(res.reply ?? '').slice(0, 60) || '…'}"`;
        throw new Error(`${p.name}: connection failed: ${res.error || 'no answer'}${res.hint ? `. ${res.hint}` : ''}${res.url ? ` (${res.url})` : ''}`);
      }
      case 'fetch':
        await this.fetch(p);
        return this.fetched?.models.length ? `${this.fetched.models.length} models: pick them below` : undefined;
      case 'remove':
        await this.work(p.id, 'Removing…', () => b.client.deleteProvider(p.id));
        if (this.fetched?.providerId === p.id) this.fetched = null;
        if (this.saved === p.id) this.saved = null;
        this.results.delete(p.id);
        this.changed();
        return `Removed ${p.name}`;
    }
  }

  /** Reads the endpoint's model list with the saved settings and keeps it for the picker. */
  private async fetch(p: CodexProvider) {
    let models: CodexProviderModel[] = [];
    let error: string | null = null;
    try {
      models = await this.work(p.id, 'Fetching models…', () => this.b.client.fetchProviderModels(p));
    } catch (e) {
      error = errText(e) || 'Failed';
    }
    this.fetched = { providerId: p.id, models, error: error ?? (models.length ? null : 'The endpoint listed no models.'), picked: new Set(), query: '' };
    this.changed();
  }

  /** Adds the picked models and fills in what the saved ones lack from the fetched list. */
  private async addPicked(): Promise<string | void> {
    const f = this.fetched;
    const p = f ? this.b.provider(f.providerId) : undefined;
    if (!f || !p) return;
    const byId = new Map(f.models.map((m) => [m.id, m]));
    const filled = p.models.map((m) => {
      const x = byId.get(m.id);
      if (!x) return m;
      return {
        ...m,
        context_length: (m.context_length ?? 0) > 0 ? m.context_length : x.context_length,
        max_output_tokens: (m.max_output_tokens ?? 0) > 0 ? m.max_output_tokens : x.max_output_tokens,
        efforts: m.efforts?.length ? m.efforts : x.efforts,
        default_effort: m.default_effort || x.default_effort,
        images: m.images || x.images,
      };
    });
    const add = f.models.filter((m) => f.picked.has(m.id) && !p.models.some((x) => x.id === m.id));
    await this.work(p.id, add.length ? 'Adding…' : 'Saving…', () => this.b.client.saveProvider({ ...p, models: [...filled, ...add] }));
    this.fetched = null;
    this.changed();
    return add.length ? `Added ${add.length} model${add.length === 1 ? '' : 's'} to ${p.name}` : `Updated the details of ${p.name}'s models`;
  }

  /** Copies config.toml's provider in; `chatgpt` also makes the ChatGPT login Codex's default again. */
  private async importConfig(id: string, chatgpt: boolean): Promise<string> {
    const cp = this.detect.value?.configProviders.find((c) => c.id === id);
    this.importing = id;
    this.changed();
    try {
      const r = await this.b.client.importConfigProvider(id, chatgpt);
      const name = r.provider?.name ?? cp?.name ?? id;
      if (r.warning) return r.warning;
      return r.needsKey ? `Imported ${name}: enter its API key (Edit), it could not be found` : `Imported ${name}`;
    } finally {
      this.importing = null;
      await this.detect.reload(PAGE_WAIT_MS);
      // the ChatGPT login may be Codex's default again: its models and account
      if (chatgpt) {
        await this.b.refreshAccount();
        await this.b.loadModels();
      }
      this.changed();
    }
  }

  /** Runs `fn` with the provider's row marked busy, then reads the providers again. */
  private async work<T>(id: string, label: string, fn: () => Promise<T>): Promise<T> {
    this.busy.set(id, label);
    this.changed();
    try {
      return await fn();
    } finally {
      this.busy.delete(id);
      await this.b.loadProviders();
      this.changed();
    }
  }
}
