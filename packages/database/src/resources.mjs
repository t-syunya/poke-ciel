import { Buffer } from "node:buffer";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { battleStartFingerprint } from "../../domain/src/battle-editor.ts";
import {
  compatibleMutationSchema,
  longTermResourceSchema,
  migrateBuild,
  revealedInfoSchema,
  uuidSchema,
} from "../../domain/src/index.ts";

export const LEASE_MS = 60000;
export const PAYLOAD_BYTES = 65536;
export const TRASH_MS = 30 * 24 * 60 * 60 * 1000;
const CURSOR_VERSION = "v1";
// The API passes its auth secret; direct unit fixtures get an isolate-local key.
let fallbackCursorSecret;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

function decodeBase64Url(value) {
  if (!BASE64URL.test(value)) throw new TypeError();
  const bytes = Buffer.from(value, "base64url");
  if (bytes.toString("base64url") !== value) throw new TypeError();
  return bytes;
}

function cursorSignature(secret, owner, payload) {
  return createHmac("sha256", secret)
    .update(canonical([CURSOR_VERSION, owner, payload]))
    .digest();
}

function encodeCursor(secret, owner, after, kind, trash) {
  const payload = Buffer.from(
    JSON.stringify({
      after,
      kind,
      ...(trash ? { trash: true } : {}),
    }),
  ).toString("base64url");
  const signature = cursorSignature(secret, owner, payload).toString(
    "base64url",
  );
  return `${CURSOR_VERSION}.${payload}.${signature}`;
}

function decodeCursor(secret, owner, cursor, kind, trash) {
  if (typeof cursor !== "string" || cursor.length > 2048) throw new TypeError();
  const prefix = `${CURSOR_VERSION}.`;
  if (!cursor.startsWith(prefix)) throw new TypeError();
  const parts = cursor.slice(prefix.length).split(".");
  if (parts.length !== 2) throw new TypeError();
  const [encodedPayload, encodedSignature] = parts;
  const payload = decodeBase64Url(encodedPayload);
  const signature = decodeBase64Url(encodedSignature);
  if (
    signature.length !== 32 ||
    !timingSafeEqual(signature, cursorSignature(secret, owner, encodedPayload))
  )
    throw new TypeError();
  const payloadText = new TextDecoder("utf-8", { fatal: true }).decode(payload);
  const decoded = JSON.parse(payloadText);
  if (
    !decoded ||
    typeof decoded !== "object" ||
    Array.isArray(decoded) ||
    canonical(decoded) !== payloadText ||
    Object.keys(decoded).sort().join(",") !==
      (trash ? "after,kind,trash" : "after,kind") ||
    decoded.kind !== kind ||
    (trash && decoded.trash !== true)
  )
    throw new TypeError();
  return uuidSchema.parse(decoded.after);
}
export function atRevision(payload, revision) {
  return payload.kind === "individual"
    ? { ...payload, revision, build: { ...payload.build, revision } }
    : { ...payload, revision };
}
// Evaluated inside the write statement, so a concurrent trash cannot leave
// dangling references between a preflight read and the actual commit.
function referenceGuard(payload, owner) {
  const refs =
    payload.kind === "individual" && payload.boxId !== null
      ? [[payload.boxId, "box"]]
      : payload.kind === "party"
        ? payload.slots
            .filter((id) => id !== null)
            .map((id) => [id, "individual"])
        : [];
  return {
    sql:
      refs
        .map(
          () =>
            "EXISTS(SELECT 1 FROM resources AS target WHERE target.id=? AND target.owner_id=? AND target.deleted_at IS NULL AND json_extract(target.payload,'$.kind')=?)",
        )
        .join(" AND ") || "1",
    args: refs.flatMap(([id, kind]) => [id, owner, kind]),
  };
}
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

