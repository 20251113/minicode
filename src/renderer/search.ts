// 사이드바 뷰 전환(탐색기/검색)과 폴더 전체 검색·바꾸기

// ---------- 뷰 전환 (액티비티 바) ----------

type SideView = 'explorer' | 'search' | 'scm' | 'outline' | 'ai' | 'debug' | 'pkg' | 'history' | 'ext';
let currentView: SideView = 'explorer';
/** 사이드바 뷰가 바뀌면 알림 (개요가 사용) */
const viewChanged = new monaco.Emitter<SideView>();
const isSidebarHidden = () => sidebar.classList.contains('hidden');

function updateActivityBar() {
  document.querySelectorAll<HTMLElement>('#activity-bar .act[data-view]').forEach((b) => {
    b.classList.toggle('active', !isSidebarHidden() && b.dataset.view === currentView);
  });
}

function showView(view: SideView) {
  if (isSidebarHidden()) commands['toggle-sidebar']();
  currentView = view;
  el('view-explorer').hidden = view !== 'explorer';
  el('view-search').hidden = view !== 'search';
  el('view-outline').hidden = view !== 'outline';
  el('view-ai').hidden = view !== 'ai';
  el('view-debug').hidden = view !== 'debug';
  el('view-scm').hidden = view !== 'scm';
  el('view-pkg').hidden = view !== 'pkg';
  el('view-history').hidden = view !== 'history';
  el('view-ext').hidden = view !== 'ext';
  updateActivityBar();
  viewChanged.fire(view);
}

document.querySelectorAll<HTMLElement>('#activity-bar .act[data-view]').forEach((b) => {
  b.addEventListener('click', () => {
    const v = b.dataset.view as SideView;
    // 이미 보고 있는 뷰를 다시 누르면 사이드바를 접는다.
    if (v === currentView && !isSidebarHidden()) {
      commands['toggle-sidebar']();
      updateActivityBar();
    } else {
      showView(v);
      if (v === 'search') focusSearch();
    }
  });
});

// ---------- 검색 ----------

const srQuery = el<HTMLInputElement>('sr-query');
const srReplace = el<HTMLInputElement>('sr-replace');
const srInclude = el<HTMLInputElement>('sr-include');
const srExclude = el<HTMLInputElement>('sr-exclude');
const srSummary = el('sr-summary');
const srResults = el('sr-results');
const srFlags = { caseSensitive: false, wholeWord: false, regex: false };
let srTimer: number | undefined;
let srLast: { query: string; opts: SearchOptions; files: NonNullable<SearchResult['files']> } | null = null;
const srCollapsed = new Set<string>();

function searchOpts(): SearchOptions {
  return { ...srFlags, include: srInclude.value, exclude: srExclude.value };
}

/** main 의 buildRegex 와 같은 규칙 (열린 탭 내용을 바꿀 때 사용) */
function srBuildRegex(query: string, o: SearchOptions) {
  let src = o.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let flags = 'g' + (o.caseSensitive ? '' : 'i');
  if (o.wholeWord) {
    src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
    flags += 'u';
  }
  return new RegExp(src, flags);
}

function srReplaceText(text: string, query: string, o: SearchOptions, replacement: string) {
  const re = srBuildRegex(query, o);
  let count = 0;
  const out = text.replace(re, (m) => {
    count++;
    return o.regex ? m.replace(new RegExp(re.source, re.flags.replace('g', '')), replacement) : replacement;
  });
  return { out, count };
}

function focusSearch() {
  // 편집기에서 한 줄을 선택해 둔 상태면 그 글자로 검색
  const sel = editor.getSelection();
  const model = editor.getModel();
  if (sel && model && !sel.isEmpty() && sel.startLineNumber === sel.endLineNumber) {
    srQuery.value = model.getValueInRange(sel);
    scheduleSearch(0);
  }
  srQuery.focus();
  srQuery.select();
}

function scheduleSearch(delay = 300) {
  clearTimeout(srTimer);
  srTimer = window.setTimeout(runSearch, delay);
}

async function runSearch() {
  const query = srQuery.value;
  srQuery.parentElement!.classList.remove('invalid');
  if (!query) {
    ipc.cancelSearch();
    srLast = null;
    srSummary.textContent = '';
    srResults.replaceChildren();
    return;
  }
  if (!rootFolder) {
    srSummary.textContent = '검색하려면 먼저 폴더를 여세요.';
    srResults.replaceChildren();
    return;
  }
  const opts = searchOpts();
  srSummary.textContent = '검색 중...';
  const res = await ipc.search(rootFolder, query, opts);
  if (res.cancelled || query !== srQuery.value) return;
  if (res.error) {
    srQuery.parentElement!.classList.add('invalid');
    srSummary.textContent = res.error;
    srResults.replaceChildren();
    return;
  }
  srLast = { query, opts, files: mergeDirtyTabs(res.files ?? [], query, opts) };
  const n = srLast.files.length;
  const total = srLast.files.reduce((s, f) => s + f.matches.length, 0);
  srSummary.textContent =
    total === 0
      ? '결과가 없습니다.'
      : `${n}개 파일에서 ${total}개 결과` + (res.truncated ? ' (너무 많아서 일부만 표시)' : '');
  renderSearchResults();
}

