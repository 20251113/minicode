// AI 도우미 (Claude): 사이드바 대화 창. 현재 파일/선택 영역을 함께 보내고,
// 답의 코드 블록을 편집기에 바로 넣을 수 있다. API 호출과 키는 메인 프로세스가 맡는다.

const aiMessages = el('ai-messages');
const aiInput = el<HTMLTextAreaElement>('ai-input');
const aiSend = el<HTMLButtonElement>('ai-send');
const aiInclude = el<HTMLInputElement>('ai-include');
const aiCtxName = el('ai-ctx-name');
const aiModelLabel = el('ai-model-label');

const AI_MODELS: [string, string][] = [
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
  ['claude-haiku-5-5', 'Claude Haiku 5.5'],
];
/** 파일이 이보다 크면 통째로 보내지 않고 선택 영역만 보낸다 (요청이 너무 커지지 않게) */
const AI_MAX_FILE_CHARS = 300_000;

const AI_SYSTEM = [
  'You are the AI assistant built into Mini Code, a desktop code editor.',
  "Help the user understand, write, fix and improve their code. Reply in the same language as the user's message (usually Korean).",
  'Keep answers focused and reasonably short; explain only what is useful.',
  'Put code in fenced code blocks with a language tag. When you change existing code, show the complete replacement for the part being changed so it can be pasted over the original as-is.',
  "The user's open file may be attached inside <file> tags and their current selection inside <selection> tags; that is the code being discussed.",
].join('\n');

type AiMessage = { role: 'user' | 'assistant'; content: string | unknown[] };
const aiHistory: AiMessage[] = [];
let aiNextId = 1;
/** Claude Code 로 대화할 때 이어 갈 세션 (새 대화면 없음) */
let aiSessionId: string | undefined;
const aiUsesCli = () => settings.aiBackend !== 'api';
/** Claude Code 가 파일을 읽고 고치고 명령을 실행하는 모드 */
const aiIsAgent = () => aiUsesCli() && settings.aiAgent !== 'chat';
/** 이 대화에서 "항상 허용" 한 도구 이름 */
const aiAllowedTools = new Set<string>();
/** 대답을 기다리는 권한 확인 카드 (중지하면 모두 거부) */
const aiPendingPermissions = new Set<(allow: boolean, label: string) => void>();
let aiCurrent: { id: number; text: string; bubble: HTMLElement; question: string; frame: number } | null = null;

// ---------- 대화 기록 ----------
// 대화마다 파일 하나로 저장해서, Mini Code 를 다시 켜도 이어서 할 수 있다.

