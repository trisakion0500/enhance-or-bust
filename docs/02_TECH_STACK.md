# TECH_STACK.md

기술 스택과 환경변수. 세부 아키텍처 결정(왜 이 스택을 골랐는지)은 이 문서가 아니라
루트 `CLAUDE.md`에서 관리한다 — 이 문서는 "무엇을 쓰는지"의 레퍼런스다.

## 프로젝트

- 레포명: `enhance-or-bust`
- 게임 타이틀: 강화하다 망함

## 백엔드

| 항목 | 선택 | 버전 |
|---|---|---|
| 런타임 | Node.js | 22 LTS (`--env-file` 네이티브 지원 전제) |
| 언어 | TypeScript | 5.9.3 |
| 웹 프레임워크 | Express | 4.22.3 |
| 통신 방식 | REST API | — |
| dev 실행기 | tsx (watch 모드) | 4.23.16 |
| 로깅 | log4js | 6.9.1 |
| 배치 스케줄러 | node-cron | 4.6.2 |
| 구글 로그인 검증 | google-auth-library | 11.4.1 |
| Git hook | husky | 9.1.7 (pre-commit) |

## 저장소

| 항목 | 선택 | 버전/드라이버 |
|---|---|---|
| MongoDB | 영구 저장소(앱 DB) + 감사 로그/DAU/통계 전용 물리 분리 DB(`enhance_or_bust_log`) | 드라이버 `mongodb` 7.10.1. Change Streams/멀티도큐먼트 트랜잭션(전투 승리, 우편 수령, 출석 캐치업 구매, 마스터 데이터 저장)을 쓰므로 로컬도 반드시 **replica set**(단일 노드도 가능)으로 띄운다 |
| Redis | 세션 저장, 분산 락(플레이어 단위 짧은 TTL), 가입 보류 상태 임시 저장 | 드라이버 `redis` 4.7.1 |

## 프론트엔드

| 항목 | 선택 |
|---|---|
| 스택 | 바닐라 JavaScript (ES 모듈, 빌드 스텝 없음) |
| 서빙 방식 | Express가 `public/`을 정적 파일로 API와 같은 오리진에서 서빙(CORS 설정 불필요) |

## 아키텍처

- 설계 방식: DDD (Domain-Driven Design)

## 바운디드 컨텍스트 (8개)

1. Inventory — 카드 보유 현황
2. Enhancement — 강화
3. Synthesis — 합성
4. Progression — 레벨업
5. Economy — 재화
6. Mailbox — 우편
7. Battle-Stage — 전투 판정 및 스테이지 진행
8. RandomBox — 랜덤박스(가챠) 뽑기

이 중 Inventory/Progression/Economy/Battle-Stage 4개는 `Player` 애그리게잇 하나로 묶여
단일 문서·낙관적 락으로 원자적으로 갱신된다(`docs/04_DATA_MODEL.md` 참고).

## 환경변수 (`.env`, `.env.example` 기준)

