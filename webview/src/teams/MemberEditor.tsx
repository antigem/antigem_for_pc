// Create or edit a member: port of the app's ui/teams/MemberEditor.kt (docs/teams/08-ui.md § Creating). One page with
// sensible defaults; access and folder folded under Advanced. Models come from the agents' own lists (state.models).
import { createMemo, createSignal, For, Show } from 'solid-js';
import type { AgentKind } from '@shared/model';
import { Access, defaultLook, type MemberLook } from '@shared/teams';
import { enabledAgents, state } from '../state/store';
import { DropdownMenu } from '../ui/primitives';
import { FaceArt, MEMBER_PETS } from './MemberFace';
import { memberDetail, memberView, requestMember, teams, teamsAct } from './state';
import { fmt, T } from './texts';
import { agentName, TeamsTopBar } from './TeamsScreen';

const E = T.memberEditor;

/** Roles to start from: the soul text they suggest (the user can rewrite it). */
const ROLES: [string, string][] = [
  [E.lead, E.youLeadTheTeamYouSplit],
  [E.developer, E.youWriteCleanWorkingCodeAnd],
  [E.reviewer, E.youReviewWorkCarefullyCorrectnessFirst],
  [E.tester, E.youFindBugsYouTryEdge],
  [E.researcher, E.youFindFactsAndCompareOptions],
  [E.writer, E.youWriteClearFriendlyTextFor],
];

/** Agents a member can run on here (DeepSeek Harness joins in Phase 9). */
export const MEMBER_AGENTS: AgentKind[] = ['CLAUDE', 'CODEX', 'OPENCODE', 'AGY'];

/** Thinking levels an agent offers for a model (the app's fallbacks when the model names none). */
function effortLevels(agent: string): string[] {
  if (agent === 'CLAUDE') return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (agent === 'CODEX') return ['minimal', 'low', 'medium', 'high', 'xhigh'];
  return [];
}

