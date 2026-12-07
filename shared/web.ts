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
  /** Show a file of the server's computer in the side panel's viewer. */
  | { type: 'web.openFile'; path: string; line?: number; endLine?: number }
  | { type: 'web.openText'; title: string; content: string; language?: string | null }
  | { type: 'web.download'; name: string; base64: string; mime?: string }
  /** A pop-up message, optionally with one button (its press: web.notifyAction). */
  | { type: 'web.notify'; message: string; level?: 'info' | 'warning' | 'error'; actionId?: string; actionLabel?: string }
  /** "Run in terminal": the browser has no terminal, so the command is shown to copy. */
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
  /** Sub-folders of a folder, for the folder picker (IdeNode[] with only folders, plus the parent). */
  | { op: 'browse'; dir: string }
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

export interface GitDiff {
  path: string;
  staged: boolean;
  diff: string;
  additions: number;
  deletions: number;
}
