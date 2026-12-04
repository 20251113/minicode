// Python 디버거 (debugpy, Debug Adapter Protocol)
// - 중단점: 줄 번호 왼쪽 클릭 / F9. 파일을 고쳐도 줄을 따라 움직이고, 앱을 다시 켜도 남는다.
// - F5 시작/계속, F10 건너뛰기, F11 한 단계씩, Shift+F11 나가기, Shift+F5 중지, Ctrl+Shift+F5 다시 시작
// - 변수/조사식/호출 스택/중단점 보기, 디버그 콘솔(식 계산), 멈췄을 때 마우스를 올리면 값 보기
// - 프로그램은 터미널에서 실행되므로 input() 도 그대로 쓸 수 있다 (runInTerminal).

interface DapFrame {
  id: number;
  name: string;
  line: number;
  column: number;
  source?: { path?: string; name?: string };
}
interface DapVariable {
  name: string;
  value: string;
  type?: string;
  variablesReference: number;
}

type DbgState = 'starting' | 'running' | 'stopped';

interface DebugSession {
  state: DbgState;
  seq: number;
  pending: Map<number, { resolve: (body: any) => void; reject: (err: Error) => void }>;
  program: string;
  cwd: string;
  threadId: number | null;
  frames: DapFrame[];
  frameIndex: number;
  initialized: Promise<void>;
  markInitialized: () => void;
  ending: boolean;
}

let dbg: DebugSession | null = null;
let lastProgram: string | null = null;

const dbgToolbar = el('dbg-toolbar');
const dbgVars = el('dbg-vars');
const dbgStack = el('dbg-stack');
const dbgBps = el('dbg-bps');
const dbgWatch = el('dbg-watch');
const dbgWatchInput = el<HTMLInputElement>('dbg-watch-input');
const dbgConsoleOut = el('dbg-console-out');
const dbgConsoleInput = el<HTMLInputElement>('dbg-console-input');
const statusBar = el('status');

/** settings.pythonCommand 를 실행 파일과 인자로 (예: "py -3") */
const pythonParts = () => (settings.pythonCommand.trim() || 'python').split(/\s+/);

// ---------- DAP 주고받기 ----------

function dapRequest<T = any>(command: string, args?: unknown, timeoutMs = 0): Promise<T> {
  const s = dbg;
  if (!s) return Promise.reject(new Error('디버깅 중이 아닙니다.'));
  const seq = s.seq++;
  return new Promise<T>((resolve, reject) => {
    s.pending.set(seq, { resolve, reject });
    ipc.dbgSend({ seq, type: 'request', command, arguments: args });
    if (timeoutMs) {
      setTimeout(() => {
        if (s.pending.delete(seq)) reject(new Error(`${command}: 응답 없음`));
      }, timeoutMs);
    }
  });
}

function dapRespond(request: any, success: boolean, body?: unknown, message?: string) {
  if (!dbg) return;
  ipc.dbgSend({ seq: dbg.seq++, type: 'response', request_seq: request.seq, command: request.command, success, body, message });
}

ipc.onDbgMessage((msg) => {
  const s = dbg;
  if (!s) return;
  if (msg.type === 'response') {
    const p = s.pending.get(msg.request_seq);
    if (!p) return;
    s.pending.delete(msg.request_seq);
    if (msg.success) p.resolve(msg.body ?? {});
    else p.reject(new Error(msg.body?.error?.format ?? msg.message ?? `${msg.command} 실패`));
  } else if (msg.type === 'event') {
    onDapEvent(msg.event, msg.body ?? {});
  } else if (msg.type === 'request') {
    onDapReverseRequest(msg);
  }
});

ipc.onDbgLog((text) => console.debug('[debugpy]', text));
ipc.onDbgExit(() => {
  if (dbg) endDebugSession();
});

async function onDapReverseRequest(req: any) {
  if (req.command === 'runInTerminal') {
    // 프로그램을 우리 터미널에서 실행 (input() 도 쓸 수 있게)
    const a = req.arguments ?? {};
    const env = Object.entries((a.env ?? {}) as Record<string, string | null>)
      .map(([k, v]) => `[Environment]::SetEnvironmentVariable(${psq(k)}, ${v === null ? '$null' : psq(v)}); `)
      .join('');
    const cmd = `${env}& ${(a.args as string[]).map(psq).join(' ')}`;
    try {
      await runInTerminal(cmd, a.cwd || dbg?.cwd || rootFolder || '.', `디버그: ${baseName(dbg?.program ?? '')}`);
      dapRespond(req, true, {});
    } catch (err) {
      dapRespond(req, false, undefined, String(err));
    }
  } else {
    dapRespond(req, false, undefined, `지원하지 않는 요청: ${req.command}`);
  }
}

