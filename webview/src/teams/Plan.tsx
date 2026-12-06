// Templates, import review and export: port of the app's ui/teams/PlanUi.kt (docs/teams/08-ui.md § Creating, 10 § Export
// / import). A team from a template, or an imported `.antigem-team.md` file: every member with its name, agent and model
// for the user to check. Agents start as the file's suggestion when that agent is on, else the user's new-chat agent;
// models start as the agent's default (what the user already uses). Nothing exists until Create (host: share/teamShare.ts).
import { createEffect, createMemo, createSignal, For, on, Show } from 'solid-js';
import { defaultLook, freeName, normalizePlan, type PlanMember, type PlanPick, type TeamPlan } from '@shared/teams';
import type { AgentKind } from '@shared/model';
import { enabledAgents, showToast, state } from '../state/store';
import { MSwitch } from '../components/Settings';
import { Dialog, Icon } from '../ui/primitives';
import { MEMBER_AGENTS, ModelPicker } from './MemberEditor';
import { pushTeams, teams, teamsAct } from './state';
import { fmt, plural, T } from './texts';
import { agentName, TeamsTopBar } from './TeamsScreen';

const U = T.planUi;
const E = T.memberEditor;

/** The built-in templates (docs/teams/08-ui.md § Creating): the app's three; souls are the editor's role texts. */
function templates(): { title: string; plan: TeamPlan }[] {
  const m = (name: string, role: string, soul: string, colorSet: number) => normalizePlan({ members: [{ name, role, soul, look: { ...defaultLook(), pet: 'GEMMY', colorSet } }] }).members[0];
  const plan = (name: string, purpose: string, lead: string, members: PlanMember[]): TeamPlan => ({
    version: 1,
    teams: [{ name, purpose, lead, members: members.map((x) => x.name), notes: '' }],
    members,
    routines: [],
  });
  return [
    {
      title: U.devSquad,
      plan: plan(U.devSquad, U.buildsAndShipsFeaturesALead, 'Maya', [
        m('Maya', E.lead, E.youLeadTheTeamYouSplit, 1),
        m('Theo', U.backendDeveloper, E.youWriteCleanWorkingCodeAnd, 2),
        m('Nina', U.frontendDeveloper, E.youWriteCleanWorkingCodeAnd, 3),
        m('Tess', E.tester, E.youFindBugsYouTryEdge, 4),
      ]),
    },
    {
      title: U.researchDesk,
      plan: plan(U.researchDesk, U.findsAndComparesFactsAndWrites, 'Iris', [
        m('Iris', U.leadResearcher, `${E.youLeadTheTeamYouSplit} ${E.youFindFactsAndCompareOptions}`, 1),
        m('Omar', E.researcher, E.youFindFactsAndCompareOptions, 2),
        m('Lena', E.researcher, E.youFindFactsAndCompareOptions, 3),
        m('Paul', E.writer, E.youWriteClearFriendlyTextFor, 4),
      ]),
    },
    {
      title: U.reviewPair,
      plan: plan(U.reviewPair, U.oneBuildsOneReviewsStrictly, 'Ben', [m('Ben', U.builder, E.youWriteCleanWorkingCodeAnd, 2), m('Vera', E.reviewer, E.youReviewWorkCarefullyCorrectnessFirst, 5)]),
    },
  ];
}

interface Row {
  plan: PlanMember;
  include: boolean;
  name: string;
  agent: AgentKind;
  model: string;
  effort: string;
  /** The file suggested this agent, which is off here. */
  offAgent: string | null;
}

/** Teams ⋮ → Import a team: the host's open dialog, then the review page (nothing is made until Create). */
export async function importTeam() {
  const r = await teamsAct({ kind: 'importTeamFile' });
  if (!r.ok) return showToast(fmt(T.screen.couldntReadItError, { error: r.error ?? '' }), 'error');
  // (cancelled: no file)
  if (!r.text) return;
  pushTeams({ kind: 'plan', imported: normalizePlan(JSON.parse(r.text)) });
}

