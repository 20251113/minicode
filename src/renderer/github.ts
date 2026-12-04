// GitHub 연동 화면
//  - 소스 제어 위쪽: GitHub 에 올렸는지 / 동기화(받기+올리기) / 웹에서 보기
//  - "GitHub 에 올리기" 창: 저장소를 만들어 지금 프로젝트를 올린다
//  - "GitHub 에서 가져오기" 창: 내 저장소 목록이나 주소로 clone
// 로그인은 Git Credential Manager 의 브라우저 창으로 한다 (main/github.ts).

// ---------- 소스 제어 위쪽 GitHub 줄 ----------

const ghBox = document.createElement('div');
ghBox.id = 'gh-box';
el('scm-branch').insertAdjacentElement('afterend', ghBox);

let ghRemoteInfo: { root: string; remote: string | null; web?: string | null; at: number } | null = null;
let ghLastFetch = 0;

async function ghRefreshRemote(force = false) {
  const root = gitState.root;
  if (!gitState.isRepo || !root) {
    ghRemoteInfo = null;
    return ghRender();
  }
  if (!force && ghRemoteInfo?.root === root && Date.now() - ghRemoteInfo.at < 30_000) return ghRender();
  const r = await ipc.ghRemote(root);
  ghRemoteInfo = { root, remote: r.remote, web: r.web, at: Date.now() };
  ghRender();
  // 원격의 새 커밋 수(↓)를 알기 위해 가끔 조용히 fetch
  if (r.remote && currentView === 'scm' && Date.now() - ghLastFetch > 3 * 60_000) {
    ghLastFetch = Date.now();
    ipc.gitOp(root, 'fetch').then(() => refreshGit());
  }
}

/** git.ts 의 renderGit() 이 부른다 */
function ghOnGitChanged() {
  ghRefreshRemote();
}

function ghRender() {
  ghBox.replaceChildren();
  const s = gitState;
  if (!s.isRepo || !ghRemoteInfo || ghRemoteInfo.root !== s.root) return;
  if (!ghRemoteInfo.remote) {
    ghBox.className = 'gh-box empty';
    const t = document.createElement('div');
    t.className = 'gh-text';
    t.innerHTML = '<b>아직 GitHub 에 올리지 않았어요</b><span>올려 두면 백업이 되고, 다른 컴퓨터에서도 이어서 작업할 수 있어요.</span>';
    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = 'GitHub 에 올리기';
    b.onclick = () => showGhPublish();
    ghBox.append(t, b);
    return;
  }
  ghBox.className = 'gh-box linked';
  const name = document.createElement(ghRemoteInfo.web ? 'a' : 'span');
  name.className = 'gh-name';
  name.textContent = '☁ ' + (ghRemoteInfo.web ? ghRemoteInfo.web.replace('https://github.com/', '') : ghRemoteInfo.remote);
  if (ghRemoteInfo.web) {
    name.title = 'GitHub 에서 보기';
    name.onclick = () => ipc.ghOpenWeb(ghRemoteInfo!.web!);
  }
  const sync = document.createElement('button');
  sync.className = 'gh-sync';
  const ahead = s.ahead ?? 0;
  const behind = s.behind ?? 0;
  if (!s.upstream) {
    sync.textContent = '↑ 올리기';
    sync.title = '이 브랜치를 GitHub 에 올립니다';
  } else {
    sync.textContent = `⇅ 동기화${ahead || behind ? `  ↑${ahead} ↓${behind}` : ''}`;
    sync.title = `받기(Pull) 후 올리기(Push)\n올릴 커밋 ${ahead}개, 받을 커밋 ${behind}개`;
    if (ahead || behind) sync.classList.add('pending');
  }
  sync.onclick = ghSync;
  ghBox.append(name, sync);
}

/** 동기화: 원격 변경을 먼저 받고(Pull), 내 커밋을 올린다(Push) */
async function ghSync() {
  if (!gitState.isRepo) return;
  if (gitState.upstream) {
    await gitPull();
    await refreshGit();
  }
  if (!gitState.upstream || (gitState.ahead ?? 0) > 0) await gitPush();
  await refreshGit();
  ghLastFetch = Date.now();
}

// ---------- 공통: 창 + 계정 줄 ----------

