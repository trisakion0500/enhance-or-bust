# 03_DEV_SETUP.md

# 로컬 개발 환경 설정

인프라 자동화(docker-compose 등)는 이 레포의 범위가 아니다 — 아래는 개발자가 로컬에
이미 설치된 MongoDB/Redis를 어떤 조건으로 띄워야 하는지에 대한 설명이다.

---

# 1. 사전 요구사항

| 항목 | 버전 |
|---|---|
| Node.js | 22 이상 — `--env-file` 플래그(네이티브 `.env` 로딩)를 쓰므로 이보다 낮으면 `dev`/`seed`/`start` 스크립트가 그대로 동작하지 않는다 |
| MongoDB | 반드시 replica set으로 기동(단일 노드 replica set도 가능) — 이유는 3.1절 |
| Redis | 버전 무관 |
| Git | 최신 버전 |

---

# 2. 저장소 클론

```bash
git clone https://github.com/trisakion0500/enhance-or-bust.git
cd enhance-or-bust
npm install
```

이 최상위 `npm install`이 `husky`를 설치하고 `prepare` 스크립트로 pre-commit
훅(커밋 전 크리덴셜 스캔)을 활성화한다 — 건너뛰어도 개발 자체는 가능하지만, 실수로
크리덴셜을 커밋하는 걸 막아주는 훅이 걸리지 않는다.

---

# 3. MongoDB / Redis 준비

## 3.1 MongoDB — replica set 기동

두 가지 이유로 standalone이 아니라 반드시 replica set이어야 한다:

1. 마스터 데이터 리로드가 Change Streams를 쓴다(`src/shared-kernel/masterData/masterDataWatcher.ts`) — Change Streams는 replica set(또는 샤드 클러스터)에서만 동작한다.
2. 전투 승리와 우편 수령(`player`+`player_mailbox`), 출석 캐치업 구매(`player`+`player_mailbox`+`player_attendance`), 마스터 데이터 저장이 멀티도큐먼트 트랜잭션을 쓴다 — MongoDB 트랜잭션도 replica set 전제다.

단일 노드를 replica set + 인증 활성화로 초기화하는 방법(참고용):

```bash
mongod --replSet rs0 --auth --dbpath <데이터 경로> --port 27017
```

다른 터미널에서 `mongosh`로 접속해(계정이 아직 없는 상태에서 로컬호스트로 접속하는
최초 1회는 MongoDB의 "localhost exception"으로 인증 없이도 허용된다):

```js
rs.initiate()
```

이미 일반 standalone으로 실행 중이던 인스턴스가 있다면 `--replSet --auth` 옵션을
추가해 재시작해야 한다. 단일 노드 replica set은 멤버 간 인증(keyFile)이 필요 없다 —
통신할 다른 멤버 자체가 없기 때문이다.

## 3.2 MongoDB 계정 생성

`mongo.ts`/`mongoLog.ts`가 메인 DB(`enhance_or_bust`)와 로그 DB
(`enhance_or_bust_log`)를 물리적으로 다른 계정으로 연결한다(계정이 각자 자기 DB에만
접근하도록 `authSource`를 분리 — 로그 DB 커넥션 장애가 메인 DB 인증에 영향을 주지
않게 하는 CLAUDE.md 로깅 원칙의 연장). 위 `rs.initiate()`에 이어서 같은 `mongosh`
세션에서 두 계정을 만든다:

```js
use enhance_or_bust
db.createUser({ user: "changeme", pwd: "changeme", roles: [{ role: "readWrite", db: "enhance_or_bust" }] })

use enhance_or_bust_log
db.createUser({ user: "changeme", pwd: "changeme", roles: [{ role: "readWrite", db: "enhance_or_bust_log" }] })
```

`user`/`pwd`는 각각 `.env`의 `MONGO_APP_USERNAME`/`MONGO_APP_PASSWORD`,
`MONGO_APP_USERNAME_LOG`/`MONGO_APP_PASSWORD_LOG`와 정확히 일치해야 한다(예시로
`.env.example` 기본값인 `changeme`를 그대로 썼다 — 실제 값으로 바꿨다면 여기도 맞춰
바꾼다). 이 단계를 건너뛰면 서버 기동 시 두 커넥션 모두 인증 실패로 연결되지 않는다.

## 3.3 Redis

세션/락/가입보류 저장용. 비밀번호를 설정해 뒀다면 `.env`의 `REDIS_PASSWORD`에
맞춰준다. 로컬 Redis 하나를 다른 프로젝트와 같이 쓴다면 `REDIS_KEY_PREFIX`로 키
네임스페이스를 분리한다(기본값 `eob:`).

---

# 4. 백엔드 설정

## 4.1 환경변수 설정

```bash
cp .env.example .env
```

`.env`를 열어 `changeme`로 표시된 값(Mongo/Redis 계정, 구글/페이스북 OAuth 클라이언트,
`GM_PLATFORM_API_KEY`, `COUPON_PLATFORM_API_KEY`/`_SECRET` 등)을 실제 값으로 채운다. 전체 변수 목록/기본값/설명은
`02_TECH_STACK.md`의 "환경변수" 절 참고 — 여기서 중복하지 않는다.

구글/페이스북 OAuth 클라이언트를 아직 안 만들었다면, 로그인 관련 라우트를 제외한
나머지(강화/합성/전투 등)는 e2e 테스트가 자체적으로 만든 `platformType: "test"`
플레이어로 검증되므로 당장 필요하지 않다.

## 4.2 마스터 데이터 시드 및 실행