const AI_LAST_CHAT_KEY = 'mini-code.aiLastChat';
const newAiChat = (): AiChat => ({
  id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`,
  title: '',
  created: Date.now(),
  updated: Date.now(),
  messages: [],
});
let aiChat: AiChat = newAiChat();

function aiSaveChat() {
  if (!aiChat.messages.length) return;
  aiChat.updated = Date.now();
  aiChat.sessionId = aiSessionId;
  aiChat.api = aiHistory.slice();
  ipc.aiChatSave(aiChat).catch(() => {});
  localStorage.setItem(AI_LAST_CHAT_KEY, aiChat.id);
}

/** 저장된 대화를 화면에 다시 그린다 */
function aiRenderChat() {
  aiMessages.replaceChildren();
  for (const m of aiChat.messages) {
    if (m.role === 'user') {
      const ub = aiBubble('user');
      ub.textContent = m.text;
      if (m.chip) {
        const chip = document.createElement('div');
        chip.className = 'ai-chip';
        chip.textContent = m.chip;
        ub.prepend(chip);
      }
    } else if (m.role === 'assistant') {
      const b = aiBubble('assistant');
      renderAnswer(b, m.text, true);
      if (m.meta) b.appendChild(Object.assign(document.createElement('div'), { className: 'ai-meta', textContent: m.meta }));
    } else {
      aiBubble('note').textContent = m.text;
    }
  }
  aiRenderProgress(aiChat.progress ?? []);
  if (!aiChat.messages.length) renderAiEmpty();
  aiMessages.scrollTop = aiMessages.scrollHeight;
}

async function aiOpenChat(id: string) {
  const c = await ipc.aiChatLoad(id);
  if (!c) return toast('대화를 열 수 없습니다.', 'error');
  if (aiCurrent) ipc.aiCancel(aiCurrent.id);
  aiCurrent = null;
  setAiBusy(false);
  aiChat = c;
  aiSessionId = c.sessionId;
  aiHistory.length = 0;
  aiHistory.push(...(c.api ?? []));
  aiAllowedTools.clear();
  localStorage.setItem(AI_LAST_CHAT_KEY, c.id);
  aiRenderChat();
}

const aiHistoryPanel = el('ai-history');
function relTime(t: number) {
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 60) return '방금';
  if (s < 3600) return `${Math.floor(s / 60)}분 전`;
  if (s < 86400) return `${Math.floor(s / 3600)}시간 전`;
  if (s < 86400 * 7) return `${Math.floor(s / 86400)}일 전`;
  return new Date(t).toLocaleDateString();
}

async function aiToggleHistory(show: boolean = aiHistoryPanel.hidden === true) {
  aiHistoryPanel.hidden = !show;
  el('ai-history-btn').classList.toggle('active', show);
  if (!show) return;
  const list = await ipc.aiChatList();
  aiHistoryPanel.replaceChildren();
  const head = document.createElement('div');
  head.className = 'ai-hist-head';
  head.textContent = list.length ? `지난 대화 ${list.length}개` : '저장된 대화가 없습니다.';
  aiHistoryPanel.appendChild(head);
  for (const c of list) {
    const row = document.createElement('div');
    row.className = 'ai-hist-item' + (c.id === aiChat.id ? ' current' : '');
    const t = document.createElement('div');
    t.className = 'ai-hist-title';
    t.textContent = c.title || '(제목 없음)';
    const sub = document.createElement('div');
    sub.className = 'ai-hist-sub';
    sub.textContent = `${relTime(c.updated)} · 메시지 ${c.count}개${c.cwd ? ` · ${baseName(c.cwd)}` : ''}`;
    const del = document.createElement('button');
    del.className = 'ai-hist-del';
    del.textContent = '×';
    del.title = '이 대화 지우기';
    del.onclick = async (e) => {
      e.stopPropagation();
      await ipc.aiChatDelete(c.id);
      if (c.id === aiChat.id) aiNewChat();
      aiToggleHistory(true);
    };
    row.append(t, sub, del);
    row.onclick = () => {
      aiToggleHistory(false);
      aiOpenChat(c.id);
    };
    aiHistoryPanel.appendChild(row);
  }
}

// ---------- 마크다운 (안전하게) ----------
// 모델 응답 안의 HTML 은 실행하지 않는다: raw HTML 은 글자로 보여 주고,
// 결과도 허용한 태그/속성만 남긴다.


const aiMarked = new (marked as any).Marked({
  gfm: true,
  breaks: false,
  async: false,
  renderer: {
    html: (tok: { text: string }) => escapeHtml(tok.text),
  },
});

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

const AI_TAGS = new Set([
  'P', 'BR', 'HR', 'STRONG', 'B', 'EM', 'I', 'DEL', 'S', 'CODE', 'PRE', 'BLOCKQUOTE', 'UL', 'OL', 'LI',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD', 'A', 'SPAN', 'INPUT',
]);

function sanitizeInto(target: HTMLElement, html: string) {
  const tpl = document.createElement('template');
  tpl.innerHTML = html;
  const walk = (node: Element) => {
    for (const child of [...node.children]) {
      if (!AI_TAGS.has(child.tagName)) {
        // 모르는 태그는 글자만 남긴다
        child.replaceWith(document.createTextNode(child.textContent ?? ''));
        continue;
      }
      for (const a of [...child.attributes]) {
        const ok =
          (a.name === 'href' && child.tagName === 'A' && /^https?:\/\//i.test(a.value)) ||
          (a.name === 'class' && child.tagName === 'CODE' && /^language-[\w+#.-]+$/.test(a.value)) ||
          (child.tagName === 'INPUT' && (a.name === 'type' || a.name === 'checked' || a.name === 'disabled')) ||
          (a.name === 'align' && (child.tagName === 'TD' || child.tagName === 'TH'));
        if (!ok) child.removeAttribute(a.name);
      }
      if (child.tagName === 'INPUT' && child.getAttribute('type') !== 'checkbox') {
        child.remove();
        continue;
      }
      walk(child);
    }
  };
  walk(tpl.content as unknown as Element);
  target.replaceChildren(tpl.content);
}

/** 코드 블록에 언어 이름과 [복사] [삽입] [바꾸기] 버튼 달기 */
function decorateCodeBlocks(box: HTMLElement, final: boolean) {
  for (const pre of box.querySelectorAll<HTMLElement>('pre')) {
    const code = pre.querySelector('code');
    if (!code) continue;
    const text = code.textContent ?? '';
    const lang = (code.className.match(/language-([\w+#.-]+)/)?.[1] ?? '').toLowerCase();
    const wrap = document.createElement('div');
    wrap.className = 'ai-code';
    const bar = document.createElement('div');
    bar.className = 'ai-code-bar';
    const name = document.createElement('span');
    name.textContent = lang || 'code';
    bar.appendChild(name);
    const btn = (label: string, title: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = label;
      b.title = title;
      b.onclick = fn;
      bar.appendChild(b);
    };
    btn('복사', '클립보드에 복사', () => {
      navigator.clipboard.writeText(text);
      toast('복사했습니다.');
    });
    btn('삽입', '커서 위치에 넣기', () => aiApplyCode(text, false));
    btn('바꾸기', '선택한 부분을 이 코드로 바꾸기 (선택이 없으면 커서 위치에 넣기)', () => aiApplyCode(text, true));
    pre.replaceWith(wrap);
    wrap.append(bar, pre);
    // 다 받은 뒤에만 문법 색칠 (받는 중에는 계속 다시 그리므로)
    if (final) {
      const langId = monacoLangFor(lang);
      if (langId) {
        monaco.editor.colorize(text.replace(/\n$/, ''), langId, { tabSize: 4 }).then((html) => (code.innerHTML = html));
      }
    }
  }
}

function monacoLangFor(tag: string): string | null {
  if (!tag) return null;
  const alias: Record<string, string> = { py: 'python', js: 'javascript', ts: 'typescript', sh: 'shell', bash: 'shell', ps1: 'powershell', 'c++': 'cpp', 'c#': 'csharp', cs: 'csharp', md: 'markdown', yml: 'yaml', golang: 'go', rs: 'rust' };
  const id = alias[tag] ?? tag;
  return monaco.languages.getLanguages().some((l) => l.id === id) ? id : null;
}

function aiApplyCode(text: string, replaceSelection: boolean) {
  const t = activeTab();
  if (!t || t.kind === 'image') return toast('코드를 넣을 파일을 먼저 여세요.', 'error');
  const ed = editor;
  const sel = ed.getSelection();
  if (!sel) return;
  text = text.replace(/\n$/, '');
  const range = replaceSelection && !sel.isEmpty() ? sel : monaco.Range.fromPositions(sel.getPosition());
  ed.pushUndoStop();
  ed.executeEdits('ai', [{ range, text, forceMoveMarkers: true }]);
  ed.pushUndoStop();
  ed.focus();
}

// ---------- 화면 ----------

function aiBubble(role: 'user' | 'assistant' | 'note', cls = '') {
  aiMessages.querySelector('.ai-empty')?.remove();
  const div = document.createElement('div');
  div.className = `ai-msg ${role} ${cls}`.trim();
  aiMessages.appendChild(div);
  aiMessages.scrollTop = aiMessages.scrollHeight;
  return div;
}

function renderAnswer(bubble: HTMLElement, text: string, final: boolean) {
  const nearBottom = aiMessages.scrollHeight - aiMessages.scrollTop - aiMessages.clientHeight < 40;
  const body = bubble.querySelector<HTMLElement>('.ai-body') ?? bubble.appendChild(Object.assign(document.createElement('div'), { className: 'ai-body' }));
  sanitizeInto(body, aiMarked.parse(text));
  decorateCodeBlocks(body, final);
  if (nearBottom) aiMessages.scrollTop = aiMessages.scrollHeight;
}

async function renderAiEmpty() {
  if (aiHistory.length || aiCurrent) return;
  aiMessages.replaceChildren();
  const box = document.createElement('div');
  box.className = 'ai-empty';
  const cli = aiUsesCli() ? await ipc.aiCliStatus() : null;
  const st = cli ? null : await ipc.aiKeyStatus();
  if (cli && !cli.path) {
    box.innerHTML =
      '<p><b>Claude Code 가 필요합니다.</b></p><p>Pro/Max 구독으로 대화하려면 Claude Code 를 설치하고 로그인하세요. 터미널(Ctrl+`)에서:</p><pre><code>irm https://claude.ai/install.ps1 | iex</code></pre><p>설치 후 터미널에서 <code>claude</code> 를 한 번 실행해 로그인하면 됩니다. API 키를 쓰려면 설정에서 연결 방식을 바꾸세요.</p>';
    const b = document.createElement('button');
    b.textContent = 'AI 설정 열기';
    b.onclick = () => openSettingsAt('AI');
    box.appendChild(b);
  } else if (st && !st.stored && !st.env) {
    box.innerHTML =
      '<p><b>Claude API 키가 필요합니다.</b></p><p>console.anthropic.com 에서 만든 키를 설정에 입력하세요. 키는 이 컴퓨터에 암호화되어 저장됩니다.</p>';
    const b = document.createElement('button');
    b.textContent = 'API 키 설정 열기';
    b.onclick = () => openSettingsAt('AI');
    box.appendChild(b);
  } else if (aiIsAgent()) {
    box.innerHTML =
      '<p><b>무엇을 할까요?</b></p><p>Claude 가 열린 폴더 안에서 파일을 읽고, 만들고, 고치고, 명령을 실행합니다. 허락이 필요한 작업은 여기서 묻습니다.</p>' +
      '<p class="ai-tips">예) "이 프로젝트 구조 분석해 줘" · "파이썬으로 할 일 관리 프로그램 처음부터 만들어 줘" · "문제 목록의 에러 다 고쳐 줘" · "선택한 함수 리팩터링해 줘"</p>';
    if (!rootFolder) {
      const p = document.createElement('p');
      p.className = 'ai-warn';
      p.textContent = '먼저 작업할 폴더를 여세요 (파일 → 폴더 열기). 새 프로젝트라면 빈 폴더를 만들어 여세요.';
      box.appendChild(p);
    }
  } else {
    box.innerHTML =
      '<p><b>무엇을 도와드릴까요?</b></p><p>열려 있는 파일과 선택한 부분이 질문과 함께 전달됩니다.</p><p class="ai-tips">편집기에서 코드를 선택하고 오른쪽 클릭 → <b>AI: 설명</b>, <b>AI: 고치기</b> 도 쓸 수 있습니다.</p>';
  }
  if (!aiHistory.length && !aiCurrent) aiMessages.replaceChildren(box);
}

