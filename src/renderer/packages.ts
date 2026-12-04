// Python 패키지 관리 (사이드바 "패키지" 뷰)
//  - 프로젝트에 가상환경(.venv / venv)이 있으면 그 환경을, 없으면 설정의 Python 을 쓴다.
//  - 설치/삭제는 pip 을 메인 프로세스에서 실행한다 (pkg.ts).
//  - import 오류(💡)나 터미널의 ModuleNotFoundError 에서 바로 설치할 수 있다.

// ---------- 프로젝트 Python (가상환경) ----------

const VENV_DIRS = ['.venv', 'venv', 'env'];

async function findVenvPython(root: string | null): Promise<string | null> {
  if (!root) return null;
  for (const d of VENV_DIRS) {
    const p = joinPath(root, `${d}\\Scripts\\python.exe`);
    if ((await ipc.isDir(p)) === false) return p;
  }
  return null;
}

/** 패키지 설치·실행에 쓸 Python 명령 */
function projectPython(): string {
  return pyVenvPython ?? (settings.pythonCommand.trim() || 'python');
}

/** 가상환경이 생기거나 없어졌는지 다시 확인하고, 바뀌었으면 언어 서버에 알린다 */
async function pyOnFolderChanged() {
  const found = await findVenvPython(rootFolder);
  const changed = found !== pyVenvPython;
  pyVenvPython = found;
  if (changed) pyNotifyLsp();
  if (currentView === 'pkg') pkgRefresh();
  pkgRenderEnv();
}

/** 언어 서버가 패키지를 다시 찾게 한다 (설치·가상환경 변경 후) */
function pyNotifyLsp() {
  clientOf('python')?.notify('workspace/didChangeConfiguration', { settings: {} });
}

// 탐색기에서 .venv 폴더가 생기거나 지워지면 다시 확인
ipc.onFsChanged((changes) => {
  if (changes.some((c) => /[\\/](\.venv|venv|env)([\\/]Scripts)?$/i.test(c.path) || /[\\/]Scripts[\\/]python\.exe$/i.test(c.path))) pyOnFolderChanged();
});

// ---------- import 이름 → pip 패키지 이름 ----------

const PIP_ALIASES: Record<string, string> = {
  cv2: 'opencv-python', PIL: 'pillow', sklearn: 'scikit-learn', skimage: 'scikit-image', bs4: 'beautifulsoup4',
  yaml: 'pyyaml', dotenv: 'python-dotenv', win32api: 'pywin32', win32con: 'pywin32', win32gui: 'pywin32',
  Crypto: 'pycryptodome', serial: 'pyserial', dateutil: 'python-dateutil', docx: 'python-docx', pptx: 'python-pptx',
  telegram: 'python-telegram-bot', discord: 'discord.py', OpenGL: 'PyOpenGL', usb: 'pyusb', magic: 'python-magic',
  jwt: 'PyJWT', fitz: 'PyMuPDF', google: 'google-api-python-client', attr: 'attrs', MySQLdb: 'mysqlclient',
  psycopg2: 'psycopg2-binary', speech_recognition: 'SpeechRecognition', pyautogui: 'pyautogui', wx: 'wxPython',
  gi: 'PyGObject', Levenshtein: 'python-Levenshtein', jose: 'python-jose', multipart: 'python-multipart', zmq: 'pyzmq',
};

/** import 한 모듈 이름으로 설치할 패키지 이름을 짐작 */
function pipNameFor(module: string) {
  const top = module.split('.')[0];
  return PIP_ALIASES[top] ?? top;
}

// ---------- 설치 / 삭제 ----------

let pkgBusy: string | null = null;

// ---------- 설치 진행 창 (오른쪽 아래) ----------
//  📦 requests, pandas 설치 중…                 12초  ✕
//  ▓▓▓░░░░ (움직이는 막대)
//  내려받는 중: pandas (11.6 MB)
//  자세히 ▸  → pip 출력 그대로

const pkgTask = document.createElement('div');
pkgTask.id = 'pkg-task';
pkgTask.hidden = true;
pkgTask.innerHTML = `
  <div class="pt-head"><span class="pt-icon"></span><span class="pt-title"></span><span class="pt-time"></span><button class="pt-close" title="닫기">✕</button></div>
  <div class="pt-bar"><span></span></div>
  <div class="pt-step"></div>
  <div class="pt-foot"><button class="pt-more">자세히 ▸</button><span class="pt-count"></span><span class="spacer"></span><span class="pt-acts"></span></div>
  <pre class="pt-log" hidden></pre>`;
