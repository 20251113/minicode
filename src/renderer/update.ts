// 자동 업데이트 알림: 새 버전이 나오면(GitHub Releases 또는 내 빌드 폴더) 상태 표시줄에 "업데이트" 를 띄우고,
// 누르면 저장 확인 뒤 다시 시작하며 새 버전으로 바꾼다. (실제 작업은 main/updater.ts)

const statusUpdate = el('status-update');
let updateVersion: string | null = null;

function showUpdate(version: string, current: string) {
  const first = updateVersion !== version;
  updateVersion = version;
  statusUpdate.hidden = false;
  statusUpdate.textContent = `⬆ 업데이트 ${version}`;
  statusUpdate.title = `새 버전 ${version} 이 준비되었습니다 (지금 ${current}).\n클릭: 다시 시작해 업데이트`;
  if (first) toast(`Mini Code ${version} 이(가) 준비되었습니다. 오른쪽 아래 '업데이트' 를 누르면 다시 시작해 바꿉니다.`, 'info', 8000);
}

async function installUpdate() {
  const st = await ipc.updateStatus(true); // 누르면 온라인도 새로 확인
  if (st.downloading) return toast('새 버전을 내려받는 중입니다. 잠시만 기다려 주세요.');
  if (!st.available) {
    toast(st.dir || st.online ? `최신 버전입니다 (${st.current}).` : '개발 모드에서는 자동 업데이트를 쓰지 않습니다 (npm run dist 로 만든 앱에서 동작).');
    statusUpdate.hidden = true;
    return;
  }
  const online = st.available.source === 'online';
  const ok = await ipc.confirm(
    `Mini Code ${st.available.version} 으로 업데이트할까요?`,
    `지금 버전: ${st.current}. ` +
      (online ? '인터넷에서 새 버전을 내려받은 뒤(약 130MB) ' : '') +
      'Mini Code 를 닫고 새 버전으로 다시 엽니다. 그동안 작은 업데이트 창에 진행 상황이 보이고, 열려 있던 폴더와 파일은 그대로 다시 열립니다.' +
      (st.mode === 'setup' ? ' (설치된 자리에 덮어 설치합니다)' : online ? ' (새 Portable 을 지금 실행 파일 옆에 받아 엽니다)' : ' (빌드 폴더의 새 Portable 을 엽니다)') +
      ' 저장하지 않은 파일이 있으면 먼저 저장할지 묻습니다.',
    '다시 시작해 업데이트',
  );
  if (!ok) return;
  saveSession();
  if (online) {
    statusUpdate.textContent = '⬇ 업데이트 받는 중…';
    toast('새 버전을 내려받고 있어요. 다 받으면 Mini Code 가 다시 시작됩니다.', 'info', 6000);
  }
  const r = await ipc.updateInstall();
  if (!r.ok) {
    toast(r.message ?? '업데이트하지 못했습니다.', 'error', 8000);
    if (updateVersion) statusUpdate.textContent = `⬆ 업데이트 ${updateVersion}`;
  }
}

ipc.onUpdateProgress((p) => {
  statusUpdate.hidden = false;
  statusUpdate.textContent = p.pct === null ? `⬇ 업데이트 받는 중 ${p.mb.toFixed(0)}MB` : `⬇ 업데이트 받는 중 ${p.pct}%`;
});
ipc.onUpdateAvailable((info) => showUpdate(info.version, info.current));
statusUpdate.onclick = installUpdate;
// 창을 새로 고친 경우 등: 이미 알고 있는 새 버전이 있으면 다시 보여 준다
ipc.updateStatus().then((st) => st.available && showUpdate(st.available.version, st.current));

Object.assign(commands, {
  'check-update': installUpdate,
});
