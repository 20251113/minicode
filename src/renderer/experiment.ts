// 실험(브랜치)과 합치기(merge), 충돌 해결 안내
//
//  소스 제어 위쪽 상자:
//   - 평소:         🧪 새 실험 시작
//   - 실험 중:      🧪 '로그인-기능' 실험 중 · 원본(main)보다 커밋 3개 앞섬   [main에 합치기] [실험 버리기]
//   - 합치는 중:    ⚠ 합치는 중 · 충돌 난 파일 2개 중 1개 해결
//                   파일 목록(✓/●)  [다음 충돌로] [AI로 해결 제안 ✨] [합치기 취소] [합치기 완료]
//  합치는 중 상태는 Pull/동기화에서 충돌이 나도 똑같이 뜬다.

const expBox = document.createElement('div');
expBox.id = 'exp-box';
expBox.hidden = true;
(el('gh-box') ?? el('scm-branch')).insertAdjacentElement('afterend', expBox);

let expState: ExpInfo | null = null;
let expSeq = 0;
/** 우리가 시작한 합치기: 끝나면 실험 정리를 제안 */
const EXP_MERGING_KEY = 'mini-code.mergingExperiment';
const CONFLICT_MARK = /^<{7}(?: |$)/m;

async function expRefresh() {
  const root = gitState.root;
  if (!root || !gitState.isRepo || gitState.noCommits) {
    expState = null;
    expBox.hidden = true;
    expBanner(null);
    return;
  }
  const seq = ++expSeq;
  const info = await ipc.expInfo(root);
  if (seq !== expSeq) return;
  expState = info;
  await expRender();
}

/** 충돌 표시가 남았는지 (열린 탭이면 편집기 내용, 아니면 디스크) */
async function expHasMarkers(file: string) {
  const t = tabs.find((x) => x.path && samePath(x.path, file));
  if (t) return CONFLICT_MARK.test(t.model.getValue());
  try {
    return CONFLICT_MARK.test(await ipc.readFile(file));
  } catch {
    return false;
  }
}

function expBtn(parent: HTMLElement, label: string, title: string, fn: () => void, cls = '') {
  const b = document.createElement('button');
  b.textContent = label;
  b.title = title;
  if (cls) b.className = cls;
  b.onclick = fn;
  parent.appendChild(b);
  return b;
}

