import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import {
  flush,
  LocalStore,
  openLocal,
  sameOutboxEntry,
} from "../../packages/sync/src/index.mjs";
import { SyncSession } from "../../packages/sync/src/session.mjs";

const payload = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
  ),
);
function mutation() {
  return {
    schemaVersion: 1,
    resourceId: payload.id,
    baseRevision: 0,
    mutationId: crypto.randomUUID(),
    leaseToken: crypto.randomUUID(),
    payload: structuredClone(payload),
  };
}

const legacy = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v0.json", import.meta.url),
  ),
);

test("non-JSON corrupt edits cannot be equated by lossy JSON serialization", () => {
  const cyclic = {};
  cyclic.self = cyclic;
  for (const [left, right] of [
    [undefined, undefined],
    [NaN, null],
    [Infinity, null],
    [-0, 0],
    [{ lost: undefined }, {}],
    [Object.defineProperty({}, "lost", { value: 1 }), {}],
    [{ [Symbol("lost")]: 1 }, {}],
    [Object.defineProperty([], "lost", { value: 1 }), []],
    [Object.assign([], { [Symbol("lost")]: 1 }), []],
    [new Map([["lost", 1]]), {}],
    [new Set([1]), {}],
    [new Date(0), new Date(0).toJSON()],
    [Array(1), [null]],
    [Object.assign([], { lost: 1 }), []],
    [cyclic, cyclic],
  ]) {
    const entry = {
      ...mutation(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      payload: left,
    };
    assert.equal(sameOutboxEntry(entry, { ...entry, payload: right }), false);
    assert.equal(sameOutboxEntry({ ...entry, payload: right }, entry), false);
  }
  for (const json of [null, false, 0, "broken", { broken: [1, null] }]) {
    const entry = {
      ...mutation(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      payload: json,
    };
    assert.equal(sameOutboxEntry(entry, structuredClone(entry)), true);
  }
});

test("non-JSON state/outbox correspondence aborts without rewriting the original edit", async () => {
  for (const corrupt of [
    undefined,
    NaN,
    new Map(),
    Array(1),
    { lost: undefined },
  ]) {
    const entry = {
      ...mutation(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
      payload: corrupt,
    };
    const before = structuredClone(entry);
    const f = transactionHarness([entry]);
    const pending = f.store.entries();
    f.requests[0].result = [entry];
    f.requests[0].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.deepEqual(entry, before);
    assert.deepEqual(f.calls, [
      ["transaction", "readonly"],
      ["outbox", "getAll", undefined],
      ["abort"],
    ]);
  }
});

test("malformed payload comparison refuses accessors without evaluating them", () => {
  let reads = 0;
  const corrupt = Object.defineProperty({}, "lost", {
    enumerable: true,
    get() {
      reads++;
      return 1;
    },
  });
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
    payload: corrupt,
  };
  assert.equal(
    sameOutboxEntry(entry, { ...entry, payload: { lost: 1 } }),
    false,
  );
  assert.equal(sameOutboxEntry(entry, entry), false);
  assert.equal(reads, 0);
});

// Controlled IDB events verify the adapter's transaction contract. This is not
// an IndexedDB implementation or a substitute for browser rollback tests.
function transactionHarness(states = [], deferState = false) {
  const stateReads = [];
  const calls = [];
  const requests = [];
  const tx = {
    error: null,
    abort() {
      calls.push(["abort"]);
      this.onabort();
    },
    objectStore(name) {
      return Object.fromEntries(
        ["add", "put", "delete", "get", "getAll"].map((method) => [
          method,
          (value) => {
            if (name === "state" && method === "getAll") {
              const request = { result: states };
              stateReads.push(request);
              // Deliver this controlled read immediately; queue requests and
              // transaction completion remain explicitly driven by each test.
              Object.defineProperty(request, "onsuccess", {
                set(callback) {
                  request.dispatch = callback;
                  if (!deferState) callback();
                },
              });
              return request;
            }
            calls.push([name, method, value]);
            const request = {};
            requests.push(request);
            return request;
          },
        ]),
      );
    },
  };
  const store = new LocalStore({
    close() {
      calls.push(["close"]);
    },
    transaction(names, mode) {
      assert.deepEqual(names, ["state", "outbox"]);
      calls.push(["transaction", mode]);
      return tx;
    },
  });
  return { store, tx, calls, requests, stateReads };
}

const temporaryPayloads = [
  {
    schemaVersion: 1,
    revision: 0,
    pokemonId: payload.id,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  },
  { pokemonId: payload.id, moves: null },
  {
    schemaVersion: 1,
    battleId: payload.id,
    ownerId: "synthetic-owner",
    revision: 0,
    lastAcceptedEditAt: 0,
    finishedAt: null,
    deletedAt: null,
    payload: null,
  },
  { ...payload, battleId: payload.id },
];

test("temporary state is quarantined in every status without reading the queue or changing bytes", async () => {
  for (const value of temporaryPayloads) {
    for (const status of ["synced", "pending", "conflict", "blocked"]) {
      const states = [{ resourceId: payload.id, payload: value, status }];
      const before = structuredClone(states);
      for (const operation of [
        (store) => store.entries(),
        (store) => store.enqueue(mutation()),
        (store) => store.replaceConflict("old", mutation(), {}),
        (store) => store.settle(mutation(), { status: "synced", revision: 1 }),
        (store) =>
          store.settle(mutation(), { status: "blocked", httpStatus: 400 }),
        (store) => flush(store, assert.fail),
        (store) => {
          const session = new SyncSession({ notify: assert.fail });
          session.store = store;
          return session.publish();
        },
      ]) {
        const f = transactionHarness(states);
        await assert.rejects(
          operation(f.store),
          /temporary authority required|transaction aborted/,
        );
        assert.deepEqual(f.calls, [["transaction", f.calls[0][1]], ["abort"]]);
        assert.deepEqual(states, before);
      }
    }
  }
});

test("temporary enqueue and conflict replacement fail before opening a transaction", () => {
  for (const value of temporaryPayloads) {
    const input = { ...mutation(), payload: value };
    const before = structuredClone(input);
    const f = transactionHarness();
    assert.throws(() => f.store.enqueue(input), /temporary authority required/);
    assert.throws(
      () => f.store.replaceConflict("old", input, {}),
      /temporary authority required/,
    );
    assert.deepEqual(f.calls, []);
    assert.deepEqual(input, before);
  }
});

test("mixed temporary queues stop the whole batch before sending or settling any build", async () => {
  for (const value of temporaryPayloads) {
    for (const status of ["pending", "conflict", "blocked"]) {
      const entries = [
        { ...mutation(), status: "pending", attempts: 0, nextAttemptAt: 0 },
        {
          ...mutation(),
          payload: value,
          status,
          attempts: 0,
          nextAttemptAt: 0,
        },
      ];
      const before = structuredClone(entries);
      const store = { entries: async () => entries, settle: assert.fail };
      await assert.rejects(
        flush(store, assert.fail),
        /temporary authority required/,
      );
      assert.deepEqual(entries, before);
      // A real store also refuses a queue inserted by an old tab after the
      // initial state read. No pending build is acknowledged or rewritten.
      const f = transactionHarness([entries[0]]);
      const pending = f.store.entries();
      f.requests[0].result = entries;
      f.requests[0].onsuccess();
      await assert.rejects(pending, /transaction aborted/);
      assert.deepEqual(f.calls, [
        ["transaction", "readonly"],
        ["outbox", "getAll", undefined],
        ["abort"],
      ]);
    }
  }
});

test("invalid settlements cannot discard edits or replace mutation fields", () => {
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const original = structuredClone(entry);
  for (const outcome of [
    null,
    {},
    { status: "unknown" },
    ...[undefined, null, "1", 0, 2, -1, Infinity].map((revision) => ({
      status: "synced",
      revision,
    })),
    { status: "pending", revision: 1 },
    { status: "conflict", revision: 1 },
    { status: "blocked", revision: 1 },
    { status: "pending" },
    ...[
      undefined,
      null,
      "1",
      -1,
      0.5,
      NaN,
      Infinity,
      Number.MAX_SAFE_INTEGER + 1,
    ].flatMap((invalid) =>
      ["attempts", "nextAttemptAt"].flatMap((key) =>
        ["pending", "conflict", "blocked", "synced"].map((status) => ({
          status,
          ...(status === "synced" ? { revision: 1 } : {}),
          attempts: 1,
          nextAttemptAt: 1000,
          [key]: invalid,
        })),
      ),
    ),
    ...[undefined, null, "409", 0, 99, 600, 409.5, NaN, Infinity].map(
      (httpStatus) => ({ status: "conflict", httpStatus }),
    ),
    ...[
      "mutationId",
      "resourceId",
      "baseRevision",
      "leaseToken",
      "payload",
      "schemaVersion",
    ].map((key) => ({
      status: "conflict",
      httpStatus: 409,
      [key]: "substituted",
    })),
  ]) {
    const f = transactionHarness([structuredClone(entry)]);
    const before = structuredClone(outcome);
    assert.throws(
      () => f.store.settle(entry, outcome),
      /invalid local settlement/,
    );
    assert.deepEqual(f.calls, []);
    assert.deepEqual(entry, original);
    assert.deepEqual(outcome, before);
  }
  const f = transactionHarness();
  assert.throws(
    () =>
      f.store.settle(
        { ...entry, baseRevision: Number.MAX_SAFE_INTEGER },
        { status: "synced", revision: Number.MAX_SAFE_INTEGER + 1 },
      ),
    /invalid local settlement/,
  );
  assert.deepEqual(f.calls, []);
});

test("legacy synced builds are projected without changing saved bytes or remote revisions", async () => {
  const original = {
    resourceId: legacy.id,
    status: "synced",
    revision: 42,
    payload: structuredClone(legacy),
  };
  const before = structuredClone(original);
  const f = transactionHarness([original]);
  const pending = f.store.transact("readonly", (_tx, result, states) =>
    result(states),
  );
  f.tx.oncomplete();
  const [projected] = await pending;
  assert.equal(projected.payload.schemaVersion, 1);
  assert.equal(projected.payload.revision, 42);
  assert.deepEqual(original, before);
  assert.equal(
    f.calls.some(([, method]) => method === "put"),
    false,
  );

  for (const row of [original, projected]) {
    const again = transactionHarness([row]);
    const reopened = again.store.entries();
    again.requests[0].result = [];
    again.requests[0].onsuccess();
    again.tx.oncomplete();
    await reopened;
    assert.equal(
      again.calls.some(([, method]) => method === "put"),
      false,
    );
  }
});

test("legacy pending state needs the exact outbox and only a matching acknowledgement migrates it", async () => {
  for (const status of ["pending", "conflict", "blocked"]) {
    const entry = {
      ...mutation(),
      payload: legacy,
      baseRevision: 42,
      status,
      attempts: 0,
      nextAttemptAt: 0,
    };
    const row = { resourceId: entry.resourceId, payload: legacy, status };
    const before = structuredClone({ entry, row });
    const read = transactionHarness([row]);
    const pending = read.store.entries();
    read.requests[0].result = [entry];
    read.requests[0].onsuccess();
    read.tx.oncomplete();
    assert.deepEqual(await pending, [entry]);
    assert.deepEqual({ entry, row }, before);
    for (const queue of [
      [],
      [{ ...entry, payload: { ...legacy, level: 51 } }],
    ]) {
      const orphan = transactionHarness([row]);
      const refused = orphan.store.entries();
      orphan.requests[0].result = queue;
      orphan.requests[0].onsuccess();
      await assert.rejects(refused, /transaction aborted/);
    }
    const settled = transactionHarness([row]);
    const done = settled.store.settle(entry, {
      status: "synced",
      revision: 43,
    });
    settled.requests[0].result = entry;
    settled.requests[0].onsuccess();
    settled.requests[1].result = [entry];
    settled.requests[1].onsuccess();
    settled.tx.oncomplete();
    await done;
    const saved = settled.calls.find(
      ([name, method]) => name === "state" && method === "put",
    )[2];
    assert.equal(saved.payload.schemaVersion, 1);
    assert.equal(saved.payload.revision, 43);
    assert.equal(saved.status, "synced");
    assert.deepEqual({ entry, row }, before);
  }
});

test("compatibility read refuses unacknowledged and malformed legacy state before writing", async () => {
  const valid = {
    resourceId: legacy.id,
    status: "synced",
    revision: 0,
    payload: legacy,
  };
  for (const change of [
    { revision: undefined },
    { revision: -1 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { resourceId: crypto.randomUUID() },
    { payload: { ...legacy, level: 101 } },
    { payload: { ...legacy, schemaVersion: 2 } },
  ]) {
    const f = transactionHarness([valid, { ...valid, ...change }]);
    await assert.rejects(f.store.entries());
    assert.equal(
      f.calls.some(([, method]) => method === "put"),
      false,
    );
  }
});

test("compatibility read retains every legacy row if the queue is incompatible or orphaned", async () => {
  const row = {
    resourceId: legacy.id,
    status: "synced",
    revision: 0,
    payload: legacy,
  };
  for (const entry of [
    { ...mutation(), schemaVersion: 2 },
    { ...mutation(), status: "pending", attempts: 0, nextAttemptAt: 0 },
  ]) {
    const f = transactionHarness([row]);
    const pending = f.store.entries();
    f.requests[0].result = [entry];
    f.requests[0].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.equal(
      f.calls.some(([, method]) => method === "put"),
      false,
    );
  }
});

test("logout cancels legacy preparation before delayed writes", async () => {
  const f = transactionHarness([
    { resourceId: legacy.id, status: "synced", revision: 0, payload: legacy },
  ]);
  const pending = f.store.entries();
  f.store.close();
  await assert.rejects(pending, /transaction aborted/);
  const before = structuredClone(f.calls);
  f.requests[0].result = [];
  f.requests[0].onsuccess();
  assert.deepEqual(f.calls, before);
});

test("logout aborts an enqueue before commit and rejects later operations", async () => {
  const f = transactionHarness();
  const pending = f.store.enqueue(mutation());
  f.requests[0].result = [];
  f.requests[0].onsuccess();
  // Both writes are queued, but no commit event has been delivered.
  assert.equal(
    f.calls.some(([name]) => name === "state"),
    true,
  );
  f.store.close();
  await assert.rejects(pending, /transaction aborted/);
  assert.deepEqual(f.calls.slice(-2), [["abort"], ["close"]]);
  await assert.rejects(f.store.entries(), /local database closed/);
});

test("logout during the outbox read prevents delayed enqueue writes", async () => {
  const f = transactionHarness();
  const pending = f.store.enqueue(mutation());
  assert.equal(f.requests.length, 1);
  f.store.close();
  await assert.rejects(pending, /transaction aborted/);
  const before = structuredClone(f.calls);
  f.requests[0].result = [];
  f.requests[0].onsuccess();
  assert.deepEqual(f.calls, before);
  assert.equal(f.requests.length, 1);
});

test("logout during state validation cancels the transaction before queue access", async () => {
  const f = transactionHarness([], true);
  const pending = f.store.enqueue(mutation());
  f.store.close();
  await assert.rejects(pending, /transaction aborted/);
  // A late adapter callback must not initiate writes after closure either.
  f.stateReads[0].dispatch();
  assert.equal(f.requests.length, 0);
  assert.equal(
    f.calls.some(([name]) => name === "outbox"),
    false,
  );
});

test("logout prevents delayed conflict and settlement callbacks at both queue reads", async () => {
  for (const operation of ["replace", "settle"]) {
    for (const phase of [0, 1]) {
      const old = {
        ...mutation(),
        status: "conflict",
        attempts: 0,
        nextAttemptAt: 0,
      };
      const f = transactionHarness([
        {
          resourceId: old.resourceId,
          payload: old.payload,
          status: old.status,
        },
      ]);
      const pending =
        operation === "replace"
          ? f.store.replaceConflict(old.mutationId, mutation(), old)
          : f.store.settle(old, { status: "synced", revision: 1 });
      f.requests[0].result = old;
      if (phase === 1) {
        f.requests[0].onsuccess();
        f.requests[1].result = [old];
      }
      f.store.close();
      await assert.rejects(pending, /transaction aborted/);
      const before = structuredClone(f.calls);
      f.requests[phase].onsuccess();
      assert.deepEqual(f.calls, before, `${operation} read ${phase}`);
      assert.equal(f.requests.length, phase + 1);
    }
  }
});

test("close ignores already completed transactions and still closes after abort failure", async () => {
  const completed = transactionHarness();
  const read = completed.store.entries();
  completed.requests[0].result = [];
  completed.requests[0].onsuccess();
  completed.tx.oncomplete();
  await read;
  completed.tx.abort = () => {
    throw new Error("completed transaction must not be aborted");
  };
  completed.store.close();
  assert.deepEqual(completed.calls.at(-1), ["close"]);

  const committing = transactionHarness([], true);
  const pending = committing.store.entries();
  committing.tx.abort = () => {
    throw new DOMException("already committing", "InvalidStateError");
  };
  committing.store.close();
  assert.deepEqual(committing.calls.at(-1), ["close"]);
  // Completion can still arrive for a transaction committed before close.
  committing.tx.oncomplete();
  await pending;
  await assert.rejects(committing.store.entries(), /local database closed/);
});

test("local enqueue uses one transaction and waits for its commit, including quota failure", async () => {
  for (const fail of [false, true]) {
    const f = transactionHarness();
    const input = mutation();
    let settled = false;
    const pending = f.store.enqueue(input);
    assert.deepEqual(f.calls, [
      ["transaction", "readwrite"],
      ["outbox", "getAll", undefined],
    ]);
    f.requests[0].result = [];
    f.requests[0].onsuccess();
    pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );
    assert.deepEqual(f.calls, [
      ["transaction", "readwrite"],
      ["outbox", "getAll", undefined],
      [
        "outbox",
        "add",
        { ...input, status: "pending", attempts: 0, nextAttemptAt: 0 },
      ],
      [
        "state",
        "put",
        {
          resourceId: input.resourceId,
          payload: input.payload,
          status: "pending",
        },
      ],
    ]);
    await Promise.resolve();
    assert.equal(settled, false);
    if (fail) {
      const error = new DOMException("quota", "QuotaExceededError");
      f.tx.error = error;
      f.tx.onabort();
      await assert.rejects(pending, (actual) => actual === error);
    } else {
      f.tx.oncomplete();
      await pending;
    }
  }
});

test("enqueue preserves an incompatible queue without writing either store", async () => {
  for (const change of [
    { schemaVersion: 2 },
    { payload: { ...payload, schemaVersion: 2 } },
    { payload: { ...payload, schemaVersion: 0 } },
    { schemaVersion: undefined },
    { status: "paused-by-newer-shell" },
    { attempts: -1 },
    { nextAttemptAt: NaN },
  ]) {
    const f = transactionHarness();
    const known = {
      ...mutation(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    };
    const entries = [known, { ...known, ...mutation(), ...change }];
    const before = structuredClone(entries);
    const pending = f.store.enqueue(mutation());
    f.requests[0].result = entries;
    f.requests[0].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.deepEqual(entries, before);
    assert.deepEqual(f.calls, [
      ["transaction", "readwrite"],
      ["outbox", "getAll", undefined],
      ["abort"],
    ]);
  }
});

test("enqueue preserves orphaned edits and rejects mismatched state under the write lock", async () => {
  for (const status of ["pending", "conflict", "blocked"]) {
    const old = { ...mutation(), status, attempts: 0, nextAttemptAt: 0 };
    const state = { resourceId: old.resourceId, payload: old.payload, status };
    for (const [states, queue] of [
      [[state], []],
      [[], [old]],
      [[{ ...state, resourceId: crypto.randomUUID() }], [old]],
      [[{ ...state, status: "synced" }], [old]],
      [[{ ...state, payload: { ...old.payload, name: "other edit" } }], [old]],
    ]) {
      const before = structuredClone({ states, queue });
      const f = transactionHarness(states);
      const pending = f.store.enqueue(mutation());
      f.requests[0].result = queue;
      f.requests[0].onsuccess();
      await assert.rejects(pending, /transaction aborted/);
      assert.deepEqual({ states, queue }, before);
      assert.deepEqual(f.calls, [
        ["transaction", "readwrite"],
        ["outbox", "getAll", undefined],
        ["abort"],
      ]);
    }
  }
});

test("enqueue accepts current queue states and propagates queue read failure", async () => {
  for (const status of ["pending", "conflict", "blocked"]) {
    const existing = mutation();
    const f = transactionHarness([
      { resourceId: existing.resourceId, payload: existing.payload, status },
    ]);
    const input = mutation();
    const pending = f.store.enqueue(input);
    f.requests[0].result = [
      { ...existing, status, attempts: 0, nextAttemptAt: 0 },
    ];
    f.requests[0].onsuccess();
    assert.equal(f.calls[2][1], "add");
    assert.equal(f.calls[2][2].mutationId, input.mutationId);
    assert.equal(f.calls[3][0], "state");
    f.tx.oncomplete();
    await pending;
  }
  const f = transactionHarness();
  const pending = f.store.enqueue(mutation());
  f.tx.error = new Error("queue read failed");
  f.tx.onerror();
  await assert.rejects(pending, /queue read failed/);
  assert.equal(f.calls.length, 2);
});

test("local read resolves only on transaction completion and surfaces errors", async () => {
  const f = transactionHarness([
    { resourceId: payload.id, payload, status: "conflict" },
  ]);
  const pending = f.store.entries();
  const entries = [
    { ...mutation(), status: "conflict", attempts: 0, nextAttemptAt: 0 },
  ];
  f.requests[0].result = entries;
  f.requests[0].onsuccess();
  f.tx.oncomplete();
  assert.equal(await pending, entries);
  const broken = transactionHarness();
  const failure = broken.store.entries();
  broken.tx.error = new Error("read failed");
  broken.tx.onerror();
  await assert.rejects(failure, /read failed/);
  const thrown = transactionHarness();
  const synchronous = thrown.store.transact("readwrite", () => {
    throw new Error("operation failed");
  });
  await assert.rejects(synchronous);
  assert.deepEqual(thrown.calls.at(-1), ["abort"]);
});

test("publication cannot report an incompatible queue as safe after flush", async () => {
  for (const change of [
    { schemaVersion: 2 },
    { schemaVersion: undefined },
    { payload: { ...payload, schemaVersion: 0 } },
    { payload: { ...payload, schemaVersion: 2 } },
    { status: "paused-by-newer-shell" },
    { attempts: -1 },
    { nextAttemptAt: NaN },
  ]) {
    const f = transactionHarness();
    const notifications = [];
    const session = new SyncSession({
      temporaryPending: async () => 0,
      notify: (value) => notifications.push(value),
    });
    session.store = f.store;
    const entries = [
      {
        ...mutation(),
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
        ...change,
      },
    ];
    const before = structuredClone(entries);
    // The send pass has finished; publication is a separate readonly snapshot.
    const pending = session.publish();
    f.requests[0].result = entries;
    f.requests[0].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.deepEqual(notifications, []);
    assert.deepEqual(entries, before);
    assert.deepEqual(f.calls, [
      ["transaction", "readonly"],
      ["outbox", "getAll", undefined],
      ["abort"],
    ]);
  }
});

test("publication counts all compatible queue states after a committed read", async () => {
  const entries = ["pending", "conflict", "blocked"].map((status) => {
    const entry = mutation();
    entry.resourceId = crypto.randomUUID();
    entry.payload.id = entry.resourceId;
    return { ...entry, status, attempts: 0, nextAttemptAt: 0 };
  });
  const f = transactionHarness(
    entries.map(({ resourceId, payload, status }) => ({
      resourceId,
      payload,
      status,
    })),
  );
  const notifications = [];
  const session = new SyncSession({
    temporaryPending: async () => 0,
    notify: (value) => notifications.push(value),
  });
  session.store = f.store;
  const pending = session.publish();
  f.requests[0].result = entries;
  f.requests[0].onsuccess();
  assert.deepEqual(notifications, []);
  f.tx.oncomplete();
  await pending;
  assert.deepEqual(notifications, [
    { status: "ready", pending: 1, conflicts: 1, blocked: 1 },
  ]);
});

test("conflict replacement requires a different mutation for the same conflicted resource", async () => {
  const old = {
    ...mutation(),
    status: "conflict",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const invalid of [
    undefined,
    { ...old, status: "pending" },
    { ...old, schemaVersion: 2 },
    { ...old, schemaVersion: undefined },
    { ...old, resourceId: crypto.randomUUID() },
    null,
  ]) {
    const f = transactionHarness();
    const next = mutation();
    if (invalid === null) next.mutationId = old.mutationId;
    const pending = f.store.replaceConflict(old.mutationId, next, old);
    f.requests[0].result = invalid === null ? old : invalid;
    f.requests[0].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.equal(
      f.calls.some((call) => ["add", "put", "delete"].includes(call[1])),
      false,
    );
  }
  const f = transactionHarness([
    { resourceId: old.resourceId, payload: old.payload, status: "conflict" },
  ]);
  const next = mutation();
  const pending = f.store.replaceConflict(old.mutationId, next, old);
  f.requests[0].result = old;
  f.requests[0].onsuccess();
  f.requests[1].result = [old];
  f.requests[1].onsuccess();
  assert.deepEqual(
    f.calls.slice(3).map((call) => call.slice(0, 2)),
    [
      ["outbox", "delete"],
      ["outbox", "add"],
      ["state", "put"],
    ],
  );
  assert.equal(f.calls[4][2].mutationId, next.mutationId);
  assert.equal(f.calls[4][2].attempts, 0);
  f.tx.oncomplete();
  await pending;
});

test("conflict replacement retains missing or independently changed state", async () => {
  const old = {
    ...mutation(),
    status: "conflict",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const state = {
    resourceId: old.resourceId,
    payload: structuredClone(old.payload),
    status: "conflict",
  };
  for (const states of [
    [],
    [{ ...state, resourceId: crypto.randomUUID() }],
    [{ ...state, status: "synced" }],
    [{ ...state, status: "pending" }],
    [{ ...state, status: "blocked" }],
    [{ ...state, payload: { ...state.payload, revision: 1 } }],
  ]) {
    const before = structuredClone({ states, old });
    const f = transactionHarness(states);
    const pending = f.store.replaceConflict(old.mutationId, mutation(), old);
    f.requests[0].result = old;
    f.requests[0].onsuccess();
    f.requests[1].result = [old];
    f.requests[1].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.deepEqual({ states, old }, before);
    assert.deepEqual(f.calls, [
      ["transaction", "readwrite"],
      ["outbox", "get", old.mutationId],
      ["outbox", "getAll", undefined],
      ["abort"],
    ]);
  }
  // Field order is not a new edit. Normalize both sides before comparing.
  const f = transactionHarness([
    {
      ...state,
      payload: Object.fromEntries(Object.entries(state.payload).reverse()),
    },
  ]);
  const next = mutation();
  const pending = f.store.replaceConflict(old.mutationId, next, old);
  f.requests[0].result = old;
  f.requests[0].onsuccess();
  f.requests[1].result = [old];
  f.requests[1].onsuccess();
  assert.equal(f.calls.at(-1)[2].payload.id, next.resourceId);
  f.tx.oncomplete();
  await pending;
});

test("conflict retry preserves incompatible queues introduced during lease acquisition", async () => {
  const old = {
    ...mutation(),
    status: "conflict",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const change of [
    { schemaVersion: 2 },
    { payload: { ...payload, schemaVersion: 2 } },
    { payload: { ...payload, schemaVersion: 0 } },
    { status: "paused-by-newer-shell" },
    { attempts: -1 },
    { nextAttemptAt: NaN },
  ]) {
    const f = transactionHarness();
    const rows = [old, { ...old, ...mutation(), ...change }];
    const before = structuredClone(rows);
    const pending = f.store.replaceConflict(old.mutationId, mutation(), old);
    f.requests[0].result = old;
    f.requests[0].onsuccess();
    f.requests[1].result = rows;
    f.requests[1].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.deepEqual(rows, before);
    assert.deepEqual(f.calls, [
      ["transaction", "readwrite"],
      ["outbox", "get", old.mutationId],
      ["outbox", "getAll", undefined],
      ["abort"],
    ]);
  }
  const f = transactionHarness();
  const pending = f.store.replaceConflict(old.mutationId, mutation(), old);
  f.requests[0].result = old;
  f.requests[0].onsuccess();
  f.tx.error = new Error("queue read failed");
  f.tx.onerror();
  await assert.rejects(pending, /queue read failed/);
  assert.equal(f.calls.length, 3);
});

test("conflict replacement aborts if another tab changes the reviewed snapshot", async () => {
  const expected = {
    ...mutation(),
    status: "conflict",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const change of [
    { schemaVersion: 2 },
    { payload: { ...payload, schemaVersion: 2 } },
    { payload: { ...payload, schemaVersion: 0 } },
    { status: "blocked" },
    { attempts: 1 },
    { nextAttemptAt: 1000 },
    { baseRevision: 1 },
    { leaseToken: crypto.randomUUID() },
    { payload: { ...expected.payload, revision: 1 } },
    { payload: null },
  ]) {
    const f = transactionHarness();
    const stored = { ...structuredClone(expected), ...change };
    const before = structuredClone(stored);
    const pending = f.store.replaceConflict(
      expected.mutationId,
      mutation(),
      expected,
    );
    f.requests[0].result = stored;
    f.requests[0].onsuccess();
    await assert.rejects(pending, /transaction aborted/);
    assert.deepEqual(stored, before);
    assert.deepEqual(f.calls, [
      ["transaction", "readwrite"],
      ["outbox", "get", expected.mutationId],
      ["abort"],
    ]);
  }
  // Omitting the comparison must fail closed, even for an otherwise valid row.
  const f = transactionHarness();
  const pending = f.store.replaceConflict(expected.mutationId, mutation());
  f.requests[0].result = expected;
  f.requests[0].onsuccess();
  await assert.rejects(pending, /transaction aborted/);
});

test("settlement retains pending/conflicted payload and never overwrites a later edit", async () => {
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const outcome of [
    { status: "synced", revision: 1 },
    { status: "conflict", httpStatus: 409 },
    { status: "pending", attempts: 1, nextAttemptAt: 1000 },
  ]) {
    for (const newer of [false, true]) {
      const f = transactionHarness([structuredClone(entry)]);
      const pending = f.store.settle(entry, outcome);
      assert.equal(f.calls[1][1], "get");
      f.requests[0].result = structuredClone(entry);
      f.requests[0].onsuccess();
      assert.equal(f.calls[2][1], "getAll");
      f.requests[1].result = newer
        ? [entry, { ...entry, mutationId: crypto.randomUUID() }]
        : [entry];
      f.requests[1].onsuccess();
      assert.equal(
        f.calls[3][1],
        outcome.status === "synced" ? "delete" : "put",
      );
      const writes = f.calls.filter(
        ([name, method]) => name === "state" && method === "put",
      );
      assert.equal(writes.length, newer ? 0 : 1);
      if (!newer)
        assert.deepEqual(writes[0][2].payload, {
          ...entry.payload,
          revision: outcome.status === "synced" ? 1 : 0,
        });
      f.tx.oncomplete();
      await pending;
    }
  }
});

test("settlement refuses state replaced or lost while the request was in flight", async () => {
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const states of [
    [],
    [{ ...entry, resourceId: crypto.randomUUID() }],
    [{ ...entry, status: "synced" }],
    [{ ...entry, status: "conflict" }],
    [{ ...entry, status: "blocked" }],
    [{ ...entry, payload: { ...entry.payload, level: 51 } }],
  ]) {
    for (const outcome of [
      { status: "synced", revision: 1 },
      { status: "pending", attempts: 1, nextAttemptAt: 1000 },
      { status: "conflict", httpStatus: 409 },
      { status: "blocked", httpStatus: 410 },
    ]) {
      const before = structuredClone({ states, entry });
      const f = transactionHarness(states);
      const pending = f.store.settle(entry, outcome);
      f.requests[0].result = structuredClone(entry);
      f.requests[0].onsuccess();
      f.requests[1].result = [entry];
      f.requests[1].onsuccess();
      await assert.rejects(pending, /transaction aborted/);
      assert.deepEqual({ states, entry }, before);
      assert.deepEqual(f.calls, [
        ["transaction", "readwrite"],
        ["outbox", "get", entry.mutationId],
        ["outbox", "getAll", undefined],
        ["abort"],
      ]);
    }
  }
});

test("late settlement cannot resurrect or overwrite another tab's settlement", async () => {
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const stored of [
    undefined,
    { ...entry, schemaVersion: 2 },
    { ...entry, schemaVersion: undefined },
    { ...entry, status: "conflict" },
    { ...entry, status: "blocked" },
    { ...entry, attempts: 1 },
    { ...entry, nextAttemptAt: 1000 },
    { ...entry, resourceId: crypto.randomUUID() },
    { ...entry, mutationId: crypto.randomUUID() },
    { ...entry, baseRevision: 1 },
    { ...entry, leaseToken: crypto.randomUUID() },
    { ...entry, payload: { ...entry.payload, revision: 1 } },
    { ...entry, payload: null },
    { ...entry, payload: { ...entry.payload, unexpected: true } },
  ]) {
    for (const outcome of [
      { status: "synced", revision: 1 },
      { status: "pending", attempts: 1, nextAttemptAt: 1000 },
      { status: "conflict", httpStatus: 409 },
    ]) {
      const f = transactionHarness();
      const pending = f.store.settle(entry, outcome);
      f.requests[0].result = stored;
      f.requests[0].onsuccess();
      assert.deepEqual(f.calls, [
        ["transaction", "readwrite"],
        ["outbox", "get", entry.mutationId],
      ]);
      f.tx.oncomplete();
      await pending;
    }
  }
});

test("settlement accepts an identical mutation with reordered payload keys", async () => {
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const f = transactionHarness([
    {
      ...structuredClone(entry),
      payload: Object.fromEntries(Object.entries(entry.payload).reverse()),
    },
  ]);
  const pending = f.store.settle(entry, { status: "synced", revision: 1 });
  f.requests[0].result = {
    ...structuredClone(entry),
    payload: Object.fromEntries(Object.entries(entry.payload).reverse()),
  };
  f.requests[0].onsuccess();
  f.requests[1].result = [entry];
  f.requests[1].onsuccess();
  assert.deepEqual(f.calls[3], ["outbox", "delete", entry.mutationId]);
  assert.equal(f.calls.at(-1)[0], "state");
  f.tx.oncomplete();
  await pending;
});

test("an unchanged malformed payload can be blocked without discarding its bytes", async () => {
  const entry = {
    ...mutation(),
    payload: null,
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const f = transactionHarness([structuredClone(entry)]);
  const pending = f.store.settle(entry, { status: "blocked", httpStatus: 400 });
  f.requests[0].result = structuredClone(entry);
  f.requests[0].onsuccess();
  f.requests[1].result = [entry];
  f.requests[1].onsuccess();
  assert.deepEqual(f.calls[3], [
    "outbox",
    "put",
    { ...entry, status: "blocked", httpStatus: 400 },
  ]);
  assert.equal(f.calls.at(-1)[2].payload, null);
  f.tx.oncomplete();
  await pending;
});

test("settlement preserves queue upgrades introduced during network waits", async () => {
  const entry = {
    ...mutation(),
    status: "pending",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const outcome of [
    { status: "synced", revision: 1 },
    { status: "conflict", httpStatus: 409 },
    { status: "blocked", httpStatus: 410 },
    { status: "pending", attempts: 1, nextAttemptAt: 1000 },
  ]) {
    for (const change of [
      { schemaVersion: 2 },
      { payload: { ...payload, schemaVersion: 2 } },
      { payload: { ...payload, schemaVersion: 0 } },
      { status: "paused-by-newer-shell" },
      { attempts: -1 },
      { nextAttemptAt: NaN },
    ]) {
      const f = transactionHarness();
      const rows = [entry, { ...entry, ...mutation(), ...change }];
      const before = structuredClone(rows);
      const pending = f.store.settle(entry, outcome);
      f.requests[0].result = entry;
      f.requests[0].onsuccess();
      f.requests[1].result = rows;
      f.requests[1].onsuccess();
      await assert.rejects(pending, /transaction aborted/);
      assert.deepEqual(rows, before);
      assert.deepEqual(f.calls, [
        ["transaction", "readwrite"],
        ["outbox", "get", entry.mutationId],
        ["outbox", "getAll", undefined],
        ["abort"],
      ]);
    }
  }
  const f = transactionHarness();
  const pending = f.store.settle(entry, { status: "synced", revision: 1 });
  f.requests[0].result = entry;
  f.requests[0].onsuccess();
  f.tx.error = new Error("queue read failed");
  f.tx.onerror();
  await assert.rejects(pending, /queue read failed/);
  assert.equal(f.calls.length, 3);
});

test("local state versions protect drained queues before reads or writes", async () => {
  const entry = {
    ...mutation(),
    status: "conflict",
    attempts: 0,
    nextAttemptAt: 0,
  };
  for (const change of [
    { payload: { ...payload, schemaVersion: 0 } },
    { payload: { ...payload, schemaVersion: 2 } },
    { status: "paused-by-newer-shell" },
  ]) {
    for (const operation of [
      (store) => store.entries(),
      (store) => store.enqueue(mutation()),
      (store) => store.replaceConflict(entry.mutationId, mutation(), entry),
      (store) => store.settle(entry, { status: "synced", revision: 1 }),
      (store) => store.settle(entry, { status: "blocked", httpStatus: 410 }),
    ]) {
      const states = [
        { resourceId: payload.id, payload, status: "synced", ...change },
      ];
      const before = structuredClone(states);
      const f = transactionHarness(states);
      await assert.rejects(operation(f.store));
      assert.equal(f.stateReads.length, 1);
      assert.deepEqual(f.calls, [["transaction", f.calls[0][1]], ["abort"]]);
      assert.deepEqual(states, before);
    }
  }
  for (const status of ["synced", "pending", "conflict", "blocked"]) {
    const f = transactionHarness([{ resourceId: payload.id, payload, status }]);
    const pending = f.store.entries();
    const queue =
      status === "synced"
        ? []
        : [{ ...mutation(), status, attempts: 0, nextAttemptAt: 0 }];
    f.requests[0].result = queue;
    f.requests[0].onsuccess();
    f.tx.oncomplete();
    assert.deepEqual(await pending, queue);
    assert.equal(f.stateReads.length, 1);
  }
});

test("orphaned unsynced state prevents sending and update consent without rewriting edits", async () => {
  for (const status of ["pending", "conflict", "blocked"]) {
    const states = [{ resourceId: payload.id, payload, status }];
    const before = structuredClone(states);
    for (const queue of [
      [],
      [{ ...mutation(), resourceId: crypto.randomUUID(), status }],
      [{ ...mutation(), status: status === "pending" ? "blocked" : "pending" }],
      [{ ...mutation(), status, payload: { ...payload, level: 51 } }],
    ]) {
      const entries = queue.map((entry) => ({
        ...entry,
        attempts: 0,
        nextAttemptAt: 0,
      }));
      const originalQueue = structuredClone(entries);
      for (const operation of [
        (store) => store.entries(),
        (store) => flush(store, assert.fail),
        (store) => {
          const session = new SyncSession({ notify: assert.fail });
          session.store = store;
          return session.publish();
        },
      ]) {
        const f = transactionHarness(states);
        const pending = operation(f.store);
        f.requests[0].result = entries;
        f.requests[0].onsuccess();
        await assert.rejects(pending, /transaction aborted/);
        assert.deepEqual(f.calls, [
          ["transaction", "readonly"],
          ["outbox", "getAll", undefined],
          ["abort"],
        ]);
        assert.deepEqual(states, before);
        assert.deepEqual(entries, originalQueue);
      }
    }
  }
});

test("state and queue payload comparison accepts reordered contracts and retains corrupt edits", async () => {
  for (const value of [payload, { invalid: true }]) {
    const reordered = Object.fromEntries(Object.entries(value).reverse());
    for (const status of ["pending", "conflict", "blocked"]) {
      const f = transactionHarness([
        { resourceId: payload.id, payload: value, status },
      ]);
      const entries = [
        {
          ...mutation(),
          payload: reordered,
          status,
          attempts: 0,
          nextAttemptAt: 0,
        },
      ];
      const pending = f.store.entries();
      f.requests[0].result = entries;
      f.requests[0].onsuccess();
      f.tx.oncomplete();
      assert.deepEqual(await pending, entries);
      assert.equal(f.calls.length, 2);
    }
  }
});

test("orphaned queue prevents sending and publication while preserving both stores", async () => {
  for (const status of ["pending", "conflict", "blocked"]) {
    const entries = [{ ...mutation(), status, attempts: 0, nextAttemptAt: 0 }];
    const otherId = crypto.randomUUID();
    for (const states of [
      [],
      [
        {
          resourceId: otherId,
          payload: { ...payload, id: otherId },
          status: "synced",
        },
      ],
      [{ resourceId: payload.id, payload, status: "synced" }],
      [{ resourceId: payload.id, payload: { ...payload, level: 51 }, status }],
    ]) {
      const before = structuredClone({ states, entries });
      for (const operation of [
        (store) => store.entries(),
        (store) => flush(store, assert.fail),
        (store) => {
          const session = new SyncSession({ notify: assert.fail });
          session.store = store;
          return session.publish();
        },
      ]) {
        const f = transactionHarness(states);
        const pending = operation(f.store);
        f.requests[0].result = entries;
        f.requests[0].onsuccess();
        await assert.rejects(pending, /transaction aborted/);
        assert.deepEqual({ states, entries }, before);
        assert.deepEqual(f.calls, [
          ["transaction", "readonly"],
          ["outbox", "getAll", undefined],
          ["abort"],
        ]);
      }
    }
  }
});

test("state read completes before queue access and its failure cannot become success", async () => {
  for (const fail of [false, true]) {
    const f = transactionHarness([], true);
    const pending = f.store.enqueue(mutation());
    assert.deepEqual(f.calls, [["transaction", "readwrite"]]);
    if (fail) {
      f.tx.error = new Error("state read failed");
      f.tx.onerror();
      await assert.rejects(pending, /state read failed/);
      assert.deepEqual(f.calls, [["transaction", "readwrite"]]);
    } else {
      f.stateReads[0].dispatch();
      assert.equal(f.calls[1][0], "outbox");
      f.requests[0].result = [];
      f.requests[0].onsuccess();
      f.tx.oncomplete();
      await pending;
    }
  }
});

test("synced acknowledgement revisions must agree before queue access or update consent", async () => {
  for (const revision of [undefined, null, -1, 0.5, "0", 1, NaN, Infinity]) {
    const states = [
      { resourceId: payload.id, payload, status: "synced", revision },
    ];
    const before = structuredClone(states);
    for (const operation of [
      (store) => store.entries(),
      (store) => store.enqueue(mutation()),
      (store) => store.settle(mutation(), { status: "synced", revision: 1 }),
      (store) => store.replaceConflict("old", mutation(), {}),
      (store) => {
        const session = new SyncSession({ notify: assert.fail });
        session.store = store;
        return session.publish();
      },
    ]) {
      const f = transactionHarness(states);
      await assert.rejects(operation(f.store));
      assert.deepEqual(f.calls, [["transaction", f.calls[0][1]], ["abort"]]);
      assert.deepEqual(states, before);
    }
  }
  for (const revision of [0, Number.MAX_SAFE_INTEGER]) {
    const states = [
      {
        resourceId: payload.id,
        payload: { ...payload, revision },
        status: "synced",
        revision,
      },
    ];
    const f = transactionHarness(states);
    const pending = f.store.entries();
    f.requests[0].result = [];
    f.requests[0].onsuccess();
    f.tx.oncomplete();
    assert.deepEqual(await pending, []);
  }
});

test("drained synced state requires a complete current payload and matching identity", async () => {
  const revealed = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: payload.id,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  };
  const missingVersion = structuredClone(payload);
  delete missingVersion.schemaVersion;
  for (const invalid of [
    null,
    undefined,
    {},
    missingVersion,
    { ...payload, level: 0 },
    { ...payload, revision: -1 },
    { ...payload, futureField: true },
    { ...payload, id: crypto.randomUUID() },
    { ...revealed, pokemonId: crypto.randomUUID() },
    { ...revealed, moves: null },
    revealed,
  ]) {
    const states = [
      { resourceId: payload.id, payload: invalid, status: "synced" },
    ];
    const before = structuredClone(states);
    for (const operation of [
      (store) => store.entries(),
      (store) => store.enqueue(mutation()),
      (store) => store.settle(mutation(), { status: "synced", revision: 1 }),
      (store) => store.replaceConflict("old", mutation(), {}),
      (store) => {
        const session = new SyncSession({ notify: assert.fail });
        session.store = store;
        return session.publish();
      },
    ]) {
      const f = transactionHarness(states);
      await assert.rejects(operation(f.store));
      assert.deepEqual(f.calls, [["transaction", f.calls[0][1]], ["abort"]]);
      assert.deepEqual(states, before);
    }
  }
  for (const valid of [payload]) {
    const f = transactionHarness([
      { resourceId: payload.id, payload: valid, status: "synced" },
    ]);
    const pending = f.store.entries();
    f.requests[0].result = [];
    f.requests[0].onsuccess();
    f.tx.oncomplete();
    assert.deepEqual(await pending, []);
  }
});

test("settlement snapshots the mutation and acknowledgement before waiting for local state", async () => {
  for (const status of ["synced", "conflict", "pending"]) {
    const entry = {
      ...mutation(),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    };
    const original = structuredClone(entry);
    const outcome =
      status === "synced"
        ? { status, revision: 1 }
        : { status, attempts: 1, nextAttemptAt: 1000 };
    const acknowledged = structuredClone(outcome);
    const f = transactionHarness([structuredClone(entry)], true);
    const pending = f.store.settle(entry, outcome);
    entry.mutationId = crypto.randomUUID();
    entry.payload.revision = 9;
    outcome.status = "blocked";
    outcome.revision = 99;
    f.stateReads[0].dispatch();
    assert.deepEqual(f.calls[1], ["outbox", "get", original.mutationId]);
    f.requests[0].result = structuredClone(original);
    f.requests[0].onsuccess();
    f.requests[1].result = [original];
    f.requests[1].onsuccess();
    assert.deepEqual(
      f.calls[3],
      status === "synced"
        ? ["outbox", "delete", original.mutationId]
        : ["outbox", "put", { ...original, ...acknowledged }],
    );
    assert.deepEqual(f.calls.at(-1)[2], {
      resourceId: original.resourceId,
      payload: { ...original.payload, revision: status === "synced" ? 1 : 0 },
      ...acknowledged,
    });
    f.tx.oncomplete();
    await pending;
  }
});

test("conflict comparison retains the reviewed snapshot while waiting behind another tab", async () => {
  const expected = {
    ...mutation(),
    status: "conflict",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const stored = structuredClone(expected);
  const f = transactionHarness([], true);
  const pending = f.store.replaceConflict(
    expected.mutationId,
    mutation(),
    expected,
  );
  // The caller changes its comparison to match a concurrent edit. That cannot
  // authorize overwriting a row which was never reviewed at call time.
  expected.payload.revision = 2;
  stored.payload.revision = 2;
  f.stateReads[0].dispatch();
  f.requests[0].result = stored;
  f.requests[0].onsuccess();
  await assert.rejects(pending, /transaction aborted/);
  assert.deepEqual(f.calls, [
    ["transaction", "readwrite"],
    ["outbox", "get", expected.mutationId],
    ["abort"],
  ]);
});

test("conflict replacement and settlement retain unrelated orphaned edits under the write lock", async () => {
  for (const operation of ["replace", "settle"]) {
    const entry = {
      ...mutation(),
      status: operation === "replace" ? "conflict" : "pending",
      attempts: 0,
      nextAttemptAt: 0,
    };
    for (const status of ["pending", "conflict", "blocked"]) {
      const other = {
        ...mutation(),
        resourceId: crypto.randomUUID(),
        status,
        attempts: 0,
        nextAttemptAt: 0,
      };
      other.payload.id = other.resourceId;
      for (const [states, queue] of [
        [[entry, other], [entry]],
        [[entry], [entry, other]],
        [
          [entry, { ...other, payload: { ...other.payload, level: 51 } }],
          [entry, other],
        ],
        [
          [entry, { ...other, status: "synced" }],
          [entry, other],
        ],
      ]) {
        const before = structuredClone({ states, queue });
        const f = transactionHarness(states);
        const pending =
          operation === "replace"
            ? f.store.replaceConflict(entry.mutationId, mutation(), entry)
            : f.store.settle(entry, { status: "synced", revision: 1 });
        f.requests[0].result = entry;
        f.requests[0].onsuccess();
        f.requests[1].result = queue;
        f.requests[1].onsuccess();
        if (!f.calls.some(([name]) => name === "abort")) f.tx.oncomplete();
        await assert.rejects(pending, /transaction aborted/);
        assert.deepEqual({ states, queue }, before);
        assert.equal(
          f.calls.some(([, method]) =>
            ["add", "put", "delete"].includes(method),
          ),
          false,
        );
      }
      // A matching unrelated resource is safe and remains untouched.
      const f = transactionHarness([entry, other]);
      const pending =
        operation === "replace"
          ? f.store.replaceConflict(entry.mutationId, mutation(), entry)
          : f.store.settle(entry, { status: "synced", revision: 1 });
      f.requests[0].result = entry;
      f.requests[0].onsuccess();
      f.requests[1].result = [entry, other];
      f.requests[1].onsuccess();
      f.tx.oncomplete();
      await pending;
      assert.equal(f.calls.at(-1)[2].resourceId, entry.resourceId);
    }
  }
});

test("local open creates unique resource outbox index and reports open failure", async () => {
  for (const owner of [null, "", "x".repeat(257)])
    assert.throws(() => openLocal(owner));
  const calls = [];
  const request = {
    result: {
      createObjectStore(name, options) {
        calls.push([name, options]);
        return { createIndex: (...args) => calls.push(args) };
      },
    },
  };
  const pending = openLocal("synthetic-owner", { open: () => request });
  request.onupgradeneeded();
  assert.deepEqual(calls, [
    ["state", { keyPath: "resourceId" }],
    ["outbox", { keyPath: "mutationId" }],
    ["resource", "resourceId", { unique: true }],
  ]);
  request.error = new Error("open denied");
  request.onerror();
  await assert.rejects(pending, /open denied/);
});
