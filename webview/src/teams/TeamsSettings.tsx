// Settings → Teams: port of the app's ui/teams/TeamsSettings.kt (docs/teams/08-ui.md) — the chat list switch, growth,
// the daily budget, "Fewer questions for a while" + Always allowed (docs/teams/09-safety.md) and the fresh-chat cards
// per agent and per model (docs/teams/02-runtime.md § Fresh chats). Shown on the Teams page (⋮ → Settings) and in VS
// Code's Settings (with a way to the Teams page). The app's notification settings (quiet hours, morning summary) are not
// here: VS Code shows no notifications.
import { createSignal, For, Show } from 'solid-js';
import type { AgentKind } from '@shared/model';
import { defaultFreshCard, type FreshCard } from '@shared/teams';
import { enabledAgents, showToast, state } from '../state/store';
import { Icon } from '../ui/primitives';
import { MSwitch } from '../components/Settings';
import { teams, teamsAct } from './state';
import { fmt, plural, T } from './texts';
import { agentName, TeamsTopBar } from './TeamsScreen';

const S = T.settings;
const AGENTS: AgentKind[] = ['CLAUDE', 'CODEX', 'OPENCODE', 'AGY'];

export function TeamsSettingsPage(props: { onBack: () => void }) {
  return (
    <div class="tm-home">
      <TeamsTopBar title={S.teamsSettings} onBack={props.onBack} />
      <div class="tm-body">
        <TeamsSettingsContent />
      </div>
    </div>
  );
}

/** The settings themselves (onOpenTeams: VS Code's Settings shows the way to the Teams page first). */
export function TeamsSettingsContent(props: { onOpenTeams?: () => void }) {
  const company = () => teams.company;
  const agents = () => AGENTS.filter((a) => enabledAgents().includes(a));
  const [newModelCard, setNewModelCard] = createSignal<AgentKind | null>(null);
  const [newModelId, setNewModelId] = createSignal('');
  const save = (key: string, card: FreshCard | null) => {
    const c = company();
    if (!c) return;
    const fresh = { ...c.fresh };
    if (card) fresh[key] = card;
    else delete fresh[key];
    void teamsAct({ kind: 'saveCompany', company: { ...c, fresh } });
  };
  const modelCards = () => Object.keys(company()?.fresh ?? {}).filter((k) => k.includes(':')).sort();
  return (
    <Show when={company()}>
      {(c) => (
        <div class="tm-settings">
          <Show when={props.onOpenTeams}>
            <button class="tm-open-card" onClick={() => props.onOpenTeams?.()}>
              <Icon name="groups" size={24} color="var(--primary)" />
              <span class="tm-row-text">
                <span class="tm-row-title">{S.openTheTeamsPage}</span>
                <span class="tm-row-sub wrap">Add members and teams, see their chats, tasks and routines. It is also the people button at the bottom of the chat list.</span>
              </span>
              <Icon name="chevron_right" size={20} />
            </button>
          </Show>
          <div class="tm-set-row">
            <span class="tm-switch-text">
              <span class="tm-switch-title">{S.showTeamChatsInTheChat}</span>
              <span class="tm-switch-sub">{S.chatsMembersMakeThemselvesGroupsTasks}</span>
            </span>
            <MSwitch checked={c().showTeamChatsInList} onChange={(v) => void teamsAct({ kind: 'saveCompany', company: { ...c(), showTeamChatsInList: v } })} label={S.showTeamChatsInTheChat} />
          </div>
          <GrowthSettings />
          <SafetySettings />
          <div class="tm-set-title">{S.freshChats}</div>
          <div class="tm-small muted">{S.aiProvidersKeepAChatsStart}</div>
          <For each={agents()}>{(a) => <FreshCardEditor title={agentName(a)} card={c().fresh[a] ?? null} onChange={(card) => save(a, card)} />}</For>
          <For each={modelCards()}>
            {(key) => (
              <FreshCardEditor
                title={`${agentName(key.split(':')[0])} · ${key.slice(key.indexOf(':') + 1)}`}
                card={c().fresh[key] ?? null}
                onChange={(card) => save(key, card)}
                onRemove={() => save(key, null)}
              />
            )}
          </For>
          <div class="tm-set-sub">{S.addACardForOneModel}</div>
          <div class="tm-chip-row wrap">
            <For each={agents()}>
              {(a) => (
                <button class="control-chip" classList={{ on: newModelCard() === a }} onClick={() => setNewModelCard(a)}>
                  {agentName(a)}
                </button>
              )}
            </For>
          </div>
          <Show when={newModelCard()}>
            {(a) => (
              <>
                <div class="tm-chip-row wrap">
                  <For each={state.models[a()]?.models ?? []}>
                    {(m) => (
                      <button class="control-chip" classList={{ on: newModelId() === m.id }} onClick={() => setNewModelId(m.id)}>
                        {m.displayName || m.id}
                      </button>
                    )}
                  </For>
                </div>
                <label class="tm-field">
                  <span class="tm-field-label">{S.modelId}</span>
                  <input class="tm-input" value={newModelId()} onInput={(e) => setNewModelId(e.currentTarget.value)} spellcheck={false} />
                </label>
                <button
                  class="text-btn"
                  disabled={!newModelId().trim()}
                  onClick={() => {
                    save(`${a()}:${newModelId().trim()}`, c().fresh[a()] ?? defaultFreshCard());
                    setNewModelCard(null);
                    setNewModelId('');
                  }}
                >
                  {S.addCard}
                </button>
              </>
            )}
          </Show>
          <div style={{ height: '48px' }} />
        </div>
      )}
    </Show>
  );
}

