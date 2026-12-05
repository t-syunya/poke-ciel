import {
  buildSchema,
  compatibleMutationSchema,
  migrateBuild,
  revealedInfoSchema,
  uuidSchema,
} from "../../domain/src/index.ts";

export const LEASE_MS = 60000;
export const PAYLOAD_BYTES = 65536;
export class ResourceError extends Error {
  constructor(status, code, revision) {
    super(code);
    this.status = status;
    this.code = code;
    this.revision = revision;
  }
}
const reject = (status, code, revision) => {
  throw new ResourceError(status, code, revision);
};

function mutationResult(row, request, mutation) {
  if (
    !row ||
    typeof row !== "object" ||
    Array.isArray(row) ||
    typeof row.request !== "string" ||
    typeof row.response !== "string"
  )
    throw new Error("invalid mutation record");
  if (row.request !== request) reject(409, "mutation_reused");
  let response;
  try {
    response = JSON.parse(row.response);
  } catch {
    throw new Error("invalid mutation response");
  }
  if (
    !response ||
    Object.keys(response).sort().join(",") !== "resourceId,revision" ||
    response.resourceId !== mutation.resourceId ||
    response.revision !== mutation.baseRevision + 1
  )
    throw new Error("invalid mutation response");
  return response;
}
// Canonical JSON: object property ordering must not turn a semantic replay into a conflict.
export function canonical(value) {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.keys(value)
      .sort()
      .map((k) => `${JSON.stringify(k)}:${canonical(value[k])}`)
      .join(",")}}`;
  return JSON.stringify(value);
}
export class Resources {
  constructor(db, now = Date.now) {
    this.db = db;
    this.now = now;
  }
  statement(sql, ...args) {
    return this.db.prepare(sql).bind(...args);
  }
  async approved(owner) {
    const access = await this.statement(
      "SELECT status FROM resource_access WHERE user_id=?",
      owner,
    ).first();
    if (access?.status !== "approved") reject(403, "forbidden");
  }
  async read(owner, id) {
    uuidSchema.parse(id);
    await this.approved(owner);
    const row = await this.statement(
      "SELECT * FROM resources WHERE id=? AND owner_id=?",
      id,
      owner,
    ).first();
    if (!row) reject(404, "not_found");
    if (row.deleted_at !== null) reject(410, "deleted");
    // Legacy temporary payloads have no authoritative battle lifecycle. Keep
    // their bytes untouched, but never expose them or issue a new edit lease.
    try {
      buildSchema.parse(JSON.parse(row.payload));
    } catch {
      reject(404, "not_found");
    }
    return row;
  }
  async create(owner, input) {
    let payload;
    try {
      payload = buildSchema.parse(input);
    } catch {
      revealedInfoSchema.parse(input);
      reject(409, "temporary_requires_authority");
    }
    const id = "id" in payload ? payload.id : payload.pokemonId;
    if (
      payload.revision !== 0 ||
      new TextEncoder().encode(canonical(payload)).length > PAYLOAD_BYTES
    )
      reject(400, "invalid_input");
    await this.approved(owner);
    const result = await this.statement(
      "INSERT INTO resources(id,owner_id,revision,payload) SELECT ?,?,0,? WHERE EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved') ON CONFLICT(id) DO NOTHING RETURNING id",
      id,
      owner,
      canonical(payload),
      owner,
    ).first();
    if (!result) reject(409, "already_exists");
    return { resourceId: id, revision: 0 };
  }
  async lease(owner, id, previousToken = null) {
    await this.read(owner, id);
    const now = this.now();
    const token = crypto.randomUUID();
    const row = await this.statement(
      `INSERT INTO resource_leases(resource_id,token,expires_at)
      SELECT id,?,? FROM resources WHERE id=? AND owner_id=? AND deleted_at IS NULL
      AND EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved')
      ON CONFLICT(resource_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
      WHERE resource_leases.expires_at<=? OR resource_leases.token=? RETURNING token,expires_at`,
      token,
      now + LEASE_MS,
      id,
      owner,
      owner,
      now,
      previousToken,
    ).first();
    if (!row) reject(409, "lease_conflict");
    return row;
  }
  async mutate(owner, input) {
    const wire = compatibleMutationSchema.parse(input);
    const mutation =
      wire.payload.schemaVersion === 0
        ? {
            ...wire,
            payload: {
              ...migrateBuild(wire.payload),
              revision: wire.baseRevision,
            },
          }
        : wire;
    // Do this before reading replay records too: an old successful response
    // must not authorize a lifecycle-free temporary payload on the long DB.
    if ("pokemonId" in mutation.payload)
      reject(409, "temporary_requires_authority");
    const request = canonical(wire);
    if (new TextEncoder().encode(request).length > PAYLOAD_BYTES)
      reject(400, "invalid_input");
    const payloadId =
      "id" in mutation.payload
        ? mutation.payload.id
        : mutation.payload.pokemonId;
    if (
      payloadId !== mutation.resourceId ||
      mutation.payload.revision !== mutation.baseRevision ||
      mutation.baseRevision === Number.MAX_SAFE_INTEGER
    )
      reject(400, "invalid_input");
    await this.approved(owner);
    const replay = await this.statement(
      "SELECT request,response FROM resource_mutations WHERE owner_id=? AND mutation_id=?",
      owner,
      mutation.mutationId,
    ).first();
    if (replay !== null) {
      // A tombstone must win even over an old successful response.
      await this.read(owner, mutation.resourceId);
      return mutationResult(replay, request, mutation);
    }
    const current = await this.read(owner, mutation.resourceId);
    if ("id" in JSON.parse(current.payload) !== "id" in mutation.payload)
      reject(400, "resource_type_mismatch");
    const revision = mutation.baseRevision + 1;
    const response = canonical({ resourceId: mutation.resourceId, revision });
    const now = this.now();
    // D1 batch is the transaction boundary. last_mutation gates insertion after a successful CAS.
    const results = await this.db.batch([
      this.statement(
        `UPDATE resources SET payload=?,revision=?,last_mutation=?
        WHERE id=? AND owner_id=? AND revision=? AND deleted_at IS NULL
        AND EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved')
        AND EXISTS(SELECT 1 FROM resource_leases WHERE resource_id=? AND token=? AND expires_at>?)
        AND NOT EXISTS(SELECT 1 FROM resource_mutations WHERE owner_id=? AND mutation_id=?)`,
        canonical({ ...mutation.payload, revision }),
        revision,
        mutation.mutationId,
        mutation.resourceId,
        owner,
        mutation.baseRevision,
        owner,
        mutation.resourceId,
        mutation.leaseToken,
        now,
        owner,
        mutation.mutationId,
      ),
      this.statement(
        `INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at)
        SELECT ?,?,?,?,?,? FROM resources WHERE id=? AND owner_id=? AND last_mutation=? AND revision=?
        ON CONFLICT(owner_id,mutation_id) DO NOTHING`,
        owner,
        mutation.mutationId,
        mutation.resourceId,
        request,
        response,
        now,
        mutation.resourceId,
        owner,
        mutation.mutationId,
        revision,
      ),
    ]);
    // Do not infer transaction success from a subsequent read: it could see a
    // concurrent replay even when this adapter reported a failed/partial batch.
    if (
      !Array.isArray(results) ||
      results.length !== 2 ||
      Array.from(results).some(
        (result) =>
          !result ||
          typeof result !== "object" ||
          Array.isArray(result) ||
          result.success !== true ||
          !Array.isArray(result.results),
      )
    )
      throw new Error("invalid mutation batch result");
    const saved = await this.statement(
      "SELECT request,response FROM resource_mutations WHERE owner_id=? AND mutation_id=?",
      owner,
      mutation.mutationId,
    ).first();
    if (saved !== null) {
      await this.read(owner, mutation.resourceId);
      return mutationResult(saved, request, mutation);
    }
    const latest = await this.read(owner, mutation.resourceId);
    reject(409, "revision_or_lease_conflict", latest.revision);
  }
}
