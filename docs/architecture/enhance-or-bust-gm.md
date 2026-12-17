# 아키텍처 스냅샷 — enhance-or-bust-gm

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: GM 운영(gm_platform 연동), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 12개, 엣지 20개

![architecture](enhance-or-bust-gm.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | `src/infra/mongo.ts:14-59` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 로그 DB
mongoLog.ts | `src/infra/mongoLog.ts:15-53` |  |
| 공용 인프라(shared-kernel/infra/env) | other | gmApiKeyAuth
X-API-Key(키 미설정 시 401) | `src/shared-kernel/gmApiKeyAuth.ts:18-29` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | service | bumpMasterDataVersion() | `src/shared-kernel/masterData/masterDataVersion.ts:14-16` |  |
| GM 운영(gm_platform 연동) | external | gm_platform
(POST {api_base_url}{endpoint}) | `src/contexts/gm/routes/gmRoutes.ts:563-571` |  |
| GM 운영(gm_platform 연동) | route | GM 플레이어/지급
/gm/get-player, get-player-cards, grant-mail | `src/contexts/gm/routes/gmRoutes.ts:595-624` |  |
| GM 운영(gm_platform 연동) | route | GM 마스터데이터 조회/저장
/gm/get-*·save-* (카드·등급·강화·합성·스테이지·드랍·랜덤박스 4종) | `src/contexts/gm/routes/gmRoutes.ts:626-715` |  |
| GM 운영(gm_platform 연동) | route | GM 출석부
/gm/get-attendance-*, save-attendance-* | `src/contexts/gm/routes/gmRoutes.ts:717-745` |  |
| GM 운영(gm_platform 연동) | route | GM 감사 로그 조회 6종
/gm/get-*-logs | `src/contexts/gm/routes/gmRoutes.ts:747-776` |  |
| GM 운영(gm_platform 연동) | service | gmService
조회·검증·저장·지급·로그 조회 | `src/contexts/gm/application/gmService.ts:86-1161` |  |

## 엣지

| from | to | label |
|---|---|---|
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
| gm_platform
(POST {api_base_url}{endpoint}) | GM 플레이어/지급
/gm/get-player, get-player-cards, grant-mail | POST(X-API-Key) |
| gm_platform
(POST {api_base_url}{endpoint}) | GM 마스터데이터 조회/저장
/gm/get-*·save-* (카드·등급·강화·합성·스테이지·드랍·랜덤박스 4종) | POST(X-API-Key) |
| gm_platform
(POST {api_base_url}{endpoint}) | GM 출석부
/gm/get-attendance-*, save-attendance-* | POST(X-API-Key) |
| gm_platform
(POST {api_base_url}{endpoint}) | GM 감사 로그 조회 6종
/gm/get-*-logs | POST(X-API-Key) |
| GM 플레이어/지급
/gm/get-player, get-player-cards, grant-mail | gmApiKeyAuth
X-API-Key(키 미설정 시 401) | 라우트별 적용 |
| GM 마스터데이터 조회/저장
/gm/get-*·save-* (카드·등급·강화·합성·스테이지·드랍·랜덤박스 4종) | gmApiKeyAuth
X-API-Key(키 미설정 시 401) | 라우트별 적용 |
| GM 출석부
/gm/get-attendance-*, save-attendance-* | gmApiKeyAuth
X-API-Key(키 미설정 시 401) | 라우트별 적용 |
| GM 감사 로그 조회 6종
/gm/get-*-logs | gmApiKeyAuth
X-API-Key(키 미설정 시 401) | 라우트별 적용 |
| GM 플레이어/지급
/gm/get-player, get-player-cards, grant-mail | gmService
조회·검증·저장·지급·로그 조회 | 조회/grant-mail |
| GM 마스터데이터 조회/저장
/gm/get-*·save-* (카드·등급·강화·합성·스테이지·드랍·랜덤박스 4종) | gmService
조회·검증·저장·지급·로그 조회 | get-*/save-* |
| GM 출석부
/gm/get-attendance-*, save-attendance-* | gmService
조회·검증·저장·지급·로그 조회 | 출석부 조회/저장 |
| GM 감사 로그 조회 6종
/gm/get-*-logs | gmService
조회·검증·저장·지급·로그 조회 | 로그 조회 |
| gmService
조회·검증·저장·지급·로그 조회 | masterDataCache
마스터데이터 싱글톤 캐시 | 캐시 조회 |
| gmService
조회·검증·저장·지급·로그 조회 | bumpMasterDataVersion() | 저장 후 버전 bump |
| gmService
조회·검증·저장·지급·로그 조회 | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | master_* 저장/참조 검사 |
| gmService
조회·검증·저장·지급·로그 조회 | MongoDB 로그 DB
mongoLog.ts | 감사 로그 조회 |
