// 터미널에 Python 오류(Traceback)가 나오면 터미널 위에 한국어 풀이 줄을 띄운다.
//   ⚠ ZeroDivisionError  0으로 나누려고 했어요.  boom.py 2줄   [그 줄로 이동] [AI로 고치기] [✕]
// ModuleNotFoundError 면 [패키지 설치] 버튼도 보여 준다.

interface PyErrFrame { file: string; line: number; func?: string }
interface PyErr { type: string; message: string; frames: PyErrFrame[]; text: string; key: string }

/** 오류 종류·메시지 → 초보자용 한국어 설명 */
function explainPyError(type: string, msg: string): string {
  let m: RegExpMatchArray | null;
  switch (type) {
    case 'ZeroDivisionError':
      return '0으로 나누려고 했어요. 나누는 수가 0이 되는 경우를 확인하세요.';
    case 'NameError':
      if ((m = msg.match(/name '(.+?)' is not defined/)))
        return `'${m[1]}'라는 이름이 없어요. 오타가 있거나, 변수를 만들기 전에 썼거나, import 를 빠뜨렸을 수 있어요.`;
      return '정의되지 않은 이름을 썼어요.';
    case 'UnboundLocalError':
      return '함수 안에서 변수에 값을 넣기 전에 먼저 읽었어요. 바깥 변수를 바꾸려면 global 이 필요할 수 있어요.';
    case 'ModuleNotFoundError':
      if ((m = msg.match(/No module named '(.+?)'/))) return `'${m[1]}' 모듈이 설치되어 있지 않아요. 옆의 설치 버튼을 누르세요.`;
      return '모듈을 찾지 못했어요.';
    case 'ImportError':
      if ((m = msg.match(/cannot import name '(.+?)'/))) return `'${m[1]}'을(를) 가져올 수 없어요. 이름이 틀렸거나 그 버전에는 없는 기능이에요. 파일끼리 서로 import 하는(순환 import) 경우도 있어요.`;
      return '가져오기(import)에 실패했어요.';
    case 'TypeError':
      if ((m = msg.match(/unsupported operand type\(s\) for (.+?): '(.+?)' and '(.+?)'/)))
        return `'${m[2]}'와(과) '${m[3]}'끼리는 ${m[1]} 계산을 할 수 없어요. int(), str() 등으로 종류를 맞추세요. (input() 은 항상 문자열이에요)`;
      if (/can only concatenate str/.test(msg) || /must be str, not/.test(msg))
        return '문자열에 숫자를 바로 이어 붙일 수 없어요. str(숫자) 로 바꾸거나 f"...{값}..." 을 쓰세요.';
      if ((m = msg.match(/'NoneType' object is not (subscriptable|iterable|callable)/)))
        return '값이 None(없음)인데 사용하려 했어요. 함수가 return 을 안 했거나, 결과가 없는 경우를 확인하세요.';
      if ((m = msg.match(/(\w+)\(\) missing (\d+) required positional arguments?: (.+)/)))
        return `${m[1]}() 를 부를 때 값 ${m[2]}개(${m[3]})를 빠뜨렸어요.`;
      if ((m = msg.match(/(\w+)\(\) takes (\d+) positional arguments? but (\d+) (?:were|was) given/)))
        return `${m[1]}() 는 값을 ${m[2]}개 받는데 ${m[3]}개를 넣었어요. (클래스 메서드라면 self 를 빠뜨렸는지 확인하세요)`;
      if ((m = msg.match(/'(\w+)' object is not callable/))) return `'${m[1]}' 값은 함수가 아니라서 ( ) 로 부를 수 없어요. 같은 이름의 변수가 함수를 덮어썼는지 확인하세요.`;
      if ((m = msg.match(/'(\w+)' object is not subscriptable/))) return `'${m[1]}' 값에는 [ ] 로 꺼낼 수 없어요.`;
      if ((m = msg.match(/'(\w+)' object is not iterable/))) return `'${m[1]}' 값은 for 로 돌 수 없어요. 숫자라면 range() 를 쓰세요.`;
      if (/list indices must be integers/.test(msg)) return '리스트 번호(인덱스)는 정수여야 해요. 문자열이나 실수를 넣었는지 확인하세요.';
      return '값의 종류(자료형)가 맞지 않아요.';
    case 'ValueError':
      if ((m = msg.match(/invalid literal for int\(\) with base 10: (.+)/))) return `${m[1]} 은(는) 정수로 바꿀 수 없어요. 숫자가 아닌 글자나 소수점이 들어 있는지 확인하세요.`;
      if (/could not convert string to float/.test(msg)) return '이 문자열은 실수로 바꿀 수 없어요.';
      if (/too many values to unpack|not enough values to unpack/.test(msg)) return '나눠 담는 변수 개수와 값의 개수가 달라요. (a, b = ... 처럼 쓸 때)';
      return '값의 종류는 맞지만 내용이 올바르지 않아요.';
    case 'IndexError':
      return '리스트(또는 문자열)의 범위를 벗어난 번호를 썼어요. 번호는 0부터 len()-1 까지예요.';
    case 'KeyError':
      return `딕셔너리에 ${msg || '그'} 키가 없어요. 철자를 확인하거나 .get() 을 쓰세요.`;
    case 'AttributeError':
      if ((m = msg.match(/'NoneType' object has no attribute '(.+?)'/))) return `값이 None(없음)이라 .${m[1]} 을(를) 쓸 수 없어요. 앞에서 값이 제대로 만들어졌는지 확인하세요.`;
      if ((m = msg.match(/'(.+?)' object has no attribute '(.+?)'/))) return `'${m[1]}' 값에는 '${m[2]}' 이(가) 없어요. 철자나 대소문자를 확인하세요.`;
      if ((m = msg.match(/module '(.+?)' has no attribute '(.+?)'/))) return `'${m[1]}' 모듈에 '${m[2]}' 이(가) 없어요. 내 파일 이름이 모듈 이름(${m[1]}.py)과 같아서 가려진 건 아닌지 확인하세요.`;
      return '그 값에 없는 속성이나 메서드를 썼어요.';
    case 'SyntaxError':
      if (/was never closed/.test(msg)) return '괄호나 따옴표를 열고 닫지 않았어요.';
      if (/expected ':'/.test(msg)) return 'if, for, def, class 줄 끝에 콜론(:)이 빠졌어요.';
      if (/invalid syntax/.test(msg)) return '문법이 틀렸어요. 그 줄이나 바로 윗줄의 괄호·콜론·따옴표를 확인하세요.';
      if (/unterminated string/.test(msg)) return '따옴표로 시작한 문자열을 닫지 않았어요.';
      return '파이썬 문법에 맞지 않는 부분이 있어요.';
    case 'IndentationError':
      return '들여쓰기가 맞지 않아요. 같은 블록의 줄은 같은 칸만큼 들여 써야 해요. (if/for/def 다음 줄은 한 칸 더)';
    case 'TabError':
      return '탭과 스페이스를 섞어 들여 썼어요. 한 가지(스페이스 4칸 추천)로 통일하세요.';
    case 'FileNotFoundError':
      if ((m = msg.match(/No such file or directory: '(.+?)'/))) return `'${m[1]}' 파일을 찾지 못했어요. 실행 위치는 이 파일이 있는 폴더예요. 경로를 확인하세요.`;
      return '파일을 찾지 못했어요.';
    case 'PermissionError':
      return '권한이 없어 파일을 열 수 없어요. 다른 프로그램(엑셀 등)이 열고 있는지 확인하세요.';
    case 'RecursionError':
      return '함수가 자기 자신을 끝없이 불렀어요. 멈추는 조건(종료 조건)을 확인하세요.';
    case 'EOFError':
      return 'input() 으로 입력을 기다렸는데 입력이 없었어요.';
    case 'UnicodeDecodeError':
      return "파일 인코딩이 달라 읽지 못했어요. open(..., encoding='utf-8') 또는 'cp949' 를 지정해 보세요.";
    case 'AssertionError':
      return 'assert 조건이 거짓이었어요.';
    case 'StopIteration':
      return '더 꺼낼 값이 없는데 next() 를 불렀어요.';
    case 'OverflowError':
      return '숫자가 너무 커서 계산할 수 없어요.';
    case 'MemoryError':
      return '메모리가 부족해요. 너무 큰 리스트를 만들고 있지 않은지 확인하세요.';
    case 'NotImplementedError':
      return '아직 만들어지지 않은 기능(함수)을 불렀어요.';
    case 'ConnectionError':
    case 'TimeoutError':
      return '네트워크 연결에 실패했어요. 인터넷이나 주소를 확인하세요.';
    default:
      if (/Error$|Exception$/.test(type)) return '프로그램 실행 중 오류가 났어요.';
      return '';
  }
}

