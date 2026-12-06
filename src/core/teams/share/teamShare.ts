// Templates, export and import: port of the app's data/teams/share/TeamShare.kt (docs/teams/10-storage-and-tools.md §
// Export / import). A TeamPlan is what a template or an exported file proposes; the user reviews every member (agent,
// model, name) and nothing exists until they click Create. Files are Markdown, the same as the phone's: front matter
// `antigem-team: 1`, a readable body, and the data in one ```json antigem-team block. Never chats, letters, the life log
// or secrets; memory and growth only when the user ticks "include memory". A file made on the phone imports here and
// the other way round.
import { Access, normalizePlan, type Member, type PlanMember, type PlanPick, type TeamPlan } from '../models';

export { freeName } from '../models';
import { redact } from '../mcp';
import { cleanName, type TeamCore } from '../TeamCore';
import * as Routines from '../timers/routines';

const BLOCK = '```json antigem-team';

// ------------------------------------------------------------------ export

/** The plan of teamIds (empty = everyone: all teams and the members in none too). */
export function planOf(core: TeamCore, teamIds: string[], includeMemory: boolean): TeamPlan {
  const teams = core.teams.filter((t) => !teamIds.length || teamIds.includes(t.id));
  const ids = teamIds.length ? [...new Set(teams.flatMap((t) => t.members))] : core.members.map((m) => m.id);
  const members = ids.map((id) => core.member(id)).filter((m): m is Member => !!m);
  const r = (s: string) => redact(s.trim());
  return {
    version: 1,
    teams: teams.map((t) => ({
      name: t.name,
      purpose: t.purpose,
      lead: core.member(t.lead)?.name ?? null,
      members: t.members.map((id) => core.member(id)?.name).filter((n): n is string => !!n),
      notes: r(core.files.readTeamNotes(t.id)),
    })),
    members: members.map((m) => planMember(core, m, includeMemory)),
    routines: core.db
      .routines()
      .filter((x) => ids.includes(x.memberId))
      .flatMap((x) => {
        const m = core.member(x.memberId);
        return m ? [{ member: m.name, title: x.title, schedule: x.schedule, instructions: r(x.instructions), notify: x.notify, alsoAtNight: x.alsoAtNight }] : [];
      }),
  };
}

function planMember(core: TeamCore, m: Member, includeMemory: boolean): PlanMember {
  const read = (n: string) => (includeMemory ? redact(core.files.readMemberFile(m.id, n).trim()) : '');
  return {
    name: m.name,
    role: m.role,
    about: m.about,
    soul: redact(core.files.readMemberFile(m.id, 'SOUL.md').trim()),
    look: m.look,
    agent: m.agent,
    model: m.talk.model,
    effort: m.talk.effort,
    workModel: m.work?.model ?? '',
    workEffort: m.work?.effort ?? '',
    access: m.access,
    self: read('SELF.md'),
    people: read('PEOPLE.md'),
    memory: read('MEMORY.md'),
  };
}

const pad = (n: number) => String(n).padStart(2, '0');

/** The file: front matter, a readable body, and the data block. */
export function toMarkdown(title: string, plan: TeamPlan, now = new Date()): string {
  const out: string[] = [];
  const line = (s = '') => out.push(s);
  line('---');
  line(`antigem-team: ${plan.version}`);
  line(`name: ${title.replace(/\n/g, ' ')}`);
  line(`exported: ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`);
  line('---');
  line();
  line(`# ${title}`);
  line();
  line('An AntiGem team. Open AntiGem → Teams → ⋮ → Import a team to add it; you pick each member\'s agent and model before anything is made.');
  for (const t of plan.teams) {
    line();
    line(`## Team ${t.name}`);
    if (t.purpose.trim()) line(t.purpose);
    if (t.lead) line(`Lead: ${t.lead}`);
    line(`Members: ${t.members.join(', ')}`);
  }
  line();
  line('## Members');
  for (const m of plan.members) {
    line();
    line(`### ${m.name}${m.role.trim() ? ` · ${m.role}` : ''}`);
    if (m.about.trim()) line(m.about);
    if (m.soul.trim()) {
      line();
      line(m.soul);
    }
  }
  if (plan.routines.length) {
    line();
    line('## Routines (arrive paused)');
    for (const r of plan.routines) line(`- ${r.member}: ${r.title} (${r.schedule})`);
  }
  line();
  line(BLOCK);
  line(JSON.stringify(plan, null, 2));
  line('```');
  return `${out.join('\n')}\n`;
}

// ------------------------------------------------------------------ import

