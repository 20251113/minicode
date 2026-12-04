// 탐색기: 폴더 트리, 새 파일/폴더, 이름 바꾸기, 삭제, 우클릭 메뉴, 사이드바 크기 조절

let rootFolder: string | null = null;
const expanded = new Set<string>(); // 펼쳐진 폴더 (pathKey)
let selectedPath: string | null = null; // 탐색기에서 클릭한 항목
let selectedIsDir = false;

const tree = el('tree');
const sidebar = el('sidebar');
const folderTitle = el('folder-title');
const ctxMenu = el('ctx-menu');

/** 폴더 경로 → 그 자식들을 담는 요소와 깊이 */
const dirContainers = new Map<string, { el: HTMLElement; depth: number }>();
const treeRows = new Map<string, HTMLElement>();
let treeGen = 0;

// ---------- 폴더 열기 / 트리 그리기 ----------

async function openFolder(dir: string) {
  rootFolder = dir;
  expanded.clear();
  selectedPath = null;
  folderTitle.querySelector('.name')!.textContent = baseName(dir).toUpperCase();
  folderTitle.title = dir;
  sidebar.classList.add('has-folder');
  ipc.watchFolder(dir);
  addRecentFolder(dir);
  lspOnRootChanged();
  if (typeof gitOnFolderChanged === 'function') gitOnFolderChanged();
  if (typeof pyOnFolderChanged === 'function') pyOnFolderChanged();
  await refreshTree();
  saveSession();
}

function closeFolder() {
  rootFolder = null;
  sidebar.classList.remove('has-folder');
  ipc.watchFolder(null);
  tree.replaceChildren();
  if (typeof gitOnFolderChanged === 'function') gitOnFolderChanged();
  if (typeof pyOnFolderChanged === 'function') pyOnFolderChanged();
  saveSession();
}

async function refreshTree() {
  if (!rootFolder) return;
  const gen = ++treeGen;
  const scroll = tree.scrollTop;
  const root = document.createElement('div');
  const containers = new Map<string, { el: HTMLElement; depth: number }>();
  const rows = new Map<string, HTMLElement>();
  containers.set(pathKey(rootFolder), { el: root, depth: 0 });
  await renderDir(rootFolder, root, 0, containers, rows);
  if (gen !== treeGen) return; // 더 최신 새로고침이 시작됨

  dirContainers.clear();
  containers.forEach((v, k) => dirContainers.set(k, v));
  treeRows.clear();
  rows.forEach((v, k) => treeRows.set(k, v));
  tree.replaceChildren(root);
  tree.scrollTop = scroll;
  highlightTree();
}

async function renderDir(
  dir: string,
  container: HTMLElement,
  depth: number,
  containers = dirContainers,
  rows = treeRows,
) {
  let entries: DirEntry[];
  try {
    entries = await ipc.readDir(dir);
  } catch {
    return;
  }
  for (const e of entries) {
    const row = document.createElement('div');
    row.className = 'tree-item' + (e.isDir ? ' dir' : '');
    row.style.paddingLeft = `${8 + depth * 12}px`;
    row.dataset.path = e.path;
    row.dataset.dir = e.isDir ? '1' : '';
    row.draggable = !e.isDir; // 파일은 편집기 그룹으로 끌어 놓을 수 있다

    const twisty = document.createElement('span');
    twisty.className = 'twisty';
    twisty.textContent = e.isDir ? '›' : '';
    const icon = document.createElement('span');
    icon.className = 'file-icon ' + (e.isDir ? 'folder' : fileIconClass(e.name));
    const label = document.createElement('span');
    label.className = 'label';
    label.textContent = e.name;
    row.append(twisty, icon, label);
    // Git 상태 색/글자 (git.ts)
    if (typeof gitDecorateRow === 'function') gitDecorateRow(row, e.path, e.isDir);
    container.appendChild(row);
    rows.set(pathKey(e.path), row);

    if (e.isDir) {
      const children = document.createElement('div');
      children.className = 'tree-children';
      container.appendChild(children);
      containers.set(pathKey(e.path), { el: children, depth: depth + 1 });
      const open = expanded.has(pathKey(e.path));
      children.hidden = !open;
      twisty.classList.toggle('open', open);
      if (open) await renderDir(e.path, children, depth + 1, containers, rows);
      else children.dataset.unloaded = '1';
    }
  }
}

