import assert from "node:assert/strict";
import { test } from "node:test";
import {
  ABANDONMENT_MS,
  RETENTION_MS,
} from "../../packages/domain/src/index.ts";
import {
  openTemporaryLocal,
  TemporaryLocal,
} from "../../packages/sync/src/temporary-local.mjs";
import { TemporaryRejections } from "../../packages/sync/src/temporary-rejections.mjs";

const battleId = "00000000-0000-4000-8000-000000000001";
const original = {
  schemaVersion: 1,
  battleId,
  ownerId: "owner",
  revision: 0,
  lastAcceptedEditAt: 1000,
  finishedAt: 2000,
  deletedAt: null,
  payload: {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [],
    abilityId: null,
    itemId: null,
  },
};

test("payload-free rejection ledger persists across reopen and fails closed on storage errors", async () => {
  const records = new Map();
  let opening;
  let created = false;
  let closes = 0;
  let failCommit = false;
  const indexedDB = {
    open(name, version) {
      assert.equal(name, "poke-ciel-temporary-rejections-v1:owner");
      assert.equal(version, 1);
      const db = {
        close() {
          closes++;
        },
        createObjectStore(name, options) {
          assert.equal(name, "rejections");
          assert.equal(options.keyPath, "entryHash");
        },
        transaction(name, mode) {
          assert.equal(name, "rejections");
          const request = {};
          let write;
          let aborted = false;
          const tx = {
            abort() {
              aborted = true;
            },
            objectStore() {
              return {
                get(key) {
                  request.result = records.get(key);
                  return request;
                },
                put(record) {
                  assert.equal(mode, "readwrite");
                  write = structuredClone(record);
                  return request;
                },
              };
            },
          };
          setImmediate(() => {
            if (!aborted) request.onsuccess?.();
            if (aborted || failCommit) tx.onabort();
            else {
              if (write) records.set(write.entryHash, write);
              tx.oncomplete();
            }
          });
          return tx;
        },
      };
      opening = { result: db };
      const request = opening;
      queueMicrotask(() => {
        if (!created) {
          request.onupgradeneeded();
          created = true;
        }
        request.onsuccess();
      });
      return request;
    },
  };
  const first = new TemporaryRejections("owner", indexedDB);
  assert.equal(await first.get("missing"), undefined);
  const record = { battleId, entryHash: "a".repeat(64), status: 409 };
  await first.put(record);
  assert.deepEqual(await first.get(record.entryHash), record);
  failCommit = true;
  await assert.rejects(first.put({ ...record, status: 410 }), /aborted/);
  failCommit = false;
  // Exercise the production claim transaction, rather than the local-store
  // fixture's injected claim implementation. A claim is usable only after
  // commit, and the durable unknown barrier must survive reopening.
  const createRecord = { battleId, entryHash: "b".repeat(64), status: "ready" };
  await first.put(createRecord);
  failCommit = true;
  await assert.rejects(
    first.claimCreate(battleId, createRecord.entryHash, true),
    /aborted/,
  );
  failCommit = false;
  assert.deepEqual(await first.get(createRecord.entryHash), createRecord);
  assert.equal(
    await first.claimCreate(battleId, createRecord.entryHash, true),
    true,
  );
  assert.deepEqual(await first.get(createRecord.entryHash), {
    ...createRecord,
    status: "unknown",
  });
  await assert.rejects(
    first.transaction("readwrite", () => {
      throw new Error("operation failure");
    }),
    /operation failure/,
  );
  assert.deepEqual(await first.get(record.entryHash), record);
  assert.equal(first.transactions.size, 0);
  const lateWrite = first.transaction("readwrite", (store) => {
    const request = store.put({ ...record, status: 422 });
    first.close();
    return request;
  });
  await assert.rejects(lateWrite, /aborted/);
  assert.deepEqual(records.get(record.entryHash), record);
  assert.equal(first.transactions.size, 0);
  first.close();
  await assert.rejects(first.get(record.entryHash), /closed/);
  const second = new TemporaryRejections("owner", indexedDB);
  assert.deepEqual(await second.get(record.entryHash), record);
  for (const automatic of [true, false]) {
    assert.equal(
      await second.claimCreate(battleId, createRecord.entryHash, automatic),
      false,
    );
    assert.equal(
      await second.claimCreate(battleId, "missing", automatic),
      false,
    );
  }
  for (const status of [400, 404, 409, 410, 422]) {
    await second.put({ ...createRecord, status });
    assert.equal(
      await second.claimCreate(battleId, createRecord.entryHash, true),
      false,
    );
    assert.equal(
      await second.claimCreate("another-battle", createRecord.entryHash, false),
      false,
    );
    assert.deepEqual(await second.get(createRecord.entryHash), {
      ...createRecord,
      status,
    });
    assert.equal(
      await second.claimCreate(battleId, createRecord.entryHash, false),
      true,
    );
  }
  for (const status of [503, "invalid"]) {
    await second.put({ ...createRecord, status });
    assert.equal(
      await second.claimCreate(battleId, createRecord.entryHash, false),
      false,
    );
  }
  opening.result.onversionchange();
  await assert.rejects(second.get(record.entryHash), /closed/);
  assert.ok(closes >= 2);
});

test("rejection ledger handles blocked/error opens and closes late connections", async () => {
  for (const failure of ["blocked", "error", "close"]) {
    let request;
    let closes = 0;
    const ledger = new TemporaryRejections("owner", {
      open() {
        request = {
          result: {
            close() {
              closes++;
            },
          },
        };
        return request;
      },
    });
    const opening = ledger.database();
    const rejected = assert.rejects(opening);
    if (failure === "blocked") request.onblocked();
    if (failure === "error") {
      request.error = new Error("open failure");
      request.onerror();
    }
    if (failure === "close") ledger.close();
    if (failure !== "error") request.onsuccess();
    await rejected;
    if (failure !== "error") assert.equal(closes, 1);
    if (failure === "error") {
      const retry = ledger.database();
      request.onsuccess();
      await retry;
      ledger.close();
    }
  }
});

test("explicit discard removes only the confirmed local request without authority or payload display", async () => {
  for (const entry of [
    { battleId, unknownVersion: 99, privatePayload: "private" },
    {
      battleId,
      ownerId: "owner",
      queuedAt: 0,
      mutation: { operation: "create" },
    },
    { battleId, authority: original, mutation: { operation: "edit" } },
    { battleId, authority: original, mutation: { operation: "finish" } },
  ]) {
    const f = fixture();
    f.state.offline = true;
    f.state.time = ABANDONMENT_MS * 2;
    f.pending.set(battleId, structuredClone(entry));
    const otherId = crypto.randomUUID();
    f.pending.set(otherId, { battleId: otherId });
    f.rows.set(battleId, structuredClone(original));
    f.store.request = () => assert.fail("discard must not use the network");
    const token = await f.store.prepareDiscard(battleId);
    assert.match(token, /^[0-9a-f-]{36}$/);
    assert.deepEqual(f.pending.get(battleId), entry);
    await f.store.discardPending(battleId, token);
    assert.equal(f.pending.has(battleId), false);
    assert.deepEqual(f.pending.get(otherId), { battleId: otherId });
    assert.deepEqual(f.rows.get(battleId), original);
    assert.deepEqual(f.state.authority, original);
    await assert.rejects(f.store.discardPending(battleId, token));
    assert.equal(await f.store.prepareDiscard(battleId), null);
  }
});

test("cancelled discard requires a fresh confirmation and preserves local bytes", async () => {
  const f = fixture();
  const entry = { battleId, privatePayload: "unchanged" };
  f.pending.set(battleId, structuredClone(entry));
  f.rows.set(battleId, structuredClone(original));
  f.store.request = () => assert.fail("cancel must not use the network");
  const token = await f.store.prepareDiscard(battleId);
  f.store.cancelDiscard();
  f.store.cancelDiscard();
  await assert.rejects(f.store.discardPending(battleId, token));
  assert.deepEqual(f.pending.get(battleId), entry);
  assert.deepEqual(f.rows.get(battleId), original);
  const next = await f.store.prepareDiscard(battleId);
  assert.notEqual(next, token);
  await f.store.discardPending(battleId, next);
  assert.equal(f.pending.size, 0);
});

test("discard preserves changed requests and failed commits until a fresh explicit confirmation", async () => {
  for (const failure of [
    "token",
    "changed",
    "commit",
    "closed",
    "new-confirmation",
  ]) {
    const f = fixture();
    f.pending.set(battleId, { battleId, mutationId: "original" });
    const token = await f.store.prepareDiscard(battleId);
    if (failure === "changed")
      f.pending.get(battleId).mutationId = "replacement";
    if (failure === "commit") f.state.failCommit = true;
    if (failure === "closed") f.store.close();
    if (failure === "new-confirmation") await f.store.prepareDiscard(battleId);
    const before = structuredClone(f.pending.get(battleId));
    await assert.rejects(
      f.store.discardPending(battleId, failure === "token" ? "wrong" : token),
    );
    assert.deepEqual(f.pending.get(battleId), before);
    if (failure === "commit") {
      f.state.failCommit = false;
      await f.store.discardPending(battleId, token);
      assert.equal(f.pending.has(battleId), false);
    }
  }
});

test("discard rechecks the exact request and confirmation after transaction wait", async () => {
  for (const change of ["outbox", "confirmation"]) {
    const f = fixture();
    f.pending.set(battleId, { battleId, mutationId: "original" });
    const token = await f.store.prepareDiscard(battleId);
    const transaction = f.store.transaction.bind(f.store);
    f.store.transaction = (mode, ...args) => {
      if (mode === "readwrite") {
        if (change === "outbox")
          f.pending.get(battleId).mutationId = "replacement";
        else f.store.discards.clear();
      }
      return transaction(mode, ...args);
    };
    await assert.rejects(f.store.discardPending(battleId, token), /aborted/);
    assert.equal(f.pending.size, 1);
  }
});

test("a late discard preparation cannot revive a revoked confirmation", async () => {
  for (const change of ["closed", "cancelled", "new-confirmation"]) {
    const f = fixture();
    f.pending.set(battleId, { battleId });
    const pending = f.store.pending.bind(f.store);
    let release;
    f.store.pending = async (id) => {
      const entry = await pending(id);
      await new Promise((resolve) => {
        release = resolve;
      });
      return entry;
    };
    const older = f.store.prepareDiscard(battleId);
    await new Promise(setImmediate);
    f.store.pending = pending;
    let newer;
    if (change === "closed") f.store.close();
    else if (change === "cancelled") f.store.cancelDiscard();
    else newer = await f.store.prepareDiscard(battleId);
    release();
    await assert.rejects(older, /discard changed/);
    assert.equal(f.store.discards.size, newer ? 1 : 0);
    if (newer) await f.store.discardPending(battleId, newer);
  }
});

test("discard preparation rejects requests replaced or withdrawn during hashing", async (t) => {
  for (const change of ["replacement", "withdrawal"]) {
    const f = fixture();
    f.pending.set(battleId, { battleId, mutationId: "original" });
    f.rows.set(battleId, structuredClone(original));
    f.store.request = () =>
      assert.fail("confirmation must not use the network");
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const mocked = t.mock.method(crypto.subtle, "digest", async (...args) => {
      const result = await digest(...args);
      if (change === "withdrawal") f.pending.delete(battleId);
      else f.pending.get(battleId).mutationId = "replacement";
      return result;
    });
    try {
      await assert.rejects(f.store.prepareDiscard(battleId), /outbox changed/);
      assert.equal(f.store.discards.size, 0);
      assert.deepEqual(f.rows.get(battleId), original);
      assert.deepEqual(f.state.authority, original);
      assert.deepEqual(
        f.pending.get(battleId),
        change === "withdrawal"
          ? undefined
          : { battleId, mutationId: "replacement" },
      );
    } finally {
      mocked.mock.restore();
      f.store.close();
    }
  }
});

test("temporary edits and finish reject authority changed since the editor opened", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const change of [
      (value) => value.revision++,
      (value) => value.payload.moves.push("protect"),
      (value) => value.lastAcceptedEditAt++,
      (value) => {
        value.finishedAt = 2000;
      },
    ]) {
      const f = syncFixture();
      const expected = structuredClone(f.state.authority);
      change(f.state.authority);
      const server = structuredClone(f.state.authority);
      await assert.rejects(
        f.store.enqueue(battleId, operation, original.payload, expected),
        /authority changed/,
      );
      assert.equal(f.pending.size, 0);
      assert.equal(f.rows.size, 0);
      assert.equal(f.requests.length, 0);
      assert.deepEqual(f.state.authority, server);
    }
  }
});

test("temporary enqueue requires the original owner and battle authority", async () => {
  for (const change of [
    () => undefined,
    (value) => ({ ...value, ownerId: "another-owner" }),
    (value) => ({ ...value, battleId: crypto.randomUUID() }),
  ]) {
    const f = syncFixture();
    let requests = 0;
    f.store.request = async () => {
      requests++;
      throw new Error("unexpected request");
    };
    await assert.rejects(
      f.store.enqueue(
        battleId,
        "edit",
        original.payload,
        change(f.state.authority),
      ),
    );
    assert.equal(requests, 0);
    assert.equal(f.pending.size, 0);
  }
});

