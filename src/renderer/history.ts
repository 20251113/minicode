// 기록 화면: 파일 자동 기록(저장할 때마다) + Git 커밋을 한 줄 타임라인으로 보여 주고,
// 눌러서 "그때 ↔ 지금" 을 비교하고, 안전하게 되돌린다. 실제 기록 저장/읽기는 main/history.ts.

const histList = el('hist-list');
const histTarget = el('hist-target');
type HistScope = 'file' | 'project';
const HIST_SCOPE_KEY = 'mini-code.historyScope';
let histScope: HistScope = localStorage.getItem(HIST_SCOPE_KEY) === 'project' ? 'project' : 'file';
/** 프로젝트 보기에서 펼친 커밋 */
const histOpen = new Set<string>();
let histSeq = 0;

type HistItem = { kind: 'local'; time: number; entry: LocalEntry } | { kind: 'commit'; time: number; commit: HistCommit };

const histVisible = () => !el('view-history').hidden && !isSidebarHidden();
const histActiveFile = () => {
  const t = tabs.find((x) => x.id === activeId);
  return t && t.path && t.kind !== 'image' ? t.path : null;
};
const histInRepo = (p: string) => !!gitState.isRepo && !!gitState.root && pathKey(p).startsWith(pathKey(gitState.root) + '\\');
const langOfPath = (p: string) => langForPath(p);

// ---------- 시간 표시 ----------

const DAY = 86400_000;
function histDayLabel(t: number) {
  const d = new Date(t);
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const start = new Date(d);
  start.setHours(0, 0, 0, 0);
  const diff = Math.round((today.getTime() - start.getTime()) / DAY);
  if (diff === 0) return '오늘';
  if (diff === 1) return '어제';
  const w = '일월화수목금토'[d.getDay()];
  return d.getFullYear() === today.getFullYear() ? `${d.getMonth() + 1}월 ${d.getDate()}일 (${w})` : `${d.getFullYear()}년 ${d.getMonth() + 1}월 ${d.getDate()}일`;
}
function histClock(t: number) {
  const d = new Date(t);
  const h = d.getHours();
  return `${h < 12 ? '오전' : '오후'} ${h % 12 || 12}:${String(d.getMinutes()).padStart(2, '0')}`;
}
function histAgo(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < DAY / 1000) return `${Math.floor(s / 3600)}시간 전`;
  return `${Math.floor(s / 86400)}일 전`;
}
const histSize = (n: number) => (n < 1024 ? `${n} B` : `${(n / 1024).toFixed(n < 10240 ? 1 : 0)} KB`);

const LOCAL_LABEL: Record<LocalEntry['source'], string> = {
  save: '저장',
  original: '처음 내용 (기록 시작 전)',
  restore: '되돌리기 직전 상태',
};

// ---------- 그리기 ----------

function histEmpty(text: string, btn?: { label: string; fn: () => void }) {
  const box = document.createElement('div');
  box.className = 'hist-empty';
  const p = document.createElement('p');
  p.textContent = text;
  box.appendChild(p);
  if (btn) {
    const b = document.createElement('button');
    b.textContent = btn.label;
    b.onclick = btn.fn;
    box.appendChild(b);
  }
  histList.appendChild(box);
}

function histDay(label: string) {
  const h = document.createElement('div');
  h.className = 'hist-day';
  h.textContent = label;
  histList.appendChild(h);
}

