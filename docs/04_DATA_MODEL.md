# 04_DATA_MODEL.md

MongoDB 컬렉션 구조와 원자성 경계. 상세 원칙(왜 이렇게 나눴는지)은 루트 `CLAUDE.md`의
"MongoDB 데이터 모델링 / 원자성 전략" 절이 원본이다 — 이 문서는 그 결과물인 실제 컬렉션
목록과 관계를 한눈에 보기 위한 다이어그램이다.

## DB 물리 분리

앱 DB(`enhance_or_bust`)와 로그 DB(`enhance_or_bust_log`)는 별도 MongoDB 데이터베이스다
(같은 replica set 안이지만 물리적으로 분리된 논리 DB — 트랜잭션으로 묶이지 않는다).

```mermaid
graph TB
    subgraph "enhance_or_bust (앱 DB)"
        players["player\n(Player 애그리게잇, 낙관적 락)"]
        mailbox["player_mailbox"]
        couponRedemptions["player_coupon"]
        attendance["player_attendance"]
        masterData["master_card_templates\nmaster_grade_configs\nmaster_enhancement_rules\nmaster_synthesis_rules\nmaster_stage_configs\nmaster_stage_card_drops"]
        masterAttendance["master_attendance_defs\nmaster_attendance_rewards\nmaster_attendance_catchup_prices"]
        masterRandomBox["master_random_box_grade_rate_def\nmaster_random_box_grade_rate\nmaster_random_box_custom_def\nmaster_random_box_custom_pool"]
        masterMeta["master_data_meta"]
        systemState["system_change_stream_state\nsystem_batch_runs"]
    end
    subgraph "enhance_or_bust_log (로그 DB)"
        logAuth["log_auth"]
        logEnh["log_enhancement"]
        logSyn["log_synthesis"]
        logBattle["log_battle_stage"]
        logMail["log_mailbox"]
        logCoupon["log_coupon"]
        logAttendance["log_attendance"]
        logRandomBox["log_random_box"]
        stats["stats_daily_active_players"]
        attempts["attempts_battle_stage"]
    end

    players -. "ClaimMail 트랜잭션" .- mailbox
    players -. "전투 승리 트랜잭션 (저장 + 보상 우편)" .- mailbox
    couponRedemptions -. "reserve 성공 직후 상태 기록 → sendMail(sourceId=usageId)" .- mailbox
    players -. "GET /player/me 로그인 처리(processLoginAttendance)" .- attendance
    attendance -. "sendMail(sourceType=attendance/attendance_event)" .- mailbox
    masterData -. "버전 비교" .- masterMeta
    masterAttendance -. "버전 비교" .- masterMeta
    masterRandomBox -. "버전 비교" .- masterMeta
```

메인 트랜잭션(player/player_mailbox)은 로그 DB 쓰기 실패와 절대 묶이지 않는다 — 로그 기록은
try/catch로 감싸 실패를 삼키고 log4js에만 남긴다.

## player 컬렉션 (Player 애그리게잇, 단일 문서 + 낙관적 락)

```
player/{playerId}
├─ platformType, platformUserId   (복합 unique 인덱스)
├─ name, email, picture
├─ version                         (낙관적 락 카운터)
├─ economy: { gold, enhancementStone, diamond }
├─ clearedStage
├─ createdAt, lastLoginAt          (출석부 발동 타입 판정용)
└─ inventory: [
     { cardId, templateId, level, exp, enhancementLevel }, ...
   ]
```

- 강화/합성은 `inventory` 배열의 `$pull`/`$push` + `economy` 필드를 **한 번의 조건부
  업데이트**(`version` 일치 조건)로 같이 바꾼다 — Inventory/Progression/Economy가 이미
  하나의 애그리게잇인 이유.
- `Battle-Stage`는 `clearedStage` 필드만 이 문서에 저장한다. 전투 판정 자체(카드 스탯
  합산 vs 몬스터)는 저장 없는 순수 계산.

## player_mailbox 컬렉션 (별도 컬렉션)

```
player_mailbox/{mailId}
├─ playerId
├─ title, attachments: { gold?, enhancementStone?, diamond?, cardTemplateIds?, randomBoxes? }
├─ sourceType, sourceId            (복합 unique 인덱스 — 멱등 발송)
├─ createdAt, expiresAt, claimedAt, deletedAt
```

- **발송 — 전투 승리 보상**: player 저장(`clearedStage`/EXP) + player_mailbox insert를
  멀티도큐먼트 **트랜잭션**으로 묶는다. 우편을 못 넣으면 클리어도 롤백된다. player 저장은
  여기서도 `version` 조건부 업데이트이며, 충돌하면 트랜잭션 밖에서 재조회 후 재시도한다.
- **발송 — 그 외(`sendMail()`: 출석 자동 지급·쿠폰·GM 지급)**: player를 함께 바꾸지 않으므로
  트랜잭션 없이 insert 한 번으로 끝난다. 같은 `sourceId`로 다시 보내는 경로(쿠폰 재처리 배치
  등)의 중복은 `(sourceType, sourceId)` unique 인덱스가 E11000으로 차단한다.
- **수령(ClaimMail)**: player_mailbox 상태 변경 + player 지급을 멀티도큐먼트 **트랜잭션**으로
  묶는다. player에는 `version`을 비교하지 않고 `$inc`/`$push`만 하되 `version`도 1 올려, 동시에
  진행 중인 전투·강화 저장이 충돌을 알아채고 재조회하게 한다.
