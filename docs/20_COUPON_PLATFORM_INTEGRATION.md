# 20_COUPON_PLATFORM_INTEGRATION.md

또 다른 별도 포트폴리오 프로젝트인 [`coupon_platform`](https://github.com/trisakion0500/coupon_platform)과의
연동 — 플레이어가 게임 내에서 쿠폰 코드를 입력해 보상을 받는 기능(`src/contexts/coupon/`).
gm_platform 연동(`18_GM_PLATFORM_INTEGRATION.md`)과 방향이 반대다 — gm_platform은 그쪽이
이 서버를 호출하지만, coupon_platform은 이 서버가 그쪽을 호출하는(게임서버로서의) 연동이다.

## 작업 범위 원칙

**`coupon_platform`의 소스도 gm_platform과 동일한 원칙으로 절대 건드리지 않는다** —
그쪽 관리 콘솔 API를 호출해 데이터를 등록/조회하는 것만 허용되고, 파일 수정은 전부 이
레포(`enhanceOrBust`) 안에서만 이루어진다. 이 프로젝트용 프로젝트(company
`Developer Company`, `project_code=EOB`, `project_id=9`)도 coupon_platform 관리 콘솔
API(`POST /projects`, SUPER_ADMIN 계정)를 1회 호출해 등록했다.

## 인증 — HMAC 서명(발신 방향)

상세는 `09_AUTH_SECURITY.md`의 "coupon_platform 연동(발신 방향)" 절. gm_platform과
달리 API Key 단순 대조가 아니라 API Key + HMAC-SHA256 서명을 쓴다 — 재화(쿠폰 보상)가
걸린 API라 coupon_platform 쪽이 요구하는 보안 수준이 더 높기 때문이다.

## SDK 이식

coupon_platform이 입점사(게임서버)용으로 그대로 제공하는 SDK
(`test_game_server/src/sdk/CouponS2sClient.ts`, 그쪽 `docs/21_TEST_GAME_SERVER.md` 9장)를
가져와 `src/contexts/coupon/infrastructure/couponS2sClient.ts`에 두었다 — reserve/confirm
서명·호출 로직은 원본과 동일하고 JSDoc만 이 프로젝트 스타일로 정리했다. 원본에 있는
`getUnconfirmed()`(미확인 소모 건 조회)는 이 프로젝트가 쓰지 않아 뺐다(아래 "재처리
배치" 절 참고). coupon_platform 쪽 원본이 바뀌면 다시 복사해오는 방식이지, 이 사본을
coupon_platform 저장소에 역으로 반영하지 않는다.

## reward_data 스키마

캠페인 생성 시 coupon_platform 관리자가 입력하는 `reward_data`는 자유 형식 JSON이라
coupon_platform은 내용을 모른다 — 이 프로젝트가 스스로 스키마를 정했다: `gold`/
`enhancementStone`/`diamond`/`cardTemplateIds`. Mailbox의 `MailAttachments`와 필드명을
그대로 맞춰서(`couponService.ts`의 `toMailAttachments()`) 별도 변환 테이블 없이 옮긴다.
캠페인을 coupon_platform 콘솔에서 만들 때 이 필드명 그대로 `reward_data`를 입력해야
한다.

`cardTemplateIds`에는 이 서버의 카드 원형(`master_card_templates`)에 실제로 있는 ID만 적는다.
coupon_platform은 이 값을 검증하지 못한다. 없는 ID가 들어 있으면 쿠폰은 소모되고 우편도
발송되지만, 수령할 때 7006으로 거부되고 우편은 미수령으로 남는다(골드 등 다른 첨부물도 지급되지
않는다). 쿠폰을 쓰는 시점에 서버가 코드/플레이어/없는 ID를 에러 로그로 남기고, 감사 로그
`log_coupon`의 `changes.missingTemplateIds`에도 없는 ID를 기록한다. 문제 건은 로그 DB에서
`db.log_coupon.find({ "changes.missingTemplateIds": { $exists: true } })`로 찾는다.
플레이어를 알면 GM 조회 API(`POST /gm/get-coupon-logs`)로도 볼 수 있지만, 전체 플레이어 대상 검색은 로그 DB에서 해야 한다.

복구 방법:

- **삭제된 원형**: 같은 ID로 원형을 다시 등록한 뒤 플레이어가 우편을 수령한다.
- **ID 오타이거나 우편이 만료된 경우**: `POST /gm/grant-mail`(`17_GM_API.md`)로 올바른 카드를
  지급한다. 거부된 우편에 함께 들어 있던 재화도 받지 못한 상태이므로 같이 지급한다.
- **이 검증이 없을 때 수령해 `GET /player/me`가 이미 500이 된 계정**: 인벤토리에 있는 그 ID의
  원형을 다시 등록하면 풀린다.

## 사용 흐름과 지급 경로

`POST /coupon/redeem`(`19_COUPON_API.md`)이 `reserve()` → 우편(Mailbox) 발송 → `confirm()`
순으로 처리한다. 스테이지 클리어 보상과 동일하게 우편 경유로 지급해 인벤토리 슬롯 상한
검증 등을 다시 만들 필요가 없다. 우편의 `sourceType`/`sourceId`는 `"coupon"`/`reserve()`가
반환한 `coupon_code_usage_id`(coupon_platform 쪽에서 같은 소모 건에 항상 동일하게
반환되는 값)를 그대로 써서, 재시도로 인한 중복 지급을 막는다.

## `player_coupon` — 상태 추적과 크래시 복구

메인 게임 DB의 `player_coupon` 컬렉션(player/player_mailbox와 동일한 player_ 프리픽스가 붙은 런타임
쓰기 컬렉션, `couponRedemptionStore.ts`)에 `reserve()` 성공 응답을 받는 즉시 상태를
기록한다(`_id`는 `coupon_code_usage_id`, 필드: `reservedAt`/`mailGrantedAt`/`confirmedAt`).

이렇게 하는 이유: coupon_platform이 "사용됨"으로 확정한 순간과 이 서버가 실제로 보상을
지급하는 순간 사이에 서버가 죽는 극히 드문 크래시가 나도, 이 레코드가 남아있는 한 무엇이
빠졌는지 정확히 알 수 있다. 처음엔 이 레코드 없이 coupon_platform의 `getUnconfirmed()`
응답만으로 보정하려 했는데, 당시 그 응답엔 `coupon_code_usage_id`가 없어 원래 발송 때 쓴 우편
sourceId를 재구성할 방법이 없었다 — 크래시 케이스를 영영 놓칠 수 있는 구멍이 있었다.
지금은 이 컬렉션이 소스 오브 트루스라 해결됐고, coupon_platform의 `getUnconfirmed()` API
자체를 더 이상 호출하지 않는다.

부수 효과로 이 컬렉션이 곧 이 게임서버 자체의 독립적인 쿠폰 사용 집계가 된다 —
coupon_platform 관리 콘솔의 집계와 대조해 불일치를 찾는 운영 체크에도 쓸 수 있다.

## confirm 요청 형식 — `coupon_code_usage_id`를 항상 보낸다

```json
{ "game_user_id": "<playerId>", "coupon_code_usage_id": 9000 }
```

coupon_platform에서 `coupon_code_usage_id`는 선택 값이고, 생략하면 코드+유저로 찾은 1건만
확인 처리한다. 유저당 한도(`use_limit_per_user`)가 2 이상인 FIXED 코드는 같은 유저의 사용
기록이 여러 건이라, 생략하면 두 번째 사용부터 엉뚱한 기록이 확인되고 나머지는 미확인으로
남는다. 그래서 `CouponS2sClient.confirm()`은 이 값을 필수 인자로 받고, 즉시 재시도와 재처리
배치 모두 `player_coupon`의 `_id`를 넘긴다. 값이 코드/유저와 맞지 않으면 31006으로 거부된다.

`_id`는 문자열이지만 coupon_platform은 JSON 숫자만 받으므로(문자열이면 30002) `confirm()`이
보내기 직전에 숫자로 바꾼다. 양의 정수로 바꿀 수 없으면 요청을 보내지 않고 예외를 던진다 —
`NaN`은 JSON에서 `null`이 되어 "생략"으로 처리되므로, 막지 않으면 엉뚱한 기록이 조용히 확인될
수 있기 때문이다. 이 예외는 아래 confirm 실패와 똑같이 처리된다: 우편 지급에는 영향이 없고,
`confirmedAt: null`로 남아 에러 로그가 찍힌다. 다만 재시도로 풀리는 오류가 아니라서 배치가 돌
때마다 같은 로그가 반복되며, 사람이 데이터를 고쳐야 한다. `_id`는 `reserve()`가 준 숫자를
문자열로 바꾼 값이라 정상 흐름에서는 일어나지 않는다.

## confirm 실패 처리 — 즉시 재시도 + 매일 새벽 4시 재처리 배치

`confirm()`은 지급 결과 보고일 뿐이라 실패해도 이미 보낸 우편에는 영향이 없다.

1. `redeemCoupon()` 안에서 `confirmWithRetry()`가 짧은 백오프(1초→3초, 최초 포함 총
   3회)로 즉시 재시도한다 — 그마저 실패해도 요청 자체는 성공으로 끝난다.
2. `reconcileUnconfirmedCoupons()`가 `COUPON_RECONCILE_CRON`(기본 매일 새벽 4시) 주기로
   `player_coupon`에서 `confirmedAt: null`인 레코드를 조회해 처리한다 —
   `mailGrantedAt`이 비어있으면(크래시로 미지급) 먼저 `sendMail()`로 보정 지급하고 나서
   confirm을 보고한다.

confirm/sendMail 둘 다 멱등이라 — ClaimMail의 `$inc` 원자 증가와 같은 이유로 — 여러
인스턴스가 동시에 이 배치를 돌려도 `system_batch_runs` 같은 중복 실행 방지 락이
필요 없다.

## 에러 코드 대역

coupon_platform이 반환하는 result 코드(31005/33001/33002/33003 등)는 이 레포의 에러
코드 대역(11000번대, `COUPON_ERROR_MAP`)으로 옮겨서 응답한다 — gm_platform(10000번대)과
동일하게 새 연동마다 새 대역을 하나씩 쓴다. 전체 목록은 `19_COUPON_API.md`.
