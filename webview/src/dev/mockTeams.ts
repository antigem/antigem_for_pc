// The mock host's Teams (the Teams page in a browser, no extension): an in-memory company with the same rules as
// src/core/teams/TeamCore.ts for what the page can do in step 8.0 (members, teams, pause, member files).
// `?teams` starts with three members in a team and some activity; without it the company is empty.
import type { HostToView, ViewToHost } from '@shared/protocol';
import { Access, defaultCompany, defaultLook, type ChatLine, type Member, type MemberView, type RoundView, type Team, type TeamChat, type TeamsSnapshot, type TeamTask, type GrowthRow, type NeedRow, type Routine } from '@shared/teams';
import * as RS from '@shared/routineSchedule';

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
  // routines (8.6): one the user made, one paused; Raj's suggestion waits in Needs you
  const routineChat = (m: Member): string => {
    const have = chats.find((c) => c.memberIds.length === 1 && c.memberIds[0] === m.id && c.title.startsWith('⏰'));
    if (have) return have.id;
    const c: TeamChat = { id: `c_r_${m.id}`, kind: 'group', title: `⏰ ${m.name} · Routines`, memberIds: [m.id], hostId: m.id, teamId: null, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: Date.now(), updatedAt: Date.now() };
    chats.push(c);
    return c.id;
  };
  const routine = (id: string, memberId: string, title: string, schedule: string, instructions: string, over: Partial<Routine> = {}): Routine => ({
    id,
    memberId,
    title,
    schedule,
    instructions,
    postTo: routineChat(members.find((m) => m.id === memberId)!),
    notify: false,
    alsoAtNight: false,
    paused: false,
    lastRunAt: 0,
    nextRunAt: RS.next(RS.parse(schedule)!, Date.now()) ?? 0,
    stats: '{}',
    createdAt: now - 4e6,
    ...over,
  });
  const routines: Routine[] = seed
    ? [
        routine('r_prs', 'm_raj', 'Open pull requests', 'weekdays 09:00', 'List the open pull requests and who should review each. NOTHING NEW if nothing changed.', { lastRunAt: now - 8e7, stats: JSON.stringify({ runs: 4, last: 'posted' }) }),
        routine('r_deps', 'm_lin', 'Dependency check', 'weekly mon,thu 10:30', 'Check for outdated dependencies with known security issues.', { paused: true, stats: JSON.stringify({ runs: 1, last: 'nothing new' }) }),
      ]
    : [];
  if (seed)
    needs.push({
      id: 'routine-ava',
      kind: 'routine',
      memberId: 'm_ava',
      taskId: null,
      chatId: 'c_t_back',
      payload: JSON.stringify({
        item: JSON.stringify({ schedule: 'daily 17:00', title: 'Review digest', instructions: 'Sum up the reviews of the day in 3 lines.', postTo: 'c_t_back', notify: false }),
        text: '"Review digest" · every day at 17:00\nSum up the reviews of the day in 3 lines.',
        tool: 'routine',
        why: 'a routine for Ava',
        options: [],
      }),
      level: 1,
      createdAt: now - 1e5,
    });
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
    routines: structuredClone(routines),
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
        // a routine suggestion accepted: the routine as suggested
        if (a.kind === 'answerNeed' && i >= 0 && needs[i].kind === 'routine' && a.action === 'accept') {
          const d = JSON.parse((JSON.parse(needs[i].payload) as { item: string }).item) as { schedule: string; title: string; instructions: string; postTo: string | null };
          const r = routine(`r_${Date.now()}`, needs[i].memberId!, d.title, d.schedule, d.instructions);
          if (d.postTo) r.postTo = d.postTo;
          routines.push(r);
        }
        if (i >= 0) needs.splice(i, 1);
        if (a.kind === 'answerNeed' && a.action === 'always') allow.push(['m_lin', 'Bash(git push)']);
        return null;
      }
      case 'createRoutine': {
        const d = a.draft;
        const spec = RS.parse(d.schedule);
        if (!spec) throw new Error('When should it run?');
        if (!d.instructions.trim()) throw new Error('Say what to do');
        const r = routine(`r_${Date.now()}`, d.memberId, d.title.trim() || d.instructions.trim().split(/[.\n]/)[0].slice(0, 60), RS.format(spec), d.instructions.trim(), { notify: !!d.notify, createdAt: Date.now() });
        if (d.postTo) r.postTo = d.postTo;
        routines.push(r);
        activity.unshift({ at: Date.now(), kind: 'routine', text: `Routine added: "${r.title}"` });
        return r.id;
      }
      case 'updateRoutine': {
        const i = routines.findIndex((x) => x.id === a.routine.id);
        const spec = RS.parse(a.routine.schedule);
        if (i < 0 || !spec) throw new Error('When should it run?');
        const m = members.find((x) => x.id === a.routine.memberId)!;
        routines[i] = { ...a.routine, schedule: RS.format(spec), postTo: a.routine.postTo ?? routineChat(m), nextRunAt: RS.next(spec, Date.now()) ?? 0 };
        return null;
      }
      case 'setRoutinePaused': {
        const r = routines.find((x) => x.id === a.id);
        if (r) Object.assign(r, { paused: a.paused, nextRunAt: a.paused ? r.nextRunAt : (RS.next(RS.parse(r.schedule)!, Date.now()) ?? 0) });
        return null;
      }
      case 'deleteRoutine': {
        const i = routines.findIndex((x) => x.id === a.id);
        if (i >= 0) routines.splice(i, 1);
        return null;
      }
      case 'runRoutine': {
        const r = routines.find((x) => x.id === a.id);
        if (!r) throw new Error('No routine');
        if (members.find((m) => m.id === r.memberId)?.agent === 'AGY') throw new Error("Dee can't work: Antigravity is not reachable");
        setTimeout(() => {
          line(r.postTo!, r.memberId, `⏰ ${r.title}\n\nNo open pull requests changed since yesterday except #7 (needs Ava).`, r.notify ? 2 : 1);
          r.stats = JSON.stringify({ ...JSON.parse(r.stats || '{}'), last: 'posted' });
          r.lastRunAt = Date.now();
          push();
        }, 1_500);
        return null;
      }
      case 'createFromPlan': {
        // (the host's share/teamShare.ts: names first, members, teams, paused routines)
        const chosen = a.picks.filter((p) => p.include);
        if (!chosen.length) throw new Error('Pick at least one member');
        for (const p of chosen) if (members.some((m) => m.name.toLowerCase() === p.name.trim().toLowerCase())) throw new Error(`There is already a member called ${p.name.trim()}`);
        const made = new Map<string, string>();
        for (const p of chosen) {
          const pm = a.plan.members.find((x) => x.name === p.plan)!;
          const m = mk(`m_${Math.random().toString(16).slice(2, 12)}`, p.name.trim(), p.agent, pm.role, pm.look.pet, pm.look.colorSet, Date.now());
          m.talk = { model: p.model, effort: p.effort };
          members.push(m);
          made.set(pm.name.toLowerCase(), m.id);
        }
        for (const t of a.plan.teams) {
          const ids = t.members.map((n) => made.get(n.toLowerCase())).filter((x): x is string => !!x);
          if (!ids.length) continue;
          const team: Team = { id: `t_${Date.now()}`, name: t.name, purpose: t.purpose, lead: (t.lead && made.get(t.lead.toLowerCase())) || null, members: ids, folder: null, reach: 'leads', paused: false, createdAt: Date.now(), updatedAt: Date.now() };
          teams.push(team);
          for (const id of ids) members.find((m) => m.id === id)!.teams.push(team.id);
          chats.push({ id: `c_${team.id}`, kind: 'team', title: team.name, memberIds: ids, hostId: team.lead ?? null, teamId: team.id, mutedUntil: 0, notifyMode: 'default', lastReadSeq: 0, holds: [], createdAt: Date.now(), updatedAt: Date.now() });
        }
        activity.unshift({ at: Date.now(), kind: 'member', text: `You added ${made.size} members` });
        return [...made.values()][0] ?? null;
      }
      case 'exportTeams':
        // (the host's save dialog; the mock pretends it saved)
        return null;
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
        // the host's file dialogs: a saved file / a phone-made team file
        if (m.action.kind === 'exportTeams' || m.action.kind === 'importTeamFile') {
          const text =
            m.action.kind === 'exportTeams'
              ? '/home/you/Backend.antigem-team.md'
              : JSON.stringify({
                  version: 1,
                  teams: [{ name: 'Review pair', purpose: 'One builds, one reviews strictly.', lead: 'Ben', members: ['Ben', 'Raj'], notes: '' }],
                  members: [
                    { name: 'Ben', role: 'Builder', about: '', soul: 'You write clean code.', look: { kind: 'pet', pet: 'GEMMY', colorSet: 2, emoji: '', color: '' }, agent: 'DSH', model: 'deepseek-v4', effort: '', workModel: '', workEffort: '', access: 'full', self: '- I test first.', people: '', memory: '' },
                    { name: 'Raj', role: 'Reviewer', about: '', soul: 'You review strictly.', look: { kind: 'pet', pet: 'GEMMY', colorSet: 5, emoji: '', color: '' }, agent: 'CLAUDE', model: 'claude-haiku-4-5', effort: 'low', workModel: '', workEffort: '', access: 'edit', self: '', people: '', memory: '' },
                  ],
                  routines: [{ member: 'Raj', title: 'Review digest', schedule: 'daily 17:00', instructions: 'Sum up the reviews.', notify: false, alsoAtNight: false }],
                });
          setTimeout(() => post({ type: 'teamsDone', reqId: m.reqId, ok: true, id: null, text }), 200);
          return true;
        }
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
