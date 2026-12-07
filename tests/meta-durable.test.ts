import { readFile } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createApi } from "../apps/api/src/app.mjs";
import { createWorker } from "../apps/api/src/worker.mjs";
import { attachObservationInference } from "../apps/web/src/observationInferencePersistence";
import { TemporaryBattles } from "../packages/database/src/temporary.mjs";
import {
  observationSchema,
  savedInferenceResult,
  workerRequestSchema,
} from "../packages/domain/src/index";
import { infer } from "../packages/inference/src/search";
import {
  DurableMetaStorage,
  type MetaBucket,
  type MetaDatabase,
  metaDigest,
} from "../packages/meta/src/durable";
import { DurableBattleMeta } from "../packages/meta/src/durable-battle";
import { createDurableMetaRuntime } from "../packages/meta/src/durable-runtime";
import {
  AcquisitionError,
  normalizeSynthetic,
} from "../packages/meta/src/index";
import { dailyUpdate, type Head, readMeta } from "../packages/meta/src/update";
import { sweepTemporary } from "../packages/storage/src/retention.mjs";

const DAY = 86_400_000;
const databases: DatabaseSync[] = [];
afterEach(() => {
  for (const db of databases.splice(0)) db.close();
});
async function database(migration: string) {
  const sql = new DatabaseSync(":memory:");
  databases.push(sql);
  sql.exec(await readFile(migration, "utf8"));
  const db: MetaDatabase = {
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = [];
        for (const statement of statements) results.push(await statement.run());
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
    prepare(query) {
      let args: (string | number | null)[] = [];
      const statement = {
        bind(...values: (string | number | null)[]) {
          args = values;
          return statement;
        },
        async first<T>() {
          return (sql.prepare(query).get(...args) ?? null) as T | null;
        },
        async all<T>() {
          return {
            success: true,
            results: sql.prepare(query).all(...args) as T[],
          };
        },
        async run() {
          return {
            meta: { changes: Number(sql.prepare(query).run(...args).changes) },
          };
        },
      };
      return statement;
    },
  };
  return { sql, db };
}
function data(now: number, date: string | null = null) {
  return ["example", "exampleform"].map((id) =>
    normalizeSynthetic(
      { showdownId: id, format: "Singles", season: "Current", date, rows: [] },
      id,
      {
        species: { example: "合成", exampleform: "合成フォルム" },
        move: {},
        held_item: {},
        ability: {},
        stat_alignment: {},
        teammate: {},
      },
      now,
    ),
  );
}
async function setup() {
  const { db, sql } = await database("packages/meta/migrations/0000_meta.sql");
  sql.exec(
    await readFile(
      "packages/meta/migrations/0002_meta_publication_reservations.sql",
      "utf8",
    ),
  );
  sql.exec(
    await readFile("packages/meta/migrations/0003_meta_retry_at.sql", "utf8"),
  );
  let now = 0;
  const objects = new Map<string, string>();
  const bucket: MetaBucket = {
    put: vi.fn(async (key, bytes) => {
      objects.set(key, bytes);
    }),
    get: vi.fn(async (key) => {
      const bytes = objects.get(key);
      return bytes === undefined ? null : { text: async () => bytes };
    }),
    delete: vi.fn(async (key) => {
      objects.delete(key);
    }),
  };
  const store = new DurableMetaStorage(db, bucket, "synthetic", () => now);
  const other = new DurableMetaStorage(db, bucket, "synthetic", () => now);
  const auth = await database(
    "packages/database/temporary-migrations/0000_temporary.sql",
  );
  const battles = new TemporaryBattles(auth.db, () => now);
  const refs = new DurableBattleMeta(db, store, battles);
  return {
    db,
    sql,
    bucket,
    objects,
    store,
    other,
    battles,
    temporary: auth.db,
    refs,
    setNow(value: number) {
      now = value;
    },
    job(at: number, date: string | null = null) {
      now = at;
      return {
        enabled: true,
        now: at,
        store,
        acquire: async () => data(at, date),
        quality: async () => true,
      };
    },
  };
}
describe("synthetic SQLite/R2 durable meta storage", () => {
  it("protects a ready snapshot until publication against a not-due cleaner", async () => {
    const s = await setup();
    const create = s.store.create.bind(s.store);
    s.store.create = async (version, bytes) => {
      await create(version, bytes);
      expect(await dailyUpdate({ ...s.job(0), store: s.other })).toEqual({
        status: "not-due",
      });
      await s.other.cleanup(0);
      expect(await s.other.read(version)).toBe(bytes);
    };
    expect(await dailyUpdate(s.job(0))).toEqual({ status: "updated" });
    expect(
      s.sql.prepare("SELECT * FROM meta_publication_reservations").all(),
    ).toEqual([]);
    await s.other.cleanup(0);
    expect((await readMeta(s.other, "example", 0, true)).data?.fetchedAt).toBe(
      0,
    );
  });

  it("protects species publication and replaces an existing reference with the selected current version", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    await s.battles.create("owner", "battle", {});
    const create = s.store.createSpecies.bind(s.store);
    s.store.createSpecies = async (version, bytes, species) => {
      await create(version, bytes, species);
      await s.other.cleanup(DAY);
      expect(await s.other.read(version)).toBe(bytes);
    };
    const first = (await s.store.head())?.current;
    if (!first) throw new Error("missing head");
    expect(
      JSON.parse(
        (await s.refs.retain("owner", "battle", 0, first, "example")) ?? "null",
      )[0].fetchedAt,
    ).toBe(0);
    await dailyUpdate(s.job(DAY, "2026-12-07"));
    const current = (await s.store.head())?.current;
    if (!current) throw new Error("missing head");
    const retained = await s.refs.retain(
      "owner",
      "battle",
      0,
      current,
      "example",
    );
    expect(JSON.parse(retained ?? "null")[0].fetchedAt).toBe(DAY);
    expect(await s.refs.restore("owner", "battle", 0, "example")).toBe(
      retained,
    );
    expect(
      s.sql.prepare("SELECT * FROM meta_publication_reservations").all(),
    ).toEqual([]);
    // A conflicting stored lifecycle must not return the old reference as success.
    s.sql.prepare("UPDATE battle_meta_refs SET revision=1").run();
    expect(
      await s.refs.retain("owner", "battle", 0, current, "example"),
    ).toBeNull();
  });

  it("protects a preparing publication even after its bucket writer has stopped", async () => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    const recovering = new DurableMetaStorage(
      s.db,
      s.bucket,
      "synthetic",
      () => 0,
      async (key) => !key.startsWith("meta/publications/"),
    );
    const put = s.bucket.put;
    s.bucket.put = async (key, bytes) => {
      await put(key, bytes);
      await recovering.cleanup(0);
      expect(
        s.sql
          .prepare("SELECT state FROM meta_objects WHERE object_key=?")
          .get(key),
      ).toMatchObject({ state: "preparing" });
    };
    expect(await dailyUpdate({ ...s.job(0), store: recovering })).toEqual({
      status: "updated",
    });
    expect(
      s.sql.prepare("SELECT * FROM meta_publication_reservations").all(),
    ).toEqual([]);
  });

  it.each([
    "ready",
    "preparing",
  ])("reclaims a stopped %s publication after restart, never by age", async (state) => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    // Persist the crash checkpoint: object I/O completed, publication/finally did not.
    await s.store.create(version, bytes);
    if (state === "preparing")
      s.sql.prepare("UPDATE meta_objects SET state='preparing'").run();
    const token = "meta/publications/interrupted-invocation";
    s.sql
      .prepare("INSERT INTO meta_publication_reservations VALUES(?,?)")
      .run(token, version);
    let stopped = false;
    let fail = false;
    const confirm = vi.fn(async () => {
      if (fail) throw new Error("confirmation unavailable");
      return stopped;
    });
    const restarted = new DurableMetaStorage(
      s.db,
      s.bucket,
      "synthetic",
      () => 100 * DAY,
      confirm,
    );
    await restarted.cleanup(100 * DAY);
    expect(s.objects.size).toBe(1);
    expect(
      s.sql.prepare("SELECT * FROM meta_publication_reservations").all(),
    ).toHaveLength(1);
    fail = true;
    await expect(restarted.cleanup(100 * DAY)).rejects.toThrow();
    expect(s.objects.size).toBe(1);
    fail = false;
    stopped = true;
    await restarted.cleanup(100 * DAY);
    expect(confirm).toHaveBeenCalledWith(token);
    expect(
      s.sql.prepare("SELECT * FROM meta_publication_reservations").all(),
    ).toEqual([]);
    expect(s.sql.prepare("SELECT * FROM meta_objects").all()).toEqual([]);
    expect(s.objects.size).toBe(0);
  });

  it("uses successful unchanged updates for retained and restored battle freshness", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    await s.battles.create("owner", "battle", {});
    expect(await dailyUpdate(s.job(DAY))).toEqual({ status: "unchanged" });
    let now = DAY;
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store: s.store,
      battles: s.battles,
      battleOwner: async () => "owner",
      clock: () => now,
      acquire: async () => data(now),
      quality: async () => true,
    });
    const read = (retain: boolean) =>
      runtime.battleMeta(s.battles, "owner", "battle", 0, "example", retain);
    expect(await read(true)).toMatchObject({
      status: "fresh",
      data: { fetchedAt: 0 },
    });
    expect(await read(false)).toMatchObject({
      status: "fresh",
      data: { fetchedAt: 0 },
    });
    now = 2 * DAY;
    expect(
      await dailyUpdate({
        ...s.job(now),
        acquire: async () => {
          throw new Error("offline");
        },
      }),
    ).toEqual({ status: "failed" });
    expect(await read(false)).toMatchObject({
      status: "stale",
      data: { fetchedAt: 0 },
    });
  });

  it("rolls back publication when atomic reservation release fails", async () => {
    const s = await setup();
    s.sql.exec(
      "CREATE TRIGGER fail_release BEFORE DELETE ON meta_publication_reservations BEGIN SELECT RAISE(ABORT,'release failed'); END;",
    );
    expect(await dailyUpdate(s.job(0))).toEqual({ status: "failed" });
    expect((await s.store.head())?.current).toBeNull();
    expect(
      s.sql.prepare("SELECT * FROM meta_publication_reservations").all(),
    ).toHaveLength(1);
  });

  it("does not republish expired battle data from a restored SQL and bucket backup over HTTP", async () => {
    const source = await setup();
    const id = "123e4567-e89b-42d3-a456-426614174000";
    await dailyUpdate(source.job(0));
    const version = (await source.store.head())?.current;
    if (!version) throw new Error("missing version");
    const build = JSON.parse(
      await readFile("tests/fixtures/domain/build-v1.json", "utf8"),
    );
    build.speciesId = "example";
    const versions = {
      rulesetId: "synthetic",
      dataVersion: "test",
      engineVersion: "test",
    };
    const state = {
      currentHp: null,
      ranks: {
        atk: 0,
        def: 0,
        spa: 0,
        spd: 0,
        spe: 0,
        accuracy: 0,
        evasion: 0,
      },
      status: "healthy",
      abilityId: null,
      itemId: null,
    };
    const screens = { reflect: false, lightScreen: false, auroraVeil: false };
    const observation = observationSchema.parse({
      schemaVersion: 1,
      revision: 0,
      id: "00000000-0000-4000-8000-000000000101",
      battleId: id,
      targetPokemonId: build.id,
      eventId: "00000000-0000-4000-8000-000000000201",
      type: "damage",
      payload: {
        before: { kind: "exact", value: 1, full: null, fainted: null },
        after: { kind: "exact", value: 1, full: null, fainted: null },
      },
      context: {
        versions,
        attacker: { ...build, id: "00000000-0000-4000-8000-000000000002" },
        defender: build,
        attackerState: state,
        defenderState: state,
        moveId: "synthetic",
        weather: null,
        terrain: null,
        attackerScreens: screens,
        defenderScreens: screens,
        critical: false,
      },
      reliability: "unverified",
      enabled: true,
      expiresAt: new Date(14 * DAY).toISOString(),
    });
    await source.battles.writeEnvelope("owner", id, observation);
    const revealedInfo = {
      schemaVersion: 1 as const,
      revision: 0,
      pokemonId: build.id,
      moves: [],
      abilityId: null,
      itemId: { kind: "unknown" as const },
    };
    const request = workerRequestSchema.parse({
      protocolVersion: 1,
      requestId: "00000000-0000-4000-8000-000000000090",
      revision: 0,
      versions: {
        ...versions,
        inferenceVersion: "m07-v1",
        metaVersion: version,
      },
      kind: "infer",
      payload: {
        targetPokemonId: build.id,
        speciesId: "example",
        revealedInfo,
        observations: [observation],
      },
    });
    if (request.kind !== "infer") throw new Error("inference request required");
    const { result } = await infer(
      request,
      [{ build, usage: null, stage: "unlisted" }],
      () => {
        throw new Error("unverified observation must not calculate");
      },
      {
        now: 0,
        expiresAt: 14 * DAY,
        rounding: "half-up",
        roundingVerified: false,
      },
    );
    const envelope = await source.battles.readEnvelope("owner", id);
    if (!envelope) throw new Error("missing observation envelope");
    const saved = await attachObservationInference(
      envelope,
      result,
      revealedInfo,
      0,
    );
    await source.battles.edit("owner", id, 0, saved);
    expect((await source.battles.readEnvelope("owner", id))?.payload).toEqual(
      saved,
    );
    if (!saved.savedInference) throw new Error("missing saved inference");
    expect(
      savedInferenceResult(saved.savedInference).versions.metaVersion,
    ).toBe(version);
    await source.refs.retain("owner", id, 1, version, "example");
    source.setNow(1000);
    await source.battles.finish("owner", id, 1);
    expect(
      await source.refs.reconcile("owner", id, 2, 1, {
        lastManualEditAt: 0,
        finishedAt: null,
      }),
    ).toBe(true);
    const finishedPayload = {
      ...observation,
      expiresAt: new Date(1000 + 7 * DAY).toISOString(),
    };
    expect((await source.battles.readEnvelope("owner", id))?.payload).toEqual(
      finishedPayload,
    );
    const tables = ["meta_objects", "meta_heads", "battle_meta_refs"];
    const backup = tables.map((table) => ({
      table,
      rows: source.sql.prepare(`SELECT * FROM ${table}`).all(),
    }));
    const battle = await source.temporary
      .prepare("SELECT * FROM temporary_battles WHERE id=?")
      .bind(id)
      .first<Record<string, string | number | null>>();
    if (!battle) throw new Error("missing battle");
    const bucketBackup = new Map(source.objects);
    // Restore the same pre-expiry backup into independent empty stores, even
    // after the original has been cleaned. No restore timestamp is substituted.
    await source.store.cleanup(1000 + 7 * DAY);
    for (const offset of [-1, 0, 1]) {
      const restored = await setup();
      for (const { table, rows } of backup) {
        for (const row of rows) {
          const columns = Object.keys(row);
          restored.sql
            .prepare(
              `INSERT INTO ${table}(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
            )
            .run(...Object.values(row));
        }
      }
      for (const [key, bytes] of bucketBackup) restored.objects.set(key, bytes);
      const columns = Object.keys(battle);
      await restored.temporary
        .prepare(
          `INSERT INTO temporary_battles(${columns.join(",")}) VALUES(${columns.map(() => "?").join(",")})`,
        )
        .bind(...Object.values(battle))
        .run();
      const now = 1000 + 7 * DAY + offset;
      restored.setNow(now);
      const runtime = createDurableMetaRuntime({
        enabled: true,
        db: restored.db,
        store: restored.other,
        battles: restored.battles,
        battleOwner: async () => "owner",
        clock: () => now,
        acquire: async () => data(now),
        quality: async () => true,
      });
      const auth = {
        api: { getSession: async () => ({ user: { id: "owner" } }) },
      } as unknown as Parameters<typeof createApi>[2];
      const api = createApi(
        {
          prepare: () => ({
            bind: () => ({ first: async () => ({ status: "approved" }) }),
          }),
        },
        { origin: "https://example.test" },
        auth,
        () => now,
        runtime.read,
        runtime.propagateBattle,
        runtime.battleMeta,
      );
      const response = await api.request(
        `https://example.test/api/temporary/${id}/meta?revision=2&speciesId=example`,
        {},
        { TEMPORARY_DB: restored.temporary },
      );
      expect(response.status).toBe(offset < 0 ? 200 : 404);
      expect(response.headers.get("cache-control")).toBe("no-store");
      if (offset < 0)
        expect(await response.json()).toMatchObject({
          data: { speciesId: "example" },
        });
      const snapshot = await restored.battles.read("owner", id, now);
      expect(snapshot?.payload ?? null).toEqual(
        offset < 0 ? finishedPayload : null,
      );
      await restored.store.cleanup(now);
      expect(await sweepTemporary(restored.battles, now)).toEqual({
        expired: offset < 0 ? 0 : 1,
      });
      const row = await restored.temporary
        .prepare("SELECT payload,deleted_at FROM temporary_battles WHERE id=?")
        .bind(id)
        .first();
      expect(row).toMatchObject(
        offset < 0
          ? { payload: JSON.stringify(finishedPayload), deleted_at: null }
          : { payload: null, deleted_at: now },
      );
      if (offset >= 0) {
        // Neither a current-revision edit nor an old snapshot can revive it.
        expect(await restored.battles.edit("owner", id, 2, saved)).toBeNull();
        expect(
          await restored.battles.restore("owner", {
            id,
            ownerId: "owner",
            revision: 2,
            lastAcceptedEditAt: 0,
            finishedAt: 1000,
            deletedAt: null,
            payload: saved,
          }),
        ).toBeNull();
        expect(await restored.battles.read("owner", id, now)).toBeNull();
        expect(await sweepTemporary(restored.battles, now)).toEqual({
          expired: 0,
        });
      }
      expect(await restored.refs.inventory()).toHaveLength(offset < 0 ? 1 : 0);
      expect(
        restored.sql
          .prepare(
            "SELECT count(*) AS n FROM meta_objects WHERE kind='species'",
          )
          .get()?.n,
      ).toBe(offset < 0 ? 1 : 0);
      expect(restored.objects.size).toBe(offset < 0 ? 2 : 1);
      // Current/previous global snapshots are independent of expired battle refs.
      expect(await restored.store.read(version)).not.toBeNull();
    }
  });

  it("withholds future battle statistics without extending the saved reference", async () => {
    const s = await setup();
    await s.battles.create("owner", "battle", {});
    await dailyUpdate(s.job(DAY));
    const version = (await s.store.head())?.current;
    if (!version) throw new Error("missing test version");
    s.setNow(DAY - 1);
    expect(
      await s.refs.retain("owner", "battle", 0, version, "example"),
    ).toBeNull();
    expect(await s.refs.inventory()).toEqual([]);
    s.setNow(DAY);
    const retained = await s.refs.retain(
      "owner",
      "battle",
      0,
      version,
      "example",
    );
    expect(retained).not.toBeNull();
    const inventory = await s.refs.inventory();
    s.setNow(DAY - 1);
    expect(await s.refs.restore("owner", "battle", 0, "example")).toBeNull();
    expect(await s.refs.inventory()).toEqual(inventory);
    s.setNow(DAY);
    expect(await s.refs.restore("owner", "battle", 0, "example")).toBe(
      retained,
    );
    expect(await s.refs.inventory()).toEqual(inventory);
  });

  it("does not write a peer's key when recovery replaces a newly inserted reservation", async () => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    let replaced = false;
    const db: MetaDatabase = {
      batch: s.db.batch,
      prepare(query) {
        if (!replaced && query === "SELECT * FROM meta_objects WHERE hash=?") {
          replaced = true;
          s.sql.exec(
            "UPDATE meta_objects SET object_key='peer',created_at=1 WHERE state='preparing'",
          );
        }
        return s.db.prepare(query);
      },
    };
    const bytes = JSON.stringify(data(0));
    const store = new DurableMetaStorage(db, s.bucket, "synthetic", () => 0);
    await expect(store.create(await metaDigest(bytes), bytes)).rejects.toThrow(
      "recovery conflict",
    );
    expect(s.bucket.put).not.toHaveBeenCalled();
    expect(s.objects.size).toBe(0);
    expect(
      s.sql
        .prepare(
          "SELECT * FROM meta_write_attempts WHERE retired_at IS NOT NULL",
        )
        .all(),
    ).toHaveLength(1);
  });

  it("cleans abandoned hashes only after writer confirmation on a later daily acquisition", async () => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    await dailyUpdate(s.job(0));
    const previous = (await s.store.head())?.current;
    const abandoned = await metaDigest(JSON.stringify(data(DAY)));
    s.sql
      .prepare(
        "INSERT INTO meta_objects VALUES(?,?,'snapshot',NULL,0,'preparing')",
      )
      .run(abandoned, "abandoned");
    let stopped = false;
    const store = new DurableMetaStorage(
      s.db,
      s.bucket,
      "synthetic",
      () => 2 * DAY,
      async () => stopped,
    );
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store,
      battles: s.battles,
      battleOwner: async () => "owner",
      clock: () => 2 * DAY,
      acquire: async () => data(2 * DAY, "2026-12-06"),
      quality: async () => true,
    });
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "updated",
    });
    expect(
      s.sql
        .prepare("SELECT state FROM meta_objects WHERE hash=?")
        .get(abandoned)?.state,
    ).toBe("preparing");
    expect(s.bucket.delete).not.toHaveBeenCalled();
    // A late old write remains inventoried until its writer is stopped.
    s.objects.set("abandoned", JSON.stringify(data(DAY)));
    stopped = true;
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "not-due",
    });
    expect(s.objects.has("abandoned")).toBe(false);
    expect(
      s.sql.prepare("SELECT * FROM meta_objects WHERE hash=?").get(abandoned),
    ).toBeUndefined();
    expect(
      s.sql
        .prepare("SELECT * FROM meta_write_attempts WHERE object_key=?")
        .get("abandoned"),
    ).toBeUndefined();
    expect(await store.head()).toMatchObject({ previous });
    expect(await store.read(previous as string)).not.toBeNull();
  });

  it.each([
    null,
    "invalid bytes",
  ])("recovers interrupted bytes=%s through the Worker and authenticated HTTP", async (interrupted) => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    await dailyUpdate(s.job(0));
    const previous = (await s.store.head())?.current;
    const bytes = JSON.stringify(data(DAY, "2026-12-06"));
    const version = await metaDigest(bytes);
    const oldKey = `meta/${version}/interrupted`;
    s.sql
      .prepare(
        "INSERT INTO meta_objects VALUES(?,?, 'snapshot',NULL,0,'preparing')",
      )
      .run(version, oldKey);
    if (interrupted !== null) s.objects.set(oldKey, interrupted);
    let stopped = false;
    const store = new DurableMetaStorage(
      s.db,
      s.bucket,
      "synthetic",
      () => DAY,
      async () => stopped,
    );
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store,
      battles: s.battles,
      battleOwner: async () => "owner",
      clock: () => DAY,
      acquire: async () => data(DAY, "2026-12-06"),
      quality: async () => true,
    });
    expect(
      await createWorker(undefined, runtime).scheduled(
        { cron: "0 0 * * *" },
        {},
      ),
    ).toEqual({ status: "updated" });
    expect(await store.head()).toMatchObject({ current: version, previous });
    expect(
      s.sql
        .prepare(
          "SELECT retired_at FROM meta_write_attempts WHERE object_key=?",
        )
        .get(oldKey)?.retired_at,
    ).toBe(DAY);
    let signedIn = true;
    const auth = {
      api: {
        getSession: async () => (signedIn ? { user: { id: "owner" } } : null),
      },
    } as unknown as Parameters<typeof createApi>[2];
    const approvalDb = {
      prepare: () => ({
        bind: () => ({ first: async () => ({ status: "approved" }) }),
      }),
    };
    const api = createApi(
      approvalDb,
      { origin: "https://example.test" },
      auth,
      () => DAY,
      runtime.read,
    );
    const request = () =>
      api.request("https://example.test/api/meta?speciesId=example");
    const response = await request();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({
      status: "fresh",
      version,
      data: { speciesId: "example" },
    });
    signedIn = false;
    expect((await request()).status).toBe(401);
    stopped = true;
    // Even a not-due daily invocation retries retired-key cleanup.
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "not-due",
    });
    expect(s.objects.has(oldKey)).toBe(false);
    expect(
      s.sql
        .prepare("SELECT * FROM meta_write_attempts WHERE object_key=?")
        .get(oldKey),
    ).toBeUndefined();
    expect(await store.read(previous as string)).not.toBeNull();
  });

  it("arbitrates two recovery instances without publishing an obsolete reservation", async () => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    const bytes = JSON.stringify(data(1));
    const version = await metaDigest(bytes);
    s.sql
      .prepare(
        "INSERT INTO meta_objects VALUES(?,?,'snapshot',NULL,0,'preparing')",
      )
      .run(version, "old");
    let readers = 0;
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const competingDb: MetaDatabase = {
      batch: s.db.batch,
      prepare(query) {
        const statement = s.db.prepare(query);
        if (query === "SELECT * FROM meta_objects WHERE hash=?") {
          const first = statement.first.bind(statement);
          statement.first = async <T>() => {
            const row = await first<T>();
            if (readers < 2) {
              readers++;
              if (readers === 2) release();
              await gate;
            }
            return row;
          };
        }
        return statement;
      },
    };
    const instances = [1, 2].map(
      () =>
        new DurableMetaStorage(
          competingDb,
          s.bucket,
          "synthetic",
          () => 2,
          async () => false,
        ),
    );
    const results = await Promise.allSettled(
      instances.map((store) => store.create(version, bytes)),
    );
    expect(
      results.filter((result) => result.status === "fulfilled"),
    ).toHaveLength(1);
    expect(
      results.filter((result) => result.status === "rejected"),
    ).toHaveLength(1);
    expect(s.bucket.put).toHaveBeenCalledTimes(1);
    expect(await s.store.read(version)).toBe(bytes);
    expect(
      s.sql
        .prepare(
          "SELECT * FROM meta_write_attempts WHERE retired_at IS NOT NULL",
        )
        .all(),
    ).toHaveLength(1);
  });

  it("fences a delayed writer and keeps its inventory until confirmed stopped", async () => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    await dailyUpdate(s.job(0));
    const head = await s.store.head();
    const bytes = JSON.stringify(data(1));
    const version = await metaDigest(bytes);
    let release!: () => void;
    let started!: () => void;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const put = s.bucket.put;
    let oldKey = "";
    s.bucket.put = async (key, body) => {
      oldKey = key;
      started();
      await pending;
      return put(key, body);
    };
    const old = s.store.create(version, bytes);
    await entered;
    s.bucket.put = put;
    let stopped = false;
    const confirm = vi.fn(async () => stopped);
    const recovery = new DurableMetaStorage(
      s.db,
      s.bucket,
      "synthetic",
      () => 2,
      confirm,
    );
    await recovery.recover(version, bytes);
    const newKey = s.sql
      .prepare("SELECT object_key FROM meta_objects WHERE hash=?")
      .get(version)?.object_key;
    expect(newKey).not.toBe(oldKey);
    await recovery.cleanup(2);
    expect(confirm).toHaveBeenCalledWith(oldKey);
    expect(
      s.sql
        .prepare(
          "SELECT retired_at FROM meta_write_attempts WHERE object_key=?",
        )
        .get(oldKey)?.retired_at,
    ).toBe(2);
    release();
    await expect(old).rejects.toThrow("publication interrupted");
    expect(s.objects.has(oldKey)).toBe(true);
    expect(await s.store.head()).toEqual(head);
    stopped = true;
    confirm.mockRejectedValueOnce(new Error("confirmation unavailable"));
    await expect(recovery.cleanup(2)).rejects.toThrow(
      "confirmation unavailable",
    );
    expect(s.objects.has(oldKey)).toBe(true);
    vi.mocked(s.bucket.delete).mockRejectedValueOnce(
      new Error("delete unavailable"),
    );
    await expect(recovery.cleanup(2)).rejects.toThrow("delete unavailable");
    expect(s.objects.has(oldKey)).toBe(true);
    await recovery.cleanup(2);
    expect(s.objects.has(oldKey)).toBe(false);
    expect(
      s.sql
        .prepare("SELECT * FROM meta_write_attempts WHERE object_key=?")
        .get(oldKey),
    ).toBeUndefined();
    expect(await s.store.read(head?.current as string)).not.toBeNull();
  });

  it("rolls back replacement and attempt retirement together on SQL failure", async () => {
    const s = await setup();
    s.sql.exec(
      await readFile(
        "packages/meta/migrations/0001_meta_write_attempts.sql",
        "utf8",
      ),
    );
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    s.sql
      .prepare(
        "INSERT INTO meta_objects VALUES(?,?,'snapshot',NULL,0,'preparing')",
      )
      .run(version, "old");
    s.sql.exec(
      "CREATE TRIGGER fail_attempt BEFORE INSERT ON meta_write_attempts BEGIN SELECT RAISE(ABORT,'attempt failed'); END",
    );
    const recovery = new DurableMetaStorage(
      s.db,
      s.bucket,
      "synthetic",
      () => 1,
      async () => true,
    );
    await expect(recovery.recover(version, bytes)).rejects.toThrow(
      "attempt failed",
    );
    expect(
      s.sql.prepare("SELECT object_key FROM meta_objects").get()?.object_key,
    ).toBe("old");
    expect(
      s.sql.prepare("SELECT retired_at FROM meta_write_attempts").get()
        ?.retired_at,
    ).toBeNull();
    expect(s.bucket.put).not.toHaveBeenCalled();
    s.sql.exec("DROP TRIGGER fail_attempt");
    await recovery.recover(version, bytes);
    expect(await recovery.read(version)).toBe(bytes);
  });

  it("does not delete bucket objects when SQL deletion fencing fails and recovers on retry", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const head = await s.store.head();
    const bytes = JSON.stringify(data(1));
    const version = await metaDigest(bytes);
    await s.store.create(version, bytes);
    const before = new Map(s.objects);
    s.sql.exec(`CREATE TRIGGER fail_meta_fence BEFORE UPDATE OF state ON meta_objects
      WHEN NEW.state='deleting' BEGIN SELECT RAISE(ABORT, 'SQL fence failed'); END`);

    await expect(s.other.cleanup(DAY)).rejects.toThrow("SQL fence failed");
    expect(s.bucket.delete).not.toHaveBeenCalled();
    expect(s.objects).toEqual(before);
    expect(await s.store.read(version)).toBe(bytes);
    expect(await s.store.head()).toEqual(head);

    s.sql.exec("DROP TRIGGER fail_meta_fence");
    await s.other.cleanup(DAY);
    expect(s.bucket.delete).toHaveBeenCalledTimes(1);
    expect(await s.store.read(version)).toBeNull();
    expect(await s.store.head()).toEqual(head);
    expect(await s.store.read(head?.current as string)).not.toBeNull();
  });

  it("retries SQL deletion after bucket deletion without blocking unrelated cleanup", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const head = await s.store.head();
    const bytes = JSON.stringify(data(1));
    const version = await metaDigest(bytes);
    await s.store.create(version, bytes);
    const otherBytes = JSON.stringify(data(2));
    const otherVersion = await metaDigest(otherBytes);
    await s.store.create(otherVersion, otherBytes);
    // Fail only the SQL half of deletion, after R2 has already removed bytes.
    s.sql.exec(`CREATE TRIGGER fail_meta_delete BEFORE DELETE ON meta_objects
      WHEN OLD.hash='${version}' BEGIN SELECT RAISE(ABORT, 'SQL delete failed'); END`);
    await expect(s.other.cleanup(DAY)).rejects.toThrow("SQL delete failed");
    expect(s.bucket.delete).toHaveBeenCalledTimes(2);
    expect(s.objects.size).toBe(1);
    expect(
      s.sql.prepare("SELECT state FROM meta_objects WHERE hash=?").get(version)
        ?.state,
    ).toBe("deleting");
    expect(
      s.sql
        .prepare("SELECT hash FROM meta_objects WHERE hash=?")
        .get(otherVersion),
    ).toBeUndefined();
    expect(await s.store.read(version)).toBeNull();
    await expect(s.store.create(version, bytes)).rejects.toThrow(
      "deletion in progress",
    );
    s.sql.exec("DROP TRIGGER fail_meta_delete");
    await s.other.cleanup(DAY);
    await s.store.create(version, bytes);
    expect(await s.store.read(version)).toBe(bytes);
    expect(await s.store.head()).toEqual(head);
    expect(await s.store.read(head?.current as string)).not.toBeNull();
  });
  it.each([
    1, 2,
  ])("continues cleanup after %s object deletion failures and retries fenced rows", async (count) => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const head = await s.store.head();
    const versions: string[] = [];
    for (let i = 1; i <= 3; i++) {
      const bytes = JSON.stringify(data(i));
      const version = await metaDigest(bytes);
      versions.push(version);
      await s.store.create(version, bytes);
    }
    const failedKeys = new Set(
      versions
        .slice(0, count)
        .map(
          (version) =>
            s.sql
              .prepare("SELECT object_key FROM meta_objects WHERE hash=?")
              .get(version)?.object_key as string,
        ),
    );
    vi.mocked(s.bucket.delete).mockImplementation(async (key) => {
      if (failedKeys.has(key)) throw new Error("delete unavailable");
      s.objects.delete(key);
    });
    await expect(s.other.cleanup(DAY)).rejects.toThrow(
      count === 1 ? "delete unavailable" : "meta cleanup failed",
    );
    expect(s.bucket.delete).toHaveBeenCalledTimes(3);
    for (const [i, version] of versions.entries()) {
      const row = s.sql
        .prepare("SELECT state FROM meta_objects WHERE hash=?")
        .get(version);
      if (i < count) {
        expect(row?.state).toBe("deleting");
        expect(await s.store.read(version)).toBeNull();
      } else expect(row).toBeUndefined();
    }
    expect(s.objects.size).toBe(count + 1);
    failedKeys.clear();
    await s.other.cleanup(DAY);
    expect(s.objects.size).toBe(1);
    expect(await s.store.head()).toEqual(head);
    expect(await s.store.read(head?.current as string)).not.toBeNull();
  });
  it.each([
    "revision",
    "expiry",
  ] as const)("does not insert a reference when %s changes during species storage", async (change) => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "battle", {});
    vi.mocked(s.bucket.put).mockImplementationOnce(async (key, bytes) => {
      s.objects.set(key, bytes);
      if (change === "revision") {
        s.setNow(2000);
        await s.battles.edit("owner", "battle", 0, {});
      } else s.setNow(1000 + 37 * DAY);
    });
    expect(
      await s.refs.retain("owner", "battle", 0, version, "example"),
    ).toBeNull();
    expect(await s.refs.inventory()).toEqual([]);
    // Unreferenced species bytes remain eligible for the regular cleaner;
    // the latest normal snapshot is still protected by its head.
    await s.other.cleanup(change === "revision" ? 2000 : 1000 + 37 * DAY);
    expect(s.objects.size).toBe(1);
    expect(await s.store.read(version)).not.toBeNull();
  });
  it("serves durable versions through authenticated HTTP selection and restoration", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    let now = 1000;
    s.setNow(now);
    const id = "00000000-0000-4000-8000-000000000001";
    await s.battles.create("owner", id, {});
    let owner: string | null = "owner";
    const auth = {
      api: { getSession: async () => (owner ? { user: { id: owner } } : null) },
    } as unknown as Parameters<typeof createApi>[2];
    const approvalDb = {
      prepare: () => ({
        bind: () => ({ first: async () => ({ status: "approved" }) }),
      }),
    };
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store: s.other,
      battles: s.battles,
      battleOwner: async () => "owner",
      clock: () => now,
      acquire: async () => data(1000),
      quality: async () => true,
    });
    const api = createApi(
      approvalDb,
      { origin: "https://example.test" },
      auth,
      () => now,
      runtime.read,
      runtime.propagateBattle,
      runtime.battleMeta,
    );
    const request = (method: "GET" | "POST") =>
      api.request(
        `https://example.test/api/temporary/${id}/meta${method === "GET" ? "?revision=0&speciesId=example" : ""}`,
        {
          method,
          headers: { origin: "https://example.test" },
          ...(method === "POST"
            ? { body: JSON.stringify({ revision: 0, speciesId: "example" }) }
            : {}),
        },
        { TEMPORARY_DB: s.temporary },
      );
    const retained = await request("POST");
    expect(retained.status).toBe(200);
    expect(retained.headers.get("cache-control")).toBe("no-store");
    const restored = await request("GET");
    expect(restored.status).toBe(200);
    expect(await restored.json()).toEqual(await retained.json());
    owner = "intruder";
    expect((await request("GET")).status).toBe(404);
    owner = null;
    expect((await request("GET")).status).toBe(401);
    owner = "owner";
    const read = s.other.read.bind(s.other);
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    const digestSpy = vi.spyOn(crypto.subtle, "digest");
    let reads = 0;
    const readSpy = vi
      .spyOn(s.other, "read")
      .mockImplementation(async (hash) => {
        const result = await read(hash);
        if (++reads === 2)
          digestSpy.mockImplementationOnce(async (...args) => {
            now = 1000 + 37 * DAY;
            s.setNow(now);
            return digest(...args);
          });
        return result;
      });
    try {
      expect((await request("GET")).status).toBe(404);
    } finally {
      readSpy.mockRestore();
      digestSpy.mockRestore();
    }
  });
  it.each([
    false,
    true,
  ])("repairs durable finish propagation including recovery after expiry (%s)", async (delayed) => {
    const s = await setup();
    let now = 0;
    const owner = vi.fn(async () => "owner");
    const acquire = vi.fn(async (at: number) => data(at));
    const runtime = () =>
      createDurableMetaRuntime({
        enabled: true,
        db: s.db,
        store: s.other,
        battles: s.battles,
        battleOwner: owner,
        clock: () => now,
        acquire,
        quality: async () => true,
      });
    const worker = createWorker(undefined, runtime());
    expect(await worker.scheduled({ cron: "0 0 * * *" }, {})).toEqual({
      status: "updated",
    });
    expect(await runtime().read("example")).toMatchObject({ status: "fresh" });
    s.setNow(1000);
    now = 1000;
    await s.battles.create("owner", "battle", {});
    const select = (owner: string, rev: number, retain = false) =>
      runtime().battleMeta(s.battles, owner, "battle", rev, "example", retain);
    const retained = await select("owner", 0, true);
    await runtime().battleMeta(
      s.battles,
      "owner",
      "battle",
      0,
      "exampleform",
      true,
    );
    expect(retained?.data.speciesId).toBe("example");
    expect(await select("intruder", 0)).toBeNull();
    s.setNow(2000);
    now = 2000;
    await s.battles.finish("owner", "battle", 0);
    if (delayed) {
      now = 2000 + 7 * DAY;
      s.setNow(now);
      expect(await s.battles.read("owner", "battle")).toBeNull();
      owner.mockResolvedValueOnce("intruder");
      await runtime().scheduled({ cron: "0 0 * * *" });
      expect(await s.refs.inventory()).not.toEqual([]);
      await runtime().scheduled({ cron: "0 0 * * *" });
      expect(await s.refs.inventory()).toEqual([]);
      if (!retained) throw new Error("missing reference");
      expect(await s.other.read(retained.version)).toBeNull();
      return;
    }
    // A new runtime has no retry queue: repair comes only from SQL inventory.
    expect(
      await createWorker(undefined, runtime()).scheduled(
        { cron: "0 0 * * *" },
        {},
      ),
    ).toEqual({ status: "not-due" });
    expect(acquire).toHaveBeenCalledTimes(1);
    expect(await s.battles.read("owner", "battle")).toMatchObject({
      revision: 1,
      finishedAt: 2000,
    });
    expect(await s.refs.inventory()).toEqual([
      {
        battleId: "battle",
        revision: 1,
        lastManualEditAt: 1000,
        finishedAt: 2000,
      },
    ]);
    expect(await select("owner", 1)).toEqual(retained);
    now = 2000 + 7 * DAY;
    s.setNow(now);
    expect(await select("owner", 1)).toBeNull();
    await runtime().scheduled({ cron: "0 0 * * *" });
    expect(await s.refs.inventory()).toEqual([]);
  });
  it("cleans up after repair errors and rejects invalid/disabled jobs before inventory", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "battle", {});
    await s.refs.retain("owner", "battle", 0, version, "example");
    const owner = vi.fn(async (): Promise<string | null> => {
      throw new Error("owner lookup failed");
    });
    const acquire = vi.fn(async () => data(DAY));
    const cleanup = vi.spyOn(s.store, "cleanup");
    const runtime = (enabled = true, now = DAY) =>
      createDurableMetaRuntime({
        enabled,
        db: s.db,
        store: s.store,
        battles: s.battles,
        battleOwner: owner,
        clock: () => now,
        acquire,
        quality: async () => true,
      });
    await expect(runtime().scheduled({ cron: "unknown" })).rejects.toThrow(
      "unknown local",
    );
    await expect(
      runtime(true, NaN).scheduled({ cron: "0 0 * * *" }),
    ).rejects.toThrow("invalid timestamp");
    expect(await runtime(false).scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "disabled",
    });
    expect(owner).not.toHaveBeenCalled();
    await expect(runtime().scheduled({ cron: "0 0 * * *" })).rejects.toThrow(
      "owner lookup failed",
    );
    expect(acquire).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(DAY);
    expect((await s.refs.inventory())[0]?.revision).toBe(0);
    owner.mockResolvedValue("intruder");
    s.setNow(DAY);
    expect(await runtime().scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "unchanged",
    });
    expect((await s.refs.inventory())[0]?.revision).toBe(0);
  });
  it("continues independent lifecycle repairs after an authority lookup failure", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    for (const battle of ["a-failed", "b-healthy"]) {
      await s.battles.create("owner", battle, {});
      await s.refs.retain("owner", battle, 0, version, "example");
    }
    s.setNow(2000);
    for (const battle of ["a-failed", "b-healthy"])
      await s.battles.finish("owner", battle, 0);
    const error = new Error("authority unavailable");
    const owner = vi.fn(async (battle: string) => {
      if (battle === "a-failed") throw error;
      return "owner";
    });
    const acquire = vi.fn(async () => data(DAY));
    const cleanup = vi.spyOn(s.store, "cleanup");
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store: s.store,
      battles: s.battles,
      battleOwner: owner,
      clock: () => DAY,
      acquire,
      quality: async () => true,
    });
    await expect(
      createWorker(undefined, runtime).scheduled({ cron: "0 0 * * *" }, {}),
    ).rejects.toBe(error);
    expect(owner.mock.calls.map(([battle]) => battle)).toEqual([
      "a-failed",
      "b-healthy",
    ]);
    expect((await s.refs.inventory()).map((ref) => ref.revision)).toEqual([
      0, 1,
    ]);
    expect(acquire).not.toHaveBeenCalled();
    expect(cleanup).toHaveBeenCalledExactlyOnceWith(DAY);
    expect(await s.store.head()).toMatchObject({
      current: version,
      attemptedAt: 0,
    });
    owner.mockResolvedValue("owner");
    s.setNow(DAY);
    expect(await runtime.scheduled({ cron: "0 0 * * *" })).toEqual({
      status: "unchanged",
    });
    expect((await s.refs.inventory()).map((ref) => ref.revision)).toEqual([
      1, 1,
    ]);
    expect(acquire).toHaveBeenCalledTimes(1);
  });
  it("removes expired references during authority outages and reports cleanup failures too", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "expired", {});
    await s.refs.retain("owner", "expired", 0, version, "example");
    let now = 1000 + 37 * DAY - 1;
    s.setNow(now);
    const acquire = vi.fn(async () => data(now));
    const authorityError = new Error("authority unavailable");
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store: s.store,
      battles: s.battles,
      battleOwner: async () => {
        now = 1000 + 37 * DAY;
        throw authorityError;
      },
      clock: () => now,
      acquire,
      quality: async () => true,
    });
    const cleanupError = new Error("bucket unavailable");
    vi.mocked(s.bucket.delete).mockRejectedValueOnce(cleanupError);
    await expect(
      createWorker(undefined, runtime).scheduled({ cron: "0 0 * * *" }, {}),
    ).rejects.toMatchObject({ errors: [authorityError, cleanupError] });
    expect(acquire).not.toHaveBeenCalled();
    expect(await s.refs.inventory()).toEqual([]);
    expect(await s.store.head()).toMatchObject({ current: version });
    const pending = () =>
      s.sql
        .prepare(
          "SELECT count(*) AS n FROM meta_objects WHERE state='deleting'",
        )
        .get()?.n;
    expect(pending()).toBe(1);
    await runtime.scheduled({ cron: "0 0 * * *" });
    expect(pending()).toBe(0);
    expect(await s.store.read(version)).not.toBeNull();
  });
  it("propagates committed battle changes without accepting forged original dates", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    s.setNow(1000);
    await s.battles.create("owner", "battle", {});
    const runtime = createDurableMetaRuntime({
      enabled: true,
      db: s.db,
      store: s.store,
      battles: s.battles,
      battleOwner: async () => "owner",
      clock: () => 2000,
      acquire: async () => data(2000),
      quality: async () => true,
    });
    await runtime.battleMeta(s.battles, "owner", "battle", 0, "example", true);
    s.setNow(2000);
    await s.battles.edit("owner", "battle", 0, {});
    const propagate = (owner: string, at: number) =>
      runtime.propagateBattle(s.battles, owner, "battle", 1, {
        lastManualEditAt: at,
        finishedAt: null,
      });
    expect(await propagate("intruder", 1000)).toBe(false);
    expect(await propagate("owner", 1001)).toBe(false);
    expect(await propagate("owner", 1000)).toBe(true);
    expect(await propagate("owner", 1000)).toBe(false);
    expect(await s.battles.read("owner", "battle")).toMatchObject({
      revision: 1,
      lastAcceptedEditAt: 2000,
    });
  });
  it("runs the existing daily port across instances, preserving latest/previous and unchanged data", async () => {
    const s = await setup();
    const job = s.job(0);
    const results = await Promise.all([
      dailyUpdate(job),
      dailyUpdate({ ...job, store: s.other }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([
      "conflict",
      "updated",
    ]);
    const first = await s.store.head();
    expect(await readMeta(s.other, "example", 0, true)).toMatchObject({
      status: "fresh",
      version: first?.current,
    });
    expect(await dailyUpdate(s.job(DAY - 1))).toEqual({ status: "not-due" });
    expect(await dailyUpdate(s.job(DAY))).toEqual({ status: "unchanged" });
    expect(await dailyUpdate(s.job(2 * DAY, "2026-12-01"))).toEqual({
      status: "updated",
    });
    expect((await s.other.head())?.previous).toBe(first?.current);
    await dailyUpdate(s.job(3 * DAY, "2026-12-02"));
    await s.other.cleanup(3 * DAY);
    expect(s.objects.size).toBe(2);
    expect(await s.store.read(first?.current as string)).toBeNull();
  });
  it("compares every head field and refuses unprepared pointers", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const head = (await s.store.head()) as Head;
    for (const patch of [
      { generation: 99 },
      { current: null },
      { previous: head.current },
      { attemptedAt: 1 },
      { succeededAt: null },
    ]) {
      expect(
        await s.other.swap({ ...head, ...patch }, { ...head, generation: 2 }),
      ).toBe(false);
    }
    expect(await s.store.swap(head, { ...head, current: "a".repeat(64) })).toBe(
      false,
    );
    expect(await s.store.head()).toEqual(head);
  });
  it("protects a pending write from cleanup and allows another instance to complete verified readback", async () => {
    const s = await setup();
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    let release = () => {};
    let started = () => {};
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(s.bucket.put).mockImplementationOnce(async (key, body) => {
      started();
      await gate;
      s.objects.set(key, body);
    });
    const writing = s.store.create(version, bytes);
    await entered;
    await s.other.cleanup(0);
    expect(s.bucket.delete).not.toHaveBeenCalled();
    await expect(s.other.create(version, bytes)).rejects.toThrow(
      "staging protected",
    );
    expect(s.bucket.put).toHaveBeenCalledTimes(1);
    release();
    await writing;
    expect(await s.other.read(version)).toBe(bytes);
  });
  it.each([
    false,
    true,
  ])("cleans a settled successful put with corrupt readback=%s and recreates it", async (corrupt) => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const head = await s.store.head();
    const bytes = JSON.stringify(data(DAY));
    const version = await metaDigest(bytes);
    vi.mocked(s.bucket.put).mockImplementationOnce(async (key) => {
      if (corrupt) s.objects.set(key, "corrupt");
    });
    await expect(s.store.create(version, bytes)).rejects.toThrow(
      "readback failed",
    );
    expect(
      s.sql.prepare("SELECT state FROM meta_objects WHERE hash=?").get(version)
        ?.state,
    ).toBe("deleting");
    await s.other.cleanup(DAY);
    expect(await s.store.head()).toEqual(head);
    expect(await s.store.read(head?.current as string)).not.toBeNull();
    await s.other.create(version, bytes);
    expect(await s.store.read(version)).toBe(bytes);
  });
  it("recovers a committed bucket write after readback interruption without rewriting bytes", async () => {
    const s = await setup();
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    vi.mocked(s.bucket.get).mockRejectedValueOnce(new Error("interrupted"));
    await expect(s.store.create(version, bytes)).rejects.toThrow("interrupted");
    expect(await s.store.read(version)).toBeNull();
    await s.other.create(version, bytes);
    expect(s.bucket.put).toHaveBeenCalledTimes(1);
    expect(await s.store.read(version)).toBe(bytes);
  });
  it("does not fence a peer publication when the original write reports failure", async () => {
    const s = await setup();
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    vi.mocked(s.bucket.put).mockImplementationOnce(async (key, body) => {
      s.objects.set(key, body);
      await s.other.create(version, bytes);
      expect(
        await s.other.swap(null, {
          generation: 1,
          current: version,
          previous: null,
          attemptedAt: 0,
          succeededAt: 0,
        }),
      ).toBe(true);
      throw new Error("write acknowledgement failed");
    });
    await expect(s.store.create(version, bytes)).rejects.toThrow(
      "write acknowledgement failed",
    );
    await s.store.cleanup(DAY);
    expect(await s.store.read(version)).toBe(bytes);
    expect(s.bucket.delete).not.toHaveBeenCalled();
  });
  it("keeps the previous normal version on R2 failure and rejects corrupt reads", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const first = (await s.store.head())?.current as string;
    vi.mocked(s.bucket.put).mockRejectedValueOnce(new Error("R2 failed"));
    expect(await dailyUpdate(s.job(DAY, "2026-12-01"))).toEqual({
      status: "failed",
    });
    expect(await readMeta(s.other, "example", DAY, true)).toMatchObject({
      status: "stale",
      version: first,
      data: { fetchedAt: 0 },
    });
    const key = s.sql
      .prepare("SELECT object_key FROM meta_objects WHERE hash=?")
      .get(first)?.object_key as string;
    s.objects.set(key, "corrupt");
    expect(await readMeta(s.other, "example", DAY, true)).toMatchObject({
      status: "unavailable",
    });
  });
  it.each([
    false,
    true,
  ])("recovers a settled failed write with committed bytes=%s after cleanup", async (committed) => {
    const s = await setup();
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    vi.mocked(s.bucket.put).mockImplementationOnce(async (key, body) => {
      if (committed) s.objects.set(key, body);
      throw new Error("write failed");
    });
    await expect(s.store.create(version, bytes)).rejects.toThrow(
      "write failed",
    );
    await expect(s.other.create(version, bytes)).rejects.toThrow(
      "deletion in progress",
    );
    expect(s.sql.prepare("SELECT state FROM meta_objects").get()?.state).toBe(
      "deleting",
    );
    vi.mocked(s.bucket.delete).mockRejectedValueOnce(
      new Error("delete failed"),
    );
    await expect(s.other.cleanup(DAY)).rejects.toThrow("delete failed");
    expect(s.bucket.put).toHaveBeenCalledTimes(1);
    await s.other.cleanup(37 * DAY);
    expect(s.objects.size).toBe(0);
    await s.other.create(version, bytes);
    expect(await s.store.read(version)).toBe(bytes);
    expect(s.bucket.put).toHaveBeenCalledTimes(2);
  });
  it("retries interrupted cleanup and fences publication and recreation until deletion completes", async () => {
    const s = await setup();
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    await s.store.create(version, bytes);
    vi.mocked(s.bucket.delete).mockRejectedValueOnce(
      new Error("R2 delete failed"),
    );
    await expect(s.store.cleanup(0)).rejects.toThrow("R2 delete failed");
    expect(
      await s.other.swap(null, {
        generation: 1,
        current: version,
        previous: null,
        attemptedAt: 0,
        succeededAt: 0,
      }),
    ).toBe(false);
    await expect(s.other.create(version, bytes)).rejects.toThrow(
      "deletion in progress",
    );
    await s.other.cleanup(0);
    expect(s.objects.size).toBe(0);
    await s.store.create(version, bytes);
    expect(await s.store.read(version)).toBe(bytes);
  });
  it("does not let a delayed second cleaner delete a recreated incarnation", async () => {
    const s = await setup();
    const bytes = JSON.stringify(data(0));
    const version = await metaDigest(bytes);
    await s.store.create(version, bytes);
    const oldKey = [...s.objects.keys()][0] as string;
    let release = () => {};
    let started = () => {};
    const entered = new Promise<void>((resolve) => {
      started = resolve;
    });
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(s.bucket.delete).mockImplementationOnce(async (key) => {
      started();
      await gate;
      s.objects.delete(key);
    });
    const cleaning = s.store.cleanup(0);
    await entered;
    await s.other.cleanup(0);
    await s.other.create(version, bytes);
    expect([...s.objects.keys()]).not.toContain(oldKey);
    release();
    await cleaning;
    expect(await s.store.read(version)).toBe(bytes);
  });
  it("validates hashes, normalized content and migration constraints", async () => {
    const s = await setup();
    await expect(s.store.create("a".repeat(64), "bad")).rejects.toThrow(
      "hash mismatch",
    );
    const bytes = JSON.stringify([{ ...data(0)[0], source: "unreviewed" }]);
    await expect(
      s.store.create(await metaDigest(bytes), bytes),
    ).rejects.toThrow();
    expect(s.objects.size).toBe(0);
    expect(() =>
      s.sql
        .prepare("INSERT INTO meta_objects VALUES (?,?,'snapshot',NULL,?,?)")
        .run("bad", "key", 0, "ready"),
    ).toThrow();
    expect(() =>
      s.sql
        .prepare("INSERT INTO meta_heads VALUES ('invalid',1,?,NULL,0,0)")
        .run("a".repeat(64)),
    ).toThrow();
  });
  it("retains only needed species, shares objects and rejects owner/revision/date mismatches and exact expiry", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "one", {});
    await s.battles.create("owner", "two", {});
    const retained = await s.refs.retain("owner", "one", 0, version, "example");
    expect(JSON.parse(retained as string)).toHaveLength(1);
    expect(await s.refs.retain("owner", "two", 0, version, "example")).toBe(
      retained,
    );
    expect(
      s.sql
        .prepare(
          "SELECT count(DISTINCT object_hash) AS n FROM battle_meta_refs",
        )
        .get()?.n,
    ).toBe(1);
    expect(await s.refs.restore("intruder", "one", 0, "example")).toBeNull();
    expect(await s.refs.restore("owner", "one", 1, "example")).toBeNull();
    s.setNow(2000);
    await s.battles.finish("owner", "one", 0);
    expect(await s.refs.restore("owner", "one", 0, "example")).toBeNull();
    expect(
      await s.refs.reconcile("owner", "one", 1, 0, {
        lastManualEditAt: 1000,
        finishedAt: null,
      }),
    ).toBe(true);
    const before = s.sql
      .prepare("SELECT * FROM battle_meta_refs WHERE battle_id='one'")
      .get();
    s.setNow(2000 + 7 * DAY - 1);
    expect(await s.refs.restore("owner", "one", 1, "example")).toBe(retained);
    expect(
      s.sql
        .prepare("SELECT * FROM battle_meta_refs WHERE battle_id='one'")
        .get(),
    ).toEqual(before);
    s.setNow(2000 + 7 * DAY);
    expect(await s.refs.restore("owner", "one", 1, "example")).toBeNull();
    await s.store.cleanup(2000 + 7 * DAY);
    expect(
      s.sql
        .prepare(
          "SELECT count(*) AS n FROM battle_meta_refs WHERE battle_id='one'",
        )
        .get()?.n,
    ).toBe(0);
    expect(await s.refs.restore("owner", "two", 0, "example")).toBe(retained);
  });
  it("reconciles every species by CAS after authoritative edits and refuses forged/expired recovery", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "battle", {});
    await s.refs.retain("owner", "battle", 0, version, "example");
    await s.refs.retain("owner", "battle", 0, version, "exampleform");
    s.setNow(2000);
    await s.battles.edit("owner", "battle", 0, {});
    expect(
      await s.refs.reconcile("intruder", "battle", 1, 0, {
        lastManualEditAt: 1000,
        finishedAt: null,
      }),
    ).toBe(false);
    expect(
      await s.refs.reconcile("owner", "battle", 1, 0, {
        lastManualEditAt: 1001,
        finishedAt: null,
      }),
    ).toBe(false);
    expect(
      await s.refs.reconcile("owner", "battle", 1, 0, {
        lastManualEditAt: 1000,
        finishedAt: null,
      }),
    ).toBe(true);
    expect(
      s.sql
        .prepare(
          "SELECT DISTINCT revision,last_manual_edit_at FROM battle_meta_refs",
        )
        .all(),
    ).toEqual([{ revision: 1, last_manual_edit_at: 2000 }]);
    expect(await s.refs.restore("owner", "battle", 0, "example")).toBeNull();
    s.setNow(2000 + 37 * DAY);
    expect(await s.refs.restore("owner", "battle", 1, "example")).toBeNull();
    expect(
      await s.refs.reconcile("owner", "battle", 1, 1, {
        lastManualEditAt: 2000,
        finishedAt: null,
      }),
    ).toBe(false);
  });
  it("rechecks live revision after an asynchronous object read", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "battle", {});
    await s.refs.retain("owner", "battle", 0, version, "example");
    const read = s.bucket.get;
    vi.mocked(s.bucket.get).mockImplementationOnce(async (key) => {
      s.setNow(2000);
      await s.battles.edit("owner", "battle", 0, {});
      const bytes = s.objects.get(key);
      return bytes === undefined ? null : { text: async () => bytes };
    });
    expect(await s.refs.restore("owner", "battle", 0, "example")).toBeNull();
    expect(read).toHaveBeenCalled();
  });
  it("refuses idle references at their original 37-day expiry and never extends dates on reopen", async () => {
    const s = await setup();
    await dailyUpdate(s.job(0));
    const version = (await s.store.head())?.current as string;
    s.setNow(1000);
    await s.battles.create("owner", "battle", {});
    const retained = await s.refs.retain(
      "owner",
      "battle",
      0,
      version,
      "example",
    );
    const reopened = new DurableBattleMeta(s.db, s.other, s.battles);
    s.setNow(1000 + 37 * DAY - 1);
    expect(await reopened.restore("owner", "battle", 0, "example")).toBe(
      retained,
    );
    s.setNow(1000 + 37 * DAY);
    expect(await reopened.restore("owner", "battle", 0, "example")).toBeNull();
    s.setNow(1000 + 37 * DAY + 1);
    expect(await reopened.restore("owner", "battle", 0, "example")).toBeNull();
  });
});