// ---------- 터미널 화면에서 오류 찾기 ----------

/** 터미널 화면을 접힌 줄을 이어 붙인 줄 목록으로 (ConPTY 는 isWrapped 를 안 주므로 꽉 찬 줄도 잇는다) */
function termLogicalLines(term: any, maxRows = 400): string[] {
  const buf = term.buffer.active;
  const start = Math.max(0, buf.length - maxRows);
  const out: string[] = [];
  let cur = '';
  for (let r = start; r < buf.length; r++) {
    const line = buf.getLine(r);
    if (!line) continue;
    const text = line.translateToString(true);
    const last = line.getCell(line.length - 1);
    const full = !!(last && last.getChars() && last.getChars() !== ' ');
    cur += full ? line.translateToString(false) : text;
    const next = buf.getLine(r + 1);
    if (!(full || next?.isWrapped)) {
      out.push(cur);
      cur = '';
    }
  }
  if (cur) out.push(cur);
  return out;
}

const ERR_LINE_RE = /^([A-Za-z_][\w.]*(?:Error|Exception|Exit|Interrupt|Warning)|StopIteration|KeyboardInterrupt)(?::\s?(.*))?$/;
const FRAME_RE = /^\s*File "(.+?)", line (\d+)(?:, in (.+))?/;

