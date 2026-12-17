# 아키텍처 스냅샷 — enhance-or-bust-player

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 플레이어(Player 애그리게잇), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 11개, 엣지 10개

![architecture](enhance-or-bust-player.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | index.ts
부팅·종료 시퀀스 | `src/index.ts:39-99` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | `src/infra/mongo.ts:14-59` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requireAuth
세션 쿠키 인증 | `src/shared-kernel/sessionAuth.ts:18-27` |  |
| 공용 인프라(shared-kernel/infra/env) | service | withOptimisticRetry()
낙관적 락 재시도 | `src/shared-kernel/optimisticPlayerWrite.ts:39-66` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | `src/config/env.ts:32-40` |  |
| 플레이어(Player 애그리게잇) | route | playerRoutes
GET /player/me | `src/contexts/player/routes/playerRoutes.ts:20-30` |  |
| 플레이어(Player 애그리게잇) | service | getPlayerSummary() | `src/contexts/player/application/playerService.ts:87-129` |  |
| 플레이어(Player 애그리게잇) | repository | MongoPlayerRepository
(version 낙관적 락) | `src/contexts/player/infrastructure/mongoPlayerRepository.ts:73-209` |  |
| 플레이어(Player 애그리게잇) | other | Player 애그리게잇
Inventory/Economy/Progression | `src/contexts/player/domain/player.ts:12` |  |

## 엣지

| from | to | label |
|---|---|---|
| index.ts
부팅·종료 시퀀스 | MongoPlayerRepository
(version 낙관적 락) | ensureIndexes() |
| createServer()
Express 조립(json 5mb) | playerRoutes
GET /player/me | mount |
| withOptimisticRetry()
낙관적 락 재시도 | MongoPlayerRepository
(version 낙관적 락) | findById/save |
| playerRoutes
GET /player/me | requireAuth
세션 쿠키 인증 | router.use |
| playerRoutes
GET /player/me | getPlayerSummary() | getPlayerSummary() |
| getPlayerSummary() | MongoPlayerRepository
(version 낙관적 락) | findById |
| getPlayerSummary() | masterDataCache
마스터데이터 싱글톤 캐시 | 카드 원형 조인/합성 규칙 |
| getPlayerSummary() | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | SQUAD_MAX_SIZE |
| MongoPlayerRepository
(version 낙관적 락) | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | player 컬렉션 |
| MongoPlayerRepository
(version 낙관적 락) | Player 애그리게잇
Inventory/Economy/Progression | 문서↔애그리게잇 매핑 |
