// Messages only the browser version uses (`antigem-web`, src/web/ ↔ webview/src/web/). They travel on the same socket
// as the normal HostToView / ViewToHost messages, but VS Code never sends or receives them.

/** Something the server needs the person at the browser to answer (the VS Code dialogs and pickers). */
export type WebRequest =
  | { kind: 'confirm'; message: string; action: string }
  | { kind: 'prompt'; message: string; value: string }
  | { kind: 'choose'; message: string; options: string[] }
  /** Files from this computer; answered with WebUpload[] (null = cancelled). */
  | { kind: 'pickFiles'; multiple: boolean; title?: string; accept?: string }
  /** A folder on the server's computer; answered with its path (null = cancelled). */
  | { kind: 'pickFolder'; start: string }
  /** A desktop notification; answered true when the browser showed it. */
  | { kind: 'systemAlert'; title: string; body: string; conversationId: string | null };

export interface WebUpload {
  name: string;
  /** The file's bytes (no data: prefix). */
  base64: string;
}

export type WebHostToView =
  | { type: 'web.req'; id: string; req: WebRequest }
  /** Answered in another tab (or timed out): close it here. */
  | { type: 'web.cancel'; id: string }
  | { type: 'web.copy'; text: string }
  | { type: 'web.openUrl'; url: string }
  /** Show a file of the server's computer in an editor tab. */
  | { type: 'web.openFile'; path: string; line?: number; endLine?: number }
  | { type: 'web.openText'; title: string; content: string; language?: string | null }
  | { type: 'web.download'; name: string; base64: string; mime?: string }
  /** A pop-up message, optionally with one button (its press: web.notifyAction). */
  | { type: 'web.notify'; message: string; level?: 'info' | 'warning' | 'error'; actionId?: string; actionLabel?: string }
  /** "Run in terminal": runs in a new tab of the page's Terminal panel. */
  | { type: 'web.command'; command: string; cwd?: string | null }
  | { type: 'web.badge'; count: number; tooltip: string }
  /** "Open in editor": the chat in a new browser tab. */
  | { type: 'web.openChatTab'; conversationId: string }
  | { type: 'web.ide.res'; id: string; ok: boolean; data?: unknown; error?: string }
  /** Sent when the tab connects. */
  | { type: 'web.info'; workspace: string; version: string; logFile: string }
  /** A newer version is downloaded and starts next time; [canRestart]: the page may restart AntiGem now (web.restart). */
  | { type: 'web.update'; version: string; canRestart: boolean };

export type WebViewToHost =
  | { type: 'web.res'; id: string; value: unknown }
  /**
   * The tab is on screen / has the focus (desktop notifications only for chats not looked at), and whether this browser
   * lets it show notifications (Notification.permission, or 'unsupported').
   */
  | { type: 'web.focus'; visible: boolean; focused: boolean; notify: string }
  | { type: 'web.notifyAction'; actionId: string }
  | { type: 'web.ide'; id: string; op: IdeOp }
  /** "Restart now" on the update notice: stop, switch to the downloaded version, start again. */
  | { type: 'web.restart' };