function findPyError(lines: string[]): PyErr | null {
  // 마지막 Traceback (또는 SyntaxError 처럼 Traceback 없이 File 줄로 시작하는 형태)
  let start = -1;
  for (let i = lines.length - 1; i >= 0; i--) {
    if (/^Traceback \(most recent call last\):/.test(lines[i])) {
      start = i;
      break;
    }
  }
  if (start < 0) {
    for (let i = lines.length - 1; i >= 0; i--) {
      if (FRAME_RE.test(lines[i]) && lines.slice(i + 1, i + 6).some((l) => /^(SyntaxError|IndentationError|TabError)\b/.test(l))) {
        start = i;
        break;
      }
    }
  }
  if (start < 0) return null;
  const frames: PyErrFrame[] = [];
  for (let i = start; i < lines.length; i++) {
    const f = lines[i].match(FRAME_RE);
    if (f) {
      frames.push({ file: f[1], line: Number(f[2]), func: f[3] });
      continue;
    }
    if (i === start) continue;
    const e = lines[i].match(ERR_LINE_RE);
    if (e) {
      const text = lines.slice(start, i + 1).join('\n');
      return { type: e[1].split('.').pop()!, message: (e[2] ?? '').trim(), frames, text, key: `${start}:${lines[i]}:${frames.map((x) => x.line).join(',')}` };
    }
  }
  return null;
}

