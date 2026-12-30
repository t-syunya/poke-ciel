import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createDeploymentWorker } from "../../apps/api/src/worker.mjs";
import { finishBattle } from "../../packages/domain/src/battle.ts";
import { SyncSession } from "../../packages/sync/src/session.mjs";
import { battleResource } from "../../tests/fixtures/battle-resource.mjs";
import { encode, generate, hash } from "../master/catalog.mjs";

test("battle recovery persists a separate identity before retiring only the reviewed conflict", async () => {
  for (const mode of [
    "missing",
    "collision",
    "finished",
    "persist-failure",
    "store-failure",
    "logout",
    "stale",
    "unreviewed",
    "forbidden",
  ]) {
    const f = fixture();
    await f.session.tick();
    const battle = battleResource();
    const store = f.stores[0];
    const entry = {
      ...f.entry,
      schemaVersion: 2,
      operation: "create",
      resourceId: battle.id,
      payload: battle,
      leaseToken: null,
      status: "conflict",
    };
    store.items = [entry];
    const server = {
      ...battle,
      revision: 4,
      partyRevision: battle.partyRevision + 1,
    };
    f.session.request = async () =>
      mode === "collision"
        ? Response.json({
            resourceId: battle.id,
            revision: 4,
            payload: server,
            deleted: false,
          })
        : new Response(null, { status: 404 });
    const [reviewed] = await f.session.conflicts();
    const comparison =
      mode === "unreviewed"
        ? structuredClone(reviewed)
        : mode === "forbidden"
          ? { ...reviewed, httpStatus: 403 }
          : reviewed;
    if (mode === "stale") store.items = [{ ...entry, attempts: 99 }];
    const input =
      mode === "finished"
        ? finishBattle(battle, {
            outcome: "win",
            reason: "手動",
            tags: [],
            memo: "",
            finishedAt: "2026-12-06T01:00:00.000Z",
          })
        : battle;
    const destination = crypto.randomUUID();
    const calls = [];
    store.adoptConflict = async (expected, adopted, deleted, rescue) => {
      calls.push("retire");
      assert.deepEqual(expected, entry);
      assert.equal(rescue, null);
      assert.deepEqual(adopted, comparison.server);
      assert.equal(deleted, comparison.deleted);
      if (mode === "store-failure") throw new Error("store failed");
      store.items = [];
    };
    const persist = async (copy) => {
      calls.push("persist");
      assert.deepEqual(copy, { ...input, id: destination, revision: 0 });
      if (mode === "persist-failure") throw new Error("editor failed");
      if (mode === "logout") f.session.hide();
    };
    if (["missing", "collision", "finished"].includes(mode)) {
      await f.session.recoverBattleConflict(
        comparison,
        input,
        destination,
        persist,
      );
      assert.deepEqual(calls, ["persist", "retire"]);
      await assert.rejects(
        f.session.recoverBattleConflict(
          comparison,
          input,
          destination,
          persist,
        ),
        /comparison required/,
      );
    } else {
      await assert.rejects(
        f.session.recoverBattleConflict(
          comparison,
          input,
          destination,
          persist,
        ),
      );
      assert.deepEqual(
        calls,
        mode === "store-failure"
          ? ["persist", "retire"]
          : ["persist-failure", "logout"].includes(mode)
            ? ["persist"]
            : [],
      );
      assert.equal(store.items.length, 1);
    }
    f.session.hide();
  }
});

test("missing battle creation comparisons retain their operation and cannot be retried as edits", async () => {
  for (const status of [404, 410]) {
    const f = fixture();
    await f.session.tick();
    const battle = battleResource();
    const store = f.stores[0];
    const entry = {
      ...f.entry,
      schemaVersion: 2,
      operation: "create",
      resourceId: battle.id,
      payload: battle,
      leaseToken: null,
      status: "conflict",
    };
    store.items = [entry];
    const before = structuredClone(entry);
    const requests = [];
    f.session.request = async (url) => {
      requests.push(url);
      return new Response(null, { status });
    };
    const [comparison] = await f.session.conflicts();
    assert.equal(comparison.operation, "create");
    assert.equal(comparison.httpStatus, status);
    assert.equal(comparison.server, null);
    assert.deepEqual(comparison.local, battle);
    assert.deepEqual(requests, [
      `/api/resources/${battle.id}`,
      `/api/resources/${battle.id}/state`,
    ]);
    let persisted = false;
    await assert.rejects(
      f.session.adoptBattleConflict(comparison, battle, async () => {
        persisted = true;
      }),
    );
    await assert.rejects(f.session.retryBattleConflict(comparison, battle));
    assert.equal(persisted, false);
    assert.deepEqual(store.items, [before]);
    assert.equal(requests.length, 2);
    f.session.hide();
  }
});

test("battle server adoption persists the editor before retiring the conflict and rejects stale reviews", async () => {
  for (const mode of [
    "adopt",
    "finished",
    "both-finished",
    "local-finished",
    "failure",
    "stale",
    "logout",
    "start",
    "deleted",
    "reused",
    "create",
    "create-failure",
    "create-start",
    "create-stale",
    "trash",
    "restore",
  ]) {
    const f = fixture();
    await f.session.tick();
    let battle = battleResource();
    const baseBattle = battle;
    if (["both-finished", "local-finished"].includes(mode))
      battle = finishBattle(battle, {
        outcome: "loss",
        reason: "端末終了",
        tags: [],
        memo: "",
        finishedAt: "2026-12-06T01:00:00.000Z",
      });
    const store = f.stores[0];
    const original = {
      ...f.entry,
      schemaVersion: mode.startsWith("create") || mode === "trash" ? 2 : 3,
      operation: mode.startsWith("create")
        ? "create"
        : ["trash", "restore"].includes(mode)
          ? mode
          : "edit",
      resourceId: battle.id,
      payload: battle,
      status: "conflict",
    };
    store.items = [original];
    let server = { ...battle, revision: 4 };
    if (mode === "local-finished") server = { ...baseBattle, revision: 4 };
    if (["finished", "both-finished"].includes(mode))
      server = finishBattle(
        { ...baseBattle, revision: 4 },
        {
          outcome: "win",
          reason: "終了",
          tags: [],
          memo: "",
          finishedAt: "2026-12-06T01:00:00.000Z",
        },
      );
    if (["start", "create-start"].includes(mode)) server.partyRevision++;
    f.session.request = async () =>
      Response.json({
        resourceId: battle.id,
        revision: 4,
        payload: server,
        deleted: mode === "deleted",
      });
    const [comparison] = await f.session.conflicts();
    assert.equal(
      comparison.operation,
      mode.startsWith("create")
        ? "create"
        : ["trash", "restore"].includes(mode)
          ? mode
          : undefined,
    );
    const calls = [];
    store.adoptConflict = async (expected, adopted, deleted, rescue) => {
      assert.deepEqual(expected, original);
      assert.deepEqual(adopted.payload, server);
      assert.equal(deleted, mode === "deleted");
      assert.equal(rescue, null);
      calls.push("adopt");
      store.items = [];
    };
    if (["stale", "create-stale"].includes(mode))
      store.items = [{ ...original, attempts: 9 }];
    const persist = async (value) => {
      assert.deepEqual(value, server);
      calls.push("persist");
      if (["failure", "create-failure"].includes(mode))
        throw new Error("IDB failed");
      if (mode === "logout") f.session.hide();
    };
    if (
      [
        "adopt",
        "finished",
        "both-finished",
        "reused",
        "create",
        "trash",
        "restore",
        "deleted",
      ].includes(mode)
    ) {
      await f.session.adoptBattleConflict(comparison, battle, persist);
      assert.deepEqual(calls, ["persist", "adopt"]);
      await assert.rejects(
        f.session.adoptBattleConflict(comparison, battle, persist),
        /comparison required/,
      );
    } else {
      await assert.rejects(
        f.session.adoptBattleConflict(comparison, battle, persist),
      );
      assert.deepEqual(
        calls,
        ["failure", "create-failure", "logout"].includes(mode)
          ? ["persist"]
          : [],
      );
      assert.equal(store.items.length, 1);
    }
    f.session.hide();
  }
});

test("battle lifecycle adoption retains blocked requests on stale, incompatible or failed persistence", async () => {
  for (const operation of ["trash", "restore"]) {
    for (const mode of ["stale", "start", "failure", "logout"]) {
      const f = fixture();
      await f.session.tick();
      const battle = battleResource();
      const store = f.stores[0];
      const entry = {
        ...f.entry,
        schemaVersion: operation === "trash" ? 2 : 3,
        operation,
        resourceId: battle.id,
        payload: battle,
        status: "blocked",
      };
      store.items = [entry];
      const server = { ...battle, revision: 4 };
      if (mode === "start") server.partyRevision++;
      f.session.request = async () =>
        Response.json({
          resourceId: battle.id,
          revision: 4,
          payload: server,
          deleted: mode === "deleted",
        });
      const [comparison] = await f.session.conflicts();
      assert.equal(comparison.operation, operation);
      if (mode === "stale") store.items = [{ ...entry, attempts: 9 }];
      const before = structuredClone(store.items);
      let persisted = false;
      let adopted = false;
      store.adoptConflict = async () => {
        adopted = true;
      };
      await assert.rejects(
        f.session.adoptBattleConflict(comparison, battle, async () => {
          persisted = true;
          if (mode === "logout") f.session.hide();
          else throw new Error("IDB failed");
        }),
      );
      assert.equal(persisted, ["failure", "logout"].includes(mode));
      assert.equal(adopted, false);
      assert.deepEqual(store.items, before);
      await assert.rejects(f.session.retryBattleConflict(comparison, battle));
      f.session.hide();
    }
  }
});

test("trashed battle adoption retires only the reviewed request after durable persistence without restoring the server", async () => {
  for (const operation of ["edit", "create", "trash", "restore"]) {
    for (const mode of ["adopt", "stale", "failure", "logout", "start"]) {
      const f = fixture();
      await f.session.tick();
      const battle = battleResource();
      const store = f.stores[0];
      const entry = {
        ...f.entry,
        schemaVersion: ["create", "trash"].includes(operation) ? 2 : 3,
        operation,
        resourceId: battle.id,
        payload: battle,
        status: "conflict",
      };
      store.items = [entry];
      const server = { ...battle, revision: 4 };
      if (mode === "start") server.partyRevision++;
      f.session.request = async (_url, options) => {
        assert.equal(options.method, undefined);
        return Response.json({
          resourceId: battle.id,
          revision: 4,
          payload: server,
          deleted: true,
        });
      };
      const [comparison] = await f.session.conflicts();
      if (mode === "stale") store.items[0] = { ...entry, attempts: 9 };
      const before = structuredClone(store.items);
      const calls = [];
      store.adoptConflict = async (expected, actual, deleted, rescue) => {
        assert.deepEqual(expected, entry);
        assert.deepEqual(actual.payload, server);
        assert.equal(deleted, true);
        assert.equal(rescue, null);
        calls.push("adopt");
        store.items = [];
      };
      const adopt = () =>
        f.session.adoptBattleConflict(comparison, battle, async (value) => {
          assert.deepEqual(value, server);
          calls.push("persist");
          if (mode === "failure") throw new Error("IDB failed");
          if (mode === "logout") f.session.hide();
        });
      await assert.rejects(f.session.retryBattleConflict(comparison, battle));
      if (mode === "adopt") {
        await adopt();
        assert.deepEqual(calls, ["persist", "adopt"]);
        await assert.rejects(adopt(), /comparison required/);
      } else {
        await assert.rejects(adopt());
        assert.deepEqual(store.items, before);
        assert.deepEqual(
          calls,
          ["failure", "logout"].includes(mode) ? ["persist"] : [],
        );
      }
      f.session.hide();
    }
  }
});

test("battle conflict retry sends the reviewed latest intent at the server revision without changing local history", async () => {
  for (const mode of ["retry", "finished", "start", "stale", "logout"]) {
    const f = fixture();
    await f.session.tick();
    const battle = battleResource();
    const original = {
      ...f.entry,
      schemaVersion: 3,
      operation: "edit",
      resourceId: battle.id,
      payload: battle,
      status: "conflict",
    };
    const store = f.stores[0];
    store.items = [original];
    let server = { ...battle, revision: 4 };
    if (mode === "finished")
      server = finishBattle(server, {
        outcome: "unknown",
        reason: "終了",
        tags: [],
        memo: "",
        finishedAt: "2026-12-06T01:00:00.000Z",
      });
    if (mode === "start") server.partyRevision++;
    let leases = 0;
    const token = crypto.randomUUID();
    f.session.request = async (url) => {
      if (url.endsWith("/lease")) {
        leases++;
        if (mode === "logout") f.session.hide();
        return Response.json({ token });
      }
      return Response.json({
        resourceId: battle.id,
        revision: 4,
        payload: server,
      });
    };
    const [comparison] = await f.session.conflicts();
    const latest = { ...battle, status: "active" };
    const before = structuredClone(latest);
    let replacement;
    store.replaceConflict = async (id, mutation, expected) => {
      assert.equal(id, original.mutationId);
      assert.deepEqual(expected, original);
      replacement = mutation;
      store.items = [];
    };
    if (mode === "stale") store.items = [{ ...original, attempts: 9 }];
    if (mode === "retry") {
      await f.session.retryBattleConflict(comparison, latest);
      assert.equal(replacement.baseRevision, 4);
      assert.equal(replacement.leaseToken, token);
      assert.notEqual(replacement.mutationId, original.mutationId);
      assert.deepEqual(replacement.payload, { ...latest, revision: 4 });
      await assert.rejects(
        f.session.retryBattleConflict(comparison, latest),
        /comparison required/,
      );
    } else {
      await assert.rejects(f.session.retryBattleConflict(comparison, latest));
      assert.equal(replacement, undefined);
    }
    assert.deepEqual(latest, before);
    assert.deepEqual(comparison.local, battle);
    if (["finished", "start", "stale"].includes(mode)) assert.equal(leases, 0);
    f.session.hide();
  }
});

test("finished battles finish independent temporary state without renewing deadlines or resurrecting retired data", async () => {
  for (const mode of [
    "live",
    "missing",
    "retired-missing",
    "disabled",
    "deployment-disabled",
    "finished",
    "expired",
    "fast-clock",
    "pending",
    "lost",
    "revoked",
    "identity",
  ]) {
    const f = fixture();
    await f.session.tick();
    const battle = battleResource();
    const now = Date.now();
    const envelope = {
      schemaVersion: 1,
      battleId: battle.id,
      ownerId: "alice",
      revision: 2,
      lastAcceptedEditAt:
        now -
        (mode === "fast-clock"
          ? 40 * 86400000
          : mode === "expired"
            ? 10 * 86400000
            : 1000),
      finishedAt:
        mode === "finished"
          ? now - 500
          : mode === "expired"
            ? now - 8 * 86400000
            : null,
      deletedAt: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        pokemonId: payload.id,
        moves: [],
        abilityId: null,
        itemId: { kind: "unknown" },
      },
    };
    let pending = mode === "pending" ? { conflict: true } : null;
    let writes = 0;
    let refreshed = false;
    const temporary = {
      retireExpiredBattle: async (id, confirmed) => {
        assert.equal(id, battle.id);
        assert.equal(confirmed, true);
        assert.equal(mode, "retired-missing");
      },
      refresh: async (id, value) => {
        assert.equal(id, battle.id);
        assert.deepEqual(value, envelope);
        refreshed = true;
      },
      close() {},
      flush: async () => {
        if (mode !== "lost" && mode !== "pending") pending = null;
      },
      pending: async () => pending,
      enqueue: async (id, operation, value, baseline) => {
        assert.equal(id, battle.id);
        assert.equal(operation, "finish");
        assert.equal(value, undefined);
        assert.deepEqual(baseline, envelope);
        writes++;
        pending = { originalMutationId: "retained" };
      },
      flushPending: async () => {},
    };
    f.session.openTemporary = async () => temporary;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (mode === "deployment-disabled")
        return createDeploymentWorker(() =>
          assert.fail("API must stay disabled"),
        ).fetch(new Request(`https://example.test${url}`), {}, {});
      if (mode === "disabled")
        return new Response(null, {
          status: 503,
          headers: { "X-Temporary-Disabled": "true" },
        });
      if (mode === "retired-missing")
        return new Response(null, {
          status: 404,
          headers: { "X-Battle-Retired": "true" },
        });
      if (mode === "missing") return new Response(null, { status: 404 });
      if (mode === "revoked") return new Response(null, { status: 403 });
      return Response.json(
        mode === "identity" ? { ...envelope, ownerId: "other" } : envelope,
      );
    };
    if (["pending", "lost", "revoked", "identity"].includes(mode))
      await assert.rejects(f.session.finishBattleTemporary(battle.id));
    else
      assert.equal(
        await f.session.finishBattleTemporary(battle.id),
        mode !== "missing",
      );
    assert.equal(refreshed, ["finished", "expired"].includes(mode));
    assert.equal(writes, ["live", "lost", "fast-clock"].includes(mode) ? 1 : 0);
    if (mode === "lost")
      assert.deepEqual(pending, { originalMutationId: "retained" });
    if (mode === "revoked") assert.equal(f.session.owner, null);
    f.session.hide();
  }
});