async function expRender() {
  const s = expState;
  expBox.replaceChildren();
  if (!s) {
    expBox.hidden = true;
    expBanner(null);
    return;
  }
  expBox.hidden = false;

  // ----- 합치는 중 (충돌 해결 모드) -----
  if (s.merging) {
    expBox.className = 'exp-box merging';
    const unresolved: string[] = [];
    for (const f of s.conflicts) if (await expHasMarkers(f)) unresolved.push(f);
    const done = s.conflicts.length - unresolved.length;
    const head = document.createElement('div');
    head.className = 'exp-title';
    head.textContent = s.conflicts.length
      ? `⚠ 합치는 중 · 충돌 난 파일 ${s.conflicts.length}개 중 ${done}개 해결`
      : '⚠ 합치는 중 · 충돌을 모두 해결했어요';
    const sub = document.createElement('div');
    sub.className = 'exp-sub';
    sub.textContent = unresolved.length
      ? '같은 곳을 양쪽에서 고쳐서 Git 이 어느 쪽을 쓸지 모릅니다. 파일마다 남길 쪽을 골라 주세요.'
      : '이제 [합치기 완료] 를 누르면 끝납니다.';
    expBox.append(head, sub);
    if (s.mergeMsg) {
      const m = document.createElement('div');
      m.className = 'exp-sub dim';
      m.textContent = s.mergeMsg;
      expBox.append(m);
    }
    const list = document.createElement('div');
    list.className = 'exp-files';
    for (const f of s.conflicts) {
      const row = document.createElement('div');
      const left = unresolved.includes(f);
      row.className = `exp-file ${left ? 'todo' : 'done'}`;
      row.title = left ? '충돌 표시가 남아 있습니다. 눌러서 열기' : '해결됨';
      const mark = document.createElement('span');
      mark.className = 'exp-mark';
      mark.textContent = left ? '●' : '✓';
      const name = document.createElement('span');
      name.textContent = relativeTo(gitState.root!, f) || baseName(f);
      row.append(mark, name);
      row.onclick = () => expOpenConflict(f);
      list.appendChild(row);
    }
    if (s.conflicts.length) expBox.append(list);
    const acts = document.createElement('div');
    acts.className = 'exp-acts';
    if (unresolved.length) {
      expBtn(acts, '다음 충돌로', '해결 안 된 첫 충돌로 이동', () => expOpenConflict(unresolved[0]));
      expBtn(acts, 'AI로 해결 제안 ✨', '지금 파일의 충돌을 AI 가 합쳐 보고, 비교 화면에서 확인한 뒤 적용', () => expAiResolve());
    }
    expBtn(acts, '합치기 취소', '합치기 전 상태로 완전히 되돌립니다', () => expAbort());
    const fin = expBtn(acts, '합치기 완료', '해결한 파일을 저장하고 합침 커밋을 만듭니다', () => expFinish(), 'primary');
    fin.disabled = unresolved.length > 0;
    expBox.append(acts);
    expBanner(unresolved.length ? `합치는 중 · 충돌 ${unresolved.length}개 남음` : '합치는 중 · 충돌 해결 완료 → 소스 제어에서 [합치기 완료]');
    return;
  }
  expBanner(null);

  // ----- 실험 중 -----
  if (s.base) {
    expBox.className = 'exp-box running';
    const head = document.createElement('div');
    head.className = 'exp-title';
    head.textContent = `🧪 '${s.branch}' 실험 중`;
    const sub = document.createElement('div');
    sub.className = 'exp-sub';
    sub.textContent =
      (s.ahead ? `원본(${s.base})보다 커밋 ${s.ahead}개 앞섬` : `아직 원본(${s.base})과 같음 · 마음껏 바꿔 보세요`) +
      (s.behind ? ` · 그동안 원본에 새 커밋 ${s.behind}개` : '');
    expBox.append(head, sub);
    const acts = document.createElement('div');
    acts.className = 'exp-acts';
    expBtn(acts, `${s.base}에 합치기`, `실험 결과를 원본(${s.base})에 합칩니다`, () => expMergeDialog(s.branch, s.base!), 'primary');
    if (s.behind) expBtn(acts, '원본 새 커밋 가져오기', `원본(${s.base})의 새 커밋을 이 실험에 합쳐 옵니다`, () => expMergeDialog(s.base!, s.branch));
    expBtn(acts, '실험 버리기', '실험을 그만두고 원본으로 돌아갑니다', () => expDiscard(s.branch, s.base!));
    expBox.append(acts);
    return;
  }

  // ----- 평소: 실험 시작 링크 -----
  expBox.className = 'exp-box idle';
  const b = expBtn(expBox, '🧪 새 실험 시작', '원본은 그대로 두고, 따로 마음껏 바꿔 볼 공간(브랜치)을 만듭니다', () => expStart(), 'link');
  b.title += `\n지금 '${s.branch}' 에서 갈라져 나옵니다.`;
}

// ---------- 편집기 위 알림 줄 (합치는 중일 때) ----------

let expBannerEl: HTMLElement | null = null;
function expBanner(text: string | null) {
  if (!text) {
    expBannerEl?.remove();
    expBannerEl = null;
    document.body.classList.remove('exp-merging');
    return;
  }
  document.body.classList.add('exp-merging');
  if (!expBannerEl) {
    expBannerEl = document.createElement('div');
    expBannerEl.id = 'exp-banner';
    expBannerEl.onclick = () => showView('scm');
    expBannerEl.title = '눌러서 소스 제어에서 보기';
    el('status').prepend(expBannerEl);
  }
  expBannerEl.textContent = `⚠ ${text}`;
}

// ---------- 동작 ----------

async function expRun<T extends { ok: boolean; message?: string }>(fn: () => Promise<T>): Promise<T | null> {
  if (gitBusy) {
    toast('Git 작업이 진행 중입니다.');
    return null;
  }
  gitBusy = true;
  document.body.classList.add('git-busy');
  try {
    return await fn();
  } finally {
    gitBusy = false;
    document.body.classList.remove('git-busy');
    await refreshGit();
    refreshTree();
    await reloadChangedTabs();
  }
}