function fileIconClass(name: string) {
  const ext = name.split('.').pop()!.toLowerCase();
  const map: Record<string, string> = {
    ts: 'ts', tsx: 'ts', js: 'js', mjs: 'js', cjs: 'js', jsx: 'js', json: 'json',
    py: 'py', html: 'html', htm: 'html', css: 'css', scss: 'css', md: 'md',
    c: 'c', h: 'c', cpp: 'c', hpp: 'c', cs: 'cs', java: 'java', go: 'go', rs: 'rs',
    gd: 'gd', ps1: 'sh', sh: 'sh', bat: 'sh', cmd: 'sh', txt: 'txt', log: 'txt',
    png: 'img', jpg: 'img', jpeg: 'img', gif: 'img', webp: 'img', bmp: 'img', ico: 'img', svg: 'img', avif: 'img',
    yaml: 'cfg', yml: 'cfg', toml: 'cfg', ini: 'cfg', cfg: 'cfg', env: 'cfg', xml: 'xml', sql: 'sql',
    ipynb: 'nb', vue: 'vue', php: 'php', rb: 'rb', kt: 'kt', lua: 'lua', csv: 'csv', pdf: 'pdf',
    zip: 'zip', '7z': 'zip', rar: 'zip', gitignore: 'git', gitattributes: 'git', lock: 'lock', exe: 'exe', dll: 'exe',
  };
  const lower = name.toLowerCase().split(/[\\/]/).pop()!;
  if (lower === 'requirements.txt' || lower === 'pyproject.toml') return 'py';
  if (lower === 'package.json' || lower === 'tsconfig.json') return 'npm';
  if (lower === 'license' || lower === 'license.md') return 'license';
  return map[ext] ?? 'other';
}

async function toggleDir(path: string, open?: boolean) {
  const c = dirContainers.get(pathKey(path));
  const row = treeRows.get(pathKey(path));
  if (!c || !row) return;
  const willOpen = open ?? c.el.hidden === true;
  if (willOpen && c.el.dataset.unloaded) {
    delete c.el.dataset.unloaded;
    await renderDir(path, c.el, c.depth);
  }
  c.el.hidden = !willOpen;
  row.querySelector('.twisty')!.classList.toggle('open', willOpen);
  if (willOpen) expanded.add(pathKey(path));
  else expanded.delete(pathKey(path));
  saveSession();
}

/** 폴더 경로와 그 상위 폴더들을 모두 펼친다. */
async function revealInTree(path: string) {
  if (!rootFolder || !isInside(path, rootFolder)) return;
  const chain: string[] = [];
  for (let p = path; !samePath(p, rootFolder) && p.length > rootFolder.length; p = dirName(p)) chain.unshift(p);
  for (const p of chain) if (dirContainers.has(pathKey(p))) await toggleDir(p, true);
}

function highlightTree() {
  const p = activeTab()?.path;
  treeRows.forEach((r) => {
    const rp = r.dataset.path!;
    r.classList.toggle('active-file', !!p && samePath(rp, p));
    r.classList.toggle('focused', !!selectedPath && samePath(rp, selectedPath));
  });
}

function select(path: string | null, isDir = false) {
  selectedPath = path;
  selectedIsDir = isDir;
  highlightTree();
}

tree.addEventListener('click', async (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-item');
  if (!row || row.classList.contains('editing')) return;
  const path = row.dataset.path!;
  const isDir = !!row.dataset.dir;
  select(path, isDir);
  if (isDir) await toggleDir(path);
  else await openPath(path, false);
});

tree.addEventListener('dblclick', (e) => {
  const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-item');
  if (row && !row.dataset.dir) editor.focus();
});

// 빈 곳을 클릭하면 선택 해제 (새 파일이 루트에 만들어지도록)
el('tree-wrap').addEventListener('click', (e) => {
  if (!(e.target as HTMLElement).closest('.tree-item')) select(null);
});

// ---------- 이름 입력 (새 파일 / 새 폴더 / 이름 바꾸기) ----------

const INVALID_NAME = /[\\/:*?"<>|]/;

function inlineInput(row: HTMLElement, initial: string, selectUntilDot: boolean): Promise<string | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.className = 'tree-input';
    input.value = initial;
    input.spellcheck = false;
    const label = row.querySelector('.label');
    label ? label.replaceWith(input) : row.appendChild(input);
    row.classList.add('editing');
    input.focus();
    const dot = initial.lastIndexOf('.');
    input.setSelectionRange(0, selectUntilDot && dot > 0 ? dot : initial.length);

    let done = false;
    const finish = (value: string | null) => {
      if (done) return;
      done = true;
      resolve(value);
    };
    input.addEventListener('input', () => {
      input.classList.toggle('invalid', INVALID_NAME.test(input.value));
    });
    input.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') finish(input.value.trim() || null);
      if (e.key === 'Escape') finish(null);
    });
    input.addEventListener('blur', () => finish(input.value.trim() || null));
    input.addEventListener('click', (e) => e.stopPropagation());
  });
}

