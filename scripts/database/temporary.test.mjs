import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createApi } from "../../apps/api/src/app.mjs";
import { createWorker } from "../../apps/api/src/worker.mjs";
import {
  reconcileBattleRetirement,
  reconcileBattleRetirements,
} from "../../packages/database/src/battle-retirement.mjs";
import { TemporaryBattles } from "../../packages/database/src/temporary.mjs";
import { syncTemporary } from "../../packages/database/src/temporary-sync.mjs";
import {
  ABANDONED_MS,
  mayRestoreTemporary,
  sweepTemporary,
  TEMPORARY_MS,
} from "../../packages/storage/src/retention.mjs";

// Exercise cleanup against local SQLite. The deployment default separately
// refuses this route until a physical-media implementation has been approved.
const worker = createWorker();

test("retirement metadata is owner-only, payload-free and available at the exact deadline", async () => {
  const f = fixture();
  const battleId = "00000000-0000-4000-8000-000000000001";
  let now = 2000 + TEMPORARY_MS - 1;
  let owner = "owner";
  let approved = true;
  const product = {
    prepare: () => ({
      bind: () => ({
        first: async () => ({ status: approved ? "approved" : "suspended" }),
      }),
    }),
  };
  const app = createApi(
    product,
    { origin: "https://example.test" },
    { api: { getSession: async () => owner && { user: { id: owner } } } },
    () => now,
  );
  const get = (env = { TEMPORARY_DB: f.db }) =>
    app.request(
      `https://example.test/api/temporary/${battleId}/retirement`,
      {},
      env,
    );
  try {
    assert.equal((await get()).status, 404);
    f.insert(battleId);
    assert.equal((await get()).status, 404);
    now++;
    const response = await get();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      schemaVersion: 1,
      battleId,
      ownerId: "owner",
      revision: 0,
      reason: "expired",
    });
    const before = f.sql.prepare("SELECT * FROM temporary_battles").get();
    assert.equal((await get()).status, 200);
    assert.deepEqual(
      f.sql.prepare("SELECT * FROM temporary_battles").get(),
      before,
    );
    await sweepTemporary(new TemporaryBattles(f.db), now);
    assert.equal((await (await get()).json()).reason, "deleted");
    owner = "other";
    assert.equal((await get()).status, 404);
    owner = null;
    assert.equal((await get()).status, 401);
    owner = "owner";
    approved = false;
    assert.equal((await get()).status, 403);
    approved = true;
    assert.equal((await get({})).status, 503);
    assert.equal((await get({ TEMPORARY_DB: product })).status, 503);
  } finally {
    f.sql.close();
  }
});

test("retirement projection rejects malformed adapter metadata and counts elapsed reads", async () => {
  const valid = {
    id: "battle",
    owner_id: "owner",
    revision: 0,
    last_accepted_edit_at: 1000,
    finished_at: 2000,
    deleted_at: null,
  };
  let row = valid;
  let time = 2000 + TEMPORARY_MS - 1;
  const store = new TemporaryBattles(
    {
      prepare(query) {
        assert.equal(query.includes("payload"), false);
        return {
          bind: () => ({
            first: async () => {
              time++;
              return row;
            },
          }),
        };
      },
    },
    () => time,
  );
  assert.equal(
    (await store.readRetirement("owner", "battle")).reason,
    "expired",
  );
  for (const change of [
    { id: "other" },
    { owner_id: "other" },
    { revision: -1 },
    { revision: 0.5 },
    { deleted_at: time + 100 },
    { deleted_at: -1 },
    { last_accepted_edit_at: time + 100 },
    { finished_at: 999 },
  ]) {
    row = { ...valid, ...change };
    await assert.rejects(store.readRetirement("owner", "battle"));
  }
});

test("product create/edit enforces server ownership, lifecycle and isolated binding", async () => {
  const { sql, db } = fixture();
  const battleId = "00000000-0000-4000-8000-000000000001";
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [],
    abilityId: null,
    itemId: null,
  };
  let owner = "owner";
  let status = "approved";
  let now = 1000;
  const productDb = {
    prepare: () => ({ bind: () => ({ first: async () => ({ status }) }) }),
  };
  const app = createApi(
    productDb,
    { origin: "https://example.test" },
    { api: { getSession: async () => owner && { user: { id: owner } } } },
    () => now,
  );
  const request = (operation, input, env = { TEMPORARY_DB: db }) =>
    app.request(
      `https://example.test/api/temporary/${battleId}/${operation}`,
      {
        method: "POST",
        headers: { origin: "https://example.test" },
        body: JSON.stringify(input),
      },
      env,
    );
  const row = () => sql.prepare("SELECT * FROM temporary_battles").get();
  try {
    owner = null;
    assert.equal((await request("create", { payload })).status, 401);
    owner = "owner";
    status = "suspended";
    assert.equal((await request("create", { payload })).status, 403);
    status = "approved";
    for (const operation of ["create", "edit"]) {
      const input =
        operation === "create" ? { payload } : { payload, revision: 0 };
      assert.equal((await request(operation, input, {})).status, 503);
      assert.equal(
        (await request(operation, input, { TEMPORARY_DB: productDb })).status,
        503,
      );
      for (const extra of [
        { ownerId: "other" },
        { lastAcceptedEditAt: 0 },
        { finishedAt: 0 },
      ])
        assert.equal(
          (await request(operation, { ...input, ...extra })).status,
          400,
        );
      assert.equal(
        (await request(operation, { ...input, payload: { legacy: true } }))
          .status,
        400,
      );
    }
    for (const revision of [null, -1, 0.5, Number.MAX_SAFE_INTEGER])
      assert.equal((await request("edit", { payload, revision })).status, 400);
    assert.equal(row(), undefined);
    const created = await request("create", { payload });
    assert.equal(created.status, 201);
    assert.equal(created.headers.get("cache-control"), "no-store");
    assert.deepEqual(await created.json(), { id: battleId, revision: 0 });
    assert.equal(row().owner_id, "owner");
    assert.equal(row().last_accepted_edit_at, now);
    const original = row();
    assert.equal((await request("create", { payload })).status, 409);
    owner = "other";
    assert.equal((await request("edit", { payload, revision: 0 })).status, 409);
    owner = "owner";
    now--;
    assert.equal((await request("edit", { payload, revision: 0 })).status, 409);
    now = 1000 + ABANDONED_MS;
    assert.equal((await request("edit", { payload, revision: 0 })).status, 409);
    assert.deepEqual(row(), original);
    now--;
    const edited = await request("edit", { payload, revision: 0 });
    assert.equal(edited.status, 200);
    assert.deepEqual(await edited.json(), { id: battleId, revision: 1 });
    assert.equal(row().last_accepted_edit_at, now);
    assert.equal((await request("edit", { payload, revision: 0 })).status, 409);
    const store = new TemporaryBattles(db, () => now);
    assert.ok(await store.readEnvelope("owner", battleId));
    assert.ok(await store.finish("owner", battleId, 1));
    const finished = row();
    assert.equal((await request("edit", { payload, revision: 2 })).status, 409);
    assert.deepEqual(row(), finished);
    now += TEMPORARY_MS;
    await sweepTemporary(store, now);
    const tombstone = row();
    assert.equal(tombstone.payload, null);
    assert.equal((await request("create", { payload })).status, 409);
    assert.equal((await request("edit", { payload, revision: 2 })).status, 409);
    assert.deepEqual(row(), tombstone);
  } finally {
    sql.close();
  }
});

