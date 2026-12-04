// 시작 화면(환경 요약)과 "새 Python 프로젝트" 만들기

// ---------- 시작 화면: 내 개발 환경 요약 ----------

let wlEnvLoaded = false;
async function wlLoadEnv() {
  if (wlEnvLoaded) return;
  wlEnvLoaded = true;
  const box = el('wl-env');
  const st = await ipc.setupCheck(settings.pythonCommand).catch(() => null);
  box.replaceChildren();
  if (!st) {
    box.innerHTML = '<div class="wl-env-row muted">점검하지 못했습니다.</div>';
    return;
  }
  const row = (ok: boolean, name: string, detail: string) => {
    const r = document.createElement('div');
    r.className = `wl-env-row ${ok ? 'ok' : 'bad'}`;
    r.innerHTML = '<span class="wl-dot"></span><span class="wl-env-name"></span><span class="wl-env-detail"></span>';
    r.querySelector('.wl-env-name')!.textContent = name;
    r.querySelector('.wl-env-detail')!.textContent = detail;
    if (!ok) {
      r.title = '눌러서 해결 방법 보기';
      r.onclick = () => showSetupCheck(st);
    }
    box.append(r);
  };
  row(st.python.ok, 'Python', st.python.ok ? st.python.version! : '설치 필요');
  row(st.git.ok && !!st.git.name, 'Git', st.git.ok ? (st.git.name ? st.git.version! : '이름·이메일 설정 필요') : '설치 필요');
  row(st.claude.ok && st.claude.loggedIn, 'Claude AI', st.claude.ok ? (st.claude.loggedIn ? `로그인됨${st.claude.plan ? ` (${st.claude.plan})` : ''}` : '로그인 필요') : '설치 필요');
}

// 시작 화면이 보일 때 한 번 점검
new MutationObserver(() => !welcome.hidden && wlLoadEnv()).observe(welcome, { attributes: true, attributeFilter: ['hidden'] });
if (!welcome.hidden) setTimeout(wlLoadEnv, 800);

// ---------- 새 Python 프로젝트 ----------

const PROJECT_PARENT_KEY = 'mini-code.projectParent';

const PY_TEMPLATES: Record<string, { label: string; desc: string; files: Record<string, string>; packages?: string[] }> = {
  hello: {
    label: '기본',
    desc: 'Hello 를 출력하는 가장 간단한 시작',
    files: {
      'main.py': `# F5 를 누르면 실행됩니다.\n\n\ndef main():\n    name = input("이름이 뭐예요? ")\n    print(f"안녕하세요, {name}님!")\n\n\nif __name__ == "__main__":\n    main()\n`,
    },
  },
  turtle: {
    label: '거북이 그림',
    desc: 'turtle 로 도형을 그리는 예제 (설치 필요 없음)',
    files: {
      'main.py': `# 거북이가 별을 그립니다. F5 로 실행하세요.\nimport turtle\n\nt = turtle.Turtle()\nt.speed(3)\nt.color("orange")\n\nfor _ in range(5):\n    t.forward(150)\n    t.right(144)\n\nturtle.done()\n`,
    },
  },
  pygame: {
    label: 'pygame 게임',
    desc: '방향키로 움직이는 네모 (pygame 자동 설치)',
    packages: ['pygame'],
    files: {
      'main.py': `# 방향키로 네모를 움직여 보세요. F5 로 실행합니다.\nimport pygame\n\npygame.init()\nscreen = pygame.display.set_mode((640, 480))\npygame.display.set_caption("내 첫 게임")\nclock = pygame.time.Clock()\nx, y = 300, 220\n\nrunning = True\nwhile running:\n    for event in pygame.event.get():\n        if event.type == pygame.QUIT:\n            running = False\n\n    keys = pygame.key.get_pressed()\n    x += (keys[pygame.K_RIGHT] - keys[pygame.K_LEFT]) * 5\n    y += (keys[pygame.K_DOWN] - keys[pygame.K_UP]) * 5\n\n    screen.fill((26, 28, 32))\n    pygame.draw.rect(screen, (91, 141, 239), (x, y, 40, 40))\n    pygame.display.flip()\n    clock.tick(60)\n\npygame.quit()\n`,
    },
  },
  flask: {
    label: 'Flask 웹 서버',
    desc: '브라우저로 접속하는 웹 페이지 (flask 자동 설치)',
    packages: ['flask'],
    files: {
      'main.py': `# F5 로 실행한 뒤 브라우저에서 http://127.0.0.1:5000 을 여세요.\nfrom flask import Flask\n\napp = Flask(__name__)\n\n\n@app.route("/")\ndef home():\n    return "<h1>안녕하세요!</h1><p>Flask 로 만든 첫 웹 페이지입니다.</p>"\n\n\nif __name__ == "__main__":\n    app.run(debug=True)\n`,
    },
  },
};

