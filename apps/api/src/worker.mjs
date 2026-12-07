import { getPath } from "hono/utils/url";
import { runDatabaseBackup } from "../../../packages/database/src/backup-job.mjs";
import { reconcileBattleRetirements } from "../../../packages/database/src/battle-retirement.mjs";
import { TemporaryBattles } from "../../../packages/database/src/temporary.mjs";
import { sweepTemporary } from "../../../packages/storage/src/retention.mjs";
import { createApi, MAX_IN_FLIGHT } from "./app.mjs";

// Hono is constructed per request, so admission must also span those instances.
// Internal offline composition only; never resolved from request/env settings.
/** @param {Pick<ReturnType<typeof import("../../../packages/meta/src/runtime.ts").createLocalMetaRuntime> | ReturnType<typeof import("../../../packages/meta/src/durable-runtime.ts").createDurableMetaRuntime>, "scheduled" | "read" | "propagateBattle" | "battleMeta"> | null} localMeta */
export function createWorker(apiFactory = createApi, localMeta = null) {
  let inFlight = 0;
  return {
    async scheduled(event, env) {
      // Fail closed on malformed settings, including non-string booleans. This
      // gate covers background writes as well as authentication/session writes.
      if (maintenance(env)) throw new Error("database_maintenance");
      // Never interpret an unknown/obsolete trigger as a cleanup request. Also
      // reject ambiguous configuration before either storage path is touched.
      if (
        typeof event?.cron !== "string" ||
        !event.cron.trim() ||
        (env.DATABASE_BACKUP_CRON &&
          env.DATABASE_BACKUP_CRON === env.TEMPORARY_CLEANUP_CRON)
      )
        throw new Error("invalid_scheduled_route");
      if (
        localMeta &&
        (env.DATABASE_BACKUP_CRON === "0 0 * * *" ||
          env.TEMPORARY_CLEANUP_CRON === "0 0 * * *")
      )
        throw new Error("invalid_scheduled_route");
      if (localMeta && event.cron === "0 0 * * *")
        return localMeta.scheduled(event);
      if (env.DATABASE_BACKUP_CRON && event.cron === env.DATABASE_BACKUP_CRON)
        return runDatabaseBackup(env, event);
      if (
        !env.TEMPORARY_CLEANUP_CRON ||
        event.cron !== env.TEMPORARY_CLEANUP_CRON
      )
        throw new Error("unknown_scheduled_route");
      // Deployment stays disabled until media-history erasure is verified. Never
      // fall back to the long-lived authentication/resources binding.
      if (!env.TEMPORARY_DB || env.TEMPORARY_DB === env.DB)
        throw new Error("independent temporary binding required");
      // Actual execution time matters: delayed or retried cron events must not
      // keep expired payloads alive by using the event's original scheduled time.
      const failures = [];
      try {
        await reconcileBattleRetirements(env.DB, env.TEMPORARY_DB);
      } catch (error) {
        failures.push(error);
      }
      let result;
      try {
        const now = Date.now();
        result = await sweepTemporary(
          new TemporaryBattles(env.TEMPORARY_DB),
          now,
          // Retirement uses at most 41 queries; one scan + eight CAS writes
          // share the remaining nine. Tombstones preserve progress across runs.
          { expiredAt: now, limit: 8 },
        );
      } catch (error) {
        failures.push(error);
      }
      if (failures.length === 1) throw failures[0];
      if (failures.length > 1)
        throw new AggregateError(failures, "temporary cleanup failed");
      return result;
    },
    async fetch(request, env, context) {
      const pathname = new URL(request.url).pathname;
      if (pathname !== "/api" && !pathname.startsWith("/api/"))
        return env.ASSETS.fetch(request);
      if (maintenance(env))
        return Response.json(
          {
            code: "unavailable",
            requestId: crypto.randomUUID(),
            retryable: true,
          },
          {
            status: 503,
            headers: { "Cache-Control": "no-store", "Retry-After": "60" },
          },
        );
      if (inFlight >= MAX_IN_FLIGHT)
        return Response.json(
          {
            code: "overloaded",
            requestId: crypto.randomUUID(),
            retryable: true,
          },
          {
            status: 429,
            headers: { "Cache-Control": "no-store", "Retry-After": "1" },
          },
        );
      inFlight++;
      try {
        const config = {
          origin: env.ORIGIN,
          secret: env.AUTH_SECRET,
          discord: {
            clientId: env.DISCORD_CLIENT_ID,
            clientSecret: env.DISCORD_CLIENT_SECRET,
          },
          google: {
            clientId: env.GOOGLE_CLIENT_ID,
            clientSecret: env.GOOGLE_CLIENT_SECRET,
          },
        };
        return await apiFactory(
          env.DB,
          config,
          undefined,
          undefined,
          localMeta ? (id) => localMeta.read(id) : undefined,
          localMeta?.propagateBattle?.bind(localMeta),
          localMeta?.battleMeta?.bind(localMeta),
        ).fetch(request, env, context);
      } catch {
        return Response.json(
          {
            code: "unavailable",
            requestId: crypto.randomUUID(),
            retryable: true,
          },
          { status: 503, headers: { "Cache-Control": "no-store" } },
        );
      } finally {
        inFlight--;
      }
    },
  };
}

// Omission preserves compatibility with already built releases. Only the exact
// explicit false literal reopens traffic; a typo must never admit DB writes.
function maintenance(env) {
  try {
    const setting = env.DATABASE_MAINTENANCE;
    return setting !== undefined && setting !== "false";
  } catch {
    // An unreadable stop flag cannot authorize writes or expose binding errors.
    return true;
  }
}

// The deployment entry must not enable temporary storage merely because an
// operator added a binding. No approved physical-history-erasure adapter exists
// yet. Local integration tests use createWorker/createApi directly; an env flag
// or a claimed verification record cannot reopen this deployment boundary.
export function createDeploymentWorker(apiFactory = createApi) {
  const worker = createWorker((db, config) =>
    apiFactory(db, { ...config, temporaryStorageEnabled: false }),
  );
  return {
    async fetch(request, env, context) {
      const path = getPath(request);
      if (path === "/api/temporary" || path.startsWith("/api/temporary/"))
        return Response.json(
          {
            code: "unavailable",
            requestId: crypto.randomUUID(),
            retryable: false,
          },
          {
            status: 503,
            headers: {
              "Cache-Control": "no-store",
              "X-Temporary-Disabled": "true",
            },
          },
        );
      return worker.fetch(request, env, context);
    },
    async scheduled(event, env) {
      // Only the long-term backup route is eligible in a deployed build.
      // Check before inspecting any storage binding or invoking a job.
      if (
        !env.DATABASE_BACKUP_CRON ||
        event?.cron !== env.DATABASE_BACKUP_CRON ||
        event.cron === env.TEMPORARY_CLEANUP_CRON
      )
        throw new Error("temporary_media_unverified");
      return worker.scheduled(event, env);
    },
  };
}

export default createDeploymentWorker();