function battleMutationRequest(wire) {
  if (wire.payload?.kind !== "battle") return canonical(wire);
  return canonical({
    requestHash: createHash("sha256").update(canonical(wire)).digest("hex"),
    resourceId: wire.resourceId ?? wire.payload.id,
    baseRevision: wire.operation === "create" ? -1 : wire.baseRevision,
    payload: { kind: "battle", status: wire.payload.status },
  });
}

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
  constructor(db, now = Date.now, cursorSecret) {
    if (cursorSecret === undefined) {
      fallbackCursorSecret ??= crypto.getRandomValues(new Uint8Array(32));
      cursorSecret = fallbackCursorSecret;
    }
    this.db = db;
    this.now = now;
    this.cursorSecret = cursorSecret;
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
  async read(owner, id, includeDeleted = false) {
    uuidSchema.parse(id);
    await this.approved(owner);
    const row = await this.statement(
      "SELECT * FROM resources WHERE id=? AND owner_id=?",
      id,
      owner,
    ).first();
    if (!row) reject(404, "not_found");
    if (row.deleted_at !== null && !includeDeleted) reject(410, "deleted");
    // Legacy temporary payloads have no authoritative battle lifecycle. Keep
    // their bytes untouched, but never expose them or issue a new edit lease.
    try {
      longTermResourceSchema.parse(JSON.parse(row.payload));
    } catch {
      reject(404, "not_found");
    }
    return row;
  }
  async create(owner, input) {
    let payload;
    try {
      payload = longTermResourceSchema.parse(input);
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
    const references =
      payload.kind === "battle"
        ? await this.battleStartGuard(owner, payload)
        : referenceGuard(payload, owner);
    const insert = this.statement(
      `INSERT INTO resources(id,owner_id,revision,payload) SELECT ?,?,0,? WHERE EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved') AND ${references.sql} ON CONFLICT(id) DO NOTHING RETURNING id`,
      id,
      owner,
      canonical(payload),
      owner,
      ...references.args,
    );
    let result;
    if (payload.kind === "battle" && payload.status === "finished") {
      const results = await this.db.batch([
        insert,
        this.statement(
          `INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at)
          SELECT ?,?,?,?,?,? WHERE changes()=1`,
          owner,
          crypto.randomUUID(),
          id,
          battleMutationRequest({ operation: "create", payload }),
          canonical({ resourceId: id, revision: 0 }),
          this.now(),
        ),
      ]);
      if (
        !Array.isArray(results) ||
        results.length !== 2 ||
        Array.from(results).some(
          (row) => row?.success !== true || !Array.isArray(row.results),
        )
      )
        throw new Error("battle creation unavailable");
      result =
        results[0].results[0]?.id === id || results[0].meta?.changes === 1;
    } else result = await insert.first();
    if (!result) reject(409, "already_exists");
    return { resourceId: id, revision: 0 };
  }
  async importHistory(owner, battles) {
    if (!Array.isArray(battles)) throw new TypeError("invalid history import");
    const payloads = Array.from(battles, (input) => {
      const payload = longTermResourceSchema.parse(input);
      if (payload.kind !== "battle" || payload.status !== "finished")
        throw new TypeError("invalid history battle");
      return atRevision(payload, 0);
    });
    const resourceIds = payloads.map(({ id }) => id);
    if (
      new Set(resourceIds.map((id) => id.toLowerCase())).size !==
      resourceIds.length
    )
      throw new TypeError("duplicate history battle ID");
    const encodedPayloads = payloads.map(canonical);
    if (
      encodedPayloads.some(
        (payload) =>
          new TextEncoder().encode(payload).byteLength > PAYLOAD_BYTES,
      )
    )
      reject(400, "invalid_input");
    if (payloads.length === 0) {
      await this.approved(owner);
      return { imported: 0, resourceIds: [] };
    }
    const results = await this.db.batch([
      this.statement(
        `INSERT INTO resources(id,owner_id,revision,payload)
        SELECT json_extract(value,'$.id'),?,0,value
        FROM json_each(?)
        WHERE EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved')`,
        owner,
        canonical(payloads),
        owner,
      ),
    ]);
    if (
      !Array.isArray(results) ||
      results.length !== 1 ||
      results[0]?.success !== true ||
      !Array.isArray(results[0].results)
    )
      throw new Error("invalid history import batch result");
    const changes = results[0].meta?.changes;
    if (changes !== payloads.length) {
      await this.approved(owner);
      throw new Error("incomplete history import");
    }
    return { imported: changes, resourceIds };
  }
  // Validate the detached start copy against owned, live source bytes. Repeat
  // those byte comparisons in INSERT so edits/trash during preflight cannot
  // authorize a snapshot which was never accepted together.
  async battleStartGuard(owner, battle) {
    // Recovery may reuse a start copy already validated for this owner. Its
    // identity changes, but its detached party/member snapshot does not.
    const accepted = await this.statement(
      "SELECT * FROM resources WHERE owner_id=? AND json_extract(payload,'$.kind')='battle' AND json_extract(payload,'$.partyId')=? AND json_extract(payload,'$.partyRevision')=? AND json_extract(payload,'$.startedAt')=?",
      owner,
      battle.partyId,
      battle.partyRevision,
      battle.startedAt,
    ).all();
    for (const row of accepted.results) {
      const source = longTermResourceSchema.parse(JSON.parse(row.payload));
      if (
        battleStartFingerprint({ ...source, id: battle.id }) ===
        battleStartFingerprint(battle)
      )
        return {
          sql: "EXISTS(SELECT 1 FROM resources AS target WHERE target.id=? AND target.owner_id=? AND target.payload=?)",
          args: [row.id, owner, row.payload],
        };
    }
    const partyRow = await this.read(owner, battle.partyId);
    const party = JSON.parse(partyRow.payload);
    if (
      party.kind !== "party" ||
      party.revision !== battle.partyRevision ||
      ["rulesetId", "dataVersion", "engineVersion"].some(
        (key) => party[key] !== battle.versions[key],
      )
    )
      reject(409, "battle_source_conflict");
    const rows = [partyRow];
    for (let index = 0; index < 6; index++) {
      const member = battle.own[index];
      const sourceId = party.slots[index];
      if (sourceId === null) {
        if (member !== null) reject(409, "battle_source_conflict");
        continue;
      }
      if (!member) reject(409, "battle_source_conflict");
      const row = await this.read(owner, sourceId);
      const individual = JSON.parse(row.payload);
      if (
        individual.kind !== "individual" ||
        canonical(individual.build) !== canonical(member.startBuild)
      )
        reject(409, "battle_source_conflict");
      rows.push(row);
    }
    return {
      sql: rows
        .map(
          () =>
            "EXISTS(SELECT 1 FROM resources AS target WHERE target.id=? AND target.owner_id=? AND target.deleted_at IS NULL AND target.revision=? AND target.payload=?)",
        )
        .join(" AND "),
      args: rows.flatMap((row) => [row.id, owner, row.revision, row.payload]),
    };
  }
  async list(owner, kind = null, cursor = null, trash = false) {
    if (
      kind !== null &&
      !["individual", "box", "party", "battle"].includes(kind)
    )
      throw new TypeError("invalid kind");
    let after = "";
    if (cursor !== null) {
      try {
        after = decodeCursor(this.cursorSecret, owner, cursor, kind, trash);
      } catch {
        throw new TypeError("invalid cursor");
      }
    }
    await this.approved(owner);
    const state = trash
      ? "deleted_at IS NOT NULL AND deleted_at>?"
      : "deleted_at IS NULL";
    // 種別だけが欠けた長期対戦も検証し、空のゴミ箱として返さない。
    const missingBattle =
      trash && kind === "battle"
        ? `OR (json_extract(payload,'$.kind') IS NULL
         AND json_type(payload,'$.startedAt')='text'
         AND json_type(payload,'$.partyId')='text'
         AND json_type(payload,'$.own') IS NOT NULL
         AND json_type(payload,'$.opponent') IS NOT NULL)`
        : "";
    const stateArgs = trash ? [this.now() - TRASH_MS] : [];
    const result = await this.statement(
      `SELECT * FROM resources WHERE owner_id=? AND ${state} AND id>?
       AND EXISTS(SELECT 1 FROM resource_access WHERE user_id=resources.owner_id AND status='approved')
       AND (? IS NULL OR json_extract(payload,'$.kind')=? ${missingBattle}) ORDER BY id LIMIT 51`,
      owner,
      ...stateArgs,
      after,
      kind,
      kind,
    ).all();
    const rows = result.results;
    if (rows.length === 0) await this.approved(owner);
    // Never expose legacy temporary records through the new discovery API.
    const items = rows.slice(0, 50).flatMap((row) => {
      try {
        const payload = longTermResourceSchema.parse(JSON.parse(row.payload));
        if (
          trash &&
          kind === "battle" &&
          (payload.id !== row.id || payload.revision !== row.revision)
        )
          reject(503, "unavailable");
        return [{ resourceId: row.id, revision: row.revision, payload }];
      } catch {
        if (kind === "battle") reject(503, "unavailable");
        return [];
      }
    });
    return {
      items,
      nextCursor:
        rows.length > 50
          ? encodeCursor(this.cursorSecret, owner, rows[49].id, kind, trash)
          : null,
    };
  }
  async lifecycle(owner, id, operation, input) {
    uuidSchema.parse(id);
    if (
      !["trash", "restore"].includes(operation) ||
      !input ||
      Object.keys(input).sort().join(",") !==
        "baseRevision,leaseToken,mutationId" ||
      !Number.isSafeInteger(input.baseRevision) ||
      input.baseRevision < 0 ||
      input.baseRevision >= Number.MAX_SAFE_INTEGER
    )
      throw new TypeError("invalid lifecycle input");
    uuidSchema.parse(input.mutationId);
    uuidSchema.parse(input.leaseToken);
    input = { ...input };
    const mutation = { ...input, resourceId: id };
    const request = canonical({ ...mutation, operation });
    const current = await this.read(owner, id, true);
    const now = this.now();
    const replay = await this.statement(
      "SELECT request,response FROM resource_mutations WHERE owner_id=? AND mutation_id=?",
      owner,
      input.mutationId,
    ).first();
    if (replay !== null) {
      const result = mutationResult(replay, request, mutation);
      if (operation === "restore" && current.deleted_at !== null)
        reject(410, "deleted");
      return result;
    }
    if (current.revision !== input.baseRevision)
      reject(409, "revision_lease_or_reference_conflict", current.revision);
    if (
      operation === "restore" &&
      (current.deleted_at === null || now >= current.deleted_at + TRASH_MS)
    )
      reject(current.deleted_at === null ? 409 : 410, "not_restorable");
    if (operation === "trash" && current.deleted_at !== null)
      reject(410, "deleted");
    const payload = longTermResourceSchema.parse(JSON.parse(current.payload));
    const refs =
      operation === "restore"
        ? referenceGuard(payload, owner)
        : { sql: "1", args: [] };
    const revision = input.baseRevision + 1;
    const response = canonical({ resourceId: id, revision });
    const noIncoming = `NOT EXISTS(SELECT 1 FROM resources AS source
      WHERE source.owner_id=? AND source.deleted_at IS NULL AND
      ((json_extract(source.payload,'$.kind')='individual' AND json_extract(source.payload,'$.boxId')=?)
      OR (json_extract(source.payload,'$.kind')='party' AND EXISTS(
        SELECT 1 FROM json_each(source.payload,'$.slots') WHERE value=?))))`;
    const results = await this.db.batch([
      this.statement(
        `UPDATE resources SET deleted_at=?,payload=?,revision=?,last_mutation=?
        WHERE id=? AND owner_id=? AND revision=? AND deleted_at IS ?
        AND EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved')
        AND EXISTS(SELECT 1 FROM resource_leases WHERE resource_id=? AND token=? AND expires_at>?)
        AND NOT EXISTS(SELECT 1 FROM resource_mutations WHERE owner_id=? AND mutation_id=?)
        AND ${operation === "trash" ? noIncoming : refs.sql}`,
        operation === "trash" ? now : null,
        canonical(atRevision(payload, revision)),
        revision,
        input.mutationId,
        id,
        owner,
        current.revision,
        current.deleted_at,
        owner,
        id,
        input.leaseToken,
        now,
        owner,
        input.mutationId,
        ...(operation === "trash" ? [owner, id, id] : refs.args),
      ),
      this.statement(
        `INSERT INTO resource_mutations(owner_id,mutation_id,resource_id,request,response,created_at)
        SELECT ?,?,?,?,?,? FROM resources WHERE id=? AND owner_id=? AND last_mutation=? AND revision=?
        ON CONFLICT(owner_id,mutation_id) DO NOTHING`,
        owner,
        input.mutationId,
        id,
        request,
        response,
        now,
        id,
        owner,
        input.mutationId,
        revision,
      ),
    ]);
    if (
      !Array.isArray(results) ||
      results.length !== 2 ||
      Array.from(results).some(
        (r) => !r || r.success !== true || !Array.isArray(r.results),
      )
    )
      throw new Error("invalid mutation batch result");
    const saved = await this.statement(
      "SELECT request,response FROM resource_mutations WHERE owner_id=? AND mutation_id=?",
      owner,
      input.mutationId,
    ).first();
    if (saved !== null) return mutationResult(saved, request, mutation);
    reject(409, "revision_lease_or_reference_conflict", current.revision);
  }
  async lease(owner, id, previousToken = null) {
    const current = await this.read(owner, id, true);
    if (
      current.deleted_at !== null &&
      this.now() >= current.deleted_at + TRASH_MS
    )
      reject(410, "expired");
    const now = this.now();
    const token = crypto.randomUUID();
    const row = await this.statement(
      `INSERT INTO resource_leases(resource_id,token,expires_at)
      SELECT id,?,? FROM resources WHERE id=? AND owner_id=?
      AND (deleted_at IS NULL OR deleted_at>?)
      AND EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND status='approved')
      ON CONFLICT(resource_id) DO UPDATE SET token=excluded.token,expires_at=excluded.expires_at
      WHERE resource_leases.expires_at<=? OR resource_leases.token=? RETURNING token,expires_at`,
      token,
      now + LEASE_MS,
      id,
      owner,
      now - TRASH_MS,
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
    const encoded = canonical(wire);
    const request = battleMutationRequest(wire);
    if (new TextEncoder().encode(encoded).length > PAYLOAD_BYTES)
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
    if (
      (JSON.parse(current.payload).kind ?? "build") !==
      (mutation.payload.kind ?? "build")
    )
      reject(400, "resource_type_mismatch");
    if (mutation.payload.kind === "battle") {
      if (current.revision !== mutation.baseRevision)
        reject(409, "revision_or_lease_conflict", current.revision);
      const before = JSON.parse(current.payload);
      if (
        battleStartFingerprint(before) !==
        battleStartFingerprint(mutation.payload)
      )
        reject(409, "battle_start_immutable");
      if (before.status === "finished") reject(409, "battle_finished");
    }
    const references = referenceGuard(mutation.payload, owner);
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
        AND NOT EXISTS(SELECT 1 FROM resource_mutations WHERE owner_id=? AND mutation_id=?)
        AND ${references.sql}`,
        canonical(atRevision(mutation.payload, revision)),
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
        ...references.args,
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
