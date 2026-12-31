import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { config } from "../../../config/env.js";
import { logger } from "../../../infra/logger.js";
import { connectMongo, mongoClient } from "../../../infra/mongo.js";
import { connectMongoLog, mongoLogClient } from "../../../infra/mongoLog.js";
import { connectRedis, redisClient } from "../../../infra/redis.js";
import { playerActor, SYSTEM_ACTORS, writeAuditLog } from "../../../shared-kernel/auditLog.js";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";
import { masterDataCache } from "../../../shared-kernel/masterData/masterDataCache.js";
import { createSession, deleteSession } from "../../auth/infrastructure/sessionStore.js";
import { Economy } from "../../player/domain/economy.js";
import { Inventory } from "../../player/domain/inventory.js";
import { Player } from "../../player/domain/player.js";
import { MongoMailboxRepository } from "../../mailbox/infrastructure/mongoMailboxRepository.js";
import { MongoPlayerRepository } from "../../player/infrastructure/mongoPlayerRepository.js";
import { createServer } from "../../../server.js";

/**
 * gm_platform 연동(`/gm/*`) E2E 테스트 — 출석부 저장 API 3종(`save-attendance-def`/
 * `save-attendance-rewards`/`save-attendance-catchup-prices`), 카드 원형 저장 API
 * (`save-card-templates`), 등급 설정 저장 API(`save-grade-configs`), 강화 규칙 저장 API
 * (`save-enhancement-rules`), 스테이지 카드 드랍 저장 API(`save-stage-card-drops`), 스테이지
 * 설정 저장 API(`save-stage-configs`), 합성 규칙 저장 API(`save-synthesis-rules`), 재화/카드
 * 지급 API(`grant-mail`), 쿠폰/랜덤박스 로그 조회 API(`get-coupon-logs`/`get-random-box-logs`)
 * 검증을 다룬다. 다른 GM 조회 엔드포인트는 파라미터가 거의 없어
 * (마스터데이터 덤프/로그 조회) 검증 실패 경로 자체가 얇아 별도 테스트를 두지 않았다
 * (`17_GM_API.md` 참고). `GM_PLATFORM_API_KEY`가 `.env.test`에 없어도 돌아가도록
 * 그때는 테스트용 키를 채워 `X-API-Key` 헤더로 실어 보낸다.
 * @author trisakion
 * @modified 2026-10-01 trisakion 재화/카드 지급(POST /gm/grant-mail) 테스트 추가
 * @modified 2026-12-25 trisakion 카드 원형 삭제 거부를 참조처별로 검증하는 테스트 추가
 * @modified 2026-12-28 trisakion GM 지급 멱등 키(X-GM-Idempotency-Key) 테스트 추가
 * @modified 2026-12-28 trisakion 쿠폰/랜덤박스 로그 조회 테스트 추가
 */

let baseUrl: string;
let playerRepository: MongoPlayerRepository;
let httpServer: import("node:http").Server;
const createdDefIds: string[] = [];
const createdTemplateIds: string[] = [];
const createdPlayerIds: string[] = [];

before(async () => {
  config.gmPlatformApiKey ||= "gm-e2e-test-key";
  const db = await connectMongo();
  await connectMongoLog();
  await connectRedis();
  await masterDataCache.loadAll(db);

  playerRepository = new MongoPlayerRepository(db);
  httpServer = createServer(playerRepository, new MongoMailboxRepository(db), db).listen(0);
  await new Promise<void>(resolve => httpServer.once("listening", resolve));
  const { port } = httpServer.address() as AddressInfo;
  baseUrl = `http://127.0.0.1:${port}`;
});

after(async () => {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_DEFS).deleteMany({ defId: { $in: createdDefIds } });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).deleteMany({ defId: { $in: createdDefIds } });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).deleteMany({ defId: { $in: createdDefIds } });
  // 다른 테스트 파일이 같은 DB를 동시에 읽어 검사하므로, 참조하는 쪽부터 지워 중간 상태도 규칙에 맞게 둔다.
  await db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).deleteMany({ templateId: { $in: createdTemplateIds } });
  await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).deleteMany({ cardTemplateId: { $in: createdTemplateIds } });
  await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF).updateMany({ boxId: { $in: createdTemplateIds } }, { $set: { isActive: false } });
  await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL).deleteMany({ templateId: { $in: createdTemplateIds } });
  await db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF).deleteMany({ boxId: { $in: createdTemplateIds } });
  await db.collection(COLLECTIONS.MASTER_CARD_TEMPLATES).deleteMany({ templateId: { $in: createdTemplateIds } });
  await db.collection(COLLECTIONS.COUPON_REDEMPTIONS).deleteMany({ playerId: { $in: createdPlayerIds } });
  await db.collection(COLLECTIONS.ATTENDANCE_INSTANCES).deleteMany({ playerId: { $in: createdPlayerIds } });
  await db.collection(COLLECTIONS.MASTER_ENHANCEMENT_RULES).deleteMany({ minTargetEnhancementLevel: { $gte: 16, $lte: 20 } });
  await db.collection(COLLECTIONS.MASTER_STAGE_CONFIGS).deleteMany({ stageId: TEST_UNREFERENCED_STAGE_ID });
  await db.collection<{ _id: string }>(COLLECTIONS.PLAYERS).deleteMany({ _id: { $in: createdPlayerIds } });
  const logDb = mongoLogClient.db(config.mongoAppDatabaseLog);
  for (const collection of [COLLECTIONS.LOG_MAILBOX, COLLECTIONS.LOG_ATTENDANCE, COLLECTIONS.LOG_COUPON, COLLECTIONS.LOG_RANDOM_BOX])
    await logDb.collection(collection).deleteMany({ targetPlayerId: { $in: createdPlayerIds } });
  await logDb.collection(COLLECTIONS.STATS_DAILY_ACTIVE_PLAYERS).deleteMany({ playerId: { $in: createdPlayerIds } });
  await db.collection(COLLECTIONS.MAILBOX).deleteMany({ playerId: { $in: createdPlayerIds } });
  await new Promise(resolve => httpServer.close(resolve));
  await mongoClient.close();
  await mongoLogClient.close();
  await redisClient.quit();
});

/** 테스트 defId를 발급하고 정리 대상 목록에 등록한다. */
function nextDefId(): string {
  const defId = `gm-test-${randomUUID()}`;
  createdDefIds.push(defId);
  return defId;
}

/** 테스트 templateId를 발급하고 정리 대상 목록에 등록한다. */
function nextTemplateId(): string {
  const templateId = `gm-test-${randomUUID()}`;
  createdTemplateIds.push(templateId);
  return templateId;
}

/** GM 지급 테스트용 플레이어를 만들고 정리 대상 목록에 등록한다. */
async function createTestPlayer() {
  const playerId = randomUUID();
  const player = new Player(playerId, 0, "test", `test-${playerId}`, "테스트유저", "test@example.com", undefined, new Inventory([]), new Economy(0, 0, 0), 0);
  await playerRepository.create(player);
  createdPlayerIds.push(playerId);
  return playerId;
}

/**
 * 저장 API 테스트가 "이 컬렉션의 최종 상태"로 보낼 기준선을 구한다 — `save-card-templates`는
 * 전체 교체 방식이라, GM 조회 엔드포인트(캐시 경유, Change Stream 갱신이 비동기라 방금 쓴
 * 값이 아직 안 보일 수 있음)가 아니라 DB를 직접 읽어 항상 최신 상태를 기준으로 삼는다.
 */
async function currentCardTemplateRows() {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MASTER_CARD_TEMPLATES).find({}, { projection: { _id: 0 } }).toArray();
}

/** {@link currentCardTemplateRows}와 동일한 이유로 강화 규칙도 DB를 직접 읽어 기준선을 구한다. */
async function currentEnhancementRuleRows() {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MASTER_ENHANCEMENT_RULES).find({}, { projection: { _id: 0 } }).toArray();
}

/** {@link currentCardTemplateRows}와 동일한 이유로 등급 설정도 DB를 직접 읽어 기준선을 구한다. */
async function currentGradeConfigRows() {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MASTER_GRADE_CONFIGS).find({}, { projection: { _id: 0 } }).toArray();
}

/** {@link currentCardTemplateRows}와 동일한 이유로 스테이지 카드 드랍도 DB를 직접 읽어 기준선을 구한다. */
async function currentStageCardDropRows() {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).find({}, { projection: { _id: 0 } }).toArray();
}

/** {@link currentCardTemplateRows}와 동일한 이유로 스테이지 설정도 DB를 직접 읽어 기준선을 구한다. */
async function currentStageConfigRows() {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MASTER_STAGE_CONFIGS).find({}, { projection: { _id: 0 } }).toArray();
}

/** {@link currentCardTemplateRows}와 동일한 이유로 합성 규칙도 DB를 직접 읽어 기준선을 구한다. */
async function currentSynthesisRuleRows() {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MASTER_SYNTHESIS_RULES).find({}, { projection: { _id: 0 } }).toArray();
}

