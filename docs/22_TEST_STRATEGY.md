# 22_TEST_STRATEGY.md

- **E2E만 작성한다.** 단위 테스트는 아직 없음 — 도메인 로직이 라우트 하나당 서비스 함수
  하나로 단순해서 API 레벨 검증이 곧 로직 검증과 크게 다르지 않고, 실제로 값어치가 큰 건
  라우트→미들웨어→서비스→DB까지 이어지는 전체 경로가 맞물려 돌아가는지다.
- **Node 내장 테스트 러너**(`node:test`, `node:assert/strict`)만 쓴다. Jest/Vitest/
  Mocha 같은 테스트 프레임워크나 supertest 같은 HTTP 어서션 라이브러리를 추가하지
  않음 — Node 22 기준 내장 러너와 전역 `fetch`만으로 충분.
- **mock이나 인메모리 DB 대역 라이브러리**(mongodb-memory-server 등)를 쓰지 않고,
  로컬 개발용 실제 Mongo/Redis에 그대로 붙는다. `createServer()`(DI로 조립만 하고
  `listen()`은 안 하는 팩토리, `server.ts`)를 임시 포트로 띄워 `fetch`로 호출한다.
- **각 테스트가 자기 테스트 데이터**(플레이어 등)를 직접 만들고 `finally`에서 직접
  지운다 — 테스트 간 공유 상태 없이 독립적으로 격리. `platformType: "test"`로 실제
  구글/페이스북 로그인 유저와 구분되게 만든다.
- **파일 네이밍**: `*.e2e.test.ts`, 대상 라우트 파일 옆에 둔다(예:
  `enhancementRoutes.ts` ↔ `enhancementRoutes.e2e.test.ts`). `npm test`가
  `tsx --test`로 이 패턴을 전부 실행한다.
- 이 감사 로그 기능을 실제로 타는 테스트 파일(`requireAuth`를 거치는 모든 보호 라우트,
  또는 `runMailboxCleanupJob()`을 직접 호출하는 배치 테스트)은 로그 DB 커넥션
  (`mongoLogClient`)이 처음 열리므로, 그 테스트 파일의 `after()` 훅에도
  `mongoLogClient.close()`를 반드시 같이 추가해야 한다 — 안 하면 프로세스가 안 끝나
  테스트가 멈춘다.

## 현재 테스트 파일

`src/**/*.e2e.test.ts` 패턴에 걸리는 파일은 라우트/배치 도메인당 하나씩이다
(`src/contexts/{auth,battleStage,enhancement,synthesis,player,mailbox,attendance,gm,randomBox,coupon}/**` +
`mailboxCleanupService.e2e.test.ts`). 정확한 목록/개수는 리포지토리에서
`find src -name "*.e2e.test.ts"`로 항상 최신 상태를 직접 확인한다 — 이 문서에 개수를
고정해서 적지 않는 이유는 테스트가 늘어날 때마다 이 문서를 갱신해야 하는 드리프트를
피하기 위함이다.

### 쿠폰 테스트는 coupon_platform이 필요하다

`couponRoutes.e2e.test.ts`는 로컬에서 실행 중인 실제 coupon_platform에 붙는다. 관리 콘솔 계정을
환경변수 `COUPON_PLATFORM_TEST_LOGIN_ID`/`COUPON_PLATFORM_TEST_PASSWORD`(SUPER_ADMIN)로
지정해야 실행되고, 없으면 건너뛴다. 실제 `EOB` 프로젝트는 건드리지 않고 테스트 전용 프로젝트
`EOB_E2E`를 만들어 재사용하며, 테스트 캠페인은 종료 상태로 남는다(물리 삭제 미지원).

실행 순서:

1. 로컬 Mongo/Redis와 coupon_platform의 MySQL을 켠다.
2. coupon_platform을 실행한다 — 그 저장소의 `backend/`에서 `npm run start`(기본 포트 3001).
   이 레포 `.env`의 `COUPON_PLATFORM_BASE_URL`이 그 주소를 가리켜야 한다. confirm이
   `coupon_code_usage_id`를 받는 버전이어야 하고, DB의 `SP_COUPON_CONFIRM`도 같은 버전이어야 한다.
3. 이 레포 `.env`에 `COUPON_PLATFORM_TEST_LOGIN_ID`/`COUPON_PLATFORM_TEST_PASSWORD`를 채운다.
4. 쿠폰 테스트만 돌리거나, `npm test`로 전체를 돌린다.

   ```bash
   npx tsx --test --env-file=.env src/contexts/coupon/routes/couponRoutes.e2e.test.ts
   ```

`EOB_E2E` 프로젝트는 직접 만들 필요가 없다. 첫 실행 때 회사 `company_id=2` 아래에 자동으로
만들어지고, 이후 실행마다 secret을 재발급해 쓴다(그래서 두 곳에서 동시에 돌리면 안 된다).
계정을 지정했는데 coupon_platform이 꺼져 있으면 건너뛰지 않고 실패한다.

재처리 배치 테스트는 `player_coupon`의 미확인 건 전체를 처리하므로, 개발 DB에 다른 미확인 건이
남아 있으면 그 건의 미발송 우편도 함께 지급된다(새벽 배치와 같은 동작).
