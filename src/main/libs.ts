// Python 말고 다른 언어의 라이브러리 설치 (확장팩용)
//  - JavaScript/TypeScript: npm install
//  - Go: go mod init / go get / go mod tidy
//  - Rust: cargo add (Cargo.toml 이 없으면 만들어 준다)
//  - Java: Maven Central 에서 jar 를 받아 lib/ 에 넣는다 (java -cp "lib/*" 로 실행)
//  - C/C++: 헤더 하나짜리 라이브러리를 include/ 에 받는다 (g++ -I include)
// 명령은 정해진 프로그램만, 이름은 검사한 뒤 인자 배열로 넘긴다.
import { IpcMain, net } from 'electron';
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as path from 'path';
import * as os from 'os';

const NPM_RE = /^(@[a-z0-9][a-z0-9._~-]*\/)?[a-z0-9][a-z0-9._~-]*(@[A-Za-z0-9.^~<>=*|-]+)?$/;
const GO_RE = /^[A-Za-z0-9][A-Za-z0-9._~/-]*(@[A-Za-z0-9._+-]+)?$/;
const CRATE_RE = /^[A-Za-z0-9][A-Za-z0-9_-]*(@[A-Za-z0-9.^~<>=*-]+)?$/;
const MVN_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;

type Tool = 'npm' | 'bun' | 'pnpm' | 'yarn' | 'go' | 'cargo';
const NODE_TOOLS = new Set<Tool>(['npm', 'bun', 'pnpm', 'yarn']);
const addRule = (a: string[]) => a[0] === 'add' && a.length > 1 && a.slice(1).every((x) => NPM_RE.test(x));
const ARG_RULES: Record<Tool, (args: string[]) => boolean> = {
  npm: (a) => (a[0] === 'install' && a.slice(1).every((x) => x === '--save' || NPM_RE.test(x))) || (a[0] === 'init' && a[1] === '-y' && a.length === 2),
  bun: addRule,
  pnpm: addRule,
  yarn: addRule,
  go: (a) =>
    (a[0] === 'get' && a.length > 1 && a.slice(1).every((x) => GO_RE.test(x))) ||
    (a[0] === 'mod' && a[1] === 'tidy' && a.length === 2) ||
    (a[0] === 'mod' && a[1] === 'init' && a.length === 3 && GO_RE.test(a[2])),
  cargo: (a) => a[0] === 'add' && a.length > 1 && a.slice(1).every((x) => CRATE_RE.test(x)),
};

function run(tool: Tool, args: string[], cwd: string, onData: (t: string) => void, timeout = 10 * 60_000): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    let done = false;
    const finish = (ok: boolean) => {
      if (done) return;
      done = true;
      resolve({ ok, out });
    };
    try {
      // npm·pnpm·yarn 은 Windows 에서 .cmd 라 셸이 필요하다 (인자는 위에서 검사한 글자만 들어온다)
      const p = spawn(tool, args, {
        cwd,
        windowsHide: true,
        shell: NODE_TOOLS.has(tool),
        env: { ...process.env, NO_UPDATE_NOTIFIER: '1', npm_config_fund: 'false', npm_config_audit: 'false', CARGO_TERM_COLOR: 'never' },
      });
      const take = (d: Buffer) => {
        const t = d.toString('utf8');
        out += t;
        onData(t);
      };
      p.stdout.on('data', take);
      p.stderr.on('data', take);
      p.on('error', (e) => {
        out += String(e.message);
        finish(false);
      });
      const timer = setTimeout(() => {
        p.kill();
        out += '\n(시간이 너무 오래 걸려 중단했습니다)';
        finish(false);
      }, timeout);
      p.on('close', (code) => {
        clearTimeout(timer);
        finish(code === 0);
      });
    } catch (e) {
      out = String(e);
      finish(false);
    }
  });
}

