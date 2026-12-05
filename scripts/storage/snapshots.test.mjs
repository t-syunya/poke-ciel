import assert from "node:assert/strict";
import { test } from "node:test";
import {
  backupSyntheticMaster,
  restoreSyntheticBackup,
} from "../../packages/storage/src/backup.mjs";
import {
  Snapshots,
  sha256,
  validateSyntheticMaster,
} from "../../packages/storage/src/snapshots.mjs";

function bucket() {
  const objects = new Map();
  let revision = 0;
  return {
    objects,
    fail: null,
    async get(key) {
      const item = objects.get(key);
      if (!item) return null;
      return {
        etag: item.etag,
        size: item.bytes.length,
        arrayBuffer: async () => item.bytes.slice().buffer,
      };
    },
    async put(key, value, options) {
      if (this.fail === key) throw new Error("write failed");
      const existing = objects.get(key);
      if (
        (options?.onlyIf?.etagDoesNotMatch === "*" && existing) ||
        (options?.onlyIf?.etagMatches &&
          options.onlyIf.etagMatches !== existing?.etag)
      )
        return null;
      const bytes =
        typeof value === "string" ? new TextEncoder().encode(value) : value;
      const etag = `etag-${++revision}`;
      objects.set(key, { bytes: bytes.slice(), etag });
      return { etag };
    },
  };
}
async function fixture(version = "v1") {
  const bytes = new TextEncoder().encode(
    JSON.stringify({ species: [version] }),
  );
  return {
    bytes,
    manifest: {
      schemaVersion: 1,
      kind: "master",
      source: "synthetic",
      version,
      hash: await sha256(bytes),
      bytes: bytes.length,
    },
  };
}
function store(b) {
  return new Snapshots(b, (data) => {
    if (!Array.isArray(data.species)) throw new TypeError("invalid master");
  });
}

test("digest arrays cannot authorize promotion or loading a stored manifest", async () => {
  const b = bucket();
  const data = await fixture();
  const snapshots = store(b);
  const publication = await snapshots.promote(data.manifest, data.bytes);
  const before = structuredClone(b.objects);
  const invalid = { ...data.manifest, hash: [data.manifest.hash] };
  await assert.rejects(
    snapshots.promote(invalid, data.bytes, publication.etag),
    /invalid_manifest/,
  );
  assert.deepEqual(b.objects, before);

  // The manifest digest is valid: reject its schema, not just a bad checksum.
  const encoded = new TextEncoder().encode(JSON.stringify(invalid));
  const hash = await sha256(encoded);
  await b.put(`master/manifests/${hash}.json`, encoded);
  await assert.rejects(snapshots.load(hash), /invalid_manifest/);
  let reads = 0;
  const guarded = store({
    async get() {
      reads++;
      throw new Error("unexpected read");
    },
  });
  for (const invalidHash of [[hash], { toString: () => hash }, null, 1])
    await assert.rejects(guarded.load(invalidHash), /invalid_hash/);
  assert.equal(reads, 0);
  assert.equal((await snapshots.current()).manifest.hash, data.manifest.hash);
});

test("backup archives isolate runs and exclude private objects", async () => {
  const source = bucket();
  const backup = bucket();
  const data = await fixture();
  await store(source).promote(data.manifest, data.bytes);
  await source.put("temporary/private.json", "private");
  const before = structuredClone(source.objects);
  const report = await backupSyntheticMaster(source, backup, "run-1");
  assert.equal(report.manifest.version, "v1");
  assert.deepEqual(source.objects, before);
  assert.ok(
    [...backup.objects.keys()].every((key) =>
      key.startsWith("backups/run-1/master/"),
    ),
  );
  assert.equal(backup.objects.size, 3);
  const destination = bucket();
  assert.deepEqual(
    (await restoreSyntheticBackup(backup, "run-1", destination)).data.species,
    ["v1"],
  );
  await assert.rejects(
    backupSyntheticMaster(source, backup, "run-1"),
    /destination_not_empty/,
  );
  await assert.rejects(
    restoreSyntheticBackup(backup, "run-1", destination),
    /destination_not_empty/,
  );
  await backupSyntheticMaster(source, backup, "run-2");
  for (const id of ["", "../escape", "a/b", null, "a".repeat(65)])
    await assert.rejects(
      backupSyntheticMaster(source, backup, id),
      /invalid_backup_id/,
    );
  await assert.rejects(
    backupSyntheticMaster(source, source, "run"),
    /isolated/,
  );
  await assert.rejects(
    restoreSyntheticBackup(backup, "run-1", backup),
    /isolated/,
  );
});