/** 기본값이 채워진 출석부 정의 저장 바디(개별 필드는 override로 덮어씀). 기본은 아직 시작 전인 EVENT. */
function buildDefBody(defId: string, override: Record<string, unknown> = {}) {
  return {
    defId,
    name: "GM 테스트 출석부",
    type: "EVENT",
    targetAudience: "ALL_USERS",
    maxRotationCount: 0,
    enrollableStart: new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    enrollableEnd: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString(),
    durationDays: 3,
    catchupMaxCount: 2,
    ...override,
  };
}

async function post(path: string, body: unknown, apiKey = config.gmPlatformApiKey, extraHeaders: Record<string, string> = {}) {
  const headers: Record<string, string> = { "Content-Type": "application/json", ...extraHeaders };
  if (apiKey) headers["X-API-Key"] = apiKey;

  const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers, body: JSON.stringify(body) });
  return { status: res.status, json: await res.json() };
}

const saveDef = (body: unknown) => post("/gm/save-attendance-def", body);
const saveRewards = (body: unknown) => post("/gm/save-attendance-rewards", body);
const saveCatchupPrices = (body: unknown) => post("/gm/save-attendance-catchup-prices", body);
const saveCardTemplates = (body: unknown) => post("/gm/save-card-templates", body);
const saveGradeConfigs = (body: unknown) => post("/gm/save-grade-configs", body);
const saveEnhancementRules = (body: unknown) => post("/gm/save-enhancement-rules", body);
const saveStageCardDrops = (body: unknown) => post("/gm/save-stage-card-drops", body);
const saveStageConfigs = (body: unknown) => post("/gm/save-stage-configs", body);
const saveSynthesisRules = (body: unknown) => post("/gm/save-synthesis-rules", body);
const grantMail = (body: unknown, headers?: Record<string, string>) => post("/gm/grant-mail", body, undefined, headers);

test("X-API-Key가 없거나 틀리면 UNAUTHORIZED(10001)", async () => {
  for (const apiKey of ["", "wrong-key", "x".repeat(config.gmPlatformApiKey!.length)]) {
    const { status, json } = await post("/gm/get-grade-configs", {}, apiKey);
    assert.equal(status, 401);
    assert.equal(json.result, 10001);
  }
});

test("서버에 GM_PLATFORM_API_KEY가 없으면 헤더와 무관하게 UNAUTHORIZED(10001)", async () => {
  const original = config.gmPlatformApiKey;
  try {
    for (const unset of [undefined, ""]) {
      config.gmPlatformApiKey = unset;
      for (const apiKey of ["", "any-key"]) {
        const { status, json } = await post("/gm/get-grade-configs", {}, apiKey);
        assert.equal(status, 401);
        assert.equal(json.result, 10001);
      }
    }
  } finally {
    config.gmPlatformApiKey = original;
  }
});

test("신규 출석부 정의 저장 성공", async () => {
  const defId = nextDefId();
  const { status, json } = await saveDef(buildDefBody(defId));

  assert.equal(status, 200);
  assert.equal(json.result, 0);
  assert.equal(json.data[0].defId, defId);
  assert.ok(json.data[0]._id);
});

test("RETURNING_USER인데 returningInactiveDays가 없으면 VALIDATION_FAILED(10000)", async () => {
  const { status, json } = await saveDef(buildDefBody(nextDefId(), { targetAudience: "RETURNING_USER" }));

  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("같은 defId로 신규 등록을 다시 시도하면 DEF_DUPLICATE(12007)", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);

  const second = await saveDef(buildDefBody(defId));
  assert.equal(second.status, 409);
  assert.equal(second.json.result, 12007);
});

test("GENERAL def 기간이 다른 GENERAL def와 겹치면 DEF_OVERLAP(12006)", async () => {
  // 시드 데이터(seedData.ts)의 GENERAL_LAUNCH_DEF_ID가 이미 1970~9998로 사실상 전 기간을
  // 점유하고 있어, 이 환경에서 새 GENERAL def는 어떤 기간을 넣어도 항상 겹친다.
  const { status, json } = await saveDef(buildDefBody(nextDefId(), { type: "GENERAL" }));

  assert.equal(status, 409);
  assert.equal(json.result, 12006);
});

test("이미 시작된 def는 수정 시도 시 DEF_LOCKED(12008)", async () => {
  const defId = nextDefId();
  const started = await saveDef(buildDefBody(defId, { enrollableStart: new Date(Date.now() - 60 * 60 * 1000).toISOString() }));
  assert.equal(started.status, 200);

  const update = await saveDef(buildDefBody(defId, { id: started.json.data[0]._id, name: "수정 시도" }));
  assert.equal(update.status, 409);
  assert.equal(update.json.result, 12008);
});

test("보상 저장 — 하루 단위로 저장하고 같은 일차를 다시 저장하면 그 일차만 통째로 교체된다", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);

  const day1 = await saveRewards({ defId, day: 1, gold: 100, diamond: 2, cardTemplateId: "N_01", cardCount: 1 });
  assert.equal(day1.status, 200);
  assert.deepEqual(day1.json.data.map((r: { itemType: string }) => r.itemType).sort(), ["card", "diamond", "gold"]);

  const day3 = await saveRewards({ defId, day: 3, gold: 300 });
  assert.equal(day3.json.data.length, 4);

  const replaced = await saveRewards({ defId, day: 1, enhancementStone: 5 });
  assert.equal(replaced.status, 200);
  const day1Rows = replaced.json.data.filter((r: { day: number }) => r.day === 1);
  assert.equal(day1Rows.length, 1);
  assert.equal(day1Rows[0].itemType, "enhancementStone");
  assert.equal(replaced.json.data.filter((r: { day: number }) => r.day === 3).length, 1);
});

test("보상 저장 — 수량을 전부 비우면 그 일차 보상이 삭제된다", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);
  assert.equal((await saveRewards({ defId, day: 2, gold: 50 })).json.data.length, 1);

  const cleared = await saveRewards({ defId, day: 2 });
  assert.equal(cleared.status, 200);
  assert.equal(cleared.json.data.length, 0);
});

test("보상 day가 1~durationDays 범위 밖이면 DEF_MISMATCH(12009)", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);

  for (const day of [0, 4]) {
    const { status, json } = await saveRewards({ defId, day, gold: 100 });
    assert.equal(status, 400);
    assert.equal(json.result, 12009);
  }
});

test("존재하지 않는 출석부의 보상 저장은 NOT_FOUND(12001), 시작된 출석부는 DEF_LOCKED(12008)", async () => {
  const missing = await saveRewards({ defId: `gm-test-missing-${randomUUID()}`, day: 1, gold: 100 });
  assert.equal(missing.status, 404);
  assert.equal(missing.json.result, 12001);

  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId, { enrollableStart: new Date(Date.now() - 60 * 60 * 1000).toISOString() }))).status, 200);
  const locked = await saveRewards({ defId, day: 1, gold: 100 });
  assert.equal(locked.status, 409);
  assert.equal(locked.json.result, 12008);
});

test("보상 입력 값이 잘못되면 VALIDATION_FAILED(10000) — 음수/소수 수량, 카드 원형만/장수만, 없는 원형", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);

  const invalidBodies = [
    { defId, day: 1, gold: -1 },
    { defId, day: 1, gold: 1.5 },
    { defId, day: 1, cardTemplateId: "N_01" },
    { defId, day: 1, cardCount: 1 },
    { defId, day: 1, cardTemplateId: "NO_SUCH_TEMPLATE", cardCount: 1 },
    { defId, gold: 100 },
  ];
  for (const body of invalidBodies) {
    const { status, json } = await saveRewards(body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(json.result, 10000, JSON.stringify(body));
  }
});

test("캐치업 가격 저장 — 회차 단위로 저장하고 같은 회차를 다시 저장하면 가격만 바뀐다", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);

  const first = await saveCatchupPrices({ defId, purchaseIndex: 2, price: 400 });
  assert.equal(first.status, 200);
  assert.equal(first.json.data.length, 1);

  await saveCatchupPrices({ defId, purchaseIndex: 1, price: 200 });
  const updated = await saveCatchupPrices({ defId, purchaseIndex: 2, price: 999 });
  assert.deepEqual(
    updated.json.data.map((r: { purchaseIndex: number; price: number }) => [r.purchaseIndex, r.price]),
    [[1, 200], [2, 999]],
  );
});

test("캐치업 회차가 1~catchupMaxCount 범위 밖이면 DEF_MISMATCH(12009), 가격이 음수/소수면 VALIDATION_FAILED(10000)", async () => {
  const defId = nextDefId();
  assert.equal((await saveDef(buildDefBody(defId))).status, 200);

  for (const purchaseIndex of [0, 3]) {
    const { status, json } = await saveCatchupPrices({ defId, purchaseIndex, price: 100 });
    assert.equal(status, 400);
    assert.equal(json.result, 12009);
  }
  for (const price of [-1, 1.5]) {
    const { status, json } = await saveCatchupPrices({ defId, purchaseIndex: 1, price });
    assert.equal(status, 400);
    assert.equal(json.result, 10000);
  }
});

