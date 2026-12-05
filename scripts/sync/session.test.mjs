import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { SyncSession } from "../../packages/sync/src/session.mjs";

function temporaryEnvelope() {
  const battleId = crypto.randomUUID();
  return {
    schemaVersion: 1,
    battleId,
    ownerId: "alice",
    revision: 0,
    lastAcceptedEditAt: Date.now(),
    finishedAt: null,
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
}

test("retired create confirmation is frozen and cancelled across session operations", async () => {
  for (const action of ["success", "cancel", "hide", "openingCancel"]) {
    const f = fixture();
    await f.session.tick();
    let release;
    const result = { token: "terminal", reason: "expired" };
    f.session.openTemporary = async () => {
      if (action === "openingCancel")
        await new Promise((resolve) => {
          release = resolve;
        });
      return {
        prepareRetiredCreate: () =>
          action === "success" || action === "openingCancel"
            ? result
            : new Promise((resolve) => {
                release = () => resolve(result);
              }),
        cancelDiscard() {},
        close() {},
      };
    };
    const pending = f.session.prepareRetiredTemporaryCreate(
      crypto.randomUUID(),
    );
    if (action === "success") {
      const confirmation = await pending;
      assert.deepEqual(confirmation, result);
      assert.equal(Object.isFrozen(confirmation), true);
    } else {
      await new Promise(setImmediate);
      if (action === "hide") f.session.hide();
      else f.session.cancelTemporaryDiscard();
      release();
      await assert.rejects(pending);
    }
    assert.equal(f.session.editing, false);
  }
});

test("comparison cancellation during store opening prevents comparison and releases the lock", async () => {
  const f = fixture();
  f.session.cancelTemporaryComparison();
  await f.session.tick();
  let release;
  let cancelled = 0;
  f.session.openTemporary = () =>
    new Promise((resolve) => {
      release = () =>
        resolve({
          compareConflict() {
            assert.fail("cancelled opening must not compare");
          },
          cancelComparison() {
            cancelled++;
          },
          close() {},
        });
    });
  const pending = f.session.compareTemporaryConflict(crypto.randomUUID());
  await new Promise(setImmediate);
  f.session.cancelTemporaryComparison();
  release();
  await assert.rejects(pending, /cancelled/);
  f.session.cancelTemporaryComparison();
  assert.equal(cancelled, 1);
  assert.equal(f.session.editing, false);
});

test("comparison cancellation during comparison rejects its late result", async () => {
  const f = fixture();
  await f.session.tick();
  let release;
  let cancelled = 0;
  f.session.openTemporary = async () => ({
    compareConflict() {
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    cancelComparison() {
      cancelled++;
    },
    close() {},
  });
  const pending = f.session.compareTemporaryConflict(crypto.randomUUID());
  await new Promise(setImmediate);
  f.session.cancelTemporaryComparison();
  release({ token: "late" });
  await assert.rejects(pending, /cancelled/);
  assert.equal(cancelled, 1);
  assert.equal(f.session.editing, false);
});

test("discard cancellation during store opening cannot issue a late confirmation", async () => {
  const f = fixture();
  f.session.cancelTemporaryDiscard();
  await f.session.tick();
  let release;
  let cancelled = 0;
  f.session.openTemporary = () =>
    new Promise((resolve) => {
      release = () =>
        resolve({
          prepareDiscard() {
            assert.fail("cancelled opening must not prepare");
          },
          cancelDiscard() {
            cancelled++;
          },
          close() {},
        });
    });
  const preparation = f.session.prepareTemporaryDiscard(crypto.randomUUID());
  await new Promise(setImmediate);
  f.session.cancelTemporaryDiscard();
  release();
  await assert.rejects(preparation, /cancelled/);
  f.session.cancelTemporaryDiscard();
  assert.equal(cancelled, 1);
  assert.equal(f.session.editing, false);
});

test("temporary discard holds the update lock and does not trigger a network replay", async () => {
  const f = fixture();
  await f.session.tick();
  const id = crypto.randomUUID();
  let discarded = 0;
  f.session.request = () => assert.fail("discard must not refresh or replay");
  f.session.openTemporary = async () => ({
    async prepareDiscard(battleId) {
      assert.equal(battleId, id);
      assert.equal(f.session.editing, true);
      return "token";
    },
    async discardPending(battleId, token) {
      assert.equal(battleId, id);
      assert.equal(token, "token");
      assert.equal(f.session.editing, true);
      discarded++;
    },
    close() {},
  });
  assert.equal(await f.session.prepareTemporaryDiscard(id), "token");
  await f.session.discardTemporaryPending(id, "token");
  assert.equal(discarded, 1);
  assert.equal(f.session.editing, false);
  f.session.hide();
  await assert.rejects(f.session.prepareTemporaryDiscard(id), /session/);
  await assert.rejects(
    f.session.discardTemporaryPending(id, "token"),
    /session/,
  );
});

test("temporary comparison and resolution hold the session update lock and hide late results", async () => {
  const f = fixture();
  await f.session.tick();
  const baseline = temporaryEnvelope();
  const comparison = {
    token: crypto.randomUUID(),
    baseline,
    current: { ...baseline, revision: 1 },
    operation: "finish",
    payload: null,
  };
  let resolveCalls = 0;
  let adoptCalls = 0;
  f.session.openTemporary = async () => ({
    async compareConflict(id) {
      assert.equal(id, baseline.battleId);
      assert.equal(f.session.editing, true);
      return comparison;
    },
    async resolveConflict(id, token) {
      assert.equal(id, baseline.battleId);
      assert.equal(token, comparison.token);
      assert.equal(f.session.editing, true);
      resolveCalls++;
    },
    async adoptConflict(id, token) {
      assert.equal(id, baseline.battleId);
      assert.equal(token, comparison.token);
      assert.equal(f.session.editing, true);
      adoptCalls++;
    },
    close() {},
  });
  const displayed = await f.session.compareTemporaryConflict(baseline.battleId);
  assert.deepEqual(displayed, comparison);
  assert.equal(Object.isFrozen(displayed.current.payload), true);
  await f.session.resolveTemporaryConflict(baseline.battleId, displayed.token);
  assert.equal(resolveCalls, 1);
  await f.session.adoptTemporaryConflict(baseline.battleId, displayed.token);
  assert.equal(adoptCalls, 1);
  // Logout during the post-operation identity refresh cannot leak the result.
  f.session.request = async () => new Response(null, { status: 401 });
  await assert.rejects(
    f.session.compareTemporaryConflict(baseline.battleId),
    /session changed/,
  );
  await assert.rejects(
    f.session.resolveTemporaryConflict(baseline.battleId, displayed.token),
    /session/,
  );
});

test("temporary comparison cannot return after session revocation while the store waits", async () => {
  for (const operation of [
    "compare",
    "resolve",
    "adopt",
    "prepare-discard",
    "discard",
  ]) {
    const f = fixture();
    await f.session.tick();
    const value = temporaryEnvelope();
    let finish;
    const waiting = () =>
      new Promise((resolve) => {
        finish = resolve;
      });
    f.session.openTemporary = async () => ({
      compareConflict: waiting,
      resolveConflict: waiting,
      adoptConflict: waiting,
      prepareDiscard: waiting,
      discardPending: waiting,
      close() {},
    });
    const action =
      operation === "compare"
        ? f.session.compareTemporaryConflict(value.battleId)
        : operation === "resolve"
          ? f.session.resolveTemporaryConflict(value.battleId, "token")
          : operation === "adopt"
            ? f.session.adoptTemporaryConflict(value.battleId, "token")
            : operation === "prepare-discard"
              ? f.session.prepareTemporaryDiscard(value.battleId)
              : f.session.discardTemporaryPending(value.battleId, "token");
    await new Promise(setImmediate);
    f.session.hide();
    finish(null);
    await assert.rejects(action, /session changed/);
  }
});

test("temporary creation snapshots before opening and retry never enqueues again", async () => {
  const f = fixture();
  await f.session.tick();
  const value = temporaryEnvelope();
  let release;
  let queued = 0;
  let sends = 0;
  f.session.openTemporary = () =>
    new Promise((resolve) => {
      release = () =>
        resolve({
          enqueueCreate: async (id, payload) => {
            assert.equal(id, value.battleId);
            assert.deepEqual(payload.moves, []);
            queued++;
          },
          flush: async () => {
            if (++sends === 1) throw new Error("lost response");
          },
          close() {},
        });
    });
  const saving = f.session.saveTemporary(
    value.battleId,
    "create",
    value.payload,
  );
  value.payload.moves.push("tackle");
  assert.equal(f.session.editing, true);
  release();
  await assert.rejects(saving, /lost response/);
  await f.session.retryTemporary(value.battleId);
  assert.equal(queued, 1);
  assert.equal(sends, 2);
});

test("temporary writes lock updates, preserve input and retry without enqueue", async () => {
  let unsafe = 0;
  const f = fixture({ onUnsafe: () => unsafe++ });
  const value = temporaryEnvelope();
  await assert.rejects(
    f.session.saveTemporary(value.battleId, "finish", undefined, value),
    /session/,
  );
  await f.session.tick();
  let release;
  let queued = 0;
  let sends = 0;
  f.session.openTemporary = () =>
    new Promise((resolve) => {
      release = () =>
        resolve({
          enqueue: async (id, operation, payload, expected) => {
            assert.equal(id, value.battleId);
            assert.equal(operation, "edit");
            assert.deepEqual(payload.moves, []);
            assert.equal(expected.revision, 0);
            assert.deepEqual(expected.payload.moves, []);
            queued++;
          },
          flush: async () => {
            sends++;
            if (sends === 1) throw new Error("lost response");
          },
          close() {},
        });
    });
  const saving = f.session.saveTemporary(
    value.battleId,
    "edit",
    value.payload,
    value,
  );
  value.payload.moves.push("changed");
  value.revision++;
  assert.equal(f.session.editing, true);
  await assert.rejects(f.session.retryTemporary(value.battleId), /progress/);
  const before = unsafe;
  await f.session.tick();
  assert.equal(unsafe, before);
  release();
  await assert.rejects(saving, /lost response/);
  assert.equal(f.session.editing, false);
  await f.session.retryTemporary(value.battleId);
  assert.equal(queued, 1);
  assert.equal(sends, 2);
  assert.ok(unsafe > before);
});

test("temporary write stops after logout during persistence", async () => {
  const f = fixture();
  await f.session.tick();
  let release;
  let sends = 0;
  f.session.openTemporary = async () => ({
    enqueue: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    flush: async () => sends++,
    close() {},
  });
  const value = temporaryEnvelope();
  const saving = f.session.saveTemporary(
    value.battleId,
    "finish",
    undefined,
    value,
  );
  while (!release) await Promise.resolve();
  f.session.hide();
  release();
  await assert.rejects(saving, /session changed/);
  assert.equal(sends, 0);
  assert.equal(f.notifications.at(-1).status, "signed_out");
  assert.equal(f.session.editing, false);
});

test("temporary finish publishes pending only after durable acknowledgement", async () => {
  const f = fixture();
  await f.session.tick();
  const value = temporaryEnvelope();
  const battleId = value.battleId;
  let pending = 0;
  let unavailable = true;
  f.session.temporaryPending = async () => pending;
  f.session.openTemporary = async () => ({
    enqueue: async (id, operation, payload) => {
      assert.equal(id, battleId);
      assert.equal(operation, "finish");
      assert.equal(payload, undefined);
      pending++;
    },
    flush: async () => {
      if (unavailable) throw new Error("offline");
      pending = 0;
    },
    flushPending: async () => {},
    close() {},
  });
  await assert.rejects(
    f.session.saveTemporary(battleId, "finish", undefined, value),
    /offline/,
  );
  await f.session.tick();
  assert.equal(f.notifications.at(-1).pending, 1);
  unavailable = false;
  await f.session.retryTemporary(battleId);
  assert.equal(f.notifications.at(-1).pending, 0);
});

test("temporary session requires identity, shares opens and freezes returned snapshots", async () => {
  const f = fixture();
  const value = temporaryEnvelope();
  await assert.rejects(f.session.loadTemporary(value.battleId), /session/);
  await f.session.tick();
  let opens = 0;
  let closes = 0;
  f.session.openTemporary = async (owner) => {
    assert.equal(owner, "alice");
    opens++;
    return {
      refresh: async () => value,
      close: () => closes++,
    };
  };
  const results = await Promise.all([
    f.session.loadTemporary(value.battleId),
    f.session.loadTemporary(value.battleId),
  ]);
  assert.equal(opens, 1);
  assert.deepEqual(results[0], value);
  assert.throws(() => results[0].payload.moves.push("tackle"), TypeError);
  f.session.hide();
  assert.equal(closes, 1);
});

test("temporary session closes late opens and retries an open failure", async () => {
  const f = fixture();
  await f.session.tick();
  const value = temporaryEnvelope();
  f.session.openTemporary = async () => {
    throw new Error("blocked");
  };
  await assert.rejects(f.session.loadTemporary(value.battleId), /blocked/);
  let release;
  let closes = 0;
  f.session.openTemporary = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const pending = f.session.loadTemporary(value.battleId);
  f.session.hide();
  f.identity("bob");
  await f.session.tick();
  release({ close: () => closes++ });
  await assert.rejects(pending, /session changed/);
  assert.equal(closes, 1);
  assert.equal(f.session.owner, "bob");
  assert.equal(f.session.temporary, null);
});

test("temporary session rejects late refresh and invalid cache adapter responses", async () => {
  for (const change of [
    { ownerId: "bob" },
    { battleId: crypto.randomUUID() },
    { schemaVersion: 2 },
    { finishedAt: 1 },
    { deletedAt: Date.now(), payload: null },
  ]) {
    const f = fixture();
    await f.session.tick();
    const value = temporaryEnvelope();
    f.session.openTemporary = async () => ({
      refresh: async () => ({ ...value, ...change }),
      close() {},
    });
    await assert.rejects(f.session.loadTemporary(value.battleId));
  }
  const f = fixture();
  await f.session.tick();
  const value = temporaryEnvelope();
  let release;
  let started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  f.session.openTemporary = async () => ({
    refresh: () => {
      started();
      return new Promise((resolve) => {
        release = resolve;
      });
    },
    close() {},
  });
  const pending = f.session.loadTemporary(value.battleId);
  await waiting;
  f.session.hide();
  release(value);
  await assert.rejects(pending, /session changed/);
});

test("temporary session authorization failures revoke only their own generation", async () => {
  for (const late of [false, true]) {
    for (const status of [401, 403]) {
      const f = fixture();
      await f.session.tick();
      const value = temporaryEnvelope();
      let request;
      f.session.openTemporary = async (_, options) => {
        request = options.request;
        return {
          refresh: async () => {
            const response = await request("/api/temporary/test", {});
            if (!response.ok) throw new Error("authority unavailable");
            return value;
          },
          close() {},
        };
      };
      let release;
      let started;
      const waiting = new Promise((resolve) => {
        started = resolve;
      });
      f.session.request = async (_, options) => {
        assert.equal(options.signal, f.session.abort.signal);
        started();
        return new Promise((resolve) => {
          release = resolve;
        });
      };
      const pending = f.session.loadTemporary(value.battleId);
      await waiting;
      if (late) {
        f.session.hide();
        f.session.request = async () => Response.json({ id: "bob" });
        await f.session.tick();
      }
      release(new Response(null, { status }));
      await assert.rejects(pending);
      assert.equal(f.session.owner, late ? "bob" : null);
      await assert.rejects(
        request("/api/temporary/test", {}),
        /session changed/,
      );
    }
  }
});

test("late authorization failures cannot invalidate a later session generation", async () => {
  for (const status of [401, 403]) {
    for (const operation of ["load", "conflicts", "save", "retry", "flush"]) {
      const f = fixture();
      await f.session.tick();
      f.session.request = async () =>
        Response.json({ resourceId: payload.id, revision: 0, payload });
      let draft;
      let comparison;
      if (operation === "save") draft = await f.session.loadBuild(payload.id);
      if (["conflicts", "retry"].includes(operation)) {
        f.stores[0].items.push({ ...f.entry, status: "conflict" });
        if (operation === "retry") [comparison] = await f.session.conflicts();
      }
      if (operation === "flush") f.stores[0].items.push(f.entry);
      let release;
      let requested;
      const started = new Promise((resolve) => {
        requested = resolve;
      });
      f.session.request = async (url) => {
        if (url === "/api/me") return Response.json({ id: "alice" });
        requested();
        return new Promise((resolve) => {
          release = () => resolve(new Response(null, { status }));
        });
      };
      const pending =
        operation === "load"
          ? f.session.loadBuild(payload.id)
          : operation === "conflicts"
            ? f.session.conflicts()
            : operation === "save"
              ? f.session.saveBuild(draft, payload)
              : operation === "retry"
                ? f.session.retryConflict(comparison)
                : f.session.tick();
      await started;
      f.session.hide();
      const generation = f.session.generation;
      // Read operations allow a new identity check while the old request is
      // pending. Edit/flush operations remain locked until their finally runs.
      if (["load", "conflicts"].includes(operation)) {
        f.session.request = async () => Response.json({ id: "bob" });
        await f.session.tick();
        assert.equal(f.session.owner, "bob");
      }
      const before = structuredClone(f.notifications);
      release();
      if (operation === "flush") await pending;
      else await assert.rejects(pending, /session changed/);
      assert.equal(f.session.generation, generation);
      assert.deepEqual(f.notifications, before);
      assert.equal(f.stores[0].closed, true);
      assert.deepEqual(
        f.stores[0].items,
        ["conflicts", "retry"].includes(operation)
          ? [{ ...f.entry, status: "conflict" }]
          : operation === "flush"
            ? [f.entry]
            : [],
      );
      if (["load", "conflicts"].includes(operation)) {
        assert.equal(f.session.owner, "bob");
        assert.equal(f.stores[1].closed, false);
      }
    }
  }
});

test("incompatible persisted edits never publish an update-safe ready state", async () => {
  for (const change of [
    { schemaVersion: 2 },
    { payload: { ...payload, schemaVersion: 2 } },
    { payload: { ...payload, schemaVersion: 0 } },
    { status: "paused-by-newer-shell" },
  ]) {
    const f = fixture();
    await f.session.tick();
    const entry = { ...f.entry, ...change };
    f.stores[0].items.push(entry);
    const before = structuredClone(f.stores[0].items);
    f.notifications.length = 0;
    f.session.request = async (url) => {
      assert.equal(url, "/api/me");
      return Response.json({ id: "alice" });
    };
    f.stores[0].settle = async () => assert.fail("private edit rewritten");
    await f.session.tick();
    await f.session.tick();
    assert.deepEqual(f.notifications, [
      { status: "offline" },
      { status: "offline" },
    ]);
    assert.deepEqual(f.stores[0].items, before);
    assert.equal(f.stores[0].closed, false);
  }
});

test("legacy conflicts migrate only an explicitly reviewed replacement with a new key", async () => {
  const f = fixture();
  await f.session.tick();
  const legacy = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/domain/build-v0.json", import.meta.url),
    ),
  );
  const original = { ...f.entry, payload: legacy, status: "conflict" };
  f.stores[0].items.push(original);
  f.session.request = async (url) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease"))
      return Response.json({ token: crypto.randomUUID() });
    return Response.json({
      resourceId: payload.id,
      revision: 4,
      payload: { ...payload, revision: 4 },
    });
  };
  const [comparison] = await f.session.conflicts();
  assert.deepEqual(comparison.local, legacy);
  let replacement;
  f.stores[0].replaceConflict = async (id, mutation, expected) => {
    assert.equal(id, original.mutationId);
    assert.deepEqual(expected, original);
    replacement = mutation;
    f.stores[0].items = [];
  };
  await f.session.retryConflict(comparison);
  assert.notEqual(replacement.mutationId, original.mutationId);
  assert.equal(replacement.baseRevision, 4);
  assert.equal(replacement.payload.schemaVersion, 1);
  assert.equal(replacement.payload.revision, 4);
  assert.deepEqual(original.payload, legacy);
  await assert.rejects(
    f.session.retryConflict(comparison),
    /comparison required/,
  );
});

