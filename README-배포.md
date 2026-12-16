# REAL CLAW ARCADE — 무료 2인 멀티 서버 (Cloudflare)

이 폴더 하나로 게임 페이지와 멀티 중계 서버가 같이 올라갑니다 (Cloudflare Workers 무료 플랜).

## 처음 한 번
1. Node.js 설치: https://nodejs.org 에서 LTS 버전 설치
2. Cloudflare 무료 가입: https://dash.cloudflare.com/sign-up
3. 이 폴더(wrangler.toml이 있는 곳)에서 터미널을 열고:
   ```
   npx wrangler login
   npx wrangler deploy
   ```
   - login: 브라우저가 열리면 Cloudflare 로그인 후 허용
   - deploy: 처음이면 workers.dev 하위 주소 이름을 정하라고 물을 수 있음 → 아무 영문 이름
4. 끝나면 `https://real-claw-arcade.<내이름>.workers.dev` 주소가 나옵니다.

## 친구와 하기
- 그 주소를 친구에게 보내면 끝 (로그인·가입 필요 없음, 휴대폰 브라우저 OK)
- 설정 → 함께하기에 "함께하는 중: 친구이름"이 뜨면 연결된 것
- 다른 사람과 방을 나누려면 주소 뒤에 `?room=team1` 처럼 영문·숫자 방 이름을 붙여서 둘 다 같은 주소로 접속

## 게임 업데이트
- `public` 폴더를 새 게임 파일로 바꾸고 `npx wrangler deploy` 다시 실행

## 무료 한도 (Cloudflare Workers Free)
- 요청 하루 100,000건, 받은 WebSocket 메시지는 20개 = 요청 1건
- 2명이 초당 12번씩 위치를 보내면 하루 수십 시간 플레이해도 한도 안
