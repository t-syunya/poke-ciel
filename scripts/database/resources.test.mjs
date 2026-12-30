import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { createApi, MAX_IN_FLIGHT } from "../../apps/api/src/app.mjs";
import { productAuthOptions } from "../../apps/api/src/auth.mjs";
import deployedWorker, {
  createDeploymentWorker,
  createWorker,
} from "../../apps/api/src/worker.mjs";
import {
  reconcileBattleRetirement,
  reconcileBattleRetirements,
} from "../../packages/database/src/battle-retirement.mjs";
import {
  approveInitialAdmin,
  inviteInitialAdmin,
} from "../../packages/database/src/bootstrap.mjs";
import {
  LEASE_MS,
  Resources,
  TRASH_MS,
} from "../../packages/database/src/resources.mjs";
import { TemporaryBattles } from "../../packages/database/src/temporary.mjs";
import { syncTemporary } from "../../packages/database/src/temporary-sync.mjs";
import {
  finishBattle,
  prepareBattle,
  setOpponent,
  setSelection,
} from "../../packages/domain/src/battle.ts";
import { exportHistoryJson } from "../../packages/history/src/export-json.ts";
import { HISTORY_JSON_MAX_BYTES } from "../../packages/history/src/import-json.ts";
import {
  sweepTemporary,
  TEMPORARY_MS,
} from "../../packages/storage/src/retention.mjs";
import {
  Snapshots,
  sha256,
  validateSyntheticMaster,
} from "../../packages/storage/src/snapshots.mjs";
import { SyncSession } from "../../packages/sync/src/session.mjs";
import { battleResource } from "../../tests/fixtures/battle-resource.mjs";
import { encode, generate, hash } from "../master/catalog.mjs";

test("catalog API authenticates and verifies pinned generated data with private errors", async () => {
  const f = fixture();
  try {
    const source = readFileSync(
      new URL("../../tests/fixtures/master/synthetic-v1.json", import.meta.url),
    );
    const { pin } = JSON.parse(
      readFileSync(
        new URL(
          "../../tests/fixtures/master/manifest-v1.json",
          import.meta.url,
        ),
      ),
    );
    const master = generate(source, pin);
    const bytes = encode(master);
    const digest = hash(bytes);
    const key = `masters/${master.dataVersion}/${digest}.json`;
    const objects = new Map([
      [
        "catalog/latest.json",
        JSON.stringify({
          key,
          dataVersion: master.dataVersion,
          sha256: digest,
        }),
      ],
      [`catalog/versions/${master.dataVersion}.sha256`, digest],
      [`catalog/${key}`, bytes],
    ]);
    let reads = 0;
    const bucket = {
      get: async (key) => {
        reads++;
        const value = objects.get(key);
        if (value === undefined) return null;
        const body = new TextEncoder().encode(value);
        return { size: body.length, body: new Response(body).body };
      },
    };
    const app = createApi(
      f.db,
      { origin: "https://example.test" },
      {
        api: {
          getSession: async ({ headers }) =>
            headers.get("cookie") ? { user: { id: "owner" } } : null,
        },
      },
    );
    const request = (path = "", cookie = "owner", env = { DATA: bucket }) =>
      app.request(
        `https://example.test/api/catalog${path}`,
        { headers: { cookie } },
        env,
      );
    assert.equal((await request("", "")).status, 401);
    assert.equal(reads, 0);
    for (const path of ["", `/${master.dataVersion}`]) {
      const response = await request(path);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("cache-control"), "no-store");
      assert.deepEqual(await response.json(), {
        schemaVersion: 1,
        dataVersion: master.dataVersion,
        sha256: digest,
        master,
      });
    }
    for (const [path, status] of [
      ["/UPPER", 400],
      ["/missing", 404],
    ]) {
      const response = await request(path);
      assert.equal(response.status, status);
      assert.equal((await response.json()).retryable, false);
    }
    assert.equal((await request("", "owner", {})).status, 503);
    objects.set(`catalog/${key}`, "private corrupt bytes");
    const corrupt = await request();
    assert.equal(corrupt.status, 503);
    const error = await corrupt.json();
    assert.deepEqual(Object.keys(error).sort(), [
      "code",
      "requestId",
      "retryable",
    ]);
    assert.equal(error.retryable, true);
    const before = reads;
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    assert.equal((await request()).status, 403);
    assert.equal(reads, before);
  } finally {
    f.sqlite.close();
  }
});

test("deployment refuses temporary media before binding access regardless of supplied claims", async () => {
  const env = {
    TEMPORARY_MEDIA_VERIFIED: "true",
    DATABASE_BACKUP_CRON: "0 0 * * *",
    TEMPORARY_CLEANUP_CRON: "*/5 * * * *",
    get DB() {
      return assert.fail("unverified media must not access authentication");
    },
    get TEMPORARY_DB() {
      return assert.fail("unverified media must not access temporary storage");
    },
  };
  for (const worker of [
    deployedWorker,
    createDeploymentWorker(() => assert.fail("must not construct API")),
  ]) {
    for (const path of [
      "/api/%74emporary/00000000-0000-4000-8000-000000000001",
      "/%61pi/tempor%61ry/battle/sync",
      "/api/%74emporary/battle/%ZZ",
      "/api/temporary",
      "/api/temporary/",
      "/api/temporary/battle",
      "/api/temporary/battle/sync",
      "/api/temporary/battle/import",
      "/api/temporary/battle/retirement",
      "/api/temporary/battle/meta",
      "/api/temporary/battle/meta?speciesId=example&revision=1",
    ]) {
      for (const method of ["GET", "POST", "PUT", "DELETE"]) {
        const response = await worker.fetch(
          new Request(`https://example.test${path}`, { method }),
          env,
        );
        assert.equal(response.status, 503);
        assert.equal(response.headers.get("cache-control"), "no-store");
        const body = await response.json();
        assert.equal(body.code, "unavailable");
        assert.equal(body.retryable, false);
        assert.match(body.requestId, /^[a-f0-9-]{36}$/);
      }
    }
    for (const cron of [undefined, "", "*/5 * * * *", "unknown"])
      await assert.rejects(
        worker.scheduled({ cron }, env),
        /temporary_media_unverified/,
      );
    await assert.rejects(
      worker.scheduled(
        { cron: "0 0 * * *" },
        Object.assign(Object.create(env), {
          TEMPORARY_CLEANUP_CRON: "0 0 * * *",
        }),
      ),
      /temporary_media_unverified/,
    );
  }
});

test("deployment sync records battle finish without accessing temporary storage", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  const start = battleResource();
  await f.resources.create("owner", {
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: start.partyId,
    name: "test",
    ...start.versions,
    slots: Array(6).fill(null),
  });
  await f.resources.create("owner", start);
  const lease = await f.resources.lease("owner", start.id);
  const worker = createDeploymentWorker((db, config) =>
    createApi(
      db,
      config,
      { api: { getSession: async () => ({ user: { id: "owner" } }) } },
      () => 1000,
    ),
  );
  const mutationId = crypto.randomUUID();
  const input = {
    schemaVersion: 1,
    resourceId: start.id,
    baseRevision: 0,
    mutationId,
    leaseToken: lease.token,
    payload: finishBattle(start, {
      outcome: "unknown",
      reason: "",
      tags: [],
      memo: "",
      finishedAt: "2026-12-06T01:00:00.000Z",
    }),
  };
  const env = {
    DB: f.db,
    ORIGIN: "https://example.test",
    get TEMPORARY_DB() {
      return assert.fail("deployment sync must not inspect temporary storage");
    },
  };
  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await worker.fetch(
      new Request("https://example.test/api/sync", {
        method: "POST",
        headers: { origin: env.ORIGIN, "content-type": "application/json" },
        body: JSON.stringify(input),
      }),
      env,
    );
    assert.equal(response.status, 200);
    assert.equal((await response.json()).revision, 1);
  }
  assert.equal(
    JSON.parse((await f.resources.read("owner", start.id)).payload).status,
    "finished",
  );
  const record = f.sqlite
    .prepare(
      "SELECT request, retirement_applied FROM resource_mutations WHERE mutation_id=?",
    )
    .get(mutationId);
  assert.equal(JSON.parse(record.request).payload.status, "finished");
  assert.equal(record.retirement_applied, 0);
});

test("deployment preserves long-term APIs, assets and maintenance for backup jobs", async () => {
  const worker = createDeploymentWorker(() => ({
    fetch: async () => new Response("long-term API"),
  }));
  const env = {
    DATABASE_BACKUP_CRON: "0 0 * * *",
    ASSETS: { fetch: async () => new Response("shell") },
  };
  for (const path of ["/api/me", "/api/resources/id", "/api/temporary-other"])
    assert.equal(
      await (
        await worker.fetch(new Request(`https://example.test${path}`), env)
      ).text(),
      "long-term API",
    );
  assert.equal(
    await (
      await worker.fetch(new Request("https://example.test/"), env)
    ).text(),
    "shell",
  );
  await assert.rejects(
    worker.scheduled(
      { cron: "0 0 * * *" },
      { ...env, DATABASE_MAINTENANCE: "true" },
    ),
    /database_maintenance/,
  );
});

test("maintenance rejects API and scheduled storage before authentication or binding access", async () => {
  let apiCalls = 0;
  const worker = createWorker(() => {
    apiCalls++;
    return { fetch: async () => new Response("open") };
  });
  for (const setting of ["true", "", "FALSE", " false", true, false, null, 0]) {
    const env = {
      DATABASE_MAINTENANCE: setting,
      ASSETS: { fetch: async () => new Response("shell") },
      get DB() {
        return assert.fail("maintenance must not access DB");
      },
      get TEMPORARY_DB() {
        return assert.fail("maintenance must not access temporary DB");
      },
      get BACKUP() {
        return assert.fail("maintenance must not access backup bucket");
      },
    };
    for (const path of [
      "/api",
      "/api/me",
      "/api/auth/sign-in/social",
      "/api/resources/r",
    ]) {
      for (const method of ["GET", "POST", "PUT", "DELETE"]) {
        const response = await worker.fetch(
          new Request(`https://example.test${path}`, { method }),
          env,
        );
        assert.equal(response.status, 503);
        assert.equal(response.headers.get("cache-control"), "no-store");
        assert.equal(response.headers.get("retry-after"), "60");
        const error = await response.json();
        assert.equal(error.code, "unavailable");
        assert.equal(error.retryable, true);
        assert.match(error.requestId, /^[a-f0-9-]{36}$/);
      }
    }
    for (const cron of ["0 0 * * *", "*/5 * * * *", undefined])
      await assert.rejects(
        worker.scheduled({ cron, scheduledTime: 1 }, env),
        /database_maintenance/,
      );
    assert.equal(
      await (
        await worker.fetch(new Request("https://example.test/"), env)
      ).text(),
      "shell",
    );
  }
  assert.equal(apiCalls, 0);
  for (const setting of [undefined, "false"]) {
    const response = await worker.fetch(
      new Request("https://example.test/api/me"),
      {
        DATABASE_MAINTENANCE: setting,
      },
    );
    assert.equal(await response.text(), "open");
    await assert.rejects(
      worker.scheduled(
        { cron: "0 0 * * *" },
        {
          DATABASE_MAINTENANCE: setting,
        },
      ),
      /unknown_scheduled_route/,
    );
  }
  assert.equal(apiCalls, 2);
});

test("unreadable maintenance configuration stops API and cron without leaking errors", async () => {
  let apiCalls = 0;
  const worker = createWorker(() => {
    apiCalls++;
    return { fetch: async () => new Response("open") };
  });
  const env = {
    get DATABASE_MAINTENANCE() {
      throw new Error("private binding diagnostic");
    },
    get DB() {
      return assert.fail("DB must not be accessed");
    },
    get DATABASE_BACKUP_CRON() {
      return assert.fail("cron routing must not be accessed");
    },
    ASSETS: { fetch: async () => new Response("shell") },
  };
  // More than the admission limit: stopped requests must never consume slots.
  for (let i = 0; i <= MAX_IN_FLIGHT; i++) {
    const response = await worker.fetch(
      new Request("https://example.test/api/me"),
      env,
    );
    assert.equal(response.status, 503);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.equal(response.headers.get("retry-after"), "60");
    const body = await response.text();
    assert.equal(JSON.parse(body).code, "unavailable");
    assert.equal(body.includes("private binding diagnostic"), false);
  }
  await assert.rejects(worker.scheduled({ cron: "0 0 * * *" }, env), {
    message: "database_maintenance",
  });
  assert.equal(
    await (
      await worker.fetch(new Request("https://example.test/"), env)
    ).text(),
    "shell",
  );
  assert.equal(apiCalls, 0);
  let reads = 0;
  const resumed = await worker.fetch(
    new Request("https://example.test/api/me"),
    {
      get DATABASE_MAINTENANCE() {
        reads++;
        return "false";
      },
    },
  );
  assert.equal(reads, 1);
  assert.equal(apiCalls, 1);
  assert.equal(resumed.status, 200);
  assert.equal(await resumed.text(), "open");
  assert.equal(resumed.headers.get("retry-after"), null);
});

