import { randomUUID } from "node:crypto";
import type { ClientSession, Db, MongoServerError } from "mongodb";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";
import { bumpMasterDataVersion } from "../../../shared-kernel/masterData/masterDataVersion.js";
import type { AttendanceBookDef } from "../domain/attendanceBookDef.js";
import type { AttendanceCatchupPrice } from "../domain/attendanceCatchupPrice.js";
import type { AttendanceInstance } from "../domain/attendanceInstance.js";
import type { AttendanceReward } from "../domain/attendanceReward.js";

/**
 * 출석보상 컬렉션 4종의 인덱스를 보장한다(서버 기동 시 1회 호출,
 * `mongoMailboxRepository.ensureIndexes()`와 동일 패턴).
 * @param db 메인 앱 DB 핸들
 * @author trisakion
 */
export async function ensureAttendanceIndexes(db: Db): Promise<void> {
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_DEFS).createIndex({ defId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_DEFS).createIndex({ type: 1, enrollableStart: 1, enrollableEnd: 1 });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).createIndex({ defId: 1, day: 1 });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).createIndex({ defId: 1, purchaseIndex: 1 }, { unique: true });
  // (playerId, defId)당 문서를 정확히 1개만 허용하는 완전 unique 인덱스 — 로테이션마다
  // 새 문서를 쌓지 않고 기존 문서를 in-place로 리셋해 재사용하기 때문에(컬렉션이 무한히
  // 커지는 것을 막기 위한 설계, `upsertInstanceForCycle()` 참고) partial 조건이 필요 없다.
  // 동시 로그인 레이스로 같은 순간에 최초 발급이 두 번 시도되는 경우도 이 인덱스 하나로 막힌다.
  await db.collection(COLLECTIONS.ATTENDANCE_INSTANCES).createIndex({ playerId: 1, defId: 1 }, { unique: true });
  await db.collection(COLLECTIONS.ATTENDANCE_INSTANCES).createIndex({ playerId: 1, type: 1, status: 1 });
}

// ── 출석부 정의 / 날짜별 보상 / 캐치업 가격 (마스터 데이터 — 조회는 masterDataCache 경유) ──
//
// 이 세 컬렉션은 gm_platform이 실시간으로 쓰도록 설계된 컬렉션이라(비즈니스 키/내부 PK
// 분리, DEF_OVERLAP/DEF_DUPLICATE/DEF_LOCKED/DEF_MISMATCH 에러코드 예약 등)
// 여기 쓰기 함수만 두고 시드 스크립트(seedMasterData.ts)도 같은 함수를 재사용한다.
// 2026-09-20까지는 실제 gm_platform 쓰기 라우트(POST /gm/save-attendance-def)가 없어
// 시드 스크립트만 이 함수들을 호출했으나, 이제 gmService.ts의 saveAttendanceBookDefForGm()도
// 이 함수들을 호출한다. 읽기는 매 요청 DB를 조회하지 않고 masterDataCache의 getter(getAttendanceBookDef/
// getActiveGeneralDef/getActiveEventDefs/getAttendanceRewards/getAttendanceCatchupPrices)를
// 쓴다 — Change Stream/폴링이 이 쓰기를 자동으로 캐시에 반영한다(masterDataWatcher.ts는
// 쓰기 주체와 무관하게 event.ns.coll만 본다). 쓰기 함수는 `bumpMasterDataVersion()`까지 함께 부르며
// (Change Stream 이벤트가 유실된 경우 폴링이 버전으로 따라잡는다), 아래 함수들의 `session`은 전부
// `withMasterDataTransaction()`이 넘겨주는 트랜잭션 세션이다.