test("battle wrappers persist offline creation and edits through verified owner-scoped drafts", async () => {
  const f = fixture();
  await f.session.tick();
  const battle = battleResource();
  const store = f.stores[0];
  const report = { local: battle };
  for (const operation of [
    () => f.session.adoptConflict(report),
    () => f.session.retryConflict(report),
    () => f.session.resolveCreateConflict(report),
    () => f.session.retryCollectionOperation(report),
  ])
    await assert.rejects(operation(), /Battle editor reconciliation required/);
  f.session.busy = true;
  await f.session.createBattle(battle);
  assert.equal(store.items[0].payload.kind, "battle");
  assert.equal(store.items[0].operation, "create");
  store.items = [];
  store.collectionEntries = async (kind) => {
    assert.equal(kind, "battle");
    return [{ resourceId: battle.id, payload: battle, status: "synced" }];
  };
  assert.equal((await f.session.listLocalBattles())[0].payload.id, battle.id);
  const draft = await f.session.loadLocalBattle(battle.id);
  await f.session.saveBattleLocally(draft, { ...battle, status: "active" });
  assert.equal(store.items[0].operation, "edit");
  assert.equal(store.items[0].leaseToken, null);
  assert.equal(store.items[0].payload.status, "active");
  await assert.rejects(f.session.createBattle(payload));
  await assert.rejects(f.session.saveBattleLocally(draft, payload));
  f.session.busy = false;
  f.session.request = async () =>
    Response.json({ resourceId: battle.id, revision: 0, payload: battle });
  store.rememberBattle = async (input) => {
    assert.deepEqual(input, battle);
    return battle;
  };
  assert.deepEqual(
    (await f.session.restoreCloudBattle(battle.id)).payload,
    battle,
  );
  f.session.hide();
});

test("cloud restore resumes its baseline after editor save failure and server update", async () => {
  const f = fixture();
  await f.session.tick();
  const battle = battleResource();
  let baseline;
  let server = battle;
  f.session.request = async () =>
    Response.json({
      resourceId: battle.id,
      revision: server.revision,
      payload: server,
    });
  f.stores[0].rememberBattle = async (input) => {
    baseline ??= structuredClone(input);
    return structuredClone(baseline);
  };
  const first = await f.session.restoreCloudBattle(battle.id);
  // The editor was not saved before another device updated the server.
  server = { ...battle, revision: 1 };
  const resumed = await f.session.restoreCloudBattle(battle.id);
  assert.deepEqual(resumed.payload, first.payload);
  assert.equal(resumed.revision, 0);
  assert.deepEqual(baseline, battle);
  assert.equal((await f.session.loadBattle(battle.id)).revision, 1);
  f.session.hide();
});

test("battle edits replay the same saved wire request after a lost receipt", async () => {
  const f = fixture();
  await f.session.tick();
  const battle = battleResource();
  const before = structuredClone(battle);
  const store = f.stores[0];
  store.collectionEntries = async () => [
    { resourceId: battle.id, payload: battle, status: "synced" },
  ];
  store.enqueue = async (entry) =>
    store.items.push({
      ...structuredClone(entry),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  store.prepareCollectionEdit = async (entry, token) => {
    assert.deepEqual(store.items[0], entry);
    store.items[0] = { ...entry, leaseToken: token };
  };
  const draft = await f.session.loadLocalBattle(battle.id);
  const latest = { ...battle, status: "active" };
  // Model an editor commit while the previous synchronization is still busy.
  f.session.busy = true;
  await f.session.saveBattleLocally(draft, latest);
  const token = crypto.randomUUID();
  let leases = 0;
  const sent = [];
  const receipts = new Map();
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease")) {
      leases++;
      return Response.json({ token });
    }
    assert.equal(url, "/api/sync");
    const wire = JSON.parse(options.body);
    sent.push(options.body);
    assert.deepEqual(wire.payload, latest);
    assert.equal(wire.leaseToken, token);
    if (!receipts.has(wire.mutationId)) receipts.set(wire.mutationId, 1);
    if (sent.length === 1) throw new Error("lost response");
    return Response.json({
      resourceId: battle.id,
      revision: receipts.get(wire.mutationId),
    });
  };
  f.session.busy = false;
  await f.session.tick();
  assert.equal(leases, 1);
  assert.equal(store.items[0].status, "pending");
  store.items[0].nextAttemptAt = 0;
  await f.session.tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(leases, 1);
  assert.equal(receipts.size, 1);
  assert.deepEqual(store.items, []);
  assert.deepEqual(battle, before);
  f.session.hide();
});

test("local saves invalidate publications waiting on temporary pending counts", async () => {
  const f = fixture();
  await f.session.tick();
  const store = f.stores[0];
  store.entries = async () => structuredClone(store.items);
  store.enqueue = async (entry) =>
    store.items.push({ ...entry, status: "pending" });
  let release;
  let started;
  const waiting = new Promise((resolve) => {
    started = resolve;
  });
  f.session.temporaryPending = () => {
    started();
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  // Keep sync active so local creation cannot start another tick.
  f.session.busy = true;
  const publication = f.session.publish();
  await waiting;
  f.session.temporaryPending = async () => 0;
  await f.session.createCollection({
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Local",
  });
  assert.equal(f.notifications.at(-1).pending, 1);
  const count = f.notifications.length;
  release(0);
  await publication;
  assert.equal(f.notifications.length, count);
  assert.equal(f.notifications.at(-1).pending, 1);
  f.session.busy = false;
});

test("saves added during lease preparation wait for their own prepared lease", async () => {
  const f = fixture();
  await f.session.tick();
  const store = f.stores[0];
  const makeEntry = () => {
    const id = crypto.randomUUID();
    return {
      ...f.entry,
      schemaVersion: 3,
      operation: "edit",
      resourceId: id,
      mutationId: crypto.randomUUID(),
      leaseToken: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        id,
        kind: "box",
        name: "Saved",
      },
    };
  };
  const first = makeEntry();
  const later = makeEntry();
  store.items = [first];
  store.prepareCollectionEdit = async (entry, token) => {
    const row = store.items.find(
      (item) => item.mutationId === entry.mutationId,
    );
    row.leaseToken = token;
  };
  store.settle = async (entry, outcome) => {
    assert.equal(outcome.status, "synced");
    store.items = store.items.filter(
      (item) => item.mutationId !== entry.mutationId,
    );
  };
  let release;
  const waiting = new Promise((resolve) => {
    release = resolve;
  });
  let started;
  const acquiring = new Promise((resolve) => {
    started = resolve;
  });
  const token = crypto.randomUUID();
  const sent = [];
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease")) {
      if (url.includes(first.resourceId)) {
        started();
        await waiting;
      }
      return Response.json({ token });
    }
    const mutation = JSON.parse(options.body);
    assert.equal(mutation.leaseToken, token);
    sent.push(mutation.resourceId);
    return Response.json({ resourceId: mutation.resourceId, revision: 1 });
  };
  const tick = f.session.tick();
  // Wait until the first batch has been captured and is acquiring its lease.
  await acquiring;
  store.items.push(later);
  release();
  await tick;
  assert.deepEqual(sent, [first.resourceId]);
  assert.deepEqual(store.items, [later]);
  assert.equal(later.leaseToken, null);
  await f.session.tick();
  assert.deepEqual(sent, [first.resourceId, later.resourceId]);
  assert.deepEqual(store.items, []);
});

test("each edit is sent before the next lease request can fail", async () => {
  const f = fixture();
  await f.session.tick();
  const store = f.stores[0];
  store.items = [0, 1].map(() => {
    const id = crypto.randomUUID();
    return {
      ...f.entry,
      schemaVersion: 3,
      operation: "edit",
      mutationId: crypto.randomUUID(),
      resourceId: id,
      leaseToken: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        id,
        kind: "box",
        name: "Saved",
      },
    };
  });
  const [first, second] = store.items;
  store.prepareCollectionEdit = async (entry, token) => {
    store.items.find((row) => row.mutationId === entry.mutationId).leaseToken =
      token;
  };
  store.settle = async (entry, outcome) => {
    if (outcome.status === "synced")
      store.items = store.items.filter(
        (row) => row.mutationId !== entry.mutationId,
      );
    else
      Object.assign(
        store.items.find((row) => row.mutationId === entry.mutationId),
        outcome,
      );
  };
  const calls = [];
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    calls.push(url);
    if (url.includes(second.resourceId))
      return new Response(null, { status: 503 });
    if (url.endsWith("/lease"))
      return Response.json({ token: crypto.randomUUID() });
    const sent = JSON.parse(options.body);
    return Response.json({ resourceId: sent.resourceId, revision: 1 });
  };
  await f.session.tick();
  assert.deepEqual(calls, [
    `/api/resources/${first.resourceId}/lease`,
    "/api/sync",
    `/api/resources/${second.resourceId}/lease`,
  ]);
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].leaseToken, null);
});

test("missing collection mutations become reviewable conflicts and can be withdrawn after expiry", async () => {
  for (const status of [404, 410]) {
    for (const [operation, schemaVersion] of [
      ["edit", 1],
      ["edit", 3],
      ["trash", 3],
      ["restore", 3],
      ["create", 2],
    ]) {
      const f = fixture();
      await f.session.tick();
      const store = f.stores[0];
      const local = {
        schemaVersion: 1,
        revision: 0,
        id: payload.id,
        kind: "box",
        name: "Retained",
      };
      const entry = {
        ...f.entry,
        schemaVersion,
        ...(schemaVersion === 1 ? {} : { operation }),
        leaseToken: operation === "create" ? null : f.entry.leaseToken,
        payload: local,
      };
      store.items = [entry];
      f.session.request = async (url) =>
        url === "/api/me"
          ? Response.json({ id: "alice" })
          : new Response(null, { status });
      await f.session.tick();
      assert.equal(store.items[0].status, "conflict");
      const [report] =
        operation === "edit"
          ? await f.session.conflicts()
          : await f.session.collectionOperationConflicts();
      assert.equal(report.server, null);
      assert.equal(report.httpStatus, status);
      if (operation === "create") {
        store.discardCreateConflict = async () => {
          store.items = [];
        };
        await f.session.resolveCreateConflict(report);
      } else {
        store.adoptConflict = async (expected, server) => {
          assert.equal(expected.status, "conflict");
          assert.equal(server, null);
          store.items = [];
        };
        await f.session.adoptConflict(report);
      }
      assert.deepEqual(store.items, []);
    }
  }
});

test("local commits finish during stalled synchronization and permit the next local edit", async () => {
  const f = fixture();
  await f.session.tick();
  let release;
  f.session.request = () =>
    new Promise((resolve) => {
      release = resolve;
    });
  const tick = f.session.tick();
  const store = f.stores[0];
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Saved",
  };
  store.collectionEntries = async () => [
    { resourceId: resource.id, status: "synced", payload: resource },
  ];
  const draft = await f.session.loadLocalCollection(resource.id, "box");
  await f.session.saveCollectionLocally(draft, { ...resource, name: "Edited" });
  await f.session.createCollection({ ...resource, id: crypto.randomUUID() });
  assert.equal(store.items.length, 2);
  assert.equal(store.items[0].payload.name, "Edited");
  assert.equal(f.session.busy, true);
  f.session.hide();
  release(new Response(null, { status: 401 }));
  await tick;
});

test("reviewed edit conflicts allow reference repair and use a fresh mutation and reviewed revision", async () => {
  const f = fixture();
  await f.session.tick();
  const local = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "individual",
    build: payload,
    memo: "Saved",
    boxId: crypto.randomUUID(),
  };
  const entry = {
    ...f.entry,
    schemaVersion: 3,
    operation: "edit",
    payload: local,
    status: "conflict",
  };
  const store = f.stores[0];
  store.items = [entry];
  f.session.request = async (url) =>
    url === "/api/me"
      ? Response.json({ id: "alice" })
      : url.endsWith("/lease")
        ? Response.json({ token: crypto.randomUUID() })
        : Response.json({
            resourceId: local.id,
            revision: 4,
            payload: {
              ...local,
              revision: 4,
              build: { ...payload, revision: 4 },
            },
          });
  const [comparison] = await f.session.conflicts();
  store.replaceConflict = async (id, mutation, expected) => {
    assert.equal(id, entry.mutationId);
    assert.deepEqual(expected, entry);
    assert.notEqual(mutation.mutationId, id);
    assert.equal(mutation.baseRevision, 4);
    assert.equal(mutation.payload.boxId, null);
    assert.equal(mutation.payload.build.revision, 4);
    store.items = [];
  };
  await f.session.retryConflict(comparison, { ...local, boxId: null });
  assert.notEqual(entry.payload.boxId, null);
});

test("deleted edits and already restored operations can adopt the compared state with local rescue", async () => {
  for (const operation of ["edit", "restore"]) {
    const f = fixture();
    await f.session.tick();
    const local = {
      schemaVersion: 1,
      revision: 0,
      id: payload.id,
      kind: "box",
      name: "Retained",
    };
    const entry = {
      ...f.entry,
      schemaVersion: 3,
      operation,
      payload: local,
      status: "conflict",
    };
    const store = f.stores[0];
    store.items = [entry];
    f.session.request = async (url) =>
      url === "/api/me"
        ? Response.json({ id: "alice" })
        : url.endsWith("/state")
          ? Response.json({
              resourceId: local.id,
              revision: 3,
              payload: { ...local, revision: 3 },
              deleted: operation === "edit",
            })
          : new Response(null, { status: 410 });
    const [comparison] =
      operation === "edit"
        ? await f.session.conflicts()
        : await f.session.collectionOperationConflicts();
    assert.equal(comparison.deleted, operation === "edit");
    const rescue = { ...local, id: crypto.randomUUID() };
    store.adoptConflict = async (expected, server, deleted, saved) => {
      assert.deepEqual(expected, entry);
      assert.equal(server.revision, 3);
      assert.equal(deleted, operation === "edit");
      assert.deepEqual(saved, rescue);
      store.items = [];
    };
    await assert.rejects(
      f.session.adoptConflict(structuredClone(comparison)),
      /comparison required/,
    );
    await f.session.adoptConflict(comparison, rescue);
    await f.session.syncing;
    await assert.rejects(
      f.session.adoptConflict(comparison),
      /comparison required/,
    );
  }
});

