// 확장팩: 언어를 알려 주는 묶음 (main/extensions.ts 가 읽어 온다)
//
//  - 켜진 팩의 언어만 인식한다. 팩이 맡는 언어(예: rust)인데 팩이 꺼져 있으면 그 파일은 일반 텍스트.
//    팩이 맡지 않는 언어(markdown, json ...)는 늘 기본으로 인식한다.
//  - 팩이 주는 것: 파일 인식, 색 입히기(grammar), 주석/괄호 규칙, ▶ 실행 명령, 필요한 도구 확인/설치,
//    조각 코드(snippets), 언어 서버(자동완성/오류 표시)
//  - 직접 만든 팩은 extension.json 을 저장하는 순간 다시 불러온다.

let extPacks: ExtPack[] = [];
let extUserDir = '';
let extLoaded = false;
let extReadyResolve: () => void = () => {};
const extReady = new Promise<void>((r) => (extReadyResolve = r));
/** 다시 불러올 때 지우는 등록들 (색 규칙, 주석 규칙, 조각 코드) */
let extDisposables: monaco.IDisposable[] = [];
/** 도구 확인 결과 (팩 id + 도구 이름 → 결과). 실행할 때마다 다시 확인하지 않게 */
const extToolCache = new Map<string, { ok: boolean; out: string }>();

const BUILTIN_LSP = ['python', 'clangd', 'jdtls', 'gopls', 'rust-analyzer'];

const extActive = () => extPacks.filter((p) => p.enabled);
const extLangs = (p: ExtPack): any[] => (Array.isArray(p.manifest?.languages) ? p.manifest.languages.filter((l: any) => l?.id) : []);
const lowerList = (a: unknown): string[] => (Array.isArray(a) ? a.map((x) => String(x).toLowerCase()) : []);

function extFileKey(p: string) {
  const name = baseName(p).toLowerCase();
  const dot = name.lastIndexOf('.');
  return { name, ext: dot > 0 ? name.slice(dot) : '' };
}

/** 이 파일을 맡는 언어 (팩 목록에서) */
function extLangMatch(p: ExtPack, path: string) {
  const { name, ext } = extFileKey(path);
  return extLangs(p).find((l) => lowerList(l.filenames).includes(name) || (ext && lowerList(l.extensions).includes(ext))) ?? null;
}

/** Monaco 가 원래 정하는 언어 */
function monacoDefaultLang(path: string) {
  const { name } = extFileKey(path);
  return (
    monaco.languages
      .getLanguages()
      .find((l) => l.filenames?.some((f) => f.toLowerCase() === name) || l.extensions?.some((e) => name.endsWith(e.toLowerCase())))?.id ?? 'plaintext'
  );
}

/** 파일 경로 → 언어 id. 확장팩 설정을 따른다. */
function langForPath(path: string): string {
  for (const p of extActive()) {
    const l = extLangMatch(p, path);
    if (l) return l.id;
  }
  const def = monacoDefaultLang(path);
  if (!extLoaded) return def;
  const owners = extPacks.filter((p) => extLangs(p).some((l) => l.id === def));
  if (owners.length && !owners.some((o) => o.enabled)) return 'plaintext';
  return def;
}

/** 이 파일에 필요한데 설치(켜기) 안 된 팩 */
function extSuggestFor(path: string): ExtPack | null {
  if (!extLoaded || langForPath(path) !== 'plaintext') return null;
  const def = monacoDefaultLang(path);
  return extPacks.find((p) => !p.enabled && (extLangMatch(p, path) || extLangs(p).some((l) => l.id === def))) ?? null;
}

/** 이 파일의 언어를 맡은 팩 */
function extPackForPath(path: string): ExtPack | null {
  const lang = langForPath(path);
  return extActive().find((p) => extLangMatch(p, path) || extLangs(p).some((l) => l.id === lang)) ?? null;
}

function extFixModelLang(m: monaco.editor.ITextModel) {
  if (m.uri.scheme !== 'file' || m.isDisposed()) return;
  const want = langForPath(m.uri.fsPath);
  if (m.getLanguageId() !== want) monaco.editor.setModelLanguage(m, want);
}

monaco.editor.onDidCreateModel((m) => {
  extFixModelLang(m);
  // 팩을 설치/제거해서 언어가 바뀌면 언어 서버에 다시 연결
  m.onDidChangeLanguage(() => {
    if (typeof lspAttach === 'function') lspAttach(m);
  });
});

// ---------- 불러오기 / 적용 ----------