function ghDialog(title: string, summary: string, bodyHtml: string) {
  const box = document.createElement('div');
  box.className = 'setup-overlay';
  box.innerHTML = `
    <div class="setup-dialog gh-dialog" role="dialog" aria-label="${title}">
      <div class="setup-head">
        <div><div class="setup-h1">${title}</div><div class="setup-summary">${summary}</div></div>
        <button class="setup-close" title="닫기">✕</button>
      </div>
      <div class="gh-account">GitHub 계정 확인 중…</div>
      ${bodyHtml}
      <div class="np-status" hidden></div>
      <div class="setup-foot"><span class="setup-note"></span><button class="gh-cancel">취소</button><button class="primary gh-ok"></button></div>
    </div>`;
  document.body.appendChild(box);
  const close = () => box.remove();
  box.querySelector<HTMLButtonElement>('.setup-close')!.onclick = close;
  box.querySelector<HTMLButtonElement>('.gh-cancel')!.onclick = close;
  box.addEventListener('keydown', (e) => e.key === 'Escape' && close());
  const $ = <T extends HTMLElement>(sel: string) => box.querySelector<T>(sel)!;
  const status = $('.np-status');
  const setStatus = (t: string | null, error = false) => {
    status.hidden = !t;
    status.textContent = t ?? '';
    status.classList.toggle('error', error);
  };
  const setBusy = (busy: boolean) => box.querySelectorAll<HTMLButtonElement | HTMLInputElement>('button:not(.setup-close), input').forEach((x) => (x.disabled = busy));
  return { box, $, close, setStatus, setBusy };
}

/** 계정 줄: 로그인 상태 + 로그인/로그아웃 버튼. 로그인되면 onLogin 호출 */
async function ghAccount(line: HTMLElement, onLogin?: (login: string) => void) {
  line.textContent = 'GitHub 계정 확인 중…';
  const st = await ipc.ghStatus();
  line.replaceChildren();
  const text = document.createElement('span');
  const btn = document.createElement('button');
  if (st.loggedIn) {
    text.innerHTML = '<span class="gh-ok-dot"></span>';
    text.append(document.createTextNode(`${st.login} 계정으로 로그인됨`));
    btn.textContent = '로그아웃';
    btn.onclick = async () => {
      if (!(await ipc.confirm('GitHub 에서 로그아웃할까요?', '이 컴퓨터에 저장된 GitHub 로그인 정보를 지웁니다. 다음에 올리거나 받을 때 다시 로그인합니다.', '로그아웃'))) return;
      await ipc.ghLogout();
      ghAccount(line, onLogin);
    };
    onLogin?.(st.login!);
  } else {
    text.textContent = st.message ?? '아직 GitHub 에 로그인하지 않았습니다.';
    btn.className = 'primary';
    btn.textContent = 'GitHub 로그인';
    btn.onclick = async () => {
      btn.disabled = true;
      text.textContent = '브라우저에서 GitHub 로그인을 마쳐 주세요… (창이 안 보이면 작업 표시줄을 확인하세요)';
      const r = await ipc.ghLogin();
      if (!r.ok) toast(r.message ?? '로그인하지 못했습니다.', 'error');
      ghAccount(line, onLogin);
    };
  }
  line.append(text, btn);
}

// ---------- GitHub 에 올리기 ----------

function ghRepoNameFrom(folder: string) {
  const n = folder
    .trim()
    .replace(/\s+/g, '-')
    .replace(/[^A-Za-z0-9._-]/g, '')
    .replace(/^[-.]+|[-.]+$/g, '');
  return n || 'my-project';
}

