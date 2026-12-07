import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createApi } from "../../apps/api/src/app.mjs";
import { TemporaryBattles } from "../../packages/database/src/temporary.mjs";
import { syncTemporary } from "../../packages/database/src/temporary-sync.mjs";
import {
  ABANDONED_MS,
  sweepTemporary,
  TEMPORARY_MS,
} from "../../packages/storage/src/retention.mjs";

const battleId = "00000000-0000-4000-8000-000000000001";
const mutationId = "00000000-0000-4000-8000-000000000002";
const payload = {
  schemaVersion: 1,
  revision: 0,
  pokemonId: battleId,
  moves: [],
  abilityId: null,
  itemId: null,
};
const edit = () => ({
  schemaVersion: 1,
  mutationId,
  baseRevision: 0,
  operation: "edit",
  payload: structuredClone(payload),
});

test("HTTP writes propagate persisted authority without retrying committed writes", async () => {
  for (const operation of ["edit", "finish", "import", "sync"])
    await fixture(async ({ db, row, store }) => {
      const before = await store.readEnvelope("owner", battleId);
      let calls = 0;
      const app = createApi(
        {
          prepare: () => ({
            bind: () => ({ first: async () => ({ status: "approved" }) }),
          }),
        },
        { origin: "https://example.test" },
        { api: { getSession: async () => ({ user: { id: "owner" } }) } },
        () => 2000,
        undefined,
        async (authority, owner, id, revision, expected) => {
          calls++;
          assert.equal(owner, "owner");
          assert.equal(id, battleId);
          assert.equal(revision, 1);
          assert.deepEqual(expected, {
            lastManualEditAt: 1000,
            finishedAt: null,
          });
          const current = await authority.read(owner, id);
          assert.equal(current.revision, 1);
          assert.equal(
            current.lastAcceptedEditAt,
            operation === "edit" || operation === "sync" ? 2000 : 1000,
          );
          assert.equal(
            current.finishedAt,
            operation === "finish" ? 2000 : null,
          );
          throw new Error("injected reference persistence failure");
        },
      );
      const input =
        operation === "sync"
          ? edit()
          : operation === "edit"
            ? { revision: 0, payload }
            : operation === "finish"
              ? { revision: 0 }
              : before;
      const request = () =>
        app.request(
          `https://example.test/api/temporary/${battleId}/${operation}`,
          {
            method: "POST",
            headers: { origin: "https://example.test" },
            body: JSON.stringify(input),
          },
          { TEMPORARY_DB: db },
        );
      const response = await request();
      assert.equal(response.status, 200);
      assert.deepEqual(await response.json(), { id: battleId, revision: 1 });
      assert.equal(row().revision, 1);
      assert.equal(calls, 1);
      const repeated = await request();
      assert.equal(repeated.status, operation === "sync" ? 200 : 409);
      assert.equal(row().revision, 1);
      assert.equal(calls, operation === "sync" ? 2 : 1);
    });
});

test("manual and sync finish atomically cap nested expiry and keep envelopes readable", async () => {
  for (const manual of [false, true]) {
    for (const offset of [-1, 0, 3 * 86400000]) {
      await fixture(async ({ db, row, records }) => {
        const now = 2000;
        const deadline = now + TEMPORARY_MS;
        const inference = {
          schemaVersion: 1,
          revision: 0,
          targetPokemonId: battleId,
          candidates: [],
          weightMeaning: "approximate",
          contradictions: [],
          observationIds: [],
          observationHash: "synthetic",
          search: { explored: 0, unexplored: 0, cutoffReason: null },
          versions: {
            rulesetId: "synthetic",
            dataVersion: "v1",
            engineVersion: "v1",
            inferenceVersion: "v1",
            metaVersion: null,
          },
          calculatedAt: new Date(1000).toISOString(),
          expiresAt: new Date(deadline + offset).toISOString(),
        };
        const store = new TemporaryBattles(db, () => now);
        await store.writeEnvelope("owner", battleId, inference, 0);
        const input = {
          schemaVersion: 1,
          mutationId,
          baseRevision: 1,
          operation: "finish",
        };
        const finish = () =>
          manual
            ? store.finish("owner", battleId, 1)
            : syncTemporary(db, "owner", battleId, input, () => now);
        assert.deepEqual(await finish(), { id: battleId, revision: 2 });
        const committed = row();
        const envelope = await store.readEnvelope("owner", battleId);
        assert.equal(envelope.finishedAt, now);
        assert.equal(envelope.lastAcceptedEditAt, now);
        assert.deepEqual(envelope.payload, {
          ...inference,
          expiresAt: new Date(
            Math.min(deadline + offset, deadline),
          ).toISOString(),
        });
        assert.deepEqual(
          await finish(),
          manual ? null : { id: battleId, revision: 2 },
        );
        assert.deepEqual(row(), committed);
        assert.equal(records().length, manual ? 0 : 1);
        assert.equal(
          await new TemporaryBattles(db, () =>
            Math.min(deadline + offset, deadline),
          ).readEnvelope("owner", battleId),
          null,
        );
      });
    }
  }
});