/** 새 항목을 만들 폴더: 선택한 폴더, 선택한 파일의 폴더, 아니면 루트 */
function targetDir() {
  if (!selectedPath) return rootFolder;
  return selectedIsDir ? selectedPath : dirName(selectedPath);
}

async function createEntry(kind: 'file' | 'folder', inDir?: string) {
  if (!rootFolder) {
    if (kind === 'file') commands['new-file']();
    return;
  }
  const dir = inDir ?? targetDir() ?? rootFolder;
  if (!samePath(dir, rootFolder)) await revealInTree(dir);
  const c = dirContainers.get(pathKey(dir));
  if (!c) return;

  const row = document.createElement('div');
  row.className = 'tree-item';
  row.style.paddingLeft = `${8 + c.depth * 12}px`;
  const twisty = document.createElement('span');
  twisty.className = 'twisty';
  const icon = document.createElement('span');
  icon.className = 'file-icon ' + (kind === 'folder' ? 'folder' : 'other');
  row.append(twisty, icon);
  c.el.prepend(row);
  row.scrollIntoView({ block: 'nearest' });

  const name = await inlineInput(row, '', false);
  row.remove();
  if (!name) return;
  if (INVALID_NAME.test(name)) return alert(`이름에 쓸 수 없는 문자가 있습니다: \\ / : * ? " < > |`);

  const path = joinPath(dir, name);
  try {
    if (kind === 'file') await ipc.createFile(path);
    else await ipc.mkdir(path);
  } catch (err) {
    return alert(`'${name}'을(를) 만들 수 없습니다.\n${errMsg(err)}`);
  }
  if (kind === 'folder') expanded.add(pathKey(path));
  await refreshTree();
  select(path, kind === 'folder');
  if (kind === 'file') await openPath(path);
}

async function renameEntry(path: string) {
  const row = treeRows.get(pathKey(path));
  if (!row) return;
  const oldName = baseName(path);
  const name = await inlineInput(row, oldName, !row.dataset.dir);
  if (!name || name === oldName) return refreshTree();
  if (INVALID_NAME.test(name)) {
    alert(`이름에 쓸 수 없는 문자가 있습니다: \\ / : * ? " < > |`);
    return refreshTree();
  }
  const newPath = joinPath(dirName(path), name);
  try {
    await ipc.rename(path, newPath);
  } catch (err) {
    alert(`이름을 바꿀 수 없습니다.\n${errMsg(err)}`);
    return refreshTree();
  }
  // 열린 탭과 펼침 상태도 새 경로로 옮긴다.
  for (const t of tabs) {
    if (t.path && isInside(t.path, path)) rebindTab(t, newPath + t.path.slice(path.length));
  }
  for (const k of [...expanded]) {
    if (isInside(k, path)) {
      expanded.delete(k);
      expanded.add(pathKey(newPath + k.slice(path.length)));
    }
  }
  select(newPath, !!row.dataset.dir);
  refresh();
  await refreshTree();
}

async function deleteEntry(path: string) {
  const isDir = !!treeRows.get(pathKey(path))?.dataset.dir;
  if (!(await ipc.confirmDelete(baseName(path), isDir))) return;
  try {
    await ipc.trash(path);
  } catch (err) {
    return alert(`삭제하지 못했습니다.\n${errMsg(err)}`);
  }
  // 삭제된 파일의 탭은 닫는다.
  for (const t of [...tabs]) if (t.path && isInside(t.path, path)) removeTab(t);
  if (selectedPath && isInside(selectedPath, path)) select(null);
  await refreshTree();
}

function collapseAll() {
  expanded.clear();
  refreshTree();
  saveSession();
}

const errMsg = (err: unknown) => String(err).replace(/^Error: Error invoking remote method '[^']+': (Error: )?/, '');

// ---------- 우클릭 메뉴 ----------

interface MenuItem {
  label: string;
  key?: string;
  action: () => unknown;
}