/** 저장 안 된 탭은 디스크 대신 편집기 내용으로 검색 결과를 만든다. */
function mergeDirtyTabs(files: NonNullable<SearchResult['files']>, query: string, opts: SearchOptions) {
  if (!rootFolder) return files;
  const out = [...files];
  const filtered = !!(opts.include.trim() || opts.exclude.trim());
  for (const t of tabs) {
    if (!t.path || !isDirty(t) || !isInside(t.path, rootFolder)) continue;
    const idx = out.findIndex((f) => samePath(f.path, t.path!));
    if (idx < 0 && filtered) continue; // 필터 조건은 디스크 결과에 있던 파일만 확실히 안다
    const re = srBuildRegex(query, opts);
    const matches: SearchMatch[] = [];
    t.model.getLinesContent().forEach((line, i) => {
      re.lastIndex = 0;
      let m: RegExpExecArray | null;
      while ((m = re.exec(line))) {
        if (!m[0].length) {
          re.lastIndex++;
          continue;
        }
        matches.push({ line: i + 1, col: m.index + 1, length: m[0].length, text: line });
      }
    });
    const rel = t.path.slice(rootFolder.length + 1).replace(/\\/g, '/');
    if (idx >= 0) {
      if (matches.length) out[idx] = { ...out[idx], matches };
      else out.splice(idx, 1);
    } else if (matches.length) {
      out.push({ path: t.path, rel, matches });
    }
  }
  return out;
}

// 편집기에서 글자를 고치면 (검색 중일 때) 결과도 갱신
let srEditTimer: number | undefined;
eachEditor((ed) => ed.onDidChangeModelContent(() => {
  if (ed !== editor || !srLast || currentView !== 'search' || isSidebarHidden()) return;
  clearTimeout(srEditTimer);
  srEditTimer = window.setTimeout(runSearch, 600);
}));

function renderSearchResults() {
  srResults.replaceChildren();
  if (!srLast) return;
  const replacing = !el('sr-replace-wrap').hidden;
  const rep = srReplace.value;

  for (const f of srLast.files) {
    const fileRow = document.createElement('div');
    fileRow.className = 'sr-file';
    fileRow.title = f.path;
    const collapsed = srCollapsed.has(f.path);
    const slash = f.rel.lastIndexOf('/');
    fileRow.innerHTML = `
      <span class="twisty ${collapsed ? '' : 'open'}">›</span>
      <span class="file-icon ${fileIconClass(f.rel)}"></span>
      <span class="sr-name"></span><span class="sr-dir"></span>
      <span class="spacer"></span>
      ${replacing ? '<button class="sr-file-replace" title="이 파일에서 모두 바꾸기">⇄</button>' : ''}
      <span class="sr-count">${f.matches.length}</span>`;
    fileRow.querySelector('.sr-name')!.textContent = f.rel.slice(slash + 1);
    fileRow.querySelector('.sr-dir')!.textContent = slash > 0 ? f.rel.slice(0, slash) : '';
    fileRow.onclick = () => {
      if (srCollapsed.has(f.path)) srCollapsed.delete(f.path);
      else srCollapsed.add(f.path);
      renderSearchResults();
    };
    fileRow.querySelector<HTMLElement>('.sr-file-replace')?.addEventListener('click', (e) => {
      e.stopPropagation();
      replaceInFiles([f.path]);
    });
    srResults.appendChild(fileRow);
    if (collapsed) continue;

    for (const m of f.matches) {
      const row = document.createElement('div');
      row.className = 'sr-match';
      const start = m.col - 1;
      // 줄이 길면 매치 주변만 보여준다.
      const from = Math.max(0, start - 30);
      const before = (from > 0 ? '…' : '') + m.text.slice(from, start).trimStart();
      const hit = m.text.slice(start, start + m.length);
      const after = m.text.slice(start + m.length, start + m.length + 200);

      const b = document.createElement('span');
      b.textContent = before;
      const mark = document.createElement(replacing ? 'del' : 'mark');
      mark.textContent = hit;
      row.append(b, mark);
      if (replacing) {
        const ins = document.createElement('ins');
        try {
          ins.textContent = srLast.opts.regex
            ? hit.replace(srBuildRegex(srLast.query, { ...srLast.opts }), rep)
            : rep;
        } catch {
          ins.textContent = rep;
        }
        row.appendChild(ins);
      }
      const a = document.createElement('span');
      a.textContent = after;
      row.appendChild(a);
      row.title = `${m.line}번째 줄: ${m.text.trim()}`;
      row.onclick = () => openMatch(f.path, m);
      srResults.appendChild(row);
    }
  }
}

