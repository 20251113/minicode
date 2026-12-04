// Python 문법 강조 개선 (Monaco 기본 규칙은 for/in/import/range/print 를 전부 같은 "keyword" 로 칠한다)
//  - 제어 키워드(import, for, in, if ...)  → keyword.control
//  - def/class 뒤 이름                      → function.declaration / class.declaration
//  - 이름 뒤에 ( 가 오면                    → function.call (내장 함수는 function.builtin, 내장 타입은 type.builtin)
//  - self/cls, True/False/None, 데코레이터, f-string {식}, 이스케이프 문자
// 언어 서버(semantic tokens)가 분석을 끝내면 모듈/변수/매개변수 색이 더 정확하게 덧입혀진다.

const PY_CONTROL = [
  'and', 'as', 'assert', 'async', 'await', 'break', 'case', 'continue', 'del', 'elif', 'else', 'except',
  'finally', 'for', 'from', 'global', 'if', 'import', 'in', 'is', 'lambda', 'match', 'nonlocal', 'not', 'or',
  'pass', 'raise', 'return', 'try', 'while', 'with', 'yield',
];
const PY_BUILTIN_FUNCS = [
  'abs', 'aiter', 'all', 'anext', 'any', 'ascii', 'bin', 'breakpoint', 'callable', 'chr', 'compile', 'delattr',
  'dir', 'divmod', 'eval', 'exec', 'format', 'getattr', 'globals', 'hasattr', 'hash', 'help', 'hex', 'id', 'input',
  'isinstance', 'issubclass', 'iter', 'len', 'locals', 'max', 'min', 'next', 'oct', 'open', 'ord', 'pow', 'print',
  'repr', 'round', 'setattr', 'sorted', 'sum', 'vars', '__import__',
];
const PY_BUILTIN_TYPES = [
  'bool', 'bytearray', 'bytes', 'classmethod', 'complex', 'dict', 'enumerate', 'filter', 'float', 'frozenset',
  'int', 'list', 'map', 'memoryview', 'object', 'property', 'range', 'reversed', 'set', 'slice', 'staticmethod',
  'str', 'super', 'tuple', 'type', 'zip', 'BaseException', 'Exception', 'ArithmeticError', 'AssertionError',
  'AttributeError', 'EOFError', 'FileNotFoundError', 'ImportError', 'IndexError', 'KeyError', 'KeyboardInterrupt',
  'LookupError', 'ModuleNotFoundError', 'NameError', 'NotImplementedError', 'OSError', 'OverflowError',
  'RecursionError', 'RuntimeError', 'StopIteration', 'SyntaxError', 'TypeError', 'ValueError', 'ZeroDivisionError',
];