export function TeamPlanPage(props: { imported: TeamPlan | null; onBack: () => void; onCreated: (memberId: string | null) => void }) {
  const agents = createMemo(() => MEMBER_AGENTS.filter((a) => enabledAgents().includes(a)));
  const fallback = (): AgentKind => (agents().includes(state.defaultAgent) ? state.defaultAgent : (agents()[0] ?? 'CLAUDE'));
  const choices = props.imported ? [] : templates();
  const [which, setWhich] = createSignal(0);
  const plan = createMemo(() => props.imported ?? choices[which()].plan);
  const [rows, setRows] = createSignal<Row[]>([]);
  const [teamName, setTeamName] = createSignal('');
  const [purpose, setPurpose] = createSignal('');
  const [withMemory, setWithMemory] = createSignal(false);
  const [error, setError] = createSignal<string | null>(null);
  const [busy, setBusy] = createSignal(false);
  createEffect(
    on(plan, (p) => {
      const taken: string[] = [];
      const existing = teams.members.map((v) => v.member.name);
      setRows(
        p.members.map((pm) => {
          const suggested = (MEMBER_AGENTS as string[]).includes(pm.agent) ? (pm.agent as AgentKind) : null;
          const agent = suggested && agents().includes(suggested) ? suggested : fallback();
          const name = freeName(existing, pm.name, taken);
          taken.push(name);
          return { plan: pm, include: true, name, agent, model: agent === suggested ? pm.model : '', effort: agent === suggested ? pm.effort : '', offAgent: pm.agent && agent !== pm.agent ? pm.agent : null };
        }),
      );
      setTeamName(p.teams[0]?.name ?? '');
      setPurpose(p.teams[0]?.purpose ?? '');
      setError(null);
    }),
  );
  const hasMemory = () => plan().members.some((m) => m.self.trim() || m.people.trim() || m.memory.trim());
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));
  const create = async () => {
    const base = plan();
    const p = base.teams.length === 1 ? { ...base, teams: [{ ...base.teams[0], name: teamName().trim() || base.teams[0].name, purpose: purpose().trim() }] } : base;
    // the review may have renamed members: the teams and routines follow the new names
    const renames = new Map(rows().map((r) => [r.plan.name.toLowerCase(), r.name.trim() || r.plan.name]));
    const rn = (n: string) => renames.get(n.toLowerCase()) ?? n;
    const renamed: TeamPlan = {
      ...p,
      teams: p.teams.map((t) => ({ ...t, lead: t.lead ? rn(t.lead) : null, members: t.members.map(rn) })),
      members: p.members.map((m) => ({ ...m, name: rn(m.name) })),
      routines: p.routines.map((r) => ({ ...r, member: rn(r.member) })),
    };
    const picks: PlanPick[] = rows().map((r) => ({ plan: rn(r.plan.name), include: r.include, name: r.name, agent: r.agent, model: r.model, effort: r.effort }));
    setBusy(true);
    const res = await teamsAct({ kind: 'createFromPlan', plan: renamed, picks, includeMemory: withMemory() });
    setBusy(false);
    if (!res.ok) return setError(res.error ?? 'Could not create them');
    props.onCreated(res.id ?? null);
  };
  return (
    <div class="tm-home">
      <TeamsTopBar title={props.imported ? U.importATeam : U.newTeamFromATemplate} onBack={props.onBack} />
      <div class="tm-body">
        <div class="tm-settings tm-plan">
          <Show when={choices.length}>
            <div class="tm-chip-row wrap">
              <For each={choices}>
                {(c, i) => (
                  <button class="control-chip" classList={{ on: which() === i() }} onClick={() => setWhich(i())}>
                    {c.title}
                  </button>
                )}
              </For>
            </div>
          </Show>
          <div class="tm-small muted">{U.youPickEachMembersAgentAnd}</div>
          <Show when={error()}>
            <div class="tm-error">{error()}</div>
          </Show>
          <Show when={plan().teams.length === 1}>
            <label class="tm-field">
              <span class="tm-field-label">{U.teamName}</span>
              <input class="tm-input" value={teamName()} onInput={(e) => setTeamName(e.currentTarget.value)} />
            </label>
            <label class="tm-field">
              <span class="tm-field-label">{U.purpose}</span>
              <textarea class="tm-input tm-area" rows={2} value={purpose()} onInput={(e) => setPurpose(e.currentTarget.value)} />
            </label>
          </Show>
          <Show when={hasMemory()}>
            <div class="tm-set-row">
              <span class="tm-switch-title">{U.bringTheirMemoryAndLessonsToo}</span>
              <MSwitch checked={withMemory()} label={U.bringTheirMemoryAndLessonsToo} onChange={setWithMemory} />
            </div>
          </Show>
          <Show when={plan().routines.length}>
            <div class="tm-small muted">{plural(U.countRoutinesComePausedTurnThem, plan().routines.length)}</div>
          </Show>
          <For each={rows()}>
            {(r, i) => (
              <div class="tm-card tm-plan-card">
                <div class="tm-plan-head">
                  <input type="checkbox" checked={r.include} title={U.include} aria-label={`${U.include} ${r.name}`} onChange={(e) => set(i(), { include: e.currentTarget.checked })} />
                  <label class="tm-field tm-grow">
                    <span class="tm-field-label">{U.name}</span>
                    <input class="tm-input" value={r.name} onInput={(e) => set(i(), { name: e.currentTarget.value })} />
                  </label>
                </div>
                <Show when={r.plan.role.trim()}>
                  <div class="tm-row-title small">{r.plan.role}</div>
                </Show>
                <Show when={r.include}>
                  <div class="tm-set-sub">{U.agent}</div>
                  <div class="tm-chip-row wrap">
                    <For each={agents()}>
                      {(a) => (
                        <button class="control-chip" classList={{ on: r.agent === a }} onClick={() => set(i(), { agent: a, model: '', effort: '' })}>
                          {agentName(a)}
                        </button>
                      )}
                    </For>
                  </div>
                  <Show when={r.offAgent}>
                    <div class="tm-small tm-bad">{fmt(U.theFileSuggestedAgentWhichIs, { agent: agentName(r.offAgent!) })}</div>
                  </Show>
                  <ModelPicker agent={r.agent} label={E.modelForChats} model={r.model} effort={r.effort} onModel={(m) => set(i(), { model: m, effort: '' })} onEffort={(ef) => set(i(), { effort: ef })} />
                </Show>
              </div>
            )}
          </For>
        </div>
      </div>
      <button class="tm-fab" disabled={busy() || !rows().some((r) => r.include)} onClick={() => void create()}>
        <Icon name="check" size={20} />
        <span>{U.create}</span>
      </button>
    </div>
  );
}

