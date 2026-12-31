import type { ChangeStream, Collection, Db } from "mongodb";
import { MongoError } from "mongodb";
import { config } from "../../config/env.js";
import { COLLECTIONS } from "../collectionNames.js";
import { MASTER_DATA_CONTENTS } from "./masterDataContent.js";
import { logger } from "../../infra/logger.js";
import { masterDataCache } from "./masterDataCache.js";
import type { MasterDataMetaDocument } from "./masterDataSet.js";

/** `system_change_stream_state` 컬렉션 문서 — 마스터 데이터 워처의 resume token을 단일 문서로 보관한다. */
interface ChangeStreamStateDocument {
  _id: "masterData";
  resumeToken: unknown;
}

let changeStream: ChangeStream | undefined;
let pollTimer: NodeJS.Timeout | undefined;
let retryTimer: NodeJS.Timeout | undefined;
let retryDelayMs = 0;
let stopping = false;

/**
 * DB 레벨 Change Stream 워처 1개로 13개 마스터 데이터 컬렉션을 전부 감시한다. 컬렉션마다
 * 워처를 따로 두지 않고, 어느 컬렉션이 바뀌든 전체를 같은 시점으로 다시 읽어 통째로 교체한다
 * (CLAUDE.md "마스터 데이터 로딩/리로드 전략" 참고).
 *
 * 스케일아웃 시에도 인스턴스별 락 없이 각자 독립 실행한다 — Change Stream은 oplog를 각
 * 커넥션이 독립적으로 tailing하는 방식이라(경쟁 소비자 큐 아님) 인스턴스 N개가 같은
 * 이벤트를 전부 각자 받는다. `system_change_stream_state`의 resumeToken을 여러 인스턴스가 동시에
 * 덮어써 경합이 나도, `loadAll()`이 매번 컬렉션 전체를 재조회하므로 무해하다.
 * @param db 메인 앱 DB 핸들
 * @throws 토큰 조회나 구독 시작이 실패하면 그대로 던진다 — 서버 기동 중이면 기동 실패가 되고,
 *   운영 중 재연결이면 {@link scheduleReconnect}가 잡아 다시 예약한다
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 * @modified 2026-12-25 trisakion 토큰 조회를 기다리는 사이 종료되면 새 스트림을 열지 않도록 수정
 */
export async function startMasterDataWatch(db: Db): Promise<void> {
  const stateCollection = db.collection<ChangeStreamStateDocument>(COLLECTIONS.SYSTEM_CHANGE_STREAM_STATE);
  const state = await stateCollection.findOne({ _id: "masterData" });
  if (stopping) return;
  const pipeline = [{ $match: { "ns.coll": { $in: [...MASTER_DATA_CONTENTS] } } }];

  changeStream = db.watch(pipeline, state?.resumeToken ? { resumeAfter: state.resumeToken } : {});
  void consumeChangeStream(db, stateCollection);
}

/**
 * change stream 이벤트를 `for await`로 순차 소비한다 — 이전 이벤트의 `loadAll()`이 끝나야
 * 드라이버가 다음 이벤트를 커서에서 끌어오므로(백프레셔), 이벤트가 한꺼번에 몰려도(대량
 * 컬렉션 재생성 직후 resume token이 쌓인 백로그를 재생하는 경우 등) 동시 실행 중인
 * 리로드 프로미스가 무제한으로 쌓이며 힙이 터지는 사고를 구조적으로 막는다
 * (2026-09-18 실제 OOM 크래시로 확인). `startMasterDataWatch()`가 즉시 반환해야 하므로
 * 이 함수는 그쪽에서 `void`로 백그라운드 실행한다. 그래서 어떤 오류도 밖으로 던지지 않는다 —
 * 던지면 받을 곳이 없어 프로세스가 종료된다.
 *
 * 트랜잭션 저장 하나가 이벤트 수백 건을 만들어도 리로드는 첫 이벤트에서 한 번만 한다 — 나머지는
 * 그 리로드가 이미 읽은 시점의 것이라 건너뛴다({@link masterDataCache.hasChecked}). 건너뛸 때는
 * 토큰도 저장하지 않는다. 토큰이 조금 뒤처져도 재시작할 때 같은 이벤트를 다시 받을 뿐이다.
 * @author trisakion
 * @modified 2026-12-31 trisakion 컬렉션별 리로드를 전체 교체로 바꾸고, 이미 반영한 시점의 이벤트는 건너뛰도록 수정
 * @modified 2026-12-25 trisakion 토큰 만료 처리(재적재/토큰 삭제)가 실패해도 재연결을 예약하도록 수정
 */