function showContextMenu(x: number, y: number, items: (MenuItem | '-')[]) {
  ctxMenu.innerHTML = '';
  for (const it of items) {
    const d = document.createElement('div');
    if (it === '-') {
      d.className = 'ctx-sep';
    } else {
      d.className = 'ctx-item';
      d.innerHTML = `<span></span><kbd></kbd>`;
      d.children[0].textContent = it.label;
      d.children[1].textContent = it.key ?? '';
      d.onclick = () => {
        hideContextMenu();
        it.action();
      };
    }
    ctxMenu.appendChild(d);
  }
  ctxMenu.hidden = false;
  const r = ctxMenu.getBoundingClientRect();
  ctxMenu.style.left = `${Math.min(x, window.innerWidth - r.width - 4)}px`;
  ctxMenu.style.top = `${Math.min(y, window.innerHeight - r.height - 4)}px`;
}

function hideContextMenu() {
  ctxMenu.hidden = true;
}

document.addEventListener('mousedown', (e) => {
  if (!ctxMenu.hidden && !ctxMenu.contains(e.target as Node)) hideContextMenu();
});
window.addEventListener('blur', hideContextMenu);

el('tree-wrap').addEventListener('contextmenu', (e) => {
  e.preventDefault();
  if (!rootFolder) return;
  const row = (e.target as HTMLElement).closest<HTMLElement>('.tree-item');
  const path = row?.dataset.path ?? rootFolder;
  const isDir = row ? !!row.dataset.dir : true;
  select(row ? path : null, isDir);
  const dir = isDir ? path : dirName(path);

  const items: (MenuItem | '-')[] = [
    { label: '새 파일...', action: () => createEntry('file', dir) },
    { label: '새 폴더...', action: () => createEntry('folder', dir) },
    '-',
  ];
  if (!isDir) {
    items.push(
      { label: '실행', key: 'F5', action: () => openPath(path).then(() => commands['run-file']()) },
      { label: '이 파일의 기록', action: () => openPath(path).then(() => commands['file-history']?.()) },
      '-',
    );
  }
  items.push(
    { label: '파일 탐색기에서 보기', action: () => ipc.reveal(path) },
    { label: '통합 터미널에서 열기', action: () => openTerminalAt(dir) },
    '-',
    { label: '경로 복사', action: () => navigator.clipboard.writeText(path) },
    {
      label: '상대 경로 복사',
      action: () => navigator.clipboard.writeText(path.slice(rootFolder!.length + 1) || '.'),
    },
  );
  if (row) {
    items.push(
      '-',
      { label: '이름 바꾸기...', key: 'F2', action: () => renameEntry(path) },
      { label: '삭제', key: 'Delete', action: () => deleteEntry(path) },
    );
  }
  showContextMenu(e.clientX, e.clientY, items);
});

// 탐색기에 포커스가 있을 때 F2 / Delete
el('tree-wrap').addEventListener('keydown', (e) => {
  if (!selectedPath || (e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'F2') renameEntry(selectedPath);
  if (e.key === 'Delete') deleteEntry(selectedPath);
});

// ---------- 헤더 버튼 ----------

el('ex-new-file').onclick = (e) => (e.stopPropagation(), createEntry('file'));
el('ex-new-folder').onclick = (e) => (e.stopPropagation(), createEntry('folder'));
el('ex-refresh').onclick = (e) => (e.stopPropagation(), refreshTree());
el('ex-collapse').onclick = (e) => (e.stopPropagation(), collapseAll());

ipc.onFsChanged(() => {
  // 이름 입력 중에는 트리를 다시 그리지 않는다.
  if (!tree.querySelector('.editing')) refreshTree();
});

// ---------- 사이드바 크기 조절 ----------

const sidebarSplitter = el('sidebar-splitter');

function setSidebarWidth(w: number) {
  const width = Math.min(Math.max(w, 160), window.innerWidth - 300);
  sidebar.style.width = `${width}px`;
  return width;
}

sidebarSplitter.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const startX = e.clientX;
  const startW = sidebar.offsetWidth;
  const onMove = (ev: MouseEvent) => setSidebarWidth(startW + ev.clientX - startX);
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('resizing-x');
    saveSession();
  };
  document.body.classList.add('resizing-x');
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
});
// 경계선 더블클릭 → 기본 너비
sidebarSplitter.addEventListener('dblclick', () => {
  setSidebarWidth(240);
  saveSession();
});

Object.assign(commands, {
  'open-folder': async () => {
    const dir = await ipc.openFolderDialog();
    if (dir) await openFolder(dir);
  },
  'close-folder': closeFolder,
  'toggle-sidebar': () => {
    sidebar.classList.toggle('hidden');
    sidebarSplitter.hidden = sidebar.classList.contains('hidden');
  },
  'explorer-new-file': () => createEntry('file'),
  'explorer-new-folder': () => createEntry('folder'),
});