function updateAiContext() {
  const t = activeTab();
  const sel = editor.getSelection();
  aiModelLabel.textContent =
    (AI_MODELS.find((m) => m[0] === settings.aiModel)?.[1] ?? settings.aiModel) +
    (aiIsAgent() ? ' · 에이전트' : aiUsesCli() ? ' · 구독' : ' · API');
  if (!t || t.kind === 'image') {
    aiCtxName.textContent = '';
    return;
  }
  aiCtxName.textContent =
    t.name + (sel && !sel.isEmpty() ? ` (${sel.startLineNumber}–${sel.endLineNumber}줄 선택)` : '');
}

function setAiBusy(busy: boolean) {
  aiSend.textContent = busy ? '중지' : '보내기';
  aiSend.classList.toggle('stop', busy);
}

// ---------- 보내기 ----------

/** 질문 앞에 붙일 파일/선택 영역 */
function buildContext(): { text: string; label: string } | null {
  if (!aiInclude.checked) return null;
  const t = activeTab();
  if (!t || t.kind === 'image') return null;
  const m = t.model;
  const sel = editor.getModel() === m ? editor.getSelection() : null;
  const lang = m.getLanguageId();
  const name = t.path ?? t.name;
  const parts: string[] = [];
  let label = t.name;
  const full = m.getValue();
  if (aiIsAgent()) {
    // 에이전트는 필요하면 파일을 직접 읽으므로 어떤 파일인지만 알려 준다
    parts.push(`<editor active_file="${name}" language="${lang}"${isDirty(t) ? ' unsaved_changes="true"' : ''} />`);
  } else if (full.length <= AI_MAX_FILE_CHARS) {
    parts.push(`<file path="${name}" language="${lang}">\n${full}\n</file>`);
  } else {
    toast(`'${t.name}' 은(는) 너무 커서 파일 전체 대신 선택한 부분만 보냅니다.`);
  }
  if (sel && !sel.isEmpty()) {
    parts.push(`<selection lines="${sel.startLineNumber}-${sel.endLineNumber}">\n${m.getValueInRange(sel)}\n</selection>`);
    label += ` · ${sel.startLineNumber}–${sel.endLineNumber}줄`;
  }
  return parts.length ? { text: parts.join('\n\n'), label } : null;
}

