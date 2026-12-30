import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createWorker } from "../../apps/api/src/worker.mjs";
import {
  backupDatabase,
  pruneExpiredDatabaseBackups,
  restoreDatabase,
  restoreDatabaseAgainstAuthority,
  verifyRestoredTombstones,
} from "../../packages/database/src/backup.mjs";
import { runDatabaseBackup } from "../../packages/database/src/backup-job.mjs";
import { cutoverRestoredDatabase } from "../../packages/database/src/cutover.mjs";
import { Resources } from "../../packages/database/src/resources.mjs";
import { finishBattle } from "../../packages/domain/src/battle.ts";
import { TEMPORARY_MS } from "../../packages/storage/src/retention.mjs";
import { battleResource } from "../../tests/fixtures/battle-resource.mjs";

function fixture(t) {
  const sql = new DatabaseSync(":memory:");
  t.after(() => sql.close());
  sql.exec("PRAGMA foreign_keys=ON");
  for (const file of [
    "0000_auth.sql",
    "0001_resources.sql",
    "0002_battle_retirement.sql",
  ])
    sql.exec(
      readFileSync(
        new URL(`../../packages/database/migrations/${file}`, import.meta.url),
        "utf8",
      ),
    );
  const db = {
    prepare(query) {
      return {
        query,
        args: [],
        bind(...args) {
          return {
            query,
            args,
            async first() {
              return sql.prepare(query).get(...args) ?? null;
            },
            async all() {
              return {
                success: true,
                results: sql.prepare(query).all(...args),
              };
            },
          };
        },
      };
    },
    async batch(statements) {
      sql.exec("BEGIN");
      try {
        const results = statements.map(({ query, args }) => ({
          success: true,
          results: sql.prepare(query).all(...args),
        }));
        sql.exec("COMMIT");
        return results;
      } catch (error) {
        sql.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { sql, db };
}
function bucket() {
  const data = new Map();
  return {
    data,
    async put(key, value) {
      if (data.has(key)) return null;
      data.set(key, value);
      return {};
    },
    async get(key) {
      const value = data.get(key);
      return value === undefined
        ? null
        : { size: Buffer.byteLength(value), text: async () => value };
    },
  };
}
const build = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
    "utf8",
  ),
);
const activeId = build.id;
const absentId = "00000000-0000-4000-8000-000000000008";
const deletedId = "00000000-0000-4000-8000-000000000009";
const resourcePayload = (id, revision) =>
  JSON.stringify({ ...build, id, revision });
const buildJson = JSON.stringify(build);
const activePayloadJson = resourcePayload(activeId, 2);
const deletedPayloadJson = resourcePayload(deletedId, 3);
const mutationId = "00000000-0000-4000-8000-000000000002";
const requestJson = JSON.stringify({
  schemaVersion: 1,
  resourceId: build.id,
  baseRevision: 0,
  mutationId,
  leaseToken: "00000000-0000-4000-8000-000000000003",
  payload: build,
});
const responseJson = JSON.stringify({ resourceId: build.id, revision: 1 });
function seed(sql) {
  sql.exec(`INSERT INTO user VALUES ('u','name','email',1,NULL,1,1);
    INSERT INTO resource_access VALUES ('u','approved','member');
    INSERT INTO resources VALUES ('${activeId}','u',2,'${activePayloadJson}',NULL,NULL);
    INSERT INTO resources VALUES ('${deletedId}','u',3,'${deletedPayloadJson}',5,NULL);
    INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES ('u','${mutationId}','${activeId}','${requestJson}','${responseJson}',4);
    INSERT INTO session VALUES ('s',999,'secret',1,1,NULL,NULL,'u');`);
}

test("collection saves and lifecycle replays survive backup and restore verbatim", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  source.sql.exec(`INSERT INTO user VALUES ('u','name','email',1,NULL,1,1);
    INSERT INTO resource_access VALUES ('u','approved','member');`);
  const resources = new Resources(source.db, () => 10);
  const box = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "育成中",
  };
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    memo: "メモ",
    boxId: box.id,
  };
  const party = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "test",
    slots: [individual.id, null, null, null, null, null],
  };
  const replays = [];
  for (const payload of [box, individual, party]) {
    await resources.create("u", payload);
    const lease = await resources.lease("u", payload.id);
    const input = {
      schemaVersion: 1,
      resourceId: payload.id,
      baseRevision: 0,
      mutationId: crypto.randomUUID(),
      leaseToken: lease.token,
      payload,
    };
    const response = await resources.mutate("u", input);
    replays.push([input, response]);
  }
  const leaseToken = replays[2][0].leaseToken;
  const trash = {
    baseRevision: 1,
    mutationId: crypto.randomUUID(),
    leaseToken,
  };
  const restore = {
    ...trash,
    baseRevision: 2,
    mutationId: crypto.randomUUID(),
  };
  const trashed = await resources.lifecycle("u", party.id, "trash", trash);
  const restored = await resources.lifecycle("u", party.id, "restore", restore);
  // Retain a tombstone as well as both lifecycle replay formats.
  const deleted = { ...box, id: crypto.randomUUID() };
  await resources.create("u", deleted);
  const deletedLease = await resources.lease("u", deleted.id);
  await resources.lifecycle("u", deleted.id, "trash", {
    baseRevision: 0,
    mutationId: crypto.randomUUID(),
    leaseToken: deletedLease.token,
  });
  const store = retentionBucket(bucket());
  await backupDatabase(source.db, store, "collection", 10, 30);
  await restoreDatabaseAgainstAuthority(
    store,
    "collection",
    target.db,
    11,
    source.db,
  );
  for (const table of ["resources", "resource_mutations"])
    assert.deepEqual(
      target.sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
      source.sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
    );
  assert.equal(
    target.sql.prepare("SELECT count(*) AS n FROM resource_leases").get().n,
    0,
  );
  const recovered = new Resources(target.db, () => 11);
  for (const [input, response] of replays)
    assert.deepEqual(await recovered.mutate("u", input), response);
  assert.deepEqual(
    await recovered.lifecycle("u", party.id, "trash", trash),
    trashed,
  );
  assert.deepEqual(
    await recovered.lifecycle("u", party.id, "restore", restore),
    restored,
  );
  assert.deepEqual(await pruneExpiredDatabaseBackups(store, "collection", 11), {
    deleted: 0,
    retained: 1,
  });
});

test("legacy build replay requests survive backup and restore verbatim", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const legacy = JSON.parse(
    readFileSync(
      new URL("../../tests/fixtures/domain/build-v0.json", import.meta.url),
      "utf8",
    ),
  );
  const request = JSON.stringify(
    {
      ...JSON.parse(requestJson),
      resourceId: legacy.id,
      payload: legacy,
    },
    null,
    2,
  );
  source.sql
    .prepare("UPDATE resource_mutations SET request=?,response=?")
    .run(request, JSON.stringify({ resourceId: legacy.id, revision: 1 }));
  const store = bucket();
  await backupDatabase(source.db, store, "legacy", 10, 30);
  await restoreDatabase(store, "legacy", target.db, 11);
  assert.equal(
    target.sql.prepare("SELECT request FROM resource_mutations").get().request,
    request,
  );
});

