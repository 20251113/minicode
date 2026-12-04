// 소스 제어(Git): 바뀐 파일 목록, 스테이지/언스테이지/되돌리기, 커밋, 푸시/풀,
// 브랜치 바꾸기/만들기, 비교(diff) 화면, 탐색기 색 표시. 실제 git 실행은 main/git.ts 가 한다.

const scmRepo = el('scm-repo');
const scmEmpty = el('scm-empty');
const scmLists = el('scm-lists');
const scmMessage = el<HTMLTextAreaElement>('scm-message');
const scmBranchBtn = el('scm-branch');
const scmBadge = el('scm-badge');
const statusBranch = el('status-branch');

let gitState: GitStatus = { isRepo: false };
/** 경로(pathKey) → 탐색기에 보여 줄 상태 글자 */
let gitDecor = new Map<string, string>();
/** 바뀐 파일이 들어 있는 폴더(pathKey) */
let gitDirty = new Set<string>();
let gitBusy = false;
let gitRefreshing: Promise<void> | null = null;
let gitAgain = false;

const BRANCH_SVG =
  '<svg class="branch-ico" viewBox="0 0 24 24"><path d="M21 7.5a3 3 0 1 0-3.75 2.9v.6a1.5 1.5 0 0 1-1.5 1.5h-4.5c-.55 0-1.06.15-1.5.4V7.4a3 3 0 1 0-1.5 0v9.2a3 3 0 1 0 1.5 0V15a1.5 1.5 0 0 1 1.5-1.5h4.5a3 3 0 0 0 3-3v-.6A3 3 0 0 0 21 7.5zM7.5 4.5a1.5 1.5 0 1 1 3 0 1.5 1.5 0 0 1-3 0zm3 15a1.5 1.5 0 1 1-3 0 1.5 1.5 0 0 1 3 0zM18 9a1.5 1.5 0 1 1 0-3 1.5 1.5 0 0 1 0 3z"/></svg>';

/** 브랜치 아이콘 + 글자 (글자는 textContent 로 넣어 안전하게) */
function setBranchLabel(target: HTMLElement, text: string) {
  target.innerHTML = BRANCH_SVG;
  target.appendChild(document.createTextNode(' ' + text));
}

const GIT_LABEL: Record<string, string> = {
  M: '수정됨',
  A: '추가됨',
  D: '삭제됨',
  R: '이름 바뀜',
  C: '복사됨',
  U: '충돌',
  '?': '새 파일 (추적 안 함)',
  T: '형식 바뀜',
};

const isConflict = (f: GitFile) => f.x === 'U' || f.y === 'U' || (f.x === 'A' && f.y === 'A') || (f.x === 'D' && f.y === 'D');
const isUntracked = (f: GitFile) => f.x === '?';
const isStaged = (f: GitFile) => !isConflict(f) && f.x !== ' ' && f.x !== '?' && f.x !== '!';
const isChanged = (f: GitFile) => !isConflict(f) && (f.y !== ' ' || f.x === '?');

// ---------- 상태 읽기 ----------

/** git status 를 다시 읽어 화면을 갱신한다. 이미 읽는 중이면 끝난 뒤 한 번 더. */
function refreshGit(): Promise<void> {
  if (gitRefreshing) {
    gitAgain = true;
    return gitRefreshing;
  }
  const run = (async () => {
    await Promise.resolve(); // 아래 gitRefreshing 대입이 먼저 끝나도록 (폴더가 없으면 await 없이 끝나 버림)
    try {
      do {
        gitAgain = false;
        gitState = rootFolder ? await ipc.gitStatus(rootFolder).catch(() => ({ isRepo: false })) : { isRepo: false };
      } while (gitAgain);
    } finally {
      gitRefreshing = null;
    }
    renderGit();
  })();
  gitRefreshing = run;
  return run;
}