test("maintenance blocks new work without pretending to drain already admitted requests", async () => {
  let release;
  let calls = 0;
  const pending = new Promise((resolve) => {
    release = resolve;
  });
  const worker = createWorker(() => ({
    async fetch() {
      calls++;
      await pending;
      return new Response("finished");
    },
  }));
  const request = new Request("https://example.test/api/me");
  const admitted = worker.fetch(request, {});
  assert.equal(calls, 1);
  try {
    const rejected = await worker.fetch(request, {
      DATABASE_MAINTENANCE: "true",
    });
    assert.equal(rejected.status, 503);
    assert.equal(calls, 1);
  } finally {
    release();
  }
  assert.equal(await (await admitted).text(), "finished");
  assert.equal(
    (await worker.fetch(request, { DATABASE_MAINTENANCE: "false" })).status,
    200,
  );
  assert.equal(calls, 2);
});

test("Worker keeps the complete API namespace out of SPA assets", async () => {
  const worker = createWorker(() => ({
    fetch: async () => Response.json({ code: "not_found" }, { status: 404 }),
  }));
  let assets = 0;
  const env = {
    ASSETS: {
      fetch: async () => {
        assets++;
        return new Response("shell");
      },
    },
  };
  for (const path of ["/api", "/api?offline=1", "/api/", "/api/unknown"]) {
    const response = await worker.fetch(
      new Request(`https://example.test${path}`),
      env,
    );
    assert.equal(response.status, 404);
    assert.equal((await response.json()).code, "not_found");
  }
  assert.equal(assets, 0);
  for (const path of ["/", "/apiary", "/api-docs"]) {
    const response = await worker.fetch(
      new Request(`https://example.test${path}`),
      env,
    );
    assert.equal(await response.text(), "shell");
  }
  assert.equal(assets, 3);
});

test("Worker admission spans per-request Hono instances and recovers after failures", async () => {
  let release;
  let calls = 0;
  let fail = false;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const worker = createWorker(() => {
    calls++;
    if (fail) throw new Error("private configuration");
    return {
      async fetch() {
        await gate;
        return new Response("ok");
      },
    };
  });
  const env = { ASSETS: { fetch: async () => new Response("shell") } };
  const request = () =>
    worker.fetch(new Request("https://example.test/api/me"), env);
  const pending = Array.from({ length: MAX_IN_FLIGHT }, request);
  try {
    const rejected = await request();
    assert.equal(rejected.status, 429);
    assert.equal(rejected.headers.get("retry-after"), "1");
    assert.equal(rejected.headers.get("cache-control"), "no-store");
    const error = await rejected.json();
    assert.equal(error.code, "overloaded");
    assert.equal(error.retryable, true);
    assert.ok(error.requestId);
    assert.equal(calls, MAX_IN_FLIGHT);
    assert.equal(
      (await worker.fetch(new Request("https://example.test/"), env)).status,
      200,
    );
  } finally {
    release();
    await Promise.all(pending);
  }
  fail = true;
  for (let i = 0; i <= MAX_IN_FLIGHT; i++) {
    const response = await request();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).code, "unavailable");
  }
  fail = false;
  assert.equal((await request()).status, 200);
});

test("Worker releases admission capacity when configuration bindings throw", async () => {
  const bindings = [
    "ORIGIN",
    "AUTH_SECRET",
    "DISCORD_CLIENT_ID",
    "DISCORD_CLIENT_SECRET",
    "GOOGLE_CLIENT_ID",
    "GOOGLE_CLIENT_SECRET",
  ];
  for (const binding of bindings) {
    let calls = 0;
    const worker = createWorker(() => {
      calls++;
      return { fetch: async () => new Response("ok") };
    });
    const env = {
      get [binding]() {
        throw new Error("private binding details");
      },
    };
    for (let i = 0; i <= MAX_IN_FLIGHT; i++) {
      const response = await worker.fetch(
        new Request("https://example.test/api/me"),
        env,
      );
      assert.equal(response.status, 503);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const error = await response.json();
      assert.deepEqual(Object.keys(error).sort(), [
        "code",
        "requestId",
        "retryable",
      ]);
      assert.equal(error.code, "unavailable");
      assert.equal(error.retryable, true);
      assert.ok(error.requestId);
    }
    assert.equal(calls, 0);
    assert.equal(
      (await worker.fetch(new Request("https://example.test/api/me"), {}))
        .status,
      200,
    );
    assert.equal(calls, 1);
  }
});

test("API bounds in-flight authorization and releases capacity after success and failure", async () => {
  const f = fixture();
  let release;
  let entered = 0;
  let rejectAuth = false;
  const blocked = new Promise((resolve) => {
    release = resolve;
  });
  const config = { origin: "https://example.test" };
  const app = createApi(f.db, config, {
    api: {
      async getSession() {
        entered++;
        await blocked;
        if (rejectAuth) throw new Error("private adapter details");
        return { user: { id: "owner" } };
      },
    },
  });
  const request = () => app.request(`${config.origin}/api/me`);
  const pending = Array.from({ length: MAX_IN_FLIGHT }, request);
  try {
    assert.equal(entered, MAX_IN_FLIGHT);
    const response = await request();
    assert.equal(response.status, 429);
    assert.equal(response.headers.get("retry-after"), "1");
    assert.equal(response.headers.get("cache-control"), "no-store");
    const body = await response.json();
    assert.equal(body.code, "overloaded");
    assert.equal(body.retryable, true);
    assert.match(body.requestId, /^[a-f0-9-]{36}$/);
    assert.equal(entered, MAX_IN_FLIGHT);
    release();
    assert.ok((await Promise.all(pending)).every((r) => r.status === 200));
    assert.equal((await request()).status, 200);
    rejectAuth = true;
    for (let i = 0; i <= MAX_IN_FLIGHT; i++) {
      const failed = await request();
      assert.equal(failed.status, 503);
      assert.equal((await failed.json()).code, "unavailable");
    }
    rejectAuth = false;
    assert.equal((await request()).status, 200);
  } finally {
    release();
    await Promise.allSettled(pending);
    f.sqlite.close();
  }
});

test("editor retries a failed local commit through product Hono and unexpired SQL lease", async () => {
  const f = fixture();
  let session;
  try {
    await f.resources.create("owner", build);
    const app = createApi(
      f.db,
      { origin: "https://example.test" },
      { api: { getSession: async () => ({ user: { id: "owner" } }) } },
      () => 1000,
    );
    let failCommit = true;
    const store = {
      items: [],
      entries: async () => store.items,
      enqueue: async (mutation) => {
        if (failCommit) throw new Error("quota exceeded");
        store.items.push({
          ...mutation,
          status: "pending",
          attempts: 0,
          nextAttemptAt: 0,
        });
      },
      settle: async (_entry, outcome) => {
        assert.equal(outcome.status, "synced");
        store.items = [];
      },
      close() {},
    };
    session = new SyncSession({
      temporaryPending: async () => 0,
      open: async () => store,
      request: (url, options) =>
        app.request(`https://example.test${url}`, {
          ...options,
          headers: { ...options.headers, origin: "https://example.test" },
        }),
    });
    await session.tick();
    const draft = await session.loadBuild(build.id);
    await assert.rejects(
      session.saveBuild(draft, { ...build, level: 51 }),
      /quota exceeded/,
    );
    assert.equal((await f.resources.read("owner", build.id)).revision, 0);
    // Time has not advanced: a fresh null-token acquisition really is denied.
    await assert.rejects(f.resources.lease("owner", build.id), { status: 409 });
    failCommit = false;
    await session.saveBuild(draft, { ...build, level: 51 });
    const row = await f.resources.read("owner", build.id);
    assert.equal(row.revision, 1);
    assert.equal(JSON.parse(row.payload).level, 51);
    assert.equal(store.items.length, 0);
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM resource_mutations").get().n,
      1,
    );
  } finally {
    session?.hide();
    f.sqlite.close();
  }
});

test("operator bootstrap requires verified pending user and cannot recover or replace an admin", async () => {
  const f = fixture();
  try {
    await assert.rejects(
      inviteInitialAdmin(f.db, "first@example.test", 1000, 1000),
    );
    await assert.rejects(inviteInitialAdmin(f.db, "invalid", 1001, 1000));
    await inviteInitialAdmin(f.db, "FIRST@example.test", 1001, 1000);
    await assert.rejects(
      inviteInitialAdmin(f.db, "first@example.test", 2000, 1000),
    );
    assert.equal(
      f.sqlite.prepare("SELECT expires_at FROM invitations").get().expires_at,
      1001,
    );
    await assert.rejects(approveInitialAdmin(f.db, "missing"));
    await assert.rejects(approveInitialAdmin(f.db, "owner"));
    f.sqlite.prepare("UPDATE resource_access SET status='pending'").run();
    f.sqlite.prepare("UPDATE user SET emailVerified=0 WHERE id='owner'").run();
    await assert.rejects(approveInitialAdmin(f.db, "owner"));
    f.sqlite.prepare("UPDATE user SET emailVerified=1 WHERE id='owner'").run();
    const attempts = await Promise.allSettled([
      approveInitialAdmin(f.db, "owner"),
      approveInitialAdmin(f.db, "other"),
    ]);
    assert.equal(attempts.filter((r) => r.status === "fulfilled").length, 1);
    assert.equal(
      f.sqlite
        .prepare("SELECT count(*) AS n FROM resource_access WHERE role='admin'")
        .get().n,
      1,
    );
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE role='admin'",
      )
      .run();
    await assert.rejects(approveInitialAdmin(f.db, "other"));
    await assert.rejects(
      inviteInitialAdmin(f.db, "another@example.test", 2000, 1000),
    );
  } finally {
    f.sqlite.close();
  }
});

test("private master delivery authenticates, rechecks suspension and hides corrupt objects", async () => {
  const f = fixture();
  try {
    const objects = new Map();
    const bucket = {
      async get(key) {
        const bytes = objects.get(key);
        return bytes
          ? {
              size: bytes.length,
              etag: key,
              arrayBuffer: async () => bytes.slice().buffer,
            }
          : null;
      },
      async put(key, value) {
        objects.set(
          key,
          typeof value === "string"
            ? new TextEncoder().encode(value)
            : value.slice(),
        );
        return { etag: key };
      },
    };
    const auth = {
      api: {
        getSession: async ({ headers }) =>
          headers.get("cookie") ? { user: { id: "owner" } } : null,
      },
    };
    const app = createApi(f.db, { origin: "https://example.test" }, auth);
    const request = (cookie = "owner") =>
      app.request(
        "https://example.test/api/master",
        { headers: { cookie } },
        { DATA: bucket },
      );
    assert.equal((await request("")).status, 401);
    assert.equal((await request()).status, 503);
    assert.equal(
      (
        await app.request("https://example.test/api/master", {
          headers: { cookie: "owner" },
        })
      ).status,
      503,
    );
    const store = new Snapshots(bucket, validateSyntheticMaster);
    const bytes = new TextEncoder().encode('{"species":["synthetic-fixture"]}');
    const info = {
      schemaVersion: 1,
      kind: "master",
      source: "synthetic",
      version: "v1",
      hash: await sha256(bytes),
      bytes: bytes.length,
    };
    await store.promote(info, bytes);
    const response = await request();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("cache-control"), "no-store");
    assert.deepEqual((await response.json()).data, {
      species: ["synthetic-fixture"],
    });
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    assert.equal((await request()).status, 403);
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
    objects.set(
      `master/objects/${info.hash}.json`,
      new TextEncoder().encode("{}"),
    );
    const corrupt = await request();
    assert.equal(corrupt.status, 503);
    assert.equal((await corrupt.json()).code, "unavailable");
    assert.equal(
      (
        await app.request(
          "https://example.test/api/master/objects/private",
          { headers: { cookie: "owner" } },
          { DATA: bucket },
        )
      ).status,
      404,
    );
  } finally {
    f.sqlite.close();
  }
});