/** 사용자가 고칠 곳: 라이브러리 안쪽이 아닌 마지막 프레임 (프로젝트 폴더 안을 우선) */
function userFrame(err: PyErr): PyErrFrame | null {
  const lib = /[\\/](site-packages|dist-packages|Lib|lib[\\/]python\d[\d.]*)[\\/]|^<|[\\/]\.venv[\\/]/i;
  const mine = err.frames.filter((f) => !lib.test(f.file));
  const inRoot = rootFolder ? mine.filter((f) => f.file.toLowerCase().startsWith(rootFolder!.toLowerCase())) : [];
  return inRoot.pop() ?? mine.pop() ?? err.frames[err.frames.length - 1] ?? null;
}

// ---------- 풀이 줄 ----------

const errBar = document.createElement('div');
errBar.id = 'err-helper';
errBar.hidden = true;
el('terminal-panel').insertBefore(errBar, el('term-body'));

const errSeen = new WeakMap<object, string>(); // 세션별 마지막으로 보여 준(또는 닫은) 오류
let errCurrent: { session: object; err: PyErr } | null = null;

function hideErrBar() {
  errBar.hidden = true;
  errCurrent = null;
}

function showErrBar(session: object, err: PyErr, cwd: string | null) {
  errCurrent = { session, err };
  errBar.classList.remove('ok');
  const frame = userFrame(err);
  const explain = explainPyError(err.type, err.message);
  errBar.replaceChildren();

  const icon = document.createElement('span');
  icon.className = 'eh-icon';
  icon.textContent = '!';
  const body = document.createElement('div');
  body.className = 'eh-body';
  const title = document.createElement('div');
  title.className = 'eh-title';
  const type = document.createElement('b');
  type.textContent = err.type;
  title.append(type, document.createTextNode(' ' + (explain || err.message)));
  body.append(title);
  const sub = document.createElement('div');
  sub.className = 'eh-sub';
  sub.textContent = [frame ? `${baseName(frame.file)} ${frame.line}줄${frame.func && frame.func !== '<module>' ? ` (${frame.func} 함수)` : ''}` : '', explain ? err.message : '']
    .filter(Boolean)
    .join(' — ');
  if (sub.textContent) body.append(sub);

  const acts = document.createElement('div');
  acts.className = 'eh-actions';
  const btn = (label: string, fn: () => void, primary = false) => {
    const b = document.createElement('button');
    b.textContent = label;
    if (primary) b.className = 'primary';
    b.onclick = fn;
    acts.append(b);
    return b;
  };
  const mod = err.type === 'ModuleNotFoundError' ? err.message.match(/No module named '(.+?)'/)?.[1] : undefined;
  if (mod) {
    let pips = [pipNameFor(mod)];
    const install = btn(`📦 ${pips[0]} 설치`, () => errInstall(session, err, pips, cwd), true);
    // 같은 파일에서 설치 안 된 패키지가 더 있으면 한 번에 설치하게 버튼을 바꾼다
    const file = errFilePath(frame?.file ?? err.frames[0]?.file, cwd);
    if (file) {
      errReadCode(file).then(async (code) => {
        if (code === null) return;
        const all = await pkgMissingFor(file, code, mod);
        if (errCurrent?.err !== err || all.length < 2) return;
        pips = all;
        install.textContent = `📦 ${all.length}개 모두 설치`;
        install.title = `이 파일에서 쓰는데 설치 안 된 패키지: ${all.join(', ')}`;
        sub.textContent = `설치 안 된 패키지 ${all.length}개: ${all.join(', ')}`;
        if (!sub.parentElement) body.append(sub);
      });
    }
  }
  if (frame) btn('그 줄로 이동', () => termOpenFileAt(frame.file, frame.line, 1, cwd));
  btn('AI로 고치기 ✨', async () => {
    if (frame) await termOpenFileAt(frame.file, frame.line, 1, cwd);
    const fence = '```';
    aiQuick(
      `프로그램을 실행했더니 이 오류가 났어:\n${fence}\n${err.text.split('\n').slice(-30).join('\n')}\n${fence}\n` +
        (frame ? `${baseName(frame.file)} ${frame.line}줄 쪽이 문제인 것 같아. ` : '') +
        '왜 이런 오류가 났는지 초보자도 알 수 있게 짧게 설명하고, 고쳐 줘.',
    );
  }, !mod);
  const close = document.createElement('button');
  close.className = 'eh-close';
  close.textContent = '✕';
  close.title = '닫기';
  close.onclick = hideErrBar;
  errBar.append(icon, body, acts, close);
  errBar.hidden = false;
}

