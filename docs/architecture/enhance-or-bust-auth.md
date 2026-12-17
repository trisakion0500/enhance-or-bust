# 아키텍처 스냅샷 — enhance-or-bust-auth

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 인증(Auth), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 16개, 엣지 21개

![architecture](enhance-or-bust-auth.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | Redis
redis.ts(isRedisHealthy/redisCall) | `src/infra/redis.ts:30-122` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requireAuth
세션 쿠키 인증 | `src/shared-kernel/sessionAuth.ts:18-27` |  |
| 공용 인프라(shared-kernel/infra/env) | service | writeAuditLog()
감사/통계 로그 | `src/shared-kernel/auditLog.ts:40-49` |  |
| 공용 인프라(shared-kernel/infra/env) | service | masterDataCache
마스터데이터 싱글톤 캐시 | `src/shared-kernel/masterData/masterDataCache.ts:40-387` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: GOOGLE_CLIENT_ID / _SECRET / _REDIRECT_URI / GOOGLE_AUTH_FLOW | `src/config/env.ts:21-27` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: FACEBOOK_APP_ID / _APP_SECRET / _REDIRECT_URI | `src/config/env.ts:28-31` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | `src/config/env.ts:32-40` |  |
| 인증(Auth) | route | authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | `src/contexts/auth/routes/authRoutes.ts:50-194` |  |
| 인증(Auth) | service | authService
loginOrRegister / completeRegistration | `src/contexts/auth/application/authService.ts:65-172` |  |
| 인증(Auth) | other | googleAuth.ts
verifyGoogleIdToken / googleAuthCodeProvider | `src/contexts/auth/infrastructure/googleAuth.ts:9-80` |  |
| 인증(Auth) | other | facebookAuth.ts
facebookAuthProvider | `src/contexts/auth/infrastructure/facebookAuth.ts:17-69` |  |
| 인증(Auth) | repository | sessionStore
1계정 1세션 | `src/contexts/auth/infrastructure/sessionStore.ts:18-57` |  |
| 인증(Auth) | repository | pendingRegistrationStore
가입 보류(10분 TTL) | `src/contexts/auth/infrastructure/pendingRegistrationStore.ts:29-57` |  |
| 인증(Auth) | external | Google OAuth
(google-auth-library) | `src/contexts/auth/infrastructure/googleAuth.ts:2-62` |  |
| 인증(Auth) | external | Facebook Graph API | `src/contexts/auth/infrastructure/facebookAuth.ts:45-50` |  |

## 엣지

| from | to | label |
|---|---|---|
| createServer()
Express 조립(json 5mb) | authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | mount |
| requireAuth
세션 쿠키 인증 | sessionStore
1계정 1세션 | resolveSession() |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | authService
loginOrRegister / completeRegistration | 로그인/가입 완료 |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | sessionStore
1계정 1세션 | deleteSession()(로그아웃) |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | pendingRegistrationStore
가입 보류(10분 TTL) | resolvePendingRegistration() |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | googleAuth.ts
verifyGoogleIdToken / googleAuthCodeProvider | authorization_code 레지스트리 |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | facebookAuth.ts
facebookAuthProvider | 레지스트리(항상 등록) |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | writeAuditLog()
감사/통계 로그 | log_auth logout |
| authRoutes
/auth/config, /auth/google, /auth/:provider/login|callback,
/auth/register/pending|complete, /auth/logout | env: GOOGLE_CLIENT_ID / _SECRET / _REDIRECT_URI / GOOGLE_AUTH_FLOW | GOOGLE_AUTH_FLOW 분기 |
| authService
loginOrRegister / completeRegistration | googleAuth.ts
verifyGoogleIdToken / googleAuthCodeProvider | verifyGoogleIdToken() |
| authService
loginOrRegister / completeRegistration | sessionStore
1계정 1세션 | createSession() |
| authService
loginOrRegister / completeRegistration | pendingRegistrationStore
가입 보류(10분 TTL) | 가입 보류 생성/조회/삭제 |
| authService
loginOrRegister / completeRegistration | masterDataCache
마스터데이터 싱글톤 캐시 | 시작 카드 원형(N) |
| authService
loginOrRegister / completeRegistration | writeAuditLog()
감사/통계 로그 | log_auth register/login |
| googleAuth.ts
verifyGoogleIdToken / googleAuthCodeProvider | Google OAuth
(google-auth-library) | verifyIdToken/getToken |
| googleAuth.ts
verifyGoogleIdToken / googleAuthCodeProvider | env: GOOGLE_CLIENT_ID / _SECRET / _REDIRECT_URI / GOOGLE_AUTH_FLOW | config |
| facebookAuth.ts
facebookAuthProvider | Facebook Graph API | code 교환 + /me |
| facebookAuth.ts
facebookAuthProvider | env: FACEBOOK_APP_ID / _APP_SECRET / _REDIRECT_URI | config |
| sessionStore
1계정 1세션 | Redis
redis.ts(isRedisHealthy/redisCall) | session:/playerSession: |
| sessionStore
1계정 1세션 | env: SESSION_TTL_SEC / INVENTORY_SLOT_CAP / SQUAD_MAX_SIZE | SESSION_TTL_SEC |
| pendingRegistrationStore
가입 보류(10분 TTL) | Redis
redis.ts(isRedisHealthy/redisCall) | 가입 보류 키 |