async function showGhPublish() {
  if (!rootFolder) return toast('먼저 폴더를 여세요.');
  if (ghRemoteInfo?.remote && ghRemoteInfo.root === gitState.root) return toast('이미 GitHub(원격 저장소)에 연결되어 있습니다. 동기화 버튼을 쓰세요.');
  const d = ghDialog(
    'GitHub 에 올리기',
    'GitHub 에 새 저장소를 만들고 지금까지의 커밋을 올립니다.',
    `<label class="np-field"><span>저장소 이름 (영문·숫자·- _ .)</span><input class="gh-name-in" spellcheck="false" /></label>
     <label class="np-field"><span>설명 (선택)</span><input class="gh-desc-in" spellcheck="false" placeholder="어떤 프로젝트인지 한 줄로" /></label>
     <div class="np-field"><span>공개 범위</span>
       <div class="gh-vis">
         <label><input type="radio" name="gh-vis" value="private" checked /> <b>비공개</b> <span class="muted">— 나만 볼 수 있음 (추천)</span></label>
         <label><input type="radio" name="gh-vis" value="public" /> <b>공개</b> <span class="muted">— 누구나 볼 수 있음 (포트폴리오)</span></label>
       </div>
     </div>
     <div class="gh-note"></div>`,
  );
  const nameIn = d.$<HTMLInputElement>('.gh-name-in');
  nameIn.value = ghRepoNameFrom(baseName(rootFolder));
  nameIn.select();
  nameIn.focus();
  const ok = d.$<HTMLButtonElement>('.gh-ok');
  ok.textContent = '올리기';
  const note = d.$('.gh-note');
  const needInit = !gitState.isRepo;
  const needFirstCommit = needInit || !!gitState.noCommits;
  const dirty = tabs.filter((t) => t.path && isDirty(t));
  note.textContent = [
    needInit ? '이 폴더는 아직 Git 저장소가 아니라서 먼저 Git 저장소로 만듭니다.' : '',
    needFirstCommit ? "아직 커밋이 없어서 지금 파일 전체로 '첫 커밋'을 만든 뒤 올립니다. (.gitignore 에 적힌 것은 빠집니다)" : '',
    !needFirstCommit && (gitState.files?.length ?? 0) > 0 ? '커밋하지 않은 변경은 올라가지 않습니다. 올리고 싶으면 먼저 커밋하세요.' : '',
    dirty.length ? `저장하지 않은 파일 ${dirty.length}개는 먼저 저장합니다.` : '',
  ]
    .filter(Boolean)
    .join(' ');
  note.hidden = !note.textContent;
  ghAccount(d.$('.gh-account'));

  ok.onclick = async () => {
    const name = nameIn.value.trim();
    if (!/^[A-Za-z0-9._-]{1,100}$/.test(name)) {
      d.setStatus('저장소 이름은 영문, 숫자, - _ . 만 쓸 수 있습니다.', true);
      return nameIn.focus();
    }
    d.setBusy(true);
    try {
      for (const t of dirty) await saveTab(t, false, true);
      const root = rootFolder!;
      if (needInit) {
        d.setStatus('Git 저장소 만드는 중…');
        const r = await ipc.gitOp(root, 'init');
        if (!r.ok) throw new Error(r.message);
      }
      if (needFirstCommit) {
        d.setStatus('첫 커밋 만드는 중…');
        let r = await ipc.gitOp(root, 'stage', {});
        if (r.ok) r = await ipc.gitOp(root, 'commit', { message: '첫 커밋' });
        if (!r.ok) throw new Error(r.message);
      }
      d.setStatus('GitHub 에 저장소를 만들고 올리는 중… (처음이면 브라우저에서 로그인 창이 뜹니다)');
      const pub = await ipc.ghPublish(root, {
        name,
        description: d.$<HTMLInputElement>('.gh-desc-in').value,
        private: d.box.querySelector<HTMLInputElement>('input[name="gh-vis"]:checked')!.value !== 'public',
      });
      await refreshGit();
      await ghRefreshRemote(true);
      if (!pub.ok) {
        d.setStatus(pub.message === 'NO_COMMITS' ? '올릴 커밋이 없습니다. 먼저 커밋하세요.' : (pub.message ?? '올리지 못했습니다.'), true);
        d.setBusy(false);
        return;
      }
      // 성공: 창을 결과 화면으로
      d.setStatus(null);
      d.$('.setup-summary').textContent = `GitHub 에 올렸습니다! 앞으로는 커밋한 뒤 소스 제어의 "동기화" 버튼으로 올리면 됩니다.`;
      d.box.querySelectorAll('.np-field, .gh-note, .gh-account').forEach((x) => x.remove());
      const cancel = d.$<HTMLButtonElement>('.gh-cancel');
      cancel.textContent = '닫기';
      cancel.disabled = false;
      ok.textContent = 'GitHub 에서 보기';
      ok.disabled = false;
      ok.onclick = () => {
        ipc.ghOpenWeb(pub.web!);
        d.close();
      };
    } catch (e) {
      d.setStatus(`실패: ${e instanceof Error ? e.message : e}`, true);
      d.setBusy(false);
      refreshGit();
    }
  };
  d.box.addEventListener('keydown', (e) => e.key === 'Enter' && e.target === nameIn && ok.click());
}