test("trash requires a verified draft and restore reloads state before using lease/CAS endpoints", async () => {
  const f = fixture();
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Box",
  };
  await assert.rejects(
    f.session.restoreCollection(resource.id, "box"),
    /session unavailable/,
  );
  await f.session.tick();
  await assert.rejects(
    f.session.trashCollection({ payload: resource }),
    /verified collection required/,
  );
  const store = f.stores[0];
  store.enqueue = async (entry) =>
    store.items.push({
      ...entry,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  await assert.rejects(
    f.session.restoreCollection(resource.id, "invalid"),
    /invalid kind/,
  );
  const lease = crypto.randomUUID();
  const requests = [];
  let previousLease = null;
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url === `/api/resources/${resource.id}`)
      return Response.json({
        resourceId: resource.id,
        revision: 0,
        payload: resource,
      });
    if (url === `/api/resources/${resource.id}/state`)
      return Response.json({
        resourceId: resource.id,
        revision: 1,
        payload: { ...resource, revision: 1 },
        deleted: true,
      });
    const body = JSON.parse(options.body);
    if (url.endsWith("/lease")) {
      assert.deepEqual(body, { previousToken: previousLease });
      previousLease = lease;
      return Response.json({ token: lease });
    }
    requests.push({ url, body });
    assert.deepEqual(Object.keys(body).sort(), [
      "baseRevision",
      "leaseToken",
      "mutationId",
    ]);
    assert.equal(body.leaseToken, lease);
    assert.equal(store.items.length, 1);
    return Response.json({
      resourceId: resource.id,
      revision: body.baseRevision + 1,
    });
  };
  const draft = await f.session.loadCollection(resource.id);
  await f.session.trashCollection(draft);
  assert.equal(requests[0].url, `/api/resources/${resource.id}/trash`);
  assert.equal(requests[0].body.baseRevision, 0);
  assert.equal(store.items.length, 0);
  await f.session.restoreCollection(resource.id, "box");
  assert.equal(requests[1].url, `/api/resources/${resource.id}/restore`);
  assert.equal(requests[1].body.baseRevision, 1);
  assert.equal(store.items.length, 0);
  assert.notEqual(requests[1].body.mutationId, requests[0].body.mutationId);
  await assert.rejects(
    f.session.trashCollection(draft),
    /verified collection required/,
  );
});

test("lifecycle failures retain local input and conflicts never become edit-overwrites", async () => {
  for (const status of [400, 401, 403, 409, 410, 503]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 2,
      id: crypto.randomUUID(),
      kind: "box",
      name: "retained",
    };
    const store = f.stores[0];
    store.collectionEntries = async () => [
      { resourceId: resource.id, status: "trashed", payload: resource },
    ];
    store.enqueue = async (entry) =>
      store.items.push({
        ...entry,
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
      });
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (url.endsWith("/lease"))
        return Response.json({ token: crypto.randomUUID() });
      assert.equal(url, `/api/resources/${resource.id}/restore`);
      return new Response(null, { status });
    };
    await f.session.restoreCollection(resource.id, "box");
    assert.deepEqual(store.items[0].payload, resource);
    assert.equal(store.items[0].operation, "restore");
    assert.equal(
      store.items[0].status,
      [404, 409, 410].includes(status)
        ? "conflict"
        : [401, 403, 503].includes(status)
          ? "pending"
          : "blocked",
    );
    if (status === 409) assert.deepEqual(await f.session.conflicts(), []);
  }
});

test("restore lease conflict is a collection conflict while other lease failures remain unavailable", async () => {
  for (const status of [409, 503]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 2,
      id: crypto.randomUUID(),
      kind: "box",
      name: "Lease retained",
    };
    const store = f.stores[0];
    store.collectionEntries = async () => [
      { resourceId: resource.id, status: "trashed", payload: resource },
    ];
    store.enqueue = assert.fail;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.ok(url.endsWith("/lease"));
      return new Response(null, { status });
    };

    await assert.rejects(
      f.session.restoreCollection(resource.id, "box"),
      (error) => {
        if (status === 409) {
          assert.equal(error.name, "CollectionConflictError");
          assert.match(error.message, /resource revision changed/);
        } else {
          assert.match(error.message, /lease unavailable/);
        }
        return true;
      },
    );
    assert.deepEqual(store.items, []);
  }
});

test("expired restore adopts verified deleted state, clears its conflict, and reports expiration", async () => {
  const f = fixture();
  await f.session.tick();
  const resource = {
    schemaVersion: 1,
    revision: 2,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Expired",
  };
  const store = f.stores[0];
  store.collectionEntries = async () => [
    { resourceId: resource.id, status: "trashed", payload: resource },
  ];
  store.enqueue = async (entry) =>
    store.items.push({
      ...entry,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  let adopted = null;
  store.adoptConflict = async (...args) => {
    adopted = args;
    store.items = [];
  };
  let stateReads = 0;
  f.session.request = async (url) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease"))
      return Response.json({ token: crypto.randomUUID() });
    if (url.endsWith("/restore")) return new Response(null, { status: 410 });
    assert.ok(url.endsWith("/state"));
    stateReads++;
    return Response.json({
      resourceId: resource.id,
      revision: resource.revision,
      payload: resource,
      deleted: true,
    });
  };

  await f.session.restoreCollection(resource.id, "box", resource.revision);
  assert.equal(store.items[0].status, "conflict");
  const pending = structuredClone(store.items[0]);
  assert.equal(pending.httpStatus, 410);
  await assert.rejects(
    f.session.reconcileRestoreConflict(resource.id, "box"),
    (error) => {
      assert.equal(error.name, "CollectionExpiredError");
      assert.match(error.message, /collection expired/);
      return true;
    },
  );
  await f.session.syncing;
  assert.equal(stateReads, 1);
  assert.deepEqual(adopted, [
    pending,
    {
      resourceId: resource.id,
      revision: resource.revision,
      payload: resource,
    },
    true,
    null,
  ]);
  assert.deepEqual(store.items, []);
  assert.equal(f.notifications.at(-1).conflicts, 0);
});

test("restore reconciliation clears only a matching local tombstone after live state", async () => {
  for (const mode of ["live", "deleted", "queue-added"]) {
    const f = fixture();
    await f.session.tick();
    const battle = battleResource();
    const server = { ...battle, revision: battle.revision + 1 };
    const store = f.stores[0];
    let local = {
      resourceId: battle.id,
      status: "trashed",
      payload: battle,
    };
    store.collectionEntries = async () => [local];
    store.rememberBattle = async (payload) => {
      if (local.status !== "synced") throw new Error("local battle trashed");
      return payload;
    };
    let reconciled;
    store.reconcileRestoredCollection = async (...args) => {
      reconciled = args;
      if (mode === "queue-added") throw new Error("local queue changed");
      local = { resourceId: battle.id, status: "synced", payload: server };
    };
    let stateReads = 0;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (url.endsWith("/state")) {
        stateReads++;
        return Response.json({
          resourceId: battle.id,
          revision: server.revision,
          payload: server,
          deleted: !["live", "queue-added"].includes(mode),
        });
      }
      assert.equal(url, `/api/resources/${battle.id}`);
      return Response.json({
        resourceId: battle.id,
        revision: server.revision,
        payload: server,
      });
    };

    if (mode === "queue-added") {
      await assert.rejects(
        f.session.reconcileRestoreConflict(battle.id, "battle"),
        /local queue changed/,
      );
    } else {
      const result = await f.session.reconcileRestoreConflict(
        battle.id,
        "battle",
      );
      assert.deepEqual(result, mode === "live" ? server : false);
    }
    assert.equal(stateReads, 1);
    if (mode === "live") {
      assert.deepEqual(reconciled?.[0], {
        resourceId: battle.id,
        revision: server.revision,
        payload: server,
        deleted: false,
      });
      assert.deepEqual(reconciled?.[1], []);
      const draft = await f.session.restoreCloudBattle(battle.id);
      assert.deepEqual(draft.payload, server);
    } else if (mode === "queue-added") {
      assert.ok(reconciled);
      assert.equal(local.status, "trashed");
    } else {
      assert.equal(reconciled, undefined);
    }
  }
});

test("restore lease and persistence failure retry the private token without losing the local tombstone", async () => {
  for (const mode of ["401", "403", "410", "logout", "body", "commit"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 1,
      id: crypto.randomUUID(),
      kind: "box",
      name: "saved",
    };
    const row = {
      resourceId: resource.id,
      status: "trashed",
      payload: resource,
    };
    const store = f.stores[0];
    store.collectionEntries = async () => [row];
    const lease = crypto.randomUUID();
    let previousToken = null;
    let failCommit = true;
    store.enqueue = async () => {
      if (failCommit) throw new Error("commit failed");
    };
    f.session.request = async (url, options) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.ok(url.endsWith("/lease"));
      assert.deepEqual(JSON.parse(options.body), { previousToken });
      previousToken = lease;
      if (/^\d+$/.test(mode))
        return new Response(null, { status: Number(mode) });
      if (mode === "logout") f.session.hide();
      if (mode === "body")
        return {
          ok: true,
          status: 200,
          json: async () => {
            f.session.hide();
            return { token: lease };
          },
        };
      return Response.json({ token: lease });
    };
    await assert.rejects(
      f.session.restoreCollection(resource.id, "box"),
      (error) => {
        if (mode === "410") {
          assert.equal(error.name, "CollectionExpiredError");
          assert.match(error.message, /collection expired/);
        }
        return true;
      },
    );
    assert.deepEqual(row, {
      resourceId: resource.id,
      status: "trashed",
      payload: resource,
    });
    if (mode === "commit") {
      failCommit = false;
      await f.session.restoreCollection(resource.id, "box");
      assert.equal(f.session.lifecycleLeases.get(resource.id), lease);
    }
  }
});

test("cloud trash restore records the latest payload through lease and outbox without local state", async () => {
  const f = fixture();
  await f.session.tick();
  const resource = {
    schemaVersion: 1,
    revision: 5,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Cloud trash",
  };
  const store = f.stores[0];
  const lease = crypto.randomUUID();
  const queued = [];
  store.enqueue = async (entry) => {
    queued.push(entry);
    store.items.push({
      ...entry,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  };
  let stateReads = 0;
  const leaseBodies = [];
  const restores = [];
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/state")) {
      stateReads++;
      assert.equal(options.method, undefined);
      return Response.json({
        resourceId: resource.id,
        revision: resource.revision,
        payload: resource,
        deleted: true,
      });
    }
    if (url.endsWith("/lease")) {
      leaseBodies.push(JSON.parse(options.body));
      return Response.json({ token: lease });
    }
    assert.equal(url, `/api/resources/${resource.id}/restore`);
    restores.push(JSON.parse(options.body));
    return Response.json({
      resourceId: resource.id,
      revision: resource.revision + 1,
    });
  };

  await f.session.restoreCollection(resource.id, "box", resource.revision);

  assert.equal(stateReads, 1);
  assert.deepEqual(leaseBodies, [{ previousToken: null }]);
  assert.equal(queued.length, 1);
  assert.equal(queued[0].operation, "restore");
  assert.equal(queued[0].baseRevision, 5);
  assert.equal(queued[0].leaseToken, lease);
  assert.deepEqual(queued[0].payload, resource);
  assert.equal(restores.length, 1);
  assert.equal(restores[0].baseRevision, 5);
  assert.equal(restores[0].leaseToken, lease);
  assert.deepEqual(store.items, []);
});

test("live restore succeeds without a write and retires only a verified restore conflict", async () => {
  for (const status of [null, "conflict", "blocked"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 4,
      id: crypto.randomUUID(),
      kind: "box",
      name: "Already live",
    };
    const store = f.stores[0];
    const entry =
      status === null
        ? null
        : {
            schemaVersion: 2,
            operation: "restore",
            resourceId: resource.id,
            baseRevision: 2,
            mutationId: crypto.randomUUID(),
            leaseToken: crypto.randomUUID(),
            payload: { ...resource, revision: 2 },
            status,
            attempts: 0,
            nextAttemptAt: 0,
          };
    if (entry) store.items = [entry];
    store.enqueue = assert.fail;
    store.replaceConflict = assert.fail;
    let adopted = null;
    store.adoptConflict = async (...args) => {
      adopted = args;
      store.items = [];
    };
    let stateReads = 0;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.equal(url, `/api/resources/${resource.id}/state`);
      stateReads++;
      return Response.json({
        resourceId: resource.id,
        revision: resource.revision,
        payload: resource,
        deleted: false,
      });
    };

    await f.session.restoreCollection(resource.id, "box");

    assert.equal(stateReads, 1);
    if (entry) {
      assert.equal(adopted.length, 4);
      assert.deepEqual(adopted[0], entry);
      assert.deepEqual(adopted[1], {
        resourceId: resource.id,
        revision: resource.revision,
        payload: resource,
      });
      assert.equal(adopted[2], false);
      assert.equal(adopted[3], null);
    } else assert.equal(adopted, null);
  }
});

test("restore rejects expired, unauthorized or malformed state responses without writing", async () => {
  const resource = {
    schemaVersion: 1,
    revision: 2,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Restorable",
  };
  const otherId = crypto.randomUUID();
  const valid = {
    resourceId: resource.id,
    revision: resource.revision,
    payload: resource,
    deleted: true,
  };
  const cases = [
    { status: 401, error: /session unavailable/, hidden: true },
    { status: 403, error: /session unavailable/, hidden: true },
    { status: 404, error: /collection unavailable/ },
    { status: 410, error: /collection expired/ },
    { value: null, error: /invalid resource state/ },
    { value: [], error: /invalid resource state/ },
    { value: { ...valid, deleted: "true" }, error: /invalid resource state/ },
    {
      value: { ...valid, resourceId: otherId },
      error: /invalid resource state/,
    },
    { value: { ...valid, revision: 3 }, error: /invalid resource state/ },
    {
      value: { ...valid, payload: { ...resource, id: otherId } },
      error: /invalid resource state/,
    },
    {
      value: { ...valid, payload: { ...resource, revision: 3 } },
      error: /invalid resource state/,
    },
    { kind: "party", value: valid, error: /invalid resource state/ },
  ];
  for (const item of cases) {
    const f = fixture();
    await f.session.tick();
    const store = f.stores[0];
    store.enqueue = assert.fail;
    store.replaceConflict = assert.fail;
    store.adoptConflict = assert.fail;
    let stateReads = 0;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.equal(url, `/api/resources/${resource.id}/state`);
      stateReads++;
      return item.status
        ? new Response(null, { status: item.status })
        : Response.json(item.value);
    };

    await assert.rejects(
      f.session.restoreCollection(resource.id, item.kind ?? "box"),
      item.error,
    );
    assert.equal(stateReads, 1);
    assert.deepEqual(store.items, []);
    assert.equal(f.session.owner, item.hidden ? null : "alice");
  }
});

test("restore refuses owner or generation changes while state is in flight", async () => {
  for (const change of ["owner", "generation"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 1,
      id: crypto.randomUUID(),
      kind: "box",
      name: "In flight",
    };
    const store = f.stores[0];
    store.enqueue = assert.fail;
    let release;
    let started;
    const waiting = new Promise((resolve) => {
      started = resolve;
    });
    f.session.request = async (url) => {
      assert.equal(url, `/api/resources/${resource.id}/state`);
      started();
      return new Promise((resolve) => {
        release = () =>
          resolve(
            Response.json({
              resourceId: resource.id,
              revision: resource.revision,
              payload: resource,
              deleted: true,
            }),
          );
      });
    };

    const pending = f.session.restoreCollection(resource.id, "box");
    await waiting;
    if (change === "owner") f.session.owner = "bob";
    else f.session.hide();
    release();
    await assert.rejects(pending, /session changed/);
    assert.deepEqual(store.items, []);
  }
});

test("restore retries a 409 only after adopting latest trash state", async () => {
  const f = fixture();
  await f.session.tick();
  const local = {
    schemaVersion: 1,
    revision: 1,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Local",
  };
  const remote = { ...local, revision: 3, name: "Remote" };
  const store = f.stores[0];
  store.enqueue = async (entry) =>
    store.items.push({
      ...entry,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  const tokens = [crypto.randomUUID(), crypto.randomUUID()];
  const leaseTokens = [];
  const posts = [];
  let phase = 1;
  let stateReads = 0;
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/state")) {
      stateReads++;
      return Response.json({
        resourceId: local.id,
        revision: phase === 1 ? local.revision : remote.revision,
        payload: phase === 1 ? local : remote,
        deleted: true,
      });
    }
    const body = JSON.parse(options.body);
    if (url.endsWith("/lease")) {
      leaseTokens.push(body.previousToken);
      return Response.json({ token: tokens[phase - 1] });
    }
    assert.equal(url, `/api/resources/${local.id}/restore`);
    posts.push(body);
    if (phase === 1) return new Response(null, { status: 409 });
    return Response.json({ resourceId: local.id, revision: 4 });
  };

  await f.session.restoreCollection(local.id, "box");
  assert.equal(store.items.length, 1);
  assert.equal(store.items[0].status, "conflict");
  const rejected = structuredClone(store.items[0]);
  phase = 2;
  let adopted;
  store.adoptConflict = async (...args) => {
    adopted = args;
    store.items = [];
  };

  await f.session.restoreCollection(local.id, "box");

  assert.equal(stateReads, 2);
  assert.deepEqual(leaseTokens, [null, rejected.leaseToken]);
  assert.deepEqual(adopted, [
    rejected,
    { resourceId: local.id, revision: 3, payload: remote },
    true,
    null,
  ]);
  assert.equal(posts.length, 2);
  assert.equal(posts[0].baseRevision, 1);
  assert.equal(posts[1].baseRevision, 3);
  assert.equal(posts[1].leaseToken, tokens[1]);
  assert.deepEqual(store.items, []);
});

