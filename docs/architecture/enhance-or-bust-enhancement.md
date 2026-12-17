# 아키텍처 스냅샷 — enhance-or-bust-enhancement

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 강화(Enhancement), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 7개, 엣지 6개

![architecture](enhance-or-bust-enhancement.svg)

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
| 강화(Enhancement) | route | enhancementRoutes
POST /enhancement/:cardId | `src/contexts/enhancement/routes/enhancementRoutes.ts:13-23` |  |
| 강화(Enhancement) | service | enhanceCard() | `src/contexts/enhancement/application/enhancementService.ts:39-97` |  |

## 엣지

| from | to | label |
|---|---|---|
| createServer()
Express 조립(json 5mb) | enhancementRoutes
POST /enhancement/:cardId | mount |
| enhancementRoutes
POST /enhancement/:cardId | requireAuth
세션 쿠키 인증 | router.use |
| enhancementRoutes
POST /enhancement/:cardId | enhanceCard() | enhanceCard() |
| enhanceCard() | withOptimisticRetry()
낙관적 락 재시도 | 재조회·재시도 |
| enhanceCard() | masterDataCache
마스터데이터 싱글톤 캐시 | 원형/등급/강화 규칙 |
| enhanceCard() | writeAuditLog()
감사/통계 로그 | log_enhancement |