function summaryOf(c: FreshCard): string {
  if (c.mode === 'continue') return S.alwaysContinuesTheSameChat;
  if (c.mode === 'fresh') return fmt(S.startsFreshAfterValueMinIdle, { value: c.rules[0]?.idleMinutes ?? 60 });
  const rules = c.rules.map((r) => fmt(S.afterIdleminutesMinIdleWhenOver, { idleMinutes: r.idleMinutes, value: Math.floor(r.minTokens / 1000) })).join('; ');
  return (rules.charAt(0).toUpperCase() + rules.slice(1)) + (c.hardLimitTokens > 0 ? fmt(S.alwaysOverValueK, { value: Math.floor(c.hardLimitTokens / 1000) }) : '');
}

/** One fresh-chat card: every setting of a FreshCard (null = the defaults). */
function FreshCardEditor(props: { title: string; card: FreshCard | null; onChange: (c: FreshCard | null) => void; onRemove?: () => void }) {
  const card = () => props.card ?? defaultFreshCard();
  const [open, setOpen] = createSignal(false);
  const set = (patch: Partial<FreshCard>) => props.onChange({ ...card(), ...patch });
  const setRule = (i: number, patch: Partial<FreshCard['rules'][number]>) => set({ rules: card().rules.map((r, j) => (j === i ? { ...r, ...patch } : r)) });
  return (
    <div class="tm-card">
      <button class="tm-card-head" onClick={() => setOpen(!open())} aria-expanded={open()}>
        <span class="tm-row-text">
          <span class="tm-card-title">{props.title}</span>
          <span class="tm-row-sub wrap">{summaryOf(card()) + (props.card ? '' : ' (default)')}</span>
        </span>
        <span class="tm-card-toggle">{open() ? S.close : S.change}</span>
      </button>
      <Show when={open()}>
        <div class="tm-chip-row wrap">
          <For each={[['smart', S.smart], ['continue', S.alwaysContinue], ['fresh', S.alwaysStartFresh]] as const}>
            {([k, label]) => (
              <button class="control-chip" classList={{ on: card().mode === k }} onClick={() => set({ mode: k })}>
                {label}
              </button>
            )}
          </For>
        </div>
        <div class="tm-set-sub">{S.rulesTheFirstMatchStartsFresh}</div>
        <For each={card().rules}>
          {(r, i) => (
            <div class="tm-num-row">
              <NumberField label={S.idleMinutes} value={r.idleMinutes} onValue={(v) => setRule(i(), { idleMinutes: Math.min(10_080, Math.max(1, v)) })} />
              <NumberField label={S.biggerThanTokens} value={r.minTokens} onValue={(v) => setRule(i(), { minTokens: Math.max(0, v) })} />
              <Show when={card().rules.length > 1}>
                <button class="text-btn" onClick={() => set({ rules: card().rules.filter((_, j) => j !== i()) })}>
                  {S.remove}
                </button>
              </Show>
            </div>
          )}
        </For>
        <button class="text-btn" onClick={() => set({ rules: [...card().rules, { idleMinutes: 240, minTokens: 0 }] })}>
          {S.addRule}
        </button>
        <div class="tm-num-row">
          <NumberField label={S.alwaysContinueBelowTokens} value={card().neverBelowTokens} onValue={(v) => set({ neverBelowTokens: Math.max(0, v) })} />
          <NumberField label={S.hardLimitTokens0Off} value={card().hardLimitTokens} onValue={(v) => set({ hardLimitTokens: Math.max(0, v) })} />
        </div>
        <div class="tm-set-sub">{S.appliesTo}</div>
        <div class="tm-check-row">
          <Check label={S.yourChats} checked={card().dms} onChange={(v) => set({ dms: v })} />
          <Check label={S.groupsAndTeamChats} checked={card().chats} onChange={(v) => set({ chats: v })} />
          <Check label={S.membersSideChats} checked={card().side} onChange={(v) => set({ side: v })} />
          <Check label={S.tasks} checked={card().tasks} onChange={(v) => set({ tasks: v })} />
        </div>
        <div class="tm-num-row">
          <NumberField label={S.summarySizeTokens} value={card().summaryTokens} onValue={(v) => set({ summaryTokens: Math.min(8_000, Math.max(300, v)) })} />
          <NumberField label={S.lastLinesKept} value={card().keepLines} onValue={(v) => set({ keepLines: Math.min(50, Math.max(0, v)) })} />
        </div>
        <div class="tm-set-sub">{S.theFreshChatAlsoGets}</div>
        <div class="tm-check-row">
          <Check label={S.whatItDidElsewhere} checked={card().withLifeLog} onChange={(v) => set({ withLifeLog: v })} />
          <Check label={S.openTasks} checked={card().withOpenTasks} onChange={(v) => set({ withOpenTasks: v })} />
          <Check label={S.matchingNotes} checked={card().withNotes} onChange={(v) => set({ withNotes: v })} />
        </div>
        <label class="tm-field">
          <span class="tm-field-label">{S.modelThatWritesTheSummaryEmpty}</span>
          <input class="tm-input" value={card().summaryModel} onChange={(e) => set({ summaryModel: e.currentTarget.value.trim() })} spellcheck={false} />
        </label>
        <div class="tm-set-row">
          <span class="tm-switch-title">{S.showWhenAChatStartedFresh}</span>
          <MSwitch checked={card().showInChat} onChange={(v) => set({ showInChat: v })} label={S.showWhenAChatStartedFresh} />
        </div>
        <div class="tm-chip-row">
          <button class="text-btn" onClick={() => props.onChange(null)}>
            {S.backToDefaults}
          </button>
          <Show when={props.onRemove}>
            <button class="text-btn" onClick={() => props.onRemove?.()}>
              {S.removeCard}
            </button>
          </Show>
        </div>
      </Show>
    </div>
  );
}

