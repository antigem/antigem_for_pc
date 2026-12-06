// Settings → Pets and one pet's own page: port of the app's ui/settings/PetsSettingsScreen.kt (PetsSettingsScreen,
// PetCard, PetEditScreen, and the picture pets: PicturePetsSection, PackCard, PackAction, WorkAnimBlock,
// MakePetWithAiDialog, PackEditScreen, StoreBanner). Phone-only parts are left out: haptics, hide while typing, over
// other apps, why picture pets are still now (Battery Saver, a hot phone).
import { createEffect, createRoot, createSignal, For, on, onCleanup, Show } from 'solid-js';
import type { AgentKind } from '@shared/model';
import type { PetPackInfo } from '@shared/protocol';
import { PackStates } from '@shared/petPack';
import {
  DEFAULT_PET_SETTINGS,
  DRAWN_KINDS,
  IDLE_FPS,
  kindOf,
  lookName,
  lookOption,
  MOVE_FPS,
  packLook,
  packLookCustomColor,
  PET_KINDS,
  PET_OPACITIES,
  PET_SIZES,
  petLook,
  petPower,
  REST_AFTER,
  SLEEP_AFTER,
  specialLabel,
  usesPack,
  withLook,
  withPack,
  withPackLook,
  withPower,
  type PackLook,
  type PetKindId,
  type PetPowerId,
} from '../pets/kinds';
import { loadedPack, packInfo, petPacks, requestPack } from '../pets/pack/packs';
import { fmt, T } from '../pets/texts';
import { closeSettings, LOCAL_PACK_PREFIX, LOCAL_PET_PREFIX, LOCAL_PETSTORE, popPage, pushPage } from '../state/settings';
import { copyText, enabledAgents, newChat, petImported, petStoreView, send, setComposerInsert } from '../state/store';
import { agentLabel } from '../util/format';
import { Dialog, Icon } from '../ui/primitives';
import { Chip, MSwitch } from './Settings';
import { gemmyEnabled, petHidden, petSettings, PetPreview, PetPreviewController, setGemmyEnabled, showPetNow, updatePetSettings } from './Pet';
import '../styles/pets.css';

const S = T.pets.settings;
const PK = T.pets.packs;

/** A text with {count} in its one / other form. */
export const plural = (p: { one: string; other: string }, n: number) => fmt(n === 1 ? p.one : p.other, { count: n });

const secondsLabel = (s: number) => (s <= 0 ? 'Never' : s < 60 ? fmt(S.secondsShort, { n: s }) : fmt(S.minutesShort, { n: s / 60 }));
const POWER_NAMES: Record<PetPowerId, string> = { SAVER: S.saver, BALANCED: S.balanced, LIVELY: S.lively, ALWAYS: S.always };
const POWER_SUBS: Record<PetPowerId, string> = { SAVER: S.saverSub, BALANCED: S.balancedSub, LIVELY: S.livelySub, ALWAYS: S.alwaysSub };

/** Opens a pet's own page (the gear on its card). */
export function openPetPage(kind: PetKindId) {
  pushPage({ id: LOCAL_PET_PREFIX + kind, title: S.editTitle, subtitle: S.editSubtitle });
}

/** Opens a picture pet's own page. */
export function openPackPage(id: string) {
  pushPage({ id: LOCAL_PACK_PREFIX + id, title: S.editTitle, subtitle: S.editSubtitle });
}

/** Opens Settings → Pets → Pet Store. */
export function openPetStore() {
  pushPage({ id: LOCAL_PETSTORE, title: T.pets.store.title, subtitle: T.pets.store.subtitle });
}

/** Is a page id a picture pet's page (`local:pack:<id>`)? Its pack id, or null. */
export function packPageId(id: string): string | null {
  return id.startsWith(LOCAL_PACK_PREFIX) ? id.slice(LOCAL_PACK_PREFIX.length) || null : null;
}

// packs the user asked to delete (the host confirms): once one is gone, the pet in use goes back to Gemmy (the app's
// delete does that right away)
const deleting = new Set<string>();
createRoot(() =>
  createEffect(
    on(petPacks, (list) => {
      for (const id of [...deleting]) {
        if (list.some((p) => p.id === id)) continue;
        deleting.delete(id);
        updatePetSettings((x) => (x.kind === 'pack' && x.packId === id ? { ...x, kind: 'gemmy' } : x));
      }
    }),
  ),
);

/** Deletes a picture pet (the host asks the user first). */
export function deletePack(id: string) {
  deleting.add(id);
  send({ type: 'petPackAction', action: 'delete', id });
}

/**
 * Settings → Pets: on/off with the current pet, the gallery (live previews: click = it says its name, hold or
 * right-click = its signature move, the gear opens its page), size and opacity, behaviour, and battery / smoothness
 * (presets or each value by hand).
 */
