// 언어 서버(LSP) 프로세스 관리: stdio 로 JSON-RPC 메시지를 주고받아 렌더러에 그대로 전달한다.
// 메시지 해석(초기화, 자동완성 요청 등)은 렌더러의 lsp.ts 가 한다.
import { app, BrowserWindow, dialog, IpcMain } from 'electron';
import { spawn, spawnSync, execFile, ChildProcess } from 'child_process';
import { existsSync, promises as fs, createWriteStream, readdirSync } from 'fs';
import * as path from 'path';
import * as os from 'os';
import { createHash } from 'crypto';
import { Readable } from 'stream';
import { pipeline } from 'stream/promises';
import { packById } from './extensions';

interface Launch {
  command: string;
  args: string[];
  env?: Record<string, string>;
}

type Resolved = { ok: true; launch: Launch } | { ok: false; installable: boolean; message: string };

const running = new Map<string, ChildProcess>(); // serverId -> 프로세스
const serversDir = () => path.join(app.getPath('userData'), 'servers');

function resolveScript(rel: string) {
  let p = require.resolve(rel);
  // 패키징된 앱에서는 asar 밖(app.asar.unpacked)의 파일을 실행해야 한다.
  if (app.isPackaged) p = p.replace(`app.asar${path.sep}`, `app.asar.unpacked${path.sep}`);
  return p;
}

/** PATH 또는 후보 경로에서 실행 파일 찾기 */
function findExe(name: string, extra: string[] = []): string | null {
  const exe = process.platform === 'win32' && !/\.(exe|cmd|bat)$/i.test(name) ? name + '.exe' : name;
  for (const dir of (process.env.PATH || '').split(path.delimiter)) {
    if (dir && existsSync(path.join(dir, exe))) return path.join(dir, exe);
  }
  return extra.find((p) => existsSync(p)) ?? null;
}

/** dir 아래 한 단계 하위 폴더들에서 rel 경로 찾기 (예: servers/clangd/clangd_19.1.2/bin/clangd.exe) */
function findInSubdirs(dir: string, rel: string): string | null {
  if (!existsSync(dir)) return null;
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    if (d.isDirectory() && existsSync(path.join(dir, d.name, rel))) return path.join(dir, d.name, rel);
  }
  return null;
}

function findJava(): string | null {
  const home = process.env.JAVA_HOME;
  return findExe('java', home ? [path.join(home, 'bin', 'java.exe')] : []);
}

