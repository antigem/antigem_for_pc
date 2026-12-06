// The Markdown and JSON files of Teams under ~/.antigem/teams/: port of the app's data/teams/store/TeamFiles.kt
// (docs/teams/10-storage-and-tools.md § Files). Everything a person may read or edit is a plain file; every write is a
// temp file + rename (store/fsx.ts), so a killed window never leaves half a file. Same layout as the phone:
//   company.json  YOU.md  members/<id>/{member.json, SOUL.md, SELF.md, PEOPLE.md, MEMORY.md, notes/}
//   teams/<id>/{team.json, TEAM.md}
// `ANTIGEM_TEAMS_DIR` moves the whole folder (tests).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  type CompanySettings,
  companyJson,
  type Member,
  memberJson,
  normalizeCompany,
  normalizeMember,
  normalizeTeam,
  type Team,
  teamJson,
} from '../models';
import { listDirs, readJson, readText, writeAtomic, writeJson } from './fsx';

/** The member files a person reads and edits. */
export const MEMBER_FILES = ['SOUL.md', 'SELF.md', 'PEOPLE.md', 'MEMORY.md'] as const;

export function teamsRoot(): string {
  return process.env.ANTIGEM_TEAMS_DIR || path.join(os.homedir(), '.antigem', 'teams');
}

/** Ids become folder names: letters, digits, '-' and '_' only. */
export function safeId(id: string): string {
  return [...id].filter((c) => /[\p{L}\p{N}_-]/u.test(c)).join('').slice(0, 64) || '_';
}

export class TeamFiles {
  /** Called after every write (TeamCore bumps its version and tells other windows). */
  onWrite: (() => void) | null = null;

  constructor(readonly root: string = teamsRoot()) {}

  get membersDir() {
    return path.join(this.root, 'members');
  }
  get teamsDir() {
    return path.join(this.root, 'teams');
  }
  get companyFile() {
    return path.join(this.root, 'company.json');
  }
  get youFile() {
    return path.join(this.root, 'YOU.md');
  }

  memberDir(id: string) {
    return path.join(this.membersDir, safeId(id));
  }
  teamDir(id: string) {
    return path.join(this.teamsDir, safeId(id));
  }

  // ------------------------------------------------------------------ company

  readCompany(): CompanySettings {
    return normalizeCompany(readJson<unknown>(this.companyFile) ?? {});
  }

  writeCompany(c: CompanySettings) {
    writeJson(this.companyFile, companyJson(c));
    this.onWrite?.();
  }

  readYou(): string {
    return readText(this.youFile) ?? '';
  }

  writeYou(text: string) {
    writeAtomic(this.youFile, text);
    this.onWrite?.();
  }

  // ------------------------------------------------------------------ members

  listMembers(): Member[] {
    return listDirs(this.membersDir)
      .map((d) => this.readMember(d))
      .filter((m): m is Member => !!m)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  readMember(id: string): Member | null {
    return normalizeMember(readJson<unknown>(path.join(this.memberDir(id), 'member.json')));
  }

  writeMember(m: Member) {
    writeJson(path.join(this.memberDir(m.id), 'member.json'), memberJson(m));
    this.onWrite?.();
  }

  /** SOUL.md, SELF.md, PEOPLE.md, MEMORY.md or notes/<topic>.md of a member ("" when missing). */
  readMemberFile(id: string, name: string): string {
    return readText(path.join(this.memberDir(id), safeRel(name))) ?? '';
  }

  writeMemberFile(id: string, name: string, text: string) {
    writeAtomic(path.join(this.memberDir(id), safeRel(name)), text);
    this.onWrite?.();
  }

  memberFilePath(id: string, name: string): string {
    return path.join(this.memberDir(id), safeRel(name));
  }

  deleteMember(id: string) {
    fs.rmSync(this.memberDir(id), { recursive: true, force: true });
    this.onWrite?.();
  }

  // ------------------------------------------------------------------ teams

  listTeams(): Team[] {
    return listDirs(this.teamsDir)
      .map((d) => this.readTeam(d))
      .filter((t): t is Team => !!t)
      .sort((a, b) => a.createdAt - b.createdAt);
  }

  readTeam(id: string): Team | null {
    return normalizeTeam(readJson<unknown>(path.join(this.teamDir(id), 'team.json')));
  }

  writeTeam(t: Team) {
    writeJson(path.join(this.teamDir(t.id), 'team.json'), teamJson(t));
    this.onWrite?.();
  }

  readTeamNotes(id: string): string {
    return readText(path.join(this.teamDir(id), 'TEAM.md')) ?? '';
  }

  writeTeamNotes(id: string, text: string) {
    writeAtomic(path.join(this.teamDir(id), 'TEAM.md'), text);
    this.onWrite?.();
  }

  deleteTeam(id: string) {
    fs.rmSync(this.teamDir(id), { recursive: true, force: true });
    this.onWrite?.();
  }
}

/** A member file name inside its folder: "SOUL.md", "notes/x.md"; never "..", never absolute. */
function safeRel(name: string): string {
  const parts = name
    .split(/[\\/]+/)
    .filter((p) => p && p !== '.' && p !== '..')
    .map((p) => p.replace(/[^\p{L}\p{N}._ -]/gu, ''))
    .filter(Boolean);
  return parts.length ? path.join(...parts) : '_';
}
