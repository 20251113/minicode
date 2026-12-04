/// <reference path="../../node_modules/monaco-editor/monaco.d.ts" />
// 편집기 핵심: 편집기 그룹(화면 나누기), 탭, 모델, 저장, 상태 표시줄
// 스크립트 로드 순서는 static/index.html 의 appScripts 참고

interface Tab {
  id: number;
  path: string | null; // null 이면 저장 안 된 새 파일
  name: string;
  model: monaco.editor.ITextModel; // 같은 파일을 두 그룹에 열면 모델을 함께 쓴다
  viewState: monaco.editor.ICodeEditorViewState | null;
  savedVersion: number;
  group: number; // 0 = 왼쪽, 1 = 오른쪽
  /** 'image' 면 편집기 대신 그림을 보여 준다 (모델은 빈 자리표시) */
  kind?: 'image';
}

interface EditorGroup {
  index: number;
  root: HTMLElement;
  tabBar: HTMLElement;
  runBtn: HTMLElement;
  mdBtn: HTMLElement;
  editor: monaco.editor.IStandaloneCodeEditor;
  activeId: number | null;
}

const ipc = window.api;
const tabs: Tab[] = [];
let nextId = 1;
let untitledCount = 1;

const el = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const welcome = el('welcome');
const statusPos = el('status-pos');
const statusLang = el('status-lang');
const statusFile = el('status-file');

const EDITOR_OPTIONS: monaco.editor.IStandaloneEditorConstructionOptions = {
  model: null,
  theme: 'vs-dark',
  automaticLayout: true,
  fontSize: 14,
  fontFamily: "Consolas, 'D2Coding', 'Malgun Gothic', monospace",
  minimap: { enabled: true },
  smoothScrolling: true,
  cursorSmoothCaretAnimation: 'on',
  cursorBlinking: 'smooth',
  bracketPairColorization: { enabled: true },
  renderWhitespace: 'selection',
  'semanticHighlighting.enabled': true, // 언어 서버의 의미 기반 색칠 사용
  glyphMargin: true, // 중단점 표시 자리
  suggest: { showStatusBar: true, preview: true },
  quickSuggestions: { other: true, comments: false, strings: false },
};

const groups: EditorGroup[] = [0, 1].map((index) => {
  const root = el(`group-${index}`);
  return {
    index,
    root,
    tabBar: root.querySelector<HTMLElement>('.tabs')!,
    runBtn: root.querySelector<HTMLElement>('.run-btn')!,
    mdBtn: root.querySelector<HTMLElement>('.md-btn')!,
    editor: monaco.editor.create(root.querySelector<HTMLElement>('.editor-host')!, EDITOR_OPTIONS),
    activeId: null,
  };
});

/** 지금 포커스된 그룹 */
let activeGroup = 0;
/** 지금 포커스된 그룹의 편집기 (다른 파일들은 이것만 쓰면 된다) */
let editor = groups[0].editor;
/** 지금 포커스된 그룹의 활성 탭 id */
let activeId: number | null = null;
let splitOpen = false;

/** 모든 편집기에 같은 작업 (이벤트 연결, 옵션 변경 등) */
const eachEditor = (fn: (ed: monaco.editor.IStandaloneCodeEditor, g: EditorGroup) => void) =>
  groups.forEach((g) => fn(g.editor, g));

/** 활성 탭/그룹이 바뀌거나 탭 목록이 바뀌면 알림 (개요, 마크다운 미리보기가 사용) */
const activeChanged = new monaco.Emitter<void>();

// 다른 스크립트에서 채워 넣는 명령 목록 (메뉴, 버튼, 단축키가 공유)
const commands: Record<string, () => unknown> = {};

/** 저장 직전에 실행할 작업 (예: 저장할 때 서식 정리). settings.ts 가 등록한다. */
const beforeSaveHooks: ((t: Tab) => Promise<void>)[] = [];

/** 화면 오른쪽 아래에 잠깐 보이는 알림 */
function toast(text: string, kind: 'info' | 'error' = 'info', ms = 3500) {
  const box = document.createElement('div');
  box.className = `toast ${kind}`;
  box.textContent = text;
  document.body.appendChild(box);
  setTimeout(() => box.classList.add('hide'), ms);
  setTimeout(() => box.remove(), ms + 400);
}

// ---------- 유틸 ----------

