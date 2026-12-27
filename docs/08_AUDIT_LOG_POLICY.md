# 08_AUDIT_LOG_POLICY.md

감사 로그(audit log) / DAU / 전투 통계 정책. log4js 애플리케이션 로그(요청/응답 페어링,
운영 디버깅용)와는 목적이 다른, 게임 이벤트 감사/통계 전용 기록이다.

## 목적과 저장 위치

상태를 바꾸는 모든 액션에 대해 "언제/누가/어떤 액션/어떤 내용이 추가·수정·삭제됐는지"를
남긴다. 로그 DB(`enhance_or_bust_log`, 앱 DB와 물리 분리 — `04_DATA_MODEL.md`)에
컨텐츠(도메인)별 컬렉션을 분리해서 둔다: `log_auth`/`log_enhancement`/`log_synthesis`/
`log_battle_stage`/`log_mailbox`/`log_coupon`/`log_attendance`/`log_random_box`.

## 공통 스키마

```
{ actorType, actorId, targetPlayerId, action, changes, occurredAt }
```

- `actorType`/`actorId`: 그 일을 일으킨 **행위자**. 값은 `shared-kernel/auditLog.ts`의
  `playerActor()`/`SYSTEM_ACTORS`로만 만든다.

  | actorType | actorId | 언제 |
  |---|---|---|
  | `PLAYER` | playerId | 플레이어가 직접 한 일(스테이지 클리어 보상·쿠폰 입력·캐치업 구매로 나간 우편 포함) |
  | `SYSTEM` | `attendance` | 로그인 때 자동 처리되는 출석(발급/리셋/지급과 그 우편) |
  | `SYSTEM` | `coupon_reconcile` | 새벽 쿠폰 재처리 배치의 보정 지급(쿠폰 로그와 그 우편) |
  | `SYSTEM` | `mailbox_cleanup` | 만료 우편 정리 배치 |
  | `GM` | `X-GM-Operator-Id` 헤더 값, 없으면 `GM_UNKNOWN` | GM 지급 우편 |

- `targetPlayerId`: 그 일이 **일어난 플레이어**(우편이면 수신자). 특정 플레이어와 무관한 로그는
  `null`. 플레이어별 로그 조회와 인덱스는 행위자가 아니라 이 값을 기준으로 한다 — 시스템이나
  GM이 그 플레이어에게 한 일도 함께 나와야 하기 때문이다.
- `sendMail()`은 행위자에 기본값이 없다 — 수신자가 곧 행위자라고 가정하면 배치/GM 발송이
  플레이어 본인 행위로 남으므로 호출부가 반드시 밝힌다.
- `changes`: 액션마다 내용이 달라 자유 형식 객체.

## 쓰기 시점과 실패 격리

메인 쓰기(player/player_mailbox)가 성공한 **뒤에만** 호출한다. 이 로그 기록 자체가 실패해도
메인 흐름을 실패시키지 않고 try/catch로 삼키며 실패만 log4js에 남긴다 — 로그 DB는
메인 트랜잭션과 절대 묶이지 않는다(로그 실패가 핵심 기능을 막으면 안 된다는 원칙).

## 상태 변경이 없는 시도는 기록하지 않는다

예를 들어 전투 패배는 감사 로그(`log_*`)엔 안 남는다 — `withOptimisticRetry`의
`shouldSave`가 저장 자체를 스킵하는 경우와 동일 기준이다. **단, 이 기준은 "상태를 바꾼
행위의 감사 추적"이라는 감사 로그 목적에만 해당하고, 통계 목적 컬렉션(DAU/전투 시도)에는
적용되지 않는다.**

## DAU / 전투 통계는 감사 로그와 별개 컬렉션

- **`stats_daily_active_players`**: "무엇이 바뀌었는지"가 아니라 "오늘 활동했는지"만
  필요해 목적이 다르다. `(playerId, date)` unique 인덱스로 `requireAuth`(인증이 필요한
  모든 라우트의 공용 진입점)에서 매 요청마다 호출하지만, 인덱스 덕분에 실제로는
  플레이어당 하루 1건만 남는다(중복 키 에러 11000은 조용히 무시 — SendMail과 동일한
  멱등 삽입 패턴).