async function consumeChangeStream(
  db: Db,
  stateCollection: Collection<ChangeStreamStateDocument>,
): Promise<void> {
  if (!changeStream) return;
  try {
    for await (const event of changeStream) {
      retryDelayMs = 0; // 이벤트를 정상 수신했다는 건 연결이 살아있다는 증거 — 백오프 리셋
      try {
        // invalidate/dropDatabase 이벤트는 ns.coll이 없다 — 이 프로젝트에서 마스터 데이터
        // 컬렉션을 그렇게 다룰 일이 없으므로 무시하고 넘어간다.
        if (!("ns" in event) || !("coll" in event.ns)) continue;
        if (masterDataCache.hasChecked(event.clusterTime)) continue;
        await masterDataCache.loadAll(db);
        await stateCollection.updateOne({ _id: "masterData" }, { $set: { resumeToken: event._id } }, { upsert: true });
      } catch (err) {
        // 이벤트 하나의 처리 실패가 스트림 전체를 죽이면 안 됨 — 다음 이벤트는 계속 받는다.
        // 이 이벤트로 놓친 변경분은 폴링 폴백이 나중에 따라잡는다.
        logger.error("마스터 데이터 change stream 이벤트 처리 실패", err);
      }
    }
  } catch (err) {
    if (stopping) return; // stopMasterDataWatch()로 인한 의도적 종료 — 재연결 시도 안 함
    logger.error("마스터 데이터 change stream 오류, 재연결 시도", err);
    // resume token이 oplog 보존 범위를 벗어나 재개 불가능해진 경우 — 토큰을 버리고
    // 캐시를 전체 재적재한 뒤 처음부터 다시 구독한다. MongoDB는 이 상황을 codeName
    // "ChangeStreamHistoryLost"뿐 아니라 errorLabel "NonResumableChangeStreamError"로도
    // 표시하므로(둘 중 하나만 잡으면 재시도 루프가 영원히 실패한다), 공식 권장대로
    // hasErrorLabel()로 판단한다.
    if (err instanceof MongoError && err.hasErrorLabel("NonResumableChangeStreamError")) {
      try {
        // 재적재를 먼저 한다 — 도중에 실패하면 토큰이 남아 있어, 다음 재연결이 같은 만료 오류를
        // 받고 이 처리를 처음부터 다시 한다.
        await masterDataCache.loadAll(db);
        await stateCollection.deleteOne({ _id: "masterData" });
      } catch (recoveryErr) {
        logger.error("마스터 데이터 resume token 만료 처리 실패, 재연결 후 다시 시도", recoveryErr);
      }
    }
    scheduleReconnect(db);
  }
}

/**
 * 지수 백오프(1초부터 2배씩, 최대 60초)로 재연결을 예약한다. 재연결 자체가 실패해도(DB가 아직
 * 내려가 있어 토큰 조회가 실패하는 경우 등) 여기서 잡아 다시 예약하므로, DB가 오래 끊겨도
 * 프로세스가 종료되지 않는다. 종료 중이면 예약하지 않는다.
 * @param db 메인 앱 DB 핸들
 * @author trisakion
 */
function scheduleReconnect(db: Db): void {
  if (stopping) return;
  retryDelayMs = retryDelayMs === 0 ? 1000 : Math.min(retryDelayMs * 2, 60_000);
  logger.error(`마스터 데이터 change stream ${retryDelayMs}ms 후 재연결 시도`);
  clearTimeout(retryTimer);
  retryTimer = setTimeout(() => {
    startMasterDataWatch(db).catch(err => {
      if (stopping) return;
      logger.error("마스터 데이터 change stream 재연결 실패", err);
      scheduleReconnect(db);
    });
  }, retryDelayMs);
}

/** 마스터 데이터 워처를 정지한다. 서버 종료 시퀀스에서 호출한다.
 * @author trisakion
 */
export async function stopMasterDataWatch(): Promise<void> {
  stopping = true;
  clearTimeout(retryTimer);
  await changeStream?.close();
}

/**
 * 폴링 폴백 — 각 컨텐츠의 DB 버전(`master_data_meta`)과 캐시가 적재해둔 버전을 주기적으로
 * 비교해 하나라도 어긋나면 전체를 강제 리로드한다. Change Stream이 주 채널이고, 이건 이벤트를 놓쳤을 때
 * 뒤늦게라도 따라잡는 안전망이다.
 * @param db 메인 앱 DB 핸들
 * @author trisakion
 */
export function startMasterDataPolling(db: Db): void {
  pollTimer = setInterval(() => void pollOnce(db), config.masterDataPollIntervalMs);
}

/** 마스터 데이터 폴링을 정지한다. 서버 종료 시퀀스에서 호출한다.
 * @author trisakion
 */
export function stopMasterDataPolling(): void {
  clearInterval(pollTimer);
}

/**
 * DB의 컨텐츠별 최신 버전과 캐시가 들고 있는 버전을 한 번 비교해, 어긋난 것이 있으면 전체를 리로드한다.
 * `startMasterDataPolling`이 주기적으로 호출하는 실제 폴링 로직 본체.
 * @param db 메인 앱 DB 핸들
 */
async function pollOnce(db: Db): Promise<void> {
  try {
    const metaDocs = await db.collection<MasterDataMetaDocument>(COLLECTIONS.MASTER_DATA_META).find().toArray();
    const cachedVersions = masterDataCache.getVersions();
    if (metaDocs.some(meta => cachedVersions.get(meta.content) !== meta.version)) await masterDataCache.loadAll(db);
  } catch (err) {
    logger.error("마스터 데이터 폴링 폴백 실패", err);
  }
}