function onDapEvent(event: string, body: any) {
  const s = dbg!;
  switch (event) {
    case 'initialized':
      s.markInitialized();
      break;
    case 'stopped':
      s.state = 'stopped';
      s.threadId = body.threadId ?? s.threadId;
      onStopped(body.reason, body.description ?? body.text);
      break;
    case 'continued':
      setRunning();
      break;
    case 'output':
      if (body.category === 'telemetry') break;
      consoleWrite(body.output ?? '', body.category === 'stderr' ? 'err' : body.category === 'console' ? 'info' : 'out');
      break;
    case 'terminated':
    case 'exited':
      if (event === 'exited') consoleWrite(`프로그램이 종료되었습니다 (종료 코드 ${body.exitCode}).\n`, 'info');
      if (event === 'terminated' && !s.ending) {
        s.ending = true;
        dapRequest('disconnect', {}, 1500).catch(() => {}).finally(() => {
          ipc.dbgStop();
          endDebugSession();
        });
      }
      break;
  }
}

// ---------- 세션 시작/끝 ----------

async function startDebugging(program?: string) {
  if (dbg) {
    if (dbg.state === 'stopped') debugContinue();
    return;
  }
  let file = program;
  if (!file) {
    let t = activeTab();
    if (!t) return toast('디버깅할 Python 파일을 여세요.', 'error');
    if (t.kind === 'image' || !/\.py$/i.test(t.path ?? t.name)) {
      // Python 이 아닌 파일은 지금처럼 실행만 한다
      toast('디버깅은 Python 파일만 지원합니다. 디버깅 없이 실행합니다.');
      return commands['run-file']();
    }
    if (!t.path) {
      if (!(await saveTab(t))) return;
      t = activeTab()!;
    }
    file = t.path!;
  }
  // 고친 파일은 모두 저장 (디버거는 디스크의 파일을 실행한다)
  for (const t of tabs) {
    if (t.path && isDirty(t) && tabs.find((o) => o.model === t.model) === t) await saveTab(t, false, true);
  }

  const [py, ...pyArgs] = pythonParts();
  const check = await ipc.dbgCheck(py);
  if (!check.ok) {
    const install = confirm(
      `Python 디버거(debugpy)를 찾을 수 없습니다.\n${check.message ?? ''}\n\n터미널에서 "${py} -m pip install debugpy" 로 설치할까요?`,
    );
    if (install) runInTerminal(`${py} -m pip install debugpy`, rootFolder ?? dirName(file), 'debugpy 설치');
    return;
  }

  const cwd = rootFolder && isInside(file, rootFolder) ? rootFolder : dirName(file);
  const started = await ipc.dbgStart(py, cwd);
  if (!started.ok) return toast(`디버거를 시작하지 못했습니다: ${started.message}`, 'error');

  let markInitialized!: () => void;
  const initialized = new Promise<void>((r) => (markInitialized = r));
  dbg = {
    state: 'starting',
    seq: 1,
    pending: new Map(),
    program: file,
    cwd,
    threadId: null,
    frames: [],
    frameIndex: 0,
    initialized,
    markInitialized,
    ending: false,
  };
  lastProgram = file;
  dbgConsoleOut.replaceChildren();
  consoleWrite(`디버깅 시작: ${file}\n`, 'info');
  updateDebugUi();
  showView('debug');

  try {
    await dapRequest('initialize', {
      clientID: 'mini-code',
      clientName: 'Mini Code',
      adapterID: 'debugpy',
      locale: 'ko',
      linesStartAt1: true,
      columnsStartAt1: true,
      pathFormat: 'path',
      supportsVariableType: true,
      supportsRunInTerminalRequest: true,
    }, 15000);
    // debugpy 는 launch 응답을 configurationDone 이후에 보낸다.
    const launched = dapRequest('launch', {
      name: baseName(file),
      type: 'python',
      request: 'launch',
      program: file,
      cwd,
      python: [py, ...pyArgs],
      console: 'integratedTerminal',
      justMyCode: true,
      showReturnValue: true,
    });
    launched.catch(() => {}); // 아래에서 기다린다
    await Promise.race([initialized, new Promise((_, rej) => setTimeout(() => rej(new Error('디버거가 응답하지 않습니다.')), 20000))]);
    await sendAllBreakpoints();
    await dapRequest('setExceptionBreakpoints', { filters: ['uncaught'] });
    await dapRequest('configurationDone');
    await launched;
    if (dbg && dbg.state === 'starting') dbg.state = 'running';
    updateDebugUi();
  } catch (err) {
    toast(`디버깅 시작 실패: ${(err as Error).message}`, 'error');
    consoleWrite(`디버깅 시작 실패: ${(err as Error).message}\n`, 'err');
    stopDebugging();
  }
}

