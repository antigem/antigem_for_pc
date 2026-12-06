// The mock host's Teams (the Teams page in a browser, no extension): an in-memory company with the same rules as
// src/core/teams/TeamCore.ts for what the page can do in step 8.0 (members, teams, pause, member files).
// `?teams` starts with three members in a team and some activity; without it the company is empty.
import type { HostToView, ViewToHost } from '@shared/protocol';
import { Access, defaultCompany, defaultLook, type Member, type MemberView, type Team, type TeamsSnapshot } from '@shared/teams';

type Post = (m: HostToView) => void;

export function createMockTeams(post: Post, seed: boolean) {
  const now = Date.now();
  let version = 0;
  const company = defaultCompany(now);
  const files = new Map<string, Record<string, string>>();
  const activity: { at: number; kind: string; text: string }[] = [];
  const mk = (id: string, name: string, agent: string, role: string, pet: string, colorSet: number, at: number): Member => ({
    id,
    name,
    role,
    about: '',
    look: { ...defaultLook(), pet, colorSet },
    teams: [],
    reportsTo: null,
    agent,
    talk: { model: '', effort: '' },
    work: null,
    backupModels: [],
    access: Access.EDIT,
    accessCeiling: Access.EDIT,
    folder: null,
    mcpServers: [],
    browser: false,
    growth: true,
    askBeforeSelf: false,
    notify: 'smart',
    paused: false,
    fresh: null,
    createdAt: at,
    updatedAt: at,
  });
  const members: Member[] = [];
  const teams: Team[] = [];
  if (seed) {
    members.push(mk('m_raj', 'Raj', 'CLAUDE', 'Lead', 'KITSU', 1, now - 9e6), mk('m_lin', 'Lin', 'CODEX', 'Developer', 'FROST', 0, now - 8e6), mk('m_ava', 'Ava', 'OPENCODE', 'Reviewer', 'MOCHI', 2, now - 7e6), mk('m_dee', 'Dee', 'AGY', 'Researcher', 'BEEP', 3, now - 6e6));
    members[1].talk = { model: 'gpt-5.5-codex', effort: 'high' };
    teams.push({ id: 't_back', name: 'Backend', purpose: 'APIs and the database', lead: 'm_raj', members: ['m_raj', 'm_lin', 'm_ava'], folder: null, reach: 'leads', paused: false, createdAt: now - 5e6, updatedAt: now - 5e6 });
    for (const m of members.slice(0, 3)) m.teams = ['t_back'];
    files.set('m_raj', { 'SOUL.md': 'You lead the team: you split work, decide when something is good enough, and keep the user informed in short updates.\n', 'MEMORY.md': '- The user likes short answers.\n' });
    activity.unshift({ at: now - 9e6, kind: 'member', text: 'Raj joined' }, { at: now - 8e6, kind: 'member', text: 'Lin joined' }, { at: now - 5e6, kind: 'team', text: 'Team Backend was made' });
    activity.reverse();
  }
  const health = (m: Member): MemberView['health'] =>
    m.agent === 'AGY' ? { ok: false, reason: 'Antigravity is not reachable', fix: 'OPEN_TROUBLESHOOT', model: '', onBackup: false, effort: '' } : { ok: true, reason: '', fix: 'NONE', model: m.talk.model, onBackup: false, effort: m.talk.effort };
  const snap = (): TeamsSnapshot => ({
    version,
    leader: true,
    company: { ...company },
    members: members.map((m) => ({ member: structuredClone(m), health: health(m), working: m.id === 'm_lin' ? 'answering you in a DM' : null, paused: m.paused || company.paused || teams.some((t) => t.paused && m.teams.includes(t.id)) })),
    teams: structuredClone(teams),
    chats: teams.map((t) => ({ chat: { id: `c_${t.id}`, kind: 'team', title: t.name, memberIds: t.members, hostId: t.lead ?? null, teamId: t.id, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: t.createdAt, updatedAt: t.updatedAt }, unread: 0, last: null })),
    topics: [],
    activity: [...activity],
    needs: seed ? 1 : 0,
  });
  const push = () => {
    version++;
    setTimeout(() => post({ type: 'teams', snap: snap() }), 60);
  };
  const detail = (id: string) => {
    const f = files.get(id) ?? {};
    post({ type: 'teamsMember', detail: { id, files: { 'SOUL.md': f['SOUL.md'] ?? '', 'SELF.md': f['SELF.md'] ?? '', 'PEOPLE.md': f['PEOPLE.md'] ?? '', 'MEMORY.md': f['MEMORY.md'] ?? '' }, topics: [], life: id === 'm_raj' ? [{ seq: 1, memberId: id, at: now - 3e6, place: 'DM', text: 'You asked about the login bug; I found the cause in auth.ts.' }] : [] } });
  };
  const run = (a: Extract<ViewToHost, { type: 'teamsAction' }>['action']): string | null => {
    switch (a.kind) {
      case 'createMember': {
        const name = a.member.name.trim().split(/\s+/)[0] ?? '';
        if (!name) throw new Error('A member needs a one-word name');
        if (members.some((m) => m.name.toLowerCase() === name.toLowerCase())) throw new Error(`There is already a member called ${name}`);
        const m = mk(`m_${Math.random().toString(16).slice(2, 12)}`, name, a.member.agent, a.member.role.trim(), a.member.look.pet, a.member.look.colorSet, Date.now());
        m.talk = { model: a.member.model, effort: a.member.effort };
        m.access = a.member.access;
        members.push(m);
        if (a.member.soul.trim()) files.set(m.id, { 'SOUL.md': `${a.member.soul.trim()}\n` });
        activity.unshift({ at: Date.now(), kind: 'member', text: `${m.name} joined` });
        return m.id;
      }
      case 'updateMember': {
        const i = members.findIndex((m) => m.id === a.member.id);
        if (i < 0) throw new Error('This member is gone');
        members[i] = { ...a.member, updatedAt: Date.now() };
        if (a.soul != null) files.set(a.member.id, { ...(files.get(a.member.id) ?? {}), 'SOUL.md': a.soul });
        return a.member.id;
      }
      case 'deleteMember': {
        const m = members.find((x) => x.id === a.id);
        members.splice(members.findIndex((x) => x.id === a.id), 1);
        for (const t of teams) t.members = t.members.filter((x) => x !== a.id);
        if (m) activity.unshift({ at: Date.now(), kind: 'member', text: `${m.name} left` });
        return null;
      }
      case 'pauseMember': {
        const m = members.find((x) => x.id === a.id);
        if (m) m.paused = a.paused;
        return null;
      }
      case 'pauseAll':
        company.paused = a.paused;
        return null;
      case 'saveCompany':
        Object.assign(company, a.company, { updatedAt: Date.now() });
        return null;
      case 'startFresh':
        return null;
      case 'writeFile':
        files.set(a.id, { ...(files.get(a.id) ?? {}), [a.name]: a.text });
        detail(a.id);
        return null;
      default:
        throw new Error(`(mock) ${a.kind} comes later`);
    }
  };
  return {
    handle(m: ViewToHost): boolean {
      if (m.type === 'teamsOpen') {
        setTimeout(() => post({ type: 'teams', snap: snap() }), 80);
        return true;
      }
      if (m.type === 'teamsMember') {
        setTimeout(() => detail(m.id), 60);
        return true;
      }
      if (m.type === 'teamsAction') {
        try {
          const id = run(m.action);
          post({ type: 'teamsDone', reqId: m.reqId, ok: true, id });
          push();
        } catch (e) {
          post({ type: 'teamsDone', reqId: m.reqId, ok: false, error: (e as Error).message });
        }
        return true;
      }
      return false;
    },
    /** `?teams=page` opens the Teams page at start (`?teams=page&member=m_raj`: a member's page). */
    ready() {
      if (seed && new URLSearchParams(location.search).get('teams') === 'page') {
        const member = new URLSearchParams(location.search).get('member');
        setTimeout(() => post({ type: 'teamsShow', memberId: member }), 400);
      }
    },
  };
}