/** Files and git for the side panel, answered by the bridge (the same endpoints the Android app's IDE uses). */
export type IdeOp =
  /** One folder's entries (IdeNode[]). */
  | { op: 'tree'; dir: string }
  /** A file to show (IdeFile). */
  | { op: 'read'; path: string }
  /**
   * Writes a file the editor changed (IdeSaveResult). [expectedHash]: the text it was opened with; a file changed on
   * disk since then is not written (conflict) unless [force].
   */
  | { op: 'save'; path: string; content: string; expectedHash?: string; force?: boolean }
  /** When open files last changed on disk (IdeStat[]): the editor notices changes made by agents or other programs. */
  | { op: 'stat'; paths: string[] }
  /**
   * A file's text in git (HEAD: the last commit, INDEX: staged, or a commit's hash, "<hash>^" its parent), for
   * side-by-side diffs ({ text: string | null }). [fromTop]: [file] is relative to the repository's top folder (a
   * commit's file list), else to [project].
   */
  | { op: 'gitShow'; project: string; file: string; ref: string; fromTop?: boolean }
  /** The Terminal panel's shells running in the bridge (TermInfo[]). */
  | { op: 'termList' }
  | { op: 'termKill'; id: string }
  /** Sub-folders of a folder, for the folder picker (IdeNode[] with only folders, plus the parent). */
  | { op: 'browse'; dir: string }
  /**
   * Every file of a project, for Go to file (IdeFileList): git's list (tracked + new, without ignored files) in a git
   * repository, else the folders walked (dependency and build folders left out).
   */
  | { op: 'files'; project: string }
  /**
   * The explorer's right-click actions (answered here, not by the bridge: these never overwrite). create: a new empty
   * file or a folder (parents too; fails when the name is taken); rename: to [newPath] (fails when taken); duplicate:
   * "name copy.ext" beside it (returns the new path); trash: to the system's Trash / Recycle Bin (fails when it
   * cannot: the page then offers delete); delete: removed for good.
   */
  | { op: 'create'; path: string; isDir: boolean }
  | { op: 'rename'; path: string; newPath: string }
  | { op: 'duplicate'; path: string }
  | { op: 'trash'; path: string }
  | { op: 'delete'; path: string }
  /**
   * Files dropped on the explorer from another app, written into [dir] ([rel]: its place inside, / between folders;
   * [dir] entries are folders). [check]: nothing written, only the names already taken are answered. Without
   * [overwrite] a taken name fails. Answer: { written: string[]; exists: string[] } (relative names).
   */
  | { op: 'writeFiles'; dir: string; files: { rel: string; base64?: string; dir?: boolean }[]; overwrite?: boolean; check?: boolean }
  /** Files dropped on the chat from another app: saved in the uploads folder, answered as attachments (ChatAttachment[]). */
  | { op: 'upload'; files: WebUpload[] }
  /** Branches of a project (GitBranch[]), switch to one (or make it: [create]), push, pull, init (the bridge's /api/git/*). */
  | { op: 'gitBranches'; project: string }
  | { op: 'gitCheckout'; project: string; branch: string; create?: boolean }
  | { op: 'gitPush' | 'gitPull' | 'gitInit'; project: string }
  /** The branch's commits, newest first, [limit] from [skip] (GitLog). */
  | { op: 'gitLog'; project: string; skip: number; limit: number }
  /** One commit: message and changed files (GitCommitDetails). */
  | { op: 'gitCommitDetails'; project: string; hash: string }
  /** Git commit generator (src/web/commitGen.ts): whether the ✨ button shows (boolean), and a commit subject for [project] (string). */
  | { op: 'commitGenEnabled' }
  | { op: 'commitMessage'; project: string }
  | { op: 'gitStatus'; project: string }
  | { op: 'gitDiff'; project: string; file: string; staged: boolean }
  | { op: 'gitStage' | 'gitUnstage' | 'gitDiscard'; project: string; paths: string[] }
  | { op: 'gitCommit'; project: string; message: string };

export interface IdeNode {
  name: string;
  path: string;
  isDir: boolean;
  size: number;
}

/** A project's files for Go to file (IdeOp 'files'). */
export interface IdeFileList {
  /** The project folder, absolute. */
  root: string;
  /** Relative to [root], with forward slashes. */
  files: string[];
  /** More files than listed. */
  truncated: boolean;
}

export interface IdeFile {
  path: string;
  size: number;
  /** text | image | binary (from the bridge's X-File-Category; video / audio count as binary here). */
  category: 'text' | 'image' | 'binary';
  mime: string;
  /** text: the content; image: base64; binary / too large: absent. */
  text?: string;
  base64?: string;
  /** Larger than the viewer reads: only the first part is shown (text), or nothing. */
  truncated?: boolean;
  /** sha256 of the whole file (text read in full): the base a save checks against. */
  hash?: string;
  /** Last change on disk (ms). */
  mtime?: number;
}

export type IdeSaveResult =
  | { ok: true; hash: string; mtime: number }
  /** The file changed on disk since it was opened: nothing written. */
  | { ok: false; conflict: true; diskHash: string; diskContent: string; message: string };

export interface IdeStat {
  path: string;
  exists: boolean;
  mtime: number;
  size: number;
}

export interface TermInfo {
  id: string;
  cwd: string;
  shell: string;
  pid: number;
  created: number;
  exited: boolean;
  exitCode: number;
  clients: number;
}

export interface GitFile {
  path: string;
  oldPath?: string;
  /** M A D U R ? */
  status: string;
  staged: boolean;
}

export interface GitStatus {
  isGitRepo: boolean;
  branch: string;
  tracking?: string;
  ahead: number;
  behind: number;
  stagedFiles: GitFile[];
  unstagedFiles: GitFile[];
  untrackedFiles: GitFile[];
  error?: string;
}

export interface GitCommit {
  hash: string;
  shortHash: string;
  author: string;
  /** Relative ("2 hours ago"). */
  date: string;
  message: string;
  /** Not on the remote yet. */
  isUnpushed: boolean;
}

export interface GitLog {
  /** The repository's top folder (a commit's file paths are relative to it). */
  top: string;
  commits: GitCommit[];
}

export interface GitCommitDetails {
  hash: string;
  shortHash: string;
  author: string;
  date: string;
  subject: string;
  body: string;
  /** Relative to the repository's top folder; status M A D R C. */
  changedFiles: { path: string; status: string }[];
}

export interface GitBranch {
  name: string;
  isCurrent: boolean;
  isRemote: boolean;
}

export interface GitDiff {
  path: string;
  staged: boolean;
  diff: string;
  additions: number;
  deletions: number;
}