const baseName = (p: string) => p.split(/[\\/]/).pop() || p;
const dirName = (p: string) => p.replace(/[\\/][^\\/]*$/, '');
const joinPath = (dir: string, name: string) => dir.replace(/[\\/]+$/, '') + '\\' + name;
const pathKey = (p: string) => p.replace(/\//g, '\\').replace(/\\+$/, '').toLowerCase();
const samePath = (a: string, b: string) => pathKey(a) === pathKey(b);
/** child 가 parent 자신이거나 그 안에 있는지 */
const isInside = (child: string, parent: string) =>
  samePath(child, parent) || pathKey(child).startsWith(pathKey(parent) + '\\');
const isDirty = (t: Tab) => t.model.getAlternativeVersionId() !== t.savedVersion;
const activeTab = () => tabs.find((t) => t.id === activeId) ?? null;
const groupTabs = (g: number) => tabs.filter((t) => t.group === g);
const groupActiveTab = (g: number) => tabs.find((t) => t.id === groups[g].activeId) ?? null;
/** 같은 모델을 쓰는 다른 탭이 있는지 (다른 그룹에 같은 파일) */
const hasTwin = (t: Tab) => tabs.some((o) => o !== t && o.model === t.model);

function newModel(content: string, path: string | null) {
  // 언어(문법 강조)는 확장팩 설정에 따라 정한다 (extensions.ts). 팩이 없는 언어면 일반 텍스트.
  const uri = path ? monaco.Uri.file(path) : undefined;
  if (uri) monaco.editor.getModel(uri)?.dispose(); // 혹시 남은 모델이 있으면 정리
  const model = monaco.editor.createModel(content, path && typeof langForPath === 'function' ? langForPath(path) : undefined, uri);
  model.onDidChangeContent(() => renderTabs());
  return model;
}

// ---------- 탭 ----------

/** 탭 만들기. model 을 주면 그 모델을 함께 쓴다 (다른 그룹에 같은 파일 열기). */
function createTab(path: string | null, content: string, group = activeGroup, model?: monaco.editor.ITextModel): Tab {
  const twin = model ? tabs.find((o) => o.model === model) : undefined;
  const m = model ?? newModel(content, path);
  const tab: Tab = {
    id: nextId++,
    path,
    name: twin?.name ?? (path ? baseName(path) : `Untitled-${untitledCount++}`),
    model: m,
    viewState: null,
    savedVersion: twin?.savedVersion ?? m.getAlternativeVersionId(),
    group,
  };
  if (group === 1) setSplit(true);
  tabs.push(tab);
  return tab;
}

/** 경로로 탭 찾기. group 을 주면 그 그룹에서만. */
const findTabByPath = (path: string, group?: number) =>
  tabs.find((t) => t.path && samePath(t.path, path) && (group === undefined || t.group === group));

/** 이 파일을 현재 그룹의 탭으로 (다른 그룹에 이미 있으면 모델을 함께 씀) */
function tabForPathInGroup(path: string, content: string | null, group = activeGroup): Tab | null {
  const inGroup = findTabByPath(path, group);
  if (inGroup) return inGroup;
  const other = findTabByPath(path);
  if (other) return createTab(path, '', group, other.model);
  return content === null ? null : createTab(path, content, group);
}

function openInTab(path: string, content: string) {
  activate(tabForPathInGroup(path, content)!.id);
}

async function openPath(path: string, focus = true) {
  if (isImagePath(path)) return activate(imageTabFor(path).id, focus);
  const existing = tabForPathInGroup(path, null);
  if (existing) return activate(existing.id, focus);
  try {
    const content = await ipc.readFile(path);
    activate(tabForPathInGroup(path, content)!.id, focus);
  } catch (err) {
    alert(`파일을 열 수 없습니다:\n${path}\n\n${err}`);
  }
}

/** 포커스된 그룹을 바꾼다 (편집기를 클릭하거나 탭을 누르면). */
function setActiveGroup(i: number) {
  activeGroup = i;
  editor = groups[i].editor;
  activeId = groups[i].activeId;
  groups.forEach((g) => g.root.classList.toggle('focused', g.index === i && splitOpen));
}

function activate(id: number, focus = true) {
  const t = tabs.find((x) => x.id === id);
  if (!t) return;
  const g = groups[t.group];
  const cur = groupActiveTab(t.group);
  if (cur && cur !== t) cur.viewState = g.editor.saveViewState();
  g.activeId = t.id;
  if (g.editor.getModel() !== t.model) {
    g.editor.setModel(t.model);
    if (t.viewState) g.editor.restoreViewState(t.viewState);
  }
  showImageView(g, t);
  setActiveGroup(t.group);
  if (focus) (t.kind === 'image' ? imageViews[g.index].root : g.editor).focus();
  refresh();
}

/** 확인 없이 탭을 제거한다. */
function removeTab(t: Tab) {
  const idx = tabs.indexOf(t);
  if (idx < 0) return;
  const g = groups[t.group];
  const siblings = groupTabs(t.group);
  const pos = siblings.indexOf(t);
  tabs.splice(idx, 1);

  if (g.activeId === t.id) {
    g.activeId = null;
    const next = siblings[pos + 1] ?? siblings[pos - 1];
    if (next) {
      const focusedBefore = activeGroup;
      activate(next.id, focusedBefore === t.group);
      if (focusedBefore !== t.group) setActiveGroup(focusedBefore); // 다른 그룹의 탭을 닫아도 포커스는 그대로
    } else {
      g.editor.setModel(null);
      if (activeGroup === t.group) activeId = null;
    }
  }
  if (!tabs.some((o) => o.model === t.model)) t.model.dispose();

  // 그룹이 비면 화면 나누기를 닫는다.
  if (splitOpen && groupTabs(t.group).length === 0) setSplit(false);
  else refresh();
}

async function closeTab(id: number): Promise<boolean> {
  const t = tabs.find((x) => x.id === id);
  if (!t) return true;
  // 다른 그룹에 같은 파일이 열려 있으면 내용이 남으므로 묻지 않는다.
  if (isDirty(t) && !hasTwin(t)) {
    const answer = await ipc.confirmUnsaved(t.name);
    if (answer === 'cancel') return false;
    if (answer === 'save' && !(await saveTab(t))) return false;
  }
  removeTab(t);
  return true;
}

/** 탭이 가리키는 파일 경로를 바꾼다 (다른 이름으로 저장, 이름 바꾸기). 수정 상태는 유지. */
function rebindTab(t: Tab, path: string) {
  if (t.path && samePath(t.path, path) && t.path === path) return; // 이미 바뀜 (같은 모델을 쓰는 탭)
  if (t.kind === 'image') {
    const old = t.model;
    const m = monaco.editor.createModel('', 'plaintext', imageUri(path));
    for (const o of tabs.filter((o) => o.model === old)) {
      o.model = m;
      o.path = path;
      o.name = baseName(path);
      o.savedVersion = m.getAlternativeVersionId();
    }
    groups.forEach((g) => {
      if (g.editor.getModel() === old) g.editor.setModel(m);
      const at = groupActiveTab(g.index);
      if (at) showImageView(g, at);
    });
    old.dispose();
    return;
  }
  const old = t.model;
  const wasDirty = isDirty(t);
  const sharing = tabs.filter((o) => o.model === old);
  const views = groups.filter((g) => g.editor.getModel() === old).map((g) => ({ g, vs: g.editor.saveViewState() }));
  const m = newModel(old.getValue(), path);
  for (const o of sharing) {
    o.model = m;
    o.path = path;
    o.name = baseName(path);
    o.savedVersion = wasDirty ? -1 : m.getAlternativeVersionId();
  }
  for (const { g, vs } of views) {
    g.editor.setModel(m);
    if (vs) g.editor.restoreViewState(vs);
  }
  old.dispose();
}

async function saveTab(t: Tab, saveAs = false, quiet = false): Promise<boolean> {
  if (t.kind === 'image') return true; // 그림은 고칠 수 없으니 저장할 것도 없다
  let path = t.path;
  for (const hook of beforeSaveHooks) {
    try {
      await hook(t);
    } catch (err) {
      console.warn('저장 전 작업 실패', err);
    }
  }
  if (!path || saveAs) {
    const def = t.path ?? (rootFolder ? joinPath(rootFolder, t.name) : t.name);
    path = await ipc.saveAsDialog(def);
    if (!path) return false;
  }
  try {
    await ipc.writeFile(path, t.model.getValue());
  } catch (err) {
    if (quiet) toast(`'${baseName(path)}' 저장 실패: ${err}`, 'error');
    else alert(`저장하지 못했습니다:\n${path}\n\n${err}`);
    return false;
  }
  if (!t.path || !samePath(path, t.path)) {
    // 같은 경로를 가리키던 다른 탭(다른 모델)은 닫는다.
    for (const o of tabs.filter((o) => o.path && samePath(o.path, path!) && o.model !== t.model)) removeTab(o);
    rebindTab(t, path);
  }
  const version = t.model.getAlternativeVersionId();
  for (const o of tabs) if (o.model === t.model) o.savedVersion = version;
  lspDidSave(t.model);
  if (t.path && typeof extOnSaved === 'function') extOnSaved(t.path);
  refresh();
  return true;
}

function cycleTab(dir: 1 | -1) {
  const list = groupTabs(activeGroup);
  if (list.length < 2 || activeId === null) return;
  const i = list.findIndex((t) => t.id === activeId);
  activate(list[(i + dir + list.length) % list.length].id);
}

// ---------- 화면 나누기 ----------

const groupSplitter = el('group-splitter');

function setSplit(open: boolean) {
  if (splitOpen === open) return;
  splitOpen = open;
  groups[1].root.hidden = !open;
  groupSplitter.hidden = !open;
  if (!open) {
    // 오른쪽 탭을 왼쪽으로 옮긴다 (이미 왼쪽에 같은 파일이 있으면 합친다).
    const leftActive = groups[0].activeId;
    const rightActive = groupActiveTab(1);
    for (const t of groupTabs(1)) {
      if (tabs.some((o) => o.group === 0 && o.model === t.model)) tabs.splice(tabs.indexOf(t), 1);
      else t.group = 0;
    }
    groups[1].activeId = null;
    groups[1].editor.setModel(null);
    groups[0].root.style.flex = '';
    const keep = (rightActive && tabs.find((o) => o.group === 0 && o.model === rightActive.model)) ?? null;
    const target = keep ?? tabs.find((o) => o.id === leftActive) ?? groupTabs(0)[0];
    setActiveGroup(0);
    if (target) activate(target.id);
    else refresh();
  } else {
    setActiveGroup(activeGroup);
  }
}

/** 현재 파일을 다른 쪽 그룹에도 연다 (Ctrl+\). */
function splitEditor() {
  const t = activeTab();
  if (!t) return;
  const target = splitOpen ? 1 - activeGroup : 1;
  const existing = tabs.find((o) => o.group === target && o.model === t.model);
  const vs = editor.saveViewState();
  const nt = existing ?? createTab(t.path, '', target, t.model);
  if (!existing) nt.viewState = vs;
  activate(nt.id);
}

/** 현재 탭을 다른 쪽 그룹으로 옮긴다. */
function moveTabToOtherGroup() {
  const t = activeTab();
  if (!t) return;
  const target = splitOpen ? 1 - activeGroup : 1;
  const existing = tabs.find((o) => o.group === target && o.model === t.model);
  const vs = editor.saveViewState();
  const nt = existing ?? createTab(t.path, '', target, t.model);
  if (!existing) nt.viewState = vs;
  activate(nt.id);
  removeTab(t);
  const still = tabs.find((o) => o.id === nt.id);
  if (still) activate(still.id);
}

// ---------- 탭 끌어서 옮기기 ----------
// 탭 막대 안에서 순서 바꾸기, 다른 그룹의 탭 막대나 편집기 위로 옮기기,
// 나누지 않았을 때 편집기 오른쪽 절반에 놓으면 오른쪽으로 분할. Ctrl 을 누른 채 놓으면 복사.
// 탐색기의 파일도 같은 방식으로 원하는 그룹/위치에 열 수 있다.

const TAB_MIME = 'application/x-mini-code-tab';
const FILE_MIME = 'application/x-mini-code-file';
let draggingTab: Tab | null = null;

/** 탭 t 를 group 의 before 탭 앞(null 이면 끝)으로 옮긴다. copy 면 원래 탭은 남긴다. */
function moveTab(t: Tab, group: number, before: Tab | null, copy = false) {
  if (before === t) return;
  let nt: Tab;
  if (t.group === group) {
    nt = t; // 같은 그룹: 순서만 바꾼다 (복사는 의미 없음)
  } else {
    const existing = tabs.find((o) => o.group === group && o.model === t.model);
    if (existing) nt = existing;
    else {
      const src = groups[t.group];
      const vs = src.activeId === t.id ? src.editor.saveViewState() : t.viewState;
      nt = createTab(t.path, '', group, t.model);
      nt.kind = t.kind;
      nt.viewState = vs;
    }
  }
  // tabs 배열의 순서가 곧 탭 순서
  tabs.splice(tabs.indexOf(nt), 1);
  const at = before && before !== nt ? tabs.indexOf(before) : -1;
  if (at >= 0) tabs.splice(at, 0, nt);
  else tabs.push(nt);
  if (nt !== t && !copy) removeTab(t);
  if (tabs.includes(nt)) activate(nt.id);
}

/** 탐색기에서 끌어 온 파일을 group 의 before 앞에 연다 */
async function dropFileToGroup(path: string, group: number, before: Tab | null) {
  let t = isImagePath(path) ? imageTabFor(path, group) : tabForPathInGroup(path, null, group);
  if (!t) {
    try {
      t = tabForPathInGroup(path, await ipc.readFile(path), group)!;
    } catch (err) {
      return alert(`파일을 열 수 없습니다:\n${path}\n\n${err}`);
    }
  }
  moveTab(t, group, before);
}

const dragKind = (e: DragEvent) =>
  e.dataTransfer?.types.includes(TAB_MIME) ? 'tab' : e.dataTransfer?.types.includes(FILE_MIME) ? 'file' : null;

function clearDropMarks() {
  document.querySelectorAll('.drop-before, .drop-after, .drop-end').forEach((n) => n.classList.remove('drop-before', 'drop-after', 'drop-end'));
  document.querySelectorAll<HTMLElement>('.drop-overlay').forEach((o) => (o.hidden = true));
}

/** 탭 막대 위 위치 → 어느 탭 앞에 놓을지 */
function tabBarDropTarget(g: EditorGroup, e: DragEvent): { before: Tab | null; mark: HTMLElement; cls: string } {
  const list = groupTabs(g.index);
  const div = (e.target as HTMLElement).closest<HTMLElement>('.tab');
  const t = div && tabs.find((o) => o.id === Number(div.dataset.id));
  if (!div || !t) return { before: null, mark: g.tabBar, cls: 'drop-end' };
  const r = div.getBoundingClientRect();
  if (e.clientX < r.left + r.width / 2) return { before: t, mark: div, cls: 'drop-before' };
  return { before: list[list.indexOf(t) + 1] ?? null, mark: div, cls: 'drop-after' };
}

for (const g of groups) {
  g.tabBar.addEventListener('dragover', (e) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer!.dropEffect = kind === 'tab' && e.ctrlKey ? 'copy' : kind === 'tab' ? 'move' : 'copy';
    clearDropMarks();
    const { mark, cls } = tabBarDropTarget(g, e);
    mark.classList.add(cls);
  });
  g.tabBar.addEventListener('dragleave', (e) => {
    if (!g.tabBar.contains(e.relatedTarget as Node)) clearDropMarks();
  });
  g.tabBar.addEventListener('drop', (e) => {
    const kind = dragKind(e);
    if (!kind) return;
    e.preventDefault();
    e.stopPropagation();
    clearDropMarks();
    const { before } = tabBarDropTarget(g, e);
    if (kind === 'tab' && draggingTab) moveTab(draggingTab, g.index, before, e.ctrlKey);
    else if (kind === 'file') dropFileToGroup(e.dataTransfer!.getData(FILE_MIME), g.index, before);
  });

  // 편집기 영역: 그 그룹 끝에 추가. 나누지 않았으면 오른쪽 절반 = 오른쪽으로 분할
  const wrap = g.root.querySelector<HTMLElement>('.editor-wrap')!;
  const overlay = document.createElement('div');
  overlay.className = 'drop-overlay';
  overlay.hidden = true;
  wrap.appendChild(overlay);
  const targetGroup = (e: DragEvent) => {
    if (splitOpen || g.index === 1) return g.index;
    const r = wrap.getBoundingClientRect();
    return e.clientX > r.left + r.width / 2 ? 1 : 0;
  };
  // Monaco 의 끌어 놓기(글자 삽입)보다 먼저 받아야 해서 capture 단계에서 처리
  wrap.addEventListener(
    'dragover',
    (e) => {
      const kind = dragKind(e);
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      e.dataTransfer!.dropEffect = kind === 'tab' && e.ctrlKey ? 'copy' : kind === 'tab' ? 'move' : 'copy';
      clearDropMarks();
      overlay.hidden = false;
      overlay.classList.toggle('right', targetGroup(e) !== g.index);
    },
    true,
  );
  wrap.addEventListener('dragleave', (e) => {
    if (!wrap.contains(e.relatedTarget as Node)) overlay.hidden = true;
  });
  wrap.addEventListener(
    'drop',
    (e) => {
      const kind = dragKind(e);
      if (!kind) return;
      e.preventDefault();
      e.stopPropagation();
      clearDropMarks();
      const target = targetGroup(e);
      if (kind === 'tab' && draggingTab) {
        const t = draggingTab;
        // 하나뿐인 탭을 오른쪽으로 분할하면 왼쪽이 비므로 복사로
        const lone = !splitOpen && target !== t.group && groupTabs(t.group).length === 1;
        moveTab(t, target, null, e.ctrlKey || lone);
      } else if (kind === 'file') dropFileToGroup(e.dataTransfer!.getData(FILE_MIME), target, null);
    },
    true,
  );
}

