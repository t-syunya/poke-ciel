import { type Statistics, speciesId } from "./index";
import { parseMetaResponse } from "./response";
import type { Head, MetaStorage } from "./update";

type Value = string | number | null;
export interface Statement {
  bind(...values: Value[]): Statement;
  first<T>(): Promise<T | null>;
  all<T>(): Promise<{ results: T[] }>;
  run(): Promise<{ meta: { changes: number } }>;
}
export interface MetaDatabase {
  prepare(sql: string): Statement;
  // Like D1.batch: ordered statements in one transaction, rolled back on error.
  batch(statements: Statement[]): Promise<{ meta: { changes: number } }[]>;
}
export interface MetaBucket {
  put(key: string, bytes: string): Promise<unknown>;
  get(key: string): Promise<{ text(): Promise<string> } | null>;
  delete(key: string): Promise<void>;
}
type ObjectRow = {
  hash: string;
  object_key: string;
  state: "preparing" | "ready" | "deleting";
};
function time(value: number) {
  if (!Number.isSafeInteger(value) || value < 0)
    throw new TypeError("invalid timestamp/generation");
  return value;
}
function hashId(value: string) {
  if (!/^[a-f0-9]{64}$/.test(value)) throw new TypeError("invalid hash");
  return value;
}
export async function metaDigest(bytes: string) {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(bytes),
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0"),
  ).join("");
}
export function parseMetaSnapshot(
  bytes: string,
  version: string,
): Statistics[] {
  hashId(version);
  const data: unknown = JSON.parse(bytes);
  if (!Array.isArray(data) || !data.length)
    throw new TypeError("invalid snapshot");
  const result = data.map((entry) => {
    const parsed = parseMetaResponse(
      { status: "fresh", version, data: entry },
      speciesId(entry?.speciesId),
    );
    if (!parsed.data) throw new TypeError("invalid statistics");
    return parsed.data;
  });
  if (new Set(result.map((entry) => entry.speciesId)).size !== result.length)
    throw new TypeError("duplicate species");
  return result;
}