/** 터미널에 나온 경로(상대 경로일 수 있음)를 절대 경로로 */
function errFilePath(file: string | undefined, cwd: string | null): string | null {
  if (!file || file.startsWith('<')) return null;
  if (/^[A-Za-z]:[\\/]|^[\\/]{2}/.test(file)) return file;
  const base = cwd ?? rootFolder;
  return base ? joinPath(base, file) : null;
}

async function errReadCode(file: string): Promise<string | null> {
  const t = tabs.find((x) => x.path && samePath(x.path, file));
  if (t) return t.model.getValue();
  try {
    return await ipc.readFile(file);
  } catch {
    return null;
  }
}

/** 오류 줄의 [설치] 버튼: 설치하는 동안 줄에도 표시하고, 끝나면 [다시 실행] 을 보여 준다 */
async function errInstall(session: object, err: PyErr, pips: string[], cwd: string | null) {
  const entry = errFilePath(err.frames[0]?.file, cwd);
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
  acts?.querySelectorAll('button').forEach((b) => (b.disabled = true));
  const first = acts?.querySelector<HTMLButtonElement>('button.primary');
  if (first) first.textContent = `⏳ 설치 중… (${pips.length > 1 ? `${pips.length}개` : pips[0]})`;
  const ok = await pkgInstall(pips, { after: rerun });
  if (errCurrent?.err !== err) return;
  if (!ok) {
    acts?.querySelectorAll('button').forEach((b) => (b.disabled = false));
    if (first) first.textContent = '📦 다시 설치';
    return;
  }
  // 성공: 줄을 "설치했어요 → 다시 실행" 으로 바꾼다
  errBar.classList.add('ok');
  errBar.querySelector('.eh-icon')!.textContent = '✓';
  const title = errBar.querySelector<HTMLElement>('.eh-title')!;
  title.textContent = `설치했어요: ${pips.join(', ')}`;
  const sub = errBar.querySelector<HTMLElement>('.eh-sub');
  if (sub) sub.textContent = '이제 다시 실행해 보세요.';
  acts?.replaceChildren();
  if (rerun && acts) {
    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = rerun.label;
    b.onclick = rerun.fn;
    acts.append(b);
  }
}

// 터미널 출력이 잠잠해지면 화면을 읽어 오류를 찾는다
const errTimers = new Map<number, number>();
ipc.onTermData((id) => {
  // 오류를 낸 터미널이 닫혔으면(다시 실행 등) 풀이 줄도 닫는다
  if (errCurrent && !sessions.includes(errCurrent.session as TermSession)) hideErrBar();
  clearTimeout(errTimers.get(id));
  errTimers.set(
    id,
    window.setTimeout(() => {
      errTimers.delete(id);
      const s = sessions.find((x) => x.id === id);
      if (!s) return;
      const lines = termLogicalLines(s.term);
      const err = findPyError(lines);
      if (!err) {
        // 다른 언어: 라이브러리가 없다는 오류 (libs.ts)
        const need = libFindError(lines);
        if (need && errSeen.get(s) !== need.key) {
          errSeen.set(s, need.key);
          showLibBar(s, need, s.cwd ?? rootFolder);
        }
        return;
      }
      if (err.type === 'KeyboardInterrupt' || err.type === 'SystemExit') return;
      if (errSeen.get(s) === err.key) return;
      errSeen.set(s, err.key);
      showErrBar(s, err, s.cwd ?? rootFolder);
    }, 350),
  );
});