/** 서버 이름 → 실행 방법. 없으면 이유를 돌려준다. */
function resolveServer(server: string, root: string): Resolved {
  const home = os.homedir();
  // 확장팩이 정한 언어 서버 ("languageServer": { "command": ..., "args": [...] })
  if (server.startsWith('ext:')) {
    const pack = packById(server.slice(4));
    const ls = pack?.manifest?.languageServer;
    const name = pack?.manifest?.name ?? server.slice(4);
    if (!pack || !ls?.command) return { ok: false, installable: false, message: `'${name}' 확장팩의 언어 서버 설정을 찾을 수 없어요.` };
    const cmd = String(ls.command).replace(/\{packDir\}/g, pack.dir);
    const args = (Array.isArray(ls.args) ? ls.args : []).map((a: unknown) => String(a).replace(/\{packDir\}/g, pack.dir));
    let exe: string | null = null;
    if (path.isAbsolute(cmd) || cmd.includes('/') || cmd.includes('\\')) {
      const abs = path.resolve(pack.dir, cmd);
      exe = existsSync(abs) ? abs : null;
    } else exe = findExe(cmd) ?? (process.platform === 'win32' ? findExe(cmd + '.cmd') ?? findExe(cmd + '.bat') : null);
    if (!exe) {
      const hint = ls.install ? `\n설치 방법: ${ls.install}` : '';
      return { ok: false, installable: false, message: `언어 서버 '${cmd}' 를 찾을 수 없어요.${hint}` };
    }
    // .cmd/.bat (npm 으로 설치한 서버) 는 cmd 로 감싸서 켠다
    if (/\.(cmd|bat)$/i.test(exe)) return { ok: true, launch: { command: process.env.ComSpec || 'cmd.exe', args: ['/d', '/c', exe, ...args] } };
    return { ok: true, launch: { command: exe, args } };
  }
  switch (server) {
    case 'python':
      // Electron 실행 파일을 Node 처럼 써서 서버를 띄운다 (사용자 PC에 Node 가 없어도 됨).
      return {
        ok: true,
        launch: {
          command: process.execPath,
          args: [resolveScript('basedpyright/langserver.index.js'), '--stdio'],
          env: { ELECTRON_RUN_AS_NODE: '1' },
        },
      };

    case 'clangd': {
      const p =
        findExe('clangd', ['C:\\Program Files\\LLVM\\bin\\clangd.exe']) ??
        findInSubdirs(path.join(serversDir(), 'clangd'), path.join('bin', 'clangd.exe'));
      if (!p) return { ok: false, installable: true, message: 'clangd(C/C++ 언어 서버)가 설치되어 있지 않습니다.' };
      return { ok: true, launch: { command: p, args: ['--background-index', '--header-insertion=never', '--log=error'] } };
    }

    case 'jdtls': {
      const java = findJava();
      const base = path.join(serversDir(), 'jdtls');
      const pluginDir = path.join(base, 'plugins');
      const jar = existsSync(pluginDir)
        ? readdirSync(pluginDir).find((f) => /^org\.eclipse\.equinox\.launcher_.*\.jar$/.test(f))
        : undefined;
      if (!jar)
        return { ok: false, installable: true, message: 'jdtls(Java 언어 서버)가 설치되어 있지 않습니다.' };
      if (!java)
        return { ok: false, installable: false, message: 'Java 언어 서버를 실행하려면 Java 21 이상(JDK)이 필요합니다.' };
      // 프로젝트마다 별도 작업 폴더가 필요하다.
      const hash = createHash('md5').update(root.toLowerCase()).digest('hex').slice(0, 12);
      const data = path.join(app.getPath('userData'), 'jdtls-data', hash);
      return {
        ok: true,
        launch: {
          command: java,
          args: [
            '-Declipse.application=org.eclipse.jdt.ls.core.id1',
            '-Dosgi.bundles.defaultStartLevel=4',
            '-Declipse.product=org.eclipse.jdt.ls.core.product',
            '-Dlog.level=ERROR',
            '-Xmx1G',
            '--add-modules=ALL-SYSTEM',
            '--add-opens', 'java.base/java.util=ALL-UNNAMED',
            '--add-opens', 'java.base/java.lang=ALL-UNNAMED',
            '-jar', path.join(pluginDir, jar),
            '-configuration', path.join(base, process.platform === 'win32' ? 'config_win' : 'config_linux'),
            '-data', data,
          ],
        },
      };
    }

    case 'gopls': {
      const p = findExe('gopls', [path.join(home, 'go', 'bin', 'gopls.exe')]);
      if (!p)
        return {
          ok: false,
          installable: false,
          message: 'gopls(Go 언어 서버)가 없습니다. 터미널에서 설치하세요:\ngo install golang.org/x/tools/gopls@latest',
        };
      return { ok: true, launch: { command: p, args: [] } };
    }

    case 'rust-analyzer': {
      const p = findExe('rust-analyzer', [path.join(home, '.cargo', 'bin', 'rust-analyzer.exe')]);
      const rustup = findRustup();
      if (!p)
        return rustup
          ? { ok: false, installable: true, message: 'rust-analyzer(Rust 언어 서버)가 없어요. 눌러서 설치하세요.' }
          : { ok: false, installable: false, message: 'rust-analyzer(Rust 언어 서버)가 없습니다. 터미널에서 설치하세요:\nrustup component add rust-analyzer rust-src' };
      const why = rustAnalyzerProblem(p, rustup);
      if (why) return rustup ? { ok: false, installable: true, message: why } : { ok: false, installable: false, message: `${why}\n터미널에서: rustup component add rust-analyzer rust-src` };
      return { ok: true, launch: { command: p, args: [] } };
    }
  }
  return { ok: false, installable: false, message: `알 수 없는 언어 서버: ${server}` };
}

// ---------- Rust: rustup 이 만든 rust-analyzer.exe 는 껍데기라서, 구성 요소가 없으면 실행만 실패한다 ----------

const findRustup = () => findExe('rustup', [path.join(os.homedir(), '.cargo', 'bin', 'rustup.exe')]);
let rustOk: string | null = null; // 문제없음을 확인한 rust-analyzer 경로

