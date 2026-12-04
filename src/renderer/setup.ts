// 개발 환경 점검: Python / Git(이름·이메일) / Claude Code(로그인)
// 처음 실행할 때 한 번 점검하고, 빠진 것이 있으면 안내 창을 띄운다. (파일 메뉴 → 환경 점검 으로 언제든 다시)

const SETUP_DONE_KEY = 'mini-code.setupDone';
let setupBox: HTMLElement | null = null;

function closeSetup() {
  setupBox?.remove();
  setupBox = null;
  localStorage.setItem(SETUP_DONE_KEY, '1');
}

function setupRow(state: 'ok' | 'warn' | 'bad', title: string, detail: string, actions: HTMLElement[] = []) {
  const row = document.createElement('div');
  row.className = `setup-row ${state}`;
  const icon = document.createElement('span');
  icon.className = 'setup-icon';
  icon.textContent = state === 'ok' ? '✓' : state === 'warn' ? '!' : '✕';
  const text = document.createElement('div');
  text.className = 'setup-text';
  const t = document.createElement('div');
  t.className = 'setup-title';
  t.textContent = title;
  const d = document.createElement('div');
  d.className = 'setup-detail';
  d.textContent = detail;
  text.append(t, d);
  const act = document.createElement('div');
  act.className = 'setup-actions';
  act.append(...actions);
  row.append(icon, text, act);
  return row;
}

function setupButton(label: string, onClick: () => void, primary = false) {
  const b = document.createElement('button');
  b.textContent = label;
  if (primary) b.className = 'primary';
  b.onclick = onClick;
  return b;
}

/** 터미널에서 명령을 실행 (설치·로그인처럼 사용자가 지켜봐야 하는 작업) */
function setupRunInTerminal(command: string, title: string) {
  closeSetup();
  newTerminal(rootFolder, command, title);
  showTermPanel(true);
}

async function renderSetup(st: SetupStatus) {
  if (!setupBox) return;
  const list = setupBox.querySelector('.setup-list')!;
  list.replaceChildren();

  // Python
  list.append(
    st.python.ok
      ? setupRow('ok', 'Python', `Python ${st.python.version} (실행 명령: ${settings.pythonCommand})`)
      : setupRow('bad', 'Python 이 없습니다', `"${settings.pythonCommand}" 명령을 찾지 못했습니다. 설치할 때 "Add python.exe to PATH" 를 꼭 체크하세요. 설치 후 Mini Code 를 다시 시작하세요.`, [
          setupButton('설치 페이지 열기', () => ipc.openExternal('https://www.python.org/downloads/'), true),
        ]),
  );

  // Git
  if (!st.git.ok) {
    list.append(
      setupRow('bad', 'Git 이 없습니다', '소스 제어(변경 기록, 되돌리기, GitHub 올리기)에 필요합니다. 설치 후 Mini Code 를 다시 시작하세요.', [
        setupButton('설치 페이지 열기', () => ipc.openExternal('https://git-scm.com/download/win'), true),
      ]),
    );
  } else if (!st.git.name || !st.git.email) {
    const name = document.createElement('input');
    name.placeholder = '이름 (예: 홍길동)';
    name.value = st.git.name ?? '';
    const email = document.createElement('input');
    email.placeholder = '이메일 (GitHub 이메일 추천)';
    email.value = st.git.email ?? '';
    const save = setupButton(
      '저장',
      async () => {
        const r = await ipc.setupGitIdentity(name.value, email.value);
        if (!r.ok) return toast(r.message ?? '저장하지 못했습니다.', 'error');
        toast('Git 사용자 정보를 저장했습니다.');
        recheckSetup();
      },
      true,
    );
    const row = setupRow('warn', `Git ${st.git.version} — 사용자 정보가 없습니다`, '커밋에 남을 이름과 이메일을 정해 주세요. (컴퓨터 전체 Git 설정에 저장됩니다)');
    const form = document.createElement('div');
    form.className = 'setup-form';
    form.append(name, email, save);
    row.querySelector('.setup-text')!.append(form);
    list.append(row);
  } else {
    list.append(setupRow('ok', 'Git', `Git ${st.git.version} — ${st.git.name} <${st.git.email}>`));
  }

  // Claude Code
  if (!st.claude.ok) {
    list.append(
      setupRow('warn', 'Claude Code 가 없습니다', 'AI 도우미를 Claude 구독(Pro/Max)으로 쓰려면 필요합니다. 터미널에서 공식 설치 명령을 실행합니다. (API 키로만 쓸 거면 건너뛰어도 됩니다)', [
        setupButton('터미널에서 설치', () => setupRunInTerminal('irm https://claude.ai/install.ps1 | iex', 'Claude Code 설치'), true),
        setupButton('안내 페이지', () => ipc.openExternal('https://docs.claude.com/en/docs/claude-code/setup')),
      ]),
    );
  } else if (!st.claude.loggedIn) {
    list.append(
      setupRow('warn', 'Claude Code 로그인이 필요합니다', '터미널에서 로그인 창을 엽니다. 브라우저에서 Claude 계정으로 로그인하세요.', [
        setupButton('로그인', () => setupRunInTerminal(`& "${st.claude.path}" auth login`, 'Claude 로그인'), true),
      ]),
    );
  } else {
    const plan = st.claude.plan ? ` (${st.claude.plan} 구독)` : '';
    list.append(setupRow('ok', 'Claude Code', `로그인됨${plan} — AI 도우미를 쓸 수 있습니다`));
  }

  const allOk = st.python.ok && st.git.ok && !!st.git.name && !!st.git.email && st.claude.ok && st.claude.loggedIn;
  setupBox.querySelector('.setup-summary')!.textContent = allOk ? '모두 준비됐습니다. 바로 코딩을 시작하세요!' : '아래 항목을 준비하면 모든 기능을 쓸 수 있습니다.';
}