/**
 * 출석부 정의를 등록하거나(신규 defId) 갱신한다(기존 defId, 아직 시작 전인 def에 한해
 * gm_platform이 허용). "이미 시작된 def는 수정 불가" 같은 정책 검증은 이 함수의 책임이
 * 아니다 — 호출부(gm 라우트/서비스)가 먼저 검증한 뒤에만 불러야 한다.
 * @param db 메인 앱 DB 핸들
 * @param input 등록/갱신할 출석부 정의(내부 PK/생성·수정 시각 제외)
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function upsertBookDef(db: Db, input: Omit<AttendanceBookDef, "_id" | "createdAt" | "updatedAt">, session: ClientSession): Promise<void> {
  const now = new Date();
  await db.collection<AttendanceBookDef>(COLLECTIONS.MASTER_ATTENDANCE_DEFS).updateOne(
    { defId: input.defId },
    { $set: { ...input, updatedAt: now }, $setOnInsert: { _id: randomUUID(), createdAt: now } },
    { upsert: true, session },
  );
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_DEFS, session);
}

/**
 * defId의 보상 행 전체를 교체한다(부분 patch 아님 — gm_platform 저장은 항상 "이 defId의
 * 날짜별 보상 구성 전체"를 한 번에 저장하는 단위). 삭제+삽입 두 단계라 트랜잭션 안에서만 부른다.
 * @param db 메인 앱 DB 핸들
 * @param defId 대상 출석부
 * @param rows 새로 저장할 날짜별 보상 행 전체(기존 행은 전부 삭제 후 교체)
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function replaceRewardRows(db: Db, defId: string, rows: Array<Omit<AttendanceReward, "_id" | "defId">>, session: ClientSession): Promise<void> {
  const collection = db.collection<AttendanceReward>(COLLECTIONS.MASTER_ATTENDANCE_REWARDS);
  await collection.deleteMany({ defId }, { session });
  if (rows.length > 0) await collection.insertMany(rows.map(row => ({ ...row, _id: randomUUID(), defId })), { session });
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_REWARDS, session);
}

/**
 * @see replaceRewardRows 동일 원칙(전체 교체)
 * @param db 메인 앱 DB 핸들
 * @param defId 대상 출석부
 * @param rows 새로 저장할 캐치업 회차별 가격 행 전체(기존 행은 전부 삭제 후 교체)
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function replaceCatchupPriceRows(db: Db, defId: string, rows: Array<Omit<AttendanceCatchupPrice, "_id" | "defId">>, session: ClientSession): Promise<void> {
  const collection = db.collection<AttendanceCatchupPrice>(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES);
  await collection.deleteMany({ defId }, { session });
  if (rows.length > 0) await collection.insertMany(rows.map(row => ({ ...row, _id: randomUUID(), defId })), { session });
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES, session);
}

/**
 * 한 출석부의 특정 일차 보상 행만 교체한다(gm_platform이 하루 단위 입력칸으로 저장하는 경로 —
 * 다른 일차 행은 건드리지 않는다).
 * @param db 메인 앱 DB 핸들
 * @param defId 대상 출석부
 * @param day 교체할 일차(1-based)
 * @param rows 그 일차의 새 보상 행 전체(빈 배열이면 그 일차 보상 삭제)
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function replaceRewardRowsForDay(db: Db, defId: string, day: number, rows: Array<Omit<AttendanceReward, "_id" | "defId" | "day">>, session: ClientSession): Promise<void> {
  const collection = db.collection<AttendanceReward>(COLLECTIONS.MASTER_ATTENDANCE_REWARDS);
  await collection.deleteMany({ defId, day }, { session });
  if (rows.length > 0) await collection.insertMany(rows.map(row => ({ ...row, _id: randomUUID(), defId, day })), { session });
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_REWARDS, session);
}

/**
 * 한 출석부의 특정 구매 회차 가격 행 1건만 저장한다(없으면 삽입, 있으면 가격만 수정 —
 * `(defId, purchaseIndex)` unique 인덱스가 키).
 * @param db 메인 앱 DB 핸들
 * @param defId 대상 출석부
 * @param purchaseIndex 구매 회차(1-based)
 * @param price 골드 가격
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function upsertCatchupPriceRow(db: Db, defId: string, purchaseIndex: number, price: number, session: ClientSession): Promise<void> {
  await db.collection<AttendanceCatchupPrice>(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).updateOne(
    { defId, purchaseIndex },
    { $set: { price }, $setOnInsert: { _id: randomUUID() } },
    { upsert: true, session },
  );
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES, session);
}

/**
 * 저장 직후 응답용으로 DB에서 직접 보상 행을 읽는다(`masterDataCache`는 Change Stream으로 비동기 갱신돼
 * 방금 쓴 값이 아직 없을 수 있다).
 * @param db 메인 앱 DB 핸들
 * @param defId 대상 출석부
 * @param session 마스터 데이터 저장 트랜잭션
 * @returns 그 출석부의 보상 행 전체(day 오름차순)
 * @author trisakion
 */
export async function findRewardRows(db: Db, defId: string, session: ClientSession): Promise<AttendanceReward[]> {
  return db.collection<AttendanceReward>(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).find({ defId }, { session }).sort({ day: 1 }).toArray();
}

