// 현재 파일 실행 (F5 / ▶ 버튼): 확장자에 맞는 명령을 터미널(PowerShell)에서 실행한다.

/** PowerShell 작은따옴표 문자열 */
const psq = (s: string) => `'${s.replace(/'/g, "''")}'`;

/** 확장팩 없이도 되는 기본 실행 (Windows 스크립트) */
function builtinRunCommand(file: string): string | null {
  const name = baseName(file);
  const ext = name.includes('.') ? name.split('.').pop()!.toLowerCase() : '';
  const f = psq(name);
  switch (ext) {
    case 'ps1':
      return `powershell -ExecutionPolicy Bypass -File ${f}`;
    case 'bat':
    case 'cmd':
      return `cmd /c ${f}`;
    case 'sh':
      return `bash ${f}`;
    default:
      return null;
  }
}

async function runCurrentFile() {
  let t = activeTab();
  if (!t) return;
  // 실행 전에 저장 (새 파일이면 저장 위치를 묻는다)
  if (!t.path || isDirty(t)) {
    if (!(await saveTab(t))) return;
    t = activeTab()!;
  }
  const file = t.path!;
  const fromPack = await extRunFor(file);
  let cmd = fromPack?.cmd ?? builtinRunCommand(file);
  const cwd = fromPack?.cwd ?? dirName(file);
  if (!cmd) {
    const need = extSuggestFor(file);
    if (need) {
      const label = need.installed ? '켜기' : '설치';
      if (await ipc.confirm(`'${baseName(file)}' 을(를) 실행하려면 ${need.manifest.name} 확장팩이 필요해요.`, `확장팩을 ${label}하면 색 입히기, 실행, 자동완성을 쓸 수 있어요.`, label)) {
        if (need.installed) await extToggle(need);
        else await extInstall(need);
      }
    } else {
      const own = extPackForPath(file);
      if (own) toast(`${own.manifest.name} 확장팩에 '${baseName(file)}' 을(를) 실행하는 방법이 없어요. 확장 화면에서 팩을 고쳐 실행 명령을 넣을 수 있어요.`, 'info', 7000);
      else if (await ipc.confirm(`'${baseName(file)}' 파일은 실행 방법을 몰라요.`, '이 언어를 가르쳐 주는 확장팩을 직접 만들 수 있어요. 확장 화면을 열까요?', '확장 화면 열기')) showView('ext');
    }
    return;
  }
  // 이 실행 방법에만 필요한 프로그램 (예: Bun 프로젝트의 bun)
  if (fromPack?.needs?.command && !(await ipc.extCheckTool(String(fromPack.needs.command), (fromPack.needs.args ?? ['--version']).map(String))).ok) {
    const n = fromPack.needs;
    const pick = await ipc.choose(`이 파일을 실행하려면 ${n.name ?? n.command} 이(가) 필요한데, 이 컴퓨터에서 찾지 못했어요.`, '설치를 도와 드릴까요?\n방금 설치했다면 Mini Code 를 껐다 켜야 찾을 수 있어요.', ['설치 돕기', '취소']);
    if (pick === 0) await extInstallTool(fromPack.pack, n);
    return;
  }
  // 실행에 필요한 도구(gcc, rustc ...)가 없으면 먼저 설치를 권한다
  if (fromPack) {
    const missing = await extCheckTools(fromPack.pack);
    if (missing.length) {
      const names = missing.map((x: any) => x.name).join(', ');
      const pick = await ipc.choose(
        `실행하려면 ${names} 이(가) 필요한데, 이 컴퓨터에서 찾지 못했어요.`,
        '설치를 도와 드릴까요?\n방금 설치했다면 Mini Code 를 껐다 켜야 찾을 수 있어요.',
        ['설치 돕기', '그래도 실행', '취소'],
      );
      if (pick === 0) return extInstallTool(fromPack.pack, missing[0]);
      if (pick !== 1) return;
    }
  }
  // 파일이 있는 폴더(프로젝트면 프로젝트 폴더)에서 실행 (실행한 명령을 먼저 회색으로 보여 준다)
  const shown = `Write-Host ${psq('> ' + cmd)} -ForegroundColor DarkGray; `;
  await runInTerminal(shown + cmd, cwd, `실행: ${baseName(file)}`);
}

commands['run-file'] = runCurrentFile;
