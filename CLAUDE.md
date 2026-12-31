# CLAUDE.md

이 파일은 이 레포에서 작업하는 Claude Code에게 프로젝트 컨텍스트를 제공한다.

## 프로젝트 개요

- **게임 타이틀**: 강화하다 망함
- **레포명**: enhance-or-bust
- **장르**: 카드 수집형 방치(Idle) RPG
- **구성**: 서버 + 클라이언트 풀스택 프로젝트 (백엔드 전용 아님)
- **학습 목적**: MongoDB는 이 프로젝트에서 처음 사용해보는 학습 대상이다 — 낙관적 락,
  멀티도큐먼트 트랜잭션, Change Streams 등을 실전처럼 다뤄보기 위해 이 스택을 택했다.

기획 상세는 `docs/01_GAME_DESIGN.md` 참고. 이 문서는 확정 상태이며 임의로 변경하지 않는다.

## 기술 스택

| 영역 | 기술 |
|---|---|
| 백엔드 | Node.js + TypeScript |
| DB | MongoDB |
| 캐시 | Redis |
| 프론트엔드 | 바닐라 JavaScript |
| 아키텍처 | DDD (도메인 주도 설계) |

상세는 `docs/02_TECH_STACK.md` 참고.

### Redis 용도 (확정)

TECH_STACK.md의 "캐시/조회 최적화"라는 표현을 아래로 구체화한다.

- 세션/인증 토큰 관리
- 가입 보류 상태 — 닉네임 입력 전의 소셜 프로필을 10분 TTL로 임시 저장("인증 전략" 절 참고)
- 분산 락 — 낙관적 락 재시도 폭주 방지용 짧은 TTL 락 (예: 같은 플레이어의
  강화/합성/전투/랜덤박스 직접 뽑기 연타)
- 랭킹/리더보드(Sorted Set)는 현재 기획 범위 밖 — 랭킹 컨텐츠 추가 시 확장,
  지금 구현 대상 아님
- 모든 Redis 키는 `shared-kernel/redisKeys.ts`의 빌더 함수(`redisSessionKey()`/
  `redisPlayerSessionKey()`/`redisLockKey()`/`redisPendingRegistrationKey()`)로만
  만든다 — 호출부마다 `config.redisKeyPrefix`를 직접 붙이면 새 키 추가 시 프리픽스를
  빠뜨리는 실수가 나올 수 있어 한 곳으로 모음. 새 Redis 용도가 추가되면 이 파일에 빌더
  함수를 먼저 추가하고 재사용한다

## 로깅 설정 (확정)

- log4js 사용, 설정은 `config/log4js.json`에서 관리 (재빌드 없이 파일만 수정하면 반영)
- 서버 기동 시 `log4js.configure(configPath)`로 로드. `configPath`는 프로젝트
  루트(`process.cwd()`) 기준 절대경로로 계산 — dev(`tsx`, src 실행)/prod(`node`,
  dist 실행) 어느 쪽이든 안정적으로 같은 파일을 찾음
- 실시간 파일 watcher는 두지 않음 — 인스턴스 다수에서 리로드 타이밍 불일치,
  파일시스템 이벤트 불안정(에디터 저장 방식에 따른 중복/누락) 등 관리 비용만
  늘어남. 설정 변경은 기본적으로 프로세스 재시작으로 반영
- 예외적으로 `SIGHUP` 시그널 핸들러만 등록 — 명시적으로 시그널을 보냈을 때만
  `log4js.configure()`를 재호출해 무중단 재로드
- 설정 파일 로드 실패(파일 없음/JSON 문법 오류) 시 기본 콘솔 appender로
  폴백하고 에러 로그를 남김 — 로거 자체가 죽지 않게 함
- 환경별 설정 파일 분리(`log4js.${NODE_ENV}.json` 등)는 아직 하지 않음 —
  필요해지면 그때 도입
- `file`/`errFile`(`dateFile` appender) 둘 다 `numBackups: 30`(약 한 달치 보관)을 명시한다 —
  이 값을 지정하지 않으면 내부적으로 쓰는 streamroller가 `numBackups`를 **1로 기본
  적용**해 매일 자정 회전 때마다 어제 것보다 오래된 파일을 자동 `unlink`한다(문서화되지
  않은 기본값이라 스캐폴딩 때 놓쳤었고, 실사용 중 "어제 것까지만 남고 그 이전은 사라진다"로
  드러나 발견함). 보관 기간을 바꾸려면 이 값만 조정
- 클러스터(다중 인스턴스) 구동 대비 — 파일 계열 appender(`file`/`dateFile`)의
  `filename`에 인스턴스 식별자 suffix를 붙인다(`logger.ts`의 `withInstanceSuffix()`).
  여러 인스턴스가 같은 로그 파일에 동시에 쓰면 줄이 섞이거나 파일이 깨질 수 있어서다.
  식별자는 PM2 클러스터 모드가 자동으로 심어주는 `NODE_APP_INSTANCE`, 또는 Docker/k8s
  등 오케스트레이터가 명시적으로 주입하는 `INSTANCE_ID` 순으로 찾는다 — 이 값은 설정
  서비스가 아니라 부트스트랩 극초반에 `process.env`에서 직접 읽는다(로깅 설정 로드
  자체가 다른 모듈보다 먼저 실행돼 설정 서비스가 아직 준비되지 않았을 수 있음). 순수 OS
  `HOSTNAME`은 로컬 단일 인스턴스 개발 머신에도 항상 값이 있어 판단 기준으로 쓰지 않음
  (잘못 쓰면 단일 인스턴스에서도 불필요하게 파일명이 바뀐다). 둘 다 없으면(로컬 단일
  인스턴스) suffix 없이 기존 파일명(`logs/app.log`) 그대로 쓴다 — 지금 이 프로젝트는
  단일 인스턴스 전제라 실제로는 항상 이 경로를 탄다

## 감사 로그 / DAU 정책 (확정)

- 목적: 상태를 바꾸는 모든 액션에 대해 "언제/누가/어떤 액션/어떤 내용이 추가·수정·삭제됐는지"를
  남긴다. log4js 애플리케이션 로그(요청/응답 페어링)와는 별개 — 저건 운영 디버깅용, 이건
  게임 이벤트 감사/통계용
- 저장 위치: 로그 DB(`enhance_or_bust_log`, `infra/mongoLog.ts`)에 컨텐츠(도메인)별 컬렉션을
  분리해서 둔다(마스터데이터 로딩 전략의 "컨텐츠별 별도 컬렉션" 원칙과 동일) —
  `log_auth`/`log_enhancement`/`log_synthesis`/`log_battle_stage`/`log_mailbox`/
  `log_coupon`/`log_attendance`/`log_random_box`
- 공통 스키마: `{actorType, actorId, targetPlayerId, action, changes, occurredAt}`.
  `actorType`/`actorId`는 행위자 — `PLAYER`(playerId), `SYSTEM`(작업 이름, `shared-kernel/auditLog.ts`의
  `SYSTEM_ACTORS`: `attendance`/`coupon_reconcile`/`mailbox_cleanup`), `GM`(`X-GM-Operator-Id` 헤더 값,
  없으면 `GM_UNKNOWN`+경고 로그). `targetPlayerId`는 그 일이 일어난 플레이어(우편이면 수신자, 무관하면
  null)이며 플레이어별 조회와 인덱스의 기준이다. 플레이어 요청 없이 서버가 스스로 하는 작업을 새로
  만들면 `SYSTEM_ACTORS`에 먼저 추가한다.
  `changes`는 액션마다 내용이 달라 자유 형식 객체로 둔다
- 쓰기 시점: 메인 쓰기(player/player_mailbox)가 성공한 뒤에만 호출. 이 로그 기록 자체가 실패해도
  메인 흐름을 실패시키지 않고 try/catch로 삼키며 실패만 log4js에 남긴다(개발 컨벤션 7장 —
  로그 DB는 메인 트랜잭션과 절대 묶이지 않음, 로그 실패가 핵심 기능을 막으면 안 됨)
- 상태 변경이 없는 시도(예: 전투 패배)는 감사 로그(`*_logs`)엔 안 남긴다 — `withOptimisticRetry`의
  `shouldSave`가 저장 자체를 스킵하는 경우와 동일 기준. 단, 이 기준은 "상태를 바꾼 행위의
  감사 추적"이라는 감사 로그 목적에만 해당하고, 통계 목적 컬렉션(DAU/전투 시도)에는 적용되지
  않는다 — 아래 두 항목 참고
- DAU는 감사 로그와 별개 컬렉션(`stats_daily_active_players`)으로 집계한다 — "무엇이 바뀌었는지"가
  아니라 "오늘 활동했는지"만 필요해 목적이 다르다. `(playerId, date)` 유니크 인덱스로 인증된
  요청의 공용 진입점(`requireAuth`)에서 하루 1건만 삽입(SendMail과 동일한 멱등 삽입 패턴 —
  중복 키 에러 11000은 조용히 무시)
- 전투 스테이지 승률/카드 조합 통계도 감사 로그와 별개 컬렉션(`attempts_battle_stage`)으로
  집계한다 — "스테이지별 승률이 얼마인가"는 승리(감사 로그 대상)뿐 아니라 패배까지 포함해야
  계산 가능해, `log_battle_stage`(승리 시에만 기록)와는 목적이 다르다. `clearStage()`가
  `withOptimisticRetry` 밖에서(승패 무관, 매 호출 1건) 직접 기록하며, 출전 스쿼드의 카드
  원형 ID(`squadTemplateIds`)까지 남겨 어떤 카드 조합으로 이겼는지/졌는지 분석할 수 있게 한다
- 대상 액션 목록 — "상태"가 `구현됨`인 것만 실제로 `writeAuditLog()` 호출이 코드에 있다.
  나머지는 정책만 확정, 코드는 아직 없음(각 컨텍스트에 감사 로그를 추가할 때 이 표를
  그대로 구현 기준으로 삼는다):

  | 컬렉션 | action | changes | 상태 |
  |---|---|---|---|
  | `log_auth` | `register` | platformType, starterCardTemplateId, initialGold, name(입력한 닉네임) | 구현됨 |
  | `log_auth` | `login` | platformType | 구현됨 |
  | `log_auth` | `logout` | (없음 — 세션 종료만) | 구현됨 |
  | `log_enhancement` | `attempt` | cardId, success, destroyed, enhancementLevel(결과) | 구현됨 |
  | `log_synthesis` | `gradeUpgrade` | materialCardIds, success, resultCardId?, resultTemplateId? | 구현됨 |
  | `log_synthesis` | `enhanceMaterial` | targetCardId, materialCardIds, enhancementLevel(결과) | 구현됨 |
  | `log_battle_stage` | `clear` | stageId, clearedStage(결과), rewardGold, rewardEnhancementStone, rewardCardTemplateId, mailSourceId — 승리(=저장 발생) 시에만 | 구현됨 |
  | `log_mailbox` | `send` | mailId, title, attachments, sourceType, sourceId, GM 지급만 reason/approverId?/executionId? — 멱등 스킵(재발송 아님)은 기록 안 함. 캐치업 구매로 발송된 건은 mailId 없이 기록 | 구현됨 |
  | `log_mailbox` | `claim` | mailId, attachments(지급된 첨부) | 구현됨 |
  | `log_mailbox` | `delete` | mailId | 구현됨 |
  | `log_mailbox` | `cleanupBatch` | cutoff, deletedCount — 배치 요약 1건, targetPlayerId는 null(0건이면 상태 변경 없어 로그도 생략) | 구현됨 |
  | `log_mailbox` | `cleanup` | mailIds — 우편이 삭제된 플레이어마다 1건, targetPlayerId는 그 수신자 | 구현됨 |
  | `log_coupon` | `redeem` | code, usageId, attachments(지급된 첨부), missingTemplateIds?(없는 카드 원형이 있을 때만) | 구현됨 |
  | `log_attendance` | `attend` | defId, type, day, attachments(지급된 첨부) | 구현됨 |
  | `log_attendance` | `catchup_purchase` | defId, type, day, price, attachments(지급된 첨부) | 구현됨 |
  | `log_attendance` | `issue` | defId, type, startDate, endDate(최초 발급 1회만) | 구현됨 |
  | `log_attendance` | `reset` | defId, type, rotationCount, startDate, endDate, attendedDays, catchupPurchaseCount(로테이션 시 문서를 in-place로 리셋하기 직전, 덮어써지는 옛 사이클의 최종 상태) | 구현됨 |
  | `log_random_box` | `draw` | boxType, boxId, resultCardId, resultTemplateId — 다이아 직접 뽑기(`POST /random-box/*`)만 해당. 우편 경유 개봉은 별도 기록 없이 `log_mailbox`의 `claim`(`attachments.cardTemplateIds`)에 이미 실제 결과가 남는다 | 구현됨 |
  | `stats_daily_active_players` | (감사 로그 아님, DAU 전용) | {playerId, date} 유니크 인덱스, 하루 1건 | 구현됨 |
  | `attempts_battle_stage` | `attempt` | (감사 로그 아님, 통계 전용) stageId, squadCardIds, squadTemplateIds, won, clearedStage — 승패 무관 매 시도 | 구현됨 |