test("아직 시작 전인 def의 defId를 바꾸면 기존 보상/캐치업 행의 defId도 따라 바뀐다", async () => {
  const oldDefId = nextDefId();
  const created = await saveDef(buildDefBody(oldDefId));
  assert.equal(created.status, 200);
  assert.equal((await saveRewards({ defId: oldDefId, day: 1, gold: 100 })).status, 200);
  assert.equal((await saveRewards({ defId: oldDefId, day: 3, gold: 300 })).status, 200);
  assert.equal((await saveCatchupPrices({ defId: oldDefId, purchaseIndex: 1, price: 200 })).status, 200);
  assert.equal((await saveCatchupPrices({ defId: oldDefId, purchaseIndex: 2, price: 400 })).status, 200);

  const newDefId = nextDefId();
  const updated = await saveDef(buildDefBody(newDefId, { id: created.json.data[0]._id, name: "이름 변경됨" }));
  assert.equal(updated.status, 200);
  assert.equal(updated.json.data[0].defId, newDefId);

  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  assert.equal(await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).countDocuments({ defId: oldDefId }), 0);
  assert.equal(await db.collection(COLLECTIONS.MASTER_ATTENDANCE_REWARDS).countDocuments({ defId: newDefId }), 2);
  assert.equal(await db.collection(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).countDocuments({ defId: oldDefId }), 0);
  assert.equal(await db.collection(COLLECTIONS.MASTER_ATTENDANCE_CATCHUP_PRICES).countDocuments({ defId: newDefId }), 2);
});

test("카드 원형 저장 — 신규 행 추가", async () => {
  const templateId = nextTemplateId();
  const existing = await currentCardTemplateRows();
  const payload = { data: [...existing, { templateId, grade: "N", element: "fire", baseAttack: 10, baseHp: 50 }] };

  const { status, json } = await saveCardTemplates(payload);
  assert.equal(status, 200);
  assert.equal(json.result, 0);
  const saved = json.data.find((row: { templateId: string }) => row.templateId === templateId);
  assert.ok(saved);
  assert.equal(saved.baseAttack, 10);
});

test("카드 원형 저장 — 기존 행 수정", async () => {
  const templateId = nextTemplateId();
  const base = await currentCardTemplateRows();
  const row = { templateId, grade: "R", element: "water", baseAttack: 20, baseHp: 80 };
  assert.equal((await saveCardTemplates({ data: [...base, row] })).status, 200);

  const existing = await currentCardTemplateRows();
  const replaced = existing.map(r => (r.templateId === templateId ? { ...row, baseAttack: 99 } : r));
  const { status, json } = await saveCardTemplates({ data: replaced });

  assert.equal(status, 200);
  assert.equal(json.data.find((r: { templateId: string }) => r.templateId === templateId).baseAttack, 99);
});

test("카드 원형 저장 — 참조 없는 행은 삭제된다", async () => {
  const templateId = nextTemplateId();
  const base = await currentCardTemplateRows();
  assert.equal((await saveCardTemplates({ data: [...base, { templateId, grade: "N", element: "grass", baseAttack: 10, baseHp: 50 }] })).status, 200);

  const withoutRow = (await currentCardTemplateRows()).filter(r => r.templateId !== templateId);
  const { status, json } = await saveCardTemplates({ data: withoutRow });

  assert.equal(status, 200);
  assert.ok(!json.data.some((r: { templateId: string }) => r.templateId === templateId));
});

test("카드 원형 저장 — 참조 중인 행을 빼면 REFERENCED_CANNOT_DELETE(10003)로 거부되고 아무것도 바뀌지 않는다", async () => {
  const templateId = nextTemplateId();
  const base = await currentCardTemplateRows();
  assert.equal((await saveCardTemplates({ data: [...base, { templateId, grade: "SR", element: "fire", baseAttack: 60, baseHp: 200 }] })).status, 200);

  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  await db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).insertOne({ stageId: TEST_STAGE_ID, templateId, weight: 1 });

  const beforeCount = await db.collection(COLLECTIONS.MASTER_CARD_TEMPLATES).countDocuments();
  const withoutRow = (await currentCardTemplateRows()).filter(r => r.templateId !== templateId);
  const { status, json } = await saveCardTemplates({ data: withoutRow });

  assert.equal(status, 409);
  assert.equal(json.result, 10003);
  assert.equal(await db.collection(COLLECTIONS.MASTER_CARD_TEMPLATES).countDocuments(), beforeCount);

  await db.collection(COLLECTIONS.MASTER_STAGE_CARD_DROPS).deleteOne({ stageId: TEST_STAGE_ID, templateId });
});

/** 새 카드 원형 하나를 저장하고 templateId를 반환한다. */
async function createTestTemplate() {
  const templateId = nextTemplateId();
  const row = { templateId, grade: "SR", element: "fire", baseAttack: 60, baseHp: 200 };
  assert.equal((await saveCardTemplates({ data: [...(await currentCardTemplateRows()), row] })).status, 200);
  return templateId;
}

/** 해당 원형만 뺀 전체를 저장해 삭제를 시도한다. */
async function tryDeleteTemplate(templateId: string) {
  return saveCardTemplates({ data: (await currentCardTemplateRows()).filter(r => r.templateId !== templateId) });
}

/** 카드 원형을 첨부한 우편 문서(기본은 미수령/미삭제/미만료). */
function buildCardMail(playerId: string, templateId: string, override: Record<string, unknown> = {}) {
  return {
    _id: randomUUID(), playerId, title: "테스트 우편", attachments: { cardTemplateIds: [templateId] },
    sourceType: "test", sourceId: randomUUID(), createdAt: new Date(), expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    claimedAt: null, deletedAt: null, ...override,
  };
}

/** 카드 원형을 첨부한 쿠폰 사용 기록(기본은 우편 발송 전). */
function buildCardCoupon(playerId: string, templateId: string, override: Record<string, unknown> = {}) {
  return {
    _id: randomUUID(), playerId, code: "TEST", attachments: { cardTemplateIds: [templateId] },
    reservedAt: new Date(), mailGrantedAt: null, confirmedAt: null, ...override,
  };
}

/** 카드 원형이 보상 스냅샷에 든 출석부 인스턴스(기본은 진행 중). */
function buildCardAttendance(playerId: string, templateId: string, override: Record<string, unknown> = {}) {
  return {
    _id: randomUUID(), playerId, defId: templateId, type: "EVENT", status: "ACTIVE",
    snapshot: { durationDays: 3, catchupMaxCount: 0, rewards: [{ day: 3, itemType: "card", amount: 1, cardTemplateId: templateId }], catchupPrices: [] },
    ...override,
  };
}

/** 문서 하나를 넣고, 그 문서를 지우는 함수를 반환한다. */
async function insertReference(collection: string, doc: Record<string, unknown>) {
  const target = mongoClient.db(process.env.MONGO_APP_DATABASE).collection<Record<string, unknown>>(collection);
  const { insertedId } = await target.insertOne(doc);
  return () => target.deleteOne({ _id: insertedId });
}

const CARD_TEMPLATE_REFERENCES: Array<{ name: string; insert: (templateId: string) => Promise<() => Promise<unknown>> }> = [
  {
    name: "플레이어 보유 카드",
    insert: async templateId => {
      const players = mongoClient.db(process.env.MONGO_APP_DATABASE).collection<{ _id: string; inventory: unknown[] }>(COLLECTIONS.PLAYERS);
      const _id = await createTestPlayer();
      await players.updateOne({ _id }, { $set: { inventory: [{ cardId: randomUUID(), templateId, level: 1, exp: 0, enhancementLevel: 0 }] } });
      return () => players.updateOne({ _id }, { $set: { inventory: [] } });
    },
  },
  { name: "출석 보상", insert: templateId => insertReference(COLLECTIONS.MASTER_ATTENDANCE_REWARDS, { defId: templateId, day: 1, itemType: "card", amount: 1, cardTemplateId: templateId }) },
  {
    name: "커스텀 랜덤박스 풀",
    insert: async templateId => {
      const removeDef = await insertReference(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF, { boxId: templateId, name: "테스트 상자", diamondCost: 0, isActive: false });
      const removePool = await insertReference(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL, { boxId: templateId, templateId, weight: 1 });
      return async () => {
        await removePool();
        await removeDef();
      };
    },
  },
  { name: "미수령 우편", insert: async templateId => insertReference(COLLECTIONS.MAILBOX, buildCardMail(await createTestPlayer(), templateId)) },
  { name: "우편 발송 전 쿠폰 기록", insert: async templateId => insertReference(COLLECTIONS.COUPON_REDEMPTIONS, buildCardCoupon(await createTestPlayer(), templateId)) },
  { name: "진행 중 출석부 스냅샷", insert: async templateId => insertReference(COLLECTIONS.ATTENDANCE_INSTANCES, buildCardAttendance(await createTestPlayer(), templateId)) },
];