function Check(props: { label: string; checked: boolean; onChange: (v: boolean) => void }) {
  return (
    <label class="tm-check-label">
      <input type="checkbox" class="tm-check" checked={props.checked} onChange={(e) => props.onChange(e.currentTarget.checked)} />
      <span>{props.label}</span>
    </label>
  );
}

/** A whole-number field that saves when the text is a number (on leaving the field or Enter). */
function NumberField(props: { label: string; value: number; onValue: (v: number) => void }) {
  const commit = (el: HTMLInputElement) => {
    const n = Number.parseInt(el.value.replace(/\D/g, '').slice(0, 7), 10);
    if (Number.isFinite(n) && n !== props.value) props.onValue(n);
    else el.value = String(props.value);
  };
  return (
    <label class="tm-field tm-num">
      <span class="tm-field-label">{props.label}</span>
      <input class="tm-input" inputMode="numeric" value={props.value} onChange={(e) => commit(e.currentTarget)} onKeyDown={(e) => e.key === 'Enter' && commit(e.currentTarget)} />
    </label>
  );
}

/** The daily budget, "Fewer questions for a while" and the Always-allowed rules (the app's TeamsSettings safety part). */
function SafetySettings() {
  const c = () => teams.company;
  const memberName = (id: string) => teams.members.find((v) => v.member.id === id)?.member.name ?? '?';
  return (
    <>
      <div class="tm-set-title">{S.dailyBudget}</div>
      <div class="tm-small muted">{fmt(S.todayFirstMemberTurnsSecondOf, { first: teams.usedToday.all, second: teams.usedToday.free })}</div>
      <NumberField label={S.turnsADayForWorkMembers} value={c().dayTurnCap} onValue={(v) => void teamsAct({ kind: 'saveCompany', company: { ...c(), dayTurnCap: Math.max(0, v) } })} />
      <div class="tm-small muted">{S.whenItIsUsedMembersStop}</div>
      <div class="tm-set-title">{S.fewerQuestionsForAWhile}</div>
      <div class="tm-chip-row wrap">
        <For each={[[null, S.eachMembersOwnLevel], ['auto', S.autoForEveryone], ['full', S.fullForEveryone]] as const}>
          {([k, label]) => (
            <button class="control-chip" classList={{ on: (c().raiseTo ?? null) === k }} onClick={() => void teamsAct({ kind: 'saveCompany', company: { ...c(), raiseTo: k } })}>
              {label}
            </button>
          )}
        </For>
      </div>
      <div class="tm-small muted">{S.neverAboveAMembersHighestLevel}</div>
      <Show when={teams.allowRules.length}>
        <div class="tm-set-sub">{S.alwaysAllowed}</div>
        <For each={teams.allowRules}>
          {([memberId, key]) => (
            <div class="tm-set-row">
              <span class="tm-switch-title">
                {memberName(memberId)} · {key}
              </span>
              <button class="text-btn" onClick={() => void teamsAct({ kind: 'removeAllow', memberId, key })}>
                {S.remove}
              </button>
            </div>
          )}
        </For>
      </Show>
    </>
  );
}

