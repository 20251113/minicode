// 처음 실행할 때 개발 환경 점검: Python, Git(+ 이름/이메일), Claude Code(+ 로그인)
import { IpcMain } from 'electron';
import { execFile } from 'child_process';
import { findClaude } from './ai-cli';

function run(cmd: string, args: string[], timeout = 8000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, windowsHide: true, encoding: 'utf8' }, (err, stdout, stderr) => {
        resolve({ ok: !err, out: `${stdout ?? ''}${stderr ?? ''}`.trim() });
      });
    } catch {
      resolve({ ok: false, out: '' });
    }
  });
}

export interface SetupStatus {
  python: { ok: boolean; version: string | null };
  git: { ok: boolean; version: string | null; name: string | null; email: string | null };
  claude: { ok: boolean; path: string | null; loggedIn: boolean; plan: string | null };
}

export function registerSetup(ipcMain: IpcMain) {
  ipcMain.handle('setup:check', async (_e, pythonCommand: string): Promise<SetupStatus> => {
    const pyCmd = (pythonCommand || 'python').trim();
    const [py, git, name, email] = await Promise.all([
      // Windows 의 "앱 실행 별칭" python 은 설치 안 됐으면 버전 대신 안내 문구를 낸다 → 버전 형식으로 확인
      run(pyCmd, ['--version']),
      run('git', ['--version']),
      run('git', ['config', '--global', 'user.name']),
      run('git', ['config', '--global', 'user.email']),
    ]);
    const pyVer = py.out.match(/Python\s+(\d+\.\d+(?:\.\d+)?)/)?.[1] ?? null;
    const gitVer = git.out.match(/git version\s+(\S+)/)?.[1] ?? null;

    const claudePath = findClaude();
    let loggedIn = false;
    let plan: string | null = null;
    if (claudePath) {
      const st = await run(claudePath, ['auth', 'status'], 15000);
      try {
        const j = JSON.parse(st.out.slice(st.out.indexOf('{')));
        loggedIn = !!j.loggedIn;
        plan = j.subscriptionType ?? null;
      } catch {
        loggedIn = st.ok && /logged in/i.test(st.out) && !/not logged in/i.test(st.out);
      }
    }
    return {
      python: { ok: !!pyVer, version: pyVer },
      git: { ok: !!gitVer, version: gitVer, name: name.ok ? name.out || null : null, email: email.ok ? email.out || null : null },
      claude: { ok: !!claudePath, path: claudePath, loggedIn, plan },
    };
  });

  ipcMain.handle('setup:gitIdentity', async (_e, name: string, email: string) => {
    name = String(name ?? '').trim();
    email = String(email ?? '').trim();
    if (!name || !email) return { ok: false, message: '이름과 이메일을 모두 적어 주세요.' };
    const a = await run('git', ['config', '--global', 'user.name', name]);
    const b = await run('git', ['config', '--global', 'user.email', email]);
    return a.ok && b.ok ? { ok: true } : { ok: false, message: a.out || b.out || '저장하지 못했습니다.' };
  });
}