async function stopDebugging() {
  const s = dbg;
  if (!s) return;
  s.ending = true;
  try {
    await dapRequest('disconnect', { terminateDebuggee: true }, 2000);
  } catch {
    /* 이미 끝났거나 응답 없음 */
  }
  ipc.dbgStop();
  endDebugSession();
}

function endDebugSession() {
  const s = dbg;
  if (!s) return;
  for (const p of s.pending.values()) p.reject(new Error('디버깅이 끝났습니다.'));
  dbg = null;
  clearFrameDecorations();
  consoleWrite('디버깅을 마쳤습니다.\n', 'info');
  updateDebugUi();
  renderVariables([]);
  renderStack();
  renderWatch();
}

async function restartDebugging() {
  const program = dbg?.program ?? lastProgram;
  await stopDebugging();
  if (program) startDebugging(program);
}

// ---------- 실행 제어 ----------

function setRunning() {
  if (!dbg) return;
  dbg.state = 'running';
  dbg.frames = [];
  clearFrameDecorations();
  updateDebugUi();
  renderStack();
  dbgVars.classList.add('stale');
}

async function threadIdOrFirst() {
  if (!dbg) return null;
  if (dbg.threadId !== null) return dbg.threadId;
  const r = await dapRequest('threads');
  return r.threads?.[0]?.id ?? null;
}

async function dapStep(command: 'continue' | 'next' | 'stepIn' | 'stepOut') {
  if (!dbg || dbg.state !== 'stopped') return;
  const threadId = await threadIdOrFirst();
  setRunning();
  dapRequest(command, { threadId }).catch((err) => toast(String(err.message ?? err), 'error'));
}
const debugContinue = () => dapStep('continue');

async function debugPause() {
  if (!dbg || dbg.state !== 'running') return;
  const threadId = await threadIdOrFirst();
  dapRequest('pause', { threadId }).catch(() => {});
}

// ---------- 멈췄을 때 ----------

async function onStopped(reason: string, description?: string) {
  const s = dbg;
  if (!s || s.threadId === null) return;
  updateDebugUi();
  let frames: DapFrame[] = [];
  try {
    const r = await dapRequest('stackTrace', { threadId: s.threadId, startFrame: 0, levels: 100 });
    frames = r.stackFrames ?? [];
  } catch {
    /* 무시 */
  }
  if (dbg !== s) return;
  s.frames = frames;
  // 사용자 코드(경로가 있는 프레임) 중 맨 위를 고른다
  const first = Math.max(0, frames.findIndex((f) => f.source?.path));
  await selectFrame(first);

  if (reason === 'exception') {
    let text = description ?? '예외';
    try {
      const info = await dapRequest('exceptionInfo', { threadId: s.threadId });
      text = `${info.exceptionId ?? ''}: ${info.description ?? ''}`.replace(/^: /, '');
    } catch {
      /* exceptionInfo 를 지원하지 않으면 설명만 */
    }
    showExceptionAt(frames[first], text);
    consoleWrite(`예외 발생 — ${text}\n`, 'err');
  }
  window.focus();
}

async function selectFrame(i: number) {
  const s = dbg;
  if (!s) return;
  s.frameIndex = i;
  const f = s.frames[i];
  renderStack();
  if (f?.source?.path) {
    await openPath(f.source.path);
    if (dbg !== s) return;
    const pos = { lineNumber: f.line, column: Math.max(1, f.column) };
    editor.setPosition(pos);
    editor.revealLineInCenterIfOutsideViewport(f.line);
  }
  decorateFrames();
  await loadVariables();
  evaluateWatches();
}

// ---------- 현재 줄 표시 ----------

const frameDecos = new Map<monaco.editor.ITextModel, monaco.editor.IEditorDecorationsCollection>();

function clearFrameDecorations() {
  for (const c of frameDecos.values()) c.clear();
  frameDecos.clear();
}

function modelsForPath(p: string) {
  return monaco.editor.getModels().filter((m) => m.uri.scheme === 'file' && samePath(m.uri.fsPath, p));
}

function decorateFrames(exception?: { frame: DapFrame; text: string }) {
  clearFrameDecorations();
  const s = dbg;
  if (!s) return;
  const byModel = new Map<monaco.editor.ITextModel, monaco.editor.IModelDeltaDecoration[]>();
  const add = (p: string, d: monaco.editor.IModelDeltaDecoration) => {
    for (const m of modelsForPath(p)) byModel.set(m, [...(byModel.get(m) ?? []), d]);
  };
  const top = s.frames.findIndex((f) => f.source?.path);
  s.frames.forEach((f, i) => {
    if (!f.source?.path || (i !== top && i !== s.frameIndex)) return;
    const current = i === top;
    add(f.source.path, {
      range: new monaco.Range(f.line, 1, f.line, 1),
      options: {
        isWholeLine: true,
        className: current ? 'dbg-line-current' : 'dbg-line-frame',
        glyphMarginClassName: current ? 'dbg-glyph-current' : 'dbg-glyph-frame',
        stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
        zIndex: 20,
      },
    });
  });
  if (exception?.frame.source?.path) {
    add(exception.frame.source.path, {
      range: new monaco.Range(exception.frame.line, 1, exception.frame.line, 1),
      options: {
        isWholeLine: true,
        className: 'dbg-line-exception',
        after: { content: `   ⚠ ${exception.text}`, inlineClassName: 'dbg-exception-text' },
      },
    });
  }
  for (const [m, decos] of byModel) {
    const ed = groups.find((g) => g.editor.getModel() === m)?.editor ?? editor;
    if (ed.getModel() !== m) continue;
    frameDecos.set(m, ed.createDecorationsCollection(decos));
  }
}