test("temporary database is owner-partitioned and closes a late blocked open", async () => {
  for (const owner of ["", null, "x".repeat(257)])
    await assert.rejects(openTemporaryLocal(owner));
  let opening;
  let closed = 0;
  let created = 0;
  const indexedDB = {
    open(name, version) {
      assert.equal(name, "poke-ciel-temporary-v1:owner");
      assert.equal(version, 2);
      opening = {
        result: {
          close() {
            closed++;
          },
          createObjectStore(name, options) {
            assert.ok(["envelopes", "outbox"].includes(name));
            assert.equal(options.keyPath, "battleId");
            created++;
          },
        },
      };
      return opening;
    },
  };
  const blocked = openTemporaryLocal("owner", { indexedDB });
  opening.onupgradeneeded({ oldVersion: 0 });
  opening.onblocked();
  await assert.rejects(blocked, /blocked/);
  opening.onsuccess();
  assert.equal(closed, 1);
  assert.equal(created, 2);
  const failed = openTemporaryLocal("owner", { indexedDB });
  opening.onupgradeneeded({ oldVersion: 1 });
  assert.equal(created, 3); // Only the additive outbox store on v1 upgrade.
  opening.error = new Error("open failure");
  opening.onerror();
  await assert.rejects(failed, /open failure/);
  const pending = openTemporaryLocal("owner", { indexedDB });
  opening.onsuccess();
  const store = await pending;
  store.db.onversionchange();
  assert.equal(store.closed, true);
});

// Transaction adapter models commit/abort and snapshot isolation. The separate
// browser test exercises the actual IndexedDB implementation.
function fixture() {
  const rows = new Map();
  const pending = new Map();
  const rejectionRows = new Map();
  const rejections = {
    async get(key) {
      return structuredClone(rejectionRows.get(key));
    },
    async put(record) {
      rejectionRows.set(record.entryHash, structuredClone(record));
    },
    async claimCreate(battleId, entryHash, automatic) {
      const record = rejectionRows.get(entryHash);
      if (
        record?.battleId !== battleId ||
        (record.status !== "ready" &&
          (automatic || ![400, 404, 409, 410, 422].includes(record.status)))
      )
        return false;
      rejectionRows.set(entryHash, { battleId, entryHash, status: "unknown" });
      return true;
    },
    close() {},
  };
  const state = {
    time: 3000,
    elapsed: 0,
    authority: structuredClone(original),
    status: 200,
  };
  const db = {
    close() {},
    transaction() {
      const writes = new Map();
      let aborted = false;
      const tx = {
        abort() {
          if (aborted) return;
          aborted = true;
          queueMicrotask(() => tx.onabort());
        },
        objectStore(name) {
          const target = name === "outbox" ? pending : rows;
          return {
            transaction: tx,
            getAllKeys() {
              const request = {};
              queueMicrotask(() => {
                if (aborted) return;
                request.result = [...target.keys()];
                request.onsuccess();
              });
              return request;
            },
            count() {
              const request = {};
              queueMicrotask(() => {
                if (aborted) return;
                request.result = target.size;
                request.onsuccess();
              });
              return request;
            },
            get(key) {
              const request = {};
              queueMicrotask(() => {
                if (aborted) return;
                state.beforeRead?.();
                request.result = structuredClone(target.get(key));
                request.onsuccess();
              });
              return request;
            },
            put(value) {
              writes.set(`${name}:${value.battleId}`, {
                target,
                key: value.battleId,
                value: structuredClone(value),
              });
            },
            delete(key) {
              writes.set(`${name}:${key}`, { target, key, deleted: true });
            },
          };
        },
      };
      setImmediate(() => {
        if (aborted) return;
        if (state.failCommit) return tx.abort();
        for (const { target, key, value, deleted } of writes.values()) {
          if (deleted) target.delete(key);
          else target.set(key, value);
        }
        state.onCommit?.();
        tx.oncomplete();
      });
      return tx;
    },
  };
  const request = async (path, options) => {
    assert.equal(path, `/api/temporary/${battleId}`);
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "same-origin");
    if (state.offline) throw new Error("offline");
    await state.wait?.();
    return Response.json(state.authority, { status: state.status });
  };
  const store = new TemporaryLocal(
    db,
    "owner",
    request,
    () => state.time,
    () => state.elapsed,
    rejections,
  );
  return { store, state, rows, pending, rejections, rejectionRows };
}

async function retirementFixture(reason = "expired") {
  const f = fixture();
  await f.store.enqueueCreate(battleId, original.payload);
  f.rows.set(battleId, structuredClone(original));
  f.retirement = {
    schemaVersion: 1,
    battleId,
    ownerId: "owner",
    revision: 0,
    reason,
  };
  f.posts = 0;
  f.store.request = async (path, options) => {
    if (options.method === "POST") {
      f.posts++;
      return Response.json({ code: "temporary_conflict" }, { status: 409 });
    }
    assert.equal(path, `/api/temporary/${battleId}/retirement`);
    assert.equal(options.cache, "no-store");
    assert.equal(options.credentials, "same-origin");
    return Response.json(f.retirement);
  };
  return f;
}

test("cache retirement runs without replay and preserves bytes without authority", async () => {
  for (const failure of [null, "offline", "revoked"]) {
    const f = await retirementFixture();
    f.pending.clear();
    const before = structuredClone([...f.rows]);
    f.state.time = 2000 + RETENTION_MS - 1;
    await f.store.retireCached();
    assert.deepEqual([...f.rows], before);
    f.state.time++;
    if (failure)
      f.store.request = async () => {
        if (failure === "offline") throw new Error("offline");
        return new Response(null, { status: 401 });
      };
    if (failure === "revoked") await assert.rejects(f.store.retireCached());
    else await f.store.retireCached();
    assert.deepEqual([...f.rows], failure ? before : []);
    assert.equal(f.posts, 0);
  }
});

test("authoritative retirement atomically clears expired cache and edit/finish requests", async () => {
  for (const operation of ["edit", "finish", null]) {
    for (const reason of ["expired", "deleted"]) {
      const f = await retirementFixture(reason);
      f.pending.delete(battleId);
      if (operation)
        f.pending.set(battleId, {
          battleId,
          authority: structuredClone(original),
          mutation: {
            schemaVersion: 1,
            operation,
            baseRevision: 0,
            mutationId: crypto.randomUUID(),
            ...(operation === "edit" ? { payload: original.payload } : {}),
          },
        });
      const snapshot = structuredClone(f.pending.get(battleId));
      f.state.time = 2000 + RETENTION_MS - 1;
      assert.equal(await f.store.retireExpiredBattle(battleId), false);
      assert.deepEqual(f.pending.get(battleId), snapshot);
      f.state.time++;
      assert.equal(await f.store.retireExpiredBattle(battleId), true);
      assert.equal(f.rows.has(battleId), false);
      assert.equal(f.pending.has(battleId), false);
      assert.equal(f.posts, 0);
      if (operation) {
        // Another old connection can restore its durable request after cleanup.
        // Reconcile it again without ever transmitting the expired payload.
        f.pending.set(battleId, snapshot);
        await f.store.flushPending();
        assert.equal(f.pending.has(battleId), false);
        assert.equal(f.posts, 0);
      }
    }
  }
});

test("retirement preserves unknown creates, legacy bytes, newer revisions and failed authority", async () => {
  for (const failure of [
    "create",
    "legacy",
    "newer",
    "404",
    "offline",
    "commit",
    "owner",
    "version",
  ]) {
    const f = await retirementFixture();
    f.state.time = 2000 + RETENTION_MS;
    if (failure !== "create") f.pending.delete(battleId);
    if (failure === "legacy")
      f.rows.set(battleId, { battleId, privatePayload: "original" });
    if (failure === "newer") f.rows.set(battleId, { ...original, revision: 1 });
    if (failure === "owner") f.retirement.ownerId = "other";
    if (failure === "version") f.retirement.schemaVersion = 99;
    if (failure === "404")
      f.store.request = async () => new Response(null, { status: 404 });
    if (failure === "offline")
      f.store.request = async () => {
        throw new Error("offline");
      };
    if (failure === "commit") {
      const request = f.store.request;
      f.store.request = async (...args) => {
        const result = await request(...args);
        f.state.failCommit = true;
        return result;
      };
    }
    const cache = structuredClone(f.rows.get(battleId));
    const pending = structuredClone(f.pending.get(battleId));
    await assert.rejects(f.store.retireExpiredBattle(battleId));
    assert.deepEqual(f.rows.get(battleId), cache);
    assert.deepEqual(f.pending.get(battleId), pending);
  }
});

test("retirement refuses concurrent cache/outbox replacement and late logout", async () => {
  for (const change of ["cache", "outbox", "logout"]) {
    const f = await retirementFixture();
    f.pending.delete(battleId);
    f.state.time = 2000 + RETENTION_MS;
    const request = f.store.request;
    f.store.request = async (...args) => {
      const response = await request(...args);
      if (change === "cache")
        f.rows.set(battleId, { ...original, revision: 2 });
      if (change === "outbox")
        f.pending.set(battleId, { battleId, unknownRequest: true });
      if (change === "logout") f.store.close();
      return response;
    };
    await assert.rejects(f.store.retireExpiredBattle(battleId));
    assert.equal(f.rows.has(battleId), true);
    if (change === "outbox") assert.equal(f.pending.has(battleId), true);
  }
});

test("background pass retires cache-only records after expiry and leaves creates pending", async () => {
  const f = await retirementFixture();
  const entry = structuredClone(f.pending.get(battleId));
  f.state.time = 2000 + RETENTION_MS;
  await f.store.flushPending();
  assert.deepEqual(f.pending.get(battleId), entry);
  f.pending.delete(battleId);
  await f.store.flushPending();
  assert.equal(f.rows.has(battleId), false);
});

test("internal payload and abandoned lifecycle boundaries require terminal authority", async () => {
  for (const kind of ["internal", "abandoned"]) {
    for (const offset of [-1, 0, 1]) {
      const f = await retirementFixture();
      f.pending.delete(battleId);
      const value = structuredClone(original);
      if (kind === "internal") f.retirement.reason = "deleted";
      const deadline =
        kind === "internal" ? 5000 : 1000 + ABANDONMENT_MS + RETENTION_MS;
      if (kind === "abandoned") value.finishedAt = null;
      else
        value.payload = {
          schemaVersion: 1,
          revision: 0,
          targetPokemonId: battleId,
          candidates: [],
          weightMeaning: "approximate",
          contradictions: [],
          observationIds: [],
          observationHash: "synthetic",
          search: { explored: 0, unexplored: 1, cutoffReason: "budget" },
          versions: {
            rulesetId: "synthetic",
            dataVersion: "fixture-1",
            engineVersion: "fixture-1",
            inferenceVersion: "fixture-1",
            metaVersion: null,
          },
          calculatedAt: new Date(1000).toISOString(),
          expiresAt: new Date(deadline).toISOString(),
        };
      f.rows.set(battleId, value);
      f.state.time = deadline + offset;
      assert.equal(await f.store.retireExpiredBattle(battleId), offset >= 0);
      assert.equal(f.rows.has(battleId), offset < 0);
      assert.equal(f.posts, 0);
    }
  }
});

test("retired create adoption requires explicit confirmation and atomically removes only local bytes", async () => {
  for (const reason of ["expired", "deleted"]) {
    const f = await retirementFixture(reason);
    const entry = structuredClone(f.pending.get(battleId));
    const confirmation = await f.store.prepareRetiredCreate(battleId);
    assert.equal(confirmation.reason, reason);
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.deepEqual(f.rows.get(battleId), original);
    await assert.rejects(f.store.discardPending(battleId, "wrong"));
    await f.store.discardPending(battleId, confirmation.token);
    assert.equal(f.pending.has(battleId), false);
    assert.equal(f.rows.has(battleId), false);
    assert.equal(f.posts, 1);
    await assert.rejects(f.store.discardPending(battleId, confirmation.token));
  }
});

test("retired create preparation never treats unknown outcomes or ordinary 404 as authority", async () => {
  for (const status of [200, 404, 409, 500, 401, 403]) {
    const f = await retirementFixture();
    const originalRequest = f.store.request;
    if (status === 200)
      f.store.request = async () => {
        throw new Error("offline");
      };
    else
      f.store.request = async (path, options) =>
        options.method === "POST"
          ? originalRequest(path, options)
          : Response.json({}, { status });
    await assert.rejects(f.store.prepareRetiredCreate(battleId));
    assert.equal(f.pending.size, 1);
    assert.deepEqual(f.rows.get(battleId), original);
    assert.equal(f.store.discards.size, 0);
  }
  for (const change of [
    { ownerId: "other" },
    { battleId: crypto.randomUUID() },
    { schemaVersion: 2 },
    { revision: -1 },
    { reason: "live" },
    { payload: "private" },
  ]) {
    const f = await retirementFixture();
    Object.assign(f.retirement, change);
    await assert.rejects(f.store.prepareRetiredCreate(battleId));
    assert.equal(f.pending.size, 1);
  }
});

test("retired create preparation preserves incompatible caches and cancels late confirmations", async () => {
  for (const value of [
    { ...original, schemaVersion: 2 },
    { ...original, ownerId: "other" },
    { ...original, battleId: crypto.randomUUID() },
    { ...original, revision: 1 },
  ]) {
    const f = await retirementFixture();
    f.rows.set(battleId, value);
    await assert.rejects(f.store.prepareRetiredCreate(battleId));
    assert.deepEqual(f.rows.get(battleId), value);
    assert.equal(f.pending.size, 1);
  }
  for (const action of ["cancel", "close", "replace", "expire"]) {
    const f = await retirementFixture();
    const request = f.store.request;
    f.store.request = async (path, options) => {
      const response = await request(path, options);
      if (!options.method) {
        if (action === "cancel") f.store.cancelDiscard();
        if (action === "close") f.store.close();
        if (action === "replace") f.pending.set(battleId, { changed: true });
        if (action === "expire") f.state.time += ABANDONMENT_MS;
      }
      return response;
    };
    await assert.rejects(f.store.prepareRetiredCreate(battleId));
    assert.equal(f.pending.size, 1);
    assert.equal(f.store.discards.size, 0);
  }
  const f = await retirementFixture();
  f.pending.delete(battleId);
  await assert.rejects(
    f.store.prepareRetiredCreate(battleId),
    /create required/,
  );
});