async function aiAsk(question: string) {
  question = question.trim();
  if (!question || aiCurrent) return;
  if (aiIsAgent() && !rootFolder) {
    // 에이전트는 열린 폴더 안에서만 일한다
    if (!aiInput.value.trim()) aiInput.value = question;
    aiBubble('note', 'error').textContent =
      '에이전트 모드는 작업할 폴더가 필요합니다. 파일 → 폴더 열기로 프로젝트 폴더(새로 만들 거면 빈 폴더)를 연 뒤 다시 보내세요.';
    return;
  }
  const ctx = buildContext();
  const content = ctx ? `${ctx.text}\n\n${question}` : question;

  const ub = aiBubble('user');
  ub.textContent = question;
  if (ctx) {
    const chip = document.createElement('div');
    chip.className = 'ai-chip';
    chip.textContent = `📄 ${ctx.label}`;
    ub.prepend(chip);
  }
  aiHistory.push({ role: 'user', content });
  aiChat.messages.push({ role: 'user', text: question, chip: ctx ? `📄 ${ctx.label}` : undefined });
  if (!aiChat.title) aiChat.title = question.replace(/\s+/g, ' ').slice(0, 60);
  // Claude Code 세션은 처음 시작한 폴더에서만 이어 갈 수 있다
  if (!aiChat.sessionId) aiChat.cwd = rootFolder;

  const bubble = aiBubble('assistant', 'streaming');
  bubble.innerHTML = '<div class="ai-body"><span class="ai-typing">생각하는 중…</span></div>';
  const id = aiNextId++;
  aiCurrent = { id, text: '', bubble, question, frame: 0 };
  setAiBusy(true);
  if (aiUsesCli()) {
    // Claude Code 는 앞 대화를 세션으로 기억하므로 이번 질문만 보낸다
    const agent = aiIsAgent();
    ipc.aiChatCli({
      id,
      model: settings.aiModel,
      effort: settings.aiEffort,
      system: AI_SYSTEM,
      prompt: content,
      sessionId: aiSessionId,
      cwd: aiSessionId ? (aiChat.cwd ?? rootFolder) : rootFolder,
      mode: agent ? 'agent' : 'chat',
      permission: settings.aiAgent === 'default' ? 'default' : 'acceptEdits',
    });
  } else {
    ipc.aiChat({ id, model: settings.aiModel, effort: settings.aiEffort, system: AI_SYSTEM, messages: aiHistory });
  }
}

ipc.onAiDelta((id, delta) => {
  const cur = aiCurrent;
  if (!cur || cur.id !== id) return;
  cur.text += delta;
  if (!cur.frame) {
    cur.frame = requestAnimationFrame(() => {
      cur.frame = 0;
      if (aiCurrent === cur) renderAnswer(cur.bubble, cur.text, false);
    });
  }
});

