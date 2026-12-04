import { app, BrowserWindow, clipboard, dialog, ipcMain, Menu, shell } from 'electron';
import * as path from 'path';
import { promises as fs, watch, FSWatcher, existsSync, statSync } from 'fs';
import * as os from 'os';
import * as pty from '@lydell/node-pty';
import { registerSearch } from './search';
import { registerLsp, stopAllLsp } from './lsp';
import { registerAi } from './ai';
import { registerDebug } from './debug';
import { registerMcp } from './mcp';
import { registerGit } from './git';
import { registerUpdater } from './updater';
import { registerSetup } from './setup';
import { registerPkg } from './pkg';
import { registerLibs } from './libs';
import { registerGithub } from './github';
import { registerHistory, beforeWrite, afterWrite } from './history';
import { registerMerge } from './merge';
import { registerExtensions } from './extensions';

// 테스트용: 별도 데이터 폴더를 쓰면 평소 세션(열린 폴더/탭)을 건드리지 않는다.
if (process.env.MINI_CODE_USER_DATA) app.setPath('userData', process.env.MINI_CODE_USER_DATA);

// ---------- 연결 프로그램 / 명령줄로 연 파일 ----------

/** 명령줄 인자에서 열 파일·폴더 경로만 골라낸다 (옵션과 없는 경로는 뺀다) */
function pathsFromArgv(argv: string[], cwd: string): { path: string; isDir: boolean }[] {
  const out: { path: string; isDir: boolean }[] = [];
  // 개발 중: [electron, '.', ...] / 앱: [Mini Code.exe, ...] (중간에 Chromium 옵션이 끼어들 수 있다)
  const self = [app.getAppPath(), process.execPath].map((p) => path.resolve(p).toLowerCase());
  for (const a of argv.slice(1)) {
    if (!a || a.startsWith('-')) continue;
    const p = path.resolve(cwd, a);
    if (self.includes(p.toLowerCase())) continue; // 앱 자신 (개발 중의 '.')
    try {
      out.push({ path: p, isDir: statSync(p).isDirectory() });
    } catch {
      /* 없는 경로 */
    }
  }
  return out;
}

let launchPaths = pathsFromArgv(process.argv, process.cwd());
ipcMain.handle('app:launchPaths', () => {
  const p = launchPaths;
  launchPaths = [];
  return p;
});

// 창은 하나만: 이미 켜져 있으면 그 창에서 연다 (업데이트 직후엔 이전 창이 닫히는 중이라 예외)
const afterUpdate = process.argv.includes('--after-update');
if (!app.requestSingleInstanceLock() && !afterUpdate) app.exit(0);
app.on('second-instance', (_e, argv, cwd) => {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
  const paths = pathsFromArgv(argv, cwd);
  if (paths.length) win.webContents.send('app:openPaths', paths);
});

registerSearch(ipcMain);
registerLsp(ipcMain, () => win);
const mcp = registerMcp(ipcMain, () => win);
registerAi(ipcMain, () => win, mcp.agentEndpoint);
const stopDebug = registerDebug(ipcMain, () => win);
registerGit(ipcMain);
registerSetup(ipcMain);
registerPkg(ipcMain);
registerLibs(ipcMain);
registerGithub(ipcMain);
registerHistory(ipcMain);
registerMerge(ipcMain);
registerExtensions(ipcMain, () => win);
registerUpdater(ipcMain, () => win);

let win: BrowserWindow | null = null;
let forceClose = false;

// ---------- 터미널 (의사 터미널, pty) ----------
const terminals = new Map<number, pty.IPty>();
let nextTermId = 1;

function defaultShell() {
  if (process.platform === 'win32') return 'powershell.exe';
  return process.env.SHELL || '/bin/bash';
}

/** PATH 에서 실행 파일 찾기 */
function whichSync(exe: string): string | null {
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (!dir) continue;
    const p = path.join(dir, exe);
    if (existsSync(p)) return p;
  }
  return null;
}