function friendly(tool: string, out: string): string {
  if (/ENOENT|is not recognized|not found|찾을 수 없습니다/i.test(out) && out.length < 400) return `${tool} 프로그램을 찾지 못했어요. 설치했다면 Mini Code 를 껐다 켜 보세요.`;
  if (/E404|404 Not Found|could not find `|no matching package|unknown revision|not found: .*@latest|cannot find module providing package/i.test(out)) return '그 이름의 라이브러리를 찾지 못했어요. 이름을 확인하세요.';
  if (/ENOTFOUND|ETIMEDOUT|EAI_AGAIN|dial tcp|failed to (get|download)|Could not resolve host|network/i.test(out)) return '인터넷 연결을 확인하세요.';
  if (/EPERM|EACCES|Access is denied|permission denied/i.test(out)) return '권한이 없어 설치하지 못했어요. 다른 프로그램이 파일을 쓰고 있는지 확인하세요.';
  const last = out
    .trim()
    .split(/\r?\n/)
    .filter((l) => /err|error|fail/i.test(l))
    .pop();
  return last ? last.replace(/^(npm )?(ERR!|error:?)\s*/i, '').trim() : '실패했어요.';
}

// ---------- 인터넷 ----------

async function getJson(url: string): Promise<any | null> {
  try {
    const res = await net.fetch(url, { headers: { 'User-Agent': 'mini-code-editor', Accept: 'application/json' } });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function getText(url: string): Promise<string | null> {
  try {
    const res = await net.fetch(url, { headers: { 'User-Agent': 'mini-code-editor' } });
    return res.ok ? await res.text() : null;
  } catch {
    return null;
  }
}

async function download(url: string, dest: string): Promise<boolean> {
  try {
    const res = await net.fetch(url, { headers: { 'User-Agent': 'mini-code-editor' } });
    if (!res.ok) return false;
    const buf = Buffer.from(await res.arrayBuffer());
    await fs.mkdir(path.dirname(dest), { recursive: true });
    await fs.writeFile(dest, buf);
    return true;
  } catch {
    return false;
  }
}

// ---------- Java (Maven Central) ----------

interface Mvn { g: string; a: string; v: string }

/** pom.xml 에서 compile 의존성만 (버전이 정해진 것) */
async function pomDeps(m: Mvn): Promise<Mvn[]> {
  const base = `https://repo1.maven.org/maven2/${m.g.replace(/\./g, '/')}/${m.a}/${m.v}/${m.a}-${m.v}`;
  const pom = await getText(base + '.pom');
  if (!pom) return [];
  const props: Record<string, string> = { 'project.version': m.v, version: m.v, 'project.groupId': m.g };
  const parentV = pom.match(/<parent>[\s\S]*?<version>([^<]+)<\/version>[\s\S]*?<\/parent>/)?.[1];
  if (parentV) props['project.parent.version'] = parentV.trim();
  const propBlock = pom.match(/<properties>([\s\S]*?)<\/properties>/)?.[1] ?? '';
  for (const p of propBlock.matchAll(/<([\w.-]+)>([^<]*)<\/\1>/g)) props[p[1]] = p[2].trim();
  const fill = (s: string) => s.replace(/\$\{([^}]+)\}/g, (x, k) => props[k] ?? x).trim();
  const body = pom.replace(/<dependencyManagement>[\s\S]*?<\/dependencyManagement>/g, '').replace(/<build>[\s\S]*?<\/build>/g, '').replace(/<profiles>[\s\S]*?<\/profiles>/g, '');
  const out: Mvn[] = [];
  for (const d of body.matchAll(/<dependency>([\s\S]*?)<\/dependency>/g)) {
    const tag = (t: string) => d[1].match(new RegExp(`<${t}>([^<]*)</${t}>`))?.[1]?.trim();
    const scope = tag('scope') ?? 'compile';
    if (!['compile', 'runtime'].includes(scope) || tag('optional') === 'true') continue;
    const g = tag('groupId'), a = tag('artifactId'), v = tag('version');
    if (!g || !a || !v) continue;
    const dep = { g: fill(g), a: fill(a), v: fill(v) };
    if ([dep.g, dep.a, dep.v].some((x) => x.includes('${') || x.startsWith('['))) continue;
    out.push(dep);
  }
  return out;
}

// ---------- C/C++: 파일이 여러 개인 라이브러리 (미리 빌드된 MinGW 용 묶음) ----------

interface CppRecipe {
  name: string;
  repo: string;
  tag?: RegExp; // 없으면 최신 릴리스
  asset?: (arch: 32 | 64) => RegExp; // 없으면 소스 묶음(zipball)
  archDir?: boolean; // SDL 처럼 x86_64-w64-mingw32 / i686-w64-mingw32 폴더가 따로 있음
  libDir?: string; // .a 와 .dll 이 있는 폴더 (기본 lib)
  deps?: string[];
  cflags: string[];
  ldflags: string[];
  order: number; // 링크 순서: 작을수록 앞 (다른 라이브러리를 쓰는 쪽이 앞)
  note?: string;
}