test("retired create confirmation preserves originals on authority, cache, request or transaction changes", async () => {
  for (const change of [
    "authority",
    "cache",
    "pending",
    "cancel",
    "abort",
    "close",
    "cacheDuringTransaction",
  ]) {
    const f = await retirementFixture();
    const confirmation = await f.store.prepareRetiredCreate(battleId);
    if (change === "authority") f.retirement.revision++;
    if (change === "cache") f.rows.set(battleId, { ...original, revision: 1 });
    if (change === "pending") f.pending.set(battleId, { incompatible: true });
    if (change === "cancel") f.store.cancelDiscard();
    if (change === "abort") f.state.failCommit = true;
    if (change === "close") f.store.close();
    if (change === "cacheDuringTransaction") {
      let reads = 0;
      f.state.beforeRead = () => {
        if (++reads === 3) f.rows.set(battleId, { ...original, revision: 1 });
      };
    }
    const expectedPending = structuredClone(f.pending.get(battleId));
    await assert.rejects(f.store.discardPending(battleId, confirmation.token));
    assert.deepEqual(f.pending.get(battleId), expectedPending);
    assert.equal(f.rows.size, 1);
    assert.equal(f.posts, 1);
  }
});

test("pending count includes incompatible records without reading authority or changing data", async () => {
  const { store, state, pending } = fixture();
  state.offline = true;
  assert.equal(await store.pendingCount(), 0);
  pending.set(battleId, { battleId, unknown: true });
  assert.equal(await store.pendingCount(), 1);
  assert.deepEqual(pending.get(battleId), { battleId, unknown: true });
  state.failCommit = true;
  await assert.rejects(store.pendingCount(), /aborted/);
  store.close();
  await assert.rejects(store.pendingCount(), /closed/);
});

test("temporary cache refresh/read rechecks live authority and returns isolated values", async () => {
  const { store, rows } = fixture();
  const saved = await store.refresh(battleId);
  assert.deepEqual(await store.read(battleId), original);
  saved.payload.moves.push("tackle");
  assert.deepEqual(rows.get(battleId), original);
  assert.equal(await store.read(crypto.randomUUID()), null);
});

test("temporary read rejects cache replacement during authority lookup without changing durable bytes", async () => {
  for (const replacement of [
    undefined,
    { ...original, revision: 1 },
    { ...original, revision: 1, deletedAt: 3000, payload: null },
    { battleId, schemaVersion: 99 },
  ]) {
    const f = fixture();
    await f.store.refresh(battleId);
    f.pending.set(battleId, { battleId, privateRequest: "unchanged" });
    f.state.wait = async () => {
      if (replacement === undefined) f.rows.delete(battleId);
      else f.rows.set(battleId, structuredClone(replacement));
    };
    assert.equal(await f.store.read(battleId), null);
    assert.deepEqual(f.rows.get(battleId), replacement);
    assert.deepEqual(f.pending.get(battleId), {
      battleId,
      privateRequest: "unchanged",
    });
    assert.deepEqual(f.state.authority, original);
  }
});

test("temporary read rechecks expiry, close and failed commit after its final cache lookup", async () => {
  for (const failure of ["expiry", "close", "commit"]) {
    const f = fixture();
    await f.store.refresh(battleId);
    f.state.wait = async () => {
      f.state.onCommit = () => {
        if (failure === "expiry") f.state.time = 2000 + RETENTION_MS;
        if (failure === "close") f.store.close();
      };
      if (failure === "commit") f.state.failCommit = true;
    };
    await assert.rejects(f.store.read(battleId));
    assert.deepEqual(f.rows.get(battleId), original);
    assert.deepEqual(f.state.authority, original);
  }
});

test("temporary cache never serves offline, stale, other-owner or malformed authority", async () => {
  for (const change of [
    { offline: true },
    { status: 404 },
    { status: 503 },
    { authority: { ...original, ownerId: "other" } },
    { authority: { ...original, battleId: crypto.randomUUID() } },
    { authority: { ...original, schemaVersion: 2 } },
    { authority: { ...original, deletedAt: 3000, payload: null } },
    { authority: { ...original, revision: 1 } },
    { authority: { ...original, finishedAt: null } },
    {
      authority: {
        ...original,
        payload: { ...original.payload, moves: ["tackle"] },
      },
    },
  ]) {
    const { store, rows, state } = fixture();
    await store.refresh(battleId);
    Object.assign(state, change);
    let result;
    try {
      result = await store.read(battleId);
    } catch {
      result = null;
    }
    assert.equal(result, null);
    assert.deepEqual(rows.get(battleId), original);
  }
});

test("temporary cache enforces exact expiry and a monotonic local clock", async () => {
  const { store, state, rows } = fixture();
  await store.refresh(battleId);
  state.time = 2000 + RETENTION_MS - 1;
  assert.deepEqual(await store.read(battleId), original);
  state.time++;
  await assert.rejects(store.read(battleId));
  state.time = 3000;
  await assert.rejects(store.read(battleId));
  assert.deepEqual(rows.get(battleId), original);
});

test("temporary cache retains abandoned metadata and rejects the exact 37-day boundary", async () => {
  const { store, state, rows } = fixture();
  state.authority.finishedAt = null;
  await store.refresh(battleId);
  const saved = structuredClone(rows.get(battleId));
  state.time = 1000 + ABANDONMENT_MS;
  assert.deepEqual(await store.read(battleId), saved);
  state.time += RETENTION_MS - 1;
  assert.deepEqual(await store.read(battleId), saved);
  state.time++;
  await assert.rejects(store.read(battleId));
  assert.deepEqual(rows.get(battleId), saved);
});

test("temporary cache rejects invalid clocks before fetching or writing", async () => {
  for (const time of [-1, NaN, Infinity, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    const { store, state, rows } = fixture();
    state.time = time;
    await assert.rejects(store.refresh(battleId), /clock/);
    assert.equal(rows.size, 0);
  }
});

test("temporary cache does not let a late old response overwrite a newer refresh", async () => {
  const { store, rows } = fixture();
  let release;
  let sent = 0;
  store.request = async () => {
    if (sent++ === 0)
      await new Promise((resolve) => {
        release = resolve;
      });
    else return Response.json({ ...original, revision: 1 });
    return Response.json(original);
  };
  const old = store.refresh(battleId);
  await store.refresh(battleId);
  release();
  await assert.rejects(old);
  assert.equal(rows.get(battleId).revision, 1);
});

test("temporary refresh rejects cache replacement after saving without repairing durable bytes", async () => {
  for (const replacement of [
    undefined,
    { ...original, revision: 1 },
    { ...original, revision: 1, deletedAt: 3000, payload: null },
    { battleId, schemaVersion: 99 },
  ]) {
    const f = fixture();
    f.pending.set(battleId, { battleId, privateRequest: "unchanged" });
    f.state.onCommit = () => {
      f.state.onCommit = null;
      if (replacement === undefined) f.rows.delete(battleId);
      else f.rows.set(battleId, structuredClone(replacement));
    };
    await assert.rejects(f.store.refresh(battleId), /cache changed/);
    assert.deepEqual(f.rows.get(battleId), replacement);
    assert.deepEqual(f.pending.get(battleId), {
      battleId,
      privateRequest: "unchanged",
    });
    assert.deepEqual(f.state.authority, original);
  }
});

test("temporary refresh rechecks expiry, close and failure at its final lookup", async () => {
  for (const failure of ["expiry", "close", "commit"]) {
    const f = fixture();
    let commits = 0;
    f.state.onCommit = () => {
      commits++;
      if (failure === "commit" && commits === 1) f.state.failCommit = true;
      if (commits !== 2) return;
      if (failure === "expiry") f.state.time = 2000 + RETENTION_MS;
      if (failure === "close") f.store.close();
    };
    await assert.rejects(f.store.refresh(battleId));
    assert.deepEqual(f.rows.get(battleId), original);
    assert.deepEqual(f.state.authority, original);
  }
});

test("temporary cache rejects expiry during commit and preserves failed transactions", async () => {
  const { store, state, rows } = fixture();
  state.failCommit = true;
  await assert.rejects(store.refresh(battleId));
  assert.equal(rows.size, 0);
  state.failCommit = false;
  state.onCommit = () => {
    state.time = 2000 + RETENTION_MS;
  };
  await assert.rejects(store.refresh(battleId));
  await assert.rejects(store.read(battleId));
});

test("temporary cache cannot overwrite newer, incompatible or tombstoned bytes", async () => {
  for (const previous of [
    { ...original, revision: 2 },
    { ...original, payload: { ...original.payload, moves: ["tackle"] } },
    { ...original, schemaVersion: 2 },
    { ...original, ownerId: "other" },
    { ...original, deletedAt: 3000, payload: null },
  ]) {
    const { store, rows } = fixture();
    rows.set(battleId, previous);
    await assert.rejects(store.refresh(battleId));
    assert.deepEqual(rows.get(battleId), previous);
  }
  const { store, rows, state } = fixture();
  await store.refresh(battleId);
  state.authority = { ...original, revision: 1 };
  await store.refresh(battleId);
  assert.deepEqual(rows.get(battleId), state.authority);
});

test("temporary cache revokes on logout/session failure and rejects late responses", async () => {
  for (const status of [401, 403]) {
    const { store, state, rows } = fixture();
    await store.refresh(battleId);
    state.status = status;
    await assert.rejects(store.read(battleId));
    state.status = 200;
    await assert.rejects(store.refresh(battleId));
    assert.deepEqual(rows.get(battleId), original);
  }
  const { store, state, rows } = fixture();
  let release;
  state.wait = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = store.refresh(battleId);
  store.close();
  release();
  await assert.rejects(pending);
  assert.equal(rows.size, 0);
});

test("temporary cache reaches expiry despite wall-clock rollback", async () => {
  const { store, state, rows } = fixture();
  state.time = 2000 + RETENTION_MS - 2;
  await store.refresh(battleId);
  state.time = 3000;
  state.elapsed = 1;
  assert.deepEqual(await store.read(battleId), original);
  state.elapsed = 2;
  await assert.rejects(store.read(battleId));
  await assert.rejects(store.refresh(battleId));
  assert.deepEqual(rows.get(battleId), original);
});

test("temporary cache rejects invalid elapsed clocks", async () => {
  for (const elapsed of [-1, NaN, Infinity]) {
    const { store, state, rows } = fixture();
    state.elapsed = elapsed;
    await assert.rejects(store.refresh(battleId), /clock/);
    assert.equal(rows.size, 0);
  }
  const { store, state, rows } = fixture();
  state.elapsed = 10;
  await store.refresh(battleId);
  state.elapsed = 9;
  await assert.rejects(store.read(battleId), /clock/);
  assert.deepEqual(rows.get(battleId), original);
});

function syncFixture() {
  const f = fixture();
  f.state.authority.finishedAt = null;
  const requests = [];
  const accepted = new Set();
  f.store.request = async (path, options) => {
    if (f.state.offline) throw new Error("offline");
    if (!path.endsWith("/sync"))
      return Response.json(f.state.authority, { status: f.state.status });
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.method, "POST");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.equal(options.signal, f.store.abort.signal);
    requests.push(options.body);
    const mutation = JSON.parse(options.body);
    if (
      f.state.conflict &&
      !accepted.has(mutation.mutationId) &&
      mutation.baseRevision < f.state.authority.revision
    )
      return Response.json({ code: "temporary_conflict" }, { status: 409 });
    if (f.state.syncStatus)
      return new Response(null, { status: f.state.syncStatus });
    if (f.state.authority.revision === mutation.baseRevision) {
      accepted.add(mutation.mutationId);
      f.state.authority = {
        ...f.state.authority,
        revision: mutation.baseRevision + 1,
        ...(mutation.operation === "edit"
          ? { payload: mutation.payload, lastAcceptedEditAt: f.state.time }
          : { finishedAt: f.state.time }),
      };
    }
    f.state.afterSync?.();
    if (f.state.lost) throw new Error("response lost");
    return Response.json(
      f.state.ack ?? { id: battleId, revision: mutation.baseRevision + 1 },
    );
  };
  return { ...f, requests };
}

test("acknowledged sync refuses a superseded cache without reviving or resending its request", async () => {
  for (const replacement of [
    undefined,
    { ...original, revision: 2 },
    { ...original, revision: 2, deletedAt: 3000, payload: null },
    { battleId, schemaVersion: 99 },
  ]) {
    const f = syncFixture();
    await f.store.enqueue(
      battleId,
      "edit",
      original.payload,
      f.state.authority,
    );
    f.state.onCommit = () => {
      if (f.pending.has(battleId)) return;
      f.state.onCommit = null;
      if (replacement === undefined) f.rows.delete(battleId);
      else f.rows.set(battleId, structuredClone(replacement));
    };
    await assert.rejects(f.store.flush(battleId), /cache changed/);
    assert.deepEqual(f.rows.get(battleId), replacement);
    assert.equal(f.pending.size, 0);
    assert.equal(f.state.authority.revision, 1);
    await f.store.flush(battleId);
    assert.equal(f.requests.length, 1);
  }
});

test("acknowledged sync rechecks expiry, close and read commit failure after withdrawal", async () => {
  for (const failure of ["expiry", "close", "commit"]) {
    const f = syncFixture();
    await f.store.enqueue(
      battleId,
      "edit",
      original.payload,
      f.state.authority,
    );
    let withdrawn = false;
    f.state.onCommit = () => {
      if (f.pending.has(battleId)) return;
      if (!withdrawn) {
        withdrawn = true;
        if (failure === "commit") f.state.failCommit = true;
        return;
      }
      if (failure === "expiry") f.state.time = ABANDONMENT_MS * 2;
      if (failure === "close") f.store.close();
    };
    await assert.rejects(f.store.flush(battleId));
    assert.equal(f.pending.size, 0);
    assert.deepEqual(f.rows.get(battleId), f.state.authority);
    assert.equal(f.requests.length, 1);
  }
});

