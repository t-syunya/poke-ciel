import { Hono } from "hono";
import { reconcileBattleRetirement } from "../../../packages/database/src/battle-retirement.mjs";
import {
  PAYLOAD_BYTES,
  ResourceError,
  Resources,
} from "../../../packages/database/src/resources.mjs";
import { TemporaryBattles } from "../../../packages/database/src/temporary.mjs";
import { syncTemporary } from "../../../packages/database/src/temporary-sync.mjs";
import {
  temporaryEnvelopeSchema,
  uuidSchema,
} from "../../../packages/domain/src/index.ts";
import { TEMPORARY_BYTES } from "../../../packages/domain/src/temporary-limits.ts";
import {
  HISTORY_JSON_MAX_BYTES,
  parseHistoryJson,
  remapHistoryIds,
} from "../../../packages/history/src/import-json.ts";
import { productionMeta, speciesId } from "../../../packages/meta/src/index.ts";
import {
  CatalogError,
  readCatalog,
} from "../../../packages/storage/src/catalog.mjs";
import {
  Snapshots,
  validateSyntheticMaster,
} from "../../../packages/storage/src/snapshots.mjs";
import { createAuth } from "./auth.mjs";

// Per-instance admission bound, before session/DB work. This is not a
// distributed rate limiter; deployment capacity still needs load validation.
export const MAX_IN_FLIGHT = 64;

// Bind DB/config at Worker startup. No development password endpoint is mounted.
/**
 * @param {(id: string, now: number) => import("../../../packages/meta/src/index.ts").MetaResult | Promise<import("../../../packages/meta/src/index.ts").MetaResult>} readMeta
 * @param {ReturnType<typeof import("../../../packages/meta/src/runtime.ts").createLocalMetaRuntime>["propagateBattle"] | ReturnType<typeof import("../../../packages/meta/src/durable-runtime.ts").createDurableMetaRuntime>["propagateBattle"] | null} propagateMeta
 * @param {ReturnType<typeof import("../../../packages/meta/src/runtime.ts").createLocalMetaRuntime>["battleMeta"] | null} battleMeta
 */