function histRow(opts: {
  dot: 'commit' | 'local' | 'now';
  title: string;
  sub: string;
  stat?: { added: number; removed: number };
  tip?: string;
  onClick?: () => void;
  onMenu?: (x: number, y: number) => void;
  actions?: { label: string; title: string; fn: () => void }[];
}) {
  const row = document.createElement('div');
  row.className = `hist-row ${opts.dot}`;
  row.tabIndex = 0;
  if (opts.tip) row.title = opts.tip;
  const dot = document.createElement('span');
  dot.className = 'hist-dot';
  const body = document.createElement('div');
  body.className = 'hist-body';
  const title = document.createElement('div');
  title.className = 'hist-title';
  title.textContent = opts.title;
  const sub = document.createElement('div');
  sub.className = 'hist-sub';
  sub.textContent = opts.sub;
  if (opts.stat && (opts.stat.added || opts.stat.removed)) {
    const a = document.createElement('span');
    a.className = 'hist-add';
    a.textContent = ` +${opts.stat.added}`;
    const r = document.createElement('span');
    r.className = 'hist-del';
    r.textContent = ` −${opts.stat.removed}`;
    sub.append(a, r);
  }
  body.append(title, sub);
  row.append(dot, body);
  if (opts.actions?.length) {
    const acts = document.createElement('div');
    acts.className = 'hist-acts';
    for (const a of opts.actions) {
      const b = document.createElement('button');
      b.textContent = a.label;
      b.title = a.title;
      b.onclick = (e) => {
        e.stopPropagation();
        a.fn();
      };
      acts.appendChild(b);
    }
    row.appendChild(acts);
  }
  if (opts.onClick) {
    row.onclick = opts.onClick;
    row.onkeydown = (e) => e.key === 'Enter' && opts.onClick!();
  }
  if (opts.onMenu) {
    row.oncontextmenu = (e) => {
      e.preventDefault();
      opts.onMenu!(e.clientX, e.clientY);
    };
  }
  histList.appendChild(row);
  return row;
}

function histSetScope(s: HistScope) {
  histScope = s;
  localStorage.setItem(HIST_SCOPE_KEY, s);
  document.querySelectorAll<HTMLElement>('#hist-scope button').forEach((b) => b.classList.toggle('on', b.dataset.scope === s));
  histRefresh();
}

async function histRefresh() {
  if (!histVisible()) return;
  const seq = ++histSeq;
  document.querySelectorAll<HTMLElement>('#hist-scope button').forEach((b) => b.classList.toggle('on', b.dataset.scope === histScope));
  if (histScope === 'file') await histRenderFile(seq);
  else await histRenderProject(seq);
}

// ---------- 이 파일 ----------

