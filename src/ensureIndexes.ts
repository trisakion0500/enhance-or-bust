import type { Db } from "mongodb";
import { ensureAttendanceIndexes } from "./contexts/attendance/infrastructure/attendanceStore.js";
import { ensureCouponRedemptionIndexes } from "./contexts/coupon/infrastructure/couponRedemptionStore.js";
import { MongoMailboxRepository } from "./contexts/mailbox/infrastructure/mongoMailboxRepository.js";
import { MongoPlayerRepository } from "./contexts/player/infrastructure/mongoPlayerRepository.js";
import { ensureLogIndexes } from "./infra/mongoLog.js";
import { COLLECTIONS } from "./shared-kernel/collectionNames.js";

/**
 * 메인/로그 DB의 모든 인덱스를 보장한다. 서버 기동(`index.ts`)과 테스트 DB 준비
 * (`scripts/resetE2eDb.ts`)가 같이 쓴다 — 새 컬렉션의 인덱스는 여기에 추가해야 양쪽에 반영된다.
 * @param db 연결된 메인 DB 핸들
 * @param logDb 연결된 로그 DB 핸들
 * @author trisakion
 */
export async function ensureAllIndexes(db: Db, logDb: Db): Promise<void> {
  await ensureLogIndexes(logDb);
  await new MongoPlayerRepository(db).ensureIndexes();
  await new MongoMailboxRepository(db).ensureIndexes();
  await ensureCouponRedemptionIndexes(db);
  await ensureAttendanceIndexes(db);
  // 스테이지×카드 원형 전체 조합(수천 행)을 한 트랜잭션에서 자연키로 upsert한다. 인덱스가 없으면 행마다
  // 전체를 훑어 트랜잭션이 몇 초씩 길어진다.
  await db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).createIndex({ stageId: 1, templateId: 1 });
}
