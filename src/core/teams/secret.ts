// Who is calling team_mcp: port of the app's data/teams/TeamSecret.kt. A member session's token is
// `<sessionId>.<HMAC(secret, sessionId)>`. The phone keeps the secret in app-private storage; a computer has no place
// an agent running as the same user cannot read, so it lives next to the Teams folder, not in it (members are told
// to read their own notes there), readable only by the user (0600). Every VS Code window shares it (a member's chat may
// run in one window while another window serves the MCP port).
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { readText, writeAtomic } from './store/fsx';

export class TeamSecret {
  private key: Buffer | null = null;

  /** teamsRoot = ~/.antigem/teams: the secret is ~/.antigem/teams.secret. */
  constructor(private readonly teamsRoot: string) {}

  private secret(): Buffer {
    if (this.key) return this.key;
    const f = `${this.teamsRoot}.secret`;
    const have = readText(f)?.trim();
    if (have && /^[0-9a-f]{64}$/.test(have)) return (this.key = Buffer.from(have, 'hex'));
    const fresh = randomBytes(32).toString('hex');
    writeAtomic(f, fresh, 0o600);
    // two windows made one at once: use whichever was written last
    const now = readText(f)?.trim();
    return (this.key = Buffer.from(now && /^[0-9a-f]{64}$/.test(now) ? now : fresh, 'hex'));
  }

  private mac(id: string): string {
    return createHmac('sha256', this.secret()).update(id).digest('hex').slice(0, 32);
  }

  token(sessionId: string): string {
    return `${sessionId}.${this.mac(sessionId)}`;
  }

  /** The session id of a valid token, or null. */
  verify(token: string | null | undefined): string | null {
    const t = (token ?? '').trim();
    const dot = t.lastIndexOf('.');
    if (dot <= 0) return null;
    const id = t.slice(0, dot);
    const given = Buffer.from(t.slice(dot + 1));
    const want = Buffer.from(this.mac(id));
    return given.length === want.length && timingSafeEqual(given, want) ? id : null;
  }
}