test("failed conflict commit retains renewed lease across refreshed comparisons", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push({ ...f.entry, status: "conflict" });
  let token = f.entry.leaseToken;
  let renewals = 0;
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease")) {
      assert.equal(JSON.parse(options.body).previousToken, token);
      token = crypto.randomUUID();
      renewals++;
      return Response.json({ token });
    }
    return Response.json({
      resourceId: payload.id,
      revision: 4,
      payload: { ...payload, revision: 4 },
    });
  };
  f.stores[0].replaceConflict = async () => {
    throw new Error("quota exceeded");
  };
  const [comparison] = await f.session.conflicts();
  await assert.rejects(f.session.retryConflict(comparison), /quota exceeded/);
  await assert.rejects(f.session.retryConflict(comparison), /quota exceeded/);
  const [refreshed] = await f.session.conflicts();
  let replacement;
  f.stores[0].replaceConflict = async (_id, mutation) => {
    replacement = mutation;
    f.stores[0].items = [];
  };
  await f.session.retryConflict(refreshed);
  assert.equal(renewals, 3);
  assert.equal(replacement.leaseToken, token);
  assert.equal(replacement.baseRevision, 4);
  assert.equal(replacement.payload.revision, 4);
  await assert.rejects(
    f.session.retryConflict(refreshed),
    /comparison required/,
  );
  f.session.hide();
  assert.equal(f.session.conflictLeases.size, 0);
});

