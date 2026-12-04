// AI 도우미: Claude API 호출과 API 키 보관 (메인 프로세스에서만 키를 다룬다)
//
// - API 키는 safeStorage(Windows: DPAPI)로 암호화해 사용자 데이터 폴더에 저장한다.
//   렌더러는 키를 저장/삭제만 할 수 있고, 저장된 키를 다시 읽어 갈 수는 없다.
// - 저장된 키가 없으면 SDK 기본 방식(ANTHROPIC_API_KEY 환경 변수, `ant auth login` 프로필)을 쓴다.
// - 응답은 스트리밍으로 받아 조각(ai:delta)마다 렌더러에 보낸다.

import { app, BrowserWindow, IpcMain, safeStorage } from 'electron';
import * as path from 'path';
import { promises as fs } from 'fs';
import Anthropic from '@anthropic-ai/sdk';
import { createCliChat, CliChatRequest, findClaude } from './ai-cli';

const keyFile = () => path.join(app.getPath('userData'), 'ai-key.bin');

async function loadKey(): Promise<string | null> {
  try {
    const buf = await fs.readFile(keyFile());
    const r = await safeStorage.decryptStringAsync(buf);
    // 암호화 키가 바뀌었으면 새 키로 다시 저장해 둔다
    if (r.shouldReEncrypt) await fs.writeFile(keyFile(), await safeStorage.encryptStringAsync(r.result));
    return r.result;
  } catch {
    return null;
  }
}

const hasEnvCredential = () => !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN);

let client: Anthropic | null = null;
async function getClient() {
  if (client) return client;
  const key = await loadKey();
  client = key ? new Anthropic({ apiKey: key }) : new Anthropic();
  return client;
}

export interface AiChatRequest {
  id: number;
  model: string;
  effort: 'low' | 'medium' | 'high';
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
}

/** 오류를 사용자에게 보여 줄 한국어 문장으로 */
function describeError(err: unknown): string {
  if (err instanceof Anthropic.AuthenticationError) return 'API 키가 올바르지 않습니다. 설정(Ctrl+,)의 AI 도우미에서 키를 확인하세요.';
  if (err instanceof Anthropic.PermissionDeniedError) return '이 API 키로는 이 모델을 쓸 권한이 없습니다.';
  if (err instanceof Anthropic.NotFoundError) return '모델을 찾을 수 없습니다. 설정에서 다른 모델을 골라 보세요.';
  if (err instanceof Anthropic.RateLimitError) return '요청이 너무 많습니다. 잠시 후 다시 시도하세요.';
  if (err instanceof Anthropic.BadRequestError) {
    if (/credit balance/i.test(err.message)) {
      return 'API 크레딧이 부족합니다. console.anthropic.com → Settings → Billing 에서 크레딧을 충전하세요. (Claude.ai 구독과는 별도입니다)';
    }
    return `요청이 거부되었습니다: ${err.message}`;
  }
  if (err instanceof Anthropic.InternalServerError) return 'Claude 서버에 문제가 있습니다. 잠시 후 다시 시도하세요.';
  if (err instanceof Anthropic.APIConnectionError) return '인터넷 연결을 확인하세요. (Claude API 에 연결하지 못했습니다)';
  if (err instanceof Anthropic.APIError) return `API 오류 ${err.status ?? ''}: ${err.message}`;
  const msg = err instanceof Error ? err.message : String(err);
  if (/api.?key|credential|auth/i.test(msg)) return 'API 키가 없습니다. 설정(Ctrl+,)의 AI 도우미에서 키를 입력하세요.';
  return msg;
}

