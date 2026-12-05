import { workerConfig } from "./config.mjs";
import { publishVerifiedRelease } from "./publish.mjs";

function exactKeys(value, keys) {
  return (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    Object.keys(value).sort().join() === keys.sort().join()
  );
}

// Paths are archive-relative POSIX names. Do not let an extracting host write
// outside its fresh release directory, overwrite config, or publish dotfiles.
function files(entries) {
  if (!Array.isArray(entries) || entries.length === 0)
    throw new Error("invalid_bundle_files");
  const names = new Set();
  return entries
    .map((entry) => {
      if (
        !exactKeys(entry, ["path", "base64"]) ||
        typeof entry.path !== "string" ||
        !/^[a-zA-Z0-9_./-]+$/.test(entry.path) ||
        entry.path.split("/").some((part) => !part || part.startsWith(".")) ||
        names.has(entry.path.toLowerCase()) ||
        typeof entry.base64 !== "string" ||
        Buffer.from(entry.base64, "base64").toString("base64") !== entry.base64
      )
        throw new Error("invalid_bundle_file");
      names.add(entry.path.toLowerCase());
      return { path: entry.path, base64: entry.base64 };
    })
    .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}

function validate(bundle) {
  if (
    !exactKeys(bundle, ["version", "sha", "bindings", "modules", "assets"]) ||
    bundle.version !== 1 ||
    !/^[a-f0-9]{40}$/.test(bundle.sha ?? "")
  )
    throw new Error("invalid_bundle");
  const config = workerConfig(bundle.bindings);
  const modules = files(bundle.modules);
  const assets = files(bundle.assets);
  if (
    !modules.some((file) => file.path === "worker.mjs" && file.base64) ||
    !["index.html", "sw.js", "manifest.webmanifest"].every((path) =>
      assets.some((file) => file.path === path && file.base64),
    )
  )
    throw new Error("incomplete_bundle");
  // Prefix collisions cannot be materialized into a directory.
  for (const group of [modules, assets]) {
    const paths = new Set(group.map((file) => file.path.toLowerCase()));
    for (const { path } of group) {
      const parts = path.split("/");
      parts.pop();
      while (parts.length) {
        if (paths.has(parts.join("/").toLowerCase()))
          throw new Error("bundle_path_collision");
        parts.pop();
      }
    }
  }
  // Consume bundled output of the build, never mutable source/dist paths.
  config.main = "./modules/worker.mjs";
  config.assets.directory = "./assets";
  delete config.d1_databases[0].migrations_dir;
  return { config, modules, assets };
}

// Accept build bytes explicitly; no filesystem, CLI, credentials, or network.
// The trusted build host must supply the complete Wrangler-bundled ESM output.
export function createReleaseBundle(input) {
  const bundle = structuredClone(input);
  const { modules, assets } = validate(bundle);
  return Buffer.from(JSON.stringify({ ...bundle, modules, assets }));
}

export function readReleaseBundle(bytes, { environment, sha }) {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0)
    throw new Error("invalid_bundle");
  const bundle = JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(bytes),
  );
  const result = validate(bundle);
  if (bundle.bindings.environment !== environment || bundle.sha !== sha)
    throw new Error("bundle_target_mismatch");
  return result;
}

// Connect the exact hash-verified artifact to a trusted deployment adapter.
// The adapter must deploy only these modules/assets/config, with host-provided
// account and secret bindings. This function never invokes a real publisher.
export async function publishProductRelease({ deploy, ...request }) {
  if (typeof deploy !== "function") throw new Error("invalid_deploy_adapter");
  return publishVerifiedRelease({
    ...request,
    publish(release) {
      const plan = readReleaseBundle(release.artifact, release);
      return deploy({ ...release, ...plan });
    },
  });
}
