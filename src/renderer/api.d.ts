interface ExtPack {
  id: string;
  source: 'builtin' | 'user';
  dir: string;
  installed: boolean;
  enabled: boolean;
  manifest: any;
  grammars: Record<string, any>;
  error?: string;
}

interface DirEntry {
  name: string;
  path: string;
  isDir: boolean;
}

interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string;
  exclude: string;
}

interface SearchMatch {
  line: number;
  col: number;
  length: number;
  text: string;
}

interface SearchResult {
  files?: { path: string; rel: string; matches: SearchMatch[] }[];
  total?: number;
  truncated?: boolean;
  error?: string;
  cancelled?: boolean;
}

interface Api {
  openFileDialog(): Promise<{ path: string; content: string }[]>;
  openFolderDialog(): Promise<string | null>;
  saveAsDialog(defaultPath: string): Promise<string | null>;
  confirmUnsaved(name: string): Promise<'save' | 'discard' | 'cancel'>;
  readDir(dir: string): Promise<DirEntry[]>;
  readFile(path: string): Promise<string>;
  writeFile(path: string, content: string): Promise<void>;
  getPathForFile(file: File): string;
  createFile(path: string): Promise<void>;
  mkdir(path: string): Promise<void>;
  rename(from: string, to: string): Promise<void>;
  isDir(path: string): Promise<boolean | null>; // 없으면 null
  trash(path: string): Promise<void>;
  reveal(path: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  confirmDelete(name: string, isDir: boolean): Promise<boolean>;
  search(root: string, query: string, opts: SearchOptions): Promise<SearchResult>;
  cancelSearch(): Promise<void>;
  replaceInFile(path: string, query: string, opts: SearchOptions, replacement: string): Promise<number>;
  listFiles(root: string): Promise<string[]>;
  extList(): Promise<{ packs: ExtPack[]; userDir: string }>;
  extSetInstalled(id: string, on: boolean): Promise<{ ok: boolean }>;
  extSetEnabled(id: string, on: boolean): Promise<{ ok: boolean }>;
  extRemove(id: string): Promise<{ ok: boolean; message?: string }>;
  extImport(src?: string): Promise<{ ok: boolean; id?: string; name?: string; message?: string; cancelled?: boolean }>;
  extImportFolder(): Promise<{ ok: boolean; id?: string; name?: string; message?: string; cancelled?: boolean }>;
  extExport(id: string): Promise<{ ok: boolean; file?: string; message?: string; cancelled?: boolean }>;
  extCreate(name: string, ext: string): Promise<{ ok: boolean; id?: string; dir?: string; file?: string; message?: string }>;
  extCheckTool(command: string, args: string[]): Promise<{ ok: boolean; out: string }>;
  extOpenUserDir(): Promise<string>;
  extGuide(): Promise<string>;
  appLegal(which: 'eula' | 'privacy' | 'notices' | 'license' | 'trademarks'): Promise<string | null>;
  appAbout(): Promise<{ version: string; electron: string; chrome: string; node: string }>;
  lspStart(serverId: string, server: string, cwd: string): Promise<LspStartResult>;
  lspInstall(server: string): Promise<{ ok: boolean; error?: string }>;
  onLspInstallProgress(cb: (server: string, text: string) => void): void;
  formatPython(text: string, indentWidth: number, lineLength: number): Promise<string>;
  lspSend(serverId: string, msg: unknown): void;
  lspStop(serverId: string): void;
  onLspMessage(cb: (serverId: string, msg: any) => void): void;
  onLspExit(cb: (serverId: string, code: number | null) => void): void;
  onLspLog(cb: (serverId: string, text: string) => void): void;
  watchFolder(dir: string | null): void;
  /** type: 1 생김, 2 바뀜, 3 지워짐 (LSP FileChangeType) */
  onFsChanged(cb: (changes: { path: string; type: number }[]) => void): void;
  forceClose(): void;
  setTitleBarColors(color: string, symbolColor: string): void;
  windowAction(action: string): void;
  termCreate(
    cwd: string | null,
    cols: number,
    rows: number,
    command?: string,
    shell?: string,
  ): Promise<{ id: number; shell: string }>;
  termWrite(id: number, data: string): void;
  termResize(id: number, cols: number, rows: number): void;
  termKill(id: number): void;
  onTermData(cb: (id: number, data: string) => void): void;
  onTermExit(cb: (id: number, code: number) => void): void;
  onMenu(cb: (cmd: string) => void): void;
  onRequestClose(cb: () => void): void;
  /** 연결 프로그램/명령줄로 시작할 때 받은 파일·폴더 (한 번만) */
  launchPaths(): Promise<{ path: string; isDir: boolean }[]>;
  /** 이미 켜져 있을 때 다른 파일을 "연결 프로그램"으로 연 경우 */
  onOpenPaths(cb: (paths: { path: string; isDir: boolean }[]) => void): void;
  clipboardRead(): Promise<string>;
  mcpConfigure(enabled: boolean, port: number): Promise<McpInfo>;
  mcpInfo(): Promise<McpInfo>;
  mcpNewToken(): Promise<McpInfo>;
  mcpReply(id: number, ok: boolean, text: string): void;
  onMcpCall(cb: (id: number, tool: string, args: any) => void): void;
  onMcpActivity(cb: () => void): void;
  clipboardWrite(text: string): Promise<void>;
  dbgCheck(python: string): Promise<{ ok: boolean; version?: string; message?: string }>;
  dbgStart(python: string, cwd: string): Promise<{ ok: boolean; message?: string }>;
  dbgSend(msg: unknown): void;
  dbgStop(): void;
  onDbgMessage(cb: (msg: any) => void): void;
  onDbgLog(cb: (text: string) => void): void;
  onDbgExit(cb: (code: number | null) => void): void;
  confirm(message: string, detail?: string, okLabel?: string): Promise<boolean>;
  choose(message: string, detail: string, buttons: string[]): Promise<number>;
  updateStatus(refresh?: boolean): Promise<{ current: string; dir: string | null; online: boolean; mode: 'setup' | 'portable'; available: { version: string; source: 'local' | 'online' } | null; downloading: boolean }>;
  onUpdateProgress(cb: (p: { pct: number | null; mb: number }) => void): void;
  updateInstall(): Promise<{ ok: boolean; message?: string }>;
  onUpdateAvailable(cb: (info: { version: string; current: string; mode: string }) => void): void;
  gitStatus(dir: string): Promise<GitStatus>;
  /** ref: 'HEAD' 또는 '' (스테이지된 내용). 없으면 null */
  gitShow(root: string, file: string, ref: string): Promise<string | null>;
  gitOp(root: string, op: string, args?: unknown): Promise<{ ok: boolean; message?: string; output?: string; branches?: GitBranch[]; commits?: GitCommit[] }>;
  setupCheck(pythonCommand: string): Promise<SetupStatus>;
  setupGitIdentity(name: string, email: string): Promise<{ ok: boolean; message?: string }>;
  docsDir(): Promise<string>;
  pkgList(python: string, cwd: string | null): Promise<{ ok: boolean; message?: string; packages: { name: string; version: string }[] }>;
  pkgInstall(python: string, cwd: string | null, names: string[], upgrade?: boolean): Promise<PkgResult>;
  pkgInstallRequirements(python: string, cwd: string, file: string): Promise<PkgResult>;
  pkgUninstall(python: string, cwd: string | null, name: string): Promise<PkgResult>;
  pkgFreeze(python: string, cwd: string | null): Promise<{ ok: boolean; message?: string; text?: string }>;
  pkgCreateVenv(python: string, cwd: string): Promise<PkgResult>;
  libRun(tool: 'npm' | 'bun' | 'pnpm' | 'yarn' | 'go' | 'cargo', args: string[], cwd: string): Promise<PkgResult>;
  libExists(eco: 'npm' | 'crates', name: string): Promise<boolean>;
  libMavenSearch(cls: string): Promise<{ g: string; a: string; v: string }[]>;
  libMavenFetch(m: { g: string; a: string; v: string }, dir: string): Promise<{ ok: boolean; message?: string; files?: string[] }>;
  libCppHeader(url: string, rel: string, dir: string): Promise<{ ok: boolean; message?: string }>;
  libCppPack(ids: string[], dir: string): Promise<{ ok: boolean; message?: string; names?: string[]; note?: string }>;
  libDts(pkgDir: string): Promise<{ path: string; text: string }[]>;
  libCargoInit(dir: string, file: string): Promise<{ ok: boolean; created?: boolean; message?: string }>;
  pkgMissing(python: string, scriptDir: string, modules: string[]): Promise<{ ok: boolean; missing: string[] }>;
  onPkgOutput(cb: (text: string) => void): void;
  pkgInfo(name: string): Promise<{ name: string; version: string; summary: string } | null>;
  ghStatus(): Promise<{ loggedIn: boolean; login?: string; message?: string }>;
  ghLogin(): Promise<{ ok: boolean; login?: string; message?: string }>;
  ghLogout(): Promise<{ ok: boolean }>;
  ghRemote(root: string): Promise<{ remote: string | null; web?: string | null; hasOther?: boolean }>;
  ghRepos(): Promise<{ ok: boolean; message?: string; login?: string; repos?: GhRepo[] }>;
  ghPublish(root: string, opts: { name: string; description: string; private: boolean }): Promise<{ ok: boolean; message?: string; web?: string; login?: string }>;
  ghClone(url: string, parent: string): Promise<{ ok: boolean; message?: string; dir?: string }>;
  ghOpenWeb(url: string): Promise<void>;
  expInfo(root: string): Promise<ExpInfo>;
  expStart(root: string, name: string): Promise<{ ok: boolean; message?: string; name?: string; base?: string }>;
  expPreview(root: string, source: string, target: string): Promise<{ ok: boolean; message?: string; commits?: { hash: string; subject: string; time: number }[]; total?: number; targetNew?: number; files?: { status: string; path: string }[]; dirty?: boolean }>;
  expMerge(root: string, source: string, target: string): Promise<{ ok: boolean; message?: string; nothing?: boolean; conflict?: boolean; conflicts?: string[]; steps?: string[] }>;
  expAbort(root: string): Promise<{ ok: boolean; message?: string }>;
  expFinish(root: string): Promise<{ ok: boolean; message?: string; remaining?: string[] }>;
  expDiscard(root: string, name: string): Promise<{ ok: boolean; message?: string; base?: string }>;
  expCleanup(root: string, name: string): Promise<{ ok: boolean; message?: string }>;
  histLocal(p: string): Promise<LocalEntry[]>;
  histLocalRead(p: string, id: string): Promise<string | null>;
  histLocalDelete(p: string): Promise<{ ok: boolean }>;
  histSnapshot(p: string, content: string): Promise<void>;
  histLog(root: string, file: string | null, count?: number): Promise<{ ok: boolean; message?: string; commits?: HistCommit[] }>;
  histFiles(root: string, hash: string): Promise<{ ok: boolean; message?: string; files?: HistFile[] }>;
  histPatch(root: string, hash: string): Promise<{ ok: boolean; message?: string; text?: string }>;
  histDiffText(a: string, b: string, name: string): Promise<string | null>;
  histPending(root: string): Promise<{ ok: boolean; message?: string; text?: string }>;
  histRestoreProject(root: string, hash: string, label: string): Promise<{ ok: boolean; message?: string; nothing?: boolean; steps?: string[]; files?: string[] }>;
  aiChatList(): Promise<{ id: string; title: string; updated: number; count: number; cwd: string | null }[]>;
  aiChatLoad(id: string): Promise<AiChat | null>;
  aiChatSave(chat: AiChat): Promise<void>;
  aiChatDelete(id: string): Promise<void>;
  /** Claude Code 가 알려 주는 구독 사용 한도 (rate_limit_info) */
  onAiUsage(cb: (info: any) => void): void;
  aiKeyStatus(): Promise<{ stored: boolean; env: boolean; canEncrypt: boolean }>;
  aiSetKey(key: string): Promise<{ ok: boolean; message?: string }>;
  aiClearKey(): Promise<{ ok: boolean }>;
  aiChat(req: { id: number; model: string; effort: string; system: string; messages: unknown[] }): Promise<void>;
  aiChatCli(req: { id: number; model: string; effort: string; system: string; prompt: string; sessionId?: string; cwd?: string | null; mode?: 'chat' | 'agent'; permission?: 'default' | 'acceptEdits' }): Promise<void>;
  aiCliStatus(): Promise<{ path: string | null }>;
  aiCancel(id: number): void;
  onAiDelta(cb: (id: number, text: string) => void): void;
  onAiDone(cb: (id: number, result: AiDone) => void): void;
}

/** ok 가 false 면 missing(설치 안 됨) 또는 error 사유 */
type LspStartResult = { ok: true } | { ok: false; missing?: boolean; installable?: boolean; message: string };

interface Window {
  api: Api;
}

/** AI 응답이 끝났을 때 (성공/오류/중단) */
interface AiDone {
  content?: unknown[];
  stopReason?: string;
  refusal?: string;
  model?: string;
  usage?: { input: number; output: number; cacheRead: number };
  error?: string;
  aborted?: boolean;
  /** Claude Code 로 대화할 때 이어 갈 세션 */
  sessionId?: string;
  usedTools?: boolean;
}

/** MCP 서버 상태 (Claude Code / Claude Desktop 연결) */
interface McpInfo {
  running: boolean;
  port: number;
  url: string;
  error: string;
  claudeCode: string;
  claudeDesktop: string;
}

/** Git 상태 (main/git.ts) */
interface GitFile {
  path: string;
  orig?: string;
  x: string;
  y: string;
}
interface GitStatus {
  isRepo: boolean;
  root?: string;
  branch?: string;
  noCommits?: boolean;
  detached?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  files?: GitFile[];
  error?: string;
}
interface GitBranch {
  name: string;
  current: boolean;
  upstream?: string;
  remote: boolean;
}
interface GitCommit {
  hash: string;
  subject: string;
  author: string;
  when: string;
}

/** 저장된 AI 대화 */
interface AiChat {
  id: string;
  title: string;
  created: number;
  updated: number;
  /** Claude Code 세션 (이어서 대화할 때) */
  sessionId?: string;
  /** Claude Code 를 실행한 폴더 (세션을 이어 가려면 같은 폴더여야 한다) */
  cwd?: string | null;
  messages: { role: 'user' | 'assistant' | 'note'; text: string; chip?: string; meta?: string }[];
  /** API 모드의 대화 내용 (다음 요청에 그대로 보낸다) */
  api?: { role: 'user' | 'assistant'; content: string | unknown[] }[];
  /** 에이전트의 진행 목록 */
  progress?: { content: string; status: string }[];
}

interface SetupStatus {
  python: { ok: boolean; version: string | null };
  git: { ok: boolean; version: string | null; name: string | null; email: string | null };
  claude: { ok: boolean; path: string | null; loggedIn: boolean; plan: string | null };
}

interface PkgResult { ok: boolean; message?: string; output?: string }

interface GhRepo { fullName: string; name: string; private: boolean; description: string; cloneUrl: string; updated: string }

/** 기록 화면 (main/history.ts) */
interface LocalEntry {
  id: string;
  time: number;
  size: number;
  hash: string;
  source: 'save' | 'original' | 'restore';
}
interface HistCommit {
  hash: string;
  short: string;
  subject: string;
  body: string;
  author: string;
  time: number;
  files: number;
  added: number;
  removed: number;
}
interface HistFile {
  path: string;
  orig?: string;
  status: string;
  added: number;
  removed: number;
}

/** 실험(브랜치)·합치기 상태 (main/merge.ts) */
interface ExpInfo {
  ok: boolean;
  branch: string;
  base: string | null;
  ahead: number;
  behind: number;
  merging: boolean;
  mergeMsg: string;
  conflicts: string[];
}
