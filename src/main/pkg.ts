// Python 패키지 관리 (pip) + 새 프로젝트에 필요한 경로
// 명령은 셸을 거치지 않고 인자 배열로 실행한다 (패키지 이름에 이상한 글자가 있어도 안전).
import { app, IpcMain, net } from 'electron';
import { spawn } from 'child_process';

const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*(\[[A-Za-z0-9._,-]+\])?([<>=!~]=?[A-Za-z0-9.*+!-]+)?$/;

function runPy(
  python: string,
  args: string[],
  cwd: string | null,
  timeout = 10 * 60_000,
  onData?: (text: string) => void,
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve({ ok, out });
    };
    try {
      const p = spawn(python, args, {
        cwd: cwd ?? undefined,
        windowsHide: true,
        env: { ...process.env, PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1', PIP_DISABLE_PIP_VERSION_CHECK: '1', PIP_NO_INPUT: '1' },
      });
      const take = (d: Buffer) => {
        const t = d.toString('utf8');
        out += t;
        onData?.(t);
      };
      p.stdout.on('data', take);
      p.stderr.on('data', take);
      p.on('error', (e) => {
        out += String(e.message);
        finish(false);
      });
      p.on('close', (code) => {
        clearTimeout(timer);
        finish(code === 0);
      });
      const timer = setTimeout(() => {
        p.kill();
        out += '\n(시간이 너무 오래 걸려 중단했습니다)';
        finish(false);
      }, timeout);
    } catch (e) {
      out = String(e);
      finish(false);
    }
  });
}

/** pip 오류를 사용자에게 보여 줄 짧은 한국어로 */
function friendlyPip(out: string): string {
  if (/No matching distribution found|Could not find a version/i.test(out)) return 'PyPI 에서 그 이름의 패키지를 찾지 못했습니다. 이름을 확인하세요.';
  if (/No module named pip/i.test(out)) return '이 Python 에는 pip 이 없습니다.';
  if (/is not recognized|ENOENT|cannot find the file/i.test(out)) return 'Python 을 찾지 못했습니다. 파일 메뉴 → 환경 점검을 확인하세요.';
  if (/Failed to establish a new connection|getaddrinfo|NewConnectionError|timed out/i.test(out)) return '인터넷 연결을 확인하세요. (PyPI 에 연결하지 못했습니다)';
  if (/Permission denied|Access is denied|EnvironmentError: \[WinError 5\]/i.test(out)) return '권한이 없어 설치하지 못했습니다. 프로젝트에 가상환경(.venv)을 만들어 쓰는 것을 추천합니다.';
  if (/Microsoft Visual C\+\+ \d+\.\d+ or greater is required|error: subprocess-exited-with-error/i.test(out))
    return '이 패키지는 설치 중 컴파일이 필요한데 실패했습니다. Python 버전에 맞는 버전이 없을 수 있습니다.';
  const last = out.trim().split(/\r?\n/).filter((l) => /error/i.test(l)).pop();
  return last ? last.replace(/^ERROR:\s*/i, '') : '실패했습니다.';
}

