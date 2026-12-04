// 공식 배포판에 들어가는 오픈소스 라이브러리들의 라이선스를 모아 static/legal/ThirdPartyNotices.txt 를 만든다.
// npm run dist 때마다 다시 만든다. (Electron·Chromium 라이선스는 electron-builder 가 설치 폴더에 따로 넣는다)

const fs = require('fs');
const path = require('path');
const { execSync } = require('child_process');

const root = path.join(__dirname, '..');
const out = path.join(root, 'static', 'legal', 'ThirdPartyNotices.txt');

// 실제로 앱에 들어가는 것(production 의존성)만
const tree = JSON.parse(execSync('npm ls --omit=dev --all --json --long', { cwd: root, maxBuffer: 64 * 1024 * 1024 }).toString());

const pkgs = new Map();
(function walk(deps) {
  for (const [name, d] of Object.entries(deps ?? {})) {
    if (!d || !d.path || d.extraneous) continue;
    const key = `${name}@${d.version}`;
    if (!pkgs.has(key)) pkgs.set(key, { name, version: d.version, dir: d.path });
    walk(d.dependencies);
  }
})(tree.dependencies);

const LICENSE_FILES = /^((licen[cs]e|copying|notice)(\.(md|txt|markdown))?|thirdpartynotices(\.(md|txt))?)$/i;

const sections = [];
const missing = [];
for (const p of [...pkgs.values()].sort((a, b) => a.name.localeCompare(b.name))) {
  let meta = {};
  try {
    meta = JSON.parse(fs.readFileSync(path.join(p.dir, 'package.json'), 'utf8'));
  } catch {}
  const license = typeof meta.license === 'string' ? meta.license : meta.license?.type ?? (Array.isArray(meta.licenses) ? meta.licenses.map((l) => l.type).join(' OR ') : 'UNKNOWN');
  let files = [];
  try {
    files = fs.readdirSync(p.dir).filter((f) => LICENSE_FILES.test(f)).sort();
  } catch {}
  const texts = files.map((f) => fs.readFileSync(path.join(p.dir, f), 'utf8').trim());
  if (!texts.length) missing.push(`${p.name}@${p.version}`);
  const homepage = meta.homepage || (typeof meta.repository === 'string' ? meta.repository : meta.repository?.url) || '';
  sections.push(
    [
      '='.repeat(79),
      `${p.name} ${p.version}`,
      `License: ${license}`,
      homepage ? `Source: ${homepage}` : '',
      '-'.repeat(79),
      texts.length ? texts.join('\n\n') : `(이 패키지에는 라이선스 파일이 없습니다. package.json 의 license: ${license})`,
    ]
      .filter(Boolean)
      .join('\n'),
  );
}

const head = [
  'Mini Code 오픈소스 라이선스 고지 (Third-Party Notices)',
  '',
  'Mini Code 공식 배포판에는 아래 오픈소스 프로그램이 들어 있습니다. 각 프로그램은 자기 라이선스를 따릅니다.',
  'Electron 과 Chromium 의 라이선스는 설치 폴더의 LICENSE.electron.txt, LICENSES.chromium.html 에 있습니다.',
  '',
  `패키지 ${pkgs.size}개`,
  '',
].join('\n');

fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, head + '\n' + sections.join('\n\n') + '\n', 'utf8');
console.log(`오픈소스 고지: 패키지 ${pkgs.size}개 → ${path.relative(root, out)}`);
if (missing.length) console.log(`  라이선스 파일이 없는 패키지 ${missing.length}개: ${missing.join(', ')}`);
