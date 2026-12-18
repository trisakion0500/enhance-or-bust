# 07_BATTLE_MAILBOX_SCENARIO.md

전투(Battle-Stage) 클리어부터 우편(Mailbox) 발송·수령까지 이어지는 흐름과 멱등성 설계.

## 왜 보상을 즉시 지급하지 않고 우편을 경유하는가

스테이지 클리어 보상 중 EXP/`clearedStage`는 Player 애그리게잇에 **즉시** 반영하지만,
골드/강화석/드랍 카드는 **우편으로 발송**한다 — Battle-Stage도 Redis 락 + 낙관적 락
재시도 구조(`withOptimisticRetry`, `06_ENHANCEMENT_SYNTHESIS_SCENARIO.md`와 동일 패턴)를
쓰는데, 재시도 도중 같은 보상을 여러 번 지급하면 안 된다. EXP는 "우편으로 받는
경험치"가 게임 모델과 맞지 않아 예외로 즉시 지급한다.

중복 발송은 2단으로 막는다.

- **1차 — 호출 구조**: `sendMail()`은 player 저장이 성공한 뒤 `onSaved`에서 1회만
  호출한다(`optimisticPlayerWrite.ts`). 낙관적 락 재시도 중에는 insert 자체가 반복되지
  않는다. `sourceId`도 재시도 루프 밖에서 1회만 생성한다(`battleStageService.ts`).
- **2차 — 유니크 인덱스**: `(sourceType, sourceId)` unique 인덱스가 같은 `sourceId`로 다시
  보내는 경로(쿠폰 재처리 배치 등)의 중복을 E11000으로 차단한다.

## 흐름

```mermaid
sequenceDiagram
    participant C as Client
    participant B as battleStageRoutes
    participant O as withOptimisticRetry
    participant P as player
    participant M as player_mailbox
    participant A as attempts_battle_stage (로그 DB)

    C->>B: POST /battle-stage/:stageId/clear
    B->>O: 진입(Redis 락으로 감싸짐)
    Note over B,O: sourceId(UUID)를 재시도 루프 밖에서 한 번만 생성
    loop 낙관적 락 재시도
        O->>O: 라운드제 전투 시뮬레이션(서버가 직접 판정)
        alt 승리
            O->>P: EXP + clearedStage 즉시 반영 (conditional update)
        else 패배
            O->>O: 상태 변경 없음 — 저장 스킵(shouldSave=false)
        end
    end
    opt 승리 저장 성공(onSaved)
        O->>M: sendMail(sourceId) — 멱등
    end
    O->>A: 승패 무관 매 시도 기록(withOptimisticRetry 결과 이후, 별도 통계 컬렉션)
    O-->>C: 응답(won, rounds, rewardGold 등 — 재화/카드는 아직 지갑에 미반영)

    C->>M: GET /mailbox (수령 전 목록 확인)
    C->>M: POST /mailbox/:mailId/claim
    M->>P: 트랜잭션(player_mailbox 상태 변경 + Economy/Inventory 지급)
    alt 인벤토리 슬롯 초과(카드 첨부물 있음)
        M-->>C: 7004 INVENTORY_FULL — 우편 미수령 상태로 남음(all-or-nothing)
    else
        M-->>C: 지급 완료
    end
```

- **`attempts_battle_stage`**(로그 DB, 승패 무관 매 시도)와 **`log_battle_stage`**(승리
  시에만)는 별개 목적이라 둘 다 남는다 — `08_AUDIT_LOG_POLICY.md` 참고.
- 패배는 상태 변경이 없어 `writeAuditLog`도 호출되지 않는다(`shouldSave` 기준과 동일).

## 인벤토리 슬롯 상한과의 상호작용

- **SendMail 시점**: 상한과 무관하게 무조건 발송 — 아직 인벤토리를 건드리지 않아 체크할
  대상이 없다.
- **ClaimMail 시점**: 카드 첨부물이 있을 때만 `현재 인벤토리 수 + 첨부 카드 수 >
  INVENTORY_SLOT_CAP`을 검증한다. 초과 시 골드/강화석 등 동봉 보상도 함께 거부한다
  (all-or-nothing) — 유저가 슬롯을 비운 뒤 재수령하면 되지만, 우편 만료(7일) 안에
  비우지 못하면 카드를 잃을 수 있는 유일한 보상 종류다.

## 만료 우편 정리 배치와는 별개

위 흐름과 별개로, `MAILBOX_CLEANUP_CRON`(기본 매월 1일 00시)이 수령 여부와 무관하게
만료 후 `MAILBOX_CLEANUP_RETENTION_MONTHS`(기본 3개월) 지난 우편을 물리 삭제한다.
`system_batch_runs` 멱등 마커로 인스턴스 중복 실행을 막는다(`04_DATA_MODEL.md` 참고).