function showExceptionAt(frame: DapFrame | undefined, text: string) {
  if (frame) decorateFrames({ frame, text });
}

// 다른 파일 탭으로 갔다가 돌아와도 현재 줄 표시가 보이게
activeChanged.event(() => {
  if (dbg?.state === 'stopped') decorateFrames();
});

// ---------- 변수 ----------

/** 펼친 노드 ("Locals/obj/attr") */
const expandedVars = new Set<string>(['Locals', 'Local', 'locals']);

async function loadVariables() {
  const s = dbg;
  const f = s?.frames[s.frameIndex];
  if (!s || !f) return renderVariables([]);
  try {
    const r = await dapRequest('scopes', { frameId: f.id });
    const scopes = (r.scopes ?? []) as { name: string; variablesReference: number; expensive?: boolean }[];
    if (dbg !== s) return;
    renderVariables(scopes.map((sc) => ({ name: sc.name, value: '', variablesReference: sc.variablesReference, scope: true })));
  } catch {
    renderVariables([]);
  }
}

function renderVariables(scopes: (DapVariable & { scope?: boolean })[]) {
  dbgVars.classList.remove('stale');
  dbgVars.replaceChildren();
  if (!dbg) {
    dbgVars.innerHTML = '<div class="dbg-empty">디버깅 중이 아닙니다.</div>';
    return;
  }
  if (!scopes.length) {
    dbgVars.innerHTML = '<div class="dbg-empty">멈춘 곳이 없습니다.</div>';
    return;
  }
  for (const sc of scopes) dbgVars.appendChild(varNode(sc, sc.name, 0, !!sc.scope));
}

function varNode(v: DapVariable, key: string, depth: number, isScope = false): HTMLElement {
  const box = document.createElement('div');
  const row = document.createElement('div');
  row.className = 'dbg-var' + (isScope ? ' scope' : '');
  row.style.paddingLeft = `${6 + depth * 12}px`;
  const twisty = document.createElement('span');
  twisty.className = 'twisty';
  const expandable = v.variablesReference > 0;
  twisty.textContent = expandable ? '›' : '';
  const name = document.createElement('span');
  name.className = 'dbg-var-name';
  name.textContent = v.name;
  row.append(twisty, name);
  if (!isScope) {
    const val = document.createElement('span');
    val.className = 'dbg-var-value' + valueClass(v);
    val.textContent = v.value;
    row.title = `${v.type ? v.type + ' ' : ''}${v.name} = ${v.value}`;
    row.append(document.createTextNode(': '), val);
  }
  box.appendChild(row);
  const kids = document.createElement('div');
  box.appendChild(kids);

  const load = async () => {
    const s = dbg;
    if (!s) return;
    try {
      const r = await dapRequest('variables', { variablesReference: v.variablesReference });
      if (dbg !== s) return;
      kids.replaceChildren(
        ...((r.variables ?? []) as DapVariable[])
          .filter((c) => !(isScope && /^(special|function) variables$/.test(c.name)))
          .map((c) => varNode(c, `${key}/${c.name}`, depth + 1)),
      );
    } catch {
      kids.innerHTML = '<div class="dbg-empty">값을 읽을 수 없습니다.</div>';
    }
  };
  const setOpen = (open: boolean) => {
    twisty.classList.toggle('open', open);
    if (open) {
      expandedVars.add(key);
      load();
    } else {
      expandedVars.delete(key);
      kids.replaceChildren();
    }
  };
  if (expandable) {
    row.onclick = () => setOpen(!twisty.classList.contains('open'));
    if (expandedVars.has(key)) setOpen(true);
  }
  // 값 복사
  row.oncontextmenu = (e) => {
    e.preventDefault();
    showContextMenu(e.clientX, e.clientY, [
      { label: '값 복사', action: () => navigator.clipboard.writeText(v.value) },
      { label: '조사식에 추가', action: () => addWatch(v.name) },
    ]);
  };
  return box;
}