test("conflict retry refuses changes made after the comparison without requesting a lease", async () => {
  for (const change of [
    { schemaVersion: 2 },
    { baseRevision: 1 },
    { leaseToken: crypto.randomUUID() },
    { payload: { revision: 1 } },
  ]) {
    const f = fixture();
    await f.session.tick();
    f.stores[0].items.push({ ...f.entry, status: "conflict" });
    f.session.request = async () =>
      Response.json({
        resourceId: payload.id,
        revision: 4,
        payload: { ...payload, revision: 4 },
      });
    const [comparison] = await f.session.conflicts();
    // Mutate the same object to prove the comparison holds an independent copy.
    Object.assign(f.stores[0].items[0], change);
    const before = structuredClone(f.stores[0].items);
    f.session.request = async () => assert.fail("stale comparison sent");
    f.stores[0].replaceConflict = async () => assert.fail("stale edit written");
    await assert.rejects(
      f.session.retryConflict(comparison),
      /conflict changed/,
    );
    assert.deepEqual(f.stores[0].items, before);
  }
});

test("conflict comparisons capture all local rows before awaiting server responses", async () => {
  for (const phase of ["request", "body"]) {
    const f = fixture();
    await f.session.tick();
    const rows = [0, 1].map(() => ({
      ...structuredClone(f.entry),
      mutationId: crypto.randomUUID(),
      status: "conflict",
    }));
    f.stores[0].items.push(...rows);
    const originals = structuredClone(rows);
    let reads = 0;
    const change = () => {
      for (const row of rows) {
        row.payload.revision = 9;
        row.baseRevision = 9;
        row.leaseToken = crypto.randomUUID();
      }
    };
    f.session.request = async () => {
      reads++;
      if (reads === 1 && phase === "request") change();
      return {
        ok: true,
        status: 200,
        async json() {
          if (reads === 1 && phase === "body") change();
          return {
            resourceId: payload.id,
            revision: 4,
            payload: { ...payload, revision: 4 },
          };
        },
      };
    };
    const comparisons = await f.session.conflicts();
    assert.equal(reads, 2);
    assert.equal(comparisons.length, 2);
    f.session.request = async () => assert.fail("stale comparison sent");
    f.stores[0].replaceConflict = async () => assert.fail("stale edit written");
    for (const [index, comparison] of comparisons.entries()) {
      assert.deepEqual(comparison.local, originals[index].payload);
      await assert.rejects(
        f.session.retryConflict(comparison),
        /conflict changed/,
      );
    }
    assert.equal(rows[0].payload.revision, 9);
    assert.equal(rows[1].payload.revision, 9);
  }
});