test("product import preserves authoritative lifecycle and rejects stale or expired snapshots", async () => {
  const { sql, db } = fixture();
  const battleId = "00000000-0000-4000-8000-000000000001";
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  };
  const envelope = {
    schemaVersion: 1,
    battleId,
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: 1000,
    finishedAt: 2000,
    deletedAt: null,
    payload,
  };
  let owner = "owner";
  let status = "approved";
  let now = 3000;
  const productDb = {
    prepare: () => ({ bind: () => ({ first: async () => ({ status }) }) }),
  };
  const app = createApi(
    productDb,
    { origin: "https://example.test" },
    { api: { getSession: async () => owner && { user: { id: owner } } } },
    () => now,
  );
  const request = (input = envelope, env = { TEMPORARY_DB: db }) =>
    app.request(
      `https://example.test/api/temporary/${battleId}/import`,
      {
        method: "POST",
        headers: { origin: "https://example.test" },
        body: JSON.stringify(input),
      },
      env,
    );
  const row = () => sql.prepare("SELECT * FROM temporary_battles").get();
  try {
    sql
      .prepare(
        "INSERT INTO temporary_battles VALUES (?,'owner',0,1000,2000,NULL,?)",
      )
      .run(battleId, JSON.stringify(payload));
    const original = row();
    owner = null;
    assert.equal((await request()).status, 401);
    owner = "owner";
    status = "suspended";
    assert.equal((await request()).status, 403);
    status = "approved";
    owner = "other";
    assert.equal((await request()).status, 400);
    owner = "owner";
    assert.equal((await request(undefined, {})).status, 503);
    assert.equal(
      (await request(undefined, { TEMPORARY_DB: productDb })).status,
      503,
    );
    for (const change of [
      { schemaVersion: 2 },
      { payload: { legacy: true } },
      { battleId: "00000000-0000-4000-8000-000000000002" },
      { deletedAt: 2000, payload: null },
    ])
      assert.equal((await request({ ...envelope, ...change })).status, 400);
    for (const change of [
      { revision: 1 },
      { lastAcceptedEditAt: 999 },
      { finishedAt: 2001 },
    ])
      assert.equal((await request({ ...envelope, ...change })).status, 409);
    now = 2000 + TEMPORARY_MS;
    assert.equal((await request()).status, 400);
    assert.deepEqual(row(), original);
    for (const times of [
      [now - 1, now - 1, now],
      [now - 1, now, 2000],
      [3000, NaN],
    ]) {
      await assert.rejects(
        new TemporaryBattles(db, () => times.shift()).restoreEnvelope(
          "owner",
          envelope,
        ),
        TypeError,
      );
      assert.deepEqual(row(), original);
    }
    now--;
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { id: battleId, revision: 1 });
    assert.deepEqual({ ...row() }, { ...original, revision: 1 });
    assert.equal((await request()).status, 409);
    assert.equal(
      (
        await request({
          ...envelope,
          revision: 1,
          battleId: "00000000-0000-4000-8000-000000000002",
        })
      ).status,
      400,
    );
    await sweepTemporary(new TemporaryBattles(db), now + 1);
    const tombstone = row();
    assert.equal((await request({ ...envelope, revision: 1 })).status, 409);
    assert.deepEqual(row(), tombstone);
  } finally {
    sql.close();
  }
});

test("product finish uses server time and atomic owner/revision/lifetime guards", async () => {
  const { sql, db } = fixture();
  const battleId = "00000000-0000-4000-8000-000000000001";
  let owner = "owner";
  let status = "approved";
  let now = 2000;
  const productDb = {
    prepare: () => ({ bind: () => ({ first: async () => ({ status }) }) }),
  };
  const app = createApi(
    productDb,
    { origin: "https://example.test" },
    { api: { getSession: async () => owner && { user: { id: owner } } } },
    () => now,
  );
  const request = (input = { revision: 0 }, env = { TEMPORARY_DB: db }) =>
    app.request(
      `https://example.test/api/temporary/${battleId}/finish`,
      {
        method: "POST",
        headers: { origin: "https://example.test" },
        body: JSON.stringify(input),
      },
      env,
    );
  try {
    await new TemporaryBattles(db, () => 1000).create("owner", battleId, {});
    const original = sql.prepare("SELECT * FROM temporary_battles").get();
    owner = null;
    assert.equal((await request()).status, 401);
    owner = "owner";
    status = "suspended";
    assert.equal((await request()).status, 403);
    status = "approved";
    owner = "other";
    assert.equal((await request()).status, 409);
    owner = "owner";
    for (const input of [
      null,
      {},
      { revision: -1 },
      { revision: 0.5 },
      { revision: Number.MAX_SAFE_INTEGER },
      { revision: 0, finishedAt: 1 },
    ])
      assert.equal((await request(input)).status, 400);
    assert.equal((await request(undefined, {})).status, 503);
    assert.equal(
      (await request(undefined, { TEMPORARY_DB: productDb })).status,
      503,
    );
    assert.equal((await request({ revision: 1 })).status, 409);
    now = 1000 + ABANDONED_MS;
    assert.equal((await request()).status, 409);
    now = 999;
    assert.equal((await request()).status, 409);
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles").get(),
      original,
    );
    now = 1000 + ABANDONED_MS - 1;
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), { id: battleId, revision: 1 });
    const finished = sql.prepare("SELECT * FROM temporary_battles").get();
    assert.equal(finished.finished_at, now);
    assert.equal(finished.last_accepted_edit_at, 1000);
    assert.equal(finished.payload, original.payload);
    now++;
    assert.equal((await request()).status, 409);
    assert.equal((await request({ revision: 1 })).status, 409);
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles").get(),
      finished,
    );
  } finally {
    sql.close();
  }
});

test("product temporary read uses session ownership, independent binding and validated envelope", async () => {
  const { sql, db } = fixture();
  const battleId = "00000000-0000-4000-8000-000000000001";
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  };
  let ownerId = "owner";
  let status = "approved";
  let now = 2000;
  const productDb = {
    prepare(query) {
      if (query.includes("FROM resource_mutations"))
        return { bind: () => ({ first: async () => ({ finished_at: null }) }) };
      assert.equal(query, "SELECT status FROM resource_access WHERE user_id=?");
      return { bind: () => ({ first: async () => ({ status }) }) };
    },
  };
  const app = createApi(
    productDb,
    { origin: "https://example.test" },
    {
      api: {
        getSession: async () =>
          ownerId === null ? null : { user: { id: ownerId } },
      },
    },
    () => now,
  );
  const request = (env = { TEMPORARY_DB: db }, id = battleId) =>
    app.request(`https://example.test/api/temporary/${id}`, {}, env);
  try {
    sql
      .prepare(
        "INSERT INTO temporary_battles VALUES (?,'owner',0,1000,2000,NULL,?)",
      )
      .run(battleId, JSON.stringify(payload));
    const before = sql.prepare("SELECT * FROM temporary_battles").get();
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual(await response.json(), {
      schemaVersion: 1,
      battleId,
      ownerId: "owner",
      revision: 0,
      lastAcceptedEditAt: 1000,
      finishedAt: 2000,
      deletedAt: null,
      payload,
    });
    ownerId = "other";
    assert.equal((await request()).status, 404);
    ownerId = null;
    assert.equal((await request()).status, 401);
    ownerId = "owner";
    status = "suspended";
    assert.equal((await request()).status, 403);
    status = "approved";
    assert.equal((await request({})).status, 503);
    assert.equal((await request({ TEMPORARY_DB: productDb })).status, 503);
    assert.equal((await request(undefined, "invalid")).status, 400);
    now = 2000 + TEMPORARY_MS - 1;
    assert.equal((await request()).status, 200);
    now++;
    assert.equal((await request()).status, 404);
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles").get(),
      before,
    );
    now = 2000;
    sql
      .prepare("UPDATE temporary_battles SET payload=?")
      .run(JSON.stringify({ legacy: true }));
    const legacy = sql.prepare("SELECT * FROM temporary_battles").get();
    const refused = await request();
    assert.equal(refused.status, 503);
    assert.equal((await refused.json()).code, "unavailable");
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles").get(),
      legacy,
    );
    sql
      .prepare("UPDATE temporary_battles SET deleted_at=2000,payload=NULL")
      .run();
    assert.equal((await request()).status, 404);
  } finally {
    sql.close();
  }
});

