// 실험(브랜치)과 합치기(merge)
//
//  - 실험 시작: 지금 브랜치에서 새 브랜치를 만들고, 어디서 갈라졌는지(원본)를 git config 에 적어 둔다
//      branch.<실험>.miniBase = <원본>
//  - 원본에 합치기: 커밋 안 한 변경은 "합치기 전 자동 저장" 으로 남긴 뒤, 원본으로 바꿔서 merge --no-ff
//      (합침 커밋이 하나 남아 기록 화면에서 한 줄로 보이고, 통째로 되돌리기 쉽다)
//  - 충돌이 나면 멈춘 상태(MERGE_HEAD)로 두고 렌더러가 해결을 안내한다. 언제든 merge --abort 로 취소.
//  - 실험 버리기: 혹시 몰라 refs/mini-trash/ 아래에 백업 참조를 남기고 브랜치를 지운다.
import { IpcMain } from 'electron';
import * as path from 'path';
import { promises as fs } from 'fs';
import { git, friendly } from './git';

const CONFLICT_RE = /^<{7}(?: |$)/m;

async function currentBranch(root: string) {
  return (await git(root, ['branch', '--show-current'])).stdout.trim();
}

async function branchExists(root: string, name: string) {
  return (await git(root, ['rev-parse', '--verify', '--quiet', `refs/heads/${name}`])).code === 0;
}

async function validName(root: string, name: string) {
  return !!name && !name.startsWith('-') && (await git(root, ['check-ref-format', '--branch', name])).code === 0;
}

async function baseOf(root: string, branch: string) {
  if (!branch) return null;
  const b = (await git(root, ['config', '--get', `branch.${branch}.miniBase`])).stdout.trim();
  return b && b !== branch && (await branchExists(root, b)) ? b : null;
}

/** 충돌 표시가 남아 있는(해결 안 된) 파일 */
async function conflictFiles(root: string) {
  const r = await git(root, ['diff', '--name-only', '--diff-filter=U', '-z']);
  return r.stdout.split('\0').filter(Boolean).map((f) => path.join(root, f));
}

async function isDirty(root: string) {
  return !!(await git(root, ['status', '--porcelain=v1'])).stdout.trim();
}

/** 커밋 안 한 변경(새 파일 포함)을 커밋으로 남긴다 */
async function autoCommit(root: string, title: string) {
  if (!(await isDirty(root))) return { ok: true, made: false };
  const add = await git(root, ['add', '-A']);
  if (add.code !== 0) return { ok: false, message: friendly(add) };
  const c = await git(root, ['commit', '-F', '-'], `${title}\n\nMini Code 가 자동으로 남긴 커밋입니다.`);
  if (c.code !== 0) return { ok: false, message: friendly(c) };
  return { ok: true, made: true };
}

async function info(root: string) {
  const branch = await currentBranch(root);
  const base = await baseOf(root, branch);
  let ahead = 0;
  let behind = 0;
  if (base) {
    const r = await git(root, ['rev-list', '--left-right', '--count', `${base}...HEAD`]);
    const [b, a] = r.stdout.trim().split(/\s+/).map(Number);
    behind = b || 0;
    ahead = a || 0;
  }
  const merging = (await git(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])).code === 0;
  let mergeMsg = '';
  if (merging) {
    const gitDir = (await git(root, ['rev-parse', '--git-dir'])).stdout.trim();
    try {
      mergeMsg = (await fs.readFile(path.resolve(root, gitDir, 'MERGE_MSG'), 'utf8')).split(/\r?\n/)[0];
    } catch {
      /* 없음 */
    }
  }
  return { ok: true, branch, base, ahead, behind, merging, mergeMsg, conflicts: merging ? await conflictFiles(root) : [] };
}