test("conflict retry passes the immutable reviewed entry across lease acquisition", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push({ ...f.entry, status: "conflict" });
  f.session.request = async (url) => {
    if (url.endsWith("/lease")) {
      f.stores[0].items[0].payload = { ...payload, revision: 9 };
      return Response.json({ token: crypto.randomUUID() });
    }
    return Response.json({
      resourceId: payload.id,
      revision: 4,
      payload: { ...payload, revision: 4 },
    });
  };
  const [comparison] = await f.session.conflicts();
  f.stores[0].replaceConflict = async (id, replacement, expected) => {
    assert.equal(id, f.entry.mutationId);
    assert.deepEqual(expected.payload, payload);
    assert.equal(Object.isFrozen(expected.payload), true);
    assert.deepEqual(replacement.payload, { ...payload, revision: 4 });
    throw new Error("transaction aborted");
  };
  await assert.rejects(
    f.session.retryConflict(comparison),
    /transaction aborted/,
  );
  assert.equal(f.stores[0].items[0].payload.revision, 9);
});

test("lease waits cannot retarget a conflict replacement or its retained retry token", async () => {
  for (const phase of ["request", "body"]) {
    const f = fixture();
    await f.session.tick();
    const row = { ...structuredClone(f.entry), status: "conflict" };
    f.stores[0].items.push(row);
    const original = structuredClone(row);
    f.session.request = async () =>
      Response.json({
        resourceId: payload.id,
        revision: 4,
        payload: { ...payload, revision: 4 },
      });
    const [comparison] = await f.session.conflicts();
    let token = original.leaseToken;
    let renewals = 0;
    const change = () => {
      row.mutationId = crypto.randomUUID();
      row.resourceId = crypto.randomUUID();
      row.leaseToken = crypto.randomUUID();
      row.payload.revision = 9;
    };
    f.session.request = async (url, options) => {
      assert.equal(url, `/api/resources/${original.resourceId}/lease`);
      assert.equal(JSON.parse(options.body).previousToken, token);
      token = crypto.randomUUID();
      renewals++;
      if (renewals === 1 && phase === "request") change();
      return {
        status: 200,
        ok: true,
        async json() {
          if (renewals === 1 && phase === "body") change();
          return { token };
        },
      };
    };
    let writes = 0;
    f.stores[0].replaceConflict = async (id, mutation, expected) => {
      writes++;
      assert.equal(id, original.mutationId);
      assert.equal(mutation.resourceId, original.resourceId);
      assert.equal(mutation.leaseToken, token);
      assert.deepEqual(mutation.payload, { ...payload, revision: 4 });
      assert.deepEqual(expected, original);
      throw new Error("transaction aborted");
    };
    await assert.rejects(
      f.session.retryConflict(comparison),
      /transaction aborted/,
    );
    assert.equal(row.payload.revision, 9);
    assert.equal(f.session.conflictLeases.get(original.mutationId), token);
    assert.equal(f.session.conflictLeases.has(row.mutationId), false);
    const changed = structuredClone(row);
    await assert.rejects(
      f.session.retryConflict(comparison),
      /conflict changed/,
    );
    assert.deepEqual(row, changed);
    assert.equal(renewals, 1);
    // If the original edit is still present on retry, its renewed capability
    // remains usable after the failed local commit, without stealing a lease.
    Object.assign(row, structuredClone(original));
    await assert.rejects(
      f.session.retryConflict(comparison),
      /transaction aborted/,
    );
    assert.equal(renewals, 2);
    assert.equal(writes, 2);
    f.session.hide();
    assert.equal(f.session.conflictLeases.size, 0);
  }
});