test("envelope read checks nested deadlines and monotonic time without rewriting stored originals", async () => {
  const { sql, db } = fixture();
  const battleId = "00000000-0000-4000-8000-000000000001";
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battleId,
    moves: [],
    abilityId: null,
    itemId: null,
  };
  try {
    sql
      .prepare(
        "INSERT INTO temporary_battles VALUES (?,'owner',0,1000,2000,NULL,?)",
      )
      .run(battleId, JSON.stringify(payload));
    const before = sql.prepare("SELECT * FROM temporary_battles").get();
    const expiry = 2000 + TEMPORARY_MS;
    for (const times of [
      [expiry - 1, expiry - 1, expiry],
      [expiry - 1, expiry, 2000],
    ]) {
      const store = new TemporaryBattles(db, () => times.shift());
      assert.equal(await store.readEnvelope("owner", battleId), null);
    }
    for (const invalid of [NaN, -1, 0.5, Infinity]) {
      const times = [2000, 2000, invalid];
      await assert.rejects(
        new TemporaryBattles(db, () => times.shift()).readEnvelope(
          "owner",
          battleId,
        ),
        /clock/,
      );
    }
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles").get(),
      before,
    );
    const backwards = [2000, 2000, 1999];
    assert.equal(
      (
        await new TemporaryBattles(db, () => backwards.shift()).readEnvelope(
          "owner",
          battleId,
        )
      ).finishedAt,
      2000,
    );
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
      calculatedAt: new Date(2000).toISOString(),
      expiresAt: new Date(3000).toISOString(),
    };
    for (const samples of [[2999, 3000], [3000], [2999, NaN]]) {
      await assert.rejects(
        new TemporaryBattles(db, () => samples.shift()).writeEnvelope(
          "owner",
          battleId,
          inference,
          0,
        ),
        TypeError,
      );
      assert.deepEqual(
        sql.prepare("SELECT * FROM temporary_battles").get(),
        before,
      );
    }
    sql
      .prepare("UPDATE temporary_battles SET payload=?")
      .run(JSON.stringify(inference));
    for (const now of [3000, 3001]) {
      sql.prepare("UPDATE temporary_battles SET finished_at=NULL").run();
      const store = new TemporaryBattles(db, () => now);
      const renewed = { ...inference, expiresAt: new Date(4000).toISOString() };
      const original = sql.prepare("SELECT * FROM temporary_battles").get();
      assert.equal(
        await store.writeEnvelope("owner", battleId, renewed, 0),
        null,
      );
      assert.equal(await store.finish("owner", battleId, 0), null);
      assert.equal(
        await store.restoreEnvelope("owner", {
          schemaVersion: 1,
          battleId,
          ownerId: "owner",
          revision: 0,
          lastAcceptedEditAt: 1000,
          finishedAt: null,
          deletedAt: null,
          payload: renewed,
        }),
        null,
      );
      for (const operation of ["edit", "finish", "import"]) {
        await assert.rejects(
          syncTemporary(
            db,
            "owner",
            battleId,
            {
              schemaVersion: 1,
              mutationId: crypto.randomUUID(),
              baseRevision: 0,
              operation,
              ...(operation === "edit" ? { payload: renewed } : {}),
              ...(operation === "import"
                ? {
                    envelope: {
                      schemaVersion: 1,
                      battleId,
                      ownerId: "owner",
                      revision: 0,
                      lastAcceptedEditAt: 1000,
                      finishedAt: null,
                      deletedAt: null,
                      payload: renewed,
                    },
                  }
                : {}),
            },
            () => now,
          ),
          { status: 409 },
        );
      }
      assert.deepEqual(
        sql.prepare("SELECT * FROM temporary_battles").get(),
        original,
      );
    }
    sql.prepare("UPDATE temporary_battles SET finished_at=2000").run();
    assert.equal(
      (
        await new TemporaryBattles(db, () => 2999).readEnvelope(
          "owner",
          battleId,
        )
      ).payload.observationHash,
      "synthetic",
    );
    const crossed = [2999, 3000, 2999];
    assert.equal(
      await new TemporaryBattles(db, () => crossed.shift()).readEnvelope(
        "owner",
        battleId,
      ),
      null,
    );
    assert.equal(
      sql.prepare("SELECT payload FROM temporary_battles").get().payload,
      JSON.stringify(inference),
    );
  } finally {
    sql.close();
  }
});

function fixture() {
  const sql = new DatabaseSync(":memory:");
  sql.exec(
    "CREATE TABLE resource_mutations(owner_id TEXT,resource_id TEXT,request TEXT,created_at INTEGER,mutation_id TEXT DEFAULT 'finish',retirement_applied INTEGER DEFAULT 0)",
  );
  sql.exec(
    readFileSync(
      new URL(
        "../../packages/database/temporary-migrations/0000_temporary.sql",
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
            async first() {
              return sql.prepare(query).get(...args) ?? null;
            },
            async all() {
              return {
                success: true,
                results: sql.prepare(query).all(...args),
              };
            },
            async run() {
              return { success: true, ...sql.prepare(query).run(...args) };
            },
          };
        },
      };
    },
  };
  const store = new TemporaryBattles(db);
  function insert(id, finish = 2000) {
    sql
      .prepare(
        "INSERT INTO temporary_battles VALUES (?,'owner',0,1000,?,NULL,?)",
      )
      .run(
        id,
        finish,
        JSON.stringify({ observations: [], inference: [], environment: [] }),
      );
  }
  return { sql, db, store, insert };
}

test("restore withholds expired and future snapshots before evaluating their payload", async () => {
  let queries = 0;
  let payloadReads = 0;
  const db = {
    prepare() {
      queries++;
      throw new Error("unexpected database access");
    },
  };
  const expiry = 2000 + TEMPORARY_MS;
  for (const now of [999, 1999, expiry, expiry + 1]) {
    const snapshot = {
      id: "battle",
      ownerId: "owner",
      revision: 0,
      lastAcceptedEditAt: 1000,
      finishedAt: 2000,
      deletedAt: null,
      get payload() {
        payloadReads++;
        throw new Error("refused payload evaluated");
      },
    };
    const store = new TemporaryBattles(db, () => now);
    assert.equal(await store.restore("owner", snapshot), null);
  }
  assert.equal(payloadReads, 0);
  assert.equal(queries, 0);
});

test("restore rechecks expiry after encoding without extending lifecycle or writing expired payloads", async () => {
  const expiry = 2000 + TEMPORARY_MS;
  for (const completedAt of [expiry - 2, expiry - 1, expiry, expiry + 1]) {
    const { sql, db, insert } = fixture();
    let now = expiry - 1;
    const store = new TemporaryBattles(db, () => now);
    try {
      insert("battle");
      const before = sql.prepare("SELECT * FROM temporary_battles").get();
      const snapshot = {
        id: "battle",
        ownerId: "owner",
        revision: 0,
        lastAcceptedEditAt: 1000,
        finishedAt: 2000,
        deletedAt: null,
        payload: {
          toJSON() {
            now = completedAt;
            return { observations: [1] };
          },
        },
      };
      let queries = 0;
      const prepare = db.prepare;
      db.prepare = (...args) => {
        queries++;
        return prepare(...args);
      };
      const result = await store.restore("owner", snapshot);
      const after = sql.prepare("SELECT * FROM temporary_battles").get();
      if (completedAt >= expiry) {
        assert.equal(result, null);
        assert.equal(queries, 0);
        assert.deepEqual(after, before);
      } else {
        assert.deepEqual(result, { id: "battle", revision: 1 });
        assert.equal(queries, 1);
        assert.equal(after.last_accepted_edit_at, before.last_accepted_edit_at);
        assert.equal(after.finished_at, before.finished_at);
        assert.deepEqual(JSON.parse(after.payload), { observations: [1] });
      }
      assert.equal(snapshot.revision, 0);
    } finally {
      sql.close();
    }
  }
});

test("restore keeps validated metadata when payload serialization mutates its source", async () => {
  for (const mode of ["redirect", "extend"]) {
    const { sql, db, insert } = fixture();
    const expiry = 2000 + TEMPORARY_MS;
    let now = expiry - 1;
    const store = new TemporaryBattles(db, () => now);
    try {
      insert("battle");
      insert("other", 3000);
      const before = sql
        .prepare("SELECT * FROM temporary_battles ORDER BY id")
        .all();
      const snapshot = await store.read("owner", "battle");
      snapshot.payload = {
        toJSON() {
          snapshot.id = "other";
          snapshot.revision = 9;
          snapshot.lastAcceptedEditAt = 2000;
          snapshot.finishedAt = 3000;
          if (mode === "extend") now = expiry;
          return { observations: [1] };
        },
      };
      const result = await store.restore("owner", snapshot);
      const after = sql
        .prepare("SELECT * FROM temporary_battles ORDER BY id")
        .all();
      assert.deepEqual(after[1], before[1]);
      if (mode === "extend") {
        assert.equal(result, null);
        assert.deepEqual(after, before);
      } else {
        assert.deepEqual(result, { id: "battle", revision: 1 });
        assert.equal(after[0].revision, 1);
        assert.equal(after[0].finished_at, 2000);
        assert.equal(after[0].last_accepted_edit_at, 1000);
        assert.deepEqual(JSON.parse(after[0].payload), { observations: [1] });
      }
    } finally {
      sql.close();
    }
  }
});