ipc.onAiDone((id, r) => {
  const cur = aiCurrent;
  if (!cur || cur.id !== id) return;
  cancelAnimationFrame(cur.frame);
  aiCurrent = null;
  setAiBusy(false);
  cur.bubble.classList.remove('streaming');
  if (r.sessionId && !r.error) aiSessionId = r.sessionId;

  const dropTurn = () => {
    aiHistory.pop(); // 보낸 질문을 기록에서 빼고 입력 칸으로 되돌린다
    if (aiChat.messages[aiChat.messages.length - 1]?.role === 'user') aiChat.messages.pop();
    if (!aiInput.value.trim()) aiInput.value = cur.question;
  };

  if (r.error) {
    if (cur.text) renderAnswer(cur.bubble, cur.text, true);
    else cur.bubble.remove();
    dropTurn();
    aiBubble('note', 'error').textContent = r.error;
  } else if (r.aborted) {
    if (cur.text.trim()) {
      renderAnswer(cur.bubble, cur.text, true);
      aiHistory.push({ role: 'assistant', content: cur.text });
      aiChat.messages.push({ role: 'assistant', text: cur.text }, { role: 'note', text: '중지했습니다.' });
      aiBubble('note').textContent = '중지했습니다.';
    } else {
      cur.bubble.remove();
      dropTurn();
    }
  } else if (r.stopReason === 'refusal') {
    cur.bubble.remove();
    dropTurn();
    aiBubble('note', 'error').textContent = `Claude 가 이 요청에는 답하지 않았습니다.${r.refusal ? ` (${r.refusal})` : ''}`;
  } else {
    renderAnswer(cur.bubble, cur.text, true);
    aiHistory.push({ role: 'assistant', content: r.content && r.content.length ? r.content : cur.text });
    const meta = document.createElement('div');
    meta.className = 'ai-meta';
    const name = AI_MODELS.find((m) => m[0] === r.model)?.[1] ?? r.model ?? '';
    meta.textContent = `${name}${aiIsAgent() ? ' · 에이전트' : aiUsesCli() ? ' · 구독' : ''}${r.usage ? ` · 입력 ${r.usage.input + r.usage.cacheRead} / 출력 ${r.usage.output} 토큰` : ''}`;
    if (r.stopReason === 'max_tokens') meta.textContent += ' · 길이 제한으로 잘렸습니다';
    cur.bubble.appendChild(meta);
    aiChat.messages.push({ role: 'assistant', text: cur.text, meta: meta.textContent });
  }
  aiSaveChat();
  aiMessages.scrollTop = aiMessages.scrollHeight;
});

function aiNewChat() {
  if (aiCurrent) ipc.aiCancel(aiCurrent.id);
  aiCurrent = null;
  setAiBusy(false);
  aiHistory.length = 0;
  aiSessionId = undefined;
  aiChat = newAiChat();
  aiRenderProgress([]);
  aiHistoryPanel.hidden = true;
  renderAiEmpty();
  aiInput.focus();
}

aiSend.onclick = () => {
  if (aiCurrent) ipc.aiCancel(aiCurrent.id);
  else {
    const q = aiInput.value;
    aiInput.value = '';
    aiAsk(q);
  }
};
aiInput.addEventListener('keydown', (e) => {
  if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
    e.preventDefault();
    if (!aiCurrent) aiSend.click();
  } else if (e.key === 'Escape' && aiCurrent) {
    ipc.aiCancel(aiCurrent.id);
  }
});
el('ai-new').onclick = aiNewChat;
aiMessages.addEventListener('click', (e) => {
  // 링크는 앱 안에서 열지 않고 기본 브라우저로
  const a = (e.target as HTMLElement).closest('a');
  if (a) {
    e.preventDefault();
    if (a.href) ipc.openExternal(a.href);
  }
});

function showAi(prefill?: string) {
  showView('ai');
  // 대화하기 좁으면 사이드바를 조금 넓힌다
  if (sidebar.offsetWidth < 320) setSidebarWidth(340);
  updateAiContext();
  renderAiEmpty();
  if (prefill !== undefined) aiInput.value = prefill;
  aiInput.focus();
}

/** 선택 영역(없으면 파일)을 가지고 바로 질문 */
function aiQuick(question: string) {
  showAi();
  if (aiCurrent) return toast('이전 답을 받는 중입니다.');
  aiInclude.checked = true;
  updateAiContext();
  aiAsk(question);
}

viewChanged.event((v) => v === 'ai' && (updateAiContext(), renderAiEmpty()));
activeChanged.event(updateAiContext);
eachEditor((ed) => ed.onDidChangeCursorSelection(() => ed === editor && updateAiContext()));

eachEditor((ed) => {
  ed.addAction({
    id: 'mini.ai.explain',
    label: 'AI: 설명',
    contextMenuGroupId: '9_ai',
    contextMenuOrder: 1,
    run: () => aiQuick('이 코드가 무엇을 하는지 설명해 줘. (선택한 부분이 있으면 그 부분을 중심으로)'),
  });
  ed.addAction({
    id: 'mini.ai.fix',
    label: 'AI: 고치기',
    contextMenuGroupId: '9_ai',
    contextMenuOrder: 2,
    run: () => {
      const m = ed.getModel();
      const probs = m ? monaco.editor.getModelMarkers({ resource: m.uri }).filter((p) => p.severity >= monaco.MarkerSeverity.Warning) : [];
      const sel = ed.getSelection();
      const inSel = sel && !sel.isEmpty() ? probs.filter((p) => p.startLineNumber >= sel.startLineNumber && p.startLineNumber <= sel.endLineNumber) : probs;
      const list = inSel.slice(0, 20).map((p) => `- ${p.startLineNumber}줄: ${p.message}`).join('\n');
      aiQuick(
        `이 코드의 버그나 문제를 찾아 고쳐 줘. 고친 코드를 보여 주고 무엇을 왜 바꿨는지 짧게 설명해 줘.` +
          (list ? `\n\n편집기가 표시한 문제:\n${list}` : ''),
      );
    },
  });
});