test("blocked restore is adopted after a verified trashed state", async () => {
  const f = fixture();
  await f.session.tick();
  const resource = {
    schemaVersion: 1,
    revision: 4,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Remote trash",
  };
  const entry = {
    schemaVersion: 2,
    operation: "restore",
    resourceId: resource.id,
    baseRevision: 1,
    mutationId: crypto.randomUUID(),
    leaseToken: crypto.randomUUID(),
    payload: { ...resource, revision: 1 },
    status: "blocked",
    attempts: 0,
    nextAttemptAt: 0,
  };
  const store = f.stores[0];
  store.items = [entry];
  store.enqueue = async (mutation) =>
    store.items.push({
      ...mutation,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  const token = crypto.randomUUID();
  let adopted;
  store.adoptConflict = async (...args) => {
    adopted = args;
    store.items = [];
  };
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/state"))
      return Response.json({
        resourceId: resource.id,
        revision: resource.revision,
        payload: resource,
        deleted: true,
      });
    if (url.endsWith("/lease")) {
      assert.deepEqual(JSON.parse(options.body), {
        previousToken: entry.leaseToken,
      });
      return Response.json({ token });
    }
    assert.equal(url, `/api/resources/${resource.id}/restore`);
    assert.equal(JSON.parse(options.body).baseRevision, resource.revision);
    return Response.json({ resourceId: resource.id, revision: 5 });
  };

  await f.session.restoreCollection(resource.id, "box");

  assert.deepEqual(adopted, [
    entry,
    { resourceId: resource.id, revision: 4, payload: resource },
    true,
    null,
  ]);
  assert.deepEqual(store.items, []);
});

test("restore skips pending work and never withdraws conflicts for other operations", async () => {
  for (const operation of ["restore", "edit", "trash"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 2,
      id: crypto.randomUUID(),
      kind: "box",
      name: "Existing",
    };
    const entry = {
      schemaVersion: operation === "edit" ? 3 : 2,
      operation,
      resourceId: resource.id,
      baseRevision: resource.revision,
      mutationId: crypto.randomUUID(),
      leaseToken: operation === "edit" ? null : crypto.randomUUID(),
      payload: resource,
      status: operation === "restore" ? "pending" : "conflict",
      attempts: 0,
      nextAttemptAt: operation === "restore" ? Number.MAX_SAFE_INTEGER : 0,
    };
    const store = f.stores[0];
    store.items = [entry];
    const original = structuredClone(store.items);
    store.enqueue = assert.fail;
    store.replaceConflict = assert.fail;
    store.adoptConflict = assert.fail;
    let stateReads = 0;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (url.endsWith("/state")) stateReads++;
      throw new Error("unexpected request");
    };

    if (operation === "restore") {
      await f.session.restoreCollection(resource.id, "box");
      assert.deepEqual(store.items, original);
    } else {
      await assert.rejects(
        f.session.restoreCollection(resource.id, "box"),
        /local resource has unsynced request/,
      );
      assert.deepEqual(store.items, original);
    }
    assert.equal(stateReads, 0);
  }
});

test("restore refuses a local or state revision different from the displayed history item", async () => {
  for (const mode of ["local", "state"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 1,
      id: crypto.randomUUID(),
      kind: "box",
      name: "Shown",
    };
    const store = f.stores[0];
    if (mode === "local")
      store.collectionEntries = async () => [
        { resourceId: resource.id, status: "trashed", payload: resource },
      ];
    store.enqueue = assert.fail;
    const requests = [];
    f.session.request = async (url) => {
      requests.push(url);
      assert.equal(url, `/api/resources/${resource.id}/state`);
      return Response.json({
        resourceId: resource.id,
        revision: 3,
        payload: { ...resource, revision: 3 },
        deleted: true,
      });
    };

    await assert.rejects(
      f.session.restoreCollection(resource.id, "box", 2),
      /resource revision changed/,
    );
    assert.deepEqual(requests, [`/api/resources/${resource.id}/state`]);
    assert.deepEqual(store.items, []);
  }
});

test("restore uses the state payload matching the displayed revision after a stale local tombstone", async () => {
  const f = fixture();
  await f.session.tick();
  const local = {
    schemaVersion: 1,
    revision: 1,
    id: crypto.randomUUID(),
    kind: "box",
    name: "Local",
  };
  const remote = { ...local, revision: 3, name: "Shown remote" };
  const store = f.stores[0];
  store.collectionEntries = async () => [
    { resourceId: local.id, status: "trashed", payload: local },
  ];
  store.enqueue = async (entry) =>
    store.items.push({
      ...entry,
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  const lease = crypto.randomUUID();
  let stateReads = 0;
  let posted;
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/state")) {
      stateReads++;
      return Response.json({
        resourceId: local.id,
        revision: remote.revision,
        payload: remote,
        deleted: true,
      });
    }
    if (url.endsWith("/lease")) return Response.json({ token: lease });
    posted = JSON.parse(options.body);
    return Response.json({ resourceId: local.id, revision: 4 });
  };

  await f.session.restoreCollection(local.id, "box", remote.revision);

  assert.equal(stateReads, 1);
  assert.equal(posted.baseRevision, 3);
  assert.equal(posted.leaseToken, lease);
  assert.deepEqual(store.items, []);
});

test("restore reconciliation clears only a matching live restore conflict", async () => {
  for (const mode of ["live", "trash", "pending", "edit"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 4,
      id: crypto.randomUUID(),
      kind: "box",
      name: "Review",
    };
    const entry = {
      schemaVersion: 2,
      operation: mode === "edit" ? "edit" : "restore",
      resourceId: resource.id,
      baseRevision: 3,
      mutationId: crypto.randomUUID(),
      leaseToken: crypto.randomUUID(),
      payload: { ...resource, revision: 3 },
      status: mode === "pending" ? "pending" : "conflict",
      attempts: 0,
      nextAttemptAt: 0,
    };
    const store = f.stores[0];
    store.items = [structuredClone(entry)];
    let adopted = null;
    store.adoptConflict = async (...args) => {
      adopted = args;
      store.items = [];
    };
    let stateReads = 0;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.equal(url, `/api/resources/${resource.id}/state`);
      stateReads++;
      return Response.json({
        resourceId: resource.id,
        revision: 5,
        payload: { ...resource, revision: 5 },
        deleted: mode === "trash",
      });
    };

    const reconciled = await f.session.reconcileRestoreConflict(
      resource.id,
      "box",
    );
    await f.session.syncing;
    assert.deepEqual(
      reconciled,
      mode === "live" ? { ...resource, revision: 5 } : false,
    );

    if (mode === "live") {
      assert.deepEqual(adopted, [
        entry,
        {
          resourceId: resource.id,
          revision: 5,
          payload: { ...resource, revision: 5 },
        },
        false,
        null,
      ]);
      assert.deepEqual(store.items, []);
    } else {
      assert.equal(adopted, null);
      assert.deepEqual(store.items, [entry]);
    }
    assert.equal(stateReads, ["live", "trash"].includes(mode) ? 1 : 0);
  }
});

test("restore reconciliation checks authoritative state without a local record", async () => {
  for (const deleted of [false, true]) {
    const f = fixture();
    await f.session.tick();
    const resource = battleResource();
    const store = f.stores[0];
    store.collectionEntries = async () => [];
    store.items = [];
    store.reconcileRestoredCollection = async () => {
      throw new Error("unexpected local write");
    };
    let stateReads = 0;
    f.session.request = async (url) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.equal(url, `/api/resources/${resource.id}/state`);
      stateReads++;
      return Response.json({
        resourceId: resource.id,
        revision: resource.revision,
        payload: resource,
        deleted,
      });
    };

    assert.deepEqual(
      await f.session.reconcileRestoreConflict(resource.id, "battle"),
      deleted ? false : resource,
    );
    assert.equal(stateReads, 1);
    f.session.hide();
  }
});

test("restore reconciliation refreshes a stale synced battle before deleting it again", async () => {
  const f = fixture();
  await f.session.tick();
  const local = battleResource();
  const server = { ...local, revision: 4 };
  const store = f.stores[0];
  let row = { resourceId: local.id, status: "synced", payload: local };
  store.collectionEntries = async (kind) => {
    assert.equal(kind, "battle");
    return [row];
  };
  let reconciled;
  store.reconcileRestoredCollection = async (state, entries, expected) => {
    reconciled = { state, entries, expected };
    row = { resourceId: local.id, status: "synced", payload: state.payload };
  };
  store.rememberBattle = async () => {
    assert.deepEqual(row, {
      resourceId: local.id,
      status: "synced",
      payload: server,
    });
    return row.payload;
  };
  const lease = crypto.randomUUID();
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/state"))
      return Response.json({
        resourceId: local.id,
        revision: server.revision,
        payload: server,
        deleted: false,
      });
    if (url === `/api/resources/${local.id}` && options.method === undefined)
      return Response.json({
        resourceId: local.id,
        revision: server.revision,
        payload: server,
      });
    if (url.endsWith("/lease")) return Response.json({ token: lease });
    assert.equal(url, `/api/resources/${local.id}/trash`);
    assert.equal(JSON.parse(options.body).baseRevision, server.revision);
    return Response.json({
      resourceId: local.id,
      revision: server.revision + 1,
    });
  };

  assert.deepEqual(
    await f.session.reconcileRestoreConflict(local.id, "battle"),
    server,
  );
  await f.session.syncing;
  assert.deepEqual(reconciled.expected, {
    resourceId: local.id,
    status: "synced",
    payload: local,
  });
  const draft = await f.session.restoreCloudBattle(local.id);
  assert.equal(draft.revision, server.revision);
  await f.session.trashCollection(draft);
  assert.equal(
    store.items.find((item) => item.operation === "trash")?.baseRevision,
    server.revision,
  );
  f.session.hide();
});

test("restore reconciliation refetches state after its local snapshot changes", async () => {
  const f = fixture();
  await f.session.tick();
  const resource = battleResource();
  const store = f.stores[0];
  store.collectionEntries = async () => [
    {
      resourceId: resource.id,
      status: "trashed",
      payload: resource,
    },
  ];
  store.reconcileRestoredCollection = async () => false;
  let stateReads = 0;
  f.session.request = async (url) => {
    assert.equal(url, `/api/resources/${resource.id}/state`);
    stateReads++;
    return Response.json({
      resourceId: resource.id,
      revision: resource.revision + stateReads,
      payload: { ...resource, revision: resource.revision + stateReads },
      deleted: stateReads > 1,
    });
  };

  assert.equal(
    await f.session.reconcileRestoreConflict(resource.id, "battle"),
    false,
  );
  assert.equal(stateReads, 2);
  f.session.hide();
});

test("new collections persist before network, all kinds send the saved payload and accept revision zero", async () => {
  for (const kind of ["individual", "box", "party"]) {
    const f = fixture();
    const id = crypto.randomUUID();
    const resource = {
      schemaVersion: 1,
      revision: 0,
      id,
      kind,
      ...(kind === "individual"
        ? { build: { ...payload, id }, memo: "saved", boxId: null }
        : kind === "box"
          ? { name: "Box" }
          : {
              name: "Party",
              rulesetId: "synthetic",
              dataVersion: "synthetic-v1",
              engineVersion: "m02-v2",
              slots: Array(6).fill(null),
            }),
    };
    await assert.rejects(
      f.session.createCollection(resource),
      /session unavailable/,
    );
    await f.session.tick();
    const store = f.stores[0];
    store.enqueue = async (entry) => {
      assert.equal(f.sends(), 0);
      store.items.push({
        ...entry,
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
      });
    };
    const sent = [];
    f.session.request = async (url, options) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      assert.equal(url, "/api/resources");
      assert.equal(store.items.length, 1);
      assert.equal(options.method, "POST");
      sent.push(JSON.parse(options.body));
      return Response.json({ resourceId: id, revision: 0 }, { status: 201 });
    };
    await f.session.createCollection(resource);
    await f.session.syncing;
    assert.deepEqual(sent, [resource]);
    assert.equal(store.items.length, 0);
    assert.equal(f.notifications.at(-1).pending, 0);
    await assert.rejects(
      f.session.createCollection({ ...resource, revision: 1 }),
    );
  }
});

test("lost create responses reconcile only identical owner-scoped revision-zero resources, keeping collisions", async () => {
  for (const mode of [
    "same",
    "changed",
    "advanced",
    "identity",
    "404",
    "410",
    "401",
    "403",
    "503",
    "logout",
  ]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: "saved",
    };
    const store = f.stores[0];
    store.enqueue = async (entry) =>
      store.items.push({
        ...entry,
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
      });
    let posts = 0;
    const urls = [];
    f.session.request = async (url, options) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      urls.push(url);
      assert.equal(options.credentials, "same-origin");
      assert.equal(options.cache, "no-store");
      if (url === "/api/resources") {
        assert.deepEqual(JSON.parse(options.body), resource);
        if (++posts === 1) throw new Error("response lost after commit");
        return new Response(null, { status: 409 });
      }
      assert.equal(url, `/api/resources/${resource.id}`);
      if (/^\d+$/.test(mode))
        return new Response(null, { status: Number(mode) });
      if (mode === "logout") f.session.hide();
      return Response.json({
        resourceId: mode === "identity" ? crypto.randomUUID() : resource.id,
        revision: mode === "advanced" ? 1 : 0,
        payload: {
          ...resource,
          ...(mode === "changed" ? { name: "different" } : {}),
          ...(mode === "advanced" ? { revision: 1 } : {}),
        },
      });
    };
    await f.session.createCollection(resource);
    await f.session.syncing;
    const original = structuredClone(store.items[0]);
    assert.equal(original.status, "pending");
    store.items[0].nextAttemptAt = 0;
    await f.session.tick();
    assert.equal(posts, 2);
    assert.equal(urls.length, 3);
    if (mode === "same") assert.equal(store.items.length, 0);
    else {
      assert.equal(
        store.items[0].status,
        ["401", "403", "logout", "503"].includes(mode) ? "pending" : "conflict",
      );
      assert.equal(store.items[0].mutationId, original.mutationId);
      assert.deepEqual(store.items[0].payload, resource);
    }
    if (["401", "403", "logout"].includes(mode))
      assert.equal(f.session.owner, null);
  }
});

