// 문서 서식 (코드 정리, Shift+Alt+F)
// - Python: ruff (main 프로세스에서 WebAssembly 로 실행)
// - JS/TS/JSON/HTML/CSS: Monaco 내장 서식기
// - C/C++, Java, Go, Rust: 언어 서버 (lsp.ts 에서 등록)

monaco.languages.registerDocumentFormattingEditProvider('python', {
  displayName: 'Ruff',
  async provideDocumentFormattingEdits(model, options) {
    const text = model.getValue();
    let out: string;
    try {
      out = await ipc.formatPython(text, options.tabSize, 88);
    } catch (err: any) {
      // 문법 오류가 있으면 정리하지 않는다.
      const msg = String(err?.message ?? err).replace(/^Error invoking remote method 'format:python': (Error: )?/, '');
      toast(`Python 서식 정리 실패 (문법 오류를 먼저 고치세요): ${msg}`, 'error', 6000);
      return [];
    }
    if (out === text) return [];
    return [{ range: model.getFullModelRange(), text: out }];
  },
});

/** 현재 문서 서식 정리. 지원하지 않는 언어면 알려 준다(quiet 이면 조용히). */
async function formatActiveDocument(quiet = false) {
  const t = activeTab();
  if (!t) return;
  const action = editor.getAction('editor.action.formatDocument');
  if (!action || !action.isSupported()) {
    if (quiet) return;
    const server = serverFor(t.model.getLanguageId());
    const missing = server ? lspMissing.get(server) : undefined;
    toast(
      missing
        ? `${LSP_SERVERS[server!].label} 언어 서버가 있어야 서식 정리를 할 수 있습니다. 아래 상태 표시줄을 눌러 설치하세요.`
        : server && !clientOf(t.model.getLanguageId())
          ? '언어 서버가 준비되면 서식 정리를 할 수 있습니다.'
          : `'${statusLang.textContent}' 파일은 서식 정리를 지원하지 않습니다.`,
      'info',
      5000,
    );
    return;
  }
  await action.run();
}

const runEditorAction = (id: string) => () => {
  editor.focus();
  editor.getAction(id)?.run();
};

Object.assign(commands, {
  'format-document': () => formatActiveDocument(),
  find: runEditorAction('actions.find'),
  replace: runEditorAction('editor.action.startFindReplaceAction'),
  'toggle-comment': runEditorAction('editor.action.commentLine'),
});

// Shift+Alt+F 를 Monaco 기본 동작 대신 우리 함수로 (지원 안 하는 언어일 때 안내하려고)
eachEditor((ed) => ed.addCommand(monaco.KeyMod.Shift | monaco.KeyMod.Alt | monaco.KeyCode.KeyF, () => formatActiveDocument()));