async function openMatch(path: string, m: SearchMatch) {
  await openPath(path);
  const range = new monaco.Range(m.line, m.col, m.line, m.col + m.length);
  editor.setSelection(range);
  editor.revealRangeInCenterIfOutsideViewport(range);
  editor.focus();
}

async function replaceInFiles(paths: string[]) {
  if (!srLast) return;
  const { query, opts } = srLast;
  const rep = srReplace.value;
  const files = srLast.files.filter((f) => paths.some((p) => samePath(p, f.path)));
  const count = files.reduce((n, f) => n + f.matches.length, 0);
  if (!count) return;
  const msg =
    files.length === 1
      ? `'${baseName(files[0].path)}'의 ${count}개 항목을 '${rep}'(으)로 바꿀까요?`
      : `${files.length}개 파일의 ${count}개 항목을 '${rep}'(으)로 바꿀까요?`;
  if (!confirm(msg + '\n\n열려 있는 파일은 편집기에서 바뀌고(Ctrl+Z로 되돌리기 가능), 나머지는 바로 저장됩니다.')) return;

  for (const f of files) {
    const tab = findTabByPath(f.path);
    try {
      if (tab) {
        // 열린 파일은 편집기 모델을 바꿔서 되돌리기가 가능하게 한다.
        const { out, count: c } = srReplaceText(tab.model.getValue(), query, opts, rep);
        if (c) tab.model.pushEditOperations([], [{ range: tab.model.getFullModelRange(), text: out }], () => null);
      } else {
        await ipc.replaceInFile(f.path, query, opts, rep);
      }
    } catch (err) {
      alert(`'${baseName(f.path)}'을(를) 바꾸지 못했습니다.\n${err}`);
    }
  }
  renderTabs();
  await runSearch();
}

// ---------- 이벤트 ----------

srQuery.addEventListener('input', () => scheduleSearch());
srQuery.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') scheduleSearch(0);
  if (e.key === 'Escape') {
    srQuery.value = '';
    scheduleSearch(0);
  }
});
srReplace.addEventListener('input', () => renderSearchResults());
srReplace.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && e.ctrlKey && srLast) replaceInFiles(srLast.files.map((f) => f.path));
});
srInclude.addEventListener('input', () => scheduleSearch());
srExclude.addEventListener('input', () => scheduleSearch());

for (const [id, key] of [
  ['sr-case', 'caseSensitive'],
  ['sr-word', 'wholeWord'],
  ['sr-regex', 'regex'],
] as const) {
  const b = el(id);
  b.addEventListener('click', () => {
    srFlags[key] = !srFlags[key];
    b.classList.toggle('on', srFlags[key]);
    scheduleSearch(0);
    srQuery.focus();
  });
}

el('sr-toggle-replace').addEventListener('click', () => {
  const wrap = el('sr-replace-wrap');
  wrap.hidden = !wrap.hidden;
  el('sr-toggle-replace').classList.toggle('open', !wrap.hidden);
  renderSearchResults();
  if (!wrap.hidden) srReplace.focus();
});
el('sr-replace-all').addEventListener('click', () => {
  if (srLast) replaceInFiles(srLast.files.map((f) => f.path));
});
el('sr-more').addEventListener('click', () => {
  el('sr-filters').hidden = !el('sr-filters').hidden;
});
el('sr-clear').addEventListener('click', () => {
  srQuery.value = '';
  scheduleSearch(0);
  srQuery.focus();
});
el('sr-collapse').addEventListener('click', () => {
  if (!srLast) return;
  const allCollapsed = srLast.files.every((f) => srCollapsed.has(f.path));
  srLast.files.forEach((f) => (allCollapsed ? srCollapsed.delete(f.path) : srCollapsed.add(f.path)));
  renderSearchResults();
});

// 파일이 바뀌면 (검색 뷰가 보일 때만) 결과를 다시 계산
ipc.onFsChanged(() => {
  if (currentView === 'search' && !isSidebarHidden() && srQuery.value) scheduleSearch(500);
});

Object.assign(commands, {
  'show-explorer': () => showView('explorer'),
  'show-search': () => {
    showView('search');
    focusSearch();
  },
});

// Ctrl+B 로 사이드바를 접고 펼 때도 액티비티 바 표시를 맞춘다.
{
  const toggle = commands['toggle-sidebar'];
  commands['toggle-sidebar'] = () => {
    toggle();
    updateActivityBar();
  };
}