/**
 * @see findRewardRows 동일 사유(저장 직후 응답용 DB 직접 조회)
 * @param db 메인 앱 DB 핸들
 * @param defId 대상 출석부
 * @param session 마스터 데이터 저장 트랜잭션
 * @returns 그 출석부의 캐치업 가격 행 전체(purchaseIndex 오름차순)
 * @author trisakion
 */
export async function findCatchupPriceRows(db: Db, defId: string, session: ClientSession): Promise<AttendanceCatchupPrice[]> {
  return db.collection<AttendanceCatchupPrice>(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).find({ defId }, { session }).sort({ purchaseIndex: 1 }).toArray();
}

/**
 * 내부 PK로 출석부 정의를 조회한다(gm_platform 저장 API가 "수정" 대상을 식별할 때 사용 —
 * defId는 수정 중 바뀔 수 있어 식별자로 못 쓴다, "비즈니스 키 vs 내부 PK" 절 참고).
 * @param db 메인 앱 DB 핸들
 * @param id 내부 PK(`_id`)
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function findBookDefById(db: Db, id: string, session: ClientSession): Promise<AttendanceBookDef | null> {
  return db.collection<AttendanceBookDef>(COLLECTIONS.MASTER_ATTENDANCE_DEFS).findOne({ _id: id }, { session });
}

/**
 * 비즈니스 키로 출석부 정의를 조회한다(gm_platform 저장 API의 신규/중복 defId 판정용).
 * @param db 메인 앱 DB 핸들
 * @param defId 비즈니스 키
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function findBookDefByDefId(db: Db, defId: string, session: ClientSession): Promise<AttendanceBookDef | null> {
  return db.collection<AttendanceBookDef>(COLLECTIONS.MASTER_ATTENDANCE_DEFS).findOne({ defId }, { session });
}

/**
 * 이 기간과 겹치는 다른 GENERAL 출석부 정의가 있는지 찾는다(gm_platform 저장 API의
 * DEF_OVERLAP 검증용). "현재 활성 def와만 비교"가 아니라 모든 GENERAL def와 비교한다 —
 * 과거/미래 def까지 포함해 겹침을 막는 쪽이 더 단순하고 더 안전하기 때문(구현 시 단순화한
 * 지점, 정책 문서의 취지는 동일하게 만족).
 * @param db 메인 앱 DB 핸들
 * @param enrollableStart 검사할 기간 시작
 * @param enrollableEnd 검사할 기간 끝
 * @param excludeId 수정 중인 def 자기 자신은 비교 대상에서 제외(내부 PK)
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function findOverlappingGeneralDef(
  db: Db,
  enrollableStart: Date,
  enrollableEnd: Date,
  excludeId: string | undefined,
  session: ClientSession,
): Promise<AttendanceBookDef | null> {
  return db.collection<AttendanceBookDef>(COLLECTIONS.MASTER_ATTENDANCE_DEFS).findOne({
    type: "GENERAL",
    ...(excludeId ? { _id: { $ne: excludeId } } : {}),
    enrollableStart: { $lt: enrollableEnd },
    enrollableEnd: { $gt: enrollableStart },
  }, { session });
}

/**
 * 기존 출석부 정의를 내부 PK로 수정한다(`upsertBookDef()`는 defId로 매칭해 신규 등록 전용으로
 * 쓰고, defId 자체를 바꾸는 수정은 내부 PK로 찾아야 해서 별도 함수로 분리). 호출부(gmService.ts의
 * saveAttendanceBookDefForGm())가 "아직 시작 전인 def만 수정 가능" 등 정책 검증을 먼저 마친
 * 뒤에만 호출해야 한다.
 * @param db 메인 앱 DB 핸들
 * @param id 수정할 정의의 내부 PK
 * @param input 새로 저장할 필드 전체
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function updateBookDefById(db: Db, id: string, input: Omit<AttendanceBookDef, "_id" | "createdAt" | "updatedAt">, session: ClientSession): Promise<void> {
  await db.collection<AttendanceBookDef>(COLLECTIONS.MASTER_ATTENDANCE_DEFS).updateOne({ _id: id }, { $set: { ...input, updatedAt: new Date() } }, { session });
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_DEFS, session);
}

/**
 * defId를 바꾸는 수정 시, 옛 defId를 참조하던 보상/캐치업 행의 defId도 함께 바꾼다 — 출석부
 * 정의 저장과 보상/캐치업 저장이 별개 API라 정의만 바뀌면 기존 행이 고아가 되기 때문
 * (23_GAME_DESIGN_ATTENDANCE.md "비즈니스 키 vs 내부 PK" 절 — 구현 시 누락 주의 항목).
 * @param db 메인 앱 DB 핸들
 * @param oldDefId 바뀌기 전 비즈니스 키
 * @param newDefId 바뀐 뒤 비즈니스 키
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function renameDefIdInRows(db: Db, oldDefId: string, newDefId: string, session: ClientSession): Promise<void> {
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).updateMany({ defId: oldDefId }, { $set: { defId: newDefId } }, { session });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).updateMany({ defId: oldDefId }, { $set: { defId: newDefId } }, { session });
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_REWARDS, session);
  await bumpMasterDataVersion(db, COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES, session);
}

// ── 유저 발급 인스턴스 (런타임 데이터) ───────────────────────────

/** {@link upsertInstanceForCycle}의 결과 — `previous`가 있으면 리셋(재사용), 없으면 최초 발급.
 * @author trisakion
 */