## 바운디드 컨텍스트 (DDD)

8개로 분리:

1. **Inventory** — 카드 보유
2. **Enhancement** — 강화
3. **Synthesis** — 합성
4. **Progression** — 레벨업
5. **Economy** — 재화 (골드/강화석/다이아)
6. **Mailbox** — 우편
7. **Battle-Stage** — 전투 판정
8. **RandomBox** — 랜덤박스(가챠) 뽑기

각 컨텍스트는 독립된 도메인 모델과 Repository를 가진다. 컨텍스트 간 직접 참조를 피하고
필요 시 도메인 이벤트나 애플리케이션 서비스 계층을 통해 연동한다.

> 참고: 플레이어의 Inventory·Economy·Progression과 전투 진행 상태(clearedStage)는 player
> 문서 하나에 담긴 하나의 애그리게잇(Player)이다([컨텍스트 맵](docs/diagrams/contexts.html))
> — DDD에서 애그리게잇 경계는 곧 원자성 경계이므로 이 문서는 낙관적 락 하나로 원자적으로
> 바뀐다. 그래서 Repository도 컨텍스트별로
> 나누지 않고 `PlayerRepository` 하나로 둔다. 컨텍스트별 도메인 엔티티/값객체(Card,
> Inventory, Economy 등)는 `Player` 애그리게잇 내부 구성요소로 계속 분리 관리한다 —
> 코드 조직 목적의 논리적 분리일 뿐, 별도 Repository/영속성 경계는 아니다. 상세는 아래
> "MongoDB 데이터 모델링 / 원자성 전략" 섹션 참고.

## 인증 전략 (확정)

- 로그인/회원가입은 소셜 로그인만 지원(구글/페이스북) — 별도 회원가입 폼/비밀번호 없음
- 구글 로그인 플로우는 `GOOGLE_AUTH_FLOW` 환경변수로 택일한다(둘 다 상시 지원, 활성화된
  쪽 라우트만 등록됨). 서비스 요구사항이 아니라 학습 목적으로 둘 다 구현해둔 것 —
  운영상 어느 한쪽이 필요해서 나뉜 게 아니다
  - `id_token`(기본값, Google Identity Services): 프론트가 구글 ID 토큰(credential)을
    받아 `POST /auth/google`로 전달
  - `authorization_code`(OAuth 2.0 Authorization Code Flow): 프론트가
    `GET /auth/google/login`으로 이동 → 구글 동의 화면 → `GET /auth/google/callback`
    (`code` + `state` CSRF 검증) → 서버가 `GOOGLE_CLIENT_SECRET`으로 code를 토큰과 교환.
    Client Secret은 confidential client(서버)만 보관하며 프론트엔 절대 노출하지 않는다
  - 두 플로우 모두 결국 `google-auth-library`의 `verifyIdToken()`으로 서명/audience를
    검증해 `sub`(구글 고유 사용자 ID)를 추출하고(공통 매핑은 `toProfile()`), 이후
    로그인/가입 처리는 `authService.ts`의 `loginOrRegister()`로 합류한다. 클라이언트가
    주장하는 값이 아니라 토큰 자체를 서버가 검증 — 서버 권위 원칙
- 페이스북 로그인은 Authorization Code Flow 하나만 지원한다(`GET /auth/facebook/login` →
  페이스북 동의 화면 → `GET /auth/facebook/callback`, `code`+`state` CSRF 검증은 구글과
  같은 `oauthState` 쿠키를 재사용) — 구글과 달리 `GOOGLE_AUTH_FLOW` 같은 토글이 없고 항상
  등록된다. 페이스북엔 구글 GIS에 대응하는 서명된 ID 토큰 발급 수단이 없어(opaque access
  token만 줌) 이중 플로우 자체가 성립하지 않는다. "검증"은 서명 확인이 아니라 그 access
  token으로 실제 Graph API(`/me`)를 호출해봐서 성공하는지로 대신한다(`facebookAuth.ts`의
  `exchangeFacebookAuthCode()`). 공식 Node SDK가 없어(Meta 공식 패키지는 Business/광고
  API용이고 로그인과 무관, 커뮤니티 패키지는 유지보수 끊김) 새 의존성 추가 없이 Node 22
  전역 `fetch`로 REST 호출 2번(코드 교환, 프로필 조회)만 직접 구현했다
- 리다이렉트 기반 프로바이더(구글 authorization_code, 페이스북, 향후 네이버 등)는
  `socialAuthProvider.ts`의 `SocialAuthProvider` 인터페이스(`{platformType,
  generateAuthUrl(state), exchangeAuthCode(code)}`, 클래스 상속이 아니라 플레인 객체 —
  이 코드베이스 전체가 클래스 계층 없이 함수 위주라 상속을 새로 들이면 이질적)로
  다형성을 둔다. 각 프로바이더의 infra 모듈(`googleAuth.ts`의 `googleAuthCodeProvider`,
  `facebookAuth.ts`의 `facebookAuthProvider`)이 이 인터페이스를 구현한 객체를 export하고,
  `authRoutes.ts`는 `socialProviders` 배열(레지스트리)을 순회하며
  `GET /auth/:platformType/login`/`GET /auth/:platformType/callback`을 한 루프에서
  등록한다 — `authService.ts`의 `loginWithSocialProvider(provider, code, playerRepository)`도
  프로바이더별 분기 없이 이 인터페이스 하나로 처리한다. **새 프로바이더 추가 시 손댈
  범위는 (1) `config/env.ts`에 자격증명 3줄, (2) 새 infra 모듈(동의 URL 생성 +
  code→프로필 교환 + provider 객체 export) 하나, (3) `authRoutes.ts`의 레지스트리 배열에
  한 줄 추가뿐** — 라우트/`authService.ts`는 더 건드리지 않는다. 구글 GIS(id_token, POST
  방식)만 예외로 이 레지스트리 밖에 별도 분기로 남는다(리다이렉트 기반이 아니라 인터페이스
  자체가 안 맞음, 학습 목적 특수 케이스). 프로필도 원본 필드명이 달라도(`sub`/`id`,
  `picture` 중첩 객체 등) 각 infra 모듈이 `SocialProfile`(`{sub, name?, email?,
  picture?}`) 공통 형태로 변환해 반환한다
- `Player.playerId`(`player._id`)는 구글 `sub`/페이스북 `id` 같은 프로바이더 값을 그대로
  쓰지 않고 `randomUUID()`로 발급하는 내부 전용 식별자다. 대신 `platformType`(예: "google",
  "facebook")과 `platformUserId`(프로바이더별 고유 ID) 필드를 별도로 두고, 이 둘의 조합에
  MongoDB 복합 unique 인덱스를 건다(MySQL로 치면 `(platform_type, platform_user_id)` UK와
  동일한 역할 — `MongoPlayerRepository.ensureIndexes()`, 서버 기동 시 1회 호출). `playerId`를
  프로바이더 값과 분리해두는 이유: 로그인 수단이 늘거나, 여러 로그인 수단을 한 플레이어에
  연결하는 기능이 생겨도(현재는 다루지 않음 — 같은 사람이 구글/페이스북 각각으로 로그인하면
  서로 다른 Player로 생성된다) `playerId` 체계 자체는 안 바뀐다
  - 로그인 조회는 `PlayerRepository.findByPlatform(platformType, platformUserId)`로
    한다 — 로그인 시점엔 아직 내부 `playerId`를 모르므로 이게 진입점
  - `randomUUID()`는 인스턴스 간 조율 없이 각자 로컬에서 생성해도 안전(122비트 랜덤,
    충돌 확률상 무해)하고, MySQL `AUTO_INCREMENT`처럼 단일 진실 공급원이 필요 없어
    서비스 서버를 N대로 늘려도 영향 없다. MongoDB가 1대(레플리카셋 포함)인 한 프라이머리가
    하나뿐이라 unique 인덱스가 동시 요청 순서를 항상 일관되게 판정한다
- 최초 로그인(신규 사용자)은 소셜 인증만으로 바로 Player를 만들지 않고, 닉네임을 입력받은
  뒤에야 가입을 완료한다(디폴트 닉네임은 플랫폼이 제공한 닉네임) — `loginOrRegister()`는
  기존 플레이어면 즉시 로그인(세션 발급)하지만, 처음 보는 `(platformType, platformUserId)`면
  Player를 만드는 대신 소셜 프로필(`platformType`/`platformUserId`/`name`/`email`/`picture`)을
  `pendingRegistrationStore.ts`를 통해 Redis에 10분 TTL로 보류하고 가입 보류 토큰만 반환한다
  (`authService.ts`의 `LoginResult` 유니온 — `{status:"login", sessionToken}` 또는
  `{status:"pending", token, defaultName}`). 이 토큰은 URL이 아니라 httpOnly 쿠키
  (`pendingRegistrationToken`)로만 오간다(리퍼러로 새는 것을 피하기 위함) — GIS(`POST
  /auth/google` 응답의 `pendingRegistration`/`defaultName` 필드)와 리다이렉트 플로우(구글
  authorization_code/페이스북 콜백이 `/?register=1`로 리다이렉트) 둘 다 이 쿠키를 거쳐
  같은 두 엔드포인트로 합류한다: `GET /auth/register/pending`(쿠키의 토큰으로 보류된
  기본 닉네임 조회, 프론트가 입력 폼을 이 값으로 미리 채움)과 `POST
  /auth/register/complete`(닉네임을 받아 그제서야 `completeRegistration()`이 최저 등급
  원형 중 랜덤 1장 시작 카드 + 초기 골드 1000으로 Player를 실제 생성하고 세션을 발급).
  가입 보류 상태에서 닉네임 입력 전에 이탈해도 데이터 손실이 없다 — 아직 아무것도 저장되지
  않았으므로 그냥 Redis TTL로 조용히 사라지고, 다시 로그인하면 같은 보류 흐름이 반복될 뿐이다.
  이름/프로필 사진은 이렇게 가입 시점에만 가져오고 이후 프로바이더와 재동기화하지 않는다 —
  닉네임/프로필 사진을 게임 내에서 바꾸는 기능이 나중에 추가될 수 있는데, 프로바이더 쪽과
  계속 동기화하면 게임 내 변경을 도로 덮어쓰게 되기 때문. `PlayerRepository.create()`는
  삽입 전용(update 아님)이며, 동시 가입 완료 레이스로 unique 인덱스 중복 에러(11000)가 나면
  조용히 무시한다 — 이때 자신이 만든 `playerId`가 실제로 저장됐다는 보장이 없으므로, 호출부
  (`authService.ts`의 `completeRegistration()`)는 그 뒤 반드시 `findByPlatform`으로 실제
  저장된 `playerId`를 다시 조회해 세션을 발급한다
- 세션은 랜덤 opaque 토큰을 발급해 Redis에 `session:<token> → playerId` 형태로
  TTL(기본 7일, `SESSION_TTL_SEC`)과 함께 저장한다(Redis 용도 절의 "세션/인증 토큰 관리"
  그대로). JWT처럼 자체 서명된 토큰이 아니라, Redis에서 지우면 즉시 무효화할 수 있다