test("restore policy and atomic write agree at the safe revision boundary", async () => {
  const { sql, db, insert } = fixture();
  const store = new TemporaryBattles(db, () => 2000);
  try {
    insert("battle", null);
    sql
      .prepare("UPDATE temporary_battles SET revision=? WHERE id='battle'")
      .run(Number.MAX_SAFE_INTEGER - 1);
    const snapshot = await store.read("owner", "battle");
    assert.equal(mayRestoreTemporary(snapshot, snapshot, 2000), true);
    assert.deepEqual(await store.restore("owner", snapshot), {
      id: "battle",
      revision: Number.MAX_SAFE_INTEGER,
    });
    const exhausted = await store.read("owner", "battle");
    assert.equal(mayRestoreTemporary(exhausted, exhausted, 2000), false);
    await assert.rejects(
      store.restore("owner", exhausted),
      /invalid temporary restore metadata/,
    );
    assert.deepEqual(await store.read("owner", "battle"), exhausted);
    assert.equal(exhausted.lastAcceptedEditAt, snapshot.lastAcceptedEditAt);
    assert.equal(exhausted.finishedAt, snapshot.finishedAt);
    assert.equal(snapshot.revision, Number.MAX_SAFE_INTEGER - 1);
  } finally {
    sql.close();
  }
});

test("temporary reads use server time and reject future lifecycle without exposing payload", async () => {
  const { sql, db, insert } = fixture();
  let now = 999;
  const store = new TemporaryBattles(db, () => now);
  try {
    insert("active", null);
    insert("finished", 2000);
    const before = sql
      .prepare("SELECT * FROM temporary_battles ORDER BY id")
      .all();
    await assert.rejects(store.read("owner", "active"), /read lifecycle/);
    now = 1000;
    assert.ok(await store.read("owner", "active"));
    now = 1999;
    await assert.rejects(store.read("owner", "finished"), /read lifecycle/);
    now = 2000;
    assert.ok(await store.read("owner", "finished"));
    now += TEMPORARY_MS - 1;
    assert.ok(await store.read("owner", "finished"));
    now++;
    assert.equal(await store.read("owner", "finished"), null);
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles ORDER BY id").all(),
      before,
    );
  } finally {
    sql.close();
  }
});

test("temporary reads reject invalid identity and time before consulting the adapter", async () => {
  const store = new TemporaryBattles({
    prepare() {
      assert.fail("invalid read must not consult database");
    },
  });
  for (const now of [null, NaN, Infinity, -1, 0.5, Number.MAX_SAFE_INTEGER + 1])
    await assert.rejects(store.read("owner", "missing", now), /read time/);
  for (const [owner, id] of [
    ["", "id"],
    ["owner", ""],
    [null, "id"],
  ])
    await assert.rejects(store.read(owner, id, 0), /identity/);
});

test("temporary import CAS preserves lifecycle and permits only one concurrent restore", async () => {
  const { sql, db, insert } = fixture();
  let now = 3000;
  const store = new TemporaryBattles(db, () => now);
  try {
    for (const finish of [null, 2000]) {
      const id = finish === null ? "active" : "finished";
      insert(id, finish);
      const snapshot = await store.read("owner", id, now);
      assert.equal(snapshot.finishedAt, finish);
      assert.equal(snapshot.effectiveFinishedAt, finish ?? 1000 + ABANDONED_MS);
      snapshot.payload = { observations: ["imported"] };
      const results = await Promise.all([
        store.restore("owner", snapshot),
        store.restore("owner", snapshot),
      ]);
      assert.equal(results.filter(Boolean).length, 1);
      assert.deepEqual(results.find(Boolean), { id, revision: 1 });
      const restored = await store.read("owner", id, now);
      assert.deepEqual(restored.payload, snapshot.payload);
      assert.equal(restored.lastAcceptedEditAt, snapshot.lastAcceptedEditAt);
      assert.equal(restored.finishedAt, snapshot.finishedAt);
      assert.equal(restored.expiresAt, snapshot.expiresAt);
      now++;
      assert.equal(await store.restore("owner", snapshot), null);
    }
  } finally {
    sql.close();
  }
});

test("temporary import rejects forged, stale, missing and tombstoned authority", async () => {
  const { sql, db, insert } = fixture();
  let now = 3000;
  const store = new TemporaryBattles(db, () => now);
  try {
    insert("source", null);
    const snapshot = await store.read("owner", "source", now);
    const before = sql.prepare("SELECT * FROM temporary_battles").get();
    for (const change of [
      { id: "missing" },
      { revision: 1 },
      { lastAcceptedEditAt: 1001 },
      { finishedAt: 2000 },
    ])
      assert.equal(
        await store.restore("owner", { ...snapshot, ...change }),
        null,
      );
    await assert.rejects(store.restore("other", snapshot), /restore metadata/);
    assert.deepEqual(
      sql.prepare("SELECT * FROM temporary_battles").get(),
      before,
    );
    await store.edit("owner", "source", 0, { observations: ["newer"] });
    assert.equal(await store.restore("owner", snapshot), null);
    const current = await store.read("owner", "source", now);
    now = current.expiresAt;
    await sweepTemporary(store, now);
    assert.equal(await store.restore("owner", current), null);
    // Even a forged fresh timestamp cannot turn a tombstone into a live row.
    assert.equal(
      await store.restore("owner", { ...current, lastAcceptedEditAt: now }),
      null,
    );
    assert.equal(
      sql.prepare("SELECT payload FROM temporary_battles").get().payload,
      null,
    );
  } finally {
    sql.close();
  }
});

test("temporary import honors exact expiry and never renews abandoned records", async () => {
  for (const finish of [null, 2000])
    for (const offset of [-1, 0, 1]) {
      const { sql, db, insert } = fixture();
      insert("boundary", finish);
      let now = 3000;
      const store = new TemporaryBattles(db, () => now);
      try {
        const snapshot = await store.read("owner", "boundary", now);
        now = snapshot.expiresAt + offset;
        const result = await store.restore("owner", snapshot);
        assert.equal(Boolean(result), offset < 0);
        const row = sql.prepare("SELECT * FROM temporary_battles").get();
        assert.equal(row.last_accepted_edit_at, 1000);
        assert.equal(row.finished_at, finish);
        assert.equal(row.revision, offset < 0 ? 1 : 0);
        if (offset < 0) {
          assert.equal(await store.edit("owner", "boundary", 1, {}), null);
          assert.equal(await store.finish("owner", "boundary", 1), null);
        }
      } finally {
        sql.close();
      }
    }
});

test("temporary import validates input and rejects malformed adapter confirmations", async () => {
  let accesses = 0;
  let response = { id: "battle", revision: 1 };
  let now = 3000;
  const store = new TemporaryBattles(
    {
      prepare() {
        accesses++;
        return { bind: () => ({ first: async () => response }) };
      },
    },
    () => now,
  );
  const snapshot = {
    id: "battle",
    ownerId: "owner",
    revision: 0,
    deletedAt: null,
    lastAcceptedEditAt: 1000,
    finishedAt: 2000,
    payload: {},
  };
  for (const change of [
    { id: "" },
    { ownerId: "other" },
    { deletedAt: 1 },
    { revision: -1 },
    { revision: Number.MAX_SAFE_INTEGER },
    { lastAcceptedEditAt: NaN },
    { finishedAt: 999 },
    { payload: undefined },
    { payload: "あ".repeat(350000) },
  ])
    await assert.rejects(store.restore("owner", { ...snapshot, ...change }));
  for (now of [999, 1999])
    assert.equal(await store.restore("owner", snapshot), null);
  assert.equal(accesses, 0);
  now = 3000;
  for (response of [
    undefined,
    false,
    [],
    {},
    { id: "other", revision: 1 },
    { id: "battle", revision: 0 },
  ])
    await assert.rejects(store.restore("owner", snapshot), /write result/);
});

test("action-order payload edits reload and are erased at seven days without restore resurrection", async () => {
  const { sql, db } = fixture();
  let now = 1000;
  const store = new TemporaryBattles(db, () => now);
  const payload = {
    actionOrder: {
      order: "before",
      samePriority: true,
      trickRoom: null,
      attackerTailwind: null,
      defenderTailwind: false,
    },
  };
  try {
    await store.create("owner", "speed", payload);
    assert.deepEqual(
      (await store.read("owner", "speed", now)).payload,
      payload,
    );
    now = 2000;
    const edited = {
      actionOrder: { ...payload.actionOrder, order: "after", trickRoom: true },
    };
    await store.edit("owner", "speed", 0, edited);
    assert.deepEqual((await store.read("owner", "speed", now)).payload, edited);
    now = 3000;
    await store.finish("owner", "speed", 1);
    const saved = await store.read("owner", "speed", now);
    now = 3000 + TEMPORARY_MS - 1;
    assert.deepEqual((await store.read("owner", "speed", now)).payload, edited);
    now++;
    assert.equal(await store.read("owner", "speed", now), null);
    assert.equal(await store.restore("owner", saved), null);
    await sweepTemporary(store, now);
    assert.equal(
      sql
        .prepare("SELECT payload FROM temporary_battles WHERE id='speed'")
        .get().payload,
      null,
    );
    assert.equal(await store.restore("owner", saved), null);
  } finally {
    sql.close();
  }
});