test("create collisions with existing Builds persist conflicts and allow repair or withdrawal", async () => {
  for (const discard of [false, true]) {
    const f = fixture();
    await f.session.tick();
    const store = f.stores[0];
    const local = {
      schemaVersion: 1,
      revision: 0,
      id: payload.id,
      kind: "box",
      name: "New box",
    };
    store.items = [
      {
        ...f.entry,
        schemaVersion: 2,
        operation: "create",
        leaseToken: null,
        payload: local,
      },
    ];
    const server = { ...payload, revision: 0 };
    let posts = 0;
    f.session.request = async (url, options) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (url === "/api/resources") {
        assert.equal(options.method, "POST");
        assert.deepEqual(JSON.parse(options.body), local);
        posts++;
        return new Response(null, { status: 409 });
      }
      assert.equal(url, `/api/resources/${local.id}`);
      return Response.json({
        resourceId: local.id,
        revision: 0,
        payload: server,
      });
    };
    await f.session.tick();
    assert.equal(store.items[0].status, "conflict");
    assert.equal(store.items[0].httpStatus, 409);
    assert.deepEqual(store.items[0].payload, local);
    assert.equal(f.notifications.at(-1).pending, 0);
    assert.equal(f.notifications.at(-1).conflicts, 1);
    await f.session.tick();
    assert.equal(posts, 1);
    const [report] = await f.session.collectionOperationConflicts();
    assert.deepEqual(report.local, local);
    assert.deepEqual(report.server.payload, server);
    const expected = structuredClone(store.items[0]);
    store.discardCreateConflict = async (entry) => {
      assert.deepEqual(entry, expected);
      store.items = [];
    };
    store.replaceConflict = async (id, replacement, entry) => {
      assert.equal(id, expected.mutationId);
      assert.deepEqual(entry, expected);
      store.items = [{ ...replacement, status: "pending" }];
    };
    const repaired = { ...local, id: crypto.randomUUID() };
    f.session.request = async (url) => {
      assert.equal(url, "/api/me");
      return new Response(null, { status: 503 });
    };
    await f.session.resolveCreateConflict(report, discard ? null : repaired);
    await f.session.syncing;
    assert.equal(
      f.notifications.filter((value) => value.status === "ready").at(-1)
        .conflicts,
      0,
    );
    assert.equal(store.items.length, discard ? 0 : 1);
    if (!discard) {
      assert.deepEqual(store.items[0].payload, repaired);
      assert.equal(store.items[0].operation, "create");
      assert.notEqual(store.items[0].mutationId, expected.mutationId);
    }
  }
});

test("failed local creation and session change retain input and never send a creation", async () => {
  for (const mode of ["failure", "logout"]) {
    const f = fixture();
    await f.session.tick();
    const resource = {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: "input",
    };
    const before = structuredClone(resource);
    f.stores[0].enqueue = async () => {
      if (mode === "failure") throw new Error("IDB commit failed");
      f.session.hide();
    };
    await assert.rejects(
      f.session.createCollection(resource),
      mode === "failure" ? /IDB commit failed/ : /session changed/,
    );
    assert.equal(f.sends(), 0);
    assert.deepEqual(resource, before);
  }
});

test("collection discovery validates pagination without granting edit capabilities", async () => {
  const f = fixture();
  await assert.rejects(
    () => f.session.listCollection("box"),
    /session unavailable/,
  );
  await f.session.tick();
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "box",
    name: "Box",
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  const missingNameItem = {
    ...item,
    payload: {
      schemaVersion: resource.schemaVersion,
      revision: resource.revision,
      id: resource.id,
      kind: resource.kind,
    },
  };
  let page = { items: [item], nextCursor: "v1.a+/=" };
  let requested;
  f.session.request = async (url, options) => {
    requested = url;
    assert.equal(
      new Headers(options.headers).get("X-Expected-Owner"),
      f.session.owner,
    );
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    return Response.json(page);
  };
  const loaded = await f.session.listCollection("box");
  assert.equal(requested, "/api/resources?kind=box");
  assert.equal("restarted" in loaded, false);
  assert.equal(Object.isFrozen(loaded.items[0].payload), true);
  await assert.rejects(
    () => f.session.saveCollection(loaded.items[0], resource),
    /verified build/,
  );
  page = { items: [], nextCursor: null };
  assert.deepEqual(await f.session.listCollection("box", "v1.a+/="), page);
  assert.equal(requested, "/api/resources?kind=box&cursor=v1.a%2B%2F%3D");
  for (const invalid of [
    { items: [item, item], nextCursor: null },
    { items: [{ ...item, revision: 1 }], nextCursor: null },
    { items: [{ ...item, resourceId: crypto.randomUUID() }], nextCursor: null },
    { items: [missingNameItem], nextCursor: null },
    { items: Array(51).fill(item), nextCursor: null },
    { items: null, nextCursor: null },
    { items: [], nextCursor: 1 },
    { items: [], nextCursor: "x".repeat(2049) },
  ]) {
    page = invalid;
    await assert.rejects(() => f.session.listCollection("box"));
  }
  page = { items: [], nextCursor: "v1.same" };
  await assert.rejects(
    () => f.session.listCollection("box", "v1.same"),
    /invalid collection page/,
  );
  for (const kind of [null, "build", "unknown"])
    await assert.rejects(() => f.session.listCollection(kind), /invalid kind/);
  for (const cursor of ["", 1, "x".repeat(2049)])
    await assert.rejects(
      () => f.session.listCollection("box", cursor),
      /invalid cursor/,
    );
});

function boxPage(nextCursor = null) {
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "box",
    name: "Box",
  };
  const item = { resourceId: resource.id, revision: 0, payload: resource };
  return { items: [item], nextCursor };
}

test("先頭の再取得に失敗しても旧一覧の破棄を通知する", async () => {
  for (const cursor of ["legacy", "v1.old"]) {
    const { session } = fixture();
    await session.tick();
    let cleared = false;
    session.request = async (path) => {
      if (path.includes("cursor=")) return new Response(null, { status: 400 });
      assert.equal(cleared, true);
      if (cursor === "legacy") throw new Error("offline");
      return new Response(null, { status: 503 });
    };
    await assert.rejects(
      session.listCollection("party", cursor, undefined, () => {
        cleared = true;
      }),
      /offline|collection unavailable/,
    );
    assert.equal(cleared, true);
  }
});

test("collection discovery restarts legacy and rejected cursors only from the first page", async () => {
  const page = boxPage("v1.next");
  const item = page.items[0];
  const first = "/api/resources?kind=box";
  const rejected = `${first}&cursor=v1.rejected`;
  const cases = [
    {
      cursor: "legacy-owner-alice",
      responses: [page],
      paths: [first],
    },
    {
      cursor: "v1.rejected",
      responses: [400, page],
      paths: [rejected, first],
    },
    {
      cursor: null,
      responses: [400],
      paths: [first],
      error: /collection unavailable/,
    },
    {
      cursor: "v1.rejected",
      responses: [400, 400],
      paths: [rejected, first],
      error: /collection unavailable/,
    },
    {
      cursor: "v1.rejected",
      responses: [400, { items: [item, item], nextCursor: null }],
      paths: [rejected, first],
      error: /invalid collection/,
    },
    {
      cursor: "v1.rejected",
      responses: [400, { ...page, nextCursor: "v1.rejected" }],
      paths: [rejected, first],
      error: /invalid collection page/,
    },
  ];
  for (const { cursor, responses, paths, error } of cases) {
    const f = fixture();
    await f.session.tick();
    const requests = [];
    f.session.request = async (url, options) => {
      assert.equal(
        new Headers(options.headers).get("X-Expected-Owner"),
        f.session.owner,
      );
      requests.push(url);
      const next = responses.shift();
      return typeof next === "number"
        ? new Response(null, { status: next })
        : Response.json(next);
    };
    if (error)
      await assert.rejects(
        () => f.session.listCollection("box", cursor),
        error,
      );
    else {
      const result = await f.session.listCollection("box", cursor);
      assert.deepEqual(result, { ...page, restarted: true });
      assert.deepEqual(Object.keys(result), [
        "items",
        "nextCursor",
        "restarted",
      ]);
      assert.equal(Object.isFrozen(result), true);
    }
    assert.deepEqual(requests, paths);
    if (typeof cursor === "string" && !cursor.startsWith("v1."))
      assert.equal(
        requests.some((url) => url.includes(cursor)),
        false,
      );
  }
});

function historyBattle() {
  return finishBattle(battleResource(), {
    outcome: "win",
    reason: "",
    tags: [],
    memo: "",
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
}

function historyPage(payloads, nextCursor = null) {
  return Response.json({
    items: payloads.map((payload) => ({
      resourceId: payload.id,
      revision: payload.revision,
      payload,
    })),
    nextCursor,
  });
}

function historyImportJson(count) {
  return JSON.stringify({
    schemaVersion: 1,
    kind: "history-export",
    battles: Array.from({ length: count }, historyBattle),
  });
}

test("history rebuilds after one restart and rejects duplicates, cycles, and repeated restarts", async () => {
  const [old, fresh, tail] = Array.from({ length: 3 }, historyBattle);
  const restarted = (nextCursor, rest = []) => [
    historyPage([old], "v1.rejected"),
    400,
    historyPage([fresh], nextCursor),
    ...rest,
  ];
  const cases = [
    {
      responses: [
        historyPage([old], "v1.first"),
        historyPage([], "v1.rejected"),
        400,
        historyPage([fresh], "v1.first"),
        historyPage([tail]),
      ],
      ids: [fresh.id, tail.id],
    },
    {
      responses: restarted("v1.next", [historyPage([tail])]),
      ids: [fresh.id, tail.id],
    },
    {
      responses: restarted("v1.duplicate", [historyPage([fresh])]),
      error: /duplicate history item/,
    },
    {
      responses: restarted("v1.first", [
        historyPage([tail], "v1.second"),
        historyPage([], "v1.first"),
      ]),
      error: /repeated history cursor/,
    },
    {
      responses: restarted("v1.second", [400]),
      error: /repeated history restart/,
    },
  ];
  for (const { responses, ids, error } of cases) {
    const { session } = fixture();
    await session.tick();
    session.request = async () => {
      const next = responses.shift();
      return typeof next === "number"
        ? new Response(null, { status: next })
        : next;
    };
    if (error) await assert.rejects(session.searchHistory(), error);
    else {
      const result = await session.searchHistory();
      assert.deepEqual(
        new Set(result.map((battle) => battle.id)),
        new Set(ids),
      );
    }
    assert.equal(responses.length, 0);
  }
});

test("ゴミ箱履歴は全ページから終了済みの本人対戦だけを日時降順で返す", async () => {
  const f = fixture();
  await f.session.tick();
  const old = historyBattle();
  old.startedAt = "2026-12-05T00:00:00.000Z";
  const fresh = historyBattle();
  const active = battleResource();
  const responses = [
    historyPage([old, active], "v1.next"),
    historyPage([fresh]),
  ];
  const paths = [];
  const controller = new AbortController();
  f.session.request = async (url, options) => {
    paths.push(url);
    assert.equal(
      new Headers(options.headers).get("X-Expected-Owner"),
      f.session.owner,
    );
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.signal.aborted, false);
    return responses.shift();
  };
  const result = await f.session.listTrashHistory(controller.signal);
  assert.deepEqual(paths, [
    "/api/resources/trash?kind=battle",
    "/api/resources/trash?kind=battle&cursor=v1.next",
  ]);
  assert.deepEqual(
    result.map((battle) => battle.id),
    [fresh.id, old.id],
  );
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result[0].result.tags));
  assert.deepEqual(responses, []);
  f.session.request = async () => historyPage([]);
  assert.deepEqual(await f.session.listTrashHistory(), []);
});

test("ゴミ箱履歴は先頭への再取得を一度だけ行い、重複と循環を拒否する", async () => {
  const [first, second, third] = Array.from({ length: 3 }, historyBattle);
  const cases = [
    {
      responses: [historyPage([first], "v1.next"), 503],
      error: /collection unavailable/,
    },
    {
      responses: [
        historyPage([first], "v1.first"),
        400,
        historyPage([second], "v1.next"),
        historyPage([third]),
      ],
      ids: [second.id, third.id],
    },
    {
      responses: [historyPage([first], "v1.next"), historyPage([first])],
      error: /duplicate history item/,
    },
    {
      responses: [
        historyPage([first], "v1.first"),
        historyPage([second], "v1.second"),
        historyPage([third], "v1.first"),
      ],
      error: /repeated history cursor/,
    },
    {
      responses: [
        historyPage([first], "v1.first"),
        400,
        historyPage([second], "v1.second"),
        400,
      ],
      error: /repeated history restart/,
    },
  ];
  for (const { responses, ids, error } of cases) {
    const f = fixture();
    await f.session.tick();
    f.session.request = async (url) => {
      assert.ok(url.startsWith("/api/resources/trash?kind=battle"));
      const next = responses.shift();
      return typeof next === "number"
        ? new Response(null, { status: next })
        : next;
    };
    if (error) await assert.rejects(f.session.listTrashHistory(), error);
    else {
      const result = await f.session.listTrashHistory();
      assert.deepEqual(
        new Set(result.map((battle) => battle.id)),
        new Set(ids),
      );
    }
    assert.deepEqual(responses, []);
  }
});

test("ゴミ箱履歴は取得中にセッションが変わると破棄する", async () => {
  const f = fixture();
  await f.session.tick();
  const delayed = Promise.withResolvers();
  let signal;
  f.session.request = async (url, options) => {
    assert.equal(url, "/api/resources/trash?kind=battle");
    signal = options.signal;
    return delayed.promise;
  };
  const pending = f.session.listTrashHistory();
  f.session.hide();
  delayed.resolve(historyPage([historyBattle()]));
  await assert.rejects(pending, /session changed/);
  assert.ok(signal.aborted);
});

test("history rejects broken continuations without changing the source", async () => {
  const { session } = fixture();
  await assert.rejects(session.searchHistory(), /session unavailable/);
  await session.tick();
  const payload = finishBattle(battleResource(), {
    outcome: "win",
    reason: "",
    tags: ["初戦"],
    memo: "",
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
  const original = structuredClone(payload);
  const items = [{ resourceId: payload.id, revision: 0, payload }];
  const page = (items, nextCursor = null) => ({
    ok: true,
    json: async () => ({ items, nextCursor }),
  });
  session.request = async () => page(items);
  const matches = await session.searchHistory({ tag: "初戦" });
  assert.ok(Object.isFrozen(matches));
  const [match] = matches;
  assert.notEqual(match, payload);
  assert.ok(Object.isFrozen(match.result.tags));
  await assert.rejects(session.searchHistory({ from: "bad" }), /Invalid date/);
  const id = crypto.randomUUID();
  const missingResult = {
    resourceId: id,
    revision: payload.revision,
    payload: { ...payload, id, result: null },
  };
  for (const [expected, ...tail] of [
    [/collection unavailable/, new Response(null, { status: 503 })],
    [
      { name: "TypeError", message: "Invalid domain input" },
      page([missingResult]),
    ],
    [/duplicate history item/, page(items)],
    [/repeated history cursor/, page([], "v1.second"), page([], "v1.first")],
  ]) {
    const pages = [page(items, "v1.first"), ...tail];
    session.request = async () => pages.shift() ?? page([]);
    await assert.rejects(session.searchHistory(), expected);
    assert.equal(pages.length, 0);
  }
  assert.deepEqual(payload, original);
});

test("履歴取込は検査済みの生JSONを一度だけ送り、凍結した結果を返す", async () => {
  const f = fixture();
  await f.session.tick();
  const text = historyImportJson(2);
  const resourceIds = [crypto.randomUUID(), crypto.randomUUID()];
  let calls = 0;
  f.session.request = async (url, options) => {
    calls++;
    assert.equal(url, "/api/history/import");
    assert.equal(options.method, "POST");
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(options.headers["Content-Type"], "application/json");
    assert.equal(options.headers["X-Expected-Owner"], f.session.owner);
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.body, text);
    return Response.json({ imported: 2, resourceIds, ignored: true });
  };
  const result = await f.session.importHistory(text);
  assert.equal(calls, 1);
  assert.deepEqual(result, { imported: 2, resourceIds });
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.resourceIds));
  assert.notEqual(result.resourceIds, resourceIds);
  f.session.hide();
});

test("履歴取込は空の履歴も件数を保って受け付ける", async () => {
  const f = fixture();
  await f.session.tick();
  const text = historyImportJson(0);
  f.session.request = async (url, options) => {
    assert.equal(url, "/api/history/import");
    assert.equal(options.body, text);
    return Response.json({ imported: 0, resourceIds: [] });
  };
  const result = await f.session.importHistory(text);
  assert.deepEqual(result, { imported: 0, resourceIds: [] });
  assert.ok(Object.isFrozen(result));
  assert.ok(Object.isFrozen(result.resourceIds));
  f.session.hide();
});