// No production bindings or network defaults. D1 arbitrates publication and
// deletion; a bucket write is never assumed transactional with SQL.
export class DurableMetaStorage implements MetaStorage {
  constructor(
    private db: MetaDatabase,
    private bucket: MetaBucket,
    private dataset: string,
    private clock: () => number,
    // Object keys identify puts; reservation tokens identify whole publication
    // invocations. true proves that identifier can never perform further I/O
    // or publication, including after a host restart. Never infer this by age.
    private writerStopped?: (key: string) => Promise<boolean>,
  ) {
    if (!/^[a-z0-9_-]{1,64}$/.test(dataset))
      throw new TypeError("invalid dataset");
  }
  private query(sql: string, ...values: Value[]) {
    return this.db.prepare(sql).bind(...values);
  }
  async head(): Promise<Head | null> {
    return this.query(
      `SELECT generation,current_hash AS current,previous_hash AS previous,
       attempted_at AS attemptedAt,succeeded_at AS succeededAt,retry_at AS retryAt
       FROM meta_heads WHERE dataset=?`,
      this.dataset,
    ).first<Head>();
  }
  private object(version: string) {
    return this.query(
      "SELECT * FROM meta_objects WHERE hash=?",
      hashId(version),
    ).first<ObjectRow>();
  }
  async read(version: string) {
    const object = await this.object(version);
    if (!object || object.state !== "ready") return null;
    const body = await this.bucket.get(object.object_key);
    if (!body) return null;
    const bytes = await body.text();
    if ((await metaDigest(bytes)) !== version)
      throw new Error("corrupt object");
    parseMetaSnapshot(bytes, version);
    // A cleanup/recreation while the bucket read is pending invalidates it.
    const current = await this.object(version);
    if (current?.state !== "ready" || current.object_key !== object.object_key)
      return null;
    return bytes;
  }
  async create(version: string, bytes: string) {
    if (this.writerStopped) return this.recover(version, bytes);
    return this.createObject(version, bytes, null);
  }
  async createSpecies(version: string, bytes: string, species: string) {
    speciesId(species);
    if (this.writerStopped) return this.recover(version, bytes, species);
    return this.createObject(version, bytes, species);
  }
  async recover(version: string, bytes: string, species: string | null = null) {
    if (!this.writerStopped)
      throw new Error("writer confirmation port required");
    // Fail before any reservation/write if the isolated recovery migration has
    // not been applied. Recovery without an attempt inventory would leak keys.
    await this.query(
      "SELECT object_key FROM meta_write_attempts LIMIT 1",
    ).first();
    return this.createObject(version, bytes, species, true);
  }
  private async createObject(
    version: string,
    bytes: string,
    species: string | null,
    recover = false,
  ) {
    hashId(version);
    if ((await metaDigest(bytes)) !== version) throw new Error("hash mismatch");
    const data = parseMetaSnapshot(bytes, version);
    if (
      species !== null &&
      (data.length !== 1 || data[0]?.speciesId !== species)
    )
      throw new TypeError("invalid species object");
    const key = `meta/${version}/${crypto.randomUUID()}`;
    const inserted = await this.query(
      `INSERT INTO meta_objects(hash,object_key,kind,species_id,created_at,state)
       VALUES(?,?,?,?,?,'preparing') ON CONFLICT(hash) DO NOTHING`,
      version,
      key,
      species === null ? "snapshot" : "species",
      species,
      time(this.clock()),
    ).run();
    // D1 の変更件数には書き込み履歴を残すトリガーの更新も含まれる。
    let ownsWrite = inserted.meta.changes > 0;
    let object = await this.object(version);
    if (recover && !ownsWrite && object?.state === "preparing") {
      const replaced = await this.query(
        `UPDATE meta_objects SET object_key=?,created_at=?
         WHERE hash=? AND object_key=? AND state='preparing'`,
        key,
        time(this.clock()),
        version,
        object.object_key,
      ).run();
      ownsWrite = replaced.meta.changes > 0;
      object = await this.object(version);
      if (!ownsWrite) throw new Error("recovery conflict");
    }
    if (!object || object.state === "deleting")
      throw new Error("object deletion in progress");
    // A competing recovery can replace the reservation between insertion/CAS
    // and this read. Never write to a key owned by that other invocation.
    if (ownsWrite && object.object_key !== key)
      throw new Error("recovery conflict");
    if (object.state === "ready") {
      if ((await this.read(version)) !== bytes)
        throw new Error("immutable object mismatch");
      return;
    }
    // Only the current reservation owner writes. Recovery retires the previous
    // incarnation atomically; a late old writer cannot publish the new key.
    if (ownsWrite) {
      try {
        await this.bucket.put(object.object_key, bytes);
      } catch (error) {
        // A settled failed write can have committed bytes. Fence only our
        // reservation; cleanup retries deletion before permitting recreation.
        // A peer that already verified and published it must remain untouched.
        await this.query(
          `UPDATE meta_objects SET state='deleting'
           WHERE hash=? AND object_key=? AND state='preparing'`,
          version,
          object.object_key,
        ).run();
        throw error;
      }
    }
    const body = await this.bucket.get(object.object_key);
    if (!body || (await body.text()) !== bytes) {
      // Only the owner knows its put has settled. A peer observing an absent
      // body may still be racing that write and must leave the reservation.
      if (ownsWrite)
        await this.query(
          `UPDATE meta_objects SET state='deleting'
           WHERE hash=? AND object_key=? AND state='preparing'`,
          version,
          object.object_key,
        ).run();
      throw new Error("object readback failed; staging protected");
    }
    await this.query(
      `UPDATE meta_objects SET state='ready'
       WHERE hash=? AND object_key=? AND state='preparing'`,
      version,
      object.object_key,
    ).run();
    if ((await this.read(version)) !== bytes)
      throw new Error("object publication interrupted");
  }
  async reserved<T>(version: string, action: (token: string) => Promise<T>) {
    // Reserve before object I/O, including reuse of an already ready object.
    // Each invocation owns its token; a peer cannot release this protection.
    const token = `meta/publications/${crypto.randomUUID()}`;
    await this.query(
      "INSERT INTO meta_publication_reservations(token,object_hash) VALUES(?,?)",
      token,
      hashId(version),
    ).run();
    try {
      return await action(token);
    } finally {
      await this.query(
        "DELETE FROM meta_publication_reservations WHERE token=?",
        token,
      ).run();
    }
  }
  async complete(statement: Statement, token: string) {
    const results = await this.db.batch([
      statement,
      this.query(
        "DELETE FROM meta_publication_reservations WHERE token=?",
        token,
      ),
    ]);
    return results[0]?.meta.changes === 1;
  }
  async publish(version: string, bytes: string, expected: Head, next: Head) {
    return this.reserved(version, async (token) => {
      await this.create(version, bytes);
      if ((await this.read(version)) !== bytes)
        throw new Error("snapshot readback mismatch");
      return this.swap(expected, next, token);
    });
  }
  async swap(expected: Head | null, next: Head, token?: string) {
    time(next.generation);
    time(next.attemptedAt);
    if (next.retryAt != null) time(next.retryAt);
    if (!next.generation) throw new TypeError("invalid generation");
    if (next.succeededAt !== null) time(next.succeededAt);
    for (const id of [next.current, next.previous]) if (id !== null) hashId(id);
    const available = `(? IS NULL OR EXISTS(SELECT 1 FROM meta_objects WHERE hash=? AND state='ready'))
      AND (? IS NULL OR EXISTS(SELECT 1 FROM meta_objects WHERE hash=? AND state='ready'))`;
    const pointers = [next.current, next.current, next.previous, next.previous];
    const values = [
      next.generation,
      next.current,
      next.previous,
      next.attemptedAt,
      next.succeededAt,
      next.retryAt ?? null,
    ];
    const statement =
      expected === null
        ? this.query(
            `INSERT INTO meta_heads(dataset,generation,current_hash,previous_hash,attempted_at,succeeded_at,retry_at)
           SELECT ?,?,?,?,?,?,? WHERE ${available} ON CONFLICT(dataset) DO NOTHING`,
            this.dataset,
            ...values,
            ...pointers,
          )
        : this.query(
            `UPDATE meta_heads SET generation=?,current_hash=?,previous_hash=?,attempted_at=?,succeeded_at=?,retry_at=?
           WHERE dataset=? AND generation=? AND current_hash IS ? AND previous_hash IS ?
           AND attempted_at=? AND succeeded_at IS ? AND retry_at IS ? AND ${available}`,
            ...values,
            this.dataset,
            expected.generation,
            expected.current,
            expected.previous,
            expected.attemptedAt,
            expected.succeededAt,
            expected.retryAt ?? null,
            ...pointers,
          );
    return token
      ? this.complete(statement, token)
      : (await statement.run()).meta.changes === 1;
  }

