import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { after, before, beforeEach, test } from "node:test";
import type { Collection, Db, Document } from "mongodb";
import { config } from "../../config/env.js";
import { processLoginAttendance } from "../../contexts/attendance/application/attendanceService.js";
import { MongoMailboxRepository } from "../../contexts/mailbox/infrastructure/mongoMailboxRepository.js";
import { MongoPlayerRepository } from "../../contexts/player/infrastructure/mongoPlayerRepository.js";
import { RANDOM_BOX_CUSTOM_DEF, RANDOM_BOX_GRADE_RATE_DEF } from "../../contexts/randomBox/seedData.js";
import { ensureAllIndexes } from "../../ensureIndexes.js";
import { connectMongo, mongoClient } from "../../infra/mongo.js";
import { connectMongoLog, mongoLogClient } from "../../infra/mongoLog.js";
import { connectRedis, redisClient } from "../../infra/redis.js";
import { applyMasterDataSeed } from "../../scripts/applyMasterDataSeed.js";
import { createServer } from "../../server.js";
import { COLLECTIONS } from "../collectionNames.js";
import { masterDataCache } from "./masterDataCache.js";
import { startMasterDataWatch, stopMasterDataWatch } from "./masterDataWatcher.js";

/**
 * 마스터 데이터 저장(트랜잭션)과 캐시 교체(묶음) E2E 테스트.
 *
 * 규칙에 어긋난 데이터를 DB에 직접 넣어 보므로 메인 테스트 DB를 쓰지 않는다 — 병렬로 도는 다른 테스트
 * 파일이 그 순간 `loadAll()`을 부르면 실패한다. 대신 테스트용 로그 DB에 기획 데이터 한 벌을 따로
 * 채우고, 서버도 그 DB를 메인 DB로 받아 띄운다. 만든 컬렉션은 끝나면 지운다.
 * @author trisakion
 */

const GRADE_BOX = RANDOM_BOX_GRADE_RATE_DEF.boxId;
const CUSTOM_BOX = RANDOM_BOX_CUSTOM_DEF.boxId;

let db: Db;
let baseUrl: string;
let httpServer: import("node:http").Server;