export function PetsPage() {
  const s = petSettings;
  const update = updatePetSettings;
  const power = () => petPower(s());
  return (
    <div class="settings-content pets-page">
      {/* ----- on / off, with the current pet ----- */}
      <div class="settings-card toggle-card pets-onoff" onClick={() => setGemmyEnabled(!gemmyEnabled())}>
        <div class="toggle-row">
          <div class="pets-onoff-pet">
            <PetPreview
              kind={s().kind}
              look={petLook(s())}
              packId={usesPack(s()) ? s().packId : undefined}
              packLook={packLook(s())}
              workAnim={s().workAnim}
              zoom={0.95}
              dim={!gemmyEnabled()}
            />
          </div>
          <div class="item-label">
            <div class="item-title strong">{S.showPet}</div>
            <div class="hint">{S.showPetSub}</div>
          </div>
          <MSwitch checked={gemmyEnabled()} onChange={setGemmyEnabled} label={S.showPet} />
        </div>
      </div>
      <Show when={petHidden() && gemmyEnabled()}>
        <div class="pets-banner">
          <span>{S.hiddenNow}</span>
          <button class="text-btn small" onClick={showPetNow}>
            {S.showNow}
          </button>
        </div>
      </Show>

      {/* ----- the gallery ----- */}
      <SectionTitle title={S.choose} sub={S.chooseSub} />
      <StoreBanner />
      <div class="pets-grid">
        <For each={DRAWN_KINDS}>
          {(k, i) => {
            const look = () => petLook(s(), k.id);
            const selected = () => s().kind === k.id;
            return (
              <div class="pet-card" classList={{ on: selected() }}>
                <div class="pet-card-stage">
                  <PetPreview kind={k.id} look={look()} zoom={1.05} startDelayMs={350 + i() * 70} />
                  <button class="icon-btn pet-card-gear" title={S.customize} aria-label={S.customize} onClick={() => openPetPage(k.id)}>
                    <Icon name="settings" size={19} />
                  </button>
                  <Show when={selected()}>
                    <span class="pet-card-check" title={S.inUse}>
                      <Icon name="check_circle" size={18} />
                    </span>
                  </Show>
                </div>
                <div class="pet-card-name">{lookName(look(), k)}</div>
                <div class="pet-card-tag">{k.tag}</div>
                <Show
                  when={!selected()}
                  fallback={<div class="pet-card-inuse">{S.inUse}</div>}
                >
                  <button class="outlined-btn pet-card-use" onClick={() => update((x) => ({ ...x, kind: k.id }))}>
                    {S.use}
                  </button>
                </Show>
              </div>
            );
          }}
        </For>
      </div>

      {/* ----- picture pets (pet packs) ----- */}
      <PicturePetsSection />

      {/* ----- size & look ----- */}
      <SectionTitle title={S.sizeLook} />
      <div class="settings-card pets-card">
        <SliderRow
          title={S.size}
          value={s().size}
          min={PET_SIZES[0]}
          max={PET_SIZES[1]}
          step={0.1}
          label={(v) => `${v.toFixed(1)}×`}
          onDone={(v) => update((x) => ({ ...x, size: Math.round(v * 10) / 10 }))}
        />
        <SliderRow
          title={S.opacity}
          value={s().opacity}
          min={PET_OPACITIES[0]}
          max={PET_OPACITIES[1]}
          step={0.05}
          label={(v) => `${Math.round(v * 100)}%`}
          onDone={(v) => update((x) => ({ ...x, opacity: v }))}
        />
      </div>

      {/* ----- behaviour ----- */}
      <SectionTitle title={S.behaviour} />
      <div class="settings-card pets-card rows">
        <ChoiceRow
          title={S.activity}
          options={['Off', S.activityRare, S.activityNormal, S.activityOften]}
          selected={s().activity}
          onSelect={(i) => update((x) => ({ ...x, activity: i }))}
        />
        <Divider />
        <SwitchRow title={S.wander} sub={S.wanderSub} checked={s().wander} onChange={(v) => update((x) => ({ ...x, wander: v }))} />
        <Divider />
        <ChoiceRow
          title={S.sleepAfter}
          options={SLEEP_AFTER.map(secondsLabel)}
          selected={SLEEP_AFTER.indexOf(s().sleepAfterS)}
          onSelect={(i) => update((x) => ({ ...x, sleepAfterS: SLEEP_AFTER[i] }))}
        />
        <Divider />
        <SwitchRow title={S.speech} checked={s().speech} onChange={(v) => update((x) => ({ ...x, speech: v }))} />
        <Show when={s().speech}>
          <div class="pets-indent">
            <SliderRow
              title={S.bubbleTime}
              value={s().bubbleTime}
              min={0.5}
              max={2.5}
              step={0.25}
              label={(v) => `${Math.round(v * 4) / 4}×`}
              onDone={(v) => update((x) => ({ ...x, bubbleTime: Math.round(v * 4) / 4 }))}
            />
          </div>
        </Show>
        <Divider />
        <SwitchRow title={S.agentReact} sub={S.agentReactSub} checked={s().agentReact} onChange={(v) => update((x) => ({ ...x, agentReact: v }))} />
        <Divider />
        <SwitchRow title={S.effects} sub={S.effectsSub} checked={s().effects} onChange={(v) => update((x) => ({ ...x, effects: v }))} />
      </div>

      {/* ----- battery & smoothness ----- */}
      <SectionTitle title={S.power} sub={S.powerSub} />
      <div class="settings-card pets-card">
        <div class="chip-flow">
          <For each={Object.keys(POWER_NAMES) as PetPowerId[]}>{(p) => <Chip label={POWER_NAMES[p]} on={power() === p} onClick={() => update((x) => withPower(x, p))} />}</For>
          <Show when={power() === null}>
            <Chip label={S.custom} on onClick={() => {}} />
          </Show>
        </div>
        <div class="hint pets-power-sub">{power() ? POWER_SUBS[power()!] : S.customSub}</div>
        <Show when={s().restAfterS === 0}>
          <div class="pets-warn">
            <Icon name="warning_amber" size={18} />
            <span>{fmt(S.alwaysWarning, { fps: s().idleFps })}</span>
          </div>
        </Show>
        <ChipsBlock
          title={S.goStill}
          options={REST_AFTER.map(secondsLabel)}
          selected={REST_AFTER.indexOf(s().restAfterS)}
          onSelect={(i) => update((x) => ({ ...x, restAfterS: REST_AFTER[i] }))}
        />
        <ChipsBlock
          title={S.idleFps}
          options={IDLE_FPS.map((n) => fmt(S.fps, { n }))}
          selected={IDLE_FPS.indexOf(s().idleFps)}
          onSelect={(i) => update((x) => ({ ...x, idleFps: IDLE_FPS[i] }))}
        />
        <ChipsBlock
          title={S.moveFps}
          options={MOVE_FPS.map((n) => (n === 0 ? S.screenRate : fmt(S.fps, { n })))}
          selected={MOVE_FPS.indexOf(s().moveFps)}
          onSelect={(i) => update((x) => ({ ...x, moveFps: MOVE_FPS[i] }))}
        />
        <WorkAnimBlock />
      </div>

      <button
        class="text-btn pets-restore"
        onClick={() => update((x) => ({ ...DEFAULT_PET_SETTINGS, kind: x.kind, looks: x.looks, packId: x.packId, packLooks: x.packLooks }))}
      >
        {S.restoreDefaults}
      </button>
    </div>
  );
}