async function histRenderFile(seq: number) {
  const file = histActiveFile();
  if (!file) {
    histTarget.textContent = '';
    histList.replaceChildren();
    histEmpty('파일을 열면 그 파일의 기록이 여기에 보입니다.\n저장할 때마다 자동으로 기록이 남습니다.');
    return;
  }
  const inRepo = histInRepo(file);
  const [local, log] = await Promise.all([
    ipc.histLocal(file),
    inRepo && !gitState.noCommits ? ipc.histLog(gitState.root!, file, 100) : Promise.resolve({ ok: true, commits: [] as HistCommit[] }),
  ]);
  if (seq !== histSeq) return;

  histTarget.textContent = baseName(file);
  histTarget.title = file;
  histList.replaceChildren();

  const items: HistItem[] = [
    ...local.map((entry): HistItem => ({ kind: 'local', time: entry.time, entry })),
    ...(log.commits ?? []).map((commit): HistItem => ({ kind: 'commit', time: commit.time, commit })),
  ].sort((a, b) => b.time - a.time);

  const tab = tabs.find((t) => t.path && samePath(t.path, file));
  histRow({
    dot: 'now',
    title: tab && isDirty(tab) ? '지금 (저장 안 한 변경 있음)' : '지금',
    sub: '편집기에 보이는 내용',
  });

  if (!items.length) {
    histEmpty(
      inRepo
        ? '아직 기록이 없습니다. 파일을 저장하면 자동 기록이, 커밋하면 저장 지점이 생깁니다.'
        : '아직 기록이 없습니다. 파일을 저장하면 그때마다 자동으로 기록이 남습니다.',
    );
  }

  let day = '';
  for (const it of items) {
    const d = histDayLabel(it.time);
    if (d !== day) histDay((day = d));
    if (it.kind === 'local') {
      const e = it.entry;
      histRow({
        dot: 'local',
        title: LOCAL_LABEL[e.source],
        sub: `${histClock(e.time)} · ${histAgo(e.time)} · ${histSize(e.size)}`,
        tip: '자동 기록 — 눌러서 지금과 비교',
        onClick: () => histCompareLocal(file, e),
        onMenu: (x, y) =>
          showContextMenu(x, y, [
            { label: '지금과 비교', action: () => histCompareLocal(file, e) },
            { label: '이 버전으로 되돌리기', action: () => histRestoreLocal(file, e) },
            { label: 'AI로 무엇이 바뀌었는지 설명 ✨', action: () => histExplainLocal(file, e) },
          ]),
        actions: [
          { label: '↺', title: '이 버전으로 되돌리기', fn: () => histRestoreLocal(file, e) },
          { label: '✨', title: 'AI로 무엇이 바뀌었는지 설명', fn: () => histExplainLocal(file, e) },
        ],
      });
    } else {
      const c = it.commit;
      histRow({
        dot: 'commit',
        title: c.subject || '(메시지 없음)',
        sub: `${histClock(c.time)} · ${c.author}`,
        tip: `저장 지점(커밋) ${c.short}${c.body ? `\n\n${c.body}` : ''}\n\n눌러서 지금과 비교`,
        onClick: () => histCompareCommit(file, c),
        onMenu: (x, y) =>
          showContextMenu(x, y, [
            { label: '지금과 비교', action: () => histCompareCommit(file, c) },
            { label: '이 커밋에서 바뀐 내용 보기', action: () => histShowCommitFile(c, { path: file, status: 'M', added: 0, removed: 0 }) },
            { label: '이 버전으로 되돌리기', action: () => histRestoreCommitFile(file, c) },
            '-',
            { label: 'AI로 이 커밋 설명 ✨', action: () => histExplainCommit(c) },
            { label: '커밋 번호 복사', action: () => ipc.clipboardWrite(c.hash).then(() => toast(`커밋 번호 ${c.short} 를 복사했습니다.`)) },
          ]),
        actions: [
          { label: '↺', title: '이 파일을 이 버전으로 되돌리기', fn: () => histRestoreCommitFile(file, c) },
          { label: '✨', title: 'AI로 이 커밋 설명', fn: () => histExplainCommit(c) },
        ],
      });
    }
  }
  if (!inRepo && local.length) {
    const tip = document.createElement('div');
    tip.className = 'hist-tip';
    tip.textContent = '💡 자동 기록은 이 컴퓨터에만 30일 동안 남습니다. 오래 보관하려면 소스 제어에서 커밋(저장 지점)을 만드세요.';
    histList.appendChild(tip);
  }
}

// ---------- 프로젝트 전체 ----------