/** 실제로 실행되는지, 표준 라이브러리 소스(rust-src)가 있는지 확인. 문제 있으면 설명 */
function rustAnalyzerProblem(exe: string, rustup: string | null): string | null {
  if (rustOk === exe) return null;
  const v = spawnSync(exe, ['--version'], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
  const out = `${v.stdout ?? ''}${v.stderr ?? ''}`;
  if (v.status !== 0 || /Unknown binary|not installed/i.test(out))
    return 'rust-analyzer 가 설치되어 있지 않아요 (rustup 구성 요소가 없음). 눌러서 설치하세요.';
  if (rustup) {
    const c = spawnSync(rustup, ['component', 'list', '--installed'], { windowsHide: true, timeout: 15000, encoding: 'utf8' });
    if (c.status === 0 && !/^rust-src\b/m.test(c.stdout ?? ''))
      return '표준 라이브러리 소스(rust-src)가 없어서 println! 같은 자동완성이 안 돼요. 눌러서 설치하세요.';
  }
  rustOk = exe;
  return null;
}

/** rustup component add rust-analyzer rust-src (진행 줄을 그대로 보여 준다) */
function rustupAdd(progress: (text: string) => void): Promise<void> {
  const rustup = findRustup();
  if (!rustup) return Promise.reject(new Error('rustup 을 찾지 못했습니다.'));
  return new Promise((resolve, reject) => {
    const p = spawn(rustup, ['component', 'add', 'rust-analyzer', 'rust-src'], { windowsHide: true });
    let tail = '';
    const take = (d: Buffer) => {
      const t = d.toString('utf8');
      tail = (tail + t).slice(-2000);
      const line = t.split(/\r?\n|\r/).map((x) => x.trim()).filter(Boolean).pop();
      if (line) progress(line.replace(/^info:\s*/, ''));
    };
    p.stdout.on('data', take);
    p.stderr.on('data', take);
    p.on('error', (e) => reject(e));
    p.on('close', (code) => {
      rustOk = null;
      if (code === 0) resolve();
      else reject(new Error(tail.trim().split(/\r?\n/).pop() || `rustup 오류 (${code})`));
    });
  });
}

// ---------- 설치 (clangd, jdtls 는 내려받기, rust-analyzer 는 rustup) ----------

const INSTALL_INFO: Record<string, { name: string; size: string }> = {
  clangd: { name: 'clangd (C/C++ 언어 서버, LLVM 공식 배포판)', size: '약 30MB' },
  jdtls: { name: 'Eclipse JDT Language Server (Java 언어 서버)', size: '약 50MB' },
  'rust-analyzer': { name: 'rust-analyzer + rust-src (Rust 언어 서버와 표준 라이브러리 소스)', size: '약 40MB' },
};

async function download(url: string, dest: string, onProgress: (pct: number | null, mb: number) => void) {
  const res = await fetch(url, { headers: { 'User-Agent': 'mini-code-editor' } });
  if (!res.ok || !res.body) throw new Error(`다운로드 실패 (HTTP ${res.status})`);
  const total = Number(res.headers.get('content-length')) || 0;
  let got = 0;
  let last = 0;
  const body = Readable.fromWeb(res.body as any);
  body.on('data', (c: Buffer) => {
    got += c.length;
    const now = Date.now();
    if (now - last > 200) {
      last = now;
      onProgress(total ? Math.round((got / total) * 100) : null, got / 1048576);
    }
  });
  await pipeline(body, createWriteStream(dest));
}

function extract(archive: string, dir: string) {
  // Windows 10 이상에 기본으로 있는 tar 가 zip 과 tar.gz 를 모두 푼다.
  // PATH 에 Git 의 GNU tar 가 먼저 있으면 "C:" 를 원격 주소로 착각하므로 Windows 의 tar 를 직접 쓴다.
  const winTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  const tar = process.platform === 'win32' && existsSync(winTar) ? winTar : 'tar';
  return new Promise<void>((resolve, reject) =>
    execFile(tar, ['-xf', archive, '-C', dir], { windowsHide: true }, (err, _o, stderr) =>
      err ? reject(new Error(stderr || String(err))) : resolve(),
    ),
  );
}

async function install(server: string, progress: (text: string) => void) {
  if (server === 'rust-analyzer') return rustupAdd(progress);
  const dir = path.join(serversDir(), server);
  await fs.rm(dir, { recursive: true, force: true });
  await fs.mkdir(dir, { recursive: true });

  let url: string;
  let archive: string;
  if (server === 'clangd') {
    progress('최신 버전 확인 중...');
    const r = await fetch('https://api.github.com/repos/clangd/clangd/releases/latest', {
      headers: { 'User-Agent': 'mini-code-editor', Accept: 'application/vnd.github+json' },
    });
    if (!r.ok) throw new Error(`GitHub 응답 오류 (HTTP ${r.status})`);
    const rel: any = await r.json();
    const asset = rel.assets?.find((a: any) => /^clangd-windows-.*\.zip$/.test(a.name));
    if (!asset) throw new Error('Windows 용 clangd 파일을 찾지 못했습니다.');
    url = asset.browser_download_url;
    archive = path.join(serversDir(), 'clangd.zip');
  } else if (server === 'jdtls') {
    url = 'https://download.eclipse.org/jdtls/snapshots/jdt-language-server-latest.tar.gz';
    archive = path.join(serversDir(), 'jdtls.tar.gz');
  } else throw new Error('이 언어 서버는 자동 설치를 지원하지 않습니다.');

  try {
    await download(url, archive, (pct, mb) =>
      progress(pct === null ? `다운로드 ${mb.toFixed(1)}MB` : `다운로드 ${pct}%`),
    );
    progress('압축 푸는 중...');
    await extract(archive, dir);
  } finally {
    await fs.rm(archive, { force: true });
  }
}

// ---------- IPC ----------

export function registerLsp(ipcMain: IpcMain, getWin: () => BrowserWindow | null) {
  const send = (channel: string, ...args: unknown[]) => getWin()?.webContents.send(channel, ...args);

  ipcMain.handle('lsp:start', (_e, serverId: string, server: string, cwd: string) => {
    stop(serverId);
    const r = resolveServer(server, cwd);
    if (!r.ok) return { ok: false, missing: true, installable: r.installable, message: r.message };
    const { launch } = r;

    let child: ChildProcess;
    try {
      child = spawn(launch.command, launch.args, {
        cwd,
        env: { ...process.env, ...launch.env },
        stdio: ['pipe', 'pipe', 'pipe'],
        windowsHide: true,
      });
    } catch (err) {
      return { ok: false, message: String(err) };
    }
    running.set(serverId, child);
    child.stdin!.on('error', () => {}); // 서버가 먼저 죽었을 때 쓰기 오류로 앱이 죽지 않게

    // LSP 메시지 형식: "Content-Length: N\r\n\r\n" + JSON 본문
    let buf = Buffer.alloc(0);
    child.stdout!.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const headerEnd = buf.indexOf('\r\n\r\n');
        if (headerEnd < 0) break;
        const header = buf.subarray(0, headerEnd).toString('ascii');
        const m = /Content-Length:\s*(\d+)/i.exec(header);
        if (!m) {
          buf = buf.subarray(headerEnd + 4);
          continue;
        }
        const len = parseInt(m[1], 10);
        const start = headerEnd + 4;
        if (buf.length < start + len) break;
        const body = buf.subarray(start, start + len).toString('utf8');
        buf = buf.subarray(start + len);
        try {
          send('lsp:message', serverId, JSON.parse(body));
        } catch {
          /* 잘못된 JSON 무시 */
        }
      }
    });
    child.stderr!.on('data', (d: Buffer) => send('lsp:log', serverId, d.toString()));
    child.on('exit', (code) => {
      if (running.get(serverId) === child) running.delete(serverId);
      send('lsp:exit', serverId, code);
    });
    child.on('error', (err) => {
      send('lsp:log', serverId, String(err));
      if (running.get(serverId) === child) running.delete(serverId);
      send('lsp:exit', serverId, -1);
    });
    return { ok: true };
  });

  ipcMain.handle('lsp:install', async (_e, server: string) => {
    const info = INSTALL_INFO[server];
    if (!info) return { ok: false, error: '자동 설치를 지원하지 않는 언어 서버입니다.' };
    const win = getWin();
    const opts = {
      type: 'question' as const,
      buttons: ['다운로드 후 설치', '취소'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
      message: `${info.name}를 설치할까요?`,
      detail:
        server === 'rust-analyzer'
          ? `rustup 으로 인터넷에서 ${info.size}를 내려받아 지금 쓰는 Rust 툴체인에 설치합니다.\n(rustup component add rust-analyzer rust-src)`
          : `인터넷에서 ${info.size}를 내려받아 아래 폴더에 설치합니다.\n${path.join(serversDir(), server)}`,
    };
    // 개발 중 자동 테스트에서만 확인 창을 건너뛴다 (배포판에서는 항상 묻는다).
    const skip = !app.isPackaged && process.env.MINI_CODE_TEST_AUTOCONFIRM === '1';
    if (!skip) {
      const r = win ? await dialog.showMessageBox(win, opts) : await dialog.showMessageBox(opts);
      if (r.response !== 0) return { ok: false, error: 'cancelled' };
    }
    try {
      await install(server, (text) => send('lsp:install-progress', server, text));
      return { ok: true };
    } catch (err: any) {
      return { ok: false, error: err?.message ?? String(err) };
    }
  });

  ipcMain.on('lsp:send', (_e, serverId: string, msg: unknown) => {
    const child = running.get(serverId);
    if (!child?.stdin?.writable) return;
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    child.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    child.stdin.write(body);
  });

  ipcMain.on('lsp:stop', (_e, serverId: string) => stop(serverId));

  function stop(serverId: string) {
    const child = running.get(serverId);
    if (!child) return;
    running.delete(serverId);
    child.kill();
  }
}

export function stopAllLsp() {
  for (const c of running.values()) c.kill();
  running.clear();
}