function valueClass(v: DapVariable) {
  if (/^-?\d/.test(v.value)) return ' num';
  if (/^['"]/.test(v.value)) return ' str';
  if (v.value === 'None' || v.value === 'True' || v.value === 'False') return ' kw';
  return '';
}

// ---------- 조사식 ----------

const WATCH_KEY = 'mini-code.watch';
let watches: string[] = (() => {
  try {
    return JSON.parse(localStorage.getItem(WATCH_KEY) || '[]');
  } catch {
    return [];
  }
})();
const watchResults = new Map<string, string>();

function addWatch(expr: string) {
  expr = expr.trim();
  if (!expr || watches.includes(expr)) return;
  watches.push(expr);
  localStorage.setItem(WATCH_KEY, JSON.stringify(watches));
  evaluateWatches();
}

async function evaluate(expression: string, context: 'watch' | 'repl' | 'hover') {
  const s = dbg;
  const f = s?.frames[s.frameIndex];
  if (!s || s.state !== 'stopped' || !f) throw new Error('디버깅 중 멈췄을 때만 계산할 수 있습니다.');
  return dapRequest<{ result: string; type?: string; variablesReference: number }>('evaluate', { expression, frameId: f.id, context });
}

async function evaluateWatches() {
  watchResults.clear();
  await Promise.all(
    watches.map(async (w) => {
      try {
        watchResults.set(w, (await evaluate(w, 'watch')).result);
      } catch (err) {
        watchResults.set(w, dbg?.state === 'stopped' ? `⚠ ${(err as Error).message}` : '');
      }
    }),
  );
  renderWatch();
}

function renderWatch() {
  dbgWatch.replaceChildren();
  for (const w of watches) {
    const row = document.createElement('div');
    row.className = 'dbg-var';
    const name = document.createElement('span');
    name.className = 'dbg-var-name';
    name.textContent = w;
    const val = document.createElement('span');
    const r = watchResults.get(w) ?? '';
    val.className = 'dbg-var-value' + (r.startsWith('⚠') ? ' err' : '');
    val.textContent = r || '사용할 수 없음';
    const del = document.createElement('button');
    del.className = 'dbg-del';
    del.textContent = '×';
    del.title = '삭제';
    del.onclick = () => {
      watches = watches.filter((x) => x !== w);
      localStorage.setItem(WATCH_KEY, JSON.stringify(watches));
      renderWatch();
    };
    row.append(name, document.createTextNode(': '), val, del);
    dbgWatch.appendChild(row);
  }
}

dbgWatchInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') {
    addWatch(dbgWatchInput.value);
    dbgWatchInput.value = '';
  }
});

// ---------- 호출 스택 ----------

function renderStack() {
  dbgStack.replaceChildren();
  const s = dbg;
  if (!s) return void (dbgStack.innerHTML = '<div class="dbg-empty">디버깅 중이 아닙니다.</div>');
  if (s.state !== 'stopped') return void (dbgStack.innerHTML = '<div class="dbg-empty">실행 중…</div>');
  s.frames.forEach((f, i) => {
    const row = document.createElement('div');
    row.className = 'dbg-frame' + (i === s.frameIndex ? ' selected' : '') + (f.source?.path ? '' : ' nosource');
    const name = document.createElement('span');
    name.textContent = f.name;
    const where = document.createElement('span');
    where.className = 'dbg-frame-where';
    where.textContent = `${f.source?.name ?? (f.source?.path ? baseName(f.source.path) : '?')}:${f.line}`;
    row.title = f.source?.path ?? '';
    row.append(name, where);
    row.onclick = () => selectFrame(i);
    dbgStack.appendChild(row);
  });
}

// ---------- 중단점 ----------

const BP_KEY = 'mini-code.breakpoints';
/** pathKey -> { path, lines } */
const breakpoints = new Map<string, { path: string; lines: number[] }>();
/** 디버거가 확인한 중단점 (실제 멈출 수 있는 줄) */
const bpVerified = new Map<string, Set<number>>();
try {
  for (const b of JSON.parse(localStorage.getItem(BP_KEY) || '[]') as { path: string; lines: number[] }[]) {
    if (b.lines?.length) breakpoints.set(pathKey(b.path), b);
  }
} catch {
  /* 무시 */
}

function saveBreakpoints() {
  localStorage.setItem(BP_KEY, JSON.stringify([...breakpoints.values()].filter((b) => b.lines.length)));
}

const bpDecos = new Map<monaco.editor.ITextModel, monaco.editor.IEditorDecorationsCollection>();
const bpOptions = (verified: boolean): monaco.editor.IModelDecorationOptions => ({
  glyphMarginClassName: verified ? 'bp-glyph' : 'bp-glyph unverified',
  glyphMarginHoverMessage: { value: verified ? '중단점 (클릭: 삭제)' : '중단점 (이 줄에서는 멈출 수 없을 수도 있습니다)' },
  stickiness: monaco.editor.TrackedRangeStickiness.NeverGrowsWhenTypingAtEdges,
});