/** Growth (the app's GrowthSettings): Import from Agent Memory, and what every member knows about the user (Remove). */
function GrowthSettings() {
  const [importing, setImporting] = createSignal(false);
  return (
    <>
      <div class="tm-set-title">{S.growth}</div>
      <div class="tm-small muted">{S.copiesYourGlobalAgentMemoryNotes}</div>
      <button
        class="text-btn tm-advanced"
        disabled={importing()}
        onClick={() => {
          setImporting(true);
          void teamsAct({ kind: 'importAgentMemory' }).then((r) => {
            setImporting(false);
            const n = Number(r.text ?? 0);
            if (!r.ok) showToast(fmt(S.importFailedError, { error: r.error ?? '' }), 'error');
            else showToast(n > 0 ? plural(S.importedCountNotes, n) : S.nothingNewToImport, 'success');
          });
        }}
      >
        {S.importFromAgentMemory}
      </button>
      <div class="tm-set-sub">{S.whatMembersKnowAboutYou}</div>
      <Show when={teams.you.length} fallback={<div class="tm-small muted">{S.nothingYetMembersAddLinesWhen}</div>}>
        <For each={teams.you}>
          {(line) => (
            <div class="tm-set-row">
              <span class="tm-switch-title">{line.replace(/^- /, '')}</span>
              <button class="text-btn" onClick={() => void teamsAct({ kind: 'removeYouLine', line })}>
                {S.remove}
              </button>
            </div>
          )}
        </For>
      </Show>
    </>
  );
}
