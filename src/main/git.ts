// Git: 설치된 git 명령을 실행해 상태를 읽고, 스테이지/커밋/푸시 등을 한다.
// 셸을 거치지 않고 인자 배열로 실행하므로 파일 이름에 공백/한글이 있어도 안전하다.

import { IpcMain } from 'electron';
import { spawn } from 'child_process';
import * as path from 'path';

export interface GitFile {
  /** 절대 경로 */
  path: string;
  /** 이름이 바뀐 경우 원래 경로 */
  orig?: string;
  /** 인덱스(스테이지) 상태 글자: M A D R C U ? ! 또는 ' ' */
  x: string;
  /** 작업 폴더 상태 글자 */
  y: string;
}

export interface GitStatus {
  isRepo: boolean;
  root?: string;
  branch?: string;
  /** 커밋이 하나도 없는 새 저장소 */
  noCommits?: boolean;
  detached?: boolean;
  upstream?: string;
  ahead?: number;
  behind?: number;
  files?: GitFile[];
  error?: string;
}

interface RunResult {
  code: number;
  stdout: string;
  stderr: string;
}

/** git 실행. input 은 stdin 으로 넘긴다 (커밋 메시지 등). */
export function git(cwd: string, args: string[], input?: string, timeoutMs = 0): Promise<RunResult> {
  return new Promise((resolve) => {
    let child;
    try {
      child = spawn('git', ['-c', 'core.quotepath=false', '-c', 'color.ui=false', ...args], {
        cwd,
        windowsHide: true,
        env: {
          ...process.env,
          GIT_TERMINAL_PROMPT: '0', // 터미널에서 비밀번호를 묻다가 멈추지 않게 (Windows 는 자격 증명 관리자 창이 뜬다)
          GIT_OPTIONAL_LOCKS: '0', // 상태 확인이 다른 git 작업을 막지 않게
          LC_ALL: 'C.UTF-8',
        },
      });
    } catch (err) {
      return resolve({ code: -1, stdout: '', stderr: (err as Error).message });
    }
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => out.push(d));
    child.stderr.on('data', (d: Buffer) => err.push(d));
    let timer: NodeJS.Timeout | undefined;
    if (timeoutMs) timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (e: NodeJS.ErrnoException) =>
      resolve({ code: -1, stdout: '', stderr: e.code === 'ENOENT' ? 'GIT_NOT_FOUND' : e.message }),
    );
    child.on('close', (code) => {
      if (timer) clearTimeout(timer);
      resolve({ code: code ?? -1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8') });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}

async function status(dir: string): Promise<GitStatus> {
  const top = await git(dir, ['rev-parse', '--show-toplevel'], undefined, 15000);
  if (top.code !== 0) {
    if (top.stderr === 'GIT_NOT_FOUND') return { isRepo: false, error: 'git 이 설치되어 있지 않습니다. https://git-scm.com 에서 설치하세요.' };
    return { isRepo: false };
  }
  const root = path.normalize(top.stdout.trim());
  const st = await git(root, ['status', '--porcelain=v1', '-z', '-b', '--untracked-files=all'], undefined, 30000);
  if (st.code !== 0) return { isRepo: true, root, error: st.stderr.trim() };

  const parts = st.stdout.split('\0');
  const res: GitStatus = { isRepo: true, root, files: [] };
  for (let i = 0; i < parts.length; i++) {
    const p = parts[i];
    if (!p) continue;
    if (p.startsWith('## ')) {
      // "## main...origin/main [ahead 1, behind 2]" / "## No commits yet on main" / "## HEAD (no branch)"
      const h = p.slice(3);
      let m;
      if ((m = h.match(/^No commits yet on (.+)$/)) || (m = h.match(/^Initial commit on (.+)$/))) {
        res.branch = m[1];
        res.noCommits = true;
      } else if (h.startsWith('HEAD (no branch)')) {
        res.detached = true;
        res.branch = 'HEAD';
      } else {
        m = h.match(/^(.+?)(?:\.\.\.(\S+))?(?: \[(.+)\])?$/);
        if (m) {
          res.branch = m[1];
          res.upstream = m[2];
          const info = m[3] ?? '';
          res.ahead = Number(info.match(/ahead (\d+)/)?.[1] ?? 0);
          res.behind = Number(info.match(/behind (\d+)/)?.[1] ?? 0);
        }
      }
      continue;
    }
    const x = p[0];
    const y = p[1];
    const file: GitFile = { path: path.join(root, p.slice(3)), x, y };
    // 이름 바꾸기/복사는 다음 칸에 원래 경로가 온다
    if (x === 'R' || x === 'C') file.orig = path.join(root, parts[++i] ?? '');
    res.files!.push(file);
  }
  return res;
}

/** 파일의 특정 버전 내용. ref: 'HEAD' 또는 '' (스테이지된 내용). 없으면 null */
async function show(root: string, file: string, ref: string): Promise<string | null> {
  const rel = path.relative(root, file).split(path.sep).join('/');
  const r = await git(root, ['show', `${ref}:${rel}`], undefined, 30000);
  return r.code === 0 ? r.stdout : null;
}

/** 화면에 보여 줄 오류 문장 */
export function friendly(r: RunResult): string {
  const t = (r.stderr || r.stdout).trim();
  if (/Please tell me who you are|user\.email|user\.name/i.test(t)) {
    return '커밋할 사용자 이름/이메일이 설정되어 있지 않습니다. 터미널에서 git config --global user.name "이름" 과 git config --global user.email "메일" 을 실행하세요.';
  }
  if (/no upstream branch|has no upstream/i.test(t)) return 'NO_UPSTREAM';
  if (/There is no tracking information/i.test(t)) return '이 브랜치는 원격 브랜치와 연결되어 있지 않습니다. 먼저 푸시(Push)하면 자동으로 연결됩니다.';
  if (/refusing to merge unrelated histories/i.test(t)) return '내 기록과 원격 저장소의 기록이 서로 관계가 없어서 합칠 수 없습니다. (GitHub 에서 README 등을 만들고 저장소를 만든 경우)';
  if (/No configured push destination|does not appear to be a git repository|No remote/i.test(t)) {
    return '원격 저장소(remote)가 없습니다. GitHub 등에 저장소를 만든 뒤 터미널에서 git remote add origin <주소> 를 실행하세요.';
  }
  if (/Authentication failed|could not read Username|terminal prompts disabled/i.test(t)) return '원격 저장소 로그인에 실패했습니다. 자격 증명을 확인하세요.';
  if (/would be overwritten|Please commit your changes or stash them/i.test(t)) return '저장하지 않은(커밋 안 한) 변경이 있어서 진행할 수 없습니다. 먼저 커밋하거나 변경을 되돌리세요.';
  if (/CONFLICT|Merge conflict|fix conflicts/i.test(t)) return '양쪽에서 같은 곳을 고쳐서 충돌이 생겼어요. 소스 제어 위쪽의 안내를 따라 하나씩 해결하거나 [합치기 취소] 를 누르세요.';
  if (/rejected.*fetch first|non-fast-forward|Updates were rejected/i.test(t)) return '원격에 새 커밋이 있어서 푸시가 거부되었습니다. 먼저 풀(Pull)하세요.';
  return t || `git 이 오류 코드 ${r.code} 로 끝났습니다.`;
}

export function registerGit(ipcMain: IpcMain) {
  ipcMain.handle('git:status', (_e, dir: string) => status(dir));
  ipcMain.handle('git:show', (_e, root: string, file: string, ref: string) => show(root, file, ref));

  /** 여러 작업을 이름으로 받는다 (렌더러가 임의 명령을 만들지 않게) */
  ipcMain.handle('git:op', async (_e, root: string, op: string, a: any = {}) => {
    const files: string[] = (a.files ?? []).map((f: string) => path.relative(root, f) || '.');
    let r: RunResult;
    switch (op) {
      case 'init':
        // GitHub 기본 브랜치 이름(main)과 맞춘다
        r = await git(root, ['init', '-b', 'main']);
        if (r.code !== 0) r = await git(root, ['init']);
        break;
      case 'stage':
        r = await git(root, ['add', '-A', '--', ...files]);
        break;
      case 'unstage':
        // 첫 커밋 전에는 HEAD 가 없어서 rm --cached 로 뺀다
        r = a.noCommits ? await git(root, ['rm', '--cached', '-r', '-q', '--', ...files]) : await git(root, ['restore', '--staged', '--', ...files]);
        break;
      case 'discard':
        // 추적 중인 파일은 마지막 커밋 상태로, 새 파일(untracked)은 삭제
        if (a.untracked?.length) {
          const u = (a.untracked as string[]).map((f) => path.relative(root, f));
          r = await git(root, ['clean', '-f', '-q', '--', ...u]);
          if (r.code !== 0) break;
        }
        r = files.length ? await git(root, ['restore', '--worktree', '--', ...files]) : { code: 0, stdout: '', stderr: '' };
        break;
      case 'commit': {
        const args = ['commit', '-F', '-'];
        if (a.all) args.push('-a');
        if (a.amend) args.push('--amend');
        r = await git(root, args, String(a.message ?? ''));
        break;
      }
      case 'push':
        r = await git(root, a.setUpstream ? ['push', '-u', 'origin', 'HEAD'] : ['push']);
        break;
      case 'pull': {
        // 연결된(추적) 원격 브랜치가 없으면 git 이 영어 안내만 내고 끝나므로 여기서 직접 처리한다
        const remotes = (await git(root, ['remote'])).stdout.split('\n').map((x) => x.trim()).filter(Boolean);
        if (!remotes.length) {
          return { ok: false, message: '이 프로젝트는 아직 GitHub 같은 원격 저장소와 연결되어 있지 않아서 받아올(Pull) 곳이 없습니다. 지금은 커밋만으로 내 컴퓨터에 기록이 잘 남고 있습니다.' };
        }
        const up = await git(root, ['rev-parse', '--abbrev-ref', '--symbolic-full-name', '@{u}']);
        if (up.code === 0) {
          r = await git(root, ['pull', '--no-rebase', '--no-edit'], undefined, 120000);
          break;
        }
        const remote = remotes.includes('origin') ? 'origin' : remotes[0];
        const branch = (await git(root, ['branch', '--show-current'])).stdout.trim();
        if (!branch) return { ok: false, message: '지금은 특정 커밋을 보고 있는 상태(브랜치 없음)라 받아올 수 없습니다. 먼저 브랜치로 돌아가세요.' };
        const f = await git(root, ['fetch', remote], undefined, 120000);
        if (f.code !== 0) return { ok: false, message: friendly(f) };
        const has = await git(root, ['rev-parse', '--verify', '--quiet', `refs/remotes/${remote}/${branch}`]);
        if (has.code !== 0) {
          const others = (await git(root, ['for-each-ref', '--format=%(refname:lstrip=3)', `refs/remotes/${remote}`])).stdout
            .split('\n')
            .map((x) => x.trim())
            .filter((x) => x && x !== 'HEAD');
          if (!others.length) {
            return { ok: false, message: `원격 저장소(${remote})가 아직 비어 있습니다. 받아올 것이 없으니 먼저 푸시(Push)해서 올리세요.` };
          }
          return {
            ok: false,
            message: `원격 저장소(${remote})에는 '${branch}' 브랜치가 없습니다. (원격에 있는 브랜치: ${others.slice(0, 5).join(', ')}) ` +
              `내 브랜치를 올리려면 푸시하고, 원격 브랜치를 받으려면 왼쪽 아래 상태바의 브랜치 이름을 눌러 그 브랜치로 바꾸세요.`,
          };
        }
        // 원격의 같은 이름 브랜치를 받아오고, 다음부터는 그냥 Pull 되도록 연결해 둔다
        r = await git(root, ['pull', '--no-rebase', '--no-edit', remote, branch], undefined, 120000);
        if (r.code === 0) await git(root, ['branch', `--set-upstream-to=${remote}/${branch}`, branch]);
        break;
      }
      case 'fetch':
        r = await git(root, ['fetch', '--prune'], undefined, 120000);
        break;
      case 'branches': {
        r = await git(root, ['for-each-ref', '--format=%(refname:short)%00%(HEAD)%00%(upstream:short)', 'refs/heads', 'refs/remotes']);
        if (r.code === 0) {
          const list = r.stdout
            .split('\n')
            .filter(Boolean)
            .map((l) => {
              const [name, head, upstream] = l.split('\0');
              return { name, current: head === '*', upstream, remote: false };
            });
          // refs/remotes 는 따로 표시 (origin/HEAD 는 뺀다)
          const local = await git(root, ['for-each-ref', '--format=%(refname:short)', 'refs/heads']);
          const localNames = new Set(local.stdout.split('\n').filter(Boolean));
          for (const b of list) b.remote = !localNames.has(b.name);
          return { ok: true, branches: list.filter((b) => !/\/HEAD$/.test(b.name) && b.name !== 'origin') };
        }
        break;
      }
      case 'checkout':
        // 원격 브랜치(origin/xxx)는 같은 이름의 로컬 브랜치를 만들어 따라가게 한다
        r = await git(root, a.remote ? ['switch', '--track', a.name] : ['switch', a.name]);
        break;
      case 'create-branch': {
        // 실험(브랜치)을 만들면 어디서 갈라졌는지 적어 둔다 (나중에 "원본에 합치기" 할 곳)
        const base = (await git(root, ['branch', '--show-current'])).stdout.trim();
        r = await git(root, ['switch', '-c', a.name]);
        if (r.code === 0 && base) await git(root, ['config', `branch.${a.name}.miniBase`, base]);
        break;
      }
      case 'log':
        r = await git(root, ['log', '-n', String(a.count ?? 30), '--format=%h%x00%s%x00%an%x00%ar']);
        if (r.code === 0) {
          return {
            ok: true,
            commits: r.stdout
              .split('\n')
              .filter(Boolean)
              .map((l) => {
                const [hash, subject, author, when] = l.split('\0');
                return { hash, subject, author, when };
              }),
          };
        }
        break;
      default:
        return { ok: false, message: `알 수 없는 작업: ${op}` };
    }
    return r.code === 0 ? { ok: true, output: (r.stdout + r.stderr).trim() } : { ok: false, message: friendly(r) };
  });
}
