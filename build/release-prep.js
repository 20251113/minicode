// npm run dist 전에: 버전을 하나 올리고(0.1.0 → 0.1.1), 업데이트를 찾을 폴더를 앱에 넣어 둔다.
// 실행 중인 Mini Code 는 이 폴더에 새 버전이 생기면 "다시 시작해 업데이트" 를 제안한다.

const fs = require('fs');
const path = require('path');

const root = path.join(__dirname, '..');
const pkgFile = path.join(root, 'package.json');
const pkg = JSON.parse(fs.readFileSync(pkgFile, 'utf8'));

const [major, minor, patch] = pkg.version.split('.').map(Number);
pkg.version = `${major}.${minor}.${patch + 1}`;
fs.writeFileSync(pkgFile, JSON.stringify(pkg, null, 2) + '\n');

const releaseDir = path.join(root, pkg.build?.directories?.output ?? 'release');
fs.mkdirSync(path.join(root, 'dist', 'main'), { recursive: true });
fs.writeFileSync(
  path.join(root, 'dist', 'main', 'build-info.js'),
  `// npm run dist 가 만든 파일 (build/release-prep.js)\nmodule.exports = ${JSON.stringify({ releaseDir, updateRepo: pkg.miniCode?.updateRepo || '', builtAt: new Date().toISOString() }, null, 2)};\n`,
);
console.log(`버전 ${pkg.version} 으로 빌드합니다. 업데이트 폴더: ${releaseDir}${pkg.miniCode?.updateRepo ? `, 온라인: github.com/${pkg.miniCode.updateRepo}` : ' (온라인 업데이트 꺼짐: package.json 의 miniCode.updateRepo 가 비어 있음)'}`);