test("temporary and unknown payloads cannot enter long-term backups, restores or pruning evidence", async (t) => {
  const temporary = {
    schemaVersion: 1,
    revision: 0,
    pokemonId: build.id,
    moves: [],
    abilityId: null,
    itemId: null,
  };
  const request = JSON.parse(requestJson);
  const response = JSON.parse(responseJson);
  const lifecycle = {
    resourceId: request.resourceId,
    baseRevision: 0,
    mutationId: request.mutationId,
    leaseToken: request.leaseToken,
    operation: "trash",
  };
  const cases = [
    ["resources", "payload", temporary],
    ["resources", "payload", null],
    ["resources", "payload", 42],
    ["resources", "payload", { ...build, observations: temporary }],
    ["resources", "payload", { ...build, schemaVersion: 99 }],
    ["resource_mutations", "request", { ...request, payload: temporary }],
    ["resource_mutations", "request", { ...request, observations: temporary }],
    ["resource_mutations", "request", {}],
    ...["trash", "restore"].flatMap((operation) => [
      [
        "resource_mutations",
        "request",
        { ...lifecycle, operation, payload: temporary },
      ],
      [
        "resource_mutations",
        "request",
        { ...lifecycle, operation, baseRevision: -1 },
      ],
      [
        "resource_mutations",
        "request",
        { ...lifecycle, operation, baseRevision: Number.MAX_SAFE_INTEGER },
      ],
      [
        "resource_mutations",
        "request",
        { ...lifecycle, operation, leaseToken: "invalid" },
      ],
    ]),
    ["resource_mutations", "request", { ...lifecycle, operation: "unknown" }],
    ["resource_mutations", "response", { ...response, payload: temporary }],
    ["resource_mutations", "response", false],
  ];
  for (const [index, [table, column, payload]] of cases.entries()) {
    for (const damagedId of ["old", "protected"]) {
      await t.test(
        `${index}: ${table}.${column} in ${damagedId}`,
        async (t) => {
          const source = fixture(t);
          const target = fixture(t);
          seed(source.sql);
          const store = bucket();
          await backupDatabase(source.db, store, "old", 10, 20);
          await backupDatabase(source.db, store, "protected", 10, 30);
          const encoded = JSON.stringify(payload);
          source.sql.prepare(`UPDATE ${table} SET ${column}=?`).run(encoded);
          const originalRows = source.sql
            .prepare(`SELECT * FROM ${table}`)
            .all();
          const path = `database/${damagedId}.json`;
          const archive = JSON.parse(JSON.parse(store.data.get(path)).body);
          for (const row of archive.data[table]) row[column] = encoded;
          const body = JSON.stringify(archive);
          store.data.set(
            path,
            JSON.stringify({
              body,
              sha256: createHash("sha256").update(body).digest("hex"),
            }),
          );
          const originalArchives = [...store.data];
          const invalid = /backup_long_term_payload_required/;
          await assert.rejects(
            backupDatabase(source.db, store, "new", 10, 30),
            invalid,
          );
          await assert.rejects(
            restoreDatabase(store, damagedId, target.db, 19),
            invalid,
          );
          await assert.rejects(
            restoreDatabaseAgainstAuthority(
              store,
              damagedId,
              target.db,
              19,
              source.db,
            ),
            invalid,
          );
          const managed = retentionBucket(store);
          await assert.rejects(
            pruneExpiredDatabaseBackups(managed, "protected", 20),
            invalid,
          );
          assert.deepEqual(managed.deleted, []);
          assert.deepEqual([...store.data], originalArchives);
          assert.deepEqual(
            source.sql.prepare(`SELECT * FROM ${table}`).all(),
            originalRows,
          );
          for (const name of [
            "user",
            "resource_access",
            "resources",
            "resource_mutations",
          ])
            assert.equal(
              target.sql.prepare(`SELECT count(*) AS n FROM ${name}`).get().n,
              0,
            );
        },
      );
    }
  }
});

test("cutover checks the restored SQLite database after draining a final deletion", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "cutover", 10, 100);
  await restoreDatabaseAgainstAuthority(
    store,
    "cutover",
    target.db,
    11,
    source.db,
  );
  const calls = [];
  await assert.rejects(
    cutoverRestoredDatabase({
      environment: "development",
      currentDb: source.db,
      restoredDb: target.db,
      async acquire() {
        return {
          stop: async () => true,
          async drain() {
            // A request admitted before maintenance completes while draining.
            source.sql.exec(`UPDATE resources
              SET deleted_at=12,revision=3,
                payload=json_set(payload,'$.revision',3)
              WHERE id='${activeId}'`);
            return true;
          },
          assertStopped: async () => true,
          switch: async () => {
            calls.push("switch");
            return true;
          },
          resume: async () => {
            calls.push("resume");
            return true;
          },
          release: async () => {
            calls.push("release");
            return true;
          },
        };
      },
    }),
    /restore_tombstone_conflict/,
  );
  assert.deepEqual(calls, ["release"]);
  assert.equal(
    target.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${activeId}'`)
      .get().deleted_at,
    null,
  );
  assert.equal(
    source.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${activeId}'`)
      .get().deleted_at,
    12,
  );
});

function retentionBucket(store, pageSize = 1) {
  const deleted = [];
  return {
    ...store,
    deleted,
    async list({ prefix, cursor }) {
      const keys = [...store.data.keys()].filter((k) => k.startsWith(prefix));
      const start = cursor === undefined ? 0 : Number(cursor);
      const end = start + pageSize;
      return {
        objects: keys.slice(start, end).map((key) => ({ key })),
        truncated: end < keys.length,
        cursor: String(end),
      };
    },
    async delete(path) {
      deleted.push(path);
      store.data.delete(path);
    },
  };
}

test("scheduled retention is opt-in and protects the verified new generation at the expiry boundary", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = retentionBucket(bucket());
  await backupDatabase(source.db, store, "old", 0, 10);
  const env = {
    DB: source.db,
    BACKUP: store,
    BACKUP_RETENTION_MS: "100",
  };
  const event = { scheduledTime: 10 };
  for (const policy of [undefined, "false"]) {
    await runDatabaseBackup(
      { ...env, BACKUP_PRUNE_EXPIRED: policy },
      event,
      10,
    );
    assert.deepEqual(store.deleted, []);
  }
  const saved = await runDatabaseBackup(
    { ...env, BACKUP_PRUNE_EXPIRED: "true" },
    event,
    10,
  );
  assert.deepEqual(saved.cleanup, { deleted: 1, retained: 1 });
  assert.equal(store.data.has("database/scheduled-10.json"), true);
  assert.deepEqual(
    (
      await runDatabaseBackup(
        { ...env, BACKUP_PRUNE_EXPIRED: "true" },
        event,
        11,
      )
    ).cleanup,
    { deleted: 0, retained: 1 },
  );
});

test("scheduled retention rejects malformed policy before storage and never prunes after backup failure", async (t) => {
  const source = fixture(t);
  const store = retentionBucket(bucket());
  await backupDatabase(source.db, store, "old", 0, 10);
  const env = { DB: source.db, BACKUP: store, BACKUP_RETENTION_MS: "100" };
  for (const policy of [null, true, false, "", "TRUE", "1"]) {
    await assert.rejects(
      runDatabaseBackup(
        { ...env, BACKUP_PRUNE_EXPIRED: policy },
        { scheduledTime: 10 },
        10,
      ),
      /invalid_backup_prune_policy/,
    );
  }
  assert.equal(store.data.size, 1);
  await assert.rejects(
    runDatabaseBackup(
      {
        ...env,
        BACKUP_PRUNE_EXPIRED: "true",
        DB: {
          ...source.db,
          batch: async () => {
            throw new Error("offline");
          },
        },
      },
      { scheduledTime: 10 },
      10,
    ),
    /offline/,
  );
  assert.deepEqual(store.deleted, []);
});

test("scheduled retention propagates cleanup failures and retries without overwriting recovery bytes", async (t) => {
  const source = fixture(t);
  const store = retentionBucket(bucket());
  await backupDatabase(source.db, store, "old", 0, 10);
  const env = {
    DB: source.db,
    BACKUP: store,
    BACKUP_RETENTION_MS: "100",
    BACKUP_PRUNE_EXPIRED: "true",
  };
  await assert.rejects(
    runDatabaseBackup(
      {
        ...env,
        BACKUP: {
          ...store,
          delete: async () => {
            throw new Error("delete unavailable");
          },
        },
      },
      { scheduledTime: 10 },
      10,
    ),
    /delete unavailable/,
  );
  const bytes = store.data.get("database/scheduled-10.json");
  const saved = await runDatabaseBackup(env, { scheduledTime: 10 }, 11);
  assert.deepEqual(saved.cleanup, { deleted: 1, retained: 1 });
  assert.equal(store.data.get("database/scheduled-10.json"), bytes);
});

test("cross-owner mutation archives are rejected before backup, restore and pruning writes", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  source.sql.exec(`INSERT INTO user VALUES ('other','other','other@example.test',1,NULL,1,1);
    INSERT INTO resource_access VALUES ('other','approved','member');`);
  const store = bucket();
  await backupDatabase(source.db, store, "protected", 10, 30);
  await backupDatabase(source.db, store, "old", 10, 20);
  source.sql.exec("UPDATE resource_mutations SET owner_id='other'");
  await assert.rejects(
    backupDatabase(source.db, store, "bad", 10, 30),
    /backup_reference_invalid/,
  );
  assert.equal(store.data.has("database/bad.json"), false);

  const path = "database/old.json";
  const snapshot = JSON.parse(JSON.parse(store.data.get(path)).body);
  snapshot.data.resource_mutations[0].owner_id = "other";
  const body = JSON.stringify(snapshot);
  store.data.set(
    path,
    JSON.stringify({
      body,
      sha256: createHash("sha256").update(body).digest("hex"),
    }),
  );
  let writes = 0;
  const target = {
    async batch() {
      writes++;
    },
  };
  await assert.rejects(
    restoreDatabase(store, "old", target, 19),
    /backup_reference_invalid/,
  );
  assert.equal(writes, 0);
  const managed = retentionBucket(store);
  await assert.rejects(
    pruneExpiredDatabaseBackups(managed, "protected", 20),
    /backup_reference_invalid/,
  );
  assert.deepEqual(managed.deleted, []);
  assert.equal(store.data.size, 2);
});