/** 설정에서 고른 셸. 없으면 PowerShell 로. */
function pickShell(pref?: string): { file: string; args: string[] } {
  if (process.platform !== 'win32') return { file: defaultShell(), args: [] };
  switch (pref) {
    case 'cmd':
      return { file: 'cmd.exe', args: [] };
    case 'pwsh': {
      const p = whichSync('pwsh.exe') ?? ['C:\\Program Files\\PowerShell\\7\\pwsh.exe'].find(existsSync);
      if (p) return { file: p, args: ['-NoLogo'] };
      break;
    }
    case 'gitbash': {
      const p = [
        'C:\\Program Files\\Git\\bin\\bash.exe',
        'C:\\Program Files (x86)\\Git\\bin\\bash.exe',
        path.join(os.homedir(), 'AppData\\Local\\Programs\\Git\\bin\\bash.exe'),
      ].find(existsSync);
      if (p) return { file: p, args: ['--login', '-i'] };
      break;
    }
  }
  return { file: 'powershell.exe', args: ['-NoLogo'] };
}

ipcMain.handle('term:create', (_e, cwd: string | null, cols: number, rows: number, command?: string, shellPref?: string) => {
  const id = nextTermId++;
  // 파일 실행(command 있음)은 항상 PowerShell
  const picked = command ? { file: defaultShell(), args: [] as string[] } : pickShell(shellPref);
  const shell = picked.file;
  // 실행할 명령이 있으면 입력으로 타이핑하지 않고 인자로 넘긴다.
  // (한글 경로를 PSReadLine 에 빠르게 입력하면 글자가 깨지는 문제 회피)
  let args: string[] = picked.args;
  if (command) {
    args =
      process.platform === 'win32'
        ? ['-NoLogo', '-NoExit', '-EncodedCommand', Buffer.from(command, 'utf16le').toString('base64')]
        : ['-c', `${command}; exec ${shell}`];
  }
  const p = pty.spawn(shell, args, {
    name: 'xterm-256color',
    cols,
    rows,
    cwd: cwd || os.homedir(),
    env: process.env as Record<string, string>,
  });
  p.onData((data) => win?.webContents.send('term:data', id, data));
  p.onExit(({ exitCode }) => {
    terminals.delete(id);
    win?.webContents.send('term:exit', id, exitCode);
  });
  terminals.set(id, p);
  return { id, shell: path.basename(shell, '.exe') };
});

ipcMain.on('term:write', (_e, id: number, data: string) => terminals.get(id)?.write(data));
ipcMain.on('term:resize', (_e, id: number, cols: number, rows: number) => {
  try {
    terminals.get(id)?.resize(Math.max(cols, 1), Math.max(rows, 1));
  } catch {
    /* 이미 종료된 터미널 */
  }
});
ipcMain.on('term:kill', (_e, id: number) => {
  terminals.get(id)?.kill();
  terminals.delete(id);
});

function killAllTerminals() {
  for (const p of terminals.values()) p.kill();
  terminals.clear();
}

