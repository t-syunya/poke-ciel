import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  flush,
  openLocal,
  sameOutboxEntry,
} from "../../packages/sync/src/index.mjs";

test("blocked local open closes its late connection and permits a fresh attempt", async () => {
  let closes = 0;
  const requests = [];
  const indexedDB = {
    open(name, version) {
      assert.equal(name, "poke-ciel-v1:synthetic-owner");
      assert.equal(version, 1);
      const request = { result: { close: () => closes++ } };
      requests.push(request);
      return request;
    },
  };
  const blocked = openLocal("synthetic-owner", indexedDB);
  requests[0].onblocked();
  await assert.rejects(blocked, /local database blocked/);
  requests[0].onsuccess();
  assert.equal(closes, 1);
  const retry = openLocal("synthetic-owner", indexedDB);
  requests[1].onsuccess();
  const store = await retry;
  assert.equal(store.closed, false);
  requests[1].result.onversionchange();
  assert.equal(closes, 2);
  assert.equal(store.closed, true);
  await assert.rejects(store.entries(), /local database closed/);
});

const payload = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
  ),
);
const fixture = () => {
  const entry = {
    schemaVersion: 1,
    resourceId: payload.id,
    baseRevision: 0,
    mutationId: crypto.randomUUID(),
    leaseToken: crypto.randomUUID(),
    payload,
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const store = {
    entry,
    entries: async () => (store.entry ? [store.entry] : []),
    settle: async (_, outcome) => {
      store.entry =
        outcome.status === "synced" ? null : { ...store.entry, ...outcome };
    },
  };
  return store;
};
test("legacy pending requests retry unchanged after an unknown response", async () => {
  const store = fixture();
  store.entry.payload = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/domain/build-v0.json", import.meta.url),
    ),
  );
  store.entry.baseRevision = 42;
  const before = structuredClone(store.entry);
  const requests = [];
  await flush(
    store,
    async (request) => {
      requests.push(request);
      throw new Error("response lost");
    },
    () => 0,
  );
  assert.equal(store.entry.status, "pending");
  assert.deepEqual(store.entry.payload, before.payload);
  await flush(
    store,
    async (request) => {
      requests.push(request);
      return Response.json({ resourceId: before.resourceId, revision: 43 });
    },
    () => 1000,
  );
  assert.deepEqual(requests[0], requests[1]);
  assert.deepEqual(requests[0].payload, before.payload);
  assert.equal(requests[0].mutationId, before.mutationId);
  assert.equal(store.entry, null);
});
test("network/commit disconnect retains mutation ID, backoff and original payload", async () => {
  const store = fixture();
  const original = structuredClone(store.entry);
  await flush(
    store,
    async () => {
      throw new Error("disconnected");
    },
    () => 0,
  );
  assert.equal(store.entry.mutationId, original.mutationId);
  assert.equal(store.entry.nextAttemptAt, 1000);
  await flush(
    store,
    async () => {
      assert.fail("too early");
    },
    () => 999,
  );
  await flush(
    store,
    async (request) => {
      assert.equal(request.mutationId, original.mutationId);
      assert.deepEqual(request.payload, original.payload);
      return Response.json({ resourceId: payload.id, revision: 1 });
    },
    () => 1000,
  );
  assert.equal(store.entry, null);
});
test("terminal errors stop automatic retry and preserve local edits", async () => {
  for (const status of [400, 401, 403, 404, 409, 410]) {
    const store = fixture();
    await flush(
      store,
      async () => new Response(null, { status }),
      () => 0,
    );
    assert.equal(store.entry.status, status === 409 ? "conflict" : "blocked");
    assert.deepEqual(store.entry.payload, payload);
    await flush(
      store,
      async () => {
        assert.fail("terminal retry");
      },
      () => 100000,
    );
  }
});

