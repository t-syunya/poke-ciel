const environments = ["development", "staging", "production"];
export const secretNames = [
  "AUTH_SECRET",
  "DISCORD_CLIENT_SECRET",
  "GOOGLE_CLIENT_SECRET",
];

// Generate configuration from reviewed Terraform outputs, never a default account
// or guessed database ID. This function does not invoke Wrangler or read secrets.
export function workerConfig(input) {
  if (!environments.includes(input?.environment))
    throw new TypeError("explicit environment required");
  const prefix = `poke-ciel-${input.environment}-product`;
  const origin = new URL(input.origin);
  const backupEnabled = Object.hasOwn(input, "databaseBackup");
  const policy = input.databaseBackup;
  if (
    Object.hasOwn(input, "databaseMaintenance") &&
    typeof input.databaseMaintenance !== "boolean"
  )
    throw new TypeError("explicit boolean database maintenance required");
  if (
    backupEnabled &&
    (!policy ||
      !["cron,retentionMs", "cron,pruneExpired,retentionMs"].includes(
        Object.keys(policy).sort().join(),
      ) ||
      (Object.hasOwn(policy, "pruneExpired") &&
        typeof policy.pruneExpired !== "boolean") ||
      typeof policy.cron !== "string" ||
      !/^(?:[0-9]|[1-5][0-9]) (?:[0-9]|1[0-9]|2[0-3]) \* \* \*$/.test(
        policy.cron,
      ) ||
      typeof policy.retentionMs !== "string" ||
      !/^[1-9][0-9]*$/.test(policy.retentionMs) ||
      !Number.isSafeInteger(Number(policy.retentionMs)))
  )
    throw new TypeError(
      "explicit daily backup schedule and retention required",
    );
  if (
    origin.protocol !== "https:" ||
    origin.origin !== input.origin ||
    input.worker !== prefix ||
    input.data_bucket !== `${prefix}-data` ||
    input.backup !== `${prefix}-backup` ||
    !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(
      input.database_id,
    ) ||
    typeof input.discordClientId !== "string" ||
    !input.discordClientId ||
    typeof input.googleClientId !== "string" ||
    !input.googleClientId ||
    Object.keys(input).some(
      (key) =>
        ![
          "environment",
          "worker",
          "database_id",
          "data_bucket",
          "backup",
          "origin",
          "discordClientId",
          "googleClientId",
          "databaseBackup",
          "databaseMaintenance",
        ].includes(key),
    )
  )
    throw new TypeError(
      "isolated reviewed bindings required; no secret values",
    );
  return {
    name: prefix,
    main: "../../apps/api/src/worker.mjs",
    compatibility_date: "2026-07-30",
    compatibility_flags: ["nodejs_compat"],
    workers_dev: false,
    preview_urls: false,
    assets: {
      directory: "../../apps/web/dist",
      binding: "ASSETS",
      not_found_handling: "single-page-application",
      run_worker_first: ["/api", "/api/*"],
    },
    d1_databases: [
      {
        binding: "DB",
        database_name: `${prefix}-db`,
        database_id: input.database_id,
        migrations_dir: "../../packages/database/migrations",
      },
    ],
    r2_buckets: [
      { binding: "DATA", bucket_name: input.data_bucket },
      ...(backupEnabled
        ? [{ binding: "BACKUP", bucket_name: input.backup }]
        : []),
    ],
    ...(backupEnabled ? { triggers: { crons: [policy.cron] } } : {}),
    vars: {
      ORIGIN: input.origin,
      DISCORD_CLIENT_ID: input.discordClientId,
      GOOGLE_CLIENT_ID: input.googleClientId,
      ...(Object.hasOwn(input, "databaseMaintenance")
        ? { DATABASE_MAINTENANCE: String(input.databaseMaintenance) }
        : {}),
      ...(backupEnabled
        ? {
            DATABASE_BACKUP_CRON: policy.cron,
            BACKUP_RETENTION_MS: policy.retentionMs,
            ...(Object.hasOwn(policy, "pruneExpired")
              ? { BACKUP_PRUNE_EXPIRED: String(policy.pruneExpired) }
              : {}),
          }
        : {}),
    },
  };
}
