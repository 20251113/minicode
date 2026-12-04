// 언어 서버 추가 기능: 모든 참조 찾기(Shift+F12), 이름 바꾸기(F2), 빠른 수정(Ctrl+.),
// 같은 기호 강조, 구현/타입 정의로 이동. 여러 파일을 고치는 편집(WorkspaceEdit)도 여기서 적용한다.

/** 탭 없이 "미리 보기(peek)" 용으로만 연 모델을 만드는 중이면 언어 서버에 보내지 않는다. */
let creatingPeekModel = false;

const isTabModel = (m: monaco.editor.ITextModel) => tabs.some((t) => t.model === m);

/** 다른 파일의 위치를 peek 창에 보여 주려면 그 파일의 모델이 있어야 한다. */
async function ensureModels(uris: string[]) {
  for (const u of new Set(uris)) {
    const uri = monaco.Uri.parse(u);
    if (uri.scheme !== 'file' || findModelByUri(u)) continue;
    try {
      const text = await ipc.readFile(uri.fsPath);
      if (findModelByUri(u)) continue;
      creatingPeekModel = true;
      monaco.editor.createModel(text, undefined, uri);
    } catch {
      /* 읽을 수 없는 파일은 건너뜀 */
    } finally {
      creatingPeekModel = false;
    }
  }
}

const lspToLocation = (l: any): monaco.languages.Location => ({
  uri: monaco.Uri.parse(l.targetUri ?? l.uri),
  range: toMonacoRange(l.targetSelectionRange ?? l.range),
});

async function lspLocations(lang: string, method: string, model: monaco.editor.ITextModel, position: monaco.Position, token: monaco.CancellationToken, extra: object = {}) {
  const c = clientOf(lang);
  if (!c || !c.hasDoc(model)) return null;
  const r = await c
    .requestCancellable(method, { textDocument: { uri: model.uri.toString() }, position: toLspPos(position), ...extra }, token)
    .catch(() => null);
  if (!r) return null;
  const list: any[] = Array.isArray(r) ? r : [r];
  await ensureModels(list.map((l) => l.targetUri ?? l.uri));
  return list.map(lspToLocation);
}

// ---------- 여러 파일 편집 적용 ----------

type FileEdits = { uri: string; edits: { range: any; newText: string }[] };

/** LSP WorkspaceEdit 을 파일별 편집 목록으로 펼친다. (파일 만들기/이름 바꾸기/삭제도 처리) */
async function flattenWorkspaceEdit(edit: any): Promise<FileEdits[]> {
  const out: FileEdits[] = [];
  if (edit?.documentChanges) {
    for (const ch of edit.documentChanges) {
      if (ch.kind === 'create') await ipc.createFile(monaco.Uri.parse(ch.uri).fsPath).catch(() => {});
      else if (ch.kind === 'rename') await ipc.rename(monaco.Uri.parse(ch.oldUri).fsPath, monaco.Uri.parse(ch.newUri).fsPath);
      else if (ch.kind === 'delete') await ipc.trash(monaco.Uri.parse(ch.uri).fsPath).catch(() => {});
      else if (ch.textDocument) out.push({ uri: ch.textDocument.uri, edits: ch.edits });
    }
  } else if (edit?.changes) {
    for (const [uri, edits] of Object.entries<any[]>(edit.changes)) out.push({ uri, edits });
  }
  return out;
}

/** 열려 있지 않은 파일은 디스크에서 읽어 고친 뒤 바로 저장한다. */
async function applyEditsOnDisk(uri: string, edits: FileEdits['edits']) {
  const path = monaco.Uri.parse(uri).fsPath;
  const text = await ipc.readFile(path);
  const tmp = monaco.editor.createModel(text); // inmemory 모델 (언어 서버에 안 보냄)
  try {
    tmp.applyEdits(edits.map((e) => ({ range: toMonacoRange(e.range), text: e.newText })));
    await ipc.writeFile(path, tmp.getValue());
  } finally {
    tmp.dispose();
  }
  // 미리 보기용 모델이 있으면 내용이 낡았으니 버린다.
  const peek = findModelByUri(uri);
  if (peek && !isTabModel(peek)) peek.dispose();
  // 언어 서버에 파일이 바뀌었다고 알려야 다른 파일의 오류 표시가 갱신된다.
  for (const c of lspClients.values()) {
    if (c.alive) c.notify('workspace/didChangeWatchedFiles', { changes: [{ uri, type: 2 }] });
  }
}

