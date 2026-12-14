# 펌프·장비 통합 매뉴얼 (사내 공용 웹)

PC·휴대폰 브라우저로 여는 사내 공용 매뉴얼입니다. 같은 주소를 여는 직원 모두가 같은 내용을 보고,
화면에서 고친 내용(브랜드·라인·모델·부품·사진)이 회사 공용 DB에 바로 저장되어 서로에게 반영됩니다.

- 주소: <https://agudwns779-sys.github.io/pump-manual/>
- 공용 DB: Firebase Realtime Database `https://pump-manual-default-rtdb.firebaseio.com/pump_edits`

## 쓰는 법

1. 오른쪽 위 `✏️ 편집` 을 켜면 제목·스펙은 눌러서, ✏️ 버튼으로 표·사진까지 고칠 수 있습니다.
2. 고치면 즉시 이 브라우저에 저장되고, 잠시 뒤 공용 DB에도 저장됩니다(상단 배지 `공용 DB 동기화됨`).
3. `＋` 로 새 모델·파트·라인·브랜드를 추가합니다.
4. 다른 직원의 수정은 10초마다, 또는 창을 다시 볼 때, 또는 상단 `⟳ 새로고침` 으로 받아옵니다.
5. 맨 아래 `Made by John Son` 은 그대로 둡니다.

## 파일

| 파일 | 설명 |
| --- | --- |
| `index.html` | 매뉴얼 본체(사진 포함 단일 파일). 앱 빌드 산출물 그대로 |
| `pmsync.js` | 공용 DB 실시간 동기화(저장·불러오기·상태 배지) + 오프라인 부트스트랩 |
| `sw.js` | 서비스 워커 — 오프라인 저장·갱신 (2026-12-14 추가) |
| `manifest.webmanifest` | 홈 화면 설치 정보(이름·색·아이콘) (2026-12-14 추가) |
| `icon-192/512.png`, `icon-192/512-maskable.png`, `apple-touch-icon.png` | 설치 아이콘 (2026-12-14 추가) |
| `tests/pwa_check.py` | 오프라인·설치 검수 스크립트(Playwright) |
| `.nojekyll` | GitHub Pages 가 파일을 그대로 올리도록 |

## 오프라인 · 홈 화면 설치 (2026-12-14)

창고·현장처럼 신호가 약한 곳에서도 매뉴얼이 열립니다.

- 한 번 연 뒤에는 신호가 끊겨도 마지막으로 본 매뉴얼·사진이 그대로 뜨고, 검색도 됩니다.
  (수정은 브라우저에 먼저 저장되고, 신호가 돌아오면 공용 DB로 올라갑니다.)
- **폰**: Chrome/삼성 인터넷에서 주소를 연 뒤 메뉴 → `홈 화면에 추가`(앱 설치). 아이콘을 누르면 주소창 없는 화면으로 열립니다.
- **PC**: Chrome/Edge 주소창 오른쪽의 설치 아이콘(또는 메뉴 → `앱 설치`)을 누르면 창 하나로 열립니다.
- 갱신 규칙: 매뉴얼을 다시 빌드해 `index.html` 만 올리면 됩니다(열 때마다 네트워크에서 새것을 먼저 받음).
  `sw.js` 를 고쳤을 때는 맨 위 `VERSION` 번호를 올려 예전 저장본을 지웁니다.
- 공용 DB(Firebase) 요청은 저장하지 않고 그대로 통과시킵니다.

검수:

```
LD_LIBRARY_PATH=/workspace/.browserlibs/root/usr/lib/x86_64-linux-gnu:/workspace/.libs/usr/lib/x86_64-linux-gnu \
  python3 tests/pwa_check.py .
```

`index.html` 은 `mini-apps/pump-manual` 빌드 결과이며, 빌드를 다시 할 때는 `pmsync.js` 를 부르는
`<script src="pmsync.js"></script>` 한 줄이 `</body>` 앞에 남아 있는지만 확인하면 됩니다.

## 공용 DB 구조

항목 ID 별로 나눠 저장하므로 여러 명이 동시에 서로 다른 항목을 고쳐도 덮어쓰지 않습니다.

```
pump_edits/
  brands/{브랜드ID}      series/{라인ID}      items/{장비ID}
  newBrands/{ID}         newSeries/{ID}       partPhotos/{파트명}
  ts/{종류}/{키}          마지막 저장 시각(ms) — 최신 것만 반영
  del/{종류}/{키}         삭제 시각(ms)
  meta/{rev, at}          바뀜 확인용 표식
```

## 주의

- 저장소는 공개이고, 공용 DB도 지금은 Firebase **테스트 모드(공개 읽기/쓰기)** 입니다.
  주소를 아는 사람은 누구나 읽고 쓸 수 있으므로, 회사 내부에서만 주소를 공유하세요.
  필요하면 Firebase 콘솔에서 보안 규칙과 접근 제한을 걸어야 합니다.
- 코드에는 토큰·비밀번호 같은 민감 정보를 넣지 않습니다. DB 주소만 씁니다.
- `↩ 초기화` 는 이 브라우저의 편집만 지웁니다. 공용 DB의 다른 직원 수정은 지워지지 않습니다.

배포된 실제 주소로도 같은 검수를 돌릴 수 있습니다.

```
python3 tests/pwa_check.py https://agudwns779-sys.github.io/pump-manual/
```
