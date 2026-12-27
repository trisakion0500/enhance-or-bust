import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import { config } from "../../../config/env.js";
import { connectMongo, mongoClient } from "../../../infra/mongo.js";
import { connectMongoLog, mongoLogClient } from "../../../infra/mongoLog.js";
import { connectRedis, redisClient } from "../../../infra/redis.js";
import { createServer } from "../../../server.js";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";
import { masterDataCache } from "../../../shared-kernel/masterData/masterDataCache.js";
import { createSession } from "../../auth/infrastructure/sessionStore.js";
import { MongoMailboxRepository } from "../../mailbox/infrastructure/mongoMailboxRepository.js";
import { Economy } from "../../player/domain/economy.js";
import { Inventory } from "../../player/domain/inventory.js";
import { Player } from "../../player/domain/player.js";
import { MongoPlayerRepository } from "../../player/infrastructure/mongoPlayerRepository.js";
import { reconcileUnconfirmedCoupons } from "../application/couponService.js";
import { recordReserved } from "../infrastructure/couponRedemptionStore.js";
import { createCouponS2sClient } from "../infrastructure/couponS2sClient.js";

/**
 * 쿠폰 사용 E2E 테스트. mock 없이 로컬에서 실행 중인 실제 coupon_platform에 붙는다 — 관리 콘솔
 * API로 테스트용 캠페인/코드를 만들고, 확인(confirm) 여부도 그쪽 사용 이력으로 검증한다.
 *
 * coupon_platform은 별도 프로젝트라 항상 떠 있다고 볼 수 없으므로, 콘솔 계정 환경변수
 * (`COUPON_PLATFORM_TEST_LOGIN_ID`/`COUPON_PLATFORM_TEST_PASSWORD`)가 없으면 건너뛴다. 계정을
 * 지정했는데 서버에 붙지 못하면 건너뛰지 않고 실패한다.
 *
 * 실제 EOB 프로젝트와 `.env.test`의 쿠폰 키는 건드리지 않고 테스트 전용 프로젝트(`EOB_E2E`)를 쓴다.
 * coupon_platform은 물리 삭제를 지원하지 않아 이 프로젝트는 재사용하고, 테스트 캠페인은
 * 종료(status=4) 상태로 남는다.
 * @author trisakion
 */

const loginId = process.env.COUPON_PLATFORM_TEST_LOGIN_ID;
const password = process.env.COUPON_PLATFORM_TEST_PASSWORD;
const skip = loginId && password ? false : "COUPON_PLATFORM_TEST_LOGIN_ID/PASSWORD 미설정";

let db: Db;
let baseUrl: string;
let playerRepository: MongoPlayerRepository;
let mailboxRepository: MongoMailboxRepository;
let httpServer: import("node:http").Server;
let accessToken: string;
let projectId: number;

