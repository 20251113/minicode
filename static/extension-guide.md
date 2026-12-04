# 🧩 확장팩 만드는 법

확장팩은 Mini Code 에게 **새 언어를 가르쳐 주는 묶음**이에요.
확장팩 하나로 이런 걸 할 수 있어요.

- 어떤 파일을 그 언어로 볼지 (예: `.lua` 파일은 Lua)
- 색 입히기 (키워드는 파란색, 글자는 주황색 ...)
- ▶ 실행 버튼을 누르면 무슨 명령을 할지
- 실행에 필요한 프로그램이 있는지 확인하고, 없으면 설치 돕기
- 짧게 치면 길게 펼쳐지는 조각 코드
- 자동완성과 오류 표시 (언어 서버)

확장팩은 **코드가 아니라 설정 파일(JSON)** 로만 만들어요. 프로그래밍을 몰라도 만들 수 있고, 남이 만든 팩을 받아도 안전해요.

> 💡 코드 블록 오른쪽 위의 **[복사]** 버튼을 누르면 내용을 그대로 복사할 수 있어요.

---

## 1. 10분 따라하기: "할 일 목록" 팩 만들기

아무 프로그램도 설치하지 않고 바로 해 볼 수 있는 예제예요. `.todo` 파일에 할 일을 적으면, 색을 입혀 주고 ▶ 를 누르면 **남은 할 일 개수**를 세어 주는 팩을 만들어 볼게요.

### 1단계 — 견본 만들기

1. 왼쪽 막대에서 **확장팩** 화면을 열어요. (`Ctrl+Shift+X`)
2. 위쪽 **＋** 버튼을 누르고 이렇게 적어요.
   - 언어 이름: `할 일`
   - 파일 확장자: `todo`
3. **[만들기]** 를 누르면 `extension.json` 이 열려요. 이 파일이 확장팩의 설정이에요.

확장팩 화면의 "직접 만든 팩" 에 **할 일** 이 생긴 걸 확인하세요.

### 2단계 — 시험할 파일 만들기

아무 폴더에 `오늘.todo` 라는 새 파일을 만들고 아래 내용을 붙여 넣어 저장하세요.

```
# 이번 주 할 일
- [ ] 수학 숙제 하기 @나 2026-12-05 !!
- [x] 동아리 발표 자료 만들기 @민수
- [ ] Mini Code 확장팩 만들어 보기 @나 2026-12-07
// 메모: 금요일까지 끝내기
```

아직은 견본 설정이라 색이 엉뚱하게 보일 거예요. 이제 고쳐 볼게요.

### 3단계 — 설정 바꾸기 (extension.json)

`extension.json` 의 내용을 **전부 지우고** 아래 내용으로 바꾼 뒤 저장(`Ctrl+S`)하세요.

```json
{
  "id": "todo",
  "name": "할 일",
  "version": "1.0.0",
  "author": "나",
  "icon": "✅",
  "color": "#4caf7d",
  "description": "할 일 목록(.todo) 파일에 색을 입히고, 남은 할 일을 세어 줘요.",

  "languages": [
    {
      "id": "todo",
      "name": "할 일",
      "extensions": [".todo"],
      "grammar": "grammar.json",
      "comments": { "lineComment": "//" }
    }
  ],

  "run": [
    {
      "extensions": [".todo"],
      "command": "$n = @(Select-String -Path {file} -SimpleMatch '- [ ]').Count; Write-Host \"남은 할 일: $n 개\" -ForegroundColor Yellow"
    }
  ],

  "snippets": [
    {
      "language": "todo",
      "prefix": "todo",
      "body": "- [ ] ${1:무엇을} @${2:누가} ${3:2026-12-31}",
      "description": "새 할 일"
    }
  ]
}
```

저장하면 오른쪽 아래에 **"다시 불러왔어요"** 가 뜨고, 확장팩 화면의 카드도 ✅ 아이콘으로 바뀌어요.