test("履歴取込はセッション確認より先にJSON全体を検査する", async () => {
  const f = fixture();
  f.session.request = () => assert.fail("invalid input must not write");
  await assert.rejects(f.session.importHistory("{"), SyntaxError);
  await assert.rejects(
    f.session.importHistory(
      JSON.stringify({
        schemaVersion: 1,
        kind: "history-export",
        battles: [battleResource()],
      }),
    ),
    /Unfinished battle/,
  );
  await assert.rejects(
    f.session.importHistory(historyImportJson(1)),
    /session unavailable/,
  );
  assert.equal(f.stores.length, 0);
});

test("履歴取込は保存前のHTTP拒否を再送せず同じエラーで返す", async () => {
  for (const status of [400, 409]) {
    const f = fixture();
    await f.session.tick();
    let calls = 0;
    f.session.request = async () => {
      calls++;
      return new Response(null, { status });
    };
    await assert.rejects(
      f.session.importHistory(historyImportJson(1)),
      /history import unavailable/,
    );
    assert.equal(calls, 1);
    assert.equal(f.session.owner, "alice");
    assert.equal(f.session.editing, false);
    f.session.hide();
  }
});

test("履歴取込は5xx応答を保存結果不明として返す", async () => {
  for (const status of [500, 502, 503]) {
    const f = fixture();
    await f.session.tick();
    let calls = 0;
    f.session.request = async () => {
      calls++;
      return new Response(null, { status });
    };
    await assert.rejects(
      f.session.importHistory(historyImportJson(1)),
      (error) => {
        assert.equal(error.name, "HistoryImportOutcomeUnknownError");
        assert.match(error.message, /history import unavailable/);
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.equal(f.session.owner, "alice");
    assert.equal(f.session.editing, false);
    f.session.hide();
  }
});

test("履歴取込は送信後の通信例外を保存結果不明として返す", async () => {
  const f = fixture();
  await f.session.tick();
  f.session.request = async () => {
    throw new Error("connection lost");
  };
  await assert.rejects(
    f.session.importHistory(historyImportJson(1)),
    (error) => {
      assert.equal(error.name, "HistoryImportOutcomeUnknownError");
      assert.match(error.message, /history import outcome unknown/);
      return true;
    },
  );
  assert.equal(f.session.owner, "alice");
  assert.equal(f.session.editing, false);
  f.session.hide();
});

test("履歴取込は認証失効時にセッションを非表示にする", async () => {
  for (const status of [401, 403]) {
    const f = fixture();
    await f.session.tick();
    let calls = 0;
    f.session.request = async () => {
      calls++;
      return new Response(null, { status });
    };
    await assert.rejects(
      f.session.importHistory(historyImportJson(1)),
      /session unavailable/,
    );
    assert.equal(calls, 1);
    assert.equal(f.session.owner, null);
    assert.equal(f.stores[0].closed, true);
    assert.equal(f.session.editing, false);
    assert.equal(f.notifications.at(-1).status, "signed_out");
    f.session.hide();
  }
});

test("履歴取込は不正または不一致の成功応答を拒否する", async () => {
  const first = crypto.randomUUID();
  const second = crypto.randomUUID();
  const responses = [
    new Response("{", { status: 200 }),
    Response.json(null),
    Response.json([]),
    Response.json({ imported: 1, resourceIds: [first, second] }),
    Response.json({ imported: 2, resourceIds: [first] }),
    Response.json({ imported: 2, resourceIds: [first, first] }),
    Response.json({ imported: 2, resourceIds: [first, "not-a-uuid"] }),
    Response.json({ imported: "2", resourceIds: [first, second] }),
  ];
  for (const response of responses) {
    const f = fixture();
    await f.session.tick();
    let calls = 0;
    f.session.request = async () => {
      calls++;
      return response.clone();
    };
    await assert.rejects(
      f.session.importHistory(historyImportJson(2)),
      (error) => {
        assert.equal(error.name, "HistoryImportOutcomeUnknownError");
        assert.match(error.message, /invalid history import response/);
        return true;
      },
    );
    assert.equal(calls, 1);
    assert.equal(f.session.owner, "alice");
    f.session.hide();
  }
});

test("履歴取込は世代変更後の遅延した認証失敗を無視する", async () => {
  const f = fixture();
  await f.session.tick();
  const text = historyImportJson(1);
  let release;
  f.session.request = async (url) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    assert.equal(url, "/api/history/import");
    return new Promise((resolve) => {
      release = resolve;
    });
  };
  const pending = f.session.importHistory(text);
  while (!release) await new Promise(setImmediate);
  f.session.hide();
  release(new Response(null, { status: 401 }));
  await assert.rejects(pending, /session changed/);
  assert.equal(f.session.owner, null);
  assert.equal(f.stores[0].closed, true);
  f.session.hide();
});

test("履歴取込はログアウトによる通信中止を世代変更として拒否する", async () => {
  const f = fixture();
  await f.session.tick();
  let started;
  const requestStarted = new Promise((resolve) => {
    started = resolve;
  });
  f.session.request = (_url, options) => {
    started();
    return new Promise((_resolve, reject) => {
      options.signal.addEventListener("abort", () => {
        reject(new DOMException("aborted", "AbortError"));
      });
    });
  };
  const pending = f.session.importHistory(historyImportJson(1));
  await requestStarted;
  f.session.hide();
  await assert.rejects(pending, /session changed/);
});

test("履歴取込は進行中のtick完了を待ってから一度だけ書き込む", async () => {
  const f = fixture();
  await f.session.tick();
  const text = historyImportJson(1);
  const resourceId = crypto.randomUUID();
  const calls = [];
  let releaseTick;
  let tickStarted;
  const started = new Promise((resolve) => {
    tickStarted = resolve;
  });
  f.session.request = async (url, options) => {
    calls.push(url);
    if (url === "/api/me") {
      tickStarted();
      await new Promise((resolve) => {
        releaseTick = resolve;
      });
      return Response.json({ id: "alice" });
    }
    assert.equal(url, "/api/history/import");
    assert.equal(options.body, text);
    return Response.json({ imported: 1, resourceIds: [resourceId] });
  };
  const tick = f.session.tick();
  await started;
  const importing = f.session.importHistory(text);
  await new Promise(setImmediate);
  assert.deepEqual(calls, ["/api/me"]);
  releaseTick();
  await tick;
  assert.deepEqual(await importing, { imported: 1, resourceIds: [resourceId] });
  assert.deepEqual(calls, ["/api/me", "/api/history/import"]);
  f.session.hide();
});

test("履歴取込は待機したtickがofflineで終わった場合は送信しない", async () => {
  for (const mode of ["503", "throw"]) {
    const f = fixture();
    await f.session.tick();
    const text = historyImportJson(1);
    const calls = [];
    let releaseTick;
    let tickStarted;
    const started = new Promise((resolve) => {
      tickStarted = resolve;
    });
    f.session.request = async (url) => {
      calls.push(url);
      tickStarted();
      await new Promise((resolve) => {
        releaseTick = resolve;
      });
      if (mode === "throw") throw new Error("connection lost");
      return new Response(null, { status: 503 });
    };
    const tick = f.session.tick();
    await started;
    const importing = f.session.importHistory(text);
    await new Promise(setImmediate);
    assert.deepEqual(calls, ["/api/me"]);
    releaseTick();
    await tick;
    await assert.rejects(importing, /session not ready/);
    f.session.request = () => assert.fail("history import must not be sent");
    await f.session.publish();
    await assert.rejects(f.session.importHistory(text), /session not ready/);
    assert.deepEqual(calls, ["/api/me"]);
    assert.equal(f.session.owner, "alice");
    f.session.hide();
  }
});

test("履歴取込は定期更新と同時書込を編集ロックで抑止する", async () => {
  const f = fixture();
  await f.session.tick();
  const text = historyImportJson(1);
  const resourceId = crypto.randomUUID();
  let release;
  let postStarted;
  const started = new Promise((resolve) => {
    postStarted = resolve;
  });
  let calls = 0;
  f.session.request = async (url, options) => {
    calls++;
    assert.equal(url, "/api/history/import");
    assert.equal(options.body, text);
    assert.equal(f.session.editing, true);
    postStarted();
    await new Promise((resolve) => {
      release = resolve;
    });
    return Response.json({ imported: 1, resourceIds: [resourceId] });
  };
  const importing = f.session.importHistory(text);
  await started;
  await f.session.tick();
  await assert.rejects(f.session.importHistory(text), /edit in progress/);
  assert.equal(calls, 1);
  release();
  assert.deepEqual(await importing, { imported: 1, resourceIds: [resourceId] });
  assert.equal(f.session.editing, false);
  f.session.hide();
});

test("中断後の認証失敗は同じ世代の一覧だけを非表示にする", async () => {
  for (const restart of [false, true]) {
    for (const changed of [false, true]) {
      const { session } = fixture();
      await session.tick();
      const controller = new AbortController();
      session.request = async (path) => {
        if (path.includes("cursor="))
          return new Response(null, { status: 400 });
        controller.abort();
        if (changed) session.generation++;
        return new Response(null, { status: restart ? 403 : 401 });
      };
      await assert.rejects(
        session.listCollection(
          "box",
          restart ? "v1.old" : null,
          controller.signal,
        ),
        changed ? /session changed/ : /abort/i,
      );
      assert.equal(Boolean(session.owner), changed);
    }
  }
});

test("history stops on cancellation or logout even when the transport ignores abort", async () => {
  for (const mode of ["before", "during", "last", "logout"]) {
    const { session } = fixture();
    await session.tick();
    const controller = new AbortController();
    const delayed = Promise.withResolvers();
    let calls = 0;
    let signal;
    session.request = async (_, options) => {
      calls++;
      signal = options.signal;
      return delayed.promise;
    };
    if (mode === "before") controller.abort();
    const pending = session.searchHistory({}, controller.signal);
    if (mode === "logout") session.hide();
    else controller.abort();
    delayed.resolve(
      Response.json({ items: [], nextCursor: mode === "last" ? null : "next" }),
    );
    await assert.rejects(pending, mode === "logout" ? /session/ : /abort/i);
    assert.equal(calls, mode === "before" ? 0 : 1);
    if (calls) assert.ok(signal.aborted);
  }
});

test("collection discovery rejects wrong kinds, delayed identities and revoked access", async () => {
  for (const mode of ["kind", "response", "body", "401", "403", "503"]) {
    const f = fixture();
    await f.session.tick();
    let release;
    const wait = () =>
      new Promise((resolve) => {
        release = resolve;
      });
    const page = {
      items: [
        {
          resourceId: payload.id,
          revision: 0,
          payload: {
            schemaVersion: 1,
            revision: 0,
            id: payload.id,
            kind: "box",
            name: "Box",
          },
        },
      ],
      nextCursor: null,
    };
    f.session.request = async () => {
      if (mode === "response") await wait();
      if (mode === "body")
        return {
          ok: true,
          status: 200,
          json: async () => {
            await wait();
            return page;
          },
        };
      return ["401", "403", "503"].includes(mode)
        ? new Response(null, { status: Number(mode) })
        : Response.json(page);
    };
    const result = f.session.listCollection("party");
    if (["response", "body"].includes(mode)) {
      while (!release) await Promise.resolve();
      f.session.hide();
      release();
    }
    await assert.rejects(() => result);
    if (["401", "403"].includes(mode))
      assert.equal(f.notifications.at(-1).status, "signed_out");
    if (mode === "503") assert.equal(f.notifications.at(-1).status, "ready");
  }
});

function catalogEnvelope(version) {
  const source = readFileSync(
    new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
  );
  const { pin } = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/master/manifest-v1.json", import.meta.url),
    ),
  );
  const master = generate(source, pin);
  if (version) master.dataVersion = version;
  return {
    schemaVersion: 1,
    dataVersion: version ?? master.dataVersion,
    sha256: hash(encode(master)),
    master,
  };
}

test("catalog session pins, rechecks and persists detached data; offline reuses only saved valid versions", async () => {
  const f = fixture();
  await assert.rejects(() => f.session.loadCatalog(), /session unavailable/);
  await f.session.tick();
  const value = catalogEnvelope();
  let saved = null;
  let opens = 0;
  f.session.openMaster = async (owner) => {
    assert.equal(owner, "alice");
    opens++;
    return {
      read: async (version) =>
        !version || version === saved?.dataVersion
          ? structuredClone(saved)
          : null,
      save: async (v, latest) => {
        assert.equal(latest, false);
        saved = structuredClone(v);
      },
      close() {},
    };
  };
  f.session.request = async (path, options) => {
    assert.equal(options.credentials, "same-origin");
    assert.equal(options.cache, "no-store");
    assert.equal(path, `/api/catalog/${value.dataVersion}`);
    return Response.json(value);
  };
  const loaded = await f.session.loadCatalog(value.dataVersion);
  assert.equal(loaded.status, "fresh");
  assert.equal(Object.isFrozen(loaded.master.species), true);
  assert.deepEqual(saved, value);
  f.session.request = async () => {
    throw new Error("offline");
  };
  assert.equal((await f.session.loadCatalog()).status, "stale");
  await assert.rejects(() => f.session.loadCatalog("unknown"), /unavailable/);
  f.session.request = async () => new Response(null, { status: 503 });
  assert.equal(
    (await f.session.loadCatalog(value.dataVersion)).status,
    "stale",
  );
  f.session.request = async () => new Response(null, { status: 404 });
  await assert.rejects(() => f.session.loadCatalog("unknown"), /unavailable/);
  f.session.request = async () =>
    Response.json({ ...value, sha256: "0".repeat(64) });
  await assert.rejects(() => f.session.loadCatalog(), /mismatch/);
  assert.deepEqual(saved, value);
  assert.equal(opens, 1);
  for (const version of ["A", "", "../escape", 1])
    await assert.rejects(() => f.session.loadCatalog(version), /version/);
});

test("catalog session rejects late opens and responses and closes on authentication revocation", async () => {
  for (const action of [
    "opening",
    "response",
    "unauthenticated",
    "forbidden",
    "retry",
  ]) {
    const f = fixture();
    await f.session.tick();
    let release;
    let closed = 0;
    let writes = 0;
    const store = {
      read: async () => null,
      save: async () => {
        writes++;
      },
      close: () => {
        closed++;
      },
    };
    f.session.openMaster = async () => {
      if (action === "retry") throw new Error("failed open");
      if (action === "opening")
        await new Promise((resolve) => {
          release = resolve;
        });
      return store;
    };
    f.session.request = async () => {
      if (action === "response")
        await new Promise((resolve) => {
          release = resolve;
        });
      if (action === "unauthenticated" || action === "forbidden")
        return new Response(null, {
          status: action === "unauthenticated" ? 401 : 403,
        });
      return Response.json(catalogEnvelope());
    };
    if (action === "retry") {
      await assert.rejects(() => f.session.loadCatalog(), /failed open/);
      f.session.openMaster = async () => store;
      assert.equal((await f.session.loadCatalog()).status, "fresh");
      continue;
    }
    const pending = assert.rejects(() => f.session.loadCatalog(), /session/);
    await new Promise(setImmediate);
    if (release) {
      f.session.hide();
      release();
    }
    await pending;
    assert.equal(writes, 0);
    assert.equal(closed, 1);
    assert.equal(f.session.owner, null);
  }
});

test("catalog session keeps the newest latest response when responses finish out of order", async () => {
  const f = fixture();
  await f.session.tick();
  const old = catalogEnvelope("m04-old");
  const current = catalogEnvelope("m04-new");
  let latest = null;
  const versions = new Map();
  f.session.openMaster = async () => ({
    read: async (version) =>
      structuredClone(
        version === null ? latest : (versions.get(version) ?? null),
      ),
    save: async (value, makeLatest) => {
      versions.set(value.dataVersion, structuredClone(value));
      if (makeLatest) latest = structuredClone(value);
    },
    close() {},
  });
  let startedOld;
  let startedCurrent;
  let releaseOld;
  let releaseCurrent;
  const oldStarted = new Promise((resolve) => {
    startedOld = resolve;
  });
  const currentStarted = new Promise((resolve) => {
    startedCurrent = resolve;
  });
  const holdOld = new Promise((resolve) => {
    releaseOld = resolve;
  });
  const holdCurrent = new Promise((resolve) => {
    releaseCurrent = resolve;
  });
  let calls = 0;
  f.session.request = async () => {
    calls++;
    if (calls === 1) {
      startedOld();
      await holdOld;
      return Response.json(old);
    }
    startedCurrent();
    await holdCurrent;
    return Response.json(current);
  };
  const oldLoad = f.session.loadCatalog();
  await oldStarted;
  const currentLoad = f.session.loadCatalog();
  await currentStarted;
  releaseCurrent();
  assert.equal((await currentLoad).dataVersion, "m04-new");
  releaseOld();
  assert.equal((await oldLoad).dataVersion, "m04-old");
  assert.equal(latest?.dataVersion, "m04-new");
  f.session.request = async () => {
    throw new Error("offline");
  };
  const offline = await f.session.loadCatalog();
  assert.equal(offline.status, "stale");
  assert.equal(offline.dataVersion, "m04-new");
  f.session.hide();
});