export function createApi(
  db,
  config,
  auth = createAuth(db, config),
  now = Date.now,
  readMeta = productionMeta,
  propagateMeta = null,
  battleMeta = null,
) {
  const app = new Hono();
  let inFlight = 0;
  const resources = new Resources(db, now, config.secret);
  const error = (c, status, code, revision) =>
    c.json(
      {
        code,
        requestId: c.get("requestId"),
        retryable: status === 429 || status === 503,
        ...(revision === undefined ? {} : { revision }),
      },
      status,
    );
  app.use("*", async (c, next) => {
    c.set("requestId", crypto.randomUUID());
    c.header("Cache-Control", "no-store");
    c.header("X-Content-Type-Options", "nosniff");
    if (
      new URL(c.req.url).origin !== config.origin ||
      (!["GET", "HEAD"].includes(c.req.method) &&
        c.req.header("origin") !== config.origin)
    )
      return error(c, 403, "origin");
    if (inFlight >= MAX_IN_FLIGHT) {
      c.header("Retry-After", "1");
      return error(c, 429, "overloaded");
    }
    inFlight++;
    try {
      await next();
    } finally {
      inFlight--;
    }
  });
  app.onError((cause, c) => {
    if (cause instanceof ResourceError)
      return error(c, cause.status, cause.code, cause.revision);
    if (cause instanceof TypeError || cause instanceof SyntaxError)
      return error(c, 400, "invalid_input");
    return error(c, 503, "unavailable");
  });
  app.on(["GET", "POST"], "/api/auth/*", (c) => auth.handler(c.req.raw));
  app.use("/api/*", async (c, next) => {
    const session = await auth.api.getSession({ headers: c.req.raw.headers });
    if (!session) return error(c, 401, "unauthenticated");
    await resources.approved(session.user.id);
    c.set("owner", session.user.id);
    await next();
  });
  async function bodyText(c, maxBytes) {
    // Bound the stream before JSON parsing; do not trust Content-Length.
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw new TypeError();
    const chunks = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new TypeError();
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text;
  }
  async function body(c, flatMeta = false) {
    const text = await bodyText(
      c,
      c.req.path.startsWith("/api/temporary/")
        ? TEMPORARY_BYTES
        : PAYLOAD_BYTES,
    );
    // The meta contract is a flat two-field object. Count property tokens
    // before JSON.parse discards duplicate keys; nested structures are invalid.
    if (flatMeta) {
      let properties = 0;
      for (let i = 0; i < text.length; i++) {
        if (text[i] !== '"') continue;
        // Consume each string once, including escaped quotes/backslashes.
        // JSON.parse below remains responsible for validating JSON syntax.
        for (i++; i < text.length; i++) {
          if (text[i] === "\\") i++;
          else if (text[i] === '"') break;
        }
        let next = i + 1;
        while (
          text[next] === " " ||
          text[next] === "\t" ||
          text[next] === "\r" ||
          text[next] === "\n"
        )
          next++;
        if (text[next] === ":") properties++;
        i = next - 1;
      }
      if (properties !== 2) throw new TypeError("invalid meta fields");
    }
    return JSON.parse(text);
  }
  function assertExpectedOwner(c) {
    const expected = c.req.header("X-Expected-Owner");
    if (expected !== undefined && (!expected || expected !== c.get("owner")))
      throw new ResourceError(403, "forbidden");
  }
  app.get("/api/me", (c) => c.json({ id: c.get("owner") }));
  for (const path of ["/api/catalog", "/api/catalog/:dataVersion"]) {
    app.get(path, async (c) => {
      try {
        return c.json(
          await readCatalog(c.env?.DATA, c.req.param("dataVersion") ?? null),
        );
      } catch (cause) {
        const status = cause instanceof CatalogError ? cause.status : 503;
        return error(
          c,
          status,
          status === 400
            ? "invalid_input"
            : status === 404
              ? "not_found"
              : "unavailable",
        );
      }
    });
  }
  async function assertTemporaryCreationAllowed(owner, battleId) {
    try {
      const battle = await resources.read(owner, battleId, true);
      if (JSON.parse(battle.payload).status === "finished")
        throw new ResourceError(409, "conflict");
    } catch (cause) {
      // Temporary-only battles remain supported without a long-term row.
      if (!(cause instanceof ResourceError) || cause.status !== 404)
        throw cause;
    }
  }
  app.use("/api/temporary/:battleId/*", async (c, next) => {
    if (!c.env?.TEMPORARY_DB) {
      c.header("X-Temporary-Disabled", "true");
      return error(c, 503, "unavailable");
    }
    if (c.env.TEMPORARY_DB === db) return error(c, 503, "unavailable");
    const retired = await reconcileBattleRetirement(
      db,
      c.env.TEMPORARY_DB,
      c.get("owner"),
      uuidSchema.parse(c.req.param("battleId")),
    );
    c.set("battleRetired", retired);
    await next();
  });
  app.use("/api/temporary/:battleId", async (c, next) => {
    if (!c.env?.TEMPORARY_DB) {
      c.header("X-Temporary-Disabled", "true");
      return error(c, 503, "unavailable");
    }
    if (c.env.TEMPORARY_DB === db) return error(c, 503, "unavailable");
    const retired = await reconcileBattleRetirement(
      db,
      c.env.TEMPORARY_DB,
      c.get("owner"),
      uuidSchema.parse(c.req.param("battleId")),
    );
    c.set("battleRetired", retired);
    await next();
  });
  // Approved read-only contract. Deliberately fail closed until source caching
  // and redistribution conditions have been reviewed; no raw/bulk endpoint.
  app.get("/api/meta", async (c) => {
    if (c.req.queries("speciesId")?.length !== 1)
      throw new TypeError("one speciesId required");
    const id = speciesId(c.req.query("speciesId"));
    // Only an explicit constructor injection can serve offline snapshots.
    // Request/env bindings cannot enable a production source.
    return c.json(await readMeta(id, now()));
  });
  app.on(["GET", "POST"], "/api/temporary/:battleId/meta", async (c) => {
    const battleId = uuidSchema.parse(c.req.param("battleId"));
    const retain = c.req.method === "POST";
    const query = new URL(c.req.url).searchParams;
    let input;
    if (retain) {
      if (query.size) throw new TypeError("unexpected query");
      input = await body(c, true);
    } else {
      if (
        query.size !== 2 ||
        query.getAll("speciesId").length !== 1 ||
        query.getAll("revision").length !== 1 ||
        !/^(0|[1-9][0-9]*)$/.test(query.get("revision") ?? "")
      )
        throw new TypeError("invalid query");
      input = {
        speciesId: query.get("speciesId"),
        revision: Number(query.get("revision")),
      };
    }
    if (
      !input ||
      typeof input !== "object" ||
      Array.isArray(input) ||
      Object.keys(input).length !== 2 ||
      !Object.hasOwn(input, "speciesId") ||
      !Object.hasOwn(input, "revision") ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 0
    )
      throw new TypeError("invalid meta selection");
    const id = speciesId(input.speciesId);
    if (!battleMeta || !c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
      return error(c, 503, "unavailable");
    const result = await battleMeta(
      new TemporaryBattles(c.env.TEMPORARY_DB, now),
      c.get("owner"),
      battleId,
      input.revision,
      id,
      retain,
    );
    if (!result)
      return error(c, retain ? 409 : 404, retain ? "conflict" : "not_found");
    return c.json(result);
  });
  // Offline internal hook. A failed reference write never rolls back M03.
  app.use("/api/temporary/:battleId/:operation", async (c, next) => {
    if (
      !propagateMeta ||
      c.req.method !== "POST" ||
      !["sync", "edit", "finish", "import"].includes(
        c.req.param("operation"),
      ) ||
      !c.env?.TEMPORARY_DB ||
      c.env.TEMPORARY_DB === db
    )
      return next();
    const id = uuidSchema.parse(c.req.param("battleId"));
    const battles = new TemporaryBattles(c.env.TEMPORARY_DB, now);
    const owner = c.get("owner");
    const before = await battles.read(owner, id);
    await next();
    if (!before || c.res.status < 200 || c.res.status >= 300) return;
    try {
      const after = await battles.read(owner, id);
      if (after)
        await propagateMeta(battles, owner, id, after.revision, {
          lastManualEditAt: before.lastAcceptedEditAt,
          finishedAt: before.finishedAt,
        });
    } catch {
      // The battle revision is already committed. Explicit reconciliation may
      // repair references; authority-checked reads reject stale ones meanwhile.
    }
  });
  app.post("/api/temporary/:battleId/sync", async (c) => {
    if (!c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
      return error(c, 503, "unavailable");
    const input = await body(c);
    return c.json(
      await syncTemporary(
        c.env.TEMPORARY_DB,
        c.get("owner"),
        c.req.param("battleId"),
        input,
        now,
        () =>
          assertTemporaryCreationAllowed(
            c.get("owner"),
            c.req.param("battleId"),
          ),
      ),
    );
  });
  for (const operation of ["create", "edit"]) {
    app.post(`/api/temporary/:battleId/${operation}`, async (c) => {
      const battleId = uuidSchema.parse(c.req.param("battleId"));
      const input = await body(c);
      if (
        !input ||
        Object.keys(input).sort().join(",") !==
          (operation === "create" ? "payload" : "payload,revision") ||
        (operation === "edit" &&
          (!Number.isSafeInteger(input.revision) ||
            input.revision < 0 ||
            input.revision >= Number.MAX_SAFE_INTEGER))
      )
        throw new TypeError();
      if (!c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
        return error(c, 503, "unavailable");
      if (operation === "create") {
        await assertTemporaryCreationAllowed(c.get("owner"), battleId);
      }
      const result = await new TemporaryBattles(
        c.env.TEMPORARY_DB,
        now,
      ).writeEnvelope(
        c.get("owner"),
        battleId,
        input.payload,
        operation === "create" ? null : input.revision,
      );
      return result
        ? c.json(result, operation === "create" ? 201 : 200)
        : error(c, 409, "conflict");
    });
  }
  app.get("/api/temporary/:battleId/retirement", async (c) => {
    const battleId = uuidSchema.parse(c.req.param("battleId"));
    if (!c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
      return error(c, 503, "unavailable");
    const retirement = await new TemporaryBattles(
      c.env.TEMPORARY_DB,
      now,
    ).readRetirement(c.get("owner"), battleId);
    return retirement ? c.json(retirement) : error(c, 404, "not_found");
  });
  app.get("/api/temporary/:battleId", async (c) => {
    const battleId = uuidSchema.parse(c.req.param("battleId"));
    // Never substitute the long-lived DB for the independent temporary store.
    if (!c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
      return error(c, 503, "unavailable");
    const envelope = await new TemporaryBattles(
      c.env.TEMPORARY_DB,
      now,
    ).readEnvelope(c.get("owner"), battleId);
    if (!envelope && c.get("battleRetired"))
      c.header("X-Battle-Retired", "true");
    return envelope ? c.json(envelope) : error(c, 404, "not_found");
  });
  app.post("/api/temporary/:battleId/finish", async (c) => {
    const battleId = uuidSchema.parse(c.req.param("battleId"));
    const input = await body(c);
    if (
      !input ||
      Object.keys(input).join(",") !== "revision" ||
      !Number.isSafeInteger(input.revision) ||
      input.revision < 0 ||
      input.revision >= Number.MAX_SAFE_INTEGER
    )
      throw new TypeError();
    if (!c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
      return error(c, 503, "unavailable");
    // A single SQL CAS checks ownership, revision and abandonment. Never use
    // client timestamps or renew the deadline on a repeated finish request.
    const result = await new TemporaryBattles(c.env.TEMPORARY_DB, now).finish(
      c.get("owner"),
      battleId,
      input.revision,
    );
    return result ? c.json(result) : error(c, 409, "conflict");
  });
  app.post("/api/temporary/:battleId/import", async (c) => {
    const battleId = uuidSchema.parse(c.req.param("battleId"));
    const envelope = temporaryEnvelopeSchema.parse(await body(c));
    if (envelope.battleId !== battleId) throw new TypeError();
    if (!c.env?.TEMPORARY_DB || c.env.TEMPORARY_DB === db)
      return error(c, 503, "unavailable");
    // Import cannot create a missing record or reset authoritative timestamps.
    const result = await new TemporaryBattles(
      c.env.TEMPORARY_DB,
      now,
    ).restoreEnvelope(c.get("owner"), envelope);
    return result ? c.json(result) : error(c, 409, "conflict");
  });
  // Never expose arbitrary bucket keys or accept a client-selected validator.
  // The bucket remains private; approval is checked on every request above.
  app.get("/api/master", async (c) => {
    if (!c.env?.DATA) return error(c, 503, "unavailable");
    try {
      const result = await new Snapshots(
        c.env.DATA,
        validateSyntheticMaster,
      ).current();
      if (result.status === "unavailable") return error(c, 503, "unavailable");
      return c.json(result);
    } catch {
      return error(c, 503, "unavailable");
    }
  });
  app.use("/api/admin/*", async (c, next) => {
    const access = await db
      .prepare(
        "SELECT role FROM resource_access WHERE user_id=? AND status='approved'",
      )
      .bind(c.get("owner"))
      .first();
    if (access?.role !== "admin") return error(c, 403, "forbidden");
    await next();
  });
  app.post("/api/history/import", async (c) => {
    assertExpectedOwner(c);
    const input = parseHistoryJson(await bodyText(c, HISTORY_JSON_MAX_BYTES));
    const remapped = remapHistoryIds(input);
    return c.json(
      await resources.importHistory(c.get("owner"), remapped.battles),
    );
  });
  app.post("/api/admin/invitations", async (c) => {
    const input = await body(c);
    if (
      !input ||
      Object.keys(input).sort().join(",") !== "email,expiresAt" ||
      typeof input.email !== "string" ||
      input.email.length > 254 ||
      !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(input.email) ||
      !Number.isSafeInteger(input.expiresAt) ||
      input.expiresAt <= now()
    )
      throw new TypeError();
    await db
      .prepare(
        "INSERT INTO invitations(email,expires_at) SELECT ?,? WHERE EXISTS(SELECT 1 FROM resource_access WHERE user_id=? AND role='admin' AND status='approved') ON CONFLICT(email) DO UPDATE SET expires_at=excluded.expires_at",
      )
      .bind(input.email.toLowerCase(), input.expiresAt, c.get("owner"))
      .run();
    return c.json({ invited: true });
  });
  app.post("/api/admin/access/:userId", async (c) => {
    const input = await body(c);
    if (
      !input ||
      Object.keys(input).join(",") !== "status" ||
      !["pending", "approved", "suspended"].includes(input.status)
    )
      throw new TypeError();
    if (c.req.param("userId") === c.get("owner"))
      return error(c, 403, "forbidden");
    const row = await db
      .prepare(
        "UPDATE resource_access SET status=? WHERE user_id=? AND EXISTS(SELECT 1 FROM resource_access AS administrator WHERE administrator.user_id=? AND administrator.role='admin' AND administrator.status='approved') RETURNING user_id",
      )
      .bind(input.status, c.req.param("userId"), c.get("owner"))
      .first();
    return row ? c.json({ updated: true }) : error(c, 404, "not_found");
  });
  app.post("/api/resources", async (c) =>
    c.json(await resources.create(c.get("owner"), await body(c)), 201),
  );
  app.get("/api/resources", async (c) => {
    const owner = c.get("owner");
    assertExpectedOwner(c);
    return c.json(
      await resources.list(
        owner,
        c.req.query("kind") ?? null,
        c.req.query("cursor") ?? null,
      ),
    );
  });
  app.get("/api/resources/trash", async (c) => {
    assertExpectedOwner(c);
    return c.json(
      await resources.list(
        c.get("owner"),
        c.req.query("kind") ?? null,
        c.req.query("cursor") ?? null,
        true,
      ),
    );
  });
  for (const operation of ["trash", "restore"]) {
    app.post(`/api/resources/:id/${operation}`, async (c) =>
      c.json(
        await resources.lifecycle(
          c.get("owner"),
          c.req.param("id"),
          operation,
          await body(c),
        ),
      ),
    );
  }
  app.get("/api/resources/:id/state", async (c) => {
    const row = await resources.read(c.get("owner"), c.req.param("id"), true);
    return c.json({
      resourceId: row.id,
      revision: row.revision,
      payload: JSON.parse(row.payload),
      deleted: row.deleted_at !== null,
    });
  });
  app.get("/api/resources/:id", async (c) => {
    const row = await resources.read(c.get("owner"), c.req.param("id"));
    return c.json({
      resourceId: row.id,
      revision: row.revision,
      payload: JSON.parse(row.payload),
    });
  });
  app.post("/api/resources/:id/lease", async (c) => {
    const input = await body(c);
    if (
      !input ||
      Object.keys(input).some((k) => k !== "previousToken") ||
      !Object.hasOwn(input, "previousToken")
    )
      throw new TypeError();
    if (input.previousToken !== null) uuidSchema.parse(input.previousToken);
    return c.json(
      await resources.lease(
        c.get("owner"),
        c.req.param("id"),
        input.previousToken,
      ),
    );
  });
  app.post("/api/sync", async (c) => {
    const input = await body(c);
    const result = await resources.mutate(c.get("owner"), input);
    if (
      input.payload?.kind === "battle" &&
      input.payload.status === "finished" &&
      config.temporaryStorageEnabled !== false &&
      c.env?.TEMPORARY_DB
    ) {
      if (c.env.TEMPORARY_DB === db) return error(c, 503, "unavailable");
      await reconcileBattleRetirement(
        db,
        c.env.TEMPORARY_DB,
        c.get("owner"),
        input.resourceId,
      );
    }
    return c.json(result);
  });
  app.notFound((c) => error(c, 404, "not_found"));
  return app;
}