const payload = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
  ),
);
test("reopened temporary requests prevent zero-pending publication and read failures fail closed", async () => {
  const f = fixture();
  f.session.openTemporary = async () => ({
    flushPending: async () => {},
    close() {},
  });
  let pending = 2;
  f.session.temporaryPending = async (owner) => {
    assert.equal(owner, "alice");
    return pending;
  };
  await f.session.tick();
  assert.equal(f.notifications.at(-1).pending, 2);
  f.stores[0].items.push({ ...f.entry, status: "blocked" });
  pending = 0;
  await f.session.tick();
  assert.equal(f.notifications.at(-1).pending, 0);
  assert.equal(f.notifications.at(-1).blocked, 1);
  for (const value of [-1, NaN, 0.5, Number.MAX_SAFE_INTEGER + 1]) {
    f.session.temporaryPending = async () => value;
    await f.session.tick();
    assert.equal(f.notifications.at(-1).status, "offline");
  }
  f.session.temporaryPending = async () => {
    throw new Error("IDB blocked");
  };
  await f.session.tick();
  assert.equal(f.notifications.at(-1).status, "offline");
});

test("reconnect replays temporary outbox before publishing and excludes concurrent edits", async () => {
  const f = fixture();
  let pending = 1;
  let release;
  let passes = 0;
  f.session.temporaryPending = async () => pending;
  f.session.openTemporary = async (owner) => {
    assert.equal(owner, "alice");
    return {
      flushPending: async () => {
        passes++;
        await new Promise((resolve) => {
          release = resolve;
        });
        pending = 0;
      },
      close() {},
    };
  };
  const tick = f.session.tick();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  assert.equal(f.notifications.length, 0);
  await f.session.tick();
  await assert.rejects(
    f.session.retryTemporary(crypto.randomUUID()),
    /progress/,
  );
  release();
  await tick;
  assert.equal(passes, 1);
  assert.equal(f.notifications.at(-1).pending, 0);
  await f.session.tick();
  assert.equal(passes, 1);
});

test("restarted zero-pending sessions retire caches without opening an editing connection", async () => {
  const f = fixture();
  let closes = 0;
  let passes = 0;
  f.session.openTemporary = () => assert.fail("must not open editing store");
  f.session.openTemporaryMaintenance = async (owner, { request }) => {
    assert.equal(owner, "alice");
    return {
      retireCached: async () => {
        passes++;
        await request("/api/temporary/retirement", { cache: "no-store" });
      },
      flushPending: () => assert.fail("must not replay concurrent outbox"),
      close: () => closes++,
    };
  };
  await f.session.tick();
  await f.session.tick();
  assert.equal(passes, 2);
  assert.equal(closes, 2);
  assert.equal(f.session.temporary, null);
  assert.equal(f.notifications.at(-1).status, "ready");
});

test("restarted cache maintenance closes on failure and retries failed opens", async () => {
  const f = fixture();
  let opens = 0;
  let closes = 0;
  f.session.openTemporaryMaintenance = async () => {
    if (++opens === 1) throw new Error("blocked");
    return {
      retireCached: async () => {
        if (opens === 2) throw new Error("transaction failed");
      },
      close: () => closes++,
    };
  };
  for (const status of ["offline", "offline", "ready"]) {
    await f.session.tick();
    assert.equal(f.notifications.at(-1).status, status);
  }
  assert.equal(closes, 2);
});

test("unverified identities never open cache maintenance connections", async () => {
  for (const status of [401, 403, 500]) {
    const f = fixture();
    f.session.openTemporaryMaintenance = () =>
      assert.fail("unverified identity must not open private storage");
    f.session.request = async () => new Response(null, { status });
    await f.session.tick();
    assert.equal(
      f.notifications.at(-1).status,
      status === 500 ? "offline" : "signed_out",
    );
  }
});

test("restarted maintenance rejects late opens and requests across logout", async () => {
  for (const phase of ["open", "beforeRequest", "response", "unauthorized"]) {
    const f = fixture();
    let release;
    let closes = 0;
    let passes = 0;
    let rejected = false;
    const wait = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const originalRequest = f.session.request;
    f.session.request = async (path, options) => {
      if (path === "/api/me") return originalRequest(path, options);
      assert.equal(options.signal.aborted, false);
      if (phase === "response") await wait();
      return new Response(null, {
        status: phase === "unauthorized" ? 401 : 200,
      });
    };
    f.session.openTemporaryMaintenance = async (_, { request }) => {
      if (phase === "open") await wait();
      return {
        retireCached: async () => {
          passes++;
          if (phase === "beforeRequest") await wait();
          try {
            await request("/api/temporary/retirement", {});
          } catch {
            rejected = true;
          }
        },
        close: () => closes++,
      };
    };
    const tick = f.session.tick();
    if (phase !== "unauthorized") {
      while (!release) await new Promise(setImmediate);
      await f.session.tick(); // maintenance remains serialized
      f.session.hide();
      release();
    }
    await tick;
    assert.equal(closes, 1);
    assert.equal(passes, phase === "open" ? 0 : 1);
    assert.equal(rejected, ["beforeRequest", "response"].includes(phase));
    assert.equal(f.notifications.at(-1).status, "signed_out");
  }
});

test("zero-pending ticks retire opened caches and discard late logout publication", async () => {
  const f = fixture();
  await f.session.tick();
  let release;
  let passes = 0;
  let closes = 0;
  f.session.temporary = {
    retireCached: async () => {
      passes++;
      await new Promise((resolve) => {
        release = resolve;
      });
    },
    flushPending: () => assert.fail("must not replay"),
    close: () => closes++,
  };
  const tick = f.session.tick();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  await f.session.tick();
  assert.equal(passes, 1);
  f.session.hide();
  release();
  await tick;
  assert.equal(closes, 1);
  assert.equal(f.notifications.at(-1).status, "signed_out");
});

test("zero-pending cache maintenance recurs and recovers after failure", async () => {
  const f = fixture();
  await f.session.tick();
  let passes = 0;
  f.session.temporary = {
    retireCached: async () => {
      if (++passes === 1) throw new Error("storage unavailable");
    },
    flushPending: () => assert.fail("must not replay"),
    close() {},
  };
  await f.session.tick();
  assert.equal(f.notifications.at(-1).status, "offline");
  await f.session.tick();
  assert.equal(f.notifications.at(-1).status, "ready");
  await f.session.tick();
  assert.equal(passes, 3);
  assert.equal(f.notifications.at(-1).pending, 0);
});