async function conflictFixture(operation = "edit") {
  const f = syncFixture();
  const payload = { ...original.payload, moves: ["protect"] };
  await f.store.enqueue(battleId, operation, payload, f.state.authority);
  f.state.authority = {
    ...f.state.authority,
    revision: 1,
    lastAcceptedEditAt: 2000,
    payload: { ...original.payload, moves: ["tackle"] },
  };
  f.state.conflict = true;
  return f;
}

test("conflict comparison respects existing cache authority without repairing it", async () => {
  for (const operation of ["create", "edit", "finish"]) {
    for (const kind of [
      "baseline",
      "current",
      "newer",
      "tombstone",
      "unknown",
      "owner",
      "identity",
      "payload",
    ]) {
      const f = await conflictFixture();
      if (operation === "create") {
        f.pending.clear();
        await f.store.enqueueCreate(battleId, original.payload);
      } else if (operation === "finish") {
        f.pending.get(battleId).mutation.operation = "finish";
        delete f.pending.get(battleId).mutation.payload;
      }
      const current = structuredClone(f.state.authority);
      const cached = {
        baseline: { ...original, finishedAt: null },
        current,
        newer: { ...current, revision: 2 },
        tombstone: { ...current, deletedAt: 3000, payload: null },
        unknown: { battleId, schemaVersion: 99 },
        owner: { ...current, ownerId: "another-owner" },
        identity: { ...current, battleId: crypto.randomUUID() },
        payload: { ...current, payload: original.payload },
      }[kind];
      f.rows.set(battleId, structuredClone(cached));
      const pending = structuredClone([...f.pending]);
      if (["baseline", "current"].includes(kind)) {
        const comparison = await f.store.compareConflict(battleId);
        assert.deepEqual(comparison.current, current);
        assert.equal(f.store.comparisons.size, 1);
      } else {
        await assert.rejects(f.store.compareConflict(battleId));
        assert.equal(f.store.comparisons.size, 0);
      }
      assert.deepEqual(f.rows.get(battleId), cached);
      assert.deepEqual([...f.pending], pending);
      assert.deepEqual(f.state.authority, current);
      assert.equal(f.requests.length, 1);
      f.store.close();
    }
  }
});

test("conflict comparison rejects cache replacement or removal during hashing", async (t) => {
  for (const replacement of [
    undefined,
    { ...original, revision: 2, finishedAt: null },
    { ...original, revision: 2, deletedAt: 3000, payload: null },
    { battleId, schemaVersion: 99 },
  ]) {
    const f = await conflictFixture();
    f.rows.set(battleId, { ...original, finishedAt: null });
    const pending = structuredClone([...f.pending]);
    const current = structuredClone(f.state.authority);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let hashes = 0;
    const mocked = t.mock.method(crypto.subtle, "digest", async (...args) => {
      const result = await digest(...args);
      if (++hashes === 3) {
        if (replacement === undefined) f.rows.delete(battleId);
        else f.rows.set(battleId, structuredClone(replacement));
      }
      return result;
    });
    try {
      await assert.rejects(f.store.compareConflict(battleId), /cache changed/);
      assert.equal(hashes, 3);
      assert.equal(f.store.comparisons.size, 0);
      assert.deepEqual(f.rows.get(battleId), replacement);
      assert.deepEqual([...f.pending], pending);
      assert.deepEqual(f.state.authority, current);
      assert.equal(f.requests.length, 1);
    } finally {
      mocked.mock.restore();
      f.store.close();
    }
  }
});

test("conflict comparison rechecks expiry and revocation after its final snapshot", async (t) => {
  for (const failure of ["expiry", "close", "commit", "cancel"]) {
    const f = await conflictFixture();
    const pending = structuredClone([...f.pending]);
    const current = structuredClone(f.state.authority);
    // The final snapshot reads both stores after rejection hashing and GET.
    let hashes = 0;
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const mocked = t.mock.method(crypto.subtle, "digest", async (...args) => {
      const result = await digest(...args);
      hashes++;
      return result;
    });
    const transaction = f.store.transaction.bind(f.store);
    f.store.transaction = (mode, operation, stores) => {
      if (hashes === 3 && mode === "readonly" && stores?.includes("outbox")) {
        f.state.onCommit = () => {
          if (failure === "expiry") f.state.time = ABANDONMENT_MS * 2;
          if (failure === "close") f.store.close();
          if (failure === "cancel") f.store.cancelComparison();
        };
        if (failure === "commit") f.state.failCommit = true;
      }
      return transaction(mode, operation, stores);
    };
    try {
      await assert.rejects(f.store.compareConflict(battleId));
      assert.equal(hashes, 3);
      assert.equal(f.store.comparisons.size, 0);
      assert.deepEqual([...f.pending], pending);
      assert.deepEqual(f.state.authority, current);
      assert.equal(f.requests.length, 1);
    } finally {
      mocked.mock.restore();
      f.store.close();
    }
  }
});

test("conflict proof belongs to the transmitted request even if the original outbox is restored", async () => {
  for (const operation of ["create", "edit", "finish"]) {
    for (const change of ["identity", "payload"]) {
      if (operation === "finish" && change === "payload") continue;
      const f = await conflictFixture(
        operation === "create" ? "edit" : operation,
      );
      if (operation === "create") {
        f.pending.clear();
        await f.store.enqueueCreate(battleId, original.payload);
      }
      const entry = structuredClone(f.pending.get(battleId));
      const replacement = structuredClone(entry);
      if (change === "identity")
        replacement.mutation.mutationId = crypto.randomUUID();
      else replacement.mutation.payload.moves = ["surf"];
      const authority = structuredClone(f.state.authority);
      const cache = structuredClone([...f.rows]);
      const flush = f.store.flush.bind(f.store);
      const request = f.store.request;
      f.store.flush = async (id) => {
        // The comparison has already read A; the sender now reads B.
        f.pending.set(battleId, structuredClone(replacement));
        return flush(id);
      };
      f.store.request = async (path, options) => {
        const response = await request(path, options);
        if (path.endsWith("/sync")) {
          assert.equal(response.status, 409);
          // Restore A before the comparison checks durable bytes (ABA).
          f.pending.set(battleId, structuredClone(entry));
        }
        return response;
      };
      if (operation === "create") {
        // Replaced bytes have no ready marker: a legacy or another tab's
        // unknown create cannot be transmitted merely to obtain a conflict.
        await assert.rejects(f.store.compareConflict(battleId), /quarantined/);
        assert.deepEqual(f.pending.get(battleId), replacement);
        assert.equal(f.requests.length, 0);
        assert.equal(f.store.comparisons.size, 0);
        continue;
      }
      await assert.rejects(
        f.store.compareConflict(battleId),
        /rejected request changed/,
      );
      assert.equal(f.store.comparisons.size, 0);
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.deepEqual([...f.rows], cache);
      assert.deepEqual(f.state.authority, authority);
      assert.deepEqual(f.requests.map(JSON.parse), [replacement.mutation]);
      // A fresh rejection of A can still authorize explicit server adoption.
      f.store.flush = flush;
      f.store.request = request;
      const comparison = await f.store.compareConflict(battleId);
      await f.store.adoptConflict(battleId, comparison.token);
      assert.equal(f.pending.size, 0);
      assert.deepEqual(f.rows.get(battleId), authority);
      assert.deepEqual(f.state.authority, authority);
      assert.deepEqual(f.requests.map(JSON.parse), [
        replacement.mutation,
        entry.mutation,
      ]);
    }
  }
});

test("temporary conflict compares three isolated versions and explicitly rebases edit or finish", async () => {
  for (const operation of ["edit", "finish"]) {
    const f = await conflictFixture(operation);
    const originalEntry = structuredClone(f.pending.get(battleId));
    const comparison = await f.store.compareConflict(battleId);
    assert.deepEqual(Object.keys(f.store.comparisons.get(battleId)).sort(), [
      "currentHash",
      "entryHash",
      "token",
    ]);
    assert.equal(comparison.operation, operation);
    assert.deepEqual(comparison.baseline.payload.moves, []);
    assert.deepEqual(comparison.current.payload.moves, ["tackle"]);
    assert.deepEqual(
      comparison.payload?.moves ?? null,
      operation === "edit" ? ["protect"] : null,
    );
    assert.deepEqual(f.pending.get(battleId), originalEntry);
    assert.equal(f.requests.length, 1);
    // UI snapshots cannot replace the stored comparison or proposed payload.
    comparison.current.revision = 50;
    comparison.current.payload.moves.push("surf");
    if (comparison.payload) comparison.payload.moves.push("surf");
    await f.store.resolveConflict(battleId, comparison.token);
    const replacement = JSON.parse(f.requests[1]);
    assert.equal(replacement.baseRevision, 1);
    assert.notEqual(replacement.mutationId, originalEntry.mutation.mutationId);
    assert.equal(f.state.authority.revision, 2);
    assert.equal(f.pending.size, 0);
    if (operation === "edit")
      assert.deepEqual(f.state.authority.payload.moves, ["protect"]);
    else assert.equal(f.state.authority.finishedAt, f.state.time);
    await assert.rejects(
      f.store.resolveConflict(battleId, comparison.token),
      /comparison required/,
    );
  }
});

test("explicit server adoption withdraws only the compared edit or finish without sending", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const finished of [false, true]) {
      const f = await conflictFixture(operation);
      if (finished) f.state.authority.finishedAt = 2000;
      const comparison = await f.store.compareConflict(battleId);
      const server = structuredClone(f.state.authority);
      const unrelated = crypto.randomUUID();
      f.pending.set(unrelated, { battleId: unrelated, unknown: true });
      await f.store.adoptConflict(battleId, comparison.token);
      assert.equal(f.pending.has(battleId), false);
      assert.deepEqual(f.rows.get(battleId), server);
      assert.deepEqual(f.state.authority, server);
      assert.equal(f.requests.length, 1); // comparison's exact-wire replay only
      assert.deepEqual(f.pending.get(unrelated), {
        battleId: unrelated,
        unknown: true,
      });
      await assert.rejects(
        f.store.adoptConflict(battleId, comparison.token),
        /comparison required/,
      );
    }
  }
});

test("server adoption detects cache replacement after withdrawal without restoring the request", async () => {
  for (const replacement of [
    undefined,
    { ...original, revision: 2 },
    { ...original, revision: 2, deletedAt: 3000, payload: null },
    { battleId, schemaVersion: 99 },
  ]) {
    const f = await conflictFixture();
    const comparison = await f.store.compareConflict(battleId);
    const authority = structuredClone(f.state.authority);
    f.state.onCommit = () => {
      if (f.pending.has(battleId)) return;
      f.state.onCommit = null;
      if (replacement === undefined) f.rows.delete(battleId);
      else f.rows.set(battleId, structuredClone(replacement));
    };
    await assert.rejects(
      f.store.adoptConflict(battleId, comparison.token),
      /cache changed/,
    );
    assert.deepEqual(f.rows.get(battleId), replacement);
    assert.equal(f.pending.has(battleId), false);
    assert.deepEqual(f.state.authority, authority);
    assert.equal(f.requests.length, 1);
    assert.equal(f.store.comparisons.size, 0);
  }
});

test("server adoption rechecks expiry, close and commit failure after withdrawal", async () => {
  for (const failure of ["expiry", "close", "commit"]) {
    const f = await conflictFixture();
    const comparison = await f.store.compareConflict(battleId);
    const authority = structuredClone(f.state.authority);
    let withdrawn = false;
    f.state.onCommit = () => {
      if (f.pending.has(battleId)) return;
      if (!withdrawn) {
        withdrawn = true;
        if (failure === "commit") f.state.failCommit = true;
        return;
      }
      if (failure === "expiry") f.state.time = ABANDONMENT_MS * 2;
      if (failure === "close") f.store.close();
    };
    await assert.rejects(f.store.adoptConflict(battleId, comparison.token));
    assert.deepEqual(f.rows.get(battleId), authority);
    assert.equal(f.pending.has(battleId), false);
    assert.deepEqual(f.state.authority, authority);
    assert.equal(f.requests.length, 1);
    assert.equal(f.store.comparisons.size, 0);
  }
});

test("server adoption preserves requests on stale comparison, unavailable authority and failed commit", async () => {
  for (const failure of [
    "token",
    "offline",
    "revision",
    "outbox",
    "cache",
    "commit",
    "closed",
  ]) {
    const f = await conflictFixture();
    const comparison = await f.store.compareConflict(battleId);
    if (failure === "offline") f.state.offline = true;
    if (failure === "revision") f.state.authority.revision++;
    if (failure === "outbox")
      f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
    if (failure === "cache")
      f.rows.set(battleId, { ...f.state.authority, revision: 50 });
    if (failure === "commit") f.state.failCommit = true;
    if (failure === "closed") f.store.close();
    const entry = structuredClone(f.pending.get(battleId));
    const cached = structuredClone(f.rows.get(battleId));
    const server = structuredClone(f.state.authority);
    await assert.rejects(
      f.store.adoptConflict(
        battleId,
        failure === "token" ? "wrong" : comparison.token,
      ),
    );
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.deepEqual(f.rows.get(battleId), cached);
    assert.deepEqual(f.state.authority, server);
    assert.equal(f.requests.length, 1);
    if (failure === "commit") {
      f.state.failCommit = false;
      await f.store.adoptConflict(battleId, comparison.token);
      assert.equal(f.pending.has(battleId), false);
    }
  }
});

