// 설정 화면 (Ctrl+,): 바꾸면 바로 적용되고 저장된다.

interface Settings {
  fontSize: number;
  fontFamily: string;
  tabSize: number;
  insertSpaces: boolean;
  detectIndentation: boolean;
  wordWrap: 'off' | 'on';
  minimap: boolean;
  lineNumbers: 'on' | 'off' | 'relative';
  renderWhitespace: 'none' | 'selection' | 'all';
  bracketColors: boolean;
  stickyScroll: boolean;
  cursorStyle: 'line' | 'block' | 'underline';
  autoSave: 'off' | 'afterDelay' | 'onFocusChange';
  autoSaveDelay: number;
  formatOnSave: boolean;
  terminalFontSize: number;
  terminalShell: 'powershell' | 'cmd' | 'gitbash' | 'pwsh';
  pythonCommand: string;
  pythonCheckMode: 'off' | 'basic' | 'standard' | 'strict';
  pythonAutoImport: boolean;
  aiBackend: 'claude-code' | 'api';
  aiAgent: 'acceptEdits' | 'default' | 'chat';
  aiModel: string;
  aiEffort: 'low' | 'medium' | 'high';
  mcpEnabled: boolean;
  mcpPort: number;
}

const DEFAULT_SETTINGS: Settings = {
  fontSize: 14,
  fontFamily: "Consolas, 'D2Coding', 'Malgun Gothic', monospace",
  tabSize: 4,
  insertSpaces: true,
  detectIndentation: true,
  wordWrap: 'off',
  minimap: true,
  lineNumbers: 'on',
  renderWhitespace: 'selection',
  bracketColors: true,
  stickyScroll: false,
  cursorStyle: 'line',
  autoSave: 'off',
  autoSaveDelay: 1000,
  formatOnSave: false,
  terminalFontSize: 13,
  terminalShell: 'powershell',
  pythonCommand: 'python',
  pythonCheckMode: 'standard',
  pythonAutoImport: false,
  aiBackend: 'claude-code',
  aiAgent: 'acceptEdits',
  aiModel: 'claude-opus-5-5',
  aiEffort: 'medium',
  mcpEnabled: false,
  mcpPort: 39213,
};

const SETTINGS_KEY = 'mini-code.settings';
const settings: Settings = { ...DEFAULT_SETTINGS, ...loadSettings() };

function loadSettings(): Partial<Settings> {
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
  } catch {
    return {};
  }
}

// ---------- 적용 ----------

function applySettings() {
  const s = settings;
  eachEditor((ed) => ed.updateOptions({
    fontSize: s.fontSize,
    fontFamily: s.fontFamily,
    wordWrap: s.wordWrap,
    minimap: { enabled: s.minimap },
    lineNumbers: s.lineNumbers,
    renderWhitespace: s.renderWhitespace,
    bracketPairColorization: { enabled: s.bracketColors },
    stickyScroll: { enabled: s.stickyScroll },
    cursorStyle: s.cursorStyle,
    detectIndentation: s.detectIndentation,
    tabSize: s.tabSize,
    insertSpaces: s.insertSpaces,
  }));
  for (const m of monaco.editor.getModels()) applyModelSettings(m);
  for (const t of sessions) {
    t.term.options.fontSize = s.terminalFontSize;
    t.fit.fit();
  }
  // Python 검사 수준이 바뀌면 언어 서버에 알린다.
  if (PY_ANALYSIS.typeCheckingMode !== s.pythonCheckMode || PY_ANALYSIS.autoImportCompletions !== s.pythonAutoImport) {
    PY_ANALYSIS.typeCheckingMode = s.pythonCheckMode;
    PY_ANALYSIS.autoImportCompletions = s.pythonAutoImport;
    clientOf('python')?.notify('workspace/didChangeConfiguration', { settings: {} });
  }
}

function applyModelSettings(m: monaco.editor.ITextModel) {
  if (settings.detectIndentation) {
    m.detectIndentation(settings.insertSpaces, settings.tabSize);
  } else {
    m.updateOptions({ tabSize: settings.tabSize, insertSpaces: settings.insertSpaces });
  }
}
monaco.editor.onDidCreateModel((m) => applyModelSettings(m));

/** 설정 하나가 바뀌면 알림 (MCP 서버 켜기/끄기 등에서 사용) */
const settingsChanged = new monaco.Emitter<keyof Settings>();

