# 아키텍처 스냅샷 — enhance-or-bust-mailbox

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 우편(Mailbox), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 14개, 엣지 13개

![architecture](enhance-or-bust-mailbox.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | index.ts
부팅·종료 시퀀스 | `src/index.ts:39-99` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 부트스트랩(프로세스/서버 조립/배치) | other | 크론: 만료 우편 정리 | `src/index.ts:70-74` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | `src/infra/mongo.ts:14-59` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | log4js 로거
(SIGHUP 재로드) | `src/infra/logger.ts:32-71` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requireAuth
세션 쿠키 인증 | `src/shared-kernel/sessionAuth.ts:18-27` |  |
| 공용 인프라(shared-kernel/infra/env) | service | writeAuditLog()
감사/통계 로그 | `src/shared-kernel/auditLog.ts:40-49` |  |
| 공용 인프라(shared-kernel/infra/env) | service | tryClaimBatchRun()
배치 중복실행 방지 | `src/shared-kernel/batchRunGuard.ts:23-31` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | `src/config/env.ts:32-40` |  |
| 우편(Mailbox) | route | mailboxRoutes
GET /mailbox, POST /mailbox/:mailId/claim,
DELETE /mailbox/:mailId | `src/contexts/mailbox/routes/mailboxRoutes.ts:16-36` |  |
| 우편(Mailbox) | service | mailboxService
sendMail / listMails / claimMail / deleteMail | `src/contexts/mailbox/application/mailboxService.ts:37-112` |  |
| 우편(Mailbox) | repository | MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | `src/contexts/mailbox/infrastructure/mongoMailboxRepository.ts:36-163` |  |
| 우편(Mailbox) | service | runMailboxCleanupJob()
만료 우편 정리 배치 | `src/contexts/mailbox/application/mailboxCleanupService.ts:23-44` |  |
| 우편(Mailbox) | other | MAIL_CONTENTS
트리거별 제목/만료 | `src/contexts/mailbox/domain/mailContent.ts:24` |  |

## 엣지

| from | to | label |
|---|---|---|
| index.ts
부팅·종료 시퀀스 | MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | ensureIndexes() |
| 크론: 만료 우편 정리 | runMailboxCleanupJob()
만료 우편 정리 배치 | runMailboxCleanupJob() |
| createServer()
Express 조립(json 5mb) | mailboxRoutes
GET /mailbox, POST /mailbox/:mailId/claim,
DELETE /mailbox/:mailId | mount |
| mailboxRoutes
GET /mailbox, POST /mailbox/:mailId/claim,
DELETE /mailbox/:mailId | requireAuth
세션 쿠키 인증 | router.use |
| mailboxRoutes
GET /mailbox, POST /mailbox/:mailId/claim,
DELETE /mailbox/:mailId | mailboxService
sendMail / listMails / claimMail / deleteMail | 목록/수령/삭제 |
| mailboxService
sendMail / listMails / claimMail / deleteMail | MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | insertMail/claimMail/deleteMail |
| mailboxService
sendMail / listMails / claimMail / deleteMail | writeAuditLog()
감사/통계 로그 | log_mailbox |
| MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | player_mailbox + player 트랜잭션 |
| MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | INVENTORY_SLOT_CAP |
| runMailboxCleanupJob()
만료 우편 정리 배치 | tryClaimBatchRun()
배치 중복실행 방지 | tryClaimBatchRun() |
| runMailboxCleanupJob()
만료 우편 정리 배치 | MongoMailboxRepository
(수령 시 멀티도큐먼트 트랜잭션) | deleteExpiredBefore() |
| runMailboxCleanupJob()
만료 우편 정리 배치 | writeAuditLog()
감사/통계 로그 | cleanupBatch(SYSTEM) |
| runMailboxCleanupJob()
만료 우편 정리 배치 | log4js 로거
(SIGHUP 재로드) | 배치 결과 |
