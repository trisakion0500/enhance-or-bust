# 아키텍처 스냅샷 — enhance-or-bust-bootstrap

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env), 플레이어(Player 애그리게잇), 우편(Mailbox), 쿠폰(coupon_platform 연동), 출석부(Attendance), 인증(Auth), GM 운영(gm_platform 연동), 강화(Enhancement), 합성(Synthesis), 랜덤박스(RandomBox), 전투-스테이지(Battle-Stage)
- 노드 34개, 엣지 33개

![architecture](enhance-or-bust-bootstrap.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | index.ts
부팅·종료 시퀀스 | `src/index.ts:39-99` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | seedMasterData.ts
마스터데이터 시드 스크립트 | `src/scripts/seedMasterData.ts:27-116` |  |
| 부트스트랩(프로세스/서버 조립/배치) | other | 크론: 만료 우편 정리 | `src/index.ts:70-74` |  |
| 부트스트랩(프로세스/서버 조립/배치) | other | 크론: 쿠폰 confirm 재처리 | `src/index.ts:76-81` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | `src/infra/mongo.ts:14-59` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 로그 DB
mongoLog.ts | `src/infra/mongoLog.ts:15-53` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | Redis
redis.ts(isRedisHealthy/redisCall) | `src/infra/redis.ts:30-122` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requestId/requestLogger | `src/shared-kernel/requestLogger.ts:11-35` |  |
| 공용 인프라(shared-kernel/infra/env) | other | dbHealthGate
다운 시 즉시 503 | `src/shared-kernel/dbHealthGate.ts:21-29` |  |
| 공용 인프라(shared-kernel/infra/env) | other | errorHandler/asyncHandler | `src/shared-kernel/errorHandler.ts:13-48` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataWatcher
Change Stream + 폴링 | `src/shared-kernel/masterData/masterDataWatcher.ts:36-118` |  |
| 공용 인프라(shared-kernel/infra/env) | service | bumpMasterDataVersion() | `src/shared-kernel/masterData/masterDataVersion.ts:14-16` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: MAILBOX_CLEANUP_CRON / _RETENTION_MONTHS / COUPON_RECONCILE_CRON | `src/config/env.ts:34-50` |  |
| 인증(Auth) | route | authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | `src/contexts/auth/routes/authRoutes.ts:50-194` |  |
| 플레이어(Player 애그리게잇) | route | playerRoutes
GET /player/me | `src/contexts/player/routes/playerRoutes.ts:20-30` |  |
| 플레이어(Player 애그리게잇) | repository | MongoPlayerRepository
(version 낙관적 락) | `src/contexts/player/infrastructure/mongoPlayerRepository.ts:73-209` |  |
| 강화(Enhancement) | route | enhancementRoutes
POST /enhancement/:cardId | `src/contexts/enhancement/routes/enhancementRoutes.ts:13-23` |  |
| 합성(Synthesis) | route | synthesisRoutes
POST /synthesis/grade-upgrade
POST /synthesis/enhance-material | `src/contexts/synthesis/routes/synthesisRoutes.ts:16-39` |  |
| 랜덤박스(RandomBox) | route | randomBoxRoutes
POST /random-box/grade-rate/:boxId/draw
POST /random-box/custom/:boxId/draw | `src/contexts/randomBox/routes/randomBoxRoutes.ts:14-29` |  |
| 전투-스테이지(Battle-Stage) | route | battleStageRoutes
POST /battle-stage/:stageId/clear | `src/contexts/battleStage/routes/battleStageRoutes.ts:20-35` |  |
| 우편(Mailbox) | route | mailboxRoutes
GET /mailbox, POST /mailbox/:mailId/claim,
DELETE /mailbox/:mailId | `src/contexts/mailbox/routes/mailboxRoutes.ts:16-36` |  |
| 우편(Mailbox) | repository | MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | `src/contexts/mailbox/infrastructure/mongoMailboxRepository.ts:36-163` |  |
| 우편(Mailbox) | service | runMailboxCleanupJob()
만료 우편 정리 배치 | `src/contexts/mailbox/application/mailboxCleanupService.ts:23-44` |  |
| 쿠폰(coupon_platform 연동) | route | couponRoutes
POST /coupon/redeem | `src/contexts/coupon/routes/couponRoutes.ts:31-44` |  |
| 쿠폰(coupon_platform 연동) | service | couponService
redeemCoupon / reconcileUnconfirmedCoupons | `src/contexts/coupon/application/couponService.ts:104-195` |  |
| 쿠폰(coupon_platform 연동) | repository | couponRedemptionStore
player_coupon | `src/contexts/coupon/infrastructure/couponRedemptionStore.ts:46-94` |  |
| 출석부(Attendance) | route | attendanceRoutes
GET /attendance
POST /attendance/:defId/catchup | `src/contexts/attendance/routes/attendanceRoutes.ts:21-40` |  |
| 출석부(Attendance) | repository | attendanceStore
player_attendance / master_attendance_* | `src/contexts/attendance/infrastructure/attendanceStore.ts:16-353` |  |
| GM 운영(gm_platform 연동) | route | GM 플레이어/지급
/gm/get-player, get-player-cards, grant-mail | `src/contexts/gm/routes/gmRoutes.ts:595-624` |  |
| GM 운영(gm_platform 연동) | route | GM 마스터데이터 조회/저장
/gm/get-*·save-* (카드·등급·강화·합성·스테이지·드랍·랜덤박스 4종) | `src/contexts/gm/routes/gmRoutes.ts:626-715` |  |
| GM 운영(gm_platform 연동) | route | GM 출석부
/gm/get-attendance-*, save-attendance-* | `src/contexts/gm/routes/gmRoutes.ts:717-745` |  |
| GM 운영(gm_platform 연동) | route | GM 감사 로그 조회 6종
/gm/get-*-logs | `src/contexts/gm/routes/gmRoutes.ts:747-776` |  |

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
부팅·종료 시퀀스 | MongoPlayerRepository
(version 낙관적 락) | ensureIndexes() |
| index.ts
부팅·종료 시퀀스 | MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | ensureIndexes() |
| index.ts
부팅·종료 시퀀스 | couponRedemptionStore
player_coupon | ensureCouponRedemptionIndexes() |
| index.ts
부팅·종료 시퀀스 | attendanceStore
player_attendance / master_attendance_* | ensureAttendanceIndexes() |
| index.ts
부팅·종료 시퀀스 | createServer()
Express 조립(json 5mb) | createServer() |
| index.ts
부팅·종료 시퀀스 | 크론: 만료 우편 정리 | cron.schedule |
| index.ts
부팅·종료 시퀀스 | 크론: 쿠폰 confirm 재처리 | cron.schedule |
| index.ts
부팅·종료 시퀀스 | env: MAILBOX_CLEANUP_CRON / _RETENTION_MONTHS / COUPON_RECONCILE_CRON | 크론 표현식 |
| 크론: 만료 우편 정리 | runMailboxCleanupJob()
만료 우편 정리 배치 | runMailboxCleanupJob() |
| 크론: 쿠폰 confirm 재처리 | couponService
redeemCoupon / reconcileUnconfirmedCoupons | reconcileUnconfirmedCoupons() |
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
| createServer()
Express 조립(json 5mb) | authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | mount |
| createServer()
Express 조립(json 5mb) | GM 플레이어/지급
/gm/get-player, get-player-cards, grant-mail | mount(세션 라우터보다 먼저) |
| createServer()
Express 조립(json 5mb) | GM 마스터데이터 조회/저장
/gm/get-*·save-* (카드·등급·강화·합성·스테이지·드랍·랜덤박스 4종) | mount |
| createServer()
Express 조립(json 5mb) | GM 출석부
/gm/get-attendance-*, save-attendance-* | mount |
| createServer()
Express 조립(json 5mb) | GM 감사 로그 조회 6종
/gm/get-*-logs | mount |
| createServer()
Express 조립(json 5mb) | enhancementRoutes
POST /enhancement/:cardId | mount |
| createServer()
Express 조립(json 5mb) | synthesisRoutes
POST /synthesis/grade-upgrade
POST /synthesis/enhance-material | mount |
| createServer()
Express 조립(json 5mb) | randomBoxRoutes
POST /random-box/grade-rate/:boxId/draw
POST /random-box/custom/:boxId/draw | mount |
| createServer()
Express 조립(json 5mb) | battleStageRoutes
POST /battle-stage/:stageId/clear | mount |
| createServer()
Express 조립(json 5mb) | mailboxRoutes
GET /mailbox, POST /mailbox/:mailId/claim,
DELETE /mailbox/:mailId | mount |
| createServer()
Express 조립(json 5mb) | couponRoutes
POST /coupon/redeem | mount |
| createServer()
Express 조립(json 5mb) | playerRoutes
GET /player/me | mount |
| createServer()
Express 조립(json 5mb) | attendanceRoutes
GET /attendance
POST /attendance/:defId/catchup | mount |
