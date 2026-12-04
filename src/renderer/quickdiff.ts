// 편집기 줄 옆 Git 변경 표시 (추가: 초록, 수정: 파랑, 삭제: 빨강 삼각형)와
// 병합 충돌(<<<<<<< ======= >>>>>>>) 해결 버튼.
// 막대를 누르면 원래 내용을 보여 주고, 그 부분만 되돌릴 수 있다.

interface Hunk {
  /** 원래(스테이지된) 내용에서 시작 줄 (0부터) 과 줄 수 */
  os: number;
  oc: number;
  /** 지금 내용에서 시작 줄 (0부터) 과 줄 수 */
  ms: number;
  mc: number;
}

/** 줄 단위 차이 (Myers). 앞뒤 같은 줄은 먼저 잘라 내서 빠르다. */
function diffLines(a: string[], b: string[]): Hunk[] {
  let s = 0;
  while (s < a.length && s < b.length && a[s] === b[s]) s++;
  let ea = a.length;
  let eb = b.length;
  while (ea > s && eb > s && a[ea - 1] === b[eb - 1]) {
    ea--;
    eb--;
  }
  const A = a.slice(s, ea);
  const B = b.slice(s, eb);
  const N = A.length;
  const M = B.length;
  if (!N && !M) return [];
  if (!N || !M) return [{ os: s, oc: N, ms: s, mc: M }];

  const max = N + M;
  const off = max;
  const v = new Int32Array(2 * max + 2);
  const trace: Int32Array[] = [];
  let found = false;
  for (let d = 0; d <= max && !found; d++) {
    if (d > 2000) return [{ os: s, oc: N, ms: s, mc: M }]; // 너무 많이 다르면 통째로 하나
    trace.push(v.slice());
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && A[x] === B[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= N && y >= M) {
        found = true;
        break;
      }
    }
  }
  // 되짚어 가며 지운 줄/넣은 줄 표시
  const delA = new Uint8Array(N);
  const insB = new Uint8Array(M);
  let x = N;
  let y = M;
  for (let d = trace.length - 1; d > 0; d--) {
    const vv = trace[d];
    const k = x - y;
    const prevK = k === -d || (k !== d && vv[off + k - 1] < vv[off + k + 1]) ? k + 1 : k - 1;
    const prevX = vv[off + prevK];
    const prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      x--;
      y--;
    }
    if (x === prevX) insB[prevY] = 1;
    else delA[prevX] = 1;
    x = prevX;
    y = prevY;
  }
  // 묶어서 덩어리(hunk)로
  const hunks: Hunk[] = [];
  let i = 0;
  let j = 0;
  while (i < N || j < M) {
    if (i < N && j < M && !delA[i] && !insB[j]) {
      i++;
      j++;
      continue;
    }
    const h = { os: s + i, oc: 0, ms: s + j, mc: 0 };
    let moved = true;
    while (moved) {
      moved = false;
      while (i < N && delA[i]) {
        i++;
        h.oc++;
        moved = true;
      }
      while (j < M && insB[j]) {
        j++;
        h.mc++;
        moved = true;
      }
    }
    if (!h.oc && !h.mc) {
      // 안전장치 (일어나면 안 됨)
      i++;
      j++;
      continue;
    }
    hunks.push(h);
  }
  return hunks;
}

// ---------- 원래 내용 (Git 스테이지/마지막 커밋) ----------

/** pathKey → 비교 기준 내용 (null: 추적 안 하는 파일 등 표시 안 함) */
const qdBase = new Map<string, Promise<string | null>>();
let qdStatusSig = '';

function qdBaseFor(p: string): Promise<string | null> {
  const key = pathKey(p);
  let pr = qdBase.get(key);
  if (!pr) {
    pr = (async () => {
      const root = gitState.root;
      if (!gitState.isRepo || !root || !key.startsWith(pathKey(root) + '\\')) return null;
      const f = gitState.files?.find((x) => pathKey(x.path) === key);
      if (f && (f.x === '?' || f.x === 'A')) return null; // 새 파일: 전부 추가라 표시하지 않음 (VS Code 와 같음)
      return (await ipc.gitShow(root, p, '')) ?? (await ipc.gitShow(root, p, 'HEAD'));
    })();
    qdBase.set(key, pr);
  }
  return pr;
}

// ---------- 표시 ----------

const qdState = new Map<monaco.editor.IStandaloneCodeEditor, { deco: monaco.editor.IEditorDecorationsCollection; hunks: Hunk[]; base: string[]; zone?: string; timer?: number }>();

function qdState_(ed: monaco.editor.IStandaloneCodeEditor) {
  let st = qdState.get(ed);
  if (!st) {
    st = { deco: ed.createDecorationsCollection(), hunks: [], base: [] };
    qdState.set(ed, st);
  }
  return st;
}

