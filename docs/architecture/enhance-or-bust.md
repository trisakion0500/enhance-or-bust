# 아키텍처 문서 — enhance-or-bust

기준 커밋 `e2677ff` 시점의 서버 구조 스냅샷. 하나의 큰 다이어그램 대신 개요 1개 +
컨텍스트별 상세 12개로 나눠져 있다(분할 기준은 `.claude/scripts/arch/split-by-context.mjs` 참고). 각 문서는 같은 이름의 `.svg`를 함께 갖는다.

## 개요

- [enhance-or-bust-overview.md](enhance-or-bust-overview.md) — 12개 컨텍스트를 박스 하나로 접고, 컨텍스트 간 연결만 집계해서 보여준다. 전체 그림이 필요할 때 여기부터 본다.

## 컨텍스트별 상세

| 컨텍스트 | 문서 |
|---|---|
| 부트스트랩(프로세스/서버 조립/배치) | [enhance-or-bust-bootstrap.md](enhance-or-bust-bootstrap.md) |
| 공용 인프라(shared-kernel/infra/env) | [enhance-or-bust-infra.md](enhance-or-bust-infra.md) |
| 인증(Auth) | [enhance-or-bust-auth.md](enhance-or-bust-auth.md) |
| 플레이어(Player 애그리게잇) | [enhance-or-bust-player.md](enhance-or-bust-player.md) |
| 강화(Enhancement) | [enhance-or-bust-enhancement.md](enhance-or-bust-enhancement.md) |
| 합성(Synthesis) | [enhance-or-bust-synthesis.md](enhance-or-bust-synthesis.md) |
| 랜덤박스(RandomBox) | [enhance-or-bust-randomBox.md](enhance-or-bust-randomBox.md) |
| 전투-스테이지(Battle-Stage) | [enhance-or-bust-battleStage.md](enhance-or-bust-battleStage.md) |
| 우편(Mailbox) | [enhance-or-bust-mailbox.md](enhance-or-bust-mailbox.md) |
| 쿠폰(coupon_platform 연동) | [enhance-or-bust-coupon.md](enhance-or-bust-coupon.md) |
| 출석부(Attendance) | [enhance-or-bust-attendance.md](enhance-or-bust-attendance.md) |
| GM 운영(gm_platform 연동) | [enhance-or-bust-gm.md](enhance-or-bust-gm.md) |

각 상세 문서는 그 컨텍스트 자신의 노드 + 공용 인프라로 나가는 호출만 담는다 — 다른 기능 컨텍스트로 넘어가는 호출은 개요 쪽에만 집계되어 있다.
