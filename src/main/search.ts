// 폴더 전체 검색 / 바꾸기, 파일 목록 (Ctrl+P 용)
import { IpcMain } from 'electron';
import * as path from 'path';
import { promises as fs } from 'fs';

export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
  include: string; // 쉼표로 구분한 glob (예: *.ts, src)
  exclude: string;
}

export interface SearchMatch {
  line: number; // 1부터
  col: number; // 1부터 (UTF-16 기준, Monaco 와 같음)
  length: number;
  text: string; // 해당 줄 전체
}

const ALWAYS_SKIP = new Set(['.git', 'node_modules', '.svn', '.hg']);
const MAX_FILE_SIZE = 2 * 1024 * 1024;
const MAX_MATCHES = 5000;
const MAX_LIST = 50000;

export function buildRegex(query: string, o: SearchOptions): RegExp {
  let src = o.regex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  let flags = 'g' + (o.caseSensitive ? '' : 'i');
  if (o.wholeWord) {
    // 한글도 단어로 취급하기 위해 유니코드 경계를 쓴다.
    src = `(?<![\\p{L}\\p{N}_])(?:${src})(?![\\p{L}\\p{N}_])`;
    flags += 'u';
  }
  return new RegExp(src, flags);
}

/** 간단한 glob: *, **, ? 지원. 슬래시가 없으면 경로의 아무 부분(파일/폴더 이름)과 비교 */
function globMatcher(patterns: string): ((rel: string) => boolean) | null {
  const list = patterns
    .split(',')
    .map((p) => p.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/$/, ''))
    .filter(Boolean);
  if (list.length === 0) return null;
  const toRe = (g: string) =>
    new RegExp(
      '^' +
        g
          .replace(/[.+^${}()|[\]]/g, '\\$&')
          .replace(/\*\*\/?/g, '\u0000')
          .replace(/\*/g, '[^/]*')
          .replace(/\?/g, '[^/]')
          .replace(/\u0000/g, '.*') +
        '$',
      'i',
    );
  const tests = list.map((g) => {
    const re = toRe(g);
    if (g.includes('/')) return (rel: string) => re.test(rel) || rel.toLowerCase().startsWith(g.toLowerCase() + '/');
    return (rel: string) => rel.split('/').some((seg) => re.test(seg));
  });
  return (rel) => tests.some((t) => t(rel));
}

/** 폴더 안의 파일을 하나씩 돌려준다 (rel 은 / 구분 상대 경로). */
async function* walk(root: string, isCancelled: () => boolean, dir = root): AsyncGenerator<{ abs: string; rel: string }> {
  let entries;
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const e of entries) {
    if (isCancelled()) return;
    if (ALWAYS_SKIP.has(e.name)) continue;
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) yield* walk(root, isCancelled, abs);
    else if (e.isFile()) yield { abs, rel: path.relative(root, abs).replace(/\\/g, '/') };
  }
}

async function readText(abs: string): Promise<string | null> {
  try {
    const st = await fs.stat(abs);
    if (st.size > MAX_FILE_SIZE) return null;
    const buf = await fs.readFile(abs);
    if (buf.subarray(0, 8000).includes(0)) return null; // 바이너리 파일
    return buf.toString('utf8');
  } catch {
    return null;
  }
}

let searchSeq = 0;

export function registerSearch(ipcMain: IpcMain) {
  ipcMain.handle('search:run', async (_e, root: string, query: string, o: SearchOptions) => {
    const seq = ++searchSeq;
    const cancelled = () => seq !== searchSeq;
    let re: RegExp;
    try {
      re = buildRegex(query, o);
    } catch (err) {
      return { error: `정규식 오류: ${(err as Error).message}` };
    }
    const inc = globMatcher(o.include);
    const exc = globMatcher(o.exclude);

    const files: { path: string; rel: string; matches: SearchMatch[] }[] = [];
    let total = 0;
    let truncated = false;

    for await (const f of walk(root, cancelled)) {
      if (inc && !inc(f.rel)) continue;
      if (exc && exc(f.rel)) continue;
      const text = await readText(f.abs);
      if (text === null) continue;
      if (cancelled()) return { cancelled: true };

      const matches: SearchMatch[] = [];
      const lines = text.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i];
        re.lastIndex = 0;
        let m: RegExpExecArray | null;
        while ((m = re.exec(line))) {
          if (m[0].length === 0) {
            re.lastIndex++; // 빈 매치에서 무한 반복 방지
            continue;
          }
          matches.push({ line: i + 1, col: m.index + 1, length: m[0].length, text: line });
          if (++total >= MAX_MATCHES) break;
        }
        if (total >= MAX_MATCHES) break;
      }
      if (matches.length) files.push({ path: f.abs, rel: f.rel, matches });
      if (total >= MAX_MATCHES) {
        truncated = true;
        break;
      }
    }
    if (cancelled()) return { cancelled: true };
    return { files, total, truncated };
  });

  ipcMain.handle('search:cancel', () => {
    searchSeq++;
  });

  // 파일 하나에서 모두 바꾸기 (디스크에 바로 쓴다)
  ipcMain.handle('search:replaceInFile', async (_e, abs: string, query: string, o: SearchOptions, replacement: string) => {
    const text = await readText(abs);
    if (text === null) return 0;
    const re = buildRegex(query, o);
    let count = 0;
    const out = text.replace(re, (...args) => {
      count++;
      if (!o.regex) return replacement;
      // 정규식 모드에서는 $1, $& 같은 치환 패턴을 지원
      return args[0].replace(new RegExp(re.source, re.flags.replace('g', '')), replacement);
    });
    if (count) await fs.writeFile(abs, out, 'utf8');
    return count;
  });

  ipcMain.handle('search:listFiles', async (_e, root: string) => {
    const out: string[] = [];
    for await (const f of walk(root, () => out.length >= MAX_LIST)) out.push(f.rel);
    return out;
  });
}
