import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import { config } from "../../../config/env.js";
import { connectMongo, mongoClient } from "../../../infra/mongo.js";
import { connectMongoLog, mongoLogClient } from "../../../infra/mongoLog.js";
import { connectRedis, redisClient } from "../../../infra/redis.js";
import { createServer } from "../../../server.js";
import { COLLECTIONS } from "../../../shared-kernel/collectionNames.js";
import { masterDataCache } from "../../../shared-kernel/masterData/masterDataCache.js";
import { createSession } from "../../auth/infrastructure/sessionStore.js";
import { MongoMailboxRepository } from "../../mailbox/infrastructure/mongoMailboxRepository.js";
import { Card } from "../../player/domain/card.js";
import { Economy } from "../../player/domain/economy.js";
import { Inventory } from "../../player/domain/inventory.js";
import { Player } from "../../player/domain/player.js";
import { MongoPlayerRepository } from "../../player/infrastructure/mongoPlayerRepository.js";
import { RANDOM_BOX_CUSTOM_DEF, RANDOM_BOX_GRADE_RATE_DEF } from "../seedData.js";

/**
 * 랜덤박스 직접 뽑기 API E2E 테스트. 시드 상자 2종(`npm run seed`)을 그대로 쓴다.
 * @author trisakion
 */

const DIAMOND = 10_000;
const BOXES = [
  { path: `/random-box/grade-rate/${RANDOM_BOX_GRADE_RATE_DEF.boxId}/draw`, cost: () => masterDataCache.getRandomBoxGradeRateDef(RANDOM_BOX_GRADE_RATE_DEF.boxId)!.diamondCost },
  { path: `/random-box/custom/${RANDOM_BOX_CUSTOM_DEF.boxId}/draw`, cost: () => masterDataCache.getRandomBoxCustomDef(RANDOM_BOX_CUSTOM_DEF.boxId)!.diamondCost },
];

let baseUrl: string;
let playerRepository: MongoPlayerRepository;
let httpServer: import("node:http").Server;

before(async () => {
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
  await new Promise(resolve => httpServer.close(resolve));
  await mongoClient.close();
  await mongoLogClient.close();
  await redisClient.quit();
});

/** 카드 N장과 다이아를 가진 테스트 플레이어를 만들어 콜백에 넘기고, 끝나면 지운다. */
async function withTestPlayer(cardCount: number, diamond: number, run: (playerId: string, cookie: string) => Promise<void>) {
  const playerId = randomUUID();
  const cards = Array.from({ length: cardCount }, () => new Card(randomUUID(), "N_01"));
  await playerRepository.create(
    new Player(playerId, 0, "test", `test-${playerId}`, "테스트유저", "test@example.com", undefined, new Inventory(cards), new Economy(0, 0, diamond)),
  );
  try {
    await run(playerId, `sessionToken=${await createSession(playerId)}`);
  } finally {
    await mongoClient.db(config.mongoAppDatabase).collection<{ _id: string }>(COLLECTIONS.PLAYERS).deleteOne({ _id: playerId });
  }
}

async function draw(path: string, cookie: string) {
  const res = await fetch(`${baseUrl}${path}`, { method: "POST", headers: { Cookie: cookie } });
  return { status: res.status, body: await res.json() };
}

for (const { path, cost } of BOXES) {
  test(`${path}: 상한 직전이면 성공해 다이아가 차감되고 카드가 1장 늘며, 상한에 도달한 다음 뽑기는 409/13001로 거부되고 상태가 그대로다`, async () => {
    await withTestPlayer(config.inventorySlotCap - 1, DIAMOND, async (playerId, cookie) => {
      const first = await draw(path, cookie);
      assert.equal(first.status, 200);
      assert.equal(first.body.diamond, DIAMOND - cost());

      const second = await draw(path, cookie);
      assert.equal(second.status, 409);
      assert.equal(second.body.result, 13001);

      const player = await playerRepository.findById(playerId);
      assert.equal(player!.inventory.getCards().length, config.inventorySlotCap);
      assert.equal(player!.inventory.findCard(first.body.resultCardId)?.templateId, first.body.resultTemplateId);
      assert.equal(player!.economy.diamond, DIAMOND - cost()); // 거부된 뽑기는 차감 없음
    });
  });

  test(`${path}: 다이아가 부족하면 409/6002로 거부되고 카드가 늘지 않는다`, async () => {
    await withTestPlayer(0, cost() - 1, async (playerId, cookie) => {
      const { status, body } = await draw(path, cookie);
      assert.equal(status, 409);
      assert.equal(body.result, 6002);
      assert.equal((await playerRepository.findById(playerId))!.inventory.getCards().length, 0);
    });
  });
}

test("없는 상자를 뽑으면 404/13000", async () => {
  await withTestPlayer(0, DIAMOND, async (_playerId, cookie) => {
    const { status, body } = await draw("/random-box/grade-rate/no-such-box/draw", cookie);
    assert.equal(status, 404);
    assert.equal(body.result, 13000);
  });
});
