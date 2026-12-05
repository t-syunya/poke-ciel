import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { createReleaseBundle } from "./bundle.mjs";
import { stageTerraformRelease } from "./terraform.mjs";

const sha = "a".repeat(40);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const file = (path, text) => ({
  path,
  base64: Buffer.from(text).toString("base64"),
});
function input(environment = "staging") {
  const prefix = `poke-ciel-${environment}-product`;
  return {
    version: 1,
    sha,
    bindings: {
      environment,
      worker: prefix,
      database_id: "12345678-1234-4123-8123-123456789abc",
      data_bucket: `${prefix}-data`,
      backup: `${prefix}-backup`,
      origin: `https://${environment}.example.test`,
      discordClientId: "synthetic-discord",
      googleClientId: "synthetic-google",
    },
    modules: [file("worker.mjs", "export default {};\n")],
    assets: [
      file("index.html", "synthetic shell"),
      file("sw.js", "synthetic worker"),
      file("manifest.webmanifest", "{}"),
      { path: "assets/nested/chunk.bin", base64: "AP8=" },
    ],
  };
}
async function fixture(t) {
  const directory = await mkdtemp(join(tmpdir(), "m03-release-test-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("Terraform staging materializes exact artifact bytes and variables for all environments", async (t) => {
  const directory = await fixture(t);
  for (const environment of ["development", "staging", "production"]) {
    const source = input(environment);
    const artifact = createReleaseBundle(source);
    const request = {
      artifact,
      hash: digest(artifact),
      environment,
      sha,
      directory,
    };
    const release = await stageTerraformRelease(request);
    const variables = JSON.parse(await readFile(release.variablesFile, "utf8"));
    assert.deepEqual(
      await readFile(join(release.directory, "release.json")),
      artifact,
    );
    const worker = await readFile(variables.worker_bundle);
    assert.deepEqual(worker, Buffer.from(source.modules[0].base64, "base64"));
    assert.equal(variables.worker_bundle_sha256, digest(worker));
    assert.equal(variables.environment, environment);
    assert.equal(variables.database_backup, null);
    assert.equal(variables.database_maintenance, false);
    assert.equal(variables.origin, source.bindings.origin);
    assert.deepEqual(variables.oauth_client_ids, {
      discord: source.bindings.discordClientId,
      google: source.bindings.googleClientId,
    });
    assert.equal(Object.hasOwn(variables, "account_id"), false);
    for (const asset of source.assets)
      assert.deepEqual(
        await readFile(join(variables.assets_directory, asset.path)),
        Buffer.from(asset.base64, "base64"),
      );
    const retry = await stageTerraformRelease(request);
    assert.notEqual(retry.directory, release.directory);
    assert.deepEqual(
      await readFile(join(release.directory, "release.json")),
      artifact,
    );
  }
});

test("Terraform staging retains maintenance intent in the hash-verified release", async (t) => {
  const directory = await fixture(t);
  for (const environment of ["development", "staging", "production"]) {
    for (const databaseMaintenance of [true, false]) {
      const source = input(environment);
      source.bindings.databaseMaintenance = databaseMaintenance;
      const artifact = createReleaseBundle(source);
      const release = await stageTerraformRelease({
        artifact,
        hash: digest(artifact),
        environment,
        sha,
        directory,
      });
      const variables = JSON.parse(
        await readFile(release.variablesFile, "utf8"),
      );
      assert.equal(variables.database_maintenance, databaseMaintenance);
    }
  }
  for (const value of [null, "true", "false", 0]) {
    const source = input();
    source.bindings.databaseMaintenance = value;
    const artifact = Buffer.from(JSON.stringify(source));
    const before = await readdir(directory);
    await assert.rejects(
      stageTerraformRelease({
        artifact,
        hash: digest(artifact),
        environment: "staging",
        sha,
        directory,
      }),
      /explicit boolean database maintenance/,
    );
    assert.deepEqual(await readdir(directory), before);
  }
});

test("Terraform staging rejects hash, target and unsupported configuration before writing", async (t) => {
  const directory = await fixture(t);
  const source = input();
  const artifact = createReleaseBundle(source);
  const request = {
    artifact,
    hash: digest(artifact),
    environment: "staging",
    sha,
    directory,
  };
  for (const change of [
    { hash: "b".repeat(64) },
    { hash: undefined },
    { environment: "production" },
    { sha: "b".repeat(40) },
    { directory: "relative" },
  ])
    await assert.rejects(stageTerraformRelease({ ...request, ...change }));
  for (const edit of [
    (b) => b.modules.push(file("chunk.mjs", "export {};")),
    (b) => {
      b.bindings.origin = "https://staging.example.test:8443";
    },
    (b) => {
      b.bindings.discordClientId = " ";
    },
  ]) {
    const changed = structuredClone(source);
    edit(changed);
    const bytes = createReleaseBundle(changed);
    await assert.rejects(
      stageTerraformRelease({
        ...request,
        artifact: bytes,
        hash: digest(bytes),
      }),
      /unsupported_terraform_release|invalid_terraform_bindings/,
    );
  }
  assert.deepEqual(await readdir(directory), []);
});

test("Terraform staging preserves explicit backup policy across environments", async (t) => {
  const directory = await fixture(t);
  for (const environment of ["development", "staging", "production"]) {
    for (const pruneExpired of [undefined, false, true]) {
      const source = input(environment);
      source.bindings.databaseBackup = {
        cron: "59 23 * * *",
        retentionMs: "9007199254740991",
        ...(pruneExpired === undefined ? {} : { pruneExpired }),
      };
      const artifact = createReleaseBundle(source);
      const release = await stageTerraformRelease({
        artifact,
        hash: digest(artifact),
        environment,
        sha,
        directory,
      });
      const variables = JSON.parse(
        await readFile(release.variablesFile, "utf8"),
      );
      assert.deepEqual(variables.database_backup, {
        cron: "59 23 * * *",
        retention_ms: "9007199254740991",
        prune_expired: pruneExpired === true,
      });
    }
  }
});

test("Terraform staging rejects malformed backup policies before creating files", async (t) => {
  const directory = await fixture(t);
  for (const policy of [
    { cron: "60 23 * * *", retentionMs: "1" },
    { cron: "0 24 * * *", retentionMs: "1" },
    { cron: "* * * * *", retentionMs: "1" },
    { cron: "0 0 * * *", retentionMs: "0" },
    { cron: "0 0 * * *", retentionMs: "9007199254740992" },
    { cron: "0 0 * * *", retentionMs: "1", pruneExpired: "true" },
    { cron: "0 0 * * *", retentionMs: "1", secret: "forbidden" },
  ]) {
    // Tamper with an otherwise valid bundle to exercise the reader boundary.
    const source = JSON.parse(createReleaseBundle(input()));
    source.bindings.databaseBackup = policy;
    const artifact = Buffer.from(JSON.stringify(source));
    await assert.rejects(
      stageTerraformRelease({
        artifact,
        hash: digest(artifact),
        environment: "staging",
        sha,
        directory,
      }),
      /explicit daily backup schedule and retention required/,
    );
  }
  assert.deepEqual(await readdir(directory), []);
});

test("Terraform staging snapshots caller bytes before asynchronous filesystem work", async (t) => {
  const directory = await fixture(t);
  const artifact = createReleaseBundle(input());
  const original = Buffer.from(artifact);
  const staged = stageTerraformRelease({
    artifact,
    hash: digest(artifact),
    environment: "staging",
    sha,
    directory,
  });
  artifact.fill(0);
  const result = await staged;
  assert.deepEqual(
    await readFile(join(result.directory, "release.json")),
    original,
  );
});
