// 색 테마: UI(CSS 변수) + 편집기(Monaco) + 터미널(xterm) 색을 한 번에 바꾼다.

type UiVars = Record<string, string>;
type TermColors = import('@xterm/xterm').ITheme;

interface ThemeDef {
  id: string;
  label: string;
  type: 'dark' | 'light';
  base: monaco.editor.BuiltinTheme;
  ui?: UiVars; // 기본 팔레트(다크/라이트) 위에 덮어쓸 값
  editor?: { rules: monaco.editor.ITokenThemeRule[]; colors: Record<string, string> };
  /** 문법 요소별 색 ("RRGGBB" 또는 "RRGGBB italic"). 기본(다크/라이트) 값 위에 덮어쓴다. */
  syntax?: Record<string, string>;
  term?: TermColors;
}

const DARK_UI: UiVars = {
  'editor-bg': '#1e1e1e', 'sidebar-bg': '#252526', 'activity-bg': '#333333', 'activity-inactive': '#858585',
  'tab-inactive-bg': '#2d2d2d', 'tab-inactive-fg': '#969696', fg: '#cccccc', 'fg-strong': '#ffffff',
  muted: '#9d9d9d', 'icon-fg': '#c5c5c5', 'list-hover': '#2a2d2e', 'list-active': '#37373d', 'list-focus': '#04395e',
  'focus-border': '#007fd4', accent: '#007acc', 'on-accent': '#ffffff', 'badge-bg': '#4d4d4d', border: '#454545',
  'input-bg': '#3c3c3c', 'toolbar-hover': 'rgba(90, 93, 94, 0.5)', 'button-bg': '#0e639c', 'button-hover': '#1177bb',
  link: '#3794ff', run: '#89d185', error: '#be1100', 'opt-on-bg': 'rgba(36, 137, 219, 0.5)',
  'find-match': 'rgba(234, 92, 0, 0.33)', shadow: 'rgba(0, 0, 0, 0.5)',
};

const LIGHT_UI: UiVars = {
  'editor-bg': '#ffffff', 'sidebar-bg': '#f3f3f3', 'activity-bg': '#e8e8e8', 'activity-inactive': '#8a8a8a',
  'tab-inactive-bg': '#ececec', 'tab-inactive-fg': '#6f6f6f', fg: '#3b3b3b', 'fg-strong': '#1f1f1f',
  muted: '#717171', 'icon-fg': '#424242', 'list-hover': '#e8e8e8', 'list-active': '#e4e6f1', 'list-focus': '#cce8ff',
  'focus-border': '#0090f1', accent: '#007acc', 'on-accent': '#ffffff', 'badge-bg': '#c4c4c4', border: '#d4d4d4',
  'input-bg': '#ffffff', 'toolbar-hover': 'rgba(184, 184, 184, 0.31)', 'button-bg': '#007acc', 'button-hover': '#0062a3',
  link: '#006ab1', run: '#388a34', error: '#e51400', 'opt-on-bg': 'rgba(0, 144, 241, 0.2)',
  'find-match': 'rgba(234, 92, 0, 0.33)', shadow: 'rgba(0, 0, 0, 0.16)',
};

// 문법 요소 이름: Monarch 토큰(python.ts) + 언어 서버의 semantic token 종류를 함께 쓴다.
// 규칙은 앞부분이 같으면 적용된다 (예: 'function' 규칙은 function.call, function.builtin 에도 적용).
const DARK_SYNTAX: Record<string, string> = {
  keyword: '569CD6', 'keyword.control': 'C586C0',
  function: 'DCDCAA', method: 'DCDCAA', decorator: 'DCDCAA',
  class: '4EC9B0', type: '4EC9B0', namespace: '4EC9B0', module: '4EC9B0', typeParameter: '4EC9B0', enum: '4EC9B0',
  identifier: '9CDCFE', variable: '9CDCFE', parameter: '9CDCFE', property: '9CDCFE',
  'variable.readonly': '4FC1FF', enumMember: '4FC1FF',
  'variable.language': '569CD6', selfParameter: '569CD6', clsParameter: '569CD6', 'constant.language': '569CD6',
  number: 'B5CEA8', string: 'CE9178', 'string.escape': 'D7BA7D', comment: '6A9955 italic',
  operator: 'D4D4D4', delimiter: 'D4D4D4', 'delimiter.bracket.fstring': '569CD6',
  // C/C++ (clangd), Java (jdtls) 등
  macro: '569CD6', annotation: 'DCDCAA', modifier: '569CD6', struct: '4EC9B0', interface: '4EC9B0', concept: '4EC9B0', label: 'C8C8C8',
};