test("manual temporary writes use server time and stale retries never extend retention", async () => {
  const { sql, db } = fixture();
  let now = 1000;
  const store = new TemporaryBattles(db, () => now);
  try {
    assert.deepEqual(
      await store.create("owner", "manual", { observations: [] }),
      {
        id: "manual",
        revision: 0,
      },
    );
    now = 2000;
    assert.deepEqual(
      await store.edit("owner", "manual", 0, { observations: [1] }),
      {
        id: "manual",
        revision: 1,
      },
    );
    now = 3000;
    assert.equal(
      await store.edit("owner", "manual", 0, { observations: [1] }),
      null,
    );
    assert.equal(await store.create("owner", "manual", {}), null);
    const edited = await store.read("owner", "manual", now);
    assert.equal(edited.lastAcceptedEditAt, 2000);
    assert.deepEqual(edited.payload, { observations: [1] });
    assert.deepEqual(await store.finish("owner", "manual", 1), {
      id: "manual",
      revision: 2,
    });
    now = 4000;
    assert.equal(await store.finish("owner", "manual", 1), null);
    assert.equal(await store.finish("owner", "manual", 2), null);
    assert.equal(await store.edit("owner", "manual", 2, {}), null);
    const finished = await store.read("owner", "manual", now);
    assert.equal(finished.lastAcceptedEditAt, 2000);
    assert.equal(finished.finishedAt, 3000);
    assert.equal(finished.expiresAt, 3000 + TEMPORARY_MS);
    assert.equal(await store.read("owner", "manual", finished.expiresAt), null);
    await sweepTemporary(store, finished.expiresAt);
    assert.equal(await store.create("owner", "manual", {}), null);
    assert.equal(await store.create("other", "manual", {}), null);
    assert.equal(await store.edit("owner", "manual", 2, {}), null);
    assert.equal(
      sql.prepare("SELECT payload FROM temporary_battles").get().payload,
      null,
    );
  } finally {
    sql.close();
  }
});

test("temporary writes isolate owners and enforce abandonment and clock boundaries atomically", async () => {
  for (const operation of ["edit", "finish"])
    for (const offset of [-1, 0, 1]) {
      const { sql, db, insert } = fixture();
      insert("boundary", null);
      let now = 1000 + ABANDONED_MS + offset;
      const store = new TemporaryBattles(db, () => now);
      try {
        const before = sql.prepare("SELECT * FROM temporary_battles").get();
        assert.equal(await store[operation]("other", "boundary", 0, {}), null);
        assert.equal(await store[operation]("owner", "missing", 0, {}), null);
        assert.equal(await store[operation]("owner", "boundary", 1, {}), null);
        now = 999;
        assert.equal(await store[operation]("owner", "boundary", 0, {}), null);
        assert.deepEqual(
          sql.prepare("SELECT * FROM temporary_battles").get(),
          before,
        );
        now = 1000 + ABANDONED_MS + offset;
        const result = await store[operation]("owner", "boundary", 0, {});
        if (offset < 0)
          assert.deepEqual(result, { id: "boundary", revision: 1 });
        else {
          assert.equal(result, null);
          assert.deepEqual(
            sql.prepare("SELECT * FROM temporary_battles").get(),
            before,
          );
        }
      } finally {
        sql.close();
      }
    }
});

test("temporary CAS admits only one competing edit or finish and bounds UTF-8 payloads", async () => {
  const { sql, db } = fixture();
  let now = 1000;
  const store = new TemporaryBattles(db, () => now);
  try {
    for (const name of ["0001_mutations.sql", "0002_inference_capacity.sql"])
      sql.exec(
        readFileSync(
          new URL(
            `../../packages/database/temporary-migrations/${name}`,
            import.meta.url,
          ),
          "utf8",
        ),
      );
    // Two JSON quotes plus 1048574 ASCII bytes fill the exact DDL byte limit.
    await store.create("owner", "race", "a".repeat(1048574));
    await assert.rejects(
      store.edit("owner", "race", 0, "a".repeat(1048575)),
      /payload/,
    );
    now = 2000;
    const results = await Promise.all([
      store.edit("owner", "race", 0, { observations: [1] }),
      store.finish("owner", "race", 0),
    ]);
    assert.equal(results.filter(Boolean).length, 1);
    const row = await store.read("owner", "race", now);
    assert.equal(row.revision, 1);
    assert.equal(row.lastAcceptedEditAt, 2000);
    assert.deepEqual(row.payload, { observations: [1] });
    assert.equal(await store.finish("owner", "race", 0), null);
    assert.deepEqual(await store.finish("owner", "race", 1), {
      id: "race",
      revision: 2,
    });
  } finally {
    sql.close();
  }
});

test("temporary write input validation runs before database access", async () => {
  let accesses = 0;
  const store = new TemporaryBattles(
    {
      prepare() {
        accesses++;
        throw new Error("unexpected DB");
      },
    },
    () => 1000,
  );
  for (const owner of ["", null, 1])
    await assert.rejects(store.create(owner, "battle", {}), /identity/);
  for (const id of ["", null, 1])
    await assert.rejects(store.finish("owner", id, 0), /identity/);
  for (const revision of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER])
    await assert.rejects(
      store.edit("owner", "battle", revision, {}),
      /revision/,
    );
  for (const payload of [undefined, "あ".repeat(350000)])
    await assert.rejects(store.create("owner", "battle", payload), /payload/);
  const cycle = {};
  cycle.self = cycle;
  await assert.rejects(store.edit("owner", "battle", 0, cycle), TypeError);
  for (const time of [-1, 0.5, NaN, Number.MAX_SAFE_INTEGER]) {
    store.now = () => time;
    await assert.rejects(store.create("owner", "battle", {}), /timestamp/);
    await assert.rejects(store.finish("owner", "battle", 0), /timestamp/);
  }
  assert.equal(accesses, 0);
});

test("temporary writes reject malformed adapter confirmations", async () => {
  for (const row of [
    undefined,
    false,
    [],
    {},
    { id: "other", revision: 0 },
    { id: "battle", revision: 5 },
  ]) {
    const store = new TemporaryBattles(
      {
        prepare() {
          return {
            bind() {
              return { first: async () => row };
            },
          };
        },
      },
      () => 1000,
    );
    await assert.rejects(store.create("owner", "battle", {}), /write result/);
    await assert.rejects(store.edit("owner", "battle", 0, {}), /write result/);
    await assert.rejects(store.finish("owner", "battle", 0), /write result/);
  }
});

test("temporary DDL rejects metadata that would break lifecycle scanning", async () => {
  const { sql, store, insert } = fixture();
  try {
    insert("battle", null);
    for (const [column, value] of [
      ["revision", 0.5],
      ["last_accepted_edit_at", 1000.5],
      ["last_accepted_edit_at", Number.MAX_SAFE_INTEGER],
      ["finished_at", 2000.5],
      ["finished_at", 999],
      ["finished_at", 1001 + ABANDONED_MS],
      ["deleted_at", 0.5],
      ["deleted_at", Number.MAX_SAFE_INTEGER + 1],
    ]) {
      // Include payload=NULL for tombstone attempts so the failure tests the
      // timestamp constraint rather than the payload/tombstone invariant.
      const payload = column === "deleted_at" ? ", payload=NULL" : "";
      assert.throws(() =>
        sql
          .prepare(`UPDATE temporary_battles SET ${column}=?${payload}`)
          .run(value),
      );
    }
    assert.ok(await store.read("owner", "battle", 2000));
    const latestEdit = Number.MAX_SAFE_INTEGER - ABANDONED_MS - TEMPORARY_MS;
    sql
      .prepare("UPDATE temporary_battles SET last_accepted_edit_at=?")
      .run(latestEdit);
    assert.ok(await store.read("owner", "battle", latestEdit));
    assert.equal(
      await store.read("owner", "battle", Number.MAX_SAFE_INTEGER),
      null,
    );
    assert.deepEqual(await sweepTemporary(store, Number.MAX_SAFE_INTEGER), {
      expired: 1,
    });
  } finally {
    sql.close();
  }
});