test("catalog session keeps a successful older request when a newer request fails", async () => {
  for (const failure of ["503", "offline"]) {
    const f = fixture();
    await f.session.tick();
    const older = catalogEnvelope("m04-older");
    let latest = null;
    const versions = new Map();
    f.session.openMaster = async () => ({
      read: async (version) =>
        structuredClone(
          version === null ? latest : (versions.get(version) ?? null),
        ),
      save: async (value, makeLatest) => {
        versions.set(value.dataVersion, structuredClone(value));
        if (makeLatest) latest = structuredClone(value);
      },
      close() {},
    });
    let startedOlder;
    let releaseOlder;
    let startedFailure;
    let releaseFailure;
    const olderStarted = new Promise((resolve) => {
      startedOlder = resolve;
    });
    const holdOlder = new Promise((resolve) => {
      releaseOlder = resolve;
    });
    const failureStarted = new Promise((resolve) => {
      startedFailure = resolve;
    });
    const holdFailure = new Promise((resolve) => {
      releaseFailure = resolve;
    });
    let calls = 0;
    f.session.request = async () => {
      calls++;
      if (calls === 1) {
        startedOlder();
        await holdOlder;
        return Response.json(older);
      }
      startedFailure();
      await holdFailure;
      if (failure === "503") return new Response(null, { status: 503 });
      throw new Error("offline");
    };
    const olderLoad = f.session.loadCatalog();
    await olderStarted;
    const failedLoad = f.session.loadCatalog();
    await failureStarted;
    releaseFailure();
    await assert.rejects(failedLoad, /catalog unavailable/);
    releaseOlder();
    assert.equal((await olderLoad).dataVersion, "m04-older");
    assert.equal(latest?.dataVersion, "m04-older");
    f.session.request = async () => {
      throw new Error("offline");
    };
    const offline = await f.session.loadCatalog();
    assert.equal(offline.status, "stale");
    assert.equal(offline.dataVersion, "m04-older");
    f.session.hide();
  }
});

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

test("individual conflict replacement rebases both revisions while retaining the reviewed local edit", async () => {
  const f = fixture();
  await f.session.tick();
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "individual",
    build: payload,
    memo: "ローカル",
    boxId: null,
  };
  const original = { ...f.entry, payload: individual, status: "conflict" };
  f.stores[0].items.push(original);
  f.session.request = async (url) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease"))
      return Response.json({ token: crypto.randomUUID() });
    return Response.json({
      resourceId: payload.id,
      revision: 4,
      payload: {
        ...individual,
        memo: "サーバー",
        revision: 4,
        build: { ...payload, revision: 4 },
      },
    });
  };
  const [comparison] = await f.session.conflicts();
  let replacement;
  f.stores[0].replaceConflict = async (_id, mutation) => {
    replacement = mutation;
    f.stores[0].items = [];
  };
  await f.session.retryConflict(comparison);
  assert.equal(replacement.baseRevision, 4);
  assert.equal(replacement.payload.revision, 4);
  assert.equal(replacement.payload.build.revision, 4);
  assert.equal(replacement.payload.memo, "ローカル");
  assert.notEqual(replacement.mutationId, original.mutationId);
  assert.equal(original.payload.revision, 0);
  assert.equal(original.payload.build.revision, 0);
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
  assert.equal(f.session.lifecycleLeases.get(payload.id), token);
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

test("deferred trash and restore persist offline, keep their operation and acquire a lease only after reconnect", async () => {
  for (const operation of ["trash", "restore"]) {
    const f = fixture();
    await f.session.tick();
    const store = f.stores[0];
    const resource = {
      schemaVersion: 1,
      revision: 2,
      id: payload.id,
      kind: "box",
      name: "Retained",
    };
    store.collectionEntries = async () => [
      {
        resourceId: resource.id,
        status: operation === "restore" ? "trashed" : "synced",
        payload: resource,
      },
    ];
    store.enqueue = async (entry) =>
      store.items.push({
        ...entry,
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
      });
    store.prepareCollectionEdit = async (entry, token) => {
      store.items[0] = { ...entry, leaseToken: token };
    };
    f.session.request = async (url) => {
      assert.equal(url, "/api/me");
      throw new Error("offline");
    };
    if (operation === "trash") {
      const draft = await f.session.loadLocalCollection(resource.id, "box");
      await f.session.trashCollectionLocally(draft);
    } else await f.session.restoreCollectionLocally(resource.id, "box");
    assert.equal(store.items[0].operation, operation);
    assert.equal(store.items[0].leaseToken, null);
    const token = crypto.randomUUID();
    f.session.request = async (url, options) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (url.endsWith("/lease")) return Response.json({ token });
      assert.equal(url, `/api/resources/${resource.id}/${operation}`);
      assert.deepEqual(JSON.parse(options.body), {
        baseRevision: 2,
        mutationId: store.items[0].mutationId,
        leaseToken: token,
      });
      return Response.json({ resourceId: resource.id, revision: 3 });
    };
    await f.session.tick();
    assert.equal(store.items.length, 0);
    assert.equal(resource.revision, 2);
  }
});

test("collection operation conflicts are reviewed separately and retry the original operation with CAS", async () => {
  for (const operation of ["create", "trash", "restore"]) {
    const f = fixture();
    await f.session.tick();
    const store = f.stores[0];
    const resource = {
      schemaVersion: 1,
      revision: 0,
      id: payload.id,
      kind: "box",
      name: "Local",
    };
    const entry = {
      schemaVersion: operation === "create" ? 2 : 3,
      operation,
      resourceId: resource.id,
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: operation === "create" ? null : crypto.randomUUID(),
      payload: resource,
      status: "conflict",
      attempts: 0,
      nextAttemptAt: 0,
    };
    store.items = [entry];
    const server = { ...resource, revision: 3, name: "Remote" };
    const token = crypto.randomUUID();
    let replacements = 0;
    store.replaceConflict = async (id, replacement, expected) => {
      assert.equal(id, entry.mutationId);
      assert.deepEqual(expected, entry);
      assert.equal(replacement.schemaVersion, entry.schemaVersion);
      assert.equal(replacement.operation, operation);
      assert.equal(replacement.baseRevision, 3);
      assert.equal(replacement.leaseToken, token);
      assert.equal(f.session.lifecycleLeases.get(payload.id), token);
      assert.notEqual(replacement.mutationId, entry.mutationId);
      replacements++;
      store.items = [
        { ...replacement, status: "pending", attempts: 0, nextAttemptAt: 0 },
      ];
    };
    f.session.request = async (url, options) => {
      if (url === "/api/me") return Response.json({ id: "alice" });
      if (url.endsWith("/lease")) return Response.json({ token });
      if (options?.method === "POST") {
        assert.equal(url, `/api/resources/${resource.id}/${operation}`);
        return Response.json({
          resourceId: resource.id,
          revision: 4,
        });
      }
      assert.equal(
        url,
        `/api/resources/${resource.id}${operation === "restore" ? "/state" : ""}`,
      );
      return Response.json({
        resourceId: resource.id,
        revision: 3,
        payload: server,
        deleted: operation === "restore",
      });
    };
    assert.deepEqual(await f.session.conflicts(), []);
    const [report] = await f.session.collectionOperationConflicts();
    assert.equal(report.operation, operation);
    assert.deepEqual(report.local, resource);
    assert.equal(Object.isFrozen(report), true);
    assert.equal(report.server?.revision ?? null, 3);
    await assert.rejects(
      f.session.retryCollectionOperation(structuredClone(report)),
      /comparison required/,
    );
    if (operation === "create") {
      await assert.rejects(
        f.session.retryCollectionOperation(report),
        /comparison required/,
      );
      assert.equal(store.items[0], entry);
    } else {
      await f.session.retryCollectionOperation(report);
      assert.equal(replacements, 1);
      assert.equal(f.session.lifecycleLeases.get(resource.id), token);
      assert.equal(store.items.length, 0);
    }
  }
});

test("missing edit resources do not prevent comparisons of other resources", async () => {
  for (const status of [404, 410]) {
    const f = fixture();
    await f.session.tick();
    const otherId = crypto.randomUUID();
    f.stores[0].items = [
      { ...f.entry, status: "conflict" },
      {
        ...f.entry,
        mutationId: crypto.randomUUID(),
        resourceId: otherId,
        payload: { ...payload, id: otherId },
        status: "conflict",
      },
    ];
    f.session.request = async (url) =>
      url.endsWith(otherId)
        ? Response.json({
            resourceId: otherId,
            revision: 2,
            payload: { ...payload, id: otherId, revision: 2 },
          })
        : new Response(null, { status });
    const comparisons = await f.session.conflicts();
    assert.equal(comparisons.length, 2);
    assert.equal(comparisons[0].server, null);
    assert.equal(comparisons[1].server.resourceId, otherId);
    assert.equal(f.stores[0].items.length, 2);
  }
});

test("creation conflict repair and confirmed withdrawal use only the reviewed durable entry", async () => {
  for (const mode of [
    "conflict-repair",
    "conflict-discard",
    "blocked-repair",
    "blocked-discard",
  ]) {
    const discard = mode.endsWith("discard");
    const f = fixture();
    await f.session.tick();
    const store = f.stores[0];
    const local = {
      schemaVersion: 1,
      revision: 0,
      kind: "box",
      id: crypto.randomUUID(),
      name: "Retained",
    };
    const entry = {
      ...f.entry,
      schemaVersion: 2,
      operation: "create",
      resourceId: local.id,
      payload: local,
      leaseToken: null,
      status: mode.startsWith("blocked") ? "blocked" : "conflict",
    };
    store.items = [entry];
    const server = mode.startsWith("blocked")
      ? { ...payload, id: local.id, revision: 3 }
      : {
          ...local,
          kind: "party",
          revision: 3,
          rulesetId: "test",
          dataVersion: "test",
          engineVersion: "test",
          slots: Array(6).fill(null),
        };
    f.session.request = async () =>
      Response.json({ resourceId: local.id, revision: 3, payload: server });
    const [report] = await f.session.collectionOperationConflicts();
    assert.deepEqual(report.server.payload, server);
    let changed = false;
    store.discardCreateConflict = async (expected) => {
      assert.deepEqual(expected, entry);
      changed = true;
    };
    store.replaceConflict = async (id, replacement, expected) => {
      assert.equal(id, entry.mutationId);
      assert.deepEqual(expected, entry);
      assert.equal(replacement.payload.name, "Repaired");
      assert.notEqual(replacement.mutationId, entry.mutationId);
      assert.equal(replacement.operation, "create");
      changed = true;
    };
    await assert.rejects(
      f.session.resolveCreateConflict(structuredClone(report)),
      /comparison required/,
    );
    await f.session.resolveCreateConflict(
      report,
      discard ? null : { ...local, id: crypto.randomUUID(), name: "Repaired" },
    );
    assert.equal(changed, true);
    await assert.rejects(
      f.session.resolveCreateConflict(report),
      /comparison required/,
    );
  }
});

test("offline collection editing persists before lease acquisition and replays identical wire bytes after response loss", async () => {
  const f = fixture();
  await f.session.tick();
  const store = f.stores[0];
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "box",
    name: "Original",
  };
  store.collectionEntries = async () => [
    { resourceId: resource.id, status: "synced", payload: resource },
  ];
  store.enqueue = async (entry) =>
    store.items.push({
      ...structuredClone(entry),
      status: "pending",
      attempts: 0,
      nextAttemptAt: 0,
    });
  store.prepareCollectionEdit = async (entry, token) => {
    assert.deepEqual(store.items[0], entry);
    store.items[0] = { ...entry, leaseToken: token };
  };
  const requests = [];
  f.session.request = async (url) => {
    requests.push(url);
    throw new Error("offline");
  };
  const draft = await f.session.loadLocalCollection(resource.id, "box");
  assert.equal(Object.isFrozen(draft.payload), true);
  const input = { ...resource, name: "Offline edit" };
  await f.session.saveCollectionLocally(draft, input);
  input.name = "Later change";
  assert.deepEqual(requests, ["/api/me"]);
  assert.equal(store.items[0].payload.name, "Offline edit");
  assert.equal(store.items[0].leaseToken, null);
  assert.equal(store.items[0].schemaVersion, 3);
  await assert.rejects(
    f.session.saveCollectionLocally(draft, resource),
    /verified collection/,
  );
  const token = crypto.randomUUID();
  const sent = [];
  f.session.request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease")) {
      assert.equal(store.items[0].payload.name, "Offline edit");
      return Response.json({ token });
    }
    assert.equal(url, "/api/sync");
    const wire = JSON.parse(options.body);
    assert.equal(store.items[0].leaseToken, token);
    assert.equal(wire.schemaVersion, 1);
    assert.equal("operation" in wire, false);
    assert.equal(wire.leaseToken, token);
    sent.push(options.body);
    if (sent.length === 1) throw new Error("lost response");
    return Response.json({ resourceId: resource.id, revision: 1 });
  };
  await f.session.tick();
  assert.equal(store.items[0].status, "pending");
  store.items[0].nextAttemptAt = 0;
  await f.session.tick();
  assert.equal(sent.length, 2);
  assert.equal(sent[0], sent[1]);
  assert.equal(store.items.length, 0);
  assert.equal(resource.name, "Original");
});