const LIGHT_SYNTAX: Record<string, string> = {
  keyword: '0000FF', 'keyword.control': 'AF00DB',
  function: '795E26', method: '795E26', decorator: '795E26',
  class: '267F99', type: '267F99', namespace: '267F99', module: '267F99', typeParameter: '267F99', enum: '267F99',
  identifier: '001080', variable: '001080', parameter: '001080', property: '001080',
  'variable.readonly': '0070C1', enumMember: '0070C1',
  'variable.language': '0000FF', selfParameter: '0000FF', clsParameter: '0000FF', 'constant.language': '0000FF',
  number: '098658', string: 'A31515', 'string.escape': 'EE0000', comment: '008000 italic',
  operator: '000000', delimiter: '000000', 'delimiter.bracket.fstring': '0000FF',
  macro: '0000FF', annotation: '795E26', modifier: '0000FF', struct: '267F99', interface: '267F99', concept: '267F99', label: '000000',
};

function syntaxRules(t: ThemeDef): monaco.editor.ITokenThemeRule[] {
  const map = { ...(t.type === 'light' ? LIGHT_SYNTAX : DARK_SYNTAX), ...t.syntax };
  return Object.entries(map).map(([token, v]) => {
    const [foreground, fontStyle] = v.split(' ');
    return { token, foreground, fontStyle };
  });
}

const DARK_TERM: TermColors = {
  black: '#000000', red: '#cd3131', green: '#0dbc79', yellow: '#e5e510',
  blue: '#2472c8', magenta: '#bc3fbc', cyan: '#11a8cd', white: '#e5e5e5',
  brightBlack: '#666666', brightRed: '#f14c4c', brightGreen: '#23d18b', brightYellow: '#f5f543',
  brightBlue: '#3b8eea', brightMagenta: '#d670d6', brightCyan: '#29b8db', brightWhite: '#e5e5e5',
};

const LIGHT_TERM: TermColors = {
  black: '#000000', red: '#cd3131', green: '#107c10', yellow: '#949800',
  blue: '#0451a5', magenta: '#bc05bc', cyan: '#0598bc', white: '#555555',
  brightBlack: '#666666', brightRed: '#cd3131', brightGreen: '#14ce14', brightYellow: '#b5ba00',
  brightBlue: '#0451a5', brightMagenta: '#bc05bc', brightCyan: '#0598bc', brightWhite: '#a5a5a5',
};