- **중복 로그인 방지(1계정 1세션)**: `playerId → 현재 세션 토큰` 역방향 매핑
  (`playerSession:<playerId>`, `redisKeys.ts`의 `redisPlayerSessionKey()`)을 별도로 두고,
  `createSession()`이 새 세션 발급 전 이 매핑으로 이전 토큰을 찾아 먼저 무효화한다. 그래서
  같은 계정으로 다른 기기/브라우저에서 로그인하면 이전 세션은 즉시 끊긴다(여러 기기 동시
  로그인 허용 정책이 아님). `deleteSession()`(로그아웃)도 이 역방향 매핑을 함께 지운다
- 세션 토큰은 httpOnly 쿠키(`sessionToken`)로 내려준다. 프론트(정적 파일)와 API를 같은
  오리진에서 같이 서빙하므로 CORS 설정이 필요 없다
- 로그아웃은 `POST /auth/logout`(`authRoutes.ts`) — 쿠키의 세션 토큰으로 Redis 세션을
  지우고(`sessionStore.ts`의 `deleteSession()`) 쿠키도 함께 삭제한다. `requireAuth`를
  붙이지 않고 쿠키가 없거나 이미 만료된 토큰이어도 그냥 성공 처리한다 — 로그아웃은 "로그인
  안 된 상태로 만들기"가 목적이라 이미 그 상태여도 실패로 볼 이유가 없는 멱등 동작
- 로그인 이후 요청을 세션으로 인증하는 미들웨어 `requireAuth`(`src/shared-kernel/sessionAuth.ts`)가
  `sessionToken` 쿠키를 Redis 세션과 대조해 `req.playerId`를 세팅한다. 전역 `app.use`가 아니라
  보호가 필요한 라우터에 개별적으로 붙이는 방식 — 강화 라우터(`enhancementRoutes.ts`)가 첫
  적용 사례이며, 새 보호 라우트를 추가할 때마다 그 라우터에 `router.use(requireAuth)`로 붙인다
- 앱(모바일) 확장 시: iOS/Android는 구글 콘솔에 플랫폼별 Client ID를 추가 등록하되, 앱에서
  ID 토큰을 요청할 때 이 웹 Client ID를 대상(audience)으로 지정하는 게 구글 권장 방식이라
  (`serverClientId`/`serverClientID` 옵션) 서버 코드는 변경 없이 그대로 동작한다. 그래서
  audience 배열 지원 같은 선제적 변경은 지금 하지 않는다

## 핵심 게임 규칙 요약

- **카드 등급**: N(60%, 공10-20) / R(30%, 25-40) / SR(8%, 50-80) / SSR(2%, 100-150)
- **강화**: +0~15단계, 1단계당 공격력 +5%
  - +0~5: 100% 성공
  - +6~10: 70% 성공, 실패해도 카드 유지
  - +11~15: 40% 성공, 실패 시 10% 확률로 카드 파괴
- **합성**: 동일 등급 3장 → 상위 등급 1장 (성공률 80%), 또는 동일 카드 2장+골드 → 강화+1 (100% 안전)
- **레벨업**: 최대 60레벨, 필요 EXP = 50 × level^1.5, 레벨당 공격력 +2%
- **스테이지**: 100개. 출전 스쿼드(최대 5장, 공유 체력 풀) vs 몬스터(체력/공격력/방어력/원소,
  기본값 × 1.15^스테이지번호로 지수 증가)의 라운드제 턴 전투. 원소 3종(fire/water/grass)
  상성으로 데미지 1.2배/0.8배. `clearedStage` 이하 재도전(파밍) 가능하되 보상은
  `farmRewardRate`만큼 축소, `clearedStage+1` 초과는 진입 차단. **서버가 카드 스탯 기준으로
  직접 시뮬레이션 판정**하며 클라이언트가 보내는 전투 결과는 신뢰하지 않는다. 상세는
  `docs/01_GAME_DESIGN.md` 6절.
- **우편**: 발송 후 7일 만료, 중복 수령 방지 필요

## 현재 상태

