import assert from "node:assert/strict";
import { afterEach, beforeEach, mock, test } from "node:test";
import type { Db } from "mongodb";
import { MongoError } from "mongodb";
import { masterDataCache } from "./masterDataCache.js";

/**
 * 마스터 데이터 워처 재연결 검증 — DB가 오래 끊긴 상황을 실제 MongoDB를 내리지 않고 만들기 위해
 * 가짜 Db와 가짜 타이머를 쓴다. 처리되지 않은 rejection은 테스트 러너가 실패로 잡는다.
 * @author trisakion
 */

type Watcher = typeof import("./masterDataWatcher.js");

/** 테스트가 원하는 시점에 이벤트를 보내거나 끊을 수 있는 change stream. */
class FakeStream {
  private queue: (() => unknown)[] = [];
  private wake: (() => void) | undefined;
  closed = false;

  private push(step: () => unknown): void {
    this.queue.push(step);
    this.wake?.();
  }

  emit(event: unknown): void {
    this.push(() => event);
  }

  fail(err: Error): void {
    this.push(() => {
      throw err;
    });
  }

  async close(): Promise<void> {
    this.closed = true;
    this.wake?.();
  }

  async *[Symbol.asyncIterator](): AsyncGenerator<unknown> {
    while (!this.closed) {
      const step = this.queue.shift();
      if (step) yield step();
      else await new Promise<void>(resolve => (this.wake = resolve));
    }
  }
}

const down = async (): Promise<never> => {
  throw new Error("DB 연결 끊김");
};

/** 워처가 쓰는 메서드만 가진 가짜 Db. `findOne`/`deleteOne`은 테스트마다 동작을 바꿔 끼운다. */
function createFakeDb() {
  const streams: FakeStream[] = [];
  const findOne = mock.fn(async (): Promise<unknown> => null);
  const deleteOne = mock.fn(async (): Promise<unknown> => ({}));
  const updateOne = mock.fn(async (): Promise<unknown> => ({}));
  const watch = mock.fn(() => {
    const stream = new FakeStream();
    streams.push(stream);
    return stream;
  });
  const db = { collection: () => ({ findOne, deleteOne, updateOne }), watch } as unknown as Db;
  return { db, streams, findOne, deleteOne, updateOne, watch };
}

/** 대기 중인 프로미스 연쇄를 모두 흘려보낸다(setImmediate는 가짜 타이머 대상이 아니다). */
async function flush(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve));
}

/** 테스트가 원하는 시점에 끝낼 수 있는 프로미스. */
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (err: Error) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function tokenExpiredError(): MongoError {
  const err = new MongoError("resume token이 oplog 범위를 벗어남");
  err.addErrorLabel("NonResumableChangeStreamError");
  return err;
}

let watcher: Watcher;
let fake: ReturnType<typeof createFakeDb>;
let loadAll: ReturnType<typeof mockLoadAll>;
let instance = 0;

function mockLoadAll() {
  return mock.method(masterDataCache, "loadAll", async () => {});
}

/** 재연결이 정확히 `delayMs` 뒤에, 한 번만 시도되는지 확인한다(타이머가 겹치면 횟수가 어긋난다). */
async function assertReconnectAfter(delayMs: number): Promise<void> {
  const before = fake.findOne.mock.callCount();
  mock.timers.tick(delayMs - 1);
  await flush();
  assert.equal(fake.findOne.mock.callCount(), before, `${delayMs}ms 전에 재시도함`);
  mock.timers.tick(1);
  await flush();
  assert.equal(fake.findOne.mock.callCount(), before + 1, `${delayMs}ms 뒤 재시도가 1회가 아님`);
}

/** 재시도 예약이 하나도 남아 있지 않은지 확인한다. */
async function assertNoReconnect(): Promise<void> {
  const before = fake.findOne.mock.callCount();
  mock.timers.tick(120_000);
  await flush();
  assert.equal(fake.findOne.mock.callCount(), before);
}

beforeEach(async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  loadAll = mockLoadAll();
  fake = createFakeDb();
  // 워처는 상태를 모듈 변수로 들고 있으므로 테스트마다 새 모듈 인스턴스를 불러온다.
  const url = `./masterDataWatcher.js?test=${instance++}`;
  watcher = (await import(url)) as Watcher;
});

afterEach(async () => {
  await watcher.stopMasterDataWatch();
  mock.timers.reset();
  mock.restoreAll();
});

test("재연결이 연속으로 실패해도 1초부터 2배씩 최대 60초 간격으로 재시도하고, 성공하면 이벤트를 다시 받는다", async () => {
  await watcher.startMasterDataWatch(fake.db);
  fake.findOne.mock.mockImplementation(down);
  fake.streams[0]!.fail(new Error("스트림 끊김"));
  await flush();

  for (const delay of [1000, 2000, 4000, 8000, 16_000, 32_000, 60_000]) await assertReconnectAfter(delay);
  assert.equal(fake.watch.mock.callCount(), 1);

  fake.findOne.mock.mockImplementation(async () => ({ _id: "masterData", resumeToken: "마지막 토큰" }));
  await assertReconnectAfter(60_000);
  assert.equal(fake.watch.mock.callCount(), 2);
  assert.deepEqual((fake.watch.mock.calls[1]!.arguments as unknown[])[1], { resumeAfter: "마지막 토큰" });
  await assertNoReconnect();

  fake.streams[1]!.emit({ _id: "새 토큰", ns: { coll: "master_grade_configs" } });
  await flush();
  assert.equal(loadAll.mock.callCount(), 1);
  assert.equal(fake.updateOne.mock.callCount(), 1);

  // 이벤트를 받았으므로 다음에 끊기면 다시 1초부터 시작한다.
  fake.streams[1]!.fail(new Error("스트림 끊김"));
  await flush();
  await assertReconnectAfter(1000);
});