| 변수 | 기본값/예시 | 설명 |
|---|---|---|
| `PORT` | `3999` | HTTP 리슨 포트 |
| `MONGO_URI` | `mongodb://127.0.0.1:27017/?replicaSet=rs0` | replica set 필수 |
| `MONGO_APP_DATABASE` | `enhance_or_bust` | 앱 DB(플레이어/우편/마스터데이터) |
| `MONGO_APP_USERNAME` / `MONGO_APP_PASSWORD` | — | 앱 DB 계정 |
| `MONGO_APP_DATABASE_LOG` | `enhance_or_bust_log` | 감사 로그/DAU/통계 전용 물리 분리 DB |
| `MONGO_APP_USERNAME_LOG` / `MONGO_APP_PASSWORD_LOG` | — | 로그 DB 계정(메인과 다를 수 있음) |
| `REDIS_URL` | `redis://127.0.0.1:6380` | — |
| `REDIS_PASSWORD` | — | — |
| `REDIS_KEY_PREFIX` | `eob:` | 로컬 Redis를 여러 프로젝트가 공유할 때 키 충돌 방지 |
| `GOOGLE_CLIENT_ID` | — | 구글 로그인 공통 |
| `GOOGLE_AUTH_FLOW` | `id_token` | `id_token`(GIS) 또는 `authorization_code` |
| `GOOGLE_CLIENT_SECRET` | — | `authorization_code` 플로우에서만 필요 |
| `GOOGLE_REDIRECT_URI` | `http://127.0.0.1:3999/auth/google/callback` | — |
| `FACEBOOK_APP_ID` / `FACEBOOK_APP_SECRET` | — | 페이스북 로그인 |
| `FACEBOOK_REDIRECT_URI` | `http://localhost:3999/auth/facebook/callback` | — |
| `MAILBOX_CLEANUP_CRON` | `0 0 1 * *` | 만료 우편 정리 배치 스케줄(매월 1일 00시) |
| `MAILBOX_CLEANUP_RETENTION_MONTHS` | `3` | 만료 후 이 개월 수 지난 우편만 정리 대상 |
| `MASTER_DATA_POLL_INTERVAL_MS` | `300000` | Change Stream 유실 대비 폴링 fallback 주기 |
| `SESSION_TTL_SEC` | `604800`(7일) | Redis 세션 TTL |
| `INVENTORY_SLOT_CAP` | `200` | 인벤토리 슬롯 상한 |
| `SQUAD_MAX_SIZE` | `5` | 전투 출전 스쿼드 최대 장수 |
| `GM_PLATFORM_API_KEY` | — | gm_platform이 보내는 `X-API-Key`와 대조할 값. 비어 있으면 GM API를 전부 거부(401) |
| `COUPON_PLATFORM_BASE_URL` | `http://localhost:3001` | coupon_platform 서버 주소(S2S 호출 대상) |
| `COUPON_PLATFORM_API_KEY` / `COUPON_PLATFORM_API_SECRET` | — | coupon_platform에 등록한 이 프로젝트의 자격증명(HMAC 서명용) |
| `COUPON_RECONCILE_CRON` | `0 4 * * *` | 쿠폰 confirm 실패분 재처리 배치 스케줄(매일 새벽 4시) |
| `COUPON_CONFIRM_RETRY_DELAYS_MS` | `1000,3000` | 쿠폰 confirm 즉시 재시도 간격(ms, 콤마 구분) |
| `COUPON_PLATFORM_TEST_LOGIN_ID` / `COUPON_PLATFORM_TEST_PASSWORD` | — | 쿠폰 e2e 전용 coupon_platform 콘솔 계정. 없으면 해당 테스트를 건너뜀 |

테스트는 `.env` 대신 `.env.test`만 읽는다(`.env.test.example` 복사). 키 목록은 위와 같고 아래 값만
개발용과 달라야 한다 — 어긋나면 접속 전에 멈춘다(`docs/03_DEV_SETUP.md` 5장).

| 변수 | 테스트 값 | 허용 조건 |
|---|---|---|
| `MONGO_URI` | `mongodb://127.0.0.1:27017/?replicaSet=rs0` | 호스트가 모두 `localhost`/`127.0.0.1`/`::1` |
| `MONGO_APP_DATABASE` / `MONGO_APP_DATABASE_LOG` | `enhance_or_bust_e2e` / `enhance_or_bust_log_e2e` | 둘 다 `_e2e`로 끝남 |
| `REDIS_URL` | `redis://127.0.0.1:6380/1` | DB 번호가 1 이상(생략하면 0번이라 거부) |
| `REDIS_KEY_PREFIX` | `eob_e2e:` | 이 값만 허용 |

## 실행 스크립트 (`package.json`)

| 명령 | 설명 |
|---|---|
| `npm run dev` | `tsx watch --env-file=.env src/index.ts` — 파일 변경 시 자동 재시작 |
| `npm run seed` | 마스터 데이터 시드 |
| `npm test` | 테스트 전용 DB를 리셋한 뒤 `tsx --test`로 `src/**/*.test.ts` 전체 실행(로컬 Mongo/Redis와 `.env.test` 필요) |
| `npm run test:reset` | 테스트 전용 DB 리셋만 단독 실행 |
| `npm run build` | `tsc` — `dist/` 산출 |
| `npm start` | `node --env-file=.env dist/index.js` |