for (const { name, insert } of CARD_TEMPLATE_REFERENCES) {
  test(`카드 원형 저장 — 참조 중이면 삭제 거부(10003), 참조가 없어지면 삭제: ${name}`, async () => {
    const templateId = await createTestTemplate();
    const removeReference = await insert(templateId);
    try {
      const { status, json } = await tryDeleteTemplate(templateId);
      assert.equal(status, 409);
      assert.equal(json.result, 10003);
      assert.ok((await currentCardTemplateRows()).some(r => r.templateId === templateId));
    } finally {
      await removeReference();
    }
    assert.equal((await tryDeleteTemplate(templateId)).status, 200);
    assert.ok(!(await currentCardTemplateRows()).some(r => r.templateId === templateId));
  });
}

test("카드 원형 저장 — 더 이상 카드를 지급하지 않는 우편/쿠폰/출석부 기록은 삭제를 막지 않는다", async () => {
  const templateId = await createTestTemplate();
  const playerId = await createTestPlayer();
  const past = new Date(Date.now() - 60 * 60 * 1000);
  await insertReference(COLLECTIONS.MAILBOX, buildCardMail(playerId, templateId, { claimedAt: past }));
  await insertReference(COLLECTIONS.MAILBOX, buildCardMail(playerId, templateId, { deletedAt: past }));
  await insertReference(COLLECTIONS.MAILBOX, buildCardMail(playerId, templateId, { expiresAt: past }));
  await insertReference(COLLECTIONS.COUPON_REDEMPTIONS, buildCardCoupon(playerId, templateId, { mailGrantedAt: past }));
  await insertReference(COLLECTIONS.ATTENDANCE_INSTANCES, buildCardAttendance(playerId, templateId, { status: "COMPLETED" }));

  assert.equal((await tryDeleteTemplate(templateId)).status, 200);
  assert.ok(!(await currentCardTemplateRows()).some(r => r.templateId === templateId));
});

// 삭제 시도 뒤 실제로 카드를 받아 본다 — 원형이 지워졌다면 GET /player/me가 500이 된다.
for (const source of ["커스텀 랜덤박스 뽑기", "우편 수령"] as const) {
  test(`카드 원형 삭제 시도 후 카드를 받아도 GET /player/me가 정상 응답한다: ${source}`, async () => {
    const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
    const templateId = await createTestTemplate();
    const playerId = await createTestPlayer();
    let path: string;
    if (source === "우편 수령") {
      const mail = buildCardMail(playerId, templateId);
      await insertReference(COLLECTIONS.MAILBOX, mail);
      path = `/mailbox/${mail._id}/claim`;
    } else {
      const boxDefs = db.collection(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_DEF);
      await boxDefs.insertOne({ boxId: templateId, name: "테스트 상자", diamondCost: 0, isActive: false });
      await insertReference(COLLECTIONS.MASTER_RANDOM_BOX_CUSTOM_POOL, { boxId: templateId, templateId, weight: 1 });
      await boxDefs.updateOne({ boxId: templateId }, { $set: { isActive: true } });
      path = `/random-box/custom/${templateId}/draw`;
    }

    const deletion = await tryDeleteTemplate(templateId);
    await masterDataCache.loadAll(db); // 서버에서는 Change Stream 워처가 하는 일
    const token = await createSession(playerId);
    try {
      const Cookie = `sessionToken=${token}`;
      assert.equal((await post(path, {}, undefined, { Cookie })).status, 200);
      const me = await fetch(`${baseUrl}/player/me`, { headers: { Cookie } });
      assert.equal(me.status, 200, "GET /player/me");
      const { inventory } = (await me.json()) as { inventory: Array<{ templateId: string }> };
      assert.deepEqual(inventory.map(card => card.templateId), [templateId]);
      assert.equal(deletion.json.result, 10003);
    } finally {
      await deleteSession(token);
    }
  });
}

