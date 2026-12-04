// 자동 업데이트
// - 온라인: GitHub Releases 의 update.json (package.json 의 miniCode.updateRepo). 받아서 SHA-512 를 확인한 뒤 설치한다.
// - 내 PC 의 빌드 폴더 (개발하는 컴퓨터): npm run dist 로 release/update.json 이 바뀌면 알아챈다.
// 둘 다 있으면 더 새 버전을 쓴다.
//
// - 설치한 Mini Code: 새 Setup 을 조용히(/S) 실행해 같은 자리에 덮어 설치하고 다시 켠다.
// - Portable: 새 Portable 실행 파일을 켜고 지금 것은 닫는다.
// 새 버전을 켜는 일은 앱이 정말 종료될 때(will-quit) 한다: 저장 안 한 파일 때문에 닫기를 취소하면 업데이트도 취소.

import { app, BrowserWindow, IpcMain, net } from 'electron';
import { spawn } from 'child_process';
import * as fs from 'fs';
import * as crypto from 'crypto';
import * as os from 'os';
import * as path from 'path';

interface UpdateInfo {
  version: string;
  setup?: string;
  portable?: string;
  builtAt?: string;
}

function newer(a: string, b: string) {
  const x = a.split('.').map(Number);
  const y = b.split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] ?? 0) !== (y[i] ?? 0)) return (x[i] ?? 0) > (y[i] ?? 0);
  return false;
}

function releaseDir(): string | null {
  if (process.env.MINI_CODE_UPDATE_DIR) return process.env.MINI_CODE_UPDATE_DIR; // 테스트용
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('./build-info').releaseDir ?? null;
  } catch {
    return null; // npm run dist 로 만든 앱이 아님 (개발 중)
  }
}

/**
 * 업데이트 진행 창을 띄운다 (static/update-progress.ps1).
 * Mini Code 가 닫혀 있는 동안에도 보여야 하므로 따로 실행한다. 실패하면 false (예전처럼 조용히 설치).
 */
function showProgress(l: { file: string; mode: string; from: string; to: string }): boolean {
  try {
    // app.asar 안의 파일은 PowerShell 이 못 읽으므로 임시 폴더로 꺼낸다. 한글이 깨지지 않게 BOM 을 붙인다.
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'static', 'update-progress.ps1'), 'utf8');
    const script = path.join(os.tmpdir(), 'MiniCode-update-progress.ps1');
    fs.writeFileSync(script, '\ufeff' + src.replace(/^\ufeff/, ''), 'utf8');
    const timeFile = path.join(app.getPath('userData'), 'update-seconds.txt');
    // Node 는 분리(detached)하지 않은 자식 프로세스를 부모가 끝날 때 같이 끝낸다. 그런데 분리하면 PowerShell 이
    // 콘솔이 없어 실행되지 않는다. 그래서 cmd 의 start 로 완전히 독립된 PowerShell 을 띄운다.
    const sys = process.env.SystemRoot ?? 'C:\\Windows';
    const ps = path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
    const q = (x: string) => `"${x}"`;
    const args = ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-WindowStyle', 'Hidden', '-File', q(script),
      '-Mode', l.mode, '-Target', q(l.file), '-From', l.from, '-To', l.to, '-WaitPid', String(process.pid), '-TimeFile', q(timeFile)];
    if (process.env.MINI_CODE_UPDATE_SHOT) args.push('-Shot', q(process.env.MINI_CODE_UPDATE_SHOT)); // 테스트용
    const line = `/d /c start "" /min ${q(ps)} ${args.join(' ')}`;
    spawn(path.join(sys, 'System32', 'cmd.exe'), [line], { detached: true, stdio: 'ignore', windowsHide: true, windowsVerbatimArguments: true }).unref();
    return true;
  } catch {
    return false;
  }
}

/** 온라인 업데이트 주소 (GitHub Releases 의 update.json). 없으면 온라인 업데이트를 하지 않는다. */
function updateUrl(): string | null {
  const env = process.env.MINI_CODE_UPDATE_URL; // 테스트용
  if (env) return env;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const repo = require('./build-info').updateRepo as string | undefined;
    return repo && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `https://github.com/${repo}/releases/latest/download/update.json` : null;
  } catch {
    return null;
  }
}

/** https 만 (테스트용 내 컴퓨터 주소는 허용) */
const safeUrl = (u: string) => /^https:\/\//i.test(u) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//i.test(u);

interface OnlineInfo extends UpdateInfo {
  sha512?: Record<string, string>; // 파일 이름 → base64 SHA-512
  size?: Record<string, number>;
}

