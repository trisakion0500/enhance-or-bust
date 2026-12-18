import { connectMongo, mongoClient } from "../infra/mongo.js";
import { applyMasterDataSeed } from "./applyMasterDataSeed.js";

/**
 * 마스터 데이터 시드 실행 진입점(`npm run seed`). 시드 내용은 {@link applyMasterDataSeed}에 있다.
 * @author trisakion
 * @modified trisakion 생성 이후 수정 이력 있음(상세 날짜/내용은 소급 정리 대상 밖 — git log 참고)
 */
async function main() {
  await applyMasterDataSeed(await connectMongo());
  console.log("마스터 데이터 시드 완료");
  await mongoClient.close();
}

main().catch(err => {
  console.error(err);
  process.exit(1);
});
