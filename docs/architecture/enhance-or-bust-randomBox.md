# 아키텍처 스냅샷 — enhance-or-bust-randomBox

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 랜덤박스(RandomBox), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 9개, 엣지 8개

![architecture](enhance-or-bust-randomBox.svg)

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
| 랜덤박스(RandomBox) | route | randomBoxRoutes
POST /random-box/grade-rate/:boxId/draw
POST /random-box/custom/:boxId/draw | `src/contexts/randomBox/routes/randomBoxRoutes.ts:14-29` |  |
| 랜덤박스(RandomBox) | service | randomBoxService
draw*Box / resolveRandomBoxDraw | `src/contexts/randomBox/application/randomBoxService.ts:40-154` |  |
| 랜덤박스(RandomBox) | other | randomBoxDraw
pickGrade / pickUniform / pickCustom | `src/contexts/randomBox/domain/randomBoxDraw.ts:18` |  |

## 엣지

| from | to | label |
|---|---|---|
| createServer()
Express 조립(json 5mb) | randomBoxRoutes
POST /random-box/grade-rate/:boxId/draw
POST /random-box/custom/:boxId/draw | mount |
| randomBoxRoutes
POST /random-box/grade-rate/:boxId/draw
POST /random-box/custom/:boxId/draw | requireAuth
세션 쿠키 인증 | router.use |
| randomBoxRoutes
POST /random-box/grade-rate/:boxId/draw
POST /random-box/custom/:boxId/draw | randomBoxService
draw*Box / resolveRandomBoxDraw | drawGradeRateBox/drawCustomBox |
| randomBoxService
draw*Box / resolveRandomBoxDraw | withOptimisticRetry()
낙관적 락 재시도 | 다이아 차감+카드 지급 |
| randomBoxService
draw*Box / resolveRandomBoxDraw | masterDataCache
마스터데이터 싱글톤 캐시 | 상자 정의/확률/풀 |
| randomBoxService
draw*Box / resolveRandomBoxDraw | randomBoxDraw
pickGrade / pickUniform / pickCustom | 추첨 |
| randomBoxService
draw*Box / resolveRandomBoxDraw | writeAuditLog()
감사/통계 로그 | log_random_box |
| randomBoxService
draw*Box / resolveRandomBoxDraw | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | INVENTORY_SLOT_CAP(차감 전 검증) |
