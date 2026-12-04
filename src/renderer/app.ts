// 앱 시작: 이전 세션 복원, 최근 폴더, 드래그 앤 드롭, 종료 처리, 메뉴 연결

interface Session {
  folder: string | null;
  files: string[];
  active: string | null;
  /** 오른쪽 그룹 (화면을 나눴을 때) */
  files2?: string[];
  active2?: string | null;
  focusGroup?: number;
  mdPreview?: boolean;
  expanded: string[];
  sidebarWidth: number;
  sidebarHidden: boolean;
  termHeight: number;
}

const SESSION_KEY = 'mini-code.session';
const RECENT_KEY = 'mini-code.recent';
let sessionFrozen = true; // 복원/종료 중에는 저장하지 않는다.
/** 연결 프로그램으로 파일만 열어 시작한 경우: 폴더를 열기 전까지는 지난 작업(세션)을 덮어쓰지 않는다 */
let sessionFileMode = false;

function saveSession() {
  if (sessionFrozen) return;
  if (sessionFileMode) {
    if (!rootFolder) return;
    sessionFileMode = false; // 폴더를 열었으면 이제부터는 평소처럼 저장
  }
  const s: Session = {
    folder: rootFolder,
    files: groupTabs(0).filter((t) => t.path).map((t) => t.path!),
    active: groupActiveTab(0)?.path ?? null,
    files2: groupTabs(1).filter((t) => t.path).map((t) => t.path!),
    active2: groupActiveTab(1)?.path ?? null,
    focusGroup: activeGroup,
    mdPreview: !el('md-preview').hidden,
    expanded: [...expanded],
    sidebarWidth: sidebar.offsetWidth || parseInt(sidebar.style.width) || 240,
    sidebarHidden: sidebar.classList.contains('hidden'),
    termHeight: termPanel.offsetHeight || parseInt(termPanel.style.height) || 260,
  };
  localStorage.setItem(SESSION_KEY, JSON.stringify(s));
}

function loadSession(): Partial<Session> {
  try {
    return JSON.parse(localStorage.getItem(SESSION_KEY) || '{}');
  } catch {
    return {};
  }
}

/** 사이드바 너비 등 화면 배치만 복원 */
function restoreLayout(s: Partial<Session>) {
  if (s.sidebarWidth) setSidebarWidth(s.sidebarWidth);
  if (s.sidebarHidden) commands['toggle-sidebar']();
  if (s.termHeight) termPanel.style.height = `${s.termHeight}px`;
}

/**
 * 연결 프로그램(더블클릭, "다음으로 열기")이나 명령줄로 받은 파일·폴더를 연다.
 * 시작할 때라면 이전 탭은 복원하지 않고, 파일이 지난번 폴더 안에 있으면 그 폴더만 탐색기에 연다.
 */
async function openLaunchPaths(list: { path: string; isDir: boolean }[], startup: boolean) {
  const folder = list.find((p) => p.isDir);
  const files = list.filter((p) => !p.isDir);
  if (folder) await openFolder(folder.path);
  else if (startup) {
    const last = loadSession().folder;
    const inLast = last && files.some((f) => pathKey(f.path).startsWith(pathKey(last) + '\\'));
    if (inLast && (await ipc.isDir(last))) await openFolder(last);
  }
  for (const f of files) await openPath(f.path);
}

