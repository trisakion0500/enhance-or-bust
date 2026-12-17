# 아키텍처 스냅샷 — enhance-or-bust-synthesis

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 합성(Synthesis), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 7개, 엣지 6개

![architecture](enhance-or-bust-synthesis.svg)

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
| 합성(Synthesis) | route | synthesisRoutes
POST /synthesis/grade-upgrade
POST /synthesis/enhance-material | `src/contexts/synthesis/routes/synthesisRoutes.ts:16-39` |  |
| 합성(Synthesis) | service | synthesizeGradeUpgrade()
synthesizeEnhanceMaterial() | `src/contexts/synthesis/application/synthesisService.ts:43-168` |  |

## 엣지

| from | to | label |
|---|---|---|
| createServer()
Express 조립(json 5mb) | synthesisRoutes
POST /synthesis/grade-upgrade
POST /synthesis/enhance-material | mount |
| synthesisRoutes
POST /synthesis/grade-upgrade
POST /synthesis/enhance-material | requireAuth
세션 쿠키 인증 | router.use |
| synthesisRoutes
POST /synthesis/grade-upgrade
POST /synthesis/enhance-material | synthesizeGradeUpgrade()
synthesizeEnhanceMaterial() | 등급 승급/강화 재료 |
| synthesizeGradeUpgrade()
synthesizeEnhanceMaterial() | withOptimisticRetry()
낙관적 락 재시도 | 재조회·재시도 |
| synthesizeGradeUpgrade()
synthesizeEnhanceMaterial() | masterDataCache
마스터데이터 싱글톤 캐시 | 합성 규칙 |
| synthesizeGradeUpgrade()
synthesizeEnhanceMaterial() | writeAuditLog()
감사/통계 로그 | log_synthesis |