function setSetting<K extends keyof Settings>(key: K, value: Settings[K]) {
  settings[key] = value;
  const changed: Partial<Settings> = {};
  for (const k of Object.keys(settings) as (keyof Settings)[]) {
    if (settings[k] !== DEFAULT_SETTINGS[k]) (changed as any)[k] = settings[k];
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(changed));
  applySettings();
  settingsChanged.fire(key);
}

// ---------- 자동 저장 / 저장 시 서식 정리 ----------

let autoSaveTimer: number | undefined;
function autoSaveDirty(onlyActive: boolean) {
  for (const t of tabs) {
    if (!t.path || !isDirty(t)) continue; // 새 파일은 위치를 물어봐야 하므로 제외
    if (onlyActive && t.id !== activeId) continue;
    if (tabs.find((o) => o.model === t.model) !== t) continue; // 두 그룹에 같은 파일이면 한 번만
    saveTab(t, false, true);
  }
}

eachEditor((ed) => ed.onDidChangeModelContent(() => {
  if (ed !== editor || settings.autoSave !== 'afterDelay') return;
  clearTimeout(autoSaveTimer);
  autoSaveTimer = window.setTimeout(() => autoSaveDirty(true), Math.max(200, settings.autoSaveDelay));
}));
eachEditor((ed) => ed.onDidBlurEditorText(() => {
  if (settings.autoSave === 'onFocusChange') autoSaveDirty(false);
}));
window.addEventListener('blur', () => {
  if (settings.autoSave === 'onFocusChange') autoSaveDirty(false);
});

beforeSaveHooks.push(async (t) => {
  // 자동 저장 때는 서식 정리를 하지 않는다 (입력 중에 코드가 움직이면 불편)
  if (!settings.formatOnSave || t.id !== activeId || editor.getModel() !== t.model) return;
  await formatActiveDocument(true);
});

// ---------- 설정 화면 ----------

type Field =
  | { key: keyof Settings; label: string; desc?: string; type: 'number'; min?: number; max?: number; step?: number }
  | { key: keyof Settings; label: string; desc?: string; type: 'text' }
  | { key: keyof Settings; label: string; desc?: string; type: 'bool' }
  | { key: keyof Settings; label: string; desc?: string; type: 'select'; options: [string, string][] };