// 탐색기 파일 끌기 (폴더는 제외)
document.getElementById('tree')?.addEventListener('dragstart', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-item');
  if (!row || row.dataset.dir || !row.dataset.path) return e.preventDefault();
  e.dataTransfer!.setData(FILE_MIME, row.dataset.path);
  e.dataTransfer!.effectAllowed = 'copy';
});
document.addEventListener('dragend', () => {
  draggingTab = null;
  document.querySelectorAll('.tab.dragging').forEach((n) => n.classList.remove('dragging'));
  clearDropMarks();
});

// 가운데 경계를 끌어서 좌우 크기 조절
groupSplitter.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const area = el('editor-groups').getBoundingClientRect();
  groupSplitter.classList.add('dragging');
  const move = (ev: MouseEvent) => {
    const pct = Math.min(85, Math.max(15, ((ev.clientX - area.left) / area.width) * 100));
    groups[0].root.style.flex = `0 0 ${pct}%`;
  };
  const up = () => {
    groupSplitter.classList.remove('dragging');
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});
groupSplitter.addEventListener('dblclick', () => (groups[0].root.style.flex = ''));

// 편집기를 클릭하면 그 그룹이 활성
eachEditor((ed, g) => {
  ed.onDidFocusEditorWidget(() => {
    if (activeGroup === g.index) return;
    setActiveGroup(g.index);
    refresh();
  });
});