async function histRenderProject(seq: number) {
  histList.replaceChildren();
  if (!rootFolder) {
    histTarget.textContent = '';
    histEmpty('폴더를 열면 프로젝트의 저장 지점(커밋) 기록이 보입니다.', { label: '폴더 열기', fn: () => commands['open-folder']?.() });
    return;
  }
  histTarget.textContent = baseName(rootFolder);
  histTarget.title = rootFolder;
  if (!gitState.isRepo) {
    histEmpty(
      '이 폴더는 아직 Git 을 쓰지 않습니다.\n\nGit 을 켜면 원하는 순간을 "저장 지점(커밋)" 으로 남기고, 언제든 프로젝트 전체를 그 시점으로 되돌릴 수 있습니다.\n\n(파일마다 저장할 때 남는 자동 기록은 "이 파일" 에서 볼 수 있습니다.)',
      { label: 'Git 시작하기', fn: () => gitRun('init', {}, 'Git 을 시작했습니다. 이제 커밋으로 저장 지점을 만들 수 있습니다.') },
    );
    return;
  }
  const changed = gitState.files?.length ?? 0;
  if (gitState.noCommits) {
    histEmpty(
      `아직 저장 지점(커밋)이 없습니다.${changed ? `\n바뀐 파일 ${changed}개가 커밋을 기다리고 있습니다.` : ''}\n\n소스 제어에서 메시지를 쓰고 ✓ 커밋을 누르면 첫 저장 지점이 생깁니다.`,
      { label: '소스 제어 열기', fn: () => showView('scm') },
    );
    return;
  }
  const log = await ipc.histLog(gitState.root!, null, 200);
  if (seq !== histSeq) return;
  histList.replaceChildren();
  if (!log.ok) return histEmpty(log.message ?? '기록을 읽지 못했습니다.');

  histRow({
    dot: 'now',
    title: changed ? `지금 · 커밋 안 한 변경 ${changed}개` : '지금 · 마지막 커밋과 같음',
    sub: changed ? '눌러서 소스 제어에서 보기' : `브랜치 ${gitState.branch ?? ''}`,
    onClick: changed ? () => showView('scm') : undefined,
  });

  let day = '';
  for (const c of log.commits ?? []) {
    const d = histDayLabel(c.time);
    if (d !== day) histDay((day = d));
    const row = histRow({
      dot: 'commit',
      title: c.subject || '(메시지 없음)',
      sub: `${histClock(c.time)} · 파일 ${c.files}개`,
      stat: c,
      tip: `${c.short} · ${c.author}${c.body ? `\n\n${c.body}` : ''}`,
      onClick: () => {
        if (histOpen.has(c.hash)) histOpen.delete(c.hash);
        else histOpen.add(c.hash);
        histRefresh();
      },
      onMenu: (x, y) =>
        showContextMenu(x, y, [
          { label: '프로젝트를 이 시점으로 되돌리기...', action: () => histRestoreProject(c) },
          { label: 'AI로 이 커밋 설명 ✨', action: () => histExplainCommit(c) },
          '-',
          { label: '커밋 번호 복사', action: () => ipc.clipboardWrite(c.hash).then(() => toast(`커밋 번호 ${c.short} 를 복사했습니다.`)) },
        ]),
    });
    row.classList.toggle('open', histOpen.has(c.hash));
    if (histOpen.has(c.hash)) await histRenderCommitFiles(c, seq);
    if (seq !== histSeq) return;
  }
}

async function histRenderCommitFiles(c: HistCommit, seq: number) {
  const box = document.createElement('div');
  box.className = 'hist-files';
  histList.appendChild(box);
  const r = await ipc.histFiles(gitState.root!, c.hash);
  if (seq !== histSeq) return;
  const STATUS: Record<string, string> = { A: '새 파일', D: '삭제', M: '수정', R: '이름 바꿈', C: '복사' };
  for (const f of r.files ?? []) {
    const row = document.createElement('div');
    row.className = `hist-file st-${f.status}`;
    row.title = `${STATUS[f.status] ?? f.status}: ${relativeTo(gitState.root!, f.path)}${f.orig ? `\n(원래 ${relativeTo(gitState.root!, f.orig)})` : ''}`;
    const st = document.createElement('span');
    st.className = 'hist-st';
    st.textContent = f.status;
    const name = document.createElement('span');
    name.className = 'hist-fname';
    name.textContent = baseName(f.path);
    const dir = document.createElement('span');
    dir.className = 'hist-fdir';
    const relDir = relativeTo(gitState.root!, dirName(f.path));
    dir.textContent = relDir === '.' || relDir === '' ? '' : relDir;
    const stat = document.createElement('span');
    stat.className = 'hist-fstat';
    stat.innerHTML = '';
    if (f.added || f.removed) {
      const a = document.createElement('span');
      a.className = 'hist-add';
      a.textContent = `+${f.added}`;
      const d = document.createElement('span');
      d.className = 'hist-del';
      d.textContent = ` −${f.removed}`;
      stat.append(a, d);
    }
    row.append(st, name, dir, stat);
    row.onclick = () => histShowCommitFile(c, f);
    box.appendChild(row);
  }
  if (!r.ok) {
    const p = document.createElement('div');
    p.className = 'hist-tip';
    p.textContent = r.message ?? '바뀐 파일을 읽지 못했습니다.';
    box.appendChild(p);
  }
  const acts = document.createElement('div');
  acts.className = 'hist-commit-acts';
  const mk = (label: string, title: string, fn: () => void, primary = false) => {
    const b = document.createElement('button');
    b.textContent = label;
    b.title = title;
    if (primary) b.className = 'primary';
    b.onclick = fn;
    acts.appendChild(b);
  };
  mk('AI로 설명 ✨', '이 커밋에서 무엇을 바꿨는지 AI 가 쉽게 설명', () => histExplainCommit(c));
  mk('이 시점으로 되돌리기', '프로젝트 전체를 이 커밋의 상태로 (기록은 지워지지 않음)', () => histRestoreProject(c));
  box.appendChild(acts);
}