async function qdUpdate(ed: monaco.editor.IStandaloneCodeEditor) {
  const st = qdState_(ed);
  const model = ed.getModel();
  const t = model ? tabs.find((x) => x.model === model && x.path) : undefined;
  if (!model || !t?.path || t.kind === 'image' || model.getLineCount() > 20000) {
    st.deco.clear();
    st.hunks = [];
    return;
  }
  const base = await qdBaseFor(t.path);
  if (ed.getModel() !== model || model.isDisposed()) return;
  if (base === null) {
    st.deco.clear();
    st.hunks = [];
    return;
  }
  const a = base.replace(/\r\n/g, '\n').split('\n');
  const b = model.getLinesContent();
  if (a.length && a[a.length - 1] === '' && !(b.length && b[b.length - 1] === '')) a.pop(); // 마지막 줄바꿈 차이 무시
  const hunks = diffLines(a, b);
  st.hunks = hunks;
  st.base = a;
  const decos: monaco.editor.IModelDeltaDecoration[] = [];
  for (const h of hunks) {
    if (h.mc === 0) {
      const line = Math.max(1, h.ms);
      decos.push({
        range: new monaco.Range(line, 1, line, 1),
        options: {
          linesDecorationsClassName: h.ms === 0 ? 'qd-deleted qd-top' : 'qd-deleted',
          overviewRuler: { color: '#c74e39', position: monaco.editor.OverviewRulerLane.Left },
        },
      });
    } else {
      const kind = h.oc === 0 ? 'added' : 'modified';
      decos.push({
        range: new monaco.Range(h.ms + 1, 1, h.ms + h.mc, 1),
        options: {
          isWholeLine: true,
          linesDecorationsClassName: `qd-${kind}`,
          overviewRuler: { color: kind === 'added' ? '#587c0c' : '#1b81a8', position: monaco.editor.OverviewRulerLane.Left },
        },
      });
    }
  }
  st.deco.set(decos);
}

function qdSchedule(ed: monaco.editor.IStandaloneCodeEditor, ms = 250) {
  const st = qdState_(ed);
  clearTimeout(st.timer);
  st.timer = window.setTimeout(() => qdUpdate(ed), ms);
}

function qdUpdateAll() {
  for (const g of groups) qdSchedule(g.editor, 50);
}

/** Git 상태가 바뀌면 기준 내용을 다시 읽는다 (git.ts 의 renderGit 이 부른다) */
function qdOnGitChanged() {
  const sig = JSON.stringify([gitState.root, gitState.branch, gitState.files?.map((f) => f.path + f.x + f.y)]);
  if (sig === qdStatusSig) return;
  qdStatusSig = sig;
  qdBase.clear();
  qdUpdateAll();
}

// ---------- 막대를 누르면: 원래 내용 보기 / 되돌리기 ----------

function qdHunkAt(st: { hunks: Hunk[] }, line: number) {
  return st.hunks.find((h) => (h.mc === 0 ? Math.max(1, h.ms) === line : line >= h.ms + 1 && line <= h.ms + h.mc));
}

function qdClosePeek(ed: monaco.editor.IStandaloneCodeEditor) {
  const st = qdState_(ed);
  if (st.zone) {
    const id = st.zone;
    ed.changeViewZones((acc) => acc.removeZone(id));
    st.zone = undefined;
  }
}