/**
 * One pet's own page: a big live preview with "Try it" buttons for every reaction, what it is, Use, its name, colours
 * (live mini previews) and its extra option (tails, axe, bell).
 */
export function PetEditPage(props: { kind: PetKindId }) {
  const kind = () => kindOf(props.kind);
  const look = () => petLook(petSettings(), props.kind);
  const name = () => lookName(look(), kind());
  const update = updatePetSettings;
  const controller = new PetPreviewController();
  const [thinking, setThinking] = createSignal(false);

  // the name saves 450 ms after the last key (the app's LaunchedEffect(nick) + delay)
  const [nick, setNick] = createSignal(look().nickname);
  createEffect(on(() => look().nickname, (n) => n !== nick() && document.activeElement?.id !== 'pet-nick' && setNick(n), { defer: true }));
  let nickTimer: number | undefined;
  const onNick = (v: string) => {
    const t = v.slice(0, 24);
    setNick(t);
    clearTimeout(nickTimer);
    nickTimer = window.setTimeout(() => update((x) => withLook(x, props.kind, { ...petLook(x, props.kind), nickname: t })), 450);
  };
  onCleanup(() => clearTimeout(nickTimer));

  const tries: { emoji: () => string; label: () => string; run: () => void; on?: () => boolean }[] = [
    { emoji: () => '👋', label: () => S.tryHi, run: () => controller.wave() },
    { emoji: () => '👆', label: () => S.tryTap, run: () => controller.tap() },
    { emoji: () => kind().specialEmoji, label: () => specialLabel(kind(), look()), run: () => controller.special() },
    { emoji: () => kind().treatEmoji, label: () => T.pets.common.treat, run: () => controller.treat() },
    { emoji: () => '🤔', label: () => (thinking() ? S.tryStopThinking : S.tryThink), run: () => setThinking(controller.toggleThinking()), on: thinking },
    { emoji: () => '🎉', label: () => 'Done', run: () => controller.celebrate() },
    { emoji: () => '💃', label: () => T.floatingMascot.dance, run: () => controller.dance() },
    { emoji: () => '🌀', label: () => S.trySpin, run: () => controller.spin() },
    { emoji: () => '😴', label: () => T.floatingMascot.nap, run: () => controller.nap() },
    { emoji: () => '💫', label: () => S.tryDizzy, run: () => controller.dizzy() },
    { emoji: () => '😤', label: () => S.tryAngry, run: () => controller.angry() },
  ];

  return (
    <div class="settings-content pets-page">
      {/* ----- the stage ----- */}
      <div class="pet-stage">
        <PetPreview kind={props.kind} look={look()} zoom={2.2} controller={controller} />
      </div>
      <div class="pets-try-title">{S.tryIt}</div>
      <div class="chip-flow pets-try">
        <For each={tries}>
          {(t) => (
            <button class="control-chip" classList={{ on: !!t.on?.() }} onClick={t.run}>
              {t.emoji()}&nbsp;&nbsp;{t.label()}
            </button>
          )}
        </For>
      </div>

      <div class="pets-about">{kind().about}</div>
      <Show
        when={petSettings().kind !== props.kind}
        fallback={
          <div class="pets-yours">
            <Icon name="check_circle" size={18} />
            <span>{fmt(S.isYourPet, { name: name() })}</span>
          </div>
        }
      >
        <button class="filled-btn wide" onClick={() => update((x) => ({ ...x, kind: props.kind }))}>
          {fmt(S.useName, { name: name() })}
        </button>
      </Show>

      {/* ----- name ----- */}
      <SectionTitle title="Name" />
      <div class="pets-field">
        <input id="pet-nick" class="outlined-field single" value={nick()} maxLength={24} placeholder={kind().displayName} onInput={(e) => onNick(e.currentTarget.value)} />
        <div class="hint">{fmt(S.nicknameHint, { name: kind().displayName })}</div>
      </div>

      {/* ----- colours ----- */}
      <SectionTitle title={S.colors} />
      <div class="pets-colors">
        <For each={kind().lookNames}>
          {(label, i) => (
            <button
              class="pets-color"
              classList={{ on: look().palette === i() }}
              onClick={() => update((x) => withLook(x, props.kind, { ...petLook(x, props.kind), palette: i() }))}
            >
              <PetPreview kind={props.kind} look={{ ...look(), palette: i() }} zoom={0.62} interactive={false} showBubble={false} />
              <span>{label}</span>
            </button>
          )}
        </For>
      </div>

      {/* ----- its extra option ----- */}
      <Show when={kind().optionLabel}>
        <SectionTitle title={kind().optionLabel!} />
        <div class="chip-flow">
          <For each={kind().optionValues}>
            {(v, i) => <Chip label={v} on={lookOption(look(), kind()) === i()} onClick={() => update((x) => withLook(x, props.kind, { ...petLook(x, props.kind), option: i() }))} />}
          </For>
        </div>
      </Show>

      <button
        class="text-btn pets-restore"
        onClick={() => {
          setNick('');
          update((x) => {
            const looks = { ...x.looks };
            delete looks[props.kind];
            return { ...x, looks };
          });
        }}
      >
        {S.resetLook}
      </button>
    </div>
  );
}