test("automatic replay retries a failed database open without publishing ready", async () => {
  const f = fixture();
  let pending = 1;
  let opens = 0;
  let passes = 0;
  f.session.temporaryPending = async () => pending;
  f.session.openTemporary = async (owner) => {
    assert.equal(owner, "alice");
    opens++;
    if (opens === 1) throw new Error("database unavailable");
    return {
      flushPending: async () => {
        passes++;
        pending = 0;
      },
      close() {},
    };
  };
  await f.session.tick();
  assert.equal(f.notifications.at(-1).status, "offline");
  assert.equal(pending, 1);
  assert.equal(passes, 0);
  assert.equal(f.session.busy, false);
  await f.session.tick();
  assert.equal(opens, 2);
  assert.equal(passes, 1);
  assert.equal(f.notifications.at(-1).status, "ready");
  assert.equal(f.notifications.at(-1).pending, 0);
});

test("logout during automatic database open closes the late store without replay", async () => {
  const f = fixture();
  let release;
  let closes = 0;
  let passes = 0;
  f.session.temporaryPending = async () => 1;
  f.session.openTemporary = () =>
    new Promise((resolve) => {
      release = () =>
        resolve({
          flushPending: async () => passes++,
          close: () => closes++,
        });
    });
  const tick = f.session.tick();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  f.session.hide();
  release();
  await tick;
  assert.equal(closes, 1);
  assert.equal(passes, 0);
  assert.equal(f.session.temporary, null);
  assert.equal(f.session.temporaryOpening, null);
  assert.equal(f.session.busy, false);
  assert.equal(f.notifications.at(-1).status, "signed_out");
});

test("logout during automatic temporary replay cannot publish ready", async () => {
  const f = fixture();
  let release;
  let closes = 0;
  f.session.temporaryPending = async () => 1;
  f.session.openTemporary = async () => ({
    flushPending: () =>
      new Promise((resolve) => {
        release = resolve;
      }),
    close: () => closes++,
  });
  const tick = f.session.tick();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  f.session.hide();
  release();
  await tick;
  assert.equal(closes, 1);
  assert.equal(f.notifications.at(-1).status, "signed_out");
});

test("logout while counting temporary requests prevents automatic store open", async () => {
  const f = fixture();
  let release;
  let opens = 0;
  f.session.temporaryPending = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  f.session.openTemporary = async () => {
    opens++;
    throw new Error("must not open");
  };
  const tick = f.session.tick();
  while (!release) await new Promise((resolve) => setImmediate(resolve));
  f.session.hide();
  release(1);
  await tick;
  assert.equal(opens, 0);
  assert.equal(f.notifications.at(-1).status, "signed_out");
});

test("late temporary counts cannot publish ready after the owner changes", async () => {
  const f = fixture();
  await f.session.tick();
  let release;
  f.session.temporaryPending = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const publication = f.session.publish();
  await new Promise((resolve) => setImmediate(resolve));
  f.session.hide();
  release(0);
  await publication;
  assert.equal(f.notifications.at(-1).status, "signed_out");
});

function fixture({ onUnsafe } = {}) {
  const notifications = [];
  const opened = [];
  const stores = [];
  let owner = "alice";
  let status = 200;
  let sends = 0;
  const session = new SyncSession({
    onUnsafe,
    openTemporaryMaintenance: async () => ({
      retireCached: async () => {},
      close() {},
    }),
    temporaryPending: async () => 0,
    notify: (s) => notifications.push(s),
    open: async (id) => {
      opened.push(id);
      const store = {
        closed: false,
        items: [],
        entries: async () => store.items,
        enqueue: async (m) => store.items.push(m),
        settle: async (_, outcome) => {
          assert.equal(store.closed, false);
          store.items =
            outcome.status === "synced"
              ? []
              : [{ ...store.items[0], ...outcome }];
        },
        close: () => {
          store.closed = true;
        },
      };
      stores.push(store);
      return store;
    },
    request: async (url) => {
      if (url === "/api/me")
        return status === 200
          ? Response.json({ id: owner })
          : new Response(null, { status });
      sends++;
      return Response.json({ resourceId: payload.id, revision: 1 });
    },
  });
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
  return {
    session,
    notifications,
    opened,
    stores,
    entry,
    identity: (value) => {
      owner = value;
    },
    access: (value) => {
      status = value;
    },
    sends: () => sends,
  };
}
test("identity checks revoke update permission before waiting and retain it on failure", async () => {
  let safe = false;
  const f = fixture({
    onUnsafe: () => {
      safe = false;
    },
  });
  await f.session.tick();
  safe = true;
  let reject;
  f.session.request = () => {
    assert.equal(safe, false);
    return new Promise((_, fail) => {
      reject = fail;
    });
  };
  const pending = f.session.tick();
  assert.equal(safe, false);
  await f.session.tick(); // A timer cannot publish ready during this request.
  assert.equal(f.session.busy, true);
  reject(new Error("offline"));
  await pending;
  assert.equal(safe, false);
  assert.equal(f.notifications.at(-1).status, "offline");
  assert.equal(f.session.busy, false);
});

test("pending enqueue revokes update permission and excludes concurrent flush and edits", async () => {
  for (const fail of [false, true]) {
    let safe = true;
    const f = fixture({
      onUnsafe: () => {
        safe = false;
      },
    });
    await f.session.tick();
    safe = true;
    let complete;
    f.stores[0].enqueue = () => {
      assert.equal(safe, false);
      return new Promise((resolve, reject) => {
        complete = () =>
          fail ? reject(new Error("commit failed")) : resolve();
      });
    };
    const before = f.notifications.length;
    const pending = f.session.enqueue(f.entry);
    assert.equal(safe, false);
    await f.session.tick();
    await assert.rejects(f.session.enqueue(f.entry), /edit in progress/);
    assert.equal(f.notifications.length, before);
    complete();
    if (fail) {
      await assert.rejects(pending, /commit failed/);
      assert.equal(f.notifications.length, before);
    } else await pending;
    assert.equal(f.session.editing, false);
    assert.equal(safe, false);
  }
});

test("lease acquisition revokes update permission before the server can respond", async () => {
  let safe = true;
  const f = fixture({
    onUnsafe: () => {
      safe = false;
    },
  });
  await f.session.tick();
  f.session.request = async () =>
    Response.json({
      resourceId: payload.id,
      revision: payload.revision,
      payload,
    });
  const draft = await f.session.loadBuild(payload.id);
  safe = true;
  f.session.request = async () => {
    assert.equal(safe, false);
    return new Response(null, { status: 409 });
  };
  await assert.rejects(
    f.session.saveBuild(draft, payload),
    /lease unavailable/,
  );
  assert.equal(safe, false);
  assert.equal(f.session.editing, false);
  assert.deepEqual(f.stores[0].items, []);
});

test("reconnection verifies server owner then drains exact persisted mutation", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push(f.entry);
  f.session.request = async (url, options) => {
    assert.equal(options.cache, "no-store");
    if (url === "/api/me") return Response.json({ id: "alice" });
    assert.equal(JSON.parse(options.body).mutationId, f.entry.mutationId);
    return Response.json({ resourceId: payload.id, revision: 1 });
  };
  await f.session.tick();
  assert.equal(f.notifications.at(-1).pending, 0);
  assert.equal(f.stores[0].items.length, 0);
});