// 오류/경고 줄에서 💡(Ctrl+.) 또는 문제 위 "빠른 수정"으로 AI 에게 설명·고치기 요청
function aiAboutMarker(mode: 'explain' | 'fix', uri: string, m: { line: number; message: string; source?: string }) {
  const model = monaco.editor.getModel(monaco.Uri.parse(uri));
  const name = model ? model.uri.path.split('/').pop() : '';
  const from = Math.max(1, m.line - 3);
  const to = model ? Math.min(model.getLineCount(), m.line + 3) : m.line;
  const code = model
    ? Array.from({ length: to - from + 1 }, (_, i) => `${from + i}${from + i === m.line ? ' >' : '  '} ${model.getLineContent(from + i)}`).join('\n')
    : '';
  const fence = '```';
  const what = `${name} ${m.line}줄의 문제${m.source ? ` (${m.source})` : ''}:\n${m.message}` + (code ? `\n\n${fence}\n${code}\n${fence}` : '');
  aiQuick(
    mode === 'explain'
      ? `${what}\n\n이 오류(경고)가 무슨 뜻인지, 왜 생겼는지 초보자도 알 수 있게 쉽게 설명해 줘. 고치는 방법도 짧게 알려 줘.`
      : `${what}\n\n이 문제를 고쳐 줘. 무엇을 왜 바꿨는지 짧게 설명해 줘.`,
  );
}
monaco.editor.registerCommand('mini.aiMarker', (_acc, mode: 'explain' | 'fix', uri: string, m: { line: number; message: string; source?: string }) =>
  aiAboutMarker(mode, uri, m),
);
monaco.languages.registerCodeActionProvider('*', {
  provideCodeActions(model, _range, context) {
    const marker = context.markers.find((x) => x.severity >= monaco.MarkerSeverity.Warning);
    if (!marker) return { actions: [], dispose() {} };
    const arg = { line: marker.startLineNumber, message: marker.message, source: marker.source };
    const uri = model.uri.toString();
    const actions: monaco.languages.CodeAction[] = [
      { title: 'AI로 고치기 ✨', kind: 'quickfix', diagnostics: [marker], command: { id: 'mini.aiMarker', title: 'AI 고치기', arguments: ['fix', uri, arg] } },
      { title: 'AI로 설명 듣기 ✨', kind: 'quickfix', diagnostics: [marker], command: { id: 'mini.aiMarker', title: 'AI 설명', arguments: ['explain', uri, arg] } },
    ];
    return { actions, dispose() {} };
  },
});

Object.assign(commands, {
  'ai-chat': () => showAi(),
  'ai-new-chat': aiNewChat,
  'ai-explain': () => aiQuick('이 코드가 무엇을 하는지 설명해 줘. (선택한 부분이 있으면 그 부분을 중심으로)'),
});

// 연결 방식이나 모델을 바꾸면 화면 표시를 갱신하고, 연결 방식이 바뀌면 새 대화로 시작
settingsChanged.event((key) => {
  if (key === 'aiBackend') {
    if (aiCurrent) ipc.aiCancel(aiCurrent.id);
    aiCurrent = null;
    setAiBusy(false);
    aiHistory.length = 0;
    aiSessionId = undefined;
    aiChat = newAiChat();
    aiRenderProgress([]);
    renderAiEmpty();
  }
  if (key === 'aiBackend' || key === 'aiModel') updateAiContext();
});

// ---------- 에이전트: 권한 확인 카드 ----------
// Claude Code 가 파일 수정이나 명령 실행 전에 MCP(permission_prompt)로 물어 오면
// 채팅창에 카드를 띄우고 사용자의 답을 돌려준다.

function aiShortPath(p: unknown) {
  const s = String(p ?? '').replace(/\\/g, '/');
  const root = (rootFolder ?? '').replace(/\\/g, '/').replace(/\/+$/, '');
  if (root && s.toLowerCase().startsWith(root.toLowerCase() + '/')) return s.slice(root.length + 1);
  return s;
}

function aiClip(text: string, maxLines = 30) {
  const lines = String(text ?? '').split(/\r?\n/);
  return lines.length > maxLines ? lines.slice(0, maxLines).join('\n') + `\n… (${lines.length - maxLines}줄 더)` : lines.join('\n');
}