// ---------- 비교 화면 (git.ts 의 비교 화면을 같이 쓴다) ----------

function histOpenCompare(path: string, title: string, left: string, right: monaco.editor.ITextModel | string, editable: boolean) {
  closeGitDiff();
  const lang = langOfPath(path);
  const original = monaco.editor.createModel(left, lang);
  diffTemp.push(original);
  let modified: monaco.editor.ITextModel;
  if (typeof right === 'string') {
    modified = monaco.editor.createModel(right, lang);
    diffTemp.push(modified);
  } else modified = right;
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
  diffEditor.updateOptions({ readOnly: !editable });
  diffEditor.setModel({ original, modified });
  diffFile = path;
  el('diff-title').textContent = `${baseName(path)}  (${title})${editable ? '' : ' · 읽기 전용'}`;
  el('diff-title').title = path;
  setTimeout(() => diffEditor?.revealFirstDiff?.(), 50);
}

/** 파일을 열고 그 탭(모델)을 돌려준다 */
async function histTabFor(file: string): Promise<Tab | null> {
  let t = tabs.find((x) => x.path && samePath(x.path, file) && x.kind !== 'image');
  if (!t) {
    try {
      await openPath(file, false);
    } catch {
      /* 아래에서 처리 */
    }
    t = tabs.find((x) => x.path && samePath(x.path, file) && x.kind !== 'image');
  }
  return t ?? null;
}

async function histLocalText(file: string, e: LocalEntry) {
  const text = await ipc.histLocalRead(file, e.id);
  if (text === null) toast('이 기록을 읽지 못했습니다. (지워졌을 수 있습니다)', 'error');
  return text;
}

async function histCommitText(file: string, c: HistCommit) {
  const text = await ipc.gitShow(gitState.root!, file, c.hash);
  if (text === null) toast('그 커밋에는 이 파일이 없습니다. (이름이 바뀌었거나 나중에 만든 파일)', 'error');
  return text;
}

async function histCompareLocal(file: string, e: LocalEntry) {
  const text = await histLocalText(file, e);
  if (text === null) return;
  const t = await histTabFor(file);
  histOpenCompare(file, `${histDayLabel(e.time)} ${histClock(e.time)} 기록 ↔ 지금`, text, t ? t.model : ((await ipc.readFile(file).catch(() => '')) as string), !!t);
}

async function histCompareCommit(file: string, c: HistCommit) {
  const text = await histCommitText(file, c);
  if (text === null) return;
  const t = await histTabFor(file);
  histOpenCompare(file, `커밋 '${c.subject}' ↔ 지금`, text, t ? t.model : ((await ipc.readFile(file).catch(() => '')) as string), !!t);
}

/** 커밋 하나에서 이 파일이 어떻게 바뀌었는지 (바로 앞 커밋 ↔ 이 커밋) */
async function histShowCommitFile(c: HistCommit, f: HistFile) {
  const root = gitState.root!;
  const before = f.status === 'A' ? '' : ((await ipc.gitShow(root, f.orig ?? f.path, `${c.hash}^`)) ?? '');
  const after = f.status === 'D' ? '' : ((await ipc.gitShow(root, f.path, c.hash)) ?? '');
  histOpenCompare(f.path, `커밋 '${c.subject}' 에서 바뀐 내용`, before, after, false);
}

// ---------- 되돌리기 ----------

/** 편집기 내용을 바꾼다: Ctrl+Z 로 취소할 수 있고, 저장은 사용자가 한다 */
async function histApplyText(file: string, text: string, what: string) {
  const t = await histTabFor(file);
  if (!t) return toast('파일을 열지 못했습니다.', 'error');
  const cur = t.model.getValue();
  if (cur === text) return toast('지금 내용과 같습니다.');
  await ipc.histSnapshot(file, cur); // 되돌리기 직전 상태도 기록에 남긴다
  t.model.pushStackElement();
  t.model.pushEditOperations([], [{ range: t.model.getFullModelRange(), text }], () => null);
  t.model.pushStackElement();
  activate(t.id, true);
  toast(`${what} 되돌렸습니다. 저장(Ctrl+S)하면 반영되고, Ctrl+Z 로 취소할 수 있습니다.`, 'info', 6000);
  histRefresh();
}