export function registerUpdater(ipcMain: IpcMain, getWin: () => BrowserWindow | null) {
  const dir = releaseDir();
  const online = updateUrl();
  const current = process.env.MINI_CODE_FAKE_VERSION ?? app.getVersion(); // 테스트용으로 바꿀 수 있음
  const portableExe = process.env.PORTABLE_EXECUTABLE_FILE; // Portable 로 실행 중이면 그 exe 경로
  let available: (UpdateInfo & { source: 'local' | 'online' }) | null = null;
  let onlineInfo: OnlineInfo | null = null;
  let downloading = false;
  let launch: { file: string; args: string[]; mode: 'setup' | 'portable'; from: string; to: string } | null = null;

  /** 어떤 방식으로 업데이트할지: 설치본은 Setup, 그 밖(Portable/압축 푼 폴더)은 Portable */
  const mode = (): 'setup' | 'portable' => {
    if (portableExe) return 'portable';
    const exe = process.execPath.toLowerCase();
    return dir && exe.startsWith(dir.toLowerCase()) ? 'portable' : 'setup';
  };

  /** 내 PC 의 빌드 폴더 (개발하는 컴퓨터에서만) */
  function checkLocal(): UpdateInfo | null {
    if (!dir) return null;
    try {
      const info: UpdateInfo = JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8'));
      const file = mode() === 'setup' ? info.setup : info.portable;
      if (!info.version || !newer(info.version, current) || !file || !fs.existsSync(path.join(dir, file))) return null;
      return info;
    } catch {
      return null;
    }
  }

  /** 지금 알고 있는 새 버전 (빌드 폴더 것과 온라인 것 중 더 새 것) */
  function check(): (UpdateInfo & { source: 'local' | 'online' }) | null {
    const local = checkLocal();
    const on = onlineInfo && newer(onlineInfo.version, current) && (mode() === 'setup' ? onlineInfo.setup : onlineInfo.portable) ? onlineInfo : null;
    let best: (UpdateInfo & { source: 'local' | 'online' }) | null = null;
    if (local) best = { ...local, source: 'local' };
    if (on && (!best || newer(on.version, best.version))) best = { ...on, source: 'online' };
    if (best && available?.version !== best.version) {
      getWin()?.webContents.send('update:available', { version: best.version, current, mode: mode() });
    }
    available = best;
    return best;
  }

  /** 온라인 update.json 확인 */
  async function fetchOnline() {
    if (!online || !safeUrl(online)) return;
    try {
      const res = await net.fetch(online, { headers: { 'User-Agent': 'mini-code-updater', 'Cache-Control': 'no-cache' } });
      if (!res.ok) return;
      const info = (await res.json()) as OnlineInfo;
      if (typeof info?.version === 'string' && /^\d+\.\d+\.\d+$/.test(info.version)) onlineInfo = info;
    } catch {
      /* 인터넷이 없으면 다음에 */
    }
    check();
  }

  if (dir) {
    // 켜자마자 한 번, 그 뒤로는 빌드 폴더를 지켜본다 (+ 혹시 놓칠 때를 대비해 30분마다)
    setTimeout(check, 5000);
    setInterval(check, 30 * 60_000);
    let t: NodeJS.Timeout | undefined;
    try {
      fs.watch(dir, (_ev, f) => {
        if (f && f !== 'update.json') return;
        clearTimeout(t);
        t = setTimeout(check, 1500);
      }).on('error', () => {});
    } catch {
      /* 폴더가 없으면 감시하지 않음 */
    }
  }
  // 지난 업데이트 때 임시 폴더에 받아 둔 설치 파일 정리 (설치가 끝나고 1분 뒤)
  setTimeout(() => {
    try {
      const tmp = os.tmpdir();
      for (const f of fs.readdirSync(tmp)) {
        if (/^MiniCode-Update-[\d.]+\.exe(\.part)?$/i.test(f)) {
          try {
            fs.rmSync(path.join(tmp, f), { force: true });
          } catch {
            /* 쓰는 중이면 다음에 */
          }
        }
      }
    } catch {
      /* 무시 */
    }
  }, 60_000);

  if (online) {
    // 켠 뒤 잠시 기다렸다가 한 번, 그 뒤로 6시간마다
    setTimeout(fetchOnline, 10_000);
    setInterval(fetchOnline, 6 * 60 * 60_000);
  }

  ipcMain.handle('update:status', async (_e, refresh?: boolean) => {
    if (refresh) await fetchOnline();
    return { current, dir, online: !!online, mode: mode(), available: check(), downloading };
  });

  /** 파일을 받으며 진행률을 알려 주고, SHA-512 가 맞는지 확인한다 */
  async function download(url: string, dest: string, sha512: string | undefined, total: number | undefined) {
    if (!safeUrl(url)) throw new Error('업데이트 주소가 올바르지 않습니다.');
    const res = await net.fetch(url, { headers: { 'User-Agent': 'mini-code-updater' } });
    if (!res.ok || !res.body) throw new Error(`내려받지 못했습니다 (HTTP ${res.status})`);
    const size = total || Number(res.headers.get('content-length')) || 0;
    const hash = crypto.createHash('sha512');
    const tmp = dest + '.part';
    const out = fs.createWriteStream(tmp);
    let got = 0;
    let last = 0;
    const reader = res.body.getReader();
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const chunk = Buffer.from(value);
        hash.update(chunk);
        got += chunk.length;
        if (!out.write(chunk)) await new Promise<void>((r) => out.once('drain', () => r()));
        const now = Date.now();
        if (now - last > 250) {
          last = now;
          getWin()?.webContents.send('update:progress', { pct: size ? Math.round((got / size) * 100) : null, mb: got / 1048576 });
        }
      }
    } finally {
      await new Promise<void>((r) => out.end(() => r()));
    }
    if (sha512 && hash.digest('base64') !== sha512) {
      fs.rmSync(tmp, { force: true });
      throw new Error('받은 파일이 손상되었습니다 (확인 값이 다름). 다시 시도해 주세요.');
    }
    fs.rmSync(dest, { force: true });
    fs.renameSync(tmp, dest);
  }

  /** 렌더러가 저장 확인을 마친 뒤 부른다: (온라인이면 먼저 받고) 앱을 닫고, 정말 닫히면 새 버전을 켠다 */
  ipcMain.handle('update:install', async () => {
    const info = check();
    if (!info) return { ok: false, message: '설치할 새 버전이 없습니다.' };
    if (downloading) return { ok: false, message: '이미 내려받는 중입니다.' };
    const isSetup = mode() === 'setup';
    const file = isSetup ? info.setup! : info.portable!;
    try {
      if (info.source === 'local') {
        if (isSetup) {
          // 빌드 폴더의 파일이 설치 중에 바뀌지 않게 임시 폴더로 복사해서 실행
          const tmp = path.join(os.tmpdir(), `MiniCode-Update-${info.version}.exe`);
          fs.copyFileSync(path.join(dir!, file), tmp);
          launch = { file: tmp, args: ['/S', '--force-run'], mode: 'setup', from: current, to: info.version };
        } else {
          launch = { file: path.join(dir!, file), args: ['--after-update'], mode: 'portable', from: current, to: info.version };
        }
      } else {
        const o = info as OnlineInfo;
        const url = new URL(file, online!).toString();
        // Setup 은 임시 폴더에, Portable 은 지금 exe 옆에 (쓸 수 없으면 임시 폴더)
        let dest = path.join(os.tmpdir(), isSetup ? `MiniCode-Update-${info.version}.exe` : file);
        if (!isSetup && portableExe) {
          const beside = path.join(path.dirname(portableExe), file);
          try {
            fs.accessSync(path.dirname(portableExe), fs.constants.W_OK);
            dest = beside;
          } catch {
            /* 임시 폴더에 */
          }
        }
        downloading = true;
        try {
          await download(url, dest, o.sha512?.[file], o.size?.[file]);
        } finally {
          downloading = false;
        }
        launch = isSetup
          ? { file: dest, args: ['/S', '--force-run'], mode: 'setup', from: current, to: info.version }
          : { file: dest, args: ['--after-update'], mode: 'portable', from: current, to: info.version };
      }
    } catch (err: any) {
      launch = null;
      return { ok: false, message: err?.message ?? String(err) };
    }
    app.quit();
    return { ok: true };
  });

  app.on('will-quit', () => {
    if (!launch) return;
    // 진행 창(PowerShell)이 이전 Mini Code 가 닫히길 기다렸다가 설치하고, 새 창이 뜨면 닫힌다.
    if (showProgress(launch)) return;
    try {
      spawn(launch.file, launch.args, { detached: true, stdio: 'ignore', cwd: path.dirname(launch.file) }).unref();
    } catch {
      /* 실패하면 그냥 종료 (다음에 직접 실행) */
    }
  });
  // 닫기를 취소한 경우(저장 확인에서 취소)엔 다음 종료 때 엉뚱하게 켜지지 않게 되돌린다
  ipcMain.on('update:cancel', () => (launch = null));
}