document.body.appendChild(pkgTask);
const ptQ = <T extends HTMLElement = HTMLElement>(s: string) => pkgTask.querySelector<T>(s)!;
const ptLog = ptQ<HTMLPreElement>('.pt-log');
let ptRunning = false;
let ptStart = 0;
let ptTimer: number | undefined;
let ptHideTimer: number | undefined;
let ptLine = '';
const ptCollected = new Set<string>();

function ptShowLog(show: boolean) {
  ptLog.hidden = !show;
  ptQ('.pt-more').textContent = show ? '자세히 ▾' : '자세히 ▸';
  if (show) ptLog.scrollTop = ptLog.scrollHeight;
}
ptQ('.pt-more').onclick = () => ptShowLog(!!ptLog.hidden);
ptQ('.pt-close').onclick = () => {
  pkgTask.hidden = true;
  if (ptRunning) toast('설치는 계속 진행됩니다. 끝나면 알려 드릴게요.');
};
pkgTask.addEventListener('mouseenter', () => clearTimeout(ptHideTimer));

const ptSecs = () => {
  const s = Math.round((Date.now() - ptStart) / 1000);
  return s < 60 ? `${s}초` : `${Math.floor(s / 60)}분 ${s % 60}초`;
};

function pkgTaskStart(title: string, firstStep = '준비하는 중…') {
  clearTimeout(ptHideTimer);
  clearInterval(ptTimer);
  ptRunning = true;
  ptStart = Date.now();
  ptLine = '';
  ptCollected.clear();
  pkgTask.className = 'running';
  pkgTask.hidden = false;
  ptQ('.pt-icon').textContent = '📦';
  ptQ('.pt-title').textContent = title;
  ptQ('.pt-step').textContent = firstStep;
  ptQ('.pt-count').textContent = '';
  ptQ('.pt-acts').replaceChildren();
  ptLog.textContent = '';
  ptShowLog(false);
  ptQ('.pt-time').textContent = '0초';
  ptTimer = window.setInterval(() => {
    ptQ('.pt-time').textContent = ptSecs();
    // 오래 걸리면 기다리라고 알려 준다 (큰 패키지는 1분 넘게 걸림)
    const s = (Date.now() - ptStart) / 1000;
    if (s > 25 && !ptQ('.pt-step').dataset.slow) {
      ptQ('.pt-step').dataset.slow = '1';
      ptQ('.pt-count').textContent = '큰 패키지는 몇 분 걸릴 수 있어요';
    }
  }, 1000);
  delete ptQ('.pt-step').dataset.slow;
}

/** pip 출력 한 줄 → 지금 하는 일 (한국어) */
function ptStepOf(line: string): string | null {
  let m;
  const short = (f: string) => f.split(/[\\/]/).pop()!.replace(/-(py\d|cp\d).*$/, '').replace(/\.(whl|tar\.gz|zip)$/, '');
  if ((m = line.match(/^Collecting (\S+)/))) {
    ptCollected.add(m[1].toLowerCase());
    return `${m[1]} 찾는 중…`;
  }
  if ((m = line.match(/^\s*Downloading (\S+)(?: \((.+?)\))?/))) return `내려받는 중: ${short(m[1])}${m[2] ? ` (${m[2]})` : ''}`;
  if ((m = line.match(/^\s*Using cached (\S+)/))) return `저장해 둔 파일 사용: ${short(m[1])}`;
  if ((m = line.match(/^Requirement already satisfied: (\S+)/))) return `${m[1]} 은(는) 이미 설치되어 있어요`;
  if (/^\s*(Building wheel|Building wheels|Preparing metadata|Getting requirements)/.test(line)) return '패키지를 준비(빌드)하는 중… 시간이 조금 걸릴 수 있어요';
  if ((m = line.match(/^Installing collected packages: (.+)/))) return `설치하는 중: ${m[1]}`;
  if ((m = line.match(/^\s*Attempting uninstall: (\S+)/))) return `이전 버전 정리 중: ${m[1]}`;
  if ((m = line.match(/^Successfully installed (.+)/))) return `설치됨: ${m[1]}`;
  // npm / go / cargo
  if ((m = line.match(/^added (\d+) packages?/))) return `설치됨: 패키지 ${m[1]}개`;
  if ((m = line.match(/^go: downloading (\S+) (\S+)/))) return `내려받는 중: ${m[1]} ${m[2]}`;
  if ((m = line.match(/^go: added (\S+) (\S+)/))) return `설치됨: ${m[1]} ${m[2]}`;
  if ((m = line.match(/^go: creating new go\.mod/))) return 'go.mod 를 만드는 중…';
  if ((m = line.match(/^\s*Updating crates\.io index/))) return 'crates.io 목록을 확인하는 중…';
  if ((m = line.match(/^\s*Adding (\S+) (\S+) to dependencies/))) return `Cargo.toml 에 넣는 중: ${m[1]} ${m[2]}`;
  if (/^(ERROR|error):/.test(line)) return line.replace(/^(ERROR|error):\s*/, '오류: ');
  return null;
}