export function MemberEditor(props: { memberId: string | null; onDone: (createdId: string | null) => void }) {
  const old = memberView(props.memberId)?.member ?? null;
  if (props.memberId) requestMember(props.memberId);
  const agents = () => MEMBER_AGENTS.filter((a) => enabledAgents().includes(a));
  const n = teams.members.length;
  const [name, setName] = createSignal(old?.name ?? '');
  const [role, setRole] = createSignal(old?.role ?? '');
  const [about, setAbout] = createSignal(old?.about ?? '');
  const [agent, setAgent] = createSignal<string>(old?.agent ?? agents()[0] ?? 'CLAUDE');
  const [model, setModel] = createSignal(old?.talk.model ?? '');
  const [effort, setEffort] = createSignal(old?.talk.effort ?? '');
  const [separateWork, setSeparateWork] = createSignal(!!old?.work);
  const [workModel, setWorkModel] = createSignal(old?.work?.model ?? '');
  const [workEffort, setWorkEffort] = createSignal(old?.work?.effort ?? '');
  const [access, setAccess] = createSignal(old?.access ?? Access.EDIT);
  const [folder, setFolder] = createSignal(old?.folder ?? '');
  const [look, setLook] = createSignal<MemberLook>(old?.look ?? { ...defaultLook(), pet: MEMBER_PETS[n % MEMBER_PETS.length], colorSet: n % 4 });
  // the soul arrives with the member's details (editing); a new member starts empty
  const [soulEdited, setSoulEdited] = createSignal<string | null>(null);
  const soul = () => soulEdited() ?? (props.memberId ? (memberDetail(props.memberId)?.files['SOUL.md'] ?? '') : '');
  const [advanced, setAdvanced] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [saving, setSaving] = createSignal(false);

  const save = async () => {
    if (saving()) return;
    setSaving(true);
    setError(null);
    const f = folder().trim() || null;
    const r = old
      ? await teamsAct({
          kind: 'updateMember',
          member: {
            ...old,
            name: name(),
            role: role().trim(),
            about: about().trim(),
            look: look(),
            agent: agent(),
            talk: { model: model(), effort: effort() },
            work: separateWork() ? { model: workModel(), effort: workEffort() } : null,
            access: access(),
            accessCeiling: Access.rank(access()) > Access.rank(old.accessCeiling) ? access() : old.accessCeiling,
            folder: f,
          },
          // untouched: SOUL.md stays as it is (its text may not have arrived yet)
          soul: soulEdited(),
        })
      : await teamsAct({
          kind: 'createMember',
          member: {
            name: name(),
            agent: agent(),
            role: role(),
            about: about(),
            model: model(),
            effort: effort(),
            soul: soul(),
            access: access(),
            folder: f,
            look: look(),
            workModel: separateWork() ? workModel() : '',
            workEffort: separateWork() ? workEffort() : '',
          },
        });
    setSaving(false);
    if (!r.ok) setError(r.error ?? 'Could not save');
    else props.onDone(old ? null : (r.id ?? null));
  };

  return (
    <div class="tm-home">
      <TeamsTopBar
        title={old ? fmt(E.editName, { name: old.name }) : E.newMember}
        onBack={() => props.onDone(null)}
        actions={
          <button class="text-btn" disabled={saving()} onClick={() => void save()}>
            {E.save}
          </button>
        }
      />
      <div class="tm-body tm-form">
        <Show when={error()}>
          <div class="tm-error">{error()}</div>
        </Show>
        <Field label={E.nameOneWord}>
          <input class="tm-input" value={name()} onInput={(e) => setName(e.currentTarget.value)} spellcheck={false} />
        </Field>
        <Label text={E.face} />
        <div class="tm-faces-pick" role="radiogroup" aria-label={E.face}>
          <For each={MEMBER_PETS}>
            {(k) => {
              const selected = () => look().kind === 'pet' && look().pet === k;
              return (
                <button class="tm-face-pick" classList={{ on: selected() }} role="radio" aria-checked={selected()} aria-label={k.charAt(0) + k.slice(1).toLowerCase()} onClick={() => setLook({ ...look(), kind: 'pet', pet: k })}>
                  <FaceArt look={{ ...look(), kind: 'pet', pet: k }} size={44} name={name()} />
                </button>
              );
            }}
          </For>
        </div>
        <div class="tm-chip-row">
          <span class="tm-small">{E.colours}</span>
          <For each={[0, 1, 2, 3]}>
            {(i) => (
              <button class="control-chip" classList={{ on: look().colorSet === i }} onClick={() => setLook({ ...look(), colorSet: i })}>
                {i + 1}
              </button>
            )}
          </For>
        </div>
        <Label text={E.role} />
        <div class="tm-chip-row wrap">
          <For each={ROLES}>
            {([r, s]) => (
              <button
                class="control-chip"
                classList={{ on: role() === r }}
                onClick={() => {
                  setRole(r);
                  if (!soul().trim() || ROLES.some((x) => x[1] === soul().trim())) setSoulEdited(s);
                }}
              >
                {r}
              </button>
            )}
          </For>
        </div>
        <Field label={E.role}>
          <input class="tm-input" value={role()} onInput={(e) => setRole(e.currentTarget.value)} />
        </Field>
        <Field label={E.oneLineColleaguesSee}>
          <input class="tm-input" value={about()} onInput={(e) => setAbout(e.currentTarget.value)} />
        </Field>
        <Label text={E.wordAgent} />
        <div class="tm-chip-row wrap">
          <For each={agents()}>
            {(a) => (
              <button
                class="control-chip"
                classList={{ on: agent() === a }}
                onClick={() => {
                  if (agent() === a) return;
                  setAgent(a);
                  setModel('');
                  setEffort('');
                  setWorkModel('');
                  setWorkEffort('');
                }}
              >
                {agentName(a)}
              </button>
            )}
          </For>
        </div>
        <Show when={old && old.agent !== agent()}>
          <div class="tm-warn">{fmt(E.changingTheAgentStartsNewChats, { name: old!.name })}</div>
        </Show>
        <ModelPicker agent={agent()} label={E.modelForChats} model={model()} effort={effort()} onModel={(m) => (setModel(m), setEffort(''))} onEffort={setEffort} />
        <label class="tm-switch-row">
          <span>
            <span class="tm-switch-title">{E.aDifferentModelForTasks}</span>
            <span class="tm-switch-sub">{E.talkFastWorkDeepAQuick}</span>
          </span>
          <input type="checkbox" class="tm-check" checked={separateWork()} onChange={(e) => setSeparateWork(e.currentTarget.checked)} />
        </label>
        <Show when={separateWork()}>
          <ModelPicker agent={agent()} label={E.modelForTasks} model={workModel()} effort={workEffort()} onModel={(m) => (setWorkModel(m), setWorkEffort(''))} onEffort={setWorkEffort} />
        </Show>
        <Label text={E.personalitySoul} />
        <textarea class="tm-input tm-area" rows={5} placeholder={E.whoIsThisMemberHowDo} value={soul()} onInput={(e) => setSoulEdited(e.currentTarget.value)} />
        <button class="text-btn tm-advanced" onClick={() => setAdvanced(!advanced())}>
          {advanced() ? E.hideAdvanced : E.advancedAccessAndFolder}
        </button>
        <Show when={advanced()}>
          <Label text={E.whatItMayDoWithoutAsking} />
          <div class="tm-chip-row wrap">
            <For
              each={
                [
                  [Access.TALK, E.talkOnly],
                  [Access.READ, E.wordRead],
                  [Access.EDIT, E.wordEdit],
                  [Access.AUTO, E.auto],
                  [Access.FULL, E.full],
                ] as const
              }
            >
              {([k, label]) => (
                <button class="control-chip" classList={{ on: access() === k }} onClick={() => setAccess(k)}>
                  {label}
                </button>
              )}
            </For>
          </div>
          <div class="tm-small muted">
            {access() === Access.TALK
              ? E.onlyTalksAndUsesItsTeam
              : access() === Access.READ
                ? E.readsFilesAndSearchesChangesNothing
                : access() === Access.EDIT
                  ? E.changesFilesAndRunsEverydayCommands
                  : access() === Access.AUTO
                    ? E.onlyRiskyActionsAsk
                    : E.everythingExceptActionsThatReachOutside}
          </div>
          <Field label={E.workFolderEmptyHome}>
            <input class="tm-input" value={folder()} onInput={(e) => setFolder(e.currentTarget.value)} spellcheck={false} />
          </Field>
        </Show>
        <div style={{ height: '32px' }} />
      </div>
    </div>
  );
}

