# 아키텍처 스냅샷 — enhance-or-bust-attendance

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 출석부(Attendance), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 10개, 엣지 10개

![architecture](enhance-or-bust-attendance.svg)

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
| 공용 인프라(shared-kernel/infra/env) | service | writeAuditLog()
감사/통계 로그 | `src/shared-kernel/auditLog.ts:40-49` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | service | bumpMasterDataVersion() | `src/shared-kernel/masterData/masterDataVersion.ts:14-16` |  |
| 출석부(Attendance) | route | attendanceRoutes
GET /attendance
POST /attendance/:defId/catchup | `src/contexts/attendance/routes/attendanceRoutes.ts:21-40` |  |
| 출석부(Attendance) | service | attendanceService
processLoginAttendance / getAttendanceStatus / purchaseCatchup | `src/contexts/attendance/application/attendanceService.ts:263-467` |  |
| 출석부(Attendance) | repository | attendanceStore
player_attendance / master_attendance_* | `src/contexts/attendance/infrastructure/attendanceStore.ts:16-353` |  |

## 엣지

| from | to | label |
|---|---|---|
| index.ts
부팅·종료 시퀀스 | attendanceStore
player_attendance / master_attendance_* | ensureAttendanceIndexes() |
| createServer()
Express 조립(json 5mb) | attendanceRoutes
GET /attendance
POST /attendance/:defId/catchup | mount |
| attendanceRoutes
GET /attendance
POST /attendance/:defId/catchup | requireAuth
세션 쿠키 인증 | router.use |
| attendanceRoutes
GET /attendance
POST /attendance/:defId/catchup | attendanceService
processLoginAttendance / getAttendanceStatus / purchaseCatchup | 조회/캐치업 구매 |
| attendanceService
processLoginAttendance / getAttendanceStatus / purchaseCatchup | attendanceStore
player_attendance / master_attendance_* | 인스턴스 조회/갱신 |
| attendanceService
processLoginAttendance / getAttendanceStatus / purchaseCatchup | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | 캐치업 트랜잭션 |
| attendanceService
processLoginAttendance / getAttendanceStatus / purchaseCatchup | masterDataCache
마스터데이터 싱글톤 캐시 | 출석부 정의/보상 |
| attendanceService
processLoginAttendance / getAttendanceStatus / purchaseCatchup | writeAuditLog()
감사/통계 로그 | log_attendance / log_mailbox |
| attendanceStore
player_attendance / master_attendance_* | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | player_attendance / master_attendance_* |
| attendanceStore
player_attendance / master_attendance_* | bumpMasterDataVersion() | 버전 bump |