test("temporary create is atomic and replays without renewing server time", async () => {
  await fixture(async ({ db, sql, records }) => {
    const id = crypto.randomUUID();
    const input = { ...edit(), operation: "create" };
    const results = await Promise.all([
      syncTemporary(db, "owner", id, input, () => 2000),
      syncTemporary(db, "owner", id, input, () => 2001),
    ]);
    assert.deepEqual(results, [
      { id, revision: 0 },
      { id, revision: 0 },
    ]);
    const read = () =>
      sql.prepare("SELECT * FROM temporary_battles WHERE id=?").get(id);
    const original = read();
    assert.equal(original.last_accepted_edit_at, 2000);
    assert.equal(records().length, 1);
    assert.deepEqual(
      await syncTemporary(db, "owner", id, input, () => 3000),
      results[0],
    );
    assert.deepEqual(read(), original);
    for (const changed of [
      { ...input, payload: { ...payload, moves: ["tackle"] } },
      { ...input, mutationId: crypto.randomUUID() },
      { ...input, baseRevision: 1 },
      { ...input, payload: {} },
    ])
      await assert.rejects(syncTemporary(db, "owner", id, changed, () => 3000));
    await assert.rejects(syncTemporary(db, "other", id, input, () => 3000));
    const otherId = crypto.randomUUID();
    await assert.rejects(
      syncTemporary(db, "owner", otherId, input, () => 3000),
    );
    assert.equal(
      sql.prepare("SELECT * FROM temporary_battles WHERE id=?").get(otherId),
      undefined,
    );
    assert.deepEqual(read(), original);
    assert.equal(records().length, 1);
    const store = new TemporaryBattles(db, () => 3000);
    await store.finish("owner", id, 0);
    assert.deepEqual(
      await syncTemporary(db, "owner", id, input, () => 4000),
      results[0],
    );
    await sweepTemporary(store, 3000 + TEMPORARY_MS);
    await assert.rejects(
      syncTemporary(db, "owner", id, input, () => 3000 + TEMPORARY_MS),
    );
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        id,
        { ...input, mutationId: crypto.randomUUID() },
        () => 3000 + TEMPORARY_MS,
      ),
    );
    assert.equal(read().payload, null);
    assert.deepEqual(records(), []);
  });
});

test("product create collisions never revive expired rows or tombstones", async () => {
  for (const tombstone of [false, true]) {
    await fixture(async ({ db, row, records, store }) => {
      await store.finish("owner", battleId, 0);
      const deadline = 1000 + TEMPORARY_MS;
      if (tombstone) await sweepTemporary(store, deadline);
      const original = row();
      const product = {
        prepare: () => ({
          bind: () => ({ first: async () => ({ status: "approved" }) }),
        }),
      };
      const app = createApi(
        product,
        { origin: "https://example.test" },
        { api: { getSession: async () => ({ user: { id: "owner" } }) } },
        () => deadline,
      );
      for (let attempt = 0; attempt < 2; attempt++) {
        const response = await app.request(
          `https://example.test/api/temporary/${battleId}/sync`,
          {
            method: "POST",
            headers: { origin: "https://example.test" },
            body: JSON.stringify({ ...edit(), operation: "create" }),
          },
          { TEMPORARY_DB: db },
        );
        assert.equal(response.status, 409);
        const failure = await response.json();
        assert.equal(failure.code, "temporary_conflict");
        assert.equal(failure.retryable, false);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const read = await app.request(
          `https://example.test/api/temporary/${battleId}`,
          {},
          { TEMPORARY_DB: db },
        );
        assert.equal(read.status, 404);
        assert.deepEqual(row(), original);
        assert.deepEqual(records(), []);
      }
    });
  }
});

