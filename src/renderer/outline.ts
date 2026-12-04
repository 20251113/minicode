// 개요 보기: 현재 파일의 클래스, 함수, 변수 (마크다운은 제목) 를 나무 모양으로 보여 준다.
// 기호 목록은 언어 서버 → TypeScript/JavaScript 내장 분석기 → 마크다운 제목 순서로 구한다.

interface OutlineSymbol {
  name: string;
  detail?: string;
  /** LSP SymbolKind (1부터) */
  kind: number;
  range: monaco.Range;
  selectionRange: monaco.Range;
  children: OutlineSymbol[];
}

const outlineList = el('outline-list');
const outlineFilter = el<HTMLInputElement>('outline-filter');
const outlineCollapsed = new Set<string>();
let outlineSymbols: OutlineSymbol[] = [];
let outlineModel: monaco.editor.ITextModel | null = null;
let outlineSeq = 0;
let outlineTimer: number | undefined;
let outlineRows: { sym: OutlineSymbol; row: HTMLElement }[] = [];

/** 종류 → [아이콘 글자, 색 이름, 설명] */
function symbolIcon(kind: number): [string, string, string] {
  switch (kind) {
    case 5: return ['C', 'orange', '클래스'];
    case 11: return ['I', 'orange', '인터페이스'];
    case 23: return ['S', 'orange', '구조체'];
    case 10: return ['E', 'orange', '열거형'];
    case 22: return ['e', 'blue', '열거형 멤버'];
    case 6: return ['m', 'purple', '메서드'];
    case 9: return ['ƒ', 'purple', '생성자'];
    case 12: return ['ƒ', 'purple', '함수'];
    case 7: return ['p', 'blue', '속성'];
    case 8: return ['f', 'blue', '필드'];
    case 13: return ['x', 'blue', '변수'];
    case 14: return ['c', 'blue', '상수'];
    case 2: case 3: case 4: return ['{}', 'gray', '모듈'];
    case 15: return ['#', 'gray', '제목'];
    case 26: return ['T', 'orange', '타입 매개변수'];
    default: return ['•', 'gray', '기호'];
  }
}

// ---------- 기호 구하기 ----------

/** TypeScript 분석기의 종류 이름 → LSP SymbolKind */
const TS_KINDS: Record<string, number> = {
  module: 2, class: 5, method: 6, property: 7, getter: 7, setter: 7, constructor: 9, enum: 10,
  interface: 11, function: 12, 'local function': 12, var: 13, let: 13, 'local var': 13, parameter: 13,
  const: 14, 'enum member': 22, type: 26, alias: 13,
};

async function tsSymbols(model: monaco.editor.ITextModel): Promise<OutlineSymbol[] | null> {
  const ts = (monaco.languages as any).typescript;
  if (!ts) return null;
  const lang = model.getLanguageId();
  const getWorker = lang === 'typescript' ? ts.getTypeScriptWorker : ts.getJavaScriptWorker;
  const worker = await (await getWorker())(model.uri);
  const tree = await worker.getNavigationTree(model.uri.toString());
  if (!tree || model.isDisposed()) return null;
  const toRange = (span: { start: number; length: number }) => {
    const a = model.getPositionAt(span.start);
    const b = model.getPositionAt(span.start + span.length);
    return new monaco.Range(a.lineNumber, a.column, b.lineNumber, b.column);
  };
  const conv = (n: any): OutlineSymbol => ({
    name: n.text,
    kind: TS_KINDS[n.kind] ?? 13,
    range: toRange(n.spans[0]),
    selectionRange: toRange(n.nameSpan ?? n.spans[0]),
    children: (n.childItems ?? []).filter((c: any) => c.kind !== 'alias').map(conv),
  });
  return (tree.childItems ?? []).map(conv);
}

/** 마크다운 제목(#) 으로 목차 만들기 */
function markdownSymbols(model: monaco.editor.ITextModel): OutlineSymbol[] {
  const roots: OutlineSymbol[] = [];
  const stack: { level: number; sym: OutlineSymbol }[] = [];
  let fence: string | null = null;
  const lines = model.getLinesContent();
  const last = lines.length;
  lines.forEach((line, i) => {
    const f = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
    if (f) {
      if (!fence) fence = f[1][0];
      else if (f[1][0] === fence) fence = null;
      return;
    }
    if (fence) return;
    const m = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(line);
    if (!m) return;
    const level = m[1].length;
    const ln = i + 1;
    const sym: OutlineSymbol = {
      name: m[2],
      kind: 15,
      range: new monaco.Range(ln, 1, last, model.getLineMaxColumn(last)),
      selectionRange: new monaco.Range(ln, 1, ln, line.length + 1),
      children: [],
    };
    while (stack.length && stack[stack.length - 1].level >= level) {
      const done = stack.pop()!.sym;
      done.range = new monaco.Range(done.range.startLineNumber, 1, ln - 1, model.getLineMaxColumn(Math.max(1, ln - 1)));
    }
    (stack.length ? stack[stack.length - 1].sym.children : roots).push(sym);
    stack.push({ level, sym });
  });
  return roots;
}

async function getOutline(model: monaco.editor.ITextModel): Promise<OutlineSymbol[] | null> {
  const lang = model.getLanguageId();
  if (lang === 'markdown') return markdownSymbols(model);
  if (lang === 'typescript' || lang === 'javascript') return tsSymbols(model).catch(() => null);
  return lspDocumentSymbols(model);
}

// ---------- 그리기 ----------

const outlineVisible = () => currentView === 'outline' && !isSidebarHidden();