test("product DB sessions verify signed cookies, recheck suspension and reject revoked tokens", async () => {
  const f = fixture();
  try {
    const config = {
      origin: "https://example.test",
      secret: "fixture-only-secret-at-least-32-characters",
      discord: { clientId: "fixture", clientSecret: "fixture" },
      google: { clientId: "fixture", clientSecret: "fixture" },
    };
    // Native SQLite exercises real product session logic without sockets or
    // enabling a password endpoint. Real provider OAuth remains a separate check.
    const auth = betterAuth({
      ...productAuthOptions(f.db, config),
      database: f.sqlite,
    });
    const context = await auth.$context;
    const session = await context.internalAdapter.createSession("owner");
    const otherSession = await context.internalAdapter.createSession("other");
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(config.secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["sign"],
    );
    const sign = async (token) => {
      const signature = await crypto.subtle.sign(
        "HMAC",
        key,
        new TextEncoder().encode(token),
      );
      return encodeURIComponent(
        `${token}.${Buffer.from(signature).toString("base64")}`,
      );
    };
    const name = context.authCookies.sessionToken.name;
    const cookie = `${name}=${await sign(session.token)}`;
    const otherCookie = `${name}=${await sign(otherSession.token)}`;
    await f.resources.create("owner", build);
    const app = createApi(f.db, config, auth);
    const request = (path, value, headers = {}) =>
      app.request(`${config.origin}/api${path}`, {
        headers: { cookie: value, ...headers },
      });
    const expectStatus = async (path, value, status, headers) => {
      const response = await request(path, value, headers);
      assert.equal(response.status, status);
      assert.equal(response.headers.get("cache-control"), "no-store");
      if (status !== 200) {
        const body = await response.json();
        assert.deepEqual(Object.keys(body).sort(), [
          "code",
          "requestId",
          "retryable",
        ]);
        assert.equal(
          body.code,
          status === 401
            ? "unauthenticated"
            : status === 403
              ? "forbidden"
              : "not_found",
        );
        assert.equal(body.retryable, false);
        assert.match(body.requestId, /^[a-f0-9-]{36}$/);
      }
    };
    await expectStatus("/me", cookie, 200);
    await expectStatus("/me", `${name}=invalid`, 401);
    await expectStatus(`/resources/${build.id}`, cookie, 200);
    await expectStatus(`/resources/${build.id}`, otherCookie, 404);
    await expectStatus("/resources", cookie, 403, {
      "X-Expected-Owner": "other",
    });
    const restoreRequest = (value) =>
      app.request(`${config.origin}/api/resources/${build.id}/restore`, {
        method: "POST",
        headers: { cookie: value, origin: config.origin },
        body: "{}",
      });
    const expectRestoreDenied = async (value) => {
      const response = await restoreRequest(value);
      assert.equal(response.status, 403);
      assert.equal(response.headers.get("cache-control"), "no-store");
      const body = await response.json();
      assert.deepEqual(Object.keys(body).sort(), [
        "code",
        "requestId",
        "retryable",
      ]);
      assert.equal(body.code, "forbidden");
      assert.equal(body.retryable, false);
      assert.match(body.requestId, /^[a-f0-9-]{36}$/);
    };
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='pending' WHERE user_id='owner'",
      )
      .run();
    await expectStatus("/me", cookie, 403);
    await expectStatus("/resources/trash", cookie, 403);
    await expectStatus(`/resources/${build.id}`, cookie, 403);
    await expectRestoreDenied(cookie);
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    await expectStatus("/me", cookie, 403);
    await expectStatus("/resources/trash", cookie, 403);
    await expectStatus(`/resources/${build.id}`, cookie, 403);
    await expectRestoreDenied(cookie);
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
    await expectStatus("/me", cookie, 200);
    f.sqlite.prepare("DELETE FROM session WHERE token=?").run(session.token);
    await expectStatus("/me", cookie, 401);
    await expectStatus(`/resources/${build.id}`, cookie, 401);
    const expiredSession = await context.internalAdapter.createSession("owner");
    f.sqlite
      .prepare('UPDATE session SET "expiresAt"=0 WHERE token=?')
      .run(expiredSession.token);
    const expiredCookie = `${name}=${await sign(expiredSession.token)}`;
    await expectStatus("/me", expiredCookie, 401);
    await expectStatus(`/resources/${build.id}`, expiredCookie, 401);
  } finally {
    f.sqlite.close();
  }
});

const build = JSON.parse(
  readFileSync(
    new URL("../../tests/fixtures/domain/build-v1.json", import.meta.url),
  ),
);
function fixture() {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec("PRAGMA foreign_keys=ON");
  for (const name of [
    "0000_auth.sql",
    "0001_resources.sql",
    "0002_battle_retirement.sql",
  ]) {
    const sql = readFileSync(
      new URL(`../../packages/database/migrations/${name}`, import.meta.url),
      "utf8",
    );
    // Exercise the same statement-at-a-time submission used by the D1 check.
    for (const statement of sql.split(";"))
      if (statement.trim()) sqlite.prepare(statement).run();
  }
  for (const id of ["owner", "other"]) {
    sqlite
      .prepare(
        "INSERT INTO user(id,name,email,emailVerified,createdAt,updatedAt) VALUES (?,?,?,1,0,0)",
      )
      .run(id, id, `${id}@example.test`);
    sqlite
      .prepare("INSERT INTO resource_access VALUES (?,'approved','member')")
      .run(id);
  }
  const db = {
    prepare(sql) {
      return {
        bind(...args) {
          const statement = sqlite.prepare(sql);
          return {
            first: async () => statement.get(...args) ?? null,
            all: async () => ({
              success: true,
              results: statement.all(...args),
            }),
            run: async () => ({ success: true, ...statement.run(...args) }),
          };
        },
      };
    },
    async batch(statements) {
      sqlite.exec("BEGIN");
      try {
        const result = [];
        for (const statement of statements) {
          const meta = await statement.run();
          result.push({ success: true, results: [], meta });
        }
        sqlite.exec("COMMIT");
        return result;
      } catch (error) {
        sqlite.exec("ROLLBACK");
        throw error;
      }
    },
  };
  let now = 1000;
  const resources = new Resources(db, () => now);
  return {
    sqlite,
    db,
    resources,
    time: (n) => {
      now = n;
    },
  };
}

test("battle resources validate owned start copies, immutable snapshots, terminal results and source-independent restore", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: null,
  };
  const party = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "対戦用",
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
    slots: [build.id, null, null, null, null, null],
  };
  await f.resources.create("owner", individual);
  await f.resources.create("owner", party);
  const battle = prepareBattle(
    party,
    [individual],
    {
      rulesetId: party.rulesetId,
      dataVersion: party.dataVersion,
      engineVersion: party.engineVersion,
    },
    () => ({ status: "legal", issues: [] }),
    {
      id: crypto.randomUUID(),
      startedAt: "2026-12-06T00:00:00.000Z",
      nextPokemonId: () => crypto.randomUUID(),
    },
  );
  await assert.rejects(f.resources.create("other", battle), { status: 404 });
  await assert.rejects(
    f.resources.create("owner", { ...battle, partyRevision: 1 }),
    { code: "battle_source_conflict" },
  );
  const forged = structuredClone(battle);
  forged.own[0].startBuild.level = 51;
  await assert.rejects(f.resources.create("owner", forged), {
    code: "battle_source_conflict",
  });
  await f.resources.create("owner", battle);
  const concurrent = { ...battle, id: crypto.randomUUID() };
  await f.resources.create("owner", concurrent);
  const concurrentLease = await f.resources.lease("owner", concurrent.id);
  const originalRead = f.resources.read.bind(f.resources);
  let finishDuringRead = true;
  f.resources.read = async (...args) => {
    const row = await originalRead(...args);
    if (args[1] === concurrent.id && finishDuringRead) {
      finishDuringRead = false;
      await f.resources.mutate("owner", {
        schemaVersion: 1,
        resourceId: concurrent.id,
        baseRevision: 0,
        mutationId: crypto.randomUUID(),
        leaseToken: concurrentLease.token,
        payload: finishBattle(concurrent, {
          outcome: "unknown",
          reason: "",
          tags: [],
          memo: "",
          finishedAt: "2026-12-06T01:00:00.000Z",
        }),
      });
    }
    return row;
  };
  await assert.rejects(
    f.resources.mutate("owner", {
      schemaVersion: 1,
      resourceId: concurrent.id,
      baseRevision: 1,
      mutationId: crypto.randomUUID(),
      leaseToken: concurrentLease.token,
      payload: { ...concurrent, revision: 1, status: "active" },
    }),
    { code: "revision_or_lease_conflict" },
  );
  f.resources.read = originalRead;
  assert.equal(
    JSON.parse((await originalRead("owner", concurrent.id)).payload).status,
    "finished",
  );
  assert.deepEqual(
    (await f.resources.list("owner", "battle")).items.find(
      (row) => row.resourceId === battle.id,
    ).payload,
    battle,
  );
  assert.equal((await f.resources.list("other", "battle")).items.length, 0);
  const lease = await f.resources.lease("owner", battle.id);
  const request = (payload, baseRevision = payload.revision) => ({
    schemaVersion: 1,
    resourceId: battle.id,
    baseRevision,
    mutationId: crypto.randomUUID(),
    leaseToken: lease.token,
    payload,
  });
  await assert.rejects(f.resources.mutate("owner", request(forged)), {
    code: "battle_start_immutable",
  });
  const selected = setSelection(battle, "own", battle.own[0].id, {
    status: "selected",
    order: 1,
  });
  const edit = request(selected);
  assert.equal((await f.resources.mutate("owner", edit)).revision, 1);
  assert.equal((await f.resources.mutate("owner", edit)).revision, 1);
  const finished = finishBattle(
    { ...selected, revision: 1 },
    {
      outcome: "win",
      reason: "降参",
      tags: ["確認"],
      memo: "記録",
      finishedAt: "2026-12-06T01:00:00.000Z",
    },
  );
  const end = request(finished);
  assert.equal((await f.resources.mutate("owner", end)).revision, 2);
  assert.equal((await f.resources.mutate("owner", end)).revision, 2);
  const records = f.sqlite
    .prepare("SELECT request FROM resource_mutations WHERE resource_id=?")
    .all(battle.id);
  assert.equal(records.length, 2);
  for (const row of records) {
    const saved = JSON.parse(row.request);
    assert.match(saved.requestHash, /^[a-f0-9]{64}$/);
    assert.deepEqual(Object.keys(saved.payload).sort(), ["kind", "status"]);
    assert.equal(saved.payload.latest, undefined);
  }
  await assert.rejects(
    f.resources.mutate("owner", { ...edit, payload: battle }),
    { code: "mutation_reused" },
  );
  await assert.rejects(
    f.resources.mutate("owner", request({ ...battle, revision: 2 })),
    { code: "battle_finished" },
  );
  const lifecycle = (baseRevision, leaseToken) => ({
    baseRevision,
    leaseToken,
    mutationId: crypto.randomUUID(),
  });
  await f.resources.lifecycle(
    "owner",
    battle.id,
    "trash",
    lifecycle(2, lease.token),
  );
  const sourceLease = await f.resources.lease("owner", party.id);
  await f.resources.mutate("owner", {
    schemaVersion: 1,
    resourceId: party.id,
    baseRevision: 0,
    mutationId: crypto.randomUUID(),
    leaseToken: sourceLease.token,
    payload: { ...party, name: "準備後の更新" },
  });
  const recovered = { ...battle, id: crypto.randomUUID() };
  await f.resources.create("owner", recovered);
  assert.deepEqual(
    JSON.parse((await f.resources.read("owner", recovered.id)).payload),
    recovered,
  );
  await assert.rejects(
    f.resources.create("other", { ...recovered, id: crypto.randomUUID() }),
    { status: 404 },
  );
  await f.resources.lifecycle(
    "owner",
    party.id,
    "trash",
    lifecycle(1, sourceLease.token),
  );
  await f.resources.lifecycle(
    "owner",
    battle.id,
    "restore",
    lifecycle(3, lease.token),
  );
  const restored = JSON.parse(
    (await f.resources.read("owner", battle.id)).payload,
  );
  assert.equal(restored.result.memo, "記録");
  assert.equal(restored.latest, null);
  assert.deepEqual(restored.own, finished.own);

  // Separate physical database: restoring a long-term battle must not restore
  // its expired observations or extend their authoritative deadline.
  const temporaryFixture = fixture();
  t.after(() => temporaryFixture.sqlite.close());
  for (const name of ["0000_temporary.sql", "0001_mutations.sql"])
    temporaryFixture.sqlite.exec(
      readFileSync(
        new URL(
          `../../packages/database/temporary-migrations/${name}`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
  let now = 1000;
  assert.equal(TEMPORARY_MS, 7 * 86400000);
  const temporary = new TemporaryBattles(temporaryFixture.db, () => now);
  await temporary.writeEnvelope("owner", battle.id, {
    schemaVersion: 1,
    revision: 0,
    pokemonId: battle.own[0].id,
    moves: [],
    abilityId: null,
    itemId: null,
  });
  now = 2000;
  assert.deepEqual(await temporary.finish("owner", battle.id, 0), {
    id: battle.id,
    revision: 1,
  });
  const snapshot = await temporary.readEnvelope("owner", battle.id);
  assert.equal(snapshot.finishedAt, now);
  const deadline = now + TEMPORARY_MS;
  now = deadline - 1;
  assert.notEqual(await temporary.readEnvelope("owner", battle.id), null);
  assert.equal(await temporary.readEnvelope("other", battle.id), null);
  now = deadline;
  assert.equal(await temporary.readEnvelope("owner", battle.id), null);
  await assert.rejects(temporary.restoreEnvelope("owner", snapshot));
  assert.equal(await temporary.finish("owner", battle.id, 1), null);
  const metadata = {
    id: battle.id,
    ownerId: "owner",
    revision: 1,
    lastAcceptedEditAt: 1000,
    finishedAt: 2000,
    deletedAt: null,
  };
  assert.equal(await temporary.expire(metadata, null, deadline), true);
  assert.equal(await temporary.expire(metadata, null, deadline), false);
  assert.equal(
    temporaryFixture.sqlite
      .prepare("SELECT payload FROM temporary_battles WHERE id=?")
      .get(battle.id).payload,
    null,
  );
  // Trash and restore only the synthetic test resource, after the temporary
  // payload has been physically erased.
  f.time(deadline);
  const restoreLease = await f.resources.lease("owner", battle.id);
  await f.resources.lifecycle(
    "owner",
    battle.id,
    "trash",
    lifecycle(4, restoreLease.token),
  );
  await f.resources.lifecycle(
    "owner",
    battle.id,
    "restore",
    lifecycle(5, restoreLease.token),
  );
  const afterExpiry = JSON.parse(
    (await f.resources.read("owner", battle.id)).payload,
  );
  assert.deepEqual(afterExpiry.own, finished.own);
  assert.deepEqual(afterExpiry.opponent, finished.opponent);
  assert.deepEqual(afterExpiry.result, finished.result);
  assert.equal(afterExpiry.latest, null);
  await assert.rejects(temporary.restoreEnvelope("owner", snapshot));
  assert.equal(await temporary.readEnvelope("owner", battle.id), null);
});

test("battle creation atomically rejects a source edited after preflight", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: null,
  };
  const party = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
    slots: [build.id, null, null, null, null, null],
  };
  await f.resources.create("owner", individual);
  await f.resources.create("owner", party);
  const battle = prepareBattle(
    party,
    [individual],
    { rulesetId: "test", dataVersion: "test", engineVersion: "m02-v2" },
    () => ({ status: "legal", issues: [] }),
    {
      id: crypto.randomUUID(),
      startedAt: "2026-12-06T00:00:00.000Z",
      nextPokemonId: () => crypto.randomUUID(),
    },
  );
  const read = f.resources.read.bind(f.resources);
  f.resources.read = async (...args) => {
    const row = await read(...args);
    if (row.id === individual.id)
      f.sqlite
        .prepare("UPDATE resources SET revision=1 WHERE id=?")
        .run(individual.id);
    return row;
  };
  await assert.rejects(f.resources.create("owner", battle), { status: 409 });
  assert.equal(
    f.sqlite.prepare("SELECT id FROM resources WHERE id=?").get(battle.id),
    undefined,
  );
});
const mutation = (token, overrides = {}) => ({
  schemaVersion: 1,
  resourceId: build.id,
  baseRevision: 0,
  mutationId: crypto.randomUUID(),
  leaseToken: token,
  payload: build,
  ...overrides,
});

