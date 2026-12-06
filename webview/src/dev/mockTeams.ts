// The mock host's Teams (the Teams page in a browser, no extension): an in-memory company with the same rules as
// src/core/teams/TeamCore.ts for what the page can do in step 8.0 (members, teams, pause, member files).
// `?teams` starts with three members in a team and some activity; without it the company is empty.
import type { HostToView, ViewToHost } from '@shared/protocol';
import { Access, defaultCompany, defaultLook, type ChatLine, type Member, type MemberView, type RoundView, type Team, type TeamChat, type TeamsSnapshot, type TeamTask, type GrowthRow, type NeedRow } from '@shared/teams';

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
  // chats: each team's chat (+ groups the page makes); lines and rounds as the engine would write them
  const chats: TeamChat[] = teams.map((t) => ({ id: `c_${t.id}`, kind: 'team', title: t.name, memberIds: t.members, hostId: t.lead ?? null, teamId: t.id, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: t.createdAt, updatedAt: t.updatedAt }));
  const lines = new Map<string, ChatLine[]>();
  const rounds: Record<string, RoundView> = {};
  let seq = 0;
  const line = (chatId: string, speaker: string, text: string, level = 1, extra: Partial<ChatLine> = {}) => {
    const l: ChatLine = { seq: ++seq, chatId, speaker, text, mentions: [], level, createdAt: Date.now(), ...extra };
    lines.set(chatId, [...(lines.get(chatId) ?? []), l]);
    return l;
  };
  if (seed) {
    line('c_t_back', 'user', 'What is left for the login fix?');
    line('c_t_back', 'm_raj', 'The token refresh. @Lin can you check the expiry edge case?', 2);
    line('c_t_back', 'm_lin', 'Checked: a token expiring **during** a request is refreshed twice. Fix is a 3-line change in `auth.ts`.', 1, { digest: 'What it did: ran 2 commands, edited 1 file' });
    line('c_t_back', 'core', 'Dee can\'t answer: Antigravity is not reachable.', 0);
  }
  // tasks (8.3): a user task to the lead, split into two children, one waiting on the other
  const task = (num: number, over: Partial<TeamTask>): TeamTask => ({ id: `k${num}`, num, title: '', brief: '', owner: 'm_raj', requester: 'user', rootId: 'k1', depth: 0, needs: [], status: 'todo', note: '', result: '', evidence: '', attempts: 0, rework: 0, qa: '', createdAt: now - 1e6, updatedAt: now - num * 1000, ...over });
  const tasks: TeamTask[] = seed
    ? [
        task(1, { title: 'Fix the login refresh', brief: 'Tokens expiring during a request are refreshed twice. Fix it and add a test.', team: 't_back', status: 'waiting', note: 'Raj: waiting on #2 and #3', userWords: 'fix the login refresh bug', cardChat: 'c_t_back', startedAt: now - 9e5 }),
        task(2, { title: 'Patch auth.ts', brief: 'Refresh once per expiry.', owner: 'm_lin', requester: 'm_raj', parent: 'k1', depth: 1, team: 't_back', status: 'done', result: 'Changed `refreshOnce()` to keep one promise per token.', evidence: '2 commands (all passed), 1 file changed (auth.ts)', reviewer: 'm_ava', doneAt: now - 3e5 }),
        task(3, { title: 'Test the double refresh', brief: 'A test that fails before the patch.', owner: 'm_ava', requester: 'm_raj', parent: 'k1', depth: 1, team: 't_back', needs: ['k2'], status: 'needs_you', question: 'Should the test hit the real token server or a stub?' }),
      ]
    : [];
  if (seed) line('c_t_back', 'core', '#1 Fix the login refresh · Raj · waiting\n  #2 Patch auth.ts · Lin · done ✓\n  #3 Test the double refresh · Ava · needs you', 1, { taskRef: 'k1' });
  // growth (8.4): a lead's rule suggestion, Raj's history, Lin saved a lesson, what members know about the user
  const needs: NeedRow[] = seed
    ? [
        { id: 'rule-t_back', kind: 'rule', memberId: 'm_raj', taskId: null, chatId: null, payload: JSON.stringify({ item: 't_back', text: 'Every API change gets a review by Ava.', tool: 'rule', why: 'for team Backend' }), level: 1, createdAt: now - 6e5 },
        // safety (8.5): an outward approval, a task question, the Antigravity setup question, the daily budget
        {
          id: 'n_push',
          kind: 'approval',
          memberId: 'm_lin',
          taskId: 'k2',
          chatId: 'x',
          payload: JSON.stringify({ item: 'k', text: 'run the command: git push origin fix/login', tool: 'Bash', why: 'for task #2 "Patch auth.ts", asked by Raj · it reaches outside (asks at every level)', detail: '$ git push origin fix/login', key: 'Bash(git push)', outward: true }),
          level: 3,
          createdAt: now - 5e5,
        },
        { id: 'q_k3', kind: 'question', memberId: 'm_ava', taskId: 'k3', chatId: null, payload: JSON.stringify({ item: 'k3', text: 'Should the test hit the real token server or a stub?', tool: 'task', why: 'Ava asks about task #3 "Test the double refresh"' }), level: 3, createdAt: now - 4e5 },
        { id: 'setup-AGY', kind: 'setup', memberId: null, taskId: null, chatId: null, payload: JSON.stringify({ item: 'AGY', text: 'Add the Teams tools to Antigravity? Members on it can then see colleagues, write to them and take tasks. It adds one MCP entry to its settings; other chats are refused by the tools themselves.', tool: 'setup', why: 'for members on Antigravity' }), level: 3, createdAt: now - 3e5 },
        { id: 'budget-today', kind: 'budget', memberId: null, taskId: null, chatId: null, payload: JSON.stringify({ item: '', text: "Today's team budget (300 member turns) is used. Work members started waits until tomorrow; your own chats still answer.", tool: 'budget', why: 'the daily budget in Teams settings' }), level: 3, createdAt: now - 2e5 },
      ]
    : [];
  const allow: [string, string][] = seed ? [['m_raj', 'Bash(npm publish)']] : [];
  const grew = new Set(seed ? ['m_lin'] : []);
  const you = seed ? ['- The user likes short answers. (added by Raj, 2026-12-06)'] : [];
  const history: Record<string, GrowthRow[]> = seed
    ? { m_raj: [{ id: 2, memberId: 'm_raj', file: 'SELF.md', op: 'add', before: null, after: '- 6 Dec · I agree the reply shape with Lin before coding.', because: 'after a review in task #2', at: now - 4e5, undoneAt: null }, { id: 1, memberId: 'm_raj', file: 'PEOPLE.md#Ava', op: 'add', before: null, after: '- 6 Dec · Reviews auth code strictly; wants tests first.', because: 'in the chat "Backend"', at: now - 8e5, undoneAt: null }] }
    : {};
  const sendLines = (chatId: string) => post({ type: 'teamsChatLines', view: { chatId, lines: structuredClone(lines.get(chatId) ?? []) } });
  const health = (m: Member): MemberView['health'] =>
    m.agent === 'AGY' ? { ok: false, reason: 'Antigravity is not reachable', fix: 'OPEN_TROUBLESHOOT', model: '', onBackup: false, effort: '' } : { ok: true, reason: '', fix: 'NONE', model: m.talk.model, onBackup: false, effort: m.talk.effort };
  const snap = (): TeamsSnapshot => ({
    version,
    leader: true,
    company: { ...company },
    members: members.map((m) => ({ member: structuredClone(m), grew: grew.has(m.id), health: health(m), working: m.id === 'm_lin' ? 'answering you in a DM' : null, paused: m.paused || company.paused || teams.some((t) => t.paused && m.teams.includes(t.id)) })),
    teams: structuredClone(teams),
    chats: chats.map((chat) => {
      const ls = lines.get(chat.id) ?? [];
      const last = ls[ls.length - 1];
      return {
        chat: structuredClone(chat),
        unread: ls.filter((l) => l.seq > chat.lastReadSeq && l.level >= 1 && l.speaker !== 'user').length,
        last: last ? { seq: last.seq, speaker: last.speaker, text: last.text, at: last.createdAt, level: last.level } : null,
      };
    }),
    topics: [],
    activity: [...activity],
    needs: needs.length,
    rounds: structuredClone(rounds),
    held: { count: seed ? 2 : 0, places: seed ? ['Lin · Backend', 'Raj · a DM'] : [] },
    tasks: structuredClone(tasks),
    taskWork: {},
    needItems: structuredClone(needs),
    you: [...you],
    usedToday: { all: seed ? 42 : 0, free: seed ? 17 : 0 },
    allowRules: structuredClone(allow),
  });
  const push = () => {
    version++;
    setTimeout(() => post({ type: 'teams', snap: snap() }), 60);
  };
  const detail = (id: string) => {
    const f = files.get(id) ?? {};
    post({ type: 'teamsMember', detail: { id, files: { 'SOUL.md': f['SOUL.md'] ?? '', 'SELF.md': f['SELF.md'] ?? '', 'PEOPLE.md': f['PEOPLE.md'] ?? '', 'MEMORY.md': f['MEMORY.md'] ?? '' }, topics: [], history: structuredClone(history[id] ?? []), feedbackWaiting: id === 'm_raj' ? 2 : 0, life: id === 'm_raj' ? [{ seq: 1, memberId: id, at: now - 3e6, place: 'DM', text: 'You asked about the login bug; I found the cause in auth.ts.' }] : [] } });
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
      case 'readTeamNotes':
        return null;
      case 'createGroup': {
        const ids = a.members.filter((id) => members.some((m) => m.id === id));
        if (!ids.length) throw new Error('Pick at least one member');
        const c: TeamChat = { id: `c_${Math.random().toString(16).slice(2, 10)}`, kind: 'group', title: a.title.trim() || ids.map((id) => members.find((m) => m.id === id)!.name).join(', '), memberIds: ids, hostId: a.hostId ?? ids[0], teamId: null, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: Date.now(), updatedAt: Date.now() };
        chats.push(c);
        return c.id;
      }
      case 'markRead': {
        const c = chats.find((x) => x.id === a.chatId);
        const ls = lines.get(a.chatId) ?? [];
        if (c && ls.length) c.lastReadSeq = ls[ls.length - 1].seq;
        return null;
      }
      case 'postLine': {
        const c = chats.find((x) => x.id === a.chatId);
        if (!c) throw new Error('No chat');
        if (rounds[c.id]?.speaking) {
          rounds[c.id].queued.push(a.text);
          return null;
        }
        line(c.id, 'user', a.text, 1, { replyTo: a.replyTo ?? null });
        const who = /@all/i.test(a.text) ? c.memberIds : [c.hostId ?? c.memberIds[0]];
        let i = 0;
        const nextOne = () => {
          const id = who[i++];
          if (!id) {
            delete rounds[c.id];
            push();
            sendLines(c.id);
            return;
          }
          rounds[c.id] = { speaking: id, queued: rounds[c.id]?.queued ?? [] };
          push();
          setTimeout(() => {
            if (!rounds[c.id]) return;
            const m = members.find((x) => x.id === id)!;
            line(c.id, id, `(mock) ${m.name} here: got it — "${a.text.slice(0, 40)}".`, 2);
            sendLines(c.id);
            nextOne();
          }, 1600);
        };
        nextOne();
        sendLines(c.id);
        return null;
      }
      case 'dropQueued':
        rounds[a.chatId]?.queued.splice(a.index, 1);
        return null;
      case 'stopChat':
        delete rounds[a.chatId];
        return null;
      case 'hold': {
        const c = chats.find((x) => x.id === a.chatId);
        if (c) c.holds = a.on ? [...c.holds, a.memberId] : c.holds.filter((x) => x !== a.memberId);
        return null;
      }
      case 'muteChat':
      case 'continueHeld':
      case 'dropHeld':
        return null;
      case 'createTask': {
        if (!a.brief.trim()) throw new Error('Write what to do');
        const owner = teams.find((t) => t.id === a.to)?.lead ?? a.to;
        const t = task(tasks.length + 1, { id: `k${tasks.length + 1}`, title: a.title.trim() || a.brief.trim().split('\n')[0].slice(0, 60), brief: a.brief, doneWhen: a.doneWhen ?? null, owner, reviewer: a.reviewer ?? null, team: teams.find((x) => x.id === a.to)?.id ?? null, status: 'todo', updatedAt: Date.now() });
        t.rootId = t.id;
        tasks.unshift(t);
        return t.id;
      }
      case 'answerTask':
      case 'retryTask':
      case 'reassignTask': {
        const t = tasks.find((x) => x.id === a.id);
        if (t) Object.assign(t, { status: 'doing', question: null, note: '', updatedAt: Date.now() }, a.kind === 'reassignTask' ? { owner: a.to } : {});
        return null;
      }
      case 'react': {
        for (const ls of lines.values()) for (const l of ls) if (l.seq === a.seq) l.reactions = a.reaction;
        for (const c of chats) sendLines(c.id);
        return null;
      }
      case 'tellWrong':
      case 'praise':
        return null;
      case 'growthSeen':
        grew.delete(a.memberId);
        return null;
      case 'undoGrowth': {
        for (const rows of Object.values(history)) for (const r of rows) if (r.id === a.id) r.undoneAt = Date.now();
        return null;
      }
      case 'resetGrowth':
        history[a.memberId] = [{ id: 9, memberId: a.memberId, file: 'SELF.md', op: 'reset', before: null, after: null, because: 'reset by the user', at: Date.now(), undoneAt: null }, ...(history[a.memberId] ?? [])];
        return null;
      case 'removeYouLine':
        you.splice(you.indexOf(a.line), 1);
        return null;
      case 'answerRule':
      case 'answerLesson':
      case 'answerNeed': {
        const i = needs.findIndex((n) => n.id === a.needId);
        if (i >= 0) needs.splice(i, 1);
        if (a.kind === 'answerNeed' && a.action === 'always') allow.push(['m_lin', 'Bash(git push)']);
        return null;
      }
      case 'removeAllow': {
        const i = allow.findIndex(([m, k]) => m === a.memberId && k === a.key);
        if (i >= 0) allow.splice(i, 1);
        return null;
      }
      case 'importAgentMemory':
        return null;
      case 'cancelTask': {
        const t = tasks.find((x) => x.id === a.id);
        if (t) Object.assign(t, { status: 'cancelled', updatedAt: Date.now() });
        return null;
      }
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
      if (m.type === 'teamsChat') {
        setTimeout(() => sendLines(m.id), 40);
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