const SETTINGS_UI: { section: string; fields: Field[] }[] = [
  {
    section: '편집기',
    fields: [
      { key: 'fontSize', label: '글꼴 크기', type: 'number', min: 8, max: 40 },
      { key: 'fontFamily', label: '글꼴', desc: '쉼표로 여러 개를 쓰면 앞에서부터 있는 글꼴을 씁니다.', type: 'text' },
      { key: 'tabSize', label: '탭 크기', type: 'select', options: [['2', '2칸'], ['4', '4칸'], ['8', '8칸']] },
      { key: 'insertSpaces', label: '탭 대신 공백으로 들여쓰기', type: 'bool' },
      { key: 'detectIndentation', label: '들여쓰기 자동 감지', desc: '파일 내용을 보고 탭/공백과 칸 수를 정합니다.', type: 'bool' },
      { key: 'wordWrap', label: '자동 줄바꿈', type: 'select', options: [['off', '끔'], ['on', '창 너비에 맞춰 줄바꿈']] },
      { key: 'lineNumbers', label: '줄 번호', type: 'select', options: [['on', '표시'], ['relative', '상대 번호'], ['off', '숨김']] },
      { key: 'minimap', label: '미니맵 표시', type: 'bool' },
      { key: 'stickyScroll', label: '고정 스크롤', desc: '스크롤할 때 현재 함수/클래스 이름을 위에 고정해 보여줍니다.', type: 'bool' },
      { key: 'bracketColors', label: '괄호 색 구분', type: 'bool' },
      {
        key: 'renderWhitespace',
        label: '공백 문자 표시',
        type: 'select',
        options: [['none', '표시 안 함'], ['selection', '선택한 부분만'], ['all', '모두']],
      },
      { key: 'cursorStyle', label: '커서 모양', type: 'select', options: [['line', '세로선'], ['block', '블록'], ['underline', '밑줄']] },
    ],
  },
  {
    section: '파일',
    fields: [
      {
        key: 'autoSave',
        label: '자동 저장',
        type: 'select',
        options: [['off', '끔'], ['afterDelay', '입력을 멈추면'], ['onFocusChange', '다른 곳을 클릭하면']],
      },
      { key: 'autoSaveDelay', label: '자동 저장 대기 시간 (ms)', desc: '"입력을 멈추면" 일 때만 사용됩니다.', type: 'number', min: 200, max: 10000, step: 100 },
      { key: 'formatOnSave', label: '저장할 때 서식 정리', desc: 'Ctrl+S 로 저장할 때 코드 모양을 자동으로 정리합니다.', type: 'bool' },
    ],
  },
  {
    section: '터미널',
    fields: [
      { key: 'terminalFontSize', label: '터미널 글꼴 크기', type: 'number', min: 8, max: 32 },
      {
        key: 'terminalShell',
        label: '기본 셸',
        desc: '새로 여는 터미널부터 적용됩니다. (파일 실행은 항상 PowerShell)',
        type: 'select',
        options: [['powershell', 'Windows PowerShell'], ['pwsh', 'PowerShell 7 (pwsh)'], ['cmd', '명령 프롬프트 (cmd)'], ['gitbash', 'Git Bash']],
      },
    ],
  },
  {
    section: 'Python',
    fields: [
      { key: 'pythonCommand', label: 'Python 실행 명령', desc: 'F5 로 실행할 때 쓰는 명령 (예: python, py, python3)', type: 'text' },
      {
        key: 'pythonCheckMode',
        label: '타입 검사 수준',
        desc: '언어 서버가 얼마나 엄격하게 오류를 표시할지 정합니다.',
        type: 'select',
        options: [['off', '끔 (문법 오류만)'], ['basic', '기본'], ['standard', '보통'], ['strict', '엄격']],
      },
      {
        key: 'pythonAutoImport',
        label: '자동 import 제안',
        desc: '아직 import 하지 않은 모듈과 함수도 자동완성에 보여 주고, 고르면 import 줄을 넣어 줍니다. 켜면 자동완성이 느려질 수 있어요 (설치한 패키지가 많을수록).',
        type: 'bool',
      },
    ],
  },
  {
    section: 'AI 도우미',
    fields: [
      {
        key: 'aiBackend',
        label: '연결 방식',
        desc: 'Claude Code: 설치된 Claude Code 에 로그인한 Pro/Max 구독으로 대화합니다 (API 키 불필요). API: console.anthropic.com 의 API 키와 크레딧을 씁니다.',
        type: 'select',
        options: [['claude-code', 'Claude Code (Pro/Max 구독)'], ['api', 'Claude API (API 키)']],
      },
      {
        key: 'aiAgent',
        label: 'Claude 가 할 수 있는 일 (Claude Code 연결일 때)',
        desc: '에이전트: 채팅으로 프로젝트 분석, 새 프로젝트 만들기, 코드 수정, 명령 실행까지 합니다 (열린 폴더 안에서). 허락이 필요한 작업은 채팅창에서 묻습니다.',
        type: 'select',
        options: [
          ['acceptEdits', '에이전트 — 파일 수정은 바로, 명령 실행은 묻기'],
          ['default', '에이전트 — 파일 수정·명령 실행 모두 묻기'],
          ['chat', '대화만 — 파일을 건드리지 않음'],
        ],
      },
      {
        key: 'aiModel',
        label: 'Claude 모델',
        desc: 'Opus 가 가장 똑똑하고, Sonnet 은 더 빠르고 저렴하며, Haiku 는 가장 빠르고 저렴합니다.',
        type: 'select',
        options: [['claude-opus-5-5', 'Claude Opus 5.5'], ['claude-sonnet-5-5', 'Claude Sonnet 5.5'], ['claude-haiku-5-5', 'Claude Haiku 5.5']],
      },
      {
        key: 'aiEffort',
        label: '생각하는 정도',
        desc: '높을수록 어려운 문제를 더 잘 풀지만 느리고 토큰을 더 씁니다.',
        type: 'select',
        options: [['low', '낮음 (빠름)'], ['medium', '보통'], ['high', '높음 (꼼꼼함)']],
      },
    ],
  },
  {
    section: 'MCP (Claude Code · Claude Desktop 연결)',
    fields: [
      {
        key: 'mcpEnabled',
        label: 'MCP 서버 켜기',
        desc: 'Claude Code 나 Claude Desktop(Pro/Max 구독)이 지금 보고 있는 파일, 선택한 부분, 오류 목록을 보고 코드를 고칠 수 있게 합니다. 이 컴퓨터 안에서만 연결되며 토큰이 있어야 합니다. API 키는 필요 없습니다.',
        type: 'bool',
      },
      { key: 'mcpPort', label: 'MCP 포트', desc: '다른 프로그램과 겹치면 바꾸세요. 바꾸면 Claude 에 다시 등록해야 합니다.', type: 'number', min: 1024, max: 65535 },
    ],
  },
];

