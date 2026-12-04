// 내장 터미널 패널 (xterm.js + node-pty)
// renderer.js 다음에 로드되어 ipc, rootFolder, commands 를 함께 쓴다.

declare const Terminal: typeof import('@xterm/xterm').Terminal;
declare const FitAddon: { FitAddon: typeof import('@xterm/addon-fit').FitAddon };

interface TermSession {
  id: number;
  title: string;
  term: import('@xterm/xterm').Terminal;
  fit: import('@xterm/addon-fit').FitAddon;
  host: HTMLDivElement;
  exited: boolean;
  isRun: boolean; // 파일 실행용 터미널
  cwd: string | null; // 시작 폴더 (오류 경로를 찾을 때 씀)
}

const termPanel = el('terminal-panel');
const termTabs = el('term-tabs');
const termBody = el('term-body');
const termSplitter = el('term-splitter');
const sessions: TermSession[] = [];
let activeTermId: number | null = null;


const activeSession = () => sessions.find((s) => s.id === activeTermId) ?? null;
/** 아래 패널에 지금 보이는 화면: 터미널 또는 문제 목록 */
type PanelView = 'terminal' | 'problems' | 'debug';
let panelView: PanelView = 'terminal';
const isPanelVisible = () => !termPanel.hidden;
const isTermVisible = () => isPanelVisible() && panelView === 'terminal';

function setPanelView(view: PanelView) {
  panelView = view;
  termPanel.dataset.view = view;
  termBody.hidden = view !== 'terminal';
  el('problems-body').hidden = view !== 'problems';
  el('debug-body').hidden = view !== 'debug';
  document.querySelectorAll<HTMLElement>('.panel-tab').forEach((b) => b.classList.toggle('active', b.dataset.panel === view));
  if (view === 'terminal') requestAnimationFrame(() => activeSession()?.fit.fit());
}

/** 패널 자체를 보이거나 숨긴다 (보여줄 화면 지정 가능). */
function showPanel(show: boolean, view?: PanelView) {
  if (view) setPanelView(view);
  termPanel.hidden = !show;
  termSplitter.hidden = !show;
  if (!show) editor.focus();
}

async function newTerminal(
  cwd: string | null = rootFolder,
  command?: string,
  title?: string,
): Promise<TermSession> {
  showTermPanel(true, false);

  const host = document.createElement('div');
  host.className = 'term-host';
  termBody.appendChild(host);

  const term = new Terminal({
    fontFamily: "Consolas, 'D2Coding', 'Malgun Gothic', monospace",
    fontSize: settings.terminalFontSize,
    cursorBlink: true,
    scrollback: 5000,
    theme: termThemeOf(), // themes.ts
    allowProposedApi: true,
  });
  const fit = new FitAddon.FitAddon();
  term.loadAddon(fit);
  term.open(host);
  fit.fit();
  termRegisterFileLinks(term, () => cwd ?? rootFolder);

  // 탐색기에서 연 폴더가 있으면 그 위치에서 시작
  const { id, shell } = await ipc.termCreate(cwd, term.cols, term.rows, command, settings.terminalShell);
  const s: TermSession = { id, title: title ?? shell, term, fit, host, exited: false, isRun: !!command, cwd };
  sessions.push(s);

  term.onData((data) => ipc.termWrite(id, data));
  term.onResize(({ cols, rows }) => ipc.termResize(id, cols, rows));

  // Ctrl+C 는 선택된 글자가 있으면 복사, Ctrl+V 는 붙여넣기
  term.attachCustomKeyEventHandler((e) => {
    if (e.type !== 'keydown') return true;
    if (e.ctrlKey && e.key === 'c' && term.hasSelection()) {
      navigator.clipboard.writeText(term.getSelection());
      term.clearSelection();
      return false;
    }
    if (e.ctrlKey && e.key === 'v') {
      // ^V 문자는 보내지 않고, 실제 붙여넣기는 브라우저의 paste 이벤트로 xterm 이 처리한다.
      // (여기서 직접 붙여넣으면 paste 이벤트와 겹쳐 두 번 들어간다)
      return false;
    }
    // 메뉴 단축키(Ctrl+`)는 터미널이 먹지 않게 통과
    if (e.ctrlKey && e.key === '`') return false;
    return true;
  });

  // 오른쪽 클릭: 선택한 글자가 있으면 복사, 없으면 붙여넣기 (Windows 터미널 방식)
  host.addEventListener('contextmenu', async (e) => {
    e.preventDefault();
    if (term.hasSelection()) {
      await ipc.clipboardWrite(term.getSelection());
      term.clearSelection();
    } else {
      term.paste(await ipc.clipboardRead());
    }
    term.focus();
  });

  activateTerm(id);
  return s;
}

