// The Teams page's state: the host's snapshot (members, teams, chats, activity), member pages' details, and the
// page's navigation stack (the app's TeamsScreen routes + TeamsNav). Actions go to the host (TeamCore.act) and come
// back with their result, so an editor can show "There is already a member called Raj" in place.
import { createEffect, createRoot, createSignal, onCleanup } from 'solid-js';
import { createStore, reconcile } from 'solid-js/store';
import type { ChatLine, MemberDetailView, MemberView, TeamsAction, TeamsSnapshot, TeamPlan } from '@shared/teams';
import { host } from '../host';
import { send } from '../state/store';

/** Where the Teams page is (a small stack: back goes one step). */
export type TeamsRoute =
  | { kind: 'home' }
  | { kind: 'member'; id: string }
  | { kind: 'edit'; id: string | null }
  | { kind: 'settings' }
  | { kind: 'routines' }
  /** A template (imported = null) or an imported file's review. */
  | { kind: 'plan'; imported: TeamPlan | null }
  | { kind: 'team'; id: string }
  | { kind: 'chat'; id: string }
  | { kind: 'task'; id: string };

export const [teamsOpen, setTeamsOpenRaw] = createSignal(false);
/** Opened once: the page stays alive while hidden (its tab and scroll survive a trip to the chat). */
export const [teamsEverOpened, setTeamsEverOpened] = createSignal(false);

const EMPTY: TeamsSnapshot = {
  version: -1,
  leader: false,
  company: null as unknown as TeamsSnapshot['company'],
  members: [],
  teams: [],
  chats: [],
  topics: [],
  activity: [],
  needs: 0,
  rounds: {},
  held: { count: 0, places: [] },
  tasks: [],
  taskWork: {},
  needItems: [],
  you: [],
  usedToday: { all: 0, free: 0 },
  allowRules: [],
  routines: [],
};

const [snap, setSnap] = createStore<TeamsSnapshot>(structuredClone(EMPTY));
export const teams = snap;
export const teamsLoaded = () => snap.version >= 0;

const [details, setDetails] = createStore<Record<string, MemberDetailView>>({});
export const memberDetail = (id: string): MemberDetailView | undefined => details[id];

const [chatLines, setChatLines] = createStore<Record<string, ChatLine[]>>({});
/** A chat's newest lines (oldest first), once its page asked for them. */
export const linesOf = (chatId: string): ChatLine[] | undefined => chatLines[chatId];
export function requestChat(id: string) {
  send({ type: 'teamsChat', id });
}

/** Opens a task's page on top of the Teams page. */
export function openTeamTask(taskId: string) {
  setTeamsEverOpened(true);
  setTeamsOpenRaw(true);
  pushTeams({ kind: 'task', id: taskId });
}

/** Opens a group / team / side chat's page on top of the Teams page. */
export function openTeamChat(chatId: string) {
  setTeamsEverOpened(true);
  setTeamsOpenRaw(true);
  pushTeams({ kind: 'chat', id: chatId });
}

const stack = createRoot(() => createSignal<TeamsRoute[]>([{ kind: 'home' }]));
export const teamsRoute = () => {
  const s = stack[0]();
  return s[s.length - 1];
};
export const teamsDepth = () => stack[0]().length;
/** Forward (a page slid in from the right) or back (the page below slides back in). */
export const [teamsForward, setTeamsForward] = createSignal(true);

export function pushTeams(r: TeamsRoute) {
  setTeamsForward(true);
  stack[1]((s) => [...s, r]);
}

/** Leaves r only while it is on top (a page that closes twice must not take the page below with it). */
export function popTeams(r?: TeamsRoute) {
  setTeamsForward(false);
  stack[1]((s) => (s.length > 1 && (!r || s[s.length - 1] === r) ? s.slice(0, -1) : s));
}

export function teamsHome() {
  setTeamsForward(false);
  stack[1]([{ kind: 'home' }]);
}

/** Opens the Teams page (a member's page on top when memberId is given). */
export function openTeams(memberId?: string) {
  setTeamsEverOpened(true);
  setTeamsOpenRaw(true);
  send({ type: 'teamsOpen' });
  if (memberId) {
    stack[1]([{ kind: 'home' }, { kind: 'member', id: memberId }]);
  }
}

/** The Needs-you sheet (the strip, the pet's glance, the status bar item open it). */
export const [needsSheet, setNeedsSheet] = createSignal(false);

/** Opens the Teams page with the Needs-you sheet on top. */
export function openTeamsNeeds() {
  openTeams();
  setNeedsSheet(true);
}

export function closeTeams() {
  setTeamsOpenRaw(false);
}

/**
 * A page of something that may go (a member, team or chat deleted here or in another window): back once it was shown
 * and is gone, or when it never shows up (a page opened right after Create waits for the host's next list).
 */
export function closeWhenGone(present: () => boolean, onBack: () => void) {
  let seen = false;
  const timer = setTimeout(() => !seen && onBack(), 4000);
  onCleanup(() => clearTimeout(timer));
  createEffect(() => {
    if (present()) {
      seen = true;
      clearTimeout(timer);
    } else if (seen && teams.version >= 0) onBack();
  });
}

export function memberView(id: string | null | undefined): MemberView | undefined {
  return id ? snap.members.find((m) => m.member.id === id) : undefined;
}

export function requestMember(id: string) {
  send({ type: 'teamsMember', id });
}

let reqSeq = 0;
const waiting = new Map<string, (r: { ok: boolean; id?: string | null; error?: string | null; text?: string | null }) => void>();

/** Runs an action in the host; resolves with its result (error: why it was refused). */
export function teamsAct(action: TeamsAction): Promise<{ ok: boolean; id?: string | null; error?: string | null; text?: string | null }> {
  const reqId = `t${++reqSeq}`;
  return new Promise((resolve) => {
    waiting.set(reqId, resolve);
    // a plain copy: parts of it may come from the page's store (proxies can't be posted to the host)
    send({ type: 'teamsAction', reqId, action: JSON.parse(JSON.stringify(action)) as TeamsAction });
  });
}

// the drawer's Teams button shows Needs you from the start
send({ type: 'teamsOpen' });

host.onMessage((m) => {
  if (m.type === 'teams') setSnap(reconcile(m.snap, { key: 'id', merge: true }));
  else if (m.type === 'teamsMember') setDetails(m.detail.id, reconcile(m.detail));
  else if (m.type === 'teamsChatLines') setChatLines(m.view.chatId, reconcile(m.view.lines, { key: 'seq' }));
  else if (m.type === 'teamsDone') {
    const f = waiting.get(m.reqId);
    waiting.delete(m.reqId);
    f?.({ ok: m.ok, id: m.id, error: m.error, text: m.text });
  }
});