test("only the exact success contract acknowledges an edit; ambiguous bodies retry unchanged", async () => {
  for (const result of [
    null,
    [],
    "ok",
    {},
    { resourceId: payload.id },
    { revision: 1 },
    { resourceId: crypto.randomUUID(), revision: 1 },
    { resourceId: payload.id, revision: "1" },
    { resourceId: payload.id, revision: 0 },
    { resourceId: payload.id, revision: 2 },
    { resourceId: payload.id, revision: 1, schemaVersion: 2 },
    { resourceId: payload.id, revision: 1, payload: {} },
  ]) {
    const store = fixture();
    const original = structuredClone(store.entry);
    await flush(
      store,
      async () => Response.json(result),
      () => 0,
    );
    assert.deepEqual(store.entry, {
      ...original,
      attempts: 1,
      nextAttemptAt: 1000,
    });
    await flush(
      store,
      async (request) => {
        assert.equal(request.mutationId, original.mutationId);
        assert.deepEqual(request.payload, original.payload);
        // Property order is not part of the response contract.
        return Response.json({ revision: 1, resourceId: payload.id });
      },
      () => 1000,
    );
    assert.equal(store.entry, null);
  }
});

test("retry counters and deadlines saturate without stranding the next flush", async () => {
  for (const attempts of [
    0,
    Number.MAX_SAFE_INTEGER - 1,
    Number.MAX_SAFE_INTEGER,
  ]) {
    for (const time of [
      0,
      Number.MAX_SAFE_INTEGER - 1,
      Number.MAX_SAFE_INTEGER,
    ]) {
      const store = fixture();
      store.entry.attempts = attempts;
      const original = structuredClone(store.entry);
      await flush(
        store,
        async () => new Response(null, { status: 503 }),
        () => time,
      );
      assert.equal(
        store.entry.attempts,
        Math.min(Number.MAX_SAFE_INTEGER, attempts + 1),
      );
      const delay = Math.min(60000, 1000 * 2 ** Math.min(attempts, 6));
      assert.equal(
        store.entry.nextAttemptAt,
        Math.min(Number.MAX_SAFE_INTEGER, time + delay),
      );
      assert.equal(store.entry.mutationId, original.mutationId);
      assert.deepEqual(store.entry.payload, original.payload);
      await flush(
        store,
        async (request) => {
          assert.equal(request.mutationId, original.mutationId);
          return Response.json({ resourceId: payload.id, revision: 1 });
        },
        () => Number.MAX_SAFE_INTEGER,
      );
      assert.equal(store.entry, null);
    }
  }
});

test("invalid retry clocks preserve the original queue and release the flush lock", async () => {
  for (const time of [
    undefined,
    null,
    "0",
    -1,
    0.5,
    NaN,
    Infinity,
    Number.MAX_SAFE_INTEGER + 1,
  ]) {
    for (const afterSend of [false, true]) {
      const store = fixture();
      const original = structuredClone(store.entry);
      let sends = 0;
      let reads = 0;
      await assert.rejects(
        flush(
          store,
          async () => {
            sends++;
            return new Response(null, { status: 503 });
          },
          () => (afterSend && reads++ === 0 ? 0 : time),
        ),
        /invalid local retry time/,
      );
      assert.equal(sends, afterSend ? 1 : 0);
      assert.deepEqual(store.entry, original);
      await flush(
        store,
        async () => Response.json({ resourceId: payload.id, revision: 1 }),
        () => 0,
      );
      assert.equal(store.entry, null);
    }
  }
});

test("corrupt IndexedDB mutation is blocked at the boundary without network retry", async () => {
  const store = fixture();
  store.entry.payload = {};
  await flush(store, async () => assert.fail("invalid mutation sent"));
  assert.equal(store.entry.status, "blocked");
  assert.equal(store.entry.httpStatus, 400);
  assert.deepEqual(store.entry.payload, {});
});

test("older shells preserve incompatible queues before any send or local write", async () => {
  for (const change of [
    { schemaVersion: 2 },
    { payload: { ...payload, schemaVersion: 2 } },
    { payload: { ...payload, schemaVersion: 0 } },
    { schemaVersion: undefined },
    { status: "paused-by-newer-shell" },
    { attempts: -1 },
    { attempts: Number.MAX_SAFE_INTEGER + 1 },
    { attempts: "0" },
    { nextAttemptAt: Number.NaN },
    { nextAttemptAt: -1 },
  ]) {
    const store = fixture();
    const known = structuredClone(store.entry);
    const incompatible = { ...known, ...change };
    const entries = [known, incompatible];
    const original = structuredClone(entries);
    store.entries = async () => entries;
    store.settle = async () => assert.fail("incompatible queue rewritten");
    await assert.rejects(
      flush(store, async () =>
        assert.fail("partially sent incompatible queue"),
      ),
      /incompatible local outbox/,
    );
    assert.deepEqual(entries, original);
    // Compatibility failure releases the flush lock for a compatible retry.
    store.entries = async () => [known];
    let settlements = 0;
    store.settle = async () => settlements++;
    await flush(store, async () =>
      Response.json({ resourceId: payload.id, revision: 1 }),
    );
    assert.equal(settlements, 1);
  }
});