test("interrupted backup retries and corrupt archive never publishes restore", async () => {
  const source = bucket();
  const backup = bucket();
  const data = await fixture();
  await store(source).promote(data.manifest, data.bytes);
  backup.fail = "backups/run/master/latest.json";
  await assert.rejects(
    backupSyntheticMaster(source, backup, "run"),
    /write failed/,
  );
  const destination = bucket();
  await assert.rejects(
    restoreSyntheticBackup(backup, "run", destination),
    /unavailable/,
  );
  assert.equal(destination.objects.size, 0);
  backup.fail = null;
  await backupSyntheticMaster(source, backup, "run");
  backup.objects.get(
    `backups/run/master/objects/${data.manifest.hash}.json`,
  ).bytes = new TextEncoder().encode("{}");
  await assert.rejects(
    restoreSyntheticBackup(backup, "run", destination),
    /hash_mismatch/,
  );
  assert.equal(destination.objects.size, 0);
});
test("delivery schema rejects private fields, duplicates, invalid names and collection bounds", () => {
  validateSyntheticMaster({ species: [] });
  validateSyntheticMaster({ species: ["fixture"] });
  for (const data of [
    null,
    { species: ["fixture"], observations: [] },
    { species: ["fixture", "fixture"] },
    { species: [""] },
    { species: ["a".repeat(129)] },
    { species: [null] },
    { species: "fixture" },
    { species: Array.from({ length: 10001 }, (_, n) => String(n)) },
  ])
    assert.throws(() => validateSyntheticMaster(data), /invalid_master/);
});
test("first unavailable, validated promotion, immutable old version and CAS", async () => {
  const b = bucket();
  const s = store(b);
  assert.deepEqual(await s.current(), { status: "unavailable" });
  const a = await fixture();
  const first = await s.promote(a.manifest, a.bytes);
  assert.equal((await s.current()).status, "fresh");
  const next = await fixture("v2");
  await assert.rejects(s.promote(next.manifest, next.bytes), /conflict/);
  const results = await Promise.allSettled([
    s.promote(next.manifest, next.bytes, first.etag),
    s.promote(next.manifest, next.bytes, first.etag),
  ]);
  assert.equal(results.filter((r) => r.status === "fulfilled").length, 1);
  assert.deepEqual((await s.current()).data.species, ["v2"]);
  assert.deepEqual((await s.load(first.hash)).data.species, ["v1"]);
});
test("bad hash, invalid source/schema/size and interrupted writes preserve latest", async () => {
  const b = bucket();
  const s = store(b);
  const a = await fixture();
  const first = await s.promote(a.manifest, a.bytes);
  const next = await fixture("v2");
  for (const bad of [
    { ...next.manifest, hash: "0".repeat(64) },
    { ...next.manifest, source: "unreviewed" },
    { ...next.manifest, kind: "meta" },
    { ...next.manifest, schemaVersion: 2 },
    { ...next.manifest, bytes: 1048577 },
    { ...next.manifest, version: "../../bad" },
  ])
    await assert.rejects(s.promote(bad, next.bytes, first.etag));
  b.fail = "master/latest.json";
  await assert.rejects(s.promote(next.manifest, next.bytes, first.etag));
  assert.deepEqual((await s.current()).data.species, ["v1"]);
});
test("corrupt new object falls back to previous validated version", async () => {
  const b = bucket();
  const s = store(b);
  const a = await fixture();
  const first = await s.promote(a.manifest, a.bytes);
  const next = await fixture("v2");
  await s.promote(next.manifest, next.bytes, first.etag);
  b.objects.get(`master/objects/${next.manifest.hash}.json`).bytes =
    new TextEncoder().encode("{}");
  assert.equal((await s.current()).status, "stale");
  assert.deepEqual((await s.current()).data.species, ["v1"]);
  b.objects.get(`master/objects/${a.manifest.hash}.json`).bytes =
    new TextEncoder().encode("{}");
  await assert.rejects(s.current(), /hash_mismatch/);
});

test("promotion rejects malformed saved pointers before writing any new objects", async () => {
  const b = bucket();
  const s = store(b);
  const first = await fixture();
  const saved = await s.promote(first.manifest, first.bytes);
  const next = await fixture("v2");
  for (const pointer of [
    { current: saved.hash },
    { current: saved.hash, previous: "invalid" },
    { current: saved.hash, previous: 0 },
    { current: saved.hash, previous: null, extra: true },
    { current: [saved.hash], previous: null },
    { current: saved.hash, previous: [saved.hash] },
  ]) {
    await b.put("master/latest.json", JSON.stringify(pointer));
    const before = structuredClone(b.objects);
    const { etag } = await b.get("master/latest.json");
    await assert.rejects(
      s.promote(next.manifest, next.bytes, etag),
      /invalid_pointer/,
    );
    assert.deepEqual(b.objects, before);
  }
});