// ---------- 화면 갱신 ----------

function refresh() {
  renderTabs();
  updateStatus();
  highlightTree();
  welcome.hidden = tabs.length > 0;
  saveSession();
  activeChanged.fire();
}

function renderTabs() {
  for (const g of groups) {
    g.tabBar.innerHTML = '';
    for (const t of groupTabs(g.index)) {
      const div = document.createElement('div');
      div.className = 'tab' + (t.id === g.activeId ? ' active' : '') + (isDirty(t) ? ' dirty' : '');
      div.title = t.path ?? t.name;
      div.dataset.id = String(t.id);
      div.draggable = true;
      div.ondragstart = (e) => {
        draggingTab = t;
        e.dataTransfer!.setData(TAB_MIME, String(t.id));
        e.dataTransfer!.effectAllowed = 'copyMove';
        requestAnimationFrame(() => div.classList.add('dragging'));
      };

      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = t.name;

      const close = document.createElement('span');
      close.className = 'tab-close';
      close.onclick = (e) => {
        e.stopPropagation();
        closeTab(t.id);
      };

      div.append(label, close);
      div.onclick = () => activate(t.id);
      div.onauxclick = (e) => e.button === 1 && closeTab(t.id); // 휠 클릭으로 닫기
      div.oncontextmenu = (e) => {
        e.preventDefault();
        activate(t.id);
        const canMove = splitOpen || groupTabs(t.group).length > 1;
        showContextMenu(e.clientX, e.clientY, [
          { label: '닫기', key: 'Ctrl+W', action: () => closeTab(t.id) },
          { label: '다른 탭 모두 닫기', action: () => closeOtherTabs(t) },
          { label: '오른쪽 탭 모두 닫기', action: () => closeTabsToRight(t) },
          '-',
          { label: splitOpen ? '다른 쪽 그룹에도 열기' : '오른쪽으로 분할', key: 'Ctrl+\\', action: () => splitEditor() },
          ...(canMove
            ? [{ label: t.group === 0 ? '오른쪽 그룹으로 이동' : '왼쪽 그룹으로 이동', action: () => moveTabToOtherGroup() }]
            : []),
          ...(t.path
            ? [
                '-' as const,
                { label: '이 파일의 기록', action: () => (activate(t.id, true), commands['file-history']?.()) },
                { label: '경로 복사', action: () => navigator.clipboard.writeText(t.path!) },
                { label: '파일 탐색기에서 보기', action: () => ipc.reveal(t.path!) },
              ]
            : []),
        ]);
      };
      g.tabBar.appendChild(div);
    }
    // 탭이 많아 넘치면 활성 탭이 보이게 가로로 스크롤
    g.tabBar.querySelector<HTMLElement>('.tab.active')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const at = groupActiveTab(g.index);
    g.runBtn.hidden = !at;
    g.mdBtn.hidden = !at || !isPreviewable(at.model);
  }
  const t = activeTab();
  document.title = t ? `${isDirty(t) ? '● ' : ''}${t.name} - Mini Code` : 'Mini Code';
}

