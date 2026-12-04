// 확장팩: 언어 하나(또는 여러 개)를 Mini Code 에 가르쳐 주는 묶음.
//
// 확장팩은 코드 없이 설정 파일(extension.json)만으로 만든다. 그래서 누구나 만들 수 있고, 남이 만든 팩을 받아도 안전하다.
//   - 기본 팩: 앱 안 static/extensions/<id>/ (설치하면 켜진다. 파일을 고칠 수는 없음)
//   - 직접 만든 팩 / 가져온 팩: userData/extensions/<id>/ (폴더째 고치면 바로 반영)
// 설치/끄기 상태는 userData/extensions-state.json 에 둔다.
import { app, BrowserWindow, dialog, IpcMain, shell } from 'electron';
import { execFile } from 'child_process';
import { existsSync, promises as fs } from 'fs';
import * as os from 'os';
import * as path from 'path';

const ID_RE = /^[a-z0-9][a-z0-9-]{0,40}$/;
/** 처음 켰을 때 미리 설치해 두는 팩 */
const DEFAULT_INSTALLED = ['python'];

export interface PackInfo {
  id: string;
  source: 'builtin' | 'user';
  dir: string;
  installed: boolean;
  enabled: boolean;
  manifest: any;
  /** 언어 id -> grammar 파일 내용 (JSON) */
  grammars: Record<string, unknown>;
  error?: string;
}

interface State {
  installed: string[];
  disabled: string[];
}

const builtinDir = () => path.join(__dirname, '..', '..', 'static', 'extensions');
export const userExtDir = () => path.join(app.getPath('userData'), 'extensions');
const stateFile = () => path.join(app.getPath('userData'), 'extensions-state.json');

async function readState(): Promise<State> {
  try {
    const s = JSON.parse(await fs.readFile(stateFile(), 'utf8'));
    return { installed: Array.isArray(s.installed) ? s.installed : [], disabled: Array.isArray(s.disabled) ? s.disabled : [] };
  } catch {
    const s = { installed: [...DEFAULT_INSTALLED], disabled: [] };
    await writeState(s);
    return s;
  }
}

async function writeState(s: State) {
  await fs.mkdir(path.dirname(stateFile()), { recursive: true });
  await fs.writeFile(stateFile(), JSON.stringify(s, null, 2), 'utf8');
}

/** JSON 에 주석(//)과 끝 쉼표를 허용한다 (사람이 손으로 쓰는 파일이라) */
function parseLooseJson(text: string) {
  let out = '';
  let i = 0;
  let inStr = false;
  while (i < text.length) {
    const c = text[i];
    if (inStr) {
      out += c;
      if (c === '\\') {
        out += text[i + 1] ?? '';
        i += 2;
        continue;
      }
      if (c === '"') inStr = false;
      i++;
      continue;
    }
    if (c === '"') {
      inStr = true;
      out += c;
      i++;
    } else if (c === '/' && text[i + 1] === '/') {
      // 주석은 공백으로 바꾼다 (오류 위치의 줄/칸이 원래 파일과 맞도록)
      while (i < text.length && text[i] !== '\n') {
        out += ' ';
        i++;
      }
    } else if (c === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      const stop = end < 0 ? text.length : end + 2;
      out += text.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop;
    } else {
      out += c;
      i++;
    }
  }
  return JSON.parse(out.replace(/,(\s*[}\]])/g, ' $1'));
}