> 쉼표나 괄호를 빠뜨리면 **"7번째 줄 근처: 앞줄 끝에 쉼표(,)가 빠졌거나..."** 처럼 어디가 틀렸는지 알려 줘요. 고치고 다시 저장하면 돼요.

### 4단계 — 색 규칙 바꾸기 (grammar.json)

확장팩 화면의 **할 일** 카드에서 **[편집]** 을 누르면 `extension.json` 과 `grammar.json` 이 탭으로 열려요. `grammar.json` 탭의 내용을 전부 아래로 바꾸고 저장하세요.

```json
{
  "tokenizer": {
    "root": [
      ["//.*$", "comment"],
      ["# .*$", "type"],
      ["- \\[x\\].*$", "comment"],
      ["- \\[ \\]", "keyword"],
      ["@[\\w가-힣]+", "variable.readonly"],
      ["\\d{4}-\\d{2}-\\d{2}", "number"],
      ["!+", "string"]
    ]
  }
}
```

`오늘.todo` 로 돌아가 보세요. 제목, 체크 상자, @사람, 날짜, 느낌표에 각각 색이 입혀지고, 끝낸 일은 흐리게 보일 거예요.

한 줄씩 읽어 보면 이런 뜻이에요.

| 규칙 | 뜻 |
|---|---|
| `["//.*$", "comment"]` | `//` 부터 줄 끝까지는 주석 색 |
| `["# .*$", "type"]` | `# ` 으로 시작하는 제목은 타입 색 |
| `["- \\[x\\].*$", "comment"]` | 끝낸 일(`- [x]`)은 줄 전체를 흐리게 |
| `["- \\[ \\]", "keyword"]` | 아직 안 한 일의 체크 상자는 키워드 색 |
| `["@[\\w가-힣]+", "variable.readonly"]` | `@이름` 은 상수 색 |
| `["\\d{4}-\\d{2}-\\d{2}", "number"]` | 날짜는 숫자 색 |
| `["!+", "string"]` | 느낌표는 글자 색 |

### 5단계 — 실행해 보기

`오늘.todo` 를 열어 둔 채로 오른쪽 위 **▶** (또는 `Ctrl+F5`) 를 누르세요. 터미널에 이렇게 나오면 성공이에요.

```
남은 할 일: 2 개
```

### 6단계 — 조각 코드 써 보기

`오늘.todo` 의 빈 줄에 `todo` 를 치면 자동완성 목록에 **todo — 새 할 일** 이 보여요. `Enter` 를 누르면 `- [ ] 무엇을 @누가 2026-12-31` 이 들어가고, `Tab` 으로 칸을 옮겨 가며 채울 수 있어요.

### 7단계 — 친구에게 보내기

확장팩 화면의 **할 일** 카드에서 **[내보내기]** 를 누르면 `todo-1.0.0.minipack` 파일이 만들어져요.
이 파일을 받은 사람은 확장팩 화면의 **⤓ (가져오기)** 버튼으로 설치할 수 있어요.

🎉 첫 확장팩 완성! 아래부터는 더 자세한 설명이에요. 필요할 때 찾아보세요.

---

## 2. 팩 폴더 구조

```
extensions/
└─ todo/                ← 팩 폴더 (이름은 id 와 같게)
   ├─ extension.json    ← 설정 (꼭 있어야 함)
   ├─ grammar.json      ← 색 규칙 (선택)
   └─ README.md         ← 설명 (선택)
```

- 내 확장팩 폴더는 확장팩 화면 **⋯ → 내 확장팩 폴더 열기** 로 열 수 있어요.
- 팩 폴더 안의 파일을 Mini Code 에서 저장하면 **바로 반영**돼요. 다른 프로그램으로 고쳤다면 **⋯ → 다시 불러오기** 를 누르세요.
- `//` 로 시작하는 주석과 끝에 남은 쉼표는 써도 괜찮아요.

## 3. extension.json 항목