/** 저장 안 한 파일이 있으면 저장할지 묻는다. 취소하면 false */
async function expSaveDirty(what: string) {
  const root = gitState.root!;
  const unsaved = tabs.filter((t) => t.path && isDirty(t) && pathKey(t.path).startsWith(pathKey(root)));
  if (!unsaved.length) return true;
  const ok = await ipc.confirm(`저장하지 않은 파일이 ${unsaved.length}개 있습니다. 저장하고 ${what}할까요?`, unsaved.map((t) => t.name).join(', '), `모두 저장 후 ${what}`);
  if (!ok) return false;
  for (const t of unsaved) if (!(await saveTab(t))) return false;
  return true;
}

async function expStart() {
  if (!gitState.root) return;
  if (gitState.noCommits) return toast('먼저 커밋을 하나 이상 만들어야 실험을 시작할 수 있어요.', 'error');
  const name = await gitAsk('실험 이름 (예: 로그인-기능, 색-바꿔보기)  Enter: 시작');
  if (!name) return;
  const base = gitState.branch;
  const r = await expRun(() => ipc.expStart(gitState.root!, name));
  if (!r) return;
  if (!r.ok) return toast(r.message ?? '실험을 시작하지 못했습니다.', 'error', 7000);
  toast(`🧪 '${r.name}' 실험을 시작했어요. 여기서 바꾼 건 원본(${base})에 영향을 주지 않아요. 잘 되면 [${base}에 합치기]!`, 'info', 7000);
}

async function expDiscard(name: string, base: string) {
  const ok = await ipc.confirm(
    `'${name}' 실험을 버릴까요?`,
    [
      `원본(${base})으로 돌아가고, 이 실험에서 한 변경은 원본에 들어가지 않습니다.`,
      '커밋 안 한 변경도 함께 버려집니다.',
      '',
      '(혹시 몰라 Mini Code 가 백업을 남겨 둡니다.)',
    ].join('\n'),
    '실험 버리기',
  );
  if (!ok) return;
  if (!(await expSaveDirty('버리기'))) return;
  const r = await expRun(() => ipc.expDiscard(gitState.root!, name));
  if (!r) return;
  if (!r.ok) return toast(r.message ?? '실험을 버리지 못했습니다.', 'error', 7000);
  toast(`실험을 버리고 원본(${r.base})으로 돌아왔어요.`);
}