test("unknown, missing and ambiguous cron routes never access storage", async () => {
  let accesses = 0;
  const env = new Proxy(
    {
      DATABASE_BACKUP_CRON: "0 0 * * *",
      TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
    },
    {
      get(target, key) {
        if (["DB", "BACKUP", "TEMPORARY_DB"].includes(key)) {
          accesses++;
          throw new Error("unexpected storage access");
        }
        return target[key];
      },
    },
  );
  for (const event of [
    undefined,
    {},
    { cron: null },
    { cron: " " },
    { cron: "0 1 * * *" },
  ])
    await assert.rejects(worker.scheduled(event, env), /scheduled_route/);
  for (const cron of ["0 0 * * *", "*/5 * * * *"])
    await assert.rejects(
      worker.scheduled(
        { cron },
        { ...env, TEMPORARY_CLEANUP_CRON: "0 0 * * *" },
      ),
      /invalid_scheduled_route/,
    );
  await assert.rejects(
    worker.scheduled({ cron: "*/5 * * * *" }, {}),
    /unknown_scheduled_route/,
  );
  assert.equal(accesses, 0);
});

test("scheduled cleanup uses actual UTC time and the independent binding only", async (t) => {
  const temporary = fixture();
  const permanent = fixture();
  try {
    temporary.insert("expired");
    temporary.insert("live", 2001);
    permanent.insert("must-remain");
    t.mock.method(Date, "now", () => 2000 + TEMPORARY_MS);
    assert.deepEqual(
      await worker.scheduled(
        { cron: "*/5 * * * *", scheduledTime: 1000 },
        {
          DB: permanent.db,
          TEMPORARY_DB: temporary.db,
          TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
        },
      ),
      { expired: 1 },
    );
    assert.equal(
      temporary.sql
        .prepare("SELECT payload FROM temporary_battles WHERE id='expired'")
        .get().payload,
      null,
    );
    assert.ok(await temporary.store.read("owner", "live", Date.now()));
    assert.ok(
      permanent.sql.prepare("SELECT payload FROM temporary_battles").get()
        .payload,
    );
    assert.deepEqual(
      await worker.scheduled(
        { cron: "*/5 * * * *" },
        {
          DB: permanent.db,
          TEMPORARY_DB: temporary.db,
          TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
        },
      ),
      { expired: 0 },
    );
  } finally {
    temporary.sql.close();
    permanent.sql.close();
  }
});

test("scheduled retirement and cleanup share 50 queries and resume durable remaining work", async (t) => {
  const permanent = fixture();
  const temporary = fixture();
  let queries = 0;
  const budgeted = (db) => ({
    prepare(query) {
      const statement = db.prepare(query);
      return {
        bind(...args) {
          const bound = statement.bind(...args);
          return Object.fromEntries(
            ["first", "all", "run"].map((method) => [
              method,
              async () => {
                assert.ok(
                  ++queries <= 50,
                  "D1 invocation query limit exceeded",
                );
                return bound[method]();
              },
            ]),
          );
        },
      };
    },
  });
  try {
    // Live rows sort first but must never starve the expired work.
    temporary.insert("aaa-live", 2001);
    temporary.insert("aaa-active", null);
    for (let index = 0; index < 21; index++) {
      const id = `battle-${String(index).padStart(2, "0")}`;
      temporary.insert(id, null);
      permanent.sql
        .prepare(
          "INSERT INTO resource_mutations(owner_id,resource_id,mutation_id,request,created_at) VALUES (?,?,?,?,?)",
        )
        .run(
          "owner",
          id,
          id,
          JSON.stringify({ payload: { kind: "battle", status: "finished" } }),
          2000,
        );
    }
    // Include an abandoned battle, which must use the same expiry predicate.
    temporary.insert("abandoned", null);
    temporary.sql
      .prepare(
        "UPDATE temporary_battles SET last_accepted_edit_at=0 WHERE id='abandoned'",
      )
      .run();
    const now = 2000 + TEMPORARY_MS;
    t.mock.method(Date, "now", () => now);
    const env = {
      DB: budgeted(permanent.db),
      TEMPORARY_DB: budgeted(temporary.db),
      TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
    };
    for (const [expired, expectedQueries] of [
      [8, 50],
      [8, 50],
      [5, 11],
      [0, 2],
    ]) {
      queries = 0;
      // Recreate the worker: continuation must survive process restarts.
      assert.deepEqual(
        await createWorker().scheduled(
          { cron: env.TEMPORARY_CLEANUP_CRON },
          env,
        ),
        { expired },
      );
      assert.equal(queries, expectedQueries);
    }
    assert.equal(
      permanent.sql
        .prepare(
          "SELECT COUNT(*) AS n FROM resource_mutations WHERE retirement_applied=0",
        )
        .get().n,
      0,
    );
    assert.equal(
      temporary.sql
        .prepare(
          "SELECT COUNT(*) AS n FROM temporary_battles WHERE id LIKE 'battle-%' AND payload IS NOT NULL",
        )
        .get().n,
      0,
    );
    assert.equal(
      temporary.sql
        .prepare(
          "SELECT COUNT(*) AS n FROM temporary_battles WHERE id LIKE 'aaa-%' AND payload IS NOT NULL",
        )
        .get().n,
      2,
    );
    t.mock.method(Date, "now", () => ABANDONED_MS + TEMPORARY_MS);
    queries = 0;
    assert.deepEqual(
      await createWorker().scheduled({ cron: env.TEMPORARY_CLEANUP_CRON }, env),
      { expired: 2 },
    );
  } finally {
    permanent.sql.close();
    temporary.sql.close();
  }
});

test("scheduled cleanup erases expired payloads even when retirement handoff fails", async (t) => {
  const temporary = fixture();
  const failure = new Error("permanent database unavailable");
  try {
    temporary.insert("expired");
    temporary.insert("live", 2001);
    t.mock.method(Date, "now", () => 2000 + TEMPORARY_MS);
    await assert.rejects(
      worker.scheduled(
        { cron: "*/5 * * * *" },
        {
          DB: {
            prepare() {
              throw failure;
            },
          },
          TEMPORARY_DB: temporary.db,
          TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
        },
      ),
      (error) => error === failure,
    );
    assert.equal(
      temporary.sql
        .prepare("SELECT payload FROM temporary_battles WHERE id='expired'")
        .get().payload,
      null,
    );
    assert.ok(await temporary.store.read("owner", "live", Date.now()));
  } finally {
    temporary.sql.close();
  }
});

test("scheduled cleanup fails closed for missing/shared bindings and storage errors", async () => {
  const f = fixture();
  try {
    f.insert("untouched");
    await assert.rejects(
      worker.scheduled(
        { cron: "*/5 * * * *" },
        { DB: f.db, TEMPORARY_CLEANUP_CRON: "*/5 * * * *" },
      ),
      /independent/,
    );
    await assert.rejects(
      worker.scheduled(
        { cron: "*/5 * * * *" },
        { DB: f.db, TEMPORARY_DB: f.db, TEMPORARY_CLEANUP_CRON: "*/5 * * * *" },
      ),
      /independent/,
    );
    assert.ok(
      f.sql.prepare("SELECT payload FROM temporary_battles").get().payload,
    );
    await assert.rejects(
      worker.scheduled(
        { cron: "*/5 * * * *" },
        {
          DB: f.db,
          TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
          TEMPORARY_DB: {
            prepare() {
              throw new Error("storage unavailable");
            },
          },
        },
      ),
      /storage unavailable/,
    );
  } finally {
    f.sql.close();
  }
});

test("temporary DB guards reads before cleanup and atomically leaves payload-free tombstones", async () => {
  const { sql, store, insert } = fixture();
  try {
    insert("expired");
    insert("live", 2001);
    const now = 2000 + TEMPORARY_MS;
    assert.ok(await store.read("owner", "expired", now - 1));
    assert.equal(await store.read("other", "expired", now - 1), null);
    assert.equal(await store.read("owner", "expired", now), null);
    assert.deepEqual(await sweepTemporary(store, now), { expired: 1 });
    const tombstone = sql
      .prepare("SELECT * FROM temporary_battles WHERE id='expired'")
      .get();
    assert.equal(tombstone.payload, null);
    assert.equal(tombstone.deleted_at, now);
    assert.ok(await store.read("owner", "live", now));
    assert.deepEqual(await sweepTemporary(store, now), { expired: 0 });
    assert.equal(
      mayRestoreTemporary(
        { id: "expired" },
        { deletedAt: tombstone.deleted_at },
        now,
      ),
      false,
    );
    assert.throws(() => insert("expired"));
    assert.throws(() =>
      sql
        .prepare("UPDATE temporary_battles SET payload='{}' WHERE id='expired'")
        .run(),
    );
  } finally {
    sql.close();
  }
});