/** Reads a file made by toMarkdown (here or on the phone), or just its JSON. Throws with words for the user. */
export function parse(text: string): TeamPlan {
  const t = text.replace(/\r\n/g, '\n');
  let json: string;
  if (t.includes(BLOCK)) {
    const after = t.slice(t.indexOf(BLOCK) + BLOCK.length);
    const end = after.indexOf('\n```');
    json = (end >= 0 ? after.slice(0, end) : after).trim();
  } else if (t.trimStart().startsWith('{')) json = t.trim();
  else throw new Error('This is not an AntiGem team file (no antigem-team data in it).');
  const fm = /antigem-team:\s*(\d+)/.exec(t);
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch {
    throw new Error('The team data in this file is damaged.');
  }
  const plan = normalizePlan(raw);
  if ((fm ? parseInt(fm[1], 10) : plan.version) > 1) throw new Error('This team file is from a newer AntiGem. Update the extension first.');
  if (!plan.members.length) throw new Error('The file has no members.');
  return plan;
}

// ------------------------------------------------------------------ create (after the user's review)

/**
 * Makes the members, then the teams, then the routines (paused). Names are checked first, so nothing is made when one
 * is taken. Access is capped at Edit. Returns the made member ids. picks[i].plan names the plan member (after renames).
 */
export function create(core: TeamCore, plan: TeamPlan, picks: PlanPick[], includeMemory: boolean): string[] {
  const chosen = picks.filter((p) => p.include);
  if (!chosen.length) throw new Error('Pick at least one member');
  const names = chosen.map((p) => cleanName(p.name));
  for (const n of names) {
    if (!n) throw new Error('Every member needs a one-word name');
    if (core.members.some((m) => m.name.toLowerCase() === n.toLowerCase())) throw new Error(`There is already a member called ${n}`);
  }
  if (new Set(names.map((n) => n.toLowerCase())).size !== names.length) throw new Error('Two members have the same name');
  const byName = new Map(plan.members.map((m) => [m.name.toLowerCase(), m]));
  // plan name (lower) → new member id
  const made = new Map<string, string>();
  chosen.forEach((p, i) => {
    const pm = byName.get(p.plan.toLowerCase());
    if (!pm) throw new Error(`${p.plan} is not in the plan`);
    const same = p.agent === pm.agent;
    const m = core.createMember({
      name: names[i],
      agent: p.agent,
      role: pm.role,
      about: pm.about,
      model: p.model,
      effort: p.effort,
      soul: pm.soul,
      access: Access.rank(pm.access) > Access.rank(Access.EDIT) ? Access.EDIT : pm.access || Access.EDIT,
      folder: null,
      look: pm.look,
      workModel: same ? pm.workModel : '',
      workEffort: same ? pm.workEffort : '',
    });
    made.set(pm.name.toLowerCase(), m.id);
    if (includeMemory) {
      if (pm.self.trim()) core.files.writeMemberFile(m.id, 'SELF.md', `${pm.self.trim()}\n`);
      if (pm.people.trim()) core.files.writeMemberFile(m.id, 'PEOPLE.md', `${pm.people.trim()}\n`);
      if (pm.memory.trim()) core.files.writeMemberFile(m.id, 'MEMORY.md', `${pm.memory.trim()}\n`);
    }
  });
  for (const t of plan.teams) {
    const ids = t.members.map((n) => made.get(n.toLowerCase())).filter((x): x is string => !!x);
    if (!ids.length) continue;
    const base = t.name.trim() || 'Team';
    let teamName = base;
    for (let n = 2; core.teams.some((x) => x.name.toLowerCase() === teamName.toLowerCase()); n++) teamName = `${base} ${n}`;
    const team = core.createTeam(teamName, t.purpose, (t.lead ? made.get(t.lead.toLowerCase()) : null) ?? null, ids);
    if (t.notes.trim()) core.writeTeamNotes(team.id, `${t.notes.trim()}\n`);
  }
  for (const r of plan.routines) {
    const id = made.get(r.member.toLowerCase());
    if (!id) continue;
    try {
      const x = Routines.create(core, { memberId: id, title: r.title, schedule: r.schedule, instructions: r.instructions, notify: r.notify, alsoAtNight: r.alsoAtNight });
      Routines.setPaused(core, x.id, true);
    } catch {
      // a routine the file got wrong (its time, no instructions) is left out
    }
  }
  core.db.addActivity('member', `You added ${made.size === 1 ? 'a member' : `${made.size} members`} from ${plan.teams[0]?.name ? `"${plan.teams[0].name}"` : 'a plan'}`);
  core.bump();
  return [...made.values()];
}