- 기획 문서(GAME_DESIGN.md), README, TECH_STACK.md는 완성되어 있음
- 부트스트랩(Mongo/Redis 연결, log4js 로깅, 에러 핸들링 스켈레톤, Express 서버 골격),
  Player 애그리게잇(Inventory/Economy) + MongoPlayerRepository(낙관적 락), 마스터
  데이터 13종 캐시/Change Stream 워처(지수 백오프 포함)/시드 스크립트, 구글 로그인
  연동 신규가입/로그인(`GOOGLE_AUTH_FLOW`로 `id_token`/`authorization_code` 선택,
  최초 가입 시 이름/이메일/프로필 사진 저장) + Redis 세션 발급, 세션 인증 미들웨어
  (`requireAuth`), 강화 API(`POST /enhancement/:cardId`, `requireAuth` 적용 — 낙관적
  락 충돌 시 애플리케이션 레벨 재조회·재시도), 합성 API(`POST /synthesis/grade-upgrade`
  — 동일 등급 3장 소모, 80% 성공, 실패 시 소재 1장만 소모; `POST
  /synthesis/enhance-material` — 대상 카드 외 동일 원형 2장+골드 소모, 100% 성공으로
  대상 카드 강화 단계 +1. 강화/합성/전투-스테이지/랜덤박스 직접 뽑기 모두 재조회·재시도 루프가 동일해
  `shared-kernel/optimisticPlayerWrite.ts`의 `withOptimisticRetry()` 공용 헬퍼로 통합
  — Redis 짧은 TTL 락(`redisLock.ts`의 `withPlayerLock()`, 플레이어 단위, TTL 5초)으로
  전체를 감싸 같은 플레이어의 연타가 낙관적 락 재시도 폭주로 이어지는 것을 막는다. 락
  획득 실패(짧게 3회·50ms 간격 재시도 후 포기) 시 대기하지 않고 즉시 `COMMON.LOCKED`(429)로
  거부(fail-fast) — 정합성은 이미 `version` 낙관적 락이 보장하므로 이 락은 순수 부하
  최적화이고, 대기시켜 처리량을 늘리기보다 연타 자체를 막는 쪽을 택함), 전투/
  스테이지 API(`POST /battle-stage/:stageId/clear` — 출전 스쿼드 vs 몬스터 라운드제
  시뮬레이션. 승리 시 EXP(출전 카드에만)와 `clearedStage`(최초 클리어 `clearedStage+1`일
  때만 갱신, 파밍 승리는 갱신 안 함)는 Player 애그리게잇에 즉시 반영하고, 골드/확률적
  강화석(파밍 재도전 시 `farmRewardRate`만큼 축소)은 우편으로 발송한다 — player 저장과
  우편 insert를 트랜잭션 하나로 묶어, 우편을 못 넣으면 클리어도 롤백된다(상세는 "MongoDB
  데이터 모델링 / 원자성 전략" 절). `sourceId`는 재시도 루프 밖에서 1회 생성한다. 패배 시 상태 변경 없이 저장 생략), Mailbox
  도메인(`sendMail()` — (sourceType, sourceId) 유니크 인덱스로 멱등 발송, HTTP API 없이
  다른 Use-case가 내부 호출; `POST /mailbox/:mailId/claim`
  — player_mailbox+player 두 컬렉션을 세션 기반 멀티도큐먼트 트랜잭션으로 묶어 우편 상태 변경과
  Economy/Inventory 첨부물 지급을 원자적으로 처리; `GET /mailbox` — 만료되지 않은 목록
  조회; 스테이지 클리어 보상의 제목/만료일은 `mailContent.ts`의 `MAIL_CONTENTS`
  레지스트리로 관리하고, 쿠폰/GM 지급/출석은 각 서비스가 제목을 정하며 만료는 공통 기본값
  `MAIL_EXPIRY_MS`(7일)를 쓴다), 만료 우편 정리 배치(`node-cron`으로 매월 1일 00시(`MAILBOX_CLEANUP_CRON`)
  실행 — 수령 여부와 무관하게 `expiresAt`이 `MAILBOX_CLEANUP_RETENTION_MONTHS`(기본
  3개월) 이전인 우편만 삭제. 즉시/암묵적 TTL 삭제는 여전히 안 함(수령한 우편도 최근
  수개월은 데이터 가치가 있다는 원칙 유지) — 이 배치는 그 유예기간이 지난 뒤에만
  명시적으로 도는 정리다. cutoff는 실행 시각(`now`)에서 개월 수를 빼지 않고 "이번 달
  1일 00:00:00.000"을 기준점으로 고정한 뒤 개월 수만 빼서 계산 — 크론이 지연 발동해도
  cutoff가 실행 시각에 흔들리지 않게 함. 인스턴스 다중화 대비 중복 실행 방지는 Redis 분산락 대신
  `system_batch_runs` 컬렉션에 `{jobName}:{period}`를 `_id`로 유니크 삽입하는 방식(멱등
  발송과 동일 원리) — 서버 종료 시 `mailboxCleanupTask.stop()`으로 크론도 함께
  정지)까지 구현됨. Redis 분산락(강화/합성/전투-스테이지/랜덤박스 직접 뽑기 대상, 우편(Mailbox)의
  `claimMail()`은 대상 아님 — `$inc` 원자 증가만 써서 애초에 재시도 루프 자체가 없어
  락이 불필요)도 위 문단에 통합해 구현됨
- 우편 삭제(숨김) API(`DELETE /mailbox/:mailId`) 추가 — `player_mailbox` 문서에 `deletedAt`
  플래그를 두고, `GET /mailbox` 조회 쿼리 자체가 `deletedAt: null`을 조건에 포함해 삭제된
  건은 select도 하지 않는다(실제 문서 삭제 아님). **수령(claimedAt)한 우편만 삭제 가능** —
  미수령 우편을 삭제하면 첨부물을 잃을 수 있어 `MAILBOX.NOT_CLAIMED`(7005)로 거부한다. 위
  만료 우편 정리 배치(수령 여부 무관, 유예기간 후 물리 삭제)와는 별개 메커니즘 — 이건
  플레이어가 자기 우편함을 스스로 정리하는 기능이고, 배치는 그와 무관하게 오래된 만료건을
  물리적으로 청소하는 서버 운영 정책이다
- 스테이지 클리어 보상에 확률적 카드 드랍 추가 — 스테이지별 카드 드랍 가중치는
  `master_stage_card_drops` 컬렉션(문서당 (stageId, templateId) 하나, "마스터 데이터
  로딩/리로드 전략" 절 참고)에서 뽑고, 드랍 확률은 `master_stage_configs`의
  `cardDropRateFirstClear`/`cardDropRateFarm`으로 최초 클리어/파밍 재도전이 독립
  관리된다. 골드/강화석과 동일하게 우편(Mailbox) 경유로 발송
  (`battleStageService.ts`의 `pickWeightedCardTemplate()`, `cardDrop.ts`,
  `masterDataCache.getCardDropTable()`)
- 인벤토리 슬롯 상한(`INVENTORY_SLOT_CAP`, 기본 200) 적용 — 우편 수령(ClaimMail) 시
  카드 첨부물이 있으면 상한 초과 여부를 검증해 초과 시 `MAILBOX.INVENTORY_FULL`
  (7004)로 거부하고 우편은 미수령 상태로 남긴다(all-or-nothing). 스테이지 진입
  시점의 사전 차단은 없음 — 자세한 경계는 "Inventory 슬롯 상한 구현 노트" 참고
- 프론트엔드 핵심 루프(인벤토리+전투+우편) 추가 — 싱글 페이지(SPA-lite, 라우팅
  라이브러리 없이 JS로 섹션만 토글), `public/js/`에 바운디드 컨텍스트 1:1 대응 모듈
  (`inventory.js`/`battle.js`/`mailbox.js`) + 공용 `api.js`(fetch 래퍼)/`app.js`(진입점,
  로그인·탭 전환·공유 `state.player`). `GET /player/me`(신규, `playerService.ts`) 하나로
  로그인 여부 확인과 게임 화면 초기 데이터(재화/clearedStage/보유 카드 — 카드는 마스터
  데이터와 서버가 미리 조인해 등급/공격력/체력/속성까지 포함)를 겸한다. 상태를 바꾸는
  액션(전투 도전, 우편 수령) 뒤에는 `app.js`의 `refreshPlayer()` 하나가 헤더/인벤토리/
  전투/우편함 패널을 전부 다시 그린다 — 각 패널이 따로 로컬 상태를 들고 있지 않음.
  카드 이미지/애니메이션(GAME_DESIGN.md "최소 UI" 원칙)은 범위 밖.
  `innerHTML`로 동적 값을 꽂는 모든 지점(카드 등급/원형ID/속성, 우편 제목/첨부/mailId
  등)은 `api.js`의 `escapeHtml()`로 이스케이프한다(개발 컨벤션 14.4절 XSS 원칙) — 지금은
  전부 서버/마스터데이터 통제값이라 실사용 위험은 없지만, 향후 사용자 입력 필드가 추가돼도
  이 렌더링 코드 자체가 안전한 상태를 유지하도록 하는 방어적 조치. 새 동적 값을 innerHTML에
  추가할 때는 이 패턴을 그대로 재사용한다
- 몬스터 기본 스탯(`seedData.ts`의 `BASE_MONSTER_HP/ATTACK/DEFENSE`) 절반 하향 — 시작
  카드가 1장뿐인 상태에서 원래 값 기준으로는 최약체 시작 카드가 스테이지1부터, 평균
  카드도 스테이지2에서 결정론적으로(전투에 확률 요소 없음) 막히는 게 실사용 중 확인돼
  조정. 1.15배 성장 공식(GAME_DESIGN.md 6절 확정)은 그대로 두고 기준값만 낮춤 — 구체
  수치는 여전히 "임시값"(코드 주석 참고), 정식 밸런싱은 추후
- 프론트엔드 강화/합성 화면 추가 — `enhancement.js`(카드별 강화 버튼, 성공/실패/파괴 결과를
  텍스트로 표시)와 `synthesis.js`(등급 승급 합성 + 강화 재료 합성 두 폼) 신규. 합성 규칙(소재
  장수/성공률/골드)은 프론트에 하드코딩하지 않고 `GET /player/me` 응답에 `synthesisRules`(마스터
  데이터)를 포함시켜(squadMaxSize와 동일 패턴 — 새 조회 엔드포인트 대신 기존 응답 재사용)
  프론트가 체크박스 단계에서부터 등급/원형 불일치나 장수 초과 체크를 되돌리고, 선택할 때마다
  남은 장수/성공률/비용 힌트를 갱신하며, 조건이 정확히 맞을 때만 합성 시도 버튼을 보여준다.
  최종 검증은 여전히 서버가 한다(서버 권위 원칙)
- 감사 로그/DAU 중 `log_auth`(로그인/가입/로그아웃), `log_enhancement`(강화 시도),
  `log_synthesis`(등급 승급/강화 재료 합성), `log_battle_stage`(스테이지 클리어),
  그리고 `stats_daily_active_players`(DAU) 구현 — 정책 전체(대상 액션 목록)는 "감사 로그 /
  DAU 정책" 절 참고. `writeAuditLog()`는 `authService.ts`의 `loginOrRegister()`(기존 플레이어 로그인)와
  `completeRegistration()`(가입, 동시 가입 레이스에서 진 요청은 자신이 만든 시작 카드가 실제로 저장되지 않았으므로
  register 대신 login으로 정정해 기록), `authRoutes.ts`의 로그아웃 핸들러,
  `enhancementService.ts`의 `enhanceCard()`, `synthesisService.ts`의
  `synthesizeGradeUpgrade()`/`synthesizeEnhanceMaterial()`, `battleStageService.ts`의
  `clearStage()`(전부 `withOptimisticRetry`의 `onSaved` 훅에서 호출 — `clearStage()`는
  `shouldSave`가 승리(=`mutated`)일 때만 `onSaved`를 부르는 구조라 패배 시엔 별도 분기
  없이도 로그가 구조적으로 안 남는다)에서 쓰인다. `markDailyActive()`는 `requireAuth`
  (인증이 필요한 모든 라우트의 공용 진입점)에서 매 요청마다 호출되지만 유니크 인덱스
  덕분에 실제로는 플레이어당 하루 1건만 남는다. `attempts_battle_stage`(전투 스테이지 승률/
  카드 조합 통계)도 `clearStage()`가 `withOptimisticRetry` 결과를 받은 뒤 승패 무관 매
  호출마다 직접 기록 — `log_battle_stage`(감사 로그, 승리 시에만)와 별개 목적/별개 컬렉션.
  `log_mailbox`(Mailbox 컨텍스트)까지 구현되어 대상 액션 전체가 완료됐다 —
  `mailboxService.ts`의 `writeMailSentLog()`(`sendMail()`과 전투 승리의 커밋 후 훅이 호출. 다른 도메인 로그에도 `mailSourceId`로 같은 이벤트가
  남지만, 각 감사 로그 컬렉션은 앞으로 자기 만료 정책으로 독립적으로 클렌징될 수 있어
  다른 컬렉션이 먼저 지워지면 상관관계 추적이 끊긴다 — 그래서 `log_mailbox` 자체에도
  발송을 남겨 발송→수령→삭제 생애주기가 이 컬렉션 하나로 항상 재구성 가능하게 한다.
  `insertMail()`이 멱등 스킵인지 실제 삽입인지를 boolean으로 반환하도록 바꿔, 재시도로 인한
  중복 로그를 막는다)/`claimMail()`(수령한 첨부물까지 포함)/`deleteMail()`,
  `mailboxCleanupService.ts`의 `runMailboxCleanupJob()`(배치, `SYSTEM_ACTORS.MAILBOX_CLEANUP`으로 기록 —
  단 `deletedCount`가 0이면 상태 변경이 없어 다른 도메인과 동일 기준으로 로그도 생략)에서
  쓰인다. 이 기능을 e2e 테스트 파일에서 실제로 타면(예: `requireAuth`를 거치는 모든 보호
  라우트, 또는 `runMailboxCleanupJob()`을 직접 호출하는 배치 테스트) 로그 DB 커넥션
  (`mongoLogClient`)이 처음 열리므로, 그 테스트 파일의 `after()` 훅에도
  `mongoLogClient.close()`를 반드시 같이 추가해야 한다 — 안 하면 프로세스가 안 끝나
  테스트가 멈춘다(이미 있는 모든 e2e 테스트 파일에 이 훅을 추가해둠,
  `mailboxCleanupService.e2e.test.ts` 포함)
- 페이스북 로그인 연동 추가(Authorization Code Flow 하나만 — 자세한 이유와 구글과의 차이는
  "인증 전략" 절 참고), 이어서 향후 프로바이더 추가 시 라우트/authService를 계속 건드리지
  않도록 `SocialAuthProvider` 인터페이스 + `authRoutes.ts`의 레지스트리 배열 순회 방식으로
  리팩터링 완료(상세는 "인증 전략" 절) — `socialAuthProvider.ts`(신규), `googleAuth.ts`의
  `googleAuthCodeProvider`/`facebookAuth.ts`의 `facebookAuthProvider`(각각 인터페이스 구현
  객체), `authService.ts`의 `loginWithSocialProvider()`(프로바이더별 분기 없는 단일 함수).
  OAuth 콜백(구글 authorization_code/페이스북 공통) 실패 시에도 `errorHandler`의 날것 JSON
  대신 `/?loginError=1`로 리다이렉트해 로그인 화면에 안내 메시지를 보여준다
  (`authRoutes.ts`의 `handleOAuthCallback()`). 구글/페이스북 모두 로그인 자체는 e2e 테스트
  대상 밖(실제 프로바이더 서버 연동 필요, mock 안 씀)
- 회원가입 시 닉네임 입력 흐름 추가(디폴트는 플랫폼 제공 닉네임) — 자세한 이유와 메커니즘은
  "인증 전략" 절 참고. 신규 사용자는 닉네임 제출 전까지 Player가 생성되지 않고 Redis에
  가입 보류 상태로만 남는다(`pendingRegistrationStore.ts`, 신규). `authService.ts`의
  `loginOrRegister()`는 신규/기존 여부에 따라 `LoginResult`(`"pending"`/`"login"`)를 반환하도록
  변경했고, 실제 Player 생성은 새 `completeRegistration()`이 담당한다. 라우트는
  `GET /auth/register/pending`/`POST /auth/register/complete` 2개 신규(GIS/리다이렉트 두
  로그인 방식이 전부 이 둘로 합류). 프론트는 `index.html`에 `registerScreen`(닉네임 입력 폼)
  섹션을 추가하고, `app.js`의 `showScreen()`을 로그인/닉네임입력/게임 3단 모드로 확장했다
- 이전에 직접 개발한 별도 포트폴리오 프로젝트(GM 운영툴)인 `gm_platform`
  (https://github.com/trisakion0500/gm_platform)과의 연동 추가 — GM 운영자가 gm_platform 화면에서
  이 서버의 플레이어 데이터를 조회할 수 있게 하는 전용 컨텍스트(`src/contexts/gm/`)다.
  **`gm_platform`의 소스는 이 프로젝트 작업 범위에서 절대 건드리지 않는다** — 읽기(레퍼런스
  확인)나 그 서버의 살아있는 REST API 호출(데이터 등록/조회)만 허용되고, 파일 수정은 전부
  이 레포(`enhanceOrBust`) 안에서만 이루어진다. 인증은 세션 쿠키가 아니라 `X-API-Key`
  헤더(`GM_PLATFORM_API_KEY` env, `gmApiKeyAuth.ts`가 `timingSafeEqual`로 비교 —
  gm_platform의 `test_game_server`/`rag_server` 쪽 미들웨어와 동일 패턴)로 하며, 라우트별로
  개별 적용한다(`router.use()`로 걸지 않는 이유: 이 라우터가 프리픽스 없이 `app.use()`로
  마운트되는 구조상, 다른 컨텍스트 라우터의 `router.use(requireAuth)`가 경로 매칭과 무관하게
  먼저 걸려버리는 문제가 있었음 — 그래서 `gmRoutes`를 다른 라우터보다 먼저 마운트하고,
  `gmApiKeyAuth`도 라우트별로 붙인다, `server.ts`/`gmRoutes.ts` 주석 참고). gm_platform의
  apiExecution은 등록된 API를 항상 `POST {api_base_url}{endpoint}`로 호출하므로 조회
  엔드포인트도 GET이 아니라 POST다. 응답도 gm_platform의 외부 API 규약(`{ result, message,
  data: [...] }`, `data`는 항상 배열 — KEY_VALUE는 `data[0]`, GRID는 `data` 전체를 행
  목록으로 사용)을 따른다. 에러 코드는 새 대역 10000번대(`GM`)를 씀. 두 엔드포인트 구현됨:
  `POST /gm/get-player`(`playerId` 있으면 단건, 없으면 전체 조회 — 최대 200명, 재화는
  gm_platform 그리드가 1차원으로 그릴 수 있도록 `economy.gold`처럼 점 표기로 평탄화해
  응답), `POST /gm/get-player-cards`(`playerId` **필수**, 보유 카드를 `GET /player/me`와
  동일하게 마스터 데이터 조인 포함해 조회). 재화 지급/차감·카드 지급 API는 한때 구현했다가
  삭제했다(gm_platform 쪽엔 하드삭제가 없어 `status=0`으로 중지 처리) — 지급은 이후
  `POST /gm/grant-mail`로 다시 도입했고(아래 별도 bullet), 차감(회수)은 여전히 없다.
  이어서 시드데이터
  (마스터데이터) 조회도 추가했다(처음엔 6개 컬렉션, 지금은 출석부 3종과 랜덤박스 4종까지 13종 전부) — `master_data_meta`를 매 요청 새로 조회하지
  않고 서버가 이미 적재해둔 `masterDataCache` 싱글톤을 그대로 읽어 반환한다(DB 재조회
  없음). 컬렉션마다 행 모양이 완전히 달라(카드 원형 vs 스테이지 설정 등) gm_platform의
  그리드 컬럼 스키마(`api_response`)가 API 하나당 하나로 고정되는 구조와 맞지 않아, 파라미터
  하나로 여러 모양을 분기하는 API 하나 대신 컬렉션당 엔드포인트를 따로 둔다(`get-player`/
  `get-player-cards`와 동일한 결정 방식): `POST /gm/get-card-templates`,
  `POST /gm/get-grade-configs`, `POST /gm/get-enhancement-rules`,
  `POST /gm/get-synthesis-rules`, `POST /gm/get-stage-configs`,
  `POST /gm/get-stage-card-drops` — 전부 요청 파라미터 없이 컬렉션 전체를 반환한다(이후 추가한
  7종을 포함한 전체 목록은 `docs/17_GM_API.md`. 출석 보상/캐치업 가격 조회만 선택 파라미터 `defId`를 받는다). **1차는
  조회만 지원했고, 저장 API는 이후 컬렉션별로 모두 추가했다(아래)** — 플레이어 개인 재화와 달리 마스터데이터는 잘못
  저장되면 게임 전체 밸런스에 영향을 줘서, 저장 기능은 컬렉션별 값 검증(확률 0~1, 음수 불가
  등) 설계를 먼저 한 뒤 별도로 추가하기로 함. 카드 원형(`master_card_templates`)은 이
  원칙의 예외다 — gm_platform이 `[기획]카드 데이터` API를 EDITABLE_GRID
  (`response_view_type=3`)로 바꿔 행 추가/수정/삭제를 지원하게 되면서 `POST
  /gm/save-card-templates`를 구현했다. `data` 배열을 컬렉션의 최종 상태로 보는 전체 교체
  방식(추가/수정은 upsert, payload에서 빠진 기존 templateId는 삭제 후보)이며, 삭제 후보가
  하나라도 아직 참조 중이면(플레이어 보유 카드/스테이지 카드 드랍/출석 보상/커스텀 랜덤박스 풀/미수령
  우편/진행 중인 출석부의 보상/우편 발송 전 쿠폰 기록) 아무것도 쓰지
  않고 요청 전체를 새 에러 코드 `GM.REFERENCED_CANNOT_DELETE`(10003)로 거부한다 — 부분
  반영 시 어떤 행이 저장/스킵됐는지 gm_platform 화면에서 구분하기 어려워 전체 롤백 쪽을
  택했다. 행 검증(templateId 중복 금지, grade는 N/R/SR/SSR, element는 fire/water/grass,
  baseAttack/baseHp는 1 이상 정수)은 `GM.VALIDATION_FAILED`(10000). 강화 규칙
  (`master_enhancement_rules`)도 같은 이유로 `[기획]강화 규칙` API가 EDITABLE_GRID로
  바뀌면서 `POST /gm/save-enhancement-rules`를 뒤이어 구현했다 — 전체 교체 방식은 동일하나,
  이 규칙은 다른 컬렉션이 ID로 참조하지 않아(강화 시도 시점에 목표 단계로 즉석 조회할 뿐,
  `masterDataCache.getEnhancementRuleFor()`) 삭제 가드(REFERENCED_CANNOT_DELETE)가 필요
  없다. 대신 자연키(`minTargetEnhancementLevel`) 중복과 **구간 겹침**(예: 1~10과 5~8)을
  `GM.VALIDATION_FAILED`(10000)로 막는다 — `getEnhancementRuleFor()`가 배열 `find()`로
  첫 매치만 쓰기 때문에 구간이 겹치면 실제 적용 규칙을 예측할 수 없어진다. 등급 설정
  (`master_grade_configs`)도 같은 이유로 `[기획]등급 설정` API가 EDITABLE_GRID로
  바뀌면서 `POST /gm/save-grade-configs`를 뒤이어 구현했다 — 다만 카드 원형/강화 규칙과
  달리 전체 교체가 아니라 순수 upsert다: `grade`가 `Grade` 타입 자체로 고정된 4종
  리터럴(N/R/SR/SSR)이라 행을 추가하거나 지울 수 없고, payload는 항상 이 4종을 정확히
  하나씩만 포함해야 한다(누락/중복/모르는 값은 `GM.VALIDATION_FAILED`(10000)로 거부) —
  하나라도 빠지면 그 등급 카드의 강화/합성/레벨업 시도마다 하는
  `masterDataCache.getGradeConfig()` 조회가 실패해 즉시 INTERNAL_ERROR로 막힌다. gm_platform
  쪽 `grade` 컬럼도 카드 원형 저장 화면과 동일한 공통코드 그룹(`CARD_GRADE`)을 참조하도록
  등록해 두 화면의 등급 표기를 통일했다. 합성 규칙(`master_synthesis_rules`)도 같은 이유로
  `[기획]합성 규칙` API가 EDITABLE_GRID로 바뀌면서 `POST /gm/save-synthesis-rules`를 뒤이어
  구현했다 — 등급 설정과 같은 이유(고정된 리터럴 집합)로 순수 upsert다: 등급 승급 규칙
  (`type: "gradeUpgrade"`)은 `sourceGrade`가 N/R/SR 중 하나로 고정되고(SSR은 더 승급할 상위
  등급이 없어 대상에서 제외) 강화 재료 규칙(`type: "enhanceMaterial"`)은 애초에 싱글턴이라
  행이 정확히 1개여야 해서, payload는 항상 gradeUpgrade 3행+enhanceMaterial 1행, 정확히
  4행이어야 한다(집합이 안 맞으면 `GM.VALIDATION_FAILED`(10000)). `resultGrade`는
  GAME_DESIGN.md 3절의 "동일 등급 3장 → 상위 등급 1장" 고정 순서(N→R, R→SR, SR→SSR)를
  코드(`NEXT_GRADE` 맵)로 잠갔다 — GM이 resultGrade를 자유롭게 지정하게 두면 N 3장으로
  SSR을 만드는 등 설계와 어긋난 조합이 저장될 수 있어, materialCount/successRate만 튜닝
  가능하게 하고 승급 경로 자체는 바꿀 수 없게 했다(트레이드오프가 갈리는 결정이라
  AskUserQuestion으로 확인 후 진행). 자연키는 gradeUpgrade는 `sourceGrade`, enhanceMaterial은
  `type`(싱글턴이라 그 자체가 키). gm_platform 쪽 `type` 컬럼은 공통코드 그룹
  `CRAFTING_RULES`를, `sourceGrade`/`resultGrade` 컬럼은 카드 원형/등급 설정과 동일한
  `CARD_GRADE`를 참조하도록 등록했다. 스테이지 설정(`master_stage_configs`)도 같은
  이유로 `[기획]스테이지 설정` API가 EDITABLE_GRID로 바뀌면서 `POST /gm/save-stage-configs`를
  뒤이어 구현했다 — 전체 교체 방식은 카드 원형과 같고, 삭제 후보의 stageId를 스테이지 카드
  드랍(`master_stage_card_drops`)이 아직 참조 중이면 카드 원형과 동일하게
  GM.REFERENCED_CANNOT_DELETE(10003)로 거부하는 삭제 가드도 그대로 뒀다 — 아래 스테이지 카드
  드랍 저장이 저장 시점에 stageId 실재 여부를 검증하는 것과 같은 불변조건(고아 드랍 행 방지)을
  반대 방향에서 지킨다. 자연키는 `stageId` 단일 필드. 스테이지 카드 드랍(`master_stage_card_drops`)도
  같은 이유로 `[기획]스테이지 카드 드랍` API가 EDITABLE_GRID로 바뀌면서 `POST
  /gm/save-stage-card-drops`를 뒤이어 구현했다 — 전체 교체 방식/삭제 가드 없음은 강화
  규칙과 동일하나(이 행도 다른 컬렉션이 ID로 참조하지 않고 스테이지 클리어 시점에 즉석
  조회할 뿐, `masterDataCache.getCardDropTable()`), 자연키가 `(stageId, templateId)`
  복합키다. 시드 데이터가 이미 모든 스테이지×카드 원형 조합을 채우고 있어 자연키 중복
  금지만으로는 부족해, stageId는 `master_stage_configs`에 templateId는
  `master_card_templates`에 실제로 있는 값이어야 한다는 검증도 추가했다 — 존재하지 않는
  스테이지/카드 원형을 가리키는 고아 드랍 행을 막기 위함(출석부 보상 저장의 카드 원형
  존재 검증과 동일 원칙). 이 컬렉션은 100개 스테이지 × 카드 원형 전체 조합이라 payload가
  기존 express 기본 body 크기 제한(100kb)을 실제로 넘겨서, `server.ts`의
  `express.json()` 한도를 5mb로 올렸다(다른 GM 저장 API도 이 한도를 공유한다). 단, 출석부
  정의 3종(`master_attendance_defs`/
  `_rewards`/`_catchup_prices`)은 예외 — 애초에 gm_platform이 운영 중 실시간으로 쓰도록
  설계된 컬렉션이라 값 검증 규칙이 처음부터 확정돼 있었고, 아래 문단에서 저장 API를 실제로
  구현했다. 이어서 유저고유번호(playerId)별 감사 로그
  조회도 추가했다 — 감사 로그 8종(`log_auth`/`log_enhancement`/`log_synthesis`/
  `log_battle_stage`/`log_mailbox`/`log_attendance`/`log_coupon`/`log_random_box`, "감사 로그 / DAU 정책" 절 참고)을 컬렉션당 엔드포인트로
  분리한 것도 시드데이터와 동일한 이유(컬렉션마다 `changes` 필드 모양이 달라 그리드 컬럼
  스키마가 API 하나로 안 맞음): `POST /gm/get-auth-logs`, `/gm/get-enhancement-logs`,
  `/gm/get-synthesis-logs`, `/gm/get-battle-stage-logs`, `/gm/get-mailbox-logs`,
  `/gm/get-attendance-logs`, `/gm/get-coupon-logs`, `/gm/get-random-box-logs`. `playerId`는
  **필수**이며, 조회 전에 `playerRepository.findById()`로 플레이어 존재를 먼저 확인해
  `GM.NOT_FOUND`로 구분한다 — playerId 오타를 "로그가 원래 없음"으로 착각하지 않도록 하기
  위함. `fromDate`/`toDate`(ISO 8601, 둘 다 선택)로 기간을 좁힐 수 있고, 지정하지 않으면
  `occurredAt` 내림차순 최대 200건(`GM_LOG_LIST_LIMIT`, 플레이어 전체 조회 200명 제한과
  동일 원칙 — 무제한 컬렉션 스캔 방지). `mongoLogClient`(로그 DB, `infra/mongoLog.ts`)는
  부트스트랩에서 이미 연결되어 있어 `auditLog.ts`의 `writeAuditLog()`와 동일하게 별도 DI 없이
  직접 import해서 쓴다. `changes` 필드는 같은 컬렉션 안에서도 액션마다(예: log_synthesis의
  gradeUpgrade/enhanceMaterial) 모양이 달라 gm_platform 그리드가 원본 객체를 `[object
  Object]`로 렌더링하는 문제가 있었다 — `getPlayerForGm()`의 `economy.gold` 평탄화와 같은
  원리로 `gmService.ts`의 `flattenChanges()`가 중첩 객체를 점(`.`) 표기 키(`changes.cardId`,
  `changes.attachments.gold`처럼 필요하면 재귀적으로)로 풀어서 반환하도록 고쳤다 — 필드
  종류가 컬렉션/액션마다 달라 수동 나열 대신 재귀 함수로 일반화(배열은 그리드 셀에 콤마
  목록으로 표시돼도 무방해 더 내려가지 않음). gm_platform 쪽 응답 컬럼도 기존 `changes`
  컬럼은 `status=0`으로 비활성화하고(하드삭제 없는 gm_platform 관례), 컬렉션별 실제
  `changes.*` 필드에 맞는 컬럼을 새로 등록했다.
- 또 다른 별도 포트폴리오 프로젝트인 `coupon_platform`(https://github.com/trisakion0500/coupon_platform)과의
  연동 추가 — 플레이어가 게임 내에서 쿠폰 코드를 입력해 보상을 받는 기능이다. **`coupon_platform`의
  소스도 gm_platform과 동일한 원칙으로 절대 건드리지 않는다** — 그쪽 관리 콘솔 API를 호출해
  회사(Developer Company, `company_id=2`) 아래 `EOB`(project_code) 프로젝트를 등록해뒀고(SUPER_ADMIN
  `sa` 계정으로 `POST /projects` 1회 호출, `project_id=9`), 발급된 `api_key`/`api_secret`(평문, 발급
  응답에 1회만 노출)은 `.env`의 `COUPON_PLATFORM_API_KEY`/`COUPON_PLATFORM_API_SECRET`에 저장했다.
  실제 캠페인 생성/코드 발급은 coupon_platform 관리 콘솔에서 사람이 직접 해야 하는 영역이라(19_CAMPAIGN_API.md)
  이 레포 작업 범위 밖이다.
  - 이 프로젝트가 쓰는 것은 coupon_platform의 S2S 쿠폰 사용 API(`POST /v1/coupons/{code}/reserve`,
    `/confirm`, API Key + HMAC-SHA256 서명 인증)뿐이다. coupon_platform이 입점사(게임서버)용으로
    그대로 제공하는 SDK(`test_game_server/src/sdk/CouponS2sClient.ts`)를 그 리포에서 복사해와
    `src/contexts/coupon/infrastructure/couponS2sClient.ts`에 두었다 — reserve/confirm 서명
    로직은 원본과 동일, JSDoc만 이 프로젝트 스타일(`@author` 등)로 정리했다. 원본에 있는
    `getUnconfirmed()`(미확인 소모 건 조회)는 이 프로젝트가 쓰지 않아 뺐다(아래 재처리 배치
    문단 참고). 이후로도 coupon_platform 쪽 원본이 바뀌면 다시 복사해오는 방식이지, 이 사본을
    coupon_platform 저장소에 역으로 반영하지 않는다
  - `reward_data`(캠페인 생성 시 coupon_platform 관리자가 입력하는 자유 형식 JSON)는
    coupon_platform이 내용을 모르는 값이라, 이 프로젝트가 스스로 스키마를 정했다: `gold`/
    `enhancementStone`/`diamond`/`cardTemplateIds` — Mailbox의 `MailAttachments`와 필드명을
    그대로 맞춰서(`couponService.ts`의 `toMailAttachments()`) 별도 변환 테이블 없이 옮긴다.
    캠페인을 coupon_platform 콘솔에서 만들 때 이 필드명 그대로 `reward_data`를 입력해야 한다
  - `POST /coupon/redeem`(`requireAuth` 적용, `couponRoutes.ts`) — 쿠폰 코드를 받아
    `couponService.ts`의 `redeemCoupon()`이 `reserve()` 호출 → 응답의 `reward_data`를 위 스키마로
    매핑 → 스테이지 클리어 보상과 동일하게 **우편(Mailbox) 경유로 지급**한다(재화/카드 지급 경로를
    통일해 인벤토리 슬롯 상한 검증 등을 다시 만들 필요가 없음). 우편의 `sourceType`/`sourceId`는
    `"coupon"`/`reserve()`가 반환한 `coupon_code_usage_id`(coupon_platform 쪽에서 같은 소모 건에
    항상 동일하게 반환되는 값)를 그대로 써서, 이 레포의 SendMail 멱등 처리가 재시도로 인한 중복
    지급도 막는다
  - **`player_coupon` 컬렉션(메인 게임 DB, player/player_mailbox와 동일하게 player_ 프리픽스가 붙은
    런타임 쓰기 컬렉션) — `reserve()` 성공 응답을 받는 그 즉시 상태를 기록한다**(`couponRedemptionStore.ts`,
    `_id`는 `coupon_code_usage_id`). `redeemCoupon()`은 reserve 성공 직후 가장 먼저
    `recordReserved()`로 이 레코드부터 남긴 뒤에야 우편 발송(`mailGrantedAt`) → confirm 보고
    (`confirmedAt`) 순으로 진행한다. 이렇게 하는 이유: coupon_platform이 "사용됨"으로 확정한
    순간과 이 서버가 실제로 보상을 지급하는 순간 사이에 크래시가 나도(극히 드문 케이스), 이
    레코드가 남아있는 한 무엇이 빠졌는지 정확히 알 수 있다 — 처음엔 이 레코드 없이 coupon_platform의
    `getUnconfirmed()` 응답만으로 보정하려 했는데, 당시 그 응답엔 `coupon_code_usage_id`가 없어 원래
    발송 때 쓴 우편 sourceId를 재구성할 방법이 없었다(그래서 크래시 케이스를 영영 놓칠 수 있는
    구멍이 있었음 — 지금은 이 컬렉션이 소스 오브 트루스라 해결됨). 부수 효과로 이 컬렉션이 곧
    이 게임서버 자체의 독립적인 쿠폰 사용 집계가 되어, coupon_platform 쪽 집계와 대조해 불일치를
    찾는 운영 체크에도 쓸 수 있다
  - **confirm 실패 처리 — 즉시 재시도 + 매일 새벽 4시 재처리 배치의 2단계**. `confirm()`은 지급
    결과 보고일 뿐이라 실패해도 이미 보낸 우편에는 영향이 없다. ①`redeemCoupon()` 안에서
    `confirmWithRetry()`가 짧은 백오프(1초→3초, 최초 포함 총 3회)로 즉시 재시도한다 — 그마저
    실패해도 요청 자체는 성공으로 끝낸다. ②그 이후는 `reconcileUnconfirmedCoupons()`가
    `COUPON_RECONCILE_CRON`(기본 매일 새벽 4시) 주기로 `player_coupon`에서
    `confirmedAt: null`인 레코드를 조회해 처리한다 — `mailGrantedAt`이 비어있으면(크래시로
    미지급) 먼저 `sendMail()`로 보정 지급하고 나서 confirm을 보고한다. confirm/sendMail 둘 다
    멱등이라 — ClaimMail의 `$inc` 원자 증가와 같은 이유로 — 여러 인스턴스가 동시에 이 배치를
    돌려도 `system_batch_runs` 같은 중복 실행 방지 락이 필요 없다. 두 경로 모두 `player_coupon`의
    `_id`를 `coupon_code_usage_id`(JSON 숫자)로 함께 보낸다 — 유저당 한도 2 이상 FIXED 코드는 같은
    코드+유저의 기록이 여러 건이라 생략하면 엉뚱한 건이 확인된다. 숫자로 바꿀 수 없으면 보내지
    않고 confirm 실패로 처리한다
  - coupon_platform이 반환하는 result 코드(31005/33001/33002/33003 등)는 이 레포의 에러 코드
    대역(11000번대, `COUPON_ERROR_MAP`)으로 옮겨서 응답한다 — gm_platform(10000번대)과 동일하게
    새 연동마다 새 대역을 하나씩 쓴다(`errorEntry.ts` 대역 목록 참고)
  - `log_coupon`(감사 로그, action=`redeem`)도 구현됨 — "감사 로그 / DAU 정책" 절 표 참고
- MongoDB/Redis 다운 상황에 대한 회복력 보강 — 기존엔 Redis 연결이 끊긴 동안 들어온 명령이 재연결까지
  기본적으로 무기한 큐잉 대기했고(node-redis 기본 동작), MongoDB도 드라이버 기본
  `serverSelectionTimeoutMS`(30초)만큼 요청 하나가 걸려있었다. 이제 두 클라이언트 다 "다운 판정"
  개념을 도입했다(`src/infra/redis.ts`의 `isRedisHealthy()`/`src/infra/mongo.ts`의
  `isMongoHealthy()`). 판정 기준은 서로 다르다 — Redis는 연결이 끊긴 뒤 12초(VM 재부팅처럼 오래
  걸리는 다운과 수 초짜리 네트워크 순단 사이의 절충값)를 넘기면 다운으로 판정하고, 그 안에
  복구되면 순단을 버틴 것으로 보고 그대로 처리를 이어간다. MongoDB는 유예 없이 드라이버
  하트비트가 한 번 실패하면 바로 다운으로 판정하고, 다음 하트비트가 성공하면 해제한다
  (`serverSelectionTimeoutMS`를 줄인 12초는 이 판정이 아니라 명령 하나가 기다리는 상한이다). `src/shared-kernel/dbHealthGate.ts` 미들웨어가 이 판정을 보고 다운 중엔 라우트
  핸들러까지 보내지 않고 즉시 503(`COMMON.SERVICE_UNAVAILABLE`, 신규 에러코드 1004)으로 거부한다
  (circuit breaker) — 다운 중 들어오는 모든 신규 요청이 개별적으로 타임아웃을 기다리며 자원을
  붙들고 있는 것을 막기 위함. Redis 쪽은 재연결 전략(`reconnectStrategy`)이 절대 포기하지 않고
  계속 재시도하도록 했다(포기(Error 반환) 시 node-redis가 재연결을 영구 중단해 자동 복구가 안
  되는 것을 실제로 재현해서 확인함) — 그래서 복구되면 사람 개입 없이 자동으로 다시 열린다. Redis
  명령 자체도 무기한 대기하지 않도록 `redisCall()`(같은 12초 상한)로 모든 호출부
  (`sessionStore.ts`/`pendingRegistrationStore.ts`/`redisLock.ts`)를 감쌌다. 로그 DB
  (`mongoLogClient`)는 이 다운 판정/서킷브레이커 대상이 아니다 — 로그 DB 장애가 메인 흐름을
  막으면 안 된다는 기존 로깅 원칙과 상충하기 때문. 실제로 Docker 컨테이너를 내렸다 올려
  검증함(다운 판정 후 즉시 503, 복구 후 수 초 내 자동으로 다시 열림). 이 회복력 설계는
  "이미 떠 있는 서버가 도중에 다운되는 경우"만 다룬다 — 부팅 단계(최초 연결) 자체가
  실패하면(잘못된 REDIS_URL 등) 얘기가 다르다: `reconnectStrategy`가 절대 포기하지 않아
  최초 연결도 무기한 재시도해 `connectRedis()`가 영원히 안 끝나는 문제가 실사용(테스트
  실행) 중 발견됐다. 부팅 시점은 관리자가 화면을 보고 있어 자동 복구보다 즉시 실패가
  낫다는 판단으로, `connectRedis()`에 부팅 전용 12초 시한을 추가하고(운영 중 재연결
  전략 자체는 그대로), `index.ts`의 `connectOrExit()` 헬퍼가 부팅 단계 연결 실패 시
  로그를 남기고 `process.exit(1)`한다 — 이 함수들은 프로세스 생애주기 중 부팅 시 딱
  한 번만 호출되므로 "구동 중"과 "운영 중"을 코드 구조만으로 구분할 수 있다.
- 출석부 저장 API 3종(`POST /gm/save-attendance-def` → `save-attendance-rewards` →
  `save-attendance-catchup-prices`) 추가 — `attendanceStore.ts`에 쓰기 함수(`upsertBookDef`/
  `replaceRewardRows`/`replaceCatchupPriceRows`)만 미리 있고 실제 gm_platform 호출 경로(라우트)가
  없던 상태를 메웠다(`attendanceStore.ts`의 낡은 주석이 "gm_platform이 실시간으로 쓴다"고 앞서가
  있던 걸 재현 중 발견). gm_platform 화면에서 메뉴를 나눠 쓰도록 정의 → 날짜별 보상 → 캐치업
  가격 3단계로 분리했다. gm_platform 입력칸은 배열/JSON을 다루지 못해 2·3단계는 값별 입력칸으로
  받는다: 보상은 하루 단위(`day` + `gold`/`enhancementStone`/`diamond` 수량 + 카드 원형·장수 — 하루
  카드 1종, 그 일차 행만 통째로 교체하고 전부 비우면 그 일차 보상 삭제), 캐치업 가격은 회차 단위
  (`purchaseIndex` + `price`, 없으면 생성/있으면 가격만 수정). `id`(내부 PK) 유무로 정의의
  신규/수정을 구분하고(defId는 수정 중 바뀔 수 있어 식별자로 못 씀), 이미 시작된 출석부는 3종 모두
  거부(DEF_LOCKED), defId 중복(DEF_DUPLICATE), GENERAL 기간 겹침(DEF_OVERLAP — 현재 활성
  def만이 아니라 등록된 모든 GENERAL def와 비교)은 1단계에서 검증한다. 2·3단계는 저장하는 `day`/`purchaseIndex`가 그 출석부의
  `durationDays`/`catchupMaxCount` 범위 안인지(DEF_MISMATCH), 수량·가격이 0 이상 정수이고 카드
  원형이 마스터에 있는지(VALIDATION_FAILED)를 본다(에러코드 12006~12009, 이미 예약돼 있던 코드를
  처음으로 실사용). 하루/한 회차씩 저장하는 구조라 "보상 최대 day = durationDays", "캐치업 행 개수 =
  catchupMaxCount" 같은 전체 일치 검증은 저장 시점에 할 수 없어 포기했다 — 정의만 저장했거나
  일부 일차/회차만 채운 출석부가 남을 수 있고 서버가 이를 강제하는 게이트는 없다(시작 전까지
  운영자가 조회 그리드로 확인하고 마쳐야 함). 1단계에서도 일치 검증을 안 한다: 행이 이미 있는
  def의 `durationDays`를 바꾸는 수정까지 막으면 "def를 먼저 고쳐야 행을 저장할 수 있는" 순환이
  되기 때문. defId를 바꾸는 수정이면 기존 보상/캐치업 행의 defId도 함께 바꿔 고아 행을 방지한다.
  `createGmRoutes()`가 이제 `db`를 받는다(저장 검증/쓰기에 필요).
- 랜덤박스(가챠) 기능 추가(`docs/01_GAME_DESIGN.md` 7-1절) — 등급비율(gradeRate) 상자와
  커스텀(custom) 상자 2종. 등급비율 상자는 상자별 등급 확률 테이블에서 등급을 먼저 뽑고
  그 등급의 카드 원형 중 균등 추첨, 커스텀 상자는 상자별 카드 원형 가중치 풀에서 바로
  추첨한다(`randomBoxDraw.ts`의 `pickGrade`/`pickUniformCardTemplate`/
  `pickCustomBoxTemplate`). 두 가지 획득 경로가 있다: **직접 뽑기**(`POST
  /random-box/grade-rate/:boxId/draw`, `POST /random-box/custom/:boxId/draw` — 다이아
  소모, 강화/합성/전투-스테이지와 동일하게 `withOptimisticRetry`+Redis 락으로 원자 처리,
  즉시 결과 반환)와 **우편 경유 개봉**(우편에 "어떤 상자를 열 자격"(`boxType`+`boxId`)만
  실어 보내고, 실제 뽑기는 발송 시점이 아니라 `ClaimMail` 수령 시점에
  `resolveRandomBoxDraw()`를 호출해 그 자리에서 수행 — 다이아 소모 없음, 두 경로가 뽑기
  로직 자체는 공유). 상자 정의가 없거나 비활성(`isActive`)이면 `RANDOM_BOX.NOT_FOUND`,
  확률 테이블/가중치 풀이 비어있거나 뽑힌 등급에 카드 원형이 없으면
  `RANDOM_BOX.INTERNAL_ERROR`(운영 실수로 보고 재추첨/폴백 없이 즉시 실패시킴). 감사 로그
  (`log_random_box`)는 직접 뽑기만 남기고(`action: "draw"`), 우편 경유 개봉은 별도 기록 없이
  `log_mailbox`의 `claim`(`attachments.cardTemplateIds`)에 이미 실제 결과가 남아 중복
  기록하지 않는다. GM 관리는 마스터데이터 4종(등급비율 상자 정의/등급별 확률, 커스텀 상자
  정의/원형별 가중치) 전부 조회+저장 API를 갖춰 gm_platform에 EDITABLE_GRID로 등록했다 —
  정의 2종은 카드 원형과 동일한 전체 교체+삭제 가드(확률/가중치 행이 참조 중이면
  `GM.REFERENCED_CANNOT_DELETE`), 확률/가중치 2종은 스테이지 카드 드랍과 동일한 전체
  교체(삭제 가드 없음, 상위 boxId는 정의 컬렉션에 실재해야 함)이며, 등급별 확률은 추가로
  같은 boxId 내 rate 합이 정확히 100이어야 한다. `grade` 값은 등급을 코드에 고정하지 않는
  설계라 임의 문자열을 허용한다(카드 원형/등급 설정의 `CARD_GRADE` 공통코드와 달리
  gm_platform 쪽에도 코드 그룹을 연결하지 않음).
- GM 재화/카드 지급 API 추가(`POST /gm/grant-mail`) — 과거 삭제했던 `GRANT_CURRENCY`/
  `GRANT_CARD`를 하나로 통합해 재도입한 버전. 기존 보상 지급(스테이지 클리어/쿠폰)과 동일하게
  Mailbox를 경유해(`sourceType: "gm_grant"`) 인벤토리 슬롯 상한 검증 등을 재사용한다.
  `gold`/`enhancementStone`/`diamond`는 고정 필드로 받고, 카드처럼 재화가 아닌 아이템은
  `itemType`/`itemId`/`quantity` 한 슬롯으로 받는다(gm_platform 입력칸이 JSON 배열을
  다루려면 운영자가 직접 JSON을 타이핑해야 해서 실사용성이 낮아 배열 대신 단일 슬롯을
  택함 — 출석부 보상의 "하루 카드 1종" 제약과 동일한 이유, 다른 카드까지 같이 주려면 호출을
  한 번 더 한다). `itemType`은 gm_platform에 공통코드(`GRANT_ITEM_TYPE` 그룹)로 등록해
  드롭다운으로 선택하며 현재는 `"card"`만 유효하다. `reason`(지급 사유)은 **필수**이며
  플레이어에게는 노출하지 않고 감사 로그(`log_mailbox`)에만 남긴다 — 이 로그의 행위자도
  플레이어 본인이 아니라 GM 운영자로 기록해 플레이어가 직접 받은 보상과 구분한다. 운영자/승인자/실행
  ID는 `X-GM-Operator-Id`/`X-GM-Approver-Id`/`X-GM-Execution-Id` 헤더에서만 읽고 요청 본문 값은
  무시한다(`docs/18_GM_PLATFORM_INTEGRATION.md`). **지급(grant)만 다루고 회수(차감)는 다루지 않는다** — 회수는
  플레이어가 수령을 미루면 의미가 없는 즉시반영 성격의 별도 기능이라 범위 밖으로 남겨뒀다.
  중복 지급은 `X-GM-Idempotency-Key` 헤더(UUID)를 우편 `sourceId`로 써서 막는다 — 먼저 조회하지 않고
  바로 insert한 뒤, 중복일 때만 기존 우편과 비교해 플레이어·첨부가 같으면 200("이미 처리된 지급입니다."),
  다르면 `GM.IDEMPOTENCY_KEY_CONFLICT`(10004)로 답한다. 헤더가 없으면 매번 지급하고, UUID가 아니면
  10000으로 거부한다. `X-GM-Execution-Id`는 GM DB를 초기화하면 1부터 다시 시작하므로 멱등 키로 쓰지
  않는다. gm_platform은 실행 이력마다 키를 저장해 두고 다시 보낼 때 같은 값을 보낸다

## MongoDB 데이터 모델링 / 원자성 전략 (확정)

원칙: 같이 원자적으로 바뀌어야 하는 필드는 같은 문서에 묶고, 독립적으로 바뀌는 것은 분리한다.

### player 컬렉션 (단일 문서, 낙관적 락 — 다른 컬렉션과 묶을 때만 트랜잭션)

플레이어 하나의 상태를 문서 하나에 통합. `version` 필드로 낙관적 동시성 제어
(조건부 업데이트 실패 시 재시도).

- **Inventory**: 카드 배열 embedding. 강화/합성(카드 3장 삭제+1장 생성 포함)도
  배열의 `$pull`/`$push`로 단일 문서 업데이트로 처리
- **Progression**: 카드 인스턴스별 `level`/`exp` 필드(Inventory 배열의 각 카드 서브도큐먼트에
  포함). 계정(플레이어) 단위 레벨은 현재 기획 범위 밖 — 필요해지면 GAME_DESIGN.md에 정식
  추가 후 도입
- **Economy**: 골드/강화석/다이아 필드. 강화/합성 시 재화 차감이 카드 상태 변경과
  항상 같이 일어나므로 Inventory와 같은 문서에 통합
- **Battle-Stage**: `clearedStage` 필드만 저장. 판정(출전 스쿼드 vs 몬스터 라운드제
  시뮬레이션) 자체는 저장 없는 계산 로직

### player_mailbox 컬렉션 (별도 컬렉션)

**수령(ClaimMail)**: 우편 상태 변경 + Economy/Inventory 지급을 세션 기반
멀티도큐먼트 트랜잭션으로 묶음. player 컬렉션과 분리되어 있으므로 이 케이스는
트랜잭션이 필요.

**발송 — 전투 승리 보상**: player 저장(`clearedStage`/EXP) + player_mailbox insert를
트랜잭션 하나로 묶음(`battleStageService.ts`의 `saveWithRewardMail()`). 우편을 못 넣으면
클리어도 롤백된다.

- 트랜잭션 콜백은 드라이버가 여러 번 실행할 수 있으므로 DB 쓰기만 둔다 — 전투 계산/난수/
  `sourceId`/우편 생성은 콜백 밖에서 끝낸다
- player 저장은 여기서도 `version` 조건부 업데이트. 충돌하면 롤백 후 트랜잭션 밖에서 재조회·재시도
- 트랜잭션 안에서 `insertMail()`이 false(중복 키)면 이미 중단된 상태이므로 예외를 던져 롤백한다
- 감사 로그는 커밋 후 `onSaved`에서 남긴다. 로그까지 같이 쓰는 `sendMail()`을 트랜잭션 안에서
  부르지 않는다
- `pendingRewards`(미발송 보상을 player 문서에 적어 두고 재발송) 대신 택한 이유와 재검토
  조건은 `README.md` "전투 클리어와 보상 우편을 함께 저장하기" 참고

**발송 — 출석 캐치업 구매**: 골드 차감(player) + player_mailbox insert + 출석 처리
(player_attendance)를 트랜잭션 하나로 묶음(`attendanceService.ts`의 `purchaseCatchup()`). player
쓰기는 `version` 조건 대신 `economy.gold >= 가격` 조건부 `$inc`를 쓰고, 이미 지급된 날짜라 우편
insert가 false면 예외를 던져 골드 차감까지 롤백한다.

**발송 — 그 외(`sendMail()`: 출석 자동 지급, 쿠폰, GM 지급)**: player를 함께 바꾸지 않으므로
트랜잭션 없이 insert 한 번. `sourceType` + `sourceId` 유니크 인덱스가 같은 `sourceId` 재발송
(쿠폰 재처리 배치 등)의 중복을 E11000으로 차단한다.

## Inventory 슬롯 상한 구현 노트

정책(상한 존재 여부, 차단/무조건지급 원칙)은 `docs/01_GAME_DESIGN.md`의
"인벤토리 슬롯 정책" 절이 원본이다. 여기는 구현 방식만 다룬다.

- player 문서에 카드를 배열로 embedding하는 구조라 MongoDB 문서 16MB 제한과
  직결됨 — 슬롯 상한은 이 리스크에 대한 방어이기도 함
- 상한 수치는 `INVENTORY_SLOT_CAP` 환경변수로 관리(기본값 200) —
  `src/config/env.ts`의 `config.inventorySlotCap`
- 랜덤박스 직접 뽑기(7-1절)는 우편을 거치지 않고 카드가 바로 늘어나므로, 뽑기 시점에
  상한 도달 여부를 검증해 다이아 차감 전에 `RANDOM_BOX.INVENTORY_FULL`(13001)로
  거부한다(`randomBoxService.ts`의 `payAndDraw()`)
- 그 외 카드 보상(스테이지 클리어 카드 드랍(6절), 쿠폰, GM 지급 등)은 우편(Mailbox)
  경유로 지급된다. "차단"(사전 검증)과 "결과 지급"의 경계가 여기서는 스테이지
  진입 시점이 아니라 **우편 수령(ClaimMail) 시점**이다:
  - **SendMail(발송)**: 상한과 무관하게 무조건 발송 — 아직 인벤토리를 건드리지
    않으므로 체크할 대상이 없음
  - **ClaimMail(수령)**: 카드 첨부물이 있을 때만 `현재 인벤토리 수 + 첨부 카드 수
    > INVENTORY_SLOT_CAP`을 검증한다(`mongoMailboxRepository.ts`의 `claimMail()`
    트랜잭션 안). 초과하면 `MAILBOX.INVENTORY_FULL`(7004)로 거부하고, 우편은
    미수령 상태 그대로 남는다(동봉된 골드 등도 함께 거부 — all-or-nothing).
    유저가 슬롯을 비운 뒤 다시 수령을 시도하면 되고, 우편 만료 기한(7일) 안에
    비우지 못하면 결과적으로 카드를 잃을 수 있다 — 골드/강화석과 달리 카드는
    상한 때문에 유실될 수 있는 유일한 보상 종류
  - **ClaimMail(수령) — 없는 카드 원형**: 지급할 카드(일반 첨부+랜덤박스 결과)의 원형이 마스터
    데이터에 없으면 `MAILBOX.UNKNOWN_CARD_TEMPLATE`(7006)로 전체를 거부한다(우편은 미수령 유지)
  - 스테이지 진입 시점의 사전 차단(진입 자체 거부)은 두지 않는다 — 드랍 여부가
    전투 결과에 달려 있어 진입 시점엔 알 수 없고, 위 수령 시점 검증으로 이미
    걸러지기 때문

## 마스터 데이터 로딩/리로드 전략 (확정)

- 컨텐츠별 별도 컬렉션 분리: `master_card_templates`, `master_grade_configs`,
  `master_enhancement_rules`, `master_synthesis_rules`, `master_stage_configs`,
  `master_stage_card_drops` 등(컨텐츠 종류 증가를 전제) — `master_` 프리픽스로 런타임
  쓰기 컬렉션(`player`, `player_mailbox`, `player_coupon`, `player_attendance` — 전부
  `player`/`player_*`)과 구분한다. 게임 콘텐츠도 플레이어 데이터도 아닌 서버
  내부 운영 상태(Change Stream resume token, 배치 중복실행 방지 마커 등)는 `system_`
  프리픽스로 별도 구분한다(`system_change_stream_state`, `system_batch_runs`,
  `system_master_data_save_lock`) — 세 카테고리(콘텐츠/플레이어/시스템)를 프리픽스만 보고 바로 구분할 수 있게 하기 위함
- 모든 컬렉션명은 `shared-kernel/collectionNames.ts`의 `COLLECTIONS` 상수로만 참조한다 —
  Redis 키를 `redisKeys.ts` 빌더 함수로 모으는 것과 동일한 원칙("Redis 용도" 절 참고).
  호출부마다 문자열 리터럴을 흩어두면 오타가 나도 타입체커가 못 잡고 컬렉션명을 바꿀 때도
  놓치는 곳이 생긴다. 새 컬렉션이 추가되면 이 파일에 먼저 추가하고 재사용한다
- 이 분리 원칙은 스테이지 문서 내부 배열도 예외가 아니다: 카드 드랍 테이블은 처음에
  `master_stage_configs` 문서 안에 배열(`cardDropTable`)로 넣었다가, "행 단위로 늘어나는
  데이터는 운영툴 엑셀 업로드/개별 관리가 쉽도록 별도 컬렉션으로 분리한다"는 판단에 따라
  `master_stage_card_drops`(자연키 `(stageId, templateId)`, 문서당 카드 원형 하나의
  가중치)로 다시 분리했다. 앞으로도 "스테이지 하나에 종속되지만 개수가 늘어나는 목록"
  형태의 데이터가 생기면 배열로 내장하지 않고 이 패턴(전용 컬렉션 + 부모 ID를 포함한
  자연키)을 따른다
- 서버 기동 시 전체를 메모리에 로드하는 싱글톤 캐시 구조
- **저장은 트랜잭션 하나** — 저장 API 13종과 시드는 `masterDataVersion.ts`의
  `withMasterDataTransaction()`으로 행 쓰기/삭제/버전 증가를 함께 커밋한다
  - 첫 단계에서 `system_master_data_save_lock` 문서 하나를 `$inc`해 저장끼리 줄을 세운다. 서로 다른
    컬렉션을 쓰는 두 저장이 각자 옛 상태로 검사를 통과하고 둘 다 커밋되는 것을 막는다
  - 다른 컬렉션 존재 확인과 삭제 참조 검사는 캐시가 아니라 같은 트랜잭션의 DB 조회로 한다
  - 트랜잭션 안에서는 `Promise.all`로 병렬 실행하지 않는다(여러 행은 `upsertMasterDataRows()`의 bulkWrite)
- **캐시는 통째로 교체** — `masterDataCache.loadAll()`이 13개 컬렉션과 `master_data_meta`를 snapshot 세션으로
  같은 시점에 읽고, 검사까지 통과하면 참조 하나를 바꿔 한 번에 교체한다. 컬렉션 하나만 교체하는
  경로는 두지 않는다. 읽기나 검사가 실패하면 기존 캐시를 그대로 쓰고 에러 로그를 남긴다(서버
  기동 중 실패는 기동 실패)
  - 동시에 1개만 실행하고 대기는 최대 1개다. 겹치면 늦게 끝난 옛 데이터가 새 데이터를 덮을 수 있어서다
  - 함께 맞아야 하는 값을 여러 번 나눠 꺼내는데 그 사이에 `await`가 있으면, 작업 시작 때
    `masterDataCache.pin()`으로 묶음을 한 번만 꺼내 끝까지 쓴다(`processLoginAttendance()`)
- **검사 함수는 하나** — `masterDataSet.ts`의 `findMasterDataProblems()`를 저장(커밋 직전)과 캐시 교체가 같이
  쓴다. 활성 상자의 확률/풀이 완전한지, 확률/풀/스테이지 드랍 행이 가리키는 상자/스테이지/카드
  원형이 있는지 본다. 저장이 걸리면 전체를 롤백하고 `GM.VALIDATION_FAILED`로 답하며, 어느 상자가 왜
  틀렸는지는 서버 로그의 진단 정보에 남는다. 비활성 상자는 비어 있어도 되고, 여러 단계로 나눠
  저장하는 출석부는 검사하지 않는다
- 리로드는 MongoDB Change Streams로 처리. 컬렉션마다 워처를 두지 않고 DB 레벨
  Change Stream 워처 1개로 전체 감시하며, 어느 컬렉션이 바뀌든 `loadAll()` 하나로 처리한다
  - 이벤트는 `for await`로 하나씩 처리한다(백프레셔). 이미 읽은 시점(`clusterTime`)까지의 이벤트는 건너뛰어,
    저장 하나가 이벤트 수백 건을 만들어도 리로드는 한 번만 한다
  - resume token은 그 이벤트를 반영한 리로드가 성공한 뒤에만 저장한다
- 한계: 이 보장은 서버 한 대 안에서만 성립한다. 서버가 여러 대면 서버마다 교체 시점이 조금 다를 수 있다
- 버전은 컨텐츠(컬렉션)마다 독립적으로 관리함. 여러 컨텐츠의 버전을 하나의 합성 버전
  문자열로 합치지 않음 (결합도만 높아지고 실익 없음)
  - DB 버전은 별도 `master_data_meta` 컬렉션(`{content, version}` 1문서씩, 쓰기 시 `$inc`)에만
    둔다. `master_*` 문서 자체에는 `version` 필드가 없다. resume token은 `system_change_stream_state` 컬렉션(단일 문서)에 저장
- 안전망: Change Stream은 at-most-once push이며 콜백 처리 오류나 connection 끊김
  시 이벤트를 놓칠 수 있음
  - 콜백은 try/catch로 감싸서 이벤트 하나의 처리 실패가 스트림 전체를 죽이지 않게 함
  - connection 재연결 대비 resume token 저장 후 `resumeAfter`로 재개. 재연결 재시도는
    지수 백오프(1초→2초→4초...60초 상한, 이후 60초 간격 유지)로 재시도 폭주를 방지하고,
    이벤트를 정상 수신하면 백오프를 리셋. 재연결 자체나 토큰 만료 처리가 실패해도 로그를
    남기고 다시 예약한다(서버 기동 중의 최초 실패만 그대로 던져 기동을 중단)
  - 주기적 폴링(예: 수 분 간격)으로 각 컨텐츠의 DB 버전과 메모리 캐시 버전을
    비교해 하나라도 어긋나면 같은 `loadAll()`로 강제 리로드 (Change Streams가 주 채널, 폴링은 fallback)

## 테스트 전략 (확정)

- E2E만 작성한다. 단위 테스트는 테스트 접속 대상 가드(`e2eGuard.test.ts`)와 마스터 데이터
  워처 재연결(`masterDataWatcher.test.ts`) 둘뿐 — 도메인 로직이 라우트 하나당 서비스 함수 하나로
  단순해서 API 레벨 검증이 곧 로직 검증과 크게 다르지 않고, 실제로 값어치가 큰 건 라우트→
  미들웨어→서비스→DB까지 이어지는 전체 경로가 맞물려 돌아가는지다
- Node 내장 테스트 러너(`node:test`, `node:assert/strict`)만 쓴다. Jest/Vitest/Mocha 같은
  테스트 프레임워크나 supertest 같은 HTTP 어서션 라이브러리를 추가하지 않음 — Node 22 기준
  내장 러너와 전역 `fetch`만으로 충분
- 예외로 워처 재연결 테스트만 가짜 Db와 가짜 타이머(`node:test`의 `mock`)를 쓴다 — DB 다운을
  실제로 만들면 공용 MongoDB를 내려야 하고 재시도 간격만 1분까지 걸리기 때문
- 그 외에는 mock이나 인메모리 DB 대역 라이브러리(mongodb-memory-server 등)를 쓰지 않고, 로컬의 실제
  Mongo/Redis에 붙는다. 단 개발 DB가 아니라 `.env.test`가 가리키는 테스트 전용 DB
  (`enhance_or_bust_e2e`/`enhance_or_bust_log_e2e`, Redis 1번 `eob_e2e:`)만 쓴다. `createServer()`(DI로 조립만 하고 `listen()`은 안 하는
  팩토리, `server.ts`)를 임시 포트로 띄워 `fetch`로 호출
- `npm test`는 `.env.test`만 읽고(`.env` 위에 덮어쓰지 않음), 시작할 때 한 번 테스트 전용 DB의
  컬렉션을 전부 삭제한 뒤 인덱스·시드를 다시 채운다(`scripts/resetE2eDb.ts`). 인덱스는
  `ensureIndexes.ts`, 시드는 `scripts/applyMasterDataSeed.ts`를 서버/`npm run seed`와 같이 쓴다 —
  새 컬렉션의 인덱스·시드는 이 두 곳에 추가한다
- 테스트 실행에서 접속 대상이 허용 목록(로컬 호스트, `_e2e` DB, 0번이 아닌 Redis DB, `eob_e2e:`
  프리픽스) 밖이면 `infra/e2eGuard.ts`가 클라이언트 생성 전에 멈춘다. 우회 플래그는 두지 않는다.
  조건과 준비 절차는 `docs/03_DEV_SETUP.md` 5장
- 각 테스트가 자기 테스트 데이터(플레이어 등)를 직접 만들고 `finally`에서 직접 지운다 —
  테스트 간 공유 상태 없이 독립적으로 격리. `platformType: "test"`로 실제 구글 로그인 유저와
  구분되게 만듦
- 파일 네이밍: `*.e2e.test.ts`, 대상 라우트 파일 옆에 둔다(예: `enhancementRoutes.ts` ↔
  `enhancementRoutes.e2e.test.ts`). `npm test`가 `tsx --test`로 `src/**/*.test.ts`를 전부 실행

## 작업 시 유의사항

- 기획(GAME_DESIGN.md) 내용은 이미 확정본이므로 코드 스캐폴딩 중 임의로 규칙을 바꾸지 말 것
- 위 아키텍처 결정에 없는 설계는 임의로 정하지 말고 사용자에게 먼저 확인
- 서버 권위(server-authoritative) 원칙 유지: 특히 Battle-Stage 판정, 강화/합성 확률 처리는
  전부 서버에서 검증 및 실행되어야 하며 클라이언트 입력값을 신뢰하지 않는다