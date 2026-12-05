// Private R2 only. This store accepts public, synthetic master fixtures until
// source rights are reviewed. Temporary observations/meta never enter this bucket.
const MAX_BYTES = 1024 * 1024;
const encoder = new TextEncoder();
const digestPattern = /^[a-f0-9]{64}$/;

// Deliberately narrow public fixture format; real master data needs its own
// reviewed source and schema before this boundary can be expanded.
export function validateSyntheticMaster(data) {
  if (
    !data ||
    Object.keys(data).join() !== "species" ||
    !Array.isArray(data.species) ||
    data.species.length > 10000 ||
    data.species.some(
      (name) => typeof name !== "string" || !name.length || name.length > 128,
    ) ||
    new Set(data.species).size !== data.species.length
  )
    throw new SnapshotError("invalid_master");
}

export class SnapshotError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}

export async function sha256(bytes) {
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}

function manifest(input) {
  if (
    !input ||
    Object.keys(input).sort().join() !==
      "bytes,hash,kind,schemaVersion,source,version" ||
    input.schemaVersion !== 1 ||
    input.kind !== "master" ||
    input.source !== "synthetic" ||
    typeof input.version !== "string" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/.test(input.version) ||
    typeof input.hash !== "string" ||
    !digestPattern.test(input.hash) ||
    !Number.isSafeInteger(input.bytes) ||
    input.bytes <= 0 ||
    input.bytes > MAX_BYTES
  )
    throw new SnapshotError("invalid_manifest");
  return input;
}

async function readBytes(object) {
  if (!object || object.size > MAX_BYTES)
    throw new SnapshotError("unavailable");
  const bytes = new Uint8Array(await object.arrayBuffer());
  if (bytes.length > MAX_BYTES) throw new SnapshotError("invalid_size");
  return bytes;
}

function parse(bytes) {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new SnapshotError("invalid_json");
  }
}

function readPointer(bytes) {
  const value = parse(bytes);
  if (
    !value ||
    Object.keys(value).sort().join() !== "current,previous" ||
    typeof value.current !== "string" ||
    !digestPattern.test(value.current) ||
    !(
      value.previous === null ||
      (typeof value.previous === "string" && digestPattern.test(value.previous))
    )
  )
    throw new SnapshotError("invalid_pointer");
  return value;
}

// R2's conditional pointer write serializes competing publishers. Every content
// object is addressed by its digest; a version label cannot change its meaning.
export class Snapshots {
  constructor(bucket, validate) {
    this.bucket = bucket;
    this.validate = validate;
  }
  async immutable(key, bytes) {
    await this.bucket.put(key, bytes, {
      onlyIf: { etagDoesNotMatch: "*" },
      httpMetadata: { contentType: "application/json" },
    });
    const actual = await readBytes(await this.bucket.get(key));
    if ((await sha256(actual)) !== (await sha256(bytes)))
      throw new SnapshotError("hash_mismatch");
  }
  async load(hash) {
    if (typeof hash !== "string" || !digestPattern.test(hash))
      throw new SnapshotError("invalid_hash");
    const bytes = await readBytes(
      await this.bucket.get(`master/manifests/${hash}.json`),
    );
    if ((await sha256(bytes)) !== hash)
      throw new SnapshotError("hash_mismatch");
    const info = manifest(parse(bytes));
    const payload = await readBytes(
      await this.bucket.get(`master/objects/${info.hash}.json`),
    );
    if (payload.length !== info.bytes || (await sha256(payload)) !== info.hash)
      throw new SnapshotError("hash_mismatch");
    const data = parse(payload);
    await this.validate(data);
    return { manifest: info, data };
  }
  async current() {
    const pointer = await this.bucket.get("master/latest.json");
    if (!pointer) return { status: "unavailable" };
    const value = readPointer(await readBytes(pointer));
    try {
      return { status: "fresh", ...(await this.load(value.current)) };
    } catch (error) {
      if (!value.previous) throw error;
      return { status: "stale", ...(await this.load(value.previous)) };
    }
  }
  // Recovery success requires the exact saved pointer and both generations.
  // Serving may fall back to stale content; backup verification must not.
  async verifyPublication(current, previous) {
    const value = readPointer(
      await readBytes(await this.bucket.get("master/latest.json")),
    );
    if (value.current !== current || value.previous !== previous)
      throw new SnapshotError("publication_mismatch");
    const result = await this.load(current);
    if (previous) await this.load(previous);
    return { status: "fresh", ...result };
  }
  // Copy verified immutable content into a separate, unpublished bucket. No
  // expiry-bearing/private data is accepted by this synthetic-master store.
  // Publication is the final conditional write; interruption leaves no latest.
  async restoreInto(destination) {
    if (destination === this.bucket)
      throw new SnapshotError("isolated_destination_required");
    if (await destination.get("master/latest.json"))
      throw new SnapshotError("destination_not_empty");
    const source = await this.bucket.get("master/latest.json");
    if (!source) throw new SnapshotError("unavailable");
    const value = readPointer(await readBytes(source));
    let current = value.current;
    let previous = value.previous;
    try {
      await this.load(current);
    } catch (error) {
      if (!previous) throw error;
      current = previous;
      previous = null;
      await this.load(current);
    }
    // A damaged recovery version must not invalidate a good current version.
    if (previous) {
      try {
        await this.load(previous);
      } catch {
        previous = null;
      }
    }
    const target = new Snapshots(destination, this.validate);
    for (const hash of new Set([current, previous].filter(Boolean))) {
      const { manifest: info } = await this.load(hash);
      for (const key of [
        `master/objects/${info.hash}.json`,
        `master/manifests/${hash}.json`,
      ])
        await target.immutable(
          key,
          await readBytes(await this.bucket.get(key)),
        );
      await target.load(hash);
    }
    const published = await destination.put(
      "master/latest.json",
      JSON.stringify({ current, previous }),
      {
        onlyIf: { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json" },
      },
    );
    if (!published) throw new SnapshotError("conflict");
    return target.verifyPublication(current, previous);
  }
  async promote(input, bytes, expectedEtag = null) {
    const info = manifest(input);
    if (
      !(bytes instanceof Uint8Array) ||
      bytes.length !== info.bytes ||
      (await sha256(bytes)) !== info.hash
    )
      throw new SnapshotError("hash_mismatch");
    await this.validate(parse(bytes));
    const old = await this.bucket.get("master/latest.json");
    if ((old?.etag ?? null) !== expectedEtag)
      throw new SnapshotError("conflict");
    let previous = null;
    if (old) {
      const pointer = readPointer(await readBytes(old));
      // A corrupt latest cannot be silently legitimized as a recovery version.
      await this.load(pointer.current);
      previous = pointer.current;
    }
    const encodedManifest = encoder.encode(JSON.stringify(info));
    const hash = await sha256(encodedManifest);
    await this.immutable(`master/objects/${info.hash}.json`, bytes);
    await this.immutable(`master/manifests/${hash}.json`, encodedManifest);
    await this.load(hash);
    const result = await this.bucket.put(
      "master/latest.json",
      JSON.stringify({ current: hash, previous }),
      {
        onlyIf: expectedEtag
          ? { etagMatches: expectedEtag }
          : { etagDoesNotMatch: "*" },
        httpMetadata: { contentType: "application/json" },
      },
    );
    if (!result) throw new SnapshotError("conflict");
    await this.verifyPublication(hash, previous);
    return { hash, etag: result.etag };
  }
}
