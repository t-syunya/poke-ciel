import assert from "node:assert/strict";
import { test } from "node:test";
import { secretNames, workerConfig } from "./config.mjs";
import { verifyRelease } from "./gate.mjs";

function config(environment = "development") {
  const prefix = `poke-ciel-${environment}-product`;
  return {
    environment,
    worker: prefix,
    database_id: "12345678-1234-4123-8123-123456789abc",
    data_bucket: `${prefix}-data`,
    backup: `${prefix}-backup`,
    origin: `https://${environment}.example.test`,
    discordClientId: "synthetic-discord",
    googleClientId: "synthetic-google",
  };
}
test("maintenance settings are explicit booleans in every environment", () => {
  for (const environment of ["development", "staging", "production"]) {
    assert.equal(
      workerConfig(config(environment)).vars.DATABASE_MAINTENANCE,
      undefined,
    );
    for (const value of [true, false])
      assert.equal(
        workerConfig({ ...config(environment), databaseMaintenance: value })
          .vars.DATABASE_MAINTENANCE,
        String(value),
      );
    for (const value of [undefined, null, 0, "true", "false", "", {}])
      assert.throws(
        () =>
          workerConfig({ ...config(environment), databaseMaintenance: value }),
        /explicit boolean database maintenance/,
      );
  }
});

test("three product environments have explicit isolated bindings and no secret values", () => {
  for (const env of ["development", "staging", "production"]) {
    const result = workerConfig(config(env));
    assert.equal(result.name, `poke-ciel-${env}-product`);
    assert.equal(result.assets.binding, "ASSETS");
    assert.deepEqual(result.assets.run_worker_first, ["/api", "/api/*"]);
    assert.equal(result.d1_databases[0].binding, "DB");
    assert.equal(result.r2_buckets[0].binding, "DATA");
    assert.equal(result.workers_dev, false);
    for (const name of secretNames) assert.equal(name in result.vars, false);
  }
  for (const bad of [
    { environment: undefined },
    { environment: "" },
    { environment: "main" },
    { worker: "poke-ciel-development" },
    { data_bucket: "shared" },
    { backup: "shared" },
    { database_id: "" },
    { origin: "http://development.example.test" },
    { origin: "https://development.example.test/" },
    { AUTH_SECRET: "must not be written" },
  ])
    assert.throws(() => workerConfig({ ...config(), ...bad }));
});
function evidence() {
  const sha = "a".repeat(40);
  const environment = "staging";
  return {
    environment,
    approval: { approved: true, environment, sha, scope: "publish" },
    artifact: { sha, hash: "b".repeat(64) },
    main: {
      repository: "t-syunya/poke-ciel",
      mergeSha: sha,
      mainSha: sha,
      runSha: sha,
      event: "push",
      branch: "main",
      workflow: "Checks",
      check: "check",
      status: "completed",
      conclusion: "success",
    },
    checks: Object.fromEntries(
      [
        "unit",
        "types",
        "lint",
        "build",
        "d1",
        "browser",
        "oauth",
        "retention",
        "restore",
        "terraformPlan",
        "costReview",
      ].map((name) => [name, { sha, environment, status: "passed" }]),
    ),
  };
}
test("backup configuration is opt-in, isolated and requires an explicit daily policy", () => {
  const disabled = workerConfig(config());
  assert.equal(disabled.triggers, undefined);
  assert.equal(disabled.vars.DATABASE_BACKUP_CRON, undefined);
  assert.equal(disabled.vars.BACKUP_RETENTION_MS, undefined);
  assert.equal(disabled.vars.BACKUP_PRUNE_EXPIRED, undefined);
  assert.equal(disabled.r2_buckets.length, 1);
  for (const environment of ["development", "staging", "production"]) {
    for (const cron of ["0 0 * * *", "59 23 * * *"]) {
      const result = workerConfig({
        ...config(environment),
        databaseBackup: { cron, retentionMs: "86400000" },
      });
      assert.deepEqual(result.triggers.crons, [cron]);
      assert.equal(result.vars.DATABASE_BACKUP_CRON, cron);
      assert.equal(result.vars.BACKUP_RETENTION_MS, "86400000");
      assert.equal(result.vars.BACKUP_PRUNE_EXPIRED, undefined);
      for (const pruneExpired of [true, false]) {
        const reviewed = workerConfig({
          ...config(environment),
          databaseBackup: { cron, retentionMs: "86400000", pruneExpired },
        });
        assert.equal(reviewed.vars.BACKUP_PRUNE_EXPIRED, String(pruneExpired));
      }
      assert.deepEqual(result.r2_buckets[1], {
        binding: "BACKUP",
        bucket_name: `poke-ciel-${environment}-product-backup`,
      });
    }
  }
  for (const policy of [
    undefined,
    null,
    {},
    { cron: "0 0 * * *" },
    ...["* * * * *", "60 0 * * *", "0 24 * * *", "0 0 * * *\n"].map((cron) => ({
      cron,
      retentionMs: "86400000",
    })),
    ...[0, "0", "-1", "01", "1.5", "1e6", "9007199254740992"].map(
      (retentionMs) => ({ cron: "0 0 * * *", retentionMs }),
    ),
    { cron: "0 0 * * *", retentionMs: "1", secret: "forbidden" },
    ...[undefined, null, "true", 1].map((pruneExpired) => ({
      cron: "0 0 * * *",
      retentionMs: "100",
      pruneExpired,
    })),
  ])
    assert.throws(() => workerConfig({ ...config(), databaseBackup: policy }));
});
test("release requires explicit publication approval, current main and all exact-head evidence", () => {
  const good = evidence();
  const sha = good.main.mergeSha;
  assert.equal(verifyRelease(good, sha), true);
  assert.equal(verifyRelease(good, "c".repeat(40)), false);
  for (const field of Object.keys(good)) {
    const bad = structuredClone(good);
    delete bad[field];
    assert.equal(verifyRelease(bad, sha), false);
  }
  for (const name of Object.keys(good.checks)) {
    for (const mutation of [
      { status: "skipped" },
      { sha: "c".repeat(40) },
      { environment: "production" },
    ]) {
      const bad = structuredClone(good);
      Object.assign(bad.checks[name], mutation);
      assert.equal(verifyRelease(bad, sha), false);
    }
  }
  for (const mutation of [
    { approved: false },
    { scope: "implement" },
    { environment: "production" },
    { sha: "c".repeat(40) },
  ]) {
    const bad = structuredClone(good);
    Object.assign(bad.approval, mutation);
    assert.equal(verifyRelease(bad, sha), false);
  }
});
