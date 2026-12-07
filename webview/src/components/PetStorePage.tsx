// Settings → Pets → Pet Store: port of the app's ui/settings/PetStoreScreen.kt. Pets published on GitHub (the AntiGem
// Pets repository, plus any repository the user adds by link). Tabs All / Installed / Updates; a pet is downloaded once
// with Get, then Use; Update appears when the store has a newer zip than the one installed from it. The host fetches
// the lists, installs and keeps sending the page's state while it is open (petStore).
import { createEffect, createMemo, createSignal, For, on, onCleanup, onMount, Show } from 'solid-js';
import type { PetStoreEntryView } from '@shared/protocol';
import { usesPack, withPack } from '../pets/kinds';
import { fmt, T } from '../pets/texts';
import { petStorePictures, petStoreView, send } from '../state/store';
import { Dialog } from '../ui/primitives';
import { Chip } from './Settings';
import { packInfo } from '../pets/pack/packs';
import { petSettings, setGemmyEnabled, updatePetSettings } from './Pet';
import { deletePack } from './PetsPage';
import '../styles/pets.css';

const ST = T.pets.store;
const PK = T.pets.packs;
const DEFAULT_REPO = 'antigem/antigem_pets';

const TAB_ALL = 0;
const TAB_INSTALLED = 1;
const TAB_UPDATES = 2;

// kept while the view lives: back on the page, the same tab and source
const [tab, setTab] = createSignal(TAB_ALL);
const [sourceFilter, setSourceFilter] = createSignal('');

const sizeLabel = (bytes: number): string | null =>
  bytes <= 0 ? null : bytes < 1024 * 1024 ? `${Math.ceil(bytes / 1024)} KB` : `${(bytes / 1048576).toFixed(1)} MB`;