const pythonLanguage: monaco.languages.IMonarchLanguage = {
  defaultToken: '',
  tokenPostfix: '.python',
  brackets: [
    { open: '{', close: '}', token: 'delimiter.curly' },
    { open: '[', close: ']', token: 'delimiter.bracket' },
    { open: '(', close: ')', token: 'delimiter.parenthesis' },
  ],
  controlKeywords: PY_CONTROL,
  declKeywords: ['def', 'class'],
  constants: ['True', 'False', 'None', 'NotImplemented', 'Ellipsis', '__debug__'],
  builtinFunctions: PY_BUILTIN_FUNCS,
  builtinTypes: PY_BUILTIN_TYPES,

  tokenizer: {
    root: [
      [/\s+/, 'white'],
      [/#.*$/, 'comment'],

      // 문자열 (접두어 f, r, b, u 및 조합)
      [/([fF][rR]?|[rR][fF])("""|''')/, ['string', { token: 'string', next: '@fTriple.$2' }]],
      [/([rRbBuU]{0,2})("""|''')/, ['string', { token: 'string', next: '@triple.$2' }]],
      [/([fF][rR]?|[rR][fF])("|')/, ['string', { token: 'string', next: '@fString.$2' }]],
      [/([rRbBuU]{0,2})("|')/, ['string', { token: 'string', next: '@string.$2' }]],

      // 데코레이터
      [/@[a-zA-Z_][\w.]*/, 'decorator'],

      // def 이름 / class 이름
      [/(def)(\s+)([a-zA-Z_]\w*)/, ['keyword', 'white', 'function.declaration']],
      [/(class)(\s+)([a-zA-Z_]\w*)/, ['keyword', 'white', 'class.declaration']],

      // 호출: 이름 다음에 ( 가 오는 경우
      [
        /[a-zA-Z_]\w*(?=\s*\()/,
        {
          cases: {
            '@controlKeywords': 'keyword.control',
            '@declKeywords': 'keyword',
            '@builtinTypes': 'type.builtin',
            '@builtinFunctions': 'function.builtin',
            '@default': 'function.call',
          },
        },
      ],
      [
        /[a-zA-Z_]\w*/,
        {
          cases: {
            'self|cls': 'variable.language',
            '@controlKeywords': 'keyword.control',
            '@declKeywords': 'keyword',
            '@constants': 'constant.language',
            '@builtinTypes': 'type.builtin',
            '@builtinFunctions': 'function.builtin',
            '@default': 'identifier',
          },
        },
      ],

      // 숫자
      [/0[xX][\da-fA-F_]+|0[bB][01_]+|0[oO][0-7_]+/, 'number.hex'],
      [/(\d[\d_]*)?\.?\d[\d_]*([eE][+-]?\d+)?[jJ]?/, 'number'],

      [/[{}()[\]]/, '@brackets'],
      [/->|:=|\*\*=?|\/\/=?|<<=?|>>=?|[+\-*/%&|^~<>!=]=?/, 'operator'],
      [/[,:;.]/, 'delimiter'],
    ],

    // '...' / "..."
    string: [
      [/[^\\"']+/, 'string'],
      [/\\./, 'string.escape'],
      [/["']/, { cases: { '$#==$S2': { token: 'string', next: '@pop' }, '@default': 'string' } }],
    ],
    // '''...''' / """..."""
    triple: [
      [/[^\\"']+/, 'string'],
      [/\\./, 'string.escape'],
      [/("""|''')/, { cases: { '$1==$S2': { token: 'string', next: '@pop' }, '@default': 'string' } }],
      [/["']/, 'string'],
    ],
    // f'...{식}...'
    fString: [
      [/\{\{|\}\}/, 'string.escape'],
      [/\{/, { token: 'delimiter.bracket.fstring', next: '@fExpr' }],
      [/[^\\"'{}]+/, 'string'],
      [/\\./, 'string.escape'],
      [/["']/, { cases: { '$#==$S2': { token: 'string', next: '@pop' }, '@default': 'string' } }],
    ],
    fTriple: [
      [/\{\{|\}\}/, 'string.escape'],
      [/\{/, { token: 'delimiter.bracket.fstring', next: '@fExpr' }],
      [/[^\\"'{}]+/, 'string'],
      [/\\./, 'string.escape'],
      [/("""|''')/, { cases: { '$1==$S2': { token: 'string', next: '@pop' }, '@default': 'string' } }],
      [/["']/, 'string'],
    ],
    fExpr: [
      [/\}/, { token: 'delimiter.bracket.fstring', next: '@pop' }],
      [/![rsa]|:[^}]*/, 'string'], // 변환/서식 지정자 {x!r} {x:.2f}
      { include: '@root' },
    ],
  },
};

// Monaco 는 python 문법을 처음 쓸 때 늦게(lazy) 불러온다. 그때도 우리 규칙이 쓰이도록
// 기본 모듈의 language 객체 내용을 우리 것으로 바꿔 두고, 지금도 바로 등록한다.
monaco.languages.setMonarchTokensProvider('python', pythonLanguage);
(window as any).require(['vs/basic-languages/python/python'], (mod: { language: Record<string, unknown> }) => {
  for (const k of Object.keys(mod.language)) delete mod.language[k];
  Object.assign(mod.language, pythonLanguage);
  monaco.languages.setMonarchTokensProvider('python', pythonLanguage);
});
