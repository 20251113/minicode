// 언어 서버(LSP) 클라이언트: 자동완성, 마우스 올리면 설명, 함수 인자 도움말, 정의로 이동,
// 오류 밑줄(진단), 의미 기반 색칠(semantic tokens)을 Monaco 에 연결한다.
// 서버 프로세스는 main/lsp.ts 가 띄우고 메시지만 전달한다.

/** 언어 서버 목록: 서버 이름 → 담당 언어(Monaco 언어 id) */
const LSP_SERVERS: Record<string, { label: string; languages: string[] }> = {
  python: { label: 'Python (basedpyright)', languages: ['python'] },
  clangd: { label: 'C/C++ (clangd)', languages: ['c', 'cpp'] },
  jdtls: { label: 'Java (jdtls)', languages: ['java'] },
  gopls: { label: 'Go (gopls)', languages: ['go'] },
  'rust-analyzer': { label: 'Rust (rust-analyzer)', languages: ['rust'] },
};
const serverFor = (lang: string) =>
  Object.keys(LSP_SERVERS).find((s) => LSP_SERVERS[s].languages.includes(lang)) ?? null;

/** 설치가 안 된 서버 (서버 이름 → 이유). 파일을 열 때마다 다시 시도하지 않게 기억한다. */
const lspMissing = new Map<string, { installable: boolean; message: string }>();
const lspToldMissing = new Set<string>(); // 없다고 알림을 이미 띄운 서버

/** basedpyright 분석 설정 (너무 엄격하지 않은 'standard' 모드) */
const PY_ANALYSIS = {
  typeCheckingMode: 'standard',
  diagnosticMode: 'openFilesOnly',
  autoImportCompletions: false, // 설정 '자동 import 제안' (켜면 자동완성이 느려진다)
  autoSearchPaths: true,
  useLibraryCodeForTypes: true,
  inlayHints: { variableTypes: false, callArgumentNames: false, functionReturnTypes: false, genericTypes: false },
};

/** 프로젝트 가상환경의 python.exe (packages.ts 가 찾아서 넣는다). 있으면 언어 서버가 그 환경의 패키지를 본다. */
let pyVenvPython: string | null = null;

type Pending = { resolve: (v: any) => void; reject: (e: any) => void };

class LspClient {
  readonly id: string;
  caps: any = {};
  ready: Promise<void>;
  alive = true;
  private seq = 0;
  private pending = new Map<number, Pending>();
  private docs = new Map<string, { model: monaco.editor.ITextModel; version: number; subs: monaco.IDisposable[] }>();
  private markReady!: () => void;

  constructor(readonly server: string, readonly root: string) {
    this.id = `${server}-${Date.now()}`;
    this.ready = new Promise((r) => (this.markReady = r));
  }

