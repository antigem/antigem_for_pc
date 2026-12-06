// The approval broker: port of the app's data/teams/safety/Broker.kt (docs/teams/09-safety.md § The approval broker).
// Every approval a member's agent raises in the member's own chats (group seats, side chats, tasks — not the DMs the
// user opened: those show the chat's own card) is decided here: within the member's level it is answered at once,
// outward and risky ones become Needs-you items, a member below its level is refused. The item is kept in the store
// (needs.json), so every VS Code window lists it; the turn waits for the user's answer (Allow once / Always for <member>
// / Deny) and time spent waiting does not count toward the turn's limit. A member's message is never the user's
// approval: only the user's answer here (or on the chat's own card) lets it run.
// Runs in the window that runs members (the leader); other windows forward the user's answer here (host
// TEAM_CHAT_ACTIONS → answerNeed).
import { randomBytes } from 'node:crypto';
import type { ApprovalView } from '../../../../shared/protocol';
import { effectiveAccess } from '../engine/setup';
import type { Member, NeedRow } from '../models';
import type { TeamCore } from '../TeamCore';
import { decide, refusalNote, type Decision } from './policy';

/** What the turn runner does with a request: answer now, or wait for the user. */
export type ApproveResult = { allow: boolean; note?: string } | { wait: Promise<{ allow: boolean; note?: string }>; cancel(): void };

export interface ApproveInput {
  member: Member;
  approval: ApprovalView;
  /** Folders its edits may change without asking at Edit (its work folder). */
  folders: string[];
  /** Where and for what: "for task #12 "Fix login", asked by you", "in Core". */
  why: string;
  taskId: string | null;
  /** The member's native chat the request comes from. */
  chatId: string;
}

/** The user's answer to an approval item. */
export type ApprovalAnswer = 'approve' | 'always' | 'deny';

/** Ids of approval items ("n_" + random, as the app's "n_" + hash). */
export const APPROVAL_NEED = 'n_';

/** The fields an approval item keeps in its payload (beyond the app's item / text / tool / why / options). */
export interface ApprovalPayload {
  item: string;
  text: string;
  tool: string;
  why: string;
  options: string[];
  /** The command / diff / text to look at. */
  detail: string | null;
  /** "Always for <member>" remembers this. */
  key: string;
  outward: boolean;
}

export function approvalPayload(n: NeedRow): ApprovalPayload | null {
  try {
    const p = JSON.parse(n.payload) as Partial<ApprovalPayload>;
    return { item: p.item ?? '', text: p.text ?? '', tool: p.tool ?? '', why: p.why ?? '', options: [], detail: p.detail ?? null, key: p.key ?? '', outward: !!p.outward };
  } catch {
    return null;
  }
}

type Verdict = { allow: boolean; note?: string };

export class TeamBroker {
  /** Need id → the waiting turn's answer. */
  private readonly waits = new Map<string, (v: Verdict) => void>();

  constructor(private readonly core: TeamCore) {}

  /** Approval items a window that ran members before left behind: their turns are gone (the leader calls it once). */
  dropStale() {
    const c = this.core;
    let n = 0;
    for (const row of c.db.openNeeds())
      if (row.kind === 'approval' && !this.waits.has(row.id)) {
        c.db.resolveNeed(row.id);
        n++;
      }
    if (n) c.bump();
  }

  /** The policy's verdict alone (tests). */
  decision(i: Omit<ApproveInput, 'why' | 'taskId' | 'chatId'>): Decision {
    const m = this.core.member(i.member.id) ?? i.member;
    const keys = this.core.db.allowKeys(m.id);
    return decide({ access: effectiveAccess(m, this.core.company.raiseTo), approval: i.approval, folders: i.folders, allowed: (k) => keys.has(k) });
  }

  /** A member's request: allowed / refused by its level and the user's rules, or a Needs-you item the turn waits on. */
  approve(i: ApproveInput): ApproveResult {
    const c = this.core;
    // its level now (the user may have raised everyone since the turn started), never above its ceiling
    const m = c.member(i.member.id) ?? i.member;
    const access = effectiveAccess(m, c.company.raiseTo);
    const d = this.decision(i);
    const word = d.verdict === 'allow' ? 'allowed' : d.verdict === 'deny' ? 'refused' : 'asks you';
    c.db.addActivity('access', `${m.name} wants to ${d.summary.slice(0, 80)} → ${word}`, { memberId: m.id, taskId: i.taskId });
    if (d.verdict === 'allow') return { allow: true };
    if (d.verdict === 'deny') return { allow: false, note: refusalNote(access, d.reason) };
    const a = i.approval;
    const detail =
      [a.preview, a.markdown, a.target && !a.preview ? a.target : null]
        .filter((x): x is string => !!x && !!x.trim())
        .join('\n')
        .slice(0, 4_000) || null;
    const id = `${APPROVAL_NEED}${randomBytes(6).toString('hex')}`;
    const payload: ApprovalPayload = { item: a.key, text: d.summary, tool: d.tool, why: `${i.why} · ${d.reason}`, options: [], detail, key: d.key, outward: d.outward };
    c.db.putNeed({ id, kind: 'approval', memberId: m.id, taskId: i.taskId, chatId: i.chatId, payload: JSON.stringify(payload), level: 3 });
    c.bump();
    let resolve!: (v: Verdict) => void;
    const wait = new Promise<Verdict>((r) => (resolve = r));
    this.waits.set(id, resolve);
    return {
      wait,
      // the request went away by itself (answered on the chat's card, the turn ended or was stopped): its item goes
      cancel: () => {
        if (!this.waits.delete(id)) return;
        c.db.resolveNeed(id);
        c.bump();
      },
    };
  }

  /** The user's answer (Needs you). note: why not, for Deny. */
  answer(needId: string, action: ApprovalAnswer, note?: string | null) {
    const c = this.core;
    const row = c.db.openNeeds().find((n) => n.id === needId);
    // answered already (another window, a second click)
    if (!row) return;
    if (row.kind !== 'approval') throw new Error('Not an approval');
    const p = approvalPayload(row);
    const name = c.member(row.memberId)?.name ?? 'A member';
    const allow = action !== 'deny';
    if (action === 'always' && row.memberId && p?.key) c.db.addAllow(row.memberId, p.key);
    this.settle(row, allow ? { allow: true } : { allow: false, note: note?.trim() ? `The user said no: ${note.trim()}` : 'The user said no. Do it another way, or say in your reply what you needed.' });
    c.db.addActivity('access', `You ${allow ? (action === 'always' ? 'always allow' : 'allowed') : 'refused'} ${name}: ${(p?.text ?? '').slice(0, 80)}`, {
      memberId: row.memberId ?? null,
      taskId: row.taskId ?? null,
    });
    // "Always": the same member's other requests with this key that wait now go too
    if (action === 'always' && row.memberId && p?.key)
      for (const other of c.db.openNeeds())
        if (other.kind === 'approval' && other.memberId === row.memberId && approvalPayload(other)?.key === p.key) this.settle(other, { allow: true });
    c.bump();
  }

  private settle(row: NeedRow, v: Verdict) {
    const resolve = this.waits.get(row.id);
    this.waits.delete(row.id);
    this.core.db.resolveNeed(row.id);
    resolve?.(v);
  }
}