it("persists deferred acquisition in SQL across storage instances", async () => {
  const s = await setup();
  expect(
    await dailyUpdate({
      ...s.job(0),
      acquire: async () => {
        throw new AcquisitionError("http_429", 3 * DAY);
      },
    }),
  ).toEqual({ status: "failed" });
  expect((await s.other.head())?.retryAt).toBe(3 * DAY);
  expect(await dailyUpdate({ ...s.job(DAY), store: s.other })).toEqual({
    status: "not-due",
  });
  expect(await dailyUpdate({ ...s.job(3 * DAY), store: s.other })).toEqual({
    status: "updated",
  });
});

it.each([
  "missing",
  "corrupt",
])("publishes after a %s bucket body without retaining it", async (failure) => {
  const s = await setup();
  await dailyUpdate(s.job(0));
  const first = (await s.store.head())?.current;
  if (!first) throw new Error("missing version");
  await dailyUpdate(s.job(DAY, "2026-12-01"));
  const broken = (await s.store.head())?.current;
  if (!broken) throw new Error("missing version");
  const row = s.sql
    .prepare("SELECT object_key FROM meta_objects WHERE hash=?")
    .get(broken) as { object_key: string };
  if (failure === "missing") s.objects.delete(row.object_key);
  else s.objects.set(row.object_key, "corrupt");
  expect(await dailyUpdate(s.job(2 * DAY))).toEqual({ status: "updated" });
  expect((await s.store.head())?.previous).toBe(first);
  expect(await readMeta(s.store, "example", 2 * DAY, true)).toMatchObject({
    status: "fresh",
  });
});