test("retention rejects hash-valid broken references and duplicate identities before deletion", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const changes = [
    (data) => {
      data.user = [];
    },
    (data) => {
      data.resource_access = [];
    },
    (data) => {
      data.resource_mutations[0].owner_id = "missing";
    },
    (data) => {
      data.resource_mutations[0].resource_id = "missing";
    },
    (data) => {
      data.user.push({ ...data.user[0] });
    },
    (data) => {
      data.resource_access.push({ ...data.resource_access[0] });
    },
    (data) => {
      data.resources.push({ ...data.resources[0] });
    },
    (data) => {
      data.resource_mutations.push({ ...data.resource_mutations[0] });
    },
    (data) => {
      data.resources[0].id = null;
    },
  ];
  for (const change of changes) {
    for (const damagedId of ["old", "protected"]) {
      const store = bucket();
      await backupDatabase(source.db, store, "old", 10, 20);
      await backupDatabase(source.db, store, "protected", 10, 30);
      const path = `database/${damagedId}.json`;
      const snapshot = JSON.parse(JSON.parse(store.data.get(path)).body);
      change(snapshot.data);
      const body = JSON.stringify(snapshot);
      store.data.set(
        path,
        JSON.stringify({
          body,
          sha256: createHash("sha256").update(body).digest("hex"),
        }),
      );
      const managed = retentionBucket(store);
      await assert.rejects(
        pruneExpiredDatabaseBackups(managed, "protected", 20),
        /backup_(reference_invalid|identity_duplicate|identity_invalid)/,
      );
      assert.deepEqual(managed.deleted, []);
      assert.equal(store.data.size, 2);
    }
  }
});

test("hash-valid schema violations cannot become recovery evidence or trigger writes", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const changes = [
    (data) => {
      data.user[0].name = null;
    },
    (data) => {
      data.user[0].emailVerified = null;
    },
    (data) => {
      data.user[0].createdAt = null;
    },
    (data) => {
      data.user.push({ ...data.user[0], id: "second-user" });
    },
    (data) => {
      data.resource_access[0].status = "unknown";
    },
    (data) => {
      data.resource_access[0].role = "owner";
    },
    (data) => {
      data.resources[0].revision = -1;
    },
    (data) => {
      data.resources[0].revision = Number.MAX_SAFE_INTEGER + 1;
    },
    (data) => {
      data.resources[0].revision = "2";
    },
    (data) => {
      data.resources[0].payload = "broken-json";
    },
    (data) => {
      data.resource_mutations[0].request = null;
    },
    (data) => {
      data.resource_mutations[0].response = "broken-json";
    },
    (data) => {
      data.resource_mutations[0].created_at = null;
    },
  ];
  for (const change of changes) {
    for (const damagedId of ["old", "protected"]) {
      const store = bucket();
      await backupDatabase(source.db, store, "old", 10, 20);
      await backupDatabase(source.db, store, "protected", 10, 30);
      const path = `database/${damagedId}.json`;
      const snapshot = JSON.parse(JSON.parse(store.data.get(path)).body);
      change(snapshot.data);
      const body = JSON.stringify(snapshot);
      store.data.set(
        path,
        JSON.stringify({
          body,
          sha256: createHash("sha256").update(body).digest("hex"),
        }),
      );
      let writes = 0;
      const invalid = /backup_constraint_invalid|invalid_row/;
      await assert.rejects(
        restoreDatabase(
          store,
          damagedId,
          {
            async batch() {
              writes++;
            },
          },
          10,
        ),
        invalid,
      );
      assert.equal(writes, 0);
      const managed = retentionBucket(store);
      await assert.rejects(
        pruneExpiredDatabaseBackups(managed, "protected", 20),
        invalid,
      );
      assert.deepEqual(managed.deleted, []);
      assert.equal(store.data.size, 2);
      const invalidSource = {
        prepare: source.db.prepare,
        async batch() {
          return [
            "user",
            "resource_access",
            "resources",
            "resource_mutations",
          ].map((name) => ({ success: true, results: snapshot.data[name] }));
        },
      };
      await assert.rejects(
        backupDatabase(invalidSource, store, "invalid", 10, 30),
        invalid,
      );
      assert.equal(store.data.has("database/invalid.json"), false);
    }
  }
});

test("schema preflight preserves nullable fields, build payloads and revision boundaries", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  source.sql.exec(`UPDATE resources SET revision=0,payload=json_set(payload,'$.revision',0) WHERE id='${activeId}';
    UPDATE resources SET revision=9007199254740991,payload=json_set(payload,'$.revision',9007199254740991) WHERE id='${deletedId}';
`);
  const store = bucket();
  await backupDatabase(source.db, store, "protected", 10, 30);
  await restoreDatabase(store, "protected", target.db, 20);
  assert.deepEqual(
    target.sql
      .prepare("SELECT revision,payload FROM resources ORDER BY id")
      .all()
      .map((row) => ({ ...row })),
    [
      { revision: 0, payload: buildJson },
      {
        revision: Number.MAX_SAFE_INTEGER,
        payload: resourcePayload(deletedId, Number.MAX_SAFE_INTEGER),
      },
    ],
  );
  const managed = retentionBucket(store);
  assert.deepEqual(
    await pruneExpiredDatabaseBackups(managed, "protected", 20),
    {
      deleted: 0,
      retained: 1,
    },
  );
});

test("backup retention validates every page, retains live generations and expires at the exact boundary", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  for (const [id, expiry] of [
    ["old", 19],
    ["boundary", 20],
    ["live", 21],
    ["protected", 30],
  ])
    await backupDatabase(source.db, store, id, 10, expiry);
  store.data.set("backups/synthetic/latest.json", "unrelated");
  const managed = retentionBucket(store);
  assert.deepEqual(
    await pruneExpiredDatabaseBackups(managed, "protected", 20),
    {
      deleted: 2,
      retained: 2,
    },
  );
  assert.deepEqual(managed.deleted, [
    "database/old.json",
    "database/boundary.json",
  ]);
  assert.ok(store.data.has("backups/synthetic/latest.json"));
  assert.deepEqual(
    await pruneExpiredDatabaseBackups(managed, "protected", 20),
    {
      deleted: 0,
      retained: 2,
    },
  );
  const target = fixture(t);
  await restoreDatabase(store, "protected", target.db, 20);
  assert.equal(
    target.sql.prepare("SELECT count(*) AS n FROM resources").get().n,
    2,
  );
});

test("retention refuses invalid or incomplete inventory before deleting even a verified expired archive", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  for (const mode of [
    "corrupt",
    "unknown",
    "missing",
    "duplicate",
    "cursor",
    "incomplete",
    "list-failure",
    "expired-protection",
  ]) {
    const store = bucket();
    await backupDatabase(source.db, store, "old", 10, 20);
    await backupDatabase(
      source.db,
      store,
      "protected",
      10,
      mode === "expired-protection" ? 20 : 30,
    );
    const managed = retentionBucket(store);
    const list = managed.list;
    if (mode === "corrupt") store.data.set("database/broken.json", "{}");
    if (mode === "unknown") store.data.set("database/unknown.txt", "unknown");
    if (mode === "missing") {
      const get = managed.get;
      managed.get = (path) => (path === "database/old.json" ? null : get(path));
    }
    if (mode === "list-failure")
      managed.list = async () => {
        throw new Error("offline");
      };
    if (mode === "incomplete")
      managed.list = async () => ({
        objects: [{ key: "database/old.json" }],
        truncated: false,
      });
    if (mode === "duplicate")
      managed.list = async () => ({
        objects: [{ key: "database/old.json" }, { key: "database/old.json" }],
        truncated: false,
      });
    if (mode === "cursor")
      managed.list = async () => ({
        objects: [],
        truncated: true,
        cursor: "repeated",
      });
    await assert.rejects(pruneExpiredDatabaseBackups(managed, "protected", 20));
    assert.deepEqual(managed.deleted, [], mode);
    assert.ok(store.data.has("database/old.json"), mode);
    managed.list = list;
  }
});

test("retention rechecks recovery generation and propagates delete failures for explicit retry", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "old", 10, 20);
  await backupDatabase(source.db, store, "protected", 10, 30);
  const managed = retentionBucket(store);
  const get = managed.get;
  let reads = 0;
  managed.get = async (path) => {
    if (path === "database/protected.json" && ++reads === 3)
      throw new Error("protected_unavailable");
    return get(path);
  };
  await assert.rejects(
    pruneExpiredDatabaseBackups(managed, "protected", 20),
    /protected_unavailable/,
  );
  assert.deepEqual(managed.deleted, []);
  managed.get = get;
  const remove = managed.delete;
  managed.delete = async () => {
    throw new Error("delete_unavailable");
  };
  await assert.rejects(
    pruneExpiredDatabaseBackups(managed, "protected", 20),
    /delete_unavailable/,
  );
  assert.ok(store.data.has("database/old.json"));
  managed.delete = remove;
  assert.equal(
    (await pruneExpiredDatabaseBackups(managed, "protected", 20)).deleted,
    1,
  );
});