async function preview(root: string, source: string, target: string) {
  if (!(await branchExists(root, source)) || !(await branchExists(root, target))) return { ok: false, message: '브랜치를 찾을 수 없습니다.' };
  const log = await git(root, ['log', '-n', '30', '--format=%h%x00%s%x00%at', `${target}..${source}`]);
  const commits = log.stdout
    .split('\n')
    .filter(Boolean)
    .map((l) => {
      const [hash, subject, at] = l.split('\0');
      return { hash, subject, time: Number(at) * 1000 };
    });
  const total = Number((await git(root, ['rev-list', '--count', `${target}..${source}`])).stdout.trim()) || 0;
  const targetNew = Number((await git(root, ['rev-list', '--count', `${source}..${target}`])).stdout.trim()) || 0;
  const ns = await git(root, ['diff', '--name-status', '-z', `${target}...${source}`]);
  const parts = ns.stdout.split('\0');
  const files: { status: string; path: string }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const st = parts[i];
    if (!st) continue;
    if (st[0] === 'R' || st[0] === 'C') {
      files.push({ status: st[0], path: path.join(root, parts[i + 2]) });
      i += 2;
    } else {
      files.push({ status: st[0], path: path.join(root, parts[i + 1]) });
      i += 1;
    }
  }
  return { ok: true, commits, total, targetNew, files, dirty: await isDirty(root) };
}

/** source 를 target 에 합친다. target 이 지금 브랜치가 아니면 바꾼 뒤 합친다. */
async function merge(root: string, source: string, target: string) {
  if (source === target) return { ok: false, message: '같은 브랜치끼리는 합칠 수 없습니다.' };
  if (!(await branchExists(root, source)) || !(await branchExists(root, target))) return { ok: false, message: '브랜치를 찾을 수 없습니다.' };
  if ((await git(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])).code === 0) {
    return { ok: false, message: '이미 합치는 중입니다. 먼저 충돌을 해결해 완료하거나 합치기를 취소하세요.' };
  }
  const steps: string[] = [];
  const cur = await currentBranch(root);
  // 1) 커밋 안 한 변경은 지금 브랜치에 커밋으로 남긴다
  const ac = await autoCommit(root, '합치기 전 자동 저장');
  if (!ac.ok) return { ok: false, message: ac.message };
  if (ac.made) steps.push(`커밋 안 한 변경을 '${cur}' 에 "합치기 전 자동 저장" 으로 커밋했습니다.`);
  // 2) 합칠 곳으로 바꾼다
  if (cur !== target) {
    const sw = await git(root, ['switch', target]);
    if (sw.code !== 0) return { ok: false, message: friendly(sw), steps };
    steps.push(`'${target}' 로 바꿨습니다.`);
  }
  // 3) 합치기
  const n = Number((await git(root, ['rev-list', '--count', `${target}..${source}`])).stdout.trim()) || 0;
  if (!n) return { ok: true, nothing: true, steps };
  const m = await git(root, ['merge', '--no-ff', '-m', `'${source}' 을(를) '${target}' 에 합침`, source], undefined, 120000);
  if (m.code === 0) return { ok: true, steps };
  const conflicts = await conflictFiles(root);
  if (conflicts.length) return { ok: true, conflict: true, conflicts, steps };
  // 충돌이 아닌 이유로 실패하면 원래대로
  await git(root, ['merge', '--abort']);
  return { ok: false, message: friendly(m), steps };
}

async function abort(root: string) {
  const r = await git(root, ['merge', '--abort']);
  return r.code === 0 ? { ok: true } : { ok: false, message: friendly(r) };
}

/** 충돌을 다 고쳤으면 스테이지하고 합침 커밋을 만든다 */
async function finish(root: string) {
  if ((await git(root, ['rev-parse', '--verify', '--quiet', 'MERGE_HEAD'])).code !== 0) return { ok: false, message: '합치는 중이 아닙니다.' };
  const files = await conflictFiles(root);
  const remaining: string[] = [];
  for (const f of files) {
    try {
      if (CONFLICT_RE.test(await fs.readFile(f, 'utf8'))) remaining.push(f);
    } catch {
      /* 지운 파일: 지운 채로 해결한 것으로 본다 */
    }
  }
  if (remaining.length) return { ok: false, remaining, message: `아직 충돌 표시가 남은 파일이 ${remaining.length}개 있습니다.` };
  if (files.length) {
    const add = await git(root, ['add', '-A', '--', ...files.map((f) => path.relative(root, f))]);
    if (add.code !== 0) return { ok: false, message: friendly(add) };
  }
  const c = await git(root, ['commit', '--no-edit']);
  return c.code === 0 ? { ok: true } : { ok: false, message: friendly(c) };
}