test("카드 원형 저장 — payload 내 templateId 중복이면 VALIDATION_FAILED(10000)", async () => {
  const templateId = nextTemplateId();
  const row = { templateId, grade: "N", element: "fire", baseAttack: 10, baseHp: 50 };
  const { status, json } = await saveCardTemplates({ data: [row, row] });

  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("카드 원형 저장 — 행 형식이 잘못되면 VALIDATION_FAILED(10000)", async () => {
  const invalidRows = [
    { templateId: "", grade: "N", element: "fire", baseAttack: 10, baseHp: 50 },
    { templateId: nextTemplateId(), grade: "X", element: "fire", baseAttack: 10, baseHp: 50 },
    { templateId: nextTemplateId(), grade: "N", element: "lava", baseAttack: 10, baseHp: 50 },
    { templateId: nextTemplateId(), grade: "N", element: "fire", baseAttack: 0, baseHp: 50 },
    { templateId: nextTemplateId(), grade: "N", element: "fire", baseAttack: 10, baseHp: 0 },
    { templateId: nextTemplateId(), grade: "N", element: "fire", baseAttack: 1.5, baseHp: 50 },
  ];
  for (const row of invalidRows) {
    const { status, json } = await saveCardTemplates({ data: [row] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }
});

// 등급 설정은 grade가 Grade 타입 자체로 고정된 4종 리터럴(N/R/SR/SSR)이라 카드 원형/강화
// 규칙과 달리 행을 추가/삭제할 수 없다 — payload가 이 4종을 정확히 하나씩 포함하는지만
// 검증하는 순수 upsert다. 실제 값(다른 컨텍스트가 강화/합성/레벨업마다 참조하는 등급별
// 성장 상한)을 바꾸는 테스트는 두지 않는다 — upsert의 write 경로 자체는 카드 원형/강화
// 규칙 저장 테스트가 이미 같은 $set 패턴으로 검증했으므로, 여기서는 이 API에서만 새로
// 생긴 검증 로직(4종 집합 일치)만 다룬다.
test("등급 설정 저장 — 현재 값 그대로 재저장하면 4종이 그대로 반환된다", async () => {
  const base = await currentGradeConfigRows();
  const { status, json } = await saveGradeConfigs({ data: base });

  assert.equal(status, 200);
  assert.equal(json.result, 0);
  assert.equal(json.data.length, 4);
  assert.deepEqual(json.data.map((r: { grade: string }) => r.grade).sort(), ["N", "R", "SR", "SSR"]);
});

test("등급 설정 저장 — 4종 중 하나라도 빠지면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentGradeConfigRows();
  const missingOne = base.filter(r => r.grade !== "SSR");

  const { status, json } = await saveGradeConfigs({ data: missingOne });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("등급 설정 저장 — 알 수 없는 등급이 섞이면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentGradeConfigRows();
  const withUnknown = [...base, { grade: "UR", maxLevel: 100, maxEnhancementLevel: 20 }];

  const { status, json } = await saveGradeConfigs({ data: withUnknown });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("등급 설정 저장 — grade가 중복되면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentGradeConfigRows();
  const duplicated = [...base, base[0]];

  const { status, json } = await saveGradeConfigs({ data: duplicated });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("등급 설정 저장 — 행 형식이 잘못되면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentGradeConfigRows();
  const invalidPayloads = [
    base.map(r => (r.grade === "N" ? { ...r, maxLevel: 0 } : r)),
    base.map(r => (r.grade === "N" ? { ...r, maxLevel: 1.5 } : r)),
    base.map(r => (r.grade === "N" ? { ...r, maxEnhancementLevel: -1 } : r)),
    base.map(r => (r.grade === "N" ? { ...r, maxEnhancementLevel: 1.5 } : r)),
  ];
  for (const rows of invalidPayloads) {
    const { status, json } = await saveGradeConfigs({ data: rows });
    assert.equal(status, 400, JSON.stringify(rows));
    assert.equal(json.result, 10000, JSON.stringify(rows));
  }
});

// 강화 규칙은 카드 원형과 달리 다른 컬렉션이 참조하지 않아 삭제 가드가 없다 — 그래서 테스트도
// 실제 시드 구간(1~15)을 건드리지 않고 전용 테스트 구간(16~20)만 추가/수정/삭제하며, 검증
// 실패 케이스는 전체가 거부되므로 DB가 바뀌지 않는다. 혹시 어떤 테스트가 중간에 실패해도
// 이후 테스트/다른 파일에 영향이 없도록 마지막에 원래 상태로 복원한다.
const TEST_RULE_MIN = 16;
const TEST_RULE_MAX = 20;

test("강화 규칙 저장 — 신규 구간 추가", async () => {
  const base = await currentEnhancementRuleRows();
  const row = { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 };

  try {
    const { status, json } = await saveEnhancementRules({ data: [...base, row] });
    assert.equal(status, 200);
    const saved = json.data.find((r: { minTargetEnhancementLevel: number }) => r.minTargetEnhancementLevel === TEST_RULE_MIN);
    assert.ok(saved);
    assert.equal(saved.successRate, 0.5);
  } finally {
    await saveEnhancementRules({ data: base });
  }
});

test("강화 규칙 저장 — 기존 구간 수정", async () => {
  const base = await currentEnhancementRuleRows();
  const row = { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 };

  try {
    assert.equal((await saveEnhancementRules({ data: [...base, row] })).status, 200);
    const { status, json } = await saveEnhancementRules({ data: [...base, { ...row, successRate: 0.9 }] });
    assert.equal(status, 200);
    assert.equal(json.data.find((r: { minTargetEnhancementLevel: number }) => r.minTargetEnhancementLevel === TEST_RULE_MIN).successRate, 0.9);
  } finally {
    await saveEnhancementRules({ data: base });
  }
});

test("강화 규칙 저장 — payload에서 빠진 구간은 삭제된다", async () => {
  const base = await currentEnhancementRuleRows();
  const row = { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 };
  assert.equal((await saveEnhancementRules({ data: [...base, row] })).status, 200);

  const { status, json } = await saveEnhancementRules({ data: base });
  assert.equal(status, 200);
  assert.ok(!json.data.some((r: { minTargetEnhancementLevel: number }) => r.minTargetEnhancementLevel === TEST_RULE_MIN));
});

test("강화 규칙 저장 — minTargetEnhancementLevel 중복이면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentEnhancementRuleRows();
  const row = { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 };

  const { status, json } = await saveEnhancementRules({ data: [...base, row, row] });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("강화 규칙 저장 — 구간이 겹치면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentEnhancementRuleRows();
  const rowA = { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 };
  const rowB = { minTargetEnhancementLevel: 19, maxTargetEnhancementLevel: 25, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 };

  const { status, json } = await saveEnhancementRules({ data: [...base, rowA, rowB] });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("강화 규칙 저장 — 행 형식이 잘못되면 VALIDATION_FAILED(10000)", async () => {
  const invalidRows = [
    { minTargetEnhancementLevel: 1.5, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 },
    { minTargetEnhancementLevel: TEST_RULE_MAX, maxTargetEnhancementLevel: TEST_RULE_MIN, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 },
    { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 1.1, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: 5 },
    { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: -0.1, goldMultiplier: 1000, stoneCost: 5 },
    { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: -1, stoneCost: 5 },
    { minTargetEnhancementLevel: TEST_RULE_MIN, maxTargetEnhancementLevel: TEST_RULE_MAX, successRate: 0.5, destroyOnFailChance: 0, goldMultiplier: 1000, stoneCost: -1 },
  ];
  for (const row of invalidRows) {
    const { status, json } = await saveEnhancementRules({ data: [row] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }
});

// 스테이지 카드 드랍은 카드 원형과 같은 전체 교체 방식이지만(다른 컬렉션이 이 행 자체를
// ID로 참조하지 않아) 삭제 가드는 없다. 자연키는 (stageId, templateId) 복합키인데, 시드
// 데이터가 이미 모든 스테이지×카드 원형 조합을 채우고 있어(seedData.ts의
// buildCardDropRules()) 강화 규칙(전용 구간 16~20)처럼 건드려도 안전한 여분 조합이 없다.
// 그래서 실제 조합 하나(stageId=1, N_01)를 바꾸는 테스트는 항상 finally에서 원래 값으로
// 복원한다. 새 카드 원형을 만들어 곧바로 참조하는 방식은 쓰지 않는다 — FK 검증이 보는
// masterDataCache는 Change Stream 갱신이 비동기라 방금 만든 원형이 아직 캐시에 안 보일
// 수 있기 때문(다른 GM 조회 엔드포인트의 캐시 지연과 동일 이유).
const TEST_STAGE_ID = 1;
const TEST_TEMPLATE_ID = "N_01";

test("스테이지 카드 드랍 저장 — upsert로 기존 값이 바뀐다", async () => {
  const base = await currentStageCardDropRows();
  const original = base.find(r => r.stageId === TEST_STAGE_ID && r.templateId === TEST_TEMPLATE_ID);
  assert.ok(original, "시드 데이터에 stageId=1/N_01 조합이 있어야 한다");

  try {
    const changed = base.map(r => (r.stageId === TEST_STAGE_ID && r.templateId === TEST_TEMPLATE_ID ? { ...r, weight: 12345 } : r));
    const { status, json } = await saveStageCardDrops({ data: changed });

    assert.equal(status, 200);
    assert.equal(json.data.find((r: { stageId: number; templateId: string }) => r.stageId === TEST_STAGE_ID && r.templateId === TEST_TEMPLATE_ID).weight, 12345);
  } finally {
    await saveStageCardDrops({ data: base });
  }
});

test("스테이지 카드 드랍 저장 — payload에서 빠진 행은 삭제된다(참조 가드 없음)", async () => {
  const base = await currentStageCardDropRows();
  const withoutRow = base.filter(r => !(r.stageId === TEST_STAGE_ID && r.templateId === TEST_TEMPLATE_ID));

  try {
    const { status, json } = await saveStageCardDrops({ data: withoutRow });
    assert.equal(status, 200);
    assert.ok(!json.data.some((r: { stageId: number; templateId: string }) => r.stageId === TEST_STAGE_ID && r.templateId === TEST_TEMPLATE_ID));
  } finally {
    await saveStageCardDrops({ data: base });
  }
});

test("스테이지 카드 드랍 저장 — (stageId, templateId) 중복이면 VALIDATION_FAILED(10000)", async () => {
  const row = { stageId: TEST_STAGE_ID, templateId: TEST_TEMPLATE_ID, weight: 1 };
  const { status, json } = await saveStageCardDrops({ data: [row, row] });

  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("스테이지 카드 드랍 저장 — 존재하지 않는 stageId/templateId를 참조하면 VALIDATION_FAILED(10000)", async () => {
  const invalidRows = [
    { stageId: 999999, templateId: TEST_TEMPLATE_ID, weight: 1 },
    { stageId: TEST_STAGE_ID, templateId: "NO_SUCH_TEMPLATE", weight: 1 },
  ];
  for (const row of invalidRows) {
    const { status, json } = await saveStageCardDrops({ data: [row] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }
});

test("스테이지 카드 드랍 저장 — 행 형식이 잘못되면 VALIDATION_FAILED(10000)", async () => {
  const invalidRows = [
    { stageId: 0, templateId: TEST_TEMPLATE_ID, weight: 1 },
    { stageId: 1.5, templateId: TEST_TEMPLATE_ID, weight: 1 },
    { stageId: TEST_STAGE_ID, templateId: "", weight: 1 },
    { stageId: TEST_STAGE_ID, templateId: TEST_TEMPLATE_ID, weight: 0 },
    { stageId: TEST_STAGE_ID, templateId: TEST_TEMPLATE_ID, weight: -1 },
  ];
  for (const row of invalidRows) {
    const { status, json } = await saveStageCardDrops({ data: [row] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }
});

// 스테이지 설정도 카드 원형과 같은 전체 교체 방식 + 삭제 가드 조합이다. 자연키는 stageId
// 단일 필드. 시드 데이터가 이미 1~100 전 스테이지를 채우고 있어(seedData.ts의
// buildStageConfigs()) 실제 스테이지(stageId=1)를 건드리는 업서트/삭제-차단 테스트는 항상
// finally에서 원래 값으로 복원하거나 애초에 거부돼 아무것도 안 바뀐다. "삭제가 실제로
// 허용되는" 경로는 시드 범위 밖의 미사용 stageId(999998)를 새로 만들어 카드 드랍이 전혀
// 참조하지 않는 상태로 지웠다 복원한다 — masterDataCache 캐시 지연 문제가 없는 이유는
// 이 저장 함수가 FK 검증을 캐시가 아니라 DB에서 직접 하기 때문(스테이지 카드 드랍 저장과
// 반대 방향).
const TEST_STAGE_CONFIG_ID = 1;
const TEST_UNREFERENCED_STAGE_ID = 999998;

/** 미사용 stageId로 새 스테이지 설정 행을 만들 때 쓰는 유효한 기본값. */
function buildStageConfigRow(stageId: number, override: Record<string, unknown> = {}) {
  return {
    stageId,
    monsterHp: 100,
    monsterAttack: 10,
    monsterDefense: 5,
    monsterElement: "fire",
    rewardGold: 10,
    rewardExp: 5,
    enhancementStoneDropRate: 0.5,
    enhancementStoneMin: 1,
    enhancementStoneMax: 2,
    farmRewardRate: 0.5,
    cardDropRateFirstClear: 0.3,
    cardDropRateFarm: 0.15,
    ...override,
  };
}

test("스테이지 설정 저장 — upsert로 기존 값이 바뀐다", async () => {
  const base = await currentStageConfigRows();
  const original = base.find(r => r.stageId === TEST_STAGE_CONFIG_ID);
  assert.ok(original, "시드 데이터에 stageId=1이 있어야 한다");

  try {
    const changed = base.map(r => (r.stageId === TEST_STAGE_CONFIG_ID ? { ...r, monsterHp: 999999 } : r));
    const { status, json } = await saveStageConfigs({ data: changed });

    assert.equal(status, 200);
    assert.equal(json.data.find((r: { stageId: number }) => r.stageId === TEST_STAGE_CONFIG_ID).monsterHp, 999999);
  } finally {
    await saveStageConfigs({ data: base });
  }
});

test("스테이지 설정 저장 — 카드 드랍이 참조 중인 stageId를 빼면 REFERENCED_CANNOT_DELETE(10003)", async () => {
  const base = await currentStageConfigRows();
  const withoutRow = base.filter(r => r.stageId !== TEST_STAGE_CONFIG_ID);

  const { status, json } = await saveStageConfigs({ data: withoutRow });
  assert.equal(status, 409);
  assert.equal(json.result, 10003);

  const after = await currentStageConfigRows();
  assert.ok(after.some(r => r.stageId === TEST_STAGE_CONFIG_ID), "거부됐으니 원본 행이 그대로 남아있어야 한다");
});

test("스테이지 설정 저장 — 카드 드랍 참조가 없는 stageId는 실제로 삭제된다", async () => {
  const base = await currentStageConfigRows();

  try {
    const created = await saveStageConfigs({ data: [...base, buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID)] });
    assert.equal(created.status, 200);
    assert.ok(created.json.data.some((r: { stageId: number }) => r.stageId === TEST_UNREFERENCED_STAGE_ID));

    const deleted = await saveStageConfigs({ data: base });
    assert.equal(deleted.status, 200);
    assert.ok(!deleted.json.data.some((r: { stageId: number }) => r.stageId === TEST_UNREFERENCED_STAGE_ID));
  } finally {
    await saveStageConfigs({ data: base });
  }
});

test("스테이지 설정 저장 — stageId 중복이면 VALIDATION_FAILED(10000)", async () => {
  const row = buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID);
  const { status, json } = await saveStageConfigs({ data: [row, row] });

  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("스테이지 설정 저장 — 행 형식/범위가 잘못되면 VALIDATION_FAILED(10000)", async () => {
  const invalidRows = [
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { stageId: 0 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { monsterHp: 0 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { monsterAttack: 0 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { monsterDefense: -1 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { monsterElement: "dark" }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { rewardGold: -1 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { rewardExp: -1 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { enhancementStoneDropRate: 1.5 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { enhancementStoneMin: 5, enhancementStoneMax: 2 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { farmRewardRate: -0.1 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { cardDropRateFirstClear: 1.1 }),
    buildStageConfigRow(TEST_UNREFERENCED_STAGE_ID, { cardDropRateFarm: -0.1 }),
  ];
  for (const row of invalidRows) {
    const { status, json } = await saveStageConfigs({ data: [row] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }
});

// 합성 규칙은 등급 설정과 같은 이유(고정된 리터럴 집합)로 순수 upsert다 — gradeUpgrade는
// sourceGrade N/R/SR 각 하나씩(SSR은 더 승급할 상위 등급이 없어 제외), enhanceMaterial은
// 싱글턴 1행, 합쳐서 항상 정확히 4행이어야 한다. resultGrade는 GAME_DESIGN.md 3절의 고정
// 순서(N→R→R→SR→SR→SSR)를 벗어나면 거부된다(2026-09-30 AskUserQuestion으로 확정).
function findGradeUpgradeRow(rows: Array<Record<string, unknown>>, sourceGrade: string) {
  return rows.find(r => r.type === "gradeUpgrade" && r.sourceGrade === sourceGrade);
}

test("합성 규칙 저장 — 현재 값 그대로 재저장하면 4행이 그대로 반환된다", async () => {
  const base = await currentSynthesisRuleRows();
  const { status, json } = await saveSynthesisRules({ data: base });

  assert.equal(status, 200);
  assert.equal(json.result, 0);
  assert.equal(json.data.length, 4);
  assert.deepEqual(
    json.data.filter((r: { type: string }) => r.type === "gradeUpgrade").map((r: { sourceGrade: string }) => r.sourceGrade).sort(),
    ["N", "R", "SR"],
  );
  assert.equal(json.data.filter((r: { type: string }) => r.type === "enhanceMaterial").length, 1);
});

test("합성 규칙 저장 — upsert로 기존 값이 바뀐다", async () => {
  const base = await currentSynthesisRuleRows();

  try {
    const changed = base.map(r => (r.type === "gradeUpgrade" && r.sourceGrade === "N" ? { ...r, successRate: 0.42 } : r));
    const { status, json } = await saveSynthesisRules({ data: changed });

    assert.equal(status, 200);
    assert.equal(findGradeUpgradeRow(json.data, "N")?.successRate, 0.42);
  } finally {
    await saveSynthesisRules({ data: base });
  }
});

test("합성 규칙 저장 — gradeUpgrade sourceGrade 하나(N/R/SR)라도 빠지면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentSynthesisRuleRows();
  const missingN = base.filter(r => !(r.type === "gradeUpgrade" && r.sourceGrade === "N"));

  const { status, json } = await saveSynthesisRules({ data: missingN });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("합성 규칙 저장 — enhanceMaterial 행이 0개/2개면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentSynthesisRuleRows();
  const gradeUpgradeOnly = base.filter(r => r.type !== "enhanceMaterial");
  const enhanceMaterialRow = base.find(r => r.type === "enhanceMaterial");

  const zero = await saveSynthesisRules({ data: gradeUpgradeOnly });
  assert.equal(zero.status, 400);
  assert.equal(zero.json.result, 10000);

  const two = await saveSynthesisRules({ data: [...base, enhanceMaterialRow] });
  assert.equal(two.status, 400);
  assert.equal(two.json.result, 10000);
});

test("합성 규칙 저장 — sourceGrade가 중복되면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentSynthesisRuleRows();
  const nRow = findGradeUpgradeRow(base, "N")!;
  const duplicated = [...base.filter(r => !(r.type === "gradeUpgrade" && r.sourceGrade === "R")), nRow];

  const { status, json } = await saveSynthesisRules({ data: duplicated });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("합성 규칙 저장 — resultGrade가 고정 순서(N→R, R→SR, SR→SSR)와 다르면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentSynthesisRuleRows();
  const wrongOrder = base.map(r => (r.type === "gradeUpgrade" && r.sourceGrade === "N" ? { ...r, resultGrade: "SSR" } : r));

  const { status, json } = await saveSynthesisRules({ data: wrongOrder });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("합성 규칙 저장 — 행 형식이 잘못되면 VALIDATION_FAILED(10000)", async () => {
  const base = await currentSynthesisRuleRows();
  const nRow = findGradeUpgradeRow(base, "N")!;
  const enhanceRow = base.find(r => r.type === "enhanceMaterial")!;
  const otherRows = base.filter(r => r !== nRow && r !== enhanceRow);

  const invalidGradeUpgradeRows = [
    { ...nRow, sourceGrade: "X" },
    { ...nRow, resultGrade: "X" },
    { ...nRow, materialCount: 0 },
    { ...nRow, materialCount: 1.5 },
    { ...nRow, successRate: 1.1 },
    { ...nRow, successRate: -0.1 },
  ];
  for (const row of invalidGradeUpgradeRows) {
    const { status, json } = await saveSynthesisRules({ data: [...otherRows, row, enhanceRow] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }

  const invalidEnhanceMaterialRows = [
    { ...enhanceRow, materialCount: 0 },
    { ...enhanceRow, materialCount: 1.5 },
    { ...enhanceRow, goldCost: -1 },
    { ...enhanceRow, goldCost: 1.5 },
  ];
  for (const row of invalidEnhanceMaterialRows) {
    const { status, json } = await saveSynthesisRules({ data: [...otherRows, nRow, row] });
    assert.equal(status, 400, JSON.stringify(row));
    assert.equal(json.result, 10000, JSON.stringify(row));
  }

  const { status, json } = await saveSynthesisRules({ data: [...otherRows, nRow, { type: "unknown", materialCount: 1 }] });
  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

// 재화/카드 지급(grant-mail)은 Mailbox를 경유하므로, 실제 지급 반영 여부는 응답이 아니라
// player_mailbox 문서(sourceType="gm_grant")와 그 안의 attachments로 확인한다. 감사 로그는
// sendMail()이 남기는 log_mailbox의 "send" 액션을 수신자(targetPlayerId)로 찾아 확인한다.
async function findGmGrantMail(playerId: string) {
  const db = mongoClient.db(process.env.MONGO_APP_DATABASE);
  return db.collection(COLLECTIONS.MAILBOX).findOne({ playerId, sourceType: "gm_grant" });
}

async function findGmGrantAuditLog(playerId: string) {
  return mongoLogClient
    .db(config.mongoAppDatabaseLog)
    .collection(COLLECTIONS.LOG_MAILBOX)
    .findOne({ targetPlayerId: playerId, action: "send" });
}

test("GM 지급 — 골드+카드를 보내면 우편으로 들어가고 감사 로그에 운영자/승인자/실행 ID와 사유가 남는다", async () => {
  const playerId = await createTestPlayer();
  const { status, json } = await grantMail(
    { playerId, gold: 500, itemType: "card", itemId: "N_01", quantity: 2, reason: "버그 보상" },
    { "X-GM-Operator-Id": "op-1", "X-GM-Approver-Id": "ap-2", "X-GM-Execution-Id": "ex-3" },
  );

  assert.equal(status, 200);
  assert.equal(json.result, 0);

  const mail = await findGmGrantMail(playerId);
  assert.ok(mail);
  assert.equal(mail!.attachments.gold, 500);
  assert.deepEqual(mail!.attachments.cardTemplateIds, ["N_01", "N_01"]);

  const log = await findGmGrantAuditLog(playerId);
  assert.ok(log, "감사 로그가 남아있어야 한다");
  assert.equal(log!.actorType, "GM");
  assert.equal(log!.actorId, "op-1");
  assert.equal(log!.changes.reason, "버그 보상");
  assert.equal(log!.changes.approverId, "ap-2");
  assert.equal(log!.changes.executionId, "ex-3");
});

test("GM 지급 — 운영자 헤더가 없거나 비어 있으면 GM_UNKNOWN으로 남기고 경고한다", async t => {
  const warn = t.mock.method(logger, "warn");
  for (const headers of [undefined, { "X-GM-Operator-Id": " " }]) {
    warn.mock.resetCalls();
    const playerId = await createTestPlayer();
    const { status } = await grantMail({ playerId, gold: 100, reason: "테스트" }, headers);
    assert.equal(status, 200);

    const log = await findGmGrantAuditLog(playerId);
    assert.deepEqual([log!.actorType, log!.actorId], ["GM", "GM_UNKNOWN"]);
    assert.equal("approverId" in log!.changes, false);
    assert.equal("executionId" in log!.changes, false);
    assert.equal(warn.mock.calls.filter(c => String(c.arguments[0]).includes("X-GM-Operator-Id")).length, 1);
  }
});

test("GM 지급 — 본문으로 보낸 행위자 정보는 무시한다", async () => {
  const forged = {
    actorType: "PLAYER", actorId: "forged", targetPlayerId: "forged", operatorId: "forged", operator_id: "forged",
    approverId: "forged", executionId: "forged", "X-GM-Operator-Id": "forged", "X-GM-Approver-Id": "forged", actor: { actorType: "SYSTEM", actorId: "forged" },
  };
  for (const [headers, expected] of [[undefined, "GM_UNKNOWN"], [{ "X-GM-Operator-Id": "op-1" }, "op-1"]] as const) {
    const playerId = await createTestPlayer();
    const { status } = await grantMail({ playerId, gold: 100, reason: "테스트", ...forged }, headers);
    assert.equal(status, 200);

    const log = await findGmGrantAuditLog(playerId);
    assert.deepEqual([log!.actorType, log!.actorId, log!.targetPlayerId], ["GM", expected, playerId]);
    assert.ok(!JSON.stringify(log).includes("forged"), JSON.stringify(log));
  }
});

test("우편 로그 조회 — 행위자가 GM이어도 받은 플레이어로 조회된다", async () => {
  const playerId = await createTestPlayer();
  await grantMail({ playerId, gold: 100, reason: "테스트" }, { "X-GM-Operator-Id": "op-1" });

  const { status, json } = await post("/gm/get-mailbox-logs", { playerId });
  assert.equal(status, 200);
  assert.equal(json.data.length, 1);
  const { actorType, actorId, targetPlayerId, action } = json.data[0];
  assert.deepEqual({ actorType, actorId, targetPlayerId, action }, { actorType: "GM", actorId: "op-1", targetPlayerId: playerId, action: "send" });
});

test("쿠폰 로그 조회 — 직접 사용과 재처리 배치 지급이 모두 나오고 changes가 점 표기 키로 풀린다", async () => {
  const playerId = await createTestPlayer();
  await writeAuditLog(COLLECTIONS.LOG_COUPON, {
    ...playerActor(playerId), targetPlayerId: playerId, action: "redeem",
    changes: { code: "GM-TEST-1", usageId: "101", attachments: { gold: 500, cardTemplateIds: ["N_01"] } },
  });
  await writeAuditLog(COLLECTIONS.LOG_COUPON, {
    ...SYSTEM_ACTORS.COUPON_RECONCILE, targetPlayerId: playerId, action: "redeem",
    changes: { code: "GM-TEST-2", usageId: "102", attachments: { gold: 300, cardTemplateIds: ["N_01", "NO_SUCH"] }, missingTemplateIds: ["NO_SUCH"] },
  });

  const { status, json } = await post("/gm/get-coupon-logs", { playerId });
  assert.equal(status, 200);
  assert.equal(json.result, 0);
  assert.equal(json.data.length, 2);

  // deepEqual이라 missingTemplateIds가 없는 기록에 그 키가 섞여 나오면 실패한다.
  const withoutTime = json.data.map(({ occurredAt, ...rest }: Record<string, unknown>) => rest);
  assert.deepEqual(withoutTime.find((r: Record<string, unknown>) => r.actorType === "PLAYER"), {
    actorType: "PLAYER", actorId: playerId, targetPlayerId: playerId, action: "redeem",
    "changes.code": "GM-TEST-1", "changes.usageId": "101", "changes.attachments.gold": 500, "changes.attachments.cardTemplateIds": ["N_01"],
  });
  assert.deepEqual(withoutTime.find((r: Record<string, unknown>) => r.actorType === "SYSTEM"), {
    actorType: "SYSTEM", actorId: "coupon_reconcile", targetPlayerId: playerId, action: "redeem",
    "changes.code": "GM-TEST-2", "changes.usageId": "102", "changes.attachments.gold": 300, "changes.attachments.cardTemplateIds": ["N_01", "NO_SUCH"],
    "changes.missingTemplateIds": ["NO_SUCH"],
  });
});

test("랜덤박스 로그 조회 — changes가 점 표기 키로 풀린다", async () => {
  const playerId = await createTestPlayer();
  await writeAuditLog(COLLECTIONS.LOG_RANDOM_BOX, {
    ...playerActor(playerId), targetPlayerId: playerId, action: "draw",
    changes: { boxType: "custom", boxId: "gm-test-box", resultCardId: "card-1", resultTemplateId: "N_01" },
  });

  const { status, json } = await post("/gm/get-random-box-logs", { playerId });
  assert.equal(status, 200);
  assert.equal(json.data.length, 1);
  const { occurredAt, ...rest } = json.data[0];
  assert.ok(occurredAt);
  assert.deepEqual(rest, {
    actorType: "PLAYER", actorId: playerId, targetPlayerId: playerId, action: "draw",
    "changes.boxType": "custom", "changes.boxId": "gm-test-box", "changes.resultCardId": "card-1", "changes.resultTemplateId": "N_01",
  });
});

for (const [path, collection] of [["/gm/get-coupon-logs", COLLECTIONS.LOG_COUPON], ["/gm/get-random-box-logs", COLLECTIONS.LOG_RANDOM_BOX]] as const)
  test(`로그 조회(${path}) — 대상 플레이어와 기간으로 걸러지고, 잘못된 playerId는 거부한다`, async () => {
    const playerId = await createTestPlayer();
    const otherPlayerId = await createTestPlayer();
    const write = (targetPlayerId: string, seq: number) =>
      writeAuditLog(collection, { ...playerActor(targetPlayerId), targetPlayerId, action: "test", changes: { seq } });
    await write(playerId, 1);
    await write(otherPlayerId, 99);
    await new Promise(resolve => setTimeout(resolve, 10)); // 두 기록의 occurredAt(밀리초)이 겹치지 않게 띄운다
    await write(playerId, 2);

    const query = async (range: Record<string, string> = {}) => (await post(path, { playerId, ...range })).json.data;
    const seqs = (rows: Record<string, unknown>[]) => rows.map(r => r["changes.seq"]);
    const all = await query();
    assert.deepEqual(seqs(all), [2, 1], "본인 로그만 최신순");
    const [newer, older] = all.map((r: Record<string, unknown>) => r.occurredAt);
    assert.deepEqual(seqs(await query({ fromDate: newer })), [2]);
    assert.deepEqual(seqs(await query({ toDate: older })), [1]);
    assert.deepEqual(seqs(await query({ fromDate: older, toDate: newer })), [2, 1]);

    const missing = await post(path, {});
    assert.deepEqual([missing.status, missing.json.result], [400, 10000]);
    const unknown = await post(path, { playerId: randomUUID() });
    assert.deepEqual([unknown.status, unknown.json.result], [404, 10002]);
    assert.equal((await post(path, { playerId }, "")).status, 401, "API Key가 없으면 거부");
  });

test("GM 지급 — 존재하지 않는 playerId면 NOT_FOUND(10002)", async () => {
  const { status, json } = await grantMail({ playerId: randomUUID(), gold: 100, reason: "테스트" });

  assert.equal(status, 404);
  assert.equal(json.result, 10002);
});

test("GM 지급 — reason이 없거나 빈 문자열이면 VALIDATION_FAILED(10000)", async () => {
  const playerId = await createTestPlayer();
  for (const reason of [undefined, ""]) {
    const { status, json } = await grantMail({ playerId, gold: 100, reason });
    assert.equal(status, 400, JSON.stringify(reason));
    assert.equal(json.result, 10000, JSON.stringify(reason));
  }
});

test("GM 지급 — 지급 항목이 하나도 없으면 VALIDATION_FAILED(10000)", async () => {
  const playerId = await createTestPlayer();
  const { status, json } = await grantMail({ playerId, reason: "빈 지급" });

  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("GM 지급 — 금액이 음수/소수면 VALIDATION_FAILED(10000)", async () => {
  const playerId = await createTestPlayer();
  for (const gold of [-1, 1.5]) {
    const { status, json } = await grantMail({ playerId, gold, reason: "테스트" });
    assert.equal(status, 400, String(gold));
    assert.equal(json.result, 10000, String(gold));
  }
});

test("GM 지급 — 존재하지 않는 카드 원형 ID면 VALIDATION_FAILED(10000)", async () => {
  const playerId = await createTestPlayer();
  const { status, json } = await grantMail({ playerId, itemType: "card", itemId: "NO_SUCH_TEMPLATE", quantity: 1, reason: "테스트" });

  assert.equal(status, 400);
  assert.equal(json.result, 10000);
});

test("GM 지급 — itemType이 알 수 없는 값이거나 itemId/quantity가 짝 없이 오면 VALIDATION_FAILED(10000)", async () => {
  const playerId = await createTestPlayer();
  const invalidBodies = [
    { playerId, itemType: "unknown", itemId: "N_01", quantity: 1, reason: "테스트" },
    { playerId, itemType: "card", quantity: 1, reason: "테스트" },
    { playerId, itemType: "card", itemId: "N_01", reason: "테스트" },
    { playerId, itemType: "card", itemId: "N_01", quantity: 0, reason: "테스트" },
    { playerId, itemId: "N_01", reason: "테스트" },
    { playerId, quantity: 1, reason: "테스트" },
  ];
  for (const body of invalidBodies) {
    const { status, json } = await grantMail(body);
    assert.equal(status, 400, JSON.stringify(body));
    assert.equal(json.result, 10000, JSON.stringify(body));
  }
});

/** 플레이어가 받은 GM 지급 우편 수와 발송 감사 로그 수를 함께 검증한다. */
async function assertGrantCounts(playerId: string, mails: number, logs = mails) {
  const mailbox = mongoClient.db(process.env.MONGO_APP_DATABASE).collection(COLLECTIONS.MAILBOX);
  const logMailbox = mongoLogClient.db(config.mongoAppDatabaseLog).collection(COLLECTIONS.LOG_MAILBOX);
  assert.equal(await mailbox.countDocuments({ playerId, sourceType: "gm_grant" }), mails, "우편 수");
  assert.equal(await logMailbox.countDocuments({ targetPlayerId: playerId, action: "send" }), logs, "감사 로그 수");
}

const DUPLICATE_GRANT_RESPONSE = { result: 0, message: "이미 처리된 지급입니다.", data: [] };

test("GM 지급 멱등 키 — 같은 키로 다시 보내면(대소문자·사유가 달라도) 우편과 감사 로그는 1건만 남는다", async t => {
  const info = t.mock.method(logger, "info");
  const playerId = await createTestPlayer();
  const key = randomUUID();
  const body = { playerId, gold: 500, diamond: 3, itemType: "card", itemId: "N_01", quantity: 2, reason: "테스트" };

  const first = await grantMail(body, { "X-GM-Idempotency-Key": key });
  const second = await grantMail({ ...body, reason: "재전송" }, { "X-GM-Idempotency-Key": key.toUpperCase(), "X-GM-Execution-Id": "ex-dup" });

  assert.deepEqual(first, { status: 200, json: { result: 0, message: "OK", data: [] } });
  assert.deepEqual(second, { status: 200, json: DUPLICATE_GRANT_RESPONSE });
  await assertGrantCounts(playerId, 1);
  assert.equal(info.mock.calls.filter(c => String(c.arguments[0]).includes(key) && String(c.arguments[0]).includes("ex-dup")).length, 1);
});

test("GM 지급 멱등 키 — 같은 키로 동시에 여러 번 보내도 한 번만 지급된다", async () => {
  const playerId = await createTestPlayer();
  const headers = { "X-GM-Idempotency-Key": randomUUID() };
  const results = await Promise.all(Array.from({ length: 10 }, () => grantMail({ playerId, gold: 100, reason: "테스트" }, headers)));

  assert.deepEqual(results.map(r => r.status), Array(10).fill(200));
  assert.equal(results.filter(r => r.json.message === "OK").length, 1);
  assert.equal(results.filter(r => r.json.message === DUPLICATE_GRANT_RESPONSE.message).length, 9);
  await assertGrantCounts(playerId, 1);
});

test("GM 지급 멱등 키 — 우편을 수령하거나 숨김 삭제한 뒤 같은 키로 보내도 다시 지급하지 않는다", async () => {
  const playerId = await createTestPlayer();
  const headers = { "X-GM-Idempotency-Key": randomUUID() };
  const body = { playerId, gold: 100, reason: "테스트" };
  await grantMail(body, headers);

  const mailboxRepository = new MongoMailboxRepository(mongoClient.db(process.env.MONGO_APP_DATABASE));
  const mailId = String((await findGmGrantMail(playerId))!._id);
  for (const change of [() => mailboxRepository.claimMail(mailId, playerId), () => mailboxRepository.deleteMail(mailId, playerId)]) {
    await change();
    assert.deepEqual(await grantMail(body, headers), { status: 200, json: DUPLICATE_GRANT_RESPONSE });
    await assertGrantCounts(playerId, 1);
  }
});

test("GM 지급 멱등 키 — 같은 키에 금액이나 플레이어가 다르면 IDEMPOTENCY_KEY_CONFLICT(10004)", async t => {
  const warn = t.mock.method(logger, "warn");
  const playerId = await createTestPlayer();
  const otherPlayerId = await createTestPlayer();
  const key = randomUUID();
  const headers = { "X-GM-Idempotency-Key": key, "X-GM-Operator-Id": "op-1", "X-GM-Execution-Id": "ex-conflict" };
  await grantMail({ playerId, gold: 100, reason: "테스트" }, headers);

  for (const body of [{ playerId, gold: 200, reason: "테스트" }, { playerId: otherPlayerId, gold: 100, reason: "테스트" }]) {
    warn.mock.resetCalls();
    const { status, json } = await grantMail(body, headers);
    assert.equal(status, 409, JSON.stringify(body));
    assert.equal(json.result, 10004, JSON.stringify(body));
    assert.equal(warn.mock.calls.filter(c => String(c.arguments[0]).includes(key) && String(c.arguments[0]).includes("ex-conflict")).length, 1);
  }
  await assertGrantCounts(playerId, 1);
  await assertGrantCounts(otherPlayerId, 0);
});

test("GM 지급 멱등 키 — 키가 다르면 내용이 같아도 각각 지급된다", async () => {
  const playerId = await createTestPlayer();
  for (let i = 0; i < 2; i++) {
    const { status, json } = await grantMail({ playerId, gold: 100, reason: "테스트" }, { "X-GM-Idempotency-Key": randomUUID() });
    assert.equal(status, 200);
    assert.equal(json.message, "OK");
  }
  await assertGrantCounts(playerId, 2);
});

test("GM 지급 멱등 키 — 헤더가 없으면 매번 지급되고 본문의 idempotencyKey나 실행 ID는 키로 쓰지 않는다", async () => {
  const playerId = await createTestPlayer();
  const body = { playerId, gold: 100, reason: "테스트", idempotencyKey: randomUUID() };
  for (let i = 0; i < 2; i++) {
    const { status, json } = await grantMail(body, { "X-GM-Execution-Id": "1" });
    assert.equal(status, 200);
    assert.equal(json.message, "OK");
  }
  await assertGrantCounts(playerId, 2);
});

test("GM 지급 멱등 키 — UUID 형식이 아니면(빈 값 포함) VALIDATION_FAILED(10000)", async () => {
  const playerId = await createTestPlayer();
  for (const key of ["", " ", "1", "not-a-uuid", randomUUID().replaceAll("-", ""), `${randomUUID()}0`]) {
    const { status, json } = await grantMail({ playerId, gold: 100, reason: "테스트" }, { "X-GM-Idempotency-Key": key });
    assert.equal(status, 400, JSON.stringify(key));
    assert.equal(json.result, 10000, JSON.stringify(key));
  }
  await assertGrantCounts(playerId, 0);
});
