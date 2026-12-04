// Python 말고 다른 언어도 라이브러리를 바로 설치하게 한다.
//   - 터미널에 "모듈이 없다" 오류가 나오면 터미널 위에 [📦 설치] 줄을 띄운다 (errhelp.ts 의 풀이 줄을 같이 씀)
//   - 편집기에서 import 오류(💡)에도 설치 빠른 수정을 보여 준다
// 언어별 방법
//   JavaScript/TypeScript  npm install          (package.json 이 있는 폴더, 없으면 파일 폴더)
//   Go                     go get               (go.mod 가 없으면 go mod init 부터)
//   Rust                   cargo add            (Cargo.toml 이 없으면 만들어 준다)
//   Java                   Maven Central jar → lib/  (▶ 실행이 java -cp "lib/*" 로 읽는다)
//   C/C++                  헤더 하나짜리 라이브러리 → include/  (▶ 실행이 -I include 로 읽는다)

type LibLang = 'node' | 'go' | 'rust' | 'java' | 'cpp';

interface LibNeed {
  lang: LibLang;
  names: string[]; // npm 이름 / Go 패키지 경로 / crate / Java 패키지 / C 헤더
  file: string | null; // 오류가 난 파일 (터미널에 나온 그대로, 상대 경로일 수 있음)
  line?: number;
  noProject?: boolean; // go.mod 가 없다는 오류
  tidy?: boolean; // go.sum 만 빠짐 → go mod tidy
  key: string;
  text: string;
}

const LIB_LABEL: Record<LibLang, string> = { node: 'npm', go: 'Go', rust: 'Cargo', java: 'Maven', cpp: 'C/C++' };

// ---------- 이름 정리 ----------

const NODE_BUILTINS = new Set(
  'assert async_hooks buffer child_process cluster console constants crypto dgram diagnostics_channel dns domain events fs http http2 https inspector module net os path perf_hooks process punycode querystring readline repl stream string_decoder sys test timers tls trace_events tty url util v8 vm wasi worker_threads zlib'.split(' '),
);

/** import 'lodash/fp' → lodash, '@a/b/c' → @a/b. 내 파일·내장 모듈이면 null */
function npmNameOf(spec: string): string | null {
  if (!spec || /^[./\\]|^[A-Za-z]:|^node:|^(https?|file|data):/.test(spec)) return null;
  const parts = spec.split('/');
  const name = spec.startsWith('@') ? parts.slice(0, 2).join('/') : parts[0];
  if (NODE_BUILTINS.has(name.replace(/\/.*$/, ''))) return null;
  return /^(@[a-z0-9][\w.~-]*\/)?[a-z0-9][\w.~-]*$/.test(name) ? name : null;
}

/** Go 표준 라이브러리는 첫 부분에 점이 없다 (fmt, net/http) */
const goIsStd = (p: string) => !p.split('/')[0].includes('.');

const RUST_SKIP = new Set(['std', 'core', 'alloc', 'crate', 'self', 'super', 'proc_macro', 'test']);

// ---------- 터미널 오류 찾기 ----------