test("retention retries after partial deletion without removing the recovery generation", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "old1", 10, 20);
  await backupDatabase(source.db, store, "old2", 10, 20);
  await backupDatabase(source.db, store, "protected", 10, 30);
  const managed = retentionBucket(store);
  const remove = managed.delete;
  managed.delete = async (path) => {
    if (path === "database/old2.json") throw new Error("interrupted");
    return remove(path);
  };
  await assert.rejects(
    pruneExpiredDatabaseBackups(managed, "protected", 20),
    /interrupted/,
  );
  assert.equal(store.data.has("database/old1.json"), false);
  assert.equal(store.data.has("database/old2.json"), true);
  assert.equal(store.data.has("database/protected.json"), true);
  managed.delete = remove;
  assert.deepEqual(
    await pruneExpiredDatabaseBackups(managed, "protected", 20),
    { deleted: 1, retained: 1 },
  );
});
function rewrite(store, edit) {
  const envelope = JSON.parse(store.data.get("database/g1.json"));
  const snapshot = JSON.parse(envelope.body);
  edit(snapshot);
  envelope.body = JSON.stringify(snapshot);
  envelope.sha256 = createHash("sha256").update(envelope.body).digest("hex");
  store.data.set("database/g1.json", JSON.stringify(envelope));
}

test("payload collection references require live same-owner targets while tombstones remain restorable", async (t) => {
  const rows = (sql) =>
    Object.fromEntries(
      ["user", "resource_access", "resources", "resource_mutations"].map(
        (table) => [
          table,
          sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
        ],
      ),
    );
  const source = fixture(t);
  seed(source.sql);
  source.sql.exec(`INSERT INTO user VALUES ('other','other','other@example.test',1,NULL,1,1);
    INSERT INTO resource_access VALUES ('other','approved','member');`);
  const boxId = "00000000-0000-4000-8000-000000000010";
  const otherBoxId = "00000000-0000-4000-8000-000000000011";
  const deletedBoxId = "00000000-0000-4000-8000-000000000012";
  const individualId = "00000000-0000-4000-8000-000000000013";
  const otherIndividualId = "00000000-0000-4000-8000-000000000014";
  const deletedIndividualId = "00000000-0000-4000-8000-000000000015";
  const partyId = "00000000-0000-4000-8000-000000000016";
  const deletedPartyId = "00000000-0000-4000-8000-000000000017";
  const secondIndividualId = "00000000-0000-4000-8000-000000000018";
  const box = (id, name) => ({
    schemaVersion: 1,
    revision: 0,
    id,
    kind: "box",
    name,
  });
  const individual = (id, boxId, deletedAt = null) => ({
    schemaVersion: 1,
    revision: deletedAt === null ? 0 : 1,
    id,
    kind: "individual",
    build: {
      ...build,
      id,
      revision: deletedAt === null ? 0 : 1,
    },
    memo: "",
    boxId,
  });
  const party = (id, slots, deletedAt = null) => ({
    schemaVersion: 1,
    revision: deletedAt === null ? 0 : 1,
    id,
    kind: "party",
    name: "party",
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "test",
    slots,
  });
  const slots = (first, last = null) => [first, null, null, null, null, last];
  const collectionRows = [
    [boxId, "u", box(boxId, "box"), null],
    [otherBoxId, "other", box(otherBoxId, "other"), null],
    [deletedBoxId, "u", box(deletedBoxId, "deleted"), 5],
    [individualId, "u", individual(individualId, boxId), null],
    [
      otherIndividualId,
      "other",
      individual(otherIndividualId, otherBoxId),
      null,
    ],
    [
      deletedIndividualId,
      "u",
      individual(deletedIndividualId, deletedBoxId, 5),
      5,
    ],
    [
      partyId,
      "u",
      party(partyId, slots(individualId, secondIndividualId)),
      null,
    ],
    [secondIndividualId, "u", individual(secondIndividualId, boxId), null],
    [deletedPartyId, "u", party(deletedPartyId, slots(deletedIndividualId)), 5],
  ];
  const insert = source.sql.prepare(
    "INSERT INTO resources (id,owner_id,revision,payload,deleted_at,last_mutation) VALUES (?,?,?,?,?,NULL)",
  );
  for (const [id, owner, payload, deletedAt] of collectionRows)
    insert.run(id, owner, payload.revision, JSON.stringify(payload), deletedAt);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const original = store.data.get("database/g1.json");
  const setPayload = (id, edit) => (snapshot) => {
    const row = snapshot.data.resources.find(
      (candidate) => candidate.id === id,
    );
    const payload = JSON.parse(row.payload);
    edit(payload);
    row.payload = JSON.stringify(payload);
  };
  const missing = "00000000-0000-4000-8000-000000000099";
  const setField = (id, field, value) =>
    setPayload(id, (payload) => {
      payload[field] = value;
    });
  const setSlot = (id, value) =>
    setPayload(id, (payload) => {
      payload.slots[5] = value;
    });
  const replacePayload = (id, sourceId) => (snapshot) => {
    const row = snapshot.data.resources.find(
      (candidate) => candidate.id === id,
    );
    row.payload = snapshot.data.resources.find(
      (candidate) => candidate.id === sourceId,
    ).payload;
  };
  const cases = [
    ["box payload id differs from row", setField(boxId, "id", otherBoxId)],
    ["box payload revision differs from row", setField(boxId, "revision", 1)],
    [
      "box row contains another owner's payload",
      replacePayload(boxId, otherBoxId),
    ],
    [
      "box row contains another same-owner payload",
      replacePayload(boxId, deletedBoxId),
    ],
    [
      "individual payload identity differs from row",
      setPayload(individualId, (payload) => {
        payload.id = missing;
        payload.build.id = missing;
      }),
    ],
    [
      "individual payload revision differs from row",
      setPayload(individualId, (payload) => {
        payload.revision = 1;
        payload.build.revision = 1;
      }),
    ],
    [
      "individual row contains another same-owner payload",
      replacePayload(individualId, secondIndividualId),
    ],
    [
      "individual row contains another owner's payload",
      replacePayload(individualId, otherIndividualId),
    ],
    ["party payload id differs from row", setField(partyId, "id", missing)],
    [
      "party payload revision differs from row",
      setField(partyId, "revision", 1),
    ],
    ["individual box missing", setField(individualId, "boxId", missing)],
    [
      "individual box owned by another user",
      setField(individualId, "boxId", otherBoxId),
    ],
    [
      "individual box reference has another kind",
      setField(individualId, "boxId", partyId),
    ],
    [
      "individual box reference is tombstoned",
      setField(individualId, "boxId", deletedBoxId),
    ],
    ["party slot missing", setSlot(partyId, missing)],
    [
      "party slot individual owned by another user",
      setSlot(partyId, otherIndividualId),
    ],
    ["party slot reference has another kind", setSlot(partyId, boxId)],
    [
      "party slot reference is tombstoned",
      setSlot(partyId, deletedIndividualId),
    ],
  ];
  for (const [label, edit] of cases) {
    await t.test(label, async (t) => {
      store.data.set("database/g1.json", original);
      rewrite(store, edit);
      const archive = store.data.get("database/g1.json");
      const sourceBefore = rows(source.sql);
      const target = fixture(t);
      await assert.rejects(
        restoreDatabase(store, "g1", target.db, 10),
        /backup_reference_invalid/,
      );
      assert.deepEqual(rows(source.sql), sourceBefore);
      assert.equal(store.data.get("database/g1.json"), archive);
      assert.deepEqual(rows(target.sql), {
        user: [],
        resource_access: [],
        resources: [],
        resource_mutations: [],
      });
    });
  }
  store.data.set("database/g1.json", original);
  const target = fixture(t);
  await restoreDatabase(store, "g1", target.db, 10);
  assert.deepEqual(rows(target.sql), rows(source.sql));
});