function extApply() {
  for (const d of extDisposables) d.dispose();
  extDisposables = [];
  const known = () => new Set(monaco.languages.getLanguages().map((l) => l.id));

  for (const p of extActive()) {
    for (const l of extLangs(p)) {
      if (!known().has(l.id)) {
        monaco.languages.register({
          id: l.id,
          extensions: Array.isArray(l.extensions) ? l.extensions : [],
          filenames: Array.isArray(l.filenames) ? l.filenames : undefined,
          aliases: [l.name ?? l.id, ...(Array.isArray(l.aliases) ? l.aliases : [])],
        });
      }
      const g = p.grammars?.[l.id];
      if (g) {
        try {
          extDisposables.push(monaco.languages.setMonarchTokensProvider(l.id, g));
        } catch (err) {
          p.error = `${p.error ? p.error + '\n' : ''}색 규칙(grammar)에 문제가 있어요: ${String((err as Error)?.message ?? err)}`;
        }
      }
      if (l.comments || l.brackets || l.autoClosingPairs) {
        const brackets = Array.isArray(l.brackets) ? l.brackets : undefined;
        const pairs =
          l.autoClosingPairs ??
          [...(brackets ?? []).map((b: string[]) => ({ open: b[0], close: b[1] })), { open: '"', close: '"' }, { open: "'", close: "'" }];
        try {
          extDisposables.push(
            monaco.languages.setLanguageConfiguration(l.id, {
              comments: l.comments,
              brackets,
              autoClosingPairs: pairs,
              surroundingPairs: pairs,
            }),
          );
        } catch {
          /* 잘못된 규칙은 무시 */
        }
      }
    }

    // 조각 코드: 언어별로 묶어서 자동완성에 넣는다
    const byLang = new Map<string, any[]>();
    for (const s of Array.isArray(p.manifest?.snippets) ? p.manifest.snippets : []) {
      if (!s?.prefix || s.body == null) continue;
      const langs = s.language ? [s.language] : extLangs(p).map((l) => l.id);
      for (const lang of langs) byLang.set(lang, [...(byLang.get(lang) ?? []), s]);
    }
    for (const [lang, list] of byLang) {
      extDisposables.push(
        monaco.languages.registerCompletionItemProvider(lang, {
          provideCompletionItems(model, pos) {
            const w = model.getWordUntilPosition(pos);
            const range = new monaco.Range(pos.lineNumber, w.startColumn, pos.lineNumber, w.endColumn);
            return {
              suggestions: list.map((s) => {
                const body = Array.isArray(s.body) ? s.body.join('\n') : String(s.body);
                return {
                  label: { label: String(s.prefix), description: s.description ? String(s.description) : '조각 코드' },
                  kind: monaco.languages.CompletionItemKind.Snippet,
                  detail: `${p.manifest.name ?? p.id} 조각 코드`,
                  documentation: { value: '```\n' + body.replace(/\$\{\d+:([^}]*)\}/g, '$1').replace(/\$\d+/g, '') + '\n```' },
                  insertText: body,
                  insertTextRules: monaco.languages.CompletionItemInsertTextRule.InsertAsSnippet,
                  sortText: '~' + s.prefix, // 언어 서버 제안보다 아래로
                  range,
                };
              }),
            };
          },
        }),
      );
    }
  }

  // 언어 서버 목록 (lsp.ts) 다시 만들기
  if (typeof LSP_SERVERS !== 'undefined') {
    for (const k of Object.keys(LSP_SERVERS)) delete LSP_SERVERS[k];
    for (const p of extActive()) {
      const ls = p.manifest?.languageServer;
      if (!ls || ls.builtin === 'monaco') continue;
      const key = ls.builtin ? String(ls.builtin) : ls.command ? `ext:${p.id}` : null;
      if (!key || (ls.builtin && !BUILTIN_LSP.includes(key))) continue;
      const langs = Array.isArray(ls.languages) && ls.languages.length ? ls.languages.map(String) : extLangs(p).map((l) => l.id);
      LSP_SERVERS[key] = { label: `${p.manifest.name ?? p.id} (${ls.label ?? ls.command ?? key})`, languages: langs };
    }
    // 꺼진 팩의 언어 서버는 끈다
    if (typeof lspClients !== 'undefined') {
      for (const [server, c] of [...lspClients]) {
        if (LSP_SERVERS[server]) continue;
        c.stop();
        lspClients.delete(server);
      }
      lspMissing.clear();
    }
  }

  // 열린 파일들의 언어 다시 정하기
  for (const m of monaco.editor.getModels()) extFixModelLang(m);
  // 새로 생긴 언어 서버에 열린 파일 연결 (이미 연결된 파일은 lsp.ts 가 건너뛴다)
  if (extLoaded && typeof lspAttach === 'function') for (const m of monaco.editor.getModels()) lspAttach(m);

  // Python 패키지 화면은 Python 팩이 켜져 있을 때만
  const pyOn = extActive().some((p) => p.id === 'python' || extLangs(p).some((l) => l.id === 'python'));
  const pkgBtn = document.querySelector<HTMLElement>('#activity-bar .act[data-view="pkg"]');
  if (pkgBtn) pkgBtn.hidden = !pyOn;
  if (!pyOn && typeof currentView !== 'undefined' && currentView === 'pkg') showView('explorer');

  extUpdateBars();
  if (typeof updateStatus === 'function') updateStatus();
  if (typeof updateLspStatus === 'function') updateLspStatus();
  if (!el('view-ext').hidden) extRender();
}

async function extReload() {
  try {
    const r = await ipc.extList();
    extPacks = r.packs;
    extUserDir = r.userDir;
  } catch (err) {
    console.error('확장팩을 불러올 수 없음', err);
  }
  extLoaded = true;
  extApply();
}

/** 앱 시작 때 app.ts 가 부른다 (세션 복원 전에) */
async function extInit() {
  await extReload();
  extReadyResolve();
}

/** 저장한 파일이 직접 만든 팩 안이면 다시 불러온다 (renderer.ts 의 saveTab 뒤) */
function extOnSaved(path: string) {
  if (!extUserDir || !isInside(path, extUserDir)) return;
  extReload().then(() => {
    const p = extPacks.find((x) => isInside(path, x.dir));
    if (p?.error) toast(`'${p.manifest.name ?? p.id}' 확장팩에 문제가 있어요:\n${p.error}`, 'error', 9000);
    else if (p) toast(`'${p.manifest.name ?? p.id}' 확장팩을 다시 불러왔어요.`);
  });
}