async function histRestoreLocal(file: string, e: LocalEntry) {
  const text = await histLocalText(file, e);
  if (text !== null) await histApplyText(file, text, `${histDayLabel(e.time)} ${histClock(e.time)} 기록으로`);
}

async function histRestoreCommitFile(file: string, c: HistCommit) {
  const text = await histCommitText(file, c);
  if (text !== null) await histApplyText(file, text, `커밋 '${c.subject}' 버전으로`);
}

async function histRestoreProject(c: HistCommit) {
  const root = gitState.root;
  if (!root) return;
  const ok = await ipc.confirm(
    `프로젝트 전체를 '${c.subject}' 시점으로 되돌릴까요?`,
    [
      `${histDayLabel(c.time)} ${histClock(c.time)} 에 만든 저장 지점입니다.`,
      '',
      '• 기록은 지워지지 않습니다. 그 시점 상태로 "새 커밋" 을 하나 만듭니다.',
      '• 커밋 안 한 변경이 있으면 먼저 "되돌리기 전 자동 저장" 커밋으로 남깁니다.',
      '• 그래서 이 되돌리기도 언제든 다시 되돌릴 수 있습니다.',
      '• 커밋한 적 없는 새 파일(추적 안 함)은 그대로 둡니다.',
    ].join('\n'),
    '이 시점으로 되돌리기',
  );
  if (!ok) return;
  const unsaved = tabs.filter((t) => t.path && isDirty(t) && pathKey(t.path).startsWith(pathKey(root)));
  if (unsaved.length) {
    const save = await ipc.confirm(
      `저장하지 않은 파일이 ${unsaved.length}개 있습니다. 저장하고 되돌릴까요?`,
      unsaved.map((t) => t.name).join(', '),
      '모두 저장 후 되돌리기',
    );
    if (!save) return;
    for (const t of unsaved) if (!(await saveTab(t))) return;
  }
  document.body.classList.add('git-busy');
  let r;
  try {
    r = await ipc.histRestoreProject(root, c.hash, c.subject);
  } finally {
    document.body.classList.remove('git-busy');
  }
  await refreshGit();
  await reloadChangedTabs();
  if (!r.ok) return toast(r.message ?? '되돌리지 못했습니다.', 'error', 8000);
  if (r.nothing) return toast('이미 그 시점과 같은 상태입니다.');
  toast(`'${c.subject}' 시점으로 되돌렸습니다. (파일 ${r.files?.length ?? 0}개)`, 'info', 6000);
  histRefresh();
}

// ---------- AI ----------

const FENCE = '```';

async function histExplainCommit(c: HistCommit) {
  const r = await ipc.histPatch(gitState.root!, c.hash);
  if (!r.ok || !r.text) return toast(r.message ?? '변경 내용을 읽지 못했습니다.', 'error');
  aiAskPlain(
    `다음은 Git 커밋 '${c.subject}' (${histDayLabel(c.time)} ${histClock(c.time)}) 에서 바뀐 내용이야.\n\n${FENCE}diff\n${r.text}\n${FENCE}\n\n` +
      '이 커밋에서 무엇을 왜 바꾼 것 같은지 초보자도 알 수 있게 쉽게 요약해 줘. 파일별로 짧게, 혹시 실수나 버그가 보이면 같이 알려 줘.',
  );
}