test("mutation replay identities must match the stored resource before restore", async (t) => {
  const rows = (sql) =>
    Object.fromEntries(
      ["user", "resource_access", "resources", "resource_mutations"].map(
        (table) => [
          table,
          sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
        ],
      ),
    );
  const source = fixture(t);
  seed(source.sql);
  const otherId = "00000000-0000-4000-8000-000000000040";
  source.sql.exec(`INSERT INTO user VALUES ('other','other','other@example.test',1,NULL,1,1);
    INSERT INTO resource_access VALUES ('other','approved','member');`);
  source.sql
    .prepare(
      "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,?,?,?)",
    )
    .run(otherId, "other", 0, resourcePayload(otherId, 0));
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const original = store.data.get("database/g1.json");
  const editRecord = (edit) => (snapshot) => {
    const row = snapshot.data.resource_mutations.find(
      (candidate) => candidate.mutation_id === mutationId,
    );
    const request = JSON.parse(row.request);
    const response = JSON.parse(row.response);
    edit(request, response);
    row.request = JSON.stringify(request);
    row.response = JSON.stringify(response);
  };
  const lifecycle = JSON.parse(requestJson);
  const cases = [
    [
      "normal request and response target another owner's resource",
      editRecord((request, response) => {
        request.resourceId = otherId;
        response.resourceId = otherId;
      }),
    ],
    [
      "normal update payload identity differs from the resource row",
      editRecord((request) => {
        request.payload.id = otherId;
      }),
    ],
    [
      "lifecycle request and response target another owner's resource",
      (snapshot) => {
        const row = snapshot.data.resource_mutations.find(
          (candidate) => candidate.mutation_id === mutationId,
        );
        row.request = JSON.stringify({
          baseRevision: 0,
          leaseToken: lifecycle.leaseToken,
          mutationId: lifecycle.mutationId,
          operation: "trash",
          resourceId: otherId,
        });
        row.response = JSON.stringify({ resourceId: otherId, revision: 1 });
      },
    ],
  ];
  for (const [label, edit] of cases) {
    await t.test(label, async (t) => {
      store.data.set("database/g1.json", original);
      rewrite(store, edit);
      const archive = store.data.get("database/g1.json");
      const sourceBefore = rows(source.sql);
      const target = fixture(t);
      await assert.rejects(
        restoreDatabase(store, "g1", target.db, 10),
        /backup_reference_invalid/,
      );
      assert.deepEqual(rows(source.sql), sourceBefore);
      assert.equal(store.data.get("database/g1.json"), archive);
      assert.deepEqual(rows(target.sql), {
        user: [],
        resource_access: [],
        resources: [],
        resource_mutations: [],
      });
    });
  }
});

test("mutation replay keys must match stored keys before backup, restore and pruning", async (t) => {
  const rows = (sql) =>
    Object.fromEntries(
      ["user", "resource_access", "resources", "resource_mutations"].map(
        (table) => [
          table,
          sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
        ],
      ),
    );
  const otherMutationId = "00000000-0000-4000-8000-000000000001";
  const lifecycle = JSON.parse(requestJson);
  const cases = [
    [
      "normal update stored key differs from request",
      (data) => {
        data.resource_mutations[0].mutation_id = otherMutationId;
      },
    ],
    [
      "lifecycle request key differs from stored key",
      (data) => {
        const row = data.resource_mutations[0];
        row.request = JSON.stringify({
          baseRevision: 0,
          leaseToken: lifecycle.leaseToken,
          mutationId: otherMutationId,
          operation: "trash",
          resourceId: activeId,
        });
      },
    ],
  ];
  for (const [label, edit] of cases) {
    await t.test(label, async (t) => {
      const source = fixture(t);
      const target = fixture(t);
      seed(source.sql);
      const store = bucket();
      await backupDatabase(source.db, store, "g1", 10, 20);
      await backupDatabase(source.db, store, "protected", 10, 30);
      const original = source.sql
        .prepare("SELECT * FROM resource_mutations")
        .get();
      const changed = { resource_mutations: [{ ...original }] };
      edit(changed);
      const row = changed.resource_mutations[0];
      source.sql
        .prepare(
          "UPDATE resource_mutations SET mutation_id=?,resource_id=?,request=?,response=?,created_at=? WHERE owner_id=? AND mutation_id=?",
        )
        .run(
          row.mutation_id,
          row.resource_id,
          row.request,
          row.response,
          row.created_at,
          original.owner_id,
          original.mutation_id,
        );
      const sourceBefore = rows(source.sql);
      await assert.rejects(
        backupDatabase(source.db, store, "new", 10, 30),
        /backup_reference_invalid/,
      );
      assert.deepEqual(rows(source.sql), sourceBefore);
      assert.equal(store.data.has("database/new.json"), false);
      rewrite(store, (snapshot) => edit(snapshot.data));
      const archive = store.data.get("database/g1.json");
      const archiveEntries = [...store.data];
      await assert.rejects(
        restoreDatabase(store, "g1", target.db, 10),
        /backup_reference_invalid/,
      );
      assert.equal(store.data.get("database/g1.json"), archive);
      assert.deepEqual(rows(target.sql), {
        user: [],
        resource_access: [],
        resources: [],
        resource_mutations: [],
      });
      const managed = retentionBucket(store);
      await assert.rejects(
        pruneExpiredDatabaseBackups(managed, "protected", 20),
        /backup_reference_invalid/,
      );
      assert.deepEqual(managed.deleted, []);
      assert.deepEqual([...store.data], archiveEntries);
    });
  }
});

test("battle replay records must reference matching battles before backup, restore and pruning", async (t) => {
  const rows = (sql) =>
    Object.fromEntries(
      ["user", "resource_access", "resources", "resource_mutations"].map(
        (table) => [
          table,
          sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
        ],
      ),
    );
  const battleId = "00000000-0000-4000-8000-000000000050";
  const start = { ...battleResource(), id: battleId };
  const finished = finishBattle(start, {
    outcome: "unknown",
    reason: "",
    tags: [],
    memo: "",
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
  const makeSource = (t, form) => {
    const source = fixture(t);
    source.sql.exec(`INSERT INTO user VALUES ('u','name','email',1,NULL,1,1);
      INSERT INTO resource_access VALUES ('u','approved','member');`);
    const revision = form === "create" ? 0 : 1;
    const payload = revision === 0 ? finished : { ...finished, revision };
    const request =
      form === "create"
        ? { operation: "create", payload: finished }
        : {
            baseRevision: 0,
            payload: { kind: "battle", status: "finished" },
            requestHash: "a".repeat(64),
            resourceId: battleId,
          };
    source.sql
      .prepare(
        "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,?,?,?)",
      )
      .run(battleId, "u", revision, JSON.stringify(payload));
    source.sql
      .prepare(
        "INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES (?,?,?,?,?,?)",
      )
      .run(
        "u",
        crypto.randomUUID(),
        battleId,
        JSON.stringify(request),
        JSON.stringify({ resourceId: battleId, revision }),
        4,
      );
    return { source, revision };
  };
  for (const form of ["create", "update"]) {
    for (const targetKind of ["non-battle", "active battle"]) {
      await t.test(`${form} targeting ${targetKind}`, async (t) => {
        const { source, revision } = makeSource(t, form);
        const target = fixture(t);
        const store = bucket();
        await backupDatabase(source.db, store, "g1", 10, 20);
        await backupDatabase(source.db, store, "protected", 10, 30);
        const payload =
          targetKind === "non-battle"
            ? { ...build, id: battleId, revision }
            : { ...start, revision, status: "active" };
        const invalidPayload = JSON.stringify(payload);
        source.sql
          .prepare("UPDATE resources SET payload=? WHERE id=?")
          .run(invalidPayload, battleId);
        const sourceBefore = rows(source.sql);
        await assert.rejects(
          backupDatabase(source.db, store, "new", 10, 30),
          /backup_reference_invalid/,
        );
        assert.deepEqual(rows(source.sql), sourceBefore);
        assert.equal(store.data.has("database/new.json"), false);
        rewrite(store, (snapshot) => {
          snapshot.data.resources.find((row) => row.id === battleId).payload =
            invalidPayload;
        });
        const archive = store.data.get("database/g1.json");
        const archiveEntries = [...store.data];
        await assert.rejects(
          restoreDatabase(store, "g1", target.db, 10),
          /backup_reference_invalid/,
        );
        assert.equal(store.data.get("database/g1.json"), archive);
        assert.deepEqual(rows(target.sql), {
          user: [],
          resource_access: [],
          resources: [],
          resource_mutations: [],
        });
        const managed = retentionBucket(store);
        await assert.rejects(
          pruneExpiredDatabaseBackups(managed, "protected", 20),
          /backup_reference_invalid/,
        );
        assert.deepEqual(managed.deleted, []);
        assert.deepEqual([...store.data], archiveEntries);
      });
    }
  }
  await t.test("past active replay may target a finished battle", async (t) => {
    const source = fixture(t);
    source.sql.exec(`INSERT INTO user VALUES ('u','name','email',1,NULL,1,1);
      INSERT INTO resource_access VALUES ('u','approved','member');`);
    source.sql
      .prepare(
        "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,?,?,?)",
      )
      .run(battleId, "u", 2, JSON.stringify({ ...finished, revision: 2 }));
    source.sql
      .prepare(
        "INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES (?,?,?,?,?,?)",
      )
      .run(
        "u",
        crypto.randomUUID(),
        battleId,
        JSON.stringify({
          baseRevision: 0,
          payload: { kind: "battle", status: "active" },
          requestHash: "b".repeat(64),
          resourceId: battleId,
        }),
        JSON.stringify({ resourceId: battleId, revision: 1 }),
        4,
      );
    const store = bucket();
    await backupDatabase(source.db, store, "g1", 10, 20);
    assert.ok(store.data.has("database/g1.json"));
  });
});

test("quarantine restore rejects newer live tombstones before writing any rows", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  source.sql.exec(`UPDATE resources
    SET revision=3,deleted_at=12,payload=json_set(payload,'$.revision',3)
    WHERE id='${activeId}'`);
  await assert.rejects(
    restoreDatabaseAgainstAuthority(store, "g1", target.db, 13, source.db),
    /restore_tombstone_conflict/,
  );
  assert.equal(target.sql.prepare("SELECT count(*) AS n FROM user").get().n, 0);
  assert.equal(
    source.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${activeId}'`)
      .get().deleted_at,
    12,
  );
  // A fresh generation containing the exact tombstone is accepted.
  await backupDatabase(source.db, store, "g2", 13, 20);
  await restoreDatabaseAgainstAuthority(store, "g2", target.db, 13, source.db);
  assert.equal(
    target.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${activeId}'`)
      .get().deleted_at,
    12,
  );
});

test("restore authority failures and tombstone identity changes fail closed", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const tombstone = {
    id: deletedId,
    owner_id: "u",
    revision: 3,
    deleted_at: 5,
  };
  const cases = [
    [undefined, /read_failed/],
    [[], /read_failed/],
    [[{ success: false, results: [] }], /read_failed/],
    [[{ success: true, results: null }], /read_failed/],
    [
      [{ success: true, results: [{ ...tombstone, revision: NaN }] }],
      /authority_invalid/,
    ],
    [
      [{ success: true, results: [{ ...tombstone, owner_id: "other" }] }],
      /tombstone_conflict/,
    ],
    [
      [{ success: true, results: [{ ...tombstone, revision: 4 }] }],
      /tombstone_conflict/,
    ],
    [
      [{ success: true, results: [{ ...tombstone, deleted_at: 6 }] }],
      /tombstone_conflict/,
    ],
  ];
  for (const [results, error] of cases) {
    const target = fixture(t);
    const authority = { ...source.db, batch: async () => results };
    await assert.rejects(
      restoreDatabaseAgainstAuthority(store, "g1", target.db, 10, authority),
      error,
    );
    assert.equal(
      target.sql.prepare("SELECT count(*) AS n FROM user").get().n,
      0,
    );
  }
  const target = fixture(t);
  for (const authority of [undefined, target.db])
    await assert.rejects(
      restoreDatabaseAgainstAuthority(store, "g1", target.db, 10, authority),
      /independent_restore_authority_required/,
    );
  await assert.rejects(
    restoreDatabaseAgainstAuthority(store, "g1", target.db, 10, {
      ...source.db,
      batch: async () => {
        throw new Error("authority_unavailable");
      },
    }),
    /authority_unavailable/,
  );
  // A deletion of an ID absent from this archive does not resurrect that ID.
  source.sql
    .prepare(
      "INSERT INTO resources(id,owner_id,revision,payload,deleted_at) VALUES (?,?,?,?,?)",
    )
    .run(absentId, "u", 1, resourcePayload(absentId, 1), 9);
  await restoreDatabaseAgainstAuthority(store, "g1", target.db, 10, source.db);
  assert.equal(
    target.sql
      .prepare(`SELECT count(*) AS n FROM resources WHERE id='${absentId}'`)
      .get().n,
    0,
  );
});