// ---------- 설치 / 끄기 ----------

async function extInstall(p: ExtPack) {
  await ipc.extSetInstalled(p.id, true);
  await extReload();
  toast(`${p.manifest.name ?? p.id} 확장팩을 설치했어요.`);
  extCheckTools(p).then((missing) => {
    if (missing.length) extRender();
  });
}

async function extUninstall(p: ExtPack) {
  if (p.source === 'user') {
    if (!(await ipc.confirm(`'${p.manifest.name ?? p.id}' 확장팩을 지울까요?`, `팩 폴더를 휴지통으로 옮겨요.\n${p.dir}`, '지우기'))) return;
    const r = await ipc.extRemove(p.id);
    if (!r.ok) return toast(r.message ?? '지울 수 없어요.', 'error');
  } else {
    if (!(await ipc.confirm(`'${p.manifest.name ?? p.id}' 확장팩을 제거할까요?`, '이 언어 파일은 일반 텍스트로 보이게 돼요. 언제든 다시 설치할 수 있어요.', '제거'))) return;
    await ipc.extSetInstalled(p.id, false);
  }
  await extReload();
}

async function extToggle(p: ExtPack) {
  await ipc.extSetEnabled(p.id, !p.enabled);
  await extReload();
}

// ---------- 필요한 도구 ----------

function extExpand(s: string) {
  const py = typeof pyVenvPython !== 'undefined' && pyVenvPython ? pyVenvPython : settings.pythonCommand.trim() || 'python';
  return s.replace(/\{python\}/g, py);
}

/** 팩의 도구를 확인하고 없는 것 목록을 돌려준다 */
async function extCheckTools(p: ExtPack, fresh = false) {
  const missing: any[] = [];
  for (const t of Array.isArray(p.manifest?.tools) ? p.manifest.tools : []) {
    if (!t?.command) continue;
    const key = `${p.id}\0${t.name}`;
    let r = fresh ? undefined : extToolCache.get(key);
    if (!r || !r.ok) {
      r = await ipc.extCheckTool(extExpand(String(t.command)), (t.args ?? ['--version']).map(String));
      extToolCache.set(key, r);
    }
    if (!r.ok) missing.push(t);
  }
  return missing;
}

/** 도구 설치 돕기: winget 이 있으면 터미널에서 설치, 없으면 다운로드 페이지 */
async function extInstallTool(p: ExtPack, t: any) {
  const id = t.install?.winget;
  const note = t.install?.note ? `\n\n${t.install.note}` : '';
  if (id && /^[\w.+-]+$/.test(id)) {
    const hasWinget = (await ipc.extCheckTool('winget', ['--version'])).ok;
    if (hasWinget) {
      const ok = await ipc.confirm(
        `${t.name} 을(를) 설치할까요?`,
        `Windows 패키지 관리자(winget)로 인터넷에서 내려받아 설치해요. 터미널에 진행 과정이 보여요.\n(약관 동의를 물으면 Y 를 누르세요.)${note}\n\n설치가 끝나면 Mini Code 를 껐다 켜야 새 프로그램을 찾을 수 있어요.`,
        '설치',
      );
      if (!ok) return;
      await runInTerminal(`winget install --id ${id} -e`, rootFolder ?? extUserDir ?? '.', `${t.name} 설치`);
      for (const k of [...extToolCache.keys()]) if (k.startsWith(p.id + '\0')) extToolCache.delete(k);
      return;
    }
  }
  if (t.install?.url && /^https?:\/\//.test(t.install.url)) {
    if (await ipc.confirm(`${t.name} 다운로드 페이지를 열까요?`, `브라우저에서 ${t.install.url} 을 열어요.${note}`, '열기')) ipc.openExternal(t.install.url);
  } else toast(`${t.name} 을(를) 직접 설치해 주세요.${note}`, 'info', 8000);
}

// ---------- 실행 명령 ----------

const extPsq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** 파일에서 위로 올라가며 projectFile(Cargo.toml 등)을 찾는다 */
async function extFindUp(file: string, name: string) {
  let dir = dirName(file);
  for (let i = 0; i < 8; i++) {
    if ((await ipc.isDir(joinPath(dir, name))) === false) return dir;
    if (rootFolder && samePath(dir, rootFolder)) break;
    const up = dirName(dir);
    if (!up || up === dir) break;
    dir = up;
  }
  return null;
}

/** 폴더의 mini-libs.json → 컴파일·링크 옵션 (안전한 글자로 된 옵션만) */
async function extLibFlags(dir: string): Promise<{ cflags: string; ldflags: string }> {
  try {
    const j = JSON.parse(await ipc.readFile(joinPath(dir, 'mini-libs.json')));
    const ok = (a: any) => (Array.isArray(a) ? a.map(String).filter((x) => /^-[A-Za-z][\w.=\/+-]*$/.test(x)) : []);
    return { cflags: ok(j.cflags).join(' '), ldflags: ok(j.ldflags).join(' ') };
  } catch {
    return { cflags: '', ldflags: '' };
  }
}

