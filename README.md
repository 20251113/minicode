# Mini Code

처음 코딩을 배우는 사람을 위한 가벼운 코드 편집기예요. VS Code 와 비슷하게 생겼지만,
오류를 한국어로 풀어 주고 필요한 라이브러리를 버튼 하나로 설치해 줘요.

- **바로 실행**: ▶ 버튼으로 Python, JavaScript/TypeScript, C/C++, Java, Go, Rust 등을 실행
- **오류 풀이**: 터미널에 나온 오류를 한국어로 설명하고, 그 줄로 이동하거나 AI 로 고치기
- **라이브러리 자동 설치**: pip, npm·bun·pnpm·yarn, go get, cargo add, Maven, C/C++ 헤더·SDL2·raylib 등
- **자동완성·오류 표시**: 언어 서버(basedpyright, clangd, jdtls, gopls, rust-analyzer)를 버튼으로 설치
- **AI 도우미**: 내 Anthropic API 키로 코드 설명·고치기 (선택)
- **Git·GitHub**: 커밋, 되돌리기, 실험 브랜치, GitHub 에 올리기
- **확장팩**: 새 언어의 색 입히기·실행·자동완성을 JSON 하나로 추가

## 내려받기

Windows 10/11 (64비트) 용 설치 파일과 포터블 실행 파일을 [Releases](../../releases) 에서 받을 수 있어요.

> 설치 파일에 아직 코드 서명이 없어서, 처음 실행할 때 Windows 가
> "Windows의 PC 보호" 창을 띄울 수 있어요. **추가 정보 → 실행** 을 누르면 설치돼요.

## 라이선스

- **소스 코드**: [MIT 라이선스](LICENSE). 자유롭게 보고, 고치고, 배포할 수 있어요.
- **"Mini Code" 이름과 로고**: MIT 에 포함되지 않아요. 고친 버전은 다른 이름과 로고로 배포해 주세요. → [TRADEMARKS.md](TRADEMARKS.md)
- **공식 배포판** (Releases 의 설치 파일): [이용약관](static/legal/EULA.txt)을 따라요. 무료로 쓸 수 있어요.
- **개인정보**: 사용 기록을 모으지 않아요. → [개인정보 안내](static/legal/PRIVACY.md)

VS Code 가 코드는 MIT 로 공개하고 "Visual Studio Code" 제품은 Microsoft 라이선스로 배포하는 것과 같은 방식이에요.

## 소스에서 빌드하기

필요한 것: Node.js 20 이상, Windows

```powershell
npm install
npm start          # 개발용으로 실행
npm run dist       # 설치 파일 만들기 (release 폴더)
```

고친 버전을 배포하려면 [TRADEMARKS.md](TRADEMARKS.md) 의 "고친 버전을 배포할 때" 를 먼저 봐 주세요.

## 버그 신고·제안

[Issues](../../issues) 에 남겨 주세요. 오류가 났다면 Mini Code 버전(도움말 → Mini Code 정보)과
어떤 파일을 실행했는지 함께 적어 주시면 빨리 고칠 수 있어요.
