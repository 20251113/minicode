// 문제 패널: 언어 서버/TypeScript 가 찾은 오류·경고를 파일별로 모아 보여준다.

const problemsBody = el('problems-body');
const problemsBadge = el('problems-badge');
const statusProblems = el('status-problems');
const collapsedProblemFiles = new Set<string>();

const SEV_INFO: Record<number, { cls: string; icon: string; label: string }> = {
  8: { cls: 'error', icon: '⊗', label: '오류' },
  4: { cls: 'warning', icon: '⚠', label: '경고' },
  2: { cls: 'info', icon: 'ⓘ', label: '정보' },
};

function collectProblems() {
  // 힌트(사용 안 하는 변수 흐리게 표시 등)는 목록에서 뺀다.
  const markers = monaco.editor.getModelMarkers({}).filter((m) => m.severity >= monaco.MarkerSeverity.Info);
  const byFile = new Map<string, monaco.editor.IMarker[]>();
  for (const m of markers) {
    if (m.resource.scheme !== 'file') continue;
    const key = m.resource.toString();
    if (!byFile.has(key)) byFile.set(key, []);
    byFile.get(key)!.push(m);
  }
  for (const list of byFile.values()) {
    list.sort((a, b) => b.severity - a.severity || a.startLineNumber - b.startLineNumber || a.startColumn - b.startColumn);
  }
  return { markers, byFile };
}

function renderProblems() {
  const { markers, byFile } = collectProblems();
  const errors = markers.filter((m) => m.severity === monaco.MarkerSeverity.Error).length;
  const warnings = markers.filter((m) => m.severity === monaco.MarkerSeverity.Warning).length;

  statusProblems.textContent = `⊗ ${errors}  ⚠ ${warnings}`;
  problemsBadge.hidden = markers.length === 0;
  problemsBadge.textContent = String(markers.length);

  problemsBody.replaceChildren();
  if (markers.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'problems-empty';
    empty.textContent = '열린 파일에서 발견된 문제가 없습니다.';
    problemsBody.appendChild(empty);
    return;
  }

  for (const [key, list] of byFile) {
    const uri = monaco.Uri.parse(key);
    const path = uri.fsPath;
    const collapsed = collapsedProblemFiles.has(key);

    const head = document.createElement('div');
    head.className = 'pb-file';
    const rel = rootFolder && isInside(path, rootFolder) ? path.slice(rootFolder.length + 1) : path;
    const slash = rel.lastIndexOf('\\');
    head.innerHTML = `<span class="twisty ${collapsed ? '' : 'open'}">›</span><span class="file-icon ${fileIconClass(path)}"></span><span class="sr-name"></span><span class="sr-dir"></span><span class="sr-count">${list.length}</span>`;
    head.querySelector('.sr-name')!.textContent = baseName(path);
    head.querySelector('.sr-dir')!.textContent = slash > 0 ? rel.slice(0, slash) : '';
    head.onclick = () => {
      if (collapsed) collapsedProblemFiles.delete(key);
      else collapsedProblemFiles.add(key);
      renderProblems();
    };
    problemsBody.appendChild(head);
    if (collapsed) continue;

    for (const m of list) {
      const info = SEV_INFO[m.severity] ?? SEV_INFO[2];
      const row = document.createElement('div');
      row.className = 'pb-item';
      row.title = `${info.label}: ${m.message}`;
      const icon = document.createElement('span');
      icon.className = `pb-icon ${info.cls}`;
      icon.textContent = info.icon;
      const msg = document.createElement('span');
      msg.className = 'pb-msg';
      msg.textContent = m.message.split('\n')[0];
      const src = document.createElement('span');
      src.className = 'pb-src';
      const code = typeof m.code === 'string' ? m.code : m.code?.value;
      src.textContent = `${m.source ?? m.owner}${code ? `(${code})` : ''} [${m.startLineNumber}, ${m.startColumn}]`;
      row.append(icon, msg, src);
      row.onclick = async () => {
        await openPath(path);
        const range = new monaco.Range(m.startLineNumber, m.startColumn, m.endLineNumber, m.endColumn);
        editor.setSelection(range);
        editor.revealRangeInCenterIfOutsideViewport(range);
        editor.focus();
      };
      problemsBody.appendChild(row);
    }
  }
}

let problemsTimer: number | undefined;
monaco.editor.onDidChangeMarkers(() => {
  clearTimeout(problemsTimer);
  problemsTimer = window.setTimeout(renderProblems, 150);
});

function toggleProblems() {
  if (isPanelVisible() && panelView === 'problems') showPanel(false);
  else showPanel(true, 'problems');
}

statusProblems.addEventListener('click', toggleProblems);
commands['toggle-problems'] = toggleProblems;
renderProblems();