test("collection resources enforce references, kinds, nested revisions and isolated listing", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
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
  await assert.rejects(f.resources.create("owner", individual), {
    status: 409,
  });
  await f.resources.create("other", box);
  await assert.rejects(f.resources.create("owner", individual), {
    status: 409,
  });
  const ownedBox = { ...box, id: crypto.randomUUID() };
  await f.resources.create("owner", ownedBox);
  individual.boxId = ownedBox.id;
  await f.resources.create("owner", individual);
  const lease = await f.resources.lease("owner", individual.id);
  const edit = mutation(lease.token, {
    payload: { ...individual, memo: "編集" },
  });
  await f.resources.mutate("owner", edit);
  assert.deepEqual(await f.resources.mutate("owner", edit), {
    resourceId: individual.id,
    revision: 1,
  });
  const saved = JSON.parse(
    (await f.resources.read("owner", individual.id)).payload,
  );
  assert.equal(saved.build.revision, 1);
  assert.equal(saved.memo, "編集");
  await assert.rejects(
    f.resources.mutate(
      "owner",
      mutation(lease.token, {
        baseRevision: 1,
        payload: { ...build, revision: 1 },
      }),
    ),
    { code: "resource_type_mismatch" },
  );
  const party = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "party",
    name: "構築",
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
    slots: [individual.id, null, null, null, null, null],
  };
  await assert.rejects(f.resources.create("other", party), { status: 409 });
  await f.resources.create("owner", party);
  const listed = await f.resources.list("owner", "individual");
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].payload.memo, "編集");
  assert.equal(listed.nextCursor, null);
  assert.equal((await f.resources.list("other", "individual")).items.length, 0);
  await assert.rejects(f.resources.list("owner", "invalid"), TypeError);
});

test("trash rejects a future base revision even when an edit commits after its payload read", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  await f.resources.create("owner", build);
  const lease = await f.resources.lease("owner", build.id);
  const read = f.resources.read.bind(f.resources);
  let edited = false;
  f.resources.read = async (...args) => {
    const row = await read(...args);
    if (!edited) {
      edited = true;
      await f.resources.mutate("owner", {
        ...mutation(lease.token),
        payload: { ...build, level: 51 },
      });
    }
    return row;
  };
  await assert.rejects(
    f.resources.lifecycle("owner", build.id, "trash", {
      baseRevision: 1,
      mutationId: crypto.randomUUID(),
      leaseToken: lease.token,
    }),
    { status: 409 },
  );
  const saved = await read("owner", build.id);
  assert.equal(saved.revision, 1);
  assert.equal(JSON.parse(saved.payload).level, 51);
});

test("trash blocks incoming references; restore uses a lease, exact 30-day boundary and stable replay", async (t) => {
  assert.equal(TRASH_MS, 30 * 86400000);
  const f = fixture();
  t.after(() => f.sqlite.close());
  const box = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "box",
  };
  const individual = {
    schemaVersion: 1,
    revision: 0,
    id: build.id,
    kind: "individual",
    build,
    memo: "",
    boxId: box.id,
  };
  await f.resources.create("owner", box);
  await f.resources.create("owner", individual);
  const boxLease = await f.resources.lease("owner", box.id);
  const input = (token, baseRevision = 0) => ({
    mutationId: crypto.randomUUID(),
    baseRevision,
    leaseToken: token,
  });
  await assert.rejects(
    f.resources.lifecycle("owner", box.id, "trash", input(boxLease.token)),
    { status: 409 },
  );
  const party = {
    ...box,
    id: crypto.randomUUID(),
    kind: "party",
    rulesetId: "r",
    dataVersion: "v",
    engineVersion: "e",
    slots: [individual.id, null, null, null, null, null],
  };
  await f.resources.create("owner", party);
  const individualLease = await f.resources.lease("owner", individual.id);
  await assert.rejects(
    f.resources.lifecycle(
      "owner",
      individual.id,
      "trash",
      input(individualLease.token),
    ),
    { status: 409 },
  );
  const partyLease = await f.resources.lease("owner", party.id);
  await f.resources.lifecycle(
    "owner",
    party.id,
    "trash",
    input(partyLease.token),
  );
  const trash = input(individualLease.token);
  const result = await f.resources.lifecycle(
    "owner",
    individual.id,
    "trash",
    trash,
  );
  assert.equal(result.revision, 1);
  assert.deepEqual(
    await f.resources.lifecycle("owner", individual.id, "trash", trash),
    result,
  );
  await assert.rejects(f.resources.read("owner", individual.id), {
    status: 410,
  });
  assert.equal((await f.resources.list("owner", "individual")).items.length, 0);
  await f.resources.lifecycle("owner", box.id, "trash", input(boxLease.token));
  await assert.rejects(
    f.resources.lifecycle(
      "owner",
      individual.id,
      "restore",
      input(individualLease.token, 1),
    ),
    { status: 409 },
  );
  await f.resources.lifecycle(
    "owner",
    box.id,
    "restore",
    input(boxLease.token, 1),
  );
  f.time(1000 + TRASH_MS - 1);
  const restoreLease = await f.resources.lease("owner", individual.id);
  const restore = input(restoreLease.token, 1);
  assert.equal(
    (await f.resources.lifecycle("owner", individual.id, "restore", restore))
      .revision,
    2,
  );
  assert.deepEqual(
    await f.resources.lifecycle("owner", individual.id, "restore", restore),
    { resourceId: individual.id, revision: 2 },
  );
  await f.resources.lifecycle(
    "owner",
    individual.id,
    "trash",
    input(restoreLease.token, 2),
  );
  const deadline = 1000 + TRASH_MS - 1 + TRASH_MS;
  f.time(deadline - LEASE_MS + 1);
  const boundaryLease = await f.resources.lease("owner", individual.id);
  f.time(deadline);
  await assert.rejects(f.resources.lease("owner", individual.id), {
    status: 410,
  });
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT expires_at>? AS live FROM resource_leases WHERE resource_id=? AND token=?",
      )
      .get(deadline, individual.id, boundaryLease.token).live,
    1,
  );
  await assert.rejects(
    f.resources.lifecycle(
      "owner",
      individual.id,
      "restore",
      input(boundaryLease.token, 3),
    ),
    { status: 410 },
  );
  const access = f.sqlite
    .prepare("SELECT user_id,status,role FROM resource_access ORDER BY user_id")
    .all();
  await assert.rejects(
    f.resources.lifecycle(
      "other",
      individual.id,
      "restore",
      input(boundaryLease.token, 3),
    ),
    { status: 404 },
  );
  assert.deepEqual(
    f.sqlite
      .prepare(
        "SELECT user_id,status,role FROM resource_access ORDER BY user_id",
      )
      .all(),
    access,
  );
});

test("resource pagination binds cursors to both owner and filter", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  for (let n = 0; n < 51; n++)
    await f.resources.create("owner", {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: `box ${n}`,
    });
  const first = await f.resources.list("owner", "box");
  assert.equal(first.items.length, 50);
  assert.match(first.nextCursor, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  const encodedPayload = first.nextCursor.split(".")[1];
  const payload = JSON.parse(
    Buffer.from(encodedPayload, "base64url").toString("utf8"),
  );
  assert.deepEqual(payload, {
    after: first.items[49].resourceId,
    kind: "box",
  });
  assert.equal(Object.hasOwn(payload, "owner"), false);
  const last = await f.resources.list("owner", "box", first.nextCursor);
  assert.equal(last.items.length, 1);
  assert.equal(last.nextCursor, null);
  assert.equal(
    new Set([...first.items, ...last.items].map((r) => r.resourceId)).size,
    51,
  );
  await assert.rejects(
    f.resources.list("other", "box", first.nextCursor),
    TypeError,
  );
  await assert.rejects(
    f.resources.list("owner", "party", first.nextCursor),
    TypeError,
  );
  const tampered = first.nextCursor.split(".");
  tampered[2] = `${tampered[2][0] === "A" ? "B" : "A"}${tampered[2].slice(1)}`;
  await assert.rejects(f.resources.list("owner", "box", tampered.join(".")), {
    name: "TypeError",
    message: "invalid cursor",
  });
  const alphabet =
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const nonCanonical = first.nextCursor.split(".");
  const signatureIndex = alphabet.indexOf(nonCanonical[2].at(-1));
  nonCanonical[2] = `${nonCanonical[2].slice(0, -1)}${alphabet[signatureIndex + 1]}`;
  await assert.rejects(
    f.resources.list("owner", "box", nonCanonical.join(".")),
    { name: "TypeError", message: "invalid cursor" },
  );
  const legacyCursor = Buffer.from(
    JSON.stringify({
      owner: "owner",
      kind: "box",
      after: first.items[49].resourceId,
    }),
  ).toString("base64");
  await assert.rejects(f.resources.list("owner", "box", legacyCursor), {
    name: "TypeError",
    message: "invalid cursor",
  });
});

test("resource cursors are signed with the configured API secret", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  for (let n = 0; n < 51; n++)
    await f.resources.create("owner", {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: `box ${n}`,
    });
  const auth = {
    api: {
      getSession: async () => ({ user: { id: "owner" } }),
    },
  };
  const origin = "https://example.test";
  const app = (secret) => createApi(f.db, { origin, secret }, auth);
  const logs = [];
  for (const method of ["log", "info", "warn", "error", "debug"])
    t.mock.method(console, method, (...args) => logs.push(args));
  const first = await app("a".repeat(32)).request(
    `${origin}/api/resources?kind=box`,
  );
  assert.equal(first.status, 200);
  const cursor = (await first.json()).nextCursor;
  assert.ok(cursor);
  const rejected = await app("b".repeat(32)).request(
    `${origin}/api/resources?kind=box&cursor=${encodeURIComponent(cursor)}`,
  );
  assert.equal(rejected.status, 400);
  const accepted = await app("a".repeat(32)).request(
    `${origin}/api/resources?kind=box&cursor=${encodeURIComponent(cursor)}`,
  );
  assert.equal(accepted.status, 200);
  assert.equal((await accepted.json()).items.length, 1);
  f.sqlite
    .prepare("UPDATE resources SET deleted_at=? WHERE owner_id='owner'")
    .run(Date.now());
  const api = app("a".repeat(32));
  const trash = `${origin}/api/resources/trash?kind=box`;
  const next = (await (await api.request(trash)).json()).nextCursor;
  assert.ok(next);
  assert.equal(
    (await api.request(`${trash}&cursor=${encodeURIComponent(next)}`)).status,
    200,
  );
  const legacy = Buffer.from(
    JSON.stringify({ owner: "owner", kind: "box" }),
  ).toString("base64");
  for (const url of [trash, `${origin}/api/resources?kind=box`])
    assert.equal(
      (await api.request(`${url}&cursor=${encodeURIComponent(legacy)}`)).status,
      400,
    );
  for (const value of ["owner", legacy, cursor, next])
    assert.equal(JSON.stringify(logs).includes(value), false);
});

test("事前確認後に利用停止された場合はゴミ箱一覧の取得を403で拒否する", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  await f.resources.create("owner", {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "試験",
  });
  f.sqlite.exec("UPDATE resources SET deleted_at=1000 WHERE owner_id='owner'");
  const approved = f.resources.approved.bind(f.resources);
  f.resources.approved = async (owner) => {
    await approved(owner);
    f.sqlite.exec(
      "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
    );
  };
  await assert.rejects(f.resources.list("owner", "box", null, true), {
    status: 403,
  });
});