export function registerPkg(ipcMain: IpcMain) {
  ipcMain.handle('app:docsDir', () => app.getPath('documents'));

  ipcMain.handle('pkg:list', async (_e, python: string, cwd: string | null) => {
    const r = await runPy(python, ['-m', 'pip', 'list', '--format=json'], cwd, 60_000);
    if (!r.ok) return { ok: false, message: friendlyPip(r.out), packages: [] };
    try {
      const json = r.out.slice(r.out.indexOf('['), r.out.lastIndexOf(']') + 1);
      return { ok: true, packages: JSON.parse(json) as { name: string; version: string }[] };
    } catch {
      return { ok: false, message: '패키지 목록을 읽지 못했습니다.', packages: [] };
    }
  });

  /** 설치 과정 출력을 실시간으로 렌더러에 보낸다 (설치 창에 보여 줌) */
  const stream = (e: Electron.IpcMainInvokeEvent) => (t: string) => {
    if (!e.sender.isDestroyed()) e.sender.send('pkg:output', t);
  };

  ipcMain.handle('pkg:install', async (_e, python: string, cwd: string | null, names: string[], upgrade = false) => {
    names = (names ?? []).map((n) => String(n).trim()).filter(Boolean);
    const bad = names.find((n) => !NAME_RE.test(n));
    if (!names.length || bad) return { ok: false, message: `패키지 이름이 올바르지 않습니다: ${bad ?? ''}` };
    const r = await runPy(python, ['-m', 'pip', 'install', ...(upgrade ? ['--upgrade'] : []), ...names], cwd, undefined, stream(_e));
    return r.ok ? { ok: true, output: r.out } : { ok: false, message: friendlyPip(r.out), output: r.out };
  });

  ipcMain.handle('pkg:installRequirements', async (_e, python: string, cwd: string, file: string) => {
    const r = await runPy(python, ['-m', 'pip', 'install', '-r', file], cwd, undefined, stream(_e));
    return r.ok ? { ok: true, output: r.out } : { ok: false, message: friendlyPip(r.out), output: r.out };
  });

  ipcMain.handle('pkg:uninstall', async (_e, python: string, cwd: string | null, name: string) => {
    if (!NAME_RE.test(String(name))) return { ok: false, message: '패키지 이름이 올바르지 않습니다.' };
    const r = await runPy(python, ['-m', 'pip', 'uninstall', '-y', name], cwd, 120_000);
    return r.ok ? { ok: true } : { ok: false, message: friendlyPip(r.out), output: r.out };
  });

  ipcMain.handle('pkg:freeze', async (_e, python: string, cwd: string | null) => {
    const r = await runPy(python, ['-m', 'pip', 'freeze', '--exclude-editable'], cwd, 60_000);
    return r.ok ? { ok: true, text: r.out } : { ok: false, message: friendlyPip(r.out) };
  });

  ipcMain.handle('pkg:createVenv', async (_e, python: string, cwd: string) => {
    const r = await runPy(python, ['-m', 'venv', '.venv'], cwd, 5 * 60_000, stream(_e));
    return r.ok ? { ok: true } : { ok: false, message: friendlyPip(r.out) || r.out };
  });

  // 여러 모듈 중 이 Python 에서 import 할 수 없는 것만 골라낸다 (표준 라이브러리, 설치된 패키지, 내 파일은 빠짐)
  ipcMain.handle('pkg:missing', async (_e, python: string, scriptDir: string, modules: string[]) => {
    const mods = [...new Set((modules ?? []).map(String).filter((m) => /^[A-Za-z_][\w]*$/.test(m)))].slice(0, 100);
    if (!mods.length) return { ok: true, missing: [] };
    const code = [
      'import sys, json, importlib.util',
      'sys.path.insert(0, sys.argv[1])',
      'out = []',
      'for m in sys.argv[2:]:',
      '    try:',
      '        if importlib.util.find_spec(m) is None: out.append(m)',
      '    except Exception:',
      '        out.append(m)',
      'print("@@" + json.dumps(out))',
    ].join('\n');
    const r = await runPy(python, ['-c', code, scriptDir || '.', ...mods], scriptDir || null, 30_000);
    const line = r.out.split(/\r?\n/).find((l) => l.startsWith('@@'));
    if (!line) return { ok: false, missing: [] };
    try {
      return { ok: true, missing: JSON.parse(line.slice(2)) as string[] };
    } catch {
      return { ok: false, missing: [] };
    }
  });

  // PyPI 에서 정확한 이름으로 패키지 정보 조회
  ipcMain.handle('pkg:info', async (_e, name: string) => {
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(name))) return null;
    try {
      const res = await net.fetch(`https://pypi.org/pypi/${encodeURIComponent(name)}/json`);
      if (!res.ok) return null;
      const j: any = await res.json();
      return { name: j.info.name as string, version: j.info.version as string, summary: (j.info.summary as string) ?? '' };
    } catch {
      return null;
    }
  });
}
