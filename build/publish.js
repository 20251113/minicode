// npm run dist 로 만든 버전을 GitHub Releases 에 올린다 (공식 배포).
//
//   1) package.json 의 miniCode.updateRepo 에 "계정/저장소" 를 적는다 (예: "myname/mini-code")
//   2) 터미널에서 토큰을 넣고 실행한다 (토큰은 화면이나 파일에 남기지 않는다)
//        $env:GH_TOKEN = "<GitHub 토큰>"; npm run publish
//      토큰: GitHub → Settings → Developer settings → Fine-grained tokens,
//            이 저장소만 선택, Repository permissions → Contents: Read and write
//   3) 바꾼 점을 release-notes.md 에 적어 두면 릴리스 설명으로 쓴다 (없으면 기본 문장)
//
// 초안(draft)으로 만들어 파일을 모두 올린 뒤 공개하므로, 올리는 도중에 사용자가 덜 올라간 버전을 받지 않는다.
// update.json 은 맨 마지막에 올린다.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const repo = pkg.miniCode?.updateRepo;
const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
const dir = path.join(root, pkg.build?.directories?.output ?? 'release');

function fail(msg) {
  console.error(`\n올리지 못했어요: ${msg}\n`);
  process.exit(1);
}

if (!repo || !/^[\w.-]+\/[\w.-]+$/.test(repo)) fail('package.json 의 miniCode.updateRepo 에 "계정/저장소" 를 적어 주세요.');
if (!token) fail('GH_TOKEN 환경 변수가 없어요.  $env:GH_TOKEN = "<토큰>"; npm run publish  처럼 실행해 주세요.');

let info;
try {
  info = JSON.parse(fs.readFileSync(path.join(dir, 'update.json'), 'utf8'));
} catch {
  fail('release/update.json 이 없어요. 먼저 npm run dist 를 해 주세요.');
}
if (info.version !== pkg.version) fail(`release/update.json(${info.version}) 과 package.json(${pkg.version}) 버전이 달라요. npm run dist 를 다시 해 주세요.`);

const files = [info.setup, info.setup && `${info.setup}.blockmap`, info.portable].filter((f) => f && fs.existsSync(path.join(dir, f)));
if (!info.setup || !files.includes(info.setup)) fail('설치 파일이 release 폴더에 없어요.');

const api = async (method, url, body, headers = {}) => {
  const res = await fetch(url.startsWith('http') ? url : `https://api.github.com${url}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'mini-code-publish',
      ...(body && !(body instanceof Buffer) ? { 'Content-Type': 'application/json' } : {}),
      ...headers,
    },
    body: body instanceof Buffer ? body : body ? JSON.stringify(body) : undefined,
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {}
  return { status: res.status, ok: res.ok, json, text };
};

(async () => {
  const tag = `v${info.version}`;
  console.log(`${repo} 에 ${tag} 를 올립니다…`);

  const me = await api('GET', `/repos/${repo}`);
  if (me.status === 401) fail('토큰이 맞지 않아요.');
  if (me.status === 404) fail(`저장소 ${repo} 를 찾지 못했어요 (이름 또는 토큰 권한 확인).`);
  if (me.json?.private) console.log('  주의: 비공개 저장소예요. 다른 사람은 업데이트를 받을 수 없어요. 공개 저장소로 바꿔 주세요.');

  const exist = await api('GET', `/repos/${repo}/releases/tags/${tag}`);
  if (exist.ok) fail(`${tag} 릴리스가 이미 있어요. npm run dist 로 새 버전을 만든 뒤 올려 주세요.`);

  const notesFile = path.join(root, 'release-notes.md');
  const notes = fs.existsSync(notesFile) ? fs.readFileSync(notesFile, 'utf8').trim() : `Mini Code ${info.version}`;
  const body =
    `${notes}\n\n---\n` +
    `**설치**: \`${info.setup}\` 을 받아 실행하세요.${info.portable ? ` 설치 없이 쓰려면 \`${info.portable}\`.` : ''}\n` +
    '처음 실행할 때 Windows 가 "PC 보호" 창을 띄우면 **추가 정보 → 실행** 을 누르세요 (아직 코드 서명이 없어요).\n\n' +
    '공식 배포판은 [이용약관](../../blob/main/static/legal/EULA.txt)을 따르고, 소스 코드는 [MIT](../../blob/main/LICENSE) 예요.';

  const created = await api('POST', `/repos/${repo}/releases`, { tag_name: tag, name: `Mini Code ${info.version}`, body, draft: true, prerelease: false });
  if (!created.ok) fail(`릴리스를 만들지 못했어요 (HTTP ${created.status}): ${created.json?.message ?? created.text.slice(0, 200)}\n  저장소에 커밋이 하나도 없으면 먼저 코드를 올려(push) 주세요.`);
  const rel = created.json;
  const uploadBase = rel.upload_url.replace(/\{.*$/, '');

  const upload = async (name, buf) => {
    process.stdout.write(`  올리는 중: ${name} (${(buf.length / 1048576).toFixed(1)}MB)… `);
    const r = await api('POST', `${uploadBase}?name=${encodeURIComponent(name)}`, buf, { 'Content-Type': 'application/octet-stream' });
    if (!r.ok) {
      console.log('실패');
      await api('DELETE', `/repos/${repo}/releases/${rel.id}`); // 덜 올라간 초안은 지운다
      fail(`${name} 를 올리지 못했어요 (HTTP ${r.status}): ${r.json?.message ?? ''}`);
    }
    console.log('완료');
  };

  for (const f of files) await upload(f, fs.readFileSync(path.join(dir, f)));
  await upload('update.json', Buffer.from(JSON.stringify(info, null, 2) + '\n'));

  const pub = await api('PATCH', `/repos/${repo}/releases/${rel.id}`, { draft: false, make_latest: 'true' });
  if (!pub.ok) fail(`초안을 공개하지 못했어요 (HTTP ${pub.status}). GitHub 웹에서 직접 Publish 를 눌러 주세요.`);
  console.log(`\n올렸어요: ${pub.json.html_url}`);
  console.log('Mini Code 를 쓰는 사람들은 몇 시간 안에 (또는 "업데이트 확인" 을 누르면 바로) 새 버전 알림을 받아요.');
})().catch((e) => fail(e?.message ?? String(e)));