test("事前確認後に利用停止された場合は通常一覧の続きページ取得も403で拒否する", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  for (let n = 0; n < 51; n++)
    await f.resources.create("owner", {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: `page ${n}`,
    });
  const first = await f.resources.list("owner", "box");
  assert.equal(first.items.length, 50);
  assert.ok(first.nextCursor);
  const approved = f.resources.approved.bind(f.resources);
  f.resources.approved = async (owner) => {
    await approved(owner);
    f.sqlite.exec(
      "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
    );
  };
  await assert.rejects(f.resources.list("owner", "box", first.nextCursor), {
    status: 403,
  });
});

test("trash listing is owner only, approved only and keeps active and trash cursors separate", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  for (let n = 0; n < 51; n++)
    await f.resources.create("owner", {
      schemaVersion: 1,
      revision: 0,
      id: crypto.randomUUID(),
      kind: "box",
      name: `trash ${n}`,
    });
  const active = await f.resources.list("owner", "box");
  assert.equal(active.items.length, 50);
  assert.ok(active.nextCursor);
  f.sqlite
    .prepare("UPDATE resources SET deleted_at=1000 WHERE owner_id='owner'")
    .run();
  assert.equal((await f.resources.list("owner", "box")).items.length, 0);
  const trash = await f.resources.list("owner", "box", null, true);
  assert.equal(trash.items.length, 50);
  assert.ok(trash.nextCursor);
  const trashPayload = JSON.parse(
    Buffer.from(trash.nextCursor.split(".")[1], "base64url").toString("utf8"),
  );
  assert.deepEqual(trashPayload, {
    after: trash.items[49].resourceId,
    kind: "box",
    trash: true,
  });
  assert.equal(Object.hasOwn(trashPayload, "owner"), false);
  const last = await f.resources.list("owner", "box", trash.nextCursor, true);
  assert.equal(last.items.length, 1);
  assert.equal(last.nextCursor, null);
  assert.equal(
    new Set([...trash.items, ...last.items].map((item) => item.resourceId))
      .size,
    51,
  );
  assert.equal(
    (await f.resources.list("other", "box", null, true)).items.length,
    0,
  );
  await assert.rejects(
    f.resources.list("other", "box", trash.nextCursor, true),
    TypeError,
  );
  await assert.rejects(
    f.resources.list("owner", "box", active.nextCursor, true),
    TypeError,
  );
  await assert.rejects(
    f.resources.list("owner", "party", trash.nextCursor, true),
    TypeError,
  );
  await assert.rejects(
    f.resources.list("owner", "box", trash.nextCursor),
    TypeError,
  );
  const id = trash.items[0].resourceId;
  const lease = await f.resources.lease("owner", id);
  const restore = (mutationId) => ({
    baseRevision: 0,
    mutationId: mutationId ?? crypto.randomUUID(),
    leaseToken: lease.token,
  });
  await assert.rejects(
    f.resources.lifecycle("other", id, "restore", restore()),
    { status: 404 },
  );
  f.sqlite
    .prepare(
      "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
    )
    .run();
  await assert.rejects(f.resources.list("owner", null, null, true), {
    status: 403,
  });
  await assert.rejects(
    f.resources.lifecycle("owner", id, "restore", restore()),
    { status: 403 },
  );
  f.sqlite
    .prepare(
      "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
    )
    .run();
  await f.resources.lifecycle("owner", id, "restore", restore());
  assert.equal(
    (await f.resources.list("owner", null, null, true)).items.some(
      (item) => item.resourceId === id,
    ),
    false,
  );
});