export function PetStorePage() {
  const view = petStoreView;
  onMount(() => send({ type: 'petStore', action: 'open' }));
  onCleanup(() => send({ type: 'petStore', action: 'close' }));

  const [detail, setDetail] = createSignal<string | null>(null);
  const [adding, setAdding] = createSignal(false);

  const sources = () => view()?.sources ?? [];
  // a source that was removed is not a filter any more
  createEffect(() => {
    const f = sourceFilter();
    if (f && view() && !sources().some((s) => s.key === f)) setSourceFilter('');
  });
  const shown = createMemo(() => (view()?.entries ?? []).filter((e) => !sourceFilter() || e.sourceKey === sourceFilter()));
  const installed = () => shown().filter((e) => e.state !== 'get');
  const updates = () => shown().filter((e) => e.state === 'update');
  const list = () => (tab() === TAB_INSTALLED ? installed() : tab() === TAB_UPDATES ? updates() : shown());
  const inUse = (e: PetStoreEntryView) => usesPack(petSettings()) && petSettings().packId === e.id;
  const detailEntry = () => (view()?.entries ?? []).find((e) => e.key === detail()) ?? null;

  const usePet = (id: string) => {
    updatePetSettings((x) => withPack(x, id));
    setGemmyEnabled(true); // on, and back if "Hide" sent it away
  };
  const get = (e: PetStoreEntryView) => send({ type: 'petStore', action: 'install', key: e.key });

  return (
    <div class="petstore">
      {/* ----- sources ----- */}
      <div class="petstore-head">
        <div class="petstore-sources">
          <Show when={sources().length > 1}>
            <Chip label={ST.allSources} on={sourceFilter() === ''} onClick={() => setSourceFilter('')} />
          </Show>
          <For each={sources()}>
            {(s) => (
              <span class="petstore-source">
                <Chip label={s.name} on={sourceFilter() === s.key} onClick={() => setSourceFilter(sourceFilter() === s.key ? '' : s.key)} />
                <Show when={!s.builtIn}>
                  <button
                    class="petstore-source-x"
                    title="Remove"
                    aria-label={`Remove ${s.name}`}
                    onClick={() => {
                      if (sourceFilter() === s.key) setSourceFilter('');
                      send({ type: 'petStore', action: 'removeSource', key: s.key });
                    }}
                  >
                    ✕
                  </button>
                </Show>
              </span>
            )}
          </For>
          <button class="text-btn small" onClick={() => setAdding(true)}>
            {ST.addSource}
          </button>
        </div>

        {/* ----- tabs ----- */}
        <div class="petstore-tabs" role="tablist">
          <For each={[ST.tabAll, fmt(ST.tabInstalled, { count: installed().length }), fmt(ST.tabUpdates, { count: updates().length })]}>
            {(label, i) => (
              <button class="petstore-tab" classList={{ on: tab() === i() }} role="tab" aria-selected={tab() === i()} onClick={() => setTab(i())}>
                {label}
              </button>
            )}
          </For>
        </div>
      </div>

      <div class="settings-content petstore-body">
        {/* ----- where the lists come from, how fresh, errors, Refresh ----- */}
        <div class="petstore-status">
          <span class="hint">{ST.intro}</span>
          <Show when={!view()?.loading} fallback={<span class="petstore-spinner" aria-label="Loading" />}>
            <button class="text-btn small" onClick={() => send({ type: 'petStore', action: 'refresh' })}>
              {ST.refresh}
            </button>
          </Show>
        </div>
        <div class="petstore-repo">
          <span class="petstore-repo-emoji">🐾</span>
          <span class="petstore-repo-text">
            <span class="petstore-repo-title">{ST.shareTitle}</span>
            <span class="hint">{ST.shareSub}</span>
          </span>
          <button class="text-btn small" onClick={() => send({ type: 'openUrl', url: `https://github.com/${DEFAULT_REPO}` })}>
            {ST.openGithub}
          </button>
        </div>
        <For each={sources().filter((s) => (!sourceFilter() || s.key === sourceFilter()) && view()?.errors[s.key])}>
          {(s) => <div class="petstore-error">{fmt(ST.sourceError, { source: s.name, reason: view()!.errors[s.key] })}</div>}
        </For>
        <Show when={list().length === 0 && view() && !view()!.loading}>
          <div class="petstore-empty">{tab() === TAB_INSTALLED ? ST.emptyInstalled : tab() === TAB_UPDATES ? ST.emptyUpdates : ST.emptyAll}</div>
        </Show>

        {/* ----- the pets ----- */}
        <div class="pets-grid petstore-grid">
          <For each={list()}>
            {(e) => (
              <div class="pet-card petstore-card" classList={{ on: inUse(e) }} onClick={() => setDetail(e.key)}>
                <StorePicture e={e} class="petstore-card-pic" />
                <div class="pet-card-name">{`${e.name} ${e.emoji}`.trim()}</div>
                <div class="pet-card-tag">{[e.authors[0], sizeLabel(e.size)].filter(Boolean).join(' · ')}</div>
                <StoreButton e={e} inUse={inUse(e)} onGet={() => get(e)} onUse={() => usePet(e.id)} />
              </div>
            )}
          </For>
        </div>
      </div>

      {/* ----- one pet ----- */}
      <Dialog
        open={detailEntry() !== null}
        onClose={() => setDetail(null)}
        title={detailEntry() ? `${detailEntry()!.name} ${detailEntry()!.emoji}`.trim() : ''}
        actions={
          <Show when={detailEntry()}>
            {(e) => (
              <>
                <Show when={e().state !== 'get' && e().progress === null}>
                  <button
                    class="text-btn danger"
                    onClick={() => {
                      deletePack(e().id);
                      setDetail(null);
                    }}
                  >
                    {PK.delete}
                  </button>
                </Show>
                <button class="text-btn" onClick={() => setDetail(null)}>
                  Close
                </button>
                <Show when={e().progress === null}>
                  <Show
                    when={e().state !== 'installed'}
                    fallback={
                      <Show when={!inUse(e())}>
                        <button
                          class="filled-btn"
                          onClick={() => {
                            usePet(e().id);
                            setDetail(null);
                          }}
                        >
                          {T.pets.settings.use}
                        </button>
                      </Show>
                    }
                  >
                    <button class="filled-btn" onClick={() => get(e())}>
                      {e().state === 'update' ? ST.update : e().state === 'other' ? ST.replace : ST.get}
                    </button>
                  </Show>
                </Show>
              </>
            )}
          </Show>
        }
      >
        <Show when={detailEntry()}>
          {(e) => (
            <div class="petstore-detail">
              <StorePicture e={e()} class="petstore-detail-pic" />
              <Show when={e().description.trim()}>
                <div class="petstore-detail-about">{e().description}</div>
              </Show>
              <Show when={e().authors.length > 0}>
                <div class="hint">{fmt(PK.by, { author: e().authors.join(', ') })}</div>
              </Show>
              <div class="hint">{[fmt(ST.version, { version: e().version }), e().license, sizeLabel(e().size)].filter((x) => x && x.trim()).join(' · ')}</div>
              <div class="hint">{fmt(ST.stats, { anims: e().animations, frames: e().frames, states: e().states.length })}</div>
              <Show when={e().state === 'update' && packInfo(e().id)?.storeVersion}>
                {(v) => <div class="hint">{fmt(ST.installedVersion, { version: v() })}</div>}
              </Show>
              <Show when={e().tags.length > 0}>
                <div class="petstore-tags">
                  <For each={e().tags}>{(t) => <span>#{t}</span>}</For>
                </div>
              </Show>
              <button class="text-btn pets-link" onClick={() => send({ type: 'openUrl', url: e().link })}>
                {fmt(ST.viewSource, { source: sources().find((s) => s.key === e().sourceKey)?.name ?? 'GitHub' })}
              </button>
              <Show when={e().progress !== null}>
                <Progress value={e().progress!} />
              </Show>
            </div>
          )}
        </Show>
      </Dialog>

      <AddSourceDialog open={adding()} onClose={() => setAdding(false)} />
    </div>
  );
}

/** Pictures asked of the host in this view (each once; a failed one is asked again when the store reopens). */
const askedPictures = new Set<string>();

/**
 * The store picture, or its emoji. The host downloads it (petStore {picture}) like the lists: a view's own request to
 * GitHub showed no pictures on macOS.
 */
function StorePicture(props: { e: PetStoreEntryView; class: string }) {
  const [broken, setBroken] = createSignal(false);
  const picture = () => (props.e.previewUrl ? petStorePictures()[props.e.previewUrl] : undefined);
  createEffect(() => {
    const url = props.e.previewUrl;
    if (!url || askedPictures.has(url) || url in petStorePictures()) return;
    askedPictures.add(url);
    send({ type: 'petStore', action: 'picture', key: props.e.key });
  });
  onCleanup(() => {
    // the store page closed: a picture still missing is asked again next time
    if (props.e.previewUrl && !picture()) askedPictures.delete(props.e.previewUrl);
  });
  return (
    <div class={`petstore-pic ${props.class}`}>
      <Show when={picture() && !broken()} fallback={<span class="petstore-pic-emoji">{props.e.emoji || '🐾'}</span>}>
        <img src={picture()!} alt={props.e.name} classList={{ pixel: props.e.pixelArt }} onError={() => setBroken(true)} />
      </Show>
    </div>
  );
}

/** Get / downloading / Use / In use / Update / Replace (a pet with this id from somewhere else is installed). */
function StoreButton(props: { e: PetStoreEntryView; inUse: boolean; onGet: () => void; onUse: () => void }) {
  const click = (f: () => void) => (ev: MouseEvent) => {
    ev.stopPropagation();
    f();
  };
  return (
    <div class="petstore-btn">
      <Show
        when={props.e.progress === null}
        fallback={
          <div class="petstore-progress">
            <span>{fmt(ST.downloading, { percent: Math.floor((props.e.progress ?? 0) * 100) })}</span>
            <Progress value={props.e.progress ?? 0} />
          </div>
        }
      >
        <Show when={props.e.state === 'get' || props.e.state === 'update'}>
          <button class="filled-btn small" onClick={click(props.onGet)}>
            {props.e.state === 'update' ? ST.update : ST.get}
          </button>
        </Show>
        <Show when={props.e.state === 'other'}>
          <button class="outlined-btn" onClick={click(props.onGet)}>
            {ST.replace}
          </button>
        </Show>
        <Show when={props.e.state === 'installed'}>
          <Show when={!props.inUse} fallback={<div class="pet-card-inuse">{T.pets.settings.inUse}</div>}>
            <button class="outlined-btn" onClick={click(props.onUse)}>
              {T.pets.settings.use}
            </button>
          </Show>
        </Show>
      </Show>
    </div>
  );
}

function Progress(props: { value: number }) {
  return (
    <div class="petstore-bar">
      <div style={{ width: `${Math.round(Math.max(0, Math.min(1, props.value)) * 100)}%` }} />
    </div>
  );
}

/**
 * Add a source: a GitHub repository or an index.json link. The host answers with the store's state; the dialog closes
 * once a new source is listed, or shows why when the lists come back without it.
 */
function AddSourceDialog(props: { open: boolean; onClose: () => void }) {
  const [link, setLink] = createSignal('');
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  let before = 0;
  let errorsBefore = new Set<string>();
  let timer: number | undefined;
  createEffect(on(() => props.open, (o) => o && (setLink(''), setError(null), setBusy(false))));
  createEffect(
    on(
      petStoreView,
      (v) => {
        if (!busy() || !v) return;
        if (v.sources.length > before) {
          setBusy(false);
          clearTimeout(timer);
          props.onClose();
        } else if (!v.loading) {
          setBusy(false);
          clearTimeout(timer);
          const fresh = Object.keys(v.errors).find((k) => !errorsBefore.has(k));
          setError(fmt(ST.addFailed, { reason: (v.errors[link().trim()] ?? (fresh ? v.errors[fresh] : '')) || '?' }));
        }
      },
      { defer: true },
    ),
  );
  onCleanup(() => clearTimeout(timer));
  const add = () => {
    const v = petStoreView();
    before = v?.sources.length ?? 0;
    errorsBefore = new Set(Object.keys(v?.errors ?? {}));
    setError(null);
    setBusy(true);
    send({ type: 'petStore', action: 'addSource', link: link().trim() });
    clearTimeout(timer);
    // no word back at all: let the user try again
    timer = window.setTimeout(() => setBusy(false), 20_000);
  };
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={ST.addTitle}
      actions={
        <>
          <button class="text-btn" onClick={props.onClose}>
            Cancel
          </button>
          <button class="filled-btn" disabled={!link().trim() || busy()} onClick={add}>
            {busy() ? <span class="petstore-spinner small" /> : ST.add}
          </button>
        </>
      }
    >
      <div class="petstore-add">
        <div class="hint">{ST.addSub}</div>
        <input
          class="outlined-field single"
          classList={{ error: !!error() }}
          value={link()}
          placeholder="https://github.com/user/repo"
          onInput={(e) => {
            setLink(e.currentTarget.value);
            setError(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && link().trim() && !busy() && add()}
        />
        <Show when={error()}>
          <div class="petstore-error">{error()}</div>
        </Show>
      </div>
    </Dialog>
  );
}