  // Deletion is fenced before bucket I/O. SQL protects every dataset head and
  // every live battle, not just this instance's dataset. An interrupted delete
  // is retried, and incarnation keys prevent stale cleaners deleting new bytes.
  async cleanup(now: number) {
    time(now);
    const failures: unknown[] = [];
    // Tomorrow's acquisition has a different fetchedAt/hash. Such abandoned
    // reservations cannot rely on create() seeing their hash again. Fence them
    // only with explicit writer-stop proof, never from age or missing bytes.
    if (this.writerStopped) {
      const reservations = await this.query(
        "SELECT token FROM meta_publication_reservations",
      ).all<{ token: string }>();
      for (const { token } of reservations.results) {
        try {
          if (!(await this.writerStopped(token))) continue;
          await this.query(
            "DELETE FROM meta_publication_reservations WHERE token=?",
            token,
          ).run();
        } catch (error) {
          failures.push(error);
        }
      }
      const staged = await this.query(
        "SELECT * FROM meta_objects WHERE state='preparing'",
      ).all<ObjectRow>();
      for (const object of staged.results) {
        try {
          if (!(await this.writerStopped(object.object_key))) continue;
          await this.query(
            `UPDATE meta_objects SET state='deleting'
             WHERE hash=? AND object_key=? AND state='preparing'
             AND NOT EXISTS(SELECT 1 FROM meta_publication_reservations WHERE object_hash=hash)`,
            object.hash,
            object.object_key,
          ).run();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    await this.query(
      "DELETE FROM battle_meta_refs WHERE expires_at<=?",
      now,
    ).run();
    await this.query(
      `UPDATE meta_objects SET state='deleting' WHERE state='ready'
       AND NOT EXISTS(SELECT 1 FROM meta_publication_reservations WHERE object_hash=hash)
       AND NOT EXISTS(SELECT 1 FROM meta_heads WHERE current_hash=hash OR previous_hash=hash)
       AND NOT EXISTS(SELECT 1 FROM battle_meta_refs WHERE object_hash=hash)`,
    ).run();
    const { results } = await this.query(
      "SELECT * FROM meta_objects WHERE state='deleting'",
    ).all<ObjectRow>();
    for (const object of results) {
      try {
        await this.bucket.delete(object.object_key);
        await this.query(
          "DELETE FROM meta_objects WHERE hash=? AND object_key=? AND state='deleting'",
          object.hash,
          object.object_key,
        ).run();
      } catch (error) {
        // Keep this incarnation fenced for retry, but do not let one failed
        // deletion indefinitely retain unrelated expired objects.
        failures.push(error);
      }
    }
    if (this.writerStopped) {
      const retired = await this.query(
        "SELECT object_key FROM meta_write_attempts WHERE retired_at IS NOT NULL",
      ).all<{ object_key: string }>();
      for (const attempt of retired.results) {
        try {
          if (!(await this.writerStopped(attempt.object_key))) continue;
          await this.bucket.delete(attempt.object_key);
          await this.query(
            "DELETE FROM meta_write_attempts WHERE object_key=? AND retired_at IS NOT NULL",
            attempt.object_key,
          ).run();
        } catch (error) {
          failures.push(error);
        }
      }
    }
    if (failures.length === 1) throw failures[0];
    if (failures.length > 1)
      throw new AggregateError(failures, "meta cleanup failed");
  }
}