test("build editor uses verified revision and lease, rejects changed identity and reused draft", async () => {
  const f = fixture();
  await f.session.tick();
  const token = crypto.randomUUID();
  f.session.request = async (url) => {
    if (url.endsWith("/lease")) return Response.json({ token });
    return Response.json({
      resourceId: payload.id,
      revision: payload.revision,
      payload,
    });
  };
  const draft = await f.session.loadBuild(payload.id);
  assert.throws(() => {
    draft.payload.revision = 999;
  }, TypeError);
  assert.notEqual(draft.payload, payload);
  await assert.rejects(
    f.session.saveBuild(draft, { ...payload, id: crypto.randomUUID() }),
  );
  let saved;
  f.stores[0].enqueue = async (mutation) => {
    saved = mutation;
  };
  await f.session.saveBuild(draft, { ...payload, level: 51 });
  assert.equal(saved.baseRevision, payload.revision);
  assert.equal(saved.leaseToken, token);
  assert.equal(saved.payload.level, 51);
  await assert.rejects(f.session.saveBuild(draft, payload));
});

test("durable build save succeeds when state publication fails and never enqueues twice", async () => {
  const f = fixture();
  await f.session.tick();
  const token = crypto.randomUUID();
  f.session.request = async (url) =>
    url.endsWith("/lease")
      ? Response.json({ token })
      : Response.json({
          resourceId: payload.id,
          revision: payload.revision,
          payload,
        });
  const draft = await f.session.loadBuild(payload.id);
  let writes = 0;
  f.stores[0].enqueue = async () => {
    writes++;
  };
  f.session.temporaryPending = async () => {
    throw new Error("IDB unavailable");
  };
  await f.session.saveBuild(draft, payload);
  assert.equal(writes, 1);
  f.session.temporaryPending = async () => 0;
  await f.session.publish();
  await assert.rejects(
    f.session.saveBuild(draft, payload),
    /verified build required/,
  );
  assert.equal(writes, 1);
});

test("build editor preserves draft on lease denial and cannot enqueue after logout", async () => {
  const f = fixture();
  await f.session.tick();
  f.session.request = async () =>
    Response.json({
      resourceId: payload.id,
      revision: payload.revision,
      payload,
    });
  const draft = await f.session.loadBuild(payload.id);
  f.session.request = async () => new Response(null, { status: 409 });
  await assert.rejects(
    f.session.saveBuild(draft, payload),
    /lease unavailable/,
  );
  assert.equal(f.stores[0].items.length, 0);
  f.session.request = async () => {
    f.session.hide();
    return Response.json({ token: crypto.randomUUID() });
  };
  await assert.rejects(f.session.saveBuild(draft, payload), /session changed/);
  assert.equal(f.stores[0].items.length, 0);
});
test("overlapping saves and conflict retry cannot rotate an in-flight edit lease", async () => {
  const f = fixture();
  await f.session.tick();
  f.session.request = async () =>
    Response.json({ resourceId: payload.id, revision: 0, payload });
  const draft = await f.session.loadBuild(payload.id);
  let release;
  const lease = new Promise((resolve) => {
    release = resolve;
  });
  let leases = 0;
  let identities = 0;
  f.session.request = async (url) => {
    if (url.endsWith("/lease")) {
      leases++;
      return lease;
    }
    identities++;
    return Response.json({ id: "alice" });
  };
  let saved = 0;
  f.stores[0].enqueue = async () => saved++;
  const first = f.session.saveBuild(draft, payload);
  await assert.rejects(f.session.saveBuild(draft, payload), /edit in progress/);
  await assert.rejects(f.session.retryConflict({}), /edit in progress/);
  await f.session.tick();
  assert.equal(leases, 1);
  assert.equal(identities, 0);
  assert.equal(saved, 0);
  release(Response.json({ token: crypto.randomUUID() }));
  await first;
  assert.equal(saved, 1);
  assert.equal(identities, 1);
});

test("failed local persistence releases edit lock and keeps the verified draft retryable", async () => {
  const f = fixture();
  await f.session.tick();
  f.session.request = async () =>
    Response.json({ resourceId: payload.id, revision: 0, payload });
  const draft = await f.session.loadBuild(payload.id);
  let currentToken = null;
  const tokens = [];
  f.session.request = async (url, options) => {
    if (!url.endsWith("/lease")) return Response.json({ id: "alice" });
    // Match the product's unexpired lease rule: null cannot acquire a lease
    // that is already held, and each renewal invalidates the previous token.
    const { previousToken } = JSON.parse(options.body);
    if (previousToken !== currentToken)
      return new Response(null, { status: 409 });
    currentToken = crypto.randomUUID();
    tokens.push(currentToken);
    return Response.json({ token: currentToken });
  };
  f.stores[0].enqueue = async () => {
    throw new Error("quota exceeded");
  };
  await assert.rejects(f.session.saveBuild(draft, payload), /quota exceeded/);
  await assert.rejects(f.session.saveBuild(draft, payload), /quota exceeded/);
  let saved = 0;
  f.stores[0].enqueue = async (mutation) => {
    assert.equal(mutation.leaseToken, currentToken);
    assert.equal(mutation.baseRevision, draft.revision);
    saved++;
  };
  await f.session.saveBuild(draft, payload);
  assert.equal(saved, 1);
  assert.equal(new Set(tokens).size, 3);
  await assert.rejects(f.session.saveBuild(draft, payload));
});

test("draft lease capability is private, validated and cleared by logout", async () => {
  const f = fixture();
  await f.session.tick();
  f.session.request = async () =>
    Response.json({ resourceId: payload.id, revision: 0, payload });
  const draft = await f.session.loadBuild(payload.id);
  f.session.request = async () => Response.json({ token: "invalid" });
  await assert.rejects(f.session.saveBuild(draft, payload));
  assert.equal(f.stores[0].items.length, 0);
  const token = crypto.randomUUID();
  f.session.request = async (_url, options) => {
    assert.equal(JSON.parse(options.body).previousToken, null);
    return Response.json({ token });
  };
  f.stores[0].enqueue = async () => {
    throw new Error("quota exceeded");
  };
  await assert.rejects(f.session.saveBuild(draft, payload), /quota exceeded/);
  assert.deepEqual(Object.keys(draft).sort(), [
    "payload",
    "resourceId",
    "revision",
  ]);
  f.session.hide();
  f.session.request = async () => Response.json({ id: "alice" });
  await f.session.tick();
  f.session.request = async () =>
    assert.fail("old draft must not renew a lease");
  await assert.rejects(f.session.saveBuild(draft, payload), /verified build/);
  assert.equal(f.stores[1].items.length, 0);
});

