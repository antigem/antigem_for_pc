// Settings → Pets and one pet's own page: port of the app's ui/settings/PetsSettingsScreen.kt (PetsSettingsScreen,
// PetCard, PetEditScreen). Phone-only parts are left out: haptics, hide while typing, over other apps, and the
// picture-pet section (Phase 7c brings packs and the Pet Store).
import { createEffect, createSignal, For, on, onCleanup, Show } from 'solid-js';
import {
  DEFAULT_PET_SETTINGS,
  DRAWN_KINDS,
  IDLE_FPS,
  kindOf,
  lookName,
  lookOption,
  MOVE_FPS,
  PET_KINDS,
  PET_OPACITIES,
  PET_SIZES,
  petLook,
  petPower,
  REST_AFTER,
  SLEEP_AFTER,
  specialLabel,
  withLook,
  withPower,
  type PetKindId,
  type PetPowerId,
} from '../pets/kinds';
import { fmt, T } from '../pets/texts';
import { LOCAL_PET_PREFIX, pushPage } from '../state/settings';
import { Icon } from '../ui/primitives';
import { Chip, MSwitch } from './Settings';
import { gemmyEnabled, petHidden, petSettings, PetPreview, PetPreviewController, setGemmyEnabled, showPetNow, updatePetSettings } from './Pet';
import '../styles/pets.css';

const S = T.pets.settings;

const secondsLabel = (s: number) => (s <= 0 ? 'Never' : s < 60 ? fmt(S.secondsShort, { n: s }) : fmt(S.minutesShort, { n: s / 60 }));
const POWER_NAMES: Record<PetPowerId, string> = { SAVER: S.saver, BALANCED: S.balanced, LIVELY: S.lively, ALWAYS: S.always };
const POWER_SUBS: Record<PetPowerId, string> = { SAVER: S.saverSub, BALANCED: S.balancedSub, LIVELY: S.livelySub, ALWAYS: S.alwaysSub };

/** Opens a pet's own page (the gear on its card). */
export function openPetPage(kind: PetKindId) {
  pushPage({ id: LOCAL_PET_PREFIX + kind, title: S.editTitle, subtitle: S.editSubtitle });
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
            <PetPreview kind={s().kind} look={petLook(s())} zoom={0.95} dim={!gemmyEnabled()} />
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