function renderGit() {
  const s = gitState;
  const files = s.files ?? [];
  // 탐색기 색
  gitDecor = new Map();
  gitDirty = new Set();
  for (const f of files) {
    const letter = isConflict(f) ? 'U' : f.x === '?' ? 'U?' : f.y !== ' ' ? f.y : f.x;
    gitDecor.set(pathKey(f.path), letter);
    // 위쪽 폴더들에 "안에 바뀐 파일 있음" 표시
    let d = dirName(f.path);
    const root = s.root ? pathKey(s.root) : '';
    while (d && pathKey(d).startsWith(root) && pathKey(d) !== root) {
      gitDirty.add(pathKey(d));
      const up = dirName(d);
      if (up === d) break;
      d = up;
    }
  }
  for (const [key, row] of treeRows) gitDecorateRow(row, key, row.dataset.dir === '1');

  // 배지와 상태 표시줄
  scmBadge.hidden = !files.length;
  scmBadge.textContent = files.length > 99 ? '99+' : String(files.length);
  if (s.isRepo && s.branch) {
    statusBranch.hidden = false;
    const sync = (s.ahead ? ` ${s.ahead}↑` : '') + (s.behind ? ` ${s.behind}↓` : '');
    setBranchLabel(statusBranch, `${s.branch}${sync}`);
    statusBranch.title = `브랜치 ${s.branch}${s.upstream ? ` (원격: ${s.upstream})` : ' (원격 연결 안 됨)'}\n클릭: 브랜치 바꾸기/만들기`;
  } else statusBranch.hidden = true;

  renderScmView();
  // 편집기 줄 옆 변경 표시 갱신 (quickdiff.ts)
  if (typeof qdOnGitChanged === 'function') qdOnGitChanged();
  if (typeof ghOnGitChanged === 'function') ghOnGitChanged();
  if (typeof histOnGitChanged === 'function') histOnGitChanged();
  if (typeof expOnGitChanged === 'function') expOnGitChanged();
}

/** 탐색기 한 줄에 Git 상태 표시 (explorer.ts 가 줄을 만들 때도 부른다) */
function gitDecorateRow(row: HTMLElement, p: string, isDir: boolean) {
  const key = pathKey(p);
  row.classList.remove('git-M', 'git-A', 'git-D', 'git-U', 'git-new', 'git-dirty');
  row.querySelector('.git-letter')?.remove();
  if (isDir) {
    if (gitDirty.has(key)) row.classList.add('git-dirty');
    return;
  }
  const letter = gitDecor.get(key);
  if (!letter) return;
  const cls = letter === 'U?' ? 'git-new' : letter === 'U' ? 'git-U' : letter === 'A' ? 'git-A' : letter === 'D' ? 'git-D' : 'git-M';
  row.classList.add(cls);
  const span = document.createElement('span');
  span.className = 'git-letter';
  span.textContent = letter === 'U?' ? 'U' : letter === 'U' ? '!' : letter;
  span.title = letter === 'U?' ? '새 파일 (추적 안 함)' : (GIT_LABEL[letter] ?? letter);
  row.appendChild(span);
}

// ---------- 소스 제어 화면 ----------