function modelPath(m: monaco.editor.ITextModel): string | null {
  if (m.uri.scheme !== 'file') return null;
  return tabs.find((t) => t.model === m)?.path ?? m.uri.fsPath;
}

/** 모델에 중단점 점 그리기 */
function paintBreakpoints(m: monaco.editor.ITextModel) {
  const p = modelPath(m);
  if (!p) return;
  const b = breakpoints.get(pathKey(p));
  const verified = bpVerified.get(pathKey(p));
  const decos = (b?.lines ?? []).map((line) => ({
    range: new monaco.Range(line, 1, line, 1),
    options: bpOptions(!dbg || !verified || verified.has(line)),
  }));
  let c = bpDecos.get(m);
  if (!c) {
    const ed = groups.find((g) => g.editor.getModel() === m)?.editor ?? editor;
    c = ed.createDecorationsCollection();
    bpDecos.set(m, c);
  }
  c.set(decos);
}

function paintAllBreakpoints() {
  for (const m of monaco.editor.getModels()) if (m.uri.scheme === 'file') paintBreakpoints(m);
  renderBreakpointList();
}

function toggleBreakpoint(m: monaco.editor.ITextModel, line: number) {
  const p = modelPath(m);
  if (!p) return;
  const k = pathKey(p);
  const b = breakpoints.get(k) ?? { path: p, lines: [] };
  b.lines = b.lines.includes(line) ? b.lines.filter((l) => l !== line) : [...b.lines, line].sort((a, c) => a - c);
  if (b.lines.length) breakpoints.set(k, b);
  else breakpoints.delete(k);
  saveBreakpoints();
  paintBreakpoints(m);
  renderBreakpointList();
  if (dbg) sendBreakpoints(b.path);
}

async function sendBreakpoints(path: string) {
  if (!dbg) return;
  const k = pathKey(path);
  const lines = breakpoints.get(k)?.lines ?? [];
  try {
    const r = await dapRequest('setBreakpoints', {
      source: { path, name: baseName(path) },
      breakpoints: lines.map((line) => ({ line })),
      lines,
    });
    const res = (r.breakpoints ?? []) as { verified: boolean; line?: number }[];
    // 디버거가 멈출 수 있는 줄로 옮겼으면 (예: 빈 줄 -> 다음 코드 줄) 우리도 따라 옮긴다
    const b = breakpoints.get(k);
    if (b && res.length === lines.length) {
      const moved = lines.map((l, i) => (res[i].verified && res[i].line ? res[i].line! : l));
      const uniq = [...new Set(moved)].sort((a, c) => a - c);
      if (uniq.join() !== lines.join()) {
        b.lines = uniq;
        saveBreakpoints();
        renderBreakpointList();
        if (uniq.length !== lines.length) return sendBreakpoints(path); // 두 개가 한 줄로 합쳐졌으면 다시 보낸다
      }
    }
    bpVerified.set(k, new Set(res.filter((x) => x.verified && x.line).map((x) => x.line!)));
  } catch {
    bpVerified.delete(k);
  }
  for (const m of modelsForPath(path)) paintBreakpoints(m);
}

async function sendAllBreakpoints() {
  bpVerified.clear();
  await Promise.all([...breakpoints.values()].map((b) => sendBreakpoints(b.path)));
}

/** 파일 내용이 바뀌면 중단점 줄도 따라 움직인다 */
function trackBreakpointMoves(m: monaco.editor.ITextModel) {
  let timer: number | undefined;
  m.onDidChangeContent(() => {
    const c = bpDecos.get(m);
    const p = modelPath(m);
    if (!c || !p) return;
    const lines = [...new Set(c.getRanges().map((r) => r.startLineNumber))].sort((a, b) => a - b);
    const k = pathKey(p);
    const old = breakpoints.get(k)?.lines ?? [];
    if (lines.join() === old.join()) return;
    if (lines.length) breakpoints.set(k, { path: p, lines });
    else breakpoints.delete(k);
    saveBreakpoints();
    renderBreakpointList();
    clearTimeout(timer);
    if (dbg) timer = window.setTimeout(() => sendBreakpoints(p), 400);
  });
}

monaco.editor.onDidCreateModel((m) => {
  // 탭이 만들어진 다음에 경로를 알 수 있으므로 한 박자 늦게
  setTimeout(() => {
    if (m.isDisposed() || m.uri.scheme !== 'file') return;
    paintBreakpoints(m);
    trackBreakpointMoves(m);
  }, 0);
});
monaco.editor.onWillDisposeModel((m) => bpDecos.delete(m));
for (const m of monaco.editor.getModels()) {
  if (m.uri.scheme === 'file') trackBreakpointMoves(m);
}