async function restoreSession() {
  const s = loadSession();
  restoreLayout(s);

  if (s.folder && (await ipc.isDir(s.folder))) {
    await openFolder(s.folder);
    for (const k of s.expanded ?? []) expanded.add(k);
    await refreshTree();
  }
  for (const [g, files] of [[0, s.files], [1, s.files2]] as const) {
    for (const p of files ?? []) {
      if ((await ipc.isDir(p)) !== false) continue; // 사라진 파일은 건너뜀
      try {
        const other = findTabByPath(p);
        if (isImagePath(p)) imageTabFor(p, g);
        else if (other) createTab(p, '', g, other.model);
        else createTab(p, await ipc.readFile(p), g);
      } catch {
        /* 읽을 수 없으면 건너뜀 */
      }
    }
  }
  // 오른쪽 먼저 보여 주고, 마지막에 포커스할 그룹을 활성화
  const pick = (g: number, p?: string | null) => (p && findTabByPath(p, g)) || groupTabs(g)[groupTabs(g).length - 1];
  const order = s.focusGroup === 1 ? [0, 1] : [1, 0];
  for (const g of order) {
    const t = pick(g, g === 0 ? s.active : s.active2);
    if (t) activate(t.id);
  }
  if (s.mdPreview) {
    // 어느 쪽 그룹이든 보이는 마크다운 파일이 있으면 미리보기를 다시 연다.
    const md = [groupActiveTab(activeGroup), groupActiveTab(1 - activeGroup)].find(
      (t) => t && isPreviewable(t.model),
    );
    if (md) openMdPreview(md.model);
  }
}

// ---------- 최근 폴더 ----------

function getRecent(): string[] {
  try {
    return JSON.parse(localStorage.getItem(RECENT_KEY) || '[]');
  } catch {
    return [];
  }
}

function addRecentFolder(dir: string) {
  const list = [dir, ...getRecent().filter((d) => !samePath(d, dir))].slice(0, 8);
  localStorage.setItem(RECENT_KEY, JSON.stringify(list));
  renderRecent();
}

function renderRecent() {
  const box = el('recent');
  const list = getRecent();
  box.hidden = list.length === 0;
  const ul = box.querySelector('ul')!;
  ul.innerHTML = '';
  for (const dir of list) {
    const li = document.createElement('li');
    const a = document.createElement('a');
    a.textContent = baseName(dir);
    a.onclick = async () => {
      if (await ipc.isDir(dir)) openFolder(dir);
      else {
        alert(`폴더를 찾을 수 없습니다:\n${dir}`);
        localStorage.setItem(RECENT_KEY, JSON.stringify(getRecent().filter((d) => d !== dir)));
        renderRecent();
      }
    };
    const span = document.createElement('span');
    span.className = 'recent-path';
    span.textContent = dirName(dir);
    li.append(a, span);
    ul.appendChild(li);
  }
}

// ---------- 드래그 앤 드롭 ----------

document.addEventListener('dragover', (e) => e.preventDefault());
document.addEventListener('drop', async (e) => {
  e.preventDefault();
  for (const file of Array.from(e.dataTransfer?.files ?? [])) {
    const p = ipc.getPathForFile(file);
    if (!p) continue;
    const isDir = await ipc.isDir(p);
    if (isDir) await openFolder(p);
    else if (isDir === false) await openPath(p);
  }
});

// ---------- 창 닫기 ----------

ipc.onRequestClose(async () => {
  saveSession();
  sessionFrozen = true; // 닫으면서 탭이 사라져도 세션에는 남겨 둔다.
  for (const t of [...tabs]) {
    if (isDirty(t)) {
      activate(t.id);
      if (!(await closeTab(t.id))) {
        sessionFrozen = false;
        saveSession();
        return;
      }
    }
  }
  ipc.forceClose();
});

// ---------- 메뉴 / 버튼 연결 ----------

ipc.onMenu((cmd) => commands[cmd]?.());
// 이미 켜져 있을 때 다른 파일을 연결 프로그램으로 열면 이 창에 탭으로 연다
ipc.onOpenPaths((list) => openLaunchPaths(list, false));
document.querySelectorAll<HTMLElement>('[data-cmd]').forEach((b) => {
  b.addEventListener('click', () => commands[b.dataset.cmd!]?.());
});

(async () => {
  renderRecent();
  await extInit(); // 확장팩을 먼저 불러야 파일 언어가 바로 정해진다
  const launch = await ipc.launchPaths();
  if (launch.length) {
    // 파일을 "연결 프로그램"으로 열었으면 그 파일만 연다 (이전 탭은 복원하지 않음)
    restoreLayout(loadSession());
    await openLaunchPaths(launch, true);
    sessionFileMode = !rootFolder;
  } else await restoreSession();
  sessionFrozen = false;
  refresh();
})();