function aiPermissionPrompt(args: { tool_name?: string; input?: any }): Promise<string> {
  const tool = String(args.tool_name ?? '');
  const input = args.input ?? {};
  const answer = (allow: boolean) =>
    JSON.stringify(allow ? { behavior: 'allow', updatedInput: input } : { behavior: 'deny', message: '사용자가 거부했습니다.' });
  if (aiAllowedTools.has(tool)) return Promise.resolve(answer(true));

  // 무엇을 하려는지
  let title = `'${tool}' 도구 사용`;
  let detail = '';
  let diff = false;
  if (tool === 'Bash' || tool === 'PowerShell') {
    title = '명령 실행';
    detail = (input.description ? `# ${input.description}\n` : '') + String(input.command ?? '');
  } else if (tool === 'Edit' || tool === 'MultiEdit') {
    title = `파일 수정 · ${aiShortPath(input.file_path)}`;
    const edits: { old_string: string; new_string: string }[] = tool === 'Edit' ? [input] : (input.edits ?? []);
    detail = edits
      .map((e) => [...String(e.old_string ?? '').split('\n').map((l) => '- ' + l), ...String(e.new_string ?? '').split('\n').map((l) => '+ ' + l)].join('\n'))
      .join('\n…\n');
    diff = true;
  } else if (tool === 'mcp__mini-code__replace_text') {
    title = `편집기에서 고치기 (저장 안 함) · ${aiShortPath(input.path)}`;
    detail = [
      ...String(input.old_text ?? '').split('\n').map((l) => '- ' + l),
      ...String(input.new_text ?? '').split('\n').map((l) => '+ ' + l),
    ].join('\n');
    diff = true;
  } else if (tool === 'Write') {
    title = `파일 쓰기 · ${aiShortPath(input.file_path)}`;
    detail = String(input.content ?? '');
  } else if (tool === 'NotebookEdit') {
    title = `노트북 수정 · ${aiShortPath(input.notebook_path)}`;
    detail = String(input.new_source ?? '');
  } else if (tool === 'WebFetch') {
    title = '웹 페이지 읽기';
    detail = String(input.url ?? '');
  } else {
    detail = JSON.stringify(input, null, 2);
  }

  if (currentView !== 'ai' || isSidebarHidden()) showAi();
  const card = aiBubble('note', 'ai-perm');
  const h = document.createElement('div');
  h.className = 'ai-perm-title';
  h.textContent = `🔐 Claude 가 허락을 구합니다: ${title}`;
  const pre = document.createElement('pre');
  pre.className = diff ? 'ai-perm-detail diff' : 'ai-perm-detail';
  if (diff) {
    for (const line of aiClip(detail, 40).split('\n')) {
      const span = document.createElement('span');
      span.className = line.startsWith('+ ') ? 'add' : line.startsWith('- ') ? 'del' : '';
      span.textContent = line + '\n';
      pre.appendChild(span);
    }
  } else pre.textContent = aiClip(detail, 30);
  const bar = document.createElement('div');
  bar.className = 'ai-perm-buttons';
  card.append(h, pre, bar);
  aiMessages.scrollTop = aiMessages.scrollHeight;
  toast('Claude 가 허락을 기다립니다 (AI 도우미)');

  return new Promise((resolve) => {
    const done = (allow: boolean, label: string) => {
      aiPendingPermissions.delete(done);
      bar.replaceChildren(Object.assign(document.createElement('span'), { className: allow ? 'ok' : 'no', textContent: label }));
      card.classList.add('answered');
      resolve(answer(allow));
      // 답한 카드는 잠깐 보여 준 뒤 치운다 (무엇을 했는지는 답 안의 도구 줄에 남는다)
      setTimeout(() => card.remove(), 900);
    };
    aiPendingPermissions.add(done);
    const btn = (text: string, cls: string, fn: () => void) => {
      const b = document.createElement('button');
      b.textContent = text;
      b.className = cls;
      b.onclick = fn;
      bar.appendChild(b);
      return b;
    };
    btn('허용', 'primary', () => done(true, '✔ 허용함')).focus();
    btn('이 대화에서 항상 허용', '', () => {
      aiAllowedTools.add(tool);
      done(true, `✔ 이 대화에서 '${tool}' 항상 허용`);
    });
    btn('거부', '', () => done(false, '✖ 거부함'));
  });
}

ipc.onAiDone((_id, r) => {
  // 작업이 끝나면(중지 포함) 아직 대답 안 한 카드는 거부로 닫는다
  for (const done of [...aiPendingPermissions]) done(false, '✖ 작업이 끝나 취소됨');
  if (r.usedTools) {
    // 파일이 바뀌었을 수 있으니 탐색기와 열린 탭을 맞춘다 (폴더 감시가 놓친 경우 대비)
    refreshTree();
    reloadChangedTabs();
  }
});

el('ai-new').addEventListener('click', () => aiAllowedTools.clear());
settingsChanged.event((key) => {
  if (key === 'aiAgent') {
    aiAllowedTools.clear();
    updateAiContext();
    renderAiEmpty();
  }
});

// ---------- 에이전트 진행 목록 (mini-code MCP 의 set_progress) ----------

const aiProgress = el('ai-progress');

function aiRenderProgress(items: { content: string; status: string }[]) {
  aiProgress.replaceChildren();
  aiProgress.hidden = !items.length;
  if (!items.length) return;
  const done = items.filter((i) => i.status === 'completed').length;
  const head = document.createElement('div');
  head.className = 'ai-prog-head';
  head.textContent = `진행 ${done}/${items.length}`;
  const bar = document.createElement('div');
  bar.className = 'ai-prog-bar';
  bar.appendChild(Object.assign(document.createElement('span'), {})).style.width = `${(done / items.length) * 100}%`;
  aiProgress.append(head, bar);
  for (const it of items) {
    const row = document.createElement('div');
    row.className = `ai-prog-item ${it.status}`;
    const mark = document.createElement('span');
    mark.className = 'ai-prog-mark';
    mark.textContent = it.status === 'completed' ? '✓' : it.status === 'in_progress' ? '▶' : '○';
    const text = document.createElement('span');
    text.textContent = it.content;
    row.append(mark, text);
    aiProgress.appendChild(row);
  }
  aiProgress.title = '클릭: 접기/펼치기';
}
aiProgress.addEventListener('click', () => aiProgress.classList.toggle('collapsed'));