function qdShowPeek(ed: monaco.editor.IStandaloneCodeEditor, h: Hunk) {
  qdClosePeek(ed);
  const st = qdState_(ed);
  const model = ed.getModel()!;
  const orig = st.base.slice(h.os, h.os + h.oc);
  const box = document.createElement('div');
  box.className = 'qd-peek';
  const head = document.createElement('div');
  head.className = 'qd-peek-head';
  const title = document.createElement('span');
  title.textContent = h.oc === 0 ? `추가된 줄 ${h.mc}개` : h.mc === 0 ? `지워진 줄 ${h.oc}개 (원래 내용)` : `바뀐 부분 — 원래 내용 ${h.oc}줄`;
  const btn = (label: string, fn: () => void, cls = '') => {
    const b = document.createElement('button');
    b.textContent = label;
    b.className = cls;
    b.onclick = (e) => {
      e.stopPropagation();
      fn();
    };
    return b;
  };
  const revert = btn('↶ 이 부분 되돌리기', () => {
    // 지금 내용 [ms, ms+mc) 을 원래 줄들로 바꾼다
    const eol = model.getEOL();
    let range: monaco.Range;
    let text: string;
    if (h.mc === 0) {
      // 지워진 줄 다시 넣기: ms 줄 뒤에
      if (h.ms === 0) {
        range = new monaco.Range(1, 1, 1, 1);
        text = orig.join(eol) + eol;
      } else {
        const col = model.getLineMaxColumn(h.ms);
        range = new monaco.Range(h.ms, col, h.ms, col);
        text = eol + orig.join(eol);
      }
    } else if (h.oc === 0) {
      // 추가된 줄 지우기
      const last = h.ms + h.mc;
      range =
        last < model.getLineCount()
          ? new monaco.Range(h.ms + 1, 1, last + 1, 1)
          : h.ms > 0
            ? new monaco.Range(h.ms, model.getLineMaxColumn(h.ms), last, model.getLineMaxColumn(last))
            : new monaco.Range(1, 1, last, model.getLineMaxColumn(last));
      text = '';
    } else {
      const last = h.ms + h.mc;
      range = new monaco.Range(h.ms + 1, 1, last, model.getLineMaxColumn(last));
      text = orig.join(eol);
    }
    qdClosePeek(ed);
    ed.pushUndoStop();
    ed.executeEdits('quickdiff-revert', [{ range, text, forceMoveMarkers: true }]);
    ed.pushUndoStop();
    ed.focus();
  }, 'primary');
  const close = btn('✕', () => qdClosePeek(ed));
  close.title = '닫기 (Esc)';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  head.append(title, spacer, revert, close);
  const pre = document.createElement('pre');
  pre.className = 'qd-peek-body';
  if (orig.length) {
    const lang = model.getLanguageId();
    pre.textContent = orig.join('\n');
    monaco.editor.colorize(orig.join('\n'), lang, { tabSize: model.getOptions().tabSize }).then((html) => (pre.innerHTML = html));
  } else {
    pre.textContent = '(원래는 없던 줄입니다)';
    pre.classList.add('empty');
  }
  box.append(head, pre);
  const shown = Math.min(Math.max(orig.length, 1), 15);
  ed.changeViewZones((acc) => {
    st.zone = acc.addZone({
      afterLineNumber: h.mc === 0 ? Math.max(0, h.ms) : h.ms + h.mc,
      heightInLines: shown + 2,
      domNode: box,
      suppressMouseDown: true,
    });
  });
}

eachEditor((ed) => {
  ed.onDidChangeModelContent(() => qdSchedule(ed));
  ed.onDidChangeModel(() => {
    qdClosePeek(ed);
    qdSchedule(ed, 30);
  });
  ed.onMouseDown((e) => {
    if (e.target.type !== monaco.editor.MouseTargetType.GUTTER_LINE_DECORATIONS) return;
    const line = e.target.position?.lineNumber;
    if (!line) return;
    const st = qdState_(ed);
    const h = qdHunkAt(st, line);
    if (!h) return;
    if (st.zone) qdClosePeek(ed);
    else qdShowPeek(ed, h);
  });
  ed.onKeyDown((e) => {
    if (e.keyCode === monaco.KeyCode.Escape && qdState_(ed).zone) qdClosePeek(ed);
  });
  qdSchedule(ed, 100);
});

// ---------- 병합 충돌 ----------

interface Conflict {
  start: number; // <<<<<<< 줄 (1부터)
  sep: number; // ======= 줄
  base?: number; // ||||||| 줄 (diff3)
  end: number; // >>>>>>> 줄
  current: string; // <<<<<<< 뒤 이름 (예: HEAD)
  incoming: string; // >>>>>>> 뒤 이름 (예: feature)
}

function findConflicts(model: monaco.editor.ITextModel): Conflict[] {
  const out: Conflict[] = [];
  const n = model.getLineCount();
  if (n > 50000) return out;
  let cur: Partial<Conflict> | null = null;
  for (let i = 1; i <= n; i++) {
    const l = model.getLineContent(i);
    if (l.startsWith('<<<<<<<')) cur = { start: i, current: l.slice(7).trim() };
    else if (cur && l.startsWith('|||||||') && !cur.sep) cur.base = i;
    else if (cur && l.startsWith('=======') && !cur.sep) cur.sep = i;
    else if (cur && cur.sep && l.startsWith('>>>>>>>')) {
      cur.end = i;
      cur.incoming = l.slice(7).trim();
      out.push(cur as Conflict);
      cur = null;
    }
  }
  return out;
}

function conflictText(model: monaco.editor.ITextModel, from: number, to: number) {
  // from..to 줄 (포함). 비어 있으면 ''
  if (to < from) return '';
  return model.getValueInRange(new monaco.Range(from, 1, to, model.getLineMaxColumn(to)));
}