const SDL_NOTE = 'SDL 은 main 을 int main(int argc, char* argv[]) 모양으로 써야 해요.';
const sdlAddon = (repo: string, lib: string): CppRecipe => ({
  name: lib,
  repo: `libsdl-org/${repo}`,
  tag: /^release-2\./,
  asset: () => new RegExp(`^${lib}-devel-[\\d.]+-mingw\\.zip$`),
  archDir: true,
  deps: ['sdl2'],
  cflags: [],
  ldflags: [`-l${lib}`],
  order: 5,
  note: SDL_NOTE,
});

const CPP_RECIPES: Record<string, CppRecipe> = {
  sdl2: {
    name: 'SDL2',
    repo: 'libsdl-org/SDL',
    tag: /^release-2\./,
    asset: () => /^SDL2-devel-[\d.]+-mingw\.zip$/,
    archDir: true,
    cflags: ['-Iinclude/SDL2'],
    ldflags: ['-lmingw32', '-lSDL2main', '-lSDL2'],
    order: 9,
    note: SDL_NOTE,
  },
  sdl2_image: sdlAddon('SDL_image', 'SDL2_image'),
  sdl2_ttf: sdlAddon('SDL_ttf', 'SDL2_ttf'),
  sdl2_mixer: sdlAddon('SDL_mixer', 'SDL2_mixer'),
  raylib: {
    name: 'raylib',
    repo: 'raysan5/raylib',
    asset: (a) => new RegExp(`^raylib-[\\d.]+_win${a}_mingw-w64\\.zip$`),
    cflags: [],
    ldflags: ['-lraylib', '-lopengl32', '-lgdi32', '-lwinmm'],
    order: 5,
  },
  glfw: {
    name: 'GLFW',
    repo: 'glfw/glfw',
    asset: (a) => new RegExp(`^glfw-[\\d.]+\\.bin\\.WIN${a}\\.zip$`),
    libDir: 'lib-mingw-w64',
    cflags: [],
    ldflags: ['-lglfw3', '-lgdi32', '-lopengl32'],
    order: 5,
  },
  fmt: { name: 'fmt', repo: 'fmtlib/fmt', asset: () => /^fmt-[\d.]+\.zip$/, cflags: ['-DFMT_HEADER_ONLY'], ldflags: [], order: 5 },
  spdlog: { name: 'spdlog', repo: 'gabime/spdlog', cflags: [], ldflags: [], order: 5 },
};

const winTar = () => {
  const t = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe');
  return t;
};

function runExe(cmd: string, args: string[], cwd?: string): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    let out = '';
    try {
      const p = spawn(cmd, args, { cwd, windowsHide: true });
      p.stdout.on('data', (d) => (out += d));
      p.stderr.on('data', (d) => (out += d));
      p.on('error', (e) => resolve({ ok: false, out: out + e.message }));
      p.on('close', (c) => resolve({ ok: c === 0, out }));
    } catch (e) {
      resolve({ ok: false, out: String(e) });
    }
  });
}

/** gcc 가 32비트용인지 64비트용인지 */
async function gccArch(): Promise<32 | 64> {
  const r = await runExe('gcc', ['-dumpmachine']);
  return /x86_64|amd64/i.test(r.out) ? 64 : 32;
}

async function exists(p: string) {
  try {
    await fs.access(p);
    return true;
  } catch {
    return false;
  }
}

/** 폴더 안 파일을 dest 에 합쳐 넣는다 (filter 가 있으면 맞는 파일만, 하위 폴더 없이) */
async function copyInto(from: string, dest: string, filter?: RegExp) {
  if (!(await exists(from))) return 0;
  let n = 0;
  if (!filter) {
    await fs.cp(from, dest, { recursive: true, force: true });
    return 1;
  }
  await fs.mkdir(dest, { recursive: true });
  for (const d of await fs.readdir(from, { withFileTypes: true })) {
    if (d.isFile() && filter.test(d.name)) {
      await fs.copyFile(path.join(from, d.name), path.join(dest, d.name));
      n++;
    }
  }
  return n;
}