/** 합치기 전 미리보기 대화상자 */
async function expMergeDialog(source: string, target: string) {
  const root = gitState.root!;
  const p = await ipc.expPreview(root, source, target);
  if (!p.ok) return toast(p.message ?? '미리보기를 만들지 못했습니다.', 'error');
  const intoExperiment = expState?.base === source && expState?.branch === target; // 원본의 새 커밋을 실험으로 가져오기
  const expMerge = expState?.base === target && expState?.branch === source; // 실험을 원본에 합치기
  const d = ghDialog('합치기', '', '<div class="exp-preview"></div>');
  d.$('.gh-account').remove();
  d.$('.setup-h1').textContent = intoExperiment
    ? `원본(${source})의 새 커밋을 실험에 가져오기`
    : expMerge
      ? `'${source}' 실험을 ${target}에 합치기`
      : `'${source}' 을(를) ${target}에 합치기`;
  d.$('.setup-summary').textContent = p.total
    ? `커밋 ${p.total}개, 파일 ${p.files?.length ?? 0}개가 '${target}' 에 들어갑니다.`
    : `'${target}' 에 새로 들어갈 커밋이 없습니다.`;
  const body = d.$('.exp-preview');
  if (p.commits?.length) {
    const h = document.createElement('div');
    h.className = 'exp-pv-h';
    h.textContent = '들어갈 커밋';
    body.appendChild(h);
    for (const c of p.commits.slice(0, 8)) {
      const row = document.createElement('div');
      row.className = 'exp-pv-row';
      row.textContent = `● ${c.subject}`;
      body.appendChild(row);
    }
    if (p.commits.length > 8) {
      const more = document.createElement('div');
      more.className = 'exp-pv-row dim';
      more.textContent = `… 외 ${(p.total ?? p.commits.length) - 8}개`;
      body.appendChild(more);
    }
  }
  if (p.files?.length) {
    const h = document.createElement('div');
    h.className = 'exp-pv-h';
    h.textContent = '바뀌는 파일';
    body.appendChild(h);
    const LABEL: Record<string, string> = { A: '새 파일', D: '삭제', M: '수정', R: '이름 바꿈', C: '복사' };
    for (const f of p.files.slice(0, 12)) {
      const row = document.createElement('div');
      row.className = `exp-pv-row st-${f.status}`;
      row.textContent = `${LABEL[f.status] ?? f.status} · ${relativeTo(root, f.path)}`;
      body.appendChild(row);
    }
    if (p.files.length > 12) {
      const more = document.createElement('div');
      more.className = 'exp-pv-row dim';
      more.textContent = `… 외 ${p.files.length - 12}개`;
      body.appendChild(more);
    }
  }
  const notes: string[] = [];
  if (p.dirty) notes.push('💾 커밋 안 한 변경은 먼저 "합치기 전 자동 저장" 커밋으로 남깁니다.');
  if (p.targetNew) notes.push(`⚠ 그동안 '${target}' 에도 새 커밋 ${p.targetNew}개가 생겼어요. 같은 곳을 고쳤다면 충돌이 날 수 있는데, 나면 하나씩 안내해 드릴게요.`);
  notes.push('↩ 합친 뒤에도 기록 화면에서 언제든 합치기 전으로 되돌릴 수 있어요.');
  for (const n of notes) {
    const row = document.createElement('div');
    row.className = 'exp-pv-note';
    row.textContent = n;
    body.appendChild(row);
  }
  const ok = d.$<HTMLButtonElement>('.gh-ok');
  ok.textContent = intoExperiment ? '가져오기' : '합치기';
  ok.disabled = !p.total;
  ok.onclick = async () => {
    d.close();
    if (!(await expSaveDirty('합치기'))) return;
    if (expMerge) localStorage.setItem(EXP_MERGING_KEY, JSON.stringify({ root, source, target }));
    const r = await expRun(() => ipc.expMerge(root, source, target));
    if (!r) return;
    if (!r.ok) {
      localStorage.removeItem(EXP_MERGING_KEY);
      return toast(r.message ?? '합치지 못했습니다.', 'error', 8000);
    }
    if (r.nothing) {
      localStorage.removeItem(EXP_MERGING_KEY);
      return toast('이미 합쳐져 있습니다.');
    }
    if (r.conflict) {
      showView('scm');
      toast(`충돌이 ${r.conflicts?.length ?? 0}개 파일에서 났어요. 위쪽 안내를 따라 하나씩 해결하세요. (언제든 [합치기 취소] 가능)`, 'info', 9000);
      if (r.conflicts?.[0]) expOpenConflict(r.conflicts[0]);
      return;
    }
    await expAfterMerge(
      intoExperiment ? `원본의 새 커밋을 '${target}' 실험에 가져왔어요.` : expMerge ? `'${source}' 실험을 ${target}에 합쳤어요! 🎉` : `'${source}' 을(를) ${target}에 합쳤어요.`,
    );
  };
  setTimeout(() => ok.focus(), 50);
}

/** 합치기가 끝난 뒤: 우리가 시작한 실험 합치기면 정리를 제안 */
async function expAfterMerge(message: string) {
  toast(message, 'info', 6000);
  const raw = localStorage.getItem(EXP_MERGING_KEY);
  localStorage.removeItem(EXP_MERGING_KEY);
  if (!raw) return;
  let m: { root: string; source: string; target: string };
  try {
    m = JSON.parse(raw);
  } catch {
    return;
  }
  if (!gitState.root || !samePath(m.root, gitState.root)) return;
  const clean = await ipc.confirm(
    `'${m.source}' 실험을 정리할까요?`,
    `실험 내용은 이미 ${m.target}에 들어갔으니, 실험 공간(브랜치)은 지워도 됩니다.\n지우지 않으면 브랜치 목록에 계속 남습니다.`,
    '정리하기',
  );
  if (!clean) return;
  const r = await expRun(() => ipc.expCleanup(gitState.root!, m.source));
  if (r && !r.ok) toast(r.message ?? '정리하지 못했습니다.', 'error');
  else if (r) toast(`'${m.source}' 실험을 정리했어요.`);
}