test("server adoption rechecks comparison and expiry inside the atomic transaction", async () => {
  for (const failure of ["comparison", "expiry"]) {
    const f = await conflictFixture();
    const comparison = await f.store.compareConflict(battleId);
    const entry = structuredClone(f.pending.get(battleId));
    const transaction = f.store.transaction.bind(f.store);
    f.store.transaction = (mode, ...args) => {
      if (mode === "readwrite")
        f.state.beforeRead = () => {
          if (failure === "comparison") f.store.comparisons.clear();
          else
            f.state.time =
              entry.authority.lastAcceptedEditAt +
              ABANDONMENT_MS +
              RETENTION_MS;
        };
      return transaction(mode, ...args);
    };
    await assert.rejects(f.store.adoptConflict(battleId, comparison.token));
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.equal(f.rows.size, 0);
    assert.equal(f.requests.length, 1);
  }
});

test("server adoption enforces the original deadline just before, at and after expiry despite clock rollback", async () => {
  for (const rollback of [false, true]) {
    for (const offset of [-1, 0, 1]) {
      const f = await conflictFixture();
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      const deadline =
        entry.authority.lastAcceptedEditAt + ABANDONMENT_MS + RETENTION_MS;
      const transaction = f.store.transaction.bind(f.store);
      const initialTime = f.state.time;
      f.store.transaction = (mode, ...args) => {
        if (mode === "readwrite") {
          let reads = 0;
          f.state.beforeRead = () => {
            // Exercise the second read: expiry while cache lookup was queued.
            if (++reads !== 2) return;
            f.state.time = rollback ? 0 : deadline + offset;
            if (rollback) f.state.elapsed = deadline + offset - initialTime;
          };
        }
        return transaction(mode, ...args);
      };
      if (offset < 0) {
        await f.store.adoptConflict(battleId, comparison.token);
        assert.equal(f.pending.has(battleId), false);
        assert.deepEqual(f.rows.get(battleId), f.state.authority);
      } else {
        await assert.rejects(f.store.adoptConflict(battleId, comparison.token));
        assert.deepEqual(f.pending.get(battleId), entry);
        assert.equal(f.rows.size, 0);
      }
      assert.equal(f.requests.length, 1);
      assert.equal(f.state.authority.revision, 1);
    }
  }
});

test("unknown outcomes and non-contract 409 never authorize temporary conflict replacement", async () => {
  for (const change of [
    { offline: true },
    { syncStatus: 503 },
    { syncStatus: 409 },
    { lost: true },
  ]) {
    const f = await conflictFixture();
    f.state.conflict = false;
    Object.assign(f.state, change);
    const entry = structuredClone(f.pending.get(battleId));
    await assert.rejects(f.store.compareConflict(battleId));
    await assert.rejects(
      f.store.resolveConflict(battleId, crypto.randomUUID()),
      /comparison required/,
    );
    assert.deepEqual(f.pending.get(battleId), entry);
  }
  const f = syncFixture();
  await f.store.enqueue(battleId, "edit", original.payload, f.state.authority);
  f.state.lost = true;
  await assert.rejects(f.store.flush(battleId));
  const request = f.requests[0];
  f.state.lost = false;
  assert.equal(await f.store.compareConflict(battleId), null);
  assert.equal(f.requests[1], request);
  assert.equal(f.pending.size, 0);
});

test("temporary comparison refuses changed authority, outbox, owner, expired or finished battles", async () => {
  for (const change of [
    (f) => f.state.authority.revision++,
    (f) => f.state.authority.payload.moves.push("surf"),
    (f) => {
      f.state.authority.ownerId = "other";
    },
    (f) => {
      f.state.authority.finishedAt = f.state.time;
    },
    (f) => {
      f.state.time = 1000 + ABANDONMENT_MS + RETENTION_MS;
    },
    (f) => {
      f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
    },
    (f) => {
      f.state.failCommit = true;
    },
    (f) => f.store.close(),
  ]) {
    const f = await conflictFixture();
    const comparison = await f.store.compareConflict(battleId);
    change(f);
    const entry = structuredClone(f.pending.get(battleId));
    await assert.rejects(f.store.resolveConflict(battleId, comparison.token));
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.equal(f.requests.length, 1);
  }
});

test("closing a conflict revokes both adoption and replacement until a fresh comparison", async () => {
  for (const operation of ["edit", "finish"]) {
    const f = await conflictFixture(operation);
    const comparison = await f.store.compareConflict(battleId);
    const entry = structuredClone(f.pending.get(battleId));
    const rows = structuredClone([...f.rows]);
    const requests = f.requests.length;
    f.store.cancelComparison();
    f.store.cancelComparison();
    await assert.rejects(f.store.adoptConflict(battleId, comparison.token));
    await assert.rejects(f.store.resolveConflict(battleId, comparison.token));
    assert.equal(f.requests.length, requests);
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.deepEqual([...f.rows], rows);
    const fresh = await f.store.compareConflict(battleId);
    assert.notEqual(fresh.token, comparison.token);
    await f.store.adoptConflict(battleId, fresh.token);
    assert.equal(f.pending.size, 0);
  }
});

test("closing while a comparison awaits authority cannot issue a late token", async () => {
  const f = await conflictFixture("edit");
  const entry = structuredClone(f.pending.get(battleId));
  const authority = f.store.authority.bind(f.store);
  let reads = 0;
  let release;
  let reached;
  const waiting = new Promise((resolve) => {
    reached = resolve;
  });
  f.store.authority = async (...args) => {
    const value = await authority(...args);
    if (++reads === 2) {
      reached();
      await new Promise((resolve) => {
        release = resolve;
      });
    }
    return value;
  };
  const pending = f.store.compareConflict(battleId);
  await waiting;
  f.store.cancelComparison();
  release();
  await assert.rejects(pending, /comparison changed/);
  assert.equal(f.store.comparisons.size, 0);
  assert.deepEqual(f.pending.get(battleId), entry);
  assert.equal(f.rows.size, 0);
});

test("late temporary comparisons cannot overwrite a newer comparison or its failure", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const failNewer of [false, true]) {
      const f = await conflictFixture(operation);
      const entry = structuredClone(f.pending.get(battleId));
      const authority = f.store.authority.bind(f.store);
      let reads = 0;
      let release;
      let reached;
      const waiting = new Promise((resolve) => {
        reached = resolve;
      });
      f.store.authority = async (...args) => {
        const value = await authority(...args);
        // Hold the first comparison after its rejected replay, while a
        // later comparison finishes against the same unchanged authority.
        if (++reads === 2) {
          reached();
          await new Promise((resolve) => {
            release = resolve;
          });
        }
        return value;
      };
      const older = f.store.compareConflict(battleId);
      await waiting;
      let newer;
      if (failNewer) {
        f.state.offline = true;
        await assert.rejects(f.store.compareConflict(battleId), /offline/);
        f.state.offline = false;
      } else {
        newer = await f.store.compareConflict(battleId);
      }
      release();
      await assert.rejects(older, /comparison changed/);
      assert.equal(f.store.comparisons.get(battleId)?.token, newer?.token);
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.equal(f.rows.size, 0);
      assert.equal(f.state.authority.revision, 1);
      if (newer) {
        await f.store.resolveConflict(battleId, newer.token);
        assert.equal(f.pending.size, 0);
        assert.equal(f.state.authority.revision, 2);
      }
    }
  }
});

test("closing during adoption or replacement preserves the original request and cache", async () => {
  for (const action of ["adoptConflict", "resolveConflict"]) {
    for (const stage of ["authority", "transaction"]) {
      const f = await conflictFixture("edit");
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      const rows = structuredClone([...f.rows]);
      if (stage === "authority") {
        const authority = f.store.authority.bind(f.store);
        f.store.authority = async (...args) => {
          const value = await authority(...args);
          f.store.cancelComparison();
          return value;
        };
      } else {
        let reads = 0;
        f.state.beforeRead = () => {
          if (++reads === 2) f.store.cancelComparison();
        };
      }
      await assert.rejects(f.store[action](battleId, comparison.token));
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.deepEqual([...f.rows], rows);
      assert.equal(f.requests.length, 1);
    }
  }
});

test("temporary resolution refuses a comparison revoked during authority or IDB reads", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const stage of ["authority", "transaction"]) {
      const f = await conflictFixture(operation);
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      const revoke = () => {
        // Another comparison supersedes the confirmation even if its contents
        // happen to have the same hashes. The old token cannot authorize it.
        f.store.comparisons.set(battleId, {
          ...f.store.comparisons.get(battleId),
          token: crypto.randomUUID(),
        });
      };
      if (stage === "authority") {
        const request = f.store.request;
        f.store.request = async (...args) => {
          const response = await request(...args);
          revoke();
          return response;
        };
      } else {
        let reads = 0;
        f.state.beforeRead = () => {
          // First read snapshots the pending request, second read is inside
          // the replacement's readwrite transaction after authority/hash I/O.
          if (++reads === 2) revoke();
        };
      }
      await assert.rejects(
        f.store.resolveConflict(battleId, comparison.token),
        /comparison changed|aborted/,
      );
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.equal(f.rows.size, 0);
      assert.equal(f.requests.length, 1);
      assert.equal(f.state.authority.revision, 1);
    }
  }
});

test("temporary replacement checks cache authority atomically before changing request identity", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const kind of [
      "baseline",
      "current",
      "newer",
      "tombstone",
      "unknown",
      "owner",
      "identity",
      "payload",
    ]) {
      const f = await conflictFixture(operation);
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      const current = structuredClone(f.state.authority);
      const cached = {
        baseline: { ...original, finishedAt: null },
        current,
        newer: { ...current, revision: 2 },
        tombstone: { ...current, deletedAt: 3000, payload: null },
        unknown: { battleId, schemaVersion: 99 },
        owner: { ...current, ownerId: "another-owner" },
        identity: { ...current, battleId: crypto.randomUUID() },
        payload: { ...current, payload: original.payload },
      }[kind];
      // Inject only when the write transaction reads its pending request,
      // after the authority GET and fingerprints have already completed.
      let reads = 0;
      f.state.beforeRead = () => {
        if (++reads === 2) f.rows.set(battleId, structuredClone(cached));
      };
      if (["baseline", "current"].includes(kind)) {
        await f.store.resolveConflict(battleId, comparison.token);
        assert.equal(f.pending.size, 0);
        assert.equal(f.requests.length, 2);
        assert.equal(f.state.authority.revision, 2);
      } else {
        await assert.rejects(
          f.store.resolveConflict(battleId, comparison.token),
          /aborted/,
        );
        assert.deepEqual(f.pending.get(battleId), entry);
        assert.deepEqual(f.rows.get(battleId), cached);
        assert.deepEqual(f.state.authority, current);
        assert.equal(f.requests.length, 1);
      }
    }
  }
});

test("temporary replacement revalidates confirmation and lifetime at the cache read", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const change of ["cancel", "close", "expire"]) {
      const f = await conflictFixture(operation);
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      const authority = structuredClone(f.state.authority);
      let reads = 0;
      f.state.beforeRead = () => {
        if (++reads !== 3) return;
        if (change === "cancel") f.store.cancelComparison();
        if (change === "close") f.store.close();
        if (change === "expire")
          f.state.time = authority.lastAcceptedEditAt + ABANDONMENT_MS;
      };
      await assert.rejects(
        f.store.resolveConflict(battleId, comparison.token),
        /aborted/,
      );
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.equal(f.rows.size, 0);
      assert.deepEqual(f.state.authority, authority);
      assert.equal(f.requests.length, 1);
    }
  }
});

test("temporary replacement can retry IDB failure and replays its new identity after response loss", async () => {
  const f = await conflictFixture();
  const comparison = await f.store.compareConflict(battleId);
  const entry = structuredClone(f.pending.get(battleId));
  f.state.failCommit = true;
  await assert.rejects(f.store.resolveConflict(battleId, comparison.token));
  assert.deepEqual(f.pending.get(battleId), entry);
  f.state.failCommit = false;
  f.state.lost = true;
  await assert.rejects(
    f.store.resolveConflict(battleId, comparison.token),
    /lost/,
  );
  const replacement = structuredClone(f.pending.get(battleId));
  assert.notEqual(replacement.mutation.mutationId, entry.mutation.mutationId);
  await assert.rejects(
    f.store.resolveConflict(battleId, comparison.token),
    /comparison required/,
  );
  f.state.lost = false;
  await f.store.flush(battleId);
  assert.equal(f.requests[1], f.requests[2]);
  assert.equal(f.state.authority.revision, 2);
  assert.equal(f.pending.size, 0);
});

test("temporary replacement rechecks both lifetimes while waiting for IDB", async () => {
  for (const deadline of [
    1000 + ABANDONMENT_MS + RETENTION_MS,
    2000 + ABANDONMENT_MS,
  ]) {
    for (const offset of [-1, 0, 1]) {
      const f = await conflictFixture();
      // Keep the old request alive to isolate the current writable boundary.
      if (deadline === 2000 + ABANDONMENT_MS)
        f.pending.get(battleId).authority.lastAcceptedEditAt = 2000;
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      let reads = 0;
      f.state.beforeRead = () => {
        if (++reads === 1) f.state.time = deadline + offset;
      };
      if (offset === -1 && deadline === 2000 + ABANDONMENT_MS) {
        await f.store.resolveConflict(battleId, comparison.token);
        assert.equal(f.pending.size, 0);
      } else {
        await assert.rejects(
          f.store.resolveConflict(battleId, comparison.token),
        );
        assert.deepEqual(f.pending.get(battleId), entry);
      }
    }
  }
});