/** Is a page id one of a pet's own pages (`local:pet:<kind>`)? Its kind, or null. */
export function petPageKind(id: string): PetKindId | null {
  if (!id.startsWith(LOCAL_PET_PREFIX)) return null;
  const k = id.slice(LOCAL_PET_PREFIX.length);
  return k in PET_KINDS ? (k as PetKindId) : null;
}

// ================================================================================================ picture pets

/** The Pet Store's door at the top of the gallery: more pets made by the community, how many updates wait. */
function StoreBanner() {
  const updates = () => petStoreView()?.entries.filter((e) => e.state === 'update').length ?? 0;
  return (
    <button class="pets-store-banner" onClick={openPetStore}>
      <span class="pets-store-banner-emoji">🛍️</span>
      <span class="pets-store-banner-text">
        <span class="pets-store-banner-title">{T.pets.store.title}</span>
        <span class="hint">{updates() > 0 ? plural(T.pets.store.bannerUpdates, updates()) : T.pets.store.bannerSub}</span>
      </span>
      <span class="pets-store-banner-open">{T.pets.store.open}</span>
    </button>
  );
}

/** Picture pets: the packs on this computer (cards), Import (a .zip: dsh-Go pack or Codex pet) and Make with AI. */
function PicturePetsSection() {
  const [result, setResult] = createSignal<PetPackInfo | null>(null);
  const [showAi, setShowAi] = createSignal(false);
  // Import: the host opens the file picker, imports and answers with the pack it made (null: cancelled, or failed
  // with a toast); the result dialog shows it, as the app's does
  let waiting = false;
  createEffect(
    on(
      petImported,
      (r) => {
        if (!waiting || !r) return;
        waiting = false;
        const info = r.id ? petPacks().find((p) => p.id === r.id) : undefined;
        if (!info) return;
        requestPack(info.id); // its memory once its sheets are decoded
        setResult(info);
      },
      { defer: true },
    ),
  );
  const startImport = () => {
    waiting = true;
    send({ type: 'petPackAction', action: 'import' });
  };
  return (
    <>
      <SectionTitle title={PK.title} sub={PK.titleSub} />
      <Show when={petPacks().length > 0}>
        <div class="pets-grid pets-packs">
          <For each={petPacks()}>{(p, i) => <PackCard info={p} delay={350 + i() * 70} />}</For>
        </div>
      </Show>
      <div class="pets-pack-actions">
        <PackAction emoji="📦" title={PK.importPack} sub={PK.importSub} onClick={startImport} />
        <PackAction emoji="✨" title={PK.makeWithAi} sub={PK.makeWithAiSub} onClick={() => setShowAi(true)} />
      </div>

      <Dialog
        open={result() !== null}
        onClose={() => setResult(null)}
        title={result() ? fmt(PK.imported, { name: result()!.name }) : ''}
        actions={
          <>
            <button class="text-btn" onClick={() => setResult(null)}>
              Close
            </button>
            <button
              class="filled-btn"
              onClick={() => {
                const r = result();
                if (r) updatePetSettings((x) => withPack(x, r.id));
                setResult(null);
              }}
            >
              {fmt(S.useName, { name: result()?.name ?? '' })}
            </button>
          </>
        }
      >
        <Show when={result()}>
          {(r) => (
            <div class="pets-import-result">
              <div>{statsLine(r(), loadedPack(r().id)?.bytes ?? null)}</div>
              <Show when={r().warnings.length > 0}>
                <div class="pets-import-notes">{PK.notes}</div>
                <For each={r().warnings.slice(0, 8)}>{(w) => <div class="hint">• {w}</div>}</For>
                <Show when={r().warnings.length > 8}>
                  <div class="hint">…</div>
                </Show>
              </Show>
            </div>
          )}
        </Show>
      </Dialog>
      <MakePetWithAiDialog open={showAi()} onClose={() => setShowAi(false)} />
    </>
  );
}