- **`attempts_battle_stage`**: 스테이지별 승률/카드 조합 통계는 승리(감사 로그 대상)뿐
  아니라 패배까지 포함해야 계산 가능해, `log_battle_stage`(승리 시에만)와는 목적이
  다르다. `clearStage()`가 `withOptimisticRetry` 밖에서(승패 무관, 매 호출 1건) 직접
  기록하며, 출전 스쿼드의 카드 원형 ID(`squadTemplateIds`)까지 남긴다.

## 대상 액션 목록

"상태"가 `구현됨`인 것만 실제로 `writeAuditLog()` 호출이 코드에 있다.

| 컬렉션 | action | changes | 상태 |
|---|---|---|---|
| `log_auth` | `register` | platformType, starterCardTemplateId, initialGold, name(입력한 닉네임) | 구현됨 |
| `log_auth` | `login` | platformType | 구현됨 |
| `log_auth` | `logout` | (없음 — 세션 종료만) | 구현됨 |
| `log_enhancement` | `attempt` | cardId, success, destroyed, enhancementLevel(결과) | 구현됨 |
| `log_synthesis` | `gradeUpgrade` | materialCardIds, success, resultCardId?, resultTemplateId? | 구현됨 |
| `log_synthesis` | `enhanceMaterial` | targetCardId, materialCardIds, enhancementLevel(결과) | 구현됨 |
| `log_battle_stage` | `clear` | stageId, clearedStage(결과), rewardGold, rewardEnhancementStone, rewardCardTemplateId, mailSourceId — 승리 시에만 | 구현됨 |
| `log_mailbox` | `send` | mailId, title, attachments, sourceType, sourceId, GM 지급만 reason(지급 사유)/approverId?/executionId? — 멱등 스킵(재발송 아님)은 기록 안 함. 캐치업 구매로 발송된 건은 mailId 없이 기록됨 | 구현됨 |
| `log_mailbox` | `claim` | mailId, attachments(지급된 첨부) | 구현됨 |
| `log_mailbox` | `delete` | mailId | 구현됨 |
| `log_mailbox` | `cleanupBatch` | cutoff, deletedCount — 배치 요약 1건, targetPlayerId는 null(0건이면 로그도 생략) | 구현됨 |
| `log_mailbox` | `cleanup` | mailIds(삭제된 우편 ID 목록) — 우편이 삭제된 플레이어마다 1건, targetPlayerId는 그 수신자 | 구현됨 |
| `log_coupon` | `redeem` | code, usageId, attachments(지급된 첨부), missingTemplateIds?(보상에 든 카드 중 마스터 데이터에 없는 원형 ID — 있을 때만 기록, 이 우편은 수령 시 7006으로 거부된다) — 정상 플로우와 재처리 배치의 크래시 보정 지급 둘 다 이 액션으로 기록 | 구현됨 |
| `log_attendance` | `attend` | defId, type, day, attachments(지급된 첨부) — 로그인 시 자동 지급, 멱등 스킵은 기록 안 함 | 구현됨 |
| `log_attendance` | `catchup_purchase` | defId, type, day, price, attachments(지급된 첨부) | 구현됨 |
| `log_attendance` | `issue` | defId, type, startDate, endDate(최초 발급 1회만) | 구현됨 |
| `log_attendance` | `reset` | defId, type, rotationCount, startDate, endDate, attendedDays, catchupPurchaseCount(로테이션 시 문서를 in-place로 리셋하기 직전, 덮어써지는 옛 사이클의 최종 상태) | 구현됨 |
| `log_random_box` | `draw` | boxType, boxId, resultCardId, resultTemplateId — 다이아 직접 뽑기만. 우편 경유 개봉은 `log_mailbox`의 `claim`에 실제 결과가 남는다 | 구현됨 |
| `stats_daily_active_players` | (감사 로그 아님, DAU 전용) | {playerId, date} 유니크 인덱스, 하루 1건 | 구현됨 |
| `attempts_battle_stage` | `attempt` | (감사 로그 아님, 통계 전용) stageId, squadCardIds, squadTemplateIds, won, clearedStage | 구현됨 |

## gm_platform에서의 조회

playerId별로 위 감사 로그 컬렉션(`log_auth`/`log_enhancement`/`log_synthesis`/
`log_battle_stage`/`log_mailbox`/`log_attendance`)을 각각 조회하는 API가 있다 —
`18_GM_PLATFORM_INTEGRATION.md`와 `17_GM_API.md` 참고. `log_coupon`/`log_random_box` 조회
API는 아직 없다.
