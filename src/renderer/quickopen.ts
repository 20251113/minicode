// 파일로 이동 (Ctrl+P): 파일 이름 일부만 입력해도 찾아준다. "파일:줄번호" 도 지원.

const qoBox = el('quick-open');
const qoInput = el<HTMLInputElement>('qo-input');
const qoList = el('qo-list');
let qoFiles: string[] | null = null; // 캐시 (폴더 내용이 바뀌면 비움)
let qoItems: { rel: string; idx: number[] }[] = [];
let qoSel = 0;

ipc.onFsChanged(() => (qoFiles = null));

/** 순서대로 글자가 들어 있으면 매치. 연속/단어 시작/파일 이름 쪽 매치에 가산점. */
function fuzzyMatch(q: string, s: string): { score: number; idx: number[] } | null {
  const lq = q.toLowerCase();
  const ls = s.toLowerCase();
  const nameStart = s.lastIndexOf('/') + 1;
  const idx: number[] = [];
  let score = 0;
  let j = 0;
  for (let i = 0; i < ls.length && j < lq.length; i++) {
    if (ls[i] !== lq[j]) continue;
    let pts = 1;
    if (idx.length && idx[idx.length - 1] === i - 1) pts += 5;
    if (i === 0 || '/._- '.includes(s[i - 1])) pts += 4;
    if (i >= nameStart) pts += 2;
    score += pts;
    idx.push(i);
    j++;
  }
  if (j < lq.length) return null;
  // 짧은 경로, 파일 이름에 전부 들어 있는 경우 우선
  if (s.slice(nameStart).toLowerCase().includes(lq)) score += 20;
  return { score: score - s.length * 0.05, idx };
}

async function openQuickOpen() {
  if (!rootFolder) {
    alert('파일로 이동하려면 먼저 폴더를 여세요.');
    return;
  }
  qoBox.hidden = false;
  qoInput.value = '';
  qoInput.focus();
  qoList.innerHTML = '<div class="qo-empty">파일 목록을 읽는 중...</div>';
  if (!qoFiles) qoFiles = await ipc.listFiles(rootFolder);
  updateQuickOpen();
}

function closeQuickOpen() {
  qoBox.hidden = true;
}

function parseQuery() {
  const m = qoInput.value.trim().match(/^(.*?)(?::(\d+))?$/)!;
  return { text: m[1].replace(/\\/g, '/'), line: m[2] ? parseInt(m[2]) : null };
}

function updateQuickOpen() {
  if (!qoFiles || !rootFolder) return;
  const { text } = parseQuery();
  if (!text) {
    // 입력이 없으면 열린 파일들을 먼저 보여준다.
    const open = tabs
      .filter((t) => t.path && isInside(t.path, rootFolder!))
      .map((t) => t.path!.slice(rootFolder!.length + 1).replace(/\\/g, '/'));
    const rest = qoFiles.filter((f) => !open.includes(f));
    qoItems = [...open, ...rest].slice(0, 50).map((rel) => ({ rel, idx: [] }));
  } else {
    qoItems = qoFiles
      .map((rel) => ({ rel, m: fuzzyMatch(text.replace(/\s+/g, ''), rel) }))
      .filter((x) => x.m)
      .sort((a, b) => b.m!.score - a.m!.score)
      .slice(0, 50)
      .map((x) => ({ rel: x.rel, idx: x.m!.idx }));
  }
  qoSel = 0;
  renderQuickOpen();
}

function renderQuickOpen() {
  qoList.replaceChildren();
  if (qoItems.length === 0) {
    qoList.innerHTML = '<div class="qo-empty">일치하는 파일이 없습니다.</div>';
    return;
  }
  qoItems.forEach((it, i) => {
    const row = document.createElement('div');
    row.className = 'qo-item' + (i === qoSel ? ' selected' : '');
    const slash = it.rel.lastIndexOf('/');
    const icon = document.createElement('span');
    icon.className = 'file-icon ' + fileIconClass(it.rel);
    const name = document.createElement('span');
    name.className = 'qo-name';
    const dir = document.createElement('span');
    dir.className = 'qo-dir';
    // 일치한 글자를 굵게 표시
    const hit = new Set(it.idx);
    for (let k = slash + 1; k < it.rel.length; k++) {
      const ch = document.createElement(hit.has(k) ? 'b' : 'span');
      ch.textContent = it.rel[k];
      name.appendChild(ch);
    }
    dir.textContent = slash > 0 ? it.rel.slice(0, slash) : '';
    row.append(icon, name, dir);
    row.onmousedown = (e) => {
      e.preventDefault();
      qoSel = i;
      acceptQuickOpen();
    };
    qoList.appendChild(row);
  });
  qoList.children[qoSel]?.scrollIntoView({ block: 'nearest' });
}

async function acceptQuickOpen() {
  const it = qoItems[qoSel];
  if (!it || !rootFolder) return;
  const { line } = parseQuery();
  closeQuickOpen();
  await openPath(joinPath(rootFolder, it.rel.replace(/\//g, '\\')));
  if (line) {
    editor.setPosition({ lineNumber: line, column: 1 });
    editor.revealLineInCenter(line);
  }
  editor.focus();
}

qoInput.addEventListener('input', updateQuickOpen);
qoInput.addEventListener('keydown', (e) => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (!qoItems.length) return;
    qoSel = (qoSel + (e.key === 'ArrowDown' ? 1 : -1) + qoItems.length) % qoItems.length;
    renderQuickOpen();
  } else if (e.key === 'Enter') {
    e.preventDefault();
    acceptQuickOpen();
  } else if (e.key === 'Escape') {
    closeQuickOpen();
    editor.focus();
  }
});
qoInput.addEventListener('blur', closeQuickOpen);

commands['quick-open'] = openQuickOpen;
