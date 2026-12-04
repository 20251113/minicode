# "Mini Code" 이름과 로고 사용 안내

Mini Code 의 **소스 코드**는 MIT 라이선스로 공개되어 있어 누구나 보고, 고치고, 다시 배포할 수 있어요.
하지만 **"Mini Code" 이름과 로고**는 MIT 라이선스에 포함되지 않아요. VS Code 가 코드는 공개하고
"Visual Studio Code" 이름과 로고는 Microsoft 만 쓰는 것과 같은 방식이에요.

## 해도 되는 것

- 소스 코드를 가져다 고치고, **다른 이름과 다른 로고로** 배포하기
- "Mini Code 를 바탕으로 만들었어요(based on Mini Code)" 처럼 출처를 밝히기
- 블로그·강의·리뷰에서 공식 Mini Code 를 소개하며 이름과 로고를 쓰기
- 공식 설치 파일로 받은 Mini Code 를 개인·업무·교육 목적으로 쓰기

## 허락 없이 하면 안 되는 것

- 고친 버전을 "Mini Code" 이름이나 로고로 배포하기
- 공식 배포판인 것처럼 보이게 하기 (예: "Mini Code 공식", "Mini Code Pro")
- 이름이나 로고를 다른 제품·서비스·도메인 이름에 쓰기
- 고친 버전이 공식 업데이트 서버(공식 GitHub 릴리스)에서 업데이트를 받도록 해 두기

## 고친 버전을 배포할 때

1. `package.json` 의 `productName`, `build.productName`, `build.appId` 를 바꾸세요.
2. `build/icon.png` 를 직접 만든 아이콘으로 바꾸세요.
3. 업데이트 주소(`package.json` 의 `miniCode.updateRepo`)를 자기 저장소로 바꾸거나 비워 두세요.

궁금한 점은 공식 저장소의 이슈로 물어봐 주세요.