/** Export teamIds (empty = everyone) to a file the user picks: memory only when ticked. */
export function ExportDialog(props: { open: boolean; teamIds: string[]; title: string; onClose: () => void }) {
  const [withMemory, setWithMemory] = createSignal(false);
  createEffect(on(() => props.open, (o) => o && setWithMemory(false)));
  const save = async () => {
    const r = await teamsAct({ kind: 'exportTeams', teamIds: props.teamIds, title: props.title, includeMemory: withMemory() });
    props.onClose();
    if (!r.ok) showToast(fmt(U.couldntSaveItError, { error: r.error ?? '' }), 'error');
    else if (r.text) showToast(U.saved, 'success');
  };
  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      title={fmt(U.exportName, { name: props.title })}
      actions={
        <>
          <button class="text-btn" onClick={props.onClose}>
            {U.cancel}
          </button>
          <button class="filled-btn" onClick={() => void save()}>
            {U.export}
          </button>
        </>
      }
    >
      <div class="tm-small muted">{U.chatsTasksAndActivityAreNever}</div>
      <div class="tm-set-row">
        <span class="tm-switch-title">{U.includeMemoryAndLessons}</span>
        <MSwitch checked={withMemory()} label={U.includeMemoryAndLessons} onChange={setWithMemory} />
      </div>
    </Dialog>
  );
}
