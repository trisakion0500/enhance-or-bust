import { randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import assert from "node:assert/strict";
import { after, before, test } from "node:test";
import type { Db } from "mongodb";
import { GENERAL_LAUNCH_DEF_ID } from "../contexts/attendance/seedData.js";
import { createPendingRegistration } from "../contexts/auth/infrastructure/pendingRegistrationStore.js";
import { createSession } from "../contexts/auth/infrastructure/sessionStore.js";
import { MongoMailboxRepository } from "../contexts/mailbox/infrastructure/mongoMailboxRepository.js";
import { Card } from "../contexts/player/domain/card.js";
import { Economy } from "../contexts/player/domain/economy.js";
import { Inventory } from "../contexts/player/domain/inventory.js";
import { Player } from "../contexts/player/domain/player.js";
import { MongoPlayerRepository } from "../contexts/player/infrastructure/mongoPlayerRepository.js";
import { RANDOM_BOX_CUSTOM_DEF, RANDOM_BOX_GRADE_RATE_DEF } from "../contexts/randomBox/seedData.js";
import { connectMongo, mongoClient } from "../infra/mongo.js";
import { connectMongoLog, mongoLogClient } from "../infra/mongoLog.js";
import { connectRedis, redisClient } from "../infra/redis.js";
import { createServer } from "../server.js";
import { COLLECTIONS } from "./collectionNames.js";
import { addDaysToDateString, todayDateString } from "./dateUtil.js";
import { masterDataCache } from "./masterData/masterDataCache.js";

/**
 * 감사 로그 행위자 E2E 테스트 — 플레이어 한 명이 API를 차례로 호출한 뒤, 남은 로그 전체의
 * actorType/actorId를 경로별 기대값과 한꺼번에 대조한다. 플레이어 요청으로 시작되지 않는 경로는
 * 각자의 파일에서 검증한다(GM 지급 `gmRoutes`, 우편 정리 `mailboxCleanupService`, 쿠폰 `couponRoutes`).
 * @author trisakion
 */

const LOG_COLLECTIONS = [
  COLLECTIONS.LOG_AUTH, COLLECTIONS.LOG_ENHANCEMENT, COLLECTIONS.LOG_SYNTHESIS, COLLECTIONS.LOG_BATTLE_STAGE,
  COLLECTIONS.ATTEMPTS_BATTLE_STAGE, COLLECTIONS.LOG_MAILBOX, COLLECTIONS.LOG_COUPON, COLLECTIONS.LOG_ATTENDANCE,
  COLLECTIONS.LOG_RANDOM_BOX,
];

let db: Db;
let logDb: Db;
let baseUrl: string;
let playerRepository: MongoPlayerRepository;
let httpServer: import("node:http").Server;

before(async () => {
  db = await connectMongo();
  logDb = await connectMongoLog();
  await connectRedis();
  await masterDataCache.loadAll(db);

  playerRepository = new MongoPlayerRepository(db);
  httpServer = createServer(playerRepository, new MongoMailboxRepository(db), db).listen(0);
  await new Promise<void>(resolve => httpServer.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise(resolve => httpServer.close(resolve));
  await mongoClient.close();
  await mongoLogClient.close();
  await redisClient.quit();
});

/** API를 호출하고 성공(200)을 확인한 뒤 응답 바디를 반환한다. */
async function call(method: string, path: string, cookie: string, body?: unknown) {
  const res = await fetch(`${baseUrl}${path}`, {
    method,
    headers: { "Content-Type": "application/json", Cookie: cookie },
    body: JSON.stringify(body),
  });
  const json = await res.json();
  assert.equal(res.status, 200, `${method} ${path}: ${JSON.stringify(json)}`);
  return json;
}

/** 이 플레이어에게 일어난 로그를 "컬렉션/액션(우편 발송은 트리거까지)" → 행위자 목록으로 모은다. */
async function collectActors(playerId: string) {
  const actors: Record<string, string[]> = {};
  for (const collection of LOG_COLLECTIONS)
    for (const log of await logDb.collection(collection).find({ targetPlayerId: playerId }).toArray()) {
      let key = `${collection}/${log.action}`;
      if (log.action === "send") key += `/${log.changes.title.includes("(캐치업)") ? "catchup" : log.changes.sourceType.split("_")[0]}`;
      const actor = `${log.actorType}:${log.actorId}`;
      if (!(actors[key] ??= []).includes(actor)) actors[key].push(actor);
    }
  return actors;
}

async function cleanup(playerId: string) {
  await db.collection<{ _id: string }>(COLLECTIONS.PLAYERS).deleteOne({ _id: playerId });
  await db.collection(COLLECTIONS.MAILBOX).deleteMany({ playerId });
  await db.collection(COLLECTIONS.ATTENDANCE_INSTANCES).deleteMany({ playerId });
  for (const collection of LOG_COLLECTIONS) await logDb.collection(collection).deleteMany({ targetPlayerId: playerId });
}

test("플레이어가 직접 한 일은 PLAYER, 로그인 때 자동 처리되는 출석은 SYSTEM으로 남고 대상은 모두 그 플레이어다", async () => {
  const playerId = randomUUID();
  const ssr = new Card(randomUUID(), "SSR_01");
  const n = Array.from({ length: 6 }, () => new Card(randomUUID(), "N_01"));
  await playerRepository.create(
    new Player(playerId, 0, "test", `test-${playerId}`, "테스트유저", "test@example.com", undefined, new Inventory([ssr, ...n]), new Economy(1_000_000, 100, 10_000), 0),
  );
  const cookie = `sessionToken=${await createSession(playerId)}`;
  const attendance = db.collection(COLLECTIONS.ATTENDANCE_INSTANCES);
  const general = { playerId, defId: GENERAL_LAUNCH_DEF_ID };
  try {
    await call("POST", `/enhancement/${n[0].cardId}`, cookie);
    await call("POST", "/synthesis/enhance-material", cookie, { targetCardId: n[0].cardId, materialCardIds: [n[1].cardId, n[2].cardId] });
    await call("POST", "/synthesis/grade-upgrade", cookie, { materialCardIds: [n[3].cardId, n[4].cardId, n[5].cardId] });
    await call("POST", `/random-box/grade-rate/${RANDOM_BOX_GRADE_RATE_DEF.boxId}/draw`, cookie);
    await call("POST", `/random-box/custom/${RANDOM_BOX_CUSTOM_DEF.boxId}/draw`, cookie);
    await call("POST", "/battle-stage/1/clear", cookie, { squadCardIds: [ssr.cardId] });

    await call("GET", "/player/me", cookie); // 출석부 발급 + 1일차 지급
    await attendance.updateOne(general, { $set: { startDate: addDaysToDateString(todayDateString(), -3) } });
    await call("POST", `/attendance/${GENERAL_LAUNCH_DEF_ID}/catchup`, cookie, { day: 2 });
    await attendance.updateOne(general, { $set: { endDate: addDaysToDateString(todayDateString(), -1) } });
    await call("GET", "/player/me", cookie); // 종료 처리 + 리셋

    const { mails } = await call("GET", "/mailbox", cookie);
    await call("POST", `/mailbox/${mails[0].mailId}/claim`, cookie);
    await call("DELETE", `/mailbox/${mails[0].mailId}`, cookie);
    await call("POST", "/auth/logout", cookie);

    const player = [`PLAYER:${playerId}`];
    const attendanceSystem = ["SYSTEM:attendance"];
    assert.deepEqual(await collectActors(playerId), {
      "log_enhancement/attempt": player,
      "log_synthesis/enhanceMaterial": player,
      "log_synthesis/gradeUpgrade": player,
      "log_random_box/draw": player,
      "log_battle_stage/clear": player,
      "attempts_battle_stage/attempt": player,
      "log_mailbox/send/stage": player,
      "log_mailbox/send/catchup": player,
      "log_mailbox/send/attendance": attendanceSystem,
      "log_mailbox/claim": player,
      "log_mailbox/delete": player,
      "log_attendance/issue": attendanceSystem,
      "log_attendance/attend": attendanceSystem,
      "log_attendance/reset": attendanceSystem,
      "log_attendance/catchup_purchase": player,
      "log_auth/logout": player,
    });
  } finally {
    await cleanup(playerId);
  }
});

test("가입은 새로 만들어진 플레이어 본인의 행위로 남는다", async () => {
  const platformUserId = `test-${randomUUID()}`;
  const token = await createPendingRegistration({ platformType: "test", platformUserId, name: "기본", email: "test@example.com", picture: undefined });
  await call("POST", "/auth/register/complete", `pendingRegistrationToken=${token}`, { name: "테스트유저" });
  const { playerId } = (await playerRepository.findByPlatform("test", platformUserId))!;
  try {
    assert.deepEqual(await collectActors(playerId), { "log_auth/register": [`PLAYER:${playerId}`] });
  } finally {
    await cleanup(playerId);
  }
});

test("targetPlayerId 조회 인덱스가 로그 컬렉션 9개에 모두 있다", async () => {
  for (const collection of LOG_COLLECTIONS)
    assert.ok(await logDb.collection(collection).indexExists("targetPlayerId_1_occurredAt_-1"), `${collection} 인덱스 없음`);
});
