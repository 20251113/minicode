// 마크다운 미리보기 (Ctrl+Shift+V): 편집기 오른쪽에 렌더링 결과를 보여 주고, 입력하면 바로 갱신한다.
// 미리보기는 스크립트가 막힌 iframe(sandbox) 안에 그려서 문서 속 HTML 이 앱을 건드리지 못한다.

/** 미리보기가 되는 파일: 마크다운, SVG */
const isSvgModel = (m: monaco.editor.ITextModel) => /\.svg$/i.test(m.uri.path);
const isPreviewable = (m: monaco.editor.ITextModel) => m.getLanguageId() === 'markdown' || isSvgModel(m);

declare const marked: { parse(src: string, opts?: { gfm?: boolean; breaks?: boolean; async?: false }): string };

const mdPane = el('md-preview');
const mdFrame = el<HTMLIFrameElement>('md-frame');
const mdSplitter = el('md-splitter');
const mdTitle = mdPane.querySelector<HTMLElement>('.md-title')!;
let mdModel: monaco.editor.ITextModel | null = null;
let mdSubs: monaco.IDisposable[] = [];
let mdTimer: number | undefined;
let mdDocReady: Promise<Document> | null = null;

const MD_CSS = `
:root { color-scheme: var(--scheme); }
html, body { margin: 0; background: var(--bg); color: var(--fg); }
body { font: 14px/1.6 'Segoe UI', 'Malgun Gothic', sans-serif; padding: 16px 26px 60px; word-wrap: break-word; }
#c { max-width: 860px; }
h1, h2, h3, h4, h5, h6 { color: var(--strong); margin: 1.3em 0 0.6em; line-height: 1.25; font-weight: 600; }
h1 { font-size: 2em; padding-bottom: .3em; border-bottom: 1px solid var(--border); }
h2 { font-size: 1.5em; padding-bottom: .3em; border-bottom: 1px solid var(--border); }
h3 { font-size: 1.25em; }
#c > :first-child { margin-top: 0; }
a { color: var(--link); text-decoration: none; cursor: pointer; }
a:hover { text-decoration: underline; }
p, ul, ol, blockquote, pre, table { margin: 0 0 1em; }
ul, ol { padding-left: 2em; }
li + li { margin-top: .25em; }
code { font-family: Consolas, 'D2Coding', monospace; font-size: 90%; background: var(--code-bg); padding: .15em .4em; border-radius: 4px; }
pre { background: var(--code-bg); padding: 12px 16px; border-radius: 6px; overflow: auto; line-height: 1.45; }
pre code { background: none; padding: 0; font-size: 13px; }
pre { position: relative; }
.md-copy { position: absolute; top: 6px; right: 6px; padding: 2px 9px; font: 12px 'Segoe UI', 'Malgun Gothic', sans-serif; color: var(--fg); background: var(--bg); border: 1px solid var(--border); cursor: pointer; opacity: 0; transition: opacity .15s; }
pre:hover .md-copy, .md-copy.done { opacity: 1; }
blockquote { margin-left: 0; padding: 0 1em; color: var(--muted); border-left: 4px solid var(--border); }
table { border-collapse: collapse; display: block; overflow: auto; }
th, td { border: 1px solid var(--border); padding: 6px 13px; }
th { font-weight: 600; background: var(--code-bg); }
img { max-width: 100%; }
hr { border: none; border-top: 1px solid var(--border); margin: 24px 0; }
input[type=checkbox] { margin: 0 .4em 0 -1.3em; vertical-align: middle; }
li:has(> input[type=checkbox]) { list-style: none; }
`;

/** 미리보기 iframe 문서 (처음 한 번만 만든다) */
function mdDoc(): Promise<Document> {
  mdDocReady ??= new Promise((resolve) => {
    mdFrame.addEventListener(
      'load',
      () => {
        const doc = mdFrame.contentDocument!;
        doc.addEventListener('click', onMdClick);
        resolve(doc);
      },
      { once: true },
    );
    mdFrame.srcdoc =
      `<!doctype html><html><head><meta charset="utf-8"><base href="">` +
      `<style>${MD_CSS}</style><style id="tok"></style></head><body><article id="c"></article></body></html>`;
  });
  return mdDocReady;
}

