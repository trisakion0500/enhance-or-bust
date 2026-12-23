import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { assertE2eTarget, isTestRun } from "./e2eGuard.js";

/**
 * 테스트 접속 대상 가드 검증 — 허용 목록(로컬 호스트 + `_e2e` DB, 0번이 아닌 Redis DB +
 * `eob_e2e:` 프리픽스) 밖이면 접속 전에 멈추는지 확인한다(03_DEV_SETUP.md 5장).
 * @author trisakion
 */

const REFUSED = /E2E 접속 중단/;

const E2E = {
  mongoUri: "mongodb://127.0.0.1:27017/?replicaSet=rs0",
  mongoAppDatabase: "app_e2e",
  mongoAppDatabaseLog: "app_log_e2e",
  redisUrl: "redis://127.0.0.1:6380/1",
  redisKeyPrefix: "eob_e2e:",
};

const REFUSED_CASES: [string, Partial<typeof E2E>][] = [
  ["메인 DB가 개발 DB 이름", { mongoAppDatabase: "enhance_or_bust" }],
  ["로그 DB만 개발 DB 이름", { mongoAppDatabaseLog: "enhance_or_bust_log" }],
  ["_e2e가 중간에만 있음", { mongoAppDatabase: "app_e2e_backup" }],
  ["메인 DB 이름이 비어 있음", { mongoAppDatabase: "" }],
  ["원격 호스트", { mongoUri: "mongodb://db.example.com:27017" }],
  ["여러 호스트 중 하나만 원격", { mongoUri: "mongodb://127.0.0.1:27017,10.0.0.5:27017/?replicaSet=rs0" }],
  ["localhost로 시작하는 원격 호스트", { mongoUri: "mongodb://localhost.evil.com:27017" }],
  ["mongodb+srv 주소", { mongoUri: "mongodb+srv://cluster.example.com" }],
  ["Redis 0번", { redisUrl: "redis://127.0.0.1:6380/0" }],
  ["Redis DB 번호 생략", { redisUrl: "redis://127.0.0.1:6380" }],
  ["Redis 프리픽스가 개발용", { redisKeyPrefix: "eob:" }],
];

for (const [name, override] of REFUSED_CASES) {
  test(`가드 — ${name}이면 거부한다`, () => {
    assert.throws(() => assertE2eTarget({ ...E2E, ...override }), REFUSED);
  });
}

for (const host of ["localhost", "127.0.0.1", "[::1]"]) {
  test(`가드 — ${host}의 _e2e DB는 통과한다`, () => {
    assert.doesNotThrow(() => assertE2eTarget({ ...E2E, mongoUri: `mongodb://${host}:27017` }));
  });
}

test("가드 — 테스트 러너, *.test.ts 직접 실행을 테스트로 보고 서버 실행은 제외한다", () => {
  assert.equal(isTestRun({ NODE_TEST_CONTEXT: "child-v8" }, ["src/index.ts"]), true);
  assert.equal(isTestRun({}, ["C:\\repo\\src\\a.e2e.test.ts"]), true);
  assert.equal(isTestRun({}, ["/repo/src/a.test.ts"]), true);
  assert.equal(isTestRun({}, ["src/index.ts"]), false);
  assert.equal(isTestRun({}, ["src/scripts/seedMasterData.ts"]), false);
});

/**
 * `.env.test`를 읽는 자식 프로세스를 셸 환경변수를 덮어쓴 상태로 실행한다(셸 값이 파일보다 우선).
 * 가드가 깨져도 실제 DB에 닿지 않도록 MongoDB 주소는 항상 닫힌 포트로 바꾼다.
 */
function runWithShellEnv(args: string[], shellEnv: Record<string, string>) {
  return spawnSync(process.execPath, ["--import", "tsx", "--env-file=.env.test", ...args], {
    env: { ...process.env, MONGO_URI: "mongodb://127.0.0.1:1", ...shellEnv },
    encoding: "utf8",
  });
}

const importModule = (path: string) => ["--input-type=module", "-e", `await import("./src/infra/${path}.ts")`];

// 덮어쓴 값이 없는 대조군 — 아래 거부 케이스가 다른 이유로 실패한 게 아님을 보장한다.
test("가드 — 올바른 설정이면 클라이언트 모듈 3개가 모두 로드된다", () => {
  for (const path of ["mongo", "mongoLog", "redis"]) {
    const { status, stderr } = runWithShellEnv(importModule(path), {});
    assert.equal(status, 0, `${path}: ${stderr}`);
  }
});

const SHELL_CASES: [string, Record<string, string>][] = [
  ["mongo", { MONGO_APP_DATABASE: "enhance_or_bust" }],
  ["mongoLog", { MONGO_APP_DATABASE_LOG: "enhance_or_bust_log" }],
  ["redis", { REDIS_URL: "redis://127.0.0.1:6380/0" }],
];

for (const [path, shellEnv] of SHELL_CASES) {
  test(`가드 — 셸 환경변수 ${Object.keys(shellEnv)[0]}가 개발용이면 ${path} 모듈 로드부터 멈춘다`, () => {
    const { status, stderr } = runWithShellEnv(importModule(path), shellEnv);
    assert.notEqual(status, 0);
    assert.match(stderr, REFUSED);
  });
}

test("가드 — 리셋 스크립트는 테스트 실행으로 판별되지 않아도 개발 DB를 거부한다", () => {
  const { status, stderr } = runWithShellEnv(["src/scripts/resetE2eDb.ts"], { MONGO_APP_DATABASE: "enhance_or_bust", NODE_TEST_CONTEXT: "" });
  assert.notEqual(status, 0);
  assert.match(stderr, REFUSED);
});

test("CI 실패 감지 확인용 — 되돌림 예정", () => {
  assert.fail("의도된 실패");
});