/** "{anims} animations · {frames} frames · {mb} MB in memory": its decoded sheets once loaded, its files until then. */
function statsLine(info: PetPackInfo, bytes: number | null): string {
  const mb = bytes !== null ? (bytes / 1048576).toFixed(1) : (info.diskBytes / 1048576).toFixed(1);
  return fmt(PK.statsLine, { anims: info.animations, frames: info.frames, mb });
}

/** A picture pet in the gallery: its live preview, name, author, Use; a click (or the gear) opens its page. */
function PackCard(props: { info: PetPackInfo; delay: number }) {
  const s = petSettings;
  const look = () => packLook(s(), props.info.id);
  const selected = () => s().kind === 'pack' && s().packId === props.info.id;
  const name = () => look().nickname.trim() || props.info.name;
  return (
    <div class="pet-card pack-card" classList={{ on: selected() }} onClick={() => openPackPage(props.info.id)}>
      <div class="pet-card-stage">
        <PetPreview kind="pack" packId={props.info.id} packLook={look()} workAnim={s().workAnim} zoom={1.05} startDelayMs={props.delay} />
        <button
          class="icon-btn pet-card-gear"
          title={S.customize}
          aria-label={S.customize}
          onClick={(e) => {
            e.stopPropagation();
            openPackPage(props.info.id);
          }}
        >
          <Icon name="settings" size={19} />
        </button>
        <Show when={selected()}>
          <span class="pet-card-check" title={S.inUse}>
            <Icon name="check_circle" size={18} />
          </span>
        </Show>
      </div>
      <div class="pet-card-name">{name()}</div>
      <div class="pet-card-tag">{props.info.author.trim() ? fmt(PK.by, { author: props.info.author }) : PK.kindTag}</div>
      <Show when={!selected()} fallback={<div class="pet-card-inuse">{S.inUse}</div>}>
        <button
          class="outlined-btn pet-card-use"
          onClick={(e) => {
            e.stopPropagation();
            updatePetSettings((x) => withPack(x, props.info.id));
          }}
        >
          {S.use}
        </button>
      </Show>
    </div>
  );
}

function PackAction(props: { emoji: string; title: string; sub: string; onClick: () => void }) {
  return (
    <button class="pets-pack-action" onClick={props.onClick}>
      <span class="pets-pack-action-emoji">{props.emoji}</span>
      <span class="pets-pack-action-title">{props.title}</span>
      <span class="pets-pack-action-sub">{props.sub}</span>
    </button>
  );
}

/** What picture pets do while an agent works (Full / Calm / Still). */
function WorkAnimBlock() {
  const s = petSettings;
  return (
    <>
      <ChipsBlock
        title={PK.workAnim}
        options={[PK.workFull, PK.workCalm, PK.workStill]}
        selected={s().workAnim}
        onSelect={(i) => updatePetSettings((x) => ({ ...x, workAnim: i }))}
      />
      <div class="hint pets-work-sub">{s().workAnim === 0 ? PK.workFullSub : s().workAnim === 2 ? PK.workStillSub : PK.workCalmSub}</div>
    </>
  );
}

/** The prompt for an agent with pet_mcp: what the user wants, and how to make it well. Sent to the AI: English on purpose. */
function petPrompt(idea: string): string {
  return (
    `Make me a floating pet for AntiGem with the pet_mcp tools: ${idea.trim() || 'a cute original little animal'}.\n` +
    'Read pet_format first. Draw it yourself (pixel-art text grids or SVG are fine), with at least idle, thinking, working, ' +
    'notification (waiting for me), attention (done), error, sleeping and tapLeft/tapRight/tickle animations, plus a few AntiGem ' +
    'lines and moves. Use pet_create, look at the preview picture it returns, fix anything that looks wrong with pet_update, ' +
    'then show me a few states with pet_play. Keep it original (no existing characters).'
  );
}

/**
 * Make a pet with AI: the idea and the agent, then a new chat of that agent opens with the prompt in its message box
 * (as the app's draft). The agent needs the "Pets" MCP preset on (its MCP page), as the dialog says.
 */