test("리로드가 실패한 이벤트의 토큰은 저장하지 않고, 다음 이벤트의 리로드가 성공하면 그 토큰을 저장한다", async () => {
  await watcher.startMasterDataWatch(fake.db);
  loadAll.mock.mockImplementation(down);
  fake.streams[0]!.emit({ _id: "실패한 토큰", ns: { coll: "master_grade_configs" } });
  await flush();
  assert.equal(loadAll.mock.callCount(), 1);
  assert.equal(fake.updateOne.mock.callCount(), 0);

  loadAll.mock.mockImplementation(async () => {});
  fake.streams[0]!.emit({ _id: "성공한 토큰", ns: { coll: "master_grade_configs" } });
  await flush();
  assert.equal(loadAll.mock.callCount(), 2);
  assert.deepEqual(fake.updateOne.mock.calls.map(call => (call.arguments as unknown[])[1]), [{ $set: { resumeToken: "성공한 토큰" } }]);
});

test("토큰 만료 처리 중 loadAll이 실패하면 토큰을 남기고 다음 재연결을 예약한다", async () => {
  await watcher.startMasterDataWatch(fake.db);
  loadAll.mock.mockImplementation(down);
  fake.streams[0]!.fail(tokenExpiredError());
  await flush();

  assert.equal(loadAll.mock.callCount(), 1);
  assert.equal(fake.deleteOne.mock.callCount(), 0);
  await assertReconnectAfter(1000);

  // 토큰이 남아 있어 다시 만료 오류를 받고, 이번에는 끝까지 처리한다.
  loadAll.mock.mockImplementation(async () => {});
  fake.streams[1]!.fail(tokenExpiredError());
  await flush();
  assert.equal(loadAll.mock.callCount(), 2);
  assert.equal(fake.deleteOne.mock.callCount(), 1);
  await assertReconnectAfter(2000);
  assert.equal(fake.watch.mock.callCount(), 3);
});

test("토큰 만료 처리 중 deleteOne이 실패해도 다음 재연결을 예약한다", async () => {
  await watcher.startMasterDataWatch(fake.db);
  fake.deleteOne.mock.mockImplementation(down);
  fake.streams[0]!.fail(tokenExpiredError());
  await flush();

  assert.equal(fake.deleteOne.mock.callCount(), 1);
  await assertReconnectAfter(1000);
  assert.equal(fake.watch.mock.callCount(), 2);
});

test("재시도를 기다리는 중에 종료하면 재연결하지 않는다", async () => {
  await watcher.startMasterDataWatch(fake.db);
  fake.streams[0]!.fail(new Error("스트림 끊김"));
  await flush();

  await watcher.stopMasterDataWatch();
  await assertNoReconnect();
  assert.equal(fake.watch.mock.callCount(), 1);
});

for (const outcome of ["성공", "실패"] as const) {
  test(`재연결의 토큰 조회를 기다리는 중에 종료하면 조회가 ${outcome}해도 스트림을 열거나 재시도하지 않는다`, async () => {
    await watcher.startMasterDataWatch(fake.db);
    const pending = deferred<null>();
    fake.findOne.mock.mockImplementation(() => pending.promise);
    fake.streams[0]!.fail(new Error("스트림 끊김"));
    await flush();
    await assertReconnectAfter(1000);

    await watcher.stopMasterDataWatch();
    if (outcome === "성공") pending.resolve(null);
    else pending.reject(new Error("연결 닫힘"));
    await flush();

    assert.equal(fake.watch.mock.callCount(), 1);
    await assertNoReconnect();
  });
}

test("토큰 만료 처리를 기다리는 중에 종료하면 재시도를 예약하지 않는다", async () => {
  await watcher.startMasterDataWatch(fake.db);
  const pending = deferred<void>();
  loadAll.mock.mockImplementation(() => pending.promise);
  fake.streams[0]!.fail(tokenExpiredError());
  await flush();
  assert.equal(loadAll.mock.callCount(), 1);

  await watcher.stopMasterDataWatch();
  pending.reject(new Error("연결 닫힘"));
  await flush();
  await assertNoReconnect();
});

test("서버를 처음 켤 때의 실패는 재시도하지 않고 호출부로 던진다", async () => {
  fake.findOne.mock.mockImplementation(down);
  await assert.rejects(watcher.startMasterDataWatch(fake.db), /DB 연결 끊김/);
  assert.equal(fake.watch.mock.callCount(), 0);
  await assertNoReconnect();
});
