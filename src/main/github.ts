// GitHub 연동: 로그인 / 저장소 만들어 올리기 / 내 저장소 가져오기(clone)
//
// 로그인은 Git for Windows 에 들어 있는 Git Credential Manager(GCM)에 맡긴다.
//  - `git credential fill` 을 부르면 GCM 이 브라우저 로그인 창을 띄우고, 받은 토큰을 Windows 자격 증명 관리자에 보관한다.
//  - Mini Code 는 비밀번호나 토큰을 입력받지도, 파일로 저장하지도 않는다. 토큰은 메인 프로세스 메모리에서 잠깐만 쓴다.
//  - 같은 자격 증명을 git push/pull 도 그대로 쓰므로 로그인은 한 번이면 된다.
import { IpcMain, net, shell } from 'electron';
import * as path from 'path';
import { promises as fs } from 'fs';
import { git, friendly } from './git';

interface Cred { username: string; password: string }

const CRED_QUERY = 'protocol=https\nhost=github.com\n\n';

function parseCred(out: string): Cred | null {
  const kv = Object.fromEntries(
    out
      .split(/\r?\n/)
      .map((l) => l.split('='))
      .filter((p) => p.length >= 2)
      .map(([k, ...v]) => [k, v.join('=')]),
  );
  return kv.password ? { username: kv.username ?? '', password: kv.password } : null;
}

/** 저장된 GitHub 자격 증명 (interactive 면 없을 때 GCM 이 브라우저 로그인 창을 띄운다) */
async function getCred(interactive: boolean): Promise<Cred | null> {
  const r = await gitEnv(['credential', 'fill'], CRED_QUERY, interactive ? 5 * 60_000 : 20_000, interactive);
  return r.code === 0 ? parseCred(r.stdout) : null;
}

/** git 을 GCM 대화형 여부를 정해서 실행 (git.ts 의 git() 은 항상 GIT_TERMINAL_PROMPT=0) */
function gitEnv(args: string[], input: string, timeout: number, interactive: boolean) {
  const prev = process.env.GCM_INTERACTIVE;
  // GCM 은 실행될 때의 환경 변수를 읽는다. git() 이 process.env 를 복사하므로 잠깐 바꿨다가 되돌린다.
  process.env.GCM_INTERACTIVE = interactive ? 'auto' : 'never';
  const p = git(process.cwd(), args, input, timeout);
  if (prev === undefined) delete process.env.GCM_INTERACTIVE;
  else process.env.GCM_INTERACTIVE = prev;
  return p;
}

const credLine = (c: Cred) => `protocol=https\nhost=github.com\nusername=${c.username}\npassword=${c.password}\n\n`;
const approve = (c: Cred) => gitEnv(['credential', 'approve'], credLine(c), 20_000, false);
const reject = (c: Cred) => gitEnv(['credential', 'reject'], credLine(c), 20_000, false);