export interface CycleUpsertResult {
  /** 새로 발급되었거나 리셋된 인스턴스(`_id`까지 채워짐) */
  instance: AttendanceInstance;
  /** 리셋인 경우에만 존재 — 덮어써지기 직전 옛 사이클의 최종 상태(감사 로그 `action:"reset"`용) */
  previous: AttendanceInstance | null;
}

/**
 * 이 defId의 인스턴스 문서를 찾아 없으면 최초 발급(insert)하고, 있고 `COMPLETED` 상태에
 * 로테이션 여유가 있으면 같은 문서를 in-place로 리셋해 재사용한다 — `(playerId, defId)`당
 * 문서를 정확히 1개만 유지하기 위함(도메인 JSDoc 참고). 동시성은 두 경로 모두 조건부
 * 쓰기로 방어한다: 최초 발급은 완전 unique 인덱스(11000 중복 키를 무해 무시), 리셋은
 * `updateOne`의 필터에 `rotationCount`를 포함시켜(낙관적 락과 동일 원리) 동시 로그인
 * 레이스로 다른 요청이 먼저 처리했으면 `matchedCount === 0`으로 감지해 무시한다.
 * @param db 메인 앱 DB 핸들
 * @param cycle 이번 사이클에 채울 값(내부 PK/`rotationCount` 제외 — 둘 다 이 함수가 관리)
 * @param maxRotationCount 이 defId의 최대 로테이션 가능 횟수(`AttendanceBookDef.maxRotationCount`)
 * @returns 최초 발급/리셋 결과(`previous`로 신규 발급과 리셋을 구분), 이미 ACTIVE거나
 *   로테이션을 소진했거나 동시 로그인 레이스로 다른 요청이 먼저 처리했으면 null
 * @author trisakion
 */
export async function upsertInstanceForCycle(
  db: Db,
  cycle: Omit<AttendanceInstance, "_id" | "rotationCount">,
  maxRotationCount: number,
): Promise<CycleUpsertResult | null> {
  const collection = db.collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES);
  const existing = await collection.findOne({ playerId: cycle.playerId, defId: cycle.defId });

  if (!existing) {
    const doc: AttendanceInstance = { ...cycle, _id: randomUUID(), rotationCount: 1 };
    try {
      await collection.insertOne(doc);
      return { instance: doc, previous: null };
    } catch (err) {
      if ((err as MongoServerError).code !== 11000) throw err;
      return null;
    }
  }

  if (existing.status !== "COMPLETED") return null;
  if (existing.rotationCount > maxRotationCount) return null;

  const rotationCount = existing.rotationCount + 1;
  const update = await collection.updateOne(
    { _id: existing._id, status: "COMPLETED", rotationCount: existing.rotationCount },
    { $set: { snapshot: cycle.snapshot, catchupPurchaseCount: 0, startDate: cycle.startDate, endDate: cycle.endDate, attendedDays: [], status: "ACTIVE", issuedAt: cycle.issuedAt, rotationCount } },
  );
  if (update.matchedCount === 0) return null;

  return { instance: { ...existing, snapshot: cycle.snapshot, catchupPurchaseCount: 0, startDate: cycle.startDate, endDate: cycle.endDate, attendedDays: [], status: "ACTIVE", issuedAt: cycle.issuedAt, rotationCount }, previous: existing };
}

/**
 * @param db 메인 앱 DB 핸들
 * @param playerId 조회할 플레이어
 * @returns 상태가 ACTIVE인 인스턴스 전체(GENERAL 최대 1개 + EVENT N개)
 * @author trisakion
 */
export async function findActiveInstances(db: Db, playerId: string): Promise<AttendanceInstance[]> {
  return db.collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES).find({ playerId, status: "ACTIVE" }).toArray();
}

