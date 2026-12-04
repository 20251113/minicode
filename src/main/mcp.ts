// MCP 서버: Claude Code / Claude Desktop 이 Mini Code 의 편집기 상태를 보고 다룰 수 있게 한다.
//
// - Streamable HTTP 방식 (POST /mcp, JSON-RPC). 응답은 SSE 대신 JSON 하나로 돌려준다.
// - 127.0.0.1 에서만 듣고, 토큰(Authorization: Bearer ...)이 맞아야 하며,
//   브라우저에서 온 요청(Origin 헤더)과 다른 Host 이름은 거절한다 (웹 페이지/DNS 리바인딩 차단).
// - 실제 도구 처리는 렌더러(편집기)가 한다: main 은 요청을 넘기고 결과를 받아 돌려준다.

import { app, BrowserWindow, IpcMain } from 'electron';
import * as http from 'http';
import * as path from 'path';
import * as crypto from 'crypto';
import { promises as fs } from 'fs';

const SERVER_NAME = 'mini-code';
const PROTOCOL_VERSIONS = ['2025-06-18', '2025-03-26', '2024-11-05'];
const MAX_BODY = 8 * 1024 * 1024;

const INSTRUCTIONS = [
  'Mini Code is the code editor the user is looking at right now.',
  'Use get_editor_state to see which file is open and what the user has selected; when the user says "this file", "this function" or "the selection", that is what they mean.',
  'get_file_content returns the editor buffer, which may contain unsaved changes that are not on disk yet.',
  'replace_text edits the file inside the editor (undoable with Ctrl+Z) without saving it; the user reviews and saves. Use open_file to show the user a location.',
].join(' ');

interface ToolDef {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: Record<string, unknown>;
}

const pathProp = { type: 'string', description: '파일 경로. 열린 폴더 기준 상대 경로 또는 절대 경로.' };