test("history searches all approved battle pages or rejects the entire read", async (context) => {
  const { sqlite, db } = fixture();
  context.after(() => sqlite.close());
  let authenticated = "owner";
  const origin = "https://example.test";
  const api = { getSession: async () => ({ user: { id: authenticated } }) };
  const app = createApi(db, { origin }, { api });
  const session = new SyncSession({
    temporaryPending: async () => 0,
    openTemporaryMaintenance: async () => ({ retireCached() {}, close() {} }),
    open: async () => ({ entries: async () => [], close() {} }),
    request: (path, options) => app.request(origin + path, options),
  });
  await session.tick();
  assert.deepEqual(await session.searchHistory(), []);
  const insert = sqlite.prepare(
    "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,?,0,?)",
  );
  const wins = [];
  for (let index = 0; index < 54; index++) {
    const battle = battleResource();
    battle.id = `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
    const row =
      index === 1
        ? battle
        : finishBattle(battle, {
            outcome: index === 2 ? "loss" : "win",
            reason: "",
            memo: "",
            tags: [],
            finishedAt: "2026-12-06T01:00:00.000Z",
          });
    const owner = index === 0 ? "other" : "owner";
    insert.run(row.id, owner, JSON.stringify(row));
    if (index > 2) wins.push(row);
  }
  assert.equal((await session.searchHistory()).length, 52);
  assert.deepEqual(await session.searchHistory({ outcome: "win" }), wins);
  const request = session.request;
  session.request = (path, options) => {
    assert.equal(options.headers["X-Expected-Owner"], "owner");
    if (path.includes("cursor=")) authenticated = "other";
    return request(path, options);
  };
  await assert.rejects(session.searchHistory(), /collection unavailable/);
  assert.equal(authenticated, "other");
  assert.equal(session.owner, null);
});

function historyImportBattle(
  id,
  startedAt,
  memo,
  { partyId, memberId, buildId, opponentId },
) {
  const versions = {
    rulesetId: "test",
    dataVersion: "test",
    engineVersion: "m02-v2",
  };
  const individual = {
    schemaVersion: 1,
    revision: 0,
    kind: "individual",
    id: buildId,
    build: { ...build, id: buildId },
    boxId: null,
    memo: "",
  };
  const party = {
    schemaVersion: 1,
    revision: 0,
    kind: "party",
    id: partyId,
    name: "取込元",
    ...versions,
    slots: [buildId, null, null, null, null, null],
  };
  const base = setOpponent(
    prepareBattle(
      party,
      [individual],
      versions,
      () => ({ status: "legal", reasons: [] }),
      { id, startedAt, nextPokemonId: () => memberId },
    ),
    0,
    "pikachu",
    opponentId,
  );
  return finishBattle(
    { ...base, revision: 3, partyRevision: 2 },
    {
      outcome: "win",
      reason: "取込試験",
      tags: ["取込"],
      memo,
      finishedAt: "2026-12-06T01:00:00.000Z",
    },
  );
}

function historyImportRequest(f) {
  const app = createApi(
    f.db,
    { origin: "https://example.test" },
    {
      api: {
        getSession: async ({ headers }) =>
          headers.get("cookie")
            ? { user: { id: headers.get("cookie") } }
            : null,
      },
    },
  );
  return (body, cookie = "owner", expected) =>
    app.request("https://example.test/api/history/import", {
      method: "POST",
      headers: {
        origin: "https://example.test",
        ...(cookie ? { cookie } : {}),
        ...(expected ? { "X-Expected-Owner": expected } : {}),
        "content-type": "application/json",
      },
      body,
    });
}

test("history import remaps IDs and leaves source rows, input and other owners unchanged", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  const shared = {
    partyId: crypto.randomUUID(),
    memberId: crypto.randomUUID(),
    buildId: crypto.randomUUID(),
    opponentId: crypto.randomUUID(),
  };
  const source = [
    historyImportBattle(
      "00000000-0000-4000-8000-000000000121",
      "2026-12-06T00:00:00.000Z",
      "一件目",
      shared,
    ),
    historyImportBattle(
      "00000000-0000-4000-8000-000000000122",
      "2026-12-05T23:00:00.000Z",
      "二件目",
      shared,
    ),
  ];
  await f.resources.create("owner", {
    schemaVersion: 1,
    revision: 0,
    kind: "box",
    id: source[0].id,
    name: "原本",
  });
  await f.resources.create("other", {
    schemaVersion: 1,
    revision: 0,
    kind: "box",
    id: crypto.randomUUID(),
    name: "別所有者",
  });
  const originalRow = f.sqlite
    .prepare("SELECT * FROM resources WHERE id=?")
    .get(source[0].id);
  const count = (table) =>
    f.sqlite.prepare(`SELECT count(*) AS n FROM ${table}`).get().n;
  const mutationsBefore = count("resource_mutations");
  const sourceBefore = structuredClone(source);
  const raw = exportHistoryJson(source);
  const body =
    raw + " ".repeat(HISTORY_JSON_MAX_BYTES - Buffer.byteLength(raw));
  assert.equal(Buffer.byteLength(body), HISTORY_JSON_MAX_BYTES);
  const before = count("resources");
  const mismatch = await historyImportRequest(f)(raw, "other", "owner");
  assert.equal(mismatch.status, 403);
  assert.equal(count("resources"), before);
  const response = await historyImportRequest(f)(body);
  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store");
  const result = await response.json();
  assert.deepEqual(Object.keys(result).sort(), ["imported", "resourceIds"]);
  assert.equal(result.imported, source.length);
  assert.equal(new Set(result.resourceIds).size, source.length);
  assert.deepEqual(source, sourceBefore);
  assert.deepEqual(JSON.parse(raw).battles, sourceBefore);

  const importedRows = result.resourceIds.map((id) =>
    f.sqlite.prepare("SELECT * FROM resources WHERE id=?").get(id),
  );
  assert.ok(importedRows.every((row) => row?.owner_id === "owner"));
  assert.ok(importedRows.every((row) => row.revision === 0));
  assert.ok(importedRows.every((row) => row.deleted_at === null));
  assert.ok(importedRows.every((row) => row.last_mutation === null));
  const payloads = importedRows.map((row) => JSON.parse(row.payload));
  assert.ok(payloads.every((payload) => payload.revision === 0));
  assert.deepEqual(
    payloads.map((payload) => payload.id),
    importedRows.map((row) => row.id),
  );
  for (const payload of payloads) {
    assert.notEqual(payload.partyId, shared.partyId);
    assert.notEqual(payload.own[0].id, shared.memberId);
    assert.equal(payload.own[0].revealed.pokemonId, payload.own[0].id);
    assert.notEqual(payload.own[0].startBuild.id, shared.buildId);
    assert.notEqual(payload.opponent[0].id, shared.opponentId);
    assert.equal(
      payload.opponent[0].revealed.pokemonId,
      payload.opponent[0].id,
    );
  }
  for (const get of [
    (payload) => payload.partyId,
    (payload) => payload.own[0].id,
    (payload) => payload.own[0].startBuild.id,
    (payload) => payload.opponent[0].id,
  ])
    assert.equal(get(payloads[0]), get(payloads[1]));
  assert.ok(
    result.resourceIds.every((id) => !source.some((row) => row.id === id)),
  );
  assert.deepEqual(
    f.sqlite.prepare("SELECT * FROM resources WHERE id=?").get(source[0].id),
    originalRow,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT count(*) AS n FROM resources WHERE owner_id='other'")
      .get().n,
    1,
  );
  assert.equal(count("resource_mutations"), mutationsBefore);
});

test("history import at revision limits preserves trash and restore", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  const shared = {
    partyId: crypto.randomUUID(),
    memberId: crypto.randomUUID(),
    buildId: crypto.randomUUID(),
    opponentId: crypto.randomUUID(),
  };
  const source = [Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER - 1].map(
    (revision, index) => ({
      ...historyImportBattle(
        crypto.randomUUID(),
        `2026-12-0${index + 5}T00:00:00.000Z`,
        `上限${index + 1}`,
        shared,
      ),
      revision,
    }),
  );
  const sourceBefore = structuredClone(source);
  const response = await historyImportRequest(f)(exportHistoryJson(source));
  assert.equal(response.status, 200);
  const { resourceIds } = await response.json();
  assert.deepEqual(source, sourceBefore);
  for (const id of resourceIds) {
    const lease = await f.resources.lease("owner", id);
    await f.resources.lifecycle("owner", id, "trash", {
      baseRevision: 0,
      leaseToken: lease.token,
      mutationId: crypto.randomUUID(),
    });
    await f.resources.lifecycle("owner", id, "restore", {
      baseRevision: 1,
      leaseToken: lease.token,
      mutationId: crypto.randomUUID(),
    });
    const payload = JSON.parse((await f.resources.read("owner", id)).payload);
    assert.equal(payload.revision, 2);
  }
});

test("history import rejects invalid input and rolls back on authorization loss or second-row failure", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  const request = historyImportRequest(f);
  const shared = {
    partyId: crypto.randomUUID(),
    memberId: crypto.randomUUID(),
    buildId: crypto.randomUUID(),
    opponentId: crypto.randomUUID(),
  };
  const source = [
    historyImportBattle(
      crypto.randomUUID(),
      "2026-12-06T00:00:00.000Z",
      "先",
      shared,
    ),
    historyImportBattle(
      crypto.randomUUID(),
      "2026-12-05T00:00:00.000Z",
      "後",
      shared,
    ),
  ];
  const raw = exportHistoryJson(source);
  const cases = [
    [raw, "", 401],
    [new Uint8Array([0xff]), "owner", 400],
    [
      raw.replace(
        '"kind":"history-export"',
        '"kind":"history-export","kind":"history-export"',
      ),
      "owner",
      400,
    ],
    [
      raw + " ".repeat(HISTORY_JSON_MAX_BYTES - Buffer.byteLength(raw) + 1),
      "owner",
      400,
    ],
    [
      JSON.stringify({
        schemaVersion: 1,
        kind: "history-export",
        battles: [battleResource()],
      }),
      "owner",
      400,
    ],
  ];
  for (const [body, cookie, status] of cases) {
    assert.equal((await request(body, cookie)).status, status);
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM resources").get().n,
      0,
    );
  }
  const empty = await request(exportHistoryJson([]));
  assert.equal(empty.status, 200);
  assert.deepEqual(await empty.json(), { imported: 0, resourceIds: [] });
  await assert.rejects(f.resources.importHistory("owner", [battleResource()]));

  const batch = f.db.batch;
  f.db.batch = async (statements) => {
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    return batch(statements);
  };
  try {
    assert.equal((await request(exportHistoryJson(source))).status, 403);
  } finally {
    f.db.batch = batch;
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
  }
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM resources").get().n,
    0,
  );

  f.sqlite.exec(`CREATE TRIGGER fail_second_history_import
    BEFORE INSERT ON resources WHEN NEW.id='${source[1].id}'
    BEGIN SELECT RAISE(ABORT, 'injected second import failure'); END`);
  await assert.rejects(
    f.resources.importHistory("owner", source),
    /injected second import failure/,
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM resources").get().n,
    0,
  );
  f.sqlite.exec("DROP TRIGGER fail_second_history_import");
  await f.resources.create("owner", {
    schemaVersion: 1,
    revision: 0,
    kind: "box",
    id: source[0].id,
    name: "existing",
  });
  await assert.rejects(
    f.resources.importHistory("owner", [source[1], source[0]]),
    /UNIQUE/,
  );
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM resources").get().n,
    1,
  );
});

test("ゴミ箱の対戦履歴は先頭・後続ページの欠損で部分結果を返さない", async (context) => {
  const { sqlite, db } = fixture();
  context.after(() => sqlite.close());
  const origin = "https://example.test";
  const api = { getSession: async () => ({ user: { id: "owner" } }) };
  const app = createApi(db, { origin }, { api });
  const url = `${origin}/api/resources/trash?kind=battle`;
  const request = (path) =>
    app.request(path, { headers: { "X-Expected-Owner": "owner" } });
  const insert = sqlite.prepare(
    "INSERT INTO resources(id,owner_id,revision,payload,deleted_at) VALUES (?,'owner',0,?,?)",
  );
  for (let index = 0; index < 51; index++) {
    const battle = battleResource();
    insert.run(battle.id, JSON.stringify(battle), Date.now());
  }
  const { nextCursor } = await (await request(url)).json();
  assert.ok(nextCursor);
  const next = `${url}&cursor=${encodeURIComponent(nextCursor)}`;
  for (const [change, ...args] of [
    ["payload=json_remove(payload,'$.kind')"],
    ["revision=revision+1"],
    ["payload=json_set(payload,'$.id',?)", battleResource().id],
    ["payload=json_set(payload,'$.status','finished','$.result',NULL)"],
  ]) {
    sqlite.exec("SAVEPOINT corrupt");
    sqlite.prepare(`UPDATE resources SET ${change}`).run(...args);
    for (const path of [url, next]) {
      const response = await request(path);
      assert.equal(response.status, 503);
      assert.equal((await response.json()).items, undefined);
    }
    sqlite.exec("ROLLBACK TO corrupt; RELEASE corrupt");
  }
});

test("battle discovery binds every page to the visible owner across delayed account switches", async (context) => {
  const { sqlite, db } = fixture();
  context.after(() => sqlite.close());
  const insert = sqlite.prepare(
    "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,?,0,?)",
  );
  const other = battleResource();
  insert.run(other.id, "other", JSON.stringify(other));
  for (let index = 0; index < 51; index++) {
    const battle = battleResource();
    insert.run(battle.id, "owner", JSON.stringify(battle));
  }
  let authenticated = "owner";
  const origin = "https://example.test";
  const api = { getSession: async () => ({ user: { id: authenticated } }) };
  const app = createApi(db, { origin }, { api });
  const url = `${origin}/api/resources?kind=battle`;
  for (const expected of ["", "owner, owner", "other"]) {
    const response = await app.request(url, {
      headers: { "X-Expected-Owner": expected },
    });
    assert.equal(response.status, 403);
    assert.equal((await response.json()).items, undefined);
  }
  const requested = [];
  const session = new SyncSession({
    temporaryPending: async () => 0,
    openTemporaryMaintenance: async () => ({ retireCached() {}, close() {} }),
    open: async () => ({ entries: async () => [], close() {} }),
    request: (path, options) => {
      requested.push(path);
      return app.request(origin + path, options);
    },
  });
  await session.tick();
  const first = await session.listCollection("battle");
  assert.equal(first.items.length, 50);
  assert.ok(first.nextCursor);
  const last = await session.listCollection("battle", first.nextCursor);
  assert.equal(last.items.length, 1);
  assert.equal(last.nextCursor, null);
  const pagePaths = requested.filter((path) =>
    path.startsWith("/api/resources"),
  );
  assert.equal(pagePaths.length, 2);
  assert.deepEqual(pagePaths, [
    "/api/resources?kind=battle",
    `/api/resources?kind=battle&cursor=${encodeURIComponent(first.nextCursor)}`,
  ]);
  assert.deepEqual(
    JSON.parse(
      Buffer.from(first.nextCursor.split(".")[1], "base64url").toString("utf8"),
    ),
    { after: first.items[49].resourceId, kind: "battle" },
  );
  // 2ページ目の終了結果が欠損しても、先頭50件だけで集計しない。
  assert.deepEqual(await session.searchHistory(), []);
  sqlite
    .prepare(
      "UPDATE resources SET payload=json_set(payload,'$.status','finished','$.result',NULL) WHERE id=?",
    )
    .run(last.items[0].resourceId);
  const failed = await app.request(origin + pagePaths[1], {
    headers: { "X-Expected-Owner": "owner" },
  });
  assert.equal(failed.status, 503);
  assert.equal((await failed.json()).items, undefined);
  await assert.rejects(session.searchHistory(), /collection unavailable/);
  authenticated = "other";
  const legacy = await (await app.request(url)).json();
  assert.equal(legacy.items.length, 1);
  assert.equal(legacy.items[0].resourceId, other.id);
  authenticated = "owner";
  const request = session.request;
  for (const cursor of [null, first.nextCursor]) {
    await session.tick();
    session.request = async (path, options) => {
      const headers = new Headers(options.headers);
      assert.equal(headers.get("X-Expected-Owner"), "owner");
      assert.equal(
        origin + path,
        cursor ? `${url}&cursor=${encodeURIComponent(cursor)}` : url,
      );
      authenticated = "other";
      const response = await request(path, options);
      authenticated = "owner";
      assert.equal(response.status, 403);
      assert.equal((await response.clone().json()).items, undefined);
      return response;
    };
    await assert.rejects(
      session.listCollection("battle", cursor),
      /collection unavailable/,
    );
    assert.equal(session.owner, null);
    session.request = request;
  }
  authenticated = "other";
  await session.tick();
  const single = await session.listCollection("battle");
  assert.equal(single.items.length, 1);
  assert.equal(single.items[0].resourceId, other.id);
  assert.equal(single.nextCursor, null);
});

test("collection HTTP routes enforce authentication, input, lease, CAS and restore boundaries", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  let owner = "owner";
  const app = createApi(
    f.db,
    { origin: "https://example.test" },
    {
      api: { getSession: async () => (owner ? { user: { id: owner } } : null) },
    },
    () => 1000,
  );
  const request = (path, body, headers = {}) =>
    app.request(`https://example.test/api/${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { origin: "https://example.test", ...headers },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
  const box = {
    schemaVersion: 1,
    revision: 0,
    id: crypto.randomUUID(),
    kind: "box",
    name: "HTTP",
  };
  assert.equal((await request("resources", box)).status, 201);
  const listed = await request("resources?kind=box");
  assert.equal(listed.status, 200);
  assert.equal((await listed.json()).items[0].payload.name, "HTTP");
  assert.equal((await request("resources?kind=invalid")).status, 400);
  assert.equal((await request("resources?cursor=invalid")).status, 400);
  const legacyCursor = Buffer.from(
    JSON.stringify({
      owner: "owner",
      kind: "box",
      after: box.id,
    }),
  ).toString("base64");
  const legacyTrashCursor = Buffer.from(
    JSON.stringify({
      owner: "owner",
      kind: "box",
      trash: true,
      after: box.id,
    }),
  ).toString("base64");
  for (const path of [
    `resources?kind=box&cursor=${encodeURIComponent(legacyCursor)}`,
    `resources/trash?kind=box&cursor=${encodeURIComponent(legacyTrashCursor)}`,
  ]) {
    const response = await request(path);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).code, "invalid_input");
  }
  const lease = await (
    await request(`resources/${box.id}/lease`, { previousToken: null })
  ).json();
  const trash = {
    baseRevision: 0,
    mutationId: crypto.randomUUID(),
    leaseToken: lease.token,
  };
  assert.equal(
    (await request(`resources/${box.id}/trash`, { ...trash, extra: true }))
      .status,
    400,
  );
  assert.equal(
    (
      await request(`resources/${box.id}/trash`, {
        ...trash,
        leaseToken: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal((await request(`resources/${box.id}/trash`, trash)).status, 200);
  for (const path of ["resources/trash", "resources/trash?kind=box"]) {
    const response = await request(path);
    assert.equal(response.status, 200);
    assert.deepEqual(
      (await response.json()).items.map((item) => item.resourceId),
      [box.id],
    );
  }
  assert.equal((await request("resources/trash?kind=invalid")).status, 400);
  assert.equal((await request("resources/trash?cursor=invalid")).status, 400);
  for (const expectedOwner of ["", "other"])
    assert.equal(
      (
        await request("resources/trash", undefined, {
          "X-Expected-Owner": expectedOwner,
        })
      ).status,
      403,
    );
  assert.equal(
    (
      await request("resources/trash", undefined, {
        "X-Expected-Owner": "owner",
      })
    ).status,
    200,
  );
  assert.equal((await request(`resources/${box.id}`)).status, 410);
  const deletedState = await request(`resources/${box.id}/state`);
  assert.equal(deletedState.status, 200);
  assert.equal(deletedState.headers.get("cache-control"), "no-store");
  assert.deepEqual(await deletedState.json(), {
    resourceId: box.id,
    revision: 1,
    payload: { ...box, revision: 1 },
    deleted: true,
  });
  owner = "other";
  assert.equal((await request(`resources/${box.id}/state`)).status, 404);
  const otherTrash = await request("resources/trash");
  assert.equal(otherTrash.status, 200);
  assert.deepEqual((await otherTrash.json()).items, []);
  assert.equal(
    (
      await request(`resources/${box.id}/restore`, {
        ...trash,
        baseRevision: 1,
        mutationId: crypto.randomUUID(),
      })
    ).status,
    404,
  );
  owner = "owner";
  assert.equal(
    (
      await request(`resources/${box.id}/restore`, {
        ...trash,
        mutationId: crypto.randomUUID(),
      })
    ).status,
    409,
  );
  assert.equal(
    (
      await request(`resources/${box.id}/restore`, {
        ...trash,
        baseRevision: 1,
        mutationId: crypto.randomUUID(),
      })
    ).status,
    200,
  );
  assert.equal((await request(`resources/${box.id}`)).status, 200);
  assert.deepEqual((await (await request("resources/trash")).json()).items, []);
  owner = "other";
  assert.equal((await request(`resources/${box.id}/trash`, trash)).status, 404);
  owner = "owner";
  f.sqlite
    .prepare(
      "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
    )
    .run();
  assert.equal((await request("resources/trash")).status, 403);
  assert.equal(
    (
      await request(`resources/${box.id}/restore`, {
        ...trash,
        baseRevision: 2,
        mutationId: crypto.randomUUID(),
      })
    ).status,
    403,
  );
  owner = "";
  assert.equal((await request(`resources/${box.id}/state`)).status, 401);
  assert.equal((await request("resources")).status, 401);
  assert.equal(
    (await request(`resources/${box.id}/restore`, trash)).status,
    401,
  );
});

test("legacy build replay records the original wire request while CAS stores a current build", async () => {
  const f = fixture();
  try {
    await f.resources.create("owner", build);
    const lease = await f.resources.lease("owner", build.id);
    const payload = JSON.parse(
      readFileSync(
        new URL("../../tests/fixtures/domain/build-v0.json", import.meta.url),
      ),
    );
    const wire = mutation(lease.token, { payload });
    const before = structuredClone(wire);
    const result = await f.resources.mutate("owner", wire);
    assert.deepEqual(result, { resourceId: build.id, revision: 1 });
    assert.deepEqual(wire, before);
    const row = await f.resources.read("owner", build.id);
    const current = JSON.parse(row.payload);
    assert.equal(current.schemaVersion, 1);
    assert.equal(current.revision, 1);
    assert.equal(current.natureId, null);
    const record = f.sqlite
      .prepare("SELECT request FROM resource_mutations")
      .get();
    assert.deepEqual(JSON.parse(record.request), wire);
    f.time(1000 + LEASE_MS); // Replay survives lease expiry and response loss.
    assert.deepEqual(await f.resources.mutate("owner", wire), result);
    await assert.rejects(
      f.resources.mutate("owner", {
        ...wire,
        payload: { ...current, revision: 0 },
      }),
      { code: "mutation_reused" },
    );
    await assert.rejects(
      f.resources.mutate("owner", {
        ...wire,
        payload: { ...payload, level: 51 },
      }),
      { code: "mutation_reused" },
    );
    await assert.rejects(f.resources.mutate("other", wire), { status: 404 });
    assert.equal(
      (await f.resources.read("owner", build.id)).payload,
      row.payload,
    );
    const renewed = await f.resources.lease("owner", build.id);
    const next = {
      ...wire,
      baseRevision: 1,
      mutationId: crypto.randomUUID(),
      leaseToken: renewed.token,
    };
    f.sqlite.exec(
      "CREATE TRIGGER fail_legacy_record BEFORE INSERT ON resource_mutations BEGIN SELECT RAISE(ABORT,'fixture failure'); END",
    );
    await assert.rejects(f.resources.mutate("owner", next), /fixture failure/);
    assert.equal(
      (await f.resources.read("owner", build.id)).payload,
      row.payload,
    );
    assert.equal(
      f.sqlite.prepare("SELECT COUNT(*) AS count FROM resource_mutations").get()
        .count,
      1,
    );
    f.sqlite
      .prepare("UPDATE resources SET deleted_at=1 WHERE id=?")
      .run(build.id);
    await assert.rejects(f.resources.mutate("owner", wire), { status: 410 });
  } finally {
    f.sqlite.close();
  }
});

test("long-lived API quarantines legacy temporary data without changing original rows or replay records", async () => {
  const f = fixture();
  try {
    const payload = {
      schemaVersion: 1,
      revision: 0,
      pokemonId: build.id,
      moves: [],
      abilityId: null,
      itemId: null,
    };
    const app = createApi(
      f.db,
      { origin: "https://example.test" },
      {
        api: { getSession: async () => ({ user: { id: "owner" } }) },
      },
    );
    const request = (path, input) =>
      app.request(`https://example.test${path}`, {
        method: input === undefined ? "GET" : "POST",
        headers: {
          origin: "https://example.test",
          "Content-Type": "application/json",
        },
        ...(input === undefined ? {} : { body: JSON.stringify(input) }),
      });
    const rejected = await request("/api/resources", payload);
    assert.equal(rejected.status, 409);
    assert.equal((await rejected.json()).code, "temporary_requires_authority");
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM resources").get().n,
      0,
    );

    // Simulate an old installation without invoking a migration or cleanup.
    f.sqlite
      .prepare(
        "INSERT INTO resources(id,owner_id,revision,payload) VALUES (?,'owner',0,?)",
      )
      .run(build.id, JSON.stringify(payload));
    const input = mutation(crypto.randomUUID(), { payload });
    f.sqlite
      .prepare(
        "INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at) VALUES ('owner',?,?,?,?,0)",
      )
      .run(
        input.mutationId,
        build.id,
        JSON.stringify(input),
        JSON.stringify({ resourceId: build.id, revision: 1 }),
      );
    const before = f.sqlite.prepare("SELECT * FROM resources").all();
    const replays = f.sqlite.prepare("SELECT * FROM resource_mutations").all();
    for (const owner of ["owner", "other"])
      await assert.rejects(f.resources.read(owner, build.id), { status: 404 });
    const hidden = await request(`/api/resources/${build.id}`);
    assert.equal(hidden.status, 404);
    assert.equal(hidden.headers.get("cache-control"), "no-store");
    assert.equal(
      (
        await request(`/api/resources/${build.id}/lease`, {
          previousToken: null,
        })
      ).status,
      404,
    );
    for (const value of [
      input,
      { ...input, mutationId: crypto.randomUUID() },
    ]) {
      const response = await request("/api/sync", value);
      assert.equal(response.status, 409);
      assert.equal(
        (await response.json()).code,
        "temporary_requires_authority",
      );
    }
    // A build cannot overwrite the quarantined resource either.
    await assert.rejects(
      f.resources.mutate("owner", mutation(input.leaseToken)),
      { status: 404 },
    );
    assert.deepEqual(f.sqlite.prepare("SELECT * FROM resources").all(), before);
    assert.deepEqual(
      f.sqlite.prepare("SELECT * FROM resource_mutations").all(),
      replays,
    );
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM resource_leases").get().n,
      0,
    );
    await f.resources.create("owner", { ...build, id: crypto.randomUUID() });
  } finally {
    f.sqlite.close();
  }
});

test("CAS saves a single revision; disconnect/replay returns original response; different payload conflicts", async () => {
  const f = fixture();
  try {
    await f.resources.create("owner", build);
    const lease = await f.resources.lease("owner", build.id);
    const input = mutation(lease.token);
    const result = await f.resources.mutate("owner", input);
    assert.equal(result.revision, 1);
    assert.deepEqual(await f.resources.mutate("owner", input), result);
    await assert.rejects(
      f.resources.mutate("owner", {
        ...input,
        payload: { ...build, level: 51 },
      }),
      { status: 409, code: "mutation_reused" },
    );
    await assert.rejects(f.resources.mutate("owner", mutation(lease.token)), {
      status: 409,
      revision: 1,
    });
    assert.equal((await f.resources.read("owner", build.id)).revision, 1);
    assert.equal(
      f.sqlite.prepare("SELECT count(*) AS n FROM resource_mutations").get().n,
      1,
    );
  } finally {
    f.sqlite.close();
  }
});

test("ownership, suspension, lease boundaries, handoff, tombstone and no implicit create", async () => {
  const f = fixture();
  try {
    await f.resources.create("owner", build);
    await assert.rejects(f.resources.read("other", build.id), { status: 404 });
    const lease = await f.resources.lease("owner", build.id);
    await assert.rejects(f.resources.lease("owner", build.id), { status: 409 });
    f.time(1000 + LEASE_MS - 1);
    await assert.rejects(f.resources.lease("owner", build.id), { status: 409 });
    f.time(1000 + LEASE_MS);
    await assert.rejects(f.resources.mutate("owner", mutation(lease.token)), {
      status: 409,
    });
    const replacement = await f.resources.lease("owner", build.id);
    await assert.rejects(f.resources.mutate("owner", mutation(lease.token)), {
      status: 409,
    });
    const handoff = await f.resources.lease(
      "owner",
      build.id,
      replacement.token,
    );
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    await assert.rejects(f.resources.mutate("owner", mutation(handoff.token)), {
      status: 403,
    });
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='approved' WHERE user_id='owner'",
      )
      .run();
    f.sqlite
      .prepare("UPDATE resources SET deleted_at=1 WHERE id=?")
      .run(build.id);
    await assert.rejects(f.resources.mutate("owner", mutation(handoff.token)), {
      status: 410,
    });
    await assert.rejects(f.resources.create("owner", build), { status: 409 });
    await assert.rejects(
      f.resources.mutate(
        "owner",
        mutation(handoff.token, { resourceId: crypto.randomUUID() }),
      ),
      { status: 400 },
    );
  } finally {
    f.sqlite.close();
  }
});