async function histExplainLocal(file: string, e: LocalEntry) {
  const old = await histLocalText(file, e);
  if (old === null) return;
  const t = await histTabFor(file);
  const cur = t ? t.model.getValue() : ((await ipc.readFile(file).catch(() => '')) as string);
  if (old === cur) return toast('지금 내용과 같습니다.');
  const when = `${histDayLabel(e.time)} ${histClock(e.time)}`;
  const diff = await ipc.histDiffText(old, cur, baseName(file));
  const body = diff
    ? `${FENCE}diff\n${diff}\n${FENCE}`
    : `[그때]\n${FENCE}\n${old.slice(0, 12000)}\n${FENCE}\n\n[지금]\n${FENCE}\n${cur.slice(0, 12000)}\n${FENCE}`;
  aiAskPlain(
    `${baseName(file)} 파일의 ${when} 기록과 지금 내용의 차이야. (- 는 그때, + 는 지금)\n\n${body}\n\n` +
      '그 뒤로 무엇이 바뀌었는지 초보자도 알 수 있게 쉽게 설명해 줘. 바뀐 부분 때문에 생길 수 있는 문제가 보이면 같이 알려 줘.',
  );
}

/** 소스 제어의 ✨ 버튼: 바뀐 내용으로 커밋 메시지 만들기 */
async function histSuggestCommitMessage(btn: HTMLButtonElement) {
  const root = gitState.root;
  if (!root) return;
  const p = await ipc.histPending(root);
  if (!p.ok || !p.text?.trim()) return toast('커밋할 변경이 없습니다.');
  btn.disabled = true;
  const prev = scmMessage.placeholder;
  scmMessage.placeholder = 'AI 가 커밋 메시지를 쓰는 중…';
  try {
    const msg = await aiOneShot(
      `다음 변경 내용에 어울리는 Git 커밋 메시지를 한국어로 써 줘.\n\n${FENCE}diff\n${p.text}\n${FENCE}`,
      [
        '너는 Git 커밋 메시지를 쓰는 도우미다.',
        '규칙: 첫 줄은 무엇을 했는지 50자 안쪽의 한국어 한 문장(마침표 없이). 변경이 여러 가지면 빈 줄 다음에 "- " 로 시작하는 짧은 줄 2~4개를 덧붙인다.',
        '커밋 메시지 본문만 출력한다. 따옴표, 코드 블록, 설명, 인사말은 쓰지 않는다.',
      ].join('\n'),
    );
    const clean = msg.replace(/^```\w*\n?|\n?```$/g, '').trim();
    if (!clean) throw new Error('빈 답이 왔습니다.');
    scmMessage.value = clean;
    scmMessage.dispatchEvent(new Event('input'));
    scmMessage.focus();
  } catch (err) {
    toast(`커밋 메시지를 만들지 못했습니다: ${(err as Error).message}`, 'error', 8000);
  } finally {
    btn.disabled = false;
    scmMessage.placeholder = prev;
  }
}

// ---------- 연결 ----------

(() => {
  const btn = document.createElement('button');
  btn.id = 'scm-ai-msg';
  btn.textContent = '✨';
  btn.title = 'AI 로 커밋 메시지 쓰기';
  btn.onclick = () => histSuggestCommitMessage(btn);
  el('scm-commit-box').appendChild(btn);
})();

el('hist-refresh').onclick = () => histRefresh();
document.querySelectorAll<HTMLElement>('#hist-scope button').forEach((b) => (b.onclick = () => histSetScope(b.dataset.scope as HistScope)));

let histTimer: number | undefined;
const histSoon = (ms = 400) => {
  clearTimeout(histTimer);
  histTimer = window.setTimeout(histRefresh, ms);
};
viewChanged.event((v) => v === 'history' && histRefresh());
activeChanged.event(() => histScope === 'file' && histSoon(150));
// 저장하면 기록이 생긴다 (파일 변경 알림을 받아 새로 그림)
ipc.onFsChanged(() => histSoon(700));
eachEditor((ed) => ed.onDidChangeModelContent(() => histScope === 'file' && histVisible() && histSoon(1500)));
/** git.ts 의 renderGit 이 부른다 */
function histOnGitChanged() {
  if (histVisible()) histSoon(300);
}
// 시간 표시("3분 전") 갱신
setInterval(() => histVisible() && histRefresh(), 60_000);

Object.assign(commands, {
  'show-history': () => showView('history'),
  'file-history': () => {
    histSetScope('file');
    showView('history');
  },
  'project-history': () => {
    histSetScope('project');
    showView('history');
  },
});
