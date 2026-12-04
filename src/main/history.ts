// 기록(타임라인): 파일 자동 기록 + Git 커밋 기록 읽기 + 안전한 되돌리기
//
// 자동 기록 (로컬 히스토리)
//  - 파일을 저장할 때마다 그 내용을 앱 데이터 폴더(local-history)에 남긴다. Git 이 없어도, 커밋을 안 해도 동작한다.
//  - 처음 저장할 때는 덮어쓰기 전 원래 내용도 남긴다 ("처음 열었을 때" 로 돌아갈 수 있게).
//  - 30초 안에 다시 저장하면 마지막 기록을 바꿔치기한다 (자동 저장이 기록을 도배하지 않게).
//  - 파일마다 최근 60개, 30일까지만 보관한다.
import { app, IpcMain } from 'electron';
import * as path from 'path';
import { createHash } from 'crypto';
import { promises as fs } from 'fs';
import { git, friendly } from './git';

export interface LocalEntry {
  id: string;
  time: number;
  size: number;
  hash: string;
  /** save: 저장 / original: 처음 덮어쓰기 전 / restore: 되돌리기 직전 */
  source: 'save' | 'original' | 'restore';
}

interface LocalIndex {
  path: string;
  entries: LocalEntry[];
}

const MAX_ENTRIES = 60;
const MAX_AGE = 30 * 24 * 3600_000;
const MAX_SIZE = 2 * 1024 * 1024;
const MERGE_WINDOW = 30_000;

const baseDir = () => path.join(app.getPath('userData'), 'local-history');
const keyOf = (p: string) => createHash('sha1').update(path.normalize(p).toLowerCase()).digest('hex').slice(0, 20);
const dirOf = (p: string) => path.join(baseDir(), keyOf(p));
const hashOf = (s: string) => createHash('sha1').update(s).digest('hex');

async function readIndex(p: string): Promise<LocalIndex> {
  try {
    const idx = JSON.parse(await fs.readFile(path.join(dirOf(p), 'index.json'), 'utf8')) as LocalIndex;
    if (Array.isArray(idx.entries)) return idx;
  } catch {
    /* 아직 기록 없음 */
  }
  return { path: p, entries: [] };
}

async function writeIndex(p: string, idx: LocalIndex) {
  await fs.writeFile(path.join(dirOf(p), 'index.json'), JSON.stringify(idx), 'utf8');
}

// 같은 파일 기록을 동시에 고치지 않도록 파일별로 줄 세운다
const queues = new Map<string, Promise<unknown>>();
function serial<T>(p: string, fn: () => Promise<T>): Promise<T> {
  const k = keyOf(p);
  const next = (queues.get(k) ?? Promise.resolve()).then(fn, fn);
  queues.set(k, next.catch(() => {}));
  return next;
}

const isText = (s: string) => s.length <= MAX_SIZE && !s.includes('\0');

