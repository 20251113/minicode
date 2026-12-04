// 디버거: Python 디버그 어댑터(debugpy)를 실행하고 DAP 메시지를 렌더러와 주고받는다.
// DAP(Debug Adapter Protocol)도 LSP 와 같은 "Content-Length: N\r\n\r\n" + JSON 형식이다.

import { BrowserWindow, IpcMain } from 'electron';
import { spawn, ChildProcess } from 'child_process';

export function registerDebug(ipcMain: IpcMain, getWin: () => BrowserWindow | null) {
  let adapter: ChildProcess | null = null;
  const send = (ch: string, ...args: unknown[]) => getWin()?.webContents.send(ch, ...args);

  /** debugpy 가 설치되어 있는지 확인 (설치되어 있으면 버전) */
  ipcMain.handle('dbg:check', (_e, python: string) =>
    new Promise<{ ok: boolean; version?: string; message?: string }>((resolve) => {
      let out = '';
      let p: ChildProcess;
      try {
        p = spawn(python, ['-c', 'import debugpy;print(debugpy.__version__)'], { windowsHide: true });
      } catch (err) {
        return resolve({ ok: false, message: String(err) });
      }
      p.stdout!.on('data', (d) => (out += d));
      p.stderr!.on('data', (d) => (out += d));
      p.on('error', (err) => resolve({ ok: false, message: `'${python}' 을(를) 실행할 수 없습니다: ${err.message}` }));
      p.on('exit', (code) => resolve(code === 0 ? { ok: true, version: out.trim() } : { ok: false, message: out.trim() }));
    }),
  );

  ipcMain.handle('dbg:start', (_e, python: string, cwd: string) => {
    stop();
    let child: ChildProcess;
    try {
      child = spawn(python, ['-m', 'debugpy.adapter'], { cwd, windowsHide: true, env: { ...process.env, PYTHONIOENCODING: 'utf-8' } });
    } catch (err) {
      return { ok: false, message: String(err) };
    }
    adapter = child;
    child.stdin!.on('error', () => {});

    let buf = Buffer.alloc(0);
    child.stdout!.on('data', (chunk: Buffer) => {
      buf = Buffer.concat([buf, chunk]);
      for (;;) {
        const headerEnd = buf.indexOf('\r\n\r\n');
        if (headerEnd < 0) break;
        const m = /Content-Length:\s*(\d+)/i.exec(buf.subarray(0, headerEnd).toString('ascii'));
        if (!m) {
          buf = buf.subarray(headerEnd + 4);
          continue;
        }
        const start = headerEnd + 4;
        const len = parseInt(m[1], 10);
        if (buf.length < start + len) break;
        const body = buf.subarray(start, start + len).toString('utf8');
        buf = buf.subarray(start + len);
        try {
          send('dbg:message', JSON.parse(body));
        } catch {
          /* 잘못된 JSON 무시 */
        }
      }
    });
    child.stderr!.on('data', (d: Buffer) => send('dbg:log', d.toString()));
    child.on('exit', (code) => {
      if (adapter === child) adapter = null;
      send('dbg:exit', code);
    });
    child.on('error', (err) => {
      send('dbg:log', String(err));
      if (adapter === child) adapter = null;
      send('dbg:exit', -1);
    });
    return { ok: true };
  });

  ipcMain.on('dbg:send', (_e, msg: unknown) => {
    if (!adapter?.stdin?.writable) return;
    const body = Buffer.from(JSON.stringify(msg), 'utf8');
    adapter.stdin.write(`Content-Length: ${body.length}\r\n\r\n`);
    adapter.stdin.write(body);
  });

  ipcMain.on('dbg:stop', () => stop());

  function stop() {
    if (!adapter) return;
    const a = adapter;
    adapter = null;
    try {
      a.kill();
    } catch {
      /* 이미 종료됨 */
    }
  }
  return stop;
}