- 세 컬렉션을 묶는 출석 캐치업 구매는 아래 player_attendance 절 참고.
- **삭제**는 `deletedAt` 플래그만(하드 삭제 아님), 만료 정리 배치만 실제 물리 삭제.

## player_coupon 컬렉션 (별도 컬렉션)

```
player_coupon/{usageId}    (_id = coupon_platform의 coupon_code_usage_id)
├─ playerId, code, attachments
├─ reservedAt
├─ mailGrantedAt                  (null이면 아직 우편 미발송)
└─ confirmedAt                    (null이면 아직 confirm 미보고)
```

- coupon_platform `reserve()` 성공 직후 가장 먼저 이 레코드부터 남긴다 — 이후 우편 발송/
  confirm 보고 중 어느 단계에서 죽어도 재처리 배치가 `mailGrantedAt`/`confirmedAt`만 보고
  정확히 이어서 처리할 수 있다. 우편의 `sourceId`로 `_id`(usageId)를 그대로 써서 SendMail의
  멱등 발송과 사슬로 엮인다. 상세는 `20_COUPON_PLATFORM_INTEGRATION.md` 참고.

## player_attendance 컬렉션 (별도 컬렉션)

```
player_attendance/{instanceId}
├─ playerId, defId                 (복합 unique 인덱스 — (playerId, defId)당 문서 1개만 유지)
├─ type                            (GENERAL | EVENT)
├─ snapshot: { name, durationDays, catchupMaxCount, rewards[], catchupPrices[] }   (발급 시점 스냅샷)
├─ rotationCount                   (로테이션마다 +1, 최초 발급 1)
├─ catchupPurchaseCount
├─ startDate, endDate              (로컬 YYYY-MM-DD)
├─ attendedDays: number[]          ($addToSet으로만 추가)
└─ status                          (ACTIVE | COMPLETED)
```

- 로테이션(GENERAL 재발급, `maxRotationCount` 이내)마다 새 문서를 쌓지 않고 **같은 문서를
  in-place로 리셋**해 재사용한다 — 컬렉션이 무한히 커지는 것을 막기 위한 설계. 리셋 직전
  옛 사이클의 최종 상태는 `log_attendance`의 `action:"reset"`에 남는다.
- 보상 지급(`GET /player/me` 로그인 처리 중 자동 지급, 또는 캐치업 구매)은 player_mailbox로
  발송한다 — SendMail 멱등키(`sourceType: "attendance"|"attendance_event"`, `sourceId:
  "{playerId}_{defId}_{rotationCount}_{day}"`)로 중복 지급을 막는다. 캐치업 구매만 player(골드 차감)+
  player_mailbox(보상)+player_attendance(출석 처리) 3개 컬렉션을 세션 트랜잭션으로 묶는다.
- 상세는 `23_GAME_DESIGN_ATTENDANCE.md`.

## 마스터 데이터 (콘텐츠, `master_` 프리픽스)

`master_card_templates`/`master_grade_configs`/`master_enhancement_rules`/
`master_synthesis_rules`/`master_stage_configs`/`master_stage_card_drops`/
`master_attendance_defs`/`master_attendance_rewards`/`master_attendance_catchup_prices`/
`master_random_box_grade_rate_def`/`master_random_box_grade_rate`/
`master_random_box_custom_def`/`master_random_box_custom_pool` —
컨텐츠별 별도 컬렉션. 버전은 문서마다 두지 않고 컨텐츠 단위로 `master_data_meta`
(`{content, version}` 1문서씩)에서만 관리한다. 서버는 전체를 메모리 싱글톤 캐시로
로드하고, Change Stream(주 채널) + 주기적 폴링(fallback)으로 리로드한다. 리로드는 13종을 같은
시점으로 읽어 검사한 뒤 한 번에 교체하고, 저장은 행/삭제/버전 증가를 트랜잭션 하나로 묶는다. 13종 모두
`npm run seed`(`seedMasterData.ts`) 외에 gm_platform 저장 API로도 쓰인다(`17_GM_API.md`).

## 시스템 상태 (`system_` 프리픽스, 콘텐츠도 플레이어 데이터도 아님)

- `system_change_stream_state` — 마스터 데이터 워처의 resume token(단일 문서)
- `system_batch_runs` — 배치 중복 실행 방지 마커(`{jobName}:{period}`를 `_id`로 유니크
  삽입)
- `system_master_data_save_lock` — 마스터 데이터 저장 트랜잭션을 한 줄로 세우는 문서 1개

## 로그 DB (`enhance_or_bust_log`)

- **감사 로그**(상태 변경 액션 추적): `log_auth`/`log_enhancement`/`log_synthesis`/
  `log_battle_stage`/`log_mailbox`/`log_coupon`/`log_attendance`/`log_random_box` — 공통 스키마
  `{actorType, actorId, targetPlayerId, action, changes, occurredAt}`. 상세 정책은 `08_AUDIT_LOG_POLICY.md`.
- **DAU**: `stats_daily_active_players` — `(playerId, date)` unique, 감사 로그와 무관한
  별도 집계.
- **전투 통계**: `attempts_battle_stage` — 승패 무관 매 시도 기록(승률/카드 조합 분석용,
  `log_battle_stage`는 승리 시에만 기록되어 목적이 다름).

로그 테이블엔 FK를 걸지 않는다(물리적으로 분리된 DB라 애초에 걸 수 없음).