| 항목 | 꼭? | 설명 |
|---|---|---|
| `id` | ✔ | 팩 이름표. 영어 소문자, 숫자, `-` 만 (예: `lua`) |
| `name` | ✔ | 화면에 보이는 이름 |
| `version` | | 버전 (예: `1.0.0`) |
| `author` | | 만든 사람 |
| `icon` | | 이모지 하나나 짧은 글자 (예: `🌙`, `Lu`) |
| `color` | | 카드 왼쪽 줄 색 (예: `#000080`) |
| `description` | | 카드에 보이는 설명 |
| `highlights` | | 카드에 보일 특징 목록 (예: `["게임 만들기용"]`) |
| `languages` | | 인식할 언어 목록 → [4장](#4-languages-파일-인식) |
| `run` | | ▶ 실행 명령 목록 → [5장](#5-run-실행-명령) |
| `tools` | | 필요한 프로그램 목록 → [6장](#6-tools-필요한-프로그램) |
| `snippets` | | 조각 코드 목록 → [7장](#7-snippets-조각-코드) |
| `languageServer` | | 자동완성·오류 표시 → [9장](#9-languageserver-자동완성과-오류-표시) |

`extension.json` 을 쓰다가 `"` 를 치면 쓸 수 있는 항목이 자동완성으로 나오고, 마우스를 올리면 설명이 보여요.

## 4. languages: 파일 인식

```json
"languages": [
  {
    "id": "lua",
    "name": "Lua",
    "extensions": [".lua"],
    "filenames": [],
    "grammar": "grammar.json",
    "comments": { "lineComment": "--", "blockComment": ["--[[", "]]"] },
    "brackets": [["{", "}"], ["[", "]"], ["(", ")"]]
  }
]
```

- `extensions`: 이 확장자의 파일을 이 언어로 봐요.
- `filenames`: 확장자 대신 정확한 파일 이름으로 (예: `["Makefile"]`)
- `grammar`: 색 규칙 파일. Mini Code(Monaco)가 이미 아는 언어라면 `"builtin"` 이라고 쓰면 기본 색 규칙을 써요.
  이미 아는 언어: c, cpp, csharp, go, java, javascript, typescript, python, rust, ruby, php, lua, kotlin, swift, dart, sql, html, css, scss, yaml, xml, shell, powershell 등
- `comments`: `Ctrl+/` (주석 달기/풀기) 에 쓰여요.
- `brackets`: 괄호 짝. 괄호를 열면 자동으로 닫아 줘요.

## 5. run: 실행 명령

▶ 를 누르면 터미널(PowerShell)에서 실행할 명령이에요. 목록의 **위에서부터 맞는 첫 항목**을 써요.

```json
"run": [
  { "extensions": [".rs"], "projectFile": "Cargo.toml", "command": "cargo run" },
  { "extensions": [".rs"], "build": "rustc {file}", "command": "{exe}" }
]
```

| 항목 | 설명 |
|---|---|
| `extensions` | 이 확장자 파일일 때 |
| `filenames` | 이 파일 이름일 때 |
| `languages` | 이 언어일 때 |
| `projectFile` | 이 파일(예: `Cargo.toml`)이 위쪽 폴더 어딘가에 있을 때만. 그 폴더에서 실행해요. |
| `build` | 실행 전에 할 명령(컴파일). **성공했을 때만** `command` 를 실행해요. |
| `command` | 실행 명령 |

명령 안에 쓸 수 있는 칸:

| 칸 | 바뀌는 값 (`C:\work\hello.c` 일 때) |
|---|---|
| `{file}` | `'hello.c'` (따옴표 포함) |
| `{path}` | `'C:\work\hello.c'` |
| `{dir}` | `'C:\work'` |
| `{stem}` | `hello` (확장자 뺀 이름, 따옴표 없음) |
| `{out}` | `'hello.exe'` (컴파일 결과 파일 이름) |
| `{exe}` | `& '.\hello.exe'` (만든 exe 실행) |
| `{python}` | 프로젝트 가상환경(.venv)의 파이썬, 없으면 설정의 Python 명령 |

명령은 실행 중인 파일이 있는 폴더에서 돌아요. 여러 명령은 `;` 로 이어요.

## 6. tools: 필요한 프로그램

실행에 필요한 프로그램을 적어 두면 확장팩 화면에서 **있는지 확인**하고, 없으면 **[설치하기]** 버튼이 생겨요. ▶ 를 눌렀을 때 없으면 설치를 권해요.

```json
"tools": [
  {
    "name": "Lua",
    "command": "lua",
    "args": ["-v"],
    "install": {
      "winget": "DEVCOM.Lua",
      "url": "https://www.lua.org/download.html",
      "note": "설치한 뒤 Mini Code 를 다시 켜 주세요."
    }
  }
]
```

- `command` + `args`: 버전을 확인하는 명령. 오류 없이 끝나면 "있음" 으로 봐요. (`args` 를 안 쓰면 `--version`)
- `install.winget`: Windows 패키지 관리자 id. 있으면 버튼 하나로 터미널에서 설치해요. id 는 터미널에서 `winget search 이름` 으로 찾을 수 있어요.
- `install.url`: winget 이 없을 때 열어 줄 다운로드 페이지
- `install.note`: 설치할 때 보여 줄 안내

## 7. snippets: 조각 코드

```json
"snippets": [
  {
    "language": "lua",
    "prefix": "for",
    "body": "for ${1:i} = 1, ${2:10} do\n\t$0\nend",
    "description": "반복문"
  }
]
```

- `prefix` 를 치면 자동완성에 나와요.
- `body` 안에서
  - `${1:i}` → 첫 번째 칸 (기본값 `i`). `Tab` 으로 다음 칸으로 가요.
  - `$0` → 다 채운 뒤 커서가 갈 자리
  - `\n` 은 줄바꿈, `\t` 는 들여쓰기
- 여러 줄은 목록으로 써도 돼요: `"body": ["for ${1:i} = 1, 10 do", "\t$0", "end"]`

## 8. grammar.json: 색 규칙 (조금 더 자세히)

색 규칙은 Monaco 편집기의 **Monarch** 형식이에요. 기본 모양은 이래요.

```json
{
  "keywords": ["if", "then", "else", "end", "function", "local", "return"],
  "tokenizer": {
    "root": [
      ["[a-zA-Z_]\\w*", { "cases": { "@keywords": "keyword", "@default": "identifier" } }],
      ["\"[^\"]*\"", "string"],
      ["\\d+", "number"],
      ["--.*$", "comment"]
    ]
  }
}
```

- `tokenizer.root` 의 규칙을 **위에서부터** 맞춰 봐요. 각 규칙은 `[정규식, 토큰 이름]` 이에요.
- `cases` 로 "단어가 `keywords` 목록에 있으면 keyword, 아니면 identifier" 처럼 나눌 수 있어요.
- 여러 줄에 걸친 것(블록 주석 등)은 상태를 옮겨서 처리해요.

```json
"root": [
  ["/\\*", "comment", "@block"]
],
"block": [
  ["\\*/", "comment", "@pop"],
  [".", "comment"]
]
```

### ⚠ 정규식은 역슬래시를 두 번

JSON 문자열 안에서는 `\` 를 `\\` 로 써야 해요.

| 정규식 | JSON 안에서는 |
|---|---|
| `\d+` | `"\\d+"` |
| `\[x\]` | `"\\[x\\]"` |
| `"` | `"\""` |

### 토큰 이름과 색

토큰 이름에 따라 색 테마의 색이 정해져요. 이름은 앞부분만 맞아도 돼요 (`function.call` 은 `function` 색).

| 토큰 이름 | 어두운 테마에서 | 이런 데 써요 |
|---|---|---|
| `keyword` | 파랑 | if, for, function |
| `keyword.control` | 보라 | return, break, import |
| `function` | 노랑 | 함수 이름 |
| `type` | 청록 | 클래스, 타입, 제목 |
| `variable` / `identifier` | 하늘색 | 변수 |
| `variable.readonly` | 진한 하늘색 | 상수 |
| `string` | 주황 | "글자" |
| `string.escape` | 연노랑 | `\n` 같은 이스케이프 |
| `number` | 연두 | 숫자 |
| `comment` | 초록 기울임 | 주석 |
| `operator` / `delimiter` | 회색 | `+ - = ,` |

더 자세한 설명: https://microsoft.github.io/monaco-editor/monarch.html

## 9. languageServer: 자동완성과 오류 표시

그 언어의 **언어 서버(LSP)** 프로그램이 컴퓨터에 있으면 연결할 수 있어요. 자동완성, 마우스 올리면 설명, 정의로 이동, 빨간 밑줄 오류 표시가 생겨요.

```json
"languageServer": {
  "command": "lua-language-server",
  "args": [],
  "install": "https://github.com/LuaLS/lua-language-server 에서 내려받아 PATH 에 넣으세요."
}
```

- `command`: 서버 실행 파일. PATH 에서 찾아요. 팩 폴더 안에 넣었다면 `{packDir}\\bin\\server.exe` 처럼 쓰세요.
- `args`: 서버에 줄 인자 (대부분 `[]` 또는 `["--stdio"]`)
- `languages`: 맡을 언어 (안 쓰면 이 팩의 모든 언어)
- `install`: 서버가 없을 때 상태 표시줄에 보여 줄 설치 방법

상태 표시줄 오른쪽의 `{ }` 에 서버 상태(준비됨 / 없음)가 보여요.

## 10. 기본 팩 고쳐 쓰기

기본 팩(Python, C/C++ ...)의 실행 명령을 바꾸고 싶다면, 그 카드의 **[복사해서 고치기]** 를 누르세요.

- 내 확장팩 폴더에 복사본이 생기고, **복사본이 기본 팩 대신** 쓰여요.
- 예: C 를 `gcc` 대신 `clang` 으로 컴파일하기 → `"build": "clang {file} -o {out}"`
- 복사본을 지우면 원래 기본 팩으로 돌아가요.

## 11. 문제 해결

**색이 안 바뀌어요**
- 다른 프로그램(메모장 등)으로 고쳤다면 **⋯ → 다시 불러오기** 를 누르세요.
- 카드에 ⚠ 빨간 글자가 있으면 그 줄을 고치세요.
- 정규식의 `\` 를 두 번(`\\`) 썼는지 확인하세요.

**▶ 를 눌러도 실행이 안 돼요**
- `run` 의 `extensions` 에 점(`.`)까지 넣었는지 확인하세요: `".lua"` (O), `"lua"` (X)
- 터미널에 나온 회색 `> 명령` 줄을 복사해서 직접 실행해 보면 어디가 틀렸는지 알 수 있어요.

**"○○ 이(가) 없어요" 가 계속 떠요**
- 프로그램을 방금 설치했다면 Mini Code 를 껐다 켜세요. (새 PATH 를 읽어야 해요)
- 터미널에서 `tools` 의 `command` 를 직접 쳐 보세요. 거기서도 안 되면 PATH 에 없는 거예요.

**확장팩을 껐다 켜고 싶어요**
- 카드의 **[끄기]** / **[켜기]**. 꺼진 팩의 언어 파일은 일반 텍스트로 보여요.

## 12. AI 에게 부탁하기

AI 도우미에게 `extension.json` 이나 `grammar.json` 을 열어 둔 채로 이렇게 부탁해 보세요.

- "이 grammar.json 에 Lua 의 숫자, 문자열, 블록 주석 규칙을 추가해 줘"
- "Kotlin 파일을 kotlinc 로 컴파일해서 실행하는 run 항목을 만들어 줘"
- "이 확장팩에 Lua 조각 코드 5개 만들어 줘 (function, if, for, while, table)"
- "Zig 언어 확장팩을 처음부터 만들어 줘 (extension.json 과 grammar.json)"

만들어 준 내용을 붙여 넣고 저장하면 바로 확인할 수 있어요.