async function refreshOutline() {
  if (!outlineVisible()) return;
  const seq = ++outlineSeq;
  const t = activeTab();
  outlineModel = t?.model ?? null;
  if (!t) {
    outlineSymbols = [];
    return renderOutline('열린 파일이 없습니다.');
  }
  const syms = await getOutline(t.model);
  if (seq !== outlineSeq) return; // 그새 다른 파일로 바뀜
  outlineSymbols = syms ?? [];
  if (syms) return renderOutline(syms.length ? '' : '이 파일에는 기호가 없습니다.');
  const server = serverFor(t.model.getLanguageId());
  renderOutline(
    server && lspMissing.has(server)
      ? '언어 서버가 없어서 개요를 만들 수 없습니다. 아래 상태 표시줄에서 설치하세요.'
      : server
        ? '언어 서버가 준비되는 중입니다...'
        : '이 파일 형식은 개요를 지원하지 않습니다.',
  );
}

function scheduleOutline(ms = 400) {
  clearTimeout(outlineTimer);
  outlineTimer = window.setTimeout(refreshOutline, ms);
}

function renderOutline(emptyMessage = '') {
  outlineList.replaceChildren();
  outlineRows = [];
  const q = outlineFilter.value.trim().toLowerCase();
  const matches = (s: OutlineSymbol): boolean => !q || s.name.toLowerCase().includes(q) || s.children.some(matches);

  const add = (s: OutlineSymbol, depth: number, parentKey: string) => {
    if (!matches(s)) return;
    const key = `${parentKey}/${s.name}`;
    const collapsed = !q && outlineCollapsed.has(key);
    const row = document.createElement('div');
    row.className = 'ol-row';
    row.style.paddingLeft = `${8 + depth * 14}px`;
    const [glyph, color, label] = symbolIcon(s.kind);
    const twisty = document.createElement('span');
    twisty.className = 'twisty' + (s.children.length ? (collapsed ? '' : ' open') : ' none');
    twisty.textContent = '›';
    const icon = document.createElement('span');
    icon.className = `ol-icon ${color}`;
    icon.textContent = glyph;
    icon.title = label;
    const name = document.createElement('span');
    name.className = 'ol-name';
    name.textContent = s.name;
    row.append(twisty, icon, name);
    if (s.detail) {
      const d = document.createElement('span');
      d.className = 'ol-detail';
      d.textContent = s.detail;
      row.appendChild(d);
    }
    row.title = `${label}: ${s.name} (${s.selectionRange.startLineNumber}번째 줄)`;
    twisty.onclick = (e) => {
      e.stopPropagation();
      if (collapsed) outlineCollapsed.delete(key);
      else outlineCollapsed.add(key);
      renderOutline(emptyMessage);
    };
    row.onclick = () => revealSymbol(s);
    outlineList.appendChild(row);
    outlineRows.push({ sym: s, row });
    if (!collapsed) for (const c of s.children) add(c, depth + 1, key);
  };
  for (const s of outlineSymbols) add(s, 0, '');

  if (!outlineList.children.length) {
    const p = document.createElement('div');
    p.className = 'ol-empty';
    p.textContent = q ? '일치하는 기호가 없습니다.' : emptyMessage;
    outlineList.appendChild(p);
  }
  highlightOutline();
}

function revealSymbol(s: OutlineSymbol) {
  const t = activeTab();
  if (!t || t.model !== outlineModel) return;
  const r = s.selectionRange;
  editor.setSelection(new monaco.Range(r.startLineNumber, r.startColumn, r.startLineNumber, r.startColumn));
  editor.revealRangeInCenterIfOutsideViewport(s.range.startLineNumber === r.startLineNumber ? r : new monaco.Range(r.startLineNumber, 1, r.startLineNumber, 1));
  editor.focus();
}

/** 커서가 있는 기호를 표시 */
function highlightOutline() {
  const pos = editor.getModel() === outlineModel ? editor.getPosition() : null;
  let best: HTMLElement | null = null;
  let bestSize = Infinity;
  for (const { sym, row } of outlineRows) {
    row.classList.remove('current');
    if (!pos || !sym.range.containsPosition(pos)) continue;
    const size = sym.range.endLineNumber - sym.range.startLineNumber;
    if (size <= bestSize) {
      best = row;
      bestSize = size;
    }
  }
  if (best) {
    best.classList.add('current');
    const box = outlineList.getBoundingClientRect();
    const r = best.getBoundingClientRect();
    if (r.top < box.top || r.bottom > box.bottom) best.scrollIntoView({ block: 'nearest' });
  }
}

// ---------- 연결 ----------

viewChanged.event((v) => v === 'outline' && refreshOutline());
activeChanged.event(() => {
  if (activeTab()?.model !== outlineModel) scheduleOutline(50);
});
eachEditor((ed) => {
  ed.onDidChangeModelContent(() => ed === editor && scheduleOutline(600));
  ed.onDidChangeCursorPosition(() => ed === editor && outlineVisible() && highlightOutline());
});
lspAnalyzed.event((server) => {
  const t = activeTab();
  if (t && serverFor(t.model.getLanguageId()) === server) scheduleOutline(200);
});
outlineFilter.addEventListener('input', () => renderOutline());
outlineFilter.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    outlineFilter.value = '';
    renderOutline();
  }
});
el('ol-collapse').onclick = () => {
  // 하나라도 펼쳐져 있으면 모두 접고, 아니면 모두 펼친다.
  const keys: string[] = [];
  const walk = (list: OutlineSymbol[], parent: string) =>
    list.forEach((s) => {
      const k = `${parent}/${s.name}`;
      if (s.children.length) keys.push(k);
      walk(s.children, k);
    });
  walk(outlineSymbols, '');
  const anyOpen = keys.some((k) => !outlineCollapsed.has(k));
  keys.forEach((k) => (anyOpen ? outlineCollapsed.add(k) : outlineCollapsed.delete(k)));
  renderOutline();
};

commands['show-outline'] = () => showView('outline');