const settingsBox = el('settings');
const settingsList = el('settings-list');
const settingsSearch = el<HTMLInputElement>('settings-search');

function renderSettings() {
  const q = settingsSearch.value.trim().toLowerCase();
  settingsList.replaceChildren();

  // 테마는 테마 목록에서 고른다.
  const sections = [
    {
      section: '일반',
      fields: [] as Field[],
      extra: () => {
        const row = settingRow('색 테마', '방향키로 미리보기하며 고를 수도 있습니다 (Ctrl+Alt+T).');
        const sel = document.createElement('select');
        for (const t of THEMES) sel.add(new Option(t.label, t.id, false, t.id === currentTheme.id));
        sel.onchange = () => applyTheme(THEMES.find((t) => t.id === sel.value)!);
        row.querySelector('.st-control')!.appendChild(sel);
        return '색 테마 theme'.includes(q) || !q ? row : null;
      },
    },
    ...SETTINGS_UI.map((s) => ({
      ...s,
      extra: (s.section === 'AI 도우미'
        ? () => ('api 키 key claude ai 도우미'.includes(q) || !q ? aiKeyRow() : null)
        : s.section.startsWith('MCP')
          ? () => ('mcp claude code desktop 연결 토큰'.includes(q) || !q ? mcpConnectRow() : null)
          : undefined) as undefined | (() => HTMLElement | null),
    })),
  ];

  for (const sec of sections) {
    const rows: HTMLElement[] = [];
    const extra = sec.extra?.();
    const extraLast = sec.section.startsWith('MCP'); // MCP 는 켜기 스위치 아래에 연결 방법
    if (extra && !extraLast) rows.push(extra);
    for (const f of sec.fields) {
      if (q && !`${f.label} ${f.desc ?? ''} ${f.key}`.toLowerCase().includes(q)) continue;
      rows.push(fieldRow(f));
    }
    if (extra && extraLast) rows.push(extra);
    if (!rows.length) continue;
    const h = document.createElement('h2');
    h.textContent = sec.section;
    settingsList.append(h, ...rows);
  }
  if (!settingsList.children.length) {
    const p = document.createElement('p');
    p.className = 'st-empty';
    p.textContent = '일치하는 설정이 없습니다.';
    settingsList.appendChild(p);
  }
}

function settingRow(label: string, desc?: string) {
  const row = document.createElement('div');
  row.className = 'st-row';
  const t = document.createElement('div');
  t.className = 'st-label';
  t.textContent = label;
  row.appendChild(t);
  if (desc) {
    const d = document.createElement('div');
    d.className = 'st-desc';
    d.textContent = desc;
    row.appendChild(d);
  }
  const ctl = document.createElement('div');
  ctl.className = 'st-control';
  row.appendChild(ctl);
  return row;
}

function fieldRow(f: Field) {
  const row = settingRow(f.label, f.desc);
  const ctl = row.querySelector('.st-control')!;
  const value = settings[f.key];
  const modified = value !== DEFAULT_SETTINGS[f.key];
  row.classList.toggle('modified', modified);

  if (f.type === 'bool') {
    const label = document.createElement('label');
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = value as boolean;
    cb.onchange = () => {
      setSetting(f.key, cb.checked as never);
      row.classList.toggle('modified', settings[f.key] !== DEFAULT_SETTINGS[f.key]);
    };
    label.append(cb, document.createTextNode(cb.checked ? ' 켜짐' : ' 꺼짐'));
    cb.addEventListener('change', () => (label.lastChild!.textContent = cb.checked ? ' 켜짐' : ' 꺼짐'));
    ctl.appendChild(label);
  } else if (f.type === 'select') {
    const sel = document.createElement('select');
    for (const [v, text] of f.options) sel.add(new Option(text, v, false, String(value) === v));
    sel.onchange = () => {
      const v = typeof DEFAULT_SETTINGS[f.key] === 'number' ? Number(sel.value) : sel.value;
      setSetting(f.key, v as never);
      row.classList.toggle('modified', settings[f.key] !== DEFAULT_SETTINGS[f.key]);
    };
    ctl.appendChild(sel);
  } else {
    const inp = document.createElement('input');
    inp.type = f.type === 'number' ? 'number' : 'text';
    inp.value = String(value);
    inp.spellcheck = false;
    if (f.type === 'number') {
      if (f.min !== undefined) inp.min = String(f.min);
      if (f.max !== undefined) inp.max = String(f.max);
      if (f.step !== undefined) inp.step = String(f.step);
    }
    inp.onchange = () => {
      let v: string | number = inp.value;
      if (f.type === 'number') {
        v = Math.min(f.max ?? Infinity, Math.max(f.min ?? -Infinity, Number(inp.value) || (DEFAULT_SETTINGS[f.key] as number)));
        inp.value = String(v);
      } else if (!String(v).trim()) {
        v = DEFAULT_SETTINGS[f.key] as string;
        inp.value = v;
      }
      setSetting(f.key, v as never);
      row.classList.toggle('modified', settings[f.key] !== DEFAULT_SETTINGS[f.key]);
    };
    ctl.appendChild(inp);
  }

  // 기본값으로 되돌리기
  const reset = document.createElement('button');
  reset.className = 'st-reset';
  reset.title = '기본값으로';
  reset.textContent = '↺';
  reset.onclick = () => {
    setSetting(f.key, DEFAULT_SETTINGS[f.key] as never);
    renderSettings();
  };
  ctl.appendChild(reset);
  return row;
}