test("temporary create rolls back the battle when recording its request fails", async () => {
  await fixture(async ({ db, sql, records }) => {
    const id = crypto.randomUUID();
    const input = { ...edit(), operation: "create" };
    sql.exec(
      "CREATE TRIGGER reject_create_record BEFORE INSERT ON temporary_mutations BEGIN SELECT RAISE(ABORT,'record failure'); END;",
    );
    await assert.rejects(
      syncTemporary(db, "owner", id, input, () => 2000),
      /record failure/,
    );
    assert.equal(
      sql.prepare("SELECT * FROM temporary_battles WHERE id=?").get(id),
      undefined,
    );
    assert.deepEqual(records(), []);
    sql.exec("DROP TRIGGER reject_create_record");
    assert.deepEqual(await syncTemporary(db, "owner", id, input, () => 3000), {
      id,
      revision: 0,
    });
  });
});

test("temporary create accepts one competing request and recovers an unconfirmed batch", async () => {
  await fixture(async ({ db, sql, records }) => {
    const id = crypto.randomUUID();
    const input = { ...edit(), operation: "create" };
    const results = await Promise.allSettled([
      syncTemporary(db, "owner", id, input, () => 2000),
      syncTemporary(
        db,
        "owner",
        id,
        { ...input, mutationId: crypto.randomUUID() },
        () => 2000,
      ),
    ]);
    assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(records().length, 1);
    const nextId = crypto.randomUUID();
    const nextInput = { ...input, mutationId: crypto.randomUUID() };
    const batch = db.batch;
    db.batch = async (statements) => {
      await batch(statements);
      return [];
    };
    await assert.rejects(
      syncTemporary(db, "owner", nextId, nextInput, () => 3000),
      /batch failed/,
    );
    db.batch = batch;
    assert.deepEqual(
      await syncTemporary(db, "owner", nextId, nextInput, () => 4000),
      { id: nextId, revision: 0 },
    );
    assert.equal(
      sql
        .prepare(
          "SELECT last_accepted_edit_at FROM temporary_battles WHERE id=?",
        )
        .get(nextId).last_accepted_edit_at,
      3000,
    );
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        nextId,
        nextInput,
        () => 3000 + ABANDONED_MS + TEMPORARY_MS,
      ),
      /temporary_conflict/,
    );
  });
});

async function fixture(run) {
  const sql = new DatabaseSync(":memory:");
  for (const name of ["0000_temporary.sql", "0001_mutations.sql"])
    sql.exec(
      readFileSync(
        new URL(
          `../../packages/database/temporary-migrations/${name}`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
  const db = {
    prepare(query) {
      return {
        bind(...args) {
          return {
            first: async () => sql.prepare(query).get(...args) ?? null,
            all: async () => ({
              success: true,
              results: sql.prepare(query).all(...args),
            }),
            execute: () => ({
              success: true,
              results: sql.prepare(query).all(...args),
            }),
          };
        },
      };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map((statement) => statement.execute());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  const store = new TemporaryBattles(db, () => 1000);
  await store.writeEnvelope("owner", battleId, payload);
  const row = () => sql.prepare("SELECT * FROM temporary_battles").get();
  const records = () => sql.prepare("SELECT * FROM temporary_mutations").all();
  try {
    await run({ sql, db, row, records, store });
  } finally {
    sql.close();
  }
}

test("temporary sync replays a committed edit without extending its lifetime", async () => {
  await fixture(async ({ db, row, records }) => {
    const input = edit();
    const expected = { id: battleId, revision: 1 };
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, input, () => 2000),
      expected,
    );
    const committed = row();
    assert.equal(committed.last_accepted_edit_at, 2000);
    assert.equal(records().length, 1);
    assert.equal(records()[0].request_hash.length, 64);
    assert.equal(Object.hasOwn(records()[0], "payload"), false);
    // This replay represents a response lost after the first transaction.
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, input, () => 3000),
      expected,
    );
    assert.deepEqual(row(), committed);
    const reordered = Object.fromEntries(Object.entries(input).reverse());
    reordered.payload = Object.fromEntries(
      Object.entries(input.payload).reverse(),
    );
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, reordered, () => 4000),
      expected,
    );
    assert.deepEqual(row(), committed);
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        battleId,
        { ...input, payload: { ...payload, moves: ["tackle"] } },
        () => 4000,
      ),
      /temporary_conflict/,
    );
    assert.deepEqual(row(), committed);
  });
});