// ---------- GitHub 에서 가져오기 (clone) ----------

async function showGhClone() {
  const d = ghDialog(
    'GitHub 에서 가져오기',
    '내 저장소를 고르거나 주소를 붙여 넣으면 이 컴퓨터로 받아서 엽니다.',
    `<div class="np-field gh-repos-field" hidden><span>내 저장소</span><input class="gh-filter" placeholder="이름으로 찾기" spellcheck="false" /><div class="gh-repos"></div></div>
     <label class="np-field"><span>저장소 주소</span><input class="gh-url" placeholder="https://github.com/이름/저장소" spellcheck="false" /></label>
     <div class="np-field"><span>받을 위치</span><div class="np-loc"><input class="np-parent" readonly /><button class="np-browse">바꾸기…</button></div></div>`,
  );
  const url = d.$<HTMLInputElement>('.gh-url');
  const parent = d.$<HTMLInputElement>('.np-parent');
  parent.value = localStorage.getItem('mini-code.projectParent') || (await ipc.docsDir());
  d.$<HTMLButtonElement>('.np-browse').onclick = async () => {
    const dir = await ipc.openFolderDialog();
    if (dir) parent.value = dir;
  };
  const ok = d.$<HTMLButtonElement>('.gh-ok');
  ok.textContent = '가져오기';
  url.focus();

  // 로그인되어 있으면 내 저장소 목록
  ghAccount(d.$('.gh-account'), async () => {
    const field = d.$('.gh-repos-field');
    const list = d.$('.gh-repos');
    list.textContent = '저장소 목록 불러오는 중…';
    field.hidden = false;
    const r = await ipc.ghRepos();
    if (!r.ok) {
      list.textContent = r.message ?? '목록을 읽지 못했습니다.';
      return;
    }
    const render = () => {
      const q = d.$<HTMLInputElement>('.gh-filter').value.trim().toLowerCase();
      list.replaceChildren();
      const items = (r.repos ?? []).filter((x) => !q || x.fullName.toLowerCase().includes(q));
      for (const repo of items.slice(0, 60)) {
        const row = document.createElement('div');
        row.className = 'gh-repo' + (url.value === repo.cloneUrl ? ' selected' : '');
        row.innerHTML = '<span class="gh-repo-name"></span><span class="gh-repo-vis"></span><span class="gh-repo-desc"></span>';
        row.querySelector('.gh-repo-name')!.textContent = repo.fullName;
        row.querySelector('.gh-repo-vis')!.textContent = repo.private ? '비공개' : '공개';
        row.querySelector('.gh-repo-desc')!.textContent = repo.description;
        row.onclick = () => {
          url.value = repo.cloneUrl;
          render();
        };
        row.ondblclick = () => ok.click();
        list.append(row);
      }
      if (!items.length) list.textContent = q ? '찾는 저장소가 없습니다.' : '저장소가 없습니다.';
    };
    d.$<HTMLInputElement>('.gh-filter').oninput = render;
    render();
  });

  ok.onclick = async () => {
    if (!url.value.trim()) {
      d.setStatus('저장소 주소를 넣거나 목록에서 고르세요.', true);
      return url.focus();
    }
    d.setBusy(true);
    d.setStatus('받는 중… (저장소 크기에 따라 오래 걸릴 수 있습니다)');
    const r = await ipc.ghClone(url.value.trim(), parent.value);
    if (!r.ok) {
      d.setStatus(r.message ?? '가져오지 못했습니다.', true);
      d.setBusy(false);
      return;
    }
    localStorage.setItem('mini-code.projectParent', parent.value);
    d.close();
    await openFolder(r.dir!);
    toast(`'${baseName(r.dir!)}' 를 받아서 열었습니다.`);
  };
  d.box.addEventListener('keydown', (e) => e.key === 'Enter' && e.target === url && ok.click());
}

viewChanged.event((v) => v === 'scm' && ghRefreshRemote(true));

Object.assign(commands, {
  'github-publish': showGhPublish,
  'github-clone': showGhClone,
  'github-sync': ghSync,
  'github-open-web': () => (ghRemoteInfo?.web ? ipc.ghOpenWeb(ghRemoteInfo.web) : toast('GitHub 에 연결된 저장소가 아닙니다.')),
});