  async start() {
    const r = await ipc.lspStart(this.id, this.server, this.root);
    if (!r.ok) throw Object.assign(new Error(r.message), { missing: r.missing, installable: r.installable });
    const rootUri = monaco.Uri.file(this.root).toString();
    const res = await this.request('initialize', {
      processId: null,
      clientInfo: { name: 'Mini Code' },
      locale: 'ko',
      rootUri,
      workspaceFolders: [{ uri: rootUri, name: baseName(this.root) }],
      capabilities: {
        workspace: {
          configuration: true,
          workspaceFolders: true,
          applyEdit: true,
          workspaceEdit: { documentChanges: true },
          executeCommand: { dynamicRegistration: false },
          // 서버가 감시할 파일을 등록하게 한다 (pyright 는 이게 true 여야 파일 변경 알림을 처리한다)
          didChangeWatchedFiles: { dynamicRegistration: true },
        },
        textDocument: {
          synchronization: { didSave: true, dynamicRegistration: false },
          completion: {
            completionItem: {
              snippetSupport: true,
              documentationFormat: ['markdown', 'plaintext'],
              resolveSupport: { properties: ['documentation', 'detail'] },
              tagSupport: { valueSet: [1] },
            },
            contextSupport: true,
          },
          hover: { contentFormat: ['markdown', 'plaintext'] },
          signatureHelp: {
            signatureInformation: {
              documentationFormat: ['markdown', 'plaintext'],
              parameterInformation: { labelOffsetSupport: true },
              activeParameterSupport: true,
            },
            contextSupport: true,
          },
          definition: { linkSupport: true },
          typeDefinition: { linkSupport: true },
          implementation: { linkSupport: true },
          references: {},
          documentHighlight: {},
          rename: { prepareSupport: true },
          codeAction: {
            codeActionLiteralSupport: {
              codeActionKind: { valueSet: ['', 'quickfix', 'refactor', 'refactor.extract', 'refactor.inline', 'refactor.rewrite', 'source', 'source.organizeImports'] },
            },
            isPreferredSupport: true,
            resolveSupport: { properties: ['edit'] },
          },
          formatting: { dynamicRegistration: false },
          documentSymbol: { hierarchicalDocumentSymbolSupport: true, symbolKind: { valueSet: Array.from({ length: 26 }, (_, i) => i + 1) } },
          publishDiagnostics: { relatedInformation: false, tagSupport: { valueSet: [1, 2] } },
          semanticTokens: {
            requests: { full: true, range: false },
            tokenTypes: [],
            tokenModifiers: [],
            formats: ['relative'],
          },
        },
      },
      initializationOptions: {},
    });
    this.caps = res?.capabilities ?? {};
    this.notify('initialized', {});
    this.notify('workspace/didChangeConfiguration', { settings: {} });
    this.markReady();
  }

  request(method: string, params: unknown): Promise<any> {
    if (!this.alive) return Promise.reject(new Error('언어 서버가 종료되었습니다.'));
    const id = ++this.seq;
    ipc.lspSend(this.id, { jsonrpc: '2.0', id, method, params });
    return new Promise((resolve, reject) => this.pending.set(id, { resolve, reject }));
  }

  notify(method: string, params: unknown) {
    if (this.alive) ipc.lspSend(this.id, { jsonrpc: '2.0', method, params });
  }

  /** 요청을 취소할 수 있게 (Monaco 의 CancellationToken 연결) */
  requestCancellable(method: string, params: unknown, token?: monaco.CancellationToken) {
    const id = this.seq + 1;
    const p = this.request(method, params);
    token?.onCancellationRequested(() => this.notify('$/cancelRequest', { id }));
    return p;
  }

  handle(msg: any) {
    if (msg.id !== undefined && msg.method) return this.handleServerRequest(msg);
    if (msg.id !== undefined) {
      const p = this.pending.get(msg.id);
      if (!p) return;
      this.pending.delete(msg.id);
      if (msg.error) p.reject(msg.error);
      else p.resolve(msg.result);
      return;
    }
    if (msg.method === 'textDocument/publishDiagnostics') this.applyDiagnostics(msg.params);
  }

  private async handleServerRequest(msg: any) {
    let result: any = null;
    switch (msg.method) {
      case 'workspace/configuration':
        result = (msg.params?.items ?? []).map((it: { section?: string }) => {
          switch (it.section) {
            case 'python':
              return { analysis: PY_ANALYSIS, ...(pyVenvPython ? { pythonPath: pyVenvPython } : {}) };
            case 'python.analysis':
            case 'basedpyright.analysis':
              return PY_ANALYSIS;
            case 'basedpyright':
              return { analysis: PY_ANALYSIS, disableOrganizeImports: true };
            default:
              return null;
          }
        });
        break;
      case 'workspace/applyEdit':
        // 서버가 코드를 고쳐 달라고 요청 (빠른 수정 명령 실행 결과 등)
        result = { applied: await applyWorkspaceEdit(msg.params?.edit).catch(() => false) };
        break;
      case 'workspace/workspaceFolders':
        result = [{ uri: monaco.Uri.file(this.root).toString(), name: baseName(this.root) }];
        break;
      // client/registerCapability, window/workDoneProgress/create 등은 null 로 응답
    }
    ipc.lspSend(this.id, { jsonrpc: '2.0', id: msg.id, result });
  }

