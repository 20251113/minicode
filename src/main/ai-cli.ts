// AI 도우미를 Claude Code(구독)로 돌리기: 설치된 `claude` 를 -p(비대화) 모드로 실행한다.
//
// - 결제는 Claude Code 에 로그인한 Pro/Max 구독으로 된다 (API 키 불필요).
// - 질문은 stdin 으로 넘기고(긴 파일도 안전), 답은 stream-json 으로 받아 조각마다 렌더러에 보낸다.
// - 이어지는 대화는 --resume <세션 id> 로 앞 대화를 이어 간다.
// - 채팅 전용이라 Claude Code 의 도구(파일 수정, 명령 실행)와 MCP 서버는 모두 끈다.

import { spawn, ChildProcess, execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface CliChatRequest {
  id: number;
  model: string;
  effort: string;
  system: string;
  prompt: string;
  sessionId?: string;
  cwd?: string | null;
  /** chat: 대답만, agent: 파일 읽기/수정, 명령 실행까지 (권한은 Mini Code 가 묻는다) */
  mode?: 'chat' | 'agent';
  /** agent 일 때: default = 수정·명령마다 묻기, acceptEdits = 파일 수정은 자동 */
  permission?: 'default' | 'acceptEdits';
}

type AgentEndpoint = () => Promise<{ url: string; token: string } | null>;

const AGENT_PROMPT = [
  "You are running inside Mini Code, a desktop code editor, as its built-in AI assistant. The user talks to you from the editor's chat panel; reply in the language the user writes in (usually Korean).",
  'The working directory is the folder open in the editor. Files you create or edit on disk show up in the editor automatically.',
  'The mini-code MCP tools show what the user is looking at: get_editor_state (open file, selection, unsaved changes), get_diagnostics (errors in the Problems panel), open_file (show a file/line to the user). When the user says "this file" or "the selection", call get_editor_state first.',
  "If a file has unsaved changes in the editor, use mini-code replace_text for that file instead of writing it on disk, so the user's edits are not lost.",
  'For any task with three or more steps, call mini-code set_progress with the full step list first and update it as each step starts and finishes; the user watches this checklist.',
  'Keep the final message short: say what you did and what the user should check.',
].join('\n');

const short = (s: unknown, n = 120) => {
  const one = String(s ?? '').split(/\r?\n/)[0];
  return (one.length > n ? one.slice(0, n) + '…' : one).replace(/`/g, "'");
};

const MINI_TOOL_LABEL: Record<string, string> = {
  get_editor_state: '편집기 상태 보기',
  get_file_content: '파일 내용 보기',
  list_files: '파일 목록 보기',
  get_diagnostics: '문제 목록 보기',
  open_file: '파일 열기',
  replace_text: '편집기에서 고치기',
};

/** 도구 사용을 채팅에 보여 줄 한 줄 (마크다운 인용) */
function describeTool(name: string, input: any, cwd: string): string {
  const rel = (p: unknown) => {
    const s = String(p ?? '');
    const r = path.relative(cwd, s);
    return short(r && !r.startsWith('..') && !path.isAbsolute(r) ? r : s);
  };
  const code = (s: string) => '`' + s + '`';
  let line: string;
  switch (name) {
    case 'Read':
      line = `📖 읽기 ${code(rel(input.file_path))}`;
      break;
    case 'Edit':
    case 'MultiEdit':
      line = `✏️ 수정 ${code(rel(input.file_path))}`;
      break;
    case 'Write':
      line = `📝 파일 쓰기 ${code(rel(input.file_path))}`;
      break;
    case 'NotebookEdit':
      line = `✏️ 노트북 수정 ${code(rel(input.notebook_path))}`;
      break;
    case 'Bash':
    case 'PowerShell':
      line = `▶ 실행 ${code(short(input.command))}`;
      break;
    case 'Glob':
      line = `🔍 파일 찾기 ${code(short(input.pattern))}`;
      break;
    case 'Grep':
      line = `🔍 검색 ${code(short(input.pattern))}`;
      break;
    case 'WebFetch':
      line = `🌐 웹 페이지 ${code(short(input.url))}`;
      break;
    case 'WebSearch':
      line = `🌐 웹 검색 ${code(short(input.query))}`;
      break;
    case 'TodoWrite':
      line = '📋 할 일 목록 정리';
      break;
    case 'Task':
    case 'Agent':
      line = `🤖 하위 작업: ${short(input.description)}`;
      break;
    default:
      if (name.startsWith('mcp__mini-code__')) {
        const t = name.slice('mcp__mini-code__'.length);
        line = `🧩 ${MINI_TOOL_LABEL[t] ?? t}${input.path ? ' ' + code(rel(input.path)) : ''}`;
      } else line = `🔧 ${short(name, 60)}`;
  }
  return `> ${line}\n\n`;
}

type Send = (ch: string, ...args: unknown[]) => void;

/** claude.exe 위치 찾기 (Mini Code 를 켠 뒤에 설치했으면 PATH 에 아직 없을 수 있어 직접 찾는다) */
export function findClaude(): string | null {
  const dirs = [path.join(os.homedir(), '.local', 'bin')];
  const pathVars = [process.env.PATH ?? ''];
  if (process.platform === 'win32') {
    // 레지스트리의 최신 사용자 PATH 도 본다 (실행 중에 바뀌었을 수 있음)
    try {
      const out = execFileSync('reg', ['query', 'HKCU\\Environment', '/v', 'Path'], { encoding: 'utf8', windowsHide: true });
      const m = out.match(/REG_(?:EXPAND_)?SZ\s+(.*)/);
      if (m) pathVars.push(m[1].replace(/%([^%]+)%/g, (_, v) => process.env[v] ?? ''));
    } catch {
      /* 없으면 넘어간다 */
    }
  }
  for (const p of pathVars) dirs.push(...p.split(path.delimiter).filter(Boolean));
  const names = process.platform === 'win32' ? ['claude.exe'] : ['claude'];
  for (const d of dirs) {
    for (const n of names) {
      const f = path.join(d, n);
      try {
        if (fs.statSync(f).isFile()) return f;
      } catch {
        /* 없음 */
      }
    }
  }
  return null;
}

const NOT_INSTALLED =
  'Claude Code 를 찾을 수 없습니다. 터미널에서 설치하세요:  irm https://claude.ai/install.ps1 | iex  (설치 후 터미널에서 claude 를 한 번 실행해 로그인)';

function describeCliError(text: string): string {
  if (/not logged in|\/login|invalid api key|authentication/i.test(text)) {
    return 'Claude Code 에 로그인되어 있지 않습니다. 터미널(Ctrl+`)에서 claude 를 실행해 로그인하세요.';
  }
  if (/usage limit|rate limit|limit reached/i.test(text)) return `구독 사용량 한도에 도달했습니다. ${text}`;
  return text;
}

