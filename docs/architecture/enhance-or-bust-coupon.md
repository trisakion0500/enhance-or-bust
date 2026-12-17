# 아키텍처 스냅샷 — enhance-or-bust-coupon

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 쿠폰(coupon_platform 연동), 부트스트랩(프로세스/서버 조립/배치), 공용 인프라(shared-kernel/infra/env)
- 노드 13개, 엣지 14개

![architecture](enhance-or-bust-coupon.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | index.ts
부팅·종료 시퀀스 | `src/index.ts:39-99` |  |
| 부트스트랩(프로세스/서버 조립/배치) | entrypoint | createServer()
Express 조립(json 5mb) | `src/server.ts:36-73` |  |
| 부트스트랩(프로세스/서버 조립/배치) | other | 크론: 쿠폰 confirm 재처리 | `src/index.ts:76-81` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | `src/infra/mongo.ts:14-59` |  |
| 공용 인프라(shared-kernel/infra/env) | infra | log4js 로거
(SIGHUP 재로드) | `src/infra/logger.ts:32-71` |  |
| 공용 인프라(shared-kernel/infra/env) | other | requireAuth
세션 쿠키 인증 | `src/shared-kernel/sessionAuth.ts:18-27` |  |
| 공용 인프라(shared-kernel/infra/env) | service | writeAuditLog()
감사/통계 로그 | `src/shared-kernel/auditLog.ts:40-49` |  |
| 공용 인프라(shared-kernel/infra/env) | env | env: COUPON_PLATFORM_BASE_URL / _API_KEY / _API_SECRET / COUPON_CONFIRM_RETRY_DELAYS_MS | `src/config/env.ts:43-52` |  |
| 쿠폰(coupon_platform 연동) | route | couponRoutes
POST /coupon/redeem | `src/contexts/coupon/routes/couponRoutes.ts:31-44` |  |
| 쿠폰(coupon_platform 연동) | service | couponService
redeemCoupon / reconcileUnconfirmedCoupons | `src/contexts/coupon/application/couponService.ts:104-195` |  |
| 쿠폰(coupon_platform 연동) | other | CouponS2sClient
reserve / confirm(HMAC 서명) | `src/contexts/coupon/infrastructure/couponS2sClient.ts:71-156` |  |
| 쿠폰(coupon_platform 연동) | repository | couponRedemptionStore
player_coupon | `src/contexts/coupon/infrastructure/couponRedemptionStore.ts:46-94` |  |
| 쿠폰(coupon_platform 연동) | external | coupon_platform
S2S /v1/coupons/{code}/reserve|confirm | `src/contexts/coupon/infrastructure/couponS2sClient.ts:83-143` |  |

## 엣지

| from | to | label |
|---|---|---|
| index.ts
부팅·종료 시퀀스 | couponRedemptionStore
player_coupon | ensureCouponRedemptionIndexes() |
| 크론: 쿠폰 confirm 재처리 | couponService
redeemCoupon / reconcileUnconfirmedCoupons | reconcileUnconfirmedCoupons() |
| createServer()
Express 조립(json 5mb) | couponRoutes
POST /coupon/redeem | mount |
| couponRoutes
POST /coupon/redeem | requireAuth
세션 쿠키 인증 | router.use |
| couponRoutes
POST /coupon/redeem | CouponS2sClient
reserve / confirm(HMAC 서명) | createCouponS2sClient() |
| couponRoutes
POST /coupon/redeem | couponService
redeemCoupon / reconcileUnconfirmedCoupons | redeemCoupon() |
| couponService
redeemCoupon / reconcileUnconfirmedCoupons | CouponS2sClient
reserve / confirm(HMAC 서명) | reserve()/confirm() |
| couponService
redeemCoupon / reconcileUnconfirmedCoupons | couponRedemptionStore
player_coupon | recordReserved/markMailGranted/markConfirmed |
| couponService
redeemCoupon / reconcileUnconfirmedCoupons | writeAuditLog()
감사/통계 로그 | log_coupon |
| couponService
redeemCoupon / reconcileUnconfirmedCoupons | log4js 로거
(SIGHUP 재로드) | confirm 실패/재처리 |
| couponService
redeemCoupon / reconcileUnconfirmedCoupons | env: COUPON_PLATFORM_BASE_URL / _API_KEY / _API_SECRET / COUPON_CONFIRM_RETRY_DELAYS_MS | confirm 재시도 간격 |
| CouponS2sClient
reserve / confirm(HMAC 서명) | coupon_platform
S2S /v1/coupons/{code}/reserve|confirm | fetch(HMAC-SHA256) |
| CouponS2sClient
reserve / confirm(HMAC 서명) | env: COUPON_PLATFORM_BASE_URL / _API_KEY / _API_SECRET / COUPON_CONFIRM_RETRY_DELAYS_MS | config |
| couponRedemptionStore
player_coupon | MongoDB 메인 DB
mongo.ts(isMongoHealthy) | player_coupon |