async function start(root: string, name: string) {
  name = String(name ?? '').trim().replace(/\s+/g, '-');
  if (!(await validName(root, name))) return { ok: false, message: '실험 이름에 쓸 수 없는 글자가 있습니다. (공백, ~ ^ : ? * [ \\ 등은 안 됩니다)' };
  if (await branchExists(root, name)) return { ok: false, message: `'${name}' 이(가) 이미 있습니다. 다른 이름을 쓰세요.` };
  const base = await currentBranch(root);
  if (!base) return { ok: false, message: '지금은 브랜치가 아닌 곳을 보고 있어서 실험을 시작할 수 없습니다.' };
  if ((await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD'])).code !== 0) {
    return { ok: false, message: '먼저 커밋을 하나 이상 만들어야 실험을 시작할 수 있습니다. (갈라져 나올 시작점이 필요해요)' };
  }
  const sw = await git(root, ['switch', '-c', name]);
  if (sw.code !== 0) return { ok: false, message: friendly(sw) };
  await git(root, ['config', `branch.${name}.miniBase`, base]);
  return { ok: true, name, base };
}

/** 실험 버리기: 백업 참조를 남기고 원본으로 돌아가 브랜치를 지운다 */
async function discard(root: string, name: string) {
  const base = await baseOf(root, name);
  if (!base) return { ok: false, message: '이 브랜치는 실험(원본이 기록된 브랜치)이 아닙니다.' };
  const cur = await currentBranch(root);
  if (cur === name) {
    const ac = await autoCommit(root, '버리기 전 자동 저장');
    if (!ac.ok) return { ok: false, message: ac.message };
    const sw = await git(root, ['switch', base]);
    if (sw.code !== 0) return { ok: false, message: friendly(sw) };
  }
  const sha = (await git(root, ['rev-parse', `refs/heads/${name}`])).stdout.trim();
  if (sha) await git(root, ['update-ref', `refs/mini-trash/${name}-${Date.now()}`, sha]);
  const d = await git(root, ['branch', '-D', name]);
  if (d.code !== 0) return { ok: false, message: friendly(d) };
  return { ok: true, base };
}

/** 합친 뒤 실험 정리 (이미 합쳐진 브랜치만 지운다) */
async function cleanup(root: string, name: string) {
  if (!(await branchExists(root, name))) return { ok: false, message: '브랜치를 찾을 수 없습니다.' };
  if ((await currentBranch(root)) === name) return { ok: false, message: '지금 보고 있는 브랜치는 지울 수 없습니다.' };
  const d = await git(root, ['branch', '-d', name]);
  return d.code === 0 ? { ok: true } : { ok: false, message: /not fully merged/i.test(d.stderr) ? '아직 합치지 않은 커밋이 있어서 지우지 않았습니다.' : friendly(d) };
}

export function registerMerge(ipcMain: IpcMain) {
  ipcMain.handle('exp:info', (_e, root: string) => info(root));
  ipcMain.handle('exp:start', (_e, root: string, name: string) => start(root, name));
  ipcMain.handle('exp:preview', (_e, root: string, source: string, target: string) => preview(root, String(source), String(target)));
  ipcMain.handle('exp:merge', (_e, root: string, source: string, target: string) => merge(root, String(source), String(target)));
  ipcMain.handle('exp:abort', (_e, root: string) => abort(root));
  ipcMain.handle('exp:finish', (_e, root: string) => finish(root));
  ipcMain.handle('exp:discard', (_e, root: string, name: string) => discard(root, String(name)));
  ipcMain.handle('exp:cleanup', (_e, root: string, name: string) => cleanup(root, String(name)));
}