test("cutover rechecks live tombstones after quarantine restore without changing either database", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  await restoreDatabaseAgainstAuthority(store, "g1", target.db, 10, source.db);
  assert.equal(await verifyRestoredTombstones(target.db, source.db), undefined);
  source.sql.exec(`UPDATE resources
    SET revision=3,deleted_at=12,payload=json_set(payload,'$.revision',3)
    WHERE id='${activeId}'`);
  const before = target.sql
    .prepare("SELECT * FROM resources ORDER BY id")
    .all();
  await assert.rejects(
    verifyRestoredTombstones(target.db, source.db),
    /restore_tombstone_conflict/,
  );
  assert.deepEqual(
    target.sql.prepare("SELECT * FROM resources ORDER BY id").all(),
    before,
  );
  assert.equal(
    source.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${activeId}'`)
      .get().deleted_at,
    12,
  );
  // Explicitly restoring a newer generation allows another preflight.
  const fresh = fixture(t);
  await backupDatabase(source.db, store, "g2", 13, 20);
  await restoreDatabaseAgainstAuthority(store, "g2", fresh.db, 13, source.db);
  await verifyRestoredTombstones(fresh.db, source.db);
  source.sql
    .prepare(
      "INSERT INTO resources(id,owner_id,revision,payload,deleted_at) VALUES (?,?,?,?,?)",
    )
    .run(absentId, "u", 1, resourcePayload(absentId, 1), 14);
  await assert.rejects(
    verifyRestoredTombstones(fresh.db, source.db),
    /restore_tombstone_missing/,
  );
  assert.equal(
    fresh.sql.prepare("SELECT count(*) AS n FROM resources").get().n,
    2,
  );
  // A new generation retains every deletion, including IDs absent from g2.
  const complete = fixture(t);
  await backupDatabase(source.db, store, "g3", 15, 20);
  await restoreDatabaseAgainstAuthority(
    store,
    "g3",
    complete.db,
    15,
    source.db,
  );
  await verifyRestoredTombstones(complete.db, source.db);
});

test("restore and cutover reject malformed authoritative tombstones without writes", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const row = { id: deletedId, owner_id: "u", revision: 3, deleted_at: 5 };
  for (const rows of [
    [null],
    [{ ...row, id: "" }],
    [{ ...row, owner_id: "" }],
    [row, row],
    [{ ...row, revision: Number.MAX_SAFE_INTEGER + 1 }],
    [{ ...row, deleted_at: null }],
  ]) {
    const target = fixture(t);
    const authority = {
      ...source.db,
      batch: async () => [{ success: true, results: rows }],
    };
    await assert.rejects(
      restoreDatabaseAgainstAuthority(store, "g1", target.db, 10, authority),
      /restore_authority_invalid/,
    );
    assert.equal(
      target.sql.prepare("SELECT count(*) AS n FROM user").get().n,
      0,
    );
    await restoreDatabase(store, "g1", target.db, 10);
    const before = target.sql
      .prepare("SELECT * FROM resources ORDER BY id")
      .all();
    await assert.rejects(
      verifyRestoredTombstones(target.db, authority),
      /restore_authority_invalid/,
    );
    assert.deepEqual(
      target.sql.prepare("SELECT * FROM resources ORDER BY id").all(),
      before,
    );
  }
});

test("cutover preflight rejects invalid target reads and independent binding failures", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  for (const authority of [undefined, target.db])
    await assert.rejects(
      verifyRestoredTombstones(target.db, authority),
      /independent_restore_authority_required/,
    );
  const row = { id: activeId, owner_id: "u", revision: 0, deleted_at: null };
  let authorityCalls = 0;
  const authority = {
    ...source.db,
    batch: async () => {
      authorityCalls++;
      return [{ success: true, results: [] }];
    },
  };
  for (const result of [
    undefined,
    [],
    [{ success: false, results: [] }],
    [{ success: true, results: null }],
  ])
    await assert.rejects(
      verifyRestoredTombstones(
        { ...target.db, batch: async () => result },
        authority,
      ),
      /restore_target_read_failed/,
    );
  for (const rows of [
    [null],
    [{ ...row, id: "" }],
    [row, row],
    [{ ...row, owner_id: "" }],
    [{ ...row, revision: -1 }],
    [{ ...row, deleted_at: NaN }],
  ])
    await assert.rejects(
      verifyRestoredTombstones(
        { ...target.db, batch: async () => [{ success: true, results: rows }] },
        authority,
      ),
      /restore_target_invalid/,
    );
  assert.equal(authorityCalls, 0);
  for (const result of [
    undefined,
    [],
    [{ success: false, results: [] }],
    [{ success: true, results: [null] }],
  ])
    await assert.rejects(
      verifyRestoredTombstones(target.db, {
        ...source.db,
        batch: async () => result,
      }),
    );
  await assert.rejects(
    verifyRestoredTombstones(
      {
        ...target.db,
        batch: async () => {
          throw new Error("target offline");
        },
      },
      authority,
    ),
    /target offline/,
  );
});

