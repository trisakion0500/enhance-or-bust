import { MongoClient } from "mongodb";
import type { config } from "../config/env.js";

/** 테스트가 접속해도 되는 MongoDB 호스트. docker compose 서비스명을 쓰게 되면 여기에 추가한다. */
const ALLOWED_MONGO_HOSTS = ["localhost", "127.0.0.1", "::1"];

/** 테스트 전용 Redis 키 프리픽스. 개발용(`eob:`)과 섞이지 않게 이 값만 허용한다. */
const E2E_REDIS_KEY_PREFIX = "eob_e2e:";

type E2eTarget = Pick<typeof config, "mongoUri" | "mongoAppDatabase" | "mongoAppDatabaseLog" | "redisUrl" | "redisKeyPrefix">;

/**
 * 접속 대상이 테스트 전용(로컬 호스트의 `_e2e`로 끝나는 메인/로그 DB, 0번이 아닌 Redis DB,
 * `eob_e2e:` 프리픽스)이 아니면 예외를 던진다. 개발 DB 이름과 비교하지 않고 허용 목록만 보므로
 * 이름이 다른 운영·공유 DB를 가리켜도 막힌다. 우회 플래그는 두지 않는다.
 * @param target 실제로 접속할 설정값
 * @throws {Error} 하나라도 허용 목록 밖이면
 * @author trisakion
 */
export function assertE2eTarget(target: E2eTarget): void {
  const problems: string[] = [];

  // 드라이버와 같은 방식으로 해석하려고 생성만 한다(connect 전이라 접속은 일어나지 않는다).
  // mongodb+srv는 접속 전까지 호스트를 알 수 없어 hosts가 비므로 거부된다.
  const hosts = new MongoClient(target.mongoUri).options.hosts.map(h => h.host ?? "");
  if (hosts.length === 0 || hosts.some(h => !ALLOWED_MONGO_HOSTS.includes(h))) {
    problems.push(`MONGO_URI 호스트=${hosts.join(",")} (${ALLOWED_MONGO_HOSTS.join("/")}만 허용)`);
  }
  if (!target.mongoAppDatabase.endsWith("_e2e")) {
    problems.push(`MONGO_APP_DATABASE=${target.mongoAppDatabase} (_e2e로 끝나야 함)`);
  }
  if (!target.mongoAppDatabaseLog.endsWith("_e2e")) {
    problems.push(`MONGO_APP_DATABASE_LOG=${target.mongoAppDatabaseLog} (_e2e로 끝나야 함)`);
  }
  // DB 번호를 생략한 URL은 0번에 붙으므로 함께 거부한다.
  const redisDb = new URL(target.redisUrl).pathname.slice(1);
  if (!/^[1-9]\d*$/.test(redisDb)) {
    problems.push(`REDIS_URL DB 번호=${redisDb || "0(생략)"} (1 이상이어야 함)`);
  }
  if (target.redisKeyPrefix !== E2E_REDIS_KEY_PREFIX) {
    problems.push(`REDIS_KEY_PREFIX=${target.redisKeyPrefix} (${E2E_REDIS_KEY_PREFIX}만 허용)`);
  }

  if (problems.length > 0) {
    throw new Error(`E2E 접속 중단: ${problems.join(", ")} — .env.test와 셸 환경변수를 확인하세요(docs/03_DEV_SETUP.md 5장).`);
  }
}

/**
 * 지금 프로세스가 테스트 실행인지. `node --test`가 심는 `NODE_TEST_CONTEXT`만 보면 테스트 파일을
 * 직접 실행한 경우를 놓치므로 실행 인자의 `*.test.ts`(빌드본은 `.js`)도 함께 본다.
 * @param env 환경변수
 * @param args 실행 파일 경로를 제외한 인자
 * @returns 테스트 실행이면 true
 * @author trisakion
 */
export function isTestRun(env: NodeJS.ProcessEnv = process.env, args: string[] = process.argv.slice(1)): boolean {
  return Boolean(env.NODE_TEST_CONTEXT) || args.some(arg => /\.test\.[jt]s$/.test(arg));
}

/**
 * 테스트 실행일 때만 {@link assertE2eTarget}을 적용한다. DB/Redis 클라이언트 모듈이 클라이언트를
 * 만들기 전, 모듈 로드 시점에 호출한다 — `before` 훅에서 던지면 `after` 훅의 정리 코드는 그대로
 * 실행되어 개발 DB에 삭제가 나갈 수 있지만, 로드 시점에 던지면 테스트 파일 전체가 실행되지 않는다.
 * @param target 실제로 접속할 설정값
 * @author trisakion
 */
export function guardTestRun(target: E2eTarget): void {
  if (isTestRun()) assertE2eTarget(target);
}