const THEMES: ThemeDef[] = [
  {
    // 기본 테마: 차분한 차콜 바탕 + 은은한 파랑 포인트
    id: 'mini',
    label: '미니 다크 (기본)',
    type: 'dark',
    base: 'vs-dark',
    ui: {
      'editor-bg': '#1a1c20', 'sidebar-bg': '#16181b', 'activity-bg': '#121315', 'titlebar-bg': '#121315', 'activity-inactive': '#6b717c',
      'tab-inactive-bg': '#16181b', 'tab-inactive-fg': '#7d8390', fg: '#c5c9d1', 'fg-strong': '#eceef2',
      muted: '#7b818c', 'icon-fg': '#9aa0aa', 'list-hover': '#1f2226', 'list-active': '#262a30', 'list-focus': '#22324a',
      'focus-border': '#5b8def', accent: '#5b8def', 'on-accent': '#ffffff', 'badge-bg': '#30343b', border: '#26292e',
      'input-bg': '#1f2226', 'toolbar-hover': 'rgba(255, 255, 255, 0.07)', 'button-bg': '#3f6fd8', 'button-hover': '#4c7ce4',
      link: '#7aa5f5', run: '#7fc98a', error: '#e06c6c', 'opt-on-bg': 'rgba(91, 141, 239, 0.35)',
      'find-match': 'rgba(229, 160, 75, 0.30)', shadow: 'rgba(0, 0, 0, 0.55)',
    },
    syntax: {
      keyword: '7aa5f5', 'keyword.control': 'c49bea',
      function: 'e5c07b', method: 'e5c07b', decorator: 'e5c07b',
      class: '6fcbbf', type: '6fcbbf', namespace: '6fcbbf', module: '6fcbbf', typeParameter: '6fcbbf', enum: '6fcbbf',
      identifier: '9cc4e8', variable: '9cc4e8', parameter: 'e0a87c', property: '9cc4e8',
      'variable.readonly': '8fbcf0', enumMember: '8fbcf0',
      'variable.language': '7aa5f5', selfParameter: 'c49bea italic', clsParameter: 'c49bea italic', 'constant.language': 'e0a87c',
      number: 'e0a87c', string: '98c379', 'string.escape': '6fcbbf', comment: '5f6672 italic',
      operator: '9aa0aa', delimiter: '9aa0aa', 'delimiter.bracket.fstring': '7aa5f5',
    },
    editor: {
      rules: [],
      colors: {
        'editor.background': '#1a1c20', 'editor.foreground': '#c5c9d1', 'editor.lineHighlightBackground': '#1f2226',
        'editor.lineHighlightBorder': '#00000000', 'editor.selectionBackground': '#2c3d5a', 'editor.inactiveSelectionBackground': '#262f3d',
        'editorCursor.foreground': '#7aa5f5', 'editorLineNumber.foreground': '#3d424b', 'editorLineNumber.activeForeground': '#9aa0aa',
        'editorIndentGuide.background1': '#24272c', 'editorIndentGuide.activeBackground1': '#3a3f48',
        'editorWhitespace.foreground': '#2e3238', 'editorGutter.background': '#1a1c20',
        'editorWidget.background': '#16181b', 'editorWidget.border': '#2a2d33', 'editorHoverWidget.background': '#16181b',
        'editorHoverWidget.border': '#2a2d33', 'editorSuggestWidget.background': '#16181b', 'editorSuggestWidget.border': '#2a2d33',
        'editorSuggestWidget.selectedBackground': '#22324a', 'list.hoverBackground': '#1f2226',
        'scrollbarSlider.background': '#ffffff12', 'scrollbarSlider.hoverBackground': '#ffffff20', 'scrollbarSlider.activeBackground': '#ffffff2a',
        'minimap.background': '#1a1c20', 'editorOverviewRuler.border': '#00000000',
        'editorBracketMatch.background': '#5b8def22', 'editorBracketMatch.border': '#5b8def66',
      },
    },
    term: {
      background: '#1a1c20', foreground: '#c5c9d1', cursor: '#7aa5f5', selectionBackground: '#2c3d5a',
      black: '#1a1c20', red: '#e06c6c', green: '#98c379', yellow: '#e5c07b', blue: '#7aa5f5', magenta: '#c49bea', cyan: '#6fcbbf', white: '#c5c9d1',
      brightBlack: '#5f6672', brightRed: '#ef8585', brightGreen: '#a9d48b', brightYellow: '#efd08e', brightBlue: '#94b8f8', brightMagenta: '#d3b1f0', brightCyan: '#8ad8ce', brightWhite: '#eceef2',
    },
  },
  {
    // 잉크: 검정 바탕 + 흰 선. 색은 문자열·숫자에만 아주 옅게
    id: 'ink',
    label: '잉크 (모노)',
    type: 'dark',
    base: 'vs-dark',
    ui: {
      'editor-bg': '#151515', 'sidebar-bg': '#0e0e0e', 'activity-bg': '#0e0e0e', 'titlebar-bg': '#0e0e0e', 'activity-inactive': '#6a6a6a',
      'tab-inactive-bg': '#0e0e0e', 'tab-inactive-fg': '#757575', fg: '#cdcdcd', 'fg-strong': '#f4f4f4',
      muted: '#767676', 'icon-fg': '#9c9c9c', 'list-hover': '#1b1b1b', 'list-active': '#222222', 'list-focus': '#2a2a2a',
      'focus-border': '#8c8c8c', accent: '#ececec', 'on-accent': '#111111', 'badge-bg': '#2c2c2c', border: '#232323',
      'input-bg': '#1b1b1b', 'toolbar-hover': 'rgba(255, 255, 255, 0.06)', 'button-bg': '#ececec', 'button-hover': '#ffffff',
      link: '#e2e2e2', run: '#e6e6e6', error: '#e07272', 'opt-on-bg': 'rgba(255, 255, 255, 0.16)',
      'find-match': 'rgba(255, 255, 255, 0.18)', shadow: 'rgba(0, 0, 0, 0.6)',
    },
    syntax: {
      keyword: 'f4f4f4', 'keyword.control': 'f4f4f4',
      function: 'dedede', method: 'dedede', decorator: 'bdbdbd',
      class: 'e8e8e8 bold', type: 'cfcfcf', namespace: 'b5b5b5', module: 'b5b5b5', typeParameter: 'cfcfcf', enum: 'cfcfcf',
      identifier: 'a9a9a9', variable: 'a9a9a9', parameter: 'b9b9b9 italic', property: 'a9a9a9',
      'variable.readonly': 'c4c4c4', enumMember: 'c4c4c4',
      'variable.language': '8f8f8f italic', selfParameter: '8f8f8f italic', clsParameter: '8f8f8f italic', 'constant.language': 'd8cfb8',
      number: 'd8cfb8', string: 'a7b9a4', 'string.escape': 'c9d6c6', comment: '595959 italic',
      operator: '7d7d7d', delimiter: '7d7d7d', 'delimiter.bracket.fstring': 'f4f4f4',
    },
    editor: {
      rules: [],
      colors: {
        'editor.background': '#151515', 'editor.foreground': '#cdcdcd', 'editor.lineHighlightBackground': '#1a1a1a',
        'editor.lineHighlightBorder': '#00000000', 'editor.selectionBackground': '#3a3a3a', 'editor.inactiveSelectionBackground': '#2a2a2a',
        'editorCursor.foreground': '#ffffff', 'editorLineNumber.foreground': '#363636', 'editorLineNumber.activeForeground': '#bdbdbd',
        'editorIndentGuide.background1': '#1f1f1f', 'editorIndentGuide.activeBackground1': '#333333',
        'editorWhitespace.foreground': '#2a2a2a', 'editorGutter.background': '#151515',
        'editorWidget.background': '#111111', 'editorWidget.border': '#2a2a2a', 'editorHoverWidget.background': '#111111',
        'editorHoverWidget.border': '#2a2a2a', 'editorSuggestWidget.background': '#111111', 'editorSuggestWidget.border': '#2a2a2a',
        'editorSuggestWidget.selectedBackground': '#262626', 'list.hoverBackground': '#1b1b1b',
        'scrollbarSlider.background': '#ffffff10', 'scrollbarSlider.hoverBackground': '#ffffff1c', 'scrollbarSlider.activeBackground': '#ffffff28',
        'minimap.background': '#151515', 'editorOverviewRuler.border': '#00000000',
        'editorBracketMatch.background': '#ffffff12', 'editorBracketMatch.border': '#ffffff40',
        'editor.wordHighlightBackground': '#ffffff14', 'editor.wordHighlightStrongBackground': '#ffffff1c',
        'editor.findMatchHighlightBackground': '#ffffff1a', 'editor.selectionHighlightBackground': '#ffffff12',
        'editorBracketHighlight.foreground1': '#e6e6e6', 'editorBracketHighlight.foreground2': '#a3a3a3', 'editorBracketHighlight.foreground3': '#c9c9c9',
        'editorBracketHighlight.foreground4': '#8a8a8a', 'editorBracketHighlight.foreground5': '#b5b5b5', 'editorBracketHighlight.foreground6': '#7a7a7a',
      },
    },
    term: {
      background: '#151515', foreground: '#cdcdcd', cursor: '#ffffff', selectionBackground: '#3a3a3a',
      black: '#151515', red: '#d98080', green: '#a7b9a4', yellow: '#d8cfb8', blue: '#a9b6c8', magenta: '#c2adc4', cyan: '#a6c1c0', white: '#cdcdcd',
      brightBlack: '#5c5c5c', brightRed: '#e89a9a', brightGreen: '#bccbb9', brightYellow: '#e6dfcc', brightBlue: '#c0cbd9', brightMagenta: '#d3c3d5', brightCyan: '#bfd3d2', brightWhite: '#f4f4f4',
    },
  },
  { id: 'dark', label: 'VS Code 다크', type: 'dark', base: 'vs-dark' },
  { id: 'light', label: '라이트', type: 'light', base: 'vs' },
  {
    id: 'hc-dark',
    label: '고대비 다크',
    type: 'dark',
    base: 'hc-black',
    ui: {
      'editor-bg': '#000000', 'sidebar-bg': '#000000', 'activity-bg': '#000000', 'tab-inactive-bg': '#000000',
      'tab-inactive-fg': '#ffffff', fg: '#ffffff', muted: '#d0d0d0', 'list-hover': '#1a1a1a', 'list-active': '#0f2f4f',
      'list-focus': '#0f2f4f', border: '#6fc3df', 'focus-border': '#f38518', accent: '#0f4a85', 'input-bg': '#000000',
    },
  },
  {
    id: 'monokai',
    label: 'Monokai',
    type: 'dark',
    base: 'vs-dark',
    syntax: {
      keyword: '66D9EF italic', 'keyword.control': 'F92672',
      function: 'A6E22E', method: 'A6E22E', decorator: 'A6E22E',
      class: '66D9EF italic', type: '66D9EF italic', namespace: 'F8F8F2', module: 'F8F8F2', enum: '66D9EF',
      identifier: 'A1EFE4', variable: 'A1EFE4', property: 'A1EFE4', parameter: 'FD971F italic',
      'variable.readonly': 'AE81FF', enumMember: 'AE81FF',
      'variable.language': 'FD971F italic', selfParameter: 'FD971F italic', clsParameter: 'FD971F italic',
      'constant.language': 'AE81FF', number: 'AE81FF', string: 'E6DB74', 'string.escape': 'AE81FF',
      comment: '88846F italic', operator: 'F92672', delimiter: 'F8F8F2', 'delimiter.bracket.fstring': 'F92672',
    },
    ui: {
      'editor-bg': '#272822', 'sidebar-bg': '#1e1f1c', 'activity-bg': '#272822', 'tab-inactive-bg': '#34352f',
      fg: '#f8f8f2', 'list-hover': '#3e3d32', 'list-active': '#414339', 'list-focus': '#575b4c',
      accent: '#75715e', 'input-bg': '#414339', border: '#414339', 'focus-border': '#99947c', 'button-bg': '#75715e',
      'button-hover': '#8a8571', run: '#a6e22e',
    },
    editor: {
      rules: [
        { token: '', foreground: 'F8F8F2' },
        { token: 'comment', foreground: '88846F', fontStyle: 'italic' },
        { token: 'string', foreground: 'E6DB74' },
        { token: 'keyword', foreground: 'F92672' },
        { token: 'number', foreground: 'AE81FF' },
        { token: 'type', foreground: '66D9EF', fontStyle: 'italic' },
        { token: 'type.identifier', foreground: 'A6E22E' },
        { token: 'delimiter', foreground: 'F8F8F2' },
        { token: 'tag', foreground: 'F92672' },
        { token: 'attribute.name', foreground: 'A6E22E' },
        { token: 'attribute.value', foreground: 'E6DB74' },
        { token: 'regexp', foreground: 'E6DB74' },
      ],
      colors: {
        'editor.background': '#272822', 'editor.foreground': '#F8F8F2', 'editor.lineHighlightBackground': '#3E3D32',
        'editor.selectionBackground': '#49483E', 'editorCursor.foreground': '#F8F8F0',
        'editorLineNumber.foreground': '#90908A', 'editorLineNumber.activeForeground': '#C2C2BF',
        'editorIndentGuide.background1': '#464741', 'editorWhitespace.foreground': '#464741',
      },
    },
    term: { background: '#272822', foreground: '#f8f8f2', cursor: '#f8f8f0', selectionBackground: '#49483e' },
  },
  {
    id: 'solarized-light',
    label: 'Solarized Light',
    type: 'light',
    base: 'vs',
    syntax: {
      keyword: '859900', 'keyword.control': '859900',
      function: '268BD2', method: '268BD2', decorator: 'CB4B16',
      class: 'B58900', type: 'B58900', namespace: 'B58900', module: 'B58900', enum: 'B58900',
      identifier: '6C71C4', variable: '6C71C4', property: '6C71C4', parameter: '6C71C4 italic',
      'variable.readonly': 'CB4B16', enumMember: 'CB4B16',
      'variable.language': '268BD2', selfParameter: '268BD2', clsParameter: '268BD2',
      'constant.language': 'B58900', number: 'D33682', string: '2AA198', 'string.escape': 'DC322F',
      comment: '93A1A1 italic', operator: '657B83', delimiter: '657B83', 'delimiter.bracket.fstring': 'DC322F',
    },
    ui: {
      'editor-bg': '#fdf6e3', 'sidebar-bg': '#eee8d5', 'activity-bg': '#ddd6c1', 'tab-inactive-bg': '#e9e2cb',
      fg: '#586e75', 'fg-strong': '#073642', 'list-hover': '#e4ddc8', 'list-active': '#dfca88', 'list-focus': '#dfca88',
      accent: '#2aa198', 'input-bg': '#fdf6e3', border: '#d3cbb7', 'focus-border': '#b49471',
      'button-bg': '#ac9d57', 'button-hover': '#c3b16a', link: '#268bd2', run: '#859900',
    },
    editor: {
      rules: [
        { token: '', foreground: '657B83' },
        { token: 'comment', foreground: '93A1A1', fontStyle: 'italic' },
        { token: 'string', foreground: '2AA198' },
        { token: 'keyword', foreground: '859900' },
        { token: 'number', foreground: 'D33682' },
        { token: 'type', foreground: 'B58900' },
        { token: 'type.identifier', foreground: 'B58900' },
        { token: 'tag', foreground: '268BD2' },
        { token: 'attribute.name', foreground: '93A1A1' },
        { token: 'attribute.value', foreground: '2AA198' },
        { token: 'regexp', foreground: 'DC322F' },
      ],
      colors: {
        'editor.background': '#FDF6E3', 'editor.foreground': '#657B83', 'editor.lineHighlightBackground': '#EEE8D5',
        'editor.selectionBackground': '#EEE8D5', 'editorCursor.foreground': '#657B83',
        'editorLineNumber.foreground': '#93A1A1', 'editorLineNumber.activeForeground': '#567983',
      },
    },
    term: { background: '#fdf6e3', foreground: '#657b83', cursor: '#657b83', selectionBackground: '#eee8d5' },
  },
  {
    id: 'nord',
    label: 'Nord',
    type: 'dark',
    base: 'vs-dark',
    syntax: {
      keyword: '81A1C1', 'keyword.control': '81A1C1',
      function: '88C0D0', method: '88C0D0', decorator: 'D08770',
      class: '8FBCBB', type: '8FBCBB', namespace: '8FBCBB', module: '8FBCBB', enum: '8FBCBB',
      identifier: 'EBCB8B', variable: 'EBCB8B', property: 'EBCB8B', parameter: 'D08770 italic',
      'variable.readonly': 'EBCB8B', enumMember: 'B48EAD',
      'variable.language': '81A1C1', selfParameter: '81A1C1', clsParameter: '81A1C1',
      'constant.language': '81A1C1', number: 'B48EAD', string: 'A3BE8C', 'string.escape': 'EBCB8B',
      comment: '616E88 italic', operator: '81A1C1', delimiter: 'ECEFF4', 'delimiter.bracket.fstring': 'EBCB8B',
    },
    ui: {
      'editor-bg': '#2e3440', 'sidebar-bg': '#2e3440', 'activity-bg': '#2e3440', 'tab-inactive-bg': '#2e3440',
      fg: '#d8dee9', 'fg-strong': '#eceff4', 'list-hover': '#3b4252', 'list-active': '#434c5e', 'list-focus': '#4c566a',
      accent: '#5e81ac', 'input-bg': '#3b4252', border: '#3b4252', 'focus-border': '#88c0d0',
      'button-bg': '#5e81ac', 'button-hover': '#81a1c1', link: '#88c0d0', run: '#a3be8c', 'activity-inactive': '#7b88a1',
    },
    editor: {
      rules: [
        { token: '', foreground: 'D8DEE9' },
        { token: 'comment', foreground: '616E88', fontStyle: 'italic' },
        { token: 'string', foreground: 'A3BE8C' },
        { token: 'keyword', foreground: '81A1C1' },
        { token: 'number', foreground: 'B48EAD' },
        { token: 'type', foreground: '8FBCBB' },
        { token: 'type.identifier', foreground: '8FBCBB' },
        { token: 'delimiter', foreground: 'ECEFF4' },
        { token: 'tag', foreground: '81A1C1' },
        { token: 'attribute.name', foreground: '8FBCBB' },
        { token: 'attribute.value', foreground: 'A3BE8C' },
        { token: 'regexp', foreground: 'EBCB8B' },
      ],
      colors: {
        'editor.background': '#2E3440', 'editor.foreground': '#D8DEE9', 'editor.lineHighlightBackground': '#3B4252',
        'editor.selectionBackground': '#434C5E', 'editorCursor.foreground': '#D8DEE9',
        'editorLineNumber.foreground': '#4C566A', 'editorLineNumber.activeForeground': '#D8DEE9',
      },
    },
    term: { background: '#2e3440', foreground: '#d8dee9', cursor: '#d8dee9', selectionBackground: '#434c5e' },
  },
];