function renderScmView() {
  const s = gitState;
  if (!rootFolder) {
    scmRepo.hidden = true;
    scmEmpty.innerHTML = '<p>폴더를 열면 Git 변경 사항을 볼 수 있습니다.</p><button data-cmd="open-folder">폴더 열기</button>';
    scmEmpty.querySelector('button')!.addEventListener('click', () => commands['open-folder']());
    scmEmpty.hidden = false;
    return;
  }
  if (!s.isRepo) {
    scmRepo.hidden = true;
    scmEmpty.replaceChildren();
    const p = document.createElement('p');
    p.textContent = s.error ?? '이 폴더는 Git 저장소가 아닙니다. 저장소를 만들면 변경 내역을 기록(커밋)하고 되돌릴 수 있습니다.';
    scmEmpty.appendChild(p);
    if (!s.error) {
      const b = document.createElement('button');
      b.textContent = 'Git 저장소 만들기';
      b.onclick = () => gitRun('init', {}, '저장소를 만들었습니다.');
      scmEmpty.appendChild(b);
    }
    scmEmpty.hidden = false;
    return;
  }
  scmEmpty.hidden = true;
  scmRepo.hidden = false;
  const sync = s.upstream ? (s.ahead || s.behind ? ` · ${s.ahead}↑ ${s.behind}↓` : ' · 최신') : ' · 원격 없음';
  setBranchLabel(scmBranchBtn, `${s.branch ?? '?'}${s.noCommits ? ' (커밋 없음)' : sync}`);

  const files = s.files ?? [];
  const groups: { id: string; title: string; files: GitFile[] }[] = [
    { id: 'conflict', title: '병합 충돌', files: files.filter(isConflict) },
    { id: 'staged', title: '스테이지된 변경 사항', files: files.filter(isStaged) },
    { id: 'changes', title: '변경 사항', files: files.filter(isChanged) },
  ];
  scmLists.replaceChildren();
  if (!files.length) {
    const p = document.createElement('div');
    p.className = 'scm-clean';
    p.textContent = '바뀐 파일이 없습니다.';
    scmLists.appendChild(p);
  }
  for (const g of groups) {
    if (!g.files.length) continue;
    const head = document.createElement('div');
    head.className = 'scm-group';
    const t = document.createElement('span');
    t.className = 'scm-group-title';
    t.textContent = g.title;
    const count = document.createElement('span');
    count.className = 'scm-count';
    count.textContent = String(g.files.length);
    const acts = document.createElement('span');
    acts.className = 'scm-actions';
    if (g.id === 'staged') acts.append(scmBtn('−', '모두 스테이지 취소', () => gitUnstage(g.files)));
    else {
      acts.append(scmBtn('↶', '모두 되돌리기', () => gitDiscard(g.files)));
      acts.append(scmBtn('+', '모두 스테이지', () => gitStage(g.files)));
    }
    head.append(t, acts, count);
    scmLists.appendChild(head);
    for (const f of g.files) scmLists.appendChild(scmRow(f, g.id));
  }
  const hasStaged = groups[1].files.length > 0;
  el('scm-commit').title = hasStaged ? '스테이지된 변경을 커밋 (Ctrl+Enter)' : '모든 변경을 커밋 (Ctrl+Enter)';
}

function scmBtn(text: string, title: string, fn: () => void) {
  const b = document.createElement('button');
  b.textContent = text;
  b.title = title;
  b.onclick = (e) => {
    e.stopPropagation();
    fn();
  };
  return b;
}

function scmRow(f: GitFile, group: string) {
  const row = document.createElement('div');
  row.className = 'scm-file';
  const letter = group === 'conflict' ? '!' : group === 'staged' ? f.x : f.x === '?' ? 'U' : f.y;
  row.classList.add(letter === 'U' ? 'git-new' : letter === '!' ? 'git-U' : letter === 'A' ? 'git-A' : letter === 'D' ? 'git-D' : 'git-M');
  const icon = document.createElement('span');
  icon.className = 'file-icon ' + fileIconClass(baseName(f.path));
  const name = document.createElement('span');
  name.className = 'scm-name';
  name.textContent = baseName(f.path);
  const dir = document.createElement('span');
  dir.className = 'scm-dir';
  const rel = gitState.root ? relativeTo(gitState.root, dirName(f.path)) : '';
  dir.textContent = rel;
  const acts = document.createElement('span');
  acts.className = 'scm-actions';
  acts.append(scmBtn('📄', '파일 열기', () => openPath(f.path)));
  if (group === 'staged') acts.append(scmBtn('−', '스테이지 취소', () => gitUnstage([f])));
  else {
    if (group !== 'conflict') acts.append(scmBtn('↶', '변경 되돌리기', () => gitDiscard([f])));
    acts.append(scmBtn('+', group === 'conflict' ? '충돌 해결됨으로 스테이지' : '스테이지', () => gitStage([f])));
  }
  const st = document.createElement('span');
  st.className = 'git-letter';
  st.textContent = letter;
  st.title = letter === 'U' ? '새 파일 (추적 안 함)' : letter === '!' ? '충돌' : (GIT_LABEL[letter] ?? letter);
  row.append(icon, name, dir, acts, st);
  row.title = `${f.path}\n${st.title}${f.orig ? ` (원래: ${baseName(f.orig)})` : ''}`;
  row.onclick = () => openGitDiff(f, group === 'staged');
  row.oncontextmenu = (e) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      { label: '변경 내용 보기', action: () => openGitDiff(f, group === 'staged') },
      { label: '파일 열기', action: () => openPath(f.path) },
      '-',
      ...(group === 'staged'
        ? [{ label: '스테이지 취소', action: () => gitUnstage([f]) }]
        : [
            { label: '스테이지', action: () => gitStage([f]) },
            ...(group !== 'conflict' ? [{ label: '변경 되돌리기…', action: () => gitDiscard([f]) }] : []),
          ]),
      '-',
      { label: '탐색기에서 보기', action: () => ipc.reveal(f.path) },
    ]);
  };
  return row;
}