/** 팩이 정한 실행 명령. 없으면 null */
async function extRunFor(file: string): Promise<{ cmd: string; cwd: string; pack: ExtPack; needs?: any } | null> {
  const { ext, name } = extFileKey(file);
  for (const p of extActive()) {
    for (const r of Array.isArray(p.manifest?.run) ? p.manifest.run : []) {
      if (!r?.command) continue;
      const exts = lowerList(r.extensions);
      const names = lowerList(r.filenames);
      const langs = Array.isArray(r.languages) ? r.languages : [];
      const hit = exts.includes(ext) || names.includes(name) || langs.includes(langForPath(file)) || (!exts.length && !names.length && !langs.length && extLangMatch(p, file));
      if (!hit) continue;
      let cwd = dirName(file);
      if (r.projectFile) {
        const found = await extFindUp(file, String(r.projectFile));
        if (!found) continue;
        cwd = found;
      }
      const base = baseName(file);
      const stem = base.replace(/\.[^.]*$/, '');
      const pyCmd = extExpand('{python}');
      const vars: Record<string, string> = {
        file: extPsq(base),
        path: extPsq(file),
        dir: extPsq(dirName(file)),
        stem,
        out: extPsq(stem + '.exe'),
        exe: `& ${extPsq('.\\' + stem + '.exe')}`,
        python: /[\\/]/.test(pyCmd) ? `& ${extPsq(pyCmd)}` : pyCmd,
      };
      // C/C++ 라이브러리 빌드 옵션 (libs.ts 가 mini-libs.json 에 적어 둔다)
      if (/\{(cflags|ldflags)\}/.test(`${r.build ?? ''} ${r.command}`)) {
        const flags = await extLibFlags(dirName(file));
        vars.cflags = flags.cflags;
        vars.ldflags = flags.ldflags;
      }
      const fill = (s: string) => String(s).replace(/\{(\w+)\}/g, (m, k) => vars[k] ?? m).replace(/ {2,}/g, ' ').trim();
      const cmd = r.build ? `${fill(r.build)}; if ($?) { ${fill(r.command)} }` : fill(r.command);
      return { cmd, cwd, pack: p, needs: r.needs };
    }
  }
  return null;
}

// ---------- 편집기 위 안내 줄 ("Rust 확장팩을 설치할까요?") ----------

const EXT_DISMISS_KEY = 'mini-code.extDismissed';
const extDismissed = (): string[] => {
  try {
    return JSON.parse(localStorage.getItem(EXT_DISMISS_KEY) || '[]');
  } catch {
    return [];
  }
};

const extBars = groups.map((g) => {
  const bar = document.createElement('div');
  bar.className = 'ext-suggest';
  bar.hidden = true;
  g.root.insertBefore(bar, g.root.querySelector('.editor-wrap'));
  return bar;
});

function extUpdateBars() {
  groups.forEach((g, i) => {
    const bar = extBars[i];
    const t = groupActiveTab(g.index);
    const p = t?.path && t.kind !== 'image' ? extSuggestFor(t.path) : null;
    if (!p || extDismissed().includes(p.id)) {
      bar.hidden = true;
      return;
    }
    const lang = extLangMatch(p, t!.path!)?.name ?? p.manifest.name ?? p.id;
    bar.replaceChildren();
    const icon = document.createElement('span');
    icon.className = 'ext-icon';
    icon.textContent = p.manifest.icon ?? '🧩';
    const text = document.createElement('span');
    text.className = 'ext-suggest-text';
    text.innerHTML = p.installed
      ? '<b></b> 파일이네요. <b></b> 확장팩이 꺼져 있어서 일반 텍스트로 보여요.'
      : '<b></b> 파일이네요. <b></b> 확장팩을 설치하면 색 입히기, 실행, 자동완성을 쓸 수 있어요.';
    text.children[0].textContent = lang;
    text.children[1].textContent = p.manifest.name ?? p.id;
    const ok = document.createElement('button');
    ok.className = 'primary';
    ok.textContent = p.installed ? '켜기' : '설치';
    ok.onclick = () => (p.installed ? extToggle(p) : extInstall(p));
    const more = document.createElement('button');
    more.textContent = '자세히';
    more.onclick = () => {
      showView('ext');
      extRender(p.id);
    };
    const no = document.createElement('button');
    no.className = 'ext-x';
    no.title = '이 팩은 다시 묻지 않기';
    no.textContent = '✕';
    no.onclick = () => {
      localStorage.setItem(EXT_DISMISS_KEY, JSON.stringify([...extDismissed(), p.id]));
      extUpdateBars();
    };
    bar.append(icon, text, ok, more, no);
    bar.hidden = false;
  });
}

activeChanged.event(extUpdateBars);
eachEditor((ed) => ed.onDidChangeModel(() => extUpdateBars()));

// ---------- 확장 화면 ----------

const extList = el('ext-list');
const extFilter = el<HTMLInputElement>('ext-filter');
let extFocusId: string | null = null;

function extFeatureChips(p: ExtPack) {
  const m = p.manifest ?? {};
  const chips: string[] = [];
  const langs = extLangs(p);
  if (langs.length) chips.push(langs.some((l) => l.grammar && l.grammar !== 'builtin') ? '색 입히기 (직접 만든 규칙)' : '색 입히기');
  if (Array.isArray(m.run) && m.run.length) chips.push('▶ 실행');
  if (m.languageServer) chips.push(m.languageServer.builtin === 'monaco' ? '자동완성 (내장)' : '자동완성·오류 표시');
  const sn = Array.isArray(m.snippets) ? m.snippets.length : 0;
  if (sn) chips.push(`조각 코드 ${sn}개`);
  for (const h of Array.isArray(m.highlights) ? m.highlights : []) chips.push(String(h));
  return chips;
}

/** 펼쳐 놓은 카드 (자세히 보기) */
const extOpenCards = new Set<string>();