async function expAbort() {
  const ok = await ipc.confirm('합치기를 취소할까요?', '합치기 전 상태로 완전히 돌아갑니다. 충돌을 고치던 내용도 사라집니다.', '합치기 취소');
  if (!ok) return;
  // 편집기에 고치던 내용이 있으면 버린다 (디스크가 합치기 전으로 돌아가므로)
  for (const f of expState?.conflicts ?? []) {
    const t = tabs.find((x) => x.path && samePath(x.path, f));
    if (t && isDirty(t)) t.savedVersion = t.model.getAlternativeVersionId();
  }
  const r = await expRun(() => ipc.expAbort(gitState.root!));
  localStorage.removeItem(EXP_MERGING_KEY);
  if (!r) return;
  if (!r.ok) return toast(r.message ?? '취소하지 못했습니다.', 'error', 7000);
  toast('합치기를 취소했어요. 합치기 전 상태로 돌아왔습니다.');
}

async function expFinish() {
  // 충돌 파일 중 저장 안 한 것은 저장 (git 은 디스크 내용을 쓴다)
  for (const f of expState?.conflicts ?? []) {
    const t = tabs.find((x) => x.path && samePath(x.path, f));
    if (t && isDirty(t) && !(await saveTab(t))) return;
  }
  const r = await expRun(() => ipc.expFinish(gitState.root!));
  if (!r) return;
  if (!r.ok) {
    if (r.remaining?.[0]) expOpenConflict(r.remaining[0]);
    return toast(r.message ?? '완료하지 못했습니다.', 'error', 7000);
  }
  await expAfterMerge('합치기를 완료했어요! 🎉');
}

/** 충돌 파일을 열고 첫 충돌 표시로 이동 */
async function expOpenConflict(file: string) {
  await openPath(file);
  const t = tabs.find((x) => x.path && samePath(x.path, file));
  if (!t) return;
  const lines = t.model.getLinesContent();
  const i = lines.findIndex((l) => /^<{7}(?: |$)/.test(l));
  if (i >= 0) {
    editor.setPosition({ lineNumber: i + 1, column: 1 });
    editor.revealLineInCenter(i + 1);
  }
  editor.focus();
}

// ---------- AI 로 충돌 해결 제안 ----------

let diffApplyFn: (() => void) | null = null;
el('diff-apply').onclick = () => {
  const fn = diffApplyFn;
  diffApplyFn = null;
  fn?.();
};