async function closeOtherTabs(keep: Tab) {
  for (const o of groupTabs(keep.group)) if (o !== keep && !(await closeTab(o.id))) return;
}
async function closeTabsToRight(t: Tab) {
  const list = groupTabs(t.group);
  for (const o of list.slice(list.indexOf(t) + 1)) if (!(await closeTab(o.id))) return;
}

function updateStatus() {
  const t = activeTab();
  if (!t) {
    statusPos.textContent = statusLang.textContent = statusFile.textContent = '';
    return;
  }
  const pos = editor.getPosition();
  statusPos.textContent = pos && t.kind !== 'image' ? `줄 ${pos.lineNumber}, 열 ${pos.column}` : '';
  const langId = t.model.getLanguageId();
  const lang = monaco.languages.getLanguages().find((l) => l.id === langId);
  statusLang.textContent = t.kind === 'image' ? '그림' : langId === 'plaintext' ? '일반 텍스트' : (lang?.aliases?.[0] ?? langId);
  statusFile.textContent = t.path ?? t.name;
}

eachEditor((ed) => ed.onDidChangeCursorPosition(() => ed === editor && updateStatus()));

// ---------- 파일 명령 ----------

Object.assign(commands, {
  'new-file': () => activate(createTab(null, '').id),
  'open-file': async () => {
    for (const f of await ipc.openFileDialog()) {
      if (isImagePath(f.path)) await openPath(f.path);
      else openInTab(f.path, f.content);
    }
  },
  save: () => {
    const t = activeTab();
    if (t) saveTab(t);
  },
  'save-as': () => {
    const t = activeTab();
    if (t) saveTab(t, true);
  },
  'close-tab': () => activeId !== null && closeTab(activeId),
  'next-tab': () => cycleTab(1),
  'prev-tab': () => cycleTab(-1),
  'split-editor': splitEditor,
  'focus-other-group': () => {
    if (!splitOpen) return;
    const g = groups[1 - activeGroup];
    if (g.activeId !== null) activate(g.activeId);
  },
});