// ---------- 터미널의 "파일:줄" 을 Ctrl+클릭하면 편집기에서 그 줄로 ----------
// Python:  File "C:\x\main.py", line 12
// 일반:    src/app.ts:12:5   main.py:3   C:\x\a.js:7
// tsc/MSVC: src/app.ts(12,5)
const TERM_LINK_RES = [
  /File "([^"]+)", line (\d+)/g,
  /((?:[A-Za-z]:)?[\w.\-\\/가-힣 ]*[\w\-가-힣]\.[A-Za-z0-9]{1,6})(?::(\d+)(?::(\d+))?|\((\d+),(\d+)\))/g,
];

function termRegisterFileLinks(term: any, getCwd: () => string | null) {
  term.registerLinkProvider({
    provideLinks(y: number, callback: (links: any[] | undefined) => void) {
      const buf = term.buffer.active;
      if (!buf.getLine(y - 1)) return callback(undefined);
      // 긴 경로는 여러 줄로 접혀 있다 → 접힌 줄을 이어 붙인 한 줄로 본다
      let top = y - 1;
      // Windows(ConPTY)는 접힌 줄 표시(isWrapped)를 안 해 주므로, 마지막 칸까지 찬 줄도 이어진 줄로 본다
      const full = (r: number) => {
        const l = buf.getLine(r);
        if (!l) return false;
        const last = l.getCell(l.length - 1);
        return !!(last && last.getChars() && last.getChars() !== ' ');
      };
      const joined = (r: number) => !!buf.getLine(r)?.isWrapped || (r > 0 && full(r - 1));
      while (top > 0 && joined(top) && top > y - 1 - 10) top--;
      // 화면 칸(x)과 글자 위치가 다를 수 있다(한글은 2칸) → 글자마다 (칸, 줄)을 기억
      let text = '';
      const cellOf: number[] = [];
      const rowOf: number[] = [];
      for (let r = top; r < buf.length; r++) {
        const line = buf.getLine(r);
        if (!line || (r > top && !joined(r)) || r > y - 1 + 10) break;
        const continues = joined(r + 1);
        for (let x = 0; x < line.length; x++) {
          const cell = line.getCell(x);
          if (!cell || cell.getWidth() === 0) continue;
          // 다음 줄로 이어지는 줄 끝의 빈칸(한글이 안 들어가 남은 칸)은 공백이 아니다
          if (!cell.getChars() && continues) continue;
          const ch = cell.getChars() || ' ';
          for (const c of ch) {
            text += c;
            cellOf.push(x);
            rowOf.push(r + 1);
          }
        }
      }
      const links: any[] = [];
      const seen: [number, number][] = [];
      for (const re of TERM_LINK_RES) {
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(text))) {
          const start = m.index;
          const end = start + m[0].length - 1;
          if (seen.some(([a, b]) => start <= b && end >= a)) continue;
          if (rowOf[start] > y || rowOf[end] < y) continue; // 이 줄에 걸치지 않은 링크
          seen.push([start, end]);
          const file = m[1].trim();
          const lineNo = Number(m[2] ?? m[4] ?? 1);
          const col = Number(m[3] ?? m[5] ?? 1);
          // 앞의 공백은 링크에서 뺀다
          const lead = m[0].length - m[0].trimStart().length;
          links.push({
            range: { start: { x: cellOf[start + lead] + 1, y: rowOf[start + lead] }, end: { x: cellOf[end] + 1, y: rowOf[end] } },
            text: m[0],
            decorations: { underline: true, pointerCursor: true },
            activate: (e: MouseEvent) => {
              if (!e.ctrlKey && !e.metaKey) return toast('Ctrl+클릭하면 파일의 해당 줄로 이동합니다.');
              termOpenFileAt(file, lineNo, col, getCwd());
            },
          });
        }
      }
      callback(links.length ? links : undefined);
    },
  });
}