// 편집기 모델이 바뀌면 그 편집기에서 다시 그린다 (장식은 편집기마다 따로)
eachEditor((ed) => {
  ed.onDidChangeModel(() => {
    const m = ed.getModel();
    if (!m) return;
    bpDecos.get(m)?.clear();
    bpDecos.delete(m);
    paintBreakpoints(m);
  });
  // 줄 번호 왼쪽 클릭으로 중단점
  ed.onMouseDown((e) => {
    const T = monaco.editor.MouseTargetType;
    if (e.target.type !== T.GUTTER_GLYPH_MARGIN || !e.target.position) return;
    const m = ed.getModel();
    if (m && activeTab()?.kind !== 'image') toggleBreakpoint(m, e.target.position.lineNumber);
  });
  // 마우스를 올리면 흐린 점 미리보기
  const hint = ed.createDecorationsCollection();
  ed.onMouseMove((e) => {
    const T = monaco.editor.MouseTargetType;
    if (e.target.type === T.GUTTER_GLYPH_MARGIN && e.target.position) {
      const line = e.target.position.lineNumber;
      hint.set([{ range: new monaco.Range(line, 1, line, 1), options: { glyphMarginClassName: 'bp-hint' } }]);
    } else hint.clear();
  });
  ed.onMouseLeave(() => hint.clear());
});

function renderBreakpointList() {
  dbgBps.replaceChildren();
  const all = [...breakpoints.values()].flatMap((b) => b.lines.map((line) => ({ path: b.path, line })));
  if (!all.length) {
    dbgBps.innerHTML = '<div class="dbg-empty">중단점이 없습니다.</div>';
    return;
  }
  for (const bp of all) {
    const row = document.createElement('div');
    row.className = 'dbg-bp';
    row.title = bp.path;
    const dot = document.createElement('span');
    dot.className = 'bp-dot';
    const name = document.createElement('span');
    name.textContent = baseName(bp.path);
    const where = document.createElement('span');
    where.className = 'dbg-frame-where';
    where.textContent = `${bp.line}줄`;
    const del = document.createElement('button');
    del.className = 'dbg-del';
    del.textContent = '×';
    del.title = '삭제';
    del.onclick = (e) => {
      e.stopPropagation();
      const m = modelsForPath(bp.path)[0];
      if (m) toggleBreakpoint(m, bp.line);
      else {
        const b = breakpoints.get(pathKey(bp.path))!;
        b.lines = b.lines.filter((l) => l !== bp.line);
        if (!b.lines.length) breakpoints.delete(pathKey(bp.path));
        saveBreakpoints();
        renderBreakpointList();
        if (dbg) sendBreakpoints(bp.path);
      }
    };
    row.append(dot, name, where, del);
    row.onclick = async () => {
      await openPath(bp.path);
      editor.setPosition({ lineNumber: bp.line, column: 1 });
      editor.revealLineInCenterIfOutsideViewport(bp.line);
    };
    dbgBps.appendChild(row);
  }
}

function clearBreakpoints() {
  const paths = [...breakpoints.values()].map((b) => b.path);
  breakpoints.clear();
  saveBreakpoints();
  paintAllBreakpoints();
  if (dbg) paths.forEach((p) => sendBreakpoints(p));
}

// ---------- 디버그 콘솔 ----------

function consoleWrite(text: string, kind: 'out' | 'err' | 'info' | 'in' | 'result') {
  if (!text) return;
  const line = document.createElement('div');
  line.className = `dc-line dc-${kind}`;
  line.textContent = text.replace(/\n$/, '');
  const atBottom = dbgConsoleOut.scrollHeight - dbgConsoleOut.scrollTop - dbgConsoleOut.clientHeight < 30;
  dbgConsoleOut.appendChild(line);
  while (dbgConsoleOut.childElementCount > 2000) dbgConsoleOut.firstElementChild!.remove();
  if (atBottom) dbgConsoleOut.scrollTop = dbgConsoleOut.scrollHeight;
}

const consoleHistory: string[] = [];
let consoleHistoryPos = 0;
dbgConsoleInput.addEventListener('keydown', async (e) => {
  if (e.key === 'Enter') {
    const expr = dbgConsoleInput.value.trim();
    if (!expr) return;
    dbgConsoleInput.value = '';
    consoleHistory.push(expr);
    consoleHistoryPos = consoleHistory.length;
    consoleWrite(`› ${expr}`, 'in');
    try {
      const r = await evaluate(expr, 'repl');
      consoleWrite(r.result, 'result');
      evaluateWatches(); // 값이 바뀌었을 수 있다
      loadVariables();
    } catch (err) {
      consoleWrite((err as Error).message, 'err');
    }
  } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
    e.preventDefault();
    consoleHistoryPos = Math.max(0, Math.min(consoleHistory.length, consoleHistoryPos + (e.key === 'ArrowUp' ? -1 : 1)));
    dbgConsoleInput.value = consoleHistory[consoleHistoryPos] ?? '';
  }
});