export function createCliChat(send: Send, agentEndpoint: AgentEndpoint) {
  const running = new Map<number, () => void>();

  async function chat(req: CliChatRequest) {
    const exe = findClaude();
    if (!exe) return send('ai:done', req.id, { error: NOT_INSTALLED });
    const agent = req.mode === 'agent';

    const args = [
      '-p',
      '--output-format', 'stream-json',
      '--verbose',
      '--include-partial-messages',
      '--model', req.model,
      '--effort', req.effort,
      '--strict-mcp-config', // 사용자가 따로 등록한 MCP 서버는 불러오지 않음 (빨리 시작)
      '--disable-slash-commands',
    ];
    if (agent) {
      const ep = await agentEndpoint();
      if (!ep) return send('ai:done', req.id, { error: 'Mini Code 내부 연결(MCP)을 열지 못했습니다.' });
      const mcpConfig = { mcpServers: { 'mini-code': { type: 'http', url: ep.url, headers: { Authorization: `Bearer ${ep.token}` } } } };
      args.push(
        '--append-system-prompt', AGENT_PROMPT,
        '--mcp-config', JSON.stringify(mcpConfig),
        // 허락이 필요한 도구는 Mini Code 채팅창에서 사용자에게 묻는다
        '--permission-prompt-tool', 'mcp__mini-code__permission_prompt',
        '--permission-mode', req.permission === 'acceptEdits' ? 'acceptEdits' : 'default',
        // 편집기를 보기만 하는 도구는 묻지 않는다 (편집기 안 고치기는 '수정 자동'일 때만)
        '--allowedTools',
        [
          'get_editor_state', 'get_file_content', 'list_files', 'get_diagnostics', 'open_file', 'set_progress',
          ...(req.permission === 'acceptEdits' ? ['replace_text'] : []),
        ].map((t) => `mcp__mini-code__${t}`).join(','),
      );
    } else {
      args.push('--system-prompt', req.system, '--tools', ''); // 대답만: 도구 없음
    }
    if (req.sessionId) args.push('--resume', req.sessionId);

    let cwd = os.homedir();
    if (req.cwd) {
      try {
        if (fs.statSync(req.cwd).isDirectory()) cwd = req.cwd;
      } catch {
        /* 기본 폴더 */
      }
    }

    let child: ChildProcess;
    try {
      child = spawn(exe, args, { cwd, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
    } catch (err) {
      return send('ai:done', req.id, { error: (err as Error).message });
    }
    let aborted = false;
    running.set(req.id, () => {
      aborted = true;
      child.kill();
    });
    let finished = false;
    let sessionId = req.sessionId;
    let streamed = '';
    let fullText = '';
    let model = req.model;
    let stopReason: string | undefined;
    let stderr = '';
    let buf = '';
    let usedTools = false;
    const emit = (t: string) => {
      streamed += t;
      send('ai:delta', req.id, t);
    };
    /** 도구 줄이나 새 문단 앞에서 빈 줄로 나눈다 */
    const breakPara = () => {
      if (streamed && !streamed.endsWith('\n\n')) emit(streamed.endsWith('\n') ? '\n' : '\n\n');
    };

    const finish = (r: Record<string, unknown>) => {
      if (finished) return;
      finished = true;
      running.delete(req.id);
      send('ai:done', req.id, { sessionId, ...r });
    };

    const onLine = (line: string) => {
      let m: any;
      try {
        m = JSON.parse(line);
      } catch {
        return;
      }
      if (m.session_id) sessionId = m.session_id;
      if (m.type === 'rate_limit_event' && m.rate_limit_info) send('ai:usage', m.rate_limit_info);
      if (m.type === 'system' && m.subtype === 'init' && m.model) model = m.model;
      else if (m.type === 'stream_event') {
        const ev = m.event;
        if (ev?.type === 'content_block_delta' && ev.delta?.type === 'text_delta' && !m.parent_tool_use_id) {
          emit(ev.delta.text);
        } else if (ev?.type === 'content_block_start' && ev.content_block?.type === 'text' && !m.parent_tool_use_id) {
          breakPara();
        } else if (ev?.type === 'message_delta' && ev.delta?.stop_reason) stopReason = ev.delta.stop_reason;
      } else if (m.type === 'assistant' && !m.parent_tool_use_id) {
        for (const b of m.message?.content ?? []) {
          if (b.type === 'text') fullText = b.text;
          else if (b.type === 'tool_use') {
            usedTools = true;
            if (b.name === 'mcp__mini-code__set_progress') continue; // 체크리스트로 따로 보여 준다
            breakPara();
            emit(describeTool(b.name, b.input ?? {}, cwd));
          }
        }
        if (m.message?.model) model = m.message.model;
      } else if (m.type === 'user' && !m.parent_tool_use_id && Array.isArray(m.message?.content)) {
        // 실패하거나 거부된 도구는 한 줄로 알린다
        for (const b of m.message.content) {
          if (b.type === 'tool_result' && b.is_error) {
            const t = Array.isArray(b.content) ? b.content.map((c: any) => c.text ?? '').join(' ') : String(b.content ?? '');
            breakPara();
            emit(`> ⚠️ ${short(t, 160)}\n\n`);
          }
        }
      } else if (m.type === 'result') {
        if (m.is_error) {
          finish({ error: describeCliError(String(m.result ?? (m.errors ?? []).join('\n') ?? '알 수 없는 오류')) });
        } else {
          const u = m.usage ?? {};
          // 받은 조각이 없었으면(드문 경우) 최종 글을 한 번에 보낸다
          const text = typeof m.result === 'string' ? m.result : fullText;
          if (!streamed && text) emit(text);
          finish({
            usedTools,
            stopReason: m.stop_reason ?? stopReason,
            model,
            usage: {
              input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0),
              output: u.output_tokens ?? 0,
              cacheRead: u.cache_read_input_tokens ?? 0,
            },
          });
        }
      }
    };

    child.stdout!.setEncoding('utf8');
    child.stdout!.on('data', (d: string) => {
      buf += d;
      let i: number;
      while ((i = buf.indexOf('\n')) >= 0) {
        const line = buf.slice(0, i).trim();
        buf = buf.slice(i + 1);
        if (line) onLine(line);
      }
    });
    child.stderr!.setEncoding('utf8');
    child.stderr!.on('data', (d: string) => {
      stderr += d;
      if (stderr.length > 20000) stderr = stderr.slice(-20000);
    });
    child.on('error', (err) => finish({ error: (err as NodeJS.ErrnoException).code === 'ENOENT' ? NOT_INSTALLED : err.message }));
    child.on('close', (code) => {
      if (buf.trim()) onLine(buf.trim());
      if (aborted) return finish({ aborted: true });
      finish({ error: describeCliError(stderr.trim() || `Claude Code 가 답 없이 끝났습니다 (코드 ${code}).`) });
    });

    child.stdin!.on('error', () => {
      /* 프로세스가 먼저 끝난 경우: close 에서 처리 */
    });
    child.stdin!.end(req.prompt, 'utf8');
  }

  return {
    chat(req: CliChatRequest) {
      chat(req).catch((err) => send('ai:done', req.id, { error: (err as Error).message }));
    },
    /** 이 id 가 Claude Code 로 돌고 있으면 멈추고 true */
    cancel(id: number) {
      const stop = running.get(id);
      stop?.();
      return !!stop;
    },
    has: () => findClaude() !== null,
  };
}
