import type { ClientSession, Db, Document } from "mongodb";
import { BusinessException } from "../businessException.js";
import { COLLECTIONS } from "../collectionNames.js";
import { ERROR_MAP } from "../errorMap.js";
import type { MasterDataContent } from "./masterDataContent.js";
import { findMasterDataProblems, readMasterData } from "./masterDataSet.js";

/**
 * `master_data_meta`의 해당 컨텐츠 버전을 1 증가시킨다 — 마스터 데이터 캐시의 폴링
 * 폴백(CLAUDE.md "마스터 데이터 로딩/리로드 전략")이 이 버전으로 DB와 캐시의 어긋남을
 * 감지한다. 값이 바뀌지 않은 호출이어도 그냥 증가시킨다 — 리로드는 멱등하고 안전망이
 * 여분으로 한 번 더 도는 것뿐이라 실제 변경분과 구분하는 값 비교 로직을 두지 않는다.
 * 행 쓰기와 함께 커밋되도록 {@link withMasterDataTransaction}의 세션을 받는다.
 * @author trisakion
 * @modified 2026-12-31 trisakion 행 쓰기와 같은 트랜잭션으로 묶도록 session 파라미터 추가(필수)
 */
export async function bumpMasterDataVersion(db: Db, content: MasterDataContent, session: ClientSession): Promise<void> {
  await db.collection(COLLECTIONS.MASTER_DATA_META).updateOne({ content }, { $inc: { version: 1 } }, { upsert: true, session });
}

/**
 * 행들을 자연키 기준으로 upsert한다. 트랜잭션 안에서는 `updateOne`을 병렬로 보낼 수 없어 bulkWrite
 * 한 번으로 보낸다.
 * @param db 메인 앱 DB 핸들
 * @param content 대상 컬렉션
 * @param rows 저장할 행(빈 배열이면 아무것도 하지 않는다 — bulkWrite는 빈 목록을 거부한다)
 * @param keyOf 행의 자연키 필터
 * @param session 마스터 데이터 저장 트랜잭션
 * @author trisakion
 */
export async function upsertMasterDataRows<T extends object>(
  db: Db,
  content: MasterDataContent,
  rows: readonly T[],
  keyOf: (row: T) => Document,
  session: ClientSession,
): Promise<void> {
  if (rows.length === 0) return;
  await db.collection(content).bulkWrite(
    rows.map(row => ({ updateOne: { filter: keyOf(row), update: { $set: row }, upsert: true } })),
    { session },
  );
}

/**
 * 마스터 데이터 저장 한 건을 트랜잭션 하나로 실행한다. 행 쓰기/삭제/버전 증가가 모두 남거나 모두
 * 남지 않는다.
 *
 * - 첫 단계에서 공용 문서 하나를 `$inc`해 저장끼리 줄을 세운다. 서로 다른 컬렉션을 쓰는 두 저장(상자
 *   활성화와 풀 비우기)은 문서가 겹치지 않아, 이게 없으면 각자 옛 상태로 검사를 통과하고 둘 다
 *   커밋된다. 늦은 쪽은 쓰기 충돌로 중단되고 드라이버가 처음부터 다시 실행한다.
 * - 커밋 직전에 전체를 다시 읽어 {@link findMasterDataProblems}로 검사하고, 문제가 있으면 롤백한다.
 * @param db 메인 앱 DB 핸들
 * @param save 실제 쓰기. 다시 실행될 수 있으므로 DB 작업만 하고, 모든 명령에 `session`을 넘기며, 병렬로
 *   실행하지 않는다(트랜잭션 세션은 병렬 명령을 지원하지 않는다)
 * @returns `save`의 반환값
 * @throws {BusinessException} 검사에 걸리면 GM.VALIDATION_FAILED(진단 정보에 문제 목록)
 * @author trisakion
 */
export async function withMasterDataTransaction<T>(db: Db, save: (session: ClientSession) => Promise<T>): Promise<T> {
  return db.client.withSession(session =>
    session.withTransaction(
      async () => {
        await db
          .collection<{ _id: string; seq: number }>(COLLECTIONS.SYSTEM_MASTER_DATA_SAVE_LOCK)
          .updateOne({ _id: "masterData" }, { $inc: { seq: 1 } }, { upsert: true, session });
        const result = await save(session);
        const problems = findMasterDataProblems(await readMasterData(db, session));
        if (problems.length > 0) throw new BusinessException(ERROR_MAP.GM.VALIDATION_FAILED, { problems });
        return result;
      },
      { readConcern: { level: "snapshot" }, writeConcern: { w: "majority" } },
    ),
  );
}