const GITIGNORE = `# 가상환경\n.venv/\nvenv/\n\n# 파이썬이 만드는 캐시\n__pycache__/\n*.pyc\n\n# 비밀 정보\n.env\n`;

let npBox: HTMLElement | null = null;

function closeNewProject() {
  npBox?.remove();
  npBox = null;
}

async function showNewProject() {
  if (npBox) return;
  const parent = localStorage.getItem(PROJECT_PARENT_KEY) || (await ipc.docsDir());
  npBox = document.createElement('div');
  npBox.className = 'setup-overlay';
  npBox.innerHTML = `
    <div class="setup-dialog np-dialog" role="dialog" aria-label="새 Python 프로젝트">
      <div class="setup-head">
        <div>
          <div class="setup-h1">새 Python 프로젝트</div>
          <div class="setup-summary">폴더와 시작 파일, 이 프로젝트 전용 가상환경을 만들어 줍니다.</div>
        </div>
        <button class="setup-close" title="닫기">✕</button>
      </div>
      <label class="np-field"><span>프로젝트 이름</span><input class="np-name" value="my-project" spellcheck="false" /></label>
      <div class="np-field"><span>만들 위치</span><div class="np-loc"><input class="np-parent" readonly /><button class="np-browse">바꾸기…</button></div></div>
      <div class="np-path"></div>
      <div class="np-field"><span>시작 예제</span><div class="np-templates"></div></div>
      <label class="np-check"><input type="checkbox" class="np-venv" checked /> 가상환경(.venv) 만들기 <span class="muted">— 패키지가 이 프로젝트에만 설치됩니다 (추천)</span></label>
      <label class="np-check"><input type="checkbox" class="np-git" checked /> Git 저장소 만들기 <span class="muted">— 변경 기록을 남깁니다</span></label>
      <div class="np-status" hidden></div>
      <div class="setup-foot">
        <span class="setup-note"></span>
        <button class="np-cancel">취소</button>
        <button class="primary np-create">만들기</button>
      </div>
    </div>`;
  document.body.appendChild(npBox);
  const $ = <T extends HTMLElement>(sel: string) => npBox!.querySelector<T>(sel)!;
  const nameIn = $<HTMLInputElement>('.np-name');
  const parentIn = $<HTMLInputElement>('.np-parent');
  const pathEl = $('.np-path');
  const status = $('.np-status');
  parentIn.value = parent;
  let template = 'hello';

  const tplBox = $('.np-templates');
  for (const [id, t] of Object.entries(PY_TEMPLATES)) {
    const b = document.createElement('button');
    b.className = 'np-tpl' + (id === template ? ' selected' : '');
    b.innerHTML = '<b></b><span></span>';
    b.querySelector('b')!.textContent = t.label;
    b.querySelector('span')!.textContent = t.desc;
    b.onclick = () => {
      template = id;
      tplBox.querySelectorAll('.np-tpl').forEach((x) => x.classList.toggle('selected', x === b));
    };
    tplBox.append(b);
  }

  const target = () => joinPath(parentIn.value, nameIn.value.trim());
  const validName = () => /^[^\\/:*?"<>|]+$/.test(nameIn.value.trim()) && !/^\.+$/.test(nameIn.value.trim());
  const update = () => {
    pathEl.textContent = validName() ? `→ ${target()}` : '이름에 \\ / : * ? " < > | 는 쓸 수 없습니다.';
    pathEl.classList.toggle('error', !validName());
  };
  nameIn.addEventListener('input', update);
  update();
  nameIn.select();
  nameIn.focus();

  $<HTMLButtonElement>('.np-browse').onclick = async () => {
    const d = await ipc.openFolderDialog();
    if (d) {
      parentIn.value = d;
      update();
    }
  };
  $<HTMLButtonElement>('.setup-close').onclick = closeNewProject;
  $<HTMLButtonElement>('.np-cancel').onclick = closeNewProject;
  npBox.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') closeNewProject();
    if (e.key === 'Enter' && e.target === nameIn) $<HTMLButtonElement>('.np-create').click();
  });

  $<HTMLButtonElement>('.np-create').onclick = async () => {
    if (!validName()) return nameIn.focus();
    const dir = target();
    if ((await ipc.isDir(dir)) !== null) {
      pathEl.textContent = '같은 이름의 폴더(파일)가 이미 있습니다. 다른 이름을 쓰세요.';
      pathEl.classList.add('error');
      return;
    }
    const tpl = PY_TEMPLATES[template];
    const wantVenv = $<HTMLInputElement>('.np-venv').checked;
    const wantGit = $<HTMLInputElement>('.np-git').checked;
    npBox!.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((x) => (x.disabled = true));
    status.hidden = false;
    const step = (t: string) => (status.textContent = t);
    try {
      step('폴더와 파일 만드는 중…');
      await ipc.mkdir(dir);
      for (const [name, content] of Object.entries(tpl.files)) await ipc.writeFile(joinPath(dir, name), content);
      await ipc.writeFile(joinPath(dir, '.gitignore'), GITIGNORE);
      await ipc.writeFile(joinPath(dir, 'requirements.txt'), (tpl.packages ?? []).join('\n') + (tpl.packages?.length ? '\n' : ''));
      localStorage.setItem(PROJECT_PARENT_KEY, parentIn.value);

      let python = settings.pythonCommand.trim() || 'python';
      if (wantVenv) {
        step('가상환경(.venv) 만드는 중… (10~30초)');
        const r = await ipc.pkgCreateVenv(python, dir);
        if (r.ok) python = joinPath(dir, '.venv\\Scripts\\python.exe');
        else toast(`가상환경을 만들지 못했습니다: ${r.message}`, 'error');
      }
      if (tpl.packages?.length) {
        step(`${tpl.packages.join(', ')} 설치 중… (인터넷 속도에 따라 1분 정도)`);
        const r = await ipc.pkgInstall(python, dir, tpl.packages);
        if (!r.ok) toast(`${tpl.packages.join(', ')} 설치 실패: ${r.message} — 패키지 뷰에서 다시 시도하세요.`, 'error');
      }
      if (wantGit) {
        step('Git 저장소 만드는 중…');
        await ipc.gitOp(dir, 'init').catch(() => null);
      }
      closeNewProject();
      await openFolder(dir);
      await openPath(joinPath(dir, 'main.py'));
      toast(`'${baseName(dir)}' 프로젝트를 만들었습니다. F5 를 눌러 실행해 보세요!`);
    } catch (e) {
      status.textContent = `만들지 못했습니다: ${e instanceof Error ? e.message : e}`;
      status.classList.add('error');
      npBox?.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button, input').forEach((x) => (x.disabled = false));
    }
  };
}

Object.assign(commands, {
  'new-python-project': showNewProject,
});