test("temporary comparison cannot turn create collisions or an unchanged revision into a replacement", async () => {
  for (const creating of [false, true]) {
    const f = syncFixture();
    if (creating) await f.store.enqueueCreate(battleId, original.payload);
    else
      await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    const entry = structuredClone(f.pending.get(battleId));
    f.store.request = async (path) =>
      path.endsWith("/sync")
        ? Response.json({ code: "temporary_conflict" }, { status: 409 })
        : Response.json(f.state.authority);
    if (creating) {
      const comparison = await f.store.compareConflict(battleId);
      assert.equal(comparison.operation, "create");
      await assert.rejects(
        f.store.resolveConflict(battleId, comparison.token),
        /create cannot be replaced/,
      );
    } else {
      await assert.rejects(
        f.store.compareConflict(battleId),
        /conflict changed/,
      );
      assert.equal(f.store.comparisons.size, 0);
    }
    assert.deepEqual(f.pending.get(battleId), entry);
  }
});

test("rejected creates adopt revision zero or finished authority without another POST", async () => {
  for (const finished of [false, true]) {
    const f = syncFixture();
    await f.store.enqueueCreate(battleId, {
      ...original.payload,
      moves: ["protect"],
    });
    if (finished) f.state.authority.finishedAt = 2000;
    let posts = 0;
    f.store.request = async (path) => {
      if (path.endsWith("/sync")) {
        posts++;
        return Response.json({ code: "temporary_conflict" }, { status: 409 });
      }
      if (f.state.offline) throw new Error("offline");
      return Response.json(f.state.authority);
    };
    const comparison = await f.store.compareConflict(battleId);
    assert.deepEqual(comparison.payload.moves, ["protect"]);
    assert.deepEqual(comparison.current.payload.moves, []);
    const entry = structuredClone(f.pending.get(battleId));
    for (const failure of ["offline", "commit"]) {
      f.state.offline = failure === "offline";
      f.state.failCommit = failure === "commit";
      await assert.rejects(f.store.adoptConflict(battleId, comparison.token));
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.equal(f.rows.size, 0);
    }
    f.state.failCommit = false;
    await f.store.adoptConflict(battleId, comparison.token);
    assert.equal(f.pending.size, 0);
    assert.deepEqual(f.rows.get(battleId), f.state.authority);
    assert.equal(posts, 1);
  }
});

test("unreadable create collisions preserve the exact request until explicit local withdrawal", async () => {
  // Expired rows and tombstones deliberately share a 404 response. Neither
  // absence nor an unavailable authority grants permission to replace them.
  for (const status of [404, 503]) {
    const f = syncFixture();
    await f.store.enqueueCreate(battleId, original.payload);
    const entry = structuredClone(f.pending.get(battleId));
    const cached = structuredClone(f.state.authority);
    f.rows.set(battleId, cached);
    const bodies = [];
    let gets = 0;
    f.store.request = async (path, options) => {
      if (path.endsWith("/sync")) {
        bodies.push(options.body);
        return Response.json(
          { code: "temporary_conflict", retryable: false },
          { status: 409 },
        );
      }
      gets++;
      return Response.json({ code: "unavailable" }, { status });
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      await assert.rejects(
        f.store.compareConflict(battleId),
        /authority unavailable/,
      );
      assert.deepEqual(f.pending.get(battleId), entry);
      assert.deepEqual(f.rows.get(battleId), cached);
      assert.equal(f.store.comparisons.size, 0);
      await assert.rejects(f.store.adoptConflict(battleId, "unconfirmed"));
      await assert.rejects(f.store.resolveConflict(battleId, "unconfirmed"));
      await assert.rejects(f.store.enqueueCreate(battleId, original.payload));
    }
    assert.equal(gets, 2);
    assert.deepEqual(bodies, [
      JSON.stringify(entry.mutation),
      JSON.stringify(entry.mutation),
    ]);
    f.store.request = () => assert.fail("local withdrawal must not send");
    const token = await f.store.prepareDiscard(battleId);
    await f.store.discardPending(battleId, token);
    assert.equal(f.pending.has(battleId), false);
    assert.deepEqual(f.rows.get(battleId), cached);
    assert.deepEqual(f.state.authority, cached);
  }
});

test("create conflict adoption rechecks local retention inside the transaction", async () => {
  for (const offset of [-1, 0, 1]) {
    for (const rollback of [false, true]) {
      const f = syncFixture();
      await f.store.enqueueCreate(battleId, original.payload);
      const queuedAt = f.pending.get(battleId).queuedAt;
      f.store.request = async (path) =>
        path.endsWith("/sync")
          ? Response.json({ code: "temporary_conflict" }, { status: 409 })
          : Response.json(f.state.authority);
      const comparison = await f.store.compareConflict(battleId);
      const entry = structuredClone(f.pending.get(battleId));
      f.state.beforeRead = () => {
        f.state.elapsed = ABANDONMENT_MS + offset;
        f.state.time = rollback ? 100 : queuedAt + ABANDONMENT_MS + offset;
      };
      if (offset < 0) {
        await f.store.adoptConflict(battleId, comparison.token);
        assert.equal(f.pending.size, 0);
      } else {
        await assert.rejects(f.store.adoptConflict(battleId, comparison.token));
        assert.deepEqual(f.pending.get(battleId), entry);
        assert.equal(f.rows.size, 0);
      }
    }
  }
});

test("temporary resolution rejects revision exhaustion and a concurrent IDB replacement", async () => {
  for (const exhausted of [false, true]) {
    const f = await conflictFixture();
    if (exhausted) f.state.authority.revision = Number.MAX_SAFE_INTEGER;
    const comparison = await f.store.compareConflict(battleId);
    let concurrent;
    if (!exhausted)
      f.state.beforeRead = () => {
        f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
        concurrent = structuredClone(f.pending.get(battleId));
      };
    const entry = structuredClone(f.pending.get(battleId));
    await assert.rejects(
      f.store.resolveConflict(battleId, comparison.token),
      /revision exhausted|aborted|outbox changed/,
    );
    assert.deepEqual(f.pending.get(battleId), concurrent ?? entry);
    assert.equal(f.requests.length, 1);
  }
});

test("create persists before sending and quarantines unknown outcomes across reconnect", async () => {
  const f = fixture();
  const bodies = [];
  let lost = true;
  let created = false;
  f.store.request = async (path, options) => {
    if (!path.endsWith("/sync")) {
      assert.equal(created, true);
      return Response.json({ ...original, finishedAt: null });
    }
    assert.equal(f.pending.size, 1);
    assert.equal(f.rows.size, 0);
    bodies.push(options.body);
    const mutation = JSON.parse(options.body);
    assert.equal(mutation.operation, "create");
    assert.equal(mutation.baseRevision, 0);
    assert.equal("lastAcceptedEditAt" in mutation, false);
    created = true;
    if (lost) throw new Error("response lost");
    return Response.json({ id: battleId, revision: 0 });
  };
  const payload = structuredClone(original.payload);
  await f.store.enqueueCreate(battleId, payload);
  payload.moves.push("tackle");
  const queued = structuredClone(f.pending.get(battleId));
  await assert.rejects(f.store.flush(battleId), /lost/);
  assert.deepEqual(f.pending.get(battleId), queued);
  await assert.rejects(f.store.enqueueCreate(battleId, payload), /aborted/);
  assert.deepEqual(f.pending.get(battleId), queued);
  lost = false;
  await f.store.flushPending();
  assert.equal(bodies.length, 1);
  assert.deepEqual(JSON.parse(bodies[0]).payload.moves, []);
  assert.deepEqual(f.pending.get(battleId), queued);
  assert.equal(f.rows.size, 0);
  const reopened = new TemporaryLocal(
    f.store.db,
    "owner",
    f.store.request,
    () => f.state.time,
    () => f.state.elapsed,
    f.rejections,
  );
  await reopened.flushPending();
  await assert.rejects(reopened.flush(battleId), /quarantined/);
  await assert.rejects(reopened.compareConflict(battleId), /quarantined/);
  await assert.rejects(reopened.refresh(battleId), /quarantined/);
  await assert.rejects(reopened.read(battleId), /quarantined/);
  assert.equal(bodies.length, 1);
  assert.deepEqual(f.pending.get(battleId), queued);
  const token = await reopened.prepareDiscard(battleId);
  await reopened.discardPending(battleId, token);
  assert.equal(f.pending.size, 0);
});

test("unknown creates retain originals on policy failure, legacy reopen and failed withdrawal", async () => {
  for (const failure of ["legacy", "policy", "http", "ack"]) {
    const f = fixture();
    await f.store.enqueueCreate(battleId, original.payload);
    const queued = structuredClone(f.pending.get(battleId));
    let sends = 0;
    f.store.request = async (path) => {
      sends++;
      if (!path.endsWith("/sync")) return Response.json(original);
      return failure === "http"
        ? new Response(null, { status: 503 })
        : Response.json({ id: "wrong", revision: 0 });
    };
    if (failure === "legacy") f.rejectionRows.clear();
    if (failure === "policy")
      f.rejections.claimCreate = async () => {
        throw new Error("policy unavailable");
      };
    await assert.rejects(f.store.flush(battleId));
    await f.store.flushPending();
    assert.equal(sends, ["legacy", "policy"].includes(failure) ? 0 : 1);
    assert.deepEqual(f.pending.get(battleId), queued);
    assert.equal(f.rows.size, 0);
    for (const record of f.rejectionRows.values())
      assert.deepEqual(Object.keys(record).sort(), [
        "battleId",
        "entryHash",
        "status",
      ]);
    const token = await f.store.prepareDiscard(battleId);
    f.state.failCommit = true;
    await assert.rejects(f.store.discardPending(battleId, token), /aborted/);
    assert.deepEqual(f.pending.get(battleId), queued);
    f.state.failCommit = false;
    f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
    const replacement = structuredClone(f.pending.get(battleId));
    await assert.rejects(f.store.discardPending(battleId, token), /changed/);
    assert.deepEqual(f.pending.get(battleId), replacement);
    f.pending.get(battleId).ownerId = "other";
    await assert.rejects(f.store.prepareDiscard(battleId), /owner/);
    assert.equal(f.pending.size, 1);
  }
});

test("quarantine display checks cannot publish across cache, outbox or logout changes", async () => {
  for (const change of ["cache", "outbox", "logout"]) {
    const f = fixture();
    await f.store.enqueueCreate(battleId, original.payload);
    const queued = structuredClone(f.pending.get(battleId));
    const get = f.rejections.get;
    f.rejections.get = async (key) => {
      const record = await get(key);
      if (change === "cache")
        f.rows.set(battleId, { ...original, revision: 1 });
      if (change === "outbox")
        f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
      if (change === "logout") f.store.close();
      return record;
    };
    await assert.rejects(f.store.refresh(battleId), /changed|closed/);
    assert.equal(f.pending.size, 1);
    if (change !== "outbox") assert.deepEqual(f.pending.get(battleId), queued);
    if (change === "cache") assert.equal(f.rows.get(battleId).revision, 1);
  }
});

test("create rejects invalid payloads and preserves requests at expiry or server failure", async () => {
  for (const payload of [null, {}, { ...original.payload, pokemonId: "bad" }]) {
    const f = fixture();
    await assert.rejects(f.store.enqueueCreate(battleId, payload));
    assert.equal(f.pending.size, 0);
  }
  for (const status of [401, 403, 409, 429, 503]) {
    const f = fixture();
    await f.store.enqueueCreate(battleId, original.payload);
    const queued = structuredClone([...f.pending]);
    f.store.request = async () => new Response(null, { status });
    await assert.rejects(f.store.flush(battleId));
    assert.deepEqual([...f.pending], queued);
    assert.equal(f.rows.size, 0);
    assert.equal(f.store.closed, [401, 403].includes(status));
  }
  for (const change of ["expiry", "owner", "future", "revision", "commit"]) {
    const f = fixture();
    await f.store.enqueueCreate(battleId, original.payload);
    if (change === "expiry") f.state.time += ABANDONMENT_MS;
    if (change === "owner") f.pending.get(battleId).ownerId = "other";
    if (change === "future") f.pending.get(battleId).queuedAt++;
    if (change === "revision")
      f.pending.get(battleId).mutation.baseRevision = 1;
    if (change === "commit") f.state.failCommit = true;
    const queued = structuredClone([...f.pending]);
    let sent = 0;
    f.store.request = async () => {
      sent++;
      throw new Error("unexpected send");
    };
    await assert.rejects(f.store.flush(battleId));
    assert.equal(sent, 0);
    assert.deepEqual([...f.pending], queued);
  }
});

test("create retains its request unless acknowledgement, authority and commit all succeed", async () => {
  for (const failure of ["ack", "authority", "owner", "commit"]) {
    const f = fixture();
    await f.store.enqueueCreate(battleId, original.payload);
    const queued = structuredClone([...f.pending]);
    f.store.request = async (path) => {
      if (path.endsWith("/sync")) {
        return Response.json({
          id: battleId,
          revision: failure === "ack" ? 1 : 0,
        });
      }
      if (failure === "authority") return new Response(null, { status: 503 });
      if (failure === "commit") f.state.failCommit = true;
      return Response.json({
        ...original,
        finishedAt: null,
        ownerId: failure === "owner" ? "other" : "owner",
      });
    };
    await assert.rejects(f.store.flush(battleId));
    assert.deepEqual([...f.pending], queued);
    assert.equal(f.rows.size, 0);
  }
  const f = fixture();
  await f.store.enqueueCreate(battleId, original.payload);
  f.state.time += ABANDONMENT_MS - 1;
  let sent = 0;
  f.store.request = async (path) => {
    if (path.endsWith("/sync")) {
      sent++;
      return Response.json({ id: battleId, revision: 0 });
    }
    return Response.json({ ...original, finishedAt: null });
  };
  await f.store.flush(battleId);
  assert.equal(sent, 1);
  assert.equal(f.pending.size, 0);
});