/**
 * 유저의 현재 활성 GENERAL 인스턴스 — 시스템상 항상 최대 1개만 존재해야 한다.
 * @param db 메인 앱 DB 핸들
 * @param playerId 조회할 플레이어
 * @returns 활성 GENERAL 인스턴스, 없으면 null(최초 로그인 등)
 * @author trisakion
 */
export async function findActiveGeneralInstance(db: Db, playerId: string): Promise<AttendanceInstance | null> {
  return db.collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES).findOne({ playerId, type: "GENERAL", status: "ACTIVE" });
}

/**
 * 상태와 무관하게 해당 defId의 인스턴스를 찾는다(캐치업 구매 시 "존재하지 않음"과 "존재하지만
 * 이미 종료됨"을 구분해서 에러 응답하기 위한 조회 — ACTIVE만 보는 `findActiveInstances`류와
 * 달리 여기선 COMPLETED도 봐야 한다). `(playerId, defId)`당 문서가 정확히 1개만 존재하므로
 * (로테이션은 문서 재사용, `upsertInstanceForCycle()` 참고) 정렬 없이 단건 조회로 충분하다.
 * @param db 메인 앱 DB 핸들
 * @param playerId 조회할 플레이어
 * @param defId 대상 출석부
 * @param session 캐치업 구매 트랜잭션 안에서 호출할 때만 전달(mailbox `claimMail()`과 동일
 *   패턴) — 트랜잭션 밖 일반 조회는 생략
 * @returns defId의 인스턴스(상태 무관), 발급된 적 없으면 null
 * @author trisakion
 * @modified 2026-09-18 trisakion 문서 1개 재사용 방식으로 바뀌며 issuedAt 정렬 불필요해짐(JSDoc만 갱신, 동작은 동일)
 */
export async function findInstanceAnyStatus(db: Db, playerId: string, defId: string, session?: ClientSession): Promise<AttendanceInstance | null> {
  return db
    .collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES)
    .findOne({ playerId, defId }, { session, sort: { issuedAt: -1 } });
}

/**
 * 읽었던 회차가 아직 진행 중일 때만 완료 처리한다. 문서를 회차마다 재사용하므로 `_id`만 보면, 그 사이
 * 다른 요청이 시작한 새 회차를 완료로 바꿀 수 있다.
 * @param db 메인 앱 DB 핸들
 * @param instance 완료 처리할 인스턴스(호출부가 읽어 둔 값)
 * @author trisakion
 * @modified 2026-12-31 trisakion 새 회차를 완료 처리하지 않도록 status/rotationCount 조건 추가
 */
export async function markInstanceCompleted(db: Db, instance: AttendanceInstance): Promise<void> {
  await db
    .collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES)
    .updateOne({ _id: instance._id, status: "ACTIVE", rotationCount: instance.rotationCount }, { $set: { status: "COMPLETED" } });
}

/**
 * 출석 일차를 원자적으로 추가한다(`$addToSet` — 중복 값은 자동 무시되어 멱등). 읽었던 회차가 그대로일
 * 때만 추가한다 — 그 사이 새 회차가 시작됐으면 아무것도 하지 않는다.
 * @param db 메인 앱 DB 핸들
 * @param instance 대상 인스턴스(호출부가 읽어 둔 값)
 * @param day 출석 처리할 일차(1-based)
 * @param session 캐치업 구매 트랜잭션 안에서 호출할 때만 전달
 * @author trisakion
 * @modified 2026-12-31 trisakion 새 회차에 옛 회차의 일차를 넣지 않도록 rotationCount 조건 추가
 */
export async function addAttendedDay(db: Db, instance: AttendanceInstance, day: number, session?: ClientSession): Promise<void> {
  await db
    .collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES)
    .updateOne({ _id: instance._id, rotationCount: instance.rotationCount }, { $addToSet: { attendedDays: day } }, { session });
}

/**
 * @param db 메인 앱 DB 핸들
 * @param instanceId 대상 인스턴스
 * @param session 캐치업 구매 트랜잭션 안에서 호출할 때만 전달
 * @author trisakion
 */
export async function incrementCatchupCount(db: Db, instanceId: string, session?: ClientSession): Promise<void> {
  await db.collection<AttendanceInstance>(COLLECTIONS.ATTENDANCE_INSTANCES).updateOne({ _id: instanceId }, { $inc: { catchupPurchaseCount: 1 } }, { session });
}