function resolveConflict(model: monaco.editor.ITextModel, start: number, which: 'current' | 'incoming' | 'both') {
  const c = findConflicts(model).find((x) => x.start === start);
  if (!c) return;
  const curEnd = (c.base ?? c.sep) - 1;
  const current = conflictText(model, c.start + 1, curEnd);
  const incoming = conflictText(model, c.sep + 1, c.end - 1);
  const parts = which === 'current' ? [current] : which === 'incoming' ? [incoming] : [current, incoming];
  const text = parts.filter((p, i) => p !== '' || parts.length === 1 || i === 0).join(model.getEOL());
  const ed = groups.map((g) => g.editor).find((e) => e.getModel() === model) ?? editor;
  const range = new monaco.Range(c.start, 1, c.end, model.getLineMaxColumn(c.end));
  ed.pushUndoStop();
  ed.executeEdits('merge-resolve', [{ range, text, forceMoveMarkers: true }]);
  ed.pushUndoStop();
  if (!findConflicts(model).length) toast('모든 충돌을 해결했습니다. 저장한 뒤 소스 제어에서 스테이지(+)하고 커밋하세요.');
}

monaco.editor.registerCommand('mini.mergeResolve', (_acc: unknown, uri: string, start: number, which: 'current' | 'incoming' | 'both') => {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri));
  if (model) resolveConflict(model, start, which);
});

const conflictLensEmitter = new monaco.Emitter<monaco.languages.CodeLensProvider>();
const conflictLensProvider: monaco.languages.CodeLensProvider = {
  onDidChange: conflictLensEmitter.event,
  provideCodeLenses(model) {
    const lenses: monaco.languages.CodeLens[] = [];
    for (const c of findConflicts(model)) {
      const range = new monaco.Range(c.start, 1, c.start, 1);
      const arg = (which: string) => [model.uri.toString(), c.start, which];
      // HEAD 는 지금 브랜치 이름으로 보여 준다
      const cur = c.current === 'HEAD' && gitState.branch ? gitState.branch : c.current;
      const inc = /^[0-9a-f]{7,40}$/i.test(c.incoming) ? '원격' : c.incoming;
      lenses.push(
        { range, command: { id: 'mini.mergeResolve', title: `✔ 지금 쪽 남기기${cur ? ` (${cur})` : ''}`, arguments: arg('current') } },
        { range, command: { id: 'mini.mergeResolve', title: `✔ 들어온 쪽 남기기${inc ? ` (${inc})` : ''}`, arguments: arg('incoming') } },
        { range, command: { id: 'mini.mergeResolve', title: '둘 다 남기기', arguments: arg('both') } },
        { range, command: { id: 'mini.mergeAi', title: 'AI로 합치기 ✨', arguments: [] } },
      );
    }
    return { lenses, dispose() {} };
  },
};
// 모든 언어에 등록 (나중에 추가되는 언어 포함)
const conflictLangs = new Set<string>();
function registerConflictLens(lang: string) {
  if (conflictLangs.has(lang)) return;
  conflictLangs.add(lang);
  monaco.languages.registerCodeLensProvider(lang, conflictLensProvider);
}
for (const l of monaco.languages.getLanguages()) registerConflictLens(l.id);
monaco.editor.onDidCreateModel((m) => registerConflictLens(m.getLanguageId()));

// 충돌 부분 색칠
const conflictDecos = new Map<monaco.editor.IStandaloneCodeEditor, monaco.editor.IEditorDecorationsCollection>();
function colorConflicts(ed: monaco.editor.IStandaloneCodeEditor) {
  const model = ed.getModel();
  let col = conflictDecos.get(ed);
  if (!col) conflictDecos.set(ed, (col = ed.createDecorationsCollection()));
  if (!model) return col.clear();
  const decos: monaco.editor.IModelDeltaDecoration[] = [];
  const whole = (from: number, to: number, cls: string, ruler?: string) =>
    to >= from &&
    decos.push({
      range: new monaco.Range(from, 1, to, 1),
      options: { isWholeLine: true, className: cls, ...(ruler ? { overviewRuler: { color: ruler, position: monaco.editor.OverviewRulerLane.Full } } : {}) },
    });
  for (const c of findConflicts(model)) {
    whole(c.start, c.start, 'mc-current-head');
    whole(c.start + 1, (c.base ?? c.sep) - 1, 'mc-current', '#2ea04399');
    if (c.base) whole(c.base, c.sep - 1, 'mc-base');
    whole(c.sep, c.sep, 'mc-sep');
    whole(c.sep + 1, c.end - 1, 'mc-incoming', '#1f6feb99');
    whole(c.end, c.end, 'mc-incoming-head');
  }
  col.set(decos);
}
eachEditor((ed) => {
  let t = 0;
  const run = () => {
    clearTimeout(t);
    t = window.setTimeout(() => {
      colorConflicts(ed);
      conflictLensEmitter.fire(conflictLensProvider);
    }, 200);
  };
  ed.onDidChangeModelContent(run);
  ed.onDidChangeModel(run);
  run();
});