function relativeTo(root: string, p: string) {
  const r = pathKey(root);
  const k = pathKey(p);
  if (k === r) return '';
  return k.startsWith(r + '\\') ? p.slice(root.length + 1).replace(/\\/g, '/') : p;
}

// ---------- 작업 ----------

async function gitRun(op: string, args: Record<string, unknown> = {}, okMessage?: string) {
  if (!gitState.root && op !== 'init') return { ok: false };
  if (gitBusy) {
    toast('Git 작업이 진행 중입니다.');
    return { ok: false };
  }
  gitBusy = true;
  document.body.classList.add('git-busy');
  try {
    const r = await ipc.gitOp(gitState.root ?? rootFolder!, op, args);
    if (!r.ok && r.message !== 'NO_UPSTREAM') toast(r.message ?? 'Git 작업에 실패했습니다.', 'error', 7000);
    else if (r.ok && okMessage) toast(okMessage);
    return r;
  } finally {
    gitBusy = false;
    document.body.classList.remove('git-busy');
    await refreshGit();
  }
}

const gitStage = (files: GitFile[]) => gitRun('stage', { files: files.map((f) => f.path) });
const gitUnstage = (files: GitFile[]) => gitRun('unstage', { files: files.map((f) => f.path), noCommits: gitState.noCommits });

async function gitDiscard(files: GitFile[]) {
  const untracked = files.filter(isUntracked);
  const tracked = files.filter((f) => !isUntracked(f));
  const what = files.length === 1 ? `'${baseName(files[0].path)}'` : `파일 ${files.length}개`;
  const ok = await ipc.confirm(
    `${what}의 변경을 되돌릴까요?`,
    (untracked.length ? `새 파일 ${untracked.length}개는 삭제됩니다. ` : '') + '마지막 커밋 이후의 수정 내용이 사라지며, 되돌릴 수 없습니다.',
    '되돌리기',
  );
  if (!ok) return;
  await gitRun('discard', { files: tracked.map((f) => f.path), untracked: untracked.map((f) => f.path) });
}

