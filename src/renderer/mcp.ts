// MCP 도구 처리 (렌더러 쪽): Claude Code / Claude Desktop 이 부른 도구를 실제 편집기에서 실행한다.
// 서버(HTTP, 토큰 확인)는 main/mcp.ts. 파일은 열린 폴더 안이거나 이미 열린 탭만 다룬다.

const statusMcp = el('status-mcp');

/** 'a/../b' 같은 경로를 정리 (.. 로 폴더 밖으로 나가는 것도 여기서 계산) */
function normalizePath(p: string): string {
  const parts = p.replace(/\//g, '\\').split('\\');
  const out: string[] = [];
  for (const part of parts) {
    if (part === '.' || (part === '' && out.length > 0)) continue;
    if (part === '..') out.length > 1 && out.pop();
    else out.push(part);
  }
  return out.join('\\');
}

/** 도구 인자의 경로 → 절대 경로 (허용되지 않으면 오류) */
function mcpResolve(p: unknown, allowDefault = true): string {
  if (p === undefined || p === null || p === '') {
    const t = activeTab();
    if (allowDefault && t?.path) return t.path;
    throw new Error('path 가 필요합니다 (열린 파일이 없습니다).');
  }
  if (typeof p !== 'string') throw new Error('path 는 문자열이어야 합니다.');
  const isAbs = /^[a-zA-Z]:[\\/]/.test(p) || p.startsWith('\\\\');
  if (!isAbs && !rootFolder) throw new Error('Mini Code 에 열린 폴더가 없어서 상대 경로를 쓸 수 없습니다. 절대 경로를 주세요.');
  const abs = normalizePath(isAbs ? p : `${rootFolder}\\${p}`);
  const allowed = (rootFolder && isInside(abs, rootFolder)) || tabs.some((t) => t.path && samePath(t.path, abs));
  if (!allowed) throw new Error(`열린 폴더(${rootFolder ?? '없음'}) 밖의 파일은 다룰 수 없습니다: ${abs}`);
  return abs;
}

const relPath = (p: string) => (rootFolder && isInside(p, rootFolder) ? p.slice(rootFolder.replace(/[\\/]+$/, '').length + 1) || p : p);

function tabModelFor(path: string) {
  return tabs.find((t) => t.path && samePath(t.path, path) && t.kind !== 'image')?.model ?? null;
}

async function textOf(path: string): Promise<{ text: string; unsaved: boolean }> {
  const t = tabs.find((x) => x.path && samePath(x.path, path) && x.kind !== 'image');
  if (t) return { text: t.model.getValue(monaco.editor.EndOfLinePreference.LF), unsaved: isDirty(t) };
  if (isImagePath(path)) throw new Error('그림 파일은 글자로 읽을 수 없습니다.');
  return { text: (await ipc.readFile(path)).replace(/\r\n/g, '\n'), unsaved: false };
}

const SEVERITY: Record<number, string> = { 8: 'error', 4: 'warning', 2: 'info', 1: 'hint' };

const MCP_TOOLS: Record<string, (args: any) => Promise<string> | string> = {
  get_editor_state() {
    const t = activeTab();
    const sel = t && t.kind !== 'image' ? editor.getSelection() : null;
    const state = {
      folder: rootFolder,
      activeFile: t
        ? {
            path: t.path,
            name: t.name,
            language: t.kind === 'image' ? 'image' : t.model.getLanguageId(),
            unsaved: isDirty(t),
            cursor: sel ? { line: sel.positionLineNumber, column: sel.positionColumn } : null,
          }
        : null,
      selection:
        sel && t && !sel.isEmpty()
          ? {
              startLine: sel.startLineNumber,
              startColumn: sel.startColumn,
              endLine: sel.endLineNumber,
              endColumn: sel.endColumn,
              text: t.model.getValueInRange(sel, monaco.editor.EndOfLinePreference.LF),
            }
          : null,
      openTabs: tabs.map((o) => ({
        path: o.path ?? o.name,
        unsaved: isDirty(o),
        active: o.id === activeId,
        group: o.group === 0 ? 'left' : 'right',
      })),
    };
    return JSON.stringify(state, null, 2);
  },

  async get_file_content(a) {
    const path = mcpResolve(a.path);
    const { text, unsaved } = await textOf(path);
    const lines = text.split('\n');
    const LIMIT = 2000;
    const start = Math.max(1, Number(a.start_line) || 1);
    let end = Math.min(lines.length, Number(a.end_line) || lines.length);
    let note = '';
    if (!a.end_line && end - start + 1 > LIMIT) {
      end = start + LIMIT - 1;
      note = `\n(${start}–${end}줄만 보냈습니다. 전체 ${lines.length}줄. start_line/end_line 으로 나머지를 읽으세요.)`;
    }
    const w = String(end).length;
    const body = lines
      .slice(start - 1, end)
      .map((l, i) => `${String(start + i).padStart(w)}\t${l}`)
      .join('\n');
    return `${relPath(path)}${unsaved ? ' (저장 안 한 변경 포함)' : ''} — ${lines.length}줄\n${body}${note}`;
  },

  async list_files(a) {
    if (!rootFolder) throw new Error('Mini Code 에 열린 폴더가 없습니다.');
    const all = await ipc.listFiles(rootFolder);
    const f = typeof a.filter === 'string' ? a.filter.toLowerCase().replace(/\//g, '\\') : '';
    const list = f ? all.filter((p) => p.toLowerCase().includes(f)) : all;
    const shown = list.slice(0, 3000);
    return `${rootFolder}\n${shown.join('\n')}${list.length > shown.length ? `\n(${list.length}개 중 ${shown.length}개만 표시 — filter 로 좁히세요)` : ''}`;
  },

  get_diagnostics(a) {
    const only = a.path ? mcpResolve(a.path, false) : null;
    const markers = monaco.editor
      .getModelMarkers({})
      .filter((m) => m.resource.scheme === 'file' && (!only || samePath(m.resource.fsPath, only)))
      .sort((x, y) => y.severity - x.severity);
    if (!markers.length) return only ? `${relPath(only)}: 문제 없음` : '문제 없음';
    return markers
      .slice(0, 500)
      .map((m) => `${relPath(m.resource.fsPath)}:${m.startLineNumber}:${m.startColumn} ${SEVERITY[m.severity] ?? ''} ${m.message}${m.source ? ` [${m.source}]` : ''}`)
      .join('\n');
  },

  async open_file(a) {
    const path = mcpResolve(a.path, false);
    if ((await ipc.isDir(path)) !== false) throw new Error(`파일이 없습니다: ${path}`);
    await openPath(path);
    const line = Number(a.line) || 0;
    if (line && activeTab()?.kind !== 'image') {
      const m = editor.getModel()!;
      const l1 = Math.min(line, m.getLineCount());
      const l2 = Math.min(Math.max(l1, Number(a.end_line) || l1), m.getLineCount());
      editor.setSelection(a.end_line ? new monaco.Range(l1, 1, l2, m.getLineMaxColumn(l2)) : new monaco.Range(l1, 1, l1, 1));
      editor.revealRangeInCenterIfOutsideViewport(new monaco.Range(l1, 1, l2, 1));
    }
    return `열었습니다: ${relPath(path)}${line ? ` (${line}${a.end_line ? `–${a.end_line}` : ''}줄)` : ''}`;
  },

  async replace_text(a) {
    const path = mcpResolve(a.path, false);
    if (typeof a.old_text !== 'string' || typeof a.new_text !== 'string') throw new Error('old_text 와 new_text 는 문자열이어야 합니다.');
    if (isImagePath(path)) throw new Error('그림 파일은 고칠 수 없습니다.');
    if (!tabModelFor(path)) {
      if ((await ipc.isDir(path)) !== false) throw new Error(`파일이 없습니다: ${path}`);
      await openPath(path, false);
    }
    const model = tabModelFor(path);
    if (!model) throw new Error(`파일을 열 수 없습니다: ${path}`);
    const oldText = a.old_text.replace(/\r\n/g, '\n');
    let range: monaco.Range;
    if (!oldText) {
      if (model.getValueLength() > 0) throw new Error('old_text 가 비어 있습니다. 바꿀 부분을 정확히 적어 주세요 (빈 old_text 는 빈 파일에만 쓸 수 있습니다).');
      range = model.getFullModelRange();
    } else {
      const found = model.findMatches(oldText, false, false, true, null, false, 3);
      if (found.length === 0) throw new Error('old_text 를 파일에서 찾지 못했습니다. get_file_content 로 현재 내용을 다시 확인하세요 (저장 안 한 변경이 있을 수 있음).');
      if (found.length > 1) throw new Error(`old_text 가 ${found.length}군데 이상 있습니다. 앞뒤 줄을 더 넣어 한 군데만 맞게 해 주세요.`);
      range = found[0].range;
    }
    // 사용자에게 보여 주고, Ctrl+Z 로 되돌릴 수 있게 편집
    const tab = tabs.find((t) => t.model === model && t.group === activeGroup) ?? tabs.find((t) => t.model === model)!;
    activate(tab.id, false);
    const newText = a.new_text.replace(/\r\n/g, '\n');
    model.pushStackElement();
    model.pushEditOperations([], [{ range, text: newText, forceMoveMarkers: true }], () => null);
    model.pushStackElement();
    const lines = newText.split('\n');
    const endLine = range.startLineNumber + lines.length - 1;
    const endCol = lines.length === 1 ? range.startColumn + lines[0].length : lines[lines.length - 1].length + 1;
    const changed = new monaco.Range(range.startLineNumber, range.startColumn, endLine, endCol);
    editor.setSelection(changed);
    editor.revealRangeInCenterIfOutsideViewport(changed);
    toast(`Claude 가 '${baseName(path)}' 을(를) 고쳤습니다 (${range.startLineNumber}줄). 확인 후 저장하세요. Ctrl+Z 로 되돌리기`);
    return `고쳤습니다: ${relPath(path)} ${range.startLineNumber}–${endLine}줄. 아직 저장하지 않았습니다 (사용자가 확인 후 저장).`;
  },
};

ipc.onMcpCall(async (id, tool, args) => {
  flashMcp();
  try {
    const fn = MCP_TOOLS[tool];
    if (!fn) throw new Error(`알 수 없는 도구: ${tool}`);
    ipc.mcpReply(id, true, await fn(args ?? {}));
  } catch (err) {
    ipc.mcpReply(id, false, err instanceof Error ? err.message : String(err));
  }
});

// ---------- 상태 표시줄 / 설정 ----------

let mcpState: McpInfo | null = null;
let mcpFlash: number | undefined;

function flashMcp() {
  statusMcp.classList.add('active');
  clearTimeout(mcpFlash);
  mcpFlash = window.setTimeout(() => statusMcp.classList.remove('active'), 1200);
  statusMcp.title = `Claude 연결됨 (MCP) — 마지막 요청 ${new Date().toLocaleTimeString()}\n클릭: 설정`;
}
ipc.onMcpActivity(() => flashMcp());

function renderMcpStatus() {
  const s = mcpState;
  statusMcp.hidden = !settings.mcpEnabled;
  statusMcp.textContent = s?.running ? '⚡ MCP' : '⚠ MCP';
  statusMcp.classList.toggle('error', !!settings.mcpEnabled && !s?.running);
  if (!s?.running) statusMcp.title = s?.error ? `MCP 서버 오류: ${s.error}` : 'MCP 서버 꺼짐';
  else if (!statusMcp.title.startsWith('Claude')) statusMcp.title = `MCP 서버 실행 중: ${s.url}\n클릭: 설정`;
}

async function applyMcpSettings() {
  mcpState = await ipc.mcpConfigure(settings.mcpEnabled, settings.mcpPort);
  renderMcpStatus();
  if (settings.mcpEnabled && !mcpState.running) toast(`MCP 서버를 시작하지 못했습니다: ${mcpState.error}`, 'error', 6000);
  return mcpState;
}
statusMcp.onclick = () => openSettingsAt('MCP');

/** 설정 화면의 MCP 연결 행 */
function mcpConnectRow() {
  const row = settingRow(
    'Claude 에 연결하기',
    'Claude Code: 아래 명령을 터미널에서 한 번 실행하세요. Claude Desktop: 설정 → 개발자 → 설정 편집에서 claude_desktop_config.json 에 붙여넣으세요. 토큰이 들어 있으니 다른 사람과 공유하지 마세요.',
  );
  const ctl = row.querySelector('.st-control')!;
  const status = document.createElement('div');
  status.className = 'st-desc st-key-status';
  const mk = (label: string, fn: () => void) => {
    const b = document.createElement('button');
    b.className = 'st-btn';
    b.textContent = label;
    b.onclick = fn;
    ctl.appendChild(b);
    return b;
  };
  const copy = async (text: string, what: string) => {
    if (!text) return toast('먼저 위에서 MCP 서버를 켜세요.', 'error');
    await ipc.clipboardWrite(text);
    toast(`${what} 복사했습니다.`);
  };
  const b1 = mk('Claude Code 명령 복사', () => copy(mcpState?.claudeCode ?? '', 'Claude Code 등록 명령을'));
  const b2 = mk('Claude Desktop 설정 복사', () => copy(mcpState?.claudeDesktop ?? '', 'Claude Desktop 설정을'));
  const b3 = mk('토큰 새로 만들기', async () => {
    if (!confirm('토큰을 새로 만들면 이미 연결한 Claude Code / Claude Desktop 은 다시 등록해야 합니다. 계속할까요?')) return;
    mcpState = await ipc.mcpNewToken();
    toast('토큰을 새로 만들었습니다. 연결 명령/설정을 다시 복사해 등록하세요.');
  });
  b3.title = '연결 정보가 새어 나갔을 때 사용';
  const refresh = async () => {
    mcpState = await ipc.mcpInfo();
    const on = settings.mcpEnabled && mcpState.running;
    status.textContent = on
      ? `✓ 실행 중: ${mcpState.url}`
      : settings.mcpEnabled
        ? `⚠ ${mcpState.error || '시작하지 못했습니다.'}`
        : 'MCP 서버가 꺼져 있습니다. 위의 "MCP 서버 켜기"를 켜세요.';
    [b1, b2, b3].forEach((b) => (b.disabled = !on));
  };
  row.appendChild(status);
  refresh();
  mcpRowRefresh = refresh;
  return row;
}
let mcpRowRefresh: (() => void) | null = null;

// 설정이 바뀌면 서버를 켜고/끄고 연결 행을 갱신
settingsChanged.event(async (key) => {
  if (key === 'mcpEnabled' || key === 'mcpPort') {
    await applyMcpSettings();
    mcpRowRefresh?.();
  }
});

applyMcpSettings();

// AI 도우미(에이전트 모드) 전용: Claude Code 의 권한 확인 → 채팅창 카드 (ai.ts)
MCP_TOOLS.permission_prompt = (args) => aiPermissionPrompt(args);
MCP_TOOLS.set_progress = (args) => aiSetProgress(args);