  // ---------- 문서 동기화 ----------

  openDoc(model: monaco.editor.ITextModel) {
    const uri = model.uri.toString();
    if (this.docs.has(uri)) return;
    const doc = { model, version: 1, subs: [] as monaco.IDisposable[] };
    this.docs.set(uri, doc);
    this.notify('textDocument/didOpen', {
      textDocument: { uri, languageId: model.getLanguageId(), version: doc.version, text: model.getValue() },
    });
    doc.subs.push(
      model.onDidChangeContent(() => {
        doc.version++;
        // 전체 내용을 보낸다 (단순하고 안전함)
        this.notify('textDocument/didChange', {
          textDocument: { uri, version: doc.version },
          contentChanges: [{ text: model.getValue() }],
        });
      }),
      model.onWillDispose(() => this.closeDoc(model)),
    );
  }

  closeDoc(model: monaco.editor.ITextModel) {
    const uri = model.uri.toString();
    const doc = this.docs.get(uri);
    if (!doc) return;
    doc.subs.forEach((d) => d.dispose());
    this.docs.delete(uri);
    monaco.editor.setModelMarkers(model, 'lsp', []);
    this.notify('textDocument/didClose', { textDocument: { uri } });
  }

  didSave(model: monaco.editor.ITextModel) {
    if (this.docs.has(model.uri.toString()))
      this.notify('textDocument/didSave', { textDocument: { uri: model.uri.toString() } });
  }

  hasDoc(model: monaco.editor.ITextModel) {
    return this.docs.has(model.uri.toString());
  }

  /** 서버가 보낸 진단 원본 (빠른 수정 요청에 그대로 돌려줘야 한다) */
  private rawDiagnostics = new Map<string, any[]>();
  diagnosticsFor(uri: string) {
    return this.rawDiagnostics.get(uriKey(uri));
  }

  private applyDiagnostics(params: { uri: string; diagnostics: any[] }) {
    this.rawDiagnostics.set(uriKey(params.uri), params.diagnostics);
    const model = findModelByUri(params.uri);
    if (!model) return;
    const sev = monaco.MarkerSeverity;
    monaco.editor.setModelMarkers(
      model,
      'lsp',
      params.diagnostics.map((d) => ({
        ...toMonacoRange(d.range),
        message: d.message,
        severity: [sev.Error, sev.Error, sev.Warning, sev.Info, sev.Hint][d.severity ?? 1],
        source: d.source,
        code: d.code === undefined ? undefined : String(d.code),
        tags: d.tags?.map((t: number) => (t === 1 ? monaco.MarkerTag.Unnecessary : monaco.MarkerTag.Deprecated)),
      })),
    );
    lspAnalyzed.fire(this.server); // 분석이 끝났으니 의미 기반 색칠을 다시 요청
  }

  stop() {
    if (!this.alive) return;
    for (const doc of [...this.docs.values()]) this.closeDoc(doc.model);
    this.request('shutdown', null)
      .catch(() => {})
      .finally(() => {
        this.notify('exit', null);
        this.alive = false;
        ipc.lspStop(this.id);
      });
    setTimeout(() => ipc.lspStop(this.id), 2000); // 응답이 없으면 강제 종료
  }

  onExit() {
    this.alive = false;
    for (const p of this.pending.values()) p.reject(new Error('언어 서버가 종료되었습니다.'));
    this.pending.clear();
    for (const doc of this.docs.values()) doc.subs.forEach((d) => d.dispose());
    this.docs.clear();
  }
}

/** 진단이 도착하면(=서버 분석 완료) 언어 이름과 함께 알린다. */
const lspAnalyzed = new monaco.Emitter<string>();