function MakePetWithAiDialog(props: { open: boolean; onClose: () => void }) {
  const agents = () => (['CLAUDE', 'CODEX', 'OPENCODE', 'AGY'] as AgentKind[]).filter((a) => enabledAgents().includes(a));
  const [agent, setAgent] = createSignal<AgentKind | null>(null);
  const [idea, setIdea] = createSignal('');
  const [copied, setCopied] = createSignal(false);
  const chosen = () => (agent() && agents().includes(agent()!) ? agent() : (agents()[0] ?? null));
  createEffect(on(() => props.open, (o) => o && setCopied(false)));
  const start = () => {
    const a = chosen();
    if (!a) return;
    props.onClose();
    closeSettings();
    newChat(a);
    // the prompt waits in the new chat's message box (the app's setDraft): read it, pick a model, then send
    const text = petPrompt(idea());
    setTimeout(() => setComposerInsert({ text, replace: true, n: Date.now() }), 60);
    setIdea('');
  };
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={PK.aiTitle}
      actions={
        <>
          <button
            class="text-btn"
            onClick={() => {
              copyText(petPrompt(idea()));
              setCopied(true);
            }}
          >
            {copied() ? 'Copied' : PK.aiCopy}
          </button>
          <button class="filled-btn" disabled={!chosen()} onClick={start}>
            {PK.aiStart}
          </button>
        </>
      }
    >
      <div class="pets-ai">
        <label class="pets-ai-label" for="pet-ai-idea">
          {PK.aiIdea}
        </label>
        <textarea
          id="pet-ai-idea"
          class="outlined-field"
          rows={2}
          maxLength={400}
          placeholder={PK.aiIdeaHint}
          value={idea()}
          onInput={(e) => setIdea(e.currentTarget.value.slice(0, 400))}
        />
        <Show when={agents().length > 1}>
          <div class="pets-ai-label">{PK.aiAgent}</div>
          <div class="chip-flow">
            <For each={agents()}>{(a) => <Chip label={agentLabel(a)} on={chosen() === a} onClick={() => setAgent(a)} />}</For>
          </div>
        </Show>
        <div class="hint pets-ai-mcp">{PK.aiNeedsMcp}</div>
      </div>
    </Dialog>
  );
}

const STATE_NAMES: Record<string, string> = {
  idle: PK.stIdle,
  thinking: PK.stThinking,
  working: PK.stWorking,
  juggling: PK.stJuggling,
  sweeping: PK.stSweeping,
  notification: PK.stNotification,
  attention: PK.stAttention,
  error: PK.stError,
  carrying: PK.stCarrying,
  sleeping: PK.stSleeping,
  waking: PK.stWaking,
};
const stateName = (st: string) => STATE_NAMES[st] ?? st;

/**
 * A picture pet's own page: the live pet with Try-it chips for its moves, reactions and states, what it is (author,
 * licence, memory, notes), Use, its name, colours (the pack's looks plus a custom hue / saturation / brightness), motion
 * (speed, size, mirror), what each state shows, Export and Delete.
 */