test("live temporary reads recheck expiry after delayed database responses", async () => {
  const deadline = 2000 + TEMPORARY_MS;
  for (const completedAt of [deadline - 1, deadline, deadline + 1]) {
    let now = deadline - 1;
    let complete;
    const pending = new Promise((resolve) => {
      complete = resolve;
    });
    const store = new TemporaryBattles(
      { prepare: () => ({ bind: () => ({ first: () => pending }) }) },
      () => now,
    );
    const reading = store.read("owner", "battle");
    now = completedAt;
    complete({
      id: "battle",
      owner_id: "owner",
      revision: 0,
      last_accepted_edit_at: 1000,
      finished_at: 2000,
      deleted_at: null,
      // Expired records must be withheld before parsing even corrupt payloads.
      payload: completedAt < deadline ? "{}" : "{",
    });
    const result = await reading;
    if (completedAt < deadline) assert.deepEqual(result.payload, {});
    else assert.equal(result, null);
  }
});

test("temporary reads reject mismatched and malformed adapter responses", async () => {
  const valid = {
    id: "battle",
    owner_id: "owner",
    revision: 0,
    last_accepted_edit_at: 1000,
    finished_at: 2000,
    deleted_at: null,
    payload: '{"observations":[]}',
  };
  let response = valid;
  const store = new TemporaryBattles({
    prepare: () => ({
      bind: (...args) => {
        assert.deepEqual(args, ["battle", "owner"]);
        return { first: async () => response };
      },
    }),
  });
  for (response of [
    undefined,
    false,
    0,
    "battle",
    [],
    {},
    { ...valid, id: "other" },
    { ...valid, owner_id: "other" },
    { ...valid, revision: -1 },
    { ...valid, revision: 0.5 },
    { ...valid, revision: Number.MAX_SAFE_INTEGER + 1 },
    { ...valid, deleted_at: undefined },
    { ...valid, deleted_at: -1 },
    { ...valid, payload: null },
    { ...valid, payload: {} },
    { ...valid, payload: "{" },
    { ...valid, finished_at: 999 },
  ])
    await assert.rejects(store.read("owner", "battle", 2000));
  for (const revision of [0, Number.MAX_SAFE_INTEGER]) {
    response = { ...valid, revision };
    const result = await store.read("owner", "battle", 2000);
    assert.equal(result.revision, revision);
    assert.deepEqual(result.payload, { observations: [] });
  }
  // Both ASCII and multi-byte JSON must obey the DDL/write UTF-8 byte limit.
  // Adapter corruption must not bypass it merely because JS length is smaller.
  for (const [character, count] of [
    ["a", 65533],
    ["あ", 21844],
  ]) {
    const payload = JSON.stringify(character.repeat(count));
    for (const size of [1048575, 1048576]) {
      response = {
        ...valid,
        payload: payload.padEnd(
          size - Buffer.byteLength(payload) + payload.length,
        ),
      };
      assert.equal(Buffer.byteLength(response.payload), size);
      assert.equal(
        (await store.read("owner", "battle", 2000)).payload,
        character.repeat(count),
      );
    }
    response = { ...response, payload: `${response.payload} ` };
    assert.equal(Buffer.byteLength(response.payload), 1048577);
    await assert.rejects(store.read("owner", "battle", 2000), /read payload/);
    // Expiry and tombstones withhold even oversized payloads before parsing.
    assert.equal(
      await store.read("owner", "battle", 2000 + TEMPORARY_MS),
      null,
    );
    response = { ...response, deleted_at: 2000 };
    assert.equal(await store.read("owner", "battle", 2000), null);
  }
  for (response of [null, { ...valid, deleted_at: 2000, payload: null }])
    assert.equal(await store.read("owner", "battle", 2000), null);
  // Expired payloads are never parsed or exposed, even before cleanup.
  response = { ...valid, payload: "{" };
  assert.equal(await store.read("owner", "battle", 2000 + TEMPORARY_MS), null);
});

test("cleanup uses CAS against concurrent manual edits and cannot accept forged expiry", async () => {
  const { sql, store, insert } = fixture();
  try {
    insert("battle", null);
    const [before] = await Array.fromAsync(store.listMetadata());
    sql
      .prepare("UPDATE temporary_battles SET last_accepted_edit_at=2000")
      .run();
    assert.equal(await store.expire(before, {}, 40 * 86400000), false);
    const [current] = await Array.fromAsync(store.listMetadata());
    assert.equal(await store.expire(current, { expired: true }, 2000), false);
    assert.ok(await store.read("owner", "battle", 2000));
    assert.equal(await store.expire(current, {}, 40 * 86400000), true);
  } finally {
    sql.close();
  }
});

test("expiry rejects malformed adapter results and stops the sweep", async () => {
  const record = {
    id: "battle",
    ownerId: "owner",
    revision: 0,
    lastAcceptedEditAt: 1000,
    finishedAt: 2000,
    deletedAt: null,
  };
  const now = 2000 + TEMPORARY_MS;
  for (const response of [
    undefined,
    false,
    0,
    "battle",
    {},
    [],
    { success: false },
    { id: "other" },
  ]) {
    let calls = 0;
    const store = new TemporaryBattles({
      prepare() {
        return {
          bind() {
            return {
              async first() {
                calls++;
                return response;
              },
            };
          },
        };
      },
    });
    store.listMetadata = async function* () {
      yield record;
      yield { ...record, id: "later" };
    };
    await assert.rejects(
      sweepTemporary(store, now),
      /invalid temporary expiry result/,
    );
    assert.equal(calls, 1);
  }
});

test("metadata scan pages without reading payloads or skipping records", async () => {
  const { sql, store, insert } = fixture();
  try {
    for (let i = 0; i < 205; i++) insert(`battle-${i}`);
    const records = await Array.fromAsync(store.listMetadata());
    assert.equal(records.length, 205);
    assert.equal(new Set(records.map((r) => r.id)).size, 205);
    assert.ok(records.every((r) => !("payload" in r)));
    assert.deepEqual(await sweepTemporary(store, 2000 + TEMPORARY_MS), {
      expired: 205,
    });
  } finally {
    sql.close();
  }
});

test("metadata scan rejects failed or unordered pages before cleanup", async () => {
  for (const page of [
    null,
    {},
    { success: false, results: [] },
    { success: false, results: [{ id: "a" }] },
    { results: [] },
    { success: null, results: [] },
    { success: 1, results: [] },
    { success: "true", results: [] },
    { success: true, results: {} },
    { success: true, results: [{ id: "" }] },
    { success: true, results: [{ id: 1 }] },
    { success: true, results: [{ id: "a" }, { id: "a" }] },
    { success: true, results: [{ id: "b" }, { id: "a" }] },
    { success: true, results: Array(1) },
  ]) {
    let expired = 0;
    const store = new TemporaryBattles({
      prepare: () => ({ bind: () => ({ all: async () => page }) }),
    });
    store.expire = async () => {
      expired++;
      return true;
    };
    await assert.rejects(sweepTemporary(store, 1000), /metadata/);
    assert.equal(expired, 0);
  }
});

test("metadata scan enforces page size and explicit success before any cleanup", async () => {
  const rows = Array.from({ length: 101 }, (_, index) => ({
    id: String(index).padStart(3, "0"),
    owner_id: "owner",
    revision: 0,
    last_accepted_edit_at: 1000,
    finished_at: 2000,
    deleted_at: null,
  }));
  const now = 2000 + TEMPORARY_MS;
  for (const page of [
    { results: rows.slice(0, 1) },
    { success: false, results: rows.slice(0, 1) },
    { success: true, results: rows },
  ]) {
    let expired = 0;
    const store = new TemporaryBattles({
      prepare: () => ({ bind: () => ({ all: async () => page }) }),
    });
    store.expire = async () => {
      expired++;
      return true;
    };
    await assert.rejects(sweepTemporary(store, now), /metadata/);
    assert.equal(expired, 0);
  }
  for (const count of [0, 1, 100]) {
    let scans = 0;
    const expired = [];
    const store = new TemporaryBattles({
      prepare: () => ({
        bind: () => ({
          all: async () => ({
            success: true,
            results: scans++ === 0 ? rows.slice(0, count) : [],
          }),
        }),
      }),
    });
    store.expire = async (record) => {
      expired.push(record.id);
      return true;
    };
    assert.deepEqual(await sweepTemporary(store, now), { expired: count });
    assert.deepEqual(
      expired,
      rows.slice(0, count).map((row) => row.id),
    );
    assert.equal(scans, count === 0 ? 1 : 2);
  }
});