test("scheduled backup uses explicit isolated bindings, fixed expiry and immutable retries", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  const env = { DB: source.db, BACKUP: store, BACKUP_RETENTION_MS: "100" };
  const event = { scheduledTime: 10 };
  const saved = await runDatabaseBackup(env, event, 10);
  assert.deepEqual(await runDatabaseBackup(env, event, 109), saved);
  assert.equal(saved.expiresAt, 110);
  await assert.rejects(runDatabaseBackup(env, event, 110), /expired/);
  source.sql.exec(`UPDATE resources
    SET revision=revision+1,
      payload=json_set(payload,'$.revision',revision+1)`);
  await assert.rejects(runDatabaseBackup(env, event, 11), /backup_id_used/);
  assert.equal(store.data.size, 1);
  for (const change of [
    { BACKUP_RETENTION_MS: undefined },
    { BACKUP_RETENTION_MS: "0" },
    { BACKUP_RETENTION_MS: "1e3" },
    { BACKUP_RETENTION_MS: "9007199254740991" },
    { DB: undefined },
    { BACKUP: undefined },
    { TEMPORARY_DB: source.db },
    { DATA: store },
  ])
    await assert.rejects(runDatabaseBackup({ ...env, ...change }, event, 10));
  for (const scheduledTime of [undefined, NaN, -1, 0.5, 11])
    await assert.rejects(runDatabaseBackup(env, { scheduledTime }, 10));
});

test("Worker routes only the explicitly selected backup cron without touching temporary storage", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = retentionBucket(bucket());
  const now = Date.now();
  await backupDatabase(source.db, store, "expired", now - 2, now - 1);
  const env = {
    DB: source.db,
    BACKUP: store,
    BACKUP_RETENTION_MS: "60000",
    BACKUP_PRUNE_EXPIRED: "true",
    DATABASE_BACKUP_CRON: "0 0 * * *",
  };
  const worker = createWorker();
  await worker.scheduled({ cron: "0 0 * * *", scheduledTime: now }, env);
  assert.equal(store.data.size, 1);
  assert.deepEqual(store.deleted, ["database/expired.json"]);
  await assert.rejects(
    worker.scheduled({ cron: "*/5 * * * *", scheduledTime: now }, env),
    /unknown_scheduled_route/,
  );
  assert.equal(store.data.size, 1);
});

test("mutation insertion order preserves the same generation", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const earlierId = "00000000-0000-4000-8000-000000000001";
  const earlierRequest = JSON.stringify({
    ...JSON.parse(requestJson),
    mutationId: earlierId,
  });
  source.sql.exec(
    `INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES ('u','${earlierId}','${activeId}','${earlierRequest}','${responseJson}',4)`,
  );
  const store = bucket();
  const first = await backupDatabase(source.db, store, "g1", 10, 20);
  source.sql.exec(`DELETE FROM resource_mutations;
    INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES ('u','${mutationId}','${activeId}','${requestJson}','${responseJson}',4);
    INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES ('u','${earlierId}','${activeId}','${earlierRequest}','${responseJson}',4);`);
  assert.deepEqual(await backupDatabase(source.db, store, "g1", 10, 20), first);
});

test("ambiguous D1 acknowledgements never become recovery or cutover evidence", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const malformed = [
    undefined,
    null,
    false,
    "true",
    1,
    {},
    [],
    { results: [] },
    ...[undefined, null, false, 0, 1, "true"].map((success) => ({
      success,
      results: [],
    })),
    { success: true },
    { success: true, results: null },
  ];
  for (const invalid of malformed) {
    // Corrupt each position, including the final statement in a transaction.
    for (let position = 0; position < 4; position++) {
      const emptyStore = bucket();
      const results = Array.from({ length: 4 }, () => ({
        success: true,
        results: [],
      }));
      results[position] = invalid;
      await assert.rejects(
        backupDatabase(
          { ...source.db, batch: async () => results },
          emptyStore,
          "g1",
          10,
          20,
        ),
        /backup_read_failed/,
      );
      assert.equal(emptyStore.data.size, 0);
    }
    let writes = 0;
    const quarantine = {
      ...target.db,
      async batch() {
        writes++;
        throw new Error("unexpected restore write");
      },
    };
    const authority = { ...source.db, batch: async () => [invalid] };
    await assert.rejects(
      restoreDatabaseAgainstAuthority(store, "g1", quarantine, 10, authority),
      /restore_authority_read_failed/,
    );
    assert.equal(writes, 0);
    await assert.rejects(
      verifyRestoredTombstones(target.db, authority),
      /restore_authority_read_failed/,
    );
    let authorityReads = 0;
    await assert.rejects(
      verifyRestoredTombstones(
        { ...target.db, batch: async () => [invalid] },
        {
          ...source.db,
          async batch() {
            authorityReads++;
            throw new Error("unexpected authority read");
          },
        },
      ),
      /restore_target_read_failed/,
    );
    assert.equal(authorityReads, 0);
    await assert.rejects(
      restoreDatabase(
        store,
        "g1",
        {
          ...target.db,
          async batch(statements) {
            const results = statements.map(() => ({
              success: true,
              results: [],
            }));
            results[results.length - 1] = invalid;
            return results;
          },
        },
        10,
      ),
      /restore_write_failed/,
    );
  }
  // Empty archives still execute the emptiness guard; a hole must not skip it.
  const emptyStore = bucket();
  await backupDatabase(target.db, emptyStore, "empty", 10, 20);
  await assert.rejects(
    restoreDatabase(
      emptyStore,
      "empty",
      {
        ...target.db,
        batch: async () => Array(1),
      },
      10,
    ),
    /restore_write_failed/,
  );
  await assert.rejects(
    backupDatabase(
      { ...source.db, batch: async () => Array(4) },
      bucket(),
      "g2",
      10,
      20,
    ),
    /backup_read_failed/,
  );
  // Acknowledgement validation does not alter either database.
  assert.equal(target.sql.prepare("SELECT count(*) AS n FROM user").get().n, 0);
  assert.equal(source.sql.prepare("SELECT count(*) AS n FROM user").get().n, 1);
});

test("failed and incomplete batch results never report success", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  const store = bucket();
  for (const results of [undefined, [], Array(4).fill({ success: false })]) {
    await assert.rejects(
      backupDatabase(
        { ...source.db, batch: async () => results },
        store,
        "g1",
        10,
        20,
      ),
      /backup_read_failed/,
    );
    assert.equal(store.data.size, 0);
  }
  await backupDatabase(source.db, store, "g1", 10, 20);
  for (const results of [undefined, [], Array(6).fill({ success: false })]) {
    await assert.rejects(
      restoreDatabase(
        store,
        "g1",
        { ...source.db, batch: async () => results },
        10,
      ),
      /restore_write_failed/,
    );
  }
});

test("mid-batch restore failure rolls back every allowlisted table and preserves source and archive bytes", async (t) => {
  const allowlisted = [
    "user",
    "resource_access",
    "resources",
    "resource_mutations",
  ];
  const snapshot = (sql, tables) =>
    Object.fromEntries(
      tables.map((table) => [
        table,
        sql.prepare(`SELECT * FROM ${table} ORDER BY 1,2`).all(),
      ]),
    );
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const sourceBefore = snapshot(source.sql, [...allowlisted, "session"]);
  const archive = store.data.get("database/g1.json");
  target.sql.exec(`CREATE TRIGGER fail_restore BEFORE INSERT ON resource_mutations
    BEGIN SELECT RAISE(ABORT, 'synthetic_restore_failure'); END;`);
  await assert.rejects(
    restoreDatabase(store, "g1", target.db, 10),
    /synthetic_restore_failure/,
  );
  assert.deepEqual(snapshot(target.sql, allowlisted), {
    user: [],
    resource_access: [],
    resources: [],
    resource_mutations: [],
  });
  assert.deepEqual(
    snapshot(source.sql, [...allowlisted, "session"]),
    sourceBefore,
  );
  assert.equal(store.data.get("database/g1.json"), archive);
  target.sql.exec("DROP TRIGGER fail_restore");
  await restoreDatabase(store, "g1", target.db, 10);
  assert.deepEqual(
    snapshot(target.sql, allowlisted),
    snapshot(source.sql, allowlisted),
  );
});

test("allowlisted consistent backup restores into empty quarantine, retry preserves generation", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  const first = await backupDatabase(source.db, store, "g1", 10, 20);
  assert.deepEqual(await backupDatabase(source.db, store, "g1", 10, 20), first);
  assert.ok(!store.data.get("database/g1.json").includes("secret"));
  assert.deepEqual(await restoreDatabase(store, "g1", target.db, 19), {
    id: "g1",
    rows: 5,
  });
  assert.equal(
    target.sql
      .prepare(`SELECT revision FROM resources WHERE id='${activeId}'`)
      .get().revision,
    2,
  );
  assert.equal(
    target.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${deletedId}'`)
      .get().deleted_at,
    5,
  );
  assert.equal(
    target.sql.prepare("SELECT mutation_id FROM resource_mutations").get()
      .mutation_id,
    mutationId,
  );
  assert.equal(
    target.sql.prepare("SELECT count(*) AS n FROM session").get().n,
    0,
  );
  await assert.rejects(restoreDatabase(store, "g1", target.db, 19), /NOT NULL/);
  await assert.rejects(
    backupDatabase(source.db, store, "g1", 11, 20),
    /backup_id_used/,
  );
  assert.equal(
    source.sql.prepare("SELECT token FROM session").get().token,
    "secret",
  );
});