export function registerAi(
  ipcMain: IpcMain,
  getWin: () => BrowserWindow | null,
  agentEndpoint: () => Promise<{ url: string; token: string } | null>,
) {
  const running = new Map<number, { abort(): void }>();
  const send = (ch: string, ...args: unknown[]) => getWin()?.webContents.send(ch, ...args);

  // ---------- 대화 기록 (사용자 데이터 폴더/ai-chats/<id>.json) ----------
  const chatDir = () => path.join(app.getPath('userData'), 'ai-chats');
  const chatFile = (id: string) => {
    if (!/^[a-z0-9-]{1,64}$/i.test(id)) throw new Error('잘못된 대화 id');
    return path.join(chatDir(), `${id}.json`);
  };
  const MAX_CHATS = 100;

  ipcMain.handle('aichat:list', async () => {
    let names: string[] = [];
    try {
      names = (await fs.readdir(chatDir())).filter((n) => n.endsWith('.json'));
    } catch {
      return [];
    }
    const list = [];
    for (const n of names) {
      try {
        const c = JSON.parse(await fs.readFile(path.join(chatDir(), n), 'utf8'));
        list.push({ id: c.id, title: c.title, updated: c.updated, count: c.messages?.length ?? 0, cwd: c.cwd ?? null });
      } catch {
        /* 깨진 파일은 건너뜀 */
      }
    }
    list.sort((a, b) => b.updated - a.updated);
    // 너무 많으면 오래된 것부터 지운다
    for (const old of list.slice(MAX_CHATS)) await fs.rm(chatFile(old.id), { force: true }).catch(() => {});
    return list.slice(0, MAX_CHATS);
  });
  ipcMain.handle('aichat:load', async (_e, id: string) => {
    try {
      return JSON.parse(await fs.readFile(chatFile(id), 'utf8'));
    } catch {
      return null;
    }
  });
  ipcMain.handle('aichat:save', async (_e, chat: { id: string }) => {
    await fs.mkdir(chatDir(), { recursive: true });
    await fs.writeFile(chatFile(chat.id), JSON.stringify(chat));
  });
  ipcMain.handle('aichat:delete', async (_e, id: string) => {
    await fs.rm(chatFile(id), { force: true });
  });

  ipcMain.handle('ai:keyStatus', async () => ({
    stored: (await loadKey()) !== null,
    env: hasEnvCredential(),
    canEncrypt: await safeStorage.isAsyncEncryptionAvailable(),
  }));

  ipcMain.handle('ai:setKey', async (_e, key: string) => {
    key = String(key ?? '').trim();
    if (!key) return { ok: false, message: '키가 비어 있습니다.' };
    if (!(await safeStorage.isAsyncEncryptionAvailable())) return { ok: false, message: '이 컴퓨터에서는 키를 암호화해 저장할 수 없습니다.' };
    await fs.mkdir(path.dirname(keyFile()), { recursive: true });
    await fs.writeFile(keyFile(), await safeStorage.encryptStringAsync(key));
    client = null;
    return { ok: true };
  });

  ipcMain.handle('ai:clearKey', async () => {
    await fs.rm(keyFile(), { force: true });
    client = null;
    return { ok: true };
  });

  const cli = createCliChat(send, agentEndpoint);
  ipcMain.handle('ai:cliStatus', () => ({ path: findClaude() }));
  ipcMain.on('ai:cancel', (_e, id: number) => {
    if (!cli.cancel(id)) running.get(id)?.abort();
  });
  // Claude Code(구독)로 대화
  ipcMain.handle('ai:chatCli', (_e, req: CliChatRequest) => cli.chat(req));

  ipcMain.handle('ai:chat', async (_e, req: AiChatRequest) => {
    let api: Anthropic;
    try {
      api = await getClient();
    } catch (err) {
      send('ai:done', req.id, { error: describeError(err) });
      return;
    }
    // 거절(refusal) 시 서버가 다른 모델로 이어서 답하도록 (Haiku 는 지원 안 함)
    const fallback = req.model.startsWith('claude-haiku')
      ? {}
      : { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const };
    try {
      const stream = api.beta.messages.stream({
        model: req.model,
        max_tokens: 64000,
        system: req.system,
        messages: req.messages,
        output_config: { effort: req.effort },
        cache_control: { type: 'ephemeral' }, // 대화가 길어져도 앞부분은 캐시
        ...fallback,
      });
      running.set(req.id, stream);
      stream.on('text', (delta) => send('ai:delta', req.id, delta));
      const msg = await stream.finalMessage();
      send('ai:done', req.id, {
        content: msg.content, // 다음 요청에 그대로 돌려보낸다 (thinking 블록 포함)
        stopReason: msg.stop_reason,
        refusal: msg.stop_reason === 'refusal' ? (msg.stop_details?.explanation ?? '') : undefined,
        model: msg.model,
        usage: { input: msg.usage.input_tokens, output: msg.usage.output_tokens, cacheRead: msg.usage.cache_read_input_tokens ?? 0 },
      });
    } catch (err) {
      if (err instanceof Anthropic.APIUserAbortError) send('ai:done', req.id, { aborted: true });
      else send('ai:done', req.id, { error: describeError(err) });
    } finally {
      running.delete(req.id);
    }
  });
}
