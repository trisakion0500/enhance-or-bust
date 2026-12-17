# 아키텍처 스냅샷 — enhance-or-bust-infra

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 공용 인프라(shared-kernel/infra/env), 부트스트랩(프로세스/서버 조립/배치), 인증(Auth), 플레이어(Player 애그리게잇)
- 노드 30개, 엣지 31개

![architecture](enhance-or-bust-infra.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | index.ts
부팅·종료 시퀀스 | `src/index.ts:39-99` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | seedMasterData.ts
마스터데이터 시드 스크립트 | `src/scripts/seedMasterData.ts:27-116` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | `src/infra/mongo.ts:14-59` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 로그 DB
mongoLog.ts | `src/infra/mongoLog.ts:15-53` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | Redis
redis.ts(isRedisHealthy/redisCall) | `src/infra/redis.ts:30-122` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | log4js 로거
(SIGHUP 재로드) | `src/infra/logger.ts:32-71` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requestId/requestLogger | `src/shared-kernel/requestLogger.ts:11-35` |  |
| 공용 인프라(shared-kernel/infra/env) | other | dbHealthGate
다운 시 즉시 503 | `src/shared-kernel/dbHealthGate.ts:21-29` |  |
| 공용 인프라(shared-kernel/infra/env) | other | errorHandler/asyncHandler | `src/shared-kernel/errorHandler.ts:13-48` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requireAuth
세션 쿠키 인증 | `src/shared-kernel/sessionAuth.ts:18-27` |  |
| 공용 인프라(shared-kernel/infra/env) | other | gmApiKeyAuth
X-API-Key(키 미설정 시 401) | `src/shared-kernel/gmApiKeyAuth.ts:18-29` |  |
| 공용 인프라(shared-kernel/infra/env) | service | markDailyActive()
DAU 집계 | `src/shared-kernel/dailyActive.ts:17-26` |  |
| 공용 인프라(shared-kernel/infra/env) | service | writeAuditLog()
감사/통계 로그 | `src/shared-kernel/auditLog.ts:40-49` |  |
| 공용 인프라(shared-kernel/infra/env) | service | withOptimisticRetry()
낙관적 락 재시도 | `src/shared-kernel/optimisticPlayerWrite.ts:39-66` |  |
| 공용 인프라(shared-kernel/infra/env) | service | withPlayerLock()
Redis 짧은 TTL 락 | `src/shared-kernel/redisLock.ts:46-68` |  |
| 공용 인프라(shared-kernel/infra/env) | service | tryClaimBatchRun()
배치 중복실행 방지 | `src/shared-kernel/batchRunGuard.ts:23-31` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataWatcher
Change Stream + 폴링 | `src/shared-kernel/masterData/masterDataWatcher.ts:36-118` |  |
| 공용 인프라(shared-kernel/infra/env) | service | bumpMasterDataVersion() | `src/shared-kernel/masterData/masterDataVersion.ts:14-16` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: MONGO_URI / MONGO_APP_*(+_LOG) | `src/config/env.ts:9-15` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: REDIS_URL / REDIS_PASSWORD / REDIS_KEY_PREFIX | `src/config/env.ts:16-19` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: GOOGLE_CLIENT_ID / _SECRET / _REDIRECT_URI / GOOGLE_AUTH_FLOW | `src/config/env.ts:21-27` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: FACEBOOK_APP_ID / _APP_SECRET / _REDIRECT_URI | `src/config/env.ts:28-31` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | `src/config/env.ts:32-40` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: MAILBOX_CLEANUP_CRON / _RETENTION_MONTHS / COUPON_RECONCILE_CRON | `src/config/env.ts:34-50` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: GM_PLATFORM_API_KEY | `src/config/env.ts:41-42` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: COUPON_PLATFORM_BASE_URL / _API_KEY / _API_SECRET / COUPON_CONFIRM_RETRY_DELAYS_MS | `src/config/env.ts:43-52` |  |
| 인증(Auth) | repository | sessionStore
1계정 1세션 | `src/contexts/auth/infrastructure/sessionStore.ts:18-57` |  |
| 플레이어(Player 애그리게잇) | repository | MongoPlayerRepository
(version 낙관적 락) | `src/contexts/player/infrastructure/mongoPlayerRepository.ts:73-209` |  |

## 엣지

| from | to | label |
|---|---|---|
| index.ts
부팅·종료 시퀀스 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | connectMongo() |
| index.ts
부팅·종료 시퀀스 | MongoDB 로그 DB
mongoLog.ts | connectMongoLog()/ensureLogIndexes() |
| index.ts
부팅·종료 시퀀스 | Redis
redis.ts(isRedisHealthy/redisCall) | connectRedis() |
| index.ts
부팅·종료 시퀀스 | masterDataCache
마스터데이터 싱글톤 캐시 | loadAll() |
| index.ts
부팅·종료 시퀀스 | masterDataWatcher
Change Stream + 폴링 | watch/polling 시작 |
| index.ts
부팅·종료 시퀀스 | env: MAILBOX_CLEANUP_CRON / _RETENTION_MONTHS / COUPON_RECONCILE_CRON | 크론 표현식 |
| seedMasterData.ts
마스터데이터 시드 스크립트 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | master_* 시드 |
| seedMasterData.ts
마스터데이터 시드 스크립트 | bumpMasterDataVersion() | 버전 bump |
| createServer()
Express 조립(json 5mb) | requestId/requestLogger | app.use |
| createServer()
Express 조립(json 5mb) | dbHealthGate
다운 시 즉시 503 | app.use(/health 뒤) |
| createServer()
Express 조립(json 5mb) | errorHandler/asyncHandler | app.use |
| MongoDB 메인 DB
mongo.ts(isMongoHealthy) | env: MONGO_URI / MONGO_APP_*(+_LOG) | config |
| MongoDB 로그 DB
mongoLog.ts | env: MONGO_URI / MONGO_APP_*(+_LOG) | config(_LOG) |
| Redis
redis.ts(isRedisHealthy/redisCall) | env: REDIS_URL / REDIS_PASSWORD / REDIS_KEY_PREFIX | config |
| requestId/requestLogger | log4js 로거
(SIGHUP 재로드) | 요청/응답 로깅 |
| errorHandler/asyncHandler | log4js 로거
(SIGHUP 재로드) | 에러 로깅 |
| dbHealthGate
다운 시 즉시 503 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | isMongoHealthy() |
| dbHealthGate
다운 시 즉시 503 | Redis
redis.ts(isRedisHealthy/redisCall) | isRedisHealthy() |
| requireAuth
세션 쿠키 인증 | sessionStore
1계정 1세션 | resolveSession() |
| requireAuth
세션 쿠키 인증 | markDailyActive()
DAU 집계 | markDailyActive() |
| markDailyActive()
DAU 집계 | MongoDB 로그 DB
mongoLog.ts | stats_daily_active_players |
| writeAuditLog()
감사/통계 로그 | MongoDB 로그 DB
mongoLog.ts | log_* / attempts_* |
| withOptimisticRetry()
낙관적 락 재시도 | withPlayerLock()
Redis 짧은 TTL 락 | withPlayerLock() |
| withOptimisticRetry()
낙관적 락 재시도 | MongoPlayerRepository
(version 낙관적 락) | findById/save |
| withPlayerLock()
Redis 짧은 TTL 락 | Redis
redis.ts(isRedisHealthy/redisCall) | SET NX PX / 해제 eval |
| tryClaimBatchRun()
배치 중복실행 방지 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | system_batch_runs |
| masterDataWatcher
Change Stream + 폴링 | masterDataCache
마스터데이터 싱글톤 캐시 | reload() |
| masterDataWatcher
Change Stream + 폴링 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | db.watch() / master_data_meta |
| masterDataCache
마스터데이터 싱글톤 캐시 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | master_* 적재 |
| bumpMasterDataVersion() | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | master_data_meta $inc |
| gmApiKeyAuth
X-API-Key(키 미설정 시 401) | env: GM_PLATFORM_API_KEY | timingSafeEqual 비교 |