ipc.onPkgOutput((text) => {
  if (!ptRunning) return;
  ptLog.textContent += text.replace(/\r(?!\n)/g, '\n');
  if (ptLog.textContent.length > 60000) ptLog.textContent = ptLog.textContent.slice(-50000);
  if (!ptLog.hidden) ptLog.scrollTop = ptLog.scrollHeight;
  ptLine += text;
  const lines = ptLine.split(/\r?\n|\r/);
  ptLine = lines.pop() ?? '';
  for (const l of lines) {
    const step = ptStepOf(l);
    if (step) ptQ('.pt-step').textContent = step;
  }
  if (ptCollected.size > 1 && !ptQ('.pt-step').dataset.slow) ptQ('.pt-count').textContent = `패키지 ${ptCollected.size}개 확인함`;
});

function pkgTaskDone(ok: boolean, title: string, step: string, action?: { label: string; fn: () => void }) {
  ptRunning = false;
  clearInterval(ptTimer);
  pkgTask.className = ok ? 'ok' : 'fail';
  pkgTask.hidden = false;
  ptQ('.pt-icon').textContent = ok ? '✓' : '!';
  ptQ('.pt-title').textContent = title;
  ptQ('.pt-time').textContent = ptSecs();
  ptQ('.pt-step').textContent = step;
  ptQ('.pt-count').textContent = '';
  const acts = ptQ('.pt-acts');
  acts.replaceChildren();
  if (action) {
    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = action.label;
    b.onclick = () => {
      pkgTask.hidden = true;
      action.fn();
    };
    acts.appendChild(b);
  }
  if (!ok) ptShowLog(true); // 실패하면 무슨 일이 있었는지 바로 보이게
  else ptHideTimer = window.setTimeout(() => (pkgTask.hidden = true), action ? 15000 : 6000);
}

/** 패키지를 설치한다. 진행 상황은 오른쪽 아래 설치 창에 보여 준다. */
async function pkgInstall(
  names: string[],
  opts: { upgrade?: boolean; quiet?: boolean; after?: { label: string; fn: () => void } } = {},
): Promise<boolean> {
  if (pkgBusy) {
    toast(`다른 작업 중입니다: ${pkgBusy}`);
    pkgTask.hidden = false;
    return false;
  }
  const list = names.join(', ');
  pkgBusy = `${opts.upgrade ? '업데이트' : '설치'} 중: ${list}`;
  pkgRenderBusy();
  pkgTaskStart(`${list} ${opts.upgrade ? '업데이트' : '설치'} 중…`, `${pyVenvPython ? '가상환경(.venv)에' : '시스템 Python 에'} 설치를 시작합니다…`);
  const r = await ipc.pkgInstall(projectPython(), rootFolder, names, opts.upgrade);
  pkgBusy = null;
  pkgRenderBusy();
  if (r.ok) {
    pkgTaskDone(true, `설치 완료: ${list}`, `${names.length > 1 ? `${names.length}개 패키지를 ` : ''}${pyVenvPython ? '가상환경(.venv)에' : ''} 설치했어요.`.trim(), opts.after);
    pyNotifyLsp();
  } else {
    pkgTaskDone(false, `설치 실패: ${list}`, r.message ?? '실패했습니다.');
  }
  if (currentView === 'pkg') pkgRefresh();
  return r.ok;
}