test("logout while acknowledgement body is pending never settles the sealed store", async () => {
  for (const malformed of [false, true]) {
    const store = fixture();
    const original = structuredClone(store.entry);
    let active = true;
    let finishBody;
    let bodyStarted;
    const started = new Promise((resolve) => {
      bodyStarted = resolve;
    });
    const body = new Promise((resolve, reject) => {
      finishBody = () =>
        malformed
          ? reject(new SyntaxError("truncated body"))
          : resolve({ resourceId: payload.id, revision: 1 });
    });
    store.settle = async () => assert.fail("logged-out store was modified");
    const pending = flush(
      store,
      async () => ({
        status: 200,
        json: () => {
          bodyStarted();
          return body;
        },
      }),
      () => 0,
      () => active,
    );
    await started;
    active = false;
    finishBody();
    await pending;
    assert.deepEqual(store.entry, original);
    // The cancelled flush must release its lock for a later verified session.
    let retried = 0;
    store.settle = async () => retried++;
    await flush(store, async () =>
      Response.json({ resourceId: payload.id, revision: 1 }),
    );
    assert.equal(retried, 1);
  }
});

test("flush snapshots the whole batch before network and body waits", async () => {
  for (const phase of ["headers", "body"]) {
    for (const status of phase === "body" ? [200] : [200, 409, 410, 503]) {
      const first = structuredClone(fixture().entry);
      const second = {
        ...structuredClone(fixture().entry),
        resourceId: crypto.randomUUID(),
      };
      second.payload.id = second.resourceId;
      const rows = [first, second];
      const before = structuredClone(rows);
      const sent = [];
      const settlements = [];
      let release;
      let started;
      const waiting = new Promise((resolve) => {
        started = resolve;
      });
      const gate = new Promise((resolve) => {
        release = resolve;
      });
      const store = {
        entries: async () => rows,
        settle: async (expected, outcome) => {
          settlements.push({ expected: structuredClone(expected), outcome });
          const current = rows.find(
            (row) => row.mutationId === expected.mutationId,
          );
          // Model LocalStore's transaction-time comparison with the current row.
          assert.equal(sameOutboxEntry(current, expected), false);
        },
      };
      const pending = flush(store, async (request) => {
        sent.push(structuredClone(request));
        if (sent.length === 1 && phase === "headers") {
          started();
          await gate;
        }
        return {
          status: sent.length === 1 ? status : 200,
          json: async () => {
            if (sent.length === 1 && phase === "body") {
              started();
              await gate;
            }
            return {
              resourceId: request.resourceId,
              revision: request.baseRevision + 1,
            };
          },
        };
      });
      await waiting;
      for (const row of rows) {
        row.baseRevision++;
        row.payload.revision++;
        row.leaseToken = crypto.randomUUID();
        row.attempts++;
      }
      const changed = structuredClone(rows);
      release();
      await pending;
      assert.deepEqual(rows, changed);
      assert.equal(sent.length, status === 200 ? 2 : 1);
      for (let index = 0; index < sent.length; index++) {
        assert.equal(sent[index].baseRevision, before[index].baseRevision);
        assert.equal(sent[index].leaseToken, before[index].leaseToken);
        assert.deepEqual(sent[index].payload, before[index].payload);
        assert.deepEqual(settlements[index].expected, before[index]);
      }
    }
  }
});

test("uncloneable queue is preserved without sending and releases the flush lock", async () => {
  const store = fixture();
  const original = structuredClone(store.entry);
  store.entry.payload = () => {};
  store.settle = async () => assert.fail("uncloneable queue rewritten");
  await assert.rejects(
    flush(store, async () => assert.fail("uncloneable queue sent")),
    { name: "DataCloneError" },
  );
  assert.equal(typeof store.entry.payload, "function");
  store.entry = original;
  let settled = 0;
  store.settle = async () => settled++;
  await flush(store, async () =>
    Response.json({ resourceId: original.resourceId, revision: 1 }),
  );
  assert.equal(settled, 1);
});