// ---------- 변환 도우미 ----------

const uriKey = (uri: string) => monaco.Uri.parse(uri).fsPath.replace(/\//g, '\\').toLowerCase();

function findModelByUri(uri: string) {
  const key = uriKey(uri);
  return monaco.editor.getModels().find((m) => m.uri.scheme === 'file' && uriKey(m.uri.toString()) === key) ?? null;
}

const toLspPos = (p: monaco.IPosition) => ({ line: p.lineNumber - 1, character: p.column - 1 });

function toMonacoRange(r: { start: { line: number; character: number }; end: { line: number; character: number } }) {
  return {
    startLineNumber: r.start.line + 1,
    startColumn: r.start.character + 1,
    endLineNumber: r.end.line + 1,
    endColumn: r.end.character + 1,
  };
}

function toMarkdown(doc: any): monaco.IMarkdownString | undefined {
  if (!doc) return undefined;
  if (typeof doc === 'string') return { value: doc };
  if (doc.kind === 'plaintext') return { value: doc.value.replace(/[\\`*_{}[\]()#+\-.!<>]/g, '\\$&') };
  if (doc.value !== undefined && doc.language) return { value: '```' + doc.language + '\n' + doc.value + '\n```' };
  return { value: doc.value ?? '' };
}

const COMPLETION_KINDS = [
  '', 'Text', 'Method', 'Function', 'Constructor', 'Field', 'Variable', 'Class', 'Interface', 'Module', 'Property',
  'Unit', 'Value', 'Enum', 'Keyword', 'Snippet', 'Color', 'File', 'Reference', 'Folder', 'EnumMember', 'Constant',
  'Struct', 'Event', 'Operator', 'TypeParameter',
] as const;

function toCompletionKind(k?: number) {
  const name = COMPLETION_KINDS[k ?? 1] || 'Text';
  return (monaco.languages.CompletionItemKind as any)[name] ?? monaco.languages.CompletionItemKind.Text;
}

// ---------- 클라이언트 관리 ----------

const lspClients = new Map<string, LspClient>(); // 서버 이름 -> client
const lspStarting = new Map<string, Promise<LspClient | null>>();

ipc.onLspMessage((id, msg) => {
  for (const c of lspClients.values()) if (c.id === id) c.handle(msg);
});
ipc.onLspExit((id) => {
  for (const [server, c] of lspClients) {
    if (c.id !== id) continue;
    c.onExit();
    lspClients.delete(server);
    setLspStatus(server, '중지됨');
  }
});
ipc.onLspLog((_id, text) => console.debug('[lsp]', text.trim()));

function lspRootFor(model: monaco.editor.ITextModel) {
  // 폴더를 안 열었으면 이미 실행 중인 서버를 그대로 쓴다 (파일마다 재시작하지 않도록)
  const server = serverFor(model.getLanguageId());
  return rootFolder ?? (server && lspClients.get(server)?.root) ?? dirName(model.uri.fsPath);
}

/** 저장했다고 서버에 알림 (renderer.ts 의 saveTab 에서 호출) */
function lspDidSave(model: monaco.editor.ITextModel) {
  clientOf(model.getLanguageId())?.didSave(model);
}

async function ensureClient(server: string, root: string): Promise<LspClient | null> {
  const cur = lspClients.get(server);
  if (cur && cur.alive && samePath(cur.root, root)) return cur;
  if (lspStarting.has(server)) {
    const c = await lspStarting.get(server)!;
    if (c && samePath(c.root, root)) return c;
  }
  cur?.stop();
  lspClients.delete(server);

  const p = (async () => {
    const c = new LspClient(server, root);
    setLspStatus(server, '시작 중...');
    try {
      lspClients.set(server, c);
      await c.start();
      for (const lang of LSP_SERVERS[server].languages) registerProviders(lang, c);
      setLspStatus(server, '준비됨');
      return c;
    } catch (err: any) {
      lspClients.delete(server);
      if (err?.missing) {
        lspMissing.set(server, { installable: !!err.installable, message: err.message });
        setLspStatus(server, err.installable ? '없음 — 클릭해서 설치' : '없음');
        // 상태 표시줄만 보고는 모르기 쉬워서, 이번 실행에서 처음 한 번은 알려 준다
        if (err.installable && !lspToldMissing.has(server)) {
          lspToldMissing.add(server);
          toast(`${LSP_SERVERS[server].label}: ${err.message} (아래 상태 표시줄의 "{ } 없음" 을 누르면 설치해요)`, 'info', 9000);
        }
      } else {
        console.error('언어 서버 시작 실패', err);
        setLspStatus(server, '시작 실패');
      }
      return null;
    }
  })();
  lspStarting.set(server, p);
  const c = await p;
  lspStarting.delete(server);
  return c;
}

/** 파일 모델이 열리면 해당 언어 서버에 알린다. */
async function lspAttach(model: monaco.editor.ITextModel) {
  const server = serverFor(model.getLanguageId());
  if (!server || lspMissing.has(server) || model.uri.scheme !== 'file' || model.isDisposed()) return;
  if (creatingPeekModel) return; // 참조 미리 보기용 모델 (lspfeatures.ts)
  const client = await ensureClient(server, lspRootFor(model));
  if (client && !model.isDisposed()) client.openDoc(model);
}

/** 서버의 언어로 된 열린 파일들을 (다시) 연결한다. */
function lspReattach(server: string) {
  monaco.editor
    .getModels()
    .filter((m) => serverFor(m.getLanguageId()) === server && m.uri.scheme === 'file')
    .forEach(lspAttach);
}

/** 탐색기에서 다른 폴더를 열면 서버를 새 폴더 기준으로 다시 시작한다. */
function lspOnRootChanged() {
  for (const server of [...lspClients.keys()]) {
    lspClients.get(server)?.stop();
    lspClients.delete(server);
    lspReattach(server);
  }
}

monaco.editor.onDidCreateModel((m) => lspAttach(m));
monaco.editor.getModels().forEach((m) => lspAttach(m));

// ---------- 설치 ----------

const lspInstalling = new Set<string>();
ipc.onLspInstallProgress((server, text) => setLspStatus(server, `설치 중: ${text}`));

async function installServer(server: string) {
  if (lspInstalling.has(server)) return;
  lspInstalling.add(server);
  try {
    const r = await ipc.lspInstall(server);
    if (r.ok) {
      toast(`${LSP_SERVERS[server].label} 설치 완료`);
      lspMissing.delete(server);
      lspReattach(server);
    } else if (r.error !== 'cancelled') {
      setLspStatus(server, '설치 실패');
      toast(`언어 서버 설치 실패: ${r.error}`, 'error', 8000);
    }
  } finally {
    lspInstalling.delete(server);
  }
}

// ---------- Monaco 기능 연결 (언어마다 한 번) ----------

const registeredLangs = new Set<string>();
/** 현재 클라이언트 (서버를 다시 시작해도 공급자는 그대로 쓰기 위해) */
const clientOf = (lang: string) => {
  const server = serverFor(lang);
  const c = server ? lspClients.get(server) : undefined;
  return c && c.alive ? c : null;
};

function registerProviders(lang: string, first: LspClient) {
  if (registeredLangs.has(lang)) return;
  registeredLangs.add(lang);
  const L = monaco.languages;
  const caps = first.caps;

  // 자동완성
  L.registerCompletionItemProvider(lang, {
    triggerCharacters: caps.completionProvider?.triggerCharacters ?? ['.'],
    async provideCompletionItems(model, position, context, token) {
      const c = clientOf(lang);
      if (!c || !c.hasDoc(model)) return { suggestions: [] };
      const res = await c
        .requestCancellable(
          'textDocument/completion',
          {
            textDocument: { uri: model.uri.toString() },
            position: toLspPos(position),
            context: { triggerKind: context.triggerKind + 1, triggerCharacter: context.triggerCharacter },
          },
          token,
        )
        .catch(() => null);
      const items: any[] = Array.isArray(res) ? res : (res?.items ?? []);
      const word = model.getWordUntilPosition(position);
      const defaultRange = new monaco.Range(position.lineNumber, word.startColumn, position.lineNumber, word.endColumn);
      return {
        incomplete: !!res?.isIncomplete,
        suggestions: items.map((it) => {
          const edit = it.textEdit;
          const editRange = edit?.range ?? edit?.replace;
          return {
            label: it.label,
            kind: toCompletionKind(it.kind),
            detail: it.detail,
            documentation: toMarkdown(it.documentation),
            sortText: it.sortText,
            filterText: it.filterText,
            preselect: it.preselect,
            insertText: edit?.newText ?? it.insertText ?? it.label,
            insertTextRules: it.insertTextFormat === 2 ? L.CompletionItemInsertTextRule.InsertAsSnippet : undefined,
            range: editRange ? toMonacoRange(editRange) : defaultRange,
            additionalTextEdits: it.additionalTextEdits?.map((e: any) => ({ range: toMonacoRange(e.range), text: e.newText })),
            tags: it.tags?.includes(1) || it.deprecated ? [L.CompletionItemTag.Deprecated] : undefined,
            _lsp: it,
          } as monaco.languages.CompletionItem & { _lsp: unknown };
        }),
      };
    },
    async resolveCompletionItem(item: any) {
      const c = clientOf(lang);
      if (!c || !c.caps.completionProvider?.resolveProvider || !item._lsp) return item;
      const r = await c.request('completionItem/resolve', item._lsp).catch(() => null);
      if (r) {
        item.detail = r.detail ?? item.detail;
        item.documentation = toMarkdown(r.documentation) ?? item.documentation;
      }
      return item;
    },
  });

  // 마우스를 올리면 설명
  L.registerHoverProvider(lang, {
    async provideHover(model, position, token) {
      const c = clientOf(lang);
      if (!c || !c.hasDoc(model)) return null;
      const r = await c
        .requestCancellable('textDocument/hover', { textDocument: { uri: model.uri.toString() }, position: toLspPos(position) }, token)
        .catch(() => null);
      if (!r?.contents) return null;
      const list = Array.isArray(r.contents) ? r.contents : [r.contents];
      return {
        contents: list.map(toMarkdown).filter(Boolean) as monaco.IMarkdownString[],
        range: r.range ? toMonacoRange(r.range) : undefined,
      };
    },
  });

  // 함수 인자 도움말
  L.registerSignatureHelpProvider(lang, {
    signatureHelpTriggerCharacters: caps.signatureHelpProvider?.triggerCharacters ?? ['(', ','],
    signatureHelpRetriggerCharacters: caps.signatureHelpProvider?.retriggerCharacters ?? [')'],
    async provideSignatureHelp(model, position, token, context) {
      const c = clientOf(lang);
      if (!c || !c.hasDoc(model)) return null;
      const r = await c
        .requestCancellable(
          'textDocument/signatureHelp',
          {
            textDocument: { uri: model.uri.toString() },
            position: toLspPos(position),
            context: {
              triggerKind: context.triggerKind,
              triggerCharacter: context.triggerCharacter,
              isRetrigger: context.isRetrigger,
            },
          },
          token,
        )
        .catch(() => null);
      if (!r?.signatures?.length) return null;
      return {
        value: {
          signatures: r.signatures.map((s: any) => ({
            label: s.label,
            documentation: toMarkdown(s.documentation),
            parameters: (s.parameters ?? []).map((p: any) => ({ label: p.label, documentation: toMarkdown(p.documentation) })),
            activeParameter: s.activeParameter,
          })),
          activeSignature: r.activeSignature ?? 0,
          activeParameter: r.activeParameter ?? 0,
        },
        dispose() {},
      };
    },
  });

  // 정의로 이동 (F12 / Ctrl+클릭)
  L.registerDefinitionProvider(lang, {
    async provideDefinition(model, position, token) {
      const c = clientOf(lang);
      if (!c || !c.hasDoc(model)) return null;
      const r = await c
        .requestCancellable('textDocument/definition', { textDocument: { uri: model.uri.toString() }, position: toLspPos(position) }, token)
        .catch(() => null);
      if (!r) return null;
      const list = Array.isArray(r) ? r : [r];
      await ensureModels(list.map((l: any) => l.targetUri ?? l.uri)); // 정의 미리 보기(Alt+F12)용
      return list.map((l: any) => ({
        uri: monaco.Uri.parse(l.targetUri ?? l.uri),
        range: toMonacoRange(l.targetSelectionRange ?? l.range),
      }));
    },
  });

  // 의미 기반 색칠 (모듈, 클래스, 함수, 변수, 매개변수 구분)
  const legend = caps.semanticTokensProvider?.legend;
  if (legend) {
    L.registerDocumentSemanticTokensProvider(lang, {
      onDidChange: (listener) => lspAnalyzed.event((s) => s === serverFor(lang) && listener()),
      getLegend: () => legend,
      async provideDocumentSemanticTokens(model, _lastResultId, token) {
        const c = clientOf(lang);
        if (!c || !c.hasDoc(model)) return null;
        const r = await c
          .requestCancellable('textDocument/semanticTokens/full', { textDocument: { uri: model.uri.toString() } }, token)
          .catch(() => null);
        if (!r?.data) return null;
        return { data: new Uint32Array(r.data), resultId: r.resultId };
      },
      releaseDocumentSemanticTokens() {},
    });
  }

  registerExtraProviders(lang, first); // lspfeatures.ts

  // 기호 목록 (개요 보기, Ctrl+Shift+O)
  if (caps.documentSymbolProvider) {
    L.registerDocumentSymbolProvider(lang, {
      displayName: LSP_SERVERS[serverFor(lang)!].label,
      async provideDocumentSymbols(model) {
        const syms = await lspDocumentSymbols(model);
        const conv = (x: OutlineSymbol): monaco.languages.DocumentSymbol => ({
          name: x.name,
          detail: x.detail ?? '',
          kind: (x.kind - 1) as monaco.languages.SymbolKind, // LSP 는 1부터, Monaco 는 0부터
          tags: [],
          range: x.range,
          selectionRange: x.selectionRange,
          children: x.children.map(conv),
        });
        return syms?.map(conv) ?? [];
      },
    });
  }

  // 문서 서식 (Shift+Alt+F): 서버가 지원할 때만 (clangd, jdtls, gopls, rust-analyzer)
  if (caps.documentFormattingProvider) {
    L.registerDocumentFormattingEditProvider(lang, {
      displayName: LSP_SERVERS[serverFor(lang)!].label,
      async provideDocumentFormattingEdits(model, options, token) {
        const c = clientOf(lang);
        if (!c || !c.hasDoc(model)) return null;
        const r = await c
          .requestCancellable(
            'textDocument/formatting',
            { textDocument: { uri: model.uri.toString() }, options: { tabSize: options.tabSize, insertSpaces: options.insertSpaces } },
            token,
          )
          .catch(() => null);
        return (r ?? []).map((e: any) => ({ range: toMonacoRange(e.range), text: e.newText }));
      },
    });
  }
}

/** 언어 서버에 문서의 기호(클래스, 함수 등) 목록 요청. 서버가 없거나 지원 안 하면 null */
async function lspDocumentSymbols(model: monaco.editor.ITextModel): Promise<OutlineSymbol[] | null> {
  const c = clientOf(model.getLanguageId());
  if (!c || !c.hasDoc(model) || !c.caps.documentSymbolProvider) return null;
  const r = await c.request('textDocument/documentSymbol', { textDocument: { uri: model.uri.toString() } }).catch(() => null);
  if (!Array.isArray(r)) return null;
  const toRange = (x: any) => monaco.Range.lift(toMonacoRange(x));
  // 계층형(DocumentSymbol) 또는 평면형(SymbolInformation) 둘 다 처리
  const conv = (x: any): OutlineSymbol => ({
    name: x.name,
    detail: x.detail,
    kind: x.kind,
    range: toRange(x.range ?? x.location.range),
    selectionRange: toRange(x.selectionRange ?? x.range ?? x.location.range),
    children: (x.children ?? []).map(conv),
  });
  return r.map(conv);
}

// 다른 파일로 "정의로 이동" 하면 그 파일을 탭으로 연다.
monaco.editor.registerEditorOpener({
  openCodeEditor(_source, resource, selectionOrPosition) {
    if (resource.scheme !== 'file') return false;
    openPath(resource.fsPath).then(() => {
      if (!selectionOrPosition) return;
      if ('startLineNumber' in selectionOrPosition) {
        editor.setSelection(selectionOrPosition);
        editor.revealRangeInCenter(selectionOrPosition);
      } else {
        editor.setPosition(selectionOrPosition);
        editor.revealPositionInCenter(selectionOrPosition);
      }
    });
    return true;
  },
});

// ---------- 상태 표시줄 ----------

const lspStatus = new Map<string, string>(); // 서버 이름 -> 상태 글자
function setLspStatus(server: string, text: string) {
  lspStatus.set(server, text);
  updateLspStatus();
}
function updateLspStatus() {
  const lang = activeTab()?.model.getLanguageId();
  const server = lang ? serverFor(lang) : null;
  const s = server ? lspStatus.get(server) : undefined;
  const elStatus = el('status-lsp');
  elStatus.hidden = !s;
  elStatus.textContent = s ? `{ } ${s}` : '';
  const missing = server ? lspMissing.get(server) : undefined;
  elStatus.title = s ? `${LSP_SERVERS[server!].label}: ${missing?.message ?? s}` : '';
  elStatus.classList.toggle('warn', !!missing);
}
eachEditor((ed) => ed.onDidChangeModel(updateLspStatus));
activeChanged.event(updateLspStatus);

// 상태를 누르면: 설치가 안 됐으면 설치, 아니면 안내
el('status-lsp').addEventListener('click', () => {
  const lang = activeTab()?.model.getLanguageId();
  const server = lang ? serverFor(lang) : null;
  if (!server) return;
  const missing = lspMissing.get(server);
  if (missing?.installable) installServer(server);
  else if (missing) toast(missing.message, 'info', 10000);
  else if (!lspClients.has(server)) lspReattach(server); // 멈춘 서버 다시 시작
});

// 폴더 안 파일이 생기거나 바뀌거나 지워지면 언어 서버에 알린다 (workspace/didChangeWatchedFiles).
// 이게 없으면 서버가 켜진 뒤에 만든 파일(예: Claude 가 만든 모듈)을 import 할 때 "확인할 수 없음" 이 뜬다.
ipc.onFsChanged((changes) => {
  const relevant = changes.filter((c) => !/[\/](__pycache__|node_modules|\.git)([\/]|$)/.test(c.path));
  if (!relevant.length) return;
  for (const c of lspClients.values()) {
    if (!c.alive) continue;
    // 경로 구분자(\ /)와 대소문자를 맞춰서 비교
    const norm = (p: string) => p.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
    const root = norm(c.root) + '/';
    const mine = relevant.filter((x) => norm(x.path).startsWith(root));
    if (!mine.length) continue;
    c.ready.then(() =>
      c.notify('workspace/didChangeWatchedFiles', {
        changes: mine.map((x) => ({ uri: monaco.Uri.file(x.path).toString(), type: x.type })),
      }),
    );
  }
});