/** 팩에 필요한 도구 확인 (결과는 캐시). 끝나면 cb */
function extToolStates(p: ExtPack, cb: (rows: { t: any; r: { ok: boolean; out: string } | null }[]) => void) {
  const m = p.manifest ?? {};
  const tools = Array.isArray(m.tools) ? m.tools.filter((t: any) => t?.command) : [];
  const rows = tools.map((t: any) => ({ t, r: extToolCache.get(`${p.id}\0${t.name}`) ?? null }));
  cb(rows);
  for (const row of rows) {
    if (row.r) continue;
    ipc.extCheckTool(extExpand(String(row.t.command)), (row.t.args ?? ['--version']).map(String)).then((r) => {
      extToolCache.set(`${p.id}\0${row.t.name}`, r);
      row.r = r;
      cb(rows);
    });
  }
}

function extCard(p: ExtPack): HTMLElement {
  const m = p.manifest ?? {};
  const open = extOpenCards.has(p.id);
  const card = document.createElement('div');
  card.className = 'ext-card' + (p.enabled ? ' on' : '') + (p.installed && !p.enabled ? ' off' : '') + (p.error ? ' bad' : '') + (open ? ' open' : '');
  card.dataset.id = p.id;
  if (m.color && /^#[0-9a-f]{3,8}$/i.test(m.color)) card.style.setProperty('--ext-color', m.color);
  const rerender = () => card.replaceWith(extCard(p));

  // ---- 한 줄 머리: 아이콘 · 이름/확장자 · 스위치(또는 설치) ----
  const head = document.createElement('div');
  head.className = 'ext-head';
  head.tabIndex = 0;
  head.setAttribute('role', 'button');
  head.setAttribute('aria-expanded', String(open));
  head.title = open ? '접기' : '자세히 보기';
  const toggleOpen = () => {
    if (open) extOpenCards.delete(p.id);
    else extOpenCards.add(p.id);
    rerender();
  };
  head.onclick = toggleOpen;
  head.onkeydown = (e) => {
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      toggleOpen();
    }
  };

  const icon = document.createElement('span');
  icon.className = 'ext-icon';
  icon.textContent = String(m.icon ?? '🧩').slice(0, 3);
  const title = document.createElement('div');
  title.className = 'ext-title';
  const name = document.createElement('div');
  name.className = 'ext-name';
  name.textContent = m.name ?? p.id;
  if (p.source === 'user') {
    const tag = document.createElement('span');
    tag.className = 'ext-tag';
    tag.textContent = '직접 만듦';
    name.append(tag);
  }
  const sub = document.createElement('div');
  sub.className = 'ext-sub';
  const exts = extLangs(p).flatMap((l) => lowerList(l.extensions)).slice(0, 5).join(' ');
  const subText = document.createElement('span');
  subText.textContent = p.error ? '오류가 있어요' : exts || String(m.description ?? '');
  const warn = document.createElement('span');
  warn.className = 'ext-warn';
  sub.append(subText, warn);
  title.append(name, sub);
  head.append(icon, title);

  if (!p.installed) {
    const b = document.createElement('button');
    b.className = 'ext-install';
    b.textContent = '설치';
    b.onclick = (e) => {
      e.stopPropagation();
      extInstall(p);
    };
    head.append(b);
  } else {
    const sw = document.createElement('button');
    sw.className = 'ext-switch' + (p.enabled ? ' on' : '');
    sw.setAttribute('role', 'switch');
    sw.setAttribute('aria-checked', String(p.enabled));
    sw.title = p.enabled ? '켜짐 (누르면 끄기)' : '꺼짐 (누르면 켜기)';
    sw.setAttribute('aria-label', `${m.name ?? p.id} ${p.enabled ? '끄기' : '켜기'}`);
    sw.onclick = (e) => {
      e.stopPropagation();
      extToggle(p);
    };
    head.append(sw);
  }
  card.append(head);

  // ---- 도구 상태: 접혀 있어도 '도구 필요' 표시 ----
  const toolBox = document.createElement('div');
  toolBox.className = 'ext-tools';
  if (p.enabled) {
    extToolStates(p, (rows) => {
      const missing = rows.filter((x) => x.r && !x.r.ok);
      warn.textContent = missing.length ? `${missing.map((x) => x.t.name).join(', ')} 필요` : '';
      card.classList.toggle('warn', missing.length > 0);
      if (!open) return;
      toolBox.replaceChildren();
      for (const { t, r } of rows) {
        const row = document.createElement('div');
        row.className = 'ext-tool' + (r ? (r.ok ? ' ok' : ' missing') : '');
        const label = document.createElement('span');
        const ver = r ? r.out.split('\n')[0].replace(/^\s+/, '').slice(0, 50) : '';
        label.textContent = !r ? `${t.name} 확인 중…` : r.ok ? `✓ ${t.name}${ver ? ` · ${ver}` : ''}` : `${t.name}이(가) 없어요. 실행하려면 필요해요.`;
        row.append(label);
        if (r && !r.ok) {
          const b = document.createElement('button');
          b.className = 'primary';
          b.textContent = '설치하기';
          b.onclick = () => extInstallTool(p, t);
          const again = document.createElement('button');
          again.textContent = '다시 확인';
          again.onclick = () => {
            extToolCache.delete(`${p.id}\0${t.name}`);
            rerender();
          };
          row.append(b, again);
        }
        toolBox.append(row);
      }
    });
  }

  if (!open) return card;

  // ---- 펼친 내용 ----
  const body = document.createElement('div');
  body.className = 'ext-body';
  if (m.description) {
    const d = document.createElement('div');
    d.className = 'ext-desc';
    d.textContent = String(m.description);
    body.append(d);
  }
  const chips = extFeatureChips(p);
  if (chips.length) {
    const c = document.createElement('div');
    c.className = 'ext-chips';
    for (const t of chips) {
      const s = document.createElement('span');
      s.textContent = t;
      c.append(s);
    }
    body.append(c);
  }
  if (p.error) {
    const e = document.createElement('div');
    e.className = 'ext-error';
    e.textContent = p.error;
    body.append(e);
  }
  if (toolBox.childElementCount || p.enabled) body.append(toolBox);

  const foot = document.createElement('div');
  foot.className = 'ext-foot';
  const meta = document.createElement('span');
  meta.className = 'ext-meta';
  meta.textContent = [m.version ? `v${m.version}` : '', p.source === 'user' ? (m.author ? `${m.author} 제작` : '직접 만든 팩') : '기본 팩'].filter(Boolean).join(' · ');
  foot.append(meta);
  const link = (label: string, fn: () => unknown, danger = false) => {
    const b = document.createElement('button');
    b.className = 'ext-link' + (danger ? ' danger' : '');
    b.textContent = label;
    b.onclick = (e) => {
      e.stopPropagation();
      fn();
    };
    foot.append(b);
  };
  if (p.source === 'user') {
    link('편집', () => extEditPack(p));
    link('내보내기', async () => {
      const r = await ipc.extExport(p.id);
      if (r.ok) toast(`내보냈어요: ${r.file}\n이 파일을 보내면 다른 사람도 [가져오기]로 설치할 수 있어요.`, 'info', 7000);
      else if (!r.cancelled) toast(r.message ?? '내보낼 수 없어요.', 'error');
    });
    link('지우기', () => extUninstall(p), true);
  } else {
    link('복사해서 고치기', () => extCopyBuiltin(p));
    if (p.installed) link('제거', () => extUninstall(p), true);
  }
  body.append(foot);
  card.append(body);
  return card;
}

