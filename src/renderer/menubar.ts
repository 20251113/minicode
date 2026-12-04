// 제목 표시줄 + 메뉴 (HTML 로 그려서 테마 색을 따른다) 와 단축키.
// 최소화/최대화/닫기 버튼은 Windows 가 그려 주고, 색만 맞춘다 (main 의 titleBarOverlay).

interface MenuEntry {
  label?: string;
  /** 표시용 단축키 (예: 'Ctrl+Shift+E') */
  accel?: string;
  /** 실행할 명령 (commands 의 이름) */
  cmd?: string;
  /** 단축키는 편집기가 직접 처리 → 메뉴에는 표시만 */
  showOnly?: boolean;
  sep?: true;
}

const winAction = (a: string) => () => ipc.windowAction(a);
const editorTrigger = (id: string) => () => {
  editor.focus();
  const action = editor.getAction(id);
  if (action) action.run();
  else editor.trigger('menu', id, null);
};
const editorClipboard = (a: 'cut' | 'copy' | 'paste') => () => {
  // 편집기에서 연 메뉴면 편집기에, 아니면 마지막으로 포커스가 있던 곳에
  if (lastFocused && document.contains(lastFocused)) lastFocused.focus();
  if (isPlainField(lastFocused)) return fieldClipboard(lastFocused, a);
  ipc.windowAction(a);
};

// ---------- 입력 칸 (설정, 검색, AI 질문 등) 의 잘라내기/복사/붙여넣기 ----------
// 편집기(Monaco)와 터미널은 스스로 처리하므로 제외한다.

type PlainField = HTMLInputElement | HTMLTextAreaElement;
function isPlainField(t: EventTarget | null): t is PlainField {
  const ok =
    t instanceof HTMLTextAreaElement ||
    (t instanceof HTMLInputElement && /^(text|password|search|url|email|number)$/.test(t.type));
  return ok && !(t as HTMLElement).closest('.monaco-editor, .xterm');
}

