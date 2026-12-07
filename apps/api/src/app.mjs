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
export function createApi(
  db,
  config,
  auth = createAuth(db, config),
  now = Date.now,
) {
  const app = new Hono();
  let inFlight = 0;
  const resources = new Resources(db, now);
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
  async function body(c) {
    // Bound the stream before JSON parsing; do not trust Content-Length.
    const reader = c.req.raw.body?.getReader();
    if (!reader) throw new TypeError();
    const chunks = [];
    let length = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > PAYLOAD_BYTES) {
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
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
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
  app.get("/api/resources", async (c) =>
    c.json(
      await resources.list(
        c.get("owner"),
        c.req.query("kind") ?? null,
        c.req.query("cursor") ?? null,
      ),
    ),
  );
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
