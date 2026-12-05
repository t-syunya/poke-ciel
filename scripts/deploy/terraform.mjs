import { createHash } from "node:crypto";
import { mkdir, mkdtemp, realpath, writeFile } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { readReleaseBundle } from "./bundle.mjs";
import { publishVerifiedRelease } from "./publish.mjs";

// No CLI/default transport: a protected host supplies plan/apply adapters.
// The host must protect staged files/state and validate binding IDs in its plan.
export async function publishTerraformRelease({
  directory,
  plan,
  apply,
  ...request
}) {
  if (
    typeof directory !== "string" ||
    !isAbsolute(directory) ||
    typeof plan !== "function" ||
    typeof apply !== "function"
  )
    throw new Error("invalid_terraform_publisher");
  return publishVerifiedRelease({
    ...request,
    async prepare(release) {
      const staged = await stageTerraformRelease({ ...release, directory });
      const savedPlan = await plan(Object.freeze({ ...release, ...staged }));
      if (savedPlan === null || savedPlan === undefined)
        throw new Error("missing_terraform_plan");
      return { staged, savedPlan };
    },
    publish(release, { staged, savedPlan }) {
      // Dispatch synchronously after the final main check, with the exact opaque
      // plan handle. The host must apply that saved plan, never re-plan here.
      return apply(Object.freeze({ ...release, ...staged }), savedPlan);
    },
  });
}

// Local staging only. A protected host must separately authorize plan/apply.
// Never stage source/dist or write into an existing release directory.
export async function stageTerraformRelease({
  artifact,
  hash,
  environment,
  sha,
  directory,
}) {
  if (
    !(artifact instanceof Uint8Array) ||
    !/^[a-f0-9]{64}$/.test(hash ?? "") ||
    typeof directory !== "string" ||
    !isAbsolute(directory)
  )
    throw new Error("invalid_terraform_release");
  // Copy before the first await so callers cannot swap bytes while staging.
  const bytes = Buffer.from(artifact);
  if (createHash("sha256").update(bytes).digest("hex") !== hash)
    throw new Error("artifact_mismatch");
  const { config, modules, assets } = readReleaseBundle(bytes, {
    environment,
    sha,
  });
  // worker.tf supports a single bundled ESM.
  // Refuse unsupported releases rather than silently omit chunks or policy.
  if (modules.length !== 1) throw new Error("unsupported_terraform_release");
  if (
    !/^https:\/\/([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/.test(
      config.vars.ORIGIN,
    ) ||
    [config.vars.DISCORD_CLIENT_ID, config.vars.GOOGLE_CLIENT_ID].some(
      (id) => !id.trim(),
    )
  )
    throw new Error("invalid_terraform_bindings");
  const parent = await realpath(directory);
  const releaseDirectory = await mkdtemp(
    join(parent, `${environment}-release-`),
  );
  await writeFile(join(releaseDirectory, "release.json"), bytes, {
    flag: "wx",
    mode: 0o400,
  });
  const workerBundle = join(releaseDirectory, "worker.mjs");
  const workerBytes = Buffer.from(modules[0].base64, "base64");
  await writeFile(workerBundle, workerBytes, { flag: "wx", mode: 0o400 });
  const assetsDirectory = join(releaseDirectory, "assets");
  await mkdir(assetsDirectory, { mode: 0o700 });
  for (const file of assets) {
    const path = join(assetsDirectory, file.path);
    await mkdir(join(path, ".."), { recursive: true, mode: 0o700 });
    await writeFile(path, Buffer.from(file.base64, "base64"), {
      flag: "wx",
      mode: 0o400,
    });
  }
  const variables = {
    environment,
    origin: config.vars.ORIGIN,
    oauth_client_ids: {
      discord: config.vars.DISCORD_CLIENT_ID,
      google: config.vars.GOOGLE_CLIENT_ID,
    },
    worker_bundle: workerBundle,
    worker_bundle_sha256: createHash("sha256")
      .update(workerBytes)
      .digest("hex"),
    assets_directory: assetsDirectory,
    database_maintenance: config.vars.DATABASE_MAINTENANCE === "true",
    database_backup: config.triggers
      ? {
          cron: config.vars.DATABASE_BACKUP_CRON,
          retention_ms: config.vars.BACKUP_RETENTION_MS,
          prune_expired: config.vars.BACKUP_PRUNE_EXPIRED === "true",
        }
      : null,
  };
  const variablesFile = join(releaseDirectory, "release.tfvars.json");
  // Written last: failed staging never returns a usable variables file.
  await writeFile(variablesFile, `${JSON.stringify(variables, null, 2)}\n`, {
    flag: "wx",
    mode: 0o400,
  });
  return { directory: releaseDirectory, variablesFile, hash, sha, environment };
}