/** mini-libs.json (설치한 라이브러리 + 빌드 옵션) 과 clangd 용 compile_flags.txt 를 다시 쓴다 */
async function writeCppFlags(dir: string, add: string[]) {
  const file = path.join(dir, 'mini-libs.json');
  let libs: string[] = [];
  try {
    libs = JSON.parse(await fs.readFile(file, 'utf8')).libs ?? [];
  } catch {}
  libs = [...new Set([...libs, ...add])].filter((x) => CPP_RECIPES[x]);
  const rs = libs.map((x) => CPP_RECIPES[x]).sort((a, b) => a.order - b.order);
  const cflags = [...new Set(rs.flatMap((r) => r.cflags))];
  const ld = rs.flatMap((r) => r.ldflags);
  const ldflags = ld.length ? ['-Llib', ...ld.filter((x, i) => ld.indexOf(x) === i)] : [];
  await fs.writeFile(file, JSON.stringify({ libs, cflags, ldflags }, null, 2) + '\n', 'utf8');
  const cf = path.join(dir, 'compile_flags.txt');
  let lines: string[] = [];
  try {
    lines = (await fs.readFile(cf, 'utf8')).split(/\r?\n/).filter(Boolean);
  } catch {}
  for (const f of ['-Iinclude', ...cflags]) if (!lines.includes(f)) lines.push(f);
  await fs.writeFile(cf, lines.join('\n') + '\n', 'utf8');
}

async function installCppRecipe(id: string, dir: string, arch: 32 | 64, say: (t: string) => void): Promise<{ ok: boolean; message?: string }> {
  const r = CPP_RECIPES[id];
  // 1) 릴리스 찾기
  let url: string | undefined;
  if (r.tag) {
    const list = await getJson(`https://api.github.com/repos/${r.repo}/releases?per_page=40`);
    const rel = (Array.isArray(list) ? list : []).find((x: any) => r.tag!.test(x.tag_name) && !x.prerelease);
    url = rel?.assets?.find((a: any) => r.asset!(arch).test(a.name))?.browser_download_url;
  } else {
    const rel = await getJson(`https://api.github.com/repos/${r.repo}/releases/latest`);
    url = r.asset ? rel?.assets?.find((a: any) => r.asset!(arch).test(a.name))?.browser_download_url : rel?.zipball_url;
  }
  if (!url) return { ok: false, message: `${r.name} 내려받을 파일을 찾지 못했어요. 인터넷 연결을 확인하세요.` };
  // 2) 받아서 풀기
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'mini-code-lib-'));
  try {
    say(`Downloading ${r.name} (${path.basename(new URL(url).pathname)})\n`);
    if (!(await download(url, path.join(tmp, 'pkg.zip')))) return { ok: false, message: `${r.name} 를 받지 못했어요.` };
    const out = path.join(tmp, 'x');
    await fs.mkdir(out);
    const t = await runExe(winTar(), ['-xf', path.join(tmp, 'pkg.zip'), '-C', out]);
    if (!t.ok) return { ok: false, message: `압축을 풀지 못했어요: ${t.out.slice(0, 200)}` };
    // 3) 맨 위 폴더 하나로 들어가기
    let root = out;
    const top = await fs.readdir(out, { withFileTypes: true });
    if (top.length === 1 && top[0].isDirectory()) root = path.join(out, top[0].name);
    if (r.archDir) root = path.join(root, arch === 64 ? 'x86_64-w64-mingw32' : 'i686-w64-mingw32');
    // 4) include / lib / dll 복사
    if (!(await copyInto(path.join(root, 'include'), path.join(dir, 'include')))) return { ok: false, message: `${r.name} 묶음 안에서 include 폴더를 찾지 못했어요.` };
    const libDir = path.join(root, r.libDir ?? 'lib');
    await copyInto(libDir, path.join(dir, 'lib'), /\.a$/i);
    await copyInto(path.join(root, 'bin'), dir, /\.dll$/i);
    await copyInto(libDir, dir, /\.dll$/i);
    say(`Successfully installed ${r.name}\n`);
    return { ok: true };
  } finally {
    fs.rm(tmp, { recursive: true, force: true }).catch(() => {});
  }
}