export function PackEditPage(props: { packId: string }) {
  const id = props.packId;
  const s = petSettings;
  const info = () => packInfo(id);
  const look = () => packLook(s(), id);
  const name = () => look().nickname.trim() || info()?.name || PK.kindName;
  const setLook = (f: (l: PackLook) => PackLook) => updatePetSettings((x) => withPackLook(x, id, f(packLook(x, id))));
  const controller = new PetPreviewController();
  const [thinking, setThinking] = createSignal(false);
  const [notesOpen, setNotesOpen] = createSignal(false);

  // deleted from here (the host asked first): back to Settings → Pets once it is gone
  let deleted = false;
  createEffect(
    on(
      info,
      (i) => {
        if (i || !deleted) return;
        deleted = false;
        popPage();
      },
      { defer: true },
    ),
  );

  // the name saves 450 ms after the last key (the app's LaunchedEffect(nick) + delay)
  const [nick, setNick] = createSignal(look().nickname);
  createEffect(on(() => look().nickname, (n) => n !== nick() && document.activeElement?.id !== 'pack-nick' && setNick(n), { defer: true }));
  let nickTimer: number | undefined;
  const onNick = (v: string) => {
    const t = v.slice(0, 24);
    setNick(t);
    clearTimeout(nickTimer);
    nickTimer = window.setTimeout(() => setLook((l) => ({ ...l, nickname: t })), 450);
  };
  onCleanup(() => clearTimeout(nickTimer));

  const tries: { emoji: () => string; label: () => string; run: () => void; on?: () => boolean }[] = [
    { emoji: () => '👋', label: () => S.tryHi, run: () => controller.wave() },
    { emoji: () => '👈', label: () => PK.tapLeft, run: () => controller.tapSide(-1) },
    { emoji: () => '👉', label: () => PK.tapRight, run: () => controller.tapSide(1) },
    { emoji: () => '🤭', label: () => PK.tickle, run: () => controller.spin() },
    { emoji: () => info()?.treat || '🍪', label: () => T.pets.common.treat, run: () => controller.treat() },
    { emoji: () => '✨', label: () => info()?.specialName || PK.special, run: () => controller.special() },
    { emoji: () => '🤔', label: () => (thinking() ? S.tryStopThinking : S.tryThink), run: () => setThinking(controller.toggleThinking()), on: thinking },
    { emoji: () => '💃', label: () => T.floatingMascot.dance, run: () => controller.dance() },
    { emoji: () => '😴', label: () => T.floatingMascot.nap, run: () => controller.nap() },
    { emoji: () => '💫', label: () => S.tryDizzy, run: () => controller.dizzy() },
    { emoji: () => '😤', label: () => S.tryAngry, run: () => controller.angry() },
  ];

  return (
    <Show when={info()} fallback={<div class="pets-missing">{PK.missing}</div>}>
      {(i) => (
        <div class="settings-content pets-page">
          {/* ----- the stage ----- */}
          <div class="pet-stage">
            <PetPreview kind="pack" packId={id} packLook={look()} workAnim={s().workAnim} zoom={2.2} controller={controller} />
          </div>
          <div class="pets-try-title">{S.tryIt}</div>
          <div class="chip-flow pets-try">
            <For each={tries}>
              {(t) => (
                <button class="control-chip" classList={{ on: !!t.on?.() }} onClick={t.run}>
                  {t.emoji()}&nbsp;&nbsp;{t.label()}
                </button>
              )}
            </For>
          </div>
          <div class="pets-try-title">{PK.tryStates}</div>
          <div class="chip-flow pets-try">
            <For each={PackStates.ALL}>
              {(st) => (
                <button class="control-chip" onClick={() => controller.play(st, 6000)}>
                  {stateName(st) + (i().states.includes(st) ? '' : ' ↩')}
                </button>
              )}
            </For>
          </div>

          {/* ----- what it is ----- */}
          <div class="settings-card pets-card pets-pack-info">
            <div class="pets-pack-name">{i().name}</div>
            <Show when={[i().author.trim() ? fmt(PK.by, { author: i().author }) : '', i().license.trim()].filter(Boolean).join(' · ')}>
              {(who) => <div class="hint">{who()}</div>}
            </Show>
            <Show when={i().about.trim()}>
              <div class="pets-pack-about">{i().about}</div>
            </Show>
            <div class="hint pets-pack-stats">{statsLine(i(), loadedPack(id)?.bytes ?? null)}</div>
            <Show when={loadedPack(id)}>
              {(lp) => <div class="hint">{fmt(PK.statsLine2, { pictures: lp().cells, style: i().pixelArt ? PK.pixelArt : PK.smoothArt })}</div>}
            </Show>
            <Show when={i().source.startsWith('https://')}>
              <button class="text-btn pets-link" onClick={() => send({ type: 'openUrl', url: i().source })}>
                {PK.source}
              </button>
            </Show>
            <Show when={i().warnings.length > 0}>
              <button class="text-btn pets-link" onClick={() => setNotesOpen(!notesOpen())}>
                {plural(PK.notesCount, i().warnings.length)}
              </button>
              <Show when={notesOpen()}>
                <For each={i().warnings}>{(w) => <div class="hint">• {w}</div>}</For>
              </Show>
            </Show>
          </div>
          <Show
            when={!(s().kind === 'pack' && s().packId === id)}
            fallback={
              <div class="pets-yours">
                <Icon name="check_circle" size={18} />
                <span>{fmt(S.isYourPet, { name: name() })}</span>
              </div>
            }
          >
            <button class="filled-btn wide" onClick={() => updatePetSettings((x) => withPack(x, id))}>
              {fmt(S.useName, { name: name() })}
            </button>
          </Show>

          {/* ----- name ----- */}
          <SectionTitle title="Name" />
          <div class="pets-field">
            <input id="pack-nick" class="outlined-field single" value={nick()} maxLength={24} placeholder={i().name} onInput={(e) => onNick(e.currentTarget.value)} />
            <div class="hint">{fmt(S.nicknameHint, { name: i().name })}</div>
          </div>

          {/* ----- colours ----- */}
          <SectionTitle title={S.colors} />
          <div class="chip-flow">
            <Chip label={PK.original} on={look().look === 0} onClick={() => setLook((l) => ({ ...l, look: 0 }))} />
            <For each={i().looks}>{(n, k) => <Chip label={n} on={look().look === k() + 1} onClick={() => setLook((l) => ({ ...l, look: k() + 1 }))} />}</For>
          </div>
          <div class="settings-card pets-card pets-pack-colors">
            <SliderRow
              title={PK.hue}
              value={look().hue}
              min={-180}
              max={180}
              step={15}
              label={(v) => `${Math.round(v)}°`}
              onDone={(v) => setLook((l) => ({ ...l, hue: Math.round(v / 15) * 15 }))}
            />
            <SliderRow
              title={PK.saturation}
              value={look().sat}
              min={0}
              max={2}
              step={0.1}
              label={(v) => `${Math.round(v * 100)}%`}
              onDone={(v) => setLook((l) => ({ ...l, sat: Math.round(v * 10) / 10 }))}
            />
            <SliderRow
              title={PK.brightness}
              value={look().bright}
              min={-0.5}
              max={0.5}
              step={0.1}
              label={(v) => `${Math.round(v * 100)}`}
              onDone={(v) => setLook((l) => ({ ...l, bright: Math.round(v * 10) / 10 }))}
            />
            <Show when={packLookCustomColor(look())}>
              <button class="text-btn" onClick={() => setLook((l) => ({ ...l, hue: 0, sat: 1, bright: 0 }))}>
                {PK.resetColor}
              </button>
            </Show>
          </div>

          {/* ----- motion ----- */}
          <SectionTitle title={PK.motion} />
          <div class="settings-card pets-card rows">
            <div class="pets-indent">
              <SliderRow
                title={PK.speed}
                value={look().speed}
                min={0.25}
                max={3}
                step={0.25}
                label={(v) => `${v.toFixed(2)}×`}
                onDone={(v) => setLook((l) => ({ ...l, speed: Math.round(v * 4) / 4 }))}
              />
            </div>
            <div class="pets-indent">
              <SliderRow
                title={S.size}
                value={look().size}
                min={0.5}
                max={2}
                step={0.1}
                label={(v) => `${v.toFixed(1)}×`}
                onDone={(v) => setLook((l) => ({ ...l, size: Math.round(v * 10) / 10 }))}
              />
            </div>
            <Divider />
            <SwitchRow title={PK.mirror} checked={look().mirror} onChange={(v) => setLook((l) => ({ ...l, mirror: v }))} />
          </div>

          {/* ----- what each state shows ----- */}
          <SectionTitle title={PK.statesTitle} sub={PK.statesSub} />
          <div class="settings-card pets-card">
            <For each={PackStates.ALL}>
              {(st) => (
                <div class="pets-state-row">
                  <span>{stateName(st)}</span>
                  <span classList={{ own: i().states.includes(st) }}>{i().states.includes(st) ? PK.own : PK.borrowed}</span>
                </div>
              )}
            </For>
          </div>

          {/* ----- share / remove ----- */}
          <div class="pets-pack-buttons">
            <button class="outlined-btn" onClick={() => send({ type: 'petPackAction', action: 'export', id })}>
              {PK.export}
            </button>
            <button
              class="outlined-btn danger"
              onClick={() => {
                deleted = true;
                deletePack(id);
              }}
            >
              {PK.delete}
            </button>
          </div>
        </div>
      )}
    </Show>
  );
}

