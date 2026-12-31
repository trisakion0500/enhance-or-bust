/**
 * MongoDB 컬렉션명을 한 곳에서 관리한다 — 여러 파일에 문자열 리터럴로 흩어져 있으면
 * 오타가 나도 타입체커가 잡지 못하고(존재하지 않거나 엉뚱한 컬렉션을 조용히 바라보게 됨),
 * 컬렉션명을 바꿀 때도 놓치는 곳이 생긴다. Redis 키를 `redisKeys.ts` 빌더 함수 하나로
 * 모으는 것과 동일한 원칙(CLAUDE.md "Redis 용도" 절). 새 컬렉션이 추가되면 이 파일에
 * 먼저 추가하고 재사용한다.
 *
 * 그룹 구분은 CLAUDE.md "마스터 데이터 로딩/리로드 전략"의 프리픽스 원칙과 동일하다:
 * 런타임 쓰기 `player`/`player_*`(플레이어 데이터) / `master_`(컨텐츠) / `system_`(서버 내부
 * 운영 상태)은 메인 게임 DB(`enhance_or_bust`), `log_`/`stats_`/`attempts_`는 물리적으로
 * 분리된 로그 DB(`enhance_or_bust_log`)에 있다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-09-18 trisakion 런타임 쓰기 컬렉션에 player_ 프리픽스 부여(콘텐츠/플레이어/시스템 세 카테고리를 프리픽스만으로 구분한다는 설계 의도에 맞춤) — players→player, mailbox→player_mailbox, coupon_redemptions→player_coupon, attendance_instances→player_attendance
 */
export const COLLECTIONS = {
  // 메인 게임 DB — 런타임 쓰기 컬렉션(player 프리픽스)
  PLAYERS: "player",
  MAILBOX: "player_mailbox",
  COUPON_REDEMPTIONS: "player_coupon",
  // 유저별 출석부 발급 인스턴스(23_GAME_DESIGN_ATTENDANCE.md) — GENERAL 1개+EVENT N개를
  // 동시 보유해 Player 애그리게잇에 embedding하지 않고 Mailbox와 동일하게 별도 컬렉션.
  ATTENDANCE_INSTANCES: "player_attendance",

  // 메인 게임 DB — 마스터 데이터(컨텐츠) 컬렉션. 컨텐츠 단위 취급이 필요한 13개는
  // masterDataContent.ts의 MasterDataContent 타입/MASTER_DATA_CONTENTS 목록이 이 값을 그대로 가져다 쓴다.
  MASTER_DATA_META: "master_data_meta",
  MASTER_CARD_TEMPLATES: "master_card_templates",
  MASTER_GRADE_CONFIGS: "master_grade_configs",
  MASTER_ENHANCEMENT_RULES: "master_enhancement_rules",
  MASTER_SYNTHESIS_RULES: "master_synthesis_rules",
  MASTER_STAGE_CONFIGS: "master_stage_configs",
  MASTER_STAGE_CARD_DROPS: "master_stage_card_drops",
  // 출석부 정의/날짜별 보상/캐치업 가격(23_GAME_DESIGN_ATTENDANCE.md) — 시드 스크립트
  // 외에 gm_platform이 운영 중 실시간으로도 쓰기 때문에, 다른 master_* 컬렉션과 달리
  // DB 레벨 unique 인덱스를 둔다(attendanceStore.ts 참고). 콘텐츠 분류(프리픽스)와
  // 인덱스 전략(쓰기 패턴)은 별개 축이라 master_ 그룹에 속하는 것과 모순되지 않는다.
  MASTER_ATTENDANCE_DEFS: "master_attendance_defs",
  MASTER_ATTENDANCE_REWARDS: "master_attendance_rewards",
  MASTER_ATTENDANCE_CATCHUP_PRICES: "master_attendance_catchup_prices",

  // 랜덤박스(가챠) 마스터 데이터(GAME_DESIGN.md 7-1절) — gradeRate/custom 두 상자 종류를
  // def(상자 정의)+detail(등급별 확률 / 원형별 가중치) 페어 2세트로 분리한다. 하나의
  // box_type 판별 컬럼으로 합치지 않는 이유는 gm_platform 그리드/검증 규칙이 종류별로
  // 완전히 달라서다(각 도메인 타입 주석 참고).
  MASTER_RANDOM_BOX_GRADE_RATE_DEF: "master_random_box_grade_rate_def",
  MASTER_RANDOM_BOX_GRADE_RATE: "master_random_box_grade_rate",
  MASTER_RANDOM_BOX_CUSTOM_DEF: "master_random_box_custom_def",
  MASTER_RANDOM_BOX_CUSTOM_POOL: "master_random_box_custom_pool",

  // 메인 게임 DB — 서버 내부 운영 상태
  SYSTEM_BATCH_RUNS: "system_batch_runs",
  SYSTEM_CHANGE_STREAM_STATE: "system_change_stream_state",
  // 마스터 데이터 저장 트랜잭션을 한 줄로 세우는 문서 1개(masterDataVersion.ts)
  SYSTEM_MASTER_DATA_SAVE_LOCK: "system_master_data_save_lock",

  // 로그 DB — 감사 로그(컨텐츠별 분리, CLAUDE.md "감사 로그 / DAU 정책" 절)
  LOG_AUTH: "log_auth",
  LOG_ENHANCEMENT: "log_enhancement",
  LOG_SYNTHESIS: "log_synthesis",
  LOG_BATTLE_STAGE: "log_battle_stage",
  LOG_MAILBOX: "log_mailbox",
  LOG_COUPON: "log_coupon",
  LOG_ATTENDANCE: "log_attendance",
  LOG_RANDOM_BOX: "log_random_box",

  // 로그 DB — 통계 전용(감사 로그 아님)
  STATS_DAILY_ACTIVE_PLAYERS: "stats_daily_active_players",
  ATTEMPTS_BATTLE_STAGE: "attempts_battle_stage",
} as const;