const THEME_KEY = 'mini-code.theme';
const THEME_VARS_KEY = 'mini-code.theme-vars'; // 시작할 때 깜빡임 없이 바로 적용하려고 저장
let currentTheme: ThemeDef = THEMES[0];

// 사용자 정의 Monaco 테마 등록
// 모든 테마를 Monaco 사용자 정의 테마로 등록 (문법 색 규칙 + 테마별 규칙/편집기 색)
for (const t of THEMES) {
  monaco.editor.defineTheme(t.id, {
    base: t.base,
    inherit: true,
    rules: [...syntaxRules(t), ...(t.editor?.rules ?? [])],
    colors: t.editor?.colors ?? {},
  });
}

function uiVarsOf(t: ThemeDef): UiVars {
  const v = { ...(t.type === 'light' ? LIGHT_UI : DARK_UI), ...t.ui };
  v['titlebar-bg'] ??= v['activity-bg']; // 테마를 바꿔도 이전 테마의 제목 표시줄 색이 남지 않게
  return v;
}

/** 지금 테마에 맞는 터미널 색 */
function termThemeOf(t: ThemeDef = currentTheme): TermColors {
  const ui = uiVarsOf(t);
  return {
    background: ui['editor-bg'],
    foreground: ui.fg,
    cursor: ui.fg,
    selectionBackground: t.type === 'light' ? '#add6ff' : '#264f78',
    ...(t.type === 'light' ? LIGHT_TERM : DARK_TERM),
    ...t.term,
  };
}