/** API 키 입력 (키는 메인 프로세스가 암호화해 저장하고, 화면에는 다시 보여 주지 않는다) */
function aiKeyRow() {
  const row = settingRow('Claude API 키', 'console.anthropic.com 에서 만든 키를 넣으세요. 이 컴퓨터에 암호화되어 저장되며 화면에 다시 표시되지 않습니다.');
  const ctl = row.querySelector('.st-control')!;
  const inp = document.createElement('input');
  inp.type = 'password';
  inp.placeholder = 'sk-ant-...';
  inp.className = 'ai-key';
  inp.autocomplete = 'off';
  inp.spellcheck = false;
  const save = document.createElement('button');
  save.className = 'st-btn';
  save.textContent = '저장';
  const clear = document.createElement('button');
  clear.className = 'st-btn';
  clear.textContent = '삭제';
  const status = document.createElement('div');
  status.className = 'st-desc st-key-status';
  const refreshStatus = async () => {
    const st = await ipc.aiKeyStatus();
    clear.hidden = !st.stored;
    status.textContent = st.stored
      ? '✓ 저장된 키가 있습니다.'
      : st.env
        ? '환경 변수(ANTHROPIC_API_KEY)의 키를 사용합니다.'
        : '저장된 키가 없습니다.';
  };
  save.onclick = async () => {
    const r = await ipc.aiSetKey(inp.value);
    inp.value = '';
    if (!r.ok) toast(r.message ?? '저장하지 못했습니다.', 'error');
    else toast('API 키를 저장했습니다.');
    refreshStatus();
  };
  // 주의: onkeydown 에서 false 를 돌려주면 모든 키 입력이 막힌다 → addEventListener + 블록으로
  inp.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') save.click();
  });
  // 입력한 키를 잠깐 보이게 (붙여넣은 키가 맞는지 확인용)
  const eye = document.createElement('button');
  eye.className = 'st-reset st-eye';
  eye.title = '키 보이기/숨기기';
  eye.textContent = '👁';
  eye.onclick = () => {
    inp.type = inp.type === 'password' ? 'text' : 'password';
    eye.classList.toggle('on', inp.type === 'text');
    inp.focus();
  };
  clear.onclick = async () => {
    await ipc.aiClearKey();
    toast('API 키를 삭제했습니다.');
    refreshStatus();
  };
  ctl.append(inp, eye, save, clear);
  row.appendChild(status);
  refreshStatus();
  return row;
}

/** 검색어를 넣은 채로 설정 열기 (예: 'AI') */
function openSettingsAt(query: string) {
  openSettings();
  settingsSearch.value = query;
  renderSettings();
}

function openSettings() {
  settingsBox.hidden = false;
  settingsSearch.value = '';
  renderSettings();
  settingsSearch.focus();
}
function closeSettings() {
  settingsBox.hidden = true;
  editor.focus();
}

settingsSearch.addEventListener('input', renderSettings);
settingsBox.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') closeSettings();
});
settingsBox.addEventListener('mousedown', (e) => {
  if (e.target === settingsBox) closeSettings(); // 바깥(어두운 부분) 클릭
});
el('settings-close').onclick = closeSettings;

commands['open-settings'] = openSettings;
applySettings();