/** JSON 파싱 오류를 "몇째 줄" 로 알려 준다 */
function jsonError(text: string, err: unknown) {
  const msg = String((err as Error)?.message ?? err);
  let line = Number(/line (\d+)/.exec(msg)?.[1]);
  if (!Number.isFinite(line)) {
    const pos = Number(/position (\d+)/.exec(msg)?.[1]);
    if (Number.isFinite(pos)) line = text.slice(0, pos).split('\n').length;
  }
  let why = msg.replace(/\s*(in JSON )?at position \d+.*$/, '');
  if (/Expected ',' or '[}\]]'/.test(msg)) why = '앞줄 끝에 쉼표(,)가 빠졌거나 괄호가 안 맞아요.';
  else if (/Expected double-quoted property name/.test(msg)) why = '이름은 "큰따옴표" 로 감싸야 해요.';
  else if (/Unexpected end of JSON/.test(msg)) why = '파일이 중간에 끝났어요. 닫는 괄호 } ] 가 빠진 것 같아요.';
  else if (/Bad control character|Unterminated string/.test(msg)) why = '따옴표(")가 닫히지 않았어요.';
  return Number.isFinite(line) ? `${line}번째 줄 근처: ${why}` : why;
}

async function readPack(dir: string, source: 'builtin' | 'user', st: State): Promise<PackInfo | null> {
  const file = path.join(dir, 'extension.json');
  let text: string;
  try {
    text = await fs.readFile(file, 'utf8');
  } catch {
    return null; // extension.json 이 없는 폴더는 팩이 아님
  }
  const folderId = path.basename(dir);
  const base: PackInfo = { id: folderId, source, dir, installed: false, enabled: false, manifest: { name: folderId }, grammars: {} };
  let m: any;
  try {
    m = parseLooseJson(text.replace(/^\ufeff/, ''));
  } catch (err) {
    return { ...base, installed: source === 'user', error: `extension.json 을 읽을 수 없어요. ${jsonError(text, err)}` };
  }
  const id = String(m.id ?? folderId);
  const problems: string[] = [];
  if (!ID_RE.test(id)) problems.push('id 는 영어 소문자, 숫자, - 만 쓸 수 있어요.');
  if (!m.name) problems.push('name(이름)이 없어요.');
  if (m.languages && !Array.isArray(m.languages)) problems.push('languages 는 [ ] 목록이어야 해요.');
  if (m.run && !Array.isArray(m.run)) problems.push('run 은 [ ] 목록이어야 해요.');
  for (const l of m.languages ?? []) if (!l?.id) problems.push('languages 의 각 항목에 id 가 필요해요.');

  const grammars: Record<string, unknown> = {};
  for (const l of Array.isArray(m.languages) ? m.languages : []) {
    if (typeof l?.grammar !== 'string' || l.grammar === 'builtin') continue;
    const g = path.resolve(dir, l.grammar);
    if (!g.startsWith(path.resolve(dir))) {
      problems.push(`grammar 파일은 팩 폴더 안에 있어야 해요: ${l.grammar}`);
      continue;
    }
    try {
      const gt = await fs.readFile(g, 'utf8');
      try {
        grammars[l.id] = parseLooseJson(gt.replace(/^\ufeff/, ''));
      } catch (err) {
        problems.push(`${l.grammar} 을 읽을 수 없어요. ${jsonError(gt, err)}`);
      }
    } catch {
      problems.push(`grammar 파일이 없어요: ${l.grammar}`);
    }
  }
  const installed = source === 'user' || st.installed.includes(id);
  return {
    id,
    source,
    dir,
    installed,
    enabled: installed && !st.disabled.includes(id),
    manifest: m,
    grammars,
    error: problems.length ? problems.join('\n') : undefined,
  };
}

async function listDir(dir: string) {
  try {
    return (await fs.readdir(dir, { withFileTypes: true })).filter((d) => d.isDirectory()).map((d) => path.join(dir, d.name));
  } catch {
    return [];
  }
}

let cache: PackInfo[] = [];

export async function listPacks(): Promise<PackInfo[]> {
  const st = await readState();
  const out: PackInfo[] = [];
  for (const d of await listDir(builtinDir())) {
    const p = await readPack(d, 'builtin', st);
    if (p) out.push(p);
  }
  for (const d of await listDir(userExtDir())) {
    const p = await readPack(d, 'user', st);
    if (!p) continue;
    // 직접 만든 팩이 기본 팩과 id 가 같으면 직접 만든 쪽이 이긴다 (기본 팩을 고쳐 쓰고 싶을 때)
    const i = out.findIndex((o) => o.id === p.id);
    if (i >= 0) out.splice(i, 1);
    out.push(p);
  }
  cache = out;
  return out;
}

