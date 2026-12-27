# 07_BATTLE_MAILBOX_SCENARIO.md

전투(Battle-Stage) 클리어부터 우편(Mailbox) 발송·수령까지 이어지는 흐름과 원자성·멱등성 설계.

## 왜 보상을 즉시 지급하지 않고 우편을 경유하는가

스테이지 클리어 보상 중 EXP/`clearedStage`는 Player 애그리게잇에 **즉시** 반영하지만,
골드/강화석/드랍 카드는 **우편으로 발송**한다 — Battle-Stage도 Redis 락 + 낙관적 락
재시도 구조(`withOptimisticRetry`, `06_ENHANCEMENT_SYNTHESIS_SCENARIO.md`와 동일 패턴)를
쓰는데, 재시도 도중 같은 보상을 여러 번 지급하면 안 된다. EXP는 "우편으로 받는
경험치"가 게임 모델과 맞지 않아 예외로 즉시 지급한다.

## 클리어와 보상 우편을 함께 저장하는 방법

승리하면 player 저장과 우편 insert를 트랜잭션 하나로 묶는다(`battleStageService.ts`의
`saveWithRewardMail()`). 둘 다 저장되거나 둘 다 저장되지 않는다.

- **우편 insert 실패**: 클리어도 롤백되고 500으로 응답한다. `clearedStage`가 그대로라 다시
  도전하면 최초 클리어로 판정된다.
- **버전 충돌**: 그 사이 우편 수령 등으로 `version`이 바뀌었으면 롤백하고, 트랜잭션 밖에서
  재조회해 전투를 다시 계산한다(`optimisticPlayerWrite.ts`, 최대 5회).
- **콜백 재실행**: 쓰기 충돌 같은 일시적 오류면 드라이버가 콜백을 다시 실행한다. 그래서 콜백에는
  DB 쓰기만 두고, 전투 계산·난수·`sourceId`·우편 생성은 밖에서 끝낸다.
- **중복 키**: `insertMail()`이 false를 돌려주면 트랜잭션은 이미 중단된 상태라 예외를 던져
  롤백한다. `sourceId`가 요청마다 새 UUID라 정상 흐름에서는 일어나지 않는다.
- **감사 로그**: 롤백되지 않는 별도 DB라 커밋 후 `onSaved`에서 남긴다.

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
            rect rgba(128, 128, 128, 0.15)
                Note over O,M: 트랜잭션 — 하나라도 실패하면 모두 롤백
                O->>P: EXP + clearedStage 반영 (version 조건부 업데이트)
                O->>M: 보상 우편 insert(sourceId)
            end
        else 패배
            O->>O: 상태 변경 없음 — 저장 스킵(shouldSave=false)
        end
    end
    opt 승리 커밋 후(onSaved)
        O->>O: 감사 로그(log_mailbox send, log_battle_stage clear)
    end
    O->>A: 승패 무관 매 시도 기록(withOptimisticRetry 결과 이후, 별도 통계 컬렉션)
    O-->>C: 응답(won, rounds, rewardGold 등 — 재화/카드는 아직 지갑에 미반영)

    C->>M: GET /mailbox (수령 전 목록 확인)
    C->>M: POST /mailbox/:mailId/claim
    M->>P: 트랜잭션(player_mailbox 상태 변경 + Economy/Inventory 지급)
    alt 지급할 카드의 원형이 마스터 데이터에 없음
        M-->>C: 7006 UNKNOWN_CARD_TEMPLATE — 우편 미수령 상태로 남음(all-or-nothing)
    else 인벤토리 슬롯 초과(카드 첨부물 있음)
        M-->>C: 7004 INVENTORY_FULL — 우편 미수령 상태로 남음(all-or-nothing)
    else
        M-->>C: 지급 완료
    end
```

- **`attempts_battle_stage`**(로그 DB, 승패 무관 매 시도)와 **`log_battle_stage`**(승리
  시에만)는 별개 목적이라 둘 다 남는다 — `08_AUDIT_LOG_POLICY.md` 참고.
- 패배는 상태 변경이 없어 `writeAuditLog`도 호출되지 않는다(`shouldSave` 기준과 동일).

## 인벤토리 슬롯 상한과의 상호작용

- **발송 시점**: 상한과 무관하게 무조건 발송 — 아직 인벤토리를 건드리지 않아 체크할
  대상이 없다.
- **ClaimMail 시점**: 카드 첨부물이 있을 때만 `현재 인벤토리 수 + 첨부 카드 수 >
  INVENTORY_SLOT_CAP`을 검증한다. 초과 시 골드/강화석 등 동봉 보상도 함께 거부한다
  (all-or-nothing) — 유저가 슬롯을 비운 뒤 재수령하면 되지만, 우편 만료(7일) 안에
  비우지 못하면 카드를 잃을 수 있는 유일한 보상 종류다.

## 만료 우편 정리 배치와는 별개

위 흐름과 별개로, `MAILBOX_CLEANUP_CRON`(기본 매월 1일 00시)이 수령 여부와 무관하게
만료 후 `MAILBOX_CLEANUP_RETENTION_MONTHS`(기본 3개월) 지난 우편을 물리 삭제한다.
`system_batch_runs` 멱등 마커로 인스턴스 중복 실행을 막는다(`04_DATA_MODEL.md` 참고).