test("logout during local commit cannot reopen the session after edit completion", async () => {
  const f = fixture();
  await f.session.tick();
  f.session.request = async () =>
    Response.json({ resourceId: payload.id, revision: 0, payload });
  const draft = await f.session.loadBuild(payload.id);
  f.session.request = async (url) => {
    assert.ok(url.endsWith("/lease"), "must not recheck identity after logout");
    return Response.json({ token: crypto.randomUUID() });
  };
  f.stores[0].enqueue = async () => f.session.hide();
  await f.session.saveBuild(draft, payload);
  assert.equal(f.session.owner, null);
  assert.equal(f.session.store, null);
  assert.equal(f.notifications.at(-1).status, "signed_out");
  assert.equal(f.opened.length, 1);
});
test("owner switch hides private state before opening another database", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push(f.entry);
  f.identity("bob");
  await f.session.tick();
  assert.equal(f.stores[0].closed, true);
  assert.equal(f.stores[0].items.length, 1);
  assert.equal(f.notifications.at(-1).status, "signed_out");
  assert.equal(f.sends(), 0);
  await f.session.tick();
  assert.deepEqual(f.opened, ["alice", "bob"]);
  assert.equal(f.notifications.at(-1).pending, 0);
});
test("suspended or expired session stops sending and seals local edits", async () => {
  for (const status of [401, 403]) {
    const f = fixture();
    await f.session.tick();
    f.stores[0].items.push(f.entry);
    f.access(status);
    await f.session.tick();
    assert.equal(f.stores[0].closed, true);
    assert.equal(f.sends(), 0);
    assert.equal(f.notifications.at(-1).status, "signed_out");
  }
});
test("logout during response ignores late acknowledgement without modifying closed store", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push(f.entry);
  f.session.request = async (url) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    f.session.hide();
    return Response.json({ resourceId: payload.id, revision: 1 });
  };
  await f.session.tick();
  assert.equal(f.stores[0].items.length, 1);
  assert.equal(f.notifications.at(-1).status, "signed_out");
});
test("conflict is visible and not silently retried", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push(f.entry);
  let attempts = 0;
  f.session.request = async (url) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    attempts++;
    return new Response(null, { status: 409 });
  };
  await f.session.tick();
  await f.session.tick();
  assert.equal(attempts, 1);
  assert.equal(f.notifications.at(-1).conflicts, 1);
  assert.deepEqual(f.stores[0].items[0].payload, payload);
});

test("explicit conflict retry uses reviewed revision, fresh ID and renewed lease", async () => {
  const f = fixture();
  await f.session.tick();
  f.stores[0].items.push({ ...f.entry, status: "conflict" });
  const token = crypto.randomUUID();
  let replacement;
  f.stores[0].replaceConflict = async (id, mutation) => {
    assert.equal(id, f.entry.mutationId);
    replacement = mutation;
    f.stores[0].items = [];
  };
  f.session.request = async (url, options) => {
    if (url.endsWith("/lease")) {
      assert.equal(JSON.parse(options.body).previousToken, f.entry.leaseToken);
      return Response.json({ token });
    }
    if (url === "/api/me") return Response.json({ id: "alice" });
    return Response.json({
      resourceId: payload.id,
      revision: 4,
      payload: { ...payload, revision: 4 },
    });
  };
  const [comparison] = await f.session.conflicts();
  assert.deepEqual(comparison.local, payload);
  assert.notEqual(comparison.local, f.stores[0].items[0].payload);
  for (const mutate of [
    () => {
      comparison.server.revision = 999;
    },
    () => {
      comparison.server.payload.revision = 999;
    },
    () => {
      comparison.local.level = 99;
    },
    () => {
      comparison.mutationId = crypto.randomUUID();
    },
  ])
    assert.throws(mutate, TypeError);
  await f.session.retryConflict(comparison);
  assert.equal(replacement.baseRevision, 4);
  assert.equal(replacement.payload.revision, 4);
  assert.equal(replacement.leaseToken, token);
  assert.notEqual(replacement.mutationId, f.entry.mutationId);
  assert.equal(replacement.payload.speciesId, payload.speciesId);
});

test("conflict comparison rejects invalid identity and logout; lease denial preserves local data", async () => {
  for (const failure of ["identity", "logout", "lease"]) {
    const f = fixture();
    await f.session.tick();
    f.stores[0].items.push({ ...f.entry, status: "conflict" });
    f.session.request = async (url) => {
      if (url.endsWith("/lease")) return new Response(null, { status: 409 });
      if (failure === "logout") f.session.hide();
      return Response.json({
        resourceId: failure === "identity" ? crypto.randomUUID() : payload.id,
        revision: 4,
        payload: { ...payload, revision: 4 },
      });
    };
    if (failure === "lease") {
      const [comparison] = await f.session.conflicts();
      await assert.rejects(
        f.session.retryConflict(comparison),
        /lease unavailable/,
      );
    } else await assert.rejects(f.session.conflicts());
    assert.deepEqual(f.stores[0].items[0].payload, payload);
    assert.equal(f.stores[0].items[0].status, "conflict");
  }
});

test("logout while loading conflict entries prevents subsequent private requests", async () => {
  const f = fixture();
  await f.session.tick();
  let finish;
  f.stores[0].entries = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  f.session.request = async () => assert.fail("request after logout");
  const comparison = f.session.conflicts();
  f.session.hide();
  finish([{ ...f.entry, status: "conflict" }]);
  await assert.rejects(comparison, /session changed/);
  assert.equal(f.stores[0].closed, true);
  assert.equal(f.session.owner, null);
});

test("temporary save waits for periodic sync and keeps its input snapshot", async () => {
  for (const signOut of [false, true]) {
    const f = fixture();
    await f.session.tick();
    const value = temporaryEnvelope();
    let release;
    const request = f.session.request;
    f.session.request = async (...args) => {
      await new Promise((resolve) => {
        release = resolve;
      });
      return request(...args);
    };
    let queued = 0;
    f.session.openTemporary = async () => ({
      enqueueCreate: async (_id, payload) => {
        assert.deepEqual(payload.moves, []);
        queued++;
      },
      flush: async () => {
        throw new Error("saved");
      },
      close() {},
    });
    const ticking = f.session.tick();
    const saving = f.session.saveTemporary(
      value.battleId,
      "create",
      value.payload,
    );
    const rejected = assert.rejects(
      saving,
      signOut ? /session changed/ : /saved/,
    );
    value.payload.moves.push("tackle");
    assert.equal(queued, 0);
    if (signOut) f.session.hide();
    release();
    await ticking;
    await rejected;
    assert.equal(queued, signOut ? 0 : 1);
  }
});

test("temporary persistence notification follows enqueue commit and precedes flush", async () => {
  for (const failEnqueue of [false, true]) {
    const f = fixture();
    await f.session.tick();
    const events = [];
    f.session.openTemporary = async () => ({
      enqueueCreate: async () => {
        if (failEnqueue) throw new Error("storage");
        events.push("commit");
      },
      flush: async () => {
        events.push("flush");
        throw new Error("network");
      },
      close() {},
    });
    const value = temporaryEnvelope();
    await assert.rejects(
      f.session.saveTemporary(
        value.battleId,
        "create",
        value.payload,
        undefined,
        () => events.push("persisted"),
      ),
      failEnqueue ? /storage/ : /network/,
    );
    assert.deepEqual(
      events,
      failEnqueue ? [] : ["commit", "persisted", "flush"],
    );
  }
});