test("temporary finish replay preserves the first server finish time and expiry wins", async () => {
  await fixture(async ({ db, row, records, store }) => {
    const input = { ...edit(), operation: "finish" };
    delete input.payload;
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, input, () => 2000),
      { id: battleId, revision: 1 },
    );
    const committed = row();
    assert.equal(committed.finished_at, 2000);
    assert.equal(committed.last_accepted_edit_at, 1000);
    await syncTemporary(
      db,
      "owner",
      battleId,
      input,
      () => 2000 + TEMPORARY_MS - 1,
    );
    assert.deepEqual(row(), committed);
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input, () => 2000 + TEMPORARY_MS),
      /temporary_conflict/,
    );
    assert.deepEqual(row(), committed);
    assert.equal(records().length, 1);
    await sweepTemporary(store, 2000 + TEMPORARY_MS);
    assert.equal(row().payload, null);
    assert.deepEqual(records(), []);
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input, () => 2000 + TEMPORARY_MS),
      /temporary_conflict/,
    );
    assert.deepEqual(records(), []);
  });
});

test("temporary sync CAS accepts one competing edit and concurrent identical requests", async () => {
  await fixture(async ({ db, row, records }) => {
    const requests = await Promise.allSettled([
      syncTemporary(db, "owner", battleId, edit(), () => 2000),
      syncTemporary(
        db,
        "owner",
        battleId,
        { ...edit(), mutationId: crypto.randomUUID() },
        () => 2000,
      ),
    ]);
    assert.equal(requests.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(row().revision, 1);
    assert.equal(records().length, 1);
  });
  await fixture(async ({ db, row, records }) => {
    const requests = await Promise.all([
      syncTemporary(db, "owner", battleId, edit(), () => 2000),
      syncTemporary(db, "owner", battleId, edit(), () => 2001),
    ]);
    assert.deepEqual(requests[0], requests[1]);
    assert.equal(row().revision, 1);
    assert.equal(records().length, 1);
  });
});

test("temporary sync refuses owner, revision, abandonment and backwards-clock violations", async () => {
  for (const [owner, input, time] of [
    ["other", edit(), 2000],
    ["owner", { ...edit(), baseRevision: 1 }, 2000],
    ["owner", edit(), 999],
    ["owner", edit(), 1000 + ABANDONED_MS],
  ])
    await fixture(async ({ db, row, records }) => {
      const original = row();
      await assert.rejects(
        syncTemporary(db, owner, battleId, input, () => time),
      );
      assert.deepEqual(row(), original);
      assert.deepEqual(records(), []);
    });
});

test("temporary sync rolls back the replay record when the second statement fails", async () => {
  await fixture(async ({ db, sql, row, records }) => {
    sql.exec(
      "CREATE TRIGGER reject_edit BEFORE UPDATE ON temporary_battles BEGIN SELECT RAISE(ABORT, 'injected failure'); END;",
    );
    const original = row();
    await assert.rejects(
      syncTemporary(db, "owner", battleId, edit(), () => 2000),
      /injected failure/,
    );
    assert.deepEqual(row(), original);
    assert.deepEqual(records(), []);
  });
});

test("temporary sync validates its strict contract before accessing storage", async () => {
  const db = {
    prepare() {
      throw new Error("unexpected database access");
    },
  };
  for (const input of [
    null,
    { ...edit(), schemaVersion: 2 },
    { ...edit(), mutationId: "invalid" },
    { ...edit(), baseRevision: Number.MAX_SAFE_INTEGER },
    { ...edit(), baseRevision: -1 },
    { ...edit(), ownerId: "other" },
    { ...edit(), operation: "import" },
  ])
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input),
      TypeError,
    );
});