groups.forEach((g) => {
  g.runBtn.onclick = () => {
    if (g.activeId !== null) activate(g.activeId);
    commands['run-file']?.();
  };
  g.root.querySelector<HTMLElement>('.split-btn')!.onclick = () => {
    if (g.activeId !== null) activate(g.activeId);
    splitEditor();
  };
  g.mdBtn.onclick = () => {
    if (g.activeId !== null) activate(g.activeId);
    commands['md-preview']?.();
  };
});

// 탭 줄에서 마우스 휠을 굴리면 가로로 스크롤
groups.forEach((g) =>
  g.tabBar.addEventListener(
    'wheel',
    (e) => {
      if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
        g.tabBar.scrollLeft += e.deltaY;
        e.preventDefault();
      }
    },
    { passive: false },
  ),
);

// 모델을 바꿀 때 Monaco 가 내는 무해한 "Canceled" 오류는 무시
window.addEventListener('unhandledrejection', (e) => {
  if (e.reason?.name === 'Canceled') e.preventDefault();
});


// ---------- 그림 보기 (png, jpg, gif, svg ...) ----------

// SVG 는 코드로 편집하고 미리보기(Ctrl+Shift+V)로 본다
const IMAGE_RE = /\.(png|jpe?g|gif|webp|bmp|ico|avif)$/i;
const isImagePath = (p: string) => IMAGE_RE.test(p);
/** 그림 탭의 자리표시 모델 주소 (file 이 아니라서 언어 서버/문제 목록이 무시한다) */
const imageUri = (path: string) => monaco.Uri.file(path).with({ scheme: 'mini-image' });

