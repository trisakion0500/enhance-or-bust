# 아키텍처 스냅샷 — enhance-or-bust-overview

- 기준 커밋: `e2677ff`
- 생성 시각: 2026-12-17T00:00:00+09:00
- 경계: 기능 컨텍스트, 공용/부트스트랩
- 노드 12개, 엣지 33개

![architecture](enhance-or-bust-overview.svg)

## 노드

| boundary | kind | label | evidence | 신뢰도 |
|---|---|---|---|---|
| 공용/부트스트랩 | context | 부트스트랩(프로세스/서버 조립/배치) | `docs/architecture/enhance-or-bust.json` |  |
| 공용/부트스트랩 | context | 공용 인프라(shared-kernel/infra/env) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 인증(Auth) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 플레이어(Player 애그리게잇) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 강화(Enhancement) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 합성(Synthesis) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 랜덤박스(RandomBox) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 전투-스테이지(Battle-Stage) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 우편(Mailbox) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 쿠폰(coupon_platform 연동) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | 출석부(Attendance) | `docs/architecture/enhance-or-bust.json` |  |
| 기능 컨텍스트 | context | GM 운영(gm_platform 연동) | `docs/architecture/enhance-or-bust.json` |  |

## 엣지

| from | to | label |
|---|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | 공용 인프라(shared-kernel/infra/env) | 11개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 플레이어(Player 애그리게잇) | 2개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 우편(Mailbox) | 3개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 쿠폰(coupon_platform 연동) | 3개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 출석부(Attendance) | 2개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 인증(Auth) | 1개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | GM 운영(gm_platform 연동) | 4개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 강화(Enhancement) | 1개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 합성(Synthesis) | 1개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 랜덤박스(RandomBox) | 1개 연결 |
| 부트스트랩(프로세스/서버 조립/배치) | 전투-스테이지(Battle-Stage) | 1개 연결 |
| 공용 인프라(shared-kernel/infra/env) | 인증(Auth) | 1개 연결 |
| 공용 인프라(shared-kernel/infra/env) | 플레이어(Player 애그리게잇) | 1개 연결 |
| 인증(Auth) | 공용 인프라(shared-kernel/infra/env) | 9개 연결 |
| 인증(Auth) | 플레이어(Player 애그리게잇) | 1개 연결 |
| 플레이어(Player 애그리게잇) | 공용 인프라(shared-kernel/infra/env) | 4개 연결 |
| 플레이어(Player 애그리게잇) | 출석부(Attendance) | 1개 연결 |
| 강화(Enhancement) | 공용 인프라(shared-kernel/infra/env) | 4개 연결 |
| 합성(Synthesis) | 공용 인프라(shared-kernel/infra/env) | 4개 연결 |
| 랜덤박스(RandomBox) | 공용 인프라(shared-kernel/infra/env) | 5개 연결 |
| 전투-스테이지(Battle-Stage) | 공용 인프라(shared-kernel/infra/env) | 5개 연결 |
| 전투-스테이지(Battle-Stage) | 우편(Mailbox) | 2개 연결 |
| 우편(Mailbox) | 공용 인프라(shared-kernel/infra/env) | 7개 연결 |
| 우편(Mailbox) | 랜덤박스(RandomBox) | 1개 연결 |
| 쿠폰(coupon_platform 연동) | 공용 인프라(shared-kernel/infra/env) | 6개 연결 |
| 쿠폰(coupon_platform 연동) | 우편(Mailbox) | 1개 연결 |
| 출석부(Attendance) | 공용 인프라(shared-kernel/infra/env) | 6개 연결 |
| 출석부(Attendance) | 우편(Mailbox) | 2개 연결 |
| 출석부(Attendance) | 플레이어(Player 애그리게잇) | 1개 연결 |
| GM 운영(gm_platform 연동) | 공용 인프라(shared-kernel/infra/env) | 8개 연결 |
| GM 운영(gm_platform 연동) | 플레이어(Player 애그리게잇) | 1개 연결 |
| GM 운영(gm_platform 연동) | 우편(Mailbox) | 1개 연결 |
| GM 운영(gm_platform 연동) | 출석부(Attendance) | 1개 연결 |