test("temporary sync freezes the request and replays history without replacing later edits", async () => {
  await fixture(async ({ db, row, records }) => {
    const input = edit();
    const pending = syncTemporary(db, "owner", battleId, input, () => 2000);
    input.mutationId = crypto.randomUUID();
    input.payload.moves.push("tackle");
    await pending;
    assert.equal(records()[0].mutation_id, mutationId);
    assert.deepEqual(JSON.parse(row().payload).moves, []);
    const next = {
      ...edit(),
      mutationId: crypto.randomUUID(),
      baseRevision: 1,
      payload: { ...payload, moves: ["tackle"] },
    };
    await syncTemporary(db, "owner", battleId, next, () => 3000);
    const latest = row();
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, edit(), () => 4000),
      { id: battleId, revision: 1 },
    );
    assert.deepEqual(row(), latest);
    assert.equal(records().length, 2);
  });
});

test("temporary sync retains a committed request when the adapter cannot confirm its batch", async () => {
  await fixture(async ({ db, row, records }) => {
    const batch = db.batch;
    db.batch = async (statements) => {
      await batch(statements);
      return [{ success: true }, { success: false }];
    };
    await assert.rejects(
      syncTemporary(db, "owner", battleId, edit(), () => 2000),
      /batch failed/,
    );
    const committed = row();
    assert.equal(committed.revision, 1);
    assert.equal(records().length, 1);
    db.batch = batch;
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, edit(), () => 3000),
      { id: battleId, revision: 1 },
    );
    assert.deepEqual(row(), committed);
  });
});

test("temporary sync preserves originals for invalid payloads and revision overflow", async () => {
  await fixture(async ({ db, sql, row, records }) => {
    const original = row();
    for (const invalid of [
      {},
      { ...payload, schemaVersion: 2 },
      { ...payload, unknown: true },
    ]) {
      await assert.rejects(
        syncTemporary(
          db,
          "owner",
          battleId,
          { ...edit(), payload: invalid },
          () => 2000,
        ),
      );
      assert.deepEqual(row(), original);
      assert.deepEqual(records(), []);
    }
    sql
      .prepare("UPDATE temporary_battles SET revision=?")
      .run(Number.MAX_SAFE_INTEGER - 1);
    const input = { ...edit(), baseRevision: Number.MAX_SAFE_INTEGER - 1 };
    assert.deepEqual(
      await syncTemporary(db, "owner", battleId, input, () => 2000),
      { id: battleId, revision: Number.MAX_SAFE_INTEGER },
    );
    const last = row();
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        battleId,
        { ...input, baseRevision: Number.MAX_SAFE_INTEGER },
        () => 3000,
      ),
    );
    assert.deepEqual(row(), last);
  });
});

test("temporary replay rejects malformed accepted timestamps without changing authority", async () => {
  await fixture(async ({ db, sql, row }) => {
    await syncTemporary(db, "owner", battleId, edit(), () => 2000);
    sql.prepare("UPDATE temporary_mutations SET accepted_at=3000").run();
    const original = row();
    await assert.rejects(
      syncTemporary(db, "owner", battleId, edit(), () => 4000),
      /invalid temporary mutation record/,
    );
    assert.deepEqual(row(), original);
  });
});

test("temporary replay rechecks expiry after reading authority and before acknowledgement", async () => {
  await fixture(async ({ db, row, records }) => {
    const input = { ...edit(), operation: "finish" };
    delete input.payload;
    await syncTemporary(db, "owner", battleId, input, () => 2000);
    const original = row();
    const hashes = records();
    let now = 2000 + TEMPORARY_MS - 1;
    const read = TemporaryBattles.prototype.readEnvelope;
    let reads = 0;
    TemporaryBattles.prototype.readEnvelope = async function (...args) {
      const result = await read.apply(this, args);
      // Both reads observe live data, but the final response preparation has
      // reached the exact deadline. It must not acknowledge a live envelope.
      if (++reads === 2) now++;
      return result;
    };
    try {
      await assert.rejects(
        syncTemporary(db, "owner", battleId, input, () => now),
        /temporary_conflict/,
      );
    } finally {
      TemporaryBattles.prototype.readEnvelope = read;
    }
    assert.deepEqual(row(), original);
    assert.deepEqual(records(), hashes);
  });
});