/** 팩 파일들(extension.json + 색 규칙 파일)을 탭으로 연다 */
async function extEditPack(p: ExtPack) {
  const files = new Set<string>();
  for (const l of extLangs(p)) {
    if (typeof l.grammar === 'string' && l.grammar !== 'builtin' && !l.grammar.includes('..')) files.add(joinPath(p.dir, l.grammar.replace(/\//g, '\\')));
  }
  for (const f of files) await openPath(f).catch(() => {});
  await openPath(joinPath(p.dir, 'extension.json'));
}

/** 만드는 법(튜토리얼) 열기: 문서 + 미리보기 */
async function extOpenGuide() {
  const file = await ipc.extGuide();
  await openPath(file);
  const t = activeTab();
  if (t && typeof openMdPreview === 'function') openMdPreview(t.model);
}

/** 기본 팩을 직접 만든 팩으로 복사 (같은 id 라 직접 만든 쪽이 이긴다) */
async function extCopyBuiltin(p: ExtPack) {
  if (!(await ipc.confirm(`'${p.manifest.name}' 기본 팩을 복사해서 고칠까요?`, '내 확장팩 폴더에 복사본을 만들고 extension.json 을 열어요. 복사본이 기본 팩 대신 쓰여요. 복사본을 지우면 기본 팩으로 돌아가요.', '복사'))) return;
  const r = await ipc.extImport(p.dir);
  if (!r.ok) return r.cancelled || toast(r.message ?? '복사할 수 없어요.', 'error');
  await extReload();
  const np = extPacks.find((x) => x.id === p.id && x.source === 'user');
  if (np) openPath(joinPath(np.dir, 'extension.json'));
}

function extRender(focusId?: string) {
  if (focusId) {
    extFocusId = focusId;
    extOpenCards.add(focusId); // [자세히]로 온 팩은 펼쳐서 보여 준다
  }
  const q = extFilter.value.trim().toLowerCase();
  const match = (p: ExtPack) =>
    !q ||
    [p.id, p.manifest?.name, p.manifest?.description, ...extLangs(p).flatMap((l) => [l.name, ...(l.extensions ?? [])])]
      .filter(Boolean)
      .some((s) => String(s).toLowerCase().includes(q));
  const list = extPacks.filter(match);
  const sections: [string, ExtPack[]][] = [
    ['설치됨', list.filter((p) => p.installed && p.source === 'builtin')],
    ['직접 만든 팩', list.filter((p) => p.source === 'user')],
    ['설치할 수 있는 팩', list.filter((p) => !p.installed)],
  ];
  extList.replaceChildren();
  for (const [title, items] of sections) {
    if (!items.length && title !== '직접 만든 팩') continue;
    const h = document.createElement('div');
    h.className = 'ext-section';
    h.textContent = `${title}${items.length ? ` (${items.length})` : ''}`;
    extList.append(h);
    for (const p of items) extList.append(extCard(p));
    if (title === '직접 만든 팩' && !items.length) {
      const empty = document.createElement('div');
      empty.className = 'ext-empty';
      empty.innerHTML = '아직 없어요. 원하는 언어를 직접 가르쳐 보세요.<br>';
      const b = document.createElement('button');
      b.className = 'link';
      b.textContent = '＋ 새 확장팩 만들기';
      b.onclick = extCreateDialog;
      const g = document.createElement('button');
      g.className = 'link';
      g.textContent = '📖 만드는 법 (10분 따라하기)';
      g.onclick = extOpenGuide;
      empty.append(b, document.createElement('br'), g);
      extList.append(empty);
    }
  }
  if (!list.length) {
    const empty = document.createElement('div');
    empty.className = 'ext-empty';
    empty.textContent = `'${q}' 에 맞는 확장팩이 없어요.`;
    extList.append(empty);
  }
  if (extFocusId) {
    const card = extList.querySelector<HTMLElement>(`.ext-card[data-id="${CSS.escape(extFocusId)}"]`);
    if (card) {
      card.scrollIntoView({ block: 'nearest' });
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 1200);
    }
    extFocusId = null;
  }
}

extFilter.addEventListener('input', () => extRender());
viewChanged.event((v) => v === 'ext' && extRender());

/** 새 확장팩 만들기: 이름과 확장자만 물어보고 견본을 만든 뒤 연다 */
function extCreateDialog() {
  const box = document.createElement('div');
  box.className = 'setup-overlay';
  box.innerHTML = `
    <div class="setup-dialog ext-dialog" role="dialog" aria-label="새 확장팩 만들기">
      <div class="setup-head">
        <div><div class="setup-h1">새 확장팩 만들기</div>
        <div class="setup-summary">언어 이름과 파일 확장자만 정하면 견본을 만들어 줘요. 견본은 Lua 예시로 채워져 있어서, 고쳐 쓰기만 하면 돼요.</div></div>
        <button class="setup-close" title="닫기">✕</button>
      </div>
      <label class="ext-field"><span>언어 이름</span><input class="ext-in-name" placeholder="예: Lua" maxlength="40"></label>
      <label class="ext-field"><span>파일 확장자</span><input class="ext-in-ext" placeholder="예: lua" maxlength="12"></label>
      <div class="ext-hint">저장하면 바로 반영돼요. 처음이라면 <a href="#" class="ext-guide-link">만드는 법(10분 따라하기)</a> 을 같이 보세요. AI 도우미에게 "이 확장팩에 ○○ 언어 색 규칙 만들어 줘" 라고 부탁해도 돼요.</div>
      <div class="np-status" hidden></div>
      <div class="setup-foot"><span class="setup-note"></span><button class="ext-cancel">취소</button><button class="primary ext-ok">만들기</button></div>
    </div>`;
  document.body.appendChild(box);
  const close = () => box.remove();
  const $ = <T extends HTMLElement>(s: string) => box.querySelector<T>(s)!;
  $('.setup-close').onclick = close;
  $('.ext-cancel').onclick = close;
  const nameIn = $<HTMLInputElement>('.ext-in-name');
  const extIn = $<HTMLInputElement>('.ext-in-ext');
  const status = $('.np-status');
  const go = async () => {
    const r = await ipc.extCreate(nameIn.value, extIn.value);
    if (!r.ok) {
      status.hidden = false;
      status.classList.add('error');
      status.textContent = r.message ?? '만들 수 없어요.';
      return;
    }
    close();
    await extReload();
    showView('ext');
    extRender(r.id);
    if (r.file) await openPath(r.file);
    toast('견본을 만들었어요. 고친 뒤 저장(Ctrl+S)하면 바로 반영돼요.', 'info', 6000);
  };
  $('.ext-ok').onclick = go;
  $('.ext-guide-link').onclick = (e) => {
    e.preventDefault();
    extOpenGuide();
  };
  box.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') close();
    if (e.key === 'Enter') go();
  });
  nameIn.focus();
}