test("isolated restore copies validated current and previous without modifying source", async () => {
  const source = bucket();
  const s = store(source);
  const first = await fixture();
  const saved = await s.promote(first.manifest, first.bytes);
  const second = await fixture("v2");
  await s.promote(second.manifest, second.bytes, saved.etag);
  const before = structuredClone(source.objects);
  const destination = bucket();
  assert.deepEqual((await s.restoreInto(destination)).data.species, ["v2"]);
  assert.deepEqual((await store(destination).load(saved.hash)).data.species, [
    "v1",
  ]);
  assert.deepEqual(source.objects, before);
  await assert.rejects(s.restoreInto(source), /isolated_destination_required/);
  await assert.rejects(s.restoreInto(destination), /destination_not_empty/);
});

test("publication verification rejects lost or replaced pointers and damaged recovery generations", async () => {
  const source = bucket();
  const s = store(source);
  const first = await fixture();
  const saved = await s.promote(first.manifest, first.bytes);
  const second = await fixture("v2");
  await s.promote(second.manifest, second.bytes, saved.etag);
  const before = structuredClone(source.objects);
  for (const mode of ["missing", "replaced", "current", "previous", "read"]) {
    const destination = bucket();
    const put = destination.put.bind(destination);
    const get = destination.get.bind(destination);
    let published = false;
    destination.put = async (key, value, options) => {
      const result = await put(key, value, options);
      if (key !== "master/latest.json") return result;
      published = true;
      if (mode === "missing") destination.objects.delete(key);
      if (mode === "replaced")
        destination.objects.get(key).bytes = new TextEncoder().encode(
          JSON.stringify({ current: saved.hash, previous: null }),
        );
      if (mode === "current" || mode === "previous") {
        const hash =
          mode === "current" ? second.manifest.hash : first.manifest.hash;
        destination.objects.get(`master/objects/${hash}.json`).bytes =
          new TextEncoder().encode("{}");
      }
      return result;
    };
    destination.get = async (key) => {
      if (published && mode === "read") throw new Error("read_interrupted");
      return get(key);
    };
    await assert.rejects(
      s.restoreInto(destination),
      /unavailable|publication_mismatch|hash_mismatch|read_interrupted/,
    );
    assert.deepEqual(source.objects, before);
    // Verification failures preserve destination evidence for investigation.
    assert.ok(destination.objects.size > 0);
  }
});

test("promotion rejects a successful write response when the saved pointer is missing", async () => {
  const b = bucket();
  const put = b.put.bind(b);
  b.put = async (key, value, options) => {
    if (key === "master/latest.json") return { etag: "not-persisted" };
    return put(key, value, options);
  };
  const data = await fixture();
  await assert.rejects(
    store(b).promote(data.manifest, data.bytes),
    /unavailable/,
  );
  assert.equal(b.objects.size, 2);
});

test("backup job never reports a missing final archive pointer as a successful generation", async () => {
  const source = bucket();
  const backup = bucket();
  const data = await fixture();
  await store(source).promote(data.manifest, data.bytes);
  const put = backup.put.bind(backup);
  backup.put = async (key, value, options) => {
    if (key === "backups/run/master/latest.json")
      return { etag: "not-persisted" };
    return put(key, value, options);
  };
  await assert.rejects(
    backupSyntheticMaster(source, backup, "run"),
    /unavailable/,
  );
  backup.put = put;
  assert.equal(
    (await backupSyntheticMaster(source, backup, "run")).status,
    "fresh",
  );
  const destination = bucket();
  assert.deepEqual(
    (await restoreSyntheticBackup(backup, "run", destination)).data.species,
    ["v1"],
  );
});

test("restore interruption never publishes partial content and corrupt current restores last good", async () => {
  const source = bucket();
  const s = store(source);
  const first = await fixture();
  const saved = await s.promote(first.manifest, first.bytes);
  const second = await fixture("v2");
  await s.promote(second.manifest, second.bytes, saved.etag);
  const destination = bucket();
  destination.fail = `master/objects/${first.manifest.hash}.json`;
  await assert.rejects(s.restoreInto(destination), /write failed/);
  assert.deepEqual(await store(destination).current(), {
    status: "unavailable",
  });
  destination.fail = null;
  source.objects.get(`master/objects/${second.manifest.hash}.json`).bytes =
    new TextEncoder().encode("{}");
  const restored = await s.restoreInto(destination);
  assert.equal(restored.status, "fresh");
  assert.deepEqual(restored.data.species, ["v1"]);
  const pointer = JSON.parse(
    new TextDecoder().decode(
      destination.objects.get("master/latest.json").bytes,
    ),
  );
  assert.equal(pointer.previous, null);
  // Source remains stale, independently of the recovered bucket's pointer.
  assert.equal((await s.current()).status, "stale");
});