const TOOLS: ToolDef[] = [
  {
    name: 'get_editor_state',
    title: '편집기 상태',
    description:
      'Returns the folder open in Mini Code, the active file (path, language, cursor, whether it has unsaved changes), the current selection with its text, and the list of open tabs.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_file_content',
    title: '파일 내용',
    description:
      'Returns the content of a file as shown in the editor, including unsaved changes. Defaults to the active file. Optional 1-based line range. Lines are prefixed with their line numbers.',
    inputSchema: {
      type: 'object',
      properties: {
        path: pathProp,
        start_line: { type: 'integer', minimum: 1 },
        end_line: { type: 'integer', minimum: 1 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'list_files',
    title: '파일 목록',
    description: 'Lists files in the folder open in Mini Code (relative paths). Optional case-insensitive substring filter.',
    inputSchema: {
      type: 'object',
      properties: { filter: { type: 'string', description: '경로에 포함된 글자 (예: ".py", "src/")' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'get_diagnostics',
    title: '문제 목록',
    description:
      'Returns errors and warnings the editor and language servers report (the Problems panel). Defaults to all open files; pass path for one file.',
    inputSchema: { type: 'object', properties: { path: pathProp }, additionalProperties: false },
    annotations: { readOnlyHint: true },
  },
  {
    name: 'open_file',
    title: '파일 열기',
    description: 'Opens a file in the editor and optionally moves the cursor to a line (and selects up to end_line) so the user sees it.',
    inputSchema: {
      type: 'object',
      properties: {
        path: pathProp,
        line: { type: 'integer', minimum: 1 },
        end_line: { type: 'integer', minimum: 1 },
      },
      required: ['path'],
      additionalProperties: false,
    },
  },
  {
    name: 'replace_text',
    title: '코드 고치기',
    description:
      'Replaces old_text with new_text in a file inside the editor. old_text must match exactly once (include enough surrounding lines to be unique). The change is shown and selected, can be undone with Ctrl+Z, and is NOT saved - the user saves it. Use an empty old_text only for an empty file.',
    inputSchema: {
      type: 'object',
      properties: {
        path: pathProp,
        old_text: { type: 'string' },
        new_text: { type: 'string' },
      },
      required: ['path', 'old_text', 'new_text'],
      additionalProperties: false,
    },
    annotations: { destructiveHint: false },
  },
];

/** Mini Code 의 AI 도우미(에이전트 모드)에만 주는 도구: Claude Code 가 파일 수정/명령 실행 전에 사용자에게 묻는다 */
const PERMISSION_TOOL: ToolDef = {
  name: 'permission_prompt',
  title: '권한 확인',
  description: 'Asks the Mini Code user whether Claude Code may use a tool.',
  inputSchema: {
    type: 'object',
    properties: { tool_name: { type: 'string' }, input: { type: 'object' }, tool_use_id: { type: 'string' } },
    required: ['tool_name', 'input'],
  },
};

/** AI 도우미 전용: 여러 단계 작업의 진행 목록을 채팅창에 체크리스트로 보여 준다 */
const PROGRESS_TOOL: ToolDef = {
  name: 'set_progress',
  title: '진행 목록',
  description:
    'Shows the user a checklist of the steps of the current task in the Mini Code chat panel. Call it with the whole list at the start of any task with 3+ steps, and again (with the whole updated list) whenever a step starts or finishes. Exactly one item should be in_progress while working.',
  inputSchema: {
    type: 'object',
    properties: {
      items: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string', description: "Short step description in the user's language" },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['items'],
  },
};

const configFile = () => path.join(app.getPath('userData'), 'mcp.json');

async function loadToken(regenerate = false): Promise<string> {
  if (!regenerate) {
    try {
      const j = JSON.parse(await fs.readFile(configFile(), 'utf8'));
      if (typeof j.token === 'string' && j.token.length >= 32) return j.token;
    } catch {
      /* 처음이면 새로 만든다 */
    }
  }
  const token = crypto.randomBytes(24).toString('base64url');
  await fs.mkdir(path.dirname(configFile()), { recursive: true });
  await fs.writeFile(configFile(), JSON.stringify({ token }));
  return token;
}

function safeEqual(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && crypto.timingSafeEqual(x, y);
}

export function registerMcp(ipcMain: IpcMain, getWin: () => BrowserWindow | null) {
  let server: http.Server | null = null;
  let port = 0;
  let token = '';
  let lastError = '';
  let nextCall = 1;
  // AI 도우미 전용 서버: 설정의 MCP 서버와 따로, 빈 포트에서 실행 중에만 쓰는 토큰으로 연다
  let agentServer: http.Server | null = null;
  let agentPort = 0;
  const agentToken = crypto.randomBytes(24).toString('base64url');
  const pending = new Map<number, (r: { ok: boolean; text: string }) => void>();

  ipcMain.on('mcp:reply', (_e, id: number, ok: boolean, text: string) => {
    pending.get(id)?.({ ok, text });
    pending.delete(id);
  });

  /** 편집기(렌더러)에게 도구 실행을 맡긴다 */
  function callRenderer(tool: string, args: unknown): Promise<{ ok: boolean; text: string }> {
    const win = getWin();
    if (!win) return Promise.resolve({ ok: false, text: 'Mini Code 창이 열려 있지 않습니다.' });
    const id = nextCall++;
    return new Promise((resolve) => {
      pending.set(id, resolve);
      win.webContents.send('mcp:call', id, tool, args ?? {});
      // 권한 확인은 사용자가 고를 때까지 기다린다
      const wait = tool === PERMISSION_TOOL.name ? 30 * 60_000 : 30000;
      setTimeout(() => {
        if (pending.delete(id)) resolve({ ok: false, text: '편집기가 응답하지 않습니다 (시간 초과).' });
      }, wait);
    });
  }

  async function handleRpc(msg: any, agent: boolean): Promise<unknown | null> {
    const tools = agent ? [...TOOLS, PERMISSION_TOOL, PROGRESS_TOOL] : TOOLS;
    const isRequest = msg && typeof msg === 'object' && 'id' in msg && msg.id !== null;
    const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
    const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code, message } });
    if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return isRequest ? fail(-32600, 'Invalid Request') : null;
    if (!isRequest) return null; // 알림(notifications/initialized 등)은 답하지 않는다

    switch (msg.method) {
      case 'initialize': {
        const asked = msg.params?.protocolVersion;
        return reply({
          protocolVersion: PROTOCOL_VERSIONS.includes(asked) ? asked : PROTOCOL_VERSIONS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: { name: SERVER_NAME, title: 'Mini Code', version: app.getVersion() },
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return reply({});
      case 'tools/list':
        return reply({ tools });
      case 'tools/call': {
        const name = msg.params?.name;
        if (!tools.some((t) => t.name === name)) return fail(-32602, `Unknown tool: ${name}`);
        const r = await callRenderer(name, msg.params?.arguments);
        return reply({ content: [{ type: 'text', text: r.text }], isError: !r.ok });
      }
      default:
        return fail(-32601, `Method not found: ${msg.method}`);
    }
  }

  function onRequest(req: http.IncomingMessage, res: http.ServerResponse) {
    const end = (status: number, body?: unknown, headers: Record<string, string> = {}) => {
      res.writeHead(status, { 'Content-Type': 'application/json', ...headers });
      res.end(body === undefined ? undefined : JSON.stringify(body));
    };
    // 브라우저 요청 거절 (웹 페이지가 로컬 서버를 부르는 것 차단)
    if (req.headers.origin) return end(403, { error: 'Origin not allowed' });
    const agent = !!agentServer && req.socket.localPort === agentPort;
    const p = agent ? agentPort : port;
    const host = (req.headers.host ?? '').toLowerCase();
    if (host !== `127.0.0.1:${p}` && host !== `localhost:${p}`) return end(403, { error: 'Host not allowed' });
    if ((req.url ?? '').split('?')[0] !== '/mcp') return end(404, { error: 'Not found' });
    const auth = req.headers.authorization ?? '';
    if (!safeEqual(auth, `Bearer ${agent ? agentToken : token}`)) return end(401, { error: 'Unauthorized' });
    if (req.method === 'GET') return end(405, undefined, { Allow: 'POST' }); // 서버가 먼저 보내는 알림은 없다
    if (req.method === 'DELETE') return end(200, {});
    if (req.method !== 'POST') return end(405, undefined, { Allow: 'POST' });

    let size = 0;
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY) {
        end(413, { error: 'Too large' });
        req.destroy();
      } else chunks.push(c);
    });
    req.on('end', async () => {
      if (res.writableEnded) return;
      let body: any;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
      } catch {
        return end(400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      }
      const batch = Array.isArray(body);
      const out = (await Promise.all((batch ? body : [body]).map((m: unknown) => handleRpc(m, agent)))).filter((x) => x !== null);
      if (!out.length) return end(202);
      end(200, batch ? out : out[0]);
      getWin()?.webContents.send('mcp:activity');
    });
  }

  async function start(p: number) {
    await stop();
    token = await loadToken();
    port = p;
    lastError = '';
    const s = http.createServer(onRequest);
    await new Promise<void>((resolve) => {
      s.once('error', (err: NodeJS.ErrnoException) => {
        lastError = err.code === 'EADDRINUSE' ? `포트 ${p} 를 다른 프로그램이 쓰고 있습니다.` : err.message;
        resolve();
      });
      s.listen(p, '127.0.0.1', () => {
        server = s;
        resolve();
      });
    });
  }

  async function stop() {
    const s = server;
    server = null;
    if (s) await new Promise<void>((r) => s.close(() => r()));
  }

  function info() {
    const url = `http://127.0.0.1:${port}/mcp`;
    const bridge = path.join(__dirname, 'mcp-bridge.js');
    return {
      running: !!server,
      port,
      url,
      error: lastError,
      claudeCode: server
        ? `claude mcp add --transport http --scope user mini-code ${url} --header "Authorization: Bearer ${token}"`
        : '',
      // Claude Desktop 은 설정 파일에 명령(stdio)으로 등록한다: Mini Code 실행 파일을 node 로 써서 다리 역할을 하게 함
      claudeDesktop: server
        ? JSON.stringify(
            {
              mcpServers: {
                'mini-code': {
                  command: process.execPath,
                  args: [bridge],
                  env: { ELECTRON_RUN_AS_NODE: '1', MINI_CODE_MCP_URL: url, MINI_CODE_MCP_TOKEN: token },
                },
              },
            },
            null,
            2,
          )
        : '',
    };
  }

  ipcMain.handle('mcp:configure', async (_e, enabled: boolean, p: number) => {
    if (enabled) {
      if (!server || port !== p) await start(p);
    } else await stop();
    return info();
  });
  ipcMain.handle('mcp:info', () => info());
  ipcMain.handle('mcp:newToken', async () => {
    token = await loadToken(true);
    return info();
  });

  app.on('before-quit', () => {
    server?.close();
    agentServer?.close();
  });

  return {
    /** AI 도우미(Claude Code 에이전트)가 붙을 주소와 토큰. 처음 부를 때 서버를 연다. */
    async agentEndpoint(): Promise<{ url: string; token: string } | null> {
      if (!agentServer) {
        const s = http.createServer(onRequest);
        const ok = await new Promise<boolean>((resolve) => {
          s.once('error', () => resolve(false));
          s.listen(0, '127.0.0.1', () => resolve(true));
        });
        if (!ok) return null;
        agentServer = s;
        agentPort = (s.address() as { port: number }).port;
      }
      return { url: `http://127.0.0.1:${agentPort}/mcp`, token: agentToken };
    },
  };
}