/** MCP 도구 set_progress (mcp.ts 가 연결): Claude 가 작업 목록을 알려 온다 */
function aiSetProgress(args: any): string {
  // 모델이 모양을 조금 다르게 보내도 받아 준다: items/steps/todos, JSON 문자열, 문자열 배열
  let raw: any = args?.items ?? args?.steps ?? args?.todos ?? args?.tasks;
  if (typeof raw === 'string') {
    try {
      raw = JSON.parse(raw);
    } catch {
      raw = raw.split(/\r?\n/);
    }
  }
  const STATUS = ['pending', 'in_progress', 'completed'];
  const items = (Array.isArray(raw) ? raw : [])
    .map((i: any) => {
      if (typeof i === 'string') {
        const done = /\((완료|done|completed)\)\s*$/i.test(i);
        return { content: i.replace(/\s*\((완료|done|completed)\)\s*$/i, '').trim(), status: done ? 'completed' : 'pending' };
      }
      const st = String(i?.status ?? (i?.done ? 'completed' : 'pending'));
      return { content: String(i?.content ?? i?.title ?? i?.text ?? '').trim(), status: STATUS.includes(st) ? st : 'pending' };
    })
    .filter((i: { content: string }) => i.content)
    .map((i: { content: string; status: string }) => ({ content: i.content.slice(0, 200), status: i.status }))
    .slice(0, 30);
  if (!items.length) throw new Error('items 가 비어 있습니다. 형식: {"items":[{"content":"단계 설명","status":"pending|in_progress|completed"}]}');
  // 진행 중 표시가 없으면 첫 미완료 단계를 진행 중으로
  if (!items.some((i: { status: string }) => i.status === 'in_progress')) {
    const next = items.find((i: { status: string }) => i.status === 'pending');
    if (next && items.some((i: { status: string }) => i.status === 'completed')) next.status = 'in_progress';
  }
  aiChat.progress = items;
  aiRenderProgress(items);
  return `진행 목록을 표시했습니다 (${items.filter((i) => i.status === 'completed').length}/${items.length} 완료).`;
}

// ---------- 구독 사용 한도 ----------

const aiUsage = el('ai-usage');
const AI_USAGE_KEY = 'mini-code.aiUsage';

function aiRenderUsage(info: any) {
  if (!info) return;
  const wins = info.unifiedWindows ?? {};
  const names: Record<string, string> = { five_hour: '5시간', seven_day: '주간', seven_day_opus: '주간(Opus)', seven_day_sonnet: '주간(Sonnet)' };
  const parts: string[] = [];
  const tips: string[] = [];
  let max = 0;
  for (const [k, w] of Object.entries<any>(wins)) {
    if (typeof w?.utilization !== 'number') continue;
    const pct = Math.round(w.utilization * 100);
    max = Math.max(max, pct);
    if (k === 'five_hour' || pct >= 50) parts.push(`${names[k] ?? k} ${pct}%`);
    const reset = w.resetsAt ? new Date(w.resetsAt * 1000).toLocaleString() : '';
    tips.push(`${names[k] ?? k}: ${pct}% 사용${reset ? ` (${reset} 에 초기화)` : ''}`);
  }
  if (!parts.length && typeof info.utilization === 'number') parts.push(`${Math.round(info.utilization * 100)}%`);
  if (!parts.length) return;
  aiUsage.hidden = false;
  aiUsage.textContent = `구독 ${parts.join(' · ')}`;
  aiUsage.title = ['Claude 구독 사용량', ...tips, ...(info.status && info.status !== 'allowed' ? [`상태: ${info.status}`] : [])].join('\n');
  aiUsage.classList.toggle('warn', max >= 80);
}
ipc.onAiUsage((info) => {
  localStorage.setItem(AI_USAGE_KEY, JSON.stringify({ info, at: Date.now() }));
  aiRenderUsage(info);
});
try {
  // 지난번에 받은 값 (초기화 시간이 지났으면 보이지 않음)
  const saved = JSON.parse(localStorage.getItem(AI_USAGE_KEY) || 'null');
  const reset = saved?.info?.unifiedWindows?.five_hour?.resetsAt;
  if (saved && (!reset || reset * 1000 > Date.now())) aiRenderUsage(saved.info);
} catch {
  /* 없음 */
}

// ---------- 시작할 때 지난 대화 열기 ----------

el('ai-history-btn').onclick = () => aiToggleHistory();
{
  const last = localStorage.getItem(AI_LAST_CHAT_KEY);
  if (last) aiOpenChat(last).catch(() => {});
}

// ---------- 대화창 없이 한 번만 묻기 (커밋 메시지 만들기 등) ----------

const aiOneShots = new Map<number, { text: string; done: (r: any, text: string) => void }>();

/** 대화 기록에 남기지 않고 한 번만 물어서 답 글만 받는다 */
function aiOneShot(prompt: string, system: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const id = aiNextId++;
    aiOneShots.set(id, {
      text: '',
      done: (r, text) => (r.error ? reject(new Error(r.error)) : r.aborted ? reject(new Error('중지했습니다.')) : resolve(text.trim())),
    });
    if (aiUsesCli()) {
      ipc.aiChatCli({ id, model: settings.aiModel, effort: 'low', system, prompt, cwd: rootFolder, mode: 'chat' });
    } else {
      ipc.aiChat({ id, model: settings.aiModel, effort: 'low', system, messages: [{ role: 'user', content: prompt }] });
    }
  });
}

ipc.onAiDelta((id, delta) => {
  const s = aiOneShots.get(id);
  if (s) s.text += delta;
});
ipc.onAiDone((id, r) => {
  const s = aiOneShots.get(id);
  if (!s) return;
  aiOneShots.delete(id);
  s.done(r, s.text);
});

/** 지금 파일 내용을 붙이지 않고 AI 채팅에 질문 */
function aiAskPlain(question: string) {
  showAi();
  if (aiCurrent) return toast('이전 답을 받는 중입니다.');
  aiInclude.checked = false;
  updateAiContext();
  aiAsk(question);
}