/** 언어 서버 실행에 쓰는 팩 정보 (main/lsp.ts) */
export function packById(id: string) {
  return cache.find((p) => p.id === id && p.enabled) ?? null;
}

function run(cmd: string, args: string[], cwd?: string, timeout = 10000): Promise<{ ok: boolean; out: string; code: number }> {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { cwd, timeout, windowsHide: true, encoding: 'utf8', shell: false }, (err: any, stdout, stderr) => {
        const out = `${stdout ?? ''}${stderr ?? ''}`.trim();
        resolve({ ok: !err, out: err?.code === 'ENOENT' ? 'ENOENT' : out, code: typeof err?.code === 'number' ? err.code : err ? 1 : 0 });
      });
    } catch (err) {
      resolve({ ok: false, out: String(err), code: -1 });
    }
  });
}

/** 필요한 도구(python, gcc, rustc ...)가 있는지 버전 명령으로 확인 */
async function checkTool(command: string, args: string[]) {
  if (!command || /[&|;<>]/.test(command)) return { ok: false, out: '' };
  // PATH 의 .cmd/.bat (npm, npx 등) 은 셸 없이 못 켜므로 cmd 로 감싼다
  let r = await run(command, args);
  if (!r.ok && r.out === 'ENOENT') {
    if (process.platform !== 'win32') return { ok: false, out: '' };
    r = await run(process.env.ComSpec || 'cmd.exe', ['/d', '/c', command, ...args]);
  }
  // cmd 가 "명령을 찾을 수 없음" 을 내면 없는 것
  if (/is not recognized|인식되지 않습니다|찾을 수 없습니다/i.test(r.out)) return { ok: false, out: '' };
  return { ok: r.ok, out: r.out.slice(0, 400) };
}

const tar = () => {
  const winTar = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return process.platform === 'win32' && existsSync(winTar) ? winTar : 'tar';
};

async function copyDir(from: string, to: string) {
  await fs.mkdir(to, { recursive: true });
  for (const d of await fs.readdir(from, { withFileTypes: true })) {
    const a = path.join(from, d.name);
    const b = path.join(to, d.name);
    if (d.isDirectory()) await copyDir(a, b);
    else if (d.isFile()) await fs.copyFile(a, b);
  }
}

/** 폴더 안에서 extension.json 이 있는 곳을 찾는다 (압축 안에 폴더가 한 겹 더 있을 수 있음) */
async function findPackRoot(dir: string): Promise<string | null> {
  if (existsSync(path.join(dir, 'extension.json'))) return dir;
  for (const d of await listDir(dir)) if (existsSync(path.join(d, 'extension.json'))) return d;
  return null;
}