async function pkgUninstall(name: string) {
  if (pkgBusy) return toast(`다른 작업 중입니다: ${pkgBusy}`);
  if (!(await ipc.confirm(`'${name}' 패키지를 삭제할까요?`, '이 패키지를 쓰는 코드는 다시 설치하기 전까지 실행되지 않습니다.', '삭제'))) return;
  pkgBusy = `삭제 중: ${name}`;
  pkgRenderBusy();
  const r = await ipc.pkgUninstall(projectPython(), rootFolder, name);
  pkgBusy = null;
  pkgRenderBusy();
  if (r.ok) {
    toast(`삭제했습니다: ${name}`);
    pyNotifyLsp();
  } else toast(`삭제 실패: ${r.message}`, 'error');
  pkgRefresh();
}

/** 프로젝트에 가상환경(.venv)을 만든다 */
async function pkgCreateVenv() {
  if (!rootFolder) return toast('먼저 폴더를 여세요.');
  if (pkgBusy) return toast(`다른 작업 중입니다: ${pkgBusy}`);
  pkgBusy = '가상환경 만드는 중… (10~30초)';
  pkgRenderBusy();
  pkgTaskStart('가상환경(.venv) 만드는 중…', '이 프로젝트 전용 패키지 공간을 만들고 있어요 (10~30초)');
  const r = await ipc.pkgCreateVenv(settings.pythonCommand.trim() || 'python', rootFolder);
  pkgBusy = null;
  pkgRenderBusy();
  if (!r.ok) return pkgTaskDone(false, '가상환경을 만들지 못했습니다', r.message ?? '실패했습니다.');
  pkgTaskDone(true, '가상환경(.venv)을 만들었습니다', '이제 패키지는 이 프로젝트에만 설치됩니다.');
  await pyOnFolderChanged();
}

// ---------- 패키지 뷰 ----------

const POPULAR_PKGS: [string, string][] = [
  ['requests', '인터넷에서 데이터 가져오기'],
  ['numpy', '빠른 수치 계산, 배열'],
  ['pandas', '표(엑셀 같은) 데이터 다루기'],
  ['matplotlib', '그래프 그리기'],
  ['pygame', '2D 게임 만들기'],
  ['flask', '간단한 웹 서버'],
  ['beautifulsoup4', '웹 페이지 내용 뽑기 (크롤링)'],
  ['pillow', '이미지 열기·편집'],
  ['openpyxl', '엑셀 파일 읽고 쓰기'],
  ['python-dotenv', '.env 파일 설정 읽기'],
];

let pkgInstalled: { name: string; version: string }[] = [];
let pkgListError: string | null = null;
let pkgLoading = false;
const pkgView = el('view-pkg');
const pkgSearch = pkgView.querySelector<HTMLInputElement>('#pkg-search')!;
const pkgListEl = pkgView.querySelector<HTMLElement>('#pkg-list')!;
const pkgEnvEl = pkgView.querySelector<HTMLElement>('#pkg-env')!;
const pkgBusyEl = pkgView.querySelector<HTMLElement>('#pkg-busy')!;
const pkgFound = pkgView.querySelector<HTMLElement>('#pkg-found')!;

const normPkg = (n: string) => n.toLowerCase().replace(/[-_.]+/g, '-');
const isInstalled = (n: string) => pkgInstalled.some((p) => normPkg(p.name) === normPkg(n));

function pkgRenderBusy() {
  pkgBusyEl.hidden = !pkgBusy;
  pkgBusyEl.textContent = pkgBusy ?? '';
  pkgView.classList.toggle('busy', !!pkgBusy);
}

function pkgRenderEnv() {
  pkgEnvEl.replaceChildren();
  const label = document.createElement('span');
  label.className = 'pkg-env-label';
  if (pyVenvPython) {
    const dir = baseName(dirName(dirName(pyVenvPython)));
    label.innerHTML = `<b>가상환경</b> ${dir}`;
    label.title = pyVenvPython;
    pkgEnvEl.append(label);
  } else {
    label.innerHTML = `<b>시스템 Python</b> (${settings.pythonCommand})`;
    label.title = '설치한 패키지가 컴퓨터 전체에 적용됩니다';
    pkgEnvEl.append(label);
    if (rootFolder) {
      const b = document.createElement('button');
      b.textContent = '가상환경 만들기';
      b.title = '이 프로젝트 전용 패키지 공간(.venv)을 만듭니다. 추천!';
      b.onclick = pkgCreateVenv;
      pkgEnvEl.append(b);
    }
  }
}