/** 터미널 마지막 화면에서 "라이브러리가 없다" 오류를 찾는다 (가장 최근 것) */
function libFindError(lines: string[]): LibNeed | null {
  const from = Math.max(0, lines.length - 80);
  for (let i = lines.length - 1; i >= from; i--) {
    const l = lines[i];
    let m: RegExpMatchArray | null;

    // Node: Error: Cannot find module 'axios'  /  [ERR_MODULE_NOT_FOUND]: Cannot find package 'axios' imported from C:\a.mjs
    if ((m = l.match(/Cannot find (?:module|package) ['"]([^'"]+)['"](?: (?:imported )?from ['"]?(.+?)['"]?)?\s*$/) ?? l.match(/Could not resolve: "([^"]+)"/))) {
      const name = npmNameOf(m[1]);
      if (!name) continue;
      let file = m[2]?.trim() ?? null;
      if (!file) {
        const req = lines.slice(i + 1, i + 6).find((x) => /^- .+\.[cm]?[jt]sx?$/.test(x.trim()));
        if (req) file = req.trim().slice(2);
      }
      return { lang: 'node', names: [name], file, key: `node:${i}:${l}`, text: lines.slice(i, i + 6).join('\n') };
    }

    // Go: main.go:4:2: no required module provides package github.com/fatih/color; to add it: ...
    if ((m = l.match(/^(.+?\.go):(\d+):\d+: (?:no required module provides package|missing go\.sum entry for module providing package) ([^\s;:(]+)/))) {
      // 같은 덩어리의 다른 줄도 모은다
      let s = i;
      while (s > from && /\.go:\d+:\d+: (no required module|missing go\.sum)/.test(lines[s - 1])) s--;
      let e = i;
      while (e + 1 < lines.length && /\.go:\d+:\d+: (no required module|missing go\.sum)/.test(lines[e + 1])) e++;
      const block = lines.slice(s, e + 1);
      const names = [...new Set(block.map((x) => x.match(/package ([^\s;:(]+)/)?.[1]).filter((x): x is string => !!x && !goIsStd(x)))];
      if (!names.length) continue;
      return {
        lang: 'go',
        names,
        file: lines[s].match(/^(.+?\.go):/)?.[1] ?? m[1],
        line: Number(lines[s].match(/\.go:(\d+):/)?.[1] ?? m[2]),
        noProject: block.some((x) => /go\.mod file not found/.test(x)),
        tidy: block.every((x) => /missing go\.sum/.test(x)),
        key: `go:${s}:${block.join('|')}`,
        text: block.join('\n'),
      };
    }
    if ((m = l.match(/package ([\w.\/-]+) is not in (?:std|GOROOT)/)) && !goIsStd(m[1])) {
      const file = lines.slice(Math.max(0, i - 3), i + 1).join(' ').match(/([^\s:]+\.go)\b/)?.[1] ?? null;
      return { lang: 'go', names: [m[1]], file, noProject: true, key: `go:${i}:${l}`, text: l };
    }

    // Rust: error[E0432]: unresolved import `rand` / E0433 use of undeclared crate or module `rand` / E0463 can't find crate for `rand`
    if ((m = l.match(/^error\[E04(?:32|33|63)\]: (?:unresolved import|failed to resolve: use of (?:undeclared|unresolved) (?:crate or module|module or unlinked crate)|can't find crate for) `(\w+)/))) {
      // 같은 실행에서 나온 다른 crate 도 모은다
      const names = new Set<string>();
      let file: string | null = null;
      let line: number | undefined;
      for (let j = Math.max(from, i - 60); j < lines.length; j++) {
        const x = lines[j].match(/^error\[E04(?:32|33|63)\]: .*?`(\w+)/);
        if (x && !RUST_SKIP.has(x[1])) {
          names.add(x[1]);
          const at = lines.slice(j + 1, j + 4).join('\n').match(/--> (.+?\.rs):(\d+):\d+/);
          if (at && !file) [file, line] = [at[1].trim(), Number(at[2])];
        }
      }
      if (!names.size) continue;
      return { lang: 'rust', names: [...names], file, line, key: `rust:${i}:${l}`, text: lines.slice(i, i + 6).join('\n') };
    }

    // Java: Main.java:1: error: package com.google.gson does not exist
    if ((m = l.match(/^(.+?\.java):(\d+): error: package ([\w.]+) does not exist/))) {
      const names = new Set<string>([m[3]]);
      for (let j = Math.max(from, i - 40); j < lines.length; j++) {
        const x = lines[j].match(/\.java:\d+: error: package ([\w.]+) does not exist/);
        if (x) names.add(x[1]);
      }
      return { lang: 'java', names: [...names], file: m[1], line: Number(m[2]), key: `java:${i}:${l}`, text: lines.slice(i, i + 3).join('\n') };
    }

    // C/C++: main.cpp:1:10: fatal error: nlohmann/json.hpp: No such file or directory
    if ((m = l.match(/^(.+?\.(?:c|cc|cpp|cxx|c\+\+|h|hh|hpp|hxx)):(\d+):\d+: fatal error: (.+?): No such file or directory/i))) {
      return { lang: 'cpp', names: [m[3].trim()], file: m[1], line: Number(m[2]), key: `cpp:${i}:${l}`, text: l };
    }
  }
  return null;
}

// ---------- C/C++: 받을 수 있는 헤더 하나짜리 라이브러리 ----------

interface CppHeader { lib: string; url: string; note?: string }
const STB = (f: string): CppHeader => ({
  lib: 'stb',
  url: `https://raw.githubusercontent.com/nothings/stb/master/${f}`,
  note: `한 파일에서만 #include 위에 #define ${f.replace(/\.h$/, '').toUpperCase()}_IMPLEMENTATION 을 써 주세요.`,
});
const CPP_HEADERS: Record<string, CppHeader> = {
  'nlohmann/json.hpp': { lib: 'nlohmann/json', url: 'https://github.com/nlohmann/json/releases/latest/download/json.hpp' },
  'json.hpp': { lib: 'nlohmann/json', url: 'https://github.com/nlohmann/json/releases/latest/download/json.hpp' },
  'stb_image.h': STB('stb_image.h'),
  'stb_image_write.h': STB('stb_image_write.h'),
  'stb_truetype.h': STB('stb_truetype.h'),
  'stb_ds.h': STB('stb_ds.h'),
  'doctest.h': { lib: 'doctest', url: 'https://raw.githubusercontent.com/doctest/doctest/master/doctest/doctest.h' },
  'doctest/doctest.h': { lib: 'doctest', url: 'https://raw.githubusercontent.com/doctest/doctest/master/doctest/doctest.h' },
  'catch.hpp': { lib: 'Catch2 (v2)', url: 'https://raw.githubusercontent.com/catchorg/Catch2/v2.x/single_include/catch2/catch.hpp' },
  'catch2/catch.hpp': { lib: 'Catch2 (v2)', url: 'https://raw.githubusercontent.com/catchorg/Catch2/v2.x/single_include/catch2/catch.hpp' },
  'cxxopts.hpp': { lib: 'cxxopts', url: 'https://raw.githubusercontent.com/jarro2783/cxxopts/master/include/cxxopts.hpp' },
  'argparse/argparse.hpp': { lib: 'argparse', url: 'https://raw.githubusercontent.com/p-ranav/argparse/master/include/argparse/argparse.hpp' },
  'toml.hpp': { lib: 'toml++', url: 'https://raw.githubusercontent.com/marzer/tomlplusplus/master/toml.hpp' },
  'magic_enum.hpp': { lib: 'magic_enum', url: 'https://raw.githubusercontent.com/Neargye/magic_enum/master/include/magic_enum/magic_enum.hpp' },
  'magic_enum/magic_enum.hpp': { lib: 'magic_enum', url: 'https://raw.githubusercontent.com/Neargye/magic_enum/master/include/magic_enum/magic_enum.hpp' },
  'termcolor/termcolor.hpp': { lib: 'termcolor', url: 'https://raw.githubusercontent.com/ikalnytskyi/termcolor/master/include/termcolor/termcolor.hpp' },
};

// 파일이 여러 개인 라이브러리 (main/libs.ts 의 CPP_RECIPES 가 받는다)
const CPP_PACK_NAMES: Record<string, string> = { sdl2: 'SDL2', sdl2_image: 'SDL2_image', sdl2_ttf: 'SDL2_ttf', sdl2_mixer: 'SDL2_mixer', raylib: 'raylib', glfw: 'GLFW', fmt: 'fmt', spdlog: 'spdlog' };
function cppPackFor(h: string): string | null {
  const m = h.replace(/\\/g, '/');
  if (/^(SDL2\/)?SDL\.h$/.test(m)) return 'sdl2';
  if (/^(SDL2\/)?SDL_image\.h$/.test(m)) return 'sdl2_image';
  if (/^(SDL2\/)?SDL_ttf\.h$/.test(m)) return 'sdl2_ttf';
  if (/^(SDL2\/)?SDL_mixer\.h$/.test(m)) return 'sdl2_mixer';
  if (/^SDL2\/SDL_\w+\.h$/.test(m)) return 'sdl2';
  if (/^(raylib|raymath|rlgl)\.h$/.test(m)) return 'raylib';
  if (/^GLFW\/glfw3(native)?\.h$/.test(m)) return 'glfw';
  if (/^fmt\/\w+\.h$/.test(m)) return 'fmt';
  if (/^spdlog\/[\w/]+\.h$/.test(m)) return 'spdlog';
  return null;
}

// ---------- 설명 ----------

function libExplain(n: LibNeed): string {
  const list = n.names.map((x) => `'${x}'`).join(', ');
  switch (n.lang) {
    case 'node':
      return `${list} 라이브러리가 설치되어 있지 않아요. 설치 버튼을 누르면 이 프로젝트의 패키지 관리자(npm·bun·pnpm·yarn)로 설치해요.`;
    case 'go':
      if (n.tidy) return `${list} 의 기록(go.sum)이 빠져 있어요. 정리 버튼을 누르면 go mod tidy 로 채워요.`;
      return n.noProject
        ? `${list} 을(를) 쓰려면 go.mod 가 필요해요. 설치 버튼을 누르면 go.mod 를 만들고 go get 으로 받아요.`
        : `${list} 이(가) 설치되어 있지 않아요. 설치 버튼을 누르면 go get 으로 받아요.`;
    case 'rust':
      return `${list} crate 가 프로젝트에 없어요. 설치 버튼을 누르면 cargo add 로 Cargo.toml 에 넣어요.`;
    case 'java':
      return `${list} 패키지가 없어요. 설치 버튼을 누르면 Maven 에서 jar 를 받아 lib 폴더에 넣어요.`;
    case 'cpp': {
      const h = CPP_HEADERS[n.names[0]];
      const pack = cppPackFor(n.names[0]);
      if (pack) return `${list} 헤더가 없어요. 설치 버튼을 누르면 ${CPP_PACK_NAMES[pack]} 를 받아 include·lib 폴더에 넣고 빌드 옵션도 맞춰요.`;
      return h
        ? `${list} 헤더가 없어요. 설치 버튼을 누르면 ${h.lib} 를 받아 include 폴더에 넣어요.`
        : `${list} 헤더를 찾지 못했어요. 이 라이브러리는 자동 설치를 지원하지 않아요. 직접 설치하거나 AI 에게 물어보세요.`;
    }
  }
}

const libCanInstall = (n: LibNeed) => n.lang !== 'cpp' || n.names.every((h) => CPP_HEADERS[h] || cppPackFor(h));

// ---------- 설치 ----------

/** 설치 창(packages.ts)을 같이 쓰는 작업 실행 */
async function libTask(title: string, first: string, work: () => Promise<{ ok: boolean; message?: string; done?: string }>, after?: { label: string; fn: () => void }) {
  if (pkgBusy) {
    toast(`다른 작업 중입니다: ${pkgBusy}`);
    pkgTask.hidden = false;
    return false;
  }
  pkgBusy = title;
  pkgRenderBusy();
  pkgTaskStart(title, first);
  let r: { ok: boolean; message?: string; done?: string };
  try {
    r = await work();
  } catch (e) {
    r = { ok: false, message: String(e) };
  }
  pkgBusy = null;
  pkgRenderBusy();
  if (r.ok) pkgTaskDone(true, title.replace(/ 중…$/, ' 완료'), r.done ?? '설치했어요.', after);
  else pkgTaskDone(false, title.replace(/ 중…$/, ' 실패'), r.message ?? '실패했어요.');
  return r.ok;
}

/** 설치할 폴더: 프로젝트 파일이 있는 위쪽 폴더, 없으면 파일 폴더 */
async function libProjectDir(file: string, marker: string): Promise<string | null> {
  return extFindUp(file, marker);
}

async function libInstall(lang: LibLang, names: string[], file: string, after?: { label: string; fn: () => void }): Promise<boolean> {
  names = [...new Set(names)].filter(Boolean);
  if (!names.length) return false;
  const dir = dirName(file);
  const list = names.join(', ');

  if (lang === 'node') {
    const { pm, dir: proj } = await libNodePm(file);
    if (!(await libNodePmReady(pm, proj))) return false;
    const ok = await libTask(`${list} 설치 중…`, `${pm} 으로 설치를 시작합니다… (${baseName(proj)} 폴더)`, async () => {
      const r = await ipc.libRun(pm, pm === 'npm' ? ['install', ...names] : ['add', ...names], proj);
      return { ...r, done: `${pm} 으로 node_modules 에 설치하고 package.json 에 적었어요.` };
    }, after);
    if (ok) libReloadAllTypes();
    return ok;
  }

  if (lang === 'go') {
    let proj = await libProjectDir(file, 'go.mod');
    if (!proj) {
      const ok = await ipc.confirm(`'${baseName(dir)}' 폴더에 go.mod 를 만들까요?`, 'Go 는 라이브러리를 쓰려면 go.mod(프로젝트 파일)가 있어야 해요.\n만든 뒤에는 ▶ 실행이 이 폴더 전체(go run .)를 실행해요.', '만들고 설치');
      if (!ok) return false;
    }
    return libTask(`${list} 설치 중…`, 'go 로 받는 중…', async () => {
      if (!proj) {
        const mod = baseName(dir).toLowerCase().replace(/[^a-z0-9._~-]+/g, '-').replace(/^[^a-z0-9]+/, '') || 'app';
        const init = await ipc.libRun('go', ['mod', 'init', mod], dir);
        if (!init.ok) return init;
        proj = dir;
      }
      const r = await ipc.libRun('go', ['get', ...names], proj);
      if (!r.ok) return r;
      return { ok: true, done: 'go.mod 에 적고 받았어요.' };
    }, after);
  }

  if (lang === 'rust') {
    let proj = await libProjectDir(file, 'Cargo.toml');
    if (!proj) {
      const ok = await ipc.confirm(
        `'${baseName(dir)}' 폴더에 Cargo.toml 을 만들까요?`,
        `Rust 는 crate 를 쓰려면 Cargo 프로젝트가 필요해요.\n'${baseName(file)}' 을(를) 실행 파일로 하는 Cargo.toml 을 만들고, 앞으로 ▶ 실행은 cargo run 으로 해요.`,
        '만들고 설치',
      );
      if (!ok) return false;
    }
    return libTask(`${list} 설치 중…`, 'cargo add 하는 중…', async () => {
      if (!proj) {
        const init = await ipc.libCargoInit(dir, file);
        if (!init.ok) return init;
        proj = dir;
      }
      const r = await ipc.libRun('cargo', ['add', ...names], proj);
      return { ...r, done: 'Cargo.toml 에 넣었어요. 처음 실행할 때 내려받아요.' };
    }, after);
  }

  if (lang === 'java') {
    // 패키지 이름 → 파일의 import 에서 클래스 이름 → Maven 에서 검색 → jar 받기 (찾는 동안에도 설치 창을 보여 준다)
    const code = (await errReadCode(file)) ?? '';
    const step = (t: string) => (ptQ('.pt-step').textContent = t);
    return libTask(`${list} 설치 중…`, 'Maven Central 에서 찾는 중… (10~30초)', async () => {
      const picks: { g: string; a: string; v: string }[] = [];
      for (const pkg of names) {
        const cls = javaClassFor(code, pkg);
        if (!cls) return { ok: false, message: `'${pkg}' 의 클래스 이름을 찾지 못했어요. import ${pkg}.클래스이름; 처럼 정확히 써 주세요.` };
        step(`Maven Central 에서 '${cls}' 찾는 중… (10~30초)`);
        const found = await ipc.libMavenSearch(cls);
        if (!found.length) return { ok: false, message: `Maven 에서 '${cls}' 를 가진 라이브러리를 찾지 못했어요.` };
        const ranked = javaRank(found, pkg);
        let pick = ranked[0];
        if (ranked.length > 1 && javaScore(ranked[0], pkg) === javaScore(ranked[1], pkg)) {
          const opts = ranked.slice(0, 3);
          const i = await ipc.choose(`'${cls}' 를 가진 라이브러리가 여러 개예요.`, '어떤 걸 받을까요?', [...opts.map((x) => `${x.g}:${x.a} ${x.v}`), '취소']);
          if (i < 0 || i >= opts.length) return { ok: false, message: '취소했어요.' };
          pick = opts[i];
        }
        picks.push(pick);
      }
      const files: string[] = [];
      for (const p of picks) {
        step(`내려받는 중: ${p.g}:${p.a}:${p.v}`);
        const r = await ipc.libMavenFetch(p, dir);
        if (!r.ok) return r;
        files.push(...(r.files ?? []));
      }
      return { ok: true, done: `lib 폴더에 jar ${files.length}개를 넣었어요 (${picks.map((p) => `${p.a} ${p.v}`).join(', ')}). ▶ 실행이 자동으로 읽어요.` };
    }, after);
  }

  if (lang === 'cpp') {
    const packs = [...new Set(names.map(cppPackFor).filter((x): x is string => !!x))];
    const ok = names.filter((h) => CPP_HEADERS[h] && !cppPackFor(h));
    if (packs.length) {
      const label = packs.map((x) => CPP_PACK_NAMES[x]).join(', ');
      const done = await libTask(`${label} 설치 중…`, 'GitHub 에서 MinGW 용 묶음을 받는 중… (몇 MB, 조금 걸려요)', async () => {
        const r = await ipc.libCppPack(packs, dir);
        if (!r.ok) return r;
        for (const h of ok) {
          const x = await ipc.libCppHeader(CPP_HEADERS[h].url, h, dir);
          if (!x.ok) return x;
        }
        return { ok: true, done: `include·lib 폴더에 넣고 빌드 옵션(mini-libs.json)을 적었어요. ${r.note ?? ''}`.trim() };
      }, after);
      return done;
    }
    if (!ok.length) {
      toast(`${list} 는 자동 설치를 지원하지 않는 라이브러리예요.`, 'error', 6000);
      return false;
    }
    const libs = [...new Set(ok.map((h) => CPP_HEADERS[h].lib))].join(', ');
    const done = await libTask(`${libs} 설치 중…`, '헤더 파일을 받는 중…', async () => {
      for (const h of ok) {
        const r = await ipc.libCppHeader(CPP_HEADERS[h].url, h, dir);
        if (!r.ok) return r;
      }
      await libCppFlags(dir);
      const notes = [...new Set(ok.map((h) => CPP_HEADERS[h].note).filter(Boolean))];
      return { ok: true, done: `include 폴더에 넣었어요. ${notes.join(' ')}`.trim() };
    }, after);
    return done;
  }
  return false;
}

/** clangd 가 include/ 를 찾게 compile_flags.txt 에 -Iinclude 를 넣는다 */
async function libCppFlags(dir: string) {
  const p = joinPath(dir, 'compile_flags.txt');
  let text = '';
  if ((await ipc.isDir(p)) === false) {
    try {
      text = await ipc.readFile(p);
    } catch {}
  }
  if (/^-I\s*include\s*$/m.test(text)) return;
  await ipc.writeFile(p, (text && !text.endsWith('\n') ? text + '\n' : text) + '-Iinclude\n');
}

// ---------- Java: 클래스 찾기 ----------

function javaClassFor(code: string, pkg: string): string | null {
  const esc = pkg.replace(/\./g, '\\.');
  const m = code.match(new RegExp(`^\\s*import\\s+(?:static\\s+)?(${esc}\\.[A-Z]\\w*)`, 'm'));
  if (m) return m[1];
  // 패키지 이름만 있으면(import x.y.*) 코드에서 쓴 대문자 이름으로 추측할 수 없으니 실패
  return null;
}

/** groupId 가 패키지 이름과 앞부분이 많이 같을수록 진짜일 가능성이 높다 (다른 jar 에 섞여 들어간 사본 거르기) */
function javaScore(m: { g: string; a: string }, pkg: string): number {
  const p = pkg.split('.');
  const g = m.g.split('.');
  let n = 0;
  while (n < p.length && n < g.length && p[n] === g[n]) n++;
  if (p.includes(m.a) || m.a === p[p.length - 1]) n += 1;
  return n;
}
const javaRank = (list: { g: string; a: string; v: string }[], pkg: string) => [...list].sort((x, y) => javaScore(y, pkg) - javaScore(x, pkg));

// ---------- 터미널 위 설치 줄 ----------

function showLibBar(session: object, need: LibNeed, cwd: string | null) {
  const fakeErr = { type: LIB_LABEL[need.lang], message: need.names.join(', '), frames: [], text: need.text, key: need.key };
  errCurrent = { session, err: fakeErr };
  errBar.classList.remove('ok');
  errBar.replaceChildren();
  const file = errFilePath(need.file ?? undefined, cwd);

  const icon = document.createElement('span');
  icon.className = 'eh-icon';
  icon.textContent = '!';
  const body = document.createElement('div');
  body.className = 'eh-body';
  const title = document.createElement('div');
  title.className = 'eh-title';
  const b = document.createElement('b');
  b.textContent = '라이브러리 없음';
  title.append(b, document.createTextNode(' ' + libExplain(need)));
  body.append(title);
  if (need.file) {
    const sub = document.createElement('div');
    sub.className = 'eh-sub';
    sub.textContent = `${baseName(need.file)}${need.line ? ` ${need.line}줄` : ''}`;
    body.append(sub);
  }

  const acts = document.createElement('div');
  acts.className = 'eh-actions';
  const btn = (label: string, fn: () => void, primary = false) => {
    const x = document.createElement('button');
    x.textContent = label;
    if (primary) x.className = 'primary';
    x.onclick = fn;
    acts.append(x);
    return x;
  };
  const can = libCanInstall(need);
  if (can) {
    const label = need.lang === 'go' && need.tidy ? '🧹 go mod tidy' : `📦 ${need.names.length > 1 ? `${need.names.length}개 모두 설치` : `${need.names[0]} 설치`}`;
    const ib = btn(label, () => libBarInstall(session, need, file ?? (cwd ? joinPath(cwd, '_') : null), fakeErr), true);
    const where = file ?? (cwd ? joinPath(cwd, '_') : null);
    if (need.lang === 'node' && where) libNodePm(where).then((r) => errCurrent?.err === fakeErr && !ib.disabled && (ib.textContent = `${label} (${r.pm})`));
  }
  if (file && need.line) btn('그 줄로 이동', () => termOpenFileAt(file, need.line!, 1, cwd));
  btn('AI로 고치기 ✨', async () => {
    if (file && need.line) await termOpenFileAt(file, need.line, 1, cwd);
    const fence = '```';
    aiQuick(`프로그램을 실행했더니 이 오류가 났어:\n${fence}\n${need.text}\n${fence}\n필요한 라이브러리를 어떻게 설치하고 설정하는지 초보자도 알 수 있게 짧게 알려 줘.`);
  }, !can);
  const close = document.createElement('button');
  close.className = 'eh-close';
  close.textContent = '✕';
  close.title = '닫기';
  close.onclick = hideErrBar;
  errBar.append(icon, body, acts, close);
  errBar.hidden = false;
}

async function libBarInstall(session: object, need: LibNeed, file: string | null, err: PyErr) {
  if (!file) return toast('어느 폴더에 설치할지 모르겠어요. 파일을 열고 ▶ 로 다시 실행해 주세요.');
  const entry = file.endsWith('_') ? null : file;
  const rerun = entry
    ? {
        label: '▶ 다시 실행',
        fn: async () => {
          hideErrBar();
          await openPath(entry);
          commands['run-file']?.();
        },
      }
    : undefined;
  const acts = errBar.querySelector<HTMLElement>('.eh-actions');
  acts?.querySelectorAll('button').forEach((x) => (x.disabled = true));
  const first = acts?.querySelector<HTMLButtonElement>('button.primary');
  if (first) first.textContent = '⏳ 설치 중…';
  let ok: boolean;
  if (need.lang === 'go' && need.tidy) {
    const proj = (await extFindUp(file, 'go.mod')) ?? dirName(file);
    ok = await libTask('go mod tidy 중…', 'go.sum 을 채우는 중…', () => ipc.libRun('go', ['mod', 'tidy'], proj), rerun);
  } else ok = await libInstall(need.lang, need.names, file, rerun);
  if (errCurrent?.err !== err) return;
  if (!ok) {
    acts?.querySelectorAll('button').forEach((x) => (x.disabled = false));
    if (first) first.textContent = '📦 다시 설치';
    return;
  }
  errBar.classList.add('ok');
  errBar.querySelector('.eh-icon')!.textContent = '✓';
  errBar.querySelector<HTMLElement>('.eh-title')!.textContent = `설치했어요: ${need.names.join(', ')}`;
  const sub = errBar.querySelector<HTMLElement>('.eh-sub');
  if (sub) sub.textContent = '이제 다시 실행해 보세요.';
  acts?.replaceChildren();
  if (rerun && acts) {
    const x = document.createElement('button');
    x.className = 'primary';
    x.textContent = rerun.label;
    x.onclick = rerun.fn;
    acts.append(x);
  }
}

// ---------- 편집기 💡 빠른 수정 ----------

/** 편집기 진단 하나 → 설치할 이름 (없으면 null) */
async function libFromMarker(lang: LibLang, model: monaco.editor.ITextModel, m: monaco.editor.IMarkerData): Promise<string | null> {
  const code = String(typeof m.code === 'string' ? m.code : (m.code?.value ?? ''));
  const lineText = model.getLineContent(Math.min(m.startLineNumber, model.getLineCount()));
  const dir = model.uri.scheme === 'file' ? dirName(model.uri.fsPath) : rootFolder;
  if (lang === 'node') {
    if (!['2307', '2792'].includes(code) && !/Cannot find module/.test(m.message)) return null;
    const name = npmNameOf(m.message.match(/['"]([^'"]+)['"]/)?.[1] ?? '');
    if (!name) return null;
    if (dir && (await libNodeHas(dir, name))) return null;
    return (await ipc.libExists('npm', name)) ? name : null;
  }
  if (lang === 'go') {
    const p = m.message.match(/no required module provides package "?([\w.\/~-]+)"?/)?.[1] ?? m.message.match(/could not import ([\w.\/~-]+)/)?.[1];
    return p && !goIsStd(p) ? p : null;
  }
  if (lang === 'rust') {
    if (!/unresolved import|undeclared crate|unlinked crate|can't find crate|unresolved-import/.test(m.message + ' ' + code)) return null;
    const name = m.message.match(/`(\w+)/)?.[1] ?? lineText.match(/^\s*(?:pub\s+)?(?:use|extern\s+crate)\s+(\w+)/)?.[1];
    if (!name || RUST_SKIP.has(name)) return null;
    if (dir && ((await ipc.isDir(joinPath(dir, `${name}.rs`))) === false || (await ipc.isDir(joinPath(dir, name))) === true)) return null;
    return (await ipc.libExists('crates', name)) ? name : null;
  }
  if (lang === 'java') {
    if (!/The import .* cannot be resolved|package .* does not exist/.test(m.message)) return null;
    const imp = lineText.match(/^\s*import\s+(?:static\s+)?([\w.]+)\.([A-Z]\w*)/);
    if (!imp || /^java(x)?\.|^jdk\.|^sun\./.test(imp[1])) return null;
    return imp[1];
  }
  if (lang === 'cpp') {
    if (!/file not found|No such file/.test(m.message) && code !== 'pp_file_not_found') return null;
    const h = m.message.match(/'([^']+)'/)?.[1] ?? lineText.match(/#\s*include\s*[<"]([^>"]+)[>"]/)?.[1];
    return h && (CPP_HEADERS[h] || cppPackFor(h)) ? h : null;
  }
  return null;
}

/** node_modules/<name> 가 위쪽 어딘가에 있는지 */
async function libNodeHas(dir: string, name: string): Promise<boolean> {
  let d = dir;
  for (let i = 0; i < 10; i++) {
    if ((await ipc.isDir(joinPath(d, `node_modules\\${name.replace('/', '\\')}`))) === true) return true;
    const up = dirName(d);
    if (!up || up === d) break;
    d = up;
  }
  return false;
}

const LIB_MONACO: [string, LibLang][] = [
  ['javascript', 'node'],
  ['typescript', 'node'],
  ['go', 'go'],
  ['rust', 'rust'],
  ['java', 'java'],
  ['c', 'cpp'],
  ['cpp', 'cpp'],
];

monaco.editor.registerCommand('mini.libInstall', (_acc, lang: LibLang, names: string[], file: string) => libInstall(lang, names, file));
for (const [id, lang] of LIB_MONACO) {
  monaco.languages.registerCodeActionProvider(id, {
    async provideCodeActions(model, _range, context) {
      const actions: monaco.languages.CodeAction[] = [];
      if (model.uri.scheme !== 'file' || !context.markers.length) return { actions, dispose() {} };
      const file = model.uri.fsPath;
      const seen = new Set<string>();
      for (const m of context.markers) {
        const name = await libFromMarker(lang, model, m);
        if (!name || seen.has(name)) continue;
        seen.add(name);
        const via = lang === 'node' ? (await libNodePm(file)).pm : LIB_LABEL[lang];
        actions.push({
          title: `📦 '${name}' 설치 (${via})`,
          kind: 'quickfix',
          isPreferred: true,
          diagnostics: [m],
          command: { id: 'mini.libInstall', title: '라이브러리 설치', arguments: [lang, [name], file] },
        });
      }
      // 파일 전체에서 설치 안 된 게 여러 개면 "모두 설치"
      if (actions.length) {
        const all = new Set<string>();
        for (const m of monaco.editor.getModelMarkers({ resource: model.uri })) {
          const name = await libFromMarker(lang, model, m);
          if (name) all.add(name);
        }
        if (all.size > 1) {
          actions.unshift({
            title: `📦 이 파일에 필요한 라이브러리 모두 설치 (${all.size}개: ${[...all].join(', ')})`,
            kind: 'quickfix',
            isPreferred: true,
            diagnostics: [...context.markers],
            command: { id: 'mini.libInstall', title: '모두 설치', arguments: [lang, [...all], file] },
          });
          actions.forEach((a, i) => i > 0 && (a.isPreferred = false));
        }
      }
      return { actions, dispose() {} };
    },
  });
}

// ---------- JavaScript: 패키지 관리자 (npm / bun / pnpm / yarn) ----------

type NodePm = 'npm' | 'bun' | 'pnpm' | 'yarn';

/** 위쪽 폴더의 잠금 파일·package.json 으로 이 프로젝트가 쓰는 패키지 관리자를 알아낸다 */
async function libNodePm(file: string): Promise<{ pm: NodePm; dir: string }> {
  let dir = dirName(file);
  const has = async (n: string) => (await ipc.isDir(joinPath(dir, n))) === false;
  for (let i = 0; i < 8; i++) {
    if ((await has('bun.lock')) || (await has('bun.lockb'))) return { pm: 'bun', dir };
    if (await has('pnpm-lock.yaml')) return { pm: 'pnpm', dir };
    if (await has('yarn.lock')) return { pm: 'yarn', dir };
    if (await has('package-lock.json')) return { pm: 'npm', dir };
    if (await has('package.json')) {
      try {
        const pj = JSON.parse(await ipc.readFile(joinPath(dir, 'package.json')));
        const m = String(pj.packageManager ?? '').match(/^(npm|bun|pnpm|yarn)@/);
        return { pm: (m?.[1] as NodePm) ?? 'npm', dir };
      } catch {
        return { pm: 'npm', dir };
      }
    }
    if (rootFolder && samePath(dir, rootFolder)) break;
    const up = dirName(dir);
    if (!up || up === dir) break;
    dir = up;
  }
  return { pm: 'npm', dir: dirName(file) };
}

/** bun·pnpm·yarn 이 없으면 설치를 돕고 false */
async function libNodePmReady(pm: NodePm, dir: string): Promise<boolean> {
  if (pm === 'npm' || (await ipc.extCheckTool(pm, ['--version'])).ok) return true;
  if (pm === 'bun') {
    await extInstallTool({ id: 'javascript' } as ExtPack, { name: 'Bun', install: { winget: 'Oven-sh.Bun', url: 'https://bun.sh/', note: '이 프로젝트는 Bun 을 써요 (bun.lock).' } });
    return false;
  }
  const ok = await ipc.confirm(
    `이 프로젝트는 ${pm} 을(를) 쓰는데, 이 컴퓨터에서 찾지 못했어요.`,
    `npm 으로 ${pm} 을(를) 설치할까요? (npm install -g ${pm})\n터미널에서 설치하고, 끝나면 다시 설치 버튼을 눌러 주세요.`,
    `${pm} 설치`,
  );
  if (ok) await runInTerminal(`npm install -g ${pm}`, dir, `${pm} 설치`);
  return false;
}

// ---------- JavaScript/TypeScript: 설치한 패키지의 타입을 편집기에 알려 주기 ----------
// Monaco 의 TypeScript 는 디스크의 node_modules 를 못 읽어서, 설치해도 "모듈을 찾을 수 없음" 빨간 줄이 남는다.
// 그래서 import 한 패키지의 .d.ts 를 읽어 extraLib 로 넣어 준다. 타입이 없는 패키지는 any 로 선언한다.

const libExtra = new Map<string, string>(); // 파일 URI → 내용
const libTypeTried = new Set<string>(); // 확인한 패키지 폴더 (또는 '?' + 이름)
let libExtraTimer: number | undefined;

function libTsSetup() {
  const ts = (monaco.languages as any).typescript;
  if (!ts || (libTsSetup as any).done) return;
  (libTsSetup as any).done = true;
  for (const d of [ts.typescriptDefaults, ts.javascriptDefaults]) {
    d.setCompilerOptions({
      ...d.getCompilerOptions(),
      module: ts.ModuleKind.ESNext,
      moduleResolution: 100, // Bundler: package.json 의 exports 도 읽는다
      allowSyntheticDefaultImports: true,
      esModuleInterop: true,
      resolveJsonModule: true,
    });
  }
}

function libFlushExtra() {
  clearTimeout(libExtraTimer);
  libExtraTimer = window.setTimeout(() => {
    const ts = (monaco.languages as any).typescript;
    const libs = [...libExtra].map(([filePath, content]) => ({ filePath, content }));
    ts.typescriptDefaults.setExtraLibs(libs);
    ts.javascriptDefaults.setExtraLibs(libs);
  }, 150);
}

/** dir 에서 위로 올라가며 node_modules/<name> 폴더 */
async function libNodeFind(dir: string, name: string): Promise<string | null> {
  let d = dir;
  for (let i = 0; i < 12; i++) {
    const p = joinPath(d, `node_modules\\${name.replace('/', '\\')}`);
    if ((await ipc.isDir(p)) === true) return p;
    const up = dirName(d);
    if (!up || up === d) break;
    d = up;
  }
  return null;
}

/** 코드에서 import/require 하는 npm 패키지 이름들 */
function libNodeImports(code: string): string[] {
  const out = new Set<string>();
  const re = /\bfrom\s+['"]([^'"]+)['"]|\bimport\s+['"]([^'"]+)['"]|\brequire\(\s*['"]([^'"]+)['"]\s*\)|\bimport\(\s*['"]([^'"]+)['"]\s*\)/g;
  for (const m of code.matchAll(re)) {
    const n = npmNameOf(m[1] ?? m[2] ?? m[3] ?? m[4]);
    if (n) out.add(n);
  }
  return [...out];
}

async function libLoadPkgTypes(fromDir: string, name: string, depth: number): Promise<void> {
  const pkg = await libNodeFind(fromDir, name);
  if (!pkg) return;
  if (libTypeTried.has(pkg.toLowerCase())) return;
  libTypeTried.add(pkg.toLowerCase());
  const files = await ipc.libDts(pkg);
  const hasDts = files.some((f) => /\.d\.[cm]?ts$/.test(f.path));
  let pj: any = null;
  for (const f of files) {
    libExtra.set(monaco.Uri.file(f.path).toString(), f.text);
    if (f.path.endsWith('package.json'))
      try {
        pj = JSON.parse(f.text);
      } catch {}
  }
  if (!hasDts && !name.startsWith('@types/')) {
    const typesName = name.startsWith('@') ? `@types/${name.slice(1).replace('/', '__')}` : `@types/${name}`;
    if (await libNodeFind(fromDir, typesName)) await libLoadPkgTypes(fromDir, typesName, depth);
    else libExtra.set(`file:///__mini-code__/ambient/${encodeURIComponent(name)}.d.ts`, `declare module '${name}';\ndeclare module '${name}/*';\n`);
  }
  // 타입 파일이 다른 패키지를 import 하는 경우가 많아서 의존 패키지도 조금 읽는다
  if (depth < 2 && pj) {
    const deps = Object.keys({ ...(pj.dependencies ?? {}), ...(pj.peerDependencies ?? {}) }).slice(0, 25);
    for (const d of deps) await libLoadPkgTypes(pkg, d, depth + 1);
  }
}

async function libLoadTypesFor(model: monaco.editor.ITextModel) {
  if (model.isDisposed() || model.uri.scheme !== 'file') return;
  if (!['typescript', 'javascript'].includes(model.getLanguageId())) return;
  const names = libNodeImports(model.getValue());
  if (!names.length) return;
  libTsSetup();
  const before = libExtra.size;
  const dir = dirName(model.uri.fsPath);
  for (const n of names) await libLoadPkgTypes(dir, n, 0);
  if (libExtra.size !== before) libFlushExtra();
}

/** 새로 설치한 뒤: 아직 못 찾았던 패키지를 다시 찾는다 */
function libReloadAllTypes() {
  for (const k of [...libTypeTried]) libTypeTried.delete(k);
  for (const m of monaco.editor.getModels()) libLoadTypesFor(m);
}

{
  const watch = (m: monaco.editor.ITextModel) => {
    libLoadTypesFor(m);
    let t: number | undefined;
    m.onDidChangeContent(() => {
      clearTimeout(t);
      t = window.setTimeout(() => libLoadTypesFor(m), 1500);
    });
    m.onDidChangeLanguage(() => libLoadTypesFor(m));
  };
  monaco.editor.getModels().forEach(watch);
  monaco.editor.onDidCreateModel(watch);
}