function Label(props: { text: string }) {
  return <div class="tm-label">{props.text}</div>;
}

function Field(props: { label: string; children: any }) {
  return (
    <label class="tm-field">
      <span class="tm-field-label">{props.label}</span>
      {props.children}
    </label>
  );
}

/** A model of the agent (only what it offers now; "Agent's default" = none chosen) and its thinking level. */
export function ModelPicker(props: { agent: string; label: string; model: string; effort: string; onModel: (m: string) => void; onEffort: (e: string) => void }) {
  const models = createMemo(() => state.models[props.agent as AgentKind]?.models ?? []);
  const [open, setOpen] = createSignal(false);
  const [openEffort, setOpenEffort] = createSignal(false);
  let anchor: HTMLButtonElement | undefined;
  let effortAnchor: HTMLButtonElement | undefined;
  const shown = () => models().find((m) => m.id === props.model)?.displayName ?? (props.model.trim() || E.agentsDefault);
  const missing = () => !!props.model.trim() && models().length > 0 && !models().some((m) => m.id === props.model);
  const levels = () => effortLevels(props.agent);
  return (
    <>
      <Label text={props.label} />
      <div class="tm-chip-row">
        <button class="text-btn" classList={{ 'tm-bad': missing() }} ref={anchor} onClick={() => setOpen(true)}>
          {missing() ? fmt(E.shownNoLongerOffered, { shown: shown() }) : shown()}
        </button>
        <Show when={levels().length}>
          <button class="text-btn" ref={effortAnchor} onClick={() => setOpenEffort(true)}>
            {fmt(E.thinkingValue, { value: props.effort || E.modelDefault2 })}
          </button>
        </Show>
      </div>
      <DropdownMenu
        anchor={() => anchor}
        open={open()}
        onClose={() => setOpen(false)}
        items={[
          { label: E.agentsDefault, onClick: () => (setOpen(false), props.onModel('')) },
          ...models().map((m) => ({ label: m.displayName || m.id, onClick: () => (setOpen(false), props.onModel(m.id)) })),
          ...(models().length ? [] : [{ label: E.theModelListIsNotLoaded, onClick: () => setOpen(false) }]),
        ]}
      />
      <DropdownMenu
        anchor={() => effortAnchor}
        open={openEffort()}
        onClose={() => setOpenEffort(false)}
        items={[{ label: E.modelDefault, onClick: () => (setOpenEffort(false), props.onEffort('')) }, ...levels().map((l) => ({ label: l, onClick: () => (setOpenEffort(false), props.onEffort(l)) }))]}
      />
    </>
  );
}