async function addEntry(p: string, content: string, source: LocalEntry['source'], now = Date.now()) {
  if (!isText(content)) return;
  const dir = dirOf(p);
  await fs.mkdir(dir, { recursive: true });
  const idx = await readIndex(p);
  idx.path = p;
  const hash = hashOf(content);
  const last = idx.entries[idx.entries.length - 1];
  if (last && last.hash === hash) return; // 바뀐 게 없음
  // 방금 저장한 기록이면 바꿔치기 (자동 저장 대비). 원래 내용/되돌리기 전 기록은 보존.
  if (last && source === 'save' && last.source === 'save' && now - last.time < MERGE_WINDOW) {
    idx.entries.pop();
    await fs.rm(path.join(dir, `${last.id}.txt`), { force: true });
  }
  const id = `${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  await fs.writeFile(path.join(dir, `${id}.txt`), content, 'utf8');
  idx.entries.push({ id, time: now, size: Buffer.byteLength(content), hash, source });
  // 오래된 것 / 너무 많은 것 정리
  const drop: LocalEntry[] = [];
  while (idx.entries.length > MAX_ENTRIES) drop.push(idx.entries.shift()!);
  idx.entries = idx.entries.filter((e) => (now - e.time > MAX_AGE ? (drop.push(e), false) : true));
  for (const e of drop) await fs.rm(path.join(dir, `${e.id}.txt`), { force: true });
  await writeIndex(p, idx);
}

/** 파일을 저장하기 직전에 부른다: 기록이 없으면 덮어쓰기 전 원래 내용을 먼저 남긴다 */
export function beforeWrite(p: string): Promise<void> {
  return serial(p, async () => {
    const idx = await readIndex(p);
    if (idx.entries.length) return;
    let old: string;
    try {
      old = await fs.readFile(p, 'utf8');
    } catch {
      return; // 새 파일
    }
    await addEntry(p, old, 'original', Date.now() - 1);
  }).catch(() => {});
}

/** 파일을 저장한 뒤 부른다 */
export function afterWrite(p: string, content: string): Promise<void> {
  return serial(p, () => addEntry(p, content, 'save')).catch(() => {});
}

/** 되돌리기 직전에 지금 디스크 내용을 남긴다 */
function snapshotDisk(p: string): Promise<void> {
  return serial(p, async () => {
    let cur: string;
    try {
      cur = await fs.readFile(p, 'utf8');
    } catch {
      return;
    }
    await addEntry(p, cur, 'restore');
  }).catch(() => {});
}

// ---------- Git 기록 ----------

export interface HistCommit {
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

const rel = (root: string, p: string) => path.relative(root, p).split(path.sep).join('/');

async function gitLog(root: string, file: string | null, count: number): Promise<{ ok: boolean; commits?: HistCommit[]; message?: string }> {
  const args = ['log', '-n', String(count), '--format=%x01%H%x00%h%x00%s%x00%b%x00%an%x00%at', '--shortstat'];
  if (file) args.push('--follow', '--', rel(root, file));
  const r = await git(root, args, undefined, 30000);
  if (r.code !== 0) {
    if (/does not have any commits|bad default revision/i.test(r.stderr)) return { ok: true, commits: [] };
    return { ok: false, message: friendly(r) };
  }
  const commits: HistCommit[] = [];
  for (const chunk of r.stdout.split('\x01')) {
    if (!chunk.trim()) continue;
    const [hash, short, subject, body, author, rest] = chunk.split('\0');
    const [at, ...statLines] = (rest ?? '').split('\n');
    const stat = statLines.join(' ');
    commits.push({
      hash,
      short,
      subject,
      body: (body ?? '').trim(),
      author,
      time: Number(at) * 1000,
      files: Number(stat.match(/(\d+) files? changed/)?.[1] ?? 0),
      added: Number(stat.match(/(\d+) insertions?/)?.[1] ?? 0),
      removed: Number(stat.match(/(\d+) deletions?/)?.[1] ?? 0),
    });
  }
  return { ok: true, commits };
}

/** 커밋에서 바뀐 파일 목록 */
async function commitFiles(root: string, hash: string) {
  const r = await git(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--root', '--numstat', '-z', hash], undefined, 30000);
  if (r.code !== 0) return { ok: false, message: friendly(r) };
  const s = await git(root, ['diff-tree', '--no-commit-id', '-r', '-M', '--root', '--name-status', '-z', hash], undefined, 30000);
  // --name-status -z: "M\0path\0" 또는 "R100\0old\0new\0"
  const parts = s.stdout.split('\0');
  const files: { path: string; orig?: string; status: string; added: number; removed: number }[] = [];
  for (let i = 0; i < parts.length; i++) {
    const st = parts[i];
    if (!st) continue;
    if (st[0] === 'R' || st[0] === 'C') {
      files.push({ status: st[0], orig: path.join(root, parts[i + 1]), path: path.join(root, parts[i + 2]), added: 0, removed: 0 });
      i += 2;
    } else {
      files.push({ status: st[0], path: path.join(root, parts[i + 1]), added: 0, removed: 0 });
      i += 1;
    }
  }
  // --numstat -z: "추가\t삭제\tpath\0" 또는 이름 바뀐 경우 "추가\t삭제\t\0old\0new\0"
  const np = r.stdout.split('\0');
  let fi = 0;
  for (let i = 0; i < np.length && fi < files.length; i++) {
    const m = np[i].match(/^(\d+|-)\t(\d+|-)\t(.*)$/s);
    if (!m) continue;
    files[fi].added = m[1] === '-' ? 0 : Number(m[1]);
    files[fi].removed = m[2] === '-' ? 0 : Number(m[2]);
    if (!m[3]) i += 2;
    fi++;
  }
  return { ok: true, files };
}

/** AI 에게 보낼 변경 내용 (너무 길면 자른다) */
const clip = (s: string, n = 24000) => (s.length > n ? `${s.slice(0, n)}\n... (너무 길어서 생략)` : s);

async function commitPatch(root: string, hash: string) {
  const r = await git(root, ['show', '--stat', '--patch', '--format=%s%n%n%b', hash], undefined, 30000);
  return r.code === 0 ? { ok: true, text: clip(r.stdout) } : { ok: false, message: friendly(r) };
}

/** 커밋 메시지 만들기용: 스테이지된 변경(없으면 작업 중 변경 전체) */
async function pendingPatch(root: string) {
  let d = await git(root, ['diff', '--cached', '--stat', '--patch'], undefined, 30000);
  let text = d.stdout;
  if (!text.trim()) {
    d = await git(root, ['diff', '--stat', '--patch'], undefined, 30000);
    text = d.stdout;
  }
  const u = await git(root, ['ls-files', '--others', '--exclude-standard'], undefined, 30000);
  const untracked = u.stdout.split('\n').filter(Boolean).slice(0, 50);
  if (untracked.length) text += `\n새 파일:\n${untracked.map((f) => `+ ${f}`).join('\n')}\n`;
  return { ok: true, text: clip(text) };
}

/**
 * 프로젝트 전체를 어떤 커밋 시점으로 되돌린다.
 *  - 기록을 지우는 reset 대신, 그 시점 상태로 "새 커밋" 을 만든다. 되돌리기도 다시 되돌릴 수 있다.
 *  - 커밋 안 한 변경이 있으면 먼저 "되돌리기 전 자동 저장" 커밋으로 남긴다.
 *  - 바뀔 파일들의 지금 내용은 자동 기록에도 남긴다.
 */
async function restoreProject(root: string, hash: string, label: string) {
  const ok = await git(root, ['cat-file', '-e', `${hash}^{commit}`]);
  if (ok.code !== 0) return { ok: false, message: '그 커밋을 찾을 수 없습니다.' };
  const steps: string[] = [];

  // 1) 커밋 안 한 변경(추적 중인 파일)을 먼저 커밋으로 남긴다
  const dirty = await git(root, ['status', '--porcelain=v1', '--untracked-files=no']);
  if (dirty.stdout.trim()) {
    const add = await git(root, ['add', '-u']);
    if (add.code !== 0) return { ok: false, message: friendly(add) };
    const c = await git(root, ['commit', '-F', '-'], '되돌리기 전 자동 저장\n\nMini Code 가 되돌리기 직전 상태를 남겼습니다.');
    if (c.code !== 0) return { ok: false, message: friendly(c) };
    steps.push('커밋 안 한 변경을 "되돌리기 전 자동 저장" 으로 커밋했습니다.');
  }

  // 2) 바뀔 파일 목록 → 지금 내용을 자동 기록에 남긴다
  const names = await git(root, ['diff', '--name-only', '-z', hash, 'HEAD']);
  const changed = names.stdout.split('\0').filter(Boolean);
  if (!changed.length) return { ok: true, nothing: true, steps };
  for (const f of changed) await snapshotDisk(path.join(root, f));

  // 3) 그 시점 내용으로 바꾸고 (그 뒤에 생긴 추적 파일은 지워짐) 새 커밋
  const r = await git(root, ['restore', `--source=${hash}`, '--staged', '--worktree', '--', ':/']);
  if (r.code !== 0) return { ok: false, message: friendly(r), steps };
  const msg = `'${label.slice(0, 60)}' 시점으로 되돌림\n\n${hash} 의 상태로 되돌렸습니다. (Mini Code 기록 화면)`;
  const c = await git(root, ['commit', '-F', '-'], msg);
  if (c.code !== 0) return { ok: false, message: friendly(c), steps };
  steps.push(`파일 ${changed.length}개를 되돌리고 새 커밋을 만들었습니다.`);
  return { ok: true, steps, files: changed.map((f) => path.join(root, f)) };
}

/** 두 내용의 차이를 diff 글로 (git diff --no-index 사용, git 이 없으면 null) */
async function diffText(a: string, b: string, name: string): Promise<string | null> {
  const dir = await fs.mkdtemp(path.join(app.getPath('temp'), 'mini-diff-'));
  try {
    const safe = (name || 'file').replace(/[^\w.-]/g, '_');
    const fa = path.join(dir, 'a', safe);
    const fb = path.join(dir, 'b', safe);
    await fs.mkdir(path.dirname(fa));
    await fs.mkdir(path.dirname(fb));
    await fs.writeFile(fa, a, 'utf8');
    await fs.writeFile(fb, b, 'utf8');
    const r = await git(dir, ['diff', '--no-index', '--no-color', '--no-prefix', '--', `a/${safe}`, `b/${safe}`], undefined, 30000);
    // 차이가 있으면 종료 코드 1
    return r.code === 0 || r.code === 1 ? clip(r.stdout) : null;
  } finally {
    fs.rm(dir, { recursive: true, force: true }).catch(() => {});
  }
}

const HASH_RE = /^[0-9a-f]{4,40}$/i;
const bad = { ok: false, message: '잘못된 커밋 번호입니다.' };

export function registerHistory(ipcMain: IpcMain) {
  ipcMain.handle('hist:local', async (_e, p: string) => {
    const idx = await readIndex(p);
    return idx.entries.slice().reverse();
  });
  ipcMain.handle('hist:localRead', async (_e, p: string, id: string) => {
    if (!/^[a-z0-9]+$/.test(String(id))) return null;
    try {
      return await fs.readFile(path.join(dirOf(p), `${id}.txt`), 'utf8');
    } catch {
      return null;
    }
  });
  ipcMain.handle('hist:localDelete', async (_e, p: string) => {
    await serial(p, () => fs.rm(dirOf(p), { recursive: true, force: true }));
    return { ok: true };
  });
  ipcMain.handle('hist:snapshot', (_e, p: string, content: string) => serial(p, () => addEntry(p, content, 'restore')).catch(() => {}));
  ipcMain.handle('hist:log', (_e, root: string, file: string | null, count = 200) => gitLog(root, file, Math.min(1000, Number(count) || 200)));
  ipcMain.handle('hist:files', (_e, root: string, hash: string) => (HASH_RE.test(hash) ? commitFiles(root, hash) : bad));
  ipcMain.handle('hist:patch', (_e, root: string, hash: string) => (HASH_RE.test(hash) ? commitPatch(root, hash) : bad));
  ipcMain.handle('hist:diffText', (_e, a: string, b: string, name: string) => diffText(String(a), String(b), String(name)));
  ipcMain.handle('hist:pending', (_e, root: string) => pendingPatch(root));
  ipcMain.handle('hist:restoreProject', (_e, root: string, hash: string, label: string) =>
    HASH_RE.test(hash) ? restoreProject(root, hash, String(label ?? '')) : bad,
  );
}