test("temporary outbox persists edit/finish and atomically acknowledges authority", async () => {
  for (const operation of ["edit", "finish"]) {
    const f = syncFixture();
    const payload = { ...original.payload, moves: ["tackle"] };
    await f.store.enqueue(battleId, operation, payload, f.state.authority);
    payload.moves.push("protect");
    const queued = structuredClone(f.pending.get(battleId));
    assert.equal(queued.mutation.baseRevision, 0);
    if (operation === "edit")
      assert.deepEqual(queued.mutation.payload.moves, ["tackle"]);
    else assert.equal("payload" in queued.mutation, false);
    await f.store.flush(battleId);
    assert.equal(f.pending.size, 0);
    assert.deepEqual(f.rows.get(battleId), f.state.authority);
    assert.deepEqual(JSON.parse(f.requests[0]), queued.mutation);
    await f.store.flush(battleId);
    assert.equal(f.requests.length, 1);
  }
});

test("replay rechecks durable requests before POST for create, edit and finish", async () => {
  for (const operation of ["create", "edit", "finish"]) {
    for (const change of ["discard", "replace", "read failure", "expiry"]) {
      const f = syncFixture();
      if (operation === "create")
        await f.store.enqueueCreate(battleId, original.payload);
      else
        await f.store.enqueue(
          battleId,
          operation,
          original.payload,
          f.state.authority,
        );
      const before = structuredClone(f.pending.get(battleId));
      const pending = f.store.pending.bind(f.store);
      f.store.pending = async (id) => {
        if (change === "discard") f.pending.delete(id);
        if (change === "replace")
          f.pending.set(id, { ...before, changed: true });
        if (change === "read failure") throw new Error("read failed");
        const value = await pending(id);
        if (change === "expiry") f.state.time += ABANDONMENT_MS + RETENTION_MS;
        return value;
      };
      await assert.rejects(f.store.flush(battleId));
      assert.equal(f.requests.length, 0);
      assert.equal(f.rows.size, 0);
      assert.deepEqual(
        f.pending.get(battleId),
        change === "discard"
          ? undefined
          : change === "replace"
            ? { ...before, changed: true }
            : before,
      );
    }
  }
});

test("discard committed during authority lookup prevents a late replay POST", async () => {
  const f = syncFixture();
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const token = await f.store.prepareDiscard(battleId);
  const authority = f.store.authority.bind(f.store);
  f.store.authority = async (id) => {
    const value = await authority(id);
    await f.store.discardPending(id, token);
    return value;
  };
  await assert.rejects(f.store.flush(battleId), /outbox changed/);
  assert.equal(f.pending.size, 0);
  assert.equal(f.requests.length, 0);
  assert.equal(f.rows.size, 0);
  assert.equal(f.state.authority.revision, 0);
});

test("temporary outbox retries unknown outcomes with the exact original request", async () => {
  for (const operation of ["edit", "finish"]) {
    const f = syncFixture();
    await f.store.enqueue(
      battleId,
      operation,
      original.payload,
      f.state.authority,
    );
    const queued = structuredClone(f.pending.get(battleId));
    f.state.lost = true;
    await assert.rejects(f.store.flush(battleId), /lost/);
    assert.deepEqual(f.pending.get(battleId), queued);
    assert.equal(f.state.authority.revision, 1);
    f.state.lost = false;
    await f.store.flush(battleId);
    assert.equal(f.pending.size, 0);
    assert.equal(f.requests[0], f.requests[1]);
    assert.equal(f.state.authority.revision, 1);
  }
});

test("automatic replay retains unknown outcomes and sends identical bytes on reconnect", async () => {
  const f = syncFixture();
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const queued = structuredClone(f.pending.get(battleId));
  f.state.lost = true;
  await f.store.flushPending();
  assert.deepEqual(f.pending.get(battleId), queued);
  assert.equal(f.state.authority.revision, 1);
  f.state.lost = false;
  await f.store.flushPending();
  assert.equal(f.pending.size, 0);
  assert.equal(f.requests[0], f.requests[1]);
  assert.equal(f.state.authority.revision, 1);
});

test("terminal sync responses pause only identical automatic replays across connections", async () => {
  for (const status of [400, 404, 409, 410, 422]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    const entry = structuredClone(f.pending.get(battleId));
    f.state.syncStatus = status;
    await f.store.flushPending();
    assert.equal(f.requests.length, 1);
    assert.equal(f.rejectionRows.size, 1);
    const record = [...f.rejectionRows.values()][0];
    assert.deepEqual(Object.keys(record).sort(), [
      "battleId",
      "entryHash",
      "status",
    ]);
    assert.equal(record.status, status);
    assert.match(record.entryHash, /^[a-f0-9]{64}$/);
    await f.store.flushPending();
    // Reopen uses the persisted advisory ledger, not connection-local state.
    const reopened = new TemporaryLocal(
      f.store.db,
      "owner",
      f.store.request,
      () => f.state.time,
      () => f.state.elapsed,
      f.rejections,
    );
    await reopened.flushPending();
    assert.equal(f.requests.length, 1);
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.equal(f.rows.size, 0);
    // Explicit retry remains possible and transmits the original wire bytes.
    f.state.syncStatus = null;
    await f.store.flush(battleId);
    assert.equal(f.requests.length, 2);
    assert.equal(f.requests[0], f.requests[1]);
    assert.equal(f.pending.size, 0);
  }
});

test("replay policy cannot suppress a different request or authorize conflict resolution", async () => {
  const f = syncFixture();
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  f.state.syncStatus = 409;
  await f.store.flushPending();
  const rejected = structuredClone(f.pending.get(battleId));
  // Even reusing an ID with changed bytes is a different request fingerprint.
  f.pending.get(battleId).mutation.operation = "edit";
  f.pending.get(battleId).mutation.payload = original.payload;
  await f.store.flushPending();
  assert.equal(f.requests.length, 2);
  assert.equal(f.rejectionRows.size, 2);
  f.pending.set(battleId, rejected);
  await f.store.flushPending();
  assert.equal(f.requests.length, 2);
  await assert.rejects(f.store.adoptConflict(battleId, crypto.randomUUID()));
  await assert.rejects(f.store.resolveConflict(battleId, crypto.randomUUID()));
  assert.deepEqual(f.pending.get(battleId), rejected);
});

test("replay policy failures preserve pending requests and prevent automatic sends", async () => {
  for (const failure of ["read", "malformed", "write", "close"]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    const entry = structuredClone(f.pending.get(battleId));
    if (failure === "read")
      f.rejections.get = async () => {
        throw new Error("read");
      };
    if (failure === "malformed")
      f.rejections.get = async () => ({ status: 409 });
    if (failure === "close")
      f.rejections.get = async () => {
        f.store.close();
      };
    if (failure === "write") {
      f.state.syncStatus = 409;
      f.rejections.put = async () => {
        throw new Error("write");
      };
    }
    if (failure === "close")
      await assert.rejects(f.store.flushPending(), /closed/);
    else await f.store.flushPending();
    assert.equal(f.requests.length, failure === "write" ? 1 : 0);
    assert.deepEqual(f.pending.get(battleId), entry);
    assert.equal(f.rows.size, 0);
  }
});

test("transient HTTP failures and unknown outcomes do not pause automatic replay", async () => {
  for (const status of [429, 500, 503]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    f.state.syncStatus = status;
    await f.store.flushPending();
    await f.store.flushPending();
    assert.equal(f.requests.length, 2);
    assert.equal(f.rejectionRows.size, 0);
    assert.equal(f.requests[0], f.requests[1]);
  }
});

test("automatic replay skips incompatible and expired entries without blocking another battle", async () => {
  const f = syncFixture();
  const invalidId = crypto.randomUUID();
  const expiredId = crypto.randomUUID();
  const invalid = { battleId: invalidId, unknown: true };
  const expired = {
    battleId: expiredId,
    authority: {
      ...original,
      battleId: expiredId,
      lastAcceptedEditAt: 0,
      finishedAt: 0,
    },
  };
  f.state.time = RETENTION_MS;
  f.state.authority.lastAcceptedEditAt = RETENTION_MS;
  f.pending.set(invalidId, invalid);
  f.pending.set(expiredId, expired);
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  await f.store.flushPending();
  assert.equal(f.pending.size, 2);
  assert.deepEqual(f.pending.get(invalidId), invalid);
  assert.deepEqual(f.pending.get(expiredId), expired);
  assert.equal(f.requests.length, 1);
});

test("automatic replay stops on revocation and cannot run after close or failed key read", async () => {
  const f = syncFixture();
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const secondId = crypto.randomUUID();
  f.pending.set(secondId, { battleId: secondId });
  const before = structuredClone([...f.pending]);
  let calls = 0;
  f.store.request = async () => {
    calls++;
    return new Response(null, { status: 403 });
  };
  await assert.rejects(f.store.flushPending(), /authority/);
  assert.equal(calls, 1);
  assert.deepEqual([...f.pending], before);
  await assert.rejects(f.store.flushPending(), /closed/);
  const failed = fixture();
  failed.state.failCommit = true;
  await assert.rejects(failed.store.flushPending(), /aborted/);
});

test("automatic replay retains failed or unauthorized-by-lifetime requests and never repairs them", async () => {
  for (const change of [
    { offline: true },
    { status: 404 },
    { syncStatus: 409 },
    { syncStatus: 429 },
    { syncStatus: 503 },
    { time: RETENTION_MS + 2000, finishedAt: 2000 },
    { ownerId: "another-owner" },
  ]) {
    const f = syncFixture();
    await f.store.refresh(battleId);
    await f.store.enqueue(
      battleId,
      "edit",
      original.payload,
      f.state.authority,
    );
    const queued = structuredClone([...f.pending]);
    const cached = structuredClone([...f.rows]);
    Object.assign(f.state, change);
    if ("finishedAt" in change)
      f.state.authority.finishedAt = change.finishedAt;
    if ("ownerId" in change) f.state.authority.ownerId = change.ownerId;
    await f.store.flushPending();
    assert.deepEqual([...f.pending], queued);
    assert.deepEqual([...f.rows], cached);
    if (!change.syncStatus) assert.equal(f.requests.length, 0);
  }
});

test("temporary outbox keeps both original edit and cache when acknowledgement commit aborts", async () => {
  const f = syncFixture();
  await f.store.refresh(battleId);
  const cached = structuredClone(f.rows.get(battleId));
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const queued = structuredClone(f.pending.get(battleId));
  f.state.afterSync = () => {
    f.state.failCommit = true;
  };
  await assert.rejects(f.store.flush(battleId), /aborted/);
  assert.deepEqual(f.rows.get(battleId), cached);
  assert.deepEqual(f.pending.get(battleId), queued);
  f.state.afterSync = null;
  f.state.failCommit = false;
  await f.store.flush(battleId);
  assert.equal(f.requests[0], f.requests[1]);
  assert.equal(f.pending.size, 0);
});

test("temporary outbox rejects replacement, invalid edits and finished battles", async () => {
  const f = syncFixture();
  await assert.rejects(
    f.store.enqueue(battleId, "create", original.payload, f.state.authority),
  );
  await assert.rejects(
    f.store.enqueue(battleId, "edit", {}, f.state.authority),
  );
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const queued = structuredClone(f.pending.get(battleId));
  await assert.rejects(
    f.store.enqueue(battleId, "edit", original.payload, f.state.authority),
  );
  assert.deepEqual(f.pending.get(battleId), queued);
  f.state.authority.finishedAt = 2000;
  await assert.rejects(
    f.store.enqueue(battleId, "finish", undefined, f.state.authority),
    /finished/,
  );
  f.state.authority.finishedAt = null;
  f.state.authority.revision = Number.MAX_SAFE_INTEGER;
  await assert.rejects(
    f.store.enqueue(battleId, "finish", undefined, f.state.authority),
    /exhausted/,
  );
});

test("temporary outbox new edits stop exactly at abandonment and reject oversized wire payloads", async () => {
  const f = syncFixture();
  f.state.time = 1000 + ABANDONMENT_MS - 1;
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const queued = structuredClone(f.pending.get(battleId));
  f.state.time++;
  await assert.rejects(
    f.store.enqueue(battleId, "finish", undefined, f.state.authority),
    /finished/,
  );
  assert.deepEqual(f.pending.get(battleId), queued);
  const large = syncFixture();
  await assert.rejects(
    large.store.enqueue(
      battleId,
      "edit",
      {
        ...original.payload,
        moves: Array(150000).fill("tackle"),
      },
      large.state.authority,
    ),
    /size/,
  );
  assert.equal(large.pending.size, 0);
});

test("temporary edits recheck abandonment after waiting for the outbox transaction", async () => {
  for (const operation of ["edit", "finish"]) {
    for (const offset of [-1, 0, 1]) {
      for (const rollback of [false, true]) {
        const f = syncFixture();
        const deadline = 1000 + ABANDONMENT_MS;
        f.state.time = deadline - 2;
        await f.store.refresh(battleId);
        const cached = structuredClone([...f.rows]);
        const otherId = crypto.randomUUID();
        f.pending.set(otherId, { battleId: otherId, unknown: true });
        const pending = structuredClone([...f.pending]);
        f.state.beforeRead = () => {
          f.state.time = rollback ? 3000 : deadline + offset;
          f.state.elapsed = offset + 2;
        };
        const enqueue = f.store.enqueue(
          battleId,
          operation,
          original.payload,
          f.state.authority,
        );
        if (offset < 0) {
          await enqueue;
          assert.equal(f.pending.size, 2);
          assert.equal(f.pending.get(battleId).mutation.operation, operation);
        } else {
          await assert.rejects(enqueue, /aborted/);
          assert.deepEqual([...f.pending], pending);
        }
        assert.deepEqual([...f.rows], cached);
        assert.equal(f.requests.length, 0);
        assert.equal(f.state.authority.revision, 0);
      }
    }
  }
});