async function api(c: Cred, method: string, p: string, body?: unknown): Promise<{ status: number; json: any }> {
  const res = await net.fetch(`https://api.github.com${p}`, {
    method,
    headers: {
      Authorization: `Bearer ${c.password}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'Mini-Code',
      ...(body ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let json: any = null;
  try {
    json = await res.json();
  } catch {
    /* 본문 없음 */
  }
  return { status: res.status, json };
}

/** 로그인 확인: 자격 증명으로 내 계정 정보를 읽는다. 잘못된 자격 증명은 지운다. */
async function whoami(interactive: boolean): Promise<{ cred: Cred; login: string } | { error: string }> {
  const cred = await getCred(interactive);
  if (!cred) return { error: interactive ? 'GitHub 로그인을 하지 않았거나 취소했습니다.' : 'NOT_LOGGED_IN' };
  try {
    const r = await api(cred, 'GET', '/user');
    if (r.status === 401) {
      await reject(cred); // 만료된 토큰은 지워서 다음에 새로 로그인하게
      return { error: interactive ? 'GitHub 로그인이 만료되었습니다. 다시 시도해 주세요.' : 'NOT_LOGGED_IN' };
    }
    if (r.status !== 200) return { error: `GitHub 응답 오류 (${r.status})` };
    await approve(cred);
    return { cred, login: r.json.login as string };
  } catch {
    return { error: '인터넷 연결을 확인하세요. (GitHub 에 연결하지 못했습니다)' };
  }
}

const REPO_NAME_RE = /^[A-Za-z0-9._-]{1,100}$/;

/** GitHub 저장소 주소 → 웹 주소 (https://github.com/owner/repo) */
function webUrlOf(remote: string): string | null {
  const m = remote.trim().match(/github\.com[/:]([^/]+)\/(.+?)(?:\.git)?\/?$/i);
  return m ? `https://github.com/${m[1]}/${m[2]}` : null;
}

export function registerGithub(ipcMain: IpcMain) {
  ipcMain.handle('gh:status', async () => {
    const r = await whoami(false);
    return 'login' in r ? { loggedIn: true, login: r.login } : { loggedIn: false, message: r.error === 'NOT_LOGGED_IN' ? undefined : r.error };
  });

  ipcMain.handle('gh:login', async () => {
    const r = await whoami(true);
    return 'login' in r ? { ok: true, login: r.login } : { ok: false, message: r.error };
  });

  ipcMain.handle('gh:logout', async () => {
    const cred = await getCred(false);
    if (cred) await reject(cred);
    return { ok: true };
  });

  ipcMain.handle('gh:remote', async (_e, root: string) => {
    const r = await git(root, ['remote', 'get-url', 'origin']);
    if (r.code !== 0) {
      const any = (await git(root, ['remote'])).stdout.trim();
      return { remote: null, hasOther: !!any };
    }
    const url = r.stdout.trim();
    return { remote: url, web: webUrlOf(url) };
  });

  ipcMain.handle('gh:repos', async () => {
    const who = await whoami(false);
    if (!('login' in who)) return { ok: false, message: who.error };
    const r = await api(who.cred, 'GET', '/user/repos?per_page=100&sort=updated&affiliation=owner,collaborator,organization_member');
    if (r.status !== 200) return { ok: false, message: `저장소 목록을 읽지 못했습니다 (${r.status})` };
    return {
      ok: true,
      login: who.login,
      repos: (r.json as any[]).map((x) => ({
        fullName: x.full_name as string,
        name: x.name as string,
        private: !!x.private,
        description: (x.description as string) ?? '',
        cloneUrl: x.clone_url as string,
        updated: x.pushed_at as string,
      })),
    };
  });

  // 지금 폴더를 GitHub 에 새 저장소로 만들어 올린다
  ipcMain.handle('gh:publish', async (_e, root: string, opts: { name: string; description: string; private: boolean }) => {
    const name = String(opts?.name ?? '').trim();
    if (!REPO_NAME_RE.test(name)) return { ok: false, message: '저장소 이름은 영문, 숫자, - _ . 만 쓸 수 있습니다.' };
    if ((await git(root, ['remote', 'get-url', 'origin'])).code === 0) return { ok: false, message: '이미 원격 저장소(origin)가 연결되어 있습니다.' };
    if ((await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0) return { ok: false, message: 'NO_COMMITS' };

    const who = await whoami(true);
    if (!('login' in who)) return { ok: false, message: who.error };
    let created;
    try {
      created = await api(who.cred, 'POST', '/user/repos', {
        name,
        description: String(opts.description ?? '').slice(0, 300) || undefined,
        private: opts.private !== false,
        auto_init: false, // 내 기록을 그대로 올려야 하므로 GitHub 에서 README 를 만들지 않는다
      });
    } catch {
      return { ok: false, message: '인터넷 연결을 확인하세요. (GitHub 에 연결하지 못했습니다)' };
    }
    if (created.status === 422) return { ok: false, message: `GitHub 에 '${name}' 저장소가 이미 있습니다. 다른 이름을 쓰세요.` };
    if (created.status === 403) return { ok: false, message: '저장소를 만들 권한이 없습니다. GitHub 에서 로그아웃 후 다시 로그인해 보세요.' };
    if (created.status !== 201) return { ok: false, message: `저장소를 만들지 못했습니다 (${created.status}${created.json?.message ? `: ${created.json.message}` : ''})` };

    const cloneUrl: string = created.json.clone_url;
    const web: string = created.json.html_url;
    const add = await git(root, ['remote', 'add', 'origin', cloneUrl]);
    if (add.code !== 0) return { ok: false, message: friendly(add), web };
    const push = await gitEnv(['-C', root, 'push', '-u', 'origin', 'HEAD'], '', 5 * 60_000, true);
    if (push.code !== 0) return { ok: false, message: `저장소는 만들었지만 올리지 못했습니다: ${friendly(push)} — 소스 제어에서 푸시를 다시 눌러 보세요.`, web };
    return { ok: true, web, login: who.login };
  });

  // 저장소 가져오기 (git clone)
  ipcMain.handle('gh:clone', async (_e, url: string, parent: string) => {
    url = String(url ?? '').trim();
    if (!/^(https:\/\/|git@)[^\s]+$/.test(url)) return { ok: false, message: '저장소 주소가 올바르지 않습니다. (예: https://github.com/이름/저장소)' };
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+$/i.test(url) && !url.endsWith('.git')) url += '.git';
    const name = url.replace(/\.git$/, '').split(/[/:]/).pop() || 'repo';
    let dir = path.join(parent, name);
    for (let i = 2; await fs.stat(dir).then(() => true, () => false); i++) dir = path.join(parent, `${name}-${i}`);
    const r = await gitEnv(['clone', '--', url, dir], '', 10 * 60_000, true);
    if (r.code !== 0) {
      const t = r.stderr;
      if (/Repository not found|not found/i.test(t)) return { ok: false, message: '저장소를 찾을 수 없습니다. 주소를 확인하거나, 비공개 저장소면 GitHub 로그인을 확인하세요.' };
      return { ok: false, message: friendly(r) };
    }
    return { ok: true, dir };
  });

  ipcMain.handle('gh:openWeb', (_e, url: string) => {
    if (/^https:\/\/github\.com\//.test(String(url))) shell.openExternal(url);
  });
}