async function gitCommit() {
  const message = scmMessage.value.trim();
  if (!message) {
    toast('커밋 메시지를 입력하세요.', 'error');
    scmMessage.focus();
    return;
  }
  const files = gitState.files ?? [];
  if (files.some(isConflict)) return toast('충돌 난 파일을 먼저 해결하고 스테이지하세요.', 'error');
  // 저장 안 한 탭이 있으면 알려 준다 (저장해야 커밋에 들어간다)
  const unsaved = tabs.filter((t) => t.path && isDirty(t) && rootFolder && pathKey(t.path).startsWith(pathKey(gitState.root ?? rootFolder)));
  if (unsaved.length) {
    const save = await ipc.confirm(
      `저장하지 않은 파일이 ${unsaved.length}개 있습니다. 저장하고 커밋할까요?`,
      unsaved.map((t) => t.name).join(', '),
      '모두 저장 후 커밋',
    );
    if (!save) return;
    for (const t of unsaved) await saveTab(t);
    await refreshGit();
  }
  const now = gitState.files ?? [];
  if (!now.length) return toast('커밋할 변경이 없습니다.');
  if (!now.some(isStaged)) {
    // VS Code 처럼: 스테이지된 게 없으면 전부 스테이지해서 커밋
    const r = await gitRun('stage', { files: now.map((f) => f.path) });
    if (!r.ok) return;
  }
  const r = await gitRun('commit', { message });
  if (r.ok) {
    scmMessage.value = '';
    toast('커밋했습니다.');
  }
}

async function gitPush() {
  if (!gitState.isRepo) return;
  toast('푸시하는 중…');
  let r = await gitRun('push');
  if (!r.ok && r.message === 'NO_UPSTREAM') r = await gitRun('push', { setUpstream: true });
  if (r.ok) toast('푸시했습니다.');
}

async function gitPull() {
  if (!gitState.isRepo) return;
  toast('풀 하는 중…');
  const r = await gitRun('pull');
  if (r.ok) toast(/Already up to date/i.test(r.output ?? '') ? '이미 최신입니다.' : '원격의 변경을 받았습니다.');
}

async function gitBranchMenu(x: number, y: number) {
  if (!gitState.isRepo) return;
  const r = await ipc.gitOp(gitState.root!, 'branches');
  const list = r.branches ?? [];
  const items: (MenuItem | '-')[] = [
    { label: '🧪 새 실험 시작 (브랜치 만들기)…', action: () => commands['exp-start']() },
    { label: '다른 브랜치를 여기에 합치기…', action: () => commands['merge-branch']() },
    '-',
  ];
  for (const b of list.filter((b) => !b.remote)) {
    items.push({ label: `${b.current ? '● ' : '　'}${b.name}`, action: () => !b.current && gitCheckout(b.name, false) });
  }
  const remotes = list.filter((b) => b.remote && !list.some((l) => !l.remote && b.name.endsWith('/' + l.name)));
  if (remotes.length) {
    items.push('-');
    for (const b of remotes) items.push({ label: `☁ ${b.name}`, action: () => gitCheckout(b.name, true) });
  }
  showContextMenu(x, y, items);
}

async function gitCheckout(name: string, remote: boolean) {
  if (tabs.some((t) => t.path && isDirty(t))) {
    if (!(await ipc.confirm('저장하지 않은 파일이 있습니다. 그래도 브랜치를 바꿀까요?', '저장하지 않은 내용은 편집기에 남아 있지만, 바뀐 브랜치의 파일 위에 덮어쓰게 될 수 있습니다.', '바꾸기'))) return;
  }
  const r = await gitRun('checkout', { name, remote }, `브랜치 '${remote ? name.replace(/^[^/]+\//, '') : name}' 로 바꿨습니다.`);
  if (r.ok) {
    refreshTree();
    reloadChangedTabs();
  }
}

async function gitCreateBranch() {
  const name = await gitAsk('새 브랜치 이름 (예: feature/login)');
  if (!name) return;
  if (!/^[^\s~^:?*\[\\]+$/.test(name) || name.startsWith('-')) return toast('브랜치 이름에 쓸 수 없는 글자가 있습니다.', 'error');
  await gitRun('create-branch', { name }, `브랜치 '${name}' 를 만들고 바꿨습니다.`);
}

/** 간단한 한 줄 입력 창 */
function gitAsk(placeholder: string): Promise<string | null> {
  return new Promise((resolve) => {
    const box = document.createElement('div');
    box.className = 'git-ask';
    const inp = document.createElement('input');
    inp.placeholder = placeholder;
    inp.spellcheck = false;
    box.appendChild(inp);
    document.body.appendChild(box);
    inp.focus();
    let done = false;
    const finish = (v: string | null) => {
      if (done) return;
      done = true;
      box.remove();
      resolve(v);
    };
    inp.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.isComposing) finish(inp.value.trim() || null);
      else if (e.key === 'Escape') finish(null);
    });
    inp.addEventListener('blur', () => finish(null));
  });
}