test("temporary edit rechecks payload expiry while waiting for IDB", async () => {
  for (const offset of [-1, 0, 1]) {
    for (const rollback of [false, true]) {
      const f = syncFixture();
      const deadline = 5000;
      const payload = {
        schemaVersion: 1,
        revision: 0,
        targetPokemonId: battleId,
        candidates: [],
        weightMeaning: "approximate",
        contradictions: [],
        observationIds: [],
        observationHash: "synthetic",
        search: { explored: 0, unexplored: 1, cutoffReason: "budget" },
        versions: {
          rulesetId: "synthetic",
          dataVersion: "fixture-1",
          engineVersion: "fixture-1",
          inferenceVersion: "fixture-1",
          metaVersion: null,
        },
        calculatedAt: new Date(1000).toISOString(),
        expiresAt: new Date(deadline).toISOString(),
      };
      f.state.time = deadline - 2;
      await f.store.refresh(battleId);
      const cached = structuredClone([...f.rows]);
      const otherId = crypto.randomUUID();
      f.pending.set(otherId, { battleId: otherId, unknown: true });
      const pending = structuredClone([...f.pending]);
      f.state.beforeRead = () => {
        f.state.time = rollback ? 3000 : deadline + offset;
        f.state.elapsed = offset + 2;
      };
      const enqueue = f.store.enqueue(
        battleId,
        "edit",
        payload,
        f.state.authority,
      );
      if (offset < 0) {
        await enqueue;
        assert.deepEqual(f.pending.get(battleId).mutation.payload, payload);
      } else {
        await assert.rejects(enqueue, /aborted/);
        assert.deepEqual([...f.pending], pending);
      }
      assert.deepEqual([...f.rows], cached);
      assert.equal(f.requests.length, 0);
      assert.equal(f.state.authority.revision, 0);
    }
  }
});

test("temporary replay rechecks payload expiry after authority waits", async () => {
  for (const offset of [-1, 0, 1]) {
    for (const rollback of [false, true]) {
      const f = syncFixture();
      const deadline = 5000;
      const payload = {
        schemaVersion: 1,
        revision: 0,
        targetPokemonId: battleId,
        candidates: [],
        weightMeaning: "approximate",
        contradictions: [],
        observationIds: [],
        observationHash: "synthetic",
        search: { explored: 0, unexplored: 1, cutoffReason: "budget" },
        versions: {
          rulesetId: "synthetic",
          dataVersion: "fixture-1",
          engineVersion: "fixture-1",
          inferenceVersion: "fixture-1",
          metaVersion: null,
        },
        calculatedAt: new Date(1000).toISOString(),
        expiresAt: new Date(deadline).toISOString(),
      };
      f.state.time = deadline - 2;
      await f.store.refresh(battleId);
      await f.store.enqueue(battleId, "edit", payload, f.state.authority);
      const cached = structuredClone([...f.rows]);
      const pending = structuredClone([...f.pending]);
      const authority = structuredClone(f.state.authority);
      const request = f.store.request;
      f.store.request = async (path, options) => {
        if (!path.endsWith("/sync")) {
          f.state.time = rollback ? 3000 : deadline + offset;
          f.state.elapsed = offset + 2;
        }
        return request(path, options);
      };
      if (offset < 0) {
        await f.store.flush(battleId);
        assert.equal(f.requests.length, 1);
        assert.equal(f.pending.size, 0);
        assert.deepEqual(JSON.parse(f.requests[0]), pending[0][1].mutation);
      } else {
        await assert.rejects(f.store.flush(battleId));
        assert.equal(f.requests.length, 0);
        assert.deepEqual([...f.pending], pending);
        assert.deepEqual([...f.rows], cached);
        assert.deepEqual(f.state.authority, authority);
      }
    }
  }
});

test("temporary comparison rechecks proposed payload expiry after hashing", async (t) => {
  for (const offset of [-1, 0, 1]) {
    for (const rollback of [false, true]) {
      const f = await conflictFixture();
      const deadline = 5000;
      f.state.time = deadline - 2;
      const payload = {
        schemaVersion: 1,
        revision: 0,
        targetPokemonId: battleId,
        candidates: [],
        weightMeaning: "approximate",
        contradictions: [],
        observationIds: [],
        observationHash: "synthetic",
        search: { explored: 0, unexplored: 1, cutoffReason: "budget" },
        versions: {
          rulesetId: "synthetic",
          dataVersion: "fixture-1",
          engineVersion: "fixture-1",
          inferenceVersion: "fixture-1",
          metaVersion: null,
        },
        calculatedAt: new Date(1000).toISOString(),
        expiresAt: new Date(deadline).toISOString(),
      };
      f.pending.get(battleId).mutation.payload = payload;
      await f.store.refresh(battleId);
      const pending = structuredClone([...f.pending]);
      const cached = structuredClone([...f.rows]);
      const authority = structuredClone(f.state.authority);
      const digest = crypto.subtle.digest.bind(crypto.subtle);
      let hashes = 0;
      const mocked = t.mock.method(crypto.subtle, "digest", async (...args) => {
        const result = await digest(...args);
        if (++hashes === 3) {
          f.state.time = rollback ? 3000 : deadline + offset;
          f.state.elapsed = offset + 2;
        }
        return result;
      });
      try {
        if (offset < 0) {
          const comparison = await f.store.compareConflict(battleId);
          assert.deepEqual(comparison.payload, payload);
          assert.equal(
            f.store.comparisons.get(battleId).token,
            comparison.token,
          );
        } else {
          await assert.rejects(f.store.compareConflict(battleId));
          assert.equal(f.store.comparisons.size, 0);
        }
        assert.equal(hashes, 3);
        assert.equal(f.requests.length, 1);
        assert.deepEqual(JSON.parse(f.requests[0]), pending[0][1].mutation);
        assert.deepEqual([...f.pending], pending);
        assert.deepEqual([...f.rows], cached);
        assert.deepEqual(f.state.authority, authority);
      } finally {
        mocked.mock.restore();
        f.store.close();
      }
    }
  }
});

test("temporary comparison rejects requests replaced or withdrawn during hashing", async (t) => {
  for (const change of ["replacement", "withdrawal"]) {
    const f = await conflictFixture();
    const cached = structuredClone([...f.rows]);
    const authority = structuredClone(f.state.authority);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    let hashes = 0;
    let expected;
    const mocked = t.mock.method(crypto.subtle, "digest", async (...args) => {
      const result = await digest(...args);
      if (++hashes === 3) {
        if (change === "withdrawal") f.pending.delete(battleId);
        else f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
        expected = structuredClone([...f.pending]);
      }
      return result;
    });
    try {
      await assert.rejects(f.store.compareConflict(battleId), /outbox changed/);
      assert.equal(f.store.comparisons.size, 0);
      assert.equal(f.requests.length, 1);
      assert.deepEqual([...f.pending], expected);
      assert.deepEqual([...f.rows], cached);
      assert.deepEqual(f.state.authority, authority);
    } finally {
      mocked.mock.restore();
      f.store.close();
    }
  }
});

test("temporary outbox retains pending bytes on offline, conflict and session rejection", async () => {
  for (const change of [
    { offline: true },
    { status: 404 },
    { status: 503 },
    { syncStatus: 409 },
    { syncStatus: 503 },
    { syncStatus: 401 },
    { syncStatus: 403 },
    { ack: { id: crypto.randomUUID(), revision: 1 } },
    { ack: { id: battleId, revision: 2 } },
  ]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    const queued = structuredClone(f.pending.get(battleId));
    Object.assign(f.state, change);
    await assert.rejects(f.store.flush(battleId));
    assert.deepEqual(f.pending.get(battleId), queued);
    assert.equal(f.rows.size, 0);
    if ([401, 403].includes(change.syncStatus))
      assert.equal(f.store.closed, true);
  }
});

test("temporary outbox revalidates the exact wire size of persisted edits before network access", async () => {
  for (const size of [1048575, 1048576, 1048577]) {
    const f = syncFixture();
    await f.store.enqueue(
      battleId,
      "edit",
      original.payload,
      f.state.authority,
    );
    const entry = f.pending.get(battleId);
    entry.mutation.payload.moves = ["a"];
    const initial = new TextEncoder().encode(
      JSON.stringify(entry.mutation),
    ).byteLength;
    entry.mutation.payload.moves[0] = "a".repeat(size - initial + 1);
    const saved = structuredClone(entry);
    const body = JSON.stringify(entry.mutation);
    assert.equal(new TextEncoder().encode(body).byteLength, size);
    let calls = 0;
    const request = f.store.request;
    f.store.request = (...args) => {
      calls++;
      return request(...args);
    };
    if (size > 1048576) {
      await assert.rejects(f.store.flush(battleId), /size/);
      assert.equal(calls, 0);
      assert.deepEqual(f.pending.get(battleId), saved);
      assert.equal(f.rows.size, 0);
      assert.equal(f.state.authority.revision, 0);
    } else {
      await f.store.flush(battleId);
      assert.equal(f.requests[0], body);
      assert.equal(f.pending.size, 0);
      assert.equal(f.state.authority.revision, 1);
    }
  }
});

test("temporary outbox cannot send at expiry or with damaged persisted requests", async () => {
  const f = syncFixture();
  await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
  const queued = structuredClone(f.pending.get(battleId));
  f.state.time = 1000 + ABANDONMENT_MS + RETENTION_MS;
  await assert.rejects(f.store.flush(battleId));
  assert.equal(f.requests.length, 0);
  assert.deepEqual(f.pending.get(battleId), queued);
  for (const change of [
    { schemaVersion: 2 },
    { operation: "import" },
    { baseRevision: 1 },
    { mutationId: "bad" },
    { extra: true },
    { operation: "edit", payload: {} },
  ]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    Object.assign(f.pending.get(battleId).mutation, change);
    const damaged = structuredClone(f.pending.get(battleId));
    await assert.rejects(f.store.flush(battleId));
    assert.equal(f.requests.length, 0);
    assert.deepEqual(f.pending.get(battleId), damaged);
  }
});

test("temporary outbox does not overwrite a concurrent newer or incompatible cache", async () => {
  for (const previous of [
    { ...original, revision: 2 },
    { ...original, ownerId: "other" },
    { ...original, battleId: crypto.randomUUID() },
    { ...original, deletedAt: 3000, payload: null },
    { ...original, schemaVersion: 2 },
    {
      ...original,
      revision: 1,
      payload: { ...original.payload, moves: ["protect"] },
    },
  ]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    f.rows.set(battleId, previous);
    await assert.rejects(f.store.flush(battleId));
    assert.deepEqual(f.rows.get(battleId), previous);
    assert.equal(f.pending.size, 1);
  }
});

test("temporary outbox refuses expired, changed or invisible acknowledgement", async () => {
  for (const after of [
    (f) => {
      f.state.time = 1000 + ABANDONMENT_MS + RETENTION_MS;
    },
    (f) => {
      f.pending.get(battleId).mutation.mutationId = crypto.randomUUID();
    },
    (f) => {
      f.state.authority.revision = 0;
    },
    (f) => {
      f.store.close();
    },
  ]) {
    const f = syncFixture();
    await f.store.enqueue(battleId, "finish", undefined, f.state.authority);
    f.state.afterSync = () => after(f);
    await assert.rejects(f.store.flush(battleId));
    assert.equal(f.pending.size, 1);
    assert.equal(f.rows.size, 0);
  }
});

test("temporary outbox concurrent flushes cannot rotate or duplicate a pending edit", async () => {
  const f = syncFixture();
  await f.store.enqueue(battleId, "edit", original.payload, f.state.authority);
  const results = await Promise.allSettled([
    f.store.flush(battleId),
    f.store.flush(battleId),
  ]);
  assert.ok(results.some((result) => result.status === "fulfilled"));
  assert.equal(f.pending.size, 0);
  assert.equal(f.state.authority.revision, 1);
  assert.ok(f.requests.length >= 1);
  assert.equal(new Set(f.requests).size, 1);
});

test("temporary outbox enqueuing uses the caller snapshot before authority waits", async () => {
  const f = syncFixture();
  let release;
  const request = f.store.request;
  f.store.request = async (...args) => {
    await new Promise((resolve) => {
      release = resolve;
    });
    return request(...args);
  };
  const payload = structuredClone(original.payload);
  const expected = structuredClone(f.state.authority);
  const enqueue = f.store.enqueue(battleId, "edit", payload, expected);
  payload.moves.push("protect");
  expected.revision++;
  expected.payload.moves.push("protect");
  release();
  await enqueue;
  assert.deepEqual(f.pending.get(battleId).mutation.payload.moves, []);
  assert.equal(f.pending.get(battleId).mutation.baseRevision, 0);
  assert.deepEqual(f.pending.get(battleId).authority.payload.moves, []);
});

test("confirmed finish persists shorter lifecycle before acknowledgement and retires expired cache", async () => {
  for (const expired of [false, true]) {
    const f = await retirementFixture();
    f.pending.clear();
    f.rows.set(battleId, { ...original, finishedAt: null });
    const confirmed = { ...original, revision: 1 };
    f.retirement.revision = 1;
    f.state.time = expired ? 2000 + RETENTION_MS : 3000;
    const result = await f.store.refresh(battleId, confirmed);
    if (expired) {
      assert.equal(result, null);
      assert.equal(f.rows.has(battleId), false);
    } else {
      assert.deepEqual(result, confirmed);
      assert.deepEqual(f.rows.get(battleId), confirmed);
    }
  }
});

test("retired response confirms deletion despite an old unfinished cache deadline", async () => {
  const f = await retirementFixture();
  f.pending.clear();
  f.rows.set(battleId, { ...original, finishedAt: null });
  assert.equal(await f.store.retireExpiredBattle(battleId), false);
  assert.equal(await f.store.retireExpiredBattle(battleId, true), true);
  assert.equal(f.rows.has(battleId), false);
});