// ---------- 마우스를 올리면 값 보기 ----------

monaco.languages.registerHoverProvider('python', {
  async provideHover(model, position) {
    if (!dbg || dbg.state !== 'stopped') return null;
    // 커서 아래 이름과 그 앞의 점 표기(obj.attr)까지
    const line = model.getLineContent(position.lineNumber);
    const word = model.getWordAtPosition(position);
    if (!word) return null;
    let start = word.startColumn - 1;
    while (start > 0 && /[\w.]/.test(line[start - 1])) start--;
    const expr = line.slice(start, word.endColumn - 1).replace(/^\.+/, '');
    if (!expr || /^\d/.test(expr)) return null;
    try {
      const r = await evaluate(expr, 'hover');
      return {
        range: new monaco.Range(position.lineNumber, start + 1, position.lineNumber, word.endColumn),
        contents: [{ value: `**${expr}** = \`${r.type ?? ''}\`` }, { value: '```python\n' + r.result + '\n```' }],
      };
    } catch {
      return null;
    }
  },
});

// ---------- 화면 상태 ----------

const CONTINUE_SVG = '<svg viewBox="0 0 16 16"><path d="M2.5 2h1.5v12H2.5zM6 2.5v11l8-5.5z"/></svg>';
const PAUSE_SVG = '<svg viewBox="0 0 16 16"><path d="M4 2.5h3v11H4zM9 2.5h3v11H9z"/></svg>';

function updateDebugUi() {
  const s = dbg;
  dbgToolbar.hidden = !s;
  statusBar.classList.toggle('debugging', !!s);
  el('dbg-start-box').hidden = !!s;
  const cont = el('dbg-tb-continue');
  const stopped = s?.state === 'stopped';
  cont.innerHTML = stopped || !s ? CONTINUE_SVG : PAUSE_SVG;
  cont.title = stopped ? '계속 (F5)' : '일시 중지 (F6)';
  cont.dataset.dbg = stopped ? 'debug-continue' : 'debug-pause';
  dbgToolbar.querySelectorAll<HTMLButtonElement>('[data-dbg^="debug-step"]').forEach((b) => (b.disabled = !stopped));
  dbgToolbar.classList.toggle('running', !!s && !stopped);
}

// 도구 막대는 계속/일시 중지가 바뀌므로 data-cmd 대신 data-dbg 로 직접 연결
dbgToolbar.addEventListener('click', (e) => {
  const b = (e.target as HTMLElement).closest<HTMLElement>('button[data-dbg]');
  if (b && !(b as HTMLButtonElement).disabled) commands[b.dataset.dbg!]?.();
});
// 도구 막대 끌어서 옮기기
dbgToolbar.querySelector<HTMLElement>('.dbg-grip')!.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const area = el('editor-area').getBoundingClientRect();
  const startX = e.clientX;
  const startLeft = dbgToolbar.offsetLeft;
  const move = (ev: MouseEvent) => {
    const left = Math.max(0, Math.min(area.width - dbgToolbar.offsetWidth, startLeft + ev.clientX - startX));
    dbgToolbar.style.left = `${left}px`;
    dbgToolbar.style.transform = 'none';
  };
  const up = () => {
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});

// 섹션 제목을 누르면 접기
document.querySelectorAll<HTMLElement>('.dbg-sec-title').forEach((t) => {
  t.onclick = () => t.parentElement!.classList.toggle('collapsed');
});

// ---------- 명령 / 단축키 ----------

Object.assign(commands, {
  'debug-start': () => startDebugging(),
  'debug-continue': debugContinue,
  'debug-pause': debugPause,
  'debug-stop': stopDebugging,
  'debug-restart': restartDebugging,
  'debug-step-over': () => dapStep('next'),
  // F11: 디버깅 중이 아니면 원래대로 전체 화면
  'debug-step-into': () => (dbg ? dapStep('stepIn') : commands.fullscreen?.()),
  'debug-step-out': () => dapStep('stepOut'),
  'toggle-breakpoint': () => {
    const m = editor.getModel();
    const pos = editor.getPosition();
    if (m && pos && activeTab()?.kind !== 'image') toggleBreakpoint(m, pos.lineNumber);
  },
  'clear-breakpoints': clearBreakpoints,
  'show-debug': () => showView('debug'),
  'show-debug-console': () => {
    showPanel(true, 'debug');
    dbgConsoleInput.focus();
  },
});
shortcutMap.set('false|false|false|F11', 'debug-step-into'); // 보기 메뉴의 전체 화면(F11)보다 우선

renderBreakpointList();
renderWatch();
renderVariables([]);
renderStack();
updateDebugUi();