async function recheckSetup() {
  if (!setupBox) return;
  setupBox.querySelector('.setup-summary')!.textContent = '점검 중…';
  renderSetup(await ipc.setupCheck(settings.pythonCommand));
}

function setupAllOk(st: SetupStatus) {
  return st.python.ok && st.git.ok && !!st.git.name && !!st.git.email && st.claude.ok && st.claude.loggedIn;
}

async function showSetupCheck(status?: SetupStatus) {
  if (setupBox) return recheckSetup();
  setupBox = document.createElement('div');
  setupBox.className = 'setup-overlay';
  setupBox.innerHTML = `
    <div class="setup-dialog" role="dialog" aria-label="환경 점검">
      <div class="setup-head">
        <div>
          <div class="setup-h1">개발 환경 점검</div>
          <div class="setup-summary">점검 중…</div>
        </div>
        <button class="setup-close" title="닫기">✕</button>
      </div>
      <div class="setup-list"></div>
      <div class="setup-foot">
        <span class="setup-note">파일 메뉴 → 환경 점검 에서 언제든 다시 볼 수 있습니다.</span>
        <button class="setup-recheck">다시 점검</button>
        <button class="primary setup-done">시작하기</button>
      </div>
    </div>`;
  document.body.appendChild(setupBox);
  setupBox.querySelector<HTMLButtonElement>('.setup-close')!.onclick = closeSetup;
  setupBox.querySelector<HTMLButtonElement>('.setup-done')!.onclick = closeSetup;
  setupBox.querySelector<HTMLButtonElement>('.setup-recheck')!.onclick = recheckSetup;
  setupBox.addEventListener('mousedown', (e) => e.target === setupBox && closeSetup());
  setupBox.addEventListener('keydown', (e) => e.key === 'Escape' && closeSetup());
  if (status) renderSetup(status);
  else recheckSetup();
}

// 처음 실행: 조용히 점검하고 빠진 것이 있을 때만 창을 띄운다
if (!localStorage.getItem(SETUP_DONE_KEY)) {
  setTimeout(async () => {
    const st = await ipc.setupCheck(settings.pythonCommand).catch(() => null);
    if (!st) return;
    if (setupAllOk(st)) localStorage.setItem(SETUP_DONE_KEY, '1');
    else showSetupCheck(st);
  }, 1500);
}

Object.assign(commands, {
  'setup-check': () => showSetupCheck(),
});