/** WorkspaceEdit 적용: 열린 파일은 편집기에서 (실행 취소 가능), 나머지는 디스크에 바로. */
async function applyWorkspaceEdit(edit: any): Promise<boolean> {
  const files = await flattenWorkspaceEdit(edit);
  let onDisk = 0;
  for (const f of files) {
    const model = findModelByUri(f.uri);
    if (model && isTabModel(model)) {
      model.pushStackElement();
      model.pushEditOperations([], f.edits.map((e) => ({ range: monaco.Range.lift(toMonacoRange(e.range)), text: e.newText })), () => null);
      model.pushStackElement();
    } else {
      await applyEditsOnDisk(f.uri, f.edits);
      onDisk++;
    }
  }
  if (onDisk) toast(`열려 있지 않은 파일 ${onDisk}개도 함께 고쳐서 저장했습니다.`);
  return true;
}

// ---------- 빠른 수정 (Ctrl+.) ----------

const CODE_ACTION_CMD = 'mini.lspCodeAction';
monaco.editor.registerCommand(CODE_ACTION_CMD, (_acc, lang: string, action: any) => runCodeAction(lang, action));

async function runCodeAction(lang: string, action: any) {
  const c = clientOf(lang);
  if (!c) return;
  try {
    // Command 만 있는 경우
    if (typeof action.command === 'string') {
      await c.request('workspace/executeCommand', { command: action.command, arguments: action.arguments });
      return;
    }
    let a = action;
    if (!a.edit && !a.command && c.caps.codeActionProvider?.resolveProvider) a = await c.request('codeAction/resolve', a);
    if (a.edit) await applyWorkspaceEdit(a.edit);
    if (a.command) await c.request('workspace/executeCommand', { command: a.command.command, arguments: a.command.arguments });
  } catch (err: any) {
    toast(`빠른 수정을 적용하지 못했습니다: ${err?.message ?? err}`, 'error');
  }
}

// ---------- 공급자 등록 (언어 서버가 처음 시작될 때 lsp.ts 가 호출) ----------