test("product temporary sync requires approved session, same origin and separate binding", async () => {
  await fixture(async ({ db, row }) => {
    let owner = "owner";
    let status = "approved";
    const product = {
      prepare: () => ({ bind: () => ({ first: async () => ({ status }) }) }),
    };
    const app = createApi(
      product,
      { origin: "https://example.test" },
      { api: { getSession: async () => owner && { user: { id: owner } } } },
      () => 2000,
    );
    const request = (
      env = { TEMPORARY_DB: db },
      origin = "https://example.test",
      input = edit(),
    ) =>
      app.request(
        `https://example.test/api/temporary/${battleId}/sync`,
        { method: "POST", headers: { origin }, body: JSON.stringify(input) },
        env,
      );
    const original = row();
    owner = null;
    assert.equal((await request()).status, 401);
    owner = "owner";
    status = "suspended";
    assert.equal((await request()).status, 403);
    status = "approved";
    assert.equal((await request({}, "https://other.test")).status, 403);
    assert.equal((await request({})).status, 503);
    assert.equal((await request({ TEMPORARY_DB: product })).status, 503);
    assert.deepEqual(row(), original);
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { id: battleId, revision: 1 });
    assert.equal((await request()).status, 200);
    assert.equal(row().revision, 1);
    const input = {
      schemaVersion: 1,
      mutationId: crypto.randomUUID(),
      baseRevision: 1,
      operation: "import",
      envelope: await new TemporaryBattles(db, () => 2000).readEnvelope(
        "owner",
        battleId,
      ),
    };
    const imported = await request(undefined, undefined, input);
    assert.equal(imported.status, 200);
    assert.deepEqual(await imported.json(), { id: battleId, revision: 2 });
    assert.equal((await request(undefined, undefined, input)).status, 200);
    assert.equal(row().revision, 2);
  });
});

test("temporary import replays after response loss without renewing finished lifetime", async () => {
  await fixture(async ({ db, store, row, records }) => {
    await store.finish("owner", battleId, 0);
    const envelope = await store.readEnvelope("owner", battleId);
    envelope.payload.moves = ["tackle"];
    const input = {
      schemaVersion: 1,
      mutationId,
      baseRevision: 1,
      operation: "import",
      envelope,
    };
    const results = await Promise.all([
      syncTemporary(db, "owner", battleId, input, () => 2000),
      syncTemporary(db, "owner", battleId, input, () => 2000),
    ]);
    assert.deepEqual(results, [
      { id: battleId, revision: 2 },
      { id: battleId, revision: 2 },
    ]);
    const committed = row();
    assert.equal(committed.last_accepted_edit_at, 1000);
    assert.equal(committed.finished_at, 1000);
    assert.deepEqual(JSON.parse(committed.payload).moves, ["tackle"]);
    assert.equal(records().length, 1);
    assert.equal(Object.hasOwn(records()[0], "payload"), false);
    await syncTemporary(db, "owner", battleId, input, () => 3000);
    assert.deepEqual(row(), committed);
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input, () => 1000 + TEMPORARY_MS),
      /temporary_conflict/,
    );
    assert.deepEqual(row(), committed);
    await sweepTemporary(store, 1000 + TEMPORARY_MS);
    assert.deepEqual(records(), []);
  });
});

test("temporary import rejects untrusted metadata and changed replay without writes", async () => {
  await fixture(async ({ db, store, row, records }) => {
    const envelope = await store.readEnvelope("owner", battleId);
    const input = {
      schemaVersion: 1,
      mutationId,
      baseRevision: 0,
      operation: "import",
      envelope,
    };
    const original = row();
    for (const patch of [
      { ownerId: "other" },
      { battleId: crypto.randomUUID() },
      { revision: 1 },
      { lastAcceptedEditAt: 999 },
      { finishedAt: 1000 },
      { schemaVersion: 2 },
      { payload: {} },
      { unknown: true },
    ]) {
      await assert.rejects(
        syncTemporary(
          db,
          "owner",
          battleId,
          { ...input, envelope: { ...envelope, ...patch } },
          () => 2000,
        ),
      );
      assert.deepEqual(row(), original);
      assert.deepEqual(records(), []);
    }
    await syncTemporary(db, "owner", battleId, input, () => 2000);
    const committed = row();
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        battleId,
        {
          ...input,
          envelope: {
            ...envelope,
            payload: { ...payload, moves: ["tackle"] },
          },
        },
        () => 3000,
      ),
      /temporary_conflict/,
    );
    assert.deepEqual(row(), committed);
  });
});