async function gitShowLog(x: number, y: number) {
  if (!gitState.isRepo || gitState.noCommits) return toast('아직 커밋이 없습니다.');
  const r = await ipc.gitOp(gitState.root!, 'log', { count: 20 });
  const items: (MenuItem | '-')[] = (r.commits ?? []).map((c) => ({
    label: `${c.hash}  ${c.subject}`,
    key: c.when,
    action: () => ipc.clipboardWrite(c.hash).then(() => toast(`커밋 번호 ${c.hash} 를 복사했습니다.`)),
  }));
  showContextMenu(x, y, items.length ? items : [{ label: '커밋 없음', action: () => {} }]);
}

// ---------- 비교(diff) 화면 ----------

const diffView = el('diff-view');
let diffEditor: monaco.editor.IStandaloneDiffEditor | null = null;
let diffTemp: monaco.editor.ITextModel[] = [];
let diffFile: string | null = null;
let diffInline = false;

async function openGitDiff(f: GitFile, staged: boolean) {
  const root = gitState.root!;
  // 왼쪽: 스테이지된 변경이면 HEAD, 아니면 스테이지(인덱스) 내용 (없으면 HEAD)
  let left: string | null;
  if (isUntracked(f) || (staged && f.x === 'A')) left = '';
  else if (staged) left = await ipc.gitShow(root, f.orig ?? f.path, 'HEAD');
  else left = (await ipc.gitShow(root, f.path, '')) ?? (await ipc.gitShow(root, f.path, 'HEAD'));
  left ??= '';

  // 오른쪽: 스테이지된 내용, 또는 편집기(열린 탭이면 그 내용, 아니면 디스크)
  const lang = langForPath(f.path);
  let right: monaco.editor.ITextModel;
  const deleted = staged ? f.x === 'D' : f.y === 'D';
  const open = tabs.find((t) => t.path && samePath(t.path, f.path) && t.kind !== 'image');
  closeGitDiff();
  if (staged || deleted) {
    const text = deleted ? '' : ((await ipc.gitShow(root, f.path, '')) ?? '');
    right = monaco.editor.createModel(text, lang);
    diffTemp.push(right);
  } else if (open) {
    right = open.model; // 열린 탭과 같은 내용: 여기서 고치면 탭에도 반영
  } else {
    let text = '';
    try {
      text = await ipc.readFile(f.path);
    } catch {
      /* 읽을 수 없음 */
    }
    right = monaco.editor.createModel(text, lang);
    diffTemp.push(right);
  }
  const original = monaco.editor.createModel(left, lang);
  diffTemp.push(original);

  diffView.hidden = false;
  if (!diffEditor) {
    diffEditor = monaco.editor.createDiffEditor(el('diff-editor'), {
      automaticLayout: true,
      readOnly: false,
      originalEditable: false,
      renderSideBySide: !diffInline,
      fontFamily: EDITOR_OPTIONS.fontFamily,
      fontSize: settings.fontSize,
      ignoreTrimWhitespace: false,
      renderOverviewRuler: true,
    });
  }
  const editable = !staged && !deleted && !!open;
  diffEditor.updateOptions({ readOnly: !editable });
  diffEditor.setModel({ original, modified: right });
  diffFile = f.path;
  const kind = staged ? '마지막 커밋 ↔ 스테이지' : isUntracked(f) ? '새 파일' : deleted ? '삭제됨' : '스테이지 ↔ 작업 중';
  el('diff-title').textContent = `${baseName(f.path)}  (${kind})${editable ? '' : ' · 읽기 전용'}`;
  el('diff-title').title = f.path;
  setTimeout(() => {
    diffEditor?.getModifiedEditor().focus();
    diffEditor?.revealFirstDiff?.();
  }, 50);
}