test("mutation batch failures never report success and committed retries advance only once", async (t) => {
  const good = { success: true, results: [] };
  for (const malformed of [
    undefined,
    null,
    {},
    [],
    Array(2),
    [good],
    [good, good, good],
    [good, null],
    [good, { success: false, results: [] }],
    [good, { results: [] }],
    [good, { success: true }],
    [good, { success: true, results: {} }],
  ]) {
    for (const committed of [false, true]) {
      const f = fixture();
      t.after(() => f.sqlite.close());
      await f.resources.create("owner", build);
      const lease = await f.resources.lease("owner", build.id);
      const input = mutation(lease.token);
      const original = f.db.batch;
      f.db.batch = async (statements) => {
        if (committed) await original(statements);
        return malformed;
      };
      await assert.rejects(
        f.resources.mutate("owner", input),
        /invalid mutation batch result/,
      );
      assert.equal(
        (await f.resources.read("owner", build.id)).revision,
        committed ? 1 : 0,
      );
      f.db.batch = original;
      assert.deepEqual(await f.resources.mutate("owner", input), {
        resourceId: build.id,
        revision: 1,
      });
      assert.equal((await f.resources.read("owner", build.id)).revision, 1);
      assert.equal(
        f.sqlite.prepare("SELECT count(*) AS n FROM resource_mutations").get()
          .n,
        1,
      );
    }
  }
});

test("replay rejects corrupt response identity, revision and shape without changing saved data", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  await f.resources.create("owner", build);
  const lease = await f.resources.lease("owner", build.id);
  const input = mutation(lease.token);
  const expected = await f.resources.mutate("owner", input);
  for (const response of [
    null,
    true,
    1,
    [],
    {},
    { resourceId: crypto.randomUUID(), revision: 1 },
    { resourceId: build.id, revision: 0 },
    { resourceId: build.id, revision: "1" },
    { ...expected, extra: "private diagnostic" },
  ]) {
    const json = JSON.stringify(response);
    f.sqlite.prepare("UPDATE resource_mutations SET response=?").run(json);
    await assert.rejects(
      f.resources.mutate("owner", input),
      /invalid mutation response/,
    );
    assert.equal(
      f.sqlite.prepare("SELECT response FROM resource_mutations").get()
        .response,
      json,
    );
    assert.equal((await f.resources.read("owner", build.id)).revision, 1);
  }
  // Field order is irrelevant; a legitimate replay does not need a live lease.
  f.sqlite
    .prepare("UPDATE resource_mutations SET response=?")
    .run(JSON.stringify({ revision: 1, resourceId: build.id }));
  f.time(1000 + LEASE_MS);
  assert.deepEqual(await f.resources.mutate("owner", input), expected);
  f.sqlite.prepare("UPDATE resources SET deleted_at=1").run();
  await assert.rejects(f.resources.mutate("owner", input), { status: 410 });
});

test("malformed mutation adapter records fail on initial replay and post-batch read", async (t) => {
  for (const afterBatch of [false, true]) {
    for (const record of [
      undefined,
      false,
      [],
      {},
      { request: 1, response: "{}" },
      { request: "request", response: {} },
    ]) {
      const f = fixture();
      t.after(() => f.sqlite.close());
      await f.resources.create("owner", build);
      const lease = await f.resources.lease("owner", build.id);
      const input = mutation(lease.token);
      const prepare = f.db.prepare;
      let reads = 0;
      f.db.prepare = (sql) => {
        const statement = prepare(sql);
        if (!sql.startsWith("SELECT request,response")) return statement;
        return {
          bind(...args) {
            const bound = statement.bind(...args);
            return {
              first() {
                reads++;
                return afterBatch && reads === 1 ? bound.first() : record;
              },
            };
          },
        };
      };
      await assert.rejects(
        f.resources.mutate("owner", input),
        /invalid mutation record/,
      );
      assert.equal(
        (await f.resources.read("owner", build.id)).revision,
        afterBatch ? 1 : 0,
      );
      f.db.prepare = prepare;
      assert.deepEqual(await f.resources.mutate("owner", input), {
        resourceId: build.id,
        revision: 1,
      });
    }
  }
});

test("Hono hides malformed mutation batch diagnostics and permits an idempotent retry", async (t) => {
  const f = fixture();
  t.after(() => f.sqlite.close());
  await f.resources.create("owner", build);
  const lease = await f.resources.lease("owner", build.id);
  const input = mutation(lease.token);
  const app = createApi(
    f.db,
    { origin: "https://example.test" },
    {
      api: { getSession: async () => ({ user: { id: "owner" } }) },
    },
    () => 1000,
  );
  const original = f.db.batch;
  f.db.batch = async (statements) => {
    await original(statements);
    return [
      { success: true, results: [] },
      { success: false, error: "private SQL diagnostic" },
    ];
  };
  const send = () =>
    app.request("https://example.test/api/sync", {
      method: "POST",
      headers: { origin: "https://example.test" },
      body: JSON.stringify(input),
    });
  const failed = await send();
  assert.equal(failed.status, 503);
  assert.equal(failed.headers.get("cache-control"), "no-store");
  const error = await failed.json();
  assert.equal(error.code, "unavailable");
  assert.equal(error.retryable, true);
  assert.equal(JSON.stringify(error).includes("diagnostic"), false);
  f.db.batch = original;
  const retried = await send();
  assert.equal(retried.status, 200);
  assert.deepEqual(await retried.json(), { resourceId: build.id, revision: 1 });
});

test("failed second batch statement rolls back payload and revision; SQL constraints hold", async () => {
  const f = fixture();
  try {
    await f.resources.create("owner", build);
    const lease = await f.resources.lease("owner", build.id);
    f.sqlite.exec(
      "CREATE TRIGGER fail_mutation BEFORE INSERT ON resource_mutations BEGIN SELECT RAISE(ABORT,'injected failure'); END",
    );
    await assert.rejects(f.resources.mutate("owner", mutation(lease.token)));
    assert.equal((await f.resources.read("owner", build.id)).revision, 0);
    assert.throws(() =>
      f.sqlite.prepare("UPDATE resources SET revision=-1").run(),
    );
    assert.throws(() =>
      f.sqlite.prepare("UPDATE resources SET owner_id='missing'").run(),
    );
    assert.throws(() =>
      f.sqlite.prepare("UPDATE resources SET payload='invalid'").run(),
    );
  } finally {
    f.sqlite.close();
  }
});