export function registerLibs(ipcMain: IpcMain) {
  const stream = (e: Electron.IpcMainInvokeEvent) => (t: string) => {
    if (!e.sender.isDestroyed()) e.sender.send('pkg:output', t);
  };

  /** npm / go / cargo 명령 실행 (설치 창에 출력이 흐른다) */
  ipcMain.handle('lib:run', async (e, tool: Tool, args: string[], cwd: string) => {
    args = (args ?? []).map(String);
    if (!ARG_RULES[tool] || !ARG_RULES[tool](args)) return { ok: false, message: '허용되지 않는 명령이에요.' };
    stream(e)(`> ${tool} ${args.join(' ')}\n`);
    const r = await run(tool, args, cwd, stream(e));
    return r.ok ? { ok: true, output: r.out } : { ok: false, message: friendly(tool, r.out), output: r.out };
  });

  /** 저장소에 그 이름의 라이브러리가 있는지 (오타·내 파일을 잘못 설치하지 않게) */
  ipcMain.handle('lib:exists', async (_e, eco: 'npm' | 'crates', name: string) => {
    name = String(name);
    if (eco === 'npm') {
      if (!NPM_RE.test(name)) return false;
      return !!(await getJson(`https://registry.npmjs.org/${name.replace('/', '%2F')}/latest`));
    }
    if (eco === 'crates') {
      if (!CRATE_RE.test(name)) return false;
      return !!(await getJson(`https://crates.io/api/v1/crates/${encodeURIComponent(name)}`));
    }
    return false;
  });

  /** 클래스 이름(com.google.gson.Gson)으로 Maven Central 에서 라이브러리 후보 찾기 */
  ipcMain.handle('lib:mavenSearch', async (_e, cls: string) => {
    if (!/^[A-Za-z_][\w.]*$/.test(String(cls))) return [];
    const j = await getJson(`https://search.maven.org/solrsearch/select?q=${encodeURIComponent(`fc:"${cls}"`)}&rows=40&wt=json`);
    const docs: any[] = j?.response?.docs ?? [];
    // 같은 g:a 는 하나로 (가장 새 버전)
    const seen = new Map<string, Mvn & { n: number }>();
    for (const d of docs) {
      const key = `${d.g}:${d.a}`;
      const cur = seen.get(key);
      if (cur) cur.n++;
      else seen.set(key, { g: d.g, a: d.a, v: d.v, n: 1 });
    }
    // 최신 버전은 따로 확인
    const list = [...seen.values()].sort((x, y) => y.n - x.n);
    await Promise.all(
      list.slice(0, 3).map(async (m) => {
        const r = await getJson(`https://search.maven.org/solrsearch/select?q=${encodeURIComponent(`g:"${m.g}" AND a:"${m.a}"`)}&rows=1&wt=json`);
        const lv = r?.response?.docs?.[0]?.latestVersion;
        if (typeof lv === 'string' && !/alpha|beta|rc|snapshot|-M\d/i.test(lv)) m.v = lv;
      }),
    );
    return list.slice(0, 8).map(({ g, a, v }) => ({ g, a, v }));
  });

  /** jar 와 그 jar 가 쓰는 jar 들을 dir/lib 에 받는다 */
  ipcMain.handle('lib:mavenFetch', async (e, m: Mvn, dir: string) => {
    if (![m?.g, m?.a, m?.v].every((x) => MVN_RE.test(String(x)))) return { ok: false, message: '이름이 올바르지 않아요.' };
    const say = stream(e);
    const lib = path.join(dir, 'lib');
    const done = new Set<string>();
    const files: string[] = [];
    const queue: (Mvn & { depth: number })[] = [{ ...m, depth: 0 }];
    while (queue.length) {
      const cur = queue.shift()!;
      const key = `${cur.g}:${cur.a}`;
      if (done.has(key) || ![cur.g, cur.a, cur.v].every((x) => MVN_RE.test(x))) continue;
      done.add(key);
      const name = `${cur.a}-${cur.v}.jar`;
      const url = `https://repo1.maven.org/maven2/${cur.g.replace(/\./g, '/')}/${cur.a}/${cur.v}/${name}`;
      say(`Downloading ${cur.g}:${cur.a}:${cur.v}\n`);
      const ok = await download(url, path.join(lib, name));
      if (!ok) {
        say(`error: ${url} 를 받지 못했어요\n`);
        if (cur.depth === 0) return { ok: false, message: '라이브러리를 받지 못했어요. 인터넷 연결을 확인하세요.' };
        continue;
      }
      files.push(name);
      if (cur.depth < 4) for (const d of await pomDeps(cur)) queue.push({ ...d, depth: cur.depth + 1 });
    }
    say(`Successfully installed ${files.join(', ')}\n`);
    return { ok: true, files };
  });

  /** C/C++ 헤더 하나짜리 라이브러리를 dir/include/<경로> 에 받는다 */
  ipcMain.handle('lib:cppHeader', async (e, url: string, rel: string, dir: string) => {
    const allowed = /^https:\/\/(raw\.githubusercontent\.com|github\.com)\/[\w.-]+\/[\w.-]+\//.test(String(url));
    if (!allowed || !/^[\w+.-]+(\/[\w+.-]+)*$/.test(String(rel)) || rel.includes('..')) return { ok: false, message: '허용되지 않는 주소예요.' };
    stream(e)(`Downloading ${url}\n`);
    const ok = await download(url, path.join(dir, 'include', ...rel.split('/')));
    if (ok) stream(e)(`Successfully installed include/${rel}\n`);
    return ok ? { ok: true } : { ok: false, message: '받지 못했어요. 인터넷 연결을 확인하세요.' };
  });

  /** C/C++ 여러 파일짜리 라이브러리 (SDL2, raylib, GLFW, fmt, spdlog) 를 받아 include/ lib/ 에 넣는다 */
  ipcMain.handle('lib:cppPack', async (e, ids: string[], dir: string) => {
    const say = stream(e);
    const want: string[] = [];
    const addWithDeps = (id: string) => {
      const r = CPP_RECIPES[id];
      if (!r || want.includes(id)) return;
      for (const d of r.deps ?? []) addWithDeps(d);
      want.push(id);
    };
    for (const id of ids ?? []) addWithDeps(String(id));
    if (!want.length) return { ok: false, message: '모르는 라이브러리예요.' };
    let installed: string[] = [];
    try {
      installed = JSON.parse(await fs.readFile(path.join(dir, 'mini-libs.json'), 'utf8')).libs ?? [];
    } catch {}
    const arch = await gccArch();
    say(`gcc: ${arch}비트용\n`);
    for (const id of want) {
      if (installed.includes(id) && !(ids ?? []).includes(id)) continue; // 이미 있는 의존 라이브러리는 건너뜀
      const r = await installCppRecipe(id, dir, arch, say);
      if (!r.ok) return r;
    }
    await writeCppFlags(dir, want);
    const notes = [...new Set(want.map((x) => CPP_RECIPES[x].note).filter(Boolean))];
    return { ok: true, names: want.map((x) => CPP_RECIPES[x].name), note: notes.join(' ') };
  });

  /** node_modules/<패키지> 안의 타입 파일(.d.ts) 과 package.json (편집기가 import 를 이해하게) */
  ipcMain.handle('lib:dts', async (_e, pkgDir: string) => {
    const out: { path: string; text: string }[] = [];
    let total = 0;
    const walk = async (d: string, depth: number) => {
      if (depth > 6 || out.length > 600 || total > 12_000_000) return;
      let list: import('fs').Dirent[] = [];
      try {
        list = await fs.readdir(d, { withFileTypes: true });
      } catch {
        return;
      }
      for (const x of list) {
        const p = path.join(d, x.name);
        if (x.isDirectory()) {
          if (x.name !== 'node_modules' && !x.name.startsWith('.')) await walk(p, depth + 1);
        } else if (/\.d\.[cm]?ts$/.test(x.name) || (depth === 0 && x.name === 'package.json')) {
          try {
            const text = await fs.readFile(p, 'utf8');
            total += text.length;
            out.push({ path: p, text });
          } catch {}
        }
      }
    };
    if (path.basename(path.dirname(pkgDir)) !== 'node_modules' && path.basename(path.dirname(path.dirname(pkgDir))) !== 'node_modules') return [];
    await walk(pkgDir, 0);
    return out;
  });

  /** Cargo.toml 이 없는 폴더에서 rs 파일 하나를 cargo 프로젝트로 만든다 */
  ipcMain.handle('lib:cargoInit', async (_e, dir: string, file: string) => {
    const toml = path.join(dir, 'Cargo.toml');
    try {
      await fs.access(toml);
      return { ok: true };
    } catch {}
    const stem = path.basename(file).replace(/\.rs$/i, '');
    const crate = (path.basename(dir).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[^a-z]+/, '') || 'my-app').slice(0, 40);
    const bin = stem.replace(/[^A-Za-z0-9_-]+/g, '_') || 'main';
    const text = `[package]\nname = "${crate}"\nversion = "0.1.0"\nedition = "2021"\n\n[[bin]]\nname = "${bin}"\npath = "${path.basename(file).replace(/"/g, '')}"\n\n[dependencies]\n`;
    try {
      await fs.writeFile(toml, text, 'utf8');
      return { ok: true, created: true };
    } catch (err) {
      return { ok: false, message: String(err) };
    }
  });
}