async function extImportDialog(folder = false) {
  const r = folder ? await ipc.extImportFolder() : await ipc.extImport();
  if (r.cancelled) return;
  if (!r.ok) return toast(r.message ?? '가져올 수 없어요.', 'error', 7000);
  await extReload();
  showView('ext');
  extRender(r.id);
  toast(`'${r.name ?? r.id}' 확장팩을 가져왔어요.`);
}

el('ext-new').onclick = extCreateDialog;
el('ext-guide').onclick = extOpenGuide;
el('ext-import').onclick = () => extImportDialog();
el('ext-more').onclick = (e) => {
  const r = (e.currentTarget as HTMLElement).getBoundingClientRect();
  showContextMenu(r.left, r.bottom + 2, [
    { label: '만드는 법 (튜토리얼)', action: extOpenGuide },
    { label: '새 확장팩 만들기...', action: extCreateDialog },
    { label: '파일(.minipack)에서 가져오기...', action: () => extImportDialog() },
    { label: '폴더에서 가져오기...', action: () => extImportDialog(true) },
    '-',
    { label: '내 확장팩 폴더 열기', action: () => ipc.extOpenUserDir() },
    { label: '다시 불러오기', action: () => extReload().then(() => toast('확장팩을 다시 불러왔어요.')) },
  ]);
};

Object.assign(commands, {
  'show-extensions': () => showView('ext'),
  'ext-create': extCreateDialog,
  'ext-guide': extOpenGuide,
  'ext-import': () => extImportDialog(),
});

// ---------- extension.json 쓰기 도우미 (자동완성 + 설명, 주석 허용) ----------