/** 현재 그룹에 그림 탭 (다른 그룹에 있으면 모델을 함께 씀) */
function imageTabFor(path: string, group = activeGroup): Tab {
  const inGroup = findTabByPath(path, group);
  if (inGroup) return inGroup;
  const other = findTabByPath(path);
  const model = other?.model ?? monaco.editor.getModel(imageUri(path)) ?? monaco.editor.createModel('', 'plaintext', imageUri(path));
  const t = createTab(path, '', group, model);
  t.kind = 'image';
  return t;
}

interface ImageView {
  root: HTMLElement;
  img: HTMLImageElement;
  info: HTMLElement;
  path: string | null;
  zoom: number | 'fit';
}

const imageViews: ImageView[] = groups.map((g) => {
  const root = document.createElement('div');
  root.className = 'image-view';
  root.tabIndex = 0;
  root.hidden = true;
  const stage = document.createElement('div');
  stage.className = 'iv-stage';
  const img = document.createElement('img');
  img.draggable = false;
  stage.appendChild(img);
  const info = document.createElement('div');
  info.className = 'iv-info';
  root.append(stage, info);
  g.root.querySelector('.editor-wrap')!.appendChild(root);
  const view: ImageView = { root, img, info, path: null, zoom: 'fit' };

  img.onload = () => applyImageZoom(view);
  img.onerror = () => {
    info.textContent = '그림을 열 수 없습니다.';
  };
  // 클릭: 화면에 맞춤 ↔ 원래 크기, Ctrl+휠: 확대/축소
  stage.addEventListener('click', () => {
    view.zoom = view.zoom === 'fit' ? 1 : 'fit';
    applyImageZoom(view);
  });
  root.addEventListener(
    'wheel',
    (e) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      const cur = view.zoom === 'fit' ? currentFitScale(view) : view.zoom;
      view.zoom = Math.min(20, Math.max(0.05, cur * (e.deltaY < 0 ? 1.2 : 1 / 1.2)));
      applyImageZoom(view);
    },
    { passive: false },
  );
  root.addEventListener('mousedown', () => {
    if (activeGroup !== g.index) {
      setActiveGroup(g.index);
      refresh();
    }
  });
  new ResizeObserver(() => view.zoom === 'fit' && applyImageZoom(view)).observe(root);
  return view;
});

function currentFitScale(v: ImageView) {
  const w = v.img.naturalWidth || 1;
  const h = v.img.naturalHeight || 1;
  const box = v.root.getBoundingClientRect();
  return Math.min(1, (box.width - 32) / w, (box.height - 56) / h);
}

function applyImageZoom(v: ImageView) {
  const w = v.img.naturalWidth;
  const h = v.img.naturalHeight;
  if (!w || !h) return;
  const scale = v.zoom === 'fit' ? currentFitScale(v) : v.zoom;
  v.img.style.width = `${Math.max(1, Math.round(w * scale))}px`;
  v.img.style.height = `${Math.max(1, Math.round(h * scale))}px`;
  v.root.classList.toggle('zoomed', v.zoom !== 'fit');
  v.info.textContent = `${w} × ${h}   ${Math.round(scale * 100)}%   (클릭: ${v.zoom === 'fit' ? '원래 크기' : '화면에 맞춤'}, Ctrl+휠: 확대/축소)`;
}

/** 그룹의 활성 탭이 그림이면 그림을, 아니면 편집기를 보여 준다. */
function showImageView(g: EditorGroup, t: Tab | null) {
  const v = imageViews[g.index];
  const isImage = !!t && t.kind === 'image';
  v.root.hidden = !isImage;
  g.editor.updateOptions({ readOnly: isImage });
  if (!isImage || !t!.path) return;
  if (v.path !== t!.path) {
    v.path = t!.path;
    v.zoom = 'fit';
    v.info.textContent = '';
    // 같은 파일이 바뀌었을 수 있으니 매번 새로 읽는다
    v.img.src = `${monaco.Uri.file(t!.path).toString()}?t=${Date.now()}`;
  }
}

// 그룹에서 탭이 사라져 그림이 아닌 상태가 되면 그림 화면을 숨긴다.
activeChanged.event(() => groups.forEach((g) => showImageView(g, groupActiveTab(g.index))));