test("metadata scan rejects repeated pages and follows SQLite Unicode ordering", async () => {
  let pages = 0;
  const store = new TemporaryBattles({
    prepare: () => ({
      bind: () => ({
        all: async () => {
          pages++;
          return {
            success: true,
            results: [
              {
                id: "a",
                owner_id: "owner",
                revision: 0,
                last_accepted_edit_at: 1000,
                finished_at: 2000,
                deleted_at: null,
              },
            ],
          };
        },
      }),
    }),
  });
  await assert.rejects(Array.fromAsync(store.listMetadata()), /metadata/);
  assert.equal(pages, 2);
  const f = fixture();
  try {
    for (const id of ["a", "\uE000", "\u{10000}"]) f.insert(id);
    assert.deepEqual(
      (await Array.fromAsync(f.store.listMetadata())).map((row) => row.id),
      ["a", "\uE000", "\u{10000}"],
    );
  } finally {
    f.sql.close();
  }
});

test("invalid lifecycle anywhere in a page prevents all cleanup in that page", async () => {
  const valid = {
    id: "a",
    owner_id: "owner",
    revision: 0,
    last_accepted_edit_at: 1000,
    finished_at: 2000,
    deleted_at: null,
  };
  for (const change of [
    { owner_id: "" },
    { owner_id: null },
    { revision: -1 },
    { revision: 0.5 },
    { revision: Number.MAX_SAFE_INTEGER + 1 },
    { deleted_at: 2000 },
    { deleted_at: undefined },
    { last_accepted_edit_at: NaN },
    { last_accepted_edit_at: Number.MAX_SAFE_INTEGER },
    { finished_at: 999 },
    { finished_at: 1001 + ABANDONED_MS },
  ]) {
    let expired = 0;
    const store = new TemporaryBattles({
      prepare: () => ({
        bind: () => ({
          all: async () => ({
            success: true,
            results: [valid, { ...valid, id: "b", ...change }],
          }),
        }),
      }),
    });
    store.expire = async () => {
      expired++;
      return true;
    };
    await assert.rejects(
      sweepTemporary(store, TEMPORARY_MS + 2000),
      /metadata/,
    );
    assert.equal(expired, 0);
  }
});

test("accepted battle finish survives failed propagation and clamps concurrent edits on retry", async () => {
  const permanent = fixture();
  const temporary = fixture();
  try {
    const id = "00000000-0000-4000-8000-000000000001";
    temporary.insert(id, null);
    const originalPayload = {
      expiresAt: new Date(14 * 86_400_000).toISOString(),
      savedInference: { source: "synthetic" },
    };
    // Simulate an edit accepted while the two databases were being updated.
    temporary.sql
      .prepare(
        "UPDATE temporary_battles SET last_accepted_edit_at=3000,payload=?",
      )
      .run(JSON.stringify(originalPayload));
    permanent.sql
      .prepare(
        "INSERT INTO resource_mutations(owner_id,resource_id,request,created_at) VALUES (?,?,?,?)",
      )
      .run(
        "owner",
        id,
        JSON.stringify({ payload: { kind: "battle", status: "finished" } }),
        2000,
      );
    await assert.rejects(
      reconcileBattleRetirement(
        permanent.db,
        {
          prepare() {
            throw new Error("offline");
          },
        },
        "owner",
        id,
      ),
      /offline/,
    );
    assert.deepEqual(
      JSON.parse(
        temporary.sql.prepare("SELECT payload FROM temporary_battles").get()
          .payload,
      ),
      originalPayload,
    );
    await reconcileBattleRetirements(permanent.db, temporary.db);
    const row = temporary.sql.prepare("SELECT * FROM temporary_battles").get();
    assert.equal(row.finished_at, 2000);
    assert.equal(row.revision, 1);
    assert.equal(row.last_accepted_edit_at, 2000);
    const retiredPayload = JSON.parse(row.payload);
    assert.equal(
      retiredPayload.expiresAt,
      new Date(2000 + TEMPORARY_MS).toISOString(),
    );
    assert.equal("savedInference" in retiredPayload, false);
    await reconcileBattleRetirement(permanent.db, temporary.db, "owner", id);
    await reconcileBattleRetirements(permanent.db, temporary.db);
    assert.deepEqual(
      temporary.sql.prepare("SELECT * FROM temporary_battles").get(),
      row,
    );
    const store = new TemporaryBattles(temporary.db, () => 2000 + TEMPORARY_MS);
    assert.equal(await store.read("owner", id), null);
    assert.equal(await store.edit("owner", id, 0, {}), null);
    assert.deepEqual(await sweepTemporary(store, 2000 + TEMPORARY_MS), {
      expired: 1,
    });
    assert.equal(
      temporary.sql.prepare("SELECT payload FROM temporary_battles").get()
        .payload,
      null,
    );
  } finally {
    permanent.sql.close();
    temporary.sql.close();
  }
});

test("temporary API enforces the durable long-term finish on reads and both edit paths", async () => {
  const f = fixture();
  f.sql.exec(
    readFileSync(
      new URL(
        "../../packages/database/temporary-migrations/0001_mutations.sql",
        import.meta.url,
      ),
      "utf8",
    ),
  );
  const id = "00000000-0000-4000-8000-000000000001";
  let now = 1000;
  const product = {
    prepare(query) {
      return {
        bind: () => ({
          first: async () =>
            query.includes("resource_mutations")
              ? { finished_at: 2000 }
              : { status: "approved" },
        }),
      };
    },
  };
  const app = createApi(
    product,
    { origin: "https://example.test" },
    {
      api: { getSession: async () => ({ user: { id: "owner" } }) },
    },
    () => now,
  );
  const payload = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: id,
    moves: [],
    abilityId: null,
    itemId: { kind: "unknown" },
  };
  try {
    await new TemporaryBattles(f.db, () => now).writeEnvelope(
      "owner",
      id,
      payload,
    );
    now = 3000;
    const request = (path = "", body) =>
      app.request(
        `https://example.test/api/temporary/${id}${path}`,
        body
          ? {
              method: "POST",
              headers: {
                origin: "https://example.test",
                "Content-Type": "application/json",
              },
              body: JSON.stringify(body),
            }
          : {},
        { TEMPORARY_DB: f.db },
      );
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal((await response.json()).finishedAt, 2000);
    assert.equal(
      (await request("/edit", { revision: 0, payload })).status,
      409,
    );
    assert.equal(
      (
        await request("/sync", {
          schemaVersion: 1,
          mutationId: crypto.randomUUID(),
          operation: "edit",
          baseRevision: 0,
          payload,
        })
      ).status,
      409,
    );
    now = 2000 + TEMPORARY_MS;
    assert.equal((await request()).status, 404);
  } finally {
    f.sql.close();
  }
});

test("absent retirement closes delayed creation before acknowledgement", async () => {
  const f = fixture();
  try {
    f.sql
      .prepare(
        "INSERT INTO resource_mutations(owner_id,resource_id,request,created_at) VALUES (?,?,?,?)",
      )
      .run(
        "owner",
        "late",
        JSON.stringify({ payload: { kind: "battle", status: "finished" } }),
        2000,
      );
    await reconcileBattleRetirements(f.db, f.db);
    assert.equal(
      f.sql.prepare("SELECT retirement_applied FROM resource_mutations").get()
        .retirement_applied,
      1,
    );
    assert.equal(
      await new TemporaryBattles(f.db, () => 2001).create("owner", "late", {}),
      null,
    );
    assert.equal(
      f.sql.prepare("SELECT payload FROM temporary_battles").get().payload,
      null,
    );
    assert.equal(
      await reconcileBattleRetirement(f.db, f.db, "owner", "late"),
      true,
    );
  } finally {
    f.sql.close();
  }
});