async function expAiResolve() {
  const s = expState;
  if (!s?.merging) return;
  // 지금 보고 있는 파일이 충돌 파일이면 그것, 아니면 해결 안 된 첫 파일
  const cur = tabs.find((x) => x.id === activeId)?.path;
  let file = cur && s.conflicts.some((f) => samePath(f, cur)) && (await expHasMarkers(cur)) ? cur : null;
  if (!file) {
    for (const f of s.conflicts) if (await expHasMarkers(f)) { file = f; break; }
  }
  if (!file) return toast('해결할 충돌이 없습니다.');
  await expOpenConflict(file);
  const t = tabs.find((x) => x.path && samePath(x.path, file!));
  if (!t) return;
  const text = t.model.getValue();
  if (text.length > 80_000) return toast('파일이 너무 커서 AI 에게 보낼 수 없습니다. 충돌 위의 버튼으로 직접 골라 주세요.', 'error');
  const fence = '```';
  toast(`AI 가 '${baseName(file)}' 의 충돌을 합쳐 보는 중… (10~30초)`, 'info', 8000);
  const busy = el('exp-box').querySelector<HTMLButtonElement>('.exp-acts button:nth-child(2)');
  if (busy) {
    busy.disabled = true;
    busy.textContent = '⏳ AI 가 합치는 중…';
  }
  let out: string;
  try {
    out = await aiOneShot(
      `Git 합치기(merge) 중 '${baseName(file)}' 파일에 충돌이 났어.\n` +
        `<<<<<<< 부터 ======= 까지가 지금 브랜치(${s.branch}) 쪽, ======= 부터 >>>>>>> 까지가 합쳐 들어오는 쪽이야.\n` +
        `양쪽의 의도를 모두 살려서 충돌을 해결한 **파일 전체**를 줘.\n\n${fence}\n${text}\n${fence}`,
      [
        '너는 Git 병합 충돌을 해결하는 도우미다.',
        '출력은 충돌을 해결한 파일 전체 내용 하나뿐이다. 코드 블록 표시(```), 설명, 인사말은 절대 쓰지 않는다.',
        '<<<<<<<, =======, >>>>>>> 표시는 하나도 남기지 않는다. 충돌이 아닌 부분은 한 글자도 바꾸지 않는다.',
        '양쪽이 서로 다른 것을 추가했으면 둘 다 살리고, 같은 줄을 다르게 고쳤으면 두 의도를 합친 가장 자연스러운 코드를 쓴다.',
      ].join('\n'),
    );
  } catch (err) {
    toast(`AI 제안을 받지 못했습니다: ${(err as Error).message}`, 'error', 8000);
    expRender();
    return;
  }
  expRender();
  const proposal = out.replace(/^```[\w-]*\r?\n/, '').replace(/\r?\n```\s*$/, '');
  if (CONFLICT_MARK.test(proposal)) return toast('AI 제안에 아직 충돌 표시가 남아 있어서 쓰지 않았어요. 다시 시도하거나 직접 골라 주세요.', 'error', 8000);
  const eol = text.includes('\r\n') ? '\r\n' : '\n';
  const fixed = proposal.replace(/\r?\n/g, eol) + (text.endsWith(eol) && !proposal.endsWith('\n') ? eol : '');
  histOpenCompare(file, 'AI 제안 · 왼쪽: 지금(충돌) ↔ 오른쪽: 제안', text, fixed, false);
  diffApplyFn = () => {
    t.model.pushStackElement();
    t.model.pushEditOperations([], [{ range: t.model.getFullModelRange(), text: fixed }], () => null);
    t.model.pushStackElement();
    closeGitDiff();
    activate(t.id, true);
    toast('AI 제안을 적용했어요. 확인한 뒤 저장(Ctrl+S)하세요. 마음에 안 들면 Ctrl+Z.', 'info', 7000);
    expRender();
  };
  el('diff-apply').hidden = false;
}

// ---------- 연결 ----------

/** git.ts 의 renderGit 이 부른다 */
function expOnGitChanged() {
  expRefresh();
}
// 충돌 파일을 고치면 해결 개수를 바로 갱신
let expEditTimer: number | undefined;
eachEditor((ed) =>
  ed.onDidChangeModelContent(() => {
    if (!expState?.merging) return;
    clearTimeout(expEditTimer);
    expEditTimer = window.setTimeout(expRender, 400);
  }),
);

Object.assign(commands, {
  'exp-start': () => (showView('scm'), expStart()),
  'exp-merge': () => {
    if (expState?.base) expMergeDialog(expState.branch, expState.base);
    else toast('지금은 실험 중이 아닙니다. 소스 제어에서 🧪 새 실험 시작을 누르세요.');
  },
  'exp-discard': () => {
    if (expState?.base) expDiscard(expState.branch, expState.base);
    else toast('지금은 실험 중이 아닙니다.');
  },
  'merge-branch': async () => {
    // 다른 브랜치를 지금 브랜치에 합쳐 오기
    if (!gitState.root) return;
    const r = await ipc.gitOp(gitState.root, 'branches');
    const list = (r.branches ?? []).filter((b) => !b.remote && !b.current);
    if (!list.length) return toast('합쳐 올 다른 브랜치가 없습니다.');
    showContextMenu(
      window.innerWidth / 2 - 140,
      80,
      list.map((b) => ({ label: `${b.name} → ${gitState.branch} 에 합치기`, action: () => expMergeDialog(b.name, gitState.branch!) })),
    );
  },
  'merge-abort': () => expState?.merging && expAbort(),
});

monaco.editor.registerCommand('mini.mergeAi', () => expAiResolve());
