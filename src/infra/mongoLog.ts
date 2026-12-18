import { MongoClient } from "mongodb";
import type { Db } from "mongodb";
import { config } from "../config/env.js";
import { COLLECTIONS } from "../shared-kernel/collectionNames.js";
import { guardTestRun } from "./e2eGuard.js";

guardTestRun(config);

/**
 * 게임 이벤트/감사 로그 전용 DB(`enhance_or_bust_log`) 클라이언트. 메인 앱 DB와 물리적으로 분리된 별도
 * 계정/커넥션을 쓴다 — 로그 기록 실패가 메인 트랜잭션에 영향을 주지 않게 하기 위함.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-09-20 trisakion 드라이버 기본 serverSelectionTimeoutMS(30초)를 12초로
 *   단축(mongo.ts와 동일 이유) — 이 클라이언트는 dbHealthGate 대상이 아니라 상태 추적은
 *   추가하지 않는다
 */
export const mongoLogClient = new MongoClient(config.mongoUri, {
  auth: { username: config.mongoAppUsernameLog, password: config.mongoAppPasswordLog },
  authSource: config.mongoAppDatabaseLog,
  // mongo.ts와 동일한 이유·동일 기준(12초)으로 줄인다.
  serverSelectionTimeoutMS: 12000,
});

/**
 * 로그 DB에 연결하고 DB 핸들을 반환한다.
 * @returns 연결된 `enhance_or_bust_log` DB 핸들
 * @author trisakion
 */
export async function connectMongoLog() {
  await mongoLogClient.connect();
  return mongoLogClient.db(config.mongoAppDatabaseLog);
}

/**
 * 로그 DB 컬렉션의 인덱스를 보장한다(`playerRepository.ensureIndexes()`와 동일 패턴, 서버
 * 기동 시 1회 호출). 감사 로그 컬렉션이 하나씩 추가될 때마다 여기에도 함께 추가한다 —
 * 감사 로그는 `log_`, 통계 전용 컬렉션은 `attempts_`/`stats_` 접두사로 구분한다(CLAUDE.md
 * "감사 로그 / DAU 정책" 절 참고).
 * @param logDb 연결된 로그 DB 핸들
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
export async function ensureLogIndexes(logDb: Db): Promise<void> {
  await logDb.collection(COLLECTIONS.LOG_AUTH).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_ENHANCEMENT).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_SYNTHESIS).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_BATTLE_STAGE).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  // 스테이지 승률/카드 조합 통계용(감사 로그 아님) — 승패 무관 매 시도 기록.
  await logDb.collection(COLLECTIONS.ATTEMPTS_BATTLE_STAGE).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_MAILBOX).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_COUPON).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_ATTENDANCE).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  await logDb.collection(COLLECTIONS.LOG_RANDOM_BOX).createIndex({ targetPlayerId: 1, occurredAt: -1 });
  // DAU 집계용 — 플레이어당 하루 1건만 남도록 강제(dailyActive.ts의 멱등 삽입이 기대는 제약).
  await logDb.collection(COLLECTIONS.STATS_DAILY_ACTIVE_PLAYERS).createIndex({ playerId: 1, date: 1 }, { unique: true });
}