function applyTheme(t: ThemeDef, persist = true) {
  currentTheme = t;
  const vars = uiVarsOf(t);
  const root = document.documentElement;
  for (const [k, v] of Object.entries(vars)) root.style.setProperty(`--${k}`, v);
  root.style.colorScheme = t.type; // 스크롤바 등 기본 컨트롤 색
  root.dataset.theme = t.id;
  monaco.editor.setTheme(t.id);
  // 제목 표시줄 버튼 색 (menubar.ts 가 로드된 뒤에만)
  if (typeof updateTitleBarColors === 'function') updateTitleBarColors();
  // 이미 열린 터미널에도 적용 (terminal.ts 가 로드된 뒤에만)
  if (typeof sessions !== 'undefined') for (const s of sessions) s.term.options.theme = termThemeOf(t);
  if (persist) {
    localStorage.setItem(THEME_KEY, t.id);
    localStorage.setItem(THEME_VARS_KEY, JSON.stringify({ vars, scheme: t.type }));
  }
}

// ---------- 테마 선택 (방향키로 미리보기) ----------

function openThemePicker() {
  const box = el('theme-picker');
  const input = box.querySelector('input')!;
  const list = box.querySelector<HTMLElement>('.qp-list')!;
  const original = currentTheme;
  let items = THEMES;
  let sel = Math.max(0, THEMES.indexOf(currentTheme));
  let done = false;

  const render = () => {
    list.replaceChildren();
    items.forEach((t, i) => {
      const row = document.createElement('div');
      row.className = 'qo-item' + (i === sel ? ' selected' : '');
      const sw = document.createElement('span');
      sw.className = 'theme-swatch';
      const v = uiVarsOf(t);
      sw.style.background = `linear-gradient(135deg, ${v['editor-bg']} 50%, ${v.accent} 50%)`;
      const name = document.createElement('span');
      name.textContent = t.label;
      const kind = document.createElement('span');
      kind.className = 'qo-dir';
      kind.textContent = (t.type === 'dark' ? '어두운 테마' : '밝은 테마') + (t === original ? ' · 현재' : '');
      row.append(sw, name, kind);
      row.onmousemove = () => {
        if (sel !== i) {
          sel = i;
          preview();
        }
      };
      row.onmousedown = (e) => {
        e.preventDefault();
        sel = i;
        finish(true);
      };
      list.appendChild(row);
    });
    list.children[sel]?.scrollIntoView({ block: 'nearest' });
  };
  const preview = () => {
    if (items[sel]) applyTheme(items[sel], false);
    render();
  };
  const finish = (accept: boolean) => {
    if (done) return;
    done = true;
    box.hidden = true;
    input.onkeydown = input.oninput = input.onblur = null;
    applyTheme(accept && items[sel] ? items[sel] : original, true);
    editor.focus();
  };

  input.value = '';
  input.oninput = () => {
    const q = input.value.trim().toLowerCase();
    items = THEMES.filter((t) => t.label.toLowerCase().includes(q) || t.id.includes(q));
    sel = 0;
    preview();
  };
  input.onkeydown = (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!items.length) return;
      sel = (sel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      preview();
    } else if (e.key === 'Enter') {
      e.preventDefault();
      finish(true);
    } else if (e.key === 'Escape') {
      finish(false); // 원래 테마로 되돌림
    }
  };
  input.onblur = () => finish(false);
  box.hidden = false;
  render();
  input.focus();
}

commands['pick-theme'] = openThemePicker;

// 저장된 테마 적용
// 새 기본 테마가 나오기 전의 기본값('dark')을 쓰던 사람은 한 번만 새 기본 테마로 옮긴다
if (!localStorage.getItem('mini-code.theme-v2')) {
  localStorage.setItem('mini-code.theme-v2', '1');
  const saved = localStorage.getItem(THEME_KEY);
  if (!saved || saved === 'dark') localStorage.setItem(THEME_KEY, 'mini');
}
applyTheme(THEMES.find((t) => t.id === localStorage.getItem(THEME_KEY)) ?? THEMES[0]);
