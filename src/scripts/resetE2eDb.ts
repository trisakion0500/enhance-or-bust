import type { Db } from "mongodb";
import { config } from "../config/env.js";
import { ensureAllIndexes } from "../ensureIndexes.js";
import { assertE2eTarget } from "../infra/e2eGuard.js";
import { connectMongo, mongoClient } from "../infra/mongo.js";
import { connectMongoLog, mongoLogClient } from "../infra/mongoLog.js";
import { applyMasterDataSeed } from "./applyMasterDataSeed.js";

/**
 * 테스트 전용 DB 리셋 — `.env.test`가 가리키는 메인/로그 DB의 컬렉션을 전부 삭제하고 서버와 같은
 * 인덱스·시드로 다시 채운다. `npm test`가 테스트 전에 한 번 실행하고, `npm run test:reset`으로
 * 단독 실행도 가능하다. 접속 전에 {@link assertE2eTarget}으로 대상을 검사한다.
 * @author trisakion
 */

/** DB의 컬렉션을 전부 삭제한다. e2e 계정은 readWrite라 `dropDatabase` 권한이 없어 하나씩 지운다. */
async function dropAllCollections(db: Db): Promise<void> {
  for (const { name } of await db.listCollections({}, { nameOnly: true }).toArray()) {
    await db.dropCollection(name);
  }
}

async function main() {
  assertE2eTarget(config);
  const db = await connectMongo();
  const logDb = await connectMongoLog();

  await dropAllCollections(db);
  await dropAllCollections(logDb);
  await ensureAllIndexes(db, logDb);
  await applyMasterDataSeed(db);

  console.log(`E2E DB 리셋 완료: ${db.databaseName}, ${logDb.databaseName}`);
  await Promise.all([mongoClient.close(), mongoLogClient.close()]);
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