async function importFrom(src: string, getWin: () => BrowserWindow | null) {
  let tmp: string | null = null;
  try {
    let root: string | null;
    if ((await fs.stat(src)).isDirectory()) root = await findPackRoot(src);
    else {
      tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'minipack-'));
      const r = await run(tar(), ['-xf', src, '-C', tmp], undefined, 60000);
      if (!r.ok) return { ok: false, message: `압축을 풀 수 없어요: ${r.out}` };
      root = await findPackRoot(tmp);
    }
    if (!root) return { ok: false, message: 'extension.json 이 들어 있는 확장팩이 아니에요.' };
    const st = await readState();
    const p = await readPack(root, 'user', st);
    if (!p || !ID_RE.test(p.id)) return { ok: false, message: p?.error ?? '확장팩의 id 가 올바르지 않아요.' };
    const dest = path.join(userExtDir(), p.id);
    if (path.resolve(dest) === path.resolve(root)) return { ok: true, id: p.id };
    if (existsSync(dest)) {
      const w = getWin();
      const opts = {
        type: 'question' as const,
        buttons: ['바꾸기', '취소'],
        defaultId: 0,
        cancelId: 1,
        message: `'${p.manifest.name ?? p.id}' 확장팩이 이미 있어요. 새 것으로 바꿀까요?`,
        detail: '지금 있는 팩 폴더는 휴지통으로 옮겨요.',
      };
      const r = w ? await dialog.showMessageBox(w, opts) : await dialog.showMessageBox(opts);
      if (r.response !== 0) return { ok: false, cancelled: true };
      await shell.trashItem(dest).catch(() => fs.rm(dest, { recursive: true, force: true }));
    }
    await copyDir(root, dest);
    return { ok: true, id: p.id, name: p.manifest.name ?? p.id };
  } catch (err) {
    return { ok: false, message: String((err as Error)?.message ?? err) };
  } finally {
    if (tmp) fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

const TEMPLATE_JSON = (id: string, name: string, ext: string) => `{
  // Mini Code 확장팩 설정 파일입니다. 저장하면 바로 반영돼요.
  // // 로 시작하는 줄은 설명(주석)이라 지워도 됩니다.
  "id": "${id}",
  "name": "${name}",
  "version": "1.0.0",
  "author": "",
  "icon": "🧩",
  "description": "${name} 파일을 인식하고 색을 입히고 실행해요.",

  // 1) 어떤 파일을 이 언어로 볼지
  "languages": [
    {
      "id": "${id}",
      "name": "${name}",
      "extensions": [".${ext}"],
      // 색 입히기 규칙 (같은 폴더의 grammar.json). Monaco 에 이미 있는 언어면 "builtin" 이라고 써도 돼요.
      "grammar": "grammar.json",
      // 주석과 괄호: 주석 달기(Ctrl+/), 괄호 자동 닫기에 쓰여요
      "comments": { "lineComment": "--", "blockComment": ["--[[", "]]"] },
      "brackets": [["{", "}"], ["[", "]"], ["(", ")"]]
    }
  ],

  // 2) ▶ 실행 버튼을 누르면 터미널(PowerShell)에서 할 명령
  //    {file} 파일 이름, {path} 전체 경로, {stem} 확장자 뺀 이름, {dir} 폴더, {exe} 만든 .exe 실행
  "run": [
    { "extensions": [".${ext}"], "command": "lua {file}" }
  ],

  // 3) 실행에 필요한 프로그램. 확장 화면에서 있는지 확인하고, 없으면 설치를 도와줘요.
  "tools": [
    {
      "name": "Lua",
      "command": "lua",
      "args": ["-v"],
      "install": { "winget": "DEVCOM.Lua", "url": "https://www.lua.org/download.html" }
    }
  ],

  // 4) 짧게 치면 길게 펼쳐지는 조각 코드 (자동완성 목록에 나와요)
  "snippets": [
    {
      "language": "${id}",
      "prefix": "for",
      "body": "for \${1:i} = 1, \${2:10} do\\n\\t$0\\nend",
      "description": "반복문"
    }
  ]

  // 5) (선택) 언어 서버: 자동완성/오류 표시를 해 주는 프로그램이 있으면
  // ,"languageServer": { "command": "lua-language-server", "args": [], "languages": ["${id}"] }
}
`;

const TEMPLATE_GRAMMAR = `{
  // 색 입히기 규칙 (Monaco "Monarch" 형식). 정규식은 "문자열" 로 씁니다.
  // 토큰 이름: keyword, string, number, comment, type, identifier, operator, delimiter ...
  // 자세한 설명: https://microsoft.github.io/monaco-editor/monarch.html
  "keywords": ["and", "break", "do", "else", "elseif", "end", "false", "for", "function", "if", "in",
               "local", "nil", "not", "or", "repeat", "return", "then", "true", "until", "while"],
  "tokenizer": {
    "root": [
      ["--\\\\[\\\\[", "comment", "@blockComment"],
      ["--.*$", "comment"],
      ["[a-zA-Z_]\\\\w*(?=\\\\s*\\\\()", { "cases": { "@keywords": "keyword", "@default": "function.call" } }],
      ["[a-zA-Z_]\\\\w*", { "cases": { "@keywords": "keyword", "@default": "identifier" } }],
      ["\\"([^\\"\\\\\\\\]|\\\\\\\\.)*\\"", "string"],
      ["'([^'\\\\\\\\]|\\\\\\\\.)*'", "string"],
      ["\\\\d+(\\\\.\\\\d+)?", "number"],
      ["[{}()\\\\[\\\\]]", "@brackets"],
      ["[=<>~+\\\\-*/%^#.]+", "operator"]
    ],
    "blockComment": [
      ["\\\\]\\\\]", "comment", "@pop"],
      [".", "comment"]
    ]
  }
}
`;

async function createPack(name: string, ext: string) {
  name = String(name ?? '').trim() || '새 언어';
  ext = String(ext ?? '').trim().replace(/^\./, '').toLowerCase() || 'txt';
  if (!/^[a-z0-9_+-]{1,12}$/.test(ext)) return { ok: false, message: '확장자는 영어/숫자로 짧게 써 주세요. (예: lua)' };
  let id = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || ext.replace(/[^a-z0-9]/g, '') || 'my-lang';
  if (!/^[a-z0-9]/.test(id)) id = 'x' + id;
  id = id.slice(0, 40);
  let dir = path.join(userExtDir(), id);
  for (let n = 2; existsSync(dir); n++) dir = path.join(userExtDir(), `${id}-${n}`);
  id = path.basename(dir);
  await fs.mkdir(dir, { recursive: true });
  const safeName = name.replace(/["\\]/g, '');
  await fs.writeFile(path.join(dir, 'extension.json'), TEMPLATE_JSON(id, safeName, ext), 'utf8');
  await fs.writeFile(path.join(dir, 'grammar.json'), TEMPLATE_GRAMMAR, 'utf8');
  await fs.writeFile(
    path.join(dir, 'README.md'),
    `# ${safeName} 확장팩\n\n- extension.json: 파일 인식, 실행 명령, 필요한 도구, 조각 코드\n- grammar.json: 색 입히기 규칙\n\n저장하면 Mini Code 에 바로 반영돼요. 자세한 방법은 확장팩 화면의 ? 버튼(만드는 법)을 보세요. 다 만들면 확장 화면에서 [내보내기] 로 .minipack 파일을 만들어 친구에게 보낼 수 있어요.\n`,
    'utf8',
  );
  return { ok: true, id, dir, file: path.join(dir, 'extension.json') };
}

export function registerExtensions(ipcMain: IpcMain, getWin: () => BrowserWindow | null) {
  ipcMain.handle('ext:list', async () => ({ packs: await listPacks(), userDir: userExtDir() }));

  ipcMain.handle('ext:setInstalled', async (_e, id: string, on: boolean) => {
    const st = await readState();
    st.installed = st.installed.filter((x) => x !== id);
    st.disabled = st.disabled.filter((x) => x !== id);
    if (on) st.installed.push(id);
    await writeState(st);
    return { ok: true };
  });

  ipcMain.handle('ext:setEnabled', async (_e, id: string, on: boolean) => {
    const st = await readState();
    st.disabled = st.disabled.filter((x) => x !== id);
    if (!on) st.disabled.push(id);
    await writeState(st);
    return { ok: true };
  });

  /** 직접 만든/가져온 팩 지우기 (휴지통으로) */
  ipcMain.handle('ext:remove', async (_e, id: string) => {
    if (!ID_RE.test(String(id))) return { ok: false, message: '잘못된 id' };
    const p = cache.find((x) => x.id === id && x.source === 'user');
    if (!p) return { ok: false, message: '직접 만든 팩만 지울 수 있어요.' };
    try {
      await shell.trashItem(p.dir);
    } catch {
      await fs.rm(p.dir, { recursive: true, force: true });
    }
    const st = await readState();
    st.disabled = st.disabled.filter((x) => x !== id);
    await writeState(st);
    return { ok: true };
  });

  ipcMain.handle('ext:import', async (_e, given?: string) => {
    let src = given;
    if (!src) {
      const w = getWin();
      const opts: Electron.OpenDialogOptions = {
        title: '확장팩 가져오기 (.minipack 파일 또는 extension.json 이 있는 폴더)',
        properties: ['openFile'],
        filters: [
          { name: 'Mini Code 확장팩', extensions: ['minipack', 'zip'] },
          { name: '모든 파일', extensions: ['*'] },
        ],
      };
      const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
      if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
      src = r.filePaths[0];
    }
    if (path.basename(src).toLowerCase() === 'extension.json') src = path.dirname(src);
    return importFrom(src, getWin);
  });

  ipcMain.handle('ext:importFolder', async () => {
    const w = getWin();
    const opts: Electron.OpenDialogOptions = { title: 'extension.json 이 있는 확장팩 폴더 고르기', properties: ['openDirectory'] };
    const r = w ? await dialog.showOpenDialog(w, opts) : await dialog.showOpenDialog(opts);
    if (r.canceled || !r.filePaths[0]) return { ok: false, cancelled: true };
    return importFrom(r.filePaths[0], getWin);
  });

  /** 팩 폴더를 .minipack(zip) 파일로 묶어서 저장 */
  ipcMain.handle('ext:export', async (_e, id: string) => {
    const p = cache.find((x) => x.id === id);
    if (!p) return { ok: false, message: '팩을 찾을 수 없어요.' };
    const w = getWin();
    const opts: Electron.SaveDialogOptions = {
      title: '확장팩 내보내기',
      defaultPath: path.join(app.getPath('desktop'), `${p.id}-${p.manifest.version ?? '1.0.0'}.minipack`),
      filters: [{ name: 'Mini Code 확장팩', extensions: ['minipack'] }],
    };
    const r = w ? await dialog.showSaveDialog(w, opts) : await dialog.showSaveDialog(opts);
    if (r.canceled || !r.filePath) return { ok: false, cancelled: true };
    // Windows tar 는 -a 로 확장자(.zip)를 보고 zip 을 만든다 → 임시 .zip 으로 만든 뒤 이름 바꾸기
    const tmpZip = path.join(os.tmpdir(), `minipack-${Date.now()}.zip`);
    const t = await run(tar(), ['-a', '-c', '-f', tmpZip, '-C', path.dirname(p.dir), path.basename(p.dir)], undefined, 60000);
    if (!t.ok) return { ok: false, message: `묶을 수 없어요: ${t.out}` };
    await fs.copyFile(tmpZip, r.filePath);
    fs.rm(tmpZip, { force: true }).catch(() => {});
    return { ok: true, file: r.filePath };
  });

  ipcMain.handle('ext:create', (_e, name: string, ext: string) => createPack(name, ext));
  ipcMain.handle('ext:checkTool', (_e, command: string, args: string[]) => checkTool(String(command), (args ?? []).map(String)));
  /** 만드는 법 문서: 앱 안 문서를 고칠 수 있는 곳으로 꺼내서 경로를 돌려준다 */
  ipcMain.handle('ext:guide', async () => {
    const src = path.join(__dirname, '..', '..', 'static', 'extension-guide.md');
    const dir = path.join(app.getPath('userData'), 'guides');
    const dest = path.join(dir, '확장팩 만드는 법.md');
    await fs.mkdir(dir, { recursive: true });
    await fs.writeFile(dest, await fs.readFile(src, 'utf8'), 'utf8');
    return dest;
  });

  ipcMain.handle('ext:openUserDir', async () => {
    await fs.mkdir(userExtDir(), { recursive: true });
    return shell.openPath(userExtDir());
  });
}