function closeGitDiff() {
  if (diffEditor) diffEditor.setModel(null);
  el('diff-apply').hidden = true;
  for (const m of diffTemp) m.dispose();
  diffTemp = [];
  diffView.hidden = true;
  diffFile = null;
}

el('diff-close').onclick = () => {
  closeGitDiff();
  editor.focus();
};
el('diff-open').onclick = () => {
  const p = diffFile;
  closeGitDiff();
  if (p) openPath(p);
};
el('diff-inline').onclick = () => {
  diffInline = !diffInline;
  diffEditor?.updateOptions({ renderSideBySide: !diffInline });
};
el('diff-next').onclick = () => diffEditor?.goToDiff('next');
el('diff-prev').onclick = () => diffEditor?.goToDiff('previous');
diffView.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    e.stopPropagation();
    el('diff-close').click();
  } else if (e.key === 'F7') {
    e.preventDefault();
    diffEditor?.goToDiff(e.shiftKey ? 'previous' : 'next');
  }
});

// ---------- 연결 ----------

el('scm-commit').onclick = gitCommit;
scmMessage.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.ctrlKey) {
    e.preventDefault();
    gitCommit();
  }
});
el('scm-push').onclick = gitPush;
el('scm-pull').onclick = gitPull;
el('scm-refresh').onclick = () => refreshGit();
el('scm-more').onclick = (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showContextMenu(r.left, r.bottom + 2, [
    { label: '풀 (Pull)', action: gitPull },
    { label: '푸시 (Push)', action: gitPush },
    { label: '가져오기 (Fetch)', action: () => gitRun('fetch', {}, '원격 정보를 가져왔습니다.') },
    '-',
    { label: '브랜치 바꾸기…', action: () => gitBranchMenu(r.left, r.bottom + 2) },
    { label: '🧪 새 실험 시작…', action: () => commands['exp-start']() },
    { label: '다른 브랜치를 여기에 합치기…', action: () => commands['merge-branch']() },
    '-',
    { label: '최근 커밋 보기', action: () => gitShowLog(r.left, r.bottom + 2) },
    { label: '모든 변경 스테이지', action: () => gitStage((gitState.files ?? []).filter(isChanged)) },
    { label: '모든 스테이지 취소', action: () => gitUnstage((gitState.files ?? []).filter(isStaged)) },
  ]);
};
scmBranchBtn.onclick = (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  gitBranchMenu(r.left, r.bottom + 2);
};
statusBranch.onclick = (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  gitBranchMenu(r.left, r.top - 8);
};

// 파일이 바뀌거나, 창으로 돌아오거나, 소스 제어 화면을 열면 상태를 다시 읽는다
let gitFsTimer = 0;
ipc.onFsChanged(() => {
  clearTimeout(gitFsTimer);
  gitFsTimer = window.setTimeout(refreshGit, 300);
});
window.addEventListener('focus', () => refreshGit());
viewChanged.event((v) => v === 'scm' && refreshGit());
// 터미널에서 커밋한 경우 등 (.git 안만 바뀌는 경우) 를 위해 가끔 다시 읽는다
setInterval(() => {
  if (document.hasFocus() && rootFolder) refreshGit();
}, 8000);
/** 폴더를 열거나 닫으면 (explorer.ts 가 부른다) */
function gitOnFolderChanged() {
  closeGitDiff();
  refreshGit();
}

Object.assign(commands, {
  'show-scm': () => showView('scm'),
  'git-commit': gitCommit,
  'git-push': gitPush,
  'git-pull': gitPull,
  'git-branch': () => gitBranchMenu(window.innerWidth / 2 - 120, 80),
  'git-new-branch': gitCreateBranch,
  'git-refresh': () => refreshGit(),
});

refreshGit();