test("offline collection editing rejects unsynced baselines and preserves input on IDB, identity and lease failures", async () => {
  for (const mode of [
    "pending",
    "trashed",
    "conflict",
    "blocked",
    "commit",
    "identity",
    "lease",
    "logout",
  ]) {
    const f = fixture();
    await f.session.tick();
    const store = f.stores[0];
    const resource = {
      schemaVersion: 1,
      revision: 0,
      id: payload.id,
      kind: "box",
      name: "Original",
    };
    store.collectionEntries = async () => [
      {
        resourceId: resource.id,
        status: ["commit", "identity", "lease", "logout"].includes(mode)
          ? "synced"
          : mode,
        payload: resource,
      },
    ];
    if (["pending", "trashed", "conflict", "blocked"].includes(mode)) {
      await assert.rejects(
        f.session.loadLocalCollection(resource.id, "box"),
        /synced local/,
      );
      continue;
    }
    const draft = await f.session.loadLocalCollection(resource.id, "box");
    store.enqueue = async (entry) => {
      if (mode === "commit") throw new Error("IDB failure");
      store.items.push({
        ...entry,
        status: "pending",
        attempts: 0,
        nextAttemptAt: 0,
      });
    };
    if (mode === "commit") {
      await assert.rejects(
        f.session.saveCollectionLocally(draft, resource),
        /IDB failure/,
      );
      assert.equal(store.items.length, 0);
      continue;
    }
    f.session.request = async (url) => {
      if (url === "/api/me")
        return Response.json({ id: mode === "identity" ? "bob" : "alice" });
      if (mode === "logout") {
        f.session.hide();
        return Response.json({ token: crypto.randomUUID() });
      }
      assert.equal(mode, "lease");
      return new Response(null, { status: 409 });
    };
    await f.session.saveCollectionLocally(draft, resource);
    await f.session.syncing;
    assert.equal(store.items[0].leaseToken, null);
    assert.equal(
      store.items[0].status,
      mode === "lease" ? "conflict" : "pending",
    );
    assert.deepEqual(store.items[0].payload, resource);
  }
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
        collectionEntries: async () => [],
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

test("collection editor preserves CAS, immutable drafts and resource kind for all three kinds", async () => {
  for (const resource of [
    { schemaVersion: 1, revision: 0, id: payload.id, kind: "box", name: "Box" },
    {
      schemaVersion: 1,
      revision: 0,
      id: payload.id,
      kind: "individual",
      build: payload,
      memo: "",
      boxId: null,
    },
    {
      schemaVersion: 1,
      revision: 0,
      id: payload.id,
      kind: "party",
      name: "Party",
      rulesetId: "synthetic-single",
      dataVersion: "synthetic-v1",
      engineVersion: "m02-v2",
      slots: Array(6).fill(null),
    },
  ]) {
    const f = fixture();
    await f.session.tick();
    const token = crypto.randomUUID();
    f.session.request = async (url) =>
      url.endsWith("/lease")
        ? Response.json({ token })
        : Response.json({
            resourceId: resource.id,
            revision: 0,
            payload: resource,
          });
    const draft = await f.session.loadCollection(resource.id);
    assert.equal(Object.isFrozen(draft.payload), true);
    await assert.rejects(() =>
      f.session.saveCollection(draft, { ...resource, id: crypto.randomUUID() }),
    );
    if (resource.kind !== "box")
      await assert.rejects(() =>
        f.session.saveCollection(draft, {
          schemaVersion: 1,
          revision: 0,
          id: resource.id,
          kind: "box",
          name: "Changed kind",
        }),
      );
    let saved;
    f.stores[0].enqueue = async (value) => {
      saved = value;
    };
    await f.session.saveCollection(draft, resource);
    assert.equal(saved.baseRevision, 0);
    assert.equal(saved.leaseToken, token);
    assert.deepEqual(saved.payload, resource);
    await assert.rejects(
      () => f.session.saveCollection(draft, resource),
      /verified build/,
    );
    assert.deepEqual(draft.payload, resource);
  }
});

test("collection reads reject stale responses and revoked sessions", async () => {
  const f = fixture();
  await f.session.tick();
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "box",
    name: "Box",
  };
  f.session.request = async () =>
    Response.json({ resourceId: payload.id, revision: 1, payload: resource });
  await assert.rejects(() => f.session.loadCollection(payload.id), /stale/);
  f.session.request = async () => new Response(null, { status: 403 });
  await assert.rejects(
    () => f.session.loadCollection(payload.id),
    /unavailable/,
  );
  assert.equal(f.notifications.at(-1).status, "signed_out");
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
  assert.equal(f.session.lifecycleLeases.get(payload.id), token);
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

test("calculation drafts survive reload, isolate owner/version, and never enqueue", async () => {
  const data = new Map();
  const storage = {
    get length() {
      return data.size;
    },
    key: (index) => [...data.keys()][index] ?? null,
    getItem: (key) => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  const f = fixture();
  f.session.calculationStorage = () => storage;
  assert.throws(
    () => f.session.listCalculationDraftVersions(),
    /session unavailable/,
  );
  assert.throws(
    () => f.session.loadCalculationDraft("synthetic"),
    /session unavailable/,
  );
  assert.throws(
    () => f.session.saveCalculationDraft({}),
    /session unavailable/,
  );
  await f.session.tick();
  const state = {
    currentHp: null,
    ranks: { atk: 0, def: 0, spa: 0, spd: 0, spe: 0, accuracy: 0, evasion: 0 },
    status: "healthy",
    abilityId: null,
    itemId: null,
  };
  const input = {
    schemaVersion: 1,
    context: {
      versions: {
        dataVersion: "synthetic",
        rulesetId: "test",
        engineVersion: "m02-v2",
      },
      attacker: payload,
      defender: payload,
      attackerState: state,
      defenderState: state,
      attackerScreens: {
        reflect: false,
        lightScreen: false,
        auroraVeil: false,
      },
      defenderScreens: { reflect: true, lightScreen: false, auroraVeil: false },
      moveId: "synthetic",
      weather: "rain",
      terrain: "none",
      critical: false,
    },
    defenderMoveId: "",
  };
  assert.equal(f.session.loadCalculationDraft("synthetic"), null);
  assert.deepEqual(f.session.listCalculationDraftVersions(), []);
  f.session.saveCalculationDraft(input);
  data.set("unrelated", "{}");
  data.set(
    JSON.stringify(["poke-ciel-calculation-v1", "alice", "broken"]),
    "{",
  );
  data.set(
    JSON.stringify(["poke-ciel-calculation-v1", "alice", "mismatch"]),
    JSON.stringify(input),
  );
  assert.deepEqual(f.session.listCalculationDraftVersions(), ["synthetic"]);
  const saved = f.session.loadCalculationDraft("synthetic");
  assert.deepEqual(saved, input);
  assert.equal(Object.isFrozen(saved.context.attacker), true);
  assert.equal(f.stores[0].items.length, 0);
  assert.equal(f.sends(), 0);
  const reloaded = fixture();
  reloaded.session.calculationStorage = () => storage;
  await reloaded.session.tick();
  assert.deepEqual(reloaded.session.loadCalculationDraft("synthetic"), input);
  assert.equal(reloaded.session.loadCalculationDraft("other"), null);
  assert.deepEqual(reloaded.session.listCalculationDraftVersions(), [
    "synthetic",
  ]);
  reloaded.identity("bob");
  await reloaded.session.tick();
  assert.throws(
    () => reloaded.session.loadCalculationDraft("synthetic"),
    /session unavailable/,
  );
  await reloaded.session.tick();
  assert.equal(reloaded.session.loadCalculationDraft("synthetic"), null);
  assert.deepEqual(reloaded.session.listCalculationDraftVersions(), []);
  reloaded.session.saveCalculationDraft({ ...input, defenderMoveId: "tackle" });
  reloaded.identity("alice");
  await reloaded.session.tick();
  await reloaded.session.tick();
  assert.deepEqual(reloaded.session.loadCalculationDraft("synthetic"), input);
  const oversizedVersion = {
    ...input,
    context: {
      ...input.context,
      versions: { ...input.context.versions, dataVersion: "x".repeat(257) },
    },
  };
  assert.throws(
    () => f.session.saveCalculationDraft(oversizedVersion),
    /invalid data version/,
  );
  const boundary = {
    ...input,
    defenderMoveId: "a".repeat(32768 - JSON.stringify(input).length),
  };
  f.session.saveCalculationDraft(boundary);
  assert.deepEqual(f.session.loadCalculationDraft("synthetic"), boundary);
  assert.throws(
    () =>
      f.session.saveCalculationDraft({
        ...boundary,
        defenderMoveId: `${boundary.defenderMoveId}a`,
      }),
    /invalid calculation draft/,
  );
  assert.deepEqual(f.session.loadCalculationDraft("synthetic"), boundary);
  f.session.saveCalculationDraft(input);
  const original = new Map(data);
  for (const invalid of [
    null,
    {},
    { ...input, schemaVersion: 2 },
    { ...input, extra: true },
    { ...input, defenderMoveId: "BAD" },
    { ...input, context: { ...input.context, critical: true } },
    {
      ...input,
      context: {
        ...input.context,
        attackerState: { ...state, ranks: { ...state.ranks, atk: 7 } },
      },
    },
  ])
    assert.throws(() => f.session.saveCalculationDraft(invalid));
  assert.deepEqual(data, original);
  for (const version of ["", null, 1, "x".repeat(257)])
    assert.throws(
      () => f.session.loadCalculationDraft(version),
      /invalid data version/,
    );
  const key = JSON.stringify([
    "poke-ciel-calculation-v1",
    "alice",
    "synthetic",
  ]);
  for (const raw of [
    "bad-json",
    "x".repeat(32769),
    JSON.stringify({
      ...input,
      context: {
        ...input.context,
        versions: { ...input.context.versions, dataVersion: "other" },
      },
    }),
  ]) {
    data.set(key, raw);
    assert.throws(() => f.session.loadCalculationDraft("synthetic"));
    assert.equal(data.get(key), raw);
  }
  data.set(key, JSON.stringify(input));
  storage.setItem = () => {
    throw new Error("quota");
  };
  assert.throws(() => f.session.saveCalculationDraft(input), /quota/);
  assert.deepEqual(f.session.loadCalculationDraft("synthetic"), input);
  f.session.calculationStorage = () => {
    throw new Error("storage denied");
  };
  assert.throws(
    () => f.session.loadCalculationDraft("synthetic"),
    /storage denied/,
  );
  f.session.hide();
  assert.throws(
    () => f.session.saveCalculationDraft(input),
    /session unavailable/,
  );
});

test("local collection is owner-bound, frozen, offline and grants no edit capability", async () => {
  const f = fixture();
  await assert.rejects(
    () => f.session.listLocalCollection("box"),
    /session unavailable/,
  );
  await f.session.tick();
  const resource = {
    schemaVersion: 1,
    revision: 0,
    id: payload.id,
    kind: "box",
    name: "Local",
  };
  const row = { resourceId: resource.id, status: "pending", payload: resource };
  f.stores[0].collectionEntries = async (kind) => {
    assert.equal(kind, "box");
    return [structuredClone(row)];
  };
  f.session.request = async () => {
    throw new Error("offline");
  };
  const saved = await f.session.listLocalCollection("box");
  assert.deepEqual(saved, [row]);
  assert.equal(Object.isFrozen(saved[0].payload), true);
  await assert.rejects(
    () => f.session.saveCollection(saved[0], resource),
    /verified build/,
  );
  await assert.rejects(
    () => f.session.listLocalCollection("build"),
    /invalid kind/,
  );
  let finish;
  f.stores[0].collectionEntries = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  const pending = f.session.listLocalCollection("box");
  f.session.hide();
  finish([row]);
  await assert.rejects(pending, /session changed/);
  await assert.rejects(
    () => f.session.listLocalCollection("box"),
    /session unavailable/,
  );
});

test("collection saves enforce exact UTF-8 wire size and retain rejected drafts", async () => {
  for (const edit of [false, true]) {
    for (const multibyte of [false, true]) {
      const f = fixture();
      await f.session.tick();
      const store = f.stores[0];
      const resource = {
        schemaVersion: 1,
        revision: 0,
        id: payload.id,
        kind: "party",
        name: "Party",
        rulesetId: "synthetic-single",
        dataVersion: "v",
        engineVersion: "m02-v2",
        slots: Array(6).fill(null),
      };
      store.collectionEntries = async () => [
        { resourceId: resource.id, status: "synced", payload: resource },
      ];
      const draft = edit
        ? await f.session.loadLocalCollection(resource.id, "party")
        : null;
      const save = (value) =>
        edit
          ? f.session.saveCollectionLocally(draft, value)
          : f.session.createCollection(value);
      const wire = edit
        ? {
            schemaVersion: 1,
            resourceId: resource.id,
            baseRevision: 0,
            mutationId: crypto.randomUUID(),
            leaseToken: crypto.randomUUID(),
            payload: resource,
          }
        : resource;
      const available =
        65536 - new TextEncoder().encode(JSON.stringify(wire)).byteLength + 1;
      const version = multibyte
        ? "あ".repeat(Math.floor(available / 3)) + "a".repeat(available % 3)
        : "a".repeat(available);
      let saved;
      store.enqueue = async (value) => {
        saved = value;
      };
      await assert.rejects(
        save({ ...resource, dataVersion: "a".repeat(65536) }),
        /64KiB/,
      );
      await assert.rejects(
        save({ ...resource, dataVersion: `${version}a` }),
        /64KiB/,
      );
      assert.equal(saved, undefined);
      await save({ ...resource, dataVersion: version });
      assert.equal(saved.payload.dataVersion, version);
    }
  }
});

test("two tabs serialize lease preparation and reuse the persisted token", async () => {
  const first = fixture();
  const second = fixture();
  await first.session.tick();
  await second.session.tick();
  const store = first.stores[0];
  second.session.store = store;
  store.items = [
    {
      ...first.entry,
      schemaVersion: 3,
      operation: "edit",
      leaseToken: null,
      payload: {
        schemaVersion: 1,
        revision: 0,
        id: first.entry.resourceId,
        kind: "box",
        name: "Saved",
      },
    },
  ];
  store.entries = async () => structuredClone(store.items);
  store.prepareCollectionEdit = async (entry, token) => {
    assert.equal(store.items[0].status, "pending");
    assert.equal(store.items[0].leaseToken, null);
    assert.equal(entry.mutationId, store.items[0].mutationId);
    store.items[0].leaseToken = token;
  };
  let started;
  const acquiring = new Promise((resolve) => {
    started = resolve;
  });
  let release;
  const delayed = new Promise((resolve) => {
    release = resolve;
  });
  const token = crypto.randomUUID();
  let leases = 0;
  let sends = 0;
  const request = async (url, options) => {
    if (url === "/api/me") return Response.json({ id: "alice" });
    if (url.endsWith("/lease")) {
      leases++;
      if (leases > 1) return new Response(null, { status: 409 });
      started();
      await delayed;
      return Response.json({ token });
    }
    assert.equal(JSON.parse(options.body).leaseToken, token);
    sends++;
    // Keep the entry pending so the other tab must reuse its saved token.
    return new Response(null, { status: 503 });
  };
  first.session.request = request;
  second.session.request = request;
  const tick = first.session.tick();
  await acquiring;
  const otherTick = second.session.tick();
  // Let the other tab reach the same lock while the first lease is delayed.
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(leases, 1);
  release();
  await Promise.all([tick, otherTick]);
  assert.equal(leases, 1);
  assert.ok(sends >= 1);
  assert.equal(store.items[0].status, "pending");
  assert.equal(store.items[0].leaseToken, token);
});

test("preparation confirms a server snapshot before editing and remembers its baseline", async () => {
  const f = fixture();
  await f.session.tick();
  const battle = battleResource();
  battle.status = "preparing";
  let created = false;
  let remembered;
  let loseResponse = true;
  f.stores[0].collectionEntries = async () =>
    remembered
      ? [{ resourceId: battle.id, status: "synced", payload: remembered }]
      : [];
  f.stores[0].rememberBattle = async (input) => {
    remembered = input;
  };

  f.session.request = async (url, options) => {
    if (url === "/api/resources") {
      assert.equal(options.method, "POST");
      assert.deepEqual(JSON.parse(options.body), battle);
      created = true;
      assert.deepEqual(f.stores[0].items[0].payload, battle);
      if (loseResponse) {
        loseResponse = false;
        throw new Error("response lost");
      }
      return new Response(null, { status: 409 });
    }
    assert.equal(created, true);
    assert.equal(url, `/api/resources/${battle.id}`);
    return Response.json({
      resourceId: battle.id,
      revision: 0,
      payload: battle,
    });
  };
  await assert.rejects(f.session.confirmBattleStart(battle), /response lost/);
  assert.equal(remembered, undefined);
  const original = structuredClone(f.stores[0].items[0]);
  await f.session.confirmBattleStart(battle);
  assert.equal(original.resourceId, battle.id);
  assert.deepEqual(remembered, battle);
  await f.session.confirmBattleStart(battle);
  f.session.hide();
});

test("rejected start copies can be reviewed and withdrawn before an editor exists", async () => {
  const f = fixture();
  await f.session.tick();
  const battle = { ...battleResource(), status: "preparing" };
  const store = f.stores[0];
  store.collectionEntries = async () => [];
  f.session.request = async (url) =>
    new Response(null, {
      status: url === "/api/resources" ? 409 : 404,
    });
  await assert.rejects(
    f.session.confirmBattleStart(battle),
    /battle start rejected/,
  );
  assert.equal(store.items[0].status, "conflict");
  const [report] = await f.session.collectionOperationConflicts();
  assert.deepEqual(report.local, battle);
  let discarded = false;
  store.discardCreateConflict = async (expected) => {
    assert.equal(expected.resourceId, battle.id);
    discarded = true;
    store.items = [];
  };
  await assert.rejects(
    f.session.resolveCreateConflict(structuredClone(report)),
    /comparison required/,
  );
  await assert.rejects(
    f.session.resolveCreateConflict(report, battle),
    /Battle editor reconciliation required/,
  );
  await f.session.resolveCreateConflict(report);
  assert.equal(discarded, true);
  assert.equal(store.items.length, 0);
  f.session.hide();
});