function createWindow() {
  win = new BrowserWindow({
    width: 1280,
    height: 800,
    backgroundColor: '#1e1e1e',
    title: 'Mini Code',
    // 기본 제목 표시줄을 숨기고 HTML 로 그린다. 최소화/최대화/닫기 버튼은 Windows 가 그려 준다.
    titleBarStyle: 'hidden',
    titleBarOverlay: { color: '#333333', symbolColor: '#cccccc', height: 30 },
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.loadFile(path.join(__dirname, '..', '..', 'static', 'index.html'));

  // 저장 안 된 탭이 있으면 렌더러에게 먼저 물어본다.
  win.on('close', (e) => {
    if (!forceClose) {
      e.preventDefault();
      win?.webContents.send('app:request-close');
    }
  });
  win.on('closed', () => {
    killAllTerminals();
    stopAllLsp();
    stopDebug();
    win = null;
  });

  Menu.setApplicationMenu(null);
}

// 메뉴와 제목 표시줄은 렌더러(menubar.ts)가 HTML 로 그린다 (테마 색을 따르도록).
ipcMain.on('window:titleBarColors', (_e, color: string, symbolColor: string) => {
  try {
    win?.setTitleBarOverlay({ color, symbolColor, height: 30 });
  } catch {
    /* 지원하지 않는 환경 */
  }
});

// 입력 칸 붙여넣기/복사용 (편집기·터미널 밖)
ipcMain.handle('clipboard:read', () => clipboard.readText());
ipcMain.handle('clipboard:write', (_e, text: string) => clipboard.writeText(String(text)));

ipcMain.on('window:action', (_e, action: string) => {
  const wc = win?.webContents;
  if (!win || !wc) return;
  switch (action) {
    case 'zoomIn': wc.setZoomLevel(Math.min(wc.getZoomLevel() + 0.5, 5)); break;
    case 'zoomOut': wc.setZoomLevel(Math.max(wc.getZoomLevel() - 0.5, -4)); break;
    case 'resetZoom': wc.setZoomLevel(0); break;
    case 'fullscreen': win.setFullScreen(!win.isFullScreen()); break;
    case 'devtools': wc.toggleDevTools(); break;
    case 'cut': wc.cut(); break;
    case 'copy': wc.copy(); break;
    case 'paste': wc.paste(); break;
    case 'quit': win.close(); break; // 저장 안 한 탭 확인을 거친다
  }
});

// ---------- IPC ----------

ipcMain.handle('dialog:openFile', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openFile', 'multiSelections'] });
  if (r.canceled) return [];
  return Promise.all(
    r.filePaths.map(async (p) => ({ path: p, content: await fs.readFile(p, 'utf8') })),
  );
});

ipcMain.handle('dialog:openFolder', async () => {
  const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory'] });
  return r.canceled ? null : r.filePaths[0];
});

ipcMain.handle('dialog:saveAs', async (_e, defaultPath: string) => {
  const r = await dialog.showSaveDialog(win!, { defaultPath });
  return r.canceled || !r.filePath ? null : r.filePath;
});

ipcMain.handle('dialog:confirmUnsaved', async (_e, name: string) => {
  const r = await dialog.showMessageBox(win!, {
    type: 'warning',
    buttons: ['저장', '저장 안 함', '취소'],
    defaultId: 0,
    cancelId: 2,
    noLink: true,
    message: `'${name}'의 변경 내용을 저장할까요?`,
    detail: '저장하지 않으면 변경 내용이 사라집니다.',
  });
  return (['save', 'discard', 'cancel'] as const)[r.response];
});

ipcMain.handle('fs:readDir', async (_e, dir: string) => {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  return entries
    .filter((d) => d.name !== '.git')
    .map((d) => ({ name: d.name, path: path.join(dir, d.name), isDir: d.isDirectory() }))
    .sort((a, b) => (a.isDir === b.isDir ? a.name.localeCompare(b.name) : a.isDir ? -1 : 1));
});

ipcMain.handle('fs:readFile', (_e, p: string) => fs.readFile(p, 'utf8'));
ipcMain.handle('fs:writeFile', async (_e, p: string, content: string) => {
  await beforeWrite(p); // 처음 저장이면 덮어쓰기 전 원래 내용을 기록에 남긴다
  await fs.writeFile(p, content, 'utf8');
  afterWrite(p, content); // 자동 기록 (기다리지 않는다)
});

// ---------- 탐색기 파일 작업 ----------

ipcMain.handle('fs:createFile', (_e, p: string) => fs.writeFile(p, '', { flag: 'wx' })); // 이미 있으면 실패
ipcMain.handle('fs:mkdir', (_e, p: string) => fs.mkdir(p));
ipcMain.handle('fs:rename', async (_e, from: string, to: string) => {
  // 대소문자만 바꾸는 경우가 아니면, 이미 있는 이름으로 덮어쓰지 않는다.
  if (from.toLowerCase() !== to.toLowerCase()) {
    const exists = await fs.access(to).then(() => true, () => false);
    if (exists) throw new Error(`'${path.basename(to)}' 이(가) 이미 있습니다.`);
  }
  await fs.rename(from, to);
});
ipcMain.handle('fs:isDir', (_e, p: string) => fs.stat(p).then((s) => s.isDirectory(), () => null));
ipcMain.handle('fs:trash', (_e, p: string) => shell.trashItem(p)); // 영구 삭제 대신 휴지통으로
ipcMain.handle('shell:reveal', (_e, p: string) => shell.showItemInFolder(p));
// 웹 링크만 기본 브라우저로 연다 (다른 프로그램 실행 방지)
// 도움말 메뉴: 이용약관·개인정보 안내·오픈소스 라이선스 (앱 안 파일을 읽을 수 있는 곳으로 꺼내 연다)
const LEGAL_FILES: Record<string, string[]> = {
  eula: ['static', 'legal', 'EULA.txt'],
  privacy: ['static', 'legal', 'PRIVACY.md'],
  notices: ['static', 'legal', 'ThirdPartyNotices.txt'],
  license: ['LICENSE'],
  trademarks: ['TRADEMARKS.md'],
};
ipcMain.handle('app:legal', async (_e, which: string) => {
  const rel = LEGAL_FILES[which];
  if (!rel) return null;
  const src = path.join(__dirname, '..', '..', ...rel);
  const dir = path.join(app.getPath('userData'), 'legal');
  const dest = path.join(dir, rel[rel.length - 1] === 'LICENSE' ? 'LICENSE.txt' : rel[rel.length - 1]);
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(dest, await fs.readFile(src, 'utf8'), 'utf8');
  return dest;
});
ipcMain.handle('app:about', () => ({ version: app.getVersion(), electron: process.versions.electron, chrome: process.versions.chrome, node: process.versions.node }));

ipcMain.handle('shell:openExternal', (_e, url: string) => {
  if (/^(https?:|mailto:)/i.test(url)) return shell.openExternal(url);
});

// 여러 버튼 중 고르기 (마지막 버튼이 취소). 고른 번호를 돌려준다.
ipcMain.handle('dialog:choose', async (_e, message: string, detail: string, buttons: string[]) => {
  const list = (Array.isArray(buttons) && buttons.length ? buttons : ['확인', '취소']).map(String);
  const r = await dialog.showMessageBox(win!, { type: 'question', buttons: list, defaultId: 0, cancelId: list.length - 1, noLink: true, message, detail });
  return r.response;
});

// 일반 확인 창 (되돌릴 수 없는 작업 전에)
ipcMain.handle('dialog:confirm', async (_e, message: string, detail: string, okLabel: string) => {
  const r = await dialog.showMessageBox(win!, {
    type: 'warning',
    buttons: [okLabel || '확인', '취소'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    message,
    detail,
  });
  return r.response === 0;
});

ipcMain.handle('dialog:confirmDelete', async (_e, name: string, isDir: boolean) => {
  const r = await dialog.showMessageBox(win!, {
    type: 'warning',
    buttons: ['휴지통으로 이동', '취소'],
    defaultId: 0,
    cancelId: 1,
    noLink: true,
    message: `'${name}'${isDir ? ' 폴더와 그 안의 내용' : ''}을(를) 삭제할까요?`,
    detail: '휴지통에서 다시 복원할 수 있습니다.',
  });
  return r.response === 0;
});

// 열린 폴더가 바뀌면 탐색기를 새로 그리도록 알려준다.
let watcher: FSWatcher | null = null;
let watchTimer: NodeJS.Timeout | null = null;
/** 모아 둔 바뀐 파일: 경로 → 'rename'(생기거나 지워짐) | 'change'(내용) */
let watchEvents = new Map<string, string>();
ipcMain.on('watch:folder', (_e, dir: string | null) => {
  watcher?.close();
  watcher = null;
  watchEvents = new Map();
  if (!dir) return;
  try {
    watcher = watch(dir, { recursive: true }, (ev, file) => {
      if (file && /(^|[\\/])\.git([\\/]|$)/.test(file)) return;
      if (file) {
        const full = path.join(dir, file);
        if (watchEvents.get(full) !== 'rename') watchEvents.set(full, ev);
      }
      if (watchTimer) clearTimeout(watchTimer);
      watchTimer = setTimeout(() => {
        // 언어 서버에 알릴 수 있게 무엇이 바뀌었는지도 보낸다 (1 생김, 2 바뀜, 3 지워짐)
        const changes = [...watchEvents].map(([p, kind]) => ({
          path: p,
          type: !existsSync(p) ? 3 : kind === 'rename' ? 1 : 2,
        }));
        watchEvents = new Map();
        win?.webContents.send('fs:changed', changes);
      }, 150);
    });
    watcher.on('error', () => {});
  } catch {
    /* 감시를 못 해도 수동 새로고침은 된다 */
  }
});

// ---------- 코드 정리: Python 은 ruff (WebAssembly 판, 따로 설치 필요 없음) ----------
let ruff: any = null;
ipcMain.handle('format:python', (_e, text: string, indentWidth: number, lineLength: number) => {
  ruff ??= require('@astral-sh/ruff-wasm-nodejs');
  const ws = new ruff.Workspace({ 'indent-width': indentWidth, 'line-length': lineLength });
  try {
    return ws.format(text); // 문법 오류가 있으면 예외
  } finally {
    ws.free?.();
  }
});

ipcMain.on('window:forceClose', () => {
  forceClose = true;
  win?.close();
});

app.whenReady().then(createWindow);
app.on('window-all-closed', () => app.quit());
