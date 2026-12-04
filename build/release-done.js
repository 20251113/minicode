// npm run dist 가 끝난 뒤: 새 버전 정보를 release/update.json 에 쓰고, 지난 버전 파일을 정리한다.
// update.json 은 설치 파일이 다 만들어진 뒤에 쓰므로, 실행 중인 Mini Code 가 덜 만들어진 파일을 집어 가지 않는다.

const fs = require('fs');
const crypto = require('crypto');
const path = require('path');

const root = path.join(__dirname, '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const dir = path.join(root, pkg.build?.directories?.output ?? 'release');
const v = pkg.version;
const setup = `MiniCode-Setup-${v}.exe`;
const portable = `MiniCode-Portable-${v}.exe`;

const info = { version: v, builtAt: new Date().toISOString() };
if (fs.existsSync(path.join(dir, setup))) info.setup = setup;
if (fs.existsSync(path.join(dir, portable))) info.portable = portable;
// 온라인 업데이트가 받은 파일이 온전한지 확인하는 값 (SHA-512, base64) 과 크기
info.sha512 = {};
info.size = {};
for (const f of [info.setup, info.portable].filter(Boolean)) {
  const buf = fs.readFileSync(path.join(dir, f));
  info.sha512[f] = crypto.createHash('sha512').update(buf).digest('base64');
  info.size[f] = buf.length;
}
fs.writeFileSync(path.join(dir, 'update.json'), JSON.stringify(info, null, 2) + '\n');

// 지난 버전 설치 파일 정리 (지금 실행 중인 Portable 은 잠겨 있어 지워지지 않으면 그냥 둔다)
for (const f of fs.readdirSync(dir)) {
  const m = f.match(/^MiniCode-(Setup|Portable)-(\d+\.\d+\.\d+)\.exe(\.blockmap)?$/);
  if (!m || m[2] === v) continue;
  try {
    fs.unlinkSync(path.join(dir, f));
  } catch {
    /* 사용 중 */
  }
}
console.log(`업데이트 준비 완료: ${v} (${[info.setup, info.portable].filter(Boolean).join(', ')})`);