/** 앱 테마 색을 미리보기에 전달 */
function mdApplyTheme(doc: Document) {
  const cs = getComputedStyle(document.documentElement);
  const v = (n: string) => cs.getPropertyValue(`--${n}`).trim();
  const s = doc.documentElement.style;
  s.setProperty('--bg', v('editor-bg'));
  s.setProperty('--fg', v('fg'));
  s.setProperty('--strong', v('fg-strong'));
  s.setProperty('--muted', v('muted'));
  s.setProperty('--link', v('link'));
  s.setProperty('--border', v('border'));
  s.setProperty('--code-bg', v('sidebar-bg'));
  s.setProperty('--scheme', document.documentElement.style.colorScheme || 'dark');
  // 코드 블록 색 (Monaco 가 만든 토큰 색 규칙을 그대로 복사)
  doc.getElementById('tok')!.textContent = document.querySelector('style.monaco-colors')?.textContent ?? '';
}

const slug = (s: string) =>
  s
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');

/** 코드 블록 언어 이름 → Monaco 언어 id */
function mdLangId(name: string) {
  const n = name.toLowerCase();
  const alias: Record<string, string> = { js: 'javascript', ts: 'typescript', py: 'python', sh: 'shell', bash: 'shell', 'c++': 'cpp', yml: 'yaml', ps1: 'powershell' };
  const want = alias[n] ?? n;
  return monaco.languages
    .getLanguages()
    .find((l) => l.id === want || l.aliases?.some((a) => a.toLowerCase() === want) || l.extensions?.includes('.' + want))?.id;
}

async function renderMd() {
  const model = mdModel;
  if (!model || model.isDisposed() || mdPane.hidden) return;
  const doc = await mdDoc();
  if (model !== mdModel) return;
  mdApplyTheme(doc);
  const base = doc.querySelector('base')!;
  base.href = monaco.Uri.file(dirName(model.uri.fsPath)).toString() + '/';

  let html: string;
  try {
    html = isSvgModel(model) ? model.getValue() : marked.parse(model.getValue(), { gfm: true, async: false });
  } catch (err) {
    html = `<pre>${String(err)}</pre>`;
  }
  const c = doc.getElementById('c')!;
  c.innerHTML = html;

  // 제목에 id 를 붙여 [목차](#제목) 링크가 동작하게
  const used = new Map<string, number>();
  c.querySelectorAll('h1, h2, h3, h4, h5, h6').forEach((h) => {
    let id = slug(h.textContent ?? '');
    const n = used.get(id) ?? 0;
    used.set(id, n + 1);
    if (n) id += `-${n}`;
    h.id = id;
  });
  // 코드 블록: 복사 버튼 (색칠하면 줄바꿈이 <br> 로 바뀌므로 원래 글자를 먼저 기억)
  c.querySelectorAll<HTMLElement>('pre').forEach((pre) => {
    const code = pre.querySelector('code');
    pre.dataset.src = (code ?? pre).textContent ?? '';
    const b = doc.createElement('button');
    b.className = 'md-copy';
    b.textContent = '복사';
    pre.append(b);
  });
  // 코드 블록 색칠
  c.querySelectorAll<HTMLElement>('pre code[class*="language-"]').forEach((code) => {
    const lang = /language-(\S+)/.exec(code.className)?.[1];
    const id = lang && mdLangId(lang);
    if (!id) return;
    monaco.editor.colorize(code.textContent ?? '', id, { tabSize: 4 }).then((h) => (code.innerHTML = h));
  });
}

function scheduleRenderMd() {
  clearTimeout(mdTimer);
  mdTimer = window.setTimeout(renderMd, 120);
}