before(async () => {
  config.gmPlatformApiKey ||= "gm-e2e-test-key";
  await connectMongo();
  db = await connectMongoLog();
  await connectRedis();
  await ensureAllIndexes(db, db);
  await applyMasterDataSeed(db);

  httpServer = createServer(new MongoPlayerRepository(db), new MongoMailboxRepository(db), db).listen(0);
  await new Promise<void>(resolve => httpServer.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

after(async () => {
  await stopMasterDataWatch();
  await new Promise(resolve => httpServer.close(resolve));
  for (const { name } of await db.listCollections({ name: /^(master_|system_|player)/ }, { nameOnly: true }).toArray())
    await db.dropCollection(name);
  await Promise.all([mongoClient.close(), mongoLogClient.close(), redisClient.quit()]);
});

// 테스트마다 시드 상태에서 시작한다.
beforeEach(async () => {
  await resetMasterData();
  await masterDataCache.loadAll(db);
});

/**
 * 기획 데이터를 시드 상태로 되돌린다. 스테이지 드랍(4천 행)은 테스트가 넣은 행만 지운다 — 전부 지우고
 * 곧바로 같은 키로 다시 넣으면 지워진 인덱스 항목을 매번 훑느라 10초 넘게 걸린다.
 */
async function resetMasterData(): Promise<void> {
  for (const { name } of await db.listCollections({ name: /^master_/ }, { nameOnly: true }).toArray())
    await db.collection(name).deleteMany(name === COLLECTIONS.MASTER_STAGE_CARD_DROPS ? { $or: [{ stageId: { $gt: 100 } }, { templateId: "NO_SUCH" }] } : {});
  await applyMasterDataSeed(db);
}

const rowsOf = (name: string, filter: Document = {}) => db.collection(name).find(filter, { projection: { _id: 0 } }).sort({ $natural: 1 }).toArray();

/** 비교용으로 순서를 없앤 컬렉션 전체 내용. */
async function snapshotOf(...names: string[]) {
  return Promise.all(names.map(async name => (await db.collection(name).find().toArray()).map(row => JSON.stringify(row)).sort()));
}

async function post(path: string, data: unknown) {
  const res = await fetch(`${baseUrl}/gm/${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-API-Key": config.gmPlatformApiKey! },
    body: JSON.stringify(data),
  });
  return { status: res.status, json: (await res.json()) as { result: number; data: Document[] } };
}

/** 조건이 참이 될 때까지 기다린다. 고정 시간을 믿지 않고 실제 반영을 확인하기 위한 것이다. */
async function waitUntil(description: string, condition: () => boolean | Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 30_000;
  while (!(await condition())) {
    if (Date.now() > deadline) throw new Error(`시간 초과: ${description}`);
    await new Promise(resolve => setTimeout(resolve, 20));
  }
}

/** `find().toArray()`가 실행되기 전후에 끼어들 수 있는 Db. 나머지는 실제 DB 그대로 동작한다. */
function hookedDb(hooks: { beforeRead?: (name: string) => Promise<void> | void; afterRead?: (name: string) => Promise<void> | void }): Db {
  const hookCollection = (name: string): Collection => {
    const collection = db.collection(name);
    return new Proxy(collection, {
      get(target, key) {
        if (key !== "find") {
          const value = Reflect.get(target, key, target);
          return typeof value === "function" ? value.bind(target) : value;
        }
        return (...args: Parameters<Collection["find"]>) => {
          const cursor = target.find(...args);
          const toArray = cursor.toArray.bind(cursor);
          cursor.toArray = async () => {
            await hooks.beforeRead?.(name);
            try {
              return await toArray();
            } finally {
              await hooks.afterRead?.(name);
            }
          };
          return cursor;
        };
      },
    });
  };
  return Object.create(db, { collection: { value: hookCollection } }) as Db;
}

/** 등급비율 상자의 가격과 확률을 한 트랜잭션으로 함께 바꾼다 — 세대 번호가 둘 다에 들어간다. */
async function writeGeneration(generation: number): Promise<void> {
  await db.client.withSession(session =>
    session.withTransaction(async () => {
      await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE_DEF).updateOne({ boxId: GRADE_BOX }, { $set: { diamondCost: generation } }, { session });
      await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE).deleteMany({ boxId: GRADE_BOX }, { session });
      await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE).insertMany(
        [{ boxId: GRADE_BOX, grade: "N", rate: 100 - generation }, { boxId: GRADE_BOX, grade: "R", rate: generation }],
        { session },
      );
    }),
  );
}

/** 캐시가 지금 돌려주는 [가격의 세대, 확률의 세대]. 같지 않으면 섞인 것이다. */
function cachedGenerations(): [number | undefined, number | undefined] {
  return [
    masterDataCache.getRandomBoxGradeRateDef(GRADE_BOX)?.diamondCost,
    masterDataCache.getRandomBoxGradeRates(GRADE_BOX).find(row => row.grade === "R")?.rate,
  ];
}

// ── 캐시: 묶음 교체 ─────────────────────────────────────────

test("리로드 도중에도 가격과 확률은 늘 같은 시점의 값이다", async () => {
  await writeGeneration(1);
  await masterDataCache.loadAll(db);
  await writeGeneration(2);

  // 확률 읽기를 붙잡아 둔 사이에 DB를 3세대로 바꾼다. 캐시는 1세대 전부이거나 2세대 전부여야 한다.
  let reached!: () => void;
  let release!: () => void;
  const ratesReached = new Promise<void>(resolve => (reached = resolve));
  const released = new Promise<void>(resolve => (release = resolve));
  const loading = masterDataCache.loadAll(
    hookedDb({
      beforeRead: async name => {
        if (name !== COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE) return;
        reached();
        await released;
      },
    }),
  );

  const seen = new Set<string>();
  let sampling = true;
  const sampler = (async () => {
    while (sampling) {
      seen.add(JSON.stringify(cachedGenerations()));
      await new Promise(resolve => setImmediate(resolve));
    }
  })();

  try {
    await Promise.race([ratesReached, loading]);
    await new Promise(resolve => setTimeout(resolve, 300)); // 다른 컬렉션이 먼저 교체되는 구현이라면 드러날 시간
    await writeGeneration(3);
    release();
    await loading;
    seen.add(JSON.stringify(cachedGenerations()));
  } finally {
    sampling = false;
    await sampler;
  }

  assert.deepEqual([...seen].sort(), ["[1,1]", "[2,2]"]);
});

test("먼저 시작해 늦게 끝난 리로드가 새 데이터를 옛 데이터로 덮지 않는다", async () => {
  await writeGeneration(1);
  let readDone!: () => void;
  let release!: () => void;
  const oldRead = new Promise<void>(resolve => (readDone = resolve));
  const released = new Promise<void>(resolve => (release = resolve));
  const slow = masterDataCache.loadAll(
    hookedDb({
      afterRead: async name => {
        if (name !== COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE) return;
        readDone();
        await released;
      },
    }),
  );
  await Promise.race([oldRead, slow]);

  await writeGeneration(2);
  const fresh = masterDataCache.loadAll(db);
  await Promise.race([fresh, new Promise(resolve => setTimeout(resolve, 1000))]);
  release();
  await Promise.all([slow, fresh]);

  assert.deepEqual(cachedGenerations(), [2, 2]);
});

test("동시에 여러 번 불러도 리로드는 한 번에 하나씩, 실행 중 1개와 대기 1개만 돈다", async () => {
  let running = 0;
  let maxRunning = 0;
  let loads = 0;
  const counting = hookedDb({
    beforeRead: name => {
      maxRunning = Math.max(maxRunning, ++running);
      if (name === COLLECTIONS.MASTER_CARD_TEMPLATES) loads++;
    },
    afterRead: () => void running--,
  });

  await writeGeneration(1);
  const first = masterDataCache.loadAll(counting);
  await writeGeneration(2);
  await Promise.all([first, ...Array.from({ length: 20 }, () => masterDataCache.loadAll(counting))]);

  assert.equal(maxRunning, 1);
  assert.ok(loads <= 2, `리로드 ${loads}회`);
  assert.deepEqual(cachedGenerations(), [2, 2]);
});

// ── 캐시: 검사 실패 시 기존 유지 ─────────────────────────────

const INVALID_DATA: Array<{ name: string; corrupt: () => Promise<unknown>; expected: RegExp }> = [
  {
    name: "활성 등급비율 상자의 확률 행이 없음",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE).deleteMany({ boxId: GRADE_BOX }),
    expected: /basic_grade_rate: 확률 행이 없음/,
  },
  {
    name: "활성 등급비율 상자의 확률 합이 100이 아님",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE).updateOne({ boxId: GRADE_BOX, grade: "N" }, { $inc: { rate: -1 } }),
    expected: /basic_grade_rate: 확률 합이 100이 아님\(99\)/,
  },
  {
    name: "확률이 있는 등급의 카드 원형이 없음",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE).updateOne({ boxId: GRADE_BOX, grade: "N" }, { $set: { grade: "UR" } }),
    expected: /basic_grade_rate: UR 등급 카드 원형이 없음/,
  },
  {
    name: "활성 커스텀 상자의 풀이 비어 있음",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL).deleteMany({ boxId: CUSTOM_BOX }),
    expected: /sample_custom: 풀이 비어 있음/,
  },
  {
    name: "활성 커스텀 상자의 가중치 합이 0",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL).updateMany({ boxId: CUSTOM_BOX }, { $set: { weight: 0 } }),
    expected: /sample_custom: 가중치 합이 0 이하/,
  },
  {
    name: "풀이 없는 카드 원형을 가리킴",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL).insertOne({ boxId: CUSTOM_BOX, templateId: "NO_SUCH", weight: 1 }),
    expected: /sample_custom, NO_SUCH\): 없는 카드 원형/,
  },
  {
    name: "풀이 없는 상자를 가리킴",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL).insertOne({ boxId: "no-box", templateId: "N_01", weight: 1 }),
    expected: /no-box, N_01\): 없는 상자/,
  },
  {
    name: "확률이 없는 상자를 가리킴",
    corrupt: () => db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE).insertOne({ boxId: "no-box", grade: "N", rate: 100 }),
    expected: /no-box, N\): 없는 상자/,
  },
  {
    name: "스테이지 드랍이 없는 스테이지를 가리킴",
    corrupt: () => db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).insertOne({ stageId: 999999, templateId: "N_01", weight: 1 }),
    expected: /999999, N_01\): 없는 스테이지/,
  },
  {
    name: "스테이지 드랍이 없는 카드 원형을 가리킴",
    corrupt: () => db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).insertOne({ stageId: 1, templateId: "NO_SUCH", weight: 1 }),
    expected: /1, NO_SUCH\): 없는 카드 원형/,
  },
];

for (const { name, corrupt, expected } of INVALID_DATA) {
  test(`검사에 걸리면 기존 캐시를 유지하고, 고치면 새 데이터로 바뀐다: ${name}`, async () => {
    const goldRule = { minTargetEnhancementLevel: 1 };
    const cachedGold = () => masterDataCache.getEnhancementRuleFor(1)!.goldMultiplier;
    const before = cachedGold();

    // 상자와 무관한 값도 같이 바꿔, 문제없는 컬렉션만 먼저 바뀌는 일도 없는지 본다.
    await db.collection(COLLECTIONS.MASTER_ENHANCEMENT_RULES).updateOne(goldRule, { $set: { goldMultiplier: 777 } });
    await corrupt();
    await assert.rejects(masterDataCache.loadAll(db), expected);
    assert.equal(cachedGold(), before);

    await resetMasterData();
    await db.collection(COLLECTIONS.MASTER_ENHANCEMENT_RULES).updateOne(goldRule, { $set: { goldMultiplier: 777 } });
    await masterDataCache.loadAll(db);
    assert.equal(cachedGold(), 777);
  });
}

test("비활성 상자는 확률과 풀이 비어 있어도 된다", async () => {
  await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE_DEF).insertOne({ boxId: "empty", name: "빈 상자", diamondCost: 1, isActive: false });
  await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF).insertOne({ boxId: "empty", name: "빈 상자", diamondCost: 1, isActive: false });
  await masterDataCache.loadAll(db);
  assert.equal(masterDataCache.getRandomBoxCustomDef("empty")?.isActive, false);
});

// ── 저장: 트랜잭션 ─────────────────────────────────────────

const MID_SAVE_FAILURES: Array<{ name: string; content: string; path: string; body: () => Promise<unknown> }> = [
  {
    name: "카드 원형(수정+추가+삭제)",
    content: COLLECTIONS.MASTER_CARD_TEMPLATES,
    path: "save-card-templates",
    body: async () => {
      await db.collection(COLLECTIONS.MASTER_CARD_TEMPLATES).insertOne({ templateId: "TO_DELETE", grade: "N", element: "fire", baseAttack: 1, baseHp: 1 });
      const rows = (await rowsOf(COLLECTIONS.MASTER_CARD_TEMPLATES)).filter(row => row.templateId !== "TO_DELETE");
      return { data: [...rows.map(row => ({ ...row, baseHp: row.baseHp + 1 })), { templateId: "ADDED", grade: "N", element: "fire", baseAttack: 1, baseHp: 1 }] };
    },
  },
  {
    name: "커스텀 상자 풀(수정+삭제)",
    content: COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL,
    path: "save-random-box-custom-pool",
    body: async () => ({ data: (await rowsOf(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL)).slice(1).map(row => ({ ...row, weight: row.weight + 1 })) }),
  },
  {
    name: "출석부 일차 보상(삭제 후 삽입)",
    content: COLLECTIONS.MASTER_ATTENDANCE_REWARDS,
    path: "save-attendance-rewards",
    body: async () => {
      const now = Date.now();
      await db.collection(COLLECTIONS.MASTER_ATTENDANCE_DEFS).insertOne({
        _id: randomUUID() as never, defId: "future", name: "예정 출석부", type: "EVENT", targetAudience: "ALL_USERS", maxRotationCount: 0,
        enrollableStart: new Date(now + 86_400_000), enrollableEnd: new Date(now + 2 * 86_400_000), durationDays: 1, catchupMaxCount: 0,
      });
      await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).insertOne({ _id: randomUUID() as never, defId: "future", day: 1, itemType: "gold", amount: 5, cardTemplateId: null });
      return { defId: "future", day: 1, gold: 10 };
    },
  },
];

for (const { name, content, path, body } of MID_SAVE_FAILURES) {
  test(`저장 도중 실패하면 행, 삭제, 버전이 모두 원래대로 남는다: ${name}`, async () => {
    const payload = await body();
    // 마지막 단계인 버전 증가가 유니크 인덱스에 걸려 실패하게 만든다 — 앞의 행 쓰기와 삭제는 이미 실행된 뒤다.
    const meta = db.collection(COLLECTIONS.MASTER_DATA_META);
    const { version } = (await meta.findOne({ content }))!;
    await meta.updateOne({ content }, { $set: { probe: true } });
    await meta.insertOne({ content: "probe", version: version + 1, probe: true });
    await meta.createIndex([["version", 1]], { name: "probe", unique: true, partialFilterExpression: { probe: true } });
    try {
      const before = await snapshotOf(content, COLLECTIONS.MASTER_DATA_META);
      assert.equal((await post(path, payload)).status, 500);
      assert.deepEqual(await snapshotOf(content, COLLECTIONS.MASTER_DATA_META), before);
    } finally {
      await meta.dropIndex("probe");
    }
    // 원인을 없애면 같은 요청이 그대로 성공한다(요청 자체가 잘못돼 실패한 것이 아니다).
    assert.equal((await post(path, payload)).status, 200);
    assert.equal((await meta.findOne({ content }))!.version, version + 1);
  });
}

const REJECTED_SAVES: Array<{ name: string; content: string; path: string; data: () => Promise<unknown[]> }> = [
  {
    name: "활성 커스텀 상자의 풀 비우기",
    content: COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL,
    path: "save-random-box-custom-pool",
    data: async () => [],
  },
  {
    name: "활성 등급비율 상자의 확률 비우기",
    content: COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE,
    path: "save-random-box-grade-rate",
    data: async () => [],
  },
  {
    name: "카드 원형이 없는 등급에 확률 주기",
    content: COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE,
    path: "save-random-box-grade-rate",
    data: async () => [{ boxId: GRADE_BOX, grade: "UR", rate: 100 }],
  },
  {
    name: "풀이 없는 커스텀 상자를 활성으로 등록",
    content: COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF,
    path: "save-random-box-custom-def",
    data: async () => [...(await rowsOf(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF)), { boxId: "new-box", name: "새 상자", diamondCost: 1, isActive: true }],
  },
];

for (const { name, content, path, data } of REJECTED_SAVES) {
  test(`저장이 거부되고 DB와 캐시가 그대로다: ${name}`, async () => {
    const cached = () => JSON.stringify([
      masterDataCache.getRandomBoxCustomPool(CUSTOM_BOX), masterDataCache.getRandomBoxGradeRates(GRADE_BOX), masterDataCache.getRandomBoxCustomDef("new-box") ?? null,
    ]);
    const before = await snapshotOf(content, COLLECTIONS.MASTER_DATA_META);
    const cachedBefore = cached();

    const { status, json } = await post(path, { data: await data() });
    assert.equal(status, 400);
    assert.equal(json.result, 10000);
    assert.deepEqual(await snapshotOf(content, COLLECTIONS.MASTER_DATA_META), before);
    await masterDataCache.loadAll(db);
    assert.equal(cached(), cachedBefore);
  });
}

test("상자 활성화와 풀 비우기가 동시에 와도 풀이 빈 활성 상자는 생기지 않는다", async () => {
  const defs = await rowsOf(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF);
  const pool = await rowsOf(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL);
  const withActive = (isActive: boolean) => ({ data: defs.map(def => ({ ...def, isActive })) });

  for (let round = 0; round < 5; round++) {
    assert.equal((await post("save-random-box-custom-def", withActive(false))).status, 200);
    assert.equal((await post("save-random-box-custom-pool", { data: pool })).status, 200);

    const results = await Promise.all([post("save-random-box-custom-def", withActive(true)), post("save-random-box-custom-pool", { data: [] })]);
    assert.deepEqual(results.map(result => result.status).sort(), [200, 400]);
    await masterDataCache.loadAll(db); // 검사를 통과해야 한다
  }
});

test("새 상자는 비활성 등록 → 풀 저장 → 활성화, 운영 중 변경은 비활성화 → 저장 → 활성화 순서로 끝까지 된다", async () => {
  const otherDefs = await rowsOf(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE_DEF);
  const otherRates = await rowsOf(COLLECTIONS.MASTER_RANDOM_BOX_GRADE_RATE);
  const saveDef = async (diamondCost: number, isActive: boolean) =>
    assert.equal((await post("save-random-box-grade-rate-def", { data: [...otherDefs, { boxId: "new-box", name: "새 상자", diamondCost, isActive }] })).status, 200);
  const saveRates = async (grade: string) =>
    assert.equal((await post("save-random-box-grade-rate", { data: [...otherRates, { boxId: "new-box", grade, rate: 100 }] })).status, 200);
  const cached = async () => {
    await masterDataCache.loadAll(db);
    const def = masterDataCache.getRandomBoxGradeRateDef("new-box");
    return [def?.diamondCost, def?.isActive, masterDataCache.getRandomBoxGradeRates("new-box").map(row => row.grade).join()];
  };

  await saveDef(10, false);
  assert.deepEqual(await cached(), [10, false, ""]);
  await saveRates("N");
  await saveDef(10, true);
  assert.deepEqual(await cached(), [10, true, "N"]);

  await saveDef(10, false);
  await saveRates("R");
  await saveDef(20, true);
  assert.deepEqual(await cached(), [20, true, "R"]);
});

// ── 출석부: 작업 도중 교체 ───────────────────────────────────

test("출석부 정의를 꺼낸 뒤 기획 데이터가 교체돼도 새 출석부의 정의·보상·가격은 같은 묶음이다", async () => {
  const day = 86_400_000;
  /** 정의의 일수, 보상 수량, 가격이 모두 같은 숫자인 일반 출석부로 바꾼다. */
  const writeAttendance = async (value: number) => {
    for (const name of [COLLECTIONS.MASTER_ATTENDANCE_DEFS, COLLECTIONS.MASTER_ATTENDANCE_REWARDS, COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES])
      await db.collection(name).deleteMany({});
    await db.collection(COLLECTIONS.MASTER_ATTENDANCE_DEFS).insertOne({
      _id: randomUUID() as never, defId: "swap", name: "교체 테스트", type: "GENERAL", targetAudience: "ALL_USERS", maxRotationCount: 0,
      enrollableStart: new Date(Date.now() - day), enrollableEnd: new Date(Date.now() + 30 * day), durationDays: value, catchupMaxCount: 1,
    });
    await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).insertOne({ _id: randomUUID() as never, defId: "swap", day: 1, itemType: "gold", amount: value, cardTemplateId: null });
    await db.collection(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).insertOne({ _id: randomUUID() as never, defId: "swap", purchaseIndex: 1, price: value });
    await masterDataCache.loadAll(db);
  };
  await writeAttendance(7);

  // 정의를 꺼낸 다음의 첫 DB 조회(진행 중인 일반 출석부가 있는지) 자리에서 기획 데이터를 교체한다.
  let swapped = false;
  const swappingDb = Object.create(db, {
    collection: {
      value: (name: string) => {
        const collection = db.collection(name);
        if (name !== COLLECTIONS.ATTENDANCE_INSTANCES) return collection;
        return new Proxy(collection, {
          get(target, key) {
            const value = Reflect.get(target, key, target);
            if (key !== "findOne") return typeof value === "function" ? value.bind(target) : value;
            return async (...args: Parameters<Collection["findOne"]>) => {
              if (!swapped) {
                swapped = true;
                await writeAttendance(9);
              }
              return target.findOne(...args);
            };
          },
        });
      },
    },
  }) as Db;

  const playerId = randomUUID();
  await processLoginAttendance(playerId, new Date(), new Date(), swappingDb, new MongoMailboxRepository(db));
  assert.ok(swapped);
  const instance = await db.collection(COLLECTIONS.ATTENDANCE_INSTANCES).findOne({ playerId });
  const { durationDays, rewards, catchupPrices } = instance!.snapshot;
  assert.deepEqual([durationDays, rewards[0].amount, catchupPrices[0].price], [7, 7, 7]);
  await db.collection(COLLECTIONS.LOG_ATTENDANCE).deleteMany({ targetPlayerId: playerId });
  await db.collection(COLLECTIONS.LOG_MAILBOX).deleteMany({ targetPlayerId: playerId });
});

// ── 워처: 이벤트 몰림 ───────────────────────────────────────
// 워처를 켜면 그 뒤로 캐시가 스스로 바뀌므로 맨 마지막에 둔다.

test("이벤트가 몰려도 리로드는 한 번에 하나만 돌고, 마지막 변경까지 반영된다", async () => {
  let running = 0;
  let maxRunning = 0;
  let loads = 0;
  await startMasterDataWatch(
    hookedDb({
      beforeRead: name => {
        maxRunning = Math.max(maxRunning, ++running);
        if (name === COLLECTIONS.MASTER_STAGE_CONFIGS) loads++;
      },
      afterRead: () => void running--,
    }),
  );
  // 구독이 실제로 열렸는지는 변경이 반영되는 것으로 확인한다(열리기 전의 변경은 오지 않으므로 반복해서 쓴다).
  let generation = 10;
  await waitUntil("워처가 첫 변경을 반영", async () => {
    await writeGeneration(++generation);
    return (cachedGenerations()[0] ?? 0) > 10;
  });

  // 저장 하나가 스테이지 100행을 바꾼다 — 이벤트도 100건 이상이다. 폴링이 겹치는 상황도 함께 만든다.
  const stages = await rowsOf(COLLECTIONS.MASTER_STAGE_CONFIGS);
  assert.equal(stages.length, 100);
  loads = 0;
  for (let gold = 1; gold <= 5; gold++) {
    assert.equal((await post("save-stage-configs", { data: stages.map(row => ({ ...row, rewardGold: gold })) })).status, 200);
    void masterDataCache.loadAll(db);
  }
  await writeGeneration(99);
  await waitUntil("마지막 변경 반영", () => masterDataCache.getStageConfig(100)?.rewardGold === 5 && cachedGenerations()[0] === 99);

  assert.deepEqual(cachedGenerations(), [99, 99]);
  assert.equal(maxRunning, 1);
  assert.ok(loads <= 12, `이벤트 500건 이상에 리로드 ${loads}회`);
});