const EXT_SCHEMA = {
  type: 'object',
  required: ['id', 'name'],
  properties: {
    id: { type: 'string', description: '팩 이름표. 영어 소문자, 숫자, - 만 (예: lua)', pattern: '^[a-z0-9][a-z0-9-]*$' },
    name: { type: 'string', description: '화면에 보이는 이름' },
    version: { type: 'string', description: '버전 (예: 1.0.0)' },
    author: { type: 'string', description: '만든 사람' },
    icon: { type: 'string', description: '아이콘: 이모지 하나나 짧은 글자 (예: 🌙, Lu)' },
    color: { type: 'string', description: '대표 색 (예: #000080)' },
    description: { type: 'string', description: '확장 화면에 보이는 설명' },
    highlights: { type: 'array', items: { type: 'string' }, description: '확장 화면에 보일 특징 (짧게)' },
    languages: {
      type: 'array',
      description: '이 팩이 인식하는 언어들',
      items: {
        type: 'object',
        required: ['id'],
        properties: {
          id: { type: 'string', description: '언어 이름표 (예: lua). Monaco 에 있는 언어면 그 이름을 쓰면 기본 색 규칙을 쓸 수 있어요.' },
          name: { type: 'string', description: '상태 표시줄에 보이는 언어 이름' },
          extensions: { type: 'array', items: { type: 'string' }, description: '확장자 목록 (예: [".lua"])' },
          filenames: { type: 'array', items: { type: 'string' }, description: '정확한 파일 이름 (예: ["Makefile"])' },
          aliases: { type: 'array', items: { type: 'string' } },
          grammar: { type: 'string', description: '색 규칙 파일 (Monarch 형식 JSON, 팩 폴더 안). Monaco 에 있는 언어면 "builtin"' },
          comments: {
            type: 'object',
            description: '주석 기호 (Ctrl+/ 에 쓰임)',
            properties: { lineComment: { type: 'string' }, blockComment: { type: 'array', items: { type: 'string' }, minItems: 2, maxItems: 2 } },
          },
          brackets: { type: 'array', description: '괄호 짝 (예: [["{", "}"]])', items: { type: 'array', items: { type: 'string' } } },
        },
      },
    },
    run: {
      type: 'array',
      description: '▶ 실행 명령 (PowerShell). 위에서부터 맞는 첫 항목을 써요.',
      items: {
        type: 'object',
        required: ['command'],
        properties: {
          extensions: { type: 'array', items: { type: 'string' }, description: '이 확장자 파일일 때' },
          filenames: { type: 'array', items: { type: 'string' } },
          languages: { type: 'array', items: { type: 'string' }, description: '이 언어일 때' },
          projectFile: { type: 'string', description: '이 파일이 위쪽 폴더에 있을 때만 (예: Cargo.toml). 그 폴더에서 실행해요.' },
          build: { type: 'string', description: '실행 전에 할 명령 (컴파일). 성공해야 command 를 실행해요. {cflags} {ldflags} 는 mini-libs.json 의 옵션' },
          needs: {
            type: 'object',
            description: '이 실행 방법에만 필요한 프로그램 (없으면 설치를 도와줘요)',
            properties: { name: { type: 'string' }, command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, install: { type: 'object' } },
          },
          command: { type: 'string', description: '실행 명령. {file} 파일 이름, {path} 전체 경로, {dir} 폴더, {stem} 확장자 뺀 이름, {out} stem.exe, {exe} 만든 exe 실행, {python} 파이썬' },
        },
      },
    },
    tools: {
      type: 'array',
      description: '실행에 필요한 프로그램. 없으면 설치를 도와줘요.',
      items: {
        type: 'object',
        required: ['name', 'command'],
        properties: {
          name: { type: 'string' },
          command: { type: 'string', description: '있는지 확인할 명령 (예: gcc)' },
          args: { type: 'array', items: { type: 'string' }, description: '확인용 인자 (기본 ["--version"])' },
          install: {
            type: 'object',
            properties: {
              winget: { type: 'string', description: 'winget 패키지 id (예: DEVCOM.Lua)' },
              url: { type: 'string', description: '다운로드 페이지' },
              note: { type: 'string', description: '설치할 때 알려 줄 말' },
            },
          },
        },
      },
    },
    snippets: {
      type: 'array',
      description: '조각 코드: prefix 를 치면 자동완성에 나와요',
      items: {
        type: 'object',
        required: ['prefix', 'body'],
        properties: {
          language: { type: 'string' },
          prefix: { type: 'string' },
          body: { description: '넣을 코드. ${1:이름} 은 칸, $0 은 마지막 커서 자리. 여러 줄이면 \n 이나 ["줄1", "줄2"]', anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' } }] },
          description: { type: 'string' },
        },
      },
    },
    languageServer: {
      type: 'object',
      description: '언어 서버 (자동완성, 오류 표시). 컴퓨터에 설치된 서버 프로그램을 stdio 로 켜요.',
      properties: {
        command: { type: 'string', description: '서버 실행 파일 (예: lua-language-server). {packDir} 은 팩 폴더' },
        args: { type: 'array', items: { type: 'string' } },
        languages: { type: 'array', items: { type: 'string' }, description: '맡을 언어 (기본: 이 팩의 모든 언어)' },
        install: { type: 'string', description: '서버가 없을 때 보여 줄 설치 방법' },
        label: { type: 'string' },
        builtin: { type: 'string', description: '(기본 팩 전용) 앱에 들어 있는 서버' },
      },
    },
  },
};

{
  const j = (monaco.languages as any).json?.jsonDefaults;
  if (j) {
    const cur = j.diagnosticsOptions ?? {};
    j.setDiagnosticsOptions({
      ...cur,
      validate: true,
      allowComments: true,
      comments: 'ignore',
      trailingCommas: 'ignore',
      schemas: [
        ...(cur.schemas ?? []),
        { uri: 'mini-code://schemas/extension.json', fileMatch: ['**/extensions/*/extension.json'], schema: EXT_SCHEMA },
      ],
    });
  }
}
