// Claude Desktop 용 다리: stdio(MCP) <-> Mini Code 의 HTTP MCP 서버
// Claude Desktop 이 Mini Code 실행 파일을 node 처럼 실행한다 (ELECTRON_RUN_AS_NODE=1).
// 한 줄에 JSON-RPC 메시지 하나를 받아 HTTP 로 전달하고, 응답을 한 줄로 돌려준다.

import * as readline from 'readline';

const url = process.env.MINI_CODE_MCP_URL ?? 'http://127.0.0.1:39213/mcp';
const token = process.env.MINI_CODE_MCP_TOKEN ?? '';

const write = (msg: unknown) => process.stdout.write(JSON.stringify(msg) + '\n');

async function forward(line: string) {
  let msg: any;
  try {
    msg = JSON.parse(line);
  } catch {
    return write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
  }
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', Authorization: `Bearer ${token}` },
      body: line,
    });
    if (res.status === 202) return; // 알림: 답 없음
    const text = await res.text();
    if (!res.ok) throw new Error(res.status === 401 ? '토큰이 맞지 않습니다. Mini Code 설정에서 Claude Desktop 설정을 다시 복사하세요.' : `HTTP ${res.status} ${text}`);
    process.stdout.write(text.trim() + '\n');
  } catch (err) {
    if (msg && msg.id !== undefined && msg.id !== null) {
      const reason = (err as Error).message.includes('fetch failed')
        ? 'Mini Code 가 실행 중이 아니거나 설정에서 MCP 서버가 꺼져 있습니다.'
        : (err as Error).message;
      write({ jsonrpc: '2.0', id: msg.id, error: { code: -32000, message: reason } });
    }
  }
}

const rl = readline.createInterface({ input: process.stdin });
rl.on('line', (line) => {
  if (line.trim()) forward(line);
});
