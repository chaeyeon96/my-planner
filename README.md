# 나의 플래너

구글 캘린더와 양방향으로 동기화되는 달력 플래너. 폰과 PC 모두에서 앱처럼 설치해 쓸 수 있습니다(PWA).

## 기능 (1차)
- 월 달력, 다가오는 일정 목록, 선택한 날짜의 일정 패널
- 일정 추가·수정·삭제: 하루 종일, 여러 날, 장소(네이버·카카오·구글 지도 링크), 메모, 색
- 반복: 매일 / 매주 / 매월(같은 날짜) / 매월(n번째 요일) / 매년, 종료일
  - 반복 일정 수정·삭제 시 "이 일정만 / 모든 반복" 선택
- 구글 캘린더 연동: 내 캘린더 목록, 표시할 캘린더 선택, 대한민국 공휴일, 다른 캘린더로 옮기기
- 로그인 없이도 '이 기기' 캘린더에 저장 → 나중에 구글로 옮기기, JSON 백업
- 오프라인: 마지막으로 본 일정을 기기에 캐시
- 다크 모드, 폰에서 좌우로 밀어 달 넘기기, 단축키(←/→, n, t)

## 개발
```bash
npm install
cp .env.example .env.local   # 클라이언트 ID 넣기
npm run dev
```

## 구글 캘린더 연결 준비 (한 번만)
1. https://console.cloud.google.com 에서 새 프로젝트 만들기
2. "API 및 서비스 → 라이브러리"에서 **Google Calendar API**, **Google Drive API** 사용 설정
3. "OAuth 동의 화면": 외부(External), 앱 이름 입력, 테스트 사용자에 본인 구글 계정 추가
   - 데이터 액세스(범위): `calendar.events`, `calendar.calendarlist.readonly`, `drive.appdata`, `drive.file`
4. "사용자 인증 정보 → OAuth 클라이언트 ID → 웹 애플리케이션"
   - 승인된 JavaScript 원본: `https://<깃허브아이디>.github.io`, `http://localhost:5173`
5. 발급된 클라이언트 ID를
   - 로컬: `.env.local` 의 `VITE_GOOGLE_CLIENT_ID`
   - 배포: GitHub 저장소 Settings → Secrets and variables → Actions → **Variables** 에 `GOOGLE_CLIENT_ID`

> 테스트 모드에서는 테스트 사용자(최대 100명)만 로그인할 수 있어요. 일반 공개하려면 구글 앱 검수가 필요합니다.

## 배포
GitHub 저장소 Settings → Pages → Source를 **GitHub Actions** 로 바꾸면, `main`에 push할 때마다 자동 배포됩니다.

## 구조
```
src/
  main.js    화면·편집기·설정
  google.js  구글 로그인(GIS 토큰) + Calendar API
  local.js   '이 기기' 캘린더 (IndexedDB)
  recur.js   반복 규칙(RRULE) 만들기·펼치기
  store.js   IndexedDB / 설정 저장
  util.js    날짜 도우미, 색
```

## PC · 폰 동기화와 백업
- 일정: 구글 캘린더에 바로 저장
- 할 일·보드: 구글 드라이브의 앱 전용 숨김 공간(`appDataFolder`)에 `todos.json`으로 저장.
  앱을 열 때, 고칠 때, 앱으로 돌아올 때, 1분마다 동기화. 항목마다 더 나중에 고친 쪽이 남음
- 백업: 내 드라이브의 `my-planner` 폴더(앱이 만듦)에 `planner-backup-날짜.json`, 하루 한 번 자동

## 루틴 · 카테고리
- 루틴: 요일(매일/평일/주말/직접)·시작일·색, 주간 체크, 연속 기록, 이번 달 달성률·최장 연속·최근 20주 기록
- 카테고리: 구글 캘린더 일정 색 11가지에 이름을 붙여 사용(기본: 업무·개인·약속·중요).
  일정 색은 구글에 그대로 저장, 할 일·보드 카드에도 같은 색, 보드는 카테고리로 거르기

## 할 일 · 보드
- 할 일: 기간(시작일~마감일), 빠른 선택(오늘·내일·이번 주·다음 주·이번 달), 체크리스트, 메모
- 할 일 목록: 기한 지남 / 오늘 / 이번 주 / 예정 / 날짜 없음 / 완료
- 보드: 할 일 / 진행 중 / 완료 칸, 카드 끌어서 옮기기 (폰은 길게 눌러 끌기)

## 다음 단계 아이디어
할 일 목록(달력으로 끌어다 놓기), 보드 보기, 루틴·습관, D-day, 검색, 주간 보기, 일정 드래그로 옮기기