test("expiry boundary, corrupt hash, unknown tables and broken references never partially restore", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  await backupDatabase(source.db, store, "g1", 10, 20);
  const original = store.data.get("database/g1.json");
  for (const now of [9, 20, 21])
    await assert.rejects(
      restoreDatabase(store, "g1", target.db, now),
      /expiry/,
    );
  store.data.set("database/g1.json", original.replace("name", "oops"));
  await assert.rejects(restoreDatabase(store, "g1", target.db, 10), /hash/);
  store.data.set("database/g1.json", original);
  rewrite(store, (s) => {
    s.data.session = [];
  });
  await assert.rejects(restoreDatabase(store, "g1", target.db, 10), /tables/);
  store.data.set("database/g1.json", original);
  rewrite(store, (s) => {
    s.data.resources[0].owner_id = "missing";
  });
  await assert.rejects(
    restoreDatabase(store, "g1", target.db, 10),
    /backup_reference_invalid/,
  );
  assert.equal(target.sql.prepare("SELECT count(*) AS n FROM user").get().n, 0);
  store.data.set("database/g1.json", original);
  await restoreDatabase(store, "g1", target.db, 10);
  await assert.rejects(
    backupDatabase(source.db, store, "../escape", 10, 20),
    /id/,
  );
  await assert.rejects(
    backupDatabase(source.db, store, "g2", 20, 20),
    /expiry/,
  );
});

test("expired scheduled backups never restore or resurrect deleted resources at the seven-day boundary", async (t) => {
  const source = fixture(t);
  const restored = fixture(t);
  const expired = fixture(t);
  seed(source.sql);
  source.sql.exec(`INSERT INTO account VALUES
      ('account','account','discord','u',NULL,NULL,NULL,NULL,NULL,NULL,NULL,1,1);
    INSERT INTO verification VALUES ('verification','identifier','value',999,1,1);
    INSERT INTO invitations VALUES ('invited@example.test',999);
    INSERT INTO resource_leases VALUES ('${activeId}','lease',999);`);
  const store = bucket();
  const scheduledTime = 10;
  const expiresAt = scheduledTime + TEMPORARY_MS;
  const env = {
    DB: source.db,
    BACKUP: store,
    BACKUP_RETENTION_MS: String(TEMPORARY_MS),
  };
  const saved = await runDatabaseBackup(env, { scheduledTime }, scheduledTime);
  assert.equal(saved.expiresAt, expiresAt);
  const path = `database/${saved.id}.json`;
  const archive = store.data.get(path);
  const longTermTables = [
    "user",
    "resource_access",
    "resources",
    "resource_mutations",
  ];
  const excludedTables = [
    "session",
    "account",
    "verification",
    "invitations",
    "resource_leases",
  ];
  const snapshot = (sql, tables) =>
    Object.fromEntries(
      tables.map((table) => [
        table,
        sql.prepare(`SELECT * FROM "${table}" ORDER BY 1,2`).all(),
      ]),
    );
  for (const table of excludedTables)
    assert.equal(
      source.sql.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n,
      1,
    );
  assert.deepEqual(
    Object.keys(JSON.parse(JSON.parse(archive).body).data).sort(),
    [...longTermTables].sort(),
  );
  await restoreDatabase(store, saved.id, restored.db, expiresAt - 1);
  assert.deepEqual(
    snapshot(restored.sql, longTermTables),
    snapshot(source.sql, longTermTables),
  );
  for (const table of excludedTables)
    assert.equal(
      restored.sql.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n,
      0,
    );
  source.sql.exec(`UPDATE resources
    SET revision=revision+1,deleted_at=12,
      payload=json_set(payload,'$.revision',revision+1)
    WHERE id='${activeId}'`);
  assert.equal(
    source.sql
      .prepare(`SELECT deleted_at FROM resources WHERE id='${activeId}'`)
      .get().deleted_at,
    12,
  );
  const sourceBefore = snapshot(source.sql, [
    ...longTermTables,
    ...excludedTables,
  ]);
  for (const now of [expiresAt, expiresAt + 1]) {
    await assert.rejects(
      restoreDatabase(store, saved.id, expired.db, now),
      /backup_version_or_expiry/,
    );
    await assert.rejects(
      restoreDatabaseAgainstAuthority(
        store,
        saved.id,
        expired.db,
        now,
        source.db,
      ),
      /backup_version_or_expiry/,
    );
  }
  assert.deepEqual(
    snapshot(source.sql, [...longTermTables, ...excludedTables]),
    sourceBefore,
  );
  for (const table of [...longTermTables, ...excludedTables])
    assert.equal(
      expired.sql.prepare(`SELECT count(*) AS n FROM "${table}"`).get().n,
      0,
    );
  assert.equal(store.data.get(path), archive);
});

test("failed archive write can retry and auth-only targets remain untouched", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  seed(source.sql);
  const store = bucket();
  const put = store.put;
  store.put = async () => {
    throw new Error("interrupted");
  };
  await assert.rejects(
    backupDatabase(source.db, store, "g1", 10, 20),
    /interrupted/,
  );
  assert.equal(store.data.size, 0);
  store.put = put;
  await backupDatabase(source.db, store, "g1", 10, 20);
  target.sql.exec("INSERT INTO invitations VALUES ('invited',999)");
  await assert.rejects(restoreDatabase(store, "g1", target.db, 10), /NOT NULL/);
  assert.equal(target.sql.prepare("SELECT count(*) AS n FROM user").get().n, 0);
  assert.equal(
    target.sql.prepare("SELECT count(*) AS n FROM invitations").get().n,
    1,
  );
});

test("backup verifies persisted bytes and preserves corrupt generations for investigation", async (t) => {
  const source = fixture(t);
  seed(source.sql);
  for (const mode of ["missing", "corrupt", "oversize", "unreadable"]) {
    const store = bucket();
    const get = store.get;
    const put = store.put;
    store.put = async (path, value) => {
      if (mode === "missing") return {};
      return put(path, mode === "corrupt" ? `${value}broken` : value);
    };
    store.get = async (path) => {
      if (mode === "unreadable") throw new Error("read_interrupted");
      const object = await get(path);
      return mode === "oversize"
        ? { ...object, size: 16 * 1024 * 1024 + 1 }
        : object;
    };
    await assert.rejects(
      backupDatabase(source.db, store, "g1", 10, 20),
      /backup_verification_failed|read_interrupted/,
    );
    const persisted = store.data.get("database/g1.json");
    store.get = get;
    store.put = put;
    if (mode === "corrupt") {
      await assert.rejects(
        backupDatabase(source.db, store, "g1", 10, 20),
        /backup_id_used/,
      );
      assert.equal(store.data.get("database/g1.json"), persisted);
    } else {
      await backupDatabase(source.db, store, "g1", 10, 20);
      const target = fixture(t);
      await restoreDatabase(store, "g1", target.db, 19);
      assert.equal(
        target.sql.prepare("SELECT count(*) AS n FROM resources").get().n,
        2,
      );
    }
  }
});

test("finished creation handoffs survive backup and restore with pending retirement rebuilt", async (t) => {
  const source = fixture(t);
  const target = fixture(t);
  source.sql.exec(
    "INSERT INTO user VALUES ('u','name','email',1,NULL,1,1); INSERT INTO resource_access VALUES ('u','approved','member');",
  );
  const resources = new Resources(source.db, () => 2000);
  const start = battleResource();
  await resources.create("u", {
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: start.partyId,
    name: "test",
    ...start.versions,
    slots: Array(6).fill(null),
  });
  const finished = finishBattle(start, {
    outcome: "unknown",
    reason: "",
    tags: [],
    memo: "",
    finishedAt: "2026-12-06T01:00:00.000Z",
  });
  await resources.create("u", finished);
  source.sql.exec("UPDATE resource_mutations SET retirement_applied=1");
  const archive = bucket();
  await backupDatabase(source.db, archive, "finished-create", 3000, 10000);
  await restoreDatabase(archive, "finished-create", target.db, 4000);
  const restored = target.sql.prepare("SELECT * FROM resource_mutations").get();
  assert.equal(restored.created_at, 2000);
  assert.equal(restored.retirement_applied, 0);
  assert.equal(JSON.parse(restored.request).resourceId, finished.id);
});