```bash
npm run seed   # 마스터 데이터(카드 원형/등급/강화·합성 규칙/스테이지/카드드랍/랜덤박스/출석부) 최초 적재
npm run dev    # http://localhost:3999 (PORT로 변경 가능)
```

`npm run seed`는 여러 번 실행해도 안전하다(멱등 upsert) — 마스터데이터 값을 바꾼 뒤
다시 실행하면 반영되고, `master_data_meta`의 해당 컨텐츠 버전이 올라가 이미 뜬
서버가 있다면 Change Stream/폴링으로 자동 리로드된다.

---

# 5. 테스트

```bash
npm test
```

- Node 내장 테스트 러너(`node:test`)로 `src/**/*.test.ts`를 전부 실행한다. mock이나
  인메모리 DB 대역 없이 위에서 띄운 실제 로컬 Mongo/Redis에 붙되, 개발 DB와 분리된 **테스트
  전용 DB가 반드시 필요하다**(아래 5.1에서 먼저 준비). 먼저 `npm run dev`로 서버를 띄워둘
  필요는 없다(각 테스트 파일이 `createServer()`로 임시 포트에 직접 띄운다). 워처 재연결 테스트만
  예외로 가짜 Db를 쓴다(`22_TEST_STRATEGY.md`).
- 각 테스트는 자기 테스트 데이터를 직접 만들고 정리한다.

**⚠️ 주의**: 이 명령은 실행할 때마다 `.env.test`가 가리키는 메인/로그 DB의 컬렉션을 전부 삭제한 뒤
인덱스와 시드만 다시 채운다 — 수동으로 만들어둔 데이터가 있다면 전부 사라진다. 운영 DB나 다른
사람과 공유하는 DB를 가리키게 두지 말 것. DB 리셋만 따로 하고 싶으면 `npm run test:reset`.

개발·운영 DB 보호를 위해 리셋과 테스트 모두 아래 조건을 **전부** 만족할 때만 접속한다. 하나라도
어긋나면 접속하기 전에 "E2E 접속 중단" 오류로 멈추고, `.env.test`가 없으면 Node가 바로 오류를 낸다.

- 메인/로그 DB 이름(`MONGO_APP_DATABASE`/`MONGO_APP_DATABASE_LOG`)이 `_e2e`로 끝난다
- `MONGO_URI`의 호스트가 모두 `localhost`/`127.0.0.1`/`::1` 중 하나다(docker compose 서비스명을 쓰게
  되면 `src/infra/e2eGuard.ts`의 `ALLOWED_MONGO_HOSTS`에 추가)
- `REDIS_URL`의 DB 번호가 1 이상이고 `REDIS_KEY_PREFIX`가 `eob_e2e:`다

셸 환경변수는 `.env.test`보다 우선한다. 셸에 개발용 값이 남아 있으면 덮어쓰지 않고 위 검사에서 멈춘다.

**구성**:

| 파일 | 역할 |
|---|---|
| `src/infra/e2eGuard.ts` | 접속 대상 검사. `mongo.ts`/`mongoLog.ts`/`redis.ts`가 로드될 때 테스트 실행(`node --test` 또는 `*.test.ts` 직접 실행)이면 적용한다 |
| `src/infra/e2eGuard.test.ts` | 위 검사의 테스트 |
| `src/scripts/resetE2eDb.ts` | 테스트 전용 DB 리셋(컬렉션 삭제 → 인덱스 → 시드). `npm test`가 테스트 전에 1회 실행 |
| `src/ensureIndexes.ts` | 전체 인덱스 생성. 서버 기동과 리셋이 같이 쓴다 |
| `src/scripts/applyMasterDataSeed.ts` | 마스터 데이터 시드. `npm run seed`와 리셋이 같이 쓴다 |

## 5.1 테스트 전용 DB 준비(필수)

`.env.test.example`을 `.env.test`로 복사해 `changeme`를 실제 값으로 채운다. 테스트는 `.env`를 읽지
않으므로 이후 `.env`에 키를 추가하면 `.env.test`에도 추가한다. `.env.test`는 `.env`와 마찬가지로
gitignore 대상이라 각자 로컬에서만 관리한다.

```bash
cp .env.test.example .env.test
```

DB 계정은 개발용과 별도로, 3.2의 계정 생성 절차를 `enhance_or_bust_e2e`/`enhance_or_bust_log_e2e`
이름으로 반복해 만든다. 각 계정에 자기 DB의 `readWrite`만 주면 테스트 계정으로는 개발 DB에 접근할
수 없다. 컬렉션·인덱스·시드는 `npm test`가 만들므로 따로 준비하지 않는다.

Redis는 개발용과 같은 인스턴스를 쓰고 DB 번호와 프리픽스만 나눈다. 테스트가 남긴 세션 키는 리셋
대상이 아니며 TTL(기본 7일)로 사라진다.

---

# 6. 빌드/프로덕션 실행

```bash
npm run build   # tsc → dist/
npm start        # node --env-file=.env dist/index.js
```

---

# 7. 실행 확인

| 항목 | 확인 방법 |
|---|---|
| DB/Redis 연결 | 서버 기동 로그의 `connected to mongo db ...` 메시지 확인 |
| 마스터 데이터 적재 | 서버 기동 로그의 `마스터 데이터 캐시 적재 완료, change stream/폴링 워처 시작` 메시지 확인 |
| 게임 진입 | 구글/페이스북 OAuth를 설정했다면 브라우저에서 로그인, 아니면 `npm test`로 `platformType: "test"` 플레이어 경로 검증 |
