import { mongoLogClient } from "../infra/mongoLog.js";
import { config } from "../config/env.js";
import { logger } from "../infra/logger.js";

/** 감사 로그의 행위자 — 그 일을 일으킨 주체. 그 일이 일어난 플레이어(`targetPlayerId`)와는 별개다.
 * @author trisakion
 */
export interface Actor {
  actorType: "PLAYER" | "SYSTEM" | "GM";
  /** PLAYER면 playerId, SYSTEM이면 {@link SYSTEM_ACTORS}의 작업 이름, GM이면 운영자 ID */
  actorId: string;
}

/** 플레이어 요청 없이 서버가 스스로 하는 작업의 행위자. 새 배치/자동 처리가 생기면 여기에 추가한다.
 * @author trisakion
 */
export const SYSTEM_ACTORS = {
  COUPON_RECONCILE: { actorType: "SYSTEM", actorId: "coupon_reconcile" },
  MAILBOX_CLEANUP: { actorType: "SYSTEM", actorId: "mailbox_cleanup" },
  ATTENDANCE: { actorType: "SYSTEM", actorId: "attendance" },
} as const satisfies Record<string, Actor>;

/** GM 요청에 운영자 ID 헤더가 없을 때 쓰는 actorId.
 * @author trisakion
 */
export const GM_UNKNOWN_ACTOR_ID = "GM_UNKNOWN";

/**
 * @param playerId 직접 행동한 플레이어
 * @returns 플레이어 본인 행위자
 * @author trisakion
 */
export function playerActor(playerId: string): Actor {
  return { actorType: "PLAYER", actorId: playerId };
}

/** 감사 로그 한 건 — 언제(occurredAt)/누가(actor)/누구에게(targetPlayerId)/무엇을(action)/어떤 내용이 바뀌었는지(changes). */
interface AuditLogEntry extends Actor {
  /** 그 일이 일어난 플레이어(우편이면 수신자). 특정 플레이어와 무관하면 null — 로그 조회 기준이다 */
  targetPlayerId: string | null;
  /** 컬렉션 안에서의 세부 동작 이름(예: "attempt", "login") */
  action: string;
  /** 추가/수정/삭제된 내용 — 액션마다 형식이 달라 자유 형식으로 둔다 */
  changes: Record<string, unknown>;
}

/**
 * 감사 로그를 물리적으로 분리된 로그 DB(`enhance_or_bust_log`)의 컨텐츠(도메인)별 컬렉션에
 * 남긴다(CLAUDE.md "감사 로그 / DAU 정책" 절 — 컬렉션은 log_auth/log_enhancement/
 * log_synthesis/log_battle_stage/log_mailbox로 분리, 마스터데이터 로딩 전략의 "컨텐츠별
 * 별도 컬렉션" 원칙과 동일). 메인 쓰기가 성공한 뒤에만 호출해야 하며, 이 함수 자체의 실패는
 * 메인 흐름에 영향을 주지 않도록 여기서 끝까지 삼킨다(개발 컨벤션 7장 — 로그 DB는 메인
 * 트랜잭션과 절대 묶이지 않고, 로그 실패가 핵심 기능을 막으면 안 됨).
 * @param collection 남길 도메인별 로그 컬렉션 이름
 * @param entry 남길 감사 로그 내용
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-12-18 trisakion 행위자(actorType/actorId)와 대상 플레이어(targetPlayerId) 분리
 */
export async function writeAuditLog(collection: string, entry: AuditLogEntry): Promise<void> {
  try {
    await mongoLogClient
      .db(config.mongoAppDatabaseLog)
      .collection(collection)
      .insertOne({ ...entry, occurredAt: new Date() });
  } catch (err) {
    logger.error(`감사 로그 기록 실패: ${collection}.${entry.action}`, err);
  }
}