// ---------- 바깥(Claude Code, git 등)에서 바뀐 파일을 열린 탭에 반영 ----------
// 수정하지 않은 탭은 조용히 다시 읽고 (Ctrl+Z 로 이전 내용 복구 가능),
// 저장 안 한 수정이 있는 탭은 덮어쓰지 않고 알리기만 한다.
let diskReloadTimer = 0;
const diskConflictWarned = new Set<string>();
async function reloadChangedTabs() {
  const seen = new Set<monaco.editor.ITextModel>();
  let changed = false;
  for (const t of [...tabs]) {
    if (!t.path || t.kind === 'image' || seen.has(t.model)) continue;
    seen.add(t.model);
    let disk: string;
    try {
      disk = await ipc.readFile(t.path);
    } catch {
      continue; // 지워졌거나 읽을 수 없음
    }
    const m = t.model;
    if (m.isDisposed()) continue;
    if (disk.replace(/\r\n/g, '\n') === m.getValue(monaco.editor.EndOfLinePreference.LF)) {
      diskConflictWarned.delete(t.path);
      continue;
    }
    if (isDirty(t)) {
      if (!diskConflictWarned.has(t.path)) {
        diskConflictWarned.add(t.path);
        toast(`'${t.name}' 이(가) 바깥에서 바뀌었지만, 저장하지 않은 수정이 있어 다시 읽지 않았습니다.`, 'error');
      }
      continue;
    }
    const views = groups.filter((g) => g.editor.getModel() === m).map((g) => ({ g, vs: g.editor.saveViewState() }));
    m.pushEditOperations([], [{ range: m.getFullModelRange(), text: disk }], () => null);
    for (const { g, vs } of views) if (vs) g.editor.restoreViewState(vs);
    const v = m.getAlternativeVersionId();
    for (const o of tabs) if (o.model === m) o.savedVersion = v;
    changed = true;
  }
  if (changed) refresh();
}
ipc.onFsChanged(() => {
  clearTimeout(diskReloadTimer);
  diskReloadTimer = window.setTimeout(reloadChangedTabs, 200);
});

// ---------- 한글 입력(IME 조합) 중 글자색 ----------
// 조합 중인 글자는 Monaco 가 숨은 입력칸에 따로 그리는데, 문자열 안 등에서 색을 잘못 골라
// 기본 글자색(거의 흰색)으로 잠깐 보였다가 조합이 끝나면 원래 색으로 바뀐다.
// → 조합을 시작할 때 커서 바로 앞(없으면 뒤) 글자의 실제 화면 색을 입력칸에 입힌다.
function imeColorAt(ed: monaco.editor.IStandaloneCodeEditor): { color: string; fontStyle: string } | null {
  const pos = ed.getPosition();
  const node = ed.getDomNode();
  if (!pos || !node) return null;
  const rect = node.getBoundingClientRect();
  const lineLen = ed.getModel()?.getLineMaxColumn(pos.lineNumber) ?? 1;
  for (const col of [pos.column - 1, pos.column]) {
    if (col < 1 || col >= lineLen) continue;
    const a = ed.getScrolledVisiblePosition({ lineNumber: pos.lineNumber, column: col });
    const b = ed.getScrolledVisiblePosition({ lineNumber: pos.lineNumber, column: col + 1 });
    if (!a || !b) continue;
    const x = rect.left + (a.left + b.left) / 2;
    const y = rect.top + a.top + a.height / 2;
    const hit = document.elementsFromPoint(x, y).find((e) => e.tagName === 'SPAN' && e.closest('.view-line'));
    if (hit) {
      const cs = getComputedStyle(hit);
      return { color: cs.color, fontStyle: cs.fontStyle };
    }
  }
  return null;
}

// 편집기마다 연결하지 않고 문서 전체에서 받는다 (나중에 생기는 편집기도 자동으로 적용)
document.addEventListener(
  'compositionstart',
  (e) => {
    const node = (e.target as HTMLElement)?.closest?.('.monaco-editor') as HTMLElement | null;
    if (!node) return;
    const g = groups.find((x) => x.editor.getDomNode() === node);
    const c = g ? imeColorAt(g.editor) : null;
    if (!c) return delete node.dataset.imeColor;
    node.style.setProperty('--ime-color', c.color);
    node.style.setProperty('--ime-font-style', c.fontStyle);
    node.dataset.imeColor = '1';
  },
  true,
);
document.addEventListener(
  'compositionend',
  (e) => {
    const node = (e.target as HTMLElement)?.closest?.('.monaco-editor') as HTMLElement | null;
    if (node) delete node.dataset.imeColor;
  },
  true,
);

// 보기 전환 줄: 활성 표시(#act-ind)가 아이콘 사이를 미끄러져 이동한다 (motion.css)
{
  const bar = document.getElementById('activity-bar');
  if (bar) {
    const ind = document.createElement('span');
    ind.id = 'act-ind';
    ind.className = 'no-anim';
    bar.prepend(ind);
    const place = () => {
      const a = bar.querySelector<HTMLElement>('.act.active:not([hidden])');
      ind.style.opacity = a ? '1' : '0';
      if (!a) return;
      bar.style.setProperty('--ind-x', `${a.offsetLeft}px`);
      bar.style.setProperty('--ind-y', `${a.offsetTop}px`);
      bar.style.setProperty('--ind-w', `${a.offsetWidth}px`);
      bar.style.setProperty('--ind-h', `${a.offsetHeight}px`);
    };
    place();
    requestAnimationFrame(() => requestAnimationFrame(() => ind.classList.remove('no-anim')));
    new MutationObserver(place).observe(bar, { subtree: true, attributes: true, attributeFilter: ['class', 'hidden'] });
    // 사이드바 너비가 바뀔 때는 애니메이션 없이 바로 따라감
    new ResizeObserver(() => {
      ind.classList.add('no-anim');
      place();
      requestAnimationFrame(() => ind.classList.remove('no-anim'));
    }).observe(bar);
  }
}