/** 미리보기 안의 링크 클릭 */
function onMdClick(e: MouseEvent) {
  const copy = (e.target as Element).closest?.('.md-copy') as HTMLElement | null;
  if (copy) {
    const text = (copy.parentElement?.dataset.src ?? '').replace(/\n$/, '');
    ipc.clipboardWrite(text).then(() => {
      copy.textContent = '복사됨 ✓';
      copy.classList.add('done');
      setTimeout(() => {
        copy.textContent = '복사';
        copy.classList.remove('done');
      }, 1500);
    });
    return;
  }
  const a = (e.target as Element).closest?.('a');
  if (!a) return;
  e.preventDefault();
  const href = a.getAttribute('href') ?? '';
  const doc = mdFrame.contentDocument!;
  if (href.startsWith('#')) {
    const target = doc.getElementById(decodeURIComponent(href.slice(1)));
    target?.scrollIntoView({ behavior: 'smooth' });
  } else if (/^(https?:|mailto:)/i.test(href)) {
    ipc.openExternal(href);
  } else if (mdModel && href) {
    // 같은 폴더 기준 상대 경로 파일은 편집기로 연다.
    const rel = decodeURIComponent(href.split('#')[0]).replace(/\//g, '\\');
    const full = /^[a-zA-Z]:\\/.test(rel) ? rel : joinPath(dirName(mdModel.uri.fsPath), rel);
    const norm = full.split('\\').reduce<string[]>((acc, part) => {
      if (part === '..') acc.pop();
      else if (part !== '.' && part !== '') acc.push(part);
      return acc;
    }, []);
    openPath(norm.join('\\'));
  }
}

function bindMd(model: monaco.editor.ITextModel) {
  if (mdModel === model) return;
  mdSubs.forEach((d) => d.dispose());
  mdModel = model;
  const t = tabs.find((x) => x.model === model);
  mdTitle.textContent = `미리보기: ${t?.name ?? baseName(model.uri.fsPath)}`;
  mdSubs = [
    model.onDidChangeContent(scheduleRenderMd),
    model.onWillDispose(() => {
      mdModel = null;
      // 다른 마크다운 파일을 보고 있으면 그걸로, 아니면 닫는다.
      setTimeout(() => {
        const at = activeTab();
        if (at && isPreviewable(at.model)) bindMd(at.model);
        else closeMdPreview();
      });
    }),
  ];
  renderMd();
}

function openMdPreview(model: monaco.editor.ITextModel) {
  mdPane.hidden = false;
  mdSplitter.hidden = false;
  bindMd(model);
  renderMd();
  saveSession();
}

function closeMdPreview() {
  mdPane.hidden = true;
  mdSplitter.hidden = true;
  mdSubs.forEach((d) => d.dispose());
  mdSubs = [];
  mdModel = null;
  saveSession();
}

commands['md-preview'] = () => {
  const t = activeTab();
  const isMd = !!t && isPreviewable(t.model);
  if (!mdPane.hidden && (!isMd || t!.model === mdModel)) return closeMdPreview();
  if (!isMd) {
    if (t) toast('마크다운(.md)이나 SVG 파일에서 쓸 수 있습니다.');
    return;
  }
  openMdPreview(t!.model);
};
el('md-close').onclick = closeMdPreview;

// 다른 마크다운 탭으로 바꾸면 미리보기도 따라간다.
activeChanged.event(() => {
  if (mdPane.hidden) return;
  const t = activeTab();
  if (t && isPreviewable(t.model)) bindMd(t.model);
});

// 편집기를 스크롤하면 미리보기도 같은 비율로
eachEditor((ed) =>
  ed.onDidScrollChange((e) => {
    if (mdPane.hidden || ed.getModel() !== mdModel || !e.scrollTopChanged) return;
    const doc = mdFrame.contentDocument;
    const se = doc?.scrollingElement;
    if (!se) return;
    const max = ed.getScrollHeight() - ed.getLayoutInfo().height;
    const ratio = max > 0 ? e.scrollTop / max : 0;
    se.scrollTop = ratio * (se.scrollHeight - se.clientHeight);
  }),
);

// 테마가 바뀌면 (루트 스타일 변경) 미리보기 색도 다시
new MutationObserver(() => {
  if (!mdPane.hidden && mdFrame.contentDocument) mdDoc().then(mdApplyTheme);
}).observe(document.documentElement, { attributes: true, attributeFilter: ['style', 'data-theme'] });

// 경계선을 끌어서 너비 조절
mdSplitter.addEventListener('mousedown', (e) => {
  e.preventDefault();
  const area = el('editor-area').getBoundingClientRect();
  mdSplitter.classList.add('dragging');
  mdFrame.style.pointerEvents = 'none'; // iframe 위에서도 끌기가 끊기지 않게
  const move = (ev: MouseEvent) => {
    const w = Math.min(area.width - 200, Math.max(200, area.right - ev.clientX));
    mdPane.style.width = `${w}px`;
  };
  const up = () => {
    mdSplitter.classList.remove('dragging');
    mdFrame.style.pointerEvents = '';
    window.removeEventListener('mousemove', move);
    window.removeEventListener('mouseup', up);
  };
  window.addEventListener('mousemove', move);
  window.addEventListener('mouseup', up);
});