/** 입력 칸의 선택 영역을 text 로 바꾼다 (실행 취소가 되도록 insertText 사용) */
function fieldInsert(f: PlainField, text: string) {
  f.focus();
  // 한 줄짜리 칸에는 줄바꿈 없이 (키를 복사할 때 딸려 온 공백/줄바꿈 제거)
  if (f instanceof HTMLInputElement) text = text.replace(/[\r\n]+/g, ' ').trim();
  if (!document.execCommand('insertText', false, text)) {
    // execCommand 가 안 되는 칸(number 등)은 값을 직접 바꾼다
    const s = f.selectionStart ?? f.value.length;
    const e = f.selectionEnd ?? f.value.length;
    f.value = f.value.slice(0, s) + text + f.value.slice(e);
    f.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

async function fieldClipboard(f: PlainField, a: 'cut' | 'copy' | 'paste' | 'selectAll') {
  f.focus();
  const sel = f.value.slice(f.selectionStart ?? 0, f.selectionEnd ?? 0);
  if (a === 'paste') fieldInsert(f, await ipc.clipboardRead());
  else if (a === 'selectAll') f.select();
  else if (f.type !== 'password' && sel) {
    await ipc.clipboardWrite(sel);
    if (a === 'cut') fieldInsert(f, '');
  }
}

window.addEventListener(
  'keydown',
  (e) => {
    if (!e.ctrlKey || e.shiftKey || e.altKey || e.code !== 'KeyV' || !isPlainField(e.target)) return;
    e.preventDefault();
    e.stopPropagation();
    fieldClipboard(e.target, 'paste');
  },
  true,
);

// 입력 칸 오른쪽 클릭 메뉴
document.addEventListener('contextmenu', (e) => {
  const f = e.target;
  if (!isPlainField(f)) return;
  e.preventDefault();
  const hasSel = (f.selectionEnd ?? 0) > (f.selectionStart ?? 0);
  const canCopy = hasSel && f.type !== 'password'; // 비밀번호 칸은 복사하지 않는다
  showContextMenu(e.clientX, e.clientY, [
    ...(canCopy && !f.readOnly ? [{ label: '잘라내기', key: 'Ctrl+X', action: () => fieldClipboard(f, 'cut') }] : []),
    ...(canCopy ? [{ label: '복사', key: 'Ctrl+C', action: () => fieldClipboard(f, 'copy') }] : []),
    ...(!f.readOnly && !f.disabled ? [{ label: '붙여넣기', key: 'Ctrl+V', action: () => fieldClipboard(f, 'paste') }] : []),
    { label: '모두 선택', key: 'Ctrl+A', action: () => fieldClipboard(f, 'selectAll') },
  ]);
});

Object.assign(commands, {
  undo: editorTrigger('undo'),
  redo: editorTrigger('redo'),
  cut: editorClipboard('cut'),
  copy: editorClipboard('copy'),
  paste: editorClipboard('paste'),
  'select-all': editorTrigger('editor.action.selectAll'),
  'zoom-in': winAction('zoomIn'),
  'zoom-out': winAction('zoomOut'),
  'reset-zoom': winAction('resetZoom'),
  fullscreen: winAction('fullscreen'),
  devtools: winAction('devtools'),
  quit: winAction('quit'),
  'goto-definition': editorTrigger('editor.action.revealDefinition'),
  'peek-definition': editorTrigger('editor.action.peekDefinition'),
  'goto-implementation': editorTrigger('editor.action.goToImplementation'),
  'goto-references': editorTrigger('editor.action.goToReferences'),
  'rename-symbol': editorTrigger('editor.action.rename'),
  'quick-fix': editorTrigger('editor.action.quickFix'),
  'goto-symbol': editorTrigger('editor.action.quickOutline'),
  'goto-line': editorTrigger('editor.action.gotoLine'),
  'goto-bracket': editorTrigger('editor.action.jumpToBracket'),
});

const MENUS: { label: string; items: MenuEntry[] }[] = [
  {
    label: '파일',
    items: [
      { label: '새 Python 프로젝트...', cmd: 'new-python-project' },
      { label: 'GitHub 에서 가져오기...', cmd: 'github-clone' },
      { label: '새 파일', accel: 'Ctrl+N', cmd: 'new-file' },
      { label: '파일 열기...', accel: 'Ctrl+O', cmd: 'open-file' },
      { label: '폴더 열기...', accel: 'Ctrl+Alt+O', cmd: 'open-folder' },
      { label: '폴더 닫기', cmd: 'close-folder' },
      { sep: true },
      { label: '저장', accel: 'Ctrl+S', cmd: 'save' },
      { label: '다른 이름으로 저장...', accel: 'Ctrl+Shift+S', cmd: 'save-as' },
      { sep: true },
      { label: '탭 닫기', accel: 'Ctrl+W', cmd: 'close-tab' },
      { sep: true },
      { label: '설정', accel: 'Ctrl+,', cmd: 'open-settings' },
      { label: '업데이트 확인', cmd: 'check-update' },
      { label: '환경 점검 (Python·Git·Claude)', cmd: 'setup-check' },
      { sep: true },
      { label: '종료', accel: 'Alt+F4', cmd: 'quit', showOnly: true },
    ],
  },
  {
    label: '편집',
    items: [
      { label: '실행 취소', accel: 'Ctrl+Z', cmd: 'undo', showOnly: true },
      { label: '다시 실행', accel: 'Ctrl+Y', cmd: 'redo', showOnly: true },
      { sep: true },
      { label: '잘라내기', accel: 'Ctrl+X', cmd: 'cut', showOnly: true },
      { label: '복사', accel: 'Ctrl+C', cmd: 'copy', showOnly: true },
      { label: '붙여넣기', accel: 'Ctrl+V', cmd: 'paste', showOnly: true },
      { label: '모두 선택', accel: 'Ctrl+A', cmd: 'select-all', showOnly: true },
      { sep: true },
      { label: '찾기', accel: 'Ctrl+F', cmd: 'find', showOnly: true },
      { label: '바꾸기', accel: 'Ctrl+H', cmd: 'replace', showOnly: true },
      { label: '파일에서 찾기', accel: 'Ctrl+Shift+F', cmd: 'show-search' },
      { sep: true },
      { label: '문서 서식 (코드 정리)', accel: 'Shift+Alt+F', cmd: 'format-document', showOnly: true },
      { label: '줄 주석 토글', accel: 'Ctrl+/', cmd: 'toggle-comment', showOnly: true },
    ],
  },
  {
    label: '보기',
    items: [
      { label: '명령 팔레트...', accel: 'Ctrl+Shift+P', cmd: 'command-palette' },
      { sep: true },
      { label: '탐색기', accel: 'Ctrl+Shift+E', cmd: 'show-explorer' },
      { label: '검색', accel: 'Ctrl+Shift+F', cmd: 'show-search' },
      { label: '소스 제어 (Git)', accel: 'Ctrl+Shift+G', cmd: 'show-scm' },
      { label: '기록 (타임라인)', cmd: 'show-history' },
      { label: '확장팩 (언어 추가)', accel: 'Ctrl+Shift+X', cmd: 'show-extensions' },
      { label: 'Python 패키지', cmd: 'show-packages' },
      { label: '개요', cmd: 'show-outline' },
      { label: 'AI 도우미', accel: 'Ctrl+Alt+I', cmd: 'ai-chat' },
      { label: '파일로 이동...', accel: 'Ctrl+P', cmd: 'quick-open' },
      { label: '색 테마...', accel: 'Ctrl+Alt+T', cmd: 'pick-theme' },
      { label: '문제', accel: 'Ctrl+Shift+M', cmd: 'toggle-problems' },
      { label: '사이드바 토글', accel: 'Ctrl+B', cmd: 'toggle-sidebar' },
      { label: '다음 탭', accel: 'Ctrl+Tab', cmd: 'next-tab' },
      { label: '이전 탭', accel: 'Ctrl+Shift+Tab', cmd: 'prev-tab' },
      { sep: true },
      { label: '편집기 분할', accel: 'Ctrl+\\', cmd: 'split-editor' },
      { label: '다른 쪽 편집기로 이동', cmd: 'focus-other-group' },
      { label: '마크다운 미리보기', accel: 'Ctrl+Shift+V', cmd: 'md-preview' },
      { sep: true },
      { label: '확대', accel: 'Ctrl+=', cmd: 'zoom-in' },
      { label: '축소', accel: 'Ctrl+-', cmd: 'zoom-out' },
      { label: '원래 크기', accel: 'Ctrl+0', cmd: 'reset-zoom' },
      { sep: true },
      { label: '전체 화면', accel: 'F11', cmd: 'fullscreen' },
      { label: '개발자 도구', accel: 'Ctrl+Shift+I', cmd: 'devtools' },
    ],
  },
  {
    label: '이동',
    items: [
      { label: '파일로 이동...', accel: 'Ctrl+P', cmd: 'quick-open' },
      { label: '기호로 이동...', accel: 'Ctrl+Shift+O', cmd: 'goto-symbol', showOnly: true },
      { label: '줄로 이동...', accel: 'Ctrl+G', cmd: 'goto-line', showOnly: true },
      { label: '짝 괄호로 이동', accel: 'Ctrl+Shift+\\', cmd: 'goto-bracket', showOnly: true },
      { sep: true },
      { label: '정의로 이동', accel: 'F12', cmd: 'goto-definition', showOnly: true },
      { label: '정의 미리 보기', accel: 'Alt+F12', cmd: 'peek-definition', showOnly: true },
      { label: '구현으로 이동', accel: 'Ctrl+F12', cmd: 'goto-implementation', showOnly: true },
      { label: '모든 참조 찾기', accel: 'Shift+F12', cmd: 'goto-references', showOnly: true },
      { sep: true },
      { label: '기호 이름 바꾸기', accel: 'F2', cmd: 'rename-symbol', showOnly: true },
      { label: '빠른 수정...', accel: 'Ctrl+.', cmd: 'quick-fix', showOnly: true },
    ],
  },
  {
    label: '실행',
    items: [
      { label: '디버깅 시작 / 계속', accel: 'F5', cmd: 'debug-start' },
      { label: '디버깅 없이 실행', accel: 'Ctrl+F5', cmd: 'run-file' },
      { label: '디버깅 중지', accel: 'Shift+F5', cmd: 'debug-stop' },
      { label: '디버깅 다시 시작', accel: 'Ctrl+Shift+F5', cmd: 'debug-restart' },
      { sep: true },
      { label: '건너뛰기', accel: 'F10', cmd: 'debug-step-over' },
      { label: '한 단계씩 코드 실행', accel: 'F11', cmd: 'debug-step-into' },
      { label: '프로시저 나가기', accel: 'Shift+F11', cmd: 'debug-step-out' },
      { label: '일시 중지', accel: 'F6', cmd: 'debug-pause' },
      { sep: true },
      { label: '중단점 설정/해제', accel: 'F9', cmd: 'toggle-breakpoint' },
      { label: '모든 중단점 삭제', cmd: 'clear-breakpoints' },
      { sep: true },
      { label: '실행 및 디버그 보기', accel: 'Ctrl+Shift+D', cmd: 'show-debug' },
      { label: '디버그 콘솔', accel: 'Ctrl+Shift+Y', cmd: 'show-debug-console' },
    ],
  },
  {
    label: '터미널',
    items: [
      { label: '터미널 토글', accel: 'Ctrl+`', cmd: 'toggle-terminal' },
      { label: '새 터미널', accel: 'Ctrl+Shift+`', cmd: 'new-terminal' },
      { label: '터미널 종료', cmd: 'kill-terminal' },
    ],
  },
  {
    label: 'Git',
    items: [
      { label: '소스 제어 보기', accel: 'Ctrl+Shift+G', cmd: 'show-scm' },
      { sep: true },
      { label: '커밋', cmd: 'git-commit' },
      { label: '기록 보기 (되돌리기)', cmd: 'project-history' },
      { label: '푸시 (Push)', cmd: 'git-push' },
      { label: '풀 (Pull)', cmd: 'git-pull' },
      { sep: true },
      { label: '브랜치(실험) 바꾸기...', cmd: 'git-branch' },
      { label: '🧪 새 실험 시작...', cmd: 'exp-start' },
      { label: '실험을 원본에 합치기...', cmd: 'exp-merge' },
      { label: '실험 버리기...', cmd: 'exp-discard' },
      { label: '다른 브랜치를 여기에 합치기...', cmd: 'merge-branch' },
      { label: '합치기 취소', cmd: 'merge-abort' },
      { sep: true },
      { label: 'GitHub 에 올리기...', cmd: 'github-publish' },
      { label: 'GitHub 와 동기화', cmd: 'github-sync' },
      { label: 'GitHub 에서 저장소 보기', cmd: 'github-open-web' },
      { label: 'GitHub 에서 가져오기...', cmd: 'github-clone' },
    ],
  },
  {
    label: '도움말',
    items: [
      { label: '이용약관', cmd: 'legal-eula' },
      { label: '개인정보 안내', cmd: 'legal-privacy' },
      { label: '오픈소스 라이선스', cmd: 'legal-notices' },
      { label: '소스 코드 라이선스 (MIT)', cmd: 'legal-license' },
      { label: '이름·로고 사용 안내', cmd: 'legal-trademarks' },
      { sep: true },
      { label: 'Mini Code 정보', cmd: 'about' },
    ],
  },
];

/** 도움말 문서 열기 (마크다운이면 미리보기도) */
async function openLegal(which: 'eula' | 'privacy' | 'notices' | 'license' | 'trademarks') {
  const file = await ipc.appLegal(which);
  if (!file) return;
  await openPath(file);
  const t = activeTab();
  if (t && file.endsWith('.md') && typeof openMdPreview === 'function') openMdPreview(t.model);
}
Object.assign(commands, {
  'legal-eula': () => openLegal('eula'),
  'legal-privacy': () => openLegal('privacy'),
  'legal-notices': () => openLegal('notices'),
  'legal-license': () => openLegal('license'),
  'legal-trademarks': () => openLegal('trademarks'),
  about: async () => {
    const a = await ipc.appAbout();
    const pick = await ipc.choose(
      `Mini Code ${a.version}`,
      `Electron ${a.electron} · Chromium ${a.chrome} · Node.js ${a.node}

소스 코드는 MIT 라이선스로 공개되어 있고, 공식 배포판은 Mini Code 이용약관을 따릅니다.
"Mini Code" 이름과 로고는 오픈소스 라이선스에 포함되지 않습니다.`,
      ['닫기', '이용약관', '오픈소스 라이선스'],
    );
    if (pick === 1) openLegal('eula');
    if (pick === 2) openLegal('notices');
  },
});

// ---------- 단축키 ----------

/** 'Ctrl+Shift+E' → 비교용 키. 한글 입력 상태에서도 되도록 e.code(물리 키) 기준. */
const KEY_CODES: Record<string, string> = {
  '`': 'Backquote', ',': 'Comma', '=': 'Equal', '-': 'Minus', '/': 'Slash', '\\': 'Backslash', Tab: 'Tab',
};
function accelToCode(key: string) {
  if (/^[A-Z]$/.test(key)) return 'Key' + key;
  if (/^[0-9]$/.test(key)) return 'Digit' + key;
  return KEY_CODES[key] ?? key; // F5, F11 ...
}
const shortcutMap = new Map<string, string>(); // "c|s|a|code" -> cmd
for (const m of MENUS) {
  for (const it of m.items) {
    if (!it.accel || !it.cmd || it.showOnly) continue;
    const parts = it.accel.split('+');
    const key = parts.pop()!;
    const id = `${parts.includes('Ctrl')}|${parts.includes('Shift')}|${parts.includes('Alt')}|${accelToCode(key)}`;
    if (!shortcutMap.has(id)) shortcutMap.set(id, it.cmd);
  }
}
shortcutMap.set('true|false|false|NumpadAdd', 'zoom-in');
shortcutMap.set('true|false|false|NumpadSubtract', 'zoom-out');
shortcutMap.set('true|true|false|Equal', 'zoom-in'); // Ctrl++ (Shift 와 함께 누른 경우)

// 캡처 단계에서 먼저 가로채야 편집기/터미널보다 앞선다.
window.addEventListener(
  'keydown',
  (e) => {
    if (e.repeat && e.code !== 'Tab') return;
    const cmd = shortcutMap.get(`${e.ctrlKey}|${e.shiftKey}|${e.altKey}|${e.code}`);
    if (!cmd || !commands[cmd]) return;
    e.preventDefault();
    e.stopPropagation();
    closeMenu();
    commands[cmd]();
  },
  true,
);

// ---------- 메뉴 그리기 ----------

const titlebar = el('titlebar');
const menuButtons = el('tb-menus');
const tbTitle = el('tb-title');
let openMenuIndex = -1;
let dropdown: HTMLDivElement | null = null;
let selectedItem = -1;
let lastFocused: HTMLElement | null = null;

document.addEventListener('focusin', (e) => {
  const t = e.target as HTMLElement;
  if (!titlebar.contains(t) && !dropdown?.contains(t)) lastFocused = t;
});

MENUS.forEach((m, i) => {
  const b = document.createElement('button');
  b.className = 'tb-menu';
  b.textContent = m.label;
  b.addEventListener('mousedown', (e) => {
    e.preventDefault(); // 편집기 포커스를 빼앗지 않게
    if (openMenuIndex === i) closeMenu();
    else openMenu(i);
  });
  b.addEventListener('mouseenter', () => {
    if (openMenuIndex >= 0 && openMenuIndex !== i) openMenu(i);
  });
  menuButtons.appendChild(b);
});

function openMenu(i: number) {
  closeMenu();
  openMenuIndex = i;
  const btn = menuButtons.children[i] as HTMLElement;
  btn.classList.add('open');
  const r = btn.getBoundingClientRect();

  dropdown = document.createElement('div');
  dropdown.className = 'menu-dropdown';
  dropdown.style.left = `${r.left}px`;
  dropdown.style.top = `${r.bottom}px`;
  MENUS[i].items.forEach((it) => {
    const row = document.createElement('div');
    if (it.sep) {
      row.className = 'md-sep';
    } else {
      row.className = 'md-item';
      const label = document.createElement('span');
      label.textContent = it.label!;
      const accel = document.createElement('span');
      accel.className = 'md-accel';
      accel.textContent = it.accel ?? '';
      row.append(label, accel);
      row.addEventListener('mouseenter', () => selectItem([...dropdown!.children].indexOf(row)));
      row.addEventListener('mousedown', (e) => e.preventDefault());
      row.addEventListener('click', () => runItem(it));
    }
    dropdown!.appendChild(row);
  });
  document.body.appendChild(dropdown);
  selectedItem = -1;
}

function closeMenu() {
  if (openMenuIndex >= 0) (menuButtons.children[openMenuIndex] as HTMLElement)?.classList.remove('open');
  openMenuIndex = -1;
  dropdown?.remove();
  dropdown = null;
}

function selectItem(i: number) {
  if (!dropdown) return;
  [...dropdown.children].forEach((c, j) => c.classList.toggle('selected', j === i));
  selectedItem = i;
}

function runItem(it: MenuEntry) {
  closeMenu();
  if (it.cmd) commands[it.cmd]?.();
}

// 메뉴가 열려 있을 때 키보드: 위/아래 이동, 좌/우 다른 메뉴, Enter 실행, Esc 닫기
window.addEventListener(
  'keydown',
  (e) => {
    if (!dropdown) return;
    const items = MENUS[openMenuIndex].items;
    const move = (dir: number) => {
      let i = selectedItem;
      for (let n = 0; n < items.length; n++) {
        i = (i + dir + items.length) % items.length;
        if (!items[i].sep) return selectItem(i);
      }
    };
    switch (e.key) {
      case 'Escape': closeMenu(); break;
      case 'ArrowDown': move(1); break;
      case 'ArrowUp': move(-1); break;
      case 'ArrowRight': openMenu((openMenuIndex + 1) % MENUS.length); break;
      case 'ArrowLeft': openMenu((openMenuIndex - 1 + MENUS.length) % MENUS.length); break;
      case 'Enter':
        if (selectedItem >= 0) runItem(items[selectedItem]);
        break;
      default:
        return;
    }
    e.preventDefault();
    e.stopPropagation();
  },
  true,
);

document.addEventListener('mousedown', (e) => {
  const t = e.target as Node;
  if (dropdown && !dropdown.contains(t) && !menuButtons.contains(t)) closeMenu();
});
window.addEventListener('blur', closeMenu);
window.addEventListener('resize', closeMenu);

// ---------- 제목과 색 ----------

// 문서 제목(renderTabs 에서 바뀜)을 제목 표시줄에 그대로 보여 준다.
const syncTitle = () => (tbTitle.textContent = document.title);
new MutationObserver(syncTitle).observe(document.querySelector('title')!, { childList: true, characterData: true, subtree: true });
syncTitle();

/** 테마가 바뀌면 Windows 가 그리는 최소화/최대화/닫기 버튼 색도 맞춘다 (themes.ts 에서 호출). */
function updateTitleBarColors() {
  const cs = getComputedStyle(document.documentElement);
  const bg = cs.getPropertyValue('--titlebar-bg').trim() || '#333333';
  const fg = cs.getPropertyValue('--fg').trim() || '#cccccc';
  ipc.setTitleBarColors(bg, fg);
}
updateTitleBarColors();