function pkgRenderList() {
  pkgListEl.replaceChildren();
  const q = normPkg(pkgSearch.value.trim());

  // 많이 쓰는 패키지 (아직 안 깐 것)
  const popular = POPULAR_PKGS.filter(([n]) => !isInstalled(n) && (!q || normPkg(n).includes(q)));
  if (popular.length && !pkgListError) {
    const h = document.createElement('div');
    h.className = 'pkg-sec';
    h.textContent = '많이 쓰는 패키지';
    pkgListEl.append(h);
    for (const [n, desc] of popular) {
      const row = document.createElement('div');
      row.className = 'pkg-row';
      row.innerHTML = `<div class="pkg-main"><span class="pkg-name"></span><span class="pkg-desc"></span></div>`;
      row.querySelector('.pkg-name')!.textContent = n;
      row.querySelector('.pkg-desc')!.textContent = desc;
      const b = document.createElement('button');
      b.className = 'pkg-act primary';
      b.textContent = '설치';
      b.onclick = () => pkgInstall([n]);
      row.append(b);
      pkgListEl.append(row);
    }
  }

  const h = document.createElement('div');
  h.className = 'pkg-sec';
  h.textContent = pkgLoading ? '설치된 패키지 (불러오는 중…)' : `설치된 패키지 ${pkgInstalled.length}개`;
  pkgListEl.append(h);
  if (pkgListError) {
    const e = document.createElement('div');
    e.className = 'pkg-empty error';
    e.textContent = pkgListError;
    pkgListEl.append(e);
    return;
  }
  const list = pkgInstalled.filter((p) => !q || normPkg(p.name).includes(q));
  for (const p of list) {
    const row = document.createElement('div');
    row.className = 'pkg-row installed';
    row.innerHTML = `<div class="pkg-main"><span class="pkg-name"></span><span class="pkg-ver"></span></div>`;
    row.querySelector('.pkg-name')!.textContent = p.name;
    row.querySelector('.pkg-ver')!.textContent = p.version;
    const up = document.createElement('button');
    up.className = 'pkg-act';
    up.textContent = '↑';
    up.title = '최신 버전으로 업데이트';
    up.onclick = () => pkgInstall([p.name], { upgrade: true });
    const del = document.createElement('button');
    del.className = 'pkg-act';
    del.textContent = '✕';
    del.title = '삭제';
    del.onclick = () => pkgUninstall(p.name);
    row.append(up, del);
    pkgListEl.append(row);
  }
  if (!list.length && !pkgLoading) {
    const e = document.createElement('div');
    e.className = 'pkg-empty';
    e.textContent = q ? '설치된 것 중에는 없습니다. Enter 를 눌러 PyPI 에서 찾아보세요.' : '아직 설치한 패키지가 없습니다.';
    pkgListEl.append(e);
  }
}

let pkgRefreshSeq = 0;
async function pkgRefresh() {
  const seq = ++pkgRefreshSeq;
  pkgLoading = true;
  pkgRenderEnv();
  pkgRenderList();
  const r = await ipc.pkgList(projectPython(), rootFolder);
  if (seq !== pkgRefreshSeq) return;
  pkgLoading = false;
  pkgListError = r.ok ? null : (r.message ?? '패키지 목록을 읽지 못했습니다.');
  pkgInstalled = r.packages.filter((p) => !['pip', 'setuptools', 'wheel'].includes(p.name.toLowerCase()));
  pkgInstalled.sort((a, b) => a.name.localeCompare(b.name));
  pkgRenderList();
}