test("Hono routes enforce origin, session, ownership, bounded JSON and sanitized errors", async () => {
  const f = fixture();
  try {
    const auth = {
      api: {
        getSession: async ({ headers }) =>
          headers.get("cookie")
            ? { user: { id: headers.get("cookie") } }
            : null,
      },
      handler: () => new Response("auth"),
    };
    const app = createApi(f.db, { origin: "https://example.test" }, auth);
    const request = (
      path,
      owner = "owner",
      body,
      origin = "https://example.test",
    ) =>
      app.request(`https://example.test/api/${path}`, {
        method: body === undefined ? "GET" : "POST",
        headers: { cookie: owner, origin },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      });
    assert.equal((await request("me", "")).status, 401);
    assert.equal(
      (await request("resources", "owner", build, "https://evil.test")).status,
      403,
    );
    assert.equal((await request("resources", "owner", build)).status, 201);
    assert.equal((await request(`resources/${build.id}`, "other")).status, 404);
    assert.equal(
      (
        await request(`resources/${build.id}/lease`, "owner", {
          previousToken: null,
        })
      ).status,
      200,
    );
    assert.equal(
      (await request("sync", "owner", { text: "a".repeat(65536) })).status,
      400,
    );
    const bad = await request("sync", "owner", {});
    assert.equal(bad.status, 400);
    assert.deepEqual(Object.keys(await bad.json()).sort(), [
      "code",
      "requestId",
      "retryable",
    ]);
    assert.equal(bad.headers.get("cache-control"), "no-store");
    f.sqlite
      .prepare(
        "UPDATE resource_access SET status='suspended' WHERE user_id='owner'",
      )
      .run();
    assert.equal((await request("me")).status, 403);
  } finally {
    f.sqlite.close();
  }
});

test("OAuth access insert failure recovers on next login and preserves existing access", async () => {
  const f = fixture();
  try {
    const config = {
      origin: "https://example.test",
      secret: "fixture-only-secret-at-least-32-characters",
      discord: { clientId: "fixture", clientSecret: "fixture" },
      google: { clientId: "fixture", clientSecret: "fixture" },
    };
    f.sqlite.exec("INSERT INTO invitations VALUES ('new@example.test',1000)");
    const auth = betterAuth({
      ...productAuthOptions(f.db, config, () => 999),
      database: f.sqlite,
    });
    const { internalAdapter } = await auth.$context;
    f.sqlite.exec(
      "CREATE TRIGGER fail_access BEFORE INSERT ON resource_access BEGIN SELECT RAISE(ABORT,'injected access failure'); END",
    );
    await assert.rejects(
      internalAdapter.createOAuthUser(
        { name: "New", email: "new@example.test", emailVerified: true },
        { providerId: "google", accountId: "new-provider-account" },
      ),
      /injected access failure/,
    );
    const user = f.sqlite
      .prepare("SELECT id FROM user WHERE email='new@example.test'")
      .get();
    assert.ok(user);
    const count = (table, column) =>
      f.sqlite
        .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column}=?`)
        .get(user.id).n;
    assert.equal(count("account", "userId"), 1);
    assert.equal(count("resource_access", "user_id"), 0);
    await assert.rejects(
      internalAdapter.createSession(user.id),
      /injected access failure/,
    );
    assert.equal(count("session", "userId"), 0);
    f.sqlite.exec("DROP TRIGGER fail_access");
    const access = () => ({
      ...f.sqlite
        .prepare("SELECT status,role FROM resource_access WHERE user_id=?")
        .get(user.id),
    });
    for (let attempt = 0; attempt < 2; attempt++) {
      await internalAdapter.createSession(user.id);
      assert.deepEqual(access(), { status: "pending", role: "member" });
    }
    f.sqlite.exec(
      "UPDATE resource_access SET role='admin' WHERE user_id='owner'",
    );
    const app = createApi(f.db, config, {
      api: { getSession: async () => ({ user: { id: "owner" } }) },
    });
    const response = await app.request(
      `${config.origin}/api/admin/access/${user.id}`,
      {
        method: "POST",
        headers: { origin: config.origin },
        body: JSON.stringify({ status: "approved" }),
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(access(), { status: "approved", role: "member" });
    for (const status of ["approved", "suspended"]) {
      f.sqlite
        .prepare(
          "UPDATE resource_access SET status=?,role='admin' WHERE user_id=?",
        )
        .run(status, user.id);
      await internalAdapter.createSession(user.id);
      assert.deepEqual(access(), { status, role: "admin" });
    }
  } finally {
    f.sqlite.close();
  }
});

test("product OAuth configuration disables passwords/linking/cache and gates verified invitations at exact expiry", async () => {
  const f = fixture();
  try {
    const config = {
      origin: "https://example.test",
      secret: "fixture-only-secret-at-least-32-characters",
      discord: { clientId: "fixture", clientSecret: "fixture" },
      google: { clientId: "fixture", clientSecret: "fixture" },
    };
    let now = 999;
    const auth = { options: productAuthOptions(f.db, config, () => now) };
    assert.equal(auth.options.emailAndPassword.enabled, false);
    assert.equal(auth.options.account.accountLinking.enabled, false);
    assert.equal(auth.options.session.cookieCache.enabled, false);
    const hook = auth.options.databaseHooks.user.create.before;
    const user = { email: "NEW@example.test", emailVerified: true };
    await assert.rejects(hook(user));
    f.sqlite
      .prepare("INSERT INTO invitations VALUES ('new@example.test',1000)")
      .run();
    await assert.rejects(hook({ ...user, emailVerified: false }));
    assert.deepEqual(await hook(user), { data: user });
    now = 1000;
    await assert.rejects(hook(user));
    assert.throws(() =>
      productAuthOptions(f.db, { ...config, secret: "short" }),
    );
    assert.throws(() =>
      productAuthOptions(f.db, {
        ...config,
        origin: "http://public.example.test",
      }),
    );
    assert.throws(() => productAuthOptions(f.db, { ...config, discord: {} }));
  } finally {
    f.sqlite.close();
  }
});

test("administration requires a live admin and forbids changing one's own status", async () => {
  const f = fixture();
  try {
    const auth = {
      api: { getSession: async () => ({ user: { id: "owner" } }) },
    };
    const app = createApi(
      f.db,
      { origin: "https://example.test" },
      auth,
      () => 1000,
    );
    const request = (path, body) =>
      app.request(`https://example.test/api/admin/${path}`, {
        method: "POST",
        headers: { origin: "https://example.test" },
        body: JSON.stringify(body),
      });
    assert.equal(
      (
        await request("invitations", {
          email: "new@example.test",
          expiresAt: 1001,
        })
      ).status,
      403,
    );
    f.sqlite
      .prepare("UPDATE resource_access SET role='admin' WHERE user_id='owner'")
      .run();
    assert.equal(
      (
        await request("invitations", {
          email: "new@example.test",
          expiresAt: 1000,
        })
      ).status,
      400,
    );
    assert.equal(
      (
        await request("invitations", {
          email: "NEW@example.test",
          expiresAt: 1001,
        })
      ).status,
      200,
    );
    assert.equal(
      f.sqlite.prepare("SELECT email FROM invitations").get().email,
      "new@example.test",
    );
    assert.equal(
      (await request("access/owner", { status: "suspended" })).status,
      403,
    );
    assert.equal(
      (await request("access/other", { status: "suspended" })).status,
      200,
    );
    assert.equal(
      f.sqlite
        .prepare("SELECT status FROM resource_access WHERE user_id='other'")
        .get().status,
      "suspended",
    );
  } finally {
    f.sqlite.close();
  }
});

test("checked-in product auth DDL matches the installed Better Auth schema", async () => {
  const f = fixture();
  try {
    const options = productAuthOptions(f.db, {
      origin: "https://example.test",
      secret: "fixture-only-secret-at-least-32-characters",
      discord: { clientId: "fixture", clientSecret: "fixture" },
      google: { clientId: "fixture", clientSecret: "fixture" },
    });
    const pending = await getMigrations({ ...options, database: f.sqlite });
    assert.equal(pending.toBeCreated.length, 0);
    assert.equal(pending.toBeAdded.length, 0);
    assert.deepEqual(pending.schemaProblems, []);
  } finally {
    f.sqlite.close();
  }
});

test("finished creation records server time atomically and bounds durable retirement retries", async (t) => {
  const f = fixture();
  const temp = fixture();
  t.after(() => {
    f.sqlite.close();
    temp.sqlite.close();
  });
  for (const name of ["0000_temporary.sql", "0001_mutations.sql"])
    temp.sqlite.exec(
      readFileSync(
        new URL(
          `../../packages/database/temporary-migrations/${name}`,
          import.meta.url,
        ),
        "utf8",
      ),
    );
  let now = 1000;
  const temporary = new TemporaryBattles(temp.db, () => now);
  const start = battleResource();
  await f.resources.create("owner", {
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
  await temporary.writeEnvelope("owner", start.id, {
    schemaVersion: 1,
    revision: 0,
    pokemonId: crypto.randomUUID(),
    moves: [],
    abilityId: null,
    itemId: null,
  });
  f.time(2000);
  f.sqlite.exec(
    "CREATE TRIGGER reject_finish_record BEFORE INSERT ON resource_mutations BEGIN SELECT RAISE(ABORT,'handoff unavailable'); END",
  );
  await assert.rejects(
    f.resources.create("owner", finished),
    /handoff unavailable/,
  );
  assert.equal(
    f.sqlite.prepare("SELECT id FROM resources WHERE id=?").get(start.id),
    undefined,
  );
  f.sqlite.exec("DROP TRIGGER reject_finish_record");
  await f.resources.create("owner", finished);
  assert.equal(
    f.sqlite
      .prepare("SELECT created_at FROM resource_mutations WHERE resource_id=?")
      .get(start.id).created_at,
    2000,
  );
  await assert.rejects(f.resources.create("owner", finished), {
    code: "already_exists",
  });
  assert.equal(
    f.sqlite.prepare("SELECT count(*) AS n FROM resource_mutations").get().n,
    1,
  );
  const unavailable = {
    prepare() {
      throw new Error("temporary unavailable");
    },
  };
  await assert.rejects(
    reconcileBattleRetirements(f.db, unavailable),
    /temporary unavailable/,
  );
  assert.equal(
    f.sqlite
      .prepare("SELECT retirement_applied AS n FROM resource_mutations")
      .get().n,
    0,
  );
  // The finish was accepted at 2000, but its temporary handoff is delayed.
  // An edit at 3000 commits and loses its response before retirement applies.
  now = 3000;
  const edit = {
    schemaVersion: 1,
    mutationId: crypto.randomUUID(),
    operation: "edit",
    baseRevision: 0,
    payload: (await temporary.readEnvelope("owner", start.id)).payload,
  };
  const accepted = await syncTemporary(
    temp.db,
    "owner",
    start.id,
    edit,
    () => now,
  );
  await reconcileBattleRetirements(f.db, temp.db);
  now = 4000;
  assert.equal(
    (await temporary.readEnvelope("owner", start.id)).finishedAt,
    2000,
  );
  const retired = await temporary.readEnvelope("owner", start.id);
  assert.equal(retired.lastAcceptedEditAt, 2000);
  assert.deepEqual(
    await syncTemporary(temp.db, "owner", start.id, edit, () => now),
    accepted,
  );
  assert.deepEqual(await temporary.readEnvelope("owner", start.id), retired);
  await assert.rejects(
    syncTemporary(
      temp.db,
      "owner",
      start.id,
      { ...edit, payload: { ...edit.payload, moves: ["changed"] } },
      () => now,
    ),
    { status: 409 },
  );
  // Even a completed handoff must still enforce authority on each direct read.
  await reconcileBattleRetirement(f.db, temp.db, "owner", start.id);
  now = 2000 + TEMPORARY_MS + 86400000;
  await assert.rejects(
    syncTemporary(temp.db, "owner", start.id, edit, () => now),
    { status: 409 },
  );
  assert.equal(await temporary.readEnvelope("owner", start.id), null);
  assert.equal(
    await temporary.writeEnvelope(
      "owner",
      start.id,
      {
        schemaVersion: 1,
        revision: 0,
        pokemonId: crypto.randomUUID(),
        moves: [],
        abilityId: null,
        itemId: null,
      },
      0,
    ),
    null,
  );

  for (let i = 0; i < 13; i++)
    await f.resources.create("owner", { ...finished, id: crypto.randomUUID() });
  await reconcileBattleRetirements(f.db, temp.db);
  assert.deepEqual(await sweepTemporary(temporary, now), { expired: 1 });
  assert.equal(
    temp.sqlite
      .prepare("SELECT payload FROM temporary_battles WHERE id=?")
      .get(start.id).payload,
    null,
  );
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT count(*) AS n FROM resource_mutations WHERE retirement_applied=0",
      )
      .get().n,
    3,
  );
  await reconcileBattleRetirements(f.db, temp.db);
  assert.equal(
    f.sqlite
      .prepare(
        "SELECT count(*) AS n FROM resource_mutations WHERE retirement_applied=0",
      )
      .get().n,
    0,
  );
  await reconcileBattleRetirements(f.db, unavailable);
});