before(async () => {
  db = await connectMongo();
  mailboxRepository = new MongoMailboxRepository(db);
  await connectMongoLog();
  await connectRedis();
  await masterDataCache.loadAll(db);
  if (skip) return;
  const login = await callConsole<{ access_token: string }>("POST", "/auth/login", { login_id: loginId, password });
  accessToken = login.access_token;
  await useTestProject();

  playerRepository = new MongoPlayerRepository(db);
  // 쿠폰 클라이언트가 이 시점에 config를 읽어 만들어지므로 useTestProject() 뒤에 와야 한다.
  httpServer = createServer(playerRepository, mailboxRepository, db).listen(0);
  await new Promise<void>(resolve => httpServer.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

after(async () => {
  if (!skip) await new Promise(resolve => httpServer.close(resolve));
  await mongoClient.close();
  await mongoLogClient.close();
  await redisClient.quit();
});

/** coupon_platform 관리 콘솔 API를 호출하고 `data`를 반환한다. */
async function callConsole<T>(method: string, path: string, body?: unknown): Promise<T> {
  const res = await fetch(`${config.couponPlatformBaseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", ...(accessToken && { Authorization: `Bearer ${accessToken}` }) },
    body: JSON.stringify(body),
  });
  const json = (await res.json()) as { result: number; data: T };
  assert.equal(json.result, 0, `${method} ${path} 실패: result=${json.result}`);
  return json.data;
}

interface Project { project_id: number; project_code: string; api_key: string; edit_count: number }

/** 테스트 전용 프로젝트를 찾아(없으면 생성) 그 자격증명을 이 프로세스의 config에 넣는다. */
async function useTestProject() {
  const { items } = await callConsole<{ items: Project[] }>("GET", "/projects?page_size=100");
  const project = items.find(p => p.project_code === "EOB_E2E")
    ?? await callConsole<Project>("POST", "/projects", { company_id: 2, project_code: "EOB_E2E", project_name: "EOB e2e 테스트 전용" });
  // secret은 생성/재발급 응답에만 나오므로 매번 재발급해서 받는다.
  const { api_secret } = await callConsole<{ api_secret: string }>(
    "POST", `/projects/${project.project_id}/api-secret/rotate`, { edit_count: project.edit_count },
  );
  projectId = project.project_id;
  config.couponPlatformApiKey = project.api_key;
  config.couponPlatformApiSecret = api_secret;
}

interface Campaign { coupon_campaign_id: number; edit_count: number }

/** 유저당 한도 2인 FIXED 캠페인을 만들어 활성화하고, 테스트 플레이어와 함께 넘긴 뒤 정리한다. */
async function withLimitTwoCoupon(run: (ctx: { campaignId: number; code: string; playerId: string }) => Promise<void>) {
  const playerId = randomUUID();
  const { coupon_campaign_id: campaignId } = await callConsole<Campaign>("POST", "/campaigns", {
    project_id: projectId,
    name: "EOB e2e (유저당 한도 2)",
    campaign_start: "2020-01-01 00:00:00",
    campaign_end: "2099-01-01 00:00:00",
    code_type: 2, // FIXED
    requested_qty: 2,
    use_limit_per_user: 2,
    reward_data: { gold: 10 },
  });
  const changeStatus = async (status: number) => {
    const { edit_count } = await callConsole<Campaign>("GET", `/campaigns/${campaignId}`);
    await callConsole("POST", `/campaigns/${campaignId}/status`, { edit_count, status });
  };
  try {
    const code = `E2E_${playerId.slice(0, 8).toUpperCase()}`;
    await callConsole("POST", `/campaigns/${campaignId}/codes`, { code_value: code });
    const { edit_count } = await callConsole<Campaign>("GET", `/campaigns/${campaignId}`);
    await callConsole("PATCH", `/campaigns/${campaignId}`, { edit_count, usable_qty: 2 });
    await changeStatus(2);
    await playerRepository.create(
      new Player(playerId, 0, "test", `test-${playerId}`, "테스트유저", "test@example.com", undefined, new Inventory([]), new Economy(0, 0, 0), 0),
    );
    await run({ campaignId, code, playerId });
  } finally {
    await db.collection<{ _id: string }>(COLLECTIONS.PLAYERS).deleteOne({ _id: playerId });
    await db.collection(COLLECTIONS.MAILBOX).deleteMany({ playerId });
    await db.collection(COLLECTIONS.COUPON_REDEMPTIONS).deleteMany({ playerId });
    await changeStatus(4);
  }
}

/** 이 플레이어의 쿠폰 지급 로그(log_coupon/log_mailbox 발송) 행위자를 모은다. */
async function couponLogActors(playerId: string) {
  const logDb = mongoLogClient.db(config.mongoAppDatabaseLog);
  const logs = [
    ...await logDb.collection(COLLECTIONS.LOG_COUPON).find({ targetPlayerId: playerId }).toArray(),
    ...await logDb.collection(COLLECTIONS.LOG_MAILBOX).find({ targetPlayerId: playerId, action: "send" }).toArray(),
  ];
  return logs.map(log => `${log.action} ${log.actorType}:${log.actorId}`).sort();
}

/** 두 사용 건이 coupon_platform과 `player_coupon` 양쪽에서 모두 확인됐고, 우편도 2통인지 검증한다. */
async function assertBothConfirmed(campaignId: number, playerId: string) {
  const { items } = await callConsole<{ items: { coupon_code_usage_id: number; confirmed_at: string | null }[] }>(
    "GET", `/campaigns/${campaignId}/usages?game_user_id=${playerId}`,
  );
  assert.equal(items.length, 2);
  assert.ok(items.every(item => item.confirmed_at), `coupon_platform 미확인 건이 남음: ${JSON.stringify(items)}`);

  const records = await db.collection<{ _id: string; confirmedAt: Date | null }>(COLLECTIONS.COUPON_REDEMPTIONS).find({ playerId }).toArray();
  assert.deepEqual(records.map(r => r._id).sort(), items.map(item => String(item.coupon_code_usage_id)).sort());
  assert.ok(records.every(r => r.confirmedAt));
  assert.equal(await db.collection(COLLECTIONS.MAILBOX).countDocuments({ playerId, sourceType: "coupon" }), 2);
}

test("usageId를 숫자로 바꿀 수 없으면 요청을 보내지 않고 실패한다", async () => {
  for (const usageId of ["abc", "", "1.5", "0"])
    await assert.rejects(createCouponS2sClient().confirm("ANY", "any", usageId), /coupon_code_usage_id 변환 실패/);
});

test("재처리 배치가 보정 지급한 건은 SYSTEM/coupon_reconcile로, 대상은 쿠폰을 쓴 플레이어로 남고 없는 카드 원형도 기록된다", async () => {
  const playerId = randomUUID();
  // 숫자가 아닌 사용 기록 ID라 confirm은 요청 전에 실패한다 — 외부 서버 없이 보정 지급까지만 실행된다.
  const usageId = `e2e-${playerId}`;
  try {
    await recordReserved(db, usageId, playerId, "E2E_RECONCILE", { gold: 10, cardTemplateIds: ["N_01", usageId] });
    const { recovered } = await reconcileUnconfirmedCoupons(createCouponS2sClient(), mailboxRepository, db);
    assert.equal(recovered, 1);
    assert.deepEqual(await couponLogActors(playerId), ["redeem SYSTEM:coupon_reconcile", "send SYSTEM:coupon_reconcile"]);
    const log = await mongoLogClient.db(config.mongoAppDatabaseLog).collection(COLLECTIONS.LOG_COUPON).findOne({ targetPlayerId: playerId });
    assert.deepEqual(log!.changes.missingTemplateIds, [usageId]); // 실제로 있는 N_01은 빠진다
  } finally {
    await db.collection(COLLECTIONS.MAILBOX).deleteMany({ playerId });
    await db.collection(COLLECTIONS.COUPON_REDEMPTIONS).deleteMany({ playerId });
  }
});

test("같은 유저가 한도 2인 FIXED 코드를 두 번 쓰면 두 건 모두 coupon_platform에서 확인된다", { skip }, async () => {
  await withLimitTwoCoupon(async ({ campaignId, code, playerId }) => {
    const cookie = `sessionToken=${await createSession(playerId)}`;
    for (let i = 0; i < 2; i++) {
      const res = await fetch(`${baseUrl}/coupon/redeem`, {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: cookie },
        body: JSON.stringify({ code }),
      });
      assert.deepEqual(await res.json(), { result: 0, attachments: { gold: 10 } });
    }
    const actor = `PLAYER:${playerId}`;
    assert.deepEqual(await couponLogActors(playerId), [`redeem ${actor}`, `redeem ${actor}`, `send ${actor}`, `send ${actor}`]);
    await assertBothConfirmed(campaignId, playerId);
  });
});

test("확인되지 않고 남은 같은 코드의 두 건을 재처리 배치가 모두 확인 처리한다", { skip }, async () => {
  await withLimitTwoCoupon(async ({ campaignId, code, playerId }) => {
    const couponClient = createCouponS2sClient();
    // reserve 직후 서버가 죽은 상태를 재현한다(우편 미발송 + confirm 미보고).
    for (let i = 0; i < 2; i++) {
      const { coupon_code_usage_id } = await couponClient.reserve(code, playerId);
      await recordReserved(db, String(coupon_code_usage_id), playerId, code, { gold: 10 });
    }
    // 배치는 전체 미확인 건을 처리하므로 다른 잔여 건이 섞일 수 있다 — 반환 건수 대신 이 유저의 결과만 본다.
    await reconcileUnconfirmedCoupons(couponClient, mailboxRepository, db);
    await assertBothConfirmed(campaignId, playerId);
  });
});