async function termOpenFileAt(file: string, line: number, col: number, cwd: string | null) {
  const isAbs = /^[A-Za-z]:[\\/]|^[\\/]/.test(file);
  const tries = isAbs ? [file] : [cwd, rootFolder].filter((d): d is string => !!d).map((d) => joinPath(d, file.replace(/\//g, '\\')));
  for (const p of tries) {
    try {
      await ipc.readFile(p); // 있는지 확인
    } catch {
      continue;
    }
    await openPath(p);
    editor.setPosition({ lineNumber: line, column: col });
    editor.revealLineInCenter(line);
    editor.focus();
    return;
  }
  toast(`파일을 찾을 수 없습니다: ${file}`);
}

/** 지정한 폴더에서 새 터미널을 연다. */
function openTerminalAt(dir: string) {
  newTerminal(dir);
}

/**
 * 명령을 실행용 터미널에서 실행한다. 이전 실행 터미널은 닫고 새로 연다.
 * 명령은 셸에 타이핑하지 않고 시작 인자로 넘긴다 (한글 경로도 안전).
 */
async function runInTerminal(command: string, cwd: string, title: string) {
  const prev = sessions.find((s) => s.isRun);
  if (prev) killTerminal(prev.id);
  await newTerminal(cwd, command, title);
  showTermPanel(true);
}

function activateTerm(id: number) {
  activeTermId = id;
  for (const s of sessions) s.host.hidden = s.id !== id;
  renderTermTabs();
  const s = activeSession();
  if (s) {
    requestAnimationFrame(() => {
      s.fit.fit();
      s.term.focus();
    });
  }
}

function killTerminal(id: number) {
  const idx = sessions.findIndex((s) => s.id === id);
  if (idx < 0) return;
  const s = sessions[idx];
  if (!s.exited) ipc.termKill(id);
  s.term.dispose();
  s.host.remove();
  sessions.splice(idx, 1);
  if (activeTermId === id) {
    const next = sessions[idx] ?? sessions[idx - 1];
    if (next) activateTerm(next.id);
    else {
      activeTermId = null;
      showTermPanel(false);
    }
  } else renderTermTabs();
}

function renderTermTabs() {
  termTabs.innerHTML = '';
  sessions.forEach((s, i) => {
    const t = document.createElement('div');
    t.className = 'term-tab' + (s.id === activeTermId ? ' active' : '') + (s.exited ? ' exited' : '');
    const label = document.createElement('span');
    label.textContent = `${i + 1}: ${s.title}`;
    const close = document.createElement('span');
    close.className = 'term-tab-close';
    close.textContent = '×';
    close.title = '터미널 종료';
    close.onclick = (e) => {
      e.stopPropagation();
      killTerminal(s.id);
    };
    t.append(label, close);
    t.onclick = () => activateTerm(s.id);
    termTabs.appendChild(t);
  });
}

function showTermPanel(show: boolean, focus = true) {
  showPanel(show, show ? 'terminal' : undefined);
  if (show && focus) {
    const s = activeSession();
    requestAnimationFrame(() => {
      s?.fit.fit();
      s?.term.focus();
    });
  }
}

function toggleTerminal() {
  if (!isTermVisible()) {
    if (sessions.length === 0) newTerminal();
    else showTermPanel(true);
  } else if (activeSession() && !activeSession()!.host.contains(document.activeElement)) {
    // 보이지만 포커스가 없으면 터미널로 포커스만 이동
    activeSession()!.term.focus();
  } else {
    showTermPanel(false);
  }
}

ipc.onTermData((id, data) => sessions.find((s) => s.id === id)?.term.write(data));
ipc.onTermExit((id, code) => {
  const s = sessions.find((x) => x.id === id);
  if (!s) return;
  s.exited = true;
  s.term.write(`\r\n\x1b[90m[프로세스가 종료되었습니다 (코드 ${code})]\x1b[0m\r\n`);
  renderTermTabs();
});

// 창이나 패널 크기가 바뀌면 터미널 크기도 맞춘다.
new ResizeObserver(() => {
  const s = activeSession();
  if (s && isTermVisible()) s.fit.fit();
}).observe(termBody);

// 위쪽 경계선을 끌어서 패널 높이 조절
termSplitter.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const startY = e.clientY;
  const startH = termPanel.offsetHeight;
  const onMove = (ev: MouseEvent) => {
    const max = window.innerHeight - 150;
    termPanel.style.height = `${Math.min(max, Math.max(80, startH + startY - ev.clientY))}px`;
  };
  const onUp = () => {
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
    document.body.classList.remove('resizing');
    saveSession();
  };
  document.body.classList.add('resizing');
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
});

el('term-new').onclick = () => newTerminal();
document.querySelectorAll<HTMLElement>('.panel-tab').forEach((b) =>
  b.addEventListener('click', () => {
    const v = b.dataset.panel as PanelView;
    if (v === 'terminal' && sessions.length === 0) newTerminal();
    else setPanelView(v);
  }),
);
termSplitter.addEventListener('dblclick', () => {
  termPanel.style.height = '260px';
  saveSession();
});
el('term-kill').onclick = () => activeTermId !== null && killTerminal(activeTermId);
el('term-hide').onclick = () => showPanel(false);

commands['toggle-terminal'] = toggleTerminal;
commands['new-terminal'] = () => newTerminal();
commands['kill-terminal'] = () => activeTermId !== null && killTerminal(activeTermId);