/** 검색창에서 Enter: PyPI 에서 정확한 이름으로 찾기 */
async function pkgLookup() {
  const name = pkgSearch.value.trim();
  pkgFound.hidden = true;
  if (!name) return;
  pkgFound.hidden = false;
  pkgFound.textContent = `PyPI 에서 '${name}' 찾는 중…`;
  const info = await ipc.pkgInfo(pipNameFor(name));
  if (pkgSearch.value.trim() !== name) return;
  pkgFound.replaceChildren();
  if (!info) {
    pkgFound.textContent = `PyPI 에서 '${name}' 패키지를 찾지 못했습니다. 이름을 정확히 적어 보세요.`;
    return;
  }
  const main = document.createElement('div');
  main.className = 'pkg-main';
  main.innerHTML = `<span class="pkg-name"></span><span class="pkg-ver"></span><span class="pkg-desc"></span>`;
  main.querySelector('.pkg-name')!.textContent = info.name;
  main.querySelector('.pkg-ver')!.textContent = info.version;
  main.querySelector('.pkg-desc')!.textContent = info.summary;
  const b = document.createElement('button');
  b.className = 'pkg-act primary';
  b.textContent = isInstalled(info.name) ? '업데이트' : '설치';
  b.onclick = () => pkgInstall([info.name], { upgrade: isInstalled(info.name) });
  pkgFound.append(main, b);
}

pkgSearch.addEventListener('input', () => {
  pkgFound.hidden = true;
  pkgRenderList();
});
pkgSearch.addEventListener('keydown', (e) => {
  if (e.key === 'Enter') pkgLookup();
});
pkgView.querySelector<HTMLButtonElement>('#pkg-refresh')!.onclick = () => pyOnFolderChanged().then(pkgRefresh);

pkgView.querySelector<HTMLButtonElement>('#pkg-req-install')!.onclick = async () => {
  if (!rootFolder) return toast('먼저 폴더를 여세요.');
  const file = joinPath(rootFolder, 'requirements.txt');
  if ((await ipc.isDir(file)) !== false) return toast('이 폴더에 requirements.txt 가 없습니다.');
  if (pkgBusy) return toast(`다른 작업 중입니다: ${pkgBusy}`);
  pkgBusy = 'requirements.txt 의 패키지 설치 중…';
  pkgRenderBusy();
  pkgTaskStart('requirements.txt 의 패키지 설치 중…');
  const r = await ipc.pkgInstallRequirements(projectPython(), rootFolder, file);
  pkgBusy = null;
  pkgRenderBusy();
  if (r.ok) {
    pkgTaskDone(true, 'requirements.txt 설치 완료', 'requirements.txt 에 적힌 패키지를 모두 설치했어요.');
    pyNotifyLsp();
  } else pkgTaskDone(false, 'requirements.txt 설치 실패', r.message ?? '실패했습니다.');
  pkgRefresh();
};

pkgView.querySelector<HTMLButtonElement>('#pkg-req-save')!.onclick = async () => {
  if (!rootFolder) return toast('먼저 폴더를 여세요.');
  const r = await ipc.pkgFreeze(projectPython(), rootFolder);
  if (!r.ok) return toast(`목록을 만들지 못했습니다: ${r.message}`, 'error');
  const file = joinPath(rootFolder, 'requirements.txt');
  const exists = (await ipc.isDir(file)) === false;
  if (exists && !(await ipc.confirm('requirements.txt 를 덮어쓸까요?', '지금 설치된 패키지 목록으로 바뀝니다.', '덮어쓰기'))) return;
  await ipc.writeFile(file, r.text ?? '');
  toast('requirements.txt 에 지금 설치된 패키지 목록을 저장했습니다. 다른 컴퓨터에서 "requirements.txt로 설치" 하면 똑같이 깔립니다.');
  openPath(file);
};

viewChanged.event((v) => v === 'pkg' && pkgRefresh());

// ---------- 편집기의 import 오류에서 바로 설치 (💡) ----------

const pkgInfoCache = new Map<string, Promise<boolean>>();
/** PyPI 에 그 이름의 패키지가 있는지 (로컬 모듈을 패키지로 착각하지 않게) */
function pkgExistsOnPyPI(name: string) {
  if (!pkgInfoCache.has(name)) pkgInfoCache.set(name, ipc.pkgInfo(name).then((i) => !!i));
  return pkgInfoCache.get(name)!;
}