test("temporary import CAS loses to finish and rolls back a failed payload write", async () => {
  await fixture(async ({ db, store, row, records, sql }) => {
    const envelope = await store.readEnvelope("owner", battleId);
    const input = {
      schemaVersion: 1,
      mutationId,
      baseRevision: 0,
      operation: "import",
      envelope,
    };
    sql.exec(`CREATE TRIGGER fail_import BEFORE UPDATE ON temporary_battles
      BEGIN SELECT RAISE(ABORT,'import write failed'); END;`);
    const original = row();
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input, () => 2000),
      /import write failed/,
    );
    assert.deepEqual(row(), original);
    assert.deepEqual(records(), []);
    sql.exec("DROP TRIGGER fail_import");
    const batch = db.batch.bind(db);
    db.batch = async (statements) => {
      await store.finish("owner", battleId, 0);
      return batch(statements);
    };
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input, () => 2000),
      /temporary_conflict/,
    );
    assert.equal(row().finished_at, 1000);
    assert.equal(row().revision, 1);
    assert.deepEqual(records(), []);
  });
});

test("temporary import preserves abandoned metadata and refuses exact inferred expiry", async () => {
  await fixture(async ({ db, store, row }) => {
    const input = {
      schemaVersion: 1,
      mutationId,
      baseRevision: 0,
      operation: "import",
      envelope: await store.readEnvelope("owner", battleId),
    };
    await syncTemporary(
      db,
      "owner",
      battleId,
      input,
      () => 1000 + ABANDONED_MS,
    );
    assert.equal(row().last_accepted_edit_at, 1000);
    assert.equal(row().finished_at, null);
    const committed = row();
    const deadline = 1000 + ABANDONED_MS + TEMPORARY_MS;
    await syncTemporary(db, "owner", battleId, input, () => deadline - 1);
    await assert.rejects(
      syncTemporary(db, "owner", battleId, input, () => deadline),
      /temporary_conflict/,
    );
    assert.deepEqual(row(), committed);
  });
});

test("create replay validates hash and expiry before retirement rejection", async () => {
  await fixture(async ({ db, sql }) => {
    const id = crypto.randomUUID();
    const input = {
      ...edit(),
      operation: "create",
      payload: structuredClone(payload),
    };
    const accepted = await syncTemporary(db, "owner", id, input, () => 2000);
    sql
      .prepare("UPDATE temporary_battles SET finished_at=2001 WHERE id=?")
      .run(id);
    let checks = 0;
    const rejectCreation = async () => {
      checks++;
      throw new Error("retired");
    };
    assert.deepEqual(
      await syncTemporary(db, "owner", id, input, () => 2002, rejectCreation),
      accepted,
    );
    assert.equal(checks, 0);
    const product = {
      prepare(query) {
        return {
          bind: () => ({
            first: async () =>
              query.includes("MIN(created_at)")
                ? { finished_at: 2001 }
                : { status: "approved" },
          }),
        };
      },
    };
    const origin = "https://example.test";
    const app = createApi(
      product,
      { origin },
      {
        api: { getSession: async () => ({ user: { id: "owner" } }) },
      },
      () => 2002,
    );
    const response = await app.request(
      `${origin}/api/temporary/${id}/sync`,
      {
        method: "POST",
        headers: { origin },
        body: JSON.stringify(input),
      },
      { TEMPORARY_DB: db },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), accepted);
    const missing = await app.request(
      `${origin}/api/temporary/${crypto.randomUUID()}`,
      {},
      { TEMPORARY_DB: db },
    );
    assert.equal(missing.status, 404);
    assert.equal(missing.headers.get("X-Battle-Retired"), "true");
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        id,
        { ...input, payload: { ...payload, moves: ["tackle"] } },
        () => 2002,
        rejectCreation,
      ),
    );
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        id,
        { ...input, mutationId: crypto.randomUUID() },
        () => 2002,
        rejectCreation,
      ),
      /retired/,
    );
    assert.equal(checks, 1);
    await assert.rejects(
      syncTemporary(
        db,
        "owner",
        id,
        input,
        () => 2001 + TEMPORARY_MS,
        rejectCreation,
      ),
    );
  });
});