function registerExtraProviders(lang: string, first: LspClient) {
  const L = monaco.languages;
  const caps = first.caps;
  const uriOf = (m: monaco.editor.ITextModel) => ({ uri: m.uri.toString() });

  if (caps.referencesProvider) {
    L.registerReferenceProvider(lang, {
      provideReferences: async (model, position, context, token) =>
        (await lspLocations(lang, 'textDocument/references', model, position, token, {
          context: { includeDeclaration: context.includeDeclaration },
        })) ?? [],
    });
  }

  if (caps.implementationProvider) {
    L.registerImplementationProvider(lang, {
      provideImplementation: (model, position, token) => lspLocations(lang, 'textDocument/implementation', model, position, token),
    });
  }
  if (caps.typeDefinitionProvider) {
    L.registerTypeDefinitionProvider(lang, {
      provideTypeDefinition: (model, position, token) => lspLocations(lang, 'textDocument/typeDefinition', model, position, token),
    });
  }

  // 커서가 있는 기호와 같은 기호를 문서에서 모두 강조
  if (caps.documentHighlightProvider) {
    L.registerDocumentHighlightProvider(lang, {
      async provideDocumentHighlights(model, position, token) {
        const c = clientOf(lang);
        if (!c || !c.hasDoc(model)) return null;
        const r = await c
          .requestCancellable('textDocument/documentHighlight', { textDocument: uriOf(model), position: toLspPos(position) }, token)
          .catch(() => null);
        return (r ?? []).map((h: any) => ({ range: toMonacoRange(h.range), kind: (h.kind ?? 1) - 1 }));
      },
    });
  }

  // 이름 바꾸기 (F2): 프로젝트 전체의 같은 기호를 함께 바꾼다
  if (caps.renameProvider) {
    L.registerRenameProvider(lang, {
      async resolveRenameLocation(model, position, token) {
        const word = model.getWordAtPosition(position);
        const wordRange = word && new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
        const c = clientOf(lang);
        if (!c || !c.hasDoc(model) || !caps.renameProvider?.prepareProvider) {
          return wordRange ? { range: wordRange, text: word!.word } : { range: new monaco.Range(1, 1, 1, 1), text: '', rejectReason: '이름을 바꿀 수 있는 기호가 아닙니다.' };
        }
        const r = await c
          .requestCancellable('textDocument/prepareRename', { textDocument: uriOf(model), position: toLspPos(position) }, token)
          .catch(() => null);
        if (!r) return { range: wordRange ?? new monaco.Range(1, 1, 1, 1), text: '', rejectReason: '이름을 바꿀 수 있는 기호가 아닙니다.' };
        if (r.defaultBehavior && wordRange) return { range: wordRange, text: word!.word };
        const range = monaco.Range.lift(toMonacoRange(r.range ?? r));
        return { range, text: r.placeholder ?? model.getValueInRange(range) };
      },
      async provideRenameEdits(model, position, newName, token) {
        const c = clientOf(lang);
        if (!c || !c.hasDoc(model)) return { edits: [], rejectReason: '언어 서버가 준비되지 않았습니다.' };
        const r = await c
          .requestCancellable('textDocument/rename', { textDocument: uriOf(model), position: toLspPos(position), newName }, token)
          .catch((e) => ({ __error: e?.message ?? String(e) }));
        if (r?.__error) return { edits: [], rejectReason: r.__error };
        if (!r) return { edits: [], rejectReason: '바꿀 곳이 없습니다.' };
        // 열린 파일은 Monaco 가 적용(실행 취소 가능), 닫힌 파일은 디스크에 바로 저장
        const files = await flattenWorkspaceEdit(r);
        const edits: monaco.languages.IWorkspaceTextEdit[] = [];
        let onDisk = 0;
        for (const f of files) {
          const m = findModelByUri(f.uri);
          if (m && isTabModel(m)) {
            for (const e of f.edits) edits.push({ resource: m.uri, textEdit: { range: toMonacoRange(e.range), text: e.newText }, versionId: undefined });
          } else {
            await applyEditsOnDisk(f.uri, f.edits);
            onDisk++;
          }
        }
        if (onDisk) toast(`열려 있지 않은 파일 ${onDisk}개도 함께 바꿔서 저장했습니다.`);
        return { edits };
      },
    });
  }

  // 빠른 수정 / 리팩터링 (💡, Ctrl+.)
  if (caps.codeActionProvider) {
    L.registerCodeActionProvider(lang, {
      async provideCodeActions(model, range, context, token) {
        const c = clientOf(lang);
        if (!c || !c.hasDoc(model)) return { actions: [], dispose() {} };
        // 서버가 보낸 진단 원본 중 이 범위에 걸친 것
        const diags = (c.diagnosticsFor(model.uri.toString()) ?? []).filter((d: any) =>
          monaco.Range.areIntersectingOrTouching(monaco.Range.lift(toMonacoRange(d.range)), range),
        );
        const r = await c
          .requestCancellable(
            'textDocument/codeAction',
            {
              textDocument: uriOf(model),
              range: { start: toLspPos(range.getStartPosition()), end: toLspPos(range.getEndPosition()) },
              context: { diagnostics: diags, only: context.only ? [context.only] : undefined, triggerKind: context.trigger },
            },
            token,
          )
          .catch(() => null);
        const actions: monaco.languages.CodeAction[] = (r ?? []).map((a: any) => ({
          title: a.title,
          kind: typeof a.command === 'string' ? 'quickfix' : (a.kind ?? 'quickfix'),
          isPreferred: a.isPreferred,
          disabled: a.disabled?.reason,
          diagnostics: context.markers.filter((m) => (a.diagnostics ?? []).some((d: any) => d.message === m.message)),
          command: { id: CODE_ACTION_CMD, title: a.title, arguments: [lang, a] },
        }));
        return { actions, dispose() {} };
      },
    });
  }
}