// ---- small building blocks ----

function SectionTitle(props: { title: string; sub?: string }) {
  return (
    <div class="pets-section">
      <div class="settings-label">{props.title}</div>
      <Show when={props.sub}>
        <div class="hint">{props.sub}</div>
      </Show>
    </div>
  );
}

const Divider = () => <div class="pets-divider" />;

function SwitchRow(props: { title: string; sub?: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <div class="toggle-row pets-row" onClick={() => props.onChange(!props.checked)}>
      <div class="item-label">
        <div class="item-title">{props.title}</div>
        <Show when={props.sub}>
          <div class="hint">{props.sub}</div>
        </Show>
      </div>
      <MSwitch checked={props.checked} onChange={props.onChange} label={props.title} />
    </div>
  );
}

function ChoiceRow(props: { title: string; options: string[]; selected: number; onSelect: (i: number) => void }) {
  return (
    <div class="pets-row">
      <div class="item-title">{props.title}</div>
      <div class="chip-flow">
        <For each={props.options}>{(o, i) => <Chip label={o} on={i() === props.selected} onClick={() => props.onSelect(i())} />}</For>
      </div>
    </div>
  );
}

function ChipsBlock(props: { title: string; options: string[]; selected: number; onSelect: (i: number) => void }) {
  return (
    <div class="pets-chips-block">
      <div class="item-title">{props.title}</div>
      <div class="chip-flow">
        <For each={props.options}>{(o, i) => <Chip label={o} on={i() === props.selected} onClick={() => props.onSelect(i())} />}</For>
      </div>
    </div>
  );
}

/** A slider that shows its value while dragging and saves once, when let go. */
function SliderRow(props: { title: string; value: number; min: number; max: number; step: number; label: (v: number) => string; onDone: (v: number) => void }) {
  const [draft, setDraft] = createSignal(props.value);
  createEffect(on(() => props.value, (v) => setDraft(v), { defer: true }));
  const fill = () => `${((draft() - props.min) / (props.max - props.min)) * 100}%`;
  return (
    <div class="pets-slider">
      <div class="pets-slider-head">
        <span class="item-title">{props.title}</span>
        <span class="pets-slider-value">{props.label(draft())}</span>
      </div>
      <input
        class="m-slider"
        type="range"
        min={props.min}
        max={props.max}
        step={props.step}
        value={draft()}
        style={{ '--fill': fill() }}
        aria-label={props.title}
        onInput={(e) => setDraft(+e.currentTarget.value)}
        onChange={(e) => props.onDone(+e.currentTarget.value)}
      />
    </div>
  );
}