/** 코드 맨 바깥(들여쓰기 없는) import 들의 최상위 모듈 이름. try/if 안의 선택적 import 는 뺀다. */
function pyTopImports(code: string): string[] {
  const out: string[] = [];
  for (const line of code.split(/\r?\n/)) {
    let m;
    if ((m = line.match(/^import\s+([^#;]+)/))) {
      for (const part of m[1].split(',')) {
        const name = part.trim().split(/\s+/)[0]?.split('.')[0];
        if (name && /^[A-Za-z_]\w*$/.test(name)) out.push(name);
      }
    } else if ((m = line.match(/^from\s+([A-Za-z_]\w*)[\w.]*\s+import\b/))) {
      out.push(m[1]);
    }
  }
  return [...new Set(out)];
}

const pkgMissingCache = new Map<string, Promise<string[]>>();
/**
 * 이 파일에서 import 하는데 설치되어 있지 않은 패키지(pip 이름) 목록.
 * 지금 Python 으로 실제 import 할 수 있는지 확인하므로 표준 라이브러리·설치된 패키지·내 파일은 빠진다.
 * ensure: 오류에 나온 모듈 (확인이 실패해도 꼭 넣는다)
 */
function pkgMissingFor(file: string, code: string, ensure?: string): Promise<string[]> {
  const key = `${projectPython()}|${file}|${ensure ?? ''}|${code.length}|${code.slice(0, 2000)}`;
  if (!pkgMissingCache.has(key)) {
    pkgMissingCache.set(
      key,
      (async () => {
        const ensureTop = ensure?.split('.')[0];
        const mods = pyTopImports(code);
        if (ensureTop && !mods.includes(ensureTop)) mods.unshift(ensureTop);
        const r = await ipc.pkgMissing(projectPython(), dirName(file), mods);
        let missing = r.ok ? r.missing : [];
        if (ensureTop) missing = [ensureTop, ...missing.filter((m) => m !== ensureTop)];
        // 오류에 나온 것 말고는 PyPI 에 있는 이름만 (오타·내 모듈을 잘못 설치하지 않게)
        const checked = await Promise.all(missing.map(async (m) => (m === ensureTop || (await pkgExistsOnPyPI(pipNameFor(m))) ? pipNameFor(m) : null)));
        return [...new Set(checked.filter((x): x is string => !!x))];
      })(),
    );
    setTimeout(() => pkgMissingCache.delete(key), 20_000);
  }
  return pkgMissingCache.get(key)!;
}

monaco.editor.registerCommand('mini.pkgInstall', (_acc, names: string | string[]) => pkgInstall(Array.isArray(names) ? names : [names]));
monaco.languages.registerCodeActionProvider('python', {
  async provideCodeActions(model, _range, context) {
    const actions: monaco.languages.CodeAction[] = [];
    for (const m of context.markers) {
      const code = typeof m.code === 'string' ? m.code : m.code?.value;
      const isImport = code === 'reportMissingImports' || code === 'reportMissingModuleSource' || /could not be resolved|확인할 수 없습니다/.test(m.message);
      if (!isImport) continue;
      const mod = m.message.match(/"([\w.]+)"/)?.[1];
      if (!mod) continue;
      // 프로젝트 안의 파일/폴더 이름이면 패키지가 아니다
      const top = mod.split('.')[0];
      const dir = model.uri.scheme === 'file' ? dirName(model.uri.fsPath) : rootFolder;
      if (dir && ((await ipc.isDir(joinPath(dir, `${top}.py`))) === false || (await ipc.isDir(joinPath(dir, top))) === true)) continue;
      const pip = pipNameFor(mod);
      if (!(await pkgExistsOnPyPI(pip))) continue;
      actions.push({
        title: `📦 '${pip}' 패키지 설치`,
        kind: 'quickfix',
        isPreferred: true,
        diagnostics: [m],
        command: { id: 'mini.pkgInstall', title: '패키지 설치', arguments: [pip] },
      });
    }
    // 설치 안 된 패키지가 여러 개면 "모두 설치" 도 보여 준다
    if (actions.length && model.uri.scheme === 'file') {
      const all = await pkgMissingFor(model.uri.fsPath, model.getValue());
      if (all.length > 1) {
        actions.unshift({
          title: `📦 이 파일에 필요한 패키지 모두 설치 (${all.length}개: ${all.join(', ')})`,
          kind: 'quickfix',
          isPreferred: true,
          diagnostics: actions.flatMap((x) => x.diagnostics ?? []),
          command: { id: 'mini.pkgInstall', title: '패키지 모두 설치', arguments: [all] },
        });
        actions.forEach((a, i) => i > 0 && (a.isPreferred = false));
      }
    }
    return { actions, dispose() {} };
  },
});

Object.assign(commands, {
  'show-packages': () => showView('pkg'),
  'create-venv': pkgCreateVenv,
});

pkgRenderEnv();
pkgRenderBusy();
