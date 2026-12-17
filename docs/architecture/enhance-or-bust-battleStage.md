# 아키텍처 스냅샷 — enhance-or-bust-battleStage

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 전투-스테이지(Battle-Stage), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 11개, 엣지 10개

![architecture](enhance-or-bust-battleStage.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requireAuth
세션 쿠키 인증 | `src/shared-kernel/sessionAuth.ts:18-27` |  |
| 공용 인프라(shared-kernel/infra/env) | service | writeAuditLog()
감사/통계 로그 | `src/shared-kernel/auditLog.ts:40-49` |  |
| 공용 인프라(shared-kernel/infra/env) | service | withOptimisticRetry()
낙관적 락 재시도 | `src/shared-kernel/optimisticPlayerWrite.ts:39-66` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | `src/config/env.ts:32-40` |  |
| 전투-스테이지(Battle-Stage) | route | battleStageRoutes
POST /battle-stage/:stageId/clear | `src/contexts/battleStage/routes/battleStageRoutes.ts:20-35` |  |
| 전투-스테이지(Battle-Stage) | service | clearStage() | `src/contexts/battleStage/application/battleStageService.ts:75-228` |  |
| 전투-스테이지(Battle-Stage) | other | simulateBattle()
라운드제 시뮬레이션 | `src/contexts/battleStage/domain/battleSimulator.ts:72` |  |
| 전투-스테이지(Battle-Stage) | other | computeCombatStats() | `src/contexts/battleStage/domain/combatStats.ts:24` |  |
| 전투-스테이지(Battle-Stage) | other | pickWeightedCardTemplate()
카드 드랍 | `src/contexts/battleStage/domain/cardDrop.ts:30` |  |

## 엣지

| from | to | label |
|---|---|---|
| createServer()
Express 조립(json 5mb) | battleStageRoutes
POST /battle-stage/:stageId/clear | mount |
| battleStageRoutes
POST /battle-stage/:stageId/clear | requireAuth
세션 쿠키 인증 | router.use |
| battleStageRoutes
POST /battle-stage/:stageId/clear | clearStage() | clearStage() |
| clearStage() | withOptimisticRetry()
낙관적 락 재시도 | 승리 시에만 저장 |
| clearStage() | masterDataCache
마스터데이터 싱글톤 캐시 | 스테이지/드랍 테이블 |
| clearStage() | computeCombatStats() | 스탯 계산 |
| clearStage() | simulateBattle()
라운드제 시뮬레이션 | 전투 판정 |
| clearStage() | pickWeightedCardTemplate()
카드 드랍 | 드랍 추첨 |
| clearStage() | writeAuditLog()
감사/통계 로그 | log_battle_stage / attempts_battle_stage |
| clearStage() | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | SQUAD_MAX_SIZE |
